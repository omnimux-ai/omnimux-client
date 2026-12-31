import { useEffect, useId, useRef, useState } from 'react'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { PlatformBadge } from '../platforms.js'
import {
  classifyChartDataState,
  computeBarGeometry,
  computeLabelStep,
  computeNiceScale,
  computePlotX,
  formatPercentTick,
} from './chart-math.js'
import { formatAxisTick, formatCompactNumber } from './format.js'

const SOLID_PLATFORM_COLOR_TOKENS = {
  tiktok: 'var(--omnimux-accent-solid, var(--dsw-alias-brand-primary))',
  douyin: 'var(--dsw-alias-state-warn-primary)',
  x: 'var(--dsw-alias-label-primary)',
  threads: 'var(--dsw-alias-label-secondary)',
}

export function resolveChartPlatformColor(platformId) {
  const meta = getPlatformMeta(platformId)
  if (meta.tone === 'solid') {
    return SOLID_PLATFORM_COLOR_TOKENS[meta.id] || 'var(--dsw-alias-label-primary)'
  }
  return meta.color
}

const HEATMAP_AXIS_HOURS = new Set([0, 6, 12, 18, 23])

function useContainerWidth(ref, fallbackWidth = 560) {
  const [width, setWidth] = useState(fallbackWidth)

  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const readWidth = () => {
      const next = Math.round(el.getBoundingClientRect?.().width || el.clientWidth || 0)
      if (next >= 180) {
        setWidth((prev) => (Math.abs(prev - next) >= 1 ? next : prev))
      }
    }
    readWidth()
    if (typeof ResizeObserver !== 'function') return undefined
    const ro = new ResizeObserver(() => readWidth())
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])

  return width
}

function estimatePadLeft(tickLabels = [], minPad = 44, maxPad = 82) {
  const longest = tickLabels.reduce((max, s) => Math.max(max, String(s || '').length), 0)
  return Math.max(minPad, Math.min(maxPad, Math.ceil(longest * 7.6 + 16)))
}

function shouldShowXLabel(idx, count, labelEvery) {
  if (idx === count - 1) return true
  if (idx % labelEvery !== 0) return false
  return (count - 1 - idx) >= Math.ceil(labelEvery * 0.6)
}

function EmptyIcon({ kind = 'trend' }) {
  if (kind === 'bars') {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="omnimux-social-chart-empty-icon">
        <rect x="3" y="10" width="3" height="7" rx="1" stroke="currentColor" strokeWidth="1.5" />
        <rect x="8.5" y="6" width="3" height="11" rx="1" stroke="currentColor" strokeWidth="1.5" />
        <rect x="14" y="3" width="3" height="14" rx="1" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    )
  }
  if (kind === 'heatmap') {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="omnimux-social-chart-empty-icon">
        <rect x="3" y="3" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="8" y="3" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="13" y="3" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="3" y="8" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="8" y="8" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="13" y="8" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="3" y="13" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="8" y="13" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
        <rect x="13" y="13" width="4" height="4" rx="1" stroke="currentColor" strokeWidth="1.4" />
      </svg>
    )
  }
  if (kind === 'table') {
    return (
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="omnimux-social-chart-empty-icon">
        <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.5" />
        <line x1="3" y1="8.5" x2="17" y2="8.5" stroke="currentColor" strokeWidth="1.5" />
        <line x1="8.5" y1="8.5" x2="8.5" y2="16" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    )
  }
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true" className="omnimux-social-chart-empty-icon">
      <polyline points="2.5,14 7.5,9.5 11.5,12 17.5,5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="2.5" y1="17" x2="17.5" y2="17" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  )
}

export function ChartEmptyState({
  icon = 'trend',
  label,
  hint = null,
  action = null,
  compact = false,
}) {
  return (
    <div
      className={compact ? 'omnimux-social-chart-empty omnimux-social-chart-empty-compact' : 'omnimux-social-chart-empty'}
      data-chart-empty={icon}
    >
      <EmptyIcon kind={icon} />
      <div className="omnimux-social-chart-empty-title">{label}</div>
      {hint && <div className="omnimux-social-chart-empty-hint">{hint}</div>}
      {action && <div className="omnimux-social-chart-empty-action">{action}</div>}
    </div>
  )
}

export function HorizontalBarChart({ items = [], formatValue = formatCompactNumber, emptyLabel = '—' }) {
  const safe = Array.isArray(items)
    ? items.filter((item) => item && item.value != null && Number.isFinite(Number(item.value)) && Number(item.value) > 0)
    : []
  if (safe.length === 0) {
    return <ChartEmptyState icon="bars" label={emptyLabel} compact />
  }
  const maxVal = Math.max(...safe.map((item) => Number(item.value) || 0), 1)
  const totalVal = safe.reduce((sum, item) => sum + (Number(item.value) || 0), 0)
  const showShare = safe.length >= 2 && totalVal > 0

  return (
    <div className="omnimux-social-hbar-list" role="list">
      {safe.map((item, idx) => {
        const val = Number(item.value) || 0
        const pct = Math.max(4, Math.min(100, Math.round((val / maxVal) * 100)))
        const sharePct = showShare ? `${Math.round((val / totalVal) * 100)}%` : null
        const barColor = item.platform ? resolveChartPlatformColor(item.platform) : 'var(--omnimux-accent-solid, var(--dsw-alias-brand-primary))'
        return (
          <div
            key={item.platform || item.label || idx}
            className="omnimux-social-hbar-row"
            role="listitem"
            data-hbar-platform={item.platform || undefined}
          >
            <span className="omnimux-social-hbar-label" title={item.label}>
              {item.platform && <PlatformBadge platform={item.platform} size={16} shape="rounded" />}
              <span className="omnimux-social-hbar-name">{item.label}</span>
            </span>
            <div className="omnimux-social-hbar-track" aria-hidden="true">
              <div
                className="omnimux-social-hbar-fill"
                style={{ '--hbar-pct': `${pct}%`, '--hbar-color': barColor }}
              />
            </div>
            <span className="omnimux-social-hbar-metrics">
              <span className="omnimux-social-hbar-val">{formatValue(val)}</span>
              {sharePct && <span className="omnimux-social-hbar-share">{sharePct}</span>}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export function SimpleBarChart({
  buckets = [],
  metricKey = 'posts',
  formatValue = formatCompactNumber,
  emptyLabel = '—',
  singlePointNote = null,
}) {
  const wrapRef = useRef(null)
  const [activeIdx, setActiveIdx] = useState(null)
  const width = useContainerWidth(wrapRef, 460)
  const safe = Array.isArray(buckets) ? buckets : []
  const values = safe.map((b) => {
    const num = Number(b?.[metricKey])
    return Number.isFinite(num) ? Math.max(0, num) : 0
  })

  if (safe.length === 0 || values.every((v) => v <= 0)) {
    return (
      <div ref={wrapRef} className="omnimux-social-analytics-chart-wrap">
        <ChartEmptyState icon="bars" label={emptyLabel} />
      </div>
    )
  }

  const height = 168
  const { niceMax, ticks } = computeNiceScale(Math.max(...values, 1), { integerOnly: true })
  const tickStrs = ticks.map((v) => formatAxisTick(v))
  const padLeft = estimatePadLeft(tickStrs, 38, 68)
  const padRight = 16
  const padTop = 26
  const padBottom = 28
  const plotW = Math.max(width - padLeft - padRight, 80)
  const plotH = height - padTop - padBottom
  const { barW, positions } = computeBarGeometry(safe.length, padLeft, plotW)
  const labelEvery = computeLabelStep(safe.length, plotW, 64)
  const showDirectValues = safe.length <= 4
  const activeBucket = activeIdx != null && safe[activeIdx] ? safe[activeIdx] : null
  const activeVal = activeIdx != null ? values[activeIdx] : null

  return (
    <div ref={wrapRef} className="omnimux-social-analytics-chart-wrap" onMouseLeave={() => setActiveIdx(null)}>
      {safe.length > 1 && (
        <div className="omnimux-social-chart-meta-row">
          <span className="omnimux-social-chart-readout" data-chart-readout="bar">
            {activeBucket ? `${activeBucket.label || activeBucket.key}  ${formatValue(activeVal)}` : ''}
          </span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        width={width}
        height={height}
        className="omnimux-social-analytics-chart"
        role="group"
        data-chart-kind="simple-bar"
      >
        {ticks.map((tickVal, idx) => {
          const y = padTop + plotH * (1 - tickVal / niceMax)
          return (
            <g key={`tick:${tickVal}`}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} strokeWidth="1" strokeDasharray="2 3" className="omnimux-social-analytics-svg-bg" />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" className="omnimux-social-analytics-svg-axis">
                {tickStrs[idx]}
              </text>
            </g>
          )
        })}
        {safe.map((bucket, idx) => {
          const val = values[idx]
          const barH = Math.max(val > 0 ? 4 : 0, Math.round((val / niceMax) * plotH))
          const x = positions[idx]
          const y = padTop + plotH - barH
          const isActive = activeIdx === idx
          const showLabel = shouldShowXLabel(idx, safe.length, labelEvery)
          return (
            <g
              key={bucket.key || idx}
              data-bar-idx={idx}
              tabIndex={0}
              role="graphics-symbol"
              aria-label={`${bucket.label || bucket.key}: ${formatValue(val)}`}
              onMouseEnter={() => setActiveIdx(idx)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
            >
              <rect
                x={x - 6}
                y={padTop}
                width={barW + 12}
                height={plotH}
                fill="transparent"
              />
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                rx={Math.min(4, barW / 2)}
                className="omnimux-social-analytics-bar"
                data-active={isActive ? 'true' : undefined}
              >
                <title>{`${bucket.label || bucket.key}: ${formatValue(val)}`}</title>
              </rect>
              {showDirectValues && val > 0 && (
                <text
                  x={x + barW / 2}
                  y={Math.max(14, y - 8)}
                  textAnchor="middle"
                  className="omnimux-social-analytics-svg-value"
                >
                  {formatValue(val)}
                </text>
              )}
              {showLabel && (
                <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="omnimux-social-analytics-svg-axis">
                  {bucket.label || ''}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {safe.length === 1 && singlePointNote && (
        <div className="omnimux-social-chart-footnote" data-chart-footnote="bar">{singlePointNote}</div>
      )}
    </div>
  )
}

export function LineAreaChart({
  series = [],
  labels = [],
  height = 196,
  isPercent = false,
  integerOnly = false,
  formatValue = formatCompactNumber,
  emptyLabel = '—',
  allZeroLabel = null,
  singlePointNote = null,
}) {
  const wrapRef = useRef(null)
  const gradientId = `omx-area-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const [activeIdx, setActiveIdx] = useState(null)
  const width = useContainerWidth(wrapRef, 640)

  const safeSeries = Array.isArray(series)
    ? series.filter((s) => Array.isArray(s?.values) && s.values.some((v) => v != null && v !== '' && Number.isFinite(Number(v))))
    : []
  const dataState = classifyChartDataState({ series: safeSeries, labels })

  if (dataState === 'empty') {
    return (
      <div ref={wrapRef} className="omnimux-social-analytics-chart-wrap">
        <ChartEmptyState icon="trend" label={emptyLabel} />
      </div>
    )
  }

  if (dataState === 'all-zero') {
    return (
      <div ref={wrapRef} className="omnimux-social-analytics-chart-wrap">
        <ChartEmptyState
          icon="trend"
          label={allZeroLabel || emptyLabel}
          hint={labels.length === 1 && singlePointNote ? singlePointNote : null}
        />
      </div>
    )
  }

  const allNums = safeSeries.flatMap((s) => (
    s.values
      .filter((v) => v != null && v !== '' && Number.isFinite(Number(v)))
      .map((v) => Number(v))
  ))
  const rawMax = Math.max(...allNums, 0)
  const { niceMax, ticks } = computeNiceScale(rawMax, {
    isPercent,
    integerOnly: !isPercent && integerOnly,
  })
  const tickStrs = ticks.map((tickVal) => (isPercent ? formatPercentTick(tickVal) : formatAxisTick(tickVal)))
  const isSingle = dataState === 'single'
  const chartHeight = isSingle ? 172 : height
  const padLeft = estimatePadLeft(tickStrs, 46, 84)
  const padRight = 22
  const padTop = isSingle ? 38 : 26
  const padBottom = 28
  const plotW = Math.max(width - padLeft - padRight, 80)
  const plotH = chartHeight - padTop - padBottom
  const count = labels.length
  const xForIndex = (idx) => computePlotX(idx, count, padLeft, plotW)
  const yForVal = (val) => padTop + plotH - Math.min(1, Math.max(0, Number(val) / niceMax)) * plotH
  const labelEvery = computeLabelStep(count, plotW, 68)
  const isSingleSeries = safeSeries.length === 1

  const formatReadoutAt = (idx) => {
    if (idx == null) return ''
    const items = safeSeries
      .map((s) => {
        const raw = s.values[idx]
        if (raw == null || raw === '' || !Number.isFinite(Number(raw))) return null
        return { label: s.label, val: Number(raw) }
      })
      .filter(Boolean)
    const lbl = String(labels[idx] || '')
    if (items.length === 0) return lbl
    const valsText = items
      .map((it) => (safeSeries.length > 1 ? `${it.label} ${formatValue(it.val)}` : formatValue(it.val)))
      .join('  ')
    return lbl ? `${lbl}  ${valsText}` : valsText
  }
  const singleStopStyle = safeSeries[0]?.color ? { '--omnimux-social-stop-color': safeSeries[0].color } : undefined

  return (
    <div
      ref={wrapRef}
      className="omnimux-social-analytics-chart-wrap"
      onMouseLeave={() => setActiveIdx(null)}
    >
      {(safeSeries.length > 1 || !isSingle) && (
        <div className="omnimux-social-chart-meta-row">
          {safeSeries.length > 1 ? (
            <div className="omnimux-social-analytics-legend">
              {safeSeries.map((s) => (
                <span key={s.key || s.label} className="omnimux-social-analytics-legend-item">
                  <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                    <circle cx="5" cy="5" r="4" fill={s.color || 'var(--omnimux-accent-solid, var(--dsw-alias-brand-primary))'} />
                  </svg>
                  <span>{s.label}</span>
                </span>
              ))}
            </div>
          ) : (
            <span />
          )}
          <span className="omnimux-social-chart-readout" data-chart-readout="line">
            {formatReadoutAt(activeIdx)}
          </span>
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${chartHeight}`}
        width={width}
        height={chartHeight}
        className="omnimux-social-analytics-chart"
        role={isSingle ? 'img' : 'group'}
        data-chart-kind="line-area"
        data-chart-state={dataState}
      >
        {isSingleSeries && !isSingle && (
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop
                offset="0%"
                stopOpacity="0.22"
                className="omnimux-social-analytics-svg-stop"
                style={singleStopStyle}
              />
              <stop
                offset="100%"
                stopOpacity="0"
                className="omnimux-social-analytics-svg-stop"
                style={singleStopStyle}
              />
            </linearGradient>
          </defs>
        )}

        {ticks.map((tickVal, idx) => {
          const y = yForVal(tickVal)
          return (
            <g key={`tick:${idx}`}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} strokeWidth="1" strokeDasharray="2 3" className="omnimux-social-analytics-svg-bg" />
              <text x={padLeft - 8} y={y + 4} textAnchor="end" className="omnimux-social-analytics-svg-axis">
                {tickStrs[idx]}
              </text>
            </g>
          )
        })}

        {!isSingle && activeIdx != null && (
          <line
            x1={xForIndex(activeIdx)}
            y1={padTop}
            x2={xForIndex(activeIdx)}
            y2={padTop + plotH}
            strokeWidth="1"
            className="omnimux-social-analytics-svg-guide"
          />
        )}

        {safeSeries.map((s) => {
          const points = []
          s.values.forEach((v, idx) => {
            if (v == null || v === '' || !Number.isFinite(Number(v))) return
            points.push({ idx, x: xForIndex(idx), y: yForVal(v), val: Number(v) })
          })
          const polyD = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ')
          const areaD = points.length >= 2
            ? `${polyD} L ${points[points.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${points[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
            : ''
          const strokeAttr = s.color || undefined

          return (
            <g key={s.key || s.label}>
              {isSingleSeries && !isSingle && areaD && (
                <path
                  d={areaD}
                  fill={`url(#${gradientId})`}
                />
              )}
              {points.length >= 2 && (
                <path
                  d={polyD}
                  fill="none"
                  stroke={strokeAttr}
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={strokeAttr ? undefined : 'omnimux-social-analytics-line'}
                />
              )}
              {points.map((pt) => {
                const singlePt = points.length === 1
                const isActive = activeIdx === pt.idx
                const valueLabel = formatValue(pt.val)
                const pillW = Math.max(52, Math.ceil(valueLabel.length * 7.8 + 16))
                const pillX = Math.max(padLeft, Math.min(width - padRight - pillW, pt.x - pillW / 2))
                const pillY = pt.y - 34 < 4 ? pt.y + 16 : pt.y - 34
                const showSparseLabel = isSingleSeries && !singlePt && points.length <= 4
                const halfLabelW = Math.ceil(valueLabel.length * 3.8)
                const sparseLabelX = Math.max(padLeft + halfLabelW, Math.min(width - padRight - halfLabelW, pt.x))
                return (
                  <g key={`${s.key || s.label}:${pt.idx}`}>
                    {singlePt && isSingleSeries && (
                      <>
                        <line
                          x1={pt.x}
                          y1={pt.y}
                          x2={pt.x}
                          y2={padTop + plotH}
                          strokeWidth="1"
                          className="omnimux-social-analytics-svg-guide"
                        />
                        <circle
                          cx={pt.x}
                          cy={pt.y}
                          r={11}
                          fill={strokeAttr}
                          className="omnimux-social-analytics-svg-halo"
                        />
                      </>
                    )}
                    <circle
                      cx={pt.x}
                      cy={pt.y}
                      r={singlePt && isSingleSeries ? 5 : isActive ? 5 : 3.5}
                      fill={strokeAttr}
                      className={strokeAttr ? 'omnimux-social-analytics-svg-dot-custom' : 'omnimux-social-analytics-svg-dot'}
                    >
                      <title>{`${s.label || ''} ${labels[pt.idx]}: ${valueLabel}`}</title>
                    </circle>
                    {singlePt && isSingleSeries && (
                      <g data-single-value-pill="true">
                        <rect
                          x={pillX}
                          y={pillY}
                          width={pillW}
                          height={22}
                          rx={11}
                          className="omnimux-social-analytics-svg-pill-bg"
                        />
                        <text
                          x={pillX + pillW / 2}
                          y={pillY + 15}
                          textAnchor="middle"
                          className="omnimux-social-analytics-svg-value"
                        >
                          {valueLabel}
                        </text>
                      </g>
                    )}
                    {showSparseLabel && (
                      <text
                        x={sparseLabelX}
                        y={Math.max(14, pt.y - 10)}
                        textAnchor="middle"
                        className="omnimux-social-analytics-svg-value"
                      >
                        {valueLabel}
                      </text>
                    )}
                  </g>
                )
              })}
            </g>
          )
        })}

        {!isSingle && labels.map((_, idx) => {
          const sliceW = count <= 1 ? plotW : plotW / count
          const cx = xForIndex(idx)
          return (
            <rect
              key={`hit:${idx}`}
              x={Math.max(padLeft, cx - sliceW / 2)}
              y={padTop}
              width={sliceW}
              height={plotH}
              fill="transparent"
              tabIndex={0}
              aria-label={formatReadoutAt(idx)}
              onMouseEnter={() => setActiveIdx(idx)}
              onFocus={() => setActiveIdx(idx)}
              onBlur={() => setActiveIdx(null)}
            />
          )
        })}

        {labels.map((lbl, idx) => (
          shouldShowXLabel(idx, count, labelEvery) ? (
            <text key={`${lbl}:${idx}`} x={xForIndex(idx)} y={chartHeight - 8} textAnchor="middle" className="omnimux-social-analytics-svg-axis">
              {lbl}
            </text>
          ) : null
        ))}
      </svg>
      {isSingle && singlePointNote && (
        <div className="omnimux-social-chart-footnote" data-chart-footnote="line">{singlePointNote}</div>
      )}
    </div>
  )
}

export function HeatmapGrid({
  cells = [],
  topSlots = [],
  dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  topSlotsLabel = 'Peak Hours',
  axisHint = '',
  sparseNote = null,
  emptyLabel = '—',
}) {
  const safeCells = Array.isArray(cells) ? cells : []
  const activeCells = safeCells.filter((c) => Number(c?.count || 0) > 0)
  if (safeCells.length === 0 || activeCells.length === 0) {
    return <ChartEmptyState icon="heatmap" label={emptyLabel} />
  }
  const byCoord = new Map(safeCells.map((c) => [`${c.day}:${c.hour}`, c]))
  const hours = Array.from({ length: 24 }, (_, h) => h)

  return (
    <div>
      <div className="omnimux-social-analytics-table-scroll">
        <div className="omnimux-social-analytics-heatmap">
          <div className="omnimux-social-analytics-hm-row" aria-hidden="true">
            <span className="omnimux-social-analytics-hm-day" />
            {hours.map((hour) => (
              <span key={`head:${hour}`} className="omnimux-social-analytics-hm-head">
                {HEATMAP_AXIS_HOURS.has(hour) ? String(hour).padStart(2, '0') : ''}
              </span>
            ))}
          </div>
          {dayLabels.map((dayName, dayIdx) => (
            <div key={dayName} className="omnimux-social-analytics-hm-row">
              <span className="omnimux-social-analytics-hm-day">{dayName}</span>
              {hours.map((hour) => {
                const cell = byCoord.get(`${dayIdx}:${hour}`) || { level: 0, count: 0, engagement: 0 }
                const hh = `${String(hour).padStart(2, '0')}:00`
                return (
                  <div
                    key={`${dayIdx}:${hour}`}
                    className="omnimux-social-analytics-hm-cell"
                    data-level={String(cell.level || 0)}
                    title={`${dayName} ${hh} (${cell.count || 0})`}
                  />
                )
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="omnimux-social-analytics-hm-legend">
        <span>{axisHint}</span>
        <div className="omnimux-social-analytics-hm-scale" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((level) => (
            <span
              key={level}
              className="omnimux-social-analytics-hm-cell omnimux-social-analytics-hm-swatch"
              data-level={String(level)}
            />
          ))}
        </div>
      </div>

      {activeCells.length <= 3 && sparseNote && (
        <div className="omnimux-social-chart-footnote" data-heatmap-sparse="true">
          {sparseNote.replace('{n}', String(activeCells.length))}
        </div>
      )}

      {Array.isArray(topSlots) && topSlots.length > 0 && (
        <div className="omnimux-social-analytics-slots">
          <span className="omnimux-social-subline">{topSlotsLabel}</span>
          <span className="omnimux-social-subline omnimux-social-table-num">
            {topSlots
              .map((slot) => `${dayLabels[slot.day] || slot.day} ${String(slot.hour).padStart(2, '0')}:00`)
              .join('  ')}
          </span>
        </div>
      )}
    </div>
  )
}
