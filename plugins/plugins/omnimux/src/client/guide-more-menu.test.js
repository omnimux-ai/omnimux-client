/**
 * 右侧栏引导页「更多工具」菜单（seat `sidebar.right.tab.guide.actions`）注册与渲染测试。
 *
 * 按真实浏览器形态加载：esbuild 打包成 IIFE 注入 jsdom，react / react-dom 同 realm。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const sourceFile = join(here, 'guide-more-menu.jsx')
const source = readFileSync(sourceFile, 'utf8')

const built = await build({
  absWorkingDir: here,
  stdin: {
    contents: [
      "export * from './guide-more-menu.jsx'",
      "export * as registry from './sidebar-explore-registry.js'",
      "export * as React from 'react'",
      "export * as ReactDOMClient from 'react-dom/client'",
    ].join('\n'),
    resolveDir: here,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  globalName: '__omnimuxGuideMoreMenu',
  platform: 'browser',
  jsx: 'automatic',
  logLevel: 'warning',
})
const BUNDLE = built.outputFiles.at(0).text

function loadBundle() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  })
  dom.window.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.MessageChannel = class {
    constructor() {
      this.port1 = { onmessage: null }
      this.port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
    }
  }
  const script = dom.window.document.createElement('script')
  script.textContent = BUNDLE
  dom.window.document.body.append(script)
  const api = dom.window.__omnimuxGuideMoreMenu
  assert.ok(api && typeof api.installGuideMoreMenu === 'function', 'bundle 必须暴露 installGuideMoreMenu')
  return { dom, api }
}

function createFakeTabsRegistry(initialDefs = []) {
  let defs = [...initialDefs]
  const listeners = new Set()
  return {
    entries: () => defs,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    setDefs(next) {
      defs = [...next]
      for (const listener of [...listeners]) listener()
    },
  }
}

async function renderGuideMenu({ deps = {}, props = {} } = {}) {
  const { dom, api } = loadBundle()
  const rows = []
  const StubMenuItemButton = (rowProps) => {
    rows.push(rowProps)
    return api.React.createElement(
      'button',
      { type: 'button', role: 'menuitem', onClick: rowProps.onSelect },
      rowProps.children,
    )
  }
  const Content = api.createGuideMoreMenuContent({
    MenuItemButton: StubMenuItemButton,
    ...deps,
  })
  const container = dom.window.document.getElementById('root')
  const root = api.ReactDOMClient.createRoot(container)
  await api.React.act(async () => {
    root.render(api.React.createElement(Content, props))
  })
  return {
    dom,
    api,
    rows,
    container,
    root,
    rerender: async (nextProps) => {
      rows.length = 0
      await api.React.act(async () => {
        root.render(api.React.createElement(Content, nextProps))
      })
    },
    cleanup: () => {
      api.React.act(() => { root.unmount() })
      dom.window.close()
    },
  }
}

function labelTextOf(children) {
  if (typeof children === 'string') return children
  const inner = children?.props?.children
  const nodes = Array.isArray(inner) ? inner : [inner]
  for (const node of nodes) {
    if (typeof node === 'string') return node
    if (typeof node?.props?.children === 'string') return node.props.children
  }
  return ''
}

function normalizePlain(value) {
  return JSON.parse(JSON.stringify(value))
}

describe('右侧栏「更多工具」注册形状与源码约束', () => {
  it('seat 名 / id / order 固定且早于官方 entry-customization（order 0）', () => {
    const { dom, api } = loadBundle()
    try {
      assert.equal(api.GUIDE_MORE_MENU_SLOT, 'sidebar.right.tab.guide.actions')
      assert.equal(api.GUIDE_MORE_MENU_ID, 'omnimux-guide-tools')
      assert.equal(api.GUIDE_MORE_MENU_ORDER, -10)
      assert.ok(api.GUIDE_MORE_MENU_ORDER < 0, '必须排在官方默认 order 0 之前')

      const injected = []
      const registrations = []
      const ctx = {
        slots: {
          inject: (slot, callback) => {
            injected.push(slot)
            callback()
          },
          register: (options, component) => {
            registrations.push({ name: options.name, id: options.id, order: options.order, type: typeof component })
            return () => {}
          },
        },
      }
      assert.equal(api.installGuideMoreMenu(ctx, { MenuItemButton: () => null }), true)
      assert.deepEqual(injected, ['sidebar.right.tab.guide.actions'])
      assert.deepEqual(registrations, [
        { name: 'sidebar.right.tab.guide.actions', id: 'omnimux-guide-tools', order: -10, type: 'function' },
      ])
    } finally {
      dom.window.close()
    }
  })

  it('无 slots 服务、seat 未声明或非法 MenuItemButton 时安全 no-op', () => {
    const { dom, api } = loadBundle()
    try {
      assert.equal(api.installGuideMoreMenu(null, { MenuItemButton: () => null }), false)
      assert.equal(api.installGuideMoreMenu({}, { MenuItemButton: () => null }), false)

      let calls = 0
      const inertCtx = { slots: { inject: () => {}, register: () => { calls += 1 } } }
      assert.equal(api.installGuideMoreMenu(inertCtx, { MenuItemButton: () => null }), true)
      assert.equal(calls, 0)

      const activeCtx = { slots: { inject: (_, cb) => cb(), register: () => { calls += 1 } } }
      assert.equal(api.installGuideMoreMenu(activeCtx, {}), false)
      assert.equal(api.installGuideMoreMenu(activeCtx, { MenuItemButton: 'invalid' }), false)
      assert.equal(calls, 0)
    } finally {
      dom.window.close()
    }
  })

  it('不顶层 import 官方 primitives，且不含硬编码插件黑名单常量', () => {
    assert.doesNotMatch(source, /from\s+['"]@deepseek-ai\/dsh-client-ui-primitives/)
    assert.doesNotMatch(source, /\b(?:EXCLUDED|HIDDEN|LEGACY)_[A-Z_]+\b/)
  })
})

describe('动态汇聚扩展页签与过滤规则', () => {
  it('按推荐顺序汇聚 OmniMux 与第三方扩展页签，并过滤 guide / 资源 / 内置 / 已固定引导卡', () => {
    const { dom, api } = loadBundle()
    try {
      const fakeTabs = createFakeTabsRegistry([
        { id: 'guide', kind: 'guide', priority: 'builtin', title: () => '开始' },
        { id: 'text', kind: 'text', priority: 'fallback', patterns: ['dsh-resource://file/**'], title: () => '文本' },
        { id: 'plan', kind: 'plan', priority: 'builtin', patterns: ['dsh-resource://plan/**'], title: () => '计划' },
        { id: 'summary', kind: 'compaction-summary', priority: 'builtin', title: () => '压缩摘要' },
        { id: 'scheduleTask', kind: 'scheduleTask', priority: 'builtin', title: () => '自动化详情' },
        { id: 'files', kind: 'files', priority: 'builtin', guide: [{ id: 'files', order: 10, title: () => '工作区文件' }], title: () => '文件' },
        { id: 'ext-custom-guide', kind: 'custom-card', priority: 'extension', guide: [{ id: 'c1', order: 40, title: () => '自定义卡片' }], title: () => '自定义卡片' },
        { id: 'ext-viewer', kind: 'custom-viewer', priority: 'extension', patterns: ['dsh-resource://custom/**'], title: () => '自定义预览器' },
        { id: 'third-party-notes', kind: 'vendor:notes', priority: 'extension', title: () => '团队笔记' },
        { id: 'omnimux-tab:omnimux-inspiration:library', kind: 'omnimux-inspiration:library', priority: 'extension', title: () => '灵感社区' },
        { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', priority: 'extension', title: () => '视频剪辑' },
        { id: 'omnimux-tab:omnimux-workflow:canvas', kind: 'omnimux-workflow:canvas', priority: 'extension', title: () => '创作画布' },
      ])
      const result = api.resolveGuideMoreTools({
        entries: [
          { id: 'terminal:shell', label: '新建终端', pinned: false },
          { id: 'custom-card:c1', label: '自定义卡片', pinned: true },
        ],
        sidebarRightTabs: fakeTabs,
        channel: 'development',
      })
      assert.deepEqual(
        normalizePlain(result.map((item) => ({ source: item.source, kind: item.kind, label: item.label }))),
        [
          { source: 'guide-unpinned', kind: 'terminal', label: '新建终端' },
          { source: 'extension-tab', kind: 'omnimux-workflow:canvas', label: '创作画布' },
          { source: 'extension-tab', kind: 'omnimux-clip:studio', label: '视频剪辑' },
          { source: 'extension-tab', kind: 'omnimux-inspiration:library', label: '灵感社区' },
          { source: 'extension-tab', kind: 'vendor:notes', label: '团队笔记' },
        ],
      )
      for (const item of result) {
        assert.match(item.iconSvg, /<svg\b/, `${item.kind} 必须携带矢量图标`)
      }
    } finally {
      dom.window.close()
    }
  })

  it('正式渠道过滤 Alpha 插件，开发渠道保留并标记 Alpha', () => {
    const { dom, api } = loadBundle()
    try {
      const fakeTabs = createFakeTabsRegistry([
        { id: 'omnimux-tab:omnimux-avatar:studio', kind: 'omnimux-avatar:studio', priority: 'extension', title: () => '数字形象' },
        { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', priority: 'extension', title: () => '视频剪辑' },
      ])
      const devItems = api.resolveGuideMoreTools({ sidebarRightTabs: fakeTabs, channel: 'development' })
      assert.deepEqual(normalizePlain(devItems.map((i) => ({ kind: i.kind, alpha: i.alpha }))), [
        { kind: 'omnimux-clip:studio', alpha: false },
        { kind: 'omnimux-avatar:studio', alpha: true },
      ])
      const prodItems = api.resolveGuideMoreTools({ sidebarRightTabs: fakeTabs, channel: 'production' })
      assert.deepEqual(normalizePlain(prodItems.map((i) => i.kind)), ['omnimux-clip:studio'])

      const prodUnpinnedAlpha = api.resolveGuideMoreTools({
        entries: [
          { id: 'omnimux-avatar:studio:main', label: '数字形象', pinned: false },
          { id: 'omnimux-clip:studio:main', label: '视频剪辑', pinned: false },
        ],
        sidebarRightTabs: fakeTabs,
        channel: 'production',
      })
      assert.deepEqual(normalizePlain(prodUnpinnedAlpha.map((i) => i.kind)), ['omnimux-clip:studio'])
    } finally {
      dom.window.close()
    }
  })

  it('带冒号的 namespaced kind 在 guide 条目（pinned / unpinned）中准确解析且不重复列出', () => {
    const { dom, api } = loadBundle()
    try {
      const fakeTabs = createFakeTabsRegistry([
        { id: 'omnimux-tab:omnimux-workflow:canvas', kind: 'omnimux-workflow:canvas', priority: 'extension', title: () => '创作画布' },
        { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', priority: 'extension', title: () => '视频剪辑' },
      ])
      const resolved = api.resolveGuideMoreTools({
        entries: [
          { id: 'omnimux-workflow:canvas:main', label: '创作画布', pinned: false },
          { id: 'omnimux-clip:studio:main', label: '视频剪辑', pinned: true },
        ],
        sidebarRightTabs: fakeTabs,
        channel: 'development',
      })
      assert.deepEqual(normalizePlain(resolved.map((i) => ({ source: i.source, kind: i.kind, label: i.label }))), [
        { source: 'guide-unpinned', kind: 'omnimux-workflow:canvas', label: '创作画布' },
      ])
      assert.match(resolved.at(0).iconSvg, /rx="1"/, '必须命中创作画布专属图标而非截断后的通用图标')
    } finally {
      dom.window.close()
    }
  })

  it('无任何可展示条目时返回 null，不渲染孤立分隔线', async () => {
    const fakeTabs = createFakeTabsRegistry([])
    const view = await renderGuideMenu({
      deps: { getSidebarRightTabs: () => fakeTabs },
      props: { entries: [{ id: 'terminal:shell', label: '新建终端', pinned: true }] },
    })
    try {
      assert.equal(view.container.querySelector('[data-omnimux-guide-more-item]'), null)
      assert.equal(view.container.querySelector('.omnimux-guide-more-divider'), null)
      assert.equal(view.rows.length, 0)
    } finally {
      view.cleanup()
    }
  })

  it('点击扩展页签先关菜单再原位替换当前引导页并关闭冗余引导页；非引导页不调 close', async () => {
    const calls = []
    const fakeTabs = createFakeTabsRegistry([
      { id: 'omnimux-tab:omnimux-workflow:canvas', kind: 'omnimux-workflow:canvas', priority: 'extension', title: () => '创作画布' },
      { id: 'omnimux-tab:omnimux-avatar:studio', kind: 'omnimux-avatar:studio', priority: 'extension', title: () => '数字形象' },
    ])
    let activeTab = { id: 'guide-1', kind: 'guide' }
    const fakeSidebarRight = {
      active: () => activeTab,
      openTab: (kind, opts) => { calls.push(['openTab', kind, opts ?? null]) },
      close: (tabId) => { calls.push(['close', tabId]) },
    }
    const view = await renderGuideMenu({
      deps: {
        getSidebarRightTabs: () => fakeTabs,
        getSidebarRight: () => fakeSidebarRight,
      },
      props: {
        entries: [{ id: 'browser:home', label: '浏览器', pinned: false }],
        onDismiss: () => { calls.push(['dismiss']) },
        onOpen: (id) => { calls.push(['onOpen', id]) },
      },
    })
    try {
      assert.equal(Boolean(view.container.querySelector('.omnimux-guide-more-divider')), true)
      assert.equal(
        view.container.querySelectorAll('[data-omnimux-guide-more-item]').length,
        3,
      )
      assert.deepEqual(view.rows.map((r) => labelTextOf(r.children)), ['浏览器', '创作画布', '数字形象'])

      // 1) 未固定引导卡走宿主 onOpen
      await view.api.React.act(async () => { view.rows.at(0).onSelect() })
      assert.deepEqual(calls, [['dismiss'], ['onOpen', 'browser:home']])

      // 2) 扩展页签且当前为 guide：dismiss -> openTab(replaceTab) -> close(guide)
      calls.length = 0
      await view.api.React.act(async () => { view.rows.at(1).onSelect() })
      assert.deepEqual(normalizePlain(calls), [
        ['dismiss'],
        ['openTab', 'omnimux-workflow:canvas', { replaceTab: 'guide-1' }],
        ['close', 'guide-1'],
      ])

      // 3) 当前不是 guide：仅 openTab，不传 replaceTab 也不误关当前页
      calls.length = 0
      activeTab = { id: 'clip-1', kind: 'omnimux-clip:studio' }
      await view.api.React.act(async () => { view.rows.at(1).onSelect() })
      assert.deepEqual(calls, [
        ['dismiss'],
        ['openTab', 'omnimux-workflow:canvas', null],
      ])
    } finally {
      view.cleanup()
    }
  })

  it('sidebarRight 未绑定时兜底调用 workbench.open', () => {
    const { dom, api } = loadBundle()
    try {
      const calls = []
      const ok = api.openGuideToolItem({
        item: { source: 'extension-tab', id: 'tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', label: '视频剪辑' },
        onDismiss: () => { calls.push(['dismiss']) },
        sidebarRight: null,
        workbench: { open: (opts) => { calls.push(['workbench', opts]) } },
      })
      assert.equal(ok, true)
      assert.deepEqual(normalizePlain(calls), [['dismiss'], ['workbench', { tabId: 'omnimux-clip:studio', title: '视频剪辑' }]])
    } finally {
      dom.window.close()
    }
  })
})
