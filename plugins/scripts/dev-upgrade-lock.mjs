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
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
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
      || !Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) {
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

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  let devHome
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--home') {
      const value = args[i + 1]
      if (!value) {
        process.stderr.write('✗ --home 缺少目录参数\n')
        process.exit(2)
      }
      devHome = value
      i += 1
    } else if (args[i] === '-h' || args[i] === '--help') {
      process.stdout.write('Usage: dev-upgrade-lock.mjs [--home <dev-home-dir>]\n')
      process.exit(0)
    } else {
      process.stderr.write(`✗ 未知参数: ${args[i]}\n`)
      process.exit(2)
    }
  }
  const status = inspectDevUpgradeLock({ devHome })
  if (status.busy) {
    process.stderr.write(`✗ 共享 Dev 正在执行升级事务: ${status.detail}\n`)
    process.exit(3)
  }
  process.exit(0)
}
