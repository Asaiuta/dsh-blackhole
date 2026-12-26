import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { getModeController, RUNTIME_MODE_FILE } from '../lib/index.js'

const root = await mkdtemp(join(tmpdir(), 'blackhole-modes-'))
try {
  await writeFile(join(root, 'runtime-mode.json'), JSON.stringify({fallbackMode:'instant',remoteEnabled:true,format:'index',sessionFormats:{s:'ledger'}}))
  const first = getModeController(root)
  const sibling = getModeController(join(root, '.'))
  assert.equal(first.getMode(), 'native', 'legacy state cannot opt an upgrade into local compaction')
  assert.equal(first, sibling, 'all instances share a controller')
  const isolated = getModeController(join(root, 'another-profile'))
  const events = []
  const unsubscribe = sibling.subscribe(mode => events.push(mode))
  for (const mode of ['blackhole', 'ledger', 'index', 'native']) {
    first.setMode(mode)
    assert.equal(sibling.getMode(), mode)
    assert.deepEqual(JSON.parse(await readFile(join(root, RUNTIME_MODE_FILE), 'utf8')), {version:1,mode})
    const restarted = spawnSync(process.execPath, ['--input-type=module', '-e',
      `import {getModeController} from ${JSON.stringify(new URL('../lib/index.js', import.meta.url).href)}; process.stdout.write(getModeController(process.argv[1]).getMode())`, root], {encoding:'utf8'})
    assert.equal(restarted.status, 0, restarted.stderr)
    assert.equal(restarted.stdout, mode, 'selection survives a fresh process')
  }
  assert.equal(isolated.getMode(), 'native')
  assert.deepEqual(events, ['native','blackhole','ledger','index','native'])
  first.setMode('native')
  assert.equal(events.length, 5, 'same-mode writes do not re-register tools')
  assert.throws(() => first.setMode('remote'), /invalid compaction mode/)
  assert.equal(first.getMode(), 'native')
  unsubscribe()
  first.setMode('blackhole')
  assert.equal(events.length, 5, 'disposed subscriptions are not retained')

  const failed = getModeController(join(root,'failed'))
  const changes = []
  failed.subscribe(mode => changes.push(mode))
  const cancelFailure = failed.subscribe(mode => { if(mode !== 'native') throw new Error('recall collision') })
  assert.throws(() => failed.setMode('ledger'), /recall collision/)
  assert.equal(failed.getMode(), 'native')
  assert.deepEqual(changes, ['native','ledger','native'], 'partial tool registrations roll back')
  cancelFailure()
  await mkdir(join(root,'failed',RUNTIME_MODE_FILE), {recursive:true})
  assert.throws(() => failed.setMode('index'), 'disk write failure is visible to the caller')
  assert.equal(failed.getMode(), 'native')
  assert.deepEqual(changes.slice(-2), ['index','native'])

  for (const [name, content] of [['corrupt','{'], ['future','{"version":999,"mode":"index"}'], ['invalid','{"version":1,"mode":"remote"}']]) {
    const dir = join(root,name)
    await mkdir(dir)
    await writeFile(join(dir,RUNTIME_MODE_FILE),content)
    assert.equal(getModeController(dir).getMode(),'native')
  }
  console.log('runtime-mode: PASS (upgrade, shared presets, isolation, restart, validation, rollback, disposal)')
} finally { await rm(root, {recursive:true,force:true}) }
