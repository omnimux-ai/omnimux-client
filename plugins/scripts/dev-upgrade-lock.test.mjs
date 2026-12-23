import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { spawnChild } from './lib/lock-wait-fixture.mjs'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  assertNoActiveDevUpgradeLock,
  devUpgradeControlDir,
  devUpgradeLockPath,
  inspectDevUpgradeLock,
  waitForDevUpgradeLock,
  waitForDevUpgradeLockAsync,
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

test('waitForDevUpgradeLock and waitForDevUpgradeLockAsync wait for active lock release, timeout, and fail immediately on unsafe/invalid locks', async () => {
  let calls = 0
  let clock = 0
  const syncWaited = waitForDevUpgradeLock({
    waitMs: 5000,
    pollMs: 500,
    now: () => clock,
    sleep: (ms) => { clock += ms },
    inspect: () => {
      calls += 1
      return calls < 3
        ? { busy: true, reason: 'active-lock', detail: 'busy' }
        : { busy: false }
    },
  })
  assert.equal(syncWaited.busy, false)
  assert.equal(calls, 3)

  let unsafeCalls = 0
  const unsafeSync = waitForDevUpgradeLock({
    waitMs: 5000,
    pollMs: 100,
    inspect: () => {
      unsafeCalls += 1
      return { busy: true, reason: 'unsafe-lock', detail: 'symlink' }
    },
  })
  assert.equal(unsafeSync.busy, true)
  assert.equal(unsafeSync.reason, 'unsafe-lock')
  assert.equal(unsafeCalls, 1)

  let asyncCalls = 0
  let asyncClock = 0
  const asyncTimedOut = await waitForDevUpgradeLockAsync({
    waitMs: 250,
    pollMs: 100,
    now: () => asyncClock,
    sleep: async (ms) => { asyncClock += ms },
    inspect: () => {
      asyncCalls += 1
      return { busy: true, reason: 'active-lock', detail: 'still busy' }
    },
  })
  assert.equal(asyncTimedOut.busy, true)
  assert.equal(asyncTimedOut.reason, 'active-lock')
  assert.ok(asyncCalls >= 3)
})

test('profile-lock-archive.py --wait queues behind active operation.lock and contended .materialize.lock, and fails immediately on corrupt lock', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'dev-lock-wait-py-'))
  try {
    const devHome = join(scratch, '.omnimux-dev')
    const devProfile = join(devHome, 'profiles', 'omnimux')
    mkdirSync(devProfile, { recursive: true })

    const runAsync = (cmd, args, opts = {}) => new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      const child = spawnChild(cmd, args, { ...opts, stdio: ['ignore', 'pipe', 'pipe'] })
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (status) => resolve({ status, stdout, stderr }))
    })

    // Short-lived child holding operation.lock for ~250ms.
    const holder = spawnChild(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 250)'], { stdio: 'ignore' })
    writeControlLock(devHome, {
      id: '88888888-8888-4888-8888-888888888888',
      pid: holder.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })
    const waitEnv = { ...process.env, OMNIMUX_LOCK_POLL_MS: '50' }
    const waited = await runAsync('python3', [lockArchiveScript, 'check-locks', '--wait', '3', devProfile], {
      env: waitEnv,
    })
    assert.equal(waited.status, 10, waited.stderr)
    await new Promise((resolve) => (holder.exitCode !== null ? resolve() : holder.once('exit', resolve)))

    // Corrupt lock must fail immediately even with --wait.
    writeControlLock(devHome, '{corrupt')
    const corruptStart = Date.now()
    const corrupt = spawnSync('python3', [lockArchiveScript, 'check-locks', '--wait', '5', devProfile], {
      env: waitEnv,
      encoding: 'utf8',
    })
    assert.notEqual(corrupt.status, 0)
    assert.notEqual(corrupt.status, 10)
    assert.ok(Date.now() - corruptStart < 1500, 'corrupt lock must fail immediately without waiting')

    // Remove corrupt lock and test contended .materialize.lock queueing.
    rmSync(devUpgradeControlDir(devHome), { recursive: true, force: true })
    const flockHolder = spawnChild(
      'python3',
      [lockArchiveScript, 'lock', devProfile, '--', process.execPath, '-e', 'setTimeout(() => process.exit(0), 250)'],
      { env: waitEnv, stdio: 'ignore' },
    )
    await new Promise((resolve) => setTimeout(resolve, 80))
    const failFast = spawnSync(
      'python3',
      [lockArchiveScript, 'lock', devProfile, '--', process.execPath, '-e', 'process.exit(0)'],
      { env: waitEnv, encoding: 'utf8' },
    )
    assert.notEqual(failFast.status, 0)
    const queued = spawnSync(
      'python3',
      [lockArchiveScript, 'lock', '--wait', '3', devProfile, '--', process.execPath, '-e', 'process.exit(0)'],
      { env: waitEnv, encoding: 'utf8' },
    )
    assert.equal(queued.status, 0, queued.stderr)
    await new Promise((resolve) => flockHolder.once('exit', resolve))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('profile-lock-archive.py check-sync-source and record-sync-source enforce SHA ancestry, plugin scope, file digests, and unmerged guard', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'sync-provenance-'))
  try {
    const repo = join(scratch, 'repo')
    const profile = join(scratch, 'home', '.omnimux-dev', 'profiles', 'omnimux')
    const snapPkgDir = join(profile, '.materialize-snapshots', 'plugins', 'omnimux')
    const snapKitDir = join(profile, '.materialize-snapshots', 'plugins', 'dsh-ui-kit', 'lib')
    const installedDir = join(profile, 'node_modules', 'omnimux')
    const installedLibDir = join(installedDir, 'lib')
    mkdirSync(repo, { recursive: true })
    mkdirSync(snapPkgDir, { recursive: true })
    mkdirSync(snapKitDir, { recursive: true })
    mkdirSync(installedLibDir, { recursive: true })

    const git = (...args) => {
      const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
      return res.stdout.trim()
    }
    git('init', '-b', 'main')
    git('config', 'user.name', 'Provenance Test')
    git('config', 'user.email', 'test@example.invalid')
    writeFileSync(join(repo, 'file.txt'), 'v1\n')
    git('add', 'file.txt')
    git('commit', '-m', 'c1')
    const sha1 = git('rev-parse', 'HEAD')
    writeFileSync(join(repo, 'file.txt'), 'v2\n')
    git('add', 'file.txt')
    git('commit', '-m', 'c2')
    const sha2 = git('rev-parse', 'HEAD')

    const pkgContent = '{"name":"omnimux","version":"0.1.0","main":"index.js"}\n'
    writeFileSync(join(snapPkgDir, 'package.json'), pkgContent)
    writeFileSync(join(installedDir, 'package.json'), pkgContent)
    writeFileSync(join(installedDir, 'index.js'), 'export default 1\n')
    writeFileSync(join(installedLibDir, 'client.js'), 'console.log(1)\n')
    writeFileSync(join(snapKitDir, 'index.js'), 'export const kit = 1\n')

    const runPy = (action, payload) => {
      const res = spawnSync('python3', [lockArchiveScript, action], {
        input: JSON.stringify(payload),
        encoding: 'utf8',
      })
      assert.equal(res.status, 0, res.stderr)
      return JSON.parse(res.stdout)
    }

    // allowUnmerged never records or skips.
    assert.equal(runPy('record-sync-source', {
      sourceSha: sha2, allowUnmerged: true, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).recorded, 0)
    assert.equal(existsSync(join(profile, '.materialize-snapshots', '.materialize-source.json')), false)

    // Record sha2 for omnimux (fullScope=false).
    assert.equal(runPy('record-sync-source', {
      sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).recorded, 1)

    // Exact SHA and ancestor SHA both hit covered=true.
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, true)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha1, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, true)

    // Unrecorded plugin or fullScope without kit/presets record stays false.
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux-assets'], fullScope: false }],
    }).covered, false)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: true }],
    }).covered, false)

    // File drift invalidates skip.
    writeFileSync(join(installedLibDir, 'client.js'), 'console.log(999)\n')
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, false)
    writeFileSync(join(installedLibDir, 'client.js'), 'console.log(1)\n')
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, true)

    // Full scope records dsh-ui-kit and presets SHA.
    assert.equal(runPy('record-sync-source', {
      sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: true }],
    }).recorded, 1)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha1, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: true }],
    }).covered, true)
    writeFileSync(join(snapKitDir, 'index.js'), 'export const kit = 2\n')
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: true }],
    }).covered, false)
    writeFileSync(join(snapKitDir, 'index.js'), 'export const kit = 1\n')

    // Symlinked intermediate snapshot dir must be rejected.
    const extSnap = join(scratch, 'ext-snap-omnimux')
    mkdirSync(extSnap, { recursive: true })
    writeFileSync(join(extSnap, 'package.json'), pkgContent)
    rmSync(snapPkgDir, { recursive: true, force: true })
    symlinkSync(extSnap, snapPkgDir)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, false)
    rmSync(snapPkgDir, { recursive: true, force: true })
    mkdirSync(snapPkgDir, { recursive: true })
    writeFileSync(join(snapPkgDir, 'package.json'), pkgContent)

    // Symlinked node_modules root must be rejected even if contents match.
    const origModules = join(profile, 'node_modules')
    const extModules = join(scratch, 'ext-node-modules')
    cpSync(origModules, extModules, { recursive: true })
    rmSync(origModules, { recursive: true, force: true })
    symlinkSync(extModules, origModules)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, false)
    rmSync(origModules, { recursive: true, force: true })
    cpSync(extModules, origModules, { recursive: true })

    // Unexpected newly added lib/client.js after recording invalidates skip.
    rmSync(join(installedLibDir, 'client.js'))
    assert.equal(runPy('record-sync-source', {
      sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).recorded, 1)
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, true)
    writeFileSync(join(installedLibDir, 'client.js'), 'console.log("injected")\n')
    assert.equal(runPy('check-sync-source', {
      repoRoot: repo, sourceSha: sha2, allowUnmerged: false, profiles: [{ profile, plugins: ['omnimux'], fullScope: false }],
    }).covered, false)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('concurrent sync-to-app.sh --isolated --wait serializes on lock and skips redundant rebuild via source SHA', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'sync-isolated-singleflight-'))
  try {
    const primary = join(scratch, 'primary')
    const remote = join(scratch, 'remote.git')
    const home = join(scratch, 'home')
    const profile = join(home, '.omnimux-dev', 'profiles', 'omnimux')
    const snapDir = join(profile, '.materialize-snapshots', 'plugins', 'omnimux-fixture')
    const modDir = join(profile, 'node_modules', 'omnimux-fixture')
    const buildLog = join(scratch, 'builds.log')
    mkdirSync(primary, { recursive: true })
    mkdirSync(join(primary, 'scripts'), { recursive: true })
    mkdirSync(join(primary, 'plugins', 'omnimux-fixture', 'scripts'), { recursive: true })
    mkdirSync(join(primary, 'plugins', 'omnimux', 'src'), { recursive: true })
    mkdirSync(snapDir, { recursive: true })
    mkdirSync(modDir, { recursive: true })

    for (const name of ['sync-to-app.sh', 'sync-main.sh', 'resolve-omnimux-profile.sh', 'plugin-lifecycle.mjs', 'profile-lock-archive.py']) {
      cpSync(join(scriptsDir, name), join(primary, 'scripts', name))
    }
    cpSync(join(pluginsDir, 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'), join(primary, 'plugins', 'omnimux', 'src', 'plugin-lifecycle.json'))
    writeFileSync(join(primary, 'plugins', 'omnimux', 'package.json'), '{"name":"omnimux","version":"1.0.0","main":"index.js","scripts":{"build":"node -e \\"\\""}}\n')
    writeFileSync(join(primary, 'plugins', 'omnimux', 'index.js'), 'module.exports = 1\n')
    writeFileSync(join(primary, 'plugins', 'omnimux-fixture', 'package.json'), '{"name":"omnimux-fixture","version":"1.0.0","main":"index.js"}\n')
    writeFileSync(join(primary, 'plugins', 'omnimux-fixture', 'index.js'), 'module.exports = 1\n')
    writeFileSync(join(primary, 'plugins', 'omnimux-fixture', 'scripts', 'build-client.mjs'), `
import { appendFileSync } from 'node:fs'
appendFileSync(${JSON.stringify(buildLog)}, 'build\\n')
setTimeout(() => process.exit(0), 350)
`)
    writeFileSync(join(primary, 'scripts', 'sync-stable.sh'), `#!/bin/bash
set -euo pipefail
cp "$PWD/plugins/omnimux-fixture/package.json" ${JSON.stringify(join(snapDir, 'package.json'))}
cp "$PWD/plugins/omnimux-fixture/package.json" ${JSON.stringify(join(modDir, 'package.json'))}
cp "$PWD/plugins/omnimux-fixture/index.js" ${JSON.stringify(join(modDir, 'index.js'))}
`, { mode: 0o755 })
    writeFileSync(join(primary, 'scripts', 'sync-agent-presets.sh'), '#!/bin/bash\nexit 0\n', { mode: 0o755 })

    const git = (...args) => {
      const res = spawnSync('git', args, { cwd: primary, encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
    }
    git('init', '-b', 'main')
    git('config', 'user.name', 'SingleFlight Fixture')
    git('config', 'user.email', 'sf@example.invalid')
    git('add', '.')
    git('commit', '-m', 'init')
    git('init', '--bare', remote)
    git('remote', 'add', 'origin', remote)
    git('push', 'origin', 'main')

    const env = { ...process.env, HOME: home, OMNIMUX_LOCK_POLL_MS: '50' }
    const spawnSyncCmd = (extraArgs = []) => new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      const child = spawnChild('bash', [join(primary, 'scripts', 'sync-to-app.sh'), '--isolated', '--wait', '10', ...extraArgs, 'omnimux-fixture'], {
        cwd: primary,
        env,
      })
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (code) => resolve({ code, stdout, stderr }))
    })

    const [first, second] = await Promise.all([spawnSyncCmd(), spawnSyncCmd()])
    assert.equal(first.code, 0, `${first.stdout}\n${first.stderr}`)
    assert.equal(second.code, 0, `${second.stdout}\n${second.stderr}`)
    const combinedOut = `${first.stdout}\n${second.stdout}`
    assert.match(combinedOut, /跳过重复物化/)
    assert.equal(readFileSync(buildLog, 'utf8').trim().split('\n').length, 1)

    // --force must bypass provenance skip and run build again.
    const forced = await spawnSyncCmd(['--force'])
    assert.equal(forced.code, 0, `${forced.stdout}\n${forced.stderr}`)
    assert.equal(readFileSync(buildLog, 'utf8').trim().split('\n').length, 2)

    // OMNIMUX_SYNC_TARGETS=prod combined with --target=dev must not silently skip prod.
    const prodProfile = join(home, '.omnimux', 'profiles', 'omnimux')
    mkdirSync(prodProfile, { recursive: true })
    const bothTargets = await new Promise((resolve) => {
      let stdout = ''
      let stderr = ''
      const child = spawnChild('bash', [join(primary, 'scripts', 'sync-to-app.sh'), '--isolated', '--wait', '10', '--target=dev', 'omnimux-fixture'], {
        cwd: primary,
        env: { ...env, OMNIMUX_SYNC_TARGETS: 'prod' },
      })
      child.stdout.on('data', (chunk) => { stdout += chunk })
      child.stderr.on('data', (chunk) => { stderr += chunk })
      child.on('exit', (code) => resolve({ code, stdout, stderr }))
    })
    assert.equal(bothTargets.code, 0, `${bothTargets.stdout}\n${bothTargets.stderr}`)
    assert.doesNotMatch(bothTargets.stdout, /跳过重复物化/)
    assert.equal(readFileSync(buildLog, 'utf8').trim().split('\n').length, 3)

    // Invalid wait-seconds formats must fail loudly.
    for (const badWait of ['', '   ', '0x10', '1e308']) {
      const badJs = spawnSync(process.execPath, [lockHelperScript, `--wait=${badWait}`], { env, encoding: 'utf8' })
      assert.equal(badJs.status, 2, `expected exit 2 for dev-upgrade-lock --wait=${JSON.stringify(badWait)}`)
      const badSh = spawnSync('bash', [join(primary, 'scripts', 'sync-to-app.sh'), `--wait=${badWait}`, 'omnimux-fixture'], { cwd: primary, env, encoding: 'utf8' })
      assert.equal(badSh.status, 1, `expected exit 1 for sync-to-app --wait=${JSON.stringify(badWait)}`)
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})
