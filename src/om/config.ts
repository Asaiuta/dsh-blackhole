/** Explicit worker settings; no implicit conversation-model fallback. */
import z from '@deepseek-ai/schemastery'
import { MEMORY_NUMBER_LIMITS, MEMORY_MODEL_OUTPUT, MEMORY_MAX_FALLBACKS } from './limits.ts'
import type { MemoryNumber } from './limits.ts'
import type { MemoryConfig, MemoryModel, MemoryModelConfig, MemoryStage, ResolvedMemoryConfig } from './types.ts'

const numberSchema = ({ min, max }: { min: number; max: number }) => z.number().step(1).min(min).max(max)
const modelSchema = z.object({ provider: z.string().required(), model: z.string().required(), maxTokens: numberSchema(MEMORY_MODEL_OUTPUT) })
// Schemastery objects materialize absent children; null prevents half-model defaults.
const optionalModelSchema = z.union([z.const(null), modelSchema]).default(null)
const memoryObjectSchema = z.object({
  enabled: z.boolean(), model: optionalModelSchema, observerModel: optionalModelSchema,
  reflectorModel: optionalModelSchema, dropperModel: optionalModelSchema,
  fallbackModels: z.array(modelSchema),
  observeAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.observeAfterTokens),
  reflectAfterTokens: numberSchema(MEMORY_NUMBER_LIMITS.reflectAfterTokens),
  chunkMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.chunkMaxTokens),
  projectionMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.projectionMaxTokens),
  poolMaxTokens: numberSchema(MEMORY_NUMBER_LIMITS.poolMaxTokens),
  timeoutMs: numberSchema(MEMORY_NUMBER_LIMITS.timeoutMs),
  retryDelayMs: numberSchema(MEMORY_NUMBER_LIMITS.retryDelayMs),
  maxBatchesPerRun: numberSchema(MEMORY_NUMBER_LIMITS.maxBatchesPerRun), subagents: z.boolean(),
})

export const MemoryConfigSchema = z.union([z.const(null), memoryObjectSchema]).default(null)

export function resolveMemoryConfig(config: MemoryConfig | null = {}): ResolvedMemoryConfig {
  if (config === null) config = {}
  if (typeof config !== 'object' || config === null || Array.isArray(config)) throw new Error('memory must be an object')
  const allowed = new Set(Object.keys(memoryObjectSchema.dict))
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`unknown memory setting: ${key}`)
  const integer = (name: string, value: number | undefined, fallback: number, min: number, max: number): number => {
    const result = value ?? fallback
    if (!Number.isSafeInteger(result) || result < min || result > max) throw new Error(`memory.${name} must be an integer between ${min} and ${max}`)
    return result
  }
  const setting = (key: MemoryNumber): number => {
    const { initial, min, max } = MEMORY_NUMBER_LIMITS[key]
    return integer(key, config[key], initial, min, max)
  }
  const boolean = (name: string, value: boolean | undefined, fallback: boolean): boolean => {
    if (value !== undefined && typeof value !== 'boolean') throw new Error(`memory.${name} must be a boolean`)
    return value ?? fallback
  }
  const route = (value: MemoryModelConfig): MemoryModel => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)
      || Object.keys(value).some(key => !['provider', 'model', 'maxTokens'].includes(key))) throw new Error('memory model must contain only provider, model and maxTokens')
    if (typeof value.provider !== 'string' || !value.provider.trim() || value.provider.trim().length > 256
      || typeof value.model !== 'string' || !value.model.trim() || value.model.trim().length > 256) throw new Error('memory model provider and model must be non-empty identifiers of at most 256 characters')
    return Object.freeze({ provider: value.provider.trim(), model: value.model.trim(), maxTokens: integer('model.maxTokens', value.maxTokens, MEMORY_MODEL_OUTPUT.initial, MEMORY_MODEL_OUTPUT.min, MEMORY_MODEL_OUTPUT.max) })
  }
  if (config.fallbackModels !== undefined && (!Array.isArray(config.fallbackModels) || config.fallbackModels.length > MEMORY_MAX_FALLBACKS)) throw new Error('memory.fallbackModels must contain at most four models')
  const shared = config.model == null ? [] : [route(config.model)]
  const fallbacks = (config.fallbackModels ?? []).map(route)
  const models = Object.fromEntries((['observer', 'reflector', 'dropper'] as MemoryStage[]).map(stage => {
    const primary = config[`${stage}Model`]
    const candidates = [...(primary == null ? [] : [route(primary)]), ...shared, ...fallbacks]
    const seen = new Set<string>()
    const unique = candidates.filter(model => {
      const key = `${model.provider}\0${model.model}`
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    return [stage, Object.freeze(unique)]
  })) as Record<MemoryStage, readonly MemoryModel[]>
  const enabled = boolean('enabled', config.enabled, false)
  if (enabled && models.observer.length === 0) throw new Error('enabled memory requires an explicit model or observerModel')
  return Object.freeze({
    enabled, models: Object.freeze(models),
    observeAfterTokens: setting('observeAfterTokens'),
    reflectAfterTokens: setting('reflectAfterTokens'),
    chunkMaxTokens: setting('chunkMaxTokens'),
    projectionMaxTokens: setting('projectionMaxTokens'),
    poolMaxTokens: setting('poolMaxTokens'),
    timeoutMs: setting('timeoutMs'),
    retryDelayMs: setting('retryDelayMs'),
    maxBatchesPerRun: setting('maxBatchesPerRun'),
    subagents: boolean('subagents', config.subagents, false),
  })
}
