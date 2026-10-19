// The measurement core of the zero-LLM matrix: one definition of "what a row
// means", shared by eval-formats.mjs (the fixed three fixtures) and
// eval-sessions.mjs (the independent real-session sweep).
//
// Nothing here renders a checkpoint differently from the shipped code path: it
// calls the same `compileBlackholeSummary` / `renderLedger` /
// `renderIndexCheckpoint` the plugin calls, then grades the text with
// eval-census.mjs's yardsticks.
import { pathToFileURL } from 'node:url'
import { compileBrief, normalize as normalizeBrief } from './equivalence/blackhole-brief-bundle.mjs'
import { SEQ_REFS, blockText, isResultMessage, refsOf, sourceCensus, toFirstClass } from './eval-census.mjs'
import {
  DEFAULT_INSTANT_OPTIONS, DEFAULT_LEDGER_OPTIONS,
  autoIndexOptions, compileBlackholeSummary, compileInstantRegion, estimateEntryTokens,
  estimateMessagesTokens, renderIndexCheckpoint, renderLedger,
} from '../lib/index.js'

export const INDEX_REFS = [/#(\d+)/g]

/**
 * Index-row addresses: a line that STARTS with `#12 `.
 *
 * The unanchored pattern also matches the `F #12 …` diagnostic lines, so a
 * result whose row was elided still counted as addressable whenever it had a
 * diagnostic. Fixed pools reported 721/1,304 when only 677 rows were written —
 * 44 phantom addresses, and a delta of 583 where the truth is 627. `pi-brief`
 * keeps `INDEX_REFS`: its addresses are mid-line (`(#3, #5)`).
 */
export const INDEX_ROW_REFS = [/^#(\d+) /gm]

/** DSH messages → the pi vocabulary the upstream brief understands. */
export const toPiMessages = (nodes) => {
  const nameByCallId = new Map()
  for (const { message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type === 'tool-call') nameByCallId.set(block.id, block.name)
    }
  }
  const out = []
  for (const { message } of nodes) {
    if (message.role === 'assistant') {
      const content = []
      for (const block of message.content ?? []) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text ?? '' })
        else if (block.type === 'reasoning') content.push({ type: 'thinking', thinking: block.text ?? '' })
        else if (block.type === 'tool-call') {
          let args = {}
          try { args = JSON.parse(block.arguments ?? '{}') } catch { args = { raw: block.arguments } }
          content.push({ type: 'toolCall', id: block.id, name: block.name, arguments: args })
        }
      }
      if (content.length > 0) out.push({ role: 'assistant', content })
      continue
    }
    if (message.role === 'user') {
      const result = (message.content ?? []).find((block) => block.type === 'tool-result')
      if (result !== undefined) {
        out.push({
          role: 'toolResult',
          toolCallId: result.toolCallId,
          toolName: nameByCallId.get(result.toolCallId) ?? 'tool',
          isError: result.isError === true,
          content: [{ type: 'text', text: blockText(result.content) }],
        })
      } else {
        out.push({ role: 'user', content: [{ type: 'text', text: blockText(message.content) }] })
      }
      continue
    }
    out.push({
      role: 'toolResult',
      toolCallId: message.toolCallId,
      toolName: nameByCallId.get(message.toolCallId) ?? 'tool',
      isError: message.isError === true,
      content: [{ type: 'text', text: blockText(message.content) }],
    })
  }
  return out
}

/**
 * Result reachability in the row's OWN address space.
 * `pairs` = [{ self, call }]: the address a checkpoint would use for the result,
 * and for the call that produced it.
 */
const tiersOf = (refs, pairs) => {
  let pointed = 0
  let superseded = 0
  let blind = 0
  for (const pair of pairs) {
    if (refs.has(pair.self)) pointed += 1
    else if (pair.call !== undefined && refs.has(pair.call)) superseded += 1
    else blind += 1
  }
  return { pointed, superseded, blind, total: pairs.length }
}

export const seqPairs = (nodes) => {
  const resultSeqByCallId = new Map()
  for (const { seq, message } of nodes) {
    if (!isResultMessage(message)) continue
    const id = message.role === 'tool' ? message.toolCallId : message.content?.[0]?.toolCallId
    if (typeof id === 'string') resultSeqByCallId.set(id, seq)
  }
  const callSeqByResultSeq = new Map()
  for (const { seq, message } of nodes) {
    if (message.role !== 'assistant') continue
    for (const block of message.content ?? []) {
      if (block.type !== 'tool-call') continue
      const resultSeq = resultSeqByCallId.get(block.id)
      if (resultSeq !== undefined) callSeqByResultSeq.set(resultSeq, seq)
    }
  }
  const pairs = []
  for (const { seq, message } of nodes) {
    if (!isResultMessage(message)) continue
    pairs.push({ self: seq, call: callSeqByResultSeq.get(seq) })
  }
  return pairs
}

export const indexPairs = (piMessages) => {
  const callIndexById = new Map()
  piMessages.forEach((message, index) => {
    if (message.role !== 'assistant') return
    for (const part of message.content ?? []) {
      if (part.type === 'toolCall') callIndexById.set(part.id, index)
    }
  })
  const pairs = []
  piMessages.forEach((message, index) => {
    if (message.role !== 'toolResult') return
    pairs.push({ self: index, call: callIndexById.get(message.toolCallId) })
  })
  return pairs
}

export const pad = (text, width) => String(text).padStart(width)

/**
 * The user-turn check compares with sentence-join separators removed.
 *
 * The census marker is the first 40 characters of a user message, and the `U`
 * section joins the sentences it quotes with ` / `. A 40-character window can
 * therefore straddle a join — `这些都修复了吗？/ 1. build_dsp_chain …` versus the
 * marker `这些都修复了吗？1. build_dsp_chain …` — and a contiguous `includes`
 * reports the instruction as lost when it is quoted verbatim one character
 * away. Squeezing both sides and dropping the join separator makes the check
 * ask what it means to ask ("did the opening survive"), instead of rewarding
 * implementations that copy whole messages over implementations that quote.
 */
const squeeze = (value) => value.replace(/\s+\/\s+/g, '').replace(/\s+/g, '')

export const measure = (label, text, ctx, addressing, key = label) => {
  const tokens = estimateEntryTokens(text)
  const refs = refsOf(text, addressing.patterns)
  const flat = text.replace(/\s+/g, ' ')
  const tight = squeeze(text)
  const keptFiles = Object.fromEntries(Object.entries(ctx.census.files).map(([name, set]) => [
    name, [...set].filter((entity) => text.includes(entity)).length,
  ]))
  const keptTotal = Object.values(keptFiles).reduce((sum, n) => sum + n, 0)
  const totalFiles = Object.values(ctx.census.files).reduce((sum, set) => sum + set.size, 0)
  return {
    label,
    key,
    tokens,
    chars: text.length,
    ratio: tokens / ctx.shadow,
    refs: refs.size,
    keptFiles,
    density: tokens === 0 ? 0 : keptTotal / (tokens / 1000),
    users: `${ctx.census.userTurns.filter((marker) => tight.includes(squeeze(marker))).length}/${ctx.census.userTurns.length}`,
    errors: `${ctx.census.errorFirsts.filter((line) => flat.includes(line)).length}/${ctx.census.errorFirsts.length}`,
    diag: `${ctx.census.diagnosticTargets.filter((lines) => lines.some((line) => flat.includes(line))).length}`
      + `/${ctx.census.diagnosticTargets.length}`,
    hard: `${ctx.census.hardFails.filter((line) => flat.includes(line)).length}/${ctx.census.hardFails.length}`,
    totalFiles,
    tiers: addressing.pairs === null ? null : tiersOf(refs, addressing.pairs),
    text,
  }
}

export const HEAD = `  ${'path'.padEnd(27)}${pad('tokens', 8)}${pad('chars', 9)}${pad('x', 9)}`
  + `${pad('ptrs', 6)}${pad('user', 8)}${pad('src-user', 10)}${pad('asst', 6)}`
  + `${pad('args', 6)}${pad('res', 6)}${pad('err1', 8)}${pad('diag', 8)}${pad('hard', 8)}`
  + `${pad('p/s/b', 12)}${pad('ent/1k', 8)}`

export const DCP_CONFIG = Object.freeze({
  maxItems: 10, maxItemChars: 200, maxSummaryTokens: 2048, language: 'en',
  tokenEstimate: 'cjk', dedup: true, purgeErrors: true, protectedTools: [],
})

const dcpSummarize = (dcp, messages, config) => {
  const out = dcp.summarizeDeterministically({ messages }, config)
  return (out.summary ?? []).map((block) => block.text ?? '').join('\n')
}

export const rowLine = (row) => {
  const tiers = row.tiers === null ? 'n/a' : `${row.tiers.pointed}/${row.tiers.superseded}/${row.tiers.blind}`
  return `  ${row.label.padEnd(27)}${pad(row.tokens, 8)}${pad(row.chars, 9)}`
    + `${pad(row.ratio.toFixed(3), 9)}${pad(row.refs, 6)}${pad(row.users, 8)}`
    + `${pad(row.keptFiles.user, 10)}${pad(row.keptFiles.assistant, 6)}`
    + `${pad(row.keptFiles.toolArgs, 6)}${pad(row.keptFiles.toolResult, 6)}`
    + `${pad(row.errors, 8)}${pad(row.diag, 8)}${pad(row.hard, 8)}`
    + `${pad(tiers, 12)}${pad(row.density.toFixed(1), 8)}`
}

/**
 * Render every implementation over one source region and grade the results.
 * `quiet` suppresses the console table so a sweep can print its own.
 */
export const run = (name, nodes, piMessages, dcp, options = {}) => {
  const quiet = options.quiet === true
  const raw = nodes.map((node) => node.message)
  const messages = toFirstClass(raw)
  const shadow = estimateMessagesTokens(messages)
  // What hybrid.ts actually allows the local compiler.
  const cap = Math.min(65536, Math.max(8192, Math.floor(shadow * 0.1)))
  const census = sourceCensus(messages)
  const ctx = { shadow, census }
  const seq = { patterns: SEQ_REFS, pairs: seqPairs(nodes) }

  const compiled = compileInstantRegion(nodes, DEFAULT_INSTANT_OPTIONS, Number.MAX_SAFE_INTEGER)
  const structuredText = compileBlackholeSummary({ messages, seqs: nodes.map((n) => n.seq ?? 0), maxTokens: cap })
  const instantText = compileBlackholeSummary({
    messages, seqs: nodes.map((n) => n.seq ?? 0), maxTokens: cap, briefEntries: compiled.entries,
  })
  const ledgerText = renderLedger(nodes, { ...DEFAULT_LEDGER_OPTIONS }).text
  // Iso-token: same cap as the compiled paths, split F/P/C 60% + timeline 40%.
  const ledgerIsoText = renderLedger(nodes, {
    ...DEFAULT_LEDGER_OPTIONS,
    ledgerBudget: Math.round(cap * 0.6),
    timelineBudget: Math.round(cap * 0.4),
  }).text
  const briefText = compileBrief(normalizeBrief(piMessages))
  // Index format. An iso-token variant is rendered too, but only to show that
  // the allowance never binds: if it renders byte-identically it is reported as
  // a note rather than a duplicate row.
  const indexText = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
  // A region whose mandatory constraints exceed the overall cap cannot render
  // under that cap at all — `selectBudget` refuses rather than dropping rules.
  // Record the refusal; aborting the whole comparison would hide every other row.
  const attempt = (render) => {
    try {
      return { text: render(), error: null }
    } catch (error) {
      return { text: null, error: error instanceof Error ? error.message : String(error) }
    }
  }
  // The fixed-pool variant: what the shipped format did before the pools were
  // sized to the region. Kept in the table because the gap IS the finding.
  const indexFixed = attempt(() => renderIndexCheckpoint(nodes).text)
  const indexIso = attempt(() => renderIndexCheckpoint(nodes, {
    indexBudget: Math.round(cap * 0.66),
    diagnosticsBudget: Math.round(cap * 0.25),
    requirementBudget: Math.round(cap * 0.09),
  }).text)

  const rows = [
    measure('instant (hybrid default)', instantText, ctx, seq, 'instant'),
    measure('structured (no brief)', structuredText, ctx, seq, 'structured'),
    measure('ledger (shipped 656/438)', ledgerText, ctx, seq, 'ledger'),
    measure(`ledger (iso ${cap})`, ledgerIsoText, ctx, seq, 'ledgerIso'),
    measure('index (shipped, auto pools)', indexText, ctx, { patterns: INDEX_ROW_REFS, pairs: seqPairs(nodes) }, 'index'),
  ]
  if (indexFixed.text !== null) {
    rows.push(measure('index (fixed 2048/768)', indexFixed.text, ctx, { patterns: INDEX_ROW_REFS, pairs: seqPairs(nodes) }, 'indexFixed'))
  }

  const notes = []
  if (indexFixed.error !== null) {
    notes.push(`index (fixed 2048/768) cannot render this region: ${indexFixed.error}`)
  } else if (indexFixed.text !== indexText) {
    notes.push('index auto pools vs fixed 2048/768: the fixed pool elided results and dropped failure lines'
      + ' on this region — see the two rows')
  }
  if (indexIso.error !== null) {
    notes.push(`index (iso ${cap}) cannot render this region: ${indexIso.error}`)
  } else if (indexIso.text === indexText) {
    notes.push(`index is not budget-bound: a ${cap}-token allowance (${Math.round(cap * 0.66)}/`
      + `${Math.round(cap * 0.25)}/${Math.round(cap * 0.09)}) renders byte-identically to the shipped`
      + ' 2048/768/256 — the pools cap the body, they do not allocate it')
  }
  if (dcp !== null) {
    const dcpDefault = dcpSummarize(dcp, messages, DCP_CONFIG)
    const dcpIso = dcpSummarize(dcp, messages, { ...DCP_CONFIG, maxSummaryTokens: cap })
    const dcpWide = dcpSummarize(dcp, messages, { ...DCP_CONFIG, maxItems: 60, maxItemChars: 2000 })
    rows.push(measure('dcp (default 10/200)', dcpDefault, ctx, { patterns: [], pairs: null }, 'dcpDefault'))
    rows.push(measure(`dcp (iso ${cap})`, dcpIso, ctx, { patterns: [], pairs: null }, 'dcpIso'))
    rows.push(measure('dcp (wide 60/2000)', dcpWide, ctx, { patterns: [], pairs: null }, 'dcpWide'))
    if (dcpIso === dcpDefault) notes.push('dcp iso == default byte-for-byte: its budget never bound (size is maxItems x maxItemChars)')
    // Shape sensitivity, measured rather than asserted.
    const legacyText = dcpSummarize(dcp, raw, DCP_CONFIG)
    const legacyErrors = census.hardFails.filter((line) => legacyText.replace(/\s+/g, ' ').includes(line)).length
    const firstErrors = census.hardFails.filter((line) => dcpDefault.replace(/\s+/g, ' ').includes(line)).length
    if (raw.some((message) => message.role !== 'tool' && isResultMessage(message))) {
      notes.push(`dcp on the legacy shape: ${estimateEntryTokens(legacyText)} tok, hard ${legacyErrors}`
        + `/${census.hardFails.length} (first-class: ${estimateEntryTokens(dcpDefault)} tok, hard ${firstErrors}/`
        + `${census.hardFails.length}) — top-level-only text extraction skips nested tool-result payloads`)
    }
  }
  rows.push(measure('pi-brief (upstream)', briefText, ctx, { patterns: INDEX_REFS, pairs: indexPairs(piMessages) }, 'brief'))

  if (!quiet) {
    console.log(`\n=== ${name} ===`)
    const classSizes = Object.entries(ctx.census.files).map(([key, set]) => `${key} ${set.size}`).join(' / ')
    console.log(`nodes ${nodes.length} | shadow ${shadow} tok (our estimator) | cap ${cap}`
      + ` | results ${rows[0].tiers.total} | isError results ${ctx.census.errorResults}`
      + ` | file entities ${classSizes} | user turns ${ctx.census.userTurns.length}`
      + ` | hard lines ${ctx.census.hardFails.length}`)
    console.log(HEAD)
    for (const row of rows) console.log(rowLine(row))
    for (const note of notes) console.log(`  note: ${note}`)
  }

  const again = compileBlackholeSummary({
    messages, seqs: nodes.map((n) => n.seq ?? 0), maxTokens: cap, briefEntries: compiled.entries,
  })
  // Determinism is only testable when the fixed-pool render exists at all.
  const indexStable = indexFixed.error !== null
    || attempt(() => renderIndexCheckpoint(nodes).text).text === indexFixed.text
  const stable = again === instantText
    && renderLedger(nodes, { ...DEFAULT_LEDGER_OPTIONS }).text === ledgerText
    && indexStable
    && compileBrief(normalizeBrief(piMessages)) === briefText
  if (!quiet) console.log(`  deterministic: ${stable ? 'yes' : 'NO'} (instant + ledger + index + pi-brief re-run)`)

  return {
    name,
    rows,
    notes,
    stable,
    texts: {
      instant: instantText, structured: structuredText, ledger: ledgerText,
      index: indexText, indexFixed: indexFixed.text, brief: briefText,
    },
    meta: {
      nodes: nodes.length,
      shadow,
      cap,
      results: rows[0].tiers.total,
      errorResults: ctx.census.errorResults,
      userTurns: ctx.census.userTurns.length,
      hardLines: ctx.census.hardFails.length,
      files: Object.fromEntries(Object.entries(ctx.census.files).map(([key, set]) => [key, set.size])),
    },
  }
}

export const loadDcp = async () => {
  const candidates = [
    process.env.DCP_PKG,
    new URL('../../.tmp-market/pkgs/@aiwaydsdsh-dcp/package/lib/summarizer.js', import.meta.url).href,
  ].filter((value) => typeof value === 'string' && value.length > 0)
  for (const candidate of candidates) {
    try {
      const href = candidate.startsWith('file:') ? candidate : pathToFileURL(candidate).href
      const module = await import(href)
      if (typeof module.summarizeDeterministically === 'function') return module
    } catch {
      // try the next candidate
    }
  }
  return null
}
