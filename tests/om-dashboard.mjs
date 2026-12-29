/** Isolated production backend tests: real Sessions/Store, fake persistence/LLM adapters only. */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { setImmediate as nextImmediate } from 'node:timers/promises'
import { build } from 'esbuild'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { createMemoryFixture, appendTurn, deferred, bounded } from './om-checkpoint.mjs'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const output = await mkdtemp(join(project, '.om-dashboard-test-'))
const require = createRequire(import.meta.url)
const leaves = new Set(['answered-route', 'config', 'summarizer'].map(name => `@deepseek-ai/dsh-compaction-basic/src/${name}.ts`))
async function compile(outdir) {
  await build({
    entryPoints: ['index', 'native-summary', 'om-runtime', 'http-plugin'].map(name => join(project, 'src', `${name}.ts`)),
    outdir, bundle: true, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent',
    plugins: [{ name: 'host-services', setup(builder) {
      builder.onResolve({ filter: /^\.\/(native-summary|om-runtime)\.js$/ }, ({ path }) => ({ path, external: true }))
      builder.onResolve({ filter: /^@deepseek-ai\// }, ({ path, importer }) => {
        if (leaves.has(path)) return { path: require.resolve(path) }
        if (path === '@deepseek-ai/dsh-util-values') return { path: require.resolve(path, { paths: [dirname(importer)] }) }
        return { path, external: true }
      })
    } }],
  })
}
const signal = () => new AbortController().signal
let checks = 0
try {
  await compile(output)
  const api = await import(pathToFileURL(join(output, 'index.js')).href)
  const { MemoryRuntime } = await import(pathToFileURL(join(output, 'om-runtime.js')).href)
  const { resolveMemoryConfig, OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS, memoryId, foldMemoryLedger,
    renderMemoryProjection, MemoryCheckpoint, RoutingCompactionEngine: Engine, DEFAULT_MEMORY_SETTINGS } = api
  const config = (extra = {}) => resolveMemoryConfig({
    enabled: true, observerModel: { provider: 'memory', model: 'observer', maxTokens: 2048 },
    observeAfterTokens: 1_000_000, reflectAfterTokens: 1_000_000, poolMaxTokens: 1_000_000,
    timeoutMs: 1000, retryDelayMs: 30_000, maxBatchesPerRun: 2, ...extra,
  })
  async function mount(f, configuration = config()) {
    let runtime
    const plugin = context => { runtime = new MemoryRuntime(context, configuration); runtime.start(false) }
    plugin.inject = ['sessions', 'llm', 'tokenMeter']
    const fiber = await f.context.plugin(plugin)
    return { runtime, dispose: () => fiber.dispose() }
  }
  function addObservations(session, source, count = 1, content = index => `Durable fact ${index}.`) {
    const observations = Array.from({ length: count }, (_, index) => ({
      id: memoryId('observation', content(index)), content: content(index), time: 100 + index,
      relevance: index === 0 ? 'critical' : 'high', protected: false, constraintIds: [],
      sourceEventSeqs: [source.seq], supersedes: [],
    }))
    appendPluginRecord(session, OM_OBSERVATIONS, {
      version: 2, throughSeq: source.seq, sourceSeqs: [source.seq], observations,
      usage: { stage: 'observer', provider: 'memory', model: 'actual-success', inputTokens: 10, outputTokens: 20 },
    })
    return observations
  }
  function emptyStageStream(f) {
    f.context.get('llm').stream = async function* (request) {
      f.calls.push(request)
      const { stage } = JSON.parse(request.messages[0].content[0].text)
      const payload = { complete: true, [stage === 'reflector' ? 'reflections' : 'ids']: [] }
      const block = { type: 'tool-call', id: `empty-${f.calls.length}`, name: request.tools[0].name, arguments: JSON.stringify(payload) }
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 9, outputTokens: 1, cacheReadTokens: 55, cacheWriteTokens: 0 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    }
  }
  function checkpoint(session, text) {
    const nodes = [...session.surface.nodes]
    return session.append('user/message', createUserMessage({
      source: compactCheckpointSource(`dashboard-${session.seq}`), content: [{ type: 'text', text }],
    }), { surfaceOp: { op: 'replace', startSeq: nodes[0], endSeq: nodes.at(-1) }, sourceEventSeqs: nodes })
  }
  async function routesFor(f, configuration = {}) {
    const fiber = await f.context.plugin(Engine, { auto: false, stateDir: join(output, `state-${checks++}`), memory: configuration })
    const engine = f.context.get('compaction')
    const routes = api.createModeRoutes(engine.modeController, () => engine.renderPreview(), {
      memoryDashboard: {
        sessions: value => engine.listMemorySessions(value),
        view: (id, offset, limit, value) => engine.readMemoryView(id, offset, limit, value),
        run: (id, value) => engine.requestMemoryRun(id, value),
      },
    })
    const server = createServer((request, response) => {
      const route = routes.find(route => route.path === new URL(request.url, 'http://localhost').pathname)
      if (route === undefined) { response.writeHead(404); response.end(); return }
      route.handler(request, response).catch(error => { response.writeHead(500); response.end(String(error)) })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    const root = `http://127.0.0.1:${server.address().port}/blackhole-mode`
    const call = async (leaf, body, requestSignal) => {
      const response = await fetch(`${root}/${leaf}`, { method: body === undefined ? 'GET' : 'POST',
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(requestSignal === undefined ? {} : { signal: requestSignal }) })
      const text = await response.text()
      return { status: response.status, body: JSON.parse(text), bytes: Buffer.byteLength(text) }
    }
    return { engine, routes, call, close: async () => { await new Promise(resolve => server.close(resolve)); await fiber.dispose() } }
  }

  // GET on a disabled engine reads committed records and exact storage without creating worker hooks or flushes.
  {
    const f = await createMemoryFixture(); let http
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      addObservations(session, source, 50, index => `${index}: ${'中文事实'.repeat(350)}`)
      await f.context.sessions.flush(session)
      http = await routesFor(f)
      const owner = http.engine.ctx
      const originalOn = owner.on
      let hooks = 0
      owner.on = function (...args) { hooks++; return originalOn.apply(this, args) }
      const beforeFlushes = f.flushes.length
      const listed = await http.call('memory/sessions')
      assert.equal(listed.status, 200)
      assert.equal(listed.body.sessions[0].id, session.id)
      assert.equal(listed.body.sessions[0].canRun, false)
      const first = await http.call(`memory/view?session=${session.id}&limit=999`)
      assert.equal(first.status, 200)
      assert.equal(first.body.view.limit, 20)
      assert.equal(first.body.view.total, 50)
      assert.ok(first.bytes <= 50_000)
      assert.ok(first.body.view.records.length > 0 && first.body.view.records.length <= 20)
      assert.equal(first.body.view.records[0].contentTruncated, true)
      assert.equal(first.body.view.confirmation.state, 'known')
      assert.equal(first.body.view.records[0].confirmed, true)
      assert.equal(first.body.view.records[0].visible, false)
      assert.equal(first.body.view.usage.successfulBatches, 1)
      assert.equal(first.body.view.usage.last[0].model, 'actual-success')
      assert.equal(first.body.view.usage.last[0].cacheReadTokens, null)
      assert.equal(first.body.view.usage.live, null, 'a history-only inspector has no provider reports')
      assert.equal(first.body.view.counts.protected, 0, 'critical facts do not become constraint pins')
      const second = await http.call(`memory/view?session=${session.id}&offset=${first.body.view.records.length}&limit=1`)
      assert.notEqual(second.body.view.records[0].id, first.body.view.records[0].id)
      assert.equal((await http.call(`memory/view?session=${session.id}&offset=-1`)).status, 400)
      assert.equal((await http.call('memory/run', { session: session.id })).status, 409)
      assert.equal(hooks, 0, 'inspector registers no worker or lifecycle hooks')
      assert.equal(f.calls.length, 0)
      assert.equal(f.flushes.length, beforeFlushes, 'GET must not implicitly flush')
      checks++
    } finally { await http?.close(); await f.dispose() }
  }

  // Unknown persistence remains unknown; invalid and pre-v2 records cannot fabricate usage.
  {
    const f = await createMemoryFixture({ persistence: false }); let inspector
    try {
      const session = await f.newSession(); const { source } = appendTurn(session)
      addObservations(session, source)
      appendPluginRecord(session, 'plugin:dsh-blackhole/om/observations', { version: 1, usage: { inputTokens: 99999 } })
      appendPluginRecord(session, OM_OBSERVATIONS, { version: 2, throughSeq: source.seq - 1, sourceSeqs: [], observations: [],
        usage: { stage: 'observer', provider: 'invalid', model: 'invalid', inputTokens: 99999 } })
      inspector = new MemoryRuntime(f.context, resolveMemoryConfig({ enabled: false }))
      const view = await inspector.readView(session.id)
      assert.equal(view.confirmation.state, 'unknown')
      assert.equal(view.records[0].confirmed, 'unknown')
      assert.equal(view.usage.inputTokens, 10)
      assert.equal(view.counts.invalidRecords, 1)
      assert.equal(f.calls.length, 0)
      checks++
    } finally { await inspector?.dispose(); await f.dispose() }
  }
  // Current projected surface excludes shadowed checkpoints and user-authored fake markers.
  {
    const f = await createMemoryFixture(); let inspector, removeProjection
    try {
      const session = await f.newSession(); const { source } = appendTurn(session)
      const [observation] = addObservations(session, source)
      const reflection = { id: memoryId('reflection', 'Consolidated fact.'), content: 'Consolidated fact.', time: 200,
        relevance: 'high', supportingObservationIds: [observation.id], supersedes: [] }
      appendPluginRecord(session, OM_REFLECTIONS, { version: 2, throughSeq: source.seq, reflections: [reflection] })
      const ledger = foldMemoryLedger(await session.readEvents())
      const text = renderMemoryProjection(ledger, { maxTokens: 4096 }).text
      appendTurn(session, 2, text)
      inspector = new MemoryRuntime(f.context, resolveMemoryConfig())
      assert.ok((await inspector.readView(session.id)).records.every(record => record.visible === false))
      const landed = checkpoint(session, text)
      const visible = await inspector.readView(session.id)
      assert.ok(visible.records.every(record => record.visible === true))
      assert.deepEqual(visible.visibility.checkpointSeqs, [landed.seq])
      checkpoint(session, 'Later checkpoint without OM.')
      assert.ok((await inspector.readView(session.id)).records.every(record => record.visible === false))
      const onlyReflection = text.split('\n').filter(line => !line.startsWith('- O ')).join('\n')
      const projected = checkpoint(session, onlyReflection)
      const partial = await inspector.readView(session.id)
      assert.equal(partial.records.find(record => record.kind === 'reflection').visible, true)
      assert.equal(partial.records.find(record => record.kind === 'observation').visible, false, 'support IDs are not visible O rows')
      removeProjection = f.context.sessions.registerMessageProjection({ type: 'plugin:test/dashboard-projection',
        project() { return new Map([[projected.seq, createUserMessage({ source: compactCheckpointSource('projected'),
          content: [{ type: 'text', text: 'The plugin removed the OM section.' }] })]]) } })
      appendPluginRecord(session, 'plugin:test/dashboard-projection', {})
      assert.ok((await inspector.readView(session.id)).records.every(record => record.visible === false))
      checks++
    } finally { await inspector?.dispose(); await removeProjection?.(); await f.dispose() }
  }
  // An exact target event cannot prove a prefix whose earlier stored event was corrupted.
  {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession(); const { source } = appendTurn(session)
      addObservations(session, source)
      const cut = session.seq - 1
      f.control.readEvents = events => events.map((event, index) => index === 0 ? { ...event, time: event.time + 1 } : event)
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, cut, signal(), () => true), false)
      const inspector = new MemoryRuntime(f.context, resolveMemoryConfig())
      assert.equal((await inspector.readView(session.id)).records[0].confirmed, 'unknown')
      await inspector.dispose()
      checks++
    } finally { await f.dispose() }
  }
  // Lists cap at fifty; foreign scope and wrong Agent instance are rejected before reading.
  {
    const f = await createMemoryFixture(); let inspector, removeAgents
    try {
      const allowed = await f.newSession(); const denied = await f.newSession()
      for (let index = 0; index < 50; index++) await f.newSession()
      const agents = new Map([[denied.id, { id: denied.id, session: denied, [Context.filter]: () => false }]])
      removeAgents = f.context.provide('agents', { get: id => agents.get(id) })
      inspector = new MemoryRuntime(f.context, resolveMemoryConfig())
      const list = inspector.listSessions()
      assert.equal(list.sessions.length, 50); assert.equal(list.truncated, true)
      assert.ok(!list.sessions.some(session => session.id === denied.id))
      let reads = 0
      const originalRead = denied.readEvents
      denied.readEvents = function (...args) { reads++; return originalRead.apply(this, args) }
      await assert.rejects(inspector.readView(denied.id), error => error.code === 'foreign')
      assert.equal(reads, 0)
      agents.set(allowed.id, { id: allowed.id, session: denied })
      await assert.rejects(inspector.readView(allowed.id), error => error.code === 'foreign')
      agents.delete(allowed.id)
      inspector.listSessions(); await f.detach(allowed)
      await assert.rejects(inspector.readView(allowed.id), error => error.code === 'disposed')
      await assert.rejects(inspector.readView('not-live'), error => error.code === 'missing')
      checks++
    } finally { await inspector?.dispose(); await removeAgents?.(); await f.dispose() }
  }
  // Force bypasses low-token gates; duplicate explicit requests merge into the Session flight.
  {
    const f = await createMemoryFixture(); const entered = deferred(), release = deferred(); let mounted
    try {
      const session = await f.newSession(); appendTurn(session)
      mounted = await mount(f)
      f.control.beforeStream = async () => { entered.resolve(); await release.promise }
      assert.equal(mounted.runtime.runNow(session.id).state, 'queued')
      assert.equal(mounted.runtime.runNow(session.id).state, 'merged')
      await bounded(entered.promise, 'forced observer stream')
      assert.equal(mounted.runtime.runNow(session.id).state, 'merged')
      assert.equal(f.calls.length, 1)
      release.resolve(); await bounded(mounted.runtime.whenIdle(session), 'forced observer completion'); await nextImmediate()
      assert.equal(f.calls.length, 1)
      const view = await mounted.runtime.readView(session.id)
      assert.equal(view.usage.successfulBatches, 1)
      assert.equal(view.records[0].confirmed, true)
      appendTurn(session, 2, 'A new unflushed tail is not yet observed.')
      const partial = await mounted.runtime.readView(session.id)
      assert.equal(partial.confirmation.state, 'known', 'cached cut must be freshly exact-read back as a prefix')
      assert.equal(partial.records[0].confirmed, true)
      assert.ok(partial.confirmation.logSeq < partial.snapshotSeq - 1)
      f.control.readEvents = events => events.map((event, index) => index === 0 ? { ...event, time: event.time + 1 } : event)
      const corrupted = await mounted.runtime.readView(session.id)
      assert.equal(corrupted.confirmation.state, 'unknown', 'historical cache cannot hide a corrupted provider prefix')
      assert.equal(corrupted.records[0].confirmed, 'unknown')
      checks++
    } finally { release.resolve(); await mounted?.dispose(); await f.dispose() }
  }
  // HTTP returns 202 without waiting for the model; cancellation before acceptance cannot enqueue.
  {
    const f = await createMemoryFixture(); const entered = deferred(), release = deferred(); let http
    try {
      const session = await f.newSession(); appendTurn(session)
      http = await routesFor(f, { enabled: true, observerModel: { provider: 'memory', model: 'explicit', maxTokens: 2048 },
        observeAfterTokens: 1_000_000, reflectAfterTokens: 1_000_000, timeoutMs: 1000 })
      f.control.beforeStream = async () => { entered.resolve(); await release.promise }
      const accepted = await bounded(http.call('memory/run', { session: session.id }), 'HTTP immediate acceptance')
      assert.equal(accepted.status, 202); assert.equal(accepted.body.accepted.action, 'run-now')
      await bounded(entered.promise, 'HTTP observer start')
      assert.equal((await http.call('memory/run', { session: session.id })).body.accepted.state, 'merged')
      assert.equal((await http.call(`memory/view?session=${session.id}`)).body.view.runtime.running, true)
      const abort = new AbortController(); abort.abort(new Error('cancel before run'))
      await assert.rejects(http.engine.requestMemoryRun(session.id, abort.signal), /cancel before run/)
      release.resolve(); await bounded(http.engine.activeMemoryRuntime.whenIdle(session), 'HTTP run completion')
      assert.equal(f.calls.length, 1)
      checks++
    } finally { release.resolve(); await http?.close(); await f.dispose() }
  }
  // A committed but unconfirmed record stays pending; force retries storage before another model call.
  {
    const f = await createMemoryFixture(); let mounted
    try {
      const session = await f.newSession(); appendTurn(session)
      mounted = await mount(f)
      const beforeRecordSeq = session.seq
      f.control.afterFlush = () => { if (session.seq > beforeRecordSeq) f.control.readFailure = new Error('record storage readback failed') }
      mounted.runtime.runNow(session.id); await bounded(mounted.runtime.whenIdle(session), 'pending confirmation')
      const pending = await mounted.runtime.readView(session.id)
      assert.notEqual(pending.runtime.pendingRecordSeq, null)
      assert.equal(pending.records.length, 1)
      const calls = f.calls.length
      delete f.control.afterFlush
      mounted.runtime.runNow(session.id); await bounded(mounted.runtime.whenIdle(session), 'force pending retry')
      assert.equal(f.calls.length, calls)
      assert.equal((await mounted.runtime.readView(session.id)).runtime.pendingRecordSeq, null)
      checks++
    } finally { await mounted?.dispose(); await f.dispose() }
  }
  // Deadline and disposal fence an adapter that ignores cancellation; late output cannot append.
  {
    const f = await createMemoryFixture(); const entered = deferred(), release = deferred(); let mounted
    try {
      const session = await f.newSession(); appendTurn(session)
      mounted = await mount(f, config({ timeoutMs: 100 }))
      f.control.ignoreLLMAbort = true
      f.control.beforeStream = async () => { entered.resolve(); await release.promise }
      mounted.runtime.runNow(session.id); await bounded(entered.promise, 'deadline model start')
      await bounded(mounted.runtime.whenIdle(session), 'deadline model abort')
      assert.match((await mounted.runtime.readView(session.id)).runtime.error, /timed out|aborted/)
      assert.equal(f.calls[0].signal.aborted, true)
      release.resolve(); await nextImmediate()
      assert.equal((await session.readEvents()).filter(event => event.type === OM_OBSERVATIONS).length, 0)
      await mounted.dispose()
      assert.throws(() => mounted.runtime.runNow(session.id), error => error.code === 'disposed')
      checks++
    } finally { release.resolve(); await mounted?.dispose(); await f.dispose() }
  }
  // Hot model changes abort old output; the new force alone can commit a successful batch.
  {
    const f = await createMemoryFixture(); const entered = deferred(), release = deferred(); let http
    try {
      const session = await f.newSession(); appendTurn(session)
      const memory = { enabled: true, observerModel: { provider: 'memory', model: 'old', maxTokens: 2048 },
        observeAfterTokens: 1_000_000, reflectAfterTokens: 1_000_000, timeoutMs: 1000 }
      http = await routesFor(f, memory)
      f.control.ignoreLLMAbort = true
      f.control.beforeStream = async ({ request }) => { if (request.model === 'old') { entered.resolve(); await release.promise } }
      await http.call('memory/run', { session: session.id }); await bounded(entered.promise, 'old force start')
      http.engine.modeController.setMemorySettings({ ...DEFAULT_MEMORY_SETTINGS, ...memory,
        observerModel: { provider: 'memory', model: 'new', maxTokens: 2048 } })
      await http.call('memory/run', { session: session.id })
      await bounded(http.engine.activeMemoryRuntime.whenIdle(session), 'new force completion')
      release.resolve(); await nextImmediate()
      const view = (await http.call(`memory/view?session=${session.id}`)).body.view
      assert.equal(view.runtime.running, false)
      assert.equal(view.usage.last[0].model, 'new')
      assert.equal(view.records.length, 1)
      checks++
    } finally { release.resolve(); await http?.close(); await f.dispose() }
  }
  // Read-only module import is cancellation guarded and cannot start hooks after request cancellation.
  {
    const late = join(output, 'late'); await compile(late)
    const gate = deferred(); globalThis[Symbol.for('blackhole.dashboard.import-gate')] = gate
    const runtimePath = join(late, 'om-runtime.js')
    await writeFile(runtimePath, `await globalThis[Symbol.for('blackhole.dashboard.import-gate')].promise;\n${await readFile(runtimePath, 'utf8')}`)
    const { RoutingCompactionEngine: LateEngine } = await import(pathToFileURL(join(late, 'index.js')).href)
    const f = await createMemoryFixture(); let fiber
    try {
      const session = await f.newSession(); appendTurn(session)
      fiber = await f.context.plugin(LateEngine, { auto: false, stateDir: join(late, 'state') })
      const engine = f.context.get('compaction')
      const abort = new AbortController()
      const read = engine.listMemorySessions(abort.signal)
      const rejected = assert.rejects(read, /cancelled inspector/)
      abort.abort(new Error('cancelled inspector')); await rejected
      gate.resolve(); await nextImmediate()
      assert.equal(engine.memoryInspector, undefined)
      assert.equal(engine.activeMemoryRuntime, undefined)
      assert.equal(f.calls.length, 0)
      assert.equal((await engine.listMemorySessions(signal())).sessions[0].id, session.id)
      checks++
    } finally { gate.resolve(); await fiber?.dispose(); await f.dispose(); delete globalThis[Symbol.for('blackhole.dashboard.import-gate')] }
  }
  // Force runs all configured stages below their gates while only legal unpinned facts can drop.
  {
    const f = await createMemoryFixture(); let mounted
    try {
      const session = await f.newSession()
      appendTurn(session, 1, 'Never alter the storage schema. The parser result was verified.')
      f.context.get('llm').stream = request => {
        f.calls.push(request)
        const scope = JSON.parse(request.messages[0].content[0].text)
        const payload = scope.stage === 'observer'
          ? { complete: true, observations: scope.sources.map(source => ({ content: 'The parser was independently verified.',
            relevance: 'critical', sourceEventSeqs: [source.seq], supersedes: [] })) }
          : scope.stage === 'reflector'
            ? { complete: true, reflections: [{ content: 'The parser result remains available.', relevance: 'high',
              supportingObservationIds: scope.reviewObservationIds, supersedes: [] }] }
            : { complete: true, ids: scope.observations.slice(0, 1).map(record => record.id) }
        const block = { type: 'tool-call', id: `stages-${f.calls.length}`, name: request.tools[0].name, arguments: JSON.stringify(payload) }
        return (async function* () {
          yield { type: 'block-start', index: 0, blockType: 'tool-call' }
          yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
          yield { type: 'block-end', index: 0, block }
          yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } }
          yield { type: 'finish', reason: { kind: 'tool-calls' } }
        })()
      }
      mounted = await mount(f, config({ model: { provider: 'memory', model: 'stages', maxTokens: 2048 } }))
      mounted.runtime.runNow(session.id); await bounded(mounted.runtime.whenIdle(session), 'forced O/R/D completion')
      const view = await mounted.runtime.readView(session.id)
      assert.deepEqual(f.calls.map(request => JSON.parse(request.messages[0].content[0].text).stage), ['observer', 'reflector', 'dropper'])
      assert.equal(view.usage.successfulBatches, 3)
      assert.equal(view.records.find(record => record.kind === 'observation' && record.protected).status, 'active')
      const fact = view.records.find(record => record.kind === 'observation' && record.relevance === 'critical')
      assert.equal(fact.protected, false); assert.equal(fact.status, 'dropped')
      checks++
    } finally { await mounted?.dispose(); await f.dispose() }
  }
  // An empty drop does not fabricate a log record. Only identical automatic scopes are suppressed.
  {
    const f = await createMemoryFixture(); let mounted
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const [observation] = addObservations(session, source, 1, () => 'p'.repeat(1400))
      const support = content => appendPluginRecord(session, OM_REFLECTIONS, {
        version: 2, throughSeq: source.seq, reflections: [{ id: memoryId('reflection', content), content,
          time: 100, relevance: 'high', supportingObservationIds: [observation.id], supersedes: [] }],
      })
      support('Evidence held by the first reflection.')
      emptyStageStream(f)
      const options = model => config({ poolMaxTokens: 256, dropperModel: { provider: 'memory', model } })
      mounted = await mount(f, options('primary'))
      const trigger = async () => {
        mounted.runtime.request(session)
        await bounded(mounted.runtime.whenIdle(session), 'empty dropper')
        const view = await mounted.runtime.readView(session.id)
        assert.equal(view.runtime.error, null)
        return view
      }
      await trigger()
      appendTurn(session, 2, 'Small unrelated tail below the observation threshold.')
      const view = await trigger()
      assert.equal(f.calls.length, 1)
      assert.equal(view.usage.successfulBatches, 1)
      assert.equal(view.usage.inputTokens, 10)
      assert.deepEqual(view.usage.live, { calls: 1, inputTokens: 9, outputTokens: 1, cacheReadTokens: 55, cacheWriteTokens: 0 })
      support('Another active supporting reflection at the same cursor.')
      await trigger()
      assert.equal(f.calls.length, 2, 'new evidence invalidates a negative result without moving throughSeq')
      await mounted.dispose()
      mounted = await mount(f, options('replacement'))
      await trigger()
      assert.equal(f.calls.length, 3)
      assert.equal(f.calls.at(-1).model, 'replacement')
      const tail = api.collectMemorySources(await session.readEvents()).at(-1)
      addObservations(session, tail, 1, () => 'Unrelated tail has been extracted.')
      await trigger()
      assert.equal(f.calls.length, 4, 'an observed cursor change is part of the request')
      mounted.runtime.runNow(session.id)
      await bounded(mounted.runtime.whenIdle(session), 'explicit retry of empty dropper')
      assert.equal(f.calls.length, 5)
      assert.equal((await trigger()).usage.live.calls, 5)
      assert.equal((await session.readEvents()).filter(event => event.type === OM_DROPS).length, 0)
      checks++
    } finally { await mounted?.dispose(); await f.dispose() }
  }
  // Window pressure can reduce a reflector batch only between complete last-source groups.
  {
    const f = await createMemoryFixture(); let mounted
    try {
      const session = await f.newSession()
      const first = appendTurn(session).source
      const a = addObservations(session, first, 2, index => `${index} ${'a'.repeat(1800)}`)
      const second = appendTurn(session, 2, 'Second group of observations.').source
      const b = addObservations(session, second, 2, index => `${index} ${'b'.repeat(1800)}`)
      let contextWindow = 4700
      f.context.get('llm').resolveModelInfo = async (provider, id) => ({ provider, id, context: { contextWindow } })
      emptyStageStream(f)
      mounted = await mount(f, config({ reflectorModel: { provider: 'memory', model: 'review', maxTokens: 2048 } }))
      const force = async () => {
        mounted.runtime.runNow(session.id)
        await bounded(mounted.runtime.whenIdle(session), 'reflection groups')
        return mounted.runtime.readView(session.id)
      }
      const firstView = await force()
      assert.equal(firstView.runtime.error, null)
      assert.equal(firstView.watermarks.reflectedThroughSeq, first.seq)
      contextWindow = 1
      const blocked = await force()
      assert.match(blocked.runtime.error, /context budget exceeded/)
      assert.equal(blocked.watermarks.reflectedThroughSeq, first.seq)
      assert.equal(f.calls.length, 1)
      contextWindow = 4700
      const final = await force()
      assert.equal(final.watermarks.reflectedThroughSeq, second.seq)
      assert.deepEqual(f.calls.map(call => JSON.parse(call.messages[0].content[0].text).reviewObservationIds.sort()),
        [a, b].map(group => group.map(record => record.id).sort()))
      assert.equal(final.usage.cacheReadTokens, 110)
      assert.equal(final.usage.cacheWriteTokens, 0)
      assert.equal(final.usage.live.calls, 2)
      checks++
    } finally { await mounted?.dispose(); await f.dispose() }
  }
  // Split separate sources; rebuild single-source overflow without increasing wire limits.
  for (const count of [70, 129]) {
    const f = await createMemoryFixture(); let mounted
    try {
      const session = await f.newSession()
      const first = appendTurn(session, 1, Array.from({ length: count }, (_, index) => `Never alter first file ${index}.`).join('\n')).source
      if (count === 70) appendTurn(session, 2, Array.from({ length: count }, (_, index) => `Never alter second file ${index}.`).join('\n'))
      const tail = count === 129 ? appendTurn(session, 2, 'Later ordinary fact.').source : undefined
      const sources = api.collectMemorySources(await session.readEvents())
      assert.equal(sources[0].constraints.length, count)
      mounted = await mount(f)
      mounted.runtime.runNow(session.id); await bounded(mounted.runtime.whenIdle(session), 'bounded constraint source')
      const view = await mounted.runtime.readView(session.id)
      if (count === 129) {
        assert.equal(view.runtime.error, null)
        assert.equal(view.watermarks.observedThroughSeq, tail.seq)
        assert.equal(view.confirmation.observedThroughSeq, tail.seq)
        assert.equal(view.counts.protected, count)
        assert.equal(view.tail.sourceCount, 0)
        assert.equal(f.calls.length, 2)
        const persisted = await f.storedEvents(session)
        const [batch] = persisted.filter(event => event.type === OM_OBSERVATIONS)
        assert.deepEqual(batch.data.sourceSeqs, [first.seq])
        assert.equal(batch.data.sourceRules, 'derive')
        assert.ok(batch.data.observations.length <= 128)
        const replay = foldMemoryLedger(persisted)
        assert.equal(replay.invalidRecords, 0)
        assert.deepEqual(replay.activeObservations.filter(record => record.protected).map(record => record.content),
          Array.from({ length: count }, (_, index) => `Never alter first file ${index}.`))
        appendTurn(session, 3, 'You may now alter first file 128.')
        mounted.runtime.runNow(session.id)
        await bounded(mounted.runtime.whenIdle(session), 'precise release after overflow')
        const active = (await mounted.runtime.readLedger(session)).activeObservations.filter(o => o.protected)
        assert.equal(active.length, 128)
        assert.ok(!active.some(o => o.content === 'Never alter first file 128.'))
      } else {
        assert.equal(f.calls.length, 2)
        assert.ok(f.calls.every(request => JSON.parse(request.messages[0].content[0].text).sources.length === 1))
        assert.ok(view.watermarks.observedThroughSeq > first.seq)
      }
      checks++
    } finally { await mounted?.dispose(); await f.dispose() }
  }
  // Disabled, no-model and unavailable persistence reject explicit runs before any model work.
  {
    const f = await createMemoryFixture({ persistence: false })
    try {
      const session = await f.newSession(); appendTurn(session)
      const disabled = new MemoryRuntime(f.context, resolveMemoryConfig())
      assert.throws(() => disabled.runNow(session.id), error => error.code === 'disabled')
      const missingModel = new MemoryRuntime(f.context, { ...resolveMemoryConfig(), enabled: true })
      assert.throws(() => missingModel.runNow(session.id), error => error.code === 'no-model')
      const unavailable = new MemoryRuntime(f.context, config())
      assert.throws(() => unavailable.runNow(session.id), error => error.code === 'unavailable')
      assert.equal(f.calls.length, 0)
      await Promise.all([disabled.dispose(), missingModel.dispose(), unavailable.dispose()])
      checks++
    } finally { await f.dispose() }
  }
  // Cancelled readbacks still close ignored-abort late handles; provider changes invalidate confirmation.
  {
    const f = await createMemoryFixture(); const entered = deferred(), release = deferred(); let inspector
    try {
      const session = await f.newSession(); const { source } = appendTurn(session); addObservations(session, source)
      await f.context.sessions.flush(session)
      inspector = new MemoryRuntime(f.context, resolveMemoryConfig())
      f.control.ignoreAbort = true
      f.control.beforeOpen = async () => { entered.resolve(); await release.promise }
      const abort = new AbortController()
      const pending = inspector.readView(session.id, 0, 10, abort.signal)
      const rejected = assert.rejects(pending, /cancel readback/)
      await bounded(entered.promise, 'readback open'); abort.abort(new Error('cancel readback')); await rejected
      const closed = deferred(); f.control.onClose = () => closed.resolve()
      release.resolve(); await bounded(closed.promise, 'late readback handle cleanup')
      assert.equal(f.readers.at(-1).closed, true)
      delete f.control.beforeOpen
      f.control.beforeRead = () => { f.persistence.identity = Symbol('changed persistence') }
      assert.equal((await inspector.readView(session.id)).confirmation.state, 'unknown')
      assert.equal(f.calls.length, 0)
      checks++
    } finally { release.resolve(); await inspector?.dispose(); await f.dispose() }
  }

  // Optional dashboard registration failure retains the original six routes.
  {
    const controller = api.getModeController(join(output, 'route-failure'))
    const routes = [], errors = []
    const dispose = api.registerModeRoutes({ register(route) {
      if (route.path.endsWith('/memory/view')) throw new Error('duplicate dashboard route')
      routes.push(route); return () => { routes.splice(routes.indexOf(route), 1) }
    } }, controller, () => ({ source: {}, sides: {} }), {
      memoryDashboard: {
        sessions: async () => { throw new Error('unavailable') },
        view: async () => { throw new Error('unavailable') },
        run: async () => { throw new Error('unavailable') },
      },
      onMemoryDashboardError: error => errors.push(error),
    })
    assert.equal(routes.length, 6); assert.equal(errors.length, 1)
    dispose(); assert.equal(routes.length, 0)
    checks++
  }
  console.log(`om-dashboard: PASS (${checks - 3} groups; bounded GET, exact prefix, current surface, scope, force, cancellation, hot switch)`)
} finally { await rm(output, { recursive: true, force: true }) }
