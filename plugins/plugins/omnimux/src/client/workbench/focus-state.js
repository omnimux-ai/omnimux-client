/**
 * Workbench 焦点决策状态机：会话 × Tab 的 chat / gui / split 纯逻辑。
 *
 * 负责 Tab 身份（occupant 判定、标题回退）、每会话每 Tab 的焦点记录
 * （localStorage 持久化 + 内存镜像），以及从几何推断当前 active focus。
 * 不写 store、不改 DOM：写几何的动作（setWorkbenchFocus）留在装配层。
 */

import { getConversationCollapsed } from '../conversation-collapse.js'
import { activeTabId, liveSnapshot } from './host-adapter.js'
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
 * Infer the current focus from live panel geometry. Chat = collapsed panel
 * (conversation still mounted). GUI = panel ≈ viewport − left rail. Else split.
 */
export function inferWorkbenchFocus(state, env = {}) {
  if (!state || state.panelOpen === false) return WORKBENCH_FOCUS.chat
  if (typeof state.width === 'number' && nearPx(state.width, workbenchGuiWidthPx(state, env))) {
    return WORKBENCH_FOCUS.gui
  }
  return WORKBENCH_FOCUS.split
}

export function getWorkbenchFocus(env = {}) {
  const snapshot = liveSnapshot()
  const state = snapshot?.state
  if (!state || state.panelOpen === false) return WORKBENCH_FOCUS.chat
  const inferred = inferWorkbenchFocus(state, env)
  const tabId = activeTabId(state)
  const record = focusRecordForTab(snapshot?.sessionId, tabId)

  // Preserve explicit gui intent while the panel is open. A width sized for the
  // collapsed ~56px rail is farther than NEAR from the expanded-rail gui target;
  // rewriting record.mode to split here makes syncWorkbenchGuiWidth no-op and
  // leaves the right panel covering the session list (#356).
  if (record.mode === WORKBENCH_FOCUS.gui && state?.panelOpen !== false) {
    return WORKBENCH_FOCUS.gui
  }
  // Sticky middle-collapse also reports as gui while the right panel is open (#372).
  if (getConversationCollapsed() && state?.panelOpen !== false) {
    return WORKBENCH_FOCUS.gui
  }
  record.mode = inferred
  return inferred
}
