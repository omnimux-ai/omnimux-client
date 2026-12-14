import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'

/**
 * Per-platform publish capability metadata derived directly from
 * `src/publish/adapters/*.js` so UI controls never offer unsupported options.
 */
export const PUBLISH_PLATFORM_CAPABILITIES = Object.freeze({
  tiktok: Object.freeze({
    id: 'tiktok',
    modes: Object.freeze(['video', 'image']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public', 'friends', 'private']),
    titleMax: null,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
  }),
  x: Object.freeze({
    id: 'x',
    modes: Object.freeze(['text', 'image', 'video']),
    defaultMode: 'image',
    visibilities: Object.freeze(['public']),
    titleMax: null,
    supportsMultipleImages: true,
    supportsCustomCover: false,
    supportsPlatformDraft: false,
  }),
  youtube: Object.freeze({
    id: 'youtube',
    modes: Object.freeze(['video']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public', 'unlisted', 'private']),
    titleMax: 100,
    supportsMultipleImages: false,
    supportsCustomCover: true,
    supportsPlatformDraft: false,
  }),
  instagram: Object.freeze({
    id: 'instagram',
    modes: Object.freeze(['image', 'video']),
    defaultMode: 'image',
    visibilities: Object.freeze(['public']),
    titleMax: null,
    supportsMultipleImages: true,
    supportsCustomCover: false,
    supportsPlatformDraft: false,
  }),
  facebook: Object.freeze({
    id: 'facebook',
    modes: Object.freeze(['text', 'image', 'video']),
    defaultMode: 'image',
    visibilities: Object.freeze(['public', 'friends', 'private']),
    titleMax: null,
    supportsMultipleImages: true,
    supportsCustomCover: false,
    supportsPlatformDraft: false,
  }),
  douyin: Object.freeze({
    id: 'douyin',
    modes: Object.freeze(['video', 'image']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public', 'friends', 'private']),
    titleMax: 30,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
  }),
  xhs: Object.freeze({
    id: 'xhs',
    modes: Object.freeze(['image', 'video']),
    defaultMode: 'image',
    visibilities: Object.freeze(['public', 'friends', 'private']),
    titleMax: 20,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
  }),
  kuaishou: Object.freeze({
    id: 'kuaishou',
    modes: Object.freeze(['video', 'image']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public', 'friends', 'private']),
    titleMax: null,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
  }),
  'wechat-channels': Object.freeze({
    id: 'wechat-channels',
    modes: Object.freeze(['video', 'image']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public']),
    titleMax: 16,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
  }),
  bilibili: Object.freeze({
    id: 'bilibili',
    modes: Object.freeze(['video', 'image', 'text']),
    defaultMode: 'video',
    visibilities: Object.freeze(['public', 'private']),
    titleMax: 80,
    supportsMultipleImages: true,
    supportsCustomCover: true,
    supportsPlatformDraft: true,
    modeOverrides: Object.freeze({
      image: Object.freeze({ visibilities: Object.freeze(['public']), titleMax: null }),
      text: Object.freeze({ visibilities: Object.freeze(['public']), titleMax: null }),
    }),
  }),
})

export function getPlatformPublishCapability(platformId) {
  const canonical = normalizePlatformId(platformId) || 'tiktok'
  return PUBLISH_PLATFORM_CAPABILITIES[canonical] || PUBLISH_PLATFORM_CAPABILITIES.tiktok
}

/**
 * Resolve effective publish constraints for `(platformId, mode)`.
 * Bilibili dynamic (`image` / `text`) posts only support `public` visibility
 * without a separate title field, matching `src/publish/adapters/bilibili.js`.
 */
export function resolvePlatformCapabilitiesForMode(platformId, mode) {
  const base = getPlatformPublishCapability(platformId)
  const effectiveMode = base.modes.includes(mode) ? mode : base.defaultMode
  const override = base.modeOverrides?.[effectiveMode] || null
  return {
    ...base,
    effectiveMode,
    visibilities: override?.visibilities || base.visibilities,
    titleMax: override && Object.hasOwn(override, 'titleMax') ? override.titleMax : base.titleMax,
  }
}

function resolveMediaKind(item) {
  if (!item || typeof item !== 'object') return null
  if (item.kind === 'video' || item.kind === 'image') return item.kind
  if (item.type === 'video' || item.type === 'image') return item.type
  const mime = String(item.mimeType || item.mime || '').trim().toLowerCase()
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('image/')) return 'image'
  const nameOrExt = String(item.ext || item.fileName || item.name || '').trim().toLowerCase()
  if (/\.(?:mp4|mov|webm|m4v)$/.test(nameOrExt)) return 'video'
  if (/\.(?:jpe?g|png|webp|gif|avif)$/.test(nameOrExt)) return 'image'
  return null
}

export function isMediaCompatibleWithMode(item, mode) {
  if (!item || typeof item !== 'object') return false
  const kind = resolveMediaKind(item)
  if (mode === 'video') {
    if (kind === 'video') return true
    if (kind === 'image') return false
    const explicitKind = String(item.kind || item.type || '').trim().toLowerCase()
    const mime = String(item.mimeType || item.mime || '').trim().toLowerCase()
    return !explicitKind && !mime
  }
  if (mode === 'image') return kind === 'image'
  return false
}

export function filterMediaForMode(items = [], mode) {
  if (!Array.isArray(items) || mode === 'text') return []
  const compatible = items.filter((item) => isMediaCompatibleWithMode(item, mode))
  return mode === 'video' ? compatible.slice(0, 1) : compatible
}

/**
 * Append `#t=0.1` to non-data video URLs so `<video preload="metadata">` renders an initial frame thumbnail.
 */
export function withVideoThumbnailTimeHint(src) {
  const raw = String(src || '').trim()
  if (!raw) return ''
  if (/^data:/i.test(raw) || raw.includes('#t=') || raw.includes('#')) return raw
  return `${raw}#t=0.1`
}

/**
 * Split and clean raw tag input (`Enter`, comma, or pasted lists) into deduplicated tags without leading `#`.
 * @param {string} raw
 * @param {string[]} [existing]
 */
export function normalizeTagInput(raw, existing = []) {
  const current = Array.isArray(existing) ? [...existing] : []
  const seen = new Set(current.map((item) => item.toLowerCase()))
  const parts = String(raw || '').split(/[,，\n\r]+/)
  for (const part of parts) {
    const cleaned = part.replace(/^#+/, '').trim()
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    current.push(cleaned)
  }
  return current
}

export function formatFileSize(bytes) {
  const size = Number(bytes)
  if (!Number.isFinite(size) || size <= 0) return '0 B'
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${Math.max(1, Math.round(size / 1024))} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
