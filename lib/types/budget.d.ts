/** Shared deterministic candidate selection for checkpoint content. */
export type BudgetCandidateKind = 'state' | 'constraint' | 'history' | 'timeline' | 'footer' | 'pointer';
export interface BudgetCandidate {
    readonly id: string;
    readonly kind: BudgetCandidateKind;
    readonly text: string;
    readonly cost: number;
    readonly priority: number;
    /** Higher tiers select before ordinary gain per token, newest first within a tier. */
    readonly tier?: number;
    readonly gain?: number;
    readonly mandatory: boolean;
    readonly dependsOn: readonly string[];
    readonly sourceSeqs: readonly number[];
    readonly coverage: readonly string[];
    readonly pool?: string;
    /**
     * A mandatory candidate that only exists as a fallback route: if any of these
     * candidates is selected anyway, this one is redundant and yields its cost.
     * A standalone `* result M` pointer is covered by the call row carrying
     * `-> result M`.
     */
    readonly coveredBy?: readonly string[];
}
export interface BudgetPlan {
    readonly limit: number;
    readonly selected: readonly BudgetCandidate[];
    readonly omitted: readonly BudgetCandidate[];
    readonly used: number;
    readonly omittedReasons: ReadonlyMap<string, string>;
    readonly omission?: BudgetCandidate;
}
export interface BudgetSelectionOptions {
    readonly omissionFor?: (omitted: readonly BudgetCandidate[]) => BudgetCandidate | undefined;
    /** Ask `omissionFor` even when nothing was omitted (it may carry older spans). */
    readonly omissionAlways?: boolean;
    readonly poolLimits?: Readonly<Record<string, number>>;
}
export declare class BudgetSelectionError extends Error {
    readonly kind: BudgetCandidateKind;
    readonly candidateId: string;
    readonly code = "CONSTRAINT_BUDGET_EXCEEDED";
    constructor(kind: BudgetCandidateKind, candidateId: string, limit: number);
}
/**
 * Select candidates once, including their dependency closure. Ties are stable
 * across runs and independent of map insertion order.
 *
 * Mandatory fallback routes (`coveredBy`) are settled in a second pass: when
 * the first pass selected a covering candidate anyway, the route is dropped
 * and the coverer is pinned instead, so the freed cost goes to optional
 * content. The pinned set was already affordable in the first pass.
 */
export declare function selectBudget(candidates: readonly BudgetCandidate[], limit: number, options?: BudgetSelectionOptions): BudgetPlan;
