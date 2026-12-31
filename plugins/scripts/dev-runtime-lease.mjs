#!/usr/bin/env node
/**
 * Shared Dev runtime lease (`<homeDir>-upgrade-control/runtime-lease.json`).
 *
 * Enforces a strict deadlock-free lock hierarchy across Dev operations:
 *   1. Level 1: `operation.lock` (`dev-upgrade-lock.mjs`, owned by `upgrade-dev`)
 *   2. Level 2: `runtime-lease.json` (this module: `sync | restart | cdp-verify | unlock`)
 *   3. Level 3: `.materialize.lock` (`profile-lock-archive.py`, owned by `sync-to-app.sh`)
 *
 * Re-entrancy is supported through `inheritedLeaseId` / `OMNIMUX_DEV_RUNTIME_LEASE_ID`
 * so a parent holding Level 2 can invoke child helpers without deadlocking or
 * deleting the parent lease on exit.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  defaultDevHomeDir,
  devUpgradeControlDir,
  inspectDevUpgradeLock,
  isProcessAlive,
} from './dev-upgrade-lock.mjs'

export const RUNTIME_LEASE_OPERATIONS = Object.freeze(['sync', 'restart', 'cdp-verify', 'unlock'])
export const RUNTIME_LEASE_ENV_VAR = 'OMNIMUX_DEV_RUNTIME_LEASE_ID'
export const DEFAULT_LEASE_TTL_MS = 15 * 60 * 1000
const MAX_LEASE_BYTES = 8 * 1024
const CLAIM_STALE_MS = 10_000
const WAIT_LOG_INTERVAL_MS = 30_000
const DEFAULT_WAIT_SECONDS = 900
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const PROFILE_LOCK_SCRIPT = join(SCRIPTS_DIR, 'profile-lock-archive.py')
const OPERATION_SET = new Set(RUNTIME_LEASE_OPERATIONS)

const UNSAFE_OR_INVALID_REASONS = new Set([
  'unsafe-lease',
  'invalid-lease',
  'unsafe-lock',
  'invalid-lock',
])

export function devRuntimeLeasePath(devHome = defaultDevHomeDir()) {
  return join(devUpgradeControlDir(devHome), 'runtime-lease.json')
}

export function devRuntimeClaimPath(devHome = defaultDevHomeDir()) {
  return join(devUpgradeControlDir(devHome), 'runtime-lease.claim')
}

function lstatOptional(path) {
  try {
    return { exists: true, stat: lstatSync(path) }
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, stat: null }
    return { exists: true, stat: null, error }
  }
}

function readLeaseJson(leasePath) {
  let fd
  try {
    fd = openSync(leasePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error?.code === 'ENOENT') return { missing: true }
    return { valid: false, reason: 'unsafe-lease', detail: `无法安全打开运行时租约文件 ${leasePath}: ${error?.message || String(error)}` }
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_LEASE_BYTES) {
      return { valid: false, reason: 'unsafe-lease', detail: `运行时租约文件不安全或体积超限: ${leasePath}` }
    }
    const buf = Buffer.alloc(MAX_LEASE_BYTES + 1)
    let offset = 0
    while (offset < buf.length) {
      const read = readSync(fd, buf, offset, buf.length - offset, null)
      if (read === 0) break
      offset += read
    }
    if (offset > MAX_LEASE_BYTES) {
      return { valid: false, reason: 'unsafe-lease', detail: `运行时租约文件超出最大体积限制: ${leasePath}` }
    }
    let parsed
    try {
      parsed = JSON.parse(buf.subarray(0, offset).toString('utf8'))
    } catch {
      return { valid: false, reason: 'invalid-lease', detail: `运行时租约 JSON 解析失败: ${leasePath}` }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, reason: 'invalid-lease', detail: `运行时租约结构无效: ${leasePath}` }
    }
    const expectedKeys = 'acquiredAt,expiresAt,leaseId,operation,owner,pid,schemaVersion'
    if (
      Object.keys(parsed).sort().join(',') !== expectedKeys
      || parsed.schemaVersion !== 1
      || typeof parsed.leaseId !== 'string' || parsed.leaseId.length === 0
      || typeof parsed.owner !== 'string' || parsed.owner.length === 0
      || typeof parsed.operation !== 'string' || !OPERATION_SET.has(parsed.operation)
      || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0
      || typeof parsed.acquiredAt !== 'string' || !Number.isFinite(Date.parse(parsed.acquiredAt))
      || typeof parsed.expiresAt !== 'string' || !Number.isFinite(Date.parse(parsed.expiresAt))
    ) {
      return { valid: false, reason: 'invalid-lease', detail: `运行时租约字段不符合契约: ${leasePath}` }
    }
    return {
      valid: true,
      ino: info.ino,
      dev: info.dev,
      lease: {
        schemaVersion: 1,
        leaseId: parsed.leaseId,
        owner: parsed.owner,
        operation: parsed.operation,
        pid: parsed.pid,
        acquiredAt: parsed.acquiredAt,
        expiresAt: parsed.expiresAt,
      },
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Non-mutating probe for `.materialize.lock` on a Dev profile via `profile-lock-archive.py`.
 * Never creates `.materialize.lock` or any directory.
 */
export function probeProfileMaterializeLock({
  devHome,
  env = process.env,
  profileDir,
  pythonBin = 'python3',
} = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const targetProfile = profileDir ?? join(targetHome, 'profiles', 'omnimux')
  const probe = lstatOptional(targetProfile)
  if (!probe.exists) return { busy: false }
  if (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isDirectory()) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath: join(targetProfile, '.materialize.lock'),
      detail: `Dev profile 目录状态不安全: ${targetProfile}`,
    }
  }
  const lockProbe = lstatOptional(join(targetProfile, '.materialize.lock'))
  if (!lockProbe.exists) return { busy: false }
  if (lockProbe.error || !lockProbe.stat || lockProbe.stat.isSymbolicLink() || !lockProbe.stat.isFile()) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath: join(targetProfile, '.materialize.lock'),
      detail: `Dev 同步锁文件状态不安全: ${join(targetProfile, '.materialize.lock')}`,
    }
  }
  const res = spawnSync(pythonBin, [PROFILE_LOCK_SCRIPT, 'probe-locks', targetProfile], {
    encoding: 'utf8',
    timeout: 5000,
  })
  if (res.error) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath: join(targetProfile, '.materialize.lock'),
      detail: `无法探测 Dev 同步锁状态: ${res.error.message}`,
    }
  }
  if (res.status !== 0) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath: join(targetProfile, '.materialize.lock'),
      detail: `Dev 同步锁探测失败: ${(res.stderr || res.stdout || '').trim().slice(0, 240)}`,
    }
  }
  try {
    const parsed = JSON.parse(String(res.stdout || '').trim() || '{}')
    if (parsed.busy) {
      return {
        busy: true,
        reason: parsed.reason === 'upgrade-lock' ? 'upgrade-lock' : 'materialize-lock-active',
        lockPath: parsed.lockPath || join(targetProfile, '.materialize.lock'),
        detail: parsed.detail || '共享 Dev 正在执行同步事务',
      }
    }
    return { busy: false }
  } catch {
    return {
      busy: true,
      reason: 'invalid-lock',
      lockPath: join(targetProfile, '.materialize.lock'),
      detail: 'Dev 同步锁探测返回无效 JSON',
    }
  }
}

/**
 * Inspect whether the shared Dev runtime is busy across upgrade lock,
 * runtime lease, and (optionally) `.materialize.lock`. Never mutates files.
 */
export function inspectDevRuntimeLease({
  devHome,
  env = process.env,
  isAlive = isProcessAlive,
  now = Date.now,
  inspectUpgradeLock,
  inspectMaterializeLock,
  ignoreMaterializeLock = false,
  profileDir,
} = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const controlDir = devUpgradeControlDir(targetHome)
  const leasePath = devRuntimeLeasePath(targetHome)

  const checkUpgrade = inspectUpgradeLock ?? (() => inspectDevUpgradeLock({ devHome: targetHome, env, isAlive }))
  const upgrade = checkUpgrade()
  if (upgrade?.busy) {
    return {
      busy: true,
      reason: upgrade.reason === 'unsafe-lock' || upgrade.reason === 'invalid-lock'
        ? upgrade.reason
        : 'upgrade-lock',
      lockPath: upgrade.lockPath,
      owner: upgrade.owner,
      detail: upgrade.detail,
    }
  }

  const controlProbe = lstatOptional(controlDir)
  let staleLeaseInfo = null
  if (controlProbe.exists) {
    if (controlProbe.error || !controlProbe.stat || controlProbe.stat.isSymbolicLink() || !controlProbe.stat.isDirectory()) {
      return {
        busy: true,
        reason: 'unsafe-lease',
        leasePath,
        detail: `Dev 控制目录状态不安全: ${controlDir}`,
      }
    }
    const leaseProbe = lstatOptional(leasePath)
    if (leaseProbe.exists) {
      if (leaseProbe.error || !leaseProbe.stat || leaseProbe.stat.isSymbolicLink() || !leaseProbe.stat.isFile() || leaseProbe.stat.size > MAX_LEASE_BYTES) {
        return {
          busy: true,
          reason: 'unsafe-lease',
          leasePath,
          detail: `运行时租约文件状态不安全或体积异常: ${leasePath}`,
        }
      }
      const parsed = readLeaseJson(leasePath)
      if (!parsed.missing) {
        if (!parsed.valid) {
          return {
            busy: true,
            reason: parsed.reason,
            leasePath,
            detail: parsed.detail,
          }
        }
        const alive = isAlive(parsed.lease.pid)
        const expiresMs = Date.parse(parsed.lease.expiresAt)
        const expired = !Number.isFinite(expiresMs) || expiresMs <= now()
        if (alive && !expired) {
          return {
            busy: true,
            reason: 'active-lease',
            leasePath,
            owner: parsed.lease,
            detail: `共享 Dev 正在执行 "${parsed.lease.operation}"（owner=${parsed.lease.owner}，PID ${parsed.lease.pid}，租约至 ${parsed.lease.expiresAt}）`,
          }
        }
        staleLeaseInfo = {
          stale: true,
          staleReason: alive ? 'expired' : 'dead-pid',
          owner: parsed.lease,
        }
      }
    }
  }

  if (!ignoreMaterializeLock) {
    const checkMat = inspectMaterializeLock ?? (() => probeProfileMaterializeLock({ devHome: targetHome, env, profileDir }))
    const mat = checkMat()
    if (mat?.busy) {
      return {
        busy: true,
        reason: mat.reason || 'materialize-lock-active',
        lockPath: mat.lockPath,
        detail: mat.detail || '共享 Dev 正在执行同步事务',
      }
    }
  }

  if (staleLeaseInfo) {
    return {
      busy: false,
      stale: true,
      staleReason: staleLeaseInfo.staleReason,
      leasePath,
      owner: staleLeaseInfo.owner,
    }
  }
  return { busy: false, leasePath }
}

function defaultSyncSleep(ms) {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function defaultAsyncSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, Math.max(0, ms)))
}

function tryAcquireClaimFile(claimPath, nowMs) {
  const writeClaim = () => {
    const fd = openSync(
      claimPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    )
    try {
      const payload = JSON.stringify({ pid: process.pid, at: nowMs })
      writeSync(fd, `${payload}\n`)
    } finally {
      closeSync(fd)
    }
    return true
  }
  try {
    return writeClaim()
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    const probe = lstatOptional(claimPath)
    if (!probe.exists) {
      try { return writeClaim() } catch { return false }
    }
    if (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isFile()) {
      return false
    }
    let staleClaim = nowMs - probe.stat.mtimeMs > CLAIM_STALE_MS
    if (!staleClaim) {
      try {
        const fd = openSync(claimPath, constants.O_RDONLY | constants.O_NOFOLLOW)
        try {
          const buf = Buffer.alloc(1024)
          const read = readSync(fd, buf, 0, buf.length, null)
          const parsed = JSON.parse(buf.subarray(0, read).toString('utf8'))
          if (Number.isSafeInteger(parsed?.pid) && !isProcessAlive(parsed.pid)) {
            staleClaim = true
          }
        } finally {
          closeSync(fd)
        }
      } catch {
        staleClaim = nowMs - probe.stat.mtimeMs > 1000
      }
    }
    if (!staleClaim) return false
    try { unlinkSync(claimPath) } catch { return false }
    try { return writeClaim() } catch { return false }
  }
}

function releaseClaimFile(claimPath) {
  try { unlinkSync(claimPath) } catch {}
}

function writeLeaseExclusive(leasePath, leaseRecord) {
  const fd = openSync(
    leasePath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  try {
    writeSync(fd, `${JSON.stringify(leaseRecord)}\n`)
  } finally {
    closeSync(fd)
  }
}

function ensureSafeControlDir(controlDir) {
  const probe = lstatOptional(controlDir)
  if (!probe.exists) {
    mkdirSync(controlDir, { recursive: true, mode: 0o700 })
    return { ok: true }
  }
  if (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isDirectory()) {
    return { ok: false, reason: 'unsafe-lease', detail: `Dev 控制目录状态不安全: ${controlDir}` }
  }
  return { ok: true }
}

function attemptAcquireOnce({
  operation,
  owner,
  ttlMs,
  targetHome,
  env,
  inheritedLeaseId,
  isAlive,
  now,
  inspectUpgradeLock,
  inspectMaterializeLock,
  ignoreMaterializeLock,
  profileDir,
}) {
  const controlDir = devUpgradeControlDir(targetHome)
  const leasePath = devRuntimeLeasePath(targetHome)
  const claimPath = devRuntimeClaimPath(targetHome)
  const nowMs = now()

  // Level 1 check: operation.lock always wins.
  const checkUpgrade = inspectUpgradeLock ?? (() => inspectDevUpgradeLock({ devHome: targetHome, env, isAlive }))
  const upgrade = checkUpgrade()
  if (upgrade?.busy) {
    return {
      acquired: false,
      busy: true,
      reason: upgrade.reason === 'unsafe-lock' || upgrade.reason === 'invalid-lock'
        ? upgrade.reason
        : 'upgrade-lock',
      lockPath: upgrade.lockPath,
      owner: upgrade.owner,
      detail: upgrade.detail,
    }
  }

  // Re-entrancy: if caller carries parent's active lease ID, reuse without modifying or releasing it.
  const effectiveInherited = inheritedLeaseId || env?.[RUNTIME_LEASE_ENV_VAR] || ''
  if (effectiveInherited) {
    const existing = readLeaseJson(leasePath)
    if (
      existing.valid
      && existing.lease.leaseId === effectiveInherited
      && isAlive(existing.lease.pid)
      && Date.parse(existing.lease.expiresAt) > nowMs
    ) {
      return {
        acquired: true,
        inherited: true,
        leasePath,
        lease: existing.lease,
        release() {},
      }
    }
  }

  // Level 3 pre-check: avoid grabbing a runtime lease while an unmanaged sync holds `.materialize.lock`.
  if (!ignoreMaterializeLock) {
    const checkMat = inspectMaterializeLock ?? (() => probeProfileMaterializeLock({ devHome: targetHome, env, profileDir }))
    const mat = checkMat()
    if (mat?.busy) {
      return {
        acquired: false,
        busy: true,
        reason: mat.reason || 'materialize-lock-active',
        lockPath: mat.lockPath,
        detail: mat.detail || '共享 Dev 正在执行同步事务',
      }
    }
  }

  const dirCheck = ensureSafeControlDir(controlDir)
  if (!dirCheck.ok) {
    return { acquired: false, busy: true, reason: dirCheck.reason, leasePath, detail: dirCheck.detail }
  }

  const leaseRecord = {
    schemaVersion: 1,
    leaseId: randomUUID(),
    owner: String(owner || `${operation}:${process.pid}`).slice(0, 120),
    operation,
    pid: process.pid,
    acquiredAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  }

  const makeHandle = () => {
    let released = false
    return {
      acquired: true,
      inherited: false,
      leasePath,
      lease: leaseRecord,
      release() {
        if (released) return
        released = true
        const current = readLeaseJson(leasePath)
        if (!current.valid || current.lease.leaseId !== leaseRecord.leaseId) return
        try { unlinkSync(leasePath) } catch {}
      },
    }
  }

  try {
    writeLeaseExclusive(leasePath, leaseRecord)
  } catch (error) {
    if (error?.code !== 'EEXIST') {
      return {
        acquired: false,
        busy: true,
        reason: 'unsafe-lease',
        leasePath,
        detail: `无法创建运行时租约 ${leasePath}: ${error?.message || String(error)}`,
      }
    }
    const existing = readLeaseJson(leasePath)
    if (existing.missing) {
      return { acquired: false, busy: true, reason: 'contention', leasePath, detail: '租约刚被释放，等待重试' }
    }
    if (!existing.valid) {
      return { acquired: false, busy: true, reason: existing.reason, leasePath, detail: existing.detail }
    }
    const alive = isAlive(existing.lease.pid)
    const expired = Date.parse(existing.lease.expiresAt) <= nowMs
    if (alive && !expired) {
      return {
        acquired: false,
        busy: true,
        reason: 'active-lease',
        leasePath,
        owner: existing.lease,
        detail: `共享 Dev 正在执行 "${existing.lease.operation}"（owner=${existing.lease.owner}，PID ${existing.lease.pid}，租约至 ${existing.lease.expiresAt}）`,
      }
    }
    // Safe stale reclamation guarded by claim lock + identity re-check.
    if (!tryAcquireClaimFile(claimPath, nowMs)) {
      return { acquired: false, busy: true, reason: 'contention', leasePath, detail: '正在回收陈旧运行时租约' }
    }
    try {
      const recheck = readLeaseJson(leasePath)
      if (!recheck.missing) {
        if (!recheck.valid) {
          return { acquired: false, busy: true, reason: recheck.reason, leasePath, detail: recheck.detail }
        }
        const stillSameStale = recheck.lease.leaseId === existing.lease.leaseId
          && recheck.dev === existing.dev
          && recheck.ino === existing.ino
          && (!isAlive(recheck.lease.pid) || Date.parse(recheck.lease.expiresAt) <= now())
        if (!stillSameStale) {
          return { acquired: false, busy: true, reason: 'contention', leasePath, detail: '租约状态已变更，等待重试' }
        }
        try { unlinkSync(leasePath) } catch {}
      }
      try {
        writeLeaseExclusive(leasePath, leaseRecord)
      } catch (retryError) {
        if (retryError?.code === 'EEXIST') {
          return { acquired: false, busy: true, reason: 'contention', leasePath, detail: '租约回收竞态，等待重试' }
        }
        throw retryError
      }
    } finally {
      releaseClaimFile(claimPath)
    }
  }

  // Post-acquire Level 1 re-check closes the TOCTOU window with upgrade-dev.
  const upgradeAfter = checkUpgrade()
  if (upgradeAfter?.busy) {
    makeHandle().release()
    return {
      acquired: false,
      busy: true,
      reason: upgradeAfter.reason === 'unsafe-lock' || upgradeAfter.reason === 'invalid-lock'
        ? upgradeAfter.reason
        : 'upgrade-lock',
      lockPath: upgradeAfter.lockPath,
      owner: upgradeAfter.owner,
      detail: upgradeAfter.detail,
    }
  }

  return makeHandle()
}

function normalizeAcquireOptions(options = {}) {
  const operation = options.operation
  if (!OPERATION_SET.has(operation)) {
    throw new Error(`Invalid runtime lease operation: ${String(operation)} (expected ${RUNTIME_LEASE_OPERATIONS.join('|')})`)
  }
  const env = options.env ?? process.env
  const targetHome = options.devHome ?? defaultDevHomeDir(env)
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? Math.floor(options.ttlMs) : DEFAULT_LEASE_TTL_MS
  const waitMs = Number.isFinite(options.waitMs) && options.waitMs > 0 ? options.waitMs : 0
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : 1000
  return {
    operation,
    owner: options.owner,
    ttlMs,
    waitMs,
    pollMs,
    targetHome,
    env,
    inheritedLeaseId: options.inheritedLeaseId,
    isAlive: options.isAlive ?? isProcessAlive,
    now: options.now ?? Date.now,
    onWait: options.onWait,
    inspectUpgradeLock: options.inspectUpgradeLock,
    inspectMaterializeLock: options.inspectMaterializeLock,
    ignoreMaterializeLock: Boolean(options.ignoreMaterializeLock),
    profileDir: options.profileDir,
  }
}

export function acquireDevRuntimeLease(options = {}) {
  const cfg = normalizeAcquireOptions(options)
  const sleep = options.sleep ?? defaultSyncSleep
  const deadline = cfg.now() + cfg.waitMs
  let lastLogAt = 0

  for (;;) {
    const attempt = attemptAcquireOnce(cfg)
    if (attempt.acquired) return attempt
    if (UNSAFE_OR_INVALID_REASONS.has(attempt.reason)) return attempt
    const remaining = deadline - cfg.now()
    if (cfg.waitMs <= 0 || remaining <= 0) return attempt
    if (cfg.onWait && (lastLogAt === 0 || cfg.now() - lastLogAt >= WAIT_LOG_INTERVAL_MS)) {
      cfg.onWait(attempt, remaining)
      lastLogAt = cfg.now()
    }
    sleep(Math.min(attempt.reason === 'contention' ? Math.min(50, cfg.pollMs) : cfg.pollMs, remaining))
  }
}

export async function acquireDevRuntimeLeaseAsync(options = {}) {
  const cfg = normalizeAcquireOptions(options)
  const sleep = options.sleep ?? defaultAsyncSleep
  const deadline = cfg.now() + cfg.waitMs
  let lastLogAt = 0

  for (;;) {
    const attempt = attemptAcquireOnce(cfg)
    if (attempt.acquired) return attempt
    if (UNSAFE_OR_INVALID_REASONS.has(attempt.reason)) return attempt
    const remaining = deadline - cfg.now()
    if (cfg.waitMs <= 0 || remaining <= 0) return attempt
    if (cfg.onWait && (lastLogAt === 0 || cfg.now() - lastLogAt >= WAIT_LOG_INTERVAL_MS)) {
      cfg.onWait(attempt, remaining)
      lastLogAt = cfg.now()
    }
    await sleep(Math.min(attempt.reason === 'contention' ? Math.min(50, cfg.pollMs) : cfg.pollMs, remaining))
  }
}

export async function withDevRuntimeLeaseAsync(options, fn) {
  const handle = await acquireDevRuntimeLeaseAsync(options)
  if (!handle.acquired) {
    return { ok: false, blocked: true, reason: handle.reason, detail: handle.detail, owner: handle.owner }
  }
  try {
    const value = await fn(handle)
    return { ok: true, value, lease: handle.lease, inherited: handle.inherited }
  } finally {
    handle.release()
  }
}

function parseNonNegNumber(raw) {
  const text = String(raw ?? '')
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const value = Number(text)
  if (!Number.isFinite(value) || !Number.isFinite(value * 1000) || value < 0) return null
  return value
}

function parseCliArgs(argv) {
  let mode = 'status'
  let devHome
  let waitSeconds = 0
  let ttlSeconds = DEFAULT_LEASE_TTL_MS / 1000
  let operation = 'sync'
  let owner
  let json = false
  let command = []

  if (process.env.OMNIMUX_LOCK_WAIT_SECONDS) {
    const envWait = parseNonNegNumber(process.env.OMNIMUX_LOCK_WAIT_SECONDS)
    if (envWait === null) throw new Error(`OMNIMUX_LOCK_WAIT_SECONDS 无效: ${process.env.OMNIMUX_LOCK_WAIT_SECONDS}`)
    waitSeconds = envWait
  }

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv.at(i)
    if (token === '--') {
      command = argv.slice(i + 1)
      break
    }
    if (token === '--status') { mode = 'status'; continue }
    if (token === '--check') { mode = 'check'; continue }
    if (token === '--exec') { mode = 'exec'; continue }
    if (token === '--json') { json = true; continue }
    if (token === '--no-wait') { waitSeconds = 0; continue }
    if (token === '--home') {
      devHome = argv.at(i + 1)
      if (!devHome) throw new Error('--home 缺少目录参数')
      i += 1
      continue
    }
    if (token === '--operation') {
      operation = argv.at(i + 1)
      if (!operation || !OPERATION_SET.has(operation)) {
        throw new Error(`--operation 无效: ${String(operation)}`)
      }
      i += 1
      continue
    }
    if (token === '--owner') {
      owner = argv.at(i + 1)
      if (!owner) throw new Error('--owner 缺少参数')
      i += 1
      continue
    }
    if (token === '--ttl') {
      const parsed = parseNonNegNumber(argv.at(i + 1))
      if (parsed === null || parsed <= 0) throw new Error(`--ttl 秒数无效: ${String(argv.at(i + 1))}`)
      ttlSeconds = parsed
      i += 1
      continue
    }
    if (token === '--wait') {
      const next = argv.at(i + 1)
      if (next !== undefined && !next.startsWith('-')) {
        const parsed = parseNonNegNumber(next)
        if (parsed === null) throw new Error(`--wait 秒数无效: ${next}`)
        waitSeconds = parsed
        i += 1
      } else {
        waitSeconds = DEFAULT_WAIT_SECONDS
      }
      continue
    }
    if (token.startsWith('--wait=')) {
      const parsed = parseNonNegNumber(token.slice('--wait='.length))
      if (parsed === null) throw new Error(`--wait 秒数无效: ${token}`)
      waitSeconds = parsed
      continue
    }
    if (token === '-h' || token === '--help') {
      mode = 'help'
      break
    }
    throw new Error(`未知参数: ${token}`)
  }
  return { mode, devHome, waitSeconds, ttlSeconds, operation, owner, json, command }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const cli = parseCliArgs(process.argv.slice(2))
    if (cli.mode === 'help') {
      process.stdout.write(
        'Usage:\n'
        + '  dev-runtime-lease.mjs --status [--home <dev-home>] [--json]\n'
        + '  dev-runtime-lease.mjs --check [--home <dev-home>] [--wait [seconds]]\n'
        + '  dev-runtime-lease.mjs --exec --operation <sync|restart|cdp-verify|unlock> [--owner <name>] [--ttl <sec>] [--wait [sec]] -- <cmd...>\n',
      )
      process.exit(0)
    }
    const pollRaw = Number(process.env.OMNIMUX_LOCK_POLL_MS || '1000')
    const pollMs = Number.isFinite(pollRaw) && pollRaw > 0 ? Math.max(10, Math.min(pollRaw, 5000)) : 1000
    if (cli.mode === 'status') {
      const status = inspectDevRuntimeLease({ devHome: cli.devHome })
      if (cli.json) process.stdout.write(`${JSON.stringify(status)}\n`)
      else if (status.busy) process.stdout.write(`BUSY (${status.reason}): ${status.detail}\n`)
      else process.stdout.write('FREE\n')
      process.exit(status.busy ? 3 : 0)
    }
    if (cli.mode === 'check') {
      let status = inspectDevRuntimeLease({ devHome: cli.devHome })
      const deadline = Date.now() + cli.waitSeconds * 1000
      while (status.busy && !UNSAFE_OR_INVALID_REASONS.has(status.reason) && Date.now() < deadline) {
        defaultSyncSleep(Math.min(pollMs, Math.max(0, deadline - Date.now())))
        status = inspectDevRuntimeLease({ devHome: cli.devHome })
      }
      if (status.busy) {
        process.stderr.write(`✗ 共享 Dev 忙: ${status.detail}\n`)
        process.exit(3)
      }
      process.exit(0)
    }
    if (cli.command.length === 0) {
      throw new Error('--exec 必须通过 -- 指定要执行的命令')
    }
    const handle = acquireDevRuntimeLease({
      operation: cli.operation,
      owner: cli.owner,
      ttlMs: cli.ttlSeconds * 1000,
      waitMs: cli.waitSeconds * 1000,
      pollMs,
      devHome: cli.devHome,
      onWait: (busy, remaining) => {
        process.stderr.write(`⏳ 等待共享 Dev 运行时租约释放（剩余上限 ${Math.ceil(remaining / 1000)}s）：${busy.detail}\n`)
      },
    })
    if (!handle.acquired) {
      process.stderr.write(`✗ 无法获取共享 Dev 运行时租约: ${handle.detail}\n`)
      process.exit(3)
    }
    const onSignal = (signal) => {
      handle.release()
      process.exit(signal === 'SIGINT' ? 130 : 143)
    }
    process.once('SIGINT', onSignal)
    process.once('SIGTERM', onSignal)
    let exitCode = 1
    try {
      const childEnv = { ...process.env, [RUNTIME_LEASE_ENV_VAR]: handle.lease.leaseId }
      const result = spawnSync(cli.command.at(0), cli.command.slice(1), {
        env: childEnv,
        stdio: 'inherit',
      })
      exitCode = result.status === null ? 1 : result.status
    } finally {
      process.removeListener('SIGINT', onSignal)
      process.removeListener('SIGTERM', onSignal)
      handle.release()
    }
    process.exit(exitCode)
  } catch (error) {
    process.stderr.write(`✗ dev-runtime-lease: ${error?.message || String(error)}\n`)
    process.exit(2)
  }
}
