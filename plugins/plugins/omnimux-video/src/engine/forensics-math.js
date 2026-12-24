import { bhattacharyyaDistance, computeStructVec, dotVec, hsvHistogram, rgbToGray } from './frame-analysis.js'

const round3 = (v) => {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 1000) / 1000
  return Object.is(r, -0) ? 0 : r
}

const round4 = (v) => {
  const r = Math.round((Number.isFinite(v) ? v : 0) * 10000) / 10000
  return Object.is(r, -0) ? 0 : r
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function percentile(values, p) {
  if (values.length === 0) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const idx = (sorted.length - 1) * clamp(p, 0, 1)
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo)
}

function median(values) {
  return percentile(values, 0.5)
}

function frameMad(a, b, box) {
  if (!box) {
    const n = a.length
    if (n === 0) return 0
    let sum = 0
    for (let i = 0; i < n; i += 1) sum += Math.abs(a[i] - b[i])
    return sum / n
  }
  const { x, y, width, height, fullWidth } = box
  let sum = 0
  let count = 0
  for (let row = y; row < y + height; row += 1) {
    const off = row * fullWidth
    for (let col = x; col < x + width; col += 1) {
      sum += Math.abs(a[off + col] - b[off + col])
      count += 1
    }
  }
  return count > 0 ? sum / count : 0
}

function resolveCrop(width, height, cropBox) {
  if (!cropBox || !Number.isFinite(cropBox.width) || !Number.isFinite(cropBox.height)) {
    return { x: 0, y: 0, width, height, fullWidth: width, fullHeight: height }
  }
  const x = clamp(Math.floor(cropBox.x || 0), 0, Math.max(0, width - 1))
  const y = clamp(Math.floor(cropBox.y || 0), 0, Math.max(0, height - 1))
  const w = clamp(Math.floor(cropBox.width), 1, width - x)
  const h = clamp(Math.floor(cropBox.height), 1, height - y)
  return { x, y, width: w, height: h, fullWidth: width, fullHeight: height }
}

/**
 * Detect static letterbox/pillarbox borders across grayscale frames so
 * transitions and spatial forensics measure the active picture area.
 *
 * @param {Uint8Array[]} grayFrames
 * @param {number} width
 * @param {number} height
 * @param {number} [cutCount]
 */
export function detectContentCropBox(grayFrames, width, height, cutCount = 0, rgbFrames = null) {
  const full = {
    x: 0,
    y: 0,
    width,
    height,
    normalized: [0, 0, 1, 1],
    hasBorders: false,
  }
  const n = grayFrames.length
  if (n < 8 || width < 24 || height < 24) return full

  const sampleCount = Math.min(48, n)
  const indices = new Array(sampleCount)
  for (let i = 0; i < sampleCount; i += 1) {
    indices[i] = Math.round((i * (n - 1)) / Math.max(1, sampleCount - 1))
  }

  const pxCount = width * height
  const useRgb = Array.isArray(rgbFrames) && rgbFrames.length >= n
  const minVals = new Uint8Array(useRgb ? pxCount * 3 : pxCount).fill(255)
  const maxVals = new Uint8Array(useRgb ? pxCount * 3 : pxCount)
  for (let s = 0; s < sampleCount; s += 1) {
    const f = useRgb ? rgbFrames[indices[s]] : grayFrames[indices[s]]
    for (let p = 0; p < minVals.length; p += 1) {
      const v = f[p]
      if (v < minVals[p]) minVals[p] = v
      if (v > maxVals[p]) maxVals[p] = v
    }
  }

  const isPixelMoving = (idx) => {
    if (!useRgb) return maxVals[idx] - minVals[idx] > 16
    const p = idx * 3
    return (maxVals[p] - minVals[p] > 16)
      || (maxVals[p + 1] - minVals[p + 1] > 16)
      || (maxVals[p + 2] - minVals[p + 2] > 16)
  }

  const rowActive = new Uint8Array(height)
  const colActive = new Uint8Array(width)
  const mid = grayFrames[n >> 1]

  for (let y = 0; y < height; y += 1) {
    let moving = 0
    let sum = 0
    const rowOff = y * width
    for (let x = 0; x < width; x += 1) {
      if (isPixelMoving(rowOff + x)) moving += 1
      sum += mid[rowOff + x]
    }
    if (moving / width > 0.08) {
      rowActive[y] = 1
    } else if (cutCount < 3) {
      const mean = sum / width
      let varSum = 0
      for (let x = 0; x < width; x += 1) {
        const d = mid[rowOff + x] - mean
        varSum += d * d
      }
      if (Math.sqrt(varSum / width) >= 8.0) rowActive[y] = 1
    }
  }

  for (let x = 0; x < width; x += 1) {
    let moving = 0
    let sum = 0
    for (let y = 0; y < height; y += 1) {
      const idx = y * width + x
      if (isPixelMoving(idx)) moving += 1
      sum += mid[idx]
    }
    if (moving / height > 0.08) {
      colActive[x] = 1
    } else if (cutCount < 3) {
      const mean = sum / height
      let varSum = 0
      for (let y = 0; y < height; y += 1) {
        const d = mid[y * width + x] - mean
        varSum += d * d
      }
      if (Math.sqrt(varSum / height) >= 8.0) colActive[x] = 1
    }
  }

  let y0 = 0
  while (y0 < height && !rowActive[y0]) y0 += 1
  let y1 = height
  while (y1 > y0 && !rowActive[y1 - 1]) y1 -= 1
  let x0 = 0
  while (x0 < width && !colActive[x0]) x0 += 1
  let x1 = width
  while (x1 > x0 && !colActive[x1 - 1]) x1 -= 1

  const cw = x1 - x0
  const ch = y1 - y0
  if (ch < 0.15 * height || cw < 0.3 * width || ch < 24 || cw < 24) return full

  const hasBorders = x0 > 1 || y0 > 1 || x1 < width - 1 || y1 < height - 1
  return {
    x: x0,
    y: y0,
    width: cw,
    height: ch,
    normalized: [
      round4(x0 / width),
      round4(y0 / height),
      round4(cw / width),
      round4(ch / height),
    ],
    hasBorders,
  }
}

/**
 * Measure duplicate-frame cadence (e.g. 24->30 pull-down periodicity common in AI outputs).
 *
 * @param {Uint8Array[]} grayFrames
 * @param {number} fps
 */
export function detectDuplicateCadence(grayFrames, fps) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 30
  const n = grayFrames.length
  if (n < 4) {
    return {
      fps: round3(safeFps),
      pairCount: Math.max(0, n - 1),
      duplicateRatio: 0,
      staticShot: false,
      period: null,
      regularity: 0,
      is24To30Cadence: false,
      meanPairMad: 0,
    }
  }

  const pairCount = n - 1
  const pxCount = grayFrames[0].length || 1
  /** @type {number[]} */
  const dupIndices = []
  let madSum = 0
  for (let i = 0; i < pairCount; i += 1) {
    const a = grayFrames[i]
    const b = grayFrames[i + 1]
    let diffSum = 0
    let zeroCnt = 0
    for (let p = 0; p < pxCount; p += 1) {
      const d = Math.abs(b[p] - a[p])
      diffSum += d
      if (d <= 1) zeroCnt += 1
    }
    const mad = diffSum / pxCount
    const zeroRatio = zeroCnt / pxCount
    madSum += mad
    if (mad < 0.8 && zeroRatio > 0.92) dupIndices.push(i)
  }

  const duplicateRatio = dupIndices.length / pairCount
  const staticShot = duplicateRatio > 0.65
  let period = null
  let regularity = 0
  if (!staticShot && dupIndices.length >= 3) {
    /** @type {Map<number, number>} */
    const counts = new Map()
    const gaps = dupIndices.length - 1
    for (let i = 0; i < gaps; i += 1) {
      const g = dupIndices[i + 1] - dupIndices[i]
      counts.set(g, (counts.get(g) || 0) + 1)
    }
    let bestGap = 0
    let bestCnt = 0
    for (const [g, c] of counts.entries()) {
      if (c > bestCnt) { bestGap = g; bestCnt = c }
    }
    period = bestGap
    regularity = bestCnt / gaps
  }

  const is24To30Cadence = !staticShot
    && safeFps >= 28 && safeFps <= 32
    && (period === 4 || period === 5)
    && regularity >= 0.55

  return {
    fps: round3(safeFps),
    pairCount,
    duplicateRatio: round3(duplicateRatio),
    staticShot,
    period,
    regularity: round3(regularity),
    is24To30Cadence,
    meanPairMad: round3(madSum / pairCount),
  }
}

/**
 * Compute per-frame spatial forensics, lighting geometry, and color grade descriptors.
 *
 * @param {Uint8Array} rgb
 * @param {Uint8Array} gray
 * @param {number} width
 * @param {number} height
 * @param {object} [cropBox]
 */
export function computeSpatialForensics(rgb, gray, width, height, cropBox) {
  const c = resolveCrop(width, height, cropBox)
  const cw = c.width
  const ch = c.height
  const area = cw * ch
  const atG = (x, y) => gray[(c.y + clamp(y, 0, ch - 1)) * width + (c.x + clamp(x, 0, cw - 1))]

  // 1. Immerkær fast noise estimate over smooth (bottom 60% gradient) pixels
  const grads = new Float32Array(area)
  const immerAbs = new Float32Array(area)
  let lapSum = 0
  let lapSqSum = 0
  let strongEdges = 0
  let axisEdges = 0
  const lumaSamples = []

  const hist4 = new Uint32Array(4096)
  let sumR = 0
  let sumB = 0
  let sumLuma = 0
  let satSum = 0
  const satSamples = []
  let vividCount = 0

  let leftLuma = 0; let leftCnt = 0
  let rightLuma = 0; let rightCnt = 0
  let topLuma = 0; let topCnt = 0
  let botLuma = 0; let botCnt = 0
  let highlightGradSum = 0; let highlightGradCnt = 0

  const halfW = cw / 2
  const halfH = ch / 2

  for (let y = 0; y < ch; y += 1) {
    const rowOff = (c.y + y) * width
    const isTop = y < halfH
    for (let x = 0; x < cw; x += 1) {
      const gxPix = c.x + x
      const pIdx = rowOff + gxPix
      const l = gray[pIdx]
      const rgbIdx = pIdx * 3
      const r = rgb[rgbIdx]
      const g = rgb[rgbIdx + 1]
      const b = rgb[rgbIdx + 2]
      sumR += r
      sumB += b
      sumLuma += l
      lumaSamples.push(l)

      if (x < halfW) { leftLuma += l; leftCnt += 1 } else { rightLuma += l; rightCnt += 1 }
      if (isTop) { topLuma += l; topCnt += 1 } else { botLuma += l; botCnt += 1 }

      hist4[((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)] += 1

      const mx = r >= g && r >= b ? r : g >= b ? g : b
      const mn = r <= g && r <= b ? r : g <= b ? g : b
      const sat = mx > 0 ? (mx - mn) / mx : 0
      satSum += sat
      satSamples.push(sat)
      if (sat > 0.35 && mx / 255 > 0.24) vividCount += 1

      const outIdx = y * cw + x
      if (x > 0 && x < cw - 1 && y > 0 && y < ch - 1) {
        const sx = -atG(x - 1, y - 1) + atG(x + 1, y - 1)
          - 2 * atG(x - 1, y) + 2 * atG(x + 1, y)
          - atG(x - 1, y + 1) + atG(x + 1, y + 1)
        const sy = -atG(x - 1, y - 1) - 2 * atG(x, y - 1) - atG(x + 1, y - 1)
          + atG(x - 1, y + 1) + 2 * atG(x, y + 1) + atG(x + 1, y + 1)
        const mag = Math.hypot(sx, sy)
        grads[outIdx] = mag
        if (mag > 80) {
          strongEdges += 1
          const ang = ((Math.atan2(sy, sx) * 180) / Math.PI + 360) % 90
          if (ang < 4 || ang > 86) axisEdges += 1
        }
        if (l > 165) {
          highlightGradSum += mag
          highlightGradCnt += 1
        }
        const im = atG(x - 1, y - 1) - 2 * atG(x, y - 1) + atG(x + 1, y - 1)
          - 2 * atG(x - 1, y) + 4 * l - 2 * atG(x + 1, y)
          + atG(x - 1, y + 1) - 2 * atG(x, y + 1) + atG(x + 1, y + 1)
        immerAbs[outIdx] = Math.abs(im)
        const lap = atG(x - 1, y) + atG(x + 1, y) + atG(x, y - 1) + atG(x, y + 1) - 4 * l
        lapSum += lap
        lapSqSum += lap * lap
      }
    }
  }

  const innerCount = Math.max(1, (cw - 2) * (ch - 2))
  const gradInterior = []
  for (let y = 1; y < ch - 1; y += 1) {
    for (let x = 1; x < cw - 1; x += 1) gradInterior.push(grads[y * cw + x])
  }
  const gradP60 = gradInterior.length > 0 ? percentile(gradInterior, 0.6) : 0
  let smoothSum = 0
  let smoothCnt = 0
  let allImmerSum = 0
  for (let y = 1; y < ch - 1; y += 1) {
    for (let x = 1; x < cw - 1; x += 1) {
      const idx = y * cw + x
      allImmerSum += immerAbs[idx]
      if (grads[idx] < gradP60) {
        smoothSum += immerAbs[idx]
        smoothCnt += 1
      }
    }
  }
  const meanImmer = smoothCnt >= 64 ? smoothSum / smoothCnt : allImmerSum / innerCount
  const noiseSigma = (Math.sqrt(Math.PI / 2) * meanImmer) / 6

  // 2. 8x8 flat blocks with dark/lit split
  const bw = Math.floor(cw / 8)
  const bh = Math.floor(ch / 8)
  let totalBlocks = 0
  let flatBlocks = 0
  let darkBlocks = 0
  let darkFlatBlocks = 0
  let litBlocks = 0
  let litFlatBlocks = 0
  const darkStds = []
  for (let by = 0; by < bh; by += 1) {
    for (let bx = 0; bx < bw; bx += 1) {
      let s = 0
      for (let dy = 0; dy < 8; dy += 1) {
        const off = (c.y + by * 8 + dy) * width + c.x + bx * 8
        for (let dx = 0; dx < 8; dx += 1) s += gray[off + dx]
      }
      const bmean = s / 64
      let v = 0
      for (let dy = 0; dy < 8; dy += 1) {
        const off = (c.y + by * 8 + dy) * width + c.x + bx * 8
        for (let dx = 0; dx < 8; dx += 1) {
          const d = gray[off + dx] - bmean
          v += d * d
        }
      }
      const bstd = Math.sqrt(v / 64)
      totalBlocks += 1
      const isFlat = bstd < 0.6
      if (isFlat) flatBlocks += 1
      if (bmean < 28) {
        darkBlocks += 1
        darkStds.push(bstd)
        if (isFlat) darkFlatBlocks += 1
      } else {
        litBlocks += 1
        if (isFlat) litFlatBlocks += 1
      }
    }
  }

  // 3. 4-bit palette size covering 95% of pixels
  const sortedCounts = Array.from(hist4).filter((v) => v > 0).sort((a, b) => b - a)
  const target95 = area * 0.95
  let cum = 0
  let palette95 = 0
  for (let i = 0; i < sortedCounts.length; i += 1) {
    cum += sortedCounts[i]
    palette95 += 1
    if (cum >= target95) break
  }

  const lapMean = lapSum / innerCount
  const sharpness = Math.max(0, lapSqSum / innerCount - lapMean * lapMean)
  const meanLuma = sumLuma / Math.max(1, area)
  const blackLevelP05 = percentile(lumaSamples, 0.05)
  const lumaP10 = percentile(lumaSamples, 0.10)
  const lumaP90 = percentile(lumaSamples, 0.90)
  const whiteLevelP95 = percentile(lumaSamples, 0.95)
  let varLuma = 0
  for (let i = 0; i < lumaSamples.length; i += 1) {
    const d = lumaSamples[i] - meanLuma
    varLuma += d * d
  }
  const contrastStd = Math.sqrt(varLuma / Math.max(1, area))
  const satMean = satSum / Math.max(1, area)
  const satP90 = percentile(satSamples, 0.90)
  const vividRatio = vividCount / Math.max(1, area)
  const warmthRB = (sumR - sumB) / (255 * Math.max(1, area))

  const leftM = leftLuma / Math.max(1, leftCnt)
  const rightM = rightLuma / Math.max(1, rightCnt)
  const topM = topLuma / Math.max(1, topCnt)
  const botM = botLuma / Math.max(1, botCnt)
  let keyLightSide = 'balanced'
  if (Math.abs(leftM - rightM) > 14) {
    keyLightSide = leftM > rightM ? 'left' : 'right'
  } else if (topM - botM > 18) {
    keyLightSide = 'top'
  }

  const lightRatio = lumaP90 / Math.max(10, lumaP10)
  const hiGradMean = highlightGradCnt > 20 ? highlightGradSum / highlightGradCnt : 0
  const lightHardness = hiGradMean > 55 ? 'hard' : hiGradMean > 28 ? 'medium' : 'soft'

  let colorGradeStyle = 'natural'
  if (satP90 < 0.10) colorGradeStyle = 'monochrome'
  else if (meanLuma < 72 && contrastStd > 38) colorGradeStyle = 'dark_moody'
  else if (vividRatio > 0.28 || satP90 > 0.78) colorGradeStyle = 'vivid_high_sat'
  else if (contrastStd > 62) colorGradeStyle = 'high_contrast'
  else if (warmthRB > 0.08) colorGradeStyle = 'warm'
  else if (warmthRB < -0.08) colorGradeStyle = 'cool'

  let lightingSetupHint = 'natural_balanced'
  if (vividRatio > 0.30 && meanLuma < 120) lightingSetupHint = 'vivid_rgb_neon'
  else if (meanLuma < 65) lightingSetupHint = lightRatio > 4 ? 'low_key' : 'night_ambient'
  else if (meanLuma > 185 && contrastStd < 42) lightingSetupHint = 'high_key'
  else if (keyLightSide !== 'balanced' && lightHardness === 'hard' && lightRatio > 3.0) lightingSetupHint = 'single_side_hard'
  else if (keyLightSide !== 'balanced' && lightRatio > 2.2) lightingSetupHint = 'key_fill'
  else if (lightHardness === 'soft' && meanLuma >= 100) lightingSetupHint = 'front_soft'

  return {
    noiseSigma: round3(noiseSigma),
    flatRatio: round3(totalBlocks > 0 ? flatBlocks / totalBlocks : 0),
    darkRatio: round3(totalBlocks > 0 ? darkBlocks / totalBlocks : 0),
    darkFlat: round3(darkBlocks > 0 ? darkFlatBlocks / darkBlocks : 0),
    litFlat: round3(litBlocks > 0 ? litFlatBlocks / litBlocks : 0),
    darkMedianStd: round3(darkStds.length > 0 ? median(darkStds) : 0),
    palette95,
    edgeDensity: round3(strongEdges / innerCount),
    axisEdgeRatio: round3(strongEdges > 20 ? axisEdges / strongEdges : 0),
    sharpness: round3(sharpness),
    meanLuma: round3(meanLuma),
    contrastStd: round3(contrastStd),
    blackLevelP05: round3(blackLevelP05),
    whiteLevelP95: round3(whiteLevelP95),
    satMean: round3(satMean),
    satP90: round3(satP90),
    vividRatio: round3(vividRatio),
    warmthRB: round3(warmthRB),
    keyLightSide,
    lightRatio: round3(lightRatio),
    lightHardness,
    colorGradeStyle,
    lightingSetupHint,
  }
}

function patchStd(gray, width, x0, y0, pw, ph) {
  let sum = 0
  const n = pw * ph
  for (let y = 0; y < ph; y += 1) {
    const off = (y0 + y) * width + x0
    for (let x = 0; x < pw; x += 1) sum += gray[off + x]
  }
  const mean = sum / Math.max(1, n)
  let varSum = 0
  for (let y = 0; y < ph; y += 1) {
    const off = (y0 + y) * width + x0
    for (let x = 0; x < pw; x += 1) {
      const d = gray[off + x] - mean
      varSum += d * d
    }
  }
  return Math.sqrt(varSum / Math.max(1, n))
}

function matchPatchShift(prev, cur, width, height, x0, y0, pw, ph, radius = 6) {
  const errAt = (dx, dy) => {
    let sum = 0
    for (let y = 0; y < ph; y += 1) {
      const offA = (y0 + y) * width + x0
      const offB = (y0 + y + dy) * width + x0 + dx
      for (let x = 0; x < pw; x += 1) sum += Math.abs(prev[offA + x] - cur[offB + x])
    }
    return sum
  }
  const xMin = Math.max(-radius, -x0)
  const xMax = Math.min(radius, width - x0 - pw)
  const yMin = Math.max(-radius, -y0)
  const yMax = Math.min(radius, height - y0 - ph)
  let bestDx = 0
  let bestDy = 0
  let bestErr = Number.POSITIVE_INFINITY
  for (let dy = yMin; dy <= yMax; dy += 1) {
    for (let dx = xMin; dx <= xMax; dx += 1) {
      const e = errAt(dx, dy)
      if (e < bestErr) { bestErr = e; bestDx = dx; bestDy = dy }
    }
  }
  // Sub-pixel parabolic refinement when inside the search box
  let subDx = bestDx
  let subDy = bestDy
  if (bestDx > xMin && bestDx < xMax) {
    const el = errAt(bestDx - 1, bestDy)
    const er = errAt(bestDx + 1, bestDy)
    const denom = 2 * (el - 2 * bestErr + er)
    if (Math.abs(denom) > 1e-6) subDx += clamp((el - er) / denom, -0.5, 0.5)
  }
  if (bestDy > yMin && bestDy < yMax) {
    const eu = errAt(bestDx, bestDy - 1)
    const ed = errAt(bestDx, bestDy + 1)
    const denom = 2 * (eu - 2 * bestErr + ed)
    if (Math.abs(denom) > 1e-6) subDy += clamp((eu - ed) / denom, -0.5, 0.5)
  }
  return { dx: subDx, dy: subDy, err: bestErr / Math.max(1, pw * ph) }
}

/**
 * Fit 3-parameter global similarity motion (tx, ty, zoom) over a 4x3 grid of patches
 * using trimmed least squares to reject foreground outliers.
 */
function fitPairSimilarity(prev, cur, width, height, cropBox, radius = 6) {
  const c = resolveCrop(width, height, cropBox)
  const cols = 4
  const rows = 3
  const pw = Math.max(6, Math.floor((c.width - 2 * radius) / cols))
  const ph = Math.max(6, Math.floor((c.height - 2 * radius) / rows))
  if (pw < 6 || ph < 6 || c.width < pw + 2 * radius || c.height < ph + 2 * radius) return null

  const cx0 = c.x + c.width / 2
  const cy0 = c.y + c.height / 2
  const samples = []
  for (let r = 0; r < rows; r += 1) {
    const y0 = c.y + radius + r * ph
    for (let col = 0; col < cols; col += 1) {
      const x0 = c.x + radius + col * pw
      if (patchStd(prev, width, x0, y0, pw, ph) < 6) continue
      const m = matchPatchShift(prev, cur, width, height, x0, y0, pw, ph, radius)
      samples.push({
        px: x0 + pw / 2 - cx0,
        py: y0 + ph / 2 - cy0,
        dx: m.dx,
        dy: m.dy,
        mag: Math.hypot(m.dx, m.dy),
      })
    }
  }
  if (samples.length < 4) return null

  // Linear fit: dx = tx + alpha * px - beta * py, dy = ty + beta * px + alpha * py (alpha = s*cos-1, beta = s*sin)
  const solve = (pts) => {
    let sxx = 0; let sx = 0; let sy = 0; let sdx = 0; let sdy = 0; let sDot = 0; let sCross = 0
    const n = pts.length
    for (const p of pts) {
      sxx += p.px * p.px + p.py * p.py
      sx += p.px; sy += p.py
      sdx += p.dx; sdy += p.dy
      sDot += p.px * p.dx + p.py * p.dy
      sCross += p.px * p.dy - p.py * p.dx
    }
    const meanPx = sx / n; const meanPy = sy / n
    const meanDx = sdx / n; const meanDy = sdy / n
    const centeredDen = sxx - n * (meanPx * meanPx + meanPy * meanPy)
    const centeredNum = sDot - n * (meanPx * meanDx + meanPy * meanDy)
    const centeredCross = sCross - n * (meanPx * meanDy - meanPy * meanDx)
    const alpha = centeredDen > 1e-3 ? centeredNum / centeredDen : 0
    const beta = centeredDen > 1e-3 ? centeredCross / centeredDen : 0
    return {
      tx: meanDx - alpha * meanPx + beta * meanPy,
      ty: meanDy - beta * meanPx - alpha * meanPy,
      alpha,
      beta,
    }
  }

  let fit = solve(samples)
  // Two passes of trimmed re-fit (drop top 25% outliers)
  for (let pass = 0; pass < 2; pass += 1) {
    const scored = samples.map((p) => ({
      p,
      err: Math.hypot(
        p.dx - (fit.tx + fit.alpha * p.px - fit.beta * p.py),
        p.dy - (fit.ty + fit.beta * p.px + fit.alpha * p.py),
      ),
    })).sort((a, b) => a.err - b.err)
    const keep = scored.slice(0, Math.max(4, Math.ceil(scored.length * 0.75))).map((s) => s.p)
    fit = solve(keep)
  }

  let inliers = 0
  let magSum = 0
  let errSum = 0
  for (const p of samples) {
    const err = Math.hypot(
      p.dx - (fit.tx + fit.alpha * p.px - fit.beta * p.py),
      p.dy - (fit.ty + fit.beta * p.px + fit.alpha * p.py),
    )
    if (err < 0.85) inliers += 1
    errSum += err
    magSum += p.mag
  }

  return {
    tx: fit.tx,
    ty: fit.ty,
    alpha: fit.alpha,
    beta: fit.beta,
    inlierRatio: inliers / samples.length,
    meanFlowPx: magSum / samples.length,
    meanResidPx: errSum / samples.length,
  }
}

/**
 * Estimate Ken Burns zoom/pan parameters and camera stability class for a shot.
 * Clamps output rates into `video_retime(still_motion)` accepted bounds `[-0.5, 0.5]`.
 *
 * @param {Uint8Array[]} grayFrames
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {object} [cropBox]
 */
export function estimateStillMotionParams(grayFrames, width, height, fps, cropBox) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 15
  const n = grayFrames.length
  if (n < 3) {
    return {
      cameraMode: 'static',
      isStillMotion: false,
      zoomPerSecond: 0,
      panXPerSecond: 0,
      panYPerSecond: 0,
      inlierRatio: 1,
      meanFlowPx: 0,
      residualRatio: 0,
    }
  }

  const c = resolveCrop(width, height, cropBox)
  // Keep stride short (<= ~0.25s) so pan motion stays inside the +-6px patch search radius.
  const stride = Math.max(1, Math.min(Math.floor((n - 1) / 16) || 1, Math.max(1, Math.round(safeFps * 0.25))))
  const fits = []
  for (let i = 0; i + stride < n && fits.length < 24; i += stride) {
    const fit = fitPairSimilarity(grayFrames[i], grayFrames[i + stride], width, height, cropBox, 6)
    if (!fit) continue
    const dt = stride / safeFps
    fits.push({
      zoomRate: fit.alpha / dt,
      panXRate: -fit.tx / (c.width * dt),
      panYRate: -fit.ty / (c.height * dt),
      inlierRatio: fit.inlierRatio,
      meanFlowPx: fit.meanFlowPx,
      meanResidPx: fit.meanResidPx,
    })
  }

  if (fits.length === 0) {
    return {
      cameraMode: 'static',
      isStillMotion: false,
      zoomPerSecond: 0,
      panXPerSecond: 0,
      panYPerSecond: 0,
      inlierRatio: 0,
      meanFlowPx: 0,
      residualRatio: 0,
    }
  }

  const medFlow = median(fits.map((f) => f.meanFlowPx))
  const medInlier = median(fits.map((f) => f.inlierRatio))
  const medResid = median(fits.map((f) => f.meanResidPx))
  const residualRatio = medFlow > 1e-3 ? medResid / medFlow : 0
  const zoomPerSecond = clamp(median(fits.map((f) => f.zoomRate)), -0.5, 0.5)
  const panXPerSecond = clamp(median(fits.map((f) => f.panXRate)), -0.5, 0.5)
  const panYPerSecond = clamp(median(fits.map((f) => f.panYRate)), -0.5, 0.5)

  let cameraMode = 'handheld_or_moving'
  let isStillMotion = false
  if (medFlow < 0.08 && medResid < 0.15) {
    cameraMode = 'static'
  } else if (medInlier >= 0.78 && residualRatio < 0.45 && (Math.abs(zoomPerSecond) > 0.008 || Math.abs(panXPerSecond) > 0.008 || Math.abs(panYPerSecond) > 0.008)) {
    cameraMode = 'still_motion'
    isStillMotion = true
  } else if (medFlow < 0.35 && medInlier >= 0.65) {
    cameraMode = 'tripod'
  }

  return {
    cameraMode,
    isStillMotion,
    zoomPerSecond: round4(zoomPerSecond),
    panXPerSecond: round4(panXPerSecond),
    panYPerSecond: round4(panYPerSecond),
    inlierRatio: round3(medInlier),
    meanFlowPx: round3(medFlow),
    residualRatio: round3(residualRatio),
  }
}

function rgbToHex(r, g, b) {
  const h = (v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

/**
 * Sample dominant background and contrasting foreground color inside a normalized overlay box.
 * @param {Uint8Array} rgb
 * @param {number} width
 * @param {number} height
 * @param {[number, number, number, number]} normBox
 */
export function sampleOverlayStyle(rgb, width, height, normBox) {
  const [nx, ny, nw, nh] = normBox
  const x0 = clamp(Math.floor(nx * width), 0, width - 1)
  const y0 = clamp(Math.floor(ny * height), 0, height - 1)
  const x1 = clamp(Math.ceil((nx + nw) * width), x0 + 1, width)
  const y1 = clamp(Math.ceil((ny + nh) * height), y0 + 1, height)

  /** @type {Map<number, { count: number, r: number, g: number, b: number }>} */
  const bins = new Map()
  let total = 0
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const p = (y * width + x) * 3
      const r = rgb[p]; const g = rgb[p + 1]; const b = rgb[p + 2]
      const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
      const entry = bins.get(key)
      if (entry) {
        entry.count += 1; entry.r += r; entry.g += g; entry.b += b
      } else {
        bins.set(key, { count: 1, r, g, b })
      }
      total += 1
    }
  }
  const ranked = [...bins.values()].sort((a, b) => b.count - a.count)
  if (ranked.length === 0) {
    return { bgHex: '#000000', fgHex: '#ffffff', contrastRatio: 1, hasSolidBox: false }
  }
  const bg = ranked[0]
  const bgR = bg.r / bg.count; const bgG = bg.g / bg.count; const bgB = bg.b / bg.count
  const bgLuma = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB
  let bestFg = bg
  let bestDist = 0
  for (let i = 1; i < Math.min(ranked.length, 16); i += 1) {
    const c = ranked[i]
    if (c.count < total * 0.02) continue
    const fr = c.r / c.count; const fg = c.g / c.count; const fb = c.b / c.count
    const dist = Math.hypot(fr - bgR, fg - bgG, fb - bgB)
    if (dist > bestDist) { bestDist = dist; bestFg = c }
  }
  const fgR = bestFg.r / bestFg.count; const fgG = bestFg.g / bestFg.count; const fgB = bestFg.b / bestFg.count
  const fgLuma = 0.299 * fgR + 0.587 * fgG + 0.114 * fgB
  const hi = Math.max(bgLuma, fgLuma) / 255 + 0.05
  const lo = Math.min(bgLuma, fgLuma) / 255 + 0.05
  return {
    bgHex: rgbToHex(bgR, bgG, bgB),
    fgHex: rgbToHex(fgR, fgG, fgB),
    contrastRatio: round3(hi / lo),
    hasSolidBox: bg.count / Math.max(1, total) >= 0.45,
  }
}

/**
 * Detect static overlay bands, corner badges, PiP regions, and looping sticker candidates
 * that stay stable across hard cuts (or across temporal windows when few cuts exist).
 *
 * @param {Uint8Array[]} rgbFrames
 * @param {Uint8Array[]} grayFrames
 * @param {number} width
 * @param {number} height
 * @param {number[]} cutFrames
 */
export function detectPersistentOverlays(rgbFrames, grayFrames, width, height, cutFrames = []) {
  const n = grayFrames.length
  if (n < 6 || width < 16 || height < 16) return []
  const gridCols = 16
  const gridRows = 24
  const cellCount = gridCols * gridRows

  const cellMean = (frame, col, row) => {
    const x0 = Math.floor((col * width) / gridCols)
    const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / gridCols))
    const y0 = Math.floor((row * height) / gridRows)
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / gridRows))
    let sum = 0
    let cnt = 0
    for (let y = y0; y < y1; y += 1) {
      const off = y * width
      for (let x = x0; x < x1; x += 1) { sum += frame[off + x]; cnt += 1 }
    }
    return sum / Math.max(1, cnt)
  }

  const cellRgbDiff = (a, b, col, row) => {
    const x0 = Math.floor((col * width) / gridCols)
    const x1 = Math.max(x0 + 1, Math.floor(((col + 1) * width) / gridCols))
    const y0 = Math.floor((row * height) / gridRows)
    const y1 = Math.max(y0 + 1, Math.floor(((row + 1) * height) / gridRows))
    let sum = 0
    let cnt = 0
    for (let y = y0; y < y1; y += 1) {
      const off = y * width
      for (let x = x0; x < x1; x += 1) {
        const p = (off + x) * 3
        const dr = Math.abs(a[p] - b[p])
        const dg = Math.abs(a[p + 1] - b[p + 1])
        const db = Math.abs(a[p + 2] - b[p + 2])
        sum += dr >= dg && dr >= db ? dr : dg >= db ? dg : db
        cnt += 1
      }
    }
    return sum / Math.max(1, cnt)
  }

  const validCuts = cutFrames.filter((f) => f >= 2 && f + 2 < n)
  const stableMask = new Uint8Array(cellCount)

  if (validCuts.length >= 2 && rgbFrames.length >= n) {
    // Compare RGB frames across each cut so hue-flip cuts (same luma) still register as scene changes.
    const stableVotes = new Uint16Array(cellCount)
    let pairsChecked = 0
    for (const cFrame of validCuts) {
      const a = rgbFrames[Math.max(0, cFrame - 2)]
      const b = rgbFrames[Math.min(n - 1, cFrame + 2)]
      let sceneChanged = 0
      const diffs = new Float32Array(cellCount)
      for (let r = 0; r < gridRows; r += 1) {
        for (let col = 0; col < gridCols; col += 1) {
          const d = cellRgbDiff(a, b, col, r)
          diffs[r * gridCols + col] = d
          if (d > 14) sceneChanged += 1
        }
      }
      if (sceneChanged / cellCount < 0.25) continue
      pairsChecked += 1
      for (let i = 0; i < cellCount; i += 1) {
        if (diffs[i] <= 4.0) stableVotes[i] += 1
      }
    }
    if (pairsChecked >= 2) {
      const minVotes = Math.ceil(pairsChecked * 0.75)
      for (let i = 0; i < cellCount; i += 1) {
        if (stableVotes[i] >= minVotes) stableMask[i] = 1
      }
    }
  } else {
    // Few cuts: look for textured cells that remain near-identical while >=35% of frame changes.
    const sampleStep = Math.max(1, Math.floor(n / 12))
    const idxs = []
    for (let i = 0; i < n; i += sampleStep) idxs.push(i)
    if (idxs.length >= 4 && rgbFrames.length >= n) {
      const stableVotes = new Uint16Array(cellCount)
      let pairs = 0
      for (let k = 1; k < idxs.length; k += 1) {
        const a = rgbFrames[idxs[k - 1]]
        const b = rgbFrames[idxs[k]]
        let moved = 0
        const diffs = new Float32Array(cellCount)
        for (let r = 0; r < gridRows; r += 1) {
          for (let col = 0; col < gridCols; col += 1) {
            const d = cellRgbDiff(a, b, col, r)
            diffs[r * gridCols + col] = d
            if (d > 12) moved += 1
          }
        }
        if (moved / cellCount < 0.35) continue
        pairs += 1
        for (let i = 0; i < cellCount; i += 1) {
          if (diffs[i] <= 3.0) stableVotes[i] += 1
        }
      }
      if (pairs >= 2) {
        const minVotes = Math.ceil(pairs * 0.8)
        for (let i = 0; i < cellCount; i += 1) {
          if (stableVotes[i] >= minVotes) stableMask[i] = 1
        }
      }
    }
  }

  // Filter out completely flat black letterbox rows and pillarbox columns so bars don't show up as overlays.
  const midGray = grayFrames[n >> 1]
  for (let r = 0; r < gridRows; r += 1) {
    let rowSum = 0
    for (let col = 0; col < gridCols; col += 1) rowSum += cellMean(midGray, col, r)
    if (rowSum / gridCols < 10) {
      for (let col = 0; col < gridCols; col += 1) stableMask[r * gridCols + col] = 0
    }
  }
  for (let col = 0; col < gridCols; col += 1) {
    let colSum = 0
    for (let r = 0; r < gridRows; r += 1) colSum += cellMean(midGray, col, r)
    if (colSum / gridRows < 10) {
      for (let r = 0; r < gridRows; r += 1) stableMask[r * gridCols + col] = 0
    }
  }

  // Connected components
  const visited = new Uint8Array(cellCount)
  const overlays = []
  const midRgb = rgbFrames[Math.min(rgbFrames.length - 1, n >> 1)]
  for (let i = 0; i < cellCount; i += 1) {
    if (!stableMask[i] || visited[i]) continue
    const queue = [i]
    visited[i] = 1
    let minC = gridCols; let maxC = 0; let minR = gridRows; let maxR = 0
    let cells = 0
    while (queue.length > 0) {
      const cur = queue.pop()
      const r = Math.floor(cur / gridCols)
      const col = cur % gridCols
      cells += 1
      if (col < minC) minC = col
      if (col > maxC) maxC = col
      if (r < minR) minR = r
      if (r > maxR) maxR = r
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nc = col + dc
        const nr = r + dr
        if (nc < 0 || nc >= gridCols || nr < 0 || nr >= gridRows) continue
        const ni = nr * gridCols + nc
        if (stableMask[ni] && !visited[ni]) {
          visited[ni] = 1
          queue.push(ni)
        }
      }
    }
    const nx = minC / gridCols
    const ny = minR / gridRows
    const nw = (maxC - minC + 1) / gridCols
    const nh = (maxR - minR + 1) / gridRows
    const areaFrac = (cells / cellCount)
    if (areaFrac < 0.004 || areaFrac > 0.55) continue

    let kindHint = 'static_overlay'
    const isCorner = (nx < 0.08 || nx + nw > 0.92) && (ny < 0.08 || ny + nh > 0.92)
    if (ny >= 0.72 && nw > 0.25 && nh <= 0.22) kindHint = 'subtitle_band'
    else if (ny <= 0.05 && ny + nh <= 0.28 && nw > 0.25) kindHint = 'top_title_band'
    else if (isCorner && nw <= 0.30 && nh <= 0.18) kindHint = 'corner_badge'
    else if (nw <= 0.45 && nh <= 0.45 && areaFrac >= 0.04) kindHint = 'pip_region'

    const bbox = [round4(nx), round4(ny), round4(nw), round4(nh)]
    overlays.push({
      kindHint,
      bbox,
      areaRatio: round3(areaFrac),
      persistent: validCuts.length >= 2,
      confidence: validCuts.length >= 2 ? 0.85 : 0.55,
      style: midRgb ? sampleOverlayStyle(midRgb, width, height, bbox) : null,
    })
  }

  return overlays
}

/**
 * Identify repeated/reused shots (e.g. a hook preview reusing a later shot) so
 * replication plans generate each unique clip once.
 *
 * @param {Uint8Array[]} rgbFrames
 * @param {number} width
 * @param {number} height
 * @param {Array<{ index: number, startFrame: number, endFrame: number }>} shots
 */
export function detectSameClipDuplicates(rgbFrames, width, height, shots) {
  /** @type {Record<number, { sameClipAs: number, similarity: number }>} */
  const shotLinks = {}
  /** @type {Array<{ canonicalShot: number, duplicateShots: number[], similarity: number }>} */
  const duplicateGroups = []
  if (!Array.isArray(shots) || shots.length < 2 || rgbFrames.length === 0) {
    return { shotLinks, duplicateGroups }
  }

  const sigs = shots.map((shot) => {
    const mid = clamp(Math.floor((shot.startFrame + shot.endFrame) / 2), 0, rgbFrames.length - 1)
    const rgb = rgbFrames[mid]
    const gray = rgbToGray(rgb, width, height)
    return {
      index: shot.index,
      struct: computeStructVec(gray, width, height, 24),
      hist: hsvHistogram(rgb, width, height, 16, 4, 4),
    }
  })

  /** @type {Map<number, number[]>} */
  const groups = new Map()
  /** @type {Map<number, number>} */
  const minSim = new Map()
  const isFlatVec = (vec) => {
    let s = 0
    for (let k = 0; k < vec.length; k += 1) s += vec[k] * vec[k]
    return s < 1e-6
  }
  for (let j = 1; j < sigs.length; j += 1) {
    for (let i = 0; i < j; i += 1) {
      const bothFlat = isFlatVec(sigs[i].struct) && isFlatVec(sigs[j].struct)
      const hDist = bhattacharyyaDistance(sigs[i].hist, sigs[j].hist)
      const sim = bothFlat ? (1 - hDist) : dotVec(sigs[i].struct, sigs[j].struct)
      const matched = bothFlat ? hDist <= 0.08 : (sim >= 0.90 && hDist <= 0.18)
      if (matched) {
        const canonical = shotLinks[sigs[i].index]?.sameClipAs ?? sigs[i].index
        const rounded = round3(sim)
        shotLinks[sigs[j].index] = { sameClipAs: canonical, similarity: rounded }
        const list = groups.get(canonical) || []
        list.push(sigs[j].index)
        groups.set(canonical, list)
        const prevMin = minSim.get(canonical)
        minSim.set(canonical, prevMin === undefined ? rounded : Math.min(prevMin, rounded))
        break
      }
    }
  }

  for (const [canonicalShot, duplicateShots] of groups.entries()) {
    duplicateGroups.push({
      canonicalShot,
      duplicateShots,
      similarity: minSim.get(canonicalShot) ?? 0.9,
    })
  }
  return { shotLinks, duplicateGroups }
}

/**
 * Bin consecutive frame change energy into fixed time buckets (default 0.25s).
 *
 * @param {Uint8Array[]} grayFrames
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {number} [stepSeconds]
 */
export function computeRhythmCurve(grayFrames, width, height, fps, stepSeconds = 0.25) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 15
  const step = clamp(Number(stepSeconds) || 0.25, 0.1, 2.0)
  const n = grayFrames.length
  if (n < 2) return { stepSeconds: round3(step), values: [], peakTimes: [] }

  const totalSec = n / safeFps
  const bucketCount = Math.max(1, Math.ceil(totalSec / step))
  const sums = new Float64Array(bucketCount)
  const counts = new Uint32Array(bucketCount)
  const pxCount = Math.max(1, width * height)

  for (let i = 1; i < n; i += 1) {
    const a = grayFrames[i - 1]
    const b = grayFrames[i]
    let dSum = 0
    for (let p = 0; p < pxCount; p += 1) dSum += Math.abs(b[p] - a[p])
    const idx = Math.min(bucketCount - 1, Math.floor((i / safeFps) / step))
    sums[idx] += dSum / (pxCount * 255)
    counts[idx] += 1
  }

  const raw = new Array(bucketCount)
  let peak = 0
  for (let i = 0; i < bucketCount; i += 1) {
    raw[i] = counts[i] > 0 ? sums[i] / counts[i] : 0
    if (raw[i] > peak) peak = raw[i]
  }
  const values = raw.map((v) => (peak > 1e-6 ? round3(v / peak) : 0))
  const peakTimes = []
  for (let i = 1; i < values.length - 1; i += 1) {
    if (values[i] >= 0.65 && values[i] >= values[i - 1] && values[i] > values[i + 1]) {
      peakTimes.push(round3((i + 0.5) * step))
    }
  }
  return { stepSeconds: round3(step), values, peakTimes }
}

function laplacianVar(gray, width, height, box) {
  let sum = 0; let sq = 0; let cnt = 0
  const x0 = Math.max(1, box.x); const x1 = Math.min(width - 1, box.x + box.width)
  const y0 = Math.max(1, box.y); const y1 = Math.min(height - 1, box.y + box.height)
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = y * width + x
      const v = gray[idx - 1] + gray[idx + 1] + gray[idx - width] + gray[idx + width] - 4 * gray[idx]
      sum += v; sq += v * v; cnt += 1
    }
  }
  if (cnt <= 0) return 0
  const m = sum / cnt
  return Math.max(0, sq / cnt - m * m)
}

function linearAxisCorr(vals) {
  const n = vals.length
  if (n < 3) return 0
  let sx = 0; let sy = 0; let sxx = 0; let syy = 0; let sxy = 0
  for (let i = 0; i < n; i += 1) {
    const x = i
    const y = vals[i]
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y
  }
  const mx = sx / n; const my = sy / n
  const vx = sxx - n * mx * mx; const vy = syy - n * my * my
  if (vx < 1e-6 || vy < 1e-6) return 0
  return (sxy - n * mx * my) / Math.sqrt(vx * vy)
}

/**
 * Expand a cut boundary into its full transition span and classify across 11 types:
 * cut, jump, fade, flash, dissolve, wipe, slide, whip, zoom, spin, blur, glitch, shake.
 *
 * @param {Uint8Array[]} grayFrames
 * @param {Float32Array | number[]} luma
 * @param {number} width
 * @param {number} height
 * @param {number} boundaryFrame
 * @param {string} rawKind
 * @param {number} fps
 * @param {object} [cropBox]
 */
export function classifyTransitionSpan(grayFrames, luma, width, height, boundaryFrame, rawKind, fps, cropBox) {
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 15
  const n = grayFrames.length
  const c = resolveCrop(width, height, cropBox)
  const b = clamp(boundaryFrame, 1, Math.max(1, n - 2))
  const halfCap = Math.max(3, Math.min(Math.round(safeFps * 1.5), b, n - 1 - b))

  // Expand span outward where frame transitions monotonically between endpoints A and B.
  const lo = Math.max(0, b - halfCap)
  const hi = Math.min(n - 1, b + halfCap)
  const A = grayFrames[lo]
  const B = grayFrames[hi]
  const u = new Array(hi - lo + 1)
  for (let f = lo; f <= hi; f += 1) {
    const M = grayFrames[f]
    const da = frameMad(M, A, c)
    const db = frameMad(M, B, c)
    u[f - lo] = da / (da + db + 1e-6)
  }
  const midIdx = b - lo
  let startIdx = midIdx
  while (startIdx > 0 && u[startIdx - 1] > 0.12) startIdx -= 1
  let endIdx = midIdx
  while (endIdx < u.length - 1 && u[endIdx] < 0.88) endIdx += 1
  const startFrame = lo + startIdx
  const endFrame = lo + endIdx
  const duration = (endFrame - startFrame) / safeFps

  // Check brief flash burn even on short spans.
  let maxLuma = luma[b]
  let minLuma = luma[b]
  for (let f = startFrame; f <= endFrame; f += 1) {
    if (luma[f] > maxLuma) maxLuma = luma[f]
    if (luma[f] < minLuma) minLuma = luma[f]
  }
  const endLuma = 0.5 * (luma[Math.max(0, startFrame - 1)] + luma[Math.min(n - 1, endFrame + 1)])

  // Check alternating frame-to-frame glitch spikes around boundary before short-span exit,
  // because monotonic u-curve expansion stops at the first snap-back frame.
  const gLo = Math.max(1, b - 3)
  const gHi = Math.min(n - 2, b + 3)
  let glitchFirst = -1
  let glitchLast = -1
  let glitchSpikes = 0
  for (let f = gLo; f <= gHi; f += 1) {
    const d1 = frameMad(grayFrames[f], grayFrames[f - 1], c)
    const d2 = frameMad(grayFrames[f + 1], grayFrames[f - 1], c)
    if (d1 > 20 && d2 < d1 * 0.55) {
      if (glitchFirst === -1) glitchFirst = f - 1
      glitchLast = f + 1
      glitchSpikes += 1
    }
  }
  if (glitchSpikes >= 2) {
    // Distinguish rigid camera-shake reversal (high global-translation inlier fit) from non-rigid glitch swaps.
    const shakeFits = []
    for (let f = gLo; f < gHi; f += 1) {
      const fit = fitPairSimilarity(grayFrames[f], grayFrames[f + 1], width, height, c, 6)
      if (fit) shakeFits.push(fit)
    }
    let signFlips = 0
    for (let i = 1; i < shakeFits.length; i += 1) {
      if (shakeFits[i].tx * shakeFits[i - 1].tx < -0.5 || shakeFits[i].ty * shakeFits[i - 1].ty < -0.5) signFlips += 1
    }
    const meanInlier = shakeFits.length > 0 ? shakeFits.reduce((s, f) => s + f.inlierRatio, 0) / shakeFits.length : 0
    const isShake = shakeFits.length >= 2 && meanInlier >= 0.65 && signFlips >= Math.max(2, Math.floor(shakeFits.length * 0.5)) && shakeFits.some((f) => f.meanFlowPx > 2.0)
    return {
      type: isShake ? 'shake' : 'glitch',
      start: round3(glitchFirst / safeFps),
      end: round3(glitchLast / safeFps),
      duration: round3((glitchLast - glitchFirst) / safeFps),
      startFrame: glitchFirst,
      endFrame: glitchLast,
    }
  }

  if (duration < 0.20) {
    if (maxLuma > 238 && maxLuma - endLuma > 55) {
      return {
        type: 'flash',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
        via: 'white',
      }
    }
    return {
      type: rawKind === 'jump' ? 'jump' : rawKind === 'fade' ? 'fade' : 'cut',
      start: round3(b / safeFps),
      end: round3(b / safeFps),
      duration: 0,
      startFrame: b,
      endFrame: b,
    }
  }

  // 1. Fade through dark/white plateau
  if (rawKind === 'fade' || (minLuma < 14 && endLuma - minLuma > 35)) {
    const viaWhite = maxLuma > 235 && maxLuma - endLuma > 35 && !(minLuma < 14 && endLuma - minLuma > 35)
    return {
      type: 'fade',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
      via: viaWhite ? 'white' : 'black',
    }
  }
  if (maxLuma > 238 && maxLuma - endLuma > 55) {
    return {
      type: 'flash',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
      via: 'white',
    }
  }

  // 2. Wipe (6x8 block takeover time monotonic along X or Y)
  const gx = 6; const gy = 8
  const colTakeover = new Float64Array(gx)
  const rowTakeover = new Float64Array(gy)
  const startF = grayFrames[startFrame]
  const endF = grayFrames[endFrame]
  for (let r = 0; r < gy; r += 1) {
    const y0 = c.y + Math.floor((r * c.height) / gy)
    const y1 = c.y + Math.max(Math.floor((r * c.height) / gy) + 1, Math.floor(((r + 1) * c.height) / gy))
    for (let col = 0; col < gx; col += 1) {
      const x0 = c.x + Math.floor((col * c.width) / gx)
      const x1 = c.x + Math.max(Math.floor((col * c.width) / gx) + 1, Math.floor(((col + 1) * c.width) / gx))
      const blockBox = { x: x0, y: y0, width: x1 - x0, height: y1 - y0, fullWidth: width }
      let tFrame = endFrame
      for (let f = startFrame; f <= endFrame; f += 1) {
        const da = frameMad(grayFrames[f], startF, blockBox)
        const db = frameMad(grayFrames[f], endF, blockBox)
        if (db < da) { tFrame = f; break }
      }
      colTakeover[col] += tFrame / gy
      rowTakeover[r] += tFrame / gx
    }
  }
  const rx = linearAxisCorr(Array.from(colTakeover))
  const ry = linearAxisCorr(Array.from(rowTakeover))
  const colSpan = Math.max(...colTakeover) - Math.min(...colTakeover)
  const rowSpan = Math.max(...rowTakeover) - Math.min(...rowTakeover)
  const spanLen = Math.max(1, endFrame - startFrame)
  if (Math.abs(rx) > 0.85 && colSpan > spanLen * 0.35 && Math.abs(rx) >= Math.abs(ry)) {
    return {
      type: 'wipe',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
      direction: rx > 0 ? 'right' : 'left',
    }
  }
  if (Math.abs(ry) > 0.85 && rowSpan > spanLen * 0.35) {
    return {
      type: 'wipe',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
      direction: ry > 0 ? 'down' : 'up',
    }
  }

  // 3. Sharpness dip -> blur (or whip when directional pan is also strong)
  const sEnd = 0.5 * (laplacianVar(startF, width, height, c) + laplacianVar(endF, width, height, c))
  let minSharp = sEnd
  for (let f = startFrame + 1; f < endFrame; f += 1) {
    const sv = laplacianVar(grayFrames[f], width, height, c)
    if (sv < minSharp) minSharp = sv
  }
  const sharpnessDip = sEnd > 40 && minSharp < sEnd * 0.38

  // 4. Global motion inside transition span -> shake, spin, zoom, whip, slide
  // Evaluated before dissolve residual so smooth zoom/pan/spin aren't swallowed as dissolves.
  const fits = []
  for (let f = startFrame; f < endFrame; f += 1) {
    const fit = fitPairSimilarity(grayFrames[f], grayFrames[f + 1], width, height, c, 6)
    if (fit) fits.push(fit)
  }
  if (fits.length >= 2) {
    const meanTx = fits.reduce((s, f) => s + f.tx, 0) / fits.length
    const meanTy = fits.reduce((s, f) => s + f.ty, 0) / fits.length
    const meanAlpha = fits.reduce((s, f) => s + f.alpha, 0) / fits.length
    const meanBeta = fits.reduce((s, f) => s + (f.beta || 0), 0) / fits.length
    const meanInlier = fits.reduce((s, f) => s + f.inlierRatio, 0) / fits.length
    let signFlips = 0
    for (let i = 1; i < fits.length; i += 1) {
      if (fits[i].tx * fits[i - 1].tx < -0.5 || fits[i].ty * fits[i - 1].ty < -0.5) signFlips += 1
    }
    if (signFlips >= Math.max(2, Math.floor(fits.length * 0.5)) && fits.some((f) => f.meanFlowPx > 2.0)) {
      return {
        type: 'shake',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
      }
    }
    if (meanInlier >= 0.65 && Math.abs(meanBeta) > 0.045 && Math.abs(meanBeta) >= Math.abs(meanAlpha) * 1.2) {
      return {
        type: 'spin',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
      }
    }
    if (meanInlier >= 0.65 && Math.abs(meanAlpha) > 0.035 && Math.abs(meanAlpha) * Math.max(c.width, c.height) * 0.4 > Math.hypot(meanTx, meanTy)) {
      return {
        type: 'zoom',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
      }
    }
    if (meanInlier >= 0.65 && Math.hypot(meanTx, meanTy) > 1.8) {
      const horiz = Math.abs(meanTx) >= Math.abs(meanTy)
      const direction = horiz ? (meanTx < 0 ? 'left' : 'right') : (meanTy < 0 ? 'up' : 'down')
      return {
        type: sharpnessDip ? 'whip' : 'slide',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
        direction,
      }
    }
  }

  // 5. Linear dissolve residual check
  const midF = grayFrames[Math.floor((startFrame + endFrame) / 2)]
  let dSum = 0; let nSum = 0; let absSum = 0
  for (let y = c.y; y < c.y + c.height; y += 1) {
    const off = y * width
    for (let x = c.x; x < c.x + c.width; x += 1) {
      const idx = off + x
      const d = endF[idx] - startF[idx]
      dSum += d * d
      nSum += (midF[idx] - startF[idx]) * d
      absSum += Math.abs(d)
    }
  }
  const alpha = dSum > 0 ? nSum / dSum : 0
  let dissolveResid = 1
  if (alpha >= 0.18 && alpha <= 0.82 && absSum > 0) {
    let rSum = 0
    for (let y = c.y; y < c.y + c.height; y += 1) {
      const off = y * width
      for (let x = c.x; x < c.x + c.width; x += 1) {
        const idx = off + x
        rSum += Math.abs(midF[idx] - (startF[idx] + alpha * (endF[idx] - startF[idx])))
      }
    }
    dissolveResid = rSum / absSum
  }
  if (dissolveResid < 0.28 && !sharpnessDip) {
    return {
      type: 'dissolve',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
    }
  }

  // 6. Blur dip without strong shift
  if (sharpnessDip) {
    return {
      type: 'blur',
      start: round3(startFrame / safeFps),
      end: round3(endFrame / safeFps),
      duration: round3(duration),
      startFrame,
      endFrame,
    }
  }

  // 7. Alternating frame-to-frame spikes -> glitch
  if (endFrame - startFrame >= 3) {
    let spikes = 0
    for (let f = startFrame + 1; f < endFrame; f += 1) {
      const d1 = frameMad(grayFrames[f], grayFrames[f - 1], c)
      const d2 = frameMad(grayFrames[f + 1], grayFrames[f - 1], c)
      if (d1 > 20 && d2 < d1 * 0.55) spikes += 1
    }
    if (spikes >= 1) {
      return {
        type: 'glitch',
        start: round3(startFrame / safeFps),
        end: round3(endFrame / safeFps),
        duration: round3(duration),
        startFrame,
        endFrame,
      }
    }
  }

  return {
    type: rawKind === 'jump' ? 'jump' : 'cut',
    start: round3(startFrame / safeFps),
    end: round3(endFrame / safeFps),
    duration: round3(duration),
    startFrame,
    endFrame,
  }
}

/**
 * Heuristic 11-class production-method classifier fusing spatial, cadence, motion,
 * and container provenance signals. Explicitly marks transcoded noise-only cases
 * as `unconfirmed: true`.
 *
 * @param {{ spatial?: object, cadence?: object, motion?: object }} shotMetrics
 * @param {object} [containerForensics]
 */
export function classifyProductionClassHeuristic(shotMetrics, containerForensics = {}) {
  const sp = shotMetrics?.spatial || {}
  const cad = shotMetrics?.cadence || {}
  const mot = shotMetrics?.motion || {}
  const transcoded = Boolean(containerForensics?.transcoded)
  const aigcDeclared = Boolean(containerForensics?.aigc_declared)
  const hasDevice = Boolean(containerForensics?.device_make || containerForensics?.device_model)

  const scores = {
    'live-action': 0.06,
    'ai-video': 0.06,
    avatar: 0.015,
    'cg-3d': 0.03,
    'anim-2d': 0.015,
    'stop-motion': 0.01,
    'film-footage': 0.015,
    'code-render': 0.025,
    'screen-capture': 0.02,
    'still-motion': 0.02,
    'static-hold': 0.02,
  }
  const evidence = []

  if (cad.staticShot) {
    scores['static-hold'] += 0.55
    evidence.push('static_shot_duplicate_ratio_high')
  } else if (mot.isStillMotion) {
    scores['still-motion'] += 0.55
    evidence.push('global_similarity_motion_without_parallax')
  }

  if (sp.litFlat >= 0.45 && sp.palette95 <= 80) {
    if (sp.axisEdgeRatio >= 0.55) {
      scores['screen-capture'] += 0.35
      scores['code-render'] += 0.30
      evidence.push('flat_palette_with_axis_aligned_edges')
    } else {
      scores['code-render'] += 0.40
      scores['anim-2d'] += 0.20
      evidence.push('flat_lit_blocks_low_palette')
    }
  } else if (sp.litFlat >= 0.30 && sp.palette95 <= 160 && sp.vividRatio > 0.20) {
    scores['cg-3d'] += 0.28
    scores['code-render'] += 0.18
    evidence.push('smooth_vivid_rendered_surfaces')
  }

  if (aigcDeclared) {
    scores['ai-video'] += 0.45
    evidence.push('container_aigc_metadata_declared')
  }
  if (cad.is24To30Cadence) {
    scores['ai-video'] += 0.35
    evidence.push('cadence_24_to_30_duplicate_pattern')
  }
  if (hasDevice && !aigcDeclared) {
    scores['live-action'] += 0.40
    evidence.push('camera_device_metadata_present')
  }

  if (!transcoded) {
    if (sp.noiseSigma >= 1.2 && sp.litFlat < 0.20) {
      scores['live-action'] += 0.25
      evidence.push('sensor_like_spatial_noise')
    } else if (sp.noiseSigma < 0.65 && sp.litFlat < 0.25 && !cad.staticShot && !mot.isStillMotion) {
      scores['ai-video'] += 0.18
      scores['cg-3d'] += 0.14
      evidence.push('low_spatial_noise_natural_palette')
    }
  } else {
    evidence.push('transcoded_container_noise_cues_invalidated')
  }

  let total = 0
  for (const v of Object.values(scores)) total += v
  const entries = Object.entries(scores)
    .map(([label, raw]) => ({ label, prob: round3(raw / Math.max(1e-6, total)) }))
    .sort((a, b) => b.prob - a.prob)

  const top = entries[0]
  const runnerUp = entries[1]
  const unconfirmed = top.prob < 0.55
    || (transcoded && !aigcDeclared && !cad.is24To30Cadence && ['live-action', 'ai-video'].includes(top.label))

  return {
    label: top.label,
    confidence: top.prob,
    runnerUp: runnerUp ? { label: runnerUp.label, confidence: runnerUp.prob } : null,
    unconfirmed,
    evidence,
  }
}

/**
 * Compute per-frame and per-segment structural+luma similarity between original and remake frames.
 *
 * @param {Uint8Array[]} origGray
 * @param {Uint8Array[]} remakeGray
 * @param {number} width
 * @param {number} height
 * @param {number} fps
 * @param {{ segmentSeconds?: number, shots?: Array<{ index?: number, start: number, end: number }> }} [opts]
 */
export function scoreFramePairsDiff(origGray, remakeGray, width, height, fps, opts = {}) {
  const count = Math.min(origGray.length, remakeGray.length)
  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : 12
  if (count === 0) {
    return {
      meanSimilarity: 0,
      minSimilarity: 0,
      worstFrameIndex: 0,
      worstTimeSeconds: 0,
      segments: [],
      lowestSegments: [],
    }
  }

  const pxCount = Math.max(1, width * height)
  const bw = Math.max(1, Math.floor(width / 8))
  const bh = Math.max(1, Math.floor(height / 8))
  const frameScores = new Float32Array(count)
  const frameLumaDiff = new Float32Array(count)
  const frameStructDiff = new Float32Array(count)

  let worstIdx = 0
  let worstScore = 2
  let sumScore = 0

  for (let i = 0; i < count; i += 1) {
    const a = origGray[i]
    const b = remakeGray[i]
    let mad = 0
    let mA = 0
    let mB = 0
    for (let p = 0; p < pxCount; p += 1) {
      mad += Math.abs(b[p] - a[p])
      mA += a[p]
      mB += b[p]
    }
    const lumaDiff = Math.abs(mA - mB) / (pxCount * 255)
    const maeAcc = 1 - Math.min(1, mad / (pxCount * 255))

    let ssimSum = 0
    let ssimCnt = 0
    const C1 = 6.5025
    const C2 = 58.5225
    for (let by = 0; by < bh; by += 1) {
      for (let bx = 0; bx < bw; bx += 1) {
        let sa = 0; let sb = 0; let saa = 0; let sbb = 0; let sab = 0
        for (let dy = 0; dy < 8; dy += 1) {
          const off = (by * 8 + dy) * width + bx * 8
          for (let dx = 0; dx < 8; dx += 1) {
            const va = a[off + dx]
            const vb = b[off + dx]
            sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb
          }
        }
        const ma = sa / 64; const mb = sb / 64
        const va = Math.max(0, saa / 64 - ma * ma)
        const vb = Math.max(0, sbb / 64 - mb * mb)
        const cov = sab / 64 - ma * mb
        const ssim = ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))
        ssimSum += clamp(ssim, 0, 1)
        ssimCnt += 1
      }
    }
    const meanSsim = ssimCnt > 0 ? ssimSum / ssimCnt : maeAcc
    const score = 0.65 * meanSsim + 0.35 * maeAcc
    frameScores[i] = score
    frameLumaDiff[i] = lumaDiff
    frameStructDiff[i] = 1 - meanSsim
    sumScore += score
    if (score < worstScore) { worstScore = score; worstIdx = i }
  }

  const segSec = clamp(Number(opts.segmentSeconds) || 2.0, 0.25, 30)
  const ranges = Array.isArray(opts.shots) && opts.shots.length > 0
    ? opts.shots.map((sh, idx) => ({
      id: sh.index ?? idx + 1,
      startFrame: clamp(Math.floor(sh.start * safeFps), 0, count - 1),
      endFrame: clamp(Math.ceil(sh.end * safeFps), 1, count),
    }))
    : (() => {
      const len = Math.max(1, Math.round(segSec * safeFps))
      const out = []
      for (let s = 0, id = 1; s < count; s += len, id += 1) {
        out.push({ id, startFrame: s, endFrame: Math.min(count, s + len) })
      }
      return out
    })()

  const segments = ranges.filter((r) => r.endFrame > r.startFrame).map((r) => {
    let sSum = 0; let lSum = 0; let stSum = 0; let minS = 2; let wIdx = r.startFrame
    for (let f = r.startFrame; f < r.endFrame; f += 1) {
      sSum += frameScores[f]
      lSum += frameLumaDiff[f]
      stSum += frameStructDiff[f]
      if (frameScores[f] < minS) { minS = frameScores[f]; wIdx = f }
    }
    const len = r.endFrame - r.startFrame
    const meanL = lSum / len
    const meanSt = stSum / len
    const meanSim = sSum / len
    const advice = meanSim >= 0.95
      ? 'aligned'
      : meanL > 0.14
        ? 'brightness_mismatch'
        : meanSt > 0.45
          ? 'framing_or_layout_drift'
          : 'motion_or_timing_offset'
    return {
      id: r.id,
      startSeconds: round3(r.startFrame / safeFps),
      endSeconds: round3(r.endFrame / safeFps),
      similarity: round3(sSum / len),
      minSimilarity: round3(minS),
      worstTimeSeconds: round3(wIdx / safeFps),
      advice,
    }
  })

  const lowestSegments = segments.slice().sort((a, b) => a.similarity - b.similarity).slice(0, 3)

  return {
    meanSimilarity: round3(sumScore / count),
    minSimilarity: round3(worstScore),
    worstFrameIndex: worstIdx,
    worstTimeSeconds: round3(worstIdx / safeFps),
    segments,
    lowestSegments,
  }
}
