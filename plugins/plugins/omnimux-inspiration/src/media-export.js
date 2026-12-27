import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { detectExt, downloadMedia } from './downloader.js'
import { isReviewedSocialMediaCdnHost } from './url-policy.js'

const { basename, extname, join } = path

/**
 * Export one social post out of the page into a file the user can pick up.
 *
 * The browser extension asks for exactly two shapes: the watermark-free video
 * itself, and the soundtrack of that same video. Both end up in the platform
 * Downloads folder — a location the user already knows how to open — and the
 * audio path takes a detour through a scratch directory because the soundtrack
 * has to be pulled out of the downloaded container first.
 *
 * Nothing here writes a partial file into the destination: a download that
 * fails, or an extraction that fails, leaves the destination exactly as it was.
 *
 * @module
 */

/** The two exports the extension may ask for. */
export const EXPORT_KIND = Object.freeze({ video: 'video', audio: 'audio' })

/** Environment override for the destination folder. */
export const DOWNLOADS_DIR_ENV = 'OMNIMUX_DOWNLOADS_DIR'

/** Environment override for the ffmpeg executable (primary). */
export const FFMPEG_PATH_ENV = 'OMNIMUX_FFMPEG_PATH'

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

function normalizeConfiguredPath(raw) {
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

function inspectConfiguredValue(raw) {
  if (raw === undefined || raw === null) return { present: false, ok: true, value: '' }
  if (typeof raw !== 'string') return { present: true, ok: false, value: '' }
  if (raw.trim() === '') return { present: false, ok: true, value: '' }
  const cleaned = normalizeConfiguredPath(raw)
  return cleaned ? { present: true, ok: true, value: cleaned } : { present: true, ok: false, value: '' }
}

function inspectEnvOverride(env = process.env) {
  for (const key of FFMPEG_ENV_KEYS) {
    const inspected = inspectConfiguredValue(env?.[key])
    if (inspected.present) return inspected
  }
  return { present: false, ok: true, value: '' }
}

function expandConfiguredFfmpeg(configured, isDir, platform) {
  const api = pathApiFor(platform, configured)
  const isWin = platform === 'win32' || /\.exe$/i.test(configured) || api === path.win32
  const ext = isWin ? '.exe' : ''
  if (isDir) {
    return [api.join(configured, `ffmpeg${ext}`), api.join(configured, 'bin', `ffmpeg${ext}`)]
  }
  const base = api.basename(configured)
  const dir = api.dirname(configured)
  if (/^ffprobe(?:\.exe)?$/i.test(base)) {
    const pExt = /\.exe$/i.test(base) ? '.exe' : ext
    return [dir && dir !== '.' ? api.join(dir, `ffmpeg${pExt}`) : `ffmpeg${pExt}`]
  }
  return platform === 'win32' && !/\.exe$/i.test(base) ? [configured, `${configured}.exe`] : [configured]
}

function staticFallbackDirs(platform, env, homeDir) {
  const api = pathApiFor(platform, homeDir)
  const isWin = platform === 'win32'
  const dshHome = normalizeConfiguredPath(env?.DSH_HOME) || api.join(homeDir, '.dsh')
  const seen = new Set()
  const dirs = []
  const add = (dir) => {
    const trimmed = String(dir ?? '').trim()
    if (!trimmed) return
    const key = isWin ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) return
    seen.add(key)
    dirs.push(trimmed)
  }
  add(api.join(dshHome, ...MANAGED_FFMPEG_REL))
  if (isWin) {
    const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir
    const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
    const programFiles = normalizeConfiguredPath(env?.ProgramFiles || env?.PROGRAMFILES) || 'C:\\Program Files'
    const programFilesX86 = normalizeConfiguredPath(env?.['ProgramFiles(x86)']) || 'C:\\Program Files (x86)'
    const programData = normalizeConfiguredPath(env?.ProgramData) || 'C:\\ProgramData'
    if (localAppData) {
      add(api.join(localAppData, 'Microsoft', 'WinGet', 'Links'))
      add(api.join(localAppData, 'Programs', 'ffmpeg', 'bin'))
    }
    const scoop = normalizeConfiguredPath(env?.SCOOP)
    if (scoop) add(api.join(scoop, 'shims'))
    if (userProfile) add(api.join(userProfile, 'scoop', 'shims'))
    const choco = normalizeConfiguredPath(env?.ChocolateyInstall)
    if (choco) add(api.join(choco, 'bin'))
    if (programData) add(api.join(programData, 'chocolatey', 'bin'))
    add('C:\\ffmpeg\\bin')
    add(api.join(programFiles, 'ffmpeg', 'bin'))
    add(api.join(programFilesX86, 'ffmpeg', 'bin'))
  } else {
    const localBin = api.join(normalizeConfiguredPath(env?.HOME) || homeDir, '.local', 'bin')
    for (const dir of [localBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) add(dir)
  }
  return dirs
}

async function scanWinGetBinsAsync(env, homeDir, readdirFn = readdir) {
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
          console.warn('[omnimux-inspiration] WinGet subdir scan warning:', err?.code ?? err)
        }
      }
    }
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
      console.warn('[omnimux-inspiration] WinGet scan warning:', err?.code ?? err)
    }
  }
  return out
}

const FFMPEG_CACHE_TTL_MS = 30_000
/** @type {Map<string, { value: string, expiresAt: number }>} */
const ffmpegAsyncCache = new Map()

/**
 * Resolve the FFmpeg executable asynchronously, preferring Hub `ffmpegResolver` seam
 * and falling back across unified env vars and Windows/macOS/Linux standard directories.
 * @param {{
 *   ffmpegResolver?: { resolveAsync?: Function, getCached?: Function } | null,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   homeDir?: string,
 *   statFn?: typeof stat,
 *   readdirFn?: typeof readdir,
 *   existsFn?: typeof existsSync,
 * }} [opts]
 * @returns {Promise<string>}
 */
export async function resolveFfmpegBinaryAsync(opts = {}) {
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? (normalizeConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir())
  const cacheable = !opts.ffmpegResolver && !opts.statFn && !opts.readdirFn && !opts.existsFn
  const envKey = cacheable ? FFMPEG_ENV_KEYS.map((k) => env?.[k] ?? '').join('\0') : ''
  const cacheKey = cacheable ? `${platform}\0${homeDir}\0${envKey}` : ''
  if (cacheable) {
    const hit = ffmpegAsyncCache.get(cacheKey)
    if (hit && hit.expiresAt > Date.now()) return hit.value
  }
  const cacheReturn = (value) => {
    if (cacheable) ffmpegAsyncCache.set(cacheKey, { value, expiresAt: Date.now() + FFMPEG_CACHE_TTL_MS })
    return value
  }
  if (opts.ffmpegResolver && typeof opts.ffmpegResolver.resolveAsync === 'function') {
    const resolved = await opts.ffmpegResolver.resolveAsync({ requireFfprobe: false, platform })
    if (resolved && !resolved.missing && resolved.ffmpeg) return resolved.ffmpeg
    if (resolved?.missing && resolved.source && resolved.source !== 'none' && resolved.source !== 'auto') return ''
    if (resolved?.configuredPath) return resolved.ffmpeg || resolved.configuredPath
  }
  const api = pathApiFor(platform, homeDir)
  const ext = platform === 'win32' ? '.exe' : ''
  const existsFn = opts.existsFn ?? existsSync
  const envInspected = inspectEnvOverride(env)
  if (envInspected.present) {
    if (!envInspected.ok) return cacheReturn('')
    const envOverride = envInspected.value
    const statFn = opts.statFn ?? stat
    let isDir = false
    try {
      isDir = (await statFn(envOverride)).isDirectory()
    } catch (err) {
      if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
        console.warn('[omnimux-inspiration] stat env FFmpeg path warning:', err?.code ?? err)
      }
      isDir = false
    }
    const candidates = expandConfiguredFfmpeg(envOverride, isDir, platform)
    return cacheReturn(candidates.find((candidate) => existsFn(candidate)) ?? '')
  }
  const dirs = staticFallbackDirs(platform, env, homeDir)
  const [managedDir, ...platformDirs] = dirs
  if (managedDir) {
    const managedBin = api.join(managedDir, `ffmpeg${ext}`)
    if (existsFn(managedBin)) return cacheReturn(managedBin)
  }
  if (platform === 'win32') {
    const wingetDirs = await scanWinGetBinsAsync(env, homeDir, opts.readdirFn ?? readdir)
    for (const d of wingetDirs) {
      const candidate = api.join(d, `ffmpeg${ext}`)
      if (existsFn(candidate)) return cacheReturn(candidate)
    }
  }
  for (const d of platformDirs) {
    const candidate = api.join(d, `ffmpeg${ext}`)
    if (existsFn(candidate)) return cacheReturn(candidate)
  }
  return cacheReturn(`ffmpeg${ext}`)
}

/**
 * Resolve the FFmpeg executable synchronously for lightweight cover extraction (`handleList`).
 * Reads cached Hub resolver first before checking env vars and static OS directories.
 * @param {{
 *   ffmpegResolver?: { getCached?: Function } | null,
 *   env?: Record<string, string | undefined>,
 *   platform?: string,
 *   homeDir?: string,
 *   existsFn?: typeof existsSync,
 * }} [opts]
 * @returns {string}
 */
export function resolveFfmpegBinarySync(opts = {}) {
  const cached = opts.ffmpegResolver?.getCached?.()
  if (cached && !cached.missing && cached.ffmpeg) return cached.ffmpeg
  const platform = opts.platform ?? process.platform
  const env = opts.env ?? process.env
  const homeDir = opts.homeDir ?? (normalizeConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir())
  const api = pathApiFor(platform, homeDir)
  const ext = platform === 'win32' ? '.exe' : ''
  const existsFn = opts.existsFn ?? existsSync
  const sourceInfo = opts.ffmpegResolver?.getConfiguredPath?.()
  if (sourceInfo && sourceInfo.source !== 'auto') {
    if (sourceInfo.invalid || !sourceInfo.configuredPath) return ''
    const configured = sourceInfo.configuredPath
    const dirLike = existsFn(configured)
      && (existsFn(api.join(configured, `ffmpeg${ext}`)) || existsFn(api.join(configured, 'bin', `ffmpeg${ext}`)))
    const candidates = expandConfiguredFfmpeg(configured, dirLike, platform)
    return candidates.find((candidate) => existsFn(candidate)) ?? ''
  }
  const envInspected = inspectEnvOverride(env)
  if (envInspected.present) {
    if (!envInspected.ok) return ''
    const envOverride = envInspected.value
    const dirLike = existsFn(envOverride)
      && (existsFn(api.join(envOverride, `ffmpeg${ext}`)) || existsFn(api.join(envOverride, 'bin', `ffmpeg${ext}`)))
    const candidates = expandConfiguredFfmpeg(envOverride, dirLike, platform)
    return candidates.find((candidate) => existsFn(candidate)) ?? ''
  }
  for (const d of staticFallbackDirs(platform, env, homeDir)) {
    const candidate = api.join(d, `ffmpeg${ext}`)
    if (existsFn(candidate)) return candidate
  }
  return `ffmpeg${ext}`
}

/** Whole-filename ceiling, well inside every mainstream filesystem limit. */
const FILENAME_MAX = 120

/** Characters a filesystem or a shared link would mangle. */
const ILLEGAL_FILENAME_CHARS = /[/\\:*?"<>|\u0000-\u001f]/g

/** Caption fragment kept in the name: enough to recognise, short enough to read. */
const CAPTION_MAX = 32

/** Author and id fragments are bounded for the same reason. */
const AUTHOR_MAX = 24
const ID_MAX = 24

/** Audio exports are always the same container. */
const AUDIO_EXT = '.m4a'

/** Wall-clock budget for one extraction. */
const FFMPEG_TIMEOUT_MS = 120_000

/**
 * Resolve the folder exported files land in.
 *
 * Defaults to the platform Downloads folder rather than a private app
 * directory: the user asked for a download, and a file they cannot find is not
 * a download.
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [homeDir]
 * @returns {string}
 */
export function resolveDownloadsDir(env = process.env, homeDir = homedir()) {
  const override = String(env?.[DOWNLOADS_DIR_ENV] ?? '').trim()
  if (override) return override
  return join(homeDir, 'Downloads')
}

/**
 * Collapse a value into a filename fragment, or an empty string.
 * @param {unknown} value
 * @param {number} max
 * @returns {string}
 */
function safeFragment(value, max) {
  return String(value ?? '')
    .replace(ILLEGAL_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim()
}

/** The numeric post id inside a social video address, when it carries one. */
function postIdFromUrl(url) {
  const match = String(url ?? '').match(/\/(?:video|photo)\/(\d{5,})/) || String(url ?? '').match(/(\d{8,})/)
  return match ? match[1] : ''
}

/**
 * Build the name an exported file is saved under.
 *
 * Author, caption and post id in that order: it is the order a human scans a
 * Downloads folder in, and the id is what keeps two posts with the same hook
 * from colliding.
 * @param {Record<string, any>} [meta] resolved post metadata
 * @param {string} kind
 * @param {string} ext including the leading dot
 * @returns {string}
 */
export function exportFilename(meta, kind, ext) {
  const author = safeFragment(meta?.author?.handle || meta?.author?.name, AUTHOR_MAX)
  const caption = safeFragment(meta?.text || meta?.title, CAPTION_MAX)
  const id = safeFragment(meta?.id || postIdFromUrl(meta?.resolvedUrl), ID_MAX)
  const stem = [author, caption, id]
    .filter((part) => part !== '')
    .join('-')
    .replace(/[-\s]+$/, '')
  const fallback = stem === '' ? 'omnimux-media' : stem
  return `${fallback.slice(0, Math.max(1, FILENAME_MAX - ext.length))}${ext}`
}

/**
 * Build the ffmpeg arguments that strip the picture and keep the sound.
 *
 * A stream copy is the default because the audio inside a social video is
 * already AAC and re-encoding it would cost time and quality for nothing.
 * `reencode` is the retry used when the source container holds something a
 * `.m4a` cannot carry.
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {{ reencode?: boolean }} [opts]
 * @returns {string[]}
 */
export function audioExtractArgs(inputPath, outputPath, opts = {}) {
  const codec = opts.reencode === true ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy']
  return ['-y', '-i', inputPath, '-vn', ...codec, outputPath]
}

/**
 * Run one ffmpeg command, rejecting with its own error output on failure.
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {string[]} args
 * @returns {Promise<void>}
 */
async function runFfmpeg(inputPath, outputPath, args, opts = {}) {
  const binary = await resolveFfmpegBinaryAsync({ ffmpegResolver: opts.ffmpegResolver })
  if (!binary) {
    throw new Error('无法启动 ffmpeg：配置路径无效或本机缺少可用的 FFmpeg')
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`音轨提取超时 (${FFMPEG_TIMEOUT_MS}ms)`))
    }, FFMPEG_TIMEOUT_MS)
    child.stderr?.on('data', (chunk) => {
      // Keep only the tail: ffmpeg's banner is noise, the last lines carry the reason.
      stderr = `${stderr}${String(chunk)}`.slice(-2000)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(new Error(`无法启动 ffmpeg: ${error.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code === 0 && existsSync(outputPath)) resolve()
      else reject(new Error(`ffmpeg 退出码 ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`))
    })
  })
}

/**
 * Pick a free path, so exporting the same post twice never overwrites.
 * @param {string} target
 * @returns {string}
 */
function freePath(target) {
  if (!existsSync(target)) return target
  const ext = extname(target)
  const stem = target.slice(0, target.length - ext.length)
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${stem}-${n}${ext}`
    if (!existsSync(candidate)) return candidate
  }
  return `${stem}-${Date.now()}${ext}`
}

/** Remove a file without letting a cleanup failure mask the real error. */
function removeQuietly(path) {
  try {
    rmSync(path, { force: true })
  } catch (err) {
    // The export already succeeded or already failed; log unexpected cleanup errors.
    if (err?.code && err.code !== 'ENOENT') {
      console.warn('[omnimux-inspiration] export scratch cleanup warning:', err?.code ?? err)
    }
  }
}

/**
 * Export one video, or the soundtrack of one video, into the destination folder.
 *
 * @param {{
 *   videoUrl: string,
 *   meta?: Record<string, any>,
 *   kind: string,
 *   downloadsDir: string,
 *   workDir: string,
 *   fetcher?: typeof fetch,
 *   resolver?: Function,
 *   maxBytes?: number,
 *   timeoutMs?: number,
 *   runFfmpeg?: (inputPath: string, outputPath: string, args: string[]) => Promise<void>,
 * }} args
 * @returns {Promise<{ kind: string, path: string, filename: string, bytes: number }>}
 */
export async function exportMediaFile(args) {
  const kind = args.kind
  if (kind !== EXPORT_KIND.video && kind !== EXPORT_KIND.audio) {
    throw new Error(`不支持的导出类型: ${String(kind)}`)
  }
  mkdirSync(args.downloadsDir, { recursive: true })
  mkdirSync(args.workDir, { recursive: true })

  const sourceExt = detectExt(args.videoUrl, '.mp4')
  const audio = kind === EXPORT_KIND.audio
  // The audio path downloads into the scratch folder: the container is only a
  // means to the soundtrack, and the user asked for a download folder that does
  // not fill up with intermediate video files.
  const downloadDir = audio ? args.workDir : args.downloadsDir
  const sourcePath = await downloadMedia(args.videoUrl, downloadDir, {
    prefix: audio ? 'audio_src_' : 'omnimux_',
    ext: sourceExt,
    fetcher: args.fetcher,
    resolver: args.resolver,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    maxBytes: args.maxBytes,
    timeoutMs: args.timeoutMs,
  })

  const outExt = audio ? AUDIO_EXT : sourceExt
  const target = freePath(join(args.downloadsDir, exportFilename(args.meta, kind, outExt)))

  if (!audio) {
    renameSync(sourcePath, target)
    return { kind, path: target, filename: basename(target), bytes: statSync(target).size }
  }

  const ffmpeg = args.runFfmpeg ?? ((src, dest, ffArgs) => runFfmpeg(src, dest, ffArgs, { ffmpegResolver: args.ffmpegResolver }))
  try {
    try {
      await ffmpeg(sourcePath, target, audioExtractArgs(sourcePath, target))
    } catch (copyError) {
      // An injected runner is a test seam, not a real ffmpeg: retrying it would
      // hide the failure the caller is asserting on.
      if (args.runFfmpeg !== undefined) throw copyError
      await ffmpeg(sourcePath, target, audioExtractArgs(sourcePath, target, { reencode: true }))
    }
  } catch (error) {
    removeQuietly(target)
    throw error
  } finally {
    removeQuietly(sourcePath)
  }
  return { kind, path: target, filename: basename(target), bytes: statSync(target).size }
}

/**
 * Arguments for ffmpeg to grab a single high-quality frame from a video.
 * @param {string} inputPath
 * @param {string} outputPath
 * @param {{ time?: string }} [opts]
 * @returns {string[]}
 */
export function videoPosterArgs(inputPath, outputPath, opts = {}) {
  const time = opts.time || '00:00:00.500'
  return ['-y', '-ss', time, '-i', inputPath, '-vframes', '1', '-q:v', '2', outputPath]
}

/**
 * Extract a poster thumbnail from a local video file using ffmpeg.
 * @param {string} videoPath
 * @param {string} destDir
 * @param {{ time?: string, prefix?: string, runFfmpeg?: Function }} [opts]
 * @returns {Promise<string>}
 */
export async function extractVideoPoster(videoPath, destDir, opts = {}) {
  if (!videoPath || !existsSync(videoPath)) throw new Error('视频文件不存在')
  if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true })
  const prefix = opts.prefix || 'cover_'
  const filename = `${prefix}${randomUUID().slice(0, 8)}.jpg`
  const targetPath = join(destDir, filename)
  const ffmpeg = opts.runFfmpeg ?? ((src, dest, ffArgs) => runFfmpeg(src, dest, ffArgs, { ffmpegResolver: opts.ffmpegResolver }))
  const args = videoPosterArgs(videoPath, targetPath, opts)
  await ffmpeg(videoPath, targetPath, args)
  return targetPath
}

