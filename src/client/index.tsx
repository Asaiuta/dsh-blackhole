/** Host-wide compaction and independent observational-memory settings. */
import { useId, useState } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import { Button, Input, SegmentedControl, Switch, Tag } from '@deepseek-ai/dsh-client-ui-primitives'
import { MEMORY_MODEL_OUTPUT, MEMORY_MAX_FALLBACKS } from '../om/limits.ts'
import type { CompactionMode } from '../runtime-mode.ts'
import { MEMORY_NUMBERS, memoryModelDraft } from './settings-form.ts'
import type { MemoryModelDraft } from './settings-form.ts'
import type { PreviewSide } from '../preview.ts'
import { useModelCatalog } from './use-model-catalog.ts'
import type { CatalogState } from './use-model-catalog.ts'
import { useSettings } from './use-settings.ts'
import { mountStyles } from './styles.ts'
import { MemoryPanel } from './memory-panel.tsx'

/** `settings.section` id — a fresh id adds a nav row beside the shipped ones. */
const SECTION_ID = 'dsh-blackhole'

/**
 * Nav position. The shipped rows sit at -10/0/10/15/20, dsh-market takes 40 and
 * dsh-custom-header 50, so 55 puts this row last without touching theirs.
 */
const SECTION_ORDER = 55

/** Row ids this bundle can own, per plane (see the module comment). */
const ROW_KEYS = ['dsh-blackhole#dsh-blackhole', 'dsh-blackhole#compaction-basic'] as const

const MODE_LABELS: Record<CompactionMode, string> = {
  native: '官方压缩',
  blackhole: '本地摘要',
  ledger: '逐字记录',
  index: '工具索引',
}
const MODE_HINTS: Record<CompactionMode, string> = {
  native: '用模型总结早期对话，可能产生费用。',
  blackhole: '保留目标、要求和进展，不调用模型。',
  ledger: '逐字保留重要事实和要求，不调用模型。',
  index: '保留工具结果索引和报错信息，不调用模型。',
}
const MODE_OPTIONS = (Object.keys(MODE_LABELS) as CompactionMode[])
  .map((value) => ({ value, label: MODE_LABELS[value] }))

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
        {active ? <Tag tone="neutral">当前</Tag> : null}
      </div>
      <SideMeta source={source} side={side} />
      <pre className="dsh-bh-pre">{side.text}</pre>
    </div>
  )
}

export function BlackholeSettingsPage() {
  const ids = useId()
  const [memoryOpen, setMemoryOpen] = useState(false)
  const {
    state, stateError, busy, writing, preview, previewError, load, write,
    draft, dirty, editDraft, save, saveError, notice,
    memoryDraft, memoryDirty, editMemory, saveMemory, memorySaveError, memoryNotice,
  } = useSettings()
  const { providers, providersLoading, providersError, loadProviders, catalogs } = useModelCatalog(draft, memoryDraft)

  const modelFields = (id: string, route: Pick<MemoryModelDraft, 'provider' | 'model' | 'maxTokens'>,
    catalog: CatalogState | undefined, update: (key: 'provider' | 'model' | 'maxTokens', value: string) => void,
    summary = false) => (
    <div className="dsh-bh-fieldGrid">
      <div className="dsh-bh-field">
        <label className="dsh-bh-label" htmlFor={`${id}-provider`}>提供方</label>
        <Input id={`${id}-provider`} className="dsh-bh-inputLayout" type="text" list={`${id}-providers`}
          required maxLength={256} value={route.provider} autoComplete="off" spellCheck={false}
          aria-describedby={`${id}-provider-hint`} onChange={event => { update('provider', event.target.value) }} />
        <datalist id={`${id}-providers`}>
          {providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
        </datalist>
        <p id={`${id}-provider-hint`} className={providersLoading || providersError ? 'dsh-bh-hint' : 'dsh-bh-srOnly'}>
          {providersLoading ? '加载提供方…' : providersError === null ? '选择或输入提供方标识。' : `加载失败，可手动填写：${providersError}`}
        </p>
        {providersError && <Button type="button" variant="ghost" size="sm" className="dsh-bh-inlineAction"
          disabled={providersLoading} onClick={() => { void loadProviders() }}>重新加载提供方</Button>}
      </div>
      <div className="dsh-bh-field">
        <label className="dsh-bh-label" htmlFor={`${id}-model`}>模型 ID</label>
        <Input id={`${id}-model`} className="dsh-bh-inputLayout" type="text" list={`${id}-models`}
          required maxLength={256} value={route.model} autoComplete="off" spellCheck={false}
          aria-describedby={`${id}-catalog-hint`} onChange={event => { update('model', event.target.value) }} />
        <datalist id={`${id}-models`}>
          {(catalog?.models ?? []).map(model => <option key={model.id} value={model.id}>{model.name}</option>)}
        </datalist>
        <p id={`${id}-catalog-hint`} className={catalog?.loading || catalog?.error ? 'dsh-bh-hint' : 'dsh-bh-srOnly'} role="status">
          {catalog?.loading ? '加载模型…' : catalog?.error ? `加载失败，可手动填写：${catalog.error}` : '选择或输入模型 ID。'}
        </p>
      </div>
      <div className="dsh-bh-field">
        <label className="dsh-bh-label" htmlFor={`${id}-max-tokens`}>{summary ? '摘要输出上限' : '单次输出上限'}（tokens）</label>
        <Input id={`${id}-max-tokens`} className="dsh-bh-inputLayout dsh-bh-number" type="number" min="1" max={summary ? 1_000_000 : MEMORY_MODEL_OUTPUT.max} step="1"
          required value={route.maxTokens} aria-describedby={`${id}-budget-hint`}
          onChange={event => { update('maxTokens', event.target.value) }} />
        <p id={`${id}-budget-hint`} className="dsh-bh-srOnly">限制单次输出长度，不限制总费用。</p>
      </div>
    </div>
  )

  const memoryRouteFields = (key: string, label: string, route: MemoryModelDraft,
    update: (patch: Partial<MemoryModelDraft>) => void, optional = true) => {
    const id = `${ids}-memory-${key}`
    const catalog = catalogs.get(route.provider.trim())
    return (
      <div className="dsh-bh-memoryRoute" key={key} role="group" aria-label={label}>
        {optional ? (
          <div className="dsh-bh-field">
            <div id={`${id}-use`} className="dsh-bh-fieldHead">
              <span className="dsh-bh-label">{label}</span>
              <Switch label={key === 'model' ? '指定记忆模型' : `为${label}指定模型`} checked={route.use} disabled={writing}
                describedBy={key === 'model' ? `${id}-route-hint` : `${ids}-memory-models-hint`}
                onChange={use => { update({ use }) }} />
            </div>
          </div>
        ) : <h4 className="dsh-bh-memoryRouteTitle">{label}</h4>}
        {key === 'model' ? <p id={`${id}-route-hint`} className="dsh-bh-hint">
          选择支持工具调用的模型。
        </p> : null}
        {route.use || !optional ? modelFields(id, route, catalog, (field, value) => update({ [field]: value })) : null}
      </div>
    )
  }

  const errorBox = stateError === null
    ? null
    : (
      <div className="dsh-bh-error" role="alert">
        <p className="dsh-bh-msg">{stateError}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => { void load() }} disabled={busy}>重试</Button>
      </div>
    )

  const head = (
    <header className="dsh-bh-head">
      <h2 className="dsh-bh-title">上下文压缩</h2>
      <p className="dsh-bh-desc">压缩早期对话，为新消息腾出空间。</p>
    </header>
  )

  if (state === null || draft === null) {
    return (
      <div className="dsh-bh">
        {head}
        {stateError === null ? <p className="dsh-bh-dim" role="status">读取中…</p> : errorBox}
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
            {state.mode === 'native' ? <Tag tone="quiet">默认</Tag> : (
              <Button type="button" variant="ghost" size="sm" disabled={busy}
                onClick={() => { void write('mode', { mode: 'native' }) }}>恢复官方压缩</Button>
            )}
          </div>
          <p className="dsh-bh-hint">切换后自动保存，所有预设下次压缩时采用。</p>
          <div className="dsh-bh-controls">
            <SegmentedControl id="dsh-bh-mode" className="dsh-bh-mode" label="压缩方式" value={state.mode}
              options={MODE_OPTIONS} disabled={busy}
              onChange={(mode: string) => { void write('mode', { mode }) }} />
          </div>
          <div id={`dsh-bh-mode-${state.mode}-panel`} role="tabpanel" aria-labelledby={`dsh-bh-mode-${state.mode}`}>
            <p className="dsh-bh-hint" role="status">
              {MODE_HINTS[state.mode]}
            </p>
          </div>
        </div>
      </section>

      <section className="dsh-bh-card" aria-labelledby={`${ids}-settings-title`}>
        <div className="dsh-bh-cardHead">
          <h3 id={`${ids}-settings-title`} className="dsh-bh-cardTitle">压缩设置</h3>
          <span className="dsh-bh-dim" role="status">
            {dirty ? '未保存' : state.settingsInherited ? '跟随预设' : '已保存'}
          </span>
        </div>
        <p id={`${ids}-settings-hint`} className="dsh-bh-hint">
          {state.settingsInherited ? '保存后应用到所有预设。' : '已覆盖所有预设。'}
        </p>
        <form onSubmit={save} noValidate aria-describedby={`${ids}-settings-hint`}>
          <fieldset className="dsh-bh-settingsFields" disabled={writing}>
            <legend className="dsh-bh-srOnly">压缩设置</legend>
            <div className="dsh-bh-fieldGrid">
              <div className="dsh-bh-field">
                <label className="dsh-bh-label" htmlFor={`${ids}-interval`}>压缩间隔（轮）</label>
                <Input id={`${ids}-interval`} className="dsh-bh-inputLayout" type="number" min="0" max="10000" step="1"
                  required value={draft.roundInterval} aria-describedby={`${ids}-round-hint`}
                  onChange={(event) => { editDraft('roundInterval', event.target.value) }} />
              </div>
              <div className="dsh-bh-field">
                <label className="dsh-bh-label" htmlFor={`${ids}-retain`}>保留最近对话（轮）</label>
                <Input id={`${ids}-retain`} className="dsh-bh-inputLayout" type="number" min="0" max="10000" step="1"
                  required value={draft.retainRounds} aria-describedby={`${ids}-retain-hint`}
                  onChange={(event) => { editDraft('retainRounds', event.target.value) }} />
              </div>
            </div>
            <p id={`${ids}-round-hint`} className="dsh-bh-hint">
              每次完整回复算一轮。填 0 关闭定期压缩。
            </p>
            <p id={`${ids}-retain-hint`} className="dsh-bh-hint">
              定期压缩会保留当前轮及最近几轮。
            </p>
            <div className="dsh-bh-field">
              <div id={`${ids}-summary-mode`} className="dsh-bh-fieldHead">
                <span className="dsh-bh-label">指定摘要模型</span>
                <Switch label="指定摘要模型" checked={draft.summaryMode === 'custom'} disabled={writing}
                  describedBy={`${ids}-model-hint`}
                  onChange={custom => { editDraft('summaryMode', custom ? 'custom' : 'inherit') }} />
              </div>
              <p id={`${ids}-model-hint`} className="dsh-bh-hint">
                仅用于官方压缩。关闭后使用预设的模型。
              </p>
            </div>
            {draft.summaryMode === 'custom' ? modelFields(ids, draft,
              catalogs.get(draft.provider.trim()), editDraft, true) : null}
          </fieldset>
          <div className="dsh-bh-actions">
            <Button type="submit" variant="primary" size="sm"
              disabled={busy || !dirty}>{writing ? '处理中…' : '保存压缩设置'}</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || (!dirty && state.settingsInherited)}
              aria-label="恢复压缩预设" onClick={() => { void write('settings', { inherit: true }) }}>恢复预设值</Button>
          </div>
          {saveError === null ? null : <p className="dsh-bh-msg dsh-bh-saveMessage" role="alert">{saveError}</p>}
          {notice === null ? null : <p className="dsh-bh-dim dsh-bh-saveMessage" role="status">{notice}</p>}
        </form>
      </section>

      <section className="dsh-bh-card" aria-labelledby={`${ids}-memory-title`}>
        <div className="dsh-bh-cardHead">
          <h3 id={`${ids}-memory-title`} className="dsh-bh-cardTitle">对话记忆</h3>
          {memoryDraft === null ? null : <span className="dsh-bh-dim" role="status">
            {memoryDirty ? '未保存' : state.memoryInherited ? '跟随预设' : '已保存'}
          </span>}
        </div>
        {memoryDraft === null ? <p className="dsh-bh-msg" role="alert">记忆设置不可用，请更新 dsh-blackhole 后重启 DSH。</p> : (
          <form onSubmit={saveMemory} noValidate aria-describedby={`${ids}-memory-hint`}>
            <p id={`${ids}-memory-hint`} className="dsh-bh-hint">
              自动记录重要信息，供本会话后续使用。{state.memoryInherited && '保存后对所有预设生效。'}
            </p>
            <fieldset className="dsh-bh-settingsFields" disabled={writing}>
              <legend className="dsh-bh-srOnly">对话记忆设置</legend>
              <div className="dsh-bh-field">
                <div id={`${ids}-memory-enabled`} className="dsh-bh-fieldHead">
                  <span className="dsh-bh-label">启用对话记忆</span>
                  <Switch label="启用对话记忆" checked={memoryDraft.enabled} disabled={writing}
                    describedBy={`${ids}-memory-enable-hint`}
                    onChange={enabled => { editMemory(previous => ({ ...previous, enabled })) }} />
                </div>
                <p id={`${ids}-memory-enable-hint`} className="dsh-bh-hint">
                  启用后可能产生额外模型费用，关闭后仍可查看已有记忆。
                </p>
              </div>
              {memoryRouteFields('model', '指定记忆模型', memoryDraft.models.model, next => {
                editMemory(previous => ({ ...previous, models: { ...previous.models, model: { ...previous.models.model, ...next } } }))
              })}
              <details className="dsh-bh-memoryDetails">
                <summary>高级模型设置</summary>
                <p id={`${ids}-memory-models-hint`} className="dsh-bh-hint">
                  各阶段优先使用指定模型，失败后依次尝试记忆模型和备用模型。
                </p>
                {(['observerModel', 'reflectorModel', 'dropperModel'] as const).map(key => memoryRouteFields(key,
                  { observerModel: '提取记忆', reflectorModel: '整理记忆', dropperModel: '清理旧记忆' }[key],
                  memoryDraft.models[key], next => {
                    editMemory(previous => ({ ...previous, models: { ...previous.models, [key]: { ...previous.models[key], ...next } } }))
                  }))}
                <div className="dsh-bh-field">
                  <h4 className="dsh-bh-memoryRouteTitle">备用模型</h4>
                  <p className="dsh-bh-hint">最多 4 个，按顺序尝试。</p>
                </div>
                {memoryDraft.fallbackModels.map((route, index) => (
                  <div className="dsh-bh-memoryFallback" key={index}>
                    {memoryRouteFields(`fallback-${index}`, `备用模型 ${index + 1}`, route, next => {
                      editMemory(previous => ({ ...previous, fallbackModels: previous.fallbackModels.map((current, position) => position === index ? { ...current, ...next } : current) }))
                    }, false)}
                    <Button type="button" variant="ghost" size="sm" className="dsh-bh-inlineAction" aria-label={`移除备用模型 ${index + 1}`}
                      onClick={() => { editMemory(previous => ({ ...previous, fallbackModels: previous.fallbackModels.filter((_, position) => position !== index) })) }}>移除</Button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm" disabled={writing || memoryDraft.fallbackModels.length >= MEMORY_MAX_FALLBACKS}
                  onClick={() => { editMemory(previous => previous.fallbackModels.length >= MEMORY_MAX_FALLBACKS ? previous : {
                    ...previous, fallbackModels: [...previous.fallbackModels, { ...memoryModelDraft(null), use: true }],
                  }) }}>添加备用模型</Button>
              </details>
              <details className="dsh-bh-memoryDetails">
                <summary>高级处理设置</summary>
                <div className="dsh-bh-fieldGrid">
                  {MEMORY_NUMBERS.map(({ key, label, min, max }) => (
                    <div className="dsh-bh-field" key={key}>
                      <label className="dsh-bh-label" htmlFor={`${ids}-memory-${key}`}>{label}</label>
                      <Input id={`${ids}-memory-${key}`} className="dsh-bh-inputLayout" type="number" min={min} max={max} step="1"
                        required value={memoryDraft.numbers[key]} aria-describedby={`${ids}-memory-schedule-hint`}
                        onChange={event => { editMemory(previous => ({ ...previous, numbers: { ...previous.numbers, [key]: event.target.value } })) }} />
                    </div>
                  ))}
                </div>
                <p id={`${ids}-memory-schedule-hint`} className="dsh-bh-hint">
                  长消息会分批提取。重试间隔大于 0 时，后台首次超时后自动重试一次，可能产生模型费用。再次失败后等待新的会话活动。
                </p>
                <div className="dsh-bh-field">
                  <div id={`${ids}-memory-subagents`} className="dsh-bh-fieldHead">
                    <span className="dsh-bh-label">记录子代理对话</span>
                    <Switch label="记录子代理对话" checked={memoryDraft.subagents} disabled={writing}
                      describedBy={`${ids}-memory-subagents-hint`}
                      onChange={subagents => { editMemory(previous => ({ ...previous, subagents })) }} />
                  </div>
                  <p id={`${ids}-memory-subagents-hint`} className="dsh-bh-hint">不影响普通分支会话。</p>
                </div>
              </details>
            </fieldset>
            <div className="dsh-bh-actions">
              <Button type="submit" variant="primary" size="sm"
                disabled={busy || !memoryDirty}>{writing ? '处理中…' : '保存记忆设置'}</Button>
              <Button type="button" variant="outline" size="sm" disabled={busy || (!memoryDirty && state.memoryInherited)}
                aria-label="恢复记忆预设" onClick={() => { void write('memory', { inherit: true }) }}>恢复预设值</Button>
            </div>
            {memorySaveError === null ? null : <p className="dsh-bh-msg dsh-bh-saveMessage" role="alert">{memorySaveError}</p>}
            {memoryNotice === null ? null : <p className="dsh-bh-dim dsh-bh-saveMessage" role="status">{memoryNotice}</p>}
          </form>
        )}
      </section>

      <details className="dsh-bh-card dsh-bh-memoryPanel" onToggle={event => setMemoryOpen(event.currentTarget.open)}>
        <summary className="dsh-bh-cardTitle">查看会话记忆</summary>
        <MemoryPanel expanded={memoryOpen} settingsKey={JSON.stringify([state.memoryInherited, state.memory])} />
      </details>

      <details className="dsh-bh-card dsh-bh-preview">
        <summary className="dsh-bh-cardTitle">本地压缩效果对比</summary>
        {preview && <p className="dsh-bh-hint">示例对话共 {preview.source.messages} 条消息，{formatTokens(preview.source.tokens)} tokens。</p>}
        {preview === null
          ? (
            <p className="dsh-bh-dim">
              {previewError === null ? '读取中…' : `无法加载示例：${previewError}`}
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
      </details>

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
