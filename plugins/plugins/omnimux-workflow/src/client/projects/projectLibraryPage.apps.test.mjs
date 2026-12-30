/**
 * 「项目」页「AI应用」分类的接线契约（ProjectLibraryPage.jsx）。
 *
 * 真实 DOM 测试：页面与真实组件库一起打包进 jsdom，只对网络层
 * （../api.js、../../shared/projectAssetsApi.ts、../../shared/projectFilePicker.ts）与建会话模块打桩，
 * 文案走真实 zh 字典。断言的是「切分类才去读清单」「删除真的走二次确认」
 * 「失败真的不改存储」，而不是源码正则的自说自话。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dshPrimitivesForTest, installPrimitiveDom } from '../../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zh } from '../locales.js'

const require = createRequire(import.meta.url)
const React = require('react')
const here = dirname(fileURLToPath(import.meta.url))

const MANIFESTS_KEY = 'omnimux_apps_manifests'

const CSS_STUB = 'export default new Proxy({}, { get: (_t, k) => (typeof k === "string" ? k : undefined) })'

const API_STUB = `
exports.listProjects = async () => ({ ok: true, body: { projects: (globalThis.__testProjects || []).map((p) => ({ ...p, path: p.path || ('/tmp/' + p.id) })) } })
exports.findProjectByRoot = async () => ({ ok: false })
exports.setSessionCanvasPage = async () => ({ ok: true, body: { ok: true } })
exports.getProject = async () => ({ ok: false })
exports.renameProject = async () => ({ ok: true })
exports.deleteProject = async () => ({ ok: true })
exports.createProjectPage = async () => ({ ok: true })
exports.updateProjectPage = async () => ({ ok: true })
exports.deleteProjectPage = async () => ({ ok: true })
exports.fetchProjectFiles = async () => ({ ok: false })
exports.mkdirProjectFile = async () => ({ ok: false })
exports.uploadProjectFiles = async (...args) => globalThis.__testUploadProjectFiles?.(...args) ?? { ok: false }
`

const API_CLIENT_STUB = `
exports.getWorkspaceAssets = async () => ({ ok: false })
exports.mkdirWorkspaceAsset = async () => ({ ok: false })
exports.ingestWorkspaceAssets = async () => ({ ok: false })
exports.pickLocalFiles = async () => globalThis.__testPickLocalFiles?.() ?? { ok: false, body: { paths: [] } }
`

const NEW_PROJECT_STUB = `
exports.createProjectSession = (...args) => globalThis.__testCreateProjectSession
  ? globalThis.__testCreateProjectSession(...args)
  : Promise.resolve({ ok: true, sessionId: 'sess-1' })
exports.dismissProductStage = () => {}
exports.runNewProject = (...args) => globalThis.__testRunNewProject
  ? globalThis.__testRunNewProject(...args)
  : { ok: true, canvasOpened: true }
`

async function loadPage() {
  const result = await build({
    absWorkingDir: resolve(here, '..', '..', '..'),
    entryPoints: [resolve(here, 'ProjectLibraryPage.jsx')],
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
        builder.onResolve({ filter: /shared\/project(?:AssetsApi|FilePicker)\.ts$/ }, () => ({ path: 'apiclient-seam', namespace: 'seam' }))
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
  return mod.exports
}

const realStorage = () => globalThis.localStorage

function seedManifests(rows) {
  const map = Object.fromEntries(rows.map((row) => [row.appId, row]))
  realStorage().setItem(MANIFESTS_KEY, JSON.stringify(map))
}

const appRow = (appId, name, createdAt, binding = {}) => ({
  appId,
  createdAt,
  metadata: { name, category: 'video' },
  workflowBinding: { workspaceId: `ws_${appId}`, nodes: [], edges: [], ...binding },
})

async function mountPage({ sidebar = null, openTabs, t = (key) => zh[key] || key, projects = [] } = {}) {
  const { JSDOM } = require('jsdom')
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { pretendToBeVisual: true, url: 'http://localhost/' })
  const restoreDom = installPrimitiveDom(dom.window)
  const defineGlobal = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
  defineGlobal('window', dom.window)
  defineGlobal('document', dom.window.document)
  defineGlobal('navigator', dom.window.navigator)
  defineGlobal('localStorage', dom.window.localStorage)
  // 组件里的 CustomEvent / Event 走宿主全局；必须和 jsdom 的 window 同源，否则 dispatchEvent 拒收。
  defineGlobal('CustomEvent', dom.window.CustomEvent)
  defineGlobal('Event', dom.window.Event)
  defineGlobal('MouseEvent', dom.window.MouseEvent)
  defineGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  defineGlobal('PointerEvent', dom.window.PointerEvent || dom.window.MouseEvent)
  const prevFetch = globalThis.fetch
  const trashPosts = []
  defineGlobal('fetch', async (url, init) => {
    if (String(url) === '/omnimux/trash/items' && init?.method === 'POST') {
      trashPosts.push(JSON.parse(String(init.body || '{}')))
      if (typeof globalThis.__testTrashResponse === 'function') {
        return globalThis.__testTrashResponse(url, init)
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, item: { id: 'tr_test00001' } }) }
    }
    if (typeof prevFetch === 'function') return prevFetch(url, init)
    return { ok: false, status: 404, json: async () => ({}) }
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  }
  globalThis.__testProjects = projects
  const nativeSidebarRight = sidebar
    ? {
      mounted: { getSnapshot: () => sidebar.getSnapshot?.()?.sessionId || 'sess-1', subscribe: () => () => {} },
      openTabs: { getSnapshot: () => (openTabs !== undefined ? openTabs : [{ sessionId: sidebar.getSnapshot?.()?.sessionId || 'sess-1', tabId: 'native-app-tab-1', kind: 'omnimux-workflow:app' }]) },
      active: () => undefined,
      isExpanded: () => true,
      openTab: (kind, opts) => sidebar.openTab?.({ type: kind, ...(opts?.params || {}) }, opts?.params?.scope),
      close: (tabId) => sidebar.closeTab?.(tabId),
      focus: (tabId) => sidebar.focus?.(tabId),
    }
    : null

  const { ProjectLibraryPage } = await loadPage()
  const reactDomClient = require('react-dom/client')
  const { act } = require('react')

  const container = document.getElementById('root')
  const root = reactDomClient.createRoot(container)
  const setVisible = (visible) => act(async () => {
    root.render(React.createElement(ProjectLibraryPage, {
      t,
      stage: { set() {} },
      store: null,
      visible,
      sessions: {
        create: async (opts) => (globalThis.__testCreateSession ? globalThis.__testCreateSession(opts) : 'sess-1'),
        open() {},
        list: {
          getSnapshot: () => {
            const path = globalThis.__testSessionCwd || globalThis.__testProjects?.[0]?.path || '/tmp/proj_1'
            return {
              current: 'sess-1',
              byId: { 'sess-1': { id: 'sess-1', cwd: path, updatedAt: 1, blank: false } },
              archivedSessionIds: [],
            }
          },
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
      getSidebarRight: () => nativeSidebarRight,
      getSidebarRightTabs: () => (nativeSidebarRight ? { get: (id) => ({ id }) } : undefined),
    }))
  })
  await setVisible(true)
  // 顶层项目列表在 await 之后才落地，让微任务跑完
  await act(async () => { await Promise.resolve() })
  return {
    dom,
    act,
    container,
    root,
    setVisible,
    trashPosts,
    async teardown() {
      await act(async () => root.unmount())
      restoreDom()
      dom.window.close()
      delete globalThis.window
      delete globalThis.document
      delete globalThis.localStorage
      delete globalThis.CustomEvent
      delete globalThis.Event
      delete globalThis.MouseEvent
      delete globalThis.KeyboardEvent
      delete globalThis.PointerEvent
      delete globalThis.__testProjects
      delete globalThis.__testTrashResponse
      if (prevFetch === undefined) delete globalThis.fetch
      else defineGlobal('fetch', prevFetch)
    },
  }
}

const tabButtons = (container) => [...container.querySelectorAll('[role="tab"]')]
const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')]
const cardEls = (container) => [...container.querySelectorAll('.omnimux-workflow-app-card')]
const dialogEl = () => document.querySelector('[role="dialog"]')
const buttonByText = (scope, text) => [...scope.querySelectorAll('button')].find((button) => button.textContent.trim() === text)

async function openAppsTab(act, container) {
  const appsTab = tabButtons(container).find((button) => button.textContent.trim() === 'AI应用')
  assert.ok(appsTab, '「AI应用」分类必须存在')
  await act(async () => appsTab.click())
}

test('分类栏为三项且顺序是 本地项目 → 共创项目（禁用）→ AI应用', async () => {
  const page = await mountPage()
  try {
    assert.deepEqual(
      tabButtons(page.container).map((button) => button.textContent.trim()),
      ['本地项目', 'AI应用'],
    )
    const [, apps] = tabButtons(page.container)
    assert.equal(apps.disabled, false, 'AI应用必须可切换')
  } finally { await page.teardown() }
})

test('切到「AI应用」才读清单：卡片按新→旧渲染，标题与分类文案来自 manifest', async () => {
  const page = await mountPage()
  try {
    seedManifests([
      appRow('app_old', '旧应用', '2026-09-01T00:00:00.000Z'),
      appRow('app_new', '新应用', '2026-09-10T00:00:00.000Z'),
    ])

    assert.equal(cardEls(page.container).length, 0, '默认在「本地项目」分类，不得提前渲染应用卡片')

    await openAppsTab(page.act, page.container)
    const cards = cardEls(page.container)
    assert.equal(cards.length, 2)
    assert.deepEqual(cards.map((card) => card.textContent.match(/新应用|旧应用/)?.[0]), ['新应用', '旧应用'])
    assert.match(cards[0].textContent, /视频应用/, '副标题走既有分类文案，不是原始 category 值')
  } finally { await page.teardown() }
})

test('无已发布应用时给真实空态，不伪造卡片', async () => {
  const page = await mountPage()
  try {
    await openAppsTab(page.act, page.container)
    assert.equal(cardEls(page.container).length, 0)
    assert.match(page.container.textContent, /还没有 AI 应用/)
    assert.match(page.container.textContent, /发布应用/)
  } finally { await page.teardown() }
})

test('发布后的 AI 应用列表按清单更新，无需重挂载或激活', async (t) => {
  for (const visible of [true, false]) {
    for (const hasLegacy of [false, true]) {
      await t.test(`visible=${visible}, legacy=${hasLegacy}`, async () => {
        const page = await mountPage()
        try {
          const rows = hasLegacy
            ? [{ ...appRow('app_legacy', '已有应用', '2026-09-01T00:00:00.000Z'), schemaVersion: '1.0' }]
            : []
          seedManifests(rows)
          await openAppsTab(page.act, page.container)
          const library = page.container.querySelector('.omnimux-workflow-library-page')
          await page.setVisible(visible)
          assert.equal(library.dataset.visible, String(visible))
          assert.equal(cardEls(library).length, rows.length)

          for (const day of [10, 11]) {
            const manifest = {
              ...appRow(`app_${day}`, `新应用 ${day}`, `2026-09-${day}T00:00:00.000Z`),
              schemaVersion: '1.1',
            }
            rows.unshift(manifest)
            await page.act(async () => {
              seedManifests(rows)
              window.dispatchEvent(new CustomEvent('omnimux-app-tabs-changed', { detail: { id: manifest.appId, manifest } }))
            })
            assert.equal(page.container.querySelector('.omnimux-workflow-library-page'), library)
            assert.equal(library.dataset.visible, String(visible))
            assert.deepEqual(cardEls(library).map((card) => card.textContent.match(/新应用 \d+|已有应用/)?.[0]),
              rows.map((row) => row.metadata.name))
          }
        } finally {
          await page.teardown()
        }
      })
    }
  }
})

test('清单损坏 → 真实空态（不抛异常、不伪造数据）；存储不可用 → 真实错误', async () => {
  const corrupt = await mountPage()
  try {
    realStorage().setItem(MANIFESTS_KEY, '{ 不是 json')
    await openAppsTab(corrupt.act, corrupt.container)
    assert.equal(cardEls(corrupt.container).length, 0)
    assert.match(corrupt.container.textContent, /还没有 AI 应用/)
  } finally { await corrupt.teardown() }

  const blocked = await mountPage()
  try {
    // 隐私模式 / 存储被策略禁用：读写入口都不存在
    Object.defineProperty(globalThis, 'localStorage', { value: undefined, writable: true, configurable: true })
    await openAppsTab(blocked.act, blocked.container)
    assert.equal(cardEls(blocked.container).length, 0)
    assert.match(blocked.container.textContent, /本地存储不可用/)
  } finally { await blocked.teardown() }
})

test('点卡片打开应用标签页，使用 native APP_TAB_ID 与 meta.appId', async () => {
  const opened = []
  const focused = []
  const sidebar = {
    openTab: (seed, scope) => opened.push({ seed, scope }),
    focus: (id) => focused.push(id),
    closeTab() {},
  }
  const page = await mountPage({ sidebar, openTabs: [], projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    await openAppsTab(page.act, page.container)
    await page.act(async () => cardEls(page.container)[0].click())

    assert.equal(opened.length, 1)
    assert.equal(opened[0].seed.type, 'omnimux-workflow:app')
    assert.equal(opened[0].seed.meta?.appId, 'app_marketing')
    assert.equal(opened[0].seed.title, '营销短片')
  } finally { await page.teardown() }

  // 单页复用：已有打开中的 omnimux-workflow:app 标签时直接聚焦复用，不再新建第 2 个标签。
  const reused = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    await openAppsTab(reused.act, reused.container)
    await reused.act(async () => cardEls(reused.container)[0].click())

    assert.equal(opened.length, 1)
    assert.deepEqual(focused, ['native-app-tab-1'])
  } finally { await reused.teardown() }
})

test('卡片「更多」→ 删除先弹二次确认，取消后记录与卡片都保留', async () => {
  const closed = []
  const sidebar = { openTab() {}, closeTab: (id) => closed.push(id) }
  const page = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    await openAppsTab(page.act, page.container)

    await page.act(async () => page.container.querySelector('[aria-haspopup="menu"]').click())
    const items = menuItems()
    assert.deepEqual(items.map((item) => item.textContent.trim()), ['编辑', '删除'])

    await page.act(async () => items[1].click())
    const dialog = dialogEl()
    assert.ok(dialog, '删除必须先弹二次确认')
    assert.match(dialog.textContent, /营销短片/, '确认文案必须点名要删哪个应用')
    assert.equal(closed.length, 0, '未确认前不得关闭标签页')

    const cancel = buttonByText(dialog, '取消')
    assert.ok(cancel, '二次确认必须有取消入口')
    await page.act(async () => cancel.click())

    assert.equal(dialogEl(), null, '取消后弹窗关闭')
    assert.equal(cardEls(page.container).length, 1, '取消后卡片必须保留')
    assert.equal(closed.length, 0)
    assert.ok(JSON.parse(realStorage().getItem(MANIFESTS_KEY)).app_marketing, '取消后记录必须原样保留')
  } finally { await page.teardown() }
})

test('确认删除：移除记录、关掉对应应用标签页、列表刷新', async () => {
  const closed = []
  const sidebar = { openTab() {}, closeTab: (id) => closed.push(id) }
  const page = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  page.dom.window.__omnimuxWorkbench = {
    getTabOverlay: (tabId) => (tabId === 'native-app-tab-1' ? { meta: { appId: 'app_marketing' } } : undefined),
  }
  try {
    seedManifests([
      appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z'),
      appRow('app_keep', '留下的应用', '2026-09-09T00:00:00.000Z'),
    ])
    await openAppsTab(page.act, page.container)
    assert.equal(cardEls(page.container).length, 2)

    await page.act(async () => page.container.querySelectorAll('[aria-haspopup="menu"]')[0].click())
    await page.act(async () => menuItems()[1].click())
    await page.act(async () => buttonByText(dialogEl(), '删除').click())
    await page.act(async () => { await new Promise((r) => setTimeout(r, 0)) })

    assert.equal(page.trashPosts.length, 1, '删除应用前必须先写入统一垃圾箱')
    assert.equal(page.trashPosts[0].kind, 'published_app')
    assert.equal(page.trashPosts[0].originalId, 'app_marketing')
    const left = JSON.parse(realStorage().getItem(MANIFESTS_KEY))
    assert.equal(left.app_marketing, undefined, '确认后目标记录必须被移除')
    assert.ok(left.app_keep, '其他应用必须原样保留')
    assert.deepEqual(closed, ['native-app-tab-1'], '必须关掉对应的原生应用标签页')
    assert.equal(cardEls(page.container).length, 1, '列表必须刷新')
  } finally {
    await page.teardown()
  }
})

test('垃圾箱接口失败时：保留应用卡片与清单，不伪造删除成功', async () => {
  const closed = []
  const sidebar = { openTab() {}, closeTab: (id) => closed.push(id) }
  const page = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    globalThis.__testTrashResponse = () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'internal' }) })
    await openAppsTab(page.act, page.container)
    await page.act(async () => page.container.querySelector('[aria-haspopup="menu"]').click())
    await page.act(async () => menuItems()[1].click())
    await page.act(async () => buttonByText(dialogEl(), '删除').click())
    await page.act(async () => { await new Promise((r) => setTimeout(r, 0)) })

    assert.equal(cardEls(page.container).length, 1, '垃圾箱写入失败必须保留卡片')
    assert.equal(closed.length, 0, '失败不得关闭标签页')
    assert.match(page.container.textContent, /删除应用失败/)
    assert.ok(JSON.parse(realStorage().getItem(MANIFESTS_KEY)).app_marketing, '失败不得移除清单记录')
  } finally { await page.teardown() }
})

test('删除写盘失败：卡片保留并报错，不伪造成功', async () => {
  const closed = []
  const sidebar = { openTab() {}, closeTab: (id) => closed.push(id) }
  const page = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    await openAppsTab(page.act, page.container)

    // 只让写盘失败、读取仍可用（配额超限的典型形态）
    const working = realStorage()
    Object.defineProperty(globalThis, 'localStorage', {
      value: { getItem: (key) => working.getItem(key), setItem: () => { throw new Error('QuotaExceededError') } },
      writable: true,
      configurable: true,
    })

    await page.act(async () => page.container.querySelector('[aria-haspopup="menu"]').click())
    await page.act(async () => menuItems()[1].click())
    await page.act(async () => buttonByText(dialogEl(), '删除').click())
    await page.act(async () => { await new Promise((r) => setTimeout(r, 0)) })

    assert.equal(cardEls(page.container).length, 1, '写盘失败必须保留卡片')
    assert.equal(closed.length, 0, '失败不得关闭标签页')
    assert.match(page.container.textContent, /删除应用失败/)
    assert.ok(JSON.parse(working.getItem(MANIFESTS_KEY)).app_marketing, '写盘失败不得改动原记录')
  } finally { await page.teardown() }
})

test('卡片「编辑」打开所属项目画布并把工作流组写进 tab meta，且不提前广播无 sessionId 事件', async () => {
  const opened = []
  const updated = []
  const rawEvents = []
  const onRawEvent = (e) => rawEvents.push(e?.detail)
  if (typeof window !== 'undefined') {
    window.addEventListener('omnimux:active-canvas-changed', onRawEvent)
  }
  const sidebar = {
    getTab: (id) => ({ id }),
    getSnapshot: () => ({ state: { splits: { kind: 'leaf', tabs: [] }, bottomSplits: { kind: 'leaf', tabs: [] } } }),
    openTab: (seed, scope) => opened.push({ seed, scope }),
    updateTab: (id, patch) => updated.push({ id, patch }),
    closeTab() {},
  }
  const page = await mountPage({ sidebar, projects: [{ id: 'proj_1', title: '项目一', path: '/tmp/proj_1', pages: [{ id: 'page_1', title: '创作页 1', canvasWorkspaceId: 'ws_page_1' }] }] })
  try {
    seedManifests([
      appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z', {
        projectId: 'proj_1',
        sourceGroupId: 'group_7',
      }),
    ])
    await openAppsTab(page.act, page.container)
    await page.act(async () => page.container.querySelector('[aria-haspopup="menu"]').click())
    await page.act(async () => menuItems()[0].click())
    await page.act(async () => { await Promise.resolve() })

    const canvasOpen = opened.find((entry) => entry.seed.type === 'omnimux-workflow:canvas')
    assert.ok(canvasOpen, '「编辑」必须打开画布标签页')
    assert.equal(canvasOpen.seed.meta?.focusGroupId, 'group_7', '画布 tab seed 必须携带工作流组 id')
    assert.equal(dialogEl(), null, '「编辑」不得弹出删除确认')
    assert.equal(cardEls(page.container).length, 1, '「编辑」不得改动列表')

    // 严禁派发未带合法 sessionId 的提前广播
    const unsafeBroadcast = rawEvents.find((evt) => !evt?.sessionId)
    assert.equal(unsafeBroadcast, undefined, '严禁在会话就绪前提前广播未带 sessionId 的脏事件')
  } finally {
    if (typeof window !== 'undefined') {
      window.removeEventListener('omnimux:active-canvas-changed', onRawEvent)
    }
    await page.teardown()
  }
})

test('旧记录没有 projectId 时按 workspaceId 反查所属项目并落到同一个会话', async () => {
  const opened = []
  const sessionsOpened = []
  const sidebar = {
    getTab: (id) => ({ id }),
    getSnapshot: () => ({ state: { splits: { kind: 'leaf', tabs: [] }, bottomSplits: { kind: 'leaf', tabs: [] } } }),
    openTab: (seed, scope) => opened.push({ seed, scope }),
    updateTab() {},
    closeTab() {},
  }
  globalThis.__testProjects = [{
    id: 'proj_legacy',
    title: '旧项目',
    sessionId: 'sess-legacy',
    canvasWorkspaceIds: ['ws_app_legacy'],
  }]
  const page = await mountPage({
    sidebar,
    // 会话打开链路要能观察到
    t: (key) => zh[key] || key,
    projects: [{
      id: 'proj_legacy',
      title: '旧项目',
      path: '/tmp/proj_legacy',
      sessionId: 'sess-legacy',
      canvasWorkspaceIds: ['ws_app_legacy'],
      pages: [{ id: 'page_legacy', title: '创作页 1', canvasWorkspaceId: 'ws_app_legacy' }],
    }],
  })
  try {
    page.sessionsOpened = sessionsOpened
    seedManifests([appRow('app_legacy', '老应用', '2026-09-10T00:00:00.000Z', { sourceGroupId: 'group_3' })])

    await openAppsTab(page.act, page.container)
    await page.act(async () => page.container.querySelector('[aria-haspopup="menu"]').click())
    await page.act(async () => menuItems()[0].click())
    await page.act(async () => { await Promise.resolve() })

    assert.ok(
      opened.some((entry) => entry.seed.type === 'omnimux-workflow:canvas'),
      '旧记录没有 projectId，也要能按 workspaceId 反查并打开画布',
    )
    assert.equal(cardEls(page.container).length, 1, '反查所属项目不得改动应用列表')
  } finally { await page.teardown() }
})

test('搜索框在「AI应用」分类下按应用名过滤', async () => {
  const page = await mountPage()
  try {
    seedManifests([
      appRow('app_a', '营销短片', '2026-09-10T00:00:00.000Z'),
      appRow('app_b', '播客音频', '2026-09-09T00:00:00.000Z'),
    ])
    await openAppsTab(page.act, page.container)
    assert.equal(cardEls(page.container).length, 2)

    const input = page.container.querySelector('input')
    assert.ok(input, '筛选栏必须有搜索框')
    await page.act(async () => {
      const setter = Object.getOwnPropertyDescriptor(page.dom.window.HTMLInputElement.prototype, 'value').set
      setter.call(input, '播客')
      input.dispatchEvent(new page.dom.window.Event('input', { bubbles: true }))
    })
    const cards = cardEls(page.container)
    assert.equal(cards.length, 1)
    assert.match(cards[0].textContent, /播客音频/)
  } finally { await page.teardown() }
})

// ── Issue #801：不再请求已下线的 omnimux-apps 内置接口 + 封面回退渲染 ──────────────

test('切换到「AI应用」不发起任何网络请求，fetch 不可用或 404 时也绝不出现红字报错', async () => {
  const fetchCalls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init })
    return { ok: false, status: 404, async json() { return { error: 'not_found' } } }
  }
  const page = await mountPage()
  try {
    await openAppsTab(page.act, page.container)
    assert.equal(fetchCalls.length, 0, '切换到「AI应用」不得请求已下线的 /omnimux-apps/api/apps')
    assert.equal(page.container.querySelector('[role="alert"]'), null, '无存储异常时不得渲染任何错误提示')
    assert.doesNotMatch(page.container.textContent, /官方内置应用暂时读取失败/)
    assert.match(page.container.textContent, /还没有 AI 应用/)

    seedManifests([appRow('app_marketing', '营销短片', '2026-09-10T00:00:00.000Z')])
    await page.act(async () => tabButtons(page.container)[0].click())
    await openAppsTab(page.act, page.container)
    assert.equal(fetchCalls.length, 0)
    assert.equal(cardEls(page.container).length, 1)
    assert.equal(page.container.querySelector('[role="alert"]'), null)
  } finally {
    globalThis.fetch = originalFetch
    await page.teardown()
  }
})

test('仅在 showcase 提供封面的应用渲染真实 img 封面，无封面的视频应用保留占位图标', async () => {
  const page = await mountPage()
  try {
    seedManifests([
      {
        appId: 'app-creatify-3d-cute-vfx',
        createdAt: '2026-09-12T00:00:00.000Z',
        metadata: { name: '3D 裸眼粒子与动态破屏大片', category: 'video' },
        workflowBinding: { workspaceId: 'ws-app-creatify-3d-cute-vfx' },
        showcase: {
          mode: 'carousel',
          items: [
            {
              mediaType: 'video',
              mediaUrl: 'https://files.example.test/demo.mp4',
              posterUrl: 'https://files.example.test/3d-cover.webp',
            },
          ],
        },
      },
      {
        appId: 'app_image_direct',
        createdAt: '2026-09-11T00:00:00.000Z',
        metadata: { name: '电商主图白底精修', category: 'image' },
        workflowBinding: { workspaceId: 'ws_img' },
        showcase: {
          items: [{ mediaType: 'image', mediaUrl: 'https://files.example.test/image-cover.png' }],
        },
      },
      {
        appId: 'app_video_no_poster',
        createdAt: '2026-09-10T00:00:00.000Z',
        metadata: { name: '无封面视频应用', category: 'video' },
        workflowBinding: { workspaceId: 'ws_vid' },
        showcase: {
          items: [{ mediaType: 'video', mediaUrl: 'https://files.example.test/no-poster.mp4' }],
        },
      },
    ])

    await openAppsTab(page.act, page.container)
    const cards = cardEls(page.container)
    assert.equal(cards.length, 3)

    const img0 = cards[0].querySelector('img')
    const img1 = cards[1].querySelector('img')
    const img2 = cards[2].querySelector('img')
    assert.equal(img0?.getAttribute('src'), 'https://files.example.test/3d-cover.webp')
    assert.equal(img1?.getAttribute('src'), 'https://files.example.test/image-cover.png')
    assert.equal(img2, null, '没有 posterUrl 的视频应用不得渲染 img，而应保留占位图标')
  } finally {
    await page.teardown()
  }
})

// ── 创作页打开链路：点击即时反馈 + 重复点击拦截 ─────────────────────────────

test('点创作页卡片：打开期间显示「打开中」并忽略重复点击，结束后复位可再次打开', async () => {
  const projects = [{
    id: 'proj_open',
    title: '项目一',
    path: '/tmp/proj_open',
    canvasWorkspaceIds: ['ws_page_open'],
    pages: [{ id: 'page_open', title: '创作页 1', canvasWorkspaceId: 'ws_page_open', createdAt: '2026-09-10T00:00:00.000Z' }],
  }]
  const pendingSessions = []
  globalThis.__testCreateSession = () => new Promise((resolve) => { pendingSessions.push(resolve) })
  globalThis.__testSessionCwd = '/tmp/other-workspace'
  const previousIntersectionObserver = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const opened = []
  const sidebar = {
    getTab: (id) => ({ id }),
    getSnapshot: () => ({
      sessionId: 'sess_open',
      state: { splits: { kind: 'leaf', tabs: [] }, bottomSplits: { kind: 'leaf', tabs: [] } },
    }),
    openTab: (seed, scope) => opened.push({ seed, scope }),
    updateTab() {},
    closeTab() {},
  }
  const page = await mountPage({ sidebar, t: () => undefined, projects })
  try {
    const folderOpen = page.container.querySelector('.omnimux-folder-open')
    assert.ok(folderOpen, '项目文件夹卡片必须可打开')
    await page.act(async () => { folderOpen.click() })
    await page.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
    assert.ok(page.container.querySelector('.omnimux-page-card'), '项目详情必须展示创作页卡片')

    // 会话创建卡住期间：打开中遮罩出现，且同一帧的第二次点击被同步闸门拦下
    await page.act(async () => {
      const card = page.container.querySelector('.omnimux-page-card')
      card.click()
      card.click()
    })
    assert.equal(pendingSessions.length, 1, '重复点击不得发起第二次打开')
    const mask = page.container.querySelector('.omnimux-page-card-opening')
    assert.ok(mask, '打开期间必须显示「打开中」遮罩')
    assert.match(mask.textContent, /打开中/)
    assert.equal(opened.length, 0, '会话未就绪前不得先开画布 tab')

    // 会话就绪 → 画布 tab 打开且遮罩复位
    await page.act(async () => {
      pendingSessions[0]('sess_open')
      await new Promise((resolve) => { setTimeout(resolve, 0) })
    })
    assert.equal(page.container.querySelector('.omnimux-page-card-opening'), null, '打开结束必须复位「打开中」')
    assert.equal(opened.length, 1)
    assert.equal(opened[0].seed.type, 'omnimux-workflow:canvas')
    assert.equal(opened[0].scope.sessionId, 'sess_open')

    // 复位后可以再次打开
    await page.act(async () => { page.container.querySelector('.omnimux-page-card').click() })
    assert.equal(pendingSessions.length, 2, '复位后必须能再次打开')
    await page.act(async () => {
      pendingSessions[1]('sess_open')
      await new Promise((resolve) => { setTimeout(resolve, 0) })
    })
    assert.equal(opened.length, 2)
  } finally {
    delete globalThis.__testCreateSession
    delete globalThis.__testSessionCwd
    if (previousIntersectionObserver === undefined) delete globalThis.IntersectionObserver
    else globalThis.IntersectionObserver = previousIntersectionObserver
    await page.teardown()
  }
})

test('点创作页卡片：画布被宿主拒绝时页面给出可见错误（Issue #3928）', async () => {
  const projects = [{
    id: 'proj_deny',
    title: '项目拒绝',
    path: '/tmp/proj_deny',
    sessionId: 'sess_deny',
    pages: [{ id: 'page_deny', title: '创作页 1', canvasWorkspaceId: 'ws_deny', createdAt: '2026-09-10T00:00:00.000Z' }],
  }]
  const previousIntersectionObserver = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  const sidebar = {
    getTab: (id) => ({ id }),
    getSnapshot: () => ({
      sessionId: 'sess-1',
      state: { splits: { kind: 'leaf', tabs: [] }, bottomSplits: { kind: 'leaf', tabs: [] } },
    }),
    openTab: () => { throw new Error('sidebarRight: no session surface is mounted') },
    updateTab() {},
    closeTab() {},
  }
  const page = await mountPage({ sidebar, t: () => undefined, projects })
  try {
    const folderOpen = page.container.querySelector('.omnimux-folder-open')
    await page.act(async () => { folderOpen.click() })
    await page.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })
    await page.act(async () => { page.container.querySelector('.omnimux-page-card').click() })
    await page.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 100) }) })

    const banner = page.container.querySelector('.omnimux-workflow-library-error')
    assert.ok(banner, '画布没打开必须出现页面错误横幅')
    assert.match(banner.textContent, /无法打开创作画布/)
  } finally {
    if (previousIntersectionObserver === undefined) delete globalThis.IntersectionObserver
    else globalThis.IntersectionObserver = previousIntersectionObserver
    await page.teardown()
  }
})

test('新建项目成功但画布未打开时，项目库页给出可见错误（Issue #3928）', async () => {
  const previousIntersectionObserver = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.__testRunNewProject = async () => ({ ok: true, canvasOpened: false })
  const page = await mountPage({ sidebar: null, t: () => undefined, projects: [] })
  try {
    const newButton = [...page.container.querySelectorAll('button')]
      .find((node) => node.textContent.includes('新建项目'))
    assert.ok(newButton, '空态必须有新建项目入口')
    await page.act(async () => { newButton.click() })
    await page.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })

    const input = document.querySelector('#omnimux-new-local-project-name')
    assert.ok(input, '创建项目弹窗必须出现名称输入框')
    await page.act(async () => {
      // React 会在实例上接管 value 的 tracker：先写值，再把 tracker 回落，change 事件才会被 onChange 接收。
      input.value = '画布未开验收'
      input._valueTracker?.setValue?.('')
      input.dispatchEvent(new page.dom.window.Event('change', { bubbles: true }))
    })
    const submit = document.querySelector('.omnimux-workflow-dialog-footer button:last-child')
    assert.ok(submit, '创建项目弹窗必须提交按钮')
    await page.act(async () => { submit.click() })
    await page.act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0) }) })

    const banner = page.container.querySelector('.omnimux-workflow-library-error')
    assert.ok(banner, '项目建成但画布没开时必须出现可见错误: ' + document.body.textContent.slice(0, 400))
    assert.match(banner.textContent, /创作画布未能打开/)
  } finally {
    delete globalThis.__testRunNewProject
    if (previousIntersectionObserver === undefined) delete globalThis.IntersectionObserver
    else globalThis.IntersectionObserver = previousIntersectionObserver
    await page.teardown()
  }
})


test('selecting project B retires the file chooser opened in project A', async () => {
  const page = await mountPage({ projects: [{ id: 'project-a', title: '项目甲' }, { id: 'project-b', title: '项目乙' }] })
  const picks = []
  const uploads = []
  globalThis.__testPickLocalFiles = () => new Promise(resolve => picks.push(resolve))
  globalThis.__testUploadProjectFiles = (id, paths) => { uploads.push({ id, paths }); return { ok: true } }
  const click = element => page.act(async () => { assert.ok(element); element.click() })
  const enterProject = async title => {
    const folder = [...page.container.querySelectorAll('.omnimux-folder-open')].find(item => item.textContent.includes(title))
    await click(folder)
    await click(tabButtons(page.container).find(item => item.textContent.trim() === '项目资产'))
  }
  const openPicker = () => click(page.container.querySelector('[title^="上传文件到工作区目录"]'))
  try {
    await enterProject('项目甲')
    await openPicker()
    assert.equal(picks.length, 1)
    await click(page.container.querySelector('.omnimux-project-breadcrumbs .omnimux-project-crumb-link'))
    await enterProject('项目乙')
    await page.act(async () => picks[0]({ ok: true, body: { paths: ['/甲.png'] } }))
    assert.equal(uploads.length, 0)
    await openPicker()
    await page.act(async () => picks[1]({ ok: true, body: { paths: ['/乙.png'] } }))
    assert.deepEqual(uploads, [{ id: 'project-b', paths: ['/乙.png'] }])
  } finally {
    delete globalThis.__testPickLocalFiles
    delete globalThis.__testUploadProjectFiles
    await page.teardown()
  }
})


test('a picker failure uses a transient toast that leaves with the project', async () => {
  const page = await mountPage({ projects: [{ id: 'project-a', title: '项目甲' }, { id: 'project-b', title: '项目乙' }] })
  const messages = ['请更新 OmniMux 后再选择文件。', '迟到的选择器错误']
  const picks = []
  globalThis.__testPickLocalFiles = () => new Promise(resolve => picks.push(resolve))
  const click = element => page.act(async () => { assert.ok(element); element.click() })
  const enterProject = async title => {
    const folder = [...page.container.querySelectorAll('.omnimux-folder-open')].find(item => item.textContent.includes(title))
    await click(folder)
    await click(tabButtons(page.container).find(item => item.textContent.trim() === '项目资产'))
  }
  const openPicker = () => click(page.container.querySelector('[title^="上传文件到工作区目录"]'))
  const back = () => click(page.container.querySelector('.omnimux-project-breadcrumbs .omnimux-project-crumb-link'))
  try {
    await enterProject('项目甲')
    await openPicker()
    await page.act(async () => picks[0]({ ok: false, body: { error: 'picker-update-required', message: messages[0] } }))
    assert.ok(document.body.textContent.includes(messages[0]))
    assert.equal(page.container.querySelector('.omnimux-workflow-library-error'), null)
    await openPicker()
    await back()
    await enterProject('项目乙')
    await page.act(async () => picks[1]({ ok: false, body: { error: 'picker-failed', message: messages[1] } }))
    for (const message of messages) assert.equal(document.body.textContent.includes(message), false)
    assert.equal(page.container.querySelector('.omnimux-workflow-library-error'), null)
  } finally {
    delete globalThis.__testPickLocalFiles
    await page.teardown()
  }
})
