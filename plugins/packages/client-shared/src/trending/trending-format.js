/**
 * Pure formatting, bucket definitions, and stateless filter helpers for Trending videos.
 */

export const TRENDING_DATA_VERSION = 3

/** 播放量档位（含下界，单位：次）。 */
export const TRENDING_VIEW_BUCKETS = [
  { value: '', labelKey: 'trending.views.all' },
  { value: '100000', labelKey: 'trending.views.100k' },
  { value: '1000000', labelKey: 'trending.views.1m' },
  { value: '5000000', labelKey: 'trending.views.5m' },
  { value: '10000000', labelKey: 'trending.views.10m' },
]

/** 互动率档位（含下界，单位：百分比）。 */
export const TRENDING_ENGAGEMENT_BUCKETS = [
  { value: '', labelKey: 'trending.engagement.all' },
  { value: '0.5', labelKey: 'trending.engagement.0_5' },
  { value: '1', labelKey: 'trending.engagement.1' },
  { value: '2', labelKey: 'trending.engagement.2' },
]

/** 统计时间窗档位（按入库行的发布时间距今）。 */
export const TRENDING_RANGES = [
  { value: '', labelKey: 'trending.range.all' },
  { value: '7', labelKey: 'trending.range.d7' },
  { value: '30', labelKey: 'trending.range.d30' },
  { value: '90', labelKey: 'trending.range.d90' },
]

/** 排序档位。 */
export const TRENDING_SORTS = [
  { value: 'recommend', labelKey: 'trending.sort.recommend' },
  { value: 'views', labelKey: 'trending.sort.views' },
  { value: 'engagement', labelKey: 'trending.sort.engagement' },
]

/** 筛选默认态：所有阈值档留空，排序默认推荐。 */
export function defaultTrendingFilters() {
  return {
    region: '',
    industry: '',
    views: '',
    engagement: '',
    range: '',
    sort: 'recommend',
  }
}

const COMPACT_UNITS = [
  { threshold: 1_000_000_000_000, divisor: 1_000_000_000_000, unit: 'T' },
  { threshold: 1_000_000_000, divisor: 1_000_000_000, unit: 'B' },
  { threshold: 1_000_000, divisor: 1_000_000, unit: 'M' },
  { threshold: 1_000, divisor: 1_000, unit: 'K' },
]

function scaleToUnit(n) {
  let index = COMPACT_UNITS.findIndex((entry) => n >= entry.threshold)
  if (index < 0) return { value: n, unit: '' }

  let scaled = n / COMPACT_UNITS[index].divisor
  if (Math.round(scaled) >= 1000 && index > 0) {
    index -= 1
    scaled = n / COMPACT_UNITS[index].divisor
  }
  return { value: scaled, unit: COMPACT_UNITS[index].unit }
}

function trimZero(n) {
  const fixed = n >= 1000 ? String(Math.round(n)) : n.toFixed(n >= 100 ? 1 : 2)
  return fixed.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
}

function toLowerBound(raw) {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : 0
}

/** 紧凑计数格式化：14520000 → 14.52M。 */
export function formatCompactNumber(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  const scaled = scaleToUnit(n)
  return `${trimZero(scaled.value)}${scaled.unit}`
}

/** 互动率读数：7.4 → "7.4%"，8 → "8%"。 */
export function formatEngagementPercent(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0%'
  return `${Number(n.toFixed(1))}%`
}

/** 按筛选条件过滤。只过滤：地区 / 类目 / 播放量下界 / 互动率下界 / 时间窗上限。 */
export function filterTrendingVideos(items, filters) {
  const list = Array.isArray(items) ? items : []
  const f = filters && typeof filters === 'object' ? filters : {}
  const minViews = toLowerBound(f.views)
  const minEngagement = toLowerBound(f.engagement)
  const maxDays = toLowerBound(f.range)

  return list.filter((item) => {
    if (!item) return false
    if (f.region && item.region !== f.region) return false
    if (f.industry && item.industry !== f.industry) return false
    if (minViews && !(Number(item.views) >= minViews)) return false
    if (minEngagement && !(Number(item.engagement) >= minEngagement)) return false
    if (maxDays) {
      const days = typeof item.days === 'number' && Number.isFinite(item.days) ? item.days : null
      if (days === null || days > maxDays) return false
    }
    return true
  })
}

export const TRENDING_ACCENT_COUNT = 4

/** 由 id 派生的稳定强调色档（0..3）。 */
export function accentIndex(id) {
  const raw = String(id || '')
  let hash = 0
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) % 100000
  }
  return hash % TRENDING_ACCENT_COUNT
}
