import assert from 'node:assert/strict'
import { createUserMessage, createAssistantMessage } from '@deepseek-ai/dsh-llm'
import { collectMemorySources, memorySourcesForRegion, canSupersedeProtected, resolveMemoryConfig,
  memoryId, foldMemoryLedger, MemoryLedgerFold, OM_OBSERVATIONS } from '../lib/index.js'

const user = (seq, text, source = { kind: 'user' }) => ({ seq, time: seq * 10, type: 'user/message',
  data: createUserMessage({ source, content: [{ type: 'text', text }] }), surfaceOp: 'append' })
const secret = 'PRIVATE FILE BODY '.repeat(1000)
const events = [
  { seq: 0, time: 0, type: 'system/message', data: { message: { role: 'system', content: [{ type: 'text', text: 'Do not store this system prompt.' }] } } },
  user(1, '不要改公共API。'),
  { seq: 2, time: 20, type: 'assistant/message', data: { turn: 1, step: 1, stream: [], message: createAssistantMessage({
    source: { provider: 'test', model: 'm' }, content: [
      { type: 'reasoning', text: 'Private reasoning is not a durable memory fact.' },
      { type: 'tool-call', id: 'write', name: 'forge_edit', arguments: JSON.stringify({ files: [{ path: 'src/parser.ts', steps: [{ text: secret }] }] }) },
      { type: 'tool-call', id: 'recall', name: 'recall', arguments: '{"query":"old memory"}' },
    ],
  }) }, surfaceOp: 'append' },
  { seq: 3, time: 30, type: 'tool/call', data: { name: 'recall', callId: 'recall' } },
  { seq: 4, time: 40, type: 'tool/result', data: { message: { id: 'r', role: 'tool', toolCallId: 'recall', source: { kind: 'tool', callId: 'recall' }, content: [{ type: 'text', text: 'Recalled content must not become a new source.' }] } }, surfaceOp: 'append' },
  { seq: 5, time: 50, type: 'tool/result', data: { message: { id: 'w', role: 'tool', toolCallId: 'write', isError: true,
    source: { kind: 'tool', callId: 'write' }, content: [{ type: 'text', text: 'Write failed: permission denied.' }] } }, surfaceOp: 'append' },
  { ...user(6, 'Old compacted memory.', { kind: 'compact-checkpoint', compactionId: 'c' }),
    surfaceOp: { op: 'replace', startSeq: 1, endSeq: 2 }, sourceEventSeqs: [1, 2] },
  user(7, 'An extension recalled some earlier facts.', { kind: 'test-context', form: 'recall' }),
  { seq: 8, time: 80, type: 'user/message', data: { id: 'image', role: 'user', source: { kind: 'user' },
    content: [{ type: 'image', attachment: { id: 'image-reference', path: 'diagram.png', mimeType: 'image/png', base64: secret, uri: `data:image/png;base64,${secret}` } }] }, surfaceOp: 'append' },
  user(9, '现在可以改公共API。'),
]
const sources = collectMemorySources(events)
assert.deepEqual(sources.map(source => source.seq), [1, 2, 5, 8, 9])
assert.equal(sources[0].protected, true)
assert.deepEqual(sources[0].constraints, [{ id: 'c:1:0', kind: 'constraint', sourceSeq: 1, text: '不要改公共API。' }])
assert.deepEqual(sources[0].revocations, [])
assert.deepEqual(sources[1].constraints, [])
assert.deepEqual(sources.at(-1).revocations, ['现在可以改公共API。'])
assert.equal(sources.at(-1).protected, false)
assert.match(sources[1].text, /tool request, not proof of success/)
assert.match(sources[1].text, /omittedFileBodyChars/)
assert.match(sources[1].text, /src\/parser.ts/)
assert.ok(!sources[1].text.includes(secret) && !sources[1].text.includes('Private reasoning'))
assert.ok(!sources[1].text.includes('old memory'))
assert.match(sources[2].text, /tool error/)
assert.match(sources[3].text, /diagram.png/)
assert.match(sources[3].text, /image-reference/)
assert.ok(!sources[3].text.includes('data:image'))
assert.ok(!sources[3].text.includes(secret), 'image payloads are never replayed')
assert.deepEqual([...memorySourcesForRegion(events, [6])].sort((a, b) => a - b), [1, 2])
const prefixRecord = { seq: 10, time: 100, type: OM_OBSERVATIONS, ignorable: true,
  data: { version: 2, throughSeq: 9, sourceSeqs: sources.map(source => source.seq), observations: [] } }
const reused = [...events, prefixRecord, { seq: 11, time: 110, type: 'tool/call', data: { name: 'recall', callId: 'write' } },
  { ...events[5], seq: 12, time: 120, data: { message: { ...events[5].data.message, id: 'late-recall', content: [{ type: 'text', text: 'Recalled later.' }] } } }]
assert.deepEqual(collectMemorySources(reused), sources, 'later reuse of a tool ID cannot alter old source membership')
// A result and its call may arrive in different reads. A fork can share every result
// reference while changing the authority of just one preceding tool/call.
{
  const freeze = value => {
    if (value !== null && typeof value === 'object') {
      for (const item of Object.values(value)) freeze(item)
      Object.freeze(value)
    }
    return value
  }
  const call = (seq, name) => freeze({ seq, type: 'tool/call', data: { name, callId: 'write' } })
  const log = [call(0, 'forge_edit'), freeze({ ...structuredClone(events[5]), seq: 1 }),
    call(2, 'recall'), freeze({ ...structuredClone(events[5]), seq: 3 })]
  const history = new MemoryLedgerFold()
  assert.deepEqual(history.sources(log.slice(0, 1)), [])
  const invalid = freeze({ seq: 2, type: 'user/message', data: { role: 'user', id: 'bad',
    source: { kind: 'user' }, content: [null] } })
  assert.throws(() => history.sources([log[0], call(1, 'recall'), invalid]), TypeError)
  // An abandoned call-name update from the failed suffix cannot suppress a valid tool result.
  const original = history.sources(log.slice(0, 2))[0]
  assert.match(original.text, /tool error "forge_edit"/)
  assert.deepEqual(history.sources(log).map(entry => entry.seq), [1])
  assert.equal(history.sources(log)[0], original)
  assert.deepEqual(history.sources(log, 0, 1), [original])
  assert.deepEqual(history.sources(log, 1), [])
  assert.deepEqual(history.sources(log, -1, 0), [])
  assert.deepEqual(history.sources(log.slice(0, 1), -1, 3), [], 'indexed later events cannot cross the supplied cut')
  assert.deepEqual(history.sources([call(0, 'recall'), ...log.slice(1)]), [])
  assert.deepEqual(history.sources(log.slice(0, 1)), [])
  assert.deepEqual(history.sources(log).map(entry => entry.seq), [1])
}
assert.equal(foldMemoryLedger(reused).invalidRecords, 0, 'an old committed coverage record remains valid after unrelated future calls')
const interrupted = { seq: 10, time: 100, type: 'assistant/message', data: { interrupted: true, message: createAssistantMessage({
  source: { provider: 'test', model: 'm' }, content: [{ type: 'text', text: 'Partial unverified result.' }] }) }, surfaceOp: 'append' }
assert.match(collectMemorySources([interrupted])[0].text, /interrupted assistant response/)
const emptyFailure = { ...events[5], data: { message: { ...events[5].data.message, content: [] } } }
assert.match(collectMemorySources([events[2], emptyFailure]).at(-1).text, /tool error "forge_edit"/)
assert.match(collectMemorySources([events[2], emptyFailure]).at(-1).text, /no error text/)
const old = { id: memoryId('observation', '不要改公共API。'), content: '不要改公共API。', time: 10,
  relevance: 'critical', protected: true, constraintIds: ['c:1:0'], sourceEventSeqs: [1], supersedes: [] }
const correction = { ...old, id: memoryId('observation', '可以改公共API。'), content: '可以改公共API。', time: 90, constraintIds: [], protected: false, sourceEventSeqs: [9], supersedes: [old.id] }
assert.equal(canSupersedeProtected(old, correction, events), true)
assert.equal(canSupersedeProtected(old, { ...correction, sourceEventSeqs: [7] }, events), false)
assert.equal(canSupersedeProtected(old, correction, events.slice(0, 9)), false)
assert.equal(canSupersedeProtected({ ...old, sourceEventSeqs: [5], constraintIds: [] }, correction, events), false, 'a fabricated pin without constraint evidence cannot be released')

const preferences = [user(0, '偏好中文。'), user(1, '撤销中文偏好。')]
assert.equal(collectMemorySources(preferences)[0].protected, true, 'Chinese preferences do not depend on English rule words')
const preference = { ...old, content: '偏好中文。', sourceEventSeqs: [0], constraintIds: ['c:0:0'] }
const preferenceCorrection = { ...correction, content: '撤销中文偏好。', sourceEventSeqs: [1] }
assert.equal(canSupersedeProtected(preference, preferenceCorrection, preferences), true)
assert.equal(canSupersedeProtected(preference, { ...preferenceCorrection, sourceEventSeqs: [0] }, preferences), false)

assert.equal(resolveMemoryConfig().enabled, false)
assert.equal(resolveMemoryConfig().models.observer.length, 0)
assert.throws(() => resolveMemoryConfig({ enabled: true }), /explicit model/)
const route = { provider: 'p', model: 'm', maxTokens: 100 }
const config = resolveMemoryConfig({ enabled: true, model: route, observerModel: { ...route, maxTokens: 200 }, fallbackModels: [route] })
assert.equal(config.models.observer.length, 1)
assert.equal(config.models.observer[0].maxTokens, 200, 'stage model wins duplicate shared and fallback routes')
assert.ok(Object.isFrozen(config.models.observer[0]))
for (const bad of [{ unknown: true }, { timeoutMs: 0 }, { chunkMaxTokens: 1 }, { model: { ...route, apiKey: 'secret' } },
  { fallbackModels: Array.from({ length: 5 }, () => route) }, { enabled: 'true' }]) assert.throws(() => resolveMemoryConfig(bad))
const oversized = { seq: 10, time: 100, type: OM_OBSERVATIONS, ignorable: true,
  data: { version: 2, throughSeq: 9, sourceSeqs: sources.map(source => source.seq), observations: Array.from({ length: 129 }, () => old) } }
assert.equal(foldMemoryLedger([...events, oversized]).invalidRecords, 1, 'restored records obey the same batch bound as workers')
console.log('om-sources: PASS (source authority, complete projections, file/image references, corrections, config and record bounds)')
