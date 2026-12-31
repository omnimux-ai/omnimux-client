#!/usr/bin/env node
/**
 * scripts/app-restart.mjs
 *
 * Verified restart for the desktop apps (Dev / Prod), shared by the manual
 * `omnimux.mjs restart` command. The flow never force-kills anything:
 *
 *   1. inspect main processes by the exact app-bundle executable path
 *      (an inspection failure is reported, never treated as "not running");
 *   2. more than one instance → refuse (`shared-instance`);
 *   3. none → launch with the sanitized environment and confirm a main process;
 *   4. one → ask the app to quit via AppleScript (bounded), poll until it exits
 *      (`quit-timeout` when it does not), then launch and confirm the new PID.
 *
 * Runner, launcher and sleep are injectable so tests never touch a real app.
 */
import { spawnSync } from 'node:child_process'
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultDevHomeDir } from './dev-upgrade-lock.mjs'
import { acquireDevRuntimeLease, resolveActiveDevProfileDir } from './dev-runtime-lease.mjs'
import { inspectMaterializedPlugin, readRuntimeHealthManifest, verifyHealthProcessLiveness } from './dev-smoke.mjs'
import { isDesktopMainProcessCommand, launchApp, sanitizedDesktopLaunchEnv } from './dev-launch-env.mjs'

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url))
const RELOAD_SCRIPT = join(SCRIPTS_DIR, 'reload-dev-app.mjs')
const MAX_PROFILE_MANIFEST_BYTES = 256 * 1024
const SAFE_PACKAGE_NAME_RE = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/iu
const SHARED_UI_KIT_NAMES = Object.freeze(['@omnimux/dsh-ui-kit', 'dsh-ui-kit'])

export const DESKTOP_APPS = Object.freeze({
  dev: Object.freeze({ name: 'OmniMux Dev', bundle: '/Applications/OmniMux Dev.app' }),
  prod: Object.freeze({ name: 'OmniMux', bundle: '/Applications/OmniMux.app' }),
})

const RUN_TIMEOUT_MS = 5_000

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs?: number }} [options]
 * @returns {{ status: number, stdout: string, stderr: string, timedOut: boolean }}
 */
function defaultRun(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: options.timeoutMs ?? RUN_TIMEOUT_MS,
  })
  return {
    status: result.status ?? 1,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    timedOut: result.error?.code === 'ETIMEDOUT',
  }
}

/**
 * Synchronous sleep: the restart command is a short CLI and every wait loop is
 * bounded by `waitMs`. Tests inject a no-op.
 * @param {number} ms
 */
function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/**
 * Strict process inspection. `pgrep` exit 1 means "no match"; any other
 * failure and a failing `ps` are inspection errors, not "not running".
 * @param {(command: string, args: string[], options?: { timeoutMs?: number }) => { status: number, stdout: string, stderr?: string }} run
 * @param {string} bundle
 * @returns {{ status: 'ok', pids: string[] } | { status: 'inspect-failed', detail: string }}
 */
export function inspectMainPids(run, bundle) {
  const executable = `${bundle}/Contents/MacOS/OmniMux`
  const listed = run('pgrep', ['-f', executable])
  if (listed.status === 1) return { status: 'ok', pids: [] }
  if (listed.status !== 0) {
    return { status: 'inspect-failed', detail: `pgrep 退出码 ${listed.status}` }
  }
  const pids = []
  for (const pid of listed.stdout.split('\n').map((row) => row.trim()).filter(Boolean)) {
    const inspected = run('ps', ['-p', pid, '-o', 'command='])
    if (inspected.status !== 0) {
      return { status: 'inspect-failed', detail: `ps -p ${pid} 退出码 ${inspected.status}` }
    }
    const command = inspected.stdout.trim()
    if (!isDesktopMainProcessCommand(command, executable)) continue
    pids.push(pid)
  }
  return { status: 'ok', pids }
}

/**
 * @param {(command: string, args: string[], options?: { timeoutMs?: number }) => { status: number, stdout: string, stderr?: string }} run
 * @param {string} bundle
 * @returns {string[]}
 */
export function listMainPids(run, bundle) {
  const inspected = inspectMainPids(run, bundle)
  if (inspected.status !== 'ok') throw new Error(inspected.detail)
  return inspected.pids
}

/**
 * Poll the process table until `done(pids)` or the bounded wait expires.
 * @param {(command: string, args: string[], options?: { timeoutMs?: number }) => { status: number, stdout: string, stderr?: string }} run
 * @param {string} bundle
 * @param {(pids: string[]) => boolean} done
 * @param {{ waitMs: number, pollMs: number, sleep: (ms: number) => void }} wait
 */
function pollPids(run, bundle, done, wait) {
  const deadline = Date.now() + wait.waitMs
  let inspected = inspectMainPids(run, bundle)
  while (inspected.status === 'ok' && !done(inspected.pids) && Date.now() < deadline) {
    wait.sleep(wait.pollMs)
    inspected = inspectMainPids(run, bundle)
  }
  return inspected
}

function readProfileDeclaredPlugins(profileDir) {
  const pkgPath = join(profileDir, 'package.json')
  let fd
  try {
    fd = openSync(pkgPath, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (error?.code === 'ENOENT') return { ok: true, missing: true, names: [] }
    return { ok: false }
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_PROFILE_MANIFEST_BYTES) return { ok: false }
    const buf = Buffer.alloc(MAX_PROFILE_MANIFEST_BYTES + 1)
    let offset = 0
    while (offset < buf.length) {
      const read = readSync(fd, buf, offset, buf.length - offset, null)
      if (read === 0) break
      offset += read
    }
    if (offset > MAX_PROFILE_MANIFEST_BYTES) return { ok: false }
    let parsed
    try {
      parsed = JSON.parse(buf.subarray(0, offset).toString('utf8').replace(/^\uFEFF/u, ''))
    } catch {
      return { ok: false }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false }
    const names = new Set()
    const bundles = parsed?.dsh?.profile?.bundles
    if (Array.isArray(bundles)) {
      for (const bundle of bundles) {
        if (typeof bundle === 'string' && SAFE_PACKAGE_NAME_RE.test(bundle)) names.add(bundle)
      }
    }
    for (const depMap of [parsed.dependencies, parsed.optionalDependencies]) {
      if (!depMap || typeof depMap !== 'object' || Array.isArray(depMap)) continue
      for (const name of Object.keys(depMap)) {
        if ((name === 'omnimux' || name.startsWith('omnimux-')) && SAFE_PACKAGE_NAME_RE.test(name)) {
          names.add(name)
        }
      }
    }
    return { ok: true, missing: false, names: [...names].sort() }
  } finally {
    closeSync(fd)
  }
}

/**
 * Compare running Dev `runtime-health.json` plugin fingerprints against disk.
 * Returns `{ action: 'skip' | 'reload-client' | 'restart', reason, hostChanged, clientChanged }`.
 */
export function evaluateDevRestartNeed({
  devHome,
  env = process.env,
  healthFile,
  profilePlugins,
  plugins = [],
  readHealthManifest = readRuntimeHealthManifest,
  inspectPlugin = inspectMaterializedPlugin,
  verifyHealthProcess = verifyHealthProcessLiveness,
  readProfilePlugins = readProfileDeclaredPlugins,
  mainPid,
} = {}) {
  const targetHome = devHome ?? defaultDevHomeDir(env)
  const resolvedHealth = healthFile ?? join(targetHome, 'runtime-health.json')
  const readRes = readHealthManifest(resolvedHealth)
  if (!readRes || readRes.status !== 'ok' || !readRes.manifest) {
    return { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] }
  }
  const manifest = readRes.manifest
  const startEpoch = Number.isFinite(manifest.processStartEpochSec) && manifest.processStartEpochSec > 0
    ? manifest.processStartEpochSec
    : null
  const bootErrorsInvalid = manifest.bootErrorCount !== undefined
    && (!Number.isInteger(manifest.bootErrorCount) || manifest.bootErrorCount !== 0)
  if (
    manifest.status !== 'ready'
    || (manifest.hostPhase !== undefined && manifest.hostPhase !== 'ready')
    || (manifest.releaseChannel !== undefined && manifest.releaseChannel !== 'development')
    || manifest.rendererHealthy === false
    || manifest.safeMode === true
    || manifest.recoveryMode === true
    || bootErrorsInvalid
    || startEpoch === null
    || (mainPid !== undefined && Number(manifest.pid) !== Number(mainPid))
  ) {
    return { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] }
  }
  const liveness = verifyHealthProcess(manifest)
  if (!liveness || liveness.alive !== true) {
    return { action: 'restart', reason: 'health-unconfirmed', hostChanged: [], clientChanged: [] }
  }

  let resolvedProfileDir
  let resolvedPluginsDir
  if (profilePlugins) {
    resolvedPluginsDir = profilePlugins
    resolvedProfileDir = dirname(profilePlugins)
  } else {
    const resolved = resolveActiveDevProfileDir({ devHome: targetHome, env })
    if (!resolved.ok) {
      return { action: 'restart', reason: 'profile-unconfirmed', hostChanged: [], clientChanged: [] }
    }
    if (typeof manifest.profile === 'string' && manifest.profile && manifest.profile !== resolved.profileName) {
      return { action: 'restart', reason: 'profile-switched', hostChanged: [], clientChanged: [] }
    }
    resolvedProfileDir = resolved.profileDir
    resolvedPluginsDir = join(resolvedProfileDir, 'node_modules')
  }

  const manifestPlugins = new Map(
    (Array.isArray(manifest.plugins) ? manifest.plugins : [])
      .filter((entry) => entry && typeof entry.name === 'string')
      .map((entry) => [entry.name, entry]),
  )
  const requested = Array.isArray(plugins)
    ? plugins.map((name) => String(name || '').trim()).filter(Boolean)
    : []
  const targetSet = new Set([...manifestPlugins.keys(), ...requested])
  const diskDeclared = readProfilePlugins(resolvedProfileDir)
  if (!diskDeclared || !diskDeclared.ok) {
    return { action: 'restart', reason: 'profile-unconfirmed', hostChanged: [], clientChanged: [] }
  }
  for (const name of diskDeclared.names) {
    targetSet.add(name)
  }
  const targets = [...targetSet]
  if (targets.length === 0) {
    return { action: 'restart', reason: 'no-plugin-manifest', hostChanged: [], clientChanged: [] }
  }

  const hostChangedSet = new Set()
  const clientChanged = []

  // Shared UI kit changes can affect host/client contracts outside individual plugin entry hashes.
  const snapshotPluginsDir = join(resolvedProfileDir, '.materialize-snapshots', 'plugins')
  for (const kitName of SHARED_UI_KIT_NAMES) {
    const kit = inspectPlugin(kitName, resolvedPluginsDir)
    if (kit && kit.mtimeSec !== null && kit.mtimeSec > startEpoch) {
      hostChangedSet.add(kitName)
    }
  }
  const snapshotKit = inspectPlugin('dsh-ui-kit', snapshotPluginsDir)
  if (snapshotKit && snapshotKit.mtimeSec !== null && snapshotKit.mtimeSec > startEpoch) {
    hostChangedSet.add('dsh-ui-kit')
  }

  for (const name of targets) {
    const loaded = manifestPlugins.get(name)
    const disk = inspectPlugin(name, resolvedPluginsDir)
    if (!loaded || !disk) {
      hostChangedSet.add(name)
      continue
    }
    if ((disk.version ?? null) !== (loaded.version ?? null)) {
      hostChangedSet.add(name)
      continue
    }
    if (!disk.entrySha256 || !loaded.entrySha256 || disk.entrySha256 !== loaded.entrySha256) {
      hostChangedSet.add(name)
      continue
    }
    const hostMtime = disk.hostMtimeSec !== undefined ? disk.hostMtimeSec : disk.mtimeSec
    if (hostMtime !== null && hostMtime !== undefined && hostMtime > startEpoch) {
      hostChangedSet.add(name)
      continue
    }
    const diskClient = disk.clientSha256 ?? null
    const loadedClient = loaded.clientSha256 ?? null
    if (diskClient !== loadedClient) {
      const hostProvenClean = disk.hostMtimeSec !== undefined && disk.hostMtimeSec !== null && disk.hostMtimeSec <= startEpoch
      if (!hostProvenClean) {
        hostChangedSet.add(name)
        continue
      }
      clientChanged.push(name)
      continue
    }
    if (disk.mtimeSec !== null && disk.mtimeSec !== undefined && disk.mtimeSec > startEpoch) {
      hostChangedSet.add(name)
    }
  }

  const hostChanged = [...hostChangedSet]
  if (hostChanged.length > 0) {
    return { action: 'restart', reason: 'host-changed', hostChanged, clientChanged }
  }
  if (clientChanged.length > 0) {
    return { action: 'reload-client', reason: 'client-only-changed', hostChanged: [], clientChanged }
  }
  return { action: 'skip', reason: 'up-to-date', hostChanged: [], clientChanged: [] }
}

function defaultReloadClientSync(inheritedLeaseId) {
  const childEnv = { ...process.env }
  if (inheritedLeaseId) childEnv.OMNIMUX_DEV_RUNTIME_LEASE_ID = inheritedLeaseId
  const result = spawnSync(process.execPath, [RELOAD_SCRIPT], {
    encoding: 'utf8',
    timeout: 10_000,
    env: childEnv,
  })
  const text = `${String(result.stdout || '')}\n${String(result.stderr || '')}`
  if (result.status === 0 && /已通知本地 Dev 桌面应用完成界面刷新/u.test(text)) {
    return { reloaded: true }
  }
  return { reloaded: false, reason: 'cdp-reload-unavailable' }
}

/**
 * @typedef {{
 *   run?: (command: string, args: string[], options?: { timeoutMs?: number }) => { status: number, stdout: string, stderr?: string, timedOut?: boolean },
 *   launch?: (name: string) => { status: number | null },
 *   sleep?: (ms: number) => void,
 *   waitMs?: number,
 *   launchWaitMs?: number,
 *   pollMs?: number,
 *   devHome?: string,
 *   env?: NodeJS.ProcessEnv,
 *   waitLockMs?: number,
 *   waitLockPollMs?: number,
 *   inheritedLeaseId?: string,
 *   force?: boolean,
 *   plugins?: string[],
 *   healthFile?: string,
 *   profilePlugins?: string,
 *   readHealthManifest?: Function,
 *   inspectMaterializedPlugin?: Function,
 *   verifyHealthProcess?: Function,
 *   readProfilePlugins?: Function,
 *   evaluateRestartNeed?: Function,
 *   reloadClient?: (opts: { inheritedLeaseId?: string, changedClientPlugins: string[] }) => { reloaded: boolean, reason?: string },
 *   noRestartFallbackOnReloadUnavailable?: boolean,
 *   inspectUpgradeLock?: () => { busy: boolean, reason?: string, detail?: string },
 *   inspectMaterializeLock?: () => { busy: boolean, reason?: string, detail?: string },
 * }} RestartDeps
 */

/**
 * Restart one desktop app in a verified, non-destructive way.
 * For `dev`, acquires the shared Dev runtime lease (honoring `operation.lock`
 * and `.materialize.lock`) and uses fingerprint-driven conditional restart
 * unless `deps.force === true`.
 *
 * @param {'dev' | 'prod'} target
 * @param {RestartDeps} [deps]
 * @returns {{ ok: boolean, status: string, detail?: string, pid?: string, changedClientPlugins?: string[], hostChanged?: string[] }}
 */
export function restartDesktopApp(target, deps = {}) {
  const app = DESKTOP_APPS[target]
  if (!app) return { ok: false, status: 'invalid-target', detail: `unknown target: ${String(target)}` }

  let leaseHandle = null
  if (target === 'dev') {
    const waitLockMs = Number.isFinite(deps.waitLockMs) && deps.waitLockMs > 0 ? deps.waitLockMs : 0
    leaseHandle = acquireDevRuntimeLease({
      operation: 'restart',
      owner: 'app-restart',
      devHome: deps.devHome,
      waitMs: waitLockMs,
      pollMs: deps.waitLockPollMs,
      sleep: deps.sleep,
      inheritedLeaseId: deps.inheritedLeaseId,
      inspectUpgradeLock: deps.inspectUpgradeLock,
      inspectMaterializeLock: deps.inspectMaterializeLock,
    })
    if (!leaseHandle.acquired) {
      const isUpgrade = leaseHandle.reason === 'upgrade-lock'
        || leaseHandle.reason === 'unsafe-lock'
        || leaseHandle.reason === 'invalid-lock'
      return {
        ok: false,
        status: isUpgrade ? 'dev-upgrade-in-progress' : 'dev-lease-busy',
        detail: leaseHandle.detail,
      }
    }
  }

  try {
    const run = deps.run ?? defaultRun
    const launch = deps.launch ?? launchApp
    const sleep = deps.sleep ?? defaultSleep
    const waitMs = deps.waitMs ?? 20_000
    const launchWaitMs = deps.launchWaitMs ?? 5_000
    const pollMs = deps.pollMs ?? 500

    const inspectFailure = (inspected) => (
      inspected.status === 'ok'
        ? null
        : { ok: false, status: 'inspect-failed', detail: inspected.detail }
    )

    const launchAndConfirm = (statusWhenRunning) => {
      const launched = deps.launch
        ? launch(app.name)
        : launch(app.name, { env: sanitizedDesktopLaunchEnv(deps.env ?? process.env) })
      if (launched?.status !== 0) {
        return { ok: false, status: 'launch-failed', detail: `open -a "${app.name}" 返回非 0` }
      }
      const confirmed = pollPids(run, app.bundle, (pids) => pids.length > 0, { waitMs: launchWaitMs, pollMs, sleep })
      const failure = inspectFailure(confirmed)
      if (failure) return failure
      if (confirmed.pids.length === 0) {
        return { ok: false, status: 'launch-unconfirmed', detail: 'open 返回成功但未观察到应用主进程' }
      }
      return { ok: true, status: statusWhenRunning, pid: confirmed.pids[0] }
    }

    const inspected = inspectMainPids(run, app.bundle)
    const inspectProblem = inspectFailure(inspected)
    if (inspectProblem) return inspectProblem
    if (inspected.pids.length > 1) {
      return {
        ok: false,
        status: 'shared-instance',
        detail: `检测到 ${inspected.pids.length} 个 ${app.name} 主进程，存在并发占用，未执行任何退出或拉起`,
      }
    }
    if (inspected.pids.length === 0) return launchAndConfirm('launched')

    const [pid] = inspected.pids
    if (target === 'dev' && deps.force !== true) {
      const decide = deps.evaluateRestartNeed ?? evaluateDevRestartNeed
      const need = decide({
        devHome: deps.devHome,
        env: deps.env,
        healthFile: deps.healthFile,
        profilePlugins: deps.profilePlugins,
        plugins: deps.plugins,
        readHealthManifest: deps.readHealthManifest,
        inspectPlugin: deps.inspectMaterializedPlugin,
        verifyHealthProcess: deps.verifyHealthProcess,
        readProfilePlugins: deps.readProfilePlugins,
        mainPid: pid,
      })
      if (need?.action === 'skip') {
        return {
          ok: true,
          status: 'up-to-date',
          pid,
          detail: '运行中 Dev 与已物化插件指纹一致，跳过重启',
        }
      }
      if (need?.action === 'reload-client') {
        const changedClientPlugins = Array.isArray(need.clientChanged) ? need.clientChanged : []
        const reload = deps.reloadClient ?? ((opts) => defaultReloadClientSync(opts.inheritedLeaseId))
        const reloadRes = reload({
          inheritedLeaseId: leaseHandle?.lease?.leaseId,
          changedClientPlugins,
        })
        if (reloadRes?.reloaded) {
          return {
            ok: true,
            status: 'reloaded',
            pid,
            changedClientPlugins,
            detail: `仅前端产物变更（${changedClientPlugins.join(', ') || 'client'}），已无损刷新页面`,
          }
        }
        if (deps.noRestartFallbackOnReloadUnavailable) {
          return {
            ok: true,
            status: 'reload-unavailable',
            pid,
            changedClientPlugins,
            detail: '仅前端变更但调试端口不可用，未执行宿主重启',
          }
        }
      }
    }

    const quit = run('osascript', [
      '-e', `if application "${app.name}" is running then`,
      '-e', `tell application "${app.name}" to quit`,
      '-e', 'end if',
    ], { timeoutMs: waitMs })
    if (quit.status !== 0) {
      const detail = quit.timedOut
        ? '退出请求超时（可能等待 macOS 自动化授权），已放弃重启'
        : `优雅退出请求未被接受${quit.stderr?.trim() ? `：${quit.stderr.trim().slice(0, 200)}` : ''}`
      return { ok: false, status: 'quit-request-failed', detail, pid }
    }

    const afterQuit = pollPids(run, app.bundle, (pids) => pids.length === 0, { waitMs, pollMs, sleep })
    const quitProblem = inspectFailure(afterQuit)
    if (quitProblem) return { ...quitProblem, pid }
    if (afterQuit.pids.length > 0) {
      return {
        ok: false,
        status: 'quit-timeout',
        detail: '应用未在超时内退出（可能存在未保存工作或活跃任务），已放弃重启，未发送任何强杀信号',
        pid,
      }
    }
    return launchAndConfirm('restarted')
  } finally {
    if (leaseHandle) leaseHandle.release()
  }
}
