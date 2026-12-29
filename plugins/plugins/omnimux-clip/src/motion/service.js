/**
 * Persistent versioned L2 code-motion clip service.
 *
 * Orchestrates validation -> read-only asset streaming -> air-gapped headless render
 * -> clip-vault content-addressed persistence -> atomic versioned ledger (`meta.json`).
 */
import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { atomicWriteFile } from '../../lib/host-kit.js'
import { ClipDomainError } from '../errors.js'
import { inspectStagedMedia, persistToClipVault, vaultBlobPath } from '../media/clipVault.js'
import { assertInsideClipRoot, assertMotionClipId, motionClipDir, motionLedgerPath } from '../paths.js'
import { resolveFfmpegBinAsync } from './ffmpegPipe.js'
import { locateChromiumBrowserAsync, renderHeadlessMotionClip } from './headlessRenderer.js'
import { validateMotionRenderInput } from './sceneValidator.js'

const MAX_RENDER_CONCURRENT = 1
const MAX_TOTAL_SCENE_ASSET_BYTES = 32 * 1024 * 1024
const MAX_SINGLE_ASSET_BYTES = 16 * 1024 * 1024
const MAX_VERSION_HISTORY = 20
const ASSET_NAME_MAX = 40
const VALID_PREVIEW_FRAMES = new Set(['0', 'mid', 'end'])

function formatMotionAssetName(specName, motionClipId, uniqueSuffix = '') {
  const safeBase = String(specName || 'Motion Clip')
    .replace(/[\u0000-\u001f/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim() || 'Motion Clip'
  let suffix = ` (${motionClipId}${uniqueSuffix})`
  if (suffix.length >= ASSET_NAME_MAX) {
    suffix = ` (${motionClipId.slice(-12)}${uniqueSuffix})`.slice(0, ASSET_NAME_MAX - 1)
  }
  const maxBase = Math.max(1, ASSET_NAME_MAX - suffix.length)
  const trimmedBase = safeBase.slice(0, maxBase).trim() || 'Clip'
  return `${trimmedBase}${suffix}`
    .replace(/[\u0000-\u001f/]+/g, ' ')
    .trim()
    .slice(0, ASSET_NAME_MAX)
}

function mapAssetLibrarySaveError(err) {
  if (err instanceof ClipDomainError) return err
  const code = String(err?.code ?? '')
  if (code === 'name-invalid' || code === 'name-required') {
    return new ClipDomainError('motion-invalid-scene', String(err?.message || 'Invalid asset display name for motion clip.'))
  }
  if (code === 'name-conflict') {
    return new ClipDomainError('motion-version-conflict', String(err?.message || 'Asset library display name already exists.'))
  }
  return new ClipDomainError(
    'asset-library-unavailable',
    `Asset library save failed: ${String(err?.code ?? err?.message ?? 'unknown').slice(0, 96)}`,
  )
}

function mapAssetResolutionError(error, alias) {
  if (error instanceof ClipDomainError) return error
  const code = String(error?.code ?? '')
  if (code === 'access-denied' || code === 'outside-project-boundary' || code === 'path-denied') {
    return ClipDomainError.pathDenied(`Access denied or unavailable for motion scene asset "${alias}".`)
  }
  if (code === 'needs-provider' || code === 'asset-library-unavailable') {
    return new ClipDomainError('media-resolver-unavailable', `Required Host media provider is unavailable for "${alias}".`)
  }
  if (code === 'invalid-media-handle') {
    return new ClipDomainError('motion-invalid-scene', `Invalid media handle for motion scene asset "${alias}".`)
  }
  if (code === 'ENOENT' || code === 'not-found' || code === 'asset-not-found' || code === 'file-not-found' || code === 'media-missing') {
    return ClipDomainError.mediaMissing(`Motion scene asset "${alias}" was not found.`)
  }
  return new ClipDomainError(
    'media-resolver-unavailable',
    `Failed to resolve motion scene asset "${alias}": ${String(code || error?.message || 'unknown').slice(0, 96)}`,
  )
}

function createSemaphore(limit) {
  let active = 0
  const waiters = []
  return async function acquire(signal) {
    if (signal?.aborted) {
      throw new ClipDomainError('motion-canceled', 'Motion rendering was canceled before acquiring render slot.')
    }
    if (active >= limit) {
      await new Promise((resolveWait, rejectWait) => {
        const onAbort = () => {
          const idx = waiters.indexOf(entry)
          if (idx >= 0) waiters.splice(idx, 1)
          rejectWait(new ClipDomainError('motion-canceled', 'Motion rendering canceled while queued.'))
        }
        const entry = {
          wake: () => {
            signal?.removeEventListener?.('abort', onAbort)
            resolveWait()
          },
        }
        waiters.push(entry)
        signal?.addEventListener?.('abort', onAbort, { once: true })
      })
    }
    active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      active = Math.max(0, active - 1)
      const next = waiters.shift()
      if (next) next.wake()
    }
  }
}

async function writeAtomicFile(filePath, data, mode = 0o600) {
  await atomicWriteFile(filePath, data, { mode, fsync: false })
}

function previewUrlMap(motionClipId, version) {
  return {
    start: `/omnimux-clip/api/motion-clips/${motionClipId}/preview/0?v=${version}`,
    mid: `/omnimux-clip/api/motion-clips/${motionClipId}/preview/mid?v=${version}`,
    end: `/omnimux-clip/api/motion-clips/${motionClipId}/preview/end?v=${version}`,
  }
}

function toPublicSummary(meta) {
  return {
    motionClipId: meta.motionClipId,
    name: meta.name,
    version: meta.version,
    width: meta.width,
    height: meta.height,
    fps: meta.fps,
    durationSec: meta.durationSec,
    totalFrames: meta.totalFrames,
    webgl: meta.webgl === true,
    sha256: meta.sha256,
    size: meta.size,
    mimeType: meta.mimeType || 'video/mp4',
    vaultHandle: meta.vaultHandle,
    blockedRequests: meta.blockedRequests ?? 0,
    previewFrames: previewUrlMap(meta.motionClipId, meta.version),
    ...(meta.assetId ? { assetId: meta.assetId } : {}),
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
  }
}

function combineSignals(a, b) {
  const signals = [a, b].filter(Boolean)
  if (signals.length === 0) return { signal: null, cleanup: () => {} }
  const controller = new AbortController()
  const cleanups = []
  for (const sig of signals) {
    if (sig.aborted) {
      controller.abort(sig.reason)
      break
    }
    const onAbort = () => controller.abort(sig.reason)
    sig.addEventListener?.('abort', onAbort, { once: true })
    cleanups.push(() => sig.removeEventListener?.('abort', onAbort))
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      for (const fn of cleanups) fn()
    },
  }
}

async function resolveSceneAssets({ assets, getMediaResolver, getAssetLibrary, getWorkflowClip, sessionId, signal }) {
  if (!Array.isArray(assets) || assets.length === 0) return []
  const resolver = getMediaResolver?.()
  if (!resolver || typeof resolver.stat !== 'function' || typeof resolver.open !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable for motion scene assets.')
  }

  let totalBytes = 0
  const resolved = []
  for (const entry of assets) {
    let handle
    if (entry.kind === 'ref') {
      if (typeof resolver.resolveReference !== 'function') {
        throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver does not support virtual references.')
      }
      const refRes = await resolver.resolveReference(entry.ref, { sessionId }, signal)
      if (!refRes?.ok || !refRes.handle) {
        throw ClipDomainError.pathDenied(`Access denied or unavailable for motion scene asset "${entry.alias}".`)
      }
      handle = refRes.handle
    } else if (entry.kind === 'product-media') {
      if (entry.productMediaId) {
        handle = { v: 1, scope: 'product-media', productId: entry.productId, mediaId: entry.productMediaId }
      } else if (typeof resolver.resolveReference === 'function') {
        const refRes = await resolver.resolveReference(`@product/${entry.productId}`, { sessionId }, signal)
        if (!refRes?.ok || !refRes.handle) {
          throw ClipDomainError.mediaMissing(`Product media not found for motion scene asset "${entry.alias}".`)
        }
        handle = refRes.handle
      } else {
        throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable for product references.')
      }
    } else if (entry.kind === 'inspiration-media') {
      handle = { v: 1, scope: 'inspiration-media', inspirationId: entry.inspirationId, mediaKey: entry.mediaKey ?? 'video' }
    } else if (entry.kind === 'canvas-node') {
      handle = { v: 1, scope: 'canvas-node', workspaceId: entry.workspaceId, nodeId: entry.nodeId, outputIndex: entry.outputIndex ?? 0 }
    } else if (entry.kind === 'library-file') {
      let fileId = entry.fileId
      if (!fileId) {
        const assetLibrary = getAssetLibrary?.()
        if (!assetLibrary || typeof assetLibrary.getAsset !== 'function') {
          throw new ClipDomainError('media-resolver-unavailable', 'Asset library service is unavailable.')
        }
        let asset
        try {
          asset = assetLibrary.getAsset(entry.libraryAssetId)
        } catch (err) {
          throw mapAssetResolutionError(err, entry.alias)
        }
        const files = Array.isArray(asset?.files) ? asset.files.filter((f) => f && !f.isDirectory) : []
        fileId = files[0]?.id
        if (!fileId) throw ClipDomainError.mediaMissing(`Library asset has no files: ${entry.libraryAssetId}`)
      }
      handle = { v: 1, scope: 'library-file', libraryAssetId: entry.libraryAssetId, fileId }
    } else {
      const workflow = getWorkflowClip?.()
      if (!workflow || typeof workflow.resolveProjectAsset !== 'function' || !entry.workspaceId) {
        throw new ClipDomainError('needs-workflow-clip', 'Workflow project asset resolution requires workflowClip and workspaceId.')
      }
      let asset
      try {
        asset = workflow.resolveProjectAsset(entry.workspaceId, entry.projectAssetId, sessionId)
      } catch (err) {
        throw mapAssetResolutionError(err, entry.alias)
      }
      if (!asset?.handle) throw ClipDomainError.mediaMissing(`Project asset not found: ${entry.projectAssetId}`)
      handle = asset.handle
    }

    let statRes
    try {
      statRes = await resolver.stat(handle, { sessionId }, signal)
    } catch (err) {
      throw mapAssetResolutionError(err, entry.alias)
    }
    if (statRes?.status !== 'ok' || !statRes.canonicalHandle) {
      if (statRes?.status === 'missing' || statRes?.status === 'not-found') {
        throw ClipDomainError.mediaMissing(`Motion scene asset "${entry.alias}" could not be found.`)
      }
      if (statRes?.status === 'unavailable' || statRes?.status === 'needs-provider') {
        throw new ClipDomainError('media-resolver-unavailable', `Host media provider unavailable for "${entry.alias}".`)
      }
      throw ClipDomainError.pathDenied(`Access denied or unavailable for motion scene asset "${entry.alias}".`)
    }
    let opened
    try {
      opened = await resolver.open(statRes.canonicalHandle, { sessionId }, signal)
    } catch (err) {
      throw mapAssetResolutionError(err, entry.alias)
    }
    if (!Number.isSafeInteger(opened?.size) || opened.size <= 0 || opened.size > MAX_SINGLE_ASSET_BYTES) {
      throw new ClipDomainError('motion-invalid-scene', `Scene asset "${entry.alias}" size is invalid or exceeds 16 MiB.`)
    }
    totalBytes += opened.size
    if (totalBytes > MAX_TOTAL_SCENE_ASSET_BYTES) {
      throw new ClipDomainError('motion-invalid-scene', 'Total mounted scene assets exceed 32 MiB limit.')
    }
    const chunks = []
    try {
      for await (const chunk of opened.openRange(0, opened.size - 1, signal)) {
        chunks.push(chunk)
      }
    } catch (err) {
      throw mapAssetResolutionError(err, entry.alias)
    }
    resolved.push({
      alias: entry.alias,
      mimeType: opened.mimeType || statRes.mimeType || 'application/octet-stream',
      bytes: Buffer.concat(chunks),
    })
  }
  return resolved
}

export function createMotionClipService({
  paths,
  getMediaResolver,
  getAssetLibrary,
  getWorkflowClip,
  getFfmpegResolver,
  renderer = renderHeadlessMotionClip,
  chromeProbe = locateChromiumBrowserAsync,
  ffmpegProbe = resolveFfmpegBinAsync,
}) {
  const acquire = createSemaphore(MAX_RENDER_CONCURRENT)
  const disposeController = new AbortController()
  const activeProcs = new Set()
  const motionBaseDir = paths.motionDir ?? join(paths.dir, 'motion')

  async function readLedger(motionClipId) {
    assertMotionClipId(motionClipId)
    const file = motionLedgerPath(paths, motionClipId)
    let raw
    try {
      raw = await readFile(file, 'utf8')
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new ClipDomainError('motion-not-found', `Motion clip not found: ${motionClipId}`, { motionClipId })
      }
      throw err
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch (err) {
      throw new ClipDomainError('motion-render-failed', `Motion clip ledger is corrupted: ${motionClipId}`, { motionClipId })
    }
    if (!parsed || typeof parsed !== 'object' || parsed.motionClipId !== motionClipId) {
      throw new ClipDomainError('motion-render-failed', `Motion clip ledger is corrupted: ${motionClipId}`, { motionClipId })
    }
    return parsed
  }

  async function readVersionHtml(motionClipId, version) {
    const dir = motionClipDir(paths, motionClipId)
    const htmlFile = assertInsideClipRoot(dir, join(dir, `v${version}`, 'scene.html'))
    return readFile(htmlFile, 'utf8')
  }

  async function prepareUpdateContext(input, id) {
    const current = await readLedger(id)
    if (!Number.isInteger(input.expectedVersion) || input.expectedVersion !== current.version) {
      throw new ClipDomainError(
        'motion-version-conflict',
        `Motion clip ${id} version conflict: expected ${String(input.expectedVersion)}, current is ${current.version}.`,
        { motionClipId: id, currentVersion: current.version },
      )
    }
    const prevHtml = await readVersionHtml(id, current.version).catch((err) => {
      console.warn('[omnimux-clip] Failed reading previous scene.html:', err?.message ?? err)
      return undefined
    })
    return {
      existing: current,
      fallback: {
        name: current.name,
        width: current.width,
        height: current.height,
        fps: current.fps,
        durationSec: current.durationSec,
        webgl: current.webgl,
        params: current.params,
        assets: current.assets,
        ...(prevHtml ? { html: prevHtml } : {}),
      },
    }
  }

  async function render(rawInput, { sessionId, signal } = {}) {
    if (disposeController.signal.aborted) {
      throw new ClipDomainError('motion-canceled', 'omnimux-clip plugin has unloaded.')
    }
    const input = rawInput && typeof rawInput === 'object' ? rawInput : {}
    const requestedId = input.motionClipId !== undefined ? assertMotionClipId(input.motionClipId) : null
    let existing = null
    let fallback = {}

    if (requestedId) {
      ({ existing, fallback } = await prepareUpdateContext(input, requestedId))
    }

    let spec = validateMotionRenderInput(input, { isUpdate: Boolean(existing), fallback })

    if (input.validateOnly === true) {
      const [chromeBin, ff] = await Promise.all([
        chromeProbe(),
        ffmpegProbe({ signal, procs: activeProcs, ...(getFfmpegResolver ? { ffmpegResolver: getFfmpegResolver() } : {}) }),
      ])
      return {
        valid: true,
        ...(existing ? { motionClipId: existing.motionClipId, currentVersion: existing.version } : {}),
        runtime: {
          chromeAvailable: Boolean(chromeBin),
          ffmpegAvailable: !ff.missing,
          ffmpegVersion: ff.version,
        },
        spec: {
          name: spec.name,
          width: spec.width,
          height: spec.height,
          fps: spec.fps,
          durationSec: spec.durationSec,
          totalFrames: spec.totalFrames,
          webgl: spec.webgl,
          assetCount: spec.assets.length,
        },
      }
    }

    const { signal: combinedSignal, cleanup: releaseSignals } = combineSignals(disposeController.signal, signal)
    let releaseLock = null
    const tempMp4 = assertInsideClipRoot(paths.tmpDir, join(paths.tmpDir, `motion-render-${randomUUID()}.mp4`))

    try {
      releaseLock = await acquire(combinedSignal)
      if (requestedId) {
        // Re-read inside the exclusive render lock to eliminate TOCTOU races with concurrent renders/deletes.
        ({ existing, fallback } = await prepareUpdateContext(input, requestedId))
        spec = validateMotionRenderInput(input, { isUpdate: true, fallback })
      }
      await mkdir(motionBaseDir, { recursive: true, mode: 0o700 })
      await mkdir(paths.tmpDir, { recursive: true, mode: 0o700 })

      const resolvedAssets = await resolveSceneAssets({
        assets: spec.assets,
        getMediaResolver,
        getAssetLibrary,
        getWorkflowClip,
        sessionId,
        signal: combinedSignal,
      })

      const renderResult = await renderer({
        spec,
        resolvedAssets,
        outputMp4Path: tempMp4,
        tmpRoot: paths.tmpDir,
        signal: combinedSignal,
        procs: activeProcs,
        ...(getFfmpegResolver ? { ffmpegResolver: getFfmpegResolver() } : {}),
      })

      const motionClipId = existing ? existing.motionClipId : `mc_${randomUUID().replace(/-/g, '').slice(0, 12)}`
      const nextVersion = existing ? existing.version + 1 : 1
      const staged = await inspectStagedMedia({
        paths,
        tempPath: tempMp4,
        fileName: `${motionClipId}-v${nextVersion}.mp4`,
        claimedMimeType: 'video/mp4',
        signal: combinedSignal,
      })
      const persisted = await persistToClipVault({
        paths,
        stagedPath: staged.stagedPath,
        sha256: staged.sha256,
        size: staged.size,
        mimeType: staged.mimeType,
        signal: combinedSignal,
      })

      let assetId = existing?.assetId
      if (input.saveToAssets === true) {
        const assetLibrary = getAssetLibrary?.()
        if (!assetLibrary) {
          throw new ClipDomainError('asset-library-unavailable', 'Asset library service is unavailable for saveToAssets.')
        }
        const fileSpec = [{ path: vaultBlobPath(paths, persisted.sha256), original_name: `${motionClipId}-v${nextVersion}.mp4` }]
        let attachedDone = false
        if (assetId && typeof assetLibrary.attachFiles === 'function') {
          try {
            const attached = await assetLibrary.attachFiles({ assetId, files: fileSpec })
            assetId = attached?.asset?.id || assetId
            attachedDone = true
          } catch (err) {
            if (err?.code === 'asset-not-found' || err?.code === 'not-found') {
              console.warn('[omnimux-clip] Linked motion asset missing in library; recreating:', assetId)
              assetId = undefined
            } else {
              throw mapAssetLibrarySaveError(err)
            }
          }
        }
        if (!attachedDone && typeof assetLibrary.saveTypedAsset === 'function') {
          const uniqueSuffix = nextVersion > 1 ? ` v${nextVersion}` : ''
          try {
            const saved = await assetLibrary.saveTypedAsset({
              name: formatMotionAssetName(spec.name, motionClipId, uniqueSuffix),
              type: 'custom',
              description: `L2 代码动效片段 (${spec.width}x${spec.height}, ${spec.fps}fps, ${spec.durationSec}s)`,
              tags: ['代码动效'],
              files: fileSpec,
              source: 'motion-clip',
            })
            assetId = saved?.asset?.id || assetId
          } catch (err) {
            throw mapAssetLibrarySaveError(err)
          }
        }
      }

      const clipDir = motionClipDir(paths, motionClipId)
      const verDir = assertInsideClipRoot(clipDir, join(clipDir, `v${nextVersion}`))
      const thumbsDir = assertInsideClipRoot(verDir, join(verDir, 'thumbs'))
      const nowIso = new Date().toISOString()
      const versionRecord = {
        version: nextVersion,
        sha256: persisted.sha256,
        size: persisted.size,
        width: spec.width,
        height: spec.height,
        fps: spec.fps,
        durationSec: spec.durationSec,
        totalFrames: spec.totalFrames,
        webgl: spec.webgl,
        renderedAt: nowIso,
      }
      const versions = [...(Array.isArray(existing?.versions) ? existing.versions : []), versionRecord].slice(-MAX_VERSION_HISTORY)

      const meta = {
        motionClipId,
        name: spec.name,
        version: nextVersion,
        width: spec.width,
        height: spec.height,
        fps: spec.fps,
        durationSec: spec.durationSec,
        totalFrames: spec.totalFrames,
        webgl: spec.webgl,
        params: spec.params,
        assets: spec.assets,
        sha256: persisted.sha256,
        size: persisted.size,
        mimeType: 'video/mp4',
        vaultHandle: persisted.handle,
        blockedRequests: renderResult.blockedRequests ?? 0,
        ...(assetId ? { assetId } : {}),
        createdAt: existing?.createdAt || nowIso,
        updatedAt: nowIso,
        versions,
      }

      try {
        await mkdir(thumbsDir, { recursive: true, mode: 0o700 })
        await writeAtomicFile(assertInsideClipRoot(verDir, join(verDir, 'scene.html')), Buffer.from(spec.html, 'utf8'))
        if (renderResult.previewBuffers?.start) {
          await writeAtomicFile(assertInsideClipRoot(thumbsDir, join(thumbsDir, '0.png')), renderResult.previewBuffers.start)
        }
        if (renderResult.previewBuffers?.mid) {
          await writeAtomicFile(assertInsideClipRoot(thumbsDir, join(thumbsDir, 'mid.png')), renderResult.previewBuffers.mid)
        }
        if (renderResult.previewBuffers?.end) {
          await writeAtomicFile(assertInsideClipRoot(thumbsDir, join(thumbsDir, 'end.png')), renderResult.previewBuffers.end)
        }
        await writeAtomicFile(motionLedgerPath(paths, motionClipId), Buffer.from(JSON.stringify(meta, null, 2), 'utf8'))
      } catch (err) {
        await rm(verDir, { recursive: true, force: true, maxRetries: 3 }).catch((rmErr) => {
          console.warn('[omnimux-clip] Rollback cleanup warning after failed motion ledger write:', rmErr?.message ?? rmErr)
        })
        throw err
      }

      return toPublicSummary(meta)
    } finally {
      if (releaseLock) releaseLock()
      releaseSignals()
      await rm(tempMp4, { force: true }).catch((err) => {
        console.warn('[omnimux-clip] Temp mp4 cleanup warning:', err?.message ?? err)
      })
    }
  }

  async function list({ limit = 50 } = {}) {
    const cap = Math.min(100, Math.max(1, Number.isInteger(limit) ? limit : 50))
    let entries = []
    try {
      entries = await readdir(motionBaseDir, { withFileTypes: true })
    } catch (err) {
      if (err?.code === 'ENOENT') return { clips: [], count: 0 }
      throw err
    }
    const loaded = []
    for (const entry of entries) {
      if (!entry.isDirectory() || !/^mc_[A-Za-z0-9][A-Za-z0-9_-]{2,79}$/.test(entry.name)) continue
      try {
        const meta = await readLedger(entry.name)
        loaded.push(toPublicSummary(meta))
      } catch (err) {
        console.warn('[omnimux-clip] Skipping unreadable motion clip ledger:', entry.name, err?.message ?? err)
      }
    }
    loaded.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    return { clips: loaded.slice(0, cap), count: loaded.length }
  }

  async function get(motionClipId) {
    const meta = await readLedger(motionClipId)
    let html = ''
    try {
      html = await readVersionHtml(meta.motionClipId, meta.version)
    } catch (err) {
      console.warn('[omnimux-clip] Could not read scene.html for get():', meta.motionClipId, err?.message ?? err)
    }
    return {
      ...toPublicSummary(meta),
      params: meta.params ?? {},
      assets: meta.assets ?? [],
      html,
      versions: Array.isArray(meta.versions) ? meta.versions : [],
    }
  }

  async function remove(motionClipId) {
    const id = assertMotionClipId(motionClipId)
    const releaseLock = await acquire(disposeController.signal)
    try {
      const dir = motionClipDir(paths, id)
      await readLedger(id)
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      return { deleted: true, motionClipId: id }
    } finally {
      releaseLock()
    }
  }

  async function resolveVaultHandle(motionClipId) {
    const meta = await readLedger(motionClipId)
    if (!meta?.vaultHandle || meta.vaultHandle.scope !== 'clip-vault') {
      throw new ClipDomainError('media_missing', `Motion clip ${meta.motionClipId} has no vault media handle.`)
    }
    return {
      handle: meta.vaultHandle,
      name: `${meta.name} (v${meta.version}).mp4`,
      version: meta.version,
      motionClipId: meta.motionClipId,
    }
  }

  async function readPreviewFrame(motionClipId, frameKey) {
    const id = assertMotionClipId(motionClipId)
    const key = String(frameKey || '').trim()
    if (!VALID_PREVIEW_FRAMES.has(key)) {
      throw new ClipDomainError('motion-not-found', `Invalid preview frame key "${key}". Use 0, mid, or end.`)
    }
    const meta = await readLedger(id)
    const dir = motionClipDir(paths, id)
    const candidate = assertInsideClipRoot(dir, join(dir, `v${meta.version}`, 'thumbs', `${key}.png`))
    let realPath
    try {
      const realRoot = await realpath(dir)
      realPath = await realpath(candidate)
      if (realPath !== realRoot && !realPath.startsWith(realRoot + sep)) {
        throw ClipDomainError.pathDenied('Preview path escapes motion directory.')
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new ClipDomainError('motion-not-found', `Preview frame ${key} not found for ${id}.`)
      }
      throw err
    }

    const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0)
    const fh = await open(realPath, flags)
    try {
      const info = await stat(realPath)
      if (!info.isFile()) throw ClipDomainError.pathDenied('Preview target is not a regular file.')
      const buffer = await fh.readFile()
      return { buffer, version: meta.version, motionClipId: id }
    } finally {
      await fh.close()
    }
  }

  function dispose() {
    if (!disposeController.signal.aborted) {
      disposeController.abort(new ClipDomainError('motion-canceled', 'omnimux-clip plugin unloaded.'))
    }
    for (const child of activeProcs) {
      try {
        child.kill('SIGKILL')
      } catch (err) {
        console.warn('[omnimux-clip] Motion dispose SIGKILL warning:', err?.message ?? err)
      }
    }
    activeProcs.clear()
  }

  return {
    render,
    list,
    get,
    delete: remove,
    resolveVaultHandle,
    readPreviewFrame,
    dispose,
  }
}

/**
 * Shared action router behind `clip_motion_clip` tool and `/motion-clips*` HTTP endpoints.
 */
export async function runMotionClipAction(service, input = {}, ctx = {}) {
  if (!service) {
    throw new ClipDomainError('motion-render-failed', 'Motion clip service is unavailable.')
  }
  const action = input.action ?? 'list'
  if (action === 'list') return service.list({ limit: input.limit })
  if (action === 'get') return service.get(input.motionClipId)
  if (action === 'delete') return service.delete(input.motionClipId)
  if (action === 'render') return service.render(input, ctx)
  throw ClipDomainError.invalidJson(`Unknown clip_motion_clip action: ${String(action)}`)
}
