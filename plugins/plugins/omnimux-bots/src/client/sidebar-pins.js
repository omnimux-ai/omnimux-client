/**
 * Orca-aligned sidebar pinning, folder layout composition, and drop planning.
 * Copyright (C) OmniMux contributors — Licensed under AGPL-3.0-or-later.
 */

export const BOT_SIDEBAR_PINS_STORAGE_KEY = 'omnimux:bots:sidebar-pins'
export const BOT_SIDEBAR_PINS_EVENT = 'omnimux:bots-pins-changed'
export const DEFAULT_SIDEBAR_PINS = Object.freeze({
  keys: Object.freeze([]),
  folded: false,
})

function safeWin(win) {
  return win ?? (typeof window !== 'undefined' ? window : undefined)
}

export function sectionEntryKey(id) {
  return `section:${id}`
}

export function isSectionEntryKey(key) {
  return typeof key === 'string' && key.startsWith('section:')
}

export function sectionIdFromKey(key) {
  return isSectionEntryKey(key) ? key.slice('section:'.length) : null
}

function dedupStringKeys(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  const out = []
  for (const item of list) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

export function normalizeSidebarPins(raw) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return {
    keys: dedupStringKeys(obj.keys),
    folded: obj.folded === true,
  }
}

/**
 * Reads persisted sidebar pins (`{ keys, folded }`).
 * When the storage key has never been written (`null`), seeds once from legacy
 * `bot.pinned` / `room.pinned` keys so existing users keep their pins after upgrade.
 */
export function readSidebarPins(win, legacySeedKeys = [], options = {}) {
  try {
    const storage = safeWin(win)?.localStorage
    if (!storage) {
      return { keys: [], folded: false, seededFromLegacy: false }
    }
    const raw = storage.getItem(BOT_SIDEBAR_PINS_STORAGE_KEY)
    if (raw === null || raw === undefined) {
      const seeded = dedupStringKeys(legacySeedKeys)
      return { keys: seeded, folded: false, seededFromLegacy: seeded.length > 0 }
    }
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.keys) || !parsed.keys.every(k => typeof k === 'string')) {
      if (!options.readOnly) {
        try {
          storage.setItem(`${BOT_SIDEBAR_PINS_STORAGE_KEY}.invalid`, raw)
        } catch (backupErr) {
          console.debug?.('omnimux-bots: failed to back up invalid sidebar pins', backupErr?.message)
        }
      }
      console.debug?.('omnimux-bots: reset malformed sidebar pins payload')
      return { keys: [], folded: false, seededFromLegacy: false }
    }
    const normalized = normalizeSidebarPins(parsed)
    return { ...normalized, seededFromLegacy: false }
  } catch (error) {
    console.debug?.('omnimux-bots: readSidebarPins failed', error?.message)
    return { keys: [], folded: false, seededFromLegacy: false }
  }
}

export function writeSidebarPins(win, pins) {
  const target = safeWin(win)
  const normalized = normalizeSidebarPins(pins)
  try {
    target?.localStorage?.setItem(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify(normalized))
  } catch (error) {
    console.debug?.('omnimux-bots: writeSidebarPins failed', error?.message)
  }
  try {
    if (typeof target?.dispatchEvent === 'function' && typeof target?.CustomEvent === 'function') {
      target.dispatchEvent(new target.CustomEvent(BOT_SIDEBAR_PINS_EVENT, { detail: normalized }))
    }
  } catch (error) {
    console.debug?.('omnimux-bots: dispatch BOT_SIDEBAR_PINS_EVENT failed', error?.message)
  }
  return normalized
}

/**
 * Toggles a pin key. `opens` should be true when no pins are currently listed,
 * matching Orca's behavior of auto-unfolding Pinned when the first visible pin is added.
 */
export function toggleSidebarPin(pins, key, opens = false) {
  const current = normalizeSidebarPins(pins)
  if (!key) return current
  const isPinned = current.keys.includes(key)
  const rest = current.keys.filter(item => item !== key)
  return {
    keys: isPinned ? rest : [...rest, key],
    folded: current.folded && !(opens && !isPinned),
  }
}

/**
 * Reorders `key` among currently listed pin keys while keeping slots of
 * filtered-out or temporarily absent pin keys untouched in `pins.keys`.
 */
export function moveSidebarPin(pins, listedKeys, key, targetIndex) {
  const current = normalizeSidebarPins(pins)
  const listed = dedupStringKeys(listedKeys)
  const from = listed.indexOf(key)
  if (from === -1 || targetIndex < 0 || targetIndex >= listed.length || from === targetIndex) {
    return current
  }
  const nextListed = listed.filter(item => item !== key)
  nextListed.splice(targetIndex, 0, key)
  const shown = new Set(listed)
  let cursor = 0
  return {
    ...current,
    keys: current.keys.map(item => (shown.has(item) ? nextListed[cursor++] : item)),
  }
}

/**
 * Arranges folders, loose entries, and top-level pins with strict single-appearance
 * deduplication (mirroring Orca's `arrangeFolders` + `arrangePins`).
 */
export function arrangePinnedSidebarRows({
  folderItems = [],
  looseEntries = [],
  allEntries = [],
  pins = DEFAULT_SIDEBAR_PINS,
  manual = false,
  manualOrder = [],
  isFolderCollapsed = () => false,
  keyOfEntry,
} = {}) {
  const getKey = entry => (typeof keyOfEntry === 'function' ? keyOfEntry(entry) : (entry?.key ?? ''))
  const normalizedPins = normalizeSidebarPins(pins)

  const byKey = new Map()
  for (const entry of allEntries) {
    const k = getKey(entry)
    if (k) byKey.set(k, { kind: 'entry', key: k, entry })
  }
  for (const folderItem of folderItems) {
    const k = folderItem.key || sectionEntryKey(folderItem.section?.id)
    if (k) byKey.set(k, { kind: 'section', key: k, folderItem })
  }

  const listed = normalizedPins.keys.filter(key => byKey.has(key))
  const own = new Set(listed)

  const reached = []
  const reachedKeys = new Set()
  for (const key of listed) {
    const record = byKey.get(key)
    if (record.kind === 'section') {
      for (const member of record.folderItem.members ?? []) {
        const mk = getKey(member)
        if (!mk || own.has(mk) || reachedKeys.has(mk)) continue
        reachedKeys.add(mk)
        reached.push(member)
      }
    } else if (!reachedKeys.has(key)) {
      reachedKeys.add(key)
      reached.push(record.entry)
    }
  }
  const lifted = new Set([...own, ...reachedKeys])

  const topRows = []
  if (!normalizedPins.folded) {
    for (const key of listed) {
      const record = byKey.get(key)
      if (record.kind === 'section') {
        const item = record.folderItem
        const secId = item.section?.id
        topRows.push({ kind: 'section', key, folderItem: item, parentFolderId: null, inPinned: true })
        if (!isFolderCollapsed(item.section)) {
          for (const member of item.members ?? []) {
            const mk = getKey(member)
            if (!mk || own.has(mk)) continue
            topRows.push({ kind: 'entry', key: mk, entry: member, parentFolderId: secId, inPinned: true })
          }
        }
      } else {
        topRows.push({ kind: 'entry', key, entry: record.entry, parentFolderId: null, inPinned: true })
      }
    }
  }

  const rootItems = [
    ...folderItems.map(item => ({ kind: 'section', key: item.key || sectionEntryKey(item.section?.id), folderItem: item })),
    ...looseEntries.map(entry => ({ kind: 'entry', key: getKey(entry), entry })),
  ]
  if (manual && Array.isArray(manualOrder) && manualOrder.length > 0) {
    const rankByKey = new Map()
    manualOrder.forEach((k, idx) => {
      if (!rankByKey.has(k)) rankByKey.set(k, idx)
    })
    rootItems.sort((a, b) => {
      const ra = rankByKey.has(a.key) ? rankByKey.get(a.key) : Number.MAX_SAFE_INTEGER
      const rb = rankByKey.has(b.key) ? rankByKey.get(b.key) : Number.MAX_SAFE_INTEGER
      return ra - rb
    })
  }

  const bottomRows = []
  for (const rootItem of rootItems) {
    if (lifted.has(rootItem.key)) continue
    if (rootItem.kind === 'section') {
      const item = rootItem.folderItem
      const secId = item.section?.id
      bottomRows.push({ kind: 'section', key: rootItem.key, folderItem: item, parentFolderId: null, inPinned: false })
      if (!isFolderCollapsed(item.section)) {
        for (const member of item.members ?? []) {
          const mk = getKey(member)
          if (!mk || lifted.has(mk)) continue
          bottomRows.push({ kind: 'entry', key: mk, entry: member, parentFolderId: secId, inPinned: false })
        }
      }
    } else {
      bottomRows.push({ kind: 'entry', key: rootItem.key, entry: rootItem.entry, parentFolderId: null, inPinned: false })
    }
  }

  const unpinnedFolderKeys = rootItems
    .filter(item => item.kind === 'section' && !own.has(item.key))
    .map(item => item.key)

  const visibleEntries = [...topRows, ...bottomRows]
    .filter(row => row.kind === 'entry')
    .map(row => row.entry)

  return {
    listed,
    own,
    folded: normalizedPins.folded,
    reached,
    topRows,
    bottomRows,
    visibleEntries,
    topCount: topRows.length,
    unpinnedFolderKeys,
  }
}

/**
 * Classifies a sidebar drag release according to Orca's container & zone rules:
 * - Cross-container filing/unfiling keeps the active sort mode.
 * - Only same-container positional drops (or placing an unpinned folder among
 *   loose entries) switch a non-manual sort to Manual.
 * - Pinned and unpinned rows stay isolated (except filing an unpinned row into a pinned folder).
 */
export function planSidebarDrop({
  dragKey,
  dragSectionId = null,
  target,
  manual = false,
  pinnedOwn = new Set(),
  getEntrySectionId = () => null,
} = {}) {
  if (!dragKey || !target) return { type: 'blocked' }
  const srcIsFolder = isSectionEntryKey(dragKey)
  const srcPinned = pinnedOwn.has(dragKey)
  const srcSection = dragSectionId || null

  if (target.kind === 'noFolder') {
    if (srcIsFolder || !srcSection) return { type: 'blocked' }
    return { type: 'folderFile', sectionId: null, switchesToManual: false }
  }

  if (target.kind === 'folderInside') {
    const destId = target.sectionId || null
    if (srcIsFolder || !destId || srcSection === destId) return { type: 'blocked' }
    return { type: 'folderFile', sectionId: destId, switchesToManual: false }
  }

  const targetKey = target.key
  if (!targetKey || targetKey === dragKey) return { type: 'blocked' }
  const dstIsFolder = isSectionEntryKey(targetKey)
  const dstPinned = pinnedOwn.has(targetKey)
  const after = Boolean(target.after)

  if (srcPinned) {
    if (!dstPinned) return { type: 'blocked' }
    return { type: 'pinReorder', targetKey, after, switchesToManual: false }
  }

  if (dstPinned) {
    if (!srcIsFolder && dstIsFolder) {
      const destId = sectionIdFromKey(targetKey)
      if (!destId || srcSection === destId) return { type: 'blocked' }
      return { type: 'folderFile', sectionId: destId, switchesToManual: false }
    }
    return { type: 'blocked' }
  }

  if (srcIsFolder) {
    if (!dstIsFolder && getEntrySectionId(targetKey)) {
      return { type: 'blocked' }
    }
    return { type: 'folderReorder', targetKey, after, switchesToManual: !manual && !dstIsFolder }
  }

  if (dstIsFolder) {
    const destId = sectionIdFromKey(targetKey)
    if (!manual) {
      if (!destId || srcSection === destId) return { type: 'blocked' }
      return { type: 'folderFile', sectionId: destId, switchesToManual: false }
    }
    return { type: 'sameContainerReorder', sectionId: null, targetKey, after, switchesToManual: false }
  }

  const dstSection = getEntrySectionId(targetKey) || null
  if (!manual && srcSection !== dstSection) {
    return { type: 'folderFile', sectionId: dstSection, switchesToManual: false }
  }
  return {
    type: 'sameContainerReorder',
    sectionId: dstSection,
    targetKey,
    after,
    switchesToManual: !manual,
  }
}
