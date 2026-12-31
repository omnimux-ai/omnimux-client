import { mkdir, mkdtemp, rm, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { VideoError } from '../errors.js'
import { formatInstallHint, spawnFfmpeg, spawnFfmpegBuffer, spawnFfmpegRawPipe, spawnFfprobe } from './ffmpeg.js'
import {
  MAX_REMOTE_MEDIA_BYTES,
  DEFAULT_REMOTE_FETCH_TIMEOUT_MS,
  assertSafeRemoteMediaUrl,
  materializeInput,
  resolveInputPath,
} from './remote-media.js'
import { CAPABILITIES, SLUGS } from './capabilities/registry.js'

export {
  MAX_REMOTE_MEDIA_BYTES,
  DEFAULT_REMOTE_FETCH_TIMEOUT_MS,
  assertSafeRemoteMediaUrl,
  materializeInput,
  resolveInputPath,
}

/**
 * Ensure the destination is ready for the capability's destKind.
 * single → parent dir exists; multi → the directory exists; none → no-op.
 * @param {string} dest @param {'single'|'multi'|'none'} kind
 * @param {string} [capability] @param {{ hint?: string }} [options]
 */
export async function prepDest(dest, kind, capability = '', options = {}) {
  if (kind === 'none') return
  if (typeof dest !== 'string' || !dest.trim()) {
    const hintSuffix = typeof options?.hint === 'string' && options.hint.trim()
      ? ` (${options.hint.trim()})`
      : ''
    if (kind === 'single') {
      throw new VideoError(
        'video-invalid-input',
        capability
          ? `dest (output file path) is required in top-level "dest" for ${capability}${hintSuffix}`
          : `dest (output file path) is required for single capabilities${hintSuffix}`,
      )
    }
    throw new VideoError(
      'video-invalid-input',
      capability
        ? `dest (output directory path) is required in top-level "dest" for ${capability} (multi-output capability)${hintSuffix}`
        : `dest (output directory path) is required for multi capabilities${hintSuffix}`,
    )
  }
  if (kind === 'single') await mkdir(dirname(dest), { recursive: true })
  else await mkdir(dest, { recursive: true })
}

/**
 * Orchestration: probe gate → capability validate → dest prep → tmpdir →
 * concurrency gate → spawn → output/cleanup.
 *
 * @param {{
 *   capability: string,
 *   input: object,
 *   dest?: string,
 *   signal?: AbortSignal,
 *   bin: { ffmpeg: string, ffprobe: string, version: string | null, missing: boolean },
 *   acquire: (fn: () => Promise<unknown>) => Promise<unknown>,
 *   procs: Set<unknown>,
 *   videoConfig: { video: { ffmpegPath: string, maxConcurrent: number } },
 *   inspirationLibrary?: { resolveLocalVideo?: (ref: string) => Promise<any> | any },
 *   assetLibrary?: { resolveLocalVideo?: (ref: string) => Promise<any> | any },
 * }} req
 */
export async function executeVideoProcess({ capability, input, dest, signal, bin, acquire, procs, videoConfig, mediaResolver, inspirationLibrary, assetLibrary, productsLibrary }) {
  if (!bin || bin.missing) {
    const hint = formatInstallHint()
    throw new VideoError(
      'ffmpeg-missing',
      `ffmpeg/ffprobe not found. ${hint}. Env: OMNIMUX_FFMPEG_PATH / OMNIMUX_VIDEO_FFMPEG_PATH / DSH_VIDEO_FFMPEG_PATH / FFMPEG_PATH.`,
      { hint },
    )
  }
  const cap = CAPABILITIES[capability]
  if (!cap) {
    throw new VideoError('unknown-capability', `unknown capability '${capability}'. Known slugs: ${SLUGS.join(', ')}`)
  }
  cap.validate(input)
  if (signal?.aborted) {
    throw new VideoError('video-canceled', 'video process canceled')
  }
  const effectiveDestKind = typeof cap.resolveDestKind === 'function' ? cap.resolveDestKind(input) : cap.destKind
  await prepDest(dest, effectiveDestKind, cap.slug, { hint: cap.missingDestHint })

  const tmpDir = await mkdtemp(join(tmpdir(), 'omnimux-video-'))
  /** @type {Set<string>} files written this request (cleaned on failure) */
  const written = new Set()
  const ctx = {
    dest,
    tmpDir,
    bin,
    binVersion: bin.version,
    signal,
    procs,
    videoConfig,
    addFile(path) { written.add(String(path)) },
    runFfmpeg(args, opts = {}) {
      return spawnFfmpeg({ bin, args, timeoutMs: opts.timeoutMs ?? cap.timeoutMs, signal, procs, loglevel: opts.loglevel })
    },
    runFfmpegRaw(args, opts = {}) {
      return spawnFfmpegBuffer({
        bin,
        args,
        timeoutMs: opts.timeoutMs ?? cap.timeoutMs,
        signal,
        procs,
        maxStdoutBytes: opts.maxStdoutBytes,
        loglevel: opts.loglevel,
      })
    },
    runFfmpegPipe(opts) {
      return spawnFfmpegRawPipe({
        bin,
        ...opts,
        timeoutMs: opts.timeoutMs ?? cap.timeoutMs,
        signal,
        procs,
      })
    },
    runFprobe(args, opts = {}) {
      return spawnFfprobe({ bin, args, timeoutMs: opts.timeoutMs ?? Math.min(cap.timeoutMs, 120_000), signal, procs })
    },
    materialize(urlOrPath, label) {
      return materializeInput(urlOrPath, tmpDir, label, { signal, mediaResolver, inspirationLibrary, assetLibrary, productsLibrary })
    },
  }
  try {
    const outcome = await acquire(() => {
      if (signal?.aborted) {
        throw new VideoError('video-canceled', 'video process canceled')
      }
      return cap.execute(input, ctx)
    }, signal)
    return { mode: 'live', ...outcome }
  } catch (error) {
    await cleanupWritten(written)
    if (signal?.aborted && !(error instanceof VideoError)) {
      throw new VideoError('video-canceled', 'video process canceled')
    }
    throw error
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Remove half-written outputs after a failure. */
async function cleanupWritten(written) {
  for (const path of written) {
    await unlink(path).catch(() => {})
  }
}
