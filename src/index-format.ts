/**
 * The `format: index` checkpoint body.
 *
 * Purpose: keep every tool result **reachable** without copying any tool output
 * into the checkpoint. One row per result — `#<seq> <tool> <arg>` — plus the
 * hard-failure lines and the user's instructions verbatim. The model reads the
 * index, decides which rows matter, and pulls the originals back through
 * `recall #N`.
 *
 * Why this exists, measured on a real 285-node session (see
 * `tests/experiment-index-plus-diagnostics.mjs`):
 *
 *   - the ledger keeps 14/14 hard-failure lines but leaves 137/152 results with
 *     no address at all;
 *   - the compiled formats point at all 152 results but keep 1/14 of the
 *     deep diagnostics, and spend 57% of their tokens on prose;
 *   - an index row costs ~13 tokens. 152 rows + diagnostics + requirements came
 *     to 2,667 tokens against the ledger's 6,525 and the compiled 13,639, while
 *     reaching 152/152 results, 14/14 diagnostics and 6/6 user turns.
 *
 * The trade this format makes, stated plainly: it carries **no prose**, so it
 * cannot answer "why was X chosen". That is the one thing an index cannot
 * reconstruct, and `recall #N` is how the model gets it back.
 */
import {
  DEFAULT_TOOL_KEY_FIELDS,
  estimateEntryTokens,
  parseToolArguments,
  pickToolKeyArg,
} from './instant.ts'
import type { RawMessage } from './instant.ts'
import { collectRequirementStates } from './requirements.ts'
import { selectBudget } from './budget.ts'
import type { BudgetCandidate } from './budget.ts'
import { isCheckpointPathArgument, mergeCheckpointRequirements, parseCheckpointState, renderCheckpointRequirement, selectCheckpointRequirements } from './checkpoint-state.ts'
import type { CheckpointRow, CheckpointState } from './checkpoint-state.ts'

/**
 * Hard-failure line judge.
 *
 * Same intent as `HARD_FAIL` in ledger.ts, with two corrections measured on a
 * real transcript: that one is case-insensitive and opens with `[A-Za-z]*Error:`,
 * so it matches `isError: msg.isError,` — source code read by a Read call is
 * scored as a failure line. Capitalising the error class and anchoring each
 * alternative removes that class of false positive while keeping every real
 * diagnostic (TypeError / SyntaxError / `error TS2339` / `Command exited with
 * code N` / ENOENT / `No such file or directory`).
 */
export const INDEX_HARD_FAIL =
  /^(?:[A-Z][A-Za-z]*)?Error:|^error:|^error\[E?\d*\]|^panic:|^Traceback|^fatal:|^FAIL|^FAILED|^×|^✗|ENOENT|EACCES|EPERM|command not found|Permission denied|No such file|exited with code [1-9]|Segmentation fault|is not recognized|error TS\d+/

export interface IndexFormatOptions {
  /** Overall checkpoint cap, including headers and omission notices. */
  maxTokens?: number
  /** Token cap for the index rows themselves. */
  indexBudget?: number
  /** Token cap for the verbatim diagnostic lines. */
  diagnosticsBudget?: number
  /** Token cap for the quoted user instructions. */
  requirementBudget?: number
  /** Maximum optional goals; active constraints/preferences are never count-clipped. */
  requirementCount?: number
  /** Character cap for one collected failure line. */
  failChars?: number
  /** Character cap for an optional goal. Active rules are kept whole. */
  requirementChars?: number
}

export interface ResolvedIndexOptions {
  indexBudget: number
  diagnosticsBudget: number
  requirementBudget: number
  requirementCount: number
  failChars: number
  requirementChars: number
}

/**
 * Defaults are the measured shape of a 285-node session: 152 rows fit in 2,042
 * tokens, the diagnostics in 700, the instructions in 129. Round numbers leave
 * headroom for a larger region without inviting a checkpoint that outgrows the
 * region it replaces.
 *
 * `diagnosticsBudget` is 768 because 768 is where the calibration region stops
 * growing: it renders 30 failure lines / 2,858 tokens and loses nothing, while
 * 512 renders 21 lines and silently drops four of the eighteen failed calls'
 * diagnoses. The pool is a ceiling, not an allocation — past the ceiling, extra
 * budget changes neither size nor coverage.
 */
export const DEFAULT_INDEX_OPTIONS: ResolvedIndexOptions = Object.freeze({
  indexBudget: 2048,
  diagnosticsBudget: 768,
  requirementBudget: 256,
  requirementCount: 8,
  failChars: 200,
  requirementChars: 160,
})

export interface IndexFormatStats {
  /** Tool results in the shadowed region (plus carried rows). */
  results: number
  /** Rows that fit inside `indexBudget`. */
  indexed: number
  /** Rows dropped by the index budget. */
  elided: number
  /** Verbatim diagnostic lines emitted. */
  diagnostics: number
  /** Quoted user instructions emitted. */
  requirements: number
  /** Token cost of the rendered checkpoint. */
  tokens: number
}

export interface IndexFormatResult {
  text: string
  stats: IndexFormatStats
}

/**
 * Budgets sized to the region, never to a fixed guess.
 *
 * The shipped numbers (2048 / 768 / 256) are calibrated on a 152-result region.
 * A 314-result TypeScript session overflows them: the fixed pool elides 91
 * results and keeps 21 of 54 failure lines, which breaks the format's whole
 * promise. The pools are ceilings rather than allocations, so raising them
 * costs nothing where the content is smaller — a 243k-token region still
 * renders 2,858 tokens with a 24,318-token allowance, byte-identically. Sizing
 * them from the content is therefore free; eliding results is not.
 *
 * Each pool uses the rendered line costs of carried and fresh state together.
 * Active rules are kept whole; only optional goals have count/character caps.
 * The overall checkpoint cap still bounds all pools and omission notices.
 */
export const autoIndexOptions = (
  nodes: readonly { seq: number; message: RawMessage }[],
  previous?: string,
  options: Partial<IndexFormatOptions> = {},
): Pick<ResolvedIndexOptions, 'indexBudget' | 'diagnosticsBudget' | 'requirementBudget' | 'requirementCount'> => {
  const resolved = { ...DEFAULT_INDEX_OPTIONS, ...options }
  const state = collectIndexState(nodes, previous, resolved.failChars)
  const requirementCount = options.requirementCount ?? Math.max(DEFAULT_INDEX_OPTIONS.requirementCount, Math.min(32, state.requirements.length))
  const requirements = selectCheckpointRequirements(state.requirements, requirementCount, resolved.requirementChars)
  const { renderRow, rootLine } = indexRowRenderer(state.rows)
  const cost = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + lineCost(line), 0)
  return {
    indexBudget: Math.max(resolved.indexBudget, cost([INDEX_HEAD, ...(rootLine ? [rootLine] : []), ...state.rows.map(renderRow)]) + 32),
    diagnosticsBudget: Math.max(resolved.diagnosticsBudget, cost([DIAGNOSTIC_HEAD, ...state.diagnostics.map(({ seq, line }) => `F #${seq} ${line}`)]) + 32),
    requirementBudget: Math.max(resolved.requirementBudget, cost([REQUIREMENT_HEAD, ...requirements.map(renderCheckpointRequirement)]) + 32),
    requirementCount,
  }
}

type IndexRow = CheckpointRow

const collapse = (value: string): string => value.replace(/\s+/g, ' ').trim()

/** Tool result text, descending into legacy `tool-result` wrappers. */
const textOf = (blocks: RawMessage['content']): string => {
  const parts: string[] = []
  for (const block of blocks ?? []) {
    if (block.type === 'text') parts.push(block.text ?? '')
    else if (block.type === 'tool-result') parts.push(textOf(block.content))
  }
  return parts.join('\n')
}

/** `RawMessage` types only id/role/content/source; the tool fields are runtime. */
type ToolCarrier = RawMessage & { toolCallId?: string; isError?: boolean }

const isResult = (message: RawMessage): boolean =>
  message.role === 'tool'
  || (message.content ?? []).some((block) => block.type === 'tool-result')

const resultCallId = (message: RawMessage): string | undefined =>
  (message as ToolCarrier).toolCallId ?? message.content?.[0]?.toolCallId

const isErrorResult = (message: RawMessage): boolean =>
  (message as ToolCarrier).isError === true || message.content?.[0]?.isError === true

/** The absolute prefix most path rows share; one root line pays for itself. */
const dominantPrefix = (paths: readonly string[]): string | undefined => {
  const counts = new Map<string, number>()
  for (const path of paths) {
    const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    if (cut <= 0) continue
    const prefix = path.slice(0, cut + 1)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let best: { prefix: string; count: number } | undefined
  for (const [prefix, count] of counts) {
    if (count < 3) continue
    if (best === undefined || count * prefix.length > best.count * best.prefix.length) best = { prefix, count }
  }
  return best?.prefix
}

/**
 * Two words of a command, not the whole thing.
 *
 * The full command is in the transcript and one `#seq` away; repeating its flags
 * in the index is what made the first draft of this format 9,653 tokens instead
 * of 2,667. A path is different: it names an entity, so it stays recognisable.
 */
/**
 * Two words of the first thing the command actually runs.
 *
 * Three shapes had to be handled, all of them found by the readback sweep:
 * a script starting `ADB="…/adb.exe"` (the first "word" is an assignment, and
 * joining words across newlines produced `adb.exe"; echo`, a string that
 * appears nowhere in the command), `compressBash` folding every line into
 * `a; b; c`, and pure-assignment scripts. The rule: drop leading `NAME=value;`
 * segments, then take the first two tokens of one line, so the argument stays a
 * literal substring of what was run.
 */
const shortCommand = (command: string): string => {
  // Work on the RAW command, not the compressed one: `compressBash` folds lines
  // into `a; b; c` and truncates at 120 characters, so a two-word slice of its
  // output can be an unterminated fragment like `APK="/data/app/~~…` that
  // appears nowhere in what was actually run.
  const lines = command.split('\n').map((part) => part.trim()).filter((part) => part.length > 0)
  const line = lines.find((part) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(part) && !part.startsWith('#'))
    ?? lines[0]
    ?? ''
  const two = /^(\S+)(?:\s+\S+)?/.exec(line)
  const head = two === null ? line : two[0]
  return head.length > 60 ? `${head.slice(0, 60)}…` : head
}

/**
 * The first short, descriptive string one level inside `parsed`.
 *
 * Some calls carry no scalar argument at all: `ask_user_question` sends
 * `questions: [{header, question, options}]` and `subagent` sends
 * `tasks: [{agent, task, …}]`, so the row rendered as a bare tool name and the
 * address told the model nothing beyond which tool ran. Only label-like field
 * names are accepted, and only one level deep: a diff body (`edits`) or a file
 * listing is content, not a label.
 */
const NESTED_LABEL_KEYS = [
  'header', 'description', 'name', 'question', 'query', 'pattern',
  'task', 'objective', 'file_path', 'path', 'command', 'agent',
]

const nestedLabel = (parsed: Record<string, unknown>): string | undefined => {
  for (const value of Object.values(parsed)) {
    const item = Array.isArray(value) ? value[0] : value
    if (item === null || typeof item !== 'object') continue
    const record = item as Record<string, unknown>
    for (const key of NESTED_LABEL_KEYS) {
      const candidate = record[key]
      if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate
    }
  }
  return undefined
}

const rowOf = (
  seq: number,
  message: RawMessage,
  name: string,
  parsed: Record<string, unknown> | null,
  callSeq?: number,
): IndexRow => {
  const rawCommand = parsed !== null && typeof parsed.command === 'string' ? parsed.command : undefined
  // `pickToolKeyArg('bash', …)` returns the command itself (bash's key field IS
  // command); feeding that into the path branch would "shorten" a command with
  // path rules and silently truncate it at a slash.
  const keyArg = pickToolKeyArg(name, parsed, DEFAULT_TOOL_KEY_FIELDS)
  let arg = ''
  if (rawCommand !== undefined) {
    arg = shortCommand(rawCommand)
  } else if (typeof keyArg === 'string') {
    arg = collapse(keyArg)
  } else if (parsed !== null && typeof parsed === 'object') {
    const first = Object.values(parsed).find((value): value is string => typeof value === 'string' && value.trim().length > 0)
      ?? nestedLabel(parsed)
    if (first !== undefined) arg = collapse(first).slice(0, 60)
  }
  const hard = textOf(message.content)
    .split('\n')
    .some((line) => line.trim().length > 0 && INDEX_HARD_FAIL.test(line.trim()))
  const flagged = hard || isErrorResult(message)
  return { seq, tool: name, callSeq, arg, flagged }
}

/**
 * Verbatim failure lines for one result, capped and de-duplicated.
 *
 * An `isError` result with no matching line still failed — "Command aborted",
 * "Could not find the exact text in <path>" — and its whole diagnosis is the
 * top line, so that line is kept. Without this fallback the regex decides
 * which failures are legible, and it only knows the systemic ones.
 */
const failsOf = (message: RawMessage, chars: number): string[] => {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of textOf(message.content).split('\n')) {
    const line = raw.trim()
    if (line.length === 0 || !INDEX_HARD_FAIL.test(line)) continue
    const clipped = line.length > chars ? `${line.slice(0, chars)}…` : line
    if (seen.has(clipped)) continue
    seen.add(clipped)
    out.push(clipped)
  }
  if (out.length > 0 || !isErrorResult(message)) return out
  const head = textOf(message.content).split('\n').map((line) => line.trim()).find((line) => line.length > 0)
  return head === undefined ? out : [head.length > chars ? `${head.slice(0, chars)}…` : head]
}

/**
 * The user's own instructions, newest last.
 *
 * The ledger caps this at three messages; measured, nine instructions cost 129
 * tokens and lift retention from 1/6 to 6/6, so the cap here is a budget rather
 * than a count. Only `source.kind === 'user'` contributes: the region also holds
 * re-injected runtime snapshots, skill catalogs and the previous checkpoint, and
 * quoting those would repeat the same paragraphs forever.
 */
export const collectIndexRequirements = (
  nodes: readonly { seq?: number; message: RawMessage }[],
  count: number,
  chars: number,
): string[] => {
  const requirements = mergeCheckpointRequirements([], collectRequirementStates(nodes))
  const bySource = new Map<number, string[]>()
  for (const requirement of requirements) {
    if (requirement.status !== 'active' || requirement.kind === 'revocation') continue
    const values = bySource.get(requirement.sourceSeq) ?? []
    values.push(requirement.text)
    bySource.set(requirement.sourceSeq, values)
  }
  const mandatorySources = new Set(requirements.filter((item) => item.kind !== 'goal').map((item) => item.sourceSeq))
  return [...bySource.entries()]
    .sort((left, right) => left[0] - right[0])
    .filter(([seq], index, all) => mandatorySources.has(seq) || index >= all.length - count)
    .map(([seq, values]) => {
      const joined = values.map(collapse).join(' / ')
      return !mandatorySources.has(seq) && joined.length > chars ? `${joined.slice(0, chars)}…` : joined
    })
}

const INDEX_HEAD = '## 结果索引（`#seq` 可用 recall 取回原文）'
const DIAGNOSTIC_HEAD = '## 诊断（逐字，`#seq` 可回查原始输出）'
const REQUIREMENT_HEAD = '## 用户要求（逐字）'
// Charge the literal separator too; non-whitespace token counts need no fixed padding.
const lineCost = (line: string): number => estimateEntryTokens(`${line}\n\n`)

/** Rehydrate first, then overlay fresh durable events. */
function collectIndexState(nodes: readonly { seq: number; message: RawMessage }[], previous: string | undefined, failChars: number): CheckpointState {
  const state = parseCheckpointState(previous)
  const calls = new Map<string, { name: string; args: Record<string, unknown> | null; seq: number }>()
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type !== 'tool-call' || typeof block.id !== 'string') continue
      calls.set(block.id, { name: block.name ?? 'tool', args: typeof block.arguments === 'string' ? parseToolArguments(block.arguments) : null, seq })
    }
  }
  const rows = new Map(state.rows.map((row) => [row.seq, row]))
  const diagnostics = new Map(state.diagnostics.map((item) => [`${item.seq}:${item.line}`, item]))
  for (const { seq, message } of nodes) {
    if (!isResult(message) || !Number.isSafeInteger(seq) || seq < 1) continue
    const call = calls.get(resultCallId(message) ?? '')
    const old = rows.get(seq)
    const row = rowOf(seq, message, call?.name ?? old?.tool ?? 'tool', call?.args ?? null,
      call !== undefined && Number.isSafeInteger(call.seq) && call.seq >= 1 ? call.seq : old?.callSeq)
    if (!call && old) row.arg = old.arg
    rows.set(seq, row)
    for (const line of failsOf(message, failChars)) diagnostics.set(`${seq}:${line}`, { seq, line })
  }
  state.rows = [...rows.values()].sort((a, b) => a.seq - b.seq)
  state.diagnostics = [...diagnostics.values()].sort((a, b) => a.seq - b.seq || a.line.localeCompare(b.line))
  state.requirements = mergeCheckpointRequirements(state.requirements, collectRequirementStates(nodes))
  return state
}

function indexRowRenderer(rows: readonly CheckpointRow[]): { rootLine?: string; renderRow: (row: CheckpointRow) => string } {
  const prefix = dominantPrefix(rows.filter((row) => isCheckpointPathArgument(row.tool, row.arg)).map((row) => row.arg))
  return {
    rootLine: prefix === undefined ? undefined : `R: ${prefix}`,
    renderRow: (row) => {
      const rooted = prefix !== undefined && isCheckpointPathArgument(row.tool, row.arg) && row.arg.startsWith(prefix)
      const suffix = rooted ? row.arg.slice(prefix!.length) : ''
      const arg = rooted ? `R:${suffix.startsWith('"') || suffix.endsWith(' !') ? JSON.stringify(suffix) : suffix}`
        : row.arg.startsWith('R:') || row.arg.startsWith('"') || row.arg.endsWith(' !') ? JSON.stringify(row.arg) : row.arg
      return `#${row.seq} ${row.tool}${row.callSeq === undefined ? '' : `@${row.callSeq}`} ${arg}${row.flagged ? ' !' : ''}`.trimEnd()
    },
  }
}

/** One selection pass covers section limits, the overall cap, and omission notices. */
export function renderIndexCheckpoint(
  nodes: readonly { seq: number; message: RawMessage }[],
  options: Partial<IndexFormatOptions> = {},
  previous?: string,
): IndexFormatResult {
  const resolved = { ...DEFAULT_INDEX_OPTIONS, ...options }
  const state = collectIndexState(nodes, previous, resolved.failChars)
  const { renderRow, rootLine } = indexRowRenderer(state.rows)
  const requirements = selectCheckpointRequirements(state.requirements, resolved.requirementCount, resolved.requirementChars)
  const candidates: BudgetCandidate[] = []
  const add = (id: string, text: string, pool: string, seq: number, priority: number, mandatory = false, dependsOn: string[] = []): void => {
    candidates.push({ id, text, pool, cost: lineCost(text), kind: mandatory && pool === 'requirements' ? 'constraint' : 'history',
      priority, gain: priority, mandatory, dependsOn, sourceSeqs: seq >= 0 ? [seq] : [], coverage: [pool] })
  }
  add('header:index', [INDEX_HEAD, ...(rootLine ? [rootLine] : [])].join('\n'), 'index', -1, 0, true)
  add('header:diagnostics', DIAGNOSTIC_HEAD, 'diagnostics', -1, 0)
  add('header:requirements', REQUIREMENT_HEAD, 'requirements', -1, 0)
  for (const row of state.rows) add(`row:${row.seq}`, renderRow(row), 'index', row.seq, 1000 + row.seq / (row.seq + 1))
  for (const [index, item] of state.diagnostics.entries()) {
    add(`diagnostic:${index}`, `F #${item.seq} ${item.line}`, 'diagnostics', item.seq, 10000 + item.seq / (item.seq + 1), false, ['header:diagnostics'])
  }
  for (const [index, item] of requirements.entries()) {
    add(`requirement:${index}`, renderCheckpointRequirement(item), 'requirements', item.sourceSeq, 2000 + Math.max(0, item.sourceSeq) / (Math.max(0, item.sourceSeq) + 1),
      item.kind !== 'goal', ['header:requirements'])
  }
  const oldOmissions = [...new Set(state.omissions)]
  const selectedRequirements = new Set(requirements.map((item) => item.id))
  const olderGoals = state.requirements.filter((item) => item.kind === 'goal' && !selectedRequirements.has(item.id))
  if (olderGoals.length > 0) {
    const seqs = olderGoals.map((item) => item.sourceSeq).filter((seq) => seq >= 0).sort((a, b) => a - b)
    oldOmissions.push(`#omitted: ${olderGoals.length} 条较早目标${seqs.length ? `（seqs ${seqs[0]}-${seqs.at(-1)}）` : ''}，可用 recall 回查`)
  }
  if (oldOmissions.length > 0) add('previous:omissions', oldOmissions.join('\n'), 'omissions', -1, 0, true)
  const limit = options.maxTokens ?? resolved.indexBudget + resolved.diagnosticsBudget + resolved.requirementBudget + 128
  const plan = selectBudget(candidates, limit, {
    poolLimits: { index: resolved.indexBudget, diagnostics: resolved.diagnosticsBudget, requirements: resolved.requirementBudget },
    omissionFor: (omitted) => {
      const dropped = omitted.filter((item) => !item.id.startsWith('header:'))
      if (dropped.length === 0) return undefined
      const seqs = dropped.flatMap((item) => item.sourceSeqs).sort((a, b) => a - b)
      const count = (pool: string): number => dropped.filter((item) => item.pool === pool).length
      const span = seqs.length === 0 ? '' : `（seqs ${seqs[0]}-${seqs.at(-1)}）`
      const text = `#omitted: ${count('index')} 行结果、${count('diagnostics')} 条诊断、${count('requirements')} 条目标未入检查点${span}，可用 #seq 回查`
      return { id: 'omission:current', text, cost: lineCost(text), kind: 'pointer', priority: 0, mandatory: false, dependsOn: [], sourceSeqs: seqs, coverage: [] }
    },
  })
  const selected = new Set(plan.selected.map((item) => item.id))
  const sections = [candidates.find((item) => item.id === 'header:index')!.text,
    ...state.rows.filter((row) => selected.has(`row:${row.seq}`)).map(renderRow)]
  const renderPool = (pool: string, header: string): void => {
    const lines = candidates.filter((item) => item.pool === pool && !item.id.startsWith('header:') && selected.has(item.id))
      .sort((a, b) => (a.sourceSeqs[0] ?? -1) - (b.sourceSeqs[0] ?? -1))
    if (lines.length > 0) sections.push('', header, ...lines.map((item) => item.text))
  }
  renderPool('diagnostics', DIAGNOSTIC_HEAD)
  renderPool('requirements', REQUIREMENT_HEAD)
  sections.push(...oldOmissions)
  if (plan.omission) sections.push(plan.omission.text)
  const text = sections.join('\n').trim()
  const indexed = state.rows.filter((row) => selected.has(`row:${row.seq}`)).length
  const tokens = estimateEntryTokens(text)
  if (tokens > limit) throw new Error(`index budget accounting exceeded its ${limit}-token cap (${tokens})`)
  return { text, stats: { results: state.rows.length, indexed, elided: state.rows.length - indexed,
    diagnostics: state.diagnostics.filter((_, index) => selected.has(`diagnostic:${index}`)).length,
    requirements: requirements.filter((_, index) => selected.has(`requirement:${index}`)).length, tokens } }
}
