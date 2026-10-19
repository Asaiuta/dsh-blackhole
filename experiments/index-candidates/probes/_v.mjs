import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { sessionFromFile } from './tests/eval-fixtures.mjs'
import { autoIndexOptions, estimateEntryTokens, renderIndexCheckpoint } from './lib/index.js'
const ROOT = join(homedir(), '.pi', 'agent', 'sessions')
const at = join(ROOT, '--D--AI-云服务器--')
const name = readdirSync(at).filter((f) => f.startsWith('2026-08-14T16-16-11-598Z') && f.endsWith('.jsonl'))[0]
const nodes = sessionFromFile(join(at, name)).nodes
const text = renderIndexCheckpoint(nodes, autoIndexOptions(nodes)).text
const ROW = /^#(\d+) (\S+?)(?:@(\d+))?(?: (.*?))?( !)?$/
const rows = text.split('\n').filter((l) => ROW.test(l))
const lens = rows.map((l) => ROW.exec(l)[4]?.length ?? 0)
lens.sort((a, b) => a - b)
console.log('rows', rows.length, 'arg len: min', lens[0], 'p50', lens[Math.floor(lens.length / 2)], 'p90', lens[Math.floor(lens.length * 0.9)], 'max', lens[lens.length - 1])
console.log('sample:', JSON.stringify(rows.slice(0, 3)))
const cap16 = text.split('\n').map((l) => { const m = ROW.exec(l); if (!m) return l; const a = (m[4] ?? ''); const s = a.length > 16 ? a.slice(0,16) + '…' : a; return `#${m[1]} ${m[2]}${m[3] ? '@' + m[3] : ''}${s ? ' ' + s : ''}${m[5] ?? ''}` }).join('\n')
const noarg = text.split('\n').map((l) => { const m = ROW.exec(l); if (!m) return l; return `#${m[1]} ${m[2]}${m[3] ? '@' + m[3] : ''}${m[5] ?? ''}` }).join('\n')
for (const [n, t] of [['full', text], ['cap16', cap16], ['noarg', noarg]]) console.log(n, 'chars', t.length, 'tok', estimateEntryTokens(t))
