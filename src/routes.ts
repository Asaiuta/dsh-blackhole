/**
 * Host-side HTTP routes bridging the settings page to the live engine.
 *
 * The checkpoint format is **runtime state**, not plugin config: it must be
 * switchable without restarting the engine, and a per-session override has to
 * be addressable by session id. DSH publishes no client→host RPC for plugin
 * state, but `webServer.register()` is the documented bridge every shipped
 * bundle uses (`dsh-market`'s whole UI is `fetch(api('/dsh-market/...'))`), so
 * this module is the smallest honest thing: five JSON endpoints over the same
 * `BlackholeModeController` seam `/blackhole-mode` already drives.
 *
 * Deliberate limits:
 *
 * - The page can switch the **global** format, the fallback chain, and the
 *   remote gate — the three settings that are not session-scoped. A
 *   per-session override is *set* from the command (`/blackhole-mode format
 *   ledger session`), because only a turn knows which session it is in; the
 *   page can list those overrides and clear them.
 * - Every handler is pure with respect to the request/response objects, so the
 *   whole surface is unit-testable without a host (see `tests/routes.mjs`).
 * - No shell, no filesystem, no network: state in, state out.
 *
 * @module dsh-blackhole/routes
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { CHECKPOINT_FORMATS } from './config.ts'
import type { CheckpointFormat, CompactionFallbackMode } from './config.ts'
import type { BlackholeModeController } from './mode-command.ts'
import type { ModePreview } from './preview.ts'

/** Structural shape of the host's `webServer` service. */
export interface WebServerService {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>
  }): () => void
}

/** Path prefix owned by this plugin. */
export const ROUTE_PREFIX = '/blackhole-mode'

/** Ceiling for a request body; every payload here is a few dozen bytes. */
const MAX_BODY_BYTES = 4096

const FALLBACK_MODES: readonly CompactionFallbackMode[] = ['instant', 'instant-then-llm', 'llm']

/** What the page renders. Everything here is read from the live controller. */
export interface ModeState {
  format: CheckpointFormat
  formatDefault: CheckpointFormat
  fallbackMode: CompactionFallbackMode
  fallbackModeDefault: CompactionFallbackMode
  remoteEnabled: boolean
  remoteEnabledDefault: boolean
  /** Sessions carrying an explicit format override. */
  sessionFormats: Record<string, CheckpointFormat>
  endpoints: string
}

/** Read the live state through the controller seam. */
export function readModeState(controller: BlackholeModeController): ModeState {
  return {
    format: controller.getFormat(),
    formatDefault: controller.getFormatDefault(),
    fallbackMode: controller.getFallbackMode(),
    fallbackModeDefault: controller.getFallbackModeDefault(),
    remoteEnabled: controller.isRemoteEnabled(),
    remoteEnabledDefault: controller.isRemoteEnabledDefault(),
    sessionFormats: controller.listSessionFormats(),
    endpoints: controller.describeEndpoints(),
  }
}

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  const payload = `${JSON.stringify(body)}\n`
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

const readBody = async (request: IncomingMessage): Promise<string> => {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`)
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const parseJsonObject = (text: string): Record<string, unknown> => {
  if (text.trim().length === 0) return {}
  const parsed: unknown = JSON.parse(text)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object')
  }
  return parsed as Record<string, unknown>
}

/** A route as the host's `webServer` expects it. */
export interface ModeRoute {
  kind: 'exact'
  path: string
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>
}

/**
 * Build the five handlers. Returned as plain data so a test can drive them
 * with fake request/response objects.
 */
export function createModeRoutes(
  controller: BlackholeModeController,
  /** Renders both compression modes over the built-in sample. */
  preview: () => ModePreview,
): ModeRoute[] {
  const state = (): ModeState => readModeState(controller)

  return [
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/state`,
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          sendJson(response, 405, { ok: false, error: 'use GET' })
          return
        }
        sendJson(response, 200, { ok: true, state: state() })
      },
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/preview`,
      handler: async (request, response) => {
        if (request.method !== 'GET') {
          sendJson(response, 405, { ok: false, error: 'use GET' })
          return
        }
        try {
          sendJson(response, 200, { ok: true, preview: preview() })
        } catch (error) {
          // The demo is decorative: a renderer failure must not take the
          // controls down with it, so it answers an error the page can drop.
          sendJson(response, 500, { ok: false, error: (error as Error).message })
        }
      },
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/format`,
      handler: async (request, response) => {
        if (request.method !== 'POST') {
          sendJson(response, 405, { ok: false, error: 'use POST' })
          return
        }
        let body: Record<string, unknown>
        try {
          body = parseJsonObject(await readBody(request))
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        const raw = body.format
        // `null` / omitted = back to the configured default.
        const format = raw === null || raw === undefined
          ? undefined
          : typeof raw === 'string' && (CHECKPOINT_FORMATS as readonly string[]).includes(raw)
            ? (raw as CheckpointFormat)
            : 'invalid'
        if (format === 'invalid') {
          sendJson(response, 400, {
            ok: false,
            error: `format must be one of ${CHECKPOINT_FORMATS.join(' / ')} or null`,
          })
          return
        }
        const session = body.session
        if (session !== undefined && (typeof session !== 'string' || session.length === 0 || session.length > 200)) {
          sendJson(response, 400, { ok: false, error: 'session must be a non-empty string' })
          return
        }
        try {
          controller.setFormat(format, session as string | undefined)
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        sendJson(response, 200, { ok: true, state: state() })
      },
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/chain`,
      handler: async (request, response) => {
        if (request.method !== 'POST') {
          sendJson(response, 405, { ok: false, error: 'use POST' })
          return
        }
        let body: Record<string, unknown>
        try {
          body = parseJsonObject(await readBody(request))
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        const raw = body.fallbackMode ?? body.mode
        if (raw === null || raw === undefined) {
          controller.setFallbackMode(controller.getFallbackModeDefault())
          sendJson(response, 200, { ok: true, state: state() })
          return
        }
        if (typeof raw !== 'string' || !(FALLBACK_MODES as readonly string[]).includes(raw)) {
          sendJson(response, 400, {
            ok: false,
            error: `fallbackMode must be one of ${FALLBACK_MODES.join(' / ')} or null`,
          })
          return
        }
        try {
          controller.setFallbackMode(raw as CompactionFallbackMode)
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        sendJson(response, 200, { ok: true, state: state() })
      },
    },
    {
      kind: 'exact',
      path: `${ROUTE_PREFIX}/remote`,
      handler: async (request, response) => {
        if (request.method !== 'POST') {
          sendJson(response, 405, { ok: false, error: 'use POST' })
          return
        }
        let body: Record<string, unknown>
        try {
          body = parseJsonObject(await readBody(request))
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        const enabled = body.enabled
        if (typeof enabled !== 'boolean') {
          sendJson(response, 400, { ok: false, error: 'enabled must be a boolean' })
          return
        }
        controller.setRemoteEnabled(enabled)
        sendJson(response, 200, { ok: true, state: state() })
      },
    },
  ]
}

/**
 * Register every route on the host's web server. Returns one disposer.
 *
 * A host without `webServer` (headless / SDK profiles) never reaches this
 * function: the plugin unit that calls it declares `webServer` in `inject`, so
 * cordis simply does not apply it.
 */
export function registerModeRoutes(
  webServer: WebServerService,
  controller: BlackholeModeController,
  preview: () => ModePreview,
): () => void {
  const disposers = createModeRoutes(controller, preview).map((route) => webServer.register(route))
  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        // A host that already tore the router down is not an error.
      }
    }
  }
}
