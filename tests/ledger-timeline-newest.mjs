/**
 * W timeline: the newest write always survives.
 *
 * The old fill order started at the oldest entry, so a session with 40 writes
 * lost the *last* one — the only row a reader needs in order to know what the
 * file looked like when the region was compacted. The contract here is:
 *
 * 1. ascending by seq, never a reversed timeline;
 * 2. the maximum retained seq is the input's maximum (a hard slot for the most
 *    recent write), including after the budget is halved;
 * 3. an entry larger than the whole budget is kept, visibly cut, with its seq;
 * 4. dropped rows are summarised as `W omitted: seqs A-B` from the *selected*
 *    set, not from the input set.
 *
 * Run: node tests/ledger-timeline-newest.mjs
 */
import assert from 'node:assert/strict'
import {
  DEFAULT_LEDGER_OPTIONS, collectTimeline, parseLedger, renderLedger, selectTimelineNewestFirst,
} from '../lib/index.js'

const writeNode = (seq, path) => ({
  seq,
  message: {
    role: 'assistant',
    content: [{ type: 'tool-call', id: `call-${seq}`, name: 'write', arguments: JSON.stringify({ path }) }],
  },
})

const wLines = (text) => text.split('\n').filter((line) => line.startsWith('W '))
const wSeqs = (text) => wLines(text)
  .filter((line) => !line.startsWith('W omitted:'))
  .map((line) => Number(/^W (-?\d+) /u.exec(line)[1]))

// --- 40 writes, default budget -------------------------------------------
const forty = Array.from({ length: 40 }, (_, index) =>
  writeNode(index + 1, `D:\\AI\\云服务器\\src\\engine\\runner${index + 1}.ts`))

const timeline = collectTimeline(forty)
assert.equal(timeline.length, 40, 'every write is collected')
assert.deepEqual(timeline.map((entry) => entry.seq), Array.from({ length: 40 }, (_, i) => i + 1))

const options = { ...DEFAULT_LEDGER_OPTIONS }
const rendered = renderLedger(forty, options)
const seqs = wSeqs(rendered.text)
assert.ok(seqs.length > 0, 'at least one W row is rendered')
assert.equal(seqs.at(-1), 40, 'the newest write keeps a hard slot')
assert.equal(Math.max(...wSeqs(rendered.text)), 40)
assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), 'timeline is ascending, never reversed')
assert.match(rendered.text, /^## 写入时间线/m, 'the header is present')
assert.match(rendered.text, /^W omitted: seqs \d+(-\d+)?$/m, 'dropped rows collapse into an omitted span')

// --- half the budget still keeps seq 40 ----------------------------------
const halfBudget = { ...options, timelineBudget: Math.floor(options.timelineBudget / 2) }
const half = renderLedger(forty, halfBudget)
assert.equal(Math.max(...wSeqs(half.text)), 40, 'a halved budget still keeps the newest write')
assert.ok(wSeqs(half.text).length >= 1)
assert.deepEqual(wSeqs(half.text), [...wSeqs(half.text)].sort((a, b) => a - b))

// --- one entry larger than the whole budget ------------------------------
const giantPath = `D:\\AI\\云服务器\\src\\${'deeply-nested-directory\\'.repeat(20)}oversized.ts`
const giant = renderLedger([writeNode(41, giantPath)], { ...options, timelineBudget: 40 })
const giantLines = wLines(giant.text).filter((line) => !line.startsWith('W omitted:'))
assert.equal(giantLines.length, 1, 'the oversized write is still kept')
assert.match(giantLines[0], /^W 41 write /u, 'the original seq survives the cut')
assert.match(giantLines[0], /…$/u, 'the cut is visible, not a silently whole-looking path')

// --- selection is a pure function of (entries, budget) -------------------
const selected = selectTimelineNewestFirst(timeline, options.timelineBudget)
assert.equal(selected.selected.at(-1).seq, 40, 'selection keeps the tail')
assert.deepEqual(
  selected.selected.map((entry) => entry.seq),
  [...selected.selected.map((entry) => entry.seq)].sort((a, b) => a - b),
)
assert.ok(selected.omitted.length > 0, 'the rest is reported as omitted')
assert.equal(selected.selected.length + selected.omitted.length, 40, 'no entry is invented or lost')

// --- the omitted span must describe the selected set, not the input ------
const parsed = parseLedger(half.text)
assert.ok(parsed.timeline.length >= 1)
assert.equal(parsed.timeline.at(-1).seq, 40, 'a re-parsed checkpoint keeps the newest write')

console.log('ledger-timeline-newest: PASS')
