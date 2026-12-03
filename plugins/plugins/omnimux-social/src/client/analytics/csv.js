import { formatCompactNumber, formatDateTime, formatPercent } from './format.js'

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

const DEFAULT_POST_COLUMNS = [
  ['title', 'Title', (r) => r.title || r.itemId],
  ['platformLabel', 'Platform', (r) => r.platformLabel || r.platform],
  ['handle', 'Account', (r) => r.handle],
  ['views', 'Views', (r) => (r.views != null ? Math.trunc(r.views) : '—')],
  ['likes', 'Likes', (r) => (r.likes != null ? Math.trunc(r.likes) : '—')],
  ['comments', 'Comments', (r) => (r.comments != null ? Math.trunc(r.comments) : '—')],
  ['shares', 'Shares', (r) => (r.shares != null ? Math.trunc(r.shares) : '—')],
  ['collects', 'Collects', (r) => (r.collects != null ? Math.trunc(r.collects) : '—')],
  ['er', 'ER', (r) => formatPercent(r.er)],
  ['publishedAt', 'Published', (r) => formatDateTime(r.publishedAt || r.publishedAtMs)],
]

export function buildTopPostsCsv(rows = [], columns = DEFAULT_POST_COLUMNS) {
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

export function buildAnalyticsCsv(dashboard) {
  const platforms = Array.isArray(dashboard?.platformBreakdown) ? dashboard.platformBreakdown : []
  const posts = Array.isArray(dashboard?.topPosts) ? dashboard.topPosts : []
  const platformCols = [
    ['label', 'Platform', (r) => r.label || r.platform],
    ['accountsCount', 'Accounts', (r) => r.accountsCount ?? 0],
    ['followersCount', 'Followers', (r) => (r.followersCount != null ? Math.trunc(r.followersCount) : '—')],
    ['postsCount', 'Posts', (r) => r.postsCount ?? 0],
    ['views', 'Views', (r) => formatCompactNumber(r.views)],
    ['likes', 'Likes', (r) => formatCompactNumber(r.likes)],
    ['comments', 'Comments', (r) => formatCompactNumber(r.comments)],
    ['shares', 'Shares', (r) => formatCompactNumber(r.shares)],
    ['collects', 'Collects', (r) => formatCompactNumber(r.collects)],
    ['er', 'ER', (r) => formatPercent(r.er)],
  ]
  const pHeader = platformCols.map(([, label]) => sanitizeCsvCell(label)).join(',')
  const pBody = platforms.map((row) => platformCols.map(([, , get]) => sanitizeCsvCell(get(row))).join(','))
  const postsCsv = buildTopPostsCsv(posts).replace(/^\uFEFF/, '')
  return `\uFEFF# Platform Breakdown\n${[pHeader, ...pBody].join('\n')}\n\n# Top Posts\n${postsCsv}`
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
