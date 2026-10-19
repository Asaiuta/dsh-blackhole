// The same matrix, on sessions nobody chose to make the format look good.
//
// The single real session in eval-formats.mjs is a compaction-plugin session —
// a plausible objection is that the index format happens to suit it. This
// sweep picks five recorded sessions of four different shapes (compile repair
// in two languages, test triage, multi-file refactor, dependency install
// failure) and runs the identical measurement on each.
//
// Run: node tests/eval-sessions.mjs
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { loadDcp, run, rowLine, toPiMessages, HEAD } from './eval-run.mjs'
import { sessionFromFile } from './eval-fixtures.mjs'

const ROOT = join(homedir(), '.pi', 'agent', 'sessions')

const SESSIONS = [
  {
    kind: 'compile-fix · TypeScript',
    dir: '--D--AI-云服务器--',
    stamp: '2026-08-14T16-16-11-598Z',
    because: '32x error TS2339 (Schema.optional) — a type-level break repaired across config.ts',
  },
  {
    kind: 'compile-fix · Rust',
    dir: '--D--AI-audio-engine-core--',
    stamp: '2026-07-26T10-41-20-258Z',
    because: '80x error[E04xx] (undefined types in a new module) — a whole-module bring-up',
  },
  {
    kind: 'test-triage · cargo test',
    dir: '--D--AI-AudioPlayer--',
    stamp: '2026-08-12T07-20-01-690Z',
    because: '7x test result: FAILED + AssertionError — one failing test chased through the build',
  },
  {
    kind: 'multi-file refactor',
    dir: '--D--AI-new-api--',
    stamp: '2026-07-16T14-01-08-555Z',
    because: '29 distinct files edited, almost no compile errors — reads dominate, writes accumulate',
  },
  {
    kind: 'dependency install failure',
    dir: '--D--AI-云服务器--',
    stamp: '2026-07-27T10-03-29-901Z',
    because: 'pip "Could not find a version that satisfies the requirement mitmproxy", 5 failed installs',
  },
]

const resolve = (session) => {
  const dir = join(ROOT, session.dir)
  if (!existsSync(dir)) return null
  const file = readdirSync(dir).filter((f) => f.endsWith('.jsonl') && f.startsWith(session.stamp)).sort()[0]
  return file === undefined ? null : join(dir, file)
}

const frac = (text) => {
  const [hit, total] = String(text).split('/').map(Number)
  return { hit: Number.isFinite(hit) ? hit : 0, total: Number.isFinite(total) ? total : 0 }
}

const dcp = await loadDcp()
const reports = []
for (const session of SESSIONS) {
  const file = resolve(session)
  if (file === null) {
    console.log(`(missing session ${session.dir}/${session.stamp} — skipped)`)
    continue
  }
  const fixture = sessionFromFile(file)
  if (fixture === null) {
    console.log(`(session ${session.stamp} has too few messages — skipped)`)
    continue
  }
  const report = run(session.kind, fixture.nodes, toPiMessages(fixture.nodes), dcp, { quiet: true })
  report.kind = session.kind
  report.because = session.because
  report.sourceFile = file
  reports.push(report)

  console.log(`\n=== ${session.kind} ===`)
  console.log(`nodes ${report.meta.nodes} | shadow ${report.meta.shadow} tok | cap ${report.meta.cap}`
    + ` | results ${report.meta.results} | failed calls ${report.meta.errorResults}`
    + ` | hard lines ${report.meta.hardLines} | user turns ${report.meta.userTurns}`)
  console.log(`because: ${session.because}`)
  console.log(HEAD)
  for (const row of report.rows) console.log(rowLine(row))
  for (const note of report.notes) console.log(`  note: ${note}`)
}

// ── the cross-session answer: does any implementation win on average, and does
//    the winner change when the session kind changes? ───────────────────────

const KEYS = reports[0]?.rows.map((row) => ({ key: row.key, label: row.label })) ?? []
const aggregate = KEYS.map(({ key, label }) => {
  const rows = reports.map((report) => report.rows.find((row) => row.key === key)).filter(Boolean)
  const sum = (get) => rows.reduce((acc, row) => acc + get(row), 0)
  const diag = rows.reduce((acc, row) => {
    const f = frac(row.diag); acc.hit += f.hit; acc.total += f.total; return acc
  }, { hit: 0, total: 0 })
  const hard = rows.reduce((acc, row) => {
    const f = frac(row.hard); acc.hit += f.hit; acc.total += f.total; return acc
  }, { hit: 0, total: 0 })
  const users = rows.reduce((acc, row) => {
    const f = frac(row.users); acc.hit += f.hit; acc.total += f.total; return acc
  }, { hit: 0, total: 0 })
  const pointed = rows.reduce((acc, row) => acc + (row.tiers?.pointed ?? 0), 0)
  const results = rows.reduce((acc, row) => acc + (row.tiers?.total ?? 0), 0)
  return {
    key,
    // A cap-dependent label ("dcp (iso 32269)") differs per session, so the
    // aggregate shows the stable part instead of pretending it is one row.
    label: rows.length === reports.length && rows.every((row) => row.label === label) ? label
      : label.replace(/\(iso \d+\)/, '(iso cap)'),
    sessions: rows.length,
    tokens: sum((row) => row.tokens),
    mean: Math.round(sum((row) => row.tokens) / Math.max(1, rows.length)),
    diag, hard, users, pointed, results,
    ratio: sum((row) => row.ratio) / Math.max(1, rows.length),
  }
})

const ranked = [...aggregate].sort((left, right) => left.tokens - right.tokens)
const bestDiag = [...aggregate].sort((left, right) => (right.diag.hit - left.diag.hit)
  || (right.hard.hit - left.hard.hit))

console.log('\n=== cross-session aggregate ===')
const AHEAD = `  ${'implementation'.padEnd(27)}${'tokens'.padStart(10)}${'mean'.padStart(8)}${'x'.padStart(8)}`
  + `${'addresses'.padStart(11)}${'user'.padStart(9)}${'diag'.padStart(9)}${'hard'.padStart(9)}`
console.log(`  sessions ${reports.length} | results ${aggregate[0].results} | ${reports.map((r) => r.kind).join(' · ')}`)
console.log(AHEAD)
for (const row of ranked) {
  // `n/a`, not `0/0`. An implementation with no address space at all (dcp emits
  // no `#seq`) and one whose addresses point somewhere else (ledger: 0 of 1304)
  // are different facts, and `0/0` vs `0/1304` in the same column read as the
  // same kind of number.
  const addresses = row.results === 0 ? 'n/a' : `${row.pointed}/${row.results}`
  console.log(`  ${row.label.padEnd(27)}${String(row.tokens).padStart(10)}${String(row.mean).padStart(8)}`
    + `${row.ratio.toFixed(3).padStart(8)}${addresses.padStart(11)}`
    + `${`${row.users.hit}/${row.users.total}`.padStart(9)}`
    + `${`${row.diag.hit}/${row.diag.total}`.padStart(9)}`
    + `${`${row.hard.hit}/${row.hard.total}`.padStart(9)}`)
}

// Which implementation wins each session on "all diagnoses + all hard lines kept",
// then lowest tokens? This is the question a single session cannot answer.
const winners = reports.map((report) => {
  const eligible = report.rows.filter((row) => {
    const diag = frac(row.diag)
    const hard = frac(row.hard)
    const total = row.tiers?.total ?? 0
    const pointed = row.tiers?.pointed ?? 0
    // Eligible = every failed call diagnosable AND every result addressable.
    // Half-addressed formats are excluded on purpose: at 58% pointed, the fixed
    // pool looked "cheapest winner" of the refactor session while 100 results
    // had no address at all. Cheap and incomplete is not a winner. `total > 0`
    // keeps a format with no address space (dcp) from being "fully addressable"
    // by the empty-set reading of 0 === 0.
    return diag.total > 0 && diag.hit === diag.total && hard.hit === hard.total
      && total > 0 && pointed === total
  })
  const winner = [...eligible].sort((left, right) => left.tokens - right.tokens)[0]
  return {
    kind: report.kind,
    winner: winner?.label ?? '(nobody: no format kept every diagnosis with addresses)',
    tokens: winner?.tokens ?? 0,
    cheapest: [...report.rows].sort((left, right) => left.tokens - right.tokens)[0]?.label ?? '',
  }
})
console.log('\n=== per-session winner (keeper of every diagnosis, then cheapest) ===')
for (const row of winners) console.log(`  ${row.kind.padEnd(28)}${String(row.tokens).padStart(8)} tok  ${row.winner}`)
const tally = new Map()
for (const row of winners) tally.set(row.winner, (tally.get(row.winner) ?? 0) + 1)
console.log(`  tally: ${[...tally.entries()].map(([name, n]) => `${n}x ${name}`).join(' · ')}`)

// ── page ───────────────────────────────────────────────────────────────────

const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const COLUMNS = [
  ['implementation', (row) => row.label, 'text'],
  ['tokens', (row) => row.tokens, 'num'],
  ['x', (row) => row.ratio.toFixed(3), 'num'],
  ['addresses', (row) => row.refs, 'num'],
  ['user', (row) => row.users, 'num'],
  ['diag', (row) => row.diag, 'num'],
  ['hard', (row) => row.hard, 'num'],
  ['pointed/super/blind', (row) => (row.tiers === null ? '—'
    : `${row.tiers.pointed}/${row.tiers.superseded}/${row.tiers.blind}`), 'num'],
  ['ent/1k', (row) => row.density.toFixed(1), 'num'],
]

const sectionOf = (report) => {
  const body = report.rows.map((row) => {
    const cells = COLUMNS.map(([key, get, kind]) => {
      const cls = [kind === 'num' ? 'n' : '', key === 'implementation' && row.label.startsWith('index') ? 'hl' : '']
        .filter(Boolean).join(' ')
      return `<td class="${cls}">${esc(get(row))}</td>`
    }).join('')
    return `<tr class="${row.label.startsWith('index') ? 'pick' : ''}">${cells}</tr>`
  }).join('')
  const head = COLUMNS.map(([key]) => `<th class="${key === 'implementation' ? '' : 'n'}">${esc(key)}</th>`).join('')
  return `<section>
  <h2>${esc(report.kind)}<span class="tag">${report.meta.nodes} 节点 · 原文 ${report.meta.shadow} tok
    · ${report.meta.results} 结果 · ${report.meta.errorResults} 失败调用 · ${report.meta.hardLines} 硬失败行
    · ${report.meta.userTurns} 用户轮</span></h2>
  <p class="meta">${esc(report.because)}</p>
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
</section>`
}

const aggregateRows = ranked.map((row) => `<tr class="${row.label.startsWith('index') ? 'pick' : ''}">
  <td class="${row.label.startsWith('index') ? 'hl' : ''}">${esc(row.label)}</td>
  <td class="n">${row.tokens}</td><td class="n">${row.mean}</td><td class="n">${row.ratio.toFixed(3)}</td>
  <td class="n">${row.pointed}/${row.results}</td>
  <td class="n">${row.users.hit}/${row.users.total}</td>
  <td class="n">${row.diag.hit}/${row.diag.total}</td><td class="n">${row.hard.hit}/${row.hard.total}</td>
</tr>`).join('')

const winnerRows = winners.map((row) => `<tr><td>${esc(row.kind)}</td>
  <td class="n">${row.tokens || ''}</td><td>${esc(row.winner)}</td>
  <td class="dim">${esc(row.cheapest)}</td></tr>`).join('')

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>零 LLM 压缩：独立会话复测</title>
<style>
  :root { color-scheme: light; }
  body { margin: 32px auto; max-width: 1120px; padding: 0 20px;
    font: 14px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 4px; font-weight: 650; }
  .sub { color: #6a737d; font-size: 12.5px; margin: 0 0 22px; }
  h2 { font-size: 14px; margin: 28px 0 4px; font-weight: 650; }
  h2 .tag { font-weight: 400; color: #57606a; font-size: 11.5px; margin-left: 10px; }
  .meta { color: #57606a; font-size: 12px; margin: 0 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #eaeef2; text-align: left; white-space: nowrap; }
  th { font-weight: 600; color: #57606a; font-size: 11.5px; border-bottom: 1px solid #d0d7de; }
  td.n, th.n { text-align: right; }
  tr.pick td { background: #f0f7ff; }
  td.hl { font-weight: 650; }
  .split { margin-top: 34px; padding-top: 18px; border-top: 1px dashed #d0d7de; }
  code { font: 12px/1.4 ui-monospace, Consolas, monospace; background: #f6f8fa; padding: 1px 4px; border-radius: 3px; }
  td.dim { color: #8b949e; }
</style></head><body>
<h1>零 LLM 压缩：独立会话复测</h1>
<p class="sub">五段真实录制会话，四类开发场景，同一把尺子。数字由 <code>tests/eval-sessions.mjs</code> 现算。
生成于 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}</p>
${reports.map(sectionOf).join('\n')}
<div class="split">
<h2>跨会话汇总<span class="tag">${reports.length} 段会话合计</span></h2>
<table><thead><tr><th>implementation</th><th class="n">tokens</th><th class="n">mean</th><th class="n">x</th>
<th class="n">addresses</th><th class="n">user</th><th class="n">diag</th><th class="n">hard</th></tr></thead>
<tbody>${aggregateRows}</tbody></table>
<h2>每段会话的胜者<span class="tag">先要求全部诊断 + 全部硬失败行，再比 token</span></h2>
<table><thead><tr><th>session</th><th class="n">tokens</th><th>winner (all diagnoses + addresses)</th>
<th>cheapest overall</th></tr></thead>
<tbody>${winnerRows}</tbody></table>
</div>
</body></html>`

const outPath = process.env.SESSIONS_HTML
  ?? fileURLToPath(new URL('../../artifacts/zero-llm-sessions.html', import.meta.url))
mkdirSync(fileURLToPath(new URL('../../artifacts', import.meta.url)), { recursive: true })
writeFileSync(outPath, html)
console.log(`\nwrote ${outPath}`)
