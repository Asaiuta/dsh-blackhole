import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { withCompactionServices } from './compaction-context.mjs'
import {
  autoIndexOptions, DEFAULT_LEDGER_OPTIONS, DEFAULT_INSTANT_OPTIONS, estimateEntryTokens,
  parseCheckpointState, recallSession, renderIndexCheckpoint, renderLedger, renderPreview, RoutingCompactionEngine,
} from '../lib/index.js'

const user = (seq, text) => ({ seq, message: { id: `u${seq}`, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text }] } })
const pair = (seq, path, failed = false) => [
  { seq, message: { id: `a${seq}`, role: 'assistant', content: [{ type: 'tool-call', id: `c${seq}`, name: 'read', arguments: JSON.stringify({ path }) }] } },
  { seq: seq + 1, message: { id: `r${seq}`, role: 'tool', toolCallId: `c${seq}`, isError: failed, content: [{ type: 'text', text: failed ? `Error: failure-${seq}` : `body-${seq}` }] } },
]
const render = (nodes, previous) => renderIndexCheckpoint(nodes, autoIndexOptions(nodes, previous), previous)
const firstNodes = [user(1, '必须用中文回答。'), ...pair(2, '/old/root/a.ts', true), ...pair(4, '/old/root/b.ts'), ...pair(6, '/old/root/c.ts')]
let checkpoint = render(firstNodes).text
const all = [...firstNodes]
for (let round = 1; round <= 5; round++) {
  const nodes = [user(round * 100, `继续任务 ${round}`), ...pair(round * 100 + 1, `/new/root/${round}.ts`)]
  all.push(...nodes)
  checkpoint = render(nodes, checkpoint).text
  const state = parseCheckpointState(checkpoint)
  assert.equal(state.rows.length, 3 + round)
  assert.equal(state.rows.find((row) => row.seq === 3).arg, '/old/root/a.ts')
  assert.equal(state.rows.find((row) => row.seq === 3).callSeq, 2)
  assert.ok(state.diagnostics.some((item) => item.seq === 3 && item.line === 'Error: failure-2'))
  assert.ok(state.requirements.some((item) => item.kind === 'constraint' && item.sourceSeq === 1 && item.text.includes('中文')))
}
const session = { events: all.map(({ seq, message }) => ({ seq, message })), deriveEventMessage: (event) => event.message }
for (const row of parseCheckpointState(checkpoint).rows) {
  assert.equal(recallSession(session, { query: `#${row.seq}`, scope: 'all' }).entries[0].seq, row.seq)
  assert.equal(recallSession(session, { query: `#${row.callSeq}`, scope: 'all' }).entries[0].seq, row.callSeq)
}

// The previous region is part of the budget, including blank-argument rows.
const many = Array.from({ length: 300 }, (_, index) => pair(index * 2 + 1000, `/root/file-${index}.ts`)).flat()
const large = render(many)
const appended = render(pair(2000, '/root/new.ts'), large.text)
assert.equal(appended.stats.results, 301)
assert.equal(appended.stats.indexed, 301)
assert.equal(appended.stats.elided, 0)
assert.equal(parseCheckpointState('#12 read@11\n#13 bash@11  !').rows.length, 2)

// Root compression never rewrites commands; file paths with spaces round-trip.
const mixed = [
  ...pair(10, 'C:\\Users\\dev user\\repo\\alpha.ts'),
  ...pair(12, 'C:\\Users\\dev user\\repo\\beta.ts'),
  ...pair(14, 'C:\\Users\\dev user\\repo\\gamma.ts'),
  ...pair(16, '/bin/first.ts'), ...pair(18, '/bin/second.ts'), ...pair(20, '/bin/third.ts'),
  ...pair(30, 'src/main.ts'), ...pair(32, 'src/other.ts'), ...pair(34, 'src/third.ts'), ...pair(36, '.trellis/workflow.md'),
  ...pair(40, 'R:relative.ts'), ...pair(42, 'R:\\other\\file.ts'), ...pair(44, '/path/literal !'),
  ...pair(46, 'C:\\Users\\dev user\\repo\\literal !'),
]
const shell = pair(22, '/bin/ls -l')
shell[0].message.content[0].name = 'bash'
shell[0].message.content[0].arguments = JSON.stringify({ command: '/bin/ls -l' })
mixed.push(...shell)
let mixedText = render(mixed).text
for (let round = 0; round < 3; round++) mixedText = render([], mixedText).text
const mixedState = parseCheckpointState(mixedText)
assert.equal(mixedState.rows.find((row) => row.seq === 11).arg, 'C:\\Users\\dev user\\repo\\alpha.ts')
assert.equal(mixedState.rows.find((row) => row.seq === 23).arg, '/bin/ls -l')
assert.equal(mixedState.rows.find((row) => row.seq === 31).arg, 'src/main.ts')
assert.equal(mixedState.rows.find((row) => row.seq === 37).arg, '.trellis/workflow.md')
assert.equal(mixedState.rows.find((row) => row.seq === 41).arg, 'R:relative.ts')
assert.equal(mixedState.rows.find((row) => row.seq === 43).arg, 'R:\\other\\file.ts')
assert.equal(mixedState.rows.find((row) => row.seq === 45).arg, '/path/literal !')
assert.equal(mixedState.rows.find((row) => row.seq === 45).flagged, false)
assert.equal(mixedState.rows.find((row) => row.seq === 47).arg, 'C:\\Users\\dev user\\repo\\literal !')
assert.equal(mixedState.rows.find((row) => row.seq === 47).flagged, false)
const legacyShell = parseCheckpointState('R /repo/\n#2 bash@1 script.sh\n#4 bash@3 ./script.sh\n#6 read@5 file.ts')
assert.equal(legacyShell.rows[0].arg, 'script.sh')
assert.equal(legacyShell.rows[1].arg, './script.sh')
assert.equal(legacyShell.rows[2].arg, '/repo/file.ts')
const invalid = parseCheckpointState('#0 read@1 foo.ts\n#2 read@9007199254740992 foo.ts\nF #0 Error: bad\nF#9007199254740992 Error: bad\nU (seq 0) [constraint] invalid')
assert.equal(invalid.rows.length + invalid.diagnostics.length + invalid.facts.length + invalid.requirements.length, 0)

// Mandatory constraints survive both the old count limit and the per-entry cap.
const rules = Array.from({ length: 40 }, (_, index) => user(index + 1, `必须保留约束编号${index + 1}，禁止修改模块${index + 1}。`))
assert.equal(render(rules).stats.requirements, 40)
const zeroGoals = renderIndexCheckpoint([user(1, '继续任务'), user(2, '必须保留约束。')], { requirementCount: 0 })
assert.equal(parseCheckpointState(zeroGoals.text).requirements.filter(item => item.kind === 'goal').length, 0)
assert.ok(zeroGoals.text.includes('必须保留约束'))
assert.equal(autoIndexOptions([user(1, '继续任务')], undefined, { requirementCount: 0 }).requirementCount, 0)
const long = user(100, `必须保留这些要求：${'界面细节需要逐项复核，'.repeat(25)}禁止发送上游请求。`)
assert.ok(render([long]).text.includes('禁止发送上游请求'))
assert.throws(() => renderIndexCheckpoint([long], { ...autoIndexOptions([long]), maxTokens: 60 }), { code: 'CONSTRAINT_BUDGET_EXCEEDED' })
assert.throws(() => renderIndexCheckpoint([long], { requirementBudget: 10 }), { code: 'CONSTRAINT_BUDGET_EXCEEDED' })

// Revocations retain their seq and kind, including overlapping input regions.
const old = render([user(1, '禁止修改公共接口。'), user(2, '必须用中文回答。')])
const revoke = user(3, '撤销“禁止修改公共接口”的限制。')
const newer = render([revoke], old.text)
const overlap = render([user(1, '禁止修改公共接口。'), revoke, user(4, '继续')], newer.text)
assert.ok(!parseCheckpointState(overlap.text).requirements.some((item) => item.kind === 'constraint' && item.text.includes('公共接口')))
assert.ok(overlap.text.includes('必须用中文回答'))
assert.ok(overlap.text.includes('[revocation]'))

// Elision is bounded, visible, ascending, and persists into the next checkpoint.
const tight = renderIndexCheckpoint(many, { indexBudget: 120, maxTokens: 240 })
assert.ok(tight.stats.elided > 0)
assert.ok(tight.stats.tokens <= 240)
assert.ok(tight.text.includes('#omitted:'))
for (const m of tight.text.matchAll(/seqs (\d+)-(\d+)/g)) assert.ok(Number(m[1]) <= Number(m[2]))
assert.ok(render([], tight.text).text.includes('#omitted:'))

// Every ledger carry preserves the original source address and active rules.
let ledger = renderLedger(firstNodes, DEFAULT_LEDGER_OPTIONS).text
for (let round = 0; round < 5; round++) {
  ledger = renderLedger([user(round + 100, `继续 ${round}`)], DEFAULT_LEDGER_OPTIONS, ledger).text
  assert.match(ledger, /^F#3 Error: failure-2$/m)
  assert.ok(ledger.includes('必须用中文回答'))
}
assert.equal(parseCheckpointState(renderLedger(rules, DEFAULT_LEDGER_OPTIONS).text).requirements.length, 40)
assert.ok(renderLedger([long], DEFAULT_LEDGER_OPTIONS).text.includes('禁止发送上游请求'))
assert.throws(() => renderLedger([long], { ...DEFAULT_LEDGER_OPTIONS, maxTokens: 60 }), { code: 'CONSTRAINT_BUDGET_EXCEEDED' })
const boundedLedger = renderLedger([user(1, '必须保留 [goal] 标签并禁止上游请求。'), ...many], { ...DEFAULT_LEDGER_OPTIONS, ledgerBudget: 4000, maxTokens: 220 })
assert.ok(estimateEntryTokens(boundedLedger.text) <= 220)
assert.ok(boundedLedger.text.includes('禁止上游请求'))
assert.match(boundedLedger.text, /#omitted:/)
assert.ok(boundedLedger.stats.elided > 0)
assert.equal(boundedLedger.stats.paths, parseCheckpointState(boundedLedger.text).facts.filter(f => f.kind === 'P').length)
assert.match(renderLedger([], DEFAULT_LEDGER_OPTIONS, boundedLedger.text).text, /#omitted:/)

// The real local route passes the superseded checkpoint among the input nodes.
// Its content must not be re-extracted with the checkpoint's own seq.
const ledgerNodes = [
  { seq: 12, message: { role: 'tool', content: [{ type: 'text', text: 'read /repo/original.ts; done\nError: original failure' }] } },
  { seq: 14, message: { role: 'assistant', content: [{ type: 'text', text: '结论：失败分母从 52 条变成 76 条，因此必须继续阻止进入生产环境。' }] } },
]
const ledgerOptions = { ...DEFAULT_LEDGER_OPTIONS, kBudget: 800 }
let carriedLedger = renderLedger(ledgerNodes, ledgerOptions).text
const initialK = parseCheckpointState(carriedLedger).facts.filter((fact) => fact.kind === 'K')
assert.ok(initialK.length > 0)
for (let round = 0; round < 4; round++) {
  const checkpointNode = { seq: 100 + round, message: { role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: carriedLedger }] } }
  carriedLedger = renderLedger([checkpointNode], ledgerOptions, carriedLedger).text
  assert.match(carriedLedger, /^P#12 \/repo\/original.ts$/m)
  assert.match(carriedLedger, /^F#12 Error: original failure$/m)
  assert.deepEqual(parseCheckpointState(carriedLedger).facts.filter((fact) => fact.kind === 'K'), initialK)
}
const repeatedPath = renderLedger([{ seq: 99, message: ledgerNodes[0].message }], ledgerOptions, carriedLedger).text
assert.match(repeatedPath, /^P#12 \/repo\/original.ts$/m)

// A manually selected local engine carries the old checkpoint forward.
const dir = await mkdtemp(join(tmpdir(), 'blackhole-candidate-'))
try {
  const ctx = withCompactionServices(new Context())
  for (const level of ['info', 'warn', 'debug', 'error']) ctx.logger[level] = () => {}
  const engine = new RoutingCompactionEngine(ctx, { auto: false, format: 'index', stateDir: dir, endpoints: [], indexBudget: 60 })
  engine.modeController.setMode('index')
  const priorMessage = { id: 'checkpoint', role: 'user', source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: large.text }] }
  const trailing = pair(2000, '/root/new.ts')
  trailing[1].message.content[0].text = 'fresh output '.repeat(1000)
  const events = [...many, { seq: 1900, message: priorMessage }, ...trailing]
  const agent = { id: 'candidate', options: {}, session: { id: 'candidate', events: events.map(({ seq, message }) => ({ seq, message })), deriveEventMessage: (event) => event.message } }
  const result = await engine.summarize({ system: '', tools: [], messages: [priorMessage, ...trailing.map((node) => node.message)] }, agent)
  assert.equal(parseCheckpointState(result.summary[0].text).rows.length, 301)
  assert.ok(estimateEntryTokens(result.summary[0].text) <= 8192)
} finally { await rm(dir, { recursive: true, force: true }) }

const preview = renderPreview({ instant: DEFAULT_INSTANT_OPTIONS, ledger: DEFAULT_LEDGER_OPTIONS, capFor: () => 8192 })
assert.deepEqual(Object.keys(preview.sides), ['blackhole', 'ledger', 'index'])
assert.match(preview.sides.index.text, /^#\d+ \S+@\d+/m)
console.log('checkpoint-state: PASS (five rounds, 301 carried results, constraints, revocation, budgets, recall, engine, preview)')
