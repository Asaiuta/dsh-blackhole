/** Pure conversions between persisted settings and editable form values. */
import { MEMORY_MODEL_OUTPUT, MEMORY_MAX_FALLBACKS, MEMORY_NUMBER_KEYS, MEMORY_NUMBER_LIMITS } from '../om/limits.ts'
import type { MemoryNumber } from '../om/limits.ts'
import type { MemorySettings } from '../om/settings.ts'
import type { ModeState } from '../routes.ts'

export interface SettingsDraft {
  roundInterval: string
  retainRounds: string
  summaryMode: 'inherit' | 'custom'
  provider: string
  model: string
  maxTokens: string
}

export function settingsDraft(state: ModeState): SettingsDraft {
  const summary = state.settings.summaryModel
  return {
    roundInterval: String(state.settings.roundInterval),
    retainRounds: String(state.settings.retainRounds),
    summaryMode: summary === null ? 'inherit' : 'custom',
    provider: summary?.provider ?? '',
    model: summary?.model ?? '',
    maxTokens: summary === null ? '' : String(summary.maxTokens),
  }
}

function integer(text: string, label: string, min: number, max: number): number {
  const value = Number(text)
  if (text.trim() === '' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${label}必须是 ${min}–${max} 的整数`)
  }
  return value
}

export function draftSettings(draft: SettingsDraft): ModeState['settings'] {
  const roundInterval = integer(draft.roundInterval, '压缩间隔', 0, 10_000)
  const retainRounds = integer(draft.retainRounds, '保留轮数', 0, 10_000)
  if (draft.summaryMode === 'inherit') return { roundInterval, retainRounds, summaryModel: null }
  const provider = draft.provider.trim()
  const model = draft.model.trim()
  if (!provider || provider.length > 256) throw new Error('提供方标识须为 1–256 个字符')
  if (!model || model.length > 256) throw new Error('模型 ID 须为 1–256 个字符')
  const maxTokens = integer(draft.maxTokens, '摘要输出上限', 1, 1_000_000)
  return { roundInterval, retainRounds, summaryModel: { provider, model, maxTokens } }
}

export interface MemoryModelDraft {
  use: boolean
  provider: string
  model: string
  maxTokens: string
}

const memoryNumberLabels: Record<MemoryNumber, string> = {
  observeAfterTokens: '提取间隔（tokens）',
  reflectAfterTokens: '整理间隔（tokens）',
  chunkMaxTokens: '每批输入上限（tokens）',
  projectionMaxTokens: '上下文中的记忆上限（tokens）',
  poolMaxTokens: '清理阈值（tokens）',
  timeoutMs: '每阶段超时（毫秒）',
  retryDelayMs: '重试间隔（毫秒）',
  maxBatchesPerRun: '单次提取批数上限',
}
export const MEMORY_NUMBERS = MEMORY_NUMBER_KEYS.map(key => ({ key, label: memoryNumberLabels[key], ...MEMORY_NUMBER_LIMITS[key] }))

type MemoryModelKey = 'model' | 'observerModel' | 'reflectorModel' | 'dropperModel'
export interface MemoryDraft {
  enabled: boolean
  subagents: boolean
  models: Record<MemoryModelKey, MemoryModelDraft>
  fallbackModels: MemoryModelDraft[]
  numbers: Record<MemoryNumber, string>
}

export function memoryModelDraft(route: MemorySettings['model']): MemoryModelDraft {
  return { use: route !== null, provider: route?.provider ?? '', model: route?.model ?? '', maxTokens: String(route?.maxTokens ?? MEMORY_MODEL_OUTPUT.initial) }
}

export function memorySettingsDraft(settings: MemorySettings): MemoryDraft {
  return {
    enabled: settings.enabled,
    subagents: settings.subagents,
    models: {
      model: memoryModelDraft(settings.model), observerModel: memoryModelDraft(settings.observerModel),
      reflectorModel: memoryModelDraft(settings.reflectorModel), dropperModel: memoryModelDraft(settings.dropperModel),
    },
    fallbackModels: settings.fallbackModels.map(memoryModelDraft),
    numbers: Object.fromEntries(MEMORY_NUMBERS.map(({ key }) => [key, String(settings[key])])) as MemoryDraft['numbers'],
  }
}

export function draftMemorySettings(draft: MemoryDraft): MemorySettings {
  const model = (route: MemoryModelDraft, label: string): MemorySettings['model'] => {
    if (!route.use) return null
    const provider = route.provider.trim(), id = route.model.trim()
    if (!provider || provider.length > 256) throw new Error(`${label}的提供方标识须为 1–256 个字符`)
    if (!id || id.length > 256) throw new Error(`${label}的模型 ID 须为 1–256 个字符`)
    return { provider, model: id, maxTokens: integer(route.maxTokens, `${label}输出上限`, MEMORY_MODEL_OUTPUT.min, MEMORY_MODEL_OUTPUT.max) }
  }
  const shared = model(draft.models.model, '记忆模型')
  const observer = model(draft.models.observerModel, '提取记忆模型')
  const reflector = model(draft.models.reflectorModel, '整理记忆模型')
  const dropper = model(draft.models.dropperModel, '清理记忆模型')
  const fallbackModels = draft.fallbackModels.map((route, index) => model({ ...route, use: true }, `备用模型 ${index + 1}`)!)
  if (fallbackModels.length > MEMORY_MAX_FALLBACKS) throw new Error('最多配置 4 个备用模型')
  if (draft.enabled && shared === null && observer === null && fallbackModels.length === 0) {
    throw new Error('请先选择记忆模型，或在高级模型设置中指定提取模型或备用模型。')
  }
  const numbers = Object.fromEntries(MEMORY_NUMBERS.map(({ key, label, min, max }) => [key, integer(draft.numbers[key], label, min, max)])) as Pick<MemorySettings, MemoryNumber>
  return {
    enabled: draft.enabled, subagents: draft.subagents, model: shared, observerModel: observer,
    reflectorModel: reflector, dropperModel: dropper, fallbackModels, ...numbers,
  }
}
