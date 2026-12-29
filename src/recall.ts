/**
 * DSH recall/search seam adapted from pi-blackhole's unified recall tool.
 *
 * The core is runtime-independent: it indexes the durable DSH session event
 * log through `deriveEventMessage()`. The host-facing registration adapter
 * lives in recall-tool.ts so search and author definitions stay runtime-free.
 */

import type { BlackholeBlock, BlackholeMessage } from './blackhole-summary.ts'
import { deriveSessionMessage, readSessionEvents } from './session-access.ts'
import type { SessionEventSource } from './session-access.ts'
import {
  extractRecallFileOperations,
  findRecallFileMatches,
  isRecallFileMutationTool,
  parseRecallDrillDown,
  recallFileSearchText,
  renderRecallFileDrillDown,
} from './recall-files.ts'
import type { RecallFileMatch, RecallFileOperation } from './recall-files.ts'
import {
  capRecallOutput,
  clipRecallUtf8,
  MAX_RECALL_OUTPUT_BYTES,
  recallUtf8ByteLength,
} from './recall-output.ts'
import { recallQueryTerms, recallRegexFromQuery } from './recall-regex.ts'
import { recallTranscriptSnippets } from './recall-snippets.ts'
import { forgeRecallArguments, isForgeFileTool } from './forge-arguments.ts'
import { readForgeReceipt, forgeReceiptLine } from './forge-evidence.ts'
import { foldMemoryLedger, isMemoryId, OM_DROPS, OM_OBSERVATIONS, OM_REFLECTIONS } from './om/ledger.ts'
import { recallMemory, relatedMemory, scopeMemoryLedger } from './om/recall.ts'
import type { MemoryLedger } from './om/types.ts'

export type { RecallDrillDown, RecallFileMatch, RecallFileOperation } from './recall-files.ts'

export type RecallScope = 'lineage' | 'all'
export type RecallMode = 'hybrid' | 'file' | 'touched'

export interface RecallEvent {
  readonly seq: number
  readonly type?: string
  readonly ignorable?: boolean
  readonly data?: unknown
}

export interface RecallSession {
  readonly events: readonly RecallEvent[]
  readonly deriveEventMessage: (event: unknown) => BlackholeMessage | null
  readonly sessionId?: string
  readonly lineageId?: string
  /** Optional host-provided active-lineage projection. */
  readonly lineageSeqs?: readonly number[]
}

export interface RecallQuery {
  readonly query?: string
  readonly expand?: readonly number[]
  readonly page?: number
  /** Zero-based result offset, useful when a host wants cursor paging. */
  readonly offset?: number
  /** Maximum result count after `offset`; defaults to the standard page size. */
  readonly limit?: number
  readonly scope?: RecallScope
  readonly mode?: RecallMode
}

export interface RecallEntry {
  readonly seq: number
  readonly id: string
  readonly message: BlackholeMessage
  /** Compact transcript rendering used in ordinary ranked result pages. */
  readonly text: string
  /** Explicit #N rendering: full prose/results, with file bodies still redacted. */
  readonly expandedText: string
  readonly files: readonly string[]
  /** Original content-bearing Write/Edit arguments for file search/drill-down. */
  readonly fileOperations: readonly RecallFileOperation[]
  /** Search corpus: rendered transcript plus bounded file-operation content. */
  readonly searchText: string
  readonly toolCallIds: readonly string[]
  readonly fileMatches?: readonly RecallFileMatch[]
}

export interface RecallResult {
  readonly text: string
  readonly entries: readonly RecallEntry[]
  readonly total: number
  readonly page: number
  readonly totalPages: number
}

/** Legacy bare-ID predicate; OM query resolution lives in the memory ledger. */
export const isOmMemoryId = (query: string | undefined): boolean => isMemoryId((query ?? '').trim())

/** @deprecated Retained for callers that imported the former placeholder. */
export const OM_RECALL_TODO =
  'OM 回读已支持 observation/reflection ID。请使用 om:list、om:status 或 om:<12 位 ID>。'

export interface RecallToolDefinition {
  readonly name: 'recall'
  readonly description: string
  /** dsh-tools author-DSL property map (inline `required` flags, whitelisted keys only). */
  readonly parameters: Record<string, unknown>
  readonly output: {
    /** dsh-tools author-DSL value schema. */
    readonly schema: Record<string, unknown>
    readonly render: (args: unknown, value: unknown) => readonly { type: 'text'; text: string }[]
  }
  readonly execute: (args: unknown, exec: unknown) => Promise<{ text: string }>
}

export interface RecallToolContext {
  readonly session?: RecallSession
}

const PAGE_SIZE = 5
const DEFAULT_RECENT = 25
const USER_TEXT_PREVIEW_CHARS = 300
const TOOL_RESULT_PREVIEW_CHARS = 200
const TOOL_ARGS_PREVIEW_CHARS = 300
/**
 * The same arguments are allowed to be longer in a `#N` drill-down: the preview
 * budget exists to keep listings scannable, while the drill-down already caps
 * the whole message. At 300 a `#N` readback of a 2,000-character build script
 * silently dropped the part that said what was built — 222 of 1,004 rows in the
 * session sweep.
 */
const TOOL_ARGS_EXPANDED_CHARS = 2000
const SEARCH_BLOCK_CHARS = 10_240
/** Keep pathological `limit`/`expand` requests from building huge strings. */
const MAX_RESULT_ENTRIES = 100
const MAX_EXPANSION_ENTRIES = 50
const MAX_FILE_MATCH_NOTES = 100
const PATH_KEYS = ['path', 'file_path', 'filePath', 'file', 'filename', 'target'] as const
const FILE_CONTENT_KEYS = [
  'content', 'contents', 'edits', 'oldText', 'old_text', 'newText', 'new_text',
  'patch', 'diff', 'body', 'source',
] as const

interface RecallIndexCache {
  readonly identity: string
  readonly entriesBySeq: Map<number, RecallEntry>
  readonly eventBySeq: Map<number, RecallEvent>
  entries: RecallEntry[]
  latestSeq: number
}

const recallIndexCache = new WeakMap<object, RecallIndexCache>()
/** Separate from searchText so transcript excerpts cannot reveal file bodies. */
const transcriptCorpora = new WeakMap<RecallEntry, string>()
const sessionRecallCaches = new Map<string, RecallIndexCache>()
interface RankingIndex {
  readonly tokensBySeq: Map<number, string[]>
  readonly documentFrequency: Map<string, number>
  readonly tokenCountBySeq: Map<number, number>
  totalTokens: number
}
const rankingIndexes = new WeakMap<readonly RecallEntry[], Map<RecallMode, RankingIndex>>()
const rankingShapeCache = new Map<string, RankingIndex>()
const entryIds = new WeakMap<object, number>()
let nextEntryId = 1

const rankingShape = (entries: readonly RecallEntry[], mode: RecallMode): string => {
  const ids = entries.map((entry) => {
    let id = entryIds.get(entry)
    if (id === undefined) {
      id = nextEntryId++
      entryIds.set(entry, id)
    }
    return id
  })
  return `${mode}:${ids.join(',')}`
}

const cacheIdentity = (session: RecallSession): string => {
  const lineage = session.lineageId ?? (session.lineageSeqs === undefined
    ? '*'
    : [...session.lineageSeqs].sort((a, b) => a - b).join(','))
  return `${session.sessionId ?? 'object'}|${lineage}`
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined

const asText = (value: unknown): string => typeof value === 'string' ? value : ''

const sliceChars = (text: string, maxChars: number): string => {
  if (text.length <= maxChars) return text
  let end = Math.max(0, maxChars)
  const trailingCodeUnit = text.charCodeAt(end - 1)
  if (trailingCodeUnit >= 0xd800 && trailingCodeUnit <= 0xdbff) end -= 1
  return text.slice(0, end)
}

const clipChars = (text: string, maxChars: number): string =>
  text.length <= maxChars ? text : `${sliceChars(text, maxChars)}…`

const flattenBlocks = (
  blocks: readonly BlackholeBlock[] | undefined,
  maxChars = Number.POSITIVE_INFINITY,
): string => {
  const parts: string[] = []
  let remaining = maxChars
  for (const block of blocks ?? []) {
    if (remaining <= 0) break
    const separatorChars = parts.length === 0 ? 0 : 1
    const available = Math.max(0, remaining - separatorChars)
    let text = ''
    if (block.type === 'text' || block.type === 'reasoning') text = asText(block.text)
    else if (block.type === 'tool-result') text = flattenBlocks(block.content, available)
    else if (block.type === 'image') text = '[image]'
    else if (block.type === 'document') text = '[document]'
    if (!text) continue
    const visible = sliceChars(text, available)
    if (!visible) break
    parts.push(visible)
    remaining -= separatorChars + visible.length
    if (visible.length < text.length) break
  }
  return parts.join('\n')
}

const parseArgs = (value: unknown): Record<string, unknown> | undefined => {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value !== 'string') return undefined
  try {
    return asRecord(JSON.parse(value))
  } catch {
    return undefined
  }
}

const filePathFromBlock = (block: BlackholeBlock): string | undefined => {
  if (block.type !== 'tool-call') return undefined
  const args = parseArgs(block.arguments)
  if (args === undefined) return undefined
  for (const key of PATH_KEYS) {
    if (typeof args[key] === 'string' && args[key].trim()) return (args[key] as string).replaceAll('\\', '/')
  }
  return undefined
}

const searchArguments = (
  args: Record<string, unknown> | undefined,
  rendered: string,
  toolName: string,
): string => {
  if (args !== undefined && isForgeFileTool(toolName)) return forgeRecallArguments(toolName, args)
  const mutationTool = isRecallFileMutationTool(toolName)
  if (args === undefined) {
    // A malformed JSON argument can still contain a complete file body. Do
    // not put raw Write/Edit arguments into the transcript/search corpus when
    // they cannot be parsed and therefore cannot be indexed as a file op.
    return mutationTool
      ? '[file arguments omitted; invalid tool-call JSON]'
      : rendered
  }
  const projected = { ...args }
  let redacted = false
  if (mutationTool) {
    // Always redact provider-specific payloads, including when a standard body
    // key is also present. Only string paths are safe transcript metadata.
    const visibleKeys = new Set<string>(PATH_KEYS)
    for (const [key, value] of Object.entries(projected)) {
      if (visibleKeys.has(key) && typeof value === 'string') continue
      if (FILE_CONTENT_KEYS.includes(key as typeof FILE_CONTENT_KEYS[number]) ||
          typeof value === 'string' || Array.isArray(value) || typeof value === 'object') {
        projected[key] = '[file content indexed separately]'
        redacted = true
      }
    }
  }
  return redacted ? JSON.stringify(projected) : rendered
}

const displayArguments = (
  args: Record<string, unknown> | undefined,
  rendered: string,
  path: string | undefined,
  seq: number,
  toolName: string,
  limit: number = TOOL_ARGS_PREVIEW_CHARS,
): string => {
  const indexed = searchArguments(args, rendered, toolName)
  const redaction = '[file content indexed separately]'
  const visible = path === undefined
    ? indexed.replaceAll(redaction, '[file content omitted; no file path]')
    : indexed.replaceAll(redaction, `[file content omitted; use #${seq}:${path}]`)
  return clipChars(visible, limit)
}

/** Build the lossless prose/result rendering only when #N/expand asks for it. */
const renderExpandedMessage = (message: BlackholeMessage, seq: number): string => {
  const role = message.role === 'assistant' ? 'assistant' : 'user'
  const lines: string[] = []
  const blocks = message.content ?? []
  // Reserve the tool-call lines before filling prose. Blocks are rendered in
  // order against one byte budget, so a long thinking block used to consume the
  // whole allowance and the `* bash <command>` line after it never appeared:
  // 225 of 1456 addresses in the session sweep resolved to a readback that no
  // longer said what was run. The call lines are the operational half, so they
  // get their bytes first and the prose takes what is left.
  const callLines = new Map<number, string>()
  let reserved = 0
  blocks.forEach((block, index) => {
    if (block.type !== 'tool-call') return
    const name = typeof block.name === 'string' ? block.name : 'unknown'
    const args = parseArgs(block.arguments)
    const path = filePathFromBlock(block)
    const argumentText = args === undefined ? asText(block.arguments) : JSON.stringify(args)
    const visibleArguments = displayArguments(args, argumentText, path, seq, name, TOOL_ARGS_EXPANDED_CHARS)
    const line = `* ${name}${visibleArguments ? ` ${visibleArguments}` : ''}`
    callLines.set(index, line)
    reserved += recallUtf8ByteLength(line) + 1
  })
  let proseBudget = Math.max(0, MAX_RECALL_OUTPUT_BYTES - Math.min(reserved, MAX_RECALL_OUTPUT_BYTES / 2))
  let remainingBytes = MAX_RECALL_OUTPUT_BYTES
  const pushLine = (line: string, limit = remainingBytes): boolean => {
    const separatorBytes = lines.length === 0 ? 0 : recallUtf8ByteLength('\n')
    const available = Math.max(0, Math.min(remainingBytes, limit) - separatorBytes)
    const visible = clipRecallUtf8(line, available)
    if (!visible) return false
    lines.push(visible)
    remainingBytes -= separatorBytes + recallUtf8ByteLength(visible)
    return visible.length === line.length
  }
  pushLine(`[${role}]`)
  for (const [index, block] of blocks.entries()) {
    if (remainingBytes <= 0) break
    if (block.type === 'text' || block.type === 'reasoning') {
      const text = asText(block.text).trim()
      if (!text) continue
      const before = remainingBytes
      const complete = pushLine(text, proseBudget)
      proseBudget = Math.max(0, proseBudget - (before - remainingBytes))
      if (!complete && proseBudget <= 0) continue
      continue
    }
    if (block.type === 'tool-call') {
      const line = callLines.get(index)
      if (line !== undefined) pushLine(line)
      continue
    }
    if (block.type === 'tool-result') {
      const resultText = flattenBlocks(block.content, remainingBytes) || '(empty)'
      if (!pushLine(`[tool-result${block.isError ? ' error' : ''}] ${resultText}`)) break
      continue
    }
    if ((block.type === 'image' || block.type === 'document') && !pushLine(`[${block.type}]`)) break
  }
  pushLine(`(seq ${seq})`)
  return lines.join('\n')
}

const renderMessage = (message: BlackholeMessage, seq: number): {
  text: string
  getExpandedText: () => string
  files: string[]
  fileOperations: RecallFileOperation[]
  searchText: string
  transcriptText: string
  toolCallIds: string[]
} => {
  const role = message.role === 'assistant' ? 'assistant' : 'user'
  const lines: string[] = [`[${role}]`]
  const searchLines: string[] = [`[${role}]`]
  const files: string[] = []
  const toolCallIds: string[] = []
  for (const block of message.content ?? []) {
    if (block.type === 'text' || block.type === 'reasoning') {
      const text = asText(block.text).trim()
      if (text) {
        lines.push(clipChars(text, USER_TEXT_PREVIEW_CHARS))
        searchLines.push(clipChars(text, SEARCH_BLOCK_CHARS))
      }
      continue
    }
    if (block.type === 'tool-call') {
      const name = typeof block.name === 'string' ? block.name : 'unknown'
      const args = parseArgs(block.arguments)
      const path = filePathFromBlock(block)
      if (path !== undefined) files.push(path)
      if (typeof block.id === 'string') toolCallIds.push(block.id)
      const argumentText = args === undefined ? asText(block.arguments) : JSON.stringify(args)
      const indexedArguments = searchArguments(args, argumentText, name)
      const visibleArguments = displayArguments(args, argumentText, path, seq, name)
      lines.push(`* ${name}${visibleArguments ? ` ${visibleArguments}` : ''}`)
      searchLines.push(`* ${name}${indexedArguments ? ` ${clipChars(indexedArguments, SEARCH_BLOCK_CHARS)}` : ''}`)
      continue
    }
    if (block.type === 'tool-result') {
      const toolCallId = typeof block.toolCallId === 'string' ? block.toolCallId : ''
      if (toolCallId) toolCallIds.push(toolCallId)
      const resultText = flattenBlocks(block.content, SEARCH_BLOCK_CHARS) || '(empty)'
      const resultPrefix = `[tool-result${block.isError ? ' error' : ''}] `
      lines.push(`${resultPrefix}${clipChars(resultText, TOOL_RESULT_PREVIEW_CHARS)}`)
      searchLines.push(`${resultPrefix}${clipChars(resultText, SEARCH_BLOCK_CHARS)}`)
      continue
    }
    if (block.type === 'image' || block.type === 'document') {
      lines.push(`[${block.type}]`)
      searchLines.push(`[${block.type}]`)
    }
  }
  lines.push(`(seq ${seq})`)
  searchLines.push(`(seq ${seq})`)
  const text = lines.join('\n')
  const fileOperations = extractRecallFileOperations(message)
  const transcriptText = searchLines.join('\n')
  return {
    text,
    getExpandedText: () => renderExpandedMessage(message, seq),
    files: [...new Set([...files, ...fileOperations.map((operation) => operation.path)])],
    fileOperations,
    searchText: `${transcriptText}\n${recallFileSearchText(fileOperations)}`.trim(),
    transcriptText,
    toolCallIds: [...new Set(toolCallIds)],
  }
}

function buildRecallEntry(session: RecallSession, event: RecallEvent, message = session.deriveEventMessage(event)): RecallEntry | undefined {
  if (!Number.isSafeInteger(event.seq)) return undefined
  if (message === null) return undefined
  const receipt = readForgeReceipt(event as unknown as import('./session-access.ts').SessionEventLike)
  if (receipt) message = { ...message, content: [{ type: 'text', text: forgeReceiptLine(receipt) }, ...message.content ?? []] }
  const rendered = renderMessage(message, event.seq)
  let expandedText: string | undefined
  const entry: RecallEntry = {
    seq: event.seq,
    id: typeof message.id === 'string' ? message.id : `seq-${event.seq}`,
    message,
    text: rendered.text,
    get expandedText() {
      expandedText ??= rendered.getExpandedText()
      return expandedText
    },
    files: rendered.files,
    fileOperations: rendered.fileOperations,
    searchText: rendered.searchText,
    toolCallIds: rendered.toolCallIds,
  }
  Object.defineProperty(entry, 'expandedText', { enumerable: false })
  transcriptCorpora.set(entry, rendered.transcriptText)
  return entry
}

/** Build the durable searchable index from a DSH session. */
export function indexRecallSession(session: RecallSession): RecallEntry[] {
  const identity = cacheIdentity(session)
  const objectKey = session as unknown as object
  const previous = session.sessionId === undefined
    ? recallIndexCache.get(objectKey)
    : sessionRecallCaches.get(identity)
  const events = session.events.filter((event) => Number.isSafeInteger(event.seq))
  const latestSeq = events.reduce((latest, event) => Math.max(latest, event.seq), -1)
  const currentBySeq = new Map(events.map((event) => [event.seq, event]))
  const canAppend = previous !== undefined
    && previous.identity === identity
    && events.length >= previous.eventBySeq.size
    && [...previous.eventBySeq.entries()].every(([seq, event]) => currentBySeq.get(seq) === event)

  const buildEntry = (event: RecallEvent): RecallEntry | undefined => buildRecallEntry(session, event)

  if (canAppend && previous !== undefined) {
    // Preserve the ranking cache and entry identity when the durable log did not change.
    if (events.length === previous.eventBySeq.size) return previous.entries
    const oldEntries = previous.entries
    const oldRanking = rankingIndexes.get(oldEntries)
    const appended: RecallEntry[] = []
    for (const event of events) {
      if (previous.eventBySeq.has(event.seq)) continue
      const entry = buildEntry(event)
      if (entry !== undefined) {
        previous.entriesBySeq.set(event.seq, entry)
        appended.push(entry)
      }
      previous.eventBySeq.set(event.seq, event)
    }
    previous.entries = [...previous.entriesBySeq.values()].sort((a, b) => a.seq - b.seq)
    previous.latestSeq = latestSeq
    if (oldRanking !== undefined) {
      const next = new Map<RecallMode, RankingIndex>()
      for (const [mode, index] of oldRanking) {
        const copy: RankingIndex = {
          tokensBySeq: new Map(index.tokensBySeq),
          documentFrequency: new Map(index.documentFrequency),
          tokenCountBySeq: new Map(index.tokenCountBySeq),
          totalTokens: index.totalTokens,
        }
        for (const entry of appended) addRankingEntry(copy, entry, mode)
        next.set(mode, copy)
        rankingShapeCache.set(rankingShape(previous.entries, mode), copy)
      }
      rankingIndexes.set(previous.entries, next)
    }
    return previous.entries
  }

  const entriesBySeq = new Map<number, RecallEntry>()
  const eventBySeq = new Map<number, RecallEvent>()
  for (const event of events) {
    const entry = buildEntry(event)
    if (entry !== undefined) entriesBySeq.set(event.seq, entry)
    eventBySeq.set(event.seq, event)
  }
  const cache: RecallIndexCache = {
    identity,
    entriesBySeq,
    eventBySeq,
    entries: [...entriesBySeq.values()].sort((a, b) => a.seq - b.seq),
    latestSeq,
  }
  recallIndexCache.set(objectKey, cache)
  if (session.sessionId !== undefined) {
    sessionRecallCaches.set(identity, cache)
    if (sessionRecallCaches.size > 64) sessionRecallCaches.delete(sessionRecallCaches.keys().next().value!)
  }
  return cache.entries
}

const normalizeQuery = (query: string | undefined): string => (query ?? '').trim()

const parseEntryReference = (query: string): number | undefined => {
  const match = query.match(/^#(\d+)$/u)
  if (match === null) return undefined
  const seq = Number(match[1])
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined
}

const termsOf = (query: string): string[] => recallQueryTerms(query).map((term) => term.toLocaleLowerCase())

const corpusForMode = (entry: RecallEntry, mode: RecallMode): string => mode === 'file'
  ? recallFileSearchText(entry.fileOperations)
  : entry.searchText

function addRankingEntry(index: RankingIndex, entry: RecallEntry, mode: RecallMode): void {
  const tokens = termsOf(corpusForMode(entry, mode))
  index.tokensBySeq.set(entry.seq, tokens)
  index.tokenCountBySeq.set(entry.seq, tokens.length)
  index.totalTokens += tokens.length
  for (const term of new Set(tokens)) {
    index.documentFrequency.set(term, (index.documentFrequency.get(term) ?? 0) + 1)
  }
}

function rankingIndex(entries: readonly RecallEntry[], mode: RecallMode): RankingIndex {
  const previous = rankingIndexes.get(entries)?.get(mode) ?? rankingShapeCache.get(rankingShape(entries, mode))
  if (previous !== undefined) return previous
  const index: RankingIndex = {
    tokensBySeq: new Map(),
    documentFrequency: new Map(),
    tokenCountBySeq: new Map(),
    totalTokens: 0,
  }
  for (const entry of entries) addRankingEntry(index, entry, mode)
  const modes = rankingIndexes.get(entries) ?? new Map<RecallMode, RankingIndex>()
  modes.set(mode, index)
  rankingIndexes.set(entries, modes)
  rankingShapeCache.set(rankingShape(entries, mode), index)
  if (rankingShapeCache.size > 128) rankingShapeCache.delete(rankingShapeCache.keys().next().value!)
  return index
}

/** Small BM25-like ranker with deterministic tie-breaking by durable seq. */
export function rankRecallEntries(
  entries: readonly RecallEntry[],
  query: string,
  mode: RecallMode = 'hybrid',
): RecallEntry[] {
  const normalized = normalizeQuery(query)
  if (!normalized) return [...entries]
  const regex = recallRegexFromQuery(normalized)
  const corpusOf = (entry: RecallEntry): string => corpusForMode(entry, mode)
  if (regex !== undefined) return entries.filter((entry) => {
    // `/.../g` and `/.../y` carry mutable lastIndex between test() calls.
    // Reset it so search results do not depend on entry ordering or prior use.
    regex.lastIndex = 0
    return regex.test(corpusOf(entry))
  })

  const terms = [...new Set(termsOf(normalized))]
  if (terms.length === 0) return []
  const index = rankingIndex(entries, mode)
  const averageLength = entries.length === 0 ? 1 : index.totalTokens / entries.length
  const scored = entries.map((entry, entryIndex) => {
    const corpus = corpusOf(entry)
    const tokens = index.tokensBySeq.get(entry.seq) ?? []
    const counts = new Map<string, number>()
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
    const score = terms.reduce((total, term) => {
      const frequency = counts.get(term) ?? 0
      if (frequency === 0) return total
      const df = index.documentFrequency.get(term) ?? 0
      const idf = Math.log(1 + (entries.length - df + 0.5) / (df + 0.5))
      const lengthNorm = 1 + 0.75 * ((index.tokenCountBySeq.get(entry.seq) ?? tokens.length) / Math.max(1, averageLength) - 1)
      return total + idf * ((frequency * 2.2) / (frequency + 1.2 * lengthNorm))
    }, 0) + (corpus.toLocaleLowerCase().includes(normalized.toLocaleLowerCase()) ? 1 : 0)
    return { entry, score, index: entryIndex }
  })
  return scored.filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).map((item) => item.entry)
}

interface TouchedFile {
  readonly path: string
  readonly refs: readonly { seq: number; tools: readonly string[] }[]
}

const touchedFilesOf = (entries: readonly RecallEntry[]): TouchedFile[] => {
  const files = new Map<string, { seq: number; tools: Set<string> }[]>()
  for (const entry of entries) for (const operation of entry.fileOperations) {
    const refs = files.get(operation.path) ?? []
    const existing = refs.find((ref) => ref.seq === entry.seq)
    if (existing === undefined) refs.push({ seq: entry.seq, tools: new Set([operation.tool]) })
    else existing.tools.add(operation.tool)
    files.set(operation.path, refs)
  }
  return [...files.entries()].map(([path, refs]) => ({
    path,
    refs: refs.map((ref) => ({ seq: ref.seq, tools: [...ref.tools] })),
  }))
}

const formatTouched = (
  entries: readonly RecallEntry[],
  params: Pick<RecallQuery, 'page' | 'offset' | 'limit'>,
): { text: string; total: number; page: number; totalPages: number; entrySeqs: readonly number[] } => {
  const files = touchedFilesOf(entries)
  if (files.length === 0) return { text: 'No touched files found.', total: 0, page: 1, totalPages: 1, entrySeqs: [] }
  const requestedLimit = params.limit
  const pageSize = typeof requestedLimit === 'number' && Number.isSafeInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(MAX_RESULT_ENTRIES, requestedLimit)
    : PAGE_SIZE
  const explicitOffset = typeof params.offset === 'number' && Number.isSafeInteger(params.offset) && params.offset >= 0
    ? params.offset
    : undefined
  const requestedPage = params.page
  const page = explicitOffset === undefined
    ? (typeof requestedPage === 'number' && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1)
    : Math.floor(explicitOffset / pageSize) + 1
  const offset = explicitOffset ?? ((page - 1) * pageSize)
  const totalPages = Math.max(1, Math.ceil(files.length / pageSize))
  const visible = files.slice(offset, offset + pageSize)
  const lines = visible.map((file) => {
    const refs = file.refs.map((ref) => `#${ref.seq} (${ref.tools.join(', ')})`).join(', ')
    return `- ${file.path} — ${refs}`
  })
  const nextPage = offset + pageSize < files.length
    ? `\n--- Use page:${page + 1} limit:${pageSize} or offset:${offset + pageSize} limit:${pageSize} for more files ---`
    : ''
  const entrySeqs = [...new Set(visible.flatMap((file) => file.refs.map((ref) => ref.seq)))]
  return {
    text: `Page ${page}/${totalPages} (${files.length} total files)\n\n${lines.join('\n') || 'No touched files on this page.'}${nextPage}`,
    total: files.length,
    page,
    totalPages,
    entrySeqs,
  }
}

function resultPage(params: RecallQuery) {
  const explicitOffset = Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset!)) : undefined
  const pageSize = Number.isFinite(params.limit)
    ? Math.min(MAX_RESULT_ENTRIES, Math.max(1, Math.floor(params.limit!)))
    : PAGE_SIZE
  const requestedPage = params.page
  const page = explicitOffset === undefined
    ? (typeof requestedPage === 'number' && Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1)
    : Math.floor(explicitOffset / pageSize) + 1
  return { page, pageSize, offset: explicitOffset ?? (page - 1) * pageSize }
}

/** Scan the ordered durable log, not the current surface or the numeric span. */
function recallToolRange(session: RecallSession, params: RecallQuery, start: number, end: number): RecallResult {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
    return { text: 'Invalid recall range. Use #A-B with safe integers 0 <= A <= B.', entries: [], total: 0, page: 1, totalPages: 1 }
  }
  const { page, offset, pageSize } = resultPage(params)
  const allowed = params.scope === 'all' || session.lineageSeqs === undefined ? undefined : new Set(session.lineageSeqs)
  const entries: RecallEntry[] = []
  // Snapshots are ordered by seq but can have gaps in structural sessions.
  let low = 0, high = session.events.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (session.events[mid].seq < start) low = mid + 1
    else high = mid
  }
  let total = 0
  for (let index = low; index < session.events.length; index++) {
    const event = session.events[index]
    if (event.seq > end) break
    if (!Number.isSafeInteger(event.seq) || (allowed && !allowed.has(event.seq))) continue
    // Only embedded result blocks require a projection to identify the row.
    let message: BlackholeMessage | null | undefined
    if (event.type !== 'tool/result') {
      if (event.type !== undefined && event.type !== 'message' && event.type !== 'user/message') continue
      message = session.deriveEventMessage(event)
      if (message?.role !== 'tool' && !message?.content?.some(block => block.type === 'tool-result')) continue
    }
    total++
    if (total <= offset || entries.length >= pageSize) continue
    const entry = buildRecallEntry(session, event, message)
    if (entry !== undefined) entries.push(entry)
  }
  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  const lines = entries.map(({ seq, message }) => {
    const blocks = message.role === 'tool' ? message.content : message.content?.filter(block => block.type === 'tool-result')
    const error = asRecord(message)?.isError === true || blocks?.some(block => block.isError)
    const preview = flattenBlocks(blocks, TOOL_RESULT_PREVIEW_CHARS).replace(/\s+/gu, ' ').trim()
    // Reserve every address and the continuation even on a full 100-row UTF-8 page.
    return `#${seq} ${error ? '[error] ' : ''}${clipRecallUtf8(preview, 400) || '(empty)'}`
  })
  const scope = params.scope === 'all' ? ' scope:all' : ''
  const header = `#${start}-${end}: ${total} tool results, page ${page}/${totalPages}. Use #N${scope} for full context.`
  const cursor = offset % pageSize === 0 ? `page:${page + 1}` : `offset:${offset + pageSize}`
  const next = offset + pageSize < total ? `\nNext: ${cursor} limit:${pageSize}${scope}` : ''
  const text = `${header}\n${lines.join('\n') || 'No tool results on this page.'}${next}`
  return { text: capRecallOutput(text), entries, total, page, totalPages }
}

/** Execute one recall query against a DSH session. */
export function recallSession(session: RecallSession, params: RecallQuery = {}): RecallResult {
  const mode = params.mode ?? 'hybrid'
  const query = normalizeQuery(params.query)
  const range = mode === 'touched' ? null : /^#(\d+)-(\d+)$/u.exec(query)
  if (range) return recallToolRange(session, params, Number(range[1]), Number(range[2]))
  const memoryScope: Pick<RecallSession, 'events' | 'lineageSeqs'> = params.scope === 'all' ? { events: session.events } : session
  const sourceEntries = new Map<number, RecallEntry | undefined>()
  const memoryResult = recallMemory(memoryScope, query, params, (seq) => {
    if (!sourceEntries.has(seq)) {
      const event = session.events.find((candidate) => candidate.seq === seq)
      sourceEntries.set(seq, event === undefined ? undefined : buildRecallEntry(session, event))
    }
    const entry = sourceEntries.get(seq)
    return entry === undefined ? undefined : `#${seq}\n${entry.expandedText}`
  })
  if (memoryResult !== undefined) {
    const entries = memoryResult.sourceSeqs.flatMap((seq) => {
      const entry = sourceEntries.get(seq)
      return entry === undefined ? [] : [entry]
    })
    return { text: memoryResult.text, entries, total: memoryResult.total, page: memoryResult.page, totalPages: memoryResult.totalPages }
  }
  let memoryLedger: MemoryLedger | undefined
  const appendRelated = (text: string, seqs: readonly number[]): string => {
    if (!session.events.some((event) => event.ignorable === true &&
      (event.type === OM_OBSERVATIONS || event.type === OM_REFLECTIONS || event.type === OM_DROPS))) return text
    memoryLedger ??= scopeMemoryLedger(foldMemoryLedger(session.events), memoryScope.lineageSeqs)
    const related = relatedMemory(memoryLedger, new Set(seqs))
    if (!related) return text
    const suffix = `\n\n${related}`
    const bodyBudget = MAX_RECALL_OUTPUT_BYTES - recallUtf8ByteLength(suffix)
    if (recallUtf8ByteLength(text) <= bodyBudget) return `${text}${suffix}`
    const note = '\n\n... (recall response truncated at 50KB; narrow the query or drill into a specific file.)'
    return capRecallOutput(`${clipRecallUtf8(text, Math.max(0, bodyBudget - recallUtf8ByteLength(note)))}${note}${suffix}`)
  }
  if (mode !== 'touched') {
    const exactSeq = parseEntryReference(query)
    const directDrillDown = parseRecallDrillDown(query)
    if (directDrillDown === undefined && /^#\d+:/u.test(query)) {
      return {
        text: 'Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.',
        entries: [],
        total: 0,
        page: 1,
        totalPages: 1,
      }
    }
    const directSeq = exactSeq ?? directDrillDown?.seq
    if (directSeq !== undefined) {
      if (params.scope !== 'all' && session.lineageSeqs !== undefined && !session.lineageSeqs.includes(directSeq)) {
        return { text: `Cannot expand indices outside the selected scope: ${directSeq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 }
      }
      const event = session.events.find((candidate) => candidate.seq === directSeq)
      const entry = event === undefined ? undefined : buildRecallEntry(session, event)
      if (entry === undefined) {
        return { text: `No source event found for seq ${directSeq}.`, entries: [], total: 0, page: 1, totalPages: 1 }
      }
      return {
        text: appendRelated(exactSeq !== undefined
          ? capRecallOutput(`#${entry.seq}\n${entry.expandedText}`)
          : renderRecallFileDrillDown(entry.seq, entry.fileOperations, directDrillDown!), [entry.seq]),
        entries: [entry],
        total: 1,
        page: 1,
        totalPages: 1,
      }
    }
  }
  const allEntries = indexRecallSession(session)
  const allowedSeqs = params.scope === 'all' || session.lineageSeqs === undefined
    ? undefined
    : new Set(session.lineageSeqs)
  const scoped = allowedSeqs === undefined ? allEntries : allEntries.filter((entry) => allowedSeqs.has(entry.seq))
  if (mode === 'touched') {
    const touched = formatTouched(scoped, params)
    const entrySeqs = new Set(touched.entrySeqs)
    const entries = scoped.filter((entry) => entrySeqs.has(entry.seq)).slice(0, MAX_RESULT_ENTRIES)
    return {
      text: capRecallOutput(touched.text),
      entries,
      total: touched.total,
      page: touched.page,
      totalPages: touched.totalPages,
    }
  }

  const entryReference = parseEntryReference(query)
  if (entryReference !== undefined) {
    const entry = scoped.find((candidate) => candidate.seq === entryReference)
    if (entry === undefined) {
      return { text: `Cannot expand indices outside the selected scope: ${entryReference}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 }
    }
    return {
      text: appendRelated(capRecallOutput(`#${entry.seq}\n${entry.expandedText}`), [entry.seq]),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1,
    }
  }

  const drillDown = parseRecallDrillDown(query)
  if (drillDown === undefined && /^#\d+:/u.test(query)) {
    return {
      text: 'Invalid recall drill-down syntax. Use #N:path, #N:path:full, #N:path:offset, or #N:path:offset:limit.',
      entries: [],
      total: 0,
      page: 1,
      totalPages: 1,
    }
  }
  if (drillDown !== undefined) {
    const entry = scoped.find((candidate) => candidate.seq === drillDown.seq)
    if (entry === undefined) {
      return { text: `Cannot expand indices outside the selected scope: ${drillDown.seq}. Use scope:'all' to reach other branches.`, entries: [], total: 0, page: 1, totalPages: 1 }
    }
    return {
      text: appendRelated(renderRecallFileDrillDown(entry.seq, entry.fileOperations, drillDown), [entry.seq]),
      entries: [entry],
      total: 1,
      page: 1,
      totalPages: 1,
    }
  }

  const candidates = mode === 'file' ? scoped.filter((entry) => entry.fileOperations.length > 0) : scoped
  const ranked = query ? rankRecallEntries(candidates, query, mode) : candidates.slice(-DEFAULT_RECENT)
  // Expansion is an explicit request and must not disappear merely because
  // the caller also selected mode:file or supplied a query that did not match.
  const uniqueExpansionTargets = [...new Set(params.expand ?? [])]
  const expansionTargets = uniqueExpansionTargets.slice(0, MAX_EXPANSION_ENTRIES)
  const entriesBySeq = new Map(scoped.map((entry) => [entry.seq, entry]))
  const expanded = expansionTargets.flatMap((seq) => {
    const entry = entriesBySeq.get(seq)
    return entry === undefined ? [] : [entry]
  })
  const merged = [...new Map([...ranked, ...expanded].map((entry) => [entry.seq, entry])).values()]
  const { page, offset, pageSize } = resultPage(params)
  const totalPages = Math.max(1, Math.ceil(merged.length / pageSize))
  const pagedEntries = merged.slice(offset, offset + pageSize)
  // Explicit expansions supplement search pagination: keep them in the
  // returned page even when the ranked result set already fills that page.
  const allPageEntries = [...new Map([...expanded, ...pagedEntries].map((entry) => [entry.seq, entry])).values()]
  const pageEntries = allPageEntries.slice(0, MAX_RESULT_ENTRIES)
  const expandedSeqs = new Set(expanded.map((entry) => entry.seq))
  const expansionNotice = uniqueExpansionTargets.length > MAX_EXPANSION_ENTRIES
    ? `\n--- Only the first ${MAX_EXPANSION_ENTRIES} explicit expansions are shown; narrow expand for the rest. ---`
    : ''
  const resultNotice = allPageEntries.length > MAX_RESULT_ENTRIES
    ? `\n--- ${allPageEntries.length - MAX_RESULT_ENTRIES} page entries omitted by the ${MAX_RESULT_ENTRIES}-entry response bound; use paging or narrower expand. ---`
    : ''
  const header = query
    ? `${merged.length} matches${params.scope === 'all' ? ' (scope: all)' : ''}`
    : `Recent session entries${params.scope === 'all' ? ' (scope: all)' : ''}`
  const nextPage = offset + pageSize < merged.length ? `\n--- Use offset:${offset + pageSize} limit:${pageSize} for more results ---` : ''
  const decorated = pageEntries.map((entry) => {
    if (query && entry.fileOperations.length > 0) {
      // Do not spread the entry here: `expandedText` is a lazy getter and a
      // spread would eagerly materialize every full tool result on every
      // ordinary search page.
      Object.defineProperty(entry, 'fileMatches', {
        configurable: true,
        enumerable: true,
        value: findRecallFileMatches(entry.fileOperations, query),
        writable: false,
      })
    }
    return entry
  })
  const fileNotes = (entry: RecallEntry): string => {
    if (entry.fileMatches === undefined || entry.fileMatches.length === 0) return ''
    const visibleMatches = entry.fileMatches.slice(0, MAX_FILE_MATCH_NOTES)
    const omitted = entry.fileMatches.length - visibleMatches.length
    return `\n[file matches]\n${visibleMatches.map((match) => `- ${match.path} (${match.tool}, ${match.lineCount} matching lines)${match.snippet === undefined ? '' : `\n  ${match.snippet}`}`).join('\n')}${omitted > 0 ? `\n- ... ${omitted} more file matches omitted; narrow the query.` : ''}`
  }
  const transcriptNotes = (entry: RecallEntry): string => {
    if (!query || mode === 'file' || expandedSeqs.has(entry.seq)) return ''
    const transcript = transcriptCorpora.get(entry)
    const snippets = transcript === undefined ? [] : recallTranscriptSnippets(transcript, entry.text, query)
    return snippets.length === 0 ? '' : `\n[transcript matches; partial excerpts, use #${entry.seq} or expand for full context]\n${snippets.join('\n[…]\n')}`
  }
  const text = capRecallOutput(`${header}\n\n${decorated.map((entry) => `#${entry.seq}\n${expandedSeqs.has(entry.seq) ? entry.expandedText : entry.text}${transcriptNotes(entry)}${fileNotes(entry)}`).join('\n\n') || 'No matching session entries.'}${nextPage}${expansionNotice}${resultNotice}`)
  return { text: appendRelated(text, decorated.map((entry) => entry.seq)), entries: decorated, total: merged.length, page, totalPages }
}

/**
 * The recall tool's parameter spec, in the dsh-tools author DSL: a bare
 * property map with inline `required` flags. The DSL is a whitelist — no
 * `minimum`/`maximum`/`maxItems` — so numeric bounds are enforced at runtime
 * by `recallQueryFromUnknown()`'s clamps instead.
 */
const recallParameters: Record<string, unknown> = {
  query: { type: 'string', description: 'Plain keyword search; punctuation does not select regex. Use /pattern/i for regex. Search pages contain partial excerpts: #N or expand restores full context. #A-B lists tool results (page/limit). #N:path drills file content with :full or :offset:limit. OM: use a 12-character memory ID, om:<ID>, om:list, or om:status.' },
  expand: { type: 'array', items: { type: 'integer' }, description: 'Durable seq numbers to expand.' },
  page: { type: 'integer', description: '1-based result page.' },
  offset: { type: 'integer', description: 'Zero-based result offset.' },
  limit: { type: 'integer', description: 'Maximum results after offset.' },
  scope: { type: 'string', enum: ['lineage', 'all'], description: 'Search active lineage or all available session events.' },
  mode: { type: 'string', enum: ['hybrid', 'file', 'touched'], description: 'Search transcript + file content, file content only, or aggregate touched files.' },
}

/**
 * The recall tool's output spec, in the dsh-tools value-DSL: an explicit
 * object node (unlike the parameters' bare property map, the value root must
 * declare its own type), with inline `required` flags inside `properties`.
 */
const recallOutputSpec: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    text: { type: 'string', required: true, description: 'Rendered recall response (UTF-8, size-capped).' },
  },
}

const recallQueryFromUnknown = (value: unknown): RecallQuery => {
  const record = asRecord(value)
  if (record === undefined) return {}
  const positiveInteger = (candidate: unknown): number | undefined =>
    typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate > 0
      ? candidate
      : undefined
  const nonNegativeInteger = (candidate: unknown): number | undefined =>
    typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0
      ? candidate
      : undefined
  const expand = Array.isArray(record.expand)
    ? record.expand.slice(0, MAX_EXPANSION_ENTRIES + 1).filter((candidate): candidate is number =>
      typeof candidate === 'number' && Number.isSafeInteger(candidate) && candidate >= 0)
    : undefined
  const page = positiveInteger(record.page)
  const offset = nonNegativeInteger(record.offset)
  const limit = positiveInteger(record.limit)
  const scope = record.scope === 'lineage' || record.scope === 'all' ? record.scope : undefined
  const mode = record.mode === 'hybrid' || record.mode === 'file' || record.mode === 'touched'
    ? record.mode
    : undefined
  return {
    ...(typeof record.query === 'string' ? { query: record.query } : {}),
    ...(expand === undefined ? {} : { expand }),
    ...(page === undefined ? {} : { page }),
    ...(offset === undefined ? {} : { offset }),
    ...(limit === undefined ? {} : { limit }),
    ...(scope === undefined ? {} : { scope }),
    ...(mode === undefined ? {} : { mode }),
  }
}

/** Build a dsh-tools-compatible definition without hard-coding its package. */
export function createRecallTool(
  getSession: (exec: unknown) => RecallSession | undefined,
): RecallToolDefinition {
  return {
    name: 'recall',
    description: 'Search durable session history and recover compacted context, file operations, and earlier tool results.',
    parameters: recallParameters,
    output: {
      schema: recallOutputSpec,
      render: (_args, value) => {
        const rendered = asRecord(value)?.text
        return [{ type: 'text', text: typeof rendered === 'string' ? rendered : String(value) }]
      },
    },
    async execute(args, exec) {
      const session = getSession(exec)
      if (session === undefined) return { text: 'No session is available for recall.' }
      const result = recallSession(session, recallQueryFromUnknown(args))
      return { text: result.text }
    },
  }
}

/**
 * Adapt a runtime Session (or a test fake) onto the recall tool's structural
 * `RecallSession` seam. The runtime exposes `snapshotEvents()` plus the
 * module-level projection; fakes answer with an `events` array and an
 * instance method — the adapter normalizes both behind one guard.
 */
export function adaptRecallSession(session: unknown): RecallSession | undefined {
  if (typeof session !== 'object' || session === null) return undefined
  const candidate = session as SessionEventSource & { id?: unknown; lineageSeqs?: readonly number[] }
  if (candidate.snapshotEvents === undefined && !Array.isArray(candidate.events)) return undefined
  return {
    events: readSessionEvents(candidate) as readonly RecallEvent[],
    deriveEventMessage: (event) => deriveSessionMessage(candidate, event) as BlackholeMessage | null,
    ...(typeof candidate.id === 'string' ? { sessionId: candidate.id } : {}),
    ...(Array.isArray(candidate.lineageSeqs) ? { lineageSeqs: candidate.lineageSeqs } : {}),
  }
}
