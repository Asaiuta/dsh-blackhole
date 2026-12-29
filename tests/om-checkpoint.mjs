/** Exercise bundled checkpoints through real Store dispatch and durable JSONL readback. */
import assert from 'node:assert/strict'
import { mkdtemp, open, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setImmediate as nextImmediate } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { SessionStore, appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { SessionProjectionRegistry } from '@deepseek-ai/dsh-session-projection'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { MemoryCheckpoint, OM_OBSERVATIONS } from '../lib/index.js'

export function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

export async function bounded(work, label, timeoutMs = 3000) {
  let timer
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Test timed out: ${label}`)), timeoutMs)
    })])
  } finally { clearTimeout(timer) }
}

/** Only persistence and the LLM are fake; storage reads never consult Session memory. */
export async function createMemoryFixture(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'blackhole-om-runtime-'))
  const context = new Context()
  const entries = new Map()
  const owned = new Map()
  const fibers = []
  const readers = []
  const calls = []
  const lookups = []
  const flushes = []
  const control = {}
  let serial = 0

  async function stored(entry) {
    const lines = (await readFile(entry.path, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line))
    return { metadata: lines[0], events: lines.slice(1) }
  }
  async function append(entry, events) {
    const snapshot = structuredClone(events)
    const work = entry.queue.then(async () => {
      const current = await stored(entry)
      for (let index = 0; index < snapshot.length; index++) {
        assert.equal(snapshot[index].seq, current.events.length + index, 'provider writes a contiguous durable prefix')
      }
      if (snapshot.length === 0) return
      const handle = await open(entry.path, 'a')
      try {
        await handle.writeFile(snapshot.map(event => JSON.stringify(event)).join('\n') + '\n')
        await handle.sync()
      } finally { await handle.close() }
    })
    entry.queue = work.catch(() => {})
    return work
  }
  function writer(entry) {
    assert.equal(entry.writer, undefined, 'only one write handle owns a stored Session')
    let closed = false
    const handle = {
      id: entry.header.id, header: entry.header, inheritedEventCount: entry.cut, access: 'write',
      async read(offset = 0, length = Number.MAX_SAFE_INTEGER, { signal } = {}) {
        signal?.throwIfAborted()
        return { eventState: 'detached', events: (await stored(entry)).events.slice(offset, offset + length) }
      },
      append(events, { signal } = {}) { signal?.throwIfAborted(); return append(entry, events) },
      async flush() { await entry.queue },
      async close() {
        if (closed) return
        closed = true
        await entry.queue
        if (entry.writer === handle) entry.writer = undefined
      },
    }
    entry.writer = handle
    return handle
  }
  const persistence = {
    identity: Symbol('file-memory-persistence'),
    async create(header, creation = {}) {
      assert.equal(entries.has(header.id), false, 'provider refuses duplicate stored Session ids')
      const entry = {
        header: structuredClone(header), cut: creation.inheritedEventCount ?? 0,
        path: join(root, `${++serial}.jsonl`), pending: [], queue: Promise.resolve(), writer: undefined,
      }
      const handle = await open(entry.path, 'wx')
      try {
        await handle.writeFile(JSON.stringify({ header: entry.header, inheritedEventCount: entry.cut }) + '\n')
        await handle.sync()
      } finally { await handle.close() }
      entries.set(header.id, entry)
      if (creation.parentSource) {
        const parent = entries.get(creation.parentSource.sessionId)
        assert.ok(parent !== undefined, 'fork parent must be stored')
        const parentEvents = (await stored(parent)).events
        assert.ok(parentEvents.length >= creation.parentSource.endSeq, 'fork parent must store the inherited prefix')
        await append(entry, [...parentEvents.slice(0, creation.parentSource.endSeq), ...creation.parentSource.continuation])
      }
      return writer(entry)
    },
    async open(id, access, { signal } = {}) {
      const entry = entries.get(id)
      if (!entry) throw new Error(`No stored Session: ${id}`)
      if (access === 'write') return writer(entry)
      assert.equal(access, 'read', 'checkpoint only borrows read access')
      await control.beforeOpen?.({ id, signal })
      if (!control.ignoreAbort) signal?.throwIfAborted()
      const { metadata } = await stored(entry)
      const reader = {
        id, header: metadata.header, inheritedEventCount: metadata.inheritedEventCount, access: 'read',
        reads: [], closed: false, closing: undefined,
        async read(offset = 0, length = Number.MAX_SAFE_INTEGER, readOptions = {}) {
          reader.reads.push({ offset, length, signal: readOptions.signal })
          await control.beforeRead?.({ reader, offset, length, signal: readOptions.signal })
          if (!control.ignoreAbort) readOptions.signal?.throwIfAborted()
          if (control.readFailure) {
            const failure = control.readFailure
            delete control.readFailure
            throw failure
          }
          const snapshot = (await stored(entry)).events.slice(offset, offset + length)
          return { eventState: 'detached', events: control.readEvents ? control.readEvents(snapshot) : snapshot }
        },
        close() {
          return reader.closing ??= (async () => {
            await control.beforeClose?.(reader)
            reader.closed = true
            control.onClose?.(reader)
          })()
        },
      }
      Object.assign(reader, control.readerMetadata)
      readers.push(reader)
      return reader
    },
    async stat(id) {
      const entry = entries.get(id)
      if (!entry) return undefined
      const snapshot = await stored(entry)
      return { header: snapshot.metadata.header, eventCount: snapshot.events.length, revision: String(snapshot.events.length) }
    },
  }
  const removePersistence = options.persistence === false ? undefined : context.provide('sessionPersistence', persistence)
  const llm = {
    async resolveModelInfo(provider, model, signal) {
      lookups.push({ provider, model, signal })
      signal?.throwIfAborted()
      return { provider, id: model, context: { contextWindow: 131072 } }
    },
    stream(request) {
      calls.push(request)
      const scope = JSON.parse(request.messages[0].content[0].text)
      control.onStream?.({ request, scope })
      return (async function* () {
        await control.beforeStream?.({ request, scope })
        if (!control.ignoreLLMAbort) request.signal?.throwIfAborted()
        if (control.streamFailure) throw control.streamFailure
        const observations = scope.sources.map(source => ({
          content: `Verified ${request.model} source ${source.seq}: ${source.text.slice(-80).replace(/\s+/g, ' ')}`,
          relevance: 'high', sourceEventSeqs: [source.seq], supersedes: [],
        }))
        const block = { type: 'tool-call', id: `memory-${calls.length}`, name: 'record_observations',
          arguments: JSON.stringify({ complete: true, observations }) }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 20 } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  }
  context.provide('llm', llm)
  for (const plugin of [PersistedSessionDataService, SessionStore, SessionProjectionRegistry, TokenMeter]) {
    fibers.push(await context.plugin(plugin))
  }
  const store = context.get('sessions')
  const dataService = context.get('sessionData')
  const removeFeed = context.on('session/event', (session, event) => {
    const entry = entries.get(session.id)
    if (entry && entry.writer) entry.pending.push(structuredClone(event))
  })
  const removeFlush = options.routing === false ? undefined : context.on('session/flush', async session => {
    flushes.push(session)
    const entry = entries.get(session.id)
    if (!entry?.writer) return
    await control.beforeFlush?.({ session, events: [...entry.pending] })
    if (control.flushFailure) {
      const failure = control.flushFailure
      delete control.flushFailure
      throw failure
    }
    const batch = entry.pending.splice(0)
    try { await append(entry, batch) } catch (error) { entry.pending.unshift(...batch); throw error }
    await control.afterFlush?.(session)
  })

  async function attach(data, mode) {
    const session = store.prepare(data, { mode })
    // Only the pre-entry prefix goes through data.flush; live events use Store routing.
    await data.flush()
    const detach = store.enter(session)
    try { store.announce(session) } catch (error) { detach(); await data.close(); throw error }
    owned.set(session, { data, detach, detached: false })
    return session
  }
  async function newSession(meta = {}, id = `memory-session-${++serial}`) {
    return attach(await dataService.create(id, meta), 'create')
  }
  async function detach(session) {
    const owner = owned.get(session)
    if (!owner || owner.detached) return
    if (removeFlush && entries.get(session.id)?.writer) await store.flush(session)
    owner.detach()
    owner.detached = true
    await owner.data.close()
  }
  async function fork(session, at, meta = {}) {
    const data = await owned.get(session).data.fork(`memory-fork-${++serial}`, { at, meta })
    return attach(data, 'create')
  }
  async function restore(session) {
    await detach(session)
    return attach(await dataService.open(session.id, { mode: 'write' }), 'restore')
  }
  async function dispose() {
    delete control.beforeOpen; delete control.beforeRead; delete control.beforeClose
    delete control.beforeFlush; delete control.afterFlush; delete control.flushFailure
    for (const session of owned.keys()) await detach(session)
    await removeFlush?.()
    await removeFeed()
    for (const fiber of fibers.reverse()) await fiber.dispose()
    await removePersistence?.()
    await rm(root, { recursive: true, force: true })
  }
  return { root, context, store, dataService, persistence, control, calls, lookups, flushes, readers,
    newSession, detach, fork, restore, dispose, removeFlush,
    storedEvents: async session => (await stored(entries.get(session.id))).events }
}

export function appendTurn(session, turn = 1, text = 'The parser decision was verified.') {
  session.append('turn/start', { turn })
  session.append('step/start', { turn, step: 1 })
  const source = session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  session.append('step/end', { turn, step: 1 })
  const end = session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return { source, end }
}

export function appendObservationRecord(session, source) {
  return appendPluginRecord(session, OM_OBSERVATIONS, {
    version: 2, throughSeq: source.seq, sourceSeqs: [source.seq], observations: [],
  })
}

async function checkpointTests() {
  const signal = () => new AbortController().signal
  {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      let rejected, attempts = 0
      f.context.on('session/event', (current, event) => {
        if (current !== session || event.type !== 'user/message') return
        attempts++
        try { appendPluginRecord(session, 'plugin:test/reentrant', { attempt: true }) } catch (error) { rejected = error }
      })
      const { source } = appendTurn(session)
      assert.equal(attempts, 1)
      assert.match(rejected?.message ?? '', /cannot reenter/)
      const seq = appendObservationRecord(session, source)
      const checkpoint = new MemoryCheckpoint(f.context, 1000)
      assert.equal(checkpoint.available(session), true)
      assert.equal(await checkpoint.verify(session, seq, signal(), () => true), true)
      assert.deepEqual(f.readers[0].reads.map(({ offset, length }) => [offset, length]), [[0, seq + 1]], 'durability proves every source and record in the committed prefix')
      assert.equal(f.readers[0].closed, true)
      const records = (await f.storedEvents(session)).filter(event => event.type === OM_OBSERVATIONS)
      assert.equal(records.length, 1)
      assert.equal(records[0].ignorable, true)
      assert.equal((await session.readEvents()).some(event => event.type === 'plugin:test/reentrant'), false)
      for (const bad of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER + 1, seq + 100]) {
        assert.equal(await checkpoint.verify(session, bad, signal(), () => true), false)
      }
      await f.detach(session)
      assert.equal(checkpoint.available(session), false)
      assert.equal(await checkpoint.verify(session, seq, signal(), () => true), false)
    } finally { await f.dispose() }
  }
  // Exact OM bytes alone cannot certify changed, missing, or reordered source history.
  for (const corrupt of ['source', 'missing', 'order']) {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const seq = appendObservationRecord(session, source)
      f.control.readEvents = events => {
        assert.equal(events.at(-1).type, OM_OBSERVATIONS, 'the committed record itself remains present')
        if (corrupt === 'missing') return events.filter(event => event.seq !== source.seq)
        if (corrupt === 'order') return [...events].reverse()
        return events.map(event => event.seq === source.seq ? { ...event, data: createUserMessage({
          source: { kind: 'user' }, content: [{ type: 'text', text: 'Storage source disagrees with the live log.' }],
        }) } : event)
      }
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, seq, signal(), () => true), false, corrupt)
      assert.ok(f.readers.every(reader => reader.closed))
    } finally { await f.dispose() }
  }
  {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const sources = Array.from({ length: 70 }, (_, index) => appendTurn(session, index + 1).source)
      const seq = appendPluginRecord(session, OM_OBSERVATIONS, {
        version: 2, throughSeq: sources.at(-1).seq, sourceSeqs: sources.map(source => source.seq), observations: [],
      })
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, seq, signal(), () => true), true)
      const reads = f.readers[0].reads.map(({ offset, length }) => [offset, length])
      assert.deepEqual(reads, [[0, 128], [128, 128], [256, seq + 1 - 256]], 'large proofs read a complete bounded prefix')
      assert.equal(f.readers[0].closed, true)
    } finally { await f.dispose() }
  }
  for (const failureStage of ['flush', 'read']) {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const seq = appendObservationRecord(session, source)
      const original = new Error(`Intentional ${failureStage} failure`)
      f.control[`${failureStage}Failure`] = original
      const checkpoint = new MemoryCheckpoint(f.context, 1000)
      await assert.rejects(checkpoint.verify(session, seq, signal(), () => true), error => error === original)
      assert.equal((await session.readEvents()).filter(event => event.type === OM_OBSERVATIONS).length, 1)
      assert.equal(await checkpoint.verify(session, seq, signal(), () => true), true)
      assert.equal((await f.storedEvents(session)).filter(event => event.type === OM_OBSERVATIONS).length, 1)
      assert.ok(f.readers.every(reader => reader.closed), 'failed read still closes its borrowed handle')
    } finally { await f.dispose() }
  }
  for (const telemetry of [false, true]) {
    const f = await createMemoryFixture({ routing: false })
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const seq = appendObservationRecord(session, source)
      const removeTelemetry = telemetry ? f.context.on('session/flush', () => {}) : undefined
      assert.equal(await f.store.flush(session), telemetry)
      assert.ok(await f.persistence.stat(session.id), 'existing storage alone does not prove this record persisted')
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, seq, signal(), () => true), false)
      assert.equal((await f.storedEvents(session)).length, 0)
      await removeTelemetry?.()
    } finally { await f.dispose() }
  }
  {
    const f = await createMemoryFixture({ persistence: false })
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const checkpoint = new MemoryCheckpoint(f.context, 1000)
      assert.equal(checkpoint.available(session), false)
      assert.equal(await checkpoint.verify(session, appendObservationRecord(session, source), signal(), () => true), false)
    } finally { await f.dispose() }
  }
  for (const changedAt of ['flush', 'read']) {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const seq = appendObservationRecord(session, source)
      f.control[changedAt === 'flush' ? 'afterFlush' : 'beforeRead'] = () => { f.persistence.identity = Symbol('replacement-provider') }
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, seq, signal(), () => true), false)
      assert.ok(f.readers.every(reader => reader.closed))
    } finally { await f.dispose() }
  }
  for (const metadata of [{ id: 'wrong-id' }, { access: 'write' }, { inheritedEventCount: 1 }]) {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      f.control.readerMetadata = metadata
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, appendObservationRecord(session, source), signal(), () => true), false)
      assert.equal(f.readers[0].closed, true)
      assert.equal(f.readers[0].reads.length, 0)
    } finally { await f.dispose() }
  }
  {
    const f = await createMemoryFixture()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      f.control.readerMetadata = { header: { ...session.header, createdAt: session.header.createdAt + 1 } }
      assert.equal(await new MemoryCheckpoint(f.context, 1000).verify(session, appendObservationRecord(session, source), signal(), () => true), false)
      assert.equal(f.readers[0].closed, true)
    } finally { await f.dispose() }
  }
  for (const stalledAt of ['open', 'read', 'close']) {
    const f = await createMemoryFixture()
    const entered = deferred(), release = deferred(), closed = deferred()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const seq = appendObservationRecord(session, source)
      f.control.ignoreAbort = true
      f.control[`before${stalledAt[0].toUpperCase()}${stalledAt.slice(1)}`] = async () => { entered.resolve(); await release.promise }
      f.control.onClose = () => closed.resolve()
      const result = new MemoryCheckpoint(f.context, 100).verify(session, seq, signal(), () => true)
      const rejection = assert.rejects(result, /checkpoint timed out/)
      await bounded(entered.promise, `${stalledAt} entered`)
      await bounded(rejection, `${stalledAt} timeout`, 1000)
      release.resolve()
      await bounded(closed.promise, `${stalledAt} late handle closed`)
      assert.equal(f.readers.length, 1)
      assert.equal(f.readers[0].closed, true)
      if (stalledAt === 'open') assert.equal(f.readers[0].reads.length, 0, 'late open never starts a stale read')
    } finally { release.resolve(); await nextImmediate(); await f.dispose() }
  }
  {
    const f = await createMemoryFixture()
    const entered = deferred(), release = deferred()
    try {
      const session = await f.newSession()
      const { source } = appendTurn(session)
      const controller = new AbortController()
      const reason = new Error('Caller cancelled checkpoint')
      f.control.beforeFlush = async () => { entered.resolve(); await release.promise }
      const result = new MemoryCheckpoint(f.context, 1000).verify(session, appendObservationRecord(session, source), controller.signal, () => true)
      const rejection = assert.rejects(result, error => error === reason)
      await bounded(entered.promise, 'flush entered')
      controller.abort(reason)
      await bounded(rejection, 'caller abort')
      release.resolve()
      await nextImmediate()
      assert.equal(f.readers.length, 0)
    } finally { release.resolve(); await f.dispose() }
  }
  {
    const f = await createMemoryFixture()
    const entered = deferred(), release = deferred()
    const running = []
    const waiting = new AbortController()
    try {
      const sessions = await Promise.all(Array.from({ length: 6 }, () => f.newSession()))
      const seqs = sessions.map(session => appendObservationRecord(session, appendTurn(session).source))
      const checkpoint = new MemoryCheckpoint(f.context, 3000)
      let flushCount = 0
      f.control.beforeFlush = async () => {
        if (++flushCount === 4) entered.resolve()
        await release.promise
      }
      for (let i = 0; i < 4; i++) running.push(checkpoint.verify(sessions[i], seqs[i], signal(), () => true))
      await bounded(entered.promise, 'all checkpoint slots occupied')
      const reason = new Error('Caller cancelled while queued')
      const queued = checkpoint.verify(sessions[4], seqs[4], waiting.signal, () => true)
      const rejection = assert.rejects(queued, error => error === reason)
      running.push(checkpoint.verify(sessions[5], seqs[5], signal(), () => true))
      waiting.abort(reason)
      await bounded(rejection, 'queued caller abort')
      assert.equal(flushCount, 4)
      release.resolve()
      assert.deepEqual(await Promise.all(running), [true, true, true, true, true])
      assert.equal(flushCount, 5, 'the cancelled waiter never flushes and does not take a slot')
    } finally { waiting.abort(); release.resolve(); await Promise.allSettled(running); await f.dispose() }
  }
  console.log('om-checkpoint: PASS (real Store, fsynced readback, false durability, identity, metadata, cancellation, late cleanup)')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await checkpointTests()
