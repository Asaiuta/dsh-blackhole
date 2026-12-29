/**
 * Structured, deterministic summary compiler adapted from pi-blackhole's
 * pi-vcc layer.  The compiler deliberately works on a small structural view
 * of DSH messages so it remains independent from the optional dsh-tools
 * package and can be used by both compaction and recall tests.
 */

import {
  SUMMARY_SECTION_TITLES, boundSummaryHistory, mergeSummaryAst, parseSummaryAst, renderSummaryAst, summaryHistoryFromEntries,
  compactOmissionRanges, stripFooter, withSectionItems,
} from './checkpoint-ast.ts'
import type { SummaryAst } from './checkpoint-ast.ts'
import { parseCheckpointState, renderCheckpointRequirement } from './checkpoint-state.ts'
import { isCheckpointSource } from './instant.ts'
import { collectRequirementStates, foldRequirements, PREFERENCE_WORD_RE } from './requirements.ts'
import type { Requirement } from './requirements.ts'
import { isHarnessContextSource, isTransientContextSource } from './message-sources.ts'

export interface BlackholeBlock {
  readonly type?: string
  readonly text?: string
  readonly id?: string
  readonly name?: string
  readonly arguments?: string | Record<string, unknown>
  readonly toolCallId?: string
  readonly content?: readonly BlackholeBlock[]
  readonly isError?: boolean
  readonly [key: string]: unknown
}

export interface BlackholeMessage {
  readonly id?: string
  readonly role?: string
  readonly content?: readonly BlackholeBlock[]
  readonly source?: {
    readonly kind?: string
    readonly plugin?: string
    readonly [key: string]: unknown
  }
}

export type BlackholeBlockKind =
  | 'user'
  | 'assistant'
  | 'context'
  | 'thinking'
  | 'tool-call'
  | 'tool-result'

export interface NormalizedBlackholeBlock {
  readonly kind: BlackholeBlockKind
  readonly text: string
  readonly seq: number
  readonly messageIndex: number
  readonly name?: string
  readonly args?: string | Record<string, unknown>
  readonly callId?: string
  readonly toolCallId?: string
  readonly isError?: boolean
}

export interface BlackholeSummaryInput {
  readonly messages: readonly BlackholeMessage[]
  readonly seqs?: readonly number[]
  readonly previousSummary?: string
  /** Authoritative active task from durable goal/change events; null means none is active. */
  readonly activeGoal?: string | null
  readonly briefTranscript?: string
  readonly briefEntries?: readonly { readonly seq: number; readonly text: string; readonly kind: string }[]
  readonly maxTokens?: number
  readonly noisePatterns?: readonly RegExp[]
}

export const BLACKHOLE_RECALL_NOTE =
  'The conversation before this point has been compacted into the summary above. ' +
  'Details not captured here — exact code, error messages, file paths — are only recoverable via `recall`. ' +
  'Use `recall` to search the session history. Do not redo work already completed.'

const DEFAULT_NOISE_TOOLS = new Set([
  'TodoWrite', 'TodoRead', 'ToolSearch', 'WebSearch', 'AskUser',
  'ExitSpecMode', 'GenerateDroid', 'todo/write', 'todo/read',
])

const DEFAULT_NOISE_STRINGS = [
  'Continue from where you left off.',
  'No response requested.',
  'IMPORTANT: TodoWrite was not called yet.',
]

const DEFAULT_NOISE_XML =
  /<(?:system-reminder|ide_opened_file|command-message|context-window-usage|task-notification)[^>]*>[\s\S]*?<\/(?:system-reminder|ide_opened_file|command-message|context-window-usage|task-notification)>/gi

const BLOCKER_RE =
  /\b(fail(?:ed|s|ure|ing)?|broken|cannot|can't|won't work|does not work|doesn't work|still (?:broken|failing|wrong)|blocked|blocker|not (?:fixed|resolved|working)|crash(?:es|ed|ing)?)\b/i

const TASK_RE =
  /\b(fix|implement|add|create|build|refactor|debug|investigate|update|remove|delete|migrate|deploy|test|write|set up)\b/i

const SCOPE_CHANGE_RE =
  /\b(instead|actually|change of plan|forget that|new task|switch to|now I want|pivot|let'?s do|stop .* and)\b/i

// Han text has no `\b` word boundaries, so the Chinese vocabulary is matched
// as plain substrings rather than folded into the English patterns above.
const BLOCKER_ZH_RE = /失败|报错|出错|无法|崩溃|卡住|阻塞|没修好|还是不行|仍然不行|不起作用|不生效/u
const TASK_ZH_RE = /修复|实现|添加|新增|创建|重构|调试|排查|更新|删除|迁移|部署|测试|编写|优化|改成|改为/u
const SCOPE_CHANGE_ZH_RE = /换成|改成|改为|新任务|算了|先别管|不做了|现在要|接下来/u

const isBlocker = (line: string): boolean => BLOCKER_RE.test(line) || BLOCKER_ZH_RE.test(line)

const PATH_KEYS = ['path', 'file_path', 'filePath', 'file', 'filename', 'target'] as const
const READ_TOOLS = new Set(['read', 'read_file', 'Read', 'View', 'cat', 'glob', 'grep'])
const WRITE_TOOLS = new Set(['edit', 'write', 'Edit', 'Write', 'MultiEdit', 'edit_file', 'write_file'])

const asText = (value: unknown): string => typeof value === 'string' ? value : ''

const flattenText = (blocks: readonly BlackholeBlock[] | undefined): string =>
  (blocks ?? []).map((block) => {
    if (block.type === 'text' || block.type === 'reasoning') return asText(block.text)
    if (block.type === 'tool-result') return flattenText(block.content)
    return ''
  }).filter(Boolean).join('\n')

const sanitize = (text: string): string => text
  .replaceAll('\r', '')
  .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
  .trim()

const parseArguments = (args: string | Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
  if (args !== undefined && typeof args === 'object') return args
  if (typeof args !== 'string') return undefined
  try {
    const parsed: unknown = JSON.parse(args)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

const firstString = (value: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined => {
  if (value === undefined) return undefined
  for (const key of keys) {
    if (typeof value[key] === 'string' && value[key].trim()) return value[key] as string
  }
  return undefined
}

const clip = (text: string, max: number): string => {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= max ? clean : `${clean.slice(0, Math.max(0, max - 1)).trimEnd()}…`
}

const linesOf = (text: string): string[] => text.split('\n').map((line) => line.trim()).filter(Boolean)

const seqLabel = (seq: number): string => seq >= 0 ? ` (seq ${seq})` : ''

/** Convert DSH messages into the normalized block vocabulary used by VCC. */
export function normalizeBlackholeMessages(
  messages: readonly BlackholeMessage[],
  seqs: readonly number[] = [],
): NormalizedBlackholeBlock[] {
  const toolNames = new Map<string, string>()
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type === 'tool-call' && typeof block.id === 'string' && typeof block.name === 'string') {
        toolNames.set(block.id, block.name)
      }
    }
  }

  const normalized: NormalizedBlackholeBlock[] = []
  messages.forEach((message, messageIndex) => {
    // A prior DSH compaction checkpoint is the durable previous-summary input,
    // not fresh transcript content. It is merged explicitly by
    // `previousCheckpointSummary()` below. rc.2 registers the
    // `compact-checkpoint` source kind; the legacy free-form marker stays.
    const source = message.source
    if (isCheckpointSource(source)) return
    if (message.role === 'system' || message.role === 'developer' || isTransientContextSource(source)) return
    const seq = seqs[messageIndex] ?? -1
    // rc.2 promotes tool results to first-class tool-role messages; the
    // legacy shape carries them as a leading `tool-result` user block below.
    if (message.role === 'tool') {
      const toolMessage = message as BlackholeMessage & { toolCallId?: unknown; isError?: unknown }
      const toolCallId = typeof toolMessage.toolCallId === 'string' ? toolMessage.toolCallId : undefined
      normalized.push({
        kind: 'tool-result',
        text: flattenText(message.content),
        seq,
        messageIndex,
        name: toolCallId === undefined ? undefined : toolNames.get(toolCallId),
        toolCallId,
        ...(toolMessage.isError === true ? { isError: true } : {}),
      })
      return
    }
    const role = message.role === 'assistant' ? 'assistant'
      : isHarnessContextSource(source) ? 'context' : 'user'
    for (const block of message.content ?? []) {
      switch (block.type) {
        case 'text': {
          const text = sanitize(asText(block.text))
          if (text) normalized.push({ kind: role, text, seq, messageIndex })
          break
        }
        case 'reasoning': {
          const text = sanitize(asText(block.text))
          if (text) normalized.push({ kind: 'thinking', text, seq, messageIndex })
          break
        }
        case 'tool-call':
          normalized.push({
            kind: 'tool-call',
            text: '',
            seq,
            messageIndex,
            name: typeof block.name === 'string' ? block.name : 'unknown',
            args: block.arguments,
            callId: typeof block.id === 'string' ? block.id : undefined,
          })
          break
        case 'tool-result': {
          const toolCallId = typeof block.toolCallId === 'string' ? block.toolCallId : undefined
          normalized.push({
            kind: 'tool-result',
            text: sanitize(flattenText(block.content)),
            seq,
            messageIndex,
            name: toolCallId === undefined ? undefined : toolNames.get(toolCallId),
            toolCallId,
            isError: block.isError,
          })
          break
        }
        case 'image':
        case 'document':
        case 'file':
          normalized.push({ kind: role, text: `[${block.type}]`, seq, messageIndex })
          break
        default:
          if (role !== 'assistant' && typeof block.text === 'string') {
            const text = sanitize(block.text)
            if (text) normalized.push({ kind: role, text, seq, messageIndex })
          }
          break
      }
    }
  })
  return normalized
}

/** Apply pi-blackhole's noise suppression rules to normalized DSH blocks. */
export function filterBlackholeNoise(
  blocks: readonly NormalizedBlackholeBlock[],
  noisePatterns: readonly RegExp[] = [],
): NormalizedBlackholeBlock[] {
  const patterns = noisePatterns.length > 0 ? noisePatterns : [DEFAULT_NOISE_XML]
  return blocks.flatMap((block) => {
    if (block.kind === 'thinking') return []
    if ((block.kind === 'tool-call' || block.kind === 'tool-result') && block.name !== undefined && DEFAULT_NOISE_TOOLS.has(block.name)) return []
    if (block.kind !== 'user') return [block]
    if (DEFAULT_NOISE_STRINGS.some((noise) => block.text.includes(noise))) return []
    let text = block.text
    for (const pattern of patterns) text = text.replace(pattern, '')
    text = text.replace(/<\/?(?:command-name|command-args)>/gi, '').trim()
    return text ? [{ ...block, text }] : []
  })
}

const extractGoals = (blocks: readonly NormalizedBlackholeBlock[]): string[] => {
  const goals: string[] = []
  let latestScope: string[] | undefined
  let latestScopeSeq = -1
  for (const block of blocks) {
    if (block.kind !== 'user') continue
    const candidates = linesOf(block.text)
      .filter((line) => line.length > 5 && line.length <= 220)
      .filter((line) => !/^```|^(?:https?:|file:|\/)/i.test(line))
      .map((line) => line.replace(/^\s*[-*+\d.]+\s+/, '').trim())
    if (candidates.length === 0) continue
    if (goals.length === 0) goals.push(...candidates.slice(0, 6).map((line) => clip(line, 120)))
    const head = block.text.slice(0, 220)
    if (SCOPE_CHANGE_RE.test(block.text) || SCOPE_CHANGE_ZH_RE.test(head) || TASK_RE.test(head) || TASK_ZH_RE.test(head)) {
      latestScope = candidates.slice(0, 3).map((line) => clip(line, 180))
      latestScopeSeq = block.seq
    }
  }
  if (latestScope !== undefined && latestScope.length > 0 && goals.length > latestScope.length) {
    goals.push('[Scope change]', ...latestScope.map((line) => `${line}${seqLabel(latestScopeSeq)}`))
  }
  return [...new Set(goals)].slice(0, 8)
}

const extractFiles = (blocks: readonly NormalizedBlackholeBlock[]): string[] => {
  const read = new Set<string>()
  const modified = new Set<string>()
  const addPath = (target: Set<string>, path: string | undefined) => {
    const normalized = path?.replaceAll('\\', '/').trim()
    if (normalized) target.add(normalized)
  }
  for (const block of blocks) {
    if (block.kind !== 'tool-call' || block.name === undefined) continue
    const args = parseArguments(block.args)
    const path = firstString(args, PATH_KEYS)
    if (READ_TOOLS.has(block.name)) addPath(read, path)
    if (WRITE_TOOLS.has(block.name)) addPath(modified, path)
    if ((block.name === 'bash' || block.name === 'shell') && typeof block.args === 'string') {
      const command = block.args
      const matches = command.match(/(?:^|\s)(?:cat|sed|rg|grep|git\s+diff)\s+(?:[^\s]+\s+)*([\w./\\-]+\.[\w-]+)/g) ?? []
      for (const match of matches) addPath(read, match.split(/\s+/).at(-1))
    }
  }
  for (const path of modified) read.delete(path)
  const format = (name: string, values: Set<string>) => values.size > 0 ? `- ${name}: ${[...values].slice(0, 12).join(', ')}${values.size > 12 ? ` (+${values.size - 12} more)` : ''}` : ''
  return [format('Modified', modified), format('Read', read)].filter(Boolean)
}

const extractCommits = (blocks: readonly NormalizedBlackholeBlock[]): string[] => {
  const commits: string[] = []
  for (const block of blocks) {
    const raw = block.kind === 'tool-call' ? block.args : block.text
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw ?? '')
    if (!/git\s+commit\b/i.test(text)) continue
    const message = text.match(/(?:-m|--message)\s+["']([^"']+)["']/i)?.[1]
    commits.push(message ? clip(message, 160) : clip(text, 160))
  }
  return [...new Set(commits)].slice(-8)
}

const extractOutstanding = (blocks: readonly NormalizedBlackholeBlock[]): string[] => {
  const items: string[] = []
  for (const block of blocks.slice(-20)) {
    if (block.kind === 'tool-result' && block.isError && block.text) {
      items.push(`[${block.name ?? 'tool'}] ${clip(block.text, 150)}`)
      continue
    }
    if (block.kind !== 'assistant' && block.kind !== 'user') continue
    for (const line of linesOf(block.text)) {
      if (!isBlocker(line) || line.length < (/\p{Script=Han}/u.test(line) ? 5 : 15)) continue
      const item = `${block.kind === 'user' ? '[user] ' : ''}${clip(line, 150)}${seqLabel(block.seq)}`
      if (!items.includes(item)) items.push(item)
      break
    }
  }
  return items.slice(0, 5)
}

const SEQ_SUFFIX_RE = /\s*\(seq (\d+)\)$/u

function carriedRequirements(ast: SummaryAst): Requirement[] {
  return (['User Preferences', 'Revocations'] as const).flatMap(section => ast.sections[section].map(item => {
    const sourceSeq = Number(SEQ_SUFFIX_RE.exec(item.text)?.[1] ?? -1)
    const text = item.text.replace(SEQ_SUFFIX_RE, '')
    const kind = section === 'Revocations' ? 'revocation' : PREFERENCE_WORD_RE.test(text) ? 'preference' : 'constraint'
    return { id: item.id, kind, text, sourceSeq, status: 'active', evidence: item.sourceSeqs }
  }))
}

const ruleText = (rule: Requirement): string => `${rule.text}${seqLabel(rule.sourceSeq)}`

/**
 * User Preferences as a folded requirement state rather than a regex scrape.
 *
 * The old `\b(…|必须|不要|…)\b` pattern never matched Han text (there is no
 * word boundary between two Han characters), so Chinese constraints only
 * survived as ordinary history and were evicted after a few rounds. Carried
 * items are folded together with the fresh ones, so an identical constraint
 * repeated every round collapses to its newest seq and a later revocation
 * (`现在可以改测试了`) closes a constraint recorded by an earlier checkpoint.
 */
const foldPreferences = (
  previous: SummaryAst,
  messages: readonly BlackholeMessage[],
  seqs: readonly number[],
  noisePatterns: readonly RegExp[],
): { preferences: string[]; revocations: string[] } => {
  const patterns = noisePatterns.length > 0 ? noisePatterns : [DEFAULT_NOISE_XML]
  const fresh = collectRequirementStates(messages.map((message, index) => ({
    seq: seqs[index] ?? -1,
    message: {
      role: message.role,
      source: message.source as { kind?: string; form?: string } | undefined,
      content: (message.content ?? []).map((block) => {
        if (block.type !== 'text') return { type: block.type }
        let text = asText(block.text)
        for (const pattern of patterns) text = text.replace(pattern, '')
        return { type: 'text', text }
      }),
    },
  })))
  const latest = new Map<string, Requirement>()
  for (const rule of foldRequirements([...carriedRequirements(previous), ...fresh])) {
    // A delta can revoke a rule that only exists in a frozen earlier segment.
    if (rule.kind === 'goal' || (rule.kind !== 'revocation' && rule.status !== 'active')) continue
    const key = `${rule.kind}:${rule.text.replace(/\s+/gu, ' ').trim().toLocaleLowerCase()}`
    latest.delete(key)
    latest.set(key, rule)
  }
  const rules = [...latest.values()]
  return {
    preferences: rules.filter(rule => rule.kind !== 'revocation').map(ruleText),
    revocations: rules.filter(rule => rule.kind === 'revocation').map(ruleText),
  }
}

const renderBrief = (blocks: readonly NormalizedBlackholeBlock[]): string => {
  const lines: string[] = []
  const resultSeqByCallId = new Map<string, number>()
  for (const block of blocks) {
    if (block.kind === 'tool-result' && block.toolCallId !== undefined) {
      resultSeqByCallId.set(block.toolCallId, block.seq)
    }
  }
  let role: string | undefined
  const openRole = (next: string): string => {
    if (role === next) return ''
    role = next
    return `[${next}]\n`
  }
  for (const block of blocks) {
    if (block.kind === 'tool-result') continue
    if (block.kind === 'tool-call') {
      const args = parseArguments(block.args)
      const key = firstString(args, ['path', 'file_path', 'filePath', 'file', 'command', 'pattern', 'query'])
      const suffix = key ? ` "${clip(key, 100)}"` : ''
      const resultSeq = block.callId === undefined ? undefined : resultSeqByCallId.get(block.callId)
      lines.push(`${openRole('assistant')}* ${block.name ?? 'unknown'}${suffix} (seq ${block.seq}${resultSeq !== undefined ? ` -> result ${resultSeq}` : ''})`)
      continue
    }
    lines.push(`${openRole(block.kind === 'thinking' ? 'assistant' : block.kind)}${clip(block.text, 600)}${seqLabel(block.seq)}`)
  }
  return lines.join('\n')
}

const section = (title: string, items: readonly string[]): string =>
  items.length === 0 ? '' : `[${title}]\n${items.join('\n')}`

/** Compile a blackhole-style structured summary with a durable recall footer. */
export function compileBlackholeSummary(input: BlackholeSummaryInput): string {
  const normalized = filterBlackholeNoise(normalizeBlackholeMessages(input.messages, input.seqs), input.noisePatterns)
  const freshBrief = input.briefEntries !== undefined ? '' : input.briefTranscript?.trim() || renderBrief(normalized)
  const goalItems = input.activeGoal === undefined
    ? extractGoals(normalized)
    : input.activeGoal === null || !input.activeGoal.trim() ? [] : [clip(input.activeGoal, 1200)]
  const fresh = [
    section('Session Goal', goalItems),
    section('Files And Changes', extractFiles(normalized)),
    section('Commits', extractCommits(normalized)),
    section('Outstanding Context', extractOutstanding(normalized)),
    freshBrief,
  ].filter(Boolean).join('\n\n---\n\n')
  const previous = parseSummaryAst(input.previousSummary ?? '')
  const parsedFresh = parseSummaryAst(fresh)
  const userSeqs = normalized.flatMap((block) => block.kind === 'user' ? [block.seq] : [])
  const { preferences, revocations } = foldPreferences(
    previous,
    input.messages,
    input.seqs ?? [],
    input.noisePatterns ?? [],
  )
  const freshAst = input.briefEntries === undefined
    ? parsedFresh
    : {
      ...parsedFresh,
      history: [...parsedFresh.history, ...summaryHistoryFromEntries(input.briefEntries, [], userSeqs)],
    }
  // `briefEntries` carries the whole fresh region as history, so the prose is
  // legitimately empty in that mode: the emptiness check has to look at the AST,
  // not at the prose, or every instant compile returns nothing.
  const emptyFresh = freshAst.history.length === 0
    && SUMMARY_SECTION_TITLES.every((title) => freshAst.sections[title].length === 0)
  if (!input.previousSummary && emptyFresh && !preferences.length && !revocations.length) return ''
  let previousForMerge = previous
  if (input.activeGoal !== undefined) {
    const priorGoal = previous.sections['Session Goal'].at(-1)
    const currentGoal = input.activeGoal?.replace(/\s+/gu, ' ').trim().toLocaleLowerCase() || undefined
    const priorText = priorGoal?.text.replace(SEQ_SUFFIX_RE, '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase()
    const retired = priorGoal !== undefined && priorText !== currentGoal
      ? summaryHistoryFromEntries([{
        seq: priorGoal.sourceSeqs.at(-1) ?? -1,
        text: `[previous goal] ${clip(priorGoal.text.replace(SEQ_SUFFIX_RE, ''), 180)}`,
        kind: 'text',
      }]).map((item) => ({ ...item, mandatory: true }))
      : []
    previousForMerge = {
      ...previous,
      sections: { ...previous.sections, 'Session Goal': [] },
      history: [...previous.history, ...retired],
    }
  }
  // The folded preference list already contains the carried items (minus the
  // revoked ones), so the previous section must not be merged back in.
  const combined = mergeSummaryAst(previousForMerge, freshAst)
  const merged = withSectionItems(withSectionItems(combined, 'User Preferences', preferences), 'Revocations', revocations)
  const limit = input.maxTokens ?? 8192
  const bounded = input.activeGoal === undefined
    ? merged
    : boundSummaryHistory(merged, Math.min(1024, Math.max(64, Math.floor(limit * 0.15))))
  return renderSummaryAst(bounded, limit, BLACKHOLE_RECALL_NOTE)
}

/** Remove only the enclosing frame. A quoted tag inside the summary is data. */
function checkpointBody(message: BlackholeMessage): string {
  const text = flattenText(message.content).replaceAll('\r', '').trim()
  const frame = /^(?:This is an automatically generated checkpoint [^\n]*\n+)?<compacted-summary>([\s\S]*)<\/compacted-summary>$/u.exec(text)
  return stripFooter(frame?.[1].trim() ?? text)
}

/** Project the rule vocabulary only when the user switched local formats. */
function localBody(text: string, target: 'blackhole' | 'index' | 'ledger'): string {
  if (target !== 'blackhole') {
    if (!/^(?:\[(?:Session Goal|Files And Changes|Commits|Outstanding Context|User Preferences|Revocations)\]|Omitted source:|\* result \d+)/u.test(text)) return text
    const ast = parseSummaryAst(text)
    const goals = ast.sections['Session Goal'].map(item => `U [goal] ${item.text}`)
    const rules = carriedRequirements(ast).map(renderCheckpointRequirement)
    const spans = compactOmissionRanges(ast.history.flatMap(item => item.sourceSeqs), ast.omitted)
    const routes = spans.map(([a, b]) => `#omitted: seqs ${a}-${b}; recall #${a}-${b} (tool results; page, limit)`)
    return [...goals, ...rules, ...routes].join('\n')
  }
  if (!/^## (?:用户要求|结果索引|关键事实|写入时间线|结论与数字)（/u.test(text)) return text
  const { requirements } = parseCheckpointState(text)
  const facts = text.split('\n').filter(line => !/^U /u.test(line)).join('\n')
  return [
    section('Session Goal', requirements.filter(rule => rule.kind === 'goal').map(ruleText)),
    section('User Preferences', requirements.filter(rule => rule.kind === 'constraint' || rule.kind === 'preference').map(ruleText)),
    section('Revocations', requirements.filter(rule => rule.kind === 'revocation').map(ruleText)),
    facts,
  ].filter(Boolean).join('\n\n---\n\n')
}

/** Surface order is authoritative: a checkpoint's own event can postdate a later delta. */
export function previousCheckpointSummary(
  messages: readonly BlackholeMessage[], target: 'blackhole' | 'index' | 'ledger' = 'blackhole',
): string | undefined {
  const bodies = messages.filter(message => isCheckpointSource(message.source))
    .map(checkpointBody).filter(Boolean).map(body => localBody(body, target)).filter(Boolean)
  return bodies.length ? [...new Set(bodies)].join('\n\n---\n\n') : undefined
}
