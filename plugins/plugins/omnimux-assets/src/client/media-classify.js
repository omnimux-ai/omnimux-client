export const IMAGE_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic|tiff)$/i
export const VIDEO_EXT = /\.(mp4|mov|avi|mkv|webm|m4v|flv)$/i
export const AUDIO_EXT = /\.(mp3|wav|ogg|m4a|flac|aac|wma|opus|aiff)$/i

/**
 * Check if a file descriptor or row reference is a directory.
 * @param {any} file
 * @returns {boolean}
 */
export function isDirectoryRef(file) {
  if (!file) return false
  return file.kind === 'directory' || file.is_dir === true || file.type === 'directory'
}

/**
 * @param {any} file
 * @returns {boolean}
 */
export function isImageFile(file) {
  if (!file) return false
  if (file.kind === 'image' || file.type === 'image') return true
  if (typeof file.mime === 'string' && file.mime.startsWith('image/')) return true
  const name = String(file.original_name || file.name || file.real_path || file.relative_path || '')
  return IMAGE_EXT.test(name)
}

/**
 * @param {any} file
 * @returns {boolean}
 */
export function isVideoFile(file) {
  if (!file) return false
  if (file.kind === 'video' || file.type === 'video') return true
  if (typeof file.mime === 'string' && file.mime.startsWith('video/')) return true
  const name = String(file.original_name || file.name || file.real_path || file.relative_path || '')
  return VIDEO_EXT.test(name)
}

/**
 * @param {any} file
 * @returns {boolean}
 */
export function isAudioFile(file) {
  if (!file) return false
  if (file.kind === 'audio' || file.type === 'audio') return true
  if (typeof file.mime === 'string' && file.mime.startsWith('audio/')) return true
  const name = String(file.original_name || file.name || file.real_path || file.relative_path || '')
  return AUDIO_EXT.test(name)
}

/**
 * Detect media category from a row or file descriptor.
 * @param {any} row
 * @returns {'folder' | 'image' | 'video' | 'audio' | 'file'}
 */
export function detectMediaKind(row) {
  if (!row) return 'file'
  if (isDirectoryRef(row) || row.is_dir === true) return 'folder'
  const kind = String(row.kind || row.type || '')
  if (kind === 'image' || kind === 'video' || kind === 'audio') return kind
  const mime = String(row.mime || '').toLowerCase()
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  const name = String(row.name || row.original_name || row.real_path || row.relative_path || '')
  if (IMAGE_EXT.test(name)) return 'image'
  if (VIDEO_EXT.test(name)) return 'video'
  if (AUDIO_EXT.test(name)) return 'audio'
  return 'file'
}

/**
 * Extract uppercase file extension or fallback to 'ASSET'.
 * @param {any} coverFile
 * @param {string} [fallbackTitle]
 * @returns {string}
 */
export function inferAssetExtension(coverFile, fallbackTitle = '') {
  const target = String(coverFile?.relative_path || coverFile?.real_path || coverFile?.original_name || coverFile?.name || fallbackTitle || '')
  const match = target.match(/\.([a-zA-Z0-9_-]+)$/)
  if (match && match[1]) {
    return match[1].toUpperCase()
  }
  return 'ASSET'
}
