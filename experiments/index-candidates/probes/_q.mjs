import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { sessionFromFile } from './tests/eval-fixtures.mjs'
import { blockText, sourceCensus, toFirstClass, HARD_FAIL } from './tests/eval-census.mjs'
const ROOT = join(homedir(), '.pi', 'agent', 'sessions')
const at = join(ROOT, '--D--AI-云服务器--')
const name = readdirSync(at).filter((f) => f.startsWith('2026-08-14T16-16-11-598Z') && f.endsWith('.jsonl'))[0]
const nodes = sessionFromFile(join(at, name)).nodes
const messages = toFirstClass(nodes.map((n) => n.message))
const census = sourceCensus(messages)
const resultSeqs = []
for (const { seq, message } of nodes) {
  const isResult = message.role === 'tool' || (message.content ?? []).some((b) => b.type === 'tool-result')
  if (isResult) resultSeqs.push(seq)
}
console.log('targets', census.diagnosticTargets.length, 'resultSeqs', resultSeqs.length, 'messages', messages.length)
let real = 0
const realSeqs = []
for (const { seq, message } of nodes) {
  const isResult = message.role === 'tool' || (message.content ?? []).some((b) => b.type === 'tool-result')
  if (!isResult) continue
  const body = blockText(message.content)
  const own = body.split('\n').filter((l) => l.trim().length > 0 && HARD_FAIL.test(l.trim()))
  if (own.length > 0) { real += 1; realSeqs.push(seq) }
}
console.log('nodes with a HARD_FAIL line:', real, realSeqs.slice(0, 12))
// how many targets have >1 line (i.e. came from a multi-error result)?
const multi = census.diagnosticTargets.filter((l) => l.length > 1).length
console.log('targets with >1 line:', multi, '| total lines in targets:', census.diagnosticTargets.reduce((a, l) => a + l.length, 0))
console.log('hardFails', census.hardFails.length)
