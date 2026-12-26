/**
 * Multi-round carry of the default `blackhole` checkpoint.
 *
 * A 12-round simulation of the old renderer spent 50% of the checkpoint on
 * `* result N` rows, 10% on one `Omitted source` line, used 64% of its cap and
 * kept the user's instruction from 1 of 12 rounds. The contract here:
 *
 * 1. a standalone `* result M` row yields when a selected call row already
 *    carries `-> result M`, and stays when that row cannot be afforded;
 * 2. re-parsing a checkpoint keeps history out of `[Outstanding Context]`;
 * 3. every tool result stays reachable: `-> result M`, `* result M`, or an
 *    omitted range;
 * 4. the omission notice stays a few ranges long across rounds;
 * 5. the first goal and a Chinese constraint survive many rounds, and a later
 *    revocation closes the constraint;
 * 6. the engine judges shrinkage against the whole replaced region, so a small
 *    region compacted right after a large one is not rejected.
 *
 * Run: node tests/blackhole-carry.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { withCompactionServices } from './compaction-context.mjs'
import {
  compileBlackholeSummary, compileInstantRegion, DEFAULT_INSTANT_OPTIONS, estimateEntryTokens,
  previousCheckpointSummary, RoutingCompactionEngine, selectBudget,
} from '../lib/index.js'

// --- 1. fallback routes in the selector ----------------------------------
const candidate = (id, cost, extra = {}) => ({
  id, kind: 'history', text: id, cost, priority: 1, gain: 1, mandatory: false,
  dependsOn: [], sourceSeqs: [], coverage: [], ...extra,
})
const pointer = candidate('pointer', 10, { kind: 'pointer', mandatory: true, coveredBy: ['row'] })
const covered = selectBudget([pointer, candidate('row', 20), candidate('filler', 10)], 40)
const coveredIds = covered.selected.map((item) => item.id)
assert.ok(coveredIds.includes('row'), 'the carrier row is selected')
assert.ok(!coveredIds.includes('pointer'), 'the redundant pointer yields')
assert.ok(coveredIds.includes('filler'), 'and its cost goes to optional content')
const uncovered = selectBudget([pointer, candidate('row', 50)], 40)
assert.deepEqual(uncovered.selected.map((item) => item.id), ['pointer'], 'an unaffordable carrier leaves the pointer in place')

// --- multi-round fixture ---------------------------------------------------
let nextSeq = 1
const user = (text) => ({ seq: nextSeq++, message: { id: `u${nextSeq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const round = (index, instruction, tools = 30) => {
  const nodes = [user(instruction)]
  for (let call = 0; call < tools; call += 1) {
    const id = `c${index}-${call}`
    nodes.push({ seq: nextSeq++, message: { id: `a${id}`, role: 'assistant', content: [
      { type: 'tool-call', id, name: 'bash', arguments: JSON.stringify({ command: `npm test -- --grep r${index}c${call}` }) },
    ] } })
    nodes.push({ seq: nextSeq++, message: { id: `r${id}`, role: 'tool', toolCallId: id, isError: call % 9 === 0,
      content: [{ type: 'text', text: 'line\n'.repeat(120) }] } })
  }
  return nodes
}
const compile = (nodes, previous, maxTokens) => {
  const fresh = nodes.filter((node) => node.message.source?.kind !== 'compact-checkpoint')
  const compiled = compileInstantRegion(fresh, DEFAULT_INSTANT_OPTIONS, Number.MAX_SAFE_INTEGER)
  return compileBlackholeSummary({
    messages: fresh.map((node) => node.message),
    seqs: fresh.map((node) => node.seq),
    previousSummary: previous,
    briefEntries: compiled.entries,
    maxTokens,
  })
}
const checkpointNode = (text) => ({ seq: nextSeq++, message: { id: `cp${nextSeq}`, role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text }] } })
const sectionBody = (text, title) => {
  const start = text.indexOf(`[${title}]\n`)
  if (start < 0) return ''
  const rest = text.slice(start + title.length + 3)
  return rest.split('\n\n---\n\n')[0]
}
const omittedRanges = (text) => {
  const line = text.split('\n').find((value) => value.startsWith('Omitted source:')) ?? ''
  return [...line.matchAll(/seqs? (\d+)(?:-(\d+))?/g)].map((m) => [Number(m[1]), Number(m[2] ?? m[1])])
}

const LIMIT = 2500
const instructions = [
  '修复构建脚本。不要改公共接口。GOAL-ORIGINAL',
  ...Array.from({ length: 8 }, (_, index) => `第 ${index + 2} 轮：继续排查失败的用例 R${index + 2}`),
]
let previous
let text
const allResultSeqs = []
for (const [index, instruction] of instructions.entries()) {
  const nodes = round(index, instruction)
  for (const node of nodes) if (node.message.role === 'tool') allResultSeqs.push(node.seq)
  const messages = previous === undefined ? nodes : [checkpointNode(previous), ...nodes]
  text = compile(messages, previousCheckpointSummary(messages.map((node) => node.message)), LIMIT)
  assert.ok(estimateEntryTokens(text) <= LIMIT, `round ${index + 1} stays inside the cap`)

  // 1. no redundant fallback row
  for (const match of text.matchAll(/^\* result (\d+)\b/gmu)) {
    assert.ok(!text.includes(`-> result ${match[1]}`), `round ${index + 1}: * result ${match[1]} duplicates its call row`)
  }
  // 2. history does not leak into Outstanding Context
  const outstanding = sectionBody(text, 'Outstanding Context')
  assert.ok(!/^\* /mu.test(outstanding), `round ${index + 1}: a tool row was absorbed into Outstanding Context`)
  // 3. reachability
  const ranges = omittedRanges(text)
  for (const seq of allResultSeqs) {
    const reachable = text.includes(`-> result ${seq}`)
      || new RegExp(`^\\* result ${seq}\\b`, 'mu').test(text)
      || ranges.some(([start, end]) => seq >= start && seq <= end)
    assert.ok(reachable, `round ${index + 1}: result ${seq} has no route`)
  }
  // 4. the omission notice stays short
  assert.ok(ranges.length <= 6, `round ${index + 1}: ${ranges.length} omission ranges`)
  previous = text
}
// 5. the original goal and the Chinese constraint survive nine rounds
assert.ok(sectionBody(text, 'Session Goal').includes('GOAL-ORIGINAL'), 'the first goal is pinned')
assert.match(sectionBody(text, 'User Preferences'), /不要改公共接口/u, 'the Chinese constraint is still active')

// ... and a revocation in a later round closes it
const revoke = round(99, '现在可以改公共接口了，继续。', 2)
const revokedMessages = [checkpointNode(previous), ...revoke]
const revoked = compile(revokedMessages, previousCheckpointSummary(revokedMessages.map((node) => node.message)), LIMIT)
assert.doesNotMatch(sectionBody(revoked, 'User Preferences'), /不要改公共接口/u, 'the revoked constraint is gone')

// a constraint repeated every round collapses to its newest seq
let repeated
for (let index = 0; index < 4; index += 1) {
  const nodes = round(200 + index, '保持中文回复。', 1)
  const messages = repeated === undefined ? nodes : [checkpointNode(repeated), ...nodes]
  repeated = compile(messages, previousCheckpointSummary(messages.map((node) => node.message)), LIMIT)
}
assert.equal(sectionBody(repeated, 'User Preferences').split('\n').filter((line) => line.includes('保持中文回复')).length, 1,
  'an identical constraint is recorded once')

// --- 6. engine shrink check against the whole region ---------------------
const big = round(300, 'big region', 150)
const small = round(301, 'small region', 12)
const session = {
  id: 'sess-carry',
  events: [],
  deriveEventMessage(event) { return event.message ?? null },
  requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
}
const record = (nodes) => { for (const node of nodes) session.events.push({ seq: node.seq, type: 'message', message: node.message }) }
const recordGoal = (id, phase, objective) => session.events.push({
  seq: nextSeq++, type: 'goal/change', data: { goal: { id, phase, objective } },
})
const dir = await mkdtemp(join(tmpdir(), 'dsh-blackhole-carry-'))
const ctx = withCompactionServices(new Context())
for (const level of ['info', 'warn', 'debug', 'error']) ctx.logger[level] = () => {}
const engine = new RoutingCompactionEngine(ctx, { auto: false, endpoints: [], stateDir: dir })
engine.modeController.setMode('blackhole')
const agent = { id: 'sess-carry', options: {}, session }
record(big)
recordGoal('goal-old', 'active', 'GOAL-OLD: establish the initial theorem.')
const first = await engine.summarize({ system: 'sys', tools: [], messages: big.map((node) => node.message) }, agent)
const carried = checkpointNode(first.summary[0].text)
recordGoal('goal-old', 'complete', 'GOAL-OLD: establish the initial theorem.')
recordGoal('goal-new', 'active', 'GOAL-NEW: verify the production persistence path.')
record([carried, ...small])
const second = await engine.summarize({ system: 'sys', tools: [], messages: [carried, ...small].map((node) => node.message) }, agent)
await rm(dir, { recursive: true, force: true })
assert.equal(second.provider, 'instant', 'a small region after a large checkpoint still compacts')
assert.ok(second.summary[0].text.includes('small region'), 'with the fresh content')
const secondGoal = sectionBody(second.summary[0].text, 'Session Goal')
assert.match(secondGoal, /GOAL-NEW/u, 'the durable active goal replaces the previous goal')
assert.doesNotMatch(secondGoal, /GOAL-OLD/u, 'completed goal text does not remain active')
assert.match(second.summary[0].text, /\[previous goal\] GOAL-OLD/u, 'the old goal remains optional, searchable history')

console.log('blackhole-carry: PASS')
