/**
 * E2E 回归测试：创作页列表卡片单、双、三视图与椭圆裁切修复（Issue #1506）
 *
 * 使用真实 ProjectPagesTab、真实 dsh-ui-kit <Button> 与真实 WORKFLOW_CSS/FOLDER_STYLES 校验：
 * 1. empty / document / audio / single / double / triple / loading 布局模式与 tile 数量；
 * 2. 4+ 可视素材截断为 3 项（triple）；3 项中 1 项不可用降级为双视图（double）；全部不可用回退 unavailable；
 * 3. .omnimux-page-open 具备 squircle 契约类名且 <button> 内不含 <div>（UI12a）；
 * 4. 菜单展开、Escape 关闭、重命名与删除回调正常工作，卡片不设 overflow: hidden 裁切菜单；
 * 5. ProjectFolderCard 顶层文件夹封面组件保持隔离未受影响。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dshPrimitivesForTest, installPrimitiveDom } from '../../../scripts/test-fixtures/dsh-primitives.mjs'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zh } from '../src/client/locales.js'

const require = createRequire(import.meta.url)
const React = require('react')
const here = dirname(fileURLToPath(import.meta.url))

const CSS_STUB = 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) })'

async function loadPagesTabModule() {
  const result = await build({
    absWorkingDir: resolve(here, '..'),
    entryPoints: [resolve(here, '../src/client/projects/ProjectPagesTab.jsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    logLevel: 'silent',
    plugins: [dshPrimitivesForTest(), {
      name: 'page-card-e2e-seams',
      setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: CSS_STUB, loader: 'js' }))
      },
    }],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

async function loadFolderCardModule() {
  const result = await build({
    absWorkingDir: resolve(here, '..'),
    entryPoints: [resolve(here, '../src/client/projects/ProjectFolderCard.jsx')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    logLevel: 'silent',
    plugins: [dshPrimitivesForTest(), {
      name: 'folder-card-e2e-seams',
      setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: CSS_STUB, loader: 'js' }))
      },
    }],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}

async function withDom(fn) {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    pretendToBeVisual: true,
    url: 'http://localhost/',
  })
  const restoreDom = installPrimitiveDom(dom.window)
  const defineGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  const prevIO = globalThis.IntersectionObserver
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  defineGlobal('window', dom.window)
  defineGlobal('document', dom.window.document)
  defineGlobal('navigator', dom.window.navigator)
  defineGlobal('localStorage', dom.window.localStorage)
  defineGlobal('CustomEvent', dom.window.CustomEvent)
  defineGlobal('Event', dom.window.Event)
  defineGlobal('MouseEvent', dom.window.MouseEvent)
  defineGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  defineGlobal('PointerEvent', dom.window.PointerEvent || dom.window.MouseEvent)
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }

  const reactDomClient = require('react-dom/client')
  const { act } = require('react')
  const container = document.getElementById('root')
  const root = reactDomClient.createRoot(container)
  const t = (key) => zh[key] || key

  try {
    await fn({ dom, act, container, root, t })
  } finally {
    await act(async () => root.unmount())
    restoreDom()
    dom.window.close()
    delete globalThis.window
    delete globalThis.document
    if (prevNavigatorDesc) Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc)
    else delete globalThis.navigator
    delete globalThis.localStorage
    delete globalThis.CustomEvent
    delete globalThis.Event
    delete globalThis.MouseEvent
    delete globalThis.KeyboardEvent
    delete globalThis.PointerEvent
    if (prevIO === undefined) delete globalThis.IntersectionObserver
    else globalThis.IntersectionObserver = prevIO
  }
}

test('E2E: 创作页卡片按 0/1/2/3/4+ 素材与不可用过滤渲染对应布局，且消除胶囊按钮与嵌套 div', async () => {
  const { WORKFLOW_CSS } = await import('../src/client/styles.js')
  const { FOLDER_STYLES } = await import('../src/client/projects/folderStyles.js')

  const img = (n) => ({ kind: 'image', nodeId: `img_${n}`, mediaUrl: `https://example.test/${n}.png`, thumbnailUrl: `https://example.test/${n}.png`, sourceRevision: `rev_${n}` })

  const pages = [
    { id: 'pg_empty', title: '空画布页', updatedAt: '2026-12-30T00:00:00.000Z', cover: { kind: 'empty' } },
    { id: 'pg_doc', title: '脚本草稿页', updatedAt: '2026-12-29T00:00:00.000Z', cover: { kind: 'document' } },
    { id: 'pg_audio', title: '旁白音频页', updatedAt: '2026-12-28T00:00:00.000Z', cover: { kind: 'audio', mediaUrl: 'https://example.test/a.wav' } },
    { id: 'pg_single', title: '单素材页', updatedAt: '2026-12-27T00:00:00.000Z', cover: { kind: 'image', mediaUrl: 'https://example.test/s.png', items: [img('s')] } },
    { id: 'pg_legacy', title: '旧单封面兼容页', updatedAt: '2026-12-26T00:00:00.000Z', cover: { kind: 'image', mediaUrl: 'https://example.test/leg.png', thumbnailUrl: 'https://example.test/leg.png' } },
    { id: 'pg_double', title: '双视图页', updatedAt: '2026-12-25T00:00:00.000Z', cover: { kind: 'image', items: [img('d1'), img('d2')] } },
    { id: 'pg_triple', title: '三视图页', updatedAt: '2026-12-24T00:00:00.000Z', cover: { kind: 'image', items: [img('t1'), img('t2'), img('t3')] } },
    { id: 'pg_quad', title: '四素材上限页', updatedAt: '2026-12-23T00:00:00.000Z', cover: { kind: 'image', items: [img('q1'), img('q2'), img('q3'), img('q4')] } },
    { id: 'pg_degraded', title: '部分不可用降级页', updatedAt: '2026-12-22T00:00:00.000Z', cover: { kind: 'image', items: [img('ok1'), { ...img('bad'), unavailable: true }, img('ok2')] } },
    { id: 'pg_all_bad', title: '全部不可用页', updatedAt: '2026-12-21T00:00:00.000Z', cover: { kind: 'image', unavailable: true, items: [{ ...img('x1'), unavailable: true }] } },
    { id: 'pg_items_only_bad', title: '仅子项不可用页', updatedAt: '2026-12-21T00:00:00.000Z', cover: { kind: 'image', items: [{ ...img('x2'), unavailable: true }] } },
    { id: 'pg_audio_bad', title: '音频不可用页', updatedAt: '2026-12-21T00:00:00.000Z', cover: { kind: 'audio', unavailable: true } },
    { id: 'pg_audio_mixed', title: '音视频混合页', updatedAt: '2026-12-21T00:00:00.000Z', cover: { kind: 'audio', mediaUrl: 'https://example.test/a.wav', items: [img('m1'), { kind: 'video', nodeId: 'v1', thumbnailUrl: 'https://example.test/v1.jpg', sourceRevision: 'vr1' }] } },
    { id: 'pg_null', title: '空对象封面页', updatedAt: '2026-12-20T00:00:00.000Z', cover: null },
    { id: 'pg_loading', title: '元数据加载页', updatedAt: '2026-12-20T00:00:00.000Z' },
  ]

  const events = []
  await withDom(async ({ act, container, root, t }) => {
    const { ProjectPagesTab } = await loadPagesTabModule()
    await act(async () => {
      root.render(React.createElement(ProjectPagesTab, {
        pages,
        activePageId: 'pg_single',
        onOpenPage: (page) => events.push(['open', page.id]),
        onRenamePage: (page) => events.push(['rename', page.id]),
        onDeletePage: (page) => events.push(['delete', page.id]),
        t,
      }))
    })

    const cards = [...container.querySelectorAll('.omnimux-page-card')]
    assert.equal(cards.length, pages.length, '必须渲染全部创作页卡片')

    const expected = [
      ['empty', 0],
      ['document', 0],
      ['audio', 1],
      ['single', 1],
      ['single', 1],
      ['double', 2],
      ['triple', 3],
      ['triple', 3],
      ['double', 2],
      ['unavailable', 0],
      ['unavailable', 0],
      ['unavailable', 0],
      ['double', 2],
      ['empty', 0],
      ['loading', 1],
    ]

    expected.forEach(([layout, tileCount], idx) => {
      const card = cards[idx]
      const cover = card.querySelector('.omnimux-page-cover')
      assert.equal(cover.getAttribute('data-cover-layout'), layout, `${pages[idx].title} 布局应为 ${layout}`)
      assert.equal(card.querySelectorAll('.omnimux-page-cover-tile').length, tileCount, `${pages[idx].title} 瓦片数应为 ${tileCount}`)

      const openBtn = card.querySelector('button.omnimux-page-open')
      assert.equal([...openBtn.classList].some((cls) => /(?:^|-)squircle$/i.test(cls)), true, `${pages[idx].title} 打开按钮必须显式使用 squircle`)
      assert.equal([...openBtn.classList].some((cls) => /(?:^|-)pill$/i.test(cls)), false, `${pages[idx].title} 打开按钮不得使用 pill`)
      assert.equal(openBtn.querySelectorAll('div').length, 0, `${pages[idx].title} button 内严禁嵌套 div`)
    })

    // 音频不可用不得误显示文档图标路径（M17 8h22...）
    assert.equal(cards[11].querySelector('svg path')?.getAttribute('d'), 'M12 32h4M20 22v20M28 14v36M36 24v16M44 18v28M52 30v4')

    // 校验样式表契约：防止胶囊圆角回退、焦点环权重打平、网格行高缺失与菜单裁切
    assert.match(WORKFLOW_CSS, /\.omnimux-page-card\s*\{[^}]*overflow:\s*visible;/)
    assert.match(WORKFLOW_CSS, /\.omnimux-page-card\s*\{[^}]*gap:\s*0;/)
    assert.match(WORKFLOW_CSS, /\.omnimux-page-card-cover\s*\{[^}]*aspect-ratio:\s*4\s*\/\s*3;/)
    assert.match(WORKFLOW_CSS, /@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.omnimux-page-card:active:not\(\.omnimux-page-card--skeleton\):not\(\.omnimux-page-card--opening\)/)
    assert.match(FOLDER_STYLES, /\.omnimux-page-card\s+button\.omnimux-page-open\s*\{[^}]*border-radius:\s*0;/)
    assert.match(FOLDER_STYLES, /\.omnimux-page-card\s+button\.omnimux-page-open:focus-visible\s*\{[^}]*outline-offset:\s*-2px;/)
    assert.match(FOLDER_STYLES, /\.omnimux-page-cover\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\);/)
    assert.match(FOLDER_STYLES, /\.omnimux-page-cover--double\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/)
    assert.match(FOLDER_STYLES, /\.omnimux-page-cover--triple\s*\{\s*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/)

    // 验证卡片点击与菜单打开/Escape/重命名/删除交互链路
    await act(async () => { cards[3].querySelector('.omnimux-page-open').click() })
    assert.deepEqual(events[0], ['open', 'pg_single'])

    const moreBtn = cards[6].querySelector('.omnimux-page-more')
    await act(async () => { moreBtn.click() })
    assert.equal(cards[6].getAttribute('data-menu-open'), 'true')
    const menu = cards[6].querySelector('[role="menu"]')
    assert.equal(Boolean(menu), true)

    await act(async () => {
      menu.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(cards[6].querySelector('[role="menu"]'), null, 'Escape 必须关闭操作菜单')

    await act(async () => { moreBtn.click() })
    const menuItems = [...cards[6].querySelectorAll('[role="menuitem"]')]
    await act(async () => { menuItems[0].click() })
    await act(async () => { moreBtn.click() })
    await act(async () => { cards[6].querySelectorAll('[role="menuitem"]')[1].click() })
    assert.deepEqual(events.slice(1), [['rename', 'pg_triple'], ['delete', 'pg_triple']])
  })
})

test('E2E: 顶层 ProjectFolderCard 保持既有单封面结构不受创作页多视图影响', async () => {
  await withDom(async ({ act, container, root, t }) => {
    const { ProjectFolderCard } = await loadFolderCardModule()
    await act(async () => {
      root.render(React.createElement(ProjectFolderCard, {
        project: {
          id: 'proj_1',
          title: '顶层文件夹',
          updatedAt: '2026-12-30T00:00:00.000Z',
          pages: [{ id: 'p1', canvasWorkspaceId: 'ws_1' }],
          cover: {
            kind: 'image',
            mediaUrl: 'https://example.test/1.png',
            items: [
              { kind: 'image', mediaUrl: 'https://example.test/1.png' },
              { kind: 'image', mediaUrl: 'https://example.test/2.png' },
              { kind: 'image', mediaUrl: 'https://example.test/3.png' },
            ],
          },
        },
        onOpen() {},
        onRename() {},
        onRemove() {},
        onPurge() {},
        t,
      }))
    })

    assert.equal(container.querySelectorAll('.omnimux-folder-sheet--front').length, 1)
    assert.equal(container.querySelectorAll('.omnimux-page-cover').length, 0)
    assert.equal(container.querySelectorAll('.omnimux-page-cover-tile').length, 0)
  })
})
