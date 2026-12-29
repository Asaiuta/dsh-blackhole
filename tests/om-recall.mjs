import assert from 'node:assert/strict'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  createRecallCommand,
  foldMemoryLedger,
  OM_DROPS,
  OM_OBSERVATIONS,
  OM_REFLECTIONS,
  recallMemory,
  recallSession,
  relatedMemory,
} from '../lib/index.js'

const memoryId = (value) => value.toString(16).padStart(12, '0')
const observation = (id, content, sourceEventSeqs, supersedes = []) => ({
  id, content, time: 0, relevance: 'medium', sourceEventSeqs, constraintIds: [], protected: false, supersedes,
})
const reflection = (id, content, supportingObservationIds, supersedes = []) => ({
  id, content, time: 0, relevance: 'high', supportingObservationIds, supersedes,
})
const source = (seq, text) => ({
  seq, type: 'assistant/message', time: seq,
  data: { message: {
    id: `message-${seq}`, role: 'assistant',
    source: { kind: 'model', provider: 'test', model: 'test' },
    content: [{ type: 'text', text }],
  } },
})
const observe = (seq, throughSeq, sourceSeqs, observations) => ({
  seq, type: OM_OBSERVATIONS, ignorable: true,
  data: { version: 2, throughSeq, sourceSeqs, observations },
})
const reflect = (seq, throughSeq, reflections) => ({
  seq, type: OM_REFLECTIONS, ignorable: true,
  data: { version: 2, throughSeq, reflections },
})
const recallSessionOf = (events, lineageSeqs) => ({
  events,
  ...(lineageSeqs === undefined ? {} : { lineageSeqs }),
  deriveEventMessage(event) { return event.type === 'assistant/message' ? event.data.message : null },
})
const assertCapped = (text) => {
  assert.ok(Buffer.byteLength(text, 'utf8') <= 50 * 1024)
  assert.equal(text.isWellFormed(), true)
}

const firstId = memoryId(1)
const secondId = memoryId(2)
const reflectionId = memoryId(3)
const mixedId = memoryId(4)
const scopedReflectionId = memoryId(5)
const events = [
  source(0, 'source-alpha parser original'),
  { seq: 1, type: 'assistant/message', data: { message: {
    id: 'write-source', role: 'assistant',
    source: { kind: 'model', provider: 'test', model: 'test' },
    content: [{ type: 'tool-call', id: 'write-call', name: 'Write', arguments: JSON.stringify({
      path: 'src/memory.ts', content: 'PrivateFileBody',
    }) }],
  } } },
  observe(2, 1, [0, 1], [
    observation(secondId, 'Write created memory file', [1]),
    observation(firstId, 'Parser original observation', [0]),
    observation(mixedId, 'CrossBranch mixed observation', [0, 1]),
  ]),
  reflect(3, 1, [
    reflection(reflectionId, 'Parser and write reflection', [firstId, secondId]),
    reflection(scopedReflectionId, 'Parser-only reflection', [firstId]),
  ]),
]
const session = recallSessionOf(events)
assert.equal(foldMemoryLedger(events).invalidRecords, 0)

const renderedSeqs = []
const bare = recallMemory({ events }, firstId, {}, (seq) => {
  renderedSeqs.push(seq)
  return `#${seq} original source prose`
})
assert.deepEqual(renderedSeqs, [0])
assert.deepEqual(bare.sourceSeqs, [0])
assert.match(bare.text, new RegExp(`om:${firstId} \\[observation`))
assert.match(bare.text, /original source prose/)
assert.equal(recallMemory({ events }, `om:${firstId}`, {}, (seq) => `#${seq} original source prose`).text, bare.text)
const reflectionRecall = recallSession(session, { query: reflectionId })
assert.deepEqual(reflectionRecall.entries.map((entry) => entry.seq), [0, 1])
assert.ok(reflectionRecall.text.indexOf(`om:${reflectionId}`) < reflectionRecall.text.indexOf(`om:${firstId} [observation`))
assert.ok(reflectionRecall.text.indexOf(`om:${firstId} [observation`) < reflectionRecall.text.indexOf('Source #0'))
assert.match(reflectionRecall.text, new RegExp(`om:${secondId} \\[observation`))
assert.match(reflectionRecall.text, /source-alpha parser original/)
assert.doesNotMatch(reflectionRecall.text, /PrivateFileBody/)
assert.match(reflectionRecall.text, /#1:src\/memory\.ts/)
console.log('OK: bare and prefixed IDs traverse reflection → observations → original redacted sources')

const noRender = () => { throw new Error('OM metadata must not render transcript sources') }
const listed = recallMemory({ events }, 'om:list', { limit: 2 }, noRender)
assert.equal(listed.total, 5)
assert.equal(listed.totalPages, 3)
assert.ok(listed.text.indexOf(`om:${firstId}`) < listed.text.indexOf(`om:${secondId}`))
assert.doesNotMatch(listed.text, new RegExp(`om:${reflectionId} \\[reflection`))
assert.match(listed.text, /offset:2 limit:2/)
const listSecond = recallMemory({ events }, 'om:list', { page: 2, limit: 2 }, noRender)
assert.match(listSecond.text, new RegExp(`om:${reflectionId} \\[reflection`))
assert.match(listSecond.text, new RegExp(`om:${mixedId} \\[observation`))
assert.equal(recallMemory({ events }, 'om:list', { offset: 1, limit: 1 }, noRender).page, 2)
const emptyPage = recallMemory({ events }, 'om:list', { page: 99, limit: 2 }, noRender)
assert.equal(emptyPage.page, 99)
assert.equal(emptyPage.totalPages, 3)
assert.match(emptyPage.text, /No OM memories on this page/)
const status = recallMemory({ events }, 'om:status', {}, noRender)
assert.match(status.text, /Observed through seq: 1/)
assert.match(status.text, /Reflected through seq: 1/)
assert.match(status.text, /Observations: 3 \(3 active\)/)
assert.match(status.text, /Reflections: 2 \(2 active\)/)
assert.match(status.text, /Collisions: 0/)
assert.match(status.text, /Invalid records: 0/)
console.log('OK: stable-ID listings page records and status reports cursors, counts and invalid records')

const scopedSession = recallSessionOf(events, [0])
assert.match(recallSession(scopedSession, { query: firstId }).text, /Parser original observation/)
assert.match(recallSession(scopedSession, { query: scopedReflectionId }).text, /Parser-only reflection/)
for (const id of [secondId, mixedId, reflectionId]) {
  const scoped = recallSession(scopedSession, { query: id })
  assert.match(scoped.text, /outside the selected source scope/)
  assert.doesNotMatch(scoped.text, /Write created|CrossBranch|Parser and write/)
  assert.deepEqual(scoped.entries, [])
}
const scopedList = recallSession(scopedSession, { query: 'om:list' })
assert.equal(scopedList.total, 2)
assert.doesNotMatch(scopedList.text, /Write created|CrossBranch|Parser and write/)
assert.match(recallSession(scopedSession, { query: mixedId, scope: 'all' }).text, /CrossBranch/)
const scopedRaw = recallSession(scopedSession, { query: '#0' })
assert.match(scopedRaw.text, /Related OM memories/)
assert.match(scopedRaw.text, new RegExp(`om:${firstId}`))
assert.match(scopedRaw.text, new RegExp(`om:${scopedReflectionId}`))
assert.doesNotMatch(scopedRaw.text, /CrossBranch|Parser and write/)
console.log('OK: lineage source closure keeps inherited OM records and rejects mixed/off-branch provenance')

const raw = recallSession(session, { query: '#0' })
assert.match(raw.text, /Related OM memories/)
assert.match(raw.text, new RegExp(`om:${firstId}`))
assert.match(raw.text, new RegExp(`om:${reflectionId}`))
const search = recallSession(session, { query: 'source-alpha' })
assert.deepEqual(search.entries.map((entry) => entry.seq), [0])
assert.match(search.text, new RegExp(`om:${firstId}`))
assert.match(search.text, new RegExp(`om:${reflectionId}`))
const file = recallSession(session, { query: '#1:src/memory.ts:full' })
assert.match(file.text, /PrivateFileBody/)
assert.match(file.text, new RegExp(`om:${secondId}`))
assert.match(file.text, /Related OM memories/)
console.log('OK: raw #N, ranked hits and explicit file drill-down append reverse memory links')

const oldId = memoryId(10)
const correctedId = memoryId(11)
const oldReflectionId = memoryId(12)
const correctedReflectionId = memoryId(13)
const correctionEvents = [
  source(0, 'Initial parser status'),
  observe(1, 0, [0], [observation(oldId, 'Parser initially failed', [0])]),
  reflect(2, 0, [reflection(oldReflectionId, 'Initial parser reflection', [oldId])]),
  { seq: 3, type: OM_DROPS, ignorable: true, data: { version: 2, observationIds: [oldId] } },
  source(4, 'Parser fixed later'),
  observe(5, 4, [4], [observation(correctedId, 'Parser corrected', [4], [oldId])]),
  reflect(6, 4, [reflection(correctedReflectionId, 'Corrected parser reflection', [correctedId], [oldReflectionId])]),
]
const corrections = foldMemoryLedger(correctionEvents)
assert.equal(corrections.invalidRecords, 0)
const old = recallMemory({ events: correctionEvents }, oldId, {}, (seq) => `#${seq} original`)
assert.match(old.text, /dropped; superseded/)
assert.match(recallMemory({ events: correctionEvents }, oldReflectionId, {}, (seq) => `#${seq} original`).text, /reflection; superseded/)
assert.match(recallMemory({ events: correctionEvents }, correctedId, {}, (seq) => `#${seq} original`).text, new RegExp(`Supersedes: om:${oldId}`))
const correctionList = recallMemory({ events: correctionEvents }, 'om:list', { limit: 8 }, noRender)
assert.equal(correctionList.total, 4)
assert.match(correctionList.text, /dropped; superseded/)
assert.match(relatedMemory(corrections, new Set([0])), /dropped; superseded/)
assert.match(relatedMemory(corrections, new Set([0])), new RegExp(`om:${oldReflectionId}`))
console.log('OK: dropped and superseded records remain addressable in both provenance directions')

const collisionEvents = [
  source(0, 'First source'),
  observe(1, 0, [0], [observation(firstId, 'First memory', [0])]),
  source(2, 'Conflicting source'),
  observe(3, 2, [2], [observation(firstId, 'Different memory', [2])]),
]
const collision = recallMemory({ events: collisionEvents }, firstId, {}, noRender)
assert.match(collision.text, /Ambiguous OM memory ID/)
assert.equal(collision.total, 0)
assert.deepEqual(collision.sourceSeqs, [])
assert.doesNotMatch(collision.text, /First memory|Different memory|Source #/)
const collisionList = recallMemory({ events: collisionEvents }, 'om:list', {}, noRender)
assert.match(collisionList.text, /ambiguous ID/)
assert.doesNotMatch(collisionList.text, /First memory|Different memory/)
const collisionStatus = recallMemory({ events: collisionEvents }, 'om:status', {}, noRender)
assert.match(collisionStatus.text, /Collisions: 1/)
assert.match(collisionStatus.text, /Invalid records: 1/)
const collisionReverse = relatedMemory(foldMemoryLedger(collisionEvents), new Set([0]))
assert.match(collisionReverse, /ambiguous identity; exact source linkage unavailable/)
assert.doesNotMatch(collisionReverse, /First memory/)
const crossKindEvents = [
  source(0, 'Cross-kind source'),
  observe(1, 0, [0], [observation(firstId, 'Original observation', [0])]),
  reflect(2, 0, [reflection(firstId, 'Conflicting reflection', [firstId])]),
]
assert.match(recallMemory({ events: crossKindEvents }, firstId, {}, noRender).text, /Ambiguous OM memory ID/)
console.log('OK: same-kind and cross-kind collision IDs never claim exact content or source identity')

const missingSource = recallMemory({ events }, firstId, {}, () => undefined)
assert.match(missingSource.text, /Source #0: missing source event or unavailable transcript rendering/)
assert.deepEqual(missingSource.sourceSeqs, [])
const rejectedSourceId = memoryId(900)
const rejectedSupportId = memoryId(901)
const missingSupportId = memoryId(902)
const missingEvents = [
  source(0, 'Available source'),
  observe(1, 0, [0], [observation(firstId, 'Available observation', [0])]),
  observe(2, 0, [], [observation(rejectedSourceId, 'Rejected source content', [99])]),
  reflect(3, 0, [reflection(rejectedSupportId, 'Rejected reflection content', [missingSupportId])]),
]
assert.equal(foldMemoryLedger(missingEvents).invalidRecords, 2)
const missingSourceRecord = recallMemory({ events: missingEvents }, rejectedSourceId, {}, noRender)
assert.match(missingSourceRecord.text, /not found: rejected observation has missing source events #99/)
assert.doesNotMatch(missingSourceRecord.text, /Rejected source content/)
const missingSupportRecord = recallMemory({ events: missingEvents }, rejectedSupportId, {}, noRender)
assert.match(missingSupportRecord.text, new RegExp(`missing supporting observations om:${missingSupportId}`))
assert.doesNotMatch(missingSupportRecord.text, /Rejected reflection content/)
assert.match(recallMemory({ events: missingEvents, lineageSeqs: [0] }, rejectedSourceId, {}, noRender).text, /outside the selected source scope/)
const unknownId = memoryId(999)
const noIndexSession = { events, deriveEventMessage: noRender }
for (const query of [unknownId, `om:${unknownId}`]) {
  assert.match(recallSession(noIndexSession, { query }).text, /not found/)
}
assert.match(recallSession(noIndexSession, { query: 'om:bogus' }).text, /Unknown OM query/)
assert.equal(recallMemory({ events }, 'ABCDEF123456', {}, noRender), undefined)
console.log('OK: unavailable/rejected sources, missing supports and unknown IDs never expose invalid content or index transcript')

const manySources = Array.from({ length: 10 }, (_, seq) => source(seq, `Source ${seq}`))
const manyObservations = manySources.map((event, index) => observation(memoryId(100 + index), '界'.repeat(1900), [event.seq]))
const manyReflectionId = memoryId(200)
const manyEvents = [
  ...manySources,
  observe(10, 9, manySources.map((event) => event.seq), manyObservations),
  reflect(11, 9, [reflection(manyReflectionId, '界'.repeat(1900), manyObservations.map((record) => record.id))]),
]
const pageSources = []
const firstSourcePage = recallMemory({ events: manyEvents }, manyReflectionId, { limit: 1000 }, (seq) => {
  pageSources.push(seq)
  return `#${seq} ${'界😀'.repeat(10_000)}`
})
assert.equal(firstSourcePage.total, 10)
assert.equal(firstSourcePage.totalPages, 2)
assert.deepEqual(pageSources, [0, 1, 2, 3, 4, 5, 6, 7])
assert.deepEqual(firstSourcePage.sourceSeqs, pageSources)
assert.match(firstSourcePage.text, new RegExp(`query:'om:${manyReflectionId}' offset:8 limit:8`))
assert.match(firstSourcePage.text, /source excerpt clipped/)
assertCapped(firstSourcePage.text)
const sourceExcerpts = [...firstSourcePage.text.matchAll(/Source #\d+\n([^]*?)\n\[source excerpt clipped/gu)]
assert.equal(sourceExcerpts.length, 8)
for (const excerpt of sourceExcerpts) {
  assert.ok(excerpt[1].length <= 4096)
  assert.ok(Buffer.byteLength(excerpt[1], 'utf8') <= 4096)
}
const nextSourcePage = recallMemory({ events: manyEvents }, manyReflectionId, { offset: 8, limit: 8 }, (seq) => `#${seq} next source`)
assert.deepEqual(nextSourcePage.sourceSeqs, [8, 9])
assert.equal(nextSourcePage.page, 2)
assert.match(nextSourcePage.text, new RegExp(`om:${memoryId(109)} \\[observation`))
assertCapped(nextSourcePage.text)
const multiSourceId = memoryId(300)
const multiSourceEvents = [
  ...manySources,
  observe(10, 9, manySources.map((event) => event.seq), [observation(multiSourceId, 'One observation with many sources', manySources.map((event) => event.seq))]),
]
const multiSourcePage = recallMemory({ events: multiSourceEvents }, multiSourceId, { page: 2, limit: 8 }, (seq) => `#${seq} next source`)
assert.equal(multiSourcePage.total, 10)
assert.equal(multiSourcePage.totalPages, 2)
assert.deepEqual(multiSourcePage.sourceSeqs, [8, 9])
const reverse = relatedMemory(foldMemoryLedger(manyEvents), new Set(manySources.map((event) => event.seq)))
assert.equal((reverse.match(/\n- om:/gu) ?? []).length, 8)
assert.ok(reverse.length <= 4096)
assert.match(reverse, /om:list/)
assert.match(reverse, /more related memories omitted/)
assert.ok(relatedMemory(foldMemoryLedger(manyEvents), new Set([0]), 180).length <= 180)
const hugeRawSession = recallSessionOf([
  source(0, '界😀'.repeat(30_000)),
  observe(1, 0, [0], [observation(firstId, 'Large raw source observation', [0])]),
])
const hugeRaw = recallSession(hugeRawSession, { query: '#0' })
assertCapped(hugeRaw.text)
assert.match(hugeRaw.text, /truncated at 50KB/)
assert.match(hugeRaw.text, new RegExp(`om:${firstId}`))
assert.match(hugeRaw.text, /om:list/)
console.log('OK: source and support pages clamp to eight, respect UTF-8 caps and preserve IDs/continuation hints')

const pinnedId = memoryId(80)
const criticalId = memoryId(81)
const ruleEvents = [{ seq: 0, time: 0, type: 'user/message', data: createUserMessage({
  source: { kind: 'user' }, content: [{ type: 'text', text: '不要改公共 API。端口3000。' }],
}) }, observe(1, 0, [0], [
  { ...observation(pinnedId, '不要改公共 API。', [0]), protected: true, constraintIds: ['c:0:0'] },
  { ...observation(criticalId, '端口3000。', [0]), relevance: 'critical' },
])]
const concrete = recallMemory({ events: ruleEvents }, pinnedId, {}, seq => `Raw user #${seq}`)
assert.match(concrete.text, /observation; active; medium; protected/)
assert.match(concrete.text, /User constraints: c:0:0/)
assert.deepEqual(concrete.sourceSeqs, [0])
const ordinaryCritical = recallMemory({ events: ruleEvents }, criticalId, {}, seq => `Raw user #${seq}`)
assert.match(ordinaryCritical.text, /observation; active; critical/)
assert.doesNotMatch(ordinaryCritical.text, /; protected|User constraints:/)
console.log('OK: recall exposes concrete constraint IDs without pinning neighboring critical facts')
const emptyLedger = foldMemoryLedger([])
assert.equal(relatedMemory(emptyLedger, new Set([0])), '')
assert.equal(recallMemory({ events: [] }, 'ordinary query', {}, noRender), undefined)
assert.equal(recallSession(recallSessionOf([source(0, 'Unchanged source')]), { query: '#0' }).text, '#0\n[assistant]\nUnchanged source\n(seq 0)')
assert.deepEqual(recallSession(recallSessionOf([source(0, 'Unchanged source')]), { query: 'no match' }).entries, [])
const noMemoryId = recallSession({ events: [], deriveEventMessage: noRender }, { query: firstId })
assert.match(noMemoryId.text, /not found/)
const command = await createRecallCommand().handler({ rawInput: `om:${reflectionId}`, agent: { session } })
assert.equal(command.kind, 'success')
assert.match(command.text, /Parser and write reflection/)
console.log('OK: no-memory outputs stay unchanged and commands share implemented OM lookup')

console.log('ALL OM RECALL TESTS PASSED')
