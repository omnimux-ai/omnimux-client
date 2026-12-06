import { copyFileSync, existsSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { InfluencerError } from './errors.js'
import { buildCharacterPrompt, buildMultiViewPrompt, buildReferencePrompt, combineStylePrompt } from './domain/prompt-builder.js'
import { normalizeSelection, validateSelection } from './domain/taxonomy.js'
import { clampMotionParams } from './domain/model-eligibility.js'
import { normalizeMentions } from './domain/mention.js'

export function normalizeAuthStatus(raw, fallbackSignedIn = false) {
  if (!raw || typeof raw !== 'object') {
    return { authenticated: fallbackSignedIn, logged_in: fallbackSignedIn, verified: null, base_url: '' }
  }
  const loggedIn = typeof raw.logged_in === 'boolean'
    ? raw.logged_in
    : typeof raw.authenticated === 'boolean'
      ? raw.authenticated
      : typeof raw.signedIn === 'boolean'
        ? raw.signedIn
        : typeof raw.loggedIn === 'boolean'
          ? raw.loggedIn
          : fallbackSignedIn
  return {
    authenticated: loggedIn,
    logged_in: loggedIn,
    verified: raw.verified ?? null,
    base_url: typeof raw.base_url === 'string' ? raw.base_url : '',
  }
}

export function createInfluencerRunner({ store, dirs, uploads, getService, taxonomy, configStore, logger, onCharacterReady = null }) {
  const controllers = new Map()
  const pendingRuns = new Map()
  const activeMultiViewParents = new Set()

  function launchTaskExecution(task, ctrl, executeFn, { wait = true, fallbackError = 'Generation failed' } = {}) {
    controllers.set(task.task_id, ctrl)
    const runPromise = (async () => {
      try {
        return await executeFn(ctrl.signal)
      } catch (err) {
        const stillExists = Boolean(store.getTask(task.task_id))
        const updated = stillExists
          ? store.updateTask(task.task_id, {
              status: ctrl.signal.aborted ? 'CANCELLED' : 'FAILED',
              fail_reason: err?.message || fallbackError,
            })
          : null
        if (updated) {
          emitTaskEvent('influencer:task-updated', updated)
        }
        if (wait !== false) throw err
        logger?.warn?.('omnimux-influencer: background task failed', {
          taskId: task.task_id,
          kind: task.kind,
          error: err?.message,
        })
        return updated || null
      } finally {
        controllers.delete(task.task_id)
        pendingRuns.delete(task.task_id)
      }
    })()

    pendingRuns.set(task.task_id, runPromise)
    if (wait === false) {
      return task
    }
    return runPromise
  }

  function emitTaskEvent(type, payload) {
    try {
      getService?.('hubEvents')?.emit?.({ type, payload })
    } catch (err) {
      logger?.warn?.('omnimux-influencer: hubEvents.emit failed', { error: err?.message })
    }
  }

  async function requireAuth() {
    const identity = getService?.('identity')
    if (!identity) return normalizeAuthStatus(null, true)
    const rawStatus = typeof identity.status === 'function' ? await identity.status() : identity.getSnapshot?.()
    const normalized = normalizeAuthStatus(rawStatus, false)
    if (!normalized.logged_in) {
      throw new InfluencerError('auth-required', 'Sign in to OmniMux Hub is required to run generation tasks', 401)
    }
    return normalized
  }

  function persistLocalOutput(resultObj, defaultPrefix, ext = '.png') {
    const outPath = resultObj?.dest || resultObj?.path || resultObj?.filePath
    if (outPath && existsSync(outPath)) {
      const target = outPath.startsWith(dirs.outputsDir)
        ? outPath
        : join(dirs.outputsDir, `${defaultPrefix}-${randomUUID().slice(0, 8)}${extname(outPath) || ext}`)
      if (target !== outPath) copyFileSync(outPath, target)
      return { outputPath: target, outputUrl: uploads.toMediaUrl(target) }
    }
    if (typeof resultObj?.url === 'string' && resultObj.url) {
      return { outputPath: '', outputUrl: resultObj.url }
    }
    return { outputPath: '', outputUrl: '' }
  }

  async function resolveInputRef(ref, kindHint, slotContract = null) {
    const siteOrigin = configStore.readConfig().siteOrigin
    const resolved = uploads.resolveRefToLocalOrUrl(ref, siteOrigin)
    if (!resolved) return ''
    if (resolved.startsWith('http://') || resolved.startsWith('https://')) {
      return uploads.cacheRemoteMedia(resolved, kindHint, siteOrigin, { slotContract })
    }
    if (existsSync(resolved)) {
      await uploads.validateResolvedLocalFile(resolved, kindHint, slotContract)
    }
    return resolved
  }

  function resolveImageRefOperation(effectiveRole) {
    const ops = Array.isArray(effectiveRole?.constraints?.operations) ? effectiveRole.constraints.operations : []
    if (ops.includes('image_to_image')) return 'image_to_image'
    if (ops.includes('multi_reference')) return 'multi_reference'
    return 'image_to_image'
  }

  function pickPreferredResolution(effectiveRole, preferred = '2K') {
    const list = Array.isArray(effectiveRole?.constraints?.resolutions) ? effectiveRole.constraints.resolutions : []
    const needle = String(preferred || '').trim().toUpperCase()
    if (!needle) return undefined
    return list.find((entry) => String(entry || '').trim().toUpperCase() === needle)
  }

  async function runCharacterSheet({
    tier = 'normal',
    selection = {},
    brief = '',
    referenceImage = '',
    surfaceContract = null,
    effectiveRole,
    wait = true,
  }) {
    await requireAuth()
    const normalized = normalizeSelection(taxonomy, tier, selection)
    const validation = validateSelection(taxonomy, tier, normalized)
    if (!validation.valid) {
      throw new InfluencerError(
        'conflict-rules',
        validation.conflicts.map((c) => c.messageKey).join('; '),
        400,
        { conflicts: validation.conflicts },
      )
    }
    if (!effectiveRole?.effectiveModel) {
      throw new InfluencerError('hub-unavailable', 'Image generation model not found in Hub catalog (requires active Hub modelCatalog)', 503)
    }
    if (effectiveRole.status === 'delisted') {
      throw new InfluencerError(
        'model-delisted',
        `Selected sheet model "${effectiveRole.configuredModel}" is delisted or not found in Hub catalog; please select another model in Models tab.`,
        409,
        { role: 'sheetImage', configuredModel: effectiveRole.configuredModel },
      )
    }

    const imageGenerate = getService?.('imageGenerate')
    if (!imageGenerate || typeof imageGenerate.execute !== 'function') {
      throw new InfluencerError('hub-unavailable', 'Hub imageGenerate service is offline or unavailable (needs-hub)', 503)
    }

    const imgSlot = surfaceContract?.image || effectiveRole.constraints?.mediaSlots?.image || null
    if (referenceImage && imgSlot && !imgSlot.supported) {
      throw new InfluencerError('invalid-input', 'Selected character model does not support reference images', 400)
    }

    const refPath = referenceImage ? await resolveInputRef(referenceImage, 'image', imgSlot) : ''
    const prompt = refPath
      ? buildReferencePrompt(taxonomy, { tier, selection: validation.selection, brief })
      : buildCharacterPrompt(taxonomy, { tier, selection: validation.selection, brief })

    const refOp = resolveImageRefOperation(effectiveRole)

    const inputMeta = {
      kind: 'sheet',
      tier,
      selection: validation.selection,
      brief: String(brief || ''),
      image_url: referenceImage || null,
      image_mode: refPath ? 'edit' : 'sheet',
      model: effectiveRole.effectiveModel,
      ...(effectiveRole.effectiveGroup ? { group: effectiveRole.effectiveGroup } : {}),
    }

    const task = store.createTask({
      kind: 'sheet',
      status: 'RUNNING',
      progress: '10%',
      model: effectiveRole.effectiveModel,
      group: effectiveRole.effectiveGroup,
      prompt,
      inputMeta,
    })
    emitTaskEvent('influencer:task-updated', task)

    const dest = join(dirs.outputsDir, `${task.task_id}.png`)
    const ctrl = new AbortController()

    return launchTaskExecution(
      task,
      ctrl,
      async (signal) => {
        const execRes = await imageGenerate.execute({
          prompt,
          dest,
          model: effectiveRole.effectiveModel,
          group: effectiveRole.effectiveGroup || undefined,
          operation: refPath ? refOp : 'text_to_image',
          aspectRatio: '16:9',
          resolution: pickPreferredResolution(effectiveRole, '2K'),
          references: refPath ? [{ type: 'image', role: 'reference', pathOrUrl: refPath }] : undefined,
          requestKey: task.task_id,
          wait: true,
          signal,
        })

        if (!store.getTask(task.task_id)) return null
        const saved = persistLocalOutput({ dest, ...execRes }, task.task_id, '.png')
        if (!store.getTask(task.task_id)) return null
        const updated = store.updateTask(task.task_id, {
          status: 'SUCCESS',
          progress: '100%',
          hubTaskId: execRes?.taskId || '',
          hubTaskRef: execRes?.taskRef || '',
          outputPath: saved.outputPath,
          outputUrl: saved.outputUrl,
        })
        if (!updated) return null
        if (typeof onCharacterReady === 'function') {
          try {
            await onCharacterReady(updated)
          } catch (syncErr) {
            logger?.warn?.('omnimux-influencer: onCharacterReady callback failed', { taskId: task.task_id, error: syncErr?.message })
          }
        }
        const finalTask = store.getTask(task.task_id)
        if (!finalTask) return null
        emitTaskEvent('influencer:task-updated', finalTask)
        return finalTask
      },
      { wait: wait !== false, fallbackError: 'Image generation failed' },
    )
  }

  async function runMultiView({ parentTaskId, effectiveRole, wait = true }) {
    if (parentTaskId && activeMultiViewParents.has(parentTaskId)) {
      throw new InfluencerError('invalid-input', 'A multi-view generation is already queued for this character', 409)
    }
    if (parentTaskId) activeMultiViewParents.add(parentTaskId)
    let child
    let imageGenerate
    let parentRef = ''
    let prompt = ''
    try {
      await requireAuth()
      const parent = store.getTask(parentTaskId)
      if (!parent) {
        throw new InfluencerError('not-found', `Parent character task "${parentTaskId}" not found`, 404)
      }
      const parentStatus = String(parent.status || '').toUpperCase()
      if (parentStatus !== 'SUCCESS' && parentStatus !== 'SUCCEEDED') {
        throw new InfluencerError('invalid-input', 'Multi-view requires a completed character sheet task', 400)
      }
      let meta = {}
      try {
        meta = JSON.parse(parent.properties?.input || '{}')
      } catch (err) {
        logger?.warn?.('omnimux-influencer: failed parsing parent input meta', { error: err?.message })
      }
      if (meta.image_mode === 'edit' || meta.image_mode === 'masked_edit') {
        throw new InfluencerError('invalid-input', 'Multi-view cannot derive from reference edit jobs', 400)
      }
      const existingChildren = store.listTasks({ parentTaskId })
      if (existingChildren.some((c) => !['SUCCESS', 'SUCCEEDED', 'FAILURE', 'FAILED', 'CANCELLED', 'CANCELED'].includes(String(c.status || '').toUpperCase()))) {
        throw new InfluencerError('invalid-input', 'A multi-view generation is already queued for this character', 409)
      }

      if (!effectiveRole?.effectiveModel) {
        throw new InfluencerError('hub-unavailable', 'Image generation model not found in Hub catalog (requires active Hub modelCatalog)', 503)
      }
      if (effectiveRole.status === 'delisted') {
        throw new InfluencerError(
          'model-delisted',
          `Selected sheet model "${effectiveRole.configuredModel}" is delisted or not found in Hub catalog; please select another model in Models tab.`,
          409,
          { role: 'sheetImage', configuredModel: effectiveRole.configuredModel },
        )
      }
      imageGenerate = getService?.('imageGenerate')
      if (!imageGenerate || typeof imageGenerate.execute !== 'function') {
        throw new InfluencerError('hub-unavailable', 'Hub imageGenerate service is offline or unavailable (needs-hub)', 503)
      }

      const imgSlot = effectiveRole.constraints?.mediaSlots?.image || null
      if (imgSlot && !imgSlot.supported) {
        throw new InfluencerError('invalid-input', 'Selected character model does not support reference images for multi-view generation', 400)
      }

      if (parent.outputPath && existsSync(parent.outputPath)) {
        await uploads.validateResolvedLocalFile(parent.outputPath, 'image', imgSlot)
        parentRef = parent.outputPath
      } else {
        parentRef = await resolveInputRef(parent.outputUrl, 'image', imgSlot)
      }
      if (!parentRef) {
        throw new InfluencerError('not-found', 'The character image is no longer available.', 404)
      }

      prompt = buildMultiViewPrompt(taxonomy, meta)
      child = store.createTask({
        parent_task_id: parentTaskId,
        kind: 'multiview',
        status: 'RUNNING',
        progress: '15%',
        model: effectiveRole.effectiveModel,
        group: effectiveRole.effectiveGroup,
        prompt,
        inputMeta: {
          kind: 'multiview',
          parent_task_id: parentTaskId,
          tier: meta.tier || 'normal',
          image_url: parent.outputUrl || null,
          aspect_ratio: '16:9',
        },
      })
      emitTaskEvent('influencer:task-updated', child)
    } finally {
      if (parentTaskId) activeMultiViewParents.delete(parentTaskId)
    }

    const dest = join(dirs.outputsDir, `${child.task_id}.png`)
    const ctrl = new AbortController()

    return launchTaskExecution(
      child,
      ctrl,
      async (signal) => {
        const execRes = await imageGenerate.execute({
          prompt,
          dest,
          model: effectiveRole.effectiveModel,
          group: effectiveRole.effectiveGroup || undefined,
          operation: resolveImageRefOperation(effectiveRole),
          aspectRatio: '16:9',
          resolution: pickPreferredResolution(effectiveRole, '2K'),
          references: [{ type: 'image', role: 'reference', pathOrUrl: parentRef }],
          requestKey: child.task_id,
          wait: true,
          signal,
        })

        if (!store.getTask(child.task_id)) return null
        const saved = persistLocalOutput({ dest, ...execRes }, child.task_id, '.png')
        if (!store.getTask(child.task_id)) return null
        const updated = store.updateTask(child.task_id, {
          status: 'SUCCESS',
          progress: '100%',
          hubTaskId: execRes?.taskId || '',
          hubTaskRef: execRes?.taskRef || '',
          outputPath: saved.outputPath,
          outputUrl: saved.outputUrl,
        })
        if (!updated) return null
        if (typeof onCharacterReady === 'function') {
          try {
            await onCharacterReady(updated)
          } catch (syncErr) {
            logger?.warn?.('omnimux-influencer: onCharacterReady callback failed', { taskId: child.task_id, error: syncErr?.message })
          }
        }
        const finalChild = store.getTask(child.task_id)
        if (!finalChild) return null
        emitTaskEvent('influencer:task-updated', finalChild)
        return finalChild
      },
      { wait: wait !== false, fallbackError: 'Multi-view generation failed' },
    )
  }

  async function runMotionVideo({
    mode = 'motion',
    onlyText = false,
    characterUrls = [],
    videoUrl = '',
    prompt = '',
    stylePrompt = '',
    aspectRatio = '9:16',
    durationSec = 5,
    resolution = '720p',
    sound = false,
    surfaceContract = null,
    effectiveRole,
    wait = true,
  }) {
    await requireAuth()
    if (!effectiveRole?.effectiveModel) {
      throw new InfluencerError('hub-unavailable', 'Video generation model not found in Hub catalog (requires active Hub modelCatalog)', 503)
    }
    if (effectiveRole.status === 'delisted') {
      throw new InfluencerError(
        'model-delisted',
        `Selected video model "${effectiveRole.configuredModel}" is delisted or not found in Hub catalog; please update it in Models tab.`,
        409,
        { role: 'motionVideo', configuredModel: effectiveRole.configuredModel },
      )
    }
    const videoGenerate = getService?.('videoGenerate')
    if (!videoGenerate || typeof videoGenerate.execute !== 'function') {
      throw new InfluencerError('hub-unavailable', 'Hub videoGenerate service is offline or unavailable (needs-hub)', 503)
    }

    const safeMode = ['motion', 'replace', 'recreate'].includes(mode) ? mode : 'motion'
    const rawChars = (Array.isArray(characterUrls) ? characterUrls : []).filter(Boolean)
    const roleSlots = effectiveRole.constraints?.mediaSlots || {}
    const imgSlot = surfaceContract?.image || roleSlots.image || null
    const vidSlot = safeMode === 'recreate' ? null : (surfaceContract?.video || roleSlots.video || null)

    if (rawChars.length > 0 && imgSlot && !imgSlot.supported) {
      throw new InfluencerError('invalid-input', 'Selected model contract does not support reference images', 400)
    }
    if (imgSlot?.max != null && rawChars.length > imgSlot.max) {
      throw new InfluencerError(
        'invalid-input',
        `Selected model accepts at most ${imgSlot.max} reference images (got ${rawChars.length})`,
        400,
        { count: rawChars.length, max: imgSlot.max },
      )
    }
    if (safeMode !== 'recreate' && videoUrl && vidSlot && !vidSlot.supported) {
      throw new InfluencerError('invalid-input', 'Selected video model does not support reference videos', 400)
    }

    const mentionCheck = normalizeMentions(prompt, Math.max(1, rawChars.length))
    if (!mentionCheck.valid) {
      throw new InfluencerError('invalid-input', `Invalid image reference index: ${mentionCheck.invalid.join(', ')}`, 400)
    }

    const resolvedChars = []
    for (const c of rawChars) {
      const p = await resolveInputRef(c, 'image', imgSlot)
      if (p) resolvedChars.push(p)
    }

    // Recreate mode NEVER sends source reference video to videoGenerate; motion/replace attach video if supported
    const resolvedVideo = safeMode === 'recreate' || !videoUrl
      ? ''
      : await resolveInputRef(videoUrl, 'video', vidSlot)

    const { params, adjustments } = clampMotionParams(
      { aspectRatio, durationSec, resolution, sound },
      effectiveRole.constraints || {},
    )

    const combinedPrompt = combineStylePrompt(stylePrompt, prompt, safeMode === 'motion' ? 'motion' : 'replace')
    if (!combinedPrompt && resolvedChars.length === 0 && !resolvedVideo) {
      throw new InfluencerError('invalid-input', 'Provide a prompt or reference media before generating video', 400)
    }

    const references = []
    resolvedChars.forEach((p, idx) => {
      references.push({
        type: 'image',
        role: idx === 0 && safeMode === 'motion' && resolvedChars.length === 1 && !resolvedVideo ? 'first_frame' : 'reference',
        pathOrUrl: p,
      })
    })
    if (resolvedVideo && effectiveRole.constraints?.supportsReferenceVideo !== false) {
      references.push({
        type: 'video',
        role: 'reference',
        targetSlot: 'reference_videos',
        pathOrUrl: resolvedVideo,
      })
    }

    const operation = resolvedVideo
      ? 'video_reference'
      : references.some((r) => r.type === 'image')
        ? (resolvedChars.length > 1 ? 'multi_image_to_video' : 'image_to_video')
        : 'text_to_video'

    const inputMeta = {
      kind: safeMode,
      mode: safeMode,
      ...(safeMode === 'recreate' && onlyText ? { only_text: true } : {}),
      prompt: combinedPrompt,
      subject_image_urls: rawChars,
      ...(safeMode !== 'recreate' && videoUrl ? { video_url: videoUrl } : {}),
      aspect_ratio: params.aspectRatio,
      size: params.aspectRatio,
      resolution: params.resolution,
      duration_sec: params.durationSec,
      sound: params.sound,
      adjustments,
      model: effectiveRole.effectiveModel,
      ...(effectiveRole.effectiveGroup ? { group: effectiveRole.effectiveGroup } : {}),
    }

    const task = store.createTask({
      kind: safeMode,
      status: 'RUNNING',
      progress: '10%',
      model: effectiveRole.effectiveModel,
      group: effectiveRole.effectiveGroup,
      prompt: combinedPrompt,
      inputMeta,
    })
    emitTaskEvent('influencer:task-updated', task)

    const dest = join(dirs.outputsDir, `${task.task_id}.mp4`)
    const ctrl = new AbortController()

    return launchTaskExecution(
      task,
      ctrl,
      async (signal) => {
        const execRes = await videoGenerate.execute({
          prompt: combinedPrompt,
          dest,
          model: effectiveRole.effectiveModel,
          group: effectiveRole.effectiveGroup || undefined,
          operation,
          duration: params.durationSec,
          aspectRatio: params.aspectRatio,
          resolution: params.resolution,
          sound: params.sound,
          references,
          requestKey: task.task_id,
          wait: true,
          signal,
        })

        if (!store.getTask(task.task_id)) return null
        const saved = persistLocalOutput({ dest, ...execRes }, task.task_id, '.mp4')
        if (!store.getTask(task.task_id)) return null
        const finalStatus = execRes?.mode === 'submitted' && !saved.outputUrl && !saved.outputPath ? 'QUEUED' : 'SUCCESS'
        const updated = store.updateTask(task.task_id, {
          status: finalStatus,
          progress: finalStatus === 'SUCCESS' ? '100%' : '20%',
          hubTaskId: execRes?.taskId || '',
          hubTaskRef: execRes?.taskRef || '',
          outputPath: saved.outputPath,
          outputUrl: saved.outputUrl,
        })
        if (!updated) return null
        emitTaskEvent('influencer:task-updated', updated)
        return updated
      },
      { wait: wait !== false, fallbackError: 'Video generation failed' },
    )
  }

  function cancelTask(taskId) {
    const ctrl = controllers.get(taskId)
    if (ctrl) ctrl.abort()
    return Boolean(ctrl)
  }

  function cancelAll() {
    for (const ctrl of controllers.values()) {
      ctrl.abort()
    }
  }

  async function waitForPendingTasks() {
    while (pendingRuns.size > 0) {
      await Promise.allSettled([...pendingRuns.values()])
    }
  }

  function startRecoverySubscription() {
    // Hub media/execute does not broadcast media:task-* lifecycle events on hubEvents;
    // generation recovery happens through explicit task state persistence and UI event refreshes.
    return () => {}
  }

  return {
    requireAuth,
    resolveInputRef,
    runCharacterSheet,
    runMultiView,
    runMotionVideo,
    cancelTask,
    cancelAll,
    waitForPendingTasks,
    startRecoverySubscription,
  }
}
