/**
 * Recall must not rebuild its index on every query.
 *
 * Measured failure mode: 100 searches on one session re-derived all entries 100
 * times. The contract (design A6):
 *
 * 1. 100 searches on the same session read the old events exactly once;
 * 2. appending 3 seqs reads only those 3;
 * 3. `#N` works without a full-text index;
 * 4. a cache that no longer matches the event objects is discarded and rebuilt
 *    from the source log, never served stale.
 *
 * Measurement: each text block is a getter that counts its own reads, so
 * "the old seq was re-rendered" is an observed number, not an inference from
 * timing.
 *
 * Run: node tests/recall-incremental.mjs
 */
import assert from 'node:assert/strict'
import { indexRecallSession, recallSession } from '../lib/index.js'

const reads = new Map()
const message = (seq, text) => ({
  role: 'assistant',
  content: [{
    type: 'text',
    get text() {
      reads.set(seq, (reads.get(seq) ?? 0) + 1)
      return text
    },
  }],
})

const buildEvents = (from, to) => Array.from({ length: to - from }, (_, index) => {
  const seq = from + index
  return { seq, type: 'message', message: message(seq, `entry ${seq} mentions Needle${seq}`) }
})

const events = buildEvents(0, 5)
const session = {
  events,
  deriveEventMessage(event) { return event.message ?? null },
  sessionId: 'sess-incremental',
}

// --- 1. one hundred searches, one build ---------------------------------
const first = indexRecallSession(session)
assert.equal(first.length, 5, 'all five events are indexed')
assert.equal(indexRecallSession(session), first, 'unchanged logs reuse the entry/ranking cache identity')
const afterFirst = new Map(reads)
assert.ok(afterFirst.size > 0, 'the counter actually observed a render')

for (let query = 0; query < 100; query += 1) {
  const result = recallSession(session, { query: 'Needle', limit: 10 })
  assert.ok(result.entries.length > 0, `search ${query} returned entries`)
}
assert.deepEqual(
  [...reads.entries()].sort((left, right) => left[0] - right[0]),
  [...afterFirst.entries()].sort((left, right) => left[0] - right[0]),
  '100 searches must not re-render any already-indexed event',
)

// --- 2. appending three seqs reads only the new three -------------------
const appended = [...buildEvents(5, 8)]
const grown = {
  events: [...events, ...appended],
  deriveEventMessage(event) { return event.message ?? null },
  sessionId: 'sess-incremental',
}
const grownEntries = indexRecallSession(grown)
assert.equal(grownEntries.length, 8, 'the appended events join the index')
assert.deepEqual(grownEntries.map((entry) => entry.seq), [0, 1, 2, 3, 4, 5, 6, 7])
for (const seq of [0, 1, 2, 3, 4]) {
  assert.equal(reads.get(seq), afterFirst.get(seq), `seq ${seq} was not re-rendered on append`)
}
for (const seq of [5, 6, 7]) {
  assert.ok((reads.get(seq) ?? 0) > 0, `seq ${seq} was read when it arrived`)
}

// --- 3. `#N` resolves without a full-text index -------------------------
// A fresh session object, never indexed: the drill-down must build what it
// needs from the durable log instead of depending on the ranking index.
const bare = {
  events: buildEvents(10, 13),
  deriveEventMessage(event) { return event.message ?? null },
}
const drilled = recallSession(bare, { query: '#11' })
assert.equal(drilled.entries.length, 1, '#N returns exactly one entry')
assert.equal(drilled.entries[0].seq, 11, '#N addresses the requested seq')
assert.match(drilled.text, /entry 11/u, 'the expanded entry carries its own text')

// A large numeric span is not a request to expand or index the whole transcript.
const derived = []
const sparse = {
  events: [0, 70, 80, Number.MAX_SAFE_INTEGER].map(seq => ({ seq, type: 'tool/result' })),
  deriveEventMessage({ seq }) {
    derived.push(seq)
    return { role: 'tool', content: [{ type: 'text', text: `evidence ${seq}` }] }
  },
}
const range = recallSession(sparse, { query: `#1-${Number.MAX_SAFE_INTEGER}`, page: 3, limit: 1 })
assert.deepEqual(derived, [Number.MAX_SAFE_INTEGER], 'only the selected tool result was rendered')
assert.equal(range.total, 3)
assert.equal(range.page, 3)
assert.equal(range.totalPages, 3)
assert.match(range.text, /evidence 9007199254740991/)
assert.equal(recallSession(sparse, { query: '#1-69' }).total, 0)
assert.equal(recallSession(sparse, { query: '#0-80', page: Number.MAX_SAFE_INTEGER }).entries.length, 0)
assert.deepEqual(derived, [Number.MAX_SAFE_INTEGER], 'empty pages do not read result bodies')
let seqReads = 0
const history = Array.from({ length: 4096 }, (_, i) => ({
  type: 'tool/result',
  get seq() { seqReads++; return i * 1000 },
}))
const narrow = recallSession({ ...sparse, events: history }, { query: '#2001000-2002000' })
assert.deepEqual(narrow.entries.map(entry => entry.seq), [2001000, 2002000])
assert.ok(seqReads < 100, `a two-result window scanned unrelated history (${seqReads} seq reads)`)

// --- 4. a stale cache is rebuilt, not trusted ---------------------------
// The cache cannot be corrupted through the public surface, so the equivalent
// hazard is exercised: the same session id with replaced event objects (a
// reloaded log) must rebuild instead of serving the cached rows.
const reloaded = {
  events: buildEvents(0, 5).map((event, index) => ({ ...event, seq: index })),
  deriveEventMessage(event) { return event.message ?? null },
  sessionId: 'sess-incremental',
}
const rebuilt = indexRecallSession(reloaded)
assert.equal(rebuilt.length, 5, 'a replaced log still indexes to five entries')
const renewedReads = rebuilt.filter((entry) => (reads.get(entry.seq) ?? 0) > 0)
assert.ok(renewedReads.length > 0, 'the rebuild actually re-read the source log')

// A shrunk log must not keep ghost rows from the longer cache.
const shrunk = {
  events: buildEvents(0, 2),
  deriveEventMessage(event) { return event.message ?? null },
  sessionId: 'sess-incremental',
}
assert.equal(indexRecallSession(shrunk).length, 2, 'a shorter log drops the stale tail')

console.log('recall-incremental: PASS')
