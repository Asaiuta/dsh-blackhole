// The `format: index` checkpoint body.
//
// What is asserted, and why each one is a failure rather than a preference:
//
//  - every tool result gets its own `#seq` row, and that row names the seq of
//    the call behind it (`#12 bash@11 …`): without the call address the model
//    can read the output back but never find out what was run;
//  - every hard-failure line survives verbatim AND carries the seq of the result
//    it came from: a diagnostic with no address cannot be re-read;
//  - a second compaction carries the first checkpoint's rows: without that, every
//    address recorded before the second compaction becomes unreachable;
//  - the budget elision is visible (`#omitted:`), never silent, and the pools
//    are sized to the region so that a big region does not elide at all;
//  - the emitted addresses resolve through the real `recallSession`, and a
//    non-existent address does not.
import assert from 'node:assert/strict'
import {
  DEFAULT_INDEX_OPTIONS, autoIndexOptions, estimateEntryTokens, recallSession, renderIndexCheckpoint,
} from '../lib/index.js'
import { HARD_FAIL } from './eval-census.mjs'
import { buildCodingSession, buildLongSession } from './eval-fixtures.mjs'

// `#12 bash@11 npm test !` — result seq, tool@call seq, argument, flag.
const INDEX_ROW = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*?))?( !)?$/

const rowsOf = (text) => text.split('\n')
  .map((line) => INDEX_ROW.exec(line))
  .filter((match) => match !== null)
  .map((match) => ({
    seq: Number(match[1]),
    tool: match[2],
    callSeq: match[3] === undefined ? undefined : Number(match[3]),
    arg: match[4] ?? '',
    flagged: match[5] === ' !',
  }))

// ── 1. one address per result ───────────────────────────────────────────────

{
  const { nodes } = buildCodingSession()
  const { text, stats } = renderIndexCheckpoint(nodes)
  const results = nodes.filter(({ message }) =>
    message.role === 'tool' || (message.content ?? []).some((block) => block.type === 'tool-result'))
  const rows = rowsOf(text)

  assert.equal(stats.results, results.length, 'every result must be counted')
  assert.equal(rows.length, results.length, `expected one row per result, got ${rows.length}/${results.length}`)
  const seqs = new Set(rows.map((row) => row.seq))
  for (const { seq } of results) {
    assert.ok(seqs.has(seq), `result seq ${seq} has no index row`)
  }
  // No `-1` addresses: an unresolvable seq must be omitted, not written.
  assert.ok(rows.every((row) => Number.isSafeInteger(row.seq) && row.seq > 0), 'index rows must carry a usable seq')
  assert.equal(stats.indexed + stats.elided, rows.length, 'indexed + elided must account for every row')
}

// ── 2. diagnostics stay verbatim and keep their address ─────────────────────

{
  const { nodes } = buildCodingSession()
  const { text, stats } = renderIndexCheckpoint(nodes)
  const failLines = text.split('\n').filter((line) => line.startsWith('F #'))
  assert.ok(failLines.length > 0, 'the fixture contains a failure, so a diagnostic line must exist')

  // Every source hard-failure line must appear, and its row must name the seq of
  // the result it came from.
  for (const { seq, message } of nodes) {
    const body = (message.content ?? []).map((block) => block.text ?? '').join('\n')
    for (const raw of body.split('\n')) {
      const line = raw.trim()
      if (line.length === 0 || !HARD_FAIL.test(line)) continue
      const needle = line.slice(0, 40)
      const match = failLines.find((candidate) => candidate.includes(needle))
      assert.ok(match !== undefined, `hard-failure line "${needle}" was dropped`)
      const owner = /^F #(\d+) /.exec(match)
      assert.ok(owner !== null, `diagnostic line has no parsable seq: ${match}`)
      assert.equal(owner[1], String(seq),
        `diagnostic "${needle}" is attributed to the wrong seq`)
    }
  }
  assert.equal(stats.diagnostics, failLines.length, 'the reported diagnostic count must match the emitted lines')

  // The failure flag is a hint for readback, so the row that carries the failure
  // must be marked, and a row without one must not be.
  const flagged = rowsOf(text).filter((row) => row.flagged)
  assert.ok(flagged.length > 0, 'a result with a hard-failure line must be flagged')
  for (const row of flagged) {
    const node = nodes.find((candidate) => candidate.seq === row.seq)
    const body = (node?.message.content ?? []).map((block) => block.text ?? '').join('\n')
    const hasFail = body.split('\n').some((line) => line.trim().length > 0 && HARD_FAIL.test(line.trim()))
    const isError = node?.message.isError === true || node?.message.content?.[0]?.isError === true
    assert.ok(hasFail || isError, `seq ${row.seq} is flagged but carries no failure`)
  }
}

// ── 3. user instructions are quoted, not summarized ─────────────────────────

{
  const { nodes } = buildCodingSession()
  const { text } = renderIndexCheckpoint(nodes)
  const quoted = text.split('\n').filter((line) => line.startsWith('U '))
  assert.ok(quoted.length > 0, 'user instructions must be quoted')
  // A quoted instruction has to be a substring of something the user actually
  // said — a paraphrase would defeat the point of quoting.
  const userText = nodes
    .filter(({ message }) => message.role === 'user'
      && !(message.content ?? []).some((block) => block.type === 'tool-result'))
    .map(({ message }) => (message.content ?? []).map((block) => block.text ?? '').join(' ').replace(/\s+/g, ' '))
    .join('\n')
  for (const line of quoted) {
    const body = line.replace(/^U(?: \(seq \d+\))?(?: \[(?:goal|constraint|preference|revocation)\])? /, '').trim()
    assert.ok(userText.includes(body.slice(0, 20)), `quoted instruction is not verbatim: ${body.slice(0, 40)}`)
  }
}

// ── 4. a second compaction carries the first index ──────────────────────────

{
  const { nodes } = buildLongSession()
  const head = nodes.slice(0, 20)
  const tail = nodes.slice(20)
  const first = renderIndexCheckpoint(head)
  const firstSeqs = rowsOf(first.text).map((row) => row.seq)
  assert.ok(firstSeqs.length > 0, 'the first region must produce rows')

  // A checkpoint message carrying the first summary is what a second compaction
  // actually sees, plus the new trailing region.
  const second = renderIndexCheckpoint(tail, {}, first.text)
  const secondSeqs = new Set(rowsOf(second.text).map((row) => row.seq))
  for (const seq of firstSeqs) {
    assert.ok(secondSeqs.has(seq), `carried address #${seq} was lost on re-compaction`)
  }
  // Carrying must not duplicate: a row appears once even if both the region and
  // the previous checkpoint mention it.
  const all = rowsOf(second.text).map((row) => row.seq)
  assert.equal(new Set(all).size, all.length, 'a carried row must not be emitted twice')
  assert.ok(second.stats.results > 0, 'the second region still has results of its own')
}

// ── 5. budget elision is visible ────────────────────────────────────────────

{
  const { nodes } = buildLongSession()
  const tight = renderIndexCheckpoint(nodes, { indexBudget: 120, maxTokens: 320 })
  assert.ok(tight.stats.elided > 0, 'a 120-token budget cannot fit the whole index')
  assert.ok(tight.stats.indexed > 0, 'the budget must still admit some rows')
  assert.equal(tight.stats.indexed + tight.stats.elided, tight.stats.results, 'every row is either in or elided')
  assert.ok(tight.text.includes('#omitted:'), 'elision must be visible in the text')
  assert.ok(tight.stats.tokens <= 320, `the checkpoint exceeded its explicit overall cap: ${tight.stats.tokens}`)

  // Widening the budget admits more rows and drops the notice once everything fits.
  const wide = renderIndexCheckpoint(nodes, { indexBudget: 100_000 })
  assert.equal(wide.stats.elided, 0, 'an unbounded budget must not elide')
  assert.ok(!/^#omitted: [1-9]\d* 行结果/m.test(wide.text), 'no result-elision notice when every result fits')
  assert.ok(wide.stats.indexed > tight.stats.indexed, 'a wider budget must admit more rows')
}

// ── 6. the addresses actually resolve ───────────────────────────────────────

{
  const { nodes } = buildCodingSession()
  const { text } = renderIndexCheckpoint(nodes)
  const session = {
    events: nodes.map(({ seq, message }) => ({ seq, message })),
    deriveEventMessage: (event) => event.message,
  }
  const addresses = rowsOf(text).map((row) => row.seq)
  let resolved = 0
  for (const seq of addresses) {
    const response = recallSession(session, { query: `#${seq}`, scope: 'all' })
    const entry = response.entries.find((candidate) => candidate.seq === seq)
    assert.ok(entry !== undefined, `#${seq} was written into the checkpoint but does not resolve`)
    assert.ok(entry.expandedText.length > 0, `#${seq} resolves to an empty body`)
    resolved += 1
  }
  assert.equal(resolved, addresses.length, 'every written address must resolve')

  // The negative control: without it, "100% resolved" could just mean the
  // resolver never refuses anything.
  const ghost = recallSession(session, { query: '#999999', scope: 'all' })
  assert.equal(ghost.entries.length, 0, 'a non-existent address must not resolve')
}

// ── 7. defaults are the measured shape ─────────────────────────────────────

{
  const { text, stats } = renderIndexCheckpoint(buildCodingSession().nodes)
  assert.ok(stats.tokens > 0)
  assert.ok(stats.tokens < estimateEntryTokens(text) + 200,
    'the reported token count must agree with the estimator on the rendered text')
  assert.equal(DEFAULT_INDEX_OPTIONS.indexBudget, 2048)
  assert.ok(DEFAULT_INDEX_OPTIONS.requirementCount >= 5,
    'the ledger cap of 3 measured 1/6 user-turn retention; the index must not inherit it')
}

// ── 7b. a row names the call that produced it ──────────────────────────────

{
  const { nodes } = buildCodingSession()
  const { text } = renderIndexCheckpoint(nodes)
  const session = {
    events: nodes.map(({ seq, message }) => ({ seq, message })),
    deriveEventMessage: (event) => event.message,
  }
  // Which assistant message issued which toolCallId, and with what.
  const calls = new Map()
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type === 'tool-call') calls.set(block.id, { seq, name: block.name, raw: block.arguments })
    }
  }
  const rows = rowsOf(text)
  assert.ok(rows.length > 0)
  for (const row of rows) {
    assert.ok(row.callSeq !== undefined, `#${row.seq} carries no call address: the output is reachable but the command is not`)

    // The call address must land on the assistant message that emitted this
    // result's toolCallId — a wrong seq resolves to *a* message, which is why
    // "it resolves" alone is not the assertion.
    const node = nodes.find((candidate) => candidate.seq === row.seq)
    const toolCallId = node?.message.toolCallId ?? node?.message.content?.[0]?.toolCallId
    const call = toolCallId === undefined ? undefined : calls.get(toolCallId)
    assert.ok(call !== undefined, `#${row.seq} has a toolCallId with no matching call`)
    assert.equal(row.callSeq, call.seq, `#${row.seq} points at #${row.callSeq}, the call is at #${call.seq}`)
    assert.equal(row.tool, call.name, `#${row.seq} names tool ${row.tool}, the call was ${call.name}`)

    // And the readback of that seq must still contain the command/argument.
    const entry = recallSession(session, { query: `#${row.callSeq}`, scope: 'all' })
      .entries.find((candidate) => candidate.seq === row.callSeq)
    assert.ok(entry !== undefined, `call address #${row.callSeq} does not resolve`)
    assert.ok(entry.expandedText.includes(call.name), `call readback for #${row.callSeq} does not name the tool`)
  }
}

// ── 7c. pools are ceilings, so sizing them to the region is free ────────────

{
  const { nodes } = buildCodingSession()
  const fixed = renderIndexCheckpoint(nodes)
  const auto = renderIndexCheckpoint(nodes, autoIndexOptions(nodes))
  // A small region fits inside the default pool, so a bigger pool changes
  // nothing — byte-identical, not merely similar. That is what makes growing
  // the pools the right fix for a large region: it costs nothing elsewhere.
  assert.equal(auto.text, fixed.text,
    'sizing the pools to a region that already fits must not change a single byte')

  // A region that does not fit does lose rows under the default pool. 300
  // results is the shape measured on a real TypeScript session (314 results
  // elided 91 rows under the fixed 2048/768 pools).
  const big = []
  for (let index = 0; index < 300; index += 1) {
    const call = index * 2 + 2
    big.push({ seq: call - 1, message: { role: 'assistant', content: [{ type: 'tool-call', id: `c${index}`, name: 'read', arguments: `{"path":"src/file-${index}.ts"}` }] } })
    big.push({ seq: call, message: { role: 'tool', toolCallId: `c${index}`, content: [{ type: 'text', text: `contents of file ${index}` }] } })
  }
  const tight = renderIndexCheckpoint(big)
  const sized = renderIndexCheckpoint(big, autoIndexOptions(big))
  assert.ok(tight.stats.elided > 0, 'the default pool cannot hold 300 rows — that is the defect being fixed')
  assert.equal(sized.stats.elided, 0, 'pools sized to the region must hold every row')
  assert.equal(sized.stats.results, 300)
  assert.ok(sized.stats.tokens > tight.stats.tokens, 'holding more rows must cost more, not pretend to be free')
}

// ── 7d. the argument names something even when the top level is quiet ──────

{
  const nodes = [
    { seq: 1, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } },
    // `path: ""` means "the working directory". Returning it renders an empty
    // argument and hides `pattern`, which is what the call is about.
    { seq: 2, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'a', name: 'fffind', arguments: '{"cursor":"","path":"","pattern":"README api public interface"}' }] } },
    { seq: 3, message: { role: 'tool', toolCallId: 'a', content: [{ type: 'text', text: 'ok' }] } },
    // No scalar argument at all: the payload is a list of objects. The row must
    // still say which question was asked.
    { seq: 4, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'b', name: 'ask_user_question', arguments: '{"questions":[{"header":"Remote handling","question":"What should happen to the upstream remote?","options":[]}]}' }] } },
    { seq: 5, message: { role: 'tool', toolCallId: 'b', content: [{ type: 'text', text: 'Remote handled' }] } },
    // A malformed call: `edit` arrived with no `path`, so there is nothing to
    // name and the result is an error. The empty argument IS the diagnosis, and
    // the failure line says the rest.
    { seq: 6, message: { role: 'assistant', content: [{ type: 'tool-call', id: 'c', name: 'edit', arguments: '{"edits":[{"oldText":"a","newText":"b"}]}' }] } },
    { seq: 7, message: { role: 'tool', toolCallId: 'c', isError: true, content: [{ type: 'text', text: 'Validation failed for tool "edit":\n  - path: must have required properties path' }] } },
  ]
  const rows = new Map(rowsOf(renderIndexCheckpoint(nodes).text).map((row) => [row.seq, row]))
  assert.equal(rows.get(3)?.arg, 'README api public interface', 'a blank path must not mask the pattern')
  assert.equal(rows.get(5)?.arg, 'Remote handling', 'a list-shaped argument must still name the call')
  assert.equal(rows.get(7)?.arg, '', 'a call with no path has no argument to show')
  assert.equal(rows.get(7)?.flagged, true, 'and it must be flagged as a failure')
}

// ── 8. an app-level failure is still a failure ─────────────────────────────

{
  // The neutral regex knows systemic failures (exit codes, ENOENT, TSxxxx) and
  // nothing else. "Could not find the exact text" is an isError result whose
  // whole diagnosis is its top line, so a regex-only collector drops it — and
  // the failed call becomes invisible in the checkpoint.
  const nodes = [
    { seq: 1, message: { role: 'user', content: [{ type: 'text', text: 'fix the build' }] } },
    {
      seq: 2,
      message: {
        role: 'assistant',
        content: [{ type: 'tool-call', id: 'c1', name: 'edit', arguments: '{"path":"src/a.ts"}' }],
      },
    },
    {
      seq: 3,
      message: {
        role: 'tool',
        toolCallId: 'c1',
        isError: true,
        content: [{ type: 'text', text: 'Could not find the exact text in src/a.ts\nnothing was written' }],
      },
    },
    {
      seq: 4,
      message: {
        role: 'tool',
        toolCallId: 'c2',
        isError: false,
        content: [{ type: 'text', text: 'plain success output with no failure markers' }],
      },
    },
  ]
  const { text, stats } = renderIndexCheckpoint(nodes)
  const fails = text.split('\n').filter((line) => line.startsWith('F #'))
  assert.equal(fails.length, 1, `expected exactly the app-level failure line, got ${JSON.stringify(fails)}`)
  assert.match(fails[0], /^F #3 Could not find the exact text in/, 'the failing result must own the line')
  assert.equal(stats.diagnostics, 1)
  assert.ok(!text.includes('nothing was written'), 'only the diagnosis line is kept, not the whole body')
  assert.ok(rowsOf(text).find((row) => row.seq === 3)?.flagged === true,
    'an isError result must carry the `!` flag so readback knows to look')
}

console.log('index-format: ok')
