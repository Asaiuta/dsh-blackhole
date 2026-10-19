import type { EvidenceLedger, EvidenceRef } from './evidence-ledger.ts';
import type { TaskState } from './task-state.ts';
export type CandidateId = 'C0' | 'C1' | 'C5-C0' | 'C5-C1';
export interface CandidateCheckpoint {
    readonly candidate: CandidateId;
    readonly text: string;
    readonly tokens: number;
    readonly state?: TaskState;
    readonly stateSources: readonly EvidenceRef[];
    readonly omittedStateItems: number;
}
/** Only result rows in the actual index section change; quoted #N lines in user text stay intact. */
export declare function stripIndexArguments(checkpoint: string): string;
export declare function compileCandidate(ledger: EvidenceLedger, baseline: string, candidate: CandidateId, { maxTokens, stateBudget }?: {
    maxTokens?: number;
    stateBudget?: number;
}): CandidateCheckpoint;
