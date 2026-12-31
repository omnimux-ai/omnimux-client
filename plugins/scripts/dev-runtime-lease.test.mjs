import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  RUNTIME_LEASE_ENV_VAR,
  acquireDevRuntimeLease,
  acquireDevRuntimeLeaseAsync,
  devRuntimeLeasePath,
  inspectDevRuntimeLease,
  probeProfileMaterializeLock,
  withDevRuntimeLeaseAsync,
} from './dev-runtime-lease.mjs'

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
  } finally {
    ctx.cleanup()
  }
})
