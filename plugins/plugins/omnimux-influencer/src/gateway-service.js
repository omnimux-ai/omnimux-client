import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { URL } from 'node:url'
import { atomicWriteFile } from '../lib/host-kit.js'
import { createCloudAssetSync } from './asset-sync.js'
import { InfluencerError } from './errors.js'
import {
  assertPublicOrSiteMediaUrl,
  assertSafeLocalMediaPath,
  sniffMediaFormat,
} from './media-security.js'
import { ensureInfluencerDirs } from './paths.js'

const TEMPLATE_REF_RE = /^\/api\/reference-templates\/[a-z0-9][a-z0-9_-]{0,63}\/asset(?:\/[a-z0-9][a-z0-9_-]{0,63})?$/
const SAFE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

const CREATE_FIELDS = Object.freeze({
  character: [
    'request_id', 'tier', 'selection', 'brief', 'image_url',
    'model', 'model_version', 'view_mode', 'prompt', 'aspect_ratio',
    'framing', 'resolution', 'reference_images', 'identity_lock',
  ],
  multiview: ['request_id'],
  styling: [
    'request_id', 'model', 'model_version', 'resolution', 'aspect_ratio',
    'framing', 'subject_images', 'references', 'selection', 'preset_id', 'prompt',
  ],
  video: [
    'request_id', 'mode', 'character_task_id', 'image_urls', 'video_url',
    'video_task_id', 'resolution', 'aspect_ratio', 'prompt', 'duration_sec',
  ],
  upscale: [
    'request_id', 'media_type', 'model', 'source_task_id', 'image_url', 'image_urls',
    'video_url', 'resolution', 'resolution_limit', 'output_format', 'fps',
    'bitrate_level', 'bitrate', 'scene', 'enhance_style',
  ],
  recreate_analysis: ['video_url', 'image_urls', 'image_tags', 'prompt', 'resolution'],
  inspect_video: ['mode', 'video_url', 'video_task_id'],
})

function pickFields(source, allowedKeys) {
  const out = {}
  if (!source || typeof source !== 'object') return out
  for (const key of allowedKeys) {
    if (source[key] !== undefined) out[key] = source[key]
  }
  return out
}

function mapCloudError(err) {
  if (err instanceof InfluencerError) return err
  const code = typeof err?.code === 'string' ? err.code : ''
  const status = typeof err?.status === 'number' ? err.status : 500
  const message = err instanceof Error ? err.message : String(err)
  if (code === 'forbidden-path') {
    return new InfluencerError('forbidden-path', message || 'Local file path rejected by managed media policy', 403, err?.details)
  }
  if (code === 'needs-omnimux' || status === 401 || status === 403) {
    return new InfluencerError('needs-omnimux', message || 'OmniMux sign-in required', status === 403 ? 403 : 401)
  }
  if (code === 'quota-exceeded' || code === 'insufficient-quota' || status === 402) {
    return new InfluencerError('quota-exceeded', message || 'Insufficient OmniMux quota', 402, err?.details)
  }
  if (status === 400 || status === 404 || status === 409 || status === 413 || status === 422) {
    return new InfluencerError(code || 'invalid-input', message, status, err?.details)
  }
  return new InfluencerError(code || 'omnimux-request-failed', message, status, err?.details)
}

function resolveAssetIdFile(assetLibrary, rawRef) {
  let assetId = ''
  let fileId = ''
  if (rawRef.startsWith('asset:')) {
    assetId = rawRef.slice('asset:'.length).trim()
  } else {
    const parsed = new URL(rawRef, 'http://127.0.0.1')
    if (parsed.pathname !== '/omnimux/assets/library/preview') {
      throw new InfluencerError('invalid-input', 'Unsupported preview path', 400)
    }
    if (parsed.searchParams.has('path')) {
      throw new InfluencerError('invalid-input', 'Asset preview sub-path is not permitted', 400)
    }
    assetId = String(parsed.searchParams.get('id') || '').trim()
    fileId = String(parsed.searchParams.get('file') || '').trim()
  }
  if (!assetId) throw new InfluencerError('invalid-input', 'Missing asset id in reference', 400)
  if (!assetLibrary || typeof assetLibrary.getAsset !== 'function') {
    throw new InfluencerError('hub-unavailable', 'Asset Library service unavailable', 503)
  }
  const asset = assetLibrary.getAsset(assetId)
  if (!asset) throw new InfluencerError('not-found', `Asset "${assetId}" not found`, 404)
  const files = Array.isArray(asset.files) ? asset.files : []
  const picked = fileId
    ? files.find((f) => String(f?.id || '') === fileId)
    : (asset.cover || files[0])
  const realPath = picked?.real_path || picked?.path || asset.cover?.real_path || ''
  if (!realPath || !existsSync(realPath)) {
    throw new InfluencerError('not-found', `Asset "${assetId}" has no readable local file`, 404)
  }
  return realPath
}

function validateTaskId(value, label = 'task_id') {
  const id = typeof value === 'string' ? value.trim() : ''
  if (!id || !SAFE_ID_RE.test(id)) {
    throw new InfluencerError('invalid-input', `Invalid ${label}: expected 1-128 characters matching [A-Za-z0-9._:-]`, 400)
  }
  return id
}

export function createInfluencerGatewayService(options = {}) {
  const getService = options.getService ?? (() => undefined)
  const logger = options.logger ?? null
  const dirs = ensureInfluencerDirs(options)
  const defaultPollIntervalMs = typeof options.pollIntervalMs === 'number' && options.pollIntervalMs > 0
    ? options.pollIntervalMs
    : 2000

  const assetSync = createCloudAssetSync({
    getService,
    cacheDir: dirs.cacheDir,
    logger,
  })

  function requireCloudApi() {
    const api = getService('omnimuxInfluencer')
    if (!api) {
      throw new InfluencerError('hub-unavailable', 'OmniMux cloud influencer service unavailable (sign in required)', 503)
    }
    return api
  }

  function emitHubEvent(type, payload) {
    try {
      const hubEvents = getService('hubEvents')
      hubEvents?.emit?.({ type, payload })
    } catch (err) {
      logger?.warn?.('omnimux-influencer: failed to emit hub event', { type, error: err?.message })
    }
  }

  async function resolveMaterialUrl(rawValue, { kind = 'image', allowTemplateRef = false, maxBytes, signal } = {}) {
    const raw = typeof rawValue === 'string' ? rawValue.trim() : ''
    if (!raw) throw new InfluencerError('invalid-input', `Missing ${kind} reference`, 400)
    if (allowTemplateRef && TEMPLATE_REF_RE.test(raw)) return raw

    const api = requireCloudApi()
    const siteBase = String(api.getSiteBaseUrl?.() || '')
    let siteOrigin = ''
    if (siteBase) {
      try {
        siteOrigin = new URL(siteBase).origin
      } catch {
        siteOrigin = ''
      }
    }

    if (/^https?:\/\//i.test(raw)) {
      return assertPublicOrSiteMediaUrl(raw, siteOrigin)
    }

    let localFilePath = ''
    if (raw.startsWith('@') || raw.startsWith('rival:') || raw.startsWith('/omnimux-workflow/') || raw.startsWith('/omnimux/api/media/file?')) {
      const resolver = getService('mediaResolver')
      if (resolver && typeof resolver.resolveReference === 'function') {
        const res = await resolver.resolveReference(raw, {}, signal)
        if (res?.ok && typeof res.path === 'string' && res.path) {
          localFilePath = res.path
        } else if (res?.reason === 'not-managed' && typeof res.unwrappedPath === 'string' && res.unwrappedPath) {
          localFilePath = res.unwrappedPath
        } else {
          throw new InfluencerError('invalid-input', 'Unsupported or denied media reference', 400)
        }
      }
      if (!localFilePath && raw.startsWith('@')) {
        const seatLookup = raw.startsWith('@product/') || raw.startsWith('@products/') || raw.startsWith('@产品/') || raw.startsWith('@materials/products/')
          ? getService('productsLibrary')?.resolveManagedMedia
          : raw.startsWith('@inspiration/') || raw.startsWith('@materials/trending/')
            ? getService('inspirationLibrary')?.resolveManagedMedia
            : getService('assetLibrary')?.resolveManagedMedia
        if (typeof seatLookup === 'function') {
          const res = await seatLookup(raw)
          if (res?.ok && typeof res.path === 'string' && res.path) localFilePath = res.path
        }
      }
      if (!localFilePath && raw.startsWith('@')) {
        const rest = raw.slice(1)
        const quoted = rest.length >= 2 && rest.startsWith('"') && rest.endsWith('"')
        const inner = quoted ? rest.slice(1, -1) : rest
        if (inner.startsWith('~/') || (inner.length >= 2 && inner[0] === '~' && inner.charCodeAt(1) === 92)) {
          localFilePath = join(homedir(), inner.slice(2))
        } else if (inner.startsWith('/')) {
          localFilePath = inner
        }
      }
      if (!localFilePath) {
        throw new InfluencerError('invalid-input', 'Unsupported media reference', 400)
      }
    } else if (raw.startsWith('asset:') || raw.startsWith('/omnimux/assets/library/preview')) {
      localFilePath = resolveAssetIdFile(getService('assetLibrary'), raw)
    } else if (isAbsolute(raw)) {
      localFilePath = raw
    } else {
      throw new InfluencerError('invalid-input', 'Unsupported media reference', 400)
    }

    const safeLocal = await assertSafeLocalMediaPath(localFilePath, kind === 'video' ? 'video' : 'image')
    const uploadPath = kind === 'video' ? 'videos' : 'photos'
    try {
      const uploaded = await api.uploadLocalFile(safeLocal.physicalPath, { uploadPath, maxBytes, signal })
      return uploaded.file_url
    } catch (err) {
      throw mapCloudError(err)
    }
  }

  async function sleepWithSignal(ms, signal) {
    await new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new InfluencerError('cancelled', 'Operation aborted', 499))
        return
      }
      const timer = setTimeout(() => {
        signal?.removeEventListener?.('abort', onAbort)
        resolve()
      }, ms)
      const onAbort = () => {
        clearTimeout(timer)
        reject(new InfluencerError('cancelled', 'Operation aborted', 499))
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })
    })
  }

  async function waitForCloudTask(taskId, { timeoutSec = 600, signal } = {}) {
    const api = requireCloudApi()
    const deadline = Date.now() + Math.max(1, Number(timeoutSec) || 600) * 1000
    for (;;) {
      let task
      try {
        task = await api.getTask(taskId, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      const st = String(task?.status || '').toLowerCase()
      if (st === 'succeeded' || st === 'success') {
        emitHubEvent('omnimux:influencer:task-updated', { taskId, kind: task.kind, status: task.status })
        return task
      }
      if (st === 'failed' || st === 'error' || st === 'cancelled') {
        emitHubEvent('omnimux:influencer:task-updated', { taskId, kind: task.kind, status: task.status })
        throw new InfluencerError('generation-failed', task?.fail_reason || task?.message || `Task ${taskId} failed`, 422, { task })
      }
      const left = deadline - Date.now()
      if (left <= 0) {
        throw new InfluencerError('wait-timeout', `Timed out waiting for task ${taskId}; it continues in cloud`, 504, { taskId })
      }
      await sleepWithSignal(Math.min(defaultPollIntervalMs, left), signal)
    }
  }

  async function waitForRecreate(taskId, { timeoutSec = 600, signal } = {}) {
    const api = requireCloudApi()
    const deadline = Date.now() + Math.max(1, Number(timeoutSec) || 600) * 1000
    for (;;) {
      let analysis
      try {
        analysis = await api.getRecreateAnalysis(taskId, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      const st = String(analysis?.status || '').toLowerCase()
      if (st === 'success' || st === 'succeeded') return analysis
      if (st === 'failed' || st === 'error') {
        throw new InfluencerError('recreation-analysis-failed', analysis?.message || 'Recreation analysis failed', 422, { analysis })
      }
      const left = deadline - Date.now()
      if (left <= 0) {
        throw new InfluencerError('wait-timeout', `Timed out waiting for recreate analysis ${taskId}`, 504, { taskId })
      }
      await sleepWithSignal(Math.min(defaultPollIntervalMs, left), signal)
    }
  }

  async function finishTaskWithAutoSync(accepted, kind, { wait = true, timeoutSec = 600, signal } = {}) {
    const taskId = accepted?.task_id
    if (taskId) {
      emitHubEvent('omnimux:influencer:task-created', { taskId, kind })
    }
    if (wait === false || !taskId) {
      return { task: accepted, waited: false }
    }
    const completed = await waitForCloudTask(taskId, { timeoutSec, signal })
    const synced = await assetSync.autoIngestCloudTask({ ...completed, kind: completed.kind || kind })
    return {
      task: {
        ...completed,
        ...(synced?.asset?.id ? { assetId: synced.asset.id } : {}),
      },
      ...(synced?.asset ? { asset: synced.asset } : {}),
      waited: true,
    }
  }

  return {
    cacheDir: dirs.cacheDir,
    outputsDir: dirs.outputsDir,

    async getConfig() {
      const api = getService('omnimuxInfluencer')
      const identity = getService('identity')
      let siteBaseUrl = String(api?.getSiteBaseUrl?.() || process.env.OMNIMUX_SITE_URL || 'https://omnimux.ai')
        .trim()
        .replace(/\/+$/, '')
      let loggedIn = false
      let userId = null
      if (typeof identity?.status === 'function') {
        try {
          const st = await identity.status()
          loggedIn = st?.logged_in === true
          if (st?.base_url) siteBaseUrl = String(st.base_url).trim().replace(/\/+$/, '')
          const uid = Number(st?.id ?? st?.user?.id)
          if (loggedIn && Number.isSafeInteger(uid) && uid > 0) userId = uid
        } catch (err) {
          logger?.warn?.('omnimux-influencer: identity.status check failed', { error: err?.message })
        }
      }
      return {
        siteBaseUrl,
        embedUrl: `${siteBaseUrl}/influencer?embed=desktop`,
        loggedIn,
        userId,
      }
    },

    async getOverview(params = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      try {
        const [optionsRes, taxonomyRes, stylesRes, tasksRes] = await Promise.all([
          api.getOptions({ signal }),
          params.tier || params.locale ? api.getTaxonomy({ tier: params.tier, locale: params.locale }, { signal }) : api.getTaxonomy({}, { signal }),
          params.includeStyles ? api.getStyles({ surface: params.surface, category: params.category }, { signal }) : Promise.resolve(null),
          params.includeRecentTasks === false ? Promise.resolve(null) : api.listTasks({ page: 1, page_size: 10 }, { signal }),
        ])
        return {
          options: optionsRes,
          taxonomy: taxonomyRes,
          ...(stylesRes ? { styles: stylesRes } : {}),
          ...(tasksRes ? { recentTasks: tasksRes } : {}),
        }
      } catch (err) {
        throw mapCloudError(err)
      }
    },

    async generateCharacter(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.character)
      body.request_id = body.request_id || randomUUID()

      if (body.image_url !== undefined) {
        body.image_url = await resolveMaterialUrl(body.image_url, { kind: 'image', signal })
      }
      if (Array.isArray(body.reference_images)) {
        const uploaded = []
        for (const item of body.reference_images) {
          if (!item || typeof item !== 'object') {
            throw new InfluencerError('invalid-input', 'reference_images items must be objects', 400)
          }
          const url = await resolveMaterialUrl(item.url, { kind: 'image', signal })
          uploaded.push({ ...(item.slot ? { slot: item.slot } : {}), url })
        }
        body.reference_images = uploaded
      }

      let accepted
      try {
        accepted = await api.createCharacter(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      return finishTaskWithAutoSync(accepted, 'character', {
        wait: input.wait !== false,
        timeoutSec: input.timeoutSec,
        signal,
      })
    },

    async generateMultiView(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const parentTaskId = validateTaskId(input.parentTaskId || input.parent_task_id, 'parentTaskId')
      const body = pickFields(input, CREATE_FIELDS.multiview)
      body.request_id = body.request_id || randomUUID()

      let accepted
      try {
        accepted = await api.createMultiView(parentTaskId, body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      return finishTaskWithAutoSync(accepted, 'multiview', {
        wait: input.wait !== false,
        timeoutSec: input.timeoutSec,
        signal,
      })
    },

    async generateStyling(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.styling)
      body.request_id = body.request_id || randomUUID()
      if (!Array.isArray(body.subject_images) || body.subject_images.length < 1) {
        throw new InfluencerError('invalid-input', 'subject_images requires 1 to 3 images', 400)
      }
      const subjects = []
      for (const rawImg of body.subject_images) {
        subjects.push(await resolveMaterialUrl(rawImg, { kind: 'image', allowTemplateRef: false, signal }))
      }
      body.subject_images = subjects

      if (Array.isArray(body.references)) {
        const refs = []
        for (const ref of body.references) {
          if (!ref || typeof ref !== 'object') throw new InfluencerError('invalid-input', 'Invalid styling reference', 400)
          const nextRef = { ...ref }
          if (typeof ref.url === 'string' && ref.url.trim()) {
            nextRef.url = await resolveMaterialUrl(ref.url, { kind: 'image', allowTemplateRef: true, signal })
          }
          refs.push(nextRef)
        }
        body.references = refs
      }

      let accepted
      try {
        accepted = await api.createStyling(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      return finishTaskWithAutoSync(accepted, 'styling', {
        wait: input.wait !== false,
        timeoutSec: input.timeoutSec,
        signal,
      })
    },

    async planRecreate(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.recreate_analysis)
      if (!body.video_url) throw new InfluencerError('invalid-input', 'video_url is required', 400)
      body.video_url = await resolveMaterialUrl(body.video_url, { kind: 'video', maxBytes: 64 * 1024 * 1024, signal })
      if (!Array.isArray(body.image_urls) || body.image_urls.length < 1) {
        throw new InfluencerError('invalid-input', 'image_urls requires 1 to 30 images', 400)
      }
      const uploadedImages = []
      for (const rawImg of body.image_urls) {
        uploadedImages.push(await resolveMaterialUrl(rawImg, { kind: 'image', signal }))
      }
      body.image_urls = uploadedImages

      let accepted
      try {
        accepted = await api.analyzeRecreate(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      if (input.wait === false || !accepted?.task_id) {
        return { analysis: accepted, waited: false }
      }
      const completed = await waitForRecreate(accepted.task_id, { timeoutSec: input.timeoutSec, signal })
      return { analysis: completed, waited: true }
    },

    async inspectVideo(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.inspect_video)
      body.mode = body.mode || 'motion'
      if (body.video_url) {
        body.video_url = await resolveMaterialUrl(body.video_url, {
          kind: 'video',
          maxBytes: body.mode === 'recreate' ? 64 * 1024 * 1024 : 100 * 1024 * 1024,
          signal,
        })
      }
      if (body.video_task_id) {
        body.video_task_id = validateTaskId(body.video_task_id, 'video_task_id')
      }
      try {
        return await api.inspectVideo(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
    },

    async generateMotion(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.video)
      body.request_id = body.request_id || randomUUID()
      body.mode = body.mode || 'motion'

      if (body.video_url) {
        body.video_url = await resolveMaterialUrl(body.video_url, { kind: 'video', signal })
      }
      if (Array.isArray(body.image_urls)) {
        const imgs = []
        for (const rawImg of body.image_urls) {
          imgs.push(await resolveMaterialUrl(rawImg, { kind: 'image', signal }))
        }
        body.image_urls = imgs
      }

      let accepted
      try {
        accepted = await api.createVideo(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      return finishTaskWithAutoSync(accepted, body.mode, {
        wait: input.wait !== false,
        timeoutSec: input.timeoutSec,
        signal,
      })
    },

    async upscale(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      const body = pickFields(input, CREATE_FIELDS.upscale)
      body.request_id = body.request_id || randomUUID()

      if (body.image_url) {
        body.image_url = await resolveMaterialUrl(body.image_url, { kind: 'image', maxBytes: 10 * 1024 * 1024, signal })
      }
      if (Array.isArray(body.image_urls)) {
        const imgs = []
        for (const rawImg of body.image_urls) {
          imgs.push(await resolveMaterialUrl(rawImg, { kind: 'image', maxBytes: 10 * 1024 * 1024, signal }))
        }
        body.image_urls = imgs
      }
      if (body.video_url) {
        body.video_url = await resolveMaterialUrl(body.video_url, { kind: 'video', maxBytes: 200 * 1024 * 1024, signal })
      }

      let accepted
      try {
        accepted = await api.createUpscale(body, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      return finishTaskWithAutoSync(accepted, 'upscale', {
        wait: input.wait !== false,
        timeoutSec: input.timeoutSec,
        signal,
      })
    },

    async listTasks(input = {}, exec = {}) {
      const api = requireCloudApi()
      const signal = exec?.signal
      try {
        if (input.taskId || input.task_id) {
          const taskId = validateTaskId(input.taskId || input.task_id)
          const task = await api.getTask(taskId, { signal })
          const includeArtifacts = input.includeArtifacts !== false
          if (includeArtifacts && api.getTaskArtifacts) {
            try {
              const artifacts = await api.getTaskArtifacts(taskId, { signal })
              return { task, artifacts }
            } catch (err) {
              if (err?.status === 404) return { task }
              throw err
            }
          }
          return { task }
        }
        if (input.parentTaskId || input.parent_task_id) {
          const parentId = validateTaskId(input.parentTaskId || input.parent_task_id, 'parentTaskId')
          if (typeof api.getCharacter === 'function') {
            const character = await api.getCharacter(parentId, { signal })
            return {
              character,
              items: Array.isArray(character?.multiviews) ? character.multiviews : [],
            }
          }
        }
        const rawStatus = typeof input.status === 'string' ? input.status.trim() : undefined
        const normalizedStatus = rawStatus === 'in_progress' ? 'running' : rawStatus
        return await api.listTasks({
          page: input.page,
          page_size: input.pageSize ?? input.page_size,
          kind: input.kind,
          status: normalizedStatus,
        }, { signal })
      } catch (err) {
        throw mapCloudError(err)
      }
    },

    async getTask(taskId, exec = {}) {
      const api = requireCloudApi()
      const safeId = validateTaskId(taskId)
      try {
        return await api.getTask(safeId, { signal: exec?.signal })
      } catch (err) {
        throw mapCloudError(err)
      }
    },

    async saveAsset(input = {}) {
      return assetSync.syncCloudArtifact(input, { throwOnUnavailable: true })
    },

    async syncCloudArtifact(input = {}) {
      return assetSync.syncCloudArtifact(input, { throwOnUnavailable: true })
    },

    async prepareChatHandoff(input = {}, exec = {}) {
      const kind = input.kind === 'video' ? 'video' : input.kind === 'image' ? 'image' : ''
      if (!kind) throw new InfluencerError('invalid-input', 'kind must be image or video', 400)
      const url = typeof input.url === 'string' ? input.url.trim() : ''
      if (!url) throw new InfluencerError('invalid-input', 'url is required', 400)
      const api = requireCloudApi()

      let downloaded
      try {
        downloaded = await api.downloadArtifact(url, { signal: exec?.signal })
      } catch (err) {
        throw mapCloudError(err)
      }
      const sniffed = sniffMediaFormat(downloaded.buffer)
      if (!sniffed) {
        throw new InfluencerError('unsupported-media-type', 'Downloaded media failed signature inspection', 415)
      }
      if (sniffed.kind !== kind) {
        throw new InfluencerError('unsupported-media-type', `Downloaded media kind (${sniffed.kind}) does not match expected kind (${kind})`, 415)
      }
      const taskPart = input.taskId ? String(input.taskId).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 48) : 'media'
      const fileName = `handoff-${taskPart}-${Date.now()}-${randomUUID().slice(0, 8)}${sniffed.ext}`
      const localPath = join(dirs.outputsDir, fileName)
      await atomicWriteFile(localPath, downloaded.buffer)

      return {
        ok: true,
        localPath,
        fileName,
        mimeType: sniffed.mime,
        kind,
        ...(typeof input.title === 'string' && input.title.trim() ? { title: input.title.trim() } : {}),
        ...(input.taskId ? { taskId: String(input.taskId).trim() } : {}),
        previewUrl: `/omnimux/influencer/outputs/${encodeURIComponent(fileName)}`,
      }
    },
  }
}
