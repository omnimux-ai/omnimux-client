/** Shared input identity: browser and server compare the same saved content. */
function stable(value) {
  if (Array.isArray(value)) return value.map(stable)
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]))
  return value
}

/** A content version marker, not an authorization token or cryptographic proof. */
export function sourceFingerprint(value) {
  const input = typeof value === 'string' ? value : JSON.stringify(stable(value))
  let hash = 14695981039346656037n
  for (const char of input) {
    hash ^= BigInt(char.codePointAt(0))
    hash = BigInt.asUintN(64, hash * 1099511628211n)
  }
  return hash.toString(16).padStart(16, '0')
}

/** Normalize legacy photo keys with the existing gallery URL rules. */
function legacyImageUrl(value) {
  if (typeof value !== 'string' || !value || value.includes('..')) return ''
  if (/^[a-z][a-z\d+.-]*:/i.test(value)) return /^https?:\/\//i.test(value) ? value : ''
  if (value.startsWith('/omnimux/inspiration/local/media/') || value.startsWith('/omnimux/inspiration/media/')) return value
  if (value.startsWith('/api/inspiration/v1/media/')) return `/omnimux/inspiration/media/${value.slice('/api/inspiration/v1/media/'.length)}`
  return `/omnimux/inspiration/media/${value.replace(/^\/+/, '')}`
}

const IMAGE_MEDIA_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|bmp|svg|heic|heif)(?:[?#].*)?$/i

/** Reject empty segments, traversal segments, backslashes, or malformed percent-encoding. */
function isSafeRelativeMediaPath(rel) {
  if (!rel || rel.startsWith('/') || /[\u0000-\u001f\u007f\\]/.test(rel)) return false
  const cleanPath = rel.split(/[?#]/)[0]
  if (!cleanPath || cleanPath.endsWith('/')) return false
  const segments = cleanPath.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return false
  try {
    const decoded = decodeURIComponent(cleanPath)
    if (/[\u0000-\u001f\u007f\\]/.test(decoded)) return false
    if (decoded.split('/').some((segment) => !segment || segment === '.' || segment === '..')) return false
  } catch {
    return false
  }
  return true
}

/** Normalize cloud catalog video media_keys while rejecting image assets and unsafe paths. */
export function normalizeLegacyVideoKeyUrl(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (
    !trimmed
    || /[\u0000-\u001f\u007f\\]/.test(trimmed)
    || trimmed.includes('..')
    || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(trimmed)
  ) {
    return ''
  }
  if (IMAGE_MEDIA_EXT_RE.test(trimmed)) return ''
  if (/^[a-z][a-z\d+.-]*:/i.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) return ''
    try {
      const parsed = new URL(trimmed)
      const decodedPath = decodeURIComponent(parsed.pathname || '')
      if (/[\u0000-\u001f\u007f\\]/.test(decodedPath)) return ''
      if (decodedPath.split('/').some((segment) => segment === '.' || segment === '..')) return ''
    } catch {
      return ''
    }
    return trimmed
  }
  const localPrefix = '/omnimux/inspiration/local/media/'
  const cloudPrefix = '/omnimux/inspiration/media/'
  const apiPrefix = '/api/inspiration/v1/media/'
  if (trimmed.startsWith(localPrefix)) {
    return isSafeRelativeMediaPath(trimmed.slice(localPrefix.length)) ? trimmed : ''
  }
  if (trimmed.startsWith(cloudPrefix)) {
    return isSafeRelativeMediaPath(trimmed.slice(cloudPrefix.length)) ? trimmed : ''
  }
  if (trimmed.startsWith(apiPrefix)) {
    const rel = trimmed.slice(apiPrefix.length)
    return isSafeRelativeMediaPath(rel) ? `${cloudPrefix}${rel}` : ''
  }
  if (trimmed.startsWith('/')) return ''
  return isSafeRelativeMediaPath(trimmed) ? `${cloudPrefix}${trimmed}` : ''
}

/** Whether a legacy `deconstruction` or cloud `analysis` payload carries renderable breakdown content. */
export function hasRenderableLegacyAnalysis(value) {
  if (typeof value === 'string') return value.trim().length > 0
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const textFields = [
    value.summary,
    value.hook_highlight,
    value.hook,
    value['3s_hook'],
    value.target_goal,
    value.goal,
    value.narrative_strategy,
    value.narrative,
    value.visual_breakdown,
    value.breakdown,
    value.content_breakdown,
    value.replication_action,
    value.replication_guide,
    value.markdown,
    value.raw_markdown,
  ]
  if (textFields.some((entry) => typeof entry === 'string' && entry.trim().length > 0)) return true
  if (Array.isArray(value.sections) && value.sections.some((row) => (
    row && typeof row === 'object'
    && [row.title, row.analysis, row.quote].some((s) => typeof s === 'string' && s.trim().length > 0)
  ))) return true
  if (Array.isArray(value.shots) && value.shots.length > 0) return true
  if (Array.isArray(value.segments) && value.segments.some((row) => (
    row && typeof row === 'object' && typeof row.text === 'string' && row.text.trim().length > 0
  ))) return true
  return false
}

/** Typed posts keep original indexes; legacy rows follow their photo or video shape. */
export function analysisMediaItems(item) {
  if (Array.isArray(item?.media_items) && item.media_items.length) return item.media_items
  const urls = Array.isArray(item?.media_urls) ? item.media_urls : []
  const isImage = item?.type !== 'video' && (['image', 'photo', 'gallery'].includes(String(item?.type || ''))
    || ['photo', 'gallery'].includes(String(item?.content_shape || '')) || item?.media_kind === 'image')
  if (isImage) {
    const photos = urls.map(legacyImageUrl).filter(Boolean)
    if (photos.length) return [...new Set(photos)].map((url) => ({ type: 'image', url }))
    // Cloud catalogue rows carry their gallery under `media_keys` (an ordered
    // slide list) with no media_items/media_urls; dropping it left carousel
    // posts showing only the cover. Source order is the carousel order.
    const keys = Array.isArray(item?.media_keys) ? item.media_keys.map(legacyImageUrl).filter(Boolean) : []
    if (keys.length) return [...new Set(keys)].map((url) => ({ type: 'image', url }))
    const cover = legacyImageUrl(item.cover_key ?? item.cover_url)
    return [...new Set([cover].filter(Boolean))].map((url) => ({ type: 'image', url }))
  }
  if (['text', 'link'].includes(String(item?.type || '')) || item?.content_shape === 'text') return []
  const videos = urls.filter((url) => typeof url === 'string' && (/^https?:\/\//i.test(url)
    || url.startsWith('/omnimux/inspiration/local/media/') || url.startsWith('/omnimux/inspiration/media/')))
  if (videos.length) return videos.map((url) => ({ type: 'video', url }))
  const videoKeys = Array.isArray(item?.media_keys)
    ? item.media_keys.map(normalizeLegacyVideoKeyUrl).filter(Boolean)
    : []
  if (videoKeys.length) return [...new Set(videoKeys)].map((url) => ({ type: 'video', url }))
  if (item?.local_paths?.video) {
    const name = String(item.local_paths.video).split(/[\\/]/).pop()
    return [{ type: 'video', url: `/omnimux/inspiration/local/media/videos/${name}` }]
  }
  return []
}

/** Same target and directions produce the same identity on the browser and server. */
export function analysisInputFingerprint(item, target) {
  const all = analysisMediaItems(item)
  const media = target.scope === 'body' ? [] : target.scope === 'media' ? [all[target.media_index] || null] : all
  return sourceFingerprint({
    scope: target.scope,
    media_index: target.scope === 'media' ? target.media_index : null,
    directions: [...new Set(target.directions || ['content', 'expression', 'creative'])],
    title: item.title || '',
    body: item.content || '',
    media: media.map((entry) => entry ? { type: entry.type, url: entry.url } : null),
    context: target.scope === 'post' ? { quoted: item.quoted || null, thread_items: item.thread_items || [] } : null,
  })
}
