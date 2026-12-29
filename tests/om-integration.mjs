/** Memory augments the real native/local compaction transaction, never substitutes for it. */
import assert from 'node:assert/strict'
import { RoutingCompactionEngine, foldMemoryLedger, OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS, recallSession, adaptRecallSession, estimateEntryTokens } from '../lib/index.js'
import { createMemoryFixture, appendTurn, bounded } from './om-checkpoint.mjs'
import * as BlackholeTools from '../lib/tools-plugin.js'

const memory = {
  enabled: true,
  observerModel: { provider: 'memory', model: 'observer', maxTokens: 4096 },
  reflectorModel: { provider: 'memory', model: 'reflector', maxTokens: 4096 },
  dropperModel: { provider: 'memory', model: 'dropper', maxTokens: 4096 },
  observeAfterTokens: 1, reflectAfterTokens: 1, chunkMaxTokens: 8192,
  projectionMaxTokens: 512, poolMaxTokens: 1_000_000, retryDelayMs: 0, timeoutMs: 1000,
}
const text = scenario => `Implement ${scenario}. ${'Evidence for the parser behavior. '.repeat(600)}`
const flat = blocks => blocks.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')

function installStream(f) {
  const native = []
  f.context.llm.stream = request => {
    if (request.purpose !== 'blackhole-memory') {
      native.push(request)
      return (async function* () {
        const echo = native.length === 2 ? '\n<!-- dsh-blackhole:om:v2:start -->\nSTALE_RULE\n<!-- dsh-blackhole:om:v2:end -->' : ''
        const block = { type: 'text', text: `Parser approach retained. Continue the remaining implementation and verification.${echo}` }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    }
    f.calls.push(request)
    return (async function* () {
      const scope = JSON.parse(request.messages[0].content[0].text)
      const name = request.tools[0].name
      const args = name === 'record_observations'
        ? { complete: true, observations: scope.sources.map(source => ({
          content: `Durable parser decision at source ${source.seq}.`, relevance: 'high', sourceEventSeqs: [source.seq], supersedes: [],
        })) }
        : name === 'record_reflections'
          ? { complete: true, reflections: [{ content: 'Parser decisions must remain available for later verification.', relevance: 'high',
            supportingObservationIds: scope.observations.map(record => record.id), supersedes: [] }] }
          : { complete: true, ids: scope.observations.filter(record => !record.protected && record.relevance !== 'critical').slice(0, scope.maxDropCount).map(record => record.id) }
      const block = { type: 'tool-call', id: `memory-${f.calls.length}`, name, arguments: JSON.stringify(args) }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 25, outputTokens: 30 } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    })()
  }
  return native
}

async function settle(runtime, session) {
  return bounded((async () => {
    for (let index = 0; index < 20; index++) {
      await runtime.whenIdle(session)
      if (!(await runtime.status(session)).running) return
    }
    throw new Error('Memory runtime did not settle')
  })(), 'integration settlement')
}

for (const mode of ['native', 'blackhole', 'ledger', 'index']) {
  const f = await createMemoryFixture()
  let fiber, toolFiber, removeTools
  const registered = []
  let released = 0
  try {
    const nativeCalls = installStream(f)
    const session = await f.newSession()
    const first = appendTurn(session, 1, text(`${mode} first task`)).source
    const second = appendTurn(session, 2, text(`${mode} second task`)).source
    fiber = await f.context.plugin(RoutingCompactionEngine, { auto: false, stateDir: `${f.root}/settings`, memory })
    const engine = f.context.get('compaction')
    const runtime = await engine.getMemoryRuntime()
    await settle(runtime, session)
    removeTools = f.context.provide('tools', { register(definition) { registered.push(definition); return () => { released++ } } })
    toolFiber = await f.context.plugin(BlackholeTools)
    assert.equal(registered.length, 1, 'native OM enables the canonical recall tool')
    const ledger = await runtime.readLedger(session)
    assert.equal(ledger.observedThroughSeq, second.seq)
    assert.ok(ledger.activeObservations.length > 0)
    assert.ok(ledger.activeReflections.length > 0)
    assert.equal(foldMemoryLedger(await session.readEvents()).invalidRecords, 0)
    engine.modeController.setMode(mode)
    const owner = { id: session.id, session, options: { provider: 'conversation', model: 'main' } }
    const memoryCalls = f.calls.length
    session.append('turn/start', { turn: 3 })
    const result = await engine.compactRegion(first.seq, first.seq, owner)
    const rendered = flat(result.summary)
    assert.equal((rendered.match(/<!-- dsh-blackhole:om:v2:start -->/g) ?? []).length, 1, `${mode} carries one current memory projection`)
    assert.ok(rendered.includes(ledger.activeObservations[0].id) || rendered.includes(ledger.activeReflections[0].id))
    assert.equal(f.calls.length, memoryCalls, 'compaction does not synchronously run a memory model')
    assert.equal(nativeCalls.length, mode === 'native' ? 1 : 0)
    assert.ok(session.surface.nodes.includes(second.seq), 'uncompacted source remains original')
    const event = (await session.readEvents())[result.summarySeq]
    if (mode === 'native') {
      assert.equal(event.data.llmStreamCall, true)
      assert.ok(!flat(event.data.rawOutput).includes('dsh-blackhole:om:v2:start'), 'rawOutput stays exact provider output')
    }
    const sourceLookup = recallSession(adaptRecallSession(session), { query: `#${first.seq}` })
    assert.match(sourceLookup.text, /Related OM memories/)
    assert.ok(sourceLookup.text.includes(ledger.activeObservations[0].id), 'raw source links to the actual observation ID')
    const toolLookup = await registered[0].execute({ query: ledger.activeObservations[0].id }, { agent: owner })
    assert.ok(toolLookup.text.includes(ledger.activeObservations[0].id), 'registered recall resolves the real OM record')
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    await settle(runtime, session)
    const head = session.surface.nodes[0]
    session.append('turn/start', { turn: 4 })
    const prefix = session.surface.nodes.map(seq => session.deriveEventMessage(session.eventAt(seq)))
    const repeated = await engine.compactRegion(head, second.seq, owner)
    if (mode === 'native') {
      const request = nativeCalls[1].messages
      assert.ok(flat(prefix[0].content).includes('dsh-blackhole:om:v2:start'))
      assert.deepEqual(request.slice(0, prefix.length), prefix, 'replay every block before the new instructions verbatim')
      assert.match(flat(request[prefix.length].content), /corrections and revocations/)
      const landed = (await session.readEvents())[repeated.summarySeq].data
      assert.match(flat(landed.rawOutput), /STALE_RULE/, 'keep exact provider audit output')
      assert.doesNotMatch(flat(landed.summary), /STALE_RULE/, 'do not reactivate the copied projection')
    }
    assert.equal((flat(repeated.summary).match(/<!-- dsh-blackhole:om:v2:start -->/g) ?? []).length, 1, 'old checkpoint memory is stripped before reinjection')
    assert.ok((await f.storedEvents(session)).some(record => record.type === OM_OBSERVATIONS), 'ledger is stored independently of the checkpoint')
    session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
    engine.modeController.setMode('native')
    assert.equal(registered.length, 1, 'OM recall survives return to native without duplicate registration')
    assert.equal(released, 0)
  } finally { await toolFiber?.dispose(); removeTools?.(); await fiber?.dispose(); await f.dispose() }
}

// A complete observation/reflection pipeline may prune only supported, unprotected records.
{
  const f = await createMemoryFixture()
  let fiber
  try {
    installStream(f)
    const original = f.context.llm.stream
    f.context.llm.stream = request => {
      if (request.purpose !== 'blackhole-memory' || request.tools[0].name !== 'record_observations') return original(request)
      f.calls.push(request)
      return (async function* () {
        const scope = JSON.parse(request.messages[0].content[0].text)
        const source = scope.sources[0]
        const observations = Array.from({ length: 8 }, (_, index) => ({
          content: `Fact ${index}: ${'verified behavior '.repeat(25)}`, relevance: 'medium', sourceEventSeqs: [source.seq], supersedes: [],
        }))
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'large-observer', name: 'record_observations',
          arguments: JSON.stringify({ complete: true, observations }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    }
    const session = await f.newSession()
    const source = appendTurn(session, 1, 'Implement the cache parser.').source
    fiber = await f.context.plugin(RoutingCompactionEngine, { auto: false, stateDir: `${f.root}/settings`, memory: { ...memory, poolMaxTokens: 256 } })
    const engine = f.context.get('compaction')
    const runtime = await engine.getMemoryRuntime()
    await settle(runtime, session)
    const events = await f.storedEvents(session)
    assert.deepEqual(events.filter(record => [OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS].includes(record.type)).map(record => record.type),
      [OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS])
    const ledger = await runtime.readLedger(session)
    assert.equal(ledger.observedThroughSeq, source.seq)
    assert.ok(ledger.droppedIds.size > 0)
    for (const id of ledger.droppedIds) {
      assert.ok(ledger.observations.has(id), 'drop tombstones retain the original record')
      assert.ok(!ledger.observations.get(id).protected)
      assert.match(recallSession(adaptRecallSession(session), { query: id }).text, /dropped/)
    }
  } finally { await fiber?.dispose(); await f.dispose() }
}

// OM augmentation cannot bypass the local compiler's existing total checkpoint cap.
{
  const f = await createMemoryFixture()
  let fiber
  try {
    installStream(f)
    const originalStream = f.context.llm.stream
    f.context.llm.stream = request => {
      if (request.purpose !== 'blackhole-memory' || request.tools[0].name !== 'record_observations') return originalStream(request)
      f.calls.push(request)
      return (async function* () {
        const scope = JSON.parse(request.messages[0].content[0].text)
        const observations = Array.from({ length: 8 }, (_, index) => ({ content: `Fact ${index}: ${'verified behavior '.repeat(25)}`,
          relevance: 'medium', sourceEventSeqs: [scope.sources[0].seq], supersedes: [] }))
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'budget-observer', name: 'record_observations', arguments: JSON.stringify({ complete: true, observations }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    }
    const session = await f.newSession()
    const source = appendTurn(session, 1, text('tight compiler cap')).source
    fiber = await f.context.plugin(RoutingCompactionEngine, { auto: false, stateDir: `${f.root}/settings`,
      compileMaxTokens: 256, checkpointCap: 256, memory: { ...memory, projectionMaxTokens: 2048 } })
    const engine = f.context.get('compaction')
    const runtime = await engine.getMemoryRuntime()
    await settle(runtime, session)
    assert.equal((await runtime.readLedger(session)).activeObservations.length, 8)
    engine.modeController.setMode('blackhole')
    session.append('turn/start', { turn: 2 })
    const result = await engine.compactRegion(source.seq, source.seq, { id: session.id, session, options: { provider: 'conversation', model: 'main' } })
    assert.ok(estimateEntryTokens(flat(result.summary)) <= 256, 'compiler cap includes added OM text')
    assert.equal((await runtime.readLedger(session)).activeObservations.length, 8, 'budget omission never deletes ledger truth')
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  } finally { await fiber?.dispose(); await f.dispose() }
}

// Oversized unobserved input never becomes fake coverage or an OM-only checkpoint.
{
  const f = await createMemoryFixture()
  let fiber
  try {
    const nativeCalls = installStream(f)
    const session = await f.newSession()
    const original = '未观察的完整原始内容。'.repeat(1000)
    const source = appendTurn(session, 1, original).source
    fiber = await f.context.plugin(RoutingCompactionEngine, { auto: false, stateDir: `${f.root}/settings`, memory: { ...memory, chunkMaxTokens: 256 } })
    const engine = f.context.get('compaction')
    const runtime = await engine.getMemoryRuntime()
    await settle(runtime, session)
    const status = await runtime.status(session)
    assert.equal(status.confirmedThroughSeq, -1)
    assert.equal(status.error, undefined)
    assert.equal(f.calls.length, engine.memoryConfig.maxBatchesPerRun)
    assert.equal((await runtime.readLedger(session)).observations.size, 0, 'a partial source cannot produce a checkpoint')
    session.append('turn/start', { turn: 2 })
    const result = await engine.compactRegion(source.seq, source.seq, { id: session.id, session, options: { provider: 'conversation', model: 'main' } })
    assert.ok(!flat(result.summary).includes('dsh-blackhole:om:v2:start'))
    assert.ok(nativeCalls[0].messages.some(message => message.content.some(block => block.type === 'text' && block.text === original)), 'normal summarization still receives the entire source')
    assert.equal((await session.readEvents())[source.seq].data.content[0].text, original)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  } finally { await fiber?.dispose(); await f.dispose() }
}

console.log('om-integration: PASS (native/local augmentation, canonical recall, independent workers, exact raw output, repeated checkpoints, stored provenance, pruning and unobserved fallback)')
