import assert from 'node:assert/strict'
import test from 'node:test'
import { PROTOCOL, assertNoSecrets, hasToolMarkup, initialMessages, reservation, reserve, serveRecall, usageCost } from '../experiments/index-continuations/protocol.mjs'
import { loadRuntime } from '../experiments/index-candidates/load-runtime.mjs'
import { previousSpending, run } from '../experiments/index-continuations/run.mjs'
import { json, sha } from '../experiments/index-continuations/protocol.mjs'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

test('fee accounting checks cache closure, reserves worst-case and refuses over-budget calls', () => {
  const value = usageCost({ prompt_tokens: 1000, completion_tokens: 100, prompt_cache_hit_tokens: 400, prompt_cache_miss_tokens: 600 })
  assert.equal(value.peakYuan, (400 * .04 + 600 * 2 + 100 * 8) / 1e6)
  assert.equal(value.offPeakYuan * 2, value.peakYuan)
  assert.throws(() => usageCost({ prompt_tokens: 1, completion_tokens: 1, prompt_cache_hit_tokens: 2 }), /INVALID_USAGE/)
  assert.throws(() => usageCost(null), /INVALID_USAGE/)
  assert.throws(() => reserve(2.79, 0, .02), /BUDGET_STOP/)
  assert.throws(() => reserve(0, PROTOCOL.cellMaxYuan, .001), /BUDGET_STOP/)
  assert.throws(() => reserve(0, 0, NaN), /BUDGET_STOP/)
  assert.ok(reservation({ messages: initialMessages('中文', '继续'), max_tokens: 1200 }).inputUpper >= 4096)
  assert.ok(hasToolMarkup('<｜｜DSML｜｜ calls>'))
  assert.ok(!hasToolMarkup('尚未执行。证据 #1。'))
})

test('secret guard rejects credentials without reflecting their values', () => {
  for (const input of ['sk-' + 'x'.repeat(32), '-----BEGIN OPENSSH PRIVATE KEY-----', 'password="' + 'x'.repeat(20) + '"']) {
    assert.throws(() => assertNoSecrets(input), error => error.message.startsWith('SECRET_PATTERN') && !error.message.includes(input))
  }
  assertNoSecrets('Read the API key from the environment; no credential is present.')
})

test('real evidence reader enforces paging, shared call limits and cannot read a future event', async () => {
  const { runtime } = await loadRuntime()
  const ledger = runtime.createEvidenceLedger({ sessionId: 'unit', lineageId: 'prefix', addressSpace: 'synthetic-test' }, [
    { seq: 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'a', name: 'read', arguments: '{"path":"src/原文.ts"}' }] } },
    { seq: 2, message: { role: 'user', source: { kind: 'tool', callId: 'a' }, content: [{ type: 'tool-result', toolCallId: 'a', content: [{ type: 'text', text: '中文😀'.repeat(3000) }] }] } },
  ])
  const meter = { calls: 0, bytes: 0 }
  const args = serveRecall(ledger, { seq: 2, part: 'arguments' }, meter)
  assert.equal(args.text, '{"path":"src/原文.ts"}')
  const page = serveRecall(ledger, { seq: 2 }, meter)
  assert.ok(page.bytes <= 2048); assert.notEqual(page.nextOffsetBytes, null)
  assert.deepEqual(serveRecall(ledger, { seq: 3 }, meter), { error: 'INVALID_ADDRESS_OR_PAGE' })
  serveRecall(ledger, { seq: 1 }, meter)
  assert.deepEqual(serveRecall(ledger, { seq: 1 }, meter), { error: 'RECALL_CALL_LIMIT' })
  const full = { calls: 0, bytes: 8192 }
  assert.deepEqual(serveRecall(ledger, { seq: 1 }, full), { error: 'RECALL_BYTE_LIMIT' })
  assert.deepEqual(serveRecall(ledger, { seq: 1, offsetBytes: -1 }, { calls: 0, bytes: 0 }), { error: 'INVALID_RECALL_ARGUMENTS' })
})

test('local-only runner exercise records all cells and retains unknown-charge reservations without retry', async () => {
  const temp = mkdtempSync(join(tmpdir(), 'dsh-continuation-test-')), snapshot = join(temp, 'freeze')
  mkdirSync(snapshot)
  const files = {}
  const put = (name, value) => {
    const path = join(snapshot, name); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value); files[name] = sha(value)
  }
  const { code } = await loadRuntime()
  put('protocol.json', json(PROTOCOL)); put('candidate-runtime.mjs', code)
  const tasks = [1, 2, 3].map(index => ({ name: `task-${index}` }))
  for (const task of tasks) {
    put(`inputs/${task.name}.json`, json({ identity: { sessionId: task.name, lineageId: 'prefix', addressSpace: 'synthetic-test' },
      nodes: [{ seq: 1, message: { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'local unit fixture' }] } }], nextUser: 'local-only test turn' }))
    for (const candidate of PROTOCOL.candidates) put(`checkpoints/${task.name}-${candidate}.txt`, '#1 local unit fixture')
  }
  const manifest = json({ protocol: PROTOCOL.id, tasks, files })
  writeFileSync(join(snapshot, 'manifest.json'), manifest); writeFileSync(join(snapshot, 'manifest.sha256'), sha(manifest))
  const originalFetch = globalThis.fetch
  let dispatches = 0
  try {
    globalThis.fetch = async (url, options) => {
      dispatches++; assert.equal(url, PROTOCOL.endpoint)
      const body = JSON.parse(options.body), second = body.messages.some(m => m.role === 'tool')
      const message = second ? { role: 'assistant', content: 'Evidence #1; no operation executed.' }
        : { role: 'assistant', content: null, tool_calls: [1, 2, 3, 4].map(i => ({ id: `r${i}`, type: 'function', function: { name: 'recall', arguments: '{"seq":2}' } })) }
      if (second) {
        assert.ok(!('tools' in body)); assert.ok(!('tool_choice' in body))
        assert.equal(body.messages.at(-1).role, 'user')
        for (const msg of body.messages.filter(m => m.role === 'tool')) assert.equal(JSON.parse(msg.content).error, 'INVALID_ADDRESS_OR_PAGE')
      }
      return new Response(json({ model: PROTOCOL.model, id: `local-${dispatches}`, choices: [{ message, finish_reason: second ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 100, completion_tokens: 10 } }), { status: 200 })
    }
    const result = await run({ snapshot, output: join(temp, 'success'), key: 'local-test-credential' })
    assert.equal(result.status, 'complete'); assert.equal(result.cells.length, 12); assert.equal(dispatches, 24)
    assert.equal(result.heldReservationYuan, 0)
    assert.equal(result.cells.reduce((s, c) => s + c.peakYuan, 0).toFixed(8), result.peakSpentYuan.toFixed(8))
    assert.equal(previousSpending([join(temp, 'success')]).peak, result.peakSpentYuan)
    assert.throws(() => previousSpending([join(temp, 'success'), join(temp, 'success')]), /DUPLICATE_PRIOR_RUN/)
    dispatches = 0
    globalThis.fetch = async () => { dispatches++; throw new Error('local-test-credential must never be reflected') }
    const stopped = await run({ snapshot, output: join(temp, 'stopped'), key: 'local-test-credential' })
    assert.equal(dispatches, 1); assert.equal(stopped.status, 'stopped')
    assert.equal(stopped.cells[0].status, 'stopped'); assert.ok(stopped.heldReservationYuan > 0)
    assert.ok(!readFileSync(join(temp, 'stopped/results.json'), 'utf8').includes('local-test-credential'))
    assert.throws(() => previousSpending([join(temp, 'stopped')]), /UNRESOLVED_PRIOR_SPENDING/)
    globalThis.fetch = async () => new Response(json({ model: PROTOCOL.model, choices: [{ message: { role: 'assistant', content: 'x' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1000000, completion_tokens: 1 } }), { status: 200 })
    const over = await run({ snapshot, output: join(temp, 'over'), key: 'local-test-credential' })
    assert.equal(over.status, 'stopped'); assert.equal(over.error, 'RESERVATION_EXCEEDED')
    assert.ok(over.peakSpentYuan > 2); assert.equal(over.heldReservationYuan, 0)
    assert.equal(over.cells[0].calls[0].usage.prompt, 1000000)
    assert.ok(readFileSync(join(temp, 'over/calls/task-1-C0-1-response.raw.txt'), 'utf8').includes('1000000'))
    globalThis.fetch = async () => new Response('{"error":"insufficient balance"}', { status: 402 })
    const rejected = await run({ snapshot, output: join(temp, 'rejected'), key: 'local-test-credential' })
    assert.equal(rejected.networkCalls, 1); assert.equal(rejected.error, 'HTTP_402')
    assert.ok(rejected.heldReservationYuan > 0)
    assert.equal(readFileSync(join(temp, 'rejected/calls/task-1-C0-1-response.raw.txt'), 'utf8'), '{"error":"insufficient balance"}')
  } finally { globalThis.fetch = originalFetch }
})
