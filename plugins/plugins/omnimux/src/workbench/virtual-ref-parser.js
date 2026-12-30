/**
 * Browser-safe single-source parser for OmniMux virtual media references.
 *
 * Zero Node imports so Hub Host, domain plugins, and browser client surfaces
 * classify every virtual reference dialect identically.
 */

export const ASSET_CITE_TYPE_MAP = Object.freeze({
  角色: 'character',
  场景: 'scene',
  道具: 'prop',
  特效素材: 'material',
  素材: 'material',
  风格: 'style',
  风格包: 'style',
  声音: 'audio',
  服饰: 'costume',
  姿势: 'pose',
  配饰: 'accessory',
  家具: 'furniture',
  动物: 'animal',
  灯光: 'lighting',
  提示词: 'knowledge',
  知识包: 'knowledge',
  未分类: 'custom',
  自定义: 'custom',
})

const ASSET_CITE_LABELS = Object.keys(ASSET_CITE_TYPE_MAP)
const VIRTUAL_NAMESPACE_SOURCE = `(?:inspiration|assets?|products?|产品|${ASSET_CITE_LABELS.join('|')}|materials\\/(?:products|trending|assets|templates))`
const REFERENCE_BODY_SOURCE = `[^\\s'"\`<>()\\[\\]{}（）【】「」『』《》,，;；!！?？。、|]+`
const REFERENCE_PATTERN = new RegExp(`@${VIRTUAL_NAMESPACE_SOURCE}\\/${REFERENCE_BODY_SOURCE}`, 'gu')
const PRECEDING_EMAIL_CHAR_RE = /[A-Za-z0-9._%+-]/u
const TRAILING_PUNCT_RE = /[.,;:!?。，；：！？]+$/u
const RIVAL_REF_RE = /^rival:[A-Za-z0-9_.-]{1,128}:[A-Za-z0-9_.-]{1,128}(?:\/[A-Za-z0-9_.-]{1,64})?$/u
const ASSET_COLON_REF_RE = /^asset:[^\s/\\:\x00-\x1f\x7f]{1,256}$/u
const LOCAL_AT_REF_RE = /^@(?:"(\/(?:[^"\r\n\0]+)|~[\\/](?:[^"\r\n\0]+)|[A-Za-z]:[\\/](?:[^"\r\n\0]+))"|(\/(?:[^\s'"`<>\r\n\0]+)|~[\\/](?:[^\s'"`<>\r\n\0]+)|[A-Za-z]:[\\/](?:[^\s'"`<>\r\n\0]+)))$/u
const VIDEO_EXT_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|flv)$/i
const NON_VIDEO_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|mp3|m4a|aac|wav|flac|ogg|opus|aiff|json|prd|md|txt|csv|tpl)$/i
const LOCAL_MEDIA_EXT_RE = /\.(?:mp4|m4v|mov|webm|mkv|avi|flv|png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|mp3|m4a|aac|wav|flac|ogg|opus|aiff)$/i

function cleanTrailingPunctuation(raw) {
  return raw.replace(TRAILING_PUNCT_RE, '').replace(/\/+$/u, '')
}

/**
 * Unwrap `@/abs/path`, `@"/abs/path with spaces"`, `@~/...`, or `@C:\...` into
 * the underlying filesystem path string (optionally expanding `~/` via `homeDir`).
 * Returns `null` for non-local-path inputs.
 *
 * @param {unknown} raw
 * @param {{ homeDir?: string, categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {string | null}
 */
export function unwrapLocalFileAtRef(raw, options = {}) {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  const match = LOCAL_AT_REF_RE.exec(trimmed)
  if (!match) return null
  let inner = match[1] ?? match[2] ?? ''
  if (!inner || inner.includes('\0')) return null
  if (inner.startsWith('~/') || inner.startsWith('~\\')) {
    const homeDir = typeof options.homeDir === 'string' && options.homeDir.trim() ? options.homeDir.trim() : ''
    if (homeDir) {
      const sep = homeDir.includes('\\') && !homeDir.includes('/') ? '\\' : '/'
      const base = homeDir.replace(/[\\/]+$/u, '')
      const rel = inner.slice(2).replace(/[\\/]+/gu, sep)
      inner = `${base}${sep}${rel}`
    }
  }
  return inner
}

function escapeRegexLiteral(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function dynamicCategoryLabels(categories) {
  if (!Array.isArray(categories) || categories.length === 0) return []
  const labels = []
  for (const cat of categories) {
    const label = (typeof cat?.name === 'string' && cat.name.trim())
      ? cat.name.trim()
      : (typeof cat?.zh === 'string' ? cat.zh.trim() : '')
    if (label && cat?.id) labels.push({ label, id: cat.id })
  }
  return labels
}

/**
 * Collect unified OmniMux virtual references from text, de-duplicated and in
 * first-appearance order. Ignores emails and strips trailing sentence punctuation.
 *
 * @param {unknown} text
 * @param {{ categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {string[]}
 */
export function extractVirtualReferences(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return []
  const extraLabels = dynamicCategoryLabels(options?.categories).map((entry) => escapeRegexLiteral(entry.label))
  const pattern = extraLabels.length > 0
    ? new RegExp(`@(?:inspiration|assets?|products?|产品|${[...ASSET_CITE_LABELS, ...extraLabels].join('|')}|materials\\/(?:products|trending|assets|templates))\\/${REFERENCE_BODY_SOURCE}`, 'gu')
    : REFERENCE_PATTERN
  const seen = new Set()
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0
    if (idx > 0 && PRECEDING_EMAIL_CHAR_RE.test(text[idx - 1])) {
      continue
    }
    const cleaned = cleanTrailingPunctuation(match[0])
    const slashIdx = cleaned.indexOf('/')
    if (slashIdx === -1 || slashIdx === cleaned.length - 1) continue
    if (cleaned.startsWith('@materials/')) {
      const parts = cleaned.split('/')
      if (parts.length < 3 || !parts[2]) continue
    }
    seen.add(cleaned)
  }
  return [...seen]
}

/**
 * Extract explicit `@/abs/path`, `@"/abs/path"`, or `@~/...` local-media references from text.
 *
 * @param {unknown} text
 * @returns {string[]}
 */
export function extractLocalMediaAtReferences(text) {
  if (typeof text !== 'string' || text.length === 0) return []
  const pattern = /@(?:"((?:\/|~[\\/]|[A-Za-z]:[\\/])[^"\r\n\0]+)"|((?:\/|~[\\/]|[A-Za-z]:[\\/])[^\s'"`<>()\[\]{}（）【】「」『』《》,，;；!！?？。、|]+))/gu
  const out = new Set()
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0
    if (idx > 0 && PRECEDING_EMAIL_CHAR_RE.test(text[idx - 1])) continue
    const path = cleanTrailingPunctuation(match[1] ?? match[2] ?? '')
    if (LOCAL_MEDIA_EXT_RE.test(path)) {
      out.add(path)
    }
  }
  return [...out]
}

/**
 * Classify a single OmniMux virtual reference or `@`-prefixed local path.
 *
 * @param {unknown} rawRef
 * @param {{ homeDir?: string, categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {{
 *   kind: 'inspiration' | 'asset' | 'product' | 'template' | 'local-path' | null,
 *   raw: string,
 *   normalized?: string,
 *   assetType?: string,
 *   templateId?: string,
 *   localPath?: string,
 * }}
 */
export function classifyVirtualReference(rawRef, options = {}) {
  const raw = typeof rawRef === 'string' ? rawRef.trim() : ''
  if (!raw) return { kind: null, raw: '' }

  const localPath = unwrapLocalFileAtRef(raw, options)
  if (localPath !== null) {
    return { kind: 'local-path', raw, localPath }
  }

  if (RIVAL_REF_RE.test(raw)) {
    return { kind: 'inspiration', raw, normalized: `@inspiration/${raw}` }
  }
  if (ASSET_COLON_REF_RE.test(raw)) {
    const id = raw.slice('asset:'.length).trim()
    return { kind: 'asset', raw, normalized: `@asset/${id}` }
  }
  if (!raw.startsWith('@')) {
    return { kind: null, raw }
  }

  if (raw.startsWith('@inspiration/')) {
    return { kind: 'inspiration', raw, normalized: raw }
  }
  if (raw.startsWith('@materials/trending/')) {
    const tail = raw.slice('@materials/trending/'.length)
    return { kind: 'inspiration', raw, normalized: `@inspiration/${tail}` }
  }
  if (raw.startsWith('@asset/')) {
    return { kind: 'asset', raw, normalized: raw }
  }
  if (raw.startsWith('@assets/')) {
    return { kind: 'asset', raw, normalized: raw }
  }
  if (raw.startsWith('@materials/assets/')) {
    const tail = raw.slice('@materials/assets/'.length)
    return { kind: 'asset', raw, normalized: `@asset/${tail}` }
  }
  if (raw.startsWith('@product/') || raw.startsWith('@products/') || raw.startsWith('@产品/')) {
    return { kind: 'product', raw, normalized: raw }
  }
  if (raw.startsWith('@materials/products/')) {
    const tail = raw.slice('@materials/products/'.length)
    return { kind: 'product', raw, normalized: `@product/${tail}` }
  }
  if (raw.startsWith('@materials/templates/')) {
    const tail = raw.slice('@materials/templates/'.length)
    return { kind: 'template', raw, normalized: raw, templateId: tail.replace(/\.tpl$/i, '') }
  }
  for (const label of ASSET_CITE_LABELS) {
    const prefix = `@${label}/`
    if (raw.startsWith(prefix)) {
      return { kind: 'asset', raw, assetType: ASSET_CITE_TYPE_MAP[label], normalized: raw }
    }
  }
  for (const entry of dynamicCategoryLabels(options?.categories)) {
    const prefix = `@${entry.label}/`
    if (raw.startsWith(prefix)) {
      return { kind: 'asset', raw, assetType: entry.id, normalized: raw }
    }
  }
  return { kind: null, raw }
}

/**
 * Determine whether a virtual reference likely points to a video (safe to
 * suggest `video_analyze`), rejecting product refs, JSON/PRD metadata, covers,
 * images, and audio.
 *
 * @param {unknown} rawRef
 * @param {{ homeDir?: string, categories?: Array<{ id?: string, name?: string, zh?: string }> }} [options]
 * @returns {boolean}
 */
export function isLikelyVideoReference(rawRef, options = {}) {
  const classified = classifyVirtualReference(rawRef, options)
  if (classified.kind === 'product' || classified.kind === 'template' || classified.kind === null) return false
  const target = (classified.localPath ?? classified.raw).toLowerCase()
  if (NON_VIDEO_EXT_RE.test(target)) return false
  if (VIDEO_EXT_RE.test(target)) return true
  if (classified.kind === 'inspiration') {
    if (target.includes('/covers/') || target.includes('/images/') || target.includes('/avatars/') || target.endsWith('/cover')) {
      return false
    }
    return true
  }
  return false
}
