/**
 * Shared pure product material format classification helpers.
 * Browser-safe: zero Node.js imports so backend and client share one SSOT.
 */

export const IMAGE_EXT = Object.freeze(new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif', '.heic', '.tiff',
]))

export const VIDEO_EXT = Object.freeze(new Set([
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v', '.flv',
]))

export const AUDIO_EXT = Object.freeze(new Set([
  '.mp3', '.wav', '.aac', '.flac', '.ogg', '.opus', '.m4a', '.aiff', '.wma',
]))

export const TEXT_EXT = Object.freeze(new Set([
  '.txt', '.md', '.markdown', '.mdx', '.csv', '.tsv',
  '.json', '.jsonl', '.ndjson', '.yaml', '.yml',
  '.srt', '.vtt', '.lrc', '.xml', '.toml', '.ini', '.conf', '.log',
]))

export const DOCUMENT_EXT = Object.freeze(new Set([
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.rtf', '.pages', '.numbers',
]))

export const BLOCKED_ACTIVE_EXT = Object.freeze(new Set([
  '.svg', '.svgz', '.html', '.htm', '.xhtml', '.mhtml', '.js', '.mjs', '.cjs', '.vbs', '.hta',
]))

export const PREVIEW_MIME_BY_EXT = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.heic': 'image/heic',
  '.tiff': 'image/tiff',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.m4v': 'video/x-m4v',
  '.flv': 'video/x-flv',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aiff': 'audio/aiff',
  '.wma': 'audio/x-ms-wma',
})

export const TEXT_FILE_MAX_BYTES = 2 * 1024 * 1024

/**
 * Extract lowercase extension including leading dot, or '' when absent.
 * Accepts a filename, path, or bare extension like `.md`.
 * @param {unknown} nameOrExt
 * @returns {string}
 */
export function extOf(nameOrExt) {
  const raw = typeof nameOrExt === 'string' ? nameOrExt.trim() : ''
  if (!raw) return ''
  const cleaned = raw.split(/[?#]/)[0].replace(/[\\/]+$/, '')
  if (/^\.[a-z0-9]+$/i.test(cleaned)) return cleaned.toLowerCase()
  const slash = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
  const base = slash >= 0 ? cleaned.slice(slash + 1) : cleaned
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot).toLowerCase()
}

/**
 * Classify an extension into a product material bucket.
 * @param {string} ext
 * @returns {'image' | 'video' | 'audio' | 'text' | 'document' | 'other'}
 */
export function bucketOf(ext) {
  const lower = String(ext || '').toLowerCase()
  if (IMAGE_EXT.has(lower)) return 'image'
  if (VIDEO_EXT.has(lower)) return 'video'
  if (AUDIO_EXT.has(lower)) return 'audio'
  if (TEXT_EXT.has(lower)) return 'text'
  if (DOCUMENT_EXT.has(lower)) return 'document'
  return 'other'
}

/**
 * Infer media kind for a product media entry (local or asset-ref).
 * @param {any} item
 * @returns {'directory' | 'image' | 'video' | 'audio' | 'text' | 'document' | 'other'}
 */
export function inferMediaKind(item) {
  if (!item || typeof item !== 'object') return 'other'
  if (item.is_dir === true || item.kind === 'directory' || item.type === 'directory') return 'directory'
  const explicit = String(item.kind || '').toLowerCase()
  if (explicit === 'image' || explicit === 'video' || explicit === 'audio' || explicit === 'text' || explicit === 'document') {
    return explicit
  }
  const name = item.original_name || item.name || item.real_path || item.relative_path || ''
  return bucketOf(extOf(name))
}

/**
 * Safe streamable MIME type for image/video/audio preview. Never streams SVG/HTML/unknown types.
 * @param {string} name
 * @returns {string | null}
 */
export function previewMimeOf(name) {
  const ext = extOf(name)
  if (!ext || BLOCKED_ACTIVE_EXT.has(ext)) return null
  return Object.hasOwn(PREVIEW_MIME_BY_EXT, ext) ? PREVIEW_MIME_BY_EXT[ext] : null
}

/**
 * Whether an extension is eligible for read-only UTF-8 text preview.
 * @param {unknown} nameOrExt
 * @returns {boolean}
 */
export function isTextPreviewExt(nameOrExt) {
  const ext = extOf(nameOrExt)
  return ext !== '' && TEXT_EXT.has(ext)
}

/**
 * Whether an extension is a blocked active web/script format.
 * @param {unknown} nameOrExt
 * @returns {boolean}
 */
export function isBlockedActiveExt(nameOrExt) {
  const ext = extOf(nameOrExt)
  return ext !== '' && BLOCKED_ACTIVE_EXT.has(ext)
}

/**
 * Only live, non-missing raster image entries may serve as product cover.
 * @param {any} item
 * @returns {boolean}
 */
export function isCoverEligibleMedia(item) {
  if (!item || typeof item !== 'object') return false
  if (item.visible === false) return false
  if (item.status === 'missing' || item.status === 'unavailable') return false
  return inferMediaKind(item) === 'image'
}

/**
 * Normalize a relative POSIX sub-path. Rejects absolute paths, backslashes,
 * control chars, drive prefixes, and `.` / `..` segments by returning null.
 * Empty string returns ''.
 * @param {unknown} subPath
 * @returns {string | null}
 */
export function normalizeSubPath(subPath) {
  if (subPath == null) return ''
  if (typeof subPath !== 'string') return null
  const raw = subPath.trim()
  if (raw === '') return ''
  if (/[\x00-\x1f\x7f]/.test(raw) || raw.includes('\\') || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw)) {
    return null
  }
  const trimmed = raw.replace(/^\/+|\/+$/g, '')
  if (trimmed === '') return ''
  const parts = trimmed.split('/')
  if (parts.some((seg) => !seg || seg === '.' || seg === '..')) return null
  return parts.join('/')
}

/**
 * Stable deduplication key for an `asset_ref` object.
 * @param {{ asset_id?: string, file_id?: string, sub_path?: string } | null | undefined} ref
 * @returns {string}
 */
export function assetRefKeyOf(ref) {
  if (!ref || typeof ref !== 'object') return ''
  const assetId = typeof ref.asset_id === 'string' ? ref.asset_id.trim() : ''
  if (!assetId) return ''
  const fileId = typeof ref.file_id === 'string' ? ref.file_id.trim() : ''
  const subPath = typeof ref.sub_path === 'string' ? ref.sub_path.trim() : ''
  return `asset-ref:${assetId}:${fileId}:${subPath}`
}
