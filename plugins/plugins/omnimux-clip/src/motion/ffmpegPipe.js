/**
 * Async FFmpeg PNG-pipe encoder and FFprobe verifier for sandboxed motion clips.
 * Zero `spawnSync` on the Host thread; every `-i` input restricts protocols to `file,pipe`.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { cpus, homedir } from 'node:os'
import path from 'node:path'
import { ClipDomainError } from '../errors.js'

const { basename } = path

export const FFMPEG_ENV_KEYS = Object.freeze([
  'OMNIMUX_FFMPEG_PATH',
  'OMNIMUX_VIDEO_FFMPEG_PATH',
  'DSH_VIDEO_FFMPEG_PATH',
  'FFMPEG_PATH',
])
const MANAGED_FFMPEG_REL = Object.freeze(['omnimux', 'tools', 'ffmpeg', 'bin'])
const MAX_WINGET_SCAN_ENTRIES = 64

let defaultFfmpegResolverGetter = null

/**
 * Register a lazy getter for the Hub `ffmpegResolver` seam (cleared on plugin unload).
 * @param {(() => any) | null} getter
 */
export function setDefaultFfmpegResolverGetter(getter) {
  defaultFfmpegResolverGetter = typeof getter === 'function' ? getter : null
}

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

function inspectEnvFfmpegPath(env = process.env) {
  for (const key of FFMPEG_ENV_KEYS) {
    const inspected = inspectConfiguredValue(env?.[key])
    if (inspected.present) return inspected
  }
  return { present: false, ok: true, value: '' }
}

function readEnvFfmpegPath(env = process.env) {
  const inspected = inspectEnvFfmpegPath(env)
  return inspected.ok ? inspected.value : ''
}

function formatInstallHint(platform = process.platform) {
  if (platform === 'win32') {
    return '安装 FFmpeg（如 winget install Gyan.FFmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg.exe'
  }
  if (platform === 'darwin') {
    return '安装 FFmpeg（如 brew install ffmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg'
  }
  return '安装 FFmpeg（如 apt install ffmpeg），或在 OmniMux 设置的「FFmpeg 路径」指定本机 ffmpeg'
}

export const FFMPEG_PROTOCOL_WHITELIST = 'file,pipe'
const DEFAULT_STOP_GRACE_MS = 1000
const MAX_STDERR_TAIL = 800
export const DEFAULT_FFMPEG_PROBE_CONCURRENCY = 4
export const DEFAULT_FFMPEG_MAX_QUEUED = 32

function readLinuxCgroupFactsSync() {
  if (process.platform !== 'linux') return {}
  let cgroupV2Max
  let cgroupV1Quota
  let cgroupV1Period
  try {
    if (existsSync('/sys/fs/cgroup/cpu.max')) {
      cgroupV2Max = readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim()
    }
  } catch (err) {
    console.warn('[omnimux-clip] failed to read cgroup v2 cpu.max:', err?.message ?? err)
  }
  try {
    if (existsSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us')) {
      cgroupV1Quota = Number.parseInt(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8').trim(), 10)
    }
    if (existsSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us')) {
      cgroupV1Period = Number.parseInt(readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8').trim(), 10)
    }
  } catch (err) {
    console.warn('[omnimux-clip] failed to read cgroup v1 cpu quota:', err?.message ?? err)
  }
  return { cgroupV2Max, cgroupV1Quota, cgroupV1Period }
}

/**
 * 基于环境覆写、宿主机核数与 cgroup v1/v2 配额推导有效 CPU 核心上限，避免容器/CI 环境过载并行。
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   hostCpus?: number,
 *   cgroupV2Max?: string,
 *   cgroupV1Quota?: number,
 *   cgroupV1Period?: number,
 * }} [facts]
 * @returns {number}
 */
export function resolveCpuBudget(facts = {}) {
  const env = facts.env ?? process.env
  const envOverride = Number.parseInt(String(env?.OMNIMUX_CPUS ?? ''), 10)
  if (Number.isFinite(envOverride) && envOverride >= 1) {
    return Math.min(32, Math.max(1, envOverride))
  }
  const hostCpus = Math.max(
    1,
    Number.isFinite(Number(facts.hostCpus)) && Number(facts.hostCpus) >= 1
      ? Math.floor(Number(facts.hostCpus))
      : (Number(cpus()?.length) || 4),
  )

  const hasExplicitCgroup = facts.cgroupV2Max !== undefined || facts.cgroupV1Quota !== undefined
  const probe = hasExplicitCgroup ? facts : readLinuxCgroupFactsSync()

  let cgroupLimit = hostCpus
  if (typeof probe.cgroupV2Max === 'string' && probe.cgroupV2Max.trim()) {
    const [rawQuota, rawPeriod] = probe.cgroupV2Max.trim().split(/\s+/)
    const quota = Number(rawQuota)
    const period = Number(rawPeriod) || 100_000
    if (rawQuota !== 'max' && Number.isFinite(quota) && quota > 0 && Number.isFinite(period) && period > 0) {
      cgroupLimit = Math.min(cgroupLimit, Math.max(1, Math.ceil(quota / period)))
    }
  } else if (Number.isFinite(Number(probe.cgroupV1Quota)) && Number(probe.cgroupV1Quota) > 0) {
    const quota = Number(probe.cgroupV1Quota)
    const period = Number.isFinite(Number(probe.cgroupV1Period)) && Number(probe.cgroupV1Period) > 0
      ? Number(probe.cgroupV1Period)
      : 100_000
    cgroupLimit = Math.min(cgroupLimit, Math.max(1, Math.ceil(quota / period)))
  }

  return Math.max(1, Math.min(hostCpus, cgroupLimit))
}

export function resolveDefaultMediaConcurrency(env = process.env, facts = {}) {
  const override = Number.parseInt(String(env?.OMNIMUX_CLIP_FFMPEG_CONCURRENCY ?? ''), 10)
  if (Number.isFinite(override) && override >= 1) {
    return Math.min(8, Math.max(1, override))
  }
  const effectiveCpus = resolveCpuBudget({ env, ...facts })
  if (effectiveCpus <= 2) return 1
  return Math.max(2, Math.min(4, Math.floor(effectiveCpus / 2)))
}

export const DEFAULT_FFMPEG_MEDIA_CONCURRENCY = resolveDefaultMediaConcurrency()

export function classifyFfmpegLane(cmd, args = []) {
  const binName = basename(String(cmd ?? '')).toLowerCase()
  if (binName === 'ffprobe' || binName === 'ffprobe.exe') return 'probe'
  if (Array.isArray(args) && (args.includes('-version') || args.includes('-filters'))) {
    return 'probe'
  }
  return 'media'
}

export function createFfmpegPool({
  maxConcurrency = DEFAULT_FFMPEG_MEDIA_CONCURRENCY,
  probeConcurrency = DEFAULT_FFMPEG_PROBE_CONCURRENCY,
  maxQueued = DEFAULT_FFMPEG_MAX_QUEUED,
} = {}) {
  const clampLimit = (val, fallback) => {
    const n = Number(val)
    return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback
  }
  const mediaLane = { active: 0, maxConcurrency: clampLimit(maxConcurrency, DEFAULT_FFMPEG_MEDIA_CONCURRENCY), queue: [] }
  const probeLane = { active: 0, maxConcurrency: clampLimit(probeConcurrency, DEFAULT_FFMPEG_PROBE_CONCURRENCY), queue: [] }
  const queueCap = Number.isFinite(Number(maxQueued)) && Number(maxQueued) >= 0 ? Math.floor(Number(maxQueued)) : DEFAULT_FFMPEG_MAX_QUEUED
  let completed = 0
  let rejected = 0

  const makeReleaser = (laneState) => {
    let released = false
    return () => {
      if (released) return
      released = true
      laneState.active = Math.max(0, laneState.active - 1)
      completed += 1
      while (laneState.queue.length > 0 && laneState.active < laneState.maxConcurrency) {
        const next = laneState.queue.shift()
        next.cleanup?.()
        if (next.signal?.aborted) {
          next.reject(new ClipDomainError(next.canceledCode, 'FFmpeg operation was canceled while queued.'))
          continue
        }
        laneState.active += 1
        next.resolve(makeReleaser(laneState))
        break
      }
    }
  }

  return {
    acquire({ lane = 'media', signal = null, errorCodes } = {}) {
      const canceledCode = errorCodes?.canceled ?? 'motion-canceled'
      const failedCode = errorCodes?.failed ?? 'motion-render-failed'
      if (signal?.aborted) {
        return Promise.reject(new ClipDomainError(canceledCode, 'FFmpeg operation was canceled.'))
      }
      const laneState = lane === 'probe' ? probeLane : mediaLane
      if (laneState.active < laneState.maxConcurrency) {
        laneState.active += 1
        return Promise.resolve(makeReleaser(laneState))
      }
      if (laneState.queue.length >= queueCap) {
        rejected += 1
        return Promise.reject(new ClipDomainError(failedCode, `FFmpeg ${lane === 'probe' ? 'probe' : 'media'} queue is full (${queueCap}).`))
      }
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, signal, canceledCode, cleanup: null }
        if (signal?.addEventListener) {
          const onAbort = () => {
            const idx = laneState.queue.indexOf(entry)
            if (idx >= 0) laneState.queue.splice(idx, 1)
            entry.cleanup = null
            reject(new ClipDomainError(canceledCode, 'FFmpeg operation was canceled while queued.'))
          }
          signal.addEventListener('abort', onAbort, { once: true })
          entry.cleanup = () => signal.removeEventListener?.('abort', onAbort)
        }
        laneState.queue.push(entry)
      })
    },
    stats() {
      return {
        media: { active: mediaLane.active, queued: mediaLane.queue.length, maxConcurrency: mediaLane.maxConcurrency },
        probe: { active: probeLane.active, queued: probeLane.queue.length, maxConcurrency: probeLane.maxConcurrency },
        completed,
        rejected,
      }
    },
  }
}

export const defaultFfmpegPool = createFfmpegPool()

export function getFfmpegPoolStats() {
  return defaultFfmpegPool.stats()
}

function truncateTail(text, max = MAX_STDERR_TAIL) {
  const raw = String(text ?? '')
  return raw.length <= max ? raw : `...[truncated ${raw.length - max}]${raw.slice(-max)}`
}

function parseVersion(stdout) {
  const match = /(?:ffmpeg|ffprobe)\s+version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout ?? ''))
    || /version\s+n?(\d+\.\d+(?:\.\d+)?)/i.exec(String(stdout ?? ''))
  return match ? match[1] : null
}

function defaultRunChild(cmd, args) {
  const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stdout = ''
  let stderr = ''
  child.stdout?.on('data', (chunk) => { stdout += chunk })
  child.stderr?.on('data', (chunk) => { stderr += chunk })
  const done = new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
  })
  return { child, done }
}

export async function runControlled({
  cmd,
  args,
  timeoutMs = 15_000,
  signal = null,
  procs,
  runChild = defaultRunChild,
  errorCodes,
  lane,
  pool = defaultFfmpegPool,
}) {
  const codes = {
    canceled: errorCodes?.canceled ?? 'motion-canceled',
    timeout: errorCodes?.timeout ?? 'motion-render-timeout',
    failed: errorCodes?.failed ?? 'motion-render-failed',
  }
  if (signal?.aborted) {
    throw new ClipDomainError(codes.canceled, 'FFmpeg operation was canceled.')
  }

  let releaseSlot = null
  if (pool && pool !== false) {
    const resolvedLane = lane ?? classifyFfmpegLane(cmd, args)
    releaseSlot = await pool.acquire({ lane: resolvedLane, signal, errorCodes: codes })
  }

  let killTimer = null
  let escalateTimer = null
  let child = null
  let onAbort = null

  try {
    const spawned = runChild(cmd, args)
    child = spawned.child
    const done = spawned.done
    if (child && procs) procs.add(child)

    let exited = false
    let timedOut = false
    let aborted = Boolean(signal?.aborted)

    done.then(() => { exited = true }, () => { exited = true })

    const stopChild = () => {
      if (!child || exited) return
      try {
        child.kill('SIGTERM')
      } catch (err) {
        console.warn('[omnimux-clip] FFmpeg child SIGTERM warning:', err?.message ?? err)
      }
      if (escalateTimer) clearTimeout(escalateTimer)
      escalateTimer = setTimeout(() => {
        if (exited) return
        try {
          child.kill('SIGKILL')
        } catch (err) {
          console.warn('[omnimux-clip] FFmpeg child SIGKILL warning:', err?.message ?? err)
        }
      }, DEFAULT_STOP_GRACE_MS)
      escalateTimer.unref?.()
    }

    onAbort = () => { aborted = true; stopChild() }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    if (signal?.aborted) stopChild()
    if (timeoutMs > 0) killTimer = setTimeout(() => { timedOut = true; stopChild() }, timeoutMs)

    const { code, stdout, stderr } = await done
    if (aborted) throw new ClipDomainError(codes.canceled, 'FFmpeg step was canceled.')
    if (timedOut) throw new ClipDomainError(codes.timeout, `FFmpeg step timed out after ${timeoutMs}ms.`)
    if (code !== 0) {
      throw new ClipDomainError(codes.failed, `Command exited (${code}): ${truncateTail(stderr)}`)
    }
    return { code: 0, stdout: String(stdout), stderr: String(stderr) }
  } catch (error) {
    if (error instanceof ClipDomainError) throw error
    throw new ClipDomainError(codes.failed, `Command failed: ${truncateTail(error?.message || error)}`)
  } finally {
    if (killTimer) clearTimeout(killTimer)
    if (escalateTimer) clearTimeout(escalateTimer)
    if (onAbort) signal?.removeEventListener?.('abort', onAbort)
    if (child && procs) procs.delete(child)
    releaseSlot?.()
  }
}

async function expandConfiguredPairs(configured, { platform = process.platform, statFn = stat } = {}) {
  const api = pathApiFor(platform, configured)
  const isWin = platform === 'win32' || /\.exe$/i.test(configured) || api === path.win32
  const ext = isWin ? '.exe' : ''
  let isDir = false
  try {
    isDir = (await statFn(configured)).isDirectory()
  } catch (err) {
    if (err?.code && err.code !== 'ENOENT' && err.code !== 'ENOTDIR') {
      console.warn('[omnimux-clip] stat(ffmpegPath) warning:', err?.code ?? err)
    }
    isDir = false
  }
  if (isDir) {
    const binDir = api.join(configured, 'bin')
    return [
      [api.join(configured, `ffmpeg${ext}`), api.join(configured, `ffprobe${ext}`)],
      [api.join(binDir, `ffmpeg${ext}`), api.join(binDir, `ffprobe${ext}`)],
    ]
  }
  const dir = api.dirname(configured)
  const base = api.basename(configured)
  const sibling = (name) => (dir && dir !== '.' ? api.join(dir, name) : name)
  if (/^ffprobe(?:\.exe)?$/i.test(base)) {
    const pExt = /\.exe$/i.test(base) ? '.exe' : ext
    const pairs = [[sibling(`ffmpeg${pExt}`), configured]]
    if (platform === 'win32' && !/\.exe$/i.test(base)) {
      pairs.push([sibling('ffmpeg.exe'), `${configured}.exe`])
    }
    return pairs
  }
  const probeName = `ffprobe${/\.exe$/i.test(base) ? '.exe' : ext}`
  const pairs = [[configured, sibling(probeName)]]
  if (platform === 'win32' && !/\.exe$/i.test(base)) {
    pairs.push([`${configured}.exe`, sibling('ffprobe.exe')])
  }
  return pairs
}

async function resolveCandidateBinaries({
  env = process.env,
  ffmpegPath,
  platform = process.platform,
  statFn = stat,
  readdirFn = readdir,
} = {}) {
  const explicit = inspectConfiguredValue(ffmpegPath)
  if (explicit.present) {
    return explicit.ok ? expandConfiguredPairs(explicit.value, { platform, statFn }) : []
  }
  const envInspected = inspectEnvFfmpegPath(env)
  if (envInspected.present) {
    return envInspected.ok ? expandConfiguredPairs(envInspected.value, { platform, statFn }) : []
  }
  const configured = ''
  const isWin = platform === 'win32'
  const ext = isWin ? '.exe' : ''

  const homeDir = normalizeConfiguredPath(env?.HOME || env?.USERPROFILE) || homedir()
  const api = pathApiFor(platform, homeDir)
  const dshHome = normalizeConfiguredPath(env?.DSH_HOME) || api.join(homeDir, '.dsh')
  const seen = new Set()
  const pairs = []
  const addDir = (dir) => {
    const trimmed = String(dir ?? '').trim()
    if (!trimmed) return
    const key = isWin ? trimmed.toLowerCase() : trimmed
    if (seen.has(key)) return
    seen.add(key)
    pairs.push([api.join(trimmed, `ffmpeg${ext}`), api.join(trimmed, `ffprobe${ext}`)])
  }

  addDir(api.join(dshHome, ...MANAGED_FFMPEG_REL))
  pairs.push([`ffmpeg${ext}`, `ffprobe${ext}`])

  if (isWin) {
    const userProfile = normalizeConfiguredPath(env?.USERPROFILE) || homeDir
    const localAppData = normalizeConfiguredPath(env?.LOCALAPPDATA) || (userProfile ? api.join(userProfile, 'AppData', 'Local') : '')
    const programFiles = normalizeConfiguredPath(env?.ProgramFiles || env?.PROGRAMFILES) || 'C:\\Program Files'
    const programFilesX86 = normalizeConfiguredPath(env?.['ProgramFiles(x86)']) || 'C:\\Program Files (x86)'
    const programData = normalizeConfiguredPath(env?.ProgramData) || 'C:\\ProgramData'
    if (localAppData) {
      addDir(api.join(localAppData, 'Microsoft', 'WinGet', 'Links'))
      const packagesDir = api.join(localAppData, 'Microsoft', 'WinGet', 'Packages')
      try {
        const entries = await readdirFn(packagesDir, { withFileTypes: true })
        let inspected = 0
        for (const entry of entries) {
          if (inspected >= MAX_WINGET_SCAN_ENTRIES) break
          if (!entry?.isDirectory?.() || !/ffmpeg/i.test(entry.name)) continue
          inspected += 1
          const pkgRoot = api.join(packagesDir, entry.name)
          addDir(api.join(pkgRoot, 'bin'))
          addDir(pkgRoot)
          try {
            let subCount = 0
            for (const sub of await readdirFn(pkgRoot, { withFileTypes: true })) {
              if (subCount >= 8) break
              if (!sub?.isDirectory?.()) continue
              subCount += 1
              addDir(api.join(pkgRoot, sub.name, 'bin'))
            }
          } catch (err) {
            if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
              console.warn('[omnimux-clip] WinGet subdir scan warning:', err?.code ?? err)
            }
          }
        }
      } catch (err) {
        if (err?.code && err.code !== 'ENOENT' && err.code !== 'EACCES') {
          console.warn('[omnimux-clip] WinGet Packages scan warning:', err?.code ?? err)
        }
      }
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
  return pairs
}

/**
 * Probe `ffmpeg` + `ffprobe` non-blockingly. Never runs `spawnSync`.
 */
export async function resolveFfmpegBinAsync({
  env,
  ffmpegPath,
  platform = process.platform,
  ffmpegResolver,
  runChild,
  procs,
  signal,
  statFn,
  readdirFn,
} = {}) {
  const resolver = ffmpegResolver ?? ((!runChild && env === undefined && ffmpegPath === undefined) ? defaultFfmpegResolverGetter?.() : undefined)
  if (resolver && typeof resolver.resolveAsync === 'function') {
    const res = await resolver.resolveAsync({
      ffmpegPath,
      platform,
      ...(env !== undefined ? { env } : {}),
      ...(runChild ? { runChild } : {}),
      procs,
      signal,
    })
    return {
      ffmpeg: res.ffmpeg,
      ffprobe: res.ffprobe,
      version: res.version,
      missing: Boolean(res.missing),
      installHint: res.installHint ?? formatInstallHint(platform),
    }
  }
  const candidates = await resolveCandidateBinaries({ env: env ?? process.env, ffmpegPath, platform, statFn, readdirFn })
  for (const [ffmpeg, ffprobe] of candidates) {
    if (signal?.aborted) break
    try {
      const v = await runControlled({ cmd: ffmpeg, args: ['-version'], timeoutMs: 8000, signal, procs, runChild })
      await runControlled({ cmd: ffprobe, args: ['-version'], timeoutMs: 8000, signal, procs, runChild })
      return { ffmpeg, ffprobe, version: parseVersion(v.stdout), missing: false, installHint: formatInstallHint(platform) }
    } catch (err) {
      if (err?.code === 'motion-canceled') throw err
    }
  }
  return {
    ffmpeg: candidates[0]?.[0] ?? `ffmpeg${platform === 'win32' ? '.exe' : ''}`,
    ffprobe: candidates[0]?.[1] ?? `ffprobe${platform === 'win32' ? '.exe' : ''}`,
    version: null,
    missing: true,
    installHint: formatInstallHint(platform),
  }
}

/**
 * Build deterministic H.264 yuv420p PNG-pipe encode arguments with `-protocol_whitelist file,pipe`.
 */
export function buildEncodeArgs({ fps, outputPath }) {
  return [
    '-hide_banner',
    '-loglevel', 'error',
    '-y',
    '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
    '-f', 'image2pipe',
    '-vcodec', 'png',
    '-framerate', String(fps),
    '-i', 'pipe:0',
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'medium',
    '-crf', '18',
    '-movflags', '+faststart',
    outputPath,
  ]
}

/**
 * Open an async PNG stream encoder backed by `ffmpeg -i pipe:0`.
 */
export function openFfmpegPngEncoder({
  bin,
  fps,
  outputPath,
  timeoutMs = 120_000,
  signal = null,
  procs,
  spawnImpl = spawn,
}) {
  if (signal?.aborted) {
    throw new ClipDomainError('motion-canceled', 'Motion encode canceled before start.')
  }
  const args = buildEncodeArgs({ fps, outputPath })
  const child = spawnImpl(bin.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
  if (child && procs) procs.add(child)

  let stderr = ''
  let exited = false
  let timedOut = false
  let aborted = Boolean(signal?.aborted)
  let pipeError = null
  let escalateTimer = null
  let killTimer = null

  child.stderr?.on('data', (chunk) => {
    stderr = truncateTail(stderr + String(chunk), 4096)
  })
  child.stdin?.on('error', (err) => {
    pipeError = err
  })

  const stopChild = () => {
    if (exited) return
    try {
      child.stdin?.destroy()
    } catch (err) {
      console.warn('[omnimux-clip] Motion encoder stdin destroy warning:', err?.message ?? err)
    }
    try {
      child.kill('SIGTERM')
    } catch (err) {
      console.warn('[omnimux-clip] Motion encoder SIGTERM warning:', err?.message ?? err)
    }
    if (escalateTimer) clearTimeout(escalateTimer)
    escalateTimer = setTimeout(() => {
      if (exited) return
      try {
        child.kill('SIGKILL')
      } catch (err) {
        console.warn('[omnimux-clip] Motion encoder SIGKILL warning:', err?.message ?? err)
      }
    }, DEFAULT_STOP_GRACE_MS)
    escalateTimer.unref?.()
  }

  const onAbort = () => { aborted = true; stopChild() }
  signal?.addEventListener?.('abort', onAbort, { once: true })
  if (signal?.aborted) stopChild()
  if (timeoutMs > 0) {
    killTimer = setTimeout(() => { timedOut = true; stopChild() }, timeoutMs)
  }

  const done = new Promise((resolve, reject) => {
    const cleanupProcessTracking = () => {
      if (killTimer) clearTimeout(killTimer)
      if (escalateTimer) clearTimeout(escalateTimer)
      signal?.removeEventListener?.('abort', onAbort)
      if (procs) procs.delete(child)
    }
    child.on('error', (err) => {
      exited = true
      cleanupProcessTracking()
      reject(new ClipDomainError('motion-render-failed', `FFmpeg failed to spawn: ${truncateTail(err?.message || err)}`))
    })
    child.on('close', (code) => {
      exited = true
      cleanupProcessTracking()
      if (aborted) {
        reject(new ClipDomainError('motion-canceled', 'Motion encode was canceled.'))
        return
      }
      if (timedOut) {
        reject(new ClipDomainError('motion-render-timeout', `FFmpeg encode timed out after ${timeoutMs}ms.`))
        return
      }
      if (code !== 0 || pipeError) {
        const msg = pipeError?.message && !stderr ? pipeError.message : truncateTail(stderr)
        reject(new ClipDomainError('motion-render-failed', `FFmpeg exited (${code ?? -1}): ${msg}`))
        return
      }
      resolve({ code: 0, stderr: truncateTail(stderr) })
    })
  })

  return {
    async writeFrame(pngBuffer) {
      if (exited || aborted || timedOut) {
        await done
        return
      }
      if (!child.stdin || child.stdin.destroyed) {
        throw new ClipDomainError('motion-render-failed', 'FFmpeg input stream closed unexpectedly.')
      }
      if (!child.stdin.write(pngBuffer)) {
        try {
          await Promise.race([once(child.stdin, 'drain'), done])
        } catch (err) {
          if (err instanceof ClipDomainError) throw err
          throw new ClipDomainError('motion-render-failed', `FFmpeg pipe drain failed: ${truncateTail(err?.message || err)}`)
        }
      }
    },
    async finish() {
      if (!exited && child.stdin && !child.stdin.destroyed) {
        child.stdin.end()
      }
      return done
    },
    async abort() {
      aborted = true
      stopChild()
      await done.catch((err) => {
        if (err?.code !== 'motion-canceled') throw err
      })
    },
  }
}

/**
 * Probe the encoded MP4 with `ffprobe -protocol_whitelist file,pipe` and validate
 * codec, dimensions, pixel format, frame count, and duration.
 */
export async function probeRenderedMp4({
  bin,
  filePath,
  expectedWidth,
  expectedHeight,
  expectedFrames,
  expectedDurationSec,
  fps,
  timeoutMs = 15_000,
  signal = null,
  procs,
  runChild,
}) {
  const { stdout } = await runControlled({
    cmd: bin.ffprobe,
    args: [
      '-hide_banner',
      '-loglevel', 'error',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-v', 'error',
      '-show_entries', 'stream=codec_name,width,height,pix_fmt,nb_frames,r_frame_rate:format=duration',
      '-of', 'json',
      filePath,
    ],
    timeoutMs,
    signal,
    procs,
    runChild,
  })

  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch (err) {
    throw new ClipDomainError('motion-render-failed', `FFprobe returned invalid JSON: ${err?.message ?? err}`)
  }

  const streams = Array.isArray(parsed?.streams) ? parsed.streams : []
  const video = streams.find((s) => s && (s.codec_name === 'h264' || Number(s.width) > 0))
  if (!video) {
    throw new ClipDomainError('motion-render-failed', 'Rendered MP4 contains no valid video stream.')
  }
  if (video.codec_name !== 'h264') {
    throw new ClipDomainError('motion-render-failed', `Expected H.264 stream, got "${video.codec_name}".`)
  }
  if (video.pix_fmt !== 'yuv420p') {
    throw new ClipDomainError('motion-render-failed', `Expected yuv420p pixel format, got "${video.pix_fmt}".`)
  }
  if (Number(video.width) !== expectedWidth || Number(video.height) !== expectedHeight) {
    throw new ClipDomainError('motion-render-failed', `Expected ${expectedWidth}x${expectedHeight}, got ${video.width}x${video.height}.`)
  }

  const nbFrames = video.nb_frames !== undefined && video.nb_frames !== 'N/A' ? Number(video.nb_frames) : null
  if (nbFrames !== null && Number.isFinite(nbFrames) && nbFrames !== expectedFrames) {
    throw new ClipDomainError('motion-render-failed', `Expected ${expectedFrames} frames, got ${nbFrames}.`)
  }

  const actualDurationSec = Number(parsed?.format?.duration)
  const tolerance = Math.max(0.15, 1.5 / (fps || 30))
  if (!Number.isFinite(actualDurationSec) || Math.abs(actualDurationSec - expectedDurationSec) > tolerance) {
    throw new ClipDomainError('motion-render-failed', `Rendered duration ${actualDurationSec}s drifted from expected ${expectedDurationSec}s.`)
  }

  return {
    codec: video.codec_name,
    pixFmt: video.pix_fmt,
    width: Number(video.width),
    height: Number(video.height),
    nbFrames: nbFrames ?? expectedFrames,
    durationSec: actualDurationSec,
  }
}
