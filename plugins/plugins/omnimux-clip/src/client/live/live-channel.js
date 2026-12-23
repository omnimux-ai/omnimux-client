import { isClipRevision, isClipToken } from '../../errors.js'
import { isCanvasClipBinding } from '../clip-events.js'
import { CANVAS_TAB, STUDIO_TAB, assertProjectId } from './editor-session.js'
import { LiveClipError, liveError, requestClip } from './persistence.js'
import {
  PRESENCE_OPERATIONS,
  agentPresenceStore,
  extractPresenceFromCommand,
  extractPresenceFromResult,
} from '../presence/agentPresenceStore.js'

const HEARTBEAT_MS = 2000
const RECEIPT_AGE_MS = 10 * 60_000
const TERMINAL_RECEIPT_STATES = new Set(['succeeded', 'failed'])
const receiptExpired = (receipt, cutoff = Date.now() - RECEIPT_AGE_MS) => (receipt.deadlineAt ?? receipt.createdAt) <= cutoff
const TOKEN = /^[A-Za-z0-9_:-]{1,180}$/

const bindingMatches = (left, right) => left?.workspaceId === right?.workspaceId
  && left?.nodeId === right?.nodeId && left?.projectId === right?.projectId

export function createLiveChannel({ session, storage, native, execute, window, stage, getBetterSidebar, presence = agentPresenceStore }) {
  const pending = new Map()
  const inFlight = new Set()
  const handledQueuedOpens = new Set()
  const deferredVisibleOpens = new Map()
  const handlers = new Map()
  let catalogRegistration = null
  let events
  let detachEvents = []
  let detachViewport
  const activeSessionId = () => window.__omnimuxWorkbench?.getCurrentSessionId?.()
  let renewTask = null
  let leaseRegistration
  let registeredViewport
  let recoveryKey
  let consumedOpensKey
  let recovering
  let pulseTimer
  let active = true

  function post(action, body, windowId = events?.getWindowId?.()) {
    if (!events || !windowId) throw new LiveClipError('EDITOR_OFFLINE', 'The Clip editor is disconnected.')
    return requestClip(`/live/${action}`, {
      method: 'POST', body, fetcher: (path, init) => events.windowFetch(path, init, windowId),
      timeout: action === 'receipt' ? 12_000 : undefined,
    })
  }

  function editorReady(owner) {
    return session.owns(owner) && native.isEditorReady() && owner.site.entry.isEditorMounted?.() !== false && !owner.ingesting
  }

  function projection(mode) {
    const owner = session.getOwner()
    if (owner?.site.mode !== mode || !editorReady(owner)) return null
    const clip = {
      ...native.projection(owner.record.revision),
      mode,
      ...owner.site.binding,
      editorInstanceId: owner.site.entry.id,
      revisionEpoch: owner.revisionEpoch,
      ...(isClipToken(storage.writerId) ? { draftWriterId: storage.writerId } : {}),
      ...(owner.conflict ? { conflict: true } : {}),
    }
    return { view: mode === 'canvas' ? { extra: { clip } } : { kind: 'clip', extra: { clip } } }
  }

  async function release(owner) {
    if (leaseRegistration && leaseRegistration.owner === owner) leaseRegistration.cancelled = true
    presence.clear()
    native.clearShadowDrafts?.(owner?.record?.project?.id)
    catalogRegistration?.detach()
    catalogRegistration = null
    const lease = owner?.lease
    if (!lease) return
    owner.lease = null
    await releaseLease(lease)
  }

  async function releaseLease({ leaseId, windowId }) {
    try {
      await post('release', { leaseId }, windowId)
    } catch (error) {
      if (!['EDITOR_OFFLINE', 'WINDOW_UNAUTHORIZED', 'LEASE_INVALID'].includes(error.code)) {
        console.warn('[Clip] Could not release the editor lease.', error.code)
      }
    }
  }

  function updateContributors() {
    const wb = window.__omnimuxWorkbench
    const owner = session.getOwner()
    for (const [mode, tabId] of [['canvas', CANVAS_TAB], ['standalone', STUDIO_TAB]]) {
      const previous = handlers.get(mode)
      const wanted = owner?.site.mode === mode && session.owns(owner)
      if (previous && (!wanted || previous.wb !== wb)) {
        previous.detach()
        handlers.delete(mode)
      }
      if (wanted && !handlers.has(mode) && wb?.registerContextContributor) {
        const detach = wb.registerContextContributor(tabId, () => projection(mode), { merge: true })
        handlers.set(mode, { wb, detach })
      }
    }
    const catalogSession = owner && session.owns(owner) && editorReady(owner) && !owner.conflict
      ? owner.site.sessionId
      : null
    if (catalogRegistration && (catalogRegistration.wb !== wb || catalogRegistration.sessionId !== catalogSession)) {
      catalogRegistration.detach()
      catalogRegistration = null
    }
    if (catalogSession && !catalogRegistration && wb?.registerClipMentionCatalog && typeof native.mentionCatalog === 'function') {
      const detach = wb.registerClipMentionCatalog(catalogSession, () => {
        const current = session.getOwner()
        if (!current || !session.owns(current) || current.site.sessionId !== catalogSession || !editorReady(current) || current.conflict) {
          return null
        }
        return native.mentionCatalog(current.record.revision)
      })
      catalogRegistration = typeof detach === 'function' ? { wb, sessionId: catalogSession, detach } : null
    }
  }

  function compose(editorInstanceId) {
    const owner = session.getOwner()
    if (!active || owner?.site.entry.id !== editorInstanceId || !editorReady(owner) || owner.conflict) return
    const wb = window.__omnimuxWorkbench
    if (typeof wb?.ensureConversationVisible === 'function') {
      wb.ensureConversationVisible()
    } else {
      wb?.setConversationCollapsed?.(false)
      wb?.setFocus?.('split')
    }
    if (!editorReady(owner) || owner.conflict) return
    updateContributors()
    wb?.attachClipContext?.({ sessionId: owner.site.sessionId, editorInstanceId, signal: owner.token.signal })
  }

  function notifyWorkbenchContext() {
    const owner = session.getOwner()
    if (owner && session.owns(owner) && editorReady(owner) && !owner.conflict) {
      window.__omnimuxWorkbench?.notifyClipContextChanged?.(owner.site.sessionId)
    }
  }

  function changed({ immediate = false } = {}) {
    if (!active) return
    if (immediate) {
      clearTimeout(pulseTimer)
      pulseTimer = undefined
      updateContributors()
      notifyWorkbenchContext()
      if (events?.getWindowId?.()) void events.pushViewport?.()
      void renew()
    } else if (!pulseTimer) {
      pulseTimer = setTimeout(() => {
        pulseTimer = undefined
        updateContributors()
        notifyWorkbenchContext()
        const owner = session.getOwner()
        if (owner?.record) {
          if (events?.getWindowId?.()) void events.pushViewport?.()
          if (!owner.lease) void renew()
        }
      }, 120)
    }
  }

  function isRegistered(windowId, sessionId) {
    return registeredViewport?.windowInstanceId === windowId && registeredViewport?.sessionId === sessionId
  }

  async function sendReceipt(receipt) {
    const windowId = events?.getWindowId?.()
    if (!active || !windowId || events !== window.__omnimuxHubEvents || receipt.sessionId !== activeSessionId()
      || !isRegistered(windowId, receipt.sessionId) || receipt.delivered || receipt.sending || receiptExpired(receipt)
      || receipt.missingViewport === registeredViewport) return
    const viewport = registeredViewport
    receipt.sending = true
    try {
      const ack = await post('receipt', receipt.body, windowId)
      receipt.delivered = TERMINAL_RECEIPT_STATES.has(ack?.status)
    } catch (error) {
      if (registeredViewport === viewport) {
        if (error.code === 'VIEWPORT_NOT_REGISTERED') registeredViewport = undefined
        if (error.code === 'REQUEST_NOT_FOUND') {
          if (receipt.checkedWindowId === windowId) receipt.missingViewport = viewport
          else {
            // Confirm the session again before concluding that this Host lost the request ledger.
            receipt.checkedWindowId = windowId
            registeredViewport = undefined
          }
        }
      }
      receipt.delivered = error.code === 'REQUEST_EXPIRED'
    } finally {
      delete receipt.sending
    }
    if (!receipt.delivered) return
    if (receipt.durable) {
      try {
        await storage.markReceiptDelivered(receipt.requestId)
      } catch (error) {
        console.warn('[Clip] Could not mark the command receipt as delivered.', error?.name)
      }
    }
    pending.delete(receipt.requestId)
  }

  async function recoverReceipts(windowId, sessionId, stillConnected) {
    const key = JSON.stringify([windowId, sessionId])
    if (recoveryKey === key) return
    const liveRequests = new Set(inFlight)
    recovering = liveRequests
    try {
      const cutoff = Date.now() - RECEIPT_AGE_MS
      const receipts = await storage.recoverReceipts(sessionId, cutoff)
      if (!stillConnected()) return
      // In-flight commands publish their own final outcomes, even if IndexedDB already has a provisional receipt.
      for (const receipt of receipts) {
        if (!receiptExpired(receipt, cutoff) && !liveRequests.has(receipt.requestId) && !pending.has(receipt.requestId)) {
          pending.set(receipt.requestId, receipt)
        }
      }
      recoveryKey = key
    } catch (error) {
      console.warn('[Clip] Could not recover pending command receipts.', error?.name)
    } finally {
      recovering = undefined
    }
  }

  async function receive({ requestId } = {}) {
    if (!active || !TOKEN.test(requestId ?? '') || inFlight.has(requestId)) return
    const owner = session.getOwner()
    if (!session.owns(owner)) return
    let lease = owner.lease
    const registration = leaseRegistration
    if (!lease && (!registration || registration.owner !== owner || registration.cancelled)) return
    const token = owner.token
    const hub = events
    inFlight.add(requestId)
    recovering?.add(requestId)
    let command
    let tracksPresence = false
    try {
      if (!lease) {
        // The Host can publish a command as soon as it registers the lease, before the response arrives.
        lease = await registration.promise.catch(() => undefined)
        if (!lease || !editorReady(owner) || owner.conflict || owner.lease?.expiresAt <= Date.now()) return
      }
      const canClaim = () => active && events === hub && window.__omnimuxHubEvents === hub
        && hub?.getWindowId?.() === lease.windowId && session.owns(owner)
        && owner.token === token && owner.lease?.leaseId === lease.leaseId
      if (!canClaim()) return
      const previous = pending.get(requestId) ?? await storage.readReceipt(requestId)
      if (previous) {
        if (!previous.delivered && !receiptExpired(previous)) {
          pending.set(requestId, previous)
          await sendReceipt(previous)
        }
        return
      }
      if (!canClaim()) return
      const response = await post('claim', { requestId, leaseId: lease.leaseId }, lease.windowId)
      command = response.command
      if (!command) return
      const receipt = {
        requestId, sessionId: owner.site.sessionId, createdAt: Date.now(), deadlineAt: command.deadlineAt,
        durable: command.operation === 'clip_edit', body: { requestId, leaseId: lease.leaseId, receiptToken: command.receiptToken },
      }
      const assertCurrent = () => {
        if (!editorReady(owner) || owner.token !== token || owner.lease?.leaseId !== lease.leaseId
          || events?.getWindowId?.() !== lease.windowId || owner.lease.expiresAt <= Date.now()) {
          throw new LiveClipError('EDITOR_NOT_VISIBLE', 'The original Clip editor is no longer active.')
        }
        if (command.deadlineAt <= Date.now()) throw new LiveClipError('REQUEST_EXPIRED', 'The Clip command deadline has passed.')
        const needsExactRevision = ['clip_edit', 'clip_export'].includes(command.operation)
        if (needsExactRevision || command.operation === 'clip_get') {
          session.capture(owner)
          const currentRevisionEpoch = owner.revisionEpoch ?? 0
          if (owner.conflict || (command.revisionEpoch ?? 0) !== currentRevisionEpoch
            || (needsExactRevision && owner.record.revision !== command.baseRevision)) {
            throw new LiveClipError('REVISION_CONFLICT', 'The timeline version has changed. Read the live editor again.', {
              currentRevision: owner.record.revision, currentRevisionEpoch,
            })
          }
        }
      }
      tracksPresence = PRESENCE_OPERATIONS.has(command.operation)
        && !(command.operation === 'clip_edit' && (
          command.args?.validateOnly === true
          || ['stage', 'inspect', 'discard'].includes(command.args?.draft?.action)
        ))
      try {
        if (command.protocolVersion !== 1 || command.requestId !== requestId || command.projectId !== owner.record.project.id
          || command.mode !== owner.site.mode || command.tabInstanceId !== owner.site.tabInstanceId
          || command.editorInstanceId !== owner.site.entry.id || !bindingMatches(command.binding, owner.site.binding)) {
          throw new LiveClipError('AMBIGUOUS_TARGET', 'The command belongs to a different Clip editor.')
        }
        assertCurrent()
        if (tracksPresence) {
          presence.begin(requestId, extractPresenceFromCommand(command, owner.record.project))
        }
        const result = await execute(command, {
          assertCurrent, revision: () => owner.record.revision, signal: token.signal,
        })
        receipt.body.result = { ...result, revision: result?.revision ?? owner.record.revision }
        if (command.operation === 'clip_edit' && result.undoStep) {
          // The draft and provisional receipt share the initial IndexedDB transaction.
          receipt.body.result.persisted = true
          receipt.body.result.synchronized = false
          Object.assign(receipt.body.result, await session.save(owner, receipt))
        }
        if (tracksPresence) {
          if (command.operation === 'clip_edit' && receipt.body.result?.compactedNoop) {
            presence.clear(requestId)
          } else {
            presence.finish(requestId, extractPresenceFromResult(command, receipt.body.result, owner.record.project))
          }
        }
      } catch (error) {
        if (tracksPresence) presence.clear(requestId)
        delete receipt.body.result
        receipt.body.error = liveError(error)
        if (isClipRevision(error?.details?.currentRevisionEpoch)) {
          receipt.body.error.details.currentRevisionEpoch = error.details.currentRevisionEpoch
        }
      }
      if (receipt.durable) {
        try {
          await storage.saveReceipt(requestId, receipt)
        } catch (error) {
          console.warn('[Clip] Could not persist the command receipt.', error?.name)
        }
      }
      pending.set(requestId, receipt)
      await sendReceipt(receipt)
    } catch (error) {
      if (tracksPresence) presence.clear(requestId)
      if (!['EDITOR_OFFLINE', 'EDITOR_NOT_VISIBLE', 'LEASE_INVALID', 'REQUEST_EXPIRED', 'REVISION_CONFLICT'].includes(error.code)) {
        console.warn('[Clip] Could not receive the editor command.', error.code)
      }
    } finally {
      inFlight.delete(requestId)
    }
  }

  function rememberHandledQueuedOpen(requestId) {
    if (handledQueuedOpens.has(requestId)) return
    if (handledQueuedOpens.size >= 64) {
      const oldest = handledQueuedOpens.values().next().value
      if (oldest !== undefined) handledQueuedOpens.delete(oldest)
    }
    handledQueuedOpens.add(requestId)
  }

  async function open({ requestId, sessionId, view } = {}) {
    const wb = window.__omnimuxWorkbench
    const clip = view?.clip
    if (!TOKEN.test(requestId ?? '') || wb?.getCurrentSessionId?.() !== sessionId
      || window.document.visibilityState === 'hidden' || !['canvas', 'standalone'].includes(clip?.mode)) return
    try {
      assertProjectId(clip.projectId)
      if (clip.mode === 'canvas' && (!clip.workspaceId || !clip.nodeId || view.workspaceId !== clip.workspaceId)) return
      const opened = await wb.open({ tabId: clip.mode === 'canvas' ? CANVAS_TAB : STUDIO_TAB, sessionId,
        view: { ...view, clip: { ...clip, requestId } }, preserveLayout: true })
      if (opened !== false) rememberHandledQueuedOpen(requestId)
      session.reconcile()
    } catch (error) {
      console.warn('[Clip] Could not navigate to the requested project.', error.code)
    }
  }

  function rememberDeferredVisibleOpen(entry) {
    if (deferredVisibleOpens.has(entry.requestId)) deferredVisibleOpens.delete(entry.requestId)
    if (deferredVisibleOpens.size >= 64) {
      const oldest = deferredVisibleOpens.keys().next().value
      if (oldest !== undefined) deferredVisibleOpens.delete(oldest)
    }
    deferredVisibleOpens.set(entry.requestId, entry)
  }

  async function openQueued({ requestId, sessionId, presentation, view } = {}) {
    const clip = view?.clip
    if (!TOKEN.test(requestId ?? '')
      || typeof sessionId !== 'string' || !sessionId || sessionId.length > 160 || sessionId === 'default' || sessionId === '__default__'
      || !['canvas', 'standalone'].includes(clip?.mode)) return
    if (clip.sessionId !== undefined && clip.sessionId !== sessionId) return
    if (handledQueuedOpens.has(requestId)) return
    try {
      assertProjectId(clip.projectId)
      if (clip.mode === 'canvas' && (!isCanvasClipBinding(clip) || view.workspaceId !== clip.workspaceId)) return
      const isActiveSession = sessionId === activeSessionId()
      if (presentation !== 'background' && isActiveSession) {
        if (window.document.visibilityState !== 'hidden') {
          deferredVisibleOpens.delete(requestId)
          // Delegate handledQueuedOpens recording to open() so failed wb.open retries cleanly.
          await open({ requestId, sessionId, view })
          return
        }
        rememberDeferredVisibleOpen({ requestId, sessionId, presentation, view })
        return
      }
      deferredVisibleOpens.delete(requestId)
      rememberHandledQueuedOpen(requestId)
      const sidebar = getBetterSidebar?.()
      if (clip.mode === 'standalone') {
        const tabId = `omnimux-clip:studio:${clip.projectId}`
        storage.rememberStudioProject?.(JSON.stringify([sessionId, tabId]), clip.projectId)
        storage.rememberQueuedStudioProject?.(sessionId, clip.projectId)
        // dsh-better-sidebar ignores reveal:false for brand-new tabs on the mounted session.
        if (!isActiveSession && typeof sidebar?.openTab === 'function') {
          sidebar.openTab({
            id: tabId,
            type: STUDIO_TAB,
            title: clip.title || 'Clip',
            meta: { clip: { ...clip, requestId, sessionId } },
            reveal: false,
          }, { sessionId })
        }
        return
      }
      const targetStage = stage ?? window.__omnimuxClipStageStore
      if (!isActiveSession) {
        targetStage?.openFromCanvas?.({
          ...clip,
          sessionId,
          source: 'canvas',
          queued: true,
          ...(clip.title ? { nodeTitle: clip.title } : {}),
        })
        if (typeof sidebar?.openTab === 'function') {
          sidebar.openTab({
            id: `${CANVAS_TAB}:${clip.workspaceId}`,
            type: CANVAS_TAB,
            title: clip.title || 'Canvas',
            meta: { workspaceId: clip.workspaceId },
            reveal: false,
          }, { sessionId })
        }
      }
    } catch (error) {
      console.warn('[Clip] Could not queue the background project open.', error.code)
    }
  }

  async function consumePendingOpens(windowId, sessionId) {
    const key = JSON.stringify([windowId, sessionId])
    if (!active || consumedOpensKey === key || !windowId || !sessionId || sessionId === 'default') return
    consumedOpensKey = key
    try {
      const response = await post('consume-pending-opens', {}, windowId)
      const opens = Array.isArray(response?.opens) ? response.opens : []
      for (const entry of opens) {
        if (entry?.sessionId === sessionId) await openQueued(entry)
      }
    } catch (error) {
      if (consumedOpensKey === key) consumedOpensKey = undefined
      if (!['EDITOR_OFFLINE', 'WINDOW_UNAUTHORIZED', 'VIEWPORT_NOT_REGISTERED'].includes(error.code)) {
        console.warn('[Clip] Could not consume pending Clip opens.', error.code)
      }
    }
  }

  function connect() {
    const candidate = window.__omnimuxHubEvents
    if (candidate === events) return
    for (const stop of detachEvents) stop()
    detachViewport?.()
    events = candidate
    leaseRegistration = undefined
    registeredViewport = recoveryKey = consumedOpensKey = undefined
    detachViewport = events?.registerViewportContributor?.('clip', ({ sessionId }) => {
      const binding = session.retainedCanvasBinding(sessionId)
      return binding ? { retainedCanvas: binding } : null
    })
    detachEvents = !events?.subscribe ? [] : [
      events.subscribe('omnimux:clip:command', event => void receive(event.payload)),
      events.subscribe('omnimux:clip:open', event => void open(event.payload)),
      events.subscribe('omnimux:clip:open-queued', event => void openQueued(event.payload)),
      events.subscribe('omnimux:window-ready', () => changed({ immediate: true })),
      events.subscribe('omnimux:viewport-registered', ({ payload }) => {
        if (!payload?.sessionId || payload.windowInstanceId !== events.getWindowId()) return
        registeredViewport = payload
        if (payload.sessionId === activeSessionId()) {
          void consumePendingOpens(payload.windowInstanceId, payload.sessionId)
          void renew()
        }
      }),
      events.subscribe('omnimux:disconnected', () => {
        presence.clear()
        leaseRegistration = undefined
        registeredViewport = recoveryKey = consumedOpensKey = undefined
        const owner = session.getOwner()
        if (owner?.lease) owner.lease = null
      }),
    ]
  }

  function renew() {
    if (!active || renewTask) return renewTask
    const run = async () => {
      connect()
      session.reconcile()
      updateContributors()
      const cutoff = Date.now() - RECEIPT_AGE_MS
      for (const [id, receipt] of pending) {
        if (receiptExpired(receipt, cutoff)) pending.delete(id)
      }
      const hub = events
      const windowId = hub?.getWindowId?.()
      const sessionId = activeSessionId()
      if (sessionId && sessionId !== 'default' && deferredVisibleOpens.size > 0) {
        for (const [id, entry] of [...deferredVisibleOpens]) {
          if (entry.sessionId !== sessionId || window.document.visibilityState !== 'hidden') {
            deferredVisibleOpens.delete(id)
            void openQueued(entry)
          }
        }
      }
      if (!windowId || !sessionId || sessionId === 'default') return
      const stillConnected = () => active && window.__omnimuxHubEvents === hub
        && hub.getWindowId() === windowId && activeSessionId() === sessionId
      let viewportRequest
      const registerViewport = () => (viewportRequest ??= (async () => {
        const previous = registeredViewport
        try {
          if (!await hub.pushViewport() || !stillConnected()) return false
          if (!isRegistered(windowId, sessionId)) {
            if (registeredViewport !== previous) return false
            registeredViewport = { windowInstanceId: windowId, sessionId }
          }
          return true
        } catch {
          return false
        }
      })())
      if (!isRegistered(windowId, sessionId) && !await registerViewport()) return
      void consumePendingOpens(windowId, sessionId)
      await recoverReceipts(windowId, sessionId, stillConnected)
      if (!stillConnected()) return
      for (const receipt of pending.values()) void sendReceipt(receipt)
      if (session.needsReconnect?.(sessionId) && await registerViewport()) {
        await session.reconnect(sessionId, stillConnected)
      }
      if (!stillConnected()) return
      const owner = session.getOwner()
      if (!editorReady(owner) || owner.conflict) return
      if (owner.lease?.windowId !== windowId || owner.lease.expiresAt <= Date.now()) owner.lease = null
      const previous = owner.lease
      try {
        if (previous) {
          const lease = await post('renew', {
            leaseId: previous.leaseId, revision: owner.record.revision, revisionEpoch: owner.revisionEpoch,
          }, windowId)
          if (stillConnected() && editorReady(owner) && !owner.conflict && owner.lease === previous) {
            owner.lease = { ...lease, windowId }
          }
          return
        }
        if (!await registerViewport() || !stillConnected() || !editorReady(owner) || owner.conflict) return
        const token = owner.token
        const registration = { owner, cancelled: false }
        registration.promise = post('lease', {
          mode: owner.site.mode, editorInstanceId: owner.site.entry.id, tabInstanceId: owner.site.tabInstanceId,
          projectId: owner.record.project.id, title: owner.record.project.name, revision: owner.record.revision,
          revisionEpoch: owner.revisionEpoch, ...owner.site.binding,
        }, windowId).then(async lease => {
          if (leaseRegistration !== registration || hub.getWindowId() !== windowId || window.__omnimuxHubEvents !== hub) return
          if (registration.cancelled || !stillConnected() || !editorReady(owner) || owner.conflict || owner.token !== token) {
            await releaseLease({ leaseId: lease.leaseId, windowId })
            return
          }
          owner.lease = { ...lease, windowId }
          return owner.lease
        })
        leaseRegistration = registration
        try {
          await registration.promise
        } finally {
          if (leaseRegistration === registration) leaseRegistration = undefined
        }
      } catch (error) {
        if (owner.lease === previous) owner.lease = null
        if (!['EDITOR_OFFLINE', 'EDITOR_NOT_VISIBLE', 'WINDOW_UNAUTHORIZED', 'LEASE_INVALID', 'EDITOR_LEASE_CONFLICT'].includes(error.code)) {
          console.warn('[Clip] Could not register the active editor.', error.code)
        }
      }
    }
    renewTask = Promise.resolve().then(run).finally(() => { renewTask = null })
    return renewTask
  }

  const stopContext = native.subscribeContext(() => changed())
  const interval = window.setInterval(() => void renew(), HEARTBEAT_MS)
  return {
    changed, compose, release, renew,
    dispose() {
      active = false
      presence.clear()
      native.clearShadowDrafts?.()
      deferredVisibleOpens.clear()
      clearTimeout(pulseTimer)
      window.clearInterval(interval)
      stopContext()
      detachViewport?.()
      for (const stop of detachEvents) stop()
      for (const item of handlers.values()) item.detach()
      handlers.clear()
      catalogRegistration?.detach()
      catalogRegistration = null
    },
  }
}
