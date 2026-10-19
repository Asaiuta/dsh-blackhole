/**
 * Runtime smoke test: compose the engine through the real loader, exactly like
 * the official compaction-basic loader-composition spec, and assert that
 * `ctx.compaction` resolves to our engine.
 *
 * Run: node tests/smoke-load.mjs
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import Engine from '../lib/index.js'
import * as BlackholeCommands from '../lib/commands-plugin.js'
import * as BlackholeHttp from '../lib/http-plugin.js'
import * as BlackholeTools from '../lib/tools-plugin.js'
import { assertObjectJsonSchema, assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'

const root = await mkdtemp(join(tmpdir(), 'dsh-blackhole-'))
const configPath = join(root, 'cordis.yml')
// `stateDir` is pinned to the scratch tree on purpose: this test drives the
// runtime-mode routes, and those PERSIST into the state dir. Left at its
// default (~/.dsh/plugins/dsh-blackhole/state) the test would write a real
// runtime-mode.json into the user's home on every run.
const stateDir = join(root, 'state').split('\\').join('/')
await writeFile(configPath, `[
  { id: llm, name: '@deepseek-ai/dsh-llm' },
  { id: session, name: '@deepseek-ai/dsh-session' },
  { id: session-projection, name: '@deepseek-ai/dsh-session-projection' },
  { id: token-meter, name: '@deepseek-ai/dsh-token-meter' },
  { id: timer, name: '@deepseek-ai/cordis-plugin-timer' },
  { id: dsh-blackhole, name: dsh-blackhole, config: {
    stateDir: '${stateDir}',
    endpoints: [
      { provider: 'openai', baseUrl: 'https://api.openai.com/v1', apiKeyEnv: 'OPENAI_API_KEY' },
      { provider: '*', model: '*', baseUrl: 'https://gateway.example.com/v1', apiKeyEnv: 'MY_GW_KEY' }
    ],
    timeoutMs: 30000,
    fallbackToLlm: true,
    auto: true
  } },
  { id: blackhole-commands, name: 'dsh-blackhole/commands' },
  { id: blackhole-tools, name: 'dsh-blackhole/tools' },
  { id: blackhole-http, name: 'dsh-blackhole/http' }
]\n`)

const context = new Context()
context.baseUrl = pathToFileURL(root).href + '/'
await context.plugin(Loader)
context.loader.builtins.include = Include
const modules = new Map([
  ['@deepseek-ai/cordis-plugin-timer', (await import('@deepseek-ai/cordis-plugin-timer')).default],
  ['@deepseek-ai/dsh-llm', LlmRuntime],
  ['@deepseek-ai/dsh-session', SessionStore],
  // The rc.2 token meter declares `static inject = ['sessionProjections']`,
  // so the projection registry must be part of the composition or the meter
  // (and with it our engine's `inject = ['llm', 'tokenMeter', 'sessions']`)
  // never resolves and `ctx.compaction` stays undefined.
  ['@deepseek-ai/dsh-session-projection', SessionProjection],
  ['@deepseek-ai/dsh-token-meter', TokenMeter],
  ['dsh-blackhole', Engine],
  ['dsh-blackhole/commands', BlackholeCommands],
  ['dsh-blackhole/http', BlackholeHttp],
  ['dsh-blackhole/tools', BlackholeTools],
])
// The commands registry must exist BEFORE the loader starts: the
// blackhole-commands plugin declares `inject = ['commands', 'compaction']`,
// so cordis defers its start until the registry is provided — the official
// host plane mounts dsh-commands the same way, ahead of the preset groups.
let recallCommandMounted = 0
let modeCommandMounted = 0
let recallCommandUnmounted = 0
let modeCommandUnmounted = 0
const removeCommands = context.provide('commands', {
  register(definition) {
    if (definition.name === 'blackhole-recall') recallCommandMounted += 1
    if (definition.name === 'blackhole-mode') modeCommandMounted += 1
    return () => {
      if (definition.name === 'blackhole-recall') recallCommandUnmounted += 1
      if (definition.name === 'blackhole-mode') modeCommandUnmounted += 1
    }
  },
})

// The settings-page bridge declares `inject = ['webServer', 'compaction']`, so
// the router must exist BEFORE the loader starts too — exactly the deferral the
// commands registry above relies on. A plain object suffices: `apply` only
// calls `register`.
const modeRoutes = []
const modeRoutesRemoved = []
context.provide('webServer', {
  register(route) {
    modeRoutes.push(route)
    return () => { modeRoutesRemoved.push(route.path) }
  },
})

context.loader.internal = {
  version: 'v2',
  async import(specifier) {
    if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
    return modules.get(specifier)
  },
}

await context.loader.create({
  name: 'cordis:include',
  config: { path: pathToFileURL(configPath).href },
})
await context.loader.await()

for (const entry of context.loader.entries()) {
  console.log('entry:', entry.options.id ?? entry.options.name, '| fiber:', entry.fiber !== undefined, '| disabled:', entry.disabled, entry.error ? `| ERROR: ${entry.error.stack ?? entry.error}` : '')
}

const engine = context.get('compaction')
if (!engine) throw new Error('ctx.compaction did not resolve')
if (!(engine instanceof Engine)) {
  throw new Error(`ctx.compaction is not our engine: ${engine.constructor.name}`)
}
console.log(`OK: ctx.compaction → ${engine.constructor.name}`)
console.log(`    endpoints: ${JSON.stringify(engine.endpoints.map((e) => e.label))}`)
console.log(`    stateDir: ${engine.state?.dir ?? '(disabled)'}`)
assert.equal(typeof context.get('responsesCompactionReplay')?.replayHistory, 'function')
console.log('OK: adapter-facing Responses replay service is provided')

// ── the settings-page bridge, mounted the same way the preset mounts it ──
// Five exact routes, registered against the live service, and each one reads
// the LIVE engine — not a copy taken at apply time.
assert.equal(modeRoutes.length, 5, `expected 5 mode routes, got ${modeRoutes.length}`)
assert.deepEqual(
  modeRoutes.map((route) => route.path).sort(),
  ['/blackhole-mode/chain', '/blackhole-mode/format', '/blackhole-mode/preview', '/blackhole-mode/remote', '/blackhole-mode/state'],
)
assert.equal(modeRoutes.every((route) => route.kind === 'exact'), true)

const callRoute = async (path, method, body) => {
  const response = {
    statusCode: 0,
    payload: '',
    writeHead(code) { this.statusCode = code },
    end(payload) { this.payload = payload ?? '' },
  }
  const request = {
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body))
    },
  }
  await modeRoutes.find((route) => route.path === path).handler(request, response)
  return { status: response.statusCode, body: JSON.parse(response.payload) }
}

const readState = await callRoute('/blackhole-mode/state', 'GET')
assert.equal(readState.status, 200)
assert.equal(readState.body.ok, true)
assert.equal(readState.body.state.format, 'blackhole', 'the mounted route reads the default format')
assert.equal(readState.body.state.formatDefault, 'blackhole')
assert.equal(readState.body.state.remoteEnabled, true)
// The demo route must be served by the LIVE engine's renderers, so its payload
// has to look like engine output (compiled `(seq N)` pointers on one side,
// verbatim P/F/C atoms on the other) rather than a fixture.
const demo = await callRoute('/blackhole-mode/preview', 'GET')
assert.equal(demo.status, 200)
assert.equal(demo.body.ok, true)
assert.ok(demo.body.preview.source.tokens > 0, 'the demo measures its own source')
assert.ok(demo.body.preview.source.messages > 1)
assert.match(demo.body.preview.sides.blackhole.text, /\(seq \d+\)/, 'compiled side keeps read-back pointers')
assert.match(demo.body.preview.sides.ledger.text, /^F(#\d+)? /m, 'ledger side keeps verbatim failure lines')
assert.ok(demo.body.preview.sides.index.text.length > 0, 'index preview comes from the live compiler')
assert.ok(demo.body.preview.sides.ledger.tokens < demo.body.preview.sides.blackhole.tokens)
assert.ok(demo.body.preview.sides.blackhole.tokens < demo.body.preview.source.tokens, 'the demo compresses, not expands')
assert.equal(demo.body.preview.sides.blackhole.totalLines, demo.body.preview.sides.blackhole.text.split('\n').filter((line) => line.trim().length > 0).length)
// `chain` still goes through the engine's modeController, which is the same
// object `/blackhole-mode` drives.
const switched = await callRoute('/blackhole-mode/format', 'POST', { format: 'ledger' })
assert.equal(switched.status, 200)
assert.equal(switched.body.state.format, 'ledger')
assert.equal(engine.modeController.getFormat(), 'ledger', 'the route and the controller agree')
const toIndex = await callRoute('/blackhole-mode/format', 'POST', { format: 'index' })
assert.equal(toIndex.body.state.format, 'index')
assert.equal(engine.modeController.getFormat(), 'index')
assert.equal(JSON.parse(await readFile(join(root, 'state', 'runtime-mode.json'), 'utf8')).format, 'index')
const sessionIndex = await callRoute('/blackhole-mode/format', 'POST', { format: 'index', session: 'scratch-session' })
assert.equal(sessionIndex.body.state.sessionFormats['scratch-session'], 'index')
await callRoute('/blackhole-mode/format', 'POST', { format: null, session: 'scratch-session' })
await callRoute('/blackhole-mode/format', 'POST', { format: null })
assert.equal(engine.modeController.getFormat(), 'blackhole', 'the route can clear the override')
// The runtime switch persists — into the SCRATCH state dir, never $HOME. This
// assertion is the reason `stateDir` above is pinned: an unpinned run writes a
// real runtime-mode.json into the user's home that then overrides the config
// defaults on the next host start.
const persistedOverride = JSON.parse(await readFile(join(root, 'state', 'runtime-mode.json'), 'utf8'))
assert.equal(persistedOverride.format, 'blackhole', 'the switch persisted into the scratch state dir')
assert.equal(
	existsSync(join(homedir(), '.dsh', 'plugins', 'dsh-blackhole', 'state', 'runtime-mode.json')),
	false,
	'the test must not write into the real state dir',
)
console.log('OK: blackhole-http mounted against the live webServer and the live controller')

// The optional dsh-tools service may be loaded after the compaction engine.
// The tools unit waits for a late provider; the engine must not register a
// second definition when both are mounted in the same scope.
let recallRegistered = 0
let recallUnregistered = 0
let hostRecall
const removeTools = context.provide('tools', {
  register(definition) {
    // The real registry rejects raw author DSL. This reproduces the canary
    // failure instead of accepting any object with the right tool name.
    assertObjectJsonSchema(definition.parameters)
    assertSupportedJsonSchema(definition.output.schema)
    hostRecall = definition
    if (definition.name === 'recall') recallRegistered += 1
    return () => { recallUnregistered += 1 }
  },
})
await context.loader.await()
assert.equal(recallRegistered, 1)
assert.deepEqual(hostRecall.output.schema.required, ['text'])
await assert.rejects(() => hostRecall.execute({ query: 123 }, {}), { name: 'ToolArgsError' })
assert.match((await hostRecall.execute({}, {})).text, /No session is available/)
assert.equal(recallUnregistered, 0)
console.log('OK: late dsh-tools service mounts exactly one canonical recall')

// The commands plugin registered during loader startup (inject-gated: it
// waited for the pre-start registry above), so both commands are already
// mounted. Cordis disposer semantics: a plain-object service's disposer
// fires only when the owning fiber is disposed — removing the registry
// service itself does NOT unregister the command definitions (they ride on
// the plugin's effect, released at plugin-fiber teardown at the bottom).
assert.equal(recallCommandMounted, 1)
assert.equal(modeCommandMounted, 1)
removeCommands()
assert.equal(recallCommandUnmounted, 0)
assert.equal(modeCommandUnmounted, 0)
console.log('OK: /blackhole-recall + /blackhole-mode registered via the commands plugin')

// A sibling isolation scope must not steal the root plugin's registration.
// Cordis dispatches internal/service with a scope filter; this protects a
// profile that hosts separate tools/commands registries for another agent.
let isolatedToolRegistered = 0
const isolatedTools = context.isolate('tools')
const removeIsolatedTools = isolatedTools.provide('tools', {
  register(definition) {
    if (definition.name === 'recall') isolatedToolRegistered += 1
    return () => {}
  },
})
assert.equal(isolatedToolRegistered, 0)
assert.equal(recallRegistered, 1)
await removeIsolatedTools()

let isolatedCommandRegistered = 0
const isolatedCommands = context.isolate('commands')
const removeIsolatedCommands = isolatedCommands.provide('commands', {
  register(definition) {
    if (definition.name === 'blackhole-recall' || definition.name === 'blackhole-mode') {
      isolatedCommandRegistered += 1
    }
    return () => {}
  },
})
assert.equal(isolatedCommandRegistered, 0)
assert.equal(recallCommandMounted, 1)
await removeIsolatedCommands()
console.log('OK: sibling tools/commands scopes stay isolated from the plugin')

// Disposing the owning tools unit must release its one registration. The
// commands plugin stays retired (one-shot registration).
context.provide('commands', {
  register(definition) {
    if (definition.name === 'blackhole-recall' || definition.name === 'blackhole-mode') {
      recallCommandMounted += 1
    }
    return () => {
      if (definition.name === 'blackhole-recall' || definition.name === 'blackhole-mode') {
        recallCommandUnmounted += 1
      }
    }
  },
})
assert.equal(recallRegistered, 1)
assert.equal(recallCommandMounted, 1)

await context.fiber.dispose()
assert.equal(recallUnregistered, 1)
assert.equal(recallCommandUnmounted, 1)
assert.equal(modeCommandUnmounted, 1)
assert.equal(modeRoutesRemoved.length, 5, `route disposers not released: ${JSON.stringify(modeRoutesRemoved)}`)
console.log('OK: plugin teardown releases the recall tool registration AND the mode routes')
await rm(root, { recursive: true, force: true })
console.log('OK: loader composition + engine mount verified')
