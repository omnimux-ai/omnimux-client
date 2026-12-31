#!/usr/bin/env node
/**
 * Read-only fail-closed inspection for active Dev upgrade locks
 * (`<homeDir>-upgrade-control/data-directory/operation.lock`).
 *
 * Only active or unsafe/invalid `operation.lock` records block callers.
 * Stale dead-PID locks and post-cutover `active.json` records do not block
 * post-switch verification flows.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MAX_LOCK_BYTES = 8 * 1024
const MAX_POSIX_PID = 2_147_483_647

export function defaultDevHomeDir(env = process.env) {
  const home = env?.HOME || homedir()
  return join(home, '.omnimux-dev')
}

export function devUpgradeControlDir(devHome = defaultDevHomeDir()) {
  const normalized = resolve(devHome)
  return join(dirname(normalized), `${basename(normalized)}-upgrade-control`)
}

export function devUpgradeLockPath(devHome = defaultDevHomeDir()) {
  return join(devUpgradeControlDir(devHome), 'data-directory', 'operation.lock')
}

export function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > MAX_POSIX_PID) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function lstatOptional(path) {
  try {
    return { exists: true, stat: lstatSync(path) }
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, stat: null }
    return { exists: true, stat: null, error }
  }
}

function readLockJson(lockPath) {
  const descriptor = openSync(lockPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = fstatSync(descriptor)
    if (!info.isFile() || info.size > MAX_LOCK_BYTES) {
      return { valid: false, reason: 'unsafe-lock', detail: `升级锁文件不安全或体积超限: ${lockPath}` }
    }
    const buf = Buffer.alloc(MAX_LOCK_BYTES + 1)
    let offset = 0
    while (offset < buf.length) {
      const read = readSync(descriptor, buf, offset, buf.length - offset, null)
      if (read === 0) break
      offset += read
    }
    if (offset > MAX_LOCK_BYTES) {
      return { valid: false, reason: 'unsafe-lock', detail: `升级锁文件超出最大体积限制: ${lockPath}` }
    }
    let parsed
    try {
      parsed = JSON.parse(buf.subarray(0, offset).toString('utf8'))
    } catch {
      return { valid: false, reason: 'invalid-lock', detail: `升级锁文件 JSON 解析失败: ${lockPath}` }
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { valid: false, reason: 'invalid-lock', detail: `升级锁文件结构无效: ${lockPath}` }
    }
    if (Object.keys(parsed).sort().join(',') !== 'createdAt,id,operation,pid'
      || typeof parsed.id !== 'string' || parsed.id.length === 0
      || typeof parsed.operation !== 'string' || parsed.operation.length === 0
      || typeof parsed.createdAt !== 'string' || parsed.createdAt.length === 0
      || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0 || parsed.pid > MAX_POSIX_PID) {
      return { valid: false, reason: 'invalid-lock', detail: `升级锁字段不符合契约: ${lockPath}` }
    }
    return {
      valid: true,
      owner: {
        id: parsed.id,
        pid: parsed.pid,
        operation: parsed.operation,
        createdAt: parsed.createdAt,
      },
    }
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Inspect whether a live (or fail-closed unsafe/invalid) Dev upgrade lock is active.
 * Never mutates or removes lock files.
 */
export function inspectDevUpgradeLock({
  devHome,
  env = process.env,
  isAlive = isProcessAlive,
} = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const controlDir = devUpgradeControlDir(targetHome)
  const dataDir = join(controlDir, 'data-directory')
  const lockPath = join(dataDir, 'operation.lock')

  const controlProbe = lstatOptional(controlDir)
  if (!controlProbe.exists) return { busy: false, lockPath }
  if (controlProbe.error || !controlProbe.stat || controlProbe.stat.isSymbolicLink() || !controlProbe.stat.isDirectory()) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath,
      detail: `Dev 升级控制目录状态不安全: ${controlDir}`,
    }
  }

  const dataProbe = lstatOptional(dataDir)
  if (!dataProbe.exists) return { busy: false, lockPath }
  if (dataProbe.error || !dataProbe.stat || dataProbe.stat.isSymbolicLink() || !dataProbe.stat.isDirectory()) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath,
      detail: `Dev 升级锁目录状态不安全: ${dataDir}`,
    }
  }

  const lockProbe = lstatOptional(lockPath)
  if (!lockProbe.exists) return { busy: false, lockPath }
  if (lockProbe.error || !lockProbe.stat || lockProbe.stat.isSymbolicLink() || !lockProbe.stat.isFile() || lockProbe.stat.size > MAX_LOCK_BYTES) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath,
      detail: `Dev 升级锁文件不安全或体积异常: ${lockPath}`,
    }
  }

  let parsed
  try {
    parsed = readLockJson(lockPath)
  } catch (error) {
    return {
      busy: true,
      reason: 'unsafe-lock',
      lockPath,
      detail: `无法只读打开 Dev 升级锁文件 ${lockPath}: ${error?.message || String(error)}`,
    }
  }
  if (!parsed.valid) {
    return {
      busy: true,
      reason: parsed.reason,
      lockPath,
      detail: parsed.detail,
    }
  }

  if (isAlive(parsed.owner.pid)) {
    return {
      busy: true,
      reason: 'active-lock',
      lockPath,
      owner: parsed.owner,
      detail: `正在执行 "${parsed.owner.operation}"（PID ${parsed.owner.pid}，锁文件 ${lockPath}）`,
    }
  }

  return {
    busy: false,
    stale: true,
    lockPath,
    owner: parsed.owner,
  }
}

export function assertNoActiveDevUpgradeLock(options = {}) {
  const result = inspectDevUpgradeLock(options)
  if (result.busy) {
    throw new Error(result.detail)
  }
  return result
}

const DEFAULT_WAIT_SECONDS = 900
const WAIT_LOG_INTERVAL_MS = 30_000

function defaultSyncSleep(ms) {
  if (ms <= 0) return
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function defaultAsyncSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, Math.max(0, ms)))
}

function parseWaitSecondsArg(raw) {
  const text = String(raw ?? '')
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) {
    return null
  }
  const value = Number(text)
  if (!Number.isFinite(value) || !Number.isFinite(value * 1000) || value < 0) {
    return null
  }
  return value
}

/**
 * Synchronously wait for a live `active-lock` to clear up to `waitMs`.
 * Unsafe or invalid locks return immediately (fail-closed, never waited on).
 */
export function waitForDevUpgradeLock({
  devHome,
  env = process.env,
  isAlive = isProcessAlive,
  waitMs = 0,
  pollMs = 1000,
  sleep = defaultSyncSleep,
  onWait,
  now = Date.now,
  inspect = inspectDevUpgradeLock,
} = {}) {
  const boundedWaitMs = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0
  const boundedPollMs = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 1000
  const deadline = now() + boundedWaitMs
  let lastLogAt = 0
  for (;;) {
    const status = inspect({ devHome, env, isAlive })
    if (!status.busy || status.reason !== 'active-lock') return status
    const remaining = deadline - now()
    if (boundedWaitMs <= 0 || remaining <= 0) return status
    if (onWait && (lastLogAt === 0 || now() - lastLogAt >= WAIT_LOG_INTERVAL_MS)) {
      onWait(status, remaining)
      lastLogAt = now()
    }
    sleep(Math.min(boundedPollMs, remaining))
  }
}

/**
 * Asynchronously wait for a live `active-lock` to clear up to `waitMs`.
 * Unsafe or invalid locks return immediately (fail-closed, never waited on).
 */
export async function waitForDevUpgradeLockAsync({
  devHome,
  env = process.env,
  isAlive = isProcessAlive,
  waitMs = 0,
  pollMs = 1000,
  sleep = defaultAsyncSleep,
  onWait,
  now = Date.now,
  inspect = inspectDevUpgradeLock,
} = {}) {
  const boundedWaitMs = Number.isFinite(waitMs) && waitMs > 0 ? waitMs : 0
  const boundedPollMs = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 1000
  const deadline = now() + boundedWaitMs
  let lastLogAt = 0
  for (;;) {
    const status = inspect({ devHome, env, isAlive })
    if (!status.busy || status.reason !== 'active-lock') return status
    const remaining = deadline - now()
    if (boundedWaitMs <= 0 || remaining <= 0) return status
    if (onWait && (lastLogAt === 0 || now() - lastLogAt >= WAIT_LOG_INTERVAL_MS)) {
      onWait(status, remaining)
      lastLogAt = now()
    }
    await sleep(Math.min(boundedPollMs, remaining))
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let devHome
  let waitSeconds = 0
  if (process.env.OMNIMUX_LOCK_WAIT_SECONDS) {
    const envWait = parseWaitSecondsArg(process.env.OMNIMUX_LOCK_WAIT_SECONDS)
    if (envWait === null) {
      process.stderr.write(`✗ OMNIMUX_LOCK_WAIT_SECONDS 无效: ${process.env.OMNIMUX_LOCK_WAIT_SECONDS}\n`)
      process.exit(2)
    }
    waitSeconds = envWait
  }
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]
    if (token === '--home') {
      const value = args[i + 1]
      if (!value) {
        process.stderr.write('✗ --home 缺少目录参数\n')
        process.exit(2)
      }
      devHome = value
      i += 1
    } else if (token === '--no-wait') {
      waitSeconds = 0
    } else if (token === '--wait') {
      const next = args[i + 1]
      if (next !== undefined && !next.startsWith('-')) {
        const parsed = parseWaitSecondsArg(next)
        if (parsed === null) {
          process.stderr.write(`✗ --wait 秒数无效: ${next}\n`)
          process.exit(2)
        }
        waitSeconds = parsed
        i += 1
      } else {
        waitSeconds = DEFAULT_WAIT_SECONDS
      }
    } else if (token.startsWith('--wait=')) {
      const parsed = parseWaitSecondsArg(token.slice('--wait='.length))
      if (parsed === null) {
        process.stderr.write(`✗ --wait 秒数无效: ${token}\n`)
        process.exit(2)
      }
      waitSeconds = parsed
    } else if (token === '-h' || token === '--help') {
      process.stdout.write('Usage: dev-upgrade-lock.mjs [--home <dev-home-dir>] [--wait [seconds] | --no-wait]\n')
      process.exit(0)
    } else {
      process.stderr.write(`✗ 未知参数: ${token}\n`)
      process.exit(2)
    }
  }
  const pollMsRaw = Number(process.env.OMNIMUX_LOCK_POLL_MS || '1000')
  const pollMs = Number.isFinite(pollMsRaw) && pollMsRaw > 0 ? Math.max(10, Math.min(pollMsRaw, 5000)) : 1000
  const status = waitSeconds > 0
    ? waitForDevUpgradeLock({
      devHome,
      waitMs: waitSeconds * 1000,
      pollMs,
      onWait: (busy, remaining) => {
        process.stderr.write(`⏳ 等待共享 Dev 锁释放（剩余上限 ${Math.ceil(remaining / 1000)}s）：${busy.detail}\n`)
      },
    })
    : inspectDevUpgradeLock({ devHome })
  if (status.busy) {
    process.stderr.write(`✗ 共享 Dev 正在执行升级事务: ${status.detail}\n`)
    process.exit(3)
  }
  process.exit(0)
}
