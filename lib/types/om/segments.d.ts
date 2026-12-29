import type { MemoryObservation, MemorySource, MemoryWorkerUsage, ObservationBatch } from './types.ts';
export declare class ObservationSegments {
    readonly seq: number;
    readonly provider: symbol;
    readonly observedThroughSeq: number;
    private offset;
    private readonly observations;
    private readonly usage;
    private maxChars;
    constructor(seq: number, provider: symbol, observedThroughSeq: number);
    next(source: MemorySource, budget: number, maxChars?: number): MemorySource;
    accept(part: MemorySource, facts: readonly MemoryObservation[], usage: MemoryWorkerUsage, maxChars?: number): ObservationBatch | undefined;
}
