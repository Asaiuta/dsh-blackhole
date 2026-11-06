/**
 * dsh-blackhole — browser half: the compaction settings page.
 *
 * This page exists because the compression switches are **runtime state**, not
 * plugin config: they have to change without remounting the compaction engine,
 * and a per-session override has to be addressable by session id. DSH publishes
 * no client→host RPC for plugin state, so the page talks to the JSON routes the
 * bundle's `blackhole-http` unit registers on the host web server
 * (`/blackhole-mode/{state,format,chain,remote,preview}`) — the same pattern
 * `dsh-market` uses for its whole UI (`fetch(api('/dsh-market/…'))`).
 *
 * That split is deliberate, and it decides what the page may do:
 *
 * - **Setting** a per-session override needs a session id, and a settings
 *   section has no session (its owner props are `{ close }`). So the page sets
 *   the global values and *clears* per-session overrides; setting one stays in
 *   the command, where the turn knows which session it is in
 *   (`/blackhole-mode format ledger session`).
 * - Every value rendered here comes from the controller the command drives, so
 *   the page and `/blackhole-mode` can never disagree.
 * - The demo is **rendered by the engine**, not by the page: `preview` returns
 *   the output of the real compilers over a fixed sample, so it cannot advertise
 *   a format the engine no longer emits.
 *
 * ## Copy rule for this file
 *
 * One line of *what this control does / what you will see*, and nothing else.
 * No rationale, no measured numbers, no "why this setting exists" paragraphs:
 * that belongs in the README, where it can be read once and updated without a
 * rebuild. The rule of thumb is that a hint must still make sense to someone
 * who has never read the docs and never will — "谁看得懂" is the failure mode in
 * both directions (a wall of justification, or a naked `blackhole | ledger`).
 *
 * The section is registered twice on purpose: `settings.section` is where a
 * user reaches it from Settings, and `plugins.row.config` is where the plugin
 * manager lists a bundle's configuration. The row key is `<bundle>#<row id>`,
 * and this bundle owns two row ids depending on plane — `dsh-blackhole` where
 * the host plane inserts it (headless/SDK) and `compaction-basic` where the
 * preset group mounts it — so both keys are registered and whichever row the
 * profile actually has finds its page.
 *
 * @module dsh-blackhole/client
 */

import { useCallback, useEffect, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { SegmentedControl, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CheckpointFormat, CompactionFallbackMode } from '../config.ts'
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

/**
 * All three local formats use the same runtime switch and recall fixes.
 */
const FORMAT_LABELS: Record<CheckpointFormat, string> = {
  blackhole: 'VCC 编译摘要',
  ledger: '逐字原子台账（实验）',
  index: '结果索引与诊断（实验）',
}

const FORMAT_HINTS: Record<CheckpointFormat, string> = {
  blackhole: '按主题保留目标、约束和进展，附原文回读地址。',
  ledger: '优先保留逐字事实、要求和近期时间线。',
  index: '优先保留工具结果地址与诊断，细节通过 recall 回读。',
}

/** Who writes the checkpoint. `llm` is the official one-shot summarizer. */
const CHAIN_LABELS: Record<CompactionFallbackMode, string> = {
  instant: '本地编译',
  'instant-then-llm': '本地优先',
  llm: '原生摘要',
}

const FORMAT_OPTIONS = (Object.keys(FORMAT_LABELS) as CheckpointFormat[])
  .map((value) => ({ value, label: FORMAT_LABELS[value] }))
const CHAIN_OPTIONS = (Object.keys(CHAIN_LABELS) as CompactionFallbackMode[])
  .map((value) => ({ value, label: CHAIN_LABELS[value] }))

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
      <p className="dsh-bh-desc">上下文超长时，送进模型的是这份摘要。改动即时生效，不重载引擎。</p>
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

  const overridden = state.format !== state.formatDefault
  const chainOverridden = state.fallbackMode !== state.fallbackModeDefault
  const remoteOverridden = state.remoteEnabled !== state.remoteEnabledDefault
  const sessions = Object.entries(state.sessionFormats)

  return (
    <div className="dsh-bh">
      {head}

      <section className="dsh-bh-card">
        <div className="dsh-bh-field">
          <div className="dsh-bh-fieldHead">
            <span className="dsh-bh-label">压缩方式</span>
            {overridden ? <span className="dsh-bh-badge">已覆盖</span> : null}
            {overridden
              ? (
                <button
                  type="button"
                  className="dsh-bh-reset"
                  disabled={busy}
                  onClick={() => { void write('format', { format: null }) }}
                >
                  恢复默认
                </button>
              )
              : null}
          </div>
          <p className="dsh-bh-hint">全局选择，后续本地压缩生效；会话专属设置优先。默认：{FORMAT_LABELS[state.formatDefault]}。</p>
          <div className="dsh-bh-controls">
            <SegmentedControl
              id="dsh-bh-format"
              label="压缩方式"
              value={state.format}
              options={FORMAT_OPTIONS}
              disabled={busy}
              onChange={(next: string) => { void write('format', { format: next }) }}
            />
          </div>
          <p className="dsh-bh-hint">{FORMAT_HINTS[state.format]}</p>
        </div>

        {/* ledger / index return before the backend chain and the remote gate,
            so both controls are meaningless for them and are not rendered. */}
        {state.format !== 'blackhole' ? null : (
          <>
        <div className="dsh-bh-field">
          <div className="dsh-bh-fieldHead">
            <span className="dsh-bh-label">压缩后端</span>
            {chainOverridden ? <span className="dsh-bh-badge">已覆盖</span> : null}
            {chainOverridden
              ? (
                <button
                  type="button"
                  className="dsh-bh-reset"
                  disabled={busy}
                  onClick={() => { void write('chain', {}) }}
                >
                  恢复默认
                </button>
              )
              : null}
          </div>
          <p className="dsh-bh-hint">谁来写这份摘要。</p>
          <div className="dsh-bh-controls">
            <SegmentedControl
              id="dsh-bh-chain"
              label="压缩后端"
              value={state.fallbackMode}
              options={CHAIN_OPTIONS}
              disabled={busy}
              onChange={(next: string) => { void write('chain', { fallbackMode: next }) }}
            />
          </div>
        </div>

        <div className="dsh-bh-field">
          <div className="dsh-bh-fieldHead">
            <span className="dsh-bh-label">远端压缩</span>
            {remoteOverridden ? <span className="dsh-bh-badge">已覆盖</span> : null}
          </div>
          <p className="dsh-bh-hint">先调用服务端压缩接口；关掉就全程在本机完成。</p>
          <div className="dsh-bh-controls">
            <Switch
              checked={state.remoteEnabled}
              label="远端压缩"
              disabled={busy}
              onChange={(next: boolean) => { void write('remote', { enabled: next }) }}
            />
            <span className="dsh-bh-mono">{state.endpoints}</span>
          </div>
        </div>
          </>
        )}
      </section>

      <section className="dsh-bh-card">
        <div className="dsh-bh-field">
          <div className="dsh-bh-fieldHead">
            <span className="dsh-bh-label">会话级覆盖</span>
          </div>
          <p className="dsh-bh-hint">只对单个会话生效，优先于上面的全局设置。</p>
          <div className="dsh-bh-controls">
            {sessions.length === 0
              ? <span className="dsh-bh-dim">无</span>
              : (
                <ul className="dsh-bh-list">
                  {sessions.map(([sessionId, format]) => (
                    <li className="dsh-bh-item" key={sessionId}>
                      <span className="dsh-bh-mono">{sessionId}</span>
                      <span className="dsh-bh-mono">{FORMAT_LABELS[format] ?? format}</span>
                      <button
                        type="button"
                        className="dsh-bh-reset"
                        disabled={busy}
                        onClick={() => { void write('format', { format: null, session: sessionId }) }}
                      >
                        撤销
                      </button>
                    </li>
                  ))}
                </ul>
              )}
          </div>
          <p className="dsh-bh-mono">/blackhole-mode format ledger session</p>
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
        <p className="dsh-bh-hint">三种压缩方式对同一段对话的输出；标「当前」的是你现在用的。</p>
        {preview === null
          ? (
            <p className="dsh-bh-dim">
              {previewError === null ? '读取中…' : `演示不可用：${previewError}`}
            </p>
          )
          : (
            <div className="dsh-bh-panes">
              <Pane
                name={FORMAT_LABELS.blackhole}
                source={preview.source.tokens}
                side={preview.sides.blackhole}
                active={state.format === 'blackhole'}
              />
              <Pane
                name={FORMAT_LABELS.ledger}
                source={preview.source.tokens}
                side={preview.sides.ledger}
                active={state.format === 'ledger'}
              />
              <Pane
                name={FORMAT_LABELS.index}
                source={preview.source.tokens}
                side={preview.sides.index}
                active={state.format === 'index'}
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
