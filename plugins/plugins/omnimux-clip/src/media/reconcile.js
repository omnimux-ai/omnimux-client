/**
 * Host-side project media resolution and canvas reconciliation engine.
 *
 * - Resolves any project media item through the hub `mediaResolver` seam using
 *   its canonical `MediaHandleV1` (or legacy derivable locator) while enforcing
 *   workspace/session ACL and SHA-256 content verification.
 * - Reconciles a project's media library against Host storage and connected
 *   canvas upstream nodes, classifying every item into one of five mutually
 *   exclusive states (`online_exact`, `legacy_unsigned_exact`, `source_drifted`,
 *   `legacy_ambiguous`, `missing_unlinked`) plus `unimportedUpstreams`.
 * - In `apply` mode, safely upgrades unambiguous legacy unsigned items after
 *   writing a `.backups/` snapshot, and never silently substitutes drifted media.
 */
import { createHash, randomUUID } from 'node:crypto'
import { ClipDomainError, isClipRevision } from '../errors.js'
import { readCanvasBinding, resolveWorkflowBinding, sameBinding } from '../live/command-broker.js'
import { assertProjectId } from '../paths.js'
import {
  isReferenceId,
  mediaContentDigest,
  mediaHandleOf,
  normalizeMediaHandle,
  sha256Digest,
} from '../timeline/nativeProjectFields.js'

const DURATION_TOLERANCE_SEC = 0.15

export function mapResolverError(error) {
  if (error instanceof ClipDomainError) return error
  const code = error?.code
  if (code === 'needs-provider') {
    return new ClipDomainError('media-resolver-unavailable', 'The required Host media provider is unavailable.')
  }
  if (code === 'media-version-mismatch') {
    return new ClipDomainError('media-version-mismatch', 'Media content digest no longer matches the expected version.')
  }
  if (code === 'media-not-found') {
    return new ClipDomainError('media-not-found', 'The requested media file was not found.')
  }
  if (code === 'access-denied' || code === 'outside-project-boundary') {
    return new ClipDomainError('access-denied', 'Access to the requested media file was denied.')
  }
  if (code === 'unsupported-media') {
    return new ClipDomainError('unsupported-media', 'The requested media file type is unsupported.')
  }
  if (code === 'invalid-media-handle') {
    return new ClipDomainError('invalid-media-handle', 'The media handle is invalid.')
  }
  if (code === 'media-changed') {
    return new ClipDomainError('media-changed', 'The media file changed while being read.')
  }
  throw error
}

function canonicalSourceIdOf(handle) {
  if (!handle) return undefined
  if (handle.scope === 'project-asset') {
    return safeSourceId(`project:${handle.workspaceId}:${handle.assetId ?? handle.rel}`, 'project')
  }
  if (handle.scope === 'library-file') {
    return safeSourceId(`library:${handle.libraryAssetId}:${handle.fileId}`, 'library')
  }
  if (handle.scope === 'clip-vault') {
    return `vault:${handle.sha256}`
  }
  if (handle.scope === 'inspiration-media') {
    return safeSourceId(`inspiration:${handle.inspirationId}:${handle.mediaKey ?? 'video'}`, 'inspiration')
  }
  if (handle.scope === 'product-media') {
    return safeSourceId(`product:${handle.productId}:${handle.mediaId}`, 'product')
  }
  const sourceKey = `${handle.nodeId}:${handle.outputIndex}`
  const id = `canvas:${handle.workspaceId}:${sourceKey}`
  return isReferenceId(id) ? id : upstreamSourceId(handle.workspaceId, sourceKey)
}

function safeSourceId(id, namespace) {
  return isReferenceId(id) ? id : `${namespace}:${createHash('sha256').update(id).digest('hex')}`
}

function upstreamSourceId(workspaceId, sourceKey) {
  return safeSourceId(`${workspaceId}:${sourceKey}`, 'canvas')
}

function upstreamKeyOf(source) {
  return `${source.sourceNodeId}:${source.outputIndex}`
}

function recordedUpstreamId(item, workspaceId, handle) {
  if (handle?.scope === 'canvas-node') {
    return upstreamSourceId(handle.workspaceId, `${handle.nodeId}:${handle.outputIndex}`)
  }
  if ((handle && handle.scope !== 'project-asset') || !workspaceId) return undefined
  const sourceId = item.omnimuxSource?.id
  if (!sourceId) return undefined
  const legacyPrefix = `canvas:${workspaceId}:`
  if (sourceId.startsWith(legacyPrefix)) return upstreamSourceId(workspaceId, sourceId.slice(legacyPrefix.length))
  if (sourceId.startsWith(`${workspaceId}:`) || /^canvas:[a-f0-9]{64}$/u.test(sourceId)) return sourceId
  return undefined
}

function legacyLocatorId(item) {
  const id = sha256Digest(item.omnimuxSource?.id)
  if (!id) return undefined
  const locators = [item.sourceRef?.url, item.omnimuxSource?.url]
  if (item.sourceRef?.fingerprint === id
    || locators.some(url => typeof url === 'string' && createHash('sha256').update(url).digest('hex') === id)) return id
  return undefined
}

function upstreamSuggestion(source) {
  return source ? { suggestedSourceNodeId: source.sourceNodeId, suggestedOutputIndex: source.outputIndex } : {}
}

function projectAssetUrlOf(handle) {
  if (handle?.scope !== 'project-asset') return undefined
  const base = `/omnimux-workflow/api/workspaces/${encodeURIComponent(handle.workspaceId)}/file?rel=${encodeURIComponent(handle.rel)}`
  return handle.sha256 ? `${base}&rev=${encodeURIComponent(`sha256:${handle.sha256}`)}` : base
}

function normalizedDisplayName(value) {
  if (typeof value !== 'string') return ''
  return value.trim().toLowerCase()
}

function baseFileName(value) {
  const normalized = normalizedDisplayName(value)
  if (!normalized) return ''
  const tail = normalized.split(/[/\\]/u).at(-1) ?? normalized
  return tail.replace(/\.[a-z0-9]{1,8}$/iu, '')
}

function durationCompatible(item, source) {
  const itemDuration = item?.metadata?.duration
  if (!Number.isFinite(itemDuration) || itemDuration <= 0) return true
  if (!Number.isFinite(source?.durationMs) || source.durationMs <= 0) return true
  return Math.abs(itemDuration - source.durationMs / 1000) <= DURATION_TOLERANCE_SEC
}

function sameHandleLocation(left, right) {
  if (!left || !right || left.scope !== right.scope || left.v !== right.v) return false
  if (left.scope === 'project-asset') {
    return left.workspaceId === right.workspaceId && left.rel === right.rel && left.assetId === right.assetId
  }
  if (left.scope === 'library-file') {
    return left.libraryAssetId === right.libraryAssetId && left.fileId === right.fileId
  }
  if (left.scope === 'clip-vault') {
    return left.sha256 === right.sha256 && left.mimeType === right.mimeType && left.size === right.size
  }
  if (left.scope === 'inspiration-media') {
    return left.inspirationId === right.inspirationId && (left.mediaKey ?? 'video') === (right.mediaKey ?? 'video')
  }
  if (left.scope === 'product-media') {
    return left.productId === right.productId && left.mediaId === right.mediaId
  }
  return left.workspaceId === right.workspaceId && left.nodeId === right.nodeId && left.outputIndex === right.outputIndex
}

function sameHandle(left, right) {
  return sameHandleLocation(left, right) && left.sha256 === right.sha256
}

function requireAuthorizedBinding(envelope, requestedBinding, sessionId, getWorkflowClip) {
  const binding = requestedBinding === undefined ? envelope.binding : readCanvasBinding(envelope.projectId, requestedBinding)
  if (envelope.binding && !sameBinding(envelope.binding, binding)) {
    throw new ClipDomainError('clip-binding-mismatch', 'The Clip project belongs to another composition node.')
  }
  if (binding) {
    if (!sessionId) {
      throw new ClipDomainError('WINDOW_UNAUTHORIZED', 'An authenticated Clip window in the canvas conversation is required.')
    }
    const workflow = getWorkflowClip?.()
    const { draftRevision } = resolveWorkflowBinding(workflow, binding, sessionId)
    return { binding, workflow, draftRevision }
  }
  return { binding: undefined, workflow: undefined }
}

/**
 * Resolve and open a verified read-only media byte stream for one project MediaItem.
 */
export async function resolveProjectMediaStream(
  { store, getMediaResolver, getWorkflowClip },
  { projectId, mediaId, sessionId, signal },
) {
  const id = assertProjectId(projectId)
  if (!isReferenceId(mediaId)) throw ClipDomainError.invalidId('invalid media id')
  const envelope = store.load(id)
  const { binding } = requireAuthorizedBinding(envelope, undefined, sessionId, getWorkflowClip)
  const item = envelope.project.mediaLibrary.items.find((entry) => entry.id === mediaId)
  if (!item) throw new ClipDomainError('media-not-found', `Media item not found: ${mediaId}`)

  const handle = mediaHandleOf(item, binding?.workspaceId)
  if (!handle) {
    throw new ClipDomainError('media-not-found', 'Media item has no resolvable Host media handle.')
  }
  const resolver = getMediaResolver?.()
  if (!resolver || typeof resolver.open !== 'function') {
    throw new ClipDomainError('media-resolver-unavailable', 'Host media resolver is unavailable.')
  }
  const expectedDigest = mediaContentDigest(item)
  const effectiveHandle = expectedDigest ? { ...handle, sha256: expectedDigest } : handle
  try {
    const stream = await resolver.open(effectiveHandle, { sessionId, projectBinding: binding }, signal)
    return { stream, item, envelope }
  } catch (error) {
    throw mapResolverError(error)
  }
}

function matchUpstreamCandidates(item, upstreamSources, { workspaceId, handle, canonicalHandle, expectedDigest }) {
  if (handle && handle.scope !== 'canvas-node' && handle.scope !== 'project-asset') return []
  const sameType = upstreamSources.filter((source) => source.materialType === item.type)
  if (!sameType.length) return []

  const recordedId = recordedUpstreamId(item, workspaceId, handle)
  if (recordedId) {
    return sameType.filter(source => recordedId === upstreamSourceId(source.canonicalHandle.workspaceId, upstreamKeyOf(source)))
  }
  const sourceId = item.omnimuxSource?.id
  if (sourceId?.startsWith('library:') || sourceId?.startsWith('vault:') || sourceId?.startsWith('inspiration:') || sourceId?.startsWith('product:')) return []

  const fingerprint = item.sourceRef?.fingerprint
  const byIdentity = sameType.filter((source) => {
    const fps = source.legacyFingerprints ?? []
    return (fingerprint && fps.includes(fingerprint)) || (sourceId && fps.includes(sourceId))
  })
  if (byIdentity.length) return byIdentity

  const locator = canonicalHandle ?? handle
  if (locator) return sameType.filter(source => sameHandleLocation(source.canonicalHandle, locator))
  if (expectedDigest) return sameType.filter(source => source.currentSha256 === expectedDigest)

  // Only unsigned historical items may fall back to name + type matching.
  const itemName = normalizedDisplayName(item.name)
  const itemBase = baseFileName(item.name)
  if (!itemName) return []
  const byExactName = sameType.filter((source) => normalizedDisplayName(source.name) === itemName)
  if (byExactName.length) return byExactName
  return sameType.filter((source) => itemBase && baseFileName(source.name) === itemBase)
}

function buildUpgradedMediaItem(item, { reason, canonicalHandle, currentSha256, suggestedSourceNodeId, outputIndex }) {
  const existingSource = item.omnimuxSource
  const { workspaceId } = canonicalHandle
  const previousHandle = mediaHandleOf(item, workspaceId)
  const changesLocation = reason === 'rebind_handle' && !sameHandleLocation(previousHandle, canonicalHandle)
  const sourceRef = { ...item.sourceRef }
  if (changesLocation) delete sourceRef.fingerprint
  const upstreamId = suggestedSourceNodeId
    ? upstreamSourceId(workspaceId, `${suggestedSourceNodeId}:${outputIndex ?? 0}`)
    : undefined
  let sourceId = changesLocation ? undefined : existingSource?.id
  const locatorId = upstreamId && legacyLocatorId(item)
  if (locatorId) {
    sourceRef.fingerprint ??= locatorId
    sourceId = upstreamId
  }
  if (!changesLocation && previousHandle?.scope === 'canvas-node' && canonicalHandle.scope === 'project-asset') {
    const handleSourceId = recordedUpstreamId(item, workspaceId, previousHandle)
    if (handleSourceId !== recordedUpstreamId(item, workspaceId, canonicalHandle)) sourceId = handleSourceId
  }
  const stableId = (reason === 'sync_from_upstream' ? upstreamId : undefined)
    ?? sourceId
    ?? upstreamId
    ?? sourceRef.fingerprint
    ?? canonicalSourceIdOf(canonicalHandle)
    ?? item.id
  const safeUrl = projectAssetUrlOf(canonicalHandle)
  return {
    ...item,
    omnimuxSource: {
      id: stableId,
      version: `sha256:${currentSha256}`,
      digest: currentSha256,
      handle: canonicalHandle,
      ...(safeUrl ? { url: safeUrl } : {}),
    },
    sourceRef: {
      ...sourceRef,
      kind: 'indexeddb',
      key: item.id,
      digest: currentSha256,
    },
  }
}

async function safeResolverStat(resolver, handle, auth, signal) {
  if (!resolver || typeof resolver.stat !== 'function') {
    return { status: 'unavailable', exists: false }
  }
  try {
    return await resolver.stat(handle, auth, signal)
  } catch (error) {
    if (error?.code === 'needs-provider') return { status: 'unavailable', exists: false }
    throw mapResolverError(error)
  }
}

/**
 * Inspect or safely apply Host-side media reconciliation for a Clip project.
 */
export async function reconcileProjectMedia(
  { store, getMediaResolver, getWorkflowClip },
  { projectId, mode = 'inspect', binding: requestedBinding, actions, expectedRevision, sessionId, signal },
) {
  const id = assertProjectId(projectId)
  if (mode !== 'inspect' && mode !== 'apply') {
    throw ClipDomainError.invalidJson('reconcile mode must be "inspect" or "apply".')
  }
  if (actions !== undefined && !Array.isArray(actions)) {
    throw ClipDomainError.invalidJson('reconcile actions must be an array.')
  }
  if (mode === 'apply' && expectedRevision !== undefined && !isClipRevision(expectedRevision)) {
    throw ClipDomainError.invalidJson('expectedRevision must be a valid project revision.')
  }
  const envelope = store.load(id)
  const { binding, workflow, draftRevision } = requireAuthorizedBinding(envelope, requestedBinding, sessionId, getWorkflowClip)
  if (mode === 'apply' && binding && typeof workflow.saveDraft !== 'function') {
    throw new ClipDomainError('needs-workflow-clip', 'The canvas draft service is unavailable.')
  }
  const resolver = getMediaResolver?.()
  const auth = { sessionId, projectBinding: binding }

  let upstreamSources = []
  if (binding && typeof workflow?.listUpstreamSources === 'function') {
    const listed = await workflow.listUpstreamSources(binding, sessionId, signal)
    upstreamSources = Array.isArray(listed?.sources) ? listed.sources : []
  }

  const summarizeUpstream = (source) => ({
    sourceNodeId: source.sourceNodeId,
    outputIndex: source.outputIndex,
    materialType: source.materialType,
    name: source.name,
    ...(source.durationMs !== undefined ? { durationMs: source.durationMs } : {}),
    canonicalHandle: source.canonicalHandle,
    currentSha256: source.currentSha256,
  })
  const reportItems = []
  const upgradeProposals = new Map()

  for (const item of envelope.project.mediaLibrary.items) {
    signal?.throwIfAborted()
    const explicitHandle = normalizeMediaHandle(item.omnimuxSource?.handle, binding?.workspaceId)
    const derivedHandle = explicitHandle ?? mediaHandleOf(item, binding?.workspaceId)
    const expectedDigest = mediaContentDigest(item)
    const probeHandle = derivedHandle && expectedDigest ? { ...derivedHandle, sha256: expectedDigest } : derivedHandle
    const st = probeHandle ? await safeResolverStat(resolver, probeHandle, auth, signal) : undefined
    const candidates = matchUpstreamCandidates(item, upstreamSources, {
      workspaceId: binding?.workspaceId, handle: derivedHandle, canonicalHandle: st?.canonicalHandle, expectedDigest,
    })
    const matchedSource = candidates.length === 1 ? candidates[0] : undefined
    const suggestedSource = upstreamSuggestion(matchedSource)
    // The old handle may still point to a file used by a different output.
    const localSource = st?.status === 'ok' || st?.status === 'digest_mismatch' ? st : undefined
    const current = matchedSource ?? localSource
    const drifted = current?.currentSha256 && (matchedSource
      ? expectedDigest && current.currentSha256 !== expectedDigest
      : localSource.status === 'digest_mismatch')
    const ambiguous = candidates.length > 1 || (matchedSource && !durationCompatible(item, matchedSource))
    let report
    if (drifted) {
      report = {
        reconcileState: 'source_drifted',
        recoverable: false,
        expectedSha256: expectedDigest,
        currentSha256: current.currentSha256,
        canonicalHandle: current.canonicalHandle,
        ...suggestedSource,
      }
    } else if (current?.canonicalHandle && current.currentSha256 && (expectedDigest || !ambiguous)) {
      report = {
        reconcileState: expectedDigest ? 'online_exact' : 'legacy_unsigned_exact',
        recoverable: true,
        currentSha256: current.currentSha256,
        canonicalHandle: current.canonicalHandle,
        ...suggestedSource,
      }
      if (!expectedDigest || !sameHandle(explicitHandle, current.canonicalHandle) || (matchedSource && legacyLocatorId(item))) {
        upgradeProposals.set(item.id, {
          reason: expectedDigest ? 'persist_handle' : 'legacy_unsigned_exact',
          canonicalHandle: current.canonicalHandle,
          currentSha256: current.currentSha256,
          suggestedSourceNodeId: matchedSource?.sourceNodeId,
          outputIndex: matchedSource?.outputIndex,
        })
      }
    } else if (ambiguous) {
      report = { reconcileState: 'legacy_ambiguous', recoverable: false, candidates: candidates.map(summarizeUpstream) }
    } else {
      report = { reconcileState: 'missing_unlinked', recoverable: false }
    }
    reportItems.push({ mediaId: item.id, name: item.name, type: item.type, ...report })
  }

  const upstreamSummaries = upstreamSources.map(summarizeUpstream)
  function unimportedUpstreamsFor(items) {
    const matchedUpstreamKeys = new Set(items.filter(item => item.suggestedSourceNodeId)
      .map(item => `${item.suggestedSourceNodeId}:${item.suggestedOutputIndex}`))
    return upstreamSummaries.filter(source => !matchedUpstreamKeys.has(upstreamKeyOf(source)))
  }

  if (mode === 'inspect') {
    return {
      projectId: id,
      revision: envelope.revision,
      upgradedMediaIds: [],
      importedMediaIds: [],
      items: reportItems,
      unimportedUpstreams: unimportedUpstreamsFor(reportItems),
      upstreamSources: upstreamSummaries,
    }
  }

  // `mode === 'apply'`: compute concrete item upgrades and optional upstream imports.
  const updates = new Map()
  const importRequests = new Map()
  if (actions === undefined) {
    for (const [mediaId, proposal] of upgradeProposals.entries()) {
      updates.set(mediaId, proposal)
    }
  } else {
    for (const action of actions) {
      if (!action || typeof action !== 'object') {
        throw ClipDomainError.invalidJson('Each reconcile action must be an object.')
      }
      if (action.action === 'import_upstream') {
        const outputIndex = action.outputIndex === undefined ? 0 : action.outputIndex
        const source = upstreamSources.find((src) => src.sourceNodeId === action.sourceNodeId && src.outputIndex === outputIndex)
        if (!source) throw new ClipDomainError('media-not-found', 'Requested upstream canvas source was not found.')
        importRequests.set(upstreamKeyOf(source), source)
        continue
      }
      if (!isReferenceId(action.mediaId)) {
        throw ClipDomainError.invalidJson('Each reconcile action requires a valid mediaId.')
      }
      const targetItem = envelope.project.mediaLibrary.items.find((row) => row.id === action.mediaId)
      if (!targetItem) throw new ClipDomainError('media-not-found', `Media item not found: ${action.mediaId}`)
      if (action.action === 'auto_upgrade_legacy') {
        const proposal = upgradeProposals.get(action.mediaId)
        if (proposal) updates.set(action.mediaId, proposal)
      } else if (action.action === 'sync_from_upstream') {
        const outputIndex = action.outputIndex === undefined ? 0 : action.outputIndex
        const source = upstreamSources.find((src) => src.sourceNodeId === action.sourceNodeId && src.outputIndex === outputIndex)
        if (!source) throw new ClipDomainError('media-not-found', 'Requested upstream canvas source was not found.')
        if (source.materialType !== targetItem.type) {
          throw new ClipDomainError('unsupported-media', 'Upstream source media type does not match the target item.')
        }
        updates.set(action.mediaId, {
          reason: 'sync_from_upstream',
          canonicalHandle: source.canonicalHandle,
          currentSha256: source.currentSha256,
          suggestedSourceNodeId: source.sourceNodeId,
          outputIndex: source.outputIndex,
        })
      } else if (action.action === 'rebind_handle') {
        const normalized = normalizeMediaHandle(action.handle, binding?.workspaceId)
        if (!normalized) throw new ClipDomainError('invalid-media-handle', 'rebind_handle requires a valid MediaHandle v1.')
        const st = await safeResolverStat(resolver, normalized, auth, signal)
        if (st.status !== 'ok' || !st.canonicalHandle || !st.currentSha256) {
          throw new ClipDomainError(
            st.status === 'digest_mismatch' ? 'media-version-mismatch' : st.status === 'access_denied' ? 'access-denied' : 'media-not-found',
            'Target handle could not be verified.',
          )
        }
        updates.set(action.mediaId, {
          reason: 'rebind_handle',
          canonicalHandle: st.canonicalHandle,
          currentSha256: st.currentSha256,
        })
      } else {
        throw ClipDomainError.invalidJson(`Unsupported reconcile action: ${String(action.action)}`)
      }
    }
  }

  const nextItems = envelope.project.mediaLibrary.items.map((item) => {
    const patch = updates.get(item.id)
    return patch ? buildUpgradedMediaItem(item, patch) : item
  })
  const importedMediaIds = []
  const importReports = []
  const workspaceId = binding?.workspaceId
  for (const [sourceKey, source] of importRequests) {
    const stableId = upstreamSourceId(source.canonicalHandle.workspaceId, sourceKey)
    const versionItems = nextItems.filter(item => item.type === source.materialType && mediaContentDigest(item) === source.currentSha256)
    const recorded = versionItems.filter(item => recordedUpstreamId(item, workspaceId, mediaHandleOf(item, workspaceId)) === stableId)
    const canRepair = (item) => {
      const proposal = upgradeProposals.get(item.id)
      return !updates.has(item.id) && proposal?.reason === 'persist_handle'
        && proposal.suggestedSourceNodeId === source.sourceNodeId && proposal.outputIndex === source.outputIndex
    }
    let imported = recorded.find(item => sameHandle(item.omnimuxSource?.handle, source.canonicalHandle))
    // A tracked output may move onto a file already used by a standalone item.
    let repairTarget = imported ? undefined : recorded.find(canRepair)
    if (!imported && !repairTarget) {
      imported = versionItems.find(item => {
        const handle = item.omnimuxSource?.handle
        if (!sameHandle(handle, source.canonicalHandle)) return false
        const candidates = matchUpstreamCandidates(item, upstreamSources, {
          workspaceId, handle, expectedDigest: source.currentSha256,
        })
        return candidates.length === 1 && upstreamKeyOf(candidates[0]) === sourceKey
      })
      if (imported) {
        if (canRepair(imported)) repairTarget = imported
      } else {
        repairTarget = versionItems.find(canRepair)
      }
    }
    if (repairTarget) {
      const proposal = upgradeProposals.get(repairTarget.id)
      // An explicit import also records the chosen output on a legacy locator.
      const repair = recorded.includes(repairTarget) ? proposal : { ...proposal, reason: 'sync_from_upstream' }
      imported = buildUpgradedMediaItem(repairTarget, repair)
      nextItems[nextItems.indexOf(repairTarget)] = imported
      updates.set(repairTarget.id, repair)
    }
    if (imported) {
      importedMediaIds.push(imported.id)
      continue
    }
    const mediaId = `media_${randomUUID().replace(/-/g, '').slice(0, 16)}`
    const durationSec = typeof source.durationMs === 'number' && Number.isFinite(source.durationMs) ? source.durationMs / 1000 : 0
    const safeUrl = projectAssetUrlOf(source.canonicalHandle)
    importedMediaIds.push(mediaId)
    nextItems.push({
      id: mediaId,
      name: source.name || mediaId,
      type: source.materialType,
      fileHandle: null,
      blob: null,
      missing: true,
      isPlaceholder: true,
      metadata: {
        duration: durationSec,
        width: 0,
        height: 0,
        frameRate: 0,
        codec: '',
        sampleRate: 0,
        channels: 0,
        fileSize: source.canonicalHandle.size ?? 0,
        hasVideo: source.materialType === 'video',
        hasAudio: source.materialType === 'audio',
      },
      omnimuxSource: {
        id: stableId,
        version: `sha256:${source.currentSha256}`,
        digest: source.currentSha256,
        handle: source.canonicalHandle,
        ...(safeUrl ? { url: safeUrl } : {}),
      },
      sourceRef: {
        kind: 'indexeddb',
        key: mediaId,
        digest: source.currentSha256,
      },
    })
    importReports.push({
      mediaId,
      name: source.name || mediaId,
      type: source.materialType,
      reconcileState: 'online_exact',
      recoverable: true,
      currentSha256: source.currentSha256,
      canonicalHandle: source.canonicalHandle,
      suggestedSourceNodeId: source.sourceNodeId,
      suggestedOutputIndex: source.outputIndex,
      imported: true,
    })
  }

  let saved
  if (updates.size > 0 || importReports.length > 0) {
    if (expectedRevision !== undefined && envelope.revision !== expectedRevision) {
      throw ClipDomainError.revisionConflict(envelope.revision)
    }
    const nextProject = {
      ...envelope.project,
      mediaLibrary: { ...envelope.project.mediaLibrary, items: nextItems },
    }
    saved = store.save(id, nextProject, {
      expectedRevision: envelope.revision,
      revision: envelope.revision + 1,
      binding,
      backupCurrent: true,
    })
  } else {
    saved = store.load(id)
    if (saved.revision !== envelope.revision) throw ClipDomainError.revisionConflict(saved.revision)
  }
  // A previous apply may have saved the project before the canvas pointer failed.
  if (binding && (draftRevision ?? 0) < saved.revision) {
    workflow.saveDraft({ ...binding, revision: saved.revision })
  }
  const upgradedMediaIds = [...updates.keys()]
  const updatedMediaById = new Map(saved.project.mediaLibrary.items.map(item => [item.id, item]))
  const updatedReportItems = [
    ...reportItems.map((entry) => {
      const patch = updates.get(entry.mediaId)
      if (!patch) return entry
      const candidates = matchUpstreamCandidates(updatedMediaById.get(entry.mediaId), upstreamSources, {
        workspaceId: binding?.workspaceId, handle: patch.canonicalHandle, expectedDigest: patch.currentSha256,
      })
      return {
        mediaId: entry.mediaId,
        name: entry.name,
        type: entry.type,
        ...upstreamSuggestion(candidates.length === 1 ? candidates[0] : undefined),
        reconcileState: 'online_exact',
        recoverable: true,
        currentSha256: patch.currentSha256,
        canonicalHandle: patch.canonicalHandle,
        upgraded: true,
      }
    }),
    ...importReports,
  ]
  return {
    projectId: id,
    baseRevision: envelope.revision,
    revision: saved.revision,
    upgradedMediaIds,
    importedMediaIds,
    items: updatedReportItems,
    unimportedUpstreams: unimportedUpstreamsFor(updatedReportItems),
    upstreamSources: upstreamSummaries,
    ...(updates.size || importedMediaIds.length ? { project: saved.project } : {}),
  }
}
