import { Badge } from 'dsh-ui-kit'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { formatAxisTick, formatCompactNumber } from './format.js'

const SOLID_PLATFORM_COLOR_TOKENS = {
  tiktok: 'var(--dsw-alias-brand-primary)',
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

function computeNiceMax(maxValue) {
  if (!Number.isFinite(maxValue) || maxValue <= 0) return 1
  const power = 10 ** Math.floor(Math.log10(maxValue))
  const scaled = maxValue / power
  const factor = scaled <= 1 ? 1 : scaled <= 2 ? 2 : scaled <= 5 ? 5 : 10
  return factor * power
}

export function HorizontalBarChart({ items = [], formatValue = formatCompactNumber, emptyLabel = '—' }) {
  const safe = Array.isArray(items) ? items.filter((item) => item && item.value != null && item.value > 0) : []
  if (safe.length === 0) {
    return <div className="omnimux-social-subline">{emptyLabel}</div>
  }
  const rowH = 26
  const topPad = 8
  const leftW = 86
  const rightW = 54
  const width = 420
  const plotW = width - leftW - rightW
  const height = topPad * 2 + safe.length * rowH
  const maxVal = Math.max(...safe.map((item) => Number(item.value) || 0), 1)

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="omnimux-social-analytics-chart" role="img">
      {safe.map((item, idx) => {
        const y = topPad + idx * rowH
        const val = Number(item.value) || 0
        const barW = Math.max(4, Math.round((val / maxVal) * plotW))
        const barColor = item.platform ? resolveChartPlatformColor(item.platform) : null
        return (
          <g key={item.platform || item.label || idx} transform={`translate(0, ${y})`}>
            <text x={leftW - 8} y={15} textAnchor="end" className="omnimux-social-analytics-svg-axis">
              {item.label}
            </text>
            <rect
              x={leftW}
              y={5}
              width={barW}
              height={14}
              rx={3}
              fill={barColor || undefined}
              className={barColor ? undefined : 'omnimux-social-analytics-bar'}
            />
            <text x={leftW + barW + 6} y={15} textAnchor="start" className="omnimux-social-analytics-svg-axis">
              {formatValue(val)}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

export function SimpleBarChart({ buckets = [], metricKey = 'posts', formatValue = formatCompactNumber, emptyLabel = '—' }) {
  const safe = Array.isArray(buckets) ? buckets : []
  const values = safe.map((b) => Number(b?.[metricKey]) || 0)
  if (safe.length === 0 || values.every((v) => v <= 0)) {
    return <div className="omnimux-social-subline">{emptyLabel}</div>
  }
  const width = 520
  const height = 160
  const padLeft = 42
  const padRight = 14
  const padTop = 14
  const padBottom = 26
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom
  const nice = computeNiceMax(Math.max(...values, 1))
  const step = plotW / safe.length
  const barW = Math.max(6, Math.min(28, step * 0.56))
  const ticks = [0, 0.5, 1]
  const labelEvery = Math.max(1, Math.ceil(safe.length / 7))

  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="omnimux-social-analytics-chart" role="img">
      {ticks.map((frac) => {
        const y = padTop + plotH * (1 - frac)
        return (
          <g key={frac}>
            <line x1={padLeft} y1={y} x2={width - padRight} y2={y} strokeWidth="1" strokeDasharray="2 3" className="omnimux-social-analytics-svg-bg" />
            <text x={padLeft - 6} y={y + 3} textAnchor="end" className="omnimux-social-analytics-svg-axis">
              {formatAxisTick(nice * frac)}
            </text>
          </g>
        )
      })}
      {safe.map((bucket, idx) => {
        const val = Number(bucket?.[metricKey]) || 0
        const barH = Math.max(val > 0 ? 3 : 0, Math.round((val / nice) * plotH))
        const x = padLeft + idx * step + (step - barW) / 2
        const y = padTop + plotH - barH
        return (
          <g key={bucket.key || idx}>
            <rect x={x} y={y} width={barW} height={barH} rx={3} className="omnimux-social-analytics-bar">
              <title>{`${bucket.label || bucket.key}: ${formatValue(val)}`}</title>
            </rect>
            {idx % labelEvery === 0 && (
              <text x={x + barW / 2} y={height - 8} textAnchor="middle" className="omnimux-social-analytics-svg-axis">
                {bucket.label || ''}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

export function LineAreaChart({
  series = [],
  labels = [],
  height = 180,
  isPercent = false,
  formatValue = formatCompactNumber,
  emptyLabel = '—',
}) {
  const safeSeries = Array.isArray(series)
    ? series.filter((s) => Array.isArray(s?.values) && s.values.some((v) => v != null && Number.isFinite(Number(v))))
    : []
  if (safeSeries.length === 0 || !Array.isArray(labels) || labels.length === 0) {
    return <div className="omnimux-social-subline">{emptyLabel}</div>
  }

  const allNums = safeSeries.flatMap((s) => s.values.filter((v) => v != null && Number.isFinite(Number(v))).map((v) => Number(v)))
  const rawMax = Math.max(...allNums, isPercent ? 0.01 : 1)
  const niceMax = isPercent ? Math.min(1, Math.max(0.05, Math.ceil(rawMax * 100) / 100)) : computeNiceMax(rawMax)

  const width = 560
  const padLeft = 46
  const padRight = 16
  const padTop = 16
  const padBottom = 26
  const plotW = width - padLeft - padRight
  const plotH = height - padTop - padBottom
  const count = labels.length
  const xForIndex = (idx) => (count <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (count - 1)) * plotW)
  const yForVal = (val) => padTop + plotH - Math.min(1, Math.max(0, Number(val) / niceMax)) * plotH
  const ticks = [0, 0.5, 1]
  const labelEvery = Math.max(1, Math.ceil(count / 7))

  return (
    <div className="omnimux-social-analytics-chart-wrap">
      {safeSeries.length > 1 && (
        <div className="omnimux-social-analytics-legend">
          {safeSeries.map((s) => (
            <span key={s.key || s.label} className="omnimux-social-analytics-legend-item">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <circle cx="5" cy="5" r="4" fill={s.color || 'currentColor'} />
              </svg>
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      )}
      <svg viewBox={`0 0 ${width} ${height}`} className="omnimux-social-analytics-chart" role="img">
        {ticks.map((frac) => {
          const y = padTop + plotH * (1 - frac)
          const tickVal = niceMax * frac
          const text = isPercent ? `${Math.round(tickVal * 100)}%` : formatAxisTick(tickVal)
          return (
            <g key={frac}>
              <line x1={padLeft} y1={y} x2={width - padRight} y2={y} strokeWidth="1" strokeDasharray="2 3" className="omnimux-social-analytics-svg-bg" />
              <text x={padLeft - 6} y={y + 3} textAnchor="end" className="omnimux-social-analytics-svg-axis">
                {text}
              </text>
            </g>
          )
        })}

        {safeSeries.map((s) => {
          const points = []
          s.values.forEach((v, idx) => {
            if (v == null || !Number.isFinite(Number(v))) return
            points.push({ idx, x: xForIndex(idx), y: yForVal(v), val: Number(v) })
          })
          const polyD = points.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ')
          const strokeAttr = s.color || undefined
          return (
            <g key={s.key || s.label}>
              {points.length >= 2 && (
                <path
                  d={polyD}
                  fill="none"
                  stroke={strokeAttr}
                  strokeWidth="2.25"
                  className={strokeAttr ? undefined : 'omnimux-social-analytics-line'}
                />
              )}
              {points.map((pt) => (
                <circle
                  key={`${s.key || s.label}:${pt.idx}`}
                  cx={pt.x}
                  cy={pt.y}
                  r={points.length === 1 ? 4.5 : 3}
                  fill={strokeAttr}
                  className={strokeAttr ? undefined : 'omnimux-social-analytics-bar'}
                >
                  <title>{`${s.label || ''} ${labels[pt.idx]}: ${formatValue(pt.val)}`}</title>
                </circle>
              ))}
            </g>
          )
        })}

        {labels.map((lbl, idx) => (
          idx % labelEvery === 0 ? (
            <text key={`${lbl}:${idx}`} x={xForIndex(idx)} y={height - 8} textAnchor="middle" className="omnimux-social-analytics-svg-axis">
              {lbl}
            </text>
          ) : null
        ))}
      </svg>
    </div>
  )
}

export function HeatmapGrid({
  cells = [],
  topSlots = [],
  dayLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  topSlotsLabel = 'Peak Hours',
  axisHint = '',
  emptyLabel = '—',
}) {
  const safeCells = Array.isArray(cells) ? cells : []
  if (safeCells.length === 0) {
    return <div className="omnimux-social-subline">{emptyLabel}</div>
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

      {Array.isArray(topSlots) && topSlots.length > 0 && (
        <div className="omnimux-social-analytics-slots">
          <span className="omnimux-social-subline">{topSlotsLabel}</span>
          {topSlots.map((slot) => (
            <Badge key={`${slot.day}:${slot.hour}`} variant="info">
              {`${dayLabels[slot.day] || slot.day} ${String(slot.hour).padStart(2, '0')}:00`}
            </Badge>
          ))}
        </div>
      )}
    </div>
  )
}
