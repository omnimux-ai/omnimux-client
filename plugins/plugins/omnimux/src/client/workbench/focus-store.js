/**
 * Pure workbench focus store & tab identity state shared between `focus-state.js`
 * and `geometry.js` without creating a geometry import cycle.
 */

import { WORKBENCH_FOCUS, WORKBENCH_OCCUPANTS } from '../../workbench/contract.js'
import { activeTabId, currentSessionId, hostWindow, liveSnapshot } from './host-adapter.js'

export { WORKBENCH_FOCUS }

/** Human-readable Tab titles when registerTab title is unavailable (#345). */
export const WORKBENCH_TAB_TITLE_FALLBACKS = Object.freeze({
  'omnimux:media-viewer': '图像生成',
  'omnimux-workflow:canvas': '创作画布',
  'omnimux-clip:studio': '视频剪辑',
  'omnimux-assets:library': '资产库',
  'omnimux-device:library': '移动设备',
  'omnimux-inspiration:library': '灵感社区',
  'omnimux-analytics:library': '数据分析',
  'omnimux-workflow:library': '项目',
  'omnimux-market:plaza': '技能/专家',
  'omnimux-avatar:studio': '数字人',
  'omnimux-tiktok-selection:workbench': '跟爆选品',
  'omnimux-social:workbench': '社媒运营',
  'omnimux-influencer:workbench': '角色工作台',
})

/** Professional SaaS English fallback titles in English language environments. */
export const WORKBENCH_TAB_TITLE_FALLBACKS_EN = Object.freeze({
  'omnimux:media-viewer': 'Image Generation',
  'omnimux-workflow:canvas': 'Creative Canvas',
  'omnimux-clip:studio': 'Video Studio',
  'omnimux-assets:library': 'Assets',
  'omnimux-device:library': 'Devices',
  'omnimux-inspiration:library': 'Inspiration',
  'omnimux-analytics:library': 'Analytics',
  'omnimux-workflow:library': 'Projects',
  'omnimux-market:plaza': 'Skills & Experts',
  'omnimux-tiktok-selection:workbench': 'TikTok Selection',
  'omnimux-social:workbench': 'Social Ops',
  'omnimux-influencer:workbench': 'Character Studio',
})

function isEnLocale() {
  try {
    const win = hostWindow()
    const localeAct = win?.__omnimuxLocale?.active || win?.__omnimuxLocale?.getLocale?.()?.active
    if (typeof localeAct === 'string' && localeAct.toLowerCase().startsWith('en')) return true
    const docLang = win?.document?.documentElement?.lang || (typeof document !== 'undefined' ? document.documentElement?.lang : '')
    if (typeof docLang === 'string' && /^en\b/i.test(docLang)) return true
  } catch {}
  return false
}

export function resolveWorkbenchTabTitle(tabId, optsTitle, getTab) {
  if (typeof optsTitle === 'string' && optsTitle.trim()) return optsTitle.trim()
  if (typeof getTab === 'function' && tabId) {
    try {
      const desc = getTab(tabId)
      const raw = desc?.title
      const fromDesc = typeof raw === 'function' ? raw() : raw
      if (typeof fromDesc === 'string' && fromDesc.trim() && fromDesc.trim() !== tabId) {
        return fromDesc.trim()
      }
    } catch {
      // fall through
    }
  }
  const isEn = isEnLocale()
  if (isEn && tabId && WORKBENCH_TAB_TITLE_FALLBACKS_EN[tabId]) return WORKBENCH_TAB_TITLE_FALLBACKS_EN[tabId]
  if (tabId && WORKBENCH_TAB_TITLE_FALLBACKS[tabId]) return WORKBENCH_TAB_TITLE_FALLBACKS[tabId]
  if (tabId && WORKBENCH_TAB_TITLE_FALLBACKS_EN[tabId]) return WORKBENCH_TAB_TITLE_FALLBACKS_EN[tabId]
  return tabId || ''
}

export function isWorkbenchTab(tabId) {
  if (!tabId || typeof tabId !== 'string') return false
  if (WORKBENCH_OCCUPANTS.includes(tabId)) return true
  if (tabId === 'omnimux:media-viewer') return true
  return tabId.startsWith('omnimux-') && (tabId.includes(':') || tabId.endsWith('-stage') || tabId.endsWith(':library') || tabId.endsWith(':studio') || tabId.endsWith(':plaza'))
}

export function resolveDefaultFocus(tabId) {
  if (isWorkbenchTab(tabId)) {
    return WORKBENCH_FOCUS.gui
  }
  return WORKBENCH_FOCUS.split
}

/** In-memory focus records: sessionId -> { [tabId]: { mode, splitWidth } } */
const focusStorageBySession = new Map()

const STORAGE_PREFIX = 'omnimux-workbench-focus:v1:'

function sessionKey(explicitId) {
  return explicitId || currentSessionId() || liveSnapshot()?.sessionId || '__none__'
}

export function loadSessionFocusMap(sessionId = sessionKey()) {
  if (focusStorageBySession.has(sessionId)) {
    return focusStorageBySession.get(sessionId)
  }
  let map = {}
  try {
    const raw = hostWindow()?.localStorage?.getItem?.(STORAGE_PREFIX + sessionId)
    if (raw) map = JSON.parse(raw) || {}
  } catch {}
  focusStorageBySession.set(sessionId, map)
  return map
}

export function persistSessionFocus(sessionId, tabId, patch) {
  if (!sessionId || !tabId) return
  const map = loadSessionFocusMap(sessionId)
  map[tabId] = { ...(map[tabId] || {}), ...patch }
  try {
    hostWindow()?.localStorage?.setItem?.(STORAGE_PREFIX + sessionId, JSON.stringify(map))
  } catch {}
}

export function focusRecordForTab(sessionId = sessionKey(), tabId = undefined) {
  const snap = liveSnapshot()
  const effectiveTabId = tabId || activeTabId(snap?.state) || 'default'
  const map = loadSessionFocusMap(sessionId)
  if (!map[effectiveTabId]) {
    map[effectiveTabId] = {
      mode: resolveDefaultFocus(effectiveTabId),
      splitWidth: null,
      // 是否由用户亲手选过视窗模式。自动播种的 `mode` 只是默认值，不是用户意图 ——
      // 右侧栏的呈现方式只认 `explicit === true` 的记录（Issue #2056）。
      explicit: false,
    }
  }
  return map[effectiveTabId]
}

export function resetWorkbenchFocusMemory() {
  focusStorageBySession.clear()
}
