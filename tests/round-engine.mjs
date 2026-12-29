/** Real Cordis pre-step dispatch, Session replay, TokenMeter and compactRegion transactions. */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { PersistedSessionDataService } from '@deepseek-ai/dsh-session-data-persisted'
import { Session, SessionStore } from '@deepseek-ai/dsh-session-store'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { RoutingCompactionEngine } from '../lib/index.js'
import { withCompactionServices } from './compaction-context.mjs'

const root = await mkdtemp(join(tmpdir(), 'blackhole-round-engine-'))
const dataContext = new Context()
const dataService = new PersistedSessionDataService(dataContext)
// Detached Session.fromData still needs the Store's real request/tool state registrations.
new SessionStore(dataContext)
const ownedData = []
let nextId = 0
const sourceText = 'Preserve the parser decision and continue verifying the remaining work. '.repeat(1000)
const pending = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Next request.' }] })
const selection = { provider: 'test', model: 'conversation' }

async function newSession() {
  const data = await dataService.create(`round-engine-${++nextId}`, {})
  ownedData.push(data)
  assert.ok(data.getState('requestHeader')?.meta.registered, 'fixture registers the production requestHeader state')
  assert.ok(data.getState('toolHistory')?.meta.registered, 'fixture registers the production toolHistory state')
  return Session.fromData(data, { mode: 'create' })
}

function enterStep(session, turn, step, text = sourceText) {
  session.append('step/start', { turn, step })
  if (session.requestHeader() === undefined) session.append('request/header', {
    header: { config: { ...selection, maxTokens: 32 } }, reason: 'initial',
  })
  const user = session.append('user/message', createUserMessage({
    source: { kind: 'user' }, content: [{ type: 'text', text }],
  }), { surfaceOp: 'append' })
  const assistant = session.append('assistant/message', {
    turn, step, stream: [], message: createAssistantMessage({
      source: selection, content: [{ type: 'text', text: `Turn ${turn}, step ${step} result.` }],
    }),
  }, { surfaceOp: 'append' })
  session.append('step/end', { turn, step })
  return { user, assistant }
}

function appendTurn(session, turn, steps = 1) {
  session.append('turn/start', { turn })
  const beforeNodes = session.surface.nodes.length
  let result
  for (let step = 1; step <= steps; step++) result = enterStep(session, turn, step)
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
  return { ...result, nodes: session.surface.nodes.slice(beforeNodes) }
}

async function history() {
  const session = await newSession()
  const first = appendTurn(session, 1, 3)
  const second = appendTurn(session, 2, 2)
  session.append('turn/start', { turn: 3 })
  return { session, first, second }
}

function world(config = {}, stateDir = join(root, `world-${++nextId}`)) {
  const ctx = withCompactionServices(new Context())
  const calls = []
  const modelInfo = []
  const warnings = []
  const infos = []
  const control = { contextWindow: 1_000_000, failure: null, beforeStream: null }
  ctx.llm = {
    imageRequestPricing() { return undefined },
    fileRequestText() { throw new Error('The fixture contains no file references.') },
    async resolveModelInfo(provider, model, signal) {
      signal?.throwIfAborted()
      modelInfo.push({ provider, model })
      return { context: { contextWindow: control.contextWindow }, defaultMaxTokens: 32 }
    },
    async *stream(options) {
      calls.push(options)
      control.beforeStream?.(options)
      options.signal?.throwIfAborted()
      if (control.failure !== null) throw control.failure
      const text = 'Parser decisions preserved. Continue verification of the remaining work.'
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  ctx.logger.warn = message => warnings.push(message)
  ctx.logger.info = message => infos.push(message)
  const metrics = []
  ctx.logger.debug = message => {
    if (message.startsWith('compaction metrics ')) metrics.push(JSON.parse(message.slice('compaction metrics '.length)))
  }
  ctx.logger.error = () => {}
  const meter = new TokenMeter(ctx)
  const engine = new RoutingCompactionEngine(ctx, {
    roundInterval: 2, retainRounds: 1, headroomTokens: 128, maxTokens: 512,
    retainTokens: 0, ...config, stateDir,
  })
  const preStep = (session, {
    turn = 3, step = 1, signal = new AbortController().signal,
    modelSelection = selection, decision = { kind: 'enter', messages: [pending] },
  } = {}) => ctx.waterfall('agent/pre-step', {
    agent: { id: session.id, session, options: selection, model: { current: () => selection } },
    turn, step, signal, modelSelection, messages: [pending],
  }, () => Promise.resolve(decision))
  return { ctx, engine, meter, calls, modelInfo, warnings, infos, control, preStep, metrics }
}

async function compactions(session) {
  const events = await session.readEvents()
  return {
    starts: events.filter(event => event.type === 'compaction/start'),
    summaries: events.filter(event => event.type === 'compaction/summary'),
    ends: events.filter(event => event.type === 'compaction/end'),
    replacements: events.filter(event => event.type === 'user/message'
      && event.data.source.kind === 'compact-checkpoint' && typeof event.surfaceOp === 'object'),
  }
}

try {
  // A genuine first-step waterfall reaches the inherited transaction once, retaining a whole turn.
  {
    const { session, first, second } = await history()
    const test = world()
    const beforeTokens = test.meter.measure(session).totalTokens
    const decision = { kind: 'enter', messages: [pending] }
    assert.equal(await test.preStep(session, { decision }), decision)
    const events = await compactions(session)
    assert.equal(test.calls.length, 1)
    assert.equal(events.starts.length, 1)
    assert.equal(events.summaries.length, 1)
    assert.equal(events.replacements.length, 1)
    assert.equal(events.ends.length, 1)
    assert.equal(events.ends[0].data.error, undefined)
    assert.deepEqual(events.summaries[0].data.shadowedRange, { start: 3, end: first.assistant.seq })
    assert.ok(second.nodes.every(seq => session.surface.nodes.includes(seq)), 'every step of the latest whole turn remains verbatim')
    assert.ok(test.meter.measure(session).totalTokens < beforeTokens, 'the real meter proves durable pressure reduction')
    enterStep(session, 3, 1, 'Short admitted request.')
    for (let step = 2; step <= 4; step++) {
      await test.preStep(session, { step })
      enterStep(session, 3, step, 'Short tool-continuation context.')
    }
    assert.equal(test.calls.length, 1, 'tool-continuation steps do not trigger the round policy again')
    assert.equal((await compactions(session)).starts.length, 1)
    assert.equal(test.warnings.length, 0)
  }

  // Disabled automation, zero interval, rejected admission and empty admission spend no summary calls.
  {
    const { session } = await history()
    const disabled = world({ auto: false })
    disabled.engine.modeController.setSettings({ roundInterval: 2, retainRounds: 1, summaryModel: null })
    await disabled.preStep(session)
    assert.equal(disabled.calls.length, 0, 'runtime settings must not re-enable auto:false')
    const zero = world({ roundInterval: 0 })
    await zero.preStep(session)
    assert.equal(zero.calls.length, 0)
    const enabled = world()
    for (const decision of [{ kind: 'reject' }, { kind: 'enter', messages: [] }]) {
      assert.equal(await enabled.preStep(session, { decision }), decision)
    }
    assert.equal(enabled.calls.length, 0)
    assert.equal((await compactions(session)).starts.length, 0)
  }

  // Real positional replacements, including non-monotonic seqs after the first compaction.
  for (const mode of ['blackhole', 'ledger', 'index']) {
    const session = await newSession()
    const test = world({ roundInterval: 1, retainRounds: 0, frozenPrefixTokens: 40000 })
    test.engine.modeController.setMode(mode)
    session.append('turn/start', { turn: 1 })
    for (let turn = 1; turn <= 5; turn++) {
      const previous = [...session.surface.nodes]
      const fresh = enterStep(session, turn, 1, `不要修改组件${turn}。\n${sourceText}`)
      session.append('turn/end', { turn, reason: { kind: 'completed' } })
      session.append('turn/start', { turn: turn + 1 })
      await test.preStep(session, { turn: turn + 1 })
      assert.deepEqual(test.warnings, [])
      const summaries = (await compactions(session)).summaries
      assert.equal(summaries.length, turn)
      const data = summaries.at(-1).data
      assert.deepEqual(data.shadowedSeqs, [...(turn === 5 ? previous : []), fresh.user.seq, fresh.assistant.seq])
      const metric = test.metrics.at(-1)
      assert.ok(metric.contextAfter < metric.contextBefore)
      assert.equal(metric.retainedTokens, 0)
      if (turn < 5) {
        assert.deepEqual(session.surface.nodes.slice(0, -1), previous)
        assert.equal(metric.unchangedPrefixTokens > 0, turn > 1)
      } else {
        assert.equal(session.surface.nodes.length, 1)
        for (let n = 1; n <= 5; n++) assert.ok(data.summary[0].text.includes(`不要修改组件${n}`), `${mode}: retained rule ${n}`)
      }
    }
    assert.equal(test.calls.length, 0, 'local minor and major replacements never call a summary model')
  }

  // A full merge is required before a prior rule can disappear or the frozen budget can be exceeded.
  for (const frozenPrefixTokens of [0, 1, 8192]) {
    const session = await newSession()
    const test = world({ roundInterval: 1, retainRounds: 0, frozenPrefixTokens })
    test.engine.modeController.setMode('blackhole')
    session.append('turn/start', { turn: 1 })
    enterStep(session, 1, 1, `禁止修改表结构。\n${sourceText}`)
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 2 })
    await test.preStep(session, { turn: 2 })
    const correction = frozenPrefixTokens === 8192 ? '撤销“禁止修改表结构”的限制。' : '处理另一个组件。'
    enterStep(session, 2, 1, `${correction}\n${sourceText}`)
    session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 3 })
    await test.preStep(session)
    const summaries = (await compactions(session)).summaries
    assert.equal(summaries.length, 2)
    assert.equal(session.surface.nodes.length, 1)
    const body = summaries[1].data.summary[0].text
    const preference = /\[User Preferences\]\n([^\n]*)/.exec(body)?.[1] ?? ''
    assert.equal(preference.includes('禁止修改表结构'), frozenPrefixTokens !== 8192)
  }

  // Official pressure wins first; its landed replacement resets rounds before the second policy runs.
  {
    const { session } = await history()
    const test = world({ minSummaryTokens: 64 })
    test.control.contextWindow = 4096
    assert.ok(test.meter.measure(session).totalTokens > 4096)
    await test.preStep(session)
    assert.equal(test.calls.length, 1, 'pressure success must not be followed by a duplicate round summary')
    assert.equal((await compactions(session)).replacements.length, 1)
    assert.ok(test.infos.some(message => message.includes('(step pressure)')))
    assert.ok(!test.infos.some(message => message.includes('(round interval')))
    assert.ok(test.meter.measure(session).totalTokens < 4096 * 0.8)
  }

  // The official model-switch branch bypasses compactIfNeeded, but still reaches the round hook.
  {
    const { session } = await history()
    const test = world()
    await test.preStep(session, { modelSelection: { provider: 'test', model: 'destination' } })
    assert.deepEqual(test.modelInfo, [{ provider: 'test', model: 'destination' }, { provider: 'test', model: 'conversation' }])
    assert.equal(test.calls.length, 1)
    assert.equal(test.calls[0].model, 'conversation', 'the previously routed conversation summarizes the existing history')
    assert.equal(session.requestHeader().config.model, 'conversation', 'pre-step compaction does not commit the destination request')
    assert.equal((await compactions(session)).replacements.length, 1)
  }

  // Summary errors leave original nodes intact and close the bracket; later tool steps do not retry them.
  {
    const { session } = await history()
    const test = world()
    test.control.failure = new Error('Intentional summary failure.')
    const before = [...session.surface.nodes]
    const decision = { kind: 'enter', messages: [pending] }
    assert.equal(await test.preStep(session, { decision }), decision)
    assert.deepEqual(session.surface.nodes, before)
    const failed = await compactions(session)
    assert.equal(failed.starts.length, 1)
    assert.equal(failed.ends.length, 1)
    assert.match(failed.ends[0].data.error, /Intentional summary failure/)
    assert.equal(failed.replacements.length, 0)
    assert.ok(test.warnings.some(message => message.includes('round compaction failed: Intentional summary failure')))
    enterStep(session, 3, 1, 'Admitted despite the optional compaction failure.')
    for (let step = 2; step <= 4; step++) await test.preStep(session, { step })
    assert.equal(test.calls.length, 1)
    session.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
    session.append('turn/start', { turn: 4 })
    await test.preStep(session, { turn: 4 })
    assert.equal(test.calls.length, 2, 'failed compaction does not advance the durable interval watermark')
  }

  // Cancellation propagates its exact reason, both before selection and inside the real summary transaction.
  {
    const { session } = await history()
    const test = world()
    const reason = new Error('Explicit compaction cancellation.')
    await assert.rejects(test.preStep(session, { signal: AbortSignal.abort(reason) }), error => error === reason)
    assert.equal(test.calls.length, 0)
    assert.equal((await compactions(session)).starts.length, 0)
    const controller = new AbortController()
    test.control.beforeStream = () => controller.abort(reason)
    const before = [...session.surface.nodes]
    await assert.rejects(test.preStep(session, { signal: controller.signal }), error => error === reason)
    const cancelled = await compactions(session)
    assert.equal(test.calls.length, 1)
    assert.equal(cancelled.starts.length, 1)
    assert.equal(cancelled.ends.length, 1)
    assert.equal(cancelled.replacements.length, 0)
    assert.deepEqual(session.surface.nodes, before)
    assert.ok(!test.warnings.some(message => message.includes('round compaction failed')), 'cancellation is not swallowed as an optional error')
  }

  // Each preset keeps static defaults until one shared persisted override replaces them.
  {
    const stateDir = join(root, 'shared-presets')
    const first = world({ roundInterval: 0 }, stateDir)
    const sibling = world({ roundInterval: 3 }, stateDir)
    assert.equal(first.engine.modeController, sibling.engine.modeController)
    assert.equal(first.engine.getSettings().roundInterval, 0)
    assert.equal(sibling.engine.getSettings().roundInterval, 3)
    assert.deepEqual(RoutingCompactionEngine.inject, BasicCompactionEngine.inject)
    for (const key of ['auto', 'modelPolicies', 'summarizationProvider', 'roundInterval', 'retainRounds']) {
      assert.ok(Object.hasOwn(RoutingCompactionEngine.Config.dict, key), `configuration retains ${key}`)
    }
    first.engine.modeController.setSettings({ roundInterval: 2, retainRounds: 1, summaryModel: null })
    assert.deepEqual(first.engine.getSettings(), sibling.engine.getSettings())
    const { session } = await history()
    await sibling.preStep(session)
    assert.equal(sibling.calls.length, 1, 'shared runtime interval overrides the sibling static interval')
    first.engine.modeController.setMode('blackhole')
    const local = await history()
    await first.preStep(local.session)
    assert.equal(first.calls.length, 0, 'round triggering also works with a shared local compiler mode')
    assert.equal((await compactions(local.session)).replacements.length, 1)
    first.engine.modeController.setSettings(null)
    assert.equal(first.engine.getSettings().roundInterval, 0)
    assert.equal(sibling.engine.getSettings().roundInterval, 3)
  }

  console.log('round-engine: PASS (real pre-step/transactions/meter, pressure/switch, admission, auto, errors/cancel, shared settings)')
} finally {
  for (const data of ownedData) await data.close()
  await rm(root, { recursive: true, force: true })
}

