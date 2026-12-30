import { createComposerAddController } from './controller.js'
import { createLocalPickerController } from './local-picker.js'
import { LIBRARY_STAGE_PROMPT_EVENT } from '@omnimux/client-shared/library-stage-model'
import { currentSessionId } from '../workbench/host-adapter.js'

function createToast(doc) {
  let toast = null
  let timer
  return {
    show(message) {
      if (!message) return
      toast?.remove()
      doc.defaultView.clearTimeout(timer)
      toast = doc.createElement('div')
      toast.id = 'omnimux-composer-add-toast'
      toast.setAttribute('role', 'status')
      toast.textContent = message
      toast.style.cssText = [
        'position:fixed', 'bottom:24px', 'left:50%', 'transform:translateX(-50%)',
        'z-index:90', 'padding:8px 12px', 'border-radius:8px',
        'background:var(--dsw-alias-bg-layer-3)', 'color:var(--dsw-alias-label-primary)',
        'border:1px solid var(--dsw-alias-border-l2)', 'font-size:12px', 'pointer-events:none',
      ].join(';')
      doc.body.appendChild(toast)
      timer = doc.defaultView.setTimeout(() => { toast?.remove() }, 3200)
    },
    dispose() {
      doc.defaultView.clearTimeout(timer)
      toast?.remove()
    },
  }
}

/**
 * Bind the existing pickers to the official selected-session store.
 * @param {Document} doc
 * @param {{
 *   t: (key: string, vars?: object) => string,
 *   store: import('@omnimux/client-shared/attachments-store').AttachmentStore,
 *   sessions: { list: { getSnapshot: () => { current?: string }, subscribe: (listener: () => void) => () => void } },
 * }} options
 */
export function installComposerAddCapture(doc, { t, store, sessions }) {
  let focusTarget = null
  let currentModel = null
  const toast = createToast(doc)
  const localPicker = createLocalPickerController(doc, {
    t,
    store,
    getCurrentSessionId: () => currentSessionId(sessions),
    notify: message => toast.show(message),
  })
  const controller = createComposerAddController({
    t,
    store,
    // 当前会话唯一读数口是 host-adapter 的 currentSessionId()（mounted 优先、
    // current 兜底）。直读 sessions.list.current 在 rc.3 恒为 undefined（#3806）。
    getCurrentSessionId: () => currentSessionId(sessions),
    subscribeCurrentSession: listener => sessions.list.subscribe(listener),
    notify: message => toast.show(message),
    onBegin: () => { focusTarget = doc.activeElement },
    restoreFocus: () => {
      if (focusTarget?.isConnected && typeof focusTarget.focus === 'function') focusTarget.focus()
    },
    renderLibrary(model) {
      // 废除旧全屏 LibraryBrowser 覆盖层，改由右栏 AssetHubPanel 承载
      // 严禁在此入口同步调用 model.onClose()，释放 operation 占位应在右栏完成消费接管或显式关闭时触发
      currentModel = model
    },
    onPrompt(prompt) {
      const sessionId = currentSessionId(sessions)
      const explicitSessionId = sessionId && sessionId !== 'default' ? sessionId : undefined
      doc.defaultView?.dispatchEvent(new doc.defaultView.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
        detail: { prompt, sessionId: explicitSessionId },
        cancelable: true,
      }))
    },
  })
  return {
    openFile(sessionId) {
      localPicker.openFile(sessionId)
    },
    openLibrary(sessionId) {
      controller.openLibrary(sessionId)
    },
    openProduct(sessionId) {
      controller.openProduct(sessionId)
    },
    openInspiration(sessionId) {
      controller.openInspiration(sessionId)
    },
    dispose() {
      currentModel = null
      localPicker.dispose()
      controller.dispose()
      toast.dispose()
    },
  }
}
