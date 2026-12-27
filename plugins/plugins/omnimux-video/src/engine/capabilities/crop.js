import { VideoError } from '../../errors.js'
import { resolveInputPath } from '../remote-media.js'

export const slug = 'video_crop'
export const timeoutMs = 600_000
export const destKind = 'single'

function requireFinite(value, key, min) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
    throw new VideoError('video-invalid-input', `video_crop ${key} must be a finite number >= ${min}`)
  }
  return value
}

export function validate(input) {
  if (!String(input?.videoUrl || '').trim()) {
    throw new VideoError('video-invalid-input', 'video_crop requires videoUrl')
  }
  if (input?.normalized !== undefined && typeof input.normalized !== 'boolean') {
    throw new VideoError('video-invalid-input', 'video_crop normalized must be a boolean')
  }
  const normalized = input?.normalized === true
  const x = requireFinite(input?.x, 'x', 0)
  const y = requireFinite(input?.y, 'y', 0)
  const width = requireFinite(input?.width, 'width', normalized ? 0.01 : 2)
  const height = requireFinite(input?.height, 'height', normalized ? 0.01 : 2)
  if (normalized) {
    if (x >= 1 || y >= 1) {
      throw new VideoError('video-invalid-input', 'video_crop normalized x and y must be < 1')
    }
    if (width > 1 || height > 1 || x + width > 1.001 || y + height > 1.001) {
      throw new VideoError('video-invalid-input', 'video_crop normalized box exceeds [0, 1] bounds')
    }
  }
  if (input?.keepAudio !== undefined && typeof input.keepAudio !== 'boolean') {
    throw new VideoError('video-invalid-input', 'video_crop keepAudio must be a boolean')
  }
}

function floorEven(value) {
  const n = Math.floor(value)
  return n % 2 === 0 ? n : n - 1
}

/**
 * Resolve normalized or pixel crop coordinates into even-aligned yuv420p pixel bounds
 * strictly contained within `[0, srcW] x [0, srcH]`.
 *
 * @param {{ srcW: number, srcH: number, x: number, y: number, width: number, height: number, normalized?: boolean }} params
 * @returns {{ x: number, y: number, width: number, height: number }}
 */
export function computeCropRect(params) {
  const srcW = floorEven(Math.max(0, Number(params.srcW) || 0))
  const srcH = floorEven(Math.max(0, Number(params.srcH) || 0))
  if (srcW < 2 || srcH < 2) {
    throw new VideoError('video-invalid-input', 'video_crop source video dimensions must be at least 2x2')
  }

  const rawX = params.normalized ? params.x * params.srcW : params.x
  const rawY = params.normalized ? params.y * params.srcH : params.y
  const rawW = params.normalized ? params.width * params.srcW : params.width
  const rawH = params.normalized ? params.height * params.srcH : params.height

  if (!params.normalized && (rawX >= params.srcW || rawY >= params.srcH)) {
    throw new VideoError('video-invalid-input', 'video_crop origin lies outside source video dimensions')
  }

  const x = Math.max(0, Math.min(floorEven(rawX), srcW - 2))
  const y = Math.max(0, Math.min(floorEven(rawY), srcH - 2))
  const maxW = Math.max(2, floorEven(srcW - x))
  const maxH = Math.max(2, floorEven(srcH - y))
  const width = Math.max(2, Math.min(floorEven(Math.round(rawW)), maxW))
  const height = Math.max(2, Math.min(floorEven(Math.round(rawH)), maxH))

  return { x, y, width, height }
}

/**
 * Pure FFmpeg argv builder for even-aligned yuv420p cropping.
 * @param {object} input
 * @param {{ x: number, y: number, width: number, height: number }} rect
 * @param {string} out
 */
export function buildCropArgs(input, rect, out) {
  const args = [
    '-i', String(input.videoUrl),
    '-vf', `crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}`,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '23',
    '-pix_fmt', 'yuv420p',
  ]
  if (input.keepAudio === false) {
    args.push('-an')
  } else {
    args.push('-c:a', 'aac')
  }
  args.push('-movflags', '+faststart', String(out))
  return args
}

/**
 * Probe display-oriented video dimensions accounting for ±90° / ±270° rotation
 * metadata in `stream.tags.rotate` or `stream.side_data_list[].rotation`, so
 * normalized crop bounds match browser `videoWidth` / `videoHeight` and FFmpeg
 * autorotation before `-vf crop`.
 *
 * @param {string} localPath
 * @param {{ runFprobe: (args: string[]) => Promise<string> }} ctx
 * @returns {Promise<{ width: number, height: number }>}
 */
export async function probeDisplayDimensions(localPath, ctx) {
  const stdout = await ctx.runFprobe([
    '-show_entries',
    'stream=codec_type,width,height:stream_tags=rotate:stream_side_data=rotation',
    '-of',
    'json',
    '-i',
    String(localPath),
  ])
  let info = {}
  try {
    info = JSON.parse(stdout || '{}')
  } catch {
    info = {}
  }
  const streams = Array.isArray(info.streams) ? info.streams : []
  const video = streams.find((s) => s?.codec_type === 'video') || streams[0] || {}
  const codedW = Math.max(0, Math.round(Number(video.width) || 0))
  const codedH = Math.max(0, Math.round(Number(video.height) || 0))

  let rotation = 0
  const sideData = Array.isArray(video.side_data_list) ? video.side_data_list : []
  for (const entry of sideData) {
    const r = Number(entry?.rotation)
    if (Number.isFinite(r)) {
      rotation = r
      break
    }
  }
  if (!rotation && video.tags?.rotate !== undefined) {
    const r = Number(video.tags.rotate)
    if (Number.isFinite(r)) rotation = r
  }
  const swapped = Math.abs(Math.round(rotation)) % 180 === 90
  return swapped ? { width: codedH, height: codedW } : { width: codedW, height: codedH }
}

/**
 * Execute video crop using display-oriented dimensions and even-pixel alignment.
 * @param {object} input
 * @param {{ dest: string, runFfmpeg: (args: string[]) => Promise<unknown>, runFprobe: (args: string[]) => Promise<string>, addFile: (p: string) => void }} ctx
 */
export async function execute(input, ctx) {
  validate(input)
  const videoUrl = await resolveInputPath(input.videoUrl, 'crop-input', ctx)
  const meta = await probeDisplayDimensions(videoUrl, ctx)
  const rect = computeCropRect({
    srcW: meta.width,
    srcH: meta.height,
    x: input.x,
    y: input.y,
    width: input.width,
    height: input.height,
    normalized: input.normalized === true,
  })
  const out = ctx.dest
  ctx.addFile(out)
  await ctx.runFfmpeg(buildCropArgs({ ...input, videoUrl }, rect, out))
  return {
    files: [
      {
        path: out,
        kind: 'video',
        meta: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          sourceWidth: meta.width,
          sourceHeight: meta.height,
        },
      },
    ],
  }
}
