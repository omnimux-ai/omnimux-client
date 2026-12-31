import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  RIVAL_COLLAPSED_STORAGE_KEY,
  areAllPlatformsCollapsed,
  normalizeCollapsedPlatforms,
  readCollapsedPlatforms,
  toggleAllPlatformsCollapsed,
  togglePlatformCollapsed,
  writeCollapsedPlatforms,
} from './rival-collapse.js'

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial))
  return {
    store,
    getItem(key) {
      return store.has(key) ? store.get(key) : null
    },
    setItem(key, value) {
      store.set(key, String(value))
    },
    removeItem(key) {
      store.delete(key)
    },
  }
}

describe('rival-collapse helpers', () => {
  it('normalizes arrays by trimming strings, dropping invalid entries, and deduplicating in order', () => {
    assert.deepEqual(normalizeCollapsedPlatforms(null), [])
    assert.deepEqual(normalizeCollapsedPlatforms('x'), [])
    assert.deepEqual(
      normalizeCollapsedPlatforms([' x ', '', null, 42, 'tiktok', 'x', 'xiaohongshu', '  ']),
      ['x', 'tiktok', 'xiaohongshu'],
    )
  })

  it('reads valid, missing, and corrupt storage safely', () => {
    const valid = createMemoryStorage({
      [RIVAL_COLLAPSED_STORAGE_KEY]: JSON.stringify(['x', 'tiktok', 'x']),
    })
    assert.deepEqual([...readCollapsedPlatforms(valid)], ['x', 'tiktok'])

    const empty = createMemoryStorage()
    assert.deepEqual([...readCollapsedPlatforms(empty)], [])

    const nonArrayObject = createMemoryStorage({
      [RIVAL_COLLAPSED_STORAGE_KEY]: JSON.stringify({ x: true }),
    })
    assert.deepEqual([...readCollapsedPlatforms(nonArrayObject)], [])

    const nonArrayNull = createMemoryStorage({
      [RIVAL_COLLAPSED_STORAGE_KEY]: 'null',
    })
    assert.deepEqual([...readCollapsedPlatforms(nonArrayNull)], [])

    const corrupt = createMemoryStorage({
      [RIVAL_COLLAPSED_STORAGE_KEY]: '{not-json',
    })
    const origDebug = console.debug
    const debugCalls = []
    console.debug = (...args) => debugCalls.push(args)
    try {
      assert.deepEqual([...readCollapsedPlatforms(corrupt)], [])
      assert.equal(debugCalls.length, 1)
    } finally {
      console.debug = origDebug
    }
  })

  it('catches throwing localStorage getter without crashing (opaque-origin JSDOM)', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const origDebug = console.debug
    const debugCalls = []
    console.debug = (...args) => debugCalls.push(args)
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError: opaque origin')
      },
    })
    try {
      assert.deepEqual([...readCollapsedPlatforms()], [])
      writeCollapsedPlatforms(new Set(['x']))
      assert.equal(debugCalls.length, 2)
    } finally {
      console.debug = origDebug
      if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor)
      else delete globalThis.localStorage
    }
  })

  it('writes normalized JSON array and removes key when empty', () => {
    const storage = createMemoryStorage()
    writeCollapsedPlatforms(new Set(['tiktok', ' x ', 'tiktok']), storage)
    assert.equal(
      storage.getItem(RIVAL_COLLAPSED_STORAGE_KEY),
      JSON.stringify(['tiktok', 'x']),
    )

    writeCollapsedPlatforms(new Set(), storage)
    assert.equal(storage.store.has(RIVAL_COLLAPSED_STORAGE_KEY), false)
  })

  it('logs and survives throwing setItem / removeItem', () => {
    const throwingStorage = {
      setItem() { throw new Error('QuotaExceededError') },
      removeItem() { throw new Error('QuotaExceededError') },
    }
    const origDebug = console.debug
    const debugCalls = []
    console.debug = (...args) => debugCalls.push(args)
    try {
      writeCollapsedPlatforms(new Set(['x']), throwingStorage)
      writeCollapsedPlatforms(new Set(), throwingStorage)
      assert.equal(debugCalls.length, 2)
    } finally {
      console.debug = origDebug
    }
  })

  it('toggles single platform and returns a new Set without mutating input', () => {
    const initial = new Set(['x'])
    const added = togglePlatformCollapsed(initial, 'tiktok')
    assert.deepEqual([...initial], ['x'])
    assert.deepEqual([...added], ['x', 'tiktok'])

    const removed = togglePlatformCollapsed(added, 'x')
    assert.deepEqual([...removed], ['tiktok'])

    assert.deepEqual([...togglePlatformCollapsed(initial, '  ')], ['x'])
  })

  it('computes areAllPlatformsCollapsed and toggles only visible platforms', () => {
    assert.equal(areAllPlatformsCollapsed(new Set(['x']), []), false)
    assert.equal(areAllPlatformsCollapsed(new Set(['x']), ['x', 'tiktok']), false)
    assert.equal(areAllPlatformsCollapsed(new Set(['x', 'tiktok', 'youtube']), ['x', 'tiktok']), true)

    // Hidden collapsed platform ('youtube') must stay collapsed when expanding all visible ones.
    const collapsedFromAll = toggleAllPlatformsCollapsed(new Set(['youtube']), ['x', 'tiktok'])
    assert.deepEqual([...collapsedFromAll].sort(), ['tiktok', 'x', 'youtube'])

    // Partial collapsed state collapses every visible platform first.
    const collapsedFromPartial = toggleAllPlatformsCollapsed(new Set(['x', 'youtube']), ['x', 'tiktok'])
    assert.deepEqual([...collapsedFromPartial].sort(), ['tiktok', 'x', 'youtube'])

    // When all visible platforms are collapsed, toggling expands only the visible ones.
    const expandedVisible = toggleAllPlatformsCollapsed(collapsedFromPartial, ['x', 'tiktok'])
    assert.deepEqual([...expandedVisible], ['youtube'])
  })
})
