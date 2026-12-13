/**
 * 灵感库单条数据规范化与媒体地址重写纯函数（@omnimux/client-shared 共享叶）。
 * 零外部依赖，供 omnimux / omnimux-assets / omnimux-inspiration 共用。
 */

/**
 * Host-rewritten media path for img src.
 * @param {unknown} url
 */
export function hostMediaSrc(url) {
  if (typeof url !== 'string' || url === '') return ''
  if (url.includes('..')) return ''
  if (/^https?:\/\//i.test(url)) return url
  if (url.startsWith('/omnimux/inspiration/local/media/')) return url
  if (url.startsWith('/omnimux/inspiration/media/')) return url
  if (url.startsWith('/api/inspiration/v1/media/')) {
    return `/omnimux/inspiration/media/${url.slice('/api/inspiration/v1/media/'.length)}`
  }
  return `/omnimux/inspiration/media/${url.replace(/^\/+/, '')}`
}

/**
 * @param {unknown} row
 */
export function pickCoverSrc(row) {
  if (!row || typeof row !== 'object') return ''
  const rec = /** @type {Record<string, unknown>} */ (row)
  return hostMediaSrc(rec.cover_key ?? rec.cover_url ?? rec.cover)
}

/**
 * @param {unknown} row
 */
export function pickVideoSrc(row) {
  if (!row || typeof row !== 'object') return ''
  const rec = /** @type {Record<string, unknown>} */ (row)
  const first = Array.isArray(rec.media_urls)
    ? rec.media_urls.find((url) => typeof url === 'string' && url)
    : (typeof rec.media_url === 'string' ? rec.media_url : '')
  if (!first) return ''
  return hostMediaSrc(first)
}

/**
 * @param {unknown} row
 * @param {boolean} [isLocal]
 */
export function mapInspirationRow(row, isLocal = false) {
  if (!row || typeof row !== 'object') return null
  const rec = /** @type {Record<string, any>} */ (row)
  const id = rec.id == null ? '' : String(rec.id)
  if (!id) return null
  const video = pickVideoSrc(rec)
  const title = String(rec.title || rec.name || id)
  return {
    id,
    title,
    name: title,
    previewUrl: pickCoverSrc(rec) || video,
    kind: video ? 'video' : 'image',
    is_local: Boolean(isLocal || rec.is_local),
    category: String(rec.category || ''),
    platform: String(rec.platform || ''),
    source: rec,
  }
}
