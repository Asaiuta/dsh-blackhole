/** Exercise the actual client component without a browser build or host React. */
import assert from 'node:assert/strict'
import { compileClient, flush, harness, response } from './client-harness.mjs'

const compiled = compileClient()

assert.equal(compiled.diagnostics?.length, 0, 'client TSX must transpile cleanly')

const memoryDefaults = {
  enabled: false, model: null, observerModel: null, reflectorModel: null, dropperModel: null, fallbackModels: [],
  observeAfterTokens: 8192, reflectAfterTokens: 32768, chunkMaxTokens: 16384, projectionMaxTokens: 2048,
  poolMaxTokens: 16384, timeoutMs: 30000, retryDelayMs: 30000, maxBatchesPerRun: 2, subagents: false,
}
const initialState = {
  mode: 'native',
  settings: { roundInterval: 0, retainRounds: 2, summaryModel: null },
  settingsInherited: true,
  memory: memoryDefaults,
  memoryInherited: true,
}
const preview = {
  source: { messages: 3, tokens: 100 },
  sides: Object.fromEntries(['blackhole', 'ledger', 'index'].map((mode) => [mode, { tokens: 20, totalLines: 2, text: mode }])),
}
function defaults(call) {
  if (call.url.pathname.endsWith('/state')) return response({ ok: true, state: initialState })
  if (call.url.pathname.endsWith('/preview')) return response({ ok: true, preview })
  if (call.url.pathname.endsWith('/models')) return response({ ok: true, providers: [{ id: 'route/main', name: 'Main' }], models: [] })
}

function assertOfficialControls(page) {
  const nodes = page.nodes()
  assert.equal(nodes.filter(node => ['input', 'select', 'button'].includes(node.type)).length, 0,
    'settings controls must use official Input, Switch and Button components')
  const inputs = nodes.filter(node => node.type === 'Input')
  assert.ok(inputs.length > 0, 'official Inputs must remain visible')
  const resolveHints = (value) => {
    assert.equal(typeof value, 'string', 'controls must retain their descriptions')
    assert.ok(value.trim(), 'control descriptions must not be empty')
    for (const id of value.split(' ')) {
      assert.ok(nodes.some(node => node.props?.id === id), `control hint ${id} must resolve`)
    }
  }
  for (const control of inputs) {
    assert.ok(nodes.some(node => node.type === 'label' && node.props.htmlFor === control.props.id),
      'every official Input retains its associated label')
    resolveHints(control.props['aria-describedby'])
    assert.equal(typeof control.props.value, 'string', 'Input values retain editable draft strings')
    assert.equal(typeof control.props.onChange, 'function')
    assert.equal(control.props.required, true)
    if (control.props.type === 'number') {
      assert.equal(control.props.step, '1')
      assert.ok(Number.isFinite(Number(control.props.min)))
      assert.ok(Number.isFinite(Number(control.props.max)))
    } else {
      assert.equal(control.props.type, 'text')
      assert.equal(control.props.maxLength, 256)
      assert.equal(control.props.autoComplete, 'off')
      assert.equal(control.props.spellCheck, false)
      assert.equal(control.props.pattern, undefined, 'provider and model IDs remain free text')
      assert.notEqual(control.props.readOnly, true, 'catalog suggestions must not lock manual IDs')
      assert.ok(nodes.some(node => node.type === 'datalist' && node.props.id === control.props.list),
        'provider and model suggestions retain their native list association')
    }
  }
  const switches = nodes.filter(node => node.type === 'Switch')
  assert.equal(switches.length, 7, 'every two-state setting uses one official Switch')
  for (const control of switches) {
    assert.ok(Object.keys(control.props).every(key => ['checked', 'onChange', 'label', 'disabled', 'describedBy'].includes(key)),
      'Switch receives only its supported official props; wrapper owns the old id')
    assert.equal(typeof control.props.checked, 'boolean')
    assert.equal(typeof control.props.onChange, 'function')
    assert.equal(typeof control.props.disabled, 'boolean')
    assert.equal(typeof control.props.label, 'string')
    assert.ok(control.props.label.trim(), 'Switch must provide its own accessible label')
    resolveHints(control.props.describedBy)
  }
  const buttons = nodes.filter(node => node.type === 'Button')
  assert.ok(buttons.length > 0, 'actions must use official Buttons')
  for (const control of buttons) {
    assert.ok(['primary', 'outline', 'ghost', 'toolbar'].includes(control.props.variant), 'Button variant must be official')
    assert.ok(['sm', 'md'].includes(control.props.size), 'Button size must be official')
    assert.ok(['button', 'submit'].includes(control.props.type), 'Button retains its native action type')
    if (control.props.type === 'button') assert.equal(typeof control.props.onClick, 'function')
    if (control.props.disabled !== undefined) assert.equal(typeof control.props.disabled, 'boolean')
  }
}

function assertNumberBounds(page, suffix, min, max) {
  const control = page.input(suffix)
  assert.equal(control.type, 'Input', `${suffix} must be an official Input`)
  assert.equal(control.props.type, 'number')
  assert.equal(String(control.props.min), String(min), `${suffix} retains its native minimum`)
  assert.equal(String(control.props.max), String(max), `${suffix} retains its native maximum`)
  assert.equal(control.props.step, '1')
}

const memoryNumberBounds = {
  observeAfterTokens: [1, 1_000_000], reflectAfterTokens: [1, 1_000_000],
  chunkMaxTokens: [256, 131_072], projectionMaxTokens: [128, 65_536],
  poolMaxTokens: [256, 1_000_000], timeoutMs: [100, 120_000],
  retryDelayMs: [0, 3_600_000], maxBatchesPerRun: [1, 8],
}

const saved = []
const basic = harness((call) => {
  if (call.url.pathname.endsWith('/settings')) {
    saved.push(call.body)
    const inherited = call.body.inherit === true
    return response({ ok: true, state: {
      ...initialState, settings: inherited ? initialState.settings : call.body, settingsInherited: inherited,
    } })
  }
  return defaults(call)
})
await flush()
assert.equal(basic.mode().props.options.length, 4, 'all four modes remain available')
assert.equal(basic.nodes().filter((node) => typeof node.type === 'function' && node.type.name === 'Pane').length, 3)
assertOfficialControls(basic)
const previewDetails = basic.get(node => node.type === 'details' && node.props.className.includes('dsh-bh-preview'))
assert.equal(previewDetails.props.open, undefined)
assert.equal(basic.nodes(previewDetails).filter(node => node.type?.name === 'Pane').length, 3)
const memoryDetails = basic.get(node => node.type === 'details' && node.props.className.includes('dsh-bh-memoryPanel'))
assert.equal(memoryDetails.props.open, undefined)
assert.equal(basic.get(node => node.type?.name === 'MemoryPanel').props.expanded, false)
for (const open of [true, false]) {
  memoryDetails.props.onToggle({ currentTarget: { open } })
  await flush()
  assert.equal(basic.get(node => node.type?.name === 'MemoryPanel').props.expanded, open)
}
assert.equal(basic.get(node => node.type?.name === 'MemoryPanel').props.settingsKey, JSON.stringify([true, memoryDefaults]))
assert.equal(basic.get(node => node.type === 'Button' && node.props.children === '保存压缩设置').props.disabled, true,
  'inherited starting values cannot overwrite summary settings before an explicit edit')
assert.equal(basic.get(node => node.type === 'Button' && node.props.children === '保存记忆设置').props.disabled, true,
  'inherited starting values cannot overwrite memory settings before an explicit edit')
assertNumberBounds(basic, 'interval', 0, 10000)
assertNumberBounds(basic, 'retain', 0, 10000)
for (const [key, [min, max]] of Object.entries(memoryNumberBounds)) {
  assertNumberBounds(basic, `memory-${key}`, min, max)
}
for (const suffix of ['summary-mode', 'memory-enabled', 'memory-model-use', 'memory-observerModel-use',
  'memory-reflectorModel-use', 'memory-dropperModel-use', 'memory-subagents']) {
  assert.equal(basic.input(suffix).type, 'Switch', `${suffix} wrapper exposes its official Switch`)
  assert.equal(basic.input(suffix).props.checked, false, `${suffix} starts inherited or disabled`)
}
basic.edit('retain', '10000')
await flush()
assert.equal(basic.get(node => node.type === 'Button' && node.props.children === '保存压缩设置').props.disabled, false,
  'an explicit summary edit enables saving')
basic.submit()
await flush()
assert.deepEqual(saved[0], { roundInterval: 0, retainRounds: 10000, summaryModel: null }, 'zero interval retains the independent retain setting')
basic.edit('summary-mode', 'custom')
await flush()
assert.equal(basic.input('summary-mode').props.checked, true, 'custom summary mode checks the Switch')
assert.equal(basic.input('max-tokens').props.value, '', 'first custom summary model requires an explicit output budget')
assertOfficialControls(basic)
assertNumberBounds(basic, 'max-tokens', 1, 1_000_000)
basic.edit('provider', ' route/main ')
basic.edit('model', 'unlisted/model')
basic.edit('max-tokens', '1024')
await flush()
basic.advance(250)
await flush()
assert.equal(basic.calls.at(-1).url.searchParams.get('provider'), 'route/main', 'base-relative API must retain provider query')
basic.submit()
await flush()
assert.deepEqual(saved[1].summaryModel, { provider: 'route/main', model: 'unlisted/model', maxTokens: 1024 })
basic.edit('interval', '10001')
await flush()
basic.submit()
await flush()
assert.equal(saved.length, 2, 'out-of-range interval must not be sent')
assert.match(basic.text(), /0–10000/)
assert.equal(basic.input('interval').props.value, '10001', 'invalid draft remains editable')
basic.get((node) => node.type === 'Button' && node.props['aria-label'] === '恢复压缩预设').props.onClick()
await flush()
assert.deepEqual(saved[2], { inherit: true }, 'restore sends only inherit')
assert.equal(basic.input('interval').props.value, '0')
assert.equal(basic.input('summary-mode').props.checked, false, 'restoring summary settings unchecks custom mode')
basic.unmount()

let refreshCount = 0
let staleRead
const drafts = harness((call) => {
  if (call.url.pathname.endsWith('/state') && ++refreshCount > 1) { staleRead = call; return }
  if (call.url.pathname.endsWith('/mode')) return response({ ok: true, state: { ...initialState, mode: call.body.mode } })
  if (call.url.pathname.endsWith('/settings')) return response({ ok: false, error: 'window budget exceeded' }, 400)
  return defaults(call)
}, { ignoreAbort: true })
await flush()
drafts.edit('interval', '7')
await flush()
drafts.focus()
await flush()
drafts.mode().props.onChange('ledger')
await flush()
assert.equal(staleRead.init.signal.aborted, true, 'writing aborts the obsolete state read')
staleRead.respond({ ok: true, state: { ...initialState, settings: { ...initialState.settings, roundInterval: 99 } } })
await flush()
assert.equal(drafts.mode().props.value, 'ledger', 'late GET cannot overwrite a successful mode switch')
assert.equal(drafts.input('interval').props.value, '7', 'mode switch and focus preserve draft')
drafts.submit()
await flush()
assert.match(drafts.text(), /window budget exceeded/)
assert.equal(drafts.input('interval').props.value, '7', 'save failure preserves draft')
drafts.focus()
await flush()
staleRead.respond({ ok: true, state: initialState })
await flush()
assert.match(drafts.text(), /window budget exceeded/, 'successful focus refresh does not erase save error')
assert.equal(drafts.input('interval').props.value, '7')
drafts.unmount()

const catalogCalls = new Map()
const catalogs = harness((call) => {
  if (call.url.pathname.endsWith('/models')) {
    const provider = call.url.searchParams.get('provider')
    if (provider) { catalogCalls.set(provider, call); return }
    return response({ ok: false, error: 'provider catalog offline' }, 503)
  }
  if (call.url.pathname.endsWith('/settings')) return response({ ok: true, state: { ...initialState, settings: call.body, settingsInherited: false } })
  return defaults(call)
}, { ignoreAbort: true })
await flush()
assert.equal(catalogs.mode().props.value, 'native', 'provider directory failure does not block state')
catalogs.edit('summary-mode', 'custom')
await flush()
catalogs.edit('provider', 'old')
await flush()
catalogs.advance(250)
await flush()
catalogs.edit('provider', 'new')
await flush()
catalogs.advance(250)
await flush()
catalogCalls.get('new').respond({ ok: true, providers: [], models: [{ provider: 'new', id: 'new-model', name: 'New model' }] })
await flush()
catalogCalls.get('old').respond({ ok: true, providers: [], models: [{ provider: 'old', id: 'old-model', name: 'Old model' }] })
await flush()
const modelOptions = catalogs.get((node) => node.type === 'datalist' && node.props.id.endsWith('-models')).props.children
assert.equal(modelOptions.length, 1)
assert.equal(modelOptions[0].props.value, 'new-model', 'late catalog cannot replace current-provider suggestions')
catalogs.edit('model', 'not-listed')
catalogs.edit('max-tokens', '1024')
await flush()
catalogs.submit()
await flush()
assert.equal(catalogs.calls.at(-1).body.summaryModel.model, 'not-listed', 'catalog failure must not prevent a manually entered model')
catalogs.unmount()

// Summary and memory routes share both pending and completed requests. Only a
// provider that has lost its last consumer may be cancelled.
{
  const lookups = []
  const page = harness(call => {
    if (call.url.pathname.endsWith('/models') && call.url.searchParams.has('provider')) {
      lookups.push(call)
      return
    }
    return defaults(call)
  }, { ignoreAbort: true })
  const providers = () => lookups.map(call => call.url.searchParams.get('provider'))
  async function change(field, value) {
    page.edit(field, value)
    await flush()
    page.advance(250)
    await flush()
  }
  await flush()
  page.edit('summary-mode', 'custom')
  page.edit('memory-model-use', 'custom')
  page.edit('memory-observerModel-use', 'custom')
  await flush()
  page.edit('provider', 'A')
  page.edit('memory-model-provider', ' A ')
  await change('memory-observerModel-provider', 'B')
  assert.deepEqual(providers(), ['A', 'B'])
  await change('memory-observerModel-provider', 'C')
  assert.deepEqual(providers(), ['A', 'B', 'C'])
  assert.equal(lookups[0].init.signal.aborted, false)
  assert.equal(lookups[1].init.signal.aborted, true)
  lookups[0].respond({ ok: true, models: [{ provider: 'A', id: 'shared', name: 'Shared' }] })
  lookups[2].respond({ ok: true, models: [] })
  await flush()
  const options = page.nodes().filter(node => node.type === 'option' && node.props.value === 'shared')
  assert.equal(options.length, 2, 'both routes receive the shared catalog')
  await change('memory-observerModel-provider', 'B')
  lookups[3].respond({ ok: false, error: 'B temporarily unavailable' }, 503)
  await flush()
  assert.match(page.visibleText(), /B temporarily unavailable/)
  await change('memory-observerModel-provider', 'C')
  await change('memory-observerModel-provider', 'B')
  assert.deepEqual(providers(), ['A', 'B', 'C', 'B', 'B'], 'cache empty successes but retry failures')
  lookups[1].respond({ ok: true, models: [{ provider: 'B', id: 'obsolete', name: 'Obsolete' }] })
  await flush()
  assert.doesNotMatch(page.text(), /obsolete/)
  page.unmount()
  assert.equal(lookups[4].init.signal.aborted, true)
  lookups[4].respond({ ok: true, models: [] })
  await flush()
  assert.equal(page.updatesAfterUnmount(), 0)
}

const timed = harness()
timed.advance(15_000)
await flush()
assert.match(timed.text(), /请求超过 15 秒/)
assert.equal(timed.get((node) => node.type === 'Button').props.disabled, false, 'timeout releases loading state')
assert.equal(timed.get((node) => node.type === 'Button').props.variant, 'ghost', 'retry uses the official action variant')
timed.unmount()

const disposed = harness(() => undefined, { ignoreAbort: true })
const pending = disposed.calls[0]
disposed.unmount()
assert.equal(pending.init.signal.aborted, true)
pending.respond({ ok: true, state: initialState })
await flush()
assert.equal(disposed.updatesAfterUnmount(), 0, 'late response must not update a disposed page')

const memorySaved = []
const memory = harness(call => {
  if (call.url.pathname.endsWith('/memory')) {
    memorySaved.push(call.body)
    return response({ ok: true, state: { ...initialState,
      memory: call.body.inherit === true ? memoryDefaults : call.body, memoryInherited: call.body.inherit === true,
    } })
  }
  return defaults(call)
})
await flush()
memory.edit('interval', '9')
memory.edit('memory-enabled', 'enabled')
await flush()
assert.equal(memory.get(node => node.type === 'Button' && node.props.children === '保存记忆设置').props.disabled, false,
  'an explicit memory edit enables saving')
memory.submitMemory()
await flush()
assert.equal(memorySaved.length, 0, 'enabled memory without an independent candidate is rejected locally')
assert.match(memory.text(), /请先选择记忆模型/)
memory.edit('memory-model-use', 'custom')
await flush()
memory.edit('memory-model-provider', ' route\/main ')
memory.edit('memory-model-model', 'memory/unlisted')
await flush()
memory.advance(250)
await flush()
memory.submitMemory()
await flush()
assert.deepEqual(memorySaved[0], { ...memoryDefaults, enabled: true, model: { provider: 'route/main', model: 'memory/unlisted', maxTokens: 2048 } })
assert.equal(memory.input('interval').props.value, '9', 'OM saves preserve the independently edited summary draft')
assert.equal(memory.input('memory-enabled').props.checked, true, 'enabled memory checks the Switch')
assert.equal(memory.input('memory-model-use').props.checked, true, 'custom memory model checks the Switch')
assertNumberBounds(memory, 'memory-model-max-tokens', 1, 65536)
assertOfficialControls(memory)
assert.match(memory.text(), /记忆设置已保存/)
assert.equal(memory.get(node => node.type?.name === 'MemoryPanel').props.settingsKey, JSON.stringify([false, memorySaved[0]]))
memory.edit('memory-observerModel-use', 'custom')
await flush()
memory.edit('memory-observerModel-provider', 'observer')
memory.edit('memory-observerModel-model', 'different')
memory.edit('memory-observerModel-max-tokens', '65537')
await flush()
memory.submitMemory()
await flush()
assert.equal(memorySaved.length, 1, 'a stage budget above the production limit is not sent')
assert.match(memory.text(), /1–65536/)
memory.edit('memory-observerModel-max-tokens', '1024')
memory.edit('memory-subagents', 'enabled')
memory.edit('memory-chunkMaxTokens', '32768')
await flush()
assert.equal(memory.input('memory-observerModel-use').props.checked, true, 'custom observer model checks the Switch')
assert.equal(memory.input('memory-subagents').props.checked, true, 'enabled subagent recording checks the Switch')
assertNumberBounds(memory, 'memory-observerModel-max-tokens', 1, 65536)
const addFallback = () => memory.get(node => node.type === 'Button' && node.props.children === '添加备用模型')
for (let index = 0; index < 4; index++) {
  addFallback().props.onClick()
  await flush()
  memory.edit(`memory-fallback-${index}-provider`, `fallback-${index}`)
  memory.edit(`memory-fallback-${index}-model`, `model-${index}`)
  await flush()
  assertNumberBounds(memory, `memory-fallback-${index}-max-tokens`, 1, 65536)
}
assert.equal(addFallback().props.disabled, true, 'the UI limits explicit fallbacks to four')
memory.submitMemory()
await flush()
assert.deepEqual(memorySaved[1].observerModel, { provider: 'observer', model: 'different', maxTokens: 1024 })
assert.equal(memorySaved[1].chunkMaxTokens, 32768)
assert.equal(memorySaved[1].subagents, true)
assert.deepEqual(memorySaved[1].fallbackModels.map(model => model.provider), ['fallback-0', 'fallback-1', 'fallback-2', 'fallback-3'])
assertOfficialControls(memory)
memory.get(node => node.type === 'Button' && node.props['aria-label'] === '移除备用模型 2').props.onClick()
await flush()
memory.submitMemory()
await flush()
assert.deepEqual(memorySaved[2].fallbackModels.map(model => model.provider), ['fallback-0', 'fallback-2', 'fallback-3'], 'removal preserves fallback priority')
memory.get(node => node.type === 'Button' && node.props['aria-label'] === '恢复记忆预设').props.onClick()
await flush()
assert.deepEqual(memorySaved[3], { inherit: true })
assert.equal(memory.input('memory-enabled').props.checked, false, 'restoring memory settings unchecks enabled memory')
assert.equal(memory.input('memory-model-use').props.checked, false, 'restoring memory settings unchecks custom models')
assert.equal(memory.input('memory-subagents').props.checked, false, 'restoring memory settings unchecks subagent recording')
assert.equal(memory.input('interval').props.value, '9', 'restoring OM does not reset the summary draft')
memory.unmount()

const memoryCatalogCalls = new Map()
let pendingMemoryWrite
const memoryRaces = harness(call => {
  if (call.url.pathname.endsWith('/models') && call.url.searchParams.has('provider')) {
    memoryCatalogCalls.set(call.url.searchParams.get('provider'), call)
    return
  }
  if (call.url.pathname.endsWith('/memory')) { pendingMemoryWrite = call; return }
  if (call.url.pathname.endsWith('/mode')) return response({ ok: true, state: { ...initialState, mode: call.body.mode } })
  return defaults(call)
}, { ignoreAbort: true })
await flush()
memoryRaces.edit('memory-model-use', 'custom')
await flush()
memoryRaces.edit('memory-model-provider', 'old-memory')
await flush()
memoryRaces.advance(250)
await flush()
memoryRaces.edit('memory-model-provider', 'new-memory')
memoryRaces.edit('memory-model-model', 'manual-model')
await flush()
memoryRaces.advance(250)
await flush()
memoryCatalogCalls.get('new-memory').respond({ ok: true, models: [{ provider: 'new-memory', id: 'new-memory-model', name: 'New memory' }] })
await flush()
memoryCatalogCalls.get('old-memory').respond({ ok: true, models: [{ provider: 'old-memory', id: 'old-memory-model', name: 'Old memory' }] })
await flush()
const memoryOptions = memoryRaces.get(node => node.type === 'datalist' && node.props.id.endsWith('-memory-model-models')).props.children
assert.equal(memoryOptions[0].props.value, 'new-memory-model', 'late OM catalogs cannot change current-route suggestions')
assert.equal(memoryRaces.input('memory-model-model').props.value, 'manual-model', 'suggestions never overwrite the chosen model')
memoryRaces.submitMemory()
await flush()
const pendingCount = memoryRaces.calls.length
memoryRaces.submitMemory()
memoryRaces.mode().props.onChange('ledger')
await flush()
assert.equal(memoryRaces.calls.length, pendingCount, 'memory, mode and summary writes share one serialization lock')
pendingMemoryWrite.respond({ ok: false, error: 'memory model validation failed' }, 400)
await flush()
assert.match(memoryRaces.text(), /memory model validation failed/)
assert.equal(memoryRaces.input('memory-model-model').props.value, 'manual-model', 'failed OM saves retain the draft')
memoryRaces.focus()
await flush()
assert.equal(memoryRaces.input('memory-model-model').props.value, 'manual-model', 'focus refresh preserves a dirty OM draft')
assert.match(memoryRaces.text(), /memory model validation failed/, 'focus refresh does not erase the write error')
memoryRaces.submitMemory()
await flush()
const snapshot = pendingMemoryWrite.body
memoryRaces.edit('memory-model-model', 'newer-draft')
await flush()
pendingMemoryWrite.respond({ ok: true, state: { ...initialState, memory: snapshot, memoryInherited: false } })
await flush()
assert.equal(memoryRaces.input('memory-model-model').props.value, 'newer-draft', 'a save acknowledgement does not replace a newer OM edit')
memoryRaces.unmount()
assert.equal(memoryRaces.updatesAfterUnmount(), 0)

const oldHost = harness(call => {
  if (call.url.pathname.endsWith('/state')) {
    const { memory, memoryInherited, ...oldState } = initialState
    return response({ ok: true, state: oldState })
  }
  return defaults(call)
})
await flush()
assert.match(oldHost.text(), /记忆设置不可用/)
assert.equal(oldHost.mode().props.value, 'native', 'an old host still exposes the original settings without pretending OM works')
oldHost.unmount()

console.log('client-settings: PASS (official Input/Button/Switch contracts, native boundaries, independent OM drafts, budgets, fallback order, model races, write serialization, inheritance, errors, disposal, labels, preview)')
