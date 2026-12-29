/** Recall is registered only while the shared controller selects a local compiler. */
import type { Context } from '@deepseek-ai/cordis'
import { adaptRecallSession } from './recall.ts'
import { registerRecallTool } from './recall-tool.ts'
import type { RecallSession } from './recall.ts'
import type { BlackholeModeController } from './runtime-mode.ts'
import { DEFAULT_MEMORY_SETTINGS } from './om/settings.ts'
import type { MemorySettings } from './om/settings.ts'

export const name = 'blackhole-tools'

export const inject = ['tools', 'compaction'] as const

/** The slice of the cordis context this plugin touches (services arrive via inject). */
interface ToolsHostContext {
  compaction: { modeController: BlackholeModeController; memoryEnabled?: boolean; defaultMemorySettings?: MemorySettings }
  tools: {
    register(definition: unknown): (() => void) | void
  }
  effect(setup: () => Generator<unknown>, label?: string): unknown
}

/** Pull the recall-visible session off a tool execution context. */
function recallSessionFromExec(exec: unknown): RecallSession | undefined {
  const candidate = exec as { agent?: { session?: unknown } } | undefined
  return adaptRecallSession(candidate?.agent?.session)
}

/**
 * Register the `recall` tool on the host tool registry. The definition comes
 * from `createRecallTool()` in the dependency-free compiler module; the
 * official `defineTool()` wrapper compiles the author-DSL parameters into
 * enforced JSON Schema and wires argument validation plus the UI rendering.
 */
export function apply(ctx: Context): void {
  const host = ctx as unknown as ToolsHostContext
  host.effect(function* () {
    let disposeRecall: (() => void) | undefined
    const controller = host.compaction.modeController
    const inherited = host.compaction.defaultMemorySettings ?? { ...DEFAULT_MEMORY_SETTINGS, enabled: host.compaction.memoryEnabled === true }
    const update = (mode: ReturnType<BlackholeModeController['getMode']>, memory: MemorySettings | null): void => {
      if (mode === 'native' && !(memory ?? inherited).enabled) {
        disposeRecall?.()
        disposeRecall = undefined
      } else if (disposeRecall === undefined) {
        disposeRecall = registerRecallTool(host.tools, recallSessionFromExec) ?? (() => {})
      }
    }
    let unsubscribeMode: (() => void) | undefined
    let unsubscribeMemory: (() => void) | undefined
    try {
      unsubscribeMode = controller.subscribe(mode => update(mode, controller.getMemorySettings()))
      unsubscribeMemory = controller.subscribeMemory(memory => update(controller.getMode(), memory))
    } catch (error) {
      unsubscribeMode?.()
      unsubscribeMemory?.()
      disposeRecall?.()
      throw error
    }
    yield () => {
      unsubscribeMode?.()
      unsubscribeMemory?.()
      disposeRecall?.()
    }
  }, 'dsh-blackhole recall tool')
}
