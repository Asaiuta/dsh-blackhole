/** Shared result routing for the instant transcript and the structured checkpoint. */
import { BudgetSelectionError, selectBudget } from './budget.ts'
import type { BudgetCandidate, BudgetPlan, BudgetSelectionOptions } from './budget.ts'

const FAILURE = 2

/** A diagnostic, write or verification must not lose to hundreds of cheap reads. */
export function evidenceTier(text: string): number {
  if (/^(?:\[assistant\]\n)?\[tool_error\]/u.test(text)) return FAILURE
  return /^(?:\[assistant\]\n)?\* (?:edit|write|multi_?edit|apply_patch|forge_edit|forge_ops|(?:bash|shell|forge_bash) .*\b(?:test|check|build|verify|tsc|pytest|commit))\b/iu.test(text) ? 1 : 0
}

/**
 * Try exact routes when the mandatory floor fits. If it doesn't, send the
 * displaced pointers to the same omission index as evicted calls. No result
 * disappears merely because its call was merged, hidden or outside the region.
 */
export function selectResultBudget(
  candidates: readonly BudgetCandidate[], limit: number,
  options: BudgetSelectionOptions & Required<Pick<BudgetSelectionOptions, 'omissionFor'>>,
): BudgetPlan {
  const pointers = candidates.filter(item => item.kind === 'pointer' && item.mandatory)
  if (!pointers.length) return selectBudget(candidates, limit, options)
  const failures = new Set<number>()
  const carriers = new Map<number, string[]>()
  let floor = 0
  for (const item of candidates) {
    if (item.mandatory || item.tier === FAILURE) floor += item.cost
    if (item.tier === FAILURE) for (const seq of item.sourceSeqs) failures.add(seq)
    if (item.kind !== 'history' || !/^(?:\[assistant\]\n)?\* /u.test(item.text)) continue
    // Tool arguments may contain text that looks like a pointer. Only the
    // compiler's trailing reference list can cover another result.
    const refs = /\((seq \d+(?: -> result \d+)?(?:, seq \d+(?: -> result \d+)?)*)\)(?: x\d+)?$/u.exec(item.text)
    if (!refs) continue
    for (const match of refs[1].matchAll(/-> result (\d+)\b/gu)) {
      const seq = Number(match[1])
      const ids = carriers.get(seq) ?? []
      ids.push(item.id)
      carriers.set(seq, ids)
    }
  }
  const routed = candidates.map(item => item.kind === 'pointer' && item.mandatory
    ? { ...item, coveredBy: carriers.get(item.sourceSeqs[0]) } : item)
  if (floor <= limit) {
    try {
      return selectBudget(routed, limit, options)
    } catch (error) {
      // Section dependencies and the variable-size omission notice also count.
      if (!(error instanceof BudgetSelectionError)) throw error
    }
  }

  // Keep precise failure and latest-result addresses where possible. Bound
  // this reservation so a long run of failures cannot create a second floor.
  const latest = pointers.at(-1)!.sourceSeqs[0]
  const exact = new Set<number>()
  let reserve = Math.floor(limit / 8)
  for (let i = pointers.length - 1; i >= 0; i--) {
    const item = pointers[i]
    const seq = item.sourceSeqs[0]
    if (item.cost > reserve || (seq !== latest && !failures.has(seq))) continue
    exact.add(seq)
    reserve -= item.cost
  }
  const indexed = (): BudgetPlan => {
    const displaced: BudgetCandidate[] = []
    const retained: BudgetCandidate[] = []
    for (const item of routed) {
      if (item.kind === 'pointer' && item.mandatory && !exact.has(item.sourceSeqs[0])) displaced.push(item)
      else retained.push(item)
    }
    const plan = selectBudget(retained, limit, {
      ...options, omissionAlways: true,
      omissionFor: omitted => options.omissionFor([...displaced, ...omitted]),
    })
    return { ...plan, omitted: [...displaced, ...plan.omitted] }
  }
  try {
    return indexed()
  } catch (error) {
    if (!(error instanceof BudgetSelectionError) || !exact.size) throw error
    exact.clear()
    return indexed()
  }
}
