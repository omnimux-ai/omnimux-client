const graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null

const ZERO_WIDTH_RE = /[\u200b\u200c\u2060\ufeff]/g
const VARIATION_SELECTOR_RE = /[\ufe0e\ufe0f]/g
const LINE_BREAK_RE = /[\r\n]+/g
const INLINE_SPACE_RE = /[ \t]+/g
const XHS_TOPIC_CHIP_RE = /(#[^\s#[\]]+)\[话题\]#/g

/**
 * Split text into user-perceived grapheme clusters so surrogate pairs, flags,
 * and ZWJ emoji sequences stay intact.
 * @param {unknown} text
 * @returns {string[]}
 */
export function splitGraphemes(text) {
  const raw = String(text ?? '')
  if (!raw) return []
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(raw), (seg) => seg.segment)
  }
  return Array.from(raw)
}

/**
 * Measure JavaScript UTF-16 code unit length (`String.prototype.length`).
 * @param {unknown} text
 * @returns {number}
 */
export function utf16Length(text) {
  return String(text ?? '').length
}

/**
 * Truncate text to at most `maxUnits` UTF-16 code units along grapheme boundaries.
 * @param {unknown} text
 * @param {number} maxUnits
 * @returns {string}
 */
export function truncateUtf16Safe(text, maxUnits) {
  const budget = Math.max(0, Math.trunc(Number(maxUnits) || 0))
  const raw = String(text ?? '')
  if (budget <= 0 || !raw) return ''
  if (raw.length <= budget) return raw
  let used = 0
  let out = ''
  for (const unit of splitGraphemes(raw)) {
    if (used + unit.length > budget) break
    out += unit
    used += unit.length
  }
  return out
}

/**
 * Normalize a platform title onto a single line and truncate safely on grapheme boundaries.
 * @param {unknown} title
 * @param {number} maxUnits
 * @returns {string}
 */
export function normalizeSingleLineTitle(title, maxUnits) {
  const singleLine = String(title ?? '').replace(LINE_BREAK_RE, ' ').trim()
  return truncateUtf16Safe(singleLine, maxUnits).trim()
}

/**
 * Normalize editor text for reliable comparison across ProseMirror/TipTap rich editors,
 * stripping zero-width/variation markers and normalizing Xiaohongshu topic chip suffixes.
 * @param {unknown} text
 * @returns {string}
 */
export function normalizeComparableText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(ZERO_WIDTH_RE, '')
    .replace(VARIATION_SELECTOR_RE, '')
    .replace(XHS_TOPIC_CHIP_RE, '$1')
    .split('\n')
    .map((line) => line.replace(INLINE_SPACE_RE, ' ').trim())
    .filter((line, idx, arr) => line.length > 0 || (idx > 0 && idx < arr.length - 1))
    .join('\n')
    .trim()
}

/**
 * Compare intended vs read-back editor text ignoring harmless whitespace/topic-chip noise.
 * @param {unknown} expected
 * @param {unknown} actual
 * @returns {boolean}
 */
export function textsRoughlyMatch(expected, actual) {
  const left = normalizeComparableText(expected)
  const right = normalizeComparableText(actual)
  if (!left) return true
  if (!right) return false
  if (left === right) return true
  const compactLeft = left.replace(/\s+/g, '')
  const compactRight = right.replace(/\s+/g, '')
  if (compactLeft === compactRight) return true
  return compactRight.includes(compactLeft)
}
