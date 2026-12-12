import { spawn } from 'node:child_process'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

/** Unified env var priority order across all OmniMux plugins. */
export const FFMPEG_ENV_KEYS = Object.freeze([
  'OMNIMUX_FFMPEG_PATH',
  'OMNIMUX_VIDEO_FFMPEG_PATH',
  'DSH_VIDEO_FFMPEG_PATH',
  'FFMPEG_PATH',
])

/** Reserved app-managed FFmpeg binary directory segments under `$DSH_HOME`. */
export const MANAGED_FFMPEG_REL = Object.freeze(['omnimux', 'tools', 'ffmpeg', 'bin'])

const MAX_PATH_LEN = 4096
const MAX_WINGET_SCAN_ENTRIES = 64
const PROBE_TIMEOUT_MS = 12_000

/**
 * Return `path.win32` when targeting Windows or inspecting a Windows-style path
 * (enables faithful cross-platform unit tests on macOS/Linux hosts).
 * @param {string} [platform]
 * @param {string} [sample]
 */
function pathApiFor(platform = process.platform, sample = '') {
  if (platform === 'win32' || /^[A-Za-z]:[\\/]/.test(sample) || sample.includes('\\')) {
    return path.win32
  }
  return path.posix
}

/**
 * Strictly validate and normalize a configured FFmpeg path from UI/config input.
 * Trims surrounding whitespace and strips one matching pair of quotes.
 * @param {unknown} raw
 * @returns {{ ok: true, value: string } | { ok: false, error: string }}
 */
export function normalizeConfiguredPath(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: '' }
  if (typeof raw !== 'string') return { ok: false, error: 'FFmpeg 路径必须是字符串' }
  if (/[\0\r\n]/.test(raw) || raw.length > MAX_PATH_LEN) {
    return { ok: false, error: 'FFmpeg 路径包含无效字符或长度超限' }
  }
  let value = raw.trim()
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      value = value.slice(1, -1).trim()
    }
  }
  if (/[\0\r\n]/.test(value)) {
    return { ok: false, error: 'FFmpeg 路径包含无效控制字符' }
  }
  return { ok: true, value }
}

/**
 * Clean a configured path permissively for runtime resolution (returns '' on invalid input).
 * @param {unknown} raw
 * @returns {string}
 */
export function cleanConfiguredPath(raw) {
  const res = normalizeConfiguredPath(raw)
  return res.ok ? res.value : ''
}

function inspectConfiguredValue(raw) {
  if (raw === undefined || raw === null) return { present: false, ok: true, value: '', error: '' }
  if (typeof raw !== 'string') return { present: true, ok: false, value: '', error: 'FFmpeg 路径必须是字符串' }
  if (raw.trim() === '') return { present: false, ok: true, value: '', error: '' }
  const res = normalizeConfiguredPath(raw)
  if (!res.ok) return { present: true, ok: false, value: '', error: res.error }
  if (!res.value) return { present: true, ok: false, value: '', error: 'FFmpeg 路径格式无效' }
  return { present: true, ok: true, value: res.value, error: '' }
}

/**
 * Extract semver string such as `8.1.2` from `ffmpeg -version` stdout.
 * @param {string} stdout
 * @returns {string | null}
 */
export function parseFfmpegVersion(stdout) {
  const m = /(?:ffmpeg|ffprobe)\s+version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout ?? ''))
    || /version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout ?? ''))
  return m ? m[1] : null
}

/**
 * Return platform-aware install & settings guidance (zero middle dots).
 * @param {string} [platform]
 * @returns {string}
 */
export function formatInstallHint(platform = process.platform) {
  if (platform === 'win32') {
    return '安装 FFmpeg（如 winget install Gyan.FFmpeg），或在设置「FFmpeg 路径」指定本机 ffmpeg.exe'
  }
  if (platform === 'darwin') {
    return '安装 FFmpeg（如 brew install ffmpeg），或在设置「FFmpeg 路径」指定本机 ffmpeg'
  }
  return '安装 FFmpeg（如 apt install ffmpeg），或在设置「FFmpeg 路径」指定本机 ffmpeg'
}

/**
 * Resolve the reserved managed binary directory (`$DSH_HOME/omnimux/tools/ffmpeg/bin`).
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string, platform?: string }} [opts]
 * @returns {string}
 */
export function resolveManagedFfmpegDir({ env = process.env, homeDir = homedir(), platform = process.platform } = {}) {
  const api = pathApiFor(platform, env?.DSH_HOME || homeDir)
  const dshHome = cleanConfiguredPath(env?.DSH_HOME) || api.join(homeDir, '.dsh')
  return api.join(dshHome, ...MANAGED_FFMPEG_REL)
}

/**
 * Resolve the effective configured FFmpeg input source using unified precedence:
 * explicit argument > saved settings (`ffmpegPath`) > environment chain > auto.
 * @param {{
 *   ffmpegPath?: string,
 *   settings?: { ffmpegPath?: string } | null,
 *   env?: Record<string, string | undefined>,
 *   ignoreSettings?: boolean,
 * }} [opts]
 * @returns {{ configuredPath: string, source: 'explicit' | 'settings' | 'env' | 'auto', envKey?: string }}
 */
export function resolveConfiguredSource({ ffmpegPath, settings, env = process.env, ignoreSettings = false } = {}) {
  const explicit = inspectConfiguredValue(ffmpegPath)
  if (explicit.present) {
    return explicit.ok
      ? { configuredPath: explicit.value, source: 'explicit', invalid: false, error: '' }
      : { configuredPath: '', source: 'explicit', invalid: true, error: explicit.error }
  }
  if (!ignoreSettings) {
    const fromSettings = inspectConfiguredValue(settings?.ffmpegPath)
    if (fromSettings.present) {
      return fromSettings.ok
        ? { configuredPath: fromSettings.value, source: 'settings', invalid: false, error: '' }
        : { configuredPath: '', source: 'settings', invalid: true, error: fromSettings.error }
    }
  }
  for (const key of FFMPEG_ENV_KEYS) {
    const val = inspectConfiguredValue(env?.[key])
    if (val.present) {
      return val.ok
        ? { configuredPath: val.value, source: 'env', envKey: key, invalid: false, error: '' }
        : { configuredPath: '', source: 'env', envKey: key, invalid: true, error: val.error }
    }
  }
  return { configuredPath: '', source: 'auto', invalid: false, error: '' }
}

/**
 * Expand one configured file or directory path into `[ffmpeg, ffprobe]` probe pairs.
 * Supports directory, parent dir containing `bin/`, `ffprobe` pointing back to `ffmpeg`,
 * and Windows `.exe` extension completion without blocking sync I/O.
 * @param {string} configured
 * @param {{ platform?: string, statFn?: typeof stat }} [opts]
 * @returns {Promise<Array<[string, string]>>}
 */
export async function expandConfiguredPairs(configured, { platform = process.platform, statFn = stat } = {}) {
  const cleaned = cleanConfiguredPath(configured)
  if (!cleaned) return []
  const api = pathApiFor(platform, cleaned)
  const isWin = platform === 'win32' || /\.exe$/i.test(cleaned) || api === path.win32
  const ext = isWin ? '.exe' : ''

  let isDir = false
  try {
    isDir = (await statFn(cleaned)).isDirectory()
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      console.warn('[omnimux:ffmpeg] stat configured path warning:', err?.code ?? err)
    }
    isDir = false
  }

  if (isDir) {
    const binSub = api.join(cleaned, 'bin')
    return [
      [api.join(cleaned, `ffmpeg${ext}`), api.join(cleaned, `ffprobe${ext}`)],
      [api.join(binSub, `ffmpeg${ext}`), api.join(binSub, `ffprobe${ext}`)],
    ]
  }

  const dir = api.dirname(cleaned)
  const base = api.basename(cleaned)
  const makeSibling = (name) => (dir && dir !== '.' ? api.join(dir, name) : name)
  if (/^ffprobe(?:\.exe)?$/i.test(base)) {
    const suffix = /\.exe$/i.test(base) ? '.exe' : ext
    const pairs = [[makeSibling(`ffmpeg${suffix}`), cleaned]]
    if (platform === 'win32' && !/\.exe$/i.test(base)) {
      pairs.push([makeSibling('ffmpeg.exe'), `${cleaned}.exe`])
    }
    return pairs
  }

  const probeName = `ffprobe${/\.exe$/i.test(base) ? '.exe' : ext}`
  const pairs = [[cleaned, makeSibling(probeName)]]
  if (platform === 'win32' && !/\.exe$/i.test(base)) {
    pairs.push([`${cleaned}.exe`, makeSibling('ffprobe.exe')])
  }
  return pairs
}

/**
 * Collect ordered fallback `[ffmpeg, ffprobe]` pairs along with source tags (`managed`, `path`, `fallback`).
 * On Windows, inspects WinGet Links + bounded 2-level Packages scan, Scoop, Chocolatey, and standard roots.
 * @param {{
 *   platform?: string,
 *   env?: Record<string, string | undefined>,
 *   homeDir?: string,
 *   readdirFn?: typeof readdir,
 * }} [opts]
 * @returns {Promise<Array<{ ffmpeg: string, ffprobe: string, source: 'managed' | 'path' | 'fallback' }>>}
 */
export async function collectAutoProbeCandidates({
  platform = process.platform,
  env = process.env,
  homeDir = homedir(),
  readdirFn = readdir,
} = {}) {
  const api = pathApiFor(platform, homeDir)
  const isWin = platform === 'win32'
  const ext = isWin ? '.exe' : ''
  const seen = new Set()
  const out = []

  const addDir = (dir, source) => {
    const trimmed = String(dir ?? '').trim()
    if (!trimmed) return
    const key = isWin ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) return
    seen.add(key)
    out.push({
      ffmpeg: api.join(trimmed, `ffmpeg${ext}`),
      ffprobe: api.join(trimmed, `ffprobe${ext}`),
      source,
    })
  }

  addDir(resolveManagedFfmpegDir({ env, homeDir, platform }), 'managed')
  out.push({ ffmpeg: `ffmpeg${ext}`, ffprobe: `ffprobe${ext}`, source: 'path' })

  if (isWin) {
    const userProfile = cleanConfiguredPath(env?.USERPROFILE) || homeDir
    const localAppData = cleanConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
    const programFiles = cleanConfiguredPath(env?.ProgramFiles || env?.PROGRAMFILES) || 'C:\\Program Files'
    const programFilesX86 = cleanConfiguredPath(env?.['ProgramFiles(x86)']) || 'C:\\Program Files (x86)'
    const programData = cleanConfiguredPath(env?.ProgramData) || 'C:\\ProgramData'

    if (localAppData) {
      addDir(api.join(localAppData, 'Microsoft', 'WinGet', 'Links'), 'fallback')
      // Bounded 2-level scan inside WinGet Packages (e.g. Gyan.FFmpeg_.../ffmpeg-x.y-full_build/bin)
      const packagesDir = api.join(localAppData, 'Microsoft', 'WinGet', 'Packages')
      try {
        const pkgEntries = await readdirFn(packagesDir, { withFileTypes: true })
        let inspected = 0
        for (const entry of pkgEntries) {
          if (inspected >= MAX_WINGET_SCAN_ENTRIES) break
          if (!entry?.isDirectory?.() || !/ffmpeg/i.test(entry.name)) continue
          inspected += 1
          const pkgRoot = api.join(packagesDir, entry.name)
          addDir(api.join(pkgRoot, 'bin'), 'fallback')
          addDir(pkgRoot, 'fallback')
          try {
            const inner = await readdirFn(pkgRoot, { withFileTypes: true })
            let innerCount = 0
            for (const sub of inner) {
              if (innerCount >= 8) break
              if (!sub?.isDirectory?.()) continue
              innerCount += 1
              addDir(api.join(pkgRoot, sub.name, 'bin'), 'fallback')
            }
          } catch (err) {
            if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
              console.warn('[omnimux:ffmpeg] WinGet package subscan warning:', err?.code ?? err)
            }
          }
        }
      } catch (err) {
        if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
          console.warn('[omnimux:ffmpeg] WinGet Packages scan warning:', err?.code ?? err)
        }
      }
      addDir(api.join(localAppData, 'Programs', 'ffmpeg', 'bin'), 'fallback')
    }

    const scoop = cleanConfiguredPath(env?.SCOOP)
    if (scoop) addDir(api.join(scoop, 'shims'), 'fallback')
    if (userProfile) addDir(api.join(userProfile, 'scoop', 'shims'), 'fallback')

    const choco = cleanConfiguredPath(env?.ChocolateyInstall)
    if (choco) addDir(api.join(choco, 'bin'), 'fallback')
    if (programData) addDir(api.join(programData, 'chocolatey', 'bin'), 'fallback')

    addDir('C:\\ffmpeg\\bin', 'fallback')
    addDir(api.join(programFiles, 'ffmpeg', 'bin'), 'fallback')
    addDir(api.join(programFilesX86, 'ffmpeg', 'bin'), 'fallback')
  } else {
    const localBin = api.join(cleanConfiguredPath(env?.HOME) || homeDir, '.local', 'bin')
    for (const dir of [localBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      addDir(dir, 'fallback')
    }
  }

  return out
}

/**
 * Default async process runner for probing `-version`. Never blocks the event loop.
 * @param {string} cmd
 * @param {string[]} args
 * @returns {{ child: import('node:child_process').ChildProcess, done: Promise<{ code: number | null, stdout: string, stderr: string }> }}
 */
export function defaultRunChild(cmd, args) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stdout = ''
  let stderr = ''
  if (child.stdout) child.stdout.on('data', (chunk) => { stdout += String(chunk) })
  if (child.stderr) child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
  return { child, done }
}

async function runProbeCommand({ cmd, timeoutMs = PROBE_TIMEOUT_MS, signal = null, procs, runChild = defaultRunChild }) {
  if (signal?.aborted) {
    throw Object.assign(new Error('FFmpeg probe aborted'), { code: 'ABORT_ERR', name: 'AbortError' })
  }
  const { child, done } = runChild(cmd, ['-version'])
  if (child && procs) procs.add(child)

  let timedOut = false
  let aborted = Boolean(signal?.aborted)
  let exited = false
  done.then(() => { exited = true }).catch(() => { exited = true })

  let timer = null
  let escalate = null
  const stopChild = () => {
    if (!child || exited) return
    try {
      child.kill('SIGTERM')
    } catch (err) {
      if (err?.code !== 'ESRCH') console.warn('[omnimux:ffmpeg] kill SIGTERM warning:', err?.code ?? err)
    }
    if (escalate) clearTimeout(escalate)
    escalate = setTimeout(() => {
      if (!exited) {
        try {
          child.kill('SIGKILL')
        } catch (err) {
          if (err?.code !== 'ESRCH') console.warn('[omnimux:ffmpeg] kill SIGKILL warning:', err?.code ?? err)
        }
      }
    }, 800)
    escalate.unref?.()
  }

  let onAbort = null
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => {
      aborted = true
      stopChild()
      reject(Object.assign(new Error('FFmpeg probe aborted'), { code: 'ABORT_ERR', name: 'AbortError' }))
    }
    if (signal?.addEventListener) signal.addEventListener('abort', onAbort, { once: true })
  })

  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      stopChild()
    }, timeoutMs)
    timer.unref?.()
  }

  try {
    const res = await Promise.race([done, ...(signal ? [abortPromise] : [])])
    if (timedOut) throw new Error(`Timed out running ${cmd} -version`)
    if (aborted) throw Object.assign(new Error('FFmpeg probe aborted'), { code: 'ABORT_ERR', name: 'AbortError' })
    if (!res || res.code !== 0) {
      throw new Error(`${cmd} exited with code ${res?.code ?? -1}`)
    }
    return res
  } finally {
    if (timer) clearTimeout(timer)
    if (escalate) clearTimeout(escalate)
    if (onAbort && signal?.removeEventListener) signal.removeEventListener('abort', onAbort)
    if (child && procs) procs.delete(child)
  }
}

/**
 * Create the Hub `ffmpegResolver` seam shared across settings UI and vertical plugins.
 * Supports non-blocking probing, hot cache invalidation, and cross-platform fallbacks.
 * @param {{
 *   getSettings?: () => { ffmpegPath?: string } | null | undefined,
 *   getHomeDir?: () => string,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   runChild?: typeof defaultRunChild,
 *   statFn?: typeof stat,
 *   readdirFn?: typeof readdir,
 * }} [options]
 */
export function createFfmpegResolver(options = {}) {
  const defaultEnv = options.env ?? process.env
  const defaultPlatform = options.platform ?? process.platform
  const defaultRun = options.runChild ?? defaultRunChild
  const defaultStat = options.statFn ?? stat
  const defaultReaddir = options.readdirFn ?? readdir

  /** @type {Map<string, any>} */
  const cache = new Map()
  /** @type {Map<string, Promise<any>>} */
  const inflight = new Map()
  /** @type {any | null} */
  let lastResolved = null

  const homeOf = (opts = {}) => {
    if (typeof options.getHomeDir === 'function') return options.getHomeDir()
    const env = opts.env ?? defaultEnv
    return cleanConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir()
  }

  function getConfiguredPath(opts = {}) {
    const settings = opts.settings !== undefined ? opts.settings : options.getSettings?.()
    const env = opts.env ?? defaultEnv
    return resolveConfiguredSource({
      ffmpegPath: opts.ffmpegPath,
      settings,
      env,
      ignoreSettings: opts.ignoreSettings,
    })
  }

  function invalidate() {
    cache.clear()
    lastResolved = null
  }

  function getCached() {
    if (!lastResolved || lastResolved.missing) return null
    const current = getConfiguredPath()
    if (current.configuredPath !== (lastResolved.configuredPath ?? '')) {
      return null
    }
    return lastResolved
  }

  async function resolveAsync(opts = {}) {
    const platform = opts.platform ?? defaultPlatform
    const env = opts.env ?? defaultEnv
    const requireFfprobe = opts.requireFfprobe !== false
    const runChild = opts.runChild ?? defaultRun
    const statFn = opts.statFn ?? defaultStat
    const readdirFn = opts.readdirFn ?? defaultReaddir
    const signal = opts.signal ?? null
    const procs = opts.procs
    const forceRefresh = opts.forceRefresh === true
    const homeDir = opts.homeDir ?? homeOf(opts)
    const installHint = formatInstallHint(platform)

    const sourceInfo = getConfiguredPath(opts)
    const configuredKey = `${platform}::${requireFfprobe ? 'both' : 'ffmpeg'}::${sourceInfo.source}::${sourceInfo.invalid ? 'invalid' : sourceInfo.configuredPath}`

    if (sourceInfo.invalid) {
      return {
        ffmpeg: '',
        ffprobe: '',
        version: null,
        missing: true,
        source: sourceInfo.source,
        configuredPath: '',
        ...(sourceInfo.envKey ? { envKey: sourceInfo.envKey } : {}),
        installHint,
        error: sourceInfo.error || 'FFmpeg 路径格式无效',
      }
    }

    if (!forceRefresh && cache.has(configuredKey)) {
      const hit = cache.get(configuredKey)
      if (!hit.missing) return hit
    }

    const canReuseInflight = !forceRefresh && !opts.signal && !opts.procs && !opts.runChild && inflight.has(configuredKey)
    if (canReuseInflight) {
      return inflight.get(configuredKey)
    }

    const run = async () => {
      let lastError = ''
      const tryCandidate = async (ffmpegCmd, ffprobeCmd, source) => {
        if (signal?.aborted) return null
        try {
          const vRes = await runProbeCommand({ cmd: ffmpegCmd, signal, procs, runChild })
          if (requireFfprobe) {
            await runProbeCommand({ cmd: ffprobeCmd, signal, procs, runChild })
          }
          return {
            ffmpeg: ffmpegCmd,
            ffprobe: ffprobeCmd,
            version: parseFfmpegVersion(vRes.stdout),
            missing: false,
            source,
            configuredPath: sourceInfo.configuredPath,
            ...(sourceInfo.envKey ? { envKey: sourceInfo.envKey } : {}),
            installHint,
            error: '',
          }
        } catch (err) {
          if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') throw err
          lastError = err instanceof Error ? err.message : String(err)
          return null
        }
      }

      if (sourceInfo.configuredPath) {
        const pairs = await expandConfiguredPairs(sourceInfo.configuredPath, { platform, statFn })
        for (const [ffmpegCmd, ffprobeCmd] of pairs) {
          const hit = await tryCandidate(ffmpegCmd, ffprobeCmd, sourceInfo.source)
          if (hit) {
            if (!signal?.aborted) {
              cache.set(configuredKey, hit)
              if (!opts.ignoreSettings && opts.ffmpegPath === undefined) {
                lastResolved = hit
              }
            }
            return hit
          }
        }
        // Fail closed when user/env explicitly configured a broken path: never fall back silently.
        const fallbackPair = pairs[0] || [sourceInfo.configuredPath, 'ffprobe']
        return {
          ffmpeg: fallbackPair[0],
          ffprobe: fallbackPair[1],
          version: null,
          missing: true,
          source: sourceInfo.source,
          configuredPath: sourceInfo.configuredPath,
          ...(sourceInfo.envKey ? { envKey: sourceInfo.envKey } : {}),
          installHint,
          error: lastError || '指定路径无法运行 ffmpeg 或同目录缺少 ffprobe',
        }
      }

      const candidates = await collectAutoProbeCandidates({ platform, env, homeDir, readdirFn })
      for (const candidate of candidates) {
        const hit = await tryCandidate(candidate.ffmpeg, candidate.ffprobe, candidate.source)
        if (hit) {
          if (!signal?.aborted) {
            cache.set(configuredKey, hit)
            if (!opts.ignoreSettings && opts.ffmpegPath === undefined) {
              lastResolved = hit
            }
          }
          return hit
        }
      }

      const ext = platform === 'win32' ? '.exe' : ''
      return {
        ffmpeg: `ffmpeg${ext}`,
        ffprobe: `ffprobe${ext}`,
        version: null,
        missing: true,
        source: 'none',
        configuredPath: '',
        installHint,
        error: lastError || installHint,
      }
    }

    const promise = run()
    if (!opts.signal && !opts.procs && !opts.runChild) {
      inflight.set(configuredKey, promise)
    }
    try {
      return await promise
    } finally {
      if (inflight.get(configuredKey) === promise) {
        inflight.delete(configuredKey)
      }
    }
  }

  return {
    envKeys: FFMPEG_ENV_KEYS,
    formatInstallHint: (platform = defaultPlatform) => formatInstallHint(platform),
    resolveManagedDir: (platform = defaultPlatform, env = defaultEnv) =>
      resolveManagedFfmpegDir({ env, homeDir: homeOf({ env }), platform }),
    getConfiguredPath,
    resolveAsync,
    getCached,
    invalidate,
  }
}
