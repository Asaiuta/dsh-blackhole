/** Real DSH scope carriers prevent a preset worker from observing another live agent. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { MemoryRuntime } from '../lib/om-runtime.js'
import { resolveMemoryConfig, memoryWorkerSessionId } from '../lib/index.js'
import { createMemoryFixture, appendTurn, bounded } from './om-checkpoint.mjs'

const require = createRequire(import.meta.url)
const agentRequire = createRequire(require.resolve('@deepseek-ai/dsh-agent/package.json'))
const { createScope } = await import(pathToFileURL(agentRequire.resolve('@deepseek-ai/dsh-scope')).href)
const configuration = resolveMemoryConfig({ enabled: true, observerModel: { provider: 'memory', model: 'observer', maxTokens: 2048 },
  observeAfterTokens: 1, reflectAfterTokens: 1_000_000, poolMaxTokens: 1_000_000, timeoutMs: 1000, retryDelayMs: 0 })

for (const delayedRegistration of [false, true]) {
  const f = await createMemoryFixture()
  let runtime, firstScope, secondScope, removeAgents, ownerFiber
  try {
    const first = await f.newSession()
    const second = await f.newSession()
    const firstSource = appendTurn(first, 1, 'First agent owns this parser fact.').source
    const secondSource = appendTurn(second, 1, 'Second agent owns a separate parser fact.').source
    const firstAgent = { id: first.id, session: first }
    const secondAgent = { id: second.id, session: second }
    const agents = new Map(delayedRegistration ? [] : [[first.id, firstAgent], [second.id, secondAgent]])
    removeAgents = f.context.provide('agents', { get: id => agents.get(id), list: () => [...agents.values()] })
    const owner = context => {
      firstScope = createScope(context, firstAgent)
      secondScope = createScope(context, secondAgent)
    }
    owner.inject = ['sessions', 'llm', 'tokenMeter']
    ownerFiber = await f.context.plugin(owner)
    runtime = new MemoryRuntime(firstScope.ctx, configuration)
    runtime.start()
    await bounded(runtime.whenIdle(), 'scoped cold start')
    if (delayedRegistration) {
      assert.equal(f.calls.length, 0, 'an unregistered scoped owner cannot use an unscoped probe to scan other sessions')
      agents.set(first.id, firstAgent)
      agents.set(second.id, secondAgent)
      await agentEvents(f.context, secondAgent).serial('agent/created', { source: 'startup' })
      await bounded(runtime.whenIdle(), 'other agent creation')
      assert.equal(f.calls.length, 0, 'a different agent lifecycle carrier is not admitted')
      await agentEvents(f.context, firstAgent).serial('agent/created', { source: 'startup' })
      await bounded(runtime.whenIdle(), 'own agent creation')
    }
    assert.equal(f.calls.length, 1)
    const payload = JSON.parse(f.calls[0].messages[0].content[0].text)
    assert.deepEqual(payload.sources.map(source => source.seq), [firstSource.seq])
    assert.equal(f.calls[0].sessionId, memoryWorkerSessionId(first.id, 'observer'))
    assert.notEqual(f.calls[0].sessionId, first.id, 'worker affinity never reuses the conversation session key')
    assert.equal((await runtime.status(first)).confirmedThroughSeq, firstSource.seq)
    assert.equal((await runtime.readLedger(second)).observations.size, 0)
    runtime.request(second)
    await bounded(runtime.whenIdle(), 'explicit foreign session request')
    assert.equal(f.calls.length, 1, 'public request is also scope checked')
    assert.equal((await f.storedEvents(second)).some(event => event.type.startsWith('plugin:dsh-blackhole/om/')), false)
    assert.equal((await second.readEvents())[secondSource.seq].data.content[0].text, 'Second agent owns a separate parser fact.')
  } finally {
    await runtime?.dispose()
    await firstScope?.dispose()
    await secondScope?.dispose()
    await ownerFiber?.dispose()
    removeAgents?.()
    await f.dispose()
  }
}

const observer = memoryWorkerSessionId('session-one', 'observer')
assert.match(observer, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
assert.equal(observer, memoryWorkerSessionId('session-one', 'observer'))
assert.notEqual(observer, memoryWorkerSessionId('session-one', 'reflector'))
assert.notEqual(observer, memoryWorkerSessionId('session-two', 'observer'))
assert.throws(() => memoryWorkerSessionId('', 'observer'), /identity/)
console.log('om-scope: PASS (real agent carriers, scoped cold hydration, creation window, foreign sessions and independent worker affinity)')
