/** Run the offline release regressions; no upstream model credentials are used. */
import { spawnSync } from 'node:child_process'

const suites = [
  'runtime-mode', 'runtime-settings', 'hybrid-smoke', 'round-compaction', 'round-engine', 'native-summary',
  'routes', 'client-settings', 'client-memory', 'tools-plugin', 'smoke-load',
  'om-sources', 'om-ledger', 'om-projection', 'om-workers', 'om-recall',
  'om-checkpoint', 'om-runtime', 'om-scope', 'om-integration', 'om-settings', 'om-protection', 'om-dashboard',
  'protocol-smoke', 'recall', 'recall-incremental', 'recall-evidence',
  'instant-regression', 'instant-blackhole-align', 'blackhole-summary',
  'blackhole-multiround', 'blackhole-carry', 'budget-single-pass',
  'checkpoint-state', 'index-format', 'ledger-requirements',
  'ledger-timeline-newest', 'evidence-conclusion', 'tool-result-reachability',
  'forge-recall', 'forge-compaction', 'package-engines',
]
let passed = 0
for (const suite of suites) {
  const result = spawnSync(process.execPath, [`tests/${suite}.mjs`], {encoding:'utf8',timeout:60_000})
  if (result.status !== 0) {
    process.stderr.write(`${suite}: FAIL\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error ?? ''}\n`)
    process.exitCode = 1
  } else {
    passed++
    console.log(`${suite}: PASS`)
  }
}
console.log(`${passed}/${suites.length} offline suites passed`)
