export const SOCIAL_CONNECT_ACTION = 'omnimux_social_connect_plan'

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate a browser-safe social account avatar URL (`https://` or exact same-origin account avatar path).
 * @param {unknown} value
 * @param {string} id
 * @returns {string}
 */
export function safeAvatarUrl(value, id) {
  if (typeof value !== 'string' || !id) return ''
  const trimmed = value.trim()
  if (!trimmed || /[\u0000-\u001f\u007f]/.test(trimmed)) return ''
  if (/^https:\/\//i.test(trimmed)) {
    if (trimmed.length > 2048 || /\s/.test(trimmed)) return ''
    try {
      const parsed = new URL(trimmed)
      return parsed.protocol === 'https:' ? trimmed : ''
    } catch {
      return ''
    }
  }
  const expected = `/omnimux/accounts/${encodeURIComponent(id)}/avatar`
  return trimmed === expected ? trimmed : ''
}

/**
 * Browser-safe validator mirroring the Host `omnimux_social_connect_plan` schema.
 * @param {unknown} raw
 */
export function parseSocialConnectDetails(raw) {
  if (!isPlainObject(raw)) return null
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  if (provider !== 'tiktok_direct' && provider !== 'zernio') return null
  if (!Array.isArray(raw.platforms) || raw.platforms.length === 0 || raw.platforms.length > 10) return null
  const platforms = []
  const seen = new Set()
  for (const entry of raw.platforms) {
    const plat = typeof entry === 'string' ? entry.trim().toLowerCase() : ''
    if (!plat || !/^[a-z0-9_-]+$/.test(plat)) return null
    if (provider === 'tiktok_direct' && plat !== 'tiktok') return null
    if (!seen.has(plat)) {
      seen.add(plat)
      platforms.push(plat)
    }
  }
  const accounts = Array.isArray(raw.accounts)
    ? raw.accounts
        .filter((row) => isPlainObject(row) && typeof row.id === 'string' && row.id.trim() && typeof row.platform === 'string')
        .map((row) => {
          const id = row.id.trim()
          return {
            id,
            platform: row.platform.trim().toLowerCase(),
            status: typeof row.status === 'string' ? row.status.trim().toLowerCase() : 'active',
            display_name: typeof row.display_name === 'string' ? row.display_name : '',
            username: typeof row.username === 'string' ? row.username : '',
            name: typeof row.name === 'string' ? row.name : '',
            avatar_url: safeAvatarUrl(row.avatar_url, id),
          }
        })
    : []
  return {
    provider,
    platforms,
    purpose: typeof raw.purpose === 'string' ? raw.purpose.trim() : '',
    accounts,
  }
}
