import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  analysisInputFingerprint,
  analysisMediaItems,
} from './analysis-input.js'
import { pickVideoSrc } from './client/api.js'
import { detectPostVariant, getPostMedia, getTargetAnalysis } from './client/post-detail.js'
import { hasCompletedAnalysis } from './client/save-recipe.js'
import { createLocalStore } from './local-store.js'
import { createLocalInspirationDispatcher } from './http-routes.js'
import { createInspirationCatalogApi } from '../../omnimux/src/official/inspiration.js'

const FIVE_D_CLOUD_ANALYSIS = {
  creator: { name: 'bigmommylaya', handle: 'bigmommylaya' },
  hook_highlight: '前 2 秒反差表情与屏中屏大字吸睛',
  target_goal: '带动 AI Town 角色扮演功能曝光与评论转化',
  narrative_strategy: '0-3s 惊讶钩子 → 4-7s 画面聚焦 → 8-10s 行动呼应',
  visual_breakdown: '9:16 车内竖屏近景特写，冷白自然光',
  replication_action: '替换手机屏幕演示并保留情绪特写节奏',
}

const METADATA_ONLY_ANALYSIS = {
  creator: { name: 'bigmommylaya', handle: 'bigmommylaya' },
  tiktok_video_id: '7577016362824969999',
  embed_player_url: 'https://www.tiktok.com/player/v1/7577016362824969999',
}

const VALID_VIDEO_KEY_INPUTS = [
  {
    raw: '/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4',
    expected: '/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4',
  },
  {
    raw: '/api/inspiration/v1/media/r2/publications/genviral/videos/sample/video.mp4',
    expected: '/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4',
  },
  {
    raw: 'r2/publications/genviral/videos/sample/video.mp4',
    expected: '/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4',
  },
  {
    raw: 'https://cdn.example.com/videos/clip.mp4',
    expected: 'https://cdn.example.com/videos/clip.mp4',
  },
]

const REJECTED_VIDEO_KEY_INPUTS = [
  '/omnimux/inspiration/media/a.jpg',
  'r2/slides/cover.PNG?w=320',
  'https://cdn.example.com/frame.webp',
  '/omnimux/inspiration/media/../secret.mp4',
  '/omnimux/inspiration/media/%2e%2e/secret.mp4',
  '/etc/passwd',
  'javascript:alert(1)',
  'file:///tmp/video.mp4',
  'videos/bad\\path.mp4',
  'videos/bad\nline.mp4',
]

const tempDirs = []
function makeTempPaths() {
  const dir = mkdtempSync(join(tmpdir(), 'omnimux-cloud-video-analysis-'))
  tempDirs.push(dir)
  return {
    dir,
    libraryFile: join(dir, 'library.json'),
    mediaDir: join(dir, 'media'),
    coversDir: join(dir, 'media', 'covers'),
    videosDir: join(dir, 'media', 'videos'),
    imagesDir: join(dir, 'media', 'images'),
  }
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('cloud video media_keys resolution and safety boundaries', () => {
  it('resolves valid cloud video media_keys across analysisMediaItems, pickVideoSrc, and getPostMedia with deduplication', () => {
    for (const { raw, expected } of VALID_VIDEO_KEY_INPUTS) {
      const row = { id: '2977', is_local: false, type: 'video', media_keys: [raw, raw] }
      assert.deepEqual(analysisMediaItems(row), [{ type: 'video', url: expected }])
      assert.equal(pickVideoSrc(row), expected)
      const media = getPostMedia(row)
      assert.deepEqual(
        media.map(({ index, type, url, label }) => ({ index, type, url, label })),
        [{ index: 0, type: 'video', url: expected, label: '视频 1' }],
      )
    }
  })

  it('rejects image extensions, traversal segments, arbitrary root paths, and unsafe schemes in video media_keys', () => {
    for (const unsafe of REJECTED_VIDEO_KEY_INPUTS) {
      const row = { id: 'bad', is_local: false, type: 'video', media_keys: [unsafe] }
      assert.deepEqual(analysisMediaItems(row), [], `analysisMediaItems must reject ${unsafe}`)
      assert.equal(pickVideoSrc(row), '', `pickVideoSrc must reject ${unsafe}`)
      assert.deepEqual(getPostMedia(row), [], `getPostMedia must reject ${unsafe}`)
    }
  })

  it('keeps image carousel media_keys and local_paths.video boundaries intact', () => {
    const carousel = {
      type: 'image',
      content_shape: 'gallery',
      media_keys: ['/omnimux/inspiration/media/r2/slides/1.jpg', '/omnimux/inspiration/media/r2/slides/2.jpg'],
    }
    assert.deepEqual(analysisMediaItems(carousel), [
      { type: 'image', url: '/omnimux/inspiration/media/r2/slides/1.jpg' },
      { type: 'image', url: '/omnimux/inspiration/media/r2/slides/2.jpg' },
    ])
    assert.equal(pickVideoSrc(carousel), '')
    assert.equal(pickVideoSrc({ type: 'video', local_paths: { video: '/tmp/local.mp4' } }), '')
  })
})

describe('built-in cloud analysis scope resolution and metadata guard', () => {
  it('binds built-in five-dimension breakdown to media:0 for cloud videos carrying media_keys and isolates post scope', () => {
    const row = {
      id: '2977',
      is_local: false,
      type: 'video',
      media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4'],
      analysis: FIVE_D_CLOUD_ANALYSIS,
    }
    assert.equal(hasCompletedAnalysis(row), true)
    assert.equal(getTargetAnalysis(row, { scope: 'post' }), null)
    const mediaRecord = getTargetAnalysis(row, { scope: 'media', media_index: 0 })
    assert.equal(mediaRecord?.status, 'legacy')
    assert.equal(mediaRecord?.source, 'cloud_catalog')
    assert.equal(mediaRecord?.result?.hook_highlight, FIVE_D_CLOUD_ANALYSIS.hook_highlight)
  })

  it('binds built-in cloud breakdown to post scope when no direct video media exists (embed-only videos and carousels)', () => {
    const embedVideo = {
      id: '217',
      is_local: false,
      type: 'video',
      media_keys: [],
      source_url: 'https://www.tiktok.com/@eldrej/video/7577016362824961302',
      analysis: { ...FIVE_D_CLOUD_ANALYSIS, embed_player_url: 'https://www.tiktok.com/player/v1/7577016362824961302' },
    }
    const carousel = {
      id: '2789',
      is_local: false,
      type: 'image',
      content_shape: 'gallery',
      media_keys: ['/omnimux/inspiration/media/r2/slides/1.jpg', '/omnimux/inspiration/media/r2/slides/2.jpg'],
      analysis: FIVE_D_CLOUD_ANALYSIS,
    }

    for (const item of [embedVideo, carousel]) {
      assert.equal(hasCompletedAnalysis(item), true)
      const postRecord = getTargetAnalysis(item, { scope: 'post' })
      assert.equal(postRecord?.status, 'legacy')
      assert.equal(postRecord?.source, 'cloud_catalog')
      assert.equal(postRecord?.result?.visual_breakdown, FIVE_D_CLOUD_ANALYSIS.visual_breakdown)
      assert.equal(getTargetAnalysis(item, { scope: 'media', media_index: 0 }), null)
    }
  })

  it('treats metadata-only analysis objects as empty so no blank breakdown or false analyzed badge appears', () => {
    for (const payload of [METADATA_ONLY_ANALYSIS, { hook_highlight: '   ', creator: { name: 'a' } }, {}, null]) {
      const row = {
        id: '3100',
        is_local: false,
        type: 'video',
        media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4'],
        analysis: payload,
      }
      assert.equal(hasCompletedAnalysis(row), false)
      assert.equal(getTargetAnalysis(row, { scope: 'media', media_index: 0 }), null)
      assert.equal(getTargetAnalysis(row, { scope: 'post' }), null)
    }
  })

  it('prefers live local analysis_results over built-in cloud analysis when both exist', () => {
    const baseRow = {
      id: 'insp_1',
      is_local: true,
      type: 'video',
      title: '标题',
      content: '正文',
      media_items: [{ type: 'video', url: '/omnimux/inspiration/local/media/videos/v.mp4' }],
      deconstruction: { ...FIVE_D_CLOUD_ANALYSIS, source: 'cloud_catalog' },
    }
    const target = { scope: 'media', media_index: 0, directions: ['content', 'expression', 'creative'] }
    const fingerprint = analysisInputFingerprint(baseRow, target)
    const liveEntry = {
      scope: 'media',
      media_index: 0,
      directions: ['content', 'expression', 'creative'],
      status: 'done',
      source: 'live',
      model: 'gemini-test',
      input_fingerprint: fingerprint,
      result: { summary: '本地最新实时拆解' },
      error: null,
    }
    const matched = getTargetAnalysis({ ...baseRow, analysis_results: { 'media:0': liveEntry } }, { scope: 'media', media_index: 0 })
    assert.equal(matched?.status, 'done')
    assert.equal(matched?.source, 'live')
    assert.equal(matched?.result?.summary, '本地最新实时拆解')
    const mismatch = getTargetAnalysis({ ...baseRow, analysis_results: { 'media:0': { ...liveEntry, input_fingerprint: 'stale' } } }, { scope: 'media', media_index: 0 })
    assert.equal(mismatch?.status, 'stale')
  })
})

describe('localizeFromCloudCatalog built-in breakdown inheritance', () => {
  it('persists renderable cloud analysis as deconstruction with cloud_catalog source without forging live analysis_results', async () => {
    const paths = makeTempPaths()
    const store = createLocalStore({ paths })
    const fakeMp4 = Buffer.from('00000018667479706d703432', 'hex')
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

    const catalog = createInspirationCatalogApi({
      client: {
        withPat: async () => ({
          success: true,
          data: {
            item: {
              id: '2977',
              type: 'video',
              title: 'AI Town 角色扮演',
              content: 'You can literally rol3play ANYTHING',
              source_platform: 'tiktok',
              source_url: 'https://www.tiktok.com/@bigmommylaya/video/7577016362824961111',
              cover_key: '/api/inspiration/v1/media/inspiration-covers/2977',
              media_keys: ['/api/inspiration/v1/media/r2/publications/genviral/videos/sample/video.mp4'],
              analysis: FIVE_D_CLOUD_ANALYSIS,
            },
          },
        }),
        withPatRaw: async (path) => {
          const isCover = String(path).includes('cover')
          return new Response(isCover ? fakeJpg : fakeMp4, {
            status: 200,
            headers: { 'Content-Type': isCover ? 'image/jpeg' : 'video/mp4' },
          })
        },
      },
    })

    const dispatcher = createLocalInspirationDispatcher({
      localStore: store,
      inspirationCatalog: () => catalog,
    })

    const res = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: {
        url: 'https://www.tiktok.com/@bigmommylaya/video/7577016362824961111',
        cloud_id: '2977',
        auto_analyze: false,
        return_existing: true,
      },
    })

    assert.equal(res.status, 200)
    const saved = res.body?.data
    assert.ok(saved?.id)
    assert.equal(saved.deconstruction?.source, 'cloud_catalog')
    assert.equal(saved.deconstruction?.hook_highlight, FIVE_D_CLOUD_ANALYSIS.hook_highlight)
    assert.equal(saved.deconstruction?.replication_action, FIVE_D_CLOUD_ANALYSIS.replication_action)
    assert.deepEqual(saved.analysis_results, {})
    assert.equal(readdirSync(paths.videosDir).length, 1)
  })

  it('does not persist metadata-only analysis as deconstruction when localizing', async () => {
    const paths = makeTempPaths()
    const store = createLocalStore({ paths })
    const fakeMp4 = Buffer.from('00000018667479706d703432', 'hex')
    const catalog = createInspirationCatalogApi({
      client: {
        withPat: async () => ({
          success: true,
          data: {
            item: {
              id: '3100',
              type: 'video',
              title: 'Metadata only video',
              content: 'Caption',
              source_platform: 'tiktok',
              source_url: 'https://www.tiktok.com/@creator/video/7577016362824962222',
              media_keys: ['/api/inspiration/v1/media/r2/publications/genviral/videos/sample/video.mp4'],
              analysis: METADATA_ONLY_ANALYSIS,
            },
          },
        }),
        withPatRaw: async () => new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } }),
      },
    })

    const dispatcher = createLocalInspirationDispatcher({
      localStore: store,
      inspirationCatalog: () => catalog,
    })
    const res = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: {
        url: 'https://www.tiktok.com/@creator/video/7577016362824962222',
        cloud_id: '3100',
        auto_analyze: false,
        return_existing: true,
      },
    })
    assert.equal(res.status, 200)
    assert.equal(res.body?.data?.deconstruction, null)
  })

  it('hardens media_keys path normalization and preserves cloud_catalog source for string analyses', async () => {
    for (const unsafe of [
      '/api/inspiration/v1/media/',
      '/omnimux/inspiration/media/',
      '/omnimux/inspiration/media//etc/passwd',
      '/omnimux/inspiration/media/%2e%2e%2fsecret.mp4',
      'https://cdn.example.com/%2e%2e%2fsecret.mp4',
    ]) {
      const badRow = { type: 'video', media_keys: [unsafe] }
      assert.deepEqual(analysisMediaItems(badRow), [])
      assert.equal(pickVideoSrc(badRow), '')
    }

    assert.equal(
      detectPostVariant({ type: 'video', media_keys: [], analysis: { tiktok_video_id: '7577016362824961302' } }),
      'video',
    )

    const paths = makeTempPaths()
    const store = createLocalStore({ paths })
    const fakeMp4 = Buffer.from('00000018667479706d703432', 'hex')
    const catalog = createInspirationCatalogApi({
      client: {
        withPat: async () => ({
          success: true,
          data: {
            item: {
              id: '3101',
              type: 'video',
              title: 'Markdown cloud video',
              content: 'Caption',
              source_platform: 'tiktok',
              source_url: 'https://www.tiktok.com/@creator/video/7577016362824963333',
              media_keys: ['/api/inspiration/v1/media/r2/publications/genviral/videos/sample/video.mp4'],
              analysis: '# 钩子亮点\n前 3 秒制造悬念',
            },
          },
        }),
        withPatRaw: async () => new Response(fakeMp4, { status: 200, headers: { 'Content-Type': 'video/mp4' } }),
      },
    })
    const dispatcher = createLocalInspirationDispatcher({
      localStore: store,
      inspirationCatalog: () => catalog,
    })
    const res = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/inspiration/local/import-url',
      body: {
        url: 'https://www.tiktok.com/@creator/video/7577016362824963333',
        cloud_id: '3101',
        auto_analyze: false,
        return_existing: true,
      },
    })
    assert.equal(res.status, 200)
    const saved = res.body?.data
    assert.equal(saved?.deconstruction?.source, 'cloud_catalog')
    assert.equal(saved?.deconstruction?.markdown, '# 钩子亮点\n前 3 秒制造悬念')
    const targetRecord = getTargetAnalysis(saved, { scope: 'media', media_index: 0 })
    assert.equal(targetRecord?.source, 'cloud_catalog')
  })
})
