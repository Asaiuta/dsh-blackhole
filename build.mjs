/**
 * Two builds for dsh-blackhole: the host half and the browser half.
 *
 * The host half is plain ESM for Node, externalizing the @deepseek-ai/dsh-*
 * profile packages (the profile's node_modules provides them at load time).
 *
 * The browser half is the settings page. The desktop/web shell loads it through
 * `__ModuleLoader__`, so it is emitted as CJS wrapped in a `load({ id, factory })`
 * call — the same shape the shipped client bundles carry. `react`,
 * `react/jsx-runtime` and `@deepseek-ai/dsh-client-ui-primitives` stay external
 * because the shell supplies them from its frozen platform table; a bundle that
 * inlined its own React would render into a different dispatcher than the page
 * it lives in.
 *
 * The client half is **not** type-checked by `tsconfig.json` (it is excluded
 * there): the react/primitives types are not installable here — they ship with
 * the shell — so a local stub would only confirm the stub. esbuild catches the
 * mechanical errors and the assertions below catch the contract ones.
 */
import { build } from 'esbuild'
import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

mkdirSync('lib', { recursive: true })

const require = createRequire(import.meta.url)
const officialSummaryLeaves = new Set(['answered-route', 'config', 'summarizer'].map(
  name => `@deepseek-ai/dsh-compaction-basic/src/${name}.ts`,
))

await build({
  entryPoints: ['src/index.ts', 'src/native-summary.ts', 'src/om-runtime.ts', 'src/commands-plugin.ts', 'src/tools-plugin.ts', 'src/http-plugin.ts'],
  outdir: 'lib',
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: ['node22'],
  sourcemap: true,
  // Node does not strip TypeScript inside node_modules. Bundle only the official
  // exported summary leaves; keep shared host services external and singleton.
  plugins: [{
    name: 'official-summary-leaves',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/(native-summary|om-runtime)\.js$/ }, ({ path }) => ({ path, external: true }))
      builder.onResolve({ filter: /^@deepseek-ai\// }, ({ path, importer }) => {
        if (officialSummaryLeaves.has(path)) return { path: require.resolve(path) }
        if (path === '@deepseek-ai/dsh-util-values') {
          return { path: require.resolve(path, { paths: [dirname(importer)] }) }
        }
        return { path, external: true }
      })
    },
  }],
  logLevel: 'info',
})

// ---------------------------------------------------------------------------
// Browser half: CJS inside the shell's module loader.
// ---------------------------------------------------------------------------
const CLIENT_ID = 'dsh-blackhole'

const platformExternal = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'scheduler',
  '@deepseek-ai/dsh-client-*',
  '@deepseek-ai/cordis',
]

await build({
  entryPoints: ['src/client/index.tsx'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  sourcemap: true,
  // The comment header the shipped bundles carry; the loader keys modules by
  // `id`, and other bundles reach this one by that same id.
  banner: {
    js: `window.__ModuleLoader__.load({\n\tid: ${JSON.stringify(CLIENT_ID)},\n\tfactory: (require) => {\n\t\tvar module = { exports: {} };\n\t\tvar exports = module.exports;\n\t\tObject.defineProperty(exports, Symbol.toStringTag, { value: "Module" });`,
  },
  footer: { js: '\t\treturn module.exports;\n\t}\n});' },
  external: platformExternal,
  logLevel: 'info',
})

// ---------------------------------------------------------------------------
// Client-half contract gate.
//
// Three failures are silent at runtime and expensive to diagnose from a
// screenshot, so they are asserted here instead:
//
//  1. A bundle that does not register on `settings.section` never appears in
//     Settings, and one whose row keys are wrong only appears on one plane.
//  2. A route path typo makes the page render "404" forever while the host is
//     perfectly healthy.
//  3. A `node:` import (e.g. a value import from ./routes.ts) would throw at
//     module-evaluation time inside the shell, before `apply` ever runs.
// ---------------------------------------------------------------------------
const clientBundle = readFileSync('lib/client.js', 'utf8')
for (const marker of [
  '__ModuleLoader__',
  'settings.section',
  'plugins.row.config',
  'dsh-blackhole#dsh-blackhole',
  'dsh-blackhole#compaction-basic',
  'blackhole-mode',
]) {
  if (!clientBundle.includes(marker)) {
    throw new Error(`lib/client.js is missing ${JSON.stringify(marker)} — the settings page cannot mount`)
  }
}
// The route leaves are literal call-site strings; the prefix itself is a
// constant, so a typo in `loading`/`write` would silently 404 one control while
// the page still mounts. Check each leaf where it is spelled — either as a bare
// argument (`call('state')`) or as a template suffix (`${ROUTE_PREFIX}/preview`).
for (const leaf of ['state', 'mode', 'preview', 'settings', 'memory', 'models', 'memory/sessions', 'memory/view', 'memory/run']) {
  const spelled = clientBundle.includes(`"${leaf}"`)
    || clientBundle.includes(`'${leaf}'`)
    || clientBundle.includes(`/${leaf}`)
    || clientBundle.includes(`${leaf}?`)
  if (!spelled) {
    throw new Error(`lib/client.js never calls the ${JSON.stringify(leaf)} route — check call sites in src/client/index.tsx`)
  }
}
if (/require\("node:/.test(clientBundle)) {
  throw new Error('lib/client.js imports a node: builtin — the browser half must stay DOM-only')
}
// `require("react")` is expected (that is what "external" means: the shell's
// loader supplies it). *Inlined* React is the failure — it would carry its own
// dispatcher and render into a different one than the page it lives in.
if (clientBundle.includes('ReactCurrentDispatcher') || clientBundle.includes('Symbol.for("react.element")')) {
  throw new Error('lib/client.js inlines react — the shell must supply it from its platform table')
}
if (!clientBundle.includes('require("react/jsx-runtime")')) {
  throw new Error('lib/client.js does not resolve react/jsx-runtime through the shell loader')
}

// The package exports `types` entries under lib/types/*.d.ts; esbuild cannot
// emit declarations, so run tsc's declaration-only pass after bundling.
const tsc = spawn(process.execPath, [
  join('node_modules', 'typescript', 'bin', 'tsc'),
  '-p', 'tsconfig.json',
  '--emitDeclarationOnly',
], { stdio: 'inherit' })
tsc.on('exit', (code) => {
  if (code !== 0) {
    console.error(`declaration emit failed (exit ${code})`)
    process.exitCode = code ?? 1
  }
})
