/**
 * Three questions about readback, answered with the real transcript.
 *
 * 1. Can `ledger`'s deep-diagnostic retention be combined with `instant`'s
 *    addressability?  The earlier experiment showed the two are not a package
 *    deal: `instant` spends 5,710 tok on pointers and 7,725 on prose, while
 *    `ledger iso` keeps 14/14 hard-failure lines for 6,525 tok but leaves 125
 *    results unreachable.  If an index row is cheap enough, a checkpoint can
 *    carry BOTH a stable address per result and the diagnostics verbatim,
 *    without copying any tool output into context.
 *
 * 2. How many of the blind results actually matter?  Counting 125 blind results
 *    treats "a directory listing" and "a failed typecheck" as one lost thing.
 *    This layers them by result kind and reports, per kind, how much output a
 *    replay would cost against how many hard-failure lines live inside.
 *
 * 3. Does readback actually work?  Not "are addresses emitted" — this calls the
 *    real `recallSession` with `#N` for every address the new format writes, and
 *    checks resolution, type, drill-down, callId closure, and whether the
 *    original diagnostic text can be recovered from what comes back.
 *
 * Run: node tests/experiment-index-plus-diagnostics.mjs
 */
import {
  DEFAULT_LEDGER_OPTIONS, compressBash, DEFAULT_TOOL_KEY_FIELDS,
  estimateEntryTokens, estimateMessagesTokens, parseToolArguments, pickToolKeyArg,
  recallSession, renderLedger,
} from '../lib/index.js'
import {
  HARD_FAIL, SEQ_REFS, blockText, hashedRefsOf, isResultMessage, refsOf, resultCallId, sourceCensus, toFirstClass,
} from './eval-census.mjs'
import { buildCodingSession, buildLongSession, buildRealSession } from './eval-fixtures.mjs'

// ── shared source model ─────────────────────────────────────────────────────

/**
 * One record per tool result: the address it would get, how much a replay would
 * cost, and what the ledger's own classifier would call its kind.
 */
const resultsOf = (nodes) => {
  const nameByCallId = new Map()
  const argsByCallId = new Map()
  const callSeqByCallId = new Map()
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type !== 'tool-call') continue
      nameByCallId.set(block.id, block.name)
      argsByCallId.set(block.id, block.arguments)
      callSeqByCallId.set(block.id, seq)
    }
  }
  const out = []
  for (const { seq, message } of nodes) {
    if (!isResultMessage(message)) continue
    const callId = message.role === 'tool' ? message.toolCallId : message.content?.[0]?.toolCallId
    const name = nameByCallId.get(callId) ?? 'tool'
    const parsed = parseToolArguments(argsByCallId.get(callId))
    const rawCommand = parsed !== null && typeof parsed.command === 'string' ? parsed.command : undefined
    // `pickToolKeyArg('bash', …)` returns the command itself (bash's key field IS
    // command), so taking it as a path made every shell row look like a path and
    // get "shortened" by path rules. A command is a command.
    const keyArg = pickToolKeyArg(name, parsed, DEFAULT_TOOL_KEY_FIELDS)
    let path = rawCommand === undefined && keyArg !== undefined
      ? keyArg.replace(/[\r\n\t]+/g, ' ').trim()
      : undefined
    if (path === undefined && rawCommand === undefined && parsed !== null && typeof parsed === 'object') {
      // Tools outside the key-field table (web_fetch, ls, fffind): the first
      // string argument is the only thing that tells two rows apart.
      const first = Object.values(parsed).find((value) => typeof value === 'string' && value.length > 0)
      if (first !== undefined) path = first.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80)
    }
    const text = blockText(message.content)
    const hard = text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0 && HARD_FAIL.test(line))
    out.push({
      seq,
      callId,
      callSeq: callSeqByCallId.get(callId),
      name,
      path,
      command: rawCommand === undefined ? undefined : compressBash(rawCommand, 100),
      tok: estimateEntryTokens(text),
      hard,
      isError: message.isError === true || message.content?.[0]?.isError === true,
    })
  }
  return out
}

/** Coarse kind, from the tool name first and the command text second. */
const kindOf = (result) => {
  if (result.name === 'read') return 'file-read'
  if (result.name === 'web_fetch') return 'network'
  if (result.name === 'edit' || result.name === 'write') return 'write'
  if (result.name === 'ls' || result.name === 'fffind' || result.name === 'grep') return 'list/search'
  const command = (result.command ?? '').toLowerCase()
  if (/tsc|build|--noemit|node build/.test(command)) return 'compile/build'
  if (/test|smoke|bench|eval-/.test(command)) return 'test'
  if (/^git /.test(command) || / git /.test(command)) return 'git'
  return 'shell-other'
}

/**
 * Short one-row argument. The row has to identify a result without restating it,
 * and the two halves have different jobs:
 *   path     names an entity, so it must stay recognisable → `full` keeps the
 *            whole relative path, `tail` keeps the last two segments
 *   command  says what ran; the exact flags are in readback → `head` keeps two
 *            words, `full` keeps the compressed command
 */
const tailSegments = (value, count) => {
  const parts = value.split(/[/\\]/).filter((part) => part.length > 0)
  return parts.slice(-count).join('/')
}
const shortArg = (result, prefix, style) => {
  if (result.path !== undefined) {
    const relative = prefix !== undefined && result.path.startsWith(prefix)
      ? result.path.slice(prefix.length)
      : result.path
    return style.path === 'tail' ? tailSegments(relative, 2) : relative
  }
  if (result.command !== undefined) {
    return style.command === 'head' ? result.command.split(/\s+/).slice(0, 2).join(' ') : result.command
  }
  return ''
}

/** The absolute prefix most path rows share; one root line pays for itself. */
const dominantPrefix = (results) => {
  const counts = new Map()
  for (const result of results) {
    if (result.path === undefined) continue
    const cut = Math.max(result.path.lastIndexOf('/'), result.path.lastIndexOf('\\'))
    if (cut <= 0) continue
    const prefix = result.path.slice(0, cut + 1)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let best
  for (const [prefix, count] of counts) {
    if (count < 3) continue
    if (best === undefined || count * prefix.length > best.count * best.prefix.length) best = { prefix, count }
  }
  return best?.prefix
}

// ── part 1: index + diagnostics ─────────────────────────────────────────────

/**
 * The proposed shape. One row per result — no tool output copied — plus the
 * hard-failure lines verbatim and the user's own instructions.
 *
 *   ## 结果索引
 *   #92 tsc src/hybrid.ts !
 *   ...
 *   ## 诊断
 *   F #92 src/hybrid.ts(95,19): error TS2304: ...
 *   ## 用户要求
 *   U ...
 *
 * `!` marks a result that carries a hard-failure line: the model can spend a
 * readback on that one row instead of guessing which of 152 rows to open.
 */
const renderIndexFormat = (nodes, results, { relative, flagFailures, style, parts }) => {
  const include = { fails: true, requirements: true, ...parts }
  const prefix = relative ? dominantPrefix(results) : undefined
  const lines = ['## 结果索引（`#seq` 可用 recall 取回原文）']
  if (prefix !== undefined) lines.push(`R ${prefix}`)
  for (const result of results) {
    const arg = shortArg(result, prefix, style)
    const mark = flagFailures && result.hard.length > 0 ? ' !' : ''
    lines.push(`#${result.seq} ${result.name} ${arg}${mark}`.replace(/\s+$/, ''))
  }
  if (include.fails) {
    const fails = results.flatMap((result) => result.hard.map((line) => `F #${result.seq} ${line.slice(0, 200)}`))
    if (fails.length > 0) lines.push('', '## 诊断（逐字，`#seq` 可回查原始输出）', ...fails)
  }
  // Every user turn, not the last three: nine turns of instruction cost ~200 tok,
  // and `slice(-3)` is what held the ledger at 1/6 user-turn retention.
  if (include.requirements) {
    const requirements = collectRequirements(nodes)
    if (requirements.length > 0) lines.push('', '## 用户要求（逐字）', ...requirements)
  }
  return lines.join('\n')
}

/** User instructions, same rule the ledger uses: first sentence plus rule-bearing ones. */
const collectRequirements = (nodes) => {
  const RULE = /不要|禁止|不得|必须|只能|只允许|仅允许|用中文|不改|保持|请|帮我|能否|能不能|看看|开始|继续|don't|do not|never|must|only|please/i
  const out = []
  for (const { message } of nodes) {
    if (message.role !== 'user') continue
    if ((message.content ?? []).some((block) => block.type === 'tool-result')) continue
    if (message.source?.kind === 'compact-checkpoint') continue
    const text = blockText(message.content).replace(/\s+/g, ' ').trim()
    // Punctuation-only fragments are splitter debris, not instructions.
    if (!/[\p{L}\p{N}]/u.test(text)) continue
    const sentences = text.split(/(?<=[。！？.?])\s*/).filter((part) => part.trim().length > 0)
    const first = sentences[0]?.trim()
    if (first !== undefined && first.length > 0) out.push(`U ${first.slice(0, 160)}`)
    for (const sentence of sentences.slice(1)) {
      if (RULE.test(sentence)) out.push(`U ${sentence.trim().slice(0, 160)}`)
    }
  }
  return [...new Set(out)]
}

/** Grades a rendered text with the shared census: size, addresses, recall. */
const grade = (label, text, nodes, results, census, shadow) => {
  const seqRefs = refsOf(text, SEQ_REFS)
  const hashRefs = hashedRefsOf(text)
  let pointed = 0
  for (const result of results) {
    if (seqRefs.has(result.seq) || hashRefs.has(result.seq)) pointed += 1
  }
  const flat = text.replace(/\s+/g, ' ')
  const keptEntities = ['user', 'assistant', 'toolArgs', 'toolResult']
    .reduce((sum, key) => sum + [...census.files[key]].filter((entity) => text.includes(entity)).length, 0)
  return {
    label,
    tokens: estimateEntryTokens(text),
    ratio: estimateEntryTokens(text) / shadow,
    pointed,
    total: results.length,
    hard: `${census.hardFails.filter((line) => flat.includes(line)).length}/${census.hardFails.length}`,
    users: `${census.userTurns.filter((marker) => flat.includes(marker)).length}/${census.userTurns.length}`,
    entities: keptEntities,
  }
}

const runPart1 = (name, nodes) => {
  const messages = toFirstClass(nodes.map((node) => node.message))
  const shadow = estimateMessagesTokens(messages)
  const census = sourceCensus(messages)
  const results = resultsOf(nodes)
  const cap = Math.min(65536, Math.max(8192, Math.floor(shadow * 0.1)))

  const FULL = { path: 'full', command: 'full' }
  const variants = [
    grade('IX-A index, absolute paths', renderIndexFormat(nodes, results, { relative: false, flagFailures: false, style: FULL }), nodes, results, census, shadow),
    grade('IX-B index, shared prefix', renderIndexFormat(nodes, results, { relative: true, flagFailures: false, style: FULL }), nodes, results, census, shadow),
    grade('IX-C B + failure flags', renderIndexFormat(nodes, results, { relative: true, flagFailures: true, style: FULL }), nodes, results, census, shadow),
    grade('IX-D C + tail path, head cmd', renderIndexFormat(nodes, results, { relative: true, flagFailures: true, style: { path: 'tail', command: 'head' } }), nodes, results, census, shadow),
    grade('IX-E C + full path, head cmd', renderIndexFormat(nodes, results, { relative: true, flagFailures: true, style: { path: 'full', command: 'head' } }), nodes, results, census, shadow),
  ]
  const ledgerIso = renderLedger(nodes, {
    ...DEFAULT_LEDGER_OPTIONS,
    ledgerBudget: Math.round(cap * 0.6),
    timelineBudget: Math.round(cap * 0.4),
  }).text
  variants.push(grade(`baseline ledger iso ${cap}`, ledgerIso, nodes, results, census, shadow))

  console.log(`\n=== ${name} :: 1. index + diagnostics ===`)
  console.log(`results ${results.length} | shadow ${shadow} | hard lines ${census.hardFails.length} | user turns ${census.userTurns.length}`)
  console.log(`  ${'format'.padEnd(28)}${'tok'.padStart(7)}${'x'.padStart(8)}${'pointed'.padStart(10)}`
    + `${'hard'.padStart(8)}${'user'.padStart(8)}${'entities'.padStart(10)}`)
  for (const row of variants) {
    console.log(`  ${row.label.padEnd(28)}${String(row.tokens).padStart(7)}${row.ratio.toFixed(4).padStart(8)}`
      + `${`${row.pointed}/${row.total}`.padStart(10)}${row.hard.padStart(8)}${row.users.padStart(8)}`
      + `${String(row.entities).padStart(10)}`)
  }
  const baseline = variants[5]
  for (const candidate of [variants[3], variants[4]]) {
    console.log(`  ${candidate.label.slice(0, 5)} vs ledger iso: ${candidate.tokens - baseline.tokens} tok, `
      + `${candidate.pointed} vs ${baseline.pointed} addressable, hard ${candidate.hard} vs ${baseline.hard}, `
      + `user ${candidate.users} vs ${baseline.users}, entities ${candidate.entities} vs ${baseline.entities}`)
  }

  // Ablation on the best variant: what does each component cost on its own?
  const style = { path: 'full', command: 'head' }
  const ablation = [
    ['index only', { fails: false, requirements: false }],
    ['index + F (diagnostics)', { fails: true, requirements: false }],
    ['index + F + U (proposal)', { fails: true, requirements: true }],
  ].map(([label, parts]) => grade(label, renderIndexFormat(nodes, results, { relative: true, flagFailures: true, style, parts }), nodes, results, census, shadow))
  console.log(`  ablation (same index, add one component at a time):`)
  let previous
  for (const row of ablation) {
    const delta = previous === undefined ? '—' : `${row.tokens - previous >= 0 ? '+' : ''}${row.tokens - previous}`
    console.log(`    ${row.label.padEnd(28)}${String(row.tokens).padStart(7)}${delta.padStart(8)}`
      + `${row.hard.padStart(8)}${row.users.padStart(8)}`)
    previous = row.tokens
  }
  return { results, census, shadow }
}

// ── part 2: what the blind results are worth ────────────────────────────────

const runPart2 = (name, nodes, results, census, shadow) => {
  const cap = Math.min(65536, Math.max(8192, Math.floor(shadow * 0.1)))
  const ledgerIso = renderLedger(nodes, {
    ...DEFAULT_LEDGER_OPTIONS,
    ledgerBudget: Math.round(cap * 0.6),
    timelineBudget: Math.round(cap * 0.4),
  }).text
  const reachable = new Set()
  for (const m of ledgerIso.matchAll(/^W (-?\d+) /gm)) reachable.add(Number(m[1]))
  const blind = results.filter((result) => {
    if (reachable.has(result.seq)) return false
    return result.callSeq === undefined || !reachable.has(result.callSeq)
  })

  /**
   * Three tiers by what losing the row costs, not by how big it is:
   *   critical   a hard-failure line lives inside, or a failed test/typecheck
   *   reference  the row is itself a write (the artifact), or names 3+ files
   *   bulk       a successful bulk output: re-running reproduces it, and
   *              re-running is exactly what the address makes cheap
   */
  const tierOf = (result) => {
    const kind = kindOf(result)
    if (result.hard.length > 0) return 'critical'
    if (result.isError && (kind === 'test' || kind === 'compile/build')) return 'critical'
    if (kind === 'write') return 'reference'
    return 'bulk'
  }

  const table = new Map()
  for (const result of blind) {
    const kind = kindOf(result)
    const entry = table.get(kind) ?? { n: 0, tok: 0, hard: 0, fails: 0, tiers: { critical: 0, reference: 0, bulk: 0 } }
    entry.n += 1
    entry.tok += result.tok
    if (result.hard.length > 0) entry.hard += 1
    entry.fails += result.hard.length
    entry.tiers[tierOf(result)] += 1
    table.set(kind, entry)
  }

  console.log(`\n=== ${name} :: 2. what is blind ===`)
  console.log(`blind ${blind.length}/${results.length} results | ${blind.reduce((s, r) => s + r.tok, 0)} tok of source they stand for`)
  console.log(`  ${'kind'.padEnd(15)}${'n'.padStart(4)}${'srcTok'.padStart(9)}${'withFail'.padStart(10)}`
    + `${'fails'.padStart(7)}${'crit'.padStart(6)}${'ref'.padStart(5)}${'bulk'.padStart(6)}`)
  for (const [kind, entry] of [...table].sort((left, right) => right[1].tok - left[1].tok)) {
    console.log(`  ${kind.padEnd(15)}${String(entry.n).padStart(4)}${String(entry.tok).padStart(9)}`
      + `${String(entry.hard).padStart(10)}${String(entry.fails).padStart(7)}`
      + `${String(entry.tiers.critical).padStart(6)}${String(entry.tiers.reference).padStart(5)}`
      + `${String(entry.tiers.bulk).padStart(6)}`)
  }
  const totals = [...table.values()].reduce((sum, entry) => ({
    critical: sum.critical + entry.tiers.critical,
    reference: sum.reference + entry.tiers.reference,
    bulk: sum.bulk + entry.tiers.bulk,
  }), { critical: 0, reference: 0, bulk: 0 })
  const criticalTok = blind.filter((r) => tierOf(r) === 'critical').reduce((s, r) => s + r.tok, 0)
  const bulkTok = blind.filter((r) => tierOf(r) === 'bulk').reduce((s, r) => s + r.tok, 0)
  console.log(`  tiers: critical ${totals.critical} (${criticalTok} tok of source) | `
    + `reference ${totals.reference} | bulk ${totals.bulk} (${bulkTok} tok of source)`)
  console.log(`  read: bulk is ${(bulkTok / Math.max(1, criticalTok)).toFixed(1)}x the source volume of critical — `
    + `those are the rows an address is for, and critical is where the bytes belong`)
  void census
}

// ── part 3: does readback actually work ─────────────────────────────────────

const runPart3 = (name, nodes, results) => {
  const session = {
    events: nodes.map(({ seq, message }) => ({ seq, message })),
    deriveEventMessage: (event) => event.message,
  }
  const bySeq = new Map(nodes.map((node) => [node.seq, node.message]))
  const text = renderIndexFormat(nodes, results, { relative: true, flagFailures: true, style: { path: 'tail', command: 'head' } })
  const addresses = [...hashedRefsOf(text)].sort((left, right) => left - right)

  let resolved = 0
  let typed = 0
  let drilled = 0
  let callIdClosed = 0
  let emptyRecallCallIds = 0
  let diagnosticRecovered = 0
  let diagnosticExpected = 0
  const failures = []

  for (const address of addresses) {
    const response = recallSession(session, { query: `#${address}`, scope: 'all' })
    const entry = response.entries.find((candidate) => candidate.seq === address)
    if (entry === undefined) {
      failures.push({ address, why: 'unresolved', text: response.text.slice(0, 60) })
      continue
    }
    resolved += 1
    const original = bySeq.get(address)
    if (original !== undefined && isResultMessage(original)) typed += 1
    if (entry.expandedText.length > 0) drilled += 1
    // `entry.toolCallIds` is the recall tool's own field; report separately when
    // it is empty, because closure must be judged on the message that came back.
    if (entry.toolCallIds.length === 0) emptyRecallCallIds += 1

    // callId closure: what came back must name the same call the row was produced
    // by, and that call must still exist in the transcript.
    const result = results.find((candidate) => candidate.seq === address)
    const recoveredCallId = resultCallId(entry.message)
    if (result !== undefined && result.callId !== undefined
      && recoveredCallId === result.callId && result.callSeq !== undefined) {
      callIdClosed += 1
    }

    // Diagnostic recovery: the hard-failure lines that lived inside the result
    // must be readable from what readback returns, not just from the F section.
    if (result !== undefined && result.hard.length > 0) {
      for (const line of result.hard) {
        diagnosticExpected += 1
        const needle = line.slice(0, 40)
        if (entry.expandedText.replace(/\s+/g, ' ').includes(needle)) diagnosticRecovered += 1
      }
    }
  }

  // Negative control: an address that does not exist must fail loudly, otherwise
  // "resolution rate 100%" just means the resolver never says no.
  const ghost = recallSession(session, { query: '#999999', scope: 'all' })

  console.log(`\n=== ${name} :: 3. readback through recallSession ===`)
  console.log(`addresses emitted ${addresses.length}`)
  console.log(`  resolved ${resolved}/${addresses.length} | resolves-to-a-result ${typed}/${addresses.length}`
    + ` | drill-down non-empty ${drilled}/${addresses.length}`)
  console.log(`  callId closure ${callIdClosed}/${addresses.length}`
    + ` | diagnostic lines recoverable ${diagnosticRecovered}/${diagnosticExpected}`)
  if (emptyRecallCallIds > 0) {
    console.log(`  note: recall's own entry.toolCallIds was empty on ${emptyRecallCallIds}/${addresses.length} entries — `
      + `closure above is judged on the returned message instead`)
  }
  console.log(`  negative control #999999 -> ${ghost.entries.length === 0 ? 'rejected' : 'RESOLVED (bad)'}`
    + ` ("${ghost.text.slice(0, 48)}")`)
  if (failures.length > 0) console.log('  failures:', failures.slice(0, 3))
}

// ── fixtures ────────────────────────────────────────────────────────────────

const real = buildRealSession()
const fixtures = [
  ['coding-session (synthetic)', buildCodingSession().nodes],
  ['long-session-cap (synthetic)', buildLongSession().nodes],
]
if (real !== null) fixtures.push(['real-session (pi transcript)', real.nodes])

for (const [name, nodes] of fixtures) {
  const { results, census, shadow } = runPart1(name, nodes)
  runPart2(name, nodes, results, census, shadow)
  runPart3(name, nodes, results)
}

console.log(`
how to read:

1. IX-E is the proposal: one row per result carrying `+"`#seq`"+`, no tool output
   copied, full relative path, two-word command, plus the hard-failure lines and
   every user turn verbatim. Compare its tok against `+"`ledger iso`"+` at the
   same fixture — that is the price of readback — and compare \`hard\`, \`user\`,
   and \`pointed\` — those are what the merge was supposed to preserve.
   Caveat on \`entities\`: the denominator is absolute paths, so a relative-path
   index scores low while the R prefix line makes it semantically identical.

2. part 2 answers "how many blind rows matter" by kind, not by count. \`srcTok\`
   is what re-running the tool would cost, so a kind with many rows and few
   failures is exactly what an address is for; a kind with few rows and many
   failures is where the bytes belong.

3. part 3 does not inspect the text, it calls the host's own resolver. If
   \`resolved\` is 100% but the negative control also resolves, the count is
   meaningless — both numbers have to hold.
`)
