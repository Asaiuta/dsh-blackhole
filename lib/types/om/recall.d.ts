import type { MemoryEvent, MemoryLedger } from './types.ts';
export interface MemoryRecallSession {
    readonly events: readonly MemoryEvent[];
    readonly lineageSeqs?: readonly number[];
}
export interface MemoryRecallParams {
    readonly page?: number;
    readonly offset?: number;
    readonly limit?: number;
}
export interface MemoryRecallResult {
    readonly text: string;
    readonly total: number;
    readonly page: number;
    readonly totalPages: number;
    readonly sourceSeqs: readonly number[];
}
/** Scope memory by its entire provenance, never by the OM event's own seq. */
export declare function scopeMemoryLedger(ledger: MemoryLedger, lineageSeqs?: readonly number[]): MemoryLedger;
/** Resolve OM commands without indexing unrelated transcript/file bodies. */
export declare function recallMemory(session: MemoryRecallSession, query: string, params: MemoryRecallParams, renderSource: (seq: number) => string | undefined): MemoryRecallResult | undefined;
/** Add bounded reverse provenance links to raw #N and ranked recall pages. */
export declare function relatedMemory(ledger: MemoryLedger, seqs: ReadonlySet<number>, maxChars?: number): string;
