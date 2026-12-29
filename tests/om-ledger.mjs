/** Replay the public OM kernel over real DSH message events and durable plugin records. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS, memoryId, isMemoryId,
  collectMemorySources, foldMemoryLedger, MemoryLedgerFold,
} from '../lib/index.js'

const source = (seq, text = `Fact ${seq} was verified.`) => ({
  seq, time: 100 + seq, type: 'assistant/message', data: {
    turn: 1, step: seq + 1, stream: [],
    message: createAssistantMessage({ source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text }] }),
  },
})
const user = (seq, text) => ({ seq, time: 100 + seq, type: 'user/message', data:
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) })
const record = (seq, type, data, ignorable = true) => ({ seq, time: 100 + seq, type, data, ignorable })
const observation = (content, sourceEventSeqs, extra = {}) => ({
  id: memoryId('observation', content), content, time: 100 + Math.max(...sourceEventSeqs),
  relevance: 'high', sourceEventSeqs, constraintIds: [], protected: false, supersedes: [], ...extra,
})
const reflection = (content, supportingObservationIds, extra = {}) => ({
  id: memoryId('reflection', content), content, time: 200, relevance: 'high', supportingObservationIds,
  supersedes: [], ...extra,
})
const observe = (seq, throughSeq, sourceSeqs, observations) => record(seq, OM_OBSERVATIONS, {
  version: 2, throughSeq, sourceSeqs, observations,
})
const reflect = (seq, throughSeq, reflections) => record(seq, OM_REFLECTIONS, { version: 2, throughSeq, reflections })
const drop = (seq, observationIds) => record(seq, OM_DROPS, { version: 2, observationIds })
const ids = entries => entries.map(entry => entry.id).sort()

assert.equal(OM_OBSERVATIONS, 'plugin:dsh-blackhole/om/v2/observations')
assert.equal(OM_REFLECTIONS, 'plugin:dsh-blackhole/om/v2/reflections')
assert.equal(OM_DROPS, 'plugin:dsh-blackhole/om/v2/drops')
for (const kind of ['observation', 'reflection']) {
  const legacy = createHash('sha256').update(`${kind}\0same content`).digest('hex').slice(0, 12)
  assert.equal(memoryId(kind, 'same content'), legacy)
  assert.equal(memoryId(kind, 'same content', undefined), legacy)
  assert.equal(memoryId(kind, 'same content', ''), legacy)
  for (const version of ['0,2', '4,8', '000000000001,000000000002']) {
    assert.equal(memoryId(kind, 'same content', version), createHash('sha256').update(`${kind}\0same content\0${version}`).digest('hex').slice(0, 12))
    assert.notEqual(memoryId(kind, 'same content', version), legacy)
  }
  assert.notEqual(memoryId(kind, 'same content', '0,2'), memoryId(kind, 'same content', '4,8'))
}
assert.notEqual(memoryId('observation', 'same content'), memoryId('reflection', 'same content'))
assert.ok(isMemoryId('012345abcdef'))
for (const bad of ['', 'ABCDEF012345', '012345abcdef0', '012345abcdeg', 123, null, undefined]) assert.ok(!isMemoryId(bad))
assert.deepEqual(collectMemorySources([source(0), user(1, 'Inspect the parser.')]).map(item => item.seq), [0, 1])
assert.equal(foldMemoryLedger([]).observedThroughSeq, -1)
assert.equal(foldMemoryLedger([]).reflectedThroughSeq, -1)

const first = observation('Parser result was verified.', [0])
const seed = [source(0), observe(1, 0, [0], [first])]
const seeded = foldMemoryLedger(seed)
assert.equal(seeded.observedThroughSeq, 0)
assert.equal(seeded.invalidRecords, 0)
assert.deepEqual(seeded.committedRecordSeqs, [1])
assert.deepEqual(ids(seeded.activeObservations), [first.id])
assert.notEqual(seeded.observations.get(first.id), first, 'fold owns a snapshot rather than mutable payload objects')
assert.notEqual(seeded.observations.get(first.id).sourceEventSeqs, first.sourceEventSeqs)
assert.notEqual(seeded.observations.get(first.id).constraintIds, first.constraintIds)
assert.ok(Object.isFrozen(seeded.observations.get(first.id).constraintIds))
assert.ok(Object.isFrozen(seeded.committedRecordSeqs))

// Missing deliveries and bad records cannot move the cursor or partially insert IDs.
const two = [source(0), source(1)]
const second = observation('Second result was verified.', [1])
const missing = foldMemoryLedger([...two, observe(2, 1, [1], [second])])
assert.equal(missing.observedThroughSeq, -1)
assert.equal(missing.observations.size, 0)
assert.equal(missing.invalidRecords, 1)
const retry = foldMemoryLedger([...two, observe(2, 1, [1], [second]), observe(3, 1, [1, 0], [first, second])])
assert.equal(retry.observedThroughSeq, 1)
assert.deepEqual(ids(retry.activeObservations), ids([first, second]))
assert.equal(retry.invalidRecords, 1)
assert.deepEqual(retry.committedRecordSeqs, [3], 'only valid batches certify a committed record seq')
const emptyAdvance = foldMemoryLedger([...seed, { seq: 2, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } }, observe(3, 2, [], [])])
assert.equal(emptyAdvance.observedThroughSeq, 2, 'a complete empty result can cover metadata between sources')
const emptySourceAdvance = foldMemoryLedger([source(0), observe(1, 0, [0], [])])
assert.equal(emptySourceAdvance.observedThroughSeq, 0, 'an empty result can intentionally cover a delivered source')
assert.equal(emptySourceAdvance.observations.size, 0)
const absentThrough = foldMemoryLedger([source(0), observe(5, 4, [0], [])])
assert.equal(absentThrough.observedThroughSeq, -1, 'a cursor cannot certify a nonexistent log cut')
const foreignReference = foldMemoryLedger([...two, observe(2, 1, [0, 1], [observation('Outside batch.', [5])])])
assert.equal(foreignReference.observedThroughSeq, -1)
assert.equal(foreignReference.observations.size, 0)
const future = foldMemoryLedger([source(0), observe(1, 2, [0, 2], [observation('Future reference.', [2])]), source(2)])
assert.equal(future.invalidRecords, 1)
assert.equal(future.observedThroughSeq, -1)

// Each malformed durable record is rejected independently, with no data mutation.
const badObservationPayloads = [
  { ...first, id: 'ABCDEF012345' }, { ...first, content: '' }, { ...first, content: '   ' },
  { ...first, content: 'two\nlines' }, { ...first, content: 'two\rlines' }, { ...first, content: 'two\u2028lines' },
  { ...first, content: 'x'.repeat(2001) }, { ...first, time: -1 }, { ...first, time: 1.2 },
  { ...first, time: Number.MAX_SAFE_INTEGER + 1 }, { ...first, relevance: 'urgent' },
  { ...first, protected: 'false' }, { ...first, sourceEventSeqs: [] }, { ...first, sourceEventSeqs: [0, 0] },
  { ...first, sourceEventSeqs: [-1] }, { ...first, sourceEventSeqs: [0.5] }, { ...first, supersedes: [first.id, first.id] },
  { ...first, supersedes: ['unknown'] }, { ...first, surprise: true },
]
for (const bad of badObservationPayloads) {
  const result = foldMemoryLedger([source(0), observe(1, 0, [0], [first, bad])])
  assert.equal(result.invalidRecords, 1, `reject ${JSON.stringify(bad)}`)
  assert.equal(result.observations.size, 0, 'no partial valid member survives an invalid batch')
  assert.equal(result.observedThroughSeq, -1)
}
for (const data of [
  null, [], { version: 1, throughSeq: 0, sourceSeqs: [0], observations: [] },
  { version: 2, throughSeq: -1, sourceSeqs: [0], observations: [] },
  { version: 2, throughSeq: 0.5, sourceSeqs: [0], observations: [] },
  { version: 2, throughSeq: 0, sourceSeqs: [0, 0], observations: [] },
  { version: 2, throughSeq: 0, sourceSeqs: [0], observations: [], complete: true },
  { version: 2, throughSeq: 0, sourceSeqs: [0], observations: [], usage: { stage: 'reflector', provider: 'p', model: 'm' } },
  { version: 2, throughSeq: 0, sourceSeqs: [0], observations: [], usage: { stage: 'observer', provider: 'p', model: 'm', outputTokens: 1.5 } },
]) {
  const result = foldMemoryLedger([source(0), record(1, OM_OBSERVATIONS, data)])
  assert.equal(result.invalidRecords, 1)
  assert.equal(result.observedThroughSeq, -1)
}
assert.equal(foldMemoryLedger([source(0), record(1, OM_OBSERVATIONS, { version: 2, throughSeq: 0, sourceSeqs: [0], observations: [first] }, false)]).invalidRecords, 1)
assert.equal(foldMemoryLedger([record(0, 'plugin:other/observations', { version: 2 })]).invalidRecords, 0)
assert.equal(foldMemoryLedger([source(0), observe(0, 0, [0], [first])]).invalidRecords, 1)
assert.equal(foldMemoryLedger([source(0), { ...observe(1, 0, [0], [first]), seq: 1.5 }]).invalidRecords, 1)
const validUsage = foldMemoryLedger([source(0), record(1, OM_OBSERVATIONS, {
  version: 2, throughSeq: 0, sourceSeqs: [0], observations: [first],
  usage: { stage: 'observer', provider: 'p', model: 'm', inputTokens: 0, outputTokens: 2 },
})])
assert.equal(validUsage.invalidRecords, 0)
const usage = stage => ({ stage, provider: 'p', model: 'm', cacheReadTokens: 0, cacheWriteTokens: Number.MAX_SAFE_INTEGER })
const earlierParts = { calls: 1, inputTokens: 10, outputTokens: 3, cacheReadTokens: 2, cacheWriteTokens: 0 }
const cached = { ...seed[1].data, usage: usage('observer'), earlierParts }
const cachedLog = [source(0), record(1, OM_OBSERVATIONS, cached),
  record(2, OM_REFLECTIONS, { ...reflect(2, 0, []).data, usage: usage('reflector') }),
  record(3, OM_DROPS, { ...drop(3, [first.id]).data, usage: usage('dropper') })]
assert.deepEqual(foldMemoryLedger(cachedLog).committedRecordSeqs, [1, 2, 3])
for (const part of ['usage', 'earlierParts']) {
  for (const field of ['cacheReadTokens', 'cacheWriteTokens']) {
    for (const invalid of [null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0']) {
      const data = { ...cached, [part]: { ...cached[part], [field]: invalid } }
      const result = foldMemoryLedger([source(0), record(1, OM_OBSERVATIONS, data)])
      assert.equal(result.invalidRecords, 1, `${part}.${field} must be a nonnegative safe integer`)
      assert.equal(result.observedThroughSeq, -1)
      assert.equal(result.observations.size, 0)
    }
  }
}
for (const data of [
  { version: 2, throughSeq: 0, sourceSeqs: Array(1), observations: [] },
  { version: 2, throughSeq: 0, sourceSeqs: [0], observations: Array(1) },
  { version: 2, throughSeq: 0, sourceSeqs: [0], observations: [{ ...first, sourceEventSeqs: Array(1) }] },
]) {
  const result = foldMemoryLedger([source(0), record(1, OM_OBSERVATIONS, data)])
  assert.equal(result.invalidRecords, 1, 'sparse arrays are invalid rather than unchecked or throwing')
  assert.equal(result.observedThroughSeq, -1)
}

// First valid record owns both content and metadata; collision rejection is atomic.
const repeated = { ...first, sourceEventSeqs: [2], time: 102, relevance: 'low' }
const repeatedLedger = foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [repeated])])
assert.equal(repeatedLedger.observedThroughSeq, 2)
assert.deepEqual(repeatedLedger.observations.get(first.id), seeded.observations.get(first.id))
const conflicting = { ...repeated, content: 'Different content under the same ID.' }
const collision = foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [conflicting, observation('Must not partially commit.', [2])])])
assert.deepEqual(collision.collisions, [first.id])
assert.equal(collision.invalidRecords, 1)
assert.equal(collision.observedThroughSeq, 0)
assert.equal(collision.observations.size, 1)
assert.equal(collision.observations.get(first.id).content, first.content)
const invalidFirst = foldMemoryLedger([source(0), observe(1, 0, [0], [{ ...first, content: '' }]), observe(2, 0, [0], [first])])
assert.equal(invalidFirst.observations.get(first.id).content, first.content)
assert.deepEqual(invalidFirst.collisions, [], 'invalid payloads never reserve an ID')

const replacement = observation('Parser result was corrected.', [2], { supersedes: [first.id] })
const supersession = foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [replacement])])
assert.deepEqual(ids(supersession.activeObservations), [replacement.id])
assert.ok(supersession.observations.has(first.id), 'superseded rows remain in the immutable history')
assert.ok(supersession.supersededIds.has(first.id))
for (const supersedes of [[memoryId('observation', 'missing')], [replacement.id]]) {
  assert.equal(foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [{ ...replacement, supersedes }])]).invalidRecords, 1)
}
const sameBatchForward = foldMemoryLedger([source(0), observe(1, 0, [0], [first, observation('Same batch supersession.', [0], { supersedes: [first.id] })])])
assert.equal(sameBatchForward.observations.size, 0, 'ordinary supersedes only points to earlier durable records')
assert.equal(sameBatchForward.invalidRecords, 1)
assert.deepEqual(sameBatchForward.committedRecordSeqs, [])

// Only exact clause evidence pins a user rule; neither priority nor source-wide flags propagate.
const constraint = observation('不要改公共接口。', [0], { relevance: 'high', protected: true, constraintIds: ['c:0:0'] })
const protectedSeed = [user(0, '不要改公共接口。'), observe(1, 0, [0], [constraint])]
// Only source-verified staged pins receive the same-batch user-revocation exception.
const stagedRevocation = observation('现在允许改公共接口了。', [1], { supersedes: [constraint.id] })
const stagedUserEvents = [user(0, '不要改公共接口。'), user(1, '现在允许改公共接口了。')]
const stagedPinReleased = foldMemoryLedger([...stagedUserEvents, observe(2, 1, [0, 1], [constraint, stagedRevocation])])
assert.equal(stagedPinReleased.invalidRecords, 0)
assert.equal(stagedPinReleased.observations.size, 2)
assert.deepEqual(ids(stagedPinReleased.activeObservations), [stagedRevocation.id])
assert.ok(stagedPinReleased.supersededIds.has(constraint.id))
assert.deepEqual(stagedPinReleased.committedRecordSeqs, [2])
for (const [sourceEvents, observations, label] of [
  [stagedUserEvents, [stagedRevocation, constraint], 'forward staged pin reference'],
  [stagedUserEvents, [{ ...constraint, supersedes: [constraint.id] }], 'self staged pin reference'],
  [stagedUserEvents, [constraint, { ...stagedRevocation, supersedes: [memoryId('observation', 'unknown pin')] }], 'unknown staged pin reference'],
  [[user(0, '不要改公共接口。'), source(1, '现在允许改公共接口了。')], [constraint, stagedRevocation], 'assistant lacks user revocation authority'],
]) {
  const rejected = foldMemoryLedger([...sourceEvents, observe(2, 1, [0, 1], observations)])
  assert.equal(rejected.invalidRecords, 1, label)
  assert.equal(rejected.observations.size, 0, `${label} rejects the whole batch`)
  assert.equal(rejected.observedThroughSeq, -1, label)
  assert.deepEqual(rejected.committedRecordSeqs, [], label)
}
assert.equal(foldMemoryLedger(protectedSeed).observations.get(constraint.id).protected, true)
const sourceProtected = observation('The response language was discussed.', [0], { relevance: 'critical' })
assert.equal(foldMemoryLedger([user(0, '偏好用中文。'), observe(1, 0, [0], [sourceProtected])]).observations.get(sourceProtected.id).protected, false,
  'an ordinary fact does not inherit the user source pin')
const malicious = observation('The model removed the constraint.', [2], { supersedes: [constraint.id] })
const guarded = foldMemoryLedger([...protectedSeed, source(2, 'The old restriction is cancelled.'), observe(3, 2, [2], [malicious]), user(4, '现在允许改公共接口了。')])
assert.equal(guarded.invalidRecords, 1)
assert.equal(guarded.observedThroughSeq, 0, 'a future real correction cannot legitimize an earlier model supersession')
assert.deepEqual(ids(guarded.activeObservations), [constraint.id])
const corrected = observation('现在允许改公共接口了。', [2], { supersedes: [constraint.id] })
const correctedLedger = foldMemoryLedger([...protectedSeed, user(2, '现在允许改公共接口了。'), observe(3, 2, [2], [corrected])])
assert.equal(correctedLedger.invalidRecords, 0, 'the exact clause target proves the latest real user lifted the old constraint')
assert.deepEqual(ids(correctedLedger.activeObservations), [corrected.id])
const criticalFact = observation('Production checksum is fixed.', [0], { relevance: 'critical', protected: false })
const criticalCorrection = foldMemoryLedger([source(0), observe(1, 0, [0], [criticalFact]), source(2, 'The production checksum was corrected.'),
  observe(3, 2, [2], [observation('Production checksum was corrected.', [2], { supersedes: [criticalFact.id] })])])
assert.equal(criticalCorrection.invalidRecords, 0, 'critical ordinary facts remain correctable without user revocation')
assert.ok(criticalCorrection.supersededIds.has(criticalFact.id))

// Reflections certify existing observation supports through their covered source cut.
const summary = reflection('Parser work is complete.', [first.id])
const reflectedSeed = [...seed, reflect(2, 0, [summary])]
const reflected = foldMemoryLedger(reflectedSeed)
assert.deepEqual(ids(reflected.activeReflections), [summary.id])
assert.equal(reflected.reflectedThroughSeq, 0)
for (const bad of [
  { ...summary, supportingObservationIds: [] }, { ...summary, supportingObservationIds: [first.id, first.id] },
  { ...summary, supportingObservationIds: [summary.id] }, { ...summary, content: 'bad\nreflection' },
  { ...summary, time: 0.5 }, { ...summary, supersedes: [summary.id] },
]) {
  const result = foldMemoryLedger([...seed, reflect(2, 0, [bad])])
  assert.equal(result.invalidRecords, 1)
  assert.equal(result.reflectedThroughSeq, -1)
}
assert.equal(foldMemoryLedger([...seed, reflect(2, 1, [summary])]).invalidRecords, 1)
const later = observation('Later result.', [2])
const tooOldSupport = foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [later]), reflect(4, 0, [reflection('Too early.', [later.id])])])
assert.equal(tooOldSupport.reflectedThroughSeq, -1)
assert.equal(tooOldSupport.invalidRecords, 1)
const reviewed = foldMemoryLedger([...reflectedSeed, source(3), observe(4, 3, [3], []), reflect(5, 3, [])])
assert.equal(reviewed.reflectedThroughSeq, 3, 'an empty valid review advances only the review watermark')
assert.equal(reviewed.reflections.size, 1)
const newSummary = reflection('Parser summary was refined.', [first.id], { supersedes: [summary.id] })
const refined = foldMemoryLedger([...reflectedSeed, reflect(3, 0, [newSummary])])
assert.deepEqual(ids(refined.activeReflections), [newSummary.id])
assert.ok(refined.reflections.has(summary.id))
const crossKind = foldMemoryLedger([...seed, reflect(2, 0, [{ ...summary, id: first.id }])])
assert.deepEqual(crossKind.collisions, [first.id])
assert.equal(crossKind.reflections.size, 0)
const protectedSummary = reflection('Keep the public interface constraint.', [constraint.id])
const keptPin = reflection('The exact API constraint remains supported.', [constraint.id], { supersedes: [protectedSummary.id] })
const retainedReflection = foldMemoryLedger([...protectedSeed, reflect(2, 0, [protectedSummary]), reflect(3, 0, [keptPin])])
assert.equal(retainedReflection.invalidRecords, 0, 'reflection text may be refined while retaining the same concrete pin support')
assert.deepEqual(ids(retainedReflection.activeReflections), [keptPin.id])
const ordinarySupport = observation('An ordinary implementation fact.', [2])
const reflectionBypass = foldMemoryLedger([...protectedSeed, reflect(2, 0, [protectedSummary]), source(3),
  observe(4, 3, [3], [{ ...ordinarySupport, sourceEventSeqs: [3] }]),
  reflect(5, 3, [reflection('The constraint vanished.', [ordinarySupport.id], { supersedes: [protectedSummary.id] })])])
assert.equal(reflectionBypass.invalidRecords, 1, 'omitting the concrete pin cannot bypass protected observation supersession')
assert.ok(!reflectionBypass.supersededIds.has(protectedSummary.id))
const provenReflection = foldMemoryLedger([...protectedSeed, reflect(2, 0, [protectedSummary]), user(3, '现在允许改公共接口了。'),
  observe(4, 3, [3], [observation('Interface correction.', [3], { supersedes: [constraint.id] })]),
  reflect(5, 3, [reflection('Interface constraint was revoked.', [memoryId('observation', 'Interface correction.')], { supersedes: [protectedSummary.id] })]),
])
assert.equal(provenReflection.invalidRecords, 0)
assert.ok(provenReflection.supersededIds.has(protectedSummary.id))

// Drops are atomic tombstones and never remove support history or protected rows.
const dropped = foldMemoryLedger([...reflectedSeed, drop(3, [first.id])])
assert.equal(dropped.activeObservations.length, 0)
assert.ok(dropped.droppedIds.has(first.id))
assert.ok(dropped.observations.has(first.id))
assert.deepEqual(ids(dropped.activeReflections), [summary.id])
assert.equal(foldMemoryLedger([...seed, drop(2, [first.id, memoryId('observation', 'missing')])]).droppedIds.size, 0)
assert.equal(foldMemoryLedger([...protectedSeed, drop(2, [constraint.id])]).invalidRecords, 1)
assert.equal(foldMemoryLedger([source(0), observe(1, 0, [0], [{ ...first, protected: true }]), drop(2, [first.id])]).invalidRecords, 2,
  'a forged protected flag rejects its observation batch; the following unknown-ID drop also rejects')
assert.equal(foldMemoryLedger([...seed, drop(2, [first.id]), drop(3, [first.id])]).invalidRecords, 1)
assert.equal(foldMemoryLedger([...seed, drop(2, [first.id, first.id])]).invalidRecords, 1)
assert.equal(foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [replacement]), drop(4, [first.id])]).invalidRecords, 1)

// A new source version restores identical content without erasing an old tombstone.
const restoredAfterDrop = observation(first.content, [3], { id: memoryId('observation', first.content, '3') })
const restoredDropLedger = foldMemoryLedger([...seed, drop(2, [first.id]), source(3), observe(4, 3, [3], [restoredAfterDrop])])
assert.equal(restoredDropLedger.invalidRecords, 0)
assert.equal(restoredDropLedger.observations.size, 2, 'old and new versions coexist in durable history')
assert.ok(restoredDropLedger.droppedIds.has(first.id))
assert.ok(!restoredDropLedger.droppedIds.has(restoredAfterDrop.id))
assert.deepEqual(ids(restoredDropLedger.activeObservations), [restoredAfterDrop.id])
assert.equal(restoredDropLedger.observations.get(first.id).content, restoredDropLedger.observations.get(restoredAfterDrop.id).content)
const restoredAfterSupersession = observation(first.content, [4], {
  id: memoryId('observation', first.content, '4'), supersedes: [replacement.id],
})
const restoredSupersessionLedger = foldMemoryLedger([...seed, source(2), observe(3, 2, [2], [replacement]),
  source(4), observe(5, 4, [4], [restoredAfterSupersession])])
assert.equal(restoredSupersessionLedger.invalidRecords, 0)
assert.ok(restoredSupersessionLedger.supersededIds.has(first.id))
assert.ok(restoredSupersessionLedger.supersededIds.has(replacement.id))
assert.ok(!restoredSupersessionLedger.supersededIds.has(restoredAfterSupersession.id))
assert.deepEqual(ids(restoredSupersessionLedger.activeObservations), [restoredAfterSupersession.id])
const versionedSummary = reflection(summary.content, [first.id], {
  id: memoryId('reflection', summary.content, first.id), supersedes: [summary.id],
})
const versionedReflectionLedger = foldMemoryLedger([...reflectedSeed, reflect(3, 0, [versionedSummary])])
assert.equal(versionedReflectionLedger.invalidRecords, 0)
assert.equal(versionedReflectionLedger.reflections.size, 2)
assert.ok(versionedReflectionLedger.supersededIds.has(summary.id))
assert.ok(!versionedReflectionLedger.supersededIds.has(versionedSummary.id))
assert.deepEqual(ids(versionedReflectionLedger.activeReflections), [versionedSummary.id])

// Independent reference: every subset of delivered sources is either complete
// or leaves the whole prefix uncovered. No implementation helper computes the oracle.
for (let count = 1; count <= 6; count += 1) {
  const sources = Array.from({ length: count }, (_, seq) => source(seq))
  for (let mask = 0; mask < 2 ** count; mask += 1) {
    const delivered = Array.from({ length: count }, (_, seq) => seq).filter(seq => (mask & (1 << seq)) !== 0)
    const complete = mask === 2 ** count - 1
    const rejectedOrCovered = [...sources, observe(count, count - 1, delivered, [])]
    const ledger = foldMemoryLedger(rejectedOrCovered)
    assert.equal(ledger.observedThroughSeq, complete ? count - 1 : -1)
    assert.equal(ledger.invalidRecords, complete ? 0 : 1)
    const recovered = foldMemoryLedger([...rejectedOrCovered, observe(count + 1, count - 1, complete ? [] : sources.map(event => event.seq), [])])
    assert.equal(recovered.observedThroughSeq, count - 1)
    assert.equal(recovered.invalidRecords, complete ? 0 : 1)
  }
}

// Independent active-set reference: explicit supersession and drop sets, plus
// replaying every fork prefix, are compared against the public fold.
for (let mask = 0; mask < 32; mask += 1) {
  const events = []
  const originals = []
  for (let index = 0; index < 5; index += 1) {
    const item = observation(`Original ${mask}:${index}.`, [index * 2])
    originals.push(item)
    events.push(source(index * 2), observe(index * 2 + 1, index * 2, [index * 2], [item]))
  }
  const replacedIds = originals.filter((_, index) => (mask & (1 << index)) !== 0).map(item => item.id)
  const droppedIds = originals.filter((_, index) => (mask & (1 << index)) === 0).map(item => item.id)
  const next = observation(`Replacement ${mask}.`, [10], { supersedes: replacedIds })
  events.push(source(10), observe(11, 10, [10], [next]), drop(12, droppedIds))
  const ledger = foldMemoryLedger(events)
  assert.deepEqual(ids(ledger.activeObservations), [next.id])
  assert.deepEqual([...ledger.droppedIds].sort(), [...droppedIds].sort())
  assert.deepEqual([...ledger.supersededIds].sort(), [...replacedIds].sort())
  assert.equal(ledger.observations.size, originals.length + 1)
  assert.equal(ledger.invalidRecords, 0)
  for (let length = 0; length <= events.length; length += 1) {
    const prefix = events.slice(0, length)
    const restored = foldMemoryLedger(JSON.parse(JSON.stringify(prefix)))
    const seenOriginalCount = Math.min(5, Math.floor(length / 2))
    const expected = length >= 12 ? [next.id, ...droppedIds] : originals.slice(0, seenOriginalCount).map(item => item.id)
    assert.deepEqual(ids(restored.activeObservations), (length >= 13 ? [next.id] : expected).sort())
    assert.equal(restored.invalidRecords, 0, 'a restored fork never observes future drop/supersession records')
  }
}
function freezeLog(value) {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freezeLog(item)
    Object.freeze(value)
  }
  return value
}

// A complete read can extend past the confirmed cut. Proposals, lookahead, and mutation
// of a returned container must never apply or hide a real record in the next read.
{
  const log = freezeLog(structuredClone(cachedLog))
  const replay = new MemoryLedgerFold()
  const prefix = log.slice(0, 2)
  const original = replay.fold(prefix)
  const sourceSnapshot = replay.sources(log)
  const row = original.observations.get(first.id)
  assert.equal(original.activeObservations.length, 1)
  assert.ok(replay.accepts(prefix, log[2]))
  assert.ok(replay.accepts(prefix, drop(2, [first.id])))
  assert.ok(!replay.accepts(prefix, reflect(2, 0, [{ ...summary, id: first.id }])))
  assert.ok(!replay.accepts(prefix, observe(2, 0, [], [first])))
  assert.deepEqual(replay.fold(prefix).collisions, [])
  assert.deepEqual(replay.fold(prefix).committedRecordSeqs, [1])
  const mutableView = replay.fold(prefix)
  mutableView.observations.clear()
  mutableView.supersededIds.add(first.id)
  mutableView.activeObservations.length = 0
  assert.equal(replay.fold(prefix).activeObservations[0], row, 'immutable committed record reused, view detached')
  const completed = replay.fold(log)
  assert.equal(completed.observations.get(first.id), row, 'an append preserves the folded prefix')
  assert.equal(replay.sources(log)[0], sourceSnapshot[0], 'previously parsed sources are reused')
  assert.deepEqual(completed.committedRecordSeqs, [1, 2, 3])
  assert.deepEqual([...completed.droppedIds], [first.id])
  assert.equal(original.droppedIds.size, 0)
  assert.equal(replay.fold(prefix).activeObservations.length, 1, 'a shorter fork does not inherit later drops')
  const alternate = freezeLog([...prefix, reflect(2, 0, [structuredClone(summary)]), drop(3, [summary.id])])
  const fork = replay.fold(alternate)
  assert.equal(fork.invalidRecords, 1)
  assert.deepEqual(fork.activeReflections.map(r => r.id), [summary.id])
  assert.deepEqual(fork.committedRecordSeqs, [1, 2])
  assert.deepEqual(replay.fold(log).committedRecordSeqs, [1, 2, 3], 'restoring the first branch discards fork evidence')
}

// Even identical event references are insufficient when nested evidence is still writable.
{
  const replay = new MemoryLedgerFold()
  const events = structuredClone(protectedSeed).map(event => Object.freeze(event))
  assert.equal(replay.fold(events).activeObservations.length, 1)
  events[0].data.content[0].text = 'Do not replace the parser.'
  assert.equal(replay.fold(events).invalidRecords, 1)
  assert.deepEqual(replay.sources(events)[0].constraints.map(rule => rule.text), ['Do not replace the parser.'])
  events[0].data.content[0].text = constraint.content
  assert.ok(replay.accepts(events.slice(0, 1), events[1]))
  const clean = freezeLog(structuredClone(seed))
  assert.equal(replay.fold(clean).invalidRecords, 0)
  const duplicate = [...clean, freezeLog(source(0, 'Conflicting duplicate source.'))]
  assert.equal(replay.fold(duplicate).invalidRecords, 1, 'duplicate sequence invalidates earlier coverage')
  assert.deepEqual(replay.fold(clean).committedRecordSeqs, [1])
}

console.log('om-ledger: PASS (atomic coverage, usage, collisions, protected guards, reflection/drop, immutable append, fork/restore)')
