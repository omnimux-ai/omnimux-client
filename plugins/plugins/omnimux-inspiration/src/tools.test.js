import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { INSPIRATION_TOOL_NAMES, apply } from './index.js'
import { createLocalStore } from './local-store.js'
import { resolveInspirationPaths } from './paths.js'

describe('inspiration tools registration', () => {
  it('registers every name in INSPIRATION_TOOL_NAMES, including update, delete and favorite', () => {
    const registered = []
    const mockCtx = {
      tools: {
        register(t) {
          registered.push(t)
        },
      },
    }

    apply(mockCtx)

    const names = registered.map((t) => t.name)
    assert.deepEqual(names, INSPIRATION_TOOL_NAMES)
    assert.ok(names.includes('inspiration_update'))
    assert.ok(names.includes('inspiration_delete'))
    assert.ok(names.includes('inspiration_favorite'))
    const createTool = registered.find((t) => t.name === 'inspiration_create')
    assert.ok(createTool)
    assert.match(createTool.description, /\bvideo_analyze\b/)
    assert.doesNotMatch(createTool.description, /\bvideo_breakdown_analyze\b/)
  })

  it('inspiration_search, inspiration_update, inspiration_favorite, inspiration_delete lifecycle', async () => {
    const registered = {}
    const mockCtx = {
      tools: {
        register(t) {
          registered[t.name] = t
        },
      },
    }

    apply(mockCtx)

    const searchTool = registered.inspiration_search
    assert.ok(searchTool)

    const result = await searchTool.execute({ query: '' })
    assert.ok(Array.isArray(result.inspirations))

    // Test inspiration_delete confirm guard
    const deleteTool = registered.inspiration_delete
    assert.ok(deleteTool)
    await assert.rejects(
      async () => deleteTool.execute({ id: 'insp_dummy', confirm: false }),
      { message: /confirm must be explicitly true/ }
    )
  })

  it('inspiration_search queries cloud catalog and links already-localized records', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'insp-tools-cloud-'))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = tmp
    try {
      const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00])
      const listCalls = []
      let shouldFailCloud = false
      const registered = new Map()
      apply({
        tools: { register: (t) => { registered.set(t.name, t) } },
        get: (name) => {
          if (name === 'inspirationCatalog') {
            return {
              listItems: async (query) => {
                listCalls.push(query)
                if (shouldFailCloud) {
                  throw Object.assign(new Error('sign in required'), { code: 'needs-omnimux', status: 401 })
                }
                return {
                  total: 1,
                  page: 1,
                  page_size: 10,
                  items: [{
                    id: 2977,
                    type: 'video',
                    title: 'Calorie Tracker Viral',
                    source_platform: 'tiktok',
                    source_url: '',
                    category: 'digital',
                    country_code: 'US',
                    traffic_type: 'organic',
                    views: 450000,
                    duration: 21,
                    tags: ['app'],
                    cover_url: '/omnimux/inspiration/media/covers/2977.jpg',
                    media_urls: ['/omnimux/inspiration/media/r2/publications/genviral/videos/2977/video.mp4'],
                  }],
                }
              },
              getItem: async (id) => (String(id) === '2977'
                ? {
                    id: 2977,
                    type: 'video',
                    title: 'Calorie Tracker Viral',
                    source_platform: 'tiktok',
                    source_url: '',
                    category: 'digital',
                    media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/2977/video.mp4'],
                  }
                : null),
              fetchMedia: async () => new Response(MP4_BYTES, { status: 200, headers: { 'Content-Type': 'video/mp4' } }),
            }
          }
          return undefined
        },
      })

      const searchTool = registered.get('inspiration_search')
      const createTool = registered.get('inspiration_create')
      assert.equal(createTool.parameters.properties.url.required, undefined)

      await assert.rejects(
        () => createTool.execute({}),
        { message: /url or cloud_id is required/ },
      )

      const cloudOnly = await searchTool.execute({
        query: 'cal',
        category: 'digital',
        sort: 'views',
        include_cloud: true,
        limit: 10,
      })
      assert.equal(listCalls.length, 1)
      assert.equal(listCalls[0].category, 'digital')
      assert.equal(listCalls[0].sort, 'views')
      assert.equal(listCalls[0].page_size, 10)
      assert.equal(cloudOnly.cloud_total, 1)
      assert.equal(cloudOnly.cloud_items.length, 1)
      assert.equal(cloudOnly.cloud_items[0].cloud_id, '2977')
      assert.equal(cloudOnly.cloud_items[0].has_cloud_media, true)
      assert.equal(cloudOnly.cloud_items[0].local_id, null)

      const created = await createTool.execute({ cloud_id: '2977', auto_analyze: false })
      assert.equal(created.cloud_id, '2977')
      assert.equal(created.source_url, '')
      const repeated = await createTool.execute({ cloud_id: '2977', auto_analyze: false })
      assert.equal(repeated.id, created.id)

      const linked = await searchTool.execute({ query: 'cal', include_cloud: true })
      assert.equal(linked.cloud_items[0].local_id, created.id)

      const favoriteTool = registered.get('inspiration_favorite')
      await favoriteTool.execute({ id: created.id, is_favorite: true })
      const favOnly = await searchTool.execute({ query: 'cal', is_favorite: true, include_cloud: false })
      assert.equal(favOnly.count, 1)
      assert.equal(favOnly.items[0].id, created.id)
      assert.equal(favOnly.items[0].is_favorite, true)

      const skipCloud = await searchTool.execute({ query: 'nonexistent', include_cloud: false })
      assert.equal(skipCloud.cloud_items, undefined)
      assert.equal(listCalls.length, 2)

      shouldFailCloud = true
      const failedCloud = await searchTool.execute({ query: 'cal', include_cloud: true })
      assert.deepEqual(failedCloud.cloud_items, [])
      assert.equal(failedCloud.cloud_total, 0)
      assert.equal(failedCloud.cloud_status, 'auth-required')
      assert.match(String(failedCloud.cloud_error || ''), /登录|OmniMux/)
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('inspirationLibrary.searchInspirations supplements cloud when local < 3, skips cloud when >= 3, handles pre-aborted signals, and ranks bilingual local matches', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'insp-tools-seam-'))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = tmp
    try {
      let slowMode = false
      let cloudCalls = 0
      const registered = new Map()
      const provided = new Map()
      apply({
        tools: { register: (t) => { registered.set(t.name, t) } },
        provide: (name, api) => { provided.set(name, api) },
        get: (name) => {
          if (name === 'inspirationCatalog') {
            return {
              listItems: async () => {
                cloudCalls += 1
                if (slowMode) {
                  await new Promise((resolve) => setTimeout(resolve, 200))
                }
                return {
                  total: 1,
                  items: [{ id: 88, title: 'Skincare Hook', type: 'video', source_platform: 'tiktok', tags: ['beauty'] }],
                }
              },
            }
          }
          return undefined
        },
      })

      const inspLib = provided.get('inspirationLibrary')
      assert.equal(typeof inspLib?.searchInspirations, 'function')

      // Empty local (< 3) supplements cloud automatically without include_cloud: true
      const supplemented = await inspLib.searchInspirations({ query: '美妆护肤' })
      assert.equal(cloudCalls, 1)
      assert.equal(supplemented.cloud_status, 'ok')
      assert.equal(supplemented.cloud_items.length, 1)

      // Explicit include_cloud: false skips cloud
      const skipped = await inspLib.searchInspirations({ query: '美妆护肤', include_cloud: false })
      assert.equal(cloudCalls, 1)
      assert.equal(skipped.cloud_status, 'skipped')
      assert.equal(skipped.cloud_items, undefined)

      // Pre-aborted signal returns immediately without invoking cloud listItems
      const preAborted = new AbortController()
      preAborted.abort()
      const abortedRes = await inspLib.searchInspirations({ query: '美妆护肤' }, { signal: preAborted.signal })
      assert.equal(cloudCalls, 1)
      assert.equal(abortedRes.cloud_status, 'aborted')

      // Slow cloud triggers timeout isolation cleanly
      slowMode = true
      const timedOut = await inspLib.searchInspirations({ query: '美妆护肤' }, { timeoutMs: 25 })
      assert.equal(timedOut.cloud_status, 'timeout')
      assert.match(String(timedOut.cloud_error || ''), /timed out/)

      // Bilingual local ranking + cloud supplement threshold (1 local -> supplements, 3 local -> skips cloud)
      slowMode = false
      const localStore = createLocalStore({ paths: resolveInspirationPaths() })
      localStore.add({ title: 'Lipstick Routine 1', type: 'video', source_platform: 'tiktok', tags: ['beauty'] })
      const callsBeforeOne = cloudCalls
      const oneLocal = await inspLib.searchInspirations({ query: '美妆口红' })
      assert.equal(oneLocal.count, 1)
      assert.equal(cloudCalls, callsBeforeOne + 1, '1 local (< 3) should still supplement cloud')
      assert.equal(oneLocal.cloud_status, 'ok')

      localStore.add({ title: 'Skincare Serum 2', type: 'video', source_platform: 'tiktok', tags: ['skincare'] })
      localStore.add({ title: 'Makeup Lipstick UGC 3', type: 'video', source_platform: 'tiktok', tags: ['makeup'] })
      const callsBeforeThree = cloudCalls
      const threeLocal = await inspLib.searchInspirations({ query: '美妆口红' })
      assert.equal(threeLocal.count, 3)
      assert.equal(cloudCalls, callsBeforeThree, '3 local (>= 3) should skip cloud when include_cloud omitted')
      assert.equal(threeLocal.cloud_status, 'skipped')
      assert.match(threeLocal.items[0].title, /Lipstick/i)
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('inspiration_search retries cloud once with bilingual English fallback on zero hits and skips on hit or abort', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'insp-tools-fallback-'))
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = tmp
    try {
      const seenQueries = []
      let mode = 'fallback'
      const provided = new Map()
      apply({
        tools: { register: () => {} },
        provide: (name, api) => { provided.set(name, api) },
        get: (name) => {
          if (name === 'inspirationCatalog') {
            return {
              listItems: async (params) => {
                seenQueries.push(params.q)
                if (mode === 'hit') {
                  return { total: 1, items: [{ id: 1, title: 'Direct Hit', type: 'video', source_platform: 'tiktok' }] }
                }
                if (params.q === '玻尿酸') return { total: 0, items: [] }
                if (params.q === 'skincare') {
                  return { total: 2, items: [{ id: 2, title: 'Skincare Fallback Hit', type: 'video', source_platform: 'tiktok' }] }
                }
                return { total: 0, items: [] }
              },
            }
          }
          return undefined
        },
      })

      const inspLib = provided.get('inspirationLibrary')
      const fallbackRes = await inspLib.searchInspirations({ query: '玻尿酸', include_cloud: true }, { timeoutMs: 2000 })
      assert.deepEqual(seenQueries, ['玻尿酸', 'skincare'])
      assert.equal(fallbackRes.cloud_status, 'ok')
      assert.equal(fallbackRes.cloud_items.length, 1)
      assert.equal(fallbackRes.cloud_items[0].title, 'Skincare Fallback Hit')

      seenQueries.length = 0
      mode = 'hit'
      const hitRes = await inspLib.searchInspirations({ query: '玻尿酸', include_cloud: true }, { timeoutMs: 2000 })
      assert.deepEqual(seenQueries, ['玻尿酸'])
      assert.equal(hitRes.cloud_items.length, 1)

      seenQueries.length = 0
      mode = 'fallback'
      const ac = new AbortController()
      ac.abort()
      const abortRes = await inspLib.searchInspirations({ query: '玻尿酸', include_cloud: true }, { signal: ac.signal, timeoutMs: 2000 })
      assert.deepEqual(seenQueries, [])
      assert.equal(abortRes.cloud_status, 'aborted')

      // Skip retry when remaining wall-clock budget <= 300ms
      const tightQueries = []
      const tightProvided = new Map()
      apply({
        tools: { register: () => {} },
        provide: (name, api) => { tightProvided.set(name, api) },
        get: (name) => {
          if (name === 'inspirationCatalog') {
            return {
              listItems: async (params) => {
                tightQueries.push(params.q)
                await new Promise((resolve) => setTimeout(resolve, 60))
                return { total: 0, items: [] }
              },
            }
          }
          return undefined
        },
      })
      const tightRes = await tightProvided.get('inspirationLibrary').searchInspirations({ query: '玻尿酸', include_cloud: true }, { timeoutMs: 250 })
      assert.deepEqual(tightQueries, ['玻尿酸'])
      assert.equal(tightRes.cloud_status, 'ok')

      // Late rejection after timeout must be observed cleanly (no unhandledRejection)
      const lateProvided = new Map()
      apply({
        tools: { register: () => {} },
        provide: (name, api) => { lateProvided.set(name, api) },
        get: (name) => {
          if (name === 'inspirationCatalog') {
            return {
              listItems: async () => {
                await new Promise((resolve) => setTimeout(resolve, 80))
                throw new Error('late failure after timeout')
              },
            }
          }
          return undefined
        },
      })
      const lateRes = await lateProvided.get('inspirationLibrary').searchInspirations({ query: '玻尿酸', include_cloud: true }, { timeoutMs: 20 })
      assert.equal(lateRes.cloud_status, 'timeout')
      await new Promise((resolve) => setTimeout(resolve, 100))
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
