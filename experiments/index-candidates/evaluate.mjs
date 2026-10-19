import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { autoIndexOptions, estimateMessagesTokens, renderIndexCheckpoint } from '../../lib/index.js'
import { sourceCensus, toFirstClass } from '../../tests/eval-census.mjs'
import { INDEX_ROW_REFS, measure, seqPairs } from '../../tests/eval-run.mjs'
import { loadRuntime } from './load-runtime.mjs'
import { PROTOCOL } from './protocol.mjs'
import { verifyPiProjection } from './pi-provenance.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sha = value => createHash('sha256').update(value).digest('hex')
const argument = key => {
  const index = process.argv.indexOf(key)
  if (index < 0 || !process.argv[index + 1]) throw new Error(`required argument: ${key}`)
  return resolve(process.argv[index + 1])
}
const snapshot = argument('--snapshot')
const output = argument('--out')
if (existsSync(output)) throw new Error('evaluation refuses to overwrite an existing run')
const under = (root, name) => {
  const path = resolve(root, name)
  const rel = relative(root, path)
  if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) throw new Error('snapshot path escaped its root')
  return path
}
const manifestBytes = readFileSync(join(snapshot, 'manifest.json'))
assert.equal(sha(manifestBytes), readFileSync(join(snapshot, 'manifest.sha256'), 'utf8').trim(), 'manifest fingerprint')
const manifest = JSON.parse(manifestBytes)
for (const [file, expected] of Object.entries(manifest.files)) {
  assert.equal(sha(readFileSync(under(snapshot, file))), expected, `frozen file: ${file}`)
  if (file.startsWith('before/')) assert.equal(sha(readFileSync(under(repo, file.slice(7)))), expected, `baseline drift: ${file}`)
}
assert.deepEqual(JSON.parse(readFileSync(join(snapshot, 'protocol.json'), 'utf8')), PROTOCOL, 'protocol drift')
assert.equal(manifest.protocol, PROTOCOL.id)
assert.equal(manifest.datasets.length, 5, 'required corpus denominator')
assert.equal(sha(readFileSync(join(repo, 'lib/index.js'))), manifest.libSha256)
const { runtime, code } = await loadRuntime()
mkdirSync(output)
const written = {}
const put = (file, data) => {
  const path = under(output, file)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data, { flag: 'wx' })
  written[file] = sha(data)
}
const json = value => `${JSON.stringify(value, null, 2)}\n`
put('candidate-runtime.mjs', code)
const implementationFiles = ['src/evidence-ledger.ts', 'src/task-state.ts', 'src/candidate-checkpoint.ts',
  'tests/index-candidates.mjs', 'experiments/index-candidates/runtime.ts', 'experiments/index-candidates/load-runtime.mjs',
  'experiments/index-candidates/protocol.mjs', 'experiments/index-candidates/pi-provenance.mjs',
  'experiments/index-candidates/freeze.mjs', 'experiments/index-candidates/evaluate.mjs',
  'experiments/index-candidates/check.mjs', 'experiments/index-candidates/README.md']
for (const file of implementationFiles) put(`implementation/${file}`, readFileSync(join(repo, file)))
process.once('uncaughtExceptionMonitor', error => {
  writeFileSync(join(output, 'FAILED.json'), json({ status: 'failed', message: String(error), networkCalls: 0 }), { flag: 'wx' })
})
const capFor = shadow => Math.min(PROTOCOL.checkpointCeiling, Math.max(PROTOCOL.checkpointFloor, Math.floor(shadow * PROTOCOL.checkpointScale)))
const rows = []
const retrieval = []
for (const dataset of manifest.datasets) {
  const input = JSON.parse(readFileSync(under(snapshot, dataset.input), 'utf8'))
  const baseline = readFileSync(under(snapshot, dataset.baseline), 'utf8')
  assert.equal(input.name, dataset.name)
  assert.equal(input.nodes.length, dataset.events)
  const raw = readFileSync(under(snapshot, dataset.raw))
  assert.equal(sha(raw), dataset.sourceFileSha256)
  const provenance = verifyPiProjection(raw, input.nodes, dataset)
  put(`provenance/${input.name}.json`, json(provenance))
  assert.equal(renderIndexCheckpoint(input.nodes, autoIndexOptions(input.nodes)).text, baseline, 'C0 replay must be byte-identical')
  const ledger = runtime.createEvidenceLedger(input.identity, input.nodes)
  const messages = toFirstClass(input.nodes.map(node => node.message))
  const shadow = estimateMessagesTokens(messages)
  const ctx = { shadow, census: sourceCensus(messages) }
  const addressing = { patterns: INDEX_ROW_REFS, pairs: seqPairs(input.nodes) }
  const maxTokens = capFor(shadow)
  const indexed = [...baseline.matchAll(/^#(\d+) /gm)].map(match => Number(match[1]))
  const evidence = []
  const uniqueRefs = new Map()
  let closedCalls = 0
  for (const seq of indexed) {
    const related = ledger.related(seq)
    const link = related.links.find(item => item.resultSeq === seq)
    assert.ok(link, `missing call/result closure: ${input.name} #${seq}`)
    closedCalls++
    for (const ref of related.payloads) {
      ledger.resolve(ref)
      uniqueRefs.set(runtime.canonicalJson(ref), ref)
    }
    evidence.push({ seq, links: related.links, payloads: related.payloads })
  }
  let pages = 0; let bytes = 0; let responseBytes = 0; let reconstructed = 0
  for (const ref of uniqueRefs.values()) {
    const chunks = []; let offset = 0
    for (;;) {
      const page = ledger.read(ref, offset, PROTOCOL.payloadPageBytes)
      assert.ok(page.bytes <= PROTOCOL.payloadPageBytes)
      chunks.push(page.text); pages++; bytes += page.bytes
      responseBytes += Buffer.byteLength(JSON.stringify(page))
      if (page.eof) break
      assert.ok(page.nextOffsetBytes > offset, 'payload cursor must progress')
      offset = page.nextOffsetBytes
    }
    assert.equal(chunks.join(''), ledger.resolve(ref), `payload reconstruction: ${input.name} #${ref.seq}`)
    reconstructed++
  }
  put(`evidence/${input.name}.json`, json({ identity: input.identity, snapshotSha256: ledger.snapshotSha256, evidence }))
  const prefixes = []
  for (let round = 1; round <= 5; round++) {
    const nodes = input.nodes.slice(0, Math.ceil(input.nodes.length * round / 5))
    const prefixLedger = runtime.createEvidenceLedger(input.identity, nodes)
    const prefixBaseline = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
    const prefixCap = capFor(estimateMessagesTokens(toFirstClass(nodes.map(node => node.message))))
    for (const candidate of PROTOCOL.candidates) {
      const compiled = runtime.compileCandidate(prefixLedger, prefixBaseline, candidate, { maxTokens: prefixCap, stateBudget: PROTOCOL.stateBudget })
      assert.ok(compiled.tokens <= prefixCap)
      for (const ref of compiled.stateSources) prefixLedger.resolve(ref)
      prefixes.push({ round, candidate, tokens: compiled.tokens, cap: prefixCap, stateRefs: compiled.stateSources.length })
    }
  }
  for (const candidate of PROTOCOL.candidates) {
    const compiled = runtime.compileCandidate(ledger, baseline, candidate, { maxTokens, stateBudget: PROTOCOL.stateBudget })
    const metric = measure(candidate, compiled.text, ctx, addressing)
    const replay = runtime.compileCandidate(ledger, baseline, candidate, { maxTokens, stateBudget: PROTOCOL.stateBudget })
    assert.equal(compiled.text, replay.text, 'candidate determinism')
    rows.push({ session: input.name, candidate, tokens: compiled.tokens, cap: maxTokens, addresses: metric.tiers.pointed,
      results: metric.tiers.total, diagnostics: metric.diag, hardFailures: metric.hard, userMarkers: metric.users,
      stateRefs: compiled.stateSources.length, omittedStateItems: compiled.omittedStateItems,
      stateBytes: compiled.state ? Buffer.byteLength(JSON.stringify(compiled.state)) : 0 })
    put(`checkpoints/${input.name}-${candidate}.txt`, compiled.text)
    if (compiled.state) put(`state/${input.name}-${candidate}.json`, json(compiled.state))
  }
  put(`prefixes/${input.name}.json`, json(prefixes))
  retrieval.push({ session: input.name, results: indexed.length, callClosure: closedCalls, payloads: uniqueRefs.size,
    reconstructed, pages, payloadBytes: bytes, serializedResponseBytes: responseBytes,
    rawProjectionEventsVerified: provenance.events, rawArgumentObjectsSerialized: provenance.serializedArguments,
    note: 'exhaustive integrity sweep, not model-selected retrieval cost or behavior' })
  console.log(`${input.name}: ${indexed.length}/${indexed.length} call closures; ${reconstructed}/${uniqueRefs.size} payloads reconstructed; 20 prefix checks`)
}
const aggregate = PROTOCOL.candidates.map(candidate => {
  const selected = rows.filter(row => row.candidate === candidate)
  const sum = key => selected.reduce((total, row) => total + row[key], 0)
  const fraction = key => selected.reduce((total, row) => {
    const [hit, all] = row[key].split('/').map(Number)
    return [total[0] + hit, total[1] + all]
  }, [0, 0]).join('/')
  return { candidate, sessions: selected.length, tokens: sum('tokens'), addresses: `${sum('addresses')}/${sum('results')}`,
    diagnostics: fraction('diagnostics'), hardFailures: fraction('hardFailures'), userMarkers: fraction('userMarkers') }
})
for (const file of implementationFiles) assert.equal(sha(readFileSync(join(repo, file))), written[`implementation/${file}`], `implementation drift: ${file}`)
const result = { status: 'complete', nodeVersion: process.version, platform: process.platform, protocol: PROTOCOL.id,
  networkCalls: 0, scope: 'offline exposed development data; behavioral acceptance pending',
  snapshotManifestSha256: sha(manifestBytes), runtimeSha256: sha(code), rows, aggregate, retrieval,
  prefixChecks: 100, productionDefaultChanged: false }
put('results.json', json(result))
const report = ['# Index candidate development sweep', '',
  'Research only. These are structural checks on five exposed historical Pi projections. No model/API calls. No task-completion result.', '',
  '| Candidate | Tokens (five regions) | Result addresses | Failed-call diagnoses | Hard-failure lines | User text markers |',
  '|---|---:|---:|---:|---:|---:|', ...aggregate.map(row =>
    `| ${row.candidate} | ${row.tokens} | ${row.addresses} | ${row.diagnostics} | ${row.hardFailures} | ${row.userMarkers} |`), '',
  'C0 is replayed byte-for-byte. C1 only removes result-row arguments. C5 variants prepend bounded, source-linked state; original index/diagnostic/user sections remain intact.', '',
  'C2/C6 reconstruct projected argument strings and long single-line outputs. Raw Pi argument objects are serialized with JSON.stringify by the legacy adapter; this is not byte-identical raw JSON recovery. An independent field audit checks every projected message against archived raw JSONL and writes explicit field/transform mappings. Raw bytes remain frozen separately. Branched logs are rejected until explicit lineage projection exists. The sweep cost is not a model retrieval-cost measurement.', '',
  'Five prefixes per region and four candidates: 100 budget/source checks. Each prefix rebuilds from its immutable source snapshot; incremental state carry is not implemented.', '',
  'User-marker and regex diagnostic counts are lexical coverage, not semantic correctness. Only typed host exit metadata supplies an exit code; stdout markers do not. Assistant plans remain claims. Potential shell mutations and writes pending or completing after a test starts conservatively stale that result.', '',
  'Pending: independent task continuations with the same total call/budget limits, actual recall trajectories, retransmission/caching costs, constraint violations, and evidence-supported answers.', '',
  `Frozen input manifest SHA-256: ${sha(manifestBytes)}`, `Candidate runtime SHA-256: ${sha(code)}`, ''].join('\n')
put('REPORT.md', report)
writeFileSync(join(output, 'SHA256.json'), json(written), { flag: 'wx' })
console.log(JSON.stringify({ output, aggregate, prefixChecks: 100, networkCalls: 0 }, null, 2))
