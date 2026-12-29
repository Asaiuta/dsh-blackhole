/** Deterministic sources and conservative, user-authorized correction checks. */
import { deriveEventMessage } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import type { Message } from '@deepseek-ai/dsh-llm'
import { constraintKeys, revocationKeys, userRuleEvidence } from './protection.ts'
import { isRecallFileMutationTool } from '../recall-files.ts'
import type { MemoryConstraintEvidence, MemoryEvent, MemoryObservation, MemorySource } from './types.ts'

const recallTools = new Set(['recall', 'memory_recall', 'session_event_read', 'session_event_search', 'session_search'])
const bodyKeys = new Set(['content', 'text', 'newText', 'oldText', 'new_string', 'old_string', 'replacement', 'replace', 'find'])
const object = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
function messageOf(event: MemoryEvent): Message | null {
  try { return deriveEventMessage(event as SessionEvent) } catch { return null }
}
function withoutFileBodies(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutFileBodies)
  const record = object(value)
  if (record === undefined) return value
  return Object.fromEntries(Object.entries(record).map(([key, child]) => [key,
    bodyKeys.has(key) && typeof child === 'string' ? { omittedFileBodyChars: child.length } : withoutFileBodies(child),
  ]))
}
function attachmentText(type: string, value: unknown): string {
  const attachment = object(value)
  const details: Record<string, string | number> = {}
  for (const key of ['id', 'key', 'path', 'uri', 'url', 'name', 'mimeType', 'mime', 'byteLength', 'size', 'width', 'height']) {
    const detail = attachment?.[key]
    if (typeof detail === 'string') {
      if ((key === 'uri' || key === 'url') && /^data:/iu.test(detail)) continue
      details[key] = detail
    } else if (typeof detail === 'number' && Number.isFinite(detail)) details[key] = detail
  }
  return `[${type} reference ${JSON.stringify(details)}]`
}
function renderSource(message: Message, toolName?: string): string {
  const lines: string[] = []
  for (const block of message.content) {
    if (block.type === 'text') lines.push(block.text)
    else if (block.type === 'image' || block.type === 'file') lines.push(attachmentText(block.type, block.attachment))
    else if (block.type === 'tool-call' && !recallTools.has(block.name)) {
      let args: unknown = block.arguments
      try { args = JSON.parse(block.arguments) } catch { /* Retain malformed arguments as source facts. */ }
      if (isRecallFileMutationTool(block.name)) args = withoutFileBodies(args)
      lines.push(`[tool request, not proof of success] ${block.name} ${JSON.stringify(args)}`)
    }
  }
  const body = lines.filter(Boolean).join('\n')
  if (message.role === 'tool' && (body || message.isError)) {
    return `[tool ${message.isError ? 'error' : 'result'} ${JSON.stringify(toolName ?? 'unknown')}]\n${body || '(no error text)'}`
  }
  return body ? `[${message.role}]\n${body}` : ''
}

export function collectMemorySources(events: readonly MemoryEvent[]): MemorySource[] {
  const ordered = events.every((event, i) => Number.isSafeInteger(event.seq) && (i === 0 || event.seq >= events[i - 1]!.seq))
    ? events : events.filter(event => Number.isSafeInteger(event.seq)).sort((left, right) => left.seq - right.seq)
  return collectOrderedSources(ordered, new Map())
}

const NO_RULES = { constraints: Object.freeze([]), revocations: Object.freeze([]), revocationPositions: Object.freeze([]) }

/** The fold owns the call-name index across ordered append slices. */
export function collectOrderedSources(events: readonly MemoryEvent[], toolNames: Map<string, string>): MemorySource[] {
  const sources: MemorySource[] = []
  // Resolve each result against prior calls only; later reused IDs cannot rewrite old source eligibility.
  for (const event of events) {
    if (!Number.isSafeInteger(event.seq) || event.seq < 0) continue
    if (event.type === 'tool/call') {
      const data = object(event.data)
      if (typeof data?.callId === 'string' && typeof data.name === 'string') toolNames.set(data.callId, data.name)
    }
    if (!['user/message', 'assistant/message', 'tool/result'].includes(event.type ?? '')) continue
    const surfaceOp = (event as MemoryEvent & { surfaceOp?: unknown }).surfaceOp
    if (typeof surfaceOp === 'object' && surfaceOp !== null) continue
    const message = messageOf(event)
    if (message === null) continue
    if (event.type === 'assistant/message') {
      for (const block of message.content) if (block.type === 'tool-call') toolNames.set(block.id, block.name)
    }
    if (message.role === 'user' && message.source.kind !== 'user') continue
    if (message.role === 'tool' && recallTools.has(toolNames.get(message.toolCallId) ?? '')) continue
    const rendered = renderSource(message, message.role === 'tool' ? toolNames.get(message.toolCallId) : undefined)
    if (!rendered) continue
    const text = event.type === 'assistant/message' && object(event.data)?.interrupted === true
      ? `[interrupted assistant response]\n${rendered}` : rendered
    const userText = message.role === 'user' ? message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') : ''
    const rules = message.role === 'user' ? userRuleEvidence(userText, event.seq) : NO_RULES
    sources.push(Object.freeze({ seq: event.seq, text,
      time: Number.isSafeInteger(event.time) && event.time! >= 0 ? event.time! : 0,
      protected: rules.constraints.length > 0, constraints: rules.constraints, revocations: rules.revocations,
      revocationPositions: rules.revocationPositions }))
  }
  return sources
}

/** Index real evidence once, even when a message revokes several different rules. */
export function revocationCheck(sources: readonly MemorySource[]) {
  const constraints = new Map<string, MemoryConstraintEvidence>()
  // Index each revocation once. Repeated clauses keep their last position so
  // a later reassertion cannot be cancelled by an earlier permission.
  const bySeq = new Map<number, Map<string, Map<string, number>>>()
  function add(source: MemorySource): void {
    for (const rule of source.constraints) constraints.set(rule.id, rule)
    if (!source.revocations.length) return
    const targets = new Map<string, Map<string, number>>()
    for (const [index, text] of source.revocations.entries()) {
      for (const key of revocationKeys(text)) {
        const positions = targets.get(key) ?? new Map<string, number>()
        positions.set(text, source.revocationPositions?.[index] ?? -1)
        targets.set(key, positions)
      }
    }
    bySeq.set(source.seq, targets)
  }

  function matches(id: string, seq: number): Set<string> {
    const texts = new Set<string>()
    const rule = constraints.get(id)
    const targets = bySeq.get(seq)
    if (!rule || !targets || seq < rule.sourceSeq) return texts
    const index = Number(id.split(':')[2])
    for (const key of constraintKeys(rule.text)) {
      for (const [text, position] of targets.get(key) ?? []) {
        if (seq > rule.sourceSeq || position > index) texts.add(text)
      }
    }
    return texts
  }

  function permits(previous: MemoryObservation, next: MemoryObservation): boolean {
    return !previous.protected || (previous.constraintIds.length > 0 && previous.constraintIds.every(id =>
      next.sourceEventSeqs.some(seq => matches(id, seq).size > 0)))
  }

  function revokedPins(pins: readonly MemoryObservation[], seq: number): Map<string, string[]> {
    const result = new Map<string, string[]>()
    for (const pin of pins) {
      const clauses = pin.constraintIds.map(id => matches(id, seq))
      for (const text of clauses[0] ?? []) {
        if (!clauses.every(clause => clause.has(text))) continue
        const ids = result.get(text) ?? []
        ids.push(pin.id)
        result.set(text, ids)
      }
    }
    return result
  }

  for (const source of sources) add(source)
  return { constraints, permits, revokedPins, add }
}

export function canSupersedeProtected(previous: MemoryObservation, next: MemoryObservation, events: readonly MemoryEvent[]): boolean {
  return revocationCheck(collectMemorySources(events)).permits(previous, next)
}

/** Follow replacement provenance instead of comparing non-monotonic surface seqs. */
export function regionProvenance(events: readonly MemoryEvent[], regionSeqs: readonly number[]): ReadonlySet<number> {
  let bySeq: Map<number, MemoryEvent> | undefined
  const visited = new Set<number>()
  const pending = [...regionSeqs]
  while (pending.length > 0) {
    const seq = pending.pop()!
    if (!Number.isSafeInteger(seq) || seq < 0 || visited.has(seq)) continue
    let event: MemoryEvent | undefined = events[seq]
    if (event?.seq !== seq) {
      bySeq ??= new Map(events.map(item => [item.seq, item]))
      event = bySeq.get(seq)
    }
    if (!event) continue
    visited.add(seq)
    for (const sourceSeq of event.sourceEventSeqs ?? []) {
      if (Number.isSafeInteger(sourceSeq) && sourceSeq >= 0 && sourceSeq < seq) pending.push(sourceSeq)
    }
  }
  return visited
}

export function memorySourcesForRegion(events: readonly MemoryEvent[], regionSeqs: readonly number[]): ReadonlySet<number> {
  const selected = regionProvenance(events, regionSeqs)
  return new Set(collectMemorySources(events).filter(source => selected.has(source.seq)).map(source => source.seq))
}
