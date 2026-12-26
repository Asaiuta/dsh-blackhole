/**
 * The declared DSH floor must cover what the engine actually injects.
 *
 * `RoutingCompactionEngine` declares `sessionProjections`, which the official
 * `BasicCompactionEngine` only reads from 0.2.2 on. A floor that still advertises
 * 0.2.0-rc.2 installs cleanly and then leaves the host row pending — the same
 * shape as the 404 this floor was raised for.
 *
 * Run: node tests/package-engines.mjs
 */
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

assert.equal(
  pkg.engines.dsh,
  '>=0.2.2-rc.1 <0.3.0',
  'engines.dsh must advertise the first release whose compaction-basic injects sessionProjections',
)
assert.match(pkg.engines.node, /\^22\.19|>=24/)

console.log('package-engines: PASS (dsh floor covers sessionProjections)')
