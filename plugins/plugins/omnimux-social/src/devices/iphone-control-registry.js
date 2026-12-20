import { execFile as nodeExecFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access as fsAccess, lstat as fsLstat, readdir as fsReaddir, readFile as fsReadFile, stat as fsStat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { resolveCurrentUid } from '../paths.js'
import { redactLogLine } from '../redact.js'

const execFileAsync = promisify(nodeExecFile)
const VALID_INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/
const MAX_REGISTRY_FILE_BYTES = 64 * 1024
const DEFAULT_FALLBACK_BIN_PATHS = Object.freeze([
  '/opt/homebrew/bin/iphone-control',
  '/usr/local/bin/iphone-control',
])

function isSafeAbsolutePath(raw) {
  if (typeof raw !== 'string') return false
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\0') || !isAbsolute(trimmed)) return false
  return !trimmed.split(/[\\/]+/).includes('..')
}

function unquoteEnvValue(raw) {
  const s = String(raw || '').trim()
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1)
  }
  return s
}

function parseInstanceEnv(content) {
  const result = {}
  const lines = String(content || '').split(/\r?\n/)
  for (const rawLine of lines) {
    let line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.startsWith('export ')) {
      line = line.slice('export '.length).trim()
    }
    const eqIdx = line.indexOf('=')
    if (eqIdx <= 0) continue
    const key = line.slice(0, eqIdx).trim()
    if (!['SOCKET', 'DATA_DIR', 'UDID', 'VIEWER_PORT', 'INSTANCE_ID'].includes(key)) continue
    result[key] = unquoteEnvValue(line.slice(eqIdx + 1))
  }
  return result
}

function isTrustedUserFile(stat, expectedUid) {
  if (!stat || stat.isSymbolicLink() || !stat.isFile()) return false
  if (stat.size > MAX_REGISTRY_FILE_BYTES) return false
  if (expectedUid !== null && stat.uid !== expectedUid) return false
  return ((stat.mode & 0o777) & 0o022) === 0
}

function parseDaemonSnapshot(resp) {
  if (!resp || resp.kind !== 'text' || typeof resp.text !== 'string') return null
  try {
    const parsed = JSON.parse(resp.text)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function normalizeUdid(udid) {
  return typeof udid === 'string' && udid.trim() ? udid.trim().toLowerCase() : ''
}

function isSocketOfflineError(err) {
  const code = err?.code
  if (code === 'device-offline') return true
  const rawCode = err?.details?.code
  return rawCode === 'ENOENT' || rawCode === 'ECONNREFUSED' || rawCode === 'EPIPE'
}

/**
 * Probe a user-installed iphone-control binary without bundling or downloading anything.
 */
export async function detectIphoneControlBinary({
  configuredPath = null,
  env = process.env,
  platform = process.platform,
  accessImpl = fsAccess,
  statImpl = fsStat,
  execFileImpl = execFileAsync,
} = {}) {
  if (platform === 'win32') {
    return { installed: false, binaryPath: null, version: null, source: null, reason: 'Unsupported OS' }
  }
  const candidates = []
  if (configuredPath && isSafeAbsolutePath(configuredPath)) {
    candidates.push({ path: resolve(configuredPath.trim()), source: 'configured' })
  }
  const pathEnv = typeof env?.PATH === 'string' ? env.PATH : ''
  for (const dir of pathEnv.split(delimiter)) {
    const cleanDir = dir.trim()
    if (!cleanDir || !isAbsolute(cleanDir) || cleanDir.includes('\0')) continue
    candidates.push({ path: join(cleanDir, 'iphone-control'), source: 'path' })
  }
  for (const fallback of DEFAULT_FALLBACK_BIN_PATHS) {
    candidates.push({ path: fallback, source: 'standard' })
  }

  const seen = new Set()
  for (const cand of candidates) {
    if (seen.has(cand.path)) continue
    seen.add(cand.path)
    try {
      await accessImpl(cand.path, fsConstants.X_OK)
      const st = await statImpl(cand.path)
      if (!st.isFile()) continue
      if (((st.mode & 0o777) & 0o022) !== 0) continue
      let version = null
      try {
        const out = await execFileImpl(cand.path, ['--version'], { timeout: 2000 })
        const stdout = typeof out?.stdout === 'string' ? out.stdout.trim() : ''
        const verMatch = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/.exec(stdout)
        version = verMatch ? verMatch[1] : (stdout ? stdout.slice(0, 48) : null)
      } catch {
        version = null
      }
      return { installed: true, binaryPath: cand.path, version, source: cand.source, reason: null }
    } catch {
      continue
    }
  }

  return {
    installed: false,
    binaryPath: null,
    version: null,
    source: null,
    reason: '未在 PATH 或自定义路径检测到 iphone-control 可执行文件',
  }
}

/**
 * Discover default and named iphone-control instances read-only, matching ictl-protocol paths.rs & instance.rs.
 */
export async function discoverConfiguredInstances({
  env = process.env,
  home = env?.HOME || homedir(),
  platform = process.platform,
  uid,
  readFileImpl = fsReadFile,
  readdirImpl = fsReaddir,
  lstatImpl = fsLstat,
} = {}) {
  if (platform === 'win32') return []
  const expectedUid = resolveCurrentUid({ platform, uid })
  const resolvedHome = isSafeAbsolutePath(home) ? resolve(home) : ''
  const xdgRuntime = isSafeAbsolutePath(env?.XDG_RUNTIME_DIR) ? resolve(env.XDG_RUNTIME_DIR) : ''
  const xdgData = isSafeAbsolutePath(env?.XDG_DATA_HOME) ? resolve(env.XDG_DATA_HOME) : ''
  const xdgConfig = isSafeAbsolutePath(env?.XDG_CONFIG_HOME) ? resolve(env.XDG_CONFIG_HOME) : ''

  const defaultSocket = xdgRuntime
    ? join(xdgRuntime, 'iphone-control', 'ctl.sock')
    : xdgData
      ? join(xdgData, 'iphone-control', 'ctl.sock')
      : resolvedHome
        ? join(resolvedHome, '.local', 'share', 'iphone-control', 'ctl.sock')
        : ''

  const instances = []
  if (defaultSocket) {
    instances.push({
      name: 'default',
      instanceId: 'default',
      socketPath: defaultSocket,
      dataDir: xdgData ? join(xdgData, 'iphone-control') : (resolvedHome ? join(resolvedHome, '.local', 'share', 'iphone-control') : null),
      configuredUdid: null,
      isDefault: true,
    })
  }

  // Match ictl-protocol instance.rs: anchor ignores XDG_* under $HOME/.local/share/iphone-control/registry-anchor.json.
  // If anchor exists but is corrupt or untrusted, fail closed for named instances instead of falling back silently.
  let registryDir = ''
  if (resolvedHome) {
    const anchorPath = join(resolvedHome, '.local', 'share', 'iphone-control', 'registry-anchor.json')
    let anchorStat = null
    try {
      anchorStat = await lstatImpl(anchorPath)
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        return instances
      }
    }
    if (anchorStat) {
      if (!isTrustedUserFile(anchorStat, expectedUid)) {
        return instances
      }
      try {
        const rawAnchor = await readFileImpl(anchorPath, 'utf8')
        const parsed = JSON.parse(rawAnchor)
        if (!isSafeAbsolutePath(parsed?.registry)) {
          return instances
        }
        registryDir = resolve(parsed.registry)
      } catch {
        return instances
      }
    }
  }
  if (!registryDir) {
    const cfgBase = xdgConfig || (resolvedHome ? join(resolvedHome, '.config') : '')
    if (cfgBase) {
      registryDir = join(cfgBase, 'iphone-control', 'instances')
    }
  }

  if (!registryDir) return instances

  let entries = []
  try {
    const dirStat = await lstatImpl(registryDir)
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return instances
    if (expectedUid !== null && dirStat.uid !== expectedUid) return instances
    if (((dirStat.mode & 0o777) & 0o022) !== 0) return instances
    entries = await readdirImpl(registryDir)
  } catch {
    return instances
  }

  const seenSockets = new Set(instances.map((i) => i.socketPath))
  for (const entry of entries.sort()) {
    if (!entry.endsWith('.env')) continue
    const name = entry.slice(0, -4)
    if (!VALID_INSTANCE_NAME_RE.test(name) || name === 'default') continue
    const envPath = join(registryDir, entry)
    try {
      const st = await lstatImpl(envPath)
      if (!isTrustedUserFile(st, expectedUid)) continue
      const content = await readFileImpl(envPath, 'utf8')
      const kv = parseInstanceEnv(content)
      if (!isSafeAbsolutePath(kv.SOCKET)) continue
      const socketPath = resolve(kv.SOCKET)
      if (seenSockets.has(socketPath)) continue
      seenSockets.add(socketPath)
      instances.push({
        name,
        instanceId: kv.INSTANCE_ID || name,
        socketPath,
        dataDir: isSafeAbsolutePath(kv.DATA_DIR) ? resolve(kv.DATA_DIR) : null,
        configuredUdid: kv.UDID ? kv.UDID.trim() : null,
        isDefault: false,
      })
    } catch {
      continue
    }
  }

  return instances
}

function findElsewhereOwner(snapshot, targetUdidLower) {
  if (!snapshot?.elsewhere || typeof snapshot.elsewhere !== 'object') return null
  for (const [k, info] of Object.entries(snapshot.elsewhere)) {
    if (normalizeUdid(k) !== targetUdidLower) continue
    if (!info || typeof info !== 'object') return null
    return info.controlled || info.registered || null
  }
  return null
}

/**
 * Create a read-only multi-instance registry and UDID router for local iphone-control daemons.
 */
export function createIphoneControlRegistry({
  configStore = null,
  ipc,
  env = process.env,
  home = env?.HOME || homedir(),
  platform = process.platform,
  uid,
  accessImpl = fsAccess,
  statImpl = fsStat,
  execFileImpl = execFileAsync,
  readFileImpl = fsReadFile,
  readdirImpl = fsReaddir,
  lstatImpl = fsLstat,
  logger,
} = {}) {
  const trustOpts = { platform, uid, home, env, lstatImpl }

  async function getBinaryStatus() {
    const cfg = configStore ? await configStore.load().catch(() => null) : null
    return detectIphoneControlBinary({
      configuredPath: cfg?.iphoneControlPath || null,
      env,
      platform,
      accessImpl,
      statImpl,
      execFileImpl,
    })
  }

  async function probeAllInstances({ timeoutMs = 2000 } = {}) {
    const configured = await discoverConfiguredInstances({
      env,
      home,
      platform,
      uid,
      readFileImpl,
      readdirImpl,
      lstatImpl,
    })
    const results = await Promise.all(
      configured.map(async (inst) => {
        try {
          const resp = await ipc.sendRequest(
            inst.socketPath,
            { op: 'daemon' },
            { timeoutMs, cancelOnClose: true, trustOpts },
          )
          const snapshot = parseDaemonSnapshot(resp)
          if (!snapshot) {
            return {
              ...inst,
              running: false,
              snapshot: null,
              securityWarning: null,
              error: 'Invalid DaemonSnapshot payload',
            }
          }
          return {
            ...inst,
            name: snapshot.instance?.name || inst.name,
            running: true,
            snapshot,
            securityWarning: null,
            error: null,
          }
        } catch (err) {
          if (err?.code === 'insecure-socket') {
            const safeMsg = redactLogLine(err.message)
            logger?.warn?.('omnimux-social: skipped untrusted iphone-control socket', {
              instance: inst.name,
              error: safeMsg,
            })
            return {
              ...inst,
              running: false,
              snapshot: null,
              securityWarning: safeMsg,
              error: safeMsg,
            }
          }
          if (isSocketOfflineError(err)) {
            return {
              ...inst,
              running: false,
              snapshot: null,
              securityWarning: null,
              error: null,
            }
          }
          return {
            ...inst,
            running: false,
            snapshot: null,
            securityWarning: null,
            error: redactLogLine(err instanceof Error ? err.message : String(err)),
          }
        }
      }),
    )

    const activeInstances = results.filter((r) => r.running && r.snapshot)
    const untrustedSockets = results.filter((r) => Boolean(r.securityWarning))
    const byUdid = new Map()

    for (const inst of activeInstances) {
      const snap = inst.snapshot
      const controlled = normalizeUdid(snap.device?.udid)
      if (controlled && snap.state?.state !== 'claimed_elsewhere') {
        byUdid.set(controlled, {
          instanceName: inst.name,
          socketPath: inst.socketPath,
          snapshot: snap,
          controlledByThisInstance: true,
          isDefault: inst.isDefault,
        })
      }
      const pinned = normalizeUdid(inst.configuredUdid || snap.pinned)
      if (pinned && !byUdid.has(pinned)) {
        byUdid.set(pinned, {
          instanceName: inst.name,
          socketPath: inst.socketPath,
          snapshot: snap,
          controlledByThisInstance: controlled === pinned && snap.state?.state !== 'claimed_elsewhere',
          isDefault: inst.isDefault,
        })
      }
    }

    return {
      instances: results,
      activeInstances,
      byUdid,
      untrustedSockets,
    }
  }

  async function resolveInstanceForUdid(udid, { allowDefaultUnpinned = false, probeResult = null, timeoutMs = 2000 } = {}) {
    const targetLower = normalizeUdid(udid)
    if (!targetLower) {
      return { ok: false, reason: 'invalid_udid', socketPath: null, instanceName: null, snapshot: null }
    }
    const probed = probeResult ?? (await probeAllInstances({ timeoutMs }))
    const active = probed.activeInstances || []

    // Priority 1: Active instance currently controlling this UDID (and not claimed_elsewhere).
    for (const inst of active) {
      const snap = inst.snapshot
      if (normalizeUdid(snap.device?.udid) === targetLower && snap.state?.state !== 'claimed_elsewhere') {
        return {
          ok: true,
          reason: 'controlling',
          instanceName: inst.name,
          socketPath: inst.socketPath,
          snapshot: snap,
          controlledByThisInstance: true,
          isDefault: inst.isDefault,
          probeResult: probed,
        }
      }
    }

    // Priority 2: Active instance pinned or configured via <name>.env for this UDID.
    for (const inst of active) {
      const snap = inst.snapshot
      const envMatch = normalizeUdid(inst.configuredUdid) === targetLower
      const pinMatch = normalizeUdid(snap.pinned) === targetLower
      if ((envMatch || pinMatch) && snap.state?.state !== 'claimed_elsewhere') {
        return {
          ok: true,
          reason: 'pinned',
          instanceName: inst.name,
          socketPath: inst.socketPath,
          snapshot: snap,
          controlledByThisInstance: normalizeUdid(snap.device?.udid) === targetLower,
          isDefault: inst.isDefault,
          probeResult: probed,
        }
      }
    }

    // Priority 3: Explicitly claimed/registered elsewhere — do not hijack.
    for (const inst of active) {
      const claimedBy =
        inst.snapshot?.state?.state === 'claimed_elsewhere' && normalizeUdid(inst.snapshot?.device?.udid) === targetLower
          ? inst.snapshot.state.by
          : findElsewhereOwner(inst.snapshot, targetLower)
      if (claimedBy) {
        return {
          ok: false,
          reason: 'claimed_elsewhere',
          claimedBy,
          instanceName: inst.name,
          socketPath: inst.socketPath,
          snapshot: inst.snapshot,
          probeResult: probed,
        }
      }
    }

    // Priority 3b: Do not mask a tampered socket configured specifically for this UDID.
    const untrustedMatch = (probed.untrustedSockets || []).find(
      (inst) => normalizeUdid(inst.configuredUdid) === targetLower,
    )
    if (untrustedMatch) {
      return {
        ok: false,
        reason: 'insecure_socket',
        socketPath: null,
        instanceName: untrustedMatch.name,
        snapshot: null,
        probeResult: probed,
      }
    }

    // Priority 4: Unpinned default instance sees this device (only selectable when explicitly allowed).
    if (allowDefaultUnpinned) {
      for (const inst of active) {
        if (!inst.isDefault) continue
        const seen = (inst.snapshot.devices || []).some((d) => normalizeUdid(d?.udid) === targetLower)
        if (seen) {
          return {
            ok: true,
            reason: 'default_visible',
            instanceName: inst.name,
            socketPath: inst.socketPath,
            snapshot: inst.snapshot,
            controlledByThisInstance: false,
            isDefault: true,
            probeResult: probed,
          }
        }
      }
    }

    return {
      ok: false,
      reason: probed.untrustedSockets?.length > 0 && active.length === 0 ? 'insecure_socket' : 'not_found',
      socketPath: null,
      instanceName: null,
      snapshot: null,
      probeResult: probed,
    }
  }

  return {
    getBinaryStatus,
    probeAllInstances,
    resolveInstanceForUdid,
  }
}
