/** Deterministic hooks and actual relative client modules; child components stay opaque. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const clientRoot = new URL('../src/client/', import.meta.url)
const compiledModules = new Map()

function compileModule(url) {
  if (!compiledModules.has(url.href)) {
    const compiled = ts.transpileModule(readFileSync(url, 'utf8'), {
      fileName: fileURLToPath(url),
      reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    })
    compiledModules.set(url.href, compiled)
  }
  return compiledModules.get(url.href)
}

export const compileClient = (entry = 'index.tsx') => compileModule(new URL(entry, clientRoot))
export const response = (payload, status = 200) => new Response(JSON.stringify(payload), { status })
const sameDeps = (left, right) => left?.length === right?.length && left.every((value, index) => Object.is(value, right[index]))

export function textContent(node) {
  if (Array.isArray(node)) return node.map(textContent).join('')
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node !== 'object') return String(node)
  return textContent(node.props?.children)
}

export function harness(route = () => undefined, {
  ignoreAbort = false, entry = 'index.tsx', component = 'BlackholeSettingsPage',
  baseURI = 'https://host.example/settings/', initialProps = {},
} = {}) {
  const slots = []
  const listeners = new Map()
  const timers = new Map()
  const calls = []
  const modules = new Map()
  let cursor = 0
  let timerId = 0
  let now = 0
  let effects = []
  let scheduled = false
  let mounted = true
  let updatesAfterUnmount = 0
  let tree
  let page

  function schedule() {
    if (!mounted) { updatesAfterUnmount++; return }
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      if (mounted) render()
    })
  }

  const react = {
    useState(initial) {
      const index = cursor++
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial }
      return [slots[index].value, (next) => {
        const value = typeof next === 'function' ? next(slots[index].value) : next
        if (Object.is(slots[index].value, value)) return
        slots[index].value = value
        schedule()
      }]
    },
    useRef(initial) {
      const index = cursor++
      slots[index] ??= { current: initial }
      return slots[index]
    },
    useId() { return react.useRef(':client-settings:').current },
    useCallback(callback, dependencies) {
      const index = cursor++
      if (!slots[index] || !sameDeps(slots[index].dependencies, dependencies)) {
        slots[index] = { callback, dependencies }
      }
      return slots[index].callback
    },
    useEffect(setup, dependencies) {
      const index = cursor++
      if (!slots[index] || !sameDeps(slots[index].dependencies, dependencies)) {
        const previous = slots[index]
        slots[index] = { dependencies, cleanup: previous?.cleanup }
        effects.push(() => {
          slots[index].cleanup?.()
          slots[index].cleanup = setup()
        })
      }
    },
  }
  const runtime = { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) }
  const context = createContext({
    URL, Headers, AbortController, queueMicrotask,
    document: { baseURI },
    window: {
      addEventListener: (name, callback) => listeners.set(name, callback),
      removeEventListener: (name, callback) => { if (listeners.get(name) === callback) listeners.delete(name) },
    },
    setTimeout: (callback, delay) => {
      const id = ++timerId
      timers.set(id, { at: now + delay, callback })
      return id
    },
    clearTimeout: (id) => timers.delete(id),
    fetch: (url, init) => {
      let resolve
      let reject
      const promise = new Promise((yes, no) => { resolve = yes; reject = no })
      const call = {
        url: new URL(url, 'https://host.example'), init,
        body: init.body === undefined ? undefined : JSON.parse(init.body),
        respond: (payload, status) => resolve(response(payload, status)),
        reject: (cause) => reject(cause),
      }
      calls.push(call)
      if (!ignoreAbort) {
        const abort = () => reject(new DOMException('Aborted', 'AbortError'))
        init.signal.addEventListener('abort', abort, { once: true })
        if (init.signal.aborted) abort()
      }
      const result = route(call)
      if (result !== undefined) resolve(result)
      return promise
    },
  })

  function loadModule(url) {
    if (modules.has(url.href)) return modules.get(url.href).exports
    const compiled = compileModule(url)
    assert.equal(compiled.diagnostics?.length, 0, `${fileURLToPath(url)} must transpile cleanly`)
    const module = { exports: {} }
    modules.set(url.href, module)
    const require = (name) => {
      if (name === 'react') return react
      if (name === 'react/jsx-runtime') return runtime
      if (name === '@deepseek-ai/dsh-client-ui-primitives') return {
        SegmentedControl: 'SegmentedControl', Input: 'Input', Button: 'Button', Switch: 'Switch', Menu: 'Menu',
        Tag: 'Tag', IconChevronDownOutlineRegular: 'IconChevronDownOutlineRegular',
      }
      if (name.startsWith('.')) return loadModule(new URL(name, url))
      throw new Error(`unexpected browser import: ${name}`)
    }
    const execute = runInContext(`(function(module, exports, require) {\n${compiled.outputText}\n})`, context, {
      filename: fileURLToPath(url),
    })
    execute(module, module.exports, require)
    return module.exports
  }
  page = loadModule(new URL(entry, clientRoot))[component]
  assert.equal(typeof page, 'function', `client export ${component} must exist`)

  let props = initialProps
  function render() {
    cursor = 0
    effects = []
    tree = page(props)
    for (const effect of effects) effect()
  }
  render()

  function nodes(node) {
    if (arguments.length === 0) node = tree
    if (Array.isArray(node)) return node.flatMap((child) => nodes(child))
    if (node === null || typeof node !== 'object') return []
    return [node, ...nodes(node.props?.children)]
  }
  const get = (predicate) => {
    const node = nodes().find(predicate)
    assert.ok(node, 'requested control must exist')
    return node
  }
  const input = (suffix) => {
    const control = get((node) => node.props?.id?.endsWith(`-${suffix}`))
    if (control.type === 'Input') return control
    assert.equal(control.type, 'div', `${suffix} must identify an official Input or a Switch wrapper`)
    const switches = nodes(control).filter((node) => node.type === 'Switch')
    assert.equal(switches.length, 1, `${suffix} wrapper must contain exactly one official Switch`)
    return switches[0]
  }
  return {
    calls, nodes, get, input,
    rerender(next) { props = next; render() },
    text: () => JSON.stringify(tree, (key, value) => typeof value === 'function' ? undefined : value),
    visibleText: () => textContent(tree),
    edit: (suffix, value) => {
      const control = input(suffix)
      if (control.type === 'Switch') {
        control.props.onChange(value === true || value === 'true' || value === 'custom' || value === 'enabled')
      } else {
        control.props.onChange({ target: { value } })
      }
    },
    submit: () => get((node) => node.type === 'form').props.onSubmit({ preventDefault() {} }),
    submitMemory: () => get((node) => node.type === 'form' && node.props['aria-describedby']?.endsWith('-memory-hint')).props.onSubmit({ preventDefault() {} }),
    mode: () => {
      const controls = nodes().filter((node) => node.type === 'SegmentedControl')
      assert.equal(controls.length, 1, 'the settings page must expose exactly one mode SegmentedControl')
      return controls[0]
    },
    focus: () => listeners.get('focus')?.(),
    advance(milliseconds) {
      now += milliseconds
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now) { timers.delete(id); timer.callback() }
      }
    },
    timerCount: () => timers.size,
    loadedModules: () => [...modules.keys()],
    unmount() {
      mounted = false
      for (const slot of slots) slot.cleanup?.()
    },
    updatesAfterUnmount: () => updatesAfterUnmount,
  }
}

export async function flush() {
  // Drain promise/body-reading and React microtasks; no real-time sleeps.
  for (let index = 0; index < 30; index++) await Promise.resolve()
}
