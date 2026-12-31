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
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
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
const MAX_POSIX_PID = 2_147_483_647
const MAX_PROFILE_JSON_BYTES = 1024 * 1024
const PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u
const RESERVED_PROFILE_NAME_RE = /^(?:node_modules|con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu
const REQUIRED_WEB_BUNDLES = Object.freeze(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
const WAIT_LOG_INTERVAL_MS = 30_000
const DEFAULT_WAIT_SECONDS = 900
const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const PROFILE_LOCK_SCRIPT = join(SCRIPTS_DIR, 'profile-lock-archive.py')
let cachedPythonBinEntry = null
export function resolveDefaultPythonBin() {
  const cacheKey = `${process.env.OMNIMUX_PYTHON_BIN || ''}\0${process.env.PATH || ''}`
  if (cachedPythonBinEntry && cachedPythonBinEntry.key === cacheKey) {
    return cachedPythonBinEntry.bin
  }
  const candidates = []
  if (process.env.OMNIMUX_PYTHON_BIN) candidates.push(process.env.OMNIMUX_PYTHON_BIN)
  const whichRes = spawnSync('which', ['python3'], { encoding: 'utf8', timeout: 2000 })
  if (whichRes.status === 0) {
    const found = String(whichRes.stdout || '').trim()
    if (found) candidates.push(found)
  }
  candidates.push('/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3')
  let selected = candidates.at(0) || 'python3'
  for (const bin of [...new Set(candidates)]) {
    const check = spawnSync(bin, ['-c', 'import sys; raise SystemExit(0 if sys.version_info >= (3, 12) else 1)'], {
      stdio: 'ignore',
      timeout: 2000,
    })
    if (check.status === 0) {
      selected = bin
      break
    }
  }
  cachedPythonBinEntry = { key: cacheKey, bin: selected }
  return selected
}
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
      || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0 || parsed.pid > MAX_POSIX_PID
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

function unlinkIfExists(path) {
  try {
    unlinkSync(path)
    return true
  } catch (error) {
    return error?.code === 'ENOENT'
  }
}

function isValidProfileName(value) {
  return typeof value === 'string' && PROFILE_NAME_RE.test(value) && !RESERVED_PROFILE_NAME_RE.test(value)
}

function readBoundedJsonFile(filePath, maxBytes, label) {
  let fd
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error?.code === 'ENOENT') return { missing: true }
    return { valid: false, reason: 'unsafe-lock', detail: `无法安全读取 ${label}: ${filePath}` }
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > maxBytes) {
      return { valid: false, reason: 'invalid-lock', detail: `${label} 必须是小于 ${maxBytes} bytes 的普通文件: ${filePath}` }
    }
    const buf = Buffer.alloc(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const read = readSync(fd, buf, offset, buf.length - offset, null)
      if (read === 0) break
      offset += read
    }
    if (offset > maxBytes) {
      return { valid: false, reason: 'invalid-lock', detail: `${label} 超出大小上限: ${filePath}` }
    }
    const raw = buf.subarray(0, offset).toString('utf8').replace(/^\uFEFF/u, '')
    try {
      return { valid: true, value: JSON.parse(raw) }
    } catch {
      return { valid: false, reason: 'invalid-lock', detail: `${label} JSON 解析失败: ${filePath}` }
    }
  } finally {
    closeSync(fd)
  }
}

/**
 * Resolve active Dev profile directory matching `resolve-omnimux-profile.sh`.
 * Fails closed on symlinks, non-directories, or invalid `desktop-next.json`.
 */
export function resolveActiveDevProfileDir({ devHome, env = process.env } = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const profilesRoot = join(targetHome, 'profiles')
  const profilesProbe = lstatOptional(profilesRoot)
  if (profilesProbe.exists && (profilesProbe.error || !profilesProbe.stat || profilesProbe.stat.isSymbolicLink() || !profilesProbe.stat.isDirectory())) {
    return { ok: false, reason: 'unsafe-lock', lockPath: profilesRoot, detail: `profiles 目录状态不安全或为软链: ${profilesRoot}` }
  }

  const configPath = join(targetHome, 'desktop-next.json')
  const configProbe = lstatOptional(configPath)
  if (configProbe.exists) {
    if (configProbe.error || !configProbe.stat || configProbe.stat.isSymbolicLink() || !configProbe.stat.isFile()) {
      return { ok: false, reason: 'invalid-lock', lockPath: configPath, detail: `desktop-next.json 必须是普通非链接文件: ${configPath}` }
    }
    const parsedConfig = readBoundedJsonFile(configPath, MAX_PROFILE_JSON_BYTES, 'desktop-next.json')
    if (!parsedConfig.valid) {
      return { ok: false, reason: parsedConfig.reason, lockPath: configPath, detail: parsedConfig.detail }
    }
    const cfg = parsedConfig.value
    if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) || !isValidProfileName(cfg.active)) {
      return { ok: false, reason: 'invalid-lock', lockPath: configPath, detail: `desktop-next.json 的 active 字段无效: ${configPath}` }
    }
    const activeDir = join(profilesRoot, cfg.active)
    const activeProbe = lstatOptional(activeDir)
    if (activeProbe.exists && (activeProbe.error || !activeProbe.stat || activeProbe.stat.isSymbolicLink() || !activeProbe.stat.isDirectory())) {
      return { ok: false, reason: 'unsafe-lock', lockPath: activeDir, detail: `目标 Profile 目录状态不安全或为软链: ${activeDir}` }
    }
    return { ok: true, profileDir: activeDir, profileName: cfg.active }
  }

  const legacyDir = join(profilesRoot, 'omnimux')
  const legacyProbe = lstatOptional(legacyDir)
  if (legacyProbe.exists) {
    if (legacyProbe.error || !legacyProbe.stat || legacyProbe.stat.isSymbolicLink() || !legacyProbe.stat.isDirectory()) {
      return { ok: false, reason: 'unsafe-lock', lockPath: legacyDir, detail: `profiles/omnimux 目录状态不安全或为软链: ${legacyDir}` }
    }
    const legacyPkg = readBoundedJsonFile(join(legacyDir, 'package.json'), MAX_PROFILE_JSON_BYTES, 'profiles/omnimux/package.json')
    if (legacyPkg.valid && legacyPkg.value && typeof legacyPkg.value === 'object' && !Array.isArray(legacyPkg.value)) {
      const bundles = legacyPkg.value?.dsh?.profile?.bundles
      if (
        Array.isArray(bundles)
        && bundles.every((item) => typeof item === 'string')
        && REQUIRED_WEB_BUNDLES.every((bundle) => bundles.includes(bundle))
      ) {
        return { ok: true, profileDir: legacyDir, profileName: 'omnimux' }
      }
    }
  }

  const desktopDir = join(profilesRoot, 'desktop')
  const desktopProbe = lstatOptional(desktopDir)
  if (desktopProbe.exists) {
    if (desktopProbe.error || !desktopProbe.stat || desktopProbe.stat.isSymbolicLink() || !desktopProbe.stat.isDirectory()) {
      return { ok: false, reason: 'unsafe-lock', lockPath: desktopDir, detail: `profiles/desktop 目录状态不安全或为软链: ${desktopDir}` }
    }
    const desktopManifest = lstatOptional(join(desktopDir, 'package.json'))
    if (desktopManifest.exists && !desktopManifest.error && desktopManifest.stat && !desktopManifest.stat.isSymbolicLink() && desktopManifest.stat.isFile()) {
      return { ok: true, profileDir: desktopDir, profileName: 'desktop' }
    }
  }

  return { ok: true, profileDir: legacyDir, profileName: 'omnimux' }
}

/**
 * Verify that an inherited lease ID matches the currently active, unexpired,
 * live-PID lease and that Level 1 `operation.lock` is clear.
 */
export function verifyInheritedDevRuntimeLease({
  leaseId,
  devHome,
  env = process.env,
  isAlive = isProcessAlive,
  now = Date.now,
  inspectUpgradeLock,
} = {}) {
  const candidate = String(leaseId ?? '')
  if (!candidate) {
    return { valid: false, reason: 'missing-lease-id', detail: 'inherited lease ID is empty' }
  }
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const checkUpgrade = inspectUpgradeLock ?? (() => inspectDevUpgradeLock({ devHome: targetHome, env, isAlive }))
  const upgrade = checkUpgrade()
  if (upgrade?.busy) {
    return {
      valid: false,
      reason: upgrade.reason === 'unsafe-lock' || upgrade.reason === 'invalid-lock' ? upgrade.reason : 'upgrade-lock',
      detail: upgrade.detail,
    }
  }
  const leasePath = devRuntimeLeasePath(targetHome)
  const existing = readLeaseJson(leasePath)
  if (existing.missing) {
    return { valid: false, reason: 'missing-lease', detail: `运行时租约不存在: ${leasePath}` }
  }
  if (!existing.valid) {
    return { valid: false, reason: existing.reason, detail: existing.detail }
  }
  if (existing.lease.leaseId !== candidate) {
    return { valid: false, reason: 'lease-mismatch', detail: '运行时租约 ID 不匹配' }
  }
  if (!isAlive(existing.lease.pid)) {
    return { valid: false, reason: 'dead-lease-owner', detail: `运行时租约持有进程已退出 (PID ${existing.lease.pid})` }
  }
  if (Date.parse(existing.lease.expiresAt) <= now()) {
    return { valid: false, reason: 'expired-lease', detail: `运行时租约已过期 (${existing.lease.expiresAt})` }
  }
  return { valid: true, lease: existing.lease, leasePath }
}

/**
 * Non-mutating probe for `.materialize.lock` on the active Dev profile via `profile-lock-archive.py`.
 * Never creates `.materialize.lock` or any directory.
 */
export function probeProfileMaterializeLock({
  devHome,
  env = process.env,
  profileDir,
  pythonBin = resolveDefaultPythonBin(),
} = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  let targetProfile = profileDir
  if (!targetProfile) {
    const resolved = resolveActiveDevProfileDir({ devHome: targetHome, env })
    if (!resolved.ok) {
      return {
        busy: true,
        reason: resolved.reason,
        lockPath: resolved.lockPath || join(targetHome, 'desktop-next.json'),
        detail: resolved.detail,
      }
    }
    targetProfile = resolved.profileDir
  }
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
  pythonBin,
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
    const checkMat = inspectMaterializeLock ?? (() => probeProfileMaterializeLock({ devHome: targetHome, env, profileDir, pythonBin }))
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

export function releaseLeaseWithFlock({ claimPath, leasePath, leaseId, pythonBin = resolveDefaultPythonBin() }) {
  const res = spawnSync(
    pythonBin,
    [PROFILE_LOCK_SCRIPT, 'release-lease', claimPath, leasePath, leaseId],
    { encoding: 'utf8', timeout: 6000 },
  )
  if (res.error) {
    return {
      ok: false,
      status: 'error',
      detail: res.error.message || String(res.error),
    }
  }
  if (res.status !== 0) {
    return {
      ok: false,
      status: 'error',
      detail: `exit=${String(res.status)} ${(res.stderr || res.stdout || '').trim().slice(0, 240)}`.trim(),
    }
  }
  let parsed
  try {
    parsed = JSON.parse(String(res.stdout || '').trim() || '{}')
  } catch {
    return {
      ok: false,
      status: 'invalid-response',
      detail: 'release-lease 返回无效 JSON',
    }
  }
  if (parsed?.status === 'released' || parsed?.status === 'noop') {
    return { ok: true, status: parsed.status }
  }
  const status = typeof parsed?.status === 'string' && parsed.status ? parsed.status : 'unknown'
  return {
    ok: false,
    status,
    detail: typeof parsed?.detail === 'string' && parsed.detail ? parsed.detail : `release-lease 返回状态 ${status}`,
  }
}

function reclaimStaleLeaseWithFlock({
  claimPath,
  leasePath,
  existing,
  leaseRecord,
  nowMs,
  pythonBin = resolveDefaultPythonBin(),
}) {
  const res = spawnSync(
    pythonBin,
    [
      PROFILE_LOCK_SCRIPT,
      'reclaim-stale-lease',
      claimPath,
      leasePath,
      existing.lease.leaseId,
      String(existing.dev),
      String(existing.ino),
      String(nowMs),
    ],
    {
      input: `${JSON.stringify(leaseRecord)}\n`,
      encoding: 'utf8',
      timeout: 5000,
    },
  )
  if (res.error) {
    return {
      ok: false,
      unsafe: true,
      reason: 'unsafe-lease',
      detail: `无法通过 flock 回收陈旧运行时租约: ${res.error.message}`,
    }
  }
  if (res.status !== 0) {
    return {
      ok: false,
      unsafe: true,
      reason: 'unsafe-lease',
      detail: `陈旧运行时租约回收失败: ${(res.stderr || res.stdout || '').trim().slice(0, 240)}`,
    }
  }
  let parsed
  try {
    parsed = JSON.parse(String(res.stdout || '').trim() || '{}')
  } catch {
    return {
      ok: false,
      unsafe: true,
      reason: 'invalid-lease',
      detail: '陈旧运行时租约回收返回无效 JSON',
    }
  }
  if (parsed.status === 'reclaimed') {
    return { ok: true }
  }
  if (parsed.status === 'unsafe-lease' || parsed.status === 'invalid-lease') {
    return {
      ok: false,
      unsafe: true,
      reason: parsed.status,
      detail: parsed.detail || '运行时租约文件状态不安全',
    }
  }
  return {
    ok: false,
    unsafe: false,
    reason: 'contention',
    detail: '租约状态已变更或正在回收，等待重试',
  }
}

function writeLeaseExclusive(leasePath, leaseRecord) {
  const payload = Buffer.from(`${JSON.stringify(leaseRecord)}\n`, 'utf8')
  const tmpPath = `${leasePath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`
  const fd = openSync(
    tmpPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  let linked = false
  try {
    try {
      let written = 0
      while (written < payload.length) {
        written += writeSync(fd, payload, written, payload.length - written)
      }
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    // Atomic publish preserving EEXIST when another contender already owns leasePath.
    linkSync(tmpPath, leasePath)
    linked = true
  } finally {
    unlinkIfExists(tmpPath)
  }
  if (linked) {
    let dirFd
    try {
      dirFd = openSync(dirname(leasePath), constants.O_RDONLY)
      fsyncSync(dirFd)
    } catch (error) {
      if (error?.code !== 'EINVAL' && error?.code !== 'EISDIR' && error?.code !== 'EPERM') {
        process.stderr.write(`⚠ 同步运行时租约目录失败: ${error?.message || String(error)}\n`)
      }
    } finally {
      if (dirFd !== undefined) closeSync(dirFd)
    }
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
  pythonBin,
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
    const checkMat = inspectMaterializeLock ?? (() => probeProfileMaterializeLock({ devHome: targetHome, env, profileDir, pythonBin }))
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
        if (released) return { ok: true, status: 'already-released' }
        const res = releaseLeaseWithFlock({ claimPath, leasePath, leaseId: leaseRecord.leaseId, pythonBin })
        if (res.ok) {
          released = true
        } else {
          process.stderr.write(`⚠ 释放共享 Dev 运行时租约失败 (${res.status}): ${res.detail || leasePath}\n`)
        }
        return res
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
    // Safe stale reclamation serialized by persistent kernel flock(2) on claimPath.
    const reclaimed = reclaimStaleLeaseWithFlock({
      claimPath,
      leasePath,
      existing,
      leaseRecord,
      nowMs,
      pythonBin,
    })
    if (!reclaimed.ok) {
      return {
        acquired: false,
        busy: true,
        reason: reclaimed.reason,
        leasePath,
        detail: reclaimed.detail,
      }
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
    pythonBin: options.pythonBin,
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
  let inheritedId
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
    if (token === '--verify-inherited') {
      inheritedId = argv.at(i + 1)
      if (!inheritedId) throw new Error('--verify-inherited 缺少租约 ID')
      mode = 'verify-inherited'
      i += 1
      continue
    }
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
  return { mode, devHome, inheritedId, waitSeconds, ttlSeconds, operation, owner, json, command }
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
        + '  dev-runtime-lease.mjs --verify-inherited <lease-id> [--home <dev-home>]\n'
        + '  dev-runtime-lease.mjs --exec --operation <sync|restart|cdp-verify|unlock> [--owner <name>] [--ttl <sec>] [--wait [sec]] -- <cmd...>\n',
      )
      process.exit(0)
    }
    if (cli.mode === 'verify-inherited') {
      const check = verifyInheritedDevRuntimeLease({ leaseId: cli.inheritedId, devHome: cli.devHome })
      if (!check.valid) {
        process.stderr.write(`✗ 继承租约无效 (${check.reason}): ${check.detail}\n`)
        process.exit(3)
      }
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
    let exitCode = 1
    let receivedSignal = null
    const childEnv = { ...process.env, [RUNTIME_LEASE_ENV_VAR]: handle.lease.leaseId }
    const child = spawn(cli.command.at(0), cli.command.slice(1), {
      env: childEnv,
      stdio: 'inherit',
    })
    const onSignal = (signal) => {
      receivedSignal = signal
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.kill(signal)
        } catch (killError) {
          if (killError?.code !== 'ESRCH') throw killError
        }
      }
    }
    process.on('SIGINT', onSignal)
    process.on('SIGTERM', onSignal)
    process.on('SIGHUP', onSignal)
    try {
      exitCode = await new Promise((resolveExit) => {
        let settled = false
        const done = (code) => {
          if (settled) return
          settled = true
          resolveExit(code)
        }
        child.once('error', (error) => {
          process.stderr.write(`✗ dev-runtime-lease 子进程启动失败: ${error?.message || String(error)}\n`)
          done(1)
        })
        child.once('exit', (code, signal) => {
          if (code !== null) {
            done(code)
            return
          }
          const sig = signal || receivedSignal
          done(sig === 'SIGINT' ? 130 : sig === 'SIGHUP' ? 129 : 143)
        })
      })
    } finally {
      process.removeListener('SIGINT', onSignal)
      process.removeListener('SIGTERM', onSignal)
      process.removeListener('SIGHUP', onSignal)
      handle.release()
    }
    process.exit(exitCode)
  } catch (error) {
    process.stderr.write(`✗ dev-runtime-lease: ${error?.message || String(error)}\n`)
    process.exit(2)
  }
}
