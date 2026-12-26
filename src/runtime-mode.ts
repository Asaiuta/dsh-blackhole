/** One persisted selection shared by every engine and recall registry in a host. */
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const COMPACTION_MODES = ['native', 'blackhole', 'ledger', 'index'] as const
export type CompactionMode = typeof COMPACTION_MODES[number]
export const RUNTIME_MODE_FILE = 'compaction-mode.json'

export interface BlackholeModeController {
  getMode(): CompactionMode
  setMode(mode: CompactionMode): void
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
  mkdirSync(directory, { recursive: true })
  const destination = join(directory, RUNTIME_MODE_FILE)
  const temporary = `${destination}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, `${JSON.stringify({ version: 1, mode })}\n`, 'utf8')
    renameSync(temporary, destination)
  } finally {
    rmSync(temporary, { force: true })
  }
}

class ModeStore implements BlackholeModeController {
  private mode: CompactionMode
  private readonly listeners = new Set<(mode: CompactionMode) => void>()

  constructor(private readonly directory: string) {
    this.mode = loadMode(directory)
  }

  getMode(): CompactionMode { return this.mode }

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
const registryKey = Symbol.for('dsh-blackhole.compaction-mode.v1')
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
