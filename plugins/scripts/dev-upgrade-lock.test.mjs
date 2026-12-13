import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertNoActiveDevUpgradeLock,
  devUpgradeControlDir,
  devUpgradeLockPath,
  inspectDevUpgradeLock,
} from './dev-upgrade-lock.mjs'
import { unlockDevApp } from './dev-app-unlock.mjs'
import { restartDevApp } from './reload-dev-app.mjs'
import { copySyncScripts, fakeGitPath } from './sync-fixtures.test.mjs'

const scriptsDir = dirname(fileURLToPath(import.meta.url))
const pluginsDir = dirname(scriptsDir)
const lockHelperScript = join(scriptsDir, 'dev-upgrade-lock.mjs')
const lockArchiveScript = join(scriptsDir, 'profile-lock-archive.py')

function writeControlLock(devHome, payload) {
  const controlDir = devUpgradeControlDir(devHome)
  const dataDir = join(controlDir, 'data-directory')
  mkdirSync(dataDir, { recursive: true })
  const lockPath = devUpgradeLockPath(devHome)
  writeFileSync(lockPath, typeof payload === 'string' ? payload : `${JSON.stringify(payload)}\n`)
  return { controlDir, dataDir, lockPath }
}

function deadPid() {
  const exited = spawnSync(process.execPath, ['-e', 'process.exit(0)'], { encoding: 'utf8' })
  assert.equal(exited.status, 0)
  return exited.pid
}

test('dev-upgrade-lock inspects live, stale, active.json-only, and unsafe/invalid locks without mutating files', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dev-upgrade-lock-unit-'))
  try {
    const devHome = join(scratch, '.omnimux-dev')
    assert.deepEqual(inspectDevUpgradeLock({ devHome }), {
      busy: false,
      lockPath: join(scratch, '.omnimux-dev-upgrade-control', 'data-directory', 'operation.lock'),
    })

    // active.json alone must stay free so post-cutover verification works
    mkdirSync(devUpgradeControlDir(devHome), { recursive: true })
    writeFileSync(join(devUpgradeControlDir(devHome), 'active.json'), '{"id":"sw","recoveryDir":"/nas/r4"}\n')
    assert.equal(inspectDevUpgradeLock({ devHome }).busy, false)

    // stale dead PID is not busy and must not be deleted
    const { lockPath } = writeControlLock(devHome, {
      id: '11111111-1111-4111-8111-111111111111',
      pid: deadPid(),
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })
    const stale = inspectDevUpgradeLock({ devHome })
    assert.equal(stale.busy, false)
    assert.equal(stale.stale, true)

    // live lock blocks both programmatic helper and CLI
    writeControlLock(devHome, {
      id: '22222222-2222-4222-8222-222222222222',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })
    const live = inspectDevUpgradeLock({ devHome })
    assert.equal(live.busy, true)
    assert.equal(live.reason, 'active-lock')
    assert.throws(() => assertNoActiveDevUpgradeLock({ devHome }), /Dev profile upgrade/)

    const cliRes = spawnSync(process.execPath, [lockHelperScript, '--home', devHome], { encoding: 'utf8' })
    assert.equal(cliRes.status, 3)
    assert.match(cliRes.stderr, /Dev profile upgrade/)

    // wrong key set or empty operation fails closed
    writeControlLock(devHome, {
      id: '33333333-3333-4333-8333-333333333333',
      pid: process.pid,
      operation: '',
      createdAt: new Date().toISOString(),
    })
    assert.equal(inspectDevUpgradeLock({ devHome }).busy, true)
    assert.equal(inspectDevUpgradeLock({ devHome }).reason, 'invalid-lock')

    // symlinked control directory fails closed
    rmSync(devUpgradeControlDir(devHome), { recursive: true, force: true })
    const realDir = join(scratch, 'decoy-dir')
    mkdirSync(realDir, { recursive: true })
    symlinkSync(realDir, devUpgradeControlDir(devHome))
    const symControl = inspectDevUpgradeLock({ devHome })
    assert.equal(symControl.busy, true)
    assert.equal(symControl.reason, 'unsafe-lock')
    assert.ok(lockPath.endsWith('operation.lock'))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('reload-dev-app and dev-app-unlock refuse to run when an active Dev upgrade lock exists', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dev-upgrade-lock-js-'))
  try {
    const devHome = join(scratch, '.omnimux-dev')
    writeControlLock(devHome, {
      id: '44444444-4444-4444-8444-444444444444',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })

    const restartCalls = []
    const restartRes = await restartDevApp({
      devHome,
      run: (cmd, args) => {
        restartCalls.push({ cmd, args })
        return { status: 0, stdout: '' }
      },
      probePort: async () => [],
      sleep: async () => {},
    })
    assert.equal(restartRes.restarted, false)
    assert.equal(restartRes.reason, 'dev-upgrade-in-progress')
    assert.match(restartRes.detail ?? '', /Dev profile upgrade/)
    assert.deepEqual(restartCalls, [])

    const unlockSpawns = []
    const unlockRes = await unlockDevApp(59999, {
      devHome,
      spawn: (cmd, args) => {
        unlockSpawns.push({ cmd, args })
        return { status: 0 }
      },
      probe: async () => ({ running: false, mainPid: null, totalPids: 0, cdpAvailable: false, pageUrl: null }),
    })
    assert.equal(unlockRes.ok, false)
    assert.equal(unlockRes.error, 'dev-upgrade-in-progress')
    assert.deepEqual(unlockSpawns, [])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('profile-lock-archive.py rejects live, invalid, and symlinked Dev upgrade locks while allowing dead pid, active.json-only, and prod profiles', () => {
  const exitedPid = deadPid()
  const scratch = mkdtempSync(join(tmpdir(), 'dev-upgrade-lock-py-'))
  try {
    const devHome = join(scratch, '.omnimux-dev')
    const devProfile = join(devHome, 'profiles', 'omnimux')
    const prodProfile = join(scratch, '.omnimux', 'profiles', 'omnimux')
    mkdirSync(devProfile, { recursive: true })
    mkdirSync(prodProfile, { recursive: true })

    mkdirSync(devUpgradeControlDir(devHome), { recursive: true })
    writeFileSync(join(devUpgradeControlDir(devHome), 'active.json'), '{"id":"sw","recoveryDir":"/nas/r4"}\n')
    const activeOnlyCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', devProfile], { encoding: 'utf8' })
    assert.equal(activeOnlyCheck.status, 10, activeOnlyCheck.stderr)

    const { lockPath } = writeControlLock(devHome, {
      id: '55555555-5555-4555-8555-555555555555',
      pid: exitedPid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })
    const staleCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', devProfile], { encoding: 'utf8' })
    assert.equal(staleCheck.status, 10, staleCheck.stderr)

    writeControlLock(devHome, {
      id: '66666666-6666-4666-8666-666666666666',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })
    const liveCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', devProfile], { encoding: 'utf8' })
    assert.notEqual(liveCheck.status, 0)
    assert.notEqual(liveCheck.status, 10)
    assert.match(liveCheck.stderr, /Dev profile upgrade/)

    const liveLock = spawnSync(
      'python3',
      [lockArchiveScript, 'lock', devProfile, '--', process.execPath, '-e', 'process.exit(0)'],
      { encoding: 'utf8' },
    )
    assert.notEqual(liveLock.status, 0)
    assert.match(liveLock.stderr, /Dev profile upgrade/)

    const prodCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', prodProfile], { encoding: 'utf8' })
    assert.equal(prodCheck.status, 10, prodCheck.stderr)

    writeControlLock(devHome, '{corrupt')
    const corruptCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', devProfile], { encoding: 'utf8' })
    assert.notEqual(corruptCheck.status, 0)
    assert.notEqual(corruptCheck.status, 10)

    rmSync(lockPath, { force: true })
    const decoy = join(scratch, 'decoy.lock')
    writeFileSync(decoy, '{"id":"d","pid":9999999,"operation":"op","createdAt":"now"}\n')
    symlinkSync(decoy, lockPath)
    const linkCheck = spawnSync('python3', [lockArchiveScript, 'check-locks', devProfile], { encoding: 'utf8' })
    assert.notEqual(linkCheck.status, 0)
    assert.notEqual(linkCheck.status, 10)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('sync-to-app.sh and sync-stable.sh abort before build or mutation when Dev upgrade lock is active', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dev-upgrade-lock-sync-'))
  try {
    const repoFixture = join(scratch, 'repo')
    const homeFixture = join(scratch, 'home')
    const devHome = join(homeFixture, '.omnimux-dev')
    const devProfile = join(devHome, 'profiles', 'omnimux')
    mkdirSync(devProfile, { recursive: true })
    copySyncScripts(repoFixture)
    cpSync(join(scriptsDir, 'sidebar-support-identity.json'), join(repoFixture, 'scripts', 'sidebar-support-identity.json'))
    const gitBinDir = fakeGitPath(scratch, repoFixture, '')
    writeControlLock(devHome, {
      id: '77777777-7777-4777-8777-777777777777',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })

    const env = {
      ...process.env,
      HOME: homeFixture,
      OMNIMUX_PLUGINS_DIR: join(repoFixture, 'plugins'),
      PATH: `${gitBinDir}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
    }

    const syncToAppRes = spawnSync('bash', [join(repoFixture, 'scripts', 'sync-to-app.sh'), '--skip-build', 'omnimux'], {
      cwd: repoFixture,
      env,
      encoding: 'utf8',
    })
    assert.equal(syncToAppRes.status, 4, `${syncToAppRes.stdout}\n${syncToAppRes.stderr}`)
    assert.match(syncToAppRes.stderr, /Dev profile upgrade/)

    const syncStableRes = spawnSync('bash', [join(repoFixture, 'scripts', 'sync-stable.sh'), 'omnimux'], {
      cwd: repoFixture,
      env: { ...env, OMNIMUX_SYNC_VIA: 'internal' },
      encoding: 'utf8',
    })
    assert.equal(syncStableRes.status, 4, `${syncStableRes.stdout}\n${syncStableRes.stderr}`)
    assert.match(syncStableRes.stderr, /Dev profile upgrade/)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
