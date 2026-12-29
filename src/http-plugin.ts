/** The settings bridge waits for the owning engine and the host web server. */
import type { Context } from '@deepseek-ai/cordis'
import { registerModeRoutes } from './routes.ts'
import type { WebServerService } from './routes.ts'
import type { RoutingCompactionEngine } from './hybrid.ts'
import type { LlmRuntime } from '@deepseek-ai/dsh-llm'
import type { MemoryModel } from './om/types.ts'
import type { SummaryModelSettings } from './runtime-mode.ts'

export const name = 'blackhole-http'

export const inject = ['webServer', 'compaction', 'llm'] as const

/** The slice of the cordis context this plugin touches (services arrive via inject). */
interface HttpHostContext {
  webServer: WebServerService
  compaction: RoutingCompactionEngine
  llm: LlmRuntime
  effect(setup: () => Generator<unknown>, label?: string): unknown
}

/**
 * Publish `/blackhole-mode/{state,mode,preview}` on the host web server.
 *
 * Every preset and conditional recall registry shares the same controller.
 */
export function apply(ctx: Context): void {
  const host = ctx as unknown as HttpHostContext
  const engine = host.compaction
  const validateModel = async (model: SummaryModelSettings | MemoryModel): Promise<void> => {
    if (!host.llm.listProviders().some(provider => provider.id === model.provider)) throw new Error(`unregistered model provider: ${model.provider}`)
    const info = await withDeadline(host.llm.resolveModelInfo(model.provider, model.model, AbortSignal.timeout(10_000)))
    if (info.context !== undefined && model.maxTokens >= info.context.contextWindow) {
      throw new Error(`model output budget ${model.maxTokens} must be below ${model.provider}/${model.model} context window ${info.context.contextWindow}`)
    }
  }
  host.effect(function* () {
    yield registerModeRoutes(host.webServer, engine.modeController, () => engine.renderPreview(), {
      defaults: () => engine.defaultSettings,
      memoryDefaults: () => engine.defaultMemorySettings,
      listModels: async (provider) => {
        const providers = host.llm.listProviders().map(({ id, name }) => ({ id, name }))
        const models = provider === undefined ? [] : await withDeadline(host.llm.listModels(provider))
        return { providers, models: models.map(({ provider, id, name }) => ({ provider, id, name })) }
      },
      validateSummaryModel: validateModel,
      validateMemoryModel: validateModel,
      onMemoryDashboardError: error => ctx.logger.warn(`memory dashboard routes unavailable: ${error instanceof Error ? error.message : String(error)}`),
      memoryDashboard: {
        sessions: signal => engine.listMemorySessions(signal),
        view: (session, offset, limit, signal) => engine.readMemoryView(session, offset, limit, signal),
        run: (session, signal) => engine.requestMemoryRun(session, signal),
      },
    })
  }, 'dsh-blackhole mode routes')
}

/** Catalog APIs may not accept cancellation; bound the request without mutating state. */
async function withDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('model lookup timed out after 10 seconds')), 10_000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
