/** Consume Forge's durable result metadata; never infer execution from prose. */
import { estimateEntryTokens, isCheckpointSource } from './instant.ts'
import { selectBudget } from './budget.ts'
import type { BudgetCandidate } from './budget.ts'
import type { SessionEventLike } from './session-access.ts'
import type { BlackholeMessage } from './blackhole-summary.ts'

const OPEN = '[Forge Evidence v1]'
const CLOSE = '[/Forge Evidence]'
const HEADER = `${OPEN}\nHistorical tool observations, not current validation or permission. Use recall #N for the receipt; ff_history for batches/receiptRef/operationId; ff_project for current task state. Restart paged queries after cursor expiry.`
const carriedSection = (text: string): string | undefined => {
  const clean = text.trimEnd(), start = clean.lastIndexOf(OPEN)
  if (start < 0 || start > 0 && clean[start - 1] !== '\n' || !clean.endsWith(CLOSE)) return
  const section = clean.slice(start)
  return section.startsWith(HEADER + '\n') ? section : undefined
}
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
export interface ForgeReceipt { seq: number; evidence: Record<string, unknown> }

export function readForgeReceipt(event: SessionEventLike): ForgeReceipt | undefined {
  if (event.type !== 'tool/result' || !Number.isSafeInteger(event.seq) || Number(event.seq) < 0) return
  const data = record(event.data), message = record(data?.message)
  if (!message || message.isError === true) return
  const evidence = record(record(data?.meta)?.forgeEvidence)
  if (!evidence || evidence.version !== 1 || typeof evidence.workspace !== 'string'
    || !['ff_edit', 'ff_file', 'ff_history', 'ff_rollback', 'ff_project', 'ff_trace'].includes(String(evidence.tool))
    || typeof evidence.action !== 'string' || typeof evidence.committed !== 'boolean'
    || !record(evidence.request) || !record(evidence.result)) return
  return { seq: Number(event.seq), evidence }
}

export const stripForgeEvidence = (text: string): string => {
  const section = carriedSection(text)
  return section ? text.trimEnd().slice(0, -section.length).trim() : text
}
export const forgeReceiptLine = (receipt: ForgeReceipt): string => `FORGE #${receipt.seq} ${JSON.stringify(receipt.evidence)}`

/** Resolve carried references back to real events, including when switching local formats. */
export function prepareForgeEvidence(events: readonly SessionEventLike[], messages: readonly BlackholeMessage[], cap: number): { text: string; tokens: number } {
  const wanted = new Map<number, string>(), ids = new Set(messages.map(message => message.id).filter(Boolean))
  let omittedBefore = false
  for (const message of messages) {
    if (!isCheckpointSource(message.source)) continue
    for (const block of message.content ?? []) {
      if (typeof block.text !== 'string') continue
      const section = carriedSection(block.text)
      if (!section) continue
      for (const row of section.matchAll(/^FORGE #(\d+) .+$/gm)) wanted.set(Number(row[1]), row[0])
      omittedBefore ||= section.includes('FORGE-OMITTED')
    }
  }
  const receipts: ForgeReceipt[] = []
  for (const event of events) {
    const receipt = readForgeReceipt(event)
    if (receipt && (wanted.get(receipt.seq) === forgeReceiptLine(receipt)
      || ids.has(record(record(event.data)?.message)?.id as string))) receipts.push(receipt)
  }
  receipts.sort((a, b) => a.seq - b.seq)
  if (!receipts.length && !wanted.size && !omittedBefore) return { text: '', tokens: 0 }
  const resolved = new Set(receipts.map(receipt => receipt.seq))
  omittedBefore ||= [...wanted.keys()].some(seq => !resolved.has(seq))
  // Pin the latest observation for each task and each unresolved operation.
  // Completed operation observations supersede earlier unknown/running ones.
  const tasks = new Map<string, number>(), operations = new Map<string, ForgeReceipt>()
  for (const receipt of receipts) {
    const { workspace, request, result } = receipt.evidence
    const req = record(request)!, res = record(result)!, context = record(res.taskContext)
    const payload = record(res.payload), project = record(payload?.project), task = record(payload?.task)
    const projectId = context?.projectId ?? project?.id ?? req.projectId
    const taskId = context?.taskId ?? task?.id ?? req.taskId
    if (projectId) tasks.set(JSON.stringify([workspace, projectId, taskId ?? null]), receipt.seq)
    if (projectId && Array.isArray(payload?.tasks)) for (const item of payload.tasks) {
      const id = record(item)?.id
      if (typeof id === 'string') tasks.set(JSON.stringify([workspace, projectId, id]), receipt.seq)
    }
    const operation = record(res.operation)
    if (operation?.id) operations.set(JSON.stringify([workspace, operation.id]), receipt)
  }
  const pinned = new Set(tasks.values())
  if (receipts.length) pinned.add(receipts.at(-1)!.seq)
  for (const receipt of operations.values()) {
    const state = record(record(receipt.evidence.result)?.operation)?.state
    if (state === 'running' || state === 'unknown') pinned.add(receipt.seq)
  }
  const header = HEADER
  const candidates: BudgetCandidate[] = receipts.map(receipt => ({ id: String(receipt.seq), text: forgeReceiptLine(receipt),
    cost: estimateEntryTokens(forgeReceiptLine(receipt) + '\n'), kind: 'state', priority: receipt.seq,
    mandatory: pinned.has(receipt.seq), sourceSeqs: [receipt.seq], dependsOn: [], coverage: ['forge'] }))
  const omission = 'FORGE-OMITTED: Older or unavailable observations omitted; search recall and re-read Forge state.'
  const overhead = estimateEntryTokens(`${header}\n${omission}\n${CLOSE}\n\n`) + 8
  const limit = Math.max(0, Math.min(Math.floor(cap * 0.4), cap - 64) - overhead)
  const plan = selectBudget(candidates, limit)
  const text = [header, ...[...plan.selected].sort((a, b) => a.priority - b.priority).map(item => item.text),
    ...(omittedBefore || plan.omitted.length ? [omission] : []), CLOSE].join('\n')
  const tokens = estimateEntryTokens(text + '\n\n') + 8
  if (tokens > cap - 64) throw new Error('Forge evidence exceeds the checkpoint budget')
  return { text, tokens }
}
