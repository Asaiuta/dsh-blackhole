/** Parse, merge, and budget structured blackhole checkpoints without Markdown concatenation. */

import { estimateEntryTokens } from './instant.ts'
import { BudgetSelectionError, selectBudget } from './budget.ts'
import { evidenceTier, selectResultBudget } from './checkpoint-budget.ts'
import type { BudgetCandidate, BudgetCandidateKind, BudgetPlan } from './budget.ts'

export const SUMMARY_SECTION_TITLES = [
  'Session Goal',
  'Files And Changes',
  'Commits',
  'Outstanding Context',
  'User Preferences',
  'Revocations',
] as const

export type SummarySectionName = typeof SUMMARY_SECTION_TITLES[number]

export interface SummaryItem {
  readonly id: string
  readonly text: string
  readonly sourceSeqs: readonly number[]
  readonly priority: number
  readonly cost: number
  readonly kind?: BudgetCandidateKind
  readonly mandatory?: boolean
  /** Relative value per unit of recency for history rows (user/error > prose > tool row). */
  readonly weight?: number
}

export type SeqRange = readonly [number, number]

export interface SummaryAst {
  readonly version: 1
  readonly sections: Readonly<Record<SummarySectionName, readonly SummaryItem[]>>
  readonly history: readonly SummaryItem[]
  /** Source ranges an earlier checkpoint already reported as omitted. */
  readonly omitted?: readonly SeqRange[]
}

/** History weights: what a reader needs most after a compaction. */
const WEIGHT_USER = 3
const WEIGHT_ERROR = 3
const WEIGHT_PROSE = 2
const WEIGHT_ROW = 1
/** An omission notice is a navigation hint, so it stays a few ranges long. */
const MAX_OMISSION_RANGES = 6
/** Per-line framing: one newline, which the estimator prices at most one token. */
const LINE_COST = 1

const EMPTY_SECTIONS = (): Record<SummarySectionName, SummaryItem[]> => ({
  'Session Goal': [],
  'Files And Changes': [],
  Commits: [],
  'Outstanding Context': [],
  'User Preferences': [],
  Revocations: [],
})

const seqsIn = (text: string): number[] => {
  const seqs = new Set<number>()
  for (const match of text.matchAll(/\bseq\s+(\d+)\b/g)) seqs.add(Number(match[1]))
  // A carried call row is the route to its result: when the row yields, the
  // result seq must land in the omission ranges with it.
  for (const match of text.matchAll(/-> result (\d+)\b/g)) seqs.add(Number(match[1]))
  for (const match of text.matchAll(/\bseqs\s+(\d+)\s*-\s*(\d+)\b/g)) {
    const start = Number(match[1])
    const end = Number(match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end - start > 10_000) continue
    for (let seq = start; seq <= end; seq += 1) seqs.add(seq)
  }
  return [...seqs].filter(Number.isSafeInteger).sort((a, b) => a - b)
}

const makeItem = (section: string, text: string, index: number, weight?: number): SummaryItem => {
  const clean = text.trim()
  const sourceSeqs = seqsIn(clean)
  // A carried `* result M` row was a fallback route in its own round. It is
  // optional now: once it yields, its seq lands in the omission ranges, which
  // keeps every round's pointers from accumulating as mandatory forever.
  const pointer = /^\* result \d+\b/u.test(clean)
  return {
    id: `${section}:${clean}`,
    text: clean,
    sourceSeqs,
    priority: sourceSeqs.at(-1) ?? index,
    cost: estimateEntryTokens(clean),
    kind: pointer ? 'pointer' : section === 'history' ? 'history' : undefined,
    ...(weight === undefined ? {} : { weight }),
  }
}

const isKnownSection = (value: string): value is SummarySectionName =>
  (SUMMARY_SECTION_TITLES as readonly string[]).includes(value)

const SHORT_RECALL_NOTE = 'Recall: search the session history or use #N.'

/** A footer is a delimited paragraph, not a sentinel ending the entire stream. */
export const stripFooter = (text: string): string => text
  .replace(/(?:^|\n\n)(?:The conversation before this point has been compacted into the summary above\.[^\n]*|Recall: search the session history or use #N\.|Use recall to search the session history\.)(?=\n\n|$)/gu, '')
  .trim()

const OMISSION_PREFIX = 'Omitted source:'

/** `seq N` / `seqs A-B` mentions of an omission notice, as ranges. */
const omissionRanges = (text: string): SeqRange[] => {
  const ranges: SeqRange[] = []
  for (const match of text.matchAll(/\bseqs?\s+(\d+)(?:\s*-\s*(\d+))?/g)) {
    const start = Number(match[1])
    const end = match[2] === undefined ? start : Number(match[2])
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end)) ranges.push([Math.min(start, end), Math.max(start, end)])
  }
  return ranges
}

const historyWeight = (text: string, role: string | undefined): number => {
  if (text.startsWith('[tool_error]')) return WEIGHT_ERROR
  if (text.startsWith('* ')) return WEIGHT_ROW
  return role === 'user' ? WEIGHT_USER : WEIGHT_PROSE
}

/** Parse old and current checkpoint text into known sections plus searchable history. */
export function parseSummaryAst(text: string): SummaryAst {
  const sections = EMPTY_SECTIONS()
  const history: SummaryItem[] = []
  const omitted: SeqRange[] = []
  const clean = stripFooter(text)
  if (!clean) return { version: 1, sections, history }
  let historyIndex = 0
  let active: SummarySectionName | 'history' | 'outstanding' = 'outstanding'
  // Role headers print only when the role changes; keep the header on the row
  // it introduced so selection never strands a bare `[user]` line.
  let role: string | undefined
  let pendingHeader = ''
  const pushHistory = (value: string): void => {
    history.push(makeItem('history', pendingHeader + value, historyIndex++, historyWeight(value, role)))
    pendingHeader = ''
  }
  const lines = clean.split('\n')
  for (let index = 0; index < lines.length; index++) {
    const value = lines[index].trim()
    if (!value) continue
    // Sections render first and history after them, each block separated by
    // `---`. A block that does not open with a known section header is
    // history; without this reset it was absorbed into the previous section.
    if (value === '---') {
      active = 'history'
      pendingHeader = ''
      role = undefined
      continue
    }
    if (value.startsWith(OMISSION_PREFIX)) {
      omitted.push(...omissionRanges(value.slice(OMISSION_PREFIX.length)))
      continue
    }
    // The instant compiler emits the source and its one-line diagnostic together.
    if (value.startsWith('[tool_error]') && lines[index + 1]?.trim()) {
      active = 'history'
      pushHistory(`${value}\n${lines[++index].trim()}`)
      continue
    }
    const header = /^\[([^\]]+)\]$/.exec(value)
    if (header !== null) {
      if (isKnownSection(header[1])) {
        active = header[1]
        continue
      }
      if (['user', 'assistant', 'system', 'context'].includes(header[1].toLowerCase())) {
        active = 'history'
        role = header[1].toLowerCase()
        pendingHeader = `${value}\n`
        continue
      }
      if (active === 'history') pushHistory(value)
      else if (active === 'outstanding') {
        sections['Outstanding Context'].push(makeItem('Outstanding Context', value, sections['Outstanding Context'].length))
      } else sections[active].push(makeItem(active, value, sections[active].length))
      continue
    }
    if (active === 'history') pushHistory(value)
    else if (active === 'outstanding') {
      sections['Outstanding Context'].push(makeItem('Outstanding Context', value, sections['Outstanding Context'].length))
    } else sections[active].push(makeItem(active, value, sections[active].length))
  }
  return { version: 1, sections, history, ...(omitted.length > 0 ? { omitted } : {}) }
}

export function summaryHistoryFromEntries(
  entries: readonly { readonly seq: number; readonly text: string; readonly kind: string }[],
  mandatorySeqs: readonly number[] = [],
  userSeqs: readonly number[] = [],
): SummaryItem[] {
  const mandatory = new Set(mandatorySeqs)
  const users = new Set(userSeqs)
  return entries.map((entry, index) => {
    const sourceSeqs = entry.seq >= 0 ? [entry.seq] : []
    const weight = entry.kind === 'tool-error' ? WEIGHT_ERROR
      : entry.kind === 'text' ? (users.has(entry.seq) ? WEIGHT_USER : WEIGHT_PROSE)
        : WEIGHT_ROW
    return {
      id: `history:${entry.seq}:${entry.kind}:${entry.text}`,
      text: entry.text,
      sourceSeqs,
      priority: entry.seq >= 0 ? entry.seq : index,
      cost: estimateEntryTokens(entry.text),
      kind: entry.kind === 'pointer' ? 'pointer' : 'history',
      mandatory: entry.kind === 'pointer' || mandatory.has(entry.seq),
      weight,
    }
  })
}

/** Replace one section's items, e.g. with a folded requirement state. */
export function withSectionItems(ast: SummaryAst, section: SummarySectionName, texts: readonly string[]): SummaryAst {
  return {
    ...ast,
    sections: { ...ast.sections, [section]: texts.map((text, index) => makeItem(section, text, index)) },
  }
}

/** Merge by stable item identity; retain later updates and append new evidence. */
export function mergeSummaryAst(previous: SummaryAst, fresh: SummaryAst): SummaryAst {
  const sections = EMPTY_SECTIONS()
  for (const title of SUMMARY_SECTION_TITLES) {
    const items = new Map<string, SummaryItem>()
    for (const item of [...previous.sections[title], ...fresh.sections[title]]) {
      // Exact repeats collapse; distinct historical evidence remains additive.
      items.delete(item.id)
      items.set(item.id, item)
    }
    sections[title] = [...items.values()]
  }
  const history = new Map<string, SummaryItem>()
  for (const item of [...previous.history, ...fresh.history]) {
    history.delete(item.id)
    history.set(item.id, item)
  }
  const omitted = [...(previous.omitted ?? []), ...(fresh.omitted ?? [])]
  return { version: 1, sections, history: [...history.values()], ...(omitted.length > 0 ? { omitted } : {}) }
}

/** Bound event detail when a durable task lifecycle can reconstruct active state. */
export function boundSummaryHistory(ast: SummaryAst, maxTokens: number): SummaryAst {
  if (ast.history.length === 0) return ast
  const candidates = ast.history.map((item, index) => ({
    id: `history:${index}:${item.id}`,
    kind: item.kind ?? 'history' as const,
    text: item.text,
    cost: item.cost + LINE_COST,
    priority: item.priority,
    gain: (item.priority + 1) * (item.weight ?? WEIGHT_ROW),
    tier: evidenceTier(item.text),
    mandatory: item.mandatory === true && item.kind !== 'pointer',
    dependsOn: [],
    sourceSeqs: item.sourceSeqs,
    coverage: ['history'],
  }))
  const selectedIds = new Set(selectBudget(candidates, Math.max(1, maxTokens)).selected.map((item) => item.id))
  const history = ast.history.filter((item, index) => selectedIds.has(`history:${index}:${item.id}`))
  if (history.length === ast.history.length) return ast
  const retained = new Set(history)
  const omittedSeqs = ast.history.filter((item) => !retained.has(item)).flatMap((item) => item.sourceSeqs)
  const omitted = compactOmissionRanges(omittedSeqs, ast.omitted)
  return { ...ast, history, ...(omitted.length > 0 ? { omitted } : {}) }
}

/**
 * Union seqs and ranges, then merge the narrowest gaps until at most
 * {@link MAX_OMISSION_RANGES} remain. The notice may then also span retained
 * rows; it is a pointer into the log, not an inventory, and listing every
 * scattered seq cost 500+ tokens on a 12-round session.
 */
export function compactOmissionRanges(seqs: readonly number[], carried: readonly SeqRange[] = []): SeqRange[] {
  const all: [number, number][] = [
    ...seqs.map((seq): [number, number] => [seq, seq]),
    ...carried.map(([start, end]): [number, number] => [start, end]),
  ].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const ranges: [number, number][] = []
  for (const [start, end] of all) {
    const last = ranges.at(-1)
    // Alternating calls and results differ by two; paging over the intervening
    // call costs nothing and avoids spending all six slots on adjacent pairs.
    if (last !== undefined && start <= last[1] + 2) last[1] = Math.max(last[1], end)
    else ranges.push([start, end])
  }
  if (ranges.length <= MAX_OMISSION_RANGES) return ranges
  // Keep the widest gaps instead of splicing the narrowest one N times.
  const cuts = ranges.slice(1).map(([start], index) => ({ index, gap: start - ranges[index][1] }))
    .sort((a, b) => b.gap - a.gap || b.index - a.index)
    .slice(0, MAX_OMISSION_RANGES - 1).map(cut => cut.index).sort((a, b) => a - b)
  cuts.push(ranges.length - 1)
  return cuts.map((end, index) => [ranges[index === 0 ? 0 : cuts[index - 1] + 1][0], ranges[end][1]])
}

function formatRanges(ranges: readonly SeqRange[]): string {
  const spans = ranges.map(([start, end]) => start === end ? `seq ${start} (#${start})` : `seqs ${start}-${end} (#${start}-${end})`)
  return `${OMISSION_PREFIX} ${spans.join(', ')}; recall #N or tool ranges (page, limit)`
}

/** Select and render a checkpoint in one pass; no post-render truncation. */
export function renderSummaryAst(ast: SummaryAst, limit: number, footer: string): string {
  const candidates: BudgetCandidate[] = []
  for (const section of SUMMARY_SECTION_TITLES) {
    const items = ast.sections[section]
    if (items.length === 0) continue
    const headerId = `header:${section}`
    candidates.push({
      id: headerId,
      kind: 'state',
      text: `[${section}]`,
      cost: estimateEntryTokens(`[${section}]`) + 4,
      priority: 0,
      gain: 0,
      mandatory: false,
      dependsOn: [],
      sourceSeqs: [],
      coverage: [section],
    })
    items.forEach((item, index) => {
      const id = `item:${section}:${index}:${item.id}`
      // The requirement fold already classified the user's rules. Do not
      // reclassify them with a narrower vocabulary during budget selection.
      const constraint = section === 'User Preferences' || section === 'Revocations'
      const isRequired = constraint
        || index === 0 && section === 'Session Goal'
        || index === items.length - 1 && ['Session Goal', 'Files And Changes', 'Outstanding Context'].includes(section)
      candidates.push({
        id,
        kind: constraint ? 'constraint' : 'state',
        text: item.text,
        cost: item.cost + LINE_COST,
        priority: item.priority + (section === 'Outstanding Context' ? 30 : section === 'Session Goal' ? 20 : 0),
        gain: (item.priority + 100) * WEIGHT_USER,
        mandatory: isRequired,
        dependsOn: [headerId],
        sourceSeqs: item.sourceSeqs,
        coverage: [section],
      })
    })
  }
  ast.history.forEach((item, index) => candidates.push({
    id: `history:${index}:${item.id}`,
    kind: item.kind ?? 'history',
    text: item.text,
    cost: item.cost + LINE_COST,
    priority: item.priority,
    gain: (item.priority + 1) * (item.weight ?? WEIGHT_ROW),
    tier: evidenceTier(item.text),
    mandatory: item.mandatory === true,
    dependsOn: [],
    sourceSeqs: item.sourceSeqs,
    coverage: ['history'],
  }))
  const withFooter = (text: string): BudgetCandidate[] => candidates.concat({
    id: 'footer',
    kind: 'footer',
    text,
    cost: estimateEntryTokens(text) + 8,
    priority: 10_000,
    mandatory: true,
    dependsOn: [],
    sourceSeqs: [],
    coverage: ['recall'],
  })

  const render = (selected: readonly BudgetCandidate[], finalFooter = footer): string => {
    const selectedIds = new Set(selected.map((candidate) => candidate.id))
    const sections: string[] = []
    for (const section of SUMMARY_SECTION_TITLES) {
      const headerId = `header:${section}`
      if (!selectedIds.has(headerId)) continue
      const chosen = ast.sections[section].filter((item, index) =>
        selectedIds.has(`item:${section}:${index}:${item.id}`),
      )
      if (chosen.length > 0) sections.push(`[${section}]\n${chosen.map((item) => item.text).join('\n')}`)
    }
    const selectedHistory = candidates.filter((candidate) =>
      (candidate.kind === 'history' || candidate.id.startsWith('history:')) && selectedIds.has(candidate.id),
    )
    const history = selectedHistory.map((candidate) => candidate.text).join('\n')
    if (history) sections.push(history)
    const omission = selected.find((candidate) => candidate.id === 'budget-omitted-span')
    if (omission !== undefined) sections.push(omission.text)
    const body = sections.join('\n\n---\n\n')
    return body ? `${body}\n\n${finalFooter}` : finalFooter
  }

  let plan: BudgetPlan
  let footerText = footer
  const selectionOptions = {
    omissionAlways: (ast.omitted?.length ?? 0) > 0,
    omissionFor: (omitted: readonly BudgetCandidate[]): BudgetCandidate | undefined => {
      const seqs = omitted.flatMap((candidate) => candidate.sourceSeqs)
      const ranges = compactOmissionRanges(seqs, ast.omitted)
      if (ranges.length === 0) return undefined
      const full = formatRanges(ranges)
      const text = estimateEntryTokens(full) <= limit / 8 ? full : formatRanges([[ranges[0][0], ranges.at(-1)![1]]])
      return {
        id: 'budget-omitted-span',
        kind: 'pointer',
        text,
        cost: estimateEntryTokens(text) + 8,
        priority: 0,
        gain: 0,
        mandatory: false,
        dependsOn: [],
        sourceSeqs: [],
        coverage: ['omitted-source'],
      }
    },
  }
  try {
    plan = selectResultBudget(withFooter(footerText), limit, selectionOptions)
  } catch (error) {
    if (!(error instanceof BudgetSelectionError)) throw error
    footerText = SHORT_RECALL_NOTE
    plan = selectResultBudget(withFooter(footerText), limit, selectionOptions)
  }
  // Never trim after selection: removing a carrier here would orphan a result.
  const output = render(plan.selected, footerText)
  if (estimateEntryTokens(output) > limit) throw new BudgetSelectionError('state', 'rendered-checkpoint', limit)
  return output
}
