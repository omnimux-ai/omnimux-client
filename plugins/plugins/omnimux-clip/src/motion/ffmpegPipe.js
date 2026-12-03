/**
 * Async FFmpeg PNG-pipe encoder and FFprobe verifier for sandboxed motion clips.
 * Zero `spawnSync` on the Host thread; every `-i` input restricts protocols to `file,pipe`.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { stat } from 'node:fs/promises'
import { cpus, homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { ClipDomainError } from '../errors.js'

export const FFMPEG_PROTOCOL_WHITELIST = 'file,pipe'
const DEFAULT_STOP_GRACE_MS = 1000
const MAX_STDERR_TAIL = 800
export const DEFAULT_FFMPEG_PROBE_CONCURRENCY = 4
export const DEFAULT_FFMPEG_MAX_QUEUED = 32

function resolveDefaultMediaConcurrency(env = process.env) {
  const override = Number.parseInt(String(env?.OMNIMUX_CLIP_FFMPEG_CONCURRENCY ?? ''), 10)
  if (Number.isFinite(override) && override >= 1) {
    return Math.min(8, Math.max(1, override))
  }
  const coreCount = Math.max(1, Number(cpus()?.length) || 4)
  return Math.max(2, Math.min(4, Math.floor(coreCount / 2)))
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
  const match = /version\s+(\d+\.\d+(?:\.\d+)?)/.exec(String(stdout ?? ''))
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

async function resolveCandidateBinaries({ env = process.env, ffmpegPath, platform = process.platform } = {}) {
  const configured = String(ffmpegPath ?? env?.OMNIMUX_FFMPEG_PATH ?? '').trim()
  const ext = platform === 'win32' ? '.exe' : ''
  const pairs = []
  if (configured) {
    let isDir = false
    try {
      isDir = (await stat(configured)).isDirectory()
    } catch (err) {
      if (err?.code !== 'ENOENT') console.warn('[omnimux-clip] stat(OMNIMUX_FFMPEG_PATH) warning:', err?.code ?? err)
      isDir = false
    }
    if (isDir) {
      pairs.push([join(configured, `ffmpeg${ext}`), join(configured, `ffprobe${ext}`)])
    } else {
      const dir = dirname(configured)
      pairs.push([configured, dir && dir !== '.' ? join(dir, `ffprobe${ext}`) : `ffprobe${ext}`])
    }
    return pairs
  }

  pairs.push([`ffmpeg${ext}`, `ffprobe${ext}`])
  if (platform !== 'win32') {
    const localBin = join(env?.HOME || homedir(), '.local', 'bin')
    for (const dir of [localBin, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      pairs.push([join(dir, 'ffmpeg'), join(dir, 'ffprobe')])
    }
  }
  return pairs
}

/**
 * Probe `ffmpeg` + `ffprobe` non-blockingly. Never runs `spawnSync`.
 */
export async function resolveFfmpegBinAsync({ env = process.env, ffmpegPath, platform = process.platform, runChild, procs, signal } = {}) {
  const candidates = await resolveCandidateBinaries({ env, ffmpegPath, platform })
  for (const [ffmpeg, ffprobe] of candidates) {
    if (signal?.aborted) break
    try {
      const v = await runControlled({ cmd: ffmpeg, args: ['-version'], timeoutMs: 8000, signal, procs, runChild })
      await runControlled({ cmd: ffprobe, args: ['-version'], timeoutMs: 8000, signal, procs, runChild })
      return { ffmpeg, ffprobe, version: parseVersion(v.stdout), missing: false }
    } catch (err) {
      if (err?.code === 'motion-canceled') throw err
    }
  }
  return { ffmpeg: candidates[0]?.[0] ?? 'ffmpeg', ffprobe: candidates[0]?.[1] ?? 'ffprobe', version: null, missing: true }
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
