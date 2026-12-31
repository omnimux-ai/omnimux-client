/**
 * Reference video duration badge formatting helper.
 *
 * Pure neutral ESM: zero external dependencies, zero Node builtins, zero browser globals.
 */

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
