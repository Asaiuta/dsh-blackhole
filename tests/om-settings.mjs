/** Compile only backend artifacts in isolation, then exercise the real settings/lifetime paths. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { setImmediate as nextImmediate } from 'node:timers/promises'
import { build } from 'esbuild'
import { Context } from '@deepseek-ai/cordis'
import { createMemoryFixture, appendTurn, deferred, bounded } from './om-checkpoint.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = await mkdtemp(join(project, '.om-settings-test-'))
const require = createRequire(import.meta.url)
const summaryLeaves = new Set(['answered-route', 'config', 'summarizer'].map(name => `@deepseek-ai/dsh-compaction-basic/src/${name}.ts`))
try {
  await build({
    entryPoints: ['index', 'native-summary', 'om-runtime', 'tools-plugin', 'http-plugin'].map(name => join(project, 'src', `${name}.ts`)),
    outdir: output, bundle: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent',
    plugins: [{ name: 'host-services', setup(builder) {
      builder.onResolve({ filter: /^\.\/(native-summary|om-runtime)\.js$/ }, ({ path }) => ({ path, external: true }))
      builder.onResolve({ filter: /^@deepseek-ai\// }, ({ path, importer }) => {
        if (summaryLeaves.has(path)) return { path: require.resolve(path) }
        if (path === '@deepseek-ai/dsh-util-values') return { path: require.resolve(path, { paths: [dirname(importer)] }) }
        return { path, external: true }
      })
    } }],
  })
  const moduleUrl = pathToFileURL(join(output, 'index.js')).href
  const api = await import(moduleUrl)
  const Tools = await import(pathToFileURL(join(output, 'tools-plugin.js')).href)
  const Http = await import(pathToFileURL(join(output, 'http-plugin.js')).href)
  const { DEFAULT_MEMORY_SETTINGS: defaults, normalizeMemorySettings: normalize, getModeController,
    RUNTIME_MEMORY_SETTINGS_FILE: filename, RoutingCompactionEngine: Engine } = api
  const selected = (overrides = {}) => ({ ...defaults, enabled: true, model: { provider: 'memory', model: 'selected', maxTokens: 2048 }, ...overrides })
  const directory = name => join(output, 'state', name)

  assert.deepEqual(defaults, {
    enabled: false, model: null, observerModel: null, reflectorModel: null, dropperModel: null, fallbackModels: [],
    observeAfterTokens: 8192, reflectAfterTokens: 32768, chunkMaxTokens: 16384, projectionMaxTokens: 2048,
    poolMaxTokens: 16384, timeoutMs: 30000, retryDelayMs: 30000, maxBatchesPerRun: 2, subagents: false,
  })
  assert.deepEqual(normalize(selected({ model: { provider: ' memory ', model: ' chosen ' } })).model,
    { provider: 'memory', model: 'chosen', maxTokens: 2048 })
  for (const bad of [null, [], {}, { ...defaults, enabled: true }, { ...defaults, surprise: true },
    { ...defaults, model: {} }, { ...defaults, model: { provider: 'p', model: 'm', maxTokens: null } },
    { ...defaults, model: { provider: 'p', model: 'm', maxTokens: 65537 } },
    { ...defaults, model: { provider: 'p', model: 'm', apiKey: 'secret' } },
    { ...defaults, model: { provider: 'p', model: 'x'.repeat(257) } },
    { ...defaults, fallbackModels: Array(5).fill({ provider: 'p', model: 'm' }) },
    { ...defaults, fallbackModels: [null] }, { ...defaults, subagents: null }]) assert.throws(() => normalize(bad))
  for (const key of ['observeAfterTokens', 'reflectAfterTokens', 'chunkMaxTokens', 'projectionMaxTokens',
    'poolMaxTokens', 'timeoutMs', 'retryDelayMs', 'maxBatchesPerRun']) {
    for (const value of [null, undefined, NaN, Infinity, -1, 1.5, 4_000_000]) assert.throws(() => normalize({ ...defaults, [key]: value }), key)
  }
  const candidates = api.resolveMemorySettings(normalize(selected({
    observerModel: { provider: 'memory', model: 'observer' },
    fallbackModels: [{ provider: 'memory', model: 'selected' }, { provider: 'memory', model: 'backup' }],
  })))
  assert.deepEqual(candidates.models.observer.map(model => model.model), ['observer', 'selected', 'backup'])
  assert.deepEqual(candidates.models.reflector.map(model => model.model), ['selected', 'backup'])

  const controller = getModeController(directory('persisted'))
  // Previous defaults are still valid explicit choices, including across a restart.
  const previous = { observeAfterTokens: 4096, reflectAfterTokens: 8192, chunkMaxTokens: 8192, poolMaxTokens: 8192 }
  const preset = api.memorySettingsFromConfig({ observeAfterTokens: previous.observeAfterTokens })
  assert.deepEqual(preset, { ...defaults, observeAfterTokens: 4096 }, 'only omitted preset values inherit the new defaults')
  const input = selected({ ...previous, fallbackModels: [{ provider: 'memory', model: 'backup', maxTokens: 1024 }] })
  controller.setMemorySettings(input)
  const snapshot = controller.getMemorySettings()
  input.model.model = 'mutated'
  input.fallbackModels[0].model = 'mutated'
  const persistedConfig = api.resolveMemorySettings(snapshot)
  for (const [key, value] of Object.entries(previous)) assert.equal(persistedConfig[key], value, key)
  assert.equal(snapshot.model.model, 'selected')
  assert.equal(snapshot.fallbackModels[0].model, 'backup')
  for (const value of [snapshot, snapshot.model, snapshot.fallbackModels, snapshot.fallbackModels[0]]) assert.ok(Object.isFrozen(value))
  assert.throws(() => { snapshot.fallbackModels.push(snapshot.model) }, TypeError)
  controller.setSettings({ roundInterval: 4, retainRounds: 2, summaryModel: null })
  controller.setSettings(null)
  controller.setMode('ledger')
  assert.equal(controller.getMemorySettings(), snapshot, 'legacy three-field changes do not clear OM')
  assert.equal(getModeController(join(directory('persisted'), '.')), controller)
  const saved = JSON.parse(await readFile(join(directory('persisted'), filename), 'utf8'))
  assert.deepEqual(saved, { version: 1, settings: snapshot })
  const restart = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {getModeController} from ${JSON.stringify(moduleUrl)};process.stdout.write(JSON.stringify(getModeController(process.argv[1]).getMemorySettings()))`, directory('persisted')], { encoding: 'utf8' })
  assert.equal(restart.status, 0, restart.stderr)
  assert.deepEqual(JSON.parse(restart.stdout), snapshot, 'a new process restores OM separately')
  controller.setMemorySettings(null)
  assert.deepEqual(JSON.parse(await readFile(join(directory('persisted'), filename), 'utf8')), { version: 1, settings: null })
  for (const [name, text] of [['corrupt', '{'], ['future', '{"version":9,"settings":{}}'], ['invalid', '{"version":1,"settings":{}}']]) {
    await mkdir(directory(name), { recursive: true })
    await writeFile(join(directory(name), filename), text)
    assert.equal(getModeController(directory(name)).getMemorySettings(), null)
  }

  const staged = getModeController(directory('listeners'))
  const publications = []
  let effective = null
  const remove = staged.subscribeMemory(value => { publications.push(value); effective = value })
  const fail = staged.subscribeMemory(value => { if (value !== null) throw new Error('registry collision') })
  assert.throws(() => staged.setMemorySettings(selected()), /registry collision/)
  assert.equal(staged.getMemorySettings(), null)
  assert.equal(effective, null, 'prior listeners roll back after a later listener fails')
  assert.deepEqual(publications.map(value => value?.enabled ?? null), [null, true, null])
  await assert.rejects(readFile(join(directory('listeners'), filename)), { code: 'ENOENT' })
  fail()
  staged.setMemorySettings(selected())
  assert.equal(effective, staged.getMemorySettings())
  remove()
  let rollbackArmed = false
  const rollbackFailure = staged.subscribeMemory(value => { if (rollbackArmed && value !== null) throw new Error('failed restore') })
  const reject = staged.subscribeMemory(value => { if (value === null) throw new Error('failed target') })
  rollbackArmed = true
  assert.throws(() => staged.setMemorySettings(null), AggregateError)
  assert.equal(staged.getMemorySettings().enabled, true)
  rollbackFailure(); reject()
  const reentrant = staged.subscribeMemory(value => { if (value === null) staged.setMemorySettings(selected()) })
  assert.throws(() => staged.setMemorySettings(null), /cannot reenter/)
  reentrant()
  assert.throws(() => staged.subscribeMemory(() => { throw new Error('immediate rejection') }), /immediate rejection/)
  staged.setMemorySettings(null)
  const disk = getModeController(directory('disk-failure'))
  await mkdir(join(directory('disk-failure'), filename), { recursive: true })
  let diskEffective = null
  disk.subscribeMemory(value => { diskEffective = value })
  assert.throws(() => disk.setMemorySettings(selected()))
  assert.equal(disk.getMemorySettings(), null)
  assert.equal(diskEffective, null, 'disk failures roll back listener state')

  // Real HTTP host entry: model catalog/registration/window checks never call completion.
  const httpContext = new Context()
  const httpController = getModeController(directory('http'))
  const routes = []
  const lookups = []
  const slowLookup = deferred(), slowStarted = deferred()
  const abortedLookup = deferred(), abortStarted = deferred(), abortClosed = deferred()
  let watchAbort = false
  const inherited = normalize(selected({ model: { provider: 'memory', model: 'yaml', maxTokens: 1024 } }))
  httpContext.provide('webServer', { register(route) { routes.push(route); return () => { routes.splice(routes.indexOf(route), 1) } } })
  httpContext.provide('compaction', { modeController: httpController, defaultSettings: { roundInterval: 0, retainRounds: 1, summaryModel: null },
    defaultMemorySettings: inherited, renderPreview: () => ({ source: { tokens: 1, messages: 1 }, sides: {} }) })
  httpContext.provide('llm', {
    listProviders: () => [{ id: 'memory', name: 'Memory provider' }],
    listModels: async provider => [{ provider, id: 'selected', name: 'Selected model' }],
    resolveModelInfo: async (provider, model, signal) => {
      signal.throwIfAborted(); lookups.push({ provider, model })
      if (model === 'missing') throw new Error('unregistered model')
      if (model.startsWith('slow-')) { slowStarted.resolve(); await slowLookup.promise }
      if (model === 'abort-gate') { abortStarted.resolve(); await abortedLookup.promise }
      return { context: { contextWindow: 8192 } }
    },
    stream() { throw new Error('settings must never invoke completion') },
  })
  Http.apply(httpContext)
  const server = createServer((request, response) => {
    if (watchAbort) response.once('close', () => abortClosed.resolve())
    const route = routes.find(route => route.path === new URL(request.url, 'http://localhost').pathname)
    if (!route) { response.writeHead(404); response.end(); return }
    void route.handler(request, response).catch(error => { response.writeHead(500); response.end(String(error)) })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}/blackhole-mode`
  const call = async (leaf, body, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(`${origin}/${leaf}`, { method, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
    return { status: response.status, body: await response.json() }
  }
  try {
    const initial = (await call('state')).body.state
    assert.equal(initial.memoryInherited, true); assert.deepEqual(initial.memory, inherited)
    assert.equal((await call('memory')).status, 405)
    assert.deepEqual((await call('models?provider=memory')).body.models, [{ provider: 'memory', id: 'selected', name: 'Selected model' }])
    const valid = selected({ model: { provider: 'memory', model: 'selected' } })
    const accepted = await call('memory', valid)
    assert.equal(accepted.status, 200)
    assert.equal(accepted.body.state.memoryInherited, false)
    assert.equal(accepted.body.state.memory.model.maxTokens, 2048)
    assert.deepEqual(lookups, [{ provider: 'memory', model: 'selected' }])
    const lookupCount = lookups.length
    const offlineDisabled = await call('memory', { ...defaults, model: { provider: 'absent', model: 'missing' } })
    assert.equal(offlineDisabled.status, 200, 'disabling remains possible when the provider was removed')
    assert.equal(lookups.length, lookupCount, 'disable performs only local validation')
    const longestRoute = { provider: 'p'.repeat(256), model: 'm'.repeat(256), maxTokens: 65536 }
    const longest = { ...defaults, model: longestRoute, observerModel: longestRoute, reflectorModel: longestRoute,
      dropperModel: longestRoute, fallbackModels: Array(4).fill(longestRoute) }
    assert.ok(Buffer.byteLength(JSON.stringify(longest)) > 4096)
    assert.equal((await call('memory', longest)).status, 200, 'eight maximum-length routes fit the independent body limit')
    assert.equal((await call('memory', valid)).status, 200)
    const before = httpController.getMemorySettings()
    for (const invalid of [[], null, '', 'broken', '42', {}, { inherit: false }, { inherit: true, enabled: false },
      { ...valid, timeoutMs: null }, { ...valid, model: { provider: 'absent', model: 'selected' } },
      { ...valid, model: { provider: 'memory', model: 'missing' } },
      { ...valid, model: { provider: 'memory', model: 'selected', maxTokens: 8192 } },
      { ...valid, fallbackModels: [{ provider: 'memory', model: 'missing' }] },
      { ...valid, pad: 'x'.repeat(17000) }, { ...valid, pad: '中'.repeat(6000) }]) {
      assert.equal((await call('memory', invalid)).status, 400)
      assert.equal(httpController.getMemorySettings(), before, 'invalid request never publishes')
    }
    assert.equal((await call('settings', { roundInterval: 0, retainRounds: 1, summaryModel: null })).status, 200)
    assert.equal(httpController.getMemorySettings(), before)
    const failed = httpController.subscribeMemory(value => { if (value?.model?.model === 'collision') throw new Error('recall conflict') })
    const refused = await call('memory', selected({ model: { provider: 'memory', model: 'collision' } }))
    assert.equal(refused.status, 500); assert.match(refused.body.error, /recall conflict/)
    assert.equal(httpController.getMemorySettings(), before)
    failed()
    const concurrent = selected({ model: { provider: 'memory', model: 'slow-shared' },
      observerModel: { provider: 'memory', model: 'slow-observer' }, reflectorModel: { provider: 'memory', model: 'slow-reflector' },
      dropperModel: { provider: 'memory', model: 'slow-dropper' },
      fallbackModels: Array.from({ length: 4 }, (_, index) => ({ provider: 'memory', model: `slow-fallback-${index}` })) })
    const lookupStart = lookups.length
    const pendingValidation = call('memory', concurrent)
    await bounded(slowStarted.promise, 'concurrent validation starts')
    assert.equal(lookups.length - lookupStart, 8, 'all independent model checks start concurrently')
    const timedOut = await bounded(pendingValidation, 'whole-request lookup deadline', 12_000)
    assert.equal(timedOut.status, 400); assert.match(timedOut.body.error, /timed out/)
    assert.equal(httpController.getMemorySettings(), before)
    slowLookup.resolve(); await nextImmediate()
    assert.equal(httpController.getMemorySettings(), before, 'late lookup completion after timeout cannot enable OM')
    watchAbort = true
    const cancel = new AbortController()
    const disconnected = fetch(`${origin}/memory`, { method: 'POST', body: JSON.stringify(selected({ model: { provider: 'memory', model: 'abort-gate' } })), signal: cancel.signal })
    await bounded(abortStarted.promise, 'aborted request reaches validation')
    cancel.abort()
    await assert.rejects(disconnected, error => error.name === 'AbortError')
    await bounded(abortClosed.promise, 'server observes response close')
    watchAbort = false
    abortedLookup.resolve(); await nextImmediate(); await nextImmediate()
    assert.equal(httpController.getMemorySettings(), before, 'disconnect cancels publication even when lookup ignores abort')
    assert.deepEqual(JSON.parse(await readFile(join(directory('http'), filename), 'utf8')).settings, before)
    const restored = await call('memory', { inherit: true })
    assert.equal(restored.status, 200); assert.deepEqual(restored.body.state.memory, inherited)
    assert.equal(restored.body.state.memoryInherited, true)
    assert.equal(routes.length, 9)
    assert.deepEqual(routes.filter(route => route.path.includes('/memory/')).map(route => route.path).sort(),
      ['/blackhole-mode/memory/run', '/blackhole-mode/memory/sessions', '/blackhole-mode/memory/view'],
      'dashboard routes share the settings host lifetime')
  } finally { slowLookup.resolve(); abortedLookup.resolve(); await new Promise(resolve => server.close(resolve)); await httpContext.fiber.dispose() }
  assert.equal(routes.length, 0)

  // Hold the actual dynamic module import at top-level await to emulate a slow loader.
  const importGate = deferred()
  const importKey = Symbol.for('dsh-blackhole.test-memory-import')
  globalThis[importKey] = importGate
  const runtimePath = join(output, 'om-runtime.js')
  await writeFile(runtimePath, `await globalThis[Symbol.for('dsh-blackhole.test-memory-import')]?.promise;\n${await readFile(runtimePath, 'utf8')}`)
  const f = await createMemoryFixture()
  let engineFiber, toolsFiber, removeTools
  const workerStart = deferred(), workerRelease = deferred()
  let liveHooks = 0, releases = 0, registrations = 0, conflict = false
  const hot = (model, overrides = {}) => selected({ model: { provider: 'memory', model, maxTokens: 2048 },
    observeAfterTokens: 1, reflectAfterTokens: 1_000_000, poolMaxTokens: 1_000_000,
    timeoutMs: 1000, retryDelayMs: 0, projectionMaxTokens: 512, ...overrides })
  try {
    const session = await f.newSession()
    const first = appendTurn(session, 1, 'The parser decision was verified. '.repeat(600)).source
    engineFiber = await f.context.plugin(Engine, { auto: false, stateDir: directory('live'), memory: { model: { provider: 'memory', model: 'yaml' } } })
    const engine = f.context.get('compaction')
    assert.equal(engine.memoryEnabled, false)
    const ownerContext = engine.ctx
    const originalOn = ownerContext.on
    let registrationDepth = 0
    const observe = original => function (...args) {
      if (registrationDepth > 0) return original.apply(this, args)
      registrationDepth++
      let dispose
      try { dispose = original.apply(this, args) } finally { registrationDepth-- }
      liveHooks++
      let live = true
      return (...disposeArgs) => { if (live) { live = false; liveHooks-- } return dispose(...disposeArgs) }
    }
    ownerContext.on = observe(originalOn)
    removeTools = f.context.provide('tools', { register() {
      if (conflict) throw new Error('canonical recall collision')
      registrations++; return () => { releases++ }
    } })
    toolsFiber = await f.context.plugin(Tools)
    assert.equal(registrations, 0)
    engine.modeController.setMemorySettings(hot('late-old'))
    const late = engine.getMemoryRuntime()
    engine.modeController.setMemorySettings({ ...defaults })
    engine.modeController.setMemorySettings(hot('latest'))
    const latest = engine.getMemoryRuntime()
    importGate.resolve()
    assert.equal(await bounded(late, 'stale import'), undefined)
    const runtime = await bounded(latest, 'current import')
    assert.equal(runtime.config.models.observer[0].model, 'latest')
    await bounded(runtime.whenIdle(session), 'initial memory')
    assert.ok(f.calls.every(call => call.model === 'latest'), 'late imports cannot start an old model')
    assert.equal(liveHooks, 5, 'one runtime owns five event hooks')
    assert.equal(runtime.disposers.length, 6, 'the runtime also owns its lifetime effect disposer')
    await runtime.dispose()
    assert.equal(liveHooks, 0, 'manual dispose unregisters hooks while the engine fiber stays live')
    engine.modeController.setMemorySettings(defaults)
    assert.equal(releases, 2)
    conflict = true
    assert.throws(() => engine.modeController.setMemorySettings(hot('collision')), /recall collision/)
    await nextImmediate()
    assert.equal(engine.memoryEnabled, false)
    assert.equal(liveHooks, 0)
    conflict = false
    const liveFilename = join(directory('live'), filename)
    await rm(liveFilename)
    await mkdir(liveFilename)
    const diskRegistrations = registrations, diskReleases = releases
    assert.throws(() => engine.modeController.setMemorySettings(hot('disk-failure')))
    await nextImmediate()
    assert.equal(engine.memoryEnabled, false)
    assert.equal(liveHooks, 0)
    assert.equal(registrations, diskRegistrations + 1)
    assert.equal(releases, diskReleases + 1, 'disk failure undoes native recall registration')
    await rm(liveFilename, { recursive: true })
    engine.modeController.setMemorySettings(hot('old-owner'))
    const old = await engine.getMemoryRuntime()
    await old.whenIdle(session)
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = async ({ request }) => { if (request.model === 'old-owner') { workerStart.resolve(); await workerRelease.promise } }
    const second = appendTurn(session, 2, 'The parser result was independently verified.').source
    await bounded(workerStart.promise, 'old worker starts')
    engine.modeController.setMemorySettings(hot('new-owner'))
    const successor = await engine.getMemoryRuntime()
    await bounded(successor.whenIdle(session), 'replacement worker')
    assert.equal(f.calls.find(call => call.model === 'old-owner').signal.aborted, true)
    workerRelease.resolve(); await nextImmediate(); await successor.whenIdle(session)
    const records = (await session.readEvents()).filter(event => event.type === api.OM_OBSERVATIONS)
    assert.equal(records.filter(record => record.data.throughSeq === second.seq).length, 1)
    assert.equal(records.find(record => record.data.throughSeq === second.seq).data.usage.model, 'new-owner')
    assert.equal(liveHooks, 5, 'model replacement does not accumulate hooks')

    // Native compaction already in flight must not inject an obsolete projection after disable.
    const summaryStart = deferred(), summaryRelease = deferred()
    const memoryStream = f.context.llm.stream
    f.context.llm.stream = request => request.purpose === 'blackhole-memory' ? memoryStream(request) : (async function* () {
      summaryStart.resolve(); await summaryRelease.promise
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Parser decision retained. Continue verification.' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
    session.append('turn/start', { turn: 3 })
    const summary = engine.compactRegion(first.seq, first.seq, { id: session.id, session, options: { provider: 'conversation', model: 'main' } })
    await bounded(summaryStart.promise, 'native summary begins')
    engine.modeController.setMemorySettings(defaults)
    summaryRelease.resolve()
    const result = await bounded(summary, 'summary after disable')
    assert.ok(!result.summary.some(block => block.type === 'text' && block.text.includes('dsh-blackhole:om:v2:start')))
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    for (let index = 0; index < 4; index++) {
      engine.modeController.setMemorySettings(hot(`repeat-${index}`))
      const current = await engine.getMemoryRuntime(); await current.whenIdle(session)
      assert.equal(liveHooks, 5)
      assert.equal(current.disposers.length, 6)
      engine.modeController.setMemorySettings(defaults)
      assert.equal(liveHooks, 0)
    }
    engine.modeController.setMode('ledger')
    const localRegistrations = registrations
    engine.modeController.setMemorySettings(hot('local'))
    await engine.getMemoryRuntime()
    engine.modeController.setMemorySettings(defaults)
    assert.equal(registrations, localRegistrations, 'local mode already has one recall registration')
    engine.modeController.setMode('native')
    assert.equal(releases, registrations)
    engine.modeController.setMemorySettings(null)
    assert.equal(engine.memoryEnabled, false)
    assert.equal(engine.memoryConfig.models.observer[0].model, 'yaml')
    await toolsFiber.dispose(); toolsFiber = undefined
    engine.modeController.setMemorySettings(hot('after-tools-unload'))
    await engine.getMemoryRuntime()
    assert.equal(releases, registrations, 'tool teardown removes both subscriptions')
    delete f.control.beforeStream
    f.control.streamFailure = new Error('old model unavailable')
    engine.modeController.setMemorySettings(hot('failure', { retryDelayMs: 60000 }))
    const failedRuntime = await engine.getMemoryRuntime()
    const failedSource = appendTurn(session, 4, 'A replacement model must retain this verified result.').source
    await failedRuntime.whenIdle(session)
    assert.match((await failedRuntime.status(session)).error, /old model unavailable/)
    delete f.control.streamFailure
    engine.modeController.setMemorySettings(hot('recovered', { retryDelayMs: 60000 }))
    const recovered = await engine.getMemoryRuntime()
    await bounded(recovered.whenIdle(session), 'hot model switch clears own backoff')
    assert.equal((await recovered.status(session)).confirmedThroughSeq, failedSource.seq)
    assert.ok(f.calls.some(call => call.model === 'recovered'), 'the new model does not inherit the old model retry delay')

    // A committed but unconfirmed batch survives the hot model switch without another paid call.
    f.control.beforeFlush = ({ events }) => {
      if (!events.some(event => event.type === api.OM_OBSERVATIONS)) return
      delete f.control.beforeFlush
      throw new Error('pending checkpoint')
    }
    engine.modeController.setMemorySettings(hot('pending'))
    const pendingRuntime = await engine.getMemoryRuntime()
    const pendingSource = appendTurn(session, 5, 'Confirm this already committed record before spending another model call.').source
    await pendingRuntime.whenIdle(session)
    assert.equal(typeof (await pendingRuntime.status(session)).pendingRecordSeq, 'number')
    const paidCalls = f.calls.length
    engine.modeController.setMemorySettings(hot('confirmation-only'))
    const confirmation = await engine.getMemoryRuntime()
    await bounded(confirmation.whenIdle(session), 'confirm inherited pending batch')
    assert.equal((await confirmation.status(session)).confirmedThroughSeq, pendingSource.seq)
    assert.equal((await confirmation.status(session)).pendingRecordSeq, undefined)
    assert.equal(f.calls.length, paidCalls, 'model changes do not discard pending confirmation')
  } finally {
    importGate.resolve(); workerRelease.resolve(); delete globalThis[importKey]
    await toolsFiber?.dispose(); removeTools?.(); await engineFiber?.dispose(); await f.dispose()
  }
  assert.equal(liveHooks, 0)

  // Each loaded engine keeps its own YAML; the host override fans out to both.
  const left = await createMemoryFixture(), right = await createMemoryFixture()
  let leftFiber, rightFiber
  try {
    const sharedDirectory = directory('shared-engines')
    leftFiber = await left.context.plugin(Engine, { auto: false, stateDir: sharedDirectory, memory: { model: { provider: 'memory', model: 'left-yaml' } } })
    rightFiber = await right.context.plugin(Engine, { auto: false, stateDir: sharedDirectory, memory: { model: { provider: 'memory', model: 'right-yaml' } } })
    const leftEngine = left.context.get('compaction'), rightEngine = right.context.get('compaction')
    assert.equal(leftEngine.modeController, rightEngine.modeController)
    assert.equal(leftEngine.memoryConfig.models.observer[0].model, 'left-yaml')
    assert.equal(rightEngine.memoryConfig.models.observer[0].model, 'right-yaml')
    leftEngine.modeController.setMemorySettings(selected())
    assert.equal(leftEngine.memoryEnabled, true); assert.equal(rightEngine.memoryEnabled, true)
    assert.equal((await leftEngine.getMemoryRuntime()).config.models.observer[0].model, 'selected')
    assert.equal((await rightEngine.getMemoryRuntime()).config.models.observer[0].model, 'selected')
    leftEngine.modeController.setMemorySettings(null)
    assert.equal(leftEngine.memoryEnabled, false); assert.equal(rightEngine.memoryEnabled, false)
    assert.equal(leftEngine.memoryConfig.models.observer[0].model, 'left-yaml')
    assert.equal(rightEngine.memoryConfig.models.observer[0].model, 'right-yaml')
  } finally { await leftFiber?.dispose(); await rightFiber?.dispose(); await left.dispose(); await right.dispose() }

  // A sibling reset cannot bypass another owner's failed-model backoff.
  const isolated = await createMemoryFixture()
  const { MemoryRuntime } = await import(pathToFileURL(join(output, 'om-runtime.js')).href)
  let failedOwner, siblingOwner, failedFiber, siblingFiber
  try {
    const session = await isolated.newSession()
    appendTurn(session)
    isolated.control.streamFailure = new Error('owned backoff')
    const mount = (model, assign) => {
      const plugin = context => {
        const runtime = new MemoryRuntime(context, api.resolveMemorySettings(selected({ model: { provider: 'memory', model },
          observeAfterTokens: 1, retryDelayMs: 60000, timeoutMs: 1000 })))
        assign(runtime); runtime.start()
      }
      plugin.inject = ['sessions', 'llm', 'tokenMeter']
      return isolated.context.plugin(plugin)
    }
    failedFiber = await mount('failed-owner', runtime => { failedOwner = runtime })
    await failedOwner.whenIdle(session)
    assert.match((await failedOwner.status(session)).error, /owned backoff/)
    const beforeReset = isolated.calls.length
    delete isolated.control.streamFailure
    siblingFiber = await mount('sibling', runtime => { siblingOwner = runtime })
    siblingOwner.resetRetry(); siblingOwner.request(session)
    await siblingOwner.whenIdle(session)
    assert.equal(isolated.calls.length, beforeReset, 'nonowner cannot clear another runtime backoff')
    failedOwner.resetRetry(); siblingOwner.request(session)
    await bounded(siblingOwner.whenIdle(session), 'owner releases its own backoff')
    assert.equal(isolated.calls.length, beforeReset + 1)
    assert.equal(isolated.calls.at(-1).model, 'sibling')
  } finally { await siblingFiber?.dispose(); await failedFiber?.dispose(); await isolated.dispose() }
  console.log('om-settings: PASS (strict/restarted overrides, model deadlines/disconnects, listener/disk rollback, late imports/workers, pending confirmation, owner backoff, inherited engines, recall and hook lifetimes)')
} finally {
  await rm(output, { recursive: true, force: true })
}
