// Does an address actually give the thing back?
//
// `tests/index-format.mjs` §6 proves the addresses resolve; this proves they
// resolve to the RIGHT result, that the diagnostic survives verbatim, and that
// the call behind it is still identifiable. Every address is checked, not a
// sample: a 1-in-20 sample of 314 addresses can miss a systematic failure.
//
// Checks, per address `#seq` written into the checkpoint:
//   1. resolves        recallSession returns an entry for that exact seq
//   2. same message    the entry's message IS the source node's message object
//   3. body present    the result's own first 200 characters are in the readback
//   4. diagnosis       every `F #seq` line the checkpoint attributes to it is
//                      in the readback verbatim (prefix for >200-char lines)
//   5. call closure    the result's toolCallId survives, and the call that
//                      produced it is uniquely identified by tool + argument
//   6. negative        #0, #999999 and maxSeq+5 are all refused
//
// Run: node tests/recall-verify.mjs
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync } from 'node:fs'
import { sessionFromFile } from './eval-fixtures.mjs'
import { blockText } from './eval-census.mjs'
import { autoIndexOptions, parseCheckpointState, recallSession, renderIndexCheckpoint } from '../lib/index.js'

const ROOT = join(homedir(), '.pi', 'agent', 'sessions')
const pick = (dir, stamp) => {
  const at = join(ROOT, dir)
  const name = readdirSync(at).filter((f) => f.startsWith(stamp) && f.endsWith('.jsonl'))[0]
  return name === undefined ? null : join(at, name)
}

const SET = [
  ['compile-fix · TypeScript', '--D--AI-云服务器--', '2026-08-14T16-16-11-598Z'],
  ['compile-fix · Rust', '--D--AI-audio-engine-core--', '2026-07-26T10-41-20-258Z'],
  ['test-triage · cargo test', '--D--AI-AudioPlayer--', '2026-08-12T07-20-01-690Z'],
  ['multi-file refactor', '--D--AI-new-api--', '2026-07-16T14-01-08-555Z'],
  ['dependency install failure', '--D--AI-云服务器--', '2026-07-27T10-03-29-901Z'],
  ['dsh compaction (original)', '--D--AI-云服务器-dsh-compaction-responses--', '2026-08-15T02-28-37-267Z'],
]

const collapse = (value) => value.replace(/\s+/g, ' ').trim()

const verify = (name, file) => {
  const fixture = sessionFromFile(file)
  if (fixture === null) return null
  const nodes = fixture.nodes
  const bySeq = new Map(nodes.map((node) => [node.seq, node]))
  const text = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
  const rows = parseCheckpointState(text).rows
  // `F #seq <line>` → diagnostics attributed to that seq.
  const failsBySeq = new Map()
  for (const line of text.split('\n')) {
    const m = /^F #(\d+) (.*)$/.exec(line)
    if (m === null) continue
    const list = failsBySeq.get(Number(m[1])) ?? []
    list.push(m[2])
    failsBySeq.set(Number(m[1]), list)
  }

  const session = {
    events: nodes.map(({ seq, message }) => ({ seq, message })),
    deriveEventMessage: (event) => event.message,
  }
  // Call lookup: which assistant message emitted which toolCallId, and with what.
  // Compare against the parsed arguments, not the raw JSON: `call.arguments`
  // escapes every Windows backslash, so a needle taken from the rendered row
  // (`src/a.ts`) never matches the wire form (`src\\a.ts`).
  // Two inputs, two meanings for a backslash. Row text is already unescaped, so
  // there `\` is a path separator. The readback prints tool arguments as raw
  // JSON, so there `\\` is one path separator, `\"` is a quote and `\n` is a
  // newline. Unescape the readback in a SINGLE left-to-right pass: chained
  // passes misread `\\new-api` (a Windows path next to a directory named
  // `new-api`) as a newline whichever order they run in — `\n`-first eats the
  // second backslash and the `n`, `\\`-first hands the later pass a bare `\n`.
  // One pass consumes escapes where they appear and never re-reads its output.
  const unescapeJson = (value) => String(value)
    .replace(/\\(.)/g, (_, ch) => (ch === 'n' || ch === 'r' || ch === 't' ? ' ' : ch === '\\' ? '/' : ch))
  const normalized = (value) => String(value)
    .replace(/\\/g, '/')
    .replace(/["'`]/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
  const callTextOf = (raw) => {
    let parsed
    try { parsed = JSON.parse(raw) } catch { return normalized(String(raw)) }
    return normalized(Object.values(parsed).filter((v) => typeof v === 'string').join(' '))
  }
  const callByToolCallId = new Map()
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type === 'tool-call') {
        callByToolCallId.set(block.id, { seq, name: block.name, text: callTextOf(block.arguments) })
      }
    }
  }

  const stat = {
    rows: rows.length,
    resolved: 0, sameMessage: 0, bodyPresent: 0, emptyBody: 0,
    fails: 0, failsRecovered: 0,
    callIds: 0, callIdClosed: 0, callIdentified: 0, callAddrs: 0, callResolved: 0,
    missingCallSeq: 0, argContiguous: 0,
    failures: [],
  }
  for (const row of rows) {
    const node = bySeq.get(row.seq)
    const response = recallSession(session, { query: `#${row.seq}`, scope: 'all' })
    const entry = response.entries.find((candidate) => candidate.seq === row.seq)
    if (entry === undefined) {
      stat.failures.push(`#${row.seq} did not resolve`)
      continue
    }
    stat.resolved += 1
    const expanded = entry.expandedText
    if (expanded.length === 0) stat.emptyBody += 1

    if (entry.message === node.message) stat.sameMessage += 1
    else stat.failures.push(`#${row.seq} resolved to a different message object`)

    // Body: first 200 characters of the source result must be in the readback.
    const body = collapse(blockText(node.message.content))
    const head = body.slice(0, 200)
    if (head.length === 0 || collapse(expanded).includes(head)) stat.bodyPresent += 1
    else stat.failures.push(`#${row.seq} readback does not contain its own first 200 chars`)

    // Diagnosis: every attributed line, verbatim (prefix for clipped lines).
    for (const line of failsBySeq.get(row.seq) ?? []) {
      stat.fails += 1
      const clipped = line.endsWith('…')
      const needle = clipped ? line.slice(0, -1) : line
      if (collapse(expanded).includes(collapse(needle))) stat.failsRecovered += 1
      else stat.failures.push(`#${row.seq} diagnostic not recoverable: ${line.slice(0, 70)}`)
    }

    // Necessary context: the row carries the seq of the call, so the command
    // that produced this output is reachable from the checkpoint alone.
    const toolCallId = node.message.role === 'tool'
      ? node.message.toolCallId
      : node.message.content?.[0]?.toolCallId
    if (row.callSeq === undefined) {
      stat.missingCallSeq += 1
      stat.failures.push(`#${row.seq} has no call address`)
      continue
    }
    stat.callAddrs += 1
    const callResponse = recallSession(session, { query: `#${row.callSeq}`, scope: 'all' })
    const callEntry = callResponse.entries.find((candidate) => candidate.seq === row.callSeq)
    if (callEntry === undefined) {
      stat.failures.push(`#${row.seq} call address @${row.callSeq} does not resolve`)
      continue
    }
    stat.callResolved += 1
    const callText = normalized(unescapeJson(callEntry.expandedText))
    if (typeof toolCallId === 'string') {
      stat.callIds += 1
      const call = callByToolCallId.get(toolCallId)
      if (call !== undefined && call.name === row.tool && call.seq === row.callSeq) stat.callIdClosed += 1
      else stat.failures.push(`#${row.seq} call address points at the wrong call`)
    }
    // Can the model read the command back? The rendered call line is `* <name> <args>`.
    const named = callText.includes(`* ${row.tool.toLowerCase()}`) || callText.includes(row.tool.toLowerCase())
    // A row clipped at 60 characters ends in `…`; the readback holds the whole
    // argument, so the comparison is against the prefix before the ellipsis.
    const needle = normalized(row.arg).replace(/…$/, '')
    const argTokens = needle.split(' ').filter((part) => part.length > 0)
    const tokensPresent = argTokens.every((part) => callText.includes(part.replace(/^\.\.\.$/, '')))
    if (named && tokensPresent) stat.callIdentified += 1
    else stat.failures.push(`#${row.seq} call readback does not identify what ran: ${row.arg.slice(0, 60)}`)
    if (argTokens.length > 0 && callText.includes(needle)) stat.argContiguous += 1
  }

  // Negative controls: a resolver that never refuses proves nothing.
  const maxSeq = Math.max(...nodes.map((node) => node.seq))
  const negatives = ['#0', '#999999', `#${maxSeq + 5}`].map((query) => ({
    query,
    entries: recallSession(session, { query, scope: 'all' }).entries.length,
  }))
  stat.negatives = negatives
  stat.negativeOk = negatives.every((item) => item.entries === 0)
  return { name, file, stat }
}

const results = []
for (const [name, dir, stamp] of SET) {
  const file = pick(dir, stamp)
  if (file === null) {
    console.log(`(missing ${dir}/${stamp})`)
    continue
  }
  const result = verify(name, file)
  if (result === null) continue
  results.push(result)
  const s = result.stat
  console.log(`\n=== ${name} ===`)
  console.log(`  addresses ${s.rows} | resolved ${s.resolved}/${s.rows} | same message ${s.sameMessage}/${s.rows}`
    + ` | body present ${s.bodyPresent}/${s.rows} | empty body ${s.emptyBody}`)
  console.log(`  diagnostics ${s.failsRecovered}/${s.fails} | call addresses ${s.callResolved}/${s.callAddrs}`
    + ` (missing ${s.missingCallSeq}) | callId closure ${s.callIdClosed}/${s.callIds}`
    + ` | call readable from @call ${s.callIdentified}/${s.callAddrs}`
    + ` | arg contiguous ${s.argContiguous}/${s.callAddrs}`
    + ` | negative controls ${s.negativeOk ? 'refused' : 'LEAKED'}`
    + ` (${s.negatives.map((n) => `${n.query}→${n.entries}`).join(', ')})`)
  for (const failure of s.failures.slice(0, 5)) console.log(`    ! ${failure}`)
  if (s.failures.length > 5) console.log(`    ! ... and ${s.failures.length - 5} more`)
}

const totals = results.reduce((acc, { stat }) => {
  acc.rows += stat.rows; acc.resolved += stat.resolved; acc.same += stat.sameMessage
  acc.body += stat.bodyPresent; acc.empty += stat.emptyBody
  acc.fails += stat.fails; acc.failsOk += stat.failsRecovered
  acc.calls += stat.callIds; acc.closed += stat.callIdClosed; acc.ident += stat.callIdentified
  acc.callAddrs += stat.callAddrs; acc.callResolved += stat.callResolved
  acc.contig += stat.argContiguous; acc.missing += stat.missingCallSeq
  acc.failures += stat.failures.length; acc.negativeOk &&= stat.negativeOk
  return acc
}, { rows: 0, resolved: 0, same: 0, body: 0, empty: 0, fails: 0, failsOk: 0, calls: 0, closed: 0, ident: 0, callAddrs: 0, callResolved: 0, contig: 0, missing: 0, failures: 0, negativeOk: true })

console.log('\n=== all sessions ===')
console.log(`  addresses ${totals.rows} | resolved ${totals.resolved} | same message ${totals.same}`
  + ` | body present ${totals.body} | diagnostics ${totals.failsOk}/${totals.fails}`)
console.log(`  call addresses ${totals.callResolved}/${totals.callAddrs} | callId closure ${totals.closed}/${totals.calls}`
  + ` | call readable ${totals.ident}/${totals.callAddrs} | arg contiguous ${totals.contig}/${totals.callAddrs}`
  + ` | mismatches ${totals.failures}`)

// ── page ───────────────────────────────────────────────────────────────────
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const pct = (hit, total) => (total === 0 ? '—' : `${hit}/${total}`)
const rowsHtml = results.map(({ name, stat: s }) => `<tr>
  <td>${esc(name)}</td>
  <td class="n">${s.rows}</td>
  <td class="n">${pct(s.resolved, s.rows)}</td>
  <td class="n">${pct(s.sameMessage, s.rows)}</td>
  <td class="n">${pct(s.bodyPresent, s.rows)}</td>
  <td class="n">${pct(s.failsRecovered, s.fails)}</td>
  <td class="n">${pct(s.callResolved, s.callAddrs)}</td>
  <td class="n">${pct(s.callIdClosed, s.callIds)}</td>
  <td class="n">${pct(s.callIdentified, s.callAddrs)}</td>
  <td class="n">${s.negativeOk ? '拒绝' : 'LEAK'}</td>
</tr>`).join('')

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>地址回查实测</title>
<style>
  :root { color-scheme: light; }
  body { margin: 32px auto; max-width: 1040px; padding: 0 20px;
    font: 14px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 4px; font-weight: 650; }
  .sub { color: #6a737d; font-size: 12.5px; margin: 0 0 22px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 7px 8px; border-bottom: 1px solid #eaeef2; text-align: left; white-space: nowrap; }
  th { font-weight: 600; color: #57606a; font-size: 11.5px; border-bottom: 1px solid #d0d7de; }
  td.n, th.n { text-align: right; }
  tfoot td { font-weight: 650; border-top: 1px solid #d0d7de; }
  code { font: 12px/1.4 ui-monospace, Consolas, monospace; background: #f6f8fa; padding: 1px 4px; border-radius: 3px; }
</style></head><body>
<h1>地址回查实测</h1>
<p class="sub">检查点里写出的<b>每一个</b>地址都用真实 <code>recallSession</code> 取回并逐项比对，
不是抽样。生成于 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}</p>
<table><thead><tr><th>session</th><th class="n">地址</th><th class="n">可解析</th>
<th class="n">同一条消息</th><th class="n">正文命中</th><th class="n">诊断逐字</th>
<th class="n">调用地址可解析</th><th class="n">callId 闭环</th><th class="n">调用可读回</th>
<th class="n">负对照</th></tr></thead>
<tbody>${rowsHtml}</tbody>
<tfoot><tr><td>合计</td><td class="n">${totals.rows}</td>
<td class="n">${pct(totals.resolved, totals.rows)}</td><td class="n">${pct(totals.same, totals.rows)}</td>
<td class="n">${pct(totals.body, totals.rows)}</td><td class="n">${pct(totals.failsOk, totals.fails)}</td>
<td class="n">${pct(totals.callResolved, totals.callAddrs)}</td>
<td class="n">${pct(totals.closed, totals.calls)}</td><td class="n">${pct(totals.ident, totals.callAddrs)}</td>
<td class="n">${totals.negativeOk ? '拒绝' : 'LEAK'}</td></tr></tfoot></table>
</body></html>`

const outPath = process.env.DSH_RECALL_REPORT ?? fileURLToPath(new URL('../../artifacts/zero-llm-recall.html', import.meta.url))
mkdirSync(fileURLToPath(new URL('../../artifacts', import.meta.url)), { recursive: true })
writeFileSync(outPath, html)
console.log(`\nwrote ${outPath}`)
if (results.length !== SET.length || totals.failures > 0 || !totals.negativeOk || totals.rows === 0) process.exitCode = 1
