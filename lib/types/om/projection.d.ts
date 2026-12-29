import type { MemoryLedger, MemoryProjection } from './types.ts';
export declare const MEMORY_START = "<!-- dsh-blackhole:om:v2:start -->";
export declare const MEMORY_END = "<!-- dsh-blackhole:om:v2:end -->";
/** Render complete source-addressed lines within one total, deterministic token cap. */
export declare function renderMemoryProjection(ledger: MemoryLedger, options: {
    maxTokens: number;
    sourceSeqs?: ReadonlySet<number>;
}): MemoryProjection;
/** Remove complete OM-owned regions only; other checkpoint sections stay byte-for-byte intact. */
export declare function stripMemoryProjection(text: string): string;
