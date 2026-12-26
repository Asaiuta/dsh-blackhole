/** Settings-only selection of official compaction or a local compiler. */
import { useCallback, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { SegmentedControl } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CompactionMode } from '../runtime-mode.ts'
import type { ModeState } from '../routes.ts'
import type { ModePreview, PreviewSide } from '../preview.ts'
import { mountStyles } from './styles.ts'

/** `settings.section` id — a fresh id adds a nav row beside the shipped ones. */
const SECTION_ID = 'dsh-blackhole'

/**
 * Nav position. The shipped rows sit at -10/0/10/15/20, dsh-market takes 40 and
 * dsh-custom-header 50, so 55 puts this row last without touching theirs.
 */
const SECTION_ORDER = 55

/** Row ids this bundle can own, per plane (see the module comment). */
const ROW_KEYS = ['dsh-blackhole#dsh-blackhole', 'dsh-blackhole#compaction-basic'] as const

const ROUTE_PREFIX = '/blackhole-mode'

const MODE_LABELS: Record<CompactionMode, string> = {
  native: '官方压缩',
  blackhole: 'VCC 摘要',
  ledger: '逐字台账',
  index: '结果索引',
}
const MODE_HINTS: Record<CompactionMode, string> = {
  native: '由 DSH 官方机制调用模型生成摘要，遵循当前模型与压缩策略。',
  blackhole: '本地保留目标、约束和进展，附原文回读地址；不调用模型。',
  ledger: '本地保留逐字事实、要求和近期时间线；不调用模型。',
  index: '本地保留工具结果地址与诊断，细节通过 recall 回读；不调用模型。',
}
const MODE_OPTIONS = (Object.keys(MODE_LABELS) as CompactionMode[])
  .map((value) => ({ value, label: MODE_LABELS[value] }))

/**
 * Resolve a route against the page's own base, exactly like dsh-market's
 * `api()`: the desktop shell serves the page from `dsh-app://` and the web
 * shell from the host's port, and only a base-relative path works for both.
 */
const api = (path: string): string => {
  const relative = path.replace(/^\/+/, '')
  if (typeof document === 'undefined') return `/${relative}`
  return new URL(relative, document.baseURI).pathname
}

/** One request/response round trip; throws with a short, actionable message. */
async function call(leaf: string, init?: RequestInit): Promise<ModeState> {
  const response = await fetch(api(`${ROUTE_PREFIX}/${leaf}`), {
    ...init,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
  })
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${response.status}`)
  }
  const record = payload as { ok?: boolean; error?: string; state?: ModeState }
  if (!response.ok || record.ok !== true || record.state === undefined) {
    // The one failure worth naming: the page is fine, the host half never
    // mounted its routes (a new row needs a host restart).
    if (response.status === 404) {
      throw new Error('宿主未提供 /blackhole-mode（404）—— 需重启宿主以加载 blackhole-http')
    }
    throw new Error(record.error ?? `HTTP ${response.status}`)
  }
  return record.state
}

const post = (leaf: string, body: unknown): Promise<ModeState> => call(leaf, {
  method: 'POST',
  body: JSON.stringify(body),
})

/** The demo is read-only and independent of the state call. */
async function loadPreview(): Promise<ModePreview> {
  const response = await fetch(api(`${ROUTE_PREFIX}/preview`), { headers: { 'content-type': 'application/json' } })
  const text = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${response.status}`)
  }
  const record = payload as { ok?: boolean; error?: string; preview?: ModePreview }
  if (!response.ok || record.ok !== true || record.preview === undefined) {
    throw new Error(record.error ?? `HTTP ${response.status}`)
  }
  return record.preview
}

const formatTokens = (tokens: number): string => tokens.toLocaleString('en-US')

/** `1,879 → 552 tokens`, plus the ratio the user actually cares about. */
function SideMeta({ source, side }: { source: number; side: PreviewSide }) {
  const ratio = side.tokens > 0 ? source / side.tokens : 0
  return (
    <span className="dsh-bh-paneMeta">
      {formatTokens(source)} → {formatTokens(side.tokens)} tokens · 压缩 <b>{ratio.toFixed(1)}×</b>
      {' · '}{side.totalLines} 行
    </span>
  )
}

/** One column of the demo: heading, measured numbers, verbatim output. */
function Pane({ name, source, side, active }: { name: string; source: number; side: PreviewSide; active: boolean }) {
  return (
    <div className="dsh-bh-pane">
      <div className="dsh-bh-paneHead">
        <span className="dsh-bh-paneName">{name}</span>
        {active ? <span className="dsh-bh-badge">当前</span> : null}
      </div>
      <SideMeta source={source} side={side} />
      <pre className="dsh-bh-pre">{side.text}</pre>
    </div>
  )
}

/** The page. Renders the live state, writes one field at a time. */
export function BlackholeSettingsPage() {
  const [state, setState] = useState<ModeState | null>(null)
  const [preview, setPreview] = useState<ModePreview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setBusy(true)
    try {
      setState(await call('state'))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setBusy(false)
      return
    }
    setBusy(false)
    // The demo is optional: a host that predates the preview route still gets a
    // working settings page, with one dim line where the panes would be.
    try {
      setPreview(await loadPreview())
      setPreviewError(null)
    } catch (cause) {
      setPreviewError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [])

  useEffect(() => {
    void load()
    const refresh = () => { void load() }
    window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('focus', refresh) }
  }, [load])

  const write = useCallback(async (leaf: string, body: unknown) => {
    setBusy(true)
    try {
      setState(await post(leaf, body))
      setError(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  const errorBox = error === null
    ? null
    : (
      <div className="dsh-bh-error">
        <p className="dsh-bh-msg">{error}</p>
        <button type="button" className="dsh-bh-reset" onClick={() => { void load() }} disabled={busy}>重试</button>
      </div>
    )

  const head = (
    <header className="dsh-bh-head">
      <div className="dsh-bh-overline">Compaction</div>
      <h2 className="dsh-bh-title">上下文压缩</h2>
      <p className="dsh-bh-desc">上下文超长时，送进模型的是这份摘要。默认使用官方压缩，手动选择本地模式后从下一次压缩生效。</p>
    </header>
  )

  if (state === null) {
    return (
      <div className="dsh-bh">
        {head}
        {error === null ? <p className="dsh-bh-dim">读取中…</p> : errorBox}
      </div>
    )
  }

  return (
    <div className="dsh-bh">
      {head}
      <section className="dsh-bh-card">
        <div className="dsh-bh-field">
          <div className="dsh-bh-fieldHead">
            <span className="dsh-bh-label">压缩方式</span>
            {state.mode === 'native' ? <span className="dsh-bh-badge">默认</span> : (
              <button type="button" className="dsh-bh-reset" disabled={busy}
                onClick={() => { void write('mode', { mode: 'native' }) }}>恢复官方压缩</button>
            )}
          </div>
          <p className="dsh-bh-hint">选择应用于本宿主的所有预设，并在重启后保留。</p>
          <div className="dsh-bh-controls">
            <SegmentedControl id="dsh-bh-mode" className="dsh-bh-mode" label="压缩方式" value={state.mode}
              options={MODE_OPTIONS} disabled={busy}
              onChange={(mode: string) => { void write('mode', { mode }) }} />
          </div>
          <div id={`dsh-bh-mode-${state.mode}-panel`} role="tabpanel" aria-labelledby={`dsh-bh-mode-${state.mode}`}>
            <p className="dsh-bh-hint">{MODE_HINTS[state.mode]}</p>
            <p className="dsh-bh-hint" role="status">
              {state.mode === 'native' ? 'recall 工具未启用。' : 'recall 工具已启用，可回读原始会话；切回官方压缩时关闭。'}
            </p>
          </div>
        </div>
      </section>

      <section className="dsh-bh-card">
        <div className="dsh-bh-cardHead">
          <h3 className="dsh-bh-cardTitle">结果演示</h3>
          {preview === null ? null : (
            <span className="dsh-bh-paneMeta">
              同一段排障记录：{preview.source.messages} 条消息 / {formatTokens(preview.source.tokens)} tokens
            </span>
          )}
        </div>
        <p className="dsh-bh-hint">三种本地模式对同一段对话的输出；演示不会调用模型。</p>
        {preview === null
          ? (
            <p className="dsh-bh-dim">
              {previewError === null ? '读取中…' : `演示不可用：${previewError}`}
            </p>
          )
          : (
            <div className="dsh-bh-panes">
              <Pane
                name={MODE_LABELS.blackhole}
                source={preview.source.tokens}
                side={preview.sides.blackhole}
                active={state.mode === 'blackhole'}
              />
              <Pane
                name={MODE_LABELS.ledger}
                source={preview.source.tokens}
                side={preview.sides.ledger}
                active={state.mode === 'ledger'}
              />
              <Pane
                name={MODE_LABELS.index}
                source={preview.source.tokens}
                side={preview.sides.index}
                active={state.mode === 'index'}
              />
            </div>
          )}
      </section>

      {errorBox}
    </div>
  )
}

/** The slice of the client context this bundle touches. */
interface ClientContext {
  slots: {
    inject(name: string, setup: () => unknown): unknown
    register(definition: Record<string, unknown>, component: unknown): unknown
  }
  effect(setup: () => unknown, label?: string): unknown
}

/** Required services: the slot registry. */
export const inject = ['slots'] as const

/**
 * Register the page on both seats and mount the stylesheet.
 *
 * No `configForms` here on purpose: the page does not edit plugin config, it
 * edits runtime state, so it must not wait on a settings namespace (which this
 * bundle would have to publish through a volatile schema for no benefit — the
 * format has to be switchable *now*, not after a config save).
 */
export function apply(ctx: Context): void {
  const host = ctx as unknown as ClientContext
  host.effect(() => mountStyles(), 'dsh-blackhole: settings styles')
  host.effect(() => host.slots.inject('settings.section', () => host.slots.register({
    name: 'settings.section',
    id: SECTION_ID,
    order: SECTION_ORDER,
    label: () => '上下文压缩',
    inject: () => ({}),
  }, BlackholeSettingsPage)), 'dsh-blackhole: settings section')
  for (const key of ROW_KEYS) {
    host.effect(() => host.slots.inject('plugins.row.config', () => host.slots.register({
      name: 'plugins.row.config',
      key,
      inject: () => ({}),
    }, BlackholeSettingsPage)), `dsh-blackhole: row page ${key}`)
  }
}
