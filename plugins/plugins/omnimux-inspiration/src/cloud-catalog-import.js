import { basename } from 'node:path'
import { alignMediaExtension, detectExt, downloadMedia, isKnownUnrenderableCover, saveMediaResponse } from './downloader.js'
import { analysisMediaItems, hasRenderableLegacyAnalysis } from './analysis-input.js'
import { IMPORT_STAGES } from './import-status.js'
import { detectPlatformFromUrl } from './url-normalizer.js'
import { isPublicHttpUrl, isReviewedSocialMediaCdnHost } from './url-policy.js'
import { localMediaPaths } from './local-store.js'
import {
  asText,
  authorFromLayer,
  durationFromLayer,
  firstPublicHttpUrl,
  firstText,
  publishedAtFromLayer,
  resolvedUrlFromLayer,
  statsFromLayer,
} from './social-meta-parser.js'
import {
  DEGRADE_REASON,
  buildImportRecord,
  checkResolvedDuplicate,
  createAbortError,
  extractVideoPosterBestEffort,
  maybeAnalyze,
  persistImportedRecord,
  removeQuietly,
  reportStage,
} from './import-persistence.js'

function isCloudAuthError(err) {
  return err?.code === 'needs-omnimux' || err?.httpStatus === 401 || err?.status === 401
}

function cloudAuthFailure(args, err) {
  const detail = typeof args.formatErrorMessage === 'function' ? args.formatErrorMessage(err) : ''
  return {
    status: 401,
    body: {
      error: detail || '需要登录 OmniMux 账号，请在 设置 → 个人资料 中登录',
      code: 'needs-omnimux',
    },
  }
}

export function isCloudCatalogMediaPath(value) {
  if (typeof value !== 'string') return false
  if (value.startsWith('/omnimux/inspiration/media/') || value.startsWith('/api/inspiration/v1/media/')) {
    return true
  }
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false
  const parsed = new URL(value)
  const host = parsed.hostname.toLowerCase()
  return (host === 'omnimux.ai' || host === 'www.omnimux.ai')
    && parsed.pathname.startsWith('/api/inspiration/v1/media/')
}

function isValidCloudRelativeKey(key) {
  if (!key || key.startsWith('/') || /[\u0000-\u001f\u007f\\?#]/.test(key)) return false
  const segments = key.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return false
  try {
    const decoded = decodeURIComponent(key)
    if (/[\u0000-\u001f\u007f\\]/.test(decoded)) return false
    if (decoded.split('/').some((segment) => segment === '.' || segment === '..')) return false
  } catch (err) {
    console.debug?.('[omnimux-inspiration] invalid cloud media key encoding:', err?.message || err)
    return false
  }
  return true
}

export function normalizeCloudMediaAddress(raw) {
  if (typeof raw !== 'string') return ''
  const value = raw.trim()
  if (
    !value
    || /[\u0000-\u001f\u007f\\]/.test(value)
    || value.includes('..')
    || /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(value)
  ) {
    return ''
  }
  if (/^https?:\/\//i.test(value)) {
    if (isCloudCatalogMediaPath(value)) {
      const parsed = new URL(value)
      if (parsed.username || parsed.password || parsed.search || parsed.hash) return ''
      const suffix = parsed.pathname.slice('/api/inspiration/v1/media/'.length)
      return isValidCloudRelativeKey(suffix) ? value : ''
    }
    return isPublicHttpUrl(value) ? value : ''
  }
  if (/[?#]/.test(value)) return ''
  if (value.startsWith('/omnimux/inspiration/media/')) {
    const key = value.slice('/omnimux/inspiration/media/'.length)
    return isValidCloudRelativeKey(key) ? value : ''
  }
  if (value.startsWith('/api/inspiration/v1/media/')) {
    const key = value.slice('/api/inspiration/v1/media/'.length)
    return isValidCloudRelativeKey(key) ? `/omnimux/inspiration/media/${key}` : ''
  }
  if (value.startsWith('/') || /^[a-z][a-z\d+.-]*:/i.test(value)) return ''
  return isValidCloudRelativeKey(value) ? `/omnimux/inspiration/media/${value}` : ''
}

export function resolveCloudMediaAssets(item) {
  const rawMediaItems = Array.isArray(item?.media_items) ? item.media_items : []
  const rawMediaUrls = Array.isArray(item?.media_urls) ? item.media_urls : []
  const rawMediaKeys = Array.isArray(item?.media_keys) ? item.media_keys : []
  const declaredSources = rawMediaItems.length > 0
    ? rawMediaItems.map((entry) => entry?.url)
    : rawMediaUrls.length > 0
      ? rawMediaUrls
      : rawMediaKeys
  if (declaredSources.some((entry) => !normalizeCloudMediaAddress(entry))) {
    return { assets: [], invalidDeclared: true }
  }

  const analyzed = analysisMediaItems(item)
  if (rawMediaItems.length > 0 || analyzed.length > 0) {
    const normalized = analyzed
      .map((entry) => ({
        type: entry?.type === 'video' ? 'video' : 'image',
        url: normalizeCloudMediaAddress(entry?.url),
      }))
      .filter((entry) => Boolean(entry.url))
    return { assets: normalized, invalidDeclared: false }
  }

  const isImage = item?.type !== 'video' && (
    ['image', 'photo', 'gallery'].includes(String(item?.type || ''))
    || ['photo', 'gallery'].includes(String(item?.content_shape || ''))
    || item?.media_kind === 'image'
  )
  const assets = []
  const seen = new Set()
  const candidates = isImage
    ? [...rawMediaUrls, ...rawMediaKeys]
    : [item?.video_url, item?.video_key, ...rawMediaUrls, ...rawMediaKeys]
  const resolvedType = isImage ? 'image' : 'video'
  for (const candidate of candidates) {
    const url = normalizeCloudMediaAddress(candidate)
    if (!url || seen.has(url)) continue
    seen.add(url)
    assets.push({ type: resolvedType, url })
  }
  return { assets, invalidDeclared: false }
}

async function downloadCloudAsset(assetUrl, destDir, opts, catalog, args) {
  const extHint = detectExt(
    assetUrl.startsWith('/') ? `https://omnimux.invalid${assetUrl}` : assetUrl,
    opts.defaultExt,
  )
  if (isCloudCatalogMediaPath(assetUrl)) {
    const response = await catalog.fetchMedia(assetUrl, { signal: args.signal })
    return saveMediaResponse(response, assetUrl, destDir, {
      prefix: opts.prefix,
      ext: extHint,
      signal: args.signal,
    })
  }
  return downloadMedia(assetUrl, destDir, {
    prefix: opts.prefix,
    fetcher: args.fetcher,
    resolver: args.resolver,
    allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
    signal: args.signal,
  })
}

async function downloadCloudCoverBestEffort(args, meta, localPaths, catalog) {
  if (args.signal?.aborted) {
    if (localPaths?.video) removeQuietly(localPaths.video)
    throw createAbortError()
  }
  if (!meta.cover_url) return { path: '', renderable: null }
  try {
    const saved = await downloadCloudAsset(
      meta.cover_url,
      args.paths.coversDir,
      { prefix: 'cover_', defaultExt: '.jpg' },
      catalog,
      args,
    )
    const aligned = alignMediaExtension(saved)
    if (isKnownUnrenderableCover(aligned)) {
      removeQuietly(aligned)
      return { path: '', renderable: false }
    }
    localPaths.cover = aligned
    return { path: aligned, renderable: true }
  } catch (err) {
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || args.signal?.aborted) {
      for (const path of localMediaPaths(localPaths)) removeQuietly(path)
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    if (isCloudAuthError(err)) throw err
    console.warn?.('[omnimux-inspiration] cloud cover download best-effort failed:', err?.message || err)
    return { path: '', renderable: null }
  }
}

async function downloadCloudMediaBundle(args, meta, catalog) {
  if (args.signal?.aborted) throw createAbortError()
  /** @type {Record<string, string>} */
  const localPaths = {}
  /** @type {Array<{ type: 'video' | 'image', url: string }>} */
  const mediaItems = []
  let localVideoPath = ''
  let firstImagePath = ''
  let videoCount = 0
  let imageCount = 0
  try {
    for (const item of meta.media_items) {
      if (args.signal?.aborted) throw createAbortError()
      const isVideo = item.type === 'video'
      const number = isVideo ? ++videoCount : ++imageCount
      const key = isVideo ? (number === 1 ? 'video' : `video_${number}`) : `image_${number}`
      const folder = isVideo ? 'videos' : 'images'
      let saved = await downloadCloudAsset(
        item.url,
        isVideo ? args.paths.videosDir : args.paths.imagesDir,
        { prefix: isVideo ? 'video_' : 'image_', defaultExt: isVideo ? '.mp4' : '.jpg' },
        catalog,
        args,
      )
      localPaths[key] = saved
      if (!isVideo) {
        saved = alignMediaExtension(saved)
        localPaths[key] = saved
        if (isKnownUnrenderableCover(saved)) throw new Error('该图片格式暂不支持预览')
        firstImagePath ||= saved
      } else {
        localVideoPath ||= saved
      }
      mediaItems.push({ type: item.type, url: `/omnimux/inspiration/local/media/${folder}/${basename(saved)}` })
    }
    if (args.signal?.aborted) throw createAbortError()
    let cover = { path: '', renderable: null }
    const imageCover = meta.media_items.findIndex((item) => item.type === 'image' && item.url === meta.cover_url)
    if (imageCover >= 0) {
      const imageIndex = meta.media_items.slice(0, imageCover + 1).filter((item) => item.type === 'image').length
      cover = { path: localPaths[`image_${imageIndex}`], renderable: true }
      localPaths.cover = cover.path
    } else {
      cover = await downloadCloudCoverBestEffort(args, meta, localPaths, catalog)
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
    return { media: { localPaths, mediaItems, localVideoPath, localCoverPath: cover.path, coverRenderable: cover.renderable } }
  } catch (err) {
    for (const path of localMediaPaths(localPaths)) removeQuietly(path)
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR' || args.signal?.aborted) {
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    if (isCloudAuthError(err)) return { error: cloudAuthFailure(args, err) }
    console.warn?.('[omnimux-inspiration] cloud media localization failed, falling back:', err?.message || err)
    return { error: null }
  }
}

/**
 * Localize an inspiration entry directly from the OmniMux cloud catalog when available.
 * @param {Record<string, any>} args
 */
export async function localizeFromCloudCatalog(args) {
  const catalog = typeof args.inspirationCatalog === 'function'
    ? args.inspirationCatalog()
    : args.inspirationCatalog
  if (!catalog || typeof catalog.getItem !== 'function' || typeof catalog.fetchMedia !== 'function') {
    return null
  }
  let item
  try {
    item = await catalog.getItem(args.cloudId, { signal: args.signal })
  } catch (err) {
    if (args.signal?.aborted || err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR')
        ? err
        : createAbortError('This operation was aborted', err)
    }
    if (isCloudAuthError(err)) return cloudAuthFailure(args, err)
    console.warn?.('[omnimux-inspiration] cloud catalog lookup failed, falling back:', err?.message || err)
    return null
  }
  if (!item || typeof item !== 'object') return null

  const { assets: mediaAssets, invalidDeclared } = resolveCloudMediaAssets(item)
  if (invalidDeclared) return null

  const rawCover = item.cover_key ?? item.cover_url ?? ''
  const coverUrl = normalizeCloudMediaAddress(rawCover)
  const resolvedUrl = resolvedUrlFromLayer(item) || asText(item.source_url)
  const effectiveSourceUrl = args.rawUrl || resolvedUrl
  const platform = args.platform
    || asText(item.source_platform || item.platform)
    || (effectiveSourceUrl
      ? (typeof args.detectPlatformFromUrl === 'function'
          ? args.detectPlatformFromUrl(effectiveSourceUrl)
          : detectPlatformFromUrl(effectiveSourceUrl))
      : '')
  const cloudTags = Array.isArray(item.tags)
    ? item.tags.map((tag) => (typeof tag === 'string' ? tag.trim() : '')).filter(Boolean)
    : []
  const mergedTags = [...new Set([...(Array.isArray(args.customTags) ? args.customTags : []), ...cloudTags])]
  const title = firstText([item.title, item.caption, item.content])
  const text = firstText([item.content, item.caption, item.body, item.text])
  const meta = {
    title,
    excerpt: firstText([item.excerpt]).slice(0, 600),
    content_shape: asText(item.content_shape),
    favicon_url: firstPublicHttpUrl([item.favicon_url, item.favicon]),
    text,
    category: asText(item.category),
    country_code: asText(item.country_code),
    views: typeof item.views === 'number' && Number.isFinite(item.views) ? item.views : undefined,
    traffic_type: asText(item.traffic_type),
    cover_url: coverUrl,
    video_url: mediaAssets.find((entry) => entry.type === 'video')?.url || '',
    images: mediaAssets.filter((entry) => entry.type === 'image').map((entry) => entry.url),
    media_items: mediaAssets,
    author: authorFromLayer(item),
    stats: statsFromLayer(item),
    duration: durationFromLayer(item),
    published_at: publishedAtFromLayer(item),
    resolvedUrl,
    has_metadata: Boolean(mediaAssets.length > 0 || coverUrl || title || text),
    unavailable_media: false,
  }
  if (!meta.has_metadata) return null

  if (args.signal?.aborted) throw createAbortError()
  const dup = checkResolvedDuplicate(args, meta)
  if (dup) return dup

  const hasMedia = meta.media_items.length > 0
  if (hasMedia) await reportStage(args, IMPORT_STAGES.DOWNLOADING)

  let media
  if (hasMedia) {
    const downloaded = await downloadCloudMediaBundle(args, meta, catalog)
    if (!downloaded.media) return downloaded.error || null
    media = downloaded.media
  } else {
    /** @type {Record<string, string>} */
    const coverLocalPaths = {}
    let cover
    try {
      cover = await downloadCloudCoverBestEffort(args, meta, coverLocalPaths, catalog)
    } catch (err) {
      if (isCloudAuthError(err)) return cloudAuthFailure(args, err)
      throw err
    }
    media = {
      localPaths: coverLocalPaths,
      mediaItems: [],
      localVideoPath: '',
      localCoverPath: cover.path,
      coverRenderable: cover.renderable,
    }
  }

  const scopedArgs = { ...args, platform, rawUrl: effectiveSourceUrl, customTags: mergedTags }
  try {
    if (args.signal?.aborted) throw createAbortError()
    const analysis = await maybeAnalyze(scopedArgs, media, meta)
    if (args.signal?.aborted) throw createAbortError()

    const persistedAnalysis = (!analysis.deconstruction && hasRenderableLegacyAnalysis(item.analysis))
      ? {
          ...analysis,
          deconstruction: typeof item.analysis === 'object'
            ? { ...item.analysis, source: 'cloud_catalog' }
            : { markdown: item.analysis, source: 'cloud_catalog' },
        }
      : analysis

    await reportStage(scopedArgs, IMPORT_STAGES.PERSISTING)
    const record = await persistImportedRecord(scopedArgs, buildImportRecord(scopedArgs, meta, media, persistedAnalysis))
    if (hasMedia) return { status: 200, body: { data: record } }
    return {
      status: 200,
      body: {
        data: record,
        media_degraded: true,
        degrade_reason: DEGRADE_REASON,
      },
    }
  } catch (err) {
    for (const path of localMediaPaths(media.localPaths)) removeQuietly(path)
    throw err
  }
}
