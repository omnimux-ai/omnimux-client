/**
 * Session-wide singleton reconciler for OmniMux workbench tabs.
 *
 * DSH `ui-sidebar-right` deduplicates page tabs per pane, so splits or floats
 * can hold duplicate copies of a single-page OmniMux tab within one session.
 * This module enforces at most one occurrence per singleton OmniMux kind in the
 * currently mounted session without touching DSH built-in or multi-instance kinds.
 */

import { getNativeTabDedupeKey } from '@omnimux/client-shared/native-workbench-tab'
import { isWorkbenchTab } from './focus-store.js'
import { listNativeOpenTabs, mountedSessionId } from './host-adapter.js'

const IMPL_ID_PREFIX = 'omnimux-tab:'
const activeReconciles = new Set()

/**
 * Determine whether `kind` is a single-page OmniMux workbench tab governed by
 * session-wide uniqueness. Excludes DSH built-in kinds (`guide`, `text`,
 * `files`, `browser`, `terminal`, etc.) and any `multiple: true` or dedupeKey kind.
 *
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
    console.debug('[omnimux-session-singleton] tab definition lookup failed:', kind, error)
    return false
  }
  if (!def || def.multiple === true) return false
  if (typeof getNativeTabDedupeKey(kind) === 'function') return false
  return Boolean((typeof def.id === 'string' && def.id.startsWith(IMPL_ID_PREFIX)) || isWorkbenchTab(kind))
}

/**
 * Close duplicate occurrences of single-page OmniMux tabs in `sessionId`.
 * Prefers keeping the currently active tab when it belongs to the duplicate group,
 * otherwise keeps the first entry in `openTabs`.
 *
 * @param {{
 *   sessionId?: string,
 *   sidebarRight?: {
 *     openTabs?: { getSnapshot?: () => unknown[] },
 *     active?: () => { id?: string, kind?: string } | undefined,
 *     close?: (tabId: string) => void,
 *     mounted?: { getSnapshot?: () => string | undefined },
 *   } | null,
 *   sidebarRightTabs?: { get?: (kind: string) => { id?: string, multiple?: boolean } | undefined } | null,
 * }} params
 * @returns {number} number of duplicate tabs closed
 */
export function reconcileSessionSingletonTabs({ sessionId, sidebarRight, sidebarRightTabs } = {}) {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
  if (!sid || !sidebarRight || typeof sidebarRight.close !== 'function') return 0
  if (mountedSessionId(sidebarRight) !== sid) return 0
  if (activeReconciles.has(sid)) return 0

  const openTabs = listNativeOpenTabs(sid, sidebarRight)
  if (!Array.isArray(openTabs) || openTabs.length < 2) return 0

  const byKind = new Map()
  for (const entry of openTabs) {
    if (!entry || typeof entry.kind !== 'string' || !entry.tabId) continue
    let group = byKind.get(entry.kind)
    if (!group) {
      group = []
      byKind.set(entry.kind, group)
    }
    group.push(entry)
  }

  let activeId
  try {
    activeId = typeof sidebarRight.active === 'function' ? sidebarRight.active()?.id : undefined
  } catch (error) {
    console.debug('[omnimux-session-singleton] sidebarRight.active read failed:', error)
    activeId = undefined
  }

  let closed = 0
  activeReconciles.add(sid)
  try {
    for (const [kind, entries] of byKind) {
      if (entries.length < 2) continue
      if (!isSessionSingletonKind(kind, sidebarRightTabs)) continue
      const keepEntry = (activeId && entries.find((entry) => entry.tabId === activeId)) || entries[0]
      for (const entry of entries) {
        if (entry.tabId === keepEntry.tabId) continue
        try {
          sidebarRight.close(entry.tabId)
          closed += 1
        } catch (error) {
          console.debug('[omnimux-session-singleton] failed to close duplicate tab:', kind, entry.tabId, error)
        }
      }
    }
  } finally {
    activeReconciles.delete(sid)
  }
  return closed
}
