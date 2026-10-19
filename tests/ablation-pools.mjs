// Three ablations on the index format, each answering one question:
//
//   1. Which tokens bought new evidence? The shipped pools are `max(factory,
//      what the region needs)`; the factory pools are a floor too, so the delta
//      between them is the delta the growth actually bought. This attributes
//      every recovered address, diagnostic and hard-failure line to the pool
//      that admitted it, and to the session and seq it came from.
//   2. Can user-turn coverage reach 37/37? Lists the turns still missing and
//      shows exactly what the `U` entry kept, so a reader can judge whether the
//      loss is a real constraint or injected noise.
//   3. Can the same coverage be had inside 15,000-20,000 tokens? Searches the
//      minimum budget per pool that loses nothing, then compares that config
//      with the shipped one — the question is whether the shipped pools are
//      paying for content or for slack.
//
// Run: node tests/ablation-pools.mjs
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { sessionFromFile } from './eval-fixtures.mjs'
import { blockText, sourceCensus, toFirstClass, HARD_FAIL } from './eval-census.mjs'
import { INDEX_ROW_REFS, measure, seqPairs } from './eval-run.mjs'
import {
  DEFAULT_INDEX_OPTIONS, autoIndexOptions, estimateMessagesTokens, estimateEntryTokens,
  renderIndexCheckpoint,
} from '../lib/index.js'

const ROOT = join(homedir(), '.pi', 'agent', 'sessions')
const SESSIONS = [
  ['compile-fix · TypeScript', '--D--AI-云服务器--', '2026-08-14T16-16-11-598Z'],
  ['compile-fix · Rust', '--D--AI-audio-engine-core--', '2026-07-26T10-41-20-258Z'],
  ['test-triage · cargo test', '--D--AI-AudioPlayer--', '2026-08-12T07-20-01-690Z'],
  ['multi-file refactor', '--D--AI-new-api--', '2026-07-16T14-01-08-555Z'],
  ['dependency install failure', '--D--AI-云服务器--', '2026-07-27T10-03-29-901Z'],
]

const load = (dir, stamp) => {
  const at = join(ROOT, dir)
  if (!readdirSync(at).length) return null
  const name = readdirSync(at).filter((f) => f.startsWith(stamp) && f.endsWith('.jsonl'))[0]
  if (name === undefined) return null
  const fixture = sessionFromFile(join(at, name))
  return fixture === null ? null : fixture.nodes
}

// `#12 bash@11 npm test !` — result seq, tool@call seq, argument, flag.
const ROW = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*?))?( !)?$/
const rowsOf = (text) => text.split('\n').map((line) => ROW.exec(line)).filter(Boolean)
  .map((m) => ({ seq: Number(m[1]), tool: m[2], arg: (m[4] ?? '').trim(), flagged: m[5] === ' !' }))
const failsOf = (text) => text.split('\n').map((line) => /^F #(\d+) (.*)$/.exec(line)).filter(Boolean)
  .map((m) => ({ seq: Number(m[1]), text: m[2] }))
const usersOf = (text) => text.split('\n').filter((line) => line.startsWith('U ')).map((line) => line.slice(2))

const collapse = (value) => String(value).replace(/\s+/g, ' ').trim()
const frac = (text) => {
  const [hit, total] = String(text).split('/').map(Number)
  return { hit, total }
}

// ── per-session context ────────────────────────────────────────────────────

const regions = []
for (const [kind, dir, stamp] of SESSIONS) {
  const nodes = load(dir, stamp)
  if (nodes === null) continue
  const messages = toFirstClass(nodes.map((node) => node.message))
  const census = sourceCensus(messages)
  const ctx = { shadow: estimateMessagesTokens(messages), census }
  const addressing = { patterns: INDEX_ROW_REFS, pairs: seqPairs(nodes) }
  // Per failed call, its diagnosis — rebuilt per seq instead of zipped against
  // `census.diagnosticTargets`. That array only receives entries for `isError`
  // results, so indexing it by position against all 314 result seqs silently
  // pair 17 targets with the first 17 results and reports nonsense (it produced
  // a "5 real / 68 fallback" split out of nowhere).
  const errorTargets = []
  for (const { seq, message } of nodes) {
    const isResult = message.role === 'tool'
      || (message.content ?? []).some((block) => block.type === 'tool-result')
    if (!isResult) continue
    if (message.isError !== true && message.content?.[0]?.isError !== true) continue
    const body = blockText(message.content)
    const own = body.split('\n').map((line) => line.trim())
      .filter((line) => line.length > 0 && HARD_FAIL.test(line)).map((line) => line.slice(0, 40))
    const first = body.split('\n').map((line) => line.trim()).find((line) => line.length > 0)
    const lines = own.length > 0 ? own : (first === undefined ? [] : [first.slice(0, 40)])
    errorTargets.push({ seq, lines, real: own.length > 0 })
  }
  // Self-check: this must agree with the census, or every number below is off.
  if (errorTargets.length !== census.diagnosticTargets.length) {
    throw new Error(`${kind}: rebuilt ${errorTargets.length} failed-call targets, census has ${census.diagnosticTargets.length}`)
  }
  const auto = autoIndexOptions(nodes)
  const render = (options) => renderIndexCheckpoint(nodes, options).text
  const grade = (label, text) => measure(label, text, ctx, addressing)
  regions.push({ kind, nodes, census, ctx, addressing, errorTargets, auto, render, grade })
}

const FIXED = { ...DEFAULT_INDEX_OPTIONS }
const sum = (list, get) => list.reduce((acc, item) => acc + get(item), 0)

console.log('══════════════════════════════════════════════════════════════════════')
console.log('1. WHICH TOKENS BOUGHT NEW EVIDENCE')
console.log('══════════════════════════════════════════════════════════════════════')

// Every combination of "pool grown to what the region needs" vs "factory pool",
// so the delta can be attributed instead of just observed.
const CONFIGS = [
  ['factory (2048/768/256, 8)', {}],
  ['+ index pool', { index: true }],
  ['+ diagnostics pool', { diagnostics: true }],
  ['+ requirement pool', { requirement: true }],
  ['+ index + diagnostics', { index: true, diagnostics: true }],
  ['+ index + requirement', { index: true, requirement: true }],
  ['+ diagnostics + requirement', { diagnostics: true, requirement: true }],
  ['all pools (shipped)', { index: true, diagnostics: true, requirement: true }],
]

const optionsFor = (region, flags) => {
  const a = region.auto
  return {
    ...FIXED,
    ...(flags.index ? { indexBudget: a.indexBudget } : {}),
    ...(flags.diagnostics ? { diagnosticsBudget: a.diagnosticsBudget } : {}),
    ...(flags.requirement ? { requirementBudget: a.requirementBudget, requirementCount: a.requirementCount } : {}),
  }
}

const grid = []
const skippedConfigs = []
for (const [label, flags] of CONFIGS) {
  let graded = []
  let failure = null
  for (const region of regions) {
    try {
      graded.push(region.grade(label, region.render(optionsFor(region, flags))))
    } catch (error) {
      // A factory-sized requirement pool can be smaller than the mandatory
      // constraints of one region, and `selectBudget` refuses to drop rules.
      // That refusal is a result, not a reason to lose the other rows.
      failure = `${region.kind}: ${error instanceof Error ? error.message : String(error)}`
      break
    }
  }
  if (failure !== null) {
    skippedConfigs.push({ label, failure })
    continue
  }
  grid.push({
    label,
    tokens: sum(graded, (row) => row.tokens),
    addresses: sum(graded, (row) => row.tiers.pointed),
    total: sum(graded, (row) => row.tiers.total),
    diag: sum(graded, (row) => frac(row.diag).hit),
    diagTotal: sum(graded, (row) => frac(row.diag).total),
    hard: sum(graded, (row) => frac(row.hard).hit),
    hardTotal: sum(graded, (row) => frac(row.hard).total),
    users: sum(graded, (row) => frac(row.users).hit),
    userTotal: sum(graded, (row) => frac(row.users).total),
  })
}

const base = grid.find((row) => row.label === CONFIGS[0][0]) ?? grid[0]
console.log(`\n  ${'configuration'.padEnd(29)}${'tokens'.padStart(8)}${'addr'.padStart(11)}`
  + `${'diag'.padStart(9)}${'hard'.padStart(9)}${'user'.padStart(8)}${'Δtok'.padStart(8)}`)
for (const row of grid) {
  console.log(`  ${row.label.padEnd(29)}${String(row.tokens).padStart(8)}`
    + `${`${row.addresses}/${row.total}`.padStart(11)}${`${row.diag}/${row.diagTotal}`.padStart(9)}`
    + `${`${row.hard}/${row.hardTotal}`.padStart(9)}${`${row.users}/${row.userTotal}`.padStart(8)}`
    + `${(row.tokens === base.tokens ? '—' : `+${row.tokens - base.tokens}`).padStart(8)}`)
}
for (const { label, failure } of skippedConfigs) {
  console.log(`\n  SKIPPED ${label} — it cannot render every region.\n    ${failure}`)
}

// Per-item provenance: what exactly appears at `all pools` and is absent at
// `factory`? Addresses are rows, diagnostics and hard lines are `F` lines.
const delta = { rows: [], fails: [], diag: [], hard: [] }
const perSession = []
const excludedFromDelta = []
for (const region of regions) {
  let fixedText
  let autoText
  try {
    fixedText = region.render(optionsFor(region, {}))
    autoText = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
  } catch (error) {
    excludedFromDelta.push({ kind: region.kind, reason: error instanceof Error ? error.message : String(error) })
    continue
  }
  const fixedRows = new Set(rowsOf(fixedText).map((row) => row.seq))
  const newRows = rowsOf(autoText).filter((row) => !fixedRows.has(row.seq))
  const fixedFails = new Set(failsOf(fixedText).map((fail) => `${fail.seq}\u0000${fail.text}`))
  const newFails = failsOf(autoText).filter((fail) => !fixedFails.has(`${fail.seq}\u0000${fail.text}`))
  const flatFixed = fixedText.replace(/\s+/g, ' ')
  const flatAuto = autoText.replace(/\s+/g, ' ')
  const newHard = region.census.hardFails.filter((line) => !flatFixed.includes(line) && flatAuto.includes(line))
  const newDiag = region.errorTargets
    .filter(({ lines }) => !lines.some((line) => flatFixed.includes(line)) && lines.some((line) => flatAuto.includes(line)))

  const tools = new Map()
  for (const row of newRows) tools.set(row.tool, (tools.get(row.tool) ?? 0) + 1)
  perSession.push({
    kind: region.kind,
    tokensFixed: estimateEntryTokens(fixedText),
    tokensAuto: estimateEntryTokens(autoText),
    newRows: newRows.length,
    newDiag: newDiag.length,
    newHard: newHard.length,
    tools,
  })
  for (const row of newRows) delta.rows.push({ session: region.kind, ...row })
  for (const fail of newFails) delta.fails.push({ session: region.kind, ...fail })
  for (const item of newDiag) {
    const fail = failsOf(autoText).find((candidate) => item.lines.some((line) => candidate.text.includes(line)))
    delta.diag.push({ session: region.kind, seq: item.seq, text: fail?.text ?? collapse(item.lines[0] ?? '') })
  }
  for (const line of newHard) {
    const owner = failsOf(autoText).find((fail) => fail.text.includes(line))
    delta.hard.push({ session: region.kind, seq: owner?.seq, text: line })
  }
}

console.log(`\n  where the delta comes from (factory → all pools, per session):`)
console.log(`  ${'session'.padEnd(29)}${'tok fixed'.padStart(10)}${'tok auto'.padStart(9)}`
  + `${'+addresses'.padStart(11)}${'+diag'.padStart(7)}${'+hard'.padStart(7)}`)
for (const row of perSession) {
  console.log(`  ${row.kind.padEnd(29)}${String(row.tokensFixed).padStart(10)}${String(row.tokensAuto).padStart(9)}`
    + `${String(row.newRows).padStart(11)}${String(row.newDiag).padStart(7)}${String(row.newHard).padStart(7)}`)
}
for (const { kind, reason } of excludedFromDelta) {
  console.log(`  ${kind.padEnd(29)}${'—'.padStart(10)}${'—'.padStart(9)}${'—'.padStart(11)}${'—'.padStart(7)}${'—'.padStart(7)}`)
  console.log(`    excluded: ${reason}`)
}
const toolTotals = new Map()
for (const row of delta.rows) toolTotals.set(row.tool, (toolTotals.get(row.tool) ?? 0) + 1)
console.log(`\n  the ${delta.rows.length} recovered addresses, by tool: `
  + [...toolTotals.entries()].sort((left, right) => right[1] - left[1])
    .map(([tool, count]) => `${tool} ${count}`).join(' · '))
console.log(`\n  the ${delta.diag.length} recovered diagnostics, verbatim:`)
for (const item of delta.diag) console.log(`    ${item.session} #${item.seq}  ${item.text.slice(0, 110)}`)
console.log(`\n  the ${delta.hard.length} recovered hard-failure lines, verbatim:`) 
for (const item of delta.hard) console.log(`    ${item.session} #${item.seq ?? '?'}  ${item.text}`)

console.log('\n══════════════════════════════════════════════════════════════════════')
console.log('2. USER TURNS: 37/37?')
console.log('══════════════════════════════════════════════════════════════════════')

const turnReport = []
for (const region of regions) {
  const text = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
  const tight = text.replace(/\s+\/\s+/g, '').replace(/\s+/g, '')
  const uLines = usersOf(text)
  const userMessages = []
  for (const { seq, message } of region.nodes) {
    if (message.role !== 'user') continue
    if ((message.content ?? []).some((block) => block.type === 'tool-result')) continue
    if (message.source?.kind !== undefined && message.source.kind !== 'user') continue
    userMessages.push({ seq, text: collapse(blockText(message.content)) })
  }
  for (const message of userMessages) {
    const marker = message.text.slice(0, 40)
    if (marker.length < 12) continue
    const covered = tight.includes(marker.replace(/\s+\/\s+/g, '').replace(/\s+/g, ''))
    // Which `U` entry this message produced, if any: entries open with the
    // message's own first characters, so an 8-character prefix identifies it.
    const head = message.text.slice(0, 8)
    const owned = uLines.find((line) => collapse(line).startsWith(head))
    turnReport.push({ session: region.kind, seq: message.seq, covered, text: message.text, u: owned })
  }
}
const coveredCount = turnReport.filter((item) => item.covered).length
console.log(`\n  ${coveredCount}/${turnReport.length} user turns present in the checkpoint`)
const missingTurns = turnReport.filter((item) => !item.covered)
// Why each missing turn is missing is a judgement, so it is written down here
// rather than left to whoever reads the number.
const TURN_REVIEW = {
  'dependency install failure#43': ['covered in substance; only an injected notice is absent',
    'the U entry opens with the request verbatim ("通过adb连接到我的手机，帮我找找里面人卫APP缓存的题库"); the marker misses because the message tail carries "⚠ Skill descriptions were shortened…" and the 40-character window crosses that join'],
  'dependency install failure#455': ['duplicate',
    'the U entry keeps the question; what is dropped is the same view-source URL pasted again with tracking parameters — already covered by #433, and `recall #455` returns it'],
}
for (const item of missingTurns) {
  const review = TURN_REVIEW[`${item.session}#${item.seq}`] ?? ['unclassified', '']
  item.review = review
  console.log(`\n  MISSING ${item.session} #${item.seq} — ${review[0]}`)
  console.log(`    full text : ${item.text.slice(0, 220)}`)
  console.log(`    U entry   : ${item.u === undefined ? '(none)' : item.u.slice(0, 160)}`)
  console.log(`    why       : ${review[1]}`)
}

console.log('\n══════════════════════════════════════════════════════════════════════')
console.log('3. THE SMALLEST CONFIGURATION THAT LOSES NOTHING')
console.log('══════════════════════════════════════════════════════════════════════')

// Binary search for the smallest pool value that keeps the property. The pools
// are monotone in what they admit, so this is exact up to one token.
const search = (holds, low, high) => {
  let lo = low
  let hi = high
  if (!holds(hi)) return null
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (holds(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

const ladder = []
const ladderSkipped = []
for (const region of regions) {
  try {
  const autoText = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
  const autoGraded = region.grade('auto', autoText)
  const targets = {
    diag: frac(autoGraded.diag).hit,
    hard: frac(autoGraded.hard).hit,
    users: frac(autoGraded.users).hit,
  }
  const at = (options) => {
    const text = region.render(options)
    return { text, tokens: estimateEntryTokens(text), row: region.grade('x', text) }
  }

  // Stage 1 — addressability. Only the row pool moves; the other two stay at
  // their factory values, so the step buys addresses and nothing else.
  const minIndex = search(
    (value) => renderIndexCheckpoint(region.nodes, { ...FIXED, indexBudget: value }).stats.elided === 0,
    16, 65536)
  const stage1 = { ...FIXED, indexBudget: minIndex ?? FIXED.indexBudget }

  // Stage 2 — diagnostics AND every hard-failure line. Constraining only the
  // diagnostic targets stopped the search at 73/73 while 7 hard lines were still
  // being dropped: a failed call can have its diagnosis kept while another
  // failure line from the same result is cut.
  const minDiag = search(
    (value) => {
      const row = region.grade('x', region.render({ ...stage1, diagnosticsBudget: value }))
      return frac(row.diag).hit === targets.diag && frac(row.hard).hit === targets.hard
    },
    16, 8192)
  const stage2 = { ...stage1, diagnosticsBudget: minDiag ?? FIXED.diagnosticsBudget }

  // Stage 3 — user turns. Two dimensions, so search the count and keep the
  // cheapest (budget, count) pair that reaches the shipped coverage.
  let minReq = null
  for (let count = 1; count <= 40; count += 1) {
    const budget = search(
      (value) => frac(region.grade('x', region.render({ ...stage2, requirementBudget: value, requirementCount: count })).users).hit === targets.users,
      16, 4096)
    if (budget === null) continue
    const tokens = estimateEntryTokens(region.render({ ...stage2, requirementBudget: budget, requirementCount: count }))
    if (minReq === null || tokens < minReq.tokens) minReq = { budget, count, tokens }
  }
  const stage3 = {
    ...stage2,
    requirementBudget: minReq?.budget ?? FIXED.requirementBudget,
    requirementCount: minReq?.count ?? FIXED.requirementCount,
  }

  const stages = [at(FIXED), at(stage1), at(stage2), at(stage3)]
  ladder.push({
    kind: region.kind,
    fixed: { tokens: stages[0].tokens, ...pick(stages[0].row) },
    s1: { tokens: stages[1].tokens, ...pick(stages[1].row) },
    s2: { tokens: stages[2].tokens, ...pick(stages[2].row) },
    minimal: { tokens: stages[3].tokens, ...pick(stages[3].row), options: stage3 },
    auto: { tokens: autoGraded.tokens, ...pick(autoGraded) },
    minIndex, minDiag, minReq,
  })
  } catch (error) {
    // The ladder starts from the factory requirement pool, which can be smaller
    // than one region's mandatory rules. `selectBudget` refuses to drop a rule,
    // so the refusal is recorded and the other regions still get their ladder.
    ladderSkipped.push({ kind: region.kind, reason: error instanceof Error ? error.message : String(error) })
  }
}
function pick(row) {
  return {
    addresses: row.tiers.pointed, total: row.tiers.total,
    diag: frac(row.diag).hit, diagTotal: frac(row.diag).total,
    hard: frac(row.hard).hit, hardTotal: frac(row.hard).total,
    users: frac(row.users).hit, userTotal: frac(row.users).total,
  }
}

const totalOf = (key) => sum(ladder, (row) => row[key].tokens)
const totalOfField = (key, field) => sum(ladder, (row) => row[key][field])

console.log(`\n  ${'session'.padEnd(29)}${'factory'.padStart(9)}${'+addr'.padStart(8)}${'+diag'.padStart(8)}${'+user'.padStart(8)}${'shipped'.padStart(9)}`)
for (const row of ladder) {
  console.log(`  ${row.kind.padEnd(29)}${String(row.fixed.tokens).padStart(9)}${String(row.s1.tokens).padStart(8)}`
    + `${String(row.s2.tokens).padStart(8)}${String(row.minimal.tokens).padStart(8)}${String(row.auto.tokens).padStart(9)}`)
}
console.log(`  ${'total'.padEnd(29)}${String(totalOf('fixed')).padStart(9)}${String(totalOf('s1')).padStart(8)}`
  + `${String(totalOf('s2')).padStart(8)}${String(totalOf('minimal')).padStart(8)}${String(totalOf('auto')).padStart(9)}`)
for (const { kind, reason } of ladderSkipped) {
  console.log(`  ${kind.padEnd(29)}${'—'.padStart(9)}${'—'.padStart(8)}${'—'.padStart(8)}${'—'.padStart(8)}${'—'.padStart(9)}`)
  console.log(`    no ladder: ${reason}`)
}

console.log(`\n  what each step buys, and its marginal cost:`)
const STEPS = [
  ['1. addressable results', 'fixed', 's1', 'addresses', 'address', 'addresses'],
  ['2. every diagnosis', 's1', 's2', 'diag', 'diagnostic', 'diagnostics'],
  ['3. every user turn the shipped pools keep', 's2', 'minimal', 'users', 'user turn', 'user turns'],
]
for (const [name, from, to, field, singular, plural] of STEPS) {
  const tokens = totalOf(to) - totalOf(from)
  const bought = totalOfField(to, field) - totalOfField(from, field)
  const hard = totalOfField(to, 'hard') - totalOfField(from, 'hard')
  console.log(`  ${name.padEnd(40)} ${tokens >= 0 ? '+' : '−'}${String(Math.abs(tokens)).padStart(6)} tok`
    + `  ${bought >= 0 ? '+' : '−'}${String(Math.abs(bought)).padStart(4)} ${plural}`
    + `${hard === 0 ? '' : `  (+${hard} failure lines)`}`
    + `  ⇒ ${bought === 0 ? '—' : `${(tokens / bought).toFixed(1)} tok/${singular}`}`)
}

console.log(`\n  coverage at each stage (5 sessions):`)
for (const [key, name] of [['fixed', 'factory pools'], ['s1', '+ addressability'],
  ['s2', '+ diagnostics'], ['minimal', '+ user turns'], ['auto', 'shipped (auto pools)']]) {
  console.log(`  ${name.padEnd(22)}tok ${String(totalOf(key)).padStart(6)}`
    + `  addr ${`${totalOfField(key, 'addresses')}/${totalOfField(key, 'total')}`.padStart(11)}`
    + `  diag ${`${totalOfField(key, 'diag')}/${totalOfField(key, 'diagTotal')}`.padStart(8)}`
    + `  hard ${`${totalOfField(key, 'hard')}/${totalOfField(key, 'hardTotal')}`.padStart(9)}`
    + `  user ${`${totalOfField(key, 'users')}/${totalOfField(key, 'userTotal')}`.padStart(7)}`)
}

// ── 3b. are the 73 "diagnostics" all worth the same? ───────────────────────

const quality = { real: { total: 0, hit: 0 }, fallback: { total: 0, hit: 0 } }
const fallbackExamples = []
for (const region of regions) {
  const text = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
  const flat = text.replace(/\s+/g, ' ')
  for (const target of region.errorTargets) {
    const bucket = target.real ? quality.real : quality.fallback
    bucket.total += 1
    if (target.lines.some((line) => flat.includes(line))) bucket.hit += 1
    else if (!target.real && fallbackExamples.length < 6) fallbackExamples.push(`${region.kind} #${target.seq}`)
  }
}
console.log(`\n  diagnostic quality: ${quality.real.hit}/${quality.real.total} name a failure (regex-shaped),`
  + ` ${quality.fallback.hit}/${quality.fallback.total} are isError fallback top lines`)
// The fallback bucket is not one thing: `Command exited with code 2` is a real
// failure signal, `=== 启动 app ===` is a section header from a script that
// returned non-zero. Counted apart so "73/73 diagnostics" is not read as 73
// compiler errors.
const fallbackTexts = []
for (const region of regions) {
  const text = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
  const flat = text.replace(/\s+/g, ' ')
  for (const target of region.errorTargets) {
    if (target.real) continue
    const kept = target.lines.filter((line) => flat.includes(line))
    if (kept.length > 0) fallbackTexts.push(kept[0])
  }
}
const signal = fallbackTexts.filter((line) => /Command exited with code|denied|Permission|not found/i.test(line))
const rejection = fallbackTexts.filter((line) => !/Command exited with code|denied|Permission|not found/i.test(line)
  && /Validation failed|was not executed|occurrences of|must be unique|Cannot |could not|No such|invalid/i.test(line))
console.log(`    of the ${fallbackTexts.length} fallbacks: ${signal.length} exit/permission,`
  + ` ${rejection.length} tool-call rejections,`
  + ` ${fallbackTexts.length - signal.length - rejection.length} are placeholders that name no failure`)
const placeholders = fallbackTexts.filter((line) => !signal.includes(line) && !rejection.includes(line))
if (placeholders.length > 0) console.log(`    placeholders: ${placeholders.slice(0, 6).map((l) => JSON.stringify(l)).join(' · ')}`)

// ── 3c. what a row costs, and what that leaves for the rest ────────────────

// A row is `#92 bash@91 tsc --noEmit !`. The address is `#92`; the `@91` says
// which call produced it; the argument says what it was about; `!` is a hint to
// read it first. Only the first is a hard constraint, so this prices the rest.
const variant = (text, mode, cap = 60) => text.split('\n').map((line) => {
  const match = ROW.exec(line)
  if (match === null) return line
  const [, seq, tool, call, arg, flag] = match
  const at = call === undefined ? '' : `@${call}`
  const full = arg ?? ''
  if (mode === 'shipped') return line
  if (mode === 'capped') {
    const short = full.length > cap ? `${full.slice(0, cap)}…` : full
    return `#${seq} ${tool}${at}${short.length === 0 ? '' : ` ${short}`}${flag ?? ''}`
  }
  if (mode === 'no flag') return `#${seq} ${tool}${at}${arg === undefined ? '' : ` ${arg}`}`
  if (mode === 'no arg') return `#${seq} ${tool}${at}${flag ?? ''}`
  return `#${seq} ${tool}`
}).join('\n')

const ROW_MODES = [
  ['#seq tool@call arg ! (60)', 'shipped'],
  ['arg capped at 32', 'capped', 32],
  ['arg capped at 16', 'capped', 16],
  ['#seq tool@call ! (no arg)', 'no arg'],
  ['#seq tool (bare)', 'bare'],
]
const rowCost = ROW_MODES.map(([label, mode, cap]) => {
  const rows = []
  for (const region of regions) {
    const text = region.render(optionsFor(region, { index: true, diagnostics: true, requirement: true }))
    const stripped = variant(text, mode, cap)
    const row = region.grade('x', stripped)
    rows.push({
      tokens: estimateEntryTokens(stripped),
      addresses: row.tiers.pointed,
      total: row.tiers.total,
      diag: frac(row.diag).hit,
      hard: frac(row.hard).hit,
      users: frac(row.users).hit,
    })
  }
  const total = (field) => sum(rows, (row) => row[field])
  return {
    label, tokens: total('tokens'), addresses: total('addresses'), total: total('total'),
    diag: total('diag'), hard: total('hard'), users: total('users'),
  }
})
console.log(`\n  row shape ladder (coverage already complete; only the row text changes):`)
for (const item of rowCost) {
  console.log(`  ${item.label.padEnd(26)}tok ${String(item.tokens).padStart(6)}`
    + `  addr ${`${item.addresses}/${item.total}`.padStart(11)}`
    + `  diag ${`${item.diag}/73`.padStart(6)}  hard ${`${item.hard}/134`.padStart(8)}`
    + `  ${item.tokens <= 15000 ? '≤ 15k' : item.tokens <= 20000 ? '≤ 20k' : '> 20k'}`)
}

// ── files ─────────────────────────────────────────────────────────────────

const md = [
  '# Ablation: where the index format\'s tokens went',
  '',
  `Generated by \`tests/ablation-pools.mjs\`. Five real sessions, ${sum(ladder, (row) => row.minimal.total)} results.`,
  '',
  '## 1. Recovered by growing the pools (factory → what the region needs)',
  '',
  `| session | tokens factory | tokens shipped | +addresses | +diagnostics | +hard lines |`,
  '|---|---|---|---|---|---|',
  ...perSession.map((row) => `| ${row.kind} | ${row.tokensFixed} | ${row.tokensAuto} | ${row.newRows} | ${row.newDiag} | ${row.newHard} |`),
  '',
  `### All ${delta.rows.length} recovered addresses`,
  '',
  '| session | result seq | tool | argument | flagged |',
  '|---|---|---|---|---|',
  ...delta.rows.map((row) => `| ${row.session} | #${row.seq} | ${row.tool} | \`${row.arg.replace(/\|/g, '\\|')}\` | ${row.flagged ? '!' : ''} |`),
  '',
  `### All ${delta.diag.length} recovered diagnostics (verbatim)`,
  '',
  ...delta.diag.map((row) => `- ${row.session} \`#${row.seq}\` — \`${row.text}\``),
  '',
  `### All ${delta.hard.length} recovered hard-failure lines (verbatim)`,
  '',
  ...delta.hard.map((row) => `- ${row.session} \`#${row.seq ?? '?'}\` — \`${row.text}\``),
  '',
  '## 2. User turns',
  '',
  `Covered ${coveredCount}/${turnReport.length}. Still missing:`,
  '',
  ...missingTurns.flatMap((item) => [
    `### ${item.session} #${item.seq}`,
    '',
    '```',
    item.text.slice(0, 400),
    '```',
    '',
    `U entry: ${item.u === undefined ? '*(none)*' : `\`${item.u.slice(0, 200)}\``}`,
    '',
  ]),
  '## 3. Smallest configuration that loses nothing',
  '',
  '| session | factory | +addr | +diag | +user | shipped | min index | min diag | min req |',
  '|---|---|---|---|---|---|---|---|---|',
  ...ladder.map((row) => `| ${row.kind} | ${row.fixed.tokens} | ${row.s1.tokens} | ${row.s2.tokens} `
    + `| ${row.minimal.tokens} | ${row.auto.tokens} `
    + `| ${row.minIndex} | ${row.minDiag} | ${row.minReq?.budget ?? '—'}/${row.minReq?.count ?? '—'} |`),
  '',
  '## 4. Row shape ladder (coverage complete, only row text changes)',
  '',
  '| row | tokens | addresses | diag | hard | budget |',
  '|---|---|---|---|---|---|',
  ...rowCost.map((item) => `| \`${item.label}\` | ${item.tokens} | ${item.addresses}/${item.total} `
    + `| ${item.diag}/73 | ${item.hard}/134 | ${item.tokens <= 15000 ? '≤ 15k' : item.tokens <= 20000 ? '≤ 20k' : '> 20k'} |`),
  '',
  '## 5. Diagnostic quality',
  '',
  `- ${quality.real.hit}/${quality.real.total} name a failure (a regex-shaped line)`,
  `- ${quality.fallback.hit}/${quality.fallback.total} are isError fallback top lines, of which`
  + ` ${signal.length} are exit/permission, ${rejection.length} are tool-call rejections,`
  + ` and ${placeholders.length} name no failure at all`,
  `- placeholders: ${placeholders.map((line) => `\`${line}\``).join(' · ')}`,
]
const artifacts = fileURLToPath(new URL('../../artifacts', import.meta.url))
mkdirSync(artifacts, { recursive: true })
writeFileSync(join(artifacts, 'ablation-delta.md'), md.join('\n'))
console.log(`\nwrote ${join(artifacts, 'ablation-delta.md')}`)

// ── page ──────────────────────────────────────────────────────────────────

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const num = (value) => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const gridRows = grid.map((row) => `<tr${row.label.startsWith('all pools') ? ' class="pick"' : ''}>
  <td><code>${esc(row.label)}</code></td><td class="n">${num(row.tokens)}</td>
  <td class="n">${row.addresses}/${row.total}</td><td class="n">${row.diag}/${row.diagTotal}</td>
  <td class="n">${row.hard}/${row.hardTotal}</td><td class="n">${row.users}/${row.userTotal}</td>
  <td class="n">${row.tokens === grid[0].tokens ? '—' : `+${num(row.tokens - grid[0].tokens)}`}</td></tr>`).join('')

const sessionRows = perSession.map((row) => `<tr><td>${esc(row.kind)}</td>
  <td class="n">${num(row.tokensFixed)}</td><td class="n">${num(row.tokensAuto)}</td>
  <td class="n">${row.newRows}</td><td class="n">${row.newDiag}</td><td class="n">${row.newHard}</td></tr>`).join('')

const diagRows = delta.diag.map((row) => `<tr><td>${esc(row.session)}</td>
  <td class="n">#${row.seq}</td><td><code>${esc(row.text)}</code></td></tr>`).join('')

const hardBySession = new Map()
for (const row of delta.hard) hardBySession.set(row.session, [...(hardBySession.get(row.session) ?? []), row])
const hardRows = [...hardBySession.entries()].map(([session, rows]) => `<tr><td>${esc(session)}</td>
  <td class="n">${rows.length}</td><td><code>${esc(rows.slice(0, 3).map((item) => `#${item.seq} ${item.text}`).join(' · '))}${rows.length > 3 ? ' …' : ''}</code></td></tr>`).join('')

const stageRows = [['factory pools', 'fixed'], ['+ addressability', 's1'], ['+ diagnostics', 's2'],
  ['+ user turns', 'minimal'], ['shipped (auto pools)', 'auto']].map(([label, key]) => `<tr${key === 'minimal' ? ' class="pick"' : ''}>
  <td>${label}</td><td class="n">${num(totalOf(key))}</td>
  <td class="n">${totalOfField(key, 'addresses')}/${totalOfField(key, 'total')}</td>
  <td class="n">${totalOfField(key, 'diag')}/${totalOfField(key, 'diagTotal')}</td>
  <td class="n">${totalOfField(key, 'hard')}/${totalOfField(key, 'hardTotal')}</td>
  <td class="n">${totalOfField(key, 'users')}/${totalOfField(key, 'userTotal')}</td></tr>`).join('')

const rowCostRows = rowCost.map((item) => `<tr><td><code>${esc(item.label)}</code></td>
  <td class="n">${num(item.tokens)}</td><td class="n">${item.addresses}/${item.total}</td>
  <td class="n">${item.diag}/73</td><td class="n">${item.hard}/134</td>
  <td class="n">${item.tokens <= 15000 ? '≤ 15k' : item.tokens <= 20000 ? '≤ 20k' : '> 20k'}</td></tr>`).join('')

const missingRows = missingTurns.map((item) => `<tr><td>${esc(item.session)}</td><td class="n">#${item.seq}</td>
  <td>${esc(item.review[0])}</td><td><code>${esc(item.text.slice(0, 90))}</code></td></tr>`).join('')

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>index 格式消融实验</title>
<style>
  :root { color-scheme: light; }
  body { margin: 32px auto; max-width: 1080px; padding: 0 20px;
    font: 14px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 20px; font-weight: 650; }
  h2 { font-size: 15px; margin: 30px 0 8px; font-weight: 650; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #eaeef2; text-align: left; white-space: nowrap; }
  th { font-weight: 600; color: #57606a; font-size: 11.5px; border-bottom: 1px solid #d0d7de; }
  td.n, th.n { text-align: right; }
  tr.pick td { background: #f6f8fa; font-weight: 600; }
  code { font: 12px/1.4 ui-monospace, Consolas, monospace; background: #f6f8fa; padding: 1px 4px; border-radius: 3px; }
  .note { color: #6a737d; font-size: 12px; margin: 6px 0 0; }
</style></head><body>
<h1>index 格式消融实验</h1>

<h2>1 池子扩张买到了什么（5 段真实会话 / 1,304 结果）</h2>
<table><thead><tr><th>配置</th><th class="n">tokens</th><th class="n">可寻址</th>
<th class="n">诊断</th><th class="n">硬失败行</th><th class="n">用户轮</th><th class="n">Δtok</th></tr></thead>
<tbody>${gridRows}</tbody></table>
<table style="margin-top:18px"><thead><tr><th>会话</th><th class="n">tok 固定池</th><th class="n">tok 全按内容</th>
<th class="n">+可寻址</th><th class="n">+诊断</th><th class="n">+硬失败行</th></tr></thead>
<tbody>${sessionRows}</tbody></table>
<p class="note">新增地址 ${delta.rows.length} 条（bash ${toolTotals.get('bash') ?? 0} · edit ${toolTotals.get('edit') ?? 0} · read ${toolTotals.get('read') ?? 0}），
逐条清单见 <code>ablation-delta.md</code>。</p>

<h2>1b 新增的 ${delta.diag.length} 条诊断（逐字）</h2>
<table><thead><tr><th>会话</th><th class="n">seq</th><th>行</th></tr></thead><tbody>${diagRows}</tbody></table>

<h2>1c 新增的 ${delta.hard.length} 条硬失败行（按会话）</h2>
<table><thead><tr><th>会话</th><th class="n">条数</th><th>样例</th></tr></thead><tbody>${hardRows}</tbody></table>

<h2>2 用户轮 ${coveredCount}/${turnReport.length}</h2>
<table><thead><tr><th>会话</th><th class="n">seq</th><th>判定</th><th>原文开头</th></tr></thead>
<tbody>${missingRows}</tbody></table>

<h2>3 分阶段预算（每级都加满一项，其余不动）</h2>
<table><thead><tr><th>阶段</th><th class="n">tokens</th><th class="n">可寻址</th><th class="n">诊断</th>
<th class="n">硬失败行</th><th class="n">用户轮</th></tr></thead><tbody>${stageRows}</tbody></table>

<h2>4 行形态阶梯（覆盖已满分，只改行文本）</h2>
<table><thead><tr><th>行</th><th class="n">tokens</th><th class="n">可寻址</th><th class="n">诊断</th>
<th class="n">硬失败行</th><th class="n">预算</th></tr></thead><tbody>${rowCostRows}</tbody></table>

<h2>5 诊断质量</h2>
<table><thead><tr><th>类别</th><th class="n">条数</th></tr></thead><tbody>
<tr><td>有可命名失败（正则命中）</td><td class="n">${quality.real.total}</td></tr>
<tr><td>isError 兜底首行 · 退出码/权限</td><td class="n">${signal.length}</td></tr>
<tr><td>isError 兜底首行 · 工具调用被拒</td><td class="n">${rejection.length}</td></tr>
<tr><td>isError 兜底首行 · 不含失败信息</td><td class="n">${placeholders.length}</td></tr>
</tbody></table>
<p class="note">${placeholders.map((line) => `<code>${esc(line)}</code>`).join(' · ')}</p>
</body></html>`

writeFileSync(join(artifacts, 'ablation-pools.html'), html)
console.log(`wrote ${join(artifacts, 'ablation-pools.html')}`)
