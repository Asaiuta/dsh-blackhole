/** Settings bridge for the shared official/local compaction selection. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isCompactionMode } from './runtime-mode.ts'
import type { BlackholeModeController, CompactionMode } from './runtime-mode.ts'
import type { ModePreview } from './preview.ts'

export interface ModeRoute {
  kind: 'exact'
  path: string
  handler: (request: IncomingMessage, response: ServerResponse) => Promise<void>
}

export interface WebServerService {
  register(route: ModeRoute): () => void
}

export const ROUTE_PREFIX = '/blackhole-mode'
const MAX_BODY_BYTES = 4096

export interface ModeState {
  mode: CompactionMode
}

export function readModeState(controller: BlackholeModeController): ModeState {
  return { mode: controller.getMode() }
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

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error(`request body exceeds ${MAX_BODY_BYTES} bytes`)
    chunks.push(buffer)
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('request body must be a JSON object')
  return value as Record<string, unknown>
}

export function createModeRoutes(
  controller: BlackholeModeController,
  preview: () => ModePreview,
): ModeRoute[] {
  return [
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/state`,
      handler: async (request, response) => {
        if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
        sendJson(response, 200, { ok: true, state: readModeState(controller) })
      },
    },
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/preview`,
      handler: async (request, response) => {
        if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
        try { sendJson(response, 200, { ok: true, preview: preview() }) }
        catch (error) { sendJson(response, 500, { ok: false, error: (error as Error).message }) }
      },
    },
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/mode`,
      handler: async (request, response) => {
        if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'use POST' }); return }
        let body: Record<string, unknown>
        try { body = await readBody(request) }
        catch (error) { sendJson(response, 400, { ok: false, error: (error as Error).message }); return }
        if (!isCompactionMode(body.mode) || Object.keys(body).some((key) => key !== 'mode')) {
          sendJson(response, 400, { ok: false, error: 'body must contain only mode: native | blackhole | ledger | index' })
          return
        }
        try {
          controller.setMode(body.mode)
          sendJson(response, 200, { ok: true, state: readModeState(controller) })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: (error as Error).message })
        }
      },
    },
  ]
}

export function registerModeRoutes(
  webServer: WebServerService,
  controller: BlackholeModeController,
  preview: () => ModePreview,
): () => void {
  const disposers: Array<() => void> = []
  try {
    for (const route of createModeRoutes(controller, preview)) disposers.push(webServer.register(route))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
