import { createHash } from 'node:crypto'

export interface EvidenceIdentity {
  readonly sessionId: string
  readonly lineageId: string
  readonly addressSpace: 'dsh-durable' | 'pi-projection' | 'synthetic-test'
}

export interface EvidenceOrigin {
  readonly kind?: string
  readonly sourceFile?: string
  readonly sourceFileSha256?: string
  readonly sourceLine?: number
  readonly eventId?: string
  readonly parentId?: string
}

export interface EvidenceNode {
  readonly seq: number
  readonly id?: string
  readonly message: Record<string, unknown>
  readonly origin?: EvidenceOrigin
}

export interface EvidenceRef extends EvidenceIdentity {
  readonly snapshotSha256: string
  readonly eventSha256: string
  readonly seq: number
  readonly field: readonly (string | number)[]
  readonly encoding: 'text' | 'canonical-json'
  readonly start: number
  readonly end: number
  readonly textSha256: string
  readonly origin?: EvidenceOrigin
}

export interface EvidenceLink {
  readonly callSeq: number
  readonly callBlock: number
  readonly resultSeq: number
  readonly resultBlock: number | null
  readonly callId: string
  readonly tool?: string
}

export interface EvidenceLedger {
  readonly identity: EvidenceIdentity
  readonly snapshotSha256: string
  readonly events: readonly EvidenceNode[]
  readonly links: readonly EvidenceLink[]
  readonly cite: (seq: number, field: readonly (string | number)[], start?: number, end?: number) => EvidenceRef
  readonly resolve: (ref: EvidenceRef) => string
  readonly read: (ref: EvidenceRef, offset?: number, limit?: number) => EvidencePage
  readonly payloads: (seq: number) => readonly EvidenceRef[]
  readonly related: (seq: number) => { readonly links: readonly EvidenceLink[]; readonly payloads: readonly EvidenceRef[] }
}

export interface EvidencePage {
  readonly source: EvidenceRef
  readonly text: string
  readonly offsetBytes: number
  readonly bytes: number
  readonly totalBytes: number
  readonly nextOffsetBytes: number | null
  readonly eof: boolean
  readonly payloadSha256: string
}

const encoder = new TextEncoder()
const sha256 = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex')

/** Stable JSON used for fingerprints and references. It is deliberately not a security authenticator. */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol'
      || typeof value === 'bigint' || typeof value === 'number' && !Number.isFinite(value)) throw new Error('evidence requires finite JSON data')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Record<string, unknown>
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`
}

const clone = <T>(value: T): T => {
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value)) as T
}

const freezeDeep = <T>(value: T): T => {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value as Record<string, unknown>)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

const own = (value: unknown, key: string | number): boolean => value !== null && typeof value === 'object'
  && Object.prototype.hasOwnProperty.call(value, key)

const getField = (value: unknown, field: readonly (string | number)[]): unknown => {
  let current = value
  for (const key of field) {
    if (typeof key !== 'string' && typeof key !== 'number') throw new Error('invalid evidence field')
    if (typeof key === 'string' && ['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('invalid evidence field')
    if (!own(current, key)) throw new Error(`evidence field not found: ${String(key)}`)
    current = (current as Record<string | number, unknown>)[key]
  }
  return current
}

const asText = (value: unknown): { text: string; encoding: EvidenceRef['encoding'] } => {
  if (typeof value === 'string') {
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(value)) throw new Error('source text contains an unpaired surrogate')
    return { text: value, encoding: 'text' }
  }
  return { text: canonicalJson(value), encoding: 'canonical-json' }
}

const charBoundary = (text: string, offset: number): boolean => !(offset > 0 && offset < text.length
  && /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]))

const integer = (value: number, name: string, min = 0): void => {
  if (!Number.isSafeInteger(value) || value < min) throw new Error(`invalid ${name}`)
}

const utf8Boundary = (buffer: Uint8Array, offset: number): boolean =>
  offset === buffer.length || (buffer[offset] & 0xc0) !== 0x80

export function createEvidenceLedger(inputIdentity: EvidenceIdentity, input: readonly EvidenceNode[]): EvidenceLedger {
  const identity = freezeDeep(clone(inputIdentity))
  if (!identity.sessionId || !identity.lineageId || !['dsh-durable', 'pi-projection', 'synthetic-test'].includes(identity.addressSpace)) throw new Error('explicit session, lineage and address space are required')
  const events = Object.freeze(input.map((node) => freezeDeep(clone(node))))
  let previous = 0
  const bySeq = new Map<number, EvidenceNode>()
  for (const event of events) {
    integer(event.seq, 'seq', 1)
    if (event.seq <= previous || bySeq.has(event.seq)) throw new Error('evidence seqs must be unique and increasing')
    if (!event.message || !Array.isArray(event.message.content)) throw new Error(`invalid message at seq ${event.seq}`)
    previous = event.seq
    bySeq.set(event.seq, event)
  }
  const snapshotSha256 = sha256(canonicalJson({ identity, events }))
  const eventHashes = new Map(events.map((event) => [event.seq, sha256(canonicalJson(event))]))
  const resolvedTexts = new Map<string, string>()
  const payloadBuffers = new Map<string, { buffer: Uint8Array; hash: string }>()
  const calls = new Map<string, { seq: number; block: number; name?: string }>()
  for (const event of events) {
    const content = event.message.content as unknown[]
    if (event.message.role === 'assistant') for (const [index, block] of content.entries()) {
      if (block === null || typeof block !== 'object') continue
      const value = block as Record<string, unknown>
      if (value.type === 'tool-call' && typeof value.id === 'string') {
        if (calls.has(value.id)) throw new Error(`duplicate tool call id: ${value.id}`)
        calls.set(value.id, { seq: event.seq, block: index, name: typeof value.name === 'string' ? value.name : undefined })
      }
    }
  }
  const links: EvidenceLink[] = []
  for (const event of events) {
    const source = event.message.source !== null && typeof event.message.source === 'object'
      ? event.message.source as Record<string, unknown> : {}
    // A model-authored tool-result block is still model text, never a host tool fact.
    const nativeResult = event.message.role === 'tool' && (source.kind === undefined || source.kind === 'tool')
    const legacyResult = event.message.role === 'user' && source.kind === 'tool'
    if (!nativeResult && !legacyResult) continue
    const results = event.message.role === 'tool'
      ? [{ id: event.message.toolCallId, block: null }]
      : (event.message.content as Record<string, unknown>[]).flatMap((block, index) => block?.type === 'tool-result' ? [{ id: block.toolCallId, block: index }] : [])
    for (const result of results) {
      if (typeof result.id !== 'string') continue
      if (source.callId !== undefined && source.callId !== result.id) continue
      const call = calls.get(result.id)
      if (call === undefined || call.seq >= event.seq) continue
      links.push(Object.freeze({ callSeq: call.seq, callBlock: call.block, resultSeq: event.seq,
        resultBlock: result.block, callId: result.id, ...(call.name === undefined ? {} : { tool: call.name }) }))
    }
  }
  const cite = (seq: number, field: readonly (string | number)[], start = 0, end?: number): EvidenceRef => {
    const event = bySeq.get(seq)
    if (event === undefined) throw new Error(`evidence event not found: #${seq}`)
    const value = asText(getField(event.message, field))
    const finish = end ?? value.text.length
    integer(start, 'start'); integer(finish, 'end')
    if (finish < start || finish > value.text.length || !charBoundary(value.text, start) || !charBoundary(value.text, finish)) throw new Error('invalid evidence span')
    return Object.freeze({ ...identity, snapshotSha256, eventSha256: eventHashes.get(seq)!, seq,
      field: Object.freeze([...field]), encoding: value.encoding, start, end: finish,
      textSha256: sha256(value.text.slice(start, finish)), ...(event.origin === undefined ? {} : { origin: event.origin }) })
  }
  const resolve = (ref: EvidenceRef): string => {
    const key = canonicalJson(ref)
    const cached = resolvedTexts.get(key)
    if (cached !== undefined) return cached
    if (ref.sessionId !== identity.sessionId || ref.lineageId !== identity.lineageId
      || ref.addressSpace !== identity.addressSpace || ref.snapshotSha256 !== snapshotSha256) {
      throw new Error('evidence snapshot or lineage mismatch')
    }
    const expected = cite(ref.seq, ref.field, ref.start, ref.end)
    if (canonicalJson(expected) !== canonicalJson(ref)) throw new Error('evidence reference integrity mismatch')
    const value = asText(getField(bySeq.get(ref.seq)!.message, ref.field))
    const text = value.text.slice(ref.start, ref.end)
    resolvedTexts.set(key, text)
    return text
  }
  const read = (ref: EvidenceRef, offset = 0, limit = 4096): EvidencePage => {
    integer(offset, 'offset'); integer(limit, 'limit', 4)
    if (limit > 50 * 1024) throw new Error('evidence page exceeds 50KB')
    const key = canonicalJson(ref)
    let payload = payloadBuffers.get(key)
    if (payload === undefined) {
      const buffer = encoder.encode(resolve(ref))
      payload = { buffer, hash: sha256(buffer) }
      payloadBuffers.set(key, payload)
    }
    const { buffer, hash } = payload
    if (offset > buffer.length || !utf8Boundary(buffer, offset)) throw new Error('invalid UTF-8 cursor')
    let end = Math.min(buffer.length, offset + limit)
    while (end > offset && !utf8Boundary(buffer, end)) end -= 1
    const text = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }).decode(buffer.slice(offset, end))
    return Object.freeze({ source: ref, text, offsetBytes: offset, bytes: end - offset, totalBytes: buffer.length,
      nextOffsetBytes: end < buffer.length ? end : null, eof: end === buffer.length, payloadSha256: hash })
  }
  const payloads = (seq: number): readonly EvidenceRef[] => {
    const event = bySeq.get(seq)
    if (!event) throw new Error(`evidence event not found: #${seq}`)
    const refs: EvidenceRef[] = []
    const walk = (value: unknown, field: (string | number)[]): void => {
      if (field.at(-1) === 'arguments' && value !== undefined) { refs.push(cite(seq, field)); return }
      if (typeof value === 'string' && field.at(-1) === 'text') refs.push(cite(seq, field))
      else if (Array.isArray(value)) value.forEach((child, index) => walk(child, [...field, index]))
      else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) walk(child, [...field, key])
    }
    walk(event.message.content, ['content'])
    return Object.freeze(refs)
  }
  const related = (seq: number): { links: readonly EvidenceLink[]; payloads: readonly EvidenceRef[] } => {
    if (!bySeq.has(seq)) throw new Error(`evidence event not found: #${seq}`)
    const matching = links.filter((link) => link.callSeq === seq || link.resultSeq === seq)
    const seqs = [...new Set([seq, ...matching.flatMap((link) => [link.callSeq, link.resultSeq])])].sort((a, b) => a - b)
    return { links: matching, payloads: seqs.flatMap(payloads) }
  }
  return Object.freeze({ identity, snapshotSha256, events, links: Object.freeze(links), cite, resolve, read, payloads, related })
}
