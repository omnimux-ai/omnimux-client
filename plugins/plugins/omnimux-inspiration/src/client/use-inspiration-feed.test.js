import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { getInspirationCache, invalidateInspirationCache } from './api.js'
import {
  applyCachedPage,
  buildPlatformFilterOptions,
  cacheKeyOf,
  checkCacheEarlyReturn,
  createReplicateStatusHandler,
  executeBatchDelete,
  extractLocalItemIds,
  filterOutItemsByIds,
  formatPlatformName,
  mergeFetchResult,
  removeIdsFromSet,
  resetReplicateBusy,
  shouldShowPlatformFilter,
  toggleIdInSet,
  updateItemInList,
} from './feed-helpers.js'
import { en, zh } from './locales.js'
import {
  INSPIRATION_TAB_ORDER_STORAGE_KEY,
  resolveDateRange,
  resolveDurationRange,
  resolveViewsRange,
  useInspirationFeed,
} from './use-inspiration-feed.js'

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }
}

function inspirationRows(prefix, start, count) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${start + index}`,
    title: `${prefix} ${start + index}`,
  }))
}

async function waitFor(predicate, message) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (predicate()) return
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
  assert.fail(message)
}

class TestIntersectionObserver {
  static instances = []

  constructor(callback) {
    this.callback = callback
    this.disconnected = false
    TestIntersectionObserver.instances.push(this)
  }

  observe(target) {
    this.target = target
  }

  disconnect() {
    this.disconnected = true
  }

  intersect() {
    if (!this.disconnected) {
      this.callback([{ isIntersecting: true, target: this.target }])
    }
  }
}

describe('use-inspiration-feed pure helpers', () => {
  describe('cacheKeyOf', () => {
    it('constructs standard cache key from positional arguments', () => {
      const key = cacheKeyOf('all', 'dance', 'video', 'hot', '0')
      assert.equal(key, 'insp:all:dance:video:hot:0')
    })

    it('applies defaults for missing arguments', () => {
      const key = cacheKeyOf()
      assert.equal(key, 'insp:all:::hot:0')
    })

    it('accepts options object parameter', () => {
      const key = cacheKeyOf({
        tab: 'local',
        q: 'fashion',
        type: 'image',
        sort: 'new',
        favorite: '1',
      })
      assert.equal(key, 'insp:local:fashion:image:new:1')
    })

    it('appends multidimensional filter parameters when present', () => {
      const key = cacheKeyOf({
        tab: 'all',
        country: 'US',
        category: 'beauty',
        duration_min: 15,
        duration_max: 30,
        views_min: 100000,
        traffic_type: 'ad',
        posted_after: '2026-09-01',
      })
      assert.equal(key, 'insp:all:::hot:0:c=US&cat=beauty&dmin=15&dmax=30&vmin=100000&tt=ad&pafter=2026-09-01')
    })
  })

  describe('range resolution helpers', () => {
    it('resolves duration ranges accurately', () => {
      assert.deepEqual(resolveDurationRange('0-15'), { duration_min: undefined, duration_max: 15 })
      assert.deepEqual(resolveDurationRange('15-30'), { duration_min: 15, duration_max: 30 })
      assert.deepEqual(resolveDurationRange('30-60'), { duration_min: 30, duration_max: 60 })
      assert.deepEqual(resolveDurationRange('60+'), { duration_min: 60, duration_max: undefined })
      assert.deepEqual(resolveDurationRange(''), { duration_min: undefined, duration_max: undefined })
    })

    it('resolves views ranges accurately', () => {
      assert.deepEqual(resolveViewsRange('10k+'), { views_min: 10000, views_max: undefined })
      assert.deepEqual(resolveViewsRange('1m+'), { views_min: 1000000, views_max: undefined })
      assert.deepEqual(resolveViewsRange(''), { views_min: undefined, views_max: undefined })
    })

    it('resolves date ranges accurately', () => {
      const fixedNow = Date.parse('2026-09-10T12:00:00.000Z')
      const r7 = resolveDateRange('last7', fixedNow)
      assert.equal(r7.posted_after, '2026-09-03')
      assert.equal(r7.posted_before, undefined)

      const rCustom = resolveDateRange('2026-09-03:2026-09-09')
      assert.equal(rCustom.posted_after, '2026-09-03')
      assert.equal(rCustom.posted_before, '2026-09-09')
    })
  })

  describe('applyCachedPage', () => {
    it('returns false when cached is null or undefined', () => {
      assert.equal(applyCachedPage(null, {}), false)
      assert.equal(applyCachedPage(undefined, {}), false)
      assert.equal(applyCachedPage({}, {}), false)
    })

    it('applies cached data to setters and returns true for fresh cache', () => {
      let itemsVal = null
      let hasMoreVal = null
      let phaseVal = null
      let loadingVal = null

      const cached = {
        isStale: false,
        data: {
          items: [{ id: '1', title: 'test' }],
          hasMore: true,
          phase: 'ready',
        },
      }

      const isFresh = applyCachedPage(cached, {
        setItems: (val) => { itemsVal = val },
        setHasMore: (val) => { hasMoreVal = val },
        setPhase: (val) => { phaseVal = val },
        setLoading: (val) => { loadingVal = val },
      })

      assert.equal(isFresh, true)
      assert.deepEqual(itemsVal, [{ id: '1', title: 'test' }])
      assert.equal(hasMoreVal, true)
      assert.equal(phaseVal, 'ready')
      assert.equal(loadingVal, false)
    })

    it('returns false for stale cache but still applies cached data', () => {
      let itemsVal = null
      const cached = {
        isStale: true,
        data: {
          items: [{ id: '2' }],
          hasMore: false,
          phase: 'ready',
        },
      }

      const isFresh = applyCachedPage(cached, {
        setItems: (val) => { itemsVal = val },
      })

      assert.equal(isFresh, false)
      assert.deepEqual(itemsVal, [{ id: '2' }])
    })
  })

  describe('mergeFetchResult', () => {
    it('handles first page result and resets error', () => {
      let itemsVal = null
      let pageVal = null
      let hasMoreVal = null
      let phaseVal = null
      let errorVal = 'prior-error'

      const result = {
        items: [{ id: 'a' }, { id: 'b' }],
        hasMore: true,
        phase: 'ready',
      }

      mergeFetchResult({
        isNextPage: false,
        result,
        setters: {
          setItems: (val) => { itemsVal = val },
          setPage: (val) => { pageVal = val },
          setHasMore: (val) => { hasMoreVal = val },
          setPhase: (val) => { phaseVal = val },
          setError: (val) => { errorVal = val },
        },
      })

      assert.deepEqual(itemsVal, [{ id: 'a' }, { id: 'b' }])
      assert.equal(pageVal, 1)
      assert.equal(hasMoreVal, true)
      assert.equal(phaseVal, 'ready')
      assert.equal(errorVal, null)
    })

    it('handles next page result by appending items', () => {
      let itemsUpdater = null
      let pageVal = null
      let hasMoreVal = null
      let errorVal = 'prior-error'

      const result = {
        items: [{ id: 'c' }],
        hasMore: false,
      }

      mergeFetchResult({
        isNextPage: true,
        result,
        targetPage: 3,
        setters: {
          setItems: (fn) => { itemsUpdater = fn },
          setPage: (val) => { pageVal = val },
          setHasMore: (val) => { hasMoreVal = val },
          setError: (val) => { errorVal = val },
        },
      })

      assert.equal(typeof itemsUpdater, 'function')
      assert.deepEqual(itemsUpdater([{ id: 'a' }, { id: 'b' }]), [
        { id: 'a' },
        { id: 'b' },
        { id: 'c' },
      ])
      assert.equal(pageVal, 3)
      assert.equal(hasMoreVal, false)
      assert.equal(errorVal, null)
    })
  })

  describe('selection and list helpers', () => {
    it('toggleIdInSet adds and removes ids immutably', () => {
      const s1 = new Set(['1', '2'])
      const s2 = toggleIdInSet(s1, '3')
      assert.deepEqual(Array.from(s2), ['1', '2', '3'])
      assert.deepEqual(Array.from(s1), ['1', '2'])

      const s3 = toggleIdInSet(s2, '2')
      assert.deepEqual(Array.from(s3), ['1', '3'])
    })

    it('removeIdsFromSet removes multiple ids', () => {
      const initial = new Set(['1', '2', '3', '4'])
      const next = removeIdsFromSet(initial, ['2', '4'])
      assert.deepEqual(Array.from(next), ['1', '3'])
      assert.equal(initial.size, 4)
    })

    it('filterOutItemsByIds filters items by id list', () => {
      const items = [{ id: '1' }, { id: '2' }, { id: '3' }]
      const filtered = filterOutItemsByIds(items, ['2', '3'])
      assert.deepEqual(filtered, [{ id: '1' }])
    })

    it('extractLocalItemIds returns only ids of local items', () => {
      const items = [
        { id: '1', is_local: true },
        { id: '2', is_local: false },
        { id: '3', is_local: true },
      ]
      assert.deepEqual(extractLocalItemIds(items), ['1', '3'])
    })

    it('updateItemInList replaces matched item and leaves others intact', () => {
      const items = [{ id: '1', title: 'old' }, { id: '2', title: 'keep' }]
      const updated = updateItemInList(items, { id: '1', title: 'new' })
      assert.deepEqual(updated, [{ id: '1', title: 'new' }, { id: '2', title: 'keep' }])
    })
  })

  describe('createReplicateStatusHandler', () => {
    it('sets status directly for replicating card action', () => {
      let ctaVal = null
      let flashVal = null
      const handler = createReplicateStatusHandler(
        (key) => { flashVal = key },
        (key) => { ctaVal = key },
      )

      handler('card.cta.replicating')
      assert.equal(ctaVal, 'card.cta.replicating')
      assert.equal(flashVal, null)
    })

    it('resets ctaStatus for null', () => {
      let ctaVal = 'active'
      const handler = createReplicateStatusHandler(
        () => {},
        (key) => { ctaVal = key },
      )

      handler(null)
      assert.equal(ctaVal, null)
    })

    it('flashes status for other keys', () => {
      let flashVal = null
      const handler = createReplicateStatusHandler(
        (key) => { flashVal = key },
        () => {},
      )

      handler('card.cta.copied')
      assert.equal(flashVal, 'card.cta.copied')
    })
  })

  describe('resetReplicateBusy', () => {
    it('resets busy state only when ticket matches current ref', () => {
      const ref = { current: 'ticket-1' }
      let busy = 'ticket-1'
      resetReplicateBusy(ref, (val) => { busy = val }, 'ticket-2')
      assert.equal(ref.current, 'ticket-1')
      assert.equal(busy, 'ticket-1')

      resetReplicateBusy(ref, (val) => { busy = val }, 'ticket-1')
      assert.equal(ref.current, null)
      assert.equal(busy, null)
    })
  })

  describe('checkCacheEarlyReturn', () => {
    it('sets loading true when cache is completely missing', () => {
      let loadingVal = null
      const hit = checkCacheEarlyReturn('insp:test', {
        setLoading: (v) => { loadingVal = v },
      })
      assert.equal(hit, false)
      assert.equal(loadingVal, true)
    })
  })
})

describe('executeBatchDelete authoritative receipts', () => {
  function deletionState() {
    const state = {
      items: [{ id: 'A', is_local: true }, { id: 'B', is_local: true }],
      selectedIds: new Set(['A', 'B']),
      selectedItem: { id: 'A', is_local: true },
      pendingRemove: { ids: ['A', 'B'], count: 2 },
    }
    const setters = { selectedItem: state.selectedItem }
    for (const key of ['items', 'selectedIds', 'selectedItem', 'pendingRemove']) {
      setters[`set${key[0].toUpperCase()}${key.slice(1)}`] = value => {
        state[key] = typeof value === 'function' ? value(state[key]) : value
      }
    }
    return { state, setters }
  }

  for (const response of [
    { status: 503, body: { error: '服务暂不可用，请重试' } },
    { status: 200, body: { data: { count: 2 } } },
    { status: 200, body: { data: { deleted: ['A'], count: 2 } } },
    { status: 200, body: { data: { deleted: ['A', 'outside'], count: 2 } } },
    { status: 200, body: { data: { deleted: ['A', 'A'], count: 2 } } },
  ]) {
    it(`preserves all local state for an unsuccessful or invalid receipt ${JSON.stringify(response.body)}`, async () => {
      const previousFetch = globalThis.fetch
      const { state, setters } = deletionState()
      const before = structuredClone(state)
      globalThis.fetch = async () => jsonResponse(response.status, response.body)
      try {
        await assert.rejects(executeBatchDelete(['A', 'B'], setters))
        assert.deepEqual(state, before)
      } finally {
        globalThis.fetch = previousFetch
        invalidateInspirationCache()
      }
    })
  }

  it('removes only confirmed ids and leaves remaining selection and confirmation retryable', async () => {
    const previousFetch = globalThis.fetch
    const { state, setters } = deletionState()
    globalThis.fetch = async () => jsonResponse(200, { data: { deleted: ['A'], count: 1 } })
    try {
      const result = await executeBatchDelete(['A', 'B'], setters)
      assert.deepEqual(result, { deleted: ['A'], remaining: ['B'] })
      assert.deepEqual(state.items.map(item => item.id), ['B'])
      assert.deepEqual([...state.selectedIds], ['B'])
      assert.equal(state.selectedItem, null)
      assert.deepEqual(state.pendingRemove.ids, ['B'])
      assert.equal(state.pendingRemove.count, 1)
      assert.match(state.pendingRemove.error, /重试/)
    } finally {
      globalThis.fetch = previousFetch
      invalidateInspirationCache()
    }
  })

  it('closes confirmation only when the receipt confirms every requested id', async () => {
    const previousFetch = globalThis.fetch
    const { state, setters } = deletionState()
    globalThis.fetch = async () => jsonResponse(200, { data: { deleted: ['B', 'A'], count: 2 } })
    try {
      assert.deepEqual(await executeBatchDelete(['A', 'B'], setters), { deleted: ['B', 'A'], remaining: [] })
      assert.deepEqual(state.items, [])
      assert.equal(state.selectedIds.size, 0)
      assert.equal(state.selectedItem, null)
      assert.equal(state.pendingRemove, null)
    } finally {
      globalThis.fetch = previousFetch
      invalidateInspirationCache()
    }
  })

  it('preserves rows and selections when a valid receipt confirms no deletions', async () => {
    const previousFetch = globalThis.fetch
    const { state, setters } = deletionState()
    globalThis.fetch = async () => jsonResponse(200, { data: { deleted: [], count: 0 } })
    try {
      assert.deepEqual(await executeBatchDelete(['A', 'B'], setters), { deleted: [], remaining: ['A', 'B'] })
      assert.deepEqual(state.items.map(item => item.id), ['A', 'B'])
      assert.deepEqual([...state.selectedIds], ['A', 'B'])
      assert.equal(state.selectedItem.id, 'A')
      assert.deepEqual(state.pendingRemove.ids, ['A', 'B'])
      assert.match(state.pendingRemove.error, /重试/)
    } finally {
      globalThis.fetch = previousFetch
      invalidateInspirationCache()
    }
  })
})

describe('useInspirationFeed lifecycle', () => {
  it('defaults local to newest and preserves independent manual sorting until remount', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const previous = {
      window: globalThis.window,
      document: globalThis.document,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    const requests = []
    let feed
    invalidateInspirationCache()
    globalThis.fetch = async (input) => {
      const url = new URL(String(input), dom.window.location.href)
      requests.push({ path: url.pathname, sort: url.searchParams.get('sort') })
      return jsonResponse(200, { data: { items: [], total: 0 } })
    }
    function Harness() {
      feed = useInspirationFeed({ active: true })
      return null
    }
    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => root.render(React.createElement(Harness)))
      assert.equal(feed.sort, 'hot')
      await act(async () => feed.setTab('local'))
      assert.equal(feed.sort, 'new', 'local must default to saved-time newest')
      assert.deepEqual(requests.at(-1), { path: '/omnimux/inspiration/local', sort: 'new' })
      await act(async () => feed.setSort('hot'))
      assert.equal(feed.sort, 'hot')
      await act(async () => feed.setSort('fav'))
      assert.equal(feed.sort, 'fav')
      assert.equal(requests.at(-1).sort, 'fav')
      await act(async () => feed.setTab('public'))
      assert.equal(feed.sort, 'hot', 'local choice must not leak into public')
      await act(async () => feed.setSort('new'))
      await act(async () => feed.setTab('all'))
      assert.equal(feed.sort, 'new', 'non-local tabs keep their existing shared choice')
      await act(async () => feed.setTab('local'))
      assert.equal(feed.sort, 'fav', 'non-local choice must not replace local choice')
      await act(async () => root.render(React.createElement(Harness, { key: 'fresh' })))
      assert.equal(feed.sort, 'hot')
      await act(async () => feed.setTab('local'))
      assert.equal(feed.sort, 'new', 'a fresh instance restores local default')
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      Object.assign(globalThis, previous)
    }
  })

  it('drops a leftover cloud category when leaving 全部/云端', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const previous = {
      window: globalThis.window,
      document: globalThis.document,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    const requests = []
    let feed
    invalidateInspirationCache()
    globalThis.fetch = async (input) => {
      const url = new URL(String(input), dom.window.location.href)
      requests.push({ path: url.pathname, category: url.searchParams.get('category') })
      return jsonResponse(200, { data: { items: [], total: 0 } })
    }
    function Harness() {
      feed = useInspirationFeed({ active: true })
      return null
    }
    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => root.render(React.createElement(Harness)))
      await act(async () => feed.setCategory('digital'))
      assert.equal(feed.category, 'digital')
      const beforeSwitch = requests.length
      await act(async () => feed.setTab('local'))
      assert.equal(feed.category, '', 'leaving 全部 must reset category so local is not filtered empty')
      const localCalls = requests.slice(beforeSwitch).filter((row) => row.path === '/omnimux/inspiration/local')
      assert.ok(localCalls.length > 0, 'the 本地 tab must query the local library')
      assert.equal(
        localCalls.some((row) => row.category),
        false,
        `local queries after the tab switch must not forward digital: ${JSON.stringify(localCalls)}`,
      )
      await act(async () => feed.setTab('public'))
      await act(async () => feed.setCategory('Health & Wellness'))
      assert.equal(feed.category, 'Health & Wellness')
      await act(async () => feed.setTab('rivals'))
      assert.equal(feed.category, '', 'leaving 云端 for 账号监控 must also drop the cloud category')
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      Object.assign(globalThis, previous)
    }
  })

  it('keeps appended pages, stops at the end, and resets filters to page one', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const originalWindow = globalThis.window
    const originalDocument = globalThis.document
    const originalFetch = globalThis.fetch
    const originalIntersectionObserver = globalThis.IntersectionObserver
    const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT
    const requests = []
    let feed

    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.IntersectionObserver = TestIntersectionObserver
    TestIntersectionObserver.instances = []
    invalidateInspirationCache()

    globalThis.fetch = async (input) => {
      const url = new URL(String(input), dom.window.location.href)
      const page = Number(url.searchParams.get('page'))
      const type = url.searchParams.get('type') || ''
      requests.push({ path: url.pathname, page, type })
      if (url.pathname === '/omnimux/inspiration/local') {
        return jsonResponse(200, { data: { items: [], total: 0 } })
      }
      if (url.pathname !== '/omnimux/inspiration') {
        return jsonResponse(404, { error: 'not-found' })
      }
      if (type === 'video') {
        return jsonResponse(200, {
          data: { items: inspirationRows('video', 1, 20), total: 25 },
        })
      }
      const items = page === 1
        ? inspirationRows('all', 1, 20)
        : inspirationRows('all', 21, 10)
      return jsonResponse(200, { data: { items, total: 30 } })
    }

    function Harness() {
      feed = useInspirationFeed({ active: true })
      return React.createElement('div', { ref: feed.sentinelRef })
    }

    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => {
        root.render(React.createElement(Harness))
      })
      await waitFor(() => feed?.items.length === 20 && feed?.hasMore, 'first page did not load')

      const pageOneObserver = TestIntersectionObserver.instances.find((observer) => !observer.disconnected)
      assert.ok(pageOneObserver, 'pagination sentinel should be observed after page one')
      await act(async () => {
        pageOneObserver.intersect()
      })
      await waitFor(() => feed?.items.length === 30 && !feed?.hasMore, 'second page did not append')
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      assert.equal(feed.page, 2)
      assert.deepEqual(feed.items.map((item) => item.id), inspirationRows('all', 1, 30).map((item) => item.id))
      assert.deepEqual(
        requests.filter((request) => request.path === '/omnimux/inspiration').map(({ page, type }) => ({ page, type })),
        [{ page: 1, type: '' }, { page: 2, type: '' }],
      )

      for (const observer of TestIntersectionObserver.instances) observer.intersect()
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      assert.equal(requests.filter((request) => request.path === '/omnimux/inspiration').length, 2)

      await act(async () => {
        feed.setType('video')
      })
      await waitFor(
        () => feed?.page === 1 && feed?.items[0]?.id === 'video-1',
        'filter change did not load page one',
      )
      assert.equal(feed.items.length, 20)
      assert.deepEqual(
        requests.filter((request) => request.path === '/omnimux/inspiration').at(-1),
        { path: '/omnimux/inspiration', page: 1, type: 'video' },
      )
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      globalThis.window = originalWindow
      globalThis.document = originalDocument
      globalThis.fetch = originalFetch
      globalThis.IntersectionObserver = originalIntersectionObserver
      globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
    }
  })

  /**
   * The landing contract, at the level that owns it.
   *
   * The render gate (`import-landing-render.test.js`) asserts the same thing on
   * the DOM; this one asserts the state the view is built from, which is where
   * the reported defect lived: an import used to set `selectedItem`, and that
   * single line is what opened the preview modal.
   */
  it('lands a content import on its card instead of opening a preview', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const originalWindow = globalThis.window
    const originalDocument = globalThis.document
    const originalFetch = globalThis.fetch
    const originalIntersectionObserver = globalThis.IntersectionObserver
    const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT
    const row = { id: 'local-new-1', title: 'imported', source_platform: 'tiktok', is_local: true }
    let feed

    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.IntersectionObserver = TestIntersectionObserver
    TestIntersectionObserver.instances = []
    invalidateInspirationCache()

    globalThis.fetch = async (input) => {
      const url = new URL(String(input), dom.window.location.href)
      if (url.pathname === '/omnimux/inspiration/local') {
        return jsonResponse(200, { data: { items: [{ id: 'local-old-1', title: 'old', is_local: true }], total: 1 } })
      }
      if (url.pathname === '/omnimux/inspiration') {
        return jsonResponse(200, { data: { items: [{ id: 'cloud-old-1', title: 'cloud', is_local: false }], total: 1 } })
      }
      return jsonResponse(200, { data: { items: [], total: 0 } })
    }

    function Harness() {
      feed = useInspirationFeed({ active: true })
      return React.createElement('div', { ref: feed.sentinelRef })
    }

    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => {
        root.render(React.createElement(Harness))
      })
      await waitFor(() => feed?.items.length === 1, 'first page did not load')
      assert.equal(feed.tab, 'public')
      assert.equal(feed.items[0].id, 'cloud-old-1', 'the default tab must load cloud rows')

      await act(async () => {
        feed.handleImportSuccess(row)
      })

      assert.equal(feed.selectedItem, null, 'an import must not open the preview modal')
      assert.equal(feed.landedItem?.id, 'local-new-1', 'the imported row must stay pinned for the reveal')
      assert.equal(feed.tab, 'local', 'an import from trending must land on the local library')

      // A tab that cannot show a local row has to give way to one that can.
      await act(async () => {
        feed.setTab('public')
      })
      await waitFor(() => feed?.tab === 'public', 'the tab did not change')
      await act(async () => {
        feed.handleImportSuccess({ ...row, id: 'local-new-2' })
      })
      assert.equal(feed.tab, 'local', 'an import must land the grid on a tab that can show it')
      assert.equal(feed.selectedItem, null, 'landing on a tab is still not a preview')
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      globalThis.window = originalWindow
      globalThis.document = originalDocument
      globalThis.fetch = originalFetch
      globalThis.IntersectionObserver = originalIntersectionObserver
      globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
    }
  })

  it('lands an account import on the rival tab without touching the grid', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const originalWindow = globalThis.window
    const originalDocument = globalThis.document
    const originalFetch = globalThis.fetch
    const originalIntersectionObserver = globalThis.IntersectionObserver
    const originalActEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT
    let feed

    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.IntersectionObserver = TestIntersectionObserver
    TestIntersectionObserver.instances = []
    invalidateInspirationCache()

    globalThis.fetch = async () => jsonResponse(200, { data: { items: [], total: 0 } })

    function Harness() {
      feed = useInspirationFeed({ active: true })
      return React.createElement('div', { ref: feed.sentinelRef })
    }

    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => {
        root.render(React.createElement(Harness))
      })
      await waitFor(() => feed !== undefined, 'the hook did not mount')

      await act(async () => {
        feed.handleAccountImported({ id: 'acc-1', handle: '@li9292', platform: 'x' })
      })

      assert.equal(feed.tab, 'rivals', 'an account belongs to the 对标账号 tab')
      assert.equal(feed.selectedItem, null, 'an account import must not open the preview modal')
      assert.deepEqual(feed.items, [], 'an account is not an inspiration row')
      assert.equal(feed.landedItem, null, 'an account must not be pinned into the grid')
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      globalThis.window = originalWindow
      globalThis.document = originalDocument
      globalThis.fetch = originalFetch
      globalThis.IntersectionObserver = originalIntersectionObserver
      globalThis.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment
    }
  })
})

describe('formatPlatformName', () => {
  it('labels every supported platform with canonical casing', () => {
    assert.equal(formatPlatformName('tiktok'), 'TikTok')
    assert.equal(formatPlatformName('instagram'), 'Instagram')
    assert.equal(formatPlatformName('youtube'), 'YouTube')
    assert.equal(formatPlatformName('facebook'), 'Facebook')
    assert.equal(formatPlatformName('threads'), 'Threads')
  })

  it('takes the x / twitter label from the locale table, not from a second table', () => {
    // The backend reads the same entry, so naming a platform two ways is impossible.
    assert.equal(formatPlatformName('x'), zh['platform.x'])
    assert.equal(formatPlatformName('twitter'), zh['platform.x'])
    assert.equal(zh['platform.x'], '推特 (X)')
    assert.equal(formatPlatformName('x', (key) => en[key] || key), 'Twitter (X)')
  })

  it('keeps the first-letter rule for self-registered platforms', () => {
    assert.equal(formatPlatformName('bilibili'), '哔哩哔哩')
    assert.equal(formatPlatformName('vimeo'), 'Vimeo')
    assert.equal(formatPlatformName(''), '')
    assert.equal(formatPlatformName(undefined), '')
  })

  it('prefers a locale override when one is registered', () => {
    // The `twitter` slug shares the `platform.x` locale entry with `x`.
    const translate = (key) => (key === 'platform.x' ? 'Twitter (X)' : key)

    assert.equal(formatPlatformName('x', translate), 'Twitter (X)')
    assert.equal(formatPlatformName('twitter', translate), 'Twitter (X)')
    assert.equal(formatPlatformName('facebook', translate), 'Facebook')
  })

  it('gates and builds the platform filter options', () => {
    const translate = (key) => zh[key] || key

    assert.equal(shouldShowPlatformFilter(['tiktok']), false)
    assert.equal(shouldShowPlatformFilter(['tiktok', 'x']), true)
    assert.equal(buildPlatformFilterOptions(['tiktok'], translate), null)
    assert.deepEqual(buildPlatformFilterOptions(['tiktok', 'x'], translate), [
      { value: '', label: zh['platform.all'] },
      { value: 'tiktok', label: 'TikTok' },
      { value: 'x', label: zh['platform.x'] },
    ])
  })
})

describe('useInspirationFeed request ordering (Issue #2988)', () => {
  function mountFeed(fetchImpl, extraWindow = {}) {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const previous = {
      window: globalThis.window,
      document: globalThis.document,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    Object.assign(dom.window, extraWindow)
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    invalidateInspirationCache()
    globalThis.fetch = (input, init) => fetchImpl(new URL(String(input), dom.window.location.href), init)
    const state = { feed: null }
    function Harness({ collectionId = '' }) {
      state.feed = useInspirationFeed({ active: true, collectionId })
      return null
    }
    const root = createRoot(dom.window.document.getElementById('root'))
    const cleanup = async () => {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      Object.assign(globalThis, previous)
    }
    return { state, root, Harness, cleanup }
  }

  it('keeps the local library when a slower 爆款趋势 response lands after switching to 灵感库', async () => {
    let releaseCloud
    const cloudGate = new Promise((resolve) => { releaseCloud = resolve })
    const { state, root, Harness, cleanup } = mountFeed(async (url) => {
      if (url.pathname === '/omnimux/inspiration/local') {
        return jsonResponse(200, { data: { items: inspirationRows('local', 1, 3), total: 3 } })
      }
      await cloudGate
      return jsonResponse(200, { data: { items: inspirationRows('cloud', 1, 20), total: 40 } })
    })
    try {
      await act(async () => root.render(React.createElement(Harness)))
      assert.equal(state.feed.tab, 'public')
      await act(async () => state.feed.setTab('local'))
      await waitFor(() => state.feed.items[0]?.id === 'local-1', 'local rows should render first')
      await act(async () => {
        releaseCloud()
        await new Promise((resolve) => setTimeout(resolve, 20))
      })
      assert.equal(state.feed.tab, 'local')
      assert.deepEqual(
        state.feed.items.map((row) => row.id),
        ['local-1', 'local-2', 'local-3'],
        'a stale 爆款趋势 response must not overwrite 灵感库',
      )
      assert.equal(state.feed.hasMore, false, 'stale response must not leak its hasMore either')
    } finally {
      await cleanup()
    }
  })

  it('never presents the previous scope as members while opening or returning fails', async () => {
    let releaseCollection
    let releaseRoot
    let failRoot = false
    let collectionReady = false
    const collectionGate = new Promise(resolve => { releaseCollection = resolve })
    const rootGate = new Promise(resolve => { releaseRoot = resolve })
    const { state, root, Harness, cleanup } = mountFeed(async url => {
      if (url.pathname !== '/omnimux/inspiration/local') return jsonResponse(200, { data: { items: [], total: 0 } })
      if (url.searchParams.get('collection_id')) {
        if (!collectionReady) {
          await collectionGate
          return jsonResponse(503, { error: 'collection unavailable' })
        }
        return jsonResponse(200, { data: { items: [{ id: 'member-B' }], total: 1, collection: { id: 'C' } } })
      }
      if (failRoot) {
        await rootGate
        return jsonResponse(503, { error: 'root unavailable' })
      }
      return jsonResponse(200, { data: { items: [{ id: 'independent-A' }], total: 1, collections: [{ id: 'C' }] } })
    })
    try {
      await act(async () => root.render(React.createElement(Harness)))
      await act(async () => state.feed.setTab('local'))
      await waitFor(() => state.feed.items[0]?.id === 'independent-A', 'root rows should load')
      await act(async () => root.render(React.createElement(Harness, { collectionId: 'C' })))
      assert.deepEqual(state.feed.items, [], 'root rows must disappear as soon as the collection opens')
      assert.deepEqual(state.feed.collectionData.collections, [], 'root collection cards must not survive into member scope')
      assert.equal(state.feed.hasMore, false)
      assert.equal(state.feed.loading, true)
      await act(async () => releaseCollection())
      await waitFor(() => !state.feed.loading, 'collection failure should settle')
      assert.deepEqual(state.feed.items, [])
      assert.equal(state.feed.error, 'collection unavailable')
      assert.equal(state.feed.phase, 'ready', 'the failed scope must leave its loading phase')

      collectionReady = true
      await act(async () => state.feed.loadData())
      assert.equal(state.feed.items[0]?.id, 'member-B', 'retry should load members normally')
      failRoot = true
      invalidateInspirationCache()
      await act(async () => root.render(React.createElement(Harness)))
      assert.deepEqual(state.feed.items, [], 'members must disappear as soon as the user returns to root')
      assert.equal(state.feed.collectionData.collection, null)
      assert.equal(state.feed.loading, true)
      await act(async () => releaseRoot())
      await waitFor(() => !state.feed.loading, 'root failure should settle')
      assert.deepEqual(state.feed.items, [])
      assert.equal(state.feed.error, 'root unavailable')
    } finally {
      releaseCollection()
      releaseRoot()
      await cleanup()
    }
  })

  it('keeps failed member deletion selected with feedback and refreshes metadata only after a successful retry', async () => {
    let attempts = 0
    let memberReads = 0
    let deleted = false
    const { state, root, Harness, cleanup } = mountFeed(async url => {
      if (url.pathname.endsWith('/batch-delete')) {
        attempts += 1
        if (attempts === 1) return jsonResponse(503, { error: '删除服务暂不可用，请重试' })
        deleted = true
        return jsonResponse(200, { data: { deleted: ['member-A'], count: 1 } })
      }
      if (url.pathname !== '/omnimux/inspiration/local') return jsonResponse(200, { data: { items: [], total: 0 } })
      memberReads += 1
      const items = deleted ? [{ id: 'member-B' }] : [{ id: 'member-A' }, { id: 'member-B' }]
      return jsonResponse(200, { data: { items, total: items.length, collection: { id: 'C', item_count: items.length, preview_items: items } } })
    })
    try {
      await act(async () => root.render(React.createElement(Harness, { collectionId: 'C' })))
      await act(async () => state.feed.setTab('local'))
      await waitFor(() => state.feed.items.length === 2, 'collection members should load')
      await act(async () => {
        state.feed.setSelectedItem(state.feed.items[0])
        state.feed.toggleSelect(state.feed.items[0])
        state.feed.toggleSelect(state.feed.items[1])
        state.feed.setPendingRemove({ ids: ['member-A'], count: 1 })
      })
      await act(async () => state.feed.handleConfirmBatchRemove())
      assert.deepEqual(state.feed.items.map(item => item.id), ['member-A', 'member-B'])
      assert.deepEqual([...state.feed.selectedIds], ['member-A', 'member-B'])
      assert.equal(state.feed.selectedItem?.id, 'member-A')
      assert.deepEqual(state.feed.pendingRemove.ids, ['member-A'])
      assert.match(state.feed.pendingRemove.error, /删除服务暂不可用/)
      assert.equal(memberReads, 1, 'failed deletion must not run a successful-removal refresh')
      assert.equal(state.feed.removing, false)
      await act(async () => state.feed.handleConfirmBatchRemove())
      assert.equal(attempts, 2)
      assert.equal(memberReads, 2)
      assert.deepEqual(state.feed.items.map(item => item.id), ['member-B'])
      assert.deepEqual([...state.feed.selectedIds], ['member-B'])
      assert.equal(state.feed.selectedItem, null)
      assert.equal(state.feed.pendingRemove, null)
      assert.deepEqual(state.feed.collectionData.collection.preview_items.map(item => item.id), ['member-B'])
    } finally {
      await cleanup()
    }
  })

  it('keeps unconfirmed members retryable after partial deletion and refreshes only authoritative membership', async () => {
    let attempts = 0
    let memberReads = 0
    let remaining = ['member-A', 'member-B']
    const { state, root, Harness, cleanup } = mountFeed(async (url, init) => {
      if (url.pathname.endsWith('/batch-delete')) {
        attempts += 1
        assert.deepEqual(JSON.parse(init.body).ids, attempts === 1 ? ['member-A', 'member-B'] : ['member-B'])
        const deleted = attempts === 1 ? ['member-A'] : ['member-B']
        remaining = remaining.filter(id => !deleted.includes(id))
        return jsonResponse(200, { data: { deleted, count: deleted.length } })
      }
      if (url.pathname !== '/omnimux/inspiration/local') return jsonResponse(200, { data: { items: [], total: 0 } })
      memberReads += 1
      const items = remaining.map(id => ({ id }))
      return jsonResponse(200, { data: { items, total: items.length, collection: { id: 'C', item_count: items.length, preview_items: items } } })
    })
    try {
      await act(async () => root.render(React.createElement(Harness, { collectionId: 'C' })))
      await act(async () => state.feed.setTab('local'))
      await waitFor(() => state.feed.items.length === 2, 'collection members should load')
      await act(async () => {
        state.feed.toggleSelect(state.feed.items[0])
        state.feed.toggleSelect(state.feed.items[1])
        state.feed.setPendingRemove({ ids: ['member-A', 'member-B'], count: 2 })
      })
      await act(async () => state.feed.handleConfirmBatchRemove())
      assert.deepEqual(state.feed.items.map(item => item.id), ['member-B'])
      assert.deepEqual([...state.feed.selectedIds], ['member-B'])
      assert.deepEqual(state.feed.pendingRemove.ids, ['member-B'])
      assert.match(state.feed.pendingRemove.error, /重试/)
      assert.equal(state.feed.collectionData.collection.item_count, 1)
      assert.equal(memberReads, 2)
      await act(async () => state.feed.handleConfirmBatchRemove())
      assert.equal(attempts, 2)
      assert.equal(memberReads, 3)
      assert.deepEqual(state.feed.items, [])
      assert.equal(state.feed.selectedIds.size, 0)
      assert.equal(state.feed.pendingRemove, null)
      assert.equal(state.feed.collectionData.collection.item_count, 0)
    } finally {
      await cleanup()
    }
  })

  for (const returnToRoot of [false, true]) {
    it(`refreshes authoritative collection previews after member deletion${returnToRoot ? ' while returning to root' : ''}`, async () => {
      let deleted = false
      let releaseDelete
      let deletionStarted = false
      let memberReads = 0
      let rootReads = 0
      const deletionGate = new Promise(resolve => { releaseDelete = resolve })
      const collection = () => ({
        id: 'C',
        title: 'Saved ideas',
        item_count: deleted ? 1 : 2,
        preview_items: deleted ? [{ id: 'member-B' }] : [{ id: 'member-A' }, { id: 'member-B' }],
      })
      const { state, root, Harness, cleanup } = mountFeed(async (url, init) => {
        if (url.pathname.endsWith('/batch-delete')) {
          assert.equal(init.method, 'POST')
          assert.deepEqual(JSON.parse(init.body), { ids: ['member-A'] })
          deletionStarted = true
          await deletionGate
          deleted = true
          return jsonResponse(200, { data: { deleted: ['member-A'], count: 1 } })
        }
        if (url.pathname !== '/omnimux/inspiration/local') return jsonResponse(200, { data: { items: [], total: 0 } })
        if (url.searchParams.get('collection_id')) {
          memberReads += 1
          const items = collection().preview_items
          return jsonResponse(200, { data: { items, total: items.length, collection: collection() } })
        }
        rootReads += 1
        return jsonResponse(200, { data: { items: [], total: 0, collections: [collection()] } })
      })
      let removal
      try {
        await act(async () => root.render(React.createElement(Harness, { collectionId: 'C' })))
        await act(async () => state.feed.setTab('local'))
        await waitFor(() => state.feed.items.length === 2, 'collection members should load')
        await act(async () => state.feed.setPendingRemove({ ids: ['member-A'], count: 1 }))
        await act(async () => { removal = state.feed.handleConfirmBatchRemove() })
        assert.equal(deletionStarted, true)
        if (returnToRoot) {
          await act(async () => root.render(React.createElement(Harness)))
          await waitFor(() => state.feed.collectionData.collections.length === 1, 'root should load while deletion is pending')
          assert.equal(state.feed.collectionData.collections[0].item_count, 2)
        }
        await act(async () => {
          releaseDelete()
          await removal
        })
        const authoritative = returnToRoot ? state.feed.collectionData.collections[0] : state.feed.collectionData.collection
        assert.equal(authoritative.item_count, 1, 'collection metadata must reflect server reference cleanup')
        assert.deepEqual(authoritative.preview_items.map(item => item.id), ['member-B'])
        assert.equal(memberReads, returnToRoot ? 1 : 2, 'a completed deletion must not reopen an old member scope')
        assert.equal(rootReads, returnToRoot ? 2 : 0, 'refresh must target the currently displayed scope')
        assert.deepEqual(state.feed.items.map(item => item.id), returnToRoot ? [] : ['member-B'])
      } finally {
        releaseDelete()
        await removal
        await cleanup()
      }
    })
  }
})

describe('useInspirationFeed request deduplication (Issue #2988)', () => {
  it('sends one first-page request per filter state even when auth readiness fires', async () => {
    const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
    const previous = {
      window: globalThis.window,
      document: globalThis.document,
      fetch: globalThis.fetch,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    // Auth ready on mount is exactly what the app does: the effect must not
    // fire a second copy of the same first-page load.
    dom.window.__omnimuxAuth = { ensureLogin: () => {} }
    Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true })
    const requests = []
    let feed
    invalidateInspirationCache()
    globalThis.fetch = async (input) => {
      const url = new URL(String(input), dom.window.location.href)
      requests.push({ path: url.pathname, page: url.searchParams.get('page') })
      return jsonResponse(200, { data: { items: [], total: 0 } })
    }
    function Harness() {
      feed = useInspirationFeed({ active: true })
      return null
    }
    const root = createRoot(dom.window.document.getElementById('root'))
    try {
      await act(async () => root.render(React.createElement(Harness)))
      const publicCalls = requests.filter((row) => row.path === '/omnimux/inspiration' && row.page === '1')
      assert.equal(publicCalls.length, 1, `initial mount must load 爆款趋势 once, got ${publicCalls.length}`)
      await act(async () => feed.setTab('local'))
      const localCalls = requests.filter((row) => row.path === '/omnimux/inspiration/local' && row.page === '1')
      assert.equal(localCalls.length, 1, `switching to 灵感库 must load once, got ${localCalls.length}`)
    } finally {
      await act(async () => root.unmount())
      invalidateInspirationCache()
      dom.window.close()
      Object.assign(globalThis, previous)
    }
  })
})

describe('executeFeedLoad cache-hit cleanup (Issue #2988 review)', () => {
  it('clears loadingMore when a fresh cached first page supersedes a pending next page', async () => {
    const { executeFeedLoad: run } = await import('./feed-helpers.js')
    const { setInspirationCache } = await import('./api.js')
    invalidateInspirationCache()
    setInspirationCache(
      cacheKeyOf({ tab: 'local', q: '', type: '', sort: 'new', favorite: '0' }),
      { items: [{ id: 'cached-1' }], hasMore: false, phase: 'ready' },
    )
    assert.equal(cacheKeyOf({ tab: 'local', q: '', type: '', sort: 'new', favorite: '0' }), 'insp:local:::new:0')
    const state = { loadingMore: true, items: null }
    await run(
      { isNextPage: false, tab: 'local', q: '', type: '', sort: 'new', favorite: '0', page: 2, hasExistingItems: true },
      {
        setItems: (v) => { state.items = v },
        setPage: () => {},
        setHasMore: () => {},
        setPhase: () => {},
        setError: () => {},
        setLoading: () => {},
        setLoadingMore: (v) => { state.loadingMore = v },
        setPlatforms: () => {},
      },
      { isCurrent: () => true },
    )
    invalidateInspirationCache()
    assert.deepEqual(state.items, [{ id: 'cached-1' }], 'the cached page paints')
    assert.equal(state.loadingMore, false, 'a superseded next-page spinner must not stay on')
  })
})


describe('executeFeedLoad loaded-range refresh', () => {
  it('discards a staged refresh when a newer filter request supersedes it', async () => {
    const { executeFeedLoad: run } = await import('./feed-helpers.js')
    const previousFetch = globalThis.fetch
    invalidateInspirationCache()
    let releasePageTwo
    let pageTwoRequested = false
    let current = true
    const gate = new Promise((resolve) => { releasePageTwo = resolve })
    const writes = []
    globalThis.fetch = async (input) => {
      const page = Number(new URL(String(input), 'http://localhost').searchParams.get('page'))
      if (page === 2) { pageTwoRequested = true; await gate }
      return jsonResponse(200, { data: { items: inspirationRows('refreshed', (page - 1) * 20 + 1, 20), total: 60 } })
    }
    const setters = Object.fromEntries(['Items', 'Page', 'HasMore', 'Phase', 'Error', 'Loading', 'LoadingMore', 'Platforms'].map((key) => [`set${key}`, (value) => writes.push([key, value])]))
    try {
      const pending = run(
        { isNextPage: false, tab: 'local', sort: 'new', page: 2, refreshThroughPage: 2, hasExistingItems: true },
        setters,
        { isCurrent: () => current },
      )
      await waitFor(() => pageTwoRequested, 'the second loaded page must be refreshed')
      assert.deepEqual(writes, [], 'page one must stay staged while page two is loading')
      current = false
      releasePageTwo()
      await pending
      assert.deepEqual(writes, [], 'a superseded refresh must not overwrite any state owned by the new filter')
    } finally {
      globalThis.fetch = previousFetch
      invalidateInspirationCache()
    }
  })
})

describe('executeFeedLoad invalidated cache ordering', () => {
  for (const refresh of [false, true]) {
    it(`does not refill invalidated cache from an older ${refresh ? 'loaded-range refresh' : 'first-page request'}`, async () => {
      const { executeFeedLoad: run } = await import('./feed-helpers.js')
      const previousFetch = globalThis.fetch
      invalidateInspirationCache()
      let releaseOld
      let requests = 0
      let current = true
      const oldGate = new Promise(resolve => { releaseOld = resolve })
      const state = {}
      const setters = Object.fromEntries(['Items', 'Page', 'HasMore', 'Phase', 'Error', 'Loading', 'LoadingMore', 'Platforms', 'CollectionData'].map(key => [`set${key}`, value => { state[key] = value }]))
      const params = { isNextPage: false, tab: 'local', sort: 'new', page: 1, hasExistingItems: false }
      globalThis.fetch = async () => {
        requests += 1
        if (requests === 1) {
          await oldGate
          return jsonResponse(200, { data: { items: [{ id: 'old-independent-A' }], total: 1, collections: [] } })
        }
        return jsonResponse(200, { data: { items: [], total: 0, collections: [{ id: 'created-C' }] } })
      }
      try {
        const oldLoad = run({ ...params, refreshThroughPage: refresh ? 1 : undefined }, setters, { isCurrent: () => current })
        await waitFor(() => requests === 1, 'old request should start')
        invalidateInspirationCache()
        current = false
        await run(params, setters)
        assert.equal(state.CollectionData.collections[0]?.id, 'created-C')
        releaseOld()
        await oldLoad
        const cached = getInspirationCache(cacheKeyOf(params))
        assert.deepEqual(cached.data.items, [], 'an invalidated response cannot restore the old independent row')
        assert.equal(cached.data.collections[0]?.id, 'created-C')
        await run(params, setters)
        assert.equal(requests, 2, 'returning to root should use the latest successful cache')
        assert.deepEqual(state.Items, [])
        assert.equal(state.CollectionData.collections[0]?.id, 'created-C')
      } finally {
        releaseOld()
        globalThis.fetch = previousFetch
        invalidateInspirationCache()
      }
    })
  }

  it('still warms the original scope cache after a navigation supersedes its request', async () => {
    const { executeFeedLoad: run } = await import('./feed-helpers.js')
    const previousFetch = globalThis.fetch
    invalidateInspirationCache()
    let releaseOld
    let current = true
    let requests = 0
    const gate = new Promise(resolve => { releaseOld = resolve })
    const writes = []
    const setters = Object.fromEntries(['Items', 'Page', 'HasMore', 'Phase', 'Error', 'Loading', 'LoadingMore', 'Platforms', 'CollectionData'].map(key => [`set${key}`, value => writes.push([key, value])]))
    const params = { isNextPage: false, tab: 'local', sort: 'new', collection_id: 'C', page: 1, hasExistingItems: false }
    globalThis.fetch = async () => {
      requests += 1
      await gate
      return jsonResponse(200, { data: { items: [{ id: 'member-B' }], total: 1, collection: { id: 'C' } } })
    }
    try {
      const pending = run(params, setters, { isCurrent: () => current })
      await waitFor(() => requests === 1, 'request should start')
      writes.length = 0
      current = false
      releaseOld()
      await pending
      assert.deepEqual(writes, [], 'navigation must still suppress all superseded state writes')
      assert.equal(getInspirationCache(cacheKeyOf(params)).data.items[0]?.id, 'member-B')
      await run(params, setters)
      assert.equal(requests, 1, 'a superseded response in the same cache generation remains useful on return')
    } finally {
      releaseOld()
      globalThis.fetch = previousFetch
      invalidateInspirationCache()
    }
  })
})

describe('useInspirationFeed persisted tab order default', () => {
  it('defaults to the first saved tab on mount and falls back to public when storage is empty', async () => {
    const runMount = async (storedOrder) => {
      const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost/' })
      if (storedOrder !== null) {
        dom.window.localStorage.setItem(INSPIRATION_TAB_ORDER_STORAGE_KEY, JSON.stringify(storedOrder))
      }
      const previous = {
        window: globalThis.window,
        document: globalThis.document,
        localStorage: globalThis.localStorage,
        fetch: globalThis.fetch,
        IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
      }
      dom.window.__omnimuxAuth = { ensureLogin: () => {} }
      Object.assign(globalThis, {
        window: dom.window,
        document: dom.window.document,
        localStorage: dom.window.localStorage,
        IS_REACT_ACT_ENVIRONMENT: true,
      })
      invalidateInspirationCache()
      globalThis.fetch = async () => jsonResponse(200, { data: { items: [], total: 0 } })
      let feed
      function Harness() {
        feed = useInspirationFeed({ active: true })
        return null
      }
      const root = createRoot(dom.window.document.getElementById('root'))
      try {
        await act(async () => root.render(React.createElement(Harness)))
        return feed.tab
      } finally {
        await act(async () => root.unmount())
        invalidateInspirationCache()
        dom.window.close()
        Object.assign(globalThis, previous)
      }
    }

    assert.equal(await runMount(null), 'public')
    assert.equal(await runMount(['local', 'public', 'rivals']), 'local')
  })
})
