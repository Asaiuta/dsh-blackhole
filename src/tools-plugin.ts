/** Recall is registered only while the shared controller selects a local compiler. */
import type { Context } from '@deepseek-ai/cordis'
import { adaptRecallSession } from './recall.ts'
import { registerRecallTool } from './recall-tool.ts'
import type { RecallSession } from './recall.ts'
import type { BlackholeModeController } from './runtime-mode.ts'

export const name = 'blackhole-tools'

export const inject = ['tools', 'compaction'] as const

/** The slice of the cordis context this plugin touches (services arrive via inject). */
interface ToolsHostContext {
  compaction: { modeController: BlackholeModeController }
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
    const unsubscribe = host.compaction.modeController.subscribe((mode) => {
      if (mode === 'native') {
        disposeRecall?.()
        disposeRecall = undefined
      } else if (disposeRecall === undefined) {
        disposeRecall = registerRecallTool(host.tools, recallSessionFromExec) ?? (() => {})
      }
    })
    yield () => {
      unsubscribe()
      disposeRecall?.()
    }
  }, 'dsh-blackhole recall tool')
}
