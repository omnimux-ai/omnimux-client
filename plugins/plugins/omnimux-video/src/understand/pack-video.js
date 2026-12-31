import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { VideoError } from '../errors.js'

const VIDEO_EXT = new Set(['.mp4', '.m4v', '.webm', '.mov'])

const VIRTUAL_VIDEO_SEATS = [
  { prefixes: ['@inspiration/', '@materials/trending/', 'rival:'], seatKey: 'inspirationLibrary', label: '@inspiration/...' },
  { prefixes: ['@asset/', '@assets/', '@materials/assets/', 'asset:', '@角色/', '@场景/', '@道具/', '@特效素材/', '@素材/', '@风格/', '@风格包/', '@声音/', '@服饰/', '@姿势/', '@配饰/', '@家具/', '@动物/', '@灯光/', '@提示词/', '@知识包/', '@未分类/', '@自定义/'], seatKey: 'assetLibrary', label: '@asset/...' },
  { prefixes: ['@product/', '@products/', '@产品/', '@materials/products/'], seatKey: 'productsLibrary', label: '@product/...' },
]
const LOCAL_AT_PATH_RE = /^@(?:"(\/(?:[^"\r\n\0]+)|~[\\/](?:[^"\r\n\0]+)|[A-Za-z]:[\\/](?:[^"\r\n\0]+))"|(\/(?:[^\s'"`<>\r\n\0]+)|~[\\/](?:[^\s'"`<>\r\n\0]+)|[A-Za-z]:[\\/](?:[^\s'"`<>\r\n\0]+)))$/
const INTERNAL_MEDIA_URL_RE = /^\/(?:omnimux-workflow\/(?:api\/workspaces\/|media\/)|omnimux\/api\/media\/file\?|omnimux\/assets\/library\/preview)/i

function unwrapVideoLocalAtPath(raw) {
  const match = LOCAL_AT_PATH_RE.exec(raw)
  if (!match) return null
  const inner = match[1] ?? match[2] ?? ''
  if (!inner || inner.includes('\0')) return null
  if (inner.startsWith('~/') || inner.startsWith('~\\')) {
    return join(homedir(), inner.slice(2))
  }
  return inner
}

/**
 * Resolve a supported virtual reference via Hub `mediaResolver` or domain-owned
 * Cordis seats (`resolveManagedMedia` preferred over video-only `resolveLocalVideo`),
 * or validate a local video path / data URI before handing it to Hub `headlessSkill`.
 * @param {string} source
 * @param {{
 *   mediaResolver?: { resolveReference?: (ref: string, auth?: object, signal?: AbortSignal) => Promise<any> },
 *   inspirationLibrary?: { resolveManagedMedia?: Function, resolveLocalVideo?: Function },
 *   assetLibrary?: { resolveManagedMedia?: Function, resolveLocalVideo?: Function },
 *   productsLibrary?: { resolveManagedMedia?: Function },
 * }} [opts]
 */
export async function assertLocalVideo(source, opts = {}) {
  const raw = String(source || '').trim()
  if (!raw) {
    throw new VideoError('video-invalid-input', 'video is required')
  }
  if (raw.startsWith('@') || raw.startsWith('asset:') || raw.startsWith('rival:') || INTERNAL_MEDIA_URL_RE.test(raw)) {
    if (typeof opts?.mediaResolver?.resolveReference === 'function') {
      const resolved = await opts.mediaResolver.resolveReference(raw, opts.sessionId ? { sessionId: opts.sessionId } : {}, opts.signal)
      if (resolved?.ok && typeof resolved.path === 'string' && isAbsolute(resolved.path)) {
        return assertLocalVideo(resolved.path)
      }
      if (resolved?.reason === 'not-managed' && typeof resolved.unwrappedPath === 'string' && isAbsolute(resolved.unwrappedPath)) {
        return assertLocalVideo(resolved.unwrappedPath)
      }
      throw new VideoError('video-invalid-input', resolved?.message || `failed to resolve media reference: ${raw}`)
    }
    const unwrappedAtPath = unwrapVideoLocalAtPath(raw)
    if (unwrappedAtPath !== null) {
      return assertLocalVideo(unwrappedAtPath)
    }
    let entry = VIRTUAL_VIDEO_SEATS.find((item) => item.prefixes.some((prefix) => raw.startsWith(prefix)))
    if (!entry && raw.startsWith('@') && raw.includes('/') && typeof opts?.assetLibrary?.listCategories === 'function') {
      const categories = opts.assetLibrary.listCategories()
      if (Array.isArray(categories) && categories.some((cat) => {
        const label = (typeof cat?.name === 'string' && cat.name.trim())
          ? cat.name.trim()
          : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
        return Boolean(label) && raw.startsWith(`@${label}/`)
      })) {
        entry = VIRTUAL_VIDEO_SEATS.find((item) => item.seatKey === 'assetLibrary')
      }
    }
    if (!entry) {
      throw new VideoError(
        'video-invalid-input',
        `unsupported virtual reference: ${raw}; video tools accept absolute local paths, data:video URIs, @inspiration/..., @asset/..., or @product/...`,
      )
    }
    const seat = opts?.[entry.seatKey]
    const resolver = typeof seat?.resolveManagedMedia === 'function'
      ? seat.resolveManagedMedia
      : seat?.resolveLocalVideo
    if (typeof resolver !== 'function') {
      throw new VideoError(
        'video-invalid-input',
        `virtual reference ${entry.label} requires the ${entry.seatKey} service; pass an absolute local path instead`,
      )
    }
    const resolved = await resolver(raw)
    if (!resolved?.ok || typeof resolved.path !== 'string' || !isAbsolute(resolved.path)) {
      throw new VideoError('video-invalid-input', resolved?.message || `failed to resolve virtual reference: ${raw}`)
    }
    return assertLocalVideo(resolved.path)
  }
  if (raw.startsWith('data:')) {
    if (!raw.startsWith('data:video/')) {
      throw new VideoError('video-invalid-input', 'video data URI must be data:video/…')
    }
    return { video: raw, name: 'video', bytes: null, kind: 'data-uri' }
  }
  if (/^https?:\/\//i.test(raw)) {
    throw new VideoError(
      'video-invalid-input',
      'video URL input is not supported for understand tools; pass an absolute local path',
    )
  }
  if (!isAbsolute(raw)) {
    throw new VideoError('video-invalid-input', 'video path must be absolute')
  }
  const ext = extnameOf(raw)
  if (!VIDEO_EXT.has(ext)) {
    throw new VideoError('video-invalid-input', 'video path must end in .mp4, .m4v, .webm, or .mov')
  }
  let info
  try {
    info = await stat(raw)
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      throw new VideoError('video-invalid-input', `video file not found: ${raw}`)
    }
    throw error
  }
  if (!info.isFile()) {
    throw new VideoError('video-invalid-input', `video path is not a file: ${raw}`)
  }
  return { video: raw, name: basename(raw), bytes: info.size, kind: 'path' }
}

/**
 * @param {string} filePath
 */
function extnameOf(filePath) {
  const base = basename(filePath).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot)
}
