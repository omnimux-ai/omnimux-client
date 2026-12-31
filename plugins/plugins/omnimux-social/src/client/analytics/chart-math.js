import { formatCompactNumber } from './format.js'

const PERCENT_FACTORS = [1, 2, 3, 4, 5, 6, 8, 10]
const INTEGER_FACTORS = [1, 2, 4, 6, 8, 10]

/**
 * Compute chart Y-axis upper bound and 3 evenly spaced ticks [0, mid, max].
 * - `isPercent`: scales in percentage space without clamping above 100% (e.g. 2103.33% -> 3000%).
 * - `integerOnly`: guarantees all 3 ticks (including midpoint) are exact integers (never 0.5).
 */
export function computeNiceScale(rawMax, { isPercent = false, integerOnly = false } = {}) {
  const numeric = Number(rawMax)
  const safeMax = Number.isFinite(numeric) && numeric > 0 ? numeric : 0

  if (isPercent) {
    const rawPct = Math.max(safeMax * 100, 2)
    const power = 10 ** Math.floor(Math.log10(rawPct))
    const scaled = rawPct / power
    const factor = PERCENT_FACTORS.find((f) => f >= scaled) ?? 10
    const nicePct = factor * power
    const niceMax = nicePct / 100
    return {
      niceMax,
      ticks: [0, niceMax / 2, niceMax],
    }
  }

  if (integerOnly) {
    if (safeMax <= 2) return { niceMax: 2, ticks: [0, 1, 2] }
    if (safeMax <= 4) return { niceMax: 4, ticks: [0, 2, 4] }
    const power = 10 ** Math.floor(Math.log10(safeMax))
    const scaled = safeMax / power
    const factor = INTEGER_FACTORS.find((f) => f >= scaled) ?? 10
    let niceMax = Math.ceil(factor * power)
    if (niceMax % 2 !== 0) niceMax += 1
    return {
      niceMax,
      ticks: [0, niceMax / 2, niceMax],
    }
  }

  const effectiveMax = Math.max(safeMax, 1)
  const power = 10 ** Math.floor(Math.log10(effectiveMax))
  const scaled = effectiveMax / power
  const factor = PERCENT_FACTORS.find((f) => f >= scaled) ?? 10
  const niceMax = factor * power
  return {
    niceMax,
    ticks: [0, niceMax / 2, niceMax],
  }
}

/**
 * Format a ratio tick (e.g. 0.025 -> "2.5%", 15 -> "1500%", 120 -> "12.0K%").
 */
export function formatPercentTick(ratio) {
  const pct = Number(ratio) * 100
  if (!Number.isFinite(pct) || Math.abs(pct) < 1e-6) return '0%'
  const abs = Math.abs(pct)
  if (abs >= 10_000) return `${formatCompactNumber(Math.round(pct))}%`
  if (abs >= 10 || Math.abs(pct - Math.round(pct)) < 1e-3) return `${Math.round(pct)}%`
  return `${pct.toFixed(1)}%`
}

/**
 * Compute X coordinate for a point index with balanced insets for sparse series.
 */
export function computePlotX(idx, count, padLeft, plotW) {
  const safeW = Math.max(1, Number(plotW) || 1)
  if (!Number.isFinite(count) || count <= 1) return padLeft + safeW / 2
  const inset = count === 2
    ? Math.min(safeW * 0.24, 160)
    : count <= 4
      ? Math.min(safeW * 0.12, 88)
      : Math.min(12, safeW * 0.06)
  const usable = Math.max(1, safeW - inset * 2)
  const clampedIdx = Math.min(count - 1, Math.max(0, idx))
  return padLeft + inset + (clampedIdx / (count - 1)) * usable
}

/**
 * Determine X-axis tick stride from available plot width so labels never collide.
 */
export function computeLabelStep(count, plotW, minSpacing = 68) {
  if (!Number.isFinite(count) || count <= 1) return 1
  const maxLabels = Math.max(2, Math.floor(Math.max(Number(plotW) || 120, 120) / Math.max(24, minSpacing)))
  return Math.max(1, Math.ceil(count / maxLabels))
}

/**
 * Compute balanced bar width and left X positions for sparse (<= 3) and normal (>= 4) bar charts.
 */
export function computeBarGeometry(count, padLeft, plotW) {
  const safeCount = Math.max(0, Math.trunc(Number(count) || 0))
  const safeW = Math.max(1, Number(plotW) || 1)
  if (safeCount === 0) return { barW: 0, positions: [] }

  if (safeCount <= 3) {
    const gap = Math.min(48, Math.max(8, Math.floor(safeW * 0.12)))
    const maxBarForFit = Math.max(8, Math.floor((safeW - gap * (safeCount - 1)) / safeCount))
    const barW = Math.max(8, Math.min(44, Math.floor(safeW / 8), maxBarForFit))
    const effectiveGap = safeCount > 1
      ? Math.max(4, Math.min(gap, Math.floor((safeW - safeCount * barW) / (safeCount - 1))))
      : 0
    const totalW = safeCount * barW + (safeCount - 1) * effectiveGap
    const startX = padLeft + Math.max(0, (safeW - totalW) / 2)
    const positions = Array.from({ length: safeCount }, (_, i) => startX + i * (barW + effectiveGap))
    return { barW, positions }
  }

  const step = safeW / safeCount
  const barW = Math.max(8, Math.min(34, Math.round(step * 0.56)))
  const positions = Array.from({ length: safeCount }, (_, i) => padLeft + i * step + (step - barW) / 2)
  return { barW, positions }
}

/**
 * Classify rendered data density so charts choose empty, zero, single-period, sparse, or normal chrome.
 */
export function classifyChartDataState({ series = [], labels = [] } = {}) {
  if (!Array.isArray(series) || series.length === 0 || !Array.isArray(labels) || labels.length === 0) {
    return 'empty'
  }
  const finiteNums = []
  let maxPointsPerSeries = 0
  for (const s of series) {
    if (!Array.isArray(s?.values)) continue
    let seriesCount = 0
    for (const v of s.values) {
      if (v === null || v === undefined || v === '') continue
      const n = Number(v)
      if (!Number.isFinite(n)) continue
      finiteNums.push(n)
      seriesCount += 1
    }
    if (seriesCount > maxPointsPerSeries) maxPointsPerSeries = seriesCount
  }
  if (finiteNums.length === 0) return 'empty'
  if (finiteNums.every((n) => n === 0)) return 'all-zero'
  if (labels.length === 1 || maxPointsPerSeries <= 1) return 'single'
  if (labels.length <= 4 || maxPointsPerSeries <= 4) return 'sparse'
  return 'normal'
}
