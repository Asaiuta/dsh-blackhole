/** Test the built runtime against real Cordis lifetimes, Session replay and file checkpoints. */
import assert from 'node:assert/strict'
import { mock } from 'node:test'
import { setImmediate as nextImmediate } from 'node:timers/promises'
import { BlockAssembler } from '@deepseek-ai/dsh-llm'
import { MemoryRuntime } from '../lib/om-runtime.js'
import { collectMemorySources, estimateEntryTokens, renderMemoryProjection, resolveMemoryConfig, OM_OBSERVATIONS, foldMemoryLedger } from '../lib/index.js'
import { createMemoryFixture, appendTurn, deferred, bounded } from './om-checkpoint.mjs'

const configuration = (overrides = {}) => resolveMemoryConfig({
  enabled: true, observerModel: { provider: 'memory', model: 'observer', maxTokens: 2048 },
  observeAfterTokens: 1, reflectAfterTokens: 1_000_000, poolMaxTokens: 1_000_000,
  chunkMaxTokens: 8192, timeoutMs: 1000, retryDelayMs: 0, maxBatchesPerRun: 2,
  ...overrides,
})
const records = async session => (await session.readEvents()).filter(event => event.type === OM_OBSERVATIONS)
const sourceScopes = f => f.calls.map(request => JSON.parse(request.messages[0].content[0].text).sources.map(source => source.seq))

async function mount(f, config = configuration()) {
  let runtime
  const plugin = context => { runtime = new MemoryRuntime(context, config); runtime.start() }
  plugin.inject = ['sessions', 'llm', 'tokenMeter']
  const fiber = await f.context.plugin(plugin)
  return { runtime, fiber, dispose: () => fiber.dispose() }
}

async function settle(runtime, session) {
  return bounded((async () => {
    for (let pass = 0; pass < 20; pass++) {
      await runtime.whenIdle(session)
      await Promise.resolve()
      const status = await runtime.status(session)
      if (!status.running) return status
    }
    throw new Error('Memory runtime did not settle after bounded job joins')
  })(), 'runtime settlement')
}

// A real post-commit feed rejects synchronous mutation; the runtime leaves that stack first.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    mounted = await mount(f)
    let rejection, publications = 0
    f.context.on('session/event', (current, event) => {
      if (current !== session || event.type !== 'turn/end') return
      publications++
      try { session.append('turn/start', { turn: 99 }) } catch (error) { rejection = error }
    })
    const { source } = appendTurn(session)
    assert.equal(publications, 1)
    assert.match(rejection?.message ?? '', /cannot reenter/)
    assert.equal(f.calls.length, 0, 'turn/end does not synchronously dispatch the memory model')
    const status = await settle(mounted.runtime, session)
    assert.equal(f.calls.length, 1)
    assert.equal(status.committedThroughSeq, source.seq)
    assert.equal(status.confirmedThroughSeq, source.seq)
    assert.equal(status.pendingRecordSeq, undefined)
    const [record] = await records(session)
    assert.equal(record.ignorable, true)
    assert.deepEqual(record.data.sourceSeqs, [source.seq])
    assert.deepEqual(record.data.usage, { stage: 'observer', provider: 'memory', model: 'observer', inputTokens: 10, outputTokens: 20 })
    const assembler = new BlockAssembler()
    const block = { type: 'tool-call', id: 'contract-check', name: 'record_observations', arguments: '{"complete":true,"observations":[]}' }
    assembler.push({ type: 'block-end', index: 0, block })
    assert.deepEqual(assembler.blocks(), [block], 'fixture streams use the real production block vocabulary')
    assert.equal((await mounted.runtime.readLedger(session)).activeObservations.length, 1)
    assert.equal((await f.storedEvents(session)).filter(event => event.type === OM_OBSERVATIONS).length, 1)
    assert.deepEqual(sourceScopes(f), [[source.seq]])
  } finally { await mounted?.dispose(); await f.dispose() }
}

// Two preset engines share one Session flight. Unloading a nonowner leaves the owner intact.
{
  const f = await createMemoryFixture()
  const started = deferred(), release = deferred()
  let first, sibling
  try {
    const session = await f.newSession()
    appendTurn(session)
    f.control.beforeStream = async () => { started.resolve(); await release.promise }
    first = await mount(f)
    await bounded(started.promise, 'first memory stream')
    sibling = await mount(f)
    sibling.runtime.request(session)
    first.runtime.request(session)
    await sibling.dispose()
    await nextImmediate()
    assert.equal(f.calls.length, 1, 'duplicate requests do not start a second stream')
    assert.equal(f.calls[0].signal.aborted, false, 'sibling disposal does not abort the active owner')
    release.resolve()
    await settle(first.runtime, session)
    assert.equal((await records(session)).length, 1)
    assert.equal(f.calls.length, 1)
    sibling.runtime.request(session)
    appendTurn(session, 2, 'The second parser result was verified.')
    await settle(first.runtime, session)
    assert.equal(f.calls.length, 2, 'remaining owner continues receiving the real event feed')
    assert.equal((await records(session)).length, 2)
  } finally { release.resolve(); await sibling?.dispose(); await first?.dispose(); await f.dispose() }
}

// A queued Run now must follow the remaining lease if the requester unloads before dispatch.
{
  const f = await createMemoryFixture()
  let first, sibling
  try {
    const session = await f.newSession()
    const { source } = appendTurn(session)
    const config = configuration({ observeAfterTokens: 1_000_000 })
    first = await mount(f, config)
    sibling = await mount(f, config)
    await settle(sibling.runtime, session)
    assert.equal(f.calls.length, 0)
    first.runtime.runNow(session.id)
    await first.runtime.dispose()
    const result = await settle(sibling.runtime, session)
    assert.equal(result.confirmedThroughSeq, source.seq)
    assert.equal(f.calls.length, 1)
    assert.equal((await sibling.runtime.readView(session.id)).runtime.queued, false)
  } finally { await sibling?.dispose(); await first?.dispose(); await f.dispose() }
}

// The old adapter may ignore cancellation, but its late output cannot cross an owner lease.
{
  const f = await createMemoryFixture()
  const started = deferred(), release = deferred()
  let first, successor
  try {
    const session = await f.newSession()
    const { source } = appendTurn(session)
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = async ({ request }) => {
      if (request.model === 'old-owner') { started.resolve(); await release.promise }
    }
    first = await mount(f, configuration({ observerModel: { provider: 'memory', model: 'old-owner', maxTokens: 2048 } }))
    await bounded(started.promise, 'old owner stream')
    successor = await mount(f, configuration({ observerModel: { provider: 'memory', model: 'new-owner', maxTokens: 2048 } }))
    successor.runtime.request(session)
    await bounded(first.dispose(), 'owner unload ignores a stuck adapter')
    const status = await settle(successor.runtime, session)
    assert.equal(status.confirmedThroughSeq, source.seq)
    assert.equal((await records(session)).length, 1)
    assert.equal((await records(session))[0].data.usage.model, 'new-owner')
    release.resolve()
    await nextImmediate()
    await settle(successor.runtime, session)
    assert.equal((await records(session)).length, 1, 'late old-owner output adds no record')
    assert.equal(f.calls.length, 2)
  } finally { release.resolve(); await successor?.dispose(); await first?.dispose(); await f.dispose() }
}

// A failed durability check retains the committed batch and retries it without paying twice.
for (const failureAt of ['flush', 'read']) {
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    const { source } = appendTurn(session)
    const failure = new Error(`One ${failureAt} checkpoint fails after the memory record commits`)
    if (failureAt === 'flush') {
      f.control.beforeFlush = ({ events }) => {
        if (!events.some(event => event.type === OM_OBSERVATIONS)) return
        delete f.control.beforeFlush
        throw failure
      }
    } else {
      f.control.beforeRead = ({ length }) => {
        if (length <= source.seq + 1) return // Fail only the post-commit prefix, not the initial source readback.
        delete f.control.beforeRead
        throw failure
      }
    }
    mounted = await mount(f)
    const pending = await settle(mounted.runtime, session)
    assert.equal(pending.committedThroughSeq, source.seq)
    assert.equal(pending.confirmedThroughSeq, -1)
    assert.equal(typeof pending.pendingRecordSeq, 'number')
    assert.match(pending.error ?? '', /checkpoint fails/)
    assert.equal((await mounted.runtime.readLedger(session)).activeObservations.length, 0)
    assert.equal(f.calls.length, 1)
    if (failureAt === 'flush') {
      await mounted.dispose()
      mounted = await mount(f)
    } else {
      mounted.runtime.invalidate(session)
      assert.equal((await mounted.runtime.status(session)).confirmedThroughSeq, -1,
        'rebuilding live state does not promote an unverified record')
    }
    mounted.runtime.request(session)
    const confirmed = await settle(mounted.runtime, session)
    assert.equal(confirmed.confirmedThroughSeq, source.seq)
    assert.equal(confirmed.pendingRecordSeq, undefined)
    assert.equal(confirmed.error, undefined)
    assert.equal(f.calls.length, 1, 'checkpoint retry does not call the model again')
    assert.equal((await records(session)).length, 1)
    assert.equal((await f.storedEvents(session)).filter(event => event.type === OM_OBSERVATIONS).length, 1)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// Parallel sessions share the same four storage slots without nested readback starvation.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const sessions = []
    for (let index = 0; index < 6; index++) {
      const session = await f.newSession()
      appendTurn(session)
      sessions.push(session)
    }
    mounted = await mount(f, configuration({ timeoutMs: 3000 }))
    await bounded(mounted.runtime.whenIdle(), 'concurrent session checkpoints', 6000)
    for (const session of sessions) {
      const status = await mounted.runtime.status(session)
      assert.equal(status.error, undefined)
      assert.ok(status.confirmedThroughSeq >= 0)
    }
    assert.equal(f.calls.length, sessions.length)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// A timed-out stream cannot strand the last turn. A second timeout must wait for new activity.
{
  const f = await createMemoryFixture()
  const entered = [deferred(), deferred()], release = deferred()
  let mounted
  try {
    const session = await f.newSession()
    const first = appendTurn(session).source
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = () => { entered[f.calls.length - 1].resolve(); return release.promise }
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    mounted = await mount(f, configuration({ retryDelayMs: 30_000 }))
    const { runtime } = mounted
    for (let attempt = 0; attempt < 2; attempt++) {
      await entered[attempt].promise
      mock.timers.tick(1000)
      const failed = await settle(runtime, session)
      assert.match(failed.error, /observer stage timed out/)
      assert.equal(failed.confirmedThroughSeq, -1)
      assert.equal(f.calls[attempt].signal.aborted, true)
      const view = await runtime.readView(session.id)
      assert.equal(view.runtime.retryInMs, attempt === 0 ? 30_000 : undefined)
      assert.equal(view.runtime.queued, false, 'a delayed retry must not block Run now')
      mock.timers.tick(29_999)
      await settle(runtime, session)
      assert.equal(f.calls.length, attempt + 1)
      mock.timers.tick(1)
    }
    await settle(runtime, session)
    assert.equal(f.calls.length, 2, 'no unbounded retry loop without another trigger')
    delete f.control.beforeStream
    const second = appendTurn(session, 2, 'New evidence after the outage.').source
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, second.seq)
    release.resolve()
    await nextImmediate()
    assert.deepEqual(sourceScopes(f), [[first.seq], [first.seq], [first.seq, second.seq]])
    assert.equal((await records(session)).length, 1, 'neither late stream may commit')
  } finally { mock.timers.reset(); release.resolve(); await mounted?.dispose(); await f.dispose() }
}

// A real turn/end received during work or backoff survives even a non-timeout failure.
for (const timing of ['running', 'cooldown']) {
  const f = await createMemoryFixture()
  const entered = deferred(), release = deferred()
  let mounted
  try {
    const session = await f.newSession()
    const first = appendTurn(session).source
    f.control.beforeStream = async () => { entered.resolve(); await release.promise; throw new Error('stream interrupted') }
    mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() })
    mounted = await mount(f, configuration({ retryDelayMs: 30_000 }))
    const { runtime } = mounted
    await entered.promise
    const nextTurn = () => appendTurn(session, 2, 'Another verified decision.').source
    let second
    if (timing === 'running') second = nextTurn()
    release.resolve()
    assert.match((await settle(runtime, session)).error, /stream interrupted/)
    delete f.control.beforeStream
    mock.timers.tick(10_000)
    if (timing === 'cooldown') {
      assert.equal((await runtime.readView(session.id)).runtime.retryInMs, undefined)
      second = nextTurn()
      runtime.request(session)
    }
    await settle(runtime, session)
    assert.equal((await runtime.readView(session.id)).runtime.retryInMs, 20_000)
    assert.equal(f.calls.length, 1)
    mock.timers.tick(20_000)
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, second.seq, timing)
    assert.deepEqual(sourceScopes(f), [[first.seq], [first.seq, second.seq]])
  } finally { mock.timers.reset(); release.resolve(); await mounted?.dispose(); await f.dispose() }
}

// Backoff refuses immediate re-dispatch without inventing a confirmed cursor.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    appendTurn(session)
    f.control.streamFailure = new Error('Intentional worker failure for retry delay')
    mounted = await mount(f, configuration({ retryDelayMs: 60_000 }))
    const failed = await settle(mounted.runtime, session)
    assert.equal(failed.committedThroughSeq, -1)
    assert.equal(failed.confirmedThroughSeq, -1)
    assert.match(failed.error ?? '', /worker failure/)
    delete f.control.streamFailure
    mounted.runtime.request(session)
    await settle(mounted.runtime, session)
    assert.equal(f.calls.length, 1, 'an immediate request cannot bypass retryDelayMs')
    assert.equal((await records(session)).length, 0)
    const view = await mounted.runtime.readView(session.id)
    assert.equal(view.runtime.queued, false, 'a deferred trigger is not a runnable job')
    assert.ok(view.runtime.retryInMs > 0)
    assert.equal(view.session.queued, false)
    assert.equal(view.session.canRun, true)
    mounted.runtime.runNow(session.id)
    assert.equal((await settle(mounted.runtime, session)).error, undefined)
    assert.equal((await mounted.runtime.readView(session.id)).runtime.retryInMs, undefined)
    assert.equal(f.calls.length, 2)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// invalidate drops the old generation even if a stream returns after a new request completed.
{
  const f = await createMemoryFixture()
  const started = deferred(), release = deferred()
  let mounted
  try {
    const session = await f.newSession()
    const { source } = appendTurn(session)
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = async () => {
      if (f.calls.length === 1) { started.resolve(); await release.promise }
    }
    mounted = await mount(f)
    await bounded(started.promise, 'pre-invalidate worker')
    mounted.runtime.invalidate(session)
    mounted.runtime.request(session)
    const status = await settle(mounted.runtime, session)
    assert.equal(status.confirmedThroughSeq, source.seq)
    release.resolve()
    await nextImmediate()
    assert.equal((await records(session)).length, 1)
    assert.equal(f.calls.length, 2)
    assert.equal((await mounted.runtime.status(session)).running, false)
  } finally { release.resolve(); await mounted?.dispose(); await f.dispose() }
}

// Reusing the same id creates a new Session object; the old object never receives a late write.
{
  const f = await createMemoryFixture()
  const started = deferred(), release = deferred()
  let mounted
  try {
    const previous = await f.newSession()
    const { source } = appendTurn(previous)
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = async () => {
      if (f.calls.length === 1) { started.resolve(); await release.promise }
    }
    mounted = await mount(f)
    await bounded(started.promise, 'old Session worker')
    const replacement = await f.restore(previous)
    assert.equal(replacement.id, previous.id)
    assert.notEqual(replacement, previous)
    mounted.runtime.request(replacement)
    const status = await settle(mounted.runtime, replacement)
    assert.equal(status.confirmedThroughSeq, source.seq)
    release.resolve()
    await nextImmediate()
    assert.equal((await records(previous)).length, 0, 'stale Session remains immutable after detachment')
    assert.equal((await records(replacement)).length, 1)
    assert.equal(f.calls.length, 2)
    mounted.runtime.request(previous)
    await settle(mounted.runtime, replacement)
    assert.equal(f.calls.length, 2)
  } finally { release.resolve(); await mounted?.dispose(); await f.dispose() }
}

// Forking an in-flight source never copies a controller, pending batch or old-generation output.
{
  const f = await createMemoryFixture()
  const started = deferred(), release = deferred()
  let mounted
  try {
    const parent = await f.newSession()
    const { source } = appendTurn(parent)
    f.control.ignoreLLMAbort = true
    f.control.beforeStream = async () => {
      if (f.calls.length === 1) { started.resolve(); await release.promise }
    }
    mounted = await mount(f)
    await bounded(started.promise, 'parent pending at fork')
    const child = await f.fork(parent, source.seq)
    mounted.runtime.invalidate(parent)
    mounted.runtime.request(child)
    assert.equal((await settle(mounted.runtime, child)).confirmedThroughSeq, source.seq)
    assert.equal((await records(child)).length, 1)
    assert.equal((await records(parent)).length, 0)
    release.resolve()
    await nextImmediate()
    assert.equal((await records(parent)).length, 0, 'the old fork source cannot receive a late result')
    assert.equal((await records(child)).length, 1)
    assert.equal(f.calls.length, 2, 'the child independently observes the inherited uncommitted source')
  } finally { release.resolve(); await mounted?.dispose(); await f.dispose() }
}

// Hydration, both sides of the fork cut, and restore use durable source cursors, not firstLiveSeq.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const parent = await f.newSession()
    const { source } = appendTurn(parent)
    mounted = await mount(f)
    await settle(mounted.runtime, parent)
    const [record] = await records(parent)
    const inherited = await f.fork(parent, record.seq)
    assert.equal(inherited.inheritedEventCount, record.seq + 1)
    mounted.runtime.request(inherited)
    assert.equal((await settle(mounted.runtime, inherited)).confirmedThroughSeq, source.seq)
    assert.equal(f.calls.length, 1, 'an inherited confirmed record prevents paying for inherited sources again')
    assert.equal((await mounted.runtime.readLedger(inherited)).activeObservations.length, 1)
    const early = await f.fork(parent, source.seq)
    mounted.runtime.request(early)
    await settle(mounted.runtime, early)
    assert.equal(f.calls.length, 2, 'a cut before the OM record must observe its inherited source')
    assert.deepEqual(sourceScopes(f)[1], [source.seq])
    const childSource = appendTurn(inherited, 2, 'The fork owns a separate verified parser result.').source
    await settle(mounted.runtime, inherited)
    assert.deepEqual(sourceScopes(f)[2], [childSource.seq])
    assert.equal((await mounted.runtime.status(parent)).confirmedThroughSeq, source.seq)
    const restored = await f.restore(inherited)
    assert.ok(restored.firstLiveSeq > restored.inheritedEventCount)
    mounted.runtime.request(restored)
    assert.equal((await settle(mounted.runtime, restored)).confirmedThroughSeq, childSource.seq)
    assert.equal(f.calls.length, 3, 'restore hydrates existing records rather than skipping or re-observing old history')
    assert.equal((await mounted.runtime.readLedger(restored)).activeObservations.length, 2)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// The configured per-run batch cap leaves the remaining sources pending for a later trigger.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    const sources = [1, 2, 3].map(turn => appendTurn(session, turn, `Verified chunk ${turn}. ${'parser evidence '.repeat(35)}`).source)
    mounted = await mount(f, configuration({ chunkMaxTokens: 256, maxBatchesPerRun: 2 }))
    const first = await settle(mounted.runtime, session)
    assert.equal(f.calls.length, 2)
    assert.equal(first.confirmedThroughSeq, sources[1].seq)
    assert.deepEqual(sourceScopes(f), [[sources[0].seq], [sources[1].seq]])
    mounted.runtime.request(session)
    assert.equal((await settle(mounted.runtime, session)).confirmedThroughSeq, sources[2].seq)
    assert.equal(f.calls.length, 3)
    assert.equal(foldMemoryLedger(await session.readEvents()).invalidRecords, 0)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// A long message consumes bounded batches, resumes across triggers, and commits only once.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    const first = appendTurn(session, 1, '不要改公共 API。' + '🙂Example data. '.repeat(180)).source
    const second = appendTurn(session, 2, 'Subsequent short message.').source
    const source = collectMemorySources(await session.readEvents())[0]
    mounted = await mount(f, configuration({ chunkMaxTokens: 256, maxBatchesPerRun: 1 }))
    assert.equal((await settle(mounted.runtime, session)).confirmedThroughSeq, -1)
    assert.equal((await records(session)).length, 0)
    const firstPart = f.calls[0]
    f.control.streamFailure = new Error('temporary failure')
    mounted.runtime.request(session)
    assert.match((await settle(mounted.runtime, session)).error, /temporary failure/)
    assert.equal((await records(session)).length, 0)
    delete f.control.streamFailure
    for (let index = 0; index < 20; index++) {
      const before = f.calls.length
      mounted.runtime.request(session)
      const status = await settle(mounted.runtime, session)
      assert.equal(status.error, undefined)
      assert.equal(f.calls.length, before + 1)
      if (status.confirmedThroughSeq === second.seq) break
    }
    const [a, b] = await records(session)
    assert.deepEqual(a.data.sourceSeqs, [first.seq])
    assert.deepEqual(b.data.sourceSeqs, [second.seq])
    assert.equal(a.data.observations.filter(record => record.protected).length, 1)
    const parts = [firstPart, ...f.calls.slice(2, -1)].map(call => JSON.parse(call.messages[0].content[0].text).sources[0])
    assert.equal(parts.map(part => part.text).join(''), source.text, 'no overlap or truncation after a retry')
    assert.ok(parts.every(part => part.text.isWellFormed() && estimateEntryTokens(part.text) + 32 <= 256))
    const view = await mounted.runtime.readView(session.id)
    assert.equal(view.usage.successfulBatches, parts.length + 1)
    assert.equal(view.usage.inputTokens, (parts.length + 1) * 10)
    assert.equal(view.tail.sourceCount, 0)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// A model window smaller than chunkMaxTokens first contracts a source prefix, then a single message.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    const first = appendTurn(session, 1, 'a'.repeat(3800)).source
    const second = appendTurn(session, 2, 'b'.repeat(3800)).source
    const third = appendTurn(session, 3, 'Never change the schema. Payload: ' + '🙂payload '.repeat(1200)).source
    const [, , original] = collectMemorySources(await session.readEvents())
    assert.equal(original.constraints[0].text, 'Never change the schema.')
    const llm = f.context.get('llm')
    let contextWindow = 4550
    llm.resolveModelInfo = async (provider, id) => ({ provider, id, context: { contextWindow } })
    const stream = llm.stream
    llm.stream = async function* (request) {
      for await (const chunk of stream(request)) {
        if (chunk.type === 'usage') chunk.usage = { ...chunk.usage, cacheReadTokens: 17, cacheWriteTokens: 2 }
        yield chunk
      }
    }
    mounted = await mount(f, configuration({ maxBatchesPerRun: 1 }))
    const { runtime } = mounted
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, first.seq)
    runtime.request(session)
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, second.seq)
    assert.deepEqual(sourceScopes(f), [[first.seq], [second.seq]])
    runtime.request(session)
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, second.seq)
    assert.equal(f.calls.length, 3, 'the oversized source made partial progress')
    contextWindow = 1
    runtime.request(session)
    const blocked = await settle(runtime, session)
    assert.match(blocked.error, /context budget exceeded/)
    assert.equal(blocked.confirmedThroughSeq, second.seq)
    assert.equal(f.calls.length, 3, 'an impossible one-codepoint envelope never dispatches a stream')
    contextWindow = 4550
    for (let i = 0; i < 10; i++) {
      runtime.request(session)
      const status = await settle(runtime, session)
      assert.equal(status.error, undefined)
      if (status.confirmedThroughSeq === third.seq) break
    }
    const parts = f.calls.slice(2).map(request => JSON.parse(request.messages[0].content[0].text).sources[0])
    assert.ok(parts.length > 1 && parts.every(part => part.fragment && part.text.isWellFormed()))
    assert.equal(parts.map(part => part.text).join(''), original.text)
    const batch = (await records(session)).at(-1).data
    assert.deepEqual(batch.sourceSeqs, [third.seq])
    assert.equal(batch.observations.filter(record => record.protected).length, 1)
    assert.equal(batch.earlierParts.cacheReadTokens, (parts.length - 1) * 17)
    const { usage } = await runtime.readView(session.id)
    assert.equal(usage.successfulBatches, f.calls.length)
    assert.equal(usage.cacheReadTokens, f.calls.length * 17)
    assert.equal(usage.cacheWriteTokens, f.calls.length * 2)
    assert.equal(usage.live.calls, f.calls.length)
    assert.equal(usage.live.cacheReadTokens, usage.cacheReadTokens)
    assert.equal(usage.last[0].cacheWriteTokens, 2)
  } finally { await mounted?.dispose(); await f.dispose() }
}

// Failed calls with a final usage snapshot are billed once, without adding ledger costs to live reports.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    appendTurn(session)
    const llm = f.context.get('llm')
    const stream = llm.stream
    llm.stream = async function* (request) {
      if (request.model === 'fallback') return yield* stream(request)
      yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 1, cacheReadTokens: 4 } }
      yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 3, cacheReadTokens: 4 } }
      throw new Error('provider failed after billing')
    }
    mounted = await mount(f, configuration({ fallbackModels: [{ provider: 'memory', model: 'fallback' }] }))
    assert.equal((await settle(mounted.runtime, session)).error, undefined)
    const { usage } = await mounted.runtime.readView(session.id)
    assert.equal(usage.successfulBatches, 1)
    assert.equal(usage.last[0].model, 'fallback')
    assert.equal(usage.inputTokens, 10)
    assert.equal(usage.cacheReadTokens, undefined)
    assert.deepEqual(usage.live, { calls: 2, inputTokens: 15, outputTokens: 23, cacheReadTokens: 4 })
  } finally { await mounted?.dispose(); await f.dispose() }
}
// An oversize rule is not a license to skip a source, truncate the rule or pin the cursor.
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession()
    const target = 'src/' + 'xy'.repeat(1130) + '.ts'
    const clause = `不要修改 ${target}。`
    const first = appendTurn(session, 1, clause).source
    const tail = appendTurn(session, 2, 'The short follow-up.').source
    mounted = await mount(f, configuration({ chunkMaxTokens: 256, maxBatchesPerRun: 1 }))
    const runtime = mounted.runtime
    assert.equal((await settle(runtime, session)).confirmedThroughSeq, -1)
    assert.equal((await records(session)).length, 0, 'no host pins before every fragment completes')
    for (let turn = 0; turn < 5; turn++) {
      runtime.runNow(session.id)
      const status = await settle(runtime, session)
      assert.equal(status.error, undefined)
      if (status.confirmedThroughSeq === tail.seq) break
    }
    const durable = await f.storedEvents(session)
    const ledger = foldMemoryLedger(durable)
    assert.equal(ledger.observedThroughSeq, tail.seq)
    assert.equal(ledger.invalidRecords, 0)
    const [pin] = ledger.activeObservations.filter(record => record.protected)
    assert.equal(pin.content, clause)
    assert.deepEqual(pin.sourceEventSeqs, [first.seq])
    const prompt = renderMemoryProjection(ledger, { maxTokens: 512 })
    assert.ok(prompt.observationIds.includes(pin.id))
    assert.ok(prompt.text.includes(`recall "#${first.seq}"`))
    const batch = durable.find(event => event.type === OM_OBSERVATIONS)
    assert.equal(batch.data.sourceRules, 'derive')
    const forged = structuredClone(durable)
    forged[batch.seq].data.observations.push({ ...pin })
    assert.ok(foldMemoryLedger(forged).invalidRecords > 0, 'a persisted observation cannot claim derived authority')
    appendTurn(session, 3, `现在可以改 ${target}。`)
    for (let turn = 0; turn < 5; turn++) {
      runtime.runNow(session.id)
      assert.equal((await settle(runtime, session)).error, undefined)
      if ((await runtime.readLedger(session)).supersededIds.has(pin.id)) break
    }
    assert.ok((await runtime.readLedger(session)).supersededIds.has(pin.id))
  } finally { await mounted?.dispose(); await f.dispose() }
}

// Default-off, missing independent model, unavailable persistence and subagent policy spend no calls.
assert.throws(() => resolveMemoryConfig({ enabled: true }), /explicit model/)
for (const policy of ['disabled', 'unavailable', 'subagent-origin', 'subagent-depth']) {
  const f = await createMemoryFixture({ persistence: policy === 'unavailable' ? false : undefined })
  let mounted
  try {
    const meta = policy === 'subagent-origin' ? { origin: 'subagent', parentSession: 'parent' }
      : policy === 'subagent-depth' ? { delegationDepth: 1 } : {}
    const session = await f.newSession(meta)
    appendTurn(session)
    mounted = await mount(f, policy === 'disabled' ? resolveMemoryConfig({}) : configuration())
    mounted.runtime.request(session)
    const status = await settle(mounted.runtime, session)
    assert.equal(f.calls.length, 0, policy)
    assert.equal(f.lookups.length, 0, policy)
    assert.equal(status.committedThroughSeq, -1)
    assert.equal(status.confirmedThroughSeq, -1)
    assert.equal((await records(session)).length, 0)
  } finally { await mounted?.dispose(); await f.dispose() }
}
{
  const f = await createMemoryFixture()
  let mounted
  try {
    const session = await f.newSession({ origin: 'side', parentSession: 'source' })
    appendTurn(session)
    mounted = await mount(f)
    await settle(mounted.runtime, session)
    assert.equal(f.calls.length, 1, 'side conversations are not subagents')
  } finally { await mounted?.dispose(); await f.dispose() }
}

console.log('om-runtime: PASS (real fibers/feed, single flight/leases, late cancellation, durable cursors, retry, fork/restore, caps/gates)')
