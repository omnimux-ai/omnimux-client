import { notifyCanvasClose } from '../CanvasBridge.js'
import { createClipPersistence } from './persistence.js'
import { createEditorSession } from './editor-session.js'
import { createLiveChannel } from './live-channel.js'
import { hydrateHostSystemMemory } from './host-memory.js'
import { probeHostProxyCapabilities } from './host-proxy.js'
import { createMediaHandoff } from './media-handoff.js'
import { nativeEditorState } from './native-state.ts'
import { runNativeCommand } from './run-command.ts'

export function createClipRuntime(window, stage) {
  const storage = createClipPersistence(window)
  const logError = error => console.warn('[Clip] Project operation failed.', error?.code ?? error?.name)
  let channel
  const session = createEditorSession({
    storage, native: nativeEditorState, document: window.document,
    workbench: () => window.__omnimuxWorkbench,
    onError: logError,
    onVisibility: () => channel?.changed({ immediate: true }),
    onRelease: owner => channel?.release(owner),
  })
  channel = createLiveChannel({ session, storage, native: nativeEditorState, execute: runNativeCommand, window, stage })
  const stopStage = stage.subscribe(session.reconcile)
  const stopSession = session.subscribe(() => channel.changed())
  const refresh = () => {
    session.reconcile()
    if (!session.isVisibilityPreserved?.()) {
      channel.changed({ immediate: true })
    }
  }
  const onFullscreenChange = () => {
    session.syncFullscreen?.()
    session.reconcile()
  }
  window.document.addEventListener('visibilitychange', refresh)
  window.document.addEventListener('fullscreenchange', onFullscreenChange)
  const online = () => channel.changed({ immediate: true })
  window.addEventListener('online', online)
  const stopWorkbench = window.__omnimuxWorkbench?.subscribe?.(session.reconcile)
  const closePortal = binding => {
    const sid = binding.sessionId ?? window.__omnimuxWorkbench?.getCurrentSessionId?.()
    const active = stage.getSessionSnapshot(sid)
    if (active?.source !== 'canvas' || active.projectId !== binding.projectId
      || active.workspaceId !== binding.workspaceId || active.nodeId !== binding.nodeId) return false
    const payload = sid && sid !== 'default' ? { ...binding, sessionId: sid } : binding
    return notifyCanvasClose(payload) && stage.getSessionSnapshot(sid) !== active
  }
  const mediaHandoff = createMediaHandoff({ window, session, closePortal })
  void hydrateHostSystemMemory()
  void probeHostProxyCapabilities()
  void channel.renew()
  return {
    session,
    storage,
    listProjects: (opts) => storage.listProjects(opts),
    mediaHandoff,
    compose: editorInstanceId => channel.compose(editorInstanceId),
    closeCanvas: binding => session.closeCanvas(binding, () => closePortal(binding)),
    dispose() {
      mediaHandoff.dispose()
      window.document.removeEventListener('visibilitychange', refresh)
      window.document.removeEventListener('fullscreenchange', onFullscreenChange)
      window.removeEventListener('online', online)
      stopStage()
      stopSession()
      stopWorkbench?.()
      session.dispose()
      void session.getWaiting().finally(() => channel.dispose())
    },
  }
}
