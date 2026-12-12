/**
 * UTF-16 safe string truncation helper shared by host and client modules.
 */

/**
 * Truncate a string to at most `maxUnits` UTF-16 code units without splitting surrogate pairs.
 * @param {unknown} value
 * @param {number} maxUnits
 * @returns {string}
 */
export function clampUtf16Safe(value, maxUnits) {
  const limit = Number.isFinite(maxUnits) && maxUnits > 0 ? Math.floor(maxUnits) : 0
  const raw = String(value ?? '')
  const safe = typeof raw.toWellFormed === 'function' ? raw.toWellFormed() : raw
  let out = ''
  for (const ch of safe) {
    if (out.length + ch.length > limit) break
    out += ch
  }
  return out
}
