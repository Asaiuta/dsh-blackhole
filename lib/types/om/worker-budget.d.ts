import type { MemoryLedger, MemoryObservation, MemoryReflection, MemorySource, MemoryStage } from './types.ts';
export declare const MEMORY_WORKER_MAX_ITEMS = 128;
export declare const MAX_HISTORY_TOKENS = 8192;
export declare function planHistory(stage: MemoryStage, ledger: MemoryLedger, throughSeq: number, sources: readonly MemorySource[], automatic: readonly MemoryObservation[]): {
    reviewObservationIds: string[];
    needsDropPair: boolean;
    select: (chars: number) => {
        observations: MemoryObservation[];
        reflections: MemoryReflection[];
    };
};
