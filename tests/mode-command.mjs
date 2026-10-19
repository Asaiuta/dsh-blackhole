/**
 * /blackhole-mode command tests: argument parsing (fallback chain, remote gate,
 * checkpoint format, both globally and per session), controller flips, sticky
 * override persistence (survives a fresh engine instance, reset restores the
 * config defaults, corrupt files are ignored), and the engine-level runtime
 * gates (remote off stops remote attempts and drops the persisted replacement
 * history on the next local checkpoint; a chain switch to `llm` routes the
 * fallback to the native summarizer; `format ledger` short-circuits the whole
 * backend chain and emits verbatim atoms).
 *
 * Run: node tests/mode-command.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import {
  clearRuntimeModeOverride,
  createModeCommand,
  loadRuntimeModeOverride,
  MODE_COMMAND_NAME,
  parseModeCommandInput,
  registerModeCommand,
  RoutingCompactionEngine,
  RUNTIME_MODE_FILE,
  saveRuntimeModeOverride,
} from '../lib/index.js'
import * as BlackholeCommands from '../lib/commands-plugin.js'

// ── 1. parsing ──────────────────────────────────────────────────────────
assert.deepEqual(parseModeCommandInput(''), { action: 'status' })
assert.deepEqual(parseModeCommandInput('   '), { action: 'status' })
assert.deepEqual(parseModeCommandInput('instant'), { action: 'mode', mode: 'instant' })
assert.deepEqual(parseModeCommandInput('Instant-Then-Llm'), { action: 'mode', mode: 'instant-then-llm' })
assert.deepEqual(parseModeCommandInput('llm'), { action: 'mode', mode: 'llm' })
assert.deepEqual(parseModeCommandInput('reset'), { action: 'reset' })
assert.deepEqual(parseModeCommandInput('remote'), { action: 'remote' })
assert.deepEqual(parseModeCommandInput('remote on'), { action: 'remote', enabled: true })
assert.deepEqual(parseModeCommandInput(' remote off '), { action: 'remote', enabled: false })
assert.equal(parseModeCommandInput('remote sideways').action, 'invalid')
assert.equal(parseModeCommandInput('turbo').action, 'invalid')
assert.equal(parseModeCommandInput('instant llm').action, 'invalid')
// `format` is a second axis: it changes the checkpoint body, not the backend.
assert.deepEqual(parseModeCommandInput('format'), { action: 'format', session: false, reset: false })
assert.deepEqual(parseModeCommandInput('format ledger'), { action: 'format', format: 'ledger', session: false, reset: false })
assert.deepEqual(parseModeCommandInput('FORMAT Blackhole'), { action: 'format', format: 'blackhole', session: false, reset: false })
assert.deepEqual(parseModeCommandInput('format ledger session'), { action: 'format', format: 'ledger', session: true, reset: false })
assert.deepEqual(parseModeCommandInput('format default session'), { action: 'format', session: true, reset: true })
assert.deepEqual(parseModeCommandInput('format default'), { action: 'format', session: false, reset: true })
assert.equal(parseModeCommandInput('format gold').action, 'invalid')
assert.match(parseModeCommandInput('format gold').message, /未知格式 "gold"/)
assert.equal(parseModeCommandInput('format ledger weekly').action, 'invalid')
assert.match(parseModeCommandInput('format ledger weekly').message, /未知参数/)
console.log('OK: parseModeCommandInput (status / mode / remote / reset / format[±session] / invalid)')

// ── 2. override persistence primitives ──────────────────────────────────
const scratch = await mkdtemp(join(tmpdir(), 'dsh-blackhole-mode-file-'))
try {
  assert.equal(loadRuntimeModeOverride(scratch), undefined, 'missing file → undefined')
  await writeFile(join(scratch, RUNTIME_MODE_FILE), '{not json')
  assert.equal(loadRuntimeModeOverride(scratch), undefined, 'corrupt file → undefined')
  await writeFile(join(scratch, RUNTIME_MODE_FILE), JSON.stringify({
    fallbackMode: 'warp', remoteEnabled: 'yes', bogus: true,
  }))
  assert.equal(loadRuntimeModeOverride(scratch), undefined, 'no valid fields → undefined')
  assert.equal(saveRuntimeModeOverride(scratch, { fallbackMode: 'llm', remoteEnabled: false }), true)
  const saved = loadRuntimeModeOverride(scratch)
  assert.equal(saved?.fallbackMode, 'llm')
  assert.equal(saved?.remoteEnabled, false)
  assert.equal(typeof saved?.savedAt, 'string')
  // The format axis persists independently of the fallback chain, and unknown
  // format values (from a newer/older build) are dropped per-entry instead of
  // invalidating the whole override.
  assert.equal(saveRuntimeModeOverride(scratch, {
    format: 'ledger',
    sessionFormats: { 'sess-a': 'ledger', 'sess-b': 'bogus', 'sess-c': 'blackhole' },
  }), true)
  const savedFormat = loadRuntimeModeOverride(scratch)
  assert.equal(savedFormat?.format, 'ledger')
  assert.deepEqual(savedFormat?.sessionFormats, { 'sess-a': 'ledger', 'sess-c': 'blackhole' })
  assert.equal(savedFormat?.fallbackMode, undefined, 'format-only override has no mode delta')
  assert.equal(loadRuntimeModeOverride(undefined), undefined, 'no dir → undefined')
  assert.equal(saveRuntimeModeOverride(undefined, {}), false)
  assert.equal(clearRuntimeModeOverride(undefined), false)
  assert.equal(clearRuntimeModeOverride(scratch), true)
  assert.equal(loadRuntimeModeOverride(scratch), undefined)
  console.log('OK: runtime override file (load / save / clear, corrupt + foreign files ignored)')
} finally {
  await rm(scratch, { recursive: true, force: true })
}

// ── 3. controller seam (unit, no engine) ────────────────────────────────
const controller = {
  fallbackMode: 'instant',
  remoteEnabled: true,
  endpointLine: 'openai/gpt-5 → fake',
  format: 'blackhole',
  formatDefault: 'blackhole',
  sessionFormats: new Map(),
  getFallbackMode() { return this.fallbackMode },
  getFallbackModeDefault() { return 'instant' },
  setFallbackMode(mode) { this.fallbackMode = mode },
  isRemoteEnabled() { return this.remoteEnabled },
  isRemoteEnabledDefault() { return true },
  setRemoteEnabled(enabled) { this.remoteEnabled = enabled },
  getFormat(sessionId) {
    return (sessionId !== undefined ? this.sessionFormats.get(sessionId) : undefined) ?? this.format
  },
  getFormatDefault() { return this.formatDefault },
  setFormat(format, sessionId) {
    if (sessionId !== undefined) {
      if (format === undefined) this.sessionFormats.delete(sessionId)
      else this.sessionFormats.set(sessionId, format)
      return
    }
    this.format = format ?? this.formatDefault
  },
  listSessionFormats() { return Object.fromEntries(this.sessionFormats) },
  resetRuntimeMode() {
    this.fallbackMode = 'instant'
    this.remoteEnabled = true
    this.format = this.formatDefault
    this.sessionFormats.clear()
  },
  describeEndpoints() { return this.endpointLine },
}
const registered = []
const disposer = registerModeCommand(
  { register(definition) { registered.push(definition); return () => {} } },
  controller,
)
assert.equal(registered.length, 1)
assert.equal(registered[0].name, MODE_COMMAND_NAME)
assert.equal(typeof disposer, 'function')
const command = registered[0]

const status = await command.handler({ rawInput: '' })
assert.equal(status.kind, 'success')
assert.match(status.text, /回退链：instant/)
assert.match(status.text, /远端 Responses 压缩：已启用/)
assert.doesNotMatch(status.text, /运行时覆盖/)

const toLlm = await command.handler({ rawInput: 'llm' })
assert.equal(controller.fallbackMode, 'llm')
assert.match(toLlm.text, /回退链已切换为 llm/)
const after = await command.handler({ rawInput: '' })
assert.match(after.text, /回退链：llm/)
assert.match(after.text, /运行时覆盖；配置默认：instant/)

const remoteOff = await command.handler({ rawInput: 'remote off' })
assert.equal(controller.remoteEnabled, false)
assert.match(remoteOff.text, /已禁用/)
const remoteStatus = await command.handler({ rawInput: 'remote' })
assert.match(remoteStatus.text, /当前已禁用/)
const remoteOn = await command.handler({ rawInput: 'remote on' })
assert.equal(controller.remoteEnabled, true)
assert.match(remoteOn.text, /已重新启用/)

const reset = await command.handler({ rawInput: 'reset' })
assert.equal(controller.fallbackMode, 'instant')
assert.equal(controller.remoteEnabled, true)
assert.match(reset.text, /回到配置默认/)

// ── 3b. the format axis (global default + per-session override) ─────────
const formatReport = await command.handler({ rawInput: 'format' })
assert.equal(formatReport.kind, 'success')
assert.match(formatReport.text, /检查点格式（全局）：blackhole/)
const toLedger = await command.handler({ rawInput: 'format ledger' })
assert.equal(controller.format, 'ledger')
assert.match(toLedger.text, /全局检查点格式已切换为 ledger/)
const globalStatus = await command.handler({ rawInput: '' })
assert.match(globalStatus.text, /检查点格式：ledger — .*（运行时覆盖；配置默认：blackhole）/)
assert.doesNotMatch(globalStatus.text, /会话级格式覆盖/)
// A session switch needs a session; the command must refuse instead of
// silently writing a global override.
const noSession = await command.handler({ rawInput: 'format blackhole session' })
assert.equal(noSession.kind, 'error')
assert.match(noSession.text, /没有可用的 session id/)
assert.equal(controller.format, 'ledger', 'a refused session switch leaves the global format alone')
const sessionAgent = { session: { id: 'abcdef0123456789' } }
const sessionSwitch = await command.handler({ rawInput: 'format blackhole session', agent: sessionAgent })
assert.equal(sessionSwitch.kind, 'success')
assert.equal(controller.getFormat('abcdef0123456789'), 'blackhole')
assert.match(sessionSwitch.text, /本会话 abcdef01 的检查点格式已切换为 blackhole/)
const sessionStatus = await command.handler({ rawInput: '', agent: sessionAgent })
assert.match(sessionStatus.text, /^检查点格式：blackhole —/m)
assert.match(sessionStatus.text, /会话级格式覆盖：abcdef01=blackhole/)
// `format` alone reports the global value; there is deliberately no
// "format session" form (a trailing `session` only qualifies a switch).
const sessionReport = await command.handler({ rawInput: 'format session', agent: sessionAgent })
assert.equal(sessionReport.kind, 'error')
assert.match(sessionReport.text, /未知格式 "session"/)
const sessionClear = await command.handler({ rawInput: 'format default session', agent: sessionAgent })
assert.match(sessionClear.text, /已清除本会话 abcdef01 的格式覆盖；回到全局 ledger/)
assert.deepEqual(controller.listSessionFormats(), {})
const globalClear = await command.handler({ rawInput: 'format default' })
assert.match(globalClear.text, /已清除全局格式覆盖；回到配置默认 blackhole/)
assert.equal(controller.format, 'blackhole')
console.log('OK: /blackhole-mode format axis (global / per-session / refuse-without-session / clear)')

const invalid = await command.handler({ rawInput: 'turbo' })
assert.equal(invalid.kind, 'error')
assert.match(invalid.text, /未知模式 "turbo"/)
console.log('OK: /blackhole-mode handler flips the controller (unit seam)')

// ── 4. engine-level: sticky overrides + runtime gates ───────────────────
let remoteHits = 0
const server = createServer((req, res) => {
  remoteHits += 1
  req.resume()
  req.on('end', () => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const events = [
      { type: 'response.output_item.done', item: { type: 'compaction', encrypted_content: 'opaque' } },
      { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 1 } } },
    ]
    for (const event of events) res.write(`data: ${JSON.stringify(event)}\n\n`)
    res.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()

const dir = await mkdtemp(join(tmpdir(), 'dsh-blackhole-mode-engine-'))
try {
  const stubCtx = () => {
    const commands = []
    const context = new Context()
    context.provide('commands', { register(definition) { commands.push(definition); return () => {} } })
    context.logger.info = () => {}
    context.logger.warn = () => {}
    context.logger.debug = () => {}
    context.logger.error = () => {}
    return { context, commands }
  }
  const endpoint = {
    provider: 'openai', model: 'gpt-5',
    baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: 'k', label: 'fake',
  }
  const fakeAgent = (provider, model) => ({
    id: 'mode-sess',
    options: {},
    session: {
      id: 'mode-sess',
      events: [],
      deriveEventMessage() { return null },
      requestHeader() { return { config: { provider, model } } },
    },
  })
  const messages = [
    { id: 'u0', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello there. '.repeat(400) }] },
  ]
  const modeCommandOf = (engine) => engine
  const summarize = (engine, agent) => engine.summarize({ system: 'sys', tools: [], messages }, agent)

  // 4a. gate off → instant, zero network, no persisted remote state,
  //     and the switch itself persists into the state dir
  const first = stubCtx()
  const engine = new RoutingCompactionEngine(first.context, {
    auto: false,
    endpoints: [endpoint],
    stateDir: dir,
  })
  const modeCommand = first.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
  assert.ok(modeCommand === undefined, 'the engine alone no longer registers commands')
  // Commands live in the dedicated inject-gated plugin (official
  // dsh-command-compact shape); run its apply against the composed context.
  BlackholeCommands.apply(first.context)
  const modeCommandDef = first.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
  assert.ok(modeCommandDef, '/blackhole-mode registered via the commands plugin')
  const off = await modeCommandDef.handler({ rawInput: 'remote off' })
  assert.match(off.text, /已禁用/)
  const instant = await summarize(engine, fakeAgent('openai', 'gpt-5'))
  assert.equal(instant.provider, 'instant')
  assert.equal(remoteHits, 0)
  assert.equal(await engine.state.load('mode-sess'), undefined)
  const persistedOverride = loadRuntimeModeOverride(dir)
  assert.equal(persistedOverride?.fallbackMode, 'instant')
  assert.equal(persistedOverride?.remoteEnabled, false)

  // 4b. gate on → remote v2 succeeds and persists the replacement history
  const on = await modeCommandDef.handler({ rawInput: 'remote on' })
  assert.match(on.text, /已重新启用/)
  const remote = await summarize(engine, fakeAgent('openai', 'gpt-5'))
  assert.equal(remote.provider, 'fake')
  assert.equal(remoteHits, 1)
  const persisted = await engine.state.load('mode-sess')
  assert.ok(persisted, 'remote replacement history persisted')
  assert.equal(persisted.replacementHistory.at(-1).encrypted_content, 'opaque')

  // 4c. gate off again → the next local checkpoint removes the persisted history
  await modeCommandDef.handler({ rawInput: 'remote off' })
  const instantAgain = await summarize(engine, fakeAgent('openai', 'gpt-5'))
  assert.equal(instantAgain.provider, 'instant')
  assert.equal(await engine.state.load('mode-sess'), undefined)
  console.log('OK: runtime remote gate (off → instant + history dropped; on → remote v2)')

  // 4d. sticky across "restarts": a fresh engine over the same state dir
  //     re-applies the override, and reset returns to the config defaults
  const restarted = stubCtx()
  const engine2 = new RoutingCompactionEngine(restarted.context, {
    auto: false,
    endpoints: [endpoint],
    stateDir: dir,
  })
  BlackholeCommands.apply(restarted.context)
  const modeCommand2 = restarted.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
  const restartedStatus = await modeCommand2.handler({ rawInput: '' })
  assert.match(restartedStatus.text, /远端 Responses 压缩：已禁用（运行时覆盖；配置默认：已启用）/)
  const resetResult = await modeCommand2.handler({ rawInput: 'reset' })
  assert.match(resetResult.text, /回到配置默认/)
  assert.equal(loadRuntimeModeOverride(dir), undefined)
  const engine3 = stubCtx()
  new RoutingCompactionEngine(engine3.context, { auto: false, endpoints: [endpoint], stateDir: dir })
  BlackholeCommands.apply(engine3.context)
  const freshStatus = await engine3.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
    .handler({ rawInput: '' })
  assert.match(freshStatus.text, /远端 Responses 压缩：已启用/)
  assert.doesNotMatch(freshStatus.text, /运行时覆盖/)
  console.log('OK: sticky override survives a fresh engine; reset restores config defaults')

  // 4e. chain switch to `llm` → remote failure routes to the native summarizer
  //     (fresh state dir so the gate state from 4a-4c does not leak in)
  let llmCalls = 0
  const failing = createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end('boom')
    })
  })
  await new Promise((resolve) => failing.listen(0, '127.0.0.1', resolve))
  const llmDir = await mkdtemp(join(tmpdir(), 'dsh-blackhole-mode-llm-'))
  const second = stubCtx()
  const llmEngine = new RoutingCompactionEngine(second.context, {
    auto: false,
    endpoints: [{ ...endpoint, baseUrl: `http://127.0.0.1:${failing.address().port}/v1` }],
    stateDir: llmDir,
  })
  BlackholeCommands.apply(second.context)
  const llmModeCommand = second.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
  await llmModeCommand.handler({ rawInput: 'llm' })
  second.context.llm = {
    async *stream() {
      llmCalls += 1
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text: 'LLM MODE SUMMARY' }
      yield { type: 'block-end', index: 0, block: { type: 'text', text: 'LLM MODE SUMMARY' } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const viaLlm = await summarize(llmEngine, fakeAgent('openai', 'gpt-5'))
  assert.equal(viaLlm.provider, 'openai')
  assert.ok(viaLlm.summary[0].text.includes('LLM MODE SUMMARY'))
  assert.equal(llmCalls, 1)
  console.log('OK: runtime chain switch to llm (remote 500 → native LLM summarizer)')
  failing.close()
  await rm(llmDir, { recursive: true, force: true })

  // 4f. `format ledger` is a format, not a backend: it short-circuits both the
  //     remote gate and the fallback chain (zero network) and emits verbatim
  //     atoms instead of prose.
  const ledgerDir = await mkdtemp(join(tmpdir(), 'dsh-blackhole-mode-ledger-'))
  const fmtCtx = stubCtx()
  const fmtEngine = new RoutingCompactionEngine(fmtCtx.context, {
    auto: false,
    endpoints: [endpoint],
    stateDir: ledgerDir,
  })
  BlackholeCommands.apply(fmtCtx.context)
  const fmtCommand = fmtCtx.commands.find((definition) => definition.name === MODE_COMMAND_NAME)
  const fmtDefault = await fmtCommand.handler({ rawInput: 'format' })
  assert.match(fmtDefault.text, /检查点格式（全局）：blackhole/)
  const switchedGlobal = await fmtCommand.handler({ rawInput: 'format ledger' })
  assert.match(switchedGlobal.text, /全局检查点格式已切换为 ledger/)

  const agentWithId = (id, provider, model) => ({
    id,
    options: {},
    session: {
      id,
      events: [],
      deriveEventMessage() { return null },
      requestHeader() { return { config: { provider, model } } },
    },
  })
  const filler = '这一段是无关的散文说明，只用来撑大被遮蔽的区域。'.repeat(150)
  const ledgerMessages = [
    {
      id: 'l0', role: 'user', source: { kind: 'user' },
      content: [{ type: 'text', text: `开始重构压缩管线。${filler}` }],
    },
    {
      id: 'l1', role: 'assistant', source: { kind: 'assistant' },
      content: [
        { type: 'tool-call', name: 'read', arguments: JSON.stringify({ path: 'D:\\AI\\云服务器\\src\\engine\\runner.ts' }) },
        { type: 'tool-call', name: 'bash', arguments: JSON.stringify({ command: 'pnpm -w run build --filter dsh-blackhole' }) },
        { type: 'tool-call', name: 'write', arguments: JSON.stringify({ path: 'D:\\AI\\云服务器\\src\\engine\\runner.ts' }) },
      ],
    },
    {
      id: 'l2', role: 'tool', source: { kind: 'tool' },
      content: [{ type: 'text', text: 'Error: TS2345 Argument of type string is not assignable\nbuild finished in 1.2s' }],
    },
    {
      id: 'l3', role: 'assistant', source: { kind: 'assistant' },
      content: [
        { type: 'tool-call', name: 'write', arguments: JSON.stringify({ path: 'D:\\AI\\云服务器\\src\\engine\\ledger.ts' }) },
      ],
    },
  ]
  const ledgerAgent = {
    ...agentWithId('ledger-sess', 'openai', 'gpt-5'),
    session: {
      id: 'ledger-sess',
      events: [
        { seq: 10, message: { id: 'l0' } },
        { seq: 20, message: { id: 'l1' } },
        { seq: 30, message: { id: 'l2' } },
        { seq: 40, message: { id: 'l3' } },
      ],
      deriveEventMessage(event) { return event.message ?? null },
      requestHeader() { return { config: { provider: 'openai', model: 'gpt-5' } } },
    },
  }
  const hitsBeforeLedger = remoteHits
  const ledgerOut = await fmtEngine.summarize(
    { system: 'sys', tools: [], messages: ledgerMessages },
    ledgerAgent,
  )
  const ledgerText = ledgerOut.summary.map((block) => block.text ?? '').join('\n')
  assert.equal(ledgerOut.provider, 'ledger')
  assert.equal(ledgerOut.model, 'verbatim-atoms')
  assert.equal(remoteHits, hitsBeforeLedger, 'the ledger never touches the network')
  assert.equal(await fmtEngine.state.load('ledger-sess'), undefined, 'the ledger persists no remote history')
  assert.match(ledgerText, /^## 关键事实（逐字，勿改写）$/m)
  assert.match(ledgerText, /^P(#\d+)? D:\\AI\\云服务器\\src\\engine\\runner\.ts$/m)
  assert.match(ledgerText, /^C(#\d+)? pnpm -w run build --filter dsh-blackhole$/m)
  assert.match(ledgerText, /^F(#\d+)? Error: TS2345 /m)
  assert.match(ledgerText, /^## 写入时间线（按 seq 升序，最后一条即最后一次）$/m)
  assert.match(ledgerText, /^W 20 write .*runner\.ts$/m)
  assert.match(ledgerText, /^W 40 write .*ledger\.ts$/m)
  assert.doesNotMatch(ledgerText, /这一段是无关的散文说明/, 'the ledger carries no prose from the region')

  // global back to blackhole; a per-session override wins for exactly one id
  await fmtCommand.handler({ rawInput: 'format default' })
  const perSession = await fmtCommand.handler({
    rawInput: 'format ledger session', agent: { session: { id: 'sess-ledger1' } },
  })
  assert.match(perSession.text, /本会话 sess-led 的检查点格式已切换为 ledger/)
  const viaSession = await fmtEngine.summarize(
    { system: 'sys', tools: [], messages: ledgerMessages },
    agentWithId('sess-ledger1', 'openai', 'gpt-5'),
  )
  assert.equal(viaSession.provider, 'ledger', 'the session override selects the ledger')
  const viaOther = await summarize(fmtEngine, agentWithId('sess-other-9', 'openai', 'gpt-5'))
  assert.equal(viaOther.provider, 'fake', 'other sessions keep the global blackhole → remote')
  const clearedSession = await fmtCommand.handler({
    rawInput: 'format default session', agent: { session: { id: 'sess-ledger1' } },
  })
  assert.match(clearedSession.text, /已清除本会话 sess-led 的格式覆盖；回到全局 blackhole/)
  const persistedFormat = loadRuntimeModeOverride(ledgerDir)
  assert.equal(persistedFormat?.format, 'blackhole', 'the format axis round-trips through the state file')
  assert.equal(persistedFormat?.sessionFormats, undefined, 'cleared session overrides are not persisted')

  // The user-facing promise is "survives a restart", so prove it: a fresh
  // engine over the same state dir must come up in the overridden format.
  await fmtCommand.handler({ rawInput: 'format ledger' })
  const rebootCtx = stubCtx()
  const rebooted = new RoutingCompactionEngine(rebootCtx.context, {
    auto: false,
    endpoints: [endpoint],
    stateDir: ledgerDir,
  })
  assert.equal(rebooted.modeController.getFormat(), 'ledger', 'a restart re-applies the format override')
  assert.equal(rebooted.modeController.getFormatDefault(), 'blackhole', 'the config default is untouched')
  assert.deepEqual(rebooted.modeController.listSessionFormats(), {})
  console.log('OK: format ledger (zero network, verbatim atoms, per-session override, survives restart)')
  await rm(ledgerDir, { recursive: true, force: true })
} finally {
  server.close()
  await rm(dir, { recursive: true, force: true })
}
