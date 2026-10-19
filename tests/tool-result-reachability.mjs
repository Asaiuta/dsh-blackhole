/**
 * Every tool result must be reachable from the checkpoint.
 *
 * "The original log still exists" is not a navigation proof: the model has no
 * implicit full-text index, so a result with no seq path in the rendered
 * checkpoint is unreadable. Four shapes are covered, all taken from the
 * design's A5 acceptance list:
 *
 * 1. a call and its result separated by 100 unrelated messages;
 * 2. the call row dropped by the per-turn tool cap;
 * 3. the same call repeated, one success and one failure;
 * 4. a result body larger than the tool-error cap.
 *
 * Every result seq must appear either as `-> result M` on a surviving call line
 * or as a standalone `* result M` row, and a `from seq K` back-pointer must name
 * a real assistant call.
 *
 * Run: node tests/tool-result-reachability.mjs
 */
import assert from 'node:assert/strict'
import { compileInstantRegion, DEFAULT_INSTANT_OPTIONS, joinInstantEntries } from '../lib/index.js'

const opts = { ...DEFAULT_INSTANT_OPTIONS }

const assistantText = (seq, text) => ({
  seq, message: { id: `a${seq}`, role: 'assistant', content: [{ type: 'text', text }] },
})
const call = (seq, id, name, args) => ({
  seq, message: {
    id: `c${seq}`, role: 'assistant',
    content: [{ type: 'tool-call', id, name, arguments: JSON.stringify(args) }],
  },
})
const result = (seq, id, text, isError = false) => ({
  seq, message: {
    id: `r${seq}`, role: 'user', source: { kind: 'tool', callId: id },
    content: [{ type: 'tool-result', toolCallId: id, isError, content: [{ type: 'text', text }] }],
  },
})

/** A result is reachable if its seq appears in a pointer of either shape. */
const reachable = (text, seq) =>
  new RegExp(`-> result ${seq}\\b`, 'u').test(text) || new RegExp(`^\\* result ${seq}\\b`, 'mu').test(text)

const resultSeqsOf = (nodes) => nodes
  .filter((node) => node.message.content[0]?.type === 'tool-result')
  .map((node) => node.seq)

// --- 1. call and result 100 messages apart --------------------------------
const farNodes = [call(0, 'far', 'read', { path: 'src/parser.ts' })]
for (let index = 1; index <= 100; index += 1) {
  farNodes.push(assistantText(index, `step ${index}: unrelated progress note`))
}
farNodes.push(result(101, 'far', 'const parser = broken;'))
const far = compileInstantRegion(farNodes, opts, Number.MAX_SAFE_INTEGER)
const farText = joinInstantEntries(far.entries)
assert.ok(farText.includes('-> result 101'), 'a distant result keeps the call-side pointer')
assert.ok(farText.includes('* result 101'), 'and gets its own recallable row')
assert.ok(/from seq 0\b/u.test(farText), 'the standalone row points back at the call')

// --- 2. the call row is dropped by the per-turn cap ----------------------
// The cap is per assistant message (one source seq), so the fixture has to be
// a single message carrying more calls than the limit — that is the shape a
// real agentic turn has, and the shape that used to lose pointers.
const cappedNodes = [{
  seq: 100,
  message: {
    id: 'batch', role: 'assistant',
    content: Array.from({ length: 12 }, (_, index) => ({
      type: 'tool-call', id: `c${index}`, name: 'grep', arguments: JSON.stringify({ pattern: `needle${index}` }),
    })),
  },
}]
for (let index = 0; index < 12; index += 1) {
  cappedNodes.push(result(200 + index, `c${index}`, `result body ${index}`))
}
// One assistant message carries at most `toolsPerTurn` rows; force the tail.
const capped = compileInstantRegion(cappedNodes, { ...opts, toolsPerTurn: 2 }, Number.MAX_SAFE_INTEGER)
const cappedText = joinInstantEntries(capped.entries)
for (const seq of resultSeqsOf(cappedNodes)) {
  assert.ok(reachable(cappedText, seq), `result ${seq} stays reachable after the tool cap`)
}
assert.ok(capped.stats.elidedToolRows > 0, 'the fixture actually forced an elision')
assert.ok(/earlier tool-call entries omitted/u.test(cappedText), 'the elision is annotated at the seq')

// --- 3. same call twice: one success, one failure ------------------------
const mixedNodes = [
  call(0, 'dup', 'bash', { command: 'npm test' }),
  result(1, 'dup', 'all tests passed'),
  call(2, 'dup', 'bash', { command: 'npm test' }),
  result(3, 'dup', 'Error: 1 failing test', true),
]
const mixed = compileInstantRegion(mixedNodes, opts, Number.MAX_SAFE_INTEGER)
const mixedText = joinInstantEntries(mixed.entries)
assert.ok(reachable(mixedText, 1), 'the successful duplicate is still addressable')
assert.ok(reachable(mixedText, 3), 'the failed duplicate is still addressable')
assert.ok(/\[tool_error\]/u.test(mixedText), 'the failure body itself survives')
assert.ok(/x2/u.test(mixedText), 'the repeated call collapses into one row with a multiplier')

// --- 4. a result body larger than the tool-error cap ---------------------
const hugeBody = `Error: cannot compile. ${'frame '.repeat(400)}TAIL_MARKER`
const hugeNodes = [call(0, 'big', 'bash', { command: 'cargo build' }), result(1, 'big', hugeBody, true)]
const huge = compileInstantRegion(hugeNodes, { ...opts, toolErrorChars: 150 }, Number.MAX_SAFE_INTEGER)
const hugeText = joinInstantEntries(huge.entries)
assert.ok(reachable(hugeText, 1), 'an oversized result is still reachable')
const errorLine = hugeText.split('\n').find((line) => line.startsWith('[tool_error]'))
assert.ok(errorLine !== undefined && errorLine.length < 400, `the body is cut, not dumped: ${errorLine?.length}`)
assert.ok(!hugeText.includes('TAIL_MARKER'), 'the cut is real')
assert.ok(/\bseq 1\b/u.test(errorLine), 'the cut row keeps its seq')

// --- 5. pointers survive a tight budget ---------------------------------
// Pointers are mandatory in the selector: losing them silently would make the
// checkpoint lie about what is readable.
const tight = compileInstantRegion(farNodes, opts, 400)
const tightText = joinInstantEntries(tight.entries)
assert.ok(reachable(tightText, 101), 'the pointer outlives the transcript rows it served')
assert.ok(tight.capped, 'the fixture actually hit the cap')

console.log('tool-result-reachability: PASS')
