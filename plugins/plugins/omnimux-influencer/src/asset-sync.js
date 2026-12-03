import { existsSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { InfluencerError } from './errors.js'

export const ASSET_NAME_MAX = 40
export const ASSET_DESCRIPTION_MAX = 4000

const HUMAN_NAME_CATEGORIES = Object.freeze([
  'gender',
  'age',
  'ethnicity_origin_base',
  'aesthetic',
  'hair',
])

const ANIMAL_NAME_CATEGORIES = Object.freeze([
  'animal_breed',
  'coat_color',
  'coat_pattern',
])

export function characterAssetSourceKey(taskId) {
  return `influencer:${String(taskId || '').trim()}`
}

/**
 * Truncate string cleanly by UTF-16 code units without splitting surrogate pairs.
 *
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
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

function cleanRawAssetText(raw) {
  return String(raw ?? '')
    .replace(/[/\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function parseTaskInputMeta(task, logger = null) {
  if (!task?.properties?.input) return {}
  try {
    const parsed = JSON.parse(task.properties.input)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (err) {
    logger?.warn?.('omnimux-influencer: parse task input meta failed', { taskId: task.task_id, error: err?.message })
    return {}
  }
}

function resolveSelectionTraitLabels(taxonomy, localeLabels, categoryIds, selection, limit) {
  if (!selection || typeof selection !== 'object') return []
  const cats = Array.isArray(taxonomy?.categories) ? taxonomy.categories : []
  const labels = []
  for (const catId of categoryIds) {
    const picked = Array.isArray(selection[catId]) ? selection[catId] : []
    if (!picked.length) continue
    const cat = cats.find((c) => c.id === catId)
    for (const optId of picked) {
      const opt = cat?.options?.find((o) => o.id === optId)
      const en = String(opt?.label_en || opt?.label || '').trim()
      if (!en || /^none$/i.test(en)) continue
      const localized = cleanRawAssetText((localeLabels && localeLabels[en]) || en)
      if (!localized || labels.includes(localized)) continue
      labels.push(localized)
      if (labels.length >= limit) return labels
    }
  }
  return labels
}

/**
 * Build a concise, valid (`<= 40` chars, slash-free) display name for a Character Library asset.
 *
 * @param {{
 *   explicitName?: unknown,
 *   meta?: Record<string, any>,
 *   task?: Record<string, any> | null,
 *   taxonomy?: Record<string, any> | null,
 *   localeLabels?: Record<string, string> | null,
 * }} [params]
 * @returns {string}
 */
export function buildCharacterAssetName({ explicitName, meta = {}, task = null, taxonomy = null, localeLabels = null } = {}) {
  const explicit = clampUtf16Safe(cleanRawAssetText(explicitName), ASSET_NAME_MAX).trim()
  if (explicit) return explicit

  const brief = clampUtf16Safe(cleanRawAssetText(meta?.brief), ASSET_NAME_MAX).trim()
  if (brief) return brief

  const shortTail = String(task?.task_id || '').replace(/^inf_/, '').slice(-6)
  const tier = String(meta?.tier || 'normal')
  const isAnimal = tier === 'cats' || tier === 'dogs'

  if (isAnimal) {
    const prefix = tier === 'cats' ? '猫咪角色' : '狗狗角色'
    const traits = resolveSelectionTraitLabels(taxonomy, localeLabels, ANIMAL_NAME_CATEGORIES, meta?.selection, 2)
    const raw = traits.length > 0 ? `${prefix} ${traits.join(' ')}` : `${prefix} ${shortTail || '定妆'}`
    return clampUtf16Safe(cleanRawAssetText(raw), ASSET_NAME_MAX).trim() || prefix
  }

  const traits = resolveSelectionTraitLabels(taxonomy, localeLabels, HUMAN_NAME_CATEGORIES, meta?.selection, 3)
  if (traits.length > 0) {
    return clampUtf16Safe(cleanRawAssetText(`角色 ${traits.join(' ')}`), ASSET_NAME_MAX).trim() || '角色'
  }
  if (meta?.image_mode === 'edit') {
    return clampUtf16Safe(cleanRawAssetText(`参考角色 ${shortTail || '编辑'}`), ASSET_NAME_MAX).trim() || '参考角色'
  }
  return clampUtf16Safe(cleanRawAssetText(`角色 ${shortTail || '定妆'}`), ASSET_NAME_MAX).trim() || '角色'
}

/**
 * Generate bounded name candidates (`base`, `stem (2)..(20)`, `stem-tail`) all within 40 UTF-16 units.
 *
 * @param {string} baseName
 * @param {string} [taskId]
 * @returns {string[]}
 */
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

function isFileSpecAlreadyAttached(spec, tokens) {
  const orig = String(spec?.original_name || '').trim()
  const realBase = spec?.real_path ? basename(spec.real_path) : ''
  if (orig && (tokens.origNames.has(orig) || tokens.baseNames.has(orig))) return true
  if (realBase && (tokens.origNames.has(realBase) || tokens.baseNames.has(realBase))) return true
  return false
}

function isNameConflictError(err) {
  return err?.code === 'name-conflict' || String(err?.message || '').toLowerCase().includes('name-conflict')
}

export function createCharacterAssetSync({
  taskStore,
  getService,
  uploads = null,
  configStore = null,
  taxonomy = null,
  localeLabels = null,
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

  function resolveRootAndChild(task) {
    if (!task) return { rootTask: null, childTask: null }
    if (task.kind === 'multiview' && task.parent_task_id) {
      const parent = taskStore.getTask(task.parent_task_id)
      if (parent) return { rootTask: parent, childTask: task }
    }
    return { rootTask: task, childTask: null }
  }

  function collectFileSpecs({ latestRoot, allowLocalPath, input }) {
    const fileSpecs = []
    const seenPaths = new Set()
    const pushFile = (absPath, originalName) => {
      if (!absPath || !existsSync(absPath) || seenPaths.has(absPath)) return
      seenPaths.add(absPath)
      fileSpecs.push({
        real_path: absPath,
        original_name: originalName || basename(absPath),
      })
    }

    if (latestRoot?.outputPath && existsSync(latestRoot.outputPath)) {
      const ext = extname(latestRoot.outputPath) || '.png'
      const roleTag = latestRoot.kind === 'multiview' ? 'multiview' : 'sheet'
      pushFile(latestRoot.outputPath, `${latestRoot.task_id}-${roleTag}${ext}`)
    }

    if (latestRoot) {
      const children = taskStore.listTasks({ parentTaskId: latestRoot.task_id })
        .slice()
        .sort((a, b) => (a.id || 0) - (b.id || 0))
      for (const mv of children) {
        const mvDone = ['SUCCESS', 'SUCCEEDED'].includes(String(mv.status || '').toUpperCase())
        if (mvDone && mv.outputPath && existsSync(mv.outputPath)) {
          const ext = extname(mv.outputPath) || '.png'
          pushFile(mv.outputPath, `${mv.task_id}-multiview${ext}`)
        }
      }
    }

    if (allowLocalPath && input.filePath && existsSync(input.filePath)) {
      pushFile(input.filePath, basename(input.filePath))
    } else if (typeof input.mediaUrl === 'string' && input.mediaUrl.startsWith('/omnimux/influencer/media/') && uploads) {
      const siteOrigin = configStore?.readConfig?.()?.siteOrigin
      const resolvedLocal = uploads.resolveRefToLocalOrUrl(input.mediaUrl, siteOrigin)
      if (resolvedLocal && existsSync(resolvedLocal)) {
        pushFile(resolvedLocal, basename(resolvedLocal))
      }
    }

    return fileSpecs
  }

  function persistAssetId(assetId, latestRoot, latestChild) {
    if (!assetId) return
    if (latestRoot && latestRoot.assetId !== assetId) {
      taskStore.updateTask(latestRoot.task_id, { assetId })
    }
    if (latestChild && latestChild.assetId !== assetId) {
      taskStore.updateTask(latestChild.task_id, { assetId })
    }
  }

  async function syncCharacterTask(input = {}, options = {}) {
    const allowLocalPath = options.allowLocalPath === true
    const throwOnUnavailable = options.throwOnUnavailable !== false
    const taskId = String(input.taskId || '').trim()
    const task = taskId ? taskStore.getTask(taskId) : null
    if (taskId && !task) {
      throw new InfluencerError('not-found', `Task "${taskId}" not found`, 404)
    }
    if (input.filePath && !allowLocalPath) {
      throw new InfluencerError('not-local', 'Arbitrary local filePath is not allowed over HTTP', 403)
    }

    const assetLibrary = getService?.('assetLibrary')
    if (!assetLibrary || typeof assetLibrary.saveTypedAsset !== 'function') {
      if (!throwOnUnavailable) return null
      throw new InfluencerError('hub-unavailable', 'Asset Library service is offline or unavailable (needs-hub)', 503)
    }

    const { rootTask, childTask } = resolveRootAndChild(task)
    const lockKey = rootTask
      ? rootTask.task_id
      : `__ad_hoc__:${String(input.filePath || input.mediaUrl || 'direct')}`

    return await withRootLock(lockKey, async () => {
      const latestRoot = rootTask ? (taskStore.getTask(rootTask.task_id) || rootTask) : null
      const latestChild = childTask ? (taskStore.getTask(childTask.task_id) || childTask) : null
      const fileSpecs = collectFileSpecs({ latestRoot, allowLocalPath, input })

      if (fileSpecs.length === 0) {
        if (!throwOnUnavailable) return null
        throw new InfluencerError('invalid-input', 'Local generated file not found to save to Asset Library', 400)
      }

      const sourceKey = latestRoot ? characterAssetSourceKey(latestRoot.task_id) : ''
      let existing = null

      if (latestRoot?.assetId && typeof assetLibrary.getAsset === 'function') {
        const byId = await assetLibrary.getAsset(latestRoot.assetId)
        if (byId && (!Array.isArray(byId.files) || byId.files.length > 0)) {
          existing = byId
        }
      }

      if (!existing && sourceKey && typeof assetLibrary.findBySource === 'function') {
        const bySrc = await assetLibrary.findBySource(sourceKey, { requireFiles: true })
        if (bySrc?.id) {
          existing = (typeof assetLibrary.getAsset === 'function' ? await assetLibrary.getAsset(bySrc.id) : null) || bySrc
        }
      }

      if (existing) {
        let finalAsset = existing
        let attachedMore = false
        if (Array.isArray(existing.files) && typeof assetLibrary.attachFiles === 'function') {
          const tokens = existingAssetFileTokens(existing)
          const missing = fileSpecs.filter((spec) => !isFileSpecAlreadyAttached(spec, tokens))
          if (missing.length > 0) {
            const attached = await assetLibrary.attachFiles({ assetId: existing.id, files: missing })
            finalAsset = attached?.asset && typeof attached.asset === 'object' ? attached.asset : existing
            attachedMore = true
          }
        }
        persistAssetId(finalAsset.id || existing.id, latestRoot, latestChild)
        return { ok: true, asset: finalAsset, alreadySaved: !attachedMore }
      }

      const meta = parseTaskInputMeta(latestRoot || latestChild, logger)
      const assetName = buildCharacterAssetName({
        explicitName: input.name,
        meta,
        task: latestRoot || latestChild,
        taxonomy,
        localeLabels,
      })
      const candidates = buildNameCandidates(assetName, latestRoot?.task_id || input.taskId || '')
      const description = clampUtf16Safe(
        String(input.description || meta.brief || latestRoot?.prompt || latestChild?.prompt || ''),
        ASSET_DESCRIPTION_MAX,
      )
      const tags = Array.isArray(input.tags)
        ? input.tags
        : [meta.tier || 'normal', 'influencer'].filter(Boolean)

      let saved = null
      let lastConflictError = null
      for (const candidateName of candidates) {
        try {
          saved = await assetLibrary.saveTypedAsset({
            name: candidateName,
            type: 'character',
            description,
            tags,
            source: sourceKey || 'omnimux-influencer',
            files: fileSpecs,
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
      ) {
        const attached = await assetLibrary.attachFiles({ assetId: createdAsset.id, files: fileSpecs })
        if (attached?.asset && typeof attached.asset === 'object') {
          persistAssetId(attached.asset.id, latestRoot, latestChild)
          return { ok: true, asset: attached.asset, alreadySaved: false }
        }
      }

      persistAssetId(createdAsset?.id || '', latestRoot, latestChild)
      return { ok: true, asset: createdAsset, alreadySaved: false }
    })
  }

  async function autoIngestTask(task) {
    if (!task || !['sheet', 'multiview'].includes(task.kind)) return null
    const st = String(task.status || '').toUpperCase()
    if (st !== 'SUCCESS' && st !== 'SUCCEEDED') return null
    try {
      return await syncCharacterTask({ taskId: task.task_id }, { throwOnUnavailable: false })
    } catch (err) {
      logger?.warn?.('omnimux-influencer: auto asset-library ingest failed', {
        taskId: task.task_id,
        code: err?.code,
        error: err?.message,
      })
      return null
    }
  }

  return {
    syncCharacterTask,
    autoIngestTask,
  }
}
