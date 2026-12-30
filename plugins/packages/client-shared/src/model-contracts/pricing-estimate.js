/**
 * Dimension- and duration-aware media cost estimator consuming gateway
 * structured `pricing` / `billing_quote` projections.
 *
 * Pure neutral ESM: zero external dependencies.
 * Never fabricates missing quotes or mismatches unmatched tiers.
 */

export const USD_TO_POINTS_RATE = 10
export const POINTS_REFERENCE_SECONDS = 5

/**
 * Round a raw point value for display: integers at >=10, 1dp at >=1, 2dp below.
 * @param {number} points
 * @returns {string}
 */
export function formatEstimatedPoints(points) {
  const value = Number(points)
  if (!Number.isFinite(value) || value < 0) return ''
  if (value >= 10) return String(Math.round(value))
  if (value >= 1) return Number(value.toFixed(1)).toString()
  return Number(value.toFixed(2)).toString()
}

/** @param {number} raw */
function roundDisplayPoints(raw) {
  if (raw >= 10) return Math.round(raw)
  if (raw >= 1) return Math.round(raw * 10) / 10
  return Math.round(raw * 100) / 100
}

/** @param {number} raw */
function formatScaledPoints(raw) {
  const rounded = roundDisplayPoints(raw)
  const text = rounded === 0 && raw > 0 ? '<0.01' : formatEstimatedPoints(rounded)
  return { points: rounded, text }
}

/** @param {unknown} count */
function clampImageBatch(count) {
  const batch = Number.parseInt(String(count ?? 1), 10)
  return Math.min(4, Math.max(1, Number.isFinite(batch) && batch > 0 ? batch : 1))
}

/**
 * Check whether a tier's `when` condition matches all supplied non-empty dimensions.
 * @param {Record<string, unknown> | undefined} tierWhen
 * @param {Record<string, unknown>} dimensions
 */
function tierMatchesDimensions(tierWhen, dimensions) {
  if (!tierWhen || typeof tierWhen !== 'object') return false
  for (const [key, expectedRaw] of Object.entries(dimensions)) {
    if (expectedRaw === undefined || expectedRaw === null || expectedRaw === '') continue
    if (!Object.prototype.hasOwnProperty.call(tierWhen, key)) continue
    const actualRaw = tierWhen[key]
    if (actualRaw === undefined || actualRaw === null || actualRaw === '') return false
    const actual = String(actualRaw).trim().toLowerCase()
    const expected = String(expectedRaw).trim().toLowerCase()
    if (actual === expected) continue
    if (key === 'sound') {
      const norm = (v) => (v === 'true' || v === 'on' || v === '1' || v === 'yes') ? 'true'
        : (v === 'false' || v === 'off' || v === '0' || v === 'no') ? 'false' : v
      if (norm(actual) === norm(expected)) continue
    }
    return false
  }
  return true
}

/**
 * Estimate channel points cost using structured gateway `pricing` fields.
 * Supports `tiered`, `per_second`, `fixed`/`linear`/`per_task`, `pointsRange`,
 * and `token`/`dynamic`/`pointsNote`.
 *
 * @param {{
 *   pricing?: Record<string, any> | null,
 *   points?: number | null,
 *   kind?: 'image' | 'video',
 *   count?: number | string | null,
 *   duration?: number | string | null,
 *   dimensions?: Record<string, unknown>,
 * }} [input]
 */
export function estimateChannelMediaCost(input = {}) {
  const kind = input?.kind === 'video' ? 'video' : 'image'
  const pricing = input?.pricing && typeof input.pricing === 'object' ? input.pricing : null
  const dimensions = input?.dimensions && typeof input.dimensions === 'object' ? input.dimensions : {}
  const batch = kind === 'image' ? clampImageBatch(input?.count) : 1
  const numericDuration = input?.duration === undefined || input?.duration === null || input?.duration === ''
    ? NaN
    : Number(input.duration)
  const hasPositiveDuration = Number.isFinite(numericDuration) && numericDuration > 0
  const isPerSecond = Boolean(pricing && (pricing.quoteUnit === 'second' || pricing.billingMode === 'per_second'))

  // Legacy scalar `{ points, count }` fallback when no structured pricing object exists.
  if (!pricing) {
    if (typeof input?.points !== 'number' || !Number.isFinite(input.points) || input.points < 0) return null
    const scaled = formatScaledPoints(input.points * batch)
    return { mode: 'exact', points: scaled.points, text: scaled.text }
  }

  // Case 1: Tiered quotes (`tiers[]`)
  if (Array.isArray(pricing.tiers) && pricing.tiers.length > 0) {
    const matched = pricing.tiers.filter((tier) => tierMatchesDimensions(tier?.when, dimensions))
    if (matched.length === 0) return null

    const rawValues = matched
      .map((tier) => {
        if (kind === 'video' && isPerSecond) {
          if (hasPositiveDuration) {
            if (typeof tier.unitUsd === 'number' && Number.isFinite(tier.unitUsd) && tier.unitUsd >= 0) {
              return tier.unitUsd * numericDuration * USD_TO_POINTS_RATE
            }
            if (typeof tier.points === 'number' && Number.isFinite(tier.points) && tier.points >= 0) {
              return (tier.points / POINTS_REFERENCE_SECONDS) * numericDuration
            }
            return NaN
          }
          if (typeof tier.points === 'number' && Number.isFinite(tier.points) && tier.points >= 0) return tier.points
          return typeof tier.unitUsd === 'number' && Number.isFinite(tier.unitUsd) && tier.unitUsd >= 0
            ? tier.unitUsd * POINTS_REFERENCE_SECONDS * USD_TO_POINTS_RATE
            : NaN
        }
        return typeof tier.points === 'number' && Number.isFinite(tier.points) && tier.points >= 0
          ? tier.points * batch
          : NaN
      })
      .filter((v) => Number.isFinite(v))

    if (rawValues.length === 0) return null
    const minRaw = Math.min(...rawValues)
    const maxRaw = Math.max(...rawValues)
    const minScaled = formatScaledPoints(minRaw)
    const maxScaled = formatScaledPoints(maxRaw)
    const suffix = kind === 'video' && isPerSecond && !hasPositiveDuration ? '/5秒' : undefined

    if (minScaled.points === maxScaled.points) {
      return {
        mode: suffix ? 'rate' : 'exact',
        points: minScaled.points,
        text: minScaled.text,
        ...(suffix ? { suffix } : {}),
      }
    }
    return {
      mode: 'range',
      min: minScaled.points,
      max: maxScaled.points,
      text: `${minScaled.text}–${maxScaled.text}`,
      ...(suffix ? { suffix } : {}),
    }
  }

  // Case 2: Per-second billing (non-tiered)
  if (kind === 'video' && isPerSecond) {
    if (hasPositiveDuration) {
      const unitUsd = pricing.effectiveUnitPriceUsd
      const est5s = pricing.pointsEstimate
      let raw = NaN
      if (typeof unitUsd === 'number' && Number.isFinite(unitUsd) && unitUsd >= 0) {
        raw = unitUsd * numericDuration * USD_TO_POINTS_RATE
      } else if (typeof est5s === 'number' && Number.isFinite(est5s) && est5s >= 0) {
        raw = (est5s / POINTS_REFERENCE_SECONDS) * numericDuration
      }
      if (Number.isFinite(raw)) {
        const scaled = formatScaledPoints(raw)
        return { mode: 'exact', points: scaled.points, text: scaled.text }
      }
    }
    if (
      pricing.pointsRange
      && typeof pricing.pointsRange.min === 'number' && Number.isFinite(pricing.pointsRange.min)
      && typeof pricing.pointsRange.max === 'number' && Number.isFinite(pricing.pointsRange.max)
    ) {
      const minScaled = formatScaledPoints(pricing.pointsRange.min)
      const maxScaled = formatScaledPoints(pricing.pointsRange.max)
      return {
        mode: 'range',
        min: minScaled.points,
        max: maxScaled.points,
        text: minScaled.points === maxScaled.points ? minScaled.text : `${minScaled.text}–${maxScaled.text}`,
        suffix: '/5秒',
      }
    }
    if (typeof pricing.pointsEstimate === 'number' && Number.isFinite(pricing.pointsEstimate) && pricing.pointsEstimate >= 0) {
      const scaled = formatScaledPoints(pricing.pointsEstimate)
      return { mode: 'rate', points: scaled.points, text: scaled.text, suffix: '/5秒' }
    }
    return {
      mode: 'note',
      text: typeof pricing.pointsNote === 'string' && pricing.pointsNote.trim()
        ? pricing.pointsNote.trim()
        : '按秒计费',
    }
  }

  // Case 3: Fixed / linear / per_task / numeric pointsEstimate
  if (typeof pricing.pointsEstimate === 'number' && Number.isFinite(pricing.pointsEstimate) && pricing.pointsEstimate >= 0) {
    const scaled = formatScaledPoints(pricing.pointsEstimate * batch)
    return { mode: 'exact', points: scaled.points, text: scaled.text }
  }

  // Case 4: Range-only quote
  if (
    pricing.pointsRange
    && typeof pricing.pointsRange.min === 'number' && Number.isFinite(pricing.pointsRange.min)
    && typeof pricing.pointsRange.max === 'number' && Number.isFinite(pricing.pointsRange.max)
  ) {
    const minScaled = formatScaledPoints(pricing.pointsRange.min * batch)
    const maxScaled = formatScaledPoints(pricing.pointsRange.max * batch)
    return {
      mode: minScaled.points === maxScaled.points ? 'exact' : 'range',
      min: minScaled.points,
      max: maxScaled.points,
      ...(minScaled.points === maxScaled.points ? { points: minScaled.points } : {}),
      text: minScaled.points === maxScaled.points ? minScaled.text : `${minScaled.text}–${maxScaled.text}`,
    }
  }

  // Case 5: Token / dynamic / explanatory note
  if (typeof pricing.pointsNote === 'string' && pricing.pointsNote.trim()) {
    return { mode: 'note', text: pricing.pointsNote.trim() }
  }
  if (pricing.quoteKind === 'token' || pricing.billingMode === 'per_token') {
    return { mode: 'note', text: '按词元计费' }
  }
  if (pricing.quoteKind === 'dynamic') {
    return { mode: 'note', text: '动态计价' }
  }
  if (typeof input?.points === 'number' && Number.isFinite(input.points) && input.points >= 0) {
    const scaled = formatScaledPoints(input.points * batch)
    return { mode: 'exact', points: scaled.points, text: scaled.text }
  }
  return null
}
