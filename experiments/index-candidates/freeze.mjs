import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { sessionFromFile } from '../../tests/eval-fixtures.mjs'
import { autoIndexOptions, renderIndexCheckpoint } from '../../lib/index.js'
import { PROTOCOL, SESSIONS } from './protocol.mjs'
import { verifyPiProjection } from './pi-provenance.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const sha = value => createHash('sha256').update(value).digest('hex')
const outputArg = process.argv.indexOf('--out')
if (outputArg < 0 || !process.argv[outputArg + 1]) throw new Error('Usage: node experiments/index-candidates/freeze.mjs --out ABSOLUTE_NEW_DIRECTORY')
const output = resolve(process.argv[outputArg + 1])
if (existsSync(output)) throw new Error('freeze refuses to overwrite an existing directory')
const libSha256 = sha(readFileSync(join(repo, 'lib/index.js')))

// Resolve and validate every required source before creating an output directory.
const datasets = SESSIONS.map(([name, directory, stamp]) => {
  const root = join(homedir(), '.pi', 'agent', 'sessions', directory)
  const matches = readdirSync(root).filter(file => file.startsWith(stamp) && file.endsWith('.jsonl'))
  if (matches.length !== 1) throw new Error(`${name}: expected exactly one source file, got ${matches.length}`)
  const sourceFile = join(root, matches[0])
  const bytes = readFileSync(sourceFile)
  const sourceFileSha256 = sha(bytes)
  const fixture = sessionFromFile(sourceFile)
  if (!fixture) throw new Error(`${name}: missing/short required fixture`)
  const originals = []
  for (const [index, line] of bytes.toString('utf8').split('\n').entries()) {
    if (!line.trim()) continue
    // Unlike the legacy fixture loader, this gate rejects malformed source lines.
    const event = JSON.parse(line)
    if (event.type !== 'message' || !event.message || !['user', 'assistant', 'toolResult'].includes(event.message.role)) continue
    if (event.message.role === 'assistant' && (!Array.isArray(event.message.content) || event.message.content.length === 0)) continue
    if (event.message.role === 'assistant' && !event.message.content.some(block => ['text', 'thinking', 'toolCall'].includes(block.type))) continue
    originals.push({ event, line: index + 1 })
  }
  if (originals.length !== fixture.nodes.length) throw new Error(`${name}: Pi projection/origin count mismatch`)
  const nodes = fixture.nodes.map((node, index) => {
    const original = originals[index]
    const expectedRole = original.event.message.role === 'toolResult' ? 'user' : original.event.message.role
    if (node.message.role !== expectedRole) throw new Error(`${name}: Pi projection/origin role mismatch`)
    return { ...node, origin: { kind: 'pi-projection', sourceFile, sourceFileSha256, sourceLine: original.line,
      ...(typeof original.event.id === 'string' ? { eventId: original.event.id } : {}),
      ...(typeof original.event.parentId === 'string' ? { parentId: original.event.parentId } : {}) } }
  })
  const baseline = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
  verifyPiProjection(bytes, nodes, { sourceFile, sourceFileSha256 })
  return { name, sourceFile, sourceFileSha256, rawBytes: bytes, baseline,
    identity: { sessionId: matches[0].slice(0, -6), lineageId: 'recorded-file-order', addressSpace: 'pi-projection' }, nodes }
})
if (sha(readFileSync(join(repo, 'lib/index.js'))) !== libSha256) throw new Error('baseline changed during freeze')

mkdirSync(output)
const files = {}
const put = (name, data) => {
  const target = join(output, name)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data, { flag: 'wx' })
  files[name.replaceAll('\\', '/')] = sha(data)
}
const json = value => `${JSON.stringify(value, null, 2)}\n`
const excluded = new Set(['candidate-checkpoint.ts', 'evidence-ledger.ts', 'task-state.ts'])
const walk = path => {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name)
    if (entry.isDirectory()) walk(child)
    else if (!excluded.has(entry.name)) put(`before/${relative(repo, child).replaceAll('\\', '/')}`, readFileSync(child))
  }
}
walk(join(repo, 'src'))
for (const path of ['lib/index.js', 'package.json', 'pnpm-lock.yaml', 'build.mjs', 'tsconfig.json',
  'tests/eval-fixtures.mjs', 'tests/eval-census.mjs', 'tests/eval-run.mjs', 'tests/ablation-pools.mjs']) {
  if (existsSync(join(repo, path))) put(`before/${path}`, readFileSync(join(repo, path)))
}
const entries = []
for (const dataset of datasets) {
  const raw = `sources/${dataset.name}.jsonl`
  const input = `inputs/${dataset.name}.json`
  const baseline = `baseline/${dataset.name}.txt`
  put(raw, dataset.rawBytes)
  put(input, json({ name: dataset.name, identity: dataset.identity, nodes: dataset.nodes }))
  put(baseline, dataset.baseline)
  entries.push({ name: dataset.name, sourceFile: dataset.sourceFile, sourceFileSha256: dataset.sourceFileSha256,
    raw, input, baseline, events: dataset.nodes.length })
}
put('protocol.json', json(PROTOCOL))
const manifest = { protocol: PROTOCOL.id, createdAt: new Date().toISOString(), libSha256, datasets: entries, files }
const manifestText = json(manifest)
writeFileSync(join(output, 'manifest.json'), manifestText, { flag: 'wx' })
writeFileSync(join(output, 'manifest.sha256'), `${sha(manifestText)}\n`, { flag: 'wx' })
console.log(JSON.stringify({ frozen: output, datasets: entries.length, files: Object.keys(files).length,
  libSha256, manifestSha256: sha(manifestText) }, null, 2))
