/** Exercise the production native-summary artifact and its bundled official summarizer. */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import {
  NativeSummaryRouter, SUMMARY_INSTRUCTION_TOKEN_RESERVE, SUMMARY_MODEL_LOOKUP_TIMEOUT_MS,
} from '../lib/native-summary.js'
const estimate = TokenMeter.prototype.estimateMessage
const input = {
  tools: [{ name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } }],
  messages: [createUserMessage({ content: [{ type: 'text', text: 'Keep the parser fix and its constraints.' }] })],
  inputTokens: 32,
}
const override = { provider: 'summary', model: 'small', maxTokens: 777 }
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fixture({ capacity = 8192, answered = { provider: 'main', model: 'answered' }, registration, modelInfo, finish = { kind: 'stop' } } = {}) {
  const calls = []
  const matches = []
  const definitions = []
  const context = new Context()
  const handle = { stateOf: () => answered, readerFor: () => () => answered, dispose: async () => {} }
  context.provide('sessionProjections', {
    register(definition) {
      definitions.push(definition)
      return registration ?? Promise.resolve(handle)
    },
  })
  context.provide('tokenMeter', { estimateMessage: estimate })
  context.provide('llm', {
    async resolveModelInfo(provider, model, signal) {
      signal?.throwIfAborted()
      return modelInfo === undefined ? { provider, id: model, name: model, context: { contextWindow: capacity } } : modelInfo(provider, model, signal)
    },
    async *stream(options) {
      options.signal?.throwIfAborted()
      calls.push(options)
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Checkpoint' } }
      yield { type: 'finish', reason: finish }
    },
  })
  const policies = ['answered', 'header', 'options'].map(model => ({
    provider: 'main', model,
    get summarizationProvider() { matches.push(model); return 'static-summary' },
    summarizationModel: `static-${model}`, maxTokens: 17,
  }))
  const config = Object.freeze({
    thresholdRatio: 0.8, headroomTokens: 65536, retainTail: false, retainRatio: 0.16,
    quoteRatio: 0.16, quoteTokens: 32768, quoteBeforeSummary: false, includeFailedToolCalls: false,
    summarizationProvider: 'static', summarizationModel: 'default', maxTokens: 4096,
    minSummaryTokens: 16, maxSummaryOmissions: 3,
    summaryToolResultLimits: { thresholdChars: 2048, headChars: 1536, tailChars: 448 },
    maxPressureFailures: 3, maxOverflowRetries: 1, modelPolicies: policies, auto: false,
  })
  const agent = {
    options: { provider: 'main', model: 'options' },
    session: {
      id: 'native-summary-test',
      requestHeader: () => ({ config: { provider: 'main', model: 'header' } }),
      toolHistory: () => ({ tools: [], updates: [] }),
      append: () => { throw new Error('router must not write session events') },
    },
  }
  return { context, config, agent, handle, calls, matches, definitions, router: new NativeSummaryRouter(context, config) }
}

for (const [answered, header, expected] of [
  [{ provider: 'main', model: 'answered' }, true, 'answered'],
  [null, true, 'header'],
  [null, false, 'options'],
]) {
  const f = fixture({ answered })
  if (!header) f.agent.session.requestHeader = () => undefined
  const result = await f.router.summarize(input, f.agent, override)
  assert.deepEqual(f.matches, [expected], 'resolve the static policy using the official conversation priority')
  assert.equal(result.provider, 'summary')
  assert.equal(result.model, 'small')
  assert.equal(result.maxTokens, 777)
  assert.equal(result.llmStreamCall, true)
  assert.deepEqual(f.calls[0].messages.slice(0, -1), input.messages)
  assert.deepEqual(f.calls[0].tools, input.tools)
  assert.deepEqual(f.calls[0].toolHistory, f.agent.session.toolHistory())
  assert.equal(f.calls[0].purpose, 'compaction')
  assert.equal(f.definitions[0].key, 'compactionAnsweredRoute')
  assert.equal(f.definitions[0].stateVersion, 1)
  const instruction = f.calls[0].messages.at(-1)
  assert.equal(instruction.role, 'user')
  assert.ok(estimate(instruction) <= SUMMARY_INSTRUCTION_TOKEN_RESERVE, 'reserve covers the real upstream instruction')
  assert.equal(f.config.summarizationProvider, 'static')
}

const f = fixture()
await assert.rejects(f.router.summarize(input, f.agent, override, AbortSignal.abort(new Error('cancelled'))), /cancelled/)
assert.equal(f.calls.length, 0)
for (const bad of [{ ...override, provider: ' ' }, { ...override, model: '' }, { ...override, maxTokens: 0 }, { ...override, maxTokens: 1.5 }]) {
  await assert.rejects(f.router.summarize(input, f.agent, bad), /non-empty|positive safe integer/)
}
const noCapacity = fixture({ modelInfo: async (provider, model) => ({ provider, id: model, name: model }) })
assert.equal((await noCapacity.router.summarize(input, noCapacity.agent, override)).provider, 'summary')
assert.equal(noCapacity.calls.length, 1, 'unknown capacity preserves the official model call')
const tooSmall = fixture({ capacity: 1000 })
await assert.rejects(tooSmall.router.summarize(input, tooSmall.agent, override), /context budget exceeded/)
assert.equal(tooSmall.calls.length, 0)
const textBudget = fixture()
const largeText = { ...input, messages: [createUserMessage({ content: [{ type: 'text', text: 'x'.repeat(40000) }] })] }
await assert.rejects(textBudget.router.summarize(largeText, textBudget.agent, override), /context budget exceeded/)
assert.equal(textBudget.calls.length, 0)
const outputBudget = fixture()
await assert.rejects(outputBudget.router.summarize(input, outputBudget.agent, { ...override, maxTokens: 8192 }), /context budget exceeded/)
assert.equal(outputBudget.calls.length, 0)
const exactCapacity = SUMMARY_INSTRUCTION_TOKEN_RESERVE + estimate(input.messages[0])
  + Math.ceil(JSON.stringify(input.tools).length / 4) + 4 + override.maxTokens
const exact = fixture({ capacity: exactCapacity })
assert.equal((await exact.router.summarize(input, exact.agent, override)).provider, 'summary')
const largeTools = { ...input, tools: [{ ...input.tools[0], description: 'x'.repeat(10000) }] }
const toolBudget = fixture({ capacity: 2048 })
await assert.rejects(toolBudget.router.summarize(largeTools, toolBudget.agent, override), /context budget exceeded/)
assert.equal(toolBudget.calls.length, 0)
const invalidCapacity = fixture({ capacity: 0 })
await assert.rejects(invalidCapacity.router.summarize(input, invalidCapacity.agent, override), /invalid contextWindow/)
assert.equal(invalidCapacity.calls.length, 0)

const pending = deferred()
const waiting = fixture({ registration: pending.promise })
const cancel = new AbortController()
const interrupted = waiting.router.summarize(input, waiting.agent, override, cancel.signal)
cancel.abort(new Error('registration cancelled'))
await assert.rejects(interrupted, /registration cancelled/)
pending.resolve(waiting.handle)
assert.equal(waiting.calls.length, 0)

const querying = fixture({ modelInfo: async () => new Promise(() => {}) })
const lookupCancel = new AbortController()
const cancelledLookup = querying.router.summarize(input, querying.agent, override, lookupCancel.signal)
await new Promise(resolve => setImmediate(resolve))
lookupCancel.abort(new Error('lookup cancelled'))
await assert.rejects(cancelledLookup, /lookup cancelled/)
assert.equal(querying.calls.length, 0)

// Assert the production timeout duration while shortening this isolated test's clock.
const originalTimeout = AbortSignal.timeout
const timeoutCalls = []
const keepAlive = setTimeout(() => {}, 1000)
try {
  AbortSignal.timeout = milliseconds => {
    timeoutCalls.push(milliseconds)
    return originalTimeout(5)
  }
  const timedOut = fixture({ modelInfo: async () => new Promise(() => {}) })
  await assert.rejects(timedOut.router.summarize(input, timedOut.agent, override), /lookup timed out after 10000 ms/)
  assert.deepEqual(timeoutCalls, [SUMMARY_MODEL_LOOKUP_TIMEOUT_MS])
  assert.equal(timedOut.calls.length, 0)
} finally {
  AbortSignal.timeout = originalTimeout
  clearTimeout(keepAlive)
}

const gate = deferred()
const concurrent = fixture({ modelInfo: async (provider, model) => {
  await gate.promise
  return { provider, id: model, name: model, context: { contextWindow: 8192 } }
} })
const mutable = { ...override }
const first = concurrent.router.summarize(input, concurrent.agent, mutable)
mutable.provider = 'other'
mutable.model = 'changed'
mutable.maxTokens = 888
const second = concurrent.router.summarize(input, concurrent.agent, mutable)
gate.resolve()
await Promise.all([first, second])
assert.deepEqual(concurrent.calls.map(call => [call.provider, call.model, call.maxTokens]), [
  ['summary', 'small', 777], ['other', 'changed', 888],
], 'in-flight calls retain their own immutable model/cap snapshot')

const truncated = fixture({ finish: { kind: 'max-tokens' } })
await assert.rejects(truncated.router.summarize(input, truncated.agent, override), /truncated/)
assert.equal(truncated.calls.length, 1, 'upstream errors are not retried or routed to a fallback')
console.log('native-summary: PASS (official routing, explicit override, budgets, cancellation, input parity, concurrent snapshots)')
