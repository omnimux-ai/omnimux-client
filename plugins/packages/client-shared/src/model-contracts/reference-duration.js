/**
 * Reference video duration badge formatting and explicit click-only alignment helpers.
 *
 * Pure neutral ESM: zero external dependencies, zero Node builtins, zero browser globals.
 * Advisory only: never mutates user-selected duration automatically.
 */

const REFERENCE_DURATION_EXCLUDED_OPERATIONS = new Set([
  'video_extend',
  'digital_human',
  'avatar',
  'video_upscale',
])
const DURATION_ALIGN_EPS = 1e-9
const DURATION_ROUND_TOLERANCE = 0.05

/**
 * Format a positive video duration compactly for slot thumbnail badges.
 * Returns null when missing, non-finite, or non-positive so UI never renders placeholders.
 * @param {number | null | undefined} durationSec
 * @returns {string | null}
 */
export function formatCompactVideoDuration(durationSec) {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null
  }
  if (durationSec < 60) {
    const rounded = Math.round(durationSec)
    if (Math.abs(durationSec - rounded) < DURATION_ROUND_TOLERANCE) {
      return `${Math.max(1, rounded)}s`
    }
    return `${Number(durationSec.toFixed(1))}s`
  }
  const totalSec = Math.round(durationSec)
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/**
 * Compute explicit one-click duration alignment target from reference video durations
 * and the active model/operation duration schema. Purely advisory; never mutates state.
 * @param {{
 *   referenceDurations?: ReadonlyArray<number | null | undefined>,
 *   durationSchema?: {
 *     range?: { min?: number, max?: number, step?: number } | null,
 *     options?: ReadonlyArray<number | { value?: number | string }> | null,
 *     allowAuto?: boolean,
 *   } | null,
 *   combinedOutputMaxDurationSec?: number | null,
 *   operationId?: string | null,
 *   currentDuration?: number | string | null,
 * }} [input]
 */
export function resolveReferenceDurationAlignment(input = {}) {
  const opId = typeof input?.operationId === 'string' ? input.operationId.trim() : ''
  if (opId && REFERENCE_DURATION_EXCLUDED_OPERATIONS.has(opId)) {
    return { available: false, reason: 'operation_excluded' }
  }
  const rawDurations = Array.isArray(input?.referenceDurations) ? input.referenceDurations : []
  const valid = rawDurations.filter((d) => typeof d === 'number' && Number.isFinite(d) && d > 0)
  if (valid.length === 0) {
    return { available: false, reason: 'no_reference_video' }
  }

  const maxRefDurationSec = Math.max(...valid)
  const totalRefDurationSec = valid.reduce((sum, d) => sum + d, 0)
  const combinedMax = typeof input?.combinedOutputMaxDurationSec === 'number' && Number.isFinite(input.combinedOutputMaxDurationSec)
    ? input.combinedOutputMaxDurationSec
    : Number.POSITIVE_INFINITY
  const combinedRemaining = Number.isFinite(combinedMax) ? combinedMax - totalRefDurationSec : Number.POSITIVE_INFINITY

  const schema = input?.durationSchema && typeof input.durationSchema === 'object' ? input.durationSchema : null
  if (!schema) {
    return { available: false, reason: 'no_numeric_duration' }
  }

  const rawRange = schema.range && typeof schema.range === 'object' ? schema.range : null
  const rangeMin = Number(rawRange?.min)
  const rangeMax = Number(rawRange?.max)
  const rangeStep = Number(rawRange?.step) > 0 ? Number(rawRange.step) : 1
  const hasRange = Boolean(rawRange && Number.isFinite(rangeMin) && Number.isFinite(rangeMax) && rangeMin > 0 && rangeMax >= rangeMin)

  const currentNumeric = input?.currentDuration === undefined || input?.currentDuration === null || input?.currentDuration === ''
    ? Number.NaN
    : Number(input.currentDuration)

  if (hasRange) {
    if (rangeMin === rangeMax) {
      return { available: false, reason: 'fixed_duration' }
    }
    const effectiveMax = Math.min(rangeMax, combinedRemaining)
    const maxLattice = rangeMin + Math.floor((effectiveMax - rangeMin + DURATION_ALIGN_EPS) / rangeStep) * rangeStep
    if (effectiveMax < rangeMin - DURATION_ALIGN_EPS || maxLattice < rangeMin - DURATION_ALIGN_EPS) {
      return {
        available: true,
        disabled: true,
        targetDuration: null,
        maxRefDurationSec,
        clamped: true,
        clampedBy: 'combined_limit',
        label: `自动 (${Math.max(1, Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE)))}s)`,
        alreadyAligned: false,
        reason: 'combined_limit_exceeded',
        message: '参考视频总时长已超出模型联合上限',
      }
    }
    const desired = Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE))
    const snappedUp = desired <= rangeMin
      ? rangeMin
      : rangeMin + Math.ceil((desired - rangeMin - DURATION_ALIGN_EPS) / rangeStep) * rangeStep
    const alignedDuration = Number(Math.min(maxLattice, Math.max(rangeMin, snappedUp)).toFixed(6))
    const clamped = alignedDuration < maxRefDurationSec - DURATION_ROUND_TOLERANCE
    const clampedBy = !clamped
      ? null
      : (combinedRemaining < rangeMax - DURATION_ALIGN_EPS ? 'combined_limit' : 'model_max')
    return {
      available: true,
      disabled: false,
      targetDuration: alignedDuration,
      maxRefDurationSec,
      clamped,
      clampedBy,
      label: `自动 (${alignedDuration}s)`,
      alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration,
    }
  }

  const rawOptions = Array.isArray(schema.options) ? schema.options : []
  const positiveOptions = [...new Set(
    rawOptions
      .map((item) => Number(item && typeof item === 'object' ? item.value : item))
      .filter((val) => Number.isFinite(val) && val > 0),
  )].sort((a, b) => a - b)

  if (positiveOptions.length === 0) {
    return { available: false, reason: 'no_numeric_duration' }
  }
  if (positiveOptions.length <= 1) {
    return { available: false, reason: 'fixed_duration' }
  }

  const admissible = positiveOptions.filter((val) => val <= combinedRemaining + DURATION_ALIGN_EPS)
  if (admissible.length === 0) {
    return {
      available: true,
      disabled: true,
      targetDuration: null,
      maxRefDurationSec,
      clamped: true,
      clampedBy: 'combined_limit',
      label: `自动 (${Math.max(1, Math.ceil(Math.max(0, maxRefDurationSec - DURATION_ROUND_TOLERANCE)))}s)`,
      alreadyAligned: false,
      reason: 'combined_limit_exceeded',
      message: '参考视频总时长已超出模型联合上限',
    }
  }
  const modelMax = positiveOptions[positiveOptions.length - 1]
  const alignedDuration = admissible.find((val) => val >= maxRefDurationSec - DURATION_ROUND_TOLERANCE)
    ?? admissible[admissible.length - 1]
  const clamped = alignedDuration < maxRefDurationSec - DURATION_ROUND_TOLERANCE
  const clampedBy = !clamped
    ? null
    : (combinedRemaining < modelMax - DURATION_ALIGN_EPS ? 'combined_limit' : 'model_max')
  return {
    available: true,
    disabled: false,
    targetDuration: alignedDuration,
    maxRefDurationSec,
    clamped,
    clampedBy,
    label: `自动 (${alignedDuration}s)`,
    alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration,
  }
}
