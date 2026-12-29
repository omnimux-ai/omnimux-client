import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { JSDOM } from 'jsdom'
import { WORKBENCH_OCCUPANTS } from '../workbench/contract.js'
import {
  WORKBENCH_SPLIT_MIN_CSS,
  createWorkbenchSidebarStore,
  installSplitConversationMin,
  installWorkbenchGlobal,
  isWorkbenchActive,
  isWorkbenchOpen,
  openWorkbench,
  releaseCurrentProductStage,
  resetWorkbenchForTests,
  sweepRetiredWorkbenchTabs,
  getConversationCollapsed,
  setConversationCollapsed,
  setWorkbenchFocus,
  syncSplitMaxCssVar,
  syncWorkbenchGuiWidth,
} from './workbench.js'
import {
  WORKBENCH_CONVERSATION_MIN_PX,
  WORKBENCH_PANEL_ATTR,
  WORKBENCH_LEFT_RAIL_COLLAPSED_FALLBACK_PX,
  WORKBENCH_LEFT_RAIL_COLLAPSED_MAX_PX,
  WORKBENCH_LEFT_RAIL_EXPANDED_FALLBACK_PX,
  WORKBENCH_LEFT_RAIL_EXPANDED_MIN_PX,
  collapsedLeftRailFallbackPx,
  findOfficialSidebarColumn,
  findWorkbenchPanelElement,
  isOfficialSidebarCollapsed,
  officialSessionSidebarWidth,
  splitConversationMinApplies,
  workbenchDefaultWidthPx,
  workbenchGuiWidthPx,
  workbenchSplitMaxPanelPx,
} from './workbench/geometry.js'
import {
  WORKBENCH_FOCUS,
  WORKBENCH_TAB_TITLE_FALLBACKS,
  WORKBENCH_TAB_TITLE_FALLBACKS_EN,
  focusRecordForTab,
  getWorkbenchFocus,
  inferWorkbenchFocus,
  isWorkbenchTab,
  resolveDefaultFocus,
  resolveWorkbenchTabTitle,
} from './workbench/focus-state.js'
import { bindWorkbenchDeps } from './workbench/host-adapter.js'

/** Match workbench column / collapsed-host selectors used by live DOM probes. */
function selIsSidebarColumn(sel) {
  return typeof sel === 'string' && (
    sel.includes('sidebarCol')
    || sel.includes('dshDesktopSidebarSurface')
    || sel.includes('data-pane="sidebar"')
  )
}

function selIsCollapsedAttr(sel) {
  return typeof sel === 'string' && sel.includes('data-sidebar-collapsed')
}

const previousWindow = globalThis.window
const previousDocument = globalThis.document
let workbenchDom

afterEach(() => {
  resetWorkbenchForTests(globalThis.window)
  workbenchDom?.window.close()
  workbenchDom = undefined
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
  if (previousDocument === undefined) delete globalThis.document
  else globalThis.document = previousDocument
})

function makeState(tabs = [], width = 780, panelOpen = true) {
  return {
    width,
    panelOpen,
    activePane: 'main',
    splits: {
      kind: 'leaf',
      id: 'main',
      tabs,
    },
  }
}

function makeNativeEnv({ sessionId = 's-app', tabs = [], openTabs = [], expanded = false, fullscreen = false } = {}) {
  let mountedId = sessionId
  let isExpanded = expanded
  let isFs = fullscreen
  const openList = [...openTabs]
  const registered = new Map(tabs.map((id) => [id, { id: `omnimux-tab:${id}`, kind: id }]))
  const calls = { open: [], close: [], toggleExpanded: 0, enterFullscreen: 0, exitFullscreen: 0 }
  const sidebarRight = {
    mounted: { getSnapshot: () => mountedId, subscribe: () => () => {} },
    openTabs: { getSnapshot: () => [...openList], subscribe: () => () => {} },
    active: () => {
      const hit = openList.find((row) => row.sessionId === mountedId)
      return hit ? { id: hit.tabId, kind: hit.kind, title: hit.title } : null
    },
    isExpanded: () => isExpanded,
    toggleExpanded: () => { calls.toggleExpanded += 1; isExpanded = !isExpanded },
    isFullscreen: () => isFs,
    enterFullscreen: () => { calls.enterFullscreen += 1; isExpanded = true; isFs = true },
    exitFullscreen: () => { calls.exitFullscreen += 1; isFs = false },
    openTab(kind, opts) {
      calls.open.push({ kind, opts, sessionId: mountedId })
      const tabId = `native:${kind}:${calls.open.length}`
      openList.push({ sessionId: mountedId, tabId, kind, contentId: `page://${kind}` })
      isExpanded = true
    },
    close(tabId) {
      calls.close.push(tabId)
      const idx = openList.findIndex((row) => row.tabId === tabId)
      if (idx >= 0) openList.splice(idx, 1)
    },
  }
  const sidebarRightTabs = { get: (id) => registered.get(id) }
  const sessions = { list: { getSnapshot: () => ({ current: mountedId }) } }
  return {
    sidebarRight, sidebarRightTabs, sessions, registered, openList, calls,
    setMounted: (next) => { mountedId = next },
    setExpanded: (next) => { isExpanded = next },
    setFullscreen: (next) => { isFs = next },
  }
}

function setupWindow() {
  const cssVars = new Map()
  const headChildren = []
  const listeners = {}
  const doc = {
    documentElement: {
      dataset: {},
      style: {
        setProperty(k, v) { cssVars.set(k, String(v)) },
        removeProperty(k) { cssVars.delete(k) },
        getPropertyValue(k) { return cssVars.has(k) ? cssVars.get(k) : '' },
      },
    },
    head: {
      append(node) { headChildren.push(node) },
    },
    body: {
      dataset: {},
      _attrs: new Set(),
      hasAttribute(a) { return this._attrs.has(a) },
      setAttribute(a) { this._attrs.add(a) },
      removeAttribute(a) { this._attrs.delete(a) },
    },
    getElementById(id) { return headChildren.find((n) => n.id === id) || null },
    createElement(tag) {
      return { tagName: String(tag).toUpperCase(), id: '', textContent: '' }
    },
    querySelector: () => null,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn) },
    removeEventListener(type, fn) {
      const list = listeners[type] || []
      const i = list.indexOf(fn)
      if (i >= 0) list.splice(i, 1)
    },
  }
  const win = {
    innerWidth: 1200,
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    localStorage: {
      _data: new Map(),
      getItem(k) { return this._data.get(k) ?? null },
      setItem(k, v) { this._data.set(k, String(v)) },
      removeItem(k) { this._data.delete(k) },
    },
  }
  globalThis.window = win
  globalThis.document = doc
  return win
}

test('default focus matrix: canvas and all libraries default to gui (Issue #2006)', () => {
  assert.equal(resolveDefaultFocus('omnimux-workflow:canvas'), WORKBENCH_FOCUS.gui)
  const libraries = [
    'omnimux-clip:studio',
    'omnimux-assets:library',
    'omnimux-social:workbench',
    'omnimux-inspiration:library',
    'omnimux-analytics:library',
    'omnimux-workflow:library',
    'omnimux-market:plaza',
  ]
  for (const lib of libraries) {
    assert.equal(resolveDefaultFocus(lib), WORKBENCH_FOCUS.gui, `${lib} must default to gui`)
    assert.ok(isWorkbenchTab(lib), `${lib} must be recognized as workbench tab`)
  }
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-forms:tasks'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-accounts:library'), false)
  assert.equal(WORKBENCH_OCCUPANTS.includes('omnimux-publish:library'), false)
  assert.equal(WORKBENCH_OCCUPANTS.length, 12)
})

test('workbenchDefaultWidthPx gives the panel everything the ratio column does not take', () => {
  // 比例制（Issue #2608）：面板宽 = 可见舞台 − 比例中栏宽。
  // 1200 视口、无左栏 → 舞台 1200，中栏 = clamp(round(1200 × 0.3), 360, min(864, 880)) = 360
  // → 面板 840（旧算式「可用宽 − 380」给 820，差额正是中栏地板 360 与旧目标 380 之差）。
  assert.equal(workbenchDefaultWidthPx(makeState([], 820), { viewportWidth: 1200 }), 840)
  // 600 视口：中栏被 360px 下限占满 → 面板退到 280 地板。
  assert.equal(workbenchDefaultWidthPx(makeState([], 820), { viewportWidth: 600 }), 280)
})

test('releaseCurrentProductStage drops a library overlay without claiming', () => {
  const win = setupWindow()
  let released = null
  win.__omnimuxStage = {
    release(id) { released = id },
  }
  win.document.documentElement.dataset.dshProductStage = 'omnimux-assets-stage'
  const dropped = releaseCurrentProductStage()
  assert.equal(dropped, true)
  assert.equal(released, 'omnimux-assets-stage')
  assert.equal(win.document.documentElement.dataset.dshProductStage, undefined)
})

test('installWorkbenchGlobal is idempotent and never claims a product stage', () => {
  const win = setupWindow()
  const api1 = installWorkbenchGlobal(win)
  const api2 = installWorkbenchGlobal(win)
  assert.equal(api1, api2)
  assert.equal(win.__omnimuxWorkbench, api1)
  assert.equal(win.document.documentElement.dataset.dshProductStage, undefined)
})

test('openWorkbench returns false without native sidebarRight and does not throw', async () => {
  setupWindow()
  assert.equal(await openWorkbench({ tabId: 'omnimux-assets:library', timeoutMs: 0 }), false)
})

test('sweepRetiredWorkbenchTabs: 返回关闭数、幂等、不误伤其它 kind、失败不冒泡', () => {
  const win = setupWindow()
  const env = makeNativeEnv({
    sessionId: 's-sweep',
    openTabs: [
      { sessionId: 's-sweep', tabId: 't-old', kind: 'omnimux-products:library' },
      { sessionId: 's-sweep', tabId: 't-keep', kind: 'omnimux-assets:library' },
    ],
  })
  installWorkbenchGlobal(win)
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  assert.equal(sweepRetiredWorkbenchTabs(), 1)
  assert.deepEqual(env.calls.close, ['t-old'])
  assert.equal(sweepRetiredWorkbenchTabs(), 0)
})

test('sweepRetiredWorkbenchTabs: 自动关闭已下线的任务表单与社交采收残留 Tab', () => {
  const win = setupWindow()
  const env = makeNativeEnv({
    sessionId: 's-sweep-forms',
    openTabs: [
      { sessionId: 's-sweep-forms', tabId: 't-forms', kind: 'omnimux-forms:tasks' },
      { sessionId: 's-sweep-forms', tabId: 't-harvest', kind: 'omnimux-social-harvest:library' },
      { sessionId: 's-sweep-forms', tabId: 't-social', kind: 'omnimux-social:workbench' },
    ],
  })
  installWorkbenchGlobal(win)
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  assert.equal(sweepRetiredWorkbenchTabs(), 2)
  assert.deepEqual(env.calls.close, ['t-forms', 't-harvest'])
})

test('sweepRetiredWorkbenchTabs: 自动关闭已退役的 accounts/publish/pibrowse 残留 Tab，不误伤活跃 Tab', () => {
  const win = setupWindow()
  const env = makeNativeEnv({
    sessionId: 's-sweep-retire',
    openTabs: [
      { sessionId: 's-sweep-retire', tabId: 't-acc', kind: 'omnimux-accounts:library' },
      { sessionId: 's-sweep-retire', tabId: 't-pub', kind: 'omnimux-publish:library' },
      { sessionId: 's-sweep-retire', tabId: 't-pi', kind: 'omnimux-pibrowse:workbench' },
      { sessionId: 's-sweep-retire', tabId: 't-live', kind: 'omnimux-workflow:canvas' },
    ],
  })
  installWorkbenchGlobal(win)
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  assert.equal(sweepRetiredWorkbenchTabs(), 3)
  assert.deepEqual(env.calls.close, ['t-acc', 't-pub', 't-pi'])
})

test('sweepRetiredWorkbenchTabs: 自动关闭已归档的 omnimux-device 残留 Tab，不误伤 omnimux-social 与活跃 Tab', () => {
  const win = setupWindow()
  const env = makeNativeEnv({
    sessionId: 's-sweep-device',
    openTabs: [
      { sessionId: 's-sweep-device', tabId: 't-dev-lib', kind: 'omnimux-device:library' },
      { sessionId: 's-sweep-device', tabId: 't-dev-wb', kind: 'omnimux-device:workbench' },
      { sessionId: 's-sweep-device', tabId: 't-social', kind: 'omnimux-social:workbench' },
    ],
  })
  installWorkbenchGlobal(win)
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  assert.equal(sweepRetiredWorkbenchTabs(), 2)
  assert.deepEqual(env.calls.close, ['t-dev-lib', 't-dev-wb'])
})

test('openWorkbench without current session does not create a session or claim overlay', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  let created = 0
  let claimed = 0
  win.__omnimuxStage = { claim() { claimed += 1 } }
  const kids = []
  win.document.body.appendChild = (node) => { kids.push(node) }
  win.document.createElement = () => ({ style: {}, setAttribute() {}, remove() {}, textContent: '' })
  const env = makeNativeEnv({ sessionId: 's-unused', tabs: ['omnimux-assets:library'] })
  env.setMounted(undefined)
  bindWorkbenchDeps({
    sidebarRight: env.sidebarRight,
    sidebarRightTabs: env.sidebarRightTabs,
    sessions: { list: { getSnapshot: () => ({ current: undefined }) }, create: () => { created += 1 } },
  })
  assert.equal(await api.open({ tabId: 'omnimux-assets:library', timeoutMs: 0 }), false)
  assert.equal(env.calls.open.length, 0)
  assert.equal(created, 0)
  assert.equal(claimed, 0)
  assert.equal(kids.length, 1)
  assert.equal(kids[0].id, 'omnimux-workbench-needs-session')
})

test('workbench module reload refreshes binding closures without replacing the global API', async () => {
  const win = setupWindow()
  const existing = installWorkbenchGlobal(win)
  const oldBind = existing.bind
  const reloaded = await import('./workbench.js?issue2591-reload')
  const refreshed = reloaded.installWorkbenchGlobal(win)
  assert.equal(refreshed, existing)
  assert.equal(win.__omnimuxWorkbench, existing)
  assert.notEqual(refreshed.bind, oldBind)
  const env = makeNativeEnv({ sessionId: 's-reload', tabs: ['omnimux-workflow:app'] })
  try {
    bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
    assert.equal(await reloaded.openWorkbench({
      tabId: 'omnimux-workflow:app', timeoutMs: 0, preserveLayout: true,
    }), true)
    assert.equal(env.calls.open.length, 1)
    assert.equal(env.calls.open[0].kind, 'omnimux-workflow:app')
  } finally {
    reloaded.resetWorkbenchForTests(win)
  }
})

test('openWorkbench forwards app instance identity without replacing its registered type', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-app', tabs: ['omnimux-workflow:app'] })
  const manifest = { appId: 'app-home-test', metadata: { name: '首页应用' } }
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  const ok = await api.open({
    tabId: 'omnimux-workflow:app', id: 'app_app-home-test', title: '首页应用',
    path: 'app://app-home-test', meta: { appId: manifest.appId },
    extra: { manifest, appId: manifest.appId }, timeoutMs: 0, preserveLayout: true,
  })
  assert.equal(ok, true)
  assert.equal(env.calls.open.length, 1)
  assert.equal(env.calls.open[0].kind, 'omnimux-workflow:app')
  assert.deepEqual(env.calls.open[0].opts, {
    params: {
      title: '首页应用',
      path: 'app://app-home-test',
      extra: { manifest, appId: manifest.appId },
      meta: { appId: manifest.appId },
    },
  })
})

test('openWorkbench refuses an unregistered app without opening or closing seed tabs', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-app', tabs: [] })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  assert.equal(await api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  assert.equal(env.calls.open.length, 0)
  assert.equal(env.calls.close.length, 0)
})

function setupPendingNavigation() {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-app', tabs: ['omnimux-workflow:app'] })
  const actions = []
  const layout = { closeDetails() { actions.push(['details']) } }
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, layout, sessions: env.sessions })
  win.document.documentElement.dataset.dshProductStage = 'old-stage'
  win.__omnimuxStage = { release(id) { actions.push(['stage', id]) } }
  return {
    win, api, env, actions, layout,
    assertPreserved() {
      assert.deepEqual(actions, [])
      assert.equal(win.document.documentElement.dataset.dshProductStage, 'old-stage')
    },
  }
}

test('open failure unregistered preserves existing stage, details and seed', async () => {
  const ctx = setupPendingNavigation()
  ctx.env.registered.clear()
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
})

test('open failure no-provider preserves existing stage, details and seed', async () => {
  const ctx = setupPendingNavigation()
  bindWorkbenchDeps({ sidebarRight: null })
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
})

test('open failure throw preserves existing stage, details and seed', async () => {
  const ctx = setupPendingNavigation()
  ctx.env.sidebarRight.openTab = () => { throw new Error('rejected') }
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
})

test('registration readiness does not redirect after provider changes', async () => {
  const ctx = setupPendingNavigation()
  ctx.env.sidebarRightTabs.get = (id) => {
    bindWorkbenchDeps({ sidebarRight: makeNativeEnv({ sessionId: 's-app', tabs: [] }).sidebarRight })
    return { id }
  }
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
})

test('registration readiness does not redirect after session changes', async () => {
  const ctx = setupPendingNavigation()
  ctx.env.sidebarRightTabs.get = (id) => {
    ctx.env.setMounted('s-new')
    return { id }
  }
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
})

test('missing session leaves the old stage and details intact while showing a cue', async () => {
  const ctx = setupPendingNavigation()
  ctx.env.setMounted(undefined)
  const messages = []
  ctx.win.document.createElement = () => ({ style: {}, setAttribute() {}, remove() {}, textContent: '' })
  ctx.win.document.body.appendChild = (node) => { messages.push(node.textContent) }
  ctx.win.setTimeout = () => 0
  assert.equal(await ctx.api.open({ tabId: 'omnimux-workflow:app', timeoutMs: 0 }), false)
  ctx.assertPreserved()
  assert.equal(messages.length, 1)
  assert.match(messages[0], /工作区/)
})

test('openWorkbench switches focus mode to default per tab without cross-tab leakage', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's1', tabs: ['omnimux-workflow:canvas', 'omnimux-assets:library'] })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })

  await api.open({ tabId: 'omnimux-workflow:canvas', timeoutMs: 0 })
  assert.equal(api.getFocus(), WORKBENCH_FOCUS.gui)
  assert.equal(env.sidebarRight.isFullscreen(), true)

  await api.open({ tabId: 'omnimux-assets:library', timeoutMs: 0 })
  assert.equal(api.getFocus(), WORKBENCH_FOCUS.gui)

  await api.open({ tabId: 'omnimux-workflow:canvas', timeoutMs: 0 })
  assert.equal(api.getFocus(), WORKBENCH_FOCUS.gui)
})

test('openWorkbench default gui does not mark explicit user intent (Issue #2516)', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-default', tabs: ['omnimux-assets:library'] })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  await api.open({ tabId: 'omnimux-assets:library', timeoutMs: 0 })
  const record = focusRecordForTab('s-default', 'omnimux-assets:library')
  assert.equal(record.mode, WORKBENCH_FOCUS.gui)
  assert.equal(record.explicit, false)
})

test('openWorkbench preserveLayout does not change focus (Issue #2516)', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-agent', tabs: ['omnimux-inspiration:library'], expanded: true, fullscreen: false })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  await api.open({ tabId: 'omnimux-inspiration:library', timeoutMs: 0, preserveLayout: true })
  assert.equal(env.sidebarRight.isFullscreen(), false)
  assert.equal(env.sidebarRight.isExpanded(), true)
})

test('workbenchGuiWidthPx occupies viewport minus the left rail', () => {
  assert.equal(workbenchGuiWidthPx(makeState([], 780), { viewportWidth: 1200, officialSidebarWidth: 0 }), 1200)
  assert.equal(workbenchGuiWidthPx(makeState([], 780), { viewportWidth: 1200, officialSidebarWidth: 280 }), 920)
  assert.equal(workbenchGuiWidthPx(makeState([], 780), { viewportWidth: 300, officialSidebarWidth: 0 }), 300)
})

test('officialSessionSidebarWidth falls back when expanded rail is crushed to rail size', () => {
  const column = {
    getBoundingClientRect: () => ({ width: 56 }),
    closest() { return null },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      if (selIsCollapsedAttr(sel)) return null
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  globalThis.document = doc
  globalThis.window = { document: doc }
  // Seed a healthy expanded width first.
  assert.equal(officialSessionSidebarWidth({ officialSidebarWidth: 280 }), 280)
  assert.equal(officialSessionSidebarWidth(), WORKBENCH_LEFT_RAIL_EXPANDED_FALLBACK_PX)
  assert.equal(
    workbenchGuiWidthPx(makeState([], 1672), { viewportWidth: 1728 }),
    1728 - WORKBENCH_LEFT_RAIL_EXPANDED_FALLBACK_PX,
  )
})

test('officialSessionSidebarWidth ignores mid-animation widths below expanded min (#356)', () => {
  let liveWidth = 80
  const column = {
    getBoundingClientRect: () => ({ width: liveWidth }),
    closest() { return null },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      if (selIsCollapsedAttr(sel)) return null
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  globalThis.document = doc
  globalThis.window = { document: doc }
  assert.equal(officialSessionSidebarWidth({ officialSidebarWidth: 280 }), 280)
  // Expand tween 80px must not replace the healthy 280 seed.
  assert.ok(liveWidth < WORKBENCH_LEFT_RAIL_EXPANDED_MIN_PX)
  assert.equal(officialSessionSidebarWidth(), 280)
  assert.equal(workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }), 1448)
  liveWidth = 280
  assert.equal(officialSessionSidebarWidth(), 280)
})

test('collapsedLeftRailFallbackPx is 0 when topbar sidebar-toggle feature is on', () => {
  const doc = {
    documentElement: {
      hasAttribute(name) {
        return name === 'data-omnimux-sidebar-toggle-topbar'
      },
    },
  }
  assert.equal(collapsedLeftRailFallbackPx(doc), 0)
  assert.equal(collapsedLeftRailFallbackPx({ documentElement: { hasAttribute: () => false } }), WORKBENCH_LEFT_RAIL_COLLAPSED_FALLBACK_PX)
  assert.equal(WORKBENCH_LEFT_RAIL_COLLAPSED_FALLBACK_PX, 56)
})

test('officialSessionSidebarWidth returns 0 when topbar feature on + collapsed (no 56 gutter)', () => {
  let liveWidth = 56
  const frame = { tag: 'frame' }
  const column = {
    getBoundingClientRect: () => ({ width: liveWidth }),
    closest(sel) {
      if (selIsCollapsedAttr(sel)) return frame
      return null
    },
    querySelector() { return null },
  }
  const doc = {
    documentElement: {
      hasAttribute(name) {
        return name === 'data-omnimux-sidebar-toggle-topbar'
      },
    },
    querySelector(sel) {
      if (selIsCollapsedAttr(sel)) return frame
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  globalThis.document = doc
  globalThis.window = { document: doc, innerWidth: 1728 }
  assert.equal(collapsedLeftRailFallbackPx(doc), 0)
  assert.equal(officialSessionSidebarWidth(), 0)
  assert.equal(workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }), 1728)
  // Still-expanded live width while collapsed attr set → also 0 under feature.
  liveWidth = 280
  assert.equal(officialSessionSidebarWidth(), 0)
})

test('officialSessionSidebarWidth uses collapsed rail while attr is set mid-tween', () => {
  let liveWidth = 280
  let collapsedEl = { tag: 'frame' }
  const column = {
    getBoundingClientRect: () => ({ width: liveWidth }),
    closest(sel) {
      if (selIsCollapsedAttr(sel)) return collapsedEl
      return null
    },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      if (selIsCollapsedAttr(sel)) return collapsedEl
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  globalThis.document = doc
  globalThis.window = { document: doc }
  // Seed expanded history so a wrong branch would return 280 and leave a gap.
  assert.equal(officialSessionSidebarWidth({ officialSidebarWidth: 280 }), 280)

  // Collapse attr lands first; track still reports expanded width → collapsed fallback (56),
  // NOT the historic 72 max (that left a permanent 16px panel gutter on the official rail).
  liveWidth = 280
  assert.equal(officialSessionSidebarWidth(), WORKBENCH_LEFT_RAIL_COLLAPSED_FALLBACK_PX)
  assert.equal(
    workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }),
    1728 - WORKBENCH_LEFT_RAIL_COLLAPSED_FALLBACK_PX,
  )

  // Mid-tween below expanded min is trusted (not lastExpanded).
  liveWidth = 120
  assert.equal(officialSessionSidebarWidth(), 120)

  // Real collapsed measure wins once the track finishes and becomes the next fallback.
  liveWidth = 56
  assert.equal(officialSessionSidebarWidth(), 56)
  assert.equal(workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }), 1672)

  // Attr-only frame again after a real 56 measure must keep 56 (no 72 regression gutter).
  liveWidth = 280
  assert.equal(officialSessionSidebarWidth(), 56)
  assert.equal(workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }), 1672)

  // Expand again: attr gone + healthy width restores expanded math.
  collapsedEl = null
  liveWidth = 280
  assert.equal(officialSessionSidebarWidth(), 280)
  assert.equal(workbenchGuiWidthPx(makeState([], 1000), { viewportWidth: 1728 }), 1448)
})

test('left-rail collapse sync does not call setConversationCollapsed (#372 gate)', () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({ sessionId: 's-no-mid-flip', tabs: ['omnimux-assets:library'], expanded: true, fullscreen: false })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  setWorkbenchFocus(WORKBENCH_FOCUS.split, { doc: win.document, viewportWidth: 1728, officialSidebarWidth: 280 }, 'omnimux-assets:library')
  assert.equal(getConversationCollapsed(), false)
  let collapseCalls = 0
  const orig = api.setConversationCollapsed
  api.setConversationCollapsed = (next, opts) => { collapseCalls += 1; return orig(next, opts) }
  api.syncGuiWidth({ doc: win.document, viewportWidth: 1728, officialSidebarWidth: 56 })
  assert.equal(collapseCalls, 0)
  assert.equal(getConversationCollapsed(), false)
})

test('isOfficialSidebarCollapsed finds frame-subtree attr via column.closest', () => {
  const frame = { tag: 'frame', hasAttribute: (n) => n === 'data-sidebar-collapsed' }
  const column = {
    getBoundingClientRect: () => ({ width: 56 }),
    closest(sel) {
      if (selIsCollapsedAttr(sel)) return frame
      return null
    },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      // Bare document query would miss if only column.closest works — simulate that.
      if (selIsCollapsedAttr(sel) && !sel.includes('frame') && !sel.includes('dshDesktopFrame')) {
        return null
      }
      if (selIsCollapsedAttr(sel)) return frame
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  assert.equal(isOfficialSidebarCollapsed(doc), true)
})

test('findOfficialSidebarColumn hits dshDesktopSidebarSurface fixture', () => {
  const surface = {
    className: 'dshDesktopSidebarSurface',
    getBoundingClientRect: () => ({ width: 280 }),
    closest() { return null },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      if (typeof sel === 'string' && sel.includes('dshDesktopSidebarSurface')) return surface
      if (selIsSidebarColumn(sel) && sel.includes('sidebarCol')) return null
      return null
    },
  }
  assert.equal(findOfficialSidebarColumn(doc), surface)
})

test('isOfficialSidebarCollapsed ignores phantom attr not above the sidebar column', () => {
  const phantom = { tag: 'DIV', className: '', getBoundingClientRect: () => ({ width: 0 }) }
  const column = {
    getBoundingClientRect: () => ({ width: 280 }),
    closest() { return null },
    querySelector() { return null },
  }
  const doc = {
    querySelector(sel) {
      // Global bare query would return the phantom (the old bug).
      if (sel === '[data-sidebar-collapsed]') return phantom
      if (selIsCollapsedAttr(sel) && sel.includes('frame')) return null
      if (selIsSidebarColumn(sel)) return column
      return null
    },
  }
  globalThis.document = doc
  globalThis.window = { document: doc }
  assert.equal(isOfficialSidebarCollapsed(doc), false)
  assert.equal(officialSessionSidebarWidth({}), 280)
})

test('inferWorkbenchFocus maps collapsed / full / split geometry', () => {
  const env = { viewportWidth: 1200, officialSidebarWidth: 0 }
  assert.equal(inferWorkbenchFocus(makeState([], 780, false), env), WORKBENCH_FOCUS.chat)
  assert.equal(inferWorkbenchFocus(makeState([], 1200, true), env), WORKBENCH_FOCUS.gui)
  assert.equal(inferWorkbenchFocus(makeState([], 1180, true), env), WORKBENCH_FOCUS.gui)
  assert.equal(inferWorkbenchFocus(makeState([], 780, true), env), WORKBENCH_FOCUS.split)
})

test('setWorkbenchFocus chat/gui/split writes panel geometry and restores split width', () => {
  const win = setupWindow()
  const env = makeNativeEnv({ sessionId: 's1', tabs: ['omnimux-assets:library'] })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  const opts = { doc: win.document }

  setWorkbenchFocus(WORKBENCH_FOCUS.gui, opts, 'omnimux-assets:library')
  assert.equal(env.sidebarRight.isFullscreen(), true)
  assert.equal(getConversationCollapsed(), true)

  setWorkbenchFocus(WORKBENCH_FOCUS.split, opts, 'omnimux-assets:library')
  assert.equal(env.sidebarRight.isFullscreen(), false)
  assert.equal(env.sidebarRight.isExpanded(), true)
  assert.equal(getConversationCollapsed(), false)

  setWorkbenchFocus(WORKBENCH_FOCUS.chat, opts, 'omnimux-assets:library')
  assert.equal(env.sidebarRight.isExpanded(), false)
})

test('setWorkbenchFocus chat forces middle conversation open (right-closed session view)', () => {
  const win = setupWindow()
  const env = makeNativeEnv({ sessionId: 's-chat-mid', tabs: ['omnimux-assets:library'] })
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })
  const opts = { doc: win.document }

  setWorkbenchFocus(WORKBENCH_FOCUS.gui, opts, 'omnimux-assets:library')
  assert.equal(getConversationCollapsed(), true)
  setWorkbenchFocus(WORKBENCH_FOCUS.chat, opts, 'omnimux-assets:library')
  assert.equal(env.sidebarRight.isExpanded(), false)
  assert.equal(getConversationCollapsed(), false, 'closing right panel must show the session column')
})

test('createWorkbenchSidebarStore.open never claims product stage', () => {
  const win = setupWindow()
  let claimed = 0
  win.__omnimuxStage = { claim() { claimed += 1 } }
  let openedTab = null
  win.__omnimuxWorkbench = {
    open(opts) { openedTab = opts },
    isOpen() { return false },
    isActive() { return false },
    subscribe() { return () => {} },
  }
  const adapter = createWorkbenchSidebarStore({
    tabId: 'omnimux-assets:library',
    title: '资产库',
  })
  adapter.open()
  assert.deepEqual(openedTab, { tabId: 'omnimux-assets:library', title: '资产库' })
  openedTab = null
  adapter.set(true)
  assert.deepEqual(openedTab, { tabId: 'omnimux-assets:library', title: '资产库' })
  assert.equal(claimed, 0)
})

test('createWorkbenchSidebarStore.close uses closeTab not closePanel', () => {
  const win = setupWindow()
  const closed = []
  win.__omnimuxWorkbench = {
    closeTab(id) { closed.push(['tab', id]) },
    closePanel() { closed.push(['panel']) },
    isActive() { return false },
    subscribe() { return () => {} },
  }
  const adapter = createWorkbenchSidebarStore({ tabId: 'omnimux-clip:studio' })
  adapter.close()
  assert.deepEqual(closed, [['tab', 'omnimux-clip:studio']])
})

test('isActive is the rail arbitration verdict; isOpen keeps coexistence; a closed panel clears active', () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const assets = 'omnimux-assets:library'
  const clip = 'omnimux-clip:studio'
  let native = { expanded: true, kind: assets }
  api.bind({
    sessions: { list: { getSnapshot: () => ({ current: 's-active' }) } },
    sidebarRight: {
      mounted: { getSnapshot: () => 's-active', subscribe: () => () => {} },
      isExpanded: () => native.expanded,
      active: () => (native.kind ? { id: `tab:${native.kind}`, kind: native.kind } : null),
      openTabs: {
        getSnapshot: () => [
          { sessionId: 's-active', tabId: `tab:${assets}`, kind: assets },
          { sessionId: 's-active', tabId: `tab:${clip}`, kind: clip },
        ],
        subscribe: () => () => {},
      },
    },
  })

  assert.equal(isWorkbenchOpen(assets), true)
  assert.equal(isWorkbenchOpen(clip), true)
  assert.equal(isWorkbenchActive(assets), true)
  assert.equal(isWorkbenchActive(clip), false)
  assert.equal(api.isActive(assets), true)
  assert.equal(api.isActive(clip), false)
  assert.deepEqual(api.getRailVerdict(), { winner: 'row', tabId: assets, reason: 'focused-tab' })

  native = { expanded: true, kind: clip }
  api.syncActivation()
  assert.equal(api.isActive(assets), false)
  assert.equal(api.isActive(clip), true)
  assert.equal(isWorkbenchOpen(assets), true)

  const assetsStore = createWorkbenchSidebarStore({ tabId: assets })
  const clipStore = createWorkbenchSidebarStore({ tabId: clip })
  assert.equal(assetsStore.getSnapshot(), false)
  assert.equal(clipStore.getSnapshot(), true)

  native = { expanded: false, kind: clip }
  api.syncActivation()
  assert.equal(api.isActive(assets), false)
  assert.equal(api.isActive(clip), false)
  assert.equal(assetsStore.getSnapshot(), false)
  assert.equal(clipStore.getSnapshot(), false)
  assert.equal(api.getRailVerdict().winner, 'none')
})

test('a focused tab without a left rail row never lights any plugin row', () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  api.bind({
    sidebarRight: { isExpanded: () => true, active: () => ({ id: 'tab:5', kind: 'tab:5' }) },
  })
  assert.equal(api.isActive('omnimux-assets:library'), false)
  assert.deepEqual(api.getRailVerdict(), { winner: 'none', reason: 'tab-has-no-rail-row' })
})

test('resolveWorkbenchTabTitle prefers opts, then getTab, then human fallback (#345)', () => {
  assert.equal(resolveWorkbenchTabTitle('omnimux-assets:library', '自定义', () => ({ title: '资产库' })), '自定义')
  assert.equal(
    resolveWorkbenchTabTitle('omnimux-assets:library', '', () => ({ title: () => '资产库' })),
    '资产库',
  )
  assert.equal(
    resolveWorkbenchTabTitle('omnimux-social:workbench', '', () => ({ title: 'omnimux-social:workbench' })),
    WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-social:workbench'],
  )
  // 产品库已并入资产库：旧 Tab 类型不再是 occupant，也不再有人类可读兜底标题。
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-products:library'], undefined)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS_EN['omnimux-products:library'], undefined)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-accounts:library'], undefined)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-publish:library'], undefined)
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS['omnimux-pibrowse:workbench'], undefined)
  assert.equal(
    resolveWorkbenchTabTitle('omnimux-assets:library', undefined, undefined),
    '资产库',
  )
  assert.equal(
    resolveWorkbenchTabTitle('omnimux-market:plaza', undefined, undefined),
    '技能专家',
  )
  assert.notEqual(
    resolveWorkbenchTabTitle('omnimux-analytics:library', '', () => null),
    'omnimux-analytics:library',
  )
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS_EN['omnimux-market:plaza'], 'Skills & Experts')
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS_EN['omnimux-workflow:canvas'], 'Creative Canvas')
  assert.equal(WORKBENCH_TAB_TITLE_FALLBACKS_EN['omnimux-workflow:library'], 'Projects')
})

test('workbenchSplitMaxPanelPx keeps a visible conversation at 360px including Files', () => {
  setupWindow()
  assert.equal(WORKBENCH_CONVERSATION_MIN_PX, 360)
  const env = { viewportWidth: 1200, officialSidebarWidth: 280 }
  const files = makeState([{ id: 'editor:readme', type: 'editor', title: 'Files' }], 900, true)
  const record = focusRecordForTab('s-files-min', 'editor:readme')
  record.mode = WORKBENCH_FOCUS.split
  assert.equal(splitConversationMinApplies(files, { ...env, sessionId: 's-files-min' }), true)
  assert.equal(workbenchSplitMaxPanelPx(files, env), 560)

  const gui = makeState([{ id: 'omnimux-assets:library', type: 'omnimux-assets:library' }], 900, true)
  setConversationCollapsed(true, { persist: false })
  const guiRecord = focusRecordForTab('s-gui-min', 'omnimux-assets:library')
  guiRecord.mode = WORKBENCH_FOCUS.gui
  assert.equal(splitConversationMinApplies(gui, { ...env, sessionId: 's-gui-min' }), false)
})

test('syncSplitMaxCssVar writes the live split ceiling', () => {
  const win = setupWindow()
  const state = makeState([{ id: 'editor:home', type: 'editor', title: 'Files' }], 900, true)
  const record = focusRecordForTab('s-live-drag', 'editor:home')
  record.mode = WORKBENCH_FOCUS.split
  const env = { viewportWidth: 1200, officialSidebarWidth: 280, sessionId: 's-live-drag' }
  assert.equal(syncSplitMaxCssVar(state, env), true)
  assert.equal(win.document.documentElement.style.getPropertyValue('--omnimux-split-max'), '560px')
  const style = win.document.getElementById('omnimux-split-conversation-min-chrome')
  assert.ok(style)
  assert.match(style.textContent, /--omnimux-split-max/)
  const unsub = installSplitConversationMin(win.document)
  assert.equal(typeof unsub, 'function')
})

test('#505 regression: panel resolution never mistakes an AppFrame [data-dragging] node', () => {
  const win = setupWindow()
  win.innerWidth = 1728
  const doc = win.document
  const decoy = {
    className: 'appFrame_dragTarget',
    style: { width: '' },
    hasAttribute: (a) => a === 'data-dragging',
    setAttribute() {},
    removeAttribute() {},
    getBoundingClientRect: () => ({ x: 0, right: 280, width: 280 }),
  }
  doc.querySelector = (sel) => (String(sel).includes('data-dragging') ? decoy : null)
  installSplitConversationMin(doc)
  assert.equal(findWorkbenchPanelElement(doc), null)
  assert.equal(decoy.style.width, '')
})

test('#505 split-min CSS clamps the tagged real panel, not only mid-drag nodes', () => {
  assert.match(WORKBENCH_SPLIT_MIN_CSS, /\[data-omnimux-workbench-panel\]/)
  assert.doesNotMatch(WORKBENCH_SPLIT_MIN_CSS, /\[data-dsh-panel-host\]/)
  assert.doesNotMatch(WORKBENCH_SPLIT_MIN_CSS, /\[data-dragging\]/)
  // better-sidebar reserves the panel inside AppFrame. A root margin would
  // subtract it twice and make the measured conversation narrower than its area.
  assert.doesNotMatch(WORKBENCH_SPLIT_MIN_CSS, /#root|margin-right/)
})

test('#610 regression: panel host is never treated as the workbench panel', () => {
  const win = setupWindow()
  const hostAttrs = new Set()
  const host = {
    style: { width: '' },
    hasAttribute: (name) => hostAttrs.has(name),
    setAttribute: (name) => { hostAttrs.add(name) },
    removeAttribute: (name) => { hostAttrs.delete(name) },
    getBoundingClientRect: () => ({ x: 0, right: win.innerWidth, width: win.innerWidth }),
  }
  win.document.querySelector = (selector) => (
    String(selector).includes('data-dsh-panel-host') ? host : null
  )

  installSplitConversationMin(win.document)

  assert.equal(findWorkbenchPanelElement(win.document), null)
  assert.equal(host.hasAttribute(WORKBENCH_PANEL_ATTR), false)
  assert.equal(host.style.width, '')
})

test('#610 regression: a panel inside the viewport host receives the split marker', () => {
  workbenchDom = new JSDOM(`<!doctype html><html><head></head><body>
    <div data-pane="sidebar"></div>
    <div data-sidebar-right-session="s-610">
      <aside data-sidebar-right-panel="push" data-sidebar-right-open="true" style="position:absolute;right:0;width:900px"></aside>
    </div>
    <div data-dragging class="appFrame_dragTarget"></div>
  </body></html>`)
  const { window: win } = workbenchDom
  Object.defineProperty(win, 'innerWidth', { configurable: true, value: 1200 })
  globalThis.window = win
  globalThis.document = win.document
  const rail = win.document.querySelector('[data-pane="sidebar"]')
  const panel = win.document.querySelector('[data-sidebar-right-panel]')
  const dragging = win.document.querySelector('[data-dragging]')
  panel.getBoundingClientRect = () => ({ x: 300, right: 1200, width: 900 })
  rail.getBoundingClientRect = () => ({ x: 0, right: 280, width: 280 })
  dragging.getBoundingClientRect = () => ({ x: 0, right: 280, width: 280 })

  installSplitConversationMin(win.document)
  assert.equal(findWorkbenchPanelElement(win.document), panel)
  assert.equal(panel.hasAttribute(WORKBENCH_PANEL_ATTR), true)
  assert.equal(dragging.hasAttribute(WORKBENCH_PANEL_ATTR), false)
})

test('openWorkbench expands collapsed sidebarRight on preserveLayout reopen unless reveal is false (#1137)', async () => {
  const win = setupWindow()
  const api = installWorkbenchGlobal(win)
  const env = makeNativeEnv({
    sessionId: 's-reopen',
    tabs: ['omnimux-clip:studio', 'omnimux-workflow:canvas'],
    expanded: false,
  })
  // Simulate focusing an already-open tab where DSH leaves a collapsed sidebar closed.
  env.sidebarRight.openTab = () => {}
  bindWorkbenchDeps({ sidebarRight: env.sidebarRight, sidebarRightTabs: env.sidebarRightTabs, sessions: env.sessions })

  assert.equal(await api.open({ tabId: 'omnimux-clip:studio', timeoutMs: 0, preserveLayout: true }), true)
  assert.equal(env.sidebarRight.isExpanded(), true)
  assert.equal(env.calls.toggleExpanded, 1)

  assert.equal(await api.open({ tabId: 'omnimux-clip:studio', timeoutMs: 0, preserveLayout: true }), true)
  assert.equal(env.sidebarRight.isExpanded(), true)
  assert.equal(env.calls.toggleExpanded, 1)

  env.setExpanded(false)
  assert.equal(await api.open({ tabId: 'omnimux-workflow:canvas', timeoutMs: 0, preserveLayout: true }), true)
  assert.equal(env.sidebarRight.isExpanded(), true)
  assert.equal(env.calls.toggleExpanded, 2)

  env.setExpanded(false)
  assert.equal(await api.open({ tabId: 'omnimux-clip:studio', timeoutMs: 0, preserveLayout: true, reveal: false }), true)
  assert.equal(env.sidebarRight.isExpanded(), false)
})
