/**
 * Workbench 焦点决策状态机：会话 × Tab 的 chat / gui / split 纯逻辑。
 *
 * 负责 Tab 身份（occupant 判定、标题回退）、每会话每 Tab 的焦点记录
 * （localStorage 持久化 + 内存镜像），以及从几何推断当前 active focus。
 * 不写 store、不改 DOM：写几何的动作（setWorkbenchFocus）留在装配层。
 */

import { getConversationCollapsed } from '../conversation-collapse.js'
import { activeNativeTab, currentSessionId, getWorkbenchSidebarRight, hostDocument } from './host-adapter.js'
import { readCurrentRightbarState } from './current-panel.js'
import { isHostRightSidebarFullscreen } from './host-fullscreen.js'
import { nearPx, workbenchGuiWidthPx } from './geometry.js'
import {
  WORKBENCH_FOCUS,
  focusRecordForTab,
} from './focus-store.js'

export {
  WORKBENCH_FOCUS,
  WORKBENCH_TAB_TITLE_FALLBACKS,
  WORKBENCH_TAB_TITLE_FALLBACKS_EN,
  resolveWorkbenchTabTitle,
  isWorkbenchTab,
  resolveDefaultFocus,
  loadSessionFocusMap,
  persistSessionFocus,
  focusRecordForTab,
  resetWorkbenchFocusMemory,
} from './focus-store.js'

/**
 * Infer the current focus from native panel state (or explicit geometry object in unit tests).
 * Chat = collapsed panel. GUI = fullscreen or panel ≈ viewport − left rail. Else split.
 */
export function inferWorkbenchFocus(state, env = {}) {
  if (state !== undefined) {
    if (!state || state.panelOpen === false) return WORKBENCH_FOCUS.chat
    if (state.fullscreen === true) return WORKBENCH_FOCUS.gui
    if (typeof state.width === 'number' && nearPx(state.width, workbenchGuiWidthPx(state, env))) {
      return WORKBENCH_FOCUS.gui
    }
    return WORKBENCH_FOCUS.split
  }
  const sidebarRight = getWorkbenchSidebarRight()
  const doc = env?.doc || hostDocument()
  const hasNative = typeof sidebarRight?.isExpanded === 'function'
  const panelOpen = hasNative ? Boolean(sidebarRight.isExpanded()) : readCurrentRightbarState(doc).open
  if (!panelOpen) return WORKBENCH_FOCUS.chat
  const isFs = Boolean(sidebarRight?.isFullscreen?.() || isHostRightSidebarFullscreen(doc))
  return isFs ? WORKBENCH_FOCUS.gui : WORKBENCH_FOCUS.split
}

export function getWorkbenchFocus(env = {}) {
  const sidebarRight = getWorkbenchSidebarRight()
  const doc = env?.doc || hostDocument()
  const hasNative = typeof sidebarRight?.isExpanded === 'function'
  const nativeState = readCurrentRightbarState(doc)
  const panelOpen = hasNative ? Boolean(sidebarRight.isExpanded()) : nativeState.open
  if (!panelOpen) return WORKBENCH_FOCUS.chat

  const sessionId = currentSessionId()
  const tabId = activeNativeTab(sidebarRight)?.kind
  const record = focusRecordForTab(sessionId, tabId)
  const inferred = (sidebarRight?.isFullscreen?.() || nativeState.fullscreen || isHostRightSidebarFullscreen(doc))
    ? WORKBENCH_FOCUS.gui
    : WORKBENCH_FOCUS.split

  // Preserve explicit gui intent while the panel is open (#356).
  if (record.explicit === true && record.mode === WORKBENCH_FOCUS.gui) {
    return WORKBENCH_FOCUS.gui
  }
  // Sticky middle-collapse also reports as gui while the right panel is open (#372).
  if (getConversationCollapsed()) {
    return WORKBENCH_FOCUS.gui
  }
  if (record.explicit !== true) {
    record.mode = inferred
  }
  return inferred
}
