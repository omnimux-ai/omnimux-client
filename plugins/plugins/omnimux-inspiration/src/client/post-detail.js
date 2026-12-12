import { analysisInputFingerprint, analysisMediaItems, hasRenderableLegacyAnalysis, sourceFingerprint } from '../analysis-input.js'
import { confirmCreationDraftBasis, reconcileCreationDraft, resolveCreationAnalysis } from '../creation-draft.js'
import { getCanonicalItemKey, isSameSocialContent, normalizeUrl } from '../url-normalizer.js'
import { hostMediaSrc, pickVideoSrc, resolveTikTokEmbedUrl } from './api.js'

/** Original post text is independent of generated narration and analysis. */
export function getPostBody(item) {
  return typeof item?.content === 'string' ? item.content : ''
}

/** Keep persisted indexes: filtering an unusable URL must not retarget another asset. */
export function getPostMedia(item) {
  // Filesystem paths are not browser media addresses. A legacy player must have
  // a persisted URL; only an actual image record may use its saved cover.
  const hasUrls = item?.media_items?.length || item?.media_urls?.length || item?.media_keys?.length
  const imageRecord = ['image', 'photo', 'gallery'].includes(item?.type)
    || ['photo', 'gallery'].includes(item?.content_shape) || item?.media_kind === 'image'
  if (!hasUrls && !imageRecord) return []
  const counters = { video: 0, image: 0 }
  return analysisMediaItems(item).flatMap((media, index) => {
    if (!media || !['video', 'image'].includes(media.type) || typeof media.url !== 'string') return []
    if (/^[a-z][a-z\d+.-]*:/i.test(media.url) && !/^https?:\/\//i.test(media.url)) return []
    const url = media.type === 'video' ? pickVideoSrc({ media_urls: [media.url] }) : hostMediaSrc(media.url)
    if (!url) return []
    const number = ++counters[media.type]
    const label = `${media.type === 'video' ? '视频' : '图片'} ${number}`
    return [{ ...media, id: `media:${index}`, index, url, label, title: media.title || label, duration: media.duration || (media.type === 'video' && number === 1 ? item?.duration : undefined) }]
  })
}

export function analysisTargetKey(target = { scope: 'post' }) {
  return target.scope === 'media' ? `media:${target.media_index}` : target.scope
}

/** The server lock remains active even if the saved input has since changed. */
export function hasRunningAnalysis(item) {
  return Object.values(item?.analysis_results || {}).some(entry => entry?.status === 'running')
}

/** Reuse the row poller without treating network errors as task completion. */
export function decideAnalysisPollOutcome(response) {
  if (response?.status === 404) return { action: 'gone' }
  const item = response?.body?.data
  if (!response?.ok || !item || typeof item !== 'object' || Array.isArray(item)) return { action: 'keep' }
  return { action: hasRunningAnalysis(item) ? 'pending' : 'settled', item }
}

function resolveLegacyAnalysis(item) {
  if (hasRenderableLegacyAnalysis(item?.deconstruction)) return item.deconstruction
  if (hasRenderableLegacyAnalysis(item?.analysis)) return item.analysis
  return null
}

/** Whether an inspiration carries renderable built-in cloud or legacy analysis. */
export function hasLegacyAnalysis(item) {
  return Boolean(resolveLegacyAnalysis(item))
}

/** Return only results whose complete saved inputs still match this post. */
export function getTargetAnalysis(item, target = { scope: 'post' }) {
  const key = analysisTargetKey(target)
  const entry = item?.analysis_results?.[key]
  if (entry) {
    const fingerprint = analysisInputFingerprint(item, { ...target, directions: entry.directions })
    if (entry.input_fingerprint !== fingerprint) return { ...entry, status: 'stale', error: '原帖或素材已更新，请重新分析', result: null }
    return entry
  }
  const legacy = resolveLegacyAnalysis(item)
  if (!legacy) return null
  const firstVideo = analysisMediaItems(item).findIndex((media) => media?.type === 'video')
  const result = typeof legacy === 'object' ? legacy : { markdown: legacy }
  const fromCloudCatalog = (typeof legacy === 'object' && legacy?.source === 'cloud_catalog')
    || (item?.is_local === false && !hasRenderableLegacyAnalysis(item?.deconstruction))
  const source = fromCloudCatalog ? 'cloud_catalog' : 'legacy_unknown'
  if (firstVideo >= 0) {
    if (target.scope === 'media' && target.media_index === firstVideo) {
      return { scope: 'media', media_index: firstVideo, status: 'legacy', source, model: '', result, error: null }
    }
    return null
  }
  if (target.scope === 'post') {
    return { scope: 'post', status: 'legacy', source, model: '', result, error: null }
  }
  return null
}

/** Direction IDs are stable across text, image and video; labels adapt in the view. */
export function analysisDirections() {
  return ['content', 'expression', 'creative']
}

export function getBodyTranslation(item) {
  const translation = item?.body_translation
  return translation?.source_fingerprint === sourceFingerprint(getPostBody(item)) && typeof translation.text === 'string'
    ? translation : null
}

/**
 * Classify a post into its polymorphic detail presentation mode.
 * @param {Record<string, any> | null | undefined} item
 * @param {Array<{ type: string }>} [media]
 * @param {string} [body]
 * @returns {'video' | 'carousel' | 'image' | 'text' | 'empty'}
 */
export function detectPostVariant(item, media = getPostMedia(item), body = getPostBody(item)) {
  const assets = Array.isArray(media) ? media : []
  if (assets.some((asset) => asset?.type === 'video')) return 'video'
  if (assets.length > 1 && assets.every((asset) => asset?.type === 'image')) return 'carousel'
  if (assets.length >= 1) return 'image'
  const rawType = String(item?.type || item?.content_shape || item?.media_kind || '').toLowerCase()
  const hasTikTokVideoRef = Boolean(
    (typeof item?.source_url === 'string' && /tiktok\.com/i.test(item.source_url))
    || [
      item?.analysis?.embed_player_url,
      item?.analysis?.tiktok_video_id,
      item?.deconstruction?.embed_player_url,
      item?.deconstruction?.tiktok_video_id,
    ].some((candidate) => Boolean(resolveTikTokEmbedUrl(candidate))),
  )
  if (rawType === 'video' && hasTikTokVideoRef) {
    return 'video'
  }
  if (String(body || '').trim()) return 'text'
  return 'empty'
}

const STAGE_LOCALE_KEYS = Object.freeze({
  queued: 'post.stage.queued',
  'resolving-skill': 'post.stage.resolving-skill',
  'preparing-media': 'post.stage.preparing-media',
  executing: 'post.stage.executing',
  validating: 'post.stage.validating',
  'repairing-schema': 'post.stage.repairing-schema',
  done: 'post.stage.done',
  cancelled: 'post.stage.cancelled',
  failed: 'post.stage.failed',
})

/**
 * Map a Hub headlessSkill stage/status pair to its localized key.
 * @param {string | null | undefined} stage
 * @param {string | null | undefined} [status]
 * @returns {string}
 */
export function headlessStageLocaleKey(stage, status) {
  if (stage && STAGE_LOCALE_KEYS[stage]) return STAGE_LOCALE_KEYS[stage]
  if (status && STAGE_LOCALE_KEYS[status]) return STAGE_LOCALE_KEYS[status]
  return 'post.running'
}

/**
 * Filter a Hub event stream entry for one inspiration item's headless analysis job.
 * @param {{ type?: string, payload?: Record<string, any> } | null | undefined} event
 * @param {string | number | null | undefined} itemId
 * @returns {{
 *   targetKey: string,
 *   status: string,
 *   stage: string,
 *   jobId: string,
 *   model: string,
 *   error: string,
 *   errorCode: string,
 *   terminal: boolean,
 * } | null}
 */
export function matchHeadlessSkillEvent(event, itemId) {
  if (!event || event.type !== 'omnimux:headless-skill') return null
  const payload = event.payload
  if (!payload || typeof payload !== 'object') return null
  if (payload.ownerPlugin !== 'omnimux-inspiration') return null
  const id = itemId == null ? '' : String(itemId)
  const targetId = typeof payload.targetId === 'string' ? payload.targetId : ''
  if (!id || !targetId.startsWith(`${id}:`)) return null
  const targetKey = targetId.slice(id.length + 1)
  if (!targetKey || targetKey.startsWith('translate:')) return null
  const status = typeof payload.status === 'string' ? payload.status : ''
  const stage = typeof payload.stage === 'string' ? payload.stage : status
  return {
    targetKey,
    status,
    stage,
    jobId: typeof payload.jobId === 'string' ? payload.jobId : '',
    model: typeof payload.model === 'string' ? payload.model : '',
    error: typeof payload.error === 'string' ? payload.error : '',
    errorCode: typeof payload.errorCode === 'string' ? payload.errorCode : '',
    terminal: status === 'done' || status === 'failed' || status === 'cancelled',
  }
}

function normalizedBodyText(item) {
  return getPostBody(item).replace(/\r\n/g, '\n').trim()
}

/** Stable React/identity key across cloud-to-local URL canonicalization. */
export function stablePostKey(item) {
  if (!item || typeof item !== 'object') return ''
  const rawUrl = typeof item.source_url === 'string' ? item.source_url.trim() : ''
  if (rawUrl) return getCanonicalItemKey(rawUrl).key || normalizeUrl(rawUrl) || rawUrl
  return item.id == null ? '' : String(item.id)
}

/** Identify whether two post rows refer to the same item, including cloud-to-local promotion. */
export function samePostIdentity(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (a.id != null && b.id != null && String(a.id) === String(b.id)) return true
  const urlA = typeof a.source_url === 'string' ? a.source_url.trim() : ''
  const urlB = typeof b.source_url === 'string' ? b.source_url.trim() : ''
  return Boolean(urlA && urlB && isSameSocialContent(urlA, urlB))
}

/** Allow same-id updates or cloud-to-local promotion updates for the currently viewed post. */
export function isCurrentPostOrPromoted(currentRow, nextRow) {
  if (!nextRow || typeof nextRow !== 'object') return false
  if (!currentRow || currentRow.id == null) return true
  if (nextRow.id != null && String(nextRow.id) === String(currentRow.id)) return true
  if (currentRow.is_local === false && nextRow.is_local !== false) {
    const currentUrl = typeof currentRow.source_url === 'string' ? currentRow.source_url.trim() : ''
    const nextUrl = typeof nextRow.source_url === 'string' ? nextRow.source_url.trim() : ''
    if (!currentUrl || !nextUrl || samePostIdentity(currentRow, nextRow)) return true
  }
  return false
}

/** Keep the detail view mounted under one stable key while a cloud item promotes locally. */
export function resolveDetailMountKey(identityState, promotedTargetId, item) {
  const fallbackKey = stablePostKey(item)
  if (!identityState?.key || !item) return { key: fallbackKey, item: item || null, resetPromoted: false }
  if (identityState.item === item) return { key: identityState.key, item, resetPromoted: false }
  const itemId = item.id == null ? '' : String(item.id)
  const same = samePostIdentity(identityState.item, item) || Boolean(promotedTargetId && itemId === promotedTargetId)
  if (same) return { key: identityState.key, item, resetPromoted: false }
  return { key: fallbackKey, item, resetPromoted: true }
}

/** Check whether an analysis target remains valid after saving/promoting the post. */
export function isTargetMediaCompatible(prevItem, savedRow, target) {
  if (target?.scope !== 'media') return true
  const prevMedia = getPostMedia(prevItem)
  const nextMedia = getPostMedia(savedRow)
  const prevAsset = prevMedia.find((asset) => asset.index === target.media_index)
  const nextAsset = nextMedia.find((asset) => asset.index === target.media_index)
  if (!prevAsset || !nextAsset || prevAsset.type !== nextAsset.type) return false
  if (prevItem?.is_local === false && savedRow?.is_local !== false) {
    return prevMedia.length === nextMedia.length
  }
  return prevAsset.url === nextAsset.url
}

/**
 * Evaluate whether promoting/reloading a post invalidates any user-selected
 * creation reference. Unselected media localization never blocks body-only
 * or still-compatible selections, and valid choices stay checked on review.
 */
export function assessPromotionDraft(prevItem, savedRow, currentDraft) {
  const promoted = String(savedRow?.id ?? '') !== String(prevItem?.id ?? '')
  const isPromotion = prevItem?.is_local === false && savedRow?.is_local !== false
  const bodyChanged = normalizedBodyText(prevItem) !== normalizedBodyText(savedRow)
  const prevMedia = getPostMedia(prevItem)
  const nextMedia = getPostMedia(savedRow)
  const savedSlots = analysisMediaItems(savedRow)
  const originalClips = Array.isArray(currentDraft?.clips) ? currentDraft.clips : []
  const keptRefs = []
  let requiresReview = false

  for (const ref of Array.isArray(currentDraft?.references) ? currentDraft.references : []) {
    if (!ref || typeof ref !== 'object') {
      requiresReview = true
      continue
    }
    if (ref.kind === 'body') {
      if (!getPostBody(savedRow).trim()) {
        requiresReview = true
        continue
      }
      if (bodyChanged) requiresReview = true
      keptRefs.push({ kind: 'body' })
      continue
    }
    if (ref.kind === 'media') {
      const prevAsset = prevMedia.find((asset) => asset.index === ref.media_index)
      const nextAsset = nextMedia.find((asset) => asset.index === ref.media_index)
      const slot = Number.isInteger(ref.media_index) ? savedSlots[ref.media_index] : null
      if (!nextAsset || !slot || (prevAsset && prevAsset.type !== nextAsset.type)) {
        requiresReview = true
        continue
      }
      if (nextAsset.type === 'video') {
        const clip = originalClips.find((entry) => entry?.media_index === ref.media_index)
        const duration = Number(nextAsset.duration || savedRow?.duration)
        if (clip && clip.end_seconds !== '' && duration > 0 && Number(clip.end_seconds) > duration) {
          requiresReview = true
        }
      }
      if (isPromotion) {
        if (!prevAsset || prevMedia.length !== nextMedia.length) requiresReview = true
      } else if (!prevAsset || nextAsset.url !== prevAsset.url) {
        requiresReview = true
      }
      keptRefs.push({ kind: 'media', media_index: ref.media_index })
      continue
    }
    if (ref.kind === 'analysis') {
      const entry = resolveCreationAnalysis(savedRow, ref)
      if (!entry) {
        requiresReview = true
        continue
      }
      keptRefs.push({
        kind: 'analysis',
        scope: ref.scope,
        ...(ref.scope === 'media' ? { media_index: ref.media_index } : {}),
        input_fingerprint: entry.input_fingerprint,
        result_snapshot: entry.result,
      })
      continue
    }
    requiresReview = true
  }

  const keptVideoIndexes = new Set(
    keptRefs
      .filter((ref) => ref.kind === 'media' && nextMedia.find((asset) => asset.index === ref.media_index)?.type === 'video')
      .map((ref) => ref.media_index),
  )
  const keptClips = originalClips
    .filter((clip) => keptVideoIndexes.has(clip?.media_index))
    .map((clip) => ({ ...clip }))

  const baseDraft = { ...(currentDraft || {}), references: keptRefs, clips: keptClips }
  let nextDraft = reconcileCreationDraft(savedRow, baseDraft)
  if (!requiresReview && currentDraft?.manual === true) {
    nextDraft = confirmCreationDraftBasis(savedRow, nextDraft)
  }

  return { nextDraft, requiresReview, bodyChanged, promoted }
}
