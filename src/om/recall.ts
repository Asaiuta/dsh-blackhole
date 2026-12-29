import {
  capRecallOutput,
  clipRecallUtf8,
  MAX_RECALL_OUTPUT_BYTES,
  recallUtf8ByteLength,
} from '../recall-output.ts'
import { foldMemoryLedger, isMemoryId, OM_OBSERVATIONS, OM_REFLECTIONS } from './ledger.ts'
import type {
  MemoryEvent,
  MemoryLedger,
  MemoryObservation,
  MemoryReflection,
} from './types.ts'

export interface MemoryRecallSession {
  readonly events: readonly MemoryEvent[]
  readonly lineageSeqs?: readonly number[]
}

export interface MemoryRecallParams {
  readonly page?: number
  readonly offset?: number
  readonly limit?: number
}

export interface MemoryRecallResult {
  readonly text: string
  readonly total: number
  readonly page: number
  readonly totalPages: number
  readonly sourceSeqs: readonly number[]
}

type MemoryRecord = MemoryObservation | MemoryReflection

const MAX_PAGE_ITEMS = 8
const DEFAULT_PAGE_ITEMS = 5
const MAX_SOURCE_CHARS = 4096
const MAX_SOURCE_BYTES = 4096
const MAX_CONTENT_BYTES = 4096
const MAX_SUPPORT_CONTENT_BYTES = 512

const sliceChars = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text
  let end = Math.max(0, Math.floor(maxChars))
  const last = text.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end -= 1
  return text.slice(0, end)
}

const clippedContent = (text: string, maxBytes: number): string => {
  const visible = clipRecallUtf8(text, maxBytes)
  return visible.length === text.length ? text : `${visible}\n[memory content clipped]`
}

const isObservation = (record: MemoryRecord): record is MemoryObservation =>
  'sourceEventSeqs' in record

const recordsOf = (ledger: MemoryLedger): MemoryRecord[] =>
  [...ledger.observations.values(), ...ledger.reflections.values()].sort((a, b) => a.id.localeCompare(b.id))

const recordStates = (ledger: MemoryLedger, id: string): string[] => {
  const states: string[] = []
  if (ledger.droppedIds.has(id)) states.push('dropped')
  if (ledger.supersededIds.has(id)) states.push('superseded')
  if (ledger.collisions.includes(id)) states.push('ambiguous ID')
  if (states.length === 0) states.push('active')
  return states
}

const refs = (values: readonly (string | number)[], prefix = ''): string => {
  const visible = values.slice(0, MAX_PAGE_ITEMS).map((value) => `${prefix}${value}`)
  return `${visible.join(', ') || '(none)'}${values.length > visible.length ? `; ${values.length - visible.length} more` : ''}`
}

const recordHeader = (ledger: MemoryLedger, record: MemoryRecord): string =>
  `om:${record.id} [${isObservation(record) ? 'observation' : 'reflection'}; ${recordStates(ledger, record.id).join('; ')}; ${record.relevance}${isObservation(record) && record.protected ? '; protected' : ''}]`

const recordSummary = (ledger: MemoryLedger, record: MemoryRecord, maxBytes = MAX_CONTENT_BYTES): string => {
  if (ledger.collisions.includes(record.id)) {
    return `${recordHeader(ledger, record)}\nAmbiguous memory ID: content and exact sources cannot be resolved.`
  }
  const provenance = isObservation(record)
    ? `Sources (${record.sourceEventSeqs.length}): ${refs(record.sourceEventSeqs, '#')}`
    : `Supporting observations (${record.supportingObservationIds.length}): ${refs(record.supportingObservationIds, 'om:')}`
  const corrections = record.supersedes.length > 0 ? `\nSupersedes: ${refs(record.supersedes, 'om:')}` : ''
  const constraints = isObservation(record) && record.constraintIds.length > 0 ? `\nUser constraints: ${refs(record.constraintIds)}` : ''
  return `${recordHeader(ledger, record)}\n${clippedContent(record.content, maxBytes)}\n${provenance}${constraints}${corrections}`
}

/** Scope memory by its entire provenance, never by the OM event's own seq. */
export function scopeMemoryLedger(ledger: MemoryLedger, lineageSeqs?: readonly number[]): MemoryLedger {
  if (lineageSeqs === undefined) return ledger
  const allowed = new Set(lineageSeqs)
  const observations = new Map([...ledger.observations].filter(([, record]) =>
    record.sourceEventSeqs.every((seq) => allowed.has(seq))))
  const reflections = new Map([...ledger.reflections].filter(([, record]) =>
    record.supportingObservationIds.every((id) =>
      !ledger.observations.has(id) || observations.has(id))))
  const visibleIds = new Set([...observations.keys(), ...reflections.keys()])
  return {
    ...ledger,
    observations,
    reflections,
    activeObservations: ledger.activeObservations.filter((record) => observations.has(record.id)),
    activeReflections: ledger.activeReflections.filter((record) => reflections.has(record.id)),
    droppedIds: new Set([...ledger.droppedIds].filter((id) => visibleIds.has(id))),
    supersededIds: new Set([...ledger.supersededIds].filter((id) => visibleIds.has(id))),
    collisions: ledger.collisions.filter((id) => visibleIds.has(id)),
  }
}

const paging = (total: number, params: MemoryRecallParams): {
  page: number; offset: number; pageSize: number; totalPages: number
} => {
  const pageSize = Number.isSafeInteger(params.limit) && params.limit! > 0
    ? Math.min(MAX_PAGE_ITEMS, params.limit!)
    : DEFAULT_PAGE_ITEMS
  const explicitOffset = Number.isSafeInteger(params.offset) && params.offset! >= 0 ? params.offset : undefined
  const page = explicitOffset === undefined
    ? Number.isSafeInteger(params.page) && params.page! > 0 ? params.page! : 1
    : Math.floor(explicitOffset / pageSize) + 1
  return { page, offset: explicitOffset ?? ((page - 1) * pageSize), pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
}

const nextPage = (query: string, total: number, page: ReturnType<typeof paging>): string =>
  page.offset + page.pageSize < total
    ? `\n--- Use query:'${query}' offset:${page.offset + page.pageSize} limit:${page.pageSize} (page:${page.page + 1}) for more memory details ---`
    : ''

interface MemoryDetail {
  readonly observation?: MemoryObservation
  readonly sourceSeq?: number
  readonly supportId?: string
  readonly problem?: string
}

const detailsOf = (ledger: MemoryLedger, record: MemoryRecord): MemoryDetail[] => {
  if (isObservation(record)) return record.sourceEventSeqs.map((sourceSeq) => ({ observation: record, sourceSeq }))
  return record.supportingObservationIds.flatMap((supportId): MemoryDetail[] => {
    if (ledger.collisions.includes(supportId)) return [{ supportId, problem: 'ambiguous supporting observation ID; exact sources unavailable' }]
    const observation = ledger.observations.get(supportId)
    if (observation === undefined) return [{ supportId, problem: 'missing supporting observation' }]
    if (observation.sourceEventSeqs.length === 0) return [{ observation, supportId, problem: 'supporting observation has no source events' }]
    return observation.sourceEventSeqs.map((sourceSeq) => ({ observation, sourceSeq, supportId }))
  })
}

const emptyResult = (text: string): MemoryRecallResult => ({ text, total: 0, page: 1, totalPages: 1, sourceSeqs: [] })

const objectRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** Diagnose rejected provenance without treating invalid batch content as memory. */
const rejectedRecordDiagnostic = (
  session: MemoryRecallSession,
  id: string,
  fullLedger: MemoryLedger,
  ledger: MemoryLedger,
): string | undefined => {
  const allowed = session.lineageSeqs === undefined ? undefined : new Set(session.lineageSeqs)
  const eventSeqs = new Set(session.events.map((event) => event.seq))
  for (const event of session.events) {
    if (event.ignorable !== true || (event.type !== OM_OBSERVATIONS && event.type !== OM_REFLECTIONS)) continue
    const batch = objectRecord(event.data)
    const candidates = event.type === OM_OBSERVATIONS ? batch?.observations : batch?.reflections
    if (!Array.isArray(candidates)) continue
    const rejected = candidates.map(objectRecord).find((record) => record?.id === id)
    if (rejected === undefined) continue
    if (event.type === OM_OBSERVATIONS && Array.isArray(rejected.sourceEventSeqs)) {
      const sources = rejected.sourceEventSeqs.filter((seq): seq is number =>
        typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0)
      if (allowed !== undefined && sources.some((seq) => !allowed.has(seq))) {
        return `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.`
      }
      const missing = sources.filter((seq) => !eventSeqs.has(seq))
      if (missing.length > 0) return `OM memory ${id} not found: rejected observation has missing source events ${refs(missing, '#')}. Use om:status to inspect invalid records.`
    }
    if (event.type === OM_REFLECTIONS && Array.isArray(rejected.supportingObservationIds)) {
      const supports = rejected.supportingObservationIds.filter(isMemoryId)
      if (supports.some((support) => fullLedger.observations.has(support) && !ledger.observations.has(support))) {
        return `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.`
      }
      const missing = supports.filter((support) => !fullLedger.observations.has(support))
      if (missing.length > 0) return `OM memory ${id} not found: rejected reflection has missing supporting observations ${refs(missing, 'om:')}. Use om:status to inspect invalid records.`
    }
    return `OM memory ${id} not found: record was not admitted to the OM ledger. Use om:status to inspect invalid records.`
  }
  return undefined
}

/** Resolve OM commands without indexing unrelated transcript/file bodies. */
export function recallMemory(
  session: MemoryRecallSession,
  query: string,
  params: MemoryRecallParams,
  renderSource: (seq: number) => string | undefined,
): MemoryRecallResult | undefined {
  const normalized = query.trim()
  const validId = (value: string): boolean => isMemoryId(value)
  const id = validId(normalized)
    ? normalized
    : normalized.startsWith('om:') && validId(normalized.slice(3)) ? normalized.slice(3) : undefined
  if (id === undefined && !normalized.startsWith('om:')) return undefined
  if (id === undefined && normalized !== 'om:list' && normalized !== 'om:status') {
    return emptyResult('Unknown OM query. Use om:list, om:status, or om:<12-character lowercase hex ID>.')
  }
  const fullLedger = foldMemoryLedger(session.events)
  const ledger = scopeMemoryLedger(fullLedger, session.lineageSeqs)
  if (normalized === 'om:status') {
    const text = `OM status\nObserved through seq: ${ledger.observedThroughSeq}\nReflected through seq: ${ledger.reflectedThroughSeq}\nObservations: ${ledger.observations.size} (${ledger.activeObservations.length} active)\nReflections: ${ledger.reflections.size} (${ledger.activeReflections.length} active)\nDropped: ${ledger.droppedIds.size}\nSuperseded: ${ledger.supersededIds.size}\nCollisions: ${ledger.collisions.length}${ledger.collisions.length ? ` — ${refs(ledger.collisions, 'om:')}` : ''}\nInvalid records: ${ledger.invalidRecords}\nUse om:list to browse memory IDs${session.lineageSeqs === undefined ? '.' : ' in the selected source scope.'}`
    return { text: capRecallOutput(text), total: ledger.observations.size + ledger.reflections.size, page: 1, totalPages: 1, sourceSeqs: [] }
  }
  if (normalized === 'om:list') {
    const records = recordsOf(ledger)
    const page = paging(records.length, params)
    const visible = records.slice(page.offset, page.offset + page.pageSize)
    const text = `OM memories — Page ${page.page}/${page.totalPages} (${records.length} total; stable ID order)\n\n${visible.map((record) => recordSummary(ledger, record)).join('\n\n') || 'No OM memories on this page.'}\nUse query:'om:<ID>' for supporting observations and source events.${nextPage('om:list', records.length, page)}`
    return { text: capRecallOutput(text), total: records.length, page: page.page, totalPages: page.totalPages, sourceSeqs: [] }
  }
  if (fullLedger.collisions.includes(id!)) {
    return emptyResult(`Ambiguous OM memory ID ${id}: conflicting records exist; exact content and source events cannot be resolved. Use om:status or om:list.`)
  }
  const record = ledger.observations.get(id!) ?? ledger.reflections.get(id!)
  if (record === undefined) {
    const outside = fullLedger.observations.has(id!) || fullLedger.reflections.has(id!)
    return emptyResult(outside
      ? `OM memory ${id} is outside the selected source scope. Use scope:'all' to reach other branches.`
      : rejectedRecordDiagnostic(session, id!, fullLedger, ledger) ?? `OM memory ${id} not found. Use om:list to browse available memory IDs.`)
  }
  const details = detailsOf(ledger, record)
  const page = paging(details.length, params)
  const visible = details.slice(page.offset, page.offset + page.pageSize)
  const lines = [recordSummary(ledger, record), `Source details — Page ${page.page}/${page.totalPages} (${details.length} total)`]
  const shownObservations = new Set<string>()
  const shownSources = new Set<number>()
  const sourceSeqs: number[] = []
  for (const detail of visible) {
    if (detail.observation !== undefined && !isObservation(record) && !shownObservations.has(detail.observation.id)) {
      shownObservations.add(detail.observation.id)
      lines.push(recordSummary(ledger, detail.observation, MAX_SUPPORT_CONTENT_BYTES))
    }
    if (detail.problem !== undefined) lines.push(`om:${detail.supportId ?? detail.observation?.id}: ${detail.problem}.`)
    if (detail.sourceSeq === undefined || shownSources.has(detail.sourceSeq)) continue
    shownSources.add(detail.sourceSeq)
    const raw = renderSource(detail.sourceSeq)
    if (raw === undefined) {
      lines.push(`Source #${detail.sourceSeq}: missing source event or unavailable transcript rendering.`)
      continue
    }
    sourceSeqs.push(detail.sourceSeq)
    const source = clipRecallUtf8(sliceChars(raw, MAX_SOURCE_CHARS), MAX_SOURCE_BYTES)
    lines.push(`Source #${detail.sourceSeq}\n${source}${source.length === raw.length ? '' : `\n[source excerpt clipped; use query:'#${detail.sourceSeq}' for full prose/results and #${detail.sourceSeq}:path for file content]`}`)
  }
  if (visible.length === 0) lines.push('No source details on this page.')
  lines.push(`Use query:'om:${record.id}' to retain this full memory ID; query:'#N' expands a source without exposing file bodies.${nextPage(`om:${record.id}`, details.length, page)}`)
  return {
    text: capRecallOutput(lines.join('\n\n'), `OM response truncated at 50KB; use query:'om:${record.id}' offset:${page.offset + page.pageSize} limit:${page.pageSize} for subsequent source details.`),
    total: details.length,
    page: page.page,
    totalPages: page.totalPages,
    sourceSeqs,
  }
}

/** Add bounded reverse provenance links to raw #N and ranked recall pages. */
export function relatedMemory(ledger: MemoryLedger, seqs: ReadonlySet<number>, maxChars = 4096): string {
  if (seqs.size === 0 || (ledger.observations.size === 0 && ledger.reflections.size === 0)) return ''
  const observations = [...ledger.observations.values()].filter((record) => record.sourceEventSeqs.some((seq) => seqs.has(seq)))
  const observationIds = new Set(observations.map((record) => record.id))
  const reflections = [...ledger.reflections.values()].filter((record) => record.supportingObservationIds.some((id) => observationIds.has(id)))
  const records: MemoryRecord[] = [...observations, ...reflections].sort((a, b) => a.id.localeCompare(b.id))
  if (records.length === 0) return ''
  const budget = Number.isFinite(maxChars) ? Math.max(0, Math.min(MAX_RECALL_OUTPUT_BYTES, Math.floor(maxChars))) : 4096
  const footer = '\nUse om:list or a shown om:<ID> for memory details.'
  const header = `Related OM memories (${records.length})`
  const lines: string[] = []
  let remaining = budget - header.length - footer.length - 64
  for (const record of records.slice(0, MAX_PAGE_ITEMS)) {
    const metadata = recordHeader(ledger, record)
    const provenance = ledger.collisions.includes(record.id)
      ? 'ambiguous identity; exact source linkage unavailable'
      : isObservation(record)
        ? `sources ${refs(record.sourceEventSeqs.filter((seq) => seqs.has(seq)), '#')}`
        : `supports ${refs(record.supportingObservationIds.filter((id) => observationIds.has(id)), 'om:')}`
    const base = `\n- ${metadata} — ${provenance}`
    if (base.length > remaining) break
    const preview = ledger.collisions.includes(record.id) ? '' : sliceChars(record.content, 512).replace(/\s+/gu, ' ')
    const content = sliceChars(preview, Math.min(256, Math.max(0, remaining - base.length - 3)))
    const line = `${base}${content ? `: ${content}${content.length < preview.length || record.content.length > 512 ? '…' : ''}` : ''}`
    lines.push(line)
    remaining -= line.length
  }
  const omitted = records.length - lines.length
  const omission = omitted > 0 ? `\n${omitted} more related memories omitted.` : ''
  const text = `${header}${lines.join('')}${omission}${footer}`
  return text.length <= budget ? text : sliceChars('Use om:list for related memory IDs.', budget)
}
