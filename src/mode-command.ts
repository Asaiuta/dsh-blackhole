/**
 * Optional DSH human-command adapter for runtime compaction-mode switching.
 *
 * `/blackhole-mode` flips the routing engine's runtime state — the fallback
 * chain and the remote Responses gate — and persists the switch as a small
 * JSON file in the plugin's own state dir, so it survives DSH restarts.
 * `/blackhole-mode reset` clears the override and returns to the config
 * defaults. The durable default still lives in the profile config
 * (`fallbackMode` / `endpoints`); the override file only carries the deltas
 * the user applied at runtime, and plugins never write the host's profile
 * YAML.
 *
 * All human-facing strings are Simplified Chinese to match the desktop UI;
 * mode tokens (`instant` / `llm` / `remote` …) stay as literal command
 * syntax. Model-facing strings elsewhere (tool descriptions, checkpoint
 * content) remain English.
 *
 * @module dsh-blackhole/mode-command
 */

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CHECKPOINT_FORMATS } from './config.ts'
import type { CheckpointFormat, CompactionFallbackMode } from './config.ts'

/** Runtime mutability seam over the routing engine's switchable state. */
export interface BlackholeModeController {
  /** Current fallback chain mode. */
  getFallbackMode(): CompactionFallbackMode
  /** Fallback chain mode resolved from the plugin config (no override). */
  getFallbackModeDefault(): CompactionFallbackMode
  setFallbackMode(mode: CompactionFallbackMode): void
  /** Whether remote Responses compaction attempts are currently enabled. */
  isRemoteEnabled(): boolean
  /** Remote gate resolved from the plugin config (no override). */
  isRemoteEnabledDefault(): boolean
  setRemoteEnabled(enabled: boolean): void
  /** Checkpoint body format currently in effect for `sessionId` (or globally). */
  getFormat(sessionId?: string): CheckpointFormat
  /** Checkpoint format resolved from the plugin config (no override). */
  getFormatDefault(): CheckpointFormat
  /**
   * Switch the checkpoint body format. With `sessionId`, only that session is
   * overridden; without it, the global default. `undefined` format clears the
   * override (global reset or a single session's override).
   */
  setFormat(format: CheckpointFormat | undefined, sessionId?: string): void
  /**
   * Sessions that currently carry an explicit format override. A map, not a
   * formatted string: the command renders it for humans and the settings page
   * renders it as rows, from the same source.
   */
  listSessionFormats(): Record<string, CheckpointFormat>
  /** Drop the persisted override and restore the config defaults. */
  resetRuntimeMode(): void
  /** One-line summary of the configured remote endpoints. */
  describeEndpoints(): string
}

export type ModeCommandResult =
  | { readonly kind: 'success'; readonly text?: string }
  | { readonly kind: 'error'; readonly text: string }

export interface ModeCommandInvocation {
  readonly rawInput: string
  /**
   * Present when the host dispatches the command from an agent turn. Used to
   * resolve the session id for a per-session format override.
   */
  readonly agent?: { readonly session?: { readonly id?: string } }
}

export interface ModeCommandDefinition {
  readonly name: string
  readonly description: string
  readonly input?: { readonly hint: string }
  readonly handler: (invocation: ModeCommandInvocation) => ModeCommandResult | Promise<ModeCommandResult>
}

/** Structural shape of the optional dsh-commands service for this command. */
export interface ModeCommandRegistry {
  register: (definition: ModeCommandDefinition) => (() => void) | void
}

export const MODE_COMMAND_NAME = 'blackhole-mode'

const FALLBACK_MODES: readonly CompactionFallbackMode[] = ['instant', 'instant-then-llm', 'llm']

const MODE_DESCRIPTIONS: Readonly<Record<CompactionFallbackMode, string>> = {
  instant: '本地确定性 VCC 编译器（零模型调用，(seq N) 回读指针）',
  'instant-then-llm': '先本地编译，仅当编译器也失败时改用原生 LLM 摘要',
  llm: '原生单次 LLM 摘要（官方 dsh-compaction-basic 行为）',
}

const FORMAT_DESCRIPTIONS: Readonly<Record<CheckpointFormat, string>> = {
  blackhole: 'VCC 编译条目 +(seq N) 回读指针（保留散文，丢字面路径）',
  ledger: '逐字原子台账 P/F/C + 写入时间线（保留路径与失败行，无散文）',
  index: '每条工具结果一行 #seq 地址 + 逐字诊断 + 用户要求（无散文，全可回查）',
}

const USAGE =
  '用法：[instant | instant-then-llm | llm | remote [on | off] | format [blackhole | ledger | index | default] [session] | reset]'

export type ModeCommandAction =
  | { readonly action: 'status' }
  | { readonly action: 'mode'; readonly mode: CompactionFallbackMode }
  | { readonly action: 'remote'; readonly enabled?: boolean }
  | {
      readonly action: 'format'
      /** Omitted = report only. `undefined` with `session` = clear that session's override. */
      readonly format?: CheckpointFormat
      /** Apply the switch to the current session only. */
      readonly session: boolean
      /** Explicit "back to default" request. */
      readonly reset: boolean
    }
  | { readonly action: 'reset' }
  | { readonly action: 'invalid'; readonly message: string }

/** Parse `/blackhole-mode`'s free-form argument. */
export function parseModeCommandInput(rawInput: string): ModeCommandAction {
  const input = rawInput.trim().toLowerCase()
  if (input.length === 0) return { action: 'status' }
  if ((FALLBACK_MODES as readonly string[]).includes(input)) {
    return { action: 'mode', mode: input as CompactionFallbackMode }
  }
  if (input === 'reset') return { action: 'reset' }
  if (input === 'format' || input.startsWith('format ')) {
    const rest = input.slice('format'.length).trim()
    if (rest.length === 0) return { action: 'format', session: false, reset: false }
    const parts = rest.split(/\s+/)
    const head = parts[0] ?? ''
    const tail = parts.slice(1)
    const session = tail.includes('session')
    const unknown = tail.filter((token) => token !== 'session')
    if (unknown.length > 0) {
      return {
        action: 'invalid',
        message: `"format ${rest}" 含未知参数 ${JSON.stringify(unknown.join(' '))}；只支持末尾加 "session"`,
      }
    }
    if (head === 'default' || head === 'reset' || head === 'auto') {
      return { action: 'format', session, reset: true }
    }
    if ((CHECKPOINT_FORMATS as readonly string[]).includes(head)) {
      return { action: 'format', format: head as CheckpointFormat, session, reset: false }
    }
    return {
      action: 'invalid',
      message: `未知格式 ${JSON.stringify(head)}；请用 ${CHECKPOINT_FORMATS.map((format) => `"format ${format}"`).join('、')}`,
    }
  }
  if (input === 'remote' || input.startsWith('remote ')) {
    const argument = input.slice('remote'.length).trim()
    if (argument.length === 0) return { action: 'remote' }
    if (argument === 'on') return { action: 'remote', enabled: true }
    if (argument === 'off') return { action: 'remote', enabled: false }
    return {
      action: 'invalid',
      message: `"remote ${argument}" 不是合法取值；请用 "remote on" 或 "remote off"`,
    }
  }
  return {
    action: 'invalid',
    message: `未知模式 ${JSON.stringify(rawInput.trim())}；${USAGE}`,
  }
}

// ── sticky runtime override (persisted beside the remote-history state) ────

/** The persisted runtime switch deltas. */
export interface RuntimeModeOverride {
  fallbackMode?: CompactionFallbackMode
  remoteEnabled?: boolean
  /** Global checkpoint format override. */
  format?: CheckpointFormat
  /** Per-session format overrides, keyed by session id. */
  sessionFormats?: Record<string, CheckpointFormat>
  savedAt?: string
}

/** File name of the persisted override inside the plugin state dir. */
export const RUNTIME_MODE_FILE = 'runtime-mode.json'

/** Absolute path of the persisted override inside `dir`. */
export function runtimeModeFilePath(dir: string): string {
  return join(dir, RUNTIME_MODE_FILE)
}

/**
 * Read the persisted override; a missing or unreadable file, or a file with
 * no valid fields (corrupt, wrong types), yields `undefined` so a broken
 * artifact can never wedge the engine.
 */
export function loadRuntimeModeOverride(dir: string | undefined): RuntimeModeOverride | undefined {
  if (dir === undefined || dir.length === 0) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(runtimeModeFilePath(dir), 'utf8'))
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const record = parsed as Record<string, unknown>
  const override: RuntimeModeOverride = {}
  const mode = record.fallbackMode
  if (typeof mode === 'string' && (FALLBACK_MODES as readonly string[]).includes(mode)) {
    override.fallbackMode = mode as CompactionFallbackMode
  }
  if (typeof record.remoteEnabled === 'boolean') override.remoteEnabled = record.remoteEnabled
  const format = record.format
  if (typeof format === 'string' && (CHECKPOINT_FORMATS as readonly string[]).includes(format)) {
    override.format = format as CheckpointFormat
  }
  const sessionFormats = record.sessionFormats
  if (typeof sessionFormats === 'object' && sessionFormats !== null && !Array.isArray(sessionFormats)) {
    const parsed: Record<string, CheckpointFormat> = {}
    for (const [sessionId, value] of Object.entries(sessionFormats as Record<string, unknown>)) {
      if (typeof value === 'string' && (CHECKPOINT_FORMATS as readonly string[]).includes(value)) {
        parsed[sessionId] = value as CheckpointFormat
      }
    }
    if (Object.keys(parsed).length > 0) override.sessionFormats = parsed
  }
  if (typeof record.savedAt === 'string') override.savedAt = record.savedAt
  return override.fallbackMode === undefined
    && override.remoteEnabled === undefined
    && override.format === undefined
    && override.sessionFormats === undefined
    ? undefined
    : override
}

/** Persist the override best-effort; `false` means the caller should warn. */
export function saveRuntimeModeOverride(dir: string | undefined, override: RuntimeModeOverride): boolean {
  if (dir === undefined || dir.length === 0) return false
  try {
    // The state tree does not exist until the first remote compaction or the
    // first runtime switch — create it instead of failing the very first
    // `/blackhole-mode` write with ENOENT.
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      runtimeModeFilePath(dir),
      `${JSON.stringify({ savedAt: new Date().toISOString(), ...override }, null, 2)}\n`,
    )
    return true
  } catch {
    return false
  }
}

/** Remove the persisted override; `false` means the caller should warn. */
export function clearRuntimeModeOverride(dir: string | undefined): boolean {
  if (dir === undefined || dir.length === 0) return false
  try {
    rmSync(runtimeModeFilePath(dir), { force: true })
    return true
  } catch {
    return false
  }
}

function statusText(controller: BlackholeModeController, sessionId?: string): string {
  const mode = controller.getFallbackMode()
  const remote = controller.isRemoteEnabled() ? '已启用' : '已禁用'
  const modeOverride = mode !== controller.getFallbackModeDefault()
    ? `（运行时覆盖；配置默认：${controller.getFallbackModeDefault()}）`
    : ''
  const remoteOverride = controller.isRemoteEnabled() !== controller.isRemoteEnabledDefault()
    ? `（运行时覆盖；配置默认：${controller.isRemoteEnabledDefault() ? '已启用' : '已禁用'}）`
    : ''
  const format = controller.getFormat(sessionId)
  const formatDefault = controller.getFormatDefault()
  const formatOverride = format !== formatDefault
    ? `（运行时覆盖；配置默认：${formatDefault}）`
    : ''
  const sessions = Object.entries(controller.listSessionFormats())
    .map(([sessionId, format]) => `${sessionId.slice(0, 8)}=${format}`)
    .join(', ')
  const lines = [
    `回退链：${mode} — ${MODE_DESCRIPTIONS[mode]}${modeOverride}`,
    `远端 Responses 压缩：${remote}${remoteOverride}（${controller.describeEndpoints()}）`,
    `检查点格式：${format} — ${FORMAT_DESCRIPTIONS[format]}${formatOverride}`,
  ]
  if (sessions.length > 0) lines.push(`会话级格式覆盖：${sessions}`)
  lines.push(`切换对本 DSH 主目录持久生效；/blackhole-mode reset 恢复配置默认。${USAGE}`)
  return lines.join('\n')
}

/** Build the optional user-facing command definition. */
export function createModeCommand(controller: BlackholeModeController): ModeCommandDefinition {
  return {
    name: MODE_COMMAND_NAME,
    description: '查看或切换 dsh-blackhole 的压缩管线（运行时生效）。',
    input: { hint: '[instant | instant-then-llm | llm | remote [on | off] | format [blackhole | ledger | index | default] [session] | reset]' },
    handler: (invocation) => {
      const parsed = parseModeCommandInput(invocation.rawInput)
      const sessionId = invocation.agent?.session?.id
      switch (parsed.action) {
        case 'status':
          return { kind: 'success', text: statusText(controller, sessionId) }
        case 'mode': {
          controller.setFallbackMode(parsed.mode)
          return {
            kind: 'success',
            text: `回退链已切换为 ${parsed.mode} — ${MODE_DESCRIPTIONS[parsed.mode]}；覆盖跨 DSH 重启保留（/blackhole-mode reset 清除）。`,
          }
        }
        case 'format': {
          // Report-only.
          if (parsed.format === undefined && !parsed.reset) {
            const current = controller.getFormat(parsed.session ? sessionId : undefined)
            const scope = parsed.session && sessionId !== undefined ? `（本会话 ${sessionId.slice(0, 8)}）` : '（全局）'
            return {
              kind: 'success',
              text: `检查点格式${scope}：${current} — ${FORMAT_DESCRIPTIONS[current]}（可切 blackhole / ledger / index）。`,
            }
          }
          if (parsed.session) {
            if (sessionId === undefined) {
              return {
                kind: 'error',
                text: '当前会话没有可用的 session id，无法做会话级覆盖；去掉末尾的 "session" 可改全局。',
              }
            }
            controller.setFormat(parsed.reset ? undefined : parsed.format, sessionId)
            return {
              kind: 'success',
              text: parsed.reset
                ? `已清除本会话 ${sessionId.slice(0, 8)} 的格式覆盖；回到全局 ${controller.getFormat()}。`
                : `本会话 ${sessionId.slice(0, 8)} 的检查点格式已切换为 ${parsed.format} — ${FORMAT_DESCRIPTIONS[parsed.format as CheckpointFormat]}；下一次压缩生效，跨重启保留。`,
            }
          }
          controller.setFormat(parsed.reset ? undefined : parsed.format)
          return {
            kind: 'success',
            text: parsed.reset
              ? `已清除全局格式覆盖；回到配置默认 ${controller.getFormatDefault()}。`
              : `全局检查点格式已切换为 ${parsed.format} — ${FORMAT_DESCRIPTIONS[parsed.format as CheckpointFormat]}；下一次压缩生效，跨重启保留（/blackhole-mode format default 清除）。`,
          }
        }
        case 'remote': {
          if (parsed.enabled === undefined) {
            return {
              kind: 'success',
              text: `远端 Responses 压缩当前${controller.isRemoteEnabled() ? '已启用' : '已禁用'}（${controller.describeEndpoints()}）。`,
            }
          }
          controller.setRemoteEnabled(parsed.enabled)
          return {
            kind: 'success',
            text: parsed.enabled
              ? `远端 Responses 压缩已重新启用（${controller.describeEndpoints()}）；匹配的目标先走远端，失败后落到${controller.getFallbackMode()}回退。`
              : `远端 Responses 压缩已禁用；所有目标改用${controller.getFallbackMode()}回退，直到重新启用。切换跨 DSH 重启保留；本地检查点落盘时会清除已持久化的远端替换历史。`,
          }
        }
        case 'reset': {
          controller.resetRuntimeMode()
          return {
            kind: 'success',
            text: `运行时覆盖已清除；回到配置默认（回退链：${controller.getFallbackMode()}，远端 Responses 压缩${controller.isRemoteEnabled() ? '已启用' : '已禁用'}）。`,
          }
        }
        default:
          return { kind: 'error', text: parsed.message }
      }
    },
  }
}

/** Register the command if a DSH command service is present. */
export function registerModeCommand(
  registry: ModeCommandRegistry,
  controller: BlackholeModeController,
): (() => void) | void {
  return registry.register(createModeCommand(controller))
}
