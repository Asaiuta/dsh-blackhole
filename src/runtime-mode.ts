/** One persisted selection shared by every engine and recall registry in a host. */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { normalizeMemorySettings } from './om/settings.ts'
import type { MemorySettings } from './om/settings.ts'

export const COMPACTION_MODES = ['native', 'blackhole', 'ledger', 'index'] as const
export type CompactionMode = typeof COMPACTION_MODES[number]
export const RUNTIME_MODE_FILE = 'compaction-mode.json'
export const RUNTIME_SETTINGS_FILE = 'compaction-settings.json'
export const RUNTIME_MEMORY_SETTINGS_FILE = 'memory-settings.json'

export interface SummaryModelSettings {
  readonly provider: string
  readonly model: string
  readonly maxTokens: number
}

export interface CompactionSettings {
  readonly roundInterval: number
  readonly retainRounds: number
  /** Null keeps each engine's official summary target and model policies. */
  readonly summaryModel: SummaryModelSettings | null
}

export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = Object.freeze({
  roundInterval: 0,
  retainRounds: 1,
  summaryModel: null,
})

/** Validate persisted state and HTTP input through the same strict contract. */
export function normalizeCompactionSettings(value: unknown): CompactionSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('settings must be a JSON object')
  }
  const settings = value as Record<string, unknown>
  if (Object.keys(settings).length !== 3
    || Object.keys(settings).some(key => !['roundInterval', 'retainRounds', 'summaryModel'].includes(key))) {
    throw new Error('settings must contain only roundInterval, retainRounds and summaryModel')
  }
  const integer = (name: string, input: unknown, minimum: number, maximum: number): number => {
    if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < minimum || input > maximum) {
      throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
    }
    return input
  }
  const roundInterval = integer('roundInterval', settings.roundInterval, 0, 10_000)
  const retainRounds = integer('retainRounds', settings.retainRounds, 0, 10_000)
  let summaryModel: SummaryModelSettings | null = null
  if (settings.summaryModel !== null) {
    const raw = settings.summaryModel
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new Error('summaryModel must be null or a provider/model/maxTokens object')
    }
    const route = raw as Record<string, unknown>
    if (Object.keys(route).length !== 3
      || Object.keys(route).some(key => !['provider', 'model', 'maxTokens'].includes(key))) {
      throw new Error('summaryModel must contain only provider, model and maxTokens')
    }
    const identifier = (name: string, input: unknown): string => {
      if (typeof input !== 'string' || !input.trim() || input.trim().length > 256) {
        throw new Error(`${name} must be a non-empty identifier of at most 256 characters`)
      }
      return input.trim()
    }
    summaryModel = Object.freeze({
      provider: identifier('summaryModel.provider', route.provider),
      model: identifier('summaryModel.model', route.model),
      maxTokens: integer('summaryModel.maxTokens', route.maxTokens, 1, 1_000_000),
    })
  }
  return Object.freeze({ roundInterval, retainRounds, summaryModel })
}

export interface BlackholeModeController {
  getMode(): CompactionMode
  setMode(mode: CompactionMode): void
  /** Null means that each engine still uses its own configured defaults. */
  getSettings(): CompactionSettings | null
  setSettings(settings: CompactionSettings | null): void
  getMemorySettings(): MemorySettings | null
  setMemorySettings(settings: MemorySettings | null): void
  /** Reports the override immediately; listeners participate in switch rollback. */
  subscribeMemory(listener: (settings: MemorySettings | null) => void): () => void
  /** Immediately reports the current mode, then reports successful switches. */
  subscribe(listener: (mode: CompactionMode) => void): () => void
}

export function isCompactionMode(value: unknown): value is CompactionMode {
  return typeof value === 'string' && (COMPACTION_MODES as readonly string[]).includes(value)
}

export function resolveModeDirectory(stateDir?: string): string {
  const directory = stateDir?.trim() || join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'plugins', 'dsh-blackhole', 'state')
  return resolve(directory.replace(/^~(?=[/\\]|$)/, homedir()))
}

function loadMode(directory: string): CompactionMode {
  try {
    const value = JSON.parse(readFileSync(join(directory, RUNTIME_MODE_FILE), 'utf8'))
    if (value?.version === 1 && isCompactionMode(value.mode)) return value.mode
  } catch { /* A missing or invalid selection uses the official engine. */ }
  // The previous runtime-mode.json described a different routing model. It
  // must not silently opt an upgraded installation into local compilation.
  return 'native'
}

function saveMode(directory: string, mode: CompactionMode): void {
  saveJson(directory, RUNTIME_MODE_FILE, { version: 1, mode })
}

function loadSettings(directory: string): CompactionSettings | null {
  try {
    const value = JSON.parse(readFileSync(join(directory, RUNTIME_SETTINGS_FILE), 'utf8'))
    if (value?.version === 1 && value.settings !== null) return normalizeCompactionSettings(value.settings)
  } catch { /* Missing or invalid overrides keep each engine's configuration. */ }
  return null
}

function loadMemorySettings(directory: string): MemorySettings | null {
  try {
    const value = JSON.parse(readFileSync(join(directory, RUNTIME_MEMORY_SETTINGS_FILE), 'utf8'))
    if (value?.version === 1 && value.settings !== null) return normalizeMemorySettings(value.settings)
  } catch { /* Invalid overrides never enable memory or borrow the conversation model. */ }
  return null
}

function saveJson(directory: string, filename: string, value: unknown): void {
  mkdirSync(directory, { recursive: true })
  const destination = join(directory, filename)
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, 'utf8')
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}

class ModeStore implements BlackholeModeController {
  private mode: CompactionMode
  private settings: CompactionSettings | null
  private memorySettings: MemorySettings | null
  private switchingMemory = false
  private readonly memoryListeners = new Set<(settings: MemorySettings | null) => void>()
  private readonly listeners = new Set<(mode: CompactionMode) => void>()

  constructor(private readonly directory: string) {
    this.mode = loadMode(directory)
    this.settings = loadSettings(directory)
    this.memorySettings = loadMemorySettings(directory)
  }

  getMode(): CompactionMode { return this.mode }

  getSettings(): CompactionSettings | null { return this.settings }

  setSettings(settings: CompactionSettings | null): void {
    const next = settings === null ? null : normalizeCompactionSettings(settings)
    if (JSON.stringify(next) === JSON.stringify(this.settings)) return
    // Persist before publishing; a failed save leaves every engine on the old snapshot.
    saveJson(this.directory, RUNTIME_SETTINGS_FILE, { version: 1, settings: next })
    this.settings = next
  }

  getMemorySettings(): MemorySettings | null { return this.memorySettings }

  setMemorySettings(settings: MemorySettings | null): void {
    if (this.switchingMemory) throw new Error('memory settings switch cannot reenter')
    const next = settings === null ? null : normalizeMemorySettings(settings)
    if (JSON.stringify(next) === JSON.stringify(this.memorySettings)) return
    const previous = this.memorySettings
    const notified: Array<(settings: MemorySettings | null) => void> = []
    this.switchingMemory = true
    try {
      // Tool registration is synchronous and fallible. Stage it before the disk
      // commit, then publish only after every engine and registry accepted it.
      for (const listener of this.memoryListeners) {
        notified.push(listener)
        listener(next)
      }
      saveJson(this.directory, RUNTIME_MEMORY_SETTINGS_FILE, { version: 1, settings: next })
      this.memorySettings = next
    } catch (error) {
      const failures: unknown[] = [error]
      for (const listener of notified.reverse()) {
        try { listener(previous) } catch (rollbackError) { failures.push(rollbackError) }
      }
      throw failures.length === 1 ? error : new AggregateError(failures, 'memory settings switch could not be rolled back')
    } finally {
      this.switchingMemory = false
    }
  }

  subscribeMemory(listener: (settings: MemorySettings | null) => void): () => void {
    listener(this.memorySettings)
    this.memoryListeners.add(listener)
    return () => { this.memoryListeners.delete(listener) }
  }

  setMode(mode: CompactionMode): void {
    if (!isCompactionMode(mode)) throw new Error(`invalid compaction mode: ${String(mode)}`)
    if (mode === this.mode) return
    const previous = this.mode
    const notified: Array<(mode: CompactionMode) => void> = []
    try {
      // Recall registration is part of the switch. A registry collision or a
      // persistence failure must not leave the UI claiming a different mode.
      for (const listener of this.listeners) {
        notified.push(listener)
        listener(mode)
      }
      saveMode(this.directory, mode)
    } catch (error) {
      const failures: unknown[] = [error]
      for (const listener of notified.reverse()) {
        try { listener(previous) } catch (rollbackError) { failures.push(rollbackError) }
      }
      throw failures.length === 1 ? error : new AggregateError(failures, 'compaction mode switch could not be rolled back')
    }
    this.mode = mode
  }

  subscribe(listener: (mode: CompactionMode) => void): () => void {
    listener(this.mode)
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
}

// Entry points are bundled separately. A module-local map would split the
// settings routes, host plane and preset engines into different controllers.
const registryKey = Symbol.for('dsh-blackhole.compaction-mode.v3')
const processState = globalThis as typeof globalThis & {
  [registryKey]?: Map<string, BlackholeModeController>
}
const stores = processState[registryKey] ??= new Map<string, BlackholeModeController>()

export function getModeController(stateDir?: string): BlackholeModeController {
  const directory = resolveModeDirectory(stateDir)
  const key = process.platform === 'win32' ? directory.toLowerCase() : directory
  let controller = stores.get(key)
  if (controller === undefined) {
    controller = new ModeStore(directory)
    stores.set(key, controller)
  }
  return controller
}
