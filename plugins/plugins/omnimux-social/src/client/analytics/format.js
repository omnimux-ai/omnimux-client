/**
 * Honest formatters for local social analytics metrics.
 * Missing or uncaptured metrics render as '—', while real zeros render as '0'.
 */

export function formatCompactNumber(value) {
  if (value === null || value === undefined || value === '') return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  const abs = Math.abs(n)
  const sign = n < 0 ? '-' : ''
  if (abs >= 1_000_000_000) return `${sign}${(abs / 1_000_000_000).toFixed(1)}B`
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`
  return `${Math.trunc(n)}`
}

export function formatPercent(ratio) {
  if (ratio === null || ratio === undefined || valueIsBlank(ratio)) return '—'
  const n = Number(ratio)
  if (!Number.isFinite(n)) return '—'
  return `${(n * 100).toFixed(2)}%`
}

function valueIsBlank(v) {
  return typeof v === 'string' && v.trim() === ''
}

export function formatSignedNumber(value) {
  if (value === null || value === undefined || valueIsBlank(value)) return '—'
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  if (n > 0) return `+${formatCompactNumber(n)}`
  return formatCompactNumber(n)
}

export function formatDateTime(iso) {
  if (!iso) return '—'
  const ms = typeof iso === 'number' ? iso : Date.parse(String(iso))
  if (!Number.isFinite(ms)) return '—'
  const d = new Date(ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}-${m}-${day} ${hh}:${mm}`
}

export function formatRelativeSync(iso, t, nowMs = Date.now()) {
  if (!iso) return t('anaNeverSynced')
  const ms = typeof iso === 'number'
    ? iso
    : (/^\d+$/.test(String(iso).trim()) ? Number(String(iso).trim()) : Date.parse(String(iso)))
  if (!Number.isFinite(ms)) return t('anaNeverSynced')
  const mins = Math.max(0, Math.round((nowMs - ms) / 60_000))
  if (mins < 1) return t('anaLastSyncedJustNow')
  if (mins < 60) return t('anaLastSyncedMins').replace('{n}', String(mins))
  return formatDateTime(ms)
}

export function formatAxisTick(value) {
  if (value === null || value === undefined) return '0'
  const n = Number(value)
  if (!Number.isFinite(n)) return '0'
  if (Math.abs(n) >= 1000 || Math.abs(n - Math.round(n)) < 1e-4) {
    return formatCompactNumber(Math.round(n))
  }
  return n.toFixed(1)
}
