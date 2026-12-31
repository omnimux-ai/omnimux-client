import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ClipDomainError, clipErrorValue, safeClipLabel } from './errors.js'
import { resolveWorkflowBinding, sameBinding } from './live/command-broker.js'
import { createHeadlessEditRunner } from './live/headlessEdit.js'
import { createHeadlessSnapshotRunner } from './live/headlessSnapshot.js'
import { MAX_SNAPSHOT_FRAMES, persistSnapshot } from './live/snapshot.js'
import { authorizeClipEditOperations } from './media/authorizeToolMedia.js'
import { ASPECT_SHAPES, validateExportRangeRequest, validateExportReframeOptions } from './media/exportPostProcess.js'
import { validateLoudnessOptions } from './media/loudness.js'
import { createMediaIndexStore } from './media/mediaIndex.js'
import { createMediaNotesStore } from './media/mediaNotes.js'
import { reconcileProjectMedia } from './media/reconcile.js'
import { resolveFfmpegBinAsync } from './motion/ffmpegPipe.js'
import { assertProjectId } from './paths.js'
import { createNativeProject } from './store/nativeProject.js'
import { listClipTemplates } from './templates/catalog.js'
import { builtinTemplateIds, createDefaultRecipeStore, runRecipeRead, runRecipeSave } from './recipes/store.js'
import { runRecipeExportFromProject } from './recipes/extract.js'
import { BATCH_MAX_PRODUCTS, createRecipeBatchService, runRecipeBatch } from './recipes/batch.js'
import { createMotionClipService, runMotionClipAction } from './motion/service.js'
import { IMPROVE_FOCUS_AREAS, PLAN_STYLES } from './timeline/autoPlanner.js'
import { diagnoseNativeProject, enrichDiagnosticsWithReconcile, nativeProjectView } from './timeline/nativeProjectView.js'
import { isValidDraftId, validateDraftOption } from './timeline/shadowDraft.js'
import { JSON_TOOL_OUTPUT as jsonOut, objectParams } from '../lib/host-kit.js'
import {
  DIMENSIONS,
  arrayOf,
  bindingArgs,
  boolean,
  choices,
  clipEditModelOperations,
  clipMediaSelectorFields,
  draftArgs,
  editUnion,
  integer,
  mediaShotEntry,
  mediaSourceFields,
  positive,
  projectIdArg,
  required,
  revisionArgs,
  seconds,
  string,
  targetArgs,
  toHarnessParameters,
  validateValue,
  viewArgs,
} from './tools-schema.js'
import {
  exportResult,
  sessionOf,
  targetFor,
  validateEdit,
  validateRead,
  validateView,
} from './tools-receipts.js'
import {
  LOOK_MEDIA_OUTPUT,
  createMediaAnalyzeHandlers,
} from './tools-media-analyze.js'

export { objectParams }

function remediateClipSnapshotError(error, args) {
  if (!(error instanceof ClipDomainError)) return error
  if (error.code === 'EDITOR_OFFLINE') {
    if (/^The Clip Host\b/.test(error.message)) return error
    if (args.windowInstanceId && args.projectId) {
      return new ClipDomainError(
        'EDITOR_OFFLINE',
        'The specified Clip window is not connected. Omit windowInstanceId and autoOpen with projectId to capture headlessly, or re-read with clip_get.',
        error.details,
      )
    }
    if (args.autoOpen === true && args.projectId) {
      return new ClipDomainError(
        'EDITOR_OFFLINE',
        'No authenticated Clip window is connected for autoOpen. Omit autoOpen and windowInstanceId with projectId to capture headlessly.',
        error.details,
      )
    }
    if (!args.projectId) {
      const message = error.details?.reason === 'conversation-inactive'
        ? 'No Clip window here (another conversation is active). Switch, then retry. Or pass projectId without autoOpen to capture headlessly.'
        : 'No authenticated Clip window is connected to this conversation. Pass a saved projectId without windowInstanceId and autoOpen to capture headlessly.'
      return new ClipDomainError('EDITOR_OFFLINE', message, error.details)
    }
  }
  if (error.code === 'EDITOR_NOT_VISIBLE') {
    if (error.details?.reason === 'open-queued' && args.projectId) {
      return new ClipDomainError(
        'EDITOR_NOT_VISIBLE',
        'Clip open queued (conversation inactive). Switch here to open, then retry. Or omit autoOpen with projectId to capture headlessly.',
        error.details,
      )
    }
    if (args.projectId && (args.windowInstanceId || args.autoOpen === true)) {
      return new ClipDomainError(
        'EDITOR_NOT_VISIBLE',
        'Target Clip editor is not visible. Omit windowInstanceId and autoOpen with projectId to capture headlessly, or open Clip.',
        error.details,
      )
    }
    if (!args.projectId) {
      return new ClipDomainError(
        'EDITOR_NOT_VISIBLE',
        'Open the target Clip editor to run this command, or pass a saved projectId without windowInstanceId and autoOpen to capture headlessly.',
        error.details,
      )
    }
  }
  return error
}

export function createClipTools({
  store,
  broker,
  exportJobs,
  getWorkflowClip,
  getMediaResolver,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  recipeBatch,
  motionService,
  mediaTransfers,
  mediaNotes,
  mediaIndex,
  autoIndexer,
  mediaFfmpeg,
  getAttachments,
  getFfmpegResolver,
  headlessSnapshotRenderer,
}) {
  const recipeStore = createDefaultRecipeStore({ getAssetLibrary })
  const notesStore = mediaNotes ?? createMediaNotesStore({ paths: store.paths })
  const indexStore = mediaIndex ?? createMediaIndexStore({ paths: store.paths })
  let fallbackRecipeBatch
  const getRecipeBatch = () => recipeBatch ?? (fallbackRecipeBatch ??= createRecipeBatchService({
    paths: store.paths,
    store,
    recipeStore,
    getProductsLibrary,
  }))
  let fallbackMotionService
  const getMotionService = () => motionService ?? (fallbackMotionService ??= createMotionClipService({
    paths: store.paths,
    getMediaResolver,
    getAssetLibrary,
    getWorkflowClip,
    getFfmpegResolver,
  }))
  const snapshotsWithAttachments = new WeakMap()
  function withAttachments(value) {
    if (!snapshotsWithAttachments.has(value)) {
      const attachments = getAttachments?.()
      if (!attachments?.saveImage) return value
      const attached = (async () => {
        const frames = []
        for (const frame of value.frames) {
          try {
            const attachment = await attachments.saveImage({ data: await readFile(frame.path), mediaType: 'image/png', name: basename(frame.path) })
            frames.push(attachment ? { ...frame, attachment } : frame)
          } catch (error) {
            console.warn('[omnimux-clip] Snapshot attachment skipped:', error?.message ?? error)
            frames.push(frame)
          }
        }
        return { ...value, frames }
      })()
      snapshotsWithAttachments.set(value, attached)
    }
    return snapshotsWithAttachments.get(value)
  }

  function live(operation, timeoutMs, args, exec, options = {}) {
    const session = sessionOf(exec)
    if (!session?.id && options.savedFallback && args.projectId && !args.windowInstanceId) return null
    if (!broker) throw new ClipDomainError('EDITOR_OFFLINE', 'The Clip Host cannot reach the live editor.')
    const { requestId, baseRevision, baseRevisionEpoch, projectId, windowInstanceId, ...parameters } = args
    return broker.run({ operation, sessionId: session?.id, signal: exec?.signal, selector: targetFor(args), requestId, baseRevision, baseRevisionEpoch,
      args: parameters, timeoutMs, ...options })
  }

  const headlessEdit = createHeadlessEditRunner({
    store,
    hasLiveLease: (id, sid) => Boolean(broker?.hasLiveLease?.(id, { sessionId: sid })),
    getWorkflowClip,
    getMediaResolver,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    getFfmpegResolver,
    mediaTransfers,
    ...(autoIndexer ? { onMediaImported: (job) => autoIndexer.enqueue(job) } : {}),
  })

  const headlessSnapshot = createHeadlessSnapshotRunner({
    store,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    ...(headlessSnapshotRenderer ? { rendererOverride: headlessSnapshotRenderer } : {}),
  })

  function loadAuthorizedProject(projectId, exec) {
    const cleanId = assertProjectId(projectId)
    const loaded = store.load(cleanId)
    if (loaded.binding) {
      const sessionId = sessionOf(exec)?.id
      if (typeof sessionId !== 'string' || !sessionId || sessionId === 'default') {
        throw new ClipDomainError('SESSION_REQUIRED', 'This Clip operation requires a trusted tool conversation.')
      }
      resolveWorkflowBinding(getWorkflowClip?.(), loaded.binding, sessionId)
    }
    return loaded
  }

  function openProject(args, exec) {
    if (!broker) throw new ClipDomainError('EDITOR_OFFLINE', 'The Clip Host cannot open the live editor.')
    const selector = targetFor(args)
    const { projectId, binding } = selector
    const sessionId = sessionOf(exec)?.id
    return broker.open({ selector, requestId: args.requestId, signal: exec?.signal, sessionId, timeoutMs: 22_000,
      presentation: args.presentation,
      resolveTarget() {
        const saved = store.exists(projectId) ? store.load(projectId) : null
        if (saved?.binding && binding && !sameBinding(saved.binding, binding)) {
          throw new ClipDomainError('clip-binding-mismatch', 'The Clip project belongs to another composition node.')
        }
        const target = binding ?? saved?.binding
        if (target) {
          resolveWorkflowBinding(getWorkflowClip?.(), target, sessionId)
          return { projectId, mode: 'canvas', binding: target, ...(saved?.project?.name ? { title: saved.project.name } : {}), ...(saved ? { revision: saved.revision } : {}) }
        }
        if (projectId.startsWith('clip_node_')) throw ClipDomainError.projectNotMaterialized(projectId)
        if (!saved) store.load(projectId)
        return { projectId, mode: 'standalone', ...(saved?.project?.name ? { title: saved.project.name } : {}), ...(saved ? { revision: saved.revision } : {}) }
      },
    })
  }

  async function maybeAutoOpen(args, exec) {
    if (args.autoOpen !== true) {
      if (!Object.hasOwn(args, 'autoOpen')) return args
      const { autoOpen: _ignored, ...rest } = args
      return rest
    }
    if (!args.projectId) {
      throw ClipDomainError.invalidJson('autoOpen requires projectId.')
    }
    const { autoOpen: _ignored, ...rest } = args
    const openRequestId = typeof args.requestId === 'string' && args.requestId.length <= 123
      ? `${args.requestId}:open`
      : undefined
    const opened = await openProject({
      projectId: args.projectId,
      ...(args.windowInstanceId !== undefined ? { windowInstanceId: args.windowInstanceId } : {}),
      ...(openRequestId !== undefined ? { requestId: openRequestId } : {}),
    }, exec)
    if (opened?.status === 'queued' || opened?.visible === false) {
      throw new ClipDomainError(
        'EDITOR_NOT_VISIBLE',
        'Clip open was queued because this conversation is inactive. Switch to this conversation so the editor opens, then retry.',
        {
          reason: 'open-queued',
          ...(opened?.requestId ? { requestId: opened.requestId } : {}),
        },
      )
    }
    return {
      ...rest,
      projectId: opened.projectId,
      windowInstanceId: args.windowInstanceId ?? opened.windowInstanceId,
    }
  }

  const mediaAnalyze = createMediaAnalyzeHandlers({
    store,
    notesStore,
    indexStore,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    mediaFfmpeg,
    getAttachments,
    loadAuthorizedProject,
    live,
  })

  function tool(name, description, timeoutMs, fields, run, output = jsonOut, modelFields = undefined) {
    const validationSchema = objectParams(fields)
    return { name, description, timeoutMs, parameters: toHarnessParameters(objectParams(modelFields ?? fields)), output, async execute(args, exec) {
      validateValue(args, validationSchema, name)
      return run(args, exec)
    } }
  }

  return [
    tool('clip_list', 'List saved OpenReel projects (defaults to scope="session" in a conversation; scope="all" includes other/legacy).', 10_000,
      { limit: { type: 'integer', minimum: 1, maximum: 100, description: '1-100.' }, scope: choices('session', 'all') }, ({ limit, scope }, exec) => {
        const rawSessionId = sessionOf(exec)?.id
        const validSessionId = typeof rawSessionId === 'string' && rawSessionId.length > 0 && rawSessionId !== 'default'
          ? rawSessionId
          : undefined
        const effectiveScope = scope ?? (validSessionId ? 'session' : 'all')
        const { projects, otherProjectsCount, unavailableProjects, unavailableCount } = store.list({
          limit,
          sessionId: validSessionId,
          scope: effectiveScope,
        })
        const rows = projects.map(({ durationMs, ...item }) => ({ ...item, durationSec: durationMs / 1000 }))
        return { count: rows.length, scope: effectiveScope, otherProjectsCount, projects: rows, unavailableProjects, unavailableCount }
      }),
    tool('clip_templates', 'List built-in and asset-library templates (graphic, editing, text_animation, look).', 10_000,
      {
        kind: choices('all', 'graphic', 'editing', 'text_animation', 'look'),
        category: { ...string(64), description: '1-64.' },
        templateId: { ...string(128), description: '1-128.' },
        includeAssetLibrary: boolean,
      }, (args) => listClipTemplates(args, { getAssetLibrary })),
    tool('clip_recipes', 'List, read (get: assetId), or validate (validate: recipeJson) replication recipes.', 15_000,
      {
        action: choices('list', 'get', 'validate'),
        assetId: { ...string(256), description: '1-256.' },
        recipeJson: { ...string(262_144), description: '<=256KB.' },
        query: { ...string(80), description: '1-80.' },
        limit: { ...integer, minimum: 1, maximum: 100, description: '1-100.' },
      }, (args) => runRecipeRead(recipeStore, args)),
    tool('clip_recipe_save', 'Create or update a replication recipe (omnimux.replication-recipe/v0.1; update needs assetId+expectedEtag).', 30_000,
      {
        recipeJson: required({ ...string(262_144), description: '<=256KB.' }),
        assetId: { ...string(256), description: '1-256.' },
        expectedEtag: { ...string(128), description: '1-128.' },
        validateOnly: boolean,
      }, (args) => runRecipeSave(recipeStore, args)),
    tool('clip_recipe_export', 'Extract a replication recipe from a saved Clip project (update needs expectedEtag).', 30_000,
      {
        projectId: required(projectIdArg),
        name: { ...string(40), description: '1-40.' },
        summary: { ...string(2000), description: '1-2000.' },
        categories: { ...arrayOf(string(64), 16, 1), description: '1-16 items.' },
        platforms: { ...arrayOf(string(64), 16, 1), description: '1-16 items.' },
        assetId: { ...string(256), description: '1-256.' },
        expectedEtag: { ...string(128), description: '1-128.' },
        dryRun: boolean,
        validateOnly: boolean,
      }, (args) => runRecipeExportFromProject({ store, recipeStore, getKnownTemplateIds: builtinTemplateIds() }, args)),
    tool('clip_recipe_batch', 'Manage sequential batch replication queue (create needs recipeAssetId+productIds; get/cancel/retry need batchId).', 120_000,
      {
        action: choices('create', 'list', 'get', 'cancel', 'retry'),
        recipeAssetId: { ...string(256), description: '1-256.' },
        productIds: { ...arrayOf(string(128), BATCH_MAX_PRODUCTS, 1), description: '1-20.' },
        projectNamePrefix: { ...string(40), description: '1-40.' },
        batchId: { ...string(128), description: '1-128.' },
        limit: { ...integer, minimum: 1, maximum: 100, description: '1-100.' },
        wait: boolean,
      }, (args) => runRecipeBatch(getRecipeBatch(), args)),
    tool('clip_look_media', 'Timestamped JPEG contact sheet (times[] or fromSec/toSec) with cached visualNote.shots and mediaIndex summary. Select via projectId+mediaId, inspirationId/mediaKey, productId/productMediaId, libraryAssetId, projectAssetId, canvasNodeId, motionClipId, workspace path, or @inspiration/@asset/@product ref.', 120_000,
      {
        ...clipMediaSelectorFields,
        times: { ...arrayOf(seconds, 12, 1), description: '1-12 exact sec (excl. fromSec/toSec/count).' },
        fromSec: { ...seconds, description: 'Range start sec (>=0).' },
        toSec: { ...seconds, description: 'Range end sec (>fromSec).' },
        count: { type: 'integer', minimum: 1, maximum: 12, description: 'Frames (1-12; default 4 if <=3s else 9).' },
        columns: { type: 'integer', minimum: 1, maximum: 4, description: 'Grid columns (1-4).' },
        tileWidth: { type: 'integer', minimum: 160, maximum: 640, description: 'Tile width px (160-640).' },
        timestamps: { ...boolean, description: 'Draw timestamps (default true).' },
      }, mediaAnalyze.executeLookMedia, LOOK_MEDIA_OUTPUT),
    tool('clip_note_media', 'Save, get, list, or delete SHA-256 keyed visual notes (set needs summary/tags/shots).', 30_000,
      {
        action: choices('set', 'get', 'list', 'delete'),
        sha256: { ...string(64), description: '64 hex.' },
        ...clipMediaSelectorFields,
        summary: { ...string(2000), description: '1-2000.' },
        tags: { ...arrayOf(string(40), 20, 0), description: '<=20.' },
        shots: { ...arrayOf(mediaShotEntry, 50, 0), description: '<=50; toSec>=fromSec.' },
        displayName: string(160),
        query: string(160),
        tag: string(40),
        limit: { type: 'integer', minimum: 1, maximum: 200, description: '1-200.' },
      }, mediaAnalyze.executeNoteMedia),
    tool('clip_motion_clip', 'Render/list/get/delete sandboxed HTML/GSAP/Three.js motion clips (update needs expectedVersion).', 150_000,
      {
        action: choices('render', 'list', 'get', 'delete'),
        motionClipId: string(128),
        expectedVersion: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: '>=1.' },
        name: { ...string(120), description: '1-120.' },
        html: { type: 'string', minLength: 1, maxLength: 262_144, description: '<=256KB.' },
        params: { type: 'object', additionalProperties: true, description: '<=32KB JSON.' },
        width: { type: 'integer', minimum: 240, maximum: 1920, description: '240-1920 even.' },
        height: { type: 'integer', minimum: 240, maximum: 1920, description: '240-1920 even.' },
        fps: { type: 'integer', enum: [24, 25, 30, 60], description: '24|25|30|60; round(durationSec*fps)<=600.' },
        durationSec: { type: 'number', minimum: 0.5, maximum: 15, description: '0.5-15 (<=600 frames).' },
        webgl: boolean,
        assets: { ...arrayOf(objectParams({
          alias: required(string(48)),
          libraryAssetId: string(256),
          fileId: string(256),
          projectAssetId: string(256),
          workspaceId: string(131),
          productId: string(256),
          productMediaId: string(256),
          inspirationId: string(256),
          mediaKey: string(128),
          canvasNodeId: string(256),
          outputIndex: { type: 'integer', minimum: 0, maximum: 256 },
          ref: string(512),
        }), 8), description: '<=8.' },
        saveToAssets: boolean,
        validateOnly: boolean,
        limit: { ...integer, minimum: 1, maximum: 100, description: '1-100.' },
      }, (args, exec) => runMotionClipAction(getMotionService(), args, { sessionId: sessionOf(exec)?.id, signal: exec?.signal })),
    tool('clip_analyze', 'Analyze transcript/pauses/fillers, live beats/highlights, SHA-256 media_index, search, rough-cut plan, or improve.', 90_000,
      {
        ...mediaSourceFields,
        ...targetArgs,
        mode: required(choices('transcript', 'beats', 'highlights', 'media_index', 'search', 'plan', 'improve')),
        captionTrackId: string(256),
        minPauseSec: { type: 'number', minimum: 0.05, maximum: 60, description: '0.05-60.' },
        keepPauseSec: { type: 'number', minimum: 0, maximum: 60, description: '0-60.' },
        fillerPhrases: { ...arrayOf(string(64), 64, 1), description: '1-64.' },
        query: string(160),
        clipId: string(256),
        mediaId: string(256),
        minBpm: { type: 'number', minimum: 30, maximum: 240, description: '30-240.' },
        maxBpm: { type: 'number', minimum: 30, maximum: 300, description: '30-300 (>=minBpm).' },
        sensitivity: { type: 'number', minimum: 0.05, maximum: 1, description: '0.05-1.' },
        subdivision: { type: 'integer', enum: [1, 2, 4], description: '1|2|4.' },
        snapToDownbeats: boolean,
        limit: { type: 'integer', minimum: 1, maximum: 500, description: '1-500 (25 index/100 search).' },
        targetClipCount: { type: 'integer', minimum: 1, maximum: 20, description: '1-20.' },
        minClipDurationSec: { type: 'number', minimum: 1, maximum: 120, description: '1-120.' },
        maxClipDurationSec: { type: 'number', minimum: 1, maximum: 300, description: '1-300 (>=min).' },
        sceneThreshold: { type: 'number', minimum: 0.05, maximum: 0.95, description: '0.05-0.95.' },
        maxSceneCuts: { type: 'integer', minimum: 1, maximum: 500, description: '1-500.' },
        force: boolean,
        style: choices(...PLAN_STYLES),
        targetDurationSec: { type: 'number', minimum: 1, maximum: 3600, description: '1-3600.' },
        aspectRatio: choices('16:9', '9:16', '1:1', '4:5', '21:9'),
        beats: { ...arrayOf(seconds, 1000, 2), description: '2-1000.' },
        maxClips: { ...integer, minimum: 1, maximum: 60, description: '1-60.' },
        targetLufs: { type: 'number', minimum: -36, maximum: -5, description: '-36..-5.' },
        maxStaticShotSec: { type: 'number', minimum: 2, maximum: 60, description: '2-60.' },
        focus: { ...arrayOf(choices(...IMPROVE_FOCUS_AREAS), 6, 1), description: '1-6.' },
      }, mediaAnalyze.executeClipAnalyze),
    tool('clip_create', 'Create an empty standalone OpenReel project owned by this conversation.', 15_000,
      { name: required({ ...string(80), description: '1-80.' }), resolution: choices('landscape', 'portrait', 'square'), fps: { ...positive, description: '>0.' } }, ({ name, resolution = 'landscape', fps = 30 }, exec) => {
        name = name.trim()
        if (!name) throw ClipDomainError.invalidJson('name is required.')
        const rawSessionId = sessionOf(exec)?.id
        const ownerSessionId = typeof rawSessionId === 'string' && rawSessionId.length > 0 && rawSessionId !== 'default'
          ? rawSessionId
          : undefined
        const projectId = `clip_${randomUUID()}`
        const [width, height, aspectRatio] = DIMENSIONS[resolution]
        const project = createNativeProject(projectId, name)
        project.settings = { ...project.settings, width, height, frameRate: fps }
        project.timeline.tracks = ['video', 'audio', 'text'].map((type) => ({ id: randomUUID(), name: type, type, clips: [], transitions: [] }))
        const { revision } = store.create(projectId, project, { ownerSessionId })
        return { projectId, name, mode: 'standalone', aspectRatio, fps, revision, durationSec: 0, ...(ownerSessionId ? { ownerSessionId } : {}) }
      }),
    tool('clip_open', 'Open a specific Clip project in its native standalone tab or canvas node. When the conversation is not active or presentation="background", queues the open without switching foreground focus and returns status="queued".', 25_000,
      { ...targetArgs, ...bindingArgs, projectId: required(projectIdArg), presentation: choices('foreground', 'background') }, (args, exec) => openProject(args, exec)),
    tool('clip_get', 'Read native Clip snapshot (revision, revisionEpoch, trackOrder=index-0-top). Prefers live editor, else saved projectId (optional draftId). Views: summary, tracks, clips, layers (front-to-back at atSec), full. Times are seconds.', 15_000,
      { ...targetArgs, ...viewArgs }, async (args, exec) => {
        if (args.atSec !== undefined && (args.fromSec !== undefined || args.toSec !== undefined)) {
          throw ClipDomainError.invalidJson('Specify either atSec or a fromSec/toSec range, not both.')
        }
        if (args.fromSec !== undefined && args.toSec !== undefined && args.toSec < args.fromSec) {
          throw ClipDomainError.invalidJson('toSec must be at least fromSec.')
        }
        if (args.draftId !== undefined && !isValidDraftId(args.draftId)) {
          throw ClipDomainError.invalidJson('draftId must be a valid draft identifier.')
        }
        const effectiveView = args.view ?? (args.atSec !== undefined ? 'layers' : 'summary')
        const effectiveArgs = { ...args, view: effectiveView }
        targetFor(effectiveArgs)
        const liveResult = await live('clip_get', 10_000, effectiveArgs, exec, { savedFallback: true, validateResult: validateRead })
        const envelope = liveResult ? null : store.load(assertProjectId(effectiveArgs.projectId))
        let snapshot
        let mediaSourceItems = envelope?.project?.mediaLibrary?.items
        if (liveResult) {
          snapshot = liveResult
        } else if (effectiveArgs.draftId !== undefined) {
          const sessionId = sessionOf(exec)?.id
          const draftView = await headlessEdit.getShadowDraft(envelope.projectId, effectiveArgs.draftId, {
            sessionId,
            expectedRevision: envelope.revision,
            envelope,
          })
          mediaSourceItems = draftView.project?.mediaLibrary?.items
          snapshot = {
            ...JSON.parse(JSON.stringify(nativeProjectView({ ...envelope, project: draftView.project }, effectiveArgs))),
            draft: draftView.draft,
          }
        } else {
          snapshot = JSON.parse(JSON.stringify(nativeProjectView(envelope, effectiveArgs)))
        }
        if (snapshot?.view === 'full' && Array.isArray(snapshot.media) && snapshot.media.length > 0) {
          return {
            ...snapshot,
            media: await notesStore.enrichMediaList(snapshot.media, mediaSourceItems),
          }
        }
        return snapshot
      }, {
        ...jsonOut,
        schema: {
          ...jsonOut.schema,
          properties: {
            revision: { type: 'integer' },
            revisionEpoch: { type: 'integer' },
            windowInstanceId: { type: 'string' },
          },
          required: ['revision', 'revisionEpoch'],
        },
      }),
    tool('clip_edit', 'Apply an atomic OpenReel edit batch or manage a multi-turn shadow draft transaction (draft: { action: stage | inspect | commit | discard, draftId? }). Routes through the visible editor when it holds an active lease; executes headlessly on saved projectId when no live editor holds a lease or retained canvas. All times are seconds. validateOnly checks a batch without saving. Set confirmDestructive only with explicit user intent to delete a populated track or clear the timeline.', 180_000,
      { ...targetArgs, ...revisionArgs, description: required(string(300)), operations: arrayOf(editUnion, 100, 0),
        draft: draftArgs, validateOnly: boolean, confirmDestructive: boolean }, (args, exec) => {
        if (!args.description.trim()) throw ClipDomainError.invalidJson('description is required.')
        const draftOption = validateDraftOption(args.draft, {
          operations: args.operations,
          validateOnly: args.validateOnly === true,
        })
        const normalized = {
          ...args,
          description: args.description.trim(),
          validateOnly: args.validateOnly === true,
          confirmDestructive: args.confirmDestructive === true,
          ...(draftOption ? { draft: draftOption } : {}),
        }
        const session = sessionOf(exec)
        const cwd = session?.header?.cwd
        if (normalized.projectId && !normalized.windowInstanceId) {
          const leaseSession = broker?.getLiveLeaseSession?.(normalized.projectId)
          if (leaseSession && session?.id && leaseSession !== session.id) {
            throw new ClipDomainError('EDITOR_LEASE_ACTIVE', 'This Clip project is currently open in another conversation.', { heldByOtherSession: true })
          }
        }
        const canUseHeadless = Boolean(normalized.projectId && !normalized.windowInstanceId)
          && !(broker?.hasLiveLease?.(normalized.projectId, { sessionId: session?.id }))
          && store.exists(assertProjectId(normalized.projectId))
        if (canUseHeadless) {
          return headlessEdit.runHeadlessEdit(normalized, {
            sessionId: session?.id,
            session,
            cwd,
            signal: exec?.signal,
          })
        }
        return live('clip_edit', 175_000, normalized, exec, {
          checkRevision: true, validateResult: validateEdit,
          prepareArgs: (input, command, sessionId) => authorizeClipEditOperations(input, {
            command,
            sessionId,
            session,
            cwd,
            getMediaResolver,
            getWorkflowClip,
            getAssetLibrary,
            getInspirationLibrary,
            getProductsLibrary,
            getMotionService,
            mediaTransfers,
            signal: exec?.signal,
          }),
        })
      }, jsonOut, {
        ...targetArgs,
        ...revisionArgs,
        description: required(string(300)),
        operations: clipEditModelOperations,
        draft: draftArgs,
        validateOnly: boolean,
        confirmDestructive: boolean,
      }),
    tool('clip_view', 'Control playback and selection in the visible editor (seek needs toSec; select_clips needs clipIds).', 12_000,
      { ...targetArgs, action: required(choices('seek', 'play', 'pause', 'select_clips')), toSec: { ...seconds, description: '>=0.' }, fromSec: { ...seconds, description: '>=0.' },
        clipIds: { ...arrayOf(string(256), 100), description: '<=100.' } }, (args, exec) => {
        if (args.action === 'seek' && args.toSec === undefined) throw ClipDomainError.invalidJson('seek requires toSec.')
        if (args.action === 'select_clips' && !Array.isArray(args.clipIds)) throw ClipDomainError.invalidJson('select_clips requires clipIds.')
        return live('clip_view', 10_000, args, exec, { validateResult: validateView })
      }),
    tool('clip_snapshot', 'Capture 1-6 PNG frames (times XOR fromSec/toSec). Uses live editor when visible, or headless Chromium for saved projectId/draftId.', 60_000,
      { ...targetArgs, times: { ...arrayOf(seconds, MAX_SNAPSHOT_FRAMES, 1), description: '1-6; >=0.' }, fromSec: { ...seconds, description: '>=0.' }, toSec: { ...seconds, description: '>fromSec.' },
        count: { ...integer, minimum: 1, maximum: MAX_SNAPSHOT_FRAMES, description: '1-6.' },
        draftId: { ...string(128), description: 'Shadow draft ID.' },
        autoOpen: { ...boolean, description: 'Open projectId first (default false).' } }, async (args, exec) => {
        const wantsRange = args.fromSec !== undefined || args.toSec !== undefined || args.count !== undefined
        if (wantsRange && (args.times || args.fromSec === undefined || args.toSec === undefined || args.toSec <= args.fromSec)) {
          throw ClipDomainError.invalidJson('Specify times or a valid fromSec/toSec range.')
        }
        if (args.draftId !== undefined && !isValidDraftId(args.draftId)) {
          throw ClipDomainError.invalidJson('draftId must be a valid draft identifier.')
        }
        try {
          const { autoOpen, ...rest } = args
          if (autoOpen === true) {
            const resolvedArgs = await maybeAutoOpen(args, exec)
            return withAttachments(await live('clip_snapshot', 55_000, resolvedArgs, exec, {
              validateResult: (result, command) => persistSnapshot(store.paths, result, command),
            }))
          }
          const liveResult = await live('clip_snapshot', 55_000, rest, exec, {
            savedFallback: true,
            validateResult: (result, command) => persistSnapshot(store.paths, result, command),
          })
          if (liveResult !== null) return withAttachments(liveResult)
          const envelope = loadAuthorizedProject(rest.projectId, exec)
          const session = sessionOf(exec)
          const draftView = rest.draftId !== undefined
            ? await headlessEdit.getShadowDraft(envelope.projectId, rest.draftId, {
                sessionId: session?.id,
                expectedRevision: envelope.revision,
                envelope,
              })
            : null
          const raw = await headlessSnapshot.captureHeadlessSnapshot({
            project: draftView ? draftView.project : envelope.project,
            projectId: envelope.projectId,
            revision: envelope.revision,
            binding: envelope.binding,
            draft: draftView?.draft,
            args: rest,
            sessionId: session?.id,
            session,
            cwd: session?.header?.cwd,
            signal: exec?.signal,
          })
          const persisted = persistSnapshot(store.paths, raw, { args: rest })
          return withAttachments({
            ...persisted,
            projectId: envelope.projectId,
            executionMode: 'headless',
            ...(draftView ? { draft: draftView.draft } : {}),
          })
        } catch (error) {
          throw remediateClipSnapshotError(error, args)
        }
      }, {
        schema: jsonOut.schema,
        render: (_args, value) => [{ type: 'text', text: value.frames.map((frame) =>
          `[${frame.timeSec}s · ${frame.width}×${frame.height} PNG](<${frame.path}>)`).join('\n') }, ...value.frames.flatMap(({ attachment }) =>
          attachment ? [{ type: 'image', attachment }] : [])],
      }),
    tool('clip_diagnostics', 'Diagnose a saved Clip project for black-frame gaps, clip overlaps, missing media (with structured Host recovery reasons) and invalid source bounds. Times are seconds.', 10_000,
      { projectId: required(projectIdArg) }, async ({ projectId }, exec) => {
        const envelope = store.load(assertProjectId(projectId))
        const base = diagnoseNativeProject(envelope)
        const resolver = getMediaResolver?.()
        if (!resolver || typeof resolver.stat !== 'function') return base
        const sessionId = sessionOf(exec)?.id
        if (envelope.binding && !sessionId) return base
        const reconciled = await reconcileProjectMedia(
          { store, getMediaResolver, getWorkflowClip },
          { projectId: envelope.projectId, mode: 'inspect', binding: envelope.binding, sessionId, signal: exec?.signal },
        )
        return enrichDiagnosticsWithReconcile(base, reconciled, envelope)
      }),
    tool('clip_export', 'Render and save MP4 (confirm=true only on explicit user request). Optional Host crop/reframe, rangeOnly, two-pass EBU R128 loudness, autoOpen.', 300_000,
      {
        ...targetArgs,
        ...revisionArgs,
        confirm: required({ ...boolean, description: 'Explicit user consent.' }),
        resolution: choices('720p', '1080p', '4k'),
        fps: { ...positive, description: '>0.' },
        aspectShape: { ...choices(...ASPECT_SHAPES), description: 'Crop aspect.' },
        reframe: objectParams({
          x: { type: 'number', minimum: 0, maximum: 1, description: '0-1 (default 0.5).' },
          y: { type: 'number', minimum: 0, maximum: 1, description: '0-1 (default 0.5).' },
        }),
        rangeOnly: { ...boolean, description: 'Use fromSec/toSec or In/Out.' },
        fromSec: { ...seconds, description: '>=0.' },
        toSec: { ...positive, description: '>fromSec.' },
        loudnessTargetLufs: { type: 'number', minimum: -36, maximum: -5, description: '-36..-5 LUFS.' },
        truePeakLimitDbtp: { type: 'number', minimum: -9, maximum: 0, description: '-9..0 dBTP (default -1.5).' },
        autoOpen: { ...boolean, description: 'Open projectId first (default false).' },
      }, async (args, exec) => {
        if (args.confirm !== true) throw new ClipDomainError('CONFIRMATION_REQUIRED', 'Clip export requires an explicit request from the user.')
        if (!exportJobs) throw ClipDomainError.exportEncodeFailed('The Clip export service is unavailable.')
        const loudness = validateLoudnessOptions({
          loudnessTargetLufs: args.loudnessTargetLufs,
          truePeakLimitDbtp: args.truePeakLimitDbtp,
        })
        const reframe = validateExportReframeOptions({
          aspectShape: args.aspectShape,
          reframe: args.reframe,
        })
        validateExportRangeRequest({
          rangeOnly: args.rangeOnly,
          fromSec: args.fromSec,
          toSec: args.toSec,
        })
        if (reframe || loudness) {
          const usable = mediaFfmpeg?.bin ?? await resolveFfmpegBinAsync({
            signal: exec?.signal,
            runChild: mediaFfmpeg?.runChild,
            ffmpegResolver: mediaFfmpeg?.ffmpegResolver ?? getFfmpegResolver?.(),
          })
          if (!usable || usable.missing) {
            throw new ClipDomainError('export-ffmpeg-missing', 'FFmpeg and FFprobe are required for export reframing and loudness normalization.')
          }
        }
        const {
          autoOpen,
          loudnessTargetLufs: _lufs,
          truePeakLimitDbtp: _peak,
          aspectShape: _shape,
          reframe: _reframe,
          ...rest
        } = args
        const runLiveExport = (target) => live('clip_export', 295_000, target, exec, { checkRevision: true,
          prepare: ({ requestId, projectId, baseRevision, binding, revisionEpoch, editorInstanceId, draftWriterId }) =>
            exportJobs.begin({
              requestId,
              projectId,
              projectRevision: baseRevision,
              binding,
              revisionEpoch,
              editorInstanceId,
              draftWriterId,
              ...(loudness ? { loudnessTargetLufs: loudness.targetLufs, truePeakLimitDbtp: loudness.truePeakLimitDbtp } : {}),
              ...(reframe ? { aspectShape: reframe.aspectShape, reframe: { x: reframe.x, y: reframe.y } } : {}),
              ...(args.rangeOnly !== undefined ? { rangeOnly: args.rangeOnly } : {}),
              ...(args.fromSec !== undefined ? { fromSec: args.fromSec } : {}),
              ...(args.toSec !== undefined ? { toSec: args.toSec } : {}),
            }),
          observe: ({ exportJobId }) => exportResult(exportJobs, exportJobId),
        })
        if (autoOpen !== true) return runLiveExport(rest)
        return maybeAutoOpen({ ...rest, autoOpen: true }, exec).then(runLiveExport)
      }),
  ]
}

export function registerClipTools(ctx, tools) {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return
  const register = () => {
    const disposers = tools.map((tool) => ctx.tools.register({
      ...tool,
      async execute(args, exec) {
        try {
          return await tool.execute(args, exec)
        } catch (error) {
          if (!(error instanceof ClipDomainError)) throw error
          // Harness renders the message of ordinary Errors. Retain typed details for direct consumers too.
          const { code, message, details } = clipErrorValue(error)
          const detailText = details ? ` ${JSON.stringify(details)}` : ''
          throw new ClipDomainError(code, `[${code}] ${safeClipLabel(message, 'The Clip operation failed.')}${detailText}`, details)
        }
      },
    }))
    return () => { for (const dispose of disposers) if (typeof dispose === 'function') dispose() }
  }
  if (typeof ctx.effect === 'function') ctx.effect(register, 'omnimux-clip: tools')
  else register()
}

export const CLIP_PROMPT = `Use OmniMux Clip tools to read or operate the right-side OpenReel editor. Before editing, read the target with live or saved clip_get and reuse its revision and revisionEpoch as baseRevision and baseRevisionEpoch for the same project and window. When <ui_context> includes mentionedClipEntities or frozen: true (playheadSec, inOut, selectedClips), treat those resolved IDs and timecodes as the user's primary target instead of guessing. All tool times are seconds.
Use clip_look_media to inspect unplaced or project video/image assets via timestamped JPEG contact sheets (supports exact times[] or fromSec/toSec ranges, surfacing cached visualNote.shots and mediaIndex summary) before editing, and clip_note_media to cache concise SHA-256 visual notes (auto-surfaced in clip_get and invalidated if bytes change). Track stacking uses index 0 on top (highest zIndex) and higher indices behind; subtitles always render above all tracks. Media set_transform uses canvas-center pixel offsets ({0,0}=center), while text/shape/subtitle uses normalized 0-1 coordinates ({0.5,0.5}=center). Use clip_get({ atSec }) or view="layers" to inspect active front-to-back layers at an exact moment. Placement/move/trim operations reject overlaps by default with colliding clip IDs and accept optional overwrite=true to lift colliding spans with an overwritten receipt. Use clip_get or clip_diagnostics to read saved projects and diagnose offline/drifted media reasons (with relinkGuidance and relinkSummary). Use clip_templates to discover built-in or asset-library graphic templates, editing templates, text animation presets, and color look presets (kind: "look") before applying them. Use clip_recipes to list, read or validate saved replication recipes, clip_recipe_save to create or update one, clip_recipe_export to reverse-extract a recipe from a saved project timeline, and clip_recipe_batch to replicate one recipe across multiple products sequentially (see skills/clip-recreate/SKILL.md). Use clip_analyze to inspect subtitles/pauses/filler words (mode: "transcript", supports live or saved projects), run local BPM beat and highlight analysis on open editor audio (mode: "beats" | "highlights"), build cached SHA-256 scene/signal/loudness indexes for a single asset or an entire project (mode: "media_index", with visualTags + bilingual search via mode: "search"), synthesize a deterministic zero-LLM rough-cut assembly batch (mode: "plan", returning ready clip_edit operations), or self-audit an existing timeline into an ordered non-destructive fix plan (mode: "improve"). Use clip_list (defaults to current conversation; pass scope="all" to view other conversations or legacy unowned projects) and clip_create (binds ownerSessionId to the current conversation) to manage standalone projects without cross-session collisions. When AMBIGUOUS_TARGET lists multiple projects or windows, resolve the target from the user's instruction or ask which one they mean. For canvas-bound (video_composition) projects, call clip_open only when asked or when live preview/snapshot/export requires it; for standalone projects, you may call clip_open({ projectId }) to present a newly created standalone project or finished cut for review (background conversations still queue safely as status="queued" without stealing focus). Persisted headless clip_edit on a standalone project also auto-switches the right panel when open. clip_snapshot prefers the visible editor and renders saved projectId/draftId headlessly without autoOpen or windowInstanceId; pass autoOpen=true only when you need the live editor open (clip_snapshot/clip_export).
Use clip_edit for the requested changes (including import_media, relink_media, set_speed_ramp, set_transform, set_grade, freeze_frame, reverse_clip, detach_audio, duplicate_clip, add_solid, set_sequence, set_in_out, set_track_state with solo/gainDb, set_volume with fadeInSec/fadeOutSec/voiceIsolation, add_graphic_instance/update_graphic_params/remove_graphic_instance, apply_editing_template, set_keyframes, set_text_animation, import_subtitles, set_caption_style, cut_transcript_ranges, set_marker, remove_marker, set_audio_ducking, and sync_clips_to_beats), optionally with validateOnly first, or pass draft: { action: "stage" | "inspect" | "commit" | "discard", draftId? } to stage multi-turn edits off-store (readable via clip_get({ draftId }); Host drafts persist 24h across restarts and live drafts expire after 2h) and compact all net non-noop changes into a single undo entry on commit (no-op commits skip saving and undo history). When a saved projectId has no active live editor lease or retained canvas, clip_edit executes deterministically headlessly against the saved Host project (note sync_clips_to_beats requires explicit beats[] when headless); when a live editor holds the project in this conversation, it routes exclusively to the live editor; when another conversation holds the live lease, it returns EDITOR_LEASE_ACTIVE. Set confirmDestructive only with explicit user intent to delete a populated track or clear the timeline. Use clip_motion_clip for sandboxed code-driven shots (charts/UI/3D), then import_media or relink_media(allowVersionUpdate=true) via motionClipId (see skills/clip-motion-code/SKILL.md). Use clip_export only on an explicit export request, with confirm=true (optionally passing aspectShape such as 9:16/1:1/4:5 with reframe { x, y }, rangeOnly/fromSec/toSec, and loudnessTargetLufs such as -14 with truePeakLimitDbtp such as -1.5). The Host automatically runs headless technical decode verification on uploaded MP4s (output.verification, separate from human remainingChecks).
On REVISION_CONFLICT, read the current revision and reconsider the edit. For outcome-unknown, recheck the same request ID. Follow skills/clip-craft/SKILL.md for editing decisions and skills/clip-recreate/SKILL.md for reference recreation workflows.`
