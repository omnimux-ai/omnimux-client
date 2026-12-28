import {
  CLOUD_SHARE_STAGE_ORDER,
  SHARE_SOURCES,
  SHARE_STAGES,
  SHARE_STAGE_ORDER,
  SHARE_STATUS_RUNNING,
  shareDonePatch,
  shareFailedPatch,
  shareRunningPatch,
  shareUploadLimitMessage,
} from './share-status.js'
import {
  buildDirectGenerationPrompt,
  defaultCategoryForMediaType,
  defaultModelForMediaType,
} from './prompt-generator.js'
import { resolveContainedMediaFile } from './video-cover.js'

function fail(status, error) {
  return { status, body: { error } }
}

/**
 * @param {{ update: (id: string, patch: Record<string, any>) => unknown, get: (id: string) => Record<string, any> | null | undefined }} store
 * @param {string} id
 * @param {Record<string, any>} patch
 * @returns {Promise<Record<string, any> | null>}
 */
async function safeUpdateShareRow(store, id, patch) {
  try {
    await Promise.resolve(store.update(id, patch))
    return store.get(id)
  } catch (err) {
    console.debug?.('[omnimux-inspiration] share row update skipped:', err?.message || err)
    return null
  }
}

/**
 * Row ids a publish job owns right now, in this process.
 *
 * A second click while the first publish runs must not start a competing job on
 * the same row: both would write stages into it and the later writer would win.
 * Exported for the handler's tests.
 * @type {Set<string>}
 */
export const activeShares = new Set()

/**
 * Abort controllers for active share jobs, keyed by row id (local or cloud).
 * Used by `handleCancelShare` to cancel an in-flight publish and avoid writing
 * stale terminal state after cancellation.
 * @type {Map<string, AbortController>}
 */
export const activeShareControllers = new Map()

export const SHARE_STALE_ERROR = '分享发布因服务重启而中断，请重新创建链接'
export const SHARE_CANCELLED_ERROR = '已取消发布，可重新创建链接'

/**
 * Fail orphaned `share_status: "running"` rows whose in-process job disappeared
 * (for example after a Host restart), matching `sweepStaleImports`.
 * @param {{ readAll?: () => Array<Record<string, any>>, update: (id: string, patch: Record<string, any>) => unknown }} store
 * @param {Set<string>} [liveIds]
 * @returns {Map<string, Record<string, any>> | null}
 */
export function sweepStaleShares(store, liveIds = activeShares) {
  if (!store || typeof store.readAll !== 'function') return null
  const all = store.readAll()
  if (!Array.isArray(all) || all.length === 0) return null
  /** @type {Map<string, Record<string, any>> | null} */
  let swept = null
  for (const row of all) {
    if (!row || row.share_status !== SHARE_STATUS_RUNNING) continue
    const id = String(row.id)
    if (liveIds.has(id)) continue
    const patch = shareFailedPatch(SHARE_STALE_ERROR)
    try {
      store.update(id, { ...patch })
    } catch (err) {
      console.debug?.('[omnimux-inspiration] stale share update skipped:', err?.message || err)
      continue
    }
    if (!swept) swept = new Map()
    swept.set(id, { ...row, ...patch })
  }
  return swept
}

/**
 * Cancel an in-flight share job for a local row or cloud share entry.
 * @param {Record<string, any>} ctx
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
export async function handleCancelShare(ctx) {
  const id = String(ctx?.id ?? '')
  const store = ctx?.store
  const item = id && store?.get ? store.get(id) : null
  const cloudJob = !item && id ? cloudShareJobs.get(id) : null
  if (!item && !cloudJob) return fail(404, 'not found')

  const controller = activeShareControllers.get(id)
  if (controller) {
    activeShareControllers.delete(id)
    controller.abort()
  }
  activeShares.delete(id)

  const patch = shareFailedPatch(SHARE_CANCELLED_ERROR)
  if (item) {
    const updated = item.share_status === SHARE_STATUS_RUNNING
      ? (await safeUpdateShareRow(store, id, patch)) ?? { ...item, ...patch }
      : item
    return { status: 200, body: { data: updated } }
  }
  const updatedCloud = cloudJob.share_status === SHARE_STATUS_RUNNING
    ? patchCloudShareJob(id, patch) ?? { ...cloudJob, ...patch }
    : cloudJob
  return { status: 200, body: { data: { ...updatedCloud } } }
}

/**
 * Publish jobs for entries that are **not** in the local library, keyed by the
 * cloud id the page asked about.
 *
 * A cloud entry has no local row to carry its progress: the local library only
 * ever holds `insp_…` ids, and writing a placeholder into it would put a card in
 * the user's own library for something that was never theirs. The job state
 * therefore lives here, and `handleGetItem` answers a poll for one of these ids
 * from this table — the page keeps the exact polling contract it already has.
 *
 * Process-local on purpose. A cloud publish has no upload leg, so it lives for
 * seconds; there is nothing worth persisting, and a restart simply means the
 * next click starts a fresh job instead of resuming a finished one.
 * @type {Map<string, Record<string, any>>}
 */
export const cloudShareJobs = new Map()

/** Cloud display fields a share row carries, so the page keeps rendering the entry it opened. */
const CLOUD_ROW_KEYS = ['type', 'title', 'caption', 'category', 'coverUrl', 'mediaUrls', 'embedUrl', 'sourceUrl']

/**
 * Publish an inspiration to the cloud and answer the *job*, not the result.
 *
 * A publish is: upload assets → publish → return the server's link. The client
 * needs to see which of those is happening, and the answer only exists at the
 * end, so the work runs in-process while the row carries the progress the page
 * polls (the same shape a background import uses). Nothing here fabricates a
 * link: a row is published only when the cloud answered with one, and every
 * failure lands on the row as a readable reason with no link attached.
 *
 * The preflight below runs before the job starts, so the four cases the user can
 * fix — no material, a missing file, an oversized file, an empty title/prompt —
 * come back as an actionable 400 instead of a job that fails a second later.
 *
 * Two sources reach this handler, and they are told apart by where the entry
 * lives rather than by what the request says about itself: a row the local
 * library holds takes the upload path, and anything else — a cloud id, or a
 * request the page marked `source: 'cloud'` — takes the no-upload path. That is
 * what fixes the cloud card that used to answer `404 not found` here.
 * @param {Record<string, any>} ctx dispatcher context plus the parsed request
 * @returns {Promise<{ status: number, body: Record<string, any> }>}
 */
export async function handleShare(ctx) {
  const { id, store } = ctx
  const item = store.get(id)
  if (item) return startLocalShare(ctx, item)
  if (!isCloudShareRequest(ctx)) return fail(404, 'not found')
  return startCloudShare(ctx)
}

/**
 * Whether a request the library has no row for is about a cloud entry.
 *
 * Two independent signals, either of which is enough: the page marks the request
 * (`source: 'cloud'`, read off the row's `is_local === false`), and a cloud id is
 * the cloud's own numeric key while every local id is `insp_…`. The second one
 * is what keeps the answer right for a caller that only has the id — an Agent,
 * or a page that predates the marker — and it can never catch a local row,
 * because those are all looked up before this runs.
 * @param {Record<string, any>} ctx
 * @returns {boolean}
 */
function isCloudShareRequest(ctx) {
  if (ctx.req?.body?.source === 'cloud') return true
  return /^\d+$/.test(String(ctx.id || ''))
}

/**
 * The upload path: unchanged, and the only path that touches the user's files.
 * @param {Record<string, any>} ctx
 * @param {Record<string, any>} item
 */
async function startLocalShare(ctx, item) {
  const { id, store } = ctx
  const capability = resolveShareCapability(ctx)
  if (!capability) {
    return fail(503, '中枢未提供分享能力（inspirationShare）：请确认 omnimux 插件已加载并重启后再试')
  }

  const cover = assetOf(item.local_paths?.cover)
  const media = assetOf(item.local_paths?.video)
  if (!cover && !media) {
    return fail(400, '本地没有可上传的素材（视频或封面），请先补全素材后再分享')
  }
  const title = String(item.title || '').trim()
  if (!title) return fail(400, '标题为空，请先补全标题后再分享')
  const mediaType = item?.type === 'image' ? 'image' : 'video'
  const prompt = buildDirectGenerationPrompt(item, mediaType) || sharePromptOf(item)
  if (!prompt) return fail(400, '提示词为空：请先补全灵感内容或完成 AI 解构后再分享')

  const mediaDir = ctx.paths?.mediaDir || store?.paths?.mediaDir
  for (const asset of [cover, media]) {
    if (!asset) continue
    const problem = inspectShareAsset(asset, mediaDir)
    if (problem) return fail(400, problem)
  }

  if (activeShares.has(String(id))) return { status: 202, body: { data: store.get(id) } }

  const key = String(id)
  const claimed = store.update(key, shareRunningPatch(SHARE_STAGES.PREPARING))
  const controller = new AbortController()
  activeShares.add(key)
  activeShareControllers.set(key, controller)
  void runShareJob({
    store,
    id: key,
    capability,
    cover,
    media,
    allowedRoot: mediaDir,
    signal: controller.signal,
    meta: shareMetaOf(item, { title, prompt, mediaType }),
  })
    .finally(() => {
      if (activeShareControllers.get(key) === controller) {
        activeShareControllers.delete(key)
        activeShares.delete(key)
      }
    })

  return { status: 202, body: { data: claimed } }
}

/**
 * The no-upload path: republish a cloud entry from the addresses the cloud
 * already serves for it.
 *
 * The page hands over the cloud row it is showing (its media addresses and its
 * display fields) because the row it renders and the payload that gets published
 * must be the same entry. Nothing about *how* those addresses become a share
 * belongs here — the hub validates them, probes them and publishes them, and
 * this handler only keeps the job's progress.
 * @param {Record<string, any>} ctx
 */
async function startCloudShare(ctx) {
  const id = String(ctx.id)
  const capability = resolveShareCapability(ctx)
  if (!capability || (typeof capability.publishRemote !== 'function' && typeof capability.publishCloud !== 'function')) {
    return fail(503, '中枢未提供云端分享能力（inspirationShare）：请确认 omnimux 插件已加载并重启后再试')
  }
  const request = cloudShareRequest(ctx)
  if (typeof capability.publishCloud !== 'function') {
    if (!request.coverUrl && !request.mediaUrl) {
      return fail(400, '该云端灵感没有可用的云端素材地址（封面与视频均为空），无法生成分享链接')
    }
    if (!request.meta.title) return fail(400, '标题为空，无法生成分享')
    if (!request.meta.prompt) return fail(400, '文案为空，无法生成分享')
  }

  const running = cloudShareJobs.get(id)
  if (running && running.share_status === SHARE_STATUS_RUNNING) {
    return { status: 202, body: { data: { ...running } } }
  }

  const claimed = { id, is_local: false, ...request.row, ...shareRunningPatch(SHARE_STAGES.PREPARING, { source: SHARE_SOURCES.CLOUD }) }
  cloudShareJobs.set(id, claimed)
  const controller = new AbortController()
  activeShareControllers.set(id, controller)
  // The job keeps its row when it finishes: the page re-reads it to render the
  // link, and a second click on the same card therefore re-renders the link it
  // already has instead of publishing a duplicate of it.
  void runCloudShareJob({ id, capability, request, signal: controller.signal })
    .finally(() => {
      if (activeShareControllers.get(id) === controller) {
        activeShareControllers.delete(id)
      }
    })

  return { status: 202, body: { data: { ...claimed } } }
}

/**
 * The cloud entry a request is about: its own media addresses plus the content
 * that gets published, read off the row the page is showing.
 * @param {Record<string, any>} ctx
 */
function cloudShareRequest(ctx) {
  const body = ctx.req?.body && typeof ctx.req.body === 'object' ? ctx.req.body : {}
  const mediaUrls = Array.isArray(body.mediaUrls) ? body.mediaUrls : []
  const row = {}
  for (const key of CLOUD_ROW_KEYS) {
    if (body[key] !== undefined) row[key] = body[key]
  }
  const title = String(body.title || '').trim()
  const caption = String(body.caption || '').trim()
  const mediaType = body.type === 'image' ? 'image' : 'video'
  const defaultCategory = defaultCategoryForMediaType(mediaType)
  const defaultModel = defaultModelForMediaType(mediaType)
  const prompt = buildDirectGenerationPrompt(body, mediaType) || caption || title
  return {
    row,
    coverUrl: String(body.coverUrl || '').trim(),
    mediaUrl: String(mediaUrls.find((url) => typeof url === 'string' && url) || '').trim(),
    meta: {
      category: defaultCategory,
      title,
      description: caption.slice(0, 200),
      prompt,
      model: defaultModel,
      mediaType,
    },
  }
}

/**
 * Job body for a cloud publish: walk the real stages, store the cloud's answer,
 * report failures.
 * @param {{ id: string, capability: { publishRemote: Function }, request: Record<string, any> }} args
 */
async function runCloudShareJob(args) {
  const { id, signal } = args
  try {
    const onStage = (stage) => {
      if (signal?.aborted) return
      if (CLOUD_SHARE_STAGE_ORDER.includes(stage)) patchCloudShareJob(id, { share_stage: stage })
    }
    onStage(SHARE_STAGES.GENERATING_PROMPT)
    await new Promise((r) => setTimeout(r, 60))
    if (signal?.aborted) return

    onStage(SHARE_STAGES.PUBLISHING)
    const result = await args.capability.publishRemote({
      id,
      coverUrl: args.request.coverUrl,
      mediaUrl: args.request.mediaUrl,
      meta: args.request.meta,
      onStage,
      signal,
    })
    if (signal?.aborted) return
    patchCloudShareJob(id, shareDonePatch(result))
  } catch (error) {
    if (signal?.aborted) return
    console.debug?.('[omnimux-inspiration] cloud share job failed:', error?.message || error)
    patchCloudShareJob(id, shareFailedPatch(error instanceof Error ? error.message : String(error)))
  }
}

/**
 * @param {string} id
 * @param {Record<string, any>} patch
 */
function patchCloudShareJob(id, patch) {
  const current = cloudShareJobs.get(id)
  if (!current) return null
  const next = { ...current, ...patch }
  cloudShareJobs.set(id, next)
  return next
}

/**
 * The hub capability, resolved per request so a plugin loaded after this one is
 * still picked up. Absent means the official surface is unmounted — the handler
 * says so instead of silently pretending the share worked.
 * @param {Record<string, any>} ctx
 */
function resolveShareCapability(ctx) {
  const source = ctx.inspirationShare
  const resolved = typeof source === 'function' ? source() : source
  return resolved && (typeof resolved.publishLocal === 'function' || typeof resolved.publishCloud === 'function' || typeof resolved.publishRemote === 'function') ? resolved : null
}

/**
 * @param {unknown} path
 * @returns {{ path: string } | null}
 */
function assetOf(path) {
  const value = typeof path === 'string' ? path.trim() : ''
  return value ? { path: value } : null
}

/**
 * Readable problem with a local asset, or `''` when it can be uploaded.
 * Also canonicalizes `asset.path` to its verified realpath inside `mediaDir`.
 * @param {{ path: string }} asset
 * @param {string | undefined} mediaDir
 * @returns {string}
 */
function inspectShareAsset(asset, mediaDir) {
  const checked = resolveContainedMediaFile(asset.path, mediaDir)
  if (!checked.ok) {
    if (checked.reason === 'missing') {
      return `素材文件不存在：${asset.path}（可能已被清理），请重新下载素材后再分享`
    }
    return '素材路径超出受管媒体目录或包含符号链接，已拒绝上传'
  }
  asset.path = checked.realPath
  const leaf = checked.realPath.split('/').pop() || checked.realPath
  return shareUploadLimitMessage(leaf, checked.size)
}

/**
 * The prompt a share carries.
 *
 * `content` is what the user typed or what the import stored; when it is empty
 * the AI breakdown's hook line stands in, because a decomposed item does have a
 * prompt — it is just stored in the deconstruction. Both empty is a real
 * "nothing to publish" and the handler says so.
 * @param {Record<string, any>} item
 * @returns {string}
 */
export function sharePromptOf(item) {
  const content = String(item?.content || '').trim()
  if (content) return content
  const deconstruction = item?.deconstruction
  if (typeof deconstruction === 'string') return deconstruction.trim()
  if (deconstruction && typeof deconstruction === 'object') {
    const row = /** @type {Record<string, any>} */ (deconstruction)
    for (const key of ['hook', 'prompt', 'replication', 'summary']) {
      const value = typeof row[key] === 'string' ? row[key].trim() : ''
      if (value) return value
    }
  }
  return ''
}

/**
 * Content of the publish, from the local row.
 * @param {Record<string, any>} item
 * @param {{ title?: string, prompt?: string, mediaType?: string, category?: string, model?: string }} [resolved]
 */
export function shareMetaOf(item, resolved = {}) {
  const mediaType = (resolved.mediaType || item?.type) === 'image' ? 'image' : 'video'
  const defaultCategory = defaultCategoryForMediaType(mediaType)
  const defaultModel = defaultModelForMediaType(mediaType)
  const category = String(resolved.category || item?.category || defaultCategory).trim()
  const title = String(resolved.title || item?.title || '').trim()
  const prompt = String(resolved.prompt || buildDirectGenerationPrompt(item, mediaType) || sharePromptOf(item)).trim()
  const model = String(resolved.model || item?.model || defaultModel).trim()

  return {
    category: category || defaultCategory,
    title,
    description: String(item?.content || item?.caption || '').trim().slice(0, 200),
    prompt,
    model: model || defaultModel,
    mediaType,
  }
}

/**
 * Job body: walk the real stages, store the cloud's answer, report failures.
 *
 * Every outcome is written to the row — including an unexpected throw — so the
 * page polling it always settles instead of reading "publishing" forever.
 * @param {{ store: Record<string, any>, id: string, capability: { publishLocal: Function }, cover: any, media: any, allowedRoot?: string, meta: Record<string, any> }} args
 */
async function runShareJob(args) {
  const { store, id, signal } = args
  try {
    if (signal?.aborted) return
    if (SHARE_STAGE_ORDER.includes(SHARE_STAGES.GENERATING_PROMPT)) {
      void safeUpdateShareRow(store, id, { share_stage: SHARE_STAGES.GENERATING_PROMPT })
    }
    await new Promise((r) => setTimeout(r, 60))
    if (signal?.aborted) return

    const result = await args.capability.publishLocal({
      cover: args.cover,
      media: args.media,
      meta: args.meta,
      allowedRoot: args.allowedRoot,
      signal,
      onStage: (stage) => {
        if (signal?.aborted) return
        if (SHARE_STAGE_ORDER.includes(stage)) void safeUpdateShareRow(store, id, { share_stage: stage })
      },
    })
    if (signal?.aborted) return
    await safeUpdateShareRow(store, id, shareDonePatch(result))
  } catch (error) {
    if (signal?.aborted) return
    console.debug?.('[omnimux-inspiration] local share job failed:', error?.message || error)
    await safeUpdateShareRow(store, id, shareFailedPatch(error instanceof Error ? error.message : String(error)))
  }
}
