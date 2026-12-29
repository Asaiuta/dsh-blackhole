/** Page-local suggestions shared by summary, memory and fallback routes. */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { MemoryDraft, SettingsDraft } from './settings-form.ts'
import { request } from './api.ts'

interface ProviderOption { id: string; name: string }
interface ModelOption { provider: string; id: string; name: string }
interface ModelCatalog { providers: ProviderOption[]; models: ModelOption[] }
export interface CatalogState { models: ModelOption[]; loading: boolean; error: string | null }

const CACHE_LIMIT = 16
const message = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause)

export function useModelCatalog(draft: SettingsDraft | null, memory: MemoryDraft | null) {
  const [providers, setProviders] = useState<ProviderOption[]>([])
  const [providersError, setProvidersError] = useState<string | null>(null)
  const [providersLoading, setProvidersLoading] = useState(false)
  const providerRequest = useRef<AbortController | null>(null)
  const loadProviders = useCallback(async () => {
    providerRequest.current?.abort()
    const controller = new AbortController()
    providerRequest.current = controller
    setProvidersLoading(true)
    try {
      const catalog = await request<ModelCatalog>('models', { signal: controller.signal })
      if (controller.signal.aborted) return
      if (!Array.isArray(catalog.providers)) throw new Error('未收到提供方列表，请重试')
      setProviders(catalog.providers)
      setProvidersError(null)
    } catch (error) {
      if (!controller.signal.aborted) setProvidersError(message(error))
    } finally {
      if (!controller.signal.aborted) setProvidersLoading(false)
    }
  }, [])

  const loaded = draft !== null
  useEffect(() => {
    if (loaded) void loadProviders()
    return () => { providerRequest.current?.abort() }
  }, [loaded, loadProviders])

  const requested = new Set<string>()
  if (draft?.summaryMode === 'custom' && draft.provider.trim()) requested.add(draft.provider.trim())
  if (memory) {
    for (const route of [...Object.values(memory.models), ...memory.fallbackModels]) {
      if (route.use && route.provider.trim()) requested.add(route.provider.trim())
    }
  }
  const key = JSON.stringify([...requested].sort())
  const cache = useRef(new Map<string, CatalogState>())
  const pending = useRef(new Map<string, AbortController>())
  const [catalogs, setCatalogs] = useState(new Map<string, CatalogState>())

  useEffect(() => () => {
    for (const controller of pending.current.values()) controller.abort()
    pending.current.clear()
    cache.current.clear()
  }, [])

  useEffect(() => {
    const active = new Set<string>(JSON.parse(key))
    const entries = cache.current
    for (const [provider, controller] of pending.current) {
      if (active.has(provider)) continue
      controller.abort()
      pending.current.delete(provider)
    }
    // Cache successes only. Reselecting a failed or cancelled route retries it.
    for (const [provider, entry] of entries) {
      if (!active.has(provider) && (entry.loading || entry.error !== null)) entries.delete(provider)
    }
    for (const provider of active) {
      if (entries.has(provider)) continue
      const controller = new AbortController()
      const { signal } = controller
      pending.current.set(provider, controller)
      entries.set(provider, { models: [], loading: true, error: null })
      const timer = setTimeout(async () => {
        try {
          const catalog = await request<ModelCatalog>(`models?provider=${encodeURIComponent(provider)}`, { signal })
          if (signal.aborted) return
          if (!Array.isArray(catalog.models)) throw new Error('未收到模型列表，请重试')
          const models = catalog.models.filter(model => model.provider === provider)
          entries.set(provider, { models, loading: false, error: null })
        } catch (error) {
          if (!signal.aborted) entries.set(provider, { models: [], loading: false, error: message(error) })
        } finally {
          if (!signal.aborted) {
            pending.current.delete(provider)
            setCatalogs(new Map(entries))
          }
        }
      }, 250)
      signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    }
    for (const provider of entries.keys()) {
      if (entries.size <= CACHE_LIMIT) break
      if (!active.has(provider)) entries.delete(provider)
    }
    setCatalogs(new Map(entries))
  }, [key])
  return { providers, providersLoading, providersError, loadProviders, catalogs }
}
