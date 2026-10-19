/**
 * Host-side route tests for the settings-page bridge.
 *
 * The routes are driven through a real `node:http` server rather than mock
 * request/response objects: the things that actually break in production are
 * the method gate, the body reader and the JSON envelope, and all three only
 * exist for real when a socket is involved.
 *
 * Run: node tests/routes.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createModeRoutes, readModeState, registerModeRoutes, ROUTE_PREFIX } from '../lib/index.js'

// ── stub controller: the real seam, no engine ───────────────────────────
function stubController() {
  return {
    fallbackMode: 'instant',
    fallbackModeDefault: 'instant',
    remoteEnabled: true,
    format: 'blackhole',
    formatDefault: 'blackhole',
    sessionFormats: new Map(),
    getFallbackMode() { return this.fallbackMode },
    getFallbackModeDefault() { return this.fallbackModeDefault },
    setFallbackMode(mode) {
      if (!['instant', 'instant-then-llm', 'llm'].includes(mode)) throw new Error(`invalid fallback mode: ${mode}`)
      this.fallbackMode = mode
    },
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
      this.fallbackMode = this.fallbackModeDefault
      this.remoteEnabled = true
      this.format = this.formatDefault
      this.sessionFormats.clear()
    },
    describeEndpoints() { return 'openai/gpt-5 → fake' },
  }
}

// ── 1. pure state read ──────────────────────────────────────────────────
const controller = stubController()
assert.deepEqual(readModeState(controller), {
  format: 'blackhole',
  formatDefault: 'blackhole',
  fallbackMode: 'instant',
  fallbackModeDefault: 'instant',
  remoteEnabled: true,
  remoteEnabledDefault: true,
  sessionFormats: {},
  endpoints: 'openai/gpt-5 → fake',
})
console.log('OK: readModeState (plain data, no formatting)')

// ── 2. the handlers over a real socket ──────────────────────────────────
// The demo payload is injected rather than computed here: this suite tests the
// route surface, not the compilers (`tests/preview-dump.mjs` covers the render).
const previewPayload = {
  source: { tokens: 1879, messages: 14 },
  sides: {
    blackhole: { tokens: 552, text: '[Session Goal]\n修 502', totalLines: 20 },
    ledger: { tokens: 162, text: '## 关键事实\nF ELIFECYCLE', totalLines: 11 },
    index: { tokens: 140, text: '[Result Index]\n#12', totalLines: 2 },
  },
}
const routes = createModeRoutes(controller, () => previewPayload)
const server = createServer((request, response) => {
  const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
  const route = routes.find((candidate) => candidate.path === path)
  if (route === undefined) {
    response.writeHead(404)
    response.end()
    return
  }
  route.handler(request, response).catch((error) => {
    response.writeHead(500)
    response.end(String(error))
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`

const call = async (path, init) => {
  const response = await fetch(`${origin}${path}`, init)
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    body = text
  }
  return { status: response.status, body }
}
const post = (path, payload) => call(path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
})

try {
  const state = await call(`${ROUTE_PREFIX}/state`)
  assert.equal(state.status, 200)
  assert.equal(state.body.ok, true)
  assert.equal(state.body.state.format, 'blackhole')
  assert.equal(state.body.state.endpoints, 'openai/gpt-5 → fake')
  assert.deepEqual(state.body.state.sessionFormats, {})

  // the demo: GET only, passes the renderer's own payload through untouched
  const preview = await call(`${ROUTE_PREFIX}/preview`)
  assert.equal(preview.status, 200)
  assert.equal(preview.body.ok, true)
  assert.deepEqual(preview.body.preview, previewPayload)
  const previewPost = await post(`${ROUTE_PREFIX}/preview`, {})
  assert.equal(previewPost.status, 405, 'the demo is read-only')

  // method gates — every mutating route is POST-only
  for (const path of ['format', 'chain', 'remote']) {
    const wrong = await call(`${ROUTE_PREFIX}/${path}`)
    assert.equal(wrong.status, 405, `${path} rejects GET`)
    assert.equal(wrong.body.ok, false)
  }

  // format: switch, validate, per-session, clear
  const toLedger = await post(`${ROUTE_PREFIX}/format`, { format: 'ledger' })
  assert.equal(toLedger.status, 200)
  assert.equal(controller.format, 'ledger')
  assert.equal(toLedger.body.state.format, 'ledger')
  assert.equal(toLedger.body.state.formatDefault, 'blackhole', 'the response reports the config default separately')

  const toIndex = await post(`${ROUTE_PREFIX}/format`, { format: 'index' })
  assert.equal(toIndex.status, 200)
  assert.equal(toIndex.body.state.format, 'index')
  assert.equal(toIndex.body.state.formatDefault, 'blackhole')
  await post(`${ROUTE_PREFIX}/format`, { format: 'ledger' })

  const bogus = await post(`${ROUTE_PREFIX}/format`, { format: 'gold' })
  assert.equal(bogus.status, 400)
  assert.match(bogus.body.error, /format must be one of/)
  assert.equal(controller.format, 'ledger', 'a rejected value changes nothing')

  const perSession = await post(`${ROUTE_PREFIX}/format`, { format: 'blackhole', session: 'sess-alpha' })
  assert.equal(perSession.status, 200)
  assert.equal(controller.getFormat('sess-alpha'), 'blackhole')
  assert.deepEqual(perSession.body.state.sessionFormats, { 'sess-alpha': 'blackhole' })
  assert.equal(perSession.body.state.format, 'ledger', 'a session write leaves the global value alone')

  const clearedSession = await post(`${ROUTE_PREFIX}/format`, { format: null, session: 'sess-alpha' })
  assert.equal(clearedSession.status, 200)
  assert.deepEqual(clearedSession.body.state.sessionFormats, {})
  assert.equal(controller.getFormat('sess-alpha'), 'ledger', 'clearing falls back to the global format')

  const badSession = await post(`${ROUTE_PREFIX}/format`, { format: 'ledger', session: 42 })
  assert.equal(badSession.status, 400)

  const backToDefault = await post(`${ROUTE_PREFIX}/format`, { format: null })
  assert.equal(backToDefault.status, 200)
  assert.equal(controller.format, 'blackhole')

  // chain
  const toLlm = await post(`${ROUTE_PREFIX}/chain`, { fallbackMode: 'llm' })
  assert.equal(toLlm.status, 200)
  assert.equal(controller.fallbackMode, 'llm')
  const badChain = await post(`${ROUTE_PREFIX}/chain`, { fallbackMode: 'warp' })
  assert.equal(badChain.status, 400)
  assert.match(badChain.body.error, /fallbackMode must be one of/)
  const chainReset = await post(`${ROUTE_PREFIX}/chain`, {})
  assert.equal(chainReset.status, 200)
  assert.equal(controller.fallbackMode, 'instant')

  // remote gate
  const remoteOff = await post(`${ROUTE_PREFIX}/remote`, { enabled: false })
  assert.equal(remoteOff.status, 200)
  assert.equal(controller.remoteEnabled, false)
  assert.equal(remoteOff.body.state.remoteEnabledDefault, true)
  const badRemote = await post(`${ROUTE_PREFIX}/remote`, { enabled: 'no' })
  assert.equal(badRemote.status, 400)
  assert.equal(controller.remoteEnabled, false, 'a rejected value changes nothing')
  await post(`${ROUTE_PREFIX}/remote`, { enabled: true })

  // body handling
  const notJson = await post(`${ROUTE_PREFIX}/format`, 'not json at all')
  assert.equal(notJson.status, 400)
  const arrayBody = await post(`${ROUTE_PREFIX}/format`, '[]')
  assert.equal(arrayBody.status, 400)
  assert.match(arrayBody.body.error, /JSON object/)
  const huge = await post(`${ROUTE_PREFIX}/format`, { format: 'ledger', pad: 'x'.repeat(5000) })
  assert.equal(huge.status, 400)
  assert.match(huge.body.error, /exceeds/)
  assert.equal(controller.format, 'blackhole', 'an oversized body is not applied')

  // an empty body is a JSON-object-less request: format must not be invented
  const emptyBody = await post(`${ROUTE_PREFIX}/format`, '')
  assert.equal(emptyBody.status, 200)
  assert.equal(controller.format, 'blackhole', 'an empty body means "back to default"')
  console.log('OK: mode routes (state / preview / format ±session / chain / remote / body gates)')
} finally {
  server.close()
}

// A renderer that throws must turn into a 500 envelope, not a dead socket: the
// page keeps its settings half and degrades only the demo pane.
{
  const [previewRoute] = createModeRoutes(stubController(), () => { throw new Error('boom') })
    .filter((route) => route.path.endsWith('/preview'))
  const fake = {
    status: 0,
    writeHead(status) { this.status = status; return this },
    end(payload) { this.payload = payload },
  }
  await previewRoute.handler({ method: 'GET' }, fake)
  assert.equal(fake.status, 500)
  assert.equal(JSON.parse(fake.payload).ok, false)
  assert.match(JSON.parse(fake.payload).error, /boom/)
  console.log('OK: /preview turns a renderer crash into a 500 envelope')
}

// ── 3. registration + disposal ──────────────────────────────────────────
const registered = []
const disposed = []
const disposeAll = registerModeRoutes({
  register(route) {
    registered.push(route)
    return () => { disposed.push(route.path) }
  },
}, stubController(), () => previewPayload)
assert.deepEqual(
  registered.map((route) => route.path),
  ['state', 'preview', 'format', 'chain', 'remote'].map((leaf) => `${ROUTE_PREFIX}/${leaf}`),
)
assert.equal(registered.every((route) => route.kind === 'exact'), true)
disposeAll()
assert.equal(disposed.length, 5)
// A host that already tore the router down must not make disposal throw.
const thrower = registerModeRoutes({
  register(route) {
    return () => { throw new Error(`router gone: ${route.path}`) }
  },
}, stubController(), () => previewPayload)
thrower()
console.log('OK: registerModeRoutes (five exact routes, single disposer, teardown-safe)')
