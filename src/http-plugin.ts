/** The settings bridge waits for the owning engine and the host web server. */
import type { Context } from '@deepseek-ai/cordis'
import { registerModeRoutes } from './routes.ts'
import type { WebServerService } from './routes.ts'
import type { RoutingCompactionEngine } from './hybrid.ts'

export const name = 'blackhole-http'

export const inject = ['webServer', 'compaction'] as const

/** The slice of the cordis context this plugin touches (services arrive via inject). */
interface HttpHostContext {
  webServer: WebServerService
  compaction: RoutingCompactionEngine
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
  host.effect(function* () {
    yield registerModeRoutes(host.webServer, engine.modeController, () => engine.renderPreview())
  }, 'dsh-blackhole mode routes')
}
