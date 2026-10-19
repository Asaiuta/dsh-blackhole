/**
 * Verbatim atom ledger — a deterministic, zero-LLM checkpoint format.
 *
 * The compiled checkpoint keeps five kinds of machine-verifiable atoms, each
 * verbatim so a later turn can quote them byte-for-byte:
 *
 * - `P` absolute paths (from tool arguments and message text)
 * - `F` hard failure lines (compiler/test/shell signatures)
 * - `C` commands (first 150 chars, whitespace-collapsed)
 * - `U` the user's own instructions, quoted (see `collectRequirements`)
 * - `W` a write timeline (`seq tool path`), ascending, last line = last write
 *
 * Measured on 39 local regions (cl100k, 12-region probe set):
 * paths 95.8% @1200t / 91.3% @600t, failure lines 100% @600t,
 * last-write 85.7%, most-written 75%. The prose-summary baselines score
 * 32.4% / 12.6% / 100% / 50% at 2-5x larger checkpoints.
 *
 * Design notes that are NOT obvious:
 *
 * 1. The budget is **partitioned** (F 35% / P 45% / C 20%) with the remainder
 *    backfilled, never filled in P>F>C order — order-filling starves failure
 *    lines (measured: 81.8% vs 100% at the same 600t).
 * 2. Ledgers **accumulate**. A second compaction would otherwise drop the
 *    paths recorded by the first one; `previous` is parsed back into atoms and
 *    merged (deduped) with the new region's atoms.
 * 3. A ledger deliberately carries **no prose of its own**. It is a different
 *    record type, not a better summary: it cannot answer "why was X chosen", so
 *    the caller must keep the recall surface available for that class of
 *    question. The one quoted block (`U`) is the user's own words, because a
 *    paraphrase of a constraint is not a constraint — "don't call the LLM"
 *    survives only if it is repeated as written.
 *
 * @module dsh-blackhole/ledger
 */

import { countTokens, estimateEntryTokens, isCheckpointSource } from './instant.ts'
import type { RawMessage, RawBlock } from './instant.ts'
import { collectRequirementStates } from './requirements.ts'
import { mergeCheckpointRequirements, parseCheckpointState, renderCheckpointRequirement, selectCheckpointRequirements } from './checkpoint-state.ts'
import { selectBudget } from './budget.ts'
import type { BudgetCandidate } from './budget.ts'

/** Tools whose call counts as a write for the timeline section. */
const WRITE_TOOLS = new Set([
  'write',
  'edit',
  'apply_patch',
  'multi_edit',
  'create',
  'str_replace',
  'write_file',
])

/** Tool-argument keys treated as a path atom. */
const PATH_ARG_KEYS = new Set(['path', 'file_path', 'filePath', 'file', 'dir', 'glob', 'pattern'])

const BAD_PATH = /[{}*<>|$"`;,]/
const PATH_WIN = /[A-Za-z]:\\[^\s"'`)\]}]+/g
const PATH_POSIX = /(?:^|[\s"'(=])(\/[A-Za-z0-9_.@-]+(?:\/[A-Za-z0-9_.*@-]+){1,})/g

/**
 * Hard failure signatures. Deliberately broader than the compiler-only sets
 * used by `context-lens` / `save-token`: those drop shell permission errors,
 * missing commands and exit codes, which measured as a 63.4% retention rate
 * on this machine's real logs.
 *
 * The leading alternation matches **any** error class name, not just a bare
 * `Error:`. `^(?:Error:|…)` bound the anchor to the first alternative only, so
 * `TypeError:`, `ReferenceError:` and `LlmError:` were invisible — every typed
 * error was silently dropped. `error TS2345` is unanchored because tsc prints
 * it after `file(line,col):`.
 */
const HARD_FAIL =
  /^(?:[A-Za-z]*Error:|error\[E?\d*\]|panic:|Traceback|fatal:|FAIL|FAILED|×|✗)|ENOENT|EACCES|EPERM|command not found|Permission denied|No such file|exit(?:ed)? (?:with )?code [1-9]|Segmentation fault|is not recognized|error TS\d+/i

/**
 * Character cap for a collected failure line.
 *
 * This used to be a hard `> 200 → drop`, which silently deleted real errors:
 * the missing-API-key failure in the custom-header session is 324 characters,
 * so that region's checkpoint recorded `fails: 0` while the failure was the
 * single most useful fact in it. A cut line is now kept with a visible `…`
 * instead of being thrown away.
 */
const FAIL_CHARS = 240

/** Optional goals may be clipped; active constraints are kept whole. */
const REQUIREMENT_CHARS = 160

/** How many recent optional goals to keep. */
const REQUIREMENT_COUNT = 3

/** Write timeline header; token accounting and the rendered line share one literal. */
const WRITE_HEAD = '## 写入时间线（按 seq 升序，最后一条即最后一次）'

/** Header of the quoted-instruction section; "最后一条为最新" is load-bearing. */
const REQUIREMENT_HEAD = '## 用户要求（原话，最后一条为最新）'

/** Ledger rendering knobs. */
export interface LedgerOptions {
  /** Overall checkpoint cap, including rules and framing. */
  maxTokens?: number
  /** Token budget for the fact section (P/F/C). Default 600. */
  ledgerBudget: number
  /** Token budget for the write timeline. Default 400. */
  timelineBudget: number
  /** Per-atom character cap. Default 150. */
  atomChars: number
  /**
   * Anchor every atom line to its source seq (`F#432 Error: …`). Default true.
   *
   * The lines carried no address before this, so a reader that wanted to cite
   * "the ledger says EPERM" had nowhere to point and invented `#494` instead —
   * 7 of 10 rejected citations in the blind run were addresses that existed in
   * no arm. Anchoring costs 56 tokens on the probe prefix and moved evidence
   * sufficiency from 29% to 49% with no content change.
   */
  anchors: boolean
  /**
   * Token budget for the `K` section (the agent's own conclusions). Default 0.
   *
   * P/F/C keep commands, paths and failures; none of them holds "the failure
   * denominator grew from 58 to 76". `K` does, and at 800 tokens it took
   * sufficiency from 49% to 73% when combined with anchors. Off by default
   * because it nearly doubles the checkpoint: that trade must be chosen.
   */
  kBudget: number
}

/** Resolved ledger options (all fields present). */
export type ResolvedLedgerOptions = Required<Omit<LedgerOptions, 'maxTokens'>> & Pick<LedgerOptions, 'maxTokens'>

/**
 * Defaults tuned on the 12-region probe set.
 *
 * The probe budgets were measured in cl100k tokens; `countTokens` (this
 * plugin's non-whitespace tokenizer) runs ~1.094x that on the same text, so the
 * defaults are the measured budgets scaled by that factor. Measured on 20
 * regions: 600 cl100k ≈ 656 here, 400 cl100k ≈ 438.
 */
export const DEFAULT_LEDGER_OPTIONS: ResolvedLedgerOptions = {
  ledgerBudget: 656,
  timelineBudget: 438,
  atomChars: 150,
  anchors: true,
  kBudget: 0,
}

/** One timeline row. */
export interface LedgerTimelineEntry {
  seq: number
  tool: string
  path: string
}

const timelineLine = (entry: LedgerTimelineEntry): string => `W ${entry.seq} ${entry.tool} ${entry.path}`

/** Select the newest writes first, then restore ascending output order. */
export function selectTimelineNewestFirst(
  entries: readonly LedgerTimelineEntry[],
  budget: number,
): { selected: LedgerTimelineEntry[]; omitted: LedgerTimelineEntry[]; truncatedLatest: boolean } {
  const unique = new Map<string, LedgerTimelineEntry>()
  for (const entry of entries) unique.set(`${entry.seq}:${entry.tool}:${entry.path}`, entry)
  const ordered = [...unique.values()].sort((left, right) => left.seq - right.seq || left.path.localeCompare(right.path))
  const selected: LedgerTimelineEntry[] = []
  const selectedSourceKeys = new Set<string>()
  let used = countTokens(WRITE_HEAD)
  let truncatedLatest = false
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const entry = ordered[index]
    const cost = countTokens(timelineLine(entry)) + 1
    if (selected.length === 0 && used + cost > budget) {
      // Keep the durable seq and a visible cut marker even when one write is
      // larger than the entire timeline budget.
      let low = 1
      let high = entry.path.length
      let shortened = `${entry.path.slice(0, 1)}…`
      while (low <= high) {
        const middle = Math.floor((low + high) / 2)
        const candidatePath = `${entry.path.slice(0, middle)}…`
        const candidateCost = countTokens(`W ${entry.seq} ${entry.tool} ${candidatePath}`) + 1
        if (used + candidateCost <= budget) {
          shortened = candidatePath
          low = middle + 1
        } else high = middle - 1
      }
      selected.push({ ...entry, path: shortened })
      selectedSourceKeys.add(`${entry.seq}:${entry.tool}:${entry.path}`)
      truncatedLatest = true
      break
    }
    if (used + cost > budget) break
    selected.push(entry)
    selectedSourceKeys.add(`${entry.seq}:${entry.tool}:${entry.path}`)
    used += cost
  }
  const omitted = ordered.filter((entry) => !selectedSourceKeys.has(`${entry.seq}:${entry.tool}:${entry.path}`))
  return { selected: selected.sort((a, b) => a.seq - b.seq || a.path.localeCompare(b.path)), omitted, truncatedLatest }
}

/** Ledger build statistics, logged by the engine. */
export interface LedgerStats {
  paths: number
  fails: number
  commands: number
  /** User instructions quoted verbatim. */
  requirements: number
  timeline: number
  tokens: number
  /** Atoms that did not fit the budget. */
  elided: number
}

/** A rendered ledger plus its statistics. */
export interface LedgerResult {
  text: string
  stats: LedgerStats
}

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()

/**
 * Trim to `cap` characters and mark the cut.
 *
 * A silently shortened atom reads like a complete one — the reader cannot tell
 * a 150-character command from a 4000-character one that happens to start the
 * same way, and will act on a half-quoted shell line.
 */
const clip = (value: string, cap: number): string =>
  value.length <= cap ? value : `${value.slice(0, Math.max(1, cap - 1))}…`

/**
 * A path worth quoting: absolute, no shell-glob or brace-expansion residue,
 * a plausible ASCII basename of at least six characters. The brace rule
 * matters — `git checkout D:\AI\{a,b}` would otherwise be recorded as a path.
 */
export function isRealPath(candidate: string): boolean {
  const path = candidate.trim()
  if (path.length < 8) return false
  if (BAD_PATH.test(path)) return false
  if (/[\\/]$/.test(path)) return false
  // JSON-escaped separators survive stringification; never a real path.
  if (path.includes('\\\\')) return false
  const base = path.split(/[\\/]/).pop() ?? ''
  if (base.length < 6) return false
  return /^[A-Za-z0-9_.\-]+$/.test(base)
}

/**
 * True when the text right after a path match continues a longer path across a
 * space — `C:\Users\dev user\AI\...` matches as far as `C:\Users\dev`.
 * Such a prefix is a truncation, not a path: quoting it would burn a budget
 * slot on a location that does not exist.
 */
const isTruncatedPath = (text: string, endIndex: number): boolean =>
  /^ [A-Za-z0-9][^\s]*[\\/]/.test(text.slice(endIndex))

/** One collected atom: how often it appeared, and where it first appeared. */
interface Atom {
  count: number
  /** `-1` for atoms carried over from a previous checkpoint (seq unknown). */
  seq: number
}

interface AtomBuckets {
  paths: Map<string, Atom>
  fails: Map<string, Atom>
  commands: Map<string, Atom>
}

const emptyBuckets = (): AtomBuckets => ({
  paths: new Map(),
  fails: new Map(),
  commands: new Map(),
})

const bump = (map: Map<string, Atom>, key: string, seq = -1): void => {
  const current = map.get(key)
  // Keep the FIRST seq: an anchor should point at where the atom was first
  // recorded, which is also the message a reader would want to re-read.
  const source = current?.seq !== undefined && current.seq >= 0
    ? seq >= 0 ? Math.min(current.seq, seq) : current.seq
    : seq
  map.set(key, { count: (current?.count ?? 0) + 1, seq: source })
}

const blockText = (block: RawBlock): string => {
  if (block.type === 'text') return block.text ?? ''
  // Legacy DSH and pi transcripts nest the tool output one level down
  // (`content[0].type === 'tool-result'`, payload in `.content`).  Not
  // descending here made every atom inside a tool result invisible: on the
  // 285-message real session the ledger collected `fails: 0` out of 18
  // error-flagged results, and lost most tool-result paths with it.
  if (block.type === 'tool-result') return (block.content ?? []).map(blockText).join('\n')
  return ''
}

const messageText = (message: RawMessage): string =>
  (message.content ?? []).map(blockText).filter((text) => text.length > 0).join('\n')

/** Parse a tool-call argument blob; malformed JSON yields an empty record. */
const parseArguments = (raw: string | undefined): Record<string, unknown> => {
  if (raw === undefined || raw.length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Collect P/F/C atoms from a region, identical to the benchmark extractor. */
export function collectAtoms(nodes: readonly { seq?: number; message: RawMessage }[]): AtomBuckets {
  const buckets = emptyBuckets()
  for (const node of nodes) {
    const message = node.message
    if (isCheckpointSource(message.source)) continue
    for (const block of message.content ?? []) {
      if (block.type === 'tool-call') {
        const args = parseArguments(block.arguments)
        const command = args.command ?? args.cmd
        if (typeof command === 'string' && command.trim().length > 0) {
          bump(buckets.commands, collapse(command), node.seq ?? -1)
        }
        for (const [key, value] of Object.entries(args)) {
          if (!PATH_ARG_KEYS.has(key)) continue
          if (typeof value !== 'string') continue
          const path = value.trim()
          if (isRealPath(path)) bump(buckets.paths, path, node.seq ?? -1)
        }
      }
      const text = blockText(block)
      if (text.length === 0) continue
      for (const match of text.matchAll(PATH_WIN)) {
        const candidate = match[0]
        const end = (match.index ?? 0) + candidate.length
        if (candidate.length < 8 || !isRealPath(candidate)) continue
        if (isTruncatedPath(text, end)) continue
        bump(buckets.paths, candidate, node.seq ?? -1)
      }
      for (const match of text.matchAll(PATH_POSIX)) {
        const candidate = match[1]
        const end = (match.index ?? 0) + match[0].length
        if (candidate.length < 8 || !isRealPath(candidate)) continue
        if (isTruncatedPath(text, end)) continue
        bump(buckets.paths, candidate, node.seq ?? -1)
      }
    }
    // Tool results: only hard failure lines survive.  Both shapes count — the
    // rc.2 first-class `role: 'tool'` message and the legacy leading
    // `tool-result` block; gating on the role alone silenced whole regions.
    const isToolResult = message.role === 'tool'
      || (message.content ?? []).some((block) => block.type === 'tool-result')
    if (isToolResult) {
      for (const rawLine of messageText(message).split('\n')) {
        const trimmed = rawLine.trim()
        if (trimmed.length < 10) continue
        if (!HARD_FAIL.test(trimmed)) continue
        bump(buckets.fails, clip(collapse(trimmed), FAIL_CHARS), node.seq ?? -1)
      }
    }
  }
  return buckets
}

/**
 * The user's own instructions, most recent last. Only optional goals are capped.
 *
 * A ledger has no prose of its own, but a constraint is only a constraint while
 * it is still written down: with an atom-only checkpoint the measured
 * "constraint retention" of this format was **0%** — the paths and errors
 * survived and "answer in Chinese" did not. Quoting is the fix, not
 * summarizing: the sentence is short, and a paraphrase is exactly what loses
 * a prohibition.
 *
 * Which sentences: the first one (that is the task) plus any sentence that
 * reads like a rule, in order. That keeps a constraint stated at the *end* of a
 * long message, without dragging the message's length into the checkpoint.
 *
 * Which messages: `source.kind === 'user'` only. A region also contains the
 * re-injected runtime snapshot, the skill catalog, goal/reminder notices and
 * the previous checkpoint itself — quoting those would put the same paragraphs
 * into every checkpoint forever.
 */
export function collectRequirements(nodes: readonly { seq?: number; message: RawMessage }[]): string[] {
  const requirements = selectCheckpointRequirements(mergeCheckpointRequirements([], collectRequirementStates(nodes.map((node, index) => ({
    seq: node.seq ?? index + 1,
    message: node.message,
  })))), REQUIREMENT_COUNT, REQUIREMENT_CHARS)
  const bySource = new Map<number, string[]>()
  for (const requirement of requirements) {
    if (requirement.status !== 'active' || requirement.kind === 'revocation') continue
    const values = bySource.get(requirement.sourceSeq) ?? []
    values.push(requirement.text)
    bySource.set(requirement.sourceSeq, values)
  }
  return [...bySource.entries()].sort((left, right) => left[0] - right[0])
    .map(([, values]) => values.map(collapse).join(' / '))
}

/** Write timeline, ascending by durable seq (last row = last write). */
export function collectTimeline(nodes: readonly { seq: number; message: RawMessage }[]): LedgerTimelineEntry[] {
  const entries: LedgerTimelineEntry[] = []
  for (const node of nodes) {
    for (const block of node.message.content ?? []) {
      if (block.type !== 'tool-call') continue
      const tool = block.name ?? ''
      if (!WRITE_TOOLS.has(tool)) continue
      const args = parseArguments(block.arguments)
      const raw = args.path ?? args.file_path ?? args.filePath ?? args.file
      if (typeof raw !== 'string') continue
      const path = raw.trim()
      if (path.length < 8 || !isRealPath(path)) continue
      entries.push({ seq: node.seq, tool, path })
    }
  }
  return entries.sort((left, right) => left.seq - right.seq)
}

/**
 * Parse a previous checkpoint back into atoms so ledgers accumulate.
 *
 * Anything unrecognised is ignored: a checkpoint written by another backend
 * (prose summary, VCC entries) simply contributes nothing.
 */
export function parseLedger(text: string | undefined): {
  paths: string[]
  fails: string[]
  commands: string[]
  requirements: string[]
  timeline: LedgerTimelineEntry[]
} {
  const result = {
    paths: [] as string[],
    fails: [] as string[],
    commands: [] as string[],
    requirements: [] as string[],
    timeline: [] as LedgerTimelineEntry[],
  }
  const state = parseCheckpointState(text)
  for (const fact of state.facts) {
    if (fact.kind === 'P' && isRealPath(fact.text)) result.paths.push(fact.text)
    if (fact.kind === 'F') result.fails.push(fact.text)
    if (fact.kind === 'C') result.commands.push(fact.text)
  }
  result.requirements = state.requirements.map((item) => item.text)
  if (text === undefined || text.length === 0) return result
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim()
    const write = /^W\s+(-?\d+)\s+(\S+)\s+(.+)$/.exec(line)
    if (write !== null) {
      const [, seq, tool, path] = write
      const value = path.trim()
      if (isRealPath(value) && Number.isSafeInteger(Number(seq)) && Number(seq) > 0) {
        result.timeline.push({ seq: Number(seq), tool, path: value })
      }
    }
  }
  return result
}

interface FillState {
  lines: string[]
  used: number
  budget: number
  seen: Set<string>
  /**
   * Distinct atoms that did not fit — a Set, not a counter. A reservation pass
   * followed by a backfill pass visits the same atom twice, so a counter
   * reported every elision twice (real regions logged 43 elided against 42
   * atoms in the region).
   */
  elided: Set<string>
}

/**
 * Fill one partition. `cap` is a soft reservation inside the shared `budget`:
 * a partition may borrow leftover room later, but never eat another's share
 * on the first pass.
 */
function fill(state: FillState, items: readonly string[], cap: number | undefined): number {
  let spent = 0
  let added = 0
  for (const item of items) {
    const line = item
    if (state.seen.has(line)) continue
    const cost = countTokens(line) + 1
    if (state.used + cost > state.budget) {
      state.elided.add(line)
      continue
    }
    if (cap !== undefined && spent + cost > cap) {
      state.elided.add(line)
      continue
    }
    state.seen.add(line)
    state.elided.delete(line)
    state.lines.push(line)
    state.used += cost
    spent += cost
    added += 1
  }
  return added
}

/**
 * The `K` section: what the agent itself concluded.
 *
 * P/F/C hold commands, paths and failures; none of them holds "the failure
 * denominator grew from 58 to 76" or "the cost dimension is void because prefix
 * caching already applies". Those live in assistant prose and in tool output,
 * and every shipped section dropped them — in the blind run the eight worst
 * evidence-sufficiency failures were exactly this kind of line.
 *
 * Two selectors, both narrow, because "append everything" is not compression:
 *   - a quantified claim (a measure word plus a number) where at least one
 *     number is rare in this history — a number said once is a result, a number
 *     said fifty times is boilerplate
 *   - a verdict sentence (`作废` `therefore` `真正`), which is how a conclusion
 *     with no digits survives
 */
const K_HEAD = '## 结论与数字（逐字，勿改写）'
const K_MEASURE = /tok|token|%|×|倍|\d{1,3}(?:,\d{3})+|\d+\s*条|\d+\s*行|\d+\s*次|\d+\s*字节|calls?|KB|MB|→|->|变成|涨|降到|从.{0,14}到/i
// A number on both sides of an arrow is the shape of "what did it become".
// `fails denominator: 58 → 76` is the whole answer to a question of that kind,
// and it used to lose to any line carrying a rare identifier — `rare` grew with
// every unique number, so a line made only of two common small integers scored 1.
const K_TRANSITION = /\d[\d,]*\s*(?:→|->|⇒|=>|升到|降到|涨到|变成)\s*\d[\d,]*/
const K_VERDICT = /作废|结论|因此|所以|真正|必须|不能|其实|反而|正确理由|原因是|说明|意味着/
const K_NOISE = /^[$>{}[\]|]|^\s*[-*]\s*$|console\.log|require\(|import |function |const |=>/
const K_IDENTIFIER = /^[\w.$-]+(?:\s+[\w.$-]+){0,2}$/
const K_LISTING = /\d{9,}/
const K_PER_NODE = 8
const K_LINE_CHARS = 200

const kLetters = (line: string): number => (line.match(/[A-Za-z\u4e00-\u9fa5]/g) ?? []).length

function collectConclusions(
  nodes: readonly { seq: number; message: RawMessage }[],
): { seq: number; line: string; score: number }[] {
  const textOf = (node: { message: RawMessage }): string => (node.message.content ?? []).map(blockText).join('\n')
  const density = new Map<string, number>()
  for (const node of nodes) {
    const numeric = textOf(node).replace(/(\d),(?=\d{3})/g, '$1').match(/\d+/g) ?? []
    for (const token of numeric) density.set(token, (density.get(token) ?? 0) + 1)
  }
  const seen = new Set<string>()
  const candidates: { seq: number; line: string; score: number }[] = []
  for (const node of nodes) {
    for (const raw of textOf(node).split(/\n|。|；|; /)) {
      const line = collapse(raw)
      if (line.length < 12 || line.length > 240) continue
      if (K_NOISE.test(line) || K_LISTING.test(line)) continue
      if (K_IDENTIFIER.test(line) && !/[\u4e00-\u9fa5]/.test(line)) continue
      // A line still has to say something; `<epoch> <bytes> /path` is numbers only.
      if (kLetters(line) < 12) continue
      const verdict = K_VERDICT.test(line)
      const numeric = line.replace(/(\d),(?=\d{3})/g, '$1').match(/\d+/g) ?? []
      const measured = K_MEASURE.test(line) && numeric.length > 0
      if (!measured && !verdict) continue
      const rare = numeric.filter((token) => token.length >= 2 && (density.get(token) ?? 0) <= 3).length
      // Order of value, highest first: a transition answers "what did it become",
      // a verdict answers "why", a rare identifier only locates. `rare` is capped
      // so a line cannot buy the top slot merely by listing many unique numbers.
      const transition = K_TRANSITION.test(line)
      const key = line.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '')
      if (key.length < 8 || seen.has(key)) continue
      seen.add(key)
      candidates.push({
        seq: node.seq,
        line: clip(line, K_LINE_CHARS),
        score: (transition ? 6 : 0) + (verdict ? 3 : 0) + Math.min(rare, 2) * 2 + (measured ? 1 : 0),
      })
    }
  }
  candidates.sort((left, right) => right.score - left.score)
  // Cap per node *after* ranking. Capping in text order silently dropped every
  // conclusion past the eighth bullet of a long memory block — which is exactly
  // where the facts worth keeping lived.
  const perNode = new Map<number, number>()
  const out: { seq: number; line: string; score: number }[] = []
  for (const candidate of candidates) {
    const count = perNode.get(candidate.seq) ?? 0
    if (count >= K_PER_NODE) continue
    perNode.set(candidate.seq, count + 1)
    out.push(candidate)
  }
  return out
}

// Frequency first, then newest. The tie-break is load-bearing: in a real session
// almost every path appears exactly once, so count compares equal for all of them
// and the sort silently fell back to insertion order — which kept `#165` while
// dropping a path the previous turn had just failed on. When nothing distinguishes
// two atoms by frequency, the recent one is the better guess for "what am I about
// to edit". Only legacy unanchored atoms have seq -1 and sort last.
const byCount = (map: Map<string, Atom>): { value: string; seq: number }[] =>
  [...map.entries()]
    .sort((left, right) => right[1].count - left[1].count || right[1].seq - left[1].seq)
    .map(([value, atom]) => ({ value, seq: atom.seq }))

/** `F#432`, or bare `F` when anchoring is off or the original seq is unknown. */
const anchorOf = (marker: string, seq: number, options: ResolvedLedgerOptions): string =>
  options.anchors && seq >= 0 ? `${marker}#${seq}` : marker

/** Apply the overall cap after the fact/timeline pools, keeping active rules whole. */
function capLedgerSections(sections: readonly string[], omissions: readonly string[], limit: number): { text: string; elided: number } {
  const candidates: BudgetCandidate[] = []
  const blocks: { header: string; ids: string[] }[] = []
  for (const [sectionIndex, section] of sections.entries()) {
    const [header, ...lines] = section.split('\n')
    const headerId = `header:${sectionIndex}`
    candidates.push({ id: headerId, text: header, cost: estimateEntryTokens(`${header}\n\n`), kind: 'history', priority: 0,
      mandatory: false, dependsOn: [], sourceSeqs: [], coverage: [] })
    const ids: string[] = []
    for (const [lineIndex, line] of lines.entries()) {
      const id = `${sectionIndex}:${lineIndex}`
      const seq = Number(/^(?:[PFC]#|K|W |U \(seq )(\d+)/u.exec(line)?.[1] ?? -1)
      const mandatory = line.startsWith('U ') && !/^U(?: \(seq \d+\))? \[goal\] /u.test(line)
      ids.push(id)
      candidates.push({ id, text: line, cost: estimateEntryTokens(`${line}\n\n`),
        kind: mandatory ? 'constraint' : 'history', priority: /^F[# ]/u.test(line) ? 10000 : 1000 + Math.max(seq, 0) / (Math.max(seq, 0) + 1),
        mandatory, dependsOn: [headerId], sourceSeqs: seq > 0 ? [seq] : [], coverage: [] })
    }
    blocks.push({ header, ids })
  }
  if (omissions.length) candidates.push({ id: 'carried:omissions', text: omissions.join('\n'), cost: estimateEntryTokens(`${omissions.join('\n')}\n\n`),
    kind: 'pointer', priority: 0, mandatory: true, dependsOn: [], sourceSeqs: [], coverage: [] })
  const plan = selectBudget(candidates, limit, { omissionFor: omitted => {
    const records = omitted.filter(item => !item.id.startsWith('header:'))
    if (!records.length) return undefined
    const seqs = records.flatMap(item => item.sourceSeqs).sort((a, b) => a - b)
    const text = `#omitted: ${records.length} 条 ledger 记录未入检查点${seqs.length ? `（seqs ${seqs[0]}-${seqs.at(-1)}）` : ''}，可用 recall 回查`
    return { id: 'omission:current', text, cost: estimateEntryTokens(`${text}\n\n`), kind: 'pointer', priority: 0,
      mandatory: false, dependsOn: [], sourceSeqs: seqs, coverage: [] }
  } })
  const selected = new Map(plan.selected.map(item => [item.id, item.text]))
  const rendered = blocks.flatMap(block => {
    const lines = block.ids.filter(id => selected.has(id)).map(id => selected.get(id)!)
    return lines.length ? [[block.header, ...lines].join('\n')] : []
  })
  rendered.push(...omissions)
  if (plan.omission) rendered.push(plan.omission.text)
  const text = rendered.join('\n\n')
  if (estimateEntryTokens(text) > limit) throw new Error(`ledger budget accounting exceeded its ${limit}-token cap`)
  return { text, elided: plan.omitted.filter(item => !item.id.startsWith('header:')).length }
}

/**
 * Render a ledger checkpoint.
 *
 * `previous` is the checkpoint this compaction supersedes; its atoms are
 * merged so repeated compactions keep the earlier paths.
 */
export function renderLedger(
  nodes: readonly { seq: number; message: RawMessage }[],
  options: ResolvedLedgerOptions,
  previous?: string,
): LedgerResult {
  nodes = nodes.filter((node) => !isCheckpointSource(node.message.source))
  const carried = parseLedger(previous)
  const carriedState = parseCheckpointState(previous)
  const fresh = collectAtoms(nodes)

  for (const fact of carriedState.facts) {
    if (fact.kind === 'P' && isRealPath(fact.text)) bump(fresh.paths, fact.text, fact.seq)
    if (fact.kind === 'F') bump(fresh.fails, fact.text, fact.seq)
    if (fact.kind === 'C') bump(fresh.commands, fact.text, fact.seq)
  }

  // Nodes arrive in region order, but the timeline is sorted by durable seq and
  // "last" in the U section means "most recently said", so use the same order.
  // Legacy unanchored U lines retain relative order; current lines preserve
  // their real durable seq and their kind, including revocation tombstones.
  const requirements = selectCheckpointRequirements(mergeCheckpointRequirements(
    carriedState.requirements,
    collectRequirementStates([...nodes].sort((left, right) => left.seq - right.seq)),
  ), REQUIREMENT_COUNT, REQUIREMENT_CHARS)

  const factHead = '## 关键事实（逐字，勿改写）'
  const state: FillState = {
    lines: [],
    used: countTokens(factHead),
    budget: options.ledgerBudget,
    seen: new Set(),
    elided: new Set(),
  }

  // `clip`, not `slice`: a silently shortened line reads like a complete one,
  // and an F line is quoted precisely so the reader can act on it verbatim.
  const paths = byCount(fresh.paths).map(({ value, seq }) => `${anchorOf('P', seq, options)} ${value}`)
  const fails = byCount(fresh.fails).map(({ value, seq }) => `${anchorOf('F', seq, options)} ${clip(value, options.atomChars)}`)
  const commands = byCount(fresh.commands).map(
    ({ value, seq }) => `${anchorOf('C', seq, options)} ${clip(value, options.atomChars)}`,
  )

  // Partitioned budget: failure lines are the cheapest information per token
  // and the only kind that a prose summarizer reliably drops, so they get a
  // reservation before paths. Order-filling starved them (81.8% vs 100%).
  fill(state, fails, Math.round(options.ledgerBudget * 0.35))
  fill(state, paths, Math.round(options.ledgerBudget * 0.45))
  fill(state, commands, Math.round(options.ledgerBudget * 0.2))
  // Backfill whatever the reservations left on the table.
  fill(state, paths, undefined)
  fill(state, fails, undefined)
  fill(state, commands, undefined)

  const writeHead = WRITE_HEAD
  const timeline: LedgerTimelineEntry[] = [...new Map([...carried.timeline, ...collectTimeline(nodes)]
    .map((entry) => [`${entry.seq}:${entry.tool}:${entry.path}`, entry])).values()].sort(
    (left, right) => left.seq - right.seq,
  )
  const timelineSelection = selectTimelineNewestFirst(timeline, options.timelineBudget)
  const timelineLines = timelineSelection.selected.map(timelineLine)
  if (timelineSelection.omitted.length > 0) {
    const omittedSeqs = timelineSelection.omitted.map((entry) => entry.seq)
    const minSeq = Math.min(...omittedSeqs)
    const maxSeq = Math.max(...omittedSeqs)
    timelineLines.unshift(minSeq === maxSeq ? `W omitted: seq ${minSeq}` : `W omitted: seqs ${minSeq}-${maxSeq}`)
  }
  let timelineUsed = countTokens(writeHead) + timelineLines.reduce((sum, line) => sum + countTokens(line) + 1, 0)
  while (timelineUsed > options.timelineBudget && timelineSelection.selected.length > 1) {
    const removed = timelineSelection.selected.shift()
    if (removed !== undefined) timelineSelection.omitted.push(removed)
    timelineLines.splice(1, 1)
    const omittedSeqs = timelineSelection.omitted.map((entry) => entry.seq)
    const minSeq = Math.min(...omittedSeqs)
    const maxSeq = Math.max(...omittedSeqs)
    timelineLines[0] = minSeq === maxSeq ? `W omitted: seq ${minSeq}` : `W omitted: seqs ${minSeq}-${maxSeq}`
    timelineUsed = countTokens(writeHead) + timelineLines.reduce((sum, line) => sum + countTokens(line) + 1, 0)
  }

  // Rules are additive outside F/P/C; the total cap selects optional records below.
  const requirementLines: string[] = []
  for (const requirement of requirements) requirementLines.push(renderCheckpointRequirement(requirement))

  const sections: string[] = []
  if (requirementLines.length > 0) sections.push([REQUIREMENT_HEAD, ...requirementLines].join('\n'))
  if (state.lines.length > 0) sections.push([factHead, ...state.lines].join('\n'))
  if (timelineLines.length > 0) sections.push([writeHead, ...timelineLines].join('\n'))
  if (options.kBudget > 0) {
    // Additive budget, like U: a conclusion traded for a path is a bad trade,
    // and the measured win came from having both rather than from reallocating.
    const kLines: string[] = []
    let kUsed = countTokens(K_HEAD)
    const conclusions = new Map(carriedState.facts.filter((fact) => fact.kind === 'K')
      .map((fact) => [fact.text, { seq: fact.seq, line: fact.text, score: 0 }]))
    for (const candidate of collectConclusions(nodes)) conclusions.set(candidate.line, candidate)
    for (const candidate of [...conclusions.values()].sort((a, b) => b.score - a.score || b.seq - a.seq)) {
      const line = `K${candidate.seq} ${candidate.line}`
      const cost = countTokens(line) + 1
      if (kUsed + cost > options.kBudget) continue
      kLines.push(line)
      kUsed += cost
    }
    if (kLines.length > 0) {
      kLines.sort((left, right) => Number(/\d+/.exec(left.slice(1))?.[0] ?? 0) - Number(/\d+/.exec(right.slice(1))?.[0] ?? 0))
      sections.push([K_HEAD, ...kLines].join('\n'))
    }
  }
  const omissions = [...new Set(carriedState.omissions)]
  const unbounded = [...sections, ...omissions].join('\n\n')
  const capped = options.maxTokens !== undefined && estimateEntryTokens(unbounded) > options.maxTokens
    ? capLedgerSections(sections, omissions, options.maxTokens)
    : { text: unbounded, elided: 0 }
  const { text } = capped
  const lines = text.split('\n')

  return {
    text,
    stats: {
      paths: lines.filter(line => /^P(?:#\d+)? /u.test(line)).length,
      fails: lines.filter(line => /^F(?:#\d+)? /u.test(line)).length,
      commands: lines.filter(line => /^C(?:#\d+)? /u.test(line)).length,
      requirements: lines.filter(line => line.startsWith('U ')).length,
      timeline: lines.filter(line => /^W \d+ /u.test(line)).length,
      tokens: countTokens(text),
      elided: state.elided.size + capped.elided,
    },
  }
}
