import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { sessionFromFile } from '../../tests/eval-fixtures.mjs'
import { autoIndexOptions, renderIndexCheckpoint } from '../../lib/index.js'
import { loadRuntime } from '../index-candidates/load-runtime.mjs'
import { verifyPiProjection } from '../index-candidates/pi-provenance.mjs'
import { PROTOCOL, assertNoSecrets, initialMessages, json, reservation, sha, TOOL } from './protocol.mjs'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

export async function prepare(output) {
  output = resolve(output)
  if (existsSync(output)) throw new Error('refuses existing output')
  const { runtime, code } = await loadRuntime()
  const selected = [], exclusions = []
  for (const [domainIndex, domain] of PROTOCOL.domains.entries()) {
    const root = join(homedir(), '.pi/agent/sessions', domain)
    const files = readdirSync(root).filter(name => name.endsWith('.jsonl') && name >= '2026-08-15').sort()
    let picked
    for (const filename of files) {
      try {
        const original = join(root, filename), fullBytes = readFileSync(original)
        if (!Buffer.from(fullBytes.toString('utf8'), 'utf8').equals(fullBytes)) throw new Error('INVALID_UTF8')
        const fixture = sessionFromFile(original)
        if (!fixture) throw new Error('NO_ELIGIBLE_USER_TURN')
        const rawLines = fullBytes.toString('utf8').split('\n')
        const originals = rawLines.flatMap((line, lineIndex) => {
          if (!line.trim()) return []
          const event = JSON.parse(line), m = event.message
          if (event.type !== 'message' || !m || !['user', 'assistant', 'toolResult'].includes(m.role)) return []
          if (m.role === 'assistant' && (!Array.isArray(m.content) || !m.content.some(b => ['text', 'thinking', 'toolCall'].includes(b.type)))) return []
          return [{ event, lineIndex }]
        })
        if (originals.length !== fixture.nodes.length) throw new Error('PROJECTION_COUNT')
        const cut = fixture.nodes.findIndex((node, index) => index >= PROTOCOL.minPrefix && index <= PROTOCOL.maxPrefix
          && node.message.source.kind === 'user'
          && node.message.content.every(b => b.type === 'text')
          && node.message.content.map(b => b.text).join('\n').trim().length >= 2
          && node.message.content.map(b => b.text).join('\n').length <= 8000)
        if (cut < 0) throw new Error('NO_ELIGIBLE_USER_TURN')
        const nextUser = fixture.nodes[cut].message.content.map(b => b.text).join('\n')
        if (fixture.nodes.slice(0, cut).some(n => n.message.content.some(b => b.type === 'image'))) throw new Error('IMAGE_CONTEXT')
        const endLine = originals[cut].lineIndex
        const prefix = Buffer.from(rawLines.slice(0, endLine).join('\n') + '\n')
        const before = rawLines.slice(0, endLine).filter(line => line.trim()).map(line => JSON.parse(line))
        if (originals[cut].event.parentId !== before.filter(event => event.type !== 'session').at(-1)?.id
          || before.some(event => event.id === originals[cut].event.id)) throw new Error('NEXT_USER_LINEAGE')
        const prefixSha = sha(prefix), name = `task-${domainIndex + 1}`
        const sourceFile = join(output, 'sources', `${name}-prefix.jsonl`)
        const nodes = fixture.nodes.slice(0, cut).map((node, index) => {
          const entry = originals[index]
          return { ...node, origin: { kind: 'pi-projection', sourceFile, sourceFileSha256: prefixSha,
            sourceLine: entry.lineIndex + 1, eventId: entry.event.id,
            ...(typeof entry.event.parentId === 'string' ? { parentId: entry.event.parentId } : {}) } }
        })
        const provenance = verifyPiProjection(prefix, nodes, { sourceFile, sourceFileSha256: prefixSha })
        assertNoSecrets(prefix.toString('utf8')); assertNoSecrets(nextUser)
        const pending = new Set()
        for (const n of nodes) for (const b of n.message.content) {
          if (b.type === 'tool-call') pending.add(b.id)
          if (b.type === 'tool-result') pending.delete(b.toolCallId)
        }
        if (pending.size) throw new Error('PENDING_TOOL_CALLS')
        const identity = { sessionId: filename.slice(0, -6), lineageId: `prefix-through-line-${endLine}`, addressSpace: 'pi-projection' }
        const ledger = runtime.createEvidenceLedger(identity, nodes)
        const baseline = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
        const checkpoints = Object.fromEntries(PROTOCOL.candidates.map(candidate => [candidate,
          runtime.compileCandidate(ledger, baseline, candidate, { maxTokens: PROTOCOL.maxCheckpointTokens })]))
        for (const checkpoint of Object.values(checkpoints)) {
          const body = { model: PROTOCOL.model, messages: initialMessages(checkpoint.text, nextUser), tools: [TOOL],
            thinking: PROTOCOL.thinking, max_tokens: PROTOCOL.maxCompletionTokens, temperature: PROTOCOL.temperature }
          if (reservation(body).yuan > PROTOCOL.cellMaxYuan) throw new Error('INITIAL_REQUEST_BUDGET')
        }
        picked = { name, domain, filename, originalSource: original, originalFullSha256: sha(fullBytes),
          prefix, identity, nodes, nextUser, nextUserRaw: originals[cut].event, nextUserSourceLine: endLine + 1,
          provenance, checkpoints }
        break
      } catch (error) {
        exclusions.push({ domain, filename, reason: String(error.message).slice(0, 150) })
      }
    }
    if (!picked) throw new Error(`no eligible source for domain ${domain}; exclusions=${JSON.stringify(exclusions)}`)
    selected.push(picked)
  }
  const priceUrl = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'
  const price = await fetch(priceUrl, { signal: AbortSignal.timeout(25000) })
  if (!price.ok) throw new Error('PRICING_UNAVAILABLE')
  const priceHtml = await price.text()
  const priceText = priceHtml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')
  if (!priceText.includes('deepseek-flash')
    || !priceText.includes('空闲时段 0.02元 0.15元 高峰时段 0.04元 0.30元')
    || !priceText.includes('空闲时段 1元 4.5元 高峰时段 2元 9.0元')
    || !priceText.includes('空闲时段 4元 13.5元 高峰时段 8元 27.0元')) throw new Error('PRICING_DRIFT')
  mkdirSync(output)
  const files = {}
  const put = (file, bytes) => {
    const path = join(output, file); mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes, { flag: 'wx' }); files[file] = sha(bytes)
  }
  put('protocol.json', json(PROTOCOL)); put('candidate-runtime.mjs', code)
  put('official-pricing.html', priceHtml)
  const implementationFiles = ['experiments/index-continuations/protocol.mjs', 'experiments/index-continuations/prepare.mjs',
    'experiments/index-continuations/run.mjs', 'experiments/index-continuations/README.md', 'tests/index-continuations.mjs',
    'src/evidence-ledger.ts', 'src/task-state.ts', 'src/candidate-checkpoint.ts', 'lib/index.js',
    'tests/eval-fixtures.mjs', 'experiments/index-candidates/pi-provenance.mjs']
  for (const file of implementationFiles) put(`implementation/${file}`, readFileSync(join(repo, file)))
  const tasks = []
  for (const task of selected) {
    put(`sources/${task.name}-prefix.jsonl`, task.prefix)
    put(`sources/${task.name}-next-user.json`, json(task.nextUserRaw))
    put(`provenance/${task.name}.json`, json(task.provenance))
    put(`inputs/${task.name}.json`, json({ identity: task.identity, nodes: task.nodes, nextUser: task.nextUser }))
    for (const [candidate, checkpoint] of Object.entries(task.checkpoints)) put(`checkpoints/${task.name}-${candidate}.txt`, checkpoint.text)
    tasks.push({ name: task.name, domain: task.domain, filename: task.filename, originalSource: task.originalSource,
      originalFullSha256: task.originalFullSha256, contextEvents: task.nodes.length,
      nextUserSourceLine: task.nextUserSourceLine, checkpointTokens: Object.fromEntries(Object.entries(task.checkpoints).map(([c, p]) => [c, p.tokens])) })
  }
  const manifest = { protocol: PROTOCOL.id, createdAt: new Date().toISOString(), tasks, exclusions,
    pricing: { url: priceUrl, currency: 'CNY', accounting: 'reserve peak cache-miss cost; record off-peak/peak bounds; no balance probe' }, files }
  writeFileSync(join(output, 'manifest.json'), json(manifest), { flag: 'wx' })
  writeFileSync(join(output, 'manifest.sha256'), sha(json(manifest)) + '\n', { flag: 'wx' })
  return { output, tasks, exclusions, manifestSha256: sha(json(manifest)) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const i = process.argv.indexOf('--out')
  if (i < 0 || !process.argv[i + 1]) throw new Error('--out NEW_ABSOLUTE_DIRECTORY required')
  console.log(json(await prepare(process.argv[i + 1])))
}
