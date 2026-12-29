/** Canonical shared OM override; null outside this object means inherit engine YAML. */
import { MEMORY_MAX_FALLBACKS, MEMORY_NUMBER_DEFAULTS } from './limits.ts'
import { resolveMemoryConfig } from './config.ts'
import type { MemoryConfig, MemoryModel, ResolvedMemoryConfig } from './types.ts'

export interface MemorySettings {
  readonly enabled: boolean
  readonly model: MemoryModel | null
  readonly observerModel: MemoryModel | null
  readonly reflectorModel: MemoryModel | null
  readonly dropperModel: MemoryModel | null
  readonly fallbackModels: readonly MemoryModel[]
  readonly observeAfterTokens: number
  readonly reflectAfterTokens: number
  readonly chunkMaxTokens: number
  readonly projectionMaxTokens: number
  readonly poolMaxTokens: number
  readonly timeoutMs: number
  readonly retryDelayMs: number
  readonly maxBatchesPerRun: number
  readonly subagents: boolean
}

const defaults = {
  enabled: false, model: null, observerModel: null, reflectorModel: null, dropperModel: null,
  fallbackModels: [], subagents: false, ...MEMORY_NUMBER_DEFAULTS,
}
const keys = Object.keys(defaults)
const modelKeys = ['model', 'observerModel', 'reflectorModel', 'dropperModel'] as const

/** Full HTTP/persistence contract, sharing bounds and candidate rules with YAML. */
export function normalizeMemorySettings(value: unknown): MemorySettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('memory settings must be a JSON object')
  const raw = value as Record<string, unknown>
  if (Object.keys(raw).length !== keys.length || keys.some(key => !Object.hasOwn(raw, key))
    || Object.keys(raw).some(key => !keys.includes(key))) throw new Error(`memory settings must contain only ${keys.join(', ')}`)
  for (const key of keys) {
    if (modelKeys.includes(key as typeof modelKeys[number]) || key === 'fallbackModels') continue
    const expected = key === 'enabled' || key === 'subagents' ? 'boolean' : 'number'
    if (typeof raw[key] !== expected) throw new Error(`memory.${key} must be a ${expected}`)
  }
  const model = (input: unknown): MemoryModel => {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('memory model must be a provider/model/maxTokens object')
    const route = input as Record<string, unknown>
    if (!Object.hasOwn(route, 'provider') || !Object.hasOwn(route, 'model')
      || Object.keys(route).some(key => !['provider', 'model', 'maxTokens'].includes(key))
      || (Object.hasOwn(route, 'maxTokens') && typeof route.maxTokens !== 'number')) {
      throw new Error('memory model must contain only provider, model and optional maxTokens')
    }
    const resolved = resolveMemoryConfig({ model: route as unknown as MemoryConfig['model'] })
    return resolved.models.observer[0]!
  }
  const routes = Object.fromEntries(modelKeys.map(key => [key, raw[key] === null ? null : model(raw[key])]))
  if (!Array.isArray(raw.fallbackModels) || raw.fallbackModels.length > MEMORY_MAX_FALLBACKS) throw new Error('memory.fallbackModels must contain at most four models')
  const fallbackModels = Object.freeze(raw.fallbackModels.map(model))
  const result = { ...raw, ...routes, fallbackModels } as unknown as MemorySettings
  // Candidate deduplication and the enabled/explicit-model invariant stay in one resolver.
  resolveMemorySettings(result)
  return Object.freeze(result)
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = normalizeMemorySettings(defaults)

/** Convert a canonical immutable snapshot into the worker's immutable config. */
export function resolveMemorySettings(settings: MemorySettings): ResolvedMemoryConfig {
  return resolveMemoryConfig({ ...settings, fallbackModels: [...settings.fallbackModels] })
}

/** Each preset retains its original YAML until a host override is saved. */
export function memorySettingsFromConfig(config: MemoryConfig | null | undefined): MemorySettings {
  resolveMemoryConfig(config ?? {})
  return normalizeMemorySettings({ ...defaults, ...Object.fromEntries(Object.entries(config ?? {}).filter(([, value]) => value !== undefined)) })
}
