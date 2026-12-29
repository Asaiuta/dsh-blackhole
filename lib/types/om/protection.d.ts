import type { MemoryConstraintEvidence, MemoryObservation } from './types.ts';
export declare function normalizeConstraintClause(text: string): string;
export declare function legacyPinText(text: string): string;
export declare function userRuleEvidence(text: string, sourceSeq: number): {
    constraints: readonly MemoryConstraintEvidence[];
    revocations: readonly string[];
    revocationPositions: readonly number[];
};
export declare function constraintKeys(text: string): string[];
export declare function revocationKeys(text: string): string[];
export declare function constraintIdsMatch(observation: MemoryObservation, constraints: ReadonlyMap<string, MemoryConstraintEvidence>): boolean;
