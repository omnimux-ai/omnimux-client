import '../../tests/fixtures/dom-bootstrap.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh } from './locales.js'
import { DOM_RENDER_LOADERS } from '../../tests/fixtures/dom-render-build.mjs'
import { uiKitShimPlugin } from '../../tests/fixtures/ui-kit-shim-plugin.mjs'
import { createLocalStore } from '../local-store.js'
import { createLocalInspirationDispatcher } from '../http-routes.js'
import { createInspirationCatalogApi } from '../../../omnimux/src/official/inspiration.js'

const require = createRequire(import.meta.url)
const here = dirname(fileURLToPath(import.meta.url))
const zhMap = new Map(Object.entries(zh))
const t = (key) => zhMap.get(key) || key
const FAKE_MP4 = Buffer.from('00000018667479706d703432', 'hex')
const FAKE_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])

const CLOUD_FIVE_DIM_ANALYSIS = {
  creator: { name: 'bigmommylaya', handle: 'bigmommylaya' },
  hook_highlight: '前 2 秒举起手机反差表情吸睛',
  target_goal: '带动角色扮演功能曝光与评论转化',
  narrative_strategy: '0-3s 悬念钩子 → 4-7s 情绪放大 → 8-10s 能力揭晓',
  visual_breakdown: '竖屏 9:16 车内自拍近景，冷白光对比度强',
  replication_action: '替换手机演示画面，保留情绪反差特写',
}

async function loadSidebar() {
  const result = await build({
    absWorkingDir: join(here, '../..'),
    stdin: {
      contents: `export { InspirationDetailSidebar } from './src/client/InspirationDetailSidebar.jsx'`,
      resolveDir: join(here, '../..'),
      loader: 'jsx',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    loader: DOM_RENDER_LOADERS,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    plugins: [uiKitShimPlugin],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports.InspirationDetailSidebar
}

function makePaths(dir) {
  return {
    dir,
    libraryFile: join(dir, 'library.json'),
    mediaDir: join(dir, 'media'),
    coversDir: join(dir, 'media', 'covers'),
    videosDir: join(dir, 'media', 'videos'),
    imagesDir: join(dir, 'media', 'images'),
  }
}

async function waitForCondition(check, label, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await act(async () => {
      await new Promise((r) => setTimeout(r, 15))
    })
  }
  assert.ok(check(), `timed out waiting for: ${label}`)
}

describe('cloud video media_keys and built-in analysis UI E2E (#872)', () => {
  const tempDirs = []

  after(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  })

  it('renders <video>, Video 1 target, and all 5 cloud breakdown dimensions for cloud videos carrying media_keys', async () => {
    const InspirationDetailSidebar = await loadSidebar()
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    globalThis.fetch = async (url) => {
      if (String(url).includes('/omnimux/analysis/service')) {
        return { ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) }
      }
      return { ok: false, status: 404, json: async () => ({ error: 'not found' }) }
    }

    const row = {
      id: '2977',
      is_local: false,
      type: 'video',
      title: 'AI Town 角色扮演“狂暴模式”发现反应',
      content: 'You can literally rol3play ANYTHING and I mean ANYTHING',
      source_platform: 'tiktok',
      cover_key: '/omnimux/inspiration/media/inspiration-covers/2977',
      media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/64ec6ef9/video.mp4'],
      analysis: CLOUD_FIVE_DIM_ANALYSIS,
    }

    const container = dom.window.document.getElementById('host')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(InspirationDetailSidebar, {
          row,
          t,
          onClose: () => {},
        }))
        await new Promise((r) => setTimeout(r, 20))
      })

      const video = container.querySelector('video.omnimux-inspiration-player-frame')
      assert.ok(video, 'must render <video> player for cloud media_keys video')
      assert.equal(video.getAttribute('src'), row.media_keys[0])

      const targets = [...container.querySelectorAll('.omnimux-post-targets button')]
      const videoTarget = targets.find((btn) => btn.textContent.trim() === '视频 1')
      assert.ok(videoTarget, '分析对象必须包含「视频 1」')
      assert.equal(videoTarget.getAttribute('aria-pressed'), 'true', '云端视频有内置拆解时应默认定位到「视频 1」')

      assert.ok(zh['post.cloudCatalogResult'], 'locale key post.cloudCatalogResult must exist')
      assert.ok(container.textContent.includes(zh['post.cloudCatalogResult']), '应展示「云端内置拆解」标识')
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.hook_highlight))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.target_goal))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.narrative_strategy))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.visual_breakdown))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.replication_action))
      assert.equal(container.querySelector('.omnimux-post-analysis-empty'), null, '不得显示「当前对象还没有分析结果。」')

      const reanalyzeBtn = [...container.querySelectorAll('.omnimux-post-analyze-actions button')]
        .find((btn) => btn.textContent.trim() === zh['post.reanalyze'])
      assert.ok(reanalyzeBtn, '应允许点击「重新分析」展开实时分析配置')
      await act(async () => { reanalyzeBtn.click() })
      assert.ok(container.querySelector('.omnimux-post-directions'), '点击重新分析后应展开分析方向复选框')
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    }
  })

  it('renders TikTok embed iframe and built-in breakdown on post scope when media_keys is empty', async () => {
    const InspirationDetailSidebar = await loadSidebar()
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) })

    const row = {
      id: '217',
      is_local: false,
      type: 'video',
      title: '健身蜕变与热量追踪工具展示',
      content: 'Free trial for 3 days',
      media_keys: [],
      analysis: {
        ...CLOUD_FIVE_DIM_ANALYSIS,
        embed_player_url: 'https://www.tiktok.com/player/v1/7577016362824961302',
      },
    }

    const container = dom.window.document.getElementById('host')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(InspirationDetailSidebar, { row, t, onClose: () => {} }))
        await new Promise((r) => setTimeout(r, 20))
      })

      const iframe = container.querySelector('iframe.omnimux-post-embed')
      assert.ok(iframe, 'must render TikTok embed iframe from analysis.embed_player_url')
      assert.equal(iframe.getAttribute('src'), 'https://www.tiktok.com/player/v1/7577016362824961302')
      const postTarget = [...container.querySelectorAll('.omnimux-post-targets button')]
        .find((btn) => btn.textContent.trim() === zh['post.wholePost'])
      assert.equal(postTarget?.getAttribute('aria-pressed'), 'true')
      assert.ok(zh['post.cloudCatalogResult'], 'locale key post.cloudCatalogResult must exist')
      assert.ok(container.textContent.includes(zh['post.cloudCatalogResult']))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.visual_breakdown))
      assert.equal(container.querySelector('.omnimux-post-analysis-empty'), null)
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    }
  })

  it('does not render empty breakdown panel for metadata-only analysis objects', async () => {
    const InspirationDetailSidebar = await loadSidebar()
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) })

    const row = {
      id: '3100',
      is_local: false,
      type: 'video',
      title: '纯元数据条目',
      content: 'Metadata only',
      media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/demo/video.mp4'],
      analysis: {
        creator: { name: 'onlymeta', handle: 'onlymeta' },
        tiktok_video_id: '7577016362824969999',
      },
    }

    const container = dom.window.document.getElementById('host')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(InspirationDetailSidebar, { row, t, onClose: () => {} }))
        await new Promise((r) => setTimeout(r, 20))
      })

      assert.ok(container.querySelector('video.omnimux-inspiration-player-frame'))
      assert.equal(container.querySelector('.omnimux-post-result'), null, 'metadata-only analysis must not render a result card')
      assert.ok(container.textContent.includes(zh['post.noAnalysis']))
      assert.ok(container.textContent.includes(zh['post.analyzeTarget']))
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    }
  })

  it('keeps the built-in cloud breakdown visible after promoting the cloud video locally via translate', async () => {
    const InspirationDetailSidebar = await loadSidebar()
    const tmp = mkdtempSync(join(tmpdir(), 'omnimux-cloud-promote-e2e-'))
    tempDirs.push(tmp)
    const store = createLocalStore({ paths: makePaths(tmp) })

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
              analysis: CLOUD_FIVE_DIM_ANALYSIS,
            },
          },
        }),
        withPatRaw: async (path) => {
          const isCover = String(path).includes('cover')
          return new Response(isCover ? FAKE_JPG : FAKE_MP4, {
            status: 200,
            headers: { 'Content-Type': isCover ? 'image/jpeg' : 'video/mp4' },
          })
        },
      },
    })

    const dispatcher = createLocalInspirationDispatcher({
      localStore: store,
      inspirationCatalog: () => catalog,
      headlessSkill: () => ({
        async run() {
          return { mode: 'live', model: 'test-translate', data: { text: '你可以扮演任何角色', segments: [] } }
        },
      }),
    })

    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    globalThis.fetch = async (url, init = {}) => {
      const text = String(url)
      if (text.includes('/omnimux/analysis/service')) {
        return { ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) }
      }
      const res = await dispatcher.dispatch({
        method: init.method || 'GET',
        url: text.replace(/^https?:\/\/[^/]+/, ''),
        body: init.body ? JSON.parse(init.body) : undefined,
      })
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body }
    }

    let currentRow = {
      id: '2977',
      is_local: false,
      type: 'video',
      title: 'AI Town 角色扮演',
      content: 'You can literally rol3play ANYTHING',
      source_platform: 'tiktok',
      source_url: 'https://www.tiktok.com/@bigmommylaya/video/7577016362824961111',
      cover_key: '/omnimux/inspiration/media/inspiration-covers/2977',
      media_keys: ['/omnimux/inspiration/media/r2/publications/genviral/videos/sample/video.mp4'],
      analysis: CLOUD_FIVE_DIM_ANALYSIS,
    }

    const container = dom.window.document.getElementById('host')
    const root = createRoot(container)
    const renderSidebar = () => {
      root.render(React.createElement(InspirationDetailSidebar, {
        key: String(currentRow.source_url || currentRow.id),
        row: currentRow,
        t,
        onClose: () => {},
        onItemUpdated: (next) => {
          currentRow = next
          renderSidebar()
        },
      }))
    }

    try {
      await act(async () => {
        renderSidebar()
        await new Promise((r) => setTimeout(r, 20))
      })

      const translateBtn = [...container.querySelectorAll('.omnimux-post-actions button')]
        .find((btn) => btn.textContent.trim() === zh['post.translateBody'])
      assert.ok(translateBtn, 'translate button must exist')

      await act(async () => {
        translateBtn.click()
      })

      await waitForCondition(
        () => currentRow.is_local !== false && container.textContent.includes('你可以扮演任何角色'),
        'cloud item promoted locally and translation rendered',
      )

      assert.equal(currentRow.deconstruction?.source, 'cloud_catalog')
      assert.ok(zh['post.cloudCatalogResult'], 'locale key post.cloudCatalogResult must exist')
      assert.ok(container.textContent.includes(zh['post.cloudCatalogResult']))
      assert.ok(container.textContent.includes(CLOUD_FIVE_DIM_ANALYSIS.hook_highlight))
      assert.equal(container.querySelector('.omnimux-post-analysis-empty'), null)
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    }
  })

  it('falls back past unparseable embed_player_url to tiktok_video_id and localized deconstruction embeds', async () => {
    const InspirationDetailSidebar = await loadSidebar()
    const dom = new JSDOM('<!doctype html><html><body><div id="host"></div></body></html>', { url: 'http://localhost:3000' })
    const prev = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ channel: 'official', configured: true, imageToolConfigured: true, revision: 1 }) })

    const container = dom.window.document.getElementById('host')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(InspirationDetailSidebar, {
          row: {
            id: '218',
            is_local: false,
            type: 'video',
            title: 'Fallback embed video',
            media_keys: [],
            analysis: {
              ...CLOUD_FIVE_DIM_ANALYSIS,
              embed_player_url: 'not-a-valid-embed-url',
              tiktok_video_id: '7577016362824961302',
            },
          },
          t,
          onClose: () => {},
        }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        container.querySelector('iframe.omnimux-post-embed')?.getAttribute('src'),
        'https://www.tiktok.com/player/v1/7577016362824961302',
      )

      await act(async () => {
        root.render(React.createElement(InspirationDetailSidebar, {
          row: {
            id: 'local_218',
            is_local: true,
            type: 'video',
            title: 'Localized embed video',
            media_keys: [],
            deconstruction: {
              ...CLOUD_FIVE_DIM_ANALYSIS,
              source: 'cloud_catalog',
              embed_player_url: 'https://www.tiktok.com/player/v1/7577016362824961400',
            },
          },
          t,
          onClose: () => {},
        }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(
        container.querySelector('iframe.omnimux-post-embed')?.getAttribute('src'),
        'https://www.tiktok.com/player/v1/7577016362824961400',
      )
    } finally {
      await act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = prev.window
      globalThis.document = prev.document
      globalThis.fetch = prev.fetch
      globalThis.IS_REACT_ACT_ENVIRONMENT = prev.act
    }
  })
})
