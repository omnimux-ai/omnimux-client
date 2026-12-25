/**
 * 项目会话的右侧栏隔离。
 *
 * dsh-better-sidebar 是独立面板宿主（[data-dsh-panel-host]），宽度上限是
 * 视口而不是官方 details 的 520px。画布挂到它的 registerTab，而不是 shadow
 * 官方 DetailsPanel。
 *
 * 隔离规则：
 * - 新建会话：不碰 Files 种子，右侧栏保持第三方默认。
 * - 新建/打开项目：关掉官方 details，关掉空 Files 种子，打开画布 tab，
 *   并把本会话右侧栏默认设成对话:画布 = 15:85。
 */
import { forgetOpenAppTab, openAppTabIdFor } from './appLibrary.js'

export const CANVAS_TAB_ID = 'omnimux-workflow:canvas'
export const APP_TAB_ID = 'omnimux-workflow:app'
/** 让 better-sidebar 把这次 open 当成 content open，从而自动展开右侧栏。 */
export const CANVAS_SENTINEL_PATH = 'omnimux-workflow:canvas'
/** 项目会话：中间对话 15、右侧画布 85（相对 #root 被推挤后的对话+画布总宽）。 */
export const PROJECT_CANVAS_RATIO = 0.85
/** 现网曾写入的 3:7。shouldApply 把它当磁铁，避免 700/871 被当成人手拖过。 */
export const LEGACY_PROJECT_CANVAS_RATIO = 0.7
/** 与 dsh-better-sidebar PANEL_MIN 对齐，小于这个拖不动。 */
export const PROJECT_CANVAS_MIN_PX = 280
/** 布局按会话存在 localStorage；只在还没人手拖过时写入默认 15:85。 */
export const SIDEBAR_LAYOUT_STORAGE_PREFIX = 'dsh-sidebar:v1'
/** 跟 better-sidebar 设置项对齐：新会话默认宽是视口的 35%，上限 60。 */
export const SIDEBAR_FACTORY_WIDTH_PERCENT = 35
const APPLIED_RATIO_SESSIONS = new Set()
/** 会话对齐超时后的补位监听：一次点击只认最新目标（sessionId → watcher）。 */
const PENDING_ALIGNMENTS = new Map()

/** 测试用：清掉「本会话已写过默认画布比例」记忆。 */
export function resetProjectCanvasRatioMemory() {
  APPLIED_RATIO_SESSIONS.clear()
}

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
    if (typeof getOverlay === 'function' && getOverlay(row.tabId)?.meta?.appId === appId) {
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
  const existingTabId = findOpenAppTabId(sidebarRight, appId, win)
  if (existingTabId) {
    if (typeof sidebarRight.focus === 'function') sidebarRight.focus(existingTabId)
    expandIfCollapsed(sidebarRight)
    win?.__omnimuxWorkbench?.updateTab?.(existingTabId, { title, meta: { appId } })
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
    win?.__omnimuxWorkbench?.updateTab?.(openedTabId, { title, meta: { appId } })
  }
  expandIfCollapsed(sidebarRight)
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

/**
 * 递归收集 split 树上的 tab（不依赖第三方内部 allLeaves）。
 * @param {object | null | undefined} node
 * @returns {Array<{ id: string, type: string, path?: string }>}
 */
export function collectTabs(node) {
  if (!node || typeof node !== 'object') return []
  if (node.kind === 'leaf') return Array.isArray(node.tabs) ? node.tabs : []
  if (!Array.isArray(node.children)) return []
  return node.children.flatMap(collectTabs)
}

/**
 * 空 Files 种子：type=editor 且没有路径。带路径的编辑器 tab 是用户自己开的，不动。
 * @param {{ type?: string, path?: string }} tab
 */
export function isSeedFilesTab(tab) {
  return tab?.type === 'editor' && (tab.path === undefined || tab.path === '')
}

function waitMs(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function readStoredLayout(sessionId) {
  if (typeof localStorage === 'undefined' || !sessionId) return null
  try {
    const raw = localStorage.getItem(`${SIDEBAR_LAYOUT_STORAGE_PREFIX}:${sessionId}`)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function writeStoredLayout(sessionId, state) {
  if (typeof localStorage === 'undefined' || !sessionId || !state) return false
  try {
    localStorage.setItem(`${SIDEBAR_LAYOUT_STORAGE_PREFIX}:${sessionId}`, JSON.stringify(state))
    return true
  } catch {
    return false
  }
}

function viewportWidth() {
  return typeof window === 'undefined' ? 0 : window.innerWidth || 0
}

function conversationColumnWidth() {
  if (typeof document === 'undefined') return 0
  const node = document.querySelector('#root [data-slot="conversation"]')?.parentElement
    || document.querySelector('#root [data-pane="conversation"]')
  const width = node?.getBoundingClientRect?.().width
  return typeof width === 'number' && Number.isFinite(width) ? width : 0
}

function currentPanelWidth(state) {
  return typeof state?.width === 'number' && Number.isFinite(state.width)
    ? Math.max(0, state.width)
    : 0
}

function envConversationWidth(env) {
  return typeof env.conversationWidth === 'number'
    ? env.conversationWidth
    : conversationColumnWidth()
}

function envViewportWidth(env) {
  return typeof env.viewportWidth === 'number' ? env.viewportWidth : viewportWidth()
}

/**
 * 官方左侧会话栏宽度。优先测试/调用方注入；否则量 `[data-pane="sidebar"]`
 * 或侧栏列（与 hub coordinator 相同选择器）。量不到返回 0。
 *
 * @param {{ officialSidebarWidth?: number }} [env]
 * @returns {number}
 */
export function officialSessionSidebarWidth(env = {}) {
  if (typeof env.officialSidebarWidth === 'number' && Number.isFinite(env.officialSidebarWidth)) {
    return Math.max(0, env.officialSidebarWidth)
  }
  if (typeof document === 'undefined') return 0
  const column = document.querySelector('[data-pane="sidebar"], [class*="sidebarCol"]')
  const width = column instanceof HTMLElement ? column.getBoundingClientRect().width : 0
  return typeof width === 'number' && Number.isFinite(width) ? width : 0
}

/**
 * 默认画布比例分母：视口 − 官方会话栏。量不到官方栏时才用对话列 + 当前右栏反推。
 * leftover overlay 不能当尺子（crush 后 leftover=811 会把目标算飞/误判人手拖过）。
 *
 * @param {{ width?: number, panelOpen?: boolean } | null | undefined} state
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @returns {number}
 */
export function projectCanvasUsableWidthPx(state, env = {}) {
  const viewport = envViewportWidth(env)
  const official = officialSessionSidebarWidth(env)
  if (viewport > 0 && official > 0) return Math.max(0, viewport - official)
  const conversation = envConversationWidth(env)
  const extra = state?.panelOpen === false ? 0 : currentPanelWidth(state)
  return conversation > 0 ? conversation + extra : 0
}

/**
 * better-sidebar 工厂默认宽：视口 × defaultWidthPercent（缺省 35）。
 * 跟「对话+画布 15:85」不是同一套尺子，判定「人手拖过」时要拿来对照。
 *
 * @param {{ defaultWidthPercent?: number } | null | undefined} prefs
 * @param {{ viewportWidth?: number }} [env]
 * @returns {number}
 */
export function factorySidebarWidthPx(prefs, env = {}) {
  const viewport = typeof env.viewportWidth === 'number' ? env.viewportWidth : viewportWidth()
  const percent = typeof prefs?.defaultWidthPercent === 'number' && Number.isFinite(prefs.defaultWidthPercent)
    ? prefs.defaultWidthPercent
    : SIDEBAR_FACTORY_WIDTH_PERCENT
  if (!(viewport > 0)) return PROJECT_CANVAS_MIN_PX
  return Math.max(PROJECT_CANVAS_MIN_PX, Math.round(viewport * percent / 100))
}

/** 会话输入窗口标准舒适宽度（保证标题单行舒展、输入框与模式胶囊无畸变）。 */
export const PROJECT_CONVERSATION_TARGET_WIDTH_PX = 420
/** 会话输入窗口最小保底宽度。 */
export const PROJECT_CONVERSATION_MIN_WIDTH_PX = 360

/**
 * 画布宽度自适应计算：
 * 保持会话输入窗口处于恒定舒适宽度（约 420px），
 * 当左侧工作区侧边栏展开或收起时，由右侧画布去自适应扩展或收缩，
 * 避免中间会话窗口被挤压变形。
 *
 * @param {{ width?: number, panelOpen?: boolean } | null | undefined} state
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @returns {number}
 */
export function projectCanvasWidthPx(state, env = {}) {
  const viewport = envViewportWidth(env)
  const max = viewport > 0 ? Math.max(PROJECT_CANVAS_MIN_PX, viewport) : PROJECT_CANVAS_MIN_PX
  const usable = projectCanvasUsableWidthPx(state, env)
  if (usable <= 0) {
    const raw = viewport > 0 ? Math.max(PROJECT_CANVAS_MIN_PX, viewport - PROJECT_CONVERSATION_TARGET_WIDTH_PX) : PROJECT_CANVAS_MIN_PX
    return Math.min(max, raw)
  }

  // 保证会话窗口恒定在舒适宽度（420px），多余的所有视口宽度全部归右侧画布自适应扩展
  let targetCanvasWidth = usable - PROJECT_CONVERSATION_TARGET_WIDTH_PX
  if (targetCanvasWidth < PROJECT_CANVAS_MIN_PX) {
    targetCanvasWidth = usable - PROJECT_CONVERSATION_MIN_WIDTH_PX
  }
  return Math.min(max, Math.max(PROJECT_CANVAS_MIN_PX, Math.round(targetCanvasWidth)))
}

function liveWidth(state) {
  if (typeof state?.width === 'number' && Number.isFinite(state.width)) return state.width
  return null
}

/**
 * leftover overlay 常把右栏量成 usable / 视口的一半（现网看起来 1:1）。
 * 这是宿主默认，不是人手拖过。
 *
 * @param {{ width?: number, panelOpen?: boolean } | null | undefined} state
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @returns {number}
 */
export function leftoverHalfSidebarWidthPx(state, env = {}) {
  const usable = projectCanvasUsableWidthPx(state, env)
  if (usable > 0) return Math.max(PROJECT_CANVAS_MIN_PX, Math.round(usable * 0.5))
  const viewport = envViewportWidth(env)
  if (viewport > 0) return Math.max(PROJECT_CANVAS_MIN_PX, Math.round(viewport * 0.5))
  return PROJECT_CANVAS_MIN_PX
}

function nearPx(width, target) {
  return Math.abs(width - target) <= 24
}

/**
 * 现网 3:7 默认宽。官方栏>0 时尺子是视口 − 官方栏；否则 conversation+panel；
 * usable 为 0 时退回视口 × 0.7。贴近这个宽不算人手拖过。
 *
 * @param {{ width?: number, panelOpen?: boolean } | null | undefined} state
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @returns {number}
 */
export function legacyProjectCanvasWidthPx(state, env = {}) {
  const viewport = envViewportWidth(env)
  const usable = projectCanvasUsableWidthPx(state, env)
  if (usable > 0) return Math.round(usable * LEGACY_PROJECT_CANVAS_RATIO)
  if (viewport > 0) return Math.round(viewport * LEGACY_PROJECT_CANVAS_RATIO)
  return PROJECT_CANVAS_MIN_PX
}

/**
 * 工厂 35% 不能当「人手拖过」：它和默认画布比例差必超过 24px。
 * leftover overlay 把对话列压到 usable 的 22% 以下时也要写（crush，不是人手拖）。
 * leftover 把右栏摆成 ~50%（现网 1:1）也要写。
 * 已接近 15:85、接近旧 70%、接近工厂视口 35%、接近工厂 usable 35%、接近 leftover 一半 → 写；
 * 偏离这些磁铁都 >24 且对话列比例正常 → 用户拖过，跳过。
 * 同一会话本次打开只写一次，避免把刚拖的宽度盖回去。
 *
 * @param {string | undefined} sessionId
 * @param {{ width?: number, panelOpen?: boolean } | null | undefined} state
 * @param {{ defaultWidthPercent?: number } | null | undefined} [prefs]
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @returns {boolean}
 */
export function shouldApplyProjectCanvasRatio(sessionId, state, prefs, env = {}, force = false) {
  if (!sessionId || !state) return false
  if (force) return true
  if (APPLIED_RATIO_SESSIONS.has(sessionId)) return false
  const width = liveWidth(state)
  if (typeof width !== 'number') return true
  const expected = projectCanvasWidthPx(state, env)
  if (nearPx(width, expected)) return true
  if (nearPx(width, legacyProjectCanvasWidthPx(state, env))) return true
  const factoryViewport = factorySidebarWidthPx(prefs, env)
  if (nearPx(width, factoryViewport)) return true
  const usable = projectCanvasUsableWidthPx(state, env)
  const percent = typeof prefs?.defaultWidthPercent === 'number' && Number.isFinite(prefs.defaultWidthPercent)
    ? prefs.defaultWidthPercent
    : SIDEBAR_FACTORY_WIDTH_PERCENT
  const factoryUsable = usable > 0
    ? Math.max(PROJECT_CANVAS_MIN_PX, Math.round(usable * percent / 100))
    : factoryViewport
  if (nearPx(width, factoryUsable)) return true
  if (nearPx(width, leftoverHalfSidebarWidthPx(state, env))) return true
  const viewport = envViewportWidth(env)
  if (viewport > 0 && nearPx(width, Math.max(PROJECT_CANVAS_MIN_PX, Math.round(viewport * 0.5)))) return true
  const conversation = envConversationWidth(env)
  if (conversation > 0 && usable > 0 && conversation / usable < 0.22) return true
  return false
}

/**
 * 项目会话默认宽。公开 API 没有 setWidth：必须落到 tab 的 store.reduce
 *（它会持久化并刷 CSS）。没有 store 时可以先写 `dsh-sidebar:v1:<sessionId>`
 * 给 reload，但必须继续等 live reduce，不能把「只写了盘」当成成功。
 *
 * 返回：数字 = 已落到 live store（或 live 已是目标宽）；
 * `undefined` = 还不能刷 CSS，过一会再试（量不到 / 没有 store.reduce）；
 * `null` = 跳过（人手拖过 / 本会话已写过）。
 *
 * @param {object | null} service
 * @param {string | undefined} sessionId
 * @param {{ reduce?: Function, getSnapshot?: Function, getPrefs?: Function } | null} [store]
 * @param {{ conversationWidth?: number, viewportWidth?: number, officialSidebarWidth?: number }} [env]
 * @param {boolean} [force]
 * @returns {number | null | undefined}
 */
export function applyProjectCanvasRatio(service, sessionId, store = null, env = {}, force = false) {
  const workbench = typeof globalThis.window !== 'undefined' ? globalThis.window.__omnimuxWorkbench : undefined
  const focus = typeof workbench?.getFocus === 'function' ? workbench.getFocus() : 'split'
  if (focus === 'gui' || focus === 'chat') return null
  const snapshot = (typeof store?.getSnapshot === 'function' ? store.getSnapshot() : null)
    || service?.getSnapshot?.()
  const state = snapshot?.state
  const prefs = typeof store?.getPrefs === 'function' ? store.getPrefs() : undefined
  if (!shouldApplyProjectCanvasRatio(sessionId, state, prefs, env, force)) return null
  const conversation = envConversationWidth(env)
  const viewport = envViewportWidth(env)
  const official = officialSessionSidebarWidth(env)
  // 量得到「视口 − 官方栏」就能算默认画布比例；对话列为 0 只在没有官方栏尺子时才等。
  if (conversation <= 0 && !(viewport > 0 && official > 0)) return undefined
  const current = liveWidth(state) || 0
  // leftover overlay 不挤对话列：折叠官方栏时 conversation+current 会一直 > viewport。
  // 量到官方栏就用「视口 − 官方栏」算默认画布比例，不要再等挤压。量不到才等。
  if (
    official <= 0
    && state.panelOpen !== false
    && current > 0
    && viewport > 0
    && conversation + current > viewport
  ) {
    return undefined
  }
  const nextWidth = projectCanvasWidthPx(state, env)
  const canReduce = snapshot?.sessionId === sessionId && typeof store?.reduce === 'function'
  if (typeof state.width === 'number' && Math.abs(state.width - nextWidth) < 1) {
    // live 已是目标宽：有 store 才算刷过 CSS，没有 store 继续等 reduce。
    if (!canReduce) return undefined
    APPLIED_RATIO_SESSIONS.add(sessionId)
    return nextWidth
  }

  if (canReduce) {
    store.reduce((currentState) => (
      typeof currentState?.width === 'number' && Math.abs(currentState.width - nextWidth) < 1
        ? currentState
        : { ...currentState, width: nextWidth }
    ))
    APPLIED_RATIO_SESSIONS.add(sessionId)
    return nextWidth
  }

  // 先写盘给 reload 用；没碰到内存 store 不算生效，CanvasTab 必须继续等 reduce。
  const stored = readStoredLayout(sessionId) || {}
  writeStoredLayout(sessionId, { ...stored, ...state, width: nextWidth })
  return undefined
}

/**
 * 等到右侧栏快照切到目标会话（主区切会话后 store 异步换会话）。
 * @param {object} service
 * @param {string} sessionId
 * @param {number} [timeoutMs]
 */
export async function waitForSidebarSession(service, sessionId, timeoutMs = 4000) {
  if (!service || !sessionId || typeof service.getSnapshot !== 'function') return false
  if (service.getSnapshot()?.sessionId === sessionId) return true
  if (timeoutMs <= 0) return false
  const started = Date.now()
  while (Date.now() - started <= timeoutMs) {
    if (service.getSnapshot()?.sessionId === sessionId) return true
    await waitMs(50)
  }
  return service.getSnapshot()?.sessionId === sessionId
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

  const findCanvasTabId = () => {
    const active = safeCall(sidebarRight, 'active')
    if (active?.id && active?.kind === CANVAS_TAB_ID) return active.id
    const openTabs = readOpenTabsList(sidebarRight, sessionId || mountedSessionOf({ sidebarRight }).sessionId)
    return openTabs?.find((row) => row.kind === CANVAS_TAB_ID)?.tabId
  }

  const commit = () => {
    const nextMeta = {}
    if (focusGroupId) nextMeta.focusGroupId = focusGroupId
    if (scopedCanvasWorkspaceId) nextMeta.canvasWorkspaceId = scopedCanvasWorkspaceId
    if (scopedCanvasWorkspaceId && canvasSessionId) nextMeta.canvasSessionId = canvasSessionId
    if (pageId) nextMeta.pageId = pageId
    const win = resolveHostWindow()
    const tabId = findCanvasTabId()
    if (tabId && Object.keys(nextMeta).length > 0) {
      win?.__omnimuxWorkbench?.updateTab?.(tabId, { meta: nextMeta })
    }
    expandIfCollapsed(sidebarRight)
    const workbench = win?.__omnimuxWorkbench
    if (workbench) {
      try { workbench.setConversationCollapsed?.(false, { sessionId }) } catch { /* ignore */ }
      try { workbench.setFocus?.('split') } catch { /* ignore */ }
    }
  }

  const openAndCommit = async () => {
    let attempt = openCanvasTab(sidebarRight, CANVAS_TAB_ID, params)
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
        if (seated) attempt = openCanvasTab(sidebarRight, CANVAS_TAB_ID, params)
      }
    }
    if (!attempt.ok) {
      console.warn('[omnimux-workflow] canvas tab open refused', attempt.error)
      return false
    }
    commit()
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
    const retried = openCanvasTab(sidebarRight, CANVAS_TAB_ID, params)
    if (!retried.ok) {
      console.warn('[omnimux-workflow] canvas tab re-open refused', retried.error)
      return
    }
    commit()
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
