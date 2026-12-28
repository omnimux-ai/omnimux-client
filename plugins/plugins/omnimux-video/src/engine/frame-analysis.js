import { DEFAULT_MAX_RAW_STDOUT_BYTES } from './ffmpeg.js'

const FLAT_STD = 8.0
const JUMP_MIN_CHANGED = 0.17
const JUMP_RATIO = 2.5
const JUMP_QUIET = 2
const JUMP_MIN_RETURN = 0.7
const SHORT_SHOT_S = 0.12

export function parseProbeStdout(probeRes) {
  if (typeof probeRes === 'string') return probeRes
  if (probeRes && typeof probeRes === 'object' && typeof probeRes.stdout === 'string') return probeRes.stdout
  return String(probeRes || '')
}

/**
 * Parse an ffprobe rational or numeric frame rate string (e.g. "30000/1001", "24/1", "25").
 * @param {unknown} rateStr
 * @returns {number}
 */
export function parseFrameRate(rateStr) {
  if (typeof rateStr === 'number') {
    return Number.isFinite(rateStr) && rateStr > 0 && rateStr <= 240 ? rateStr : 30
  }
  const text = String(rateStr ?? '').trim()
  if (!text) return 30
  const frac = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)$/.exec(text)
  if (frac) {
    const num = Number(frac[1])
    const den = Number(frac[2])
    const v = den > 0 ? num / den : 0
    return Number.isFinite(v) && v > 0 && v <= 240 ? v : 30
  }
  const v = Number(text)
  return Number.isFinite(v) && v > 0 && v <= 240 ? v : 30
}

/**
 * Probe primary video stream metadata and audio presence via ffprobe.
 * @param {string} localPath
 * @param {{ runFprobe: (args: string[]) => Promise<string> }} ctx
 * @returns {Promise<{ width: number, height: number, fps: number, duration: number, nbFrames: number, hasAudio: boolean }>}
 */
export async function probeVideoStream(localPath, ctx) {
  const stdout = await ctx.runFprobe([
    '-show_entries',
    'stream=codec_type,width,height,r_frame_rate,avg_frame_rate,duration,nb_frames:format=duration',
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
  const hasAudio = streams.some((s) => s?.codec_type === 'audio')
  const avgRaw = String(video.avg_frame_rate ?? '').trim()
  const rateRaw = avgRaw && avgRaw !== '0/0' ? avgRaw : video.r_frame_rate
  const fps = parseFrameRate(rateRaw)
  const width = Math.max(0, Math.round(Number(video.width) || 0))
  const height = Math.max(0, Math.round(Number(video.height) || 0))
  const nbFramesRaw = Number(video.nb_frames)
  let nbFrames = Number.isFinite(nbFramesRaw) && nbFramesRaw > 0 ? Math.round(nbFramesRaw) : 0
  let duration = Number(video.duration)
  if (!Number.isFinite(duration) || duration <= 0) {
    duration = Number(info.format?.duration)
  }
  if ((!Number.isFinite(duration) || duration <= 0) && nbFrames > 0) {
    duration = nbFrames / fps
  }
  if (!Number.isFinite(duration) || duration < 0) duration = 0
  if (nbFrames === 0 && duration > 0) {
    nbFrames = Math.max(1, Math.round(duration * fps))
  }
  return { width, height, fps, duration, nbFrames, hasAudio }
}

function clampEven(value) {
  const v = Math.max(16, Math.round(value))
  return v % 2 === 0 ? v : v + 1
}

/**
 * Compute even analysis thumbnail dimensions preserving aspect ratio.
 * @param {number} srcW
 * @param {number} srcH
 * @param {number} targetEdge
 * @param {'width' | 'short'} [mode]
 * @returns {{ width: number, height: number }}
 */
export function computeThumbDims(srcW, srcH, targetEdge, mode = 'width') {
  const w0 = Number(srcW) > 0 ? Number(srcW) : 320
  const h0 = Number(srcH) > 0 ? Number(srcH) : 180
  const edge = Math.max(16, Number(targetEdge) || 96)
  const scale = mode === 'short' ? edge / Math.min(w0, h0) : edge / w0
  return {
    width: clampEven(w0 * scale),
    height: clampEven(h0 * scale),
  }
}

/**
 * Decode small rawvideo frames through ctx.runFfmpegRaw and slice into zero-copy Uint8Array views.
 * @param {string} localPath
 * @param {{
 *   width: number,
 *   height: number,
 *   fps?: number,
 *   startSeconds?: number,
 *   durationSeconds?: number,
 *   maxFrames?: number,
 *   pixFmt?: 'rgb24' | 'gray',
 *   maxStdoutBytes?: number,
 * }} opts
 * @param {{ runFfmpegRaw: (args: string[], opts?: object) => Promise<{ stdout: Buffer }> }} ctx
 * @returns {Promise<Uint8Array[]>}
 */
export async function decodeSmallFrames(localPath, opts, ctx) {
  const width = Math.max(2, Math.round(opts.width))
  const height = Math.max(2, Math.round(opts.height))
  const pixFmt = opts.pixFmt === 'gray' ? 'gray' : 'rgb24'
  const bpp = pixFmt === 'gray' ? 1 : 3
  const frameBytes = width * height * bpp
  const maxFrames = Number.isInteger(opts.maxFrames) && opts.maxFrames > 0 ? opts.maxFrames : 4500
  const maxStdoutBytes = Number.isFinite(opts.maxStdoutBytes) && opts.maxStdoutBytes > 0
    ? opts.maxStdoutBytes
    : Math.min(DEFAULT_MAX_RAW_STDOUT_BYTES, frameBytes * (maxFrames + 1))

  const args = []
  if (Number.isFinite(opts.startSeconds) && opts.startSeconds > 0) {
    args.push('-ss', String(opts.startSeconds))
  }
  args.push('-i', String(localPath))
  if (Number.isFinite(opts.durationSeconds) && opts.durationSeconds > 0) {
    args.push('-t', String(opts.durationSeconds))
  }
  const vf = []
  if (Number.isFinite(opts.fps) && opts.fps > 0) {
    vf.push(`fps=${opts.fps}`)
  }
  vf.push(`scale=${width}:${height}:flags=area`)
  args.push('-an', '-vf', vf.join(','), '-frames:v', String(maxFrames), '-f', 'rawvideo', '-pix_fmt', pixFmt, 'pipe:1')

  const { stdout } = await ctx.runFfmpegRaw(args, { maxStdoutBytes })
  const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout || '')
  const count = Math.min(maxFrames, Math.floor(buf.length / frameBytes))
  /** @type {Uint8Array[]} */
  const frames = new Array(count)
  for (let i = 0; i < count; i += 1) {
    const start = i * frameBytes
    frames[i] = buf.subarray(start, start + frameBytes)
  }
  return frames
}

/**
 * Convert an RGB24 frame buffer to 8-bit grayscale luma.
 * @param {Uint8Array} rgb
 * @param {number} width
 * @param {number} height
 * @returns {Uint8Array}
 */
export function rgbToGray(rgb, width, height) {
  const n = width * height
  const gray = new Uint8Array(n)
  for (let i = 0, p = 0; i < n; i += 1, p += 3) {
    gray[i] = Math.round(0.299 * rgb[p] + 0.587 * rgb[p + 1] + 0.114 * rgb[p + 2])
  }
  return gray
}

/**
 * Compute an L1-normalized 3D HSV histogram from RGB24 pixels.
 * @param {Uint8Array} rgb
 * @param {number} width
 * @param {number} height
 * @param {number} [hBins]
 * @param {number} [sBins]
 * @param {number} [vBins]
 * @returns {Float32Array}
 */
export function hsvHistogram(rgb, width, height, hBins = 16, sBins = 4, vBins = 4) {
  const n = width * height
  const sv = sBins * vBins
  const hist = new Float32Array(hBins * sv)
  if (n <= 0) return hist
  for (let i = 0, p = 0; i < n; i += 1, p += 3) {
    const r = rgb[p] / 255
    const g = rgb[p + 1] / 255
    const b = rgb[p + 2] / 255
    const max = r >= g && r >= b ? r : g >= b ? g : b
    const min = r <= g && r <= b ? r : g <= b ? g : b
    const d = max - min
    let h = 0
    if (d > 1e-6) {
      if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6
      else if (max === g) h = ((b - r) / d + 2) / 6
      else h = ((r - g) / d + 4) / 6
    }
    const s = max > 1e-6 ? d / max : 0
    const v = max
    const hi = Math.min(hBins - 1, Math.floor(h * hBins))
    const si = Math.min(sBins - 1, Math.floor(s * sBins))
    const vi = Math.min(vBins - 1, Math.floor(v * vBins))
    hist[hi * sv + si * vBins + vi] += 1
  }
  const inv = 1 / n
  for (let i = 0; i < hist.length; i += 1) hist[i] *= inv
  return hist
}

/**
 * Bhattacharyya distance in [0, 1] between two L1-normalized histograms.
 * @param {Float32Array | number[]} h1
 * @param {Float32Array | number[]} h2
 * @returns {number}
 */
export function bhattacharyyaDistance(h1, h2) {
  let bc = 0
  const len = Math.min(h1.length, h2.length)
  for (let i = 0; i < len; i += 1) {
    const prod = h1[i] * h2[i]
    if (prod > 0) bc += Math.sqrt(prod)
  }
  return Math.sqrt(Math.max(0, 1 - Math.min(1, bc)))
}

function l2Normalize(vec) {
  let sumSq = 0
  for (let i = 0; i < vec.length; i += 1) sumSq += vec[i] * vec[i]
  const norm = Math.sqrt(sumSq)
  if (norm <= 1e-5) {
    vec.fill(0)
    return vec
  }
  const inv = 1 / norm
  for (let i = 0; i < vec.length; i += 1) vec[i] *= inv
  return vec
}

/**
 * Color-blind layout signature: area-downsampled grayscale, 3x3 box blur,
 * concatenated L2-normalized |SobelX|, |SobelY|, and zero-mean luma, unit length.
 * @param {Uint8Array} gray
 * @param {number} width
 * @param {number} height
 * @param {number} [outW]
 * @returns {Float32Array}
 */
export function computeStructVec(gray, width, height, outW = 24) {
  const sw = Math.max(8, Math.round(outW))
  const sh = Math.max(8, Math.round(sw * height / Math.max(1, width)))
  const small = new Float32Array(sw * sh)
  for (let y = 0; y < sh; y += 1) {
    const y0 = Math.floor((y * height) / sh)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / sh))
    for (let x = 0; x < sw; x += 1) {
      const x0 = Math.floor((x * width) / sw)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / sw))
      let sum = 0
      let cnt = 0
      for (let yy = y0; yy < Math.min(height, y1); yy += 1) {
        const row = yy * width
        for (let xx = x0; xx < Math.min(width, x1); xx += 1) {
          sum += gray[row + xx]
          cnt += 1
        }
      }
      small[y * sw + x] = cnt > 0 ? sum / cnt : 0
    }
  }
  const blurred = new Float32Array(sw * sh)
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      let sum = 0
      for (let dy = -1; dy <= 1; dy += 1) {
        const yy = Math.max(0, Math.min(sh - 1, y + dy))
        const row = yy * sw
        for (let dx = -1; dx <= 1; dx += 1) {
          const xx = Math.max(0, Math.min(sw - 1, x + dx))
          sum += small[row + xx]
        }
      }
      blurred[y * sw + x] = sum / 9
    }
  }
  const n = sw * sh
  const grad = new Float32Array(n * 2)
  const at = (x, y) => blurred[Math.max(0, Math.min(sh - 1, y)) * sw + Math.max(0, Math.min(sw - 1, x))]
  for (let y = 0; y < sh; y += 1) {
    for (let x = 0; x < sw; x += 1) {
      const gx = -at(x - 1, y - 1) + at(x + 1, y - 1)
        - 2 * at(x - 1, y) + 2 * at(x + 1, y)
        - at(x - 1, y + 1) + at(x + 1, y + 1)
      const gy = -at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1)
        + at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)
      const idx = y * sw + x
      grad[idx] = Math.abs(gx)
      grad[n + idx] = Math.abs(gy)
    }
  }
  l2Normalize(grad)

  const luma = new Float32Array(n)
  let mean = 0
  for (let i = 0; i < n; i += 1) mean += blurred[i]
  mean /= Math.max(1, n)
  for (let i = 0; i < n; i += 1) luma[i] = blurred[i] - mean
  l2Normalize(luma)

  const vec = new Float32Array(n * 3)
  vec.set(grad, 0)
  vec.set(luma, n * 2)
  return l2Normalize(vec)
}

/**
 * Dot product (cosine similarity for unit vectors).
 * @param {Float32Array | number[]} a
 * @param {Float32Array | number[]} b
 * @returns {number}
 */
export function dotVec(a, b) {
  const len = Math.min(a.length, b.length)
  let sum = 0
  for (let i = 0; i < len; i += 1) sum += a[i] * b[i]
  return sum
}

function medianOf(values) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const mid = sorted.length >> 1
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid])
}

function percentileOf(values, p) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, p))
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function computeLocalMedian(arr, radius) {
  const n = arr.length
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const lo = Math.max(0, i - radius)
    const hi = Math.min(n, i + radius + 1)
    const win = []
    for (let j = lo; j < hi; j += 1) {
      if (hi - lo <= 1 || j !== i) win.push(arr[j])
    }
    out[i] = medianOf(win)
  }
  return out
}

function frameStats(gray) {
  const n = gray.length
  if (n === 0) return { mean: 0, std: 0 }
  let sum = 0
  for (let i = 0; i < n; i += 1) sum += gray[i]
  const mean = sum / n
  let varSum = 0
  for (let i = 0; i < n; i += 1) {
    const d = gray[i] - mean
    varSum += d * d
  }
  return { mean, std: Math.sqrt(varSum / n) }
}

/**
 * Compute normalized block-level motion curve across consecutive grayscale frames.
 * @param {Uint8Array[]} grayFrames
 * @param {number} width
 * @param {number} height
 * @param {number} [gridW]
 * @param {number} [gridH]
 * @returns {Float32Array}
 */
export function computeBlockMotionCurve(grayFrames, width, height, gridW = 12, gridH = 8) {
  const n = grayFrames.length
  if (n === 0) return new Float32Array(0)
  const gw = Math.max(1, Math.min(width, gridW))
  const gh = Math.max(1, Math.min(height, gridH))
  const raw = new Float32Array(n)
  const blockSum = new Float32Array(gw * gh)
  const blockCnt = new Uint32Array(gw * gh)
  const xMap = new Uint16Array(width)
  const yMap = new Uint16Array(height)
  for (let x = 0; x < width; x += 1) xMap[x] = Math.min(gw - 1, Math.floor((x * gw) / width))
  for (let y = 0; y < height; y += 1) {
    const by = Math.min(gh - 1, Math.floor((y * gh) / height))
    yMap[y] = by
    for (let x = 0; x < width; x += 1) blockCnt[by * gw + xMap[x]] += 1
  }

  for (let i = 1; i < n; i += 1) {
    const cur = grayFrames[i]
    const prev = grayFrames[i - 1]
    blockSum.fill(0)
    for (let y = 0; y < height; y += 1) {
      const row = y * width
      const bRow = yMap[y] * gw
      for (let x = 0; x < width; x += 1) {
        const idx = row + x
        blockSum[bRow + xMap[x]] += Math.abs(cur[idx] - prev[idx])
      }
    }
    let maxBlock = 0
    for (let b = 0; b < blockSum.length; b += 1) {
      if (blockCnt[b] > 0) {
        const avg = blockSum[b] / blockCnt[b]
        if (avg > maxBlock) maxBlock = avg
      }
    }
    raw[i] = maxBlock / 255
  }

  if (n >= 8) {
    const interior = []
    for (let i = 2; i < n - 2; i += 1) interior.push(raw[i])
    const midCap = percentileOf(interior, 0.95) * 1.5
    if (midCap > 0.01) {
      raw[0] = Math.min(raw[0], midCap)
      raw[1] = Math.min(raw[1], midCap)
      raw[n - 2] = Math.min(raw[n - 2], midCap)
      raw[n - 1] = Math.min(raw[n - 1], midCap)
    }
  }

  let curve = raw
  if (n >= 3) {
    const held = new Float32Array(n)
    for (let i = 0; i < n; i += 1) {
      let mx = raw[i]
      if (i >= 1 && raw[i - 1] > mx) mx = raw[i - 1]
      if (i >= 2 && raw[i - 2] > mx) mx = raw[i - 2]
      held[i] = mx
    }
    const smooth = new Float32Array(n)
    for (let i = 0; i < n; i += 1) {
      const left = i > 0 ? held[i - 1] : 0
      const right = i + 1 < n ? held[i + 1] : 0
      smooth[i] = (left + held[i] + right) / 3
    }
    curve = smooth
  }

  let top = 0
  for (let i = 0; i < n; i += 1) {
    if (curve[i] > top) top = curve[i]
  }
  if (top < 0.03) return new Float32Array(n)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) out[i] = curve[i] / top
  return out
}

/**
 * Dynamic time warping map aligning a generated motion curve onto a reference shot's motion curve.
 * Steps are restricted to 0..3 (monotonic non-decreasing). Returns null if either curve is flat or exceeds maxCells.
 * @param {Float32Array | number[]} refCurve
 * @param {Float32Array | number[]} genCurve
 * @param {{ maxSpeedup?: number, maxSlowdown?: number, stepCost?: number, maxCells?: number }} [opts]
 * @returns {number[] | null}
 */
export function computeWarpMap(
  refCurve,
  genCurve,
  { maxSpeedup = 3.0, maxSlowdown = 1.25, stepCost = 0.04, maxCells = 2_500_000 } = {},
) {
  const n = refCurve.length
  const m = genCurve.length
  if (n < 4 || m < 2 || n * m > maxCells) return null
  let refHas = false
  let genHas = false
  for (let i = 0; i < n; i += 1) {
    if (refCurve[i] > 0) { refHas = true; break }
  }
  for (let j = 0; j < m; j += 1) {
    if (genCurve[j] > 0) { genHas = true; break }
  }
  if (!refHas || !genHas) return null

  // Clamp r to the DP step ceiling (3) so end is always reachable even when maxSpeedup > 3.
  const r = Math.max(1 / maxSlowdown, Math.min(maxSpeedup, 3.0, m / n))
  const end = Math.min(m - 1, Math.round((n - 1) * r))
  const pen = [0, 1, 2, 3].map((k) => stepCost * (k - r) ** 2)
  const INF = 1e18
  const prevRow = new Float64Array(m).fill(INF)
  const curRow = new Float64Array(m).fill(INF)
  const back = new Int8Array(n * m)

  prevRow[0] = Math.abs(refCurve[0] - genCurve[0])
  for (let i = 1; i < n; i += 1) {
    const rVal = refCurve[i]
    const rowOff = i * m
    for (let j = 0; j < m; j += 1) {
      let best = INF
      let arg = 0
      for (let k = 0; k <= 3; k += 1) {
        const pj = j - k
        if (pj < 0) break
        const cand = prevRow[pj] + pen[k]
        if (cand < best) {
          best = cand
          arg = k
        }
      }
      curRow[j] = best >= INF ? INF : best + Math.abs(rVal - genCurve[j])
      back[rowOff + j] = arg
    }
    prevRow.set(curRow)
  }
  if (prevRow[end] >= INF) return null

  const path = new Array(n)
  let j = end
  path[n - 1] = j
  for (let i = n - 1; i >= 1; i -= 1) {
    j -= back[i * m + j]
    path[i - 1] = j
  }
  return path
}

function meanAbsGrayDiff(a, b) {
  const n = a.length
  if (n === 0) return 0
  let sum = 0
  for (let i = 0; i < n; i += 1) sum += Math.abs(a[i] - b[i])
  return sum / n
}

function frameReturns(grayFrames, i, span = 4) {
  const n = grayFrames.length
  if (i < 1 || i + 1 >= n) return 1.0
  const cur = grayFrames[i]
  const first = meanAbsGrayDiff(cur, grayFrames[i - 1]) + 1e-6
  let best = Number.POSITIVE_INFINITY
  for (let j = Math.max(0, i - 3); j < i; j += 1) {
    const before = grayFrames[j]
    const jump = meanAbsGrayDiff(cur, before) + 1e-6
    if (jump < 0.2 * first) continue
    let minLater = Number.POSITIVE_INFINITY
    for (let k = i + 1; k < Math.min(n, i + 1 + span); k += 1) {
      const d = meanAbsGrayDiff(grayFrames[k], before)
      if (d < minLater) minLater = d
    }
    const ratio = minLater / jump
    if (ratio < best) best = ratio
  }
  return best === Number.POSITIVE_INFINITY ? 1.0 : best
}

function meanAbsRgbDiff(a, b) {
  const n = a.length
  if (n === 0) return 0
  let sum = 0
  for (let i = 0; i < n; i += 3) {
    const dr = Math.abs(a[i] - b[i])
    const dg = Math.abs(a[i + 1] - b[i + 1])
    const db = Math.abs(a[i + 2] - b[i + 2])
    sum += dr >= dg && dr >= db ? dr : dg >= db ? dg : db
  }
  return sum / (n / 3)
}

function rgbFrameReturns(rgbFrames, i, span = 4) {
  const n = rgbFrames.length
  if (i < 1 || i + 1 >= n) return 1.0
  const cur = rgbFrames[i]
  const first = meanAbsRgbDiff(cur, rgbFrames[i - 1]) + 1e-6
  let best = Number.POSITIVE_INFINITY
  for (let j = Math.max(0, i - 3); j < i; j += 1) {
    const before = rgbFrames[j]
    const jump = meanAbsRgbDiff(cur, before) + 1e-6
    if (jump < 0.2 * first) continue
    let minLater = Number.POSITIVE_INFINITY
    for (let k = i + 1; k < Math.min(n, i + 1 + span); k += 1) {
      const d = meanAbsRgbDiff(rgbFrames[k], before)
      if (d < minLater) minLater = d
    }
    const ratio = minLater / jump
    if (ratio < best) best = ratio
  }
  return best === Number.POSITIVE_INFINITY ? 1.0 : best
}

function isBriefFlash(grayFrames, luma, i) {
  const n = grayFrames.length
  if (i + 2 >= n) return false
  let pre = Number.POSITIVE_INFINITY
  for (let j = Math.max(0, i - 3); j < i; j += 1) {
    if (luma[j] < pre) pre = luma[j]
  }
  if (!Number.isFinite(pre)) return false
  const rise = luma[i] - pre
  if (rise <= 5.0) return false
  return luma[i + 2] - pre < 0.5 * rise && frameReturns(grayFrames, i) < 0.6
}

function isBackToBefore(grayFrames, i) {
  if (i < 3) return false
  const cur = grayFrames[i]
  const first = meanAbsGrayDiff(cur, grayFrames[i - 1])
  if (first < 0.5) return false
  const d2 = meanAbsGrayDiff(cur, grayFrames[i - 2])
  const d3 = meanAbsGrayDiff(cur, grayFrames[i - 3])
  return Math.min(d2, d3) < 0.3 * first
}

function isJumpCut(grayFrames, changed, pixDiff, i) {
  const n = grayFrames.length
  if (i < 4 || i + 4 > n) return false
  if (changed[i] < JUMP_MIN_CHANGED) return false
  const leftC = []
  const rightC = []
  const leftD = []
  const rightD = []
  for (let j = Math.max(0, i - 6); j < i; j += 1) { leftC.push(changed[j]); leftD.push(pixDiff[j]) }
  for (let j = i + 1; j < Math.min(n, i + 7); j += 1) { rightC.push(changed[j]); rightD.push(pixDiff[j]) }
  const sideC = Math.max(medianOf(leftC), medianOf(rightC))
  const sideD = Math.max(medianOf(leftD), medianOf(rightD))
  if (changed[i] < JUMP_RATIO * (sideC + 0.02) || pixDiff[i] < 2.0 * (sideD + 0.004)) return false
  let nearMax = 0
  for (let j = i - JUMP_QUIET; j < i; j += 1) if (changed[j] > nearMax) nearMax = changed[j]
  for (let j = i + 1; j <= i + JUMP_QUIET; j += 1) if (changed[j] > nearMax) nearMax = changed[j]
  if (nearMax > 0.5 * changed[i]) return false
  return frameReturns(grayFrames, i) >= JUMP_MIN_RETURN
}

function isSteadyMorph(grayFrames, i, k) {
  const n = grayFrames.length
  const rate = (a, b) => {
    const lo = Math.max(0, a)
    const hi = Math.min(n - 1, b)
    if (hi - lo < k) return null
    return (meanAbsGrayDiff(grayFrames[hi], grayFrames[lo]) * (2 * k)) / (hi - lo)
  }
  const mid = rate(i - k, i + k)
  const around = [rate(i - 3 * k, i - k), rate(i + k, i + 3 * k)].filter((v) => v !== null)
  return Boolean(mid && around.length > 0 && mid < 1.3 * Math.max(...around))
}

function isCleanCut(boundary) {
  return boundary && (boundary.kind === 'cut' || boundary.kind === 'jump') && boundary.score >= 0.35
}

function maxChangedInRange(changed, from, to) {
  let mx = 0
  for (let i = Math.max(0, from); i < Math.min(changed.length, to); i += 1) {
    if (changed[i] > mx) mx = changed[i]
  }
  return mx
}

/**
 * Pure-JS adaptive shot-boundary detector over RGB24 thumbnail frames.
 * Handles hard cuts, same-luma flat-card hue flips, jump cuts, fades through black/white,
 * linear dissolves, and suppresses 1-2 frame flashes/glitches.
 *
 * @param {Uint8Array[]} rgbFrames
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {{ threshold?: number, minShotSeconds?: number, detectDissolves?: boolean, detectFades?: boolean, detectJumpCuts?: boolean }} [opts]
 */
export function detectAdaptiveCuts(
  rgbFrames,
  width,
  height,
  fps,
  { threshold = 0.30, minShotSeconds = 0.35, detectDissolves = true, detectFades = true, detectJumpCuts = true } = {},
) {
  const n = rgbFrames.length
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  if (n === 0) return { cuts: [], shots: [] }
  const pxCount = width * height
  const grayFrames = new Array(n)
  const histDist = new Float32Array(n)
  const pixDiff = new Float32Array(n)
  const changed = new Float32Array(n)
  const rgbChanged = new Float32Array(n)
  const isFlatPair = new Uint8Array(n)
  const luma = new Float32Array(n)
  const lumaStd = new Float32Array(n)
  const score = new Float32Array(n)

  let prevHist = null
  let prevGray = null
  let prevRgb = null
  let prevStd = 0
  for (let i = 0; i < n; i += 1) {
    const rgb = rgbFrames[i]
    const gray = rgbToGray(rgb, width, height)
    const stats = frameStats(gray)
    const hist = hsvHistogram(rgb, width, height, 16, 4, 4)
    grayFrames[i] = gray
    luma[i] = stats.mean
    lumaStd[i] = stats.std
    if (prevHist !== null) {
      histDist[i] = bhattacharyyaDistance(prevHist, hist)
      pixDiff[i] = meanAbsGrayDiff(gray, prevGray) / 255
      const thr = Math.max(6.0, 0.35 * Math.min(stats.std, prevStd))
      const flatPair = stats.std < FLAT_STD || prevStd < FLAT_STD
      isFlatPair[i] = flatPair ? 1 : 0
      let chgCount = 0
      if (flatPair) {
        for (let p = 0; p < pxCount * 3; p += 3) {
          const dr = Math.abs(rgb[p] - prevRgb[p])
          const dg = Math.abs(rgb[p + 1] - prevRgb[p + 1])
          const db = Math.abs(rgb[p + 2] - prevRgb[p + 2])
          const mx = dr >= dg && dr >= db ? dr : dg >= db ? dg : db
          if (mx > thr) chgCount += 1
        }
        changed[i] = pxCount > 0 ? chgCount / pxCount : 0
        rgbChanged[i] = changed[i]
      } else {
        for (let p = 0; p < pxCount; p += 1) {
          if (Math.abs(gray[p] - prevGray[p]) > thr) chgCount += 1
        }
        changed[i] = pxCount > 0 ? chgCount / pxCount : 0
        if (histDist[i] > 0.55) {
          let rgbCnt = 0
          for (let p = 0; p < pxCount * 3; p += 3) {
            const dr = Math.abs(rgb[p] - prevRgb[p])
            const dg = Math.abs(rgb[p + 1] - prevRgb[p + 1])
            const db = Math.abs(rgb[p + 2] - prevRgb[p + 2])
            const mx = dr >= dg && dr >= db ? dr : dg >= db ? dg : db
            if (mx > thr) rgbCnt += 1
          }
          rgbChanged[i] = pxCount > 0 ? rgbCnt / pxCount : 0
        }
      }
      score[i] = 0.6 * histDist[i] + 0.4 * Math.min(1, pixDiff[i] * 4.0)
    }
    prevHist = hist
    prevGray = gray
    prevRgb = rgb
    prevStd = stats.std
  }

  const radius = Math.max(4, Math.round(safeFps * 0.5))
  const baseScore = computeLocalMedian(score, radius)
  const baseChanged = computeLocalMedian(changed, radius)
  const baseHist = computeLocalMedian(histDist, radius)
  /** @type {Map<number, { kind: string, score: number }>} */
  const boundaries = new Map()

  for (let i = 1; i < n; i += 1) {
    // Only promote non-flat frames to the RGB channel-diff path on a sharp, isolated histogram spike
    // (prevents textured cross-hue dissolves from emitting spurious hard cuts on every frame).
    let usedRgbSpike = false
    let effChanged = changed[i]
    if (!isFlatPair[i] && histDist[i] > 0.55 && rgbChanged[i] > 0.45 && baseHist[i] < 0.08 && histDist[i] > baseHist[i] * 5 + 0.35) {
      let prevQuiet = true
      if (i >= 2 && histDist[i - 1] > 0.15) prevQuiet = false
      if (i + 1 < n && histDist[i + 1] > 0.15) prevQuiet = false
      if (prevQuiet) {
        effChanged = rgbChanged[i]
        usedRgbSpike = true
      }
    }
    const s = score[i]
    const strong = s > threshold && s > baseScore[i] * 2.5 + 0.06 && effChanged > 0.25
    const relative = effChanged > 0.45 && effChanged > baseChanged[i] * 3 + 0.2 && s > baseScore[i] * 4 + 0.03
    let stillSwap = false
    if (s > threshold && histDist[i] > 0.25 && effChanged > 0.18 && baseChanged[i] < 0.01 && s > baseScore[i] * 5 + 0.1 && i >= 3) {
      let maxPrevDiff = 0
      for (let j = i - 3; j < i; j += 1) if (pixDiff[j] > maxPrevDiff) maxPrevDiff = pixDiff[j]
      stillSwap = maxPrevDiff < 1e-3
    }
    const jump = detectJumpCuts && isJumpCut(grayFrames, changed, pixDiff, i)
    if (strong || relative || stillSwap || jump) {
      if (isBriefFlash(grayFrames, luma, i) || isBackToBefore(grayFrames, i)) continue
      if (usedRgbSpike && rgbFrameReturns(rgbFrames, i) < 0.5) continue
      const sameTake = jump && histDist[i] < 0.4 && effChanged < 0.5
      boundaries.set(i, {
        kind: sameTake ? 'jump' : 'cut',
        score: Math.max(s, effChanged),
      })
    }
  }

  if (detectFades) {
    const medLuma = medianOf(Array.from(luma))
    const loL = Math.min(10.0, medLuma * 0.35)
    let i = 0
    while (i < n) {
      const isDark = luma[i] < loL
      const isBright = luma[i] > 248
      if (isDark || isBright) {
        let j = i
        let minStd = lumaStd[i]
        while (j < n && (isDark ? luma[j] < loL : luma[j] > 248)) {
          if (lumaStd[j] < minStd) minStd = lumaStd[j]
          j += 1
        }
        if (i > 0 && j < n && j - i <= safeFps * 2.5 && minStd < 4.0) {
          // Reject 1-2 frame flashes/strobes where the picture immediately returns to the same frame.
          const isShortFlash = j - i <= 2 && meanAbsGrayDiff(grayFrames[i - 1], grayFrames[j]) < 15
          if (!isShortFlash) {
            const maxRamp = Math.max(2, Math.round(safeFps * 0.8))
            // Walk outward along gentle monotonic luma ramps, stopping at real luma discontinuities so adjacent hard cuts survive.
            let rampStart = i
            while (rampStart > 0 && i - rampStart < maxRamp) {
              const cur = luma[rampStart]
              const prev = luma[rampStart - 1]
              const step = isDark ? prev - cur : cur - prev
              if (step > 2 && step <= 35) rampStart -= 1
              else break
            }
            let rampEnd = j
            while (rampEnd + 1 < n && rampEnd - j < maxRamp) {
              const cur = luma[rampEnd]
              const next = luma[rampEnd + 1]
              const step = isDark ? next - cur : cur - next
              if (step > 2 && step <= 35) rampEnd += 1
              else break
            }
            const hasFadeRamp = (i - rampStart >= 2) || (rampEnd - j >= 2)
            const toDelete = hasFadeRamp
              ? [...boundaries.keys()].filter((b) => (
                (b > rampStart && b < rampEnd)
                || b === j
                || (b === rampEnd && rampEnd > j && Math.abs(luma[b] - luma[b - 1]) <= 35)
              ))
              : []
            let tooClose = false
            for (const b of boundaries.keys()) {
              if (toDelete.includes(b)) continue
              if (Math.abs(j - b) < radius) { tooClose = true; break }
            }
            if (!tooClose) {
              for (const b of toDelete) boundaries.delete(b)
              boundaries.set(j, { kind: 'fade', score: 0.5 })
            }
          }
        }
        i = j
      } else {
        i += 1
      }
    }
  }

  if (detectDissolves && n > 2 * safeFps) {
    const ks = [...new Set([
      Math.max(2, Math.round(safeFps * 0.12)),
      Math.max(3, Math.round(safeFps * 0.2)),
      Math.max(5, Math.round(safeFps * 0.45)),
    ])].sort((a, b) => a - b)
    for (const k of ks) {
      const cands = []
      for (let i = k; i < n - k; i += 1) {
        let maxS = 0
        let maxPix = 0
        let hasCutInside = false
        for (let t = i - k + 1; t <= i + k; t += 1) {
          if (score[t] > maxS) maxS = score[t]
          if (pixDiff[t] > maxPix) maxPix = pixDiff[t]
          if (boundaries.has(t)) hasCutInside = true
        }
        // Allow quantized HSV bin jumps during smooth cross-fades when pixel change per frame stays gentle.
        if (hasCutInside || maxPix >= 0.25 || (maxS >= threshold && maxPix >= 0.15)) continue
        const A = grayFrames[i - k]
        const B = grayFrames[i + k]
        const M = grayFrames[i]
        const thr = Math.max(6.0, 0.35 * Math.min(lumaStd[i - k], lumaStd[i + k]))
        let farCount = 0
        let denom = 0
        let numer = 0
        let absDSum = 0
        for (let p = 0; p < pxCount; p += 1) {
          const d = B[p] - A[p]
          const ad = Math.abs(d)
          if (ad > thr) farCount += 1
          denom += d * d
          numer += (M[p] - A[p]) * d
          absDSum += ad
        }
        if (pxCount === 0 || farCount / pxCount < 0.15 || denom <= 0) continue
        const alpha = numer / denom
        if (alpha < 0.2 || alpha > 0.8) continue
        let residSum = 0
        for (let p = 0; p < pxCount; p += 1) {
          residSum += Math.abs(M[p] - (A[p] + alpha * (B[p] - A[p])))
        }
        const resid = residSum / (absDSum + 1e-6)
        if (resid < 0.20 && !isSteadyMorph(grayFrames, i, k)) {
          cands.push({ frame: i, resid })
        }
      }
      cands.sort((a, b) => a.resid - b.resid)
      for (const cand of cands) {
        let tooClose = false
        for (const b of boundaries.keys()) {
          if (Math.abs(cand.frame - b) <= 2 * k) { tooClose = true; break }
        }
        if (!tooClose) boundaries.set(cand.frame, { kind: 'dissolve', score: Math.round((1 - cand.resid) * 1000) / 1000 })
      }
    }
  }

  const minLen = Math.max(1, Math.round(minShotSeconds * safeFps))
  const shortLen = Math.max(1, Math.round(SHORT_SHOT_S * safeFps))
  const sortedBounds = [...boundaries.keys()].sort((a, b) => a - b)
  /** @type {number[]} */
  const kept = []
  for (const b of sortedBounds) {
    const prev = kept.length > 0 ? kept[kept.length - 1] : 0
    const gap = b - prev
    const bInfo = boundaries.get(b)
    const prevInfo = kept.length > 0 ? boundaries.get(prev) : null
    if (
      gap >= minLen
      || (gap >= shortLen && isCleanCut(bInfo) && (kept.length === 0 || isCleanCut(prevInfo)) && maxChangedInRange(changed, prev + 1, b) < 0.3)
    ) {
      kept.push(b)
    } else if (kept.length > 0 && bInfo.score > prevInfo.score) {
      const prevPrev = kept.length > 1 ? kept[kept.length - 2] : 0
      if (b - prevPrev >= shortLen) kept[kept.length - 1] = b
    }
  }
  if (kept.length > 0 && n - kept[kept.length - 1] < minLen) {
    const last = kept[kept.length - 1]
    const keepTail = n - last >= shortLen && isCleanCut(boundaries.get(last)) && maxChangedInRange(changed, last + 1, n) < 0.3
    if (!keepTail) kept.pop()
  }

  const round3 = (v) => Math.round(v * 1000) / 1000
  const cuts = kept.map((frame) => {
    const info = boundaries.get(frame)
    return {
      frame,
      time: round3(frame / safeFps),
      kind: info.kind,
      score: round3(info.score),
    }
  })

  const shots = []
  let startFrame = 0
  let transitionIn = 'start'
  let boundaryScore = 0
  for (const endFrame of [...kept, n]) {
    shots.push({
      index: shots.length + 1,
      startFrame,
      endFrame,
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3((endFrame - startFrame) / safeFps),
      transitionIn,
      score: round3(boundaryScore),
    })
    if (endFrame < n) {
      const info = boundaries.get(endFrame)
      transitionIn = info.kind
      boundaryScore = info.score
    }
    startFrame = endFrame
  }

  return { cuts, shots }
}

/**
 * Find pixel cut candidates inside a multi-shot generated unit clip.
 * Prioritizes real hard cuts above local neighborhood spikes, then fills strongest jumps up to `wantCuts`.
 * @param {Uint8Array[]} rgbFrames
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {number} wantCuts
 * @param {{ minCutGapSeconds?: number }} [opts]
 * @returns {Array<{ frame: number, score: number, hardCut: boolean }>}
 */
export function findUnitCuts(rgbFrames, width, height, fps, wantCuts, { minCutGapSeconds = 0.35 } = {}) {
  const n = rgbFrames.length
  if (n < 8 || wantCuts <= 0) return []
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 24
  const hists = rgbFrames.map((rgb) => hsvHistogram(rgb, width, height, 12, 4, 4))
  const mads = new Float32Array(n - 1)
  const bhat = new Float32Array(n - 1)
  for (let i = 1; i < n; i += 1) {
    const cur = rgbFrames[i]
    const prev = rgbFrames[i - 1]
    let sum = 0
    for (let p = 0; p < cur.length; p += 1) sum += Math.abs(cur[p] - prev[p])
    mads[i - 1] = cur.length > 0 ? sum / cur.length : 0
    bhat[i - 1] = bhattacharyyaDistance(hists[i - 1], hists[i])
  }
  const cands = []
  for (let i = 3; i < n - 3; i += 1) {
    const d = i - 1
    const win = []
    for (let j = Math.max(0, d - 5); j < Math.min(mads.length, d + 6); j += 1) win.push(mads[j])
    const med = medianOf(win)
    const spike = mads[d] / (med + 2.5)
    const score = 0.55 * bhat[d] + 0.45 * Math.min(1.0, mads[d] / 60.0)
    const hardCut = (mads[d] >= 28.0 && spike >= 2.6 && bhat[d] >= 0.16) || bhat[d] >= 0.36
    cands.push({ frame: i, score, hardCut })
  }
  cands.sort((a, b) => b.score - a.score)
  const minGap = Math.max(6, Math.round(minCutGapSeconds * safeFps))
  /** @type {Array<{ frame: number, score: number, hardCut: boolean }>} */
  const cuts = []
  for (const cand of cands) {
    if (cand.score < 0.22) break
    if (!cand.hardCut && cuts.length >= wantCuts) continue
    if (cuts.every((c) => Math.abs(cand.frame - c.frame) >= minGap)) {
      cuts.push({ frame: cand.frame, score: Math.round(cand.score * 1000) / 1000, hardCut: cand.hardCut })
      if (cuts.length >= wantCuts + 4) break
    }
  }
  return cuts.sort((a, b) => a.frame - b.frame)
}

/**
 * Group consecutive pixel-cut pieces into `shotCount` planned shots via dynamic programming.
 * Every piece is assigned to exactly one shot so no content is silently dropped.
 * @param {Array<[number, number]>} pieces
 * @param {number} shotCount
 * @param {number[]} refMid
 * @param {number[]} refDur
 * @param {Array<Float32Array | null>} refVecs
 * @param {Float32Array[]} pieceVecs
 * @returns {Array<Array<[number, number]>> | null}
 */
export function groupUnitPieces(pieces, shotCount, refMid, refDur, refVecs, pieceVecs) {
  const k = pieces.length
  if (shotCount <= 0 || k < shotCount) return null
  const t0 = pieces[0][0]
  const total = Math.max(1, pieces[k - 1][1] - t0)

  const scoreGroup = (shotIdx, s, e) => {
    const a = pieces[s][0]
    const z = pieces[e][1]
    const mid = (0.5 * (a + z) - t0) / total
    const dur = (z - a) / total
    let longest = s
    let longestLen = pieces[s][1] - pieces[s][0]
    for (let j = s + 1; j <= e; j += 1) {
      const len = pieces[j][1] - pieces[j][0]
      if (len > longestLen) { longestLen = len; longest = j }
    }
    const refVec = refVecs[shotIdx]
    const sim = refVec ? dotVec(refVec, pieceVecs[longest]) : 0.5
    const rDur = Math.max(1e-6, refDur[shotIdx])
    return sim - 0.65 * Math.abs(mid - refMid[shotIdx]) + 0.35 * (Math.min(dur, rDur) / Math.max(dur, rDur))
  }

  const NEG = -1e18
  const best = Array.from({ length: shotCount }, () => new Float64Array(k).fill(NEG))
  const back = Array.from({ length: shotCount }, () => new Int32Array(k).fill(-1))

  for (let e = 0; e <= k - shotCount; e += 1) {
    best[0][e] = scoreGroup(0, 0, e)
  }
  for (let i = 1; i < shotCount; i += 1) {
    for (let e = i; e <= k - (shotCount - i); e += 1) {
      for (let s = i; s <= e; s += 1) {
        const prev = best[i - 1][s - 1]
        if (prev <= NEG / 2) continue
        const val = prev + scoreGroup(i, s, e)
        if (val > best[i][e]) {
          best[i][e] = val
          back[i][e] = s
        }
      }
    }
  }
  if (best[shotCount - 1][k - 1] <= NEG / 2) return null

  const groups = new Array(shotCount)
  let e = k - 1
  for (let i = shotCount - 1; i >= 0; i -= 1) {
    const s = i > 0 ? back[i][e] : 0
    groups[i] = pieces.slice(s, e + 1)
    e = s - 1
  }
  return groups
}

/**
 * Drop very short flash/glitch pieces only at the edges of a grouped shot.
 * @param {Array<Array<[number, number]>>} groups
 * @param {number} glitchFrames
 * @returns {Array<{ startFrame: number, endFrame: number, trimmedEdgeGlitch: boolean, pieceCount: number }>}
 */
export function trimEdgeGlitches(groups, glitchFrames) {
  const limit = Math.max(0, glitchFrames)
  return groups.map((group) => {
    const g = group.slice()
    const origCount = g.length
    let trimmed = false
    while (g.length > 1) {
      const span = g[g.length - 1][1] - g[0][0]
      const headLen = g[0][1] - g[0][0]
      if (headLen < limit && headLen < 0.35 * span) {
        g.shift()
        trimmed = true
      } else {
        break
      }
    }
    while (g.length > 1) {
      const span = g[g.length - 1][1] - g[0][0]
      const tailLen = g[g.length - 1][1] - g[g.length - 1][0]
      if (tailLen < limit && tailLen < 0.35 * span) {
        g.pop()
        trimmed = true
      } else {
        break
      }
    }
    return {
      startFrame: g[0][0],
      endFrame: g[g.length - 1][1],
      trimmedEdgeGlitch: trimmed,
      pieceCount: origCount,
    }
  })
}
