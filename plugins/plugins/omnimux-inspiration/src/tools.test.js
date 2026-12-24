import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { INSPIRATION_TOOL_NAMES, apply } from './index.js'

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
      assert.match(String(failedCloud.cloud_error || ''), /登录|OmniMux/)
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
