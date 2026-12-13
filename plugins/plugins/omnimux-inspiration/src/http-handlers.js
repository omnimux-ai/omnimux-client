import { existsSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { alignMediaExtension, detectExt, downloadMedia, isKnownUnrenderableCover, saveMediaResponse } from './downloader.js'
import { analyzeInspirationVideo } from './analyzer.js'
import {
  handleBodyTranslation,
  handleCancelAnalysis,
  handleScopedAnalysis,
  handleScriptTranslation,
  prepareAnalysis,
  recoverInterruptedAnalyses,
  runHeadlessVideoDeconstruct,
} from './scoped-analysis.js'
export { handleCancelAnalysis } from './scoped-analysis.js'
import { analysisMediaItems, hasRenderableLegacyAnalysis } from './analysis-input.js'
import {
  EXPORT_KIND,
  exportMediaFile,
  extractVideoPoster,
  resolveDownloadsDir,
  resolveFfmpegBinaryAsync,
} from './media-export.js'
import {
  IMPORT_STAGES,
  IMPORT_STATUS_DEGRADED,
  IMPORT_STATUS_FAILED,
  IMPORT_STATUS_IMPORTING,
  IMPORT_STATUS_READY,
  IMPORT_STALE_ERROR,
  findStaleImports,
  importStatusOf,
  isImportBlocked,
  isImporting,
  staleImportPatch,
} from './import-status.js'
import { detectPlatformFromUrl, getCanonicalItemKey, normalizeUrl } from './url-normalizer.js'
import { isPublicHttpUrl, isReviewedSocialMediaCdnHost } from './url-policy.js'
import { localMediaPaths } from './local-store.js'
import { extractScriptStructure } from './structure-script.js'
import {
  HTTP_URL_RE,
  asText,
  authorFromLayer,
  capabilityOf,
  durationFromLayer,
  firstPublicHttpUrl,
  firstText,
  parseSocialMeta,
  publishedAtFromLayer,
  resolvedUrlFromLayer,
  statsFromLayer,
} from './social-meta-parser.js'
export { CAPABILITY, capabilityOf, parseSocialMeta, socialPayloadLayers } from './social-meta-parser.js'
import {
  maybeEnsureVideoCover,
  maybeEnsureVideoCoverAsync,
  resolveContainedMediaFile,
} from './video-cover.js'
export { maybeEnsureVideoCover, resolveContainedMediaFile } from './video-cover.js'
import { cloudShareJobs } from './share-handlers.js'
export { activeShares, cloudShareJobs, handleShare, shareMetaOf, sharePromptOf } from './share-handlers.js'

/** Module-level singleton — never construct per request. */
export const importLocks = new Set()

/**
 * Ids of rows a background import owns right now, in this process.
 *
 * The stale sweep consults this set before failing a row whose deadline passed:
 * a slow but healthy job must not be failed underneath itself. After a Host
 * restart the set is empty, which is exactly right — the jobs it used to hold
 * are gone, so the rows they left behind are abandoned and should be failed.
 *
 * Exported for the sweep's tests and for shutdown diagnostics.
 * @type {Set<string>}
 */
export const activeJobs = new Set()

const DUPLICATE_ERROR = '该灵感素材已在库中，请勿重复导入'
const DEGRADE_REASON = '该平台/该内容未提供可下载的视频直链，已按链接类型入库'

function fail(status, error) {
  return { status, body: { error } }
}

function createAbortError(message = 'This operation was aborted', cause) {
  const err = new Error(message)
  err.name = 'AbortError'
  err.code = 'ABORT_ERR'
  if (cause) err.cause = cause
  return err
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

function duplicateBody(existing, returnExisting) {
  if (returnExisting) return okExisting(existing)
  return conflictExisting(existing)
}

/**
 * Complete galleries and videos are duplicates. Legacy image/link records
 * without a saved attachment collection can be re-resolved to obtain media.
 * @param {Record<string, any> | null | undefined} item
 * @returns {boolean}
 */
function needsVideoUpgrade(item) {
  if (!item || typeof item !== 'object') return false
  if (item.media_items?.length > 0 && item.import_status === IMPORT_STATUS_READY) return false
  return item.type !== 'video'
}

/**
 * Fail abandoned import rows before a read answers.
 *
 * The sweep runs on a list of rows the caller already read, so the common case
 * costs one array scan over rows that are already in memory and no extra read at
 * all. Only a library that actually holds an expired `importing` row pays for a
 * read-modify-write.
 * @param {{ readAll: () => Array<Record<string, any>>, update: (id: string, patch: Record<string, any>) => unknown }} store
 * @param {Set<string>} [liveIds] ids a live job still owns
 * @returns {Map<string, Record<string, any>> | null} the failed rows by id
 */
export function sweepStaleImports(store, liveIds = activeJobs) {
  const all = store.readAll()
  if (all.length === 0) return null
  const stale = findStaleImports(all, { activeIds: liveIds })
  if (stale.length === 0) return null
  const patch = staleImportPatch()
  /** @type {Map<string, Record<string, any>>} */
  const failed = new Map()
  for (const row of stale) {
    const id = String(row.id)
    try {
      store.update(id, { ...patch })
    } catch {
      // The row vanished between the read and the write; nothing to report.
      continue
    }
    failed.set(id, { ...row, ...patch })
  }
  return failed.size > 0 ? failed : null
}

export async function handleList({ url, store, ffmpegResolver }) {
  sweepStaleImports(store)
  const resolver = typeof ffmpegResolver === 'function' ? ffmpegResolver() : ffmpegResolver
  const ffmpegBin = await resolveFfmpegBinaryAsync({ ffmpegResolver: resolver })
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

const SAFE_CLOUD_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

function parseImportBody(ctx) {
  const body = ctx.req.body || {}
  const rawUrl = String(body.url || '').trim()
  const rawCloudId = typeof body.cloud_id === 'string' ? body.cloud_id.trim() : ''
  return {
    rawUrl,
    cloudId: SAFE_CLOUD_ID_RE.test(rawCloudId) ? rawCloudId : '',
    platform: body.platform || ctx.detectPlatformFromUrl(rawUrl),
    autoAnalyze: body.auto_analyze !== false,
    customTags: Array.isArray(body.tags) ? body.tags : [],
    force: Boolean(body.force),
    returnExisting: Boolean(body.return_existing),
    // Opt-in only. Every existing caller (the Agent `inspiration_create` tool and
    // the inline import dialog) leaves it unset and therefore keeps the original
    // synchronous contract, including its 409 / 429 / 422 / 502 statuses.
    background: body.background === true,
  }
}

/**
 * Row a background import is published as before any work has happened.
 *
 * The title is the raw URL rather than a localized "resolving…" string: the row
 * is persisted, so a translated placeholder would freeze the page's language
 * into stored data. The stage the UI renders comes from `import_stage`.
 *
 * `auto_analyze` is stored rather than carried in the job closure so a retry
 * replayed from the row alone (or a restart) still knows the user's choice.
 * @param {{ rawUrl: string, platform?: string, autoAnalyze: boolean, customTags: string[] }} args
 * @returns {Record<string, any>}
 */
function buildImportPlaceholder(args) {
  return {
    title: args.rawUrl,
    type: 'video',
    source_platform: args.platform,
    source_url: args.rawUrl,
    cover_url: '',
    media_urls: [],
    local_paths: {},
    tags: args.customTags,
    auto_analyze: args.autoAnalyze,
    import_status: IMPORT_STATUS_IMPORTING,
    import_stage: IMPORT_STAGES.RESOLVING,
    import_started_at: new Date().toISOString(),
  }
}

/**
 * Import the URL in the background and answer immediately.
 *
 * The placeholder is written before the job starts, so the row the client polls
 * exists as soon as the 202 does. `runImport` is called in-process — never
 * through an HTTP self-request — and the job owns the URL's import lock for its
 * whole duration, which is what makes a second request for the same URL
 * idempotent instead of a duplicate job.
 * @param {Record<string, any>} ctx dispatcher context plus parsed import args
 * @param {Record<string, any>} placeholder
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
async function startBackgroundImport(ctx, placeholder) {
  const id = String(placeholder.id)
  const rawUrl = String(placeholder.source_url || '')
  const canonicalKey = getCanonicalItemKey(rawUrl).key || normalizeUrl(rawUrl) || rawUrl

  activeJobs.add(id)
  importLocks.add(canonicalKey)
  // Once accepted, the persisted job outlives the submitting HTTP connection.
  // handleImportUrl still rejects a caller already cancelled before acceptance.
  void runBackgroundImport({ ...ctx, signal: undefined }, placeholder).finally(() => {
    importLocks.delete(canonicalKey)
    activeJobs.delete(id)
  })
  return { status: 202, body: { data: placeholder } }
}

/**
 * Background job body.
 *
 * Every outcome is written to the row: a degraded completion, a failure with its
 * reason, and an unexpected throw alike. Nothing is left to a floating rejection,
 * because a rejected job would leave the row reading "importing" forever.
 *
 * A job that completed even though the AI breakdown did not is *not* a failure:
 * the row keeps its video, its cover and its metadata, and the reason travels on
 * `import_error` while `import_status` says what was actually stored. Only a job
 * that produced no item at all fails. The re-stamp below writes the same verdict
 * back — it exists for the case where the completion could not replace the row
 * (the user deleted it mid-flight), and it preserves the breakdown reason instead
 * of clearing it.
 * @param {Record<string, any>} ctx
 * @param {Record<string, any>} placeholder
 */
async function runBackgroundImport(ctx, placeholder) {
  const id = String(placeholder.id)
  const progress = createProgressReporter(ctx.store, id)
  try {
    const result = await runImport({ ...ctx, progress })
    if (result.status >= 400) {
      await markImportFailed(ctx.store, id, result.body?.error || `HTTP ${result.status}`)
      return
    }
    const row = result.body?.data
    if (!row || typeof row !== 'object') {
      await markImportFailed(ctx.store, id, IMPORT_STALE_ERROR)
      return
    }
    const settled = row.import_status
      || (result.body?.media_degraded ? IMPORT_STATUS_DEGRADED : IMPORT_STATUS_READY)
    // The `persisting` stage was already published while the completion was being
    // written (`persistImportedItem` reports it before `persistImportedRecord`),
    // and the row this lands on already carries the settled status, stage and
    // reason from `buildImportRecord`. Re-publishing the stage here would land
    // *after* the record is on disk, which is the one thing a stage must not do:
    // the card would still read "写入中…" for a write that already finished.
    await safeUpdate(ctx.store, id, {
      import_status: settled,
      import_stage: null,
      import_error: row.import_error ?? null,
    })
  } catch (error) {
    await markImportFailed(ctx.store, id, describeImportError(ctx, error))
  }
}

/**
 * @param {Record<string, any>} ctx
 * @param {unknown} error
 * @returns {string}
 */
function describeImportError(ctx, error) {
  try {
    return ctx.formatErrorMessage ? ctx.formatErrorMessage(error) : String(error)
  } catch {
    return String(error)
  }
}

/**
 * Report the stage a running import has reached.
 *
 * A stage write is best effort: the row is being updated up to three times while
 * the job runs, and a failed progress write must degrade the label the user sees,
 * never the import itself.
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown }} store
 * @param {string} id
 * @returns {(stage: string) => Promise<void>}
 */
function createProgressReporter(store, id) {
  return async (stage) => {
    await safeUpdate(store, id, { import_stage: stage })
  }
}

/**
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown }} store
 * @param {string} id
 * @param {Record<string, any>} patch
 * @returns {Promise<Record<string, any> | null>}
 */
async function safeUpdate(store, id, patch) {
  try {
    await Promise.resolve(store.update(id, patch))
    return store.get(id)
  } catch {
    return null
  }
}

/**
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown }} store
 * @param {string} id
 * @param {unknown} reason
 */
async function markImportFailed(store, id, reason) {
  await safeUpdate(store, id, {
    import_status: IMPORT_STATUS_FAILED,
    import_stage: null,
    import_error: String(reason || IMPORT_STALE_ERROR) || IMPORT_STALE_ERROR,
  })
}

/**
 * Export one post out of the page into a file the user can pick up.
 *
 * The browser extension's TikTok shortcuts resolve the post through the same
 * cloud seam the import path uses, then hand the watermark-free direct link to
 * `exportMediaFile`. Nothing is written to the library: asking to download
 * something is not asking to shelve it, and the two shortcuts stay separable —
 * the extension's third shortcut is the one that imports.
 *
 * The scratch directory is the system temp folder rather than the library's
 * media tree: the downloaded container is an intermediate for the audio export
 * and must never look like library content.
 * @param {Record<string, any>} ctx dispatcher context plus the parsed request
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
export async function handleFetchMedia(ctx) {
  const body = ctx.req?.body || {}
  const rawUrl = String(body.url || '').trim()
  const kind = String(body.kind || '').trim()
  if (!rawUrl) return fail(400, 'url is required')
  if (kind !== EXPORT_KIND.video && kind !== EXPORT_KIND.audio) {
    return fail(400, `kind must be "${EXPORT_KIND.video}" or "${EXPORT_KIND.audio}", got "${kind}"`)
  }
  // The page-supplied address reaches a downloader that follows redirects, so it
  // is held to a public-address rule before anything touches the network. This is
  // stricter than the import path, which vets the resolved stream instead of the
  // address the user pasted.
  if (!isPublicHttpUrl(rawUrl)) return fail(400, 'url must be a public http(s) address')

  // The platform is derived here, never read from the body: it selects which
  // cloud capability resolves the post, and a requesting page must not be able to
  // steer that choice.
  const platform = ctx.detectPlatformFromUrl(rawUrl)
  const social = await fetchSocialMeta({ ...ctx, rawUrl, platform })
  if (social.error) return social.error
  const videoUrl = social.meta.video_url
  if (!HTTP_URL_RE.test(videoUrl || '')) {
    return fail(422, '未从该作品解析到可下载的视频直链（可能是图文作品、地区受限或需要登录 TikTok）')
  }

  try {
    const exported = await exportMediaFile({
      videoUrl,
      meta: social.meta,
      kind,
      downloadsDir: ctx.downloadsDir || resolveDownloadsDir(),
      workDir: join(tmpdir(), 'omnimux-export'),
      fetcher: ctx.fetcher,
      resolver: ctx.resolver,
      runFfmpeg: ctx.runFfmpeg,
      ffmpegResolver: typeof ctx.ffmpegResolver === 'function' ? ctx.ffmpegResolver() : ctx.ffmpegResolver,
    })
    return { status: 200, body: { data: exported } }
  } catch (error) {
    return fail(502, `导出失败: ${ctx.formatErrorMessage(error)}`)
  }
}

/** Import responses keep their status snapshot and derive current membership at the exit.
 * @param {Record<string, any>} ctx
 */
export async function handleImportUrl(ctx) {
  const response = await importUrl(ctx)
  const record = response.body?.data
  if (!record || typeof record !== 'object' || !record.id) return response
  const current = ctx.store.get(record.id)
  if (!current) return fail(404, '该灵感已被移除，请刷新后重试')
  const { collection_id: _previousMembership, ...data } = record
  if (current.collection_id) data.collection_id = current.collection_id
  return { ...response, body: { ...response.body, data } }
}

/** @param {Record<string, any>} ctx */
async function importUrl(ctx) {
  if (ctx.signal?.aborted) throw createAbortError()
  const parsed = parseImportBody(ctx)
  if (!parsed.rawUrl) return fail(400, 'url is required')
  const existing = ctx.store.findByUrl(parsed.rawUrl)
  if (parsed.background) return beginBackgroundImport({ ...ctx, ...parsed, upgradeId: '' }, existing, parsed)
  // Only a record that already holds a video is a true duplicate. A degraded
  // record is re-resolved so a later-available direct link can upgrade it.
  if (existing && !parsed.force && !needsVideoUpgrade(existing)) {
    return duplicateBody(existing, parsed.returnExisting)
  }
  const upgradeId = existing ? existing.id : ''
  return withImportLock(parsed.rawUrl, () => runImport({ ...ctx, ...parsed, upgradeId }))
}

/**
 * Opt-in background branch of the import route.
 *
 * Each outcome of the duplicate question answers 202 with the row the client
 * should watch, except a row that already holds a video — that one is a real
 * duplicate and keeps its 409.
 * @param {Record<string, any>} ctx parsed import args plus the dispatcher context
 * @param {Record<string, any> | null} existing
 * @param {Record<string, any>} parsed
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
async function beginBackgroundImport(ctx, existing, parsed) {
  // A job already owns this row: answer with the same row instead of a 429. The
  // client's poll is the only thing that needs to make progress, and a second
  // request that changed nothing would not help it.
  if (existing && isImporting(existing)) {
    return { status: 202, body: { data: existing, existing: true, is_duplicate: true } }
  }
  // A failed row keeps its id, so retrying the same URL restarts the job in
  // place and the user does not end up with a second card for one link.
  if (existing && importStatusOf(existing) === IMPORT_STATUS_FAILED) {
    const restarted = ctx.store.update(existing.id, {
      ...buildImportPlaceholder(parsed),
      import_error: null,
    })
    return startBackgroundImport({ ...ctx, upgradeId: existing.id }, restarted)
  }
  if (existing && !parsed.force && !needsVideoUpgrade(existing)) {
    return duplicateBody(existing, parsed.returnExisting)
  }
  // A degraded row is upgraded in place: no second card, and the completion
  // replaces this very row.
  if (existing) {
    const upgraded = ctx.store.update(existing.id, {
      ...buildImportPlaceholder(parsed),
      import_error: null,
    })
    return startBackgroundImport({ ...ctx, upgradeId: existing.id }, upgraded)
  }
  // The new placeholder is itself the row this job owns: passing its id as the
  // upgrade target is what stops the job from resolving its own row as a
  // duplicate of the link it was asked to import.
  const placeholder = ctx.store.add(buildImportPlaceholder(parsed))
  return startBackgroundImport({ ...ctx, upgradeId: String(placeholder.id) }, placeholder)
}

async function withImportLock(rawUrl, work) {
  const canonicalKey = getCanonicalItemKey(rawUrl).key || normalizeUrl(rawUrl) || rawUrl
  if (importLocks.has(canonicalKey)) {
    return fail(429, '该灵感正在解析导入中，请勿重复提交')
  }
  importLocks.add(canonicalKey)
  try {
    return await work()
  } finally {
    importLocks.delete(canonicalKey)
  }
}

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

function isCloudCatalogMediaPath(value) {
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

function normalizeCloudMediaAddress(raw) {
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

function resolveCloudMediaAssets(item) {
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
  /** @type {SocialMediaItem[]} */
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

async function localizeFromCloudCatalog(args) {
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
    || (typeof args.detectPlatformFromUrl === 'function'
      ? args.detectPlatformFromUrl(effectiveSourceUrl)
      : detectPlatformFromUrl(effectiveSourceUrl))
  const title = firstText([item.title, item.caption, item.content])
  const text = firstText([item.content, item.caption, item.body, item.text])
  const meta = {
    title,
    excerpt: firstText([item.excerpt]).slice(0, 600),
    content_shape: asText(item.content_shape),
    favicon_url: firstPublicHttpUrl([item.favicon_url, item.favicon]),
    text,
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

  const scopedArgs = { ...args, platform, rawUrl: effectiveSourceUrl }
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

async function runImport(args) {
  if (args.signal?.aborted) throw createAbortError()
  if (args.cloudId) {
    const localized = await localizeFromCloudCatalog(args)
    if (localized) return localized
  }
  if (!args.socialFetcher) {
    return fail(500, '未注入 OmniMux 社媒解析能力 (socialFetcher 未就绪)')
  }
  const social = await fetchSocialMeta(args)
  if (social.error) return social.error
  if (args.signal?.aborted) throw createAbortError()
  const dup = checkResolvedDuplicate(args, social.meta)
  if (dup) return dup
  return persistImportedItem(args, social.meta)
}

/**
 * Publish the stage a background import has reached, if anyone is listening.
 *
 * The synchronous import path passes no reporter, so this is a no-op there.
 * @param {Record<string, any>} args
 * @param {string} stage
 */
async function reportStage(args, stage) {
  if (typeof args.progress !== 'function') return
  await args.progress(stage)
}

/**
 * Persist a resolved social item.
 *
 * Every resolved attachment must be saved before the item becomes ready. Video
 * posters are optional previews. A metadata-only result remains degraded, and a
 * completely empty envelope fails.
 *
 * An AI breakdown that fails does not fail the import either: the item is stored
 * whole with the reason on `import_error`, and the caller sees it on the row.
 */
async function persistImportedItem(args, meta) {
  if (args.signal?.aborted) throw createAbortError()
  if (meta.unavailable_media) return fail(422, '该帖子部分素材未提供可下载地址，无法完整导入，请稍后重试')
  const videoUrl = HTTP_URL_RE.test(meta.video_url || '') ? meta.video_url : ''
  if (!videoUrl && !meta.has_metadata) {
    return fail(422, '未从该链接解析到可入库的内容（标题、文案、封面与视频直链均为空）')
  }
  const hasMedia = meta.media_items.length > 0
  if (hasMedia) await reportStage(args, IMPORT_STAGES.DOWNLOADING)
  const media = hasMedia
    ? await downloadImportMedia(args, meta)
    : await downloadImportCover(args, meta)
  if (media.error) return media.error

  try {
    if (args.signal?.aborted) throw createAbortError()
    const analysis = await maybeAnalyze(args, media, meta)
    if (args.signal?.aborted) throw createAbortError()

    await reportStage(args, IMPORT_STAGES.PERSISTING)
    const record = await persistImportedRecord(args, buildImportRecord(args, meta, media, analysis))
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
async function persistImportedRecord(args, record) {
  if (!args.upgradeId) return args.store.add(record)
  const replaced = await args.store.replace(args.upgradeId, record)
  return replaced || args.store.add(record)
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
 * @param {{ localVideoPath?: string }} media
 * @param {Record<string, any>} meta
 * @returns {Promise<{ deconstruction: Record<string, any> | null, error: string }>}
 */
async function maybeAnalyze(args, media, meta) {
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
          id: args.upgradeId || args.rawUrl || 'import',
          title: meta.title || args.rawUrl,
          content: meta.text || '',
          tags: args.customTags,
          source_platform: args.platform,
          type: 'video',
          content_shape: 'video',
        },
        videoPath: media.localVideoPath,
        mediaIndex: videoIndex,
        targetId: `${args.upgradeId || args.rawUrl || 'import'}:media:${videoIndex}`,
        signal: args.signal,
        formatErrorMessage: args.formatErrorMessage,
      })
    }
  }
  const analyze = args.analyzeInspiration || analyzeInspirationVideo
  const analysisResult = await analyze({
    videoPath: media.localVideoPath,
    title: meta.title || args.rawUrl,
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
function buildImportRecord(args, meta, media, analysis = {}) {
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
  const record = {
    title: meta.title || args.rawUrl,
    content: meta.text,
    excerpt: meta.excerpt || '',
    favicon_url: meta.favicon_url || '',
    type,
    source_platform: args.platform,
    source_url: args.rawUrl,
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

/** Keep the fetcher's own actionable reason instead of prefixing it twice. */
function describeFetchFailure(args, fetchErr) {
  const detail = args.formatErrorMessage(fetchErr)
  return /^OmniMux/.test(detail) ? detail : `OmniMux 社媒解析调用失败: ${detail}`
}

async function fetchSocialMeta(args) {
  if (args.signal?.aborted) throw createAbortError()
  try {
    const fetched = await args.socialFetcher({
      platform: args.platform,
      capability: capabilityOf(args.platform),
      url: args.rawUrl,
      signal: args.signal,
    })
    if (!fetched || !fetched.data) {
      return { error: fail(502, 'OmniMux 社媒解析接口未返回有效数据，请稍后重试') }
    }
    return { meta: parseSocialMeta(fetched.data, { platform: args.platform }) }
  } catch (fetchErr) {
    if (args.signal?.aborted) {
      throw (fetchErr?.name === 'AbortError' || fetchErr?.code === 'ABORT_ERR')
        ? fetchErr
        : createAbortError('This operation was aborted', fetchErr)
    }
    if (fetchErr?.name === 'AbortError' || fetchErr?.code === 'ABORT_ERR') {
      throw fetchErr
    }
    return { error: fail(502, describeFetchFailure(args, fetchErr)) }
  }
}

function checkResolvedDuplicate(args, meta) {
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

/** Download all attachments atomically; optional posters do not count as assets. */
async function downloadImportMedia(args, meta) {
  if (args.signal?.aborted) throw createAbortError()
  /** @type {Record<string, string>} */
  const localPaths = {}
  /** @type {SocialMediaItem[]} */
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

async function extractVideoPosterBestEffort(args, localVideoPath, localPaths) {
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

/** Drop a file that will never be served; a leftover is not worth failing an import over. */
function removeQuietly(filePath) {
  if (!filePath || !existsSync(filePath)) return
  try {
    unlinkSync(filePath)
  } catch {
    // Best effort: an unremovable temp file must not change the import outcome.
  }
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

/** Degraded import: no video stream, so only the poster image is cached. */
async function downloadImportCover(args, meta) {
  if (args.signal?.aborted) throw createAbortError()
  const localPaths = {}
  const cover = await downloadCoverBestEffort(args, meta, localPaths)
  if (args.signal?.aborted) {
    if (cover.path) removeQuietly(cover.path)
    throw createAbortError()
  }
  return { localPaths, localVideoPath: '', localCoverPath: cover.path, coverRenderable: cover.renderable }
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

export async function handleBatchDelete({ req, store }) {
  const body = req.body || {}
  const ids = Array.isArray(body.ids) ? body.ids : []
  if (ids.length === 0) return fail(400, 'ids array is required')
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
  if (snapshot && !failed) store.cacheReadSnapshot?.(snapshot)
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

export async function handleDeleteItem({ id, store }) {
  const removed = await store.delete(id)
  return { status: 200, body: { data: removed } }
}

