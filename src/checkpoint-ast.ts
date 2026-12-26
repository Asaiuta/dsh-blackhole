/** Parse, merge, and budget structured blackhole checkpoints without Markdown concatenation. */

import { estimateEntryTokens } from './instant.ts'
import { selectBudget } from './budget.ts'
import { ruleWordPattern } from './requirements.ts'
import type { BudgetCandidate, BudgetCandidateKind, BudgetPlan } from './budget.ts'

export const SUMMARY_SECTION_TITLES = [
  'Session Goal',
  'Files And Changes',
  'Commits',
  'Outstanding Context',
  'User Preferences',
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
/** Newest active constraints that are pinned; older ones compete as optional state. */
const MANDATORY_CONSTRAINTS = 24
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
    if (end - start <= 10_000) for (let seq = start; seq <= end; seq += 1) seqs.add(seq)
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

const stripFooter = (text: string): string => text
  .split(/\n\nThe conversation before this point has been compacted[\s\S]*$/)[0]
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
  for (const rawLine of clean.split('\n')) {
    const value = rawLine.trim()
    if (!value) continue
    // Sections render first and history after them, each block separated by
    // `---`. A block that does not open with a known section header is
    // history; without this reset it was absorbed into the previous section.
    if (value === '---') {
      active = 'history'
      continue
    }
    if (value.startsWith(OMISSION_PREFIX)) {
      omitted.push(...omissionRanges(value.slice(OMISSION_PREFIX.length)))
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
    if (last !== undefined && start <= last[1] + 1) last[1] = Math.max(last[1], end)
    else ranges.push([start, end])
  }
  while (ranges.length > MAX_OMISSION_RANGES) {
    let narrowest = 0
    for (let index = 1; index < ranges.length - 1; index += 1) {
      const gap = ranges[index + 1][0] - ranges[index][1]
      if (gap < ranges[narrowest + 1][0] - ranges[narrowest][1]) narrowest = index
    }
    ranges.splice(narrowest, 2, [ranges[narrowest][0], ranges[narrowest + 1][1]])
  }
  return ranges
}

const formatRanges = (ranges: readonly SeqRange[]): string =>
  ranges.map(([start, end]) => start === end ? `seq ${start}` : `seqs ${start}-${end}`).join(', ')

const CONSTRAINT_WORD_RE = ruleWordPattern(
  ['不要', '禁止', '不得', '不许', '必须', '只能', '先别', '保持', '用中文', '不改'],
  ["don[’']t", 'do not', 'never', 'must', 'only', 'avoid(?:s|ing)?', 'always'],
)

const constraintText = (text: string): boolean => CONSTRAINT_WORD_RE.test(text)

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
    const constraintIndexes = section === 'User Preferences'
      ? items.flatMap((item, index) => constraintText(item.text) ? [index] : [])
      : []
    const pinnedConstraints = new Set(constraintIndexes.slice(-MANDATORY_CONSTRAINTS))
    items.forEach((item, index) => {
      const id = `item:${section}:${index}:${item.id}`
      const constraint = section === 'User Preferences' && constraintText(item.text)
      // The first goal is what the session was started for; later rounds only
      // add scope. The newest constraints are pinned; a long tail of older ones
      // competes as state instead of failing the whole compaction.
      const isRequired = constraint && pinnedConstraints.has(index)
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
    mandatory: item.mandatory === true,
    dependsOn: [],
    sourceSeqs: item.sourceSeqs,
    coverage: ['history'],
  }))
  // A `* result M` row is a fallback route: any selected row that already
  // carries `-> result M` makes it redundant (see `coveredBy`).
  const carriersByResult = new Map<number, string[]>()
  for (const candidate of candidates) {
    if (candidate.kind === 'pointer') continue
    for (const match of candidate.text.matchAll(/-> result (\d+)/g)) {
      const resultSeq = Number(match[1])
      const ids = carriersByResult.get(resultSeq) ?? []
      ids.push(candidate.id)
      carriersByResult.set(resultSeq, ids)
    }
  }
  candidates.forEach((candidate, index) => {
    const resultSeq = candidate.kind === 'pointer' ? /^\* result (\d+)\b/u.exec(candidate.text)?.[1] : undefined
    const carriers = resultSeq === undefined ? undefined : carriersByResult.get(Number(resultSeq))
    if (carriers !== undefined) candidates[index] = { ...candidate, coveredBy: carriers }
  })
  candidates.push({
    id: 'footer',
    kind: 'footer',
    text: footer,
    cost: estimateEntryTokens(footer) + 8,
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
  let selectedCandidates = candidates
  const selectionOptions = {
    omissionAlways: (ast.omitted?.length ?? 0) > 0,
    omissionFor: (omitted: readonly BudgetCandidate[]): BudgetCandidate | undefined => {
      const seqs = omitted.flatMap((candidate) => candidate.sourceSeqs)
      const ranges = compactOmissionRanges(seqs, ast.omitted)
      if (ranges.length === 0) return undefined
      const text = `${OMISSION_PREFIX} ${formatRanges(ranges)}`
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
    plan = selectBudget(candidates, limit, selectionOptions)
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes('candidate footer exceeds')) throw error
    const shortFooter = 'Recall: search the session history or use #N.'
    selectedCandidates = candidates.filter((candidate) => candidate.id !== 'footer').concat({
      id: 'footer',
      kind: 'footer',
      text: shortFooter,
      cost: estimateEntryTokens(shortFooter) + 4,
      priority: 10_000,
      mandatory: true,
      dependsOn: [],
      sourceSeqs: [],
      coverage: ['recall'],
    })
    plan = selectBudget(selectedCandidates, limit, selectionOptions)
  }
  let footerText = String(plan.selected.find((candidate) => candidate.id === 'footer')?.text ?? footer)
  let output = render(plan.selected, footerText)
  // Costs intentionally include framing slack. Keep a final assertion against
  // the same estimator so the public cap is never exceeded by separators.
  if (estimateEntryTokens(output) > limit) {
    const optional = plan.selected.filter((candidate) => !candidate.mandatory
      && !candidate.id.startsWith('header:')
      && candidate.id !== 'budget-omitted-span')
      .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
    const removed = new Set<string>()
    while (estimateEntryTokens(output) > limit && optional.length > 0) {
      const candidate = optional.shift()!
      removed.add(candidate.id)
      const selected = plan.selected.filter((entry) => !removed.has(entry.id))
      output = render(selected, footerText)
    }
    if (estimateEntryTokens(output) > limit) {
      // The compact recall footer is the only valid last resort once optional
      // evidence is gone. Mandatory state remains intact or selection errors.
      const shortFooter = 'Use recall to search the session history.'
      const footerCandidate = selectedCandidates.find((candidate) => candidate.id === 'footer')!
      const replacement = { ...footerCandidate, text: shortFooter, cost: estimateEntryTokens(shortFooter) + 2 }
      selectedCandidates = selectedCandidates.filter((candidate) => candidate.id !== 'footer').concat(replacement)
      plan = selectBudget(selectedCandidates, limit, selectionOptions)
      footerText = shortFooter
      output = render(plan.selected, footerText)
    }
  }
  if (estimateEntryTokens(output) > limit) {
    const error = new Error(`mandatory checkpoint content exceeds the ${limit}-token budget`)
    Object.assign(error, { code: 'CONSTRAINT_BUDGET_EXCEEDED' })
    throw error
  }
  return output
}
