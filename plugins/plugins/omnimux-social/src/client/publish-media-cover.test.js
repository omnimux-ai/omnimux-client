import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'HTMLVideoElement', 'HTMLImageElement', 'HTMLCanvasElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'Blob', 'DataTransfer', 'getComputedStyle',
]) {
  if (dom.window[key]) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
  Input: (props) => h('input', props),
  Modal: ({ open, onClose, title, closeLabel, description, children, footer }) => (open
    ? h(
      'div',
      { role: 'dialog', 'aria-label': title || '' },
      title,
      closeLabel ? h('button', { type: 'button', 'aria-label': closeLabel, onClick: onClose }) : null,
      description,
      children,
      footer,
    )
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
      key: item.id,
      type: 'button',
      role: 'menuitem',
      onClick: () => onSelect?.(item.id),
    }, item.label))) : null,
  ),
}
const primitives = new Proxy(basePrimitives, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadClientModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    (id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(id)),
  )
  return mod.exports
}

const cropMath = loadClientModule('./cover-crop-math.js')
const assetLib = loadClientModule('./publish-asset-library.js')
const draftState = loadClientModule('./publish-draft-state.js')
const { PublishAssetLibraryModal } = loadClientModule('./PublishAssetLibraryModal.jsx')
const { CoverCropModal } = loadClientModule('./CoverCropModal.jsx')
const { VideoFrameCaptureModal } = loadClientModule('./VideoFrameCaptureModal.jsx')
const { PublishComposer } = loadClientModule('./PublishComposer.jsx')
const { PublishHubTab } = loadClientModule('./PublishHubTab.jsx')
const { PublishRecordDrawer, PublishWorkThumb } = loadClientModule('./PublishRecordList.jsx')

const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function attachFakeFileList(inputEl, files) {
  const fileList = {
    length: files.length,
    item: (idx) => files[idx] ?? null,
    [Symbol.iterator]: function* iter() { yield* files },
  }
  files.forEach((f, idx) => { fileList[idx] = f })
  Object.defineProperty(inputEl, 'files', { configurable: true, get: () => fileList })
}

describe('cover-crop-math geometry', () => {
  it('clamps bounds, computes aspect presets, moves, and scales output pixels safely', () => {
    const clamped = cropMath.clampCropRect({ x: 0.9, y: 0.9, w: 0.01, h: 0.3 }, 0.1)
    assert.equal(clamped.w, 0.1)
    assert.equal(clamped.h, 0.3)
    assert.ok(clamped.x <= 0.9001 && clamped.y <= 0.7001)

    const free = cropMath.computeInitialCropRect(1600, 900, null)
    assert.deepEqual(free, { x: 0, y: 0, w: 1, h: 1 })

    const ratio34 = cropMath.computeInitialCropRect(1600, 900, 3 / 4)
    const pix34 = cropMath.cropRectToPixels(ratio34, 1600, 900)
    assert.equal(pix34.outH, 900)
    assert.equal(pix34.outW, 675)

    const ratio169 = cropMath.computeInitialCropRect(900, 1600, 16 / 9)
    const pix169 = cropMath.cropRectToPixels(ratio169, 900, 1600)
    assert.equal(pix169.outW, 900)
    assert.ok(Math.abs((pix169.outW / pix169.outH) - (16 / 9)) < 0.02)

    const moved = cropMath.moveCropRect({ x: 0.1, y: 0.1, w: 0.4, h: 0.4 }, 10, -10)
    assert.equal(moved.x, 0.6)
    assert.equal(moved.y, 0)
    assert.equal(moved.w, 0.4)
    assert.equal(moved.h, 0.4)

    const resizedLocked = cropMath.resizeCropRect({ x: 0.2, y: 0.2, w: 0.5, h: 0.5 }, 'se', -0.2, 0.1, 1, 1000, 1000)
    assert.ok(Math.abs(resizedLocked.w - resizedLocked.h) < 1e-6)

    const capped = cropMath.cropRectToPixels({ x: 0, y: 0, w: 1, h: 1 }, 3840, 2160, 1920)
    assert.equal(capped.outW, 1920)
    assert.equal(capped.outH, 1080)
  })
})

describe('publish-asset-library helpers & modal', () => {
  it('filters incompatible extensions, deduplicates tag pills, and falls back to preview upload', async () => {
    const assets = [
      {
        id: 'a_char',
        name: 'Anchor',
        type: 'character',
        tags: ['Portrait', 'portrait', 'Studio'],
        files: [
          { id: 'f_jpg', original_name: 'anchor.jpg', real_path: '/tmp/anchor.jpg', kind: 'file', size: 2048, visible: true },
          { id: 'f_svg', original_name: 'vector.svg', real_path: '/tmp/vector.svg', kind: 'file', size: 512, visible: true },
          { id: 'f_dir', original_name: 'nested', kind: 'directory', visible: true },
          { id: 'f_hidden', original_name: 'hidden.png', real_path: '/tmp/hidden.png', kind: 'file', visible: false },
          { id: 'f_mp4', original_name: 'intro.mp4', real_path: '/tmp/intro.mp4', kind: 'file', size: 10240, visible: true },
        ],
      },
      {
        id: 'a_scene',
        name: 'Cafe Clip',
        type: 'scene',
        tags: ['B-roll'],
        files: [
          { id: 'f_mov', original_name: 'cafe.mov', real_path: '', kind: 'file', size: 8192, visible: true },
          { id: 'f_gif', original_name: 'anim.gif', real_path: '/tmp/anim.gif', kind: 'file', size: 1024, visible: true },
        ],
      },
    ]

    const imgItems = assetLib.projectLibraryMediaItems(assets, {
      mediaKind: 'image',
      categoryLabels: { character: '角色', custom: '自定义' },
      alreadyKeys: ['anchor.jpg'],
    })
    assert.equal(imgItems.length, 1)
    assert.equal(imgItems[0].raw.fileName, 'anchor.jpg')
    assert.equal(imgItems[0].alreadyAdded, true)

    const vidItems = assetLib.projectLibraryMediaItems(assets, { mediaKind: 'video', categoryLabels: {} })
    assert.equal(vidItems.length, 2)
    assert.deepEqual(vidItems.map((i) => i.raw.fileName), ['intro.mp4', 'cafe.mov'])

    const pills = assetLib.collectLibraryTagPills(assets, { mediaKind: 'image', allLabel: '全部' })
    assert.deepEqual(pills.map((p) => p.label), ['全部', 'Portrait', 'Studio'])

    let uploadCalls = 0
    const staged = await assetLib.stagePickedLibraryItems(vidItems, {
      stageLocalPath: async (path, kind) => {
        if (path.includes('intro.mp4')) throw new Error('blocked path')
        return { sha256: '1'.repeat(64), kind, fileName: 'local.mp4', bytes: 10 }
      },
      uploadWebFile: async (_file, fileName) => {
        uploadCalls += 1
        return { sha256: '2'.repeat(64), kind: 'video', fileName, bytes: 10 }
      },
      fetchImpl: async () => ({ ok: true, status: 200, blob: async () => new dom.window.Blob(['mp4'], { type: 'video/mp4' }) }),
    })
    assert.equal(staged.length, 2)
    assert.equal(uploadCalls, 2)
  })

  it('renders PublishAssetLibraryModal tabs, search, and confirms picked asset', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const confirmed = []
    const assets = [
      {
        id: 'lib_1',
        name: 'Product Hero',
        type: 'prop',
        tags: ['Hero'],
        files: [{ id: 'f1', original_name: 'hero.png', real_path: '/tmp/hero.png', kind: 'file', size: 1000, visible: true }],
      },
      {
        id: 'lib_2',
        name: 'Beach Sunset',
        type: 'scene',
        tags: ['Outdoor'],
        files: [{ id: 'f2', original_name: 'beach.jpg', real_path: '/tmp/beach.jpg', kind: 'file', size: 2000, visible: true }],
      },
    ]

    try {
      await act(async () => {
        root.render(h(PublishAssetLibraryModal, {
          open: true,
          mediaKind: 'image',
          purpose: 'cover',
          onClose: () => {},
          onConfirmItems: (picked) => confirmed.push(picked),
          fetchAssets: async () => assets,
          t: tZh,
        }))
      })
      await flushUi()

      assert.ok(host.textContent.includes('Product Hero'))
      assert.ok(host.textContent.includes('Beach Sunset'))

      const sceneTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('场景'))
      assert.ok(sceneTab)
      await act(async () => { sceneTab.click() })
      assert.ok(!host.textContent.includes('Product Hero'))
      assert.ok(host.textContent.includes('Beach Sunset'))

      const card = [...host.querySelectorAll('.omx-asset-pick-card, [role="checkbox"]')].find((el) => el.textContent.includes('Beach Sunset'))
      assert.ok(card)
      await act(async () => { card.click() })

      const confirmBtn = [...host.querySelectorAll('button')].find((el) => el.textContent.includes('确认添加'))
      assert.ok(confirmBtn && !confirmBtn.disabled)
      await act(async () => { confirmBtn.click() })
      assert.equal(confirmed.length, 1)
      assert.equal(confirmed[0][0].raw.fileName, 'beach.jpg')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('projects cloud items cleanly, stages cloud via stageCloudAsset, and supports scope switching + facets + load more + cross-scope multi-select', async () => {
    const cloudRows = [
      {
        id: 'cld_vid_1',
        name: 'Anchor Greeting',
        category: 'character',
        sub_categories: ['female'],
        media_type: 'video',
        description: '女主播 · 室内口播\n云端分类：角色\n云端来源：官方库',
        tags: ['Greeting'],
        media_url: 'https://assets.omnimux.ai/video/anchor.mp4',
        thumb_url: 'https://assets.omnimux.ai/thumb/anchor.webp',
      },
      {
        id: 'cld_img_1',
        name: '城市街景 · 实景素材 033',
        category: 'scene',
        sub_categories: ['indoor'],
        media_type: 'image',
        description: '咖啡馆 · 暖光',
        tags: ['Cafe'],
        media_url: 'https://assets.omnimux.ai/img/cafe.png',
        thumb_url: 'https://assets.omnimux.ai/thumb/cafe.webp',
      },
    ]

    const projected = assetLib.projectCloudMediaItems(cloudRows, {
      mediaKind: 'video',
      categoryLabels: { character: '角色', scene: '场景' },
      alreadyKeys: ['cloud:cld_img_1'],
    })
    assert.equal(projected.length, 2)
    assert.equal(projected[0].id, 'cloud:cld_vid_1')
    assert.equal(projected[0].raw.libraryScope, 'cloud')
    assert.equal(projected[0].raw.cloudAssetId, 'cld_vid_1')
    assert.equal(projected[0].raw.fileName, 'Anchor Greeting.mp4')
    assert.equal(projected[0].thumbUrl, 'https://assets.omnimux.ai/thumb/anchor.webp')
    assert.equal(projected[0].subtitle, '女主播 / 室内口播')
    assert.equal(projected[0].subtitle.includes('·'), false)
    assert.equal(projected[0].subtitle.includes('云端分类：'), false)
    assert.equal(projected[1].title, '城市街景 / 实景素材 033')
    assert.equal(projected[1].title.includes('·'), false)
    assert.equal(projected[1].alreadyAdded, true)

    const managed = assetLib.projectCloudMediaItems([
      { ...cloudRows[1], revision: 'r1', default_variant: 'back', usages: ['preview', 'share'] },
      { ...cloudRows[1], id: 'preview-only', revision: 'r1', usages: ['preview'] },
    ])[0]
    assert.equal(managed.url, '/omnimux/assets/cloud/media?id=cld_img_1&which=cover&revision=r1')
    assert.equal(managed.raw.revision, 'r1')
    assert.equal(managed.raw.variant, 'back')

    const stageCalls = []
    let uploadCalls = 0
    const localItems = assetLib.projectLibraryMediaItems([
      {
        id: 'loc_1',
        name: 'Local Photo',
        type: 'scene',
        tags: [],
        files: [{ id: 'f_loc', original_name: 'local.jpg', real_path: '/tmp/local.jpg', kind: 'file', size: 1200, visible: true }],
      },
    ], { mediaKind: 'image', categoryLabels: { scene: '场景' } })

    const mixedStaged = await assetLib.stagePickedLibraryItems([
      localItems[0],
      assetLib.projectCloudMediaItems([cloudRows[1]], { mediaKind: 'image' })[0],
    ], {
      stageLocalPath: async (sourcePath, kind, fileName) => {
        stageCalls.push({ type: 'local', sourcePath, kind, fileName })
        return { sha256: '3'.repeat(64), kind, fileName, bytes: 1200 }
      },
      stageCloudAsset: async (cloudAssetId, kind, fileName) => {
        stageCalls.push({ type: 'cloud', cloudAssetId, kind, fileName })
        return { sha256: '4'.repeat(64), kind, fileName, bytes: 2400 }
      },
      uploadWebFile: async () => {
        uploadCalls += 1
        return null
      },
    })
    assert.equal(uploadCalls, 0)
    assert.equal(mixedStaged.length, 2)
    assert.equal(mixedStaged[1].cloudAssetId, 'cld_img_1')
    assert.deepEqual(stageCalls, [
      { type: 'local', sourcePath: '/tmp/local.jpg', kind: 'image', fileName: 'local.jpg' },
      { type: 'cloud', cloudAssetId: 'cld_img_1', kind: 'image', fileName: '城市街景 - 实景素材 033.png' },
    ])

    // Modal scope switching, dynamic facets, search debounce, load more, error visibility, and cross-scope selection
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const confirmed = []
    const cloudCalls = []
    let localCalls = 0
    let failNextCloud = false

    const fetchAssets = async () => {
      localCalls += 1
      return [
        {
          id: 'loc_img_1',
          name: 'Local Product Shot',
          type: 'prop',
          tags: ['Product'],
          files: [{ id: 'f_loc_1', original_name: 'product.jpg', real_path: '/tmp/product.jpg', kind: 'file', size: 1000, visible: true }],
        },
      ]
    }
    const fetchCloudAssets = async (params) => {
      cloudCalls.push(params)
      if (failNextCloud) {
        throw new Error('cloud backend offline')
      }
      if (params.offset > 0) {
        return {
          items: [{ id: 'cld_page2', name: 'Sunset Bridge', category: 'scene', media_type: 'image', media_url: 'https://assets.omnimux.ai/img/bridge.jpg', thumb_url: 'https://assets.omnimux.ai/thumb/bridge.webp' }],
          total: 2,
          offset: 1,
          limit: 48,
          facets: { categories: [{ id: 'scene', count: 2 }], subCategories: [{ id: 'nature', count: 2 }] },
        }
      }
      if (params.category === 'scene' && !params.q) {
        return {
          items: [cloudRows[1]],
          total: 2,
          offset: 0,
          limit: 48,
          facets: { categories: [{ id: 'scene', count: 2 }], subCategories: [{ id: 'indoor', count: 1 }, { id: 'nature', count: 1 }] },
        }
      }
      return {
        items: params.q ? [] : [cloudRows[1]],
        total: params.q ? 0 : 2,
        offset: 0,
        limit: 48,
        facets: { categories: [{ id: 'scene', count: 2 }, { id: 'prop', count: 1 }], subCategories: [] },
      }
    }

    try {
      await act(async () => {
        root.render(h(PublishAssetLibraryModal, {
          open: true,
          mediaKind: 'image',
          purpose: 'media',
          initialLibraryScope: 'cloud',
          onClose: () => {},
          onConfirmItems: (picked) => confirmed.push(picked),
          fetchAssets,
          fetchCloudAssets,
          t: tZh,
        }))
      })
      await flushUi()

      assert.equal(localCalls, 0, 'opening directly in cloud scope must not fetch local library')
      assert.equal(host.querySelector('[data-library-scope="cloud"]')?.getAttribute('data-active'), 'true')
      assert.ok(host.textContent.includes('城市街景 / 实景素材 033'))

      // Click 加载更多 -> appends Sunset Bridge
      const loadMoreBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === '加载更多')
      assert.ok(loadMoreBtn)
      await act(async () => { loadMoreBtn.click() })
      await flushUi()
      assert.ok(host.textContent.includes('Sunset Bridge'))

      // Select Sunset Bridge, then switch category to scene -> shows subCategory pill 室内空间
      const cloudCard = [...host.querySelectorAll('[role="checkbox"]')].find((el) => el.textContent.includes('Sunset Bridge'))
      assert.ok(cloudCard)
      await act(async () => { cloudCard.click() })

      const sceneTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.trim() === '场景')
      assert.ok(sceneTab)
      await act(async () => { sceneTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes('室内空间'))

      // Verify loadMore failure renders visibly even with pills.length > 0 && filteredItems.length > 0
      failNextCloud = true
      const sceneLoadMoreBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === '加载更多')
      assert.ok(sceneLoadMoreBtn)
      await act(async () => { sceneLoadMoreBtn.click() })
      await flushUi()
      assert.ok(host.querySelector('.omx-picker-load-error')?.textContent?.includes('cloud backend offline'))
      failNextCloud = false

      // Switch to 本地资产 -> Local Product Shot appears, pick it too, confirm returns both!
      const localBtn = host.querySelector('[data-library-scope="local"]')
      await act(async () => { localBtn.click() })
      await flushUi()
      assert.equal(localCalls, 1)
      assert.ok(host.textContent.includes('Local Product Shot'))

      const localCard = [...host.querySelectorAll('[role="checkbox"]')].find((el) => el.textContent.includes('Local Product Shot'))
      await act(async () => { localCard.click() })

      const confirmBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      assert.ok(confirmBtn && !confirmBtn.disabled)
      await act(async () => { confirmBtn.click() })
      assert.equal(confirmed.length, 1)
      assert.deepEqual(confirmed[0].map((item) => item.raw.libraryScope).sort(), ['cloud', 'local'])

      // Verify loadError remains visible while search query is active
      failNextCloud = true
      await act(async () => { host.querySelector('[data-library-scope="cloud"]').click() })
      await flushUi()
      const searchInput = host.querySelector('input.omx-picker-search-input')
      assert.ok(searchInput)
      await act(async () => {
        delete searchInput.value
        searchInput.value = 'needle'
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await act(async () => { await new Promise((r) => setTimeout(r, 260)) })
      await flushUi()
      assert.ok(cloudCalls.some((c) => c.q === 'needle'))
      assert.ok(host.textContent.includes('cloud backend offline'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
  it('stages the selected cloud revision and view after a catalog conflict refresh', async () => {
    const { PublishAssetLibraryModal } = loadClientModule('./PublishAssetLibraryModal.jsx')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const requests = []
    const staged = []
    const item = {
      id: 'same-scene', name: 'Original scene', category: 'scene',
      media_type: 'image', revision: 'r1', default_variant: 'back',
      thumb_url: 'https://example.invalid/scene.webp', usages: ['preview', 'share'],
    }
    const fetchCloudAssets = async ({ offset, version }) => {
      requests.push([offset, version])
      if (offset > 0) throw Object.assign(new Error('Catalog version changed'), { status: 409 })
      if (requests.length === 1) return { items: [item], total: 2, version: 'v1' }
      return {
        items: [{ ...item, name: 'Revised scene', revision: 'r2', default_variant: 'front' }],
        total: 1, version: 'v2',
      }
    }
    try {
      await act(async () => {
        root.render(h(PublishAssetLibraryModal, {
          open: true, mediaKind: 'image', purpose: 'media', initialLibraryScope: 'cloud',
          fetchCloudAssets, t: tZh, onClose: () => {},
          onConfirmItems: (picked) => assetLib.stagePickedLibraryItems(picked, {
            stageCloudAsset: async (id, kind, fileName, ref) => {
              staged.push({ id, ...ref })
              return { sha256: 'a'.repeat(64), kind, fileName }
            },
          }),
        }))
      })
      const card = host.querySelector('[role="checkbox"]')
      assert.match(card.textContent, /Original scene/)
      await act(async () => { card.click() })
      const loadMore = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === '加载更多')
      await act(async () => { loadMore.click() })
      assert.deepEqual(requests, [[0, undefined], [1, 'v1'], [0, undefined]])
      const revisedCard = host.querySelector('[role="checkbox"]')
      assert.match(revisedCard.textContent, /Revised scene/)
      const confirm = [...host.querySelectorAll('button')].find((b) => b.textContent.includes('确认添加'))
      await act(async () => { confirm.click() })
      assert.deepEqual(staged, [{ id: item.id, revision: 'r1', variant: 'back' }])
      assert.equal(revisedCard.getAttribute('aria-checked'), 'false')
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})

describe('publish-draft-state cover & unsupported platform logic', () => {
  it('tracks coverMode, autoCover/customCover overrides, reconciliation, dirty state, and submission payloads', () => {
    const empty = draftState.createEmptyBatchDraft('douyin')
    assert.equal(empty.coverMode, 'default')
    assert.equal(empty.autoCover, null)
    assert.equal(empty.customCover, null)

    const dyAcc = { id: 'a1', platform: 'douyin' }
    const xAcc = { id: 'a2', platform: 'x' }
    const eff = draftState.resolveAccountEffectiveDraft(dyAcc, {
      ...empty,
      autoCover: { sha256: 'a'.repeat(64), kind: 'image' },
    }, { a1: { autoCover: null, coverMode: 'custom', customCover: { sha256: 'c'.repeat(64), kind: 'image' } } })
    assert.equal(eff.coverMode, 'custom')
    assert.equal(eff.autoCover, null)
    assert.equal(eff.customCover.sha256, 'c'.repeat(64))

    assert.equal(draftState.isPublishDraftDirty({ batchDraft: { ...empty, coverMode: 'custom' } }), true)
    assert.deepEqual(draftState.resolveUnsupportedCoverPlatforms([dyAcc, xAcc], null, 'video', 'custom'), ['x'])
    assert.deepEqual(draftState.resolveUnsupportedCoverPlatforms([dyAcc, { id: 'a3', platform: 'tiktok' }], null, 'video', 'custom'), [])
    assert.deepEqual(draftState.resolveUnsupportedCoverPlatforms([dyAcc, xAcc], null, 'video', 'default'), [])

    const groups = draftState.buildSubmissionGroups(
      [dyAcc, { id: 'a2', platform: 'tiktok' }],
      {
        mode: 'video',
        title: 'Clip Title',
        caption: 'Body',
        tags: [],
        visibility: 'public',
        headless: true,
        mediaItems: [{ sha256: 'v'.repeat(64), kind: 'video', fileName: 'clip.mp4' }],
        coverMode: 'default',
        autoCover: { sha256: 'a'.repeat(64), kind: 'image' },
        customCover: { sha256: 'c'.repeat(64), kind: 'image' },
      },
      {
        a1: { coverMode: 'custom' },
      },
    )
    const dyGroup = groups.find((g) => g.platform === 'douyin')
    const ttGroup = groups.find((g) => g.platform === 'tiktok')
    assert.equal(dyGroup.payload.coverMode, 'custom')
    assert.equal(dyGroup.payload.coverHash, 'c'.repeat(64))
    assert.equal(ttGroup.payload.coverMode, 'default')
    assert.equal(ttGroup.payload.coverHash, 'a'.repeat(64))

    // Stale autoCover bound to V1 in accountOverrides is ignored once batch video changes to V2
    const staleOverrideEff = draftState.resolveAccountEffectiveDraft(
      dyAcc,
      {
        ...empty,
        mode: 'video',
        mediaItems: [{ sha256: '2'.repeat(64), kind: 'video', fileName: 'v2.mp4' }],
      },
      { a1: { autoCover: { sha256: '9'.repeat(64), kind: 'image', videoSha256: '1'.repeat(64) } } },
    )
    assert.equal(staleOverrideEff.autoCover, null)
    const staleGroups = draftState.buildSubmissionGroups(
      [dyAcc],
      {
        ...empty,
        mode: 'video',
        title: 'Replaced Clip',
        mediaItems: [{ sha256: '2'.repeat(64), kind: 'video', fileName: 'v2.mp4' }],
      },
      { a1: { autoCover: { sha256: '9'.repeat(64), kind: 'image', videoSha256: '1'.repeat(64) } } },
    )
    assert.equal(staleGroups[0].payload.coverHash, undefined)

    const reconciled = draftState.reconcileDraftForAccounts(
      [{ id: 'img_only', platform: 'x' }],
      { ...empty, mode: 'video', coverMode: 'custom', customCover: { sha256: 'c'.repeat(64), kind: 'image' } },
      { img_only: { mode: 'image', coverMode: 'custom', customCover: { sha256: 'c'.repeat(64), kind: 'image' } } },
    )
    assert.equal(reconciled.batchDraft.coverMode, 'custom')
    assert.equal(reconciled.accountOverrides.img_only.coverMode, 'default')
    assert.equal(reconciled.accountOverrides.img_only.customCover, null)
  })
})

describe('CoverCropModal & VideoFrameCaptureModal', () => {
  it('updates aspect presets/dimensions in CoverCropModal and applies canvas crop', async () => {
    const origGetCtx = dom.window.HTMLCanvasElement.prototype.getContext
    const origToBlob = dom.window.HTMLCanvasElement.prototype.toBlob
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} })
    dom.window.HTMLCanvasElement.prototype.toBlob = (cb) => cb(new dom.window.Blob(['jpeg'], { type: 'image/jpeg' }))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const applied = []

    try {
      let closeCalls = 0
      await act(async () => {
        root.render(h(CoverCropModal, {
          open: true,
          imageSrc: 'http://127.0.0.1/frame.jpg',
          fileName: 'cropped.jpg',
          onClose: () => { closeCalls += 1 },
          onApplyCrop: (res) => { applied.push(res); return applied.length === 1 ? false : true },
          onError: (msg) => { throw new Error(msg) },
          t: tZh,
        }))
      })

      const img = host.querySelector('.omnimux-social-crop-img')
      assert.ok(img)
      Object.defineProperty(img, 'naturalWidth', { configurable: true, value: 1600 })
      Object.defineProperty(img, 'naturalHeight', { configurable: true, value: 900 })
      await act(async () => {
        img.dispatchEvent(new dom.window.Event('load', { bubbles: true }))
      })

      assert.equal(host.querySelector('[data-crop-dimensions="true"]')?.textContent, '675 × 900')

      const preset169 = host.querySelector('[data-crop-preset="16:9"]')
      await act(async () => { preset169.click() })
      assert.equal(host.querySelector('[data-crop-dimensions="true"]')?.textContent, '1600 × 900')

      const applyBtn = host.querySelector('[data-crop-apply="true"]')
      await act(async () => { applyBtn.click() })
      await flushUi()
      assert.equal(applied.length, 1)
      assert.equal(closeCalls, 0)

      await act(async () => { applyBtn.click() })
      await flushUi()
      assert.equal(applied.length, 2)
      assert.equal(applied[1].width, 1600)
      assert.equal(applied[1].height, 900)
      assert.equal(closeCalls, 1)
    } finally {
      dom.window.HTMLCanvasElement.prototype.getContext = origGetCtx
      dom.window.HTMLCanvasElement.prototype.toBlob = origToBlob
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('seeks video timeline and handles frame decode error in VideoFrameCaptureModal', async () => {
    const origGetCtx = dom.window.HTMLCanvasElement.prototype.getContext
    const origToBlob = dom.window.HTMLCanvasElement.prototype.toBlob
    dom.window.HTMLCanvasElement.prototype.getContext = () => ({ drawImage: () => {} })
    dom.window.HTMLCanvasElement.prototype.toBlob = (cb) => cb(new dom.window.Blob(['jpg'], { type: 'image/jpeg' }))

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const captured = []

    let frameCloseCalls = 0
    try {
      await act(async () => {
        root.render(h(VideoFrameCaptureModal, {
          open: true,
          videoUrl: 'http://127.0.0.1/video.mp4',
          onClose: () => { frameCloseCalls += 1 },
          onConfirmFrame: (res) => { captured.push(res); return captured.length === 1 ? false : true },
          onError: (msg) => { throw new Error(msg) },
          t: tZh,
        }))
      })

      const video = host.querySelector('video.omnimux-social-frame-video')
      assert.ok(video)
      Object.defineProperty(video, 'duration', { configurable: true, value: 12 })
      Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1280 })
      Object.defineProperty(video, 'videoHeight', { configurable: true, value: 720 })
      let fakeTime = 0
      Object.defineProperty(video, 'currentTime', {
        configurable: true,
        get: () => fakeTime,
        set: (v) => { fakeTime = Number(v) },
      })

      await act(async () => {
        video.dispatchEvent(new dom.window.Event('loadedmetadata', { bubbles: true }))
        video.dispatchEvent(new dom.window.Event('loadeddata', { bubbles: true }))
      })

      const stepPlus1 = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === '+1s')
      await act(async () => { stepPlus1.click() })
      assert.equal(fakeTime, 1)

      const firstFrameBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === '首帧')
      await act(async () => { firstFrameBtn.click() })
      assert.equal(fakeTime, 0)

      const confirmBtn = host.querySelector('[data-frame-capture-confirm="true"]')
      await act(async () => { confirmBtn.click() })
      await flushUi()
      assert.equal(captured.length, 1)
      assert.equal(frameCloseCalls, 0)
      await act(async () => { confirmBtn.click() })
      await flushUi()
      assert.equal(captured.length, 2)
      assert.equal(frameCloseCalls, 1)
      assert.equal(captured[0].width, 1280)

      await act(async () => {
        video.dispatchEvent(new dom.window.Event('error', { bubbles: true }))
      })
      assert.ok(host.textContent.includes('无法解析当前视频画面'))
      assert.equal(host.querySelector('[data-frame-capture-confirm="true"]')?.disabled, true)
    } finally {
      dom.window.HTMLCanvasElement.prototype.getContext = origGetCtx
      dom.window.HTMLCanvasElement.prototype.toBlob = origToBlob
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})

describe('PublishComposer & PublishHubTab media menu + video cover integration', () => {
  it('renders 添加素材 dropdown menu, keeps primary media input first, and toggles 封面 section by mode', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const assetClicks = []

    const props = {
      selectedAccounts: [{ id: 'a1', platform: 'tiktok', handle: '@tt', status: 'active', loginState: 'logged_in' }],
      activeEditorTarget: 'batch',
      onSelectEditorTarget: () => {},
      onOpenAccountDrawer: () => {},
      batchDraft: { ...draftState.createEmptyBatchDraft('tiktok'), mode: 'video' },
      accountOverrides: {},
      onUpdateActiveDraft: () => {},
      onOpenAssetLibrary: (...args) => assetClicks.push(args),
      t: tZh,
    }

    try {
      await act(async () => { root.render(h(PublishComposer, props)) })

      const firstFileInput = host.querySelector('input[type="file"]')
      assert.equal(firstFileInput?.getAttribute('data-media-file-input'), 'true')

      const addTrigger = host.querySelector('[data-add-media-trigger="true"]')
      assert.equal(addTrigger?.textContent.trim(), '添加素材')
      await act(async () => { addTrigger.click() })

      const menuItems = [...host.querySelectorAll('[role="menuitem"]')]
      assert.deepEqual(menuItems.map((m) => m.textContent.trim()), ['本地文件', '本地资产库', '云端资产库'])
      await act(async () => { menuItems[1].click() })
      assert.deepEqual(assetClicks[0], ['media', 'video', 'batch', 'local'])

      await act(async () => { addTrigger.click() })
      const menuItems2 = [...host.querySelectorAll('[role="menuitem"]')]
      await act(async () => { menuItems2[2].click() })
      assert.deepEqual(assetClicks[1], ['media', 'video', 'batch', 'cloud'])

      assert.ok(host.querySelector('[data-cover-section="true"]'))
      assert.ok(host.querySelector('[data-cover-auto-empty="true"]'))

      await act(async () => {
        root.render(h(PublishComposer, {
          ...props,
          batchDraft: { ...props.batchDraft, mode: 'image' },
        }))
      })
      assert.equal(host.querySelector('[data-cover-section="true"]'), null)

      await act(async () => {
        root.render(h(PublishComposer, {
          ...props,
          batchDraft: { ...props.batchDraft, mode: 'video', coverMode: 'custom' },
        }))
      })
      const covLibBtn = host.querySelector('[data-cover-action="library"]')
      assert.ok(covLibBtn)
      await act(async () => { covLibBtn.click() })
      assert.deepEqual(assetClicks[2], ['cover', 'image', 'batch', 'local'])
      assert.equal(host.querySelector('[data-cover-action="crop"]')?.disabled, true)
      assert.equal(host.querySelector('[data-cover-action="frame"]')?.disabled, true)
      // TikTok now supports custom cover uploads in Wave 1; unsupported hint should only appear for Facebook/X/etc.
      assert.equal(host.querySelector('[data-cover-unsupported-hint="true"]'), null)
      await act(async () => {
        root.render(h(PublishComposer, {
          ...props,
          selectedAccounts: [{ id: 'a2', platform: 'facebook', handle: '@fb', status: 'active', loginState: 'logged_in' }],
          batchDraft: { ...props.batchDraft, mode: 'video', coverMode: 'custom' },
        }))
      })
      assert.ok(host.querySelector('[data-cover-unsupported-hint="true"]')?.textContent.includes('Facebook'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('aligns media slot tray state, count header, non-clickable empty tray, flicker-free drag/drop, and conditional requirement hint', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    let fileInputClicks = 0
    const droppedCalls = []
    const sampleVideo = { sha256: 'a'.repeat(64), kind: 'video', fileName: 'clip.mp4', bytes: 1024 }
    const sampleImgs = [
      { sha256: 'b'.repeat(64), kind: 'image', fileName: 'p1.png', bytes: 512 },
      { sha256: 'c'.repeat(64), kind: 'image', fileName: 'p2.png', bytes: 512 },
    ]

    const baseProps = {
      selectedAccounts: [],
      activeEditorTarget: 'batch',
      onSelectEditorTarget: () => {},
      onOpenAccountDrawer: () => {},
      batchDraft: { ...draftState.createEmptyBatchDraft('douyin'), mode: 'video' },
      accountOverrides: {},
      onUpdateActiveDraft: () => {},
      onUploadWebFiles: (files, scope, mode) => { droppedCalls.push({ count: files.length, scope, mode }) },
      t: tZh,
    }

    const fireDrag = (el, type, dataTransfer) => {
      const ev = new dom.window.Event(type, { bubbles: true, cancelable: true })
      if (dataTransfer) ev.dataTransfer = dataTransfer
      el.dispatchEvent(ev)
    }

    try {
      // 0 accounts: calm empty state without premature requirement warning
      await act(async () => { root.render(h(PublishComposer, baseProps)) })
      const mediaSlot = host.querySelector('.omnimux-social-dropzone')
      assert.ok(mediaSlot)
      assert.equal(mediaSlot.getAttribute('role'), null)
      assert.equal(mediaSlot.getAttribute('tabindex'), null)
      assert.equal(mediaSlot.getAttribute('data-filled'), 'false')
      assert.equal(host.querySelector('[data-media-count="true"]')?.textContent.trim(), '已添加 0 个视频')
      assert.equal(host.querySelector('[data-media-requirement="true"]'), null)
      assert.ok(mediaSlot.textContent.includes(zh.pubDropTitle))

      const rawInput = host.querySelector('input[data-media-file-input="true"]')
      assert.ok(rawInput)
      rawInput.click = () => { fileInputClicks += 1 }
      await act(async () => { mediaSlot.click() })
      assert.equal(fileInputClicks, 0, 'clicking empty media slot must not bypass Add Media menu')

      // Nested dragenter / dragleave must not flicker data-dragging until depth returns to 0
      const childNode = mediaSlot.querySelector('.omnimux-social-dropzone-empty')
      await act(async () => {
        fireDrag(mediaSlot, 'dragenter', { types: ['Files'] })
        fireDrag(childNode, 'dragenter', { types: ['Files'] })
      })
      assert.equal(mediaSlot.getAttribute('data-dragging'), 'true')
      assert.ok(mediaSlot.textContent.includes(zh.pubDropActiveAddVideo))
      await act(async () => {
        fireDrag(childNode, 'dragleave', { types: ['Files'] })
      })
      assert.equal(mediaSlot.getAttribute('data-dragging'), 'true')
      await act(async () => {
        fireDrag(mediaSlot, 'dragleave', { types: ['Files'] })
      })
      assert.equal(mediaSlot.getAttribute('data-dragging'), 'false')

      // With account selected & no media -> requirement hint shown
      const withAccount = {
        ...baseProps,
        selectedAccounts: [{ id: 'a1', platform: 'douyin', handle: '@dy', status: 'active', loginState: 'logged_in' }],
      }
      await act(async () => { root.render(h(PublishComposer, withAccount)) })
      assert.ok(host.querySelector('[data-media-requirement="true"]')?.textContent.includes(zh.pubMediaRequiredVideo))

      // Video filled state: thumbnails inside slot, empty title hidden, drag overlay says 松开以替换视频
      await act(async () => {
        root.render(h(PublishComposer, {
          ...withAccount,
          batchDraft: { ...withAccount.batchDraft, mediaItems: [sampleVideo] },
        }))
      })
      assert.equal(mediaSlot.getAttribute('data-filled'), 'true')
      assert.equal(host.querySelector('[data-media-count="true"]')?.textContent.trim(), '已添加 1 个视频')
      assert.equal(mediaSlot.textContent.includes(zh.pubDropTitle), false)
      assert.ok(mediaSlot.querySelector('.omnimux-social-media-strip .omnimux-social-media-thumb'))
      assert.equal(host.querySelector('[data-media-requirement="true"]'), null)

      await act(async () => {
        fireDrag(mediaSlot, 'dragenter', { types: ['Files'] })
      })
      assert.ok(mediaSlot.querySelector('[data-media-drag-overlay="true"]')?.textContent.includes(zh.pubDropActiveReplaceVideo))

      // Drop triggers upload and clears dragging state
      await act(async () => {
        fireDrag(mediaSlot, 'drop', {
          types: ['Files'],
          files: [new dom.window.File(['mp4'], 'next.mp4', { type: 'video/mp4' })],
        })
      })
      assert.equal(mediaSlot.getAttribute('data-dragging'), 'false')
      assert.deepEqual(droppedCalls[0], { count: 1, scope: 'batch', mode: 'video' })

      // Image mode filled state with 2 images -> count & add-image drag overlay
      await act(async () => {
        root.render(h(PublishComposer, {
          ...withAccount,
          selectedAccounts: [{ id: 'a2', platform: 'xhs', handle: '@xhs', status: 'active', loginState: 'logged_in' }],
          batchDraft: { ...withAccount.batchDraft, mode: 'image', mediaItems: sampleImgs },
        }))
      })
      assert.equal(host.querySelector('[data-media-count="true"]')?.textContent.trim(), '已添加 2 张图片')
      assert.equal(mediaSlot.querySelectorAll('.omnimux-social-media-thumb').length, 2)
      assert.equal(mediaSlot.querySelectorAll('.omnimux-social-media-thumb[data-media-kind="image"]').length, 2)
      await act(async () => {
        fireDrag(mediaSlot, 'dragenter', { types: ['Files'] })
      })
      assert.ok(mediaSlot.querySelector('[data-media-drag-overlay="true"]')?.textContent.includes(zh.pubDropActiveAddImage))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('renders 136x176 video twin card with Play preview modal, auto-closes when removed, and simplifies default cover metadata', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const removedIndices = []
    const sampleVideo = { sha256: 'v'.repeat(64), kind: 'video', fileName: 'portrait_demo.mp4', bytes: 2048 * 1024 }
    const sampleAutoCover = { sha256: 'c'.repeat(64), kind: 'image', fileName: 'first.jpg', width: 1280, height: 720, bytes: 1024 }

    const baseProps = {
      selectedAccounts: [{ id: 'a1', platform: 'douyin', handle: '@dy', status: 'active', loginState: 'logged_in' }],
      activeEditorTarget: 'batch',
      onSelectEditorTarget: () => {},
      onOpenAccountDrawer: () => {},
      batchDraft: {
        ...draftState.createEmptyBatchDraft('douyin'),
        mode: 'video',
        mediaItems: [sampleVideo],
        coverMode: 'default',
        autoCover: sampleAutoCover,
      },
      accountOverrides: {},
      onUpdateActiveDraft: () => {},
      onRemoveMediaItem: (idx) => { removedIndices.push(idx) },
      t: tZh,
    }

    try {
      await act(async () => { root.render(h(PublishComposer, baseProps)) })

      // Video card uses data-media-kind="video" + centered Play trigger
      const videoCard = host.querySelector('.omnimux-social-media-thumb[data-media-kind="video"]')
      assert.ok(videoCard)
      assert.equal(videoCard.querySelector('.omnimux-social-media-thumb-meta'), null)
      assert.ok(videoCard.textContent.includes('portrait_demo.mp4'))

      // Cover panel simplifies metadata (no redundant '已提取视频首帧' line & no overlay sticker) & keeps dimensions + crop button
      const coverPanel = host.querySelector('[data-cover-auto-panel="true"]')
      assert.ok(coverPanel)
      assert.equal(coverPanel.textContent.includes('已提取视频首帧'), false)
      assert.ok(coverPanel.textContent.includes('1280 × 720'))
      assert.ok(coverPanel.querySelector('[data-cover-action="crop-auto"]'))
      assert.equal(coverPanel.querySelector('.omnimux-social-cover-badge'), null)

      // Clicking remove button calls onRemoveMediaItem without opening video preview modal
      const removeBtn = videoCard.querySelector('.omnimux-social-media-thumb-remove')
      await act(async () => { removeBtn.click() })
      assert.deepEqual(removedIndices, [0])
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Clicking centered Play button opens video preview modal with <video controls>
      const playBtn = videoCard.querySelector('[data-video-preview-trigger="true"]')
      assert.ok(playBtn)
      await act(async () => { playBtn.click() })
      const previewWrap = document.querySelector('[data-video-preview-modal="true"]')
      assert.ok(previewWrap)
      const player = previewWrap.querySelector('video[data-video-preview-player="true"]')
      assert.ok(player)
      assert.equal(player.hasAttribute('controls'), true)
      assert.ok(document.querySelector(`[role="dialog"] button[aria-label="${zh.close}"]`))

      // Close modal via close button
      const closeBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === zh.close)
      assert.ok(closeBtn)
      await act(async () => { closeBtn.click() })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Removing video while preview modal is open auto-closes modal
      await act(async () => { playBtn.click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))
      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          batchDraft: { ...baseProps.batchDraft, mediaItems: [], autoCover: null },
        }))
      })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Becoming inactive (e.g. workbench/tab hidden) immediately clears preview modal and keeps it closed on resume
      await act(async () => { root.render(h(PublishComposer, baseProps)) })
      await act(async () => { host.querySelector('[data-video-preview-trigger="true"]').click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))
      await act(async () => { root.render(h(PublishComposer, { ...baseProps, active: false })) })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)
      await act(async () => { root.render(h(PublishComposer, { ...baseProps, active: true })) })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Switching mode from video -> image auto-closes preview modal
      await act(async () => { host.querySelector('[data-video-preview-trigger="true"]').click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))
      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          batchDraft: { ...baseProps.batchDraft, mode: 'image' },
        }))
      })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Replacing current video with a different video auto-closes preview modal
      await act(async () => { root.render(h(PublishComposer, baseProps)) })
      await act(async () => { host.querySelector('[data-video-preview-trigger="true"]').click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))
      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          batchDraft: {
            ...baseProps.batchDraft,
            mediaItems: [{ sha256: 'w'.repeat(64), kind: 'video', fileName: 'replacement.mp4', bytes: 1024 }],
          },
        }))
      })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)

      // Switching targetScope from batch -> account sharing inherited video auto-closes preview modal
      await act(async () => { root.render(h(PublishComposer, baseProps)) })
      await act(async () => { host.querySelector('[data-video-preview-trigger="true"]').click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))
      await act(async () => {
        root.render(h(PublishComposer, { ...baseProps, activeEditorTarget: 'a1' }))
      })
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('closes portaled video preview modal from PublishHubTab when stageVisible or active turns false', async () => {
    const origFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      if (String(url).includes('/publish/media/upload')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: { sha256: 'z'.repeat(64), kind: 'video', fileName: 'stage-check.mp4', bytes: 4096 },
          }),
        }
      }
      return { ok: true, status: 200, text: async () => '{}' }
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const accounts = [{ id: 'acc_dy', platform: 'douyin', handle: '@dy', status: 'active', loginState: 'logged_in' }]

    try {
      await act(async () => {
        root.render(h(PublishHubTab, {
          active: true,
          stageVisible: true,
          accounts,
          publishRecords: [],
          t: tZh,
          notify: () => {},
          reloadAll: async () => {},
          extractVideoFirstFrame: () => Promise.resolve({
            file: new dom.window.File(['jpg'], 'first.jpg', { type: 'image/jpeg' }),
            width: 320,
            height: 180,
          }),
        }))
      })
      await flushUi()

      const composeTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('撰写内容'))
      if (composeTab && composeTab.getAttribute('aria-selected') !== 'true') {
        await act(async () => { composeTab.click() })
        await flushUi()
      }

      const mediaInput = host.querySelector('input[data-media-file-input="true"]')
      assert.ok(mediaInput)
      attachFakeFileList(mediaInput, [new dom.window.File(['mp4'], 'stage-check.mp4', { type: 'video/mp4' })])
      await act(async () => {
        mediaInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      await flushUi()

      const playBtn = host.querySelector('[data-video-preview-trigger="true"]')
      assert.ok(playBtn)
      await act(async () => { playBtn.click() })
      assert.ok(document.querySelector('[data-video-preview-modal="true"]'))

      // Hiding workbench stage (stageVisible: false) must dismiss portaled preview modal
      await act(async () => {
        root.render(h(PublishHubTab, {
          active: true,
          stageVisible: false,
          accounts,
          publishRecords: [],
          t: tZh,
          notify: () => {},
          reloadAll: async () => {},
        }))
      })
      await flushUi()
      assert.equal(document.querySelector('[data-video-preview-modal="true"]'), null)
    } finally {
      globalThis.fetch = origFetch
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('auto-extracts first frame, aborts stale extraction on media removal, retries on failure, and rejects non-image cover', async () => {
    const origFetch = globalThis.fetch
    let uploadCounter = 0
    const notices = []

    globalThis.fetch = async (url) => {
      const s = String(url)
      if (s.includes('/publish/media/upload')) {
        uploadCounter += 1
        const name = s.includes('upload') ? `file_${uploadCounter}` : 'm'
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: uploadCounter === 1
              ? { sha256: 'v'.repeat(64), kind: 'video', fileName: 'demo.mp4', bytes: 2048 }
              : { sha256: 'c'.repeat(64), kind: 'image', fileName: `${name}.jpg`, bytes: 512 },
          }),
        }
      }
      if (s.includes('/omnimux/assets/library/preview')) {
        return {
          ok: true,
          status: 200,
          blob: async () => new dom.window.Blob(['png'], { type: 'image/png' }),
        }
      }
      if (s.includes('/omnimux/assets/library')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            assets: [{
              id: 'lib_cov',
              name: 'Studio Poster',
              type: 'scene',
              tags: ['Poster'],
              files: [{ id: 'fc1', original_name: 'poster.png', real_path: '', kind: 'file', size: 1200, visible: true }],
            }],
          }),
        }
      }
      return { ok: true, status: 200, text: async () => '{}' }
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)

    let firstDeferred
    let abortObserved = false
    let extractAttempts = 0
    const mockExtract = (_url, { signal }) => {
      extractAttempts += 1
      if (extractAttempts === 1) {
        return new Promise((resolve) => {
          firstDeferred = resolve
          signal?.addEventListener('abort', () => { abortObserved = true }, { once: true })
        })
      }
      if (extractAttempts === 2) {
        return Promise.reject(new Error('decode glitch'))
      }
      return Promise.resolve({
        file: new dom.window.File(['jpg'], 'auto-first.jpg', { type: 'image/jpeg' }),
        width: 1280,
        height: 720,
      })
    }

    const accounts = [
      { id: 'acc_dy', platform: 'douyin', handle: '@dy', status: 'active', loginState: 'logged_in' },
      { id: 'acc_dy_2', platform: 'douyin', handle: '@dy_backup', status: 'active', loginState: 'logged_in' },
    ]

    try {
      await act(async () => {
        root.render(h(PublishHubTab, {
          accounts,
          publishRecords: [],
          t: tZh,
          notify: (msg, isError) => notices.push({ msg, isError }),
          reloadAll: async () => {},
          extractVideoFirstFrame: mockExtract,
        }))
      })
      await flushUi()

      // Switch into compose tab and select Douyin account in drawer (2 accounts keep rail visible for mid-upload removal test)
      const composeTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes('撰写内容'))
      if (composeTab && composeTab.getAttribute('aria-selected') !== 'true') {
        await act(async () => { composeTab.click() })
        await flushUi()
      }
      const drawerEl = document.body.querySelector('[data-account-drawer="true"]')
      if (drawerEl) {
        const chk = drawerEl.querySelector('[data-account-id="acc_dy"] input[type="checkbox"]')
        if (chk) await act(async () => { chk.click() })
        const confirmDrawer = document.body.querySelector('[data-drawer-confirm-accounts="true"]')
        if (confirmDrawer) await act(async () => { confirmDrawer.click() })
        await flushUi()
      }

      // Upload a video via primary input
      const mediaInput = host.querySelector('input[data-media-file-input="true"]')
      assert.ok(mediaInput)
      attachFakeFileList(mediaInput, [new dom.window.File(['mp4'], 'clip.mp4', { type: 'video/mp4' })])
      await act(async () => {
        mediaInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      await flushUi()
      assert.equal(extractAttempts, 1)

      // Cancel in-flight extraction by removing the video before deferred resolves
      const removeMediaBtn = host.querySelector('.omnimux-social-media-thumb-remove')
      assert.ok(removeMediaBtn)
      await act(async () => { removeMediaBtn.click() })
      assert.equal(abortObserved, true)

      // Late resolution of aborted extraction MUST NOT set autoCover
      firstDeferred({
        file: new dom.window.File(['late'], 'late.jpg', { type: 'image/jpeg' }),
        width: 640,
        height: 360,
      })
      await flushUi()
      assert.equal(host.querySelector('[data-cover-auto-panel="true"]'), null)

      // Re-upload video -> attempt #2 fails cleanly -> Retry button succeeds on attempt #3
      uploadCounter = 0
      attachFakeFileList(mediaInput, [new dom.window.File(['mp4'], 'clip2.mp4', { type: 'video/mp4' })])
      await act(async () => {
        mediaInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      await flushUi()
      assert.ok(host.querySelector('[data-cover-extract-failed="true"]'))

      const retryBtn = host.querySelector('[data-cover-action="retry-auto"]')
      assert.ok(retryBtn)
      await act(async () => { retryBtn.click() })
      await flushUi()
      assert.equal(extractAttempts, 3)
      assert.ok(host.querySelector('[data-cover-auto-panel="true"] img.omnimux-social-cover-img'))
      assert.ok(host.textContent.includes('1280 × 720'))

      // Switch to custom cover and verify invalid .gif file rejection + Asset Library cover selection + removal
      const customBtn = host.querySelector('[data-cover-mode-option="custom"]')
      await act(async () => { customBtn.click() })

      const coverInput = host.querySelector('input[data-cover-file-input="true"]')
      attachFakeFileList(coverInput, [new dom.window.File(['gif'], 'bad.gif', { type: 'image/gif' })])
      await act(async () => {
        coverInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      assert.ok(notices.some((n) => n.isError && n.msg === zh.pubCoverImageOnlyError))
      assert.equal(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'false')

      // Pick cover from Asset Library
      const libCoverBtn = host.querySelector('[data-cover-action="library"]')
      await act(async () => { libCoverBtn.click() })
      await flushUi()
      const posterCard = [...host.querySelectorAll('.omx-asset-pick-card, [role="checkbox"]')].find((el) => el.textContent.includes('Studio Poster'))
      assert.ok(posterCard)
      await act(async () => { posterCard.click() })
      const confirmAddBtn = [...host.querySelectorAll('button')].find((el) => el.textContent.includes('确认添加'))
      await act(async () => { confirmAddBtn.click() })
      await flushUi()

      assert.equal(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'true')
      const removeCoverBtn = host.querySelector('[data-remove-cover="true"]')
      assert.ok(removeCoverBtn)
      await act(async () => { removeCoverBtn.click() })
      assert.equal(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'false')

      // Removing an account during in-flight cover upload MUST reset uploadingCover and discard late resolution
      let holdCoverUpload
      globalThis.fetch = async (url) => {
        if (String(url).includes('/publish/media/upload')) {
          return new Promise((resolve) => { holdCoverUpload = resolve })
        }
        return { ok: true, status: 200, text: async () => '{}' }
      }
      attachFakeFileList(coverInput, [new dom.window.File(['png'], 'slow-cover.png', { type: 'image/png' })])
      await act(async () => {
        coverInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      assert.equal(host.querySelector('[data-cover-action="local"]')?.disabled, true)
      const removeAccBtn = host.querySelector('[data-remove-rail-account="acc_dy"]')
      assert.ok(removeAccBtn)
      await act(async () => { removeAccBtn.click() })
      assert.equal(host.querySelector('[data-cover-action="local"]')?.disabled, false)
      holdCoverUpload({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, media: { sha256: 'f'.repeat(64), kind: 'image', fileName: 'late.png', bytes: 256 } }),
      })
      await flushUi()
      assert.equal(host.querySelector('[data-cover-custom-preview="true"]')?.getAttribute('data-filled'), 'false')
    } finally {
      globalThis.fetch = origFetch
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})

describe('PublishWorkThumb & PublishRecordDrawer cover display', () => {
  it('renders custom cover thumbnail for video records and displays cover section in drawer', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    const rec = {
      id: 'pub_cover_1',
      platform: 'douyin',
      mode: 'video',
      title: 'Covered Video',
      caption: 'Desc',
      visibility: 'public',
      status: 'draft',
      media: [{ sha256: 'v'.repeat(64), kind: 'video', fileName: 'clip.mp4', bytes: 1024 }],
      coverMode: 'custom',
      cover: { sha256: 'c'.repeat(64), kind: 'image', fileName: 'my-cover.jpg', bytes: 512 },
      tasks: [{ id: 'pt_1', handle: '@dy', status: 'draft' }],
    }

    try {
      await act(async () => {
        root.render(h('div', null,
          h(PublishWorkThumb, { record: rec, t: tZh }),
          h(PublishRecordDrawer, { record: rec, inflightKeys: new Set(), onClose: () => {}, t: tZh }),
        ))
      })
      const thumbImg = host.querySelector('img.omnimux-social-pub-thumb-media')
      assert.ok(thumbImg)
      assert.ok(thumbImg.getAttribute('src')?.includes('c'.repeat(64)))
      assert.ok(document.body.textContent.includes(zh.pubDetailCoverTitle))
      assert.ok(document.body.textContent.includes('my-cover.jpg'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
