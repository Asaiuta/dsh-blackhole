/** Clause-level protection uses real user evidence; critical remains retention priority. */
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  renderMemoryProjection, collectMemorySources, foldMemoryLedger, isProtectedObservation, memoryId, runMemoryWorker,
  OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS,
} from '../lib/index.js'

const user = (seq, text) => ({ seq, time: 100 + seq, type: 'user/message', data:
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) })
const assistant = (seq, text) => ({ seq, time: 100 + seq, type: 'assistant/message', data: {
  turn: 1, step: seq + 1, stream: [], message: createAssistantMessage({
    source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text }],
  }),
} })
const tool = (seq, text) => ({ seq, time: 100 + seq, type: 'tool/result', data: { message: {
  id: `tool-${seq}`, role: 'tool', toolCallId: `call-${seq}`, source: { kind: 'tool', callId: `call-${seq}` },
  content: [{ type: 'text', text }],
} } })
const observation = (content, seq, extra = {}) => ({
  id: memoryId('observation', content), content, time: 100 + seq, relevance: 'high',
  sourceEventSeqs: [seq], constraintIds: [], protected: false, supersedes: [], ...extra,
})
const pin = (content, seq, sentenceIndex = 0) => observation(content, seq, {
  id: memoryId('observation', content, `pin:c:${seq}:${sentenceIndex}`),
  protected: true, constraintIds: [`c:${seq}:${sentenceIndex}`],
})
const observe = (seq, throughSeq, sourceSeqs, observations) => ({ seq, type: OM_OBSERVATIONS, ignorable: true,
  data: { version: 2, throughSeq, sourceSeqs, observations } })
const reflect = (seq, throughSeq, reflections) => ({ seq, type: OM_REFLECTIONS, ignorable: true,
  data: { version: 2, throughSeq, reflections } })
const drop = (seq, observationIds) => ({ seq, type: OM_DROPS, ignorable: true, data: { version: 2, observationIds } })
const reflection = (content, supportingObservationIds, supersedes = []) => ({
  id: memoryId('reflection', content), content, time: 100, relevance: 'high', supportingObservationIds, supersedes,
})
const fact = (content, seq, supersedes = [], relevance = 'high') => ({ content, relevance, sourceEventSeqs: [seq], supersedes })
const config = {
  enabled: true, models: Object.fromEntries(['observer', 'reflector', 'dropper'].map(stage =>
    [stage, [{ provider: 'memory', model: stage, maxTokens: 2048 }]])),
  timeoutMs: 1000, observeAfterTokens: 1, reflectAfterTokens: 1, chunkMaxTokens: 8192,
  projectionMaxTokens: 2048, poolMaxTokens: 8192, retryDelayMs: 0, maxBatchesPerRun: 2, subagents: false,
}
async function worker(events, throughSeq, items = [], stage = 'observer') {
  const ledger = foldMemoryLedger(events)
  const calls = []
  const context = new Context()
  context.provide('tokenMeter', { estimateMessage: message => TokenMeter.prototype.estimateMessage(message) })
  context.provide('llm', {
    async resolveModelInfo(provider, model) { return { provider, id: model, context: { contextWindow: 32768 } } },
    stream(request) {
      calls.push(request)
      const field = stage === 'observer' ? 'observations' : stage === 'reflector' ? 'reflections' : 'ids'
      return (async function* () {
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'complete-memory',
          name: request.tools[0].name, arguments: JSON.stringify({ complete: true, [field]: items }) } }
        yield { type: 'finish', reason: { kind: 'tool-calls' } }
      })()
    },
  })
  const result = await runMemoryWorker(context, config, {
    stage, events, ledger, throughSeq,
    sources: stage === 'observer' ? collectMemorySources(events).filter(source =>
      source.seq > ledger.observedThroughSeq && source.seq <= throughSeq) : [],
  })
  return { result, calls }
}

// A mixed user source pins only the concrete prohibition, never its neighboring fact.
const mixedEvent = user(0, '不要改公共 API。端口3000。')
const [mixedSource] = collectMemorySources([mixedEvent])
assert.equal(mixedSource.protected, true, 'the source flag is informational')
assert.deepEqual(mixedSource.constraints, [{ id: 'c:0:0', kind: 'constraint', sourceSeq: 0, text: '不要改公共 API。' }])
assert.deepEqual(mixedSource.revocations, [])
const empty = await worker([mixedEvent], 0)
assert.deepEqual(empty.result.observations, [pin('不要改公共 API。', 0)],
  'a complete empty model result still contains the independently expected host pin')
assert.deepEqual(JSON.parse(empty.calls[0].messages[0].content[0].text).hostRecordedConstraintIds, ['c:0:0'])
assert.equal(empty.calls[0].tools[0].parameters.properties.observations.maxItems, 127)
const mixed = await worker([mixedEvent], 0, [fact('端口3000。', 0)])
const apiPin = mixed.result.observations.find(record => record.protected)
const oldPort = mixed.result.observations.find(record => record.content === '端口3000。')
assert.deepEqual(apiPin.constraintIds, ['c:0:0'])
assert.deepEqual(oldPort.constraintIds, [])
assert.equal(isProtectedObservation(oldPort), false)
const mixedSeed = [mixedEvent, observe(1, 0, [0], mixed.result.observations)]
const portUpdate = observation('端口4000。', 2, { supersedes: [oldPort.id] })
const updated = foldMemoryLedger([...mixedSeed, tool(2, 'The bound port is now 4000.'), observe(3, 2, [2], [portUpdate])])
assert.equal(updated.invalidRecords, 0)
assert.ok(updated.supersededIds.has(oldPort.id))
assert.ok(!updated.supersededIds.has(apiPin.id))
assert.deepEqual(updated.activeObservations.map(record => record.id).sort(), [apiPin.id, portUpdate.id].sort())
const portOnly = reflection('The active port is 3000.', [oldPort.id])
const portDropped = foldMemoryLedger([...mixedSeed, reflect(2, 0, [portOnly]), drop(3, [oldPort.id])])
assert.equal(portDropped.invalidRecords, 0)
assert.ok(portDropped.droppedIds.has(oldPort.id))
assert.ok(!portDropped.droppedIds.has(apiPin.id))
const guardedDrop = foldMemoryLedger([...mixedSeed, drop(2, [oldPort.id, apiPin.id])])
assert.equal(guardedDrop.invalidRecords, 1)
assert.equal(guardedDrop.droppedIds.size, 0, 'one protected target rejects the whole drop batch')
await assert.rejects(worker([...mixedSeed, assistant(2, 'The model removed the API rule.')], 2,
  [fact('The API rule was removed.', 2, [apiPin.id])]), /protected observation/)

// Host pins share the complete-batch limit with model facts; overflow never silently drops a rule.
const fullRuleText = Array.from({ length: 128 }, (_, index) => `不要修改规则${index}。`).join('\n')
const fullRules = user(0, fullRuleText)
const fullHost = await worker([fullRules], 0)
assert.equal(fullHost.result.observations.length, 128)
assert.ok(fullHost.result.observations.every(record => record.protected))
assert.equal(fullHost.calls[0].tools[0].parameters.properties.observations.maxItems, 0)
assert.equal(foldMemoryLedger([fullRules, observe(1, 0, [0], fullHost.result.observations)]).invalidRecords, 0)
await assert.rejects(worker([fullRules], 0, [fact('An extra model fact.', 0)]), /remaining complete batch budget/)
await assert.rejects(worker([user(0, `${fullRuleText}\n不要修改规则128。`)], 0), /source rules.*128-item complete batch limit/)

// Host records and revokes in source/clause order even inside one complete observer batch.
const sameBatchEvents = [user(0, '不要改公共 API。'), user(1, '现在可以改公共 API。')]
const sameBatch = await worker(sameBatchEvents, 1)
const stagedPin = pin('不要改公共 API。', 0)
assert.deepEqual(sameBatch.result.observations.filter(record => record.protected), [stagedPin])
assert.deepEqual(sameBatch.result.observations.find(record => record.content === '现在可以改公共 API。').supersedes, [stagedPin.id])
const stagedReplay = foldMemoryLedger([...sameBatchEvents, observe(2, 1, [0, 1], sameBatch.result.observations)])
assert.equal(stagedReplay.invalidRecords, 0)
assert.ok(stagedReplay.supersededIds.has(stagedPin.id))
assert.equal(stagedReplay.activeObservations.filter(record => record.protected).length, 0)
const sameMessage = user(0, '不要改公共 API。现在可以改公共 API。')
const sameMessageResult = await worker([sameMessage], 0)
assert.deepEqual(sameMessageResult.result.observations.find(record => record.content === '现在可以改公共 API。').supersedes, [stagedPin.id])
const sameMessageReplay = foldMemoryLedger([sameMessage, observe(1, 0, [0], sameMessageResult.result.observations)])
assert.equal(sameMessageReplay.invalidRecords, 0)
assert.ok(sameMessageReplay.supersededIds.has(stagedPin.id))
const revokeBeforeRule = user(0, '现在可以改公共 API。不要改公共 API。')
const laterPin = pin('不要改公共 API。', 0, 1)
const reasserted = await worker([revokeBeforeRule], 0)
assert.deepEqual(reasserted.result.observations.filter(record => record.protected), [laterPin])
assert.ok(reasserted.result.observations.every(record => !record.supersedes.includes(laterPin.id)),
  'an earlier revocation cannot erase a later reasserted rule in the same user message')
const reassertedReplay = foldMemoryLedger([revokeBeforeRule, observe(1, 0, [0], reasserted.result.observations)])
assert.equal(reassertedReplay.invalidRecords, 0)
assert.deepEqual(reassertedReplay.activeObservations.filter(record => record.protected), [laterPin])

// Revocations in the same message apply only to their own target, including literal paths.
{
  const events = [user(0, '不要修改 src/a-b.ts。不要修改 src/ab.ts。不要修改 src/Ab.ts。不要改数据库。'),
    user(1, '现在可以修改 src/ab.ts。现在可以改数据库。现在可以改数据库。')]
  const { result } = await worker(events, 1)
  const updates = result.observations.filter(item => !item.protected)
  assert.deepEqual(updates.map(item => item.supersedes), [[pin('不要修改 src/ab.ts。', 0, 1).id], [pin('不要改数据库。', 0, 3).id]])
  const ledger = foldMemoryLedger([...events, observe(2, 1, [0, 1], result.observations)])
  assert.equal(ledger.invalidRecords, 0)
  assert.deepEqual(ledger.activeObservations.filter(item => item.protected).map(item => item.content),
    ['不要修改 src/a-b.ts。', '不要修改 src/Ab.ts。'])
}

// A short flag and a bare identifier need not be quoted to be case-sensitive.
for (const [kept, released] of [
  ['FooBar', 'foobar'], ['-D', '-d'], ['`src/a  b.ts`', '`src/a b.ts`'], ['a,b', 'a，b'],
]) {
  const before = user(0, `不要使用 ${kept}。不要使用 ${released}。`)
  const original = (await worker([before], 0)).result.observations
  const events = [before, observe(1, 0, [0], original), user(2, `现在可以使用 ${released}。`)]
  const update = (await worker(events, 2)).result.observations
  assert.deepEqual(update.map(item => item.supersedes), [[original[1].id]])
  const ledger = foldMemoryLedger([...events, observe(3, 2, [2], update)])
  assert.equal(ledger.invalidRecords, 0)
  assert.deepEqual(ledger.activeObservations.filter(o => o.protected).map(o => o.content), [`不要使用 ${kept}。`])
}

// Equivalent verbs retire both the pin and its conclusion, but never an adjacent target.
{
  const source = user(0, '不要修改公共 API。不要修改公共 API 缓存。')
  const original = (await worker([source], 0)).result.observations
  const conclusion = reflection('保留公共 API，禁止修改。', [original[0].id])
  const events = [source, observe(1, 0, [0], original), reflect(2, 0, [conclusion]), user(3, '现在可以改公共 API。')]
  const update = (await worker(events, 3, [fact('现在可以改公共 API。', 3)])).result.observations
  const ledger = foldMemoryLedger([...events, observe(4, 3, [3], update)])
  assert.deepEqual(ledger.supersededIds, new Set([original[0].id, conclusion.id]))
  const prompt = renderMemoryProjection(ledger, { maxTokens: 2048 }).text
  assert.match(prompt, /现在可以改公共 API。/)
  assert.match(prompt, /不要修改公共 API 缓存。/)
  assert.doesNotMatch(prompt, /禁止修改|不要修改公共 API。/)
}

// A dense source can contain both commands and corrections. Repeating a rule
// after the last permission leaves that one pin active, even during replay.
{
  const paths = Array.from({ length: 256 }, (_, index) => `src/file_${index}.ts`)
  const source = user(0, [
    ...paths.map(path => `不要修改 ${path}。`),
    ...paths.map(path => `现在可以改 ${path}。`),
    `不要修改 ${paths[0]}。`,
  ].join(''))
  const batch = observe(1, 0, [0], [])
  batch.data.sourceRules = 'derive'
  const ledger = foldMemoryLedger([source, batch])
  assert.equal(ledger.invalidRecords, 0)
  assert.equal(ledger.supersededIds.size, paths.length)
  assert.deepEqual(ledger.activeObservations.filter(o => o.protected).map(o => o.constraintIds), [['c:0:512']])
  for (const [index, path] of paths.entries()) {
    const original = pin(`不要修改 ${path}。`, 0, index)
    const change = ledger.observations.get(memoryId('observation', `现在可以改 ${path}。`, 'revocation:0'))
    assert.deepEqual(change.supersedes, [original.id])
  }
  const fake = structuredClone(batch)
  fake.data.observations.push({ ...observation('Invented', 0), derived: true })
  assert.equal(foldMemoryLedger([source, fake]).observedThroughSeq, -1, 'reject derived fields on wire facts')
  assert.equal(foldMemoryLedger([mixedEvent, batch]).observedThroughSeq, -1, 'ordinary sources cannot claim overflow')
}

// A reflection that still quotes a revoked rule must leave the prompt before the next reflection job.
{
  const conclusion = reflection('禁止修改公共 API。', [apiPin.id])
  const events = [...mixedSeed, reflect(2, 0, [conclusion]), user(3, '现在可以改公共 API。')]
  const { result } = await worker(events, 3)
  const ledger = foldMemoryLedger([...events, observe(4, 3, [3], result.observations)])
  assert.equal(ledger.invalidRecords, 0)
  assert.ok(ledger.reflections.has(conclusion.id) && ledger.supersededIds.has(conclusion.id))
  assert.equal(ledger.activeReflections.length, 0)
  const prompt = renderMemoryProjection(ledger, { maxTokens: 2048 }).text
  assert.doesNotMatch(prompt, /禁止修改公共|不要改公共/)
  assert.match(prompt, /现在可以改公共/)
}

// A model may not label its own record as a pin, even when it cites a real user source.
for (const forged of [
  { ...fact('端口3000。', 0), protected: true },
  { ...fact('不要改公共 API。', 0), constraintIds: ['c:0:0'] },
]) await assert.rejects(worker([mixedEvent], 0, [forged]), /observation shape/)
const restated = await worker([mixedEvent], 0, [fact('不要改公共 API。', 0, [], 'critical')])
assert.deepEqual(restated.result.observations, [pin('不要改公共 API。', 0)], 'model restatement cannot duplicate or reprioritize the host pin')

// Independent punctuation cases: volatile facts do not join a concrete pin; abbreviation/path/decimal dots stay inside it.
for (const [text, clause, ordinary] of [
  ['不要改公共 API，端口是3000。', '不要改公共 API', '端口是3000。'],
  ['Do not change public API. Port is 3000.', 'Do not change public API.', 'Port is 3000.'],
  ['Do not change public API, port is 3000.', 'Do not change public API', 'port is 3000.'],
  ["Don't edit Dr. Smith's API. Port is 3000.", "Don't edit Dr. Smith's API.", 'Port is 3000.'],
  ["Don't edit Dr.Smith's API. Port is 3000.", "Don't edit Dr.Smith's API.", 'Port is 3000.'],
  ['Do not change config.v2.json or port 3.14. Port is 3000.', 'Do not change config.v2.json or port 3.14.', 'Port is 3000.'],
]) {
  const event = user(0, text)
  assert.deepEqual(collectMemorySources([event])[0].constraints.map(rule => ({ id: rule.id, text: rule.text })),
    [{ id: 'c:0:0', text: clause }], `exact independent clause: ${text}`)
  const { result } = await worker([event], 0, [fact(ordinary, 0)])
  assert.deepEqual(result.observations.filter(record => record.protected), [pin(clause, 0)])
  assert.equal(result.observations.find(record => record.content === ordinary).protected, false)
  const restored = foldMemoryLedger([event, observe(1, 0, [0], result.observations)])
  assert.equal(restored.invalidRecords, 0)
}
// Abbreviation lookbehind must not merge a longer word ending in an abbreviation.
const longEnglish = user(0, 'Parser behavior verified. '.repeat(1200) + 'Keep Prof. K. Smith on xprof. Never edit the API.')
assert.deepEqual(collectMemorySources([longEnglish])[0].constraints.map(rule => [rule.id, rule.text]), [
  ['c:0:1200', 'Keep Prof. K. Smith on xprof.'], ['c:0:1201', 'Never edit the API.'],
])
const enumeration = user(0, '不要删除 src/a.ts、src/b.ts，src/c.ts。')
assert.deepEqual((await worker([enumeration], 0)).result.observations, [pin('不要删除 src/a.ts、src/b.ts，src/c.ts。', 0)],
  'bare comma-separated targets remain part of the same concrete rule')

// Every clause has its own address, including clauses after an ordinary first sentence.
const clauses = user(0, '端口3000。不要改公共 API。偏好中文。')
const allPins = await worker([clauses], 0)
assert.deepEqual(allPins.result.observations, [pin('不要改公共 API。', 0, 1), pin('偏好中文。', 0, 2)])

// True constraints and preferences cannot be dropped or superseded without their own later user revocation.
const revocations = [
  ['不要改公共 API。', '现在可以修改公共 API。'],
  ['不要改公共 API。', '现在可以改公共 API。'],
  ['偏好中文。', '撤销中文偏好。'],
  ['不要改公共 API。', '撤销“不要改公共 API”。'],
  ['偏好中文。', '取消偏好“偏好中文”。'],
  ['Do not change public API.', 'You may now change public API.'],
  ['Prefer English.', 'Revoke preference "Prefer English."'],
  ['Keep public API stable.', 'Revoke "Keep public API stable."'],
]
for (const [clause, revocation] of revocations) {
  const original = pin(clause, 0)
  const seed = [user(0, clause), observe(1, 0, [0], [original])]
  assert.equal(foldMemoryLedger(seed).invalidRecords, 0, `valid concrete pin: ${clause}`)
  const denied = foldMemoryLedger([...seed, assistant(2, 'A new plan replaces the rule.'),
    observe(3, 2, [2], [observation('An unauthorized replacement.', 2, { supersedes: [original.id] })])])
  assert.equal(denied.invalidRecords, 1)
  assert.ok(!denied.supersededIds.has(original.id))
  assert.equal(foldMemoryLedger([...seed, drop(2, [original.id])]).invalidRecords, 1)
  const authorizedEvents = [...seed, user(2, revocation)]
  const authorized = await worker(authorizedEvents, 2)
  assert.deepEqual(authorized.result.observations.map(record => ({ content: record.content, protected: record.protected,
    constraintIds: record.constraintIds, sourceEventSeqs: record.sourceEventSeqs, supersedes: record.supersedes })), [{
    content: revocation, protected: false, constraintIds: [], sourceEventSeqs: [2], supersedes: [original.id],
  }], `the host proves only the explicitly revoked clause: ${revocation}`)
  const replay = foldMemoryLedger([...authorizedEvents, observe(3, 2, [2], authorized.result.observations)])
  assert.equal(replay.invalidRecords, 0)
  assert.ok(replay.supersededIds.has(original.id))
  assert.deepEqual(replay.committedRecordSeqs, [1, 3])
  // An identical assistant assertion and a future user message cannot authorize this earlier cut.
  const premature = foldMemoryLedger([...seed, assistant(2, revocation), observe(3, 2, [2], [
    observation(revocation, 2, { supersedes: [original.id] }),
  ]), user(4, revocation)])
  assert.equal(premature.invalidRecords, 1)
  assert.ok(!premature.supersededIds.has(original.id))
}

const apiSeed = [user(0, '不要改公共 API。'), observe(1, 0, [0], [pin('不要改公共 API。', 0)])]
for (const text of [
  '不要撤销“不要改公共 API。”。',
  '撤销端口限制；公共 API 保持原样。',
  '讨论“不要改公共 API。”，撤销端口限制。',
]) {
  const events = [...apiSeed, user(2, text)]
  const result = await worker(events, 2)
  assert.ok(result.result.observations.every(record => !record.supersedes.includes(apiSeed[1].data.observations[0].id)),
    `no quoted mention, negation, or unrelated revocation unlocks the API pin: ${text}`)
  const replay = foldMemoryLedger([...events, observe(3, 2, [2], result.result.observations)])
  assert.equal(replay.invalidRecords, 0)
  assert.ok(!replay.supersededIds.has(apiSeed[1].data.observations[0].id))
}
const englishSeed = [user(0, 'Never cancel the public API.'), observe(1, 0, [0], [pin('Never cancel the public API.', 0)])]
for (const text of ['Do not revoke "Never cancel the public API."', 'Revoke the public API cache restriction.']) {
  const events = [...englishSeed, user(2, text)]
  const result = await worker(events, 2)
  assert.ok(result.result.observations.every(record => record.supersedes.length === 0), 'negation and substring targets cannot revoke a different English rule')
}

// Independent durable rejection oracle: valid ordinary members never survive a forged pin in the same batch.
function rejectedBatch(events, throughSeq, sourceSeqs, forged, label) {
  const seq = Math.max(...events.map(event => event.seq)) + 1
  const ordinary = observation(`Ordinary valid member ${label}.`, throughSeq)
  const ledger = foldMemoryLedger([...events, observe(seq, throughSeq, sourceSeqs, [ordinary, forged])])
  assert.equal(ledger.invalidRecords, 1, label)
  assert.equal(ledger.observedThroughSeq, -1, label)
  assert.equal(ledger.observations.size, 0, `${label}: whole batch rejects`)
  assert.deepEqual(ledger.committedRecordSeqs, [], label)
}
for (const [forged, label] of [
  [pin('不要改公共 API。', 0, 99), 'unknown sentence ID'],
  [{ ...pin('不要改公共 API。', 0), constraintIds: ['c:99:0'] }, 'unknown source ID'],
  [{ ...pin('不要改公共 API。', 0), content: 'Preserve compatibility.' }, 'paraphrase is not original clause'],
  [{ ...pin('不要改公共 API。', 0), content: mixedSource.text }, 'whole source is not original clause'],
  [pin('端口3000。', 0, 1), 'ordinary neighboring clause cannot acquire pin'],
  [{ ...pin('不要改公共 API。', 0), constraintIds: [] }, 'protected flag without evidence'],
  [{ ...pin('不要改公共 API。', 0), protected: false }, 'constraint IDs with false flag'],
  [{ ...pin('不要改公共 API。', 0), constraintIds: ['c:0:0', 'c:0:0'] }, 'duplicate constraint IDs'],
  [{ ...pin('不要改公共 API。', 0), constraintIds: ['c:0:0', 'c:0:1'] }, 'ordinary clause included in constraint IDs'],
  [{ ...observation('不要改公共 API。', 0), constraintIds: undefined }, 'required constraint array missing'],
]) rejectedBatch([mixedEvent], 0, [0], forged, label)
rejectedBatch([mixedEvent, user(1, '不要改公共 API。')], 1, [0, 1], {
  ...pin('不要改公共 API。', 0), sourceEventSeqs: [1],
}, 'pin must cite the rule source, not another delivered source')
for (const makeEvent of [assistant, tool]) rejectedBatch([makeEvent(0, '不要改公共 API。')], 0, [0], {
  ...pin('不要改公共 API。', 0), relevance: 'critical',
}, 'assistant/tool critical facts cannot mint constraint IDs')
const collisionPin = pin('不要改公共 API。', 0)
const collision = foldMemoryLedger([mixedEvent, observe(1, 0, [0], [collisionPin,
  { ...observation('端口3000。', 0), id: collisionPin.id },
])])
assert.equal(collision.invalidRecords, 1)
assert.equal(collision.observations.size, 0)
assert.deepEqual(collision.collisions, [collisionPin.id])
assert.deepEqual(collision.committedRecordSeqs, [])

// A pin for a different target must not borrow another clause address by
// changing case or collapsing spaces. Authentic legacy IDs keep their links.
rejectedBatch([user(0, '不要使用 -D。')], 0, [0], pin('不要使用 -d。', 0), 'case-swapped flag')
rejectedBatch([user(0, '不要使用 FooBar。')], 0, [0], pin('不要使用 foobar。', 0), 'case-swapped name')
{
  const old = pin('不要修改 `a b.ts`。', 0)
  const source = user(0, '不要修改 `a  b.ts`。')
  const events = [source, observe(1, 0, [0], [old]), user(2, '现在可以改 `a b.ts`。')]
  const ledger = foldMemoryLedger(events)
  assert.equal(ledger.invalidRecords, 0)
  assert.equal(ledger.observations.get(old.id).content, '不要修改 `a  b.ts`。')
  assert.deepEqual((await worker(events, 2)).result.observations, [])
  const corrected = [...events.slice(0, 2), user(2, '现在可以改 `a  b.ts`。')]
  assert.deepEqual((await worker(corrected, 2)).result.observations[0].supersedes, [old.id])
}

// A v2 spelling variant with the original ID must still display the user’s actual text.
const normalized = foldMemoryLedger([mixedEvent, observe(1, 0, [0], [{ ...collisionPin, content: '不要改公共 api!' }])])
assert.equal(normalized.invalidRecords, 0)
assert.equal(normalized.observations.get(collisionPin.id).protected, true)
assert.equal(normalized.observations.get(collisionPin.id).content, collisionPin.content)


// A critical tool fact remains updateable and droppable when a reflection preserves its evidence.
const checksum = observation('Checksum was abc.', 0, { relevance: 'critical' })
const checksumSeed = [tool(0, 'Checksum was abc.'), observe(1, 0, [0], [checksum])]
assert.equal(isProtectedObservation(foldMemoryLedger(checksumSeed).observations.get(checksum.id)), false)
const checksumCorrected = observation('Checksum was def.', 2, { relevance: 'critical', supersedes: [checksum.id] })
const checksumLedger = foldMemoryLedger([...checksumSeed, tool(2, 'The corrected checksum is def.'), observe(3, 2, [2], [checksumCorrected])])
assert.equal(checksumLedger.invalidRecords, 0)
assert.ok(checksumLedger.supersededIds.has(checksum.id))
const covering = reflection('The checksum was independently verified.', [checksum.id])
const eligible = [...checksumSeed, reflect(2, 0, [covering])]
assert.deepEqual((await worker(eligible, 0, [checksum.id], 'dropper')).result.dropIds, [checksum.id])
assert.equal(foldMemoryLedger([...eligible, drop(3, [checksum.id])]).invalidRecords, 0)
await assert.rejects(worker(checksumSeed, 0, [checksum.id], 'dropper'), /unsupported/)

// Reflection text may change while keeping the same concrete pin; omitting that support rejects atomically.
const pinSummary = reflection('API compatibility and port are retained.', [apiPin.id, oldPort.id])
const reflectedSeed = [...mixedSeed, reflect(2, 0, [pinSummary])]
const refined = reflection('The API prohibition remains in force.', [apiPin.id], [pinSummary.id])
const refinedLedger = foldMemoryLedger([...reflectedSeed, reflect(3, 0, [refined])])
assert.equal(refinedLedger.invalidRecords, 0)
assert.deepEqual(refinedLedger.activeReflections.map(record => record.id), [refined.id])
const omittedPin = reflection('Only the port remains.', [oldPort.id], [pinSummary.id])
const bypass = foldMemoryLedger([...reflectedSeed, reflect(3, 0, [
  reflection('A separately valid reflection.', [oldPort.id]), omittedPin,
])])
assert.equal(bypass.invalidRecords, 1)
assert.equal(bypass.reflections.size, 1, 'no valid sibling reflection partially commits')
assert.ok(!bypass.supersededIds.has(pinSummary.id))
assert.deepEqual(bypass.committedRecordSeqs, [1, 2])

// v1 records are ignored, not migrated into v2 authority or cursors.
const legacyPin = { ...apiPin }
delete legacyPin.constraintIds
const oldNamespace = { seq: 1, type: 'plugin:dsh-blackhole/om/observations', ignorable: true,
  data: { version: 1, throughSeq: 0, sourceSeqs: [0], observations: [legacyPin] } }
const legacyReflection = { seq: 2, type: 'plugin:dsh-blackhole/om/reflections', ignorable: true,
  data: { version: 1, throughSeq: 0, reflections: [reflection('Legacy rule summary.', [apiPin.id])] } }
const legacyDrop = { seq: 3, type: 'plugin:dsh-blackhole/om/drops', ignorable: true,
  data: { version: 1, observationIds: [apiPin.id] } }
const legacyOnly = foldMemoryLedger([mixedEvent, oldNamespace, legacyReflection, legacyDrop])
assert.equal(legacyOnly.observedThroughSeq, -1)
assert.equal(legacyOnly.observations.size, 0)
assert.equal(legacyOnly.reflections.size, 0)
assert.equal(legacyOnly.droppedIds.size, 0)
assert.deepEqual(legacyOnly.committedRecordSeqs, [])
const fresh = foldMemoryLedger([mixedEvent, oldNamespace, legacyReflection, legacyDrop, observe(4, 0, [0], [apiPin])])
assert.equal(fresh.invalidRecords, 0)
assert.deepEqual(fresh.committedRecordSeqs, [4])
assert.equal(fresh.droppedIds.size, 0)
assert.equal(fresh.observations.size, 1)
assert.equal(foldMemoryLedger([mixedEvent, { ...oldNamespace, type: OM_OBSERVATIONS }]).invalidRecords, 1)
console.log('om-protection: PASS (exact clause pins, mixed-source ordinary facts, host empty output, explicit revocations, forged pin atomic rejection, critical correction/drop, reflection guards, v1 isolation)')
