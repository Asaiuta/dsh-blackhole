import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { withCompactionServices } from './compaction-context.mjs'
import {
  compileInstantRegion, joinInstantEntries, resolveRegionSeqs,
  DEFAULT_INSTANT_OPTIONS, RoutingCompactionEngine,
} from '../lib/index.js'

// ── 1. local compiler (unit) ────────────────────────────────────────────
const nodes = [
  { seq: 0, message: { id: 'm0', role: 'user', content: [
    { type: 'text', text: 'Fix the parser. '.repeat(600) }, // long enough to truncate
  ] } },
  { seq: 1, message: { id: 'm1', role: 'assistant', content: [
    { type: 'reasoning', text: 'thinking quietly' },
    { type: 'text', text: 'On it.' },
    { type: 'tool-call', id: 'call_1', name: 'bash', arguments: '{"command":"ls -la"}' },
    { type: 'tool-call', id: 'call_2', name: 'grep', arguments: '{"pattern":"parser"}' },
  ] } },
  { seq: 2, message: { id: 'm2', role: 'user', source: { kind: 'tool', callId: 'call_1' }, content: [
    { type: 'tool-result', toolCallId: 'call_1', content: [{ type: 'text', text: 'src/parser.ts' }] },
  ] } },
  { seq: 3, message: { id: 'm3', role: 'assistant', content: [
    { type: 'text', text: 'Fixed.' },
  ] } },
]
const compiled = compileInstantRegion(nodes, DEFAULT_INSTANT_OPTIONS, 20000)
const text = joinInstantEntries(compiled.entries)
assert.ok(text.includes('[user]\n'), 'role header for user opens')
assert.ok(text.includes('...(truncated from seq 0)'), 'user text truncated with seq pointer')
assert.ok(!text.includes('thinking quietly'), 'reasoning elided by default')
assert.ok(text.includes('On it.'), 'assistant text kept')
assert.ok(text.includes('* bash "ls -la" (seq 1 -> result 2)'), 'tool one-liner with result pointer')
assert.ok(text.includes('* grep "parser" (seq 1)'), 'second tool call, no result yet')
assert.ok(text.includes('Fixed.'), 'later assistant text kept')
assert.equal(compiled.stats.toolCalls, 2)
assert.equal(compiled.stats.toolResults, 1)
assert.equal(compiled.stats.reasoningElided, 1)
assert.equal(compiled.capped, false)
console.log('OK: compiler unit (headers, truncation, tool pointers, reasoning elision)')

// cap elision: tiny cap drops the oldest tool rows first
const capped = compileInstantRegion(nodes, DEFAULT_INSTANT_OPTIONS, 60)
assert.equal(capped.capped, true)
assert.ok(capped.stats.elidedRows >= 1)
assert.match(joinInstantEntries(capped.entries), /\[.+elided: /)
console.log('OK: compiler cap (oldest rows elided, note prepended)')

// reasoning kept with includeReasoning
const withReasoning = compileInstantRegion(
  nodes,
  { ...DEFAULT_INSTANT_OPTIONS, includeReasoning: true },
  20000,
)
assert.ok(joinInstantEntries(withReasoning.entries).includes('thinking quietly'))
console.log('OK: compiler includeReasoning')

// ── 2. seq resolution ───────────────────────────────────────────────────
const eventMessages = [
  { id: 'm0', role: 'user', content: [] },
  { id: 'm1', role: 'assistant', content: [] },
  { id: 'm2', role: 'user', content: [] },
]
const session = {
  id: 'sess-1',
  events: eventMessages.map((message, seq) => ({ seq, type: 'message', message })),
  deriveEventMessage(event) { return event.message ?? null },
  requestHeader() { return { config: { provider: 'openai', model: 'gpt-5' } } },
}
const seqs = resolveRegionSeqs(session, eventMessages)
assert.deepEqual(seqs, [0, 1, 2])
assert.equal(resolveRegionSeqs(session, [{ id: 'ghost', role: 'user', content: [] }])[0], -1)
console.log('OK: resolveRegionSeqs (id → durable seq, unknown → -1)')

// ── helper: fake agent over the fake session ────────────────────────────
const fakeAgent = (provider, model) => ({
  id: 'sess-1',
  options: {},
  session: {
    ...session,
    toolHistory() { return {tools:[],updates:[]} },
    requestHeader() { return { config: { provider, model } } },
  },
})
const longMessages = eventMessages.map((message, index) => ({
  ...message,
  content: [{ type: 'text', text: `Message number ${index}: ${'y'.repeat(5000)}` }],
}))

const stubCtx = (llm) => {
  const context = withCompactionServices(new Context())
  if (llm !== undefined) context.llm = llm
  context.logger.info = () => {}
  context.logger.warn = () => {}
  context.logger.debug = () => {}
  context.logger.error = () => {}
  return context
}

const instantProvider = async (engine, agent, messages) => {
  const result = await engine.summarize({ system: 'sys', tools: [], messages }, agent)
  assert.equal(result.provider, 'instant')
  assert.equal(result.model, 'vcc-compiler')
  return result.summary[0].text
}

// Default requests must be identical to the installed official summarizer.
const dir = await mkdtemp(join(tmpdir(), 'blackhole-native-'))
const originalFetch = globalThis.fetch
globalThis.fetch = () => { throw new Error('remote Responses path must never run') }
const calls = []
const llm = { resolveModelInfo: async () => ({}), async *stream(options) {
  calls.push(options)
  yield {type:'block-start',index:0,blockType:'text'}
  yield {type:'text-delta',index:0,text:'Official checkpoint'}
  yield {type:'block-end',index:0,block:{type:'text',text:'Official checkpoint'}}
  yield {type:'finish',reason:{kind:'stop'}}
} }
try {
  const config = {auto:false,maxTokens:4096,headroomTokens:5000,modelPolicies:[{
    provider:'openai',model:'gpt-5',summarizationProvider:'summary',summarizationModel:'small',maxTokens:777,
  }]}
  await writeFile(join(dir,'runtime-mode.json'), JSON.stringify({fallbackMode:'instant',format:'ledger',remoteEnabled:true,sessionFormats:{'sess-1':'index'}}))
  const engine = new RoutingCompactionEngine(stubCtx(llm), {
    ...config,stateDir:dir,format:'index',fallbackMode:'instant',fallbackToLlm:false,
    endpoints:[{provider:'*',baseUrl:'https://unused.invalid/v1',apiKey:'unused'}],
  })
  assert.equal(engine.modeController.getMode(),'native')
  assert.equal(engine.ctx.get('responsesCompactionReplay'),undefined, 'no stale opaque replay bridge is published')
  const official = new BasicCompactionEngine(stubCtx(llm), config)
  const input = {system:'sys',tools:[],messages:longMessages}
  const owner = fakeAgent('openai','gpt-5')
  const actual = await engine.summarize(input,owner)
  const expected = await official.summarize(input,owner)
  assert.deepEqual(calls[0],calls[1], 'exact request envelope, prompt, tool history and model policy parity')
  assert.deepEqual(actual,expected)
  assert.equal(calls[0].provider,'summary')
  assert.equal(calls[0].model,'small')
  assert.equal(calls[0].maxTokens,777)
  assert.deepEqual(calls[0].toolHistory,{tools:[],updates:[]})
  const configured = new RoutingCompactionEngine(stubCtx(llm), {
    auto:false,stateDir:join(dir,'explicit'),summarizationProvider:'summary',summarizationModel:'small',
  })
  const unrouted = {...owner,session:{...owner.session,requestHeader:()=>undefined}}
  assert.equal((await configured.summarize(input,unrouted)).provider,'summary')
  assert.equal((await configured.summarize(input,owner)).provider,'summary')
  const startCalls = calls.length
  const localMessages = nodes.map(node=>node.message)
  const localOwner = {...owner,session:{...owner.session,events:nodes.map(node=>({seq:node.seq,type:'message',message:node.message}))}}
  for (const [mode,provider] of [['blackhole','instant'],['ledger','ledger'],['index','index']]) {
    engine.modeController.setMode(mode)
    const result = await engine.summarize({tools:[],messages:localMessages},localOwner)
    assert.equal(result.provider,provider)
    assert.ok(result.summary[0].text.length>0)
    assert.equal(calls.length,startCalls, 'local modes never call a model')
  }
  engine.modeController.setMode('native')
  await engine.summarize(input,owner)
  assert.equal(calls.length,startCalls+1)
  for (const mode of ['native','blackhole','ledger','index']) {
    engine.modeController.setMode(mode)
    await assert.rejects(engine.summarize(input,owner,AbortSignal.abort(new Error('cancelled'))),/cancelled/)
  }
  assert.equal(calls.length,startCalls+1,'cancelled requests never reach either backend')
  assert.throws(()=>new RoutingCompactionEngine(stubCtx(),{auto:false,unknownPolicy:1}),/Unknown/)
  console.log('hybrid-smoke: PASS (native parity, legacy defaults, no remote, explicit target, three local modes, cancellation)')
} finally {
  globalThis.fetch=originalFetch
  await rm(dir,{recursive:true,force:true})
}
