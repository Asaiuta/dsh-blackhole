/** Select complete, source-addressable history records before a worker is dispatched. */
import { recallQueryTerms } from '../recall-regex.ts'
import type { MemoryLedger, MemoryObservation, MemoryReflection, MemorySource, MemoryStage } from './types.ts'

export const MEMORY_WORKER_MAX_ITEMS = 128
// Optional context must stay bounded even on a large or unknown model window.
export const MAX_HISTORY_TOKENS = 8192

interface HistoryGroup {
  observation?: MemoryObservation
  reflection?: MemoryReflection
}

const priority = { low: 0, medium: 1, high: 2, critical: 3 } as const
const newestFirst = (a: { time: number; id: string }, b: { time: number; id: string }) =>
  b.time - a.time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
const lastSource = (record: MemoryObservation) => record.sourceEventSeqs.reduce((latest, seq) => Math.max(latest, seq), -1)

function terms(text: string): Set<string> {
  const words = new Set(recallQueryTerms(text.toLowerCase()))
  // Chinese corrections commonly change the verb or value within a single word run.
  for (const match of text.matchAll(/(?=(\p{Script=Han}{2}))/gu)) words.add(match[1]!)
  return words
}

function relatedHistory(
  observations: readonly MemoryObservation[], reflections: readonly MemoryReflection[], evidence: string,
): HistoryGroup[] {
  if (!observations.length && !reflections.length) return []
  const query = terms(evidence)
  return [...observations, ...reflections].map(record => {
    let matches = 0
    for (const term of terms(record.content)) if (query.has(term)) matches++
    return { record, matches, named: query.has(record.id) }
  }).sort((a, b) => Number(b.named) - Number(a.named) || b.matches - a.matches
    || priority[b.record.relevance] - priority[a.record.relevance] || newestFirst(a.record, b.record))
    .slice(0, MEMORY_WORKER_MAX_ITEMS)
    .map(({ record }) => 'sourceEventSeqs' in record ? { observation: record } : { reflection: record })
}

/** A displayed drop target always has a displayed, complete supporting reflection. */
function dropGroups(observations: readonly MemoryObservation[], reflections: readonly MemoryReflection[]): HistoryGroup[] {
  const supports = new Map<string, { reflection: MemoryReflection; size: number }>()
  for (const reflection of reflections) {
    const size = JSON.stringify(reflection).length
    for (const id of reflection.supportingObservationIds) {
      const old = supports.get(id)
      if (!old || size < old.size || (size === old.size && newestFirst(reflection, old.reflection) < 0)) {
        supports.set(id, { reflection, size })
      }
    }
  }
  return observations.filter(record => !record.protected && supports.has(record.id))
    .map(observation => ({ observation, reflection: supports.get(observation.id)!.reflection }))
}

export function planHistory(
  stage: MemoryStage, ledger: MemoryLedger, throughSeq: number, sources: readonly MemorySource[],
  automatic: readonly MemoryObservation[],
) {
  const active = ledger.activeObservations.filter(record => !record.derived && lastSource(record) <= throughSeq)
  const targets = new Set(automatic.flatMap(record => record.supersedes))
  const required = active.filter(record => stage === 'reflector'
    ? lastSource(record) > ledger.reflectedThroughSeq : targets.has(record.id)).sort(newestFirst)
  if (required.length > MEMORY_WORKER_MAX_ITEMS) {
    throw new Error(`${stage} scope exceeds 128 observations; batch throughSeq before advancing the cursor`)
  }
  const requiredIds = new Set(required.map(record => record.id))
  const reflections = ledger.activeReflections.filter(record => record.supportingObservationIds.every(id => {
    const support = ledger.observations.get(id)
    return support !== undefined && lastSource(support) <= throughSeq
  }))
  const groups = stage === 'dropper' ? dropGroups(active, reflections)
    : relatedHistory(active.filter(record => !requiredIds.has(record.id)), reflections,
      [...sources.map(source => source.text), ...required.map(record => record.content)].join('\n'))

  // Price the exact JSON growth including commas. Never clip a record or split a support pair.
  function select(chars: number) {
    const observations = [...required]
    const selected = new Map<string, MemoryReflection>()
    for (const { observation, reflection } of groups) {
      if (chars <= 0 || observations.length + selected.size >= MEMORY_WORKER_MAX_ITEMS) break
      const addReflection = reflection !== undefined && !selected.has(reflection.id)
      const count = Number(observation !== undefined) + Number(addReflection)
      if (observations.length + selected.size + count > MEMORY_WORKER_MAX_ITEMS) continue
      let cost = observation ? JSON.stringify(observation).length + Number(observations.length > 0) : 0
      if (addReflection) cost += JSON.stringify(reflection).length + Number(selected.size > 0)
      if (cost > chars) continue
      if (observation) observations.push(observation)
      if (addReflection) selected.set(reflection.id, reflection)
      chars -= cost
    }
    return { observations, reflections: [...selected.values()] }
  }
  return {
    reviewObservationIds: stage === 'reflector' ? [...requiredIds] : [],
    needsDropPair: stage === 'dropper' && groups.length > 0,
    select,
  }
}
