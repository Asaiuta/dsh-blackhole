/** Deterministic stateful extraction of user goals, constraints, and revocations. */

export type RequirementStatus = 'active' | 'superseded' | 'revoked'
export type RequirementKind = 'goal' | 'constraint' | 'preference' | 'revocation'

export interface Requirement {
  readonly id: string
  readonly kind: RequirementKind
  readonly text: string
  readonly sourceSeq: number
  readonly status: RequirementStatus
  readonly supersededBy?: number
  readonly evidence: readonly number[]
}

/**
 * Han words match as substrings: Han text has no word edges (`\b` never fires
 * between two Han characters). English words need ASCII letter edges, or
 * `only` matches `commonly`, `never` matches `nevertheless` and `do not`
 * matches `do nothing` — each of which turned an ordinary sentence into a
 * pinned constraint.
 */
export const ruleWordPattern = (han: readonly string[], english: readonly string[], flags = 'iu'): RegExp =>
  new RegExp(`${han.join('|')}|(?<![a-z])(?:${english.join('|')})(?![a-z])`, flags)

const RULE_WORDS_EN = [
  "don[’']t", 'do not', 'never', 'must', 'only', 'avoid(?:s|ing)?', 'always',
  'prefer(?:s|red|ably|ences?)?', 'please use',
]
const RULE_WORD_RE = ruleWordPattern([
  '不要', '禁止', '不得', '不许', '不能', '不用', '不必', '必须', '只能', '只允许', '仅允许',
  '先别', '保持', '用中文', '不改',
], RULE_WORDS_EN)
/** A rule that states a taste rather than a prohibition. */
export const PREFERENCE_WORD_RE = ruleWordPattern(['偏好', '更喜欢'], ['prefer(?:s|red|ably|ences?)?', 'rather'])
/**
 * Revocation phrasing. `允许` is only a revocation when it *lifts* a restriction —
 * "现在允许改公共接口了". "只允许调用 free 模型" is the opposite: a hard constraint,
 * and treating it as a revocation deleted the prohibition from the checkpoint
 * (measured: the `U` line vanished while `stats.requirements` still counted it).
 */
const REVOCATION_RE = /撤销|改为|现在可以|不再要求|(?<![只仅])允许|取消|解除|可以改|不必再/i
const SENTENCE_RE = /[^。！？；!？?\n]+[。！？；!?]?/gu
const REQUIREMENT_PREFIX_RE = /^(?:用户要求(?:是)?|要求|约束|限制)[:：]?\s*/u
const STRIP_MARKERS_RE = ruleWordPattern([
  '不要', '禁止', '不得', '不许', '不能', '不用', '不必', '必须', '只能', '先别', '保持', '用中文', '不改',
  '撤销', '改为', '现在可以', '不再要求', '允许', '取消', '解除',
], RULE_WORDS_EN, 'giu')

const clean = (text: string): string => text.replace(/\s+/gu, ' ').trim()
const normalized = (text: string): string => clean(text)
  .replace(/[“”"'‘’「」『』]/gu, '')
  .replace(/[。！？；!?.,，、：:]/gu, '')
  .toLocaleLowerCase()

const idFor = (kind: RequirementKind, sourceSeq: number, text: string): string =>
  `${kind}:${sourceSeq}:${normalized(text)}`

const containsRuleWord = (text: string): boolean => RULE_WORD_RE.test(text)

/**
 * A numbered sentence is a requirement by construction: the user took the
 * trouble to enumerate it, so it defines "done".
 *
 * `这些都修复了吗？1. build_dsp_chain 从未把 chain 采样率下发给各 stage。 …48/96kHz
 * 下 IR/FIR 卷积完全无声` kept only the question and dropped all five payload
 * sentences, because none of them contains a rule word. The `U` entry then said
 * nothing a reader could act on while looking complete.
 *
 * Numbers only, not bullets. `• Ran Get-ChildItem …` is how a transcript renders
 * a tool call, so a message that carries an injected context block appended
 * bullets that read like a user's list and pushed real prose out of the entry.
 */
const ENUMERATED_RE = /^\s*\d+[.)]\s*\S/u

/**
 * A message that fits an entry cap is quoted whole.
 *
 * Picking sentences out of `别在整手机了好吗？直接电脑上操作` kept only the
 * question: the instruction lives in the second sentence, so `U` recorded an
 * exasperated question and dropped the actual request. Below the cap there is
 * nothing to save by being selective — the entry costs the same either way — and
 * every sentence-picking failure mode disappears with it.
 */
const WHOLE_MESSAGE_CHARS = 120

/** OM compares literal targets; local compilers keep their compact whitespace policy. */
export function literalRequirementSentences(text: string): string[] {
  return (text.match(SENTENCE_RE) ?? []).map(sentence => sentence.trim()).filter(Boolean)
}

export function splitRequirementSentences(text: string): string[] {
  return literalRequirementSentences(text).map(clean)
}

const makeRequirement = (kind: RequirementKind, text: string, sourceSeq: number): Requirement => ({
  id: idFor(kind, sourceSeq, text),
  kind,
  text: clean(text),
  sourceSeq,
  status: 'active',
  evidence: sourceSeq >= 0 ? [sourceSeq] : [],
})

/** Extract every independently actionable sentence while preserving its wording. */
export function parseRequirementText(text: string, sourceSeq = -1): Requirement[] {
  const sentences = splitRequirementSentences(text)
  const whole = clean(text)
  const result: Requirement[] = []
  // Enumerated items are collected apart and appended last, so that when the
  // per-entry character cap bites, a prohibition is what survives — not item 3.
  const enumerated: Requirement[] = []
  // Sentences that carry content but produced no requirement — the loss the
  // whole-message fallback below is there to catch.
  let dropped = 0
  sentences.forEach((sentence, index) => {
    const value = sentence.replace(REQUIREMENT_PREFIX_RE, '').trim()
    if (!value) return
    // Punctuation-only fragments are splitter debris ("、、"), not instructions:
    // spending one of three `U` slots on them hides a real constraint.
    if (!/[\p{L}\p{N}]/u.test(value)) return
    if (REVOCATION_RE.test(value)) {
      result.push(makeRequirement('revocation', value, sourceSeq))
    } else if (containsRuleWord(value)) {
      const preference = PREFERENCE_WORD_RE.test(value)
      result.push(makeRequirement(preference ? 'preference' : 'constraint', value, sourceSeq))
    } else if (index === 0) {
      result.push(makeRequirement('goal', value, sourceSeq))
    } else if (ENUMERATED_RE.test(sentence)) {
      enumerated.push(makeRequirement('constraint', value, sourceSeq))
    } else {
      dropped += 1
    }
  })
  // Nothing lost, or too long to quote: keep the sentence selection. This
  // branch ordering matters — quoting every short message whole would rewrite
  // `帮我把这个函数改快一点。先别改测试，也不要动公共接口。` from two joined
  // sentences into one, and that message was already fully retained.
  //
  // A revocation still goes the long way: `collectRequirements` filters that
  // kind out, so folding one into a whole-message goal would drop it.
  if (dropped > 0 && whole.length > 0 && whole.length <= WHOLE_MESSAGE_CHARS && !REVOCATION_RE.test(whole)) {
    const kind: RequirementKind = PREFERENCE_WORD_RE.test(whole)
      ? 'preference'
      : containsRuleWord(whole) ? 'constraint' : 'goal'
    return [makeRequirement(kind, whole, sourceSeq)]
  }
  result.push(...enumerated)
  return result
}

/** Collect requirements from caller-owned user messages only. */
export function collectRequirementStates(
  nodes: readonly { seq?: number; message: { role?: string; source?: { kind?: string; form?: string }; content?: readonly { type?: string; text?: string }[] } }[],
): Requirement[] {
  const result: Requirement[] = []
  for (const node of nodes) {
    const message = node.message
    if (message.role !== 'user') continue
    if (message.source?.kind !== undefined && message.source.kind !== 'user') continue
    if (message.source?.form === 'snapshot') continue
    const text = (message.content ?? []).filter((block) => block.type === 'text').map((block) => block.text ?? '').join('\n')
    result.push(...parseRequirementText(text, node.seq ?? -1))
  }
  return result
}

const targetOfRevocation = (text: string): string => {
  const quoted = /[“"'「『]([^”"'」』]+)[”"'」』]/u.exec(text)?.[1]
  if (quoted) return normalized(quoted)
  return normalized(text.replace(REVOCATION_RE, ' ').replace(STRIP_MARKERS_RE, ' '))
}

const overlapScore = (left: string, right: string): number => {
  const a = normalized(left)
  const b = normalized(right)
  if (!a || !b) return 0
  if (a.includes(b) || b.includes(a)) return 1
  const grams = (value: string): Set<string> => {
    const chars = [...value]
    const output = new Set<string>()
    for (let index = 0; index < chars.length; index += 1) {
      if (/[\p{Script=Han}]/u.test(chars[index])) {
        output.add(chars.slice(index, index + 2).join(''))
      } else if (/[a-z0-9]/iu.test(chars[index])) {
        const word = value.match(/[a-z0-9]+/giu)?.find((candidate) => candidate.includes(chars[index]))
        if (word) output.add(word.toLocaleLowerCase())
      }
    }
    return output
  }
  const leftTerms = grams(a)
  const rightTerms = grams(b)
  const smaller = leftTerms.size <= rightTerms.size ? leftTerms : rightTerms
  const larger = smaller === leftTerms ? rightTerms : leftTerms
  if (smaller.size === 0) return 0
  let matches = 0
  for (const term of smaller) if (larger.has(term)) matches += 1
  return matches / smaller.size
}

/** Apply later revocations and replacements to earlier active requirements. */
export function foldRequirements(input: readonly Requirement[]): Requirement[] {
  const state: Requirement[] = []
  for (const requirement of [...input].sort((a, b) => a.sourceSeq - b.sourceSeq)) {
    if (requirement.kind === 'revocation') {
      const target = targetOfRevocation(requirement.text)
      let matched = false
      for (let index = 0; index < state.length; index += 1) {
        const prior = state[index]
        if (prior.status !== 'active' || prior.kind !== 'constraint') continue
        if (overlapScore(target, prior.text) < 0.34) continue
        state[index] = { ...prior, status: 'revoked', supersededBy: requirement.sourceSeq }
        matched = true
      }
      // Keep the revocation as audit evidence in memory; renderers omit it by default.
      state.push({ ...requirement, status: matched ? 'revoked' : 'active' })
      continue
    }
    if (requirement.kind === 'constraint') {
      for (let index = 0; index < state.length; index += 1) {
        const prior = state[index]
        if (prior.status === 'active' && prior.kind === 'constraint'
          && normalized(prior.text) === normalized(requirement.text)) {
          state[index] = { ...prior, status: 'superseded', supersededBy: requirement.sourceSeq }
        }
      }
    }
    state.push(requirement)
  }
  return state
}

/** Compatibility projection used by the verbatim ledger and older callers. */
export function collectRequirementMessages(
  nodes: readonly { seq?: number; message: Parameters<typeof collectRequirementStates>[0][number]['message'] }[],
): string[] {
  const bySeq = new Map<number, Requirement[]>()
  for (const requirement of collectRequirementStates(nodes)) {
    const values = bySeq.get(requirement.sourceSeq) ?? []
    values.push(requirement)
    bySeq.set(requirement.sourceSeq, values)
  }
  return [...bySeq.entries()].sort((a, b) => a[0] - b[0]).map(([, values]) =>
    clean(values.map((requirement) => requirement.text).join(' / ')),
  )
}
