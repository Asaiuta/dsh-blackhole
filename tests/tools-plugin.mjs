/**
 * blackhole-tools plugin tests: the recall tool goes through the official
 * `defineTool()` wrapper — author-DSL parameters compile to enforced JSON
 * Schema, invalid arguments are rejected before execute, and the output
 * render projects the canonical `{ text }` value.
 *
 * Run: node tests/tools-plugin.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as plugin from '../lib/tools-plugin.js'
import { createRecallTool, registerRecallTool, getModeController } from '../lib/index.js'
import ToolRuntime, { assertObjectJsonSchema, assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'

// Regression: the previous host path passed this author DSL straight through.
assert.throws(() => assertSupportedJsonSchema(createRecallTool(() => undefined).output.schema), /required/)

// ── 1. registration through the inject-gated apply ──────────────────────
const registered = []
let unregistered = 0
const directory = await mkdtemp(join(tmpdir(), "blackhole-tools-"))
const controller = getModeController(directory)
const ctx = new Context()
ctx.provide('compaction', {modeController:controller})
ctx.provide('tools', {
  register(definition) {
    assertObjectJsonSchema(definition.parameters)
    assertSupportedJsonSchema(definition.output.schema)
    registered.push(definition)
    return () => { unregistered++ }
  },
})
ctx.logger.info = () => {}; ctx.logger.warn = () => {}; ctx.logger.error = () => {}; ctx.logger.debug = () => {}
plugin.apply(ctx)

assert.equal(registered.length, 0, 'native has no recall')
controller.setMode('blackhole')
assert.equal(registered.length, 1, 'exactly one tool registered')
const tool = registered[0]
assert.equal(tool.name, 'recall')
assert.equal(typeof tool.execute, 'function')

// 1a. author DSL compiled to enforced JSON Schema (required lifted to an array)
assert.ok(Array.isArray(tool.parameters.required) === false || tool.parameters.required === undefined,
  'parameters compile to a JSON-Schema object root')
assert.equal(tool.parameters.type, 'object')
assert.ok(tool.parameters.properties.query, 'query property present')
assert.equal(tool.parameters.properties.scope.enum[0], 'lineage', 'enum survives compilation')
assert.ok(tool.parameters.properties.expand.items, 'expand items compile')

// 1b. output schema compiled from the author DSL
assert.equal(tool.output.schema.type, 'object')
assert.deepEqual(tool.output.schema.required, ['text'], 'inline required flag lifted')

// ── 2. invalid arguments rejected before execute ────────────────────────
await assert.rejects(
  () => tool.execute({ page: 'not-a-number' }, {}),
  (error) => error.name === 'ToolArgsError',
  'defineTool validates arguments against the compiled schema',
)

// ── 3. execution with a session-shaped fake ─────────────────────────────
const fakeSession = {
  events: [
    { seq: 0, type: 'user/message', data: {} },
    { seq: 1, type: 'assistant/message', data: {} },
  ],
  deriveEventMessage(event) {
    if (event.seq === 0) return { id: 'u0', role: 'user', content: [{ type: 'text', text: 'Fix the parser behavior.' }] }
    return null
  },
}
const ok = await tool.execute({ query: 'parser' }, { agent: { session: fakeSession } })
assert.equal(typeof ok.text, 'string')
assert.ok(ok.text.length > 0, 'recall produced its rendered response')

// ── 4. no session → concise hint, not a crash ───────────────────────────
const noSession = await tool.execute({}, {})
assert.match(noSession.text, /No session is available for recall/)

// ── 5. render projects the canonical value ──────────────────────────────
const blocks = tool.output.render({}, { text: 'rendered body' })
assert.deepEqual(blocks, [{ type: 'text', text: 'rendered body' }])

// The exported host adapter and preset plugin must register identical schemas.
let hostTool
let released = 0
const dispose = registerRecallTool({ register(definition) {
  assertObjectJsonSchema(definition.parameters)
  assertSupportedJsonSchema(definition.output.schema)
  hostTool = definition
  return () => { released++ }
} }, () => undefined)
assert.deepEqual(hostTool.parameters, tool.parameters)
assert.deepEqual(hostTool.output.schema, tool.output.schema)
dispose()
assert.equal(released, 1)
for (const mode of ['ledger','index','blackhole']) controller.setMode(mode)
assert.equal(registered.length,1,'local format changes reuse one tool')
assert.equal(unregistered,0)
controller.setMode('native')
assert.equal(unregistered,1,'native unregisters recall')
controller.setMode('index')
assert.equal(registered.length,2,'local can register again')
await ctx.fiber.dispose()
assert.equal(unregistered,2,'teardown unregisters the live tool')
controller.setMode('native')
controller.setMode('ledger')
assert.equal(registered.length,2,'teardown removes mode subscription')
await rm(directory,{recursive:true,force:true})

console.log('OK: blackhole-tools plugin (defineTool wrapper, validation, exec, render)')
// The real registry emits tools/change so request tool schemas follow the switch.
const realDirectory = await mkdtemp(join(tmpdir(), 'blackhole-real-tools-'))
const shared = getModeController(realDirectory)
const owners = []
let toolChanges = 0
for (let index = 0; index < 2; index++) {
  const owner = new Context()
  owner.provide('systemPrompt', { tools() { return () => {} } })
  owner.provide('compaction', { modeController: shared })
  const runtime = new ToolRuntime(owner)
  // 0.2.3 resolves `get()` through a root registry; the host installs a native
  // one, and without it every lookup throws ToolRegistryUnavailableError.
  owner.tools.setRoot(new NativeToolRegistry())
  owner.on('tools/change', () => { toolChanges++ })
  plugin.apply(owner)
  owners.push({ owner, runtime })
  assert.equal(runtime.get('recall'), undefined)
}
shared.setMode('ledger')
for (const { runtime } of owners) assert.equal(runtime.get('recall')?.name, 'recall')
const afterRegistration = toolChanges
shared.setMode('index')
assert.equal(toolChanges, afterRegistration, 'local modes reuse the real registration')
shared.setMode('native')
for (const { runtime } of owners) assert.equal(runtime.get('recall'), undefined)
assert.ok(toolChanges > afterRegistration, 'removal invalidates the request tool schema')
shared.setMode('blackhole')
for (const { owner } of owners) await owner.fiber.dispose()
shared.setMode('native')
shared.setMode('ledger')
await rm(realDirectory, {recursive:true,force:true})
console.log('OK: two real tool registries follow mode changes and release their subscriptions')
console.log('ALL TOOLS PLUGIN TESTS PASSED')
