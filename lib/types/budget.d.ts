/** Shared deterministic candidate selection for checkpoint content. */
export type BudgetCandidateKind = 'state' | 'constraint' | 'history' | 'timeline' | 'footer' | 'pointer';
export interface BudgetCandidate {
    readonly id: string;
    readonly kind: BudgetCandidateKind;
    readonly text: string;
    readonly cost: number;
    readonly priority: number;
    readonly gain?: number;
    readonly mandatory: boolean;
    readonly dependsOn: readonly string[];
    readonly sourceSeqs: readonly number[];
    readonly coverage: readonly string[];
    readonly pool?: string;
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
 */
export declare function selectBudget(candidates: readonly BudgetCandidate[], limit: number, options?: BudgetSelectionOptions): BudgetPlan;
