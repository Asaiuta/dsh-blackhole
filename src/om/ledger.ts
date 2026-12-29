import { createHash } from 'node:crypto'
import { collectMemorySources, collectOrderedSources, revocationCheck } from './sources.ts'
import { constraintIdsMatch, legacyPinText } from './protection.ts'
import type {
  DropBatch, MemoryEvent, MemoryLedger, MemoryObservation, MemoryReflection,
  MemorySource, MemoryWorkerUsage, ObservationBatch, ReflectionBatch,
} from './types.ts'

export const OM_OBSERVATIONS = 'plugin:dsh-blackhole/om/v2/observations'
export const OM_REFLECTIONS = 'plugin:dsh-blackhole/om/v2/reflections'
export const OM_DROPS = 'plugin:dsh-blackhole/om/v2/drops'

export function memoryId(kind: 'observation' | 'reflection', content: string, version?: string): string {
  const input = `${kind}\0${content}${version ? `\0${version}` : ''}`
  return createHash('sha256').update(input).digest('hex').slice(0, 12)
}

export function isMemoryId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{12}$/u.test(value)
}

const nonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function objectShape(value: unknown, required: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set([...required, ...optional])
  return required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => allowed.has(key))
}

export function inlineMemoryContent(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2000 && value.trim().length > 0
    && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(value)
}

/** Keep wire records bounded. The event log already holds the authoritative text. */
export function needsRuleReplay(source: MemorySource, activePinCount: number): boolean {
  return source.constraints.length + source.revocations.length >= 128
    || source.constraints.some(rule => !inlineMemoryContent(rule.text))
    || source.revocations.some(text => !inlineMemoryContent(text))
    || (source.revocations.length > 0 && activePinCount + source.constraints.length > 128)
}

/** Host records exact user clauses even when the model returns no facts. */
export function automaticObservations(
  sources: readonly MemorySource[], activePins: Iterable<MemoryObservation>,
  check: ReturnType<typeof revocationCheck> | undefined, derive = false,
): MemoryObservation[] {
  const records: MemoryObservation[] = []
  const candidates = check && sources.some(source => source.revocations.length) ? [...activePins] : undefined
  for (const source of [...sources].sort((left, right) => left.seq - right.seq)) {
    for (const rule of source.constraints) {
      if (rule.sourceSeq !== source.seq || !/^c:\d+:\d+$/u.test(rule.id) || !rule.text.trim() || (!derive && !inlineMemoryContent(rule.text))) throw new Error('invalid or oversized source constraint')
      const pin: MemoryObservation = {
        id: memoryId('observation', rule.text, `pin:${rule.id}`), content: rule.text, time: source.time, relevance: 'high',
        sourceEventSeqs: [source.seq], constraintIds: [rule.id], protected: true, supersedes: [],
      }
      records.push(pin)
      candidates?.push(pin)
    }
    if (!source.revocations.length || !check || !candidates) continue
    const revoked = check.revokedPins(candidates, source.seq)
    for (const text of new Set(source.revocations)) {
      const next: MemoryObservation = { id: memoryId('observation', text, `revocation:${source.seq}`),
        content: text, time: source.time, relevance: 'high', sourceEventSeqs: [source.seq], constraintIds: [], protected: false, supersedes: [] }
      const supersedes = [...new Set(revoked.get(text))]
      if (!derive && (supersedes.length > 128 || !inlineMemoryContent(text))) throw new Error('user revocation exceeds complete batch limits')
      if (supersedes.length > 0) records.push({ ...next, supersedes })
    }
  }
  return derive ? records.map(record => ({ ...record, derived: true })) : records
}

function relevanceShape(value: unknown): boolean {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'critical'
}

function uniqueArray<T>(value: unknown, predicate: (entry: unknown) => entry is T, nonEmpty = false): value is T[] {
  if (!Array.isArray(value) || value.length > 128 || (nonEmpty && value.length === 0)) return false
  const seen = new Set<unknown>()
  for (const entry of value) {
    if (!predicate(entry) || seen.has(entry)) return false
    seen.add(entry)
  }
  return true
}

const CACHE_COUNTERS = ['cacheReadTokens', 'cacheWriteTokens']

function validCacheCounters(value: Record<string, unknown>): boolean {
  return CACHE_COUNTERS.every(key => value[key] === undefined || nonNegativeInteger(value[key]))
}

function usageShape(value: unknown, stage: MemoryWorkerUsage['stage']): boolean {
  if (value === undefined) return true
  return objectShape(value, ['stage', 'provider', 'model'], ['inputTokens', 'outputTokens', ...CACHE_COUNTERS])
    && validCacheCounters(value)
    && value.stage === stage && inlineMemoryContent(value.provider) && inlineMemoryContent(value.model)
    && (value.inputTokens === undefined || nonNegativeInteger(value.inputTokens))
    && (value.outputTokens === undefined || nonNegativeInteger(value.outputTokens))
}

function observationShape(value: unknown): value is MemoryObservation {
  return objectShape(value, ['id', 'content', 'time', 'relevance', 'sourceEventSeqs', 'constraintIds', 'protected', 'supersedes'])
    && isMemoryId(value.id) && inlineMemoryContent(value.content) && nonNegativeInteger(value.time)
    && relevanceShape(value.relevance) && typeof value.protected === 'boolean'
    && uniqueArray(value.sourceEventSeqs, nonNegativeInteger, true)
    && uniqueArray(value.constraintIds, (id): id is string => typeof id === 'string' && /^c:\d+:\d+$/u.test(id))
    && value.protected === (value.constraintIds.length > 0) && uniqueArray(value.supersedes, isMemoryId)
}

function reflectionShape(value: unknown): value is MemoryReflection {
  return objectShape(value, ['id', 'content', 'time', 'relevance', 'supportingObservationIds', 'supersedes'])
    && isMemoryId(value.id) && inlineMemoryContent(value.content) && nonNegativeInteger(value.time)
    && relevanceShape(value.relevance) && uniqueArray(value.supportingObservationIds, isMemoryId, true)
    && uniqueArray(value.supersedes, isMemoryId)
}

function observationBatchShape(value: unknown): value is ObservationBatch {
  return objectShape(value, ['version', 'throughSeq', 'sourceSeqs', 'observations'], ['usage', 'earlierParts', 'sourceRules'])
    && (value.sourceRules === undefined || value.sourceRules === 'derive')
    && (value.earlierParts === undefined || (value.usage !== undefined
      && objectShape(value.earlierParts, ['calls', 'inputTokens', 'outputTokens'], CACHE_COUNTERS)
      && validCacheCounters(value.earlierParts)
      && nonNegativeInteger(value.earlierParts.calls) && value.earlierParts.calls > 0
      && nonNegativeInteger(value.earlierParts.inputTokens) && nonNegativeInteger(value.earlierParts.outputTokens)))
    && value.version === 2 && nonNegativeInteger(value.throughSeq)
    && uniqueArray(value.sourceSeqs, nonNegativeInteger)
    && Array.isArray(value.observations) && value.observations.length <= 128 && [...value.observations].every(observationShape)
    && usageShape(value.usage, 'observer')
}

function reflectionBatchShape(value: unknown): value is ReflectionBatch {
  return objectShape(value, ['version', 'throughSeq', 'reflections'], ['usage'])
    && value.version === 2 && nonNegativeInteger(value.throughSeq)
    && Array.isArray(value.reflections) && value.reflections.length <= 128 && [...value.reflections].every(reflectionShape)
    && usageShape(value.usage, 'reflector')
}

function dropBatchShape(value: unknown): value is DropBatch {
  return objectShape(value, ['version', 'observationIds'], ['usage']) && value.version === 2
    && uniqueArray(value.observationIds, isMemoryId) && usageShape(value.usage, 'dropper')
}

export function isProtectedObservation(value: MemoryObservation): boolean { return value.protected }

function copyObservation(value: MemoryObservation): MemoryObservation {
  return Object.freeze({ ...value,
    constraintIds: Object.freeze([...value.constraintIds]),
    sourceEventSeqs: Object.freeze([...value.sourceEventSeqs]),
    supersedes: Object.freeze([...value.supersedes]),
  })
}

function copyReflection(value: MemoryReflection): MemoryReflection {
  return Object.freeze({ ...value,
    supportingObservationIds: Object.freeze([...value.supportingObservationIds]),
    supersedes: Object.freeze([...value.supersedes]),
  })
}

/** Private replay state. A proposed batch is checked by the same path without committing it. */
function createReplay() {
  const observations = new Map<string, MemoryObservation>()
  const reflections = new Map<string, MemoryReflection>()
  const activePins = new Map<string, MemoryObservation>()
  const droppedIds = new Set<string>()
  const supersededIds = new Set<string>()
  const collisionIds = new Set<string>()
  const sourceEntries: MemorySource[] = []
  const evidence = revocationCheck([])
  const { constraints } = evidence
  const committedRecordSeqs: number[] = []
  const duplicateSourceSeqs = new Set<number>()
  const seenSeqs = new Set<number>()
  let lastSeq = -1
  let observedThroughSeq = -1
  let reflectedThroughSeq = -1
  let invalidRecords = 0
  let firstPending = 0

  function indexSources(sources: readonly MemorySource[]): void {
    for (const source of sources) {
      if (sourceEntries.at(-1)?.seq === source.seq) duplicateSourceSeqs.add(source.seq)
      sourceEntries.push(source)
      evidence.add(source)
    }
  }

  // The older host generated IDs after collapsing spaces and joining comma
  // continuations with a Chinese comma. Keep those IDs for historical links,
  // but only the exact source text may be presented as the user's instruction.
  function restoreObservation(record: MemoryObservation): MemoryObservation {
    const rule = record.constraintIds.length === 1 ? constraints.get(record.constraintIds[0]!) : undefined
    if (!rule || record.content === rule.text) return copyObservation(record)
    const compact = rule.text.replace(/\s+/gu, ' ').replace(/[,，]\s*/gu, '，')
    const version = `pin:${rule.id}`
    const historical = record.content === compact && record.id === memoryId('observation', compact, version)
    const original = record.id === memoryId('observation', rule.text, version)
      && legacyPinText(record.content) === legacyPinText(rule.text)
    if (!historical && !original) return copyObservation(record)
    return copyObservation({ ...record, content: rule.text, ...(!inlineMemoryContent(rule.text) && { derived: true }) })
  }

  function hasCollision(entries: readonly (MemoryObservation | MemoryReflection)[], kind: 'observation' | 'reflection', commit: boolean): boolean {
    const staged = new Map<string, string>()
    let collision = false
    for (const entry of entries) {
      const sameKind = kind === 'observation' ? observations.get(entry.id) : reflections.get(entry.id)
      const otherKind = kind === 'observation' ? reflections.get(entry.id) : observations.get(entry.id)
      const previousContent = sameKind?.content ?? staged.get(entry.id)
      if (otherKind !== undefined || (previousContent !== undefined && previousContent !== entry.content)) {
        if (commit) collisionIds.add(entry.id)
        collision = true
      }
      if (!staged.has(entry.id)) staged.set(entry.id, entry.content)
    }
    return collision
  }

  function observe(batch: ObservationBatch, through: number, commit: boolean): boolean {
    if (batch.throughSeq < observedThroughSeq || batch.throughSeq >= through || !seenSeqs.has(batch.throughSeq)) return false
    // The delivered set is unique and bounded. Exactly that many consecutive eligible sources
    // must precede the cut; an invalid batch never consumes part of a later retry's interval.
    const end = firstPending + batch.sourceSeqs.length
    if (end > sourceEntries.length || (end < sourceEntries.length && sourceEntries[end]!.seq <= batch.throughSeq)) return false
    const delivered = new Set(batch.sourceSeqs)
    for (let i = firstPending; i < end; i++) {
      const { seq } = sourceEntries[i]!
      if (seq > batch.throughSeq || !delivered.has(seq) || !seenSeqs.has(seq) || duplicateSourceSeqs.has(seq)) return false
    }
    let staged = batch.observations.map(restoreObservation)
    if (batch.sourceRules === 'derive') {
      const source = sourceEntries[firstPending]
      if (delivered.size !== 1 || source?.seq !== batch.throughSeq || !needsRuleReplay(source, activePins.size)
        || staged.some(isProtectedObservation)) return false
      const rules = automaticObservations([source], activePins.values(), evidence, true)
      staged = [...rules.map(copyObservation), ...staged]
    }
    // Only an earlier verified pin can be revoked inside the same batch. Ordinary records
    // still resolve against the committed prefix, without cloning the whole observation map.
    const stagedPins = new Map<string, MemoryObservation>()
    for (const observation of staged) {
      if (!constraintIdsMatch(observation, constraints) || !observation.sourceEventSeqs.every(seq => delivered.has(seq))) return false
      for (const id of observation.supersedes) {
        const previous = observations.get(id) ?? stagedPins.get(id)
        if (id === observation.id || !previous || !evidence.permits(previous, observation)) return false
      }
      if (observation.protected && !stagedPins.has(observation.id)) stagedPins.set(observation.id, observation)
    }
    if (hasCollision(staged, 'observation', commit)) return false
    if (!commit) return true
    const derivedContents = new Set(staged.filter(record => record.derived).map(record => record.content))
    for (const observation of staged) {
      if (observations.has(observation.id) || (!observation.derived && derivedContents.has(observation.content))) continue
      observations.set(observation.id, observation)
      if (observation.protected) activePins.set(observation.id, observation)
      for (const id of observation.supersedes) {
        supersededIds.add(id)
        activePins.delete(id)
      }
    }
    observedThroughSeq = batch.throughSeq
    firstPending = end
    return true
  }

  function reflect(batch: ReflectionBatch, through: number, commit: boolean): boolean {
    if (batch.throughSeq < reflectedThroughSeq || batch.throughSeq > observedThroughSeq
      || batch.throughSeq >= through || !seenSeqs.has(batch.throughSeq)) return false
    for (const reflection of batch.reflections) {
      for (const id of reflection.supportingObservationIds) {
        const observation = observations.get(id)
        if (!observation || observation.sourceEventSeqs.some(seq => seq > batch.throughSeq)) return false
      }
      for (const id of reflection.supersedes) {
        const previous = reflections.get(id)
        if (id === reflection.id || !previous) return false
        for (const supportId of previous.supportingObservationIds) {
          if (!observations.get(supportId)!.protected || reflection.supportingObservationIds.includes(supportId)) continue
          if (!supersededIds.has(supportId) || !reflection.supportingObservationIds.some(nextId =>
            observations.get(nextId)!.supersedes.includes(supportId))) return false
        }
      }
    }
    if (hasCollision(batch.reflections, 'reflection', commit)) return false
    if (!commit) return true
    for (const reflection of batch.reflections) {
      if (reflections.has(reflection.id)) continue
      reflections.set(reflection.id, copyReflection(reflection))
      for (const id of reflection.supersedes) supersededIds.add(id)
    }
    reflectedThroughSeq = batch.throughSeq
    return true
  }

  function apply(event: MemoryEvent, commit: boolean): boolean {
    if (event.ignorable !== true || !nonNegativeInteger(event.seq) || event.seq <= lastSeq) return false
    const batch = event.data
    switch (event.type) {
      case OM_OBSERVATIONS: return observationBatchShape(batch) && observe(batch, event.seq, commit)
      case OM_REFLECTIONS: return reflectionBatchShape(batch) && reflect(batch, event.seq, commit)
      case OM_DROPS:
        if (!dropBatchShape(batch)) return false
        for (const id of batch.observationIds) {
          const observation = observations.get(id)
          if (!observation || droppedIds.has(id) || supersededIds.has(id) || observation.protected) return false
        }
        if (commit) for (const id of batch.observationIds) droppedIds.add(id)
        return true
      default: return false
    }
  }

  function append(events: readonly MemoryEvent[], start: number): void {
    for (let i = start; i < events.length; i++) {
      const event = events[i]!
      if (event.type === OM_OBSERVATIONS || event.type === OM_REFLECTIONS || event.type === OM_DROPS) {
        if (apply(event, true)) committedRecordSeqs.push(event.seq)
        else invalidRecords++
      }
      if (nonNegativeInteger(event.seq)) {
        seenSeqs.add(event.seq)
        lastSeq = Math.max(lastSeq, event.seq)
      }
    }
  }

  function snapshot(): MemoryLedger {
    // Detached containers: callers cannot edit replay state, and advancing it cannot mutate an old view.
    const superseded = new Set(supersededIds)
    for (const reflection of reflections.values()) {
      if (reflection.supportingObservationIds.some(id => superseded.has(id))) superseded.add(reflection.id)
    }
    return {
      observations: new Map(observations), reflections: new Map(reflections),
      committedRecordSeqs: Object.freeze([...committedRecordSeqs]),
      activeObservations: [...observations.values()].filter(record => !droppedIds.has(record.id) && !superseded.has(record.id)),
      activeReflections: [...reflections.values()].filter(record => !superseded.has(record.id)),
      droppedIds: new Set(droppedIds), supersededIds: superseded, observedThroughSeq, reflectedThroughSeq, invalidRecords,
      collisions: [...collisionIds],
    }
  }

  return { indexSources, sourceEntries, append, snapshot, accepts: (event: MemoryEvent) => apply(event, false) }
}

function replayAll(events: readonly MemoryEvent[]) {
  const state = createReplay()
  state.indexSources(collectMemorySources(events))
  state.append(events, 0)
  return state
}

/** Replay only validated, ignorable plugin records; every batch commits atomically. */
export function foldMemoryLedger(events: readonly MemoryEvent[]): MemoryLedger {
  return replayAll(events).snapshot()
}

/** DSH owns deeply frozen JSON events. A frozen shell around mutable data is not a stable prefix. */
function immutableEvent(event: MemoryEvent): boolean {
  // Set iteration visits newly added children, once each, without recursing through payloads.
  const objects = new Set<object>([event])
  for (const value of objects) {
    if (!Object.isFrozen(value)) return false
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== null && prototype !== Object.prototype && prototype !== Array.prototype) return false
    for (const key of Reflect.ownKeys(value)) {
      const property = Object.getOwnPropertyDescriptor(value, key)!
      if (typeof key !== 'string' || !('value' in property) || typeof property.value === 'function') return false
      if (property.value !== null && typeof property.value === 'object') objects.add(property.value)
    }
  }
  return true
}

/** Per-session replay only. This proves no storage facts: callers still supply the exact confirmed cut. */
export class MemoryLedgerFold {
  #events: MemoryEvent[] = []
  #toolNames = new Map<string, string>()
  #state = createReplay()
  #folded = 0

  #reset(): void {
    this.#events = []
    this.#toolNames.clear()
    this.#state = createReplay()
    this.#folded = 0
  }

  // Sources can run ahead of a confirmed ledger. Re-check identities, not just the session ID
  // or last seq, and only replay events supplied explicitly to fold/accepts.
  #advance(events: readonly MemoryEvent[], mode: 'sources' | 'ledger'): boolean {
    const common = Math.min(events.length, this.#events.length)
    for (let i = 0; i < common; i++) {
      if (events[i] !== this.#events[i]) {
        this.#reset()
        break
      }
    }
    try {
      if (events.length > this.#events.length) {
        const suffix = events.slice(this.#events.length)
        for (const [i, event] of suffix.entries()) {
          if (event.seq !== this.#events.length + i || !immutableEvent(event)) return false
        }
        this.#state.indexSources(collectOrderedSources(suffix, this.#toolNames))
        for (const event of suffix) this.#events.push(event)
      }
      if (mode === 'ledger') {
        if (events.length < this.#folded) return false
        this.#state.append(events, this.#folded)
        this.#folded = events.length
      }
      return true
    } catch (error) {
      // A malformed suffix may have partially updated call names or evidence before failing.
      this.#reset()
      throw error
    }
  }

  #replay(events: readonly MemoryEvent[]) {
    return this.#advance(events, 'ledger') ? this.#state : replayAll(events)
  }

  /** Select (afterSeq, throughSeq] without scanning or copying the already-covered history. */
  sources(events: readonly MemoryEvent[], afterSeq = -1, throughSeq = Number.MAX_SAFE_INTEGER): MemorySource[] {
    const cached = this.#advance(events, 'sources')
    const sources = cached ? this.#state.sourceEntries : collectMemorySources(events)
    const upperBound = (seq: number): number => {
      let low = 0, high = sources.length
      while (low < high) {
        const mid = Math.floor((low + high) / 2)
        if (sources[mid]!.seq <= seq) low = mid + 1
        else high = mid
      }
      return low
    }
    const cut = cached ? Math.min(throughSeq, events.length - 1) : throughSeq
    return sources.slice(upperBound(afterSeq), upperBound(cut))
  }

  fold(events: readonly MemoryEvent[]): MemoryLedger {
    return this.#replay(events).snapshot()
  }

  /** Validate against the supplied prefix without committing or retaining the proposal. */
  accepts(events: readonly MemoryEvent[], proposed: MemoryEvent): boolean {
    return this.#replay(events).accepts(proposed)
  }
}
