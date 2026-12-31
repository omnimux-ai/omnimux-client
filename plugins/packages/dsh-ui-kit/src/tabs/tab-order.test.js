import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  TAB_ORDER_CHANGE_EVENT,
  applyTabOrder,
  computeDragReorderLayout,
  normalizeTabOrder,
  readTabOrder,
  reorderTabIds,
  resolveDragTargetIndex,
  resolveInitialTabId,
  writeTabOrder,
} from './tab-order.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    dump() {
      return Object.fromEntries(map)
    },
  }
}

describe('tab-order utilities', () => {
  it('normalizeTabOrder filters unknown ids, deduplicates, and appends new default tabs', () => {
    assert.deepEqual(
      normalizeTabOrder(['local', 'removed', 'local', 'rivals', 42], ['public', 'local', 'rivals', 'extra']),
      ['local', 'rivals', 'public', 'extra'],
    )
    assert.deepEqual(normalizeTabOrder(null, ['a', 'b']), ['a', 'b'])
    assert.deepEqual(normalizeTabOrder([], ['a', 'b']), ['a', 'b'])
  })

  it('applyTabOrder reorders item objects without mutating input array', () => {
    const items = [
      { id: 'public', label: 'Trending' },
      { id: 'local', label: 'Library' },
      { id: 'rivals', label: 'Accounts' },
    ]
    const ordered = applyTabOrder(items, ['rivals', 'public'])
    assert.deepEqual(ordered.map((i) => i.id), ['rivals', 'public', 'local'])
    assert.deepEqual(items.map((i) => i.id), ['public', 'local', 'rivals'])
  })

  it('reorderTabIds moves elements immutably and ignores out-of-bounds indices', () => {
    const ids = ['a', 'b', 'c', 'd']
    assert.deepEqual(reorderTabIds(ids, 0, 2), ['b', 'c', 'a', 'd'])
    assert.deepEqual(reorderTabIds(ids, 3, 1), ['a', 'd', 'b', 'c'])
    assert.deepEqual(reorderTabIds(ids, 1, 1), ids)
    assert.deepEqual(reorderTabIds(ids, -1, 2), ids)
    assert.deepEqual(reorderTabIds(ids, 0, 9), ids)
    assert.deepEqual(ids, ['a', 'b', 'c', 'd'])
  })

  it('readTabOrder and writeTabOrder persist valid order arrays and handle corrupt or throwing storage', () => {
    const store = memoryStorage()
    const events = []
    const origWindow = globalThis.window
    const origCustomEvent = globalThis.CustomEvent
    const origDebug = console.debug
    console.debug = () => {}
    globalThis.CustomEvent = class FakeCustomEvent {
      constructor(type, init) {
        this.type = type
        this.detail = init?.detail
      }
    }
    globalThis.window = {
      dispatchEvent(ev) {
        events.push(ev)
      },
    }
    try {
      assert.equal(writeTabOrder('k:tabs', ['local', 'public'], store), true)
      assert.deepEqual(readTabOrder('k:tabs', store), ['local', 'public'])
      assert.equal(events.length, 1)
      assert.equal(events[0].type, TAB_ORDER_CHANGE_EVENT)
      assert.deepEqual(events[0].detail, { storageKey: 'k:tabs', orderIds: ['local', 'public'] })

      const corrupt = memoryStorage({ 'k:tabs': '{not-json' })
      assert.equal(readTabOrder('k:tabs', corrupt), null)

      const empty = memoryStorage({ 'k:tabs': '[]' })
      assert.equal(readTabOrder('k:tabs', empty), null)

      const throwing = {
        getItem() { throw new Error('denied') },
        setItem() { throw new Error('quota') },
      }
      assert.equal(readTabOrder('k:tabs', throwing), null)
      assert.equal(writeTabOrder('k:tabs', ['a'], throwing), false)
    } finally {
      console.debug = origDebug
      globalThis.window = origWindow
      globalThis.CustomEvent = origCustomEvent
    }
  })

  it('resolveInitialTabId selects the first valid saved id and falls back cleanly otherwise', () => {
    const defaults = ['public', 'local', 'rivals']
    assert.equal(resolveInitialTabId('k:tabs', defaults, 'public', memoryStorage()), 'public')
    assert.equal(
      resolveInitialTabId('k:tabs', defaults, 'public', memoryStorage({ 'k:tabs': JSON.stringify(['rivals', 'public']) })),
      'rivals',
    )
    assert.equal(
      resolveInitialTabId('k:tabs', defaults, 'public', memoryStorage({ 'k:tabs': JSON.stringify(['stale', 'local']) })),
      'local',
    )
    assert.equal(
      resolveInitialTabId('k:tabs', defaults, 'public', memoryStorage({ 'k:tabs': JSON.stringify(['stale-only']) })),
      'public',
    )
  })

  it('computeDragReorderLayout preserves total span and shifts siblings across variable widths', () => {
    // [40px, 80px, 50px] with gap 24px -> lefts [0, 64, 168]
    const rects = [
      { left: 0, width: 40 },
      { left: 64, width: 80 },
      { left: 168, width: 50 },
    ]
    const moveRight = computeDragReorderLayout(rects, 0, 2, 24)
    assert.deepEqual(moveRight.order, [1, 2, 0])
    assert.deepEqual(moveRight.slots, [178, 0, 104])
    assert.deepEqual(moveRight.shifts, [178, -64, -64])
    assert.equal(moveRight.targetLeft, 178)

    const moveLeft = computeDragReorderLayout(rects, 2, 0, 24)
    assert.deepEqual(moveLeft.order, [2, 0, 1])
    assert.deepEqual(moveLeft.slots, [74, 138, 0])
    assert.deepEqual(moveLeft.shifts, [74, 74, -168])
    assert.equal(moveLeft.targetLeft, 0)
  })

  it('resolveDragTargetIndex prevents oscillation across variable-width thresholds and handles fast jumps', () => {
    // Wide item (120px) beside narrow item (40px) beside medium (60px), gap 24px
    const rects = [
      { left: 0, width: 120 },
      { left: 144, width: 40 },
      { left: 208, width: 60 },
    ]
    // Right edge starts at 120; neighbor 1 center is 164 -> dx > 44 triggers swap to slot 1
    assert.equal(resolveDragTargetIndex(rects, 0, 0, 43, 24), 0)
    assert.equal(resolveDragTargetIndex(rects, 0, 0, 45, 24), 1)
    // At overIndex = 1, order is [1, 0, 2], slots [0, 64, 208], left neighbor center is 20.
    // Drag left stays >= 20 at dx = 45 (and even dx = 25), proving a >= gap hysteresis deadband!
    assert.equal(resolveDragTargetIndex(rects, 0, 1, 45, 24), 1)
    assert.equal(resolveDragTargetIndex(rects, 0, 1, 25, 24), 1)
    assert.equal(resolveDragTargetIndex(rects, 0, 1, 19, 24), 0)
    // Large jump directly crosses both siblings without depending on velocity
    assert.equal(resolveDragTargetIndex(rects, 0, 0, 140, 24), 2)
  })
})
