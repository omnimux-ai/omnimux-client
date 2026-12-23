import { spawnSync, spawn, execFile } from 'node:child_process'
import { readdirSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { VideoError } from '../errors.js'

/** Unified FFmpeg env precedence shared across OmniMux plugins. */
export const FFMPEG_ENV_KEYS = Object.freeze([
  'OMNIMUX_FFMPEG_PATH',
  'OMNIMUX_VIDEO_FFMPEG_PATH',
  'DSH_VIDEO_FFMPEG_PATH',
  'FFMPEG_PATH',
])

const MANAGED_FFMPEG_REL = Object.freeze(['omnimux', 'tools', 'ffmpeg', 'bin'])
const MAX_WINGET_SCAN_ENTRIES = 64

function pathApiFor(platform = process.platform, sample = '') {
  if (platform === 'win32' || /^[A-Za-z]:[\\/]/.test(sample) || sample.includes('\\')) {
    return path.win32
  }
  return path.posix
}

/**
 * Trim whitespace and strip one matching outer pair of quotes from a path.
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeConfiguredPath(raw) {
  if (typeof raw !== 'string') return ''
  if (/[\0\r\n]/.test(raw) || raw.length > 4096) return ''
  let value = raw.trim()
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === '\'' && last === '\'')) {
      value = value.slice(1, -1).trim()
    }
  }
  return value
}

export function inspectEnvFfmpegPath(env = process.env) {
  for (const key of FFMPEG_ENV_KEYS) {
    const raw = env?.[key]
    if (typeof raw !== 'string' || !raw.trim()) continue
    if (/[\0\r\n]/.test(raw) || raw.length > 4096) {
      return { present: true, valid: false, value: '', envKey: key }
    }
    const cleaned = normalizeConfiguredPath(raw)
    if (!cleaned) return { present: true, valid: false, value: '', envKey: key }
    return { present: true, valid: true, value: cleaned, envKey: key }
  }
  return { present: false, valid: true, value: '', envKey: '' }
}

/**
 * Read the first configured FFmpeg override from the unified env var chain.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function readEnvFfmpegPath(env = process.env) {
  const inspected = inspectEnvFfmpegPath(env)
  return inspected.valid ? inspected.value : ''
}

/**
 * Return platform-appropriate FFmpeg installation & Settings guidance.
 * @param {string} [platform]
 * @returns {string}
 */
export function formatInstallHint(platform = process.platform) {
  if (platform === 'win32') {
    return '安装 FFmpeg（如 winget install Gyan.FFmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg.exe'
  }
  if (platform === 'darwin') {
    return '安装 FFmpeg（如 brew install ffmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg'
  }
  return '安装 FFmpeg（如 apt install ffmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg'
}

/**
 * Resolve the reserved managed binary directory (`$DSH_HOME/omnimux/tools/ffmpeg/bin`).
 * @param {{ env?: Record<string, string | undefined>, homeDir?: string, platform?: string }} [opts]
 * @returns {string}
 */
export function resolveManagedFfmpegDir({ env = process.env, homeDir = homedir(), platform = process.platform } = {}) {
  const api = pathApiFor(platform, env?.DSH_HOME || homeDir)
  const dshHome = normalizeConfiguredPath(env?.DSH_HOME) || api.join(homeDir, '.dsh')
  return api.join(dshHome, ...MANAGED_FFMPEG_REL)
}

/**
 * Truncate a message to keep stderr dumps from exploding token budgets.
 * Default cap 800 chars.
 * @param {string} text
 * @param {number} [max]
 * @returns {string}
 */
export function truncateTail(text, max = 800) {
  if (typeof text !== 'string') return ''
  if (text.length <= max) return text
  return `…[truncated ${text.length - max}]${text.slice(-max)}`
}

/**
 * `ffmpeg -version` → "8.1.2" (or null when unparseable).
 * @param {string} stdout
 * @returns {string | null}
 */
export function parseVersion(stdout) {
  const m = /(?:ffmpeg|ffprobe)\s+version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout))
    || /version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout))
  return m ? m[1] : null
}

/**
 * "8.1.2" → [8, 1, 2].
 * @param {string} version
 * @returns {[number, number, number]}
 */
export function versionTuple(version) {
  const m = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(String(version || ''))
  if (!m) return [0, 0, 0]
  return [Number(m[1]), Number(m[2]), Number(m[3] || 0)]
}

/**
 * xfade requires ffmpeg >= 4.3.
 * @param {string} version
 * @returns {boolean}
 */
export function supportsXfade(version) {
  const [a, b] = versionTuple(version)
  return a > 4 || (a === 4 && b >= 3)
}

function buildFilePairsFromConfigured(p, isDir, platform) {
  const api = pathApiFor(platform, p)
  const isWin = platform === 'win32' || /\.exe$/i.test(p) || api === path.win32
  const ext = isWin ? '.exe' : ''
  if (isDir) {
    const binDir = api.join(p, 'bin')
    return [
      [api.join(p, `ffmpeg${ext}`), api.join(p, `ffprobe${ext}`)],
      [api.join(binDir, `ffmpeg${ext}`), api.join(binDir, `ffprobe${ext}`)],
    ]
  }
  const d = api.dirname(p)
  const base = api.basename(p)
  const sibling = (name) => (d && d !== '.' ? api.join(d, name) : name)
  if (/^ffprobe(?:\.exe)?$/i.test(base)) {
    const probeExt = /\.exe$/i.test(base) ? '.exe' : ext
    const pairs = [[sibling(`ffmpeg${probeExt}`), p]]
    if (platform === 'win32' && !/\.exe$/i.test(base)) {
      pairs.push([sibling('ffmpeg.exe'), `${p}.exe`])
    }
    return pairs
  }
  const probeName = `ffprobe${/\.exe$/i.test(base) ? '.exe' : ext}`
  const pairs = [[p, sibling(probeName)]]
  if (platform === 'win32' && !/\.exe$/i.test(base)) {
    pairs.push([`${p}.exe`, sibling('ffprobe.exe')])
  }
  return pairs
}

function collectFallbackPairs(platform, env, homeDir, wingetPackageDirs) {
  const api = pathApiFor(platform, homeDir)
  const isWin = platform === 'win32'
  const ext = isWin ? '.exe' : ''
  const seen = new Set()
  const dirs = []
  const addDir = (dir) => {
    const trimmed = String(dir ?? '').trim()
    if (!trimmed) return
    const key = isWin ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) return
    seen.add(key)
    dirs.push(trimmed)
  }

  addDir(resolveManagedFfmpegDir({ env, homeDir, platform }))
  if (isWin) {
    const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir
    const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
    const programFiles = normalizeConfiguredPath(env?.ProgramFiles || env?.PROGRAMFILES) || 'C:\\Program Files'
    const programFilesX86 = normalizeConfiguredPath(env?.['ProgramFiles(x86)']) || 'C:\\Program Files (x86)'
    const programData = normalizeConfiguredPath(env?.ProgramData) || 'C:\\ProgramData'
    if (localAppData) {
      addDir(api.join(localAppData, 'Microsoft', 'WinGet', 'Links'))
      for (const pkgBin of wingetPackageDirs) addDir(pkgBin)
      addDir(api.join(localAppData, 'Programs', 'ffmpeg', 'bin'))
    }
    const scoop = normalizeConfiguredPath(env?.SCOOP)
    if (scoop) addDir(api.join(scoop, 'shims'))
    if (userProfile) addDir(api.join(userProfile, 'scoop', 'shims'))
    const choco = normalizeConfiguredPath(env?.ChocolateyInstall)
    if (choco) addDir(api.join(choco, 'bin'))
    if (programData) addDir(api.join(programData, 'chocolatey', 'bin'))
    addDir('C:\\ffmpeg\\bin')
    addDir(api.join(programFiles, 'ffmpeg', 'bin'))
    addDir(api.join(programFilesX86, 'ffmpeg', 'bin'))
  } else {
    const localBin = api.join(normalizeConfiguredPath(env?.HOME) || homeDir, '.local', 'bin')
    for (const dir of [localBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      addDir(dir)
    }
  }

  const pairs = []
  // Managed dir precedes PATH, which precedes generic platform fallback directories.
  const [managed, ...rest] = dirs
  if (managed) pairs.push([api.join(managed, `ffmpeg${ext}`), api.join(managed, `ffprobe${ext}`)])
  pairs.push([`ffmpeg${ext}`, `ffprobe${ext}`])
  for (const dir of rest) {
    pairs.push([api.join(dir, `ffmpeg${ext}`), api.join(dir, `ffprobe${ext}`)])
  }
  return pairs
}

function scanWinGetSync(env, homeDir) {
  const api = path.win32
  const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir
  const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
  if (!localAppData) return []
  const packagesDir = api.join(localAppData, 'Microsoft', 'WinGet', 'Packages')
  const out = []
  try {
    const entries = readdirSync(packagesDir, { withFileTypes: true })
    let count = 0
    for (const entry of entries) {
      if (count >= MAX_WINGET_SCAN_ENTRIES) break
      if (!entry?.isDirectory?.() || !/ffmpeg/i.test(entry.name)) continue
      count += 1
      const pkgRoot = api.join(packagesDir, entry.name)
      out.push(api.join(pkgRoot, 'bin'), pkgRoot)
      try {
        let subCount = 0
        for (const sub of readdirSync(pkgRoot, { withFileTypes: true })) {
          if (subCount >= 8) break
          if (!sub?.isDirectory?.()) continue
          subCount += 1
          out.push(api.join(pkgRoot, sub.name, 'bin'))
        }
      } catch (err) {
        if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
          console.warn('[omnimux-video] WinGet subdir scan warning:', err?.code ?? err)
        }
      }
    }
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
      console.warn('[omnimux-video] WinGet scan warning:', err?.code ?? err)
    }
  }
  return out
}

async function scanWinGetAsync(env, homeDir, readdirFn = readdir) {
  const api = path.win32
  const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir
  const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
  if (!localAppData) return []
  const packagesDir = api.join(localAppData, 'Microsoft', 'WinGet', 'Packages')
  const out = []
  try {
    const entries = await readdirFn(packagesDir, { withFileTypes: true })
    let count = 0
    for (const entry of entries) {
      if (count >= MAX_WINGET_SCAN_ENTRIES) break
      if (!entry?.isDirectory?.() || !/ffmpeg/i.test(entry.name)) continue
      count += 1
      const pkgRoot = api.join(packagesDir, entry.name)
      out.push(api.join(pkgRoot, 'bin'), pkgRoot)
      try {
        let subCount = 0
        for (const sub of await readdirFn(pkgRoot, { withFileTypes: true })) {
          if (subCount >= 8) break
          if (!sub?.isDirectory?.()) continue
          subCount += 1
          out.push(api.join(pkgRoot, sub.name, 'bin'))
        }
      } catch (err) {
        if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
          console.warn('[omnimux-video] WinGet subdir scan warning:', err?.code ?? err)
        }
      }
    }
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
      console.warn('[omnimux-video] WinGet scan warning:', err?.code ?? err)
    }
  }
  return out
}

/**
 * Return the fallback binary names/paths for a given ffmpegPath.
 * Empty path → PATH (`ffmpeg` / `ffprobe`). A directory → join `ffmpeg` /
 * `ffprobe` inside it; a file path → sibling ffprobe in same dir.
 * @param {string} ffmpegPath
 * @param {{ platform?: string }} [opts]
 * @returns {{ ffmpeg: string, ffprobe: string }}
 */
export function resolveBinaryPaths(ffmpegPath, { platform = process.platform } = {}) {
  const p = normalizeConfiguredPath(ffmpegPath)
  const ext = platform === 'win32' ? '.exe' : ''
  if (!p) return { ffmpeg: `ffmpeg${ext}`, ffprobe: `ffprobe${ext}` }
  let isDir = false
  try {
    isDir = statSync(p).isDirectory()
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      console.warn('[omnimux-video] stat configured ffmpegPath warning:', err?.code ?? err)
    }
    isDir = false
  }
  const [pair] = buildFilePairsFromConfigured(p, isDir, platform)
  return { ffmpeg: pair[0], ffprobe: pair[1] }
}

/**
 * Probe ffmpeg / ffprobe once (sync so `apply()` can stay synchronous).
 * A missing binary yields `missing: true` and never throws.
 * @param {{ ffmpegPath?: string, platform?: string, env?: Record<string, string | undefined>, homeDir?: string }} [opts]
 * @returns {{ ffmpeg: string, ffprobe: string, version: string | null, missing: boolean }}
 */
export function resolveBin({ ffmpegPath, platform = process.platform, env = process.env, homeDir = homedir() } = {}) {
  const rawExplicit = typeof ffmpegPath === 'string' && ffmpegPath.trim() !== ''
  const cleaned = normalizeConfiguredPath(ffmpegPath)
  const { ffmpeg, ffprobe } = resolveBinaryPaths(cleaned, { platform })
  const result = { ffmpeg, ffprobe, version: null, missing: true }
  if (rawExplicit && !cleaned) return result

  const tryProbe = (f, pr) => {
    try {
      const v = spawnSync(f, ['-version'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      if (v.status !== 0) return null
      const p = spawnSync(pr, ['-version'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
      if (p.status !== 0) return null
      return {
        ffmpeg: f,
        ffprobe: pr,
        version: parseVersion(v.stdout),
        missing: false,
      }
    } catch (err) {
      if (err?.code && err.code !== 'ENOENT') {
        console.warn('[omnimux-video] ffmpeg sync probe warning:', err?.code ?? err)
      }
      return null
    }
  }

  if (cleaned) {
    let isDir = false
    try {
      isDir = statSync(cleaned).isDirectory()
    } catch (err) {
      if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        console.warn('[omnimux-video] stat configured ffmpegPath warning:', err?.code ?? err)
      }
      isDir = false
    }
    for (const [f, pr] of buildFilePairsFromConfigured(cleaned, isDir, platform)) {
      const hit = tryProbe(f, pr)
      if (hit) return hit
    }
    return result
  }

  const wingetDirs = platform === 'win32' ? scanWinGetSync(env, homeDir) : []
  for (const [f, pr] of collectFallbackPairs(platform, env, homeDir, wingetDirs)) {
    const hit = tryProbe(f, pr)
    if (hit) return hit
  }

  return result
}

/**
 * Async variant of `resolveBinaryPaths` for runtime retries without `statSync`.
 * @param {string} ffmpegPath
 * @param {{ platform?: string, statFn?: typeof stat }} [opts]
 * @returns {Promise<{ ffmpeg: string, ffprobe: string }>}
 */
export async function resolveBinaryPathsAsync(ffmpegPath, { platform = process.platform, statFn = stat } = {}) {
  const p = normalizeConfiguredPath(ffmpegPath)
  const ext = platform === 'win32' ? '.exe' : ''
  if (!p) return { ffmpeg: `ffmpeg${ext}`, ffprobe: `ffprobe${ext}` }
  let isDir = false
  try {
    isDir = (await statFn(p)).isDirectory()
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      console.warn('[omnimux-video] async stat configured ffmpegPath warning:', err?.code ?? err)
    }
    isDir = false
  }
  const [pair] = buildFilePairsFromConfigured(p, isDir, platform)
  return { ffmpeg: pair[0], ffprobe: pair[1] }
}

/**
 * Non-blocking ffmpeg / ffprobe probe for runtime retries on `execute()`.
 * Never blocks the event loop with `spawnSync` or `statSync`.
 * @param {{ ffmpegPath?: string, platform?: string, env?: Record<string, string | undefined>, homeDir?: string, statFn?: typeof stat, readdirFn?: typeof readdir, runChild?: typeof defaultRunChild, procs?: Set<unknown>, signal?: AbortSignal | null }} [opts]
 * @returns {Promise<{ ffmpeg: string, ffprobe: string, version: string | null, missing: boolean }>}
 */
export async function resolveBinAsync({
  ffmpegPath,
  platform = process.platform,
  env = process.env,
  homeDir = homedir(),
  statFn = stat,
  readdirFn = readdir,
  runChild,
  procs,
  signal,
} = {}) {
  const rawExplicit = typeof ffmpegPath === 'string' && ffmpegPath.trim() !== ''
  const cleaned = normalizeConfiguredPath(ffmpegPath)
  const { ffmpeg, ffprobe } = await resolveBinaryPathsAsync(cleaned, { platform, statFn })
  const result = { ffmpeg, ffprobe, version: null, missing: true }
  if ((rawExplicit && !cleaned) || signal?.aborted) return result

  const tryProbe = async (f, pr) => {
    if (signal?.aborted) return null
    try {
      const v = await runControlled({ cmd: f, args: ['-version'], timeoutMs: 15000, runChild, procs, signal })
      if (signal?.aborted) return null
      await runControlled({ cmd: pr, args: ['-version'], timeoutMs: 15000, runChild, procs, signal })
      return {
        ffmpeg: f,
        ffprobe: pr,
        version: parseVersion(v.stdout),
        missing: false,
      }
    } catch (err) {
      if (err?.code === 'video-canceled') throw err
      return null
    }
  }

  if (cleaned) {
    let isDir = false
    try {
      isDir = (await statFn(cleaned)).isDirectory()
    } catch (err) {
      if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        console.warn('[omnimux-video] async stat configured ffmpegPath warning:', err?.code ?? err)
      }
      isDir = false
    }
    for (const [f, pr] of buildFilePairsFromConfigured(cleaned, isDir, platform)) {
      const hit = await tryProbe(f, pr)
      if (hit) return hit
    }
    return result
  }

  const wingetDirs = platform === 'win32' ? await scanWinGetAsync(env, homeDir, readdirFn) : []
  for (const [f, pr] of collectFallbackPairs(platform, env, homeDir, wingetDirs)) {
    const hit = await tryProbe(f, pr)
    if (hit) return hit
  }

  return result
}

/**
 * Default async child runner. Returns `{ child, done }` where `done`
 * resolves to `{ code, stdout, stderr }`. Extraction into its own function
 * lets tests inject a mock `runChild` without a real binary.
 *
 * @param {string} cmd
 * @param {string[]} args
 * @returns {{ child: import('node:child_process').ChildProcess, done: Promise<{ code: number | null, stdout: string, stderr: string }> }}
 */
export function defaultRunChild(cmd, args) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stdout = ''
  let stderr = ''
  if (child.stdout) child.stdout.on('data', (d) => { stdout += d })
  if (child.stderr) child.stderr.on('data', (d) => { stderr += d })
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
  return { child, done }
}

/**
 * Shared controlled runner: handles timeout, external AbortSignal, process
 * registry, non-zero exit mapping to a VideoError.
 *
 * @param {{
 *   cmd: string,
 *   args: string[],
 *   timeoutMs?: number,
 *   signal?: AbortSignal | null,
 *   procs?: Set<unknown>,
 *   runChild?: typeof defaultRunChild,
 *   failCode?: string,
 *   cancelCode?: string,
 *   timeoutCode?: string,
 *   loglevel?: string,
 * }} opts
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export async function runControlled(opts) {
  const {
    cmd,
    args = [],
    timeoutMs = 0,
    signal = null,
    procs,
    runChild,
    failCode = 'video-ffmpeg-failed',
    cancelCode = 'video-canceled',
    timeoutCode = 'video-timeout',
  } = opts
  const run = runChild || defaultRunChild
  if (signal?.aborted) {
    throw new VideoError(cancelCode, `'${cmd}' canceled`)
  }
  const { child, done } = run(cmd, args)
  if (child && procs) procs.add(child)

  let timedOut = false
  let aborted = Boolean(signal?.aborted)
  let onAbort = null
  let timer = null
  // Graceful-stop escalation (PRD §5.3): SIGTERM first, then SIGKILL 1s later
  // only if the child has not exited. `done` resolving marks exit so we never
  // re-signal a finished child.
  let childExited = false
  done.then(() => { childExited = true }).catch(() => { childExited = true })
  let escalateTimer = null
  const stopChild = () => {
    if (!child || childExited) return
    try { child.kill('SIGTERM') } catch { /* already gone */ }
    if (escalateTimer) clearTimeout(escalateTimer)
    escalateTimer = setTimeout(() => {
      if (!childExited) {
        try { child.kill('SIGKILL') } catch { /* already gone */ }
      }
    }, 1000)
  }

  const cleanup = () => {
    if (timer) { clearTimeout(timer); timer = null }
    if (escalateTimer) { clearTimeout(escalateTimer); escalateTimer = null }
    if (signal && onAbort && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort)
    }
    if (child && procs) procs.delete(child)
  }
  onAbort = () => { aborted = true; stopChild() }
  if (typeof signal?.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true })
  }
  if (signal?.aborted) stopChild()
  if (timeoutMs > 0) timer = setTimeout(() => { timedOut = true; stopChild() }, timeoutMs)

  try {
    const { code, stdout, stderr } = await done
    if (aborted) {
      throw new VideoError(cancelCode, `'${cmd}' canceled`, { stderrTail: truncateTail(String(stderr), 800) })
    }
    if (timedOut) {
      throw new VideoError(timeoutCode, `'${cmd}' timed out after ${timeoutMs}ms`, {
        stderrTail: truncateTail(String(stderr), 800),
      })
    }
    if (child && typeof child?.killedOnAbort === 'number') {
      // (unused sentinel; kept for symmetry if a mocked child reports a flag)
    }
    if (code !== 0) {
      throw new VideoError(failCode, `'${cmd}' exited (${code}): ${truncateTail(String(stderr), 800)}`, {
        stderrTail: truncateTail(String(stderr), 800),
      })
    }
    return { code: 0, stdout: String(stdout), stderr: String(stderr) }
  } catch (error) {
    if (error instanceof VideoError) throw error
    throw new VideoError(failCode, `'${cmd}' failed to run: ${truncateTail(String(error), 800)}`, {
      stderrTail: truncateTail(String(error), 800),
    })
  } finally {
    cleanup()
  }
}

export const FFMPEG_PROTOCOL_WHITELIST = 'file,pipe'

/**
 * Inject `-protocol_whitelist file,pipe` immediately before every `-i` input
 * so FFmpeg never opens network/nested protocols (http, tcp, rtmp, concat:,
 * subfile:, etc.) on any input (including multi-input graphs and playlists).
 * @param {string[]} args
 * @returns {string[]}
 */
export function applyInputProtocolWhitelist(args) {
  const src = Array.isArray(args) ? args : []
  const out = []
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] === '-i') {
      const alreadySet = out.length >= 2 && out[out.length - 2] === '-protocol_whitelist' && out[out.length - 1] === FFMPEG_PROTOCOL_WHITELIST
      if (!alreadySet) {
        out.push('-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST)
      }
    }
    out.push(src[i])
  }
  return out
}

/**
 * Run ffmpeg. The spawn layer prepends `-hide_banner -loglevel <level> -y` and
 * restricts every `-i` input to `-protocol_whitelist file,pipe`; capability
 * modules MUST NOT add those themselves (nor `-y`). Default level is `error`
 * (keeps unrelated capabilities quiet); scene detection needs `info` so
 * `showinfo`'s `pts_time` lines reach stderr.
 *
 * @param {{ bin: { ffmpeg: string }, args: string[], timeoutMs?: number, signal?: AbortSignal, procs?: Set<unknown>, runChild?: typeof defaultRunChild, loglevel?: string }} opts
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export async function spawnFfmpeg({ bin, args, timeoutMs, signal, procs, runChild, loglevel = 'error' }) {
  return runControlled({
    cmd: bin.ffmpeg ?? bin,
    args: ['-hide_banner', '-loglevel', loglevel, '-y', ...applyInputProtocolWhitelist(args)],
    timeoutMs,
    signal,
    procs,
    runChild,
    failCode: 'video-ffmpeg-failed',
  })
}

/**
 * Run ffprobe. Returns the stdout text on success; throws on non-zero.
 * Prefix `-hide_banner -loglevel error -protocol_whitelist file,pipe`.
 *
 * @param {{ bin: { ffprobe: string }, args: string[], timeoutMs?: number, signal?: AbortSignal, procs?: Set<unknown>, runChild?: typeof defaultRunChild }} opts
 * @returns {Promise<string>}
 */
export async function spawnFfprobe({ bin, args, timeoutMs, signal, procs, runChild }) {
  const out = await runControlled({
    cmd: bin.ffprobe ?? bin,
    args: ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST, ...(args || [])],
    timeoutMs,
    signal,
    procs,
    runChild,
    failCode: 'video-ffmpeg-failed',
  })
  return out.stdout
}

/**
 * Kill every tracked child (used on plugin unload via ctx.effect).
 * @param {Set<unknown>} procs
 */
export function killAll(procs) {
  if (!procs) return
  for (const child of procs) {
    try {
      child.kill('SIGKILL')
    } catch (err) {
      if (err?.code && err.code !== 'ESRCH') {
        console.warn('[omnimux-video] killAll SIGKILL warning:', err?.code ?? err)
      }
    }
  }
}

export const DEFAULT_MAX_RAW_STDOUT_BYTES = 128 * 1024 * 1024
const MAX_BUFFER_STDERR_BYTES = 32 * 1024

function appendStderrTail(state, chunk) {
  const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk || ''), 'utf8')
  if (buf.length === 0) return
  state.chunks.push(buf)
  state.bytes += buf.length
  while (state.bytes > MAX_BUFFER_STDERR_BYTES && state.chunks.length > 1) {
    const dropped = state.chunks.shift()
    state.bytes -= dropped.length
  }
  if (state.bytes > MAX_BUFFER_STDERR_BYTES && state.chunks.length === 1) {
    const single = state.chunks[0]
    state.chunks[0] = single.subarray(single.length - MAX_BUFFER_STDERR_BYTES)
    state.bytes = state.chunks[0].length
  }
}

function readStderrTail(state) {
  if (state.chunks.length === 0) return ''
  return Buffer.concat(state.chunks).toString('utf8')
}

function signalChild(child, sig, label) {
  try {
    child.kill(sig)
  } catch (err) {
    if (err?.code && err.code !== 'ESRCH') {
      console.warn(`[omnimux-video] ${label} ${sig} warning:`, err?.code ?? err)
    }
  }
}

/**
 * Default binary stdout child runner with hard memory cap and bounded stderr tail.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ maxStdoutBytes?: number }} [opts]
 */
export function defaultRunChildBuffer(cmd, args, { maxStdoutBytes = DEFAULT_MAX_RAW_STDOUT_BYTES } = {}) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  /** @type {Buffer[]} */
  const chunks = []
  let totalBytes = 0
  let overflowError = null
  const stderrState = { chunks: [], bytes: 0 }
  let exited = false
  let escalateTimer = null

  const terminateChild = () => {
    if (exited) return
    signalChild(child, 'SIGTERM', 'runChildBuffer')
    if (!escalateTimer) {
      escalateTimer = setTimeout(() => {
        if (!exited) {
          signalChild(child, 'SIGKILL', 'runChildBuffer')
        }
      }, 1000)
      if (typeof escalateTimer.unref === 'function') escalateTimer.unref()
    }
  }

  if (child.stdout) {
    child.stdout.on('data', (d) => {
      if (overflowError) return
      const buf = Buffer.isBuffer(d) ? d : Buffer.from(d)
      totalBytes += buf.length
      if (totalBytes > maxStdoutBytes) {
        overflowError = new VideoError(
          'video-ffmpeg-failed',
          `'${cmd}' raw stdout exceeded ${maxStdoutBytes} byte limit`,
        )
        chunks.length = 0
        terminateChild()
        return
      }
      chunks.push(buf)
    })
  }
  if (child.stderr) {
    child.stderr.on('data', (d) => appendStderrTail(stderrState, d))
  }

  const done = new Promise((resolve, reject) => {
    child.on('error', (err) => {
      exited = true
      if (escalateTimer) { clearTimeout(escalateTimer); escalateTimer = null }
      reject(overflowError || err)
    })
    child.on('close', (code) => {
      exited = true
      if (escalateTimer) { clearTimeout(escalateTimer); escalateTimer = null }
      if (overflowError) {
        reject(overflowError)
        return
      }
      resolve({
        code: code ?? -1,
        stdout: chunks.length === 0 ? Buffer.alloc(0) : Buffer.concat(chunks, totalBytes),
        stderr: readStderrTail(stderrState),
      })
    })
  })
  return { child, done }
}

/**
 * Run ffmpeg and return raw binary stdout (Buffer), enforcing protocol whitelist,
 * AbortSignal, timeout, process tracking, and maxStdoutBytes cap.
 *
 * @param {{
 *   bin: { ffmpeg: string },
 *   args: string[],
 *   timeoutMs?: number,
 *   signal?: AbortSignal | null,
 *   procs?: Set<unknown>,
 *   runChild?: (cmd: string, args: string[], opts?: { maxStdoutBytes?: number }) => { child: any, done: Promise<{ code: number | null, stdout: Buffer | string, stderr: string }> },
 *   maxStdoutBytes?: number,
 *   loglevel?: string,
 * }} opts
 * @returns {Promise<{ code: number, stdout: Buffer, stderr: string }>}
 */
export async function spawnFfmpegBuffer({
  bin,
  args,
  timeoutMs = 0,
  signal = null,
  procs,
  runChild,
  maxStdoutBytes = DEFAULT_MAX_RAW_STDOUT_BYTES,
  loglevel = 'error',
}) {
  const cmd = bin.ffmpeg ?? bin
  const fullArgs = ['-hide_banner', '-loglevel', loglevel, '-y', ...applyInputProtocolWhitelist(args)]
  if (signal?.aborted) {
    throw new VideoError('video-canceled', `'${cmd}' canceled`)
  }
  const run = runChild || defaultRunChildBuffer
  const { child, done } = run(cmd, fullArgs, { maxStdoutBytes })
  if (child && procs) procs.add(child)

  let timedOut = false
  let aborted = Boolean(signal?.aborted)
  let childExited = false
  let timer = null
  let escalateTimer = null
  done.then(() => { childExited = true }).catch(() => { childExited = true })

  const stopChild = () => {
    if (!child || childExited) return
    signalChild(child, 'SIGTERM', 'spawnFfmpegBuffer')
    if (escalateTimer) clearTimeout(escalateTimer)
    escalateTimer = setTimeout(() => {
      if (!childExited) {
        signalChild(child, 'SIGKILL', 'spawnFfmpegBuffer')
      }
    }, 1000)
    if (typeof escalateTimer.unref === 'function') escalateTimer.unref()
  }

  const onAbort = () => { aborted = true; stopChild() }
  if (typeof signal?.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true })
  }
  if (signal?.aborted) stopChild()
  if (timeoutMs > 0) {
    timer = setTimeout(() => { timedOut = true; stopChild() }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  try {
    const { code, stdout, stderr } = await done
    if (aborted) {
      throw new VideoError('video-canceled', `'${cmd}' canceled`, { stderrTail: truncateTail(String(stderr), 800) })
    }
    if (timedOut) {
      throw new VideoError('video-timeout', `'${cmd}' timed out after ${timeoutMs}ms`, {
        stderrTail: truncateTail(String(stderr), 800),
      })
    }
    if (code !== 0) {
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' exited (${code}): ${truncateTail(String(stderr), 800)}`, {
        stderrTail: truncateTail(String(stderr), 800),
      })
    }
    const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '')
    if (buf.length > maxStdoutBytes) {
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' raw stdout exceeded ${maxStdoutBytes} byte limit`)
    }
    return { code: 0, stdout: buf, stderr: String(stderr || '') }
  } catch (error) {
    if (error instanceof VideoError && (error.code === 'video-canceled' || error.code === 'video-timeout')) {
      throw error
    }
    if (aborted) {
      throw new VideoError('video-canceled', `'${cmd}' canceled`)
    }
    if (timedOut) {
      throw new VideoError('video-timeout', `'${cmd}' timed out after ${timeoutMs}ms`)
    }
    if (error instanceof VideoError) throw error
    throw new VideoError('video-ffmpeg-failed', `'${cmd}' failed to run: ${truncateTail(String(error), 800)}`, {
      stderrTail: truncateTail(String(error), 800),
    })
  } finally {
    if (timer) clearTimeout(timer)
    if (escalateTimer) clearTimeout(escalateTimer)
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort)
    }
    if (child && procs) procs.delete(child)
  }
}

function writeBufferWithBackpressure(stream, buf) {
  if (!stream || stream.destroyed || stream.writableEnded) {
    return Promise.resolve(false)
  }
  if (stream.write(buf)) return Promise.resolve(true)
  return new Promise((resolve, reject) => {
    const onDrain = () => { cleanup(); resolve(true) }
    const onClose = () => { cleanup(); resolve(false) }
    const onError = (err) => { cleanup(); reject(err) }
    const cleanup = () => {
      stream.off('drain', onDrain)
      stream.off('close', onClose)
      stream.off('error', onError)
    }
    stream.once('drain', onDrain)
    stream.once('close', onClose)
    stream.once('error', onError)
  })
}

/**
 * Stream rawvideo frames from a decoder ffmpeg into an encoder ffmpeg in O(1) memory,
 * repeating/dropping each source frame according to a monotonic non-decreasing `frameMap`.
 *
 * @param {{
 *   bin: { ffmpeg: string },
 *   decodeArgs: string[],
 *   encodeArgs: string[],
 *   frameBytes: number,
 *   frameMap: number[],
 *   timeoutMs?: number,
 *   signal?: AbortSignal | null,
 *   procs?: Set<unknown>,
 *   loglevel?: string,
 * }} opts
 */
export async function spawnFfmpegRawPipe({
  bin,
  decodeArgs,
  encodeArgs,
  frameBytes,
  frameMap,
  timeoutMs = 0,
  signal = null,
  procs,
  loglevel = 'error',
}) {
  if (!Number.isInteger(frameBytes) || frameBytes <= 0) {
    throw new VideoError('video-invalid-input', 'spawnFfmpegRawPipe requires positive integer frameBytes')
  }
  if (!Array.isArray(frameMap) || frameMap.length === 0) {
    throw new VideoError('video-invalid-input', 'spawnFfmpegRawPipe requires non-empty frameMap')
  }
  /** @type {Map<number, number>} */
  const needCounts = new Map()
  let prevIdx = -1
  let maxNeededFrame = -1
  for (let i = 0; i < frameMap.length; i += 1) {
    const idx = frameMap[i]
    if (!Number.isInteger(idx) || idx < 0) {
      throw new VideoError('video-invalid-input', `frameMap[${i}] must be a non-negative integer`)
    }
    if (idx < prevIdx) {
      throw new VideoError('video-invalid-input', 'frameMap must be monotonically non-decreasing')
    }
    prevIdx = idx
    if (idx > maxNeededFrame) maxNeededFrame = idx
    needCounts.set(idx, (needCounts.get(idx) ?? 0) + 1)
  }

  const cmd = bin.ffmpeg ?? bin
  if (signal?.aborted) {
    throw new VideoError('video-canceled', `'${cmd}' canceled`)
  }

  const decArgs = ['-hide_banner', '-loglevel', loglevel, '-y', ...applyInputProtocolWhitelist(decodeArgs)]
  const encArgs = ['-hide_banner', '-loglevel', loglevel, '-y', ...applyInputProtocolWhitelist(encodeArgs)]
  const decoder = spawn(cmd, decArgs, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let encoder
  try {
    encoder = spawn(cmd, encArgs, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  } catch (err) {
    signalChild(decoder, 'SIGKILL', 'spawnFfmpegRawPipe:spawn-cleanup')
    throw new VideoError('video-ffmpeg-failed', `'${cmd}' encoder failed to spawn: ${truncateTail(String(err), 800)}`)
  }
  if (procs) {
    procs.add(decoder)
    procs.add(encoder)
  }

  const decStderr = { chunks: [], bytes: 0 }
  const encStderr = { chunks: [], bytes: 0 }
  if (decoder.stderr) decoder.stderr.on('data', (d) => appendStderrTail(decStderr, d))
  if (encoder.stderr) encoder.stderr.on('data', (d) => appendStderrTail(encStderr, d))
  if (encoder.stdout) encoder.stdout.resume()

  let decExited = false
  let encExited = false
  let aborted = Boolean(signal?.aborted)
  let timedOut = false
  let earlyStoppedDecoder = false
  let pipeError = null
  const escalators = []

  const stopProc = (child, isExitedFn) => {
    if (!child || isExitedFn()) return
    signalChild(child, 'SIGTERM', 'spawnFfmpegRawPipe')
    const esc = setTimeout(() => {
      if (!isExitedFn()) {
        signalChild(child, 'SIGKILL', 'spawnFfmpegRawPipe')
      }
    }, 1000)
    if (typeof esc.unref === 'function') esc.unref()
    escalators.push(esc)
  }

  const decDone = new Promise((resolve) => {
    decoder.once('error', (err) => {
      decExited = true
      resolve({ code: -1, error: err })
    })
    decoder.once('close', (code) => {
      decExited = true
      resolve({ code: code ?? -1, error: null })
    })
  })
  const encDone = new Promise((resolve) => {
    encoder.once('error', (err) => {
      encExited = true
      resolve({ code: -1, error: err })
    })
    encoder.once('close', (code) => {
      encExited = true
      resolve({ code: code ?? -1, error: null })
    })
  })

  if (encoder.stdin) {
    encoder.stdin.on('error', (err) => {
      if (!pipeError) pipeError = err
    })
  }

  const stopBoth = () => {
    stopProc(decoder, () => decExited)
    stopProc(encoder, () => encExited)
  }
  const onAbort = () => { aborted = true; stopBoth() }
  if (typeof signal?.addEventListener === 'function') {
    signal.addEventListener('abort', onAbort, { once: true })
  }
  let timer = null
  if (timeoutMs > 0) {
    timer = setTimeout(() => { timedOut = true; stopBoth() }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  try {
    const frameBuf = Buffer.allocUnsafe(frameBytes)
    let fill = 0
    let srcIdx = 0
    let written = 0
    let encoderClosed = false
    /** @type {Buffer | null} */
    let lastFrame = null

    try {
      for await (const rawChunk of decoder.stdout) {
        if (aborted || timedOut || earlyStoppedDecoder || encoderClosed || pipeError) break
        const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk)
        let cursor = 0
        while (cursor < chunk.length) {
          const take = Math.min(frameBytes - fill, chunk.length - cursor)
          chunk.copy(frameBuf, fill, cursor, cursor + take)
          fill += take
          cursor += take
          if (fill === frameBytes) {
            fill = 0
            const count = needCounts.get(srcIdx) ?? 0
            if (count > 0) {
              const snapshot = Buffer.from(frameBuf)
              lastFrame = snapshot
              for (let r = 0; r < count; r += 1) {
                if (aborted || timedOut || pipeError) break
                const ok = await writeBufferWithBackpressure(encoder.stdin, snapshot)
                if (!ok) {
                  encoderClosed = true
                  earlyStoppedDecoder = true
                  decoder.stdout.pause()
                  stopProc(decoder, () => decExited)
                  break
                }
                written += 1
              }
            }
            if (encoderClosed || pipeError) break
            srcIdx += 1
            if (srcIdx > maxNeededFrame) {
              earlyStoppedDecoder = true
              decoder.stdout.pause()
              stopProc(decoder, () => decExited)
              break
            }
          }
        }
        if (earlyStoppedDecoder || encoderClosed || pipeError) break
      }
    } catch (err) {
      if (!earlyStoppedDecoder && !aborted && !timedOut) {
        pipeError = err
        stopBoth()
      }
    }

    if (!aborted && !timedOut && !pipeError && !encoderClosed && lastFrame !== null) {
      while (written < frameMap.length && !aborted && !timedOut) {
        const ok = await writeBufferWithBackpressure(encoder.stdin, lastFrame)
        if (!ok) {
          encoderClosed = true
          break
        }
        written += 1
      }
    }

    if (encoder.stdin && !encoder.stdin.destroyed && !encoder.stdin.writableEnded) {
      encoder.stdin.end()
    }

    const [decRes, encRes] = await Promise.all([decDone, encDone])
    if (aborted) {
      throw new VideoError('video-canceled', `'${cmd}' canceled`, { stderrTail: truncateTail(readStderrTail(encStderr) || readStderrTail(decStderr), 800) })
    }
    if (timedOut) {
      throw new VideoError('video-timeout', `'${cmd}' timed out after ${timeoutMs}ms`, {
        stderrTail: truncateTail(readStderrTail(encStderr) || readStderrTail(decStderr), 800),
      })
    }
    if (written === 0) {
      const detail = readStderrTail(decStderr) || readStderrTail(encStderr) || String(decRes.error || pipeError || 'no frames decoded')
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' raw pipe produced 0 frames: ${truncateTail(detail, 800)}`, {
        stderrTail: truncateTail(detail, 800),
      })
    }
    if (!earlyStoppedDecoder && (decRes.error || decRes.code !== 0)) {
      const detail = readStderrTail(decStderr) || String(decRes.error || '')
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' decoder exited (${decRes.code}): ${truncateTail(detail, 800)}`, {
        stderrTail: truncateTail(detail, 800),
      })
    }
    if (encRes.error || encRes.code !== 0) {
      const detail = readStderrTail(encStderr) || String(encRes.error || pipeError || '')
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' encoder exited (${encRes.code}): ${truncateTail(detail, 800)}`, {
        stderrTail: truncateTail(detail, 800),
      })
    }
    if (written < frameMap.length) {
      throw new VideoError('video-ffmpeg-failed', `'${cmd}' raw pipe wrote ${written}/${frameMap.length} frames`)
    }
    return { written, sourceFramesRead: srcIdx }
  } finally {
    if (timer) clearTimeout(timer)
    for (const esc of escalators) clearTimeout(esc)
    if (signal && typeof signal.removeEventListener === 'function') {
      signal.removeEventListener('abort', onAbort)
    }
    stopBoth()
    if (procs) {
      procs.delete(decoder)
      procs.delete(encoder)
    }
  }
}