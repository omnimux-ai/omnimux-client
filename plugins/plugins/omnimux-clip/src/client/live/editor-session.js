import { isClipRevision } from '../../errors.js'
import { LiveClipError, fromHost, syncDisposition } from './persistence.js'
import {
  isClipEntryFullscreenPreserved,
  subscribeClipFullscreenGuard,
  syncClipFullscreenState,
} from './fullscreen-guard.js'

export const STUDIO_TAB = 'omnimux-clip:studio'
export const CANVAS_TAB = 'omnimux-workflow:canvas'
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const WAITING = Object.freeze({ phase: 'hidden' })
const bindingMatches = (left, right) => left?.workspaceId === right?.workspaceId
  && left?.nodeId === right?.nodeId && left?.projectId === right?.projectId
const awaitingConnection = code => code === 'EDITOR_OFFLINE' || code === 'WINDOW_UNAUTHORIZED'

function mediaChangedSince(base, current, mediaId) {
  const readSource = record => {
    const item = record.project.mediaLibrary?.items?.find(row => row.id === mediaId)
    return JSON.stringify([item?.id, item?.type, item?.omnimuxSource, item?.sourceRef, item?.sourceFile, item?.nativeSource])
  }
  return base.media?.[mediaId] !== current.media?.[mediaId] || readSource(base) !== readSource(current)
}

export function assertProjectId(id) {
  if (!ID.test(id ?? '')) throw new LiveClipError('invalid-id', 'Enter a valid Clip project ID.')
  return id
}

function matchesAtSite(left, right) {
  return Boolean(left && right && left.entry.id === right.entry.id && left.sessionId === right.sessionId
    && left.tabInstanceId === right.tabInstanceId && left.projectId === right.projectId
    && left.mediaReturnId === right.mediaReturnId && bindingMatches(left.binding, right.binding))
}

/** Serializes ownership and writes for the two native entry points in this renderer. */
export function createEditorSession({ storage, native, workbench, document, onError, onVisibility, onRelease, debounce = 1500, fullscreenGraceMs }) {
  const entries = new Map()
  const listeners = new Set()
  const studioProjects = new Map()
  const retainedCanvases = new Map()
  let view = WAITING
  let desired = null
  let current = null
  let wanted = 0
  let work = Promise.resolve()
  let saveTimer
  let disposed = false
  let failed = null
  let pendingNative = null

  const activeSessionId = () => workbench()?.getActiveSurface?.()?.sessionId
  const inConversation = owner => activeSessionId() === owner.site.sessionId

  function publish(next) {
    view = next
    for (const listener of listeners) listener()
  }

  function show(owner) {
    if (disposed || current !== owner) return
    if (owner.token.signal.aborted) {
      if (!desired) return publish(WAITING)
      const canRecover = inConversation(owner)
      publish({
        id: desired.entry.id,
        phase: 'blocked',
        title: canRecover ? owner.record?.project.name : undefined,
        status: canRecover ? owner.status : 'saveFailed',
        conflict: canRecover && Boolean(owner.conflict),
        resolving: owner.resolving || owner.handingOff,
        retryable: canRecover && owner.handoffBlocked,
      })
      return
    }
    publish({
      id: owner.site.entry.id,
      phase: owner.record ? 'editing' : 'welcome',
      projectId: owner.record?.project.id,
      title: owner.record?.project.name,
      revision: owner.record?.revision,
      token: owner.token,
      status: owner.status,
      ...(owner.site.mode === 'standalone' && owner.site.mediaReturnId ? { mediaReturnId: owner.site.mediaReturnId } : {}),
      ...(owner.ingesting && !owner.conflict ? { ingesting: true } : {}),
      ...(owner.conflict ? { conflict: true } : {}),
      ...(owner.resolving ? { resolving: true } : {}),
    })
  }

  function enqueue(callback) {
    const result = work.then(callback)
    work = result.catch(error => { onError?.(error) })
    return result
  }

  function findFullscreenOwnerEntryId(node) {
    for (const entry of entries.values()) {
      if (entry.containsNode?.(node)) return entry.id
    }
    return null
  }

  function syncFullscreen() {
    if (disposed) return
    syncClipFullscreenState(document, {
      findOwnerEntryId: findFullscreenOwnerEntryId,
      hasEntryId: (id) => entries.has(id),
      ...(fullscreenGraceMs !== undefined ? { graceMs: fullscreenGraceMs } : {}),
    })
  }

  function isVisibilityPreserved() {
    return Boolean(
      document?.visibilityState === 'hidden'
      && current
      && !current.token.signal.aborted
      && isClipEntryFullscreenPreserved(document, current.site.entry),
    )
  }

  function readSite() {
    if (disposed) return null
    syncFullscreen()
    const documentHidden = document?.visibilityState === 'hidden'
    const surface = workbench()?.getActiveSurface?.()
    if (!surface?.panelOpen || !surface.instanceId || !surface.sessionId || surface.sessionId === 'default') return null
    const { tabId, instanceId: tabInstanceId, sessionId } = surface
    for (const entry of entries.values()) {
      if (entry.tabId !== tabId || !entry.isVisible() || (entry.tabInstanceId && entry.tabInstanceId !== tabInstanceId)) continue
      if (entry.sessionId && entry.sessionId !== sessionId) continue
      if (documentHidden && !isClipEntryFullscreenPreserved(document, entry)) continue
      const shared = { entry, sessionId, tabInstanceId, mode: entry.mode }
      if (entry.mode === 'canvas') {
        const canvas = entry.getCanvas()
        if (!canvas?.workspaceId || !canvas?.nodeId || !ID.test(canvas.projectId ?? '')) continue
        return {
          ...shared, projectId: canvas.projectId, title: canvas.nodeTitle, draftSchema: canvas.draftSchema,
          hasUpstream: Object.values(canvas.upstreamInputs ?? {}).some(items => Array.isArray(items) && items.length > 0),
          mediaReturnId: canvas.mediaReturn?.requestId,
          hasReturnedMedia: Object.values(canvas.mediaReturn?.upstreamInputs ?? {}).some(items => Array.isArray(items) && items.length > 0),
          binding: { workspaceId: canvas.workspaceId, nodeId: canvas.nodeId, projectId: canvas.projectId },
        }
      }
      const key = JSON.stringify([sessionId, tabInstanceId])
      const request = entry.getStudioRequest()
      let saved = studioProjects.get(key)
      if (request?.projectId && ID.test(request.projectId) && (!saved || (request.key && request.key !== saved.consumedRequestKey))) {
        saved = {
          projectId: request.projectId,
          consumedRequestKey: request.key,
          mediaReturnId: request.mediaReturn === true && ID.test(request.key) ? request.key : undefined,
        }
        studioProjects.set(key, saved)
        storage.clearQueuedStudioProject?.(sessionId, request.projectId)
      }
      if (!saved) {
        const remembered = storage.studioProject?.(key) ?? storage.consumeQueuedStudioProject?.(sessionId) ?? undefined
        saved = { projectId: remembered, consumedRequestKey: request?.key }
        studioProjects.set(key, saved)
      }
      return { ...shared, projectId: saved.projectId, studioKey: key, mediaReturnId: saved.mediaReturnId }
    }
    return null
  }

  function owns(owner, { requireProject = true } = {}) {
    return Boolean(owner && current === owner && !owner.token.signal.aborted && !owner.resolving
      && matchesAtSite(owner.site, readSite())
      && (!requireProject || owner.record && native.projectId() === owner.record.project.id))
  }

  function capture(owner) {
    if (!owner.record || native.projectId() !== owner.record.project.id) return false
    const snapshot = native.capture()
    if (!snapshot || snapshot.project.id !== owner.record.project.id || snapshot.fingerprint === owner.fingerprint) return false
    owner.fingerprint = snapshot.fingerprint
    owner.record = {
      ...owner.record,
      project: snapshot.project,
      media: snapshot.media,
      revision: owner.record.revision + 1,
      updatedAt: new Date().toISOString(),
    }
    return true
  }

  function needsSave(owner) {
    return owner.record?.revision > owner.record?.localBaseRevision
  }

  function cancelSave() {
    clearTimeout(saveTimer)
    saveTimer = undefined
  }

  function scheduleSave(owner) {
    cancelSave()
    saveTimer = setTimeout(() => {
      saveTimer = undefined
      if (owns(owner) && needsSave(owner)) void save(owner)
    }, debounce)
  }

  function scheduleRemainingSave(owner) {
    if (!saveTimer && owns(owner) && needsSave(owner) && !owner.conflict && !owner.retryOnViewport) scheduleSave(owner)
  }

  async function flush(owner, receipt, canWrite = () => true, initialDraft = null) {
    if (!owner.record) return { persisted: true, synchronized: true }
    const snapshot = owner.record
    await storage.writeLocal(snapshot, receipt)
    if (owner.conflict) return { persisted: true, synchronized: false, conflict: true }
    if (snapshot.revision <= snapshot.localBaseRevision) return { persisted: true, synchronized: true }
    if (!canWrite()) return { persisted: true, synchronized: false }
    if (snapshot.binding && !inConversation(owner)) {
      owner.status = 'saveFailed'
      owner.retryOnViewport = true
      show(owner)
      return { persisted: true, synchronized: false }
    }
    owner.status = 'saving'
    owner.retryOnViewport = false
    show(owner)
    let outgoing = snapshot
    if (typeof storage.uploadMediaBytes === 'function') {
      const pendingItems = (snapshot.project?.mediaLibrary?.items ?? []).filter(item => {
        if (item.omnimuxSource?.handle || item.omnimuxSource?.url || item.missing || item.isPlaceholder) return false
        const blob = snapshot.media?.[item.id]
        return blob instanceof Blob && blob.size > 0
      })
      if (pendingItems.length > 0) {
        const uploadedSources = new Map()
        try {
          for (const item of pendingItems) {
            if (!canWrite()) return { persisted: true, synchronized: false }
            const blob = snapshot.media[item.id]
            const uploaded = await storage.uploadMediaBytes(snapshot.project.id, item.id, blob, {
              name: item.sourceFile?.name || item.name,
              mimeType: blob.type,
              binding: snapshot.binding,
            })
            if (uploaded?.handle && uploaded.sha256) {
              const handle = uploaded.handle
              const stableId = item.omnimuxSource?.id
                ?? (handle.scope === 'project-asset' ? `project:${handle.workspaceId}:${handle.assetId ?? handle.rel}` : `vault:${uploaded.sha256}`)
              uploadedSources.set(item.id, {
                id: stableId,
                version: `sha256:${uploaded.sha256}`,
                digest: uploaded.sha256,
                handle,
                ...(uploaded.url ? { url: uploaded.url } : {}),
              })
            }
          }
        } catch (error) {
          owner.retryOnViewport = awaitingConnection(error.code)
          owner.status = owner.retryOnViewport ? 'offline' : 'saveFailed'
          show(owner)
          return { persisted: true, synchronized: false }
        }
        if (uploadedSources.size > 0) {
          const patchItems = items => items.map(item => {
            const nextSource = uploadedSources.get(item.id)
            if (!nextSource || item.omnimuxSource?.handle) return item
            return {
              ...item,
              omnimuxSource: nextSource,
              sourceRef: { ...item.sourceRef, kind: 'indexeddb', key: item.id, digest: nextSource.digest },
            }
          })
          outgoing = {
            ...snapshot,
            project: {
              ...snapshot.project,
              mediaLibrary: { ...snapshot.project.mediaLibrary, items: patchItems(snapshot.project.mediaLibrary.items) },
            },
          }
          for (const [mediaId, nextSource] of uploadedSources.entries()) {
            native.attachMediaHandle?.(snapshot.project.id, mediaId, nextSource)
          }
          if (owner.record === snapshot) {
            const refreshed = native.capture?.()
            if (refreshed?.project?.id === snapshot.project.id) owner.fingerprint = refreshed.fingerprint
            owner.record = outgoing
          } else if (owner.record?.project?.id === snapshot.project.id) {
            owner.record = {
              ...owner.record,
              project: {
                ...owner.record.project,
                mediaLibrary: { ...owner.record.project.mediaLibrary, items: patchItems(owner.record.project.mediaLibrary.items) },
              },
            }
          }
          await storage.writeLocal(outgoing, receipt)
        }
      }
    }
    if (initialDraft) {
      // A canceled handoff keeps an unsent first save eligible when the same Studio resumes.
      if (!canWrite()) return { persisted: true, synchronized: false }
      if (pendingNative === initialDraft) pendingNative = null
    }
    let result
    try {
      result = await storage.writeHost(outgoing)
    } catch (error) {
      if (error.code === 'REVISION_CONFLICT' || error.code === 'revision-conflict') {
        try {
          const remote = await storage.readHost(snapshot.project.id)
          owner.conflict = remote ?? { revision: 0 }
          owner.status = undefined
          return { persisted: true, synchronized: false, conflict: true }
        } catch (readError) {
          error = readError
        }
      }
      owner.retryOnViewport = awaitingConnection(error.code)
      owner.status = owner.retryOnViewport ? 'offline' : 'saveFailed'
      return { persisted: true, synchronized: false }
    } finally {
      if (!result) show(owner)
    }
    owner.record = { ...owner.record, localBaseRevision: result.revision }
    await storage.writeLocal(owner.record)
    owner.status = owner.record.revision > result.revision ? undefined : 'saved'
    show(owner)
    return { persisted: true, synchronized: true }
  }

  async function tryFlush(owner, receipt, canWrite) {
    const revision = owner.record?.revision
    let saved
    try {
      saved = await flush(owner, receipt, canWrite)
      return saved
    } catch (error) {
      owner.status = 'saveFailed'
      show(owner)
      onError?.(error)
      return { persisted: false, synchronized: false }
    } finally {
      if (saved?.synchronized || owner.record?.revision > revision) scheduleRemainingSave(owner)
    }
  }

  function save(owner = current, receipt) {
    if (current !== owner || !owner?.record) return Promise.resolve({ persisted: false, synchronized: false })
    if (ownedNativeProject(owner) && !owner.resolving) capture(owner)
    return enqueue(() => current === owner
      ? tryFlush(owner, receipt)
      : { persisted: false, synchronized: false })
  }

  async function syncBeforeRelease(owner, canWrite) {
    if (!owner.record) return true
    if (ownedNativeProject(owner)) capture(owner)
    do {
      const saved = await tryFlush(owner, undefined, canWrite)
      if (!saved.persisted || !saved.synchronized) return false
      if (ownedNativeProject(owner)) capture(owner)
    } while (needsSave(owner))
    return true
  }

  function ownedNativeProject(owner) {
    return current === owner && native.projectId() === owner.record?.project.id
  }

  function rememberCanvas(site) {
    if (site.mode !== 'canvas' || !site.sessionId) return
    const anchor = site.entry.getCanvasAnchor?.()
    if (anchor) retainedCanvases.set(site.sessionId, { site, anchor })
  }

  function clearRetainedCanvas(sessionId) {
    if (sessionId) retainedCanvases.delete(sessionId)
    else retainedCanvases.clear()
  }

  function retainedCanvasBinding(sessionId) {
    const retained = sessionId ? retainedCanvases.get(sessionId) : null
    if (!retained) return null
    const { site, anchor } = retained
    if (entries.get(site.entry.id) !== site.entry || site.entry.getCanvasAnchor?.() !== anchor
      || !bindingMatches(site.entry.getCanvas(), site.binding)) {
      retainedCanvases.delete(sessionId)
      return null
    }
    return site.sessionId === sessionId && activeSessionId() === sessionId ? site.binding : null
  }

  async function openSite(site, version) {
    const stillDesired = () => version === wanted && matchesAtSite(site, readSite()) && !disposed
    if (!stillDesired()) return
    const token = new AbortController()
    const owner = { site, token, record: null, fingerprint: '', status: undefined, conflict: null, revisionEpoch: 0 }
    const pending = pendingNative?.record.project.id === site.projectId && pendingNative?.studioKey === site.studioKey
      ? pendingNative
      : null
    const opening = pending?.record
    let pendingDraft = Boolean(site.projectId)
    try {
      if (!site.projectId) {
        await native.welcome(stillDesired)
        if (!stillDesired()) return
        current = owner
        show(owner)
        onVisibility?.()
        return
      }
      const local = await storage.readLocal(site.projectId)
      pendingDraft = Boolean(opening || local && local.revision > local.localBaseRevision)
      if (!stillDesired()) return
      // A new local ID starts with a revision-zero write. The Host still checks for concurrent saves.
      const firstSave = pending?.firstSave && local?.revision === opening.revision
        && local.localBaseRevision === 0 && !local.binding
      let host
      try {
        if (!firstSave) host = await storage.readHost(site.projectId)
        if (site.binding && stillDesired() && ((!host && !local) || (host && !host.binding))) host = await storage.materialize(site)
      } catch (error) {
        if (!awaitingConnection(error.code) || (!local && !opening)) throw error
        owner.status = 'offline'
        owner.retryOnViewport = true
      }
      if (!stillDesired()) return
      if (host && !bindingMatches(host.binding, site.binding)) {
        throw new LiveClipError('AMBIGUOUS_TARGET', 'The saved project belongs to another editor binding.')
      }
      if (local && !bindingMatches(local.binding, site.binding)) {
        throw new LiveClipError('AMBIGUOUS_TARGET', 'The local draft belongs to another editor binding.')
      }
      const disposition = owner.status === 'offline' ? 'offline' : syncDisposition(local, host)
      if (disposition === 'conflict') owner.conflict = host ?? { revision: 0 }
      if (['offline', 'push', 'retry', 'conflict'].includes(disposition)) owner.record = local ?? opening
      else if (host) {
        const needsReconcile = typeof storage.reconcileMedia === 'function'
          && (host.project?.mediaLibrary?.items ?? []).some(item => !item.omnimuxSource?.handle || item.missing || item.isPlaceholder)
        if (needsReconcile) {
          try {
            const reconciled = await storage.reconcileMedia(site.projectId, { mode: 'apply', binding: site.binding })
            if (!stillDesired()) return
            if (reconciled?.upgradedMediaIds?.length && reconciled.project && isClipRevision(reconciled.revision)) {
              host = { ...host, revision: reconciled.revision, project: reconciled.project }
            }
          } catch (error) {
            console.warn('[Clip] Host media reconcile before load failed.', error?.code ?? error?.name)
          }
        }
        owner.record = fromHost(host, local)
      }
      else owner.record = opening ?? local
      if (!owner.record) throw new LiveClipError('not-found', 'The Clip project does not exist.')
      await native.load(owner.record, stillDesired)
      if (!stillDesired()) return
      // Loading can rehydrate local media handles without an editorial change.
      const loaded = native.capture()
      owner.fingerprint = loaded.fingerprint
      owner.revisionEpoch = isClipRevision(local?.revisionEpoch) ? local.revisionEpoch : 0
      owner.record = { ...owner.record, project: loaded.project, media: loaded.media, revisionEpoch: owner.revisionEpoch }
      owner.ingesting = site.hasReturnedMedia || site.hasUpstream && !loaded.project.omnimuxCanvasInitialized
      if (!firstSave && pendingNative === pending) pendingNative = null
      await flush(owner, undefined, stillDesired, firstSave ? pending : null)
      if (!stillDesired()) return
      current = owner
      rememberCanvas(site)
      if (site.studioKey) storage.rememberStudioProject?.(site.studioKey, site.projectId)
      failed = null
      show(owner)
      onVisibility?.()
    } catch (error) {
      if (!stillDesired()) return
      failed = { site, code: error.code, pendingDraft: pendingDraft || Boolean(owner.record?.revision > owner.record?.localBaseRevision) }
      publish({ id: site.entry.id, phase: 'error', code: error.code, canExit: !failed.pendingDraft })
      onError?.(error)
    }
  }

  function freeze(owner) {
    if (owner.token.signal.aborted) return
    if (!owner.resolving) capture(owner)
    owner.token.abort(new LiveClipError('EDITOR_NOT_VISIBLE', 'The original editor is no longer active.'))
    native.suspend()
  }

  function resume(owner) {
    if (!matchesAtSite(owner.site, desired)) return false
    owner.token = new AbortController()
    owner.handoffBlocked = false
    rememberCanvas(owner.site)
    show(owner)
    scheduleRemainingSave(owner)
    onVisibility?.()
    return true
  }

  async function advance(retry = false, canWrite) {
    if (disposed) return
    const previous = current
    if (previous) {
      if (!previous.token.signal.aborted || resume(previous)) return
      if (previous.handoffBlocked && !retry) return
      previous.handingOff = true
      show(previous)
      let synchronized
      try {
        synchronized = await syncBeforeRelease(previous, canWrite)
      } finally {
        previous.handingOff = false
      }
      if (disposed || resume(previous)) return
      if (!synchronized) {
        previous.handoffBlocked = true
        show(previous)
        return
      }
      await onRelease?.(previous)
      current = null
    }
    if (disposed || failed) return
    publish(desired ? { id: desired.entry.id, phase: 'loading' } : WAITING)
    if (desired) await openSite(desired, wanted)
  }

  function reconcile() {
    if (disposed) return
    retainedCanvasBinding(activeSessionId())
    const site = readSite()
    if (matchesAtSite(site, desired) || (!site && !desired)) {
      if (site && matchesAtSite(current?.site, site) && !current.token.signal.aborted) rememberCanvas(site)
      return
    }
    desired = site
    wanted++
    failed = null
    cancelSave()
    if (current) {
      if (!matchesAtSite(current.site, site)) freeze(current)
      show(current)
    } else {
      publish(site ? { id: site.entry.id, phase: 'loading' } : WAITING)
    }
    onVisibility?.()
    void enqueue(() => advance())
  }

  function projectChanged(newlyCreated) {
    const owner = current
    if (owner?.adoptingMedia || !owns(owner, { requireProject: false })) return
    const id = native.projectId()
    if (owner.site.mode === 'standalone' && id && id !== owner.record?.project.id) {
      const snapshot = native.capture()
      const ownerSessionId = owner.site.sessionId && owner.site.sessionId !== 'default' ? owner.site.sessionId : undefined
      const created = {
        project: snapshot.project,
        media: snapshot.media,
        revision: 1,
        localBaseRevision: 0,
        updatedAt: new Date().toISOString(),
        ...(ownerSessionId ? { ownerSessionId } : {}),
      }
      const pending = { record: created, studioKey: owner.site.studioKey, firstSave: false }
      pendingNative = pending
      void enqueue(async () => {
        if (await storage.readLocal(id)) return
        await storage.writeLocal(created)
        pending.firstSave = newlyCreated === true
      })
      const saved = studioProjects.get(owner.site.studioKey)
      studioProjects.set(owner.site.studioKey, { ...saved, projectId: id })
      reconcile()
      return
    }
    if (capture(owner)) {
      owner.status = owner.status === 'offline' ? 'offline' : undefined
      show(owner)
      scheduleSave(owner)
    }
  }

  async function resolveConflict(choice) {
    const owner = current
    if (!owner?.conflict || owner.resolving || owner.handingOff || !inConversation(owner)) return false
    if (ownedNativeProject(owner)) capture(owner)
    cancelSave()
    owner.resolving = true
    native.suspend()
    show(owner)
    onVisibility?.()
    try {
      const resolved = await enqueue(async () => {
        const stillOwned = () => !disposed && current === owner && inConversation(owner)
        if (!stillOwned()) return false
        const draft = owner.record
        const host = await storage.readHost(draft.project.id)
        if (!stillOwned()) return false
        if ((host?.revision ?? 0) !== owner.conflict.revision) {
          owner.conflict = host ?? { revision: 0 }
          return false
        }
        if (host && !bindingMatches(host.binding, owner.site.binding)) throw new LiveClipError('AMBIGUOUS_TARGET', 'The project binding changed.')
        if (choice === 'local') {
          const revision = Math.max(draft.revision, (host?.revision ?? 0) + 1)
          const saved = await storage.writeHost(draft, { expectedRevision: host?.revision ?? 0, revision, backupCurrent: true })
          owner.record = { ...draft, revision: saved.revision, localBaseRevision: saved.revision }
        } else {
          if (!host || !['host', 'copy'].includes(choice)) throw new LiveClipError('not-found', 'The Host version is unavailable.')
          await storage.backupLocal(draft)
          if (!stillOwned()) return false
          if (choice === 'copy') {
            if (owner.copy?.draft !== draft) {
              const project = { ...draft.project, id: crypto.randomUUID() }
              owner.copy = { draft, record: { ...draft, project, binding: undefined, revision: 1, localBaseRevision: 0, revisionEpoch: 0 } }
            }
            const copy = owner.copy.record
            await storage.writeLocal(copy)
            if (!stillOwned()) return false
            const saved = await storage.writeHost(copy)
            await storage.writeLocal({ ...copy, localBaseRevision: saved.revision })
          }
          const adopted = fromHost(host, draft)
          if (!stillOwned()) return false
          // The old owner holds the native store even while another tab is waiting.
          const keepsNativeStore = () => !disposed && current === owner
          await native.load(adopted, keepsNativeStore)
          if (!keepsNativeStore()) return false
          const loaded = native.capture()
          owner.revisionEpoch++
          owner.record = { ...adopted, project: loaded.project, media: loaded.media, revisionEpoch: owner.revisionEpoch }
          owner.fingerprint = loaded.fingerprint
          owner.copy = undefined
        }
        owner.conflict = null
        owner.retryOnViewport = false
        await storage.writeLocal(owner.record)
        owner.status = 'saved'
        return true
      })
      if (resolved && owner.token.signal.aborted) void enqueue(() => advance(true))
      return resolved
    } catch (error) {
      owner.status = awaitingConnection(error.code) ? 'offline' : 'saveFailed'
      return false
    } finally {
      owner.resolving = false
      show(owner)
      onVisibility?.()
    }
  }

  function retry() {
    if (current?.handoffBlocked && inConversation(current)) return enqueue(() => advance(true))
    if (!failed || !matchesAtSite(failed.site, readSite())) return
    failed = null
    return enqueue(() => advance())
  }

  function needsReconnect(sessionId) {
    if (disposed || !sessionId || activeSessionId() !== sessionId) return false
    if (failed?.site.sessionId === sessionId && awaitingConnection(failed.code)) return true
    const owner = current
    return Boolean(owner?.site.sessionId === sessionId && owner.retryOnViewport && !owner.resolving && !owner.conflict
      && owner.record?.revision > owner.record?.localBaseRevision)
  }

  function reconnect(sessionId = activeSessionId(), stillConnected = () => true) {
    if (!needsReconnect(sessionId) || !stillConnected()) return
    if (failed) return retry()
    const owner = current
    return enqueue(() => {
      if (current !== owner || !needsReconnect(sessionId) || !stillConnected()) return
      if (owner.token.signal.aborted) return advance(true, stillConnected)
      return tryFlush(owner, undefined, stillConnected)
    })
  }

  async function leaveEditor(owner, finish) {
    const { token } = owner
    const stillVisible = () => owner.token === token && !token.signal.aborted && ownedNativeProject(owner)
      && matchesAtSite(owner.site, readSite())
    cancelSave()
    owner.resolving = true
    native.suspend()
    show(owner)
    onVisibility?.()
    try {
      return await enqueue(async () => {
        if (!stillVisible() || !await syncBeforeRelease(owner, stillVisible) || !stillVisible()) return false
        await onRelease?.(owner)
        if (!stillVisible() || await finish(stillVisible) === false) return false
        reconcile()
        return true
      })
    } finally {
      owner.resolving = false
      show(owner)
      onVisibility?.()
    }
  }

  async function closeCanvas(binding, finish) {
    const site = readSite()
    if (!site?.binding || !bindingMatches(site.binding, binding)) return false
    const owner = current
    if (!owner && failed && !failed.pendingDraft && matchesAtSite(failed.site, site)) {
      if (finish() === false) return false
      reconcile()
      return true
    }
    if (!owns(owner) || owner.conflict || !bindingMatches(owner.site.binding, binding)) return false
    return leaveEditor(owner, finish)
  }

  async function leaveForMedia(owner, navigate) {
    if (!owns(owner) || owner.conflict || owner.ingesting) return false
    return leaveEditor(owner, navigate)
  }

  function inspectMediaReconcile() {
    const owner = current
    if (!owns(owner) || !owner.record?.project?.id || typeof storage.reconcileMedia !== 'function') {
      return Promise.reject(new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.'))
    }
    return enqueue(async () => {
      if (!owns(owner) || !owner.record?.project?.id) {
        throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.')
      }
      if (!owner.conflict && ownedNativeProject(owner) && !owner.resolving) {
        capture(owner)
        if (needsSave(owner)) await tryFlush(owner)
      }
      return storage.reconcileMedia(owner.record.project.id, {
        mode: 'inspect',
        binding: owner.site.binding,
      })
    })
  }

  async function enterMediaConflict(owner, projectId, { host, currentRevision } = {}) {
    if (disposed || !ownedNativeProject(owner)) return
    const remote = host?.project?.id === projectId ? host : await storage.readHost(projectId).catch(error => {
      onError?.(error)
    })
    if (disposed || !ownedNativeProject(owner)) return
    capture(owner)
    owner.conflict = remote ?? { revision: isClipRevision(currentRevision) ? currentRevision : 0 }
    owner.status = undefined
    show(owner)
    if (needsSave(owner)) await storage.writeLocal(owner.record).catch(error => { onError?.(error) })
  }

  function applyMediaReconcile(actions) {
    const owner = current
    if (!owns(owner) || !owner.record?.project?.id || typeof storage.reconcileMedia !== 'function') {
      return Promise.reject(new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.'))
    }
    return enqueue(async () => {
      if (!owns(owner) || owner.conflict || !owner.record?.project?.id) {
        throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.')
      }
      if (ownedNativeProject(owner) && !owner.resolving) capture(owner)
      if (needsSave(owner) && !await syncBeforeRelease(owner, () => owns(owner))) {
        throw new LiveClipError('REVISION_CONFLICT', 'Could not sync pending edits before relinking media.')
      }
      if (!owns(owner)) throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.')
      const base = owner.record
      const projectId = base.project.id
      let result
      try {
        result = await storage.reconcileMedia(projectId, {
          mode: 'apply',
          binding: owner.site.binding,
          expectedRevision: base.localBaseRevision,
          actions,
        })
      } catch (error) {
        if (error?.code === 'REVISION_CONFLICT' || error?.code === 'revision-conflict') {
          await enterMediaConflict(owner, projectId, { currentRevision: error.details?.currentRevision })
        }
        throw error
      }
      if (disposed || !ownedNativeProject(owner)) throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.')
      if (!isClipRevision(result?.revision)) throw new LiveClipError('EDIT_FAILED', 'Clip Host did not confirm the media revision.')
      const revision = result.revision
      // A legacy Host can confirm a no-op at our current revision, but cannot prove an advance.
      const receiptBase = result.baseRevision === undefined ? revision : result.baseRevision
      const matchesBase = receiptBase === base.localBaseRevision && revision >= receiptBase
      const mediaIds = new Set([...(result.upgradedMediaIds ?? []), ...(result.importedMediaIds ?? [])])
      let host = result.project ? { project: result.project, revision, binding: base.binding } : undefined
      const rejectReceipt = async () => {
        await enterMediaConflict(owner, projectId, { host, currentRevision: revision })
        throw new LiveClipError('REVISION_CONFLICT', 'The Clip project or media changed during reconciliation.')
      }
      if (!matchesBase) return rejectReceipt()
      if (!host && (revision !== base.localBaseRevision || mediaIds.size)) {
        host = await storage.readHost(projectId)
      }
      if (disposed || !ownedNativeProject(owner)) throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The Clip editor is not active.')
      capture(owner)
      const latest = owner.record
      const hostItems = host?.project?.mediaLibrary?.items?.filter(item => mediaIds.has(item.id)) ?? []
      if ((host && (host.revision !== revision || host.project?.id !== projectId))
        || (revision !== base.localBaseRevision && !hostItems.length) || hostItems.length !== mediaIds.size
        || hostItems.some(item => mediaChangedSince(base, latest, item.id))) {
        return rejectReceipt()
      }
      if (hostItems.length) {
        owner.adoptingMedia = true
        try {
          native.adoptMediaReconcile(projectId, hostItems)
        } finally {
          owner.adoptingMedia = false
        }
      }
      const snapshot = native.capture()
      owner.fingerprint = snapshot.fingerprint
      owner.record = {
        ...latest, project: snapshot.project, media: snapshot.media,
        revision: Math.max(latest.revision, revision + Number(latest.revision > latest.localBaseRevision)),
        localBaseRevision: revision,
      }
      await storage.writeLocal(owner.record)
      show(owner)
      scheduleRemainingSave(owner)
      return { projectId, binding: owner.site.binding, result: host && !result.project ? { ...result, project: host.project } : result }
    })
  }

  const unsubscribe = native.subscribe(projectChanged)
  const unsubscribeFullscreen = subscribeClipFullscreenGuard(document, () => reconcile())
  function selectStudioProject(projectId) {
    const site = readSite()
    if (!site || site.mode !== 'standalone' || !site.studioKey) return false
    const consumedRequestKey = studioProjects.get(site.studioKey)?.consumedRequestKey ?? site.entry.getStudioRequest?.()?.key
    if (projectId === null || projectId === undefined || projectId === '') {
      studioProjects.set(site.studioKey, { projectId: undefined, consumedRequestKey })
      storage.forgetStudioProject?.(site.studioKey)
      reconcile()
      return true
    }
    const cleanId = assertProjectId(projectId)
    studioProjects.set(site.studioKey, { projectId: cleanId, consumedRequestKey })
    storage.rememberStudioProject?.(site.studioKey, cleanId)
    storage.clearQueuedStudioProject?.(site.sessionId, cleanId)
    reconcile()
    return true
  }

  return {
    add(entry) {
      entries.set(entry.id, entry)
      reconcile()
      return () => {
        entries.delete(entry.id)
        reconcile()
      }
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => view,
    getOwner: () => current,
    getWaiting: () => work,
    reconcile,
    syncFullscreen,
    isVisibilityPreserved,
    save,
    selectStudioProject,
    inspectMediaReconcile,
    applyMediaReconcile,
    async finishIngestion() {
      const owner = current
      if (!owns(owner)) return
      await save(owner)
      if (!owns(owner)) return
      owner.ingesting = false
      show(owner)
      onVisibility?.()
    },
    resolveConflict,
    owns,
    capture,
    retry,
    closeCanvas,
    leaveForMedia,
    needsReconnect,
    reconnect,
    retainedCanvasBinding,
    clearRetainedCanvas,
    dispose() {
      if (disposed) return
      disposed = true
      const owner = current
      if (owner) {
        freeze(owner)
        void enqueue(async () => {
          if (current !== owner) return
          if (await syncBeforeRelease(owner)) await onRelease?.(owner)
          current = null
        })
      }
      entries.clear()
      retainedCanvases.clear()
      unsubscribe()
      unsubscribeFullscreen()
      cancelSave()
      listeners.clear()
    },
  }
}
