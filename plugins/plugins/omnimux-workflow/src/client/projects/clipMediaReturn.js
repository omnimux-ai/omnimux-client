import { isCanvasClipBinding, isClipProjectId, sameClipBinding } from '../../shared/clip/clipEvents.ts'
import { WORKFLOW_API_ROUTES } from '../../shared/api.ts'
import { workflowRequest } from '../api.js'
import { CANVAS_SENTINEL_PATH, CANVAS_TAB_ID } from './projectCanvas.js'

const transferKey = (sessionId, workspaceId) => `${sessionId}\u0000${workspaceId}`

function readCanvasTabs(sessionId, openTabs) {
  const inventory = openTabs?.getSnapshot?.()
  if (!Array.isArray(inventory)) return undefined
  return inventory
    .filter(row => row.sessionId === sessionId && row.kind === CANVAS_TAB_ID)
    .map(row => ({ id: row.tabId }))
}

async function existingCanvas(workspaceId) {
  const result = await workflowRequest(WORKFLOW_API_ROUTES.workspaceVersion(encodeURIComponent(workspaceId)))
  return result.ok && result.body?.id === workspaceId
}

/** Own the ephemeral handoff at Workflow Client lifetime, including tab remounts. */
export function createClipMediaReturn({ workspaceContext, getSidebarRight, getSidebarRightTabs, t, workspaceExists = existingCanvas }) {
  let disposed = false
  let transfers = new Map()
  const listeners = new Set()
  const seats = new Map()
  const publish = (key, state) => {
    const previous = transfers.get(key)
    transfers = new Map(transfers)
    if (state) transfers.set(key, state)
    else {
      transfers.delete(key)
      previous?.transfer.stopTabWatch?.()
    }
    for (const listener of listeners) listener()
  }

  function beginTransfer(transfer, { sidebarRight, tab }) {
    const { key, sessionId } = transfer
    const openTabs = sidebarRight?.openTabs
    let tabId = tab?.id
    const reconcileTab = () => {
      const item = transfers.get(key)
      if (item?.transfer !== transfer || transfer.tabClosed) return false
      const tabs = readCanvasTabs(sessionId, openTabs)
      if (!tabId && tabs?.length === 1) tabId = tabs[0].id
      if (!tabId) return false
      if (!tabs || tabs.some(row => row.id === tabId)) return true
      transfer.tabClosed = true
      if (!item.busy) publish(key, undefined)
      return false
    }
    // Tab membership outlives the render seat. Observe before opening so a
    // tab closed during navigation cannot leave a pending handoff behind.
    transfer.stopTabWatch = Array.isArray(openTabs?.getSnapshot?.())
      ? openTabs.subscribe?.(reconcileTab) : undefined
    publish(key, { transfer })
    return reconcileTab
  }

  function scope(sessionId) {
    if (disposed) return undefined
    const context = workspaceContext.getSnapshot()
    const sidebarRight = getSidebarRight?.()
    const mounted = sidebarRight?.mounted?.getSnapshot?.()
    if (context.status !== 'ready' || context.sessionId !== sessionId || !sidebarRight
      || (mounted !== undefined && mounted !== sessionId)) return undefined
    return { ...context, sidebarRight, sidebarRightTabs: getSidebarRightTabs?.() }
  }

  function plan(request) {
    const current = scope(request.sessionId)
    if (!current || !Array.isArray(current.project?.pages)) return undefined
    const tabs = readCanvasTabs(request.sessionId, current.sidebarRight?.openTabs)
    if (tabs?.length > 1) return undefined
    const openTab = tabs?.[0]
    const seat = openTab && seats.get(transferKey(request.sessionId, openTab.id))
    const canvas = seat?.read()
    const tab = canvas?.tab ?? openTab
    const meta = tab?.meta
    const exact = current.project.pages.find(page => page.canvasWorkspaceId === canvas?.workspaceId)
    const tabPage = tab && (!meta?.canvasSessionId || meta.canvasSessionId === request.sessionId)
      ? current.project.pages.find(page => page.id === meta?.pageId) : undefined
    const page = exact ?? tabPage ?? current.activePage
    if (!page || !/^ws_[A-Za-z0-9_-]{1,128}$/u.test(page.canvasWorkspaceId ?? '')) return undefined
    if (request.mode === 'canvas' && (!canvas?.adapter || !canvas.visible || !sameClipBinding(canvas.portal, request)
      || canvas.workspaceId !== request.workspaceId || page.canvasWorkspaceId !== request.workspaceId)) return undefined
    return { ...current, tab, seat, canvas, page }
  }

  function sameTarget(first, next) {
    return next && first.sidebarRight === next.sidebarRight
      && first.workspaceId === next.workspaceId && first.workspacePath === next.workspacePath && first.project.id === next.project.id
      && first.page.id === next.page.id && first.page.canvasWorkspaceId === next.page.canvasWorkspaceId
      && first.tab?.id === next.tab?.id
  }

  function prepare(request) {
    if (!request || !['canvas', 'standalone'].includes(request.mode) || !isClipProjectId(request.projectId)
      || typeof request.id !== 'string' || !request.id || typeof request.sessionId !== 'string' || !request.sessionId
      || typeof request.title !== 'string' || typeof request.isCurrent !== 'function' || !request.isCurrent()
      || (request.mode === 'canvas' ? !isCanvasClipBinding(request) : typeof request.returnToStudio !== 'function')) return undefined
    const original = plan(request)
    if (!original) return undefined
    const workspaceId = original.page.canvasWorkspaceId
    const key = transferKey(request.sessionId, workspaceId)
    if (transfers.has(key)) return undefined
    const transfer = {
      key, workspaceId, sessionId: request.sessionId, projectId: request.projectId, nodeId: request.nodeId,
      requestId: request.id, mode: request.mode, title: request.title, returnToStudio: request.returnToStudio,
      workflowProjectId: original.project.id, workspacePath: original.workspacePath, pageId: original.page.id,
    }
    let cancelled = false
    const dispose = () => {
      cancelled = true
      if (transfers.get(key)?.transfer === transfer) publish(key, undefined)
    }
    const currentPlan = () => {
      if (cancelled || transfers.has(key) || !request.isCurrent()) return undefined
      const current = plan(request)
      return sameTarget(original, current) ? current : undefined
    }
    if (request.mode === 'canvas') {
      return {
        activate() {
          const current = currentPlan()
          if (!current || current.seat !== original.seat || current.canvas.adapter !== original.canvas.adapter) return false
          const baseline = current.canvas.adapter.captureBaseline(transfer)
          if (!baseline) return false
          transfer.baseline = baseline
          beginTransfer(transfer, current)
          return true
        },
        dispose,
      }
    }

    return (async () => {
      if (!await workspaceExists(workspaceId).catch(() => false) || !currentPlan()) return undefined
      return {
        async activate() {
          const current = currentPlan()
          if (!current || typeof current.sidebarRight.openTab !== 'function') return false
          if (current.sidebarRightTabs && typeof current.sidebarRightTabs.get === 'function'
            && !current.sidebarRightTabs.get(CANVAS_TAB_ID)) {
            return false
          }
          const meta = { ...current.tab?.meta, pageId: transfer.pageId, canvasWorkspaceId: workspaceId, canvasSessionId: transfer.sessionId }
          const targetScope = { sessionId: transfer.sessionId, cwd: transfer.workspacePath, canvasWorkspaceId: workspaceId }
          const params = { title: current.tab?.title || t('details.canvasTab'), path: CANVAS_SENTINEL_PATH, meta, scope: targetScope }
          try {
            const reconcileTab = beginTransfer(transfer, current)
            const existingCanvasId = current.tab?.id
              || readCanvasTabs(transfer.sessionId, current.sidebarRight.openTabs)?.[0]?.id
            let reusedFloating = false
            if (existingCanvasId && typeof current.sidebarRight.focus === 'function') {
              const doc = typeof globalThis !== 'undefined' && globalThis.window ? globalThis.window.document : undefined
              if (doc && typeof doc.querySelectorAll === 'function') {
                for (const node of doc.querySelectorAll('[data-dockkit-host="float"][data-dockkit-content], [data-dockkit-float] [data-dockkit-content]')) {
                  if (node?.dataset?.dockkitContent === existingCanvasId || node?.getAttribute?.('data-dockkit-content') === existingCanvasId) {
                    reusedFloating = true
                    break
                  }
                }
              }
              current.sidebarRight.focus(existingCanvasId, { reveal: true })
            } else {
              await current.sidebarRight.openTab(CANVAS_TAB_ID, { params })
            }
            if (!reusedFloating
              && typeof current.sidebarRight.isExpanded === 'function'
              && !current.sidebarRight.isExpanded()
              && typeof current.sidebarRight.toggleExpanded === 'function') {
              current.sidebarRight.toggleExpanded()
            }
            if (reconcileTab() && isBound(transfer)) {
              const targetTabId = existingCanvasId
                || readCanvasTabs(transfer.sessionId, current.sidebarRight.openTabs)?.[0]?.id
              const needsMetaSync = !current.canvas?.adapter
                || current.tab?.meta?.pageId !== transfer.pageId
                || current.tab?.meta?.canvasWorkspaceId !== workspaceId
                || current.tab?.meta?.canvasSessionId !== transfer.sessionId
              if (targetTabId && needsMetaSync) {
                const wb = typeof globalThis !== 'undefined' && globalThis.window ? globalThis.window.__omnimuxWorkbench : undefined
                wb?.updateTab?.(targetTabId, { meta })
              }
              return true
            }
          } catch (error) {
            console.warn('[omnimux-workflow] Clip canvas navigation refused', error?.name)
          }
          dispose()
          return false
        },
        dispose,
      }
    })()
  }

  function isBound(transfer) {
    const current = scope(transfer.sessionId)
    return !transfer.tabClosed && transfers.get(transfer.key)?.transfer === transfer && current?.workspacePath === transfer.workspacePath
      && current?.project?.id === transfer.workflowProjectId
      && current.project.pages.some(page => page.id === transfer.pageId && page.canvasWorkspaceId === transfer.workspaceId)
  }

  return {
    prepare,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => transfers,
    isBound,
    registerSeat(sessionId, tabId, seat) {
      const key = transferKey(sessionId, tabId)
      seats.set(key, seat)
      return () => { if (seats.get(key) === seat) seats.delete(key) }
    },
    async run(transfer, action) {
      const { key } = transfer
      const item = transfers.get(key)
      if (item?.transfer !== transfer || item.busy || !isBound(transfer)) return
      const busy = { transfer, busy: true }
      publish(key, busy)
      let outcome
      try { outcome = await action() } catch { outcome = 'retry' }
      if (transfers.get(key) !== busy) return
      publish(key, outcome === true || transfer.tabClosed ? undefined : { transfer, error: outcome || 'retry' })
    },
    dispose() {
      disposed = true
      for (const { transfer } of transfers.values()) transfer.stopTabWatch?.()
      transfers = new Map()
      seats.clear()
      listeners.clear()
    },
  }
}

export function readClipMediaReturn(transfers, sessionId, workspaceId) {
  return transfers?.get(transferKey(sessionId, workspaceId))
}
