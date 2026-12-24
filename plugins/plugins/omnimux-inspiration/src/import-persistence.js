import { existsSync, unlinkSync } from 'node:fs'
import { alignMediaExtension, detectExt, downloadMedia, isKnownUnrenderableCover } from './downloader.js'
import { analyzeInspirationVideo } from './analyzer.js'
import { prepareAnalysis, runHeadlessVideoDeconstruct } from './scoped-analysis.js'
import { extractVideoPoster } from './media-export.js'
import { IMPORT_STAGES, IMPORT_STATUS_DEGRADED, IMPORT_STATUS_READY } from './import-status.js'
import { isReviewedSocialMediaCdnHost } from './url-policy.js'
import { localMediaPaths } from './local-store.js'
import { HTTP_URL_RE } from './social-meta-parser.js'

const DUPLICATE_ERROR = '该灵感素材已在库中，请勿重复导入'
export const DEGRADE_REASON = '该平台/该内容未提供可下载的视频直链，已按链接类型入库'

function fail(status, error) {
  return { status, body: { error } }
}

/**
 * Create a standard AbortError instance.
 * @param {string} [message]
 * @param {unknown} [cause]
 * @returns {Error & { code: string }}
 */
export function createAbortError(message = 'This operation was aborted', cause) {
  const err = new Error(message)
  err.name = 'AbortError'
  // @ts-ignore runtime property on Node Error
  err.code = 'ABORT_ERR'
  if (cause) err.cause = cause
  return /** @type {Error & { code: string }} */ (err)
}

function okExisting(existing) {
  const body = { data: existing, existing: true, is_duplicate: true }
  return { status: 200, body }
}

function conflictExisting(existing) {
  const body = {
    error: DUPLICATE_ERROR,
    data: existing,
    is_duplicate: true,
    upgradable: needsVideoUpgrade(existing),
  }
  return { status: 409, body }
}

/**
 * Build duplicate-import HTTP response (200 existing or 409 conflict).
 * @param {Record<string, any>} existing
 * @param {boolean} returnExisting
 */
export function duplicateBody(existing, returnExisting) {
  if (returnExisting) return okExisting(existing)
  return conflictExisting(existing)
}

/**
 * Complete galleries and videos are duplicates. Legacy image/link records
 * without a saved attachment collection can be re-resolved to obtain media.
 * @param {Record<string, any> | null | undefined} item
 * @returns {boolean}
 */
export function needsVideoUpgrade(item) {
  if (!item || typeof item !== 'object') return false
  if (item.media_items?.length > 0 && item.import_status === IMPORT_STATUS_READY) return false
  return item.type !== 'video'
}

/**
 * Check whether the resolved canonical URL collides with another existing row.
 * @param {Record<string, any>} args
 * @param {Record<string, any>} meta
 */
export function checkResolvedDuplicate(args, meta) {
  const resolvedUrl = meta.resolvedUrl
  if (!resolvedUrl || resolvedUrl === args.rawUrl || args.force) return null
  const secondExisting = args.store.findByUrl(resolvedUrl)
  if (!secondExisting) return null
  // The row being written is not a duplicate of itself, whether that is the
  // degraded row an upgrade replaces or the placeholder a background job owns.
  // Without this, an import whose resolved URL differs from the one the user
  // pasted (a short link, a `?utm=` variant) resolves to its own placeholder row
  // and answers 409 to its own job — leaving a row that never gets its media.
  if (args.upgradeId && secondExisting.id === args.upgradeId) return null
  return duplicateBody(secondExisting, args.returnExisting)
}

/**
 * Publish the stage a background import has reached, if anyone is listening.
 *
 * The synchronous import path passes no reporter, so this is a no-op there.
 * @param {Record<string, any>} args
 * @param {string} stage
 */
export async function reportStage(args, stage) {
  if (typeof args.progress !== 'function') return
  await args.progress(stage)
}

/** Drop a file that will never be served; a leftover is not worth failing an import over. */
export function removeQuietly(filePath) {
  if (!filePath || !existsSync(filePath)) return
  try {
    unlinkSync(filePath)
  } catch (err) {
    // Best effort: an unremovable temp file must not change the import outcome.
    console.debug?.('[omnimux-inspiration] temp media cleanup skipped:', err?.message || err)
  }
}

export async function extractVideoPosterBestEffort(args, localVideoPath, localPaths) {
  if (args.signal?.aborted) {
    if (localVideoPath) removeQuietly(localVideoPath)
    throw createAbortError()
  }
  if (!localVideoPath || !existsSync(localVideoPath)) return { path: '', renderable: null }
  try {
    const coversDir = args.paths?.coversDir
    if (!coversDir) return { path: '', renderable: null }
    const poster = await extractVideoPoster(localVideoPath, coversDir, {
      prefix: 'cover_',
      runFfmpeg: args.runFfmpeg,
      ffmpegResolver: typeof args.ffmpegResolver === 'function' ? args.ffmpegResolver() : args.ffmpegResolver,
    })
    if (args.signal?.aborted) {
      if (localVideoPath) removeQuietly(localVideoPath)
      if (poster) removeQuietly(poster)
      throw createAbortError()
    }
    if (poster && existsSync(poster)) {
      localPaths.cover = poster
      return { path: poster, renderable: true }
    }
  } catch (err) {
    if (args.signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      if (localVideoPath) removeQuietly(localVideoPath)
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    // Best-effort thumbnail extraction; fallback continues if ffmpeg fails
    console.warn?.('[omnimux-inspiration] best-effort poster extraction failed:', err?.message || err)
  }
  return { path: '', renderable: null }
}

/**
 * Cache the poster image of an imported item.
 *
 * `renderable` separates the three outcomes a caller has to tell apart, because
 * two of them leave `path` empty:
 * - `true`  — a file was saved and it is not known to be unrenderable (a raster
 *   image, or a format the sniffer does not name).
 * - `false` — the saved bytes are positively *not* renderable by a browser (a
 *   HEIC cover is the case this exists for). The file is removed, and the caller
 *   must not fall back to the remote `cover_url` either: it is the same
 *   undecodable payload, so the only honest answer is "this item has no cover".
 * - `null`  — nothing was saved at all (no URL, or the transfer failed). The
 *   remote URL stays a legitimate fallback here.
 * @param {Record<string, any>} args
 * @param {Record<string, any>} meta
 * @param {Record<string, string>} localPaths
 * @returns {Promise<{ path: string, renderable: boolean | null }>}
 */
async function downloadCoverBestEffort(args, meta, localPaths) {
  if (args.signal?.aborted) {
    if (localPaths?.video) removeQuietly(localPaths.video)
    throw createAbortError()
  }
  if (!meta.cover_url || !HTTP_URL_RE.test(meta.cover_url)) return { path: '', renderable: null }
  try {
    const saved = await downloadMedia(meta.cover_url, args.paths.coversDir, {
      prefix: 'cover_',
      ext: detectExt(meta.cover_url, '.jpg'),
      fetcher: args.fetcher,
      resolver: args.resolver,
      allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
      signal: args.signal,
    })
    // The URL is only a hint; the bytes decide the stored name and whether any
    // browser can use the file at all.
    const aligned = alignMediaExtension(saved)
    if (isKnownUnrenderableCover(aligned)) {
      removeQuietly(aligned)
      return { path: '', renderable: false }
    }
    localPaths.cover = aligned
    return { path: aligned, renderable: true }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || args.signal?.aborted) {
      if (localPaths?.video) removeQuietly(localPaths.video)
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    return { path: '', renderable: null }
  }
}

/** Download all attachments atomically; optional posters do not count as assets. */
export async function downloadImportMedia(args, meta) {
  if (args.signal?.aborted) throw createAbortError()
  /** @type {Record<string, string>} */
  const localPaths = {}
  /** @type {Array<{ type: 'video' | 'image', url: string }>} */
  const mediaItems = []
  let localVideoPath = ''
  let firstImagePath = ''
  let videoCount = 0
  let imageCount = 0
  let downloadingType = 'video'
  try {
    for (const item of meta.media_items) {
      if (args.signal?.aborted) throw createAbortError()
      downloadingType = item.type
      const isVideo = item.type === 'video'
      const number = isVideo ? ++videoCount : ++imageCount
      const key = isVideo ? (number === 1 ? 'video' : `video_${number}`) : `image_${number}`
      const folder = isVideo ? 'videos' : 'images'
      let saved = await downloadMedia(item.url, isVideo ? args.paths.videosDir : args.paths.imagesDir, {
        prefix: isVideo ? 'video_' : 'image_',
        fetcher: args.fetcher,
        resolver: args.resolver,
        allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
        signal: args.signal,
      })
      localPaths[key] = saved
      if (!isVideo) {
        saved = alignMediaExtension(saved)
        localPaths[key] = saved
        if (isKnownUnrenderableCover(saved)) throw new Error('该图片格式暂不支持预览')
        firstImagePath ||= saved
      } else {
        localVideoPath ||= saved
      }
      mediaItems.push({ type: item.type, url: `/omnimux/inspiration/local/media/${folder}/${saved.split('/').pop()}` })
    }
    if (args.signal?.aborted) throw createAbortError()
    let cover = { path: '', renderable: null }
    const imageCover = meta.media_items.findIndex((item) => item.type === 'image' && item.url === meta.cover_url)
    if (imageCover >= 0) {
      const imageIndex = meta.media_items.slice(0, imageCover + 1).filter((item) => item.type === 'image').length
      cover = { path: localPaths[`image_${imageIndex}`], renderable: true }
      localPaths.cover = cover.path
    } else {
      cover = await downloadCoverBestEffort(args, meta, localPaths)
    }
    if (!cover.path && localVideoPath) {
      const poster = await extractVideoPosterBestEffort(args, localVideoPath, localPaths)
      if (poster.path) cover = poster
    }
    if (!cover.path && firstImagePath) {
      cover = { path: firstImagePath, renderable: true }
      localPaths.cover = firstImagePath
    }
    if (args.signal?.aborted) throw createAbortError()
    return { localPaths, mediaItems, localVideoPath, localCoverPath: cover.path, coverRenderable: cover.renderable }
  } catch (err) {
    for (const path of localMediaPaths(localPaths)) removeQuietly(path)
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || args.signal?.aborted) {
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') ? err : createAbortError('This operation was aborted', err)
    }
    const kind = downloadingType === 'image' ? '图片' : '视频'
    return { error: fail(502, `${kind}素材下载落盘失败: ${args.formatErrorMessage(err)}`) }
  }
}

/** Degraded import: no video stream, so only the poster image is cached. */
export async function downloadImportCover(args, meta) {
  if (args.signal?.aborted) throw createAbortError()
  const localPaths = {}
  const cover = await downloadCoverBestEffort(args, meta, localPaths)
  if (args.signal?.aborted) {
    if (cover.path) removeQuietly(cover.path)
    throw createAbortError()
  }
  return { localPaths, mediaItems: [], localVideoPath: '', localCoverPath: cover.path, coverRenderable: cover.renderable }
}

/**
 * AI deconstruction, plus the stage report that describes it.
 *
 * The `analyzing` stage is published only once the analysis is genuinely about
 * to run — the same guard the analysis itself uses. A degraded import that never
 * reaches the model must not claim the AI is working on it.
 *
 * A failure is returned, never thrown: the video, the cover and the metadata are
 * already on disk by this point, so failing the whole import over the breakdown
 * would throw away a complete item the user has already waited for and make them
 * import it again to get it back. The caller decides how to record it — the
 * background job keeps the row and stores the reason, and the synchronous path
 * has always imported without a breakdown.
 * @param {Record<string, any>} args
 * @param {{ localVideoPath?: string, mediaItems?: Array<{ type: string, url: string }> }} media
 * @param {Record<string, any>} meta
 * @returns {Promise<{ deconstruction: Record<string, any> | null, error: string }>}
 */
export async function maybeAnalyze(args, media, meta) {
  if (args.signal?.aborted) throw createAbortError()
  if (!args.autoAnalyze || !media.localVideoPath) return { deconstruction: null, error: '' }
  await reportStage(args, IMPORT_STAGES.ANALYZING)
  // Prefer Hub `headlessSkill` whenever mounted (all production runs). Fall back
  // to `args.analyzeInspiration` (test seam) or legacy `videoAnalyzeTool` only
  // in isolated unit tests that do not supply `headlessSkill`.
  if (!args.analyzeInspiration) {
    const headlessSkill = typeof args.headlessSkill === 'function' ? args.headlessSkill() : args.headlessSkill
    if (headlessSkill && typeof headlessSkill.run === 'function') {
      const videoIndex = Math.max(0, (media.mediaItems || []).findIndex((entry) => entry.type === 'video'))
      return runHeadlessVideoDeconstruct({
        headlessSkill,
        item: {
          id: args.upgradeId || args.rawUrl || args.cloudId || 'import',
          title: meta.title || args.rawUrl || (args.cloudId ? `cloud:${args.cloudId}` : 'Untitled'),
          content: meta.text || '',
          tags: args.customTags,
          source_platform: args.platform,
          type: 'video',
          content_shape: 'video',
        },
        videoPath: media.localVideoPath,
        mediaIndex: videoIndex,
        targetId: `${args.upgradeId || args.rawUrl || args.cloudId || 'import'}:media:${videoIndex}`,
        signal: args.signal,
        formatErrorMessage: args.formatErrorMessage,
      })
    }
  }
  const analyze = args.analyzeInspiration || analyzeInspirationVideo
  const analysisResult = await analyze({
    videoPath: media.localVideoPath,
    title: meta.title || args.rawUrl || (args.cloudId ? `cloud:${args.cloudId}` : 'Untitled'),
    content: meta.text,
    tags: args.customTags,
    platform: args.platform,
    videoAnalyzeTool: args.videoAnalyzeTool,
    signal: args.signal,
  })
  if (args.signal?.aborted) throw createAbortError()
  if (analysisResult.deconstruction) return { deconstruction: analysisResult.deconstruction, error: '' }
  return {
    deconstruction: null,
    error: analysisResult.error || 'AI 视频拆解失败，请确保大模型视觉分析服务可用',
  }
}

/**
 * A saved video leads the preview; photo collections become images. A result
 * carrying only a poster and metadata remains a link.
 * @param {Record<string, any>} meta
 * @param {{ localVideoPath: string }} media
 * @returns {'video' | 'image' | 'link'}
 */
function resolveImportType(meta, media) {
  if (media.localVideoPath) return 'video'
  if (meta.images.length > 0) return 'image'
  if (!meta.title && !meta.text && meta.cover_url) return 'image'
  return 'link'
}

/**
 * The row an import settles as.
 *
 * `import_error` carries a failure the import survived — a breakdown that could
 * not be produced — and is `null` otherwise. It is deliberately not a synonym
 * for `import_status: failed`: this row holds a complete item, and the field is
 * what tells the user which part is missing.
 *
 * `auto_analyze` is re-stamped from the request so the stored choice survives the
 * completion. The placeholder carried it, but this record *replaces* that row
 * through `buildRow`, so leaving it out would reset the flag to its `true`
 * default and a retry would run the AI again for a user who asked it not to.
 * @param {Record<string, any>} args
 * @param {Record<string, any>} meta
 * @param {Record<string, any>} media
 * @param {{ deconstruction?: Record<string, any> | null, error?: string }} [analysis]
 */
export function buildImportRecord(args, meta, media, analysis = {}) {
  const coverName = media.localCoverPath ? media.localCoverPath.split('/').pop() : ''
  // A cover that was downloaded but cannot be rendered (HEIC, say) is not a
  // cover. Falling back to `meta.cover_url` there would re-publish the same
  // undecodable bytes as a remote URL, and every consumer would mount an image
  // that never paints — the card, the modal poster and the replicate attachment
  // all read this field. Only a *failed* download (`null`) keeps the remote
  // fallback, which is the pre-existing behaviour for a poster that has no local
  // copy.
  const imageCoverUrl = (media.mediaItems || []).find((item) => item.type === 'image' && item.url.endsWith(`/${coverName}`))?.url
  const cover_url = media.coverRenderable === false
    ? ''
    : coverName
      ? (imageCoverUrl || `/omnimux/inspiration/local/media/covers/${coverName}`)
      : meta.cover_url
  const type = resolveImportType(meta, media)
  const savedImageCount = (media.mediaItems || []).filter((item) => item.type === 'image').length
  const content_shape = meta.content_shape === 'article'
    ? 'article'
    : type === 'video' ? 'video'
      : savedImageCount > 1 ? 'gallery'
        : type === 'image' ? 'photo' : meta.text ? 'text' : 'link'
  /** @type {Record<string, any>} */
  const record = {
    ...(args.cloudId ? { cloud_id: args.cloudId } : {}),
    title: meta.title || args.rawUrl || (args.cloudId ? `cloud:${args.cloudId}` : 'Untitled'),
    content: meta.text,
    excerpt: meta.excerpt || '',
    favicon_url: meta.favicon_url || '',
    type,
    source_platform: args.platform,
    source_url: args.rawUrl || '',
    ...(meta.category ? { category: meta.category } : {}),
    ...(meta.country_code ? { country_code: meta.country_code } : {}),
    ...(typeof meta.views === 'number' && Number.isFinite(meta.views) ? { views: meta.views } : {}),
    ...(meta.traffic_type ? { traffic_type: meta.traffic_type } : {}),
    cover_url,
    media_items: media.mediaItems || [],
    media_urls: (media.mediaItems || []).filter((item) => item.type === 'video').map((item) => item.url),
    content_shape,
    local_paths: media.localPaths,
    tags: args.customTags,
    auto_analyze: args.autoAnalyze !== false,
    author: meta.author,
    stats: meta.stats,
    duration: meta.duration,
    published_at: meta.published_at,
    deconstruction: analysis.deconstruction ?? null,
    // This record is the completion of an import, so it settles the placeholder
    // the background path published: `ready` once every attachment was saved,
    // `degraded` when only metadata was obtained. A null stage stops a finished
    // row from rendering a running stage.
    import_status: media.mediaItems?.length ? IMPORT_STATUS_READY : IMPORT_STATUS_DEGRADED,
    import_stage: null,
    import_error: analysis.error || null,
  }
  if (args.autoAnalyze && media.localVideoPath) {
    const media_index = record.media_items.findIndex((item) => item.type === 'video')
    const selection = { scope: 'media', media_index, directions: ['content', 'expression', 'creative'] }
    const prepared = prepareAnalysis(record, selection, args.paths)
    const live = analysis.deconstruction?.source === 'live'
    const time = new Date().toISOString()
    record.analysis_results = { [`media:${media_index}`]: {
      ...selection, input_fingerprint: prepared.input_fingerprint,
      status: live ? 'done' : 'failed', source: live ? 'live' : 'legacy_unknown',
      model: analysis.deconstruction?.model || '', result: live ? analysis.deconstruction : null,
      error: live ? null : (analysis.error || '分析未取得真实模型结果，请重试'),
      started_at: time, analyzed_at: live ? time : null,
    } }
  }
  return record
}

/**
 * Write the imported record.
 *
 * A re-import that resolves an existing degraded row replaces it in place, so
 * the upgraded row keeps its id while the media it no longer references is
 * recycled instead of being orphaned on disk.
 * @param {{ store: any, upgradeId?: string }} args
 * @param {Record<string, any>} record
 * @returns {Promise<Record<string, any>>}
 */
export async function persistImportedRecord(args, record) {
  if (!args.upgradeId) return args.store.add(record)
  const replaced = await args.store.replace(args.upgradeId, record)
  return replaced || args.store.add(record)
}
