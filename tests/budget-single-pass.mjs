/**
 * One selection pass, one budget, three entrances.
 *
 * Before the rewrite the checkpoint was budgeted twice: `compileInstantRegion`
 * cut the rows, then the outer renderer cut the already-rendered Markdown, so
 * the newest marker could be deleted by the second pass even though the first
 * pass had kept it inside the limit. The contract:
 *
 * 1. for a fixture pinned at an 8192-token limit, the rendered cost is <= 8192;
 * 2. the newest marker, the newest state line and the recall footer all survive;
 * 3. a repeated run is byte-identical, including the omitted span;
 * 4. the instant, structured and hybrid entrances agree — one selector, not
 *    three different cuts.
 *
 * Run: node tests/budget-single-pass.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { withCompactionServices } from './compaction-context.mjs'
import {
  BLACKHOLE_RECALL_NOTE, DEFAULT_INSTANT_OPTIONS, RoutingCompactionEngine,
  compileBlackholeSummary, compileInstantRegion, estimateEntryTokens,
} from '../lib/index.js'

const LIMIT = 8192
/** Enough turns that the structured checkpoint alone exceeds LIMIT. */
const STEPS = 200
const FOOTER = BLACKHOLE_RECALL_NOTE

/** A region long enough that the limit actually binds. */
const buildNodes = () => {
  const nodes = []
  let seq = 0
  const push = (message) => { nodes.push({ seq, message }); seq += 1 }
  push({
    id: 'u1', role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: '实现 pipeline 并修复编译。禁止改动公共接口。' }],
  })
  for (let step = 0; step < STEPS; step += 1) {
    push({
      id: `a${seq}`, role: 'assistant', source: { kind: 'model', provider: 'openai', model: 'gpt-5' },
      content: [
        {
          type: 'tool-call', id: `call-${seq}`, name: 'read',
          arguments: JSON.stringify({ path: `D:////AI////云服务器////src////stage////module${step}.ts` }),
        },
        { type: 'text', text: `step ${step}: ${'progress detail '.repeat(40)}` },
      ],
    })
    push({
      id: `r${seq}`, role: 'user', source: { kind: 'tool', callId: `call-${seq - 1}` },
      content: [{
        type: 'tool-result', toolCallId: `call-${seq - 1}`, isError: step === STEPS - 1,
        content: [{ type: 'text', text: step === STEPS - 1 ? 'Error: NEWEST_FAILURE_MARKER at module199.ts' : `ok ${step}` }],
      }],
    })
  }
  push({
    id: 'final', role: 'user', source: { kind: 'user' },
    content: [{ type: 'text', text: '最新要求：NEWEST_GOAL_MARKER，回答用中文。' }],
  })
  return nodes
}

const nodes = buildNodes()
const messages = nodes.map((node) => node.message)
const seqs = nodes.map((node) => node.seq)

// --- 1. structured entrance ----------------------------------------------
const structured = compileBlackholeSummary({ messages, seqs, maxTokens: LIMIT })
const structuredTokens = estimateEntryTokens(structured)
assert.ok(structuredTokens <= LIMIT, `structured cost ${structuredTokens} exceeds ${LIMIT}`)
const unbounded = compileBlackholeSummary({ messages, seqs, maxTokens: 1_000_000 })
assert.ok(
  estimateEntryTokens(unbounded) > LIMIT,
  `the fixture must actually bind the limit (unbounded cost ${estimateEntryTokens(unbounded)})`,
)
assert.ok(structured.endsWith(FOOTER), 'the structured checkpoint ends with the recall footer')
assert.ok(structured.includes('NEWEST_GOAL_MARKER'), 'the newest goal survives')
assert.ok(structured.includes('NEWEST_FAILURE_MARKER'), 'the newest failure survives')
assert.match(structured, /\[N? ?entries elided|Omitted source|omitted/iu, 'the cut is annotated, not silent')

// --- 2. instant entrance --------------------------------------------------
const compiled = compileInstantRegion(nodes, DEFAULT_INSTANT_OPTIONS, Number.MAX_SAFE_INTEGER)
const instant = compileBlackholeSummary({ messages, seqs, briefEntries: compiled.entries, maxTokens: LIMIT })
const instantTokens = estimateEntryTokens(instant)
assert.ok(instantTokens <= LIMIT, `instant cost ${instantTokens} exceeds ${LIMIT}`)
assert.ok(instant.endsWith(FOOTER), 'the instant checkpoint ends with the recall footer')
assert.ok(instant.includes('NEWEST_FAILURE_MARKER'), 'the instant entrance keeps the newest failure')

// --- 3. determinism (text and omitted span) ------------------------------
const structuredAgain = compileBlackholeSummary({ messages, seqs, maxTokens: LIMIT })
assert.equal(structuredAgain, structured, 'structured output is byte-stable')
const instantAgain = compileBlackholeSummary({ messages, seqs, briefEntries: compiled.entries, maxTokens: LIMIT })
assert.equal(instantAgain, instant, 'instant output is byte-stable')

// --- 4. hybrid entrance agrees with the instant entrance -----------------
const session = {
  id: 'sess-budget',
  events: nodes.map((node) => ({ seq: node.seq, type: 'message', message: node.message })),
  deriveEventMessage(event) { return event.message ?? null },
  requestHeader() { return { config: { provider: 'deepseek', model: 'deepseek-chat' } } },
}
const dir = await mkdtemp(join(tmpdir(), 'dsh-blackhole-budget-'))
const ctx = withCompactionServices(new Context())
for (const level of ['info', 'warn', 'debug', 'error']) ctx.logger[level] = () => {}
const engine = new RoutingCompactionEngine(ctx, {
  auto: false,
  endpoints: [],
  compileMaxTokens: LIMIT,
  checkpointCap: LIMIT,
  checkpointScale: 0,
  stateDir: dir,
})
engine.modeController.setMode('blackhole')
const hybrid = await engine.summarize(
  { system: 'sys', tools: [], messages },
  { id: 'sess-budget', options: {}, session },
)
await rm(dir, { recursive: true, force: true })

assert.equal(hybrid.provider, 'instant', 'manual local selection uses the deterministic entrance')
const hybridText = hybrid.summary[0].text
const hybridTokens = estimateEntryTokens(hybridText)
assert.ok(hybridTokens <= LIMIT, `hybrid cost ${hybridTokens} exceeds ${LIMIT}`)
assert.ok(hybridText.endsWith(FOOTER), 'the hybrid checkpoint ends with the recall footer')
// One selector means the outer renderer cannot re-cut what the selector chose:
// the same entries at the same limit must render the same bytes.
assert.equal(hybridText, instant, 'hybrid re-renders the selector output untouched')

console.log('budget-single-pass: PASS')
