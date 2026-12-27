import { cloudMediaUrl, previewUrl } from './api.js'
import {
  IMAGE_EXT,
  VIDEO_EXT,
  AUDIO_EXT,
  isDirectoryRef,
  isImageFile,
  isVideoFile,
  isAudioFile,
  inferAssetExtension,
} from './media-classify.js'

export {
  IMAGE_EXT,
  VIDEO_EXT,
  AUDIO_EXT,
  isDirectoryRef,
  isImageFile,
  isVideoFile,
  isAudioFile,
  inferAssetExtension,
}

/**
 * Check if a file descriptor or row reference is a directory.
 * @param {any} file
 * @returns {boolean}
 */
export function isDirectoryFile(file) {
  return isDirectoryRef(file)
}

/**
 * Pick the best image file from an asset for thumbnail/preview.
 * Prefers asset.cover if it's an image, or finds the first image in asset.files.
 *
 * @param {any} asset
 * @returns {any | null}
 */
export function pickCoverFile(asset) {
  if (!asset) return null
  if (isImageFile(asset.cover)) return asset.cover
  const files = Array.isArray(asset.files) ? asset.files : []
  const found = files.find(isImageFile)
  if (found) return found
  if (asset.cover && (asset.cover.mime?.startsWith('image/') || asset.cover.type === 'image')) {
    return asset.cover
  }
  return null
}

/**
 * Build standard attachment payload for OmniMux conversation bus from an asset.
 *
 * @param {any} asset
 * @returns {{
 *   sourcePlugin: 'omnimux-assets',
 *   kind: 'asset' | 'image' | 'video' | 'audio',
 *   entityId: string,
 *   title: string,
 *   extension: string,
 *   relativePath: string,
 *   previewUrl: string,
 *   metadata: {
 *     asset_id: string,
 *     type: string,
 *     files: any[],
 *   },
 * } | null}
 */
export function buildAssetPayload(asset) {
  if (!asset || !asset.id) return null
  const files = Array.isArray(asset.files) ? asset.files : []
  const isCloud = Boolean(
    asset.isCloud === true
    || asset.category
    || asset.cover_url
    || asset.media_url
    || asset.meta?.source_media_url
    || asset.meta?.source_cover_url
    || (typeof asset.id === 'string' && /^(character|scene|material|prop|style|audio)-/.test(asset.id))
  )

  const isMultiFile = files.length > 1
  const isExplicitDir = asset.type === 'directory' || asset.is_dir === true
  const isDir = isExplicitDir || (files.length === 1 && isDirectoryFile(files[0]))
  const coverFile = pickCoverFile(asset) || (files.length > 0 ? files[0] : null)
  let ext = inferAssetExtension(coverFile, asset.name)
  let pUrl = coverFile?.id
    ? previewUrl(asset.id, coverFile.id)
    : (typeof coverFile?.preview_url === 'string' ? coverFile.preview_url : '')

  let kind = 'asset'
  if (!isMultiFile && !isDir) {
    if (isImageFile(coverFile) || (ext && ext !== 'ASSET' && IMAGE_EXT.test(`.${ext}`))) {
      kind = 'image'
    } else if (isVideoFile(coverFile) || (ext && ext !== 'ASSET' && VIDEO_EXT.test(`.${ext}`))) {
      kind = 'video'
    } else if (isAudioFile(coverFile) || (ext && ext !== 'ASSET' && AUDIO_EXT.test(`.${ext}`))) {
      kind = 'audio'
    }
  }

  // 云端公共资产特殊补齐：透传云端直链与分类元数据
  if (isCloud && files.length === 0) {
    // CloudAssetCard passes normalizeCloudAsset(row) here: its locators are
    // camelCase (`thumbUrl` / `coverUrl` / `mediaType` / `hasCover`) and the raw
    // snake_case fields are gone. Accept both shapes, otherwise a real cloud
    // character row (cover .png + voice .wav) falls through as ASSET/AUDIO.
    const rawCover = asset.cover_url?.startsWith('http')
      ? asset.cover_url
      : (asset.meta?.source_cover_url || '')
    const normalizedCover = [asset.thumbUrl, asset.coverUrl]
      .find((url) => typeof url === 'string' && url.startsWith('http')) || ''
    const coverRoute = asset.id
      ? `/omnimux/assets/cloud/media?id=${encodeURIComponent(asset.id)}&which=cover`
      : ''
    const cloudCover = rawCover || normalizedCover || coverRoute
    const normalizedMedia = typeof asset.mediaUrl === 'string' && asset.mediaUrl.startsWith('http')
      ? asset.mediaUrl
      : ''
    const pinnedMedia = asset.revision ? cloudMediaUrl(asset.id, 'media', { revision: asset.revision, variant: asset.defaultVariant }) : ''
    const cloudMedia = asset.media_url?.startsWith('http')
      ? asset.media_url
      : (asset.meta?.source_media_url || normalizedMedia || (asset.id ? `/omnimux/assets/cloud/media?id=${encodeURIComponent(asset.id)}&which=media` : ''))

    const mediaType = asset.mediaType || asset.media_type || (asset.category === 'audio' ? 'audio' : '')
    // Classify by media, not by the decorative cover: a poster image alone must
    // never turn a video or a pure-audio asset into an image. Video wins first;
    // image only when the asset really carries image media (or a local image
    // file, or a genuine image+audio multimodal), otherwise audio/file.
    const realCover = rawCover
    const mediaUrls = [asset.media_url, asset.meta?.source_media_url, normalizedMedia]
      .filter((url) => typeof url === 'string' && url.startsWith('http'))
    const imageFiles = (Array.isArray(asset.files) ? asset.files : []).some(isImageFile) || isImageFile(coverFile)
    const mediaIsImage = mediaUrls.some((url) => IMAGE_EXT.test(url))
    const mediaIsVideo = mediaUrls.some((url) => VIDEO_EXT.test(url))
    const hasVisualCover = Boolean(rawCover || normalizedCover || asset.hasCover === true)
    const nonAudioCategory = typeof asset.category === 'string'
      && asset.category !== ''
      && asset.category !== 'audio'
    const audioMedia = mediaType === 'audio' || asset.category === 'audio'
      || mediaUrls.some((url) => /\.(mp3|wav|m4a|aac|ogg|flac)(?:[?#]|$)/i.test(url))
    if (mediaType === 'video' || mediaIsVideo || VIDEO_EXT.test(realCover)) {
      kind = 'video'
      if (ext === 'ASSET') ext = 'VIDEO'
    } else if (
      mediaType === 'image'
      || asset.category === 'image'
      || mediaIsImage                              // image media alongside audio => multimodal image
      || (imageFiles && !audioMedia)               // local image asset
      || (imageFiles && audioMedia)                // real image + audio multimodal
      || (mediaType === 'audio' && nonAudioCategory && hasVisualCover) // cloud character portrait + voice
    ) {
      kind = 'image'
      if (ext === 'ASSET') ext = 'IMAGE'
    } else if (mediaType === 'audio') {
      kind = asset.hasCover === false && !cloudCover ? 'audio' : 'asset'
      if (ext === 'ASSET') ext = 'AUDIO'
    }

    if (!pUrl) {
      // Only image/video attachments get a real image preview URL; pure audio,
      // documents and other files keep the extensionless cloud route so their
      // pill renderer is not turned into a thumbnail.
      pUrl = kind === 'image' || kind === 'video' ? cloudCover : coverRoute
    }

    return {
      sourcePlugin: 'omnimux-assets',
      kind,
      entityId: String(asset.id),
      title: asset.name || '资产',
      extension: ext || 'ASSET',
      relativePath: asset.meta?.dims?.name || asset.name || '',
      previewUrl: pUrl,
      metadata: {
        asset_id: asset.id,
        type: asset.type || asset.category || 'custom',
        is_cloud: true,
        category: asset.category || '',
        sub_category: asset.sub_category || '',
        cover_url: asset.cover_url || asset.coverUrl || asset.thumbUrl || '',
        media_url: pinnedMedia || asset.media_url || normalizedMedia || '',
        ...(asset.revision ? { revision: asset.revision, variant: asset.defaultVariant || '' } : {}),
        source_cover_url: asset.meta?.source_cover_url || '',
        source_media_url: asset.meta?.source_media_url || '',
        media_type: mediaType,
        tags: Array.isArray(asset.tags) ? asset.tags : [],
        files: [],
      },
    }
  }

  return {
    sourcePlugin: 'omnimux-assets',
    kind,
    entityId: String(asset.id),
    title: asset.name || '资产',
    extension: ext || 'ASSET',
    relativePath: coverFile?.relative_path || coverFile?.real_path || coverFile?.name || asset.name || '',
    previewUrl: pUrl,
    metadata: {
      asset_id: asset.id,
      type: asset.type || 'custom',
      files: Array.isArray(asset.files) ? asset.files : [],
    },
  }
}

/**
 * Build standard attachment payload for deep media or preview items.
 *
 * @param {any} mediaItem
 * @returns {{
 *   sourcePlugin: 'omnimux-assets',
 *   kind: 'asset' | 'image' | 'video' | 'audio',
 *   entityId: string,
 *   title: string,
 *   extension: string,
 *   relativePath: string,
 *   previewUrl: string,
 *   metadata: {
 *     asset_id: string,
 *     type: string,
 *     item_id: string,
 *     files: any[],
 *   },
 * } | null}
 */
export function buildMediaPayload(mediaItem) {
  if (!mediaItem) return null
  if (Array.isArray(mediaItem.files) && !mediaItem.sourceAssetId) {
    return buildAssetPayload(mediaItem)
  }

  const assetId = String(mediaItem.sourceAssetId || mediaItem.assetId || mediaItem.id || '')
  const title = String(mediaItem.title || mediaItem.name || '媒体')
  const ext = String(mediaItem.extension || inferAssetExtension(mediaItem, title) || 'MEDIA')
  const pUrl = typeof mediaItem.previewUrl === 'string' ? mediaItem.previewUrl : ''
  const relPath = String(mediaItem.pathInfo || mediaItem.relativePath || mediaItem.relative_path || mediaItem.real_path || title)

  let kind = 'asset'
  if (mediaItem.kind === 'image' || isImageFile(mediaItem) || (ext && ext !== 'MEDIA' && ext !== 'ASSET' && IMAGE_EXT.test(`.${ext}`))) {
    kind = 'image'
  } else if (mediaItem.kind === 'video' || isVideoFile(mediaItem) || (ext && ext !== 'MEDIA' && ext !== 'ASSET' && VIDEO_EXT.test(`.${ext}`))) {
    kind = 'video'
  } else if (mediaItem.kind === 'audio' || isAudioFile(mediaItem) || (ext && ext !== 'MEDIA' && ext !== 'ASSET' && AUDIO_EXT.test(`.${ext}`))) {
    kind = 'audio'
  }

  return {
    sourcePlugin: 'omnimux-assets',
    kind,
    entityId: assetId,
    title,
    extension: ext,
    relativePath: relPath,
    previewUrl: pUrl,
    metadata: {
      asset_id: assetId,
      type: mediaItem.kind || 'media',
      ...(mediaItem.cloud && mediaItem.revision ? {
        is_cloud: true, revision: mediaItem.revision, variant: mediaItem.variant || '', media_url: pUrl,
      } : {}),
      item_id: String(mediaItem.id || ''),
      files: mediaItem.rawItem ? [mediaItem.rawItem] : [],
    },
  }
}

/**
 * Send an attachment payload into conversation bus.
 *
 * @param {any} payload
 * @param {{
 *   window?: any,
 *   CustomEvent?: any,
 * }} [io]
 * @returns {{ ok: boolean, payload?: any, error?: string, addResult?: any }}
 */
function sendPayloadToConversation(payload, io = {}) {
  const win = io.window || (typeof window !== 'undefined' ? window : undefined)
  if (!win) return { ok: false, error: 'no-window' }

  // 1. 优先通过全局统一引用服务 (Unified Reference Hub) 投递
  const refApi = win.__omnimuxReference
  if (refApi && typeof refApi.deliver === 'function') {
    try {
      const isCloud = payload.metadata?.is_cloud === true
      const unifiedRef = {
        id: String(payload.entityId || ''),
        source: 'asset',
        title: String(payload.title || '资产'),
        kind: payload.kind || 'asset',
        file: {
          relativePath: payload.relativePath || '',
          previewUrl: payload.previewUrl || '',
          extension: payload.extension || 'ASSET',
        },
        context: {
          scene: 'general',
          summary: isCloud
            ? `公共素材: ${payload.title} (分类: ${payload.metadata?.category || '未分类'}, 云端编号: ${payload.entityId})`
            : payload.title,
          metadata: payload.metadata,
        },
      }
      if (io.sessionId) refApi.deliver(unifiedRef, { sessionId: io.sessionId })
      else refApi.deliver(unifiedRef)
      return { ok: true, payload }
    } catch {
      // 出现异常降级走既有通道
    }
  }

  // 2. 展开/露出中间会话栏
  const wb = win.__omnimuxWorkbench
  if (wb) {
    if (typeof wb.setConversationCollapsed === 'function') {
      try { wb.setConversationCollapsed(false) } catch { /* ignore */ }
    }
    if (typeof wb.setFocus === 'function') {
      try { wb.setFocus('split') } catch { /* ignore */ }
    }
  }

  // 3. 将附件写到选定的会话或同步 CTA 的当前草稿。
  const store = win.__omnimuxAttachments
  let addResult = null
  if (store && typeof store.addAttachment === 'function') {
    try {
      addResult = store.addAttachment(io.sessionId || '', payload)
    } catch {
      // ignore store error
    }
  }

  // 4. 同时派发全局 window.dispatchEvent(new CustomEvent('omnimux:add-to-conversation', { detail: payload }))
  try {
    if (typeof win.dispatchEvent === 'function') {
      const Evt = io.CustomEvent || (typeof CustomEvent !== 'undefined' ? CustomEvent : null)
      if (Evt) {
        const detail = io.sessionId ? { ...payload, sessionId: io.sessionId } : payload
        win.dispatchEvent(new Evt('omnimux:add-to-conversation', { detail }))
      }
    }
  } catch {
    // ignore dispatch error
  }

  return { ok: true, payload, addResult }
}

/** Authorize and locally materialize a public variant before attaching it to the conversation that initiated the share. */
export async function addCloudAssetToConversation(item, variant, io = {}) {
  const win = io.window || (typeof window !== 'undefined' ? window : undefined)
  if (!win) return { ok: false, error: 'no-window' }
  if (item?.preview?.purpose === 'official-voice-preview'
    || item?.sourceAsset?.preview?.purpose === 'official-voice-preview') {
    return { ok: false, error: 'voice-preview-only' }
  }
  const activeSession = () => win.__omnimuxWorkbench?.getSnapshot?.()?.sessionId
    || win.__omnimuxAttachments?.getActiveSessionId?.()
    || ''
  const payload = item.cloud ? buildMediaPayload(item) : buildAssetPayload(item)
  if (!payload) return { ok: false, error: 'invalid-payload' }
  const body = { id: payload.metadata.asset_id }
  if (item.revision) body.revision = item.revision
  if (variant) body.variant = variant
  try {
    const sessionId = activeSession()
    const response = await (io.fetch ?? fetch)('/omnimux/assets/cloud/share-local', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
    })
    if (!response.ok) {
      const errBody = await response.json().catch(() => ({}))
      return { ok: false, error: errBody?.error || 'catalog-share-denied' }
    }
    const media = await response.json()
    if (!media?.url) return { ok: false, error: 'catalog-media-unavailable' }
    if (sessionId !== activeSession()) return { ok: false, error: 'conversation-changed' }
    payload.metadata.media_url = media.url
    payload.previewUrl = media.url
    payload.metadata.files = [{
      id: media.key || payload.metadata.asset_id,
      real_path: media.real_path || '',
      original_name: media.original_name || payload.title,
      mime: media.mime || '',
      size: Number(media.size) || 0,
      sha256: media.sha256 || '',
    }]
    return sendPayloadToConversation(payload, { ...io, window: win, sessionId })
  } catch {
    return { ok: false, error: 'catalog-share-failed' }
  }
}

export function addAssetToConversation(asset, io = {}) {
  if (!asset || !asset.id) return { ok: false, error: 'no-asset' }
  // Issue #3058：官方试听样音 preview-only——普通会话投递入口直接拒绝；
  // 隐藏按钮之外旁路同样关闭，控制端硬拒绝另有 Host save 侧兜底。
  if (asset.preview?.purpose === 'official-voice-preview'
    || asset.meta?.preview?.purpose === 'official-voice-preview') {
    return { ok: false, error: 'voice-preview-only' }
  }
  const payload = buildAssetPayload(asset)
  if (!payload) return { ok: false, error: 'invalid-payload' }
  return sendPayloadToConversation(payload, io)
}

/**
 * Add child media or preview model to conversation.
 *
 * @param {any} mediaItem
 * @param {{
 *   window?: any,
 *   CustomEvent?: any,
 * }} [io]
 * @returns {{ ok: boolean, payload?: any, error?: string, addResult?: any }}
 */
export function addMediaToConversation(mediaItem, io = {}) {
  if (!mediaItem) return { ok: false, error: 'no-media' }
  // Issue #3058：详情项携带官方试听用途时同样拒绝会话投递。
  if (mediaItem.preview?.purpose === 'official-voice-preview'
    || mediaItem.sourceAsset?.preview?.purpose === 'official-voice-preview') {
    return { ok: false, error: 'voice-preview-only' }
  }
  const payload = buildMediaPayload(mediaItem)
  if (!payload) return { ok: false, error: 'invalid-payload' }
  return sendPayloadToConversation(payload, io)
}
