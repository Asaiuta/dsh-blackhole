/**
 * The declared DSH range must cover what the engine actually injects.
 *
 * Floor: `RoutingCompactionEngine` declares `sessionProjections`, which the
 * official `BasicCompactionEngine` only reads from 0.2.2 on. A floor that
 * still advertises 0.2.0-rc.2 installs cleanly and then leaves the host row
 * pending — the same shape as the 404 this floor was raised for.
 *
 * Ceiling: `<0.4.0` covers the 0.3.x line. On 0.3.0-rc.4 the compaction-basic
 * and compaction sources are unchanged from 0.2.3-alpha.4 (only the host adds
 * the `sessionData` provider that session-projection now injects), and the
 * typecheck plus all offline suites run against 0.3.0-rc.4 devDependencies.
 *
 * Run: node tests/package-engines.mjs
 */
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

assert.equal(
  pkg.engines.dsh,
  '>=0.2.2-rc.1 <0.4.0',
  'engines.dsh must cover the 0.2.2 floor (sessionProjections) and the verified 0.3.x line',
)
assert.match(pkg.engines.node, /\^22\.19|>=24/)

console.log('package-engines: PASS (dsh floor covers sessionProjections)')
