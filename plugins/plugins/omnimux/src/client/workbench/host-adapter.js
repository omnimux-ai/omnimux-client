/**
 * Workbench 宿主适配器：与 DSH 原生 `ui-sidebar-right` / 官方外壳交互的唯一入口。
 */
import { getNativeTabDedupeKey } from '@omnimux/client-shared/native-workbench-tab'

/** @type {{
 *   sidebarRight?: object | null,
 *   sidebarRightTabs?: object | null,
 *   layout?: object | null,
 *   sessions?: object | null,
 *   workspaces?: object | null,
 *   uiWorkspace?: object | null,
 *   getSessionNavigation?: (() => object | null | undefined) | null,
 *   getPluginNavigation?: (() => object | null | undefined) | null,
 * }} */
const deps = {
  sidebarRight: null,
  sidebarRightTabs: null,
  layout: null,
  sessions: null,
  workspaces: null,
  uiWorkspace: null,
  getSessionNavigation: null,
  getPluginNavigation: null,
}

/** @type {Map<string, Array<{ sessionId: string, kind: string, params?: object, dedupeKey?: string }>>} */
const pendingNativeOpens = new Map()
/** @type {Map<string, ReturnType<typeof setTimeout>>} */
const pendingFlushTimers = new Map()
const SEAT_UNMOUNTED_ERROR_RE = /no session surface is mounted/i
const PENDING_FLUSH_RETRY_MS = 50
const PENDING_FLUSH_MAX_ATTEMPTS = 50
const IMPL_ID_PREFIX = 'omnimux-tab:'

/**
 * Determine whether `kind` is a single-page OmniMux workbench tab governed by
 * session-wide uniqueness. Excludes DSH built-in kinds (`guide`, `text`,
 * `files`, `browser`, `terminal`, etc.) and any `multiple: true` or dedupeKey kind.
 * @param {string} kind
 * @param {{ get?: (kind: string) => { id?: string, multiple?: boolean } | undefined } | null | undefined} sidebarRightTabs
 * @returns {boolean}
 */
export function isSessionSingletonKind(kind, sidebarRightTabs) {
  if (typeof kind !== 'string' || !kind) return false
  if (!sidebarRightTabs || typeof sidebarRightTabs.get !== 'function') return false
  let def
  try {
    def = sidebarRightTabs.get(kind)
  } catch (error) {
    console.debug('[omnimux-workbench] tab definition lookup failed:', kind, error)
    return false
  }
  if (!def || def.multiple === true) return false
  if (typeof getNativeTabDedupeKey(kind) === 'function') return false
  if (typeof def.id === 'string' && def.id.startsWith(IMPL_ID_PREFIX)) return true
  return kind.startsWith('omnimux-') && (kind.includes(':') || kind.endsWith('-stage'))
}

const FLOAT_TAB_SELECTOR = '[data-dockkit-host="float"] [data-dockkit-content], [data-dockkit-float][data-dockkit-content], [data-dockkit-float] [data-sidebar-right-tab]'

/**
 * Check whether `tabId` is currently rendered inside a DSH floating pane for `sessionId`.
 * Matches both TabLayout (`div[data-dockkit-host="float"] > section[data-dockkit-float][data-dockkit-content]`)
 * and FloatLayer (`[data-dockkit-float] [data-sidebar-right-tab]`), scoped to `[data-sidebar-right-session]`.
 * @param {string | undefined} tabId
 * @param {string | undefined} [sessionId]
 * @param {Document | null | undefined} [doc]
 * @returns {boolean}
 */
export function isTabInFloat(tabId, sessionId = undefined, doc = hostDocument()) {
  if (!tabId || !doc || typeof doc.querySelectorAll !== 'function') return false
  try {
    const floatNodes = doc.querySelectorAll(FLOAT_TAB_SELECTOR)
    for (const node of floatNodes) {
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
    console.debug('[omnimux-workbench] float tab probe failed:', tabId, error)
  }
  return false
}

function clearPendingFlushTimer(sessionId) {
  const timer = pendingFlushTimers.get(sessionId)
  if (timer !== undefined) {
    clearTimeout(timer)
    pendingFlushTimers.delete(sessionId)
  }
}

function clearAllPendingFlushTimers() {
  for (const timer of pendingFlushTimers.values()) clearTimeout(timer)
  pendingFlushTimers.clear()
}

/** @type {string | undefined} 最近一次在屏的非空会话 id（内存级缓存，供非会话页切回上下文）。 */
let lastMountedSessionId = undefined

/** @type {string | undefined} 当前激活的嵌入式会话 id（例如群聊中继会话）。 */
let activeEmbeddedSessionId = undefined

/** 按 workspaceId 合并并发零会话自动建会话请求，避免连点产生重复空白会话。 */
const inflightWorkspaceSessionCreates = new Map()

/**
 * 记录最近一次非空的在屏会话 id。
 * 进入插件/设置等非会话页时 `mounted` 会变为 `undefined`，此处只收非空字符串，保留原上下文。
 * @param {unknown} sessionId
 * @returns {string | undefined}
 */
export function recordMountedSessionId(sessionId) {
  if (typeof sessionId === 'string' && sessionId.trim() !== '') {
    lastMountedSessionId = sessionId
  }
  return lastMountedSessionId
}

export function getLastMountedSessionId() {
  return lastMountedSessionId
}

export function bindWorkbenchDeps(next = {}) {
  if (next.sidebarRight !== undefined) {
    deps.sidebarRight = next.sidebarRight || null
    if (deps.sidebarRight) recordMountedSessionId(mountedSessionId(deps.sidebarRight))
  }
  if (next.sidebarRightTabs !== undefined) deps.sidebarRightTabs = next.sidebarRightTabs || null
  if (next.layout !== undefined) deps.layout = next.layout || null
  if (next.sessions !== undefined) deps.sessions = next.sessions || null
  if (next.workspaces !== undefined) deps.workspaces = next.workspaces || null
  if (next.uiWorkspace !== undefined) deps.uiWorkspace = next.uiWorkspace || null
  if (next.getSessionNavigation !== undefined) {
    deps.getSessionNavigation = typeof next.getSessionNavigation === 'function' ? next.getSessionNavigation : null
  }
  if (next.getPluginNavigation !== undefined) {
    deps.getPluginNavigation = typeof next.getPluginNavigation === 'function' ? next.getPluginNavigation : null
  }
}

export function getWorkbenchSidebarRight() {
  return deps.sidebarRight || null
}

export function getWorkbenchSidebarRightTabs() {
  return deps.sidebarRightTabs || null
}

export function activeNativeTab(sidebarRight = deps.sidebarRight) {
  if (!sidebarRight || typeof sidebarRight.active !== 'function') return null
  try {
    return sidebarRight.active() ?? null
  } catch {
    return null
  }
}

export async function waitForNativeSidebarRight(timeoutMs = 4000) {
  const first = getWorkbenchSidebarRight()
  if (first && typeof first.openTab === 'function') return first
  if (timeoutMs <= 0) return first
  const started = Date.now()
  while (Date.now() - started <= timeoutMs) {
    const service = getWorkbenchSidebarRight()
    if (service && typeof service.openTab === 'function') return service
    await waitMs(50)
  }
  return getWorkbenchSidebarRight()
}

export function isNativeTabRegistered(kind, sidebarRightTabs = deps.sidebarRightTabs) {
  if (!kind || !sidebarRightTabs || typeof sidebarRightTabs.get !== 'function') return false
  try {
    return Boolean(sidebarRightTabs.get(kind))
  } catch {
    return false
  }
}

export async function waitForNativeTab(kind, timeoutMs = 4000, sidebarRightTabs = deps.sidebarRightTabs) {
  if (!kind) return false
  const first = sidebarRightTabs || deps.sidebarRightTabs
  if (isNativeTabRegistered(kind, first)) return true
  if (timeoutMs <= 0) return false
  const started = Date.now()
  while (Date.now() - started <= timeoutMs) {
    if (isNativeTabRegistered(kind, deps.sidebarRightTabs)) return true
    await waitMs(50)
  }
  return isNativeTabRegistered(kind, deps.sidebarRightTabs)
}

export function listNativeOpenTabs(sessionId = undefined, sidebarRight = deps.sidebarRight) {
  try {
    const snap = sidebarRight?.openTabs?.getSnapshot?.()
    if (!Array.isArray(snap)) return null
    if (!sessionId) return snap
    return snap.filter((entry) => entry && entry.sessionId === sessionId)
  } catch {
    return null
  }
}

export function queueNativeBackgroundOpen({ sessionId, kind, params, dedupeKey } = {}) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  const tabKind = typeof kind === 'string' ? kind.trim() : ''
  if (!sid || !tabKind) return false
  const key = typeof dedupeKey === 'string' && dedupeKey ? dedupeKey : `${sid}:${tabKind}`
  const existing = pendingNativeOpens.get(sid) || []
  const filtered = existing.filter((item) => item.dedupeKey !== key)
  filtered.push({
    sessionId: sid,
    kind: tabKind,
    ...(params && typeof params === 'object' ? { params } : {}),
    dedupeKey: key,
  })
  pendingNativeOpens.set(sid, filtered)
  return true
}

export function flushPendingNativeOpens(sessionId, options = {}) {
  const hasExplicitSidebar = Object.prototype.hasOwnProperty.call(options, 'sidebarRight') && options.sidebarRight !== undefined
  const hasExplicitTabs = Object.prototype.hasOwnProperty.call(options, 'sidebarRightTabs') && options.sidebarRightTabs !== undefined
  const sidebarRight = hasExplicitSidebar ? options.sidebarRight : deps.sidebarRight
  const sidebarRightTabs = hasExplicitTabs ? options.sidebarRightTabs : deps.sidebarRightTabs
  const attempt = typeof options._attempt === 'number' ? options._attempt : 0
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!sid || !pendingNativeOpens.has(sid)) {
    clearPendingFlushTimer(sid)
    return 0
  }
  if (!sidebarRight || typeof sidebarRight.openTab !== 'function') return 0
  if (mountedSessionId(sidebarRight) !== sid) {
    clearPendingFlushTimer(sid)
    return 0
  }
  const queue = pendingNativeOpens.get(sid) || []
  if (queue.length === 0) {
    pendingNativeOpens.delete(sid)
    clearPendingFlushTimer(sid)
    return 0
  }
  pendingNativeOpens.delete(sid)
  const remaining = []
  let retryForSeat = false
  let opened = 0
  for (const entry of queue) {
    if (!isNativeTabRegistered(entry.kind, sidebarRightTabs)) {
      remaining.push(entry)
      continue
    }
    try {
      const isSingleton = isSessionSingletonKind(entry.kind, sidebarRightTabs)
      const openTabs = isSingleton ? listNativeOpenTabs(sid, sidebarRight) : null
      let existing
      if (Array.isArray(openTabs)) {
        let activeTab = null
        try {
          activeTab = typeof sidebarRight.active === 'function' ? sidebarRight.active() : null
        } catch (error) {
          console.debug('[omnimux-workbench] sidebarRight.active read failed in flushPendingNativeOpens:', error)
        }
        existing = (activeTab?.id && activeTab?.kind === entry.kind
          ? openTabs.find((row) => row?.kind === entry.kind && row.tabId === activeTab.id)
          : undefined) || openTabs.find((row) => row?.kind === entry.kind && row.tabId)
      }
      if (existing && typeof sidebarRight.focus === 'function') {
        sidebarRight.focus(existing.tabId, { reveal: true })
        const title = entry.params && typeof entry.params.title === 'string' && entry.params.title ? entry.params.title : undefined
        const meta = entry.params && entry.params.meta && typeof entry.params.meta === 'object' ? entry.params.meta : undefined
        if (title || meta) {
          hostWindow()?.__omnimuxWorkbench?.updateTab?.(existing.tabId, {
            ...(title ? { title } : {}),
            ...(meta ? { meta } : {}),
          }, sid)
        }
        opened += 1
        continue
      }
      sidebarRight.openTab(entry.kind, entry.params ? { params: entry.params } : undefined)
      opened += 1
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error ?? '')
      if (SEAT_UNMOUNTED_ERROR_RE.test(msg)) {
        remaining.push(entry)
        retryForSeat = true
      } else {
        console.warn('[omnimux-workbench] flushPendingNativeOpens failed:', entry.kind, error)
      }
    }
  }
  if (remaining.length > 0) {
    pendingNativeOpens.set(sid, remaining)
    // DSH mounted.subscribe fires before React mounts the arriving session seat;
    // schedule bounded retries so queued opens do not stall until the user re-enters.
    if (retryForSeat && attempt < PENDING_FLUSH_MAX_ATTEMPTS && !pendingFlushTimers.has(sid)) {
      const timer = setTimeout(() => {
        pendingFlushTimers.delete(sid)
        flushPendingNativeOpens(sid, {
          ...(hasExplicitSidebar ? { sidebarRight } : {}),
          ...(hasExplicitTabs ? { sidebarRightTabs } : {}),
          _attempt: attempt + 1,
        })
      }, PENDING_FLUSH_RETRY_MS)
      pendingFlushTimers.set(sid, timer)
    }
  } else {
    clearPendingFlushTimer(sid)
  }
  return opened
}

export function clearPendingNativeOpensForTests() {
  clearAllPendingFlushTimers()
  pendingNativeOpens.clear()
}

export function getWorkbenchLayout() {
  return deps.layout || null
}

export function getWorkbenchWorkspaces() {
  return deps.workspaces || null
}

export function getWorkbenchUiWorkspace() {
  return deps.uiWorkspace || null
}

export function getWorkbenchSessionNavigation() {
  return deps.getSessionNavigation || null
}

export function getWorkbenchPluginNavigation() {
  return deps.getPluginNavigation || null
}

/**
 * 解析官方外壳 layout 句柄（`DesktopLayoutState`）：注入的服务优先，其次沿 React Fiber
 * 向上找 `memoizedProps.layout`（注入时机未到时仍能拿到同一个对象）。
 *
 * 这是「写外壳 `panels.rightbar`」的唯一入口：外壳 authored 第三轨、拖拽起点
 * `rightbarBase` 与右分隔线把手位置三者都由该字段决定（方案 D7）。拿不到句柄时
 * 必须返回 `null` 而不是伪造一个对象——协调方据此跳过，绝不猜测几何。
 * @param {Document | null | undefined} [doc]
 * @returns {object | null} 具备 `setRightbar` 的 layout 句柄
 */
export function resolveWorkbenchLayoutHandle(doc = hostDocument()) {
  if (deps.layout && typeof deps.layout.setRightbar === 'function') return deps.layout
  try {
    const frame = doc?.querySelector?.('.dshDesktopFrame:has([data-sidebar-right-panel]), [class*="frame"]:has([data-sidebar-right-panel])')
      || doc?.querySelector?.('.dshDesktopFrame, [class*="frame"]')
    if (!frame) return null
    const key = Object.keys(frame).find((k) => k.startsWith('__reactFiber'))
    let node = key ? frame[key] : null
    while (node) {
      const layout = node.memoizedProps?.layout
      if (layout && typeof layout.setRightbar === 'function') return layout
      const actions = node.memoizedProps?.actions
      if (actions && typeof actions.setRightbar === 'function') return actions
      node = node.return
    }
  } catch {
    // ignore
  }
  return null
}

export function getWorkbenchSessions() {
  return deps.sessions || null
}

export function resetWorkbenchHostAdapter() {
  deps.sidebarRight = null
  deps.sidebarRightTabs = null
  deps.layout = null
  deps.sessions = null
  deps.workspaces = null
  deps.uiWorkspace = null
  deps.getSessionNavigation = null
  deps.getPluginNavigation = null
  lastMountedSessionId = undefined
  activeEmbeddedSessionId = undefined
  inflightWorkspaceSessionCreates.clear()
  clearAllPendingFlushTimers()
  pendingNativeOpens.clear()
}

export function hostWindow() {
  return typeof globalThis.window !== 'undefined' ? globalThis.window : undefined
}

export function hostDocument() {
  return typeof globalThis.document !== 'undefined' ? globalThis.document : hostWindow()?.document
}

/**
 * 当前在屏会话：rc.3 的合法读面是官方 `ctx.sidebarRight.mounted`
 * （`ObservableSnapshot<SessionId | undefined>`，由 ui-sidebar-right 在
 * 「中间栏显示对话」时写入）。
 *
 * 它比 sessions 列表更准：`mounted` 表示**此刻真正在屏**的会话，而列表的
 * `current` 只是「选中」。
 * @returns {string | undefined}
 */
export function setActiveEmbeddedSessionId(sessionId, expectedCurrent) {
  if (sessionId == null || (typeof sessionId === 'string' && sessionId.trim() === '')) {
    if (expectedCurrent === undefined || activeEmbeddedSessionId === expectedCurrent) {
      activeEmbeddedSessionId = undefined
    }
    return activeEmbeddedSessionId
  }
  activeEmbeddedSessionId = String(sessionId).trim()
  return activeEmbeddedSessionId
}

export function getActiveEmbeddedSessionId() {
  return activeEmbeddedSessionId
}

export function mountedSessionId(sidebarRight = deps.sidebarRight) {
  try {
    const id = sidebarRight?.mounted?.getSnapshot?.()
    return typeof id === 'string' && id ? id : undefined
  } catch {
    // Cordis Proxy may throw on unread services.
    return undefined
  }
}

/**
 * 解析当前会话 id。
 *
 * 顺序：`sidebarRight.mounted`（在屏）→ `activeEmbeddedSessionId`（嵌入式会话）→ `sessions.list` 的 `current`（选中）。
 * 均属受控契约字段；读不到就返回 `undefined`，绝不拿列表首项冒充当前会话。
 *
 * Issue #3800 背景：侧栏支持包 0.19.1 只读 `current`，而 rc.3 运行时在该字段
 * 留空时它的会话槽位永远为空，`openTab` 于是直接返回、一级入口点击全废。
 * 本仓自己解析会话时必须先认 `mounted`，不能沿用单一 `current` 读法。
 * @param {object | null} [sessions]
 * @returns {string | undefined}
 */
export function currentSessionId(sessions = deps.sessions) {
  const mounted = mountedSessionId()
  if (mounted) return mounted
  if (activeEmbeddedSessionId) return activeEmbeddedSessionId
  try {
    const snap = sessions?.list?.getSnapshot?.()
    const selected = snap?.current
    if (typeof selected === 'string' && selected) return selected
  } catch {
    // Cordis Proxy may throw on unread services.
  }
  return undefined
}

export async function ensureSessionId(sessions, explicitId) {
  if (explicitId) return String(explicitId)
  return currentSessionId(sessions)
}

/**
 * 当前宿主是否提供 `sidebarRight.mounted` 读面（Next/rc.3+ 为 true，老壳/无此服务测试为 false）。
 * @param {object | null | undefined} [sidebarRight]
 * @returns {boolean}
 */
export function hasMountedSessionFeed(sidebarRight = deps.sidebarRight) {
  try {
    return typeof sidebarRight?.mounted?.getSnapshot === 'function'
  } catch (error) {
    console.debug('[omnimux-workbench] sidebarRight.mounted availability check failed', error)
    return false
  }
}

/**
 * 解析主区会话导航接缝：优先 `uiWorkspace.openSession`（显式注入 → 懒 `ctx.get('uiWorkspace')`），
 * 老壳回退 `sessions.open`。
 * @param {object | null | undefined} [sessions]
 * @returns {{ openSession: (id: string) => unknown } | { open: (id: string) => unknown } | null}
 */
export function resolveWorkbenchSessionNavigation(sessions = deps.sessions) {
  if (deps.uiWorkspace && typeof deps.uiWorkspace.openSession === 'function') {
    return deps.uiWorkspace
  }
  if (typeof deps.getSessionNavigation === 'function') {
    try {
      const lazy = deps.getSessionNavigation()
      if (lazy && typeof lazy.openSession === 'function') return lazy
    } catch (error) {
      console.debug('[omnimux-workbench] lazy uiWorkspace lookup failed', error)
    }
  }
  if (sessions && typeof sessions.open === 'function') {
    return { open: (id) => sessions.open(id) }
  }
  return null
}

/**
 * 将主区从插件/设置等非会话页切回目标会话视图。
 * @param {string | undefined} sessionId
 * @param {object | null | undefined} [sessions]
 * @returns {boolean}
 */
export function navigateToWorkbenchSession(sessionId, sessions = deps.sessions) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!id) return false
  const navigation = resolveWorkbenchSessionNavigation(sessions)
  if (!navigation) {
    console.warn('[omnimux-workbench] session navigation unavailable for', id)
    return false
  }
  try {
    if (typeof navigation.openSession === 'function') navigation.openSession(id)
    else navigation.open(id)
    return true
  } catch (error) {
    console.warn('[omnimux-workbench] session navigation failed for', id, error)
    return false
  }
}

/**
 * 合并读取已归档会话 id：DSH 0.2.x 权威归档集在 `workspaces.list.archivedSessionIds`，
 * 同时兼容旧契约/测试桩里放在 `sessions.list.archivedSessionIds` 的写法。
 */
function readArchivedSessionIds(sessions, workspaces) {
  const archived = new Set()
  const collect = (raw) => {
    if (!Array.isArray(raw)) return
    for (const id of raw) {
      if (typeof id === 'string' && id) archived.add(id)
    }
  }
  try {
    collect(workspaces?.list?.getSnapshot?.()?.archivedSessionIds)
  } catch (error) {
    console.debug('[omnimux-workbench] workspaces archivedSessionIds read failed', error)
  }
  try {
    collect(sessions?.list?.getSnapshot?.()?.archivedSessionIds)
  } catch (error) {
    console.debug('[omnimux-workbench] sessions archivedSessionIds read failed', error)
  }
  return archived
}

function readSessionListSnapshot(sessions) {
  try {
    return sessions?.list?.getSnapshot?.() ?? null
  } catch (error) {
    console.debug('[omnimux-workbench] sessions.list snapshot read failed', error)
    return null
  }
}

function readWorkspaceItems(workspaces) {
  try {
    const items = workspaces?.list?.getSnapshot?.()?.items
    return Array.isArray(items) ? items : []
  } catch (error) {
    console.debug('[omnimux-workbench] workspaces.list snapshot read failed', error)
    return []
  }
}

function isLiveUnarchivedSession(id, sessionSnap, archived) {
  if (typeof id !== 'string' || !id || archived.has(id)) return false
  const byId = sessionSnap?.byId
  if (!byId || typeof byId !== 'object' || !Object.prototype.hasOwnProperty.call(byId, id) || !byId[id]) {
    return false
  }
  // DSH 0.2.x 中 byId 可能含 detached subagent 回退行；提供 ids 时以宿主列表成员为准。
  if (Array.isArray(sessionSnap.ids)) {
    return sessionSnap.ids.includes(id)
  }
  return true
}

/**
 * 为工作台打开动作解析目标会话（不修改 `currentSessionId()` 的纯读契约）：
 * 0. 显式 `explicitId` 或当前已有在屏/选中会话；
 * 1. 最近一次在屏会话 `lastMountedSessionId`（仍存活且未归档）；
 * 2. `sessions.list.byId` 中未归档会话按 `updatedAt` 降序首项；
 * 3. 有工作区但零可用会话：自动在首个工作区调用 `sessions.create({ workspaceId })`；
 * 4. 真正零工作区且零可用会话：返回 `{ sessionId: undefined, source: 'no-workspace', needsNavigation: false }`。
 *
 * @param {{ sessions?: object | null, workspaces?: object | null, explicitId?: string }} [options]
 * @returns {Promise<{ sessionId: string | undefined, source: string, needsNavigation: boolean }>}
 */
export async function resolveTargetSessionForWorkbench({
  sessions = deps.sessions,
  workspaces = deps.workspaces,
  explicitId = undefined,
} = {}) {
  const mountedFeed = hasMountedSessionFeed()
  const currentMounted = mountedFeed ? mountedSessionId() : undefined

  if (explicitId) {
    const id = String(explicitId)
    return {
      sessionId: id,
      source: 'explicit',
      needsNavigation: mountedFeed ? currentMounted !== id : false,
    }
  }

  const current = currentSessionId(sessions)
  if (current) {
    return {
      sessionId: current,
      source: 'current',
      needsNavigation: mountedFeed ? currentMounted !== current : false,
    }
  }

  const sessionSnap = readSessionListSnapshot(sessions)
  const archived = readArchivedSessionIds(sessions, workspaces)

  if (isLiveUnarchivedSession(lastMountedSessionId, sessionSnap, archived)) {
    return {
      sessionId: lastMountedSessionId,
      source: 'last-mounted',
      needsNavigation: true,
    }
  }

  const byId = sessionSnap?.byId && typeof sessionSnap.byId === 'object' ? sessionSnap.byId : null
  if (byId) {
    const candidateIds = Array.isArray(sessionSnap.ids) ? sessionSnap.ids : Object.keys(byId)
    const live = candidateIds
      .filter((id) => isLiveUnarchivedSession(id, sessionSnap, archived) && byId[id]?.origin !== 'subagent')
      .sort((a, b) => (Number(byId[b]?.updatedAt) || 0) - (Number(byId[a]?.updatedAt) || 0))
    if (live[0]) {
      return {
        sessionId: live[0],
        source: 'recent-active',
        needsNavigation: true,
      }
    }
  }

  const workspaceItems = readWorkspaceItems(workspaces)
  const targetWorkspace = workspaceItems.find(
    (item) => item && typeof item.workspaceId === 'string' && item.workspaceId.trim() !== '',
  )
  if (targetWorkspace) {
    if (typeof sessions?.create !== 'function') {
      return { sessionId: undefined, source: 'create-failed', needsNavigation: false }
    }
    const workspaceId = targetWorkspace.workspaceId
    let pending = inflightWorkspaceSessionCreates.get(workspaceId)
    if (!pending) {
      pending = Promise.resolve()
        .then(() => sessions.create({ workspaceId }))
        .finally(() => {
          if (inflightWorkspaceSessionCreates.get(workspaceId) === pending) {
            inflightWorkspaceSessionCreates.delete(workspaceId)
          }
        })
      inflightWorkspaceSessionCreates.set(workspaceId, pending)
    }
    try {
      const created = await pending
      if (typeof created === 'string' && created.trim() !== '') {
        return {
          sessionId: created.trim(),
          source: 'created',
          needsNavigation: true,
        }
      }
      console.warn('[omnimux-workbench] sessions.create returned empty session id', created)
      return { sessionId: undefined, source: 'create-failed', needsNavigation: false }
    } catch (error) {
      console.warn('[omnimux-workbench] auto-creating session for workbench failed', error)
      return { sessionId: undefined, source: 'create-failed', needsNavigation: false }
    }
  }

  return { sessionId: undefined, source: 'no-workspace', needsNavigation: false }
}

/**
 * 等待官方 `sidebarRight.mounted` 变为目标会话（老壳无此读面时直接放行）。
 * @param {string} sessionId
 * @param {number} [timeoutMs]
 * @param {{ sidebarRight?: object | null, shouldContinue?: () => boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function waitForMountedSession(sessionId, timeoutMs = 4000, options = {}) {
  const sidebarRight = options && Object.prototype.hasOwnProperty.call(options, 'sidebarRight')
    ? options.sidebarRight
    : deps.sidebarRight
  const shouldContinue = typeof options?.shouldContinue === 'function' ? options.shouldContinue : () => true
  if (!sessionId || !shouldContinue()) return false
  let mounted = null
  try {
    mounted = sidebarRight?.mounted ?? null
  } catch (error) {
    console.debug('[omnimux-workbench] sidebarRight.mounted read failed', error)
    return true
  }
  if (!mounted || typeof mounted.getSnapshot !== 'function') return true
  if (mountedSessionId(sidebarRight) === sessionId) return true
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
      if (typeof unsubscribe === 'function') {
        try {
          unsubscribe()
        } catch (error) {
          console.debug('[omnimux-workbench] mounted unsubscribe failed', error)
        }
      }
      if (poll !== undefined) clearInterval(poll)
      if (timer !== undefined) clearTimeout(timer)
      resolve(value)
    }
    if (typeof mounted.subscribe === 'function') {
      try {
        unsubscribe = mounted.subscribe(() => {
          if (!shouldContinue()) finish(false)
          else if (mountedSessionId(sidebarRight) === sessionId) finish(true)
        })
        if (settled && typeof unsubscribe === 'function') {
          try {
            unsubscribe()
          } catch (error) {
            console.debug('[omnimux-workbench] sync mounted unsubscribe failed', error)
          }
          unsubscribe = undefined
        }
      } catch (error) {
        console.debug('[omnimux-workbench] mounted subscribe failed, falling back to poll', error)
      }
    }
    if (settled) return
    poll = setInterval(() => {
      if (!shouldContinue()) finish(false)
      else if (mountedSessionId(sidebarRight) === sessionId) finish(true)
      else if (Date.now() - started >= timeoutMs) finish(false)
    }, 50)
    timer = setTimeout(() => {
      finish(shouldContinue() && mountedSessionId(sidebarRight) === sessionId)
    }, timeoutMs)
  })
}

export function waitMs(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}
