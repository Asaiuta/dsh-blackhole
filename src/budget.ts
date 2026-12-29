/** Shared deterministic candidate selection for checkpoint content. */

export type BudgetCandidateKind = 'state' | 'constraint' | 'history' | 'timeline' | 'footer' | 'pointer'

export interface BudgetCandidate {
  readonly id: string
  readonly kind: BudgetCandidateKind
  readonly text: string
  readonly cost: number
  readonly priority: number
  /** Higher tiers select before ordinary gain per token, newest first within a tier. */
  readonly tier?: number
  readonly gain?: number
  readonly mandatory: boolean
  readonly dependsOn: readonly string[]
  readonly sourceSeqs: readonly number[]
  readonly coverage: readonly string[]
  readonly pool?: string
  /**
   * A mandatory candidate that only exists as a fallback route: if any of these
   * candidates is selected anyway, this one is redundant and yields its cost.
   * A standalone `* result M` pointer is covered by the call row carrying
   * `-> result M`.
   */
  readonly coveredBy?: readonly string[]
}

export interface BudgetPlan {
  readonly limit: number
  readonly selected: readonly BudgetCandidate[]
  readonly omitted: readonly BudgetCandidate[]
  readonly used: number
  readonly omittedReasons: ReadonlyMap<string, string>
  readonly omission?: BudgetCandidate
}

export interface BudgetSelectionOptions {
  readonly omissionFor?: (omitted: readonly BudgetCandidate[]) => BudgetCandidate | undefined
  /** Ask `omissionFor` even when nothing was omitted (it may carry older spans). */
  readonly omissionAlways?: boolean
  readonly poolLimits?: Readonly<Record<string, number>>
}

export class BudgetSelectionError extends Error {
  readonly code = 'CONSTRAINT_BUDGET_EXCEEDED'

  constructor(readonly kind: BudgetCandidateKind, readonly candidateId: string, limit: number) {
    super(`mandatory ${kind} candidate ${candidateId} exceeds the ${limit}-token checkpoint budget`)
    this.name = 'BudgetSelectionError'
  }
}

const latestSeq = (candidate: BudgetCandidate): number =>
  candidate.sourceSeqs.reduce((latest, seq) => Math.max(latest, seq), -1)

/**
 * Select candidates once, including their dependency closure. Ties are stable
 * across runs and independent of map insertion order.
 *
 * Mandatory fallback routes (`coveredBy`) are settled in a second pass: when
 * the first pass selected a covering candidate anyway, the route is dropped
 * and the coverer is pinned instead, so the freed cost goes to optional
 * content. The pinned set was already affordable in the first pass.
 */
export function selectBudget(
  candidates: readonly BudgetCandidate[],
  limit: number,
  options: BudgetSelectionOptions = {},
): BudgetPlan {
  const first = selectOnce(candidates, limit, options)
  const selectedIds = new Set(first.selected.map((candidate) => candidate.id))
  const redundant = new Set<string>()
  const pinned = new Set<string>()
  for (const candidate of candidates) {
    if (!candidate.mandatory || candidate.coveredBy === undefined) continue
    const coverer = candidate.coveredBy.find((id) => id !== candidate.id && selectedIds.has(id))
    if (coverer === undefined) continue
    redundant.add(candidate.id)
    pinned.add(coverer)
  }
  if (redundant.size === 0) return first
  const second = candidates
    .filter((candidate) => !redundant.has(candidate.id))
    .map((candidate) => pinned.has(candidate.id) && !candidate.mandatory ? { ...candidate, mandatory: true } : candidate)
  return selectOnce(second, limit, options)
}

function selectOnce(
  candidates: readonly BudgetCandidate[],
  limit: number,
  options: BudgetSelectionOptions,
): BudgetPlan {
  const boundedLimit = Math.max(0, Math.floor(limit))
  const byId = new Map<string, BudgetCandidate>()
  for (const candidate of candidates) {
    if (byId.has(candidate.id)) throw new Error(`duplicate budget candidate id: ${candidate.id}`)
    if (!Number.isFinite(candidate.cost) || candidate.cost < 0) throw new Error(`invalid cost for ${candidate.id}`)
    byId.set(candidate.id, candidate)
  }

  const chosen = new Map<string, BudgetCandidate>()
  const omittedReasons = new Map<string, string>()
  const optionalRoots = new Set<string>()
  let used = 0
  const usedByPool = new Map<string, number>()
  const fits = (closure: readonly BudgetCandidate[]): boolean => {
    if (used + closure.reduce((sum, item) => sum + item.cost, 0) > boundedLimit) return false
    for (const [pool, cap] of Object.entries(options.poolLimits ?? {})) {
      const cost = (usedByPool.get(pool) ?? 0) + closure.reduce((sum, item) => sum + (item.pool === pool ? item.cost : 0), 0)
      if (cost > cap) return false
    }
    return true
  }
  const closureFor = (root: BudgetCandidate): BudgetCandidate[] => {
    const closure = new Map<string, BudgetCandidate>()
    const visiting = new Set<string>()
    const visit = (candidate: BudgetCandidate): void => {
      if (chosen.has(candidate.id) || closure.has(candidate.id)) return
      if (visiting.has(candidate.id)) throw new Error(`budget dependency cycle at ${candidate.id}`)
      visiting.add(candidate.id)
      for (const dependencyId of candidate.dependsOn) {
        const dependency = byId.get(dependencyId)
        if (dependency === undefined) throw new Error(`missing budget dependency ${dependencyId} for ${candidate.id}`)
        visit(dependency)
      }
      visiting.delete(candidate.id)
      closure.set(candidate.id, candidate)
    }
    visit(root)
    return [...closure.values()]
  }
  const commit = (closure: readonly BudgetCandidate[]): void => {
    for (const candidate of closure) {
      chosen.set(candidate.id, candidate)
      used += candidate.cost
      if (candidate.pool !== undefined) usedByPool.set(candidate.pool, (usedByPool.get(candidate.pool) ?? 0) + candidate.cost)
    }
  }

  const mandatory = candidates.filter((candidate) => candidate.mandatory)
    .sort((a, b) => b.priority - a.priority || latestSeq(b) - latestSeq(a) || a.id.localeCompare(b.id))
  for (const candidate of mandatory) {
    const closure = closureFor(candidate)
    if (!fits(closure)) throw new BudgetSelectionError(candidate.kind, candidate.id, boundedLimit)
    commit(closure)
  }

  const optional = candidates.filter((candidate) => !candidate.mandatory)
    .sort((a, b) => {
      const tier = (b.tier ?? 0) - (a.tier ?? 0)
      if (tier !== 0) return tier
      if (a.tier && a.priority !== b.priority) return b.priority - a.priority
      const gainA = Math.max(0, a.gain ?? a.priority)
      const gainB = Math.max(0, b.gain ?? b.priority)
      const costA = Math.max(1, a.cost)
      const costB = Math.max(1, b.cost)
      return gainB * costA - gainA * costB
        || b.priority - a.priority
        || latestSeq(b) - latestSeq(a)
        || a.id.localeCompare(b.id)
    })
  for (const candidate of optional) {
    if (chosen.has(candidate.id)) continue
    const closure = closureFor(candidate)
    if (fits(closure)) {
      commit(closure)
      optionalRoots.add(candidate.id)
    }
    else omittedReasons.set(candidate.id, 'dependency closure exceeds remaining budget')
  }

  let omitted = candidates.filter((candidate) => !chosen.has(candidate.id))
  let omission: BudgetCandidate | undefined
  if ((omitted.length > 0 || options.omissionAlways === true) && options.omissionFor !== undefined) {
    omission = options.omissionFor(omitted)
    while (omission !== undefined && used + omission.cost > boundedLimit && optionalRoots.size > 0) {
      // Yield the lowest-ranked accepted root first. Dependencies are kept only
      // when another selected root still reaches them.
      let droppedRoot: string | undefined
      for (let index = optional.length - 1; index >= 0; index -= 1) {
        if (optionalRoots.has(optional[index].id)) {
          droppedRoot = optional[index].id
          break
        }
      }
      if (droppedRoot === undefined) break
      optionalRoots.delete(droppedRoot)
      const requiredIds = new Set<string>()
      const visitChosen = (id: string): void => {
        if (requiredIds.has(id)) return
        const item = byId.get(id)
        if (item === undefined) return
        requiredIds.add(id)
        for (const dependencyId of item.dependsOn) visitChosen(dependencyId)
      }
      for (const item of chosen.values()) if (item.mandatory) visitChosen(item.id)
      for (const root of optionalRoots) visitChosen(root)
      for (const [id, item] of chosen) {
        if (item.mandatory || requiredIds.has(id)) continue
        chosen.delete(id)
        used -= item.cost
        if (item.pool !== undefined) usedByPool.set(item.pool, (usedByPool.get(item.pool) ?? 0) - item.cost)
      }
      omitted = candidates.filter((candidate) => !chosen.has(candidate.id))
      omission = options.omissionFor(omitted)
    }
    if (omission !== undefined) {
      if (used + omission.cost > boundedLimit) throw new BudgetSelectionError('pointer', omission.id, boundedLimit)
      chosen.set(omission.id, omission)
      used += omission.cost
    }
  }

  return {
    limit: boundedLimit,
    selected: [...chosen.values()],
    omitted,
    used,
    omittedReasons,
    ...(omission === undefined ? {} : { omission }),
  }
}
