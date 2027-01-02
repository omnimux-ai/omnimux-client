/**
 * 项目会话的右侧栏隔离（基于原生 `ui-sidebar-right`）。
 *
 * 隔离规则：
 * - 新建会话：不碰 Files 种子，右侧栏保持宿主默认。
 * - 新建/打开项目：关掉官方 details，打开原生画布 tab，并对齐会话焦点。
 */
import { forgetOpenAppTab, openAppTabIdFor, registerOpenAppTab, rememberOpenAppManifest } from './appLibrary.js'

export const CANVAS_TAB_ID = 'omnimux-workflow:canvas'
export const APP_TAB_ID = 'omnimux-workflow:app'
/** 原生 `sidebarRight.openTab` 去重与内容标识用的画布路径。 */
export const CANVAS_SENTINEL_PATH = 'omnimux-workflow:canvas'

const FLOAT_TAB_SELECTOR = '[data-dockkit-host="float"] [data-dockkit-content], [data-dockkit-float][data-dockkit-content], [data-dockkit-float] [data-sidebar-right-tab]'

/**
 * Check whether `tabId` is currently rendered inside a DSH floating pane for `sessionId`.
 * Matches both TabLayout and FloatLayer DOM structures, scoped to `[data-sidebar-right-session]`.
 */
export function isTabRenderedInFloat(tabId, sessionId, doc = resolveHostWindow()?.document) {
  if (!tabId || !doc || typeof doc.querySelectorAll !== 'function') return false
  try {
    for (const node of doc.querySelectorAll(FLOAT_TAB_SELECTOR)) {
      const contentId = node?.dataset?.dockkitContent || node?.getAttribute?.('data-dockkit-content')
      const sidebarTabId = node?.dataset?.sidebarRightTab || node?.getAttribute?.('data-sidebar-right-tab')
      if (contentId !== tabId && sidebarTabId !== tabId) continue
      if (sessionId) {
        const ownerEl = typeof node.closest === 'function' ? node.closest('[data-sidebar-right-session]') : null
        const ownerSession = ownerEl?.dataset?.sidebarRightSession || ownerEl?.getAttribute?.('data-sidebar-right-session')
        if (ownerSession && ownerSession !== sessionId) continue
      }
      return true
    }
  } catch (error) {
    console.debug('[omnimux-workflow] float tab probe failed', tabId, error)
  }
  return false
}
/** 会话对齐超时后的补位监听：一次点击只认最新目标（sessionId → watcher）。 */
const PENDING_ALIGNMENTS = new Map()

/** 解绑某个会话的补位监听（已被更近一次点击取代、或插件卸载时调用）。 */
function releaseAlignment(sessionId) {
  const watcher = sessionId ? PENDING_ALIGNMENTS.get(sessionId) : undefined
  if (!watcher) return
  PENDING_ALIGNMENTS.delete(sessionId)
  try { watcher.dispose() } catch { /* ignore */ }
}

function releaseAllAlignments() {
  for (const sessionId of [...PENDING_ALIGNMENTS.keys()]) releaseAlignment(sessionId)
}

let boundSidebarRight = null
let boundSidebarRightTabs = null
let bindingOwner = null

/** Bind native right-sidebar services for this injection lifetime; return an identity-owned disposer. */
export function bindNativeSidebar(binding) {
  const { sidebarRight = null, sidebarRightTabs = null } = binding && typeof binding === 'object' ? binding : {}
  releaseAllAlignments()
  const owner = {}
  bindingOwner = owner
  boundSidebarRight = sidebarRight || null
  boundSidebarRightTabs = sidebarRightTabs || null
  const win = typeof globalThis !== 'undefined' && globalThis.window
    ? globalThis.window
    : (typeof window !== 'undefined' ? window : undefined)
  if (win) {
    try {
      win.__omnimuxOpenAppTab = openAppTab
    } catch {
      // ignore
    }
  }
  return () => {
    if (bindingOwner !== owner) return
    bindingOwner = null
    boundSidebarRight = null
    boundSidebarRightTabs = null
    releaseAllAlignments()
    if (win?.__omnimuxOpenAppTab === openAppTab) delete win.__omnimuxOpenAppTab
  }
}

export function getNativeSidebarRight(ctx) {
  return sidebarRightOf(ctx) || boundSidebarRight || null
}

export function getNativeSidebarRightTabs(ctx) {
  return sidebarRightTabsOf(ctx) || boundSidebarRightTabs || null
}

/** 读普通对象/服务上的属性；Cordis 顶层 ctx 的 Proxy 会在未注入时 throw。 */
function safeProp(target, name) {
  if (!target || typeof target !== 'object') return undefined
  try {
    return target[name]
  } catch {
    return undefined
  }
}

function safeCall(target, name, ...args) {
  const fn = safeProp(target, name)
  if (typeof fn !== 'function') return undefined
  return fn.apply(target, args)
}

/** 按名字读 Cordis 服务：未注入也能取，未提供时返回 undefined（不 throw）。 */
function serviceByName(target, name) {
  if (!target || typeof target !== 'object') return undefined
  const direct = safeProp(target, name)
  if (direct !== undefined) return direct
  const get = safeProp(target, 'get')
  if (typeof get !== 'function') return undefined
  try {
    return get.call(target, name)
  } catch {
    return undefined
  }
}

/**
 * 现行会话导航接缝。
 *
 * DSH `0.1.7` 起 `ClientSessions.open(id)` 已移除（deepseek-harness
 * 6830e1460d），主区会话导航归 `uiWorkspace.openSession(id)`。这里按
 * 「显式服务 → 懒解析 getter → uiWorkspace → 旧 sessions.open」解析，
 * 既支持走 deps 对象（工作流内部调用）也支持直接传 Cordis 根 ctx。
 *
 * @param {object} [ctx] deps 对象、Cordis ctx 或 { sessionNavigation } / { uiWorkspace }
 * @returns {{ openSession: (id: string) => unknown } | { open: (id: string) => unknown } | null}
 */
export function resolveSessionNavigation(ctx) {
  const isNavigator = (value) => Boolean(value) && typeof value.openSession === 'function'

  const getter = safeProp(ctx, 'getSessionNavigation')
  const lazy = typeof getter === 'function'
    ? (() => {
      try {
        return getter()
      } catch {
        return undefined
      }
    })()
    : undefined

  // deps 对象可能把 Cordis 根 ctx 放在 cordis 上；两处按同一优先级找服务。
  const sources = [ctx, safeProp(ctx, 'cordis')]
  const explicit = safeProp(ctx, 'sessionNavigation')
  if (isNavigator(explicit)) return explicit
  if (isNavigator(lazy)) return lazy
  for (const source of sources) {
    const uiWorkspace = serviceByName(source, 'uiWorkspace')
    if (isNavigator(uiWorkspace)) return uiWorkspace
  }
  for (const source of sources) {
    const sessions = serviceByName(source, 'sessions')
    const open = safeProp(sessions, 'open')
    if (typeof open === 'function') return { open: (id) => open.call(sessions, id) }
  }
  return null
}

/**
 * 打开画布前把目标会话切到前台。
 *
 * 已在前台直接放行；拿不到任何导航能力时返回 `false`——此时继续 `openTab`
 * 只会把画布排进非前台会话的 pending 队列，界面毫无变化，必须让调用方
 * 给出可见失败而不是假装成功。
 *
 * @param {object} ctx
 * @param {string} [sessionId]
 * @param {object | null} [service] 已解析好的 better-sidebar 服务（可选）
 * @returns {boolean}
 */
export function focusSessionForCanvas(ctx, sessionId, sidebarRight = getNativeSidebarRight(ctx)) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return true
  const currentMounted = mountedSessionOf({ sidebarRight }).sessionId
  if (currentMounted === id) return true
  const navigation = resolveSessionNavigation(ctx)
  if (!navigation) return false
  try {
    if (typeof navigation.openSession === 'function') navigation.openSession(id)
    else navigation.open(id)
    return true
  } catch {
    return false
  }
}

function sidebarRightTabsOf(ctx) {
  for (const source of [ctx, safeProp(ctx, 'cordis')]) {
    const direct = safeProp(source, 'sidebarRightTabs')
    if (direct) return direct
  }
  const getter = safeProp(ctx, 'getSidebarRightTabs')
  if (typeof getter === 'function') {
    try {
      const lazy = getter()
      if (lazy) return lazy
    } catch (error) {
      console.debug('[omnimux-workflow] lazy sidebarRightTabs lookup failed', error)
    }
  }
  for (const source of [ctx, safeProp(ctx, 'cordis')]) {
    const fromCtx = serviceByName(source, 'sidebarRightTabs')
    if (fromCtx) return fromCtx
  }
  return null
}

function readOpenTabsList(sidebarRight, sessionId) {
  try {
    const openTabs = safeProp(sidebarRight, 'openTabs')
    const snap = safeCall(openTabs, 'getSnapshot')
    if (!Array.isArray(snap)) return null
    if (!sessionId) return snap
    return snap.filter((row) => row && row.sessionId === sessionId)
  } catch (error) {
    console.debug('[omnimux-workflow] sidebarRight.openTabs read failed', error)
    return null
  }
}

/**
 * 官方右侧栏控制器（ctx.sidebarRight）。用于等「目标会话的右栏 seat 已挂载」：
 * seat 未挂载时 better-sidebar 的 native openTab 会被宿主直接拒绝。
 */
function sidebarRightOf(ctx) {
  for (const source of [ctx, safeProp(ctx, 'cordis')]) {
    const direct = safeProp(source, 'sidebarRight')
    if (direct) return direct
  }
  const getter = safeProp(ctx, 'getSidebarRight')
  if (typeof getter === 'function') {
    try {
      const lazy = getter()
      if (lazy) return lazy
    } catch {
      // ignore: 缺服务时保持旧行为
    }
  }
  for (const source of [ctx, safeProp(ctx, 'cordis')]) {
    const fromCtx = serviceByName(source, 'sidebarRight')
    if (fromCtx) return fromCtx
  }
  return null
}

/** 官方右侧栏当前挂载的会话（无服务/未挂载时 undefined）。 */
function mountedSessionOf(ctx) {
  const mounted = safeProp(sidebarRightOf(ctx), 'mounted')
  if (!mounted || typeof mounted.getSnapshot !== 'function') return { mounted: null, sessionId: undefined }
  try {
    return { mounted, sessionId: mounted.getSnapshot() }
  } catch {
    return { mounted, sessionId: undefined }
  }
}

/**
 * 开画布 tab，并把「右栏没挂载该会话」这类宿主拒绝收敛成结果对象。
 *
 * better-sidebar 的写面在右栏没有挂载目标会话的 seat 时会直接抛
 * `sidebarRight: no session surface is mounted`（而不是排队）。刚切会话时
 * seat 往往晚一步挂载，所以这里不能把异常抛给点击调用方——交给调用方等
 * seat 挂载后重试。
 */
function openCanvasTab(sidebarRight, kind, params) {
  try {
    sidebarRight.openTab(kind, params ? { params } : undefined)
    return { ok: true }
  } catch (error) {
    return { ok: false, error }
  }
}

/**
 * 等目标会话成为右栏挂载会话（seat 挂载后才允许 openTab）。
 *
 * @param {object} ctx
 * @param {string} sessionId
 * @param {number} [timeoutMs]
 * @returns {Promise<boolean>}
 */
export async function waitForMountedSession(ctx, sessionId, timeoutMs = 2500) {
  if (!sessionId) return false
  const { mounted, sessionId: current } = mountedSessionOf(ctx)
  if (!mounted) return false
  if (current === sessionId) return true
  if (timeoutMs <= 0) return false
  const started = Date.now()
  return new Promise((resolve) => {
    let settled = false
    let unsubscribe
    let poll
    let timer
    const finish = (value) => {
      if (settled) return
      settled = true
      try { unsubscribe?.() } catch { /* ignore */ }
      if (poll !== undefined) clearInterval(poll)
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }
    // 订阅可能同步触发：订阅返回后再补一次解绑，避免「先命中、后赋值」的监听残留。
    if (typeof mounted.subscribe === 'function') {
      try {
        unsubscribe = mounted.subscribe(() => {
          if (mountedSessionOf(ctx).sessionId === sessionId) finish(true)
        })
        if (settled) {
          try { unsubscribe?.() } catch { /* ignore */ }
          unsubscribe = undefined
        }
      } catch {
        // ignore: 退化成轮询
      }
    }
    if (settled) return
    poll = setInterval(() => {
      if (mountedSessionOf(ctx).sessionId === sessionId) finish(true)
      else if (Date.now() - started >= timeoutMs) finish(false)
    }, 50)
    timer = setTimeout(() => finish(mountedSessionOf(ctx).sessionId === sessionId), timeoutMs)
  })
}

/** 广播「某个应用被打开」：应用标签页据此切到被点应用（含标签页已挂载的情况）。 */
function announceAppOpen(appId, title, manifest, tabId) {
  const win = typeof globalThis !== 'undefined' && globalThis.window
    ? globalThis.window
    : (typeof window !== 'undefined' ? window : undefined)
  if (!win || typeof win.dispatchEvent !== 'function' || typeof win.CustomEvent !== 'function') return
  try {
    win.dispatchEvent(new win.CustomEvent('omnimux-app-open', {
      detail: { id: appId, appId, title, manifest, ...(tabId ? { tabId } : {}) },
    }))
  } catch {
    // ignore: 事件只是加急通道，标签页仍会按 tab 上的 appId 自行解析。
  }
}

/** 解析宿主窗口（与 getNativeSidebarRight 同一条 globalThis 解析链）。 */
function resolveHostWindow() {
  return typeof globalThis !== 'undefined' && globalThis.window
    ? globalThis.window
    : (typeof window !== 'undefined' ? window : undefined)
}

/**
 * 空会话（新会话页，hero 阶段）打开应用时自动进入官方全屏。
 *
 * 只消费中枢公开缝 `__omnimuxEnterRightSidebarFullscreen`（唯一实现留在中枢
 * host-fullscreen），不复制宿主按钮选择器；全程包在调和器程序化保护里，
 * 这次自动全屏不会被记成用户布局偏好。缝缺失、非空会话、已全屏（中枢 no-op）
 * 或任何抛错都安静降级——应用照常打开，绝不因布局动作失败而阻断。
 *
 * @param {Window} [win]
 * @returns {boolean} 是否实际执行了一次进入全屏动作
 */
export function enterFullscreenWhenBlankConversation(win = resolveHostWindow()) {
  try {
    const doc = win?.document
    if (!doc || typeof doc.querySelector !== 'function') return false
    if (!doc.querySelector('[data-phase="hero"]')) return false
    const enter = win.__omnimuxEnterRightSidebarFullscreen
    if (typeof enter !== 'function') return false
    const rec = win.__omnimuxTabViewport
    try {
      rec?.beginProgrammatic?.()
      return enter(doc) === true
    } finally {
      rec?.endProgrammatic?.()
    }
  } catch {
    return false
  }
}

function findAnyOpenAppTabId(sidebarRight, sessionId) {
  const active = safeCall(sidebarRight, 'active')
  const openTabs = sessionId ? readOpenTabsList(sidebarRight, sessionId) : null
  if (active?.kind === APP_TAB_ID && active.id) {
    if (!openTabs || openTabs.some((row) => row.tabId === active.id)) return active.id
  }
  if (!sessionId || !openTabs) return ''
  for (const row of openTabs) {
    if (row?.kind !== APP_TAB_ID || !row.tabId) continue
    if (row.sessionId && row.sessionId !== sessionId) continue
    return row.tabId
  }
  return ''
}

function findOpenAppTabId(sidebarRight, appId, win = resolveHostWindow()) {
  if (!appId) return ''
  const mountedId = mountedSessionOf({ sidebarRight }).sessionId
  const openTabs = readOpenTabsList(sidebarRight, mountedId)
  const registeredId = openAppTabIdFor(appId)
  if (registeredId) {
    if (!openTabs || openTabs.some((row) => row.tabId === registeredId)) return registeredId
  }
  if (!openTabs) return ''
  const getOverlay = win?.__omnimuxWorkbench?.getTabOverlay
  for (const row of openTabs) {
    if (row?.kind !== APP_TAB_ID || !row.tabId) continue
    if (typeof getOverlay === 'function' && getOverlay(row.tabId, mountedId)?.meta?.appId === appId) {
      return row.tabId
    }
  }
  return ''
}

function expandIfCollapsed(sidebarRight) {
  if (typeof sidebarRight?.isExpanded === 'function'
    && !sidebarRight.isExpanded()
    && typeof sidebarRight.toggleExpanded === 'function') {
    try {
      sidebarRight.toggleExpanded()
    } catch (error) {
      console.debug('[omnimux-workflow] sidebarRight expand failed', error)
    }
  }
}

/**
 * Open or focus a published AI Application tab on native `sidebarRight`.
 * @param {object} [manifest]
 * @param {{ appId?: string, title?: string, scope?: object, sidebarRight?: object }} [opts]
 * @returns {boolean}
 */
export function openAppTab(manifest = {}, opts = {}) {
  const sidebarRight = opts?.sidebarRight || getNativeSidebarRight()
  const appId = typeof manifest?.appId === 'string' && manifest.appId
    ? manifest.appId
    : (typeof opts?.appId === 'string' ? opts.appId : '')
  const title = manifest?.metadata?.name || opts?.title || 'AI 应用'
  if (!sidebarRight || typeof sidebarRight.openTab !== 'function') return false
  const win = resolveHostWindow()
  if (appId && manifest?.appId) rememberOpenAppManifest(appId, manifest)
  const mountedId = mountedSessionOf({ sidebarRight }).sessionId
  const targetSessionId = mountedId || opts?.scope?.sessionId || ''
  const existingTabId = findAnyOpenAppTabId(sidebarRight, targetSessionId) || findOpenAppTabId(sidebarRight, appId, win)
  if (existingTabId) {
    if (typeof sidebarRight.focus === 'function') sidebarRight.focus(existingTabId)
    if (!isTabRenderedInFloat(existingTabId, mountedId, win?.document)) {
      expandIfCollapsed(sidebarRight)
    }
    if (appId) registerOpenAppTab(existingTabId, appId)
    win?.__omnimuxWorkbench?.updateTab?.(existingTabId, { title, meta: { appId } }, targetSessionId)
    announceAppOpen(appId, title, manifest, existingTabId)
    enterFullscreenWhenBlankConversation()
    return true
  }
  const fallback = Date.now()
  const tabKey = appId || fallback
  const params = {
    title,
    path: `app://${tabKey}`,
    meta: { appId },
    extra: { manifest, appId },
    ...(opts?.scope ? { scope: opts.scope } : {}),
  }
  sidebarRight.openTab(APP_TAB_ID, { params })
  const active = safeCall(sidebarRight, 'active')
  const openedTabId = active?.kind === APP_TAB_ID && active.id ? active.id : undefined
  if (openedTabId) {
    if (appId) registerOpenAppTab(openedTabId, appId)
    win?.__omnimuxWorkbench?.updateTab?.(openedTabId, { title, meta: { appId } }, targetSessionId)
  }
  if (!openedTabId || !isTabRenderedInFloat(openedTabId, mountedId, win?.document)) {
    expandIfCollapsed(sidebarRight)
  }
  announceAppOpen(appId, title, manifest, openedTabId)
  enterFullscreenWhenBlankConversation()
  return true
}

/**
 * Close a published AI Application tab on native `sidebarRight`.
 * @param {string} appId
 * @returns {boolean}
 */
export function closeAppTab(appId, opts = {}) {
  const id = typeof appId === 'string' ? appId.trim() : ''
  if (!id) return false
  const sidebarRight = opts?.sidebarRight || getNativeSidebarRight()
  if (!sidebarRight || typeof sidebarRight.close !== 'function') return false
  const tabId = findOpenAppTabId(sidebarRight, id)
  if (!tabId) return false
  sidebarRight.close(tabId)
  forgetOpenAppTab(tabId)
  return true
}

function waitMs(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * Wait until native `sidebarRight.mounted` equals `sessionId`, then run `onAligned` once.
 * Cancels cleanly when superseded by a newer click or when `bindNativeSidebar` rebinds/disposes.
 */
export function watchCanvasForegroundAlignment(sidebarRight, sessionId, onAligned) {
  const mounted = safeProp(sidebarRight, 'mounted')
  if (!mounted || !sessionId || typeof mounted.subscribe !== 'function' || typeof mounted.getSnapshot !== 'function') {
    return false
  }

  const watcher = { dispose: () => {} }
  let stopped = false
  let unsubscribe = null
  watcher.dispose = () => {
    if (stopped) return
    stopped = true
    try {
      unsubscribe?.()
    } catch (error) {
      console.debug('[omnimux-workflow] alignment watcher unsubscribe failed', error)
    }
    if (PENDING_ALIGNMENTS.get(sessionId) === watcher) PENDING_ALIGNMENTS.delete(sessionId)
  }
  const fireIfForeground = () => {
    if (stopped) return
    let foreground
    try {
      foreground = mounted.getSnapshot()
    } catch (error) {
      console.debug('[omnimux-workflow] alignment watcher mounted read failed', error)
      return
    }
    if (foreground !== sessionId) return
    watcher.dispose()
    try {
      onAligned()
    } catch (error) {
      console.warn('[omnimux-workflow] canvas tab foreground alignment failed', error)
    }
  }

  releaseAlignment(sessionId)
  try {
    unsubscribe = mounted.subscribe(fireIfForeground)
  } catch (error) {
    console.debug('[omnimux-workflow] alignment watcher subscribe failed', error)
    return false
  }
  if (stopped) {
    try {
      unsubscribe?.()
    } catch (error) {
      console.debug('[omnimux-workflow] sync alignment watcher unsubscribe failed', error)
    }
    return false
  }
  PENDING_ALIGNMENTS.set(sessionId, watcher)
  fireIfForeground()
  return !stopped
}

/** Open the project canvas on native `sidebarRight` without writing into the wrong session. */
export async function activateProjectCanvas(ctx, opts = {}) {
  const sidebarRight = getNativeSidebarRight(ctx)
  const sidebarRightTabs = getNativeSidebarRightTabs(ctx)
  if (!sidebarRight || typeof sidebarRight.openTab !== 'function') return false
  if (sidebarRightTabs && typeof sidebarRightTabs.get === 'function' && !sidebarRightTabs.get(CANVAS_TAB_ID)) {
    return false
  }

  const sessionId = opts.sessionId
  if (!focusSessionForCanvas(ctx, sessionId, sidebarRight)) return false

  if (typeof ctx?.layout?.closeDetails === 'function') {
    ctx.layout.closeDetails()
  }
  releaseAlignment(sessionId)
  const cwd = opts.cwd
  const canvasWorkspaceId = typeof opts.canvasWorkspaceId === 'string' ? opts.canvasWorkspaceId.trim() : ''
  const pageId = typeof opts.pageId === 'string' ? opts.pageId.trim() : ''
  const scopedCanvasWorkspaceId = sessionId ? canvasWorkspaceId : ''
  const scope = sessionId
    ? { sessionId, ...(cwd ? { cwd } : {}), ...(scopedCanvasWorkspaceId ? { canvasWorkspaceId: scopedCanvasWorkspaceId } : {}) }
    : (canvasWorkspaceId ? { canvasWorkspaceId, ...(cwd ? { cwd } : {}) } : undefined)

  const title = opts.title || (typeof ctx?.t === 'function' ? ctx.t('details.canvasTab') : '创作画布')
  const focusGroupId = typeof opts.focusGroupId === 'string' ? opts.focusGroupId.trim() : ''
  const canvasSessionId = scope?.sessionId ?? sessionId ?? null
  const meta = {
    ...(scopedCanvasWorkspaceId ? { canvasWorkspaceId: scopedCanvasWorkspaceId, canvasSessionId } : {}),
    ...(pageId ? { pageId } : {}),
    ...(focusGroupId ? { focusGroupId } : {}),
  }
  const params = {
    title,
    path: CANVAS_SENTINEL_PATH,
    meta,
    ...(scope ? { scope } : {}),
  }

  const findExistingCanvasTabId = () => {
    const openTabs = readOpenTabsList(sidebarRight, sessionId || mountedSessionOf({ sidebarRight }).sessionId)
    return openTabs?.find((row) => row.kind === CANVAS_TAB_ID)?.tabId
  }

  const findCanvasTabId = () => {
    const active = safeCall(sidebarRight, 'active')
    if (active?.id && active?.kind === CANVAS_TAB_ID) return active.id
    return findExistingCanvasTabId()
  }

  const openOrFocusCanvasTab = () => {
    const existingTabId = findExistingCanvasTabId()
    if (existingTabId && typeof sidebarRight.focus === 'function') {
      try {
        sidebarRight.focus(existingTabId, { reveal: true })
        return {
          ok: true,
          tabId: existingTabId,
          reused: true,
          floating: isTabRenderedInFloat(existingTabId, sessionId || mountedSessionOf({ sidebarRight }).sessionId),
        }
      } catch (error) {
        return { ok: false, error }
      }
    }
    return openCanvasTab(sidebarRight, CANVAS_TAB_ID, params)
  }

  const commit = (preferredTabId, { floating = false } = {}) => {
    const nextMeta = {}
    if (focusGroupId) nextMeta.focusGroupId = focusGroupId
    if (scopedCanvasWorkspaceId) nextMeta.canvasWorkspaceId = scopedCanvasWorkspaceId
    if (scopedCanvasWorkspaceId && canvasSessionId) nextMeta.canvasSessionId = canvasSessionId
    if (pageId) nextMeta.pageId = pageId
    const win = resolveHostWindow()
    const tabId = preferredTabId || findCanvasTabId()
    if (tabId && Object.keys(nextMeta).length > 0) {
      win?.__omnimuxWorkbench?.updateTab?.(tabId, { meta: nextMeta }, sessionId || canvasSessionId || mountedSessionOf({ sidebarRight }).sessionId)
    }
    if (!floating) expandIfCollapsed(sidebarRight)
    const workbench = win?.__omnimuxWorkbench
    if (workbench) {
      try { workbench.setConversationCollapsed?.(false, { sessionId }) } catch { /* ignore */ }
      try { workbench.setFocus?.('split') } catch { /* ignore */ }
    }
  }

  const openAndCommit = async () => {
    let attempt = openOrFocusCanvasTab()
    if (!attempt.ok && sessionId) {
      const msg = attempt.error instanceof Error ? attempt.error.message : String(attempt.error ?? '')
      if (/no session surface is mounted/i.test(msg)) {
        const seatTimeoutMs = opts.seatTimeoutMs ?? 2500
        let seated = false
        if (mountedSessionOf({ sidebarRight }).sessionId === sessionId) {
          if (seatTimeoutMs > 0) {
            await waitMs(Math.min(50, seatTimeoutMs))
            seated = true
          }
        } else {
          seated = await waitForMountedSession({ sidebarRight }, sessionId, seatTimeoutMs)
        }
        if (seated) attempt = openOrFocusCanvasTab()
      }
    }
    if (!attempt.ok) {
      console.warn('[omnimux-workflow] canvas tab open refused', attempt.error)
      return false
    }
    commit(attempt.tabId, { floating: attempt.floating === true })
    return true
  }

  const { mounted, sessionId: foregroundSessionId } = mountedSessionOf({ sidebarRight })
  if (!sessionId || !mounted || foregroundSessionId === sessionId) {
    return openAndCommit()
  }

  // Native sidebarRight.openTab always acts on the currently mounted session; wait for alignment first.
  const alignmentTimeoutMs = opts.alignmentTimeoutMs ?? opts.timeoutMs ?? 2500
  const aligned = await waitForMountedSession({ sidebarRight }, sessionId, alignmentTimeoutMs)
  if (aligned) {
    return openAndCommit()
  }
  return watchCanvasForegroundAlignment(sidebarRight, sessionId, () => {
    const retried = openOrFocusCanvasTab()
    if (!retried.ok) {
      console.warn('[omnimux-workflow] canvas tab re-open refused', retried.error)
      return
    }
    commit(retried.tabId, { floating: retried.floating === true })
  })
}

/**
 * 画布 tab 的目标画布工作区 id 解析（Issue #2104）。
 *
 * 优先级（P0 最优先）：显式 scope / tab.meta（项目页点某个创作页进来或 updateTab 穿透）>
 * 本会话内用户选中的创作页 > 本会话所属项目的当前创作页 > 会话散列兜底。
 *
 * 会话级的两项都按 `sessionId` 匹配：换工作区（=换会话）它们立刻失效，
 * 于是画布跟着工作区切，而不是停在上次点过的别的项目的创作页上。
 *
 * @param {{
 *   explicitWorkspaceId?: string | null,
 *   tab?: { meta?: { canvasWorkspaceId?: string | null } } | null,
 *   pickedBySession?: { sessionId?: string | null, workspaceId?: string | null } | null,
 *   sessionBinding?: { sessionId?: string | null, canvasWorkspaceId?: string | null } | null,
 *   sessionId?: string | null,
 *   fallbackWorkspaceId?: string | null,
 * }} [input]
 * @returns {string | undefined}
 */
export function resolveCanvasTargetWorkspaceId(input = {}) {
  const { explicitWorkspaceId, tab, pickedBySession, sessionBinding, sessionId, fallbackWorkspaceId } = input
  const clean = (value) => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

  const tabCanvasSessionId = tab?.meta?.canvasSessionId
  const isTabSessionMatched = !tabCanvasSessionId || !sessionId || tabCanvasSessionId === sessionId
  const tabCanvasWsId = isTabSessionMatched ? clean(tab?.meta?.canvasWorkspaceId) : null
  const explicit = clean(explicitWorkspaceId) || tabCanvasWsId
  if (explicit) return explicit

  const hasSession = typeof sessionId === 'string' && sessionId !== ''
  const belongsToSession = (entry) => Boolean(hasSession && entry && typeof entry === 'object' && entry.sessionId === sessionId)

  if (belongsToSession(pickedBySession)) {
    const picked = clean(pickedBySession.workspaceId)
    if (picked) return picked
  }
  if (belongsToSession(sessionBinding)) {
    const bound = clean(sessionBinding.canvasWorkspaceId)
    if (bound) return bound
    if (sessionBinding.project === null) {
      return undefined
    }
  }
  return clean(fallbackWorkspaceId) ?? undefined
}
