/**
 * Zero-LLM comparison matrix: every implementation measurable offline, on the
 * same source region, with one yardstick. Read-only analysis, no assertions.
 *
 * Rows (all deterministic, no endpoint, no key):
 *   instant        this repo — hybrid local compile with `briefEntries`
 *   structured     this repo — blackhole AST compile, no brief feedback
 *   ledger         this repo — verbatim atom ledger (as shipped, and iso-token)
 *   index          this repo — address index: one `#seq` row per result, verbatim
 *                  diagnostics, verbatim user instructions, no prose
 *   dcp            `@aiwayds/dsh-dcp` deterministic backend (default / iso / wide)
 *   pi-brief       upstream pi `blackhole brief` compiler, vendored under tests/equivalence
 *
 * Excluded, with the evidence rather than a silent omission:
 *   - `algal generateBestEffortLocalSummary`: its local fallback calls
 *     `complete()` — an LLM path wearing a local name.
 *   - `dsh-argp`: a pruning engine, not a summarizer. `compactRegion` returns a
 *     mutated session surface and never emits checkpoint text; the degradation
 *     chain ends at `force_prune` (delete), and `degradationStrategy:'summarize'`
 *     needs an `agent`. Nothing to render, so nothing to measure.
 *   - `dsh-context-lens`: per-tool-output AST skeletonization + build-log
 *     compression. Never sees the whole transcript.
 *   - `dsh-plugin-save-token`: structure-aware payload compression + TOON
 *     encoding; it only *triggers* compaction via `ctx.get('compaction')`
 *     ("compaction assist, off by default") — it has no summarizer of its own.
 *   - `dsh-compaction` / `dsh-snapcompact`: a reserved name and a metadata-only
 *     market entry here, so there is no package body to run offline.
 *   - the remote Responses v2 branch and the native LLM summarizer: both need a
 *     live endpoint. Behaviour is in tests/equivalence/FIDELITY.md instead.
 *
 * Two shape concessions, both stated because they move the numbers:
 *   1. `dcp` only reads first-class `role: 'tool'` results (its `textOf` and
 *      `resultFirstLine` filter top-level `type === 'text'`, and the `role:
 *      'tool'` branch is the only one that collects errors). Every path is
 *      therefore fed `toFirstClass()`, and the legacy-shape delta is printed as
 *      a footnote so the defect is visible instead of silently penalising dcp.
 *   2. `pi-brief` speaks its own vocabulary; it gets `toPiMessages()` (synthetic
 *      fixtures) or the native transcript (real session). Its addresses are
 *      message indices `(#N)`, not transcript seqs — counted in the same pointer
 *      column, because both are resolvable, but never compared as equal.
 *
 * Metrics, identical definition for every row:
 *   tokens   our estimator (`estimateEntryTokens`) over the rendered checkpoint
 *   x        tokens / shadow, shadow = same estimator over the source region
 *   ptrs     explicit addresses only: `seq N`, `-> result N`, a `W <seq>` row,
 *            or pi's `(#N)`. Elision *spans* (`seqs 3-40`) are not addresses
 *   user     user turns whose first 40 chars survive verbatim
 *   files    file-like entities kept verbatim, by where they came from:
 *            user text / assistant prose / tool-call arguments / tool results
 *   err1     literal first line of each isError result kept — a floor, not a
 *            score: on the real session most of those first lines are `/**` or
 *            `OK: ...`, so keeping them proves nothing
 *   diag     failed calls whose own diagnosis survives: its hard lines, or its
 *            top line when the neutral regex knows none of them
 *   errs     hard-failure lines kept, judged by a NEUTRAL regex copied below
 *            from src/ledger.ts — not by any implementation's own extractor,
 *            and not by `isError` (which flags `OK: ...` output as errors too)
 *   vis      tool results pointed / superseded-by-a-live-call-row / blind
 *   ent/1k   verbatim entities kept per 1k checkpoint tokens
 *
 * Run: node tests/eval-formats.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compileBrief, normalize as normalizeBrief } from './equivalence/blackhole-brief-bundle.mjs'
import { loadDcp, run, toPiMessages } from './eval-run.mjs'
import { buildCodingSession, buildLongSession, buildRealSession, loadPiMessages } from './eval-fixtures.mjs'

// Every yardstick (collectFiles, HARD_FAIL, blockText, refsOf, sourceCensus)
// lives in eval-census.mjs so that this matrix and the index experiment grade
// checkpoints with one definition instead of two drifting copies; the row
// renderer and the per-implementation invocation live in eval-run.mjs so that
// the independent-session sweep (eval-sessions.mjs) measures exactly this.

const dcp = await loadDcp()
if (dcp === null) console.log('(dcp package not found — set DCP_PKG to its lib/summarizer.js; dcp rows skipped)')

const coding = buildCodingSession()
const reports = [run('coding-session (synthetic)', coding.nodes, toPiMessages(coding.nodes), dcp)]
const long = buildLongSession()
reports.push(run('long-session-cap (synthetic)', long.nodes, toPiMessages(long.nodes), dcp))
const real = buildRealSession()
if (real !== null) {
  console.log(`\n(real session source: ${real.sourceFile})`)
  reports.push(run('real-session (pi transcript)', real.nodes, loadPiMessages(real.sourceFile), dcp))
} else {
  console.log('\n(no real session fixture available)')
}

console.log(`
columns: x = tokens/shadow | ptrs = explicit addresses | user = first 40 chars of a
user turn kept | src-user/asst/args/res = file-like entities kept verbatim, by source
| err1 = literal first line of each isError result kept | diag = failed calls whose
own diagnosis survives (its hard lines, or its top line when the regex knows none)
| hard = distinct hard-failure lines kept, judged by the corrected neutral regex
| p/s/b = results pointed / superseded by a live call row / blind
| ent/1k = entities per 1k tokens.

three error columns on purpose. err1 is a floor, not a score: on the real session the
literal first lines of the 18 failed calls include "/**", "# @deepseek-ai/...", "OK:
compiler unit (...)..." and "node:internal/modules/run_main:107" — a design can keep
every one of those and still lose the TypeScript errors they were printing, which is
why hard exists; and a design can keep every hard line and still hide the five
app-level failures whose whole diagnosis is their top line, which is why diag exists.
Averaging any two of them hides exactly the difference that matters.

index quotes no file paths by construction (a row is tool + short argument), so its
ent/1k counts only paths that happen to sit inside a short command or a diagnostic
line. That is the trade it makes: 152 addresses and 18/18 diagnoses for 2,858 tokens.
dcp emits no addresses, so its ptrs is 0 rather than low, and its p/s/b is n/a.
ledger's p/s/b is computed, not n/a: its write rows are real addresses, but only
call rows survive there, so results ride on supersession rather than pointers.
pi-brief's addresses are message indices (#N), ours are transcript seqs.`)

// ── the same numbers as a page, because a 14-column table wraps in a terminal ──

const htmlPath = process.env.MATRIX_HTML
  ?? fileURLToPath(new URL('../../artifacts/zero-llm-matrix.html', import.meta.url))
const esc = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const COLUMNS = [
  ['path', (row) => row.label, 'text'],
  ['tokens', (row) => row.tokens, 'num'],
  ['x', (row) => row.ratio.toFixed(3), 'num'],
  ['addresses', (row) => row.refs, 'num'],
  ['user', (row) => row.users, 'num'],
  ['files u/a/arg/res', (row) => `${row.keptFiles.user}/${row.keptFiles.assistant}`
    + `/${row.keptFiles.toolArgs}/${row.keptFiles.toolResult}`, 'num'],
  ['err1', (row) => row.errors, 'num'],
  ['diag', (row) => row.diag, 'num'],
  ['hard', (row) => row.hard, 'num'],
  ['pointed/super/blind', (row) => (row.tiers === null ? '—'
    : `${row.tiers.pointed}/${row.tiers.superseded}/${row.tiers.blind}`), 'num'],
  ['ent/1k', (row) => row.density.toFixed(1), 'num'],
]

const sectionOf = (report) => {
  const body = report.rows.map((row) => {
    const cells = COLUMNS.map(([key, get, kind]) => {
      const cls = [kind === 'num' ? 'n' : '', key === 'path' && row.label.startsWith('index') ? 'hl' : '']
        .filter(Boolean).join(' ')
      return `<td class="${cls}">${esc(get(row))}</td>`
    }).join('')
    return `<tr class="${row.label.startsWith('index') ? 'pick' : ''}">${cells}</tr>`
  }).join('')
  const head = COLUMNS.map(([key]) => `<th class="${key === 'path' ? '' : 'n'}">${esc(key)}</th>`).join('')
  const files = Object.entries(report.meta.files).map(([key, n]) => `${key} ${n}`).join(' · ')
  const notes = report.notes.map((note) => `<li>${esc(note)}</li>`).join('')
  return `<section>
  <h2>${esc(report.name)}</h2>
  <p class="meta">${report.meta.nodes} 节点 · 原文 ${report.meta.shadow} tok · 预算 ${report.meta.cap} tok
    · 工具结果 ${report.meta.results} · 失败调用 ${report.meta.errorResults} · 硬失败行 ${report.meta.hardLines}
    · 用户轮次 ${report.meta.userTurns} · 文件实体 ${esc(files)}</p>
  <table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>
  ${notes.length === 0 ? '' : `<ul class="notes">${notes}</ul>`}
</section>`
}

const html = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>零 LLM 压缩：全实现横向对比</title>
<style>
  :root { color-scheme: light; }
  body { margin: 32px auto; max-width: 1180px; padding: 0 20px;
    font: 14px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; background: #fff; }
  h1 { font-size: 20px; margin: 0 0 4px; font-weight: 650; }
  .sub { color: #6a737d; font-size: 12.5px; margin: 0 0 24px; }
  h2 { font-size: 14px; margin: 30px 0 6px; font-weight: 650; }
  .meta { color: #57606a; font-size: 12px; margin: 0 0 10px; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
  th, td { padding: 6px 8px; border-bottom: 1px solid #eaeef2; text-align: left; white-space: nowrap; }
  th { font-weight: 600; color: #57606a; font-size: 11.5px; border-bottom: 1px solid #d0d7de; }
  td.n, th.n { text-align: right; }
  tr.pick td { background: #f0f7ff; }
  td.hl { font-weight: 650; }
  ul.notes { margin: 8px 0 0; padding-left: 18px; color: #57606a; font-size: 12px; }
  footer { margin-top: 32px; padding-top: 14px; border-top: 1px solid #eaeef2; color: #57606a; font-size: 12px; line-height: 1.7; }
  code { font: 12px/1.4 ui-monospace, Consolas, monospace; background: #f6f8fa; padding: 1px 4px; border-radius: 3px; }
</style></head><body>
<h1>零 LLM 压缩：全实现横向对比</h1>
<p class="sub">同一段被压缩区域，同一把尺子。数字全部由 <code>tests/eval-formats.mjs</code> 从渲染结果现算，
不是任何实现的自我报告。生成于 ${new Date().toISOString().slice(0, 16).replace('T', ' ')}</p>
${reports.map(sectionOf).join('\n')}
<footer>
<b>列义</b>　tokens 估算器对检查点的计数 · x = tokens/原文 · addresses 显式地址
（<code>seq N</code> / <code>#N</code>） · user 首 40 字逐字保留的用户轮次 ·
files 逐字保留的文件实体，按来源分：用户/助手/调用参数/工具结果 ·
err1 每个失败调用的字面首行（下限，非得分） · diag 诊断存活的失败调用 ·
hard 存活的独立硬失败行（中性正则判定，不用任何实现自己的抽取器） ·
pointed/super/blind 工具结果：有地址 / 只剩调用行 / 无路可查 · ent/1k 每千 tok 保留的实体数。
</footer>
</body></html>`

mkdirSync(fileURLToPath(new URL('../../artifacts', import.meta.url)), { recursive: true })
writeFileSync(htmlPath, html)
console.log(`\nwrote ${htmlPath}`)
