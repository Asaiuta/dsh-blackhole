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
import SessionStore from '@deepseek-ai/dsh-session-store'
import SessionProjection from '@deepseek-ai/dsh-session-projection'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import PersistedSessionData from '@deepseek-ai/dsh-session-data-persisted'
import Engine from '../lib/index.js'
import * as BlackholeCommands from '../lib/commands-plugin.js'
import * as BlackholeHttp from '../lib/http-plugin.js'
import * as BlackholeTools from '../lib/tools-plugin.js'
import { assertObjectJsonSchema, assertSupportedJsonSchema } from '@deepseek-ai/dsh-tools'

const root = await mkdtemp(join(tmpdir(), 'dsh-blackhole-'))
const configPath = join(root, 'cordis.yml')
// Keep persisted settings in the scratch tree so this test cannot change the
// user's selection in ~/.dsh/plugins/dsh-blackhole/state/compaction-mode.json.
const stateDir = join(root, 'state').split('\\').join('/')
await writeFile(configPath, `[
  { id: llm, name: '@deepseek-ai/dsh-llm' },
  { id: session, name: '@deepseek-ai/dsh-session-store' },
  { id: session-data, name: '@deepseek-ai/dsh-session-data-persisted' },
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
  ['@deepseek-ai/dsh-session-store', SessionStore],
  ['@deepseek-ai/dsh-session-data-persisted', PersistedSessionData],
  // The token meter declares `static inject = ['sessionProjections']`, so the
  // projection registry must be part of the composition or the meter (and with
  // it our engine's `inject`, which now restates the same four services) never
  // resolves and `ctx.compaction` stays undefined.
  ['@deepseek-ai/dsh-session-projection', SessionProjection],
  ['@deepseek-ai/dsh-token-meter', TokenMeter],
  ['dsh-blackhole', Engine],
  ['dsh-blackhole/commands', BlackholeCommands],
  ['dsh-blackhole/http', BlackholeHttp],
  ['dsh-blackhole/tools', BlackholeTools],
])
// Supply a commands registry to verify that the legacy commands entry point
// stays inert even when the host provides everything needed for registration.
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
// provide the router before the loader starts. A plain object suffices: `apply` only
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

// Host 0.2.2's compaction-basic reads `ctx.sessionProjections` in its
// constructor. Subclasses replace `static inject` wholesale, so the engine must
// restate that service; without it the host row fails to construct, `compaction`
// never resolves, `blackhole-http` stays pending and every /blackhole-mode/*
// call answers 404 while the settings page still renders.
assert.ok(Engine.inject.includes('sessionProjections'),
  'engine inject must restate sessionProjections (host 0.2.2 compaction-basic)')
const engine = context.get('compaction')
assert.ok(engine instanceof Engine)
assert.equal(engine.modeController.getMode(),'native')
assert.equal(context.get('responsesCompactionReplay'),undefined)
assert.equal(recallCommandMounted,0)
assert.equal(modeCommandMounted,0,'even an old /commands row must be inert')
assert.equal(modeRoutes.length,9,'OM adds three dashboard routes alongside the existing six settings routes')
const callRoute=async(leaf,method='GET',body)=>{
  const response={writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}}
  await modeRoutes.find(route=>route.path===`/blackhole-mode/${leaf}`).handler({method,async *[Symbol.asyncIterator](){if(body!==undefined)yield Buffer.from(JSON.stringify(body))}},response)
  assert.equal(response.status,200,JSON.stringify(response.body))
  return response.body
}
assert.equal((await callRoute('state')).state.mode,'native')
const settings={roundInterval:4,retainRounds:1,summaryModel:null}
assert.deepEqual((await callRoute('settings','POST',settings)).state.settings,settings)
assert.deepEqual(engine.getSettings(),settings,'HTTP settings reach the actual engine')
assert.equal((await callRoute('models')).providers.length,0)
const preview=(await callRoute('preview')).preview
assert.ok(preview.source.tokens>0)
assert.equal(Object.keys(preview.sides).length,3)
let recallRegistered=0,recallUnregistered=0,tool
// A local selection made before the tool service arrives is observed on mount.
await callRoute('mode','POST',{mode:'blackhole'})
context.provide('tools',{register(definition){
  assertObjectJsonSchema(definition.parameters)
  assertSupportedJsonSchema(definition.output.schema)
  assert.equal(definition.name,'recall')
  tool=definition;recallRegistered++
  return()=>recallUnregistered++
}})
await context.loader.await()
assert.equal(recallRegistered,1)
await assert.rejects(()=>tool.execute({query:123},{}),{name:'ToolArgsError'})
assert.match((await tool.execute({},{})).text,/No session is available/)
for(const mode of ['ledger','index']) await callRoute('mode','POST',{mode})
assert.equal(recallRegistered,1)
assert.equal(recallUnregistered,0)
await callRoute('mode','POST',{mode:'native'})
assert.equal(recallUnregistered,1)
await callRoute('mode','POST',{mode:'ledger'})
assert.equal(recallRegistered,2)
assert.deepEqual(JSON.parse(await readFile(join(root,'state','compaction-mode.json'),'utf8')),{version:1,mode:'ledger'})
assert.equal(modeCommandMounted,0)
assert.equal(recallCommandMounted,0)
await context.fiber.dispose()
assert.equal(recallUnregistered,2)
assert.equal(modeRoutesRemoved.length,9,'teardown removes all settings and dashboard routes')
engine.modeController.setMode('native')
engine.modeController.setMode('index')
assert.equal(recallRegistered,2,'disposed plugin does not reactivate tools')
await rm(root,{recursive:true,force:true})
console.log('smoke-load: PASS (real Loader, inert commands, shared settings, late recall, local/native switches, teardown)')
