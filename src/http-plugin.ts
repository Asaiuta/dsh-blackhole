/**
 * The settings-page bridge as a first-class cordis plugin.
 *
 * Same reasoning as `commands-plugin.ts`: the engine lives inside the preset's
 * isolated `compaction` group, so the only reliable way to reach a host-plane
 * service is a declared `inject`. Probing `ctx.get('webServer')` from inside
 * the group can return `undefined` while the router fiber is still starting,
 * and the `internal/service` event is emitted on the scope where the change
 * happened — neither is observable from here.
 *
 * On a host without `webServer` (headless / SDK profiles) cordis simply never
 * applies this unit: no routes, no warning, no broken composition. The browser
 * half is only reachable on a host that serves a UI anyway.
 *
 * @module dsh-blackhole/http-plugin
 */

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
 * Publish `/blackhole-mode/{state,format,chain,remote}` on the host web server.
 *
 * The engine's `modeController` is the same seam `/blackhole-mode` drives, so
 * the page and the command can never disagree about the current state.
 */
export function apply(ctx: Context): void {
  const host = ctx as unknown as HttpHostContext
  const engine = host.compaction
  host.effect(function* () {
    yield registerModeRoutes(host.webServer, engine.modeController, () => engine.renderPreview())
  }, 'dsh-blackhole mode routes')
}
