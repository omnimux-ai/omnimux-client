/**
 * 页面级全屏与分栏视窗模式调和器（Tab Viewport Reconciler）。
 *
 * Issue #2516 一级入口按意图全屏：
 * 1. 左侧打开右侧页面默认全屏。调和器不得把未标记 explicit 的全屏拆回三栏（图 1 真凶）。
 * 2. 同会话内部换页签锁当前布局，不按目标页默认弹全屏。
 * 3. 用户点官方全屏/分栏按钮才写入页面钥匙 + 会话钥匙。
 * 4. 切换会话时按目标会话钥匙恢复三栏或会话全屏，不把 A 的布局带到 B。
 * 5. 判定只依赖面板模式键与页签身份，不读左侧会话列表渲染事实。
 */

import {
  hostDocument,
  liveSnapshot,
  activeTabId,
  currentSessionId,
  getWorkbenchSidebarRight,
  getWorkbenchLayout,
  resolveWorkbenchLayoutHandle,
} from './host-adapter.js'
import { reconcileRightbarFromRatio } from './split-layout.js'
import { notePluginPanelWidthWrite, isShellSplitDragging } from '../sidebar-toggle-topbar.js'
import { isWorkbenchPanelDragging } from './geometry.js'
import {
  focusRecordForTab,
  persistSessionFocus,
  WORKBENCH_FOCUS,
  isWorkbenchTab,
  WORKBENCH_TAB_TITLE_FALLBACKS,
} from './focus-state.js'
import {
  isHostRightSidebarFullscreen,
  enterHostRightSidebarFullscreen,
  exitHostRightSidebarFullscreen,
} from './host-fullscreen.js'
import { currentRightbarPanel } from './current-panel.js'
import {
  applyConversationCollapsedAttr,
  persistConversationCollapsed,
  persistSessionThreeColumn,
  loadSessionThreeColumn,
} from '../conversation-collapse.js'
const PROGRAMMATIC_LOCK_MS = 80

const TITLE_TO_TAB_ID = new Map(
  Object.entries(WORKBENCH_TAB_TITLE_FALLBACKS).map(([tabId, title]) => [title, tabId])
)

/**
 * 确保分栏状态下右侧工作台处于健康宽度，防止桌面端 layout 曾经被误拖拽至 300px 极端窄缝，
 * 导致中间会话栏被强行拉扯出 500px 黑色空洞。
 *
 * 比例制落地后，右栏宽度是「可见舞台 − 比例中栏宽」的函数，**唯一写入者**是
 * `split-layout.reconcileRightbarFromRatio`（D7-S1′）。本函数因此先让比例协调写说话：
 * 若它已接管（写入或已一致），这里绝不另写一个 45% 健康值——两个写入者会在换页签与
 * 缩放之间来回打架。只有当比例权威不适用（拿不到外壳 layout 句柄 / 非三栏分栏态）时，
 * 才退回原有的「健康宽度」兜底。
 * @param {Document} [doc]
 */
export function ensureHealthySplitWidth(doc = hostDocument()) {
  if (!doc) return
  // 拖拽期间严格禁止任何写入（INV-16 / H-2）：绝对不穿透至 45% 兜底写，彻底阻断与指针抢轨
  if (isWorkbenchPanelDragging(doc) || isShellSplitDragging(doc)) return
  if (reconcileRightbarFromRatio(liveSnapshot()?.state, { doc }) !== 'skipped') return
  const win = doc.defaultView || globalThis.window
  const viewport = win?.innerWidth || 1728
  const targetHealthyWidth = Math.max(500, Math.round(viewport * 0.45))

  const layout = getWorkbenchLayout()
  if (layout && typeof layout.setRightbar === 'function') {
    try {
      const snap = layout.getSnapshot?.()
      if (snap && typeof snap.rightbar === 'number' && snap.rightbar < 450) {
        layout.setRightbar(targetHealthyWidth, viewport)
        // 兜底通道同样在写外壳 `panels.rightbar`：登记它，否则迁移探针会把插件自己写出的
        // 几何当成「用户亲手定过的版式」反推（H-1）。
        notePluginPanelWidthWrite()
        return
      }
    } catch {}
  }

  // DOM React Fiber 兜底探测（兼容旧壳 .dshDesktopFrame 与 Next 壳 [class*="frame"]）
  try {
    const layoutHandle = resolveWorkbenchLayoutHandle(doc)
    if (layoutHandle && layoutHandle !== layout) {
      const snap = layoutHandle.getSnapshot?.()
      if (snap && typeof snap.rightbar === 'number' && snap.rightbar < 450) {
        layoutHandle.setRightbar(targetHealthyWidth, viewport)
        notePluginPanelWidthWrite()
      }
    }
  } catch {}
}

/**
 * 解析当前激活的 Tab 标识符。
 * 优先级：官方公开读面 ctx.sidebarRight.active() > better-sidebar 状态 snapshot.activeTabId > DOM 活跃 tab 标题反查。
 * @param {Document} [doc]
 * @param {object} [sidebarRight]
 * @returns {string | undefined}
 */
export function resolveCurrentTabId(doc = hostDocument(), sidebarRight = getWorkbenchSidebarRight()) {
  if (sidebarRight && typeof sidebarRight.active === 'function') {
    try {
      const active = sidebarRight.active()
      const key = active && (active.kind || active.type || active.id)
      if (typeof key === 'string' && key) return key
    } catch {}
  }
  const snap = liveSnapshot()
  const fromSnap = activeTabId(snap?.state)
  if (typeof fromSnap === 'string' && fromSnap && isWorkbenchTab(fromSnap)) return fromSnap

  // DOM 查找：检查 better-sidebar 活跃 Tab 或 dockkit tab
  if (doc && typeof doc.querySelector === 'function') {
    try {
      const activeTabEl = doc.querySelector('[data-dsh-better-sidebar] [class*="tabActive"], [class*="tabActive"]')
      const title = activeTabEl?.getAttribute?.('title') || activeTabEl?.textContent?.trim()
      if (title && TITLE_TO_TAB_ID.has(title)) {
        return TITLE_TO_TAB_ID.get(title)
      }
      const dockkitTab = activeTabEl?.getAttribute?.('data-dockkit-tab')
      if (dockkitTab) return dockkitTab
    } catch {}
  }

  // 顶层通用兜底：查找 [role="tab"][aria-selected="true"] 上的标识
  if (doc && typeof doc.querySelector === 'function') {
    try {
      const activeTabEl = doc.querySelector('[role="tab"][aria-selected="true"]')
      const tabId = activeTabEl?.getAttribute?.('data-dockkit-tab')
      if (tabId) return tabId
    } catch {}
  }

  return fromSnap || undefined
}

/**
 * 创建调和控制器实例（无侵入、高内聚、易测试）。
 * @param {object} [deps]
 * @returns {{ sync: () => void, reset: () => void }}
 */
export function createTabViewportReconciler(deps = {}) {
  const getDoc = deps.getDoc || hostDocument
  const getSessionId = deps.getSessionId || currentSessionId
  const getTabId = deps.getTabId || (() => resolveCurrentTabId(getDoc()))
  const getFocusRecord = deps.getFocusRecord || focusRecordForTab
  const persistFocus = deps.persistFocus || persistSessionFocus
  const persistThreeColumn = deps.persistSessionThreeColumn || persistSessionThreeColumn
  const loadThreeColumn = deps.loadSessionThreeColumn || loadSessionThreeColumn
  const isFullscreen = deps.isFullscreen || (() => isHostRightSidebarFullscreen(getDoc()))
  const persistCollapsed = deps.persistConversationCollapsed || persistConversationCollapsed
  const applyCollapsedAttr = deps.applyConversationCollapsedAttr || applyConversationCollapsedAttr
  const closePanel = deps.closePanel || (() => {
    try { getDoc()?.defaultView?.__omnimuxWorkbench?.closePanel?.() } catch {}
  })
  const setFocus = deps.setFocus || ((mode) => {
    try { getDoc()?.defaultView?.__omnimuxWorkbench?.setFocus?.(mode, undefined, {}, undefined, { persistUserIntent: false }) } catch {}
  })

  let lastActiveTabId = null
  let lastMode = null
  let lastSessionId = null
  /** 上一轮观测时面板是否展开；`null` 表示尚未观测过。 */
  let lastPanelOpen = null
  let isReconciling = false
  let programmaticDepth = 0
  let unlockTimer = null
  let modeGestureSuppressedUntil = 0

  function scheduleUnlock() {
    if (unlockTimer) clearTimeout(unlockTimer)
    unlockTimer = setTimeout(() => {
      if (programmaticDepth === 0) {
        isReconciling = false
      }
      unlockTimer = null
    }, PROGRAMMATIC_LOCK_MS)
  }

  function sync() {
    const doc = getDoc()
    if (!doc) return

    // 检查当前会话面板是否展开展示（rc.3 的隐藏旧会话面板不算）
    const panel = currentRightbarPanel(doc)
    if (!panel || !panel.hasAttribute?.('data-sidebar-right-open')) {
      const closedSessionId = getSessionId()
      if (closedSessionId) lastSessionId = closedSessionId
      lastActiveTabId = null
      lastMode = null
      lastPanelOpen = false
      return
    }

    lastPanelOpen = true

    const currentMode = isFullscreen() ? 'fullscreen' : 'push'
    const currentTab = getTabId()
    const sessionId = getSessionId()

    // 1. 会话切换：首次只记身份。之后按目标会话钥匙恢复，不得把右侧全屏带过来。
    // 若正处于工作台程序化切会话打开面板流程（isReconciling），仅同步新会话身份而不误关刚打开的面板。
    if (sessionId && sessionId !== lastSessionId) {
      const isFirstSight = lastSessionId == null
      lastSessionId = sessionId
      lastActiveTabId = currentTab
      lastMode = currentMode
      if (isFirstSight || isReconciling) return
      const threeColumn = loadThreeColumn(sessionId)
      isReconciling = true
      try {
        // DSH 原生右侧栏按会话独立保存 expanded/mode；跨会话只收口全屏防串屏，
        // 不得误关目标会话在 push 分栏态下已展开的原生面板（如 omnimux-bots:inspector、Files）。
        if (currentMode !== 'fullscreen') {
          applyCollapsedAttr(false, doc)
          return
        }
        if (threeColumn) {
          try { setFocus('split') } catch (error) { console.debug('[omnimux-tab-viewport] setFocus(split) on session switch failed', error) }
          applyCollapsedAttr(false, doc)
          if (doc?.documentElement) {
            doc.documentElement.removeAttribute('data-omnimux-fullscreen-collapse-snapshot')
          }
        } else {
          try {
            exitHostRightSidebarFullscreen(doc, { allowFallback: false })
          } catch (error) {
            console.debug('[omnimux-tab-viewport] exitHostRightSidebarFullscreen on session switch failed', error)
          }
          try {
            closePanel()
          } catch (error) {
            console.debug('[omnimux-tab-viewport] closePanel on session switch failed', error)
          }
          try {
            setFocus('chat')
          } catch (error) {
            console.debug('[omnimux-tab-viewport] setFocus(chat) on session switch failed', error)
          }
          applyCollapsedAttr(false, doc)
        }
      } finally {
        lastMode = isFullscreen() ? 'fullscreen' : 'push'
        scheduleUnlock()
      }
      return
    }

    // 2. 同会话内部换页签：锁当前布局，不按目标页默认弹全屏。
    if (currentTab && currentTab !== lastActiveTabId) {
      lastActiveTabId = currentTab
      lastMode = currentMode
      if (currentMode === 'push') {
        ensureHealthySplitWidth(doc)
      }
      return
    }

    // 3. 正在自动化调和模式或程序化退全屏抑制窗口内，不当作用户手势写入偏好
    if (isReconciling || Date.now() < modeGestureSuppressedUntil) {
      lastMode = currentMode
      return
    }

    // 4. 用户手势：同一会话内点官方全屏/分栏。默认全屏不得走这里被拆掉。
    if (lastMode && currentMode !== lastMode) {
      lastMode = currentMode
      const isFs = currentMode === 'fullscreen'
      if (sessionId) {
        persistCollapsed(isFs, sessionId)
        persistThreeColumn(!isFs, sessionId)
        if (currentTab && isWorkbenchTab(currentTab)) {
          persistFocus(sessionId, currentTab, {
            mode: isFs ? WORKBENCH_FOCUS.gui : WORKBENCH_FOCUS.split,
            explicit: true,
          })
        }
      }
      if (isFs) {
        applyCollapsedAttr(true, doc)
      } else {
        applyCollapsedAttr(false, doc)
        if (doc?.documentElement) {
          doc.documentElement.removeAttribute('data-omnimux-fullscreen-collapse-snapshot')
        }
        ensureHealthySplitWidth(doc)
      }
      return
    }

    lastActiveTabId = currentTab
    lastMode = currentMode
  }

  return {
    sync,
    beginProgrammatic() {
      programmaticDepth += 1
      isReconciling = true
      if (unlockTimer) {
        clearTimeout(unlockTimer)
        unlockTimer = null
      }
    },
    endProgrammatic() {
      programmaticDepth = Math.max(0, programmaticDepth - 1)
      if (programmaticDepth > 0) return
      const activeSession = getSessionId()
      if (activeSession) lastSessionId = activeSession
      lastMode = isFullscreen() ? 'fullscreen' : 'push'
      lastActiveTabId = getTabId()
      isReconciling = true
      scheduleUnlock()
    },
    suppressModeGesture(durationMs = PROGRAMMATIC_LOCK_MS) {
      const ttl = Number.isFinite(durationMs) ? Math.max(0, durationMs) : PROGRAMMATIC_LOCK_MS
      modeGestureSuppressedUntil = Math.max(modeGestureSuppressedUntil, Date.now() + ttl)
    },
    reset() {
      lastActiveTabId = null
      lastMode = null
      lastSessionId = null
      lastPanelOpen = null
      isReconciling = false
      programmaticDepth = 0
      modeGestureSuppressedUntil = 0
      if (unlockTimer) {
        clearTimeout(unlockTimer)
        unlockTimer = null
      }
    },
  }
}

/**
 * 安装页面级视窗模式调和器。
 * @param {Document} [doc]
 * @returns {() => void} 卸载清理函数
 */
export function installTabViewportReconciler(doc = hostDocument()) {
  if (!doc?.documentElement) return () => {}

  const reconciler = createTabViewportReconciler({ getDoc: () => doc })
  reconciler.sync()
  try {
    const win = doc.defaultView
    if (win) {
      win.__omnimuxTabViewport = reconciler
      // 公开缝：跨插件（如 omnimux-workflow 的应用打开通道）进入官方全屏的唯一入口，
      // 消费方只调缝、不复制宿主按钮选择器；卸载时按身份回收，绝不留野引用。
      win.__omnimuxEnterRightSidebarFullscreen = enterHostRightSidebarFullscreen
    }
  } catch {}

  const Observer = doc.defaultView?.MutationObserver
  if (typeof Observer !== 'function') return () => {}

  const observer = new Observer(() => {
    reconciler.sync()
  })

  // 观察属性变化与子树变化（覆盖面板模式属性与 tab 切换）
  observer.observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['data-sidebar-right-panel', 'data-sidebar-right-open', 'hidden', 'aria-hidden', 'data-dockkit-tab', 'aria-selected', 'class'],
  })

  // 监听点击事件辅助触发（确保用户点击 Tabbar 或模式按钮时立即触发调和）
  const handleClick = () => {
    setTimeout(() => {
      reconciler.sync()
    }, 0)
  }
  doc.addEventListener('click', handleClick, { capture: true, passive: true })

  return () => {
    observer.disconnect()
    doc.removeEventListener('click', handleClick, { capture: true })
    try {
      const win = doc.defaultView
      if (win && win.__omnimuxTabViewport === reconciler) delete win.__omnimuxTabViewport
      if (win && win.__omnimuxEnterRightSidebarFullscreen === enterHostRightSidebarFullscreen) {
        delete win.__omnimuxEnterRightSidebarFullscreen
      }
    } catch {}
    reconciler.reset()
  }
}
