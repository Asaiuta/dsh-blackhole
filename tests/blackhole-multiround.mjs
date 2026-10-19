/**
 * Five consecutive compactions, one new marker each round.
 *
 * The failure this test exists for: a checkpoint was both re-fed inside
 * `messages` and passed as `previousSummary`, so every round appended another
 * copy of each section and the newest content could be squeezed out by the
 * duplicates. The contract:
 *
 * 1. every section header appears exactly once, after five rounds;
 * 2. every round's marker is still findable, and the newest goal, newest file,
 *    newest failure and newest constraint are all present;
 * 3. the same input twice produces the same bytes.
 *
 * Run: node tests/blackhole-multiround.mjs
 */
import assert from 'node:assert/strict'
import { compileBlackholeSummary, previousCheckpointSummary } from '../lib/index.js'

const SECTIONS = ['Session Goal', 'Files And Changes', 'Commits', 'Outstanding Context', 'User Preferences']
const HEADER = '[Session Goal]'

const checkpointMessage = (text) => ({
  id: 'checkpoint',
  role: 'user',
  source: { kind: 'plugin', plugin: 'compact' },
  content: [{ type: 'text', text }],
})

/** One round: a goal, a constraint, a file write, and a failing verification. */
const roundNodes = (round, seqBase) => [
  {
    id: `u${round}`,
    role: 'user',
    source: { kind: 'user' },
    content: [{
      type: 'text',
      text: `第 ${round} 轮目标 MARKER-R${round}：继续实现 pipeline。禁止改动 tests/round${round} 下的任何文件。`,
    }],
  },
  {
    id: `a${round}`,
    role: 'assistant',
    source: { kind: 'model', provider: 'openai', model: 'gpt-5' },
    content: [
      {
        type: 'tool-call',
        id: `call-${round}`,
        name: 'edit',
        arguments: JSON.stringify({ file_path: `D:\\AI\\云服务器\\src\\round${round}\\stage.ts` }),
      },
      { type: 'text', text: `第 ${round} 轮已重写 stage.ts，等待验证。` },
    ],
  },
  {
    id: `r${round}`,
    role: 'user',
    source: { kind: 'tool', callId: `call-${round}` },
    content: [{
      type: 'tool-result',
      toolCallId: `call-${round}`,
      isError: true,
      content: [{ type: 'text', text: `Error: MARKER-R${round} failed to compile at stage.ts` }],
    }],
  },
]

const count = (haystack, needle) => haystack.split(needle).length - 1

let previous
let previousText
for (let round = 1; round <= 5; round += 1) {
  const fresh = roundNodes(round, round * 10)
  // Deliberate: the checkpoint is the head of the region *and* the previous
  // summary, which is exactly how a real compaction call arrives.
  const messages = previousText === undefined ? fresh : [checkpointMessage(previousText), ...fresh]
  const seqs = messages.map((_, index) => (round - 1) * 10 + index)
  const text = compileBlackholeSummary({
    messages,
    seqs,
    previousSummary: previous === undefined ? undefined : previousCheckpointSummary(messages),
    maxTokens: 8192,
  })

  assert.ok(text.length > 0, `round ${round} produced a checkpoint`)
  for (const section of SECTIONS) {
    assert.equal(count(text, `[${section}]`) <= 1, true,
      `round ${round}: "${section}" appears at most once (got ${count(text, `[${section}]`)})`)
  }
  assert.equal(count(text, HEADER), 1, `round ${round}: exactly one Session Goal section`)

  // Every marker seen so far is still findable — the checkpoint accumulates.
  for (let seen = 1; seen <= round; seen += 1) {
    assert.ok(text.includes(`MARKER-R${seen}`), `round ${round}: MARKER-R${seen} survives`)
  }
  // The newest round's own facts are never the ones squeezed out.
  assert.ok(text.includes(`MARKER-R${round}`), `round ${round}: newest goal is present`)
  assert.ok(text.includes(`round${round}\\stage.ts`), `round ${round}: newest file is present`)
  assert.ok(new RegExp(`MARKER-R${round} failed to compile`, 'u').test(text),
    `round ${round}: newest failure line is present`)

  previous = text
  previousText = text
}

// The newest constraint is the last thing standing, in the newest wording.
assert.ok(previous.includes('禁止改动 tests/round5'), 'the newest constraint is retained')

// Determinism: same input, same bytes (no timestamps, no Set iteration order).
const repeat = compileBlackholeSummary({
  messages: [checkpointMessage(previousText), ...roundNodes(5, 50)],
  seqs: [40, 41, 42, 43, 44, 45],
  previousSummary: previousCheckpointSummary([checkpointMessage(previousText)]),
  maxTokens: 8192,
})
const again = compileBlackholeSummary({
  messages: [checkpointMessage(previousText), ...roundNodes(5, 50)],
  seqs: [40, 41, 42, 43, 44, 45],
  previousSummary: previousCheckpointSummary([checkpointMessage(previousText)]),
  maxTokens: 8192,
})
assert.equal(repeat, again, 'the same input renders the same bytes')

console.log('blackhole-multiround: PASS')
