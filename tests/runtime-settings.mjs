import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { getModeController, normalizeCompactionSettings, RUNTIME_SETTINGS_FILE } from '../lib/index.js'

const root = await mkdtemp(join(tmpdir(), 'blackhole-settings-'))
const settings = { roundInterval: 4, retainRounds: 2, summaryModel: { provider: 'summary', model: 'small', maxTokens: 4096 } }
try {
  const controller = getModeController(root)
  const sibling = getModeController(join(root, '.'))
  assert.equal(controller.getSettings(), null, 'missing settings inherit each engine config')
  controller.setSettings(settings)
  assert.equal(sibling.getSettings(), controller.getSettings(), 'host and presets share the same snapshot')
  assert.deepEqual(controller.getSettings(), settings)
  assert.ok(Object.isFrozen(controller.getSettings()))
  assert.ok(Object.isFrozen(controller.getSettings().summaryModel))
  settings.summaryModel.model = 'mutated'
  assert.equal(controller.getSettings().summaryModel.model, 'small', 'input mutation cannot retarget an in-flight summary')
  assert.throws(() => { controller.getSettings().roundInterval = 99 }, TypeError)
  const persisted = JSON.parse(await readFile(join(root, RUNTIME_SETTINGS_FILE), 'utf8'))
  assert.deepEqual(persisted, { version: 1, settings: controller.getSettings() })
  const restarted = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {getModeController} from ${JSON.stringify(new URL('../lib/index.js', import.meta.url).href)}; process.stdout.write(JSON.stringify(getModeController(process.argv[1]).getSettings()))`, root], { encoding: 'utf8' })
  assert.equal(restarted.status, 0, restarted.stderr)
  assert.deepEqual(JSON.parse(restarted.stdout), controller.getSettings(), 'settings survive a fresh process')
  controller.setMode('ledger')
  assert.deepEqual(JSON.parse(await readFile(join(root, RUNTIME_SETTINGS_FILE), 'utf8')), persisted, 'mode changes do not overwrite settings')
  controller.setSettings(null)
  assert.equal(controller.getSettings(), null)
  assert.deepEqual(JSON.parse(await readFile(join(root, RUNTIME_SETTINGS_FILE), 'utf8')), { version: 1, settings: null })

  const upgradeDir = join(root, 'old-controller')
  await mkdir(upgradeDir)
  await writeFile(join(upgradeDir, 'compaction-mode.json'), '{"version":1,"mode":"ledger"}')
  globalThis[Symbol.for('dsh-blackhole.compaction-mode.v1')] = new Map([
    [upgradeDir.toLowerCase(), { getMode: () => 'blackhole' }],
  ])
  const upgraded = getModeController(upgradeDir)
  assert.equal(upgraded.getMode(), 'ledger', 'new controller loads persisted mode instead of an old in-process instance')
  assert.equal(upgraded.getSettings(), null)

  const valid = { roundInterval: 0, retainRounds: 1, summaryModel: null }
  for (const bad of [null, [], {}, { ...valid, roundInterval: -1 }, { ...valid, roundInterval: 1.1 },
    { ...valid, retainRounds: 10001 }, { ...valid, extra: true }, { ...valid, summaryModel: {} },
    { ...valid, summaryModel: { provider: 'p', model: '', maxTokens: 1 } },
    { ...valid, summaryModel: { provider: 'p', model: 'm', maxTokens: 0 } },
    { ...valid, summaryModel: { provider: 'p', model: 'm', maxTokens: 1, apiKey: 'secret' } }]) {
    assert.throws(() => normalizeCompactionSettings(bad))
  }
  assert.deepEqual(normalizeCompactionSettings({ ...valid, summaryModel: { provider: ' p ', model: ' m ', maxTokens: 1 } }).summaryModel,
    { provider: 'p', model: 'm', maxTokens: 1 })

  const failedDir = join(root, 'failed')
  await mkdir(join(failedDir, RUNTIME_SETTINGS_FILE), { recursive: true })
  const failed = getModeController(failedDir)
  assert.throws(() => failed.setSettings(valid), 'persistence failures are visible')
  assert.equal(failed.getSettings(), null, 'failed save does not publish new state')
  for (const [name, content] of [['corrupt', '{'], ['future', '{"version":999,"settings":{}}'],
    ['invalid', '{"version":1,"settings":{"roundInterval":-1,"retainRounds":0,"summaryModel":null}}']]) {
    const dir = join(root, name)
    await mkdir(dir)
    await writeFile(join(dir, RUNTIME_SETTINGS_FILE), content)
    assert.equal(getModeController(dir).getSettings(), null, 'invalid state does not opt in to automatic compaction')
  }
  console.log('runtime-settings: PASS (inheritance, shared snapshots, restart, validation, atomic publication)')
} finally {
  await rm(root, { recursive: true, force: true })
}
