/**
 * 「项目」页「AI应用」分类的端到端旅程（Issue #1964）。
 *
 * 与 `src/client/projects/projectLibraryPage.apps.test.mjs` 的分工：
 * 单测逐个钉契约，本文件把 7 条用户旅程**按真实顺序连成一次会话**跑完，
 * 断言跨步骤才成立的连续性（切分类→空态→播种→网格→过滤→开标签页→菜单→
 * 删除（取消/确认）→编辑回画布），并只使用「工作树隔离 Web 预演」中实测到的
 * 定位器与 DOM 结构（见 docs/evidence/ai-app-library-journeys.json）：
 *
 *   - 分类栏：`.omnimux-workflow-library-filter [role="tab"]`，三项，第二项 disabled
 *   - 卡片：`.dshUk-MediaCard-card.omnimux-workflow-app-card[role="button"]`
 *   - 更多：`.dshUk-MediaCard-titleRow > .dshUk-MediaCard-titleActions > button.omnimux-workflow-app-card-more[aria-haspopup="menu"]`
 *   - 菜单：`document.body` 下的 `[role="menu"]`（portal），项为 `[role="menuitem"]`
 *   - 二次确认：`.dshUk-Dialog-dialog`，按钮文案来自真实字典
 *   - 空态：`.omnimux-workflow-library-empty-title` / `-empty-sub`
 *   - 数据源：`localStorage['omnimux_apps_manifests']`；应用标签页 id `app_<appId>`
 *
 * 运行：`node --test tests/ai-app-library.e2e.test.mjs`（已并入包内 `test` 脚本）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dshPrimitivesForTest, installPrimitiveDom } from '../../../scripts/test-fixtures/dsh-primitives.mjs'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zh } from '../src/client/locales.js'
import { WORKFLOW_CSS } from '../src/client/styles.js'
import { APP_MANIFESTS_STORAGE_KEY, APP_TAB_ID_PREFIX } from '../src/client/projects/appLibrary.js'
import { APP_TAB_ID } from '../src/client/projects/projectCanvas.js'

const require = createRequire(import.meta.url)
const React = require('react')
const here = dirname(fileURLToPath(import.meta.url))

const CSS_STUB = 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) })'

const API_STUB = `
exports.listProjects = async () => ({ ok: true, body: { projects: (globalThis.__testProjects || []).map((p) => ({ ...p, path: p.path || ('/tmp/' + p.id) })) } })
exports.getProject = async () => ({ ok: false })
exports.renameProject = async () => ({ ok: true })
exports.deleteProject = async () => ({ ok: true })
exports.createProjectPage = async () => ({ ok: true })
exports.updateProjectPage = async () => ({ ok: true })
exports.deleteProjectPage = async () => ({ ok: true })
exports.fetchProjectFiles = async () => ({ ok: false })
exports.mkdirProjectFile = async () => ({ ok: false })
exports.uploadProjectFiles = async () => ({ ok: false })
`

const API_CLIENT_STUB = `
exports.getWorkspaceAssets = async () => ({ ok: false })
exports.mkdirWorkspaceAsset = async () => ({ ok: false })
exports.ingestWorkspaceAssets = async () => ({ ok: false })
exports.pickLocalFiles = async () => ({ ok: false, body: { paths: [] } })
`

const NEW_PROJECT_STUB = `
exports.createProjectSession = async () => ({ id: 'sess-1' })
exports.dismissProductStage = () => {}
exports.runNewProject = async () => ({ ok: true })
`

/**
 * 一次构建出「库页 + 应用标签页 + 侧栏通道」的**同一个**模块图。
 *
 * 生产里它们是同一个 `lib/client.js`，模块级状态（应用标签页登记表）天然共享；
 * 拆成多个 entry 会各拿一份模块实例，让「标签页登记 → 按宿主 id 关闭」这条链路
 * 在测试里假失败。所以这里用 stdin 合成单一入口。
 */
const ENTRY_SOURCE = `
export { ProjectLibraryPage, WORKFLOW_LIBRARY_TAB_ID } from './ProjectLibraryPage.jsx'
export { AppTab, readCachedManifest } from './AppTab.jsx'
export { bindNativeSidebar, openAppTab, closeAppTab, APP_TAB_ID } from './projectCanvas.js'
export { resetOpenAppTabs, openAppTabIdFor, appIdOfOpenAppTab } from './appLibrary.js'
`

let pageModule = null

async function loadPage() {
  if (pageModule) return pageModule
  const result = await build({
    absWorkingDir: resolve(here, '..'),
    stdin: {
      contents: ENTRY_SOURCE,
      resolveDir: resolve(here, '..', 'src', 'client', 'projects'),
      sourcefile: 'ai-app-library.e2e.entry.js',
      loader: 'js',
    },
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client'],
    logLevel: 'silent',
    plugins: [dshPrimitivesForTest(), {
      name: 'page-seams',
      setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, () => ({ contents: CSS_STUB, loader: 'js' }))
        builder.onResolve({ filter: /(^|\/)api\.js$/ }, () => ({ path: 'api-seam', namespace: 'seam' }))
        builder.onResolve({ filter: /bridge\/apiClient\.ts$/ }, () => ({ path: 'apiclient-seam', namespace: 'seam' }))
        builder.onResolve({ filter: /newProject\.js$/ }, () => ({ path: 'newproject-seam', namespace: 'seam' }))
        builder.onLoad({ filter: /.*/, namespace: 'seam' }, (args) => {
          if (args.path === 'api-seam') return { contents: API_STUB, loader: 'js' }
          if (args.path === 'apiclient-seam') return { contents: API_CLIENT_STUB, loader: 'js' }
          if (args.path === 'newproject-seam') return { contents: NEW_PROJECT_STUB, loader: 'js' }
          return undefined
        })
      },
    }],
  })
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  pageModule = mod.exports
  return pageModule
}

/** 原生右侧栏服务桩：记录 openTab / close / updateTab（overlay）。 */
function makeSidebar() {
  const opened = []
  const closed = []
  const updated = []
  const openTabsList = []
  const overlays = new Map()
  let nextSeq = 1
  const sidebarRight = {
    mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
    openTabs: { getSnapshot: () => [...openTabsList], subscribe: () => () => {} },
    active: () => {
      const last = openTabsList.at(-1)
      return last ? { id: last.tabId, kind: last.kind } : undefined
    },
    isExpanded: () => true,
    openTab: (kind, opts) => {
      const params = opts?.params || {}
      const tabId = `native-tab-${nextSeq++}`
      openTabsList.push({ sessionId: 'sess-1', tabId, kind })
      if (params.meta) overlays.set(tabId, { meta: { ...params.meta }, title: params.title })
      opened.push({ kind, tabId, seed: { type: kind, ...params }, scope: params.scope })
    },
    close: (id) => {
      closed.push(id)
      const idx = openTabsList.findIndex((row) => row.tabId === id)
      if (idx >= 0) openTabsList.splice(idx, 1)
    },
    focus: () => {},
  }
  const sidebarRightTabs = { get: (id) => ({ id: `omnimux-tab:${id}`, kind: id }) }
  return {
    opened,
    closed,
    updated,
    openTabsList,
    overlays,
    sidebarRight,
    sidebarRightTabs,
    workbench: {
      updateTab: (id, patch) => {
        updated.push({ id, patch })
        const prev = overlays.get(id) || {}
        overlays.set(id, {
          ...prev,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.meta ? { meta: { ...(prev.meta || {}), ...patch.meta } } : {}),
        })
        return true
      },
      getTabOverlay: (id) => overlays.get(id),
    },
  }
}

/** jsdom + 宿主全局的最小真实环境（库页与应用标签页共用同一套）。 */
function createDomEnv(sidebar, fetchImpl = null) {
  assert.equal(typeof (fetchImpl ?? (() => {})), 'function', '内置清单 fetch 桩必须是函数或 null')
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
  const restoreDom = installPrimitiveDom(dom.window)
  const defineGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  defineGlobal('window', dom.window)
  defineGlobal('document', dom.window.document)
  defineGlobal('navigator', dom.window.navigator)
  defineGlobal('localStorage', dom.window.localStorage)
  defineGlobal('CustomEvent', dom.window.CustomEvent)
  defineGlobal('Event', dom.window.Event)
  defineGlobal('MouseEvent', dom.window.MouseEvent)
  defineGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  defineGlobal('PointerEvent', dom.window.PointerEvent || dom.window.MouseEvent)
  // jsdom 不实现观察器 API，真实浏览器里有；按最小契约补空实现，不改变组件行为。
  class ObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  }
  defineGlobal('IntersectionObserver', ObserverStub)
  defineGlobal('ResizeObserver', ObserverStub)
  // 画布 tab 的比例逻辑会直接取这些宿主构造器 / 度量函数。
  defineGlobal('HTMLElement', dom.window.HTMLElement)
  defineGlobal('Element', dom.window.Element)
  defineGlobal('Node', dom.window.Node)
  defineGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  defineGlobal('requestAnimationFrame', dom.window.requestAnimationFrame.bind(dom.window))
  defineGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame.bind(dom.window))
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.__testProjects = [{ id: 'proj_alpha', title: '项目甲', path: '/tmp/proj_alpha', canvasWorkspaceIds: ['ws_alpha'], pages: [] }]
  // 严格零死接口守卫：任何对已下线 /omnimux-apps/ 的请求都会被记录并阻断；
  // AppTab 挂载时的常规目录请求返回空 JSON，避免在 try/catch 里产生噪声。
  const recordedFetches = []
  defineGlobal('fetch', fetchImpl ?? (async (url) => {
    const target = String(url)
    recordedFetches.push(target)
    if (target.includes('/omnimux-apps/')) {
      assert.fail(`不允许请求已下线的 omnimux-apps 接口: ${target}`)
    }
    return { ok: true, status: 200, async json() { return {} } }
  }))
  if (sidebar?.workbench) dom.window.__omnimuxWorkbench = sidebar.workbench
  return {
    dom,
    fetchCalls: recordedFetches,
    container: dom.window.document.getElementById('root'),
    teardown() {
      restoreDom()
      dom.window.close()
      for (const name of ['window', 'document', 'localStorage', 'CustomEvent', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'fetch']) delete globalThis[name]
      delete globalThis.__testProjects
    },
  }
}

async function mountPage({ sidebar, fetchImpl = null, t = (key) => zh[key] || key } = {}) {
  const env = createDomEnv(sidebar, fetchImpl)
  const { ProjectLibraryPage } = await loadPage()
  const reactDomClient = require('react-dom/client')
  const { act } = require('react')
  const root = reactDomClient.createRoot(env.container)
  await act(async () => {
    root.render(React.createElement(ProjectLibraryPage, {
      t,
      stage: { set() {} },
      store: null,
      visible: true,
      sessions: {
        create: async () => 'sess-1',
        open() {},
        list: {
          getSnapshot: () => ({
            current: 'sess-1',
            byId: { 'sess-1': { id: 'sess-1', cwd: '/tmp/proj_alpha', updatedAt: 1, blank: false } },
            archivedSessionIds: [],
          }),
          subscribe: () => () => {},
        },
      },
      workspaces: {
        create: async ({ path }) => ({ workspaceId: `ws_${path.split('/').pop() || 'created'}` }),
        list: {
          getSnapshot: () => ({
            items: (globalThis.__testProjects || []).map((p) => ({
              workspaceId: `ws_${p.id}`,
              path: p.path || ('/tmp/' + p.id),
              title: p.title,
              sessionIds: [],
            })),
          }),
          subscribe: () => () => {},
        },
      },
      layout: { closeDetails() {} },
      getSidebarRight: () => sidebar?.sidebarRight,
      getSidebarRightTabs: () => sidebar?.sidebarRightTabs,
    }))
  })
  await act(async () => { await Promise.resolve() })
  assert.equal(env.container.isConnected, true, '库页容器必须挂在真实 document 上')
  return {
    dom: env.dom,
    act,
    container: env.container,
    async teardown() {
      await act(async () => root.unmount())
      env.teardown()
    },
  }
}

/**
 * 挂载应用标签页本体（AppTab），props 形状对齐宿主原生 surface：
 * 标签页 id 由宿主生成（实测 `tab6`），应用身份只走 `tab.meta.appId`。
 */
async function mountAppTab({ sidebar, tab, seed, fetchImpl = null, t = (key) => zh[key] || key } = {}) {
  const env = createDomEnv(sidebar, fetchImpl)
  // 标签页在首次渲染时就按 appId 读 manifest，播种必须发生在挂载之前。
  seed?.(env.dom.window)
  const { AppTab } = await loadPage()
  const reactDomClient = require('react-dom/client')
  const { act } = require('react')
  const root = reactDomClient.createRoot(env.container)
  await act(async () => {
    root.render(React.createElement(AppTab, {
      ctx: { t },
      t,
      store: null,
      scope: { sessionId: 'sess-1' },
      getSidebarRight: () => sidebar?.sidebarRight,
      getSidebarRightTabs: () => sidebar?.sidebarRightTabs,
      tab,
      visible: true,
      expanded: [],
      revealed: [],
    }))
  })
  await act(async () => { await Promise.resolve() })
  assert.equal(env.container.isConnected, true, '应用标签页容器必须挂在真实 document 上')
  return {
    dom: env.dom,
    act,
    container: env.container,
    title: () => env.container.querySelector('.omx-apptab-title')?.textContent.trim() ?? null,
    badge: () => env.container.querySelector('.omx-apptab-badge')?.textContent.trim() ?? null,
    /** 重挂载成新的导航参数：宿主对同一 kind 只保留一个标签页，换应用就是这样重建记录的。 */
    rerender(nextTab) {
      root.render(React.createElement(AppTab, {
        ctx: { t },
        t,
        store: null,
        scope: { sessionId: 'sess-1' },
        getSidebarRight: () => sidebar?.sidebarRight,
        getSidebarRightTabs: () => sidebar?.sidebarRightTabs,
        tab: { ...tab, ...nextTab },
        visible: true,
        expanded: [],
        revealed: [],
      }))
    },
    async teardown() {
      await act(async () => root.unmount())
      env.teardown()
    },
  }
}

const manifestRow = (appId, name, createdAt, binding = {}) => ({
  appId,
  version: '0.1.0',
  createdAt,
  metadata: { name, category: 'video', description: `${name} 的描述` },
  workflowBinding: { workspaceId: `ws_${appId}`, projectId: '', sourceGroupId: '', ...binding },
})

const cardEls = (container) => [...container.querySelectorAll('.omnimux-workflow-app-card')]
const categoryTabs = (container) => [...container.querySelectorAll('.omnimux-workflow-library-filter [role="tab"]')]
const menuEl = () => document.querySelector('[role="menu"]')
const menuItemEls = () => [...document.querySelectorAll('[role="menuitem"]')]
const dialogEl = () => document.querySelector('.dshUk-Dialog-dialog')
const dialogButton = (label) => [...(dialogEl()?.querySelectorAll('button') || [])].find((b) => b.textContent.trim() === label)
const moreButton = (container, index = 0) => [...container.querySelectorAll('[aria-label="更多操作"]')][index]
const searchInput = (container) => container.querySelector('.omnimux-workflow-library-filter input')
const CATEGORY_LABELS = [
  zh['projects.appCategoryVideo'],
  zh['projects.appCategoryImage'],
  zh['projects.appCategoryAudio'],
  zh['projects.appCategoryUnknown'],
]
/** 卡片文本 = 应用名 + 分类副标题；去掉真实字典里的副标题即得应用名。 */
const cardName = (card) => {
  let text = card.textContent.trim()
  for (const label of CATEGORY_LABELS) if (text.endsWith(label)) text = text.slice(0, -label.length)
  return text.trim()
}

/** 真实输入：受控 SearchField 只吃 input 事件。 */
async function typeSearch(act, container, value) {
  const input = searchInput(container)
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(globalThis.window.HTMLInputElement.prototype, 'value').set
    setter.call(input, value)
    input.dispatchEvent(new globalThis.window.Event('input', { bubbles: true }))
  })
  await act(async () => { await Promise.resolve() })
}

test('旅程 1→7：一次会话走完分类切换、空态、网格、过滤、开标签页、菜单、删除与编辑', async () => {
  const sidebar = makeSidebar()
  const page = await mountPage({ sidebar })
  try {
    // ── 旅程 1：顶层分类栏两项，顺序为 本地项目 → AI应用（移除禁用占位 Tab）
    const tabs = categoryTabs(page.container)
    assert.deepEqual(tabs.map((tab) => tab.textContent.trim()), ['本地项目', 'AI应用'])
    assert.equal(tabs[1].disabled, false, '「AI应用」必须可切换')
    assert.equal(searchInput(page.container).placeholder, zh['projects.searchPlaceholder'])

    // ── 旅程 2a：无数据时是真实空态（不伪造卡片）
    await page.act(async () => tabs[1].click())
    assert.equal(cardEls(page.container).length, 0)
    const empty = page.container.querySelector('.omnimux-workflow-library-empty')
    assert.ok(empty, '无数据必须渲染空态容器')
    assert.equal(empty.querySelector('.omnimux-workflow-library-empty-title').textContent.trim(), zh['projects.appsEmptyTitle'])
    assert.equal(empty.querySelector('.omnimux-workflow-library-empty-sub').textContent.trim(), zh['projects.appsEmptySubtitle'])

    // ── 旅程 2b：清单有数据时渲染网格，新 → 旧
    globalThis.window.localStorage.setItem(APP_MANIFESTS_STORAGE_KEY, JSON.stringify({
      app_demo_video_001: manifestRow('app_demo_video_001', '爆款复刻助手', '2026-09-15T10:00:00.000Z', { projectId: 'proj_alpha', workspaceId: 'ws_alpha', sourceGroupId: 'group_demo_1' }),
      app_demo_image_002: manifestRow('app_demo_image_002', '商品图生成器', '2026-09-15T12:30:00.000Z', { category: 'image' }),
    }))
    await page.act(async () => categoryTabs(page.container)[0].click())
    await page.act(async () => categoryTabs(page.container)[1].click())
    let cards = cardEls(page.container)
    assert.equal(cards.length, 2, '两张卡片必须来自真实存储键')
    assert.deepEqual(cards.map(cardName), ['商品图生成器', '爆款复刻助手'], '按 createdAt 倒序')
    assert.equal(page.container.querySelectorAll('.omnimux-workflow-grid').length, 1, '复用既有网格容器')
    for (const card of cards) {
      assert.equal(card.getAttribute('role'), 'button', '整卡可点击（role=button）')
      assert.ok(card.getBoundingClientRect, '卡片必须是真实 DOM 元素')
    }

    // ── 旅程 7：搜索框按应用名过滤（同一分类下）
    await typeSearch(page.act, page.container, '爆款')
    assert.deepEqual(cardEls(page.container).map(cardName), ['爆款复刻助手'])
    await typeSearch(page.act, page.container, '商品')
    assert.deepEqual(cardEls(page.container).map(cardName), ['商品图生成器'])
    await typeSearch(page.act, page.container, '不存在的应用')
    assert.equal(cardEls(page.container).length, 0)
    assert.ok(page.container.querySelector('.omnimux-workflow-library-empty'), '过滤无结果回落真实空态')
    await typeSearch(page.act, page.container, '')
    assert.equal(cardEls(page.container).length, 2, '清空搜索后恢复全部结果')

    // ── 旅程 3：点卡片 → 右侧栏打开应用标签页（原生 APP_TAB_ID + meta.appId，标题为应用名）
    cards = cardEls(page.container)
    const openedCardName = cardName(cards[0])
    await page.act(async () => cards[0].click())
    const appOpen = sidebar.opened.find((entry) => entry.kind === APP_TAB_ID)
    assert.ok(appOpen, '点卡片必须调用侧栏 openTab')
    assert.equal(appOpen.seed.type, APP_TAB_ID, '使用原生 APP_TAB_ID')
    assert.equal(appOpen.seed.title, openedCardName, '标签页标题必须是应用名')
    assert.deepEqual(appOpen.seed.meta, { appId: 'app_demo_image_002' }, '应用身份必须走宿主转发的 meta.appId')

    // ── 旅程 4：卡片「⋯」→ 菜单含「编辑」「删除」
    await page.act(async () => moreButton(page.container, 0).click())
    const trigger = moreButton(page.container, 0)
    assert.equal(trigger.getAttribute('aria-haspopup'), 'menu')
    assert.equal(trigger.getAttribute('aria-expanded'), 'true', '展开状态必须回写到触发器')
    assert.ok(menuEl(), '菜单必须渲染（portal 到 body）')
    assert.deepEqual(menuItemEls().map((item) => item.textContent.trim()), [zh['projects.appEdit'], zh['projects.appDelete']])
    assert.match(String(menuItemEls()[1].className), /danger/, '「删除」是危险项')

    // ── 旅程 5a：删除 → 二次确认 → 取消则卡片保留
    await page.act(async () => menuItemEls()[1].click())
    assert.ok(dialogEl(), '删除必须走二次确认弹窗')
    assert.match(dialogEl().textContent, /商品图生成器/, '确认文案必须点名应用名')
    await page.act(async () => dialogButton(zh['projects.dialog.cancel']).click())
    assert.equal(dialogEl(), null, '取消后弹窗关闭')
    assert.equal(cardEls(page.container).length, 2, '取消不得删除卡片')
    assert.deepEqual(
      Object.keys(JSON.parse(globalThis.window.localStorage.getItem(APP_MANIFESTS_STORAGE_KEY))).sort(),
      ['app_demo_image_002', 'app_demo_video_001'],
      '取消不得改动存储',
    )
    assert.deepEqual(sidebar.closed, [], '取消不得关闭任何标签页')

    // ── 旅程 5b：确认删除 → 卡片消失 + 记录移除 + 应用标签页关闭
    await page.act(async () => moreButton(page.container, 0).click())
    await page.act(async () => menuItemEls()[1].click())
    await page.act(async () => dialogButton(zh['projects.appDelete']).click())
    await page.act(async () => { await Promise.resolve() })
    assert.equal(cardEls(page.container).length, 1, '确认后卡片从列表消失')
    assert.deepEqual(cardEls(page.container).map(cardName), ['爆款复刻助手'])
    assert.deepEqual(Object.keys(JSON.parse(globalThis.window.localStorage.getItem(APP_MANIFESTS_STORAGE_KEY))), ['app_demo_video_001'])
    assert.deepEqual(sidebar.closed, [appOpen.tabId], '确认后按真实原生 tabId 关闭该应用标签页')
    assert.equal(page.container.querySelectorAll('.omnimux-workflow-library-error').length, 0, '成功路径不得报错')

    // ── 旅程 6：编辑 → 打开所属项目画布，并把发布时的工作流组写进 tab meta
    await page.act(async () => moreButton(page.container, 0).click())
    await page.act(async () => menuItemEls()[0].click())
    // 「编辑」要等建会话 + 画布 tab 注册的异步链落地
    await page.act(async () => { await new Promise((done) => setTimeout(done, 50)) })
    const canvasOpen = sidebar.opened.find((entry) => entry.kind === 'omnimux-workflow:canvas')
    assert.ok(canvasOpen, '「编辑」必须打开创作画布标签页')
    assert.deepEqual(
      sidebar.updated.find((entry) => entry.id === canvasOpen.tabId),
      { id: canvasOpen.tabId, patch: { meta: { focusGroupId: 'group_demo_1' } } },
      '必须把工作流组 id 写进画布 tab overlay meta',
    )
    assert.equal(cardEls(page.container).length, 1, '「编辑」不得改动列表')
  } finally {
    await page.teardown()
  }
})

test('旅程 2 负向：清单损坏时回落真实空态，存储不可用时才是真实错误', async () => {
  const page = await mountPage({ sidebar: makeSidebar() })
  try {
    // 损坏清单：按 appLibrary 契约返回空映射 → 真实空态，不是错误
    globalThis.window.localStorage.setItem(APP_MANIFESTS_STORAGE_KEY, '{ not json')
    await page.act(async () => categoryTabs(page.container)[1].click())
    assert.equal(cardEls(page.container).length, 0)
    assert.ok(page.container.querySelector('.omnimux-workflow-library-empty'), '损坏清单回落真实空态')
    assert.equal(page.container.querySelectorAll('.omnimux-workflow-library-error').length, 0, '空态不得冒充错误')

    // 存储不可用：真实错误文案，且不渲染卡片
    const original = globalThis.window.localStorage
    Object.defineProperty(globalThis, 'localStorage', { value: null, writable: true, configurable: true })
    try {
      await page.act(async () => categoryTabs(page.container)[0].click())
      await page.act(async () => categoryTabs(page.container)[1].click())
      assert.equal(cardEls(page.container).length, 0)
      const errors = [...page.container.querySelectorAll('.omnimux-workflow-library-error')].map((el) => el.textContent.trim())
      assert.deepEqual(errors, [zh['projects.appStorageUnavailable']], '存储不可用必须报真实错误')
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { value: original, writable: true, configurable: true })
    }
  } finally {
    await page.teardown()
  }
})

/**
 * 第二轮修复：宿主启用原生 surface 后，`openTab` 会丢掉 seed.id 与 extra，
 * 只把 title / meta 转给标签页，且同一 kind 只保留一个标签页。
 * 因此「点哪张卡进哪个应用」靠 meta.appId，「删除后关掉标签页」靠标签页
 * 登记回来的宿主 id。下面的用例按实测形状（宿主 id 形如 tab6）钉住这两条。
 */
const nativeTab = (appId, title = zh['nav'] ?? 'AI 应用') => ({
  id: 'tab6',
  type: APP_TAB_ID,
  title,
  meta: { appId },
})

const seedTwoApps = (win) => win.localStorage.setItem(APP_MANIFESTS_STORAGE_KEY, JSON.stringify({
  // 最新的一条是「商品图生成器」：标签页若回落「最新 manifest」就会渲染成它。
  app_demo_image_002: manifestRow('app_demo_image_002', '商品图生成器', '2026-09-15T12:30:00.000Z', { category: 'image' }),
  app_demo_video_001: manifestRow('app_demo_video_001', '爆款复刻助手', '2026-09-15T10:00:00.000Z'),
}))

test('旅程 3b：原生 surface 下标签页按 tab.meta 认领应用，chip 自改名，删除后按宿主 id 关闭', async () => {
  const sidebar = makeSidebar()
  const mod = await loadPage()
  mod.resetOpenAppTabs()
  const disposeBinding = mod.bindNativeSidebar({ sidebarRight: sidebar.sidebarRight, sidebarRightTabs: sidebar.sidebarRightTabs })
  const tab = await mountAppTab({
    sidebar,
    tab: nativeTab('app_demo_video_001'),
    seed: seedTwoApps,
  })
  try {
    assert.equal(tab.title(), '爆款复刻助手', '必须渲染 meta 指定的应用，而不是回落最新的「商品图生成器」')
    assert.equal(tab.badge(), zh['projects.appCategoryVideo'])
    assert.deepEqual(
      sidebar.updated.at(-1),
      { id: 'tab6', patch: { title: '爆款复刻助手', meta: { appId: 'app_demo_video_001' } } },
      '标签页必须经 workbench.updateTab 把自己改名为应用名',
    )
    assert.equal(mod.appIdOfOpenAppTab('tab6'), 'app_demo_video_001', '必须把宿主生成的标签页 id 登记回来')

    // 删除该应用后的收尾：按宿主 id 关，而不是插件自己的 app_<appId> 约定。
    sidebar.openTabsList.push({ sessionId: 'sess-1', tabId: 'tab6', kind: APP_TAB_ID })
    assert.equal(mod.closeAppTab('app_demo_video_001'), true)
    assert.deepEqual(sidebar.closed, ['tab6'], '必须按宿主生成的标签页 id 关闭')
    assert.equal(mod.openAppTabIdFor('app_demo_video_001'), '', '关闭后必须清掉登记，避免误关别的应用')

    // 未打开的应用不产生伪造 close 调用。
    assert.equal(mod.closeAppTab('app_demo_image_002'), false)
    assert.deepEqual(sidebar.closed, ['tab6'])
  } finally {
    disposeBinding()
    await tab.teardown()
  }
})

test('旅程 3c：标签页已挂载时，打开另一个应用会切过去；自有面板布局不被别的应用抢走', async () => {
  const sidebar = makeSidebar()
  const mod = await loadPage()
  mod.resetOpenAppTabs()
  const tab = await mountAppTab({
    sidebar,
    tab: nativeTab('app_demo_image_002'),
    seed: seedTwoApps,
  })
  try {
    assert.equal(tab.title(), '商品图生成器')
    // 宿主对同一个 kind 只保留一个标签页：换应用是「聚焦已存在 + 刷新导航参数」，
    // 记录表在已存在时不会重写 meta，所以还要靠打开事件把面板切过去。
    await tab.act(async () => {
      globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
        detail: { id: 'app_demo_video_001', appId: 'app_demo_video_001', manifest: JSON.parse(globalThis.window.localStorage.getItem(APP_MANIFESTS_STORAGE_KEY))['app_demo_video_001'] },
      }))
    })
    await tab.act(async () => { await Promise.resolve() })
    assert.equal(tab.title(), '爆款复刻助手', '打开事件必须把面板切到被点应用')
    assert.equal(tab.badge(), zh['projects.appCategoryVideo'])
    assert.deepEqual(
      sidebar.updated.at(-1),
      { id: 'tab6', patch: { title: '爆款复刻助手', meta: { appId: 'app_demo_video_001' } } },
      '切换后 chip 必须跟着改名',
    )
  } finally {
    await tab.teardown()
  }

  // 插件自有面板布局：标签页 id 自己绑定了应用，别的应用打开不得抢走它的面板。
  const legacySidebar = makeSidebar()
  const legacy = await mountAppTab({
    sidebar: legacySidebar,
    tab: { id: `${APP_TAB_ID_PREFIX}app_demo_image_002`, type: APP_TAB_ID, title: '商品图生成器' },
    seed: seedTwoApps,
  })
  try {
    assert.equal(legacy.title(), '商品图生成器')
    await legacy.act(async () => {
      globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
        detail: { id: 'app_demo_video_001', appId: 'app_demo_video_001' },
      }))
    })
    await legacy.act(async () => { await Promise.resolve() })
    assert.equal(legacy.title(), '商品图生成器', '自有面板布局下每个应用各自一个标签页，不得被别的应用抢走')
  } finally {
    await legacy.teardown()
  }
})

test('旅程 8：零死接口请求、showcase 封面端到端渲染与 AppTab 缓存缺失同步回退空态（Issue #801）', async () => {
  const sidebar = makeSidebar()
  const fetchCalls = []
  const strictZeroFetch = async (url) => {
    const target = String(url)
    fetchCalls.push(target)
    if (target.includes('/omnimux-apps/')) {
      assert.fail(`不应请求已下线接口，实际请求 ${target}`)
    }
    return { ok: true, status: 200, async json() { return {} } }
  }
  const page = await mountPage({ sidebar, fetchImpl: strictZeroFetch })
  try {
    globalThis.window.localStorage.setItem(APP_MANIFESTS_STORAGE_KEY, JSON.stringify({
      'app-creatify-3d-cute-vfx': {
        schemaVersion: '1.0.0',
        appId: 'app-creatify-3d-cute-vfx',
        version: '1.0.0',
        createdAt: '2026-09-20T00:00:00.000Z',
        workflowBinding: { workspaceId: 'ws-app-creatify-3d-cute-vfx', workflowVersion: 1 },
        metadata: { name: '3D 裸眼粒子与动态破屏大片', category: 'video', description: '模板封面回退验证' },
        formSchema: {
          type: 'object',
          properties: {
            product_image: { type: 'string', title: '商品主图', widget: 'input-text' },
          },
        },
        showcase: {
          mode: 'carousel',
          items: [
            {
              mediaType: 'video',
              mediaUrl: 'https://files.example.test/3d-demo.mp4',
              posterUrl: 'https://files.example.test/3d-poster.webp',
            },
          ],
        },
      },
      'app-creatify-ugc-selfie': {
        schemaVersion: '1.0.0',
        appId: 'app-creatify-ugc-selfie',
        version: '1.0.0',
        createdAt: '2026-09-19T00:00:00.000Z',
        workflowBinding: { workspaceId: 'ws-app-creatify-ugc-selfie', workflowVersion: 1 },
        metadata: { name: '海外达人自拍第一视角口播评测', category: 'video', description: '模板封面回退验证' },
        showcase: {
          mode: 'carousel',
          items: [
            {
              mediaType: 'video',
              mediaUrl: 'https://files.example.test/ugc.mp4',
              posterUrl: 'https://files.example.test/ugc-poster.webp',
            },
          ],
        },
      },
    }))

    await page.act(async () => categoryTabs(page.container)[1].click())
    await page.act(async () => { await Promise.resolve() })

    assert.equal(fetchCalls.length, 0, '切换到 AI应用 不得发起任何网络请求')
    assert.equal(page.container.querySelector('[role="alert"]'), null, '不得出现任何报错横幅')
    assert.doesNotMatch(page.container.textContent, /官方内置应用暂时读取失败/)

    const cards = cardEls(page.container)
    assert.equal(cards.length, 2)
    assert.equal(cards[0].querySelector('img')?.getAttribute('src'), 'https://files.example.test/3d-poster.webp')
    assert.equal(cards[1].querySelector('img')?.getAttribute('src'), 'https://files.example.test/ugc-poster.webp')

    await page.act(async () => cards[0].click())
    const appOpen = sidebar.opened.find((entry) => entry.kind === APP_TAB_ID)
    assert.equal(appOpen?.seed?.meta?.appId, 'app-creatify-3d-cute-vfx')
  } finally {
    await page.teardown()
  }

  // AppTab 打开已缓存应用后，无论是 rerender 还是 omnimux-app-open 切到未缓存应用，都应 0 请求并立即回到空态。
  const tab = await mountAppTab({
    sidebar,
    fetchImpl: strictZeroFetch,
    seed: seedTwoApps,
    tab: { id: 'tab_cached', type: APP_TAB_ID, meta: { appId: 'app_demo_video_001' }, title: 'AI 应用' },
  })
  try {
    assert.equal(tab.title(), '爆款复刻助手')
    assert.equal(tab.container.querySelector('.omx-apptab-empty'), null)

    await tab.act(async () => {
      tab.rerender({ meta: { appId: 'app_uncached_after_rerender' } })
    })
    assert.equal(tab.title(), null, 'rerender 到未缓存应用时必须立即清空旧 manifest')
    assert.ok(tab.container.querySelector('.omx-apptab-empty'))

    await tab.act(async () => {
      globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
        detail: { appId: 'app_demo_image_002' },
      }))
    })
    assert.equal(tab.title(), '商品图生成器')

    await tab.act(async () => {
      globalThis.window.dispatchEvent(new globalThis.window.CustomEvent('omnimux-app-open', {
        detail: { appId: 'app_uncached_after_event' },
      }))
    })
    assert.equal(tab.title(), null, 'omnimux-app-open 切到未缓存应用时必须立即清空旧 manifest')
    assert.ok(tab.container.querySelector('.omx-apptab-empty'))
    assert.deepEqual(
      fetchCalls.filter((url) => url.includes('/omnimux-apps/')),
      [],
      'AppTab 全程不得请求已下线接口',
    )
  } finally {
    await tab.teardown()
  }
})

test('端到端旅程 9：AI 应用卡片「更多」按钮迁至标题行右侧且封面零遮挡、菜单展开持久化', async () => {
  const sidebar = makeSidebar()
  const page = await mountPage({ sidebar })
  try {
    seedTwoApps(page.dom.window)
    await page.act(async () => categoryTabs(page.container)[1].click())
    const cards = cardEls(page.container)
    assert.equal(cards.length, 2)

    assert.equal(
      page.container.querySelectorAll('.dshUk-MediaCard-actionsOverlay').length,
      0,
      '迁移后整页卡片封面区域不得再出现 actionsOverlay',
    )

    for (const card of cards) {
      const cover = card.querySelector('.dshUk-MediaCard-coverWrapper')
      const titleRow = card.querySelector('.dshUk-MediaCard-titleRow')
      const titleActions = titleRow?.querySelector('.dshUk-MediaCard-titleActions')
      const trigger = titleActions?.querySelector('button.omnimux-workflow-app-card-more[aria-haspopup="menu"]')
      assert.equal(cover?.querySelector('[aria-haspopup="menu"]'), null, '封面区内不得存在菜单按钮')
      assert.ok(trigger, '「更多」按钮必须位于标题行 .dshUk-MediaCard-titleActions 内')
      assert.equal(card.getAttribute('data-menu-open'), null)
    }

    const firstCard = cards[0]
    const firstTrigger = firstCard.querySelector('button.omnimux-workflow-app-card-more')
    await page.act(async () => firstTrigger.click())
    assert.equal(firstCard.getAttribute('data-menu-open'), 'true', '展开 Portal 菜单时卡片必须保持 data-menu-open="true"')
    assert.equal(firstTrigger.getAttribute('aria-expanded'), 'true')
    assert.equal(menuItemEls().length, 2, '展开菜单必须呈现在 body Portal 中')

    await page.act(async () => {
      menuEl()?.dispatchEvent(new globalThis.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(firstCard.getAttribute('data-menu-open'), null, 'Esc 关菜单后应清理 data-menu-open')
    assert.equal(firstTrigger.getAttribute('aria-expanded'), 'false')
    assert.match(WORKFLOW_CSS, /\.omnimux-workflow-app-card:hover\s+\.omnimux-workflow-app-card-more/)
    assert.match(WORKFLOW_CSS, /\.omnimux-workflow-app-card\[data-menu-open="true"\]\s+\.omnimux-workflow-app-card-more/)
  } finally {
    await page.teardown()
  }
})
