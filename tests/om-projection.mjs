/** Budget the production OM projection, including IDs, anchors and omission pointers. */
import assert from 'node:assert/strict'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import {
  OM_OBSERVATIONS, OM_REFLECTIONS, OM_DROPS, memoryId, foldMemoryLedger,
  renderMemoryProjection, stripMemoryProjection, estimateEntryTokens,
} from '../lib/index.js'

const START = '<!-- dsh-blackhole:om:v2:start -->'
const END = '<!-- dsh-blackhole:om:v2:end -->'
const HEADER = '## Observational memory'
const source = seq => ({ seq, time: 100 + seq, type: 'assistant/message', data: {
  turn: 1, step: seq + 1, stream: [], message: createAssistantMessage({
    source: { provider: 'test', model: 'test' }, content: [{ type: 'text', text: `Verified source ${seq}.` }],
  }),
} })
const user = (seq, text) => ({ seq, time: 100 + seq, type: 'user/message', data:
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }) })
const observation = (content, sourceEventSeqs, extra = {}) => ({
  id: memoryId('observation', content), content, time: 100 + Math.max(...sourceEventSeqs), relevance: 'high',
  sourceEventSeqs, constraintIds: [], protected: false, supersedes: [], ...extra,
})
const observe = (seq, throughSeq, sourceSeqs, observations) => ({ seq, type: OM_OBSERVATIONS, ignorable: true,
  data: { version: 2, throughSeq, sourceSeqs, observations } })
const reflect = (seq, throughSeq, reflections) => ({ seq, type: OM_REFLECTIONS, ignorable: true,
  data: { version: 2, throughSeq, reflections } })
const reflection = (content, supportingObservationIds, extra = {}) => ({
  id: memoryId('reflection', content), content, time: 300, relevance: 'high', supportingObservationIds, supersedes: [], ...extra,
})
const dropped = (seq, observationIds) => ({ seq, type: OM_DROPS, ignorable: true, data: { version: 2, observationIds } })
const lineFor = (projection, id) => projection.text.split('\n').find(line => line.startsWith(`- O ${id} `) || line.startsWith(`- R ${id} `))
const sorted = ids => [...ids].sort()
const fullHint = (count, protectedCount) => `Omitted ${count} (${protectedCount} protected); use recall query "om:list", "om:<id>" or "#seq" (max 8 sources/query).`

const critical = observation('Keep the production checksum.', [0], { relevance: 'critical', time: 100 })
const recent = observation('The newest parser result was verified.', [2], { relevance: 'high', time: 102 })
const old = observation('The earlier diagnostic can be recalled.', [4], { relevance: 'low', time: 101 })
const summary = reflection('The parser work and diagnostics are complete.', [recent.id, old.id])
const events = [source(0), observe(1, 0, [0], [critical]), source(2), observe(3, 2, [2], [recent]),
  source(4), observe(5, 4, [4], [old]), reflect(6, 4, [summary])]
const ledger = foldMemoryLedger(events)
assert.equal(ledger.invalidRecords, 0)
const complete = renderMemoryProjection(ledger, { maxTokens: 10_000 })
assert.deepEqual(sorted(complete.observationIds), sorted([critical.id, recent.id, old.id]))
assert.deepEqual(complete.reflectionIds, [summary.id])
assert.equal(complete.tokens, estimateEntryTokens(complete.text))
assert.equal(complete.text.split(START).length - 1, 1)
assert.equal(complete.text.split(END).length - 1, 1)
assert.ok(lineFor(complete, critical.id).includes('#0'))
assert.ok(lineFor(complete, recent.id).includes('#2'))
assert.ok(lineFor(complete, old.id).includes('#4'))
assert.ok(lineFor(complete, summary.id).includes(recent.id))
assert.ok(lineFor(complete, summary.id).includes(old.id))
assert.ok(lineFor(complete, summary.id).includes('#2 #4'))
assert.deepEqual(complete.omittedIds, [])
assert.deepEqual(complete.omittedProtectedIds, [])
assert.ok(complete.text.indexOf(critical.id) < complete.text.indexOf(recent.id), 'critical priority outranks newer ordinary memory without pinning it')
assert.equal(renderMemoryProjection(ledger, { maxTokens: complete.tokens }).text, complete.text, 'the exact total cap admits all complete lines')

// Visibility uses complete source sets, including every historical reflection support.
const cut = renderMemoryProjection(ledger, { maxTokens: 10_000, sourceSeqs: new Set([0, 2]) })
assert.deepEqual(sorted(cut.observationIds), sorted([critical.id, recent.id]))
assert.deepEqual(cut.reflectionIds, [])
assert.deepEqual(cut.omittedIds, [], 'out-of-cut memory is not a budget omission')
assert.equal(renderMemoryProjection(ledger, { maxTokens: 10_000, sourceSeqs: new Set() }).text, '')
const multiSource = observation('Two independent sources support this.', [0, 1])
const multipleLedger = foldMemoryLedger([source(0), source(1), observe(2, 1, [0, 1], [multiSource])])
assert.deepEqual(renderMemoryProjection(multipleLedger, { maxTokens: 10_000, sourceSeqs: new Set([0]) }).observationIds, [])
assert.deepEqual(renderMemoryProjection(multipleLedger, { maxTokens: 10_000, sourceSeqs: new Set([0, 1]) }).observationIds, [multiSource.id])
const afterDrop = foldMemoryLedger([...events, dropped(7, [recent.id, old.id])])
const droppedProjection = renderMemoryProjection(afterDrop, { maxTokens: 10_000 })
assert.deepEqual(droppedProjection.observationIds, [critical.id])
assert.deepEqual(droppedProjection.reflectionIds, [summary.id], 'tombstoned supports remain valid historical evidence')
assert.deepEqual(renderMemoryProjection(afterDrop, { maxTokens: 10_000, sourceSeqs: new Set([0, 2]) }).reflectionIds, [])

// A physical budget may omit protected memory, but no partial line is emitted.
const largeCritical = observation(`Keep protected payload ${'P'.repeat(1900)}.`, [0], { relevance: 'high', protected: true, constraintIds: ['c:0:0'] })
const smallFact = observation('Small ordinary fact.', [2], { relevance: 'high' })
const boundedLedger = foldMemoryLedger([user(0, largeCritical.content), observe(1, 0, [0], [largeCritical]), source(2), observe(3, 2, [2], [smallFact])])
const bounded = renderMemoryProjection(boundedLedger, { maxTokens: 180 })
assert.ok(bounded.tokens <= 180)
assert.equal(bounded.tokens, estimateEntryTokens(bounded.text))
assert.ok(bounded.omittedProtectedIds.includes(largeCritical.id))
assert.ok(bounded.omittedIds.includes(largeCritical.id))
assert.ok(bounded.text.includes('protected'))
assert.ok(bounded.text.includes('recall'))
assert.ok(bounded.text.includes('max 8 sources/query'))
assert.ok(!bounded.text.includes('Keep protected payload'), 'a protected line is either complete or absent')
assert.ok(!bounded.text.includes('never omitted'))
const zero = renderMemoryProjection(ledger, { maxTokens: 0 })
assert.equal(zero.text, '')
assert.equal(zero.tokens, 0)
assert.deepEqual(sorted(zero.omittedIds), sorted([critical.id, recent.id, old.id, summary.id]))
assert.deepEqual(zero.omittedProtectedIds, [], 'critical priority alone is never reported as protected')
const tiny = renderMemoryProjection(ledger, { maxTokens: 1 })
assert.equal(tiny.text, '')
assert.deepEqual(tiny.omittedProtectedIds, [])
for (const maxTokens of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
  assert.throws(() => renderMemoryProjection(ledger, { maxTokens }), /non-negative safe integer/)
}
assert.equal(renderMemoryProjection(foldMemoryLedger([]), { maxTokens: 100 }).text, '')

// Select whole lines by protection, relevance and recency, with independently
// measured framing+footer costs rather than mirroring the selection algorithm.
const pinned = observation(`Keep ${'p'.repeat(400)}.`, [0], { relevance: 'low', protected: true, constraintIds: ['c:0:0'], time: 1 })
const ordinary = observation(`Ordinary ${'n'.repeat(400)}`, [2], { relevance: 'high', time: 999 })
const priorityLedger = foldMemoryLedger([user(0, pinned.content), observe(1, 0, [0], [pinned]), source(2), observe(3, 2, [2], [ordinary])])
const priorityFull = renderMemoryProjection(priorityLedger, { maxTokens: 10_000 })
const onePinnedCap = estimateEntryTokens([START, HEADER, lineFor(priorityFull, pinned.id), fullHint(1, 0), END].join('\n'))
assert.ok(priorityFull.tokens > onePinnedCap, 'fixture leaves room for only one complete memory line')
const onePinned = renderMemoryProjection(priorityLedger, { maxTokens: onePinnedCap })
assert.deepEqual(onePinned.observationIds, [pinned.id])
assert.deepEqual(onePinned.omittedIds, [ordinary.id])
assert.deepEqual(onePinned.omittedProtectedIds, [])
assert.equal(lineFor(onePinned, pinned.id), lineFor(priorityFull, pinned.id))
const earlier = observation(`Earlier ${'e'.repeat(400)}`, [0], { relevance: 'high', time: 1 })
const later = observation(`Later ${'l'.repeat(400)}`, [2], { relevance: 'high', time: 999 })
const recencyLedger = foldMemoryLedger([source(0), observe(1, 0, [0], [earlier]), source(2), observe(3, 2, [2], [later])])
const recencyFull = renderMemoryProjection(recencyLedger, { maxTokens: 10_000 })
const oneLaterCap = estimateEntryTokens([START, HEADER, lineFor(recencyFull, later.id), fullHint(1, 0), END].join('\n'))
assert.deepEqual(renderMemoryProjection(recencyLedger, { maxTokens: oneLaterCap }).observationIds, [later.id])
const lowRecent = { ...later, relevance: 'low' }
const relevanceLedger = foldMemoryLedger([source(0), observe(1, 0, [0], [earlier]), source(2), observe(3, 2, [2], [lowRecent])])
const relevanceFull = renderMemoryProjection(relevanceLedger, { maxTokens: 10_000 })
const oneEarlierCap = estimateEntryTokens([START, HEADER, lineFor(relevanceFull, earlier.id), fullHint(1, 0), END].join('\n'))
assert.deepEqual(renderMemoryProjection(relevanceLedger, { maxTokens: oneEarlierCap }).observationIds, [earlier.id])

// Long anchor sets are charged in full; there are no ranges or anchor trimming.
const sourceEvents = Array.from({ length: 120 }, (_, seq) => source(seq))
const longAnchors = observation('Every source was independently delivered.', sourceEvents.map(event => event.seq))
const anchorLedger = foldMemoryLedger([...sourceEvents, observe(120, 119, longAnchors.sourceEventSeqs, [longAnchors])])
const anchorsFull = renderMemoryProjection(anchorLedger, { maxTokens: 10_000 })
const anchorLine = lineFor(anchorsFull, longAnchors.id)
for (let seq = 0; seq < 120; seq += 1) assert.ok(anchorLine.includes(`#${seq}${seq === 119 ? ':' : ' '}`))
assert.ok(!anchorLine.includes('#0-'))
const anchorsBounded = renderMemoryProjection(anchorLedger, { maxTokens: 160 })
assert.deepEqual(anchorsBounded.observationIds, [])
assert.deepEqual(anchorsBounded.omittedIds, [longAnchors.id])
assert.ok(!anchorsBounded.text.includes('#119'), 'the full line is omitted rather than slicing its anchors')

// Only complete owned marker intervals are removed; other sections and bytes survive.
const other = '<!-- dsh-blackhole:forge:start -->\nForge checkpoint\n<!-- dsh-blackhole:forge:end -->'
const outside = `Intro\n${other}\nTail`
assert.equal(stripMemoryProjection(`${outside}\n${complete.text}\n`), `${outside}\n\n`)
assert.equal(stripMemoryProjection(`${complete.text}${outside}${complete.text}`), outside)
assert.equal(stripMemoryProjection(outside), outside)
const legacyMarkers = ['<!-- dsh-blackhole:om:start -->', 'Legacy memory', '<!-- dsh-blackhole:om:end -->'].join('\n')
assert.equal(stripMemoryProjection(legacyMarkers), legacyMarkers, 'v2 owns only v2 marker intervals; it never migrates legacy context')
assert.equal(stripMemoryProjection(`${outside}\n${START}\nunclosed`), `${outside}\n${START}\nunclosed`)
assert.equal(stripMemoryProjection(stripMemoryProjection(`${outside}${complete.text}`)), outside)
let carried = outside
for (let round = 0; round < 40; round += 1) {
  carried = `${stripMemoryProjection(carried).trimEnd()}\n${renderMemoryProjection(ledger, { maxTokens: 200 }).text}`
  assert.equal(carried.split(START).length - 1, 1)
  assert.equal(carried.split(HEADER).length - 1, 1)
  assert.equal(stripMemoryProjection(carried).trimEnd(), outside)
}
const markerContent = observation(`User quoted ${START} and ${END}.`, [0])
const markerLedger = foldMemoryLedger([source(0), observe(1, 0, [0], [markerContent])])
const escaped = renderMemoryProjection(markerLedger, { maxTokens: 10_000 })
assert.equal(escaped.text.split(START).length - 1, 1)
assert.equal(escaped.text.split(END).length - 1, 1)
assert.ok(escaped.text.includes('&lt;!-- dsh-blackhole:om:v2:start --&gt;'))
assert.equal(stripMemoryProjection(`${outside}${escaped.text}`), outside)

// Independent properties over every budget and several source cuts: emitted
// lines are exact full-budget lines, complete IDs partition eligible memory,
// and measured output (including marker+footer overhead) never exceeds the cap.
for (const visible of [undefined, new Set(), new Set([0]), new Set([2, 4]), new Set([0, 2, 4])]) {
  const expectedObservationIds = [critical, recent, old].filter(item => visible === undefined || item.sourceEventSeqs.every(seq => visible.has(seq))).map(item => item.id)
  const reflectionVisible = visible === undefined || [2, 4].every(seq => visible.has(seq))
  const expectedIds = [...expectedObservationIds, ...(reflectionVisible ? [summary.id] : [])]
  const baseline = renderMemoryProjection(ledger, { maxTokens: 10_000, sourceSeqs: visible })
  for (let maxTokens = 0; maxTokens <= 600; maxTokens += 7) {
    const result = renderMemoryProjection(ledger, { maxTokens, sourceSeqs: visible })
    assert.equal(result.tokens, estimateEntryTokens(result.text))
    assert.ok(result.tokens <= maxTokens, `total budget ${maxTokens}`)
    assert.deepEqual(sorted([...result.observationIds, ...result.reflectionIds, ...result.omittedIds]), sorted(expectedIds))
    const independentlyOmittedProtected = [] // All entries in this source-cut matrix are ordinary, including critical.
    assert.deepEqual(result.omittedProtectedIds, independentlyOmittedProtected)
    for (const id of [...result.observationIds, ...result.reflectionIds]) assert.equal(lineFor(result, id), lineFor(baseline, id))
    assert.ok(result.text === '' || (result.text.startsWith(START) && result.text.endsWith(END)))
    if (result.text !== '' && result.omittedIds.length > 0) assert.ok(result.text.includes('recall'))
    assert.deepEqual(result, renderMemoryProjection(ledger, { maxTokens, sourceSeqs: visible }), 'same ledger/cap/cut renders deterministically')
  }
}
console.log('om-projection: PASS (total budgets, full anchors, source cuts, protection/priority/recency, historical supports, owned markers, reference properties)')
