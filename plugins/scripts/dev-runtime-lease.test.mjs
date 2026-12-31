import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  RUNTIME_LEASE_ENV_VAR,
  acquireDevRuntimeLease,
  acquireDevRuntimeLeaseAsync,
  devRuntimeClaimPath,
  devRuntimeLeasePath,
  inspectDevRuntimeLease,
  probeProfileMaterializeLock,
  releaseLeaseWithFlock,
  resolveActiveDevProfileDir,
  resolveDefaultPythonBin,
  verifyInheritedDevRuntimeLease,
  withDevRuntimeLeaseAsync,
} from './dev-runtime-lease.mjs'
import { devSyncQueueLockPath, runCoalescedDevSync } from './dev-sync-queue.mjs'
import { devUpgradeLockPath, inspectDevUpgradeLock, isProcessAlive } from './dev-upgrade-lock.mjs'
import { restartDevApp } from './reload-dev-app.mjs'

const scriptsDir = dirname(fileURLToPath(import.meta.url))
const leaseScript = join(scriptsDir, 'dev-runtime-lease.mjs')
const profileLockScript = join(scriptsDir, 'profile-lock-archive.py')

function makeScratch() {
  const root = mkdtempSync(join(tmpdir(), 'dev-runtime-lease-test-'))
  const devHome = join(root, '.omnimux-dev')
  return { root, devHome, cleanup: () => rmSync(root, { recursive: true, force: true }) }
}

test('dev-runtime-lease acquires, blocks second owner, supports re-entrancy, and releases safely', () => {
  const ctx = makeScratch()
  try {
    assert.equal(inspectDevRuntimeLease({ devHome: ctx.devHome }).busy, false)

    const parent = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'parent-task',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(parent.acquired, true)
    assert.equal(parent.inherited, false)
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), true)

    const status = inspectDevRuntimeLease({ devHome: ctx.devHome })
    assert.equal(status.busy, true)
    assert.equal(status.reason, 'active-lease')
    assert.equal(status.owner.operation, 'sync')

    const contender = acquireDevRuntimeLease({
      operation: 'restart',
      owner: 'other-task',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(contender.acquired, false)
    assert.equal(contender.reason, 'active-lease')

    const child = acquireDevRuntimeLease({
      operation: 'restart',
      owner: 'child-task',
      devHome: ctx.devHome,
      inheritedLeaseId: parent.lease.leaseId,
      ignoreMaterializeLock: true,
    })
    assert.equal(child.acquired, true)
    assert.equal(child.inherited, true)
    child.release()
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), true, 'child release must preserve parent lease')

    parent.release()
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), false)
    assert.equal(inspectDevRuntimeLease({ devHome: ctx.devHome }).busy, false)
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease reclaims dead-PID and TTL-expired leases atomically', () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    writeFileSync(leasePath, `${JSON.stringify({
      schemaVersion: 1,
      leaseId: 'dead-lease',
      owner: 'crashed-agent',
      operation: 'cdp-verify',
      pid: 9999999,
      acquiredAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })}\n`)

    assert.equal(inspectDevRuntimeLease({ devHome: ctx.devHome, isAlive: () => false }).stale, true)
    const reclaimedDead = acquireDevRuntimeLease({
      operation: 'restart',
      owner: 'reclaimer-1',
      devHome: ctx.devHome,
      isAlive: (pid) => pid === process.pid,
      ignoreMaterializeLock: true,
    })
    assert.equal(reclaimedDead.acquired, true)
    assert.equal(reclaimedDead.lease.owner, 'reclaimer-1')
    reclaimedDead.release()

    writeFileSync(leasePath, `${JSON.stringify({
      schemaVersion: 1,
      leaseId: 'expired-lease',
      owner: 'hung-agent',
      operation: 'sync',
      pid: process.pid,
      acquiredAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    })}\n`)

    const reclaimedExpired = acquireDevRuntimeLease({
      operation: 'unlock',
      owner: 'reclaimer-2',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(reclaimedExpired.acquired, true)
    assert.equal(reclaimedExpired.lease.owner, 'reclaimer-2')
    reclaimedExpired.release()
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease fails closed on symlink, corrupt JSON, and active operation.lock without waiting', () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    const decoy = join(ctx.root, 'decoy.json')
    writeFileSync(decoy, '{}')
    symlinkSync(decoy, leasePath)

    const symRes = acquireDevRuntimeLease({
      operation: 'restart',
      devHome: ctx.devHome,
      waitMs: 5000,
      sleep: () => { throw new Error('must not sleep on unsafe symlink lease') },
      ignoreMaterializeLock: true,
    })
    assert.equal(symRes.acquired, false)
    assert.equal(symRes.reason, 'unsafe-lease')

    rmSync(leasePath)
    writeFileSync(leasePath, '{not-json')
    const badJsonRes = acquireDevRuntimeLease({
      operation: 'restart',
      devHome: ctx.devHome,
      waitMs: 5000,
      sleep: () => { throw new Error('must not sleep on invalid lease') },
      ignoreMaterializeLock: true,
    })
    assert.equal(badJsonRes.acquired, false)
    assert.equal(badJsonRes.reason, 'invalid-lease')

    rmSync(leasePath)
    const upgradeDataDir = join(dirname(leasePath), 'data-directory')
    mkdirSync(upgradeDataDir, { recursive: true })
    writeFileSync(join(upgradeDataDir, 'operation.lock'), `${JSON.stringify({
      id: '11111111-1111-4111-8111-111111111111',
      pid: process.pid,
      operation: 'Dev profile upgrade',
      createdAt: new Date().toISOString(),
    })}\n`)
    const upgradeBlocked = acquireDevRuntimeLease({
      operation: 'sync',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(upgradeBlocked.acquired, false)
    assert.equal(upgradeBlocked.reason, 'upgrade-lock')
    assert.equal(existsSync(leasePath), false)
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease waits asynchronously and interoperates with real Python .materialize.lock flock', async () => {
  const ctx = makeScratch()
  try {
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    mkdirSync(profileDir, { recursive: true })

    // When .materialize.lock does not exist, probe MUST return free without creating the lock file.
    const freeProbe = probeProfileMaterializeLock({ devHome: ctx.devHome, profileDir })
    assert.equal(freeProbe.busy, false)
    assert.equal(existsSync(join(profileDir, '.materialize.lock')), false)

    // Hold real flock via profile-lock-archive.py for 600ms.
    const holder = spawn('python3', [
      profileLockScript,
      'lock',
      profileDir,
      '--',
      process.execPath,
      '-e',
      'setTimeout(() => process.exit(0), 600)',
    ], { stdio: 'ignore' })

    const waitUntilBusy = Date.now() + 3000
    let sawBusy = false
    while (Date.now() < waitUntilBusy) {
      const p = probeProfileMaterializeLock({ devHome: ctx.devHome, profileDir })
      if (p.busy && p.reason === 'materialize-lock-active') {
        sawBusy = true
        break
      }
      await new Promise((r) => setTimeout(r, 40))
    }
    assert.equal(sawBusy, true, 'must observe live Python .materialize.lock')

    const immediate = await acquireDevRuntimeLeaseAsync({
      operation: 'restart',
      devHome: ctx.devHome,
      waitMs: 0,
    })
    assert.equal(immediate.acquired, false)
    assert.equal(immediate.reason, 'materialize-lock-active')

    const waited = await withDevRuntimeLeaseAsync({
      operation: 'restart',
      owner: 'waiter',
      devHome: ctx.devHome,
      waitMs: 5000,
      pollMs: 50,
    }, async (handle) => handle.lease.owner)
    assert.equal(waited.ok, true)
    assert.equal(waited.value, 'waiter')

    if (holder.exitCode === null && holder.signalCode === null) {
      await new Promise((resolveExit) => holder.once('exit', resolveExit))
    }
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease --exec enforces strict mutual exclusion across 4 concurrent processes', async () => {
  const ctx = makeScratch()
  try {
    const logPath = join(ctx.root, 'events.jsonl')
    const workerCode = [
      "import { appendFileSync } from 'node:fs';",
      "const [logPath, id] = process.argv.slice(1);",
      `const leaseId = process.env.${RUNTIME_LEASE_ENV_VAR} || '';`,
      "if (!leaseId) process.exit(9);",
      "appendFileSync(logPath, JSON.stringify({ id, kind: 'start', at: Date.now(), leaseId }) + '\\n');",
      'setTimeout(() => {',
      "  appendFileSync(logPath, JSON.stringify({ id, kind: 'end', at: Date.now(), leaseId }) + '\\n');",
      '}, 80);',
    ].join('\n')

    const procs = ['w1', 'w2', 'w3', 'w4'].map((id) => new Promise((resolveDone, rejectDone) => {
      const child = spawn(process.execPath, [
        leaseScript,
        '--exec',
        '--operation', 'sync',
        '--owner', id,
        '--home', ctx.devHome,
        '--wait', '10',
        '--',
        process.execPath,
        '--input-type=module',
        '-e',
        workerCode,
        logPath,
        id,
      ], {
        env: { ...process.env, OMNIMUX_LOCK_POLL_MS: '25' },
        stdio: 'pipe',
      })
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
      child.once('error', rejectDone)
      child.once('exit', (code) => resolveDone({ id, code, stderr }))
    }))

    const results = await Promise.all(procs)
    for (const r of results) {
      assert.equal(r.code, 0, `${r.id} failed: ${r.stderr}`)
    }

    const lines = readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(lines.length, 8)
    let active = 0
    for (const ev of lines) {
      active += ev.kind === 'start' ? 1 : -1
      assert.ok(active >= 0 && active <= 1, `mutual exclusion violated (active=${active})`)
    }
    assert.equal(active, 0)
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), false)

    const statusCli = spawnSync(process.execPath, [leaseScript, '--status', '--home', ctx.devHome, '--json'], {
      encoding: 'utf8',
    })
    assert.equal(statusCli.status, 0)
    assert.equal(JSON.parse(statusCli.stdout).busy, false)
  } finally {
    ctx.cleanup()
  }
})

test('verify-dev-cdp exits 2 with BLOCKED when shared Dev runtime lease is busy', () => {
  const ctx = makeScratch()
  try {
    const script = join(scriptsDir, 'verify-dev-cdp.mjs')
    const src = readFileSync(script, 'utf8')
    const finallyIdx = src.indexOf('leaseHandle.release();')
    const exitIdx = src.indexOf('if (!ok) process.exit(1);')
    assert.ok(finallyIdx > 0 && exitIdx > finallyIdx, 'FAIL exit must happen after finally releases runtime lease')
    const lease = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'busy-sync',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(lease.acquired, true)
    try {
      const res = spawnSync(process.execPath, [script, '--out', join(ctx.root, 'out.json')], {
        env: { ...process.env, HOME: ctx.root, OMNIMUX_CDP_PORT: '59998' },
        encoding: 'utf8',
      })
      assert.equal(res.status, 2)
      assert.ok(res.stderr.includes('BLOCKED'), 'should report BLOCKED when runtime lease is busy')
      assert.ok(res.stderr.includes('busy-sync'), 'should identify active lease owner')
    } finally {
      lease.release()
    }
    // Unreachable port exits non-zero and must still release its own lease.
    const failRun = spawnSync(process.execPath, [script, '--out', join(ctx.root, 'out2.json')], {
      env: { ...process.env, HOME: ctx.root, OMNIMUX_CDP_PORT: '59998' },
      encoding: 'utf8',
    })
    assert.equal(failRun.status, 2)
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), false, 'lease must be released after failure')
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease resolves desktop-next.json active profile and fails closed on corrupt or symlink config', async () => {
  const ctx = makeScratch()
  try {
    const desktopDir = join(ctx.devHome, 'profiles', 'desktop')
    mkdirSync(desktopDir, { recursive: true })
    writeFileSync(join(ctx.devHome, 'desktop-next.json'), JSON.stringify({ active: 'desktop' }))
    const resolved = resolveActiveDevProfileDir({ devHome: ctx.devHome })
    assert.equal(resolved.ok, true)
    assert.equal(resolved.profileName, 'desktop')
    assert.equal(resolved.profileDir, desktopDir)

    const holder = spawn('python3', [
      profileLockScript,
      'lock',
      desktopDir,
      '--',
      process.execPath,
      '-e',
      'setTimeout(() => process.exit(0), 600)',
    ], { stdio: 'ignore' })
    const deadline = Date.now() + 3000
    let sawBusy = false
    while (Date.now() < deadline) {
      const probe = probeProfileMaterializeLock({ devHome: ctx.devHome })
      if (probe.busy && probe.reason === 'materialize-lock-active') {
        sawBusy = true
        break
      }
      await new Promise((r) => setTimeout(r, 40))
    }
    assert.equal(sawBusy, true, 'must probe profiles/desktop/.materialize.lock when desktop-next.json selects desktop')
    if (holder.exitCode === null && holder.signalCode === null) {
      await new Promise((resolveExit) => holder.once('exit', resolveExit))
    }

    // Two concurrent read-only probes must both succeed (LOCK_SH, not LOCK_EX).
    const probeRuns = await Promise.all([1, 2].map(() => new Promise((resolveDone) => {
      const child = spawn('python3', [profileLockScript, 'probe-locks', desktopDir], { stdio: ['ignore', 'pipe', 'pipe'] })
      let stdout = ''
      child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
      child.once('exit', (code) => resolveDone({ code, stdout }))
    })))
    for (const run of probeRuns) {
      assert.equal(run.code, 0)
      assert.equal(JSON.parse(run.stdout.trim()).busy, false)
    }

    // Symlinked profile directory passed directly to probe-locks must fail closed.
    const linkedProfile = join(ctx.root, 'linked-profile')
    symlinkSync(desktopDir, linkedProfile)
    const symlinkProbe = spawnSync('python3', [profileLockScript, 'probe-locks', linkedProfile], { encoding: 'utf8' })
    assert.notEqual(symlinkProbe.status, 0)

    // Corrupt desktop-next.json fails closed.
    writeFileSync(join(ctx.devHome, 'desktop-next.json'), '{bad-json')
    assert.equal(resolveActiveDevProfileDir({ devHome: ctx.devHome }).ok, false)
    assert.equal(probeProfileMaterializeLock({ devHome: ctx.devHome }).busy, true)

    // Symlinked desktop-next.json fails closed.
    rmSync(join(ctx.devHome, 'desktop-next.json'))
    const decoy = join(ctx.root, 'cfg.json')
    writeFileSync(decoy, JSON.stringify({ active: 'desktop' }))
    symlinkSync(decoy, join(ctx.devHome, 'desktop-next.json'))
    assert.equal(resolveActiveDevProfileDir({ devHome: ctx.devHome }).ok, false)
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease never steals a held flock claim file even when older than 10s and reclaims after SIGKILL', async () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const claimPath = devRuntimeClaimPath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    writeFileSync(leasePath, `${JSON.stringify({
      schemaVersion: 1,
      leaseId: 'dead-lease',
      owner: 'dead-owner',
      operation: 'sync',
      pid: 9999999,
      acquiredAt: new Date(Date.now() - 60_000).toISOString(),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    })}\n`)

    const holder = spawn('python3', [profileLockScript, 'flock-hold', '--wait', '5', claimPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    await new Promise((resolveLocked, rejectLocked) => {
      let buf = ''
      holder.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('LOCKED')) resolveLocked()
      })
      holder.once('exit', (code) => rejectLocked(new Error(`flock-hold exited early: ${String(code)}`)))
    })
    try {
      const past = new Date(Date.now() - 60_000)
      utimesSync(claimPath, past, past)

      const blocked = acquireDevRuntimeLease({
        operation: 'restart',
        owner: 'contender',
        devHome: ctx.devHome,
        ignoreMaterializeLock: true,
      })
      assert.equal(blocked.acquired, false)
      assert.equal(blocked.reason, 'contention')
      assert.equal(existsSync(claimPath), true, 'persistent flock claim file must never be unlinked')
    } finally {
      holder.kill('SIGKILL')
      if (holder.exitCode === null && holder.signalCode === null) {
        await new Promise((resolveExit) => holder.once('exit', resolveExit))
      }
    }

    const reclaimed = acquireDevRuntimeLease({
      operation: 'restart',
      owner: 'contender',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(reclaimed.acquired, true)
    reclaimed.release()
  } finally {
    ctx.cleanup()
  }
})

test('dev-sync-queue persistent flock-hold never steals held lock and recovers immediately after SIGKILL', async () => {
  const ctx = makeScratch()
  try {
    const lockPath = devSyncQueueLockPath(ctx.devHome)
    mkdirSync(dirname(lockPath), { recursive: true })
    const holder = spawn('python3', [profileLockScript, 'flock-hold', '--wait', '5', lockPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    await new Promise((resolveLocked, rejectLocked) => {
      let buf = ''
      holder.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('LOCKED')) resolveLocked()
      })
      holder.once('exit', (code) => rejectLocked(new Error(`flock-hold exited early: ${String(code)}`)))
    })
    try {
      const past = new Date(Date.now() - 60_000)
      utimesSync(lockPath, past, past)
      await assert.rejects(
        () => runCoalescedDevSync({
          devHome: ctx.devHome,
          repoRoot: ctx.root,
          plugins: ['omnimux'],
          queueLockTimeoutMs: 200,
          resolveTargetSha: async () => '1111111111111111111111111111111111111111',
          inspectUpgradeLock: () => ({ busy: false }),
          inspectMaterializeLock: () => ({ busy: false }),
        }),
        /获取同步队列锁超时/,
      )
      assert.equal(existsSync(lockPath), true, 'persistent flock queue lock must never be unlinked')
    } finally {
      holder.kill('SIGKILL')
      if (holder.exitCode === null && holder.signalCode === null) {
        await new Promise((resolveExit) => holder.once('exit', resolveExit))
      }
    }

    const ok = await runCoalescedDevSync({
      devHome: ctx.devHome,
      repoRoot: ctx.root,
      plugins: ['omnimux'],
      debounceMs: 0,
      noRestart: true,
      queueLockTimeoutMs: 2000,
      resolveTargetSha: async () => '1111111111111111111111111111111111111111',
      checkSyncCoverage: () => ({ covered: true }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
    })
    assert.equal(ok.ok, true)
    assert.equal(existsSync(lockPath), true, 'persistent flock queue lock stays in place after release')
  } finally {
    ctx.cleanup()
  }
})

test('sync-to-app.sh --no-wait fails fast even when OMNIMUX_LOCK_WAIT_SECONDS=300', () => {
  const ctx = makeScratch()
  try {
    const lease = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'holder',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(lease.acquired, true)
    try {
      const syncScript = join(scriptsDir, 'sync-to-app.sh')
      const started = Date.now()
      const blocked = spawnSync('bash', [syncScript, '--isolated', '--no-wait', '--dev'], {
        env: { ...process.env, HOME: ctx.root, OMNIMUX_LOCK_WAIT_SECONDS: '300' },
        encoding: 'utf8',
        timeout: 5000,
      })
      assert.equal(blocked.status, 3, blocked.stderr)
      assert.ok(Date.now() - started < 2500, 'explicit --no-wait must not inherit OMNIMUX_LOCK_WAIT_SECONDS')
      assert.match(blocked.stderr, /无法获取共享 Dev 运行时租约/)
    } finally {
      lease.release()
    }
  } finally {
    ctx.cleanup()
  }
})

test('reload-dev-app restartDevApp strips DSH_* overrides and ELECTRON_RUN_AS_NODE on open', async () => {
  const ctx = makeScratch()
  const prevHome = process.env.DSH_HOME
  const prevNext = process.env.DSH_DESKTOP_NEXT_HOME
  const prevProfile = process.env.DSH_PROFILE
  const prevNode = process.env.ELECTRON_RUN_AS_NODE
  process.env.DSH_HOME = '/wrong/dsh'
  process.env.DSH_DESKTOP_NEXT_HOME = '/wrong/next'
  process.env.DSH_PROFILE = 'prod'
  process.env.ELECTRON_RUN_AS_NODE = '1'
  try {
    let launchEnv = null
    let quitSent = false
    const fakeRun = (cmd, args, opts) => {
      if (cmd === 'pgrep') return { status: 0, stdout: '4242\n' }
      if (cmd === 'ps' && args.includes('command=')) return { status: 0, stdout: '/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux\n' }
      if (cmd === 'ps' && args.includes('pid=')) return { status: 0, stdout: quitSent ? '' : '4242\n' }
      if (cmd === 'osascript') { quitSent = true; return { status: 0, stdout: '' } }
      if (cmd === 'open') { launchEnv = opts?.env ?? null; return { status: 0, stdout: '' } }
      return { status: 1, stdout: '' }
    }
    const res = await restartDevApp({
      devHome: ctx.devHome,
      run: fakeRun,
      sleep: async () => {},
      quitTimeoutMs: 500,
      readyTimeoutMs: 100,
      pollMs: 10,
      readHealthManifest: () => ({ schemaVersion: 1, pid: 4242, status: 'ready', releaseChannel: 'development' }),
      inspectUpgradeLock: () => ({ busy: false }),
      inspectMaterializeLock: () => ({ busy: false }),
    })
    assert.equal(res.reason, 'not-ready')
    assert.ok(launchEnv, 'open should have been called with sanitized env')
    assert.equal(launchEnv.DSH_HOME, undefined)
    assert.equal(launchEnv.DSH_DESKTOP_NEXT_HOME, undefined)
    assert.equal(launchEnv.DSH_PROFILE, undefined)
    assert.equal(launchEnv.ELECTRON_RUN_AS_NODE, undefined)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    if (prevNext === undefined) delete process.env.DSH_DESKTOP_NEXT_HOME
    else process.env.DSH_DESKTOP_NEXT_HOME = prevNext
    if (prevProfile === undefined) delete process.env.DSH_PROFILE
    else process.env.DSH_PROFILE = prevProfile
    if (prevNode === undefined) delete process.env.ELECTRON_RUN_AS_NODE
    else process.env.ELECTRON_RUN_AS_NODE = prevNode
    ctx.cleanup()
  }
})

test('--verify-inherited and sync-to-app.sh enforce canonical Dev home and verified inherited lease ID', () => {
  const ctx = makeScratch()
  try {
    const lease = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'holder',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(lease.acquired, true)
    try {
      assert.equal(verifyInheritedDevRuntimeLease({ leaseId: lease.lease.leaseId, devHome: ctx.devHome }).valid, true)
      assert.equal(verifyInheritedDevRuntimeLease({ leaseId: 'forged-id', devHome: ctx.devHome }).valid, false)

      const okCli = spawnSync(process.execPath, [leaseScript, '--verify-inherited', lease.lease.leaseId, '--home', ctx.devHome], { encoding: 'utf8' })
      assert.equal(okCli.status, 0)
      const badCli = spawnSync(process.execPath, [leaseScript, '--verify-inherited', 'forged-id', '--home', ctx.devHome], { encoding: 'utf8' })
      assert.equal(badCli.status, 3)

      const expiredPath = devRuntimeLeasePath(ctx.devHome)
      const origContent = readFileSync(expiredPath, 'utf8')
      const expired = JSON.parse(origContent)
      expired.expiresAt = new Date(Date.now() - 1000).toISOString()
      writeFileSync(expiredPath, JSON.stringify(expired))
      assert.equal(verifyInheritedDevRuntimeLease({ leaseId: lease.lease.leaseId, devHome: ctx.devHome }).valid, false)
      writeFileSync(expiredPath, origContent)

      const syncScript = join(scriptsDir, 'sync-to-app.sh')
      const blocked = spawnSync('bash', [syncScript, '--isolated', '--no-wait', `--target=${ctx.devHome}/`], {
        env: { ...process.env, HOME: ctx.root, [RUNTIME_LEASE_ENV_VAR]: 'forged-id' },
        encoding: 'utf8',
      })
      assert.equal(blocked.status, 3, blocked.stderr)
      assert.match(blocked.stderr, /无法获取共享 Dev 运行时租约/)
    } finally {
      lease.release()
    }
  } finally {
    ctx.cleanup()
  }
})

test('dev-runtime-lease --exec forwards SIGTERM and holds lease until child exits', async () => {
  const ctx = makeScratch()
  try {
    const marker = join(ctx.root, 'child-events')
    const childCode = [
      "import { appendFileSync, existsSync } from 'node:fs';",
      "const [marker, leasePath] = process.argv.slice(1);",
      "appendFileSync(marker, 'ready\\n');",
      "process.on('SIGTERM', () => {",
      "  setTimeout(() => {",
      "    appendFileSync(marker, `leaseAlive=${existsSync(leasePath)}\\n`);",
      '    process.exit(0);',
      '  }, 150);',
      '});',
      'setTimeout(() => process.exit(9), 5000);',
    ].join('\n')
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const proc = spawn(process.execPath, [
      leaseScript,
      '--exec',
      '--operation', 'sync',
      '--owner', 'sig-test',
      '--home', ctx.devHome,
      '--',
      process.execPath,
      '--input-type=module',
      '-e',
      childCode,
      marker,
      leasePath,
    ], { stdio: 'pipe' })

    const deadline = Date.now() + 3000
    while (Date.now() < deadline && (!existsSync(marker) || !readFileSync(marker, 'utf8').includes('ready'))) {
      await new Promise((r) => setTimeout(r, 30))
    }
    assert.ok(readFileSync(marker, 'utf8').includes('ready'), 'child should become ready')
    proc.kill('SIGTERM')
    const exitCode = await new Promise((resolveExit) => proc.once('exit', (code) => resolveExit(code)))
    assert.equal(exitCode, 0)
    assert.ok(readFileSync(marker, 'utf8').includes('leaseAlive=true'), 'lease must remain held until child exits')
    assert.equal(existsSync(leasePath), false, 'lease must be released after child exits')
  } finally {
    ctx.cleanup()
  }
})

test('app/scripts/omnimux.mjs restart dev strips DSH_* and ELECTRON_RUN_AS_NODE before open', () => {
  const ctx = makeScratch()
  try {
    const fakeBin = join(ctx.root, 'bin')
    const envDump = join(ctx.root, 'open-env.txt')
    const marker = join(ctx.root, 'running')
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(join(fakeBin, 'open'), '#!/bin/sh\nenv > "$OMNIMUX_ENV_DUMP"\n: > "$OMNIMUX_DEV_RUNNING"\n', { mode: 0o700 })
    writeFileSync(join(fakeBin, 'pgrep'), '#!/bin/sh\nif [ -f "$OMNIMUX_DEV_RUNNING" ]; then echo 4242; exit 0; fi\nexit 1\n', { mode: 0o700 })
    writeFileSync(join(fakeBin, 'ps'), '#!/bin/sh\nif [ "$2" = "4242" ]; then echo "/Applications/OmniMux Dev.app/Contents/MacOS/OmniMux"; exit 0; fi\nexit 1\n', { mode: 0o700 })

    const appCli = join(scriptsDir, '..', '..', 'app', 'scripts', 'omnimux.mjs')
    const res = spawnSync(process.execPath, [appCli, 'restart', 'dev'], {
      env: {
        ...process.env,
        HOME: ctx.root,
        PATH: `${fakeBin}:${dirname(process.execPath)}:/usr/bin:/bin`,
        OMNIMUX_ENV_DUMP: envDump,
        OMNIMUX_DEV_RUNNING: marker,
        DSH_HOME: '/should/be/stripped',
        DSH_PROFILE: 'prod',
        DSH_PROFILE_DIR: '/should/be/stripped',
        DSH_SESSION_ID: 'sess-123',
        DSH_SHELL: '1',
        DSH_WEB_URL: 'http://127.0.0.1:9999',
        DSH_DESKTOP_NEXT_HOME: '/should/be/stripped',
        ELECTRON_RUN_AS_NODE: '1',
      },
      encoding: 'utf8',
    })
    assert.equal(res.status, 0, res.stderr)
    const dumped = readFileSync(envDump, 'utf8')
    for (const key of ['DSH_HOME', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_SESSION_ID', 'DSH_SHELL', 'DSH_WEB_URL', 'DSH_DESKTOP_NEXT_HOME', 'ELECTRON_RUN_AS_NODE']) {
      assert.equal(dumped.includes(`${key}=`), false, `${key} must be stripped before open`)
    }
  } finally {
    ctx.cleanup()
  }
})

test('dev-smoke.mjs cdp mode honors matching inherited runtime lease while blocking unrelated lease', () => {
  const ctx = makeScratch()
  try {
    const smokeScript = join(scriptsDir, 'dev-smoke.mjs')
    const lease = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'parent-holder',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
    })
    assert.equal(lease.acquired, true)
    try {
      const blocked = spawnSync(process.execPath, [smokeScript, '--cdp', '--evidence-root', ctx.root], {
        env: { ...process.env, HOME: ctx.root, OMNIMUX_CDP_PORT: '59998' },
        encoding: 'utf8',
      })
      assert.equal(blocked.status, 2)
      const blockedReport = JSON.parse(readFileSync(join(ctx.root, '.workbuddy', 'evidence', 'dev-smoke', 'dev-smoke-report.json'), 'utf8'))
      assert.equal(blockedReport.status, 'blocked')
      assert.equal(blockedReport.assertions.at(0).name, 'runtime-lease')

      const allowed = spawnSync(process.execPath, [smokeScript, '--cdp', '--evidence-root', ctx.root], {
        env: { ...process.env, HOME: ctx.root, OMNIMUX_CDP_PORT: '59998', [RUNTIME_LEASE_ENV_VAR]: lease.lease.leaseId },
        encoding: 'utf8',
      })
      assert.equal(allowed.status, 2)
      const allowedReport = JSON.parse(readFileSync(join(ctx.root, '.workbuddy', 'evidence', 'dev-smoke', 'dev-smoke-report.json'), 'utf8'))
      assert.equal(allowedReport.status, 'blocked')
      assert.equal(allowedReport.assertions.at(0).name, 'cdp-targets')
    } finally {
      lease.release()
    }
  } finally {
    ctx.cleanup()
  }
})

test('reclaim-stale-lease rejects invalid pid and naive expiresAt, release-lease is flock-serialized noop on mismatch', () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const claimPath = devRuntimeClaimPath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    const replacement = JSON.stringify({
      schemaVersion: 1,
      leaseId: 'new-lease-id',
      owner: 'new-owner',
      operation: 'sync',
      pid: process.pid,
      acquiredAt: '2026-12-31T08:00:00.000Z',
      expiresAt: '2099-12-31T00:00:00.000Z',
    })
    const statOf = (p) => spawnSync('python3', ['-c', 'import os,sys; s=os.stat(sys.argv[1]); print(s.st_dev, s.st_ino)', p], { encoding: 'utf8' }).stdout.trim().split(' ')

    for (const bad of [
      { pid: 'not-an-int', expiresAt: '2099-12-31T00:00:00.000Z' },
      { pid: 0, expiresAt: '2099-12-31T00:00:00.000Z' },
      { pid: true, expiresAt: '2099-12-31T00:00:00.000Z' },
      { pid: process.pid, expiresAt: '2026-12-31T08:15:00' },
      { pid: process.pid, expiresAt: '2026-12-31' },
    ]) {
      const content = JSON.stringify({
        schemaVersion: 1,
        leaseId: 'target-lease',
        owner: 'old-owner',
        operation: 'sync',
        pid: bad.pid,
        acquiredAt: '2026-12-31T07:50:00.000Z',
        expiresAt: bad.expiresAt,
      })
      writeFileSync(leasePath, content)
      const [dev, ino] = statOf(leasePath)
      const res = spawnSync('python3', [
        profileLockScript,
        'reclaim-stale-lease',
        claimPath,
        leasePath,
        'target-lease',
        dev,
        ino,
        String(Date.parse('2026-12-31T08:00:00Z')),
      ], { input: replacement, encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
      assert.equal(JSON.parse(res.stdout.trim()).status, 'invalid-lease', JSON.stringify(bad))
      assert.equal(readFileSync(leasePath, 'utf8'), content, 'invalid lease must not be overwritten')
    }

    // release-lease must be a noop if another active lease replaced the expected leaseId.
    writeFileSync(leasePath, replacement)
    const noopRes = spawnSync('python3', [profileLockScript, 'release-lease', claimPath, leasePath, 'old-lease-id'], { encoding: 'utf8' })
    assert.equal(noopRes.status, 0, noopRes.stderr)
    assert.equal(JSON.parse(noopRes.stdout.trim()).status, 'noop')
    assert.equal(JSON.parse(readFileSync(leasePath, 'utf8')).leaseId, 'new-lease-id')

    const okRes = spawnSync('python3', [profileLockScript, 'release-lease', claimPath, leasePath, 'new-lease-id'], { encoding: 'utf8' })
    assert.equal(okRes.status, 0, okRes.stderr)
    assert.equal(JSON.parse(okRes.stdout.trim()).status, 'released')
    assert.equal(existsSync(leasePath), false)
  } finally {
    ctx.cleanup()
  }
})

test('flock-hold separates exit 11 BUSY from exit 3 unsafe/validation errors and sync-to-app preserves env wait at Level 3', async () => {
  const ctx = makeScratch()
  try {
    const lockPath = join(ctx.root, 'test.lock')
    const symlinkPath = join(ctx.root, 'sym.lock')
    writeFileSync(lockPath, '')
    symlinkSync(lockPath, symlinkPath)

    const symRes = spawnSync('python3', [profileLockScript, 'flock-hold', '--wait', '0', symlinkPath], { encoding: 'utf8' })
    assert.equal(symRes.status, 3)

    const nlRes = spawnSync('python3', [profileLockScript, 'flock-hold', '--wait', '5\n', lockPath], { encoding: 'utf8' })
    assert.equal(nlRes.status, 3)

    const holder = spawn('python3', [profileLockScript, 'flock-hold', '--wait', '5', lockPath], { stdio: ['pipe', 'pipe', 'pipe'] })
    await new Promise((resolveLocked, rejectLocked) => {
      let buf = ''
      holder.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8')
        if (buf.includes('LOCKED')) resolveLocked()
      })
      holder.once('exit', (code) => rejectLocked(new Error(`flock-hold exited early: ${String(code)}`)))
    })
    try {
      const busyRes = spawnSync('python3', [profileLockScript, 'flock-hold', '--non-blocking', lockPath], { encoding: 'utf8' })
      assert.equal(busyRes.status, 11)
      assert.equal(busyRes.stderr.trim(), 'BUSY')
    } finally {
      holder.stdin.end()
      await new Promise((resolveExit) => (holder.exitCode !== null ? resolveExit() : holder.once('exit', resolveExit)))
    }

    // P1-4: OMNIMUX_LOCK_WAIT_SECONDS without --wait must still wait out a short Level 3 .materialize.lock.
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    mkdirSync(profileDir, { recursive: true })
    const matHolder = spawn('python3', [
      profileLockScript,
      'lock',
      profileDir,
      '--',
      process.execPath,
      '-e',
      'setTimeout(() => process.exit(0), 450)',
    ], { stdio: 'ignore' })
    const waitBusyDeadline = Date.now() + 3000
    while (Date.now() < waitBusyDeadline) {
      if (probeProfileMaterializeLock({ devHome: ctx.devHome, profileDir }).busy) break
      await new Promise((r) => setTimeout(r, 30))
    }
    const fakeBin = join(ctx.root, 'fake-git-bin')
    mkdirSync(fakeBin, { recursive: true })
    writeFileSync(join(fakeBin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    const syncScript = join(scriptsDir, 'sync-to-app.sh')
    const started = Date.now()
    const syncRun = spawnSync('bash', [syncScript, '--isolated', '--dev'], {
      env: { ...process.env, HOME: ctx.root, PATH: `${fakeBin}:${process.env.PATH || '/usr/bin:/bin'}`, OMNIMUX_LOCK_WAIT_SECONDS: '3' },
      encoding: 'utf8',
      timeout: 15_000,
    })
    const elapsed = Date.now() - started
    if (matHolder.exitCode === null && matHolder.signalCode === null) {
      await new Promise((resolveExit) => matHolder.once('exit', resolveExit))
    }
    assert.ok(elapsed >= 350, `expected Level 3 wait via OMNIMUX_LOCK_WAIT_SECONDS (elapsed=${elapsed}ms, stderr=${syncRun.stderr})`)
    assert.equal(syncRun.status, 1, `should clear Level 3 lock and stop at fake git exit 1 (got ${syncRun.status}): ${syncRun.stderr}`)
  } finally {
    ctx.cleanup()
  }
})

test('atomic lease publish leaves no temp files and never exposes partial invalid-lease under contention', async () => {
  const ctx = makeScratch()
  try {
    const controlDir = dirname(devRuntimeLeasePath(ctx.devHome))
    const workerCode = [
      `import { acquireDevRuntimeLease, inspectDevRuntimeLease } from ${JSON.stringify(join(scriptsDir, 'dev-runtime-lease.mjs'))};`,
      'const [devHome, loopsRaw] = process.argv.slice(1);',
      'const loops = Number(loopsRaw);',
      'const bad = [];',
      'for (let i = 0; i < loops; i += 1) {',
      '  const snap = inspectDevRuntimeLease({ devHome, ignoreMaterializeLock: true });',
      '  if (snap.reason === "invalid-lease" || snap.reason === "unsafe-lease") bad.push(snap);',
      '  const h = acquireDevRuntimeLease({ operation: "sync", owner: `w-${process.pid}-${i}`, devHome, ignoreMaterializeLock: true });',
      '  if (h.acquired) h.release();',
      '  else if (h.reason === "invalid-lease" || h.reason === "unsafe-lease") bad.push(h);',
      '}',
      'process.stdout.write(JSON.stringify({ bad }));',
    ].join('\n')

    const runs = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolveDone, rejectDone) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', workerCode, ctx.devHome, '12'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
      child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
      child.once('error', rejectDone)
      child.once('exit', (code) => resolveDone({ code, stdout, stderr }))
    })))

    for (const run of runs) {
      assert.equal(run.code, 0, run.stderr)
      const parsed = JSON.parse(run.stdout)
      assert.deepEqual(parsed.bad, [], `observed transient invalid/unsafe lease: ${JSON.stringify(parsed.bad)}`)
    }
    const leftoverTmp = existsSync(controlDir) ? readdirSync(controlDir).filter((name) => name.endsWith('.tmp')) : []
    assert.deepEqual(leftoverTmp, [], `temp lease files left behind: ${leftoverTmp.join(', ')}`)
    assert.equal(existsSync(devRuntimeLeasePath(ctx.devHome)), false)
  } finally {
    ctx.cleanup()
  }
})

test('releaseLeaseWithFlock reports errors accurately and handle.release stays retryable on busy', () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const claimPath = devRuntimeClaimPath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    const fakeBusy = join(ctx.root, 'fake-busy.sh')
    const fakeFail = join(ctx.root, 'fake-fail.sh')
    const fakeBadJson = join(ctx.root, 'fake-bad-json.sh')
    const fakeRetry = join(ctx.root, 'fake-retry.sh')
    const flagPath = join(ctx.root, 'retry-flag')
    const realPython = resolveDefaultPythonBin()

    writeFileSync(fakeBusy, '#!/bin/sh\necho \'{"status":"busy"}\'\n', { mode: 0o700 })
    writeFileSync(fakeFail, '#!/bin/sh\necho "boom" >&2\nexit 1\n', { mode: 0o700 })
    writeFileSync(fakeBadJson, '#!/bin/sh\necho "{not-json"\n', { mode: 0o700 })
    writeFileSync(
      fakeRetry,
      `#!/bin/sh\nif [ ! -f ${JSON.stringify(flagPath)} ]; then\n  : > ${JSON.stringify(flagPath)}\n  echo '{"status":"busy"}'\n  exit 0\nfi\nexec ${JSON.stringify(realPython)} "$@"\n`,
      { mode: 0o700 },
    )

    writeFileSync(leasePath, `${JSON.stringify({
      schemaVersion: 1,
      leaseId: 'lease-keep',
      owner: 'owner-a',
      operation: 'sync',
      pid: process.pid,
      acquiredAt: '2026-12-31T08:00:00.000Z',
      expiresAt: '2099-12-31T00:00:00.000Z',
    })}\n`)

    const busyRes = releaseLeaseWithFlock({ claimPath, leasePath, leaseId: 'lease-keep', pythonBin: fakeBusy })
    assert.equal(busyRes.ok, false)
    assert.equal(busyRes.status, 'busy')
    assert.equal(existsSync(leasePath), true)

    const failRes = releaseLeaseWithFlock({ claimPath, leasePath, leaseId: 'lease-keep', pythonBin: fakeFail })
    assert.equal(failRes.ok, false)
    assert.equal(failRes.status, 'error')
    assert.match(failRes.detail, /exit=1/)

    const badJsonRes = releaseLeaseWithFlock({ claimPath, leasePath, leaseId: 'lease-keep', pythonBin: fakeBadJson })
    assert.equal(badJsonRes.ok, false)
    assert.equal(badJsonRes.status, 'invalid-response')

    rmSync(leasePath)

    const handle = acquireDevRuntimeLease({
      operation: 'sync',
      owner: 'retry-owner',
      devHome: ctx.devHome,
      ignoreMaterializeLock: true,
      pythonBin: fakeRetry,
    })
    assert.equal(handle.acquired, true)

    let capturedStderr = ''
    const origWrite = process.stderr.write
    process.stderr.write = (chunk) => {
      capturedStderr += String(chunk)
      return true
    }
    try {
      const first = handle.release()
      assert.equal(first.ok, false)
      assert.equal(first.status, 'busy')
      assert.equal(existsSync(leasePath), true, 'lease file must remain intact on busy release')
      assert.match(capturedStderr, /释放共享 Dev 运行时租约失败 \(busy\)/)

      const second = handle.release()
      assert.equal(second.ok, true)
      assert.equal(second.status, 'released')
      assert.equal(existsSync(leasePath), false)

      const third = handle.release()
      assert.equal(third.ok, true)
      assert.equal(third.status, 'already-released')
    } finally {
      process.stderr.write = origWrite
    }
  } finally {
    ctx.cleanup()
  }
})

test('PID upper-bound, strict schemaVersion, duplicate JSON keys, bounded stdin, and ASCII wait digits are enforced', () => {
  const ctx = makeScratch()
  try {
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const claimPath = devRuntimeClaimPath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    const py = resolveDefaultPythonBin()
    const statOf = (p) => spawnSync(py, ['-c', 'import os,sys; s=os.stat(sys.argv[1]); print(s.st_dev, s.st_ino)', p], { encoding: 'utf8' }).stdout.trim().split(' ')
    const replacement = JSON.stringify({
      schemaVersion: 1,
      leaseId: 'new-lease-id',
      owner: 'new-owner',
      operation: 'sync',
      pid: process.pid,
      acquiredAt: '2026-12-31T08:00:00.000Z',
      expiresAt: '2099-12-31T00:00:00.000Z',
    })

    // JS side must reject pid > 2147483647 as invalid-lease.
    writeFileSync(leasePath, JSON.stringify({
      schemaVersion: 1,
      leaseId: 'overflow-pid',
      owner: 'old-owner',
      operation: 'sync',
      pid: 2147483648,
      acquiredAt: '2026-12-31T07:50:00.000Z',
      expiresAt: '2099-12-31T00:00:00.000Z',
    }))
    const jsInspect = inspectDevRuntimeLease({ devHome: ctx.devHome, ignoreMaterializeLock: true })
    assert.equal(jsInspect.busy, true)
    assert.equal(jsInspect.reason, 'invalid-lease')

    const badPayloads = [
      '{"schemaVersion":1,"leaseId":"target-lease","owner":"old","operation":"sync","pid":2147483648,"acquiredAt":"2026-12-31T07:50:00.000Z","expiresAt":"2099-12-31T00:00:00.000Z"}',
      '{"schemaVersion":1,"leaseId":"target-lease","owner":"old","operation":"sync","pid":1000000000000000000000000000000,"acquiredAt":"2026-12-31T07:50:00.000Z","expiresAt":"2099-12-31T00:00:00.000Z"}',
      '{"schemaVersion":1.0,"leaseId":"target-lease","owner":"old","operation":"sync","pid":1,"acquiredAt":"2026-12-31T07:50:00.000Z","expiresAt":"2099-12-31T00:00:00.000Z"}',
      '{"schemaVersion":1,"schemaVersion":1,"leaseId":"target-lease","owner":"old","operation":"sync","pid":1,"acquiredAt":"2026-12-31T07:50:00.000Z","expiresAt":"2099-12-31T00:00:00.000Z"}',
    ]
    for (const content of badPayloads) {
      writeFileSync(leasePath, content)
      const [dev, ino] = statOf(leasePath)
      const res = spawnSync(py, [
        profileLockScript,
        'reclaim-stale-lease',
        claimPath,
        leasePath,
        'target-lease',
        dev,
        ino,
        String(Date.parse('2026-12-31T08:00:00Z')),
      ], { input: replacement, encoding: 'utf8' })
      assert.equal(res.status, 0, res.stderr)
      assert.equal(JSON.parse(res.stdout.trim()).status, 'invalid-lease', content)
      assert.equal(readFileSync(leasePath, 'utf8'), content)
    }

    // Bounded stdin >8192 bytes must be rejected cleanly by reclaim-stale-lease.
    writeFileSync(leasePath, replacement)
    const [dev, ino] = statOf(leasePath)
    const oversized = `{"pad":"${'a'.repeat(8200)}"}`
    const overRes = spawnSync(py, [
      profileLockScript,
      'reclaim-stale-lease',
      claimPath,
      leasePath,
      'new-lease-id',
      dev,
      ino,
      String(Date.parse('2026-12-31T08:00:00Z')),
    ], { input: oversized, encoding: 'utf8' })
    assert.notEqual(overRes.status, 0)
    assert.match(overRes.stderr, /1\.\.8192 bytes/)

    // Non-ASCII digit (Arabic-Indic 5, U+0665) must be rejected by WAIT_SECONDS_RE with re.ASCII.
    const lockPath = join(ctx.root, 'ascii.lock')
    const waitRes = spawnSync(py, [profileLockScript, 'flock-hold', '--wait', '٥', lockPath], { encoding: 'utf8' })
    assert.equal(waitRes.status, 3)
    assert.match(waitRes.stderr, /invalid --wait seconds/)
  } finally {
    ctx.cleanup()
  }
})

test('concurrent flock-hold creation on a brand-new lock file never hits APFS O_CREAT ENOENT race', async () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    for (let round = 0; round < 5; round += 1) {
      const lockPath = join(ctx.root, `race-${round}`, 'sync-queue.lock')
      mkdirSync(dirname(lockPath), { recursive: true })
      const results = await Promise.all(Array.from({ length: 6 }, () => new Promise((resolveDone, rejectDone) => {
        const child = spawn(py, [profileLockScript, 'flock-hold', '--wait', '5', lockPath], {
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let stderr = ''
        child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
        child.stdout.on('data', (chunk) => {
          if (chunk.toString('utf8').includes('LOCKED')) child.stdin.end()
        })
        child.once('error', rejectDone)
        child.once('exit', (code) => resolveDone({ code, stderr }))
      })))
      for (const r of results) {
        assert.equal(r.code, 0, `round ${round} flock-hold failed: ${r.stderr}`)
      }
    }
  } finally {
    ctx.cleanup()
  }
})

test('upgrade-lock rejects oversized POSIX PIDs across Python and JS without crashing or reporting alive', () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    const lockPath = devUpgradeLockPath(ctx.devHome)
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(dirname(lockPath), { recursive: true })

    assert.equal(isProcessAlive(2147483648), false)
    assert.equal(isProcessAlive(1000000000000000), false)

    for (const pidLiteral of ['2147483648', '1000000000000000000000000000000']) {
      writeFileSync(
        lockPath,
        `{"id":"u1","pid":${pidLiteral},"operation":"Dev profile upgrade","createdAt":"2026-12-31T08:00:00.000Z"}`,
      )
      const jsStatus = inspectDevUpgradeLock({ devHome: ctx.devHome })
      assert.equal(jsStatus.busy, true)
      assert.equal(jsStatus.reason, 'invalid-lock', pidLiteral)

      const pyRes = spawnSync(py, [profileLockScript, 'lock', profileDir, '--', 'true'], {
        encoding: 'utf8',
        timeout: 5000,
      })
      assert.equal(pyRes.status, 3, pyRes.stderr)
      assert.doesNotMatch(pyRes.stderr, /Traceback|OverflowError/)
      assert.match(pyRes.stderr, /record values are invalid/)
    }
  } finally {
    ctx.cleanup()
  }
})

test('withProfileLocks rejects FIFO and symlink .materialize.lock files without blocking', () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    mkdirSync(profileDir, { recursive: true })
    const matLock = join(profileDir, '.materialize.lock')

    const mkfifo = spawnSync(py, ['-c', 'import os,sys; os.mkfifo(sys.argv[1])', matLock], { encoding: 'utf8' })
    assert.equal(mkfifo.status, 0, mkfifo.stderr)
    const fifoRes = spawnSync(py, [profileLockScript, 'lock', profileDir, '--', 'true'], {
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(fifoRes.status, 3, fifoRes.stderr)
    assert.match(fifoRes.stderr, /unsafe or symlink/)

    rmSync(matLock)
    const decoy = join(ctx.root, 'decoy.lock')
    writeFileSync(decoy, '')
    symlinkSync(decoy, matLock)
    const symRes = spawnSync(py, [profileLockScript, 'lock', profileDir, '--', 'true'], {
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(symRes.status, 3, symRes.stderr)
    assert.match(symRes.stderr, /unsafe or symlink|symlink|Too many levels/i)
  } finally {
    ctx.cleanup()
  }
})

test('strict_json rejects deeply nested JSON cleanly while allowing brackets inside strings', () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    const leasePath = devRuntimeLeasePath(ctx.devHome)
    const claimPath = devRuntimeClaimPath(ctx.devHome)
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    const upgradeLockPath = devUpgradeLockPath(ctx.devHome)
    mkdirSync(dirname(leasePath), { recursive: true })
    mkdirSync(profileDir, { recursive: true })
    mkdirSync(dirname(upgradeLockPath), { recursive: true })

    const deepJson = `${'['.repeat(100)}${']'.repeat(100)}`
    const statOf = (p) => spawnSync(py, ['-c', 'import os,sys; s=os.stat(sys.argv[1]); print(s.st_dev, s.st_ino)', p], { encoding: 'utf8' }).stdout.trim().split(' ')

    writeFileSync(leasePath, deepJson)
    const [dev, ino] = statOf(leasePath)
    const reclaimRes = spawnSync(py, [
      profileLockScript,
      'reclaim-stale-lease',
      claimPath,
      leasePath,
      'target-lease',
      dev,
      ino,
      String(Date.parse('2026-12-31T08:00:00Z')),
    ], { input: deepJson, encoding: 'utf8', timeout: 5000 })
    assert.equal(reclaimRes.status, 3, reclaimRes.stderr)
    assert.doesNotMatch(reclaimRes.stderr, /Traceback|RecursionError/)
    assert.match(reclaimRes.stderr, /nesting depth/)

    const validReplacement = JSON.stringify({
      schemaVersion: 1,
      leaseId: 'new-lease-id',
      owner: 'new-owner',
      operation: 'sync',
      pid: process.pid,
      acquiredAt: '2026-12-31T08:00:00.000Z',
      expiresAt: '2099-12-31T00:00:00.000Z',
    })
    const reclaimBadExisting = spawnSync(py, [
      profileLockScript,
      'reclaim-stale-lease',
      claimPath,
      leasePath,
      'target-lease',
      dev,
      ino,
      String(Date.parse('2026-12-31T08:00:00Z')),
    ], { input: validReplacement, encoding: 'utf8', timeout: 5000 })
    assert.equal(reclaimBadExisting.status, 0, reclaimBadExisting.stderr)
    assert.equal(JSON.parse(reclaimBadExisting.stdout.trim()).status, 'invalid-lease')
    assert.equal(readFileSync(leasePath, 'utf8'), deepJson)

    const releaseRes = spawnSync(py, [profileLockScript, 'release-lease', claimPath, leasePath, 'target-lease'], {
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(releaseRes.status, 0, releaseRes.stderr)
    assert.equal(JSON.parse(releaseRes.stdout.trim()).status, 'noop')
    assert.doesNotMatch(releaseRes.stderr, /Traceback|RecursionError/)

    writeFileSync(upgradeLockPath, deepJson)
    const upgradeRes = spawnSync(py, [profileLockScript, 'lock', profileDir, '--', 'true'], {
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(upgradeRes.status, 3, upgradeRes.stderr)
    assert.doesNotMatch(upgradeRes.stderr, /Traceback|RecursionError/)
    assert.match(upgradeRes.stderr, /nesting depth/)

    const okJsonPath = join(ctx.root, 'brackets-in-string.json')
    writeFileSync(okJsonPath, JSON.stringify({ msg: `${'['.repeat(100)}${']'.repeat(100)}` }))
    const okRes = spawnSync(py, [profileLockScript, 'json'], {
      input: JSON.stringify({ path: okJsonPath }),
      encoding: 'utf8',
      timeout: 5000,
    })
    assert.equal(okRes.status, 0, okRes.stderr)
    assert.equal(JSON.parse(okRes.stdout).msg.length, 200)
  } finally {
    ctx.cleanup()
  }
})

test('inherited lock probe enforces dir_fd TOCTOU checks, rejects FIFO/symlink, and uses O_NONBLOCK fallback', () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    const profileDir = join(ctx.devHome, 'profiles', 'omnimux')
    mkdirSync(profileDir, { recursive: true })
    const pyCode = [
      'import fcntl, importlib.util, json, os, pathlib, stat, subprocess, sys, types',
      'sys.dont_write_bytecode = True',
      'script, profile_dir = sys.argv[1], sys.argv[2]',
      'real_profile = os.path.realpath(profile_dir)',
      'lock_path = os.path.join(real_profile, ".materialize.lock")',
      'fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)',
      'fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)',
      'os.set_inheritable(fd, True)',
      'env = dict(os.environ, OMNIMUX_PROFILE_LOCKS=json.dumps({real_profile: fd}))',
      'def run_check():',
      '    r1 = subprocess.run([sys.executable, script, "check-locks", profile_dir], env=env, pass_fds=(fd,), text=True, capture_output=True, timeout=5)',
      '    r2 = subprocess.run([sys.executable, script, "lock", profile_dir, "--", "true"], env=env, pass_fds=(fd,), text=True, capture_output=True, timeout=5)',
      '    return r1, r2',
      'r1, r2 = run_check()',
      'assert r1.returncode == 0, r1.stderr',
      'assert r2.returncode == 0, r2.stderr',
      'os.unlink(lock_path)',
      'os.mkfifo(lock_path)',
      'r1, r2 = run_check()',
      'assert r1.returncode == 3 and "unsafe or symlink" in r1.stderr, r1.stderr',
      'assert r2.returncode == 3 and "unsafe or symlink" in r2.stderr, r2.stderr',
      'os.unlink(lock_path)',
      'decoy = os.path.join(os.path.dirname(real_profile), "decoy.lock")',
      'open(decoy, "w").close()',
      'os.symlink(decoy, lock_path)',
      'r1, r2 = run_check()',
      'assert r1.returncode == 3 and "unsafe or symlink" in r1.stderr, r1.stderr',
      'assert r2.returncode == 3 and "unsafe or symlink" in r2.stderr, r2.stderr',
      'os.unlink(lock_path)',
      'swapped_fd = os.open(lock_path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)',
      'os.close(swapped_fd)',
      'r1, r2 = run_check()',
      'assert r1.returncode == 3 and "inode mismatch" in r1.stderr, r1.stderr',
      'assert r2.returncode == 3 and "inode mismatch" in r2.stderr, r2.stderr',
      'os.close(fd)',
      'spec = importlib.util.spec_from_file_location("pla", script)',
      'mod = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(mod)',
      'real_open = os.open',
      'real_fstat = os.fstat',
      'lock_fd = real_open(lock_path, os.O_RDWR | os.O_NOFOLLOW)',
      'fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)',
      'did_swap = False',
      'def swap_open(path, flags, *args, **kwargs):',
      '    global did_swap',
      '    if path == ".materialize.lock" and kwargs.get("dir_fd") is not None and not did_swap:',
      '        if hasattr(os, "O_NONBLOCK"):',
      '            assert flags & os.O_NONBLOCK, f"missing probe O_NONBLOCK in {flags}"',
      '        did_swap = True',
      '        os.unlink(lock_path)',
      '        nfd = real_open(lock_path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)',
      '        os.close(nfd)',
      '    return real_open(path, flags, *args, **kwargs)',
      'mod.os.open = swap_open',
      'try:',
      '    try:',
      '        mod._verify_inherited_lock(pathlib.Path(real_profile), lock_fd)',
      '        raise AssertionError("expected TOCTOU ValueError")',
      '    except ValueError as err:',
      '        assert "changed during probe" in str(err), str(err)',
      'finally:',
      '    mod.os.open = real_open',
      '    os.close(lock_fd)',
      'lock_fd2 = real_open(lock_path, os.O_RDWR | os.O_NOFOLLOW)',
      'fcntl.flock(lock_fd2, fcntl.LOCK_EX | fcntl.LOCK_NB)',
      'fstat_calls = 0',
      'def fake_fstat(target_fd):',
      '    global fstat_calls',
      '    fstat_calls += 1',
      '    info = real_fstat(target_fd)',
      '    if fstat_calls == 2:',
      '        return types.SimpleNamespace(st_mode=stat.S_IFIFO | 0o600, st_dev=info.st_dev, st_ino=info.st_ino)',
      '    return info',
      'mod.os.fstat = fake_fstat',
      'try:',
      '    try:',
      '        mod._verify_inherited_lock(pathlib.Path(real_profile), lock_fd2)',
      '        raise AssertionError("expected non-regular probe ValueError")',
      '    except ValueError as err:',
      '        assert "probe file is unsafe" in str(err), str(err)',
      'finally:',
      '    mod.os.fstat = real_fstat',
      '    os.close(lock_fd2)',
      'unlocked_fd = real_open(lock_path, os.O_RDWR | os.O_NOFOLLOW)',
      'try:',
      '    try:',
      '        mod._verify_inherited_lock(pathlib.Path(real_profile), unlocked_fd)',
      '        raise AssertionError("expected unlocked forged FD ValueError")',
      '    except ValueError as err:',
      '        assert "inherited FD does not hold lock" in str(err), str(err)',
      'finally:',
      '    os.close(unlocked_fd)',
      'fallback_flags = []',
      'def rec_open(path, flags, *args, **kwargs):',
      '    if path == ".materialize.lock" and not (flags & os.O_EXCL):',
      '        fallback_flags.append(flags)',
      '    return real_open(path, flags, *args, **kwargs)',
      'pfd = real_open(real_profile, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)',
      'mod.os.open = rec_open',
      'try:',
      '    rfd = mod._open_dir_persistent_flock(pfd, ".materialize.lock", lock_path)',
      '    os.close(rfd)',
      'finally:',
      '    mod.os.open = real_open',
      '    os.close(pfd)',
      'assert len(fallback_flags) == 1, fallback_flags',
      'if hasattr(os, "O_NONBLOCK"):',
      '    assert fallback_flags[0] & os.O_NONBLOCK, f"missing O_NONBLOCK in {fallback_flags[0]}"',
      'print("OK")',
    ].join('\n')
    const res = spawnSync(py, ['-c', pyCode, profileLockScript, profileDir], {
      encoding: 'utf8',
      timeout: 15_000,
    })
    assert.equal(res.status, 0, res.stderr)
    assert.equal(res.stdout.trim(), 'OK')
  } finally {
    ctx.cleanup()
  }
})

test('strict_json depth guard handles escaped backslashes, escaped quotes, and exact 64/65 boundary', () => {
  const ctx = makeScratch()
  try {
    const py = resolveDefaultPythonBin()
    const runJson = (raw) => {
      const target = join(ctx.root, 'payload.json')
      writeFileSync(target, raw)
      return spawnSync(py, [profileLockScript, 'json'], {
        input: JSON.stringify({ path: target }),
        encoding: 'utf8',
        timeout: 5000,
      })
    }

    const escapedBackslashDeep = `{"a":"\\\\","b":${'['.repeat(64)}${']'.repeat(64)}}`
    const bsRes = runJson(escapedBackslashDeep)
    assert.equal(bsRes.status, 3, bsRes.stderr)
    assert.match(bsRes.stderr, /nesting depth/)

    const escapedBackslashOk64 = `{"a":"\\\\","b":${'['.repeat(63)}${']'.repeat(63)}}`
    const bsOkRes = runJson(escapedBackslashOk64)
    assert.equal(bsOkRes.status, 0, bsOkRes.stderr)

    const escapedQuoteBrackets = `{"a":"\\"${'['.repeat(100)}${']'.repeat(100)}"}`
    const qRes = runJson(escapedQuoteBrackets)
    assert.equal(qRes.status, 0, qRes.stderr)

    const depth64 = `${'['.repeat(64)}${']'.repeat(64)}`
    const d64Res = runJson(depth64)
    assert.equal(d64Res.status, 0, d64Res.stderr)

    const depth65 = `${'['.repeat(65)}${']'.repeat(65)}`
    const d65Res = runJson(depth65)
    assert.equal(d65Res.status, 3, d65Res.stderr)
    assert.match(d65Res.stderr, /nesting depth/)
  } finally {
    ctx.cleanup()
  }
})
