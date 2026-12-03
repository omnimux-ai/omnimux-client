/**
 * Pure export option validation and multi-aspect focal crop geometry shared
 * between browser Live export and Host MP4 post-processing (no Node built-ins).
 */
import { ClipDomainError } from '../errors.js'

export const ASPECT_SHAPES = ['original', '9:16', '1:1', '4:5']

const ASPECT_RATIO_VALUES = {
  '9:16': 9 / 16,
  '1:1': 1,
  '4:5': 4 / 5,
}

function isPlainRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function evenFloor(value) {
  return Math.max(2, Math.floor(value / 2) * 2)
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function validateExportReframeOptions({ aspectShape, reframe } = {}) {
  if (aspectShape === undefined && reframe === undefined) {
    return undefined
  }
  const shape = aspectShape ?? 'original'
  if (typeof shape !== 'string' || !ASPECT_SHAPES.includes(shape)) {
    throw ClipDomainError.invalidJson(`aspectShape must be one of ${ASPECT_SHAPES.join(', ')}.`)
  }
  let focal = { x: 0.5, y: 0.5 }
  if (reframe !== undefined) {
    if (!isPlainRecord(reframe)) {
      throw ClipDomainError.invalidJson('reframe must be an object with normalized x and y between 0 and 1.')
    }
    const keys = Object.keys(reframe)
    if (keys.some((key) => key !== 'x' && key !== 'y')) {
      throw ClipDomainError.invalidJson('reframe only supports x and y focal coordinates.')
    }
    const x = reframe.x === undefined ? 0.5 : reframe.x
    const y = reframe.y === undefined ? 0.5 : reframe.y
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0 || x > 1) {
      throw ClipDomainError.invalidJson('reframe.x must be a finite number between 0 and 1.')
    }
    if (typeof y !== 'number' || !Number.isFinite(y) || y < 0 || y > 1) {
      throw ClipDomainError.invalidJson('reframe.y must be a finite number between 0 and 1.')
    }
    focal = { x, y }
    if (shape === 'original') {
      throw ClipDomainError.invalidJson('reframe requires aspectShape 9:16, 1:1, or 4:5.')
    }
  }
  if (shape === 'original') {
    return undefined
  }
  return {
    aspectShape: shape,
    x: focal.x,
    y: focal.y,
  }
}

export function validateExportRangeRequest({ rangeOnly, fromSec, toSec } = {}) {
  if (rangeOnly !== undefined && typeof rangeOnly !== 'boolean') {
    throw ClipDomainError.invalidJson('rangeOnly must be a boolean.')
  }
  if (fromSec !== undefined && (typeof fromSec !== 'number' || !Number.isFinite(fromSec) || fromSec < 0)) {
    throw ClipDomainError.invalidJson('fromSec must be a non-negative finite number.')
  }
  if (toSec !== undefined && (typeof toSec !== 'number' || !Number.isFinite(toSec) || toSec <= 0)) {
    throw ClipDomainError.invalidJson('toSec must be a positive finite number.')
  }
  const hasExplicit = fromSec !== undefined || toSec !== undefined
  if (rangeOnly === false && hasExplicit) {
    throw ClipDomainError.invalidJson('Do not combine rangeOnly: false with fromSec or toSec.')
  }
  if (!hasExplicit && rangeOnly !== true) {
    return undefined
  }
  if (hasExplicit && fromSec !== undefined && toSec !== undefined && !(toSec > fromSec + 1e-6)) {
    throw ClipDomainError.invalidJson('Export range end must be greater than start.')
  }
  if (hasExplicit) {
    return {
      mode: 'explicit',
      ...(fromSec !== undefined ? { startTime: fromSec } : {}),
      ...(toSec !== undefined ? { endTime: toSec } : {}),
    }
  }
  return { mode: 'in_out' }
}

export function validateExportRangeOptions({
  rangeOnly,
  fromSec,
  toSec,
  timelineInOut,
  durationSec,
} = {}) {
  const req = validateExportRangeRequest({ rangeOnly, fromSec, toSec })
  if (!req) return undefined
  let startTime
  let endTime
  if (req.mode === 'explicit') {
    startTime = req.startTime ?? 0
    if (req.endTime !== undefined) {
      endTime = req.endTime
    } else if (Number.isFinite(durationSec) && durationSec > startTime) {
      endTime = durationSec
    } else {
      throw ClipDomainError.invalidJson('toSec is required when duration is unavailable.')
    }
  } else {
    if (
      !timelineInOut
      || typeof timelineInOut.inSec !== 'number'
      || typeof timelineInOut.outSec !== 'number'
      || !Number.isFinite(timelineInOut.inSec)
      || !Number.isFinite(timelineInOut.outSec)
      || timelineInOut.inSec < 0
      || timelineInOut.outSec <= timelineInOut.inSec
    ) {
      throw new ClipDomainError(
        'export-range-missing',
        'rangeOnly requires either explicit fromSec/toSec or a saved sequence In/Out range.',
      )
    }
    startTime = timelineInOut.inSec
    endTime = timelineInOut.outSec
  }
  if (!(endTime > startTime + 1e-6)) {
    throw ClipDomainError.invalidJson('Export range end must be greater than start.')
  }
  if (Number.isFinite(durationSec) && durationSec > 0) {
    if (startTime >= durationSec - 1e-6) {
      throw ClipDomainError.invalidJson('Export range start exceeds sequence duration.')
    }
    if (req.mode === 'explicit' && endTime > durationSec + 1e-4) {
      throw ClipDomainError.invalidJson('Export range exceeds sequence duration.')
    }
    endTime = Math.min(durationSec, endTime)
  }
  return { startTime, endTime }
}

export function computeReframeGeometry(srcWidth, srcHeight, aspectShape, focal = { x: 0.5, y: 0.5 }) {
  if (!Number.isFinite(srcWidth) || !Number.isFinite(srcHeight) || srcWidth < 2 || srcHeight < 2) {
    throw new ClipDomainError('export-reframe-failed', 'Source video dimensions are invalid for reframing.')
  }
  const targetRatio = ASPECT_RATIO_VALUES[aspectShape]
  if (!targetRatio) {
    throw ClipDomainError.invalidJson(`Unsupported aspectShape for reframing: ${String(aspectShape)}.`)
  }
  const usableW = evenFloor(srcWidth)
  const usableH = evenFloor(srcHeight)
  const srcRatio = srcWidth / srcHeight

  let cropW
  let cropH
  if (srcRatio > targetRatio) {
    cropH = usableH
    cropW = Math.min(usableW, evenFloor(cropH * targetRatio))
  } else {
    cropW = usableW
    cropH = Math.min(usableH, evenFloor(cropW / targetRatio))
  }

  const fx = clamp(typeof focal?.x === 'number' && Number.isFinite(focal.x) ? focal.x : 0.5, 0, 1)
  const fy = clamp(typeof focal?.y === 'number' && Number.isFinite(focal.y) ? focal.y : 0.5, 0, 1)
  const maxX = Math.max(0, Math.floor(srcWidth) - cropW)
  const maxY = Math.max(0, Math.floor(srcHeight) - cropH)
  const rawX = Math.round(fx * srcWidth - cropW / 2)
  const rawY = Math.round(fy * srcHeight - cropH / 2)
  const cropX = clamp(Math.floor(rawX / 2) * 2, 0, Math.floor(maxX / 2) * 2)
  const cropY = clamp(Math.floor(rawY / 2) * 2, 0, Math.floor(maxY / 2) * 2)

  const shortSide = evenFloor(Math.min(srcWidth, srcHeight))
  const outputWidth = shortSide
  const outputHeight = aspectShape === '1:1'
    ? shortSide
    : evenFloor(shortSide / targetRatio)

  return {
    cropW,
    cropH,
    cropX,
    cropY,
    outputWidth,
    outputHeight,
  }
}
