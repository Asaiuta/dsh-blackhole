import { countTokens, estimateEntryTokens } from '../instant.ts'
import { inlineMemoryContent } from './ledger.ts'
import type { MemoryLedger, MemoryObservation, MemoryProjection, MemoryReflection } from './types.ts'

export const MEMORY_START = '<!-- dsh-blackhole:om:v2:start -->'
export const MEMORY_END = '<!-- dsh-blackhole:om:v2:end -->'
const HEADER = '## Observational memory'
const relevancePriority = { low: 0, medium: 1, high: 2, critical: 3 } as const

interface Candidate {
  readonly id: string
  readonly kind: 'observation' | 'reflection'
  readonly line: string
  readonly protected: boolean
  readonly priority: number
  readonly time: number
  readonly lastSource: number
}

function escapeContent(content: string): string {
  return content.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

function observationProtected(observation: MemoryObservation): boolean {
  return observation.protected
}

function anchors(seqs: readonly number[]): string {
  return [...new Set(seqs)].sort((left, right) => left - right).map(seq => `#${seq}`).join(' ')
}

function observationCandidate(observation: MemoryObservation): Candidate {
  const protectedValue = observationProtected(observation)
  const content = observation.derived && !inlineMemoryContent(observation.content)
    ? `Read the full user ${protectedValue ? 'rule' : 'correction'} with recall "#${observation.sourceEventSeqs[0]}" before acting.`
    : observation.content
  return {
    id: observation.id, kind: 'observation', protected: protectedValue,
    priority: relevancePriority[observation.relevance], time: observation.time,
    lastSource: observation.sourceEventSeqs.reduce((last, seq) => Math.max(last, seq), -1),
    line: `- O ${observation.id} [${observation.relevance}${protectedValue ? ', protected' : ''}] ${anchors(observation.sourceEventSeqs)}: ${escapeContent(content)}`,
  }
}

function reflectionCandidate(reflection: MemoryReflection, supports: readonly MemoryObservation[]): Candidate {
  const sourceSeqs = supports.flatMap(support => [...support.sourceEventSeqs])
  const protectedValue = supports.some(observationProtected)
  return {
    id: reflection.id, kind: 'reflection', protected: protectedValue,
    priority: relevancePriority[reflection.relevance], time: reflection.time,
    lastSource: sourceSeqs.reduce((last, seq) => Math.max(last, seq), -1),
    line: `- R ${reflection.id} [${reflection.relevance}${protectedValue ? ', protected' : ''}] supports ${reflection.supportingObservationIds.join(' ')} ${anchors(sourceSeqs)}: ${escapeContent(reflection.content)}`,
  }
}

function omissionHint(count: number, protectedCount: number, compact: boolean): string {
  return compact
    ? `Omitted ${count} (${protectedCount} protected); recall "om:list" (max 8 sources/query).`
    : `Omitted ${count} (${protectedCount} protected); use recall query "om:list", "om:<id>" or "#seq" (max 8 sources/query).`
}

/** Render complete source-addressed lines within one total, deterministic token cap. */
export function renderMemoryProjection(
  ledger: MemoryLedger,
  options: { maxTokens: number; sourceSeqs?: ReadonlySet<number> },
): MemoryProjection {
  if (!Number.isSafeInteger(options.maxTokens) || options.maxTokens < 0) {
    throw new RangeError('maxTokens must be a non-negative safe integer')
  }
  const sourceVisible = (observation: MemoryObservation): boolean =>
    options.sourceSeqs === undefined || observation.sourceEventSeqs.every(seq => options.sourceSeqs!.has(seq))
  const candidates: Candidate[] = ledger.activeObservations.filter(sourceVisible).map(observationCandidate)
  for (const reflection of ledger.activeReflections) {
    const supports = reflection.supportingObservationIds.map(id => ledger.observations.get(id))
    if (supports.length === 0 || supports.some(support => support === undefined || !sourceVisible(support))) continue
    candidates.push(reflectionCandidate(reflection, supports as MemoryObservation[]))
  }
  candidates.sort((left, right) => Number(right.protected) - Number(left.protected)
    || right.priority - left.priority || right.time - left.time || right.lastSource - left.lastSource
    || left.id.localeCompare(right.id))
  const selected = new Set<string>()

  function render(compact: boolean): string {
    if (candidates.length === 0) return ''
    const lines = candidates.filter(candidate => selected.has(candidate.id)).map(candidate => candidate.line)
    const omitted = candidates.filter(candidate => !selected.has(candidate.id))
    return [MEMORY_START, HEADER, ...lines,
      ...(omitted.length === 0 ? [] : [omissionHint(omitted.length, omitted.filter(candidate => candidate.protected).length, compact)]),
      MEMORY_END,
    ].join('\n')
  }

  function result(text: string): MemoryProjection {
    return {
      text, tokens: estimateEntryTokens(text),
      observationIds: candidates.filter(candidate => candidate.kind === 'observation' && selected.has(candidate.id)).map(candidate => candidate.id),
      reflectionIds: candidates.filter(candidate => candidate.kind === 'reflection' && selected.has(candidate.id)).map(candidate => candidate.id),
      omittedIds: candidates.filter(candidate => !selected.has(candidate.id)).map(candidate => candidate.id),
      omittedProtectedIds: candidates.filter(candidate => candidate.protected && !selected.has(candidate.id)).map(candidate => candidate.id),
    }
  }

  if (candidates.length === 0 || options.maxTokens === 0) return result('')
  for (const candidate of candidates) selected.add(candidate.id)
  const complete = render(false)
  if (estimateEntryTokens(complete) <= options.maxTokens) return result(complete)
  selected.clear()

  // Reserve the omission pointer before considering any line. Never trim a line
  // after rendering: its ID, support IDs and every source anchor are indivisible.
  let compact = estimateEntryTokens(render(false)) > options.maxTokens
  if (estimateEntryTokens(render(compact)) > options.maxTokens) return result('')
  // Lines are newline-separated: non-whitespace token counts and UTF-16
  // lengths add exactly. Avoid rendering the entire ledger for every pin.
  const frame = [MEMORY_START, HEADER, MEMORY_END].join('\n')
  let chars = frame.length
  let tokens = countTokens(frame)
  let protectedLeft = candidates.filter(candidate => candidate.protected).length
  for (const candidate of candidates) {
    const remaining = candidates.length - selected.size - 1
    const pins = protectedLeft - Number(candidate.protected)
    const hint = remaining ? omissionHint(remaining, pins, compact) : ''
    const nextChars = chars + candidate.line.length + 1
    if (nextChars + hint.length + Number(!!hint) > options.maxTokens * 4) continue
    const nextTokens = tokens + countTokens(candidate.line)
    if (nextTokens + countTokens(hint) > options.maxTokens) continue
    selected.add(candidate.id)
    chars = nextChars
    tokens = nextTokens
    protectedLeft = pins
  }
  if (compact && estimateEntryTokens(render(false)) <= options.maxTokens) compact = false
  const text = render(compact)
  if (estimateEntryTokens(text) > options.maxTokens) throw new Error('OM projection exceeded its total token budget')
  return result(text)
}

/** Remove complete OM-owned regions only; other checkpoint sections stay byte-for-byte intact. */
export function stripMemoryProjection(text: string): string {
  return text.replace(/<!-- dsh-blackhole:om:v2:start -->[\s\S]*?<!-- dsh-blackhole:om:v2:end -->/gu, '')
}
