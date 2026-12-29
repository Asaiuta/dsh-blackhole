/** Browser-safe dashboard contracts. No runtime or host imports. */
import type { MemoryCallTotals, MemoryTokenTotals } from './types.ts';
export type MemoryTruth = boolean | 'unknown';
export type MemoryRunRejection = 'disabled' | 'no-model' | 'disposed' | 'foreign' | 'missing' | 'unavailable';
export interface MemorySessionSummary {
    id: string;
    origin: string;
    seq: number;
    running: boolean;
    queued: boolean;
    canRun: boolean;
    runReason: MemoryRunRejection | null;
}
export interface MemoryRecordSummary {
    kind: 'observation' | 'reflection';
    id: string;
    content: string;
    contentTruncated: boolean;
    relevance: 'low' | 'medium' | 'high' | 'critical';
    protected: boolean;
    status: 'active' | 'dropped' | 'superseded';
    time: number;
    sourceSeqs: number[];
    supportIDs: string[];
    anchorsTruncated: boolean;
    committed: true;
    confirmed: MemoryTruth;
    visible: MemoryTruth;
}
export interface MemoryView {
    schemaVersion: 1;
    session: MemorySessionSummary;
    enabled: boolean;
    snapshotSeq: number;
    offset: number;
    limit: number;
    total: number;
    hasMore: boolean;
    records: MemoryRecordSummary[];
    counts: {
        observations: number;
        reflections: number;
        activeObservations: number;
        activeReflections: number;
        dropped: number;
        superseded: number;
        protected: number;
        invalidRecords: number;
        collisions: number;
    };
    watermarks: {
        committedLogSeq: number;
        observedThroughSeq: number;
        reflectedThroughSeq: number;
    };
    confirmation: {
        state: 'known' | 'unknown';
        logSeq: number | null;
        observedThroughSeq: number | null;
        reflectedThroughSeq: number | null;
        source: 'active-provider-exact-prefix-readback';
        reason: string | null;
    };
    visibility: {
        state: 'known' | 'unknown';
        source: 'current-surface-checkpoints';
        surfaceGeneration: number | null;
        checkpointSeqs: number[];
        visibleRecords: number | null;
        reason: string | null;
    };
    tail: {
        sourceCount: number;
        tokens: number;
    };
    runtime: {
        running: boolean;
        queued: boolean;
        /** Delayed work is not yet queued and can be superseded by Run now. */
        retryInMs?: number;
        generation: number;
        pendingRecordSeq: number | null;
        error: string | null;
    };
    usage: MemoryTokenTotals & {
        successfulBatches: number;
        /** Reports since this live Session was loaded. Overlaps recorded calls; never add to ledger totals. */
        live: MemoryCallTotals | null;
        last: Array<{
            stage: 'observer' | 'reflector' | 'dropper';
            provider: string;
            model: string;
            inputTokens: number | null;
            outputTokens: number | null;
            cacheReadTokens: number | null;
            cacheWriteTokens: number | null;
            logSeq: number;
        }>;
    };
    projection: {
        state: 'known' | 'unknown';
        omittedRecords: number | null;
        omittedProtectedRecords: number | null;
        driftRecords: number | null;
        reason: string | null;
    };
}
export interface MemoryRunReceipt {
    session: string;
    action: 'run-now';
    state: 'queued' | 'merged';
    generation: number;
}
export interface MemorySessionsResponse {
    ok: true;
    sessions: MemorySessionSummary[];
    truncated: boolean;
    limit: 50;
}
export interface MemoryViewResponse {
    ok: true;
    view: MemoryView;
}
export interface MemoryRunResponse {
    ok: true;
    accepted: MemoryRunReceipt;
}
export interface MemoryErrorResponse {
    ok: false;
    error: string;
    code?: MemoryRunRejection;
}
