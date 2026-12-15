/**
 * Workbench Split Layout Management.
 * Coordinates rightbar ratio reconciliation, active rightbar splitter drag,
 * and pointer lifecycle, while re-exporting split-min chrome and focus width.
 */

import {
  CONVERSATION_COLLAPSED_ATTR,
  getConversationCollapsed,
} from '../conversation-collapse.js'
import {
  conversationStageWidthPx,
  ratioFromConversationWidth,
  resolveConversationPixelBudget,
} from '../conversation-ratio.js'
import { readCurrentRightbarState } from './current-panel.js'
import { persistChatRatioNow, schedulePersistChatRatio } from './workspace-layout-store.js'
import {
  hostDocument,
  hostWindow,
  liveSnapshot,
  resolveWorkbenchLayoutHandle,
} from './host-adapter.js'
import {
  isWorkbenchPanelDragging,
  splitConversationMinApplies,
  workbenchDefaultWidthPx,
} from './geometry.js'
import { isHostRightSidebarFullscreen } from './host-fullscreen.js'
import {
  PLUGIN_RIGHTBAR_DRAGGING_ATTR,
  applyTopbarToggleCssVars,
  computeChromeLayout,
  getExpandedLeftRailBaselinePx,
  getShellSplitDragObservationCount,
  isShellSplitDragging,
  notePluginPanelWidthWrite,
  noteShellSplitDragObserved,
  readShellRailWidthPx,
  resolveConversationRatio,
  settleConversationRatioFromAuthoredGeometry,
  syncResolvedConversationRatio,
  readFrameWidthPx,
  readFrame,
} from '../sidebar-toggle-topbar.js'
import {
  WORKBENCH_SPLIT_MIN_CSS,
  WORKBENCH_SPLIT_MIN_STYLE_ID,
  clampLiveSplitDom,
  clampStoreOnPointerUp,
  ensureSplitMinChrome,
  syncSplitMaxCssVar,
  tagWorkbenchPanel,
  wrapStoreReduce,
} from './split-min-chrome.js'
import {
  applyDefaultWidth,
  persistClampedSplitWidth,
  resetWorkbenchWidthMemory,
  setWorkbenchFocus,
} from './split-focus-width.js'

export {
  WORKBENCH_SPLIT_MIN_CSS,
  WORKBENCH_SPLIT_MIN_STYLE_ID,
  applyDefaultWidth,
  clampLiveSplitDom,
  clampStoreOnPointerUp,
  ensureSplitMinChrome,
  persistClampedSplitWidth,
  resetWorkbenchWidthMemory,
  setWorkbenchFocus,
  syncSplitMaxCssVar,
  tagWorkbenchPanel,
  wrapStoreReduce,
}

let splitMinDoc = null
let splitMinUnsub = null
let splitResizeHandler = null

let lastReconciledHandle = null
let lastReconciledTarget = null
let lastReconciledViewport = null
let lastReconciledSnapshotViewport = null

export function resetSplitReconciliationForTests() {
  lastReconciledHandle = null
  lastReconciledTarget = null
  lastReconciledViewport = null
  lastReconciledSnapshotViewport = null
}

/**
 * 把「可见舞台 − 比例中栏宽」写回外壳消费的面板宽通道（方案 D7-S1′）。
 *
 * 外壳的 `panels.rightbar` 同时决定三件事：① authored 第三轨；② 拖拽起点 `rightbarBase`
 * （`setRightbar(base − dx)` 是 delta 模型）；③ 右分隔把手位置 `left = viewport − rightbar`。
 * 因此只要 `panels.rightbar ≡ 可见舞台 − 中栏`，把手就贴在真实列边界上，缩放后立刻拖拽也
 * 不会出现首帧跳变。写通道复用 `tab-viewport-reconciler` 已持有的 `layout.setRightbar()`。
 *
 * 三条硬规则：
 * - **拖拽期绝不写**：那时外壳 authored 几何是权威，代写面板宽会与指针抢同一根轨道；
 * - **只在三栏分栏态写**：中栏收起 / 右栏收起 / gui 单栏态不比例化（D6）；
 * - **口径与外壳一致**：外壳 `viewport` 取 frame 实测宽，这里用 {@link readFrameWidthPx}
 *   同一个口径，否则外壳的夹紧结果与把手位置会各算一套。
 * @param {object} [state] better-sidebar 快照状态
 * @param {{ doc?: Document, sessionId?: string, viewportWidth?: number, chatRatio?: number }} [env]
 * @returns {'written' | 'consistent' | 'skipped'} 写入 / 已一致 / 不适用
 */
function hasFrameOrViewExclusion(doc) {
  const root = doc?.documentElement
  if (!root) return true
  if (getConversationCollapsed() || root.hasAttribute?.(CONVERSATION_COLLAPSED_ATTR)) return true
  if (root.getAttribute?.('data-omnimux-nav-view') === 'business') return true
  if (isHostRightSidebarFullscreen(doc)) return true
  const frame = readFrame(doc) || doc.querySelector?.('.dshDesktopFrame, [class*="frame"]')
  if (!frame) return false
  if (frame.hasAttribute?.('data-sidebar-drawer')) return true
  if (frame.getAttribute?.('data-rightbar-collapsed') === 'true') return true
  if (frame.getAttribute?.('data-rightbar-fullscreen') === 'true') return true
  return false
}

function isNativeRightbarSplitOpen(doc, snapshot) {
  if (snapshot?.rightbarFullscreen === true || snapshot?.rightbarShown === false || snapshot?.rightbarTrack === false) {
    return false
  }
  const nativeRightbar = readCurrentRightbarState(doc)
  if (nativeRightbar.panel) {
    // Native SidebarRight panel DOM is authoritative on Next shell; never let a stale
    // snapshot.rightbarShown override a closed or fullscreen panel.
    return Boolean(
      nativeRightbar.open
      && !nativeRightbar.fullscreen
      && nativeRightbar.panel.getAttribute?.('data-sidebar-right-panel') !== 'fullscreen',
    )
  }
  return Boolean(snapshot?.rightbarShown === true && snapshot?.rightbarTrack !== false && !snapshot?.rightbarFullscreen)
}

function isSplitLayoutActive(doc, state, env = {}) {
  if (state === null) return false
  if (!doc || hasFrameOrViewExclusion(doc)) return false
  const handle = resolveWorkbenchLayoutHandle(doc)
  const snapshot = handle?.getSnapshot?.()
  if (snapshot?.rightbarFullscreen === true || snapshot?.rightbarShown === false || snapshot?.rightbarTrack === false) {
    return false
  }
  const nativeRightbar = readCurrentRightbarState(doc)
  if (nativeRightbar.panel) {
    return isNativeRightbarSplitOpen(doc, snapshot)
  }
  const resolved = state === undefined ? readAttachedStateSafely() : state
  if (resolved !== undefined) {
    return splitConversationMinApplies(resolved, env)
  }
  return Boolean(snapshot && isNativeRightbarSplitOpen(doc, snapshot))
}

export function reconcileRightbarFromRatio(state, env = {}) {
  const doc = env.doc || hostDocument()
  if (!doc) return 'skipped'
  // 拖拽期判据必须与外壳同源（INV-16）。`isWorkbenchPanelDragging` 只看**已解析的工作台面板**
  // 上的 `[data-dragging]`，而外壳右分隔线拖拽把标记打在 frame / 手柄上——只用它会漏判，
  // 于是在指针拖拽进行中写 `panels.rightbar`，与指针抢同一根轨道（H-2）。
  // 两者取并集：任一为真即不写（保守方向是「不写」，代价只是下一帧再协调）。
  if (isWorkbenchPanelDragging(doc) || isShellSplitDragging(doc)) return 'skipped'
  if (!isSplitLayoutActive(doc, state, env)) return 'skipped'
  const handle = resolveWorkbenchLayoutHandle(doc)
  if (!handle || typeof handle.setRightbar !== 'function') return 'skipped'
  const snapshot = handle.getSnapshot?.()
  const frameViewport = readFrameWidthPx(doc)
  if (!(frameViewport > 0)) return 'skipped'
  const resolvedState = state === undefined ? readAttachedStateSafely() : state
  const target = workbenchDefaultWidthPx(resolvedState, { ...env, doc, viewportWidth: frameViewport })
  if (typeof snapshot?.rightbar === 'number' && Math.abs(snapshot.rightbar - target) < 1) return 'consistent'
  const snapshotViewport = typeof snapshot?.viewportWidth === 'number' ? snapshot.viewportWidth : null
  if (
    lastReconciledHandle === handle
    && lastReconciledTarget === target
    && lastReconciledViewport === frameViewport
    && lastReconciledSnapshotViewport === snapshotViewport
  ) {
    return 'consistent'
  }
  handle.setRightbar(target, frameViewport)
  lastReconciledHandle = handle
  lastReconciledTarget = target
  lastReconciledViewport = frameViewport
  lastReconciledSnapshotViewport = snapshotViewport
  // 登记「本插件写了面板宽」：写出去的数字下一帧会被读回来，不登记就会被老用户迁移探针
  // 当成「用户亲手定过的版式」反推（H-1 的自证读数）。
  notePluginPanelWidthWrite()
  return 'written'
}

/** 宿主快照可能尚未就绪或自身抛错：协调写必须降级为「不适用」，不得冒泡。 */
function readAttachedStateSafely() {
  try {
    return liveSnapshot()?.state
  } catch {
    return undefined
  }
}

function scheduleNextFrame(callback) {
  const win = hostWindow()
  if (win?.requestAnimationFrame) {
    win.requestAnimationFrame(callback)
  } else {
    callback()
  }
}

/**
 * 本次指针释放是否要结算比例。
 *
 * `document` 级的 `pointerup` 会在**任意**点击 / 任意拖拽结束时触发；无状态守卫地结算
 * 会反推一个与用户版式无关的比例并**落盘**，覆盖用户既有比例（H-5）。因此只有
 * 「本次释放确实结束了一次外壳分隔线拖拽」才置位，且释放即消费、不留给下一次指针事件。
 */
let pendingShellSplitSettle = false

/** 最近一次观察到外壳拖拽的时间戳，用于防止待结算状态泄漏至远期无关点击（M-7）。 */
let lastShellSplitDragObservedTime = 0

/**
 * 已被结算消费掉的拖拽观察计数。
 *
 * 拖拽观察有两条来源：本模块的指针采样，以及顶栏模块的几何同步（每帧命中拖拽标记）。
 * 只有两条都算，才不会在「外壳先摘标记、后派发 pointerup」的帧序下漏掉结算。
 * 消费发生在**真正结算成功**之后，而不是在 pointerup 上：一次发生在拖拽中途的指针释放
 * 不该把待结算状态吃掉，否则拖拽结束那一次就不会再结算。
 */
let consumedShellSplitDragObservations = 0

/**
 * 观察外壳分隔线拖拽标记：命中则登记「用户亲手拖过」（迁移判据）并置本次待结算。
 * @returns {boolean} 当前是否处于外壳拖拽态
 */
function noteShellSplitDragFromDom() {
  if (!isShellSplitDragging(hostDocument())) return false
  pendingShellSplitSettle = true
  lastShellSplitDragObservedTime = Date.now()
  noteShellSplitDragObserved()
  return true
}

/** 是否还有未被消费的拖拽观察（= 上一次真实拖拽还没结算）。 */
function hasUnconsumedShellSplitDrag() {
  if (getShellSplitDragObservationCount() <= consumedShellSplitDragObservations) {
    return false
  }
  // 超过 1000ms 未检测到拖拽，视为已终止的陈旧拖拽，避免后续无关点击触发误结算（M-7）
  if (lastShellSplitDragObservedTime > 0 && Date.now() - lastShellSplitDragObservedTime > 1000) {
    consumedShellSplitDragObservations = getShellSplitDragObservationCount()
    return false
  }
  return true
}

function onSplitPointerSample() {
  noteShellSplitDragFromDom()
  try {
    tagWorkbenchPanel(hostDocument())
  } catch (error) {
    console.debug('[omnimux-split] pointer sample tagging skipped', error)
  }
  scheduleNextFrame(clampLiveSplitDom)
}

let activeRightbarDrag = null

function pluginControlsSplitGrid(doc, frame) {
  if (!doc || !frame || hasFrameOrViewExclusion(doc)) return false
  const root = doc.documentElement
  const leftCollapsed = Boolean(root?.hasAttribute?.('data-omnimux-left-collapsed') || frame.hasAttribute?.('data-sidebar-collapsed'))
  if (leftCollapsed) {
    return Boolean(root?.hasAttribute?.('data-omnimux-sidebar-toggle-topbar'))
  }
  return root?.getAttribute?.('data-omnimux-rightbar-open') === 'true'
}

function measureStartConversationWidthPx(doc, frame, fallbackPx) {
  const centerCol = frame?.querySelector?.('.dshDesktopConversationSurface, [class*="centerCol"]')
  const rectWidth = centerCol?.getBoundingClientRect?.().width
  if (typeof rectWidth === 'number' && Number.isFinite(rectWidth) && rectWidth > 0) {
    return Math.round(rectWidth)
  }
  const published = Number.parseFloat(doc?.documentElement?.style?.getPropertyValue?.('--omnimux-conversation-width') || '')
  return Number.isFinite(published) && published > 0 ? Math.round(published) : Math.round(fallbackPx)
}

function clampRightbarDragChatWidth(drag, clientX) {
  const dx = clientX - drag.startClientX
  return Math.round(Math.min(drag.maxChatWidth, Math.max(drag.minChatWidth, drag.startChatW + dx)))
}

function applyActiveRightbarDragFrame(drag) {
  const nextChatW = clampRightbarDragChatWidth(drag, drag.latestClientX)
  drag.lastChatW = nextChatW
  drag.doc.documentElement?.style?.setProperty?.('--omnimux-conversation-width', `${nextChatW}px`)
  schedulePersistChatRatio(ratioFromConversationWidth(drag.stage, nextChatW))
  return nextChatW
}

function releaseActiveDragResources(drag) {
  const win = drag.win
  if (drag.rafId !== null) {
    if (typeof win?.cancelAnimationFrame === 'function') win.cancelAnimationFrame(drag.rafId)
    else if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(drag.rafId)
    drag.rafId = null
  }
  if (drag.onLostCapture) drag.handle.removeEventListener?.('lostpointercapture', drag.onLostCapture)
  if (drag.onBlur) win?.removeEventListener?.('blur', drag.onBlur)
  if (drag.captured && drag.handle.hasPointerCapture?.(drag.pointerId)) {
    try {
      drag.handle.releasePointerCapture(drag.pointerId)
    } catch (error) {
      console.debug('[omnimux-split] releasePointerCapture skipped', error)
    }
  }
  drag.doc.documentElement?.removeAttribute?.(PLUGIN_RIGHTBAR_DRAGGING_ATTR)
  drag.doc.body?.removeAttribute?.('data-dsh-sidebar-dragging')
  drag.handle.removeAttribute?.('data-dragging')
}

function finishRightbarDrag({ commitClientX = null } = {}) {
  const drag = activeRightbarDrag
  if (!drag) return null
  activeRightbarDrag = null

  const finalChatW = typeof commitClientX === 'number' && Number.isFinite(commitClientX)
    ? clampRightbarDragChatWidth(drag, commitClientX)
    : drag.lastChatW
  drag.doc.documentElement?.style?.setProperty?.('--omnimux-conversation-width', `${finalChatW}px`)
  releaseActiveDragResources(drag)

  const finalRatio = ratioFromConversationWidth(drag.stage, finalChatW)
  persistChatRatioNow(finalRatio)
  syncResolvedConversationRatio(finalRatio)
  pendingShellSplitSettle = false
  consumedShellSplitDragObservations = getShellSplitDragObservationCount()
  try {
    applyTopbarToggleCssVars(drag.doc)
  } catch (error) {
    console.debug('[omnimux-split] applyTopbarToggleCssVars after drag failed', error)
  }
  reconcileRightbarFromRatio(undefined, { doc: drag.doc })
  return finalRatio
}

function scheduleRightbarDragFrame(drag) {
  if (drag.rafId !== null) return
  const win = drag.win
  const raf = typeof win?.requestAnimationFrame === 'function'
    ? win.requestAnimationFrame.bind(win)
    : (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : null)
  if (!raf) {
    applyActiveRightbarDragFrame(drag)
    return
  }
  drag.rafId = raf(() => {
    drag.rafId = null
    if (activeRightbarDrag === drag) {
      applyActiveRightbarDragFrame(drag)
    }
  })
}

function resolveRightbarDragBudget(target) {
  const handle = target && typeof target.closest === 'function' ? target.closest('[data-side="rightbar"]') : null
  if (!handle) return null
  const doc = handle.ownerDocument || hostDocument()
  const frame = readFrame(doc)
  if (!doc || !frame || !frame.contains?.(handle)) return null
  if (!pluginControlsSplitGrid(doc, frame) || !isSplitLayoutActive(doc, readAttachedStateSafely())) return null

  const frameW = readFrameWidthPx(doc)
  if (!(frameW > 0)) return null
  const chrome = computeChromeLayout(doc)
  const collapsed = chrome.collapsed
  // Align precedence with deriveConversationWidthPx / applyTopbarToggleCssVars (shell inline rail wins over transient DOM rect).
  const railVisiblePx = collapsed ? 0 : (readShellRailWidthPx(doc) ?? chrome.leftRailW ?? 0)
  const railBaselinePx = (!collapsed && railVisiblePx >= 200) ? railVisiblePx : getExpandedLeftRailBaselinePx()
  const stage = conversationStageWidthPx({
    viewportWidth: frameW,
    railVisiblePx,
    railBaselinePx,
    collapsed,
  })
  if (!(stage > 0)) return null

  const budget = resolveConversationPixelBudget(stage, resolveConversationRatio(doc))
  return {
    doc,
    frame,
    handle,
    stage,
    minChatWidth: budget.minChatWidth,
    maxChatWidth: budget.maxChatWidth,
    startChatW: measureStartConversationWidthPx(doc, frame, budget.chatWidth),
  }
}

function tryCaptureHandlePointer(handle, pointerId) {
  if (pointerId === null || typeof handle.setPointerCapture !== 'function') return false
  try {
    handle.setPointerCapture(pointerId)
    return true
  } catch (error) {
    console.debug('[omnimux-split] setPointerCapture skipped', error)
    return false
  }
}

function onDownPointerSample(event) {
  if (!event || event.button !== 0 || typeof event.clientX !== 'number' || !Number.isFinite(event.clientX)) return
  const budget = resolveRightbarDragBudget(event.target)
  if (!budget) return
  if (activeRightbarDrag) finishRightbarDrag({ commitClientX: null })

  event.preventDefault?.()
  event.stopImmediatePropagation?.()

  const { doc, handle, stage, minChatWidth, maxChatWidth, startChatW } = budget
  const pointerId = typeof event.pointerId === 'number' ? event.pointerId : null
  const captured = tryCaptureHandlePointer(handle, pointerId)

  doc.documentElement?.setAttribute?.(PLUGIN_RIGHTBAR_DRAGGING_ATTR, 'true')
  doc.body?.setAttribute?.('data-dsh-sidebar-dragging', '')
  handle.setAttribute?.('data-dragging', '')
  noteShellSplitDragObserved()

  const win = doc.defaultView || hostWindow()
  const drag = {
    doc,
    win,
    handle,
    pointerId,
    captured,
    startClientX: event.clientX,
    latestClientX: event.clientX,
    startChatW,
    lastChatW: startChatW,
    minChatWidth,
    maxChatWidth,
    stage,
    rafId: null,
    onLostCapture: () => { if (activeRightbarDrag === drag) finishRightbarDrag({ commitClientX: null }) },
    onBlur: () => { if (activeRightbarDrag === drag) finishRightbarDrag({ commitClientX: null }) },
  }
  if (captured) handle.addEventListener?.('lostpointercapture', drag.onLostCapture)
  win?.addEventListener?.('blur', drag.onBlur)
  activeRightbarDrag = drag
}

function matchesActiveDragPointer(event) {
  if (!activeRightbarDrag) return false
  if (activeRightbarDrag.pointerId === null || typeof event?.pointerId !== 'number') return true
  return event.pointerId === activeRightbarDrag.pointerId
}

function onMovePointerSample(event) {
  if (matchesActiveDragPointer(event)) {
    if (typeof event?.clientX === 'number' && Number.isFinite(event.clientX)) {
      event.preventDefault?.()
      activeRightbarDrag.latestClientX = event.clientX
      scheduleRightbarDragFrame(activeRightbarDrag)
    }
    return
  }
  onSplitPointerSample()
}

function onUpPointerSample(event) {
  if (matchesActiveDragPointer(event)) {
    event.preventDefault?.()
    const commitClientX = event?.type === 'pointerup' && typeof event?.clientX === 'number'
      ? event.clientX
      : null
    finishRightbarDrag({ commitClientX })
    return
  }
  // 判据必须在重置之前取：本处理器是 document 捕获阶段，早于外壳自己的 pointerup 处理器，
  // 此刻 `[data-dragging]` 可能仍在（真实分隔线拖拽）也可能从未出现（任意点击）。
  const endsShellSplitDrag = noteShellSplitDragFromDom()
    || pendingShellSplitSettle
    || hasUnconsumedShellSplitDrag()
  onSplitPointerSample()
  // 释放即消费：`onSplitPointerSample` 可能因标记尚未清除而再次置位，这里统一清掉，
  // 绝不把「本次拖拽」的待结算留给下一次任意指针释放（H-5）。
  pendingShellSplitSettle = false
  scheduleNextFrame(clampStoreOnPointerUp)
  if (endsShellSplitDrag) scheduleNextFrame(settleConversationRatioAfterDrag)
}

/**
 * 拖拽结算（方案 §4.4 / D3 的 `settling` 态）。
 *
 * 松手后必须**立刻**把终态宽度反推成比例落盘（跳过 250ms 防抖），否则用户拖到某个比例
 * 就切会话 / 关窗口时，最后一次拖拽会被防抖窗口吃掉（AC-7）。随后按稳态重算一次，
 * 由于稳态值就是 `round(舞台 × 该比例)`，重算对可见宽度是恒等变换，不会跳变。
 *
 * 两个状态守卫（H-5）：拖拽仍在进行时等真正结束；单栏态（中栏收起 / 右栏收起 / gui）
 * 不结算——那时中栏列宽不代表可见版式，落盘会覆盖用户既有比例。
 * @returns {number | null} 落盘的比例
 */
export function settleConversationRatioAfterDrag() {
  const doc = hostDocument()
  if (!doc) return null
  if (isShellSplitDragging(doc)) return null
  // 拖拽确已结束 → 观察计数一律消费（即使随后被单栏态守卫拒掉）：否则一次在单栏态下被拒的
  // 拖拽会把待结算状态留到下一次任意指针释放，在恢复三栏态后反推一个陈旧比例（H-5）。
  consumedShellSplitDragObservations = getShellSplitDragObservationCount()
  if (!isSplitLayoutActive(doc, readAttachedStateSafely())) return null
  const ratio = settleConversationRatioFromAuthoredGeometry(doc)
  if (ratio === null) return null
  reconcileRightbarFromRatio(undefined, { doc })
  return ratio
}

function addPointerListeners(doc) {
  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('pointerdown', onDownPointerSample, true)
    doc.addEventListener('pointermove', onMovePointerSample, true)
    doc.addEventListener('pointerup', onUpPointerSample, true)
    doc.addEventListener('pointercancel', onUpPointerSample, true)
  }
}

function removePointerListeners(doc) {
  if (doc && typeof doc.removeEventListener === 'function') {
    doc.removeEventListener('pointerdown', onDownPointerSample, true)
    doc.removeEventListener('pointermove', onMovePointerSample, true)
    doc.removeEventListener('pointerup', onUpPointerSample, true)
    doc.removeEventListener('pointercancel', onUpPointerSample, true)
  }
}

export function setSplitResizeHandler(handler) {
  splitResizeHandler = handler
}

/**
 * Install pointer listeners to monitor and clamp split divider dragging.
 * @param {Document} [doc]
 * @returns {() => void} uninstaller
 */
export function installSplitConversationMin(doc = hostDocument()) {
  if (!doc) return () => {}
  if (splitMinDoc === doc && splitMinUnsub) return splitMinUnsub
  uninstallSplitConversationMin()
  splitMinDoc = doc
  // 新订阅从「没有待结算拖拽」开始：历史观察计数一律视为已消费，否则安装前的任何一次
  // 拖拽观察都会让安装后的第一次任意指针释放触发结算（H-5）。
  pendingShellSplitSettle = false
  consumedShellSplitDragObservations = getShellSplitDragObservationCount()
  lastShellSplitDragObservedTime = 0
  ensureSplitMinChrome(doc)
  syncSplitMaxCssVar()
  tagWorkbenchPanel(doc)

  addPointerListeners(doc)

  const win = hostWindow()
  const onResize = () => {
    if (typeof splitResizeHandler === 'function') {
      splitResizeHandler()
    }
  }
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('resize', onResize)
  }

  splitMinUnsub = () => {
    removePointerListeners(doc)
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('resize', onResize)
    }
    if (splitMinDoc === doc) {
      splitMinDoc = null
      splitMinUnsub = null
    }
  }
  return splitMinUnsub
}

export function uninstallSplitConversationMin() {
  if (activeRightbarDrag) {
    finishRightbarDrag({ commitClientX: null })
  }
  if (typeof splitMinUnsub === 'function') {
    splitMinUnsub()
  }
  splitMinUnsub = null
  splitMinDoc = null
  resetSplitReconciliationForTests()
}
