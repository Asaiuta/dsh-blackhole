import assert from 'node:assert/strict'
import { extractRecallFileOperations, recallSession } from '../lib/index.js'

const entries = [
  ['ff_edit', { path: 'src/parser.ts', steps: [{ find: 'old\r\nvalue', replaceWith: '' }, { after: 2, text: 'new\nline' }], reason: 'fix', projectId: 'p1', taskId: 't1', operationId: 'op1' }],
  ['ff_edit', { path: 'src/single.ts', find: 'old', replaceWith: 'new', match: 'literal', reason: 'fix' }],
  ['ff_edit', { path: 'src/symbol.ts', sourceSymbol: 'Parser', edit: 'delete', reason: 'remove' }],
  ['ff_file', { action: 'create', path: 'src/empty.ts', content: '', reason: 'empty' }],
  ['ff_file', { action: 'move', path: 'src/old.ts', destination: 'src/new.ts', reason: 'move' }],
  ['ff_file', { action: 'remove', path: 'src/remove.ts', reason: 'remove' }],
  ['ff_file', { action: 'move_code', path: 'src/a.ts', destination: 'src/b.ts', sourceSymbol: 'A', after: 0, reason: 'move code' }],
]
const events = entries.map(([name,args],index) => ({ seq:index + 10, message:{role:'assistant',content:[{type:'tool-call',name,arguments:JSON.stringify(args)}]} }))
const session = {events,deriveEventMessage:event=>event.message}
for (const [i,[name,args]] of entries.entries()) {
  const operations = extractRecallFileOperations(events[i].message)
  assert.ok(operations.length)
  for (const operation of operations) {
    const output = recallSession(session,{query:`#${i+10}:${operation.path}:full`}).text
    assert.ok(output.includes('Forge request only'))
    assert.deepEqual(JSON.parse(output.slice(output.indexOf('\n{')+1)), args)
  }
}
const call = recallSession(session,{query:'#10'}).text
for (const identity of ['p1','t1','op1']) assert.ok(call.includes(identity))
assert.ok(!call.includes('old\\r\\nvalue'))
assert.ok(recallSession(session,{query:'old',mode:'file'}).total > 0)
assert.ok(recallSession(session,{query:'',mode:'touched',limit:50}).text.includes('src/new.ts'))
for (const [name,args] of [
  ['ff_edit',{action:'verify',path:'src/parser.ts'}],
  ['ff_edit',{action:'eval',path:'src/parser.ts',sourceSymbol:'Parser',args:'[1]'}],
  ['ff_edit',{ticket:'ticket-1',choice:'2',operationId:'retry-1'}],
  ['ff_file',{action:'read',files:[{path:'src/parser.ts'}]}],
]) {
  const message={role:'assistant',content:[{type:'tool-call',name,arguments:JSON.stringify(args)}]}
  assert.deepEqual(extractRecallFileOperations(message),[])
  const output=recallSession({events:[{seq:1,message}],deriveEventMessage:e=>e.message},{query:'#1'}).text
  assert.ok(!output.includes('file content omitted'))
}
console.log('Forge recall: 7 request forms round-trip; identities, searches, destinations and non-mutations PASS')
