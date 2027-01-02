import { isCanvasClipBinding, sameClipBinding } from '../../shared/clip/clipEvents.ts'

export function visibleClipBinding(host) {
  if (host?.dataset.visible !== 'true') return undefined
  const portal = host.querySelector(':scope > [data-clip-mode="canvas"][data-visible="true"]')
  const { clipWorkspaceId, clipNodeId, clipProjectId } = portal?.dataset ?? {}
  const binding = { workspaceId: clipWorkspaceId, nodeId: clipNodeId, projectId: clipProjectId }
  return isCanvasClipBinding(binding) ? binding : undefined
}

export function readCanvasClipNavigation(meta) {
  const clip = meta?.clip ?? meta?.extra?.clip
  if (clip?.mode !== 'canvas' || !isCanvasClipBinding(clip)) return undefined
  if ([meta.workspaceId, meta.extra?.workspaceId].some(id => id !== undefined && id !== clip.workspaceId)) return undefined
  if (meta.clip && meta.extra?.clip && (meta.extra.clip.mode !== 'canvas' || !sameClipBinding(meta.extra.clip, clip))) {
    return undefined
  }
  const { workspaceId, nodeId, projectId } = clip
  return { workspaceId, nodeId, projectId }
}

/** Consume the request from the live native tab overlay before waiting for the canvas island. */
export function claimCanvasClipNavigation({ sessionId, tabId, binding, pageId, currentMeta, sidebarRight, workbench }) {
  if (!tabId || !sessionId || typeof workbench?.updateTab !== 'function') return false
  const mounted = sidebarRight?.mounted?.getSnapshot?.()
  const activeSession = mounted !== undefined ? mounted : workbench.getCurrentSessionId?.()
  if (activeSession !== undefined && activeSession !== sessionId) return false
  const overlayMeta = typeof workbench.getTabOverlay === 'function' ? workbench.getTabOverlay(tabId, sessionId)?.meta : undefined
  const liveMeta = overlayMeta !== undefined ? { ...(currentMeta || {}), ...overlayMeta } : currentMeta
  if (!sameClipBinding(readCanvasClipNavigation(liveMeta), binding)) return false
  const meta = { ...liveMeta, clip: null, ...(pageId ? { pageId } : {}) }
  if (meta.extra?.clip) meta.extra = { ...meta.extra, clip: null }
  return workbench.updateTab(tabId, { meta }, sessionId) !== false
}
