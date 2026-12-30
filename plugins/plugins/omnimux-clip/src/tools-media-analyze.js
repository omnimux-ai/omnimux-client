import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { ClipDomainError } from './errors.js'
import { generateMediaContactSheet, validateContactSheetOptions } from './media/contactSheet.js'
import { compactMediaIndexSummary, indexMediaFile, indexProjectMedia, searchProjectMedia, validateMediaIndexOptions } from './media/mediaIndex.js'
import { compactNoteProjection } from './media/mediaNotes.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from './media/resolveToolMedia.js'
import { assertProjectId, assertSha256 } from './paths.js'
import { analyzeProjectTranscript } from './timeline/analyzeTranscript.js'
import { buildRoughCutPlan, buildTimelineImprovements } from './timeline/autoPlanner.js'
import { JSON_TOOL_OUTPUT as jsonOut } from '../lib/host-kit.js'
import { sessionOf, targetFor, validateAnalyze } from './tools-receipts.js'

export const LOOK_MEDIA_OUTPUT = {
  schema: jsonOut.schema,
  render: (_args, value) => {
    const sheet = value.contactSheet ?? {}
    const head = `${value.displayName || 'media'} | ${value.mediaKind} | ${sheet.width ?? 0}x${sheet.height ?? 0} JPEG (${sheet.frameCount ?? 0} frames, ${sheet.columns ?? 1}x${sheet.rows ?? 1})`
    const framesLine = Array.isArray(value.frames) && value.frames.length
      ? value.frames.map((frame) => `#${frame.index} ${frame.timeSec}s`).join(', ')
      : ''
    const noteLine = value.visualNote?.summary
      ? [
          `Visual note: ${value.visualNote.summary}`,
          Array.isArray(value.visualNote.tags) && value.visualNote.tags.length ? `[${value.visualNote.tags.join(', ')}]` : '',
          Number.isInteger(value.visualNote.shotCount) && value.visualNote.shotCount > 0 ? `(${value.visualNote.shotCount} shots)` : '',
        ].filter(Boolean).join(' ')
      : ''
    const indexLine = value.mediaIndex
      ? [
          `Index: ${value.mediaIndex.sceneCutCount ?? 0} cuts`,
          Array.isArray(value.mediaIndex.sceneCuts) && value.mediaIndex.sceneCuts.length
            ? `(${value.mediaIndex.sceneCuts.slice(0, 8).join(', ')}s${value.mediaIndex.sceneCuts.length > 8 || value.mediaIndex.sceneCutsTruncated ? ', ...' : ''})`
            : '',
          Array.isArray(value.mediaIndex.visualTags) && value.mediaIndex.visualTags.length
            ? `tags=${value.mediaIndex.visualTags.slice(0, 8).join(',')}`
            : '',
        ].filter(Boolean).join(' ')
      : ''
    const linkLine = sheet.path ? `[Contact sheet JPEG](<${sheet.path}>)` : ''
    const summary = [head, framesLine, noteLine, indexLine, linkLine].filter(Boolean).join('\n')
    return [{ type: 'text', text: summary }, ...(value.attachment ? [{ type: 'image', attachment: value.attachment }] : [])]
  },
}

/**
 * Create handlers for media contact-sheet inspection (`clip_look_media`), SHA-256 visual notes
 * (`clip_note_media`), and timeline/media analysis (`clip_analyze`).
 */
const SUPPORTED_ANALYZE_PARAMS_BY_MODE = {
  media_index: 'projectId (whole project, optional limit 1-25) or a media selector (mediaId, path, sourceUrl, inspirationId, mediaKey, productId, productMediaId, libraryAssetId, fileId, canvasNodeId, outputIndex, projectAssetId, workspaceId, motionClipId), sceneThreshold, maxSceneCuts, force',
  plan: 'projectId (required), style, targetDurationSec, aspectRatio, beats, maxClips, targetLufs',
  improve: 'projectId (required), targetLufs, maxStaticShotSec, minPauseSec, keepPauseSec, focus',
  search: 'projectId (required), query (required), limit',
  transcript: 'projectId, windowInstanceId, captionTrackId, minPauseSec, keepPauseSec, fillerPhrases, query',
  beats: 'projectId, windowInstanceId, clipId, mediaId, minBpm, maxBpm, sensitivity, subdivision, snapToDownbeats, limit',
  highlights: 'projectId, windowInstanceId, clipId, mediaId, captionTrackId, targetClipCount, minClipDurationSec, maxClipDurationSec',
}

function rejectUnsupportedAnalyzeParam(mode, baseMessage, extraHint = '') {
  const supported = Object.hasOwn(SUPPORTED_ANALYZE_PARAMS_BY_MODE, mode)
    ? SUPPORTED_ANALYZE_PARAMS_BY_MODE[mode]
    : ''
  const hint = extraHint ? ` ${extraHint}` : ''
  const suffix = supported ? ` Supported parameters for mode="${mode}": ${supported}.` : ''
  throw ClipDomainError.invalidJson(`${baseMessage}${hint}${suffix}`)
}

export function createMediaAnalyzeHandlers({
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
}) {
  const sheetAttachments = new WeakMap()
  function withContactSheetAttachment(value) {
    if (!sheetAttachments.has(value)) {
      const attachments = getAttachments?.()
      if (!attachments?.saveImage || !value?.contactSheet?.path) return value
      const attached = (async () => {
        try {
          const attachment = await attachments.saveImage({
            data: await readFile(value.contactSheet.path),
            mediaType: 'image/jpeg',
            name: basename(value.contactSheet.path),
          })
          return attachment ? { ...value, attachment } : value
        } catch (error) {
          console.warn('[omnimux-clip] Contact sheet attachment skipped:', error?.message ?? error)
          return value
        }
      })()
      sheetAttachments.set(value, attached)
    }
    return sheetAttachments.get(value)
  }

  async function executeLookMedia(args, exec) {
    validateContactSheetOptions({
      times: args.times,
      fromSec: args.fromSec,
      toSec: args.toSec,
      count: args.count,
      columns: args.columns,
      tileWidth: args.tileWidth,
      timestamps: args.timestamps,
    })
    const session = sessionOf(exec)
    const sessionId = session?.id
    const cwd = session?.header?.cwd
    const resolved = await resolveAuthorizedMediaFile(args, {
      store,
      paths: store.paths,
      sessionId,
      session,
      cwd,
      getMediaResolver,
      getWorkflowClip,
      getAssetLibrary,
      getInspirationLibrary,
      getProductsLibrary,
      getMotionService,
      signal: exec?.signal,
    })
    try {
      const sheet = await generateMediaContactSheet({
        paths: store.paths,
        filePath: resolved.filePath,
        sha256: resolved.sha256,
        mimeType: resolved.mimeType,
        displayName: resolved.displayName,
        times: args.times,
        fromSec: args.fromSec,
        toSec: args.toSec,
        count: args.count,
        columns: args.columns,
        tileWidth: args.tileWidth,
        timestamps: args.timestamps !== false,
        signal: exec?.signal,
        bin: mediaFfmpeg?.bin,
        runChild: mediaFfmpeg?.runChild,
      })
      const note = await notesStore.get(resolved.sha256)
      const visualNote = compactNoteProjection(note, { includeShots: true })
      const cachedIndex = indexStore?.get ? await indexStore.get(resolved.sha256) : null
      const mediaIndex = compactMediaIndexSummary(cachedIndex)
      return withContactSheetAttachment({
        ...sheet,
        ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
        ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
        ...(visualNote ? { visualNote } : {}),
        ...(mediaIndex ? { mediaIndex } : {}),
      })
    } finally {
      await resolved.cleanup()
    }
  }

  async function executeNoteMedia(args, exec) {
    const hasSelector = ['projectId', 'mediaId', 'path', 'sourceUrl', 'inspirationId', 'mediaKey', 'productId', 'productMediaId', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId']
      .some((key) => args[key] !== undefined)
    const action = args.action ?? (args.summary !== undefined ? 'set'
      : (args.query !== undefined || args.tag !== undefined || (args.limit !== undefined && !args.sha256 && !hasSelector)) ? 'list' : 'get')
    if (action === 'list') {
      if (args.sha256 !== undefined || hasSelector || args.summary !== undefined || args.tags !== undefined || args.shots !== undefined) {
        throw ClipDomainError.invalidJson('list action only supports query, tag, and limit.')
      }
      return notesStore.list({ query: args.query, tag: args.tag, limit: args.limit })
    }
    if (args.query !== undefined || args.tag !== undefined || args.limit !== undefined) {
      throw ClipDomainError.invalidJson('query, tag, and limit are only supported in list action.')
    }
    if (args.sha256 !== undefined && hasSelector) {
      throw ClipDomainError.invalidJson('Specify either sha256 or a media selector, not both.')
    }
    let sha256 = args.sha256 !== undefined ? assertSha256(args.sha256) : undefined
    let displayName = args.displayName
    if (!sha256) {
      const session = sessionOf(exec)
      const resolved = await resolveAuthorizedMediaDigest(args, {
        store,
        sessionId: session?.id,
        session,
        cwd: session?.header?.cwd,
        getMediaResolver,
        getWorkflowClip,
        getAssetLibrary,
        getInspirationLibrary,
        getProductsLibrary,
        getMotionService,
        signal: exec?.signal,
      })
      sha256 = resolved.sha256
      displayName = displayName ?? resolved.displayName
    }
    if (action === 'delete') return notesStore.delete(sha256)
    if (action === 'get') {
      const note = await notesStore.get(sha256)
      return note ? { found: true, note } : { found: false, sha256 }
    }
    return {
      saved: true,
      note: await notesStore.set(sha256, {
        summary: args.summary,
        tags: args.tags,
        shots: args.shots,
        ...(displayName !== undefined ? { displayName } : {}),
      }),
    }
  }

  async function executeClipAnalyze(args, exec) {
    const mediaIndexOnlyKeys = ['path', 'sourceUrl', 'inspirationId', 'mediaKey', 'productId', 'productMediaId', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId', 'sceneThreshold', 'maxSceneCuts', 'force']
    const singleMediaIndexKeys = ['mediaId', 'path', 'sourceUrl', 'inspirationId', 'mediaKey', 'productId', 'productMediaId', 'libraryAssetId', 'fileId', 'canvasNodeId', 'outputIndex', 'projectAssetId', 'workspaceId', 'motionClipId']
    const plannerOnlyKeys = ['style', 'targetDurationSec', 'aspectRatio', 'beats', 'maxClips', 'targetLufs', 'maxStaticShotSec', 'focus']

    if (args.mode === 'media_index') {
      for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query', 'clipId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', ...plannerOnlyKeys]) {
        if (args[key] !== undefined) rejectUnsupportedAnalyzeParam('media_index', `${key} is not supported in media_index analysis mode.`)
      }
      validateMediaIndexOptions({
        sceneThreshold: args.sceneThreshold,
        maxSceneCuts: args.maxSceneCuts,
        force: args.force,
      })
      const session = sessionOf(exec)
      const hasSingleSelector = singleMediaIndexKeys.some((key) => args[key] !== undefined)
      if (!hasSingleSelector && args.projectId !== undefined) {
        if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 25)) {
          throw ClipDomainError.invalidJson('limit must be an integer between 1 and 25 in project media_index mode.')
        }
        const loaded = loadAuthorizedProject(args.projectId, exec)
        const indexed = await indexProjectMedia({
          project: loaded.project,
          paths: store.paths,
          indexStore,
          sceneThreshold: args.sceneThreshold,
          maxSceneCuts: args.maxSceneCuts,
          force: args.force,
          ...(args.limit !== undefined ? { limit: args.limit } : {}),
          signal: exec?.signal,
          bin: mediaFfmpeg?.bin,
          runChild: mediaFfmpeg?.runChild,
          resolveMedia: (media) => resolveAuthorizedMediaFile(
            { projectId: loaded.projectId, mediaId: media.id },
            {
              store,
              paths: store.paths,
              sessionId: session?.id,
              session,
              cwd: session?.header?.cwd,
              getMediaResolver,
              getWorkflowClip,
              getAssetLibrary,
              getInspirationLibrary,
              getProductsLibrary,
              getMotionService,
              signal: exec?.signal,
            },
          ),
        })
        return {
          mode: 'media_index',
          scope: 'project',
          ...indexed,
        }
      }
      if (args.limit !== undefined) {
        throw ClipDomainError.invalidJson('limit is only supported when indexing a whole project in media_index mode.')
      }
      const resolved = await resolveAuthorizedMediaFile(args, {
        store,
        paths: store.paths,
        sessionId: session?.id,
        session,
        cwd: session?.header?.cwd,
        getMediaResolver,
        getWorkflowClip,
        getAssetLibrary,
        getInspirationLibrary,
        getProductsLibrary,
        getMotionService,
        signal: exec?.signal,
      })
      try {
        const indexed = await indexMediaFile({
          paths: store.paths,
          indexStore,
          filePath: resolved.filePath,
          sha256: resolved.sha256,
          mimeType: resolved.mimeType,
          displayName: resolved.displayName,
          sceneThreshold: args.sceneThreshold,
          maxSceneCuts: args.maxSceneCuts,
          force: args.force,
          signal: exec?.signal,
          bin: mediaFfmpeg?.bin,
          runChild: mediaFfmpeg?.runChild,
        })
        const note = await notesStore.get(resolved.sha256)
        const visualNote = compactNoteProjection(note)
        return {
          mode: 'media_index',
          ...indexed,
          ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
          ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
          ...(visualNote ? { visualNote } : {}),
        }
      } finally {
        await resolved.cleanup()
      }
    }
    for (const key of mediaIndexOnlyKeys) {
      if (args[key] !== undefined) rejectUnsupportedAnalyzeParam(args.mode, `${key} is only supported in media_index analysis mode.`, 'Use mode="media_index" to index individual assets.')
    }
    if (args.mode === 'plan') {
      for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', 'maxStaticShotSec', 'focus']) {
        if (args[key] !== undefined) {
          const hint = key === 'mediaId' ? 'Use mode="media_index" to inspect individual assets, or pass projectId alone to mode="plan".' : ''
          rejectUnsupportedAnalyzeParam('plan', `${key} is not supported in plan analysis mode.`, hint)
        }
      }
      if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in plan analysis mode.')
      const loaded = loadAuthorizedProject(args.projectId, exec)
      return buildRoughCutPlan({
        project: loaded.project,
        style: args.style,
        targetDurationSec: args.targetDurationSec,
        aspectRatio: args.aspectRatio,
        beats: args.beats,
        maxClips: args.maxClips,
        targetLufs: args.targetLufs,
        notesStore,
        indexStore,
      })
    }
    if (args.mode === 'improve') {
      for (const key of ['captionTrackId', 'fillerPhrases', 'query', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId', 'style', 'targetDurationSec', 'aspectRatio', 'beats', 'maxClips']) {
        if (args[key] !== undefined) {
          const hint = key === 'mediaId' ? 'Use mode="media_index" to inspect individual assets, or pass projectId alone to mode="improve".' : ''
          rejectUnsupportedAnalyzeParam('improve', `${key} is not supported in improve analysis mode.`, hint)
        }
      }
      if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in improve analysis mode.')
      const loaded = loadAuthorizedProject(args.projectId, exec)
      return buildTimelineImprovements({
        project: loaded.project,
        revision: loaded.revision,
        targetLufs: args.targetLufs,
        maxStaticShotSec: args.maxStaticShotSec,
        minPauseSec: args.minPauseSec,
        keepPauseSec: args.keepPauseSec,
        focus: args.focus,
        notesStore,
        indexStore,
      })
    }
    for (const key of plannerOnlyKeys) {
      if (args[key] !== undefined) rejectUnsupportedAnalyzeParam(args.mode, `${key} is only supported in plan/improve analysis modes.`)
    }
    if (args.mode === 'search') {
      for (const key of ['captionTrackId', 'minPauseSec', 'keepPauseSec', 'fillerPhrases', 'clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec', 'windowInstanceId', 'nodeId']) {
        if (args[key] !== undefined) rejectUnsupportedAnalyzeParam('search', `${key} is not supported in search analysis mode.`)
      }
      if (!args.projectId) throw ClipDomainError.invalidJson('projectId is required in search analysis mode.')
      if (args.query === undefined || !String(args.query).trim()) {
        throw ClipDomainError.invalidJson('query is required in search analysis mode.')
      }
      if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)) {
        throw ClipDomainError.invalidJson('limit must be an integer between 1 and 100 in search mode.')
      }
      const loaded = loadAuthorizedProject(args.projectId, exec)
      return {
        mode: 'search',
        ...await searchProjectMedia({
          project: loaded.project,
          query: args.query,
          limit: args.limit,
          notesStore,
          indexStore,
        }),
      }
    }
    if (args.mode === 'transcript') {
      for (const key of ['clipId', 'mediaId', 'minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec']) {
        if (args[key] !== undefined) rejectUnsupportedAnalyzeParam('transcript', `${key} is not supported in transcript analysis mode.`)
      }
      targetFor(args)
      const result = await live('clip_analyze', 15_000, args, exec, { savedFallback: true, validateResult: validateAnalyze })
      if (result !== null) return result
      const loaded = store.load(assertProjectId(args.projectId))
      return {
        projectId: loaded.projectId,
        revision: loaded.revision,
        revisionEpoch: 0,
        mode: 'transcript',
        durationSec: loaded.project.timeline.duration,
        ...analyzeProjectTranscript(loaded.project, args),
      }
    }
    for (const key of ['minPauseSec', 'keepPauseSec', 'fillerPhrases', 'query']) {
      if (args[key] !== undefined) rejectUnsupportedAnalyzeParam(args.mode, `${key} is only supported in transcript analysis mode.`)
    }
    if (args.mode === 'beats') {
      for (const key of ['captionTrackId', 'targetClipCount', 'minClipDurationSec', 'maxClipDurationSec']) {
        if (args[key] !== undefined) rejectUnsupportedAnalyzeParam('beats', `${key} is not supported in beats analysis mode.`)
      }
      if (args.minBpm !== undefined && args.maxBpm !== undefined && args.maxBpm < args.minBpm) {
        throw ClipDomainError.invalidJson('maxBpm must be at least minBpm.')
      }
      if (args.subdivision !== undefined && args.subdivision !== 1 && args.subdivision !== 2 && args.subdivision !== 4) {
        throw ClipDomainError.invalidJson('subdivision must be 1, 2, or 4.')
      }
    } else {
      for (const key of ['minBpm', 'maxBpm', 'sensitivity', 'subdivision', 'snapToDownbeats', 'limit']) {
        if (args[key] !== undefined) rejectUnsupportedAnalyzeParam('highlights', `${key} is not supported in highlights analysis mode.`)
      }
      if (args.minClipDurationSec !== undefined && args.maxClipDurationSec !== undefined && args.maxClipDurationSec < args.minClipDurationSec) {
        throw ClipDomainError.invalidJson('maxClipDurationSec must be at least minClipDurationSec.')
      }
    }
    return live('clip_analyze', 55_000, args, exec, { savedFallback: false, validateResult: validateAnalyze })
  }

  return {
    executeLookMedia,
    executeNoteMedia,
    executeClipAnalyze,
  }
}
