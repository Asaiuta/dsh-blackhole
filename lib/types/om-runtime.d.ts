import { Context } from '@deepseek-ai/cordis';
import type { Session } from '@deepseek-ai/dsh-session';
import type { MemoryRunReceipt, MemoryRunRejection, MemorySessionsResponse, MemoryView } from './om/view-types.ts';
import type { DropBatch, MemoryLedger, ObservationBatch, ReflectionBatch, ResolvedMemoryConfig } from './om/types.ts';
declare module '@deepseek-ai/dsh-session/types' {
    interface PluginRecordMap {
        'plugin:dsh-blackhole/om/v2/observations': ObservationBatch;
        'plugin:dsh-blackhole/om/v2/reflections': ReflectionBatch;
        'plugin:dsh-blackhole/om/v2/drops': DropBatch;
    }
}
export { MemoryCheckpoint } from './om/checkpoint.ts';
export declare class MemoryAccessError extends Error {
    readonly code: MemoryRunRejection;
    readonly status: number;
    constructor(code: MemoryRunRejection, status: number, message: string);
}
export declare class MemoryRuntime {
    readonly config: ResolvedMemoryConfig;
    private alive;
    private disposed;
    private started;
    private readonly seenSessions;
    private readonly lifetime;
    private readonly retryIdentity;
    private readonly sessions;
    private readonly segments;
    private readonly histories;
    private readonly admittedSessions;
    private readonly jobs;
    private readonly disposers;
    private readonly checkpoint;
    private readonly owner;
    constructor(context: Context, config: ResolvedMemoryConfig);
    start(requestExisting?: boolean): void;
    private scopeAllows;
    private readable;
    private eligible;
    private remember;
    private resolveSession;
    private runReason;
    private sessionSummary;
    /** Inspector APIs never start this runtime, register worker hooks, flush, or call a model. */
    listSessions(): MemorySessionsResponse;
    readView(id: string, offset?: number, limit?: number, callerSignal?: AbortSignal): Promise<MemoryView>;
    validateRun(id: string, signal?: AbortSignal): void;
    /** Explicit force is merged per live Session and leaves the HTTP request before model work. */
    runNow(id: string, signal?: AbortSignal): MemoryRunReceipt;
    private stateFor;
    request(session: Session): void;
    private schedule;
    private launch;
    private current;
    private assertCurrent;
    private confirm;
    private readEvents;
    private history;
    private ledger;
    readLedger(session: Session, signal?: AbortSignal): Promise<MemoryLedger>;
    status(session: Session): Promise<{
        committedThroughSeq: number;
        confirmedThroughSeq: number;
        running: boolean;
        pendingRecordSeq?: number;
        error?: string;
    }>;
    private chunk;
    /** A window rejection costs no generation. Retry only the prefix whose storage was just verified. */
    private observe;
    private reflect;
    private drop;
    private commit;
    private run;
    /** A settings change may retry this owner's failures without resetting another lease. */
    resetRetry(): void;
    invalidate(session: Session): void;
    whenIdle(session?: Session): Promise<void>;
    dispose(): Promise<void>;
}
