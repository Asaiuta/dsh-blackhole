import type { MemoryTokenTotals } from './types.ts'

/** Missing cache counters mean unreported, not a measured zero. */
export function addMemoryTokens(total: MemoryTokenTotals, usage: Partial<MemoryTokenTotals>): void {
  total.inputTokens += usage.inputTokens ?? 0
  total.outputTokens += usage.outputTokens ?? 0
  for (const key of ['cacheReadTokens', 'cacheWriteTokens'] as const) {
    if (usage[key] !== undefined) total[key] = (total[key] ?? 0) + usage[key]
  }
}
