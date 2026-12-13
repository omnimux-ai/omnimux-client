export const COVER_ASPECT_PRESETS = Object.freeze([
  Object.freeze({ id: 'free', ratio: null }),
  Object.freeze({ id: '3:4', ratio: 3 / 4 }),
  Object.freeze({ id: '4:3', ratio: 4 / 3 }),
  Object.freeze({ id: '16:9', ratio: 16 / 9 }),
  Object.freeze({ id: '1:1', ratio: 1 }),
])

const DEFAULT_MIN_SIZE = 0.08

/**
 * Clamp normalized crop box coordinates `[0..1]` while enforcing minimum side length.
 */
export function clampCropRect(rect, minSize = DEFAULT_MIN_SIZE) {
  const min = Math.max(0.02, Math.min(0.5, Number(minSize) || DEFAULT_MIN_SIZE))
  let w = Math.max(min, Math.min(1, Number(rect?.w) || 1))
  let h = Math.max(min, Math.min(1, Number(rect?.h) || 1))
  let x = Math.max(0, Math.min(1 - w, Number(rect?.x) || 0))
  let y = Math.max(0, Math.min(1 - h, Number(rect?.y) || 0))
  if (x + w > 1) x = Math.max(0, 1 - w)
  if (y + h > 1) y = Math.max(0, 1 - h)
  return { x, y, w, h }
}

/**
 * Compute centered normalized crop rectangle matching `ratio` (`width / height`) within image dimensions.
 */
export function computeInitialCropRect(imgW, imgH, ratio = null) {
  const safeW = Math.max(1, Number(imgW) || 1)
  const safeH = Math.max(1, Number(imgH) || 1)
  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) {
    return { x: 0, y: 0, w: 1, h: 1 }
  }
  const imgAspect = safeW / safeH
  if (imgAspect > ratio) {
    const w = (ratio / imgAspect)
    return clampCropRect({ x: (1 - w) / 2, y: 0, w, h: 1 })
  }
  const h = imgAspect / ratio
  return clampCropRect({ x: 0, y: (1 - h) / 2, w: 1, h })
}

/**
 * Translate normalized crop rectangle without altering its dimensions.
 */
export function moveCropRect(rect, dx, dy) {
  const base = clampCropRect(rect)
  const x = Math.max(0, Math.min(1 - base.w, base.x + (Number(dx) || 0)))
  const y = Math.max(0, Math.min(1 - base.h, base.y + (Number(dy) || 0)))
  return { x, y, w: base.w, h: base.h }
}

/**
 * Resize normalized crop rectangle from corner handle (`nw` | `ne` | `sw` | `se`),
 * optionally locking pixel aspect ratio `(pixelW / pixelH === ratio)`.
 */
export function resizeCropRect(rect, handle, dx, dy, ratio = null, imgW = 1, imgH = 1, minSize = DEFAULT_MIN_SIZE) {
  const base = clampCropRect(rect, minSize)
  const min = Math.max(0.02, Math.min(0.5, Number(minSize) || DEFAULT_MIN_SIZE))
  const safeW = Math.max(1, Number(imgW) || 1)
  const safeH = Math.max(1, Number(imgH) || 1)
  const deltaX = Number(dx) || 0
  const deltaY = Number(dy) || 0

  let left = base.x
  let top = base.y
  let right = base.x + base.w
  let bottom = base.y + base.h

  if (handle.includes('w')) left = Math.max(0, Math.min(right - min, left + deltaX))
  if (handle.includes('e')) right = Math.min(1, Math.max(left + min, right + deltaX))
  if (handle.includes('n')) top = Math.max(0, Math.min(bottom - min, top + deltaY))
  if (handle.includes('s')) bottom = Math.min(1, Math.max(top + min, bottom + deltaY))

  if (!ratio || !Number.isFinite(ratio) || ratio <= 0) {
    return clampCropRect({ x: left, y: top, w: right - left, h: bottom - top }, min)
  }

  const normRatio = ratio * (safeH / safeW)
  const anchorRight = handle.includes('w')
  const anchorBottom = handle.includes('n')
  const maxAvailW = anchorRight ? right : (1 - left)
  const maxAvailH = anchorBottom ? bottom : (1 - top)

  let w = right - left
  let h = w / normRatio

  if (h > maxAvailH) {
    h = maxAvailH
    w = h * normRatio
  }
  if (w > maxAvailW) {
    w = maxAvailW
    h = w / normRatio
  }

  const minW = Math.max(min, min * normRatio)
  const minH = minW / normRatio
  if (w < minW || h < minH) {
    w = Math.min(maxAvailW, minW)
    h = Math.min(maxAvailH, w / normRatio)
    w = h * normRatio
  }

  const finalX = anchorRight ? (right - w) : left
  const finalY = anchorBottom ? (bottom - h) : top
  return clampCropRect({ x: finalX, y: finalY, w, h }, Math.min(min, w, h))
}

/**
 * Convert normalized crop rectangle to integer source & capped output pixel dimensions.
 */
export function cropRectToPixels(rect, imgW, imgH, maxEdge = 1920) {
  const safeImgW = Math.max(1, Math.round(Number(imgW) || 1))
  const safeImgH = Math.max(1, Math.round(Number(imgH) || 1))
  const r = clampCropRect(rect, 0.01)

  const sx = Math.max(0, Math.min(safeImgW - 1, Math.round(r.x * safeImgW)))
  const sy = Math.max(0, Math.min(safeImgH - 1, Math.round(r.y * safeImgH)))
  const sw = Math.max(1, Math.min(safeImgW - sx, Math.round(r.w * safeImgW)))
  const sh = Math.max(1, Math.min(safeImgH - sy, Math.round(r.h * safeImgH)))

  const cap = Math.max(1, Math.round(Number(maxEdge) || 1920))
  const scale = Math.min(1, cap / Math.max(sw, sh))
  const outW = Math.max(1, Math.round(sw * scale))
  const outH = Math.max(1, Math.round(sh * scale))

  return { sx, sy, sw, sh, outW, outH }
}
