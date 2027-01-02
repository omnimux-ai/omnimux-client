/**
 * Workbench Sidebar Controller.
 * Coordinates sidebar lifecycle, stage overlay release, session toasts,
 * and workbench tab operations.
 */

import { getNativeTabDedupeKey } from '@omnimux/client-shared/native-workbench-tab'
import {
  currentSessionId,
  getWorkbenchLayout,
  getWorkbenchSessions,
  getWorkbenchSidebarRight,
  getWorkbenchSidebarRightTabs,
  getWorkbenchWorkspaces,
  hasMountedSessionFeed,
  hostDocument,
  hostWindow,
  isNativeTabRegistered,
  isSessionSingletonKind,
  isTabInFloat,
  listNativeOpenTabs,
  mountedSessionId,
  navigateToWorkbenchSession,
  queueNativeBackgroundOpen,
  resolveTargetSessionForWorkbench,
  waitForMountedSession,
  waitMs,
} from './host-adapter.js'
import {
  WORKBENCH_FOCUS,
  isWorkbenchTab,
  loadSessionFocusMap,
  resolveDefaultFocus,
} from './focus-state.js'
import { notifyWorkbenchChange } from './event-bus.js'
import { isRailRowActive, requestRailActivationSync } from './sidebar-activation.js'
import { setWorkbenchFocus } from './split-layout.js'
import {
  enterHostRightSidebarFullscreen,
  findHostFullscreenEnterButton,
  isHostRightSidebarFullscreen,
} from './host-fullscreen.js'
import { getForcedWorkbenchFocus, withForcedWorkbenchFocus } from './forced-focus.js'

export { getForcedWorkbenchFocus, withForcedWorkbenchFocus }

export const WORKBENCH_GLOBAL_KEY = '__omnimuxWorkbench'

export {
  WORKBENCH_LEFT_RAIL_SYNC_DEBOUNCE_MS,
  WORKBENCH_LEFT_RAIL_SETTLE_MS,
  installWorkbenchLeftRailObserver,
  uninstallWorkbenchLeftRailObserver,
  syncWorkbenchGuiWidth,
} from './rail-sync.js'

const EMPTY_BOX = Object.freeze({ top: 0, left: 0, width: 0, height: 0 })
const TOAST_ID = 'omnimux-workbench-needs-session'
const SEAT_UNMOUNTED_RE = /no session surface is mounted/i
const HOST_SHELL_PROBE_SELECTOR = '[data-sidebar-right-panel], [data-sidebar-right-session], .dshDesktopFrame, [class*="frame"]'
const CHOOSER_SELECTORS = [
  'button[aria-label="Add workspace"]',
  'button[aria-label="添加工作区"]',
  'button[aria-label="Choose workspace"]',
  'button[aria-label="选择工作区"]',
  'input[aria-label="Choose workspace"]',
  'input[aria-label="选择工作区"]',
]

function releaseStageGlobal(win, current) {
  try {
    const stage = win ? win.__omnimuxStage : null
    if (stage && typeof stage.release === 'function') {
      stage.release(current)
    }
  } catch {
    // ignore
  }
}

function clearStageDataset(dataset, current) {
  if (dataset && dataset.dshProductStage === current) {
    try {
      delete dataset.dshProductStage
    } catch {
      // ignore
    }
  }
}

function dispatchStageEvent(win) {
  try {
    if (win && typeof win.dispatchEvent === 'function') {
      win.dispatchEvent(new CustomEvent('dsh-product-stage', { detail: { id: null } }))
    }
  } catch {
    // ignore
  }
}

/**
 * Library overlays claim data-dsh-product-stage, which hides the native
 * right-sidebar panel. Opening a workbench tab must drop that claim.
 */
export function releaseCurrentProductStage() {
  const win = hostWindow()
  const doc = hostDocument()
  const root = doc ? doc.documentElement : null
  const dataset = root ? root.dataset : null
  const current = dataset ? dataset.dshProductStage : null
  if (!current) return false

  releaseStageGlobal(win, current)
  clearStageDataset(dataset, current)
  dispatchStageEvent(win)
  return true
}

function tryFocusElement(el) {
  try {
    if (typeof el.focus === 'function') {
      el.focus({ preventScroll: false })
    }
    if (typeof el.scrollIntoView === 'function') {
      const reducedMotion = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
      el.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'auto' : 'smooth' })
    }
  } catch {
    // ignore
  }
}

function focusWorkspaceChooser(doc) {
  for (const selector of CHOOSER_SELECTORS) {
    const el = doc.querySelector(selector)
    if (el) {
      tryFocusElement(el)
      return
    }
  }
}

function createToastElement(doc) {
  const existing = doc.getElementById(TOAST_ID)
  if (existing) existing.remove()
  const toast = doc.createElement('div')
  toast.id = TOAST_ID
  toast.setAttribute('role', 'status')
  toast.textContent = '请先添加工作区，再打开此面板'
  toast.style.cssText = [
    'position:fixed',
    'left:50%',
    'bottom:28px',
    'transform:translateX(-50%)',
    'z-index:100000',
    'max-width:min(420px,90vw)',
    'padding:10px 14px',
    'border-radius:10px',
    'font:var(--dsw-font-s-14, 13px/18px system-ui)',
    'color:var(--dsw-alias-label-primary, #f8fafc)',
    'background:var(--dsw-alias-bg-layer-2, #1c1c1f)',
    'border:1px solid var(--dsw-alias-border-l1, #334155)',
    'box-shadow:var(--dsw-shadow-lv2, 0 8px 24px rgba(0,0,0,.35))',
    'pointer-events:none',
  ].join(';')
  return toast
}

let toastTimer = null

function clearToastTimer() {
  if (toastTimer == null) return
  const win = hostWindow()
  if (win && typeof win.clearTimeout === 'function') {
    win.clearTimeout(toastTimer)
  } else {
    clearTimeout(toastTimer)
  }
  toastTimer = null
}

function scheduleToastDismissal(win, toast) {
  clearToastTimer()
  if (win && typeof win.setTimeout === 'function') {
    toastTimer = win.setTimeout(() => {
      try {
        toast.remove()
      } catch {
        // ignore
      }
      toastTimer = null
    }, 3200)
  }
}

/**
 * Surface a short cue when a workbench tab is opened without an active session.
 * @param {Document} [doc]
 * @returns {boolean}
 */
export function nudgeWorkbenchNeedsSession(doc = hostWindow()?.document) {
  if (!doc || typeof doc.createElement !== 'function') return false
  focusWorkspaceChooser(doc)
  const toast = createToastElement(doc)
  try {
    if (doc.body) {
      doc.body.appendChild(toast)
    }
    scheduleToastDismissal(hostWindow(), toast)
  } catch {
    return false
  }
  return true
}

function closeDetails() {
  try {
    const layout = getWorkbenchLayout()
    if (typeof layout?.closeDetails === 'function') {
      layout.closeDetails()
    }
  } catch {
    // layout may be an unwired Proxy
  }
}

function resolveTargetFocusMode(sessionId, tabId) {
  const map = loadSessionFocusMap(sessionId)
  const record = map[tabId]
  if (record?.explicit === true && (record.mode === WORKBENCH_FOCUS.gui || record.mode === WORKBENCH_FOCUS.split)) {
    return record.mode
  }
  return resolveDefaultFocus(tabId)
}

let openRequestSeq = 0

/** 测试专用：重置并发打开请求序号与 Toast 定时器。 */
export function resetSidebarControllerForTests() {
  openRequestSeq = 0
  clearToastTimer()
}

/**
 * 切回会话后刚展开右栏时，等待宿主全屏按钮完成当前帧渲染；无宿主框架 DOM（如离线单测）时立即返回。
 */
async function waitForFullscreenEnterControl(doc, maxWaitMs, isStillCurrent) {
  if (!doc || typeof doc.querySelector !== 'function' || typeof doc.querySelectorAll !== 'function' || maxWaitMs <= 0) {
    return false
  }
  if (!isStillCurrent()) return false
  const hasFullscreenOrControl = () => {
    try {
      return Boolean(isHostRightSidebarFullscreen(doc) || findHostFullscreenEnterButton(doc))
    } catch (error) {
      console.debug('[omnimux-workbench] fullscreen control probe failed', error)
      return false
    }
  }
  if (hasFullscreenOrControl()) return true
  let hasHostShell = false
  try {
    hasHostShell = Boolean(doc.querySelector(HOST_SHELL_PROBE_SELECTOR))
  } catch (error) {
    console.debug('[omnimux-workbench] host shell probe failed', error)
    return false
  }
  if (!hasHostShell) return false
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    if (!isStillCurrent()) return false
    await waitMs(30)
    if (!isStillCurrent()) return false
    if (hasFullscreenOrControl()) return true
  }
  return isStillCurrent() && hasFullscreenOrControl()
}

/**
 * Open a workbench tab in the right panel. Never claims a product stage.
 * @param {{ tabId?: string, id?: string, title?: string, path?: string,
 *   meta?: object, extra?: object, sessionId?: string, cwd?: string,
 *   timeoutMs?: number, preserveLayout?: boolean, reveal?: boolean, focus?: string }} [opts]
 * @returns {Promise<boolean>}
 */
async function runNativeActionWithSeatRetry(action, { timeoutMs = 4000, canRetry = () => true, label = 'openTab' } = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs)
  while (true) {
    try {
      action()
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error ?? '')
      if (!SEAT_UNMOUNTED_RE.test(message)) {
        console.warn(`[omnimux-workbench] native ${label} failed`, error)
        return false
      }
      if (Date.now() >= deadline || !canRetry()) {
        console.warn(`[omnimux-workbench] native ${label} timed out waiting for mounted session surface`, error)
        return false
      }
      await waitMs(50)
      if (!canRetry()) return false
    }
  }
}

async function openNativeTabWithSeatRetry(sidebarRight, kind, params, options = {}) {
  return runNativeActionWithSeatRetry(
    () => { sidebarRight.openTab(kind, params ? { params } : undefined) },
    { ...options, label: 'openTab' },
  )
}

function resolveFallbackDedupeKey(tab) {
  const projectId = tab?.meta?.clip?.projectId
  if (typeof projectId === 'string' && projectId) return `clip:${projectId}`
  const appId = tab?.meta?.appId
  if (typeof appId === 'string' && appId) return `app:${appId}`
  return undefined
}

function findExistingNativeTabForDedupe({ sidebarRight, sidebarRightTabs, sessionId, tabId, opts, mergedMeta, win }) {
  if (typeof sidebarRight?.focus !== 'function') return undefined
  const wb = win?.__omnimuxWorkbench
  const dedupeKeyFn = getNativeTabDedupeKey(tabId)
    || (typeof wb?.getTabDedupeKey === 'function' ? wb.getTabDedupeKey(tabId) : undefined)
  const definition = typeof sidebarRightTabs?.get === 'function' ? sidebarRightTabs.get(tabId) : undefined
  const isMultiple = definition?.multiple === true || typeof dedupeKeyFn === 'function'
  const openTabs = listNativeOpenTabs(sessionId, sidebarRight)
  if (!Array.isArray(openTabs) || openTabs.length === 0) return undefined
  if (!isMultiple) {
    if (!isSessionSingletonKind(tabId, sidebarRightTabs)) return undefined
    let activeTab = null
    try {
      activeTab = typeof sidebarRight.active === 'function' ? sidebarRight.active() : null
    } catch (error) {
      console.debug('[omnimux-workbench] sidebarRight.active read failed during singleton lookup', error)
    }
    if (activeTab?.id && activeTab?.kind === tabId && openTabs.some((entry) => entry?.kind === tabId && entry.tabId === activeTab.id)) {
      return activeTab.id
    }
    const existing = openTabs.find((entry) => entry?.kind === tabId && entry.tabId)
    return existing?.tabId
  }
  const computeKey = (tab) => {
    if (typeof dedupeKeyFn === 'function') {
      try {
        const key = dedupeKeyFn(tab)
        if (typeof key === 'string' && key) return key
      } catch (error) {
        console.debug('[omnimux-workbench] dedupeKey failed for', tabId, error)
      }
    }
    return resolveFallbackDedupeKey(tab)
  }
  const wantedId = typeof opts.id === 'string' && opts.id ? opts.id : undefined
  const wantedKey = computeKey({ id: wantedId, meta: mergedMeta })
  for (const entry of openTabs) {
    if (entry?.kind !== tabId || !entry.tabId) continue
    if (wantedId && entry.tabId === wantedId) return entry.tabId
    if (!wantedKey) continue
    const overlayMeta = typeof wb?.getTabOverlay === 'function' ? wb.getTabOverlay(entry.tabId, sessionId)?.meta : undefined
    const existingKey = computeKey({ id: entry.tabId, meta: overlayMeta })
    if (existingKey && existingKey === wantedKey) return entry.tabId
  }
  return undefined
}

async function openNativeWorkbenchTab({ opts, tabId, forcedFocus, reqSeq, sessions, layout, stage, expectedInitialSession, timeoutMs, contextMatches }) {
  const sidebarRight = getWorkbenchSidebarRight()
  const sidebarRightTabs = getWorkbenchSidebarRightTabs()
  if (!sidebarRight || typeof sidebarRight.openTab !== 'function') return false

  const resolved = await resolveTargetSessionForWorkbench({
    sessions,
    workspaces: getWorkbenchWorkspaces(),
    explicitId: opts.sessionId,
  })
  if (!contextMatches(expectedInitialSession) || getWorkbenchSidebarRight() !== sidebarRight) return false

  const sessionId = resolved.sessionId
  if (!sessionId) {
    if (resolved.source === 'no-workspace') {
      nudgeWorkbenchNeedsSession()
    }
    return false
  }

  const liveBeforeNav = currentSessionId(sessions)
  if (expectedInitialSession === undefined && liveBeforeNav && liveBeforeNav !== sessionId) return false

  const params = {}
  if (typeof opts.title === 'string' && opts.title) params.title = opts.title
  if (typeof opts.path === 'string' && opts.path && opts.path !== tabId) params.path = opts.path
  if (opts.extra && typeof opts.extra === 'object') params.extra = opts.extra
  if (opts.view && typeof opts.view === 'object') params.view = opts.view
  const mergedMeta = opts.meta && typeof opts.meta === 'object'
    ? (opts.view && typeof opts.view === 'object' ? { ...opts.meta, ...opts.view } : { ...opts.meta })
    : (opts.view && typeof opts.view === 'object' ? { ...opts.view } : undefined)
  const targetWsId = opts.view?.extra?.workspaceId || opts.view?.workspaceId || opts.view?.canvasWorkspaceId || opts.meta?.canvasWorkspaceId
  const targetPageId = typeof opts.view?.pageId === 'string' && opts.view.pageId.trim()
    ? opts.view.pageId.trim()
    : (typeof opts.meta?.pageId === 'string' && opts.meta.pageId.trim() ? opts.meta.pageId.trim() : undefined)
  const finalMeta = tabId === 'omnimux-workflow:canvas' && (targetWsId || targetPageId)
    ? {
        ...(mergedMeta || {}),
        ...(targetWsId ? { canvasWorkspaceId: targetWsId, canvasSessionId: sessionId } : {}),
        ...(targetPageId ? { pageId: targetPageId } : {}),
      }
    : mergedMeta
  if (finalMeta) params.meta = finalMeta

  if (opts.reveal === false && hasMountedSessionFeed(sidebarRight) && mountedSessionId(sidebarRight) !== sessionId) {
    queueNativeBackgroundOpen({
      sessionId,
      kind: tabId,
      params,
      dedupeKey: typeof opts.id === 'string' && opts.id ? opts.id : `${sessionId}:${tabId}`,
    })
    return true
  }

  const win = hostWindow()
  const reconciler = win?.__omnimuxTabViewport
  let programmaticActive = false
  const beginProgrammatic = () => {
    if (programmaticActive) return
    programmaticActive = true
    reconciler?.beginProgrammatic?.()
  }
  const endProgrammatic = () => {
    if (!programmaticActive) return
    programmaticActive = false
    reconciler?.endProgrammatic?.()
  }

  try {
    const needsNavNow = resolved.needsNavigation && (!hasMountedSessionFeed(sidebarRight) || mountedSessionId(sidebarRight) !== sessionId)
    if (needsNavNow) {
      beginProgrammatic()
      if (!navigateToWorkbenchSession(sessionId, sessions)) return false
      const mounted = await waitForMountedSession(sessionId, timeoutMs, {
        sidebarRight,
        shouldContinue: () => openRequestSeq === reqSeq && getWorkbenchSidebarRight() === sidebarRight,
      })
      if (!mounted || !contextMatches(hasMountedSessionFeed(sidebarRight) ? sessionId : undefined) || getWorkbenchSidebarRight() !== sidebarRight) {
        return false
      }
    }

    const expectedAfterReady = resolved.needsNavigation
      ? (hasMountedSessionFeed(sidebarRight) || currentSessionId(sessions) !== undefined ? sessionId : undefined)
      : (resolved.source === 'current' ? sessionId : expectedInitialSession)
    if (!contextMatches(expectedAfterReady) || getWorkbenchSidebarRight() !== sidebarRight) return false

    const matchedTabId = findExistingNativeTabForDedupe({
      sidebarRight,
      sidebarRightTabs,
      sessionId,
      tabId,
      opts,
      mergedMeta: finalMeta,
      win,
    })
    let focusedTabId = matchedTabId
    let reusedFloating = false
    if (matchedTabId) {
      const focused = await runNativeActionWithSeatRetry(
        () => { sidebarRight.focus(matchedTabId, { reveal: opts.reveal !== false }) },
        {
          timeoutMs,
          canRetry: () => getWorkbenchSidebarRight() === sidebarRight && contextMatches(expectedAfterReady),
          label: 'focus',
        },
      )
      if (!focused) return false
      if (getWorkbenchSidebarRight() !== sidebarRight || !contextMatches(expectedAfterReady)) return false
      reusedFloating = isTabInFloat(matchedTabId, sessionId)
    } else {
      const opened = await openNativeTabWithSeatRetry(sidebarRight, tabId, Object.keys(params).length > 0 ? params : undefined, {
        timeoutMs,
        canRetry: () => getWorkbenchSidebarRight() === sidebarRight && contextMatches(expectedAfterReady),
      })
      if (!opened) return false
      if (getWorkbenchSidebarRight() !== sidebarRight || !contextMatches(expectedAfterReady)) return false
      const active = typeof sidebarRight.active === 'function' ? sidebarRight.active() : null
      if (active?.id && active?.kind === tabId) focusedTabId = active.id
    }

    if (focusedTabId && (finalMeta || typeof opts.title === 'string')) {
      win?.__omnimuxWorkbench?.updateTab?.(focusedTabId, {
        ...(typeof opts.title === 'string' && opts.title ? { title: opts.title } : {}),
        ...(finalMeta ? { meta: finalMeta } : {}),
      }, sessionId)
    }

    if (targetWsId && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('omnimux:active-canvas-changed', {
          detail: { workspaceId: targetWsId, sessionId },
        }))
      } catch (error) {
        console.debug('[omnimux-workbench] active-canvas-changed dispatch failed', error)
      }
    }

    closeDetails()
    releaseCurrentProductStage()

    if (opts.reveal !== false
      && !reusedFloating
      && typeof sidebarRight.isExpanded === 'function'
      && !sidebarRight.isExpanded()
      && typeof sidebarRight.toggleExpanded === 'function') {
      try {
        sidebarRight.toggleExpanded()
      } catch (error) {
        console.debug('[omnimux-workbench] sidebarRight expand failed', error)
      }
    }

    if (opts.preserveLayout) {
      requestRailActivationSync()
      notifyWorkbenchChange()
      return true
    }

    const canApplyPostCommitLayout = () => (
      openRequestSeq === reqSeq
      && getWorkbenchSidebarRight() === sidebarRight
      && getWorkbenchSessions() === sessions
      && getWorkbenchLayout() === layout
      && !hostDocument()?.documentElement?.dataset?.dshProductStage
      && (expectedAfterReady === undefined || currentSessionId(sessions) === expectedAfterReady)
    )
    const targetMode = forcedFocus || resolveTargetFocusMode(sessionId, tabId)
    setWorkbenchFocus(targetMode, {}, tabId, { persistUserIntent: false, syncNativeFullscreen: false })
    if (targetMode === WORKBENCH_FOCUS.gui) {
      beginProgrammatic()
      const doc = hostDocument()
      if (typeof sidebarRight.enterFullscreen !== 'function'
        && !isHostRightSidebarFullscreen(doc)
        && !sidebarRight.isFullscreen?.()
        && timeoutMs > 0) {
        await waitForFullscreenEnterControl(doc, Math.min(timeoutMs, 1000), canApplyPostCommitLayout)
        if (!canApplyPostCommitLayout()) return false
      }
      try {
        enterHostRightSidebarFullscreen(doc, { allowFallback: false, sidebarRight })
      } catch (error) {
        console.debug('[omnimux-workbench] enterHostRightSidebarFullscreen fallback:', error instanceof Error ? error.message : String(error))
      }
    }
    requestRailActivationSync()
    notifyWorkbenchChange()
    return true
  } finally {
    endProgrammatic()
  }
}

async function waitForNativeTabReady(tabId, timeoutMs = 4000, shouldContinue = () => true) {
  const probe = () => (getWorkbenchSidebarRight() && isNativeTabRegistered(tabId))
  if (probe()) return true
  if (timeoutMs <= 0) return false
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!shouldContinue()) return false
    await waitMs(50)
    if (!shouldContinue()) return false
    if (probe()) return true
  }
  return shouldContinue() && probe()
}

export async function openWorkbench(opts = {}) {
  const tabId = typeof opts.tabId === 'string' ? opts.tabId : ''
  if (!tabId) return false
  const forcedFocus = opts.focus || getForcedWorkbenchFocus() || undefined
  const reqSeq = ++openRequestSeq
  const sessions = getWorkbenchSessions()
  const initialSidebarRight = getWorkbenchSidebarRight()
  const initialSession = currentSessionId(sessions)
  const stage = hostDocument()?.documentElement?.dataset?.dshProductStage
  const layout = getWorkbenchLayout()
  const contextMatches = (expectedSession) => {
    if (openRequestSeq !== reqSeq) return false
    if (opts.shouldContinue && !opts.shouldContinue()) return false
    if (getWorkbenchSessions() !== sessions) return false
    if (getWorkbenchLayout() !== layout) return false
    if (hostDocument()?.documentElement?.dataset?.dshProductStage !== stage) return false
    if (expectedSession !== undefined) {
      return currentSessionId(sessions) === expectedSession
    }
    return true
  }

  const timeoutMs = typeof opts.timeoutMs === 'number' ? opts.timeoutMs : 4000
  const ready = await waitForNativeTabReady(tabId, timeoutMs, () => contextMatches(initialSession))
  if (!ready || !contextMatches(initialSession) || (initialSidebarRight !== null && getWorkbenchSidebarRight() !== initialSidebarRight)) return false
  return openNativeWorkbenchTab({
    opts, tabId, forcedFocus, reqSeq, sessions, layout, stage,
    expectedInitialSession: initialSession, timeoutMs, contextMatches,
  })
}

export function closeWorkbenchPanel() {
  return setWorkbenchFocus(WORKBENCH_FOCUS.chat)
}

/**
 * 已下架的工作台 Tab 类型：这些页面不再有任何插件注册，留在快照里只会渲染
 * 「插件未加载」占位页（specs/products-into-assets.spec.md AC-305；specs/retire-forms-social-harvest.spec.md）。
 */
const RETIRED_WORKBENCH_TAB_TYPES = Object.freeze([
  'omnimux-products:library',
  'omnimux-forms:tasks',
  'omnimux-social-harvest:library',
  'omnimux-accounts:library',
  'omnimux-publish:library',
  'omnimux-pibrowse:workbench',
  'omnimux-device:library',
  'omnimux-device:workbench',
])

/**
 * 一次性收编残留的下架 Tab（已合并或下线归档的插件页）。
 * 只关闭 kind 恰好等于下架类型的原生 Tab，失败不冒泡。
 * @returns {number} 本次关闭的 Tab 数
 */
export function sweepRetiredWorkbenchTabs() {
  let nativeClosed = 0
  const nativeSidebarRight = getWorkbenchSidebarRight()
  const current = currentSessionId()
  const nativeTabs = current ? listNativeOpenTabs(current, nativeSidebarRight) : null
  if (Array.isArray(nativeTabs) && typeof nativeSidebarRight?.close === 'function') {
    for (const entry of nativeTabs) {
      if (!RETIRED_WORKBENCH_TAB_TYPES.includes(entry?.kind)) continue
      try {
        nativeSidebarRight.close(entry.tabId)
        nativeClosed += 1
      } catch (error) {
        console.warn('[omnimux-workbench] 关闭原生下架 Tab 失败:', error)
      }
    }
  }
  if (nativeClosed > 0) notifyWorkbenchChange()
  return nativeClosed
}

export function closeWorkbenchTab(tabId) {
  if (!tabId) return false
  const nativeSidebarRight = getWorkbenchSidebarRight()
  const current = currentSessionId()
  const nativeTabs = current ? listNativeOpenTabs(current, nativeSidebarRight) : null
  if (!Array.isArray(nativeTabs) || typeof nativeSidebarRight?.close !== 'function') return false
  const target = nativeTabs.find((entry) => entry.tabId === tabId || entry.kind === tabId)
  if (!target) return false
  try {
    nativeSidebarRight.close(target.tabId)
    const remaining = (listNativeOpenTabs(current, nativeSidebarRight) || [])
      .filter((entry) => entry.tabId !== target.tabId && isWorkbenchTab(entry.kind))
    if (remaining.length === 0) closeWorkbenchPanel()
    notifyWorkbenchChange()
    return true
  } catch {
    return false
  }
}

export function isWorkbenchOpen(tabId) {
  const current = currentSessionId()
  const nativeTabs = current ? listNativeOpenTabs(current) : null
  if (!Array.isArray(nativeTabs)) return false
  return nativeTabs.some((entry) => entry.tabId === tabId || entry.kind === tabId)
}

/**
 * 行的激活读数：唯一真源是统一仲裁裁决（会话记录优先，其次官方右栏聚焦页签）。
 * @param {string} tabId
 * @returns {boolean}
 */
export function isWorkbenchActive(tabId) {
  if (!tabId) return false
  return isRailRowActive(tabId)
}

function getWorkbenchApi() {
  const win = hostWindow()
  if (win && WORKBENCH_GLOBAL_KEY in win) {
    return win[WORKBENCH_GLOBAL_KEY]
  }
  return undefined
}

function resolveStoreTitle(options, tabId) {
  const title = options.title
  if (typeof title === 'function') return title()
  return title || tabId
}

/**
 * 行的读面：与 `isWorkbenchActive` 同源，都是仲裁裁决的投影。
 *
 * 契约约束（docs/contracts/sidebar-extra-entries.md）：高亮 MUST 跟随**聚焦**的页签，
 * 不是 Tab 是否存在。历史上的 `isOpen` 回退会把「存在但未聚焦」判成 active，
 * 是双高亮的唯一可复现路径，已删除。
 */
function readSidebarSnapshot(tabId) {
  if (!tabId) return false
  return isRailRowActive(tabId)
}

function closeSidebarStore(tabId) {
  const api = getWorkbenchApi()
  if (api && typeof api.closeTab === 'function') {
    api.closeTab(tabId)
    return
  }
  if (api && typeof api.closePanel === 'function') {
    api.closePanel()
  }
}

function pollApiSubscription(listener) {
  let unsub = () => {}
  const started = Date.now()
  const timer = setInterval(() => {
    const next = getWorkbenchApi()
    if (next && typeof next.subscribe === 'function') {
      clearInterval(timer)
      unsub = next.subscribe(listener)
      return
    }
    if (Date.now() - started > 8000) {
      clearInterval(timer)
    }
  }, 50)
  return () => {
    clearInterval(timer)
    unsub()
  }
}

function subscribeSidebarStore(listener) {
  if (typeof listener !== 'function') return () => {}
  const api = getWorkbenchApi()
  if (api && typeof api.subscribe === 'function') {
    return api.subscribe(listener)
  }
  return pollApiSubscription(listener)
}

function openSidebarStore(options, tabId, path) {
  const api = getWorkbenchApi()
  if (api && typeof api.open === 'function') {
    const title = resolveStoreTitle(options, tabId)
    const focus = getForcedWorkbenchFocus() || undefined
    // 左侧一级入口：进页面意图，默认右侧全屏（Issue #2516）
    void api.open({ tabId, title, ...(path ? { path } : {}), ...(focus ? { focus } : {}) })
  }
}

export function createWorkbenchSidebarStore(options) {
  const tabId = options.tabId
  const path = options.path && options.path !== tabId ? options.path : undefined

  return {
    getSnapshot: () => readSidebarSnapshot(tabId),
    subscribe: (listener) => subscribeSidebarStore(listener),
    open: () => openSidebarStore(options, tabId, path),
    close: () => closeSidebarStore(tabId),
    set(next) {
      if (next) this.open()
      else this.close()
    },
    readBox: () => EMPTY_BOX,
  }
}
