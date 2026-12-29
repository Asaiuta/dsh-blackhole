import type { Context } from '@deepseek-ai/cordis';
import { MEMORY_WORKER_MAX_ITEMS } from './worker-budget.ts';
import type { MemoryEvent, MemoryLedger, MemoryObservation, MemoryReflection, MemorySource, MemoryStage, MemoryWorkerUsage, ResolvedMemoryConfig } from './types.ts';
declare module '@deepseek-ai/dsh-llm/types' {
    interface LlmRequestPurposeMap {
        'blackhole-memory': true;
    }
}
export interface MemoryWorkerInput {
    readonly stage: MemoryStage;
    /** Real session identity is used only to derive a separate worker affinity key. */
    readonly sessionId?: string;
    readonly sources: readonly MemorySource[];
    readonly ledger: MemoryLedger;
    readonly throughSeq: number;
    readonly maxDropCount?: number;
    /** Real session snapshot used only for user-revocation validation; never sent to the model. */
    readonly events?: readonly MemoryEvent[];
    /** Last provider usage per attempt, including attempts that fail after reporting it. */
    readonly onUsage?: (usage: MemoryWorkerUsage) => void;
}
export interface MemoryWorkerResult {
    readonly observations?: MemoryObservation[];
    readonly reflections?: MemoryReflection[];
    readonly dropIds?: string[];
    readonly usage: MemoryWorkerUsage;
}
export declare function memoryWorkerSessionId(sessionId: string, stage: MemoryStage): string;
export { MEMORY_WORKER_MAX_ITEMS };
/** The runtime may retry a smaller source batch only when no candidate could fit. */
export declare class MemoryScopeOverflowError extends Error {
    readonly stage: MemoryStage;
    readonly name = "MemoryScopeOverflowError";
    constructor(stage: MemoryStage);
}
export declare const MEMORY_MODEL_LOOKUP_TIMEOUT_MS = 10000;
export declare const MEMORY_WORKER_TOKEN_RESERVE = 512;
/** Every candidate is attempted once under one deadline; failed calls never yield a committable result. */
export declare function runMemoryWorker(ctx: Context, config: ResolvedMemoryConfig, input: MemoryWorkerInput, signal?: AbortSignal): Promise<MemoryWorkerResult>;
