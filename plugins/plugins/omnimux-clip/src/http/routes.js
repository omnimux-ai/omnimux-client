import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createWriteStream, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { finished } from 'node:stream/promises'
import { ClipDomainError, clipErrorStatus, clipErrorValue, isClipRevision, isClipToken } from '../errors.js'
import { readCanvasBinding, resolveWorkflowBinding, sameBinding } from '../live/command-broker.js'
import { MAX_RECEIPT_BYTES } from '../live/snapshot.js'
import { assertProjectId, ensureClipDirs, exportMp4Path } from '../paths.js'
import { MAX_IMAGE_UPLOAD_BYTES, inspectStagedMedia, persistToClipVault } from '../media/clipVault.js'
import { createProxyTranscodeService, normalizeProxyPreset, probeProxyCapabilities } from '../media/proxyTranscode.js'
import { generateMediaContactSheet, validateContactSheetOptions } from '../media/contactSheet.js'
import { compactMediaIndexSummary, createMediaIndexStore, indexMediaFile, indexProjectMedia, searchProjectMedia, validateMediaIndexOptions } from '../media/mediaIndex.js'
import { compactNoteProjection, createMediaNotesStore } from '../media/mediaNotes.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from '../media/resolveToolMedia.js'
import { mapResolverError, reconcileProjectMedia, resolveProjectMediaStream } from '../media/reconcile.js'
import { isReferenceId, mediaContentDigest } from '../timeline/nativeProjectFields.js'
import { analyzeProjectTranscript } from '../timeline/analyzeTranscript.js'
import { buildRoughCutPlan, buildTimelineImprovements, validateImproveOptions, validatePlanOptions } from '../timeline/autoPlanner.js'
import { createProjectStore } from '../store/projectStore.js'
import { listClipTemplates } from '../templates/catalog.js'
import { builtinTemplateIds, createDefaultRecipeStore, runRecipeRead, runRecipeSave } from '../recipes/store.js'
import { runRecipeExportFromProject } from '../recipes/extract.js'
import { createRecipeBatchService, runRecipeBatch } from '../recipes/batch.js'
import { createMotionClipService, runMotionClipAction } from '../motion/service.js'
import {
  HttpBodyError,
  parseByteRange as hostKitParseByteRange,
  readJsonBody as hostKitReadJsonBody,
  sendJson as hostKitSendJson,
} from '../../lib/host-kit.js'
import { requestRejection } from './request-authorization.js'

export const CLIP_API_PREFIX = '/omnimux-clip/api'
export const CLIP_VERSION = '0.1.0'
export const RAW_EXPORT_CONTENT_TYPE = 'application/octet-stream'
export const EXPORT_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const EXPORT_UPLOAD_PROOF_HEADER = 'x-clip-export-proof'
export const MEDIA_NAME_HEADER = 'x-clip-media-name'
export const MEDIA_MIME_HEADER = 'x-clip-media-mime'
export const MEDIA_PURPOSE_HEADER = 'x-clip-media-purpose'
export const MEDIA_BINDING_HEADER = 'x-clip-media-binding'

const DEFAULT_FS = { createWriteStream, renameSync, rmSync, statSync, writeFileSync }
const SAVE_EXPORT_PATH = /^\/projects\/[^/]+\/save-export$/
const EXPORT_UPLOAD_PATH = /^\/exports\/([1-9]\d{0,15})\/upload$/
const EXPORT_CANCEL_PATH = /^\/exports\/([1-9]\d{0,15})\/cancel$/
const EXPORT_RETRY_CANVAS_PATH = /^\/exports\/([1-9]\d{0,15})\/retry-canvas$/
const MEDIA_BYTES_PATH = /^\/projects\/([^/]+)\/media\/([^/]+)\/bytes$/
const MEDIA_PROXY_PATH = /^\/projects\/([^/]+)\/media\/([^/]+)\/proxy$/
const MEDIA_RECONCILE_PATH = /^\/projects\/([^/]+)\/media\/reconcile$/
const PROJECT_MEDIA_INDEX_ALL_PATH = /^\/projects\/([^/]+)\/media\/index-all$/
const PROJECT_PLAN_PATH = /^\/projects\/([^/]+)\/plan$/
const PROJECT_IMPROVE_PATH = /^\/projects\/([^/]+)\/improve$/
const MEDIA_NOTES_SHA_PATH = /^\/media\/notes\/([^/]+)$/
const MEDIA_TRANSFER_PATH = /^\/media-transfer\/([A-Za-z0-9_-]{32,128})$/
const LIVE_PATH = /^\/live\/(lease|renew|release|claim|receipt|consume-pending-opens)$/
const MAX_MOTION_RENDER_BYTES = 512 * 1024
const MOTION_CLIP_PATH = /^\/motion-clips\/([^/]+)$/
const MOTION_PREVIEW_PATH = /^\/motion-clips\/([^/]+)\/preview\/(0|mid|end)$/

function parseByteRange(header, size) {
  if (!header || typeof header !== 'string') return { kind: 'full', start: 0, end: Math.max(0, size - 1) }
  const range = hostKitParseByteRange(header, size, { strict: true })
  if (range === null) return { kind: 'full', start: 0, end: Math.max(0, size - 1) }
  if ('invalid' in range) return { kind: 'unsatisfiable' }
  return { kind: 'partial', start: range.start, end: range.end }
}

function etagMatches(ifNoneMatch, sha256) {
  if (typeof ifNoneMatch !== 'string' || !sha256) return false
  const target = `"${sha256}"`
  return ifNoneMatch.split(',').some((token) => {
    const cleaned = token.trim().replace(/^W\//i, '')
    return cleaned === '*' || cleaned === target
  })
}

function routeUrl(rawPath) {
  const url = new URL(rawPath || CLIP_API_PREFIX, 'http://localhost')
  let path = url.pathname.replace(/\/+$/, '')
  if (path === CLIP_API_PREFIX || path.startsWith(`${CLIP_API_PREFIX}/`)) path = path.slice(CLIP_API_PREFIX.length)
  return { path: path || '/', searchParams: url.searchParams }
}

function errorResponse(error) {
  if (error instanceof ClipDomainError) {
    const { code, message, details } = clipErrorValue(error)
    return { status: clipErrorStatus(error), body: { error: code, message, ...(details ? { details } : {}) } }
  }
  if (error instanceof URIError || error instanceof SyntaxError) {
    return { status: 400, body: { error: 'invalid-json', message: 'The Clip request is invalid.' } }
  }
  return { status: 500, body: { error: 'internal', message: 'The Clip Host could not complete this request.' } }
}

export function sendJson(res, status, body) {
  hostKitSendJson(res, status, body, {
    headers: { 'Cache-Control': 'no-store' },
    contentLength: true,
    omitBodyOn204: true,
  })
}

export async function readJsonBody(req, { maxBytes = 8 * 1024 * 1024 } = {}) {
  try {
    return await hostKitReadJsonBody(req, { maxBytes, keepOpen: true })
  } catch (err) {
    if (err instanceof HttpBodyError && err.code === 'payload-too-large') {
      throw new ClipDomainError('schema-too-large', 'The Clip request exceeds its size limit.')
    }
    throw err
  }
}

export function decodeExportPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ClipDomainError.invalidJson('The export body must be a JSON object.')
  }
  if (body.path !== undefined) throw ClipDomainError.pathDenied('Export requests must upload their video bytes.')
  const raw = [body.base64, body.data, body.blob].find((value) => typeof value === 'string' && value)
  if (!raw) throw ClipDomainError.invalidJson('The export body needs base64 video bytes.')
  const encoded = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw ClipDomainError.invalidJson('Invalid export base64.')
  return Buffer.from(encoded, 'base64')
}

function persistExportBytes(body, paths, fs, dest, tempPath) {
  if (tempPath) {
    if (dirname(resolve(tempPath)) !== resolve(paths.tmpDir)) throw ClipDomainError.pathDenied()
    fs.renameSync(tempPath, dest)
    return fs.statSync(dest).size
  }
  const bytes = decodeExportPayload(body)
  fs.writeFileSync(dest, bytes, { mode: 0o600 })
  return bytes.length
}

export function exportFileRevision(file, fs = DEFAULT_FS) {
  const stat = fs.statSync(file)
  return `${stat.mtimeMs}:${stat.size}`
}

function hasRawExportContent(req) {
  return String(req.headers?.['content-type'] || '').split(';', 1)[0].trim().toLowerCase() === RAW_EXPORT_CONTENT_TYPE
}

async function writeRawUpload(req, tmpDir, fs, { maxBytes = EXPORT_UPLOAD_MAX_BYTES } = {}) {
  const tempPath = join(tmpDir, `upload-${randomUUID()}.bin`)
  const out = fs.createWriteStream(tempPath, { flags: 'wx', mode: 0o600 })
  const persisted = finished(out, { cleanup: true })
  // The stream can fail while the request is still between chunks.
  void persisted.catch(() => undefined)
  let size = 0
  try {
    const input = req.iterator?.({ destroyOnReturn: false }) ?? req
    for await (const chunk of input) {
      size += chunk.length
      if (size > maxBytes) {
        req.resume?.()
        throw new ClipDomainError(
          'schema-too-large',
          maxBytes === MAX_IMAGE_UPLOAD_BYTES
            ? 'Image upload exceeds the 25 MiB size limit.'
            : 'The MP4 upload exceeds its size limit.',
        )
      }
      if (out.errored) throw out.errored
      if (!out.write(chunk)) await once(out, 'drain')
    }
    out.end()
    await persisted
  } catch (error) {
    out.destroy()
    await persisted.catch(() => undefined)
    fs.rmSync(tempPath, { force: true })
    if (error instanceof ClipDomainError) throw error
    throw new ClipDomainError('export-upload-failed', 'The Host could not read or stage the export upload.')
  }
  return tempPath
}

function objectBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw ClipDomainError.invalidJson('The Clip request needs a JSON object.')
  return body
}

export function createClipDispatcher({ paths, store, fs = DEFAULT_FS, broker, exportJobs, getWorkflowClip, getMediaResolver, getAssetLibrary, getInspirationLibrary, getProductsLibrary, getHubEvents, recipeBatch, motionService, mediaTransfers, mediaNotes, mediaIndex, autoIndexer, mediaFfmpeg, proxyService }) {
  ensureClipDirs(paths)
  store ??= createProjectStore({ paths, fs })
  const notesStore = mediaNotes ?? createMediaNotesStore({ paths })
  const indexStore = mediaIndex ?? createMediaIndexStore({ paths })
  let fallbackProxyService
  const getProxyService = () => proxyService ?? (fallbackProxyService ??= createProxyTranscodeService({
    paths,
    bin: mediaFfmpeg?.bin,
    runChild: mediaFfmpeg?.runChild,
  }))
  const buildProxyStreamResponse = (artifact, method) => ({
    status: 200,
    headers: {
      'Content-Type': 'video/mp4',
      'Content-Length': String(artifact.size),
      'X-Content-SHA256': artifact.proxySha256,
      'X-Clip-Proxy-Source-SHA256': artifact.sourceSha256,
      'X-Clip-Proxy-Cached': artifact.cached ? '1' : '0',
      'X-Clip-Proxy-Preset': artifact.preset,
      'X-Clip-Proxy-Width': String(artifact.width),
      'X-Clip-Proxy-Height': String(artifact.height),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'no-store',
    },
    mediaStream: {
      openRange: artifact.openRange,
      start: 0,
      end: Math.max(0, artifact.size - 1),
      size: artifact.size,
      sha256: artifact.proxySha256,
      mimeType: 'video/mp4',
      method,
    },
  })
  let fallbackRecipeBatch
  const getRecipeBatch = () => recipeBatch ?? (fallbackRecipeBatch ??= createRecipeBatchService({
    paths,
    store,
    recipeStore: createDefaultRecipeStore({ getAssetLibrary }),
    getProductsLibrary,
    getHubEvents,
  }))
  let fallbackMotionService
  const getMotion = () => motionService ?? (fallbackMotionService ??= createMotionClipService({
    paths,
    getMediaResolver,
    getAssetLibrary,
    getWorkflowClip,
  }))

  function getWorkflow(binding, sessionId) {
    if (!sessionId) throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window in the canvas conversation is required.')
    const workflow = getWorkflowClip?.()
    const target = resolveWorkflowBinding(workflow, binding, sessionId)
    if (typeof workflow.saveDraft !== 'function') throw new ClipDomainError('needs-workflow-clip', 'The canvas draft service is unavailable.')
    return { workflow, target }
  }

  function updateDraft(workflow, binding, revision) {
    if (!binding) return
    try {
      workflow.saveDraft({ ...binding, revision })
    } catch {
      throw new ClipDomainError('draft-link-failed', 'The Clip draft was saved. Retry this save to update its canvas node.', { currentRevision: revision })
    }
  }

  function saveProject(id, input, sessionId) {
    assertProjectId(id)
    const { project, expectedRevision, revision, binding: rawBinding, backupCurrent, ownerSessionId: rawOwner } = objectBody(input)
    if (!isClipRevision(expectedRevision) || !isClipRevision(revision) || revision <= expectedRevision) {
      throw ClipDomainError.invalidJson('expectedRevision and a greater revision are required to save a project.')
    }
    objectBody(project)
    if (backupCurrent !== undefined && typeof backupCurrent !== 'boolean') throw ClipDomainError.invalidJson('backupCurrent must be a boolean.')
    const previous = store.exists(id) ? store.load(id) : undefined
    const binding = rawBinding === undefined ? previous?.binding : readCanvasBinding(id, rawBinding)
    if (previous?.binding && !sameBinding(previous.binding, binding)) {
      throw new ClipDomainError('clip-binding-mismatch', 'The Clip project belongs to another composition node.')
    }
    if (!binding && id.startsWith('clip_node_')) throw ClipDomainError.projectNotMaterialized(id)
    let ownerSessionId
    if (!previous && !binding) {
      const validSessionId = typeof sessionId === 'string' && sessionId.length > 0 && sessionId !== 'default'
        ? sessionId
        : undefined
      if (rawOwner !== undefined && rawOwner !== null && rawOwner !== '') {
        if (typeof rawOwner !== 'string' || rawOwner === 'default' || rawOwner.length > 160) {
          throw ClipDomainError.invalidJson('ownerSessionId must be a valid session token.')
        }
        if (!validSessionId || rawOwner !== validSessionId) {
          throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'ownerSessionId must match the active conversation.')
        }
        ownerSessionId = rawOwner
      } else {
        ownerSessionId = validSessionId
      }
    }
    const workflow = binding ? getWorkflow(binding, sessionId).workflow : undefined
    const envelope = store.save(id, project, { expectedRevision, revision, binding, backupCurrent, ownerSessionId })
    updateDraft(workflow, binding, envelope.revision)
    if (autoIndexer && typeof autoIndexer.enqueue === 'function') {
      const prevDigests = new Map()
      for (const prevItem of previous?.project?.mediaLibrary?.items ?? []) {
        if (prevItem && typeof prevItem.id === 'string' && prevItem.isPlaceholder !== true) {
          prevDigests.set(prevItem.id, mediaContentDigest(prevItem))
        }
      }
      for (const item of project?.mediaLibrary?.items ?? []) {
        if (!item || typeof item.id !== 'string' || item.isPlaceholder === true || item.missing === true) continue
        const digest = mediaContentDigest(item)
        if (!digest) continue
        if (!prevDigests.has(item.id) || prevDigests.get(item.id) !== digest) {
          try {
            autoIndexer.enqueue({
              projectId: id,
              mediaId: item.id,
              sha256: digest,
              displayName: item.name,
              mimeType: item.sourceFile?.type,
              sessionId,
            })
          } catch (error) {
            console.warn('[omnimux-clip] Auto-index enqueue on save skipped:', error?.message ?? String(error))
          }
        }
      }
    }
    return envelope
  }

  function loadProjectForRoute(id, sessionId) {
    const cleanId = assertProjectId(id)
    const loaded = store.load(cleanId)
    if (loaded.binding) {
      if (!sessionId) {
        throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window in the canvas conversation is required.')
      }
      resolveWorkflowBinding(getWorkflowClip?.(), loaded.binding, sessionId)
    }
    return loaded
  }

  function materializeProject(id, input, sessionId) {
    const { binding: rawBinding, draftSchema, title } = objectBody(input)
    const binding = readCanvasBinding(id, rawBinding)
    if (title !== undefined && (typeof title !== 'string' || title.length > 256)) throw ClipDomainError.invalidJson('title must be text up to 256 characters.')
    const { workflow, target } = getWorkflow(binding, sessionId)
    const envelope = store.materialize(id, { binding, draftSchema, title: title || target.title })
    updateDraft(workflow, binding, envelope.revision)
    return envelope
  }

  function reserveCanvasExport(input, window) {
    if (!window?.isAlive?.() || !isClipToken(window.windowInstanceId)) {
      throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window is required.')
    }
    if (!exportJobs) throw ClipDomainError.exportEncodeFailed('The Clip export service is unavailable.')
    const { requestId, binding: proposed, editorInstanceId, tabInstanceId, projectRevision, revisionEpoch, loudnessTargetLufs, truePeakLimitDbtp } = objectBody(input)
    if (!isClipToken(requestId) || !isClipToken(editorInstanceId) || !isClipToken(tabInstanceId) || !isClipRevision(projectRevision)
      || (revisionEpoch !== undefined && !isClipRevision(revisionEpoch))) {
      throw ClipDomainError.invalidJson('The export needs a request ID, editor identity and project revision.')
    }
    const binding = readCanvasBinding(proposed?.projectId, proposed)
    const viewport = window.getViewport()
    const clip = viewport?.view?.extra?.clip
    const surface = viewport?.surface
    if (viewport?.ok !== true || !viewport.sessionId || viewport.sessionId === 'default' || surface?.panelOpen !== true
      || surface.tabId !== 'omnimux-workflow:canvas' || surface.instanceId !== tabInstanceId
      || clip?.mode !== 'canvas' || clip.visible === false || clip.conflict === true || clip.editorInstanceId !== editorInstanceId
      || viewport.view.extra.workspaceId !== binding.workspaceId || !sameBinding(clip, binding)) {
      throw new ClipDomainError('EDITOR_NOT_VISIBLE', 'The export must start in the original canvas editor.')
    }
    resolveWorkflowBinding(getWorkflowClip?.(), binding, viewport.sessionId)
    const saved = store.load(binding.projectId)
    if (!sameBinding(saved.binding, binding)) {
      throw new ClipDomainError('clip-binding-mismatch', 'The saved Clip project belongs to another canvas node.')
    }
    const currentEpoch = isClipRevision(clip.revisionEpoch) ? clip.revisionEpoch : undefined
    if (clip.revision !== projectRevision || projectRevision < saved.revision || (revisionEpoch ?? 0) !== (currentEpoch ?? 0)) {
      throw ClipDomainError.revisionConflict(
        Math.max(saved.revision, isClipRevision(clip.revision) ? clip.revision : 0),
        'The Clip revision changed. Review the current project before exporting.', currentEpoch)
    }
    return exportJobs.begin({
      requestId,
      projectId: binding.projectId,
      projectRevision: clip.revision,
      revisionEpoch: currentEpoch,
      editorInstanceId,
      draftWriterId: clip.draftWriterId,
      binding,
      manualWindowId: window.windowInstanceId,
      ...(loudnessTargetLufs !== undefined ? { loudnessTargetLufs } : {}),
      ...(truePeakLimitDbtp !== undefined ? { truePeakLimitDbtp } : {}),
    })
  }

  async function dispatch(req) {
    const method = (req.method || 'GET').toUpperCase()
    try {
      const { path, searchParams } = routeUrl(req.url)
      if (method === 'OPTIONS') return { status: 204, body: {} }
      if (method === 'GET' && path === '/health') return { status: 200, body: { clip: true, version: CLIP_VERSION, systemMemoryBytes: totalmem() } }
      if (method === 'GET' && path === '/projects') {
        const rawScope = searchParams.get('scope')
        if (rawScope !== null && rawScope !== 'session' && rawScope !== 'all') {
          throw ClipDomainError.invalidJson('scope must be session or all.')
        }
        const rawLimit = searchParams.get('limit')
        let limit
        if (rawLimit !== null) {
          limit = Number(rawLimit)
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw ClipDomainError.invalidJson('limit must be an integer from 1 to 100.')
          }
        }
        const sessionId = req.window?.getViewport()?.sessionId
        return { status: 200, body: store.list({ limit, sessionId, scope: rawScope ?? 'all' }) }
      }
      if (method === 'GET' && path === '/templates') {
        const includeRaw = searchParams.get('includeAssetLibrary')
        if (includeRaw !== null && includeRaw !== 'true' && includeRaw !== 'false' && includeRaw !== '1' && includeRaw !== '0') {
          throw ClipDomainError.invalidJson('includeAssetLibrary must be a boolean.')
        }
        const templates = await listClipTemplates({
          kind: searchParams.get('kind') ?? 'all',
          ...(searchParams.has('category') ? { category: searchParams.get('category') } : {}),
          ...(searchParams.has('templateId') ? { templateId: searchParams.get('templateId') } : {}),
          includeAssetLibrary: includeRaw === 'true' || includeRaw === '1',
        }, { getAssetLibrary })
        return { status: 200, body: templates }
      }
      const recipeMatch = path.match(/^\/recipes(?:\/([^/]+))?$/)
      if (recipeMatch) {
        const recipeStore = createDefaultRecipeStore({ getAssetLibrary })
        const recipeId = recipeMatch[1] === undefined ? undefined : decodeURIComponent(recipeMatch[1])
        const bodyOf = () => {
          if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) throw ClipDomainError.invalidJson('A JSON object body is required.')
          return req.body
        }
        if (method === 'GET' && recipeId === undefined) {
          const limitRaw = searchParams.get('limit')
          const limit = limitRaw === null ? undefined : Number(limitRaw)
          if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 100)) throw ClipDomainError.invalidJson('limit must be an integer from 1 to 100.')
          return { status: 200, body: await runRecipeRead(recipeStore, { action: 'list', ...(searchParams.has('query') ? { query: searchParams.get('query') } : {}), ...(limit !== undefined ? { limit } : {}) }) }
        }
        if (method === 'GET') return { status: 200, body: await runRecipeRead(recipeStore, { action: 'get', assetId: recipeId }) }
        if (method === 'POST' && recipeId === 'validate') return { status: 200, body: await runRecipeRead(recipeStore, { action: 'validate', ...bodyOf() }) }
        if (method === 'POST' && recipeId === undefined) {
          const { recipeJson, recipe, validateOnly } = bodyOf()
          const result = await runRecipeSave(recipeStore, { recipeJson, recipe, validateOnly })
          return { status: result.created ? 201 : 200, body: result }
        }
        if (method === 'PUT' && recipeId !== undefined) return { status: 200, body: await runRecipeSave(recipeStore, { ...bodyOf(), assetId: recipeId }) }
      }

      const live = path.match(LIVE_PATH)
      if (live && method === 'POST') {
        if (!req.window?.isAlive?.()) throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window is required.')
        if (!broker) throw new ClipDomainError('EDITOR_OFFLINE', 'The Clip Host is offline.')
        if (live[1] === 'consume-pending-opens') {
          const body = typeof broker.consumePendingOpens === 'function'
            ? await broker.consumePendingOpens(req.window)
            : { opens: [] }
          return { status: 200, body }
        }
        return { status: 200, body: await broker[live[1]](req.window, objectBody(req.body ?? {})) }
      }

      const mediaTransfer = path.match(MEDIA_TRANSFER_PATH)
      if (mediaTransfer && (method === 'GET' || method === 'HEAD')) {
        if (!req.window?.isAlive?.()) throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window is required.')
        if (!mediaTransfers) throw new ClipDomainError('media-resolver-unavailable', 'Host media transfer service is unavailable.')
        const sessionId = req.window.getViewport()?.sessionId
        const ticket = mediaTransfers.resolve({ token: mediaTransfer[1], sessionId })
        const resolver = getMediaResolver?.()
        if (!resolver || typeof resolver.open !== 'function') {
          throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
        }
        let stream
        try {
          stream = await resolver.open(ticket.handle, { sessionId, projectBinding: ticket.binding }, req.signal)
        } catch (error) {
          throw mapResolverError(error)
        }
        const baseHeaders = {
          'Content-Type': stream.mimeType,
          'Accept-Ranges': 'bytes',
          ETag: `"${stream.sha256}"`,
          'X-Content-SHA256': stream.sha256,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-cache',
        }
        if (etagMatches(req.headers?.['if-none-match'], stream.sha256)) {
          return { status: 304, headers: baseHeaders }
        }
        const range = parseByteRange(req.headers?.range, stream.size)
        if (range.kind === 'unsatisfiable') {
          return { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${stream.size}`, 'Content-Length': '0' } }
        }
        const length = stream.size > 0 ? range.end - range.start + 1 : 0
        const headers = {
          ...baseHeaders,
          'Content-Length': String(length),
          ...(range.kind === 'partial' ? { 'Content-Range': `bytes ${range.start}-${range.end}/${stream.size}` } : {}),
        }
        return {
          status: range.kind === 'partial' ? 206 : 200,
          headers,
          mediaStream: {
            openRange: stream.openRange,
            start: range.start,
            end: range.end,
            size: stream.size,
            sha256: stream.sha256,
            mimeType: stream.mimeType,
            method,
          },
        }
      }

      if (path === '/exports/reserve' && method === 'POST') {
        return { status: 200, body: reserveCanvasExport(req.body, req.window) }
      }
      const exportCancel = path.match(EXPORT_CANCEL_PATH)
      if (exportCancel && method === 'POST') {
        if (!exportJobs || !req.exportProof || !searchParams.has('projectId')) {
          throw ClipDomainError.pathDenied('Export upload authorization is required.')
        }
        const body = exportJobs.cancel({
          exportJobId: exportCancel[1], uploadToken: req.exportProof, projectId: assertProjectId(searchParams.get('projectId')),
        })
        return { status: 200, body }
      }
      const exportRetryCanvas = path.match(EXPORT_RETRY_CANVAS_PATH)
      if (exportRetryCanvas && method === 'POST') {
        if (!exportJobs || !req.exportProof || !searchParams.has('projectId')) {
          throw ClipDomainError.pathDenied('Export upload authorization is required.')
        }
        const projectId = assertProjectId(searchParams.get('projectId'))
        if (typeof exportJobs.verifyUploadProof !== 'function') {
          throw ClipDomainError.pathDenied('Export upload authorization is unavailable.')
        }
        exportJobs.verifyUploadProof({
          exportJobId: exportRetryCanvas[1],
          uploadToken: req.exportProof,
          projectId,
        })
        const body = await exportJobs.retryCanvas(exportRetryCanvas[1])
        return { status: 200, body }
      }
      const exportUpload = path.match(EXPORT_UPLOAD_PATH)
      if (exportUpload && method === 'POST') {
        if (!exportJobs || !req.exportUpload || !req.tempPath) throw ClipDomainError.pathDenied('Export upload authorization is required.')
        const body = await exportJobs.upload({ ...req.exportUpload, exportJobId: exportUpload[1], tempPath: req.tempPath })
        return { status: 200, body }
      }

      const mediaBytes = path.match(MEDIA_BYTES_PATH)
      if (mediaBytes && method === 'PUT') {
        const id = assertProjectId(decodeURIComponent(mediaBytes[1]))
        const mediaId = decodeURIComponent(mediaBytes[2])
        if (!isReferenceId(mediaId)) throw ClipDomainError.invalidId('invalid media id')
        if (!req.tempPath) throw ClipDomainError.invalidJson('Media bytes upload body is required.')
        let envelope
        try {
          envelope = store.load(id)
        } catch (error) {
          if (error?.code !== 'not-found') throw error
          envelope = null
        }
        const sessionId = req.window?.getViewport()?.sessionId
        let binding = envelope?.binding
        if (!envelope && typeof req.headers?.[MEDIA_BINDING_HEADER] === 'string' && req.headers[MEDIA_BINDING_HEADER]) {
          let parsed
          try {
            parsed = JSON.parse(req.headers[MEDIA_BINDING_HEADER])
          } catch {
            throw ClipDomainError.invalidJson('Invalid x-clip-media-binding header.')
          }
          binding = parsed && typeof parsed === 'object' ? { ...parsed, projectId: id } : undefined
        }
        const workflow = binding ? getWorkflow(binding, sessionId).workflow : undefined
        const rawNameHeader = req.headers?.[MEDIA_NAME_HEADER]
        const fileName = typeof rawNameHeader === 'string' && rawNameHeader
          ? (/%(?![0-9A-Fa-f]{2})/.test(rawNameHeader) ? rawNameHeader : decodeURIComponent(rawNameHeader))
          : undefined
        const claimedMimeType = typeof req.headers?.[MEDIA_MIME_HEADER] === 'string' ? req.headers[MEDIA_MIME_HEADER] : undefined
        const purpose = typeof req.headers?.[MEDIA_PURPOSE_HEADER] === 'string' ? req.headers[MEDIA_PURPOSE_HEADER].trim().toLowerCase() : undefined
        const staged = await inspectStagedMedia({ paths, tempPath: req.tempPath, fileName, claimedMimeType, purpose, signal: req.signal })
        if (binding && typeof workflow?.ingestClipMedia === 'function') {
          const ingested = await workflow.ingestClipMedia(
            binding,
            { tempPath: staged.stagedPath, fileName: staged.fileName, mimeType: staged.mimeType, sha256: staged.sha256 },
            sessionId,
            req.signal,
          )
          if (ingested) {
            return {
              status: 200,
              body: {
                handle: ingested.handle,
                sha256: ingested.sha256,
                size: ingested.size || staged.size,
                mimeType: ingested.mimeType,
                url: ingested.url,
              },
            }
          }
        }
        const vaulted = await persistToClipVault({ paths, ...staged, signal: req.signal })
        return { status: 200, body: vaulted }
      }
      if (mediaBytes && (method === 'GET' || method === 'HEAD')) {
        const id = assertProjectId(decodeURIComponent(mediaBytes[1]))
        const mediaId = decodeURIComponent(mediaBytes[2])
        const sessionId = req.window?.getViewport()?.sessionId
        const { stream } = await resolveProjectMediaStream(
          { store, getMediaResolver, getWorkflowClip },
          { projectId: id, mediaId, sessionId, signal: req.signal },
        )
        const baseHeaders = {
          'Content-Type': stream.mimeType,
          'Accept-Ranges': 'bytes',
          ETag: `"${stream.sha256}"`,
          'X-Content-SHA256': stream.sha256,
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "sandbox; default-src 'none'",
          'Cross-Origin-Resource-Policy': 'same-origin',
          'Cache-Control': 'private, no-cache',
        }
        if (etagMatches(req.headers?.['if-none-match'], stream.sha256)) {
          return { status: 304, headers: baseHeaders }
        }
        const range = parseByteRange(req.headers?.range, stream.size)
        if (range.kind === 'unsatisfiable') {
          return { status: 416, headers: { ...baseHeaders, 'Content-Range': `bytes */${stream.size}`, 'Content-Length': '0' } }
        }
        const length = stream.size > 0 ? range.end - range.start + 1 : 0
        const headers = {
          ...baseHeaders,
          'Content-Length': String(length),
          ...(range.kind === 'partial' ? { 'Content-Range': `bytes ${range.start}-${range.end}/${stream.size}` } : {}),
        }
        return {
          status: range.kind === 'partial' ? 206 : 200,
          headers,
          mediaStream: {
            openRange: stream.openRange,
            start: range.start,
            end: range.end,
            size: stream.size,
            sha256: stream.sha256,
            mimeType: stream.mimeType,
            method,
          },
        }
      }

      const mediaProxy = path.match(MEDIA_PROXY_PATH)
      if (mediaProxy && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(mediaProxy[1]))
        const mediaId = decodeURIComponent(mediaProxy[2])
        if (!isReferenceId(mediaId)) throw ClipDomainError.invalidId('invalid media id')
        const body = req.body === undefined ? {} : objectBody(req.body)
        if (body.path !== undefined || body.sourceUrl !== undefined) {
          throw ClipDomainError.pathDenied('HTTP proxy endpoint does not accept raw local paths or URLs.')
        }
        const preset = normalizeProxyPreset(body.preset ?? searchParams.get('preset'))
        const force = body.force === true || searchParams.get('force') === '1' || searchParams.get('force') === 'true'
        const cacheOnly = body.cacheOnly === true || searchParams.get('cacheOnly') === '1' || searchParams.get('cacheOnly') === 'true'
        const sessionId = req.window?.getViewport()?.sessionId
        const resolved = await resolveAuthorizedMediaFile(
          { projectId: id, mediaId },
          {
            store,
            paths,
            sessionId,
            getMediaResolver,
            getWorkflowClip,
            getAssetLibrary,
            getInspirationLibrary,
            getProductsLibrary,
            getMotionService: getMotion,
            signal: req.signal,
          },
        )
        try {
          if (!String(resolved.mimeType || '').trim().toLowerCase().startsWith('video/')) {
            throw new ClipDomainError('unsupported-media', 'Only video files can generate preview proxies.')
          }
          const artifact = await getProxyService().transcodeProxy({
            sourcePath: resolved.filePath,
            sourceSha256: resolved.sha256,
            preset,
            force,
            cacheOnly,
            signal: req.signal,
          })
          return buildProxyStreamResponse(artifact, method)
        } finally {
          await resolved.cleanup()
        }
      }

      if (path === '/media/proxy/capabilities' && method === 'GET') {
        return {
          status: 200,
          body: await probeProxyCapabilities({
            bin: mediaFfmpeg?.bin,
            runChild: mediaFfmpeg?.runChild,
            signal: req.signal,
          }),
        }
      }

      if (path === '/media/proxy' && method === 'POST') {
        if (!req.tempPath) throw ClipDomainError.invalidJson('Video upload body is required for proxy transcoding.')
        const preset = normalizeProxyPreset(searchParams.get('preset'))
        const force = searchParams.get('force') === '1' || searchParams.get('force') === 'true'
        const rawNameHeader = req.headers?.[MEDIA_NAME_HEADER]
        const fileName = typeof rawNameHeader === 'string' && rawNameHeader
          ? (/%(?![0-9A-Fa-f]{2})/.test(rawNameHeader) ? rawNameHeader : decodeURIComponent(rawNameHeader))
          : undefined
        const claimedMimeType = typeof req.headers?.[MEDIA_MIME_HEADER] === 'string' ? req.headers[MEDIA_MIME_HEADER] : undefined
        const staged = await inspectStagedMedia({ paths, tempPath: req.tempPath, fileName, claimedMimeType, purpose: 'video-proxy', signal: req.signal })
        if (!String(staged.mimeType || '').trim().toLowerCase().startsWith('video/')) {
          throw new ClipDomainError('unsupported-media', 'Only video files can generate preview proxies.')
        }
        const artifact = await getProxyService().transcodeProxy({
          sourcePath: staged.stagedPath,
          sourceSha256: staged.sha256,
          preset,
          force,
          signal: req.signal,
        })
        return buildProxyStreamResponse(artifact, method)
      }

      const mediaReconcile = path.match(MEDIA_RECONCILE_PATH)
      if (mediaReconcile && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(mediaReconcile[1]))
        const sessionId = req.window?.getViewport()?.sessionId
        const body = await reconcileProjectMedia(
          { store, getMediaResolver, getWorkflowClip },
          { projectId: id, ...objectBody(req.body), sessionId, signal: req.signal },
        )
        return { status: 200, body }
      }

      if (path === '/media/index' && method === 'POST') {
        const body = objectBody(req.body)
        const sessionId = req.window?.getViewport()?.sessionId
        if (body.path !== undefined || body.sourceUrl !== undefined) {
          throw ClipDomainError.pathDenied('HTTP media index endpoint requires inspirationId, productId, libraryAssetId, projectAssetId, canvasNodeId, motionClipId, or projectId + mediaId.')
        }
        validateMediaIndexOptions({
          sceneThreshold: body.sceneThreshold,
          maxSceneCuts: body.maxSceneCuts,
          force: body.force,
        })
        const resolved = await resolveAuthorizedMediaFile(body, {
          store,
          paths,
          sessionId,
          getMediaResolver,
          getWorkflowClip,
          getAssetLibrary,
          getInspirationLibrary,
          getProductsLibrary,
          getMotionService: getMotion,
          signal: req.signal,
        })
        try {
          const indexed = await indexMediaFile({
            paths,
            indexStore,
            filePath: resolved.filePath,
            sha256: resolved.sha256,
            mimeType: resolved.mimeType,
            displayName: resolved.displayName,
            sceneThreshold: body.sceneThreshold,
            maxSceneCuts: body.maxSceneCuts,
            force: body.force,
            signal: req.signal,
            bin: mediaFfmpeg?.bin,
            runChild: mediaFfmpeg?.runChild,
          })
          const note = await notesStore.get(resolved.sha256)
          const visualNote = compactNoteProjection(note)
          return {
            status: 200,
            body: {
              ...indexed,
              ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
              ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
              ...(visualNote ? { visualNote } : {}),
            },
          }
        } finally {
          await resolved.cleanup()
        }
      }

      if (path === '/media/contact-sheet' && method === 'POST') {
        const body = objectBody(req.body)
        const sessionId = req.window?.getViewport()?.sessionId
        if (body.path !== undefined || body.sourceUrl !== undefined) {
          throw ClipDomainError.pathDenied('HTTP contact-sheet endpoint requires inspirationId, productId, libraryAssetId, projectAssetId, canvasNodeId, motionClipId, or projectId + mediaId.')
        }
        validateContactSheetOptions({
          times: body.times,
          fromSec: body.fromSec,
          toSec: body.toSec,
          count: body.count,
          columns: body.columns,
          tileWidth: body.tileWidth,
          timestamps: body.timestamps,
        })
        const resolved = await resolveAuthorizedMediaFile(body, {
          store,
          paths,
          sessionId,
          getMediaResolver,
          getWorkflowClip,
          getAssetLibrary,
          getInspirationLibrary,
          getProductsLibrary,
          getMotionService: getMotion,
          signal: req.signal,
        })
        try {
          const sheet = await generateMediaContactSheet({
            paths,
            filePath: resolved.filePath,
            sha256: resolved.sha256,
            mimeType: resolved.mimeType,
            displayName: resolved.displayName,
            times: body.times,
            fromSec: body.fromSec,
            toSec: body.toSec,
            count: body.count,
            columns: body.columns,
            tileWidth: body.tileWidth,
            timestamps: body.timestamps,
            signal: req.signal,
            bin: mediaFfmpeg?.bin,
            runChild: mediaFfmpeg?.runChild,
          })
          const note = await notesStore.get(resolved.sha256)
          const visualNote = compactNoteProjection(note, { includeShots: true })
          const cachedIndex = indexStore?.get ? await indexStore.get(resolved.sha256) : null
          const mediaIndex = compactMediaIndexSummary(cachedIndex)
          return {
            status: 200,
            body: {
              ...sheet,
              ...(resolved.projectId ? { projectId: resolved.projectId } : {}),
              ...(resolved.mediaId ? { mediaId: resolved.mediaId } : {}),
              ...(visualNote ? { visualNote } : {}),
              ...(mediaIndex ? { mediaIndex } : {}),
            },
          }
        } finally {
          await resolved.cleanup()
        }
      }

      if (path === '/media/notes' && method === 'GET') {
        const limitRaw = searchParams.get('limit')
        const limit = limitRaw === null ? undefined : Number(limitRaw)
        return {
          status: 200,
          body: await notesStore.list({
            ...(searchParams.has('query') ? { query: searchParams.get('query') } : {}),
            ...(searchParams.has('tag') ? { tag: searchParams.get('tag') } : {}),
            ...(limit !== undefined ? { limit } : {}),
          }),
        }
      }

      if (path === '/media/notes/resolve' && method === 'POST') {
        const body = objectBody(req.body)
        if (body.path !== undefined || body.sourceUrl !== undefined) {
          throw ClipDomainError.pathDenied('HTTP note digest resolver requires a managed media handle or projectId + mediaId.')
        }
        const sessionId = req.window?.getViewport()?.sessionId
        const resolved = await resolveAuthorizedMediaDigest(body, {
          store,
          sessionId,
          getMediaResolver,
          getWorkflowClip,
          getAssetLibrary,
          getInspirationLibrary,
          getProductsLibrary,
          getMotionService: getMotion,
          signal: req.signal,
        })
        const note = await notesStore.get(resolved.sha256)
        return {
          status: 200,
          body: note ? { ...resolved, found: true, note } : { ...resolved, found: false },
        }
      }

      const mediaNoteMatch = path.match(MEDIA_NOTES_SHA_PATH)
      if (mediaNoteMatch) {
        const digest = decodeURIComponent(mediaNoteMatch[1])
        if (method === 'GET') {
          const note = await notesStore.get(digest)
          if (!note) throw new ClipDomainError('note-not-found', `Visual note not found for digest: ${digest}`)
          return { status: 200, body: { found: true, note } }
        }
        if (method === 'PUT') {
          const body = objectBody(req.body)
          const note = await notesStore.set(digest, body)
          return { status: 200, body: { saved: true, note } }
        }
        if (method === 'DELETE') {
          return { status: 200, body: await notesStore.delete(digest) }
        }
      }

      const searchRoute = path.match(/^\/projects\/([^/]+)\/search$/)
      if (searchRoute && method === 'GET') {
        const id = assertProjectId(decodeURIComponent(searchRoute[1]))
        const qParam = searchParams.get('q')
        const queryParam = searchParams.get('query')
        const rawQuery = (qParam && qParam.trim() ? qParam : queryParam) ?? ''
        const trimmed = rawQuery.trim()
        if (!trimmed) {
          throw ClipDomainError.invalidJson('q query parameter is required.')
        }
        if (trimmed.length > 160) {
          throw ClipDomainError.invalidJson('q must be at most 160 characters.')
        }
        const limitRaw = searchParams.get('limit')
        let limit
        if (limitRaw !== null) {
          limit = Number(limitRaw)
          if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
            throw ClipDomainError.invalidJson('limit must be an integer between 1 and 100.')
          }
        }
        const sessionId = req.window?.getViewport()?.sessionId
        const loaded = loadProjectForRoute(id, sessionId)
        return {
          status: 200,
          body: await searchProjectMedia({
            project: loaded.project,
            query: trimmed,
            ...(limit !== undefined ? { limit } : {}),
            notesStore,
            indexStore,
          }),
        }
      }

      const indexAllRoute = path.match(PROJECT_MEDIA_INDEX_ALL_PATH)
      if (indexAllRoute && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(indexAllRoute[1]))
        const sessionId = req.window?.getViewport()?.sessionId
        const body = req.body === undefined ? {} : objectBody(req.body)
        if (body.path !== undefined || body.sourceUrl !== undefined) {
          throw ClipDomainError.pathDenied('HTTP project media indexing does not accept raw local paths or URLs.')
        }
        const allowedIndexKeys = new Set(['sceneThreshold', 'maxSceneCuts', 'force', 'limit'])
        for (const key of Object.keys(body)) {
          if (!allowedIndexKeys.has(key)) throw ClipDomainError.invalidJson(`Unknown field in media index-all request: ${key}`)
        }
        const loaded = loadProjectForRoute(id, sessionId)
        return {
          status: 200,
          body: await indexProjectMedia({
            project: loaded.project,
            paths,
            indexStore,
            sceneThreshold: body.sceneThreshold,
            maxSceneCuts: body.maxSceneCuts,
            force: body.force,
            ...(body.limit !== undefined ? { limit: body.limit } : {}),
            signal: req.signal,
            bin: mediaFfmpeg?.bin,
            runChild: mediaFfmpeg?.runChild,
            resolveMedia: (media) => resolveAuthorizedMediaFile(
              { projectId: loaded.projectId, mediaId: media.id },
              {
                store,
                paths,
                sessionId,
                getMediaResolver,
                getWorkflowClip,
                getAssetLibrary,
                getInspirationLibrary,
                getProductsLibrary,
                getMotionService: getMotion,
                signal: req.signal,
              },
            ),
          }),
        }
      }

      const planRoute = path.match(PROJECT_PLAN_PATH)
      if (planRoute && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(planRoute[1]))
        const sessionId = req.window?.getViewport()?.sessionId
        const body = req.body === undefined ? {} : objectBody(req.body)
        const allowedPlanKeys = new Set(['style', 'targetDurationSec', 'aspectRatio', 'beats', 'maxClips', 'targetLufs'])
        for (const key of Object.keys(body)) {
          if (!allowedPlanKeys.has(key)) throw ClipDomainError.invalidJson(`Unknown field in plan request: ${key}`)
        }
        const planOptions = validatePlanOptions(body)
        const loaded = loadProjectForRoute(id, sessionId)
        return {
          status: 200,
          body: await buildRoughCutPlan({
            project: loaded.project,
            ...planOptions,
            notesStore,
            indexStore,
          }),
        }
      }

      const improveRoute = path.match(PROJECT_IMPROVE_PATH)
      if (improveRoute && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(improveRoute[1]))
        const sessionId = req.window?.getViewport()?.sessionId
        const body = req.body === undefined ? {} : objectBody(req.body)
        const allowedImproveKeys = new Set(['targetLufs', 'maxStaticShotSec', 'minPauseSec', 'keepPauseSec', 'focus'])
        for (const key of Object.keys(body)) {
          if (!allowedImproveKeys.has(key)) throw ClipDomainError.invalidJson(`Unknown field in improve request: ${key}`)
        }
        const improveOptions = validateImproveOptions(body)
        const loaded = loadProjectForRoute(id, sessionId)
        return {
          status: 200,
          body: await buildTimelineImprovements({
            project: loaded.project,
            revision: loaded.revision,
            ...improveOptions,
            notesStore,
            indexStore,
          }),
        }
      }

      const transcriptRoute = path.match(/^\/projects\/([^/]+)\/transcript$/)
      if (transcriptRoute && method === 'GET') {
        const id = assertProjectId(decodeURIComponent(transcriptRoute[1]))
        const parseOptNumber = (key) => {
          if (!searchParams.has(key)) return undefined
          const raw = searchParams.get(key)
          if (raw === null || !raw.trim()) throw ClipDomainError.invalidJson(`${key} must be a finite number.`)
          const value = Number(raw)
          if (!Number.isFinite(value)) throw ClipDomainError.invalidJson(`${key} must be a finite number.`)
          return value
        }
        const loaded = store.load(id)
        const fillers = searchParams.has('fillerPhrases') ? searchParams.getAll('fillerPhrases') : undefined
        const analysis = analyzeProjectTranscript(loaded.project, {
          ...(searchParams.has('captionTrackId') ? { captionTrackId: searchParams.get('captionTrackId') } : {}),
          minPauseSec: parseOptNumber('minPauseSec'),
          keepPauseSec: parseOptNumber('keepPauseSec'),
          ...(fillers !== undefined ? { fillerPhrases: fillers } : {}),
          ...(searchParams.has('query') ? { query: searchParams.get('query') } : {}),
        })
        return {
          status: 200,
          body: {
            projectId: id,
            revision: loaded.revision,
            revisionEpoch: 0,
            mode: 'transcript',
            durationSec: loaded.project.timeline.duration,
            ...analysis,
          },
        }
      }

      const exportRecipeRoute = path.match(/^\/projects\/([^/]+)\/export-recipe$/)
      if (exportRecipeRoute && method === 'POST') {
        const id = assertProjectId(decodeURIComponent(exportRecipeRoute[1]))
        const body = objectBody(req.body ?? {})
        const recipeStore = createDefaultRecipeStore({ getAssetLibrary })
        const result = await runRecipeExportFromProject(
          { store, recipeStore, getKnownTemplateIds: builtinTemplateIds() },
          { ...body, projectId: id },
        )
        return { status: result.created ? 201 : 200, body: result }
      }

      if (path === '/recipe-batches') {
        if (method === 'GET') {
          const limitRaw = searchParams.get('limit')
          const limit = limitRaw === null ? undefined : Number(limitRaw)
          if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 100)) {
            throw ClipDomainError.invalidJson('limit must be an integer from 1 to 100.')
          }
          return {
            status: 200,
            body: await runRecipeBatch(getRecipeBatch(), {
              action: 'list',
              ...(searchParams.has('recipeAssetId') ? { recipeAssetId: searchParams.get('recipeAssetId') } : {}),
              ...(limit !== undefined ? { limit } : {}),
            }),
          }
        }
        if (method === 'POST') {
          const body = objectBody(req.body)
          const result = await runRecipeBatch(getRecipeBatch(), {
            action: 'create',
            recipeAssetId: body.recipeAssetId,
            productIds: body.productIds,
            projectNamePrefix: body.projectNamePrefix,
            wait: body.wait === true,
          })
          return { status: 201, body: result }
        }
      }

      const recipeBatchMatch = path.match(/^\/recipe-batches\/([^/]+)(?:\/(cancel|retry))?$/)
      if (recipeBatchMatch) {
        const batchId = decodeURIComponent(recipeBatchMatch[1])
        const action = recipeBatchMatch[2]
        if (!action && method === 'GET') {
          return { status: 200, body: await runRecipeBatch(getRecipeBatch(), { action: 'get', batchId }) }
        }
        if (action === 'cancel' && method === 'POST') {
          return { status: 200, body: await runRecipeBatch(getRecipeBatch(), { action: 'cancel', batchId }) }
        }
        if (action === 'retry' && method === 'POST') {
          const body = req.body === undefined ? {} : objectBody(req.body)
          return {
            status: 200,
            body: await runRecipeBatch(getRecipeBatch(), {
              action: 'retry',
              batchId,
              productIds: body.productIds,
              wait: body.wait === true,
            }),
          }
        }
      }

      if (path === '/motion-clips' && method === 'GET') {
        const limitRaw = searchParams.get('limit')
        const limit = limitRaw === null ? undefined : Number(limitRaw)
        if (limit !== undefined && !(Number.isInteger(limit) && limit >= 1 && limit <= 100)) {
          throw ClipDomainError.invalidJson('limit must be an integer from 1 to 100.')
        }
        return {
          status: 200,
          body: await runMotionClipAction(getMotion(), { action: 'list', ...(limit !== undefined ? { limit } : {}) }),
        }
      }

      if (path === '/motion-clips/render' && method === 'POST') {
        const body = objectBody(req.body)
        const sessionId = req.window?.getViewport()?.sessionId
        const result = await runMotionClipAction(
          getMotion(),
          { ...body, action: 'render' },
          { sessionId, signal: req.signal },
        )
        return { status: body.motionClipId !== undefined ? 200 : 201, body: result }
      }

      const motionPreview = path.match(MOTION_PREVIEW_PATH)
      if (motionPreview && (method === 'GET' || method === 'HEAD')) {
        const id = decodeURIComponent(motionPreview[1])
        const frameKey = motionPreview[2]
        const data = await getMotion().readPreviewFrame(id, frameKey)
        return {
          status: 200,
          binary: data.buffer,
          headers: {
            'Content-Type': 'image/png',
            'Content-Length': String(data.buffer.length),
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'no-store',
          },
        }
      }

      const motionClip = path.match(MOTION_CLIP_PATH)
      if (motionClip) {
        const id = decodeURIComponent(motionClip[1])
        if (method === 'GET') {
          return { status: 200, body: await runMotionClipAction(getMotion(), { action: 'get', motionClipId: id }) }
        }
        if (method === 'DELETE') {
          return { status: 200, body: await runMotionClipAction(getMotion(), { action: 'delete', motionClipId: id }) }
        }
      }

      const project = path.match(/^\/projects\/([^/]+)(?:\/(save-export|materialize))?$/)
      if (project) {
        const id = assertProjectId(decodeURIComponent(project[1]))
        const action = project[2]
        const sessionId = req.window?.getViewport()?.sessionId
        if (!action && method === 'GET') return { status: 200, body: store.load(id) }
        if (!action && method === 'PUT') return { status: 200, body: saveProject(id, req.body, sessionId) }
        if (action === 'materialize' && method === 'POST') return { status: 200, body: materializeProject(id, req.body, sessionId) }
        if (action === 'save-export' && method === 'POST') {
          const dest = exportMp4Path(paths, id)
          const bytes = persistExportBytes(req.body, paths, fs, dest, req.tempPath)
          return { status: 200, body: { id, saved: true, path: dest, bytes, revision: exportFileRevision(dest, fs) } }
        }
      }
      return { status: 404, body: { error: 'not-found', message: 'Unknown Clip route.' } }
    } catch (error) {
      return errorResponse(error)
    }
  }

  function authorizeExportUpload(exportJobId, uploadToken, projectId) {
    if (!exportJobs?.authorizeUpload || !projectId || typeof uploadToken !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(uploadToken)) {
      throw ClipDomainError.pathDenied('Export upload authorization is invalid or expired.')
    }
    exportJobs.authorizeUpload({ exportJobId, uploadToken, projectId: assertProjectId(projectId) })
    return { uploadToken, projectId }
  }

  async function checkProxyUploadPreconditions(searchParams, signal) {
    normalizeProxyPreset(searchParams.get('preset'))
    const caps = await probeProxyCapabilities({
      bin: mediaFfmpeg?.bin,
      runChild: mediaFfmpeg?.runChild,
      signal,
    })
    if (!caps.available) {
      throw new ClipDomainError(
        'ffmpeg-missing',
        'Local FFmpeg is unavailable to generate preview proxies.',
        caps.runtimeHint ? { runtimeHint: caps.runtimeHint } : undefined,
      )
    }
  }

  return { dispatch, paths, authorizeExportUpload, checkProxyUploadPreconditions }
}

export function registerClipRoutes(webServer, dispatcher, deps = {}) {
  const paths = deps.paths ?? dispatcher.paths
  const fs = deps.fs ?? DEFAULT_FS
  return webServer.register({
    kind: 'prefix',
    path: CLIP_API_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      let tempPath
      const abort = new AbortController()
      const onClose = () => { if (!res.writableEnded) abort.abort() }
      res.on?.('close', onClose)
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        const method = (req.method || 'GET').toUpperCase()
        const { path, searchParams } = routeUrl(req.url)
        const window = deps.getHubEvents?.()?.authorizeWindow?.(req)
        if (path.startsWith('/live/') && !window?.isAlive?.()) {
          throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window is required.')
        }
        const versioned = method === 'POST' && path.match(EXPORT_UPLOAD_PATH)
        const mediaUpload = method === 'PUT' && MEDIA_BYTES_PATH.test(path)
        const proxyUpload = method === 'POST' && path === '/media/proxy'
        let exportUpload
        if (versioned) {
          if (!hasRawExportContent(req)) {
            return sendJson(res, 415, { error: 'invalid-export-media', message: 'Upload the MP4 as application/octet-stream.' })
          }
          exportUpload = dispatcher.authorizeExportUpload(versioned[1], req.headers?.[EXPORT_UPLOAD_PROOF_HEADER], searchParams.get('projectId'))
        }
        if ((mediaUpload || proxyUpload) && !hasRawExportContent(req)) {
          return sendJson(res, 415, { error: 'unsupported-media', message: 'Upload media bytes as application/octet-stream.' })
        }
        if (proxyUpload) {
          if (typeof dispatcher.checkProxyUploadPreconditions === 'function') {
            await dispatcher.checkProxyUploadPreconditions(searchParams, abort.signal)
          } else {
            normalizeProxyPreset(searchParams.get('preset'))
          }
        }
        const isImageMediaUpload = mediaUpload && (
          String(req.headers?.[MEDIA_PURPOSE_HEADER] || '').trim().toLowerCase() === 'background-image'
          || /^image\//i.test(String(req.headers?.[MEDIA_MIME_HEADER] || '').trim())
        )
        if (versioned || mediaUpload || proxyUpload || (method === 'POST' && hasRawExportContent(req) && SAVE_EXPORT_PATH.test(path))) {
          tempPath = await writeRawUpload(req, paths.tmpDir, fs, isImageMediaUpload ? { maxBytes: MAX_IMAGE_UPLOAD_BYTES } : undefined)
        }
        const wantsBody = !tempPath && (method === 'POST' || method === 'PUT')
        const bodyMaxBytes = path === '/live/receipt'
          ? MAX_RECEIPT_BYTES
          : path === '/motion-clips/render'
            ? MAX_MOTION_RENDER_BYTES
            : undefined
        const body = wantsBody ? await readJsonBody(req, bodyMaxBytes ? { maxBytes: bodyMaxBytes } : {}) : undefined
        if (wantsBody && body === null) throw ClipDomainError.invalidJson()
        const result = await dispatcher.dispatch({
          method, url: req.url, body, window, tempPath, exportUpload,
          headers: req.headers, signal: abort.signal,
          exportProof: req.headers?.[EXPORT_UPLOAD_PROOF_HEADER],
        })
        if (result.binary !== undefined) {
          res.writeHead(result.status, result.headers)
          if (method === 'HEAD') res.end()
          else res.end(result.binary)
          return
        }
        if (result.mediaStream) {
          res.writeHead(result.status, result.headers)
          if (method === 'HEAD') {
            res.end()
            return
          }
          for await (const chunk of result.mediaStream.openRange(result.mediaStream.start, result.mediaStream.end, abort.signal)) {
            if (abort.signal.aborted) break
            if (!res.write(chunk)) await once(res, 'drain')
          }
          if (!res.writableEnded) res.end()
          return
        }
        if ((result.status === 304 || result.status === 416) && result.headers) {
          res.writeHead(result.status, result.headers)
          res.end()
          return
        }
        sendJson(res, result.status, result.body)
      } catch (error) {
        if (res.headersSent) {
          res.destroy?.()
          return
        }
        const result = errorResponse(error)
        sendJson(res, result.status, result.body)
      } finally {
        res.off?.('close', onClose)
        if (tempPath) fs.rmSync(tempPath, { force: true })
      }
    },
  })
}

export function clipStorageHint(paths) {
  return dirname(paths.dir)
}
