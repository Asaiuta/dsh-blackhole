/** Settings bridge for the shared official/local compaction selection. */
import type { IncomingMessage, ServerResponse } from 'node:http'
import { DEFAULT_COMPACTION_SETTINGS, isCompactionMode, normalizeCompactionSettings } from './runtime-mode.ts'
import type { BlackholeModeController, CompactionMode, CompactionSettings, SummaryModelSettings } from './runtime-mode.ts'
import type { ModePreview } from './preview.ts'
import { DEFAULT_MEMORY_SETTINGS, normalizeMemorySettings } from './om/settings.ts'
import type { MemorySettings } from './om/settings.ts'
import type { MemoryModel } from './om/types.ts'
import type { MemoryRunReceipt, MemorySessionsResponse, MemoryView } from './om/view-types.ts'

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
  settings: CompactionSettings
  settingsInherited: boolean
  memory: MemorySettings
  memoryInherited: boolean
}

export interface SummaryModelCatalog {
  providers: Array<{ id: string; name: string }>
  models: Array<{ provider: string; id: string; name: string }>
}

export interface ModeRouteOptions {
  defaults?: () => CompactionSettings
  memoryDefaults?: () => MemorySettings
  listModels?: (provider?: string) => Promise<SummaryModelCatalog>
  validateSummaryModel?: (model: SummaryModelSettings) => Promise<void>
  validateMemoryModel?: (model: MemoryModel) => Promise<void>
  onMemoryDashboardError?: (error: unknown) => void
  memoryDashboard?: {
    sessions(signal: AbortSignal): Promise<MemorySessionsResponse>
    view(session: string, offset: number, limit: number, signal: AbortSignal): Promise<MemoryView>
    run(session: string, signal: AbortSignal): Promise<MemoryRunReceipt>
  }
}

export function readModeState(
  controller: BlackholeModeController,
  defaults: CompactionSettings = DEFAULT_COMPACTION_SETTINGS,
  memoryDefaults: MemorySettings = DEFAULT_MEMORY_SETTINGS,
): ModeState {
  const settings = controller.getSettings()
  const memory = controller.getMemorySettings()
  return { mode: controller.getMode(), settings: settings ?? defaults, settingsInherited: settings === null,
    memory: memory ?? memoryDefaults, memoryInherited: memory === null }
}

const sendJson = (response: ServerResponse, status: number, body: unknown): void => {
  if (response.destroyed) return
  const payload = `${JSON.stringify(body)}\n`
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  })
  response.end(payload)
}

async function readBody(request: IncomingMessage, maximum = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += buffer.length
    if (size > maximum) throw new Error(`request body exceeds ${maximum} bytes`)
    chunks.push(buffer)
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('request body must be a JSON object')
  return value as Record<string, unknown>
}

async function validateMemoryModels(work: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('memory model validation timed out after 10 seconds')), 10_000)
    })])
  } finally { clearTimeout(timer) }
}

export function createModeRoutes(
  controller: BlackholeModeController,
  preview: () => ModePreview,
  options: ModeRouteOptions = {},
): ModeRoute[] {
  const state = (): ModeState => readModeState(controller, options.defaults?.(), options.memoryDefaults?.())
  return [
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/state`,
      handler: async (request, response) => {
        if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
        sendJson(response, 200, { ok: true, state: state() })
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
          sendJson(response, 200, { ok: true, state: state() })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: (error as Error).message })
        }
      },
    },
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/settings`,
      handler: async (request, response) => {
        if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'use POST' }); return }
        let settings: CompactionSettings | null
        try {
          const body = await readBody(request)
          settings = body.inherit === true && Object.keys(body).length === 1
            ? null : normalizeCompactionSettings(body)
          if (settings?.summaryModel !== null && settings?.summaryModel !== undefined) {
            await options.validateSummaryModel?.(settings.summaryModel)
          }
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        try {
          controller.setSettings(settings)
          sendJson(response, 200, { ok: true, state: state() })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: (error as Error).message })
        }
      },
    },
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/memory`,
      handler: async (request, response) => {
        if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'use POST' }); return }
        let settings: MemorySettings | null
        try {
          // Eight routes with 256-character identifiers must fit without relaxing
          // the original compaction-settings and mode request limits.
          const body = await readBody(request, 16_384)
          settings = body.inherit === true && Object.keys(body).length === 1
            ? null : normalizeMemorySettings(body)
          if (settings?.enabled === true && options.validateMemoryModel !== undefined) {
            const seen = new Set<string>()
            const models: MemoryModel[] = []
            for (const model of [settings.model, settings.observerModel, settings.reflectorModel,
              settings.dropperModel, ...settings.fallbackModels]) {
              if (model === null) continue
              const key = `${model.provider}\0${model.model}\0${model.maxTokens}`
              if (seen.has(key)) continue
              seen.add(key)
              models.push(model)
            }
            // One request deadline, independent of candidate count. Late lookup
            // completion only settles this promise and can never publish state.
            await validateMemoryModels(Promise.all(models.map(model => options.validateMemoryModel!(model))))
          }
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
          return
        }
        try {
          if (response.destroyed === true) return
          controller.setMemorySettings(settings)
          sendJson(response, 200, { ok: true, state: state() })
        } catch (error) {
          sendJson(response, 500, { ok: false, error: (error as Error).message })
        }
      },
    },
    {
      kind: 'exact', path: `${ROUTE_PREFIX}/models`,
      handler: async (request, response) => {
        if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
        const provider = new URL(request.url ?? '/', 'http://localhost').searchParams.get('provider')?.trim()
        if (provider !== undefined && (!provider || provider.length > 256)) {
          sendJson(response, 400, { ok: false, error: 'provider must be a non-empty identifier of at most 256 characters' })
          return
        }
        try {
          const catalog = await options.listModels?.(provider) ?? { providers: [], models: [] }
          sendJson(response, 200, { ok: true, ...catalog })
        } catch (error) {
          sendJson(response, 400, { ok: false, error: (error as Error).message })
        }
      },
    },
    ...createMemoryRoutes(options),
  ]
}

function createMemoryRoutes(options: ModeRouteOptions): ModeRoute[] {
  if (options.memoryDashboard === undefined) return []
  const dashboard = options.memoryDashboard
  const failure = (response: ServerResponse, error: unknown): void => {
    const value = error as { status?: unknown; code?: unknown; message?: unknown }
    const status = typeof value?.status === 'number' && value.status >= 400 && value.status <= 599 ? value.status : 503
    sendJson(response, status, { ok: false, error: typeof value?.message === 'string' ? value.message.slice(0, 512) : 'memory dashboard is unavailable',
      ...(typeof value?.code === 'string' ? { code: value.code } : {}) })
  }
  const observeRequest = (request: IncomingMessage, response: ServerResponse) => {
    const controller = new AbortController()
    const cancel = (): void => { if (!response.writableEnded) controller.abort(new Error('memory HTTP request was cancelled')) }
    request.on('aborted', cancel)
    response.on('close', cancel)
    if (request.aborted || response.destroyed) cancel()
    return { signal: controller.signal, dispose: (): void => { request.off('aborted', cancel); response.off('close', cancel) } }
  }
  const sessionId = (value: unknown): string => {
    if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error('session must be an identifier of at most 256 characters')
    return value.trim()
  }
  return [
    { kind: 'exact', path: `${ROUTE_PREFIX}/memory/sessions`, handler: async (request, response) => {
      if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
      const observed = observeRequest(request, response)
      try { sendJson(response, 200, await dashboard.sessions(observed.signal)) }
      catch (error) { failure(response, error) }
      finally { observed.dispose() }
    } },
    { kind: 'exact', path: `${ROUTE_PREFIX}/memory/view`, handler: async (request, response) => {
      if (request.method !== 'GET') { sendJson(response, 405, { ok: false, error: 'use GET' }); return }
      let session: string, offset: number, limit: number
      try {
        const query = new URL(request.url ?? '/', 'http://localhost').searchParams
        if ([...query.keys()].some(key => !['session', 'offset', 'limit'].includes(key))) throw new Error('unknown memory view query parameter')
        session = sessionId(query.get('session'))
        const integer = (key: string, fallback: number): number => {
          const raw = query.get(key)
          if (raw === null) return fallback
          if (!/^\d{1,10}$/u.test(raw)) throw new Error(`${key} must be a non-negative integer`)
          const value = Number(raw)
          if (!Number.isSafeInteger(value)) throw new Error(`${key} must be a safe integer`)
          return value
        }
        offset = integer('offset', 0)
        limit = Math.max(1, Math.min(20, integer('limit', 10)))
      } catch (error) { sendJson(response, 400, { ok: false, error: (error as Error).message }); return }
      const observed = observeRequest(request, response)
      try { sendJson(response, 200, { ok: true, view: await dashboard.view(session, offset, limit, observed.signal) }) }
      catch (error) { failure(response, error) }
      finally { observed.dispose() }
    } },
    { kind: 'exact', path: `${ROUTE_PREFIX}/memory/run`, handler: async (request, response) => {
      if (request.method !== 'POST') { sendJson(response, 405, { ok: false, error: 'use POST' }); return }
      const observed = observeRequest(request, response)
      try {
        let session: string
        try {
          const body = await readBody(request)
          if (Object.keys(body).length !== 1 || !Object.hasOwn(body, 'session')) throw new Error('body must contain only session')
          session = sessionId(body.session)
        } catch (error) { sendJson(response, 400, { ok: false, error: (error as Error).message }); return }
        observed.signal.throwIfAborted()
        const accepted = await dashboard.run(session, observed.signal)
        observed.signal.throwIfAborted()
        sendJson(response, 202, { ok: true, accepted })
      } catch (error) { failure(response, error) }
      finally { observed.dispose() }
    } },
  ]
}

export function registerModeRoutes(
  webServer: WebServerService,
  controller: BlackholeModeController,
  preview: () => ModePreview,
  options: ModeRouteOptions = {},
): () => void {
  const disposers: Array<() => void> = []
  try {
    for (const route of createModeRoutes(controller, preview, { ...options, memoryDashboard: undefined })) disposers.push(webServer.register(route))
  } catch (error) {
    for (const dispose of disposers.reverse()) dispose()
    throw error
  }
  const dashboardDisposers: Array<() => void> = []
  try {
    for (const route of createMemoryRoutes(options)) dashboardDisposers.push(webServer.register(route))
    disposers.push(...dashboardDisposers)
  } catch (error) {
    for (const dispose of dashboardDisposers.reverse()) dispose()
    // Optional dashboard failure must leave the six existing settings routes available.
    try { options.onMemoryDashboardError?.(error) }
    catch { /* Diagnostics must not revoke the six successfully registered routes. */ }
  }
  return () => { for (const dispose of disposers.reverse()) dispose() }
}
