/** Base-relative, cancellable requests shared by settings and memory inspection. */
import type { MemoryRunRejection } from '../om/view-types.ts'

export const RUN_REASONS: Record<MemoryRunRejection, string> = {
  disabled: '请先启用对话记忆',
  'no-model': '请先配置记忆提取模型',
  disposed: '会话已关闭，请刷新列表',
  foreign: '当前设置不允许处理此会话',
  missing: '会话不存在，请刷新列表',
  unavailable: '对话记忆服务不可用，请检查宿主状态',
}

const ROUTE_PREFIX = '/blackhole-mode'
const REQUEST_TIMEOUT_MS = 15_000

const api = (path: string): string => {
  const relative = path.replace(/^\/+/, '')
  if (typeof document === 'undefined') return `/${relative}`
  const route = new URL(relative, document.baseURI)
  return `${route.pathname}${route.search}`
}

export async function request<T extends object>(leaf: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController()
  const signal = init?.signal
  const abort = () => controller.abort()
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) controller.abort()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, REQUEST_TIMEOUT_MS)
  try {
    const headers = new Headers(init?.headers)
    headers.set('content-type', 'application/json')
    const response = await fetch(api(`${ROUTE_PREFIX}/${leaf}`), {
      ...init, headers, signal: controller.signal, cache: 'no-store',
    })
    const text = await response.text()
    let payload: unknown
    try { payload = JSON.parse(text) }
    catch { /* A missing host route may return plain text. */ }
    const record = payload as { ok?: boolean; error?: string; code?: MemoryRunRejection } | null
    if (!response.ok || record === null || typeof record !== 'object' || record.ok !== true) {
      if (record?.code && Object.hasOwn(RUN_REASONS, record.code)) throw new Error(RUN_REASONS[record.code])
      if (response.status === 404) throw new Error(leaf.startsWith('memory/')
        ? '记忆服务不可用，请检查插件版本并重启 DSH。' : '无法连接压缩服务，请检查插件是否已启用。')
      throw new Error(typeof record?.error === 'string' ? record.error : `无法完成请求（HTTP ${response.status}）`)
    }
    return payload as T
  } catch (cause) {
    if (timedOut) throw new Error('请求超过 15 秒，请重试')
    throw cause
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}
