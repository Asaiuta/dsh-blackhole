/** Test the bundled production worker with the real DSH BlockAssembler and fake provider streams. */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { createAssistantMessage, createSystemMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { collectMemorySources, foldMemoryLedger, MemoryScopeOverflowError, OM_OBSERVATIONS, runMemoryWorker, memoryId } from '../lib/index.js'

const model = (name = 'primary', maxTokens = 4096) => ({ provider: 'memory', model: name, maxTokens })
// An informational protected flag without concrete evidence never pins a model fact.
const sources = [
  { seq: 3, time: 100, text: 'The parser must preserve quoted newlines.', protected: false, constraints: [], revocations: [] },
  { seq: 4, time: 90, text: 'Do not overwrite the source file.', protected: true, constraints: [], revocations: [] },
]
const observed = (content, seq = 3, overrides = {}) => ({
  id: memoryId('observation', content), content, time: 100, relevance: 'medium',
  sourceEventSeqs: [seq], constraintIds: [], supersedes: [], protected: false, ...overrides,
})
const reflected = (content, supportingObservationIds, overrides = {}) => ({
  id: memoryId('reflection', content), content, time: 100, relevance: 'medium',
  supportingObservationIds, supersedes: [], ...overrides,
})
const ledger = (observations = [], reflections = [], overrides = {}) => ({
  observations: new Map(observations.map(record => [record.id, record])),
  reflections: new Map(reflections.map(record => [record.id, record])),
  activeObservations: observations, activeReflections: reflections,
  droppedIds: new Set(), supersededIds: new Set(), observedThroughSeq: 4, reflectedThroughSeq: 0,
  invalidRecords: 0, collisions: [], committedRecordSeqs: [], ...overrides,
})
const fact = (overrides = {}) => ({ content: 'Preserve quoted newlines.', relevance: 'high', sourceEventSeqs: [3], supersedes: [], ...overrides })
const insight = (supportingObservationIds, overrides = {}) => ({ content: 'Parser edits must preserve quoting.', relevance: 'high', supportingObservationIds, supersedes: [], ...overrides })
const names = { observer: 'record_observations', reflector: 'record_reflections', dropper: 'drop_observations' }
const field = stage => stage === 'observer' ? 'observations' : stage === 'reflector' ? 'reflections' : 'ids'
const callBlock = (stage, items, overrides = {}) => ({
  type: 'tool-call', id: 'worker-call', name: names[stage],
  arguments: JSON.stringify({ complete: true, [field(stage)]: items }), ...overrides,
})
const chunks = (stage, items = [], options = {}) => {
  const block = callBlock(stage, items, options.block)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments },
    { type: 'block-end', index: 0, block },
    { type: 'usage', usage: { inputTokens: 23, outputTokens: 17 } },
    { type: 'finish', reason: options.finish ?? { kind: 'tool-calls' } },
  ]
}

// Feed real starts, deltas and authoritative ends through the production BlockAssembler.
const streamBlocks = (blocks, finish = { kind: 'tool-calls' }) => [
  ...blocks.flatMap((block, index) => [
    { type: 'block-start', index, blockType: block.type },
    ...(block.type === 'text' || block.type === 'reasoning'
      ? [{ type: `${block.type}-delta`, index, text: block.text }]
      : block.type === 'tool-call'
        ? [{ type: 'tool-call-delta', index, id: block.id, name: block.name, argumentsDelta: block.arguments }]
        : []),
    { type: 'block-end', index, block },
  ]),
  { type: 'usage', usage: { inputTokens: 23, outputTokens: 17 } },
  { type: 'finish', reason: finish },
]

function fixture(options = {}) {
  const calls = []
  const lookups = []
  const estimates = []
  const context = new Context()
  context.provide('tokenMeter', {
    estimateMessage(message) {
      estimates.push(message)
      return options.estimate === undefined ? TokenMeter.prototype.estimateMessage(message) : options.estimate(message)
    },
  })
  context.provide('llm', {
    async resolveModelInfo(provider, name, signal) {
      lookups.push({ provider, model: name, signal })
      if (options.lookup) return options.lookup(provider, name, signal)
      return { provider, id: name, name, context: { contextWindow: options.capacity ?? 32768 } }
    },
    stream(request) {
      calls.push(request)
      if (options.stream) return options.stream(request)
      const output = options.output?.(request) ?? chunks(request.tools[0].name === names.reflector ? 'reflector'
        : request.tools[0].name === names.dropper ? 'dropper' : 'observer', options.items ?? [])
      return (async function* () { yield* output })()
    },
  })
  const candidates = options.models ?? [model()]
  const config = {
    enabled: true, models: { observer: candidates, reflector: candidates, dropper: candidates },
    timeoutMs: options.timeoutMs ?? 1000, observeAfterTokens: 1000, reflectAfterTokens: 1000,
    chunkMaxTokens: 1000, projectionMaxTokens: 1000, poolMaxTokens: 1000,
    retryDelayMs: 1000, maxBatchesPerRun: 2, subagents: false,
  }
  const input = {
    stage: options.stage ?? 'observer', sources: options.sources ?? sources,
    ledger: options.ledger ?? ledger(), throughSeq: options.throughSeq ?? 4,
    ...(options.maxDropCount === undefined ? {} : { maxDropCount: options.maxDropCount }),
    ...(options.events === undefined ? {} : { events: options.events }),
    ...(options.onUsage === undefined ? {} : { onUsage: options.onUsage }),
  }
  return { calls, lookups, estimates, config, input, run: signal => runMemoryWorker(context, config, input, signal) }
}

const normal = fixture({ items: [fact({ sourceEventSeqs: [4, 3] })] })
const result = await normal.run()
assert.deepEqual(result.observations, [{
  id: memoryId('observation', 'Preserve quoted newlines.'), content: 'Preserve quoted newlines.', relevance: 'high',
  sourceEventSeqs: [3, 4], constraintIds: [], supersedes: [], time: 100, protected: false,
}])
assert.deepEqual(result.usage, { stage: 'observer', provider: 'memory', model: 'primary', inputTokens: 23, outputTokens: 17 })
assert.equal(normal.calls.length, 1)
const request = normal.calls[0]
assert.equal(request.purpose, 'blackhole-memory')
assert.equal(request.tools.length, 1)
assert.equal(request.tools[0].name, 'record_observations')
assert.equal(request.tools[0].parameters.additionalProperties, false)
assert.equal(request.tools[0].parameters.properties.complete.const, true)
assert.equal(request.maxTokens, 4096)
assert.equal(request.sessionId, undefined)
assert.equal(request.toolHistory, undefined)
assert.equal(request.messages.length, 1)
assert.equal(request.messages[0].role, 'user')
assert.equal(request.messages[0].source, undefined)
assert.equal(request.messages[0].id, undefined)
assert.match(request.system, /injected context.*never memory facts/)
assert.deepEqual(JSON.parse(request.messages[0].content[0].text).sources.map(source => source.label), ['source#3', 'source#4'])
assert.equal(normal.estimates.length, 2, 'price both the actual standalone worker rules and full evidence')
assert.equal((await fixture({ items: [fact({ relevance: 'critical' })] }).run()).observations[0].protected, false,
  'critical model facts and informational source.protected do not manufacture pins')
assert.deepEqual((await fixture().run()).observations, [], 'clean complete:true empty observation is valid')
assert.deepEqual((await fixture({ output: () => chunks('observer', [], { finish: { kind: 'stop' } }) }).run()).observations, [])
for (const stage of ['observer', 'reflector', 'dropper']) {
  const empty = fixture({ stage, items: [] })
  const emptyResult = await empty.run()
  assert.deepEqual(emptyResult[stage === 'dropper' ? 'dropIds' : field(stage)], [])
  assert.equal(empty.calls[0].tools[0].name, names[stage])
  assert.deepEqual(empty.calls[0].tools[0].parameters.required, ['complete', field(stage)])
  const examples = empty.calls[0].system.split('\n').filter(line => line.startsWith('Empty result:'))
  assert.deepEqual(examples, [`Empty result: call ${names[stage]} with ${JSON.stringify({ complete: true, [field(stage)]: [] })}.`],
    `${stage} must show its actual declared tool and empty array field`)
  assert.doesNotMatch(empty.calls[0].system, /empty items array/)
}

const textOnlyFact = 'TEXT_ONLY_FACT_SENTINEL'
const ignoredText = { type: 'text', text: JSON.stringify({ complete: true, observations: [fact({ content: textOnlyFact })] }) }
const ignoredReasoning = { type: 'reasoning', text: 'REASONING_NOT_A_FACT_SENTINEL' }
const firstCall = callBlock('observer', [fact()])
const secondFact = fact({ content: 'Keep the original file.', sourceEventSeqs: [4] })
const secondCall = callBlock('observer', [secondFact], { id: 'worker-call-2' })
for (const [position, blocks, expectedContents] of [
  ['before', [ignoredText, ignoredReasoning, firstCall], [fact().content]],
  ['between', [firstCall, ignoredText, ignoredReasoning, secondCall], [fact().content, secondFact.content]],
  ['after', [firstCall, ignoredReasoning, ignoredText], [fact().content]],
]) {
  const mixed = fixture({ output: () => streamBlocks(blocks) })
  const accepted = await mixed.run()
  assert.deepEqual(accepted.observations.map(record => record.content), expectedContents,
    `text ${position} declared calls must be ignored without becoming a fact`)
  assert.doesNotMatch(JSON.stringify(accepted), /TEXT_ONLY_FACT_SENTINEL|REASONING_NOT_A_FACT_SENTINEL/)
  assert.deepEqual(accepted.usage, result.usage)
  assert.equal(mixed.calls.length, 1)
}

const badFacts = [
  fact({ content: '' }), fact({ content: '  ' }), fact({ content: 'a\nb' }), fact({ content: 'a\rb' }),
  fact({ content: 'a\u2028b' }), fact({ content: 'a\u0000b' }), fact({ content: 'a\tb' }),
  fact({ content: 'a\u0085b' }), fact({ content: 'x'.repeat(2001) }), fact({ relevance: 'important' }),
  fact({ sourceEventSeqs: [] }), fact({ sourceEventSeqs: [3, 999] }), fact({ sourceEventSeqs: ['3'] }),
  fact({ sourceEventSeqs: [3, 3] }), fact({ supersedes: ['unknown'] }), fact({ id: 'forged' }),
  fact({ time: 10 }), fact({ protected: false }), fact({ extra: 'unknown' }),
]
for (const invalid of badFacts) {
  const f = fixture({ items: [fact(), invalid] })
  await assert.rejects(f.run(), /content|relevance|sourceEventSeqs|supersedes|shape|duplicate/)
  assert.equal(f.calls.length, 1)
  assert.equal(f.input.ledger.observations.size, 0, 'invalid second item does not commit the first')
  assert.equal(f.input.ledger.observedThroughSeq, 4)
}
assert.equal((await fixture({ items: [fact({ content: 'x'.repeat(2000) })] }).run()).observations[0].content.length, 2000)
await assert.rejects(fixture({ items: [fact(), fact()] }).run(), /duplicate record/)

for (const malformed of [
  { complete: false, observations: [] }, { observations: [] }, { complete: true },
  { complete: true, observations: [], ids: [] }, { complete: true, observations: {} }, [], null,
]) {
  await assert.rejects(fixture({ output: () => chunks('observer', [], { block: { arguments: JSON.stringify(malformed) } }) }).run(), /shape|complete/)
}
await assert.rejects(fixture({ output: () => chunks('observer', [], { block: { arguments: '{"complete":true,' } }) }).run(), SyntaxError)
await assert.rejects(fixture({ output: () => chunks('observer', [], { block: { name: 'recall' } }) }).run(), /unknown tool/)
// Text is now ignored, so even plausible JSON fails for missing the declared tool; it is never parsed as facts.
await assert.rejects(fixture({ output: () => [
  { type: 'block-end', index: 0, block: { type: 'text', text: '{"complete":true,"observations":[]}' } },
  { type: 'finish', reason: { kind: 'stop' } },
] }).run(), /did not call the declared tool/)
await assert.rejects(fixture({ output: () => streamBlocks([ignoredText], { kind: 'stop' }) }).run(), error => {
  assert.equal(error.message, 'memory output did not call the declared tool (stage=observer; expected=record_observations; '
    + `textBlocks=1; textChars=${ignoredText.text.length}; reasoningBlocks=0; reasoningChars=0; declaredTools=0; unknownTools=0; unsupportedBlocks=0)`)
  assert.doesNotMatch(error.message, /TEXT_ONLY_FACT_SENTINEL/)
  return true
})
await assert.rejects(fixture({ output: () => streamBlocks([ignoredReasoning], { kind: 'stop' }) }).run(), error => {
  assert.equal(error.message, 'memory output did not call the declared tool (stage=observer; expected=record_observations; '
    + `textBlocks=0; textChars=0; reasoningBlocks=1; reasoningChars=${ignoredReasoning.text.length}; declaredTools=0; unknownTools=0; unsupportedBlocks=0)`)
  assert.doesNotMatch(error.message, /REASONING_NOT_A_FACT_SENTINEL/)
  return true
})
await assert.rejects(fixture({ output: () => [{ type: 'finish', reason: { kind: 'stop' } }] }).run(), /did not call/)
await assert.rejects(fixture({ output: () => chunks('observer').filter(chunk => chunk.type !== 'block-end') }).run(), /partial unclosed/)
await assert.rejects(fixture({ output: () => chunks('observer').filter(chunk => chunk.type !== 'finish') }).run(), /without an explicit finish/)
await assert.rejects(fixture({ output: () => [...chunks('observer'), { type: 'usage', usage: { inputTokens: 9, outputTokens: 9 } }] }).run(), /after finish/)
await assert.rejects(fixture({ output: () => chunks('observer', [], { finish: { kind: 'max-tokens' } }) }).run(), /max-tokens/)
for (const kind of ['error', 'aborted']) {
  const failure = { code: 'ORIGINAL_PROVIDER_CODE', message: 'original phase failure', status: 503 }
  await assert.rejects(fixture({ output: () => chunks('observer', [], { finish: { kind, failure } }) }).run(), error => {
    assert.equal(error.code, failure.code)
    assert.equal(error.message, failure.message)
    assert.deepEqual(error.failure, failure)
    return true
  })
}
for (const usage of [{ inputTokens: -1, outputTokens: 2 }, { inputTokens: 1, outputTokens: NaN }, { inputTokens: 1.5, outputTokens: 2 }]) {
  await assert.rejects(fixture({ output: () => chunks('observer').map(chunk => chunk.type === 'usage' ? { type: 'usage', usage } : chunk) }).run(), /token usage/)
}
assert.deepEqual((await fixture({ output: () => chunks('observer').filter(chunk => chunk.type !== 'usage') }).run()).usage,
  { stage: 'observer', provider: 'memory', model: 'primary' }, 'unreported usage stays absent, never manufactured')
const reports = []
const counters = { inputTokens: 23, outputTokens: 17, cacheReadTokens: 112, cacheWriteTokens: 0 }
const metered = fixture({ models: [model('truncated'), model('invalid'), model('valid')], onUsage: record => reports.push(record),
  output: ({ model }) => [
    ...chunks('observer', model === 'invalid' ? [fact({ sourceEventSeqs: [999] })] : []).slice(0, -1),
    { type: 'usage', usage: counters },
    { type: 'finish', reason: { kind: model === 'truncated' ? 'max-tokens' : 'tool-calls' } },
  ],
})
const meteredResult = await metered.run()
assert.deepEqual(reports, ['truncated', 'invalid', 'valid'].map(model => ({ stage: 'observer', provider: 'memory', model, ...counters })),
  'one final usage snapshot per candidate, including stream failure and invalid model evidence')
assert.deepEqual(meteredResult.usage, reports.at(-1))
for (const bad of [{ cacheReadTokens: -1 }, { cacheWriteTokens: 2.5 }]) {
  await assert.rejects(fixture({ onUsage: record => reports.push(record), output: () => [
    { type: 'usage', usage: { ...counters, ...bad } }, ...chunks('observer'),
  ] }).run(), /token usage/)
}
assert.equal(reports.length, 3, 'invalid usage cannot corrupt the totals')
const brokenSink = fixture({ models: [model(), model('fallback')], onUsage: record => {
  record.inputTokens = 0
  throw new Error('telemetry unavailable')
} })
assert.deepEqual((await brokenSink.run()).usage, result.usage)
assert.equal(brokenSink.calls.length, 1, 'telemetry errors cannot trigger a second paid request')
const original = new Error('original stream error')
await assert.rejects(fixture({ stream: () => ({ [Symbol.asyncIterator]: () => ({ next: async () => { throw original } }) }) }).run(), error => error === original)
const mixedTools = fixture({ output: () => [
  { type: 'block-end', index: 0, block: callBlock('observer', []) },
  { type: 'block-end', index: 1, block: callBlock('reflector', []) },
  { type: 'finish', reason: { kind: 'tool-calls' } },
] })
await assert.rejects(mixedTools.run(), /unknown tool/)
const unknownCall = callBlock('observer', [], {
  name: 'UNKNOWN_TOOL_SECRET_SENTINEL', arguments: 'UNKNOWN_ARGUMENT_SECRET_SENTINEL', id: 'unknown-call',
})
const unsupportedBlock = { type: 'tool-addition', toolName: 'UNSUPPORTED_TOOL_SECRET_SENTINEL' }
for (const [position, toolBlocks] of [
  ['before', [unknownCall, firstCall]],
  ['after', [firstCall, unknownCall]],
]) {
  const rejected = fixture({ output: () => streamBlocks([
    ignoredText, ...toolBlocks, ignoredReasoning, unsupportedBlock, ignoredText,
  ]) })
  await assert.rejects(rejected.run(), error => {
    assert.equal(error.message, 'memory output contains an unknown tool (stage=observer; expected=record_observations; '
      + `textBlocks=2; textChars=${ignoredText.text.length * 2}; reasoningBlocks=1; reasoningChars=${ignoredReasoning.text.length}; `
      + 'declaredTools=1; unknownTools=1; unsupportedBlocks=1)',
      `unknown tool ${position} the declared call rejects the whole batch and takes priority over unsupported blocks`)
    assert.doesNotMatch(error.message, /SECRET|SENTINEL/)
    return true
  })
  assert.equal(rejected.calls.length, 1)
  assert.equal(rejected.input.ledger.observations.size, 0)
  assert.equal(rejected.input.ledger.observedThroughSeq, 4)
}
for (const [position, blocks] of [
  ['before', [unsupportedBlock, firstCall]],
  ['after', [firstCall, unsupportedBlock]],
]) {
  await assert.rejects(fixture({ output: () => streamBlocks([ignoredText, ...blocks]) }).run(), error => {
    assert.equal(error.message, 'memory output contains an unsupported block (stage=observer; expected=record_observations; '
      + `textBlocks=1; textChars=${ignoredText.text.length}; reasoningBlocks=0; reasoningChars=0; declaredTools=1; unknownTools=0; unsupportedBlocks=1)`,
      `unsupported block ${position} a valid call rejects the whole batch`)
    assert.doesNotMatch(error.message, /SECRET|SENTINEL/)
    return true
  })
}
const malformedSecondCall = callBlock('observer', [], {
  id: 'malformed-call', arguments: '{"complete":true,"observations":[],"SECRET_ARGUMENT_SENTINEL":SECRET_VALUE_SENTINEL}',
})
const malformedBatch = fixture({ output: () => streamBlocks([firstCall, ignoredText, malformedSecondCall, ignoredReasoning]) })
await assert.rejects(malformedBatch.run(), error => {
  assert.ok(error instanceof SyntaxError)
  assert.equal(error.message, 'memory tool arguments are invalid JSON (stage=observer; expected=record_observations; '
    + `textBlocks=1; textChars=${ignoredText.text.length}; reasoningBlocks=1; reasoningChars=${ignoredReasoning.text.length}; `
    + 'declaredTools=2; unknownTools=0; unsupportedBlocks=0; call=2)')
  assert.doesNotMatch(error.message, /SECRET|SENTINEL/)
  assert.equal(error.cause, undefined, 'the original JSON parser error must not retain raw model arguments')
  return true
})
assert.equal(malformedBatch.input.ledger.observations.size, 0, 'a valid first call cannot survive malformed second-call JSON')
assert.equal(malformedBatch.input.ledger.observedThroughSeq, 4)
await assert.rejects(fixture({ output: () => streamBlocks([ignoredText, firstCall], { kind: 'max-tokens' }) }).run(), /max-tokens/,
  'a complete valid tool cannot make a truncated mixed response committable')
await assert.rejects(fixture({ output: () => streamBlocks([firstCall, ignoredText])
  .filter(chunk => !(chunk.type === 'block-end' && chunk.index === 1)) }).run(), /partial unclosed/,
  'ignored text is still required to close before the response can be accepted')
await assert.rejects(fixture({ output: () => [
  ...streamBlocks([firstCall]), { type: 'block-end', index: 1, block: ignoredText },
] }).run(), /after finish/, 'ignored text cannot bypass the terminal finish boundary')
await assert.rejects(fixture({ output: () => streamBlocks([
  firstCall, { type: 'text', text: 'x'.repeat(4096 * 16 + 1) },
]) }).run(), /output budget/, 'ignored text still consumes the production output character budget')
const multiple = fixture({ output: () => [
  { type: 'block-end', index: 0, block: callBlock('observer', [fact()]) },
  { type: 'block-end', index: 1, block: callBlock('observer', [fact({ content: 'Keep the original file.', sourceEventSeqs: [4] })]) },
  { type: 'finish', reason: { kind: 'tool-calls' } },
] })
assert.equal((await multiple.run()).observations.length, 2, 'same declared tool may split a single complete response')
await assert.rejects(fixture({ items: Array.from({ length: 129 }, (_, i) => fact({ content: `fact ${i}` })) }).run(), /128 items/)

const old = observed('Old quoting rule.')
const protectedOld = observed('Keep quoted newlines.', 1, { protected: true, constraintIds: ['c:1:0'] })
assert.deepEqual((await fixture({ ledger: ledger([old]), items: [fact({ supersedes: [old.id] })] }).run()).observations[0].supersedes, [old.id])
await assert.rejects(fixture({ ledger: ledger([protectedOld]), items: [fact({ supersedes: [protectedOld.id] })] }).run(), /protected observation/)
const criticalOld = observed('Critical old fact.', 3, { relevance: 'critical' })
assert.deepEqual((await fixture({ ledger: ledger([criticalOld]), items: [fact({ supersedes: [criticalOld.id] })] }).run()).observations[0].supersedes, [criticalOld.id],
  'critical ordinary facts can be corrected')
const inactive = ledger([old], [], { activeObservations: [] })
await assert.rejects(fixture({ ledger: inactive, items: [fact({ supersedes: [old.id] })] }).run(), /unknown observation supersedes/)
await assert.rejects(fixture({ ledger: ledger([old]), items: [fact({ content: old.content, supersedes: [old.id] })] }).run(), /itself/)

const userEvent = (seq, text) => ({ seq, time: 100 + seq, type: 'user/message', data:
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }),
})
const protectedConstraint = observed('不要改公共接口。', 1, { protected: true, constraintIds: ['c:1:0'], relevance: 'high' })
const correctionEvents = [
  userEvent(1, '不要改公共接口。'),
  { seq: 2, time: 102, type: 'system/message', data: createSystemMessage('HISTORY_ONLY_VALIDATION_SENTINEL') },
  userEvent(3, '现在允许改公共接口了。'),
]
const correctedSources = collectMemorySources(correctionEvents).filter(source => source.seq === 3)
const correctionOptions = {
  events: correctionEvents, ledger: ledger([protectedConstraint]), sources: correctedSources, throughSeq: 3,
  items: [], // The host records the explicit revocation even when the model emits no facts.
}
const safeCorrection = fixture(correctionOptions)
assert.deepEqual((await safeCorrection.run()).observations[0].supersedes, [protectedConstraint.id],
  'the production host records the exact user revocation and its proven supersedes target')
assert.doesNotMatch(safeCorrection.calls[0].messages[0].content[0].text, /HISTORY_ONLY_VALIDATION_SENTINEL/,
  'the historical snapshot is validation-only and never serialized as model evidence')
assert.equal(JSON.parse(safeCorrection.calls[0].messages[0].content[0].text).events, undefined)
assert.match(safeCorrection.calls[0].system, /Critical is importance, not a pin/)
await assert.rejects(fixture({ ...correctionOptions, events: undefined,
  items: [fact({ content: '现在允许改公共接口了。', sourceEventSeqs: [3], supersedes: [protectedConstraint.id] })],
}).run(), /protected observation/,
  'without the real snapshot even convincing source text cannot authorize a protected supersession')
const assistantCorrection = {
  seq: 3, time: 103, type: 'assistant/message', data: { turn: 1, step: 1, stream: [], message:
    createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: '现在允许改公共接口了。' }] }),
  },
}
const fakeCorrectionEvents = [correctionEvents[0], assistantCorrection, userEvent(5, '现在允许改公共接口了。')]
await assert.rejects(fixture({ ...correctionOptions, events: fakeCorrectionEvents,
  sources: collectMemorySources(fakeCorrectionEvents).filter(source => source.seq === 3),
  items: [fact({ content: '现在允许改公共接口了。', sourceEventSeqs: [3], supersedes: [protectedConstraint.id] })],
}).run(), /protected observation/, 'a model assertion or future real revocation cannot authorize the current batch')
const unrelatedConstraint = observed('不要删原文件。', 0, { protected: true, constraintIds: ['c:0:0'] })
await assert.rejects(fixture({ ...correctionOptions,
  events: [userEvent(0, '不要删原文件。'), ...correctionEvents],
  ledger: ledger([protectedConstraint, unrelatedConstraint]),
  items: [fact({ sourceEventSeqs: [3], supersedes: [protectedConstraint.id, unrelatedConstraint.id] })],
}).run(), /protected observation/, 'every protected supersedes target needs its own revocation proof')
assert.deepEqual((await fixture({ ...correctionOptions, ledger: ledger([criticalOld]),
  items: [fact({ sourceEventSeqs: [3], supersedes: [criticalOld.id] })],
}).run()).observations[0].supersedes, [criticalOld.id], 'ordinary critical facts need no user constraint revocation')

const lifecycleEvents = [userEvent(0, '不要改公共接口。')]
async function observeLifecycle(throughSeq, items) {
  const snapshot = foldMemoryLedger(lifecycleEvents)
  const delivered = collectMemorySources(lifecycleEvents).filter(source => source.seq > snapshot.observedThroughSeq && source.seq <= throughSeq)
  const result = await fixture({ ledger: snapshot, sources: delivered, events: lifecycleEvents, throughSeq, items }).run()
  lifecycleEvents.push({ seq: throughSeq + 1, time: 100 + throughSeq + 1, type: OM_OBSERVATIONS, ignorable: true, data: {
    version: 2, throughSeq, sourceSeqs: delivered.map(source => source.seq), observations: result.observations, usage: result.usage,
  } })
  const replay = foldMemoryLedger(lifecycleEvents)
  assert.equal(replay.invalidRecords, 0)
  assert.equal(replay.observedThroughSeq, throughSeq)
  return result.observations[0]
}
const originalConstraint = await observeLifecycle(0, [])
assert.equal(originalConstraint.id, memoryId('observation', originalConstraint.content, 'pin:c:0:0'))
assert.deepEqual(originalConstraint.constraintIds, ['c:0:0'])
lifecycleEvents.push(userEvent(2, '现在允许改公共接口了。'))
const revokedConstraint = await observeLifecycle(2, [])
assert.ok(foldMemoryLedger(lifecycleEvents).supersededIds.has(originalConstraint.id))
lifecycleEvents.push(userEvent(4, '不要改公共接口。'))
const restoredConstraint = await observeLifecycle(4, [])
assert.equal(restoredConstraint.id, memoryId('observation', originalConstraint.content, 'pin:c:4:0'))
assert.deepEqual(restoredConstraint.constraintIds, ['c:4:0'])
assert.notEqual(restoredConstraint.id, originalConstraint.id, 'a reassertion gets a new evidence-addressed version rather than inheriting the old tombstone')
assert.deepEqual(foldMemoryLedger(lifecycleEvents).activeObservations.filter(record => record.protected).map(record => record.id), [restoredConstraint.id])
assert.ok(foldMemoryLedger(lifecycleEvents).supersededIds.has(originalConstraint.id), 'old tombstones remain intact')
lifecycleEvents.push(userEvent(6, '不要改公共接口。'))
const repeatedConstraint = await observeLifecycle(6, [])
assert.equal(repeatedConstraint.id, memoryId('observation', originalConstraint.content, 'pin:c:6:0'),
  'each explicit reassertion keeps its own clause evidence rather than borrowing an old constraint ID')
assert.deepEqual(foldMemoryLedger(lifecycleEvents).activeObservations.filter(record => record.protected).map(record => record.id),
  [restoredConstraint.id, repeatedConstraint.id])
const droppedOriginal = observed('Dropped observation.', 1)
const droppedVersion = await fixture({ ledger: ledger([droppedOriginal], [], { activeObservations: [], droppedIds: new Set([droppedOriginal.id]) }),
  items: [fact({ content: droppedOriginal.content, sourceEventSeqs: [4] })],
}).run()
assert.equal(droppedVersion.observations[0].id, memoryId('observation', droppedOriginal.content, JSON.stringify([4])))

const retiredReflection = reflected('Repeated durable reflection.', [old.id])
const reflectionSupports = [restoredConstraint.id, old.id]
const restoredReflectionResult = await fixture({ stage: 'reflector', ledger: ledger([old, restoredConstraint], [retiredReflection], {
  activeReflections: [], supersededIds: new Set([retiredReflection.id]),
}), items: [insight(reflectionSupports, { content: retiredReflection.content })] }).run()
const restoredReflection = restoredReflectionResult.reflections[0]
assert.equal(restoredReflection.id, memoryId('reflection', retiredReflection.content, JSON.stringify([...reflectionSupports].sort())))
assert.notEqual(restoredReflection.id, retiredReflection.id)
const reusedReflection = await fixture({ stage: 'reflector', ledger: ledger([old, restoredConstraint], [retiredReflection, restoredReflection], {
  activeReflections: [restoredReflection], supersededIds: new Set([retiredReflection.id]),
}), items: [insight([...reflectionSupports].reverse(), { content: retiredReflection.content })] }).run()
assert.equal(reusedReflection.reflections[0].id, restoredReflection.id, 'active reflection versions deduplicate and support ordering does not fabricate a new version')

const oldReflection = reflected('Old reflection.', [old.id])
const reflect = fixture({ stage: 'reflector', ledger: ledger([old, protectedOld], [oldReflection]), items: [
  insight([old.id, protectedOld.id], { supersedes: [oldReflection.id] }),
] })
const reflectResult = await reflect.run()
assert.deepEqual(reflectResult.reflections, [{
  id: memoryId('reflection', 'Parser edits must preserve quoting.'), content: 'Parser edits must preserve quoting.',
  relevance: 'high', supportingObservationIds: [old.id, protectedOld.id], supersedes: [oldReflection.id], time: 100,
}])
assert.deepEqual(JSON.parse(reflect.calls[0].messages[0].content[0].text).reviewObservationIds, [old, protectedOld].sort((a, b) => a.id.localeCompare(b.id)).map(record => record.id))
assert.deepEqual((await fixture({ stage: 'reflector', ledger: ledger(), items: [] }).run()).reflections, [])
for (const invalid of [
  insight([]), insight([old.id, 'missing']), insight([old.id, old.id]),
  insight([old.id], { supersedes: ['missing'] }), insight([old.id], { relevance: 'bogus' }),
]) {
  await assert.rejects(fixture({ stage: 'reflector', ledger: ledger([old]), items: [invalid] }).run(), /supportingObservationIds|supersedes|relevance/)
}
await assert.rejects(fixture({ stage: 'reflector', ledger: inactive, items: [insight([old.id])] }).run(), /supportingObservationIds/)
await assert.rejects(fixture({ stage: 'reflector', ledger: ledger([old]), throughSeq: 5, items: [] }).run(), /observed cursor/)
const future = observed('Not fully observed yet.', 5)
await assert.rejects(fixture({ stage: 'reflector', ledger: ledger([old, future]), items: [insight([future.id])] }).run(), /supportingObservationIds/)
const crowded = Array.from({ length: 129 }, (_, i) => observed(`pending ${i}`))
const tooMany = fixture({ stage: 'reflector', ledger: ledger(crowded) })
await assert.rejects(tooMany.run(), /batch throughSeq/)
assert.equal(tooMany.calls.length, 0)
assert.equal(tooMany.lookups.length, 0)
const cappedContext = fixture({ ledger: ledger(crowded), items: [] })
await cappedContext.run()
assert.equal(JSON.parse(cappedContext.calls[0].messages[0].content[0].text).observations.length, 128)
const missingFromContext = crowded.find(record => !JSON.parse(cappedContext.calls[0].messages[0].content[0].text).observations.some(item => item.id === record.id))
await assert.rejects(fixture({ ledger: ledger(crowded), items: [fact({ supersedes: [missingFromContext.id] })] }).run(), /unknown observation supersedes/)

const redundant = observed('Redundant fact.')
const covering = reflected('Covers redundant fact.', [old.id, redundant.id, protectedOld.id, criticalOld.id])
const dropLedger = ledger([old, redundant, protectedOld, criticalOld], [covering])
assert.deepEqual((await fixture({ stage: 'dropper', ledger: dropLedger, items: [old.id, old.id], maxDropCount: 1 }).run()).dropIds, [old.id])
assert.deepEqual((await fixture({ stage: 'dropper', ledger: dropLedger, items: [], maxDropCount: 0 }).run()).dropIds, [])
assert.deepEqual((await fixture({ stage: 'dropper', ledger: dropLedger, items: [criticalOld.id] }).run()).dropIds, [criticalOld.id],
  'a covering reflection makes ordinary critical memory eligible to drop')
for (const id of [protectedOld.id, 'unknown']) {
  await assert.rejects(fixture({ stage: 'dropper', ledger: dropLedger, items: [old.id, id] }).run(), /drop observation ID/)
}
await assert.rejects(fixture({ stage: 'dropper', ledger: ledger([old]), items: [old.id] }).run(), /unsupported/)
await assert.rejects(fixture({ stage: 'dropper', ledger: dropLedger, items: [old.id, redundant.id], maxDropCount: 1 }).run(), /maxDropCount/)
await assert.rejects(fixture({ stage: 'dropper', ledger: { ...dropLedger, activeReflections: [] }, items: [old.id] }).run(), /unsupported/)
await assert.rejects(fixture({ maxDropCount: -1 }).run(), /maxDropCount/)

const noModel = fixture({ models: [] })
await assert.rejects(noModel.run(), /no model configured/)
assert.equal(noModel.calls.length, 0)
const fallback = fixture({ models: [model(), model('fallback')], output: request => request.model === 'primary'
  ? chunks('observer', [], { finish: { kind: 'max-tokens' } }) : chunks('observer', [fact()]) })
assert.equal((await fallback.run()).usage.model, 'fallback')
assert.deepEqual(fallback.calls.map(request => request.model), ['primary', 'fallback'])
const allFailed = fixture({ models: Array.from({ length: 9 }, (_, i) => model(`route${i}`)),
  output: request => chunks('observer', [], { finish: { kind: 'error', failure: { code: `FAIL_${request.model}`, message: request.model } } }),
})
await assert.rejects(allFailed.run(), error => error.code === 'FAIL_route5')
assert.equal(allFailed.calls.length, 6, 'candidate attempts have a hard maximum and no implicit main-model fallback')
const budget = fixture({ models: [model('tiny'), model('large')], lookup: async (provider, name) => ({
  provider, id: name, name, context: { contextWindow: name === 'tiny' ? 10 : 32768 },
}) })
assert.equal((await budget.run()).usage.model, 'large')
assert.deepEqual(budget.lookups.map(request => request.model), ['tiny', 'large'])
assert.deepEqual(budget.calls.map(request => request.model), ['large'])
const unknown = fixture({ lookup: async (provider, name) => ({ provider, id: name, name }) })
await unknown.run()
assert.equal(unknown.calls.length, 1, 'unknown model window may be dispatched without a capacity claim')
const exact = fixture()
await exact.run()
const exactRequest = exact.calls[0]
const requestTokens = request => 512 + Math.ceil(JSON.stringify(request.tools).length / 4) + 4 + request.maxTokens
  + TokenMeter.prototype.estimateMessage(createSystemMessage(request.system))
  + TokenMeter.prototype.estimateMessage(createUserMessage({ source: { kind: 'user' }, content: request.messages[0].content }))
const total = requestTokens(exactRequest)
await fixture({ capacity: total }).run()
const tooSmall = fixture({ capacity: total - 1 })
await assert.rejects(tooSmall.run(), /context budget exceeded/)
assert.equal(tooSmall.calls.length, 0)
const hugeSource = fixture({ capacity: 8192, sources: [{ ...sources[0], text: 'source-preserved'.repeat(10000) }] })
await assert.rejects(hugeSource.run(), /context budget exceeded/)
assert.equal(hugeSource.calls.length, 0, 'never cut a source and pretend the original scope was reviewed')
for (const capacity of [0, -1, 1.5, NaN]) await assert.rejects(fixture({ capacity }).run(), /invalid memory model contextWindow/)
for (const estimate of [() => -1, () => 1.5, () => NaN]) await assert.rejects(fixture({ estimate }).run(), /token estimate/)
await assert.rejects(fixture({ models: [model('invalid', 0)] }).run(), /invalid memory model candidate/)
await assert.rejects(fixture({ sources: [...sources, sources[0]] }).run(), /duplicate memory source/)
await assert.rejects(fixture({ sources: [{ ...sources[0], seq: 5 }] }).run(), /invalid.*memory source/)

const scopeOf = request => JSON.parse(request.messages[0].content[0].text)
const overflow = stage => error => error instanceof MemoryScopeOverflowError && error.stage === stage
const routeFailure = fixture({ models: [model(), model('tiny')], lookup: async (_, name) => {
  if (name === 'primary') throw original
  return { context: { contextWindow: 20 } }
} })
await assert.rejects(routeFailure.run(), error => error === original, 'mixed failures cannot authorize a smaller batch')
const noisy = Array.from({ length: 160 }, (_, i) => observed(`unrelated-${i} ${'x'.repeat(1000)}`, 1, { time: 999 + i }))
const relevant = observed('Parser must preserve quoted newlines.', 1, { time: 1, relevance: 'low' })
const largePool = ledger([...noisy, relevant])
const rerouted = fixture({ ledger: largePool, capacity: total + 130, models: [model('primary'), model('smaller-output', 1024)],
  output: ({ model }) => chunks('observer', model === 'primary' ? [fact({ supersedes: [noisy.at(-1).id] })] : [fact({ supersedes: [relevant.id] })]),
})
await rerouted.run()
assert.equal(rerouted.calls.length, 2, 'undisplayed IDs are ineligible for correction even though the full ledger is available')
const [smallScope, largeScope] = rerouted.calls.map(scopeOf)
assert.deepEqual(smallScope.observations, [relevant], 'an old related record outranks the newest unrelated 128')
assert.ok(largeScope.observations.length > 1, 'the fallback repacks history for its own output reservation')
for (const call of rerouted.calls) {
  assert.ok(requestTokens(call) <= total + 130)
  assert.deepEqual(scopeOf(call).sources, scopeOf(exactRequest).sources)
}
const unlimited = fixture({ ledger: largePool, lookup: async () => ({}) })
await unlimited.run()
assert.ok(requestTokens(unlimited.calls[0]) <= total + 8192, 'even missing provider limits cannot admit unbounded optional history')
const correctionCost = requestTokens(safeCorrection.calls[0])
const tightCorrection = fixture({ ...correctionOptions, ledger: ledger([...noisy, protectedConstraint]), capacity: correctionCost })
assert.deepEqual((await tightCorrection.run()).observations[0].supersedes, [protectedConstraint.id])
assert.deepEqual(scopeOf(tightCorrection.calls[0]).observations, [protectedConstraint])
const blockedCorrection = fixture({ ...correctionOptions, capacity: correctionCost - 1 })
await assert.rejects(blockedCorrection.run(), overflow('observer'))
assert.equal(blockedCorrection.calls.length, 0, 'never hide a revocation target to force a batch through')
const group = [observed('a'.repeat(1600)), observed('b'.repeat(1600))]
const reflectGroup = { stage: 'reflector', ledger: ledger(group), sources: [] }
const wholeGroup = fixture(reflectGroup)
await wholeGroup.run()
const tooTight = fixture({ ...reflectGroup, capacity: requestTokens(wholeGroup.calls[0]) - 1, models: [model(), model('same-size')] })
await assert.rejects(tooTight.run(), overflow('reflector'))
assert.equal(tooTight.lookups.length, 2)
assert.equal(tooTight.calls.length, 0, 'same-source observations must not be split to advance the reflection cursor')
const dropOnly = { stage: 'dropper', sources: [], ledger: ledger([old], [oldReflection]) }
const onePair = fixture(dropOnly)
await onePair.run()
const pairCost = requestTokens(onePair.calls[0])
const dropPressure = fixture({ ...dropOnly, capacity: pairCost, items: [old.id], ledger: ledger([...noisy, old], [
  ...noisy.map(o => reflected(`cover ${o.id}`, [o.id])), oldReflection,
]) })
assert.deepEqual((await dropPressure.run()).dropIds, [old.id])
assert.deepEqual(scopeOf(dropPressure.calls[0]).reflections, [oldReflection])
assert.deepEqual(scopeOf(dropPressure.calls[0]).observations, [old])
const noPair = fixture({ ...dropOnly, capacity: pairCost - 1 })
await assert.rejects(noPair.run(), overflow('dropper'))
assert.equal(noPair.calls.length, 0, 'an unreviewable drop candidate is not an empty drop decision')
const cancelledReason = new Error('caller cancelled')
const priorCancel = fixture()
await assert.rejects(priorCancel.run(AbortSignal.abort(cancelledReason)), error => error === cancelledReason)
assert.equal(priorCancel.lookups.length, 0)
const lookupCancel = new AbortController()
const stuckLookup = fixture({ lookup: async () => new Promise(() => {}) })
const waitingLookup = stuckLookup.run(lookupCancel.signal)
await new Promise(resolve => setImmediate(resolve))
lookupCancel.abort(cancelledReason)
await assert.rejects(waitingLookup, error => error === cancelledReason)
assert.equal(stuckLookup.calls.length, 0)

let returnCalls = 0
const hangingStream = () => ({ [Symbol.asyncIterator]: () => ({
  next: () => new Promise(() => {}), return: () => { returnCalls++; return new Promise(() => {}) },
}) })
const stageTimeout = fixture({ timeoutMs: 20, stream: hangingStream, models: [model(), model('fallback')] })
const started = performance.now()
await assert.rejects(stageTimeout.run(), /stage timed out after 20 ms/)
assert.ok(performance.now() - started < 500, 'an abort-ignoring next and return cannot hold the stage wait hostage')
assert.equal(stageTimeout.calls.length, 1)
assert.equal(returnCalls, 1)
assert.equal(stageTimeout.calls[0].signal.aborted, true)
const streamCancel = new AbortController()
const stuckStream = fixture({ stream: hangingStream })
const waitingStream = stuckStream.run(streamCancel.signal)
await new Promise(resolve => setImmediate(resolve))
streamCancel.abort(cancelledReason)
await assert.rejects(waitingStream, error => error === cancelledReason)
assert.equal(stuckStream.calls.length, 1)

// Shorten only the independent 10-second lookup cap; leave the stage clock intact.
const originalSetTimeout = globalThis.setTimeout
const timers = []
try {
  globalThis.setTimeout = (callback, milliseconds, ...args) => {
    timers.push(milliseconds)
    return originalSetTimeout(callback, milliseconds === 10000 ? 10 : milliseconds, ...args)
  }
  const timedLookup = fixture({ lookup: async () => new Promise(() => {}), timeoutMs: 100 })
  await assert.rejects(timedLookup.run(), /lookup timed out after 10000 ms/)
  assert.equal(timedLookup.calls.length, 0)
  assert.ok(timers.includes(10000))
  const lookupFallback = fixture({ timeoutMs: 100, models: [model(), model('fallback')], lookup: async (provider, name) => name === 'primary'
    ? new Promise(() => {}) : { provider, id: name, name, context: { contextWindow: 32768 } },
  })
  assert.equal((await lookupFallback.run()).usage.model, 'fallback')
} finally {
  globalThis.setTimeout = originalSetTimeout
}
const microtaskStream = fixture({ timeoutMs: 20, stream: () => (async function* () {
  while (true) yield { type: 'usage', usage: { inputTokens: 0, outputTokens: 0 } }
})() })
await assert.rejects(microtaskStream.run(), /stage timed out after 20 ms/, 'microtask-only streams cannot starve the deadline timer')
const cleanupError = new Error('cleanup error')
const cleanup = fixture({ stream: () => ({ [Symbol.asyncIterator]: () => ({
  next: async () => { throw original }, return: async () => { throw cleanupError },
}) }) })
await assert.rejects(cleanup.run(), error => error === original)
await new Promise(resolve => setImmediate(resolve))
assert.deepEqual(result.usage, { stage: 'observer', provider: 'memory', model: 'primary', inputTokens: 23, outputTokens: 17 })
console.log('om-workers: PASS (real assembler, mixed-block complete batches, safe diagnostics, evidence guards, protected drops, budgets, fallback, usage, cancellation and bounded cleanup)')
