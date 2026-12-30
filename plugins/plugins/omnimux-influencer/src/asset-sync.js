import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { atomicWriteFile } from '../lib/host-kit.js'
import { InfluencerError } from './errors.js'
import { pruneCacheDir, sniffMediaFormat } from './media-security.js'

export const ASSET_NAME_MAX = 40
export const ASSET_DESCRIPTION_MAX = 4000

const AUTO_INGEST_KINDS = new Set(['character', 'sheet', 'multiview', 'styling'])
const VALID_ASSET_TYPES = new Set([
  'character', 'scene', 'prop', 'material', 'style', 'audio',
  'costume', 'pose', 'accessory', 'furniture', 'animal', 'lighting',
  'knowledge', 'custom',
])

function resolveLocalAssetType(explicitType, isVideoKind) {
  const raw = typeof explicitType === 'string' ? explicitType.trim().toLowerCase() : ''
  if (raw && (VALID_ASSET_TYPES.has(raw) || /^cat_[a-z0-9]{4,32}$/.test(raw))) return raw
  return isVideoKind ? 'custom' : 'character'
}

export function characterAssetSourceKey(taskId) {
  return `influencer:${String(taskId || '').trim()}`
}

export function clampUtf16Safe(value, max = ASSET_NAME_MAX) {
  const raw = typeof value === 'string' ? value : String(value ?? '')
  const limit = Number.isInteger(max) && max > 0 ? max : 0
  if (!raw || limit <= 0) return ''
  if (raw.length <= limit) return raw
  let out = ''
  for (const ch of raw) {
    if (out.length + ch.length > limit) break
    out += ch
  }
  return out
}

export function cleanRawAssetText(raw) {
  return String(raw ?? '')
    .replace(/[/\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function buildCharacterAssetName({ explicitName, brief, prompt, tier, kind, taskId } = {}) {
  const explicit = clampUtf16Safe(cleanRawAssetText(explicitName), ASSET_NAME_MAX).trim()
  if (explicit) return explicit

  const cleanBrief = clampUtf16Safe(cleanRawAssetText(brief), ASSET_NAME_MAX).trim()
  if (cleanBrief) return cleanBrief

  const cleanPrompt = clampUtf16Safe(cleanRawAssetText(prompt), ASSET_NAME_MAX).trim()
  if (cleanPrompt) return cleanPrompt

  const tail = String(taskId || '').replace(/^inf_/, '').slice(-6) || 'asset'
  if (tier === 'cats') return clampUtf16Safe(`猫咪角色 ${tail}`, ASSET_NAME_MAX)
  if (tier === 'dogs') return clampUtf16Safe(`狗狗角色 ${tail}`, ASSET_NAME_MAX)
  if (kind === 'styling') return clampUtf16Safe(`换装定妆 ${tail}`, ASSET_NAME_MAX)
  return clampUtf16Safe(`角色 ${tail}`, ASSET_NAME_MAX)
}

export function buildNameCandidates(baseName, taskId = '') {
  const cleanedBase = clampUtf16Safe(cleanRawAssetText(baseName), ASSET_NAME_MAX).trim() || '角色'
  const firstCodePoint = Array.from(cleanedBase)[0] || '角'
  const candidates = [cleanedBase]
  for (let n = 2; n <= 20; n += 1) {
    const suffix = ` (${n})`
    const stem = clampUtf16Safe(cleanedBase, Math.max(1, ASSET_NAME_MAX - suffix.length)).trimEnd() || firstCodePoint
    candidates.push(`${stem}${suffix}`)
  }
  const safeTail = clampUtf16Safe(
    String(taskId || '').replace(/[^a-zA-Z0-9_-]+/g, '').slice(-6) || 'asset',
    6,
  )
  const tail = `-${safeTail}`
  const fallbackStem = clampUtf16Safe(cleanedBase, Math.max(1, ASSET_NAME_MAX - tail.length)).trimEnd() || firstCodePoint
  candidates.push(`${fallbackStem}${tail}`)
  return [...new Set(candidates)]
}

function existingAssetFileTokens(existing) {
  const origNames = new Set()
  const baseNames = new Set()
  const rows = Array.isArray(existing?.files) ? existing.files : []
  for (const row of rows) {
    if (typeof row === 'string') {
      const b = basename(row)
      if (b) {
        origNames.add(b)
        baseNames.add(b)
      }
      continue
    }
    if (!row || typeof row !== 'object') continue
    if (typeof row.original_name === 'string' && row.original_name.trim()) {
      origNames.add(row.original_name.trim())
    }
    const p = typeof row.real_path === 'string' ? row.real_path : (typeof row.path === 'string' ? row.path : '')
    if (p) {
      const b = basename(p)
      if (b) baseNames.add(b)
    }
  }
  return { origNames, baseNames }
}

function isFileAlreadyAttached(originalName, tokens) {
  const orig = String(originalName || '').trim()
  return Boolean(orig && (tokens.origNames.has(orig) || tokens.baseNames.has(orig)))
}

function isNameConflictError(err) {
  return err?.code === 'name-conflict' || String(err?.message || '').toLowerCase().includes('name-conflict')
}

function sanitizeToken(value, fallback = 'item') {
  const cleaned = String(value || '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '')
  return cleaned || fallback
}

export function extractPrimaryArtifactUrl(taskOrArtifacts) {
  if (Array.isArray(taskOrArtifacts)) {
    for (const entry of taskOrArtifacts) {
      if (typeof entry === 'string' && entry.trim()) return entry.trim()
      if (entry && typeof entry === 'object') {
        const u = entry.content_url
          || entry.contentUrl
          || entry.url
          || entry.output_url
          || entry.download_url
          || entry.image_url
          || entry.video_url
        if (typeof u === 'string' && u.trim()) return u.trim()
      }
    }
    return ''
  }
  if (!taskOrArtifacts || typeof taskOrArtifacts !== 'object') return ''
  const direct = [
    taskOrArtifacts.content_url,
    taskOrArtifacts.contentUrl,
    taskOrArtifacts.output_url,
    taskOrArtifacts.outputUrl,
    taskOrArtifacts.download_url,
    taskOrArtifacts.downloadUrl,
    taskOrArtifacts.image_url,
    taskOrArtifacts.imageUrl,
    taskOrArtifacts.video_url,
    taskOrArtifacts.videoUrl,
    taskOrArtifacts.artifact_url,
    taskOrArtifacts.url,
  ]
  for (const candidate of direct) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim()
  }
  const arrays = [
    taskOrArtifacts.artifacts,
    taskOrArtifacts.outputs,
    taskOrArtifacts.items,
    taskOrArtifacts.task?.artifacts,
  ]
  for (const list of arrays) {
    if (!Array.isArray(list)) continue
    for (const entry of list) {
      if (typeof entry === 'string' && entry.trim()) return entry.trim()
      if (entry && typeof entry === 'object') {
        const u = entry.content_url
          || entry.contentUrl
          || entry.url
          || entry.output_url
          || entry.download_url
          || entry.image_url
          || entry.video_url
        if (typeof u === 'string' && u.trim()) return u.trim()
      }
    }
  }
  return ''
}

export function createCloudAssetSync({
  getService,
  cacheDir,
  logger = null,
}) {
  const inFlightByRoot = new Map()

  function withRootLock(lockKey, fn) {
    const key = String(lockKey || '__default__')
    const prev = inFlightByRoot.get(key) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const settled = run.then(() => undefined, () => undefined)
    inFlightByRoot.set(key, settled)
    return run.finally(() => {
      if (inFlightByRoot.get(key) === settled) {
        inFlightByRoot.delete(key)
      }
    })
  }

  async function syncCloudArtifact(input = {}, options = {}) {
    const throwOnUnavailable = options.throwOnUnavailable !== false
    const influencerApi = getService?.('omnimuxInfluencer')
    const assetLibrary = getService?.('assetLibrary')
    if (!assetLibrary || typeof assetLibrary.saveTypedAsset !== 'function') {
      if (!throwOnUnavailable) return null
      throw new InfluencerError('hub-unavailable', 'Asset Library service is offline or unavailable (needs-hub)', 503)
    }

    const taskId = String(input.taskId || '').trim()
    let taskDetail = input.task && typeof input.task === 'object' ? input.task : null
    if (!taskDetail && taskId && influencerApi?.getTask && !input.imageUrl && !input.videoUrl) {
      taskDetail = await influencerApi.getTask(taskId)
    }

    const taskInput = taskDetail?.input && typeof taskDetail.input === 'object' ? taskDetail.input : null
    const kind = String(input.kind || taskDetail?.kind || taskDetail?.task_kind || 'sheet').trim().toLowerCase()
    const parentTaskId = String(
      input.parentTaskId
      || taskDetail?.parent_task_id
      || taskDetail?.parentTaskId
      || taskInput?.parent_task_id
      || '',
    ).trim()
    const rootTaskId = (kind === 'multiview' && parentTaskId) ? parentTaskId : taskId

    let mediaUrl = String(input.imageUrl || input.videoUrl || '').trim()
    if (!mediaUrl && taskDetail) {
      mediaUrl = extractPrimaryArtifactUrl(taskDetail)
    }
    if (!mediaUrl && taskId && influencerApi?.getTaskArtifacts) {
      const artifactsRes = await influencerApi.getTaskArtifacts(taskId)
      mediaUrl = extractPrimaryArtifactUrl(artifactsRes)
    }
    if (!mediaUrl) {
      if (!throwOnUnavailable) return null
      throw new InfluencerError('invalid-input', 'Cloud task artifact URL is unavailable', 400)
    }

    if (!influencerApi || typeof influencerApi.downloadArtifact !== 'function') {
      if (!throwOnUnavailable) return null
      throw new InfluencerError('hub-unavailable', 'OmniMux cloud influencer seam is unavailable', 503)
    }

    const hasVideoArtifact = Array.isArray(taskDetail?.artifacts)
      && taskDetail.artifacts.some((a) => String(a?.type || '').toLowerCase() === 'video' && Boolean(a?.content_url || a?.url))
    const isVideoKind = Boolean(input.videoUrl)
      || ['video', 'motion', 'replace', 'recreate', 'video_upscale'].includes(kind)
      || String(taskDetail?.media_type || taskInput?.media_type || '').toLowerCase() === 'video'
      || Boolean(taskDetail?.video_url)
      || hasVideoArtifact
    const lockKey = rootTaskId || `ad_hoc:${mediaUrl}`

    return await withRootLock(lockKey, async () => {
      const sourceKey = rootTaskId ? characterAssetSourceKey(rootTaskId) : ''
      let existing = null
      if (sourceKey && typeof assetLibrary.findBySource === 'function') {
        const bySrc = await assetLibrary.findBySource(sourceKey, { requireFiles: true })
        if (bySrc?.id) {
          existing = (typeof assetLibrary.getAsset === 'function' ? await assetLibrary.getAsset(bySrc.id) : null) || bySrc
        }
      }

      const roleTag = kind === 'multiview'
        ? 'multiview'
        : kind === 'styling'
          ? 'styling'
          : isVideoKind
            ? 'video'
            : 'sheet'

      // Check already-attached before downloading binary bytes for fast idempotency.
      if (existing) {
        const tokens = existingAssetFileTokens(existing)
        const expectedPrefix = taskId ? `${sanitizeToken(taskId)}-${roleTag}` : ''
        const alreadyHasRole = expectedPrefix
          && ([...tokens.origNames].some((n) => n.startsWith(expectedPrefix))
            || [...tokens.baseNames].some((n) => n.startsWith(expectedPrefix)))
        if (alreadyHasRole || (!input.imageUrl && !input.videoUrl && tokens.origNames.size > 0 && kind !== 'multiview')) {
          return { ok: true, asset: existing, alreadySaved: true }
        }
      }

      const downloaded = await influencerApi.downloadArtifact(mediaUrl)
      const sniffed = sniffMediaFormat(downloaded.buffer)
      if (!sniffed) {
        throw new InfluencerError('unsupported-media-type', 'Downloaded artifact failed media signature inspection', 415)
      }
      const effectiveIsVideo = isVideoKind || sniffed.kind === 'video'
      const effectiveAssetType = resolveLocalAssetType(input.assetType, effectiveIsVideo)
      const finalRoleTag = effectiveIsVideo && roleTag === 'sheet' ? 'video' : roleTag
      const ext = sniffed.ext
      const baseTag = taskId ? sanitizeToken(taskId) : sanitizeToken(input.name || Date.now(), 'artifact')
      const originalName = `${baseTag}-${finalRoleTag}${ext}`
      const localPath = join(cacheDir, `${baseTag}-${finalRoleTag}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`)
      await atomicWriteFile(localPath, downloaded.buffer)
      pruneCacheDir(cacheDir, { logger })

      if (existing) {
        const tokens = existingAssetFileTokens(existing)
        if (isFileAlreadyAttached(originalName, tokens)) {
          return { ok: true, asset: existing, alreadySaved: true }
        }
        if (typeof assetLibrary.attachFiles === 'function') {
          const attached = await assetLibrary.attachFiles({
            assetId: existing.id,
            files: [{ real_path: localPath, original_name: originalName }],
          })
          const finalAsset = attached?.asset && typeof attached.asset === 'object' ? attached.asset : existing
          return { ok: true, asset: finalAsset, alreadySaved: false }
        }
        return { ok: true, asset: existing, alreadySaved: true }
      }

      const assetName = buildCharacterAssetName({
        explicitName: input.name,
        brief: input.brief || taskDetail?.brief || taskInput?.brief,
        prompt: taskDetail?.prompt || taskInput?.prompt,
        tier: taskDetail?.tier || taskInput?.tier,
        kind,
        taskId: rootTaskId || taskId,
      })
      const candidates = buildNameCandidates(assetName, rootTaskId || taskId)
      const description = clampUtf16Safe(
        String(input.description || taskDetail?.brief || taskInput?.brief || taskDetail?.prompt || taskInput?.prompt || ''),
        ASSET_DESCRIPTION_MAX,
      )
      const tags = Array.isArray(input.tags)
        ? input.tags
        : [taskDetail?.tier || taskInput?.tier, kind, 'influencer'].filter(Boolean)

      let saved = null
      let lastConflictError = null
      for (const candidateName of candidates) {
        try {
          saved = await assetLibrary.saveTypedAsset({
            name: candidateName,
            type: effectiveAssetType,
            description,
            tags,
            source: sourceKey || 'omnimux-influencer',
            files: [{ real_path: localPath, original_name: originalName }],
          })
          lastConflictError = null
          break
        } catch (err) {
          if (isNameConflictError(err)) {
            lastConflictError = err
            continue
          }
          throw err
        }
      }
      if (!saved) {
        throw lastConflictError || new InfluencerError('name-conflict', 'an asset with this name already exists', 409)
      }

      const createdAsset = saved?.asset && typeof saved.asset === 'object' ? saved.asset : saved
      if (
        typeof assetLibrary.attachFiles === 'function'
        && createdAsset?.id
        && !saved?.filesAttached
        && !createdAsset?.filesAttached
        && !(Array.isArray(createdAsset?.files) && createdAsset.files.length > 0)
        && (await access(localPath).then(() => true, () => false))
      ) {
        const attached = await assetLibrary.attachFiles({
          assetId: createdAsset.id,
          files: [{ real_path: localPath, original_name: originalName }],
        })
        if (attached?.asset && typeof attached.asset === 'object') {
          return { ok: true, asset: attached.asset, alreadySaved: false }
        }
      }

      return { ok: true, asset: createdAsset, alreadySaved: false }
    })
  }

  async function autoIngestCloudTask(task) {
    if (!task || typeof task !== 'object') return null
    const kind = String(task.kind || task.task_kind || '').trim().toLowerCase()
    if (!AUTO_INGEST_KINDS.has(kind)) return null
    const st = String(task.status || '').trim().toUpperCase()
    if (st !== 'SUCCEEDED' && st !== 'SUCCESS') return null
    try {
      return await syncCloudArtifact({
        taskId: String(task.task_id || task.id || '').trim(),
        parentTaskId: String(task.parent_task_id || task.parentTaskId || '').trim(),
        kind,
        task,
      }, { throwOnUnavailable: false })
    } catch (err) {
      logger?.warn?.('omnimux-influencer: auto asset-library ingest failed', {
        taskId: task.task_id || task.id,
        code: err?.code,
        error: err?.message,
      })
      return null
    }
  }

  return {
    syncCloudArtifact,
    autoIngestCloudTask,
  }
}
