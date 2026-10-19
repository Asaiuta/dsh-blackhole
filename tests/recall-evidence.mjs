// Regressions exposed by the real-session official-API pilot. No network calls.
import assert from 'node:assert/strict'
import { createRecallTool, indexRecallSession, recallSession } from '../lib/index.js'

const sessionOf = messages => ({
  events: messages.map((message, seq) => ({ seq, message })),
  deriveEventMessage: event => event.message,
})
const text = value => ({ role: 'assistant', content: [{ type: 'text', text: value }] })

// Punctuation in model names, file names and prose must not enable regex.
const model = sessionOf([text('使用 deepseek-v4.1-flash-coding，网关仍不可用。'), text('另一个无关任务。')])
assert.deepEqual(recallSession(model, { query: '免费网关 deepseek-v4.1-flash-coding 模型调用' }).entries.map(e => e.seq), [0])
const ordinary = sessionOf([text('alpha then beta'), text('beta before alpha')])
assert.equal(recallSession(ordinary, { query: 'alpha.*beta' }).total, 2)
assert.deepEqual(recallSession(ordinary, { query: '/alpha.*beta/' }).entries.map(e => e.seq), [0])
assert.deepEqual(recallSession(ordinary, { query: '/ALPHA.*BETA/g' }).entries.map(e => e.seq), [0])
assert.deepEqual(recallSession(ordinary, { query: '/ALPHA.*BETA/g' }).entries.map(e => e.seq), [0])

// Search ranking already sees this suffix; now its evidence is visible too.
const tail = 'collector fixed: ledger size 2,004 -> 2,175; failure denominator 58 -> 76.'
const source = `${'无关开头😀。'.repeat(700)}\n${tail}`
const long = sessionOf([text(source)])
const entry = indexRecallSession(long)[0]
assert.doesNotMatch(entry.text, /2,175/)
const hit = recallSession(long, { query: 'collector', limit: 1 })
assert.match(hit.text, /2,004 -> 2,175/)
assert.match(hit.text, /58 -> 76/)
assert.match(hit.text, /partial excerpts, use #0 or expand/)
assert.equal(hit.entries[0], entry, 'query-specific excerpts must not replace cached entries')
assert.doesNotMatch(entry.text, /2,175/, 'query-specific text must not mutate cached previews')
assert.match(recallSession(long, { query: '/collector.*denominator/' }).text, /2,175/)
const full = recallSession(long, { query: '#0' })
assert.ok(full.text.includes(source))
assert.doesNotMatch(full.text, /\[transcript matches/)
assert.doesNotMatch(recallSession(long, { query: 'collector', expand: [0] }).text, /\[transcript matches/)
assert.equal(recallSession(long, { query: 'collector', scope: 'all' }).text.includes('\ufffd'), false)
const chinese = sessionOf([text(`${'背景说明。'.repeat(160)}这是免费网关的模型调用说明。`)])
const chineseHit = recallSession(chinese, { query: '免费网关' })
assert.equal(chineseHit.total, 1)
assert.match(chineseHit.text, /这是免费网关的模型调用说明/)
assert.match(chineseHit.text, /\[transcript matches/)

// Read snippets from the cached, redacted transcript; never reread the source.
let reads = 0
const cached = sessionOf([{ role: 'assistant', content: [{ type: 'text', get text() { reads++; return source } }] }])
recallSession(cached, { query: 'collector' })
const firstReads = reads
for (let i = 0; i < 20; i++) assert.match(recallSession(cached, { query: 'denominator' }).text, /58 -> 76/)
assert.equal(reads, firstReads)

// File search owns file-body snippets; transcript excerpts use only redacted args.
const body = `FILE_BODY_NOT_TRANSCRIPT\n${'hidden body '.repeat(200)}TailFileNeedle\n${'more body '.repeat(200)}`
const files = sessionOf([{ role: 'assistant', content: [{ type: 'tool-call', name: 'Write', arguments: { path: 'src/generated.ts', content: body } }] }])
const fileHit = recallSession(files, { query: 'TailFileNeedle' })
assert.equal(fileHit.total, 1)
assert.doesNotMatch(fileHit.text, /\[transcript matches/)
assert.doesNotMatch(fileHit.text, /FILE_BODY_NOT_TRANSCRIPT/)
assert.equal(fileHit.text.includes(body), false)
assert.doesNotMatch(recallSession(files, { query: 'TailFileNeedle', mode: 'file' }).text, /\[transcript matches/)
assert.equal(recallSession({ ...long, lineageSeqs: [] }, { query: 'collector' }).total, 0)
for (const name of ['Write', 'Edit']) {
  const mixed = sessionOf([{ role: 'assistant', content: [{ type: 'tool-call', name, arguments: {
    file_path: 'src/mixed.ts', content: 'standard body', padding: 'x'.repeat(700),
    file_body: 'FILE_BODY_SECRET markerTail', provider_edits: [{ body: 'NESTED_BODY_SECRET' }],
    path: { malformed: 'PATH_OBJECT_SECRET' },
  } }] }])
  const indexed = indexRecallSession(mixed)[0]
  assert.doesNotMatch(indexed.searchText, /FILE_BODY_SECRET|NESTED_BODY_SECRET|PATH_OBJECT_SECRET/)
  assert.equal(recallSession(mixed, { query: 'markerTail' }).total, 0)
  assert.doesNotMatch(recallSession(mixed, { query: '#0' }).text, /FILE_BODY_SECRET|NESTED_BODY_SECRET|PATH_OBJECT_SECRET/)
  assert.match(recallSession(mixed, { query: '#0:src/mixed.ts' }).text, /standard body/)
}

// Returned excerpts remain bounded even for many results and long Unicode lines.
const many = sessionOf(Array.from({ length: 100 }, () => text(`${'😀'.repeat(300)} collector ${'证据'.repeat(1000)}`)))
const bounded = recallSession(many, { query: 'collector', limit: 100 })
assert.ok(Buffer.byteLength(bounded.text) <= 50 * 1024)
assert.match(bounded.text, /truncated at 50KB/)
assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(bounded.text))
assert.match(createRecallTool(() => model).parameters.query.description, /\/pattern\/i/)
console.log('recall-evidence: PASS (literal queries, hit context, redaction, cache, expansion, lineage and byte cap)')
