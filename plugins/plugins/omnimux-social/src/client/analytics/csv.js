import { formatDateTime } from './format.js'
import { sortRows } from './sort.js'

const FORMULA_START_RE = /^[\t\r ]*[=+\-@]|^[\t\r]/

export function sanitizeCsvCell(raw) {
  if (raw === null || raw === undefined) return '—'
  const text = String(raw)
  const safe = FORMULA_START_RE.test(text) ? `'${text}` : text
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`
  }
  return safe
}

function formatRawInt(value) {
  if (value === null || value === undefined || value === '') return ''
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  return String(Math.round(n))
}

function formatRawFloat(value) {
  if (value === null || value === undefined || value === '') return ''
  const n = Number(value)
  if (!Number.isFinite(n)) return ''
  return String(Number(n.toFixed(6)))
}

const METRIC_COLUMNS = [
  ['views', 'Views', (r) => formatRawInt(r.views)],
  ['likes', 'Likes', (r) => formatRawInt(r.likes)],
  ['comments', 'Comments', (r) => formatRawInt(r.comments)],
  ['shares', 'Shares', (r) => formatRawInt(r.shares)],
  ['collects', 'Collects', (r) => formatRawInt(r.collects)],
  ['er', 'ER', (r) => formatRawFloat(r.er)],
]

const DEFAULT_POST_COLUMNS = [
  ['title', 'Title', (r) => r.title || r.itemId || ''],
  ['platformLabel', 'Platform', (r) => r.platformLabel || r.platform || ''],
  ['handle', 'Account', (r) => r.handle || ''],
  ...METRIC_COLUMNS,
  ['publishedAt', 'Published', (r) => {
    const val = formatDateTime(r.publishedAt || r.publishedAtMs)
    return val === '—' ? '' : val
  }],
]

const PLATFORM_BREAKDOWN_COLUMNS = [
  ['label', 'Platform', (r) => r.label || r.platform || ''],
  ['accountsCount', 'Accounts', (r) => formatRawInt(r.accountsCount ?? 0)],
  ['followersCount', 'Followers', (r) => formatRawInt(r.followersCount)],
  ['postsCount', 'Posts', (r) => formatRawInt(r.postsCount ?? 0)],
  ...METRIC_COLUMNS,
]

function buildTableCsv(rows = [], columns = DEFAULT_POST_COLUMNS) {
  const safeRows = Array.isArray(rows) ? rows : []
  const header = columns.map(([, label]) => sanitizeCsvCell(label)).join(',')
  const lines = safeRows.map((row) => columns
    .map(([key, , getter]) => {
      const val = typeof getter === 'function' ? getter(row) : row?.[key]
      return sanitizeCsvCell(val)
    })
    .join(','))
  return `\uFEFF${[header, ...lines].join('\n')}\n`
}

export function buildTopPostsCsv(rows = [], columns = DEFAULT_POST_COLUMNS) {
  return buildTableCsv(rows, columns)
}

const WORK_HISTORY_COLUMNS = [
  ['at', 'CollectedAt', (r) => r.at || ''],
  ['date', 'Date', (r) => r.date || ''],
  ['views', 'Views', (r) => formatRawInt(r.views)],
  ['likes', 'Likes', (r) => formatRawInt(r.likes)],
  ['comments', 'Comments', (r) => formatRawInt(r.comments)],
  ['shares', 'Shares', (r) => formatRawInt(r.shares)],
  ['collects', 'Collects', (r) => formatRawInt(r.collects)],
  ['title', 'Title', (r) => r.title || ''],
]

export function buildWorkHistoryCsv(work, history = []) {
  const safeWork = work || {}
  const rows = (Array.isArray(history) ? history : []).map((point) => ({
    at: point?.at || '',
    date: point?.date || '',
    views: point?.views ?? null,
    likes: point?.likes ?? null,
    comments: point?.comments ?? null,
    shares: point?.shares ?? null,
    collects: point?.collects ?? null,
    title: safeWork.title || safeWork.itemId || '',
  }))
  return buildTableCsv(rows, WORK_HISTORY_COLUMNS)
}

export function buildAnalyticsCsv(dashboard, { sortedPosts, sortKey, sortDir = 'desc' } = {}) {
  const rawPosts = Array.isArray(dashboard?.topPosts) ? dashboard.topPosts : []
  const posts = Array.isArray(sortedPosts)
    ? sortedPosts
    : (sortKey ? sortRows(rawPosts, { key: sortKey, dir: sortDir }) : rawPosts)
  if (posts.length > 0) {
    return buildTableCsv(posts, DEFAULT_POST_COLUMNS)
  }
  const platforms = Array.isArray(dashboard?.platformBreakdown) ? dashboard.platformBreakdown : []
  if (platforms.length > 0) {
    return buildTableCsv(platforms, PLATFORM_BREAKDOWN_COLUMNS)
  }
  return buildTableCsv([], DEFAULT_POST_COLUMNS)
}

export function downloadCsv(csvText, filename = 'social-analytics.csv') {
  if (typeof document === 'undefined') return
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}
