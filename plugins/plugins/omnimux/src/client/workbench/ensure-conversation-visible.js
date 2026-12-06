import {
  collapseHostRightSidebar,
  exitHostRightSidebarFullscreen,
  isHostRightSidebarFullscreen,
} from './host-fullscreen.js'
import { loadSessionThreeColumn } from '../conversation-collapse.js'

/**
 * 「让对话可见」的单一实现（进聊天意图，Issue #2516）。
 *
 * 会话栏不可见有两层状态：
 *   1. 插件折叠键 —— `html[data-omnimux-conversation-collapsed]`；
 *   2. 宿主右侧栏全屏 —— `[data-sidebar-right-panel="fullscreen"]`。
 *
 * 无参数（画布「添加到对话」等）：只退出宿主全屏并清折叠，保持右侧打开。
 * `newSession`、`forceCloseRightSidebar` 或该会话无三栏记忆：退出全屏并收起右栏使对话全屏。
 * 有三栏记忆且未强制收起：退出全屏并 split。
 *
 * @param {Document} [doc]
 * @param {{ getConversationCollapsed?: () => boolean, setConversationCollapsed?: (val: boolean) => unknown, setFocus?: Function, closePanel?: Function }} [api]
 * @param {{ sessionId?: string, newSession?: boolean, forceCloseRightSidebar?: boolean }} [opts]
 * @returns {{ hostFullscreenExited: boolean, collapseCleared: boolean, sessionFullscreen: boolean, rightSidebarCollapsed: boolean }}
 */
export function ensureConversationVisible(doc, api, opts = {}) {
  const reconciler = doc?.defaultView?.__omnimuxTabViewport
    || (typeof window !== 'undefined' ? window.__omnimuxTabViewport : null)
  const wasHostFullscreen = isHostRightSidebarFullscreen(doc)
  if (wasHostFullscreen && typeof reconciler?.suppressModeGesture === 'function') {
    try {
      reconciler.suppressModeGesture()
    } catch (error) {
      console.debug('[omnimux-ensure-conversation-visible] suppressModeGesture failed', error)
    }
  }

  let hostFullscreenExited = false
  try {
    hostFullscreenExited = Boolean(exitHostRightSidebarFullscreen(doc))
  } catch (error) {
    console.debug('[omnimux-ensure-conversation-visible] exitHostRightSidebarFullscreen failed', error)
    hostFullscreenExited = false
  }

  const forceClose = Boolean(opts.forceCloseRightSidebar)
  // 原生 `push` 分栏（如 omnimux-bots:inspector、Files）按会话存储；仅当从首页强制收起
  // 或原本处于全屏业务态时收起原生右栏，不在会话行/新对话捕获点击时误关旧会话分栏。
  const shouldCollapseNativeRightbar = forceClose || wasHostFullscreen
  const sessionFullscreen = forceClose
    || Boolean(opts.newSession)
    || (Boolean(opts.sessionId) && !loadSessionThreeColumn(opts.sessionId))
  const focusOpts = {
    persistUserIntent: false,
    collapseNativeRightbar: shouldCollapseNativeRightbar,
  }

  if (sessionFullscreen) {
    let collapseCleared = false
    let rightSidebarCollapsed = false
    if (typeof api?.setFocus === 'function') {
      try {
        const focusRes = api.setFocus('chat', undefined, { doc }, undefined, focusOpts)
        rightSidebarCollapsed = shouldCollapseNativeRightbar && focusRes === true
        collapseCleared = true
      } catch (error) {
        console.debug('[omnimux-ensure-conversation-visible] api.setFocus(chat) failed', error)
        if (shouldCollapseNativeRightbar) {
          try {
            rightSidebarCollapsed = Boolean(api.closePanel?.() === true)
            collapseCleared = true
          } catch (closeError) {
            console.debug('[omnimux-ensure-conversation-visible] api.closePanel fallback failed', closeError)
          }
        }
      }
    } else if (shouldCollapseNativeRightbar && typeof api?.closePanel === 'function') {
      try {
        rightSidebarCollapsed = Boolean(api.closePanel() === true)
        collapseCleared = true
      } catch (error) {
        console.debug('[omnimux-ensure-conversation-visible] api.closePanel failed', error)
      }
    }
    if (shouldCollapseNativeRightbar && !rightSidebarCollapsed) {
      try {
        if (collapseHostRightSidebar(doc)) {
          rightSidebarCollapsed = true
          collapseCleared = true
        }
      } catch (error) {
        console.debug('[omnimux-ensure-conversation-visible] collapseHostRightSidebar failed', error)
      }
    }
    if (typeof api?.setConversationCollapsed === 'function') {
      try {
        api.setConversationCollapsed(false)
        collapseCleared = true
      } catch (error) {
        console.debug('[omnimux-ensure-conversation-visible] api.setConversationCollapsed failed', error)
      }
    }
    try {
      if (doc?.documentElement?.hasAttribute?.('data-omnimux-conversation-collapsed')) {
        doc.documentElement.removeAttribute('data-omnimux-conversation-collapsed')
        collapseCleared = true
      }
      doc?.documentElement?.removeAttribute?.('data-omnimux-fullscreen-collapse-snapshot')
    } catch (error) {
      console.debug('[omnimux-ensure-conversation-visible] clear DOM collapse attrs failed', error)
    }
    return { hostFullscreenExited, collapseCleared, sessionFullscreen: true, rightSidebarCollapsed }
  }

  const domCollapsed = Boolean(doc?.documentElement?.hasAttribute?.('data-omnimux-conversation-collapsed'))
  let apiCollapsed = false
  try {
    apiCollapsed = typeof api?.getConversationCollapsed === 'function'
      ? Boolean(api.getConversationCollapsed())
      : false
  } catch {
    apiCollapsed = false
  }

  const restoreThreeColumn = Boolean(opts.sessionId)
  const needsClear = restoreThreeColumn || domCollapsed || apiCollapsed || hostFullscreenExited
  let collapseCleared = false

  if (needsClear) {
    if (domCollapsed) {
      try {
        doc.documentElement.removeAttribute('data-omnimux-conversation-collapsed')
        doc.documentElement.removeAttribute('data-omnimux-fullscreen-collapse-snapshot')
        collapseCleared = true
      } catch {}
    }

    if (typeof api?.setConversationCollapsed === 'function') {
      try {
        api.setConversationCollapsed(false)
        collapseCleared = true
      } catch {}
    }

    if (typeof api?.setFocus === 'function') {
      try {
        api.setFocus('split', undefined, {}, undefined, focusOpts)
        collapseCleared = true
      } catch {}
    }
  }

  return { hostFullscreenExited, collapseCleared, sessionFullscreen: false, rightSidebarCollapsed: false }
}
