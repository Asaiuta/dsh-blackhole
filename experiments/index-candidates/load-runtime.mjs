import { build } from 'esbuild'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export async function loadRuntime() {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
  const result = await build({ absWorkingDir: repo, entryPoints: ['experiments/index-candidates/runtime.ts'],
    bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22', logLevel: 'silent' })
  const code = result.outputFiles[0].text
  return { code, runtime: await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`) }
}
