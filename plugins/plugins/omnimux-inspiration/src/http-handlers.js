import { existsSync } from 'node:fs'
import { basename } from 'node:path'
import { downloadMedia } from './downloader.js'
import { analyzeInspirationVideo } from './analyzer.js'
import {
  handleBodyTranslation,
  handleScopedAnalysis,
  handleScriptTranslation,
  recoverInterruptedAnalyses,
} from './scoped-analysis.js'
export { handleCancelAnalysis } from './scoped-analysis.js'
import { analysisMediaItems } from './analysis-input.js'
import { resolveFfmpegBinaryAsync } from './media-export.js'
import { isImportBlocked } from './import-status.js'
import { isReviewedSocialMediaCdnHost } from './url-policy.js'
import { extractScriptStructure } from './structure-script.js'
import { capabilityOf, parseSocialMeta } from './social-meta-parser.js'
export { CAPABILITY, capabilityOf, parseSocialMeta, socialPayloadLayers } from './social-meta-parser.js'
import {
  maybeEnsureVideoCover,
  maybeEnsureVideoCoverAsync,
  needsVideoCoverExtract,
  resolveContainedMediaFile,
} from './video-cover.js'
export { maybeEnsureVideoCover, resolveContainedMediaFile } from './video-cover.js'
import { cloudShareJobs, sweepStaleShares } from './share-handlers.js'
export { activeShares, cloudShareJobs, handleShare, shareMetaOf, sharePromptOf } from './share-handlers.js'
import { sweepStaleImports } from './import-handlers.js'
export { activeJobs, handleFetchMedia, handleImportUrl, importLocks, sweepStaleImports } from './import-handlers.js'

function fail(status, error) {
  return { status, body: { error } }
}

export async function handleList({ url, store, ffmpegResolver }) {
  sweepStaleImports(store)
  sweepStaleShares(store)
  const q = url.searchParams.get('q') || undefined
  const platform = url.searchParams.get('platform') || undefined
  const type = url.searchParams.get('type') || undefined
  const tag = url.searchParams.get('tag') || undefined
  const isFavorite = url.searchParams.get('is_favorite') || undefined
  const sort = url.searchParams.get('sort') || undefined
  const page = parseInt(url.searchParams.get('page') || '1', 10)
  const pageSize = parseInt(url.searchParams.get('page_size') || '20', 10)
  const country = url.searchParams.get('country') || undefined
  const category = url.searchParams.get('category') || undefined
  const duration_min = url.searchParams.get('duration_min') || undefined
  const duration_max = url.searchParams.get('duration_max') || undefined
  const views_min = url.searchParams.get('views_min') || undefined
  const views_max = url.searchParams.get('views_max') || undefined
  const traffic_type = url.searchParams.get('traffic_type') || undefined
  const posted_after = url.searchParams.get('posted_after') || undefined
  const posted_before = url.searchParams.get('posted_before') || undefined
  const result = store.list({
    q,
    platform,
    type,
    tag,
    is_favorite: isFavorite,
    sort,
    page,
    page_size: pageSize,
    root_only: url.searchParams.get('root_only') === 'true',
    collection_id: url.searchParams.get('collection_id') || undefined,
    country,
    category,
    duration_min,
    duration_max,
    views_min,
    views_max,
    traffic_type,
    posted_after,
    posted_before,
  })
  const platforms = typeof store.platforms === 'function' ? store.platforms() : []
  const isLean = url.searchParams.get('projection') === 'lean'
  let ffmpegBin = ''
  if (result.items.some((row) => needsVideoCoverExtract(row, store, store?.paths))) {
    const resolver = typeof ffmpegResolver === 'function' ? ffmpegResolver() : ffmpegResolver
    ffmpegBin = await resolveFfmpegBinaryAsync({ ffmpegResolver: resolver })
  }
  const resolvedItems = await Promise.all(
    result.items.map((row) => maybeEnsureVideoCoverAsync(row, store, store?.paths, ffmpegBin)),
  )
  const items = isLean
    ? resolvedItems.map((row) => {
        if (!row || typeof row !== 'object' || !row.deconstruction) return row
        const { deconstruction, ...rest } = row
        return rest
      })
    : resolvedItems
  return { status: 200, body: { data: { ...result, items, platforms } } }
}

const CLIENT_CREATABLE_FIELDS = [
  'id',
  'title',
  'type',
  'source_platform',
  'source_url',
  'cover_url',
  'media_urls',
  'media_items',
  'tags',
  'is_favorite',
  'hot_score',
  'content',
  'excerpt',
  'favicon_url',
  'deconstruction',
  'stats',
  'author',
  'content_shape',
  'quoted',
  'thread_items',
  'poll',
  'duration',
  'views',
  'country_code',
  'category',
  'traffic_type',
  'posted_at',
  'published_at',
  'created_at',
  'auto_analyze',
]

export function handleCreate({ req, store }) {
  const body = req.body || {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return fail(400, 'invalid request body')
  }
  if (['analysis_results', 'body_translation', 'creation_draft', 'creation_reference'].some((key) => Object.hasOwn(body, key))) {
    return fail(400, '分析结果与创作参考只能通过对应功能保存')
  }
  if (!body.title) return fail(400, 'title is required')
  /** @type {Record<string, unknown>} */
  const sanitized = { local_paths: {} }
  for (const key of CLIENT_CREATABLE_FIELDS) {
    if (Object.hasOwn(body, key) && body[key] !== undefined) {
      sanitized[key] = body[key]
    }
  }
  // Never accept client-supplied `local_paths` or server-owned state fields;
  // any supplied `id` is strictly validated by `store.add` against SAFE_ITEM_ID_RE.
  const created = store.add(sanitized)
  return { status: 201, body: { data: created } }
}

export async function handleAnalyze(ctx) {
  if (Object.hasOwn(ctx.req.body || {}, 'scope')) return handleScopedAnalysis(ctx)
  const item = ctx.store.get(ctx.id)
  if (!item) return fail(404, 'not found')
  // The UI hides the action while a row is still importing; this refuses the
  // same call coming from an Agent or a direct HTTP client, where an analysis
  // started early would race the import that is already writing the row.
  if (isImportBlocked(item)) {
    return fail(422, '该灵感正在后台导入中，请等待导入完成后再拆解')
  }
  const videoPath = await resolveAnalyzeVideo({ ...ctx, item })
  if (videoPath.error) return videoPath.error
  if (!videoPath.path || !existsSync(videoPath.path)) {
    return fail(422, '该链接未取得可下载的视频文件，暂不支持拆解')
  }
  return persistAnalysis(ctx, item, videoPath.path)
}

async function persistAnalysis(ctx, item, videoPath) {
  const media = analysisMediaItems(item)
  const index = Math.max(0, media.findIndex((asset) => asset.type === 'video'))
  const localUrl = `/omnimux/inspiration/local/media/videos/${basename(videoPath)}`
  if (item.local_paths?.video !== videoPath || media[index]?.url !== localUrl) {
    const media_items = media.map((asset, assetIndex) => assetIndex === index ? { type: 'video', url: localUrl } : asset)
    if (!media_items.length) media_items.push({ type: 'video', url: localUrl })
    ctx.store.update(ctx.id, { local_paths: { ...(item.local_paths || {}), video: videoPath }, media_items, media_urls: media_items.filter((asset) => asset.type === 'video').map((asset) => asset.url) })
  }
  const headlessSkill = typeof ctx.headlessSkill === 'function' ? ctx.headlessSkill() : ctx.headlessSkill
  if (headlessSkill && typeof headlessSkill.run === 'function') {
    return handleScopedAnalysis({ ...ctx, req: { ...ctx.req, body: { scope: 'media', media_index: index } } }, { mirrorLegacy: true })
  }
  return handleScopedAnalysis({ ...ctx, req: { ...ctx.req, body: { scope: 'media', media_index: index } } }, {
    mirrorLegacy: true,
    async execute() {
      const response = await analyzeInspirationVideo({ videoPath, title: item.title, content: item.content, tags: item.tags, platform: item.source_platform, videoAnalyzeTool: ctx.videoAnalyzeTool, signal: ctx.signal })
      if (!response.deconstruction) throw new Error(response.error || '视频分析失败')
      const result = { ...response.deconstruction, analyzed_at: new Date().toISOString() }
      try {
        const structure = await extractScriptStructure(ctx.textComplete?.execute ? { execute: (args) => ctx.textComplete.execute(args, { signal: ctx.signal }) } : undefined, { content: item.content || '', markdown: result.markdown || '' })
        result.segments = structure.segments?.length ? structure.segments : (result.segments || [])
        result.sections = structure.sections || []
      } catch (error) {
        if (ctx.signal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORT_ERR') throw error
        result.structure_error = ctx.formatErrorMessage(error)
      }
      return { mode: 'live', model: response.model, text: result.markdown, result }
    },
  })
}

export async function handleTranslate(ctx) {
  if (ctx.req.body?.scope === 'body') return handleBodyTranslation(ctx)
  return handleScriptTranslation(ctx)
}

async function resolveAnalyzeVideo(args) {
  const existing = args.item.local_paths?.video
  const mediaDir = args.paths?.mediaDir || args.store?.paths?.mediaDir
  if (existing) {
    const checked = resolveContainedMediaFile(existing, mediaDir)
    if (checked.ok) return { path: checked.realPath }
    if (checked.reason === 'outside' || checked.reason === 'symlink' || checked.reason === 'not-file') {
      return { error: fail(400, '视频路径超出受管媒体目录或包含符号链接') }
    }
  }
  if (!args.item.source_url || !args.socialFetcher) return { path: undefined }
  return downloadAnalyzeVideo(args)
}

/** Re-resolve the direct video link with the same structural mapper as the import path. */
function videoUrlFromFetched(fetched) {
  return parseSocialMeta(fetched && fetched.data ? fetched.data : {}).video_url
}

async function downloadAnalyzeVideo(args) {
  try {
    const platform = args.item.source_platform || args.detectPlatformFromUrl(args.item.source_url)
    const fetched = await args.socialFetcher({
      platform,
      capability: capabilityOf(platform),
      url: args.item.source_url,
      signal: args.signal,
    })
    const vUrl = videoUrlFromFetched(fetched)
    if (!vUrl) return { path: args.item.local_paths?.video }
    const videoPath = await downloadMedia(vUrl, args.paths.videosDir, {
      prefix: 'video_',
      fetcher: args.fetcher,
      resolver: args.resolver,
      allowSyntheticProxyForHostname: isReviewedSocialMediaCdnHost,
      signal: args.signal,
    })
    args.item.local_paths = { ...(args.item.local_paths || {}), video: videoPath }
    return { path: videoPath }
  } catch (downErr) {
    if (args.signal?.aborted || downErr?.name === 'AbortError' || downErr?.code === 'ABORT_ERR') throw downErr
    const message = downErr instanceof Error ? downErr.message : String(downErr)
    return { error: fail(502, `重新下载视频失败: ${message}`) }
  }
}

import { moveInspirationToTrash, unlinkManagedInspirationFiles } from './trash-vault.js'

export async function handleBatchDelete({ req, store, paths, getAssetTrash }) {
  const body = req.body || {}
  const ids = Array.isArray(body.ids) ? body.ids : []
  if (ids.length === 0) return fail(400, 'ids array is required')
  const assetTrash = typeof getAssetTrash === 'function' ? getAssetTrash() : undefined
  if (assetTrash && typeof assetTrash.moveToTrash === 'function') {
    const idSet = new Set(ids)
    const rawItems = (store.readAll ? store.readAll() : []).filter((item) => idSet.has(item.id))
    const stagedManagedPaths = []
    const trashedIds = []
    for (const item of rawItems) {
      const moved = await moveInspirationToTrash({ assetTrash, item, paths: paths ?? store.paths })
      if (moved.trashedId) trashedIds.push(moved.trashedId)
      stagedManagedPaths.push(...moved.managedPaths)
    }
    const result = await store.deleteBatch(rawItems.map((it) => it.id), { skipSystemTrash: true })
    await unlinkManagedInspirationFiles(stagedManagedPaths, (paths ?? store.paths)?.mediaDir)
    return { status: 200, body: { data: { ...result, trashedIds } } }
  }
  const result = await store.deleteBatch(ids)
  return { status: 200, body: { data: result } }
}

export function handleGetItem({ id, store, headlessSkill }) {
  // Single-row reads are what the client polls, so they carry the sweep too:
  // otherwise a row whose job died would answer `importing` forever to a client
  // that never lists.
  //
  // Both halves of this poll — the sweep and the row lookup — read the same
  // library file, and a poll fires every 2.5s per running row. The snapshot makes
  // them share one read: taken before the sweep, kept only when the sweep changed
  // nothing. A changed row is read again with its authoritative collection view.
  const snapshot = store.snapshotForRead ? store.snapshotForRead() : null
  const failed = sweepStaleImports(store)
  const failedShares = sweepStaleShares(store)
  if (snapshot && !failed && !failedShares) store.cacheReadSnapshot?.(snapshot)
  const rawItem = store.get(id, snapshot ?? undefined)
  const resolvedHeadless = typeof headlessSkill === 'function' ? headlessSkill() : headlessSkill
  const recovered = rawItem ? recoverInterruptedAnalyses(store, rawItem, resolvedHeadless) : rawItem
  // A recovery writes a raw row; reread only changed rows for the authoritative view.
  const current = recovered !== rawItem ? store.get(id) : recovered
  const item = current ? maybeEnsureVideoCover(current, store, store?.paths) : current
  if (item) return { status: 200, body: { data: item } }
  // A cloud publish has no local row to read — its progress lives in the job
  // table, and the page polls this very endpoint. Answering 404 here would tell
  // the poller the row is gone and stop the progress on the first tick.
  const cloudJob = cloudShareJobs.get(String(id))
  if (cloudJob) return { status: 200, body: { data: { ...cloudJob } } }
  return fail(404, 'not found')
}

export function handlePatchItem({ id, req, store }) {
  const body = req.body || {}
  const editable = new Set(['title', 'content', 'tags', 'is_favorite', 'category', 'country_code', 'traffic_type', 'posted_at', 'published_at'])
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => !editable.has(key))) {
    return fail(400, '此入口仅支持编辑原帖文字、标签、分类与收藏')
  }
  if (Object.entries(body).some(([key, value]) => key === 'tags'
    ? !Array.isArray(value) || value.some((tag) => typeof tag !== 'string')
    : key === 'is_favorite' ? typeof value !== 'boolean' : typeof value !== 'string')) {
    return fail(400, '编辑内容格式不正确')
  }
  const updated = store.update(id, body)
  return { status: 200, body: { data: updated } }
}

export async function handleDeleteItem({ id, store, paths, getAssetTrash }) {
  const assetTrash = typeof getAssetTrash === 'function' ? getAssetTrash() : undefined
  if (assetTrash && typeof assetTrash.moveToTrash === 'function') {
    const raw = (store.readAll ? store.readAll() : []).find((item) => item.id === id)
    if (!raw) return fail(404, 'not found')
    const moved = await moveInspirationToTrash({ assetTrash, item: raw, paths: paths ?? store.paths })
    const removed = await store.delete(id, { skipSystemTrash: true })
    await unlinkManagedInspirationFiles(moved.managedPaths, (paths ?? store.paths)?.mediaDir)
    return { status: 200, body: { data: { ...removed, trashedId: moved.trashedId } } }
  }
  const removed = await store.delete(id)
  return { status: 200, body: { data: removed } }
}

