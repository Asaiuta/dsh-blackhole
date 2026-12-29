/** Clause-addressed user rules; priority alone never grants protection. */
import { parseRequirementText, PREFERENCE_WORD_RE, literalRequirementSentences } from '../requirements.ts'
import type { MemoryConstraintEvidence, MemoryObservation } from './types.ts'

const ENGLISH_REVOCATION = /^(?:please\s+)?(?:revoke|withdraw|cancel|lift)\b|\b(?:you (?:may|can) now|now (?:you )?(?:may|can|allow)|no longer (?:require|need)|(?:constraint|restriction|preference) (?:is )?revoked)\b/iu
const NEGATED_REVOCATION = /(?:不要|禁止|不得|不许|不能|不应|不用|别)\s*(?:撤销|取消|解除|允许)|\b(?:do not|don[’']t|never|must not)\s+(?:revoke|withdraw|cancel|lift|allow)\b/iu
const ENGLISH_IMPERATIVE = /^(?:please\s+)?(?:use (?!of\b)|keep\b|preserve\b|prefer\b|avoid\b|never\b|always\b|must\b|only\b)/iu

export function normalizeConstraintClause(text: string): string {
  // Case and internal whitespace matter even for unquoted identifiers and short flags.
  return text.trim().replace(/[。.!！;；]+$/u, '').trim()
}

// Preserve the v2 replay contract for previously compacted pins. This equivalence
// must never grant revocation: that decision uses the original clause by ID.
export function legacyPinText(text: string): string {
  const clause = normalizeConstraintClause(text.normalize('NFC').replace(/\s+/gu, ' ').replace(/[,，]\s*/gu, '，'))
  if (/[/\\]|\w\.\w|--\w|\x60/u.test(clause)) return clause
  return clause.toLowerCase()
}

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'vs', 'etc', 'eg', 'ie', 'fig', 'no'])
const ABBREVIATION_LOOKBEHIND = Math.max(...[...ABBREVIATIONS].map(word => word.length)) + 1

function ruleClauses(text: string): string[] {
  const withStops = text.replace(/\.(\s+)(?=[\p{L}\p{N}])/gu, (match, _space, offset: number) => {
    // One extra letter distinguishes a real abbreviation from the suffix of a longer word.
    const start = Math.max(0, offset - ABBREVIATION_LOOKBEHIND)
    const word = /[a-z]+$/iu.exec(text.slice(start, offset))?.[0]?.toLowerCase()
    return word !== undefined && (word.length === 1 || ABBREVIATIONS.has(word)) ? match : '.\n'
  }).replace(/;\s*/gu, ';\n')
  const sentences = literalRequirementSentences(withStops)
  return sentences.flatMap(sentence => {
    const pieces = sentence.split(/([,，]\s*)/u)
    const clauses: string[] = []
    for (let index = 0; index < pieces.length; index += 2) {
      const piece = pieces[index]!
      const independent = parseRequirementText(piece).some(rule => rule.kind !== 'goal')
        || PREFERENCE_WORD_RE.test(piece) || ENGLISH_IMPERATIVE.test(piece)
        || /^[\p{L}\p{N}_/.\- ]{1,80}(?:是|为|已|正在|=|\b(?:is|are|was|were|has|have|runs?|listens?)\b)/iu.test(piece)
      if (clauses.length === 0 || independent) clauses.push(piece)
      else clauses[clauses.length - 1] += pieces[index - 1]! + piece
    }
    return clauses.filter(Boolean)
  })
}

export function userRuleEvidence(text: string, sourceSeq: number): {
  constraints: readonly MemoryConstraintEvidence[]; revocations: readonly string[]; revocationPositions: readonly number[]
} {
  const constraints: MemoryConstraintEvidence[] = []
  const revocations: string[] = []
  const revocationPositions: number[] = []
  for (const [index, sentence] of ruleClauses(text).entries()) {
    const parsed = parseRequirementText(sentence, sourceSeq)
    const negatedRevocation = NEGATED_REVOCATION.test(sentence)
    if (!negatedRevocation && (parsed.some(rule => rule.kind === 'revocation') || ENGLISH_REVOCATION.test(sentence))) {
      revocations.push(sentence)
      revocationPositions.push(index)
      continue
    }
    const rule = parsed.find(rule => rule.kind === 'constraint' || rule.kind === 'preference')
    if (rule === undefined && !negatedRevocation && !ENGLISH_IMPERATIVE.test(sentence) && !PREFERENCE_WORD_RE.test(sentence)) continue
    constraints.push(Object.freeze({ id: `c:${sourceSeq}:${index}`, sourceSeq, text: sentence,
      kind: rule?.kind === 'preference' || PREFERENCE_WORD_RE.test(sentence) ? 'preference' : 'constraint' }))
  }
  return { constraints: Object.freeze(constraints), revocations: Object.freeze(revocations), revocationPositions: Object.freeze(revocationPositions) }
}

function ruleTarget(text: string): string {
  return normalizeConstraintClause(text
    .replace(/^(?:please\s+)?(?:do not|don[’']t|must not|must|never|always|only|avoid|please|you (?:may|can) now|now (?:you )?(?:may|can|allow)|no longer (?:require|need)|revoke|withdraw|cancel|lift|(?:the )?(?:constraint|restriction|preference)|prefer(?:ences?)?)\b/giu, ' ')
    .replace(/^不改/u, '改')
    .replace(/^(?:不要|禁止|不得|不许|不能|不用再|不用|不必再|不必|必须|只能|只允许|仅允许|保持|偏好|更喜欢|撤销|现在允许|现在可以|不再要求|取消|解除|不必再|可以|允许|改为)+/u, '').replace(/偏好(?=[。.!！]?$)/u, '')
    .replace(/了[。！？!?]?$/u, '').trimStart()
    .replace(/^(?:修改|改)\s*(?=\S)/u, '改'))
}

// Literal quotes and verb-normalized targets are separate namespaces: quoting
// only a target must not be treated as quoting an entire instruction.
export function constraintKeys(text: string): string[] {
  const target = ruleTarget(text)
  const keys = [`literal:${normalizeConstraintClause(text)}`]
  if (target) keys.push(`target:${target}`)
  return keys
}

export function revocationKeys(text: string): string[] {
  if (/[?？]\s*$/u.test(text)) return []
  const quoted = [...text.matchAll(/(?:撤销|取消|解除|不再要求)\s*(?:(?:以下|这条|这项|该)?(?:约束|规则|限制|偏好))?\s*[:：]?\s*[“"「『]([^”"」』]+)[”"」』]|(?:revoke|withdraw|cancel|lift|no longer require)\s+(?:(?:the|this|that)\s+)?(?:(?:rule|constraint|restriction|preference)\s*:?\s*)?[“"'‘]([^”"'’]+)[”"'’]/giu)].map(match => match[1] ?? match[2]!)
  const keys = quoted.map(value => `literal:${normalizeConstraintClause(value)}`)
  const target = ruleTarget(text)
  if (target) keys.push(`target:${target}`)
  return keys
}

export function constraintIdsMatch(
  observation: MemoryObservation,
  constraints: ReadonlyMap<string, MemoryConstraintEvidence>,
): boolean {
  return observation.protected === (observation.constraintIds.length > 0)
    && observation.constraintIds.every(id => {
      const rule = constraints.get(id)
      return rule !== undefined && observation.sourceEventSeqs.includes(rule.sourceSeq)
        && normalizeConstraintClause(observation.content) === normalizeConstraintClause(rule.text)
    })
}
