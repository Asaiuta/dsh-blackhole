/**
 * The declared DSH range must cover what the engine actually injects and imports.
 *
 * Floor: 0.4.0-rc.1 is the first line with the RequestMessage summarizer input,
 * `scopeTarget` from `@deepseek-ai/dsh-scope`, and the rewritten compaction-basic
 * pressure algorithm; the typecheck plus all offline suites run against
 * 0.4.0-rc.1 devDependencies.
 *
 * Ceiling: `<0.5.0` covers the 0.4.x line.
 *
 * Run: node tests/package-engines.mjs
 */
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

assert.equal(
  pkg.engines.dsh,
  '>=0.4.0-rc.1 <0.5.0',
  'engines.dsh must cover the verified 0.4.0-rc.1 floor and the 0.4.x line',
)
assert.match(pkg.engines.node, /\^22\.19|>=24/)

console.log('package-engines: PASS (dsh range covers 0.4.0-rc.1)')
