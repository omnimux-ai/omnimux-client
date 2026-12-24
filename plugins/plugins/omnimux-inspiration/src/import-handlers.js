import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractUrlFromShareText } from 'dsh-ui-kit/social-platforms'
import { EXPORT_KIND, exportMediaFile, resolveDownloadsDir } from './media-export.js'
import {
  IMPORT_STAGES,
  IMPORT_STATUS_DEGRADED,
  IMPORT_STATUS_FAILED,
  IMPORT_STATUS_IMPORTING,
  IMPORT_STATUS_READY,
  IMPORT_STALE_ERROR,
  findStaleImports,
  importStatusOf,
  isImporting,
  staleImportPatch,
} from './import-status.js'
import { getCanonicalItemKey, normalizeUrl } from './url-normalizer.js'
import { isPublicHttpUrl } from './url-policy.js'
import { localMediaPaths } from './local-store.js'
import { HTTP_URL_RE, capabilityOf, parseSocialMeta } from './social-meta-parser.js'
import {
  DEGRADE_REASON,
  buildImportRecord,
  checkResolvedDuplicate,
  createAbortError,
  downloadImportCover,
  downloadImportMedia,
  duplicateBody,
  maybeAnalyze,
  needsVideoUpgrade,
  persistImportedRecord,
  removeQuietly,
  reportStage,
} from './import-persistence.js'
import { localizeFromCloudCatalog } from './cloud-catalog-import.js'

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

const SAFE_CLOUD_ID_RE = /^[A-Za-z0-9_-]{1,128}$/

function fail(status, error) {
  return { status, body: { error } }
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
    } catch (err) {
      // The row vanished between the read and the write; nothing to report.
      console.debug?.('[omnimux-inspiration] stale import update skipped:', err?.message || err)
      continue
    }
    failed.set(id, { ...row, ...patch })
  }
  return failed.size > 0 ? failed : null
}

function parseImportBody(ctx) {
  const body = ctx.req.body || {}
  const rawUrl = extractUrlFromShareText(String(body.url || ''))
  const rawCloudId = typeof body.cloud_id === 'number' && Number.isSafeInteger(body.cloud_id) && body.cloud_id > 0
    ? String(body.cloud_id)
    : (typeof body.cloud_id === 'string' ? body.cloud_id.trim() : '')
  return {
    rawUrl,
    rawCloudId,
    cloudId: SAFE_CLOUD_ID_RE.test(rawCloudId) ? rawCloudId : '',
    platform: body.platform || (rawUrl ? ctx.detectPlatformFromUrl(rawUrl) : ''),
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
    ...(args.cloudId ? { cloud_id: args.cloudId } : {}),
    title: args.rawUrl || (args.cloudId ? `cloud:${args.cloudId}` : 'Untitled'),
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
  const canonicalKey = rawUrl
    ? (getCanonicalItemKey(rawUrl).key || normalizeUrl(rawUrl) || rawUrl)
    : (placeholder.cloud_id ? `cloud:${placeholder.cloud_id}` : id)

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
    console.debug?.('[omnimux-inspiration] background import failed:', error instanceof Error ? error.message : String(error))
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
  } catch (err) {
    console.debug?.('[omnimux-inspiration] formatErrorMessage failed:', err instanceof Error ? err.message : String(err))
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
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown, get: (id: string) => Record<string, any> | null | undefined }} store
 * @param {string} id
 * @param {Record<string, any>} patch
 * @returns {Promise<Record<string, any> | null>}
 */
async function safeUpdate(store, id, patch) {
  try {
    await Promise.resolve(store.update(id, patch))
    return store.get(id)
  } catch (err) {
    console.debug?.('[omnimux-inspiration] import row update skipped:', err instanceof Error ? err.message : String(err))
    return null
  }
}

/**
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown, get: (id: string) => Record<string, any> | null | undefined }} store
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
  const rawUrl = extractUrlFromShareText(String(body.url || ''))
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
  if (!parsed.rawUrl && !parsed.cloudId) {
    return fail(400, parsed.rawCloudId ? 'invalid cloud_id' : 'url is required')
  }
  const existing = (parsed.rawUrl ? ctx.store.findByUrl(parsed.rawUrl) : null)
    || (parsed.cloudId && typeof ctx.store.findByCloudId === 'function' ? ctx.store.findByCloudId(parsed.cloudId) : null)
  if (parsed.background) return beginBackgroundImport({ ...ctx, ...parsed, upgradeId: '' }, existing, parsed)
  // Only a record that already holds a video is a true duplicate. A degraded
  // record is re-resolved so a later-available direct link can upgrade it.
  if (existing && !parsed.force && !needsVideoUpgrade(existing)) {
    return duplicateBody(existing, parsed.returnExisting)
  }
  const upgradeId = existing ? existing.id : ''
  const lockTarget = parsed.rawUrl || `cloud:${parsed.cloudId}`
  return withImportLock(lockTarget, () => runImport({ ...ctx, ...parsed, upgradeId }))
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

async function withImportLock(rawKey, work) {
  const canonicalKey = rawKey.startsWith('cloud:')
    ? rawKey
    : (getCanonicalItemKey(rawKey).key || normalizeUrl(rawKey) || rawKey)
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

async function runImport(args) {
  if (args.signal?.aborted) throw createAbortError()
  if (args.cloudId) {
    const localized = await localizeFromCloudCatalog(args)
    if (localized) return localized
    if (!args.rawUrl) {
      const catalog = typeof args.inspirationCatalog === 'function'
        ? args.inspirationCatalog()
        : args.inspirationCatalog
      if (!catalog || typeof catalog.getItem !== 'function' || typeof catalog.fetchMedia !== 'function') {
        return fail(503, '云端灵感目录服务未就绪，请检查 omnimux 执行中枢插件')
      }
      return fail(404, `未从云端灵感库找到可本地化的条目: ${args.cloudId}`)
    }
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
