/** Deterministic bounded dashboard rendering over one real Session snapshot. */
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { estimateEntryTokens, isCheckpointSource } from '../instant.ts'
import { isProtectedObservation, type MemoryLedgerFold } from './ledger.ts'
import { addMemoryTokens } from './usage.ts'
import { MEMORY_START as START, MEMORY_END as END } from './projection.ts'
import type { MemoryLedger, MemoryObservation, MemoryReflection, ObservationBatch } from './types.ts'
import type { MemoryRecordSummary, MemorySessionSummary, MemoryView } from './view-types.ts'

interface ViewOptions {
  session: MemorySessionSummary
  enabled: boolean
  history: MemoryLedgerFold
  liveUsage: MemoryView['usage']['live']
  offset: number
  limit: number
  confirmedLogSeq?: number
  confirmationReason: string | null
  runtime: MemoryView['runtime']
}

const MAX_RESPONSE_BYTES = 49_000
const MAX_CONTENT_CHARS = 768
const MAX_ANCHORS = 32

function protectedReflection(record: MemoryReflection, ledger: MemoryLedger): boolean {
  return record.supportingObservationIds.some(id => {
    const observation = ledger.observations.get(id)
    return observation !== undefined && isProtectedObservation(observation)
  })
}

function visibleProjection(session: Session, events: readonly SessionEvent[], ledger: MemoryLedger) {
  const ids = new Set<string>()
  const checkpoints: number[] = []
  let omitted = 0
  let omittedProtected = 0
  let drift = 0
  try {
    if (session.seq !== events.length) throw new Error('the session advanced after this log snapshot')
    const generation = session.surface.contentGeneration
    for (const seq of session.surface.nodes) {
      const event = events[seq]
      if (event === undefined) throw new Error('current surface is outside the captured log prefix')
      // Human messages containing a marker cannot impersonate a landed replacement checkpoint.
      if (event.type !== 'user/message' || typeof event.surfaceOp !== 'object' || event.surfaceOp.op !== 'replace') continue
      const message = session.deriveEventMessage(event)
      if (message === null || !isCheckpointSource(message.source)) continue
      for (const block of message.content) {
        if (block.type !== 'text') continue
        let from = 0
        for (;;) {
          const start = block.text.indexOf(START, from)
          if (start < 0) break
          const end = block.text.indexOf(END, start + START.length)
          if (end < 0) throw new Error('a current checkpoint has an incomplete OM marker')
          const body = block.text.slice(start + START.length, end)
          if (!body.trimStart().startsWith('## Observational memory\n') || body.includes(START)) {
            throw new Error('a current checkpoint has an unrecognized OM section')
          }
          if (!checkpoints.includes(seq)) checkpoints.push(seq)
          for (const line of body.split('\n')) {
            const match = /^- ([OR]) ([a-f0-9]{12}) \[/u.exec(line)
            if (match !== null) {
              const id = match[2]!
              const exists = match[1] === 'O' ? ledger.observations.has(id) : ledger.reflections.has(id)
              if (exists) ids.add(id)
              if (!exists || ledger.droppedIds.has(id) || ledger.supersededIds.has(id)) drift++
            }
            const omission = /^Omitted (\d+) \((\d+) protected\)/u.exec(line)
            if (omission !== null) { omitted += Number(omission[1]); omittedProtected += Number(omission[2]) }
          }
          from = end + END.length
        }
      }
    }
    if (session.seq !== events.length || session.surface.contentGeneration !== generation) throw new Error('current surface changed while reading visibility')
    return { known: true, ids, checkpoints: checkpoints.slice(-50), generation, omitted, omittedProtected, drift, reason: null }
  } catch (error) {
    return { known: false, ids, checkpoints: [], generation: null, omitted: null, omittedProtected: null, drift: null,
      reason: error instanceof Error ? error.message.slice(0, 512) : String(error).slice(0, 512) }
  }
}

export function buildMemoryView(session: Session, events: readonly SessionEvent[], options: ViewOptions): MemoryView {
  const { history, confirmedLogSeq } = options
  const confirmed = confirmedLogSeq === undefined ? undefined : history.fold(events.slice(0, confirmedLogSeq + 1))
  const ledger = confirmed && confirmedLogSeq === events.length - 1 ? confirmed : history.fold(events)
  const projection = visibleProjection(session, events, ledger)
  const observations = [...ledger.observations.values()]
  const reflections = [...ledger.reflections.values()]
  const records = [...observations.map(record => ({ kind: 'observation' as const, record })),
    ...reflections.map(record => ({ kind: 'reflection' as const, record }))]
    .sort((left, right) => right.record.time - left.record.time || left.record.id.localeCompare(right.record.id))
  const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0
  const limit = Number.isSafeInteger(options.limit) ? Math.max(1, Math.min(20, options.limit)) : 10
  const summaries: MemoryRecordSummary[] = records.slice(offset, offset + limit).map(({ kind, record }) => {
    const sourceSeqs = kind === 'observation' ? [...(record as MemoryObservation).sourceEventSeqs]
      : [...new Set((record as MemoryReflection).supportingObservationIds.flatMap(id => [...ledger.observations.get(id)?.sourceEventSeqs ?? []]))]
    const supportIDs = kind === 'reflection' ? [...(record as MemoryReflection).supportingObservationIds] : []
    const confirmedRecord = kind === 'observation' ? confirmed?.observations.get(record.id) : confirmed?.reflections.get(record.id)
    return { kind, id: record.id, content: record.content.slice(0, MAX_CONTENT_CHARS), contentTruncated: record.content.length > MAX_CONTENT_CHARS,
      relevance: record.relevance, protected: kind === 'observation' ? isProtectedObservation(record as MemoryObservation)
        : protectedReflection(record as MemoryReflection, ledger),
      status: ledger.droppedIds.has(record.id) ? 'dropped' : ledger.supersededIds.has(record.id) ? 'superseded' : 'active',
      time: record.time, sourceSeqs: sourceSeqs.slice(0, MAX_ANCHORS), supportIDs: supportIDs.slice(0, MAX_ANCHORS),
      anchorsTruncated: sourceSeqs.length > MAX_ANCHORS || supportIDs.length > MAX_ANCHORS,
      committed: true, confirmed: !ledger.collisions.includes(record.id) && confirmedRecord?.content === record.content ? true : 'unknown',
      visible: projection.known && !ledger.collisions.includes(record.id) ? projection.ids.has(record.id) : 'unknown' }
  })
  const committedSeqs = ledger.committedRecordSeqs
  const usage: MemoryView['usage'] = { successfulBatches: 0, inputTokens: 0, outputTokens: 0, last: [], live: options.liveUsage }
  const lastUsage = new Map<string, MemoryView['usage']['last'][number]>()
  for (const seq of committedSeqs) {
    const data = events[seq]?.data as Pick<ObservationBatch, 'usage' | 'earlierParts'> | undefined
    if (data?.usage === undefined) continue
    const value = data.usage
    usage.successfulBatches += 1 + (data.earlierParts?.calls ?? 0)
    if (data.earlierParts) addMemoryTokens(usage, data.earlierParts)
    addMemoryTokens(usage, value)
    lastUsage.set(value.stage, { stage: value.stage, provider: value.provider.slice(0, 256), model: value.model.slice(0, 256),
      inputTokens: value.inputTokens ?? null, outputTokens: value.outputTokens ?? null,
      cacheReadTokens: value.cacheReadTokens ?? null, cacheWriteTokens: value.cacheWriteTokens ?? null, logSeq: seq })
  }
  usage.last = [...lastUsage.values()]
  const sources = history.sources(events, ledger.observedThroughSeq)
  const view: MemoryView = {
    schemaVersion: 1, session: options.session, enabled: options.enabled, snapshotSeq: events.length,
    offset, limit, total: records.length, hasMore: offset + summaries.length < records.length, records: summaries,
    counts: { observations: observations.length, reflections: reflections.length, activeObservations: ledger.activeObservations.length,
      activeReflections: ledger.activeReflections.length, dropped: ledger.droppedIds.size, superseded: ledger.supersededIds.size,
      protected: observations.filter(isProtectedObservation).length + reflections.filter(record => protectedReflection(record, ledger)).length,
      invalidRecords: ledger.invalidRecords, collisions: ledger.collisions.length },
    watermarks: { committedLogSeq: committedSeqs.at(-1) ?? -1, observedThroughSeq: ledger.observedThroughSeq, reflectedThroughSeq: ledger.reflectedThroughSeq },
    confirmation: { state: confirmed === undefined ? 'unknown' : 'known', logSeq: options.confirmedLogSeq ?? null,
      observedThroughSeq: confirmed?.observedThroughSeq ?? null, reflectedThroughSeq: confirmed?.reflectedThroughSeq ?? null,
      source: 'active-provider-exact-prefix-readback', reason: options.confirmationReason },
    visibility: { state: projection.known ? 'known' : 'unknown', source: 'current-surface-checkpoints',
      surfaceGeneration: projection.generation, checkpointSeqs: projection.checkpoints, visibleRecords: projection.known ? projection.ids.size : null,
      reason: projection.reason },
    tail: { sourceCount: sources.length, tokens: sources.reduce((sum, source) => sum + estimateEntryTokens(source.text), 0) },
    runtime: options.runtime, usage,
    projection: { state: projection.known && projection.checkpoints.length > 0 ? 'known' : 'unknown',
      omittedRecords: projection.checkpoints.length > 0 ? projection.omitted : null,
      omittedProtectedRecords: projection.checkpoints.length > 0 ? projection.omittedProtected : null,
      driftRecords: projection.drift, reason: projection.reason ?? (projection.checkpoints.length === 0
        ? 'no current OM marker; checkpoint budget decisions cannot be inferred' : null) },
  }
  // Whole records stay atomic. The caller advances by records.length, never by the requested limit.
  while (Buffer.byteLength(JSON.stringify({ ok: true, view })) > MAX_RESPONSE_BYTES && view.records.length > 1) view.records.pop()
  view.hasMore = offset + view.records.length < view.total
  return view
}

