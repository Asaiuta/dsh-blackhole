import type { MemoryTokenTotals } from './types.ts';
/** Missing cache counters mean unreported, not a measured zero. */
export declare function addMemoryTokens(total: MemoryTokenTotals, usage: Partial<MemoryTokenTotals>): void;
