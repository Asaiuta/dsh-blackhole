/** Parse, merge, and budget structured blackhole checkpoints without Markdown concatenation. */

import { estimateEntryTokens } from './instant.ts'
import { selectBudget } from './budget.ts'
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
}

export interface SummaryAst {
  readonly version: 1
  readonly sections: Readonly<Record<SummarySectionName, readonly SummaryItem[]>>
  readonly history: readonly SummaryItem[]
}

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
  for (const match of text.matchAll(/\bseqs\s+(\d+)\s*-\s*(\d+)\b/g)) {
    const start = Number(match[1])
    const end = Number(match[2])
    if (end - start <= 10_000) for (let seq = start; seq <= end; seq += 1) seqs.add(seq)
  }
  return [...seqs].filter(Number.isSafeInteger).sort((a, b) => a - b)
}

const makeItem = (section: string, text: string, index: number): SummaryItem => {
  const clean = text.trim()
  const sourceSeqs = seqsIn(clean)
  const pointer = /^\* result \d+\b/u.test(clean)
  return {
    id: `${section}:${clean}`,
    text: clean,
    sourceSeqs,
    priority: sourceSeqs.at(-1) ?? index,
    cost: estimateEntryTokens(clean),
    kind: pointer ? 'pointer' : section === 'history' ? 'history' : undefined,
    mandatory: pointer,
  }
}

const isKnownSection = (value: string): value is SummarySectionName =>
  (SUMMARY_SECTION_TITLES as readonly string[]).includes(value)

const stripFooter = (text: string): string => text
  .split(/\n\nThe conversation before this point has been compacted[\s\S]*$/)[0]
  .trim()

/** Parse old and current checkpoint text into known sections plus searchable history. */
export function parseSummaryAst(text: string): SummaryAst {
  const sections = EMPTY_SECTIONS()
  const history: SummaryItem[] = []
  const clean = stripFooter(text)
  if (!clean) return { version: 1, sections, history }
  let historyIndex = 0
  let active: SummarySectionName | 'history' | 'outstanding' = 'outstanding'
  for (const rawLine of clean.split('\n')) {
    const value = rawLine.trim()
    if (!value || value === '---') continue
    const header = /^\[([^\]]+)\]$/.exec(value)
    if (header !== null) {
      if (isKnownSection(header[1])) active = header[1]
      else if (['user', 'assistant', 'system'].includes(header[1].toLowerCase())) active = 'history'
      else active = 'outstanding'
      if (active === 'outstanding') {
        sections['Outstanding Context'].push(makeItem('Outstanding Context', value, sections['Outstanding Context'].length))
      } else if (active === 'history') {
        history.push(makeItem('history', value, historyIndex++))
      }
      continue
    }
    if (active === 'history') history.push(makeItem('history', value, historyIndex++))
    else if (active === 'outstanding') {
      sections['Outstanding Context'].push(makeItem('Outstanding Context', value, sections['Outstanding Context'].length))
    } else sections[active].push(makeItem(active, value, sections[active].length))
  }
  return { version: 1, sections, history }
}

export function summaryHistoryFromEntries(
  entries: readonly { readonly seq: number; readonly text: string; readonly kind: string }[],
  mandatorySeqs: readonly number[] = [],
): SummaryItem[] {
  const mandatory = new Set(mandatorySeqs)
  return entries.map((entry, index) => {
    const sourceSeqs = entry.seq >= 0 ? [entry.seq] : []
    return {
      id: `history:${entry.seq}:${entry.kind}:${entry.text}`,
      text: entry.text,
      sourceSeqs,
      priority: entry.seq >= 0 ? entry.seq : index,
      cost: estimateEntryTokens(entry.text),
      kind: entry.kind === 'pointer' ? 'pointer' : 'history',
      mandatory: entry.kind === 'pointer' || mandatory.has(entry.seq),
    }
  })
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
  return { version: 1, sections, history: [...history.values()] }
}

const constraintText = (text: string): boolean =>
  /不要|禁止|不得|不许|必须|只能|先别|保持|用中文|不改|don't|do not|never|must|only|avoid|always/iu.test(text)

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
      const isRequired = section === 'User Preferences' && constraintText(item.text)
        || index === items.length - 1 && ['Session Goal', 'Files And Changes', 'Outstanding Context'].includes(section)
      candidates.push({
        id,
        kind: section === 'User Preferences' && constraintText(item.text) ? 'constraint' : 'state',
        text: item.text,
        cost: item.cost + 8,
        priority: item.priority + (section === 'Outstanding Context' ? 30 : section === 'Session Goal' ? 20 : 0),
        gain: item.priority + 100,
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
    cost: item.cost + 8,
    priority: item.priority,
    gain: item.priority + 1,
    mandatory: item.mandatory === true,
    dependsOn: [],
    sourceSeqs: item.sourceSeqs,
    coverage: ['history'],
  }))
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
  try {
    plan = selectBudget(candidates, limit, {
      omissionFor: (omitted) => {
        const seqs = [...new Set(omitted.flatMap((candidate) => candidate.sourceSeqs))].sort((a, b) => a - b)
        if (seqs.length === 0) return undefined
        const ranges: string[] = []
        for (let index = 0; index < seqs.length;) {
          let end = index
          while (end + 1 < seqs.length && seqs[end + 1] === seqs[end] + 1) end += 1
          ranges.push(end === index ? `seq ${seqs[index]}` : `seqs ${seqs[index]}-${seqs[end]}`)
          index = end + 1
        }
        const text = `Omitted source: ${ranges.join(', ')}`
        return {
          id: 'budget-omitted-span',
          kind: 'pointer',
          text,
          cost: estimateEntryTokens(text) + 8,
          priority: 0,
          gain: 0,
          mandatory: false,
          dependsOn: [],
          sourceSeqs: seqs,
          coverage: ['omitted-source'],
        }
      },
    })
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
    plan = selectBudget(selectedCandidates, limit)
  }
  let footerText = String(plan.selected.find((candidate) => candidate.id === 'footer')?.text ?? footer)
  let output = render(plan.selected, footerText)
  // Costs intentionally include framing slack. Keep a final assertion against
  // the same estimator so the public cap is never exceeded by separators.
  if (estimateEntryTokens(output) > limit) {
    const optional = plan.selected.filter((candidate) => !candidate.mandatory
      && !candidate.id.startsWith('header:')
      && candidate.kind !== 'pointer')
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
      plan = selectBudget(selectedCandidates, limit)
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
