import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BOT_SIDEBAR_PINS_EVENT,
  BOT_SIDEBAR_PINS_STORAGE_KEY,
  arrangePinnedSidebarRows,
  isSectionEntryKey,
  moveSidebarPin,
  planSidebarDrop,
  readSidebarPins,
  sectionEntryKey,
  sectionIdFromKey,
  toggleSidebarPin,
  writeSidebarPins,
} from './sidebar-pins.js'

function makeFakeWindow(initial = {}) {
  const store = new Map(Object.entries(initial))
  const events = []
  return {
    store,
    events,
    localStorage: {
      getItem: key => (store.has(key) ? store.get(key) : null),
      setItem: (key, val) => store.set(key, String(val)),
      removeItem: key => store.delete(key),
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type
        this.detail = init?.detail
      }
    },
    dispatchEvent: ev => events.push(ev),
  }
}

test('sectionEntryKey helpers round-trip section keys safely', () => {
  assert.equal(sectionEntryKey('sec-1'), 'section:sec-1')
  assert.equal(isSectionEntryKey('section:sec-1'), true)
  assert.equal(isSectionEntryKey('bot:b-1'), false)
  assert.equal(sectionIdFromKey('section:sec-1'), 'sec-1')
  assert.equal(sectionIdFromKey('group:r-1'), null)
})

test('readSidebarPins seeds once from legacy pins when key is absent, backs up corrupt JSON, and survives throwing storage', () => {
  const win = makeFakeWindow()
  const seeded = readSidebarPins(win, ['bot:b1', 'bot:b1', 'group:r1'])
  assert.deepEqual(seeded, { keys: ['bot:b1', 'group:r1'], folded: false, seededFromLegacy: true })

  // Once persisted (even empty), legacy pins never re-seed.
  writeSidebarPins(win, { keys: [], folded: true })
  assert.equal(win.events.at(-1)?.type, BOT_SIDEBAR_PINS_EVENT)
  const afterUnpin = readSidebarPins(win, ['bot:b1'])
  assert.deepEqual(afterUnpin, { keys: [], folded: true, seededFromLegacy: false })

  // Corrupt payload resets to empty and preserves invalid raw string in `.invalid`.
  win.store.set(BOT_SIDEBAR_PINS_STORAGE_KEY, '{not-json')
  assert.deepEqual(readSidebarPins(win, ['bot:b1']), { keys: [], folded: false, seededFromLegacy: false })

  win.store.set(BOT_SIDEBAR_PINS_STORAGE_KEY, JSON.stringify({ keys: [123], folded: false }))
  assert.deepEqual(readSidebarPins(win, ['bot:b1'], { readOnly: true }), { keys: [], folded: false, seededFromLegacy: false })
  assert.equal(win.store.get(`${BOT_SIDEBAR_PINS_STORAGE_KEY}.invalid`), undefined, 'readOnly read must not write .invalid backup')
  assert.deepEqual(readSidebarPins(win, ['bot:b1']), { keys: [], folded: false, seededFromLegacy: false })
  assert.equal(win.store.get(`${BOT_SIDEBAR_PINS_STORAGE_KEY}.invalid`), '{"keys":[123],"folded":false}')

  const throwingWin = {
    localStorage: {
      getItem() { throw new Error('SecurityError') },
      setItem() { throw new Error('QuotaExceededError') },
    },
  }
  assert.deepEqual(readSidebarPins(throwingWin, ['bot:b1']), { keys: [], folded: false, seededFromLegacy: false })
  assert.doesNotThrow(() => writeSidebarPins(throwingWin, { keys: ['bot:b1'], folded: false }))
})

test('toggleSidebarPin auto-unfolds on first visible pin and moveSidebarPin preserves absent slots', () => {
  const unfolded = toggleSidebarPin({ keys: ['bot:hidden'], folded: true }, 'bot:b1', true)
  assert.deepEqual(unfolded, { keys: ['bot:hidden', 'bot:b1'], folded: false })

  const stayedFolded = toggleSidebarPin({ keys: ['bot:b1'], folded: true }, 'bot:b2', false)
  assert.deepEqual(stayedFolded, { keys: ['bot:b1', 'bot:b2'], folded: true })

  const removed = toggleSidebarPin(stayedFolded, 'bot:b1', false)
  assert.deepEqual(removed, { keys: ['bot:b2'], folded: true })

  // Absent key 'bot:absent' remains anchored at index 1 while listed keys reorder around it.
  const reordered = moveSidebarPin(
    { keys: ['bot:a', 'bot:absent', 'group:g1', 'section:s1'], folded: false },
    ['bot:a', 'group:g1', 'section:s1'],
    'section:s1',
    0,
  )
  assert.deepEqual(reordered.keys, ['section:s1', 'bot:absent', 'bot:a', 'group:g1'])
})

test('arrangePinnedSidebarRows deduplicates pinned items across top Pinned, open folders, and unpinned root', () => {
  const botA = { kind: 'bot', bot: { id: 'a', sectionId: 's1' } }
  const botB = { kind: 'bot', bot: { id: 'b', sectionId: 's1' } }
  const room1 = { kind: 'group', room: { id: 'g1', sectionId: 's1' } }
  const botLoose = { kind: 'bot', bot: { id: 'c', sectionId: null } }
  const keyOfEntry = e => (e.kind === 'group' ? `group:${e.room.id}` : `bot:${e.bot.id}`)

  const folderS1 = { key: 'section:s1', section: { id: 's1' }, members: [botA, botB, room1] }
  const allEntries = [botA, botB, room1, botLoose]

  // Case 1: botA is individually pinned while its parent folder s1 is unpinned.
  const case1 = arrangePinnedSidebarRows({
    folderItems: [folderS1],
    looseEntries: [botLoose],
    allEntries,
    pins: { keys: ['bot:a'], folded: false },
    keyOfEntry,
  })
  assert.deepEqual(case1.topRows.map(r => r.key), ['bot:a'])
  assert.deepEqual(case1.bottomRows.map(r => r.key), ['section:s1', 'bot:b', 'group:g1', 'bot:c'])
  assert.deepEqual(case1.unpinnedFolderKeys, ['section:s1'])
  assert.deepEqual(case1.reached.map(keyOfEntry), ['bot:a'])

  // Case 2: folder s1 is pinned AND botA is also individually pinned -> botA appears once at top, not duplicated inside s1.
  const case2 = arrangePinnedSidebarRows({
    folderItems: [folderS1],
    looseEntries: [botLoose],
    allEntries,
    pins: { keys: ['bot:a', 'section:s1'], folded: false },
    keyOfEntry,
  })
  assert.deepEqual(case2.topRows.map(r => `${r.key}:${r.parentFolderId ?? ''}`), [
    'bot:a:',
    'section:s1:',
    'bot:b:s1',
    'group:g1:s1',
  ])
  assert.deepEqual(case2.bottomRows.map(r => r.key), ['bot:c'])
  assert.deepEqual(case2.unpinnedFolderKeys, [])
  assert.deepEqual(case2.reached.map(keyOfEntry), ['bot:a', 'bot:b', 'group:g1'])

  // Case 3: Pinned folded hides topRows, keeps lifted members out of bottomRows (single appearance).
  const case3 = arrangePinnedSidebarRows({
    folderItems: [folderS1],
    looseEntries: [botLoose],
    allEntries,
    pins: { keys: ['section:s1'], folded: true },
    keyOfEntry,
  })
  assert.equal(case3.topRows.length, 0)
  assert.deepEqual(case3.bottomRows.map(r => r.key), ['bot:c'])
  assert.deepEqual(case3.reached.map(keyOfEntry), ['bot:a', 'bot:b', 'group:g1'])

  // Case 4: Manual sort interleaves unpinned folder and loose entries by manualOrder.
  const case4 = arrangePinnedSidebarRows({
    folderItems: [folderS1],
    looseEntries: [botLoose],
    allEntries,
    pins: { keys: [], folded: false },
    manual: true,
    manualOrder: ['bot:c', 'section:s1'],
    isFolderCollapsed: () => true,
    keyOfEntry,
  })
  assert.deepEqual(case4.bottomRows.map(r => r.key), ['bot:c', 'section:s1'])
})

test('planSidebarDrop enforces Orca sort boundaries and pinned/unpinned isolation', () => {
  const sectionsByKey = new Map([
    ['bot:a1', 's1'],
    ['bot:b1', 's2'],
    ['bot:free', null],
  ])
  const getEntrySectionId = key => sectionsByKey.get(key) ?? null
  const pinnedOwn = new Set(['bot:p1', 'section:sp'])

  // Cross-container file/unfile keeps active sort mode.
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'folderInside', sectionId: 's2' }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderFile', sectionId: 's2', switchesToManual: false },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'noFolder' }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderFile', sectionId: null, switchesToManual: false },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:free', dragSectionId: null, target: { kind: 'noFolder' }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'blocked' },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'row', key: 'bot:b1', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderFile', sectionId: 's2', switchesToManual: false },
  )

  // Same-container positional drop switches non-manual sort to manual.
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'row', key: 'bot:a2', after: false }, manual: false, pinnedOwn, getEntrySectionId: k => (k === 'bot:a2' ? 's1' : null) }),
    { type: 'sameContainerReorder', sectionId: 's1', targetKey: 'bot:a2', after: false, switchesToManual: true },
  )

  // Unpinned folder dropped beside unpinned loose row switches to manual; beside folder does not.
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'section:s1', target: { kind: 'row', key: 'bot:free', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderReorder', targetKey: 'bot:free', after: true, switchesToManual: true },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'section:s1', target: { kind: 'row', key: 'section:s2', after: false }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderReorder', targetKey: 'section:s2', after: false, switchesToManual: false },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'section:s1', target: { kind: 'row', key: 'bot:b1', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'blocked' },
  )

  // Pinned zone isolation: unpinned row may file INTO pinned folder, but cannot sit beside pinned row.
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'row', key: 'section:sp', after: false }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'folderFile', sectionId: 'sp', switchesToManual: false },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:a1', dragSectionId: 's1', target: { kind: 'row', key: 'bot:p1', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'blocked' },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:p1', dragSectionId: null, target: { kind: 'row', key: 'bot:a1', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'blocked' },
  )
  assert.deepEqual(
    planSidebarDrop({ dragKey: 'bot:p1', dragSectionId: null, target: { kind: 'row', key: 'section:sp', after: true }, manual: false, pinnedOwn, getEntrySectionId }),
    { type: 'pinReorder', targetKey: 'section:sp', after: true, switchesToManual: false },
  )
})
