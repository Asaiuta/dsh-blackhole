import type { EvidenceLedger, EvidenceRef } from './evidence-ledger.ts';
export interface TaskObservation {
    readonly kind: 'user-request' | 'user-rule' | 'revocation-needs-review' | 'assistant-plan' | 'assistant-blocker' | 'failed-attempt' | 'mutation-attempt';
    readonly text: string;
    readonly sources: readonly EvidenceRef[];
}
export interface TaskVerification {
    readonly command: string;
    readonly callSeq: number;
    readonly resultSeq: number;
    readonly callId: string;
    readonly exitCode?: number;
    readonly outcome: 'exit-zero' | 'exit-nonzero' | 'tool-error' | 'unknown';
    readonly status: 'observed-at-prefix' | 'stale-after-mutation';
    readonly sources: readonly EvidenceRef[];
}
export interface TaskState {
    readonly version: 1;
    readonly snapshotSha256: string;
    readonly foldedThroughSeq: number;
    readonly request?: TaskObservation;
    readonly rules: readonly TaskObservation[];
    readonly plan?: TaskObservation;
    readonly blockerClaim?: TaskObservation;
    readonly failedAttempts: readonly TaskObservation[];
    readonly latestMutation?: TaskObservation;
    readonly latestVerification?: TaskVerification;
}
/** Rebuild from one immutable snapshot; incremental cross-snapshot carry is intentionally not guessed. */
export declare function foldTaskState(ledger: EvidenceLedger): TaskState;
