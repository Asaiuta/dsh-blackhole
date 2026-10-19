/** Explicit research entry point; intentionally absent from the production router and package exports. */
import { estimateEntryTokens } from './instant.ts'
import { selectBudget } from './budget.ts'
import type { BudgetCandidate } from './budget.ts'
import type { EvidenceLedger, EvidenceRef } from './evidence-ledger.ts'
import { foldTaskState } from './task-state.ts'
import type { TaskObservation, TaskState } from './task-state.ts'

export type CandidateId = 'C0' | 'C1' | 'C5-C0' | 'C5-C1'
export interface CandidateCheckpoint {
  readonly candidate: CandidateId
  readonly text: string
  readonly tokens: number
  readonly state?: TaskState
  readonly stateSources: readonly EvidenceRef[]
  readonly omittedStateItems: number
}

/** Only result rows in the actual index section change; quoted #N lines in user text stay intact. */
export function stripIndexArguments(checkpoint: string): string {
  let inIndex = false
  return checkpoint.split('\n').map((line) => {
    if (line.startsWith('## ')) inIndex = line.startsWith('## 结果索引')
    if (!inIndex) return line
    const flagged = line.endsWith(' !')
    const row = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*))?$/u.exec(flagged ? line.slice(0, -2) : line)
    if (!row) return line
    return `#${row[1]} ${row[2]}${row[3] === undefined ? '' : `@${row[3]}`}${flagged ? ' !' : ''}`
  }).join('\n')
}

const preview = (text: string, chars = 240): string => {
  const points = [...text]
  return JSON.stringify(points.length > chars ? `${points.slice(0, chars).join('')}… [partial; recall source]` : text)
}

function renderState(state: TaskState, budget: number): { text: string; sources: EvidenceRef[]; omitted: number } {
  const candidates: BudgetCandidate[] = []
  const sources = new Map<string, readonly EvidenceRef[]>()
  const add = (id: string, label: string, text: string, refs: readonly EvidenceRef[], priority: number, mandatory = false): void => {
    const line = `S ${label} ${[...new Set(refs.map((ref) => `#${ref.seq}`))].join(',')} ${text}`
    candidates.push({ id, text: line, kind: 'state', cost: estimateEntryTokens(`${line}\n`), priority, mandatory,
      dependsOn: ['state-header'], sourceSeqs: refs.map((ref) => ref.seq), coverage: [label] })
    sources.set(id, refs)
  }
  const header = '## 当前任务线索（原话与工具观察；助手计划不代表用户授权）'
  candidates.push({ id: 'state-header', text: header, kind: 'state', cost: estimateEntryTokens(`${header}\n`),
    priority: 10000, mandatory: true, dependsOn: [], sourceSeqs: [], coverage: [] })
  const item = (value: TaskObservation | undefined, priority: number, mandatory = false): void => {
    if (value) add(value.kind, value.kind, preview(value.text), value.sources, priority, mandatory)
  }
  item(state.request, 9000, true)
  const verification = state.latestVerification
  if (verification) add('verification', 'verification', `${verification.outcome}; ${verification.status}; command=${preview(verification.command, 120)}`,
    verification.sources, 8000, true)
  item(state.latestMutation, 7000)
  item(state.blockerClaim, 6500)
  item(state.plan, 6000)
  for (const [index, failure] of state.failedAttempts.slice(-3).entries()) {
    add(`failure:${index}`, 'failed-attempt', preview(failure.text), failure.sources, 5000 + index)
  }
  const plan = selectBudget(candidates, budget, { omissionFor: (omitted) => {
    const text = `S omitted ${omitted.length} 条状态线索未入上下文；完整来源仍可回查。`
    return { id: 'state-omission', text, kind: 'pointer', cost: estimateEntryTokens(`${text}\n`), priority: 0,
      mandatory: false, dependsOn: [], sourceSeqs: [], coverage: [] }
  } })
  const selected = new Set(plan.selected.map((candidate) => candidate.id))
  const text = [...candidates.filter((candidate) => selected.has(candidate.id)).map((candidate) => candidate.text),
    ...(plan.omission ? [plan.omission.text] : [])].join('\n')
  if (estimateEntryTokens(text) > budget) throw new Error('STATE_BUDGET_EXCEEDED')
  return { text, sources: candidates.filter((candidate) => selected.has(candidate.id)).flatMap((candidate) => sources.get(candidate.id) ?? []),
    omitted: plan.omitted.length }
}

export function compileCandidate(ledger: EvidenceLedger, baseline: string, candidate: CandidateId,
  { maxTokens = 8192, stateBudget = 768 }: { maxTokens?: number; stateBudget?: number } = {}): CandidateCheckpoint {
  if (!['C0', 'C1', 'C5-C0', 'C5-C1'].includes(candidate)) throw new Error('unknown experimental candidate')
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || !Number.isSafeInteger(stateBudget) || stateBudget < 1) throw new Error('invalid candidate budget')
  const base = candidate === 'C1' || candidate === 'C5-C1' ? stripIndexArguments(baseline) : baseline
  const state = candidate.startsWith('C5-') ? foldTaskState(ledger) : undefined
  const rendered = state ? renderState(state, stateBudget) : undefined
  for (const ref of rendered?.sources ?? []) ledger.resolve(ref)
  const text = rendered ? `${rendered.text}\n\n${base}` : base
  const tokens = estimateEntryTokens(text)
  if (tokens > maxTokens) throw new Error(`CANDIDATE_BUDGET_EXCEEDED: ${candidate} needs ${tokens}, cap ${maxTokens}; baseline records were not dropped`)
  return { candidate, text, tokens, ...(state ? { state } : {}), stateSources: rendered?.sources ?? [], omittedStateItems: rendered?.omitted ?? 0 }
}
