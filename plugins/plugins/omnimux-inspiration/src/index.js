import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { lstat, mkdir, realpath, rename, unlink } from 'node:fs/promises'
import { basename, extname, join, relative, resolve, sep } from 'node:path'
import { toSocialPlatformId } from 'dsh-ui-kit/social-platforms'
import { resolveDshHome, resolveInspirationPaths } from './paths.js'
import { createLocalStore } from './local-store.js'
import { moveInspirationToTrash, registerInspirationTrashRestorer, unlinkManagedInspirationFiles } from './trash-vault.js'
import {
  LOCAL_PREFIX,
  assertLocalWrite,
  authorizeExtensionInspirationRequest,
  corsOriginFor,
  createLocalInspirationDispatcher,
  formatErrorMessage,
  isExtensionBridgeAllowedPath,
  isExtensionBridgeAllowedRoute,
  isExtensionBridgeAuthorized,
  isLoopbackRemoteAddress,
  readJsonBody,
  sendJson,
  sendNoContent,
} from './http-routes.js'
import { capabilityOf, parseSocialMeta } from './social-meta-parser.js'
import { fallbackResolveSocial } from './scraper-fallback.js'
import { zh } from './client/locales.js'
import { resolveRivalPaths } from './rival/rival-paths.js'
import { createRivalAccountsStore } from './rival/rival-accounts-store.js'
import { createRivalRemote } from './rival/rival-remote.js'
import { createRivalRefreshScheduler } from './rival/rival-refresh.js'
import { createRivalAccountsService } from './rival/rival-accounts-service.js'
import { createRivalDispatcher, matchRivalRoute } from './rival/rival-routes.js'
import { registerRivalTools, RIVAL_TOOL_NAMES } from './rival/rival-agent-tools.js'
import { RIVAL_MEDIA_DIR_NAME } from './rival/constants.js'
import { registerInspirationSkills } from './inspiration-skills.js'
import { createTextCompleteAdapter, createVideoAnalyzeAdapter } from './hub-tools.js'
import { resolveInspirationLocalVideo } from './resolve-local-video.js'
import { createInspirationMediaProvider, resolveInspirationManagedMedia } from './media-provider.js'
import { JSON_TOOL_OUTPUT as jsonOut, createDomainGatedPromptText, getBilingualFallbackQuery, objectParams, requestRejection, sanitizeLosslessJson } from '../lib/host-kit.js'

export const name = 'omnimux-inspiration'
export const inject = ['tools']

export const INSPIRATION_TOOL_NAMES = [
  'inspiration_search',
  'inspiration_get',
  'inspiration_create',
  'inspiration_update',
  'inspiration_delete',
  'inspiration_favorite',
  ...RIVAL_TOOL_NAMES,
]

export { RIVAL_TOOL_NAMES }

/**
 * Platforms the OmniMux cloud catalog serves. Everything else (Facebook,
 * Threads, a self-registered domain slug) has no `(platform, capability)` pair,
 * so the cloud call is skipped and the user gets an actionable message instead
 * of an internal `unsupported social data pair …` error.
 */
const SUPPORTED_CLOUD_PLATFORMS = new Set([
  'tiktok',
  'instagram',
  'youtube',
  'x',
  'douyin',
  'xiaohongshu',
  'kuaishou',
  'bilibili',
  'wechat-channels',
])

const SUPPORTED_PLATFORM_HINT = 'TikTok / Instagram / YouTube / X / 抖音 / 小红书 / 快手 / 哔哩哔哩 / 微信视频号'
const EXPLORE_UPLOAD_PATH = `${LOCAL_PREFIX}/explore-attachments`
const EXPLORE_UPLOAD_DIR_NAME = 'explore-uploads'
const MAX_EXPLORE_UPLOAD_BYTES = 50 * 1024 * 1024
const EXPLORE_UPLOAD_MIME_TO_EXT = Object.freeze({
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
})
const EXPLORE_EXT_TO_MIME = Object.freeze({
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
})

/**
 * Sniff an allowed raster image or video container strictly from leading magic bytes.
 * Never trusts client-supplied `Content-Type` or filename extension.
 * @param {Buffer} bytes
 * @returns {'png' | 'jpg' | 'webp' | 'gif' | 'mp4' | 'webm' | 'mov' | ''}
 */
function sniffExploreUploadExt(bytes) {
  if (!bytes || bytes.length < 4) return ''
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return 'png'
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg'
  }
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'webp'
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return 'gif'
  }
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'webm'
  }
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = bytes.subarray(8, 12).toString('ascii').toLowerCase()
    if (brand === 'qt  ') return 'mov'
    return 'mp4'
  }
  return ''
}

function waitForDrainOrClose(ws) {
  return new Promise((resolveDone) => {
    const done = () => {
      ws.off?.('drain', done)
      ws.off?.('close', done)
      ws.off?.('error', done)
      resolveDone()
    }
    ws.once('drain', done)
    ws.once('close', done)
    ws.once('error', done)
  })
}

async function handleExploreAttachmentUpload(req, res, paths, signal, responseCors) {
  const rawMime = String(req.headers?.['content-type'] || '').split(';')[0].trim().toLowerCase()
  let decodedName = 'upload.bin'
  const rawFilename = req.headers?.['x-filename']
  if (typeof rawFilename === 'string' && rawFilename.trim()) {
    try {
      decodedName = basename(decodeURIComponent(rawFilename.trim())).replace(/[\0<>:"/\\|?*]/g, '_').slice(0, 180) || 'upload.bin'
    } catch {
      decodedName = 'upload.bin'
    }
  }
  if (rawMime && rawMime !== 'application/octet-stream' && !EXPLORE_UPLOAD_MIME_TO_EXT[rawMime]) {
    sendJson(res, 415, { error: '不支持的文件格式，仅允许 PNG/JPG/WebP/GIF 图片或 MP4/WebM/MOV 视频' }, responseCors)
    return
  }

  const contentLength = Number(req.headers?.['content-length'])
  if (Number.isFinite(contentLength) && contentLength > MAX_EXPLORE_UPLOAD_BYTES) {
    sendJson(res, 413, { error: '文件超过 50MB 上限' }, responseCors)
    return
  }

  await mkdir(paths.mediaDir, { recursive: true })
  const uploadDir = join(paths.mediaDir, EXPLORE_UPLOAD_DIR_NAME)
  try {
    const preStat = await lstat(uploadDir)
    if (preStat.isSymbolicLink() || !preStat.isDirectory()) {
      sendJson(res, 403, { error: 'forbidden upload directory' }, responseCors)
      return
    }
  } catch (preErr) {
    if (preErr?.code !== 'ENOENT') {
      sendJson(res, 403, { error: 'forbidden upload directory' }, responseCors)
      return
    }
    await mkdir(uploadDir, { recursive: true })
  }
  const postStat = await lstat(uploadDir)
  if (postStat.isSymbolicLink() || !postStat.isDirectory()) {
    sendJson(res, 403, { error: 'forbidden upload directory' }, responseCors)
    return
  }
  const mediaRootReal = await realpath(paths.mediaDir)
  const uploadDirReal = await realpath(uploadDir)
  const relDir = relative(resolve(mediaRootReal), resolve(uploadDirReal))
  if (!relDir || relDir === '..' || relDir.startsWith(`..${sep}`)) {
    sendJson(res, 403, { error: 'forbidden upload directory' }, responseCors)
    return
  }

  const fileId = `exp_${randomUUID().replace(/-/g, '')}`
  const tempPath = join(uploadDirReal, `.tmp_${fileId}`)

  let totalBytes = 0
  const headerChunks = []
  let headerBytes = 0
  const ws = createWriteStream(tempPath, { flags: 'wx' })
  const cleanupTemp = async () => {
    await unlink(tempPath).catch((err) => {
      if (err?.code !== 'ENOENT') {
        console.debug?.('[omnimux-inspiration] explore upload temp cleanup skipped:', err?.message || err)
      }
    })
  }

  try {
    await new Promise((resolveDone, rejectDone) => {
      let settled = false
      const failOnce = (err) => {
        if (settled) return
        settled = true
        ws.destroy()
        rejectDone(err)
      }
      const onAbort = () => failOnce(createAbortError('upload aborted'))
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
      ws.on('error', failOnce)
      ws.on('finish', () => {
        signal?.removeEventListener?.('abort', onAbort)
        if (!settled) {
          settled = true
          resolveDone()
        }
      })
      ;(async () => {
        try {
          for await (const chunk of req) {
            if (settled) break
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
            if (headerBytes < 64) {
              const slice = buf.subarray(0, 64 - headerBytes)
              headerChunks.push(slice)
              headerBytes += slice.length
            }
            totalBytes += buf.length
            if (totalBytes > MAX_EXPLORE_UPLOAD_BYTES) {
              const err = new Error('文件超过 50MB 上限')
              err.status = 413
              failOnce(err)
              return
            }
            if (!ws.write(buf)) {
              await waitForDrainOrClose(ws)
            }
          }
          if (!settled) ws.end()
        } catch (streamErr) {
          failOnce(streamErr)
        }
      })()
    })
    if (totalBytes === 0) {
      await cleanupTemp()
      sendJson(res, 400, { error: '上传文件为空' }, responseCors)
      return
    }
    const sniffedExt = sniffExploreUploadExt(Buffer.concat(headerChunks))
    const declaredExt = EXPLORE_UPLOAD_MIME_TO_EXT[rawMime] || ''
    if (!sniffedExt || (declaredExt && declaredExt !== sniffedExt)) {
      await cleanupTemp()
      sendJson(res, 415, { error: '不支持的文件内容或格式与声明不一致，仅允许 PNG/JPG/WebP/GIF 图片或 MP4/WebM/MOV 视频' }, responseCors)
      return
    }
    const storedName = `${fileId}.${sniffedExt}`
    const finalPath = join(uploadDirReal, storedName)
    await rename(tempPath, finalPath)
    sendJson(res, 201, {
      data: {
        id: fileId,
        name: decodedName,
        mimeType: EXPLORE_EXT_TO_MIME[sniffedExt],
        size: totalBytes,
        path: finalPath,
        url: `${LOCAL_PREFIX}/media/${EXPLORE_UPLOAD_DIR_NAME}/${storedName}`,
      },
    }, responseCors)
  } catch (err) {
    await cleanupTemp()
    if (err?.status === 413) {
      sendJson(res, 413, { error: err.message }, responseCors)
      return
    }
    if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
      sendJson(res, 499, { error: 'aborted' }, responseCors)
      return
    }
    console.warn('[omnimux-inspiration] explore upload failed:', err?.message || err)
    sendJson(res, 500, { error: '上传保存失败，请重试' }, responseCors)
  }
}

/**
 * Human-readable label for a platform slug, falling back to the slug itself.
 *
 * The client locale table is the single source of truth for these names, so the
 * failure message and the platform filter can never disagree about a platform.
 * @param {string} platform
 * @returns {string}
 */
export function platformDisplayName(platform) {
  const key = typeof platform === 'string' ? platform.trim().toLowerCase() : ''
  if (!key) return ''
  const localized = zh[`platform.${key}`]
  return typeof localized === 'string' && localized ? localized : key
}

/**
 * Whether a cloud/fallback social response carries usable content.
 *
 * `parseSocialMeta` is the single judge of that: the hub answers with an empty
 * sentinel (`{ text: null }`) when it has no content, and a key-count check would
 * count that sentinel as success and permanently skip the local fallback.
 * @param {unknown} data
 * @returns {boolean}
 */
export function hasSocialPayload(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  return parseSocialMeta(data).has_metadata
}

function createAbortError(message = 'This operation was aborted', cause) {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (cause) err.cause = cause
  return err
}

async function runFallback(fallback, params) {
  if (typeof fallback !== 'function') return null
  if (params?.signal?.aborted) throw createAbortError()
  try {
    return await fallback(params)
  } catch (err) {
    if (params?.signal?.aborted) {
      throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') ? err : createAbortError('This operation was aborted', err)
    }
    return null
  }
}

function socialFailureMessage({ platform, cloudUnsupported, cloudError, toolReady, socialOpsMessage }) {
  if (!platform || platform === 'unknown') {
    return `未能识别该链接所属平台，请确认链接来自 ${SUPPORTED_PLATFORM_HINT}、Facebook 或 Threads`
  }
  if (cloudUnsupported) {
    if (socialOpsMessage) return socialOpsMessage
    const name = platformDisplayName(platform) || platform
    // No import path accepts a bare media URL as `video_url`, so suggesting one
    // would send the user into a guaranteed-failing cloud call.
    return `${name} 暂不支持云端解析，请改用受支持平台（${SUPPORTED_PLATFORM_HINT}）的链接导入`
  }
  if (cloudError) return `OmniMux 云端社媒解析失败: ${formatErrorMessage(cloudError)}`
  if (!toolReady) {
    if (socialOpsMessage) return socialOpsMessage
    return 'OmniMux 社媒解析工具 (omnimux_social_data) 未就绪，请检查 omnimux 插件是否加载'
  }
  return socialOpsMessage || '未从该链接解析到内容，请确认链接是公开可访问的帖子/视频'
}

/**
 * Build the social fetcher consumed by the import pipeline.
 *
 * Order: `omnimuxSocial.collectPost` seam (zero cloud quota) →
 * Hub `socialData` seam (only for platforms the catalog serves) →
 * public no-key fallback resolver → actionable error that names the real reason
 * instead of a generic "check the link or network".
 * @param {{ resolveSocialData?: () => { fetch?: Function } | undefined, resolveSocialOps?: () => { collectPost?: Function, getDataCollectionCapabilities?: Function } | undefined, fallback?: Function }} [deps]
 */
export function createSocialFetcher({ resolveSocialData, resolveSocialOps, fallback = fallbackResolveSocial } = {}) {
  return async function socialFetcher({ platform, capability, url, signal }) {
    if (signal?.aborted) throw createAbortError()
    const cloudUnsupported = !SUPPORTED_CLOUD_PLATFORMS.has(platform)
    const resolvedCapability = capability || capabilityOf(platform)
    const socialOps = typeof resolveSocialOps === 'function' ? resolveSocialOps() : undefined
    let socialOpsMessage = ''

    if (socialOps && typeof socialOps.collectPost === 'function' && platform && platform !== 'unknown') {
      const socialSlug = toSocialPlatformId(platform)
      let platformSupported = true
      if (typeof socialOps.getDataCollectionCapabilities === 'function') {
        let caps = null
        try {
          caps = socialOps.getDataCollectionCapabilities()
        } catch (err) {
          caps = { error: err instanceof Error ? err.message : String(err) }
        }
        if (caps && typeof caps.then !== 'function' && Array.isArray(caps.platforms)) {
          platformSupported = caps.platforms.includes(platform) || caps.platforms.includes(socialSlug)
        }
      }
      if (platformSupported) {
        try {
          const opsRes = await socialOps.collectPost({
            platform: socialSlug,
            url,
            headless: true,
            autoClose: 'pool',
          })
          if (signal?.aborted) throw createAbortError()
          if (opsRes?.ok && hasSocialPayload(opsRes.data)) {
            return {
              platform,
              capability: resolvedCapability,
              source: 'omnimux_social',
              data: opsRes.data,
            }
          }
          if (typeof opsRes?.message === 'string' && opsRes.message.trim()) {
            socialOpsMessage = opsRes.message.trim()
          }
        } catch (err) {
          if (signal?.aborted) {
            throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') ? err : createAbortError('This operation was aborted', err)
          }
          socialOpsMessage = formatErrorMessage(err)
        }
      }
    }

    if (signal?.aborted) throw createAbortError()

    const socialData = cloudUnsupported || typeof resolveSocialData !== 'function' ? undefined : resolveSocialData()
    const seamReady = Boolean(socialData && typeof socialData.fetch === 'function')
    let cloudError = null

    if (seamReady) {
      try {
        const res = await socialData.fetch({ platform, capability: resolvedCapability, url }, { signal })
        if (res && hasSocialPayload(res.data)) return res
      } catch (err) {
        if (signal?.aborted) {
          throw (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') ? err : createAbortError('This operation was aborted', err)
        }
        // Only the caller's signal cancels the import. An upstream timeout can
        // also throw AbortError and must still reach the public resolver.
        cloudError = err
      }
    }

    if (signal?.aborted) throw createAbortError()

    const fallbackRes = await runFallback(fallback, { platform, capability: resolvedCapability, url, signal })
    if (fallbackRes && hasSocialPayload(fallbackRes.data)) return fallbackRes

    throw new Error(socialFailureMessage({ platform, cloudUnsupported, cloudError, toolReady: seamReady, socialOpsMessage }))
  }
}

/**
 * Node requests finish reading before their response finishes. Only an aborted
 * upload or a prematurely closed response cancels the work, not request close
 * or an adapter's undocumented `req.signal`.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
function trackRequestCancellation(req, res) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  const close = () => {
    if (!res.writableEnded) abort()
  }
  req.once('aborted', abort)
  res.once('close', close)
  if (req.aborted === true || (res.destroyed && !res.writableEnded)) abort()
  return {
    signal: controller.signal,
    dispose() {
      req.off('aborted', abort)
      res.off('close', close)
    },
  }
}

/**
 * @param {{
 *   tools: { register: (tool: object) => unknown, get?: (name: string) => any },
 *   get?: (name: string) => unknown,
 *   effect?: (factory: () => () => void, label?: string) => void,
 *   inject?: (deps: string[], callback: (inner: object) => void) => void,
 * }} ctx
 */
export function apply(ctx) {
  const paths = resolveInspirationPaths()
  const store = createLocalStore({ paths })
  void RIVAL_MEDIA_DIR_NAME
  registerInspirationSkills(ctx)

  const mountPrompt = (sp, promptCtx) => {
    if (!sp || typeof sp.section !== 'function') return
    const off = sp.section({
      name: 'inspiration:ops',
      order: 245,
      interpolate: false,
      text: createDomainGatedPromptText(
        ctx,
        'inspiration',
        'Use omnimux_catalog_search for fast cross-bucket discovery across creative templates, marketing presets, assets, and inspirations. Creative templates (omnimux_creative_templates_search, omnimux_creative_template_get) and marketing presets (omnimux_marketing_presets_search) live in this domain alongside local inspiration_* and cloud omnimux_inspiration_* tools. inspiration_get is local-only: pass cloud_items[].id to inspiration_create(cloud_id) to localize or call omnimux_inspiration_get. Use @inspiration/<id> or rival:<accountId>:<postId> refs for media tools. Setting all=true on inspiration_rival_refresh refreshes every tracked rival account.',
      ),
    })
    if (typeof off === 'function' && typeof promptCtx?.effect === 'function') {
      promptCtx.effect(() => off, 'omnimux-inspiration: prompt section')
    }
  }
  const directSp = typeof ctx.get === 'function' ? ctx.get('systemPrompt') : undefined
  if (directSp && typeof directSp.section === 'function') {
    mountPrompt(directSp, ctx)
  } else if (typeof ctx.inject === 'function') {
    ctx.inject(['systemPrompt'], (promptCtx) => {
      const sp = promptCtx.systemPrompt ?? promptCtx.get?.('systemPrompt')
      mountPrompt(sp, promptCtx)
    })
  }

  const rivalPaths = resolveRivalPaths({ paths })
  const rivalStore = createRivalAccountsStore({ paths: rivalPaths })

  const searchInspirations = async (args = {}, exec = {}) => {
    const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    const page = Math.max(1, Number(safeArgs.page) || 1)
    const pageSize = Math.max(1, Math.min(100, Number(safeArgs.limit) || 20))
    const listRes = store.list({
      q: safeArgs.query,
      platform: safeArgs.platform,
      type: safeArgs.type,
      tag: safeArgs.tag,
      category: safeArgs.category,
      country: safeArgs.country,
      sort: safeArgs.sort,
      traffic_type: safeArgs.traffic_type,
      views_min: safeArgs.views_min,
      duration_max: safeArgs.duration_max,
      is_favorite: safeArgs.is_favorite ? true : undefined,
      page,
      page_size: pageSize,
    })
    const items = Array.isArray(listRes?.items) ? listRes.items : []
    const mapped = items.map((item) => ({
      id: item.id,
      ...(item.cloud_id ? { cloud_id: item.cloud_id } : {}),
      title: item.title,
      platform: item.source_platform,
      type: item.type,
      url: item.source_url,
      tags: item.tags,
      is_favorite: item.is_favorite,
      hook_summary: typeof item.deconstruction === 'object' ? (item.deconstruction?.hook || null) : null,
      content: item.content || '',
      excerpt: item.excerpt || '',
      content_shape: item.content_shape || null,
      cover_url: item.cover_url || '',
      media_urls: Array.isArray(item.media_urls) ? item.media_urls : [],
      author: item.author || null,
      stats: item.stats || null,
      duration: typeof item.duration === 'number' ? item.duration : null,
      published_at: item.published_at || item.posted_at || item.created_at || null,
      favicon_url: item.favicon_url || '',
      media_count: Array.isArray(item.media_items) && item.media_items.length > 0
        ? item.media_items.length
        : (Array.isArray(item.media_urls) ? item.media_urls.length : 0),
    }))
    const catalog = typeof ctx.get === 'function' ? ctx.get('inspirationCatalog') : undefined
    const hasCloudFilters = Boolean(safeArgs.category || safeArgs.country || safeArgs.traffic_type || safeArgs.views_min != null || safeArgs.duration_max != null)
    const canQueryCloud = typeof catalog?.listItems === 'function'
    const wantCloud = safeArgs.include_cloud !== false
      && canQueryCloud
      && (safeArgs.include_cloud === true || hasCloudFilters || mapped.length < 3)
    /** @type {Record<string, unknown>} */
    const extraCloud = {}
    if (wantCloud) {
      const timeoutMs = Number.isFinite(exec?.timeoutMs) && exec.timeoutMs > 0 ? Math.floor(exec.timeoutMs) : 0
      const controller = new AbortController()
      let timedOut = false
      let timer = null
      const onOuterAbort = () => controller.abort(exec.signal?.reason)
      if (exec?.signal) {
        if (exec.signal.aborted) controller.abort(exec.signal.reason)
        else exec.signal.addEventListener?.('abort', onOuterAbort, { once: true })
      }
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          timedOut = true
          controller.abort(new Error(`cloud inspiration search timed out after ${timeoutMs}ms`))
        }, timeoutMs)
        timer.unref?.()
      }
      let onRaceAbort = null
      const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : 0
      const raceWithAbort = async (task) => {
        if (timeoutMs <= 0 && !exec?.signal) return task
        if (controller.signal.aborted) {
          throw controller.signal.reason || createAbortError('cloud inspiration search aborted')
        }
        const observed = Promise.resolve(task)
        observed.then(undefined, (err) => {
          if (controller.signal.aborted) {
            console.debug?.('[omnimux-inspiration] cloud inspiration promise settled after abort/timeout:', err instanceof Error ? err.message : String(err))
          }
        })
        try {
          return await Promise.race([
            observed,
            new Promise((_, reject) => {
              onRaceAbort = () => {
                reject(controller.signal.reason || createAbortError('cloud inspiration search aborted'))
              }
              if (controller.signal.aborted) {
                onRaceAbort()
                return
              }
              controller.signal.addEventListener('abort', onRaceAbort, { once: true })
            }),
          ])
        } finally {
          if (onRaceAbort) {
            controller.signal.removeEventListener('abort', onRaceAbort)
            onRaceAbort = null
          }
        }
      }
      try {
        if (controller.signal.aborted) {
          extraCloud.cloud_status = timedOut ? 'timeout' : 'aborted'
          extraCloud.cloud_error = timedOut
            ? `cloud inspiration search timed out after ${timeoutMs}ms`
            : 'cloud inspiration search aborted'
          if (safeArgs.include_cloud === true) {
            extraCloud.cloud_items = []
            extraCloud.cloud_count = 0
            extraCloud.cloud_total = 0
          }
          return sanitizeLosslessJson({
            count: mapped.length,
            items: mapped,
            inspirations: mapped,
            ...extraCloud,
          }, { undefinedProperty: 'null', nullishFallback: {} })
        }
        const baseQuery = {
          q: safeArgs.query,
          type: safeArgs.type,
          tag: safeArgs.tag,
          is_favorite: safeArgs.is_favorite ? true : undefined,
          category: safeArgs.category,
          country: safeArgs.country,
          sort: safeArgs.sort,
          traffic_type: safeArgs.traffic_type,
          views_min: safeArgs.views_min,
          duration_max: safeArgs.duration_max,
          page,
          page_size: pageSize,
        }
        let cloudRes = await raceWithAbort(catalog.listItems(baseQuery, { signal: controller.signal }))
        let cloudRows = Array.isArray(cloudRes?.items) ? cloudRes.items : []
        const trimmedQuery = typeof safeArgs.query === 'string' ? safeArgs.query.trim() : ''
        const hasRemainingBudget = deadline === 0 || deadline - Date.now() > 300
        if (cloudRows.length === 0 && trimmedQuery && !controller.signal.aborted && hasRemainingBudget) {
          const fallbackQ = getBilingualFallbackQuery(trimmedQuery)
          if (fallbackQ && fallbackQ !== trimmedQuery.toLowerCase()) {
            cloudRes = await raceWithAbort(catalog.listItems({ ...baseQuery, q: fallbackQ }, { signal: controller.signal }))
            cloudRows = Array.isArray(cloudRes?.items) ? cloudRes.items : []
          }
        }
        const localByCloudId = new Map()
        for (const localRow of store.readAll()) {
          if (typeof localRow?.cloud_id === 'string' && localRow.cloud_id.trim()) {
            localByCloudId.set(localRow.cloud_id.trim(), localRow.id)
          }
        }
        const cloudItems = cloudRows.map((row) => {
          const rawId = row?.id != null ? String(row.id).trim() : ''
          const mediaUrls = Array.isArray(row?.media_urls) ? row.media_urls : []
          const mediaKeys = Array.isArray(row?.media_keys) ? row.media_keys : []
          const mediaItems = Array.isArray(row?.media_items) ? row.media_items : []
          const hasCloudMedia = mediaUrls.length > 0
            || mediaKeys.length > 0
            || mediaItems.length > 0
            || Boolean(row?.video_url || row?.video_key)
          return {
            id: rawId,
            cloud_id: rawId,
            is_local: false,
            title: row?.title || '',
            platform: row?.source_platform || row?.platform || '',
            type: row?.type || '',
            url: row?.source_url || '',
            category: row?.category || '',
            country_code: row?.country_code || '',
            traffic_type: row?.traffic_type || '',
            tags: Array.isArray(row?.tags) ? row.tags : [],
            views: typeof row?.views === 'number' ? row.views : (Number(row?.stats?.views) || 0),
            duration: typeof row?.duration === 'number' ? row.duration : null,
            has_cloud_media: hasCloudMedia,
            cover_url: row?.cover_url || '',
            media_urls: mediaUrls,
            content: row?.content || '',
            author: row?.author || null,
            posted_at: row?.posted_at || row?.published_at || null,
            local_id: rawId ? (localByCloudId.get(rawId) || null) : null,
          }
        })
        extraCloud.cloud_status = 'ok'
        extraCloud.cloud_items = cloudItems
        extraCloud.cloud_count = cloudItems.length
        extraCloud.cloud_total = Number(cloudRes?.total) || cloudItems.length
      } catch (err) {
        console.debug?.('[omnimux-inspiration] cloud search failed:', err?.message || err)
        const isAuth = err?.code === 'needs-omnimux' || err?.status === 401
        const isAborted = !timedOut && Boolean(exec?.signal?.aborted)
        extraCloud.cloud_status = timedOut ? 'timeout' : (isAborted ? 'aborted' : (isAuth ? 'auth-required' : 'error'))
        extraCloud.cloud_error = timedOut
          ? `cloud inspiration search timed out after ${timeoutMs}ms`
          : (isAborted ? 'cloud inspiration search aborted' : formatErrorMessage(err))
        if (safeArgs.include_cloud === true) {
          extraCloud.cloud_items = []
          extraCloud.cloud_count = 0
          extraCloud.cloud_total = 0
        }
      } finally {
        if (onRaceAbort) controller.signal.removeEventListener('abort', onRaceAbort)
        if (timer) clearTimeout(timer)
        if (exec?.signal) exec.signal.removeEventListener?.('abort', onOuterAbort)
      }
    } else if (safeArgs.include_cloud !== false && !canQueryCloud) {
      extraCloud.cloud_status = 'unavailable'
    } else {
      extraCloud.cloud_status = 'skipped'
    }
    return sanitizeLosslessJson({
      count: mapped.length,
      items: mapped,
      inspirations: mapped,
      ...extraCloud,
    }, { undefinedProperty: 'null', nullishFallback: {} })
  }

  if (typeof ctx.provide === 'function') {
    ctx.provide('inspirationLibrary', {
      resolveLocalVideo: (ref) => resolveInspirationLocalVideo({ store, paths, rivalStore, rivalPaths }, ref),
      getInspiration: (id) => store.get(id),
      resolveManagedMedia: (refOrPath) => resolveInspirationManagedMedia({ store, paths, rivalStore, rivalPaths }, refOrPath),
      searchInspirations,
    })
  }

  const mountMediaProvider = (mediaCtx) => {
    const resolver = mediaCtx.mediaResolver ?? mediaCtx.get?.('mediaResolver')
    if (!resolver || typeof resolver.registerProvider !== 'function') return
    const provider = createInspirationMediaProvider({ store, paths, rivalStore, rivalPaths })
    const mount = () => resolver.registerProvider(provider)
    if (typeof mediaCtx.effect === 'function') mediaCtx.effect(mount, 'omnimux-inspiration: media resolver provider')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['mediaResolver'], mountMediaProvider)
  else mountMediaProvider(ctx)

  const mountTrashRestorer = (trashCtx) => {
    const assetTrash = trashCtx.assetTrash ?? trashCtx.get?.('assetTrash')
    if (!assetTrash || typeof assetTrash.registerRestorer !== 'function') return
    const mount = () => registerInspirationTrashRestorer({ assetTrash, store, paths })
    if (typeof trashCtx.effect === 'function') trashCtx.effect(mount, 'omnimux-inspiration: asset trash restorer')
    else if (typeof ctx.effect === 'function') ctx.effect(mount, 'omnimux-inspiration: asset trash restorer')
    else mount()
  }
  if (typeof ctx.inject === 'function') ctx.inject(['assetTrash'], mountTrashRestorer)
  else mountTrashRestorer(ctx)

  const resolveSocialData = () => (typeof ctx.get === 'function' ? ctx.get('socialData') : undefined)
  const resolveSocialOps = () => {
    const svc = typeof ctx.get === 'function' ? ctx.get('omnimuxSocial') : undefined
    return svc && typeof svc.collectProfile === 'function' ? svc : undefined
  }
  const socialFetcher = createSocialFetcher({ resolveSocialData, resolveSocialOps, fallback: fallbackResolveSocial })

  // Video analyze has no Hub seam; dispatch the registered `video_analyze`
  // tool through the host pipeline (policy, approval and audit included).
  const videoAnalyzeTool = createVideoAnalyzeAdapter({
    resolveTools: () => ctx.tools ?? (typeof ctx.get === 'function' ? ctx.get('tools') : undefined),
  })

  // One-shot text completion has a Hub seam with a single request argument.
  const textComplete = createTextCompleteAdapter({
    resolveTextComplete: () => (typeof ctx.get === 'function' ? ctx.get('textComplete') : undefined),
  })

  // ── 对标账号 (rival accounts) ─────────────────────────────────────────────
  // Wired here, at the single assembly point, so the module's dependencies are
  // visible in one place: the cloud seam is the hub's social-data tool, the
  // import link is the plugin's own import endpoint, and the HTTP ownership of
  // the rival prefix is handed to `dispatcher` (see below) rather than being
  // re-implemented in the server handler.
  const rivalRemote = createRivalRemote({ resolveSocialData, resolveSocialOps, logger: ctx.logger })
  let rivalService = null
  const rivalScheduler = createRivalRefreshScheduler({
    store: rivalStore,
    remote: rivalRemote,
    runCycle: (input) => rivalService.runCycle(input),
  })
  // The impossible-to-order pair: the service needs the inspiration dispatcher
  // (`importUrl` is "转成灵感") and the dispatcher needs the rival dispatcher,
  // which needs the service. The service is created first with a late-bound
  // `dispatcher` reference — `importUrl` only runs on a request, long after
  // `apply` has finished, so the binding is always resolved by then.
  let dispatcher = null
  rivalService = createRivalAccountsService({
    store: rivalStore,
    remote: rivalRemote,
    scheduler: rivalScheduler,
    paths: rivalPaths,
    fetcher: typeof ctx.get === 'function' ? ctx.get('fetcher') : undefined,
    resolver: typeof ctx.get === 'function' ? ctx.get('resolver') : undefined,
    importUrl: (payload) => dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: { ...payload, background: true },
    }),
  })
  // The rival prefix is a sub-path of this plugin's HTTP prefix, so the two
  // routers must agree on who answers it. `rivalDispatcher.owns()` is that
  // single decision: a request the rival module owns is handed to it *before*
  // the inspiration route table runs, and the inspiration table therefore never
  // sees (and never mis-reads) a rival path as an item id.
  const rivalDispatcher = createRivalDispatcher({
    service: rivalService,
    paths: rivalPaths,
    formatErrorMessage,
  })
  dispatcher = createLocalInspirationDispatcher({
    localStore: store,
    socialFetcher,
    videoAnalyzeTool,
    textComplete,
    headlessSkill: () => (typeof ctx.get === 'function' ? ctx.get('headlessSkill') : undefined),
    rivalDispatcher,
    videoProcess: () => (typeof ctx.get === 'function' ? ctx.get('videoProcess') : undefined),
    composerAttachments: () => (typeof ctx.get === 'function' ? ctx.get('composerAttachments') : undefined),
    ffmpegResolver: () => (typeof ctx.get === 'function' ? ctx.get('ffmpegResolver') : undefined),
    fetcher: typeof ctx.get === 'function' ? ctx.get('fetcher') : undefined,
    resolver: typeof ctx.get === 'function' ? ctx.get('resolver') : undefined,
    // Hub capability `inspirationShare` owns the cloud publish (upload assets →
    // publish). Resolved at request time: this plugin must not hold the gateway
    // key, build a publish payload, or fall back to a link of its own.
    inspirationShare: () => (typeof ctx.get === 'function' ? ctx.get('inspirationShare') : undefined),
    // Hub capability `inspirationCatalog` owns authenticated reads of cloud catalog
    // rows and media objects when promoting a cloud item into the local vault.
    inspirationCatalog: () => (typeof ctx.get === 'function' ? ctx.get('inspirationCatalog') : undefined),
    getAssetTrash: () => (typeof ctx.get === 'function' ? ctx.get('assetTrash') : undefined),
  })

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => {
      rivalScheduler.start()
      return () => rivalScheduler.stop()
    }, 'omnimux-inspiration-rival-scheduler')
  }

  const localAccessOptions = { dshHome: resolveDshHome() }

  const HOST_PREFIX = '/omnimux/inspiration/host'

  /**
   * Serve Host-only mutations under a dedicated `auth: 'required'` prefix so
   * DSH Host session admission runs in front of the handler without changing
   * the anonymous extension prefix.
   * @param {any} req
   * @param {any} res
   * @param {unknown} peer
   * @param {() => any} getConnection
   */
  const callHostEndpoint = async (req, res, peer, getConnection) => {
    const cancellation = trackRequestCancellation(req, res)
    try {
      const rejection = requestRejection(req, getConnection, peer, {
        onError: (err) => console.debug?.('[omnimux-inspiration] hostRequestRejection connection check:', err?.message || err),
      })
      if (rejection !== undefined) {
        sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
        return
      }
      const method = (req.method || 'GET').toUpperCase()
      const rawUrl = req.url || HOST_PREFIX
      const url = new URL(rawUrl, 'http://127.0.0.1')
      if (url.pathname !== HOST_PREFIX && !url.pathname.startsWith(`${HOST_PREFIX}/`)) {
        sendJson(res, 404, { error: 'not-found' })
        return
      }
      const rewrittenPath = `${LOCAL_PREFIX}${url.pathname.slice(HOST_PREFIX.length)}`
      let rivalRoute = null
      try {
        rivalRoute = matchRivalRoute(rewrittenPath)
      } catch {
        sendJson(res, 400, { error: 'invalid url path' })
        return
      }
      if (rivalRoute?.kind !== 'post-done') {
        sendJson(res, 404, { error: 'not-found' })
        return
      }
      if (method !== 'POST' && method !== 'DELETE') {
        sendJson(res, 405, { error: 'method-not-allowed' })
        return
      }
      cancellation.signal.throwIfAborted()
      const result = await dispatcher.dispatch({
        method,
        url: `${rewrittenPath}${url.search}`,
        body: undefined,
        signal: cancellation.signal,
      })
      sendJson(res, result.status, result.body)
    } catch (err) {
      if (res.destroyed) return
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        sendJson(res, 499, { error: 'aborted' })
        return
      }
      sendJson(res, 500, { error: 'internal error' })
    } finally {
      cancellation.dispose()
    }
  }

  /**
   * Serve one request under this plugin's HTTP prefix.
   *
   * The handler is deliberately routing-free: media streams, then everything
   * else goes to `dispatcher.dispatch`, whose first step is the rival check.
   * A second route table here is what leaves the rival prefix unreachable when
   * only one of the two is updated, so there is exactly one.
   * @param {any} req
   * @param {any} res
   */
  const callLocalEndpoint = async (req, res, peer, getConnection) => {
    const cancellation = trackRequestCancellation(req, res)
    const responseCors = corsOriginFor(req, localAccessOptions)
    try {
      // OPTIONS remains a protocol preflight only. Only same-origin or explicitly
      // authorized loopback extension origins receive CORS headers; never emit wildcard `*`.
      if ((req.method || '').toUpperCase() === 'OPTIONS') {
        sendNoContent(res, responseCors)
        return
      }
      const method = (req.method || 'GET').toUpperCase()
      const rawUrl = req.url || '/omnimux/inspiration/local'
      const url = new URL(rawUrl, 'http://127.0.0.1')
      let rivalRoute = null
      try {
        rivalRoute = matchRivalRoute(url.pathname)
      } catch (err) {
        console.debug?.('[omnimux-inspiration] invalid rival route path:', err?.message || err)
        sendJson(res, 400, { error: 'invalid url path' }, responseCors)
        return
      }
      if (rivalRoute?.kind === 'post-done' && (method === 'POST' || method === 'DELETE')) {
        // Host-only mutations must enter through the `auth: 'required'` host prefix.
        sendJson(res, 403, { error: 'host-route-required' })
        return
      }
      const isExtAdmitted = isExtensionBridgeAllowedRoute(method, url.pathname)
        && isExtensionBridgeAuthorized(req, localAccessOptions)
      try {
        assertLocalWrite(req, localAccessOptions)
      } catch (err) {
        console.debug?.('[omnimux-inspiration] local origin check refused:', err?.message || err)
        sendJson(res, 403, { error: 'not-local' })
        return
      }
      if (!isExtAdmitted) {
        const rejection = requestRejection(req, getConnection, peer, {
          onError: (err) => console.debug?.('[omnimux-inspiration] hostRequestRejection connection check:', err?.message || err),
        })
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: rejection === 503 ? 'auth-unavailable' : 'unauthorized' })
          return
        }
      }
      if (url.pathname.startsWith('/omnimux/inspiration/local/media/')) {
        // The rival media tree is a real subdirectory of `mediaDir`, so the
        // *existing* stream endpoint serves it (E14) and no second route for
        // files exists to drift out of date.
        await dispatcher.streamLocalMedia(req, res)
        return
      }
      if (method === 'POST' && url.pathname === EXPLORE_UPLOAD_PATH) {
        await handleExploreAttachmentUpload(req, res, paths, cancellation.signal, responseCors)
        return
      }
      // Read the JSON body only when the request carries one. Redundant for a
      // rival request (that dispatcher reads `req.body` and ignores it), harmless
      // for a DELETE, and it keeps the invalid-JSON answer on every write method.
      cancellation.signal.throwIfAborted()
      const wantsBody = req.method === 'POST' || req.method === 'PATCH'
      const body = wantsBody ? await readJsonBody(req, { signal: cancellation.signal }) : undefined
      cancellation.signal.throwIfAborted()
      if (wantsBody && body === null) {
        sendJson(res, 400, { error: 'invalid json' }, responseCors)
        return
      }
      const result = await dispatcher.dispatch({
        method: req.method || 'GET',
        url: rawUrl,
        body,
        signal: cancellation.signal,
      })
      sendJson(res, result.status, result.body, responseCors)
    } catch (err) {
      if (res.destroyed) return
      if (err?.name === 'AbortError' || err?.code === 'ABORT_ERR') {
        sendJson(res, 499, { error: 'aborted' }, responseCors)
        return
      }
      sendJson(res, 500, { error: 'internal error' }, responseCors)
    } finally {
      cancellation.dispose()
    }
  }

  // Mount HTTP server routes for /omnimux/inspiration/local and /omnimux/inspiration/host
  const mountHttp = (httpCtx) => {
    const webServer = httpCtx.webServer ?? httpCtx.get?.('webServer')
    if (!webServer || typeof webServer.register !== 'function') return
    const getConnection = () => httpCtx.get?.('connection') ?? ctx.get?.('connection')
    const authBus = typeof ctx.on === 'function' ? ctx : (typeof httpCtx.on === 'function' ? httpCtx : undefined)
    const offAuthorize = authBus
      ? authBus.on('webserver/authorize', (request, policy) => authorizeExtensionInspirationRequest(request, policy, localAccessOptions), { prepend: true })
      : undefined
    const dispose = webServer.register({
      kind: 'prefix',
      path: '/omnimux/inspiration/local',
      // Host UI reads/writes/media streams require an authenticated Host session (`auth: 'required'`).
      // Only verified loopback browser-extension bridge POST routes (carrying valid
      // X-OmniMux-Bridge-Token or allowlisted extension Origin over 127.0.0.1 / ::1)
      // resolve to `anonymous` so credentials:'omit' extension captures work without exposing
      // anonymous reads, deletions, or LAN access.
      auth: (request) => {
        const method = String(request?.method || 'GET').toUpperCase()
        const pathname = request?.url?.pathname || ''
        if (
          method === 'OPTIONS'
          && isExtensionBridgeAllowedPath(pathname)
          && isLoopbackRemoteAddress(request?.socket?.remoteAddress)
        ) {
          return 'anonymous'
        }
        if (isExtensionBridgeAllowedRoute(method, pathname) && isExtensionBridgeAuthorized(request, localAccessOptions)) {
          return 'anonymous'
        }
        return 'required'
      },
      async handler(req, res, peer) {
        // The promise must be returned: this handler is what the host awaits
        // before it treats the request as served, so a fire-and-forget call
        // would let the response finish before the body is written.
        return callLocalEndpoint(req, res, peer, getConnection)
      },
    })
    const disposeHost = webServer.register({
      kind: 'prefix',
      path: HOST_PREFIX,
      auth: 'required',
      async handler(req, res, peer) {
        return callHostEndpoint(req, res, peer, getConnection)
      },
    })
    if (typeof httpCtx.effect === 'function') {
      httpCtx.effect(() => () => {
        offAuthorize?.()
        dispose?.()
        disposeHost?.()
      }, 'omnimux-inspiration-http-routes')
    }
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], mountHttp)
  } else {
    mountHttp(ctx)
  }

  // Register Agent-facing Tools
  ctx.tools.register({
    name: 'inspiration_search',
    description: 'Search local and cloud inspiration items by keyword, platform (local only), type, category, country, traffic_type, views_min, duration_max, tag, sort, or favorites. Set include_cloud=true to always query cloud catalog alongside local records.',
    parameters: objectParams({
      query: { type: 'string', description: 'Search term for title, content, hook or tags' },
      platform: {
        type: 'string',
        enum: ['tiktok', 'instagram', 'youtube', 'x', 'douyin', 'xiaohongshu', 'kuaishou', 'bilibili', 'wechat-channels'],
        description: 'Platform filter',
      },
      type: { type: 'string', enum: ['video', 'image', 'link'], description: 'Item type filter' },
      tag: { type: 'string', description: 'Filter by specific tag' },
      category: { type: 'string', description: 'Optional category filter (e.g. digital)' },
      country: { type: 'string', description: 'Optional country code filter (e.g. US)' },
      sort: { type: 'string', enum: ['hot', 'new', 'views', 'fav'], description: 'Sort mode (default new)' },
      traffic_type: { type: 'string', enum: ['ad', 'organic'], description: 'Optional traffic filter' },
      views_min: { type: 'number', description: 'Optional minimum view count filter' },
      duration_max: { type: 'number', description: 'Optional maximum duration in seconds' },
      is_favorite: { type: 'boolean', description: 'Only return favorite items' },
      include_cloud: { type: 'boolean', description: 'Search cloud catalog too (default true while local matches < 3)' },
      page: { type: 'number', description: 'Page number (default 1)' },
      limit: { type: 'number', description: 'Max items per page (1-100, default 20)' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      return searchInspirations(args, exec)
    },
  })

  ctx.tools.register({
    name: 'inspiration_get',
    description: 'Get single inspiration details including five-dimension AI deconstruction report.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Inspiration item ID' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const item = store.get(safeArgs.id)
      if (!item) throw new Error(`Inspiration not found: ${safeArgs.id}`)
      return sanitizeLosslessJson({ item }, { undefinedProperty: 'null', nullishFallback: {} })
    },
  })

  ctx.tools.register({
    name: 'inspiration_create',
    description: 'Save a social media video URL or localize a cloud inspiration item (by cloud_id) into the local inspiration library with automatic media download. Use @inspiration/<id> with video_analyze, video_process, clip_look_media, or clip_edit for instant breakdown, inspection, and editing.',
    parameters: objectParams({
      url: {
        type: 'string',
        description: 'Social URL or share text (TikTok, Instagram, YouTube, X, Douyin, Xiaohongshu, Kuaishou, Bilibili, WeChat Channels)',
      },
      cloud_id: {
        type: 'string',
        description: 'Cloud inspiration catalog ID to localize directly from OmniMux R2 media without needing a public post URL',
      },
      tags: { type: 'array', items: { type: 'string' }, description: 'Custom tags' },
      auto_analyze: { type: 'boolean', description: 'Run AI five-dimension deconstruction (default true)' },
      return_existing: { type: 'boolean', description: 'Return the existing local record if already saved (defaults to true when cloud_id is provided)' },
    }),
    output: jsonOut,
    async execute(args, exec) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const url = typeof safeArgs.url === 'string' ? safeArgs.url.trim() : ''
      const cloudId = typeof safeArgs.cloud_id === 'number' && Number.isSafeInteger(safeArgs.cloud_id) && safeArgs.cloud_id > 0
        ? String(safeArgs.cloud_id)
        : (typeof safeArgs.cloud_id === 'string' ? safeArgs.cloud_id.trim() : '')
      if (!url && !cloudId) throw new Error('url or cloud_id is required')
      const returnExisting = safeArgs.return_existing !== undefined ? Boolean(safeArgs.return_existing) : Boolean(cloudId)
      const result = await dispatcher.dispatch({
        method: 'POST',
        url: '/omnimux/inspiration/local/import-url',
        body: {
          ...(url ? { url } : {}),
          ...(cloudId ? { cloud_id: cloudId } : {}),
          tags: safeArgs.tags || [],
          auto_analyze: safeArgs.auto_analyze !== false,
          return_existing: returnExisting,
        },
        signal: exec?.signal,
      })
      if (result.status === 499 || result.body?.error === 'aborted') {
        throw createAbortError()
      }
      if (result.status >= 400) throw new Error(result.body?.error || `HTTP ${result.status}`)
      const payload = result.body?.data || {}
      if (!result.body?.media_degraded) return sanitizeLosslessJson(payload, { undefinedProperty: 'null', nullishFallback: {} })
      return sanitizeLosslessJson({
        ...payload,
        media_degraded: true,
        degrade_reason: result.body.degrade_reason,
      }, { undefinedProperty: 'null', nullishFallback: {} })
    },
  })

  ctx.tools.register({
    name: 'inspiration_update',
    description: 'Update inspiration item metadata including title, content, tags, or favorite status.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Inspiration item ID' },
      title: { type: 'string', description: 'Updated title' },
      content: { type: 'string', description: 'Updated textual notes or script content' },
      tags: { type: 'array', items: { type: 'string' }, description: 'Updated tags array' },
      is_favorite: { type: 'boolean', description: 'Favorite status' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safeArgs.id === 'string' ? safeArgs.id.trim() : ''
      if (!id) throw new Error('id is required')
      const patch = {}
      if (typeof safeArgs.title === 'string') patch.title = safeArgs.title
      if (typeof safeArgs.content === 'string') patch.content = safeArgs.content
      if (Array.isArray(safeArgs.tags)) patch.tags = safeArgs.tags
      if (typeof safeArgs.is_favorite === 'boolean') patch.is_favorite = safeArgs.is_favorite
      const item = store.update(id, patch)
      return sanitizeLosslessJson({ ok: true, item }, { undefinedProperty: 'null', nullishFallback: {} })
    },
  })

  ctx.tools.register({
    name: 'inspiration_delete',
    description: 'Delete an inspiration item and recycle its local media cache. Destructive action requiring confirm=true.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Inspiration item ID' },
      confirm: {
        type: 'boolean',
        required: true,
        description: 'Must be true to confirm permanent deletion of the inspiration item',
      },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      if (safeArgs.confirm !== true) {
        throw Object.assign(new Error('inspiration_delete is destructive; confirm must be explicitly true'), {
          code: 'confirmation-required',
          status: 400,
        })
      }
      const id = typeof safeArgs.id === 'string' ? safeArgs.id.trim() : ''
      if (!id) throw new Error('id is required')
      const assetTrash = typeof ctx.get === 'function' ? ctx.get('assetTrash') : undefined
      if (assetTrash && typeof assetTrash.moveToTrash === 'function') {
        const raw = (store.readAll ? store.readAll() : []).find((item) => item.id === id)
        if (!raw) throw Object.assign(new Error(`inspiration ${id} not found`), { code: 'not-found', status: 404 })
        const moved = await moveInspirationToTrash({ assetTrash, item: raw, paths })
        const removed = await store.delete(id, { skipSystemTrash: true })
        await unlinkManagedInspirationFiles(moved.managedPaths, paths.mediaDir)
        return sanitizeLosslessJson({ ok: true, id: removed.id, deleted: true, trashedId: moved.trashedId }, { undefinedProperty: 'null', nullishFallback: {} })
      }
      const removed = await store.delete(id)
      return sanitizeLosslessJson({ ok: true, id: removed.id, deleted: true }, { undefinedProperty: 'null', nullishFallback: {} })
    },
  })

  ctx.tools.register({
    name: 'inspiration_favorite',
    description: 'Toggle or set the favorite status of an inspiration item.',
    parameters: objectParams({
      id: { type: 'string', required: true, description: 'Inspiration item ID' },
      is_favorite: { type: 'boolean', required: true, description: 'Favorite status to set (true or false)' },
    }),
    output: jsonOut,
    async execute(args) {
      const safeArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
      const id = typeof safeArgs.id === 'string' ? safeArgs.id.trim() : ''
      if (!id) throw new Error('id is required')
      const is_favorite = Boolean(safeArgs.is_favorite)
      const item = store.update(id, { is_favorite })
      return sanitizeLosslessJson({ ok: true, id: item.id, is_favorite: item.is_favorite }, { undefinedProperty: 'null', nullishFallback: {} })
    },
  })

  // The rival tools are registered last so the six original tools keep their
  // registration order — an order some callers already depend on.
  registerRivalTools(ctx.tools, rivalService)
}
