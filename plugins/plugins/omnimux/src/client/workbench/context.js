/**
 * Workbench Agent context 投影：把宿主快照统一投影为 viewport 信封。
 *
 * `getUiContext` 优先消费官方 sidebarRight 当前活动标签/展开读面；
 * 无该公开能力时才消费旧 SidebarSnapshot.state，不猜测原生导航参数。
 * `formatCompactContextBlock` 把信封压缩为 `<ui_context>` 文本块，
 * `view.extra.workspaceId` 始终保持纯逻辑 ID（拒绝路径形态）。
 */

import { getConversationCollapsed } from '../conversation-collapse.js'
import {
  activeTabId,
  currentSessionId,
  getWorkbenchService,
  getWorkbenchSidebarRight,
  hostWindow,
  isSeedFilesTab,
  listNativeOpenTabs,
  listOpenTabs,
  snapshotState,
} from './host-adapter.js'
import {
  WORKBENCH_TAB_TITLE_FALLBACKS,
  getWorkbenchFocus,
  isWorkbenchTab,
} from './focus-state.js'
import { buildAttachedContextBlock } from '../attachments/prompt-assembly.ts'

/** @type {Map<string, () => ({ view?: object, selection?: Array<object> } | null | undefined)>} */
const contextContributors = new Map()
const mergedContextContributors = new Map()
const clipMentionCatalogs = new Map()
const clipCatalogListeners = new Set()
const clipContextListeners = new Set()
let clipContextOverrideProvider = null
let clipTurnFreezeConsumer = null
const clipTurnFreezeTokens = new WeakMap()

function emitClipCatalogChange() {
  for (const listener of [...clipCatalogListeners]) {
    try { listener() } catch {}
  }
}

export function registerClipMentionCatalog(sessionId, reader) {
  if (typeof sessionId !== 'string' || !sessionId || typeof reader !== 'function') return () => {}
  const entry = { reader }
  clipMentionCatalogs.set(sessionId, entry)
  emitClipCatalogChange()
  return () => {
    if (clipMentionCatalogs.get(sessionId) === entry) {
      clipMentionCatalogs.delete(sessionId)
      emitClipCatalogChange()
    }
  }
}

export function getClipMentionCatalog(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) return null
  const entry = clipMentionCatalogs.get(sessionId)
  if (!entry) return null
  try {
    return entry.reader() ?? null
  } catch {
    return null
  }
}

export function subscribeClipMentionCatalog(listener) {
  if (typeof listener !== 'function') return () => {}
  clipCatalogListeners.add(listener)
  return () => { clipCatalogListeners.delete(listener) }
}

export function notifyClipContextChanged(sessionId) {
  for (const listener of [...clipContextListeners]) {
    try { listener(sessionId) } catch {}
  }
  emitClipCatalogChange()
}

export function subscribeClipContextChanged(listener) {
  if (typeof listener !== 'function') return () => {}
  clipContextListeners.add(listener)
  return () => { clipContextListeners.delete(listener) }
}

export function setClipContextOverrideProvider(provider, consumeTurnFreeze = null) {
  clipContextOverrideProvider = typeof provider === 'function' ? provider : null
  clipTurnFreezeConsumer = typeof consumeTurnFreeze === 'function' ? consumeTurnFreeze : null
  return () => {
    if (clipContextOverrideProvider === provider) clipContextOverrideProvider = null
    if (clipTurnFreezeConsumer === consumeTurnFreeze) clipTurnFreezeConsumer = null
  }
}

export function consumeClipTurnFreeze(envelopeOrToken) {
  if (!envelopeOrToken) return false
  const token = (typeof envelopeOrToken === 'object' && clipTurnFreezeTokens.has(envelopeOrToken))
    ? clipTurnFreezeTokens.get(envelopeOrToken)
    : envelopeOrToken
  if (typeof envelopeOrToken === 'object') clipTurnFreezeTokens.delete(envelopeOrToken)
  if (!token || typeof clipTurnFreezeConsumer !== 'function') return false
  try {
    return clipTurnFreezeConsumer(token) === true
  } catch {
    return false
  }
}

export function registerContextContributor(tabId, contributor, { merge = false } = {}) {
  if (!tabId || typeof contributor !== 'function') return () => {}
  if (!merge) {
    contextContributors.set(tabId, contributor)
    return () => { if (contextContributors.get(tabId) === contributor) contextContributors.delete(tabId) }
  }
  const contributions = mergedContextContributors.get(tabId) ?? new Set()
  mergedContextContributors.set(tabId, contributions)
  contributions.add(contributor)
  return () => {
    contributions.delete(contributor)
    if (!contributions.size && mergedContextContributors.get(tabId) === contributions) mergedContextContributors.delete(tabId)
  }
}

export function unregisterContextContributor(tabId) {
  contextContributors.delete(tabId)
}

export function resetWorkbenchContextContributors() {
  contextContributors.clear()
  mergedContextContributors.clear()
  clipMentionCatalogs.clear()
  clipCatalogListeners.clear()
  clipContextListeners.clear()
  clipContextOverrideProvider = null
  clipTurnFreezeConsumer = null
}

/**
 * Normalize a better-sidebar tab into a stable descriptor for Agent context.
 * Native official tabs (Files editor, terminal, browser, …) use opaque ids
 * like `tab:5`; their human title lives on `tab.title` / `tab.type`.
 * @param {{ id?: string, type?: string, title?: string, path?: string }} tab
 */
export function describeOpenTab(tab) {
  if (!tab || typeof tab !== 'object') return null
  const id = typeof tab.id === 'string' && tab.id ? tab.id : null
  if (!id) return null
  const type = typeof tab.type === 'string' && tab.type ? tab.type : id
  const fallback = WORKBENCH_TAB_TITLE_FALLBACKS[id] || WORKBENCH_TAB_TITLE_FALLBACKS[type] || null
  const rawTitle = typeof tab.title === 'string' ? tab.title.trim() : ''
  const title = rawTitle || fallback || id
  const kind = isWorkbenchTab(id) || isWorkbenchTab(type)
    ? 'workbench'
    : type === 'editor' || title === 'Files' || isSeedFilesTab(tab)
      ? 'files'
      : 'native'
  return { id, type, title, kind }
}

function readActiveSurface() {
  const snap = getWorkbenchService()?.getSnapshot?.()
  const state = snapshotState(snap)
  const native = getWorkbenchSidebarRight()
  const hasNative = typeof native?.active === 'function' && typeof native?.isExpanded === 'function'
  const current = currentSessionId()
  const nativeTab = hasNative && current ? native.active() : null
  const tabId = hasNative ? nativeTab?.kind : activeTabId(state)
  const panelOpen = hasNative ? Boolean(current && nativeTab && native.isExpanded()) : Boolean(state?.panelOpen)
  const sessionId = current || (!hasNative && snap?.sessionId) || 'default'
  return { state, hasNative, nativeTab, tabId, panelOpen, sessionId }
}

/** Read the official active Tab without calling domain contributors. */
export function getActiveSurface() {
  const { nativeTab, tabId, panelOpen, sessionId } = readActiveSurface()
  return { tabId, instanceId: nativeTab?.id, panelOpen, sessionId }
}

/**
 * @returns {import('../../workbench/contract.js').WorkbenchEnvelope}
 */
export function getUiContext() {
  const { state, hasNative, nativeTab, sessionId, tabId: activeTab, panelOpen } = readActiveSurface()
  const focus = getWorkbenchFocus()
  const conversationCollapsed = Boolean(getConversationCollapsed())
  const overlayTitleOf = (id, fallback) => {
    try {
      const overlay = hostWindow()?.__omnimuxWorkbench?.getTabOverlay?.(id)
      return (typeof overlay?.title === 'string' && overlay.title.trim()) ? overlay.title : fallback
    } catch {
      return fallback
    }
  }
  const nativeList = hasNative ? listNativeOpenTabs(sessionId) : null
  const openedTabs = hasNative
    ? (Array.isArray(nativeList) && nativeList.length > 0
      ? nativeList.map((entry) => describeOpenTab({
          id: entry.tabId,
          type: entry.kind,
          title: overlayTitleOf(
            entry.tabId,
            nativeTab?.id === entry.tabId
              ? nativeTab?.title
              : (WORKBENCH_TAB_TITLE_FALLBACKS[entry.kind] || entry.kind),
          ),
        })).filter(Boolean)
      : [describeOpenTab(nativeTab && { id: nativeTab.id, type: nativeTab.kind, title: overlayTitleOf(nativeTab.id, nativeTab.title) })].filter(Boolean))
    : listOpenTabs(state).map(describeOpenTab).filter(Boolean)
  const activeDesc = hasNative
    ? (openedTabs.find((t) => nativeTab?.id && t.id === nativeTab.id)
      || openedTabs.find((t) => t.type === activeTab)
      || (activeTab ? describeOpenTab({ id: activeTab, type: activeTab }) : null))
    : (openedTabs.find((t) => t.id === activeTab) || (activeTab ? describeOpenTab({ id: activeTab, type: activeTab }) : null))

  let reason = 'ok'
  let view = null
  let selection = []

  let attachedContextText = ''
  try {
    if (typeof window !== 'undefined') {
      const attStore = window.__omnimuxAttachments
      const attList = attStore?.getSnapshot?.(sessionId) || []
      if (attList.length > 0) {
        attachedContextText = buildAttachedContextBlock(attList, sessionId)
      }
    }
  } catch {
    // ignore
  }

  if (!panelOpen) {
    reason = 'panel-collapsed'
  } else if (activeTab) {
    reason = 'ok'
    const primary = contextContributors.get(activeTab)
    const contributors = [primary, ...(mergedContextContributors.get(activeTab) ?? [])].filter(Boolean)
    for (const contributor of contributors) {
      try {
        const res = contributor()
        if (!res) continue
        if (res.view) {
          view = view
            ? { ...view, ...res.view, extra: { ...view.extra, ...res.view.extra } }
            : res.view
        }
        if (Array.isArray(res.selection)) selection = res.selection
      } catch (err) {
        console.error('[workbench] contributor error:', err)
        reason = 'unavailable'
      }
    }
  } else {
    reason = 'no-workbench'
  }

  let override = null
  if (typeof clipContextOverrideProvider === 'function') {
    try {
      override = clipContextOverrideProvider(sessionId, { activeTab, panelOpen, view, selection })
    } catch (err) {
      console.error('[workbench] clip override error:', err)
    }
  }
  if (override?.clip && panelOpen) {
    const existingExtra = view?.extra && typeof view.extra === 'object' ? view.extra : {}
    const existingClip = existingExtra.clip && typeof existingExtra.clip === 'object' ? existingExtra.clip : {}
    const {
      inOut: _liveInOut,
      frozen: _liveFrozen,
      frozenAt: _liveFrozenAt,
      mentions: _liveMentions,
      ...baseClip
    } = existingClip
    const nextClip = { ...baseClip, ...override.clip }
    view = {
      ...(view || {}),
      ...(nextClip.mode !== 'canvas' && !view?.kind ? { kind: 'clip' } : {}),
      extra: { ...existingExtra, clip: nextClip },
    }
  }

  const envelope = {
    schemaVersion: 1,
    ok: true,
    capturedAt: Date.now(),
    reason,
    sessionId,
    surface: {
      tabId: activeTab || null,
      ...(hasNative ? { instanceId: nativeTab?.id || null } : {}),
      title: activeDesc?.title || (activeTab && WORKBENCH_TAB_TITLE_FALLBACKS[activeTab]) || activeTab || null,
      type: activeDesc?.type || activeTab || null,
      kind: activeDesc?.kind || (activeTab ? 'workbench' : null),
      plugin: activeTab && String(activeTab).includes(':') ? activeTab.split(':')[0] : null,
      panelOpen,
      focus,
      conversationCollapsed,
      openedTabs,
    },
    view,
    selection,
    attachedContextText,
  }

  if (override?.turnFreezeToken !== undefined) {
    clipTurnFreezeTokens.set(envelope, override.turnFreezeToken)
  }

  return envelope
}

export { formatCompactContextBlock } from '../../workbench/contract.js'
