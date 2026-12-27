const MAX_CURSOR_ENTRIES_DEFAULT = 128

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val))
}

function finiteOrZero(val) {
  const num = Number(val)
  return Number.isFinite(num) ? num : 0
}

function round1(val) {
  return Math.round(finiteOrZero(val) * 10) / 10
}

function sampleStandardNormal(rng) {
  const u1 = Math.max(1e-7, Math.min(1 - 1e-7, rng()))
  const u2 = rng()
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
}

function sampleGaussian(rng, mean, stdDev) {
  return mean + stdDev * sampleStandardNormal(rng)
}

function sampleUniform(rng, min, max) {
  return min + (max - min) * rng()
}

/**
 * Per-target cursor memory so successive pointer movements start from the previous
 * interaction point instead of teleporting from (0, 0).
 */
export function createCursorTracker({ maxEntries = MAX_CURSOR_ENTRIES_DEFAULT } = {}) {
  const cap = Math.max(8, Math.trunc(maxEntries) || MAX_CURSOR_ENTRIES_DEFAULT)
  const map = new Map()

  function makeKey(sessionKey, targetId) {
    return `${String(sessionKey || 'default')}::${String(targetId || 'default')}`
  }

  function getOrSeed(sessionKey, targetId, { viewportWidth = 1280, viewportHeight = 800, rng = Math.random } = {}) {
    const key = makeKey(sessionKey, targetId)
    if (map.has(key)) {
      const point = map.get(key)
      map.delete(key)
      map.set(key, point)
      return { x: point.x, y: point.y }
    }
    const rawVw = finiteOrZero(viewportWidth)
    const rawVh = finiteOrZero(viewportHeight)
    const vw = Math.max(320, rawVw > 0 ? rawVw : 1280)
    const vh = Math.max(240, rawVh > 0 ? rawVh : 800)
    const seeded = {
      x: round1(vw * sampleUniform(rng, 0.22, 0.76)),
      y: round1(vh * sampleUniform(rng, 0.14, 0.54)),
    }
    set(sessionKey, targetId, seeded.x, seeded.y)
    return seeded
  }

  function set(sessionKey, targetId, x, y) {
    const key = makeKey(sessionKey, targetId)
    map.delete(key)
    map.set(key, { x: round1(finiteOrZero(x)), y: round1(finiteOrZero(y)) })
    while (map.size > cap) {
      const oldestKey = map.keys().next().value
      if (oldestKey === undefined) break
      map.delete(oldestKey)
    }
  }

  function clear(sessionKey, targetId) {
    if (sessionKey === undefined) {
      map.clear()
      return
    }
    map.delete(makeKey(sessionKey, targetId))
  }

  return {
    getOrSeed,
    set,
    clear,
    size: () => map.size,
  }
}

/**
 * Sample a natural interaction point strictly inside a safe padded box of `rect`
 * using a truncated 2D Gaussian distribution (wide text inputs bias left near text entry).
 */
export function sampleHitboxPoint(rect, { tag = '', inputType = '', rng = Math.random } = {}) {
  const left = finiteOrZero(rect?.left)
  const top = finiteOrZero(rect?.top)
  const width = Math.max(0, finiteOrZero(rect?.width))
  const height = Math.max(0, finiteOrZero(rect?.height))

  if (width <= 4 || height <= 4) {
    return { x: round1(left + width / 2), y: round1(top + height / 2) }
  }

  const padX = Math.max(1.5, Math.min(width * 0.16, width * 0.4))
  const padY = Math.max(1.5, Math.min(height * 0.18, height * 0.4))
  const tagName = String(tag || '').trim().toLowerCase()
  const typeName = String(inputType || '').trim().toLowerCase()
  const isWideTextInput =
    (tagName === 'input' || tagName === 'textarea') &&
    !['submit', 'button', 'checkbox', 'radio', 'range', 'color', 'file'].includes(typeName) &&
    width >= 110

  const meanRx = isWideTextInput ? 0.36 : sampleUniform(rng, 0.46, 0.54)
  const meanRy = sampleUniform(rng, 0.47, 0.54)
  const sigmaX = width * (isWideTextInput ? 0.11 : 0.14)
  const sigmaY = height * 0.14

  const px = clamp(sampleGaussian(rng, left + width * meanRx, sigmaX), left + padX, left + width - padX)
  const py = clamp(sampleGaussian(rng, top + height * meanRy, sigmaY), top + padY, top + height - padY)
  return { x: round1(px), y: round1(py) }
}

function minimumJerk(u) {
  const t = clamp(u, 0, 1)
  return t * t * t * (10 + t * (-15 + 6 * t))
}

function evalCubicBezier(p0, p1, p2, p3, s) {
  const inv = 1 - s
  const b0 = inv * inv * inv
  const b1 = 3 * inv * inv * s
  const b2 = 3 * inv * s * s
  const b3 = s * s * s
  return {
    x: b0 * p0.x + b1 * p1.x + b2 * p2.x + b3 * p3.x,
    y: b0 * p0.y + b1 * p1.y + b2 * p2.y + b3 * p3.y,
  }
}

function buildTrajectorySegment(start, end, durationMs, { arcScale, tremorPx, rng }) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const dist = Math.hypot(dx, dy)
  const targetEnd = { x: round1(end.x), y: round1(end.y) }

  if (dist < 1.2) {
    return [{ x: targetEnd.x, y: targetEnd.y, delayMs: Math.max(8, Math.round(durationMs)) }]
  }

  const avgStepMs = sampleUniform(rng, 10, 16)
  const steps = Math.max(4, Math.min(44, Math.round(durationMs / avgStepMs)))
  const ux = dx / dist
  const uy = dy / dist
  const nx = -uy
  const ny = ux
  const side = rng() < 0.5 ? -1 : 1
  const bow1 = dist * arcScale * side * sampleUniform(rng, 0.7, 1.25)
  const bow2 = dist * arcScale * side * (rng() < 0.75 ? sampleUniform(rng, 0.45, 1.05) : sampleUniform(rng, -0.45, 0.25))
  const t1 = sampleUniform(rng, 0.24, 0.38)
  const t2 = sampleUniform(rng, 0.62, 0.78)
  const p1 = { x: start.x + dx * t1 + nx * bow1, y: start.y + dy * t1 + ny * bow1 }
  const p2 = { x: start.x + dx * t2 + nx * bow2, y: start.y + dy * t2 + ny * bow2 }
  const skew = sampleUniform(rng, 0.82, 0.92)
  const tremorFreq = sampleUniform(rng, 7.5, 11.5) * 2 * Math.PI * (durationMs / 1000)
  const phaseX = sampleUniform(rng, 0, Math.PI * 2)
  const phaseY = sampleUniform(rng, 0, Math.PI * 2)

  const baseDt = durationMs / steps
  const rawDts = Array.from({ length: steps }, () => Math.max(5, sampleGaussian(rng, baseDt, baseDt * 0.14)))
  const sumRaw = rawDts.reduce((acc, v) => acc + v, 0) || durationMs
  const dts = rawDts.map((v) => (v * durationMs) / sumRaw)

  const samples = []
  let elapsed = 0
  let pendingDelay = 0
  let lastX = round1(start.x)
  let lastY = round1(start.y)

  for (let i = 0; i < steps; i += 1) {
    const dt = dts[i]
    elapsed += dt
    pendingDelay += dt
    const isLast = i === steps - 1
    const tau = isLast ? 1 : clamp(elapsed / durationMs, 0, 1)
    const s = minimumJerk(Math.pow(tau, skew))
    const pt = evalCubicBezier(start, p1, p2, end, s)
    let x = pt.x
    let y = pt.y
    if (!isLast && tremorPx > 0) {
      const env = Math.sin(Math.PI * tau) * (1 - 0.35 * tau)
      x += tremorPx * env * Math.sin(tremorFreq * tau + phaseX)
      y += tremorPx * env * Math.cos(tremorFreq * 0.87 * tau + phaseY)
    }
    const rx = isLast ? targetEnd.x : round1(x)
    const ry = isLast ? targetEnd.y : round1(y)
    if (!isLast && rx === lastX && ry === lastY) continue
    samples.push({ x: rx, y: ry, delayMs: Math.max(0, Math.round(pendingDelay)) })
    lastX = rx
    lastY = ry
    pendingDelay = 0
  }

  const tail = samples[samples.length - 1]
  if (!tail || tail.x !== targetEnd.x || tail.y !== targetEnd.y) {
    samples.push({ x: targetEnd.x, y: targetEnd.y, delayMs: Math.max(6, Math.round(pendingDelay)) })
  }
  return samples
}

/**
 * Generate a biomechanically grounded pointer trajectory from `start` to `end`
 * using Fitts's Law duration scaling, asymmetric minimum-jerk pacing, cubic Bézier arc,
 * damped physiological tremor, and an optional short overshoot correction on long sweeps.
 */
export function generateMouseTrajectory(
  start,
  end,
  { targetWidth = 36, speed = 1.0, allowOvershoot = true, rng = Math.random } = {},
) {
  const sPt = { x: finiteOrZero(start?.x), y: finiteOrZero(start?.y) }
  const ePt = { x: finiteOrZero(end?.x), y: finiteOrZero(end?.y) }
  const rawSpeed = finiteOrZero(speed)
  const spd = clamp(rawSpeed > 0 ? rawSpeed : 1, 0.25, 4)
  const dx = ePt.x - sPt.x
  const dy = ePt.y - sPt.y
  const dist = Math.hypot(dx, dy)

  if (dist < 2) {
    return [{ x: round1(ePt.x), y: round1(ePt.y), delayMs: Math.round(sampleUniform(rng, 8, 22) / spd) }]
  }

  const effWidth = Math.max(8, Number(targetWidth) || 36)
  const fittsMs = (110 + 95 * Math.log2(1 + dist / effWidth)) * sampleUniform(rng, 0.88, 1.15)
  const totalMs = clamp(fittsMs / spd, 70, 620)
  const arcScale = clamp(0.06 + sampleUniform(rng, -0.02, 0.05), 0.025, 0.14)
  const tremorPx = clamp(dist * 0.004, 0.25, 1.4)

  const shouldOvershoot = allowOvershoot && dist > 140 && rng() < 0.35
  if (!shouldOvershoot) {
    return buildTrajectorySegment(sPt, ePt, totalMs, { arcScale, tremorPx, rng })
  }

  const overDist = clamp(sampleUniform(rng, 6, 18), 4, dist * 0.08)
  const ux = dx / dist
  const uy = dy / dist
  const nx = -uy
  const ny = ux
  const sideOffset = sampleUniform(rng, -4, 4)
  const overPt = {
    x: round1(ePt.x + ux * overDist + nx * sideOffset),
    y: round1(ePt.y + uy * overDist + ny * sideOffset),
  }
  const mainMs = totalMs * 0.78
  const fixMs = clamp(totalMs * 0.22, 42, 130)
  const seg1 = buildTrajectorySegment(sPt, overPt, mainMs, { arcScale, tremorPx, rng })
  const seg2 = buildTrajectorySegment(overPt, ePt, fixMs, { arcScale: 0.03, tremorPx: 0.3, rng })
  return [...seg1, ...seg2]
}

/**
 * Sample human click timing (hesitation before press, press-hold dwell, and rare micro-slip).
 */
export function sampleClickDynamics({ rng = Math.random } = {}) {
  const prePressMs = Math.round(clamp(sampleGaussian(rng, 42, 16), 18, 110))
  const holdMs = Math.round(clamp(sampleGaussian(rng, 78, 22), 36, 160))
  const hasSlip = rng() < 0.28
  const slipDx = hasSlip ? round1((rng() < 0.5 ? -1 : 1) * sampleUniform(rng, 0.4, 1.1)) : 0
  const slipDy = hasSlip ? round1(sampleUniform(rng, -0.8, 0.8)) : 0
  return { prePressMs, holdMs, slipDx, slipDy }
}

/**
 * Decompose a wheel scroll vector into ease-out inertial frames whose deltas sum
 * exactly to `(deltaX, deltaY)`.
 */
export function generateWheelSteps(deltaX, deltaY, { speed = 1.0, rng = Math.random } = {}) {
  const tx = finiteOrZero(deltaX)
  const ty = finiteOrZero(deltaY)
  const mag = Math.hypot(tx, ty)
  const rawSpeed = finiteOrZero(speed)
  const spd = clamp(rawSpeed > 0 ? rawSpeed : 1, 0.25, 4)

  if (mag < 4) {
    return [{ deltaX: Math.round(tx), deltaY: Math.round(ty), delayMs: 0 }]
  }

  const steps = Math.max(4, Math.min(14, Math.round(clamp(mag / 85, 4, 12))))
  const weights = []
  let weightSum = 0
  for (let i = 0; i < steps; i += 1) {
    const progress = i / Math.max(1, steps - 1)
    const decay = Math.pow(1 - progress * 0.72, 1.25)
    const w = Math.max(0.15, decay * sampleUniform(rng, 0.85, 1.15))
    weights.push(w)
    weightSum += w
  }

  const frames = []
  let accX = 0
  let accY = 0
  for (let i = 0; i < steps; i += 1) {
    const isLast = i === steps - 1
    const stepX = isLast ? Math.round(tx - accX) : Math.round((tx * weights[i]) / weightSum)
    const stepY = isLast ? Math.round(ty - accY) : Math.round((ty * weights[i]) / weightSum)
    accX += stepX
    accY += stepY
    if (!isLast && stepX === 0 && stepY === 0) continue
    const progress = i / Math.max(1, steps - 1)
    const delayMs = isLast ? 0 : Math.round(clamp((18 + progress * 34) / spd, 10, 75))
    frames.push({ deltaX: stepX, deltaY: stepY, delayMs })
  }
  return frames
}

const ASCII_PRINTABLE_RE = /^[\x20-\x7e]+$/

const US_PUNCT_MAP = Object.freeze({
  ' ': { code: 'Space', vk: 32, shift: false },
  '-': { code: 'Minus', vk: 189, shift: false },
  '_': { code: 'Minus', vk: 189, shift: true },
  '=': { code: 'Equal', vk: 187, shift: false },
  '+': { code: 'Equal', vk: 187, shift: true },
  '[': { code: 'BracketLeft', vk: 219, shift: false },
  '{': { code: 'BracketLeft', vk: 219, shift: true },
  ']': { code: 'BracketRight', vk: 221, shift: false },
  '}': { code: 'BracketRight', vk: 221, shift: true },
  '\\': { code: 'Backslash', vk: 220, shift: false },
  '|': { code: 'Backslash', vk: 220, shift: true },
  ';': { code: 'Semicolon', vk: 186, shift: false },
  ':': { code: 'Semicolon', vk: 186, shift: true },
  "'": { code: 'Quote', vk: 222, shift: false },
  '"': { code: 'Quote', vk: 222, shift: true },
  ',': { code: 'Comma', vk: 188, shift: false },
  '<': { code: 'Comma', vk: 188, shift: true },
  '.': { code: 'Period', vk: 190, shift: false },
  '>': { code: 'Period', vk: 190, shift: true },
  '/': { code: 'Slash', vk: 191, shift: false },
  '?': { code: 'Slash', vk: 191, shift: true },
  '`': { code: 'Backquote', vk: 192, shift: false },
  '~': { code: 'Backquote', vk: 192, shift: true },
  '!': { code: 'Digit1', vk: 49, shift: true },
  '@': { code: 'Digit2', vk: 50, shift: true },
  '#': { code: 'Digit3', vk: 51, shift: true },
  '$': { code: 'Digit4', vk: 52, shift: true },
  '%': { code: 'Digit5', vk: 53, shift: true },
  '^': { code: 'Digit6', vk: 54, shift: true },
  '&': { code: 'Digit7', vk: 55, shift: true },
  '*': { code: 'Digit8', vk: 56, shift: true },
  '(': { code: 'Digit9', vk: 57, shift: true },
  ')': { code: 'Digit0', vk: 48, shift: true },
})

const FAST_BIGRAMS = new Set([
  'th', 'he', 'in', 'er', 'an', 're', 'on', 'at', 'en', 'nd',
  'ti', 'es', 'or', 'te', 'of', 'ed', 'is', 'it', 'al', 'ar',
  'st', 'to', 'nt', 'ng', 'se', 'ha', 'as', 'ou', 'io', 'le',
])

const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

function splitGraphemes(text) {
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (seg) => seg.segment)
  }
  return Array.from(text)
}

export function resolveUsKeyMeta(ch) {
  if (/^[a-z]$/.test(ch)) {
    const upper = ch.toUpperCase()
    return { code: `Key${upper}`, vk: upper.charCodeAt(0), shift: false }
  }
  if (/^[A-Z]$/.test(ch)) {
    return { code: `Key${ch}`, vk: ch.charCodeAt(0), shift: true }
  }
  if (/^[0-9]$/.test(ch)) {
    return { code: `Digit${ch}`, vk: ch.charCodeAt(0), shift: false }
  }
  return US_PUNCT_MAP[ch] || null
}

function buildKeystrokeSteps(text, rng) {
  const steps = []
  let prev = ''
  for (const ch of text) {
    let flightMs = clamp(sampleGaussian(rng, 68, 22), 26, 190)
    if (prev && FAST_BIGRAMS.has((prev + ch).toLowerCase())) {
      flightMs *= sampleUniform(rng, 0.68, 0.85)
    }
    if (prev === ' ' || prev === ',' || prev === '.') {
      flightMs += sampleUniform(rng, 35, 110)
    }
    const keyMeta = resolveUsKeyMeta(ch)
    if (keyMeta?.shift) {
      flightMs += sampleUniform(rng, 18, 52)
    }
    const dwellMs = clamp(sampleGaussian(rng, 52, 14), 24, 115)
    steps.push({
      kind: 'char',
      text: ch,
      flightMs: Math.round(flightMs),
      dwellMs: Math.round(dwellMs),
      ...(keyMeta ? { code: keyMeta.code, windowsVirtualKeyCode: keyMeta.vk, modifiers: keyMeta.shift ? 8 : 0 } : {}),
    })
    prev = ch
  }
  return steps
}

function appendChunkedLineSteps(line, steps, rng, isFirstGlobal) {
  const clusters = splitGraphemes(line)
  let idx = 0
  while (idx < clusters.length) {
    const chunkLen = Math.max(1, Math.round(sampleUniform(rng, 4, 10)))
    let end = Math.min(clusters.length, idx + chunkLen)
    for (let j = Math.min(clusters.length - 1, end + 2); j > idx + 2; j -= 1) {
      if (j < end - 2) break
      if (/[\s,.!?;:，。！？；：]/.test(clusters[j])) {
        end = j + 1
        break
      }
    }
    const piece = clusters.slice(idx, end).join('')
    const isBreak = /[。！？!?]/.test(piece.slice(-1))
    const delayMs = isFirstGlobal && idx === 0 && steps.length === 0
      ? 0
      : Math.round(clamp(sampleGaussian(rng, isBreak ? 145 : 65, isBreak ? 38 : 22), 24, 280))
    steps.push({ kind: 'insert', text: piece, delayMs })
    idx = end
  }
}

/**
 * Plan humanized typing for CDP:
 * - Short single-line printable ASCII uses per-character dwell/flight pacing with US key codes & fast bigrams.
 * - Multi-line text splits `\r?\n` into physical `Enter` key events for rich editors.
 * - Longer or non-ASCII/CJK/emoji text uses grapheme-cluster-safe chunked insertion.
 */
export function generateTypingPlan(text, { maxKeystrokeChars = 48, rng = Math.random } = {}) {
  const value = String(text ?? '')
  if (!value) {
    return { mode: 'keystrokes', steps: [] }
  }

  const maxChars = Math.max(1, Math.trunc(maxKeystrokeChars) || 48)
  if (value.length <= maxChars && ASCII_PRINTABLE_RE.test(value)) {
    return { mode: 'keystrokes', steps: buildKeystrokeSteps(value, rng) }
  }

  const normalized = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const lines = normalized.split('\n')
  const steps = []
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx]
    if (line.length > 0) {
      appendChunkedLineSteps(line, steps, rng, lineIdx === 0)
    }
    if (lineIdx + 1 < lines.length) {
      steps.push({
        kind: 'enter',
        text: '\n',
        delayMs: Math.round(clamp(sampleGaussian(rng, 110, 30), 40, 220)),
        dwellMs: Math.round(clamp(sampleGaussian(rng, 48, 12), 22, 95)),
      })
    }
  }
  return { mode: 'chunked_insert', steps }
}
