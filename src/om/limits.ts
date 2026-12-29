/** Browser-safe bounds shared by settings controls, YAML, and HTTP validation. */
export const MEMORY_NUMBER_LIMITS = {
  observeAfterTokens: { min: 1, max: 1_000_000, initial: 8192 },
  reflectAfterTokens: { min: 1, max: 1_000_000, initial: 32768 },
  chunkMaxTokens: { min: 256, max: 131_072, initial: 16384 },
  projectionMaxTokens: { min: 128, max: 65_536, initial: 2048 },
  poolMaxTokens: { min: 256, max: 1_000_000, initial: 16384 },
  timeoutMs: { min: 100, max: 120_000, initial: 30_000 },
  retryDelayMs: { min: 0, max: 3_600_000, initial: 30_000 },
  maxBatchesPerRun: { min: 1, max: 8, initial: 2 },
} as const
export type MemoryNumber = keyof typeof MEMORY_NUMBER_LIMITS
export const MEMORY_MODEL_OUTPUT = { min: 1, max: 65_536, initial: 2048 } as const
export const MEMORY_MAX_FALLBACKS = 4

export const MEMORY_NUMBER_KEYS = Object.keys(MEMORY_NUMBER_LIMITS) as MemoryNumber[]
export const MEMORY_NUMBER_DEFAULTS = Object.fromEntries(
  MEMORY_NUMBER_KEYS.map(key => [key, MEMORY_NUMBER_LIMITS[key].initial]),
) as Record<MemoryNumber, number>
