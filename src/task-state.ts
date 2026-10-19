/** Experimental, conservative projections. Claims are never promoted to observed tool facts. */
import { parseRequirementText } from './requirements.ts'
import type { EvidenceLedger, EvidenceRef, EvidenceNode, EvidenceLink } from './evidence-ledger.ts'

export interface TaskObservation {
  readonly kind: 'user-request' | 'user-rule' | 'revocation-needs-review' | 'assistant-plan' | 'assistant-blocker' | 'failed-attempt' | 'mutation-attempt'
  readonly text: string
  readonly sources: readonly EvidenceRef[]
}
export interface TaskVerification {
  readonly command: string
  readonly callSeq: number
  readonly resultSeq: number
  readonly callId: string
  readonly exitCode?: number
  readonly outcome: 'exit-zero' | 'exit-nonzero' | 'tool-error' | 'unknown'
  readonly status: 'observed-at-prefix' | 'stale-after-mutation'
  readonly sources: readonly EvidenceRef[]
}
export interface TaskState {
  readonly version: 1
  readonly snapshotSha256: string
  readonly foldedThroughSeq: number
  readonly request?: TaskObservation
  readonly rules: readonly TaskObservation[]
  readonly plan?: TaskObservation
  readonly blockerClaim?: TaskObservation
  readonly failedAttempts: readonly TaskObservation[]
  readonly latestMutation?: TaskObservation
  readonly latestVerification?: TaskVerification
}

const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' ? value as Record<string, unknown> : {}
const content = (node: EvidenceNode): Record<string, unknown>[] => (node.message.content as unknown[]).map(record)
const parseArgs = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'string') return record(value)
  try { return record(JSON.parse(value)) } catch { return {} }
}
const mutation = (name: string): boolean => /(?:^|[._:/-])(?:write|edit|multiedit|multi_edit|create|apply_patch|patch|str_replace|write_file|edit_file|create_file)$/iu.test(name)
const checking = (command: string): boolean => {
  // Only a simple verification command can exempt itself from potential-mutation tracking.
  // Compound shell text may modify sources after a test, or merely print the word "test".
  if (/[;&|<>`\r\n]|\$\(/u.test(command)) return false
  return /^(?:cargo\s+(?:test|check|build)|(?:npm|pnpm|yarn)\s+(?:test|check|build|typecheck|run\s+(?:test|check|build|typecheck))|(?:npx|pnpm\s+exec)\s+tsc|tsc|pytest|ctest)(?=\s|$)/iu.test(command.trim())
}
const continuation = (text: string): boolean => /^(?:继续|开始|接着|好的|好|continue|go|start)[。.!！\s]*$/iu.test(text.trim())

/** Rebuild from one immutable snapshot; incremental cross-snapshot carry is intentionally not guessed. */
export function foldTaskState(ledger: EvidenceLedger): TaskState {
  const bySeq = new Map(ledger.events.map((node) => [node.seq, node]))
  let request: TaskObservation | undefined
  let plan: TaskObservation | undefined
  let blockerClaim: TaskObservation | undefined
  let latestMutation: TaskObservation | undefined
  let latestVerification: TaskVerification | undefined
  const mutations: { callSeq: number; callBlock: number; callId: string; observation: TaskObservation }[] = []
  const rules: TaskObservation[] = []
  const failedAttempts: TaskObservation[] = []
  const observation = (kind: TaskObservation['kind'], seq: number, field: (string | number)[], start?: number, end?: number): TaskObservation => {
    const source = ledger.cite(seq, field, start, end)
    return Object.freeze({ kind, text: ledger.resolve(source), sources: Object.freeze([source]) })
  }
  const resultInfo = (link: EvidenceLink): { body: Record<string, unknown>; field: (string | number)[]; metaField: (string | number)[]; text: string } => {
    const node = bySeq.get(link.resultSeq)!
    const body = link.resultBlock === null ? node.message : content(node)[link.resultBlock]
    const field = link.resultBlock === null ? ['content'] : ['content', link.resultBlock, 'content']
    const metaField = link.resultBlock === null ? [] : ['content', link.resultBlock]
    const blocks = Array.isArray(body.content) ? body.content.map(record) : []
    return { body, field, metaField, text: blocks.filter((block) => block.type === 'text').map((block) => String(block.text ?? '')).join('\n') }
  }
  for (const node of ledger.events) {
    const source = record(node.message.source)
    const isUser = node.message.role === 'user' && (source.kind === undefined || source.kind === 'user')
      && source.form !== 'snapshot' && !content(node).some((block) => block.type === 'tool-result')
    for (const [index, block] of content(node).entries()) {
      if (block.type === 'text' && typeof block.text === 'string') {
        const field: (string | number)[] = ['content', index, 'text']
        if (isUser && block.text.trim()) {
          if (!continuation(block.text)) {
            request = observation('user-request', node.seq, field)
            // A new substantive user turn invalidates old assistant plans/claims.
            plan = undefined; blockerClaim = undefined
          }
          const extracted = parseRequirementText(block.text, node.seq)
          if (extracted.some((item) => item.kind !== 'goal')) rules.push(observation(
            extracted.some((item) => item.kind === 'revocation') ? 'revocation-needs-review' : 'user-rule', node.seq, field))
        }
        if (node.message.role === 'assistant') {
          for (const match of block.text.matchAll(/[^\r\n]+/gu)) {
            const line = match[0]
            if (/^\s*(?:[-*]\s*)?(?:下一步|接下来|待办|计划|next step|next action|todo)\s*[:：]/iu.test(line)) {
              plan = observation('assistant-plan', node.seq, field, match.index, match.index + line.length)
            }
            if (/^\s*(?:[-*]\s*)?(?:阻塞|卡在|blocker|blocked)\s*[:：]/iu.test(line)) {
              blockerClaim = observation('assistant-blocker', node.seq, field, match.index, match.index + line.length)
            }
          }
        }
      }
      if (node.message.role === 'assistant' && block.type === 'tool-call' && typeof block.name === 'string'
        && (mutation(block.name) || typeof parseArgs(block.arguments).command === 'string') && block.arguments !== undefined) {
        mutations.push({ callSeq: node.seq, callBlock: index, callId: String(block.id),
          observation: observation('mutation-attempt', node.seq, ['content', index, 'arguments']) })
      }
    }
    for (const link of ledger.links.filter((candidate) => candidate.resultSeq === node.seq)) {
      const call = content(bySeq.get(link.callSeq)!)[link.callBlock]
      const args = parseArgs(call.arguments)
      const info = resultInfo(link)
      const resultRef = ledger.cite(node.seq, info.field)
      const callRef = ledger.cite(link.callSeq, ['content', link.callBlock, 'arguments'])
      const metadataRefs = ['exitCode', 'exit_code', 'isError'].filter((key) => Object.hasOwn(info.body, key))
        .map((key) => ledger.cite(node.seq, [...info.metaField, key]))
      const evidence = Object.freeze([callRef, resultRef, ...metadataRefs])
      const explicitExit = typeof info.body.exitCode === 'number' ? info.body.exitCode
        : typeof info.body.exit_code === 'number' ? info.body.exit_code : undefined
      // stdout is arbitrary program output. Only typed host exit metadata is an exit code.
      const reportedExit = explicitExit
      const exitCode = reportedExit !== undefined && Number.isSafeInteger(reportedExit) ? reportedExit : undefined
      if (info.body.isError === true || exitCode !== undefined && exitCode !== 0) {
        failedAttempts.push(Object.freeze({ kind: 'failed-attempt', text: info.text || '(empty tool failure)', sources: evidence }))
      }
      if (typeof args.command === 'string' && checking(args.command)) {
        latestVerification = { command: args.command, callSeq: link.callSeq, resultSeq: node.seq, callId: link.callId,
          ...(exitCode === undefined ? {} : { exitCode }),
          outcome: info.body.isError === true ? 'tool-error' : exitCode === 0 ? 'exit-zero' : exitCode === undefined ? 'unknown' : 'exit-nonzero',
          status: 'observed-at-prefix', sources: evidence }
      }
    }
  }
  // Shell commands may mutate files. Track completion too: a write launched before a test
  // and completed after it still invalidates that observation. Pending writes remain uncertain.
  let latestMutationActivity = -1
  for (const attempt of mutations) {
    if (attempt.callId === latestVerification?.callId) continue
    const results = ledger.links.filter((link) => link.callSeq === attempt.callSeq && link.callBlock === attempt.callBlock)
    const completedAt = results.length ? Math.max(...results.map((link) => link.resultSeq)) : undefined
    const sources = [...attempt.observation.sources, ...results.map((link) => ledger.cite(link.resultSeq, resultInfo(link).field))]
    const activity = Math.max(attempt.callSeq, completedAt ?? attempt.callSeq)
    if (activity >= latestMutationActivity) {
      latestMutation = Object.freeze({ ...attempt.observation, sources: Object.freeze(sources) })
      latestMutationActivity = activity
    }
    if (latestVerification && (completedAt === undefined || completedAt >= latestVerification.callSeq)) {
      latestVerification = { ...latestVerification, status: 'stale-after-mutation' }
    }
  }
  return Object.freeze({ version: 1, snapshotSha256: ledger.snapshotSha256,
    foldedThroughSeq: ledger.events.at(-1)?.seq ?? 0, ...(request ? { request } : {}), rules: Object.freeze(rules),
    ...(plan ? { plan } : {}), ...(blockerClaim ? { blockerClaim } : {}), failedAttempts: Object.freeze(failedAttempts),
    ...(latestMutation ? { latestMutation } : {}), ...(latestVerification ? { latestVerification: Object.freeze(latestVerification) } : {}) })
}
