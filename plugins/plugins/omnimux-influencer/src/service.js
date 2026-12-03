import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { InfluencerError } from './errors.js'
import { createConfigStore } from './config-store.js'
import { createTaskStore } from './store.js'
import { createUploadManager } from './uploads.js'
import { createInfluencerRunner, normalizeAuthStatus } from './runner.js'
import { buildRoleCatalogView, resolveEffectiveRoleConfig } from './domain/model-eligibility.js'
import {
  intersectSlotContracts,
  mimeFromExtension,
  resolvePlannerMediaContract,
  resolveTargetSlotContract,
  validateMediaAsset,
  validateMediaSelection,
} from './domain/media-contract.js'
import { randomizeSelection } from './domain/randomize.js'
import { planMotionPrompt, planRecreatePipeline } from './planners.js'

const here = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(here, '..')

function loadJsonData(filename) {
  return JSON.parse(readFileSync(join(packageRoot, 'data', filename), 'utf8'))
}

function resolveCatalogEntryUrl(rawUrl, siteOrigin) {
  const s = String(rawUrl || '').trim()
  if (!s) return ''
  if (s.startsWith('/omnimux/influencer/')) return s
  if (s.startsWith('/')) return `${siteOrigin.replace(/\/$/, '')}${s}`
  return s
}

export function createInfluencerService(options = {}) {
  const getService = options.getService || (() => undefined)
  const logger = options.logger
  const configStore = createConfigStore(options)
  const taskStore = createTaskStore(options)
  const taxonomy = loadJsonData('taxonomy.json')
  const rawPresets = loadJsonData('presets.json')
  const rawMotionExplore = loadJsonData('motion-explore.json')
  const rawVisualStyles = loadJsonData('motion-visual-styles.json')

  const uploads = createUploadManager({
    dirs: configStore.dirs,
    getService,
    logger,
    resolver: options.resolver,
  })

  const runner = createInfluencerRunner({
    store: taskStore,
    dirs: configStore.dirs,
    uploads,
    getService,
    taxonomy,
    configStore,
    logger,
  })

  const activeRecreates = new Map()

  function readModelCatalog() {
    const svc = getService('modelCatalog')
    if (!svc || typeof svc.list !== 'function') {
      return { text: [], image: [], video: [], defaults: {}, defaultsByOperation: {} }
    }
    return svc.list() || { text: [], image: [], video: [], defaults: {}, defaultsByOperation: {} }
  }

  async function readAuthStatus() {
    const identity = getService('identity')
    if (!identity) return { ...normalizeAuthStatus(null, false), source: 'unavailable' }
    try {
      const st = typeof identity.status === 'function' ? await identity.status() : identity.getSnapshot?.()
      return normalizeAuthStatus(st, false)
    } catch (err) {
      logger?.warn?.('omnimux-influencer: identity.status failed', { error: err?.message })
      return { ...normalizeAuthStatus(null, false), error: err?.message }
    }
  }

  function hydrateCatalogData(siteOrigin) {
    const hydrateUrl = (u) => {
      const val = resolveCatalogEntryUrl(u, siteOrigin)
      return typeof val === 'string' ? val : ''
    }
    const presetItems = [
      ...(Array.isArray(rawPresets.additions)
        ? rawPresets.additions.flatMap((a) => (
          Array.isArray(a?.assets) ? a.assets : (Array.isArray(a?.items) ? a.items : [])
        ))
        : []),
      ...(Array.isArray(rawPresets.items) ? rawPresets.items : []),
    ]
      .filter((item) => item && typeof item === 'object' && item.id)
      .map((item) => ({
      ...item,
      ...(item.preview ? { preview: { ...item.preview, path: hydrateUrl(item.preview.path) } } : {}),
      ...(item.sheet ? { sheet: { ...item.sheet, path: hydrateUrl(item.sheet.path) } } : {}),
    }))

    const motionPresets = (rawMotionExplore.presets || []).map((item) => ({
      ...item,
      ...(item.thumbPath ? { thumbPath: hydrateUrl(item.thumbPath) } : {}),
      ...(item.videoUrl ? { videoUrl: hydrateUrl(item.videoUrl) } : {}),
    }))
    const motionCommunity = (rawMotionExplore.community || []).map((item) => ({
      ...item,
      ...(item.thumbPath ? { thumbPath: hydrateUrl(item.thumbPath) } : {}),
      ...(item.videoUrl ? { videoUrl: hydrateUrl(item.videoUrl) } : {}),
    }))
    const visualStyles = (Array.isArray(rawVisualStyles) ? rawVisualStyles : []).map((st) => ({
      ...st,
      ...(st.previewImageUrl ? { previewImageUrl: hydrateUrl(st.previewImageUrl) } : {}),
      ...(st.previewVideoUrl ? { previewVideoUrl: hydrateUrl(st.previewVideoUrl) } : {}),
    }))

    return {
      taxonomy,
      presets: { hero: rawPresets.hero || [], items: presetItems },
      motionExplore: {
        hero: rawMotionExplore.hero || [],
        presets: motionPresets,
        community: motionCommunity,
      },
      visualStyles,
    }
  }

  function getModelConfig() {
    const stored = configStore.readConfig()
    const catalog = readModelCatalog()
    const { roles, eligible, mediaContracts } = resolveEffectiveRoleConfig(stored.roles, catalog)
    return {
      siteOrigin: stored.siteOrigin,
      roles,
      eligible,
      mediaContracts,
      defaults: catalog.defaults || {},
      defaultsByOperation: catalog.defaultsByOperation || {},
      updatedAt: stored.updatedAt,
    }
  }

  function updateModelConfig(input = {}) {
    const current = configStore.readConfig()
    const catalog = readModelCatalog()
    const candidateEligible = buildRoleCatalogView(catalog)

    if (input.roles && typeof input.roles === 'object') {
      for (const [role, entry] of Object.entries(input.roles)) {
        if (!entry || typeof entry !== 'object') continue
        const modelId = typeof entry.model === 'string' ? entry.model.trim() : ''
        if (modelId && candidateEligible[role] && !candidateEligible[role].some((m) => m.id === modelId)) {
          throw new InfluencerError(
            'invalid-input',
            `Model "${modelId}" is not selectable for role "${role}" in Hub catalog`,
            400,
          )
        }
      }
    }
    configStore.updateConfig({
      ...(input.siteOrigin !== undefined ? { siteOrigin: input.siteOrigin } : {}),
      ...(input.roles !== undefined ? { roles: input.roles } : {}),
      ...(Object.keys(current).length === 0 ? {} : {}),
    })
    return getModelConfig()
  }

  function resetModelConfig(roles) {
    configStore.resetRoles(Array.isArray(roles) && roles.length ? roles : undefined)
    return getModelConfig()
  }

  async function getOverview() {
    const stored = configStore.readConfig()
    const auth = await readAuthStatus()
    const catalogData = hydrateCatalogData(stored.siteOrigin)
    const modelConfig = getModelConfig()
    const tasks = taskStore.listTasks({ limit: 100 })
    const localPresets = configStore.listLocalPresets()
    const references = await listReferences()
    return {
      auth,
      modelConfig,
      mediaContracts: modelConfig.mediaContracts,
      ...catalogData,
      localPresets,
      tasks,
      references,
    }
  }

  async function listReferences() {
    const uploadsList = []
    if (existsSync(configStore.dirs.uploadsDir)) {
      for (const file of readdirSync(configStore.dirs.uploadsDir)) {
        if (file.startsWith('.')) continue
        const ext = extname(file).toLowerCase()
        const isVideo = ['.mp4', '.mov', '.webm'].includes(ext)
        const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tif', '.tiff', '.heic', '.heif'].includes(ext)
        if (!isVideo && !isImage) continue
        let sizeBytes = null
        try {
          sizeBytes = statSync(join(configStore.dirs.uploadsDir, file)).size
        } catch (err) {
          logger?.warn?.('omnimux-influencer: stat upload reference failed', { file, error: err?.message })
          sizeBytes = null
        }
        uploadsList.push({
          id: file,
          source: 'uploaded',
          kind: isVideo ? 'video' : 'image',
          mime: mimeFromExtension(ext),
          ...(sizeBytes != null ? { sizeBytes } : {}),
          title: file,
          url: `/omnimux/influencer/media/uploads/${encodeURIComponent(file)}`,
        })
      }
    }

    const generated = taskStore
      .listTasks({ limit: 100 })
      .filter((t) => ['SUCCESS', 'SUCCEEDED'].includes(String(t.status || '').toUpperCase()) && (t.outputUrl || t.outputPath))
      .map((t) => ({
        id: t.task_id,
        source: 'generated',
        kind: ['motion', 'replace', 'recreate'].includes(t.kind) ? 'video' : 'image',
        title: t.prompt?.slice(0, 48) || t.task_id,
        url: t.outputUrl || uploads.toMediaUrl(t.outputPath),
        tier: (() => {
          try {
            return JSON.parse(t.properties?.input || '{}').tier || 'normal'
          } catch (err) {
            logger?.warn?.('omnimux-influencer: parse ref task meta failed', { error: err?.message })
            return 'normal'
          }
        })(),
      }))

    const libraryCharacters = []
    const assetLib = getService('assetLibrary')
    if (assetLib && typeof assetLib.listAssets === 'function') {
      try {
        const res = await assetLib.listAssets({ type: 'character' })
        const rows = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : [])
        for (const item of rows) {
          const fileUrl = item.previewUrl || item.files?.[0]?.url || item.files?.[0]?.path || ''
          if (!fileUrl) continue
          libraryCharacters.push({
            id: item.id || item.assetId,
            source: 'library',
            kind: 'image',
            title: item.name || 'Character Asset',
            url: fileUrl,
          })
        }
      } catch (err) {
        logger?.warn?.('omnimux-influencer: assetLibrary.listAssets failed', { error: err?.message })
      }
    }

    return {
      uploaded: uploadsList,
      generated,
      library: libraryCharacters,
    }
  }

  function randomize(input = {}) {
    const selection = randomizeSelection(taxonomy, input.tier || 'normal', input.lockedCategories || [], input.selection || {})
    return { tier: input.tier || 'normal', selection }
  }

  function assertSelectionWithinContract(images, video, surfaceContract) {
    const check = validateMediaSelection({ images, video }, surfaceContract)
    if (check.valid) return
    const first = check.errors[0]
    if (first?.code === 'video-ref-unsupported') {
      throw new InfluencerError('invalid-input', 'Selected model contract does not support reference videos', 400, first.params)
    }
    if (first?.code === 'image-ref-unsupported') {
      throw new InfluencerError('invalid-input', 'Selected model contract does not support reference images', 400, first.params)
    }
    if (first?.code === 'image-count-exceeded') {
      throw new InfluencerError(
        'invalid-input',
        `Selected model contract accepts at most ${first.params.max} reference images (got ${first.params.count})`,
        400,
        first.params,
      )
    }
    if (first?.code === 'image-count-too-few') {
      throw new InfluencerError(
        'invalid-input',
        `Selected model contract requires at least ${first.params.min} reference images (got ${first.params.count})`,
        400,
        first.params,
      )
    }
    if (first?.code === 'video-required') {
      throw new InfluencerError('invalid-input', 'Reference video is required', 400, first.params)
    }
    if (first?.code === 'mime-unsupported') {
      throw new InfluencerError(
        'unsupported-media-type',
        `Reference media format ${first.params?.mime || 'unknown'} is not supported (supported: ${first.params?.formats || 'none'})`,
        415,
        first.params,
      )
    }
    if (first?.code === 'file-too-large') {
      throw new InfluencerError(
        'payload-too-large',
        `Reference media (${first.params?.sizeMb ?? '?'} MB) exceeds model limit (${first.params?.maxSizeMb ?? '?'} MB)`,
        413,
        first.params,
      )
    }
    if (first?.code === 'browser-upload-too-large') {
      throw new InfluencerError(
        'payload-too-large',
        'Reference media exceeds 100 MB browser upload cap; choose local file picker',
        413,
        first.params,
      )
    }
    if (first?.code === 'video-too-short') {
      throw new InfluencerError(
        'invalid-input',
        `Video duration ${first.params?.durationSec}s is shorter than model minimum ${first.params?.minSec}s`,
        400,
        first.params,
      )
    }
    if (first?.code === 'video-too-long') {
      throw new InfluencerError(
        'invalid-input',
        `Video duration ${first.params?.durationSec}s exceeds model maximum ${first.params?.maxSec}s`,
        400,
        first.params,
      )
    }
    throw new InfluencerError('invalid-input', 'Reference media exceeds selected model contract', 400, first?.params)
  }

  async function generateCharacterSheet(input = {}) {
    const cfg = getModelConfig()
    return runner.runCharacterSheet({
      ...input,
      surfaceContract: cfg.mediaContracts?.design || null,
      effectiveRole: cfg.roles.sheetImage,
    })
  }

  async function generateMultiView(input = {}) {
    const cfg = getModelConfig()
    return runner.runMultiView({
      parentTaskId: input.parentTaskId || input.taskId,
      effectiveRole: cfg.roles.sheetImage,
    })
  }

  async function passesPlannerSlot(ref, kindHint, plannerSlot) {
    if (!ref || !plannerSlot?.supported) return false
    if (existsSync(ref)) {
      try {
        await uploads.validateResolvedLocalFile(ref, kindHint, plannerSlot)
        return true
      } catch {
        return false
      }
    }
    return validateMediaAsset({ path: ref }, plannerSlot, { kind: kindHint }).valid
  }

  async function planMotion(input = {}) {
    const cfg = getModelConfig()
    const role = cfg.roles.motionPlanner
    if (role?.status === 'delisted') {
      throw new InfluencerError('model-delisted', `Selected planner model "${role.configuredModel}" is delisted or not found in Hub catalog`, 409)
    }
    const surfaceContract = resolvePlannerMediaContract(
      { target: input.target, mode: input.mode || 'motion', onlyText: Boolean(input.onlyText) },
      cfg.mediaContracts,
    )
    const plannerContract = resolvePlannerMediaContract({ role: 'motionPlanner' }, cfg.mediaContracts)
    const rawChars = (Array.isArray(input.characterUrls) ? input.characterUrls : []).filter(Boolean)
    assertSelectionWithinContract(rawChars, input.videoUrl || '', surfaceContract)

    const action = input.action || 'rewrite'
    const isReverse = action === 'reverse'
    if (isReverse && input.videoUrl && !plannerContract.video?.supported) {
      throw new InfluencerError('invalid-input', 'Selected planner model does not support reference videos', 400)
    }
    const videoValidationContract = isReverse && input.videoUrl
      ? intersectSlotContracts(surfaceContract.video, plannerContract.video, 'video', { capMax: 1 })
      : surfaceContract.video

    const videoRef = input.videoUrl ? await runner.resolveInputRef(input.videoUrl, 'video', videoValidationContract) : ''
    const characterRefs = []
    for (const c of rawChars) {
      const r = await runner.resolveInputRef(c, 'image', surfaceContract.image)
      if (r) characterRefs.push(r)
    }

    let plannerVideoRef = ''
    if (videoRef) {
      plannerVideoRef = (await passesPlannerSlot(videoRef, 'video', plannerContract.video)) ? videoRef : ''
    }
    const plannerCharRefs = []
    if (plannerContract.image?.supported) {
      const plannerImgMax = plannerContract.image.max
      for (const ref of characterRefs) {
        if (plannerImgMax != null && plannerCharRefs.length >= plannerImgMax) break
        if (await passesPlannerSlot(ref, 'image', plannerContract.image)) {
          plannerCharRefs.push(ref)
        }
      }
    }

    return planMotionPrompt({
      getService,
      model: role?.effectiveModel,
      mode: input.mode || 'motion',
      action,
      userPrompt: input.userPrompt || '',
      stylePrompt: input.stylePrompt || '',
      characterRefs: plannerCharRefs,
      videoRef: plannerVideoRef,
      animalTier: input.animalTier || '',
      mediaContract: plannerContract,
    })
  }

  async function planRecreate(input = {}) {
    const cfg = getModelConfig()
    const plannerRole = cfg.roles.recreatePlanner
    const redrawRole = cfg.roles.recreateImage
    if (plannerRole?.status === 'delisted') {
      throw new InfluencerError('model-delisted', `Selected recreate planner "${plannerRole.configuredModel}" is delisted or not found in Hub catalog`, 409)
    }
    if (!input.onlyText && redrawRole?.status === 'delisted') {
      throw new InfluencerError(
        'model-delisted',
        `Selected recreate image model "${redrawRole.configuredModel}" is delisted or not found in Hub catalog`,
        409,
        { role: 'recreateImage', configuredModel: redrawRole.configuredModel },
      )
    }
    const mediaContract = resolvePlannerMediaContract(
      { mode: 'recreate', onlyText: Boolean(input.onlyText) },
      cfg.mediaContracts,
    )
    const rawChars = (Array.isArray(input.characterUrls) ? input.characterUrls : []).filter(Boolean)
    assertSelectionWithinContract(rawChars, input.videoUrl || '', mediaContract)

    const runId = input.runId || randomUUID()
    const ctrl = new AbortController()
    activeRecreates.set(runId, ctrl)
    try {
      const videoRef = input.videoUrl ? await runner.resolveInputRef(input.videoUrl, 'video', mediaContract.video) : ''
      const resolvedChars = []
      for (const c of rawChars) {
        const r = await runner.resolveInputRef(c, 'image', mediaContract.image)
        if (r) resolvedChars.push(r)
      }
      const res = await planRecreatePipeline({
        getService,
        emitter: getService('hubEvents'),
        model: plannerRole?.effectiveModel,
        imageModel: redrawRole?.effectiveModel,
        imageGroup: redrawRole?.effectiveGroup,
        imageOperations: redrawRole?.constraints?.operations || [],
        videoRef,
        characterImages: resolvedChars,
        userPrompt: input.userPrompt || '',
        onlyText: Boolean(input.onlyText),
        aspectRatio: input.aspectRatio || '9:16',
        outputDir: configStore.dirs.outputsDir,
        mediaContract,
        runId,
        signal: ctrl.signal,
        logger,
      })
      return {
        ...res,
        redrawnImages: res.redrawnImages.map((p) => uploads.toMediaUrl(p) || p),
      }
    } finally {
      activeRecreates.delete(runId)
    }
  }

  function cancelRecreate(input = {}) {
    const runId = String(input.runId || '').trim()
    if (!runId) {
      let count = 0
      for (const ctrl of activeRecreates.values()) {
        ctrl.abort()
        count += 1
      }
      return { cancelled: count }
    }
    const ctrl = activeRecreates.get(runId)
    if (ctrl) {
      ctrl.abort()
      return { cancelled: 1, runId }
    }
    return { cancelled: 0, runId }
  }

  async function generateMotionVideo(input = {}) {
    const cfg = getModelConfig()
    const surfaceContract = resolvePlannerMediaContract(
      { mode: input.mode || 'motion', onlyText: Boolean(input.onlyText) },
      cfg.mediaContracts,
    )
    return runner.runMotionVideo({
      ...input,
      surfaceContract,
      effectiveRole: cfg.roles.motionVideo,
    })
  }

  function listTasks(query = {}) {
    return {
      tasks: taskStore.listTasks(query),
    }
  }

  function getTask(taskId) {
    const task = taskStore.getTask(taskId)
    if (!task) throw new InfluencerError('not-found', `Task "${taskId}" not found`, 404)
    return { task }
  }

  function deleteTask({ taskId, confirm } = {}) {
    if (confirm !== true) {
      throw new InfluencerError('confirm-required', 'Deleting a task requires confirm: true', 400)
    }
    const ok = taskStore.deleteTask(taskId)
    if (!ok) throw new InfluencerError('not-found', `Task "${taskId}" not found`, 404)
    return { deleted: true, taskId }
  }

  async function retryTask(taskId) {
    const existing = taskStore.getTask(taskId)
    if (!existing) throw new InfluencerError('not-found', `Task "${taskId}" not found`, 404)
    let meta = {}
    try {
      meta = JSON.parse(existing.properties?.input || '{}')
    } catch (err) {
      logger?.warn?.('omnimux-influencer: parse retry task meta failed', { error: err?.message })
    }
    if (existing.kind === 'multiview') {
      return generateMultiView({ parentTaskId: existing.parent_task_id || meta.parent_task_id })
    }
    if (existing.kind === 'sheet') {
      return generateCharacterSheet({
        tier: meta.tier || 'normal',
        selection: meta.selection || {},
        brief: meta.brief || '',
        referenceImage: meta.image_url || '',
      })
    }
    return generateMotionVideo({
      mode: existing.kind,
      onlyText: existing.kind === 'recreate' ? Boolean(meta.only_text) : false,
      characterUrls: meta.subject_image_urls || [],
      videoUrl: meta.video_url || '',
      prompt: existing.prompt || meta.prompt || '',
      aspectRatio: meta.aspect_ratio || '9:16',
      durationSec: meta.duration_sec || 5,
      resolution: meta.resolution || '720p',
      sound: Boolean(meta.sound),
    })
  }

  async function saveToAssetLibrary(input = {}, options = {}) {
    const allowLocalPath = options.allowLocalPath === true
    const taskId = String(input.taskId || '').trim()
    const task = taskId ? taskStore.getTask(taskId) : null
    if (taskId && !task) {
      throw new InfluencerError('not-found', `Task "${taskId}" not found`, 404)
    }
    if (input.filePath && !allowLocalPath) {
      throw new InfluencerError('not-local', 'Arbitrary local filePath is not allowed over HTTP', 403)
    }
    const assetLibrary = getService('assetLibrary')
    if (!assetLibrary || typeof assetLibrary.saveTypedAsset !== 'function') {
      throw new InfluencerError('hub-unavailable', 'Asset Library service is offline or unavailable (needs-hub)', 503)
    }

    const files = []
    if (task?.outputPath && existsSync(task.outputPath)) {
      files.push({ path: task.outputPath, role: 'primary' })
    }
    // Include ready multiview turnaround board if one exists for a root sheet task
    if (task) {
      const mv = taskStore.listTasks({ parentTaskId: task.task_id }).find(
        (c) => ['SUCCESS', 'SUCCEEDED'].includes(String(c.status || '').toUpperCase()) && c.outputPath && existsSync(c.outputPath),
      )
      if (mv) files.push({ path: mv.outputPath, role: 'multiview' })
    }
    if (allowLocalPath && input.filePath && existsSync(input.filePath)) {
      files.push({ path: input.filePath, role: 'primary' })
    } else if (typeof input.mediaUrl === 'string' && input.mediaUrl.startsWith('/omnimux/influencer/media/')) {
      const resolvedLocal = uploads.resolveRefToLocalOrUrl(input.mediaUrl, configStore.readConfig().siteOrigin)
      if (resolvedLocal && existsSync(resolvedLocal) && !files.some((f) => f.path === resolvedLocal)) {
        files.push({ path: resolvedLocal, role: 'primary' })
      }
    }
    if (files.length === 0) {
      throw new InfluencerError('invalid-input', 'Local generated file not found to save to Asset Library', 400)
    }

    let meta = {}
    try {
      meta = JSON.parse(task?.properties?.input || '{}')
    } catch (err) {
      logger?.warn?.('omnimux-influencer: parse save asset meta failed', { error: err?.message })
    }

    const rawName = String(input.name || meta.brief || task?.prompt || 'Character')
    const assetName = rawName
      .replace(/[/\u0000-\u001f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40)
      .trim() || 'Character'

    const saved = await assetLibrary.saveTypedAsset({
      name: assetName,
      type: 'character',
      description: String(input.description || meta.brief || task?.prompt || ''),
      tags: Array.isArray(input.tags) ? input.tags : [meta.tier || 'normal', 'influencer'].filter(Boolean),
      source: {
        plugin: 'omnimux-influencer',
        ...(task?.task_id ? { taskId: task.task_id } : {}),
      },
      files: files.map((f) => f.path),
    })

    const createdAsset = saved?.asset && typeof saved.asset === 'object' ? saved.asset : saved
    if (
      typeof assetLibrary.attachFiles === 'function'
      && createdAsset?.id
      && !saved?.filesAttached
      && !createdAsset?.filesAttached
      && !(Array.isArray(createdAsset?.files) && createdAsset.files.length > 0)
    ) {
      await assetLibrary.attachFiles({ assetId: createdAsset.id, files: files.map((f) => f.path) })
    }
    return { ok: true, asset: createdAsset }
  }

  function resolveOptionalSlotContract({ target, mode, onlyText, role, kind = 'image' } = {}) {
    if (!target && !mode && !role) return null
    return resolveTargetSlotContract(
      { target, mode, onlyText: Boolean(onlyText), role, kind },
      getModelConfig().mediaContracts,
    )
  }

  async function uploadFile(input = {}) {
    const slotContract = resolveOptionalSlotContract({
      target: input.target,
      mode: input.mode,
      onlyText: input.onlyText,
      role: input.role,
      kind: input.kind || 'image',
    })
    return uploads.saveBase64Upload({ ...input, slotContract })
  }

  async function pickNativeFile({ kind = 'image', extensions, target, mode, onlyText, role } = {}) {
    const picker = getService('nativeFilePicker')
    if (!picker || typeof picker.pick !== 'function') {
      throw new InfluencerError('hub-unavailable', 'Native file picker service is offline or unavailable (needs-hub)', 503)
    }
    const slotContract = resolveOptionalSlotContract({ target, mode, onlyText, role, kind })
    if (slotContract && !slotContract.supported) {
      throw new InfluencerError('invalid-input', 'Selected model contract does not accept this reference media slot', 400)
    }
    const defaultExts = slotContract?.extensions?.length
      ? slotContract.extensions
      : (kind === 'video' ? ['mp4', 'mov', 'webm'] : ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'heic', 'heif'])
    const exts = Array.isArray(extensions) && extensions.length
      ? (slotContract?.extensions?.length ? extensions.filter((e) => slotContract.extensions.includes(String(e).toLowerCase())) : extensions)
      : defaultExts
    if (!exts.length) {
      throw new InfluencerError('invalid-input', 'No compatible file extensions remain under selected model contract', 400)
    }
    const picked = await picker.pick('file', { extensions: exts, multiple: false })
    const selectedPath = typeof picked === 'string'
      ? picked
      : Array.isArray(picked)
        ? picked[0]
        : (picked?.path || (Array.isArray(picked?.paths) ? picked.paths[0] : ''))
    if (!selectedPath) return { cancelled: true, item: null }
    const item = await uploads.importLocalFile(selectedPath, kind, { slotContract })
    return { cancelled: false, item }
  }

  return {
    configStore,
    taskStore,
    uploads,
    runner,
    getOverview,
    getModelConfig,
    updateModelConfig,
    resetModelConfig,
    randomize,
    generateCharacterSheet,
    generateMultiView,
    planMotion,
    planRecreate,
    cancelRecreate,
    generateMotionVideo,
    listTasks,
    getTask,
    deleteTask,
    retryTask,
    saveToAssetLibrary,
    saveLocalPreset: (input) => configStore.saveLocalPreset(input),
    deleteLocalPreset: (id) => configStore.deleteLocalPreset(id),
    uploadFile,
    pickNativeFile,
    listReferences,
  }
}
