#!/usr/bin/env node
/**
 * Zero-daemon coalesced shared-Dev sync queue (Scheme A).
 *
 * Multiple agents finishing PR merges concurrently enqueue into
 * `<devHome>-upgrade-control/sync-queue.json` and race for the shared Dev
 * runtime lease (`operation: 'sync'`):
 * - Leader waits a short debounce window, claims all pending requests, merges
 *   their plugin scopes, executes ONE `sync-to-app.sh --isolated`, and executes
 *   ONE fingerprint-driven conditional restart (`restartDesktopApp('dev')`).
 * - Followers wait for the batch to complete; if their request was absorbed or
 *   already covered by `.materialize-source.json`, they exit 0 without another
 *   build or restart. Dead Leaders are automatically reclaimed.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  defaultDevHomeDir,
  devUpgradeControlDir,
  isProcessAlive,
} from './dev-upgrade-lock.mjs'
import {
  RUNTIME_LEASE_ENV_VAR,
  acquireDevRuntimeLeaseAsync,
  resolveActiveDevProfileDir,
  resolveDefaultPythonBin,
} from './dev-runtime-lease.mjs'
import { restartDesktopApp } from './app-restart.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const SYNC_SCRIPT = join(SCRIPTS_DIR, 'sync-to-app.sh')
const PROFILE_LOCK_SCRIPT = join(SCRIPTS_DIR, 'profile-lock-archive.py')
const DEFAULT_PLUGINS = Object.freeze([
  'omnimux',
  'omnimux-analytics',
  'omnimux-assets',
  'omnimux-clip',
  'omnimux-influencer',
  'omnimux-inspiration',
  'omnimux-market',
  'omnimux-products',
  'omnimux-social',
  'omnimux-tiktok-selection',
  'omnimux-video',
  'omnimux-workflow',
])
const DEFAULT_DEBOUNCE_MS = 8_000
const DEFAULT_WAIT_MS = 900_000
const DEFAULT_QUEUE_LOCK_TIMEOUT_MS = 15_000
const MAX_QUEUE_BYTES = 512 * 1024
const MAX_RETAINED_FINISHED = 200
const FINISHED_TTL_MS = 24 * 60 * 60 * 1000
const WAIT_LOG_INTERVAL_MS = 30_000
const SAFE_PLUGIN_NAME_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu
const STRIPPED_SYNC_ENV_VARS = Object.freeze([
  'OMNIMUX_SYNC_TARGETS',
  'OMNIMUX_ALLOW_UNMERGED_TARGET',
  'OMNIMUX_ALLOW_UNMERGED_MATERIALIZE',
  'OMNIMUX_SYNC_FORCE',
  'OMNIMUX_SYNC_ISOLATED_ACTIVE',
  'OMNIMUX_LOCK_WAIT_SECONDS',
])
const UNSAFE_OR_INVALID_REASONS = new Set([
  'unsafe-lease',
  'invalid-lease',
  'unsafe-lock',
  'invalid-lock',
])

export function devSyncQueuePath(devHome = defaultDevHomeDir()) {
  return join(devUpgradeControlDir(devHome), 'sync-queue.json')
}

export function devSyncQueueLockPath(devHome = defaultDevHomeDir()) {
  return join(devUpgradeControlDir(devHome), 'sync-queue.lock')
}

function lstatOptional(path) {
  try {
    return { exists: true, stat: lstatSync(path) }
  } catch (error) {
    if (error?.code === 'ENOENT') return { exists: false, stat: null }
    return { exists: true, stat: null, error }
  }
}

function defaultAsyncSleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, Math.max(0, ms)))
}

function ensureSafeControlDir(controlDir) {
  const probe = lstatOptional(controlDir)
  if (!probe.exists) {
    mkdirSync(controlDir, { recursive: true, mode: 0o700 })
    return
  }
  if (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isDirectory()) {
    throw new Error(`Dev 控制目录状态不安全: ${controlDir}`)
  }
}

function canonicalPath(candidate) {
  let current = resolve(candidate)
  const suffix = []
  for (;;) {
    try {
      return resolve(realpathSync.native(current), ...suffix)
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error
      const parent = dirname(current)
      if (parent === current) throw error
      suffix.unshift(current.slice(parent.length).replace(/^[\\/]+/u, ''))
      current = parent
    }
  }
}

function isProdHomePath(candidate, env = process.env) {
  const prodHome = canonicalPath(join(env?.HOME || homedir(), '.omnimux'))
  const target = canonicalPath(candidate)
  const rel = relative(prodHome, target)
  return target === prodHome || (rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function parseStrictNonNegNumber(raw) {
  const text = String(raw ?? '')
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(text)) return null
  const value = Number(text)
  if (!Number.isFinite(value) || !Number.isFinite(value * 1000) || value < 0) return null
  return value
}

async function withQueueFileLock(devHome, fn, timeoutMs = DEFAULT_QUEUE_LOCK_TIMEOUT_MS, pythonBin = resolveDefaultPythonBin()) {
  const controlDir = devUpgradeControlDir(devHome)
  ensureSafeControlDir(controlDir)
  const lockPath = devSyncQueueLockPath(devHome)
  const probe = lstatOptional(lockPath)
  if (probe.exists && (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isFile())) {
    throw new Error(`同步队列锁文件状态不安全: ${lockPath}`)
  }
  const clampedMs = Math.min(86_400_000, Math.max(0, Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_QUEUE_LOCK_TIMEOUT_MS))
  const waitSec = (clampedMs / 1000).toFixed(6).replace(/\.?0+$/u, '') || '0'
  const child = spawn(
    pythonBin,
    [PROFILE_LOCK_SCRIPT, 'flock-hold', '--wait', waitSec, lockPath],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  child.stdin.on('error', () => {
    // Ignore async EPIPE if lock holder exited before stdin ended.
  })
  let stderrText = ''
  child.stderr.on('data', (chunk) => {
    if (stderrText.length < 1024) stderrText += chunk.toString('utf8').slice(0, 1024 - stderrText.length)
  })
  const closePromise = new Promise((resolveClose) => {
    child.once('close', (code, signal) => resolveClose({ code, signal }))
    child.once('error', (error) => resolveClose({ code: -1, signal: null, error }))
  })
  const stopChild = async () => {
    try {
      child.stdin.end()
    } catch (stdinError) {
      if (stdinError && stdinError.code !== 'EPIPE') {
        // Best-effort shutdown when lock holder already exited.
      }
    }
    const waitClose = (ms) => new Promise((resolveDone) => {
      const timer = setTimeout(() => resolveDone(false), ms)
      closePromise.then(() => { clearTimeout(timer); resolveDone(true) })
    })
    if (await waitClose(2_000)) return
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM')
      } catch (killError) {
        if (killError?.code !== 'ESRCH') throw killError
      }
    }
    if (await waitClose(1_000)) return
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL')
      } catch (killError) {
        if (killError?.code !== 'ESRCH') throw killError
      }
    }
    await closePromise
  }

  let startupTimer
  try {
    await new Promise((resolveLocked, rejectLocked) => {
      let stdoutBuf = ''
      let settled = false
      const finish = (ok, err) => {
        if (settled) return
        settled = true
        clearTimeout(startupTimer)
        if (ok) resolveLocked()
        else rejectLocked(err)
      }
      startupTimer = setTimeout(() => {
        finish(false, new Error(`获取同步队列锁超时: ${lockPath}`))
      }, Math.max(5_000, clampedMs + 5_000))
      child.stdout.on('data', (chunk) => {
        if (stdoutBuf.length < 4096) stdoutBuf += chunk.toString('utf8').slice(0, 4096 - stdoutBuf.length)
        if (stdoutBuf.includes('LOCKED')) finish(true)
      })
      child.once('error', (error) => {
        finish(false, new Error(`同步队列锁启动失败: ${error?.message || String(error)}`))
      })
      child.once('close', (code) => {
        const trimmedErr = stderrText.trim()
        if (code === 11 && trimmedErr === 'BUSY') {
          finish(false, new Error(`获取同步队列锁超时: ${lockPath}`))
        } else {
          finish(false, new Error(`同步队列锁失败 (exit=${String(code)}): ${trimmedErr.slice(0, 240)}`))
        }
      })
    })
  } catch (startupError) {
    await stopChild()
    throw startupError
  }

  try {
    return await fn()
  } finally {
    await stopChild()
  }
}

function readQueueState(devHome) {
  const queuePath = devSyncQueuePath(devHome)
  const probe = lstatOptional(queuePath)
  if (!probe.exists) return { schemaVersion: 1, entries: [] }
  if (probe.error || !probe.stat || probe.stat.isSymbolicLink() || !probe.stat.isFile() || probe.stat.size > MAX_QUEUE_BYTES) {
    throw new Error(`同步队列文件状态不安全或体积超限: ${queuePath}`)
  }
  const fd = openSync(queuePath, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_QUEUE_BYTES) {
      throw new Error(`同步队列文件状态异常: ${queuePath}`)
    }
    const buf = Buffer.alloc(info.size)
    let offset = 0
    while (offset < info.size) {
      const read = readSync(fd, buf, offset, info.size - offset, null)
      if (read === 0) break
      offset += read
    }
    const parsed = JSON.parse(buf.subarray(0, offset).toString('utf8') || '{"schemaVersion":1,"entries":[]}')
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries)) {
      throw new Error(`同步队列文件结构无效: ${queuePath}`)
    }
    return { schemaVersion: 1, entries: parsed.entries }
  } finally {
    closeSync(fd)
  }
}

function writeQueueState(devHome, state, nowMs) {
  const queuePath = devSyncQueuePath(devHome)
  const active = []
  const finished = []
  for (const entry of state.entries) {
    if (entry.status === 'pending' || entry.status === 'running') {
      active.push(entry)
    } else {
      const doneMs = Date.parse(entry.finishedAt || entry.enqueuedAt || '')
      if (!Number.isFinite(doneMs) || nowMs - doneMs <= FINISHED_TTL_MS) {
        finished.push(entry)
      }
    }
  }
  const trimmedFinished = finished.slice(-MAX_RETAINED_FINISHED)
  const payload = `${JSON.stringify({ schemaVersion: 1, entries: [...trimmedFinished, ...active] }, null, 2)}\n`
  const tmpPath = `${queuePath}.${process.pid}-${randomUUID().slice(0, 8)}.tmp`
  const fd = openSync(
    tmpPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  )
  try {
    writeSync(fd, payload)
  } finally {
    closeSync(fd)
  }
  try {
    renameSync(tmpPath, queuePath)
  } catch (error) {
    try { rmSync(tmpPath, { force: true }) } catch {}
    throw error
  }
}

function defaultResolveTargetSha({ repoRoot }) {
  const fetchRes = spawnSync('git', ['-C', repoRoot, 'fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main'], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  if (fetchRes.status !== 0) {
    throw new Error(`无法拉取最新 origin/main: ${(fetchRes.stderr || fetchRes.stdout || '').trim().slice(0, 240)}`)
  }
  const rev = spawnSync('git', ['-C', repoRoot, 'rev-parse', '--verify', 'refs/remotes/origin/main^{commit}'], {
    encoding: 'utf8',
    timeout: 5_000,
  })
  if (rev.status !== 0) {
    throw new Error('无法解析 origin/main 提交')
  }
  return rev.stdout.trim()
}

function defaultCheckSyncCoverage({ targetSha, plugins, fullScope, devHome, repoRoot, env }) {
  if (!targetSha || !/^[0-9a-f]{40}$/.test(targetSha)) return { covered: false }
  const resolvedProfile = resolveActiveDevProfileDir({ devHome, env })
  if (!resolvedProfile.ok) return { covered: false, reason: resolvedProfile.detail }
  const profileDir = resolvedProfile.profileDir
  const requested = fullScope ? [...DEFAULT_PLUGINS] : plugins
  const payload = {
    repoRoot,
    sourceSha: targetSha,
    allowUnmerged: false,
    profiles: [{
      profile: profileDir,
      releaseChannel: 'development',
      plugins: requested,
      fullScope: Boolean(fullScope),
    }],
  }
  const res = spawnSync(resolveDefaultPythonBin(), [PROFILE_LOCK_SCRIPT, 'check-sync-source'], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 10_000,
  })
  if (res.status !== 0) return { covered: false }
  try {
    const parsed = JSON.parse(res.stdout.trim() || '{}')
    return { covered: parsed.covered === true, reason: parsed.reason }
  } catch {
    return { covered: false }
  }
}

export function buildIsolatedSyncInvocation({ plugins = [], fullScope = true, force = false, inheritedLeaseId, devHome, env = process.env, waitMs = DEFAULT_WAIT_MS } = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  if (isProdHomePath(targetHome, env)) {
    return { ok: false, error: 'refusing-prod-target' }
  }
  const childEnv = { ...env }
  for (const key of STRIPPED_SYNC_ENV_VARS) {
    delete childEnv[key]
  }
  const effectiveWaitMs = Number.isFinite(waitMs) && waitMs >= 0 ? waitMs : DEFAULT_WAIT_MS
  const isDefaultDev = canonicalPath(targetHome) === canonicalPath(defaultDevHomeDir(childEnv))
  const args = effectiveWaitMs === 0
    ? [SYNC_SCRIPT, '--isolated', '--no-wait']
    : [SYNC_SCRIPT, '--isolated', '--wait', String(Math.max(1, Math.ceil(effectiveWaitMs / 1000)))]
  if (isDefaultDev) {
    args.push('--dev')
    if (inheritedLeaseId) childEnv[RUNTIME_LEASE_ENV_VAR] = inheritedLeaseId
  } else {
    args.push(`--target=${targetHome}`)
    delete childEnv[RUNTIME_LEASE_ENV_VAR]
  }
  if (force) args.push('--force')
  if (!fullScope && plugins.length > 0) args.push(...plugins)
  return { ok: true, args, env: childEnv }
}

function defaultRunIsolatedSync(opts) {
  const invocation = buildIsolatedSyncInvocation(opts)
  if (!invocation.ok) {
    return { ok: false, error: invocation.error }
  }
  const res = spawnSync('bash', invocation.args, {
    env: invocation.env,
    stdio: 'inherit',
  })
  if (res.status !== 0) {
    return { ok: false, error: `sync-to-app.sh --isolated exited with code ${String(res.status)}` }
  }
  return { ok: true, syncAction: 'materialized' }
}

function defaultRunConditionalRestart({ plugins, force, inheritedLeaseId, devHome, env, waitMs }) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  if (canonicalPath(targetHome) !== canonicalPath(defaultDevHomeDir(env))) {
    return {
      ok: true,
      status: 'skipped-custom-home',
      detail: '自定义 --home 不触发全局 OmniMux Dev 重启',
    }
  }
  const res = restartDesktopApp('dev', {
    devHome: targetHome,
    env,
    plugins,
    force,
    inheritedLeaseId,
    waitLockMs: waitMs,
  })
  if (!res.ok) {
    return { ok: false, status: res.status, error: res.detail || res.status }
  }
  return { ok: true, status: res.status, detail: res.detail }
}

export function normalizePlugins(plugins) {
  if (!Array.isArray(plugins)) return []
  const cleaned = []
  for (const raw of plugins) {
    const item = String(raw || '').trim()
    if (!item) continue
    if (
      item.startsWith('-')
      || item.includes('..')
      || item.includes('\\')
      || item.split('/').some((seg) => !seg || seg === '.' || seg === '..')
      || !SAFE_PLUGIN_NAME_RE.test(item)
    ) {
      throw new Error(`无效插件名: ${item}`)
    }
    cleaned.push(item)
  }
  return [...new Set(cleaned)].sort()
}

export async function runCoalescedDevSync(options = {}) {
  const env = options.env ?? process.env
  const devHome = options.devHome ?? defaultDevHomeDir(env)
  if (isProdHomePath(devHome, env)) {
    throw new Error('dev-sync-queue 禁止指向正式版目录 (~/.omnimux)')
  }
  const repoRoot = options.repoRoot ?? resolve(SCRIPTS_DIR, '../..')
  const normalizedPlugins = normalizePlugins(options.plugins)
  const fullScope = normalizedPlugins.length === 0
  const force = Boolean(options.force)
  const noRestart = Boolean(options.noRestart)
  const debounceMs = Number.isFinite(options.debounceMs) && options.debounceMs >= 0 ? options.debounceMs : DEFAULT_DEBOUNCE_MS
  const waitMs = Number.isFinite(options.waitMs) && options.waitMs >= 0 ? options.waitMs : DEFAULT_WAIT_MS
  const queueLockTimeoutMs = Number.isFinite(options.queueLockTimeoutMs) && options.queueLockTimeoutMs >= 0
    ? options.queueLockTimeoutMs
    : DEFAULT_QUEUE_LOCK_TIMEOUT_MS
  const pollMs = Number.isFinite(options.pollMs) && options.pollMs > 0 ? options.pollMs : 250
  const sleep = options.sleep ?? defaultAsyncSleep
  const now = options.now ?? Date.now
  const isAlive = options.isAlive ?? isProcessAlive
  const onWait = options.onWait
  const requester = String(options.requester || `pid:${process.pid}`).slice(0, 80)

  const resolveTargetSha = options.resolveTargetSha ?? defaultResolveTargetSha
  const checkSyncCoverage = options.checkSyncCoverage ?? defaultCheckSyncCoverage
  const runIsolatedSync = options.runIsolatedSync ?? defaultRunIsolatedSync
  const runConditionalRestart = options.runConditionalRestart ?? defaultRunConditionalRestart

  const requestedSha = await resolveTargetSha({ repoRoot, devHome })
  const requestId = randomUUID()
  const entry = {
    id: requestId,
    requestedSha,
    plugins: normalizedPlugins,
    fullScope,
    force,
    noRestart,
    requester,
    pid: process.pid,
    enqueuedAt: new Date(now()).toISOString(),
    status: 'pending',
  }

  await withQueueFileLock(devHome, async () => {
    const state = readQueueState(devHome)
    state.entries.push(entry)
    writeQueueState(devHome, state, now())
  }, queueLockTimeoutMs)

  const markCancelled = async (reason) => {
    await withQueueFileLock(devHome, async () => {
      const state = readQueueState(devHome)
      const mine = state.entries.find((item) => item.id === requestId)
      if (!mine || mine.status !== 'pending') return
      mine.status = 'cancelled'
      mine.error = reason
      mine.finishedAt = new Date(now()).toISOString()
      writeQueueState(devHome, state, now())
    }, queueLockTimeoutMs)
  }

  const deadline = now() + waitMs
  let lastLogAt = 0
  for (;;) {
    // Check whether our request was already completed or failed by another Leader.
    const selfState = await withQueueFileLock(devHome, async () => {
      const state = readQueueState(devHome)
      let mutated = false
      for (const item of state.entries) {
        if (item.status === 'running' && Number.isSafeInteger(item.leaderPid) && !isAlive(item.leaderPid)) {
          item.status = 'pending'
          delete item.leaderPid
          delete item.batchId
          delete item.startedAt
          mutated = true
        }
      }
      if (mutated) writeQueueState(devHome, state, now())
      const mine = state.entries.find((item) => item.id === requestId)
      return mine ? { ...mine } : null
    }, queueLockTimeoutMs)

    if (!selfState) {
      return { ok: false, role: 'unknown', error: 'queue-entry-missing' }
    }
    if (selfState.status === 'completed') {
      return {
        ok: true,
        role: 'follower',
        coalesced: selfState.syncAction !== 'skipped-already-covered',
        batchId: selfState.batchId ?? null,
        landedSha: selfState.landedSha ?? requestedSha,
        syncAction: selfState.syncAction ?? 'materialized',
        restartStatus: selfState.restartStatus ?? null,
      }
    }
    if (selfState.status === 'failed') {
      return {
        ok: false,
        role: 'follower',
        batchId: selfState.batchId ?? null,
        error: selfState.error || 'batch-failed',
      }
    }

    // Attempt to become Leader for the next batch.
    const leaseHandle = await acquireDevRuntimeLeaseAsync({
      operation: 'sync',
      owner: `dev-sync-queue:${requester}`,
      devHome,
      env,
      waitMs: 0,
      isAlive,
      now,
      inspectUpgradeLock: options.inspectUpgradeLock,
      inspectMaterializeLock: options.inspectMaterializeLock,
    })

    if (leaseHandle.acquired) {
      try {
        if (debounceMs > 0) {
          let remainingDebounce = debounceMs
          while (remainingDebounce > 0) {
            const chunk = Math.min(250, remainingDebounce)
            await sleep(chunk)
            remainingDebounce -= chunk
          }
        }

        const batchId = randomUUID()
        const claimed = await withQueueFileLock(devHome, async () => {
          const state = readQueueState(devHome)
          const claimedList = []
          for (const item of state.entries) {
            if (item.status === 'pending') {
              item.status = 'running'
              item.batchId = batchId
              item.leaderPid = process.pid
              item.startedAt = new Date(now()).toISOString()
              claimedList.push({ ...item })
            }
          }
          writeQueueState(devHome, state, now())
          return claimedList
        }, queueLockTimeoutMs)

        if (claimed.length === 0) {
          continue
        }

        const batchFullScope = claimed.some((item) => item.fullScope)
        let mergedPlugins = []
        const batchForce = claimed.some((item) => item.force)
        const batchNeedsRestart = claimed.some((item) => !item.noRestart)

        let batchSha = null
        let syncRes
        let restartRes = { ok: true, status: 'skipped-no-restart' }
        let batchError = null
        let syncAction = 'materialized'

        try {
          mergedPlugins = batchFullScope
            ? []
            : normalizePlugins(claimed.flatMap((item) => item.plugins || []))
          batchSha = await resolveTargetSha({ repoRoot, devHome })
          const alreadyCovered = !batchForce
            ? checkSyncCoverage({
              targetSha: batchSha,
              plugins: mergedPlugins,
              fullScope: batchFullScope,
              devHome,
              repoRoot,
              env,
            })
            : { covered: false }

          if (alreadyCovered?.covered === true) {
            syncRes = { ok: true, syncAction: 'skipped-already-covered' }
            syncAction = 'skipped-already-covered'
          } else {
            syncRes = await runIsolatedSync({
              batchSha,
              plugins: mergedPlugins,
              fullScope: batchFullScope,
              force: batchForce,
              inheritedLeaseId: leaseHandle.lease.leaseId,
              devHome,
              env,
              repoRoot,
              waitMs,
            })
            syncAction = syncRes?.syncAction || 'materialized'
          }

          if (!syncRes?.ok) {
            batchError = syncRes?.error || 'isolated-sync-failed'
          } else if (batchNeedsRestart) {
            restartRes = await runConditionalRestart({
              plugins: mergedPlugins,
              force: batchForce,
              inheritedLeaseId: leaseHandle.lease.leaseId,
              devHome,
              env,
              waitMs,
            })
            if (!restartRes?.ok) {
              batchError = restartRes?.error || restartRes?.status || 'conditional-restart-failed'
            }
          }
        } catch (error) {
          batchError = error?.message || String(error)
        }

        const finishedAt = new Date(now()).toISOString()
        await withQueueFileLock(devHome, async () => {
          const state = readQueueState(devHome)
          const claimedIds = new Set(claimed.map((item) => item.id))
          for (const item of state.entries) {
            if (!claimedIds.has(item.id)) continue
            item.status = batchError ? 'failed' : 'completed'
            item.batchId = batchId
            item.landedSha = batchSha
            item.syncAction = syncAction
            item.restartStatus = restartRes?.status ?? null
            if (batchError) item.error = batchError
            item.finishedAt = finishedAt
          }
          writeQueueState(devHome, state, now())
        }, queueLockTimeoutMs)

        if (batchError) {
          return {
            ok: false,
            role: 'leader',
            batchId,
            mergedPlugins,
            fullScope: batchFullScope,
            coalescedCount: claimed.length,
            error: batchError,
          }
        }
        return {
          ok: true,
          role: 'leader',
          coalesced: claimed.length > 1,
          coalescedCount: claimed.length,
          batchId,
          landedSha: batchSha,
          mergedPlugins,
          fullScope: batchFullScope,
          syncAction,
          restartStatus: restartRes?.status ?? null,
        }
      } finally {
        leaseHandle.release()
      }
    }

    if (UNSAFE_OR_INVALID_REASONS.has(leaseHandle.reason)) {
      try {
        await markCancelled(leaseHandle.reason)
      } catch (cancelError) {
        if (cancelError) {
          // Preserve the original unsafe/invalid lease error.
        }
      }
      return {
        ok: false,
        role: 'follower',
        error: leaseHandle.reason,
        detail: leaseHandle.detail,
      }
    }
    const remaining = deadline - now()
    if (remaining <= 0) {
      await markCancelled('queue-wait-timeout')
      return {
        ok: false,
        role: 'follower',
        error: 'queue-wait-timeout',
        detail: leaseHandle.detail || '等待共享 Dev 同步批次超时',
      }
    }
    if (onWait && (lastLogAt === 0 || now() - lastLogAt >= WAIT_LOG_INTERVAL_MS)) {
      onWait(leaseHandle, remaining)
      lastLogAt = now()
    }
    await sleep(Math.min(pollMs, Math.max(0, remaining)))
  }
}

function parseCliArgs(argv) {
  let force = false
  let noRestart = false
  const envDebounceRaw = process.env.OMNIMUX_SYNC_DEBOUNCE_MS
  const envDebounce = envDebounceRaw !== undefined && envDebounceRaw !== ''
    ? parseStrictNonNegNumber(envDebounceRaw)
    : null
  let debounceMs = envDebounce !== null ? envDebounce : DEFAULT_DEBOUNCE_MS
  let waitSeconds = DEFAULT_WAIT_MS / 1000
  let devHome
  let requester
  const plugins = []

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv.at(i)
    if (token === '--force') { force = true; continue }
    if (token === '--no-restart') { noRestart = true; continue }
    if (token === '--no-wait') { waitSeconds = 0; continue }
    if (token === '--debounce-ms') {
      const next = parseStrictNonNegNumber(argv.at(i + 1))
      if (next === null) throw new Error('--debounce-ms 必须为非负数字')
      debounceMs = next
      i += 1
      continue
    }
    if (token.startsWith('--debounce-ms=')) {
      const parsed = parseStrictNonNegNumber(token.slice('--debounce-ms='.length))
      if (parsed === null) throw new Error(`无效 --debounce-ms: ${token}`)
      debounceMs = parsed
      continue
    }
    if (token === '--wait') {
      const next = argv.at(i + 1)
      if (next !== undefined && !next.startsWith('-')) {
        const parsed = parseStrictNonNegNumber(next)
        if (parsed === null) throw new Error(`无效 --wait 秒数: ${next}`)
        waitSeconds = parsed
        i += 1
      } else {
        waitSeconds = DEFAULT_WAIT_MS / 1000
      }
      continue
    }
    if (token.startsWith('--wait=')) {
      const parsed = parseStrictNonNegNumber(token.slice('--wait='.length))
      if (parsed === null) throw new Error(`无效 --wait: ${token}`)
      waitSeconds = parsed
      continue
    }
    if (token === '--home') {
      devHome = argv.at(i + 1)
      if (!devHome) throw new Error('--home 缺少目录参数')
      i += 1
      continue
    }
    if (token === '--requester') {
      requester = argv.at(i + 1)
      if (!requester) throw new Error('--requester 缺少参数')
      i += 1
      continue
    }
    if (token === '-h' || token === '--help') {
      return { help: true }
    }
    if (token.startsWith('-')) {
      throw new Error(`未知参数: ${token}`)
    }
    plugins.push(token)
  }
  return { help: false, plugins, force, noRestart, debounceMs, waitMs: waitSeconds * 1000, devHome, requester }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const cli = parseCliArgs(process.argv.slice(2))
    if (cli.help) {
      process.stdout.write(
        'Usage: dev-sync-queue.mjs [plugin...] [--force] [--no-restart] [--debounce-ms <ms>] [--wait [sec]] [--home <dev-home>] [--requester <name>]\n',
      )
      process.exit(0)
    }
    const result = await runCoalescedDevSync({
      ...cli,
      onWait: (busy, remaining) => {
        process.stderr.write(`⏳ 等待共享 Dev 同步批次/租约释放（剩余上限 ${Math.ceil(remaining / 1000)}s）：${busy.detail || busy.reason}\n`)
      },
    })
    if (!result.ok) {
      process.stderr.write(`✗ 共享 Dev 合并同步失败 (${result.role}): ${result.error}${result.detail ? ` — ${result.detail}` : ''}\n`)
      process.exit(1)
    }
    const modeLabel = result.role === 'leader'
      ? `Leader 合并执行 ${result.coalescedCount} 项请求`
      : result.coalesced
        ? 'Follower 已被同期批次合并覆盖'
        : 'Follower 检测到目标已覆盖'
    process.stdout.write(
      `✓ [${modeLabel}] sha=${String(result.landedSha || '').slice(0, 12)} sync=${result.syncAction} restart=${result.restartStatus || 'n/a'}\n`,
    )
    process.exit(0)
  } catch (error) {
    process.stderr.write(`✗ dev-sync-queue: ${error?.message || String(error)}\n`)
    process.exit(2)
  }
}
