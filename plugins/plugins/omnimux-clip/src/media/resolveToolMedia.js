/**
 * Authorized Host-side media materializer & SHA-256 digest resolver for
 * media inspection (`clip_look_media`), notes (`clip_note_media`), and indexing.
 */
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { finished } from 'node:stream/promises'
import { ClipDomainError } from '../errors.js'
import { resolveWorkflowBinding } from '../live/command-broker.js'
import { assertProjectId } from '../paths.js'
import { isReferenceId, mediaContentDigest, mediaHandleOf } from '../timeline/nativeProjectFields.js'
import { authorizeSessionUserReferencedMedia, resolveAuthorizedSelector, workflowMediaUrl } from './authorizeToolMedia.js'
import { vaultBlobPath } from './clipVault.js'
import { mapResolverError, resolveProjectMediaStream } from './reconcile.js'

const MAX_MATERIALIZED_MEDIA_BYTES = 512 * 1024 * 1024

async function resolveLegacyUrlMedia(legacyUrl, { cwd, sessionId, session, getMediaResolver, signal }) {
  try {
    const checkedUrl = workflowMediaUrl(legacyUrl, cwd)
    const localPath = new URL(checkedUrl, 'http://localhost').searchParams.get('path')
    return { kind: 'local-file', filePath: localPath }
  } catch (error) {
    if (error instanceof ClipDomainError && error.code === 'path-denied') {
      let rawPath = typeof legacyUrl === 'string' ? legacyUrl.trim() : ''
      if (rawPath.startsWith('/omnimux-workflow/api/local-file?')) {
        try {
          rawPath = new URL(rawPath, 'http://localhost').searchParams.get('path') || ''
        } catch {
          rawPath = ''
        }
      }
      if (rawPath) {
        const resolver = getMediaResolver?.()
        if (resolver && typeof resolver.resolveReference === 'function') {
          const managed = await resolver.resolveReference(rawPath, { sessionId }, signal)
          if (managed?.ok && managed.handle) {
            return { kind: 'resolved-handle', handle: managed.handle, displayName: managed.displayName }
          }
        }
        const sessionUrl = await authorizeSessionUserReferencedMedia(rawPath, session, signal)
        if (sessionUrl) {
          const localPath = new URL(sessionUrl, 'http://localhost').searchParams.get('path')
          return { kind: 'local-file', filePath: localPath }
        }
      }
    }
    throw error
  }
}

const MIME_BY_EXT = Object.freeze({
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
})

const EXT_BY_MIME = Object.freeze({
  'video/mp4': '.mp4',
  'video/x-m4v': '.m4v',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/bmp': '.bmp',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/wav': '.wav',
})

async function hashLocalFileAsync(filePath, signal) {
  const info = await stat(filePath)
  if (!info.isFile() || info.size <= 0) {
    throw ClipDomainError.mediaMissing('Media file is missing or empty.')
  }
  const hash = createHash('sha256')
  const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 })
  const onAbort = () => stream.destroy(new ClipDomainError('canceled', 'Media hashing was canceled.'))
  signal?.addEventListener?.('abort', onAbort, { once: true })
  try {
    for await (const chunk of stream) {
      hash.update(chunk)
    }
  } finally {
    signal?.removeEventListener?.('abort', onAbort)
  }
  return {
    sha256: hash.digest('hex'),
    size: info.size,
    mimeType: MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream',
  }
}

/**
 * Wait for a writable stream backpressure drain without leaking `error`,
 * `drain`, `close`, or `abort` listeners across repeated chunks.
 */
export function waitForWritableDrain(stream, signal) {
  if (signal?.aborted) {
    return Promise.reject(new ClipDomainError('canceled', 'Media staging was canceled.'))
  }
  if (stream.errored) {
    return Promise.reject(stream.errored)
  }
  if (stream.destroyed || stream.writableEnded) {
    return Promise.reject(new Error('Temp media staging stream closed before draining.'))
  }
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      stream.off('drain', onDrain)
      stream.off('error', onError)
      stream.off('close', onClose)
      signal?.removeEventListener?.('abort', onAbort)
    }
    const onDrain = () => {
      cleanup()
      resolve()
    }
    const onError = (err) => {
      cleanup()
      reject(err)
    }
    const onClose = () => {
      cleanup()
      reject(new Error('Temp media staging stream closed before draining.'))
    }
    const onAbort = () => {
      cleanup()
      reject(new ClipDomainError('canceled', 'Media staging was canceled.'))
    }
    stream.once('drain', onDrain)
    stream.once('error', onError)
    stream.once('close', onClose)
    signal?.addEventListener?.('abort', onAbort, { once: true })
  })
}

async function materializeOpenStream(stream, { paths, expectedDigest, signal }) {
  const size = Number(stream.size ?? 0)
  if (size > MAX_MATERIALIZED_MEDIA_BYTES) {
    throw new ClipDomainError('schema-too-large', 'Media file exceeds the 512 MiB inspection limit.')
  }
  const ext = EXT_BY_MIME[String(stream.mimeType || '').split(';', 1)[0].trim().toLowerCase()] ?? ''
  const tempPath = join(paths.tmpDir, `inspect-${randomUUID()}${ext}`)
  const out = createWriteStream(tempPath, { flags: 'wx', mode: 0o600 })
  const outDone = finished(out, { cleanup: true })
  void outDone.catch((err) => {
    console.warn('[omnimux-clip] Temp media staging stream closed with warning:', err?.message ?? err)
  })
  const hash = createHash('sha256')
  let total = 0
  try {
    const end = size > 0 ? size - 1 : 0
    for await (const chunk of stream.openRange(0, end, signal)) {
      total += chunk.length
      if (total > MAX_MATERIALIZED_MEDIA_BYTES) {
        throw new ClipDomainError('schema-too-large', 'Media file exceeds the 512 MiB inspection limit.')
      }
      hash.update(chunk)
      if (!out.write(chunk)) {
        await waitForWritableDrain(out, signal)
      }
    }
    out.end()
    await outDone
    const actualSha = hash.digest('hex')
    if (expectedDigest && actualSha !== expectedDigest) {
      throw new ClipDomainError('media-version-mismatch', 'Media content digest no longer matches the expected version.')
    }
    return {
      filePath: tempPath,
      sha256: actualSha,
      mimeType: stream.mimeType,
      displayName: stream.displayName || 'media',
      size: total,
      async cleanup() {
        await rm(tempPath, { force: true }).catch((err) => {
          console.warn('[omnimux-clip] Could not remove temp inspected media:', err?.message ?? err)
        })
      },
    }
  } catch (error) {
    out.destroy()
    await rm(tempPath, { force: true }).catch((err) => {
      console.warn('[omnimux-clip] Could not clean up failed temp inspected media:', err?.message ?? err)
    })
    if (error instanceof ClipDomainError) throw error
    throw mapResolverError(error)
  }
}

async function openHandleAsFile(handle, {
  paths,
  expectedDigest,
  sessionId,
  binding,
  getMediaResolver,
  signal,
}) {
  if (handle?.scope === 'clip-vault' && handle.sha256) {
    const direct = vaultBlobPath(paths, handle.sha256)
    try {
      const info = await stat(direct)
      if (info.isFile() && info.size > 0) {
        const verified = await hashLocalFileAsync(direct, signal)
        if (verified.sha256 !== handle.sha256) {
          throw new ClipDomainError('media-version-mismatch', 'Vault media digest mismatch.')
        }
        return {
          filePath: direct,
          sha256: verified.sha256,
          mimeType: handle.mimeType || verified.mimeType,
          displayName: `vault-${verified.sha256.slice(0, 8)}`,
          size: verified.size,
          cleanup: async () => {},
        }
      }
    } catch (error) {
      if (error instanceof ClipDomainError) throw error
      if (error?.code !== 'ENOENT') {
        console.warn('[omnimux-clip] Direct vault lookup fallback to resolver.open:', error?.message ?? error)
      }
    }
  }

  const resolver = getMediaResolver?.()
  if (!resolver || typeof resolver.open !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
  }
  let stream
  try {
    stream = await resolver.open(handle, { sessionId, projectBinding: binding }, signal)
  } catch (error) {
    throw mapResolverError(error)
  }
  return materializeOpenStream(stream, {
    paths,
    expectedDigest: expectedDigest ?? stream.sha256,
    signal,
  })
}

function selectorCounts(selector) {
  const hasProjectMedia = selector.projectId !== undefined || selector.mediaId !== undefined
  const hasExternalSelector = [
    selector.path,
    selector.sourceUrl,
    selector.inspirationId,
    selector.productId,
    selector.productMediaId,
    selector.libraryAssetId,
    selector.canvasNodeId,
    selector.projectAssetId,
    selector.motionClipId,
  ].some((value) => value !== undefined)
  return { hasProjectMedia, hasExternalSelector }
}

/**
 * Authorize any Clip media selector and resolve a readable local file path plus verified SHA-256.
 * Caller MUST always invoke `await resolved.cleanup()` in a `finally` block.
 */
export async function resolveAuthorizedMediaFile(selector, {
  store,
  paths,
  sessionId,
  session,
  cwd,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  signal,
}) {
  const { hasProjectMedia, hasExternalSelector } = selectorCounts(selector ?? {})
  if (hasProjectMedia && hasExternalSelector) {
    throw ClipDomainError.invalidJson('Specify either projectId + mediaId or a single media selector, not both.')
  }
  if (!hasProjectMedia && !hasExternalSelector) {
    throw ClipDomainError.invalidJson('Media selector is required: specify projectId + mediaId, inspirationId, productId, libraryAssetId, projectAssetId, canvasNodeId, motionClipId, or path/sourceUrl.')
  }

  if (hasProjectMedia) {
    if (!selector.projectId || !selector.mediaId) {
      throw ClipDomainError.invalidJson('Both projectId and mediaId are required when reading project media.')
    }
    const projectId = assertProjectId(selector.projectId)
    if (!isReferenceId(selector.mediaId)) throw ClipDomainError.invalidId('invalid media id')
    const envelope = store.load(projectId)
    if (envelope.binding) {
      if (!sessionId) throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window in the canvas conversation is required.')
      resolveWorkflowBinding(getWorkflowClip?.(), envelope.binding, sessionId)
    }
    const item = envelope.project.mediaLibrary.items.find((entry) => entry.id === selector.mediaId)
    if (!item) throw ClipDomainError.mediaMissing(`Media item not found: ${selector.mediaId}`)
    const handle = mediaHandleOf(item, envelope.binding?.workspaceId)
    if (handle) {
      if (handle.scope === 'clip-vault' && handle.sha256) {
        const expectedDigest = mediaContentDigest(item) ?? handle.sha256
        return {
          ...(await openHandleAsFile({ ...handle, sha256: expectedDigest }, {
            paths, expectedDigest, sessionId, binding: envelope.binding, getMediaResolver, signal,
          })),
          displayName: item.name || selector.mediaId,
          projectId,
          mediaId: selector.mediaId,
        }
      }
      const { stream } = await resolveProjectMediaStream(
        { store, getMediaResolver, getWorkflowClip },
        { projectId, mediaId: selector.mediaId, sessionId, signal },
      )
      return {
        ...(await materializeOpenStream(stream, { paths, expectedDigest: mediaContentDigest(item) ?? stream.sha256, signal })),
        displayName: item.name || stream.displayName || selector.mediaId,
        projectId,
        mediaId: selector.mediaId,
      }
    }
    const legacyUrl = item.omnimuxSource?.url ?? (item.sourceRef?.kind === 'legacy' ? item.sourceRef.url : undefined)
    if (legacyUrl) {
      const fallback = await resolveLegacyUrlMedia(legacyUrl, { cwd, sessionId, session, getMediaResolver, signal })
      if (fallback.kind === 'resolved-handle') {
        const materialized = await openHandleAsFile(fallback.handle, {
          paths,
          expectedDigest: mediaContentDigest(item) ?? fallback.handle.sha256,
          sessionId,
          binding: envelope.binding,
          getMediaResolver,
          signal,
        })
        return {
          ...materialized,
          displayName: item.name || fallback.displayName || materialized.displayName,
          projectId,
          mediaId: selector.mediaId,
        }
      }
      const hashed = await hashLocalFileAsync(fallback.filePath, signal)
      return {
        filePath: fallback.filePath,
        ...hashed,
        displayName: item.name || basename(fallback.filePath),
        projectId,
        mediaId: selector.mediaId,
        cleanup: async () => {},
      }
    }
    throw ClipDomainError.mediaMissing('Media item has no resolvable Host source.')
  }

  const commandBinding = undefined
  const resolved = await resolveAuthorizedSelector(selector, {
    command: { binding: commandBinding },
    sessionId,
    session,
    cwd,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    signal,
    label: 'media',
  })
  if (resolved.kind === 'local-file') {
    const hashed = await hashLocalFileAsync(resolved.filePath, signal)
    return {
      filePath: resolved.filePath,
      ...hashed,
      displayName: basename(resolved.filePath),
      cleanup: async () => {},
    }
  }
  const materialized = await openHandleAsFile(resolved.handle, {
    paths,
    expectedDigest: resolved.sha256,
    sessionId,
    binding: selector.workspaceId ? { workspaceId: selector.workspaceId } : undefined,
    getMediaResolver,
    signal,
  })
  return {
    ...materialized,
    displayName: resolved.displayName || materialized.displayName,
    sourceId: resolved.sourceId,
  }
}

/**
 * Resolve ONLY the verified SHA-256 digest and display name for a media selector
 * (avoids copying multi-hundred-MB files when only digest lookup is needed).
 */
export async function resolveAuthorizedMediaDigest(selector, {
  store,
  sessionId,
  session,
  cwd,
  getMediaResolver,
  getWorkflowClip,
  getAssetLibrary,
  getInspirationLibrary,
  getProductsLibrary,
  getMotionService,
  signal,
}) {
  const { hasProjectMedia, hasExternalSelector } = selectorCounts(selector ?? {})
  if (hasProjectMedia && hasExternalSelector) {
    throw ClipDomainError.invalidJson('Specify either projectId + mediaId or a single media selector, not both.')
  }
  if (!hasProjectMedia && !hasExternalSelector) {
    throw ClipDomainError.invalidJson('A sha256 digest or media selector is required.')
  }
  if (hasProjectMedia) {
    if (!selector.projectId || !selector.mediaId) {
      throw ClipDomainError.invalidJson('Both projectId and mediaId are required.')
    }
    const projectId = assertProjectId(selector.projectId)
    if (!isReferenceId(selector.mediaId)) throw ClipDomainError.invalidId('invalid media id')
    const envelope = store.load(projectId)
    if (envelope.binding) {
      if (!sessionId) throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window in the canvas conversation is required.')
      resolveWorkflowBinding(getWorkflowClip?.(), envelope.binding, sessionId)
    }
    const item = envelope.project.mediaLibrary.items.find((entry) => entry.id === selector.mediaId)
    if (!item) throw ClipDomainError.mediaMissing(`Media item not found: ${selector.mediaId}`)
    const digest = mediaContentDigest(item)
    if (digest) {
      const mimeType = item.omnimuxSource?.handle?.mimeType
      return {
        sha256: digest,
        displayName: item.name || selector.mediaId,
        ...(mimeType ? { mimeType } : {}),
      }
    }
    const handle = mediaHandleOf(item, envelope.binding?.workspaceId)
    if (handle) {
      const resolver = getMediaResolver?.()
      if (!resolver || typeof resolver.stat !== 'function') {
        throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
      }
      let st
      try {
        st = await resolver.stat(handle, { sessionId, projectBinding: envelope.binding }, signal)
      } catch (error) {
        throw mapResolverError(error)
      }
      if (st?.status === 'ok' && st.currentSha256) {
        return {
          sha256: st.currentSha256,
          displayName: item.name || st.displayName || selector.mediaId,
          ...(st.mimeType ? { mimeType: st.mimeType } : {}),
        }
      }
    }
    const legacyUrl = item.omnimuxSource?.url ?? (item.sourceRef?.kind === 'legacy' ? item.sourceRef.url : undefined)
    if (legacyUrl) {
      const fallback = await resolveLegacyUrlMedia(legacyUrl, { cwd, sessionId, session, getMediaResolver, signal })
      if (fallback.kind === 'resolved-handle') {
        const resolver = getMediaResolver?.()
        if (resolver && typeof resolver.stat === 'function') {
          let st
          try {
            st = await resolver.stat(fallback.handle, { sessionId, projectBinding: envelope.binding }, signal)
          } catch (error) {
            throw mapResolverError(error)
          }
          if (st?.status === 'ok' && st.currentSha256) {
            return {
              sha256: st.currentSha256,
              displayName: item.name || st.displayName || selector.mediaId,
              ...(st.mimeType ? { mimeType: st.mimeType } : {}),
            }
          }
        }
        throw new ClipDomainError('media-metadata-unavailable', 'Could not determine SHA-256 digest for project media item.')
      }
      const hashed = await hashLocalFileAsync(fallback.filePath, signal)
      return {
        sha256: hashed.sha256,
        displayName: item.name || basename(fallback.filePath),
        ...(hashed.mimeType ? { mimeType: hashed.mimeType } : {}),
      }
    }
    throw new ClipDomainError('media-metadata-unavailable', 'Could not determine SHA-256 digest for project media item.')
  }

  const resolved = await resolveAuthorizedSelector(selector, {
    command: {},
    sessionId,
    session,
    cwd,
    getMediaResolver,
    getWorkflowClip,
    getAssetLibrary,
    getInspirationLibrary,
    getProductsLibrary,
    getMotionService,
    signal,
    label: 'media',
  })
  if (resolved.kind === 'local-file') {
    const hashed = await hashLocalFileAsync(resolved.filePath, signal)
    return {
      sha256: hashed.sha256,
      displayName: basename(resolved.filePath),
      ...(hashed.mimeType ? { mimeType: hashed.mimeType } : {}),
    }
  }
  return {
    sha256: resolved.sha256,
    displayName: resolved.displayName,
    ...(resolved.mimeType ? { mimeType: resolved.mimeType } : {}),
  }
}
