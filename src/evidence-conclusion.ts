import type { EvidenceLedger, EvidenceRef, EvidenceNode } from './evidence-ledger.ts'

export type EvidenceClaimKind = 'fact' | 'diagnostic' | 'constraint' | 'action' | 'outcome'
export type EvidenceClaimStatus = 'observed' | 'reported' | 'inferred' | 'unknown'

export interface EvidenceClaimInput {
  readonly id: string
  readonly kind: EvidenceClaimKind
  readonly status: EvidenceClaimStatus
  readonly text: string
  readonly sources: readonly EvidenceRef[]
  readonly asOfSeq?: number
}

export interface EvidenceClaim extends EvidenceClaimInput {
  readonly sourceTexts: readonly string[]
  readonly sourceSeqs: readonly number[]
}

export interface EvidenceConclusionInput {
  readonly text: string
  readonly claims: readonly string[]
  readonly status?: 'supported' | 'conditional' | 'unsupported'
}

export interface EvidenceConclusion extends EvidenceConclusionInput {
  readonly status: 'supported' | 'conditional' | 'unsupported'
  readonly claimRecords: readonly EvidenceClaim[]
}

export interface EvidenceAudit {
  readonly claims: readonly EvidenceClaim[]
  readonly conclusion?: EvidenceConclusion
  readonly errors: readonly string[]
  readonly warnings: readonly string[]
}

const CLAIM_KINDS = new Set<EvidenceClaimKind>(['fact', 'diagnostic', 'constraint', 'action', 'outcome'])
const CLAIM_STATUSES = new Set<EvidenceClaimStatus>(['observed', 'reported', 'inferred', 'unknown'])

const own = (value: unknown, key: string): boolean => value !== null && typeof value === 'object'
  && Object.prototype.hasOwnProperty.call(value, key)

const sourceKind = (node: EvidenceNode): string | undefined => {
  const source = node.message.source
  return source !== null && typeof source === 'object' && typeof (source as Record<string, unknown>).kind === 'string'
    ? (source as Record<string, string>).kind : undefined
}

const isToolObservation = (node: EvidenceNode): boolean => {
  const role = node.message.role
  const kind = sourceKind(node)
  return role === 'tool' && (kind === undefined || kind === 'tool') || role === 'user' && kind === 'tool'
}

const isUserMessage = (node: EvidenceNode): boolean => node.message.role === 'user' && sourceKind(node) === 'user'

const isAssistantMessage = (node: EvidenceNode): boolean => node.message.role === 'assistant'

const isModelAuthored = (node: EvidenceNode): boolean => isAssistantMessage(node) || sourceKind(node) === 'model'

const validateClaimShape = (claim: EvidenceClaimInput): void => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/u.test(claim.id)) throw new Error(`invalid evidence claim id: ${claim.id}`)
  if (!CLAIM_KINDS.has(claim.kind)) throw new Error(`invalid evidence claim kind: ${claim.id}`)
  if (!CLAIM_STATUSES.has(claim.status)) throw new Error(`invalid evidence claim status: ${claim.id}`)
  if (typeof claim.text !== 'string' || claim.text.trim().length === 0 || claim.text.length > 1000) throw new Error(`invalid evidence claim text: ${claim.id}`)
  if (!Array.isArray(claim.sources) || claim.sources.length === 0) throw new Error(`evidence claim needs a source: ${claim.id}`)
  if (claim.asOfSeq !== undefined && (!Number.isSafeInteger(claim.asOfSeq) || claim.asOfSeq < 1)) throw new Error(`invalid evidence claim time: ${claim.id}`)
  if (claim.status === 'unknown' && claim.kind === 'outcome') throw new Error(`unknown outcome needs an explicit non-outcome claim: ${claim.id}`)
}

const validateRefIdentity = (ledger: EvidenceLedger, ref: EvidenceRef): void => {
  if (ref.sessionId !== ledger.identity.sessionId || ref.lineageId !== ledger.identity.lineageId
    || ref.addressSpace !== ledger.identity.addressSpace || ref.snapshotSha256 !== ledger.snapshotSha256) {
    throw new Error('evidence reference belongs to another snapshot or lineage')
  }
  ledger.resolve(ref)
}

function validateSourceSemantics(ledger: EvidenceLedger, claim: EvidenceClaimInput): string[] {
  const warnings: string[] = []
  for (const ref of claim.sources) {
    const node = ledger.events.find(event => event.seq === ref.seq)
    if (node === undefined) throw new Error(`evidence source event is missing: ${claim.id} #${ref.seq}`)
    if (claim.status === 'observed' && isModelAuthored(node)) throw new Error(`assistant text cannot be observed evidence: ${claim.id} #${ref.seq}`)
    if (claim.kind === 'constraint' && !isUserMessage(node)) warnings.push(`${claim.id}: constraint source #${ref.seq} is not a direct user message`)
    if ((claim.kind === 'diagnostic' || claim.kind === 'outcome') && !isToolObservation(node)) warnings.push(`${claim.id}: ${claim.kind} source #${ref.seq} is not host tool evidence`)
    if (claim.kind === 'action' && !isAssistantMessage(node)) warnings.push(`${claim.id}: action source #${ref.seq} is not assistant planning text`)
    if (claim.asOfSeq !== undefined && ref.seq > claim.asOfSeq) throw new Error(`evidence source is after claim time: ${claim.id} #${ref.seq}`)
  }
  return warnings
}

export function buildEvidenceClaim(ledger: EvidenceLedger, input: EvidenceClaimInput): { claim: EvidenceClaim; warnings: readonly string[] } {
  validateClaimShape(input)
  const warnings = validateSourceSemantics(ledger, input)
  const sourceTexts = input.sources.map(ref => {
    validateRefIdentity(ledger, ref)
    return ledger.resolve(ref)
  })
  return { claim: Object.freeze({ ...input, sources: Object.freeze([...input.sources]), sourceTexts: Object.freeze(sourceTexts),
    sourceSeqs: Object.freeze([...new Set(input.sources.map(ref => ref.seq))]) }), warnings: Object.freeze(warnings) }
}

export function buildEvidenceConclusion(ledger: EvidenceLedger, input: EvidenceConclusionInput,
  claims: readonly EvidenceClaimInput[]): EvidenceConclusion {
  if (typeof input.text !== 'string' || input.text.trim().length === 0 || input.text.length > 1600) throw new Error('invalid conclusion text')
  if (!Array.isArray(input.claims) || input.claims.length === 0) throw new Error('conclusion needs at least one claim')
  const records = claims.map(claim => buildEvidenceClaim(ledger, claim).claim)
  const byId = new Map(records.map(claim => [claim.id, claim]))
  for (const id of input.claims) if (!byId.has(id)) throw new Error(`conclusion references unknown claim: ${id}`)
  const status = input.status ?? 'supported'
  if (!['supported', 'conditional', 'unsupported'].includes(status)) throw new Error('invalid conclusion status')
  if (status === 'supported' && records.filter(claim => input.claims.includes(claim.id)).some(claim => claim.status === 'unknown')) {
    throw new Error('supported conclusion cannot depend on unknown claim')
  }
  return Object.freeze({ text: input.text, claims: Object.freeze([...input.claims]), status,
    claimRecords: Object.freeze(input.claims.map(id => byId.get(id)!)) })
}

export function auditEvidenceConclusion(ledger: EvidenceLedger, claims: readonly EvidenceClaimInput[],
  conclusion?: EvidenceConclusionInput): EvidenceAudit {
  const records: EvidenceClaim[] = []
  const errors: string[] = []
  const warnings: string[] = []
  const seen = new Set<string>()
  for (const input of claims) {
    if (seen.has(input.id)) { errors.push(`duplicate evidence claim: ${input.id}`); continue }
    seen.add(input.id)
    try {
      const result = buildEvidenceClaim(ledger, input)
      records.push(result.claim); warnings.push(...result.warnings)
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)) }
  }
  let built: EvidenceConclusion | undefined
  if (conclusion !== undefined && errors.length === 0) {
    try { built = buildEvidenceConclusion(ledger, conclusion, claims); warnings.push(...claims.flatMap(input => buildEvidenceClaim(ledger, input).warnings)) }
    catch (error) { errors.push(error instanceof Error ? error.message : String(error)) }
  }
  return Object.freeze({ claims: Object.freeze(records), ...(built === undefined ? {} : { conclusion: built }),
    errors: Object.freeze([...new Set(errors)]), warnings: Object.freeze([...new Set(warnings)]) })
}

export function renderEvidenceClaims(audit: EvidenceAudit, maxChars = 3000): string {
  if (!Number.isSafeInteger(maxChars) || maxChars < 100) throw new Error('invalid evidence render budget')
  const lines = audit.claims.map(claim => `E ${claim.id} [${claim.kind}/${claim.status}] ${claim.sourceSeqs.map(seq => `#${seq}`).join(',')} ${claim.text}`)
  if (audit.conclusion) lines.push(`K [${audit.conclusion.status}] ${audit.conclusion.claims.join(',')} ${audit.conclusion.text}`)
  if (audit.errors.length) lines.push(`E! ${audit.errors.join(' | ')}`)
  if (audit.warnings.length) lines.push(`E? ${audit.warnings.join(' | ')}`)
  const text = lines.join('\n')
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - 42))}\n[证据账本已截断；引用仍需按地址回查]`
}
