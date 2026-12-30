/**
 * Async FFmpeg/FFprobe contact-sheet generator for video and image assets.
 * Zero `spawnSync`; uses `-protocol_whitelist file,pipe` on every FFmpeg/FFprobe input.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { ClipDomainError } from '../errors.js'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'

const MEDIA_FFMPEG_ERRORS = {
  canceled: 'canceled',
  timeout: 'media-inspection-failed',
  failed: 'media-inspection-failed',
}

const IMAGE_CODECS = new Set(['png', 'mjpeg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'avif'])
const drawtextSupportCache = new Map()

function parseJpegDimensions(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null
  let offset = 2
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue }
    const marker = buf[offset + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2
      continue
    }
    const len = buf.readUInt16BE(offset + 2)
    if (len < 2 || offset + 2 + len > buf.length) break
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      if (offset + 9 <= buf.length) {
        const height = buf.readUInt16BE(offset + 5)
        const width = buf.readUInt16BE(offset + 7)
        if (width > 0 && height > 0) return { width, height }
      }
      break
    }
    offset += 2 + len
  }
  return null
}

function parseFrameRate(rate) {
  if (typeof rate !== 'string' || !rate.includes('/')) return undefined
  const [num, den] = rate.split('/').map(Number)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0 || num <= 0) return undefined
  return Number((num / den).toFixed(3))
}

function formatTimestamp(sec) {
  const safe = Math.max(0, Number(sec) || 0)
  const mins = Math.floor(safe / 60)
  const secs = safe - mins * 60
  const mStr = String(mins).padStart(2, '0')
  const sStr = secs.toFixed(1).padStart(4, '0')
  return `${mStr}:${sStr}`
}

function escapeDrawtext(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'")
}

async function supportsDrawtext(bin, signal, runChild) {
  if (!runChild && drawtextSupportCache.has(bin.ffmpeg)) {
    return drawtextSupportCache.get(bin.ffmpeg)
  }
  try {
    const { stdout } = await runControlled({
      cmd: bin.ffmpeg,
      args: ['-hide_banner', '-filters'],
      timeoutMs: 8_000,
      signal,
      runChild,
      errorCodes: MEDIA_FFMPEG_ERRORS,
    })
    const ok = /\bdrawtext\b/.test(stdout)
    if (!runChild) drawtextSupportCache.set(bin.ffmpeg, ok)
    return ok
  } catch (error) {
    if (error?.code === 'canceled') throw error
    if (!runChild) drawtextSupportCache.set(bin.ffmpeg, false)
    return false
  }
}

export async function probeMediaStreams({ bin, filePath, signal, runChild }) {
  const { stdout } = await runControlled({
    cmd: bin.ffprobe,
    args: [
      '-hide_banner',
      '-loglevel', 'error',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate:format=duration',
      '-of', 'json',
      filePath,
    ],
    timeoutMs: 15_000,
    signal,
    runChild,
    errorCodes: MEDIA_FFMPEG_ERRORS,
  })
  let parsed
  try {
    parsed = JSON.parse(stdout)
  } catch (error) {
    throw new ClipDomainError('media-inspection-failed', `FFprobe returned invalid JSON: ${error?.message ?? error}`)
  }
  const streams = Array.isArray(parsed?.streams) ? parsed.streams : []
  const video = streams.find((s) => s?.codec_type === 'video' && Number(s.width) > 0 && Number(s.height) > 0)
  const audio = streams.find((s) => s?.codec_type === 'audio')
  const durationSecRaw = Number(parsed?.format?.duration)
  const durationSec = Number.isFinite(durationSecRaw) && durationSecRaw > 0 ? durationSecRaw : undefined
  if (!video) {
    return { kind: audio ? 'audio' : 'unknown', hasAudio: Boolean(audio), durationSec }
  }
  const width = Number(video.width)
  const height = Number(video.height)
  const codec = String(video.codec_name || '').toLowerCase()
  const isImage = !durationSec || IMAGE_CODECS.has(codec)
  const fps = !isImage ? (parseFrameRate(video.avg_frame_rate) ?? parseFrameRate(video.r_frame_rate)) : undefined
  return {
    kind: isImage ? 'image' : 'video',
    width,
    height,
    codec,
    fps,
    hasAudio: Boolean(audio),
    ...(durationSec !== undefined ? { durationSec } : {}),
  }
}

async function resolveUsableFfmpeg(binOverride, signal, runChild) {
  const bin = binOverride ?? await resolveFfmpegBinAsync({ signal, runChild })
  if (!bin || bin.missing) {
    throw new ClipDomainError('ffmpeg-missing', 'FFmpeg and FFprobe are required to inspect media frames.')
  }
  return bin
}

export function validateContactSheetOptions({ times, fromSec, toSec, count, columns, tileWidth, timestamps } = {}) {
  if (timestamps !== undefined && typeof timestamps !== 'boolean') {
    throw ClipDomainError.invalidJson('timestamps must be a boolean.')
  }
  if (times !== undefined) {
    if (!Array.isArray(times) || times.length < 1 || times.length > 12) {
      throw ClipDomainError.invalidJson('times must be an array of 1 to 12 non-negative finite numbers.')
    }
    for (let i = 0; i < times.length; i += 1) {
      const value = times[i]
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        throw ClipDomainError.invalidJson(`times[${i}] must be a non-negative finite number.`)
      }
    }
    if (fromSec !== undefined || toSec !== undefined || count !== undefined) {
      throw ClipDomainError.invalidJson('Specify either times[] or a fromSec/toSec/count range, not both.')
    }
  }
  if (fromSec !== undefined && (typeof fromSec !== 'number' || !Number.isFinite(fromSec) || fromSec < 0)) {
    throw ClipDomainError.invalidJson('fromSec must be a non-negative finite number.')
  }
  if (toSec !== undefined && (typeof toSec !== 'number' || !Number.isFinite(toSec) || toSec <= 0)) {
    throw ClipDomainError.invalidJson('toSec must be a positive finite number.')
  }
  if (fromSec !== undefined && toSec !== undefined && toSec <= fromSec) {
    throw ClipDomainError.invalidJson('toSec must be greater than fromSec.')
  }
  if (count !== undefined && (!Number.isInteger(count) || count < 1 || count > 12)) {
    throw ClipDomainError.invalidJson('count must be an integer between 1 and 12.')
  }
  if (columns !== undefined && (!Number.isInteger(columns) || columns < 1 || columns > 4)) {
    throw ClipDomainError.invalidJson('columns must be an integer between 1 and 4.')
  }
  if (tileWidth !== undefined && (!Number.isInteger(tileWidth) || tileWidth < 160 || tileWidth > 640)) {
    throw ClipDomainError.invalidJson('tileWidth must be an integer between 160 and 640.')
  }
}

export async function generateMediaContactSheet({
  paths,
  filePath,
  sha256,
  mimeType,
  displayName,
  times,
  fromSec,
  toSec,
  count,
  columns,
  tileWidth,
  timestamps = true,
  signal,
  bin: binOverride,
  runChild,
}) {
  validateContactSheetOptions({ times, fromSec, toSec, count, columns, tileWidth, timestamps })
  const bin = await resolveUsableFfmpeg(binOverride, signal, runChild)
  const probe = await probeMediaStreams({ bin, filePath, signal, runChild })
  if (probe.kind === 'audio' || probe.kind === 'unknown') {
    throw new ClipDomainError('unsupported-media', 'Contact sheet requires a video or image asset.')
  }

  await mkdir(paths.snapshotsDir, { recursive: true, mode: 0o700 })
  const outPath = join(paths.snapshotsDir, `contact-${sha256.slice(0, 12)}-${randomUUID()}.jpg`)

  const isStillImage = probe.kind === 'image' || String(mimeType || '').toLowerCase().startsWith('image/')
  if (isStillImage) {
    if (times !== undefined) {
      throw ClipDomainError.invalidJson('times[] is only supported for video assets.')
    }
    const requestedWidth = tileWidth ?? 480
    const evenWidth = Math.floor(requestedWidth / 2) * 2
    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-i', filePath,
        '-frames:v', '1',
        '-vf', `scale=${evenWidth}:-2:force_original_aspect_ratio=decrease`,
        '-q:v', '3',
        outPath,
      ],
      timeoutMs: 20_000,
      signal,
      runChild,
      errorCodes: MEDIA_FFMPEG_ERRORS,
    })
    const buf = await readFile(outPath)
    const dims = parseJpegDimensions(buf)
    if (!dims) throw new ClipDomainError('media-inspection-failed', 'Contact sheet JPEG output is invalid.')
    return {
      sha256,
      displayName,
      mediaKind: 'image',
      width: probe.width,
      height: probe.height,
      contactSheet: {
        path: outPath,
        bytes: buf.length,
        width: dims.width,
        height: dims.height,
        columns: 1,
        rows: 1,
        frameCount: 1,
        timestampsRendered: false,
      },
      frames: [{ index: 0, timeSec: 0 }],
    }
  }

  const durationSec = probe.durationSec
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new ClipDomainError('media-inspection-failed', 'Video stream has no measurable duration.')
  }
  const safeMax = Math.max(0, durationSec - 0.04)
  let samplingMode = 'range'
  let sampleEntries
  if (Array.isArray(times)) {
    samplingMode = 'times'
    const roundedDuration = Number(durationSec.toFixed(3))
    sampleEntries = times.map((raw, index) => {
      if (raw > durationSec + 0.1) {
        throw ClipDomainError.invalidJson(`times[${index}] (${raw}s) exceeds video duration (${roundedDuration}s). Specify times within [0, ${roundedDuration}].`)
      }
      const actual = Number(Math.min(safeMax, Math.max(0, raw)).toFixed(3))
      return Math.abs(actual - raw) > 1e-3
        ? { timeSec: actual, requestedTimeSec: Number(raw.toFixed(3)) }
        : { timeSec: actual }
    })
  } else {
    const rangeStart = fromSec ?? 0
    const rangeEnd = toSec ?? durationSec
    if (rangeStart < 0 || rangeEnd <= rangeStart || rangeEnd > durationSec + 0.1) {
      throw ClipDomainError.invalidJson(`Specify 0 <= fromSec < toSec <= ${Number(durationSec.toFixed(3))}.`)
    }
    const clampedEnd = Math.min(durationSec, rangeEnd)
    const rangeFrameCount = count ?? (durationSec <= 3 ? 4 : 9)
    const span = clampedEnd - rangeStart
    sampleEntries = Array.from({ length: rangeFrameCount }, (_, index) => {
      const raw = rangeStart + (span * (index + 0.5)) / rangeFrameCount
      return { timeSec: Number(Math.min(safeMax, Math.max(0, raw)).toFixed(3)) }
    })
  }
  const sampleTimes = sampleEntries.map((entry) => entry.timeSec)
  const frameCount = sampleEntries.length
  const cols = columns ?? (frameCount <= 2 ? frameCount : frameCount <= 4 ? 2 : 3)
  const rows = Math.ceil(frameCount / cols)
  const reqTileWidth = tileWidth ?? 320
  const cellW = Math.floor(reqTileWidth / 2) * 2
  const aspect = probe.height / probe.width
  const cellH = Math.max(90, Math.floor((cellW * aspect) / 2) * 2)

  const canDrawtext = timestamps ? await supportsDrawtext(bin, signal, runChild) : false
  let drawtextWorking = canDrawtext
  const workDir = await mkdtemp(join(paths.tmpDir, 'contact-sheet-'))
  try {
    const baseFilter = `scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=0x111318`
    for (let i = 0; i < sampleTimes.length; i++) {
      const t = sampleTimes[i]
      const framePath = join(workDir, `frame_${String(i).padStart(2, '0')}.png`)
      const label = escapeDrawtext(formatTimestamp(t))
      const drawFilter = `drawtext=text='${label}':x=8:y=h-th-8:fontsize=14:fontcolor=white:box=1:boxcolor=0x000000@0.68:boxborderw=4`
      const vf = drawtextWorking ? `${baseFilter},${drawFilter}` : baseFilter
      try {
        await runControlled({
          cmd: bin.ffmpeg,
          args: [
            '-hide_banner',
            '-loglevel', 'error',
            '-y',
            '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
            '-ss', String(t),
            '-i', filePath,
            '-frames:v', '1',
            '-vf', vf,
            framePath,
          ],
          timeoutMs: 20_000,
          signal,
          runChild,
          errorCodes: MEDIA_FFMPEG_ERRORS,
        })
      } catch (error) {
        if (error?.code === 'canceled') throw error
        if (drawtextWorking && /drawtext|freetype|font/i.test(error?.message || '')) {
          drawtextWorking = false
          if (!runChild) drawtextSupportCache.set(bin.ffmpeg, false)
          await runControlled({
            cmd: bin.ffmpeg,
            args: [
              '-hide_banner',
              '-loglevel', 'error',
              '-y',
              '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
              '-ss', String(t),
              '-i', filePath,
              '-frames:v', '1',
              '-vf', baseFilter,
              framePath,
            ],
            timeoutMs: 20_000,
            signal,
            runChild,
            errorCodes: MEDIA_FFMPEG_ERRORS,
          })
        } else {
          throw error
        }
      }
    }

    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner',
        '-loglevel', 'error',
        '-y',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-framerate', '1',
        '-i', join(workDir, 'frame_%02d.png'),
        '-vf', `tile=${cols}x${rows}:padding=6:margin=6:color=0x111318`,
        '-frames:v', '1',
        '-q:v', '3',
        outPath,
      ],
      timeoutMs: 20_000,
      signal,
      runChild,
      errorCodes: MEDIA_FFMPEG_ERRORS,
    })

    const fileInfo = await stat(outPath)
    if (!fileInfo.isFile() || fileInfo.size <= 0) {
      throw new ClipDomainError('media-inspection-failed', 'Contact sheet output was empty.')
    }
    const buf = await readFile(outPath)
    const dims = parseJpegDimensions(buf)
    if (!dims) {
      throw new ClipDomainError('media-inspection-failed', 'Contact sheet output is not a valid JPEG.')
    }
    return {
      sha256,
      displayName,
      mediaKind: 'video',
      durationSec: Number(durationSec.toFixed(3)),
      width: probe.width,
      height: probe.height,
      ...(probe.fps !== undefined ? { fps: probe.fps } : {}),
      hasAudio: probe.hasAudio,
      contactSheet: {
        path: outPath,
        bytes: buf.length,
        width: dims.width,
        height: dims.height,
        columns: cols,
        rows,
        frameCount: sampleTimes.length,
        samplingMode,
        timestampsRendered: Boolean(timestamps && drawtextWorking),
      },
      frames: sampleEntries.map((entry, index) => ({
        index,
        timeSec: entry.timeSec,
        ...(entry.requestedTimeSec !== undefined ? { requestedTimeSec: entry.requestedTimeSec } : {}),
      })),
    }
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch((err) => {
      console.warn('[omnimux-clip] Could not remove temp contact sheet dir:', err?.message ?? err)
    })
  }
}
