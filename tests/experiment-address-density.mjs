/**
 * Experiment: what does addressability actually cost, under a real budget?
 *
 * The 2026-10-18 matrix showed `ledger` at 0/15/137 (pointed/superseded/blind)
 * and `instant` at 152/0/0, so the naive reading is "instant pays 13,639 tok for
 * pointers".  That reading is wrong, and so was the hypothesis that followed
 * from it ("add a seq to the ledger's P/C/F rows, ~50 tok").
 *
 * Measured first: the shipped ledger emits 15 `P` rows, and those 15 paths are
 * touched by **135** distinct calls.  One `P` row is therefore the address of
 * fifteen different results at once.  Merging rows and keeping addresses are not
 * independent knobs — a merged row carries one seq unless the seqs are written
 * out, and writing them out is exactly what merging saved.
 *
 * A first prototype compared the variants *unbounded* and produced a useless
 * table: the unbounded merged form is 8,329 tok against the shipped 1,093, so it
 * was measuring a format the budget never permits.  Every variant here is
 * therefore rendered with per-row costs and greedily packed into the SHIPPED
 * budget, and the comparison is "what fits", not "what exists".
 *
 * Variants, isolating one variable at a time:
 *   A  shipped shape: absolute paths, one row per path, no addresses
 *   B  A + seq lists on each row            (does addressability cost anything?)
 *   C  B + shared-prefix extraction         (is the prefix the real cost?)
 *   D  A + shared-prefix extraction         (control: prefix alone, no addresses)
 *   E  unmerged, one row per call           (what the compiled formats do)
 *
 * Scope: this measures the *call index* only — one row per distinct path, command
 * or tool.  It deliberately does not model the F/P text atoms or the U section,
 * because the question here is whether a result stays reachable, not whether its
 * content survives.
 *
 * Run: node tests/experiment-address-density.mjs
 */
import { buildCodingSession, buildLongSession, buildRealSession } from './eval-fixtures.mjs'
import {
  DEFAULT_LEDGER_OPTIONS, compressBash, DEFAULT_TOOL_KEY_FIELDS,
  estimateEntryTokens, parseToolArguments, pickToolKeyArg, renderLedger,
} from '../lib/index.js'

/** The shipped split: F/P/C pool plus the write timeline. */
const BUDGET = DEFAULT_LEDGER_OPTIONS.ledgerBudget + DEFAULT_LEDGER_OPTIONS.timelineBudget

/** One record per tool call: what the ledger would print, plus the result seq. */
const callsOf = (nodes) => {
  const resultSeqByCallId = new Map()
  for (const { seq, message } of nodes) {
    if (!(message.role === 'tool' || (message.content ?? []).some((b) => b.type === 'tool-result'))) continue
    const callId = message.role === 'tool' ? message.toolCallId : message.content?.[0]?.toolCallId
    if (typeof callId === 'string') resultSeqByCallId.set(callId, seq)
  }
  const calls = []
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type !== 'tool-call') continue
      const parsed = parseToolArguments(block.arguments)
      const path = pickToolKeyArg(block.name, parsed, DEFAULT_TOOL_KEY_FIELDS)
      const rawCommand = parsed !== null && typeof parsed.command === 'string' ? parsed.command : undefined
      calls.push({
        seq,
        name: block.name,
        path: path === undefined ? undefined : path.replace(/[\r\n\t]+/g, ' ').trim(),
        command: rawCommand === undefined ? undefined : compressBash(rawCommand, 120),
        resultSeq: resultSeqByCallId.get(block.id),
      })
    }
  }
  return calls
}

/** The absolute-prefix shared by most path rows — the thing every row re-pays. */
const dominantPrefix = (calls) => {
  const counts = new Map()
  for (const call of calls) {
    if (call.path === undefined) continue
    const cut = Math.max(call.path.lastIndexOf('/'), call.path.lastIndexOf('\\'))
    if (cut <= 0) continue
    const prefix = call.path.slice(0, cut + 1)
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1)
  }
  let best = null
  for (const [prefix, count] of counts) {
    // Only worth a root line if it pays for itself several times over.
    if (count < 3) continue
    if (best === null || count * prefix.length > best.count * best.prefix.length) best = { prefix, count }
  }
  return best === null ? undefined : best.prefix
}

/** Rows: `{ cost, label, covered }` where covered is the set of result seqs. */
const rowsOf = (calls, { addresses, relative, unmerged }) => {
  const prefix = relative ? dominantPrefix(calls) : undefined
  const rows = []
  if (prefix !== undefined) {
    const rootLine = `R ${prefix}`
    rows.push({ cost: estimateEntryTokens(rootLine), label: rootLine, pairs: [] })
  }
  if (unmerged) {
    for (const call of calls) {
      const arg = call.path === undefined ? call.command ?? '' : call.path
      const line = `C ${call.seq} ${call.name} ${arg}`.trimEnd()
      rows.push({
        cost: estimateEntryTokens(line),
        label: line,
        pairs: call.resultSeq === undefined ? [] : [{ resultSeq: call.resultSeq, callSeq: call.seq }],
      })
    }
    return rows
  }
  const groups = new Map()
  for (const call of calls) {
    const key = call.path !== undefined ? `P\t${call.path}` : call.command !== undefined ? `C\t${call.command}` : `T\t${call.name}`
    const group = groups.get(key) ?? { tag: key[0], label: key.slice(2), seqs: [], pairs: [] }
    group.seqs.push(call.seq)
    if (call.resultSeq !== undefined) group.pairs.push({ resultSeq: call.resultSeq, callSeq: call.seq })
    groups.set(key, group)
  }
  for (const group of groups.values()) {
    const short = prefix !== undefined && group.tag === 'P' && group.label.startsWith(prefix)
      ? group.label.slice(prefix.length)
      : group.label
    // A merged row can name at most one seq unless all of them are written out.
    const tail = addresses ? ` #${group.seqs.sort((left, right) => left - right).join(',')}` : ''
    const line = `${group.tag} ${short}${tail}`
    rows.push({ cost: estimateEntryTokens(line), label: line, pairs: group.pairs })
  }
  return rows
}

/**
 * Every form of address a host can resolve: a `#a,b,c` list on a merged row, or
 * a leading seq on an unmerged `C <seq> ...` row (the shape instant uses).
 */
const SEQ_REFS = [/^C (\d+) /gm, /^W (-?\d+) /gm, /seq (\d+)/g, /-> result (\d+)/g]
const refsOf = (text) => {
  const refs = new Set()
  for (const pattern of SEQ_REFS) for (const m of text.matchAll(pattern)) refs.add(Number(m[1]))
  for (const m of text.matchAll(/#([\d,]+)/g)) {
    for (const part of m[1].split(',')) if (part.length > 0) refs.add(Number(part))
  }
  return refs
}

/** Greedy packing by covered-per-token, which is what `selectBudget` approximates. */
const pack = (rows, budget) => {
  const scored = rows
    .map((row) => ({ ...row, density: row.pairs.length === 0 ? 0 : row.pairs.length / Math.max(1, row.cost) }))
    .sort((left, right) => right.density - left.density || left.cost - right.cost)
  const chosen = []
  let used = 0
  for (const row of scored) {
    if (used + row.cost > budget) continue
    chosen.push(row)
    used += row.cost
  }
  return { chosen, used }
}

const evaluate = (label, rows, total, budget) => {
  const { chosen, used } = pack(rows, budget)
  const text = chosen.map((row) => row.label).join('\n')
  const refs = refsOf(text)
  const linked = new Set()
  const addressable = new Set()
  for (const row of chosen) {
    for (const pair of row.pairs) {
      linked.add(pair.resultSeq)
      if (refs.has(pair.callSeq)) addressable.add(pair.resultSeq)
    }
  }
  const tokens = estimateEntryTokens(text)
  return {
    label,
    rows: chosen.length,
    budgetUsed: used,
    tokens,
    linked: linked.size,
    addressable: addressable.size,
    total,
    price: addressable.size === 0 ? 0 : tokens / addressable.size,
  }
}

const VARIANTS = [
  ['A shipped shape (abs, merged)', { addresses: false, relative: false, unmerged: false }],
  ['B A + seq lists', { addresses: true, relative: false, unmerged: false }],
  ['C B + shared prefix', { addresses: true, relative: true, unmerged: false }],
  ['D prefix only, no addresses', { addresses: false, relative: true, unmerged: false }],
  ['E unmerged, one row/call', { addresses: false, relative: false, unmerged: true }],
]

const run = (name, nodes) => {
  const calls = callsOf(nodes)
  const results = calls.filter((call) => call.resultSeq !== undefined).length
  const shippedTok = estimateEntryTokens(renderLedger(nodes, { ...DEFAULT_LEDGER_OPTIONS }).text)
  const prepared = VARIANTS.map(([label, options]) => [label, rowsOf(calls, options)])

  console.log(`\n=== ${name} ===`)
  console.log(`calls ${calls.length} | results ${results} | shipped ledger ${shippedTok} tok | budget ${BUDGET}`)
  console.log(`  ${'variant'.padEnd(30)}${'rows'.padStart(6)}${'used'.padStart(7)}`
    + `${'tok'.padStart(7)}${'linked'.padStart(9)}${'addr'.padStart(9)}${'tok/addr'.padStart(10)}`)
  for (const [label, rows] of prepared) {
    const row = evaluate(label, rows, results, BUDGET)
    console.log(`  ${label.padEnd(30)}${String(row.rows).padStart(6)}${String(row.budgetUsed).padStart(7)}`
      + `${String(row.tokens).padStart(7)}${`${row.linked}/${results}`.padStart(9)}`
      + `${`${row.addressable}/${results}`.padStart(9)}${row.price.toFixed(1).padStart(10)}`)
  }

  // Budget sweep: the shipped 1,094 is arbitrary, and the interesting question is
  // where addressability stops being a trade-off. 13,639 is what `instant` spends.
  console.log(`  budget sweep (addressable / ${results}):`)
  console.log(`    ${'budget'.padStart(7)}` + prepared.map(([label]) => label.slice(0, 1).padStart(7)).join(''))
  for (const budget of [BUDGET, 3000, 6500, 13639, 24318]) {
    const cells = prepared.map(([, rows]) => String(evaluate('', rows, results, budget).addressable).padStart(7)).join('')
    console.log(`    ${String(budget).padStart(7)}${cells}`)
  }
}

const real = buildRealSession()
run('coding-session (synthetic)', buildCodingSession().nodes)
run('long-session-cap (synthetic)', buildLongSession().nodes)
if (real !== null) run('real-session (pi transcript)', real.nodes)
else console.log('\n(no real session fixture available)')

console.log(`
how to read: every row is packed into the SAME ${BUDGET}-token budget, so "reached"
is what fits, not what exists. "tok/result" is the price of one reachable result.

two questions, one table:
  1. does an address cost anything? compare B against A. If the delta is a few
     tokens per newly reachable result, addressability is nearly free and the
     ledger's silence is a defect.
  2. if it is not free, what is the real cost? compare C and D against B and A.
     A large C-vs-B gain means the per-row length (a repeated absolute prefix),
     not the address, is what limits how many rows fit in the budget.
`)
