import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const index = process.argv.indexOf('--out')
if (index < 0 || !process.argv[index + 1]) throw new Error('required: --out NEW_JSON_FILE')
const output = resolve(process.argv[index + 1])
if (existsSync(output)) throw new Error('refusing to overwrite validation evidence')
const bundleHash = () => createHash('sha256').update(readFileSync(resolve(repo, 'lib/index.js'))).digest('hex')
const before = bundleHash()
const tests = ['blackhole-summary', 'blackhole-multiround', 'budget-single-pass', 'ledger-requirements',
  'ledger-timeline-newest', 'tool-result-reachability', 'checkpoint-state', 'index-format', 'recall',
  'recall-incremental', 'recall-evidence', 'eval-quality', 'hybrid-smoke', 'tools-plugin']
const commands = [
  ['typecheck', ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--noEmit']],
  ...(process.argv.includes('--candidate-only') ? [] : [['build', ['build.mjs']]]),
  ['index-candidates', ['--test', 'tests/index-candidates.mjs']],
  ...(process.argv.includes('--candidate-only') ? [] : tests.map(name => [name, [`tests/${name}.mjs`]])),
]
const results = []
for (const [name, args] of commands) {
  const started = performance.now()
  const result = spawnSync(process.execPath, args, { cwd: repo, encoding: 'utf8', timeout: 60000 })
  const entry = { name, args, exit: result.status, signal: result.signal, ms: Math.round(performance.now() - started),
    stdout: result.stdout, stderr: result.stderr, ...(result.error ? { error: String(result.error) } : {}) }
  results.push(entry)
  console.log(`${name}: exit ${entry.exit}`)
  if (entry.exit !== 0) break
}
const after = bundleHash()
const complete = results.length === commands.length && results.every(result => result.exit === 0) && before === after
writeFileSync(output, `${JSON.stringify({ status: complete ? 'pass' : 'fail', networkCalls: 0,
  scope: process.argv.includes('--candidate-only') ? 'candidate-only' : 'build-and-regression',
  nodeVersion: process.version, planned: commands.length, results, productionBundleBeforeSha256: before,
  productionBundleAfterSha256: after, productionBundleByteIdentical: before === after }, null, 2)}\n`, { flag: 'wx' })
if (!complete) process.exitCode = 1
