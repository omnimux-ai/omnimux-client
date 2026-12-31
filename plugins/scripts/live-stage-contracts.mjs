import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'

// Only published sidebar surfaces belong to `all`; canvas, clip, analytics (headless), and forms have no
// independent visible sidebar row. Selectors identify content, not page chrome.
export const STAGE_CONTENT = Object.freeze({
  workflow: '.omnimux-workflow-library-body',
  assets: '.omnimux-assets-body',
  inspiration: '.omnimux-inspiration-stage-body',
  market: '.sh-plaza-body',
  'tiktok-selection': '.omnimux-ttsel-stage-body',
  social: '.omnimux-social-stage-body',
  influencer: '.omnimux-influencer-stage-body',
})

export const STAGE_STATUS = Object.freeze({
  social: {
    loading: '.omnimux-social-analytics-wrap [role="status"][aria-busy="true"]',
  },
  inspiration: { loading: '.omnimux-inspiration-skeleton' },
  market: { status: '.sh-mkt-status:not(.left)' },
})

export function selectStages(stage) {
  assert.ok(stage === 'all' || Object.hasOwn(STAGE_CONTENT, stage), `Unknown stage: ${stage}`)
  return stage === 'all' ? Object.keys(STAGE_CONTENT) : [stage]
}

function snapshotRegisteredTabs(nativeTabs) {
  return Array.from(nativeTabs.values()).map((def) => {
    let title = def.title
    if (typeof title === 'function') {
      try {
        title = title('')
      } catch {
        title = def.kind || def.id
      }
    }
    return {
      kind: def.kind || def.id,
      title: typeof title === 'string' && title.trim() ? title.trim() : (def.kind || def.id),
      priority: def.priority,
      ...(Array.isArray(def.patterns) ? { patterns: [...def.patterns] } : {}),
      ...(Array.isArray(def.guide) ? { guide: [...def.guide] } : {}),
    }
  })
}

/** Execute the production client entry against controlled Host and kit seats.
 * No retired stage-store wrapper participates in this check.
 */
export async function captureStageContract(root, stage) {
  const plugin = `omnimux-${stage}`
  const hubRequire = createRequire(join(root, 'plugins/omnimux/package.json'))
  const require = createRequire(join(root, 'plugins', plugin, 'package.json'))
  const { build } = hubRequire('esbuild')
  const { JSDOM } = hubRequire('jsdom')
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
    <div data-slot="root">
      <aside data-pane="sidebar">
        <button type="button" role="treeitem" aria-selected="false">QA session</button>
      </aside>
      <main data-slot="conversation"></main>
      <aside data-sidebar-right-panel="push"></aside>
    </div>
  </body></html>`, {
    url: 'http://127.0.0.1:45120/', runScripts: 'outside-only', pretendToBeVisual: true,
  })
  const win = dom.window
  const sessionRow = win.document.querySelector('[role="treeitem"]')
  const conversation = win.document.querySelector('[data-slot="conversation"]')
  conversation.getBoundingClientRect = () => ({
    x: 280, y: 0, left: 280, top: 0, right: 700, bottom: 800, width: 420, height: 800,
  })
  const entries = []
  const slots = []
  const tabs = new Map()
  const nativeTabs = new Map()
  const disposers = []
  const stateListeners = new Set()
  const states = new Map()
  let sessionId = 'qa-session-a'
  const blank = () => ({ panelOpen: false, fullscreen: false, width: 640, activePane: 'main', splits: { kind: 'leaf', id: 'main', tabs: [] } })
  const state = () => {
    if (!states.has(sessionId)) states.set(sessionId, blank())
    return states.get(sessionId)
  }
  const emit = () => { for (const listener of stateListeners) listener() }
  const store = {
    getSnapshot: () => ({ sessionId, state: state() }),
    reduce(fn) { states.set(sessionId, fn(state())); emit() },
    subscribe(listener) { stateListeners.add(listener); return () => stateListeners.delete(listener) },
  }
  const sidebarRightTabs = {
    register(def) {
      const key = def.kind || def.id
      nativeTabs.set(key, def)
      tabs.set(key, def)
      return () => {
        nativeTabs.delete(key)
        tabs.delete(key)
      }
    },
    get: (kind) => nativeTabs.get(kind),
  }
  const sidebarRight = {
    mounted: {
      getSnapshot: () => sessionId,
      subscribe: store.subscribe,
    },
    openTabs: {
      getSnapshot: () => {
        const rows = []
        for (const [sid, s] of states.entries()) {
          for (const t of s.splits?.tabs ?? []) {
            rows.push({
              sessionId: sid,
              tabId: t.tabId || t.id,
              kind: t.kind || t.id,
              contentId: `page://${t.kind || t.id}`,
            })
          }
        }
        return rows
      },
      subscribe: store.subscribe,
    },
    isExpanded: () => state().panelOpen === true,
    toggleExpanded() {
      store.reduce((s) => ({ ...s, panelOpen: !s.panelOpen, fullscreen: s.panelOpen ? false : s.fullscreen }))
    },
    isFullscreen: () => state().fullscreen === true,
    enterFullscreen() {
      store.reduce((s) => ({ ...s, panelOpen: true, fullscreen: true }))
    },
    exitFullscreen() {
      store.reduce((s) => ({ ...s, fullscreen: false }))
    },
    active: () => {
      const kind = state().splits.active
      if (!kind) return null
      const match = state().splits.tabs.find((t) => (t.kind || t.id) === kind || t.id === kind)
      return { id: match?.tabId || match?.id || kind, kind }
    },
    openTab(kind, opts) {
      const tabId = `native:${sessionId}:${kind}`
      const tab = { id: kind, tabId, kind, ...(opts?.params ? { params: opts.params } : {}) }
      store.reduce((s) => ({ ...s, panelOpen: true, splits: {
        ...s.splits, active: kind,
        tabs: [...s.splits.tabs.filter((t) => (t.kind || t.id) !== kind), tab],
      } }))
    },
    focus(tabId) {
      const match = state().splits.tabs.find((t) => (t.tabId || t.id) === tabId || (t.kind || t.id) === tabId)
      if (!match) return
      store.reduce((s) => ({ ...s, panelOpen: true, splits: { ...s.splits, active: match.kind || match.id } }))
    },
    close(tabId) {
      store.reduce((s) => {
        const remaining = s.splits.tabs.filter((t) => (t.tabId || t.id) !== tabId && t.id !== tabId)
        return { ...s, splits: { ...s.splits, tabs: remaining, active: remaining.at(-1)?.kind || remaining.at(-1)?.id } }
      })
    },
  }
  const ctx = {
    sidebarRight,
    sidebarRightTabs,
    get: (name) => ctx[name],
    sessions: { list: { getSnapshot: () => ({ current: sessionId }), subscribe: store.subscribe } },
    workspaces: { list: { getSnapshot: () => ({ workspaces: [] }), subscribe: () => () => {} } },
    layout: { closeDetails() {}, openDetails() {} },
    locale: { register: () => () => {}, bind: () => (key) => key, subscribe: () => () => {}, getSnapshot: () => 'en' },
    slots: {
      inject(_name, fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
      register(options, component) { slots.push({ options, component }); return () => {} },
    },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') disposers.push(dispose) },
    inject(_names, fn) { return fn(ctx) },
  }
  const sidebarRows = []
  win.__omnimuxSidebar = { register(row) {
    const record = { ...row, element: row.create() }
    sidebarRows.push(record)
    win.document.body.append(record.element)
    return () => { sidebarRows.splice(sidebarRows.indexOf(record), 1); record.element.remove() }
  } }
  const react = require('react')
  const marketReact = { ...react, useState: (value) => [value, () => {}], useEffect() {}, useLayoutEffect() {} }
  let kitStage = null
  win.require = (name) => name === 'react' && stage === 'market' ? marketReact : (name === 'dsh-ui-kit' || name === 'dsh-ui-kit/sidebar-entry')
    ? {
        createSidebarEntry(options) { entries.push(options); return () => {} },
        createWorkbenchStageStore(options) {
          assert.ok(kitStage, 'dsh-ui-kit stage module must be loaded before plugin apply')
          return kitStage.createWorkbenchStageStore(options)
        },
        createWorkbenchSidebarEntry(options) {
          assert.ok(kitStage, 'dsh-ui-kit stage module must be loaded before plugin apply')
          const { tabId, title, path, ...rest } = options
          const stageStore = kitStage.createWorkbenchStageStore({
            tabId,
            title: title ?? rest.label,
            ...(path ? { path } : {}),
          })
          entries.push({ ...rest, stageStore })
          return () => {}
        },
      }
    : name === '@deepseek-ai/dsh-client-ui-primitives' ? {} : require(name)
  // 资产库的产品库 Tab 在构建期复用产品插件的浏览器安全 UI 源库（`omnimux-products/ui`）。
  // 那是本仓内的 JSX 源码，不是 npm 运行时依赖：`packages: 'external'` 会把它留给 Node
  // 的 require，而 Node 不认识 `.jsx`。这里按包自身 exports 声明解析回源码路径，随
  // 入口一起打包——判的是同一份生产源码，不是替身。
  const localUiPackages = {}
  for (const relPkg of ['plugins/omnimux-products', 'packages/client-shared']) {
    const manifest = JSON.parse(readFileSync(join(root, relPkg, 'package.json'), 'utf8'))
    const pkgName = manifest.name
    for (const [subpath, rawTarget] of Object.entries(manifest.exports ?? {})) {
      const target = typeof rawTarget === 'string'
        ? rawTarget
        : (rawTarget && typeof rawTarget === 'object' ? (rawTarget.import || rawTarget.default) : '')
      if (subpath === '.' || typeof target !== 'string' || !target.startsWith('./src/')) continue
      localUiPackages[`${pkgName}/${subpath.slice(2)}`] = join(root, relPkg, target.slice(2))
    }
  }
  const compile = async (entry) => (await build({
    absWorkingDir: root, entryPoints: [entry], bundle: true, packages: 'external',
    platform: 'browser', format: 'cjs', jsx: 'automatic', write: false, logLevel: 'silent',
    alias: localUiPackages,
  })).outputFiles[0].text
  const evaluate = (code) => {
    const mod = { exports: {} }
    win.eval(`(function(module, exports, require) {\n${code}\n})`).call(win, mod, mod.exports, win.require)
    return mod.exports
  }
  try {
    kitStage = evaluate(await compile('packages/dsh-ui-kit/src/stage/createSidebarEntry.ts'))
    const wb = evaluate(await compile('plugins/omnimux/src/client/workbench.js'))
    const api = wb.installWorkbenchGlobal(win)
    api.bind(ctx)
    disposers.push(wb.installSidebarActivation({ document: win.document }))
    const settle = async () => {
      for (let i = 0; i < 12; i++) await Promise.resolve()
      api.syncActivation()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    }
    const setSessionSelected = async (selected) => {
      sessionRow.setAttribute('aria-selected', selected ? 'true' : 'false')
      await settle()
    }
    if (stage === 'market') {
      execFileSync(process.execPath, ['scripts/concat-client.mjs'], { cwd: join(root, 'plugins', plugin), stdio: 'pipe' })
      let client
      win.__ModuleLoader__ = { load: ({ factory }) => { client = factory(win.require) } }
      win.eval(readFileSync(join(root, 'plugins', plugin, 'lib/client.js'), 'utf8'))
      client.apply(ctx)
      // Capture the production coordinator registration and click its real DOM
      // entry. PR #785 places this sole row between projects (4) and publish (4.2).
      assert.equal(slots.filter((slot) => slot.options.name === 'sidebar.footer.action').length, 0, 'Market must not retain a footer action')
      assert.equal(sidebarRows.length, 1, 'Market must register one sidebar row')
      const { id, rank, element: action } = sidebarRows[0]
      assert.equal(id, 'omnimux-market-entry')
      assert.equal(rank, 4.1, 'Market must sit directly below projects and above publish')
      assert.equal(action.tagName, 'BUTTON')
      const datasetKey = 'data-omnimux-market-entry'
      assert.ok(action.hasAttribute(datasetKey), 'Market is missing its sidebar marker')
      assert.equal(win.document.querySelectorAll(`[${datasetKey}]`).length, 1)
      const lifecycle = JSON.parse(readFileSync(join(root, 'plugins/omnimux/src/plugin-lifecycle.json'), 'utf8'))
      assert.equal(Object.hasOwn(lifecycle, plugin), false, 'Market must remain available in formal releases')
      action.click()
      await settle()
      const tabId = state().splits.active
      assert.equal(tabId, 'omnimux-market:plaza')
      assert.ok(tabs.has(tabId) && api.isActive(tabId), 'Market action must activate its registered Tab')
      assert.equal(sidebarRight.isExpanded(), true, 'Market must expand the official right panel')
      assert.equal(sidebarRight.active()?.kind, tabId, 'Market must be the official current right Tab')
      // workbench-split.md Primary-entry intents (#2516): an untouched left-row Tab opens fullscreen.
      assert.equal(api.getFocus(), 'gui', 'Market first left-row open must be right-panel fullscreen')
      assert.equal(nativeTabs.has(tabId), true, 'Market must register via native sidebarRightTabs')
      assert.equal(tabs.get(tabId).id, `omnimux-tab:${tabId}`)
      assert.equal(tabs.get(tabId).kind, tabId)
      assert.equal(tabs.get(tabId).multiple, false)
      assert.equal(tabs.get(tabId).priority, 'extension')
      assert.equal(action.dataset.active, 'true')
      assert.ok(!win.document.documentElement.dataset.dshProductStage, 'Market must not claim an overlay')
      // Session precedence applies only while the conversation is visible (not in fullscreen).
      api.setFocus('split')
      await settle()
      await setSessionSelected(true)
      assert.equal(api.getRailVerdict().winner, 'session', 'Selected conversation must own the single activation slot')
      assert.equal(api.isActive(tabId), false, 'Market row must yield to the selected conversation')
      assert.notEqual(action.dataset.active, 'true')
      assert.equal(sidebarRight.active()?.kind, tabId, 'Session precedence must not close the current right Tab')
      await setSessionSelected(false)
      assert.ok(api.isActive(tabId), 'Market row must recover when the conversation releases the activation slot')
      assert.equal(action.dataset.active, 'true')
      action.click()
      await settle()
      assert.equal(state().splits.tabs.filter((tab) => tab.id === tabId).length, 1, 'Market must not duplicate its Tab')
      api.closePanel()
      await settle()
      assert.equal(api.isActive(tabId), false)
      assert.equal(sidebarRight.isExpanded(), false)
      assert.notEqual(action.dataset.active, 'true')
      action.click()
      await settle()
      assert.ok(api.isActive(tabId), 'Market must reopen its collapsed panel')
      assert.equal(api.getFocus(), 'split', 'Market reopen must restore the remembered split choice')
      sessionId = 'qa-session-b'
      emit()
      await settle()
      assert.equal(api.isActive(tabId), false, 'Market must not leak across sessions')
      assert.equal(sidebarRight.active(), null, 'Market Tab must be absent from session B')
      sessionId = 'qa-session-a'
      emit()
      await settle()
      assert.ok(api.isActive(tabId), 'Market must restore session A')
      assert.equal(sidebarRight.active()?.kind, tabId, 'Market must restore the official current Tab in session A')
      const registeredTabs = snapshotRegisteredTabs(nativeTabs)
      for (const dispose of disposers.splice(0).reverse()) dispose()
      assert.equal(sidebarRows.length, 0, 'Market must dispose its coordinator registration')
      assert.equal(win.document.querySelectorAll(`[${datasetKey}]`).length, 0)
      assert.equal(tabs.has(tabId), false, 'Market must dispose its registered Tab')
      const i18nMod = evaluate(await compile(`plugins/${plugin}/src/client/i18n.js`))
      const allowedStatusTexts = [i18nMod.ZH, i18nMod.EN].flatMap(
        (dict) => [dict['mkt.empty'], dict['search.empty'], dict['expert.empty']],
      )
      assert.ok(allowedStatusTexts.length === 6 && allowedStatusTexts.every((text) => typeof text === 'string' && text.trim()), 'Market empty-state translations are missing')
      return {
        stage, plugin, selector: `[${datasetKey}]`, tabId, content: STAGE_CONTENT[stage],
        ...STAGE_STATUS[stage], allowedStatusTexts, adapter: 'sidebar-coordinator', rank,
        defaultFocus: 'gui', activationModel: 'official-right-tab-with-session-precedence',
        registeredTabs,
      }
    }
    const hostStyles = [...win.document.head.querySelectorAll('style')]
    const client = evaluate(await compile(`plugins/${plugin}/src/client/index.js`))
    client.apply(ctx)
    assert.equal(entries.length, 1, `${plugin}: expected one actual kit sidebar entry`)
    const { stageStore: adapter, datasetKey } = entries[0]
    assert.match(datasetKey, /^data-[\w-]+-entry$/)
    for (const method of ['getSnapshot', 'subscribe', 'open', 'close', 'set', 'readBox']) {
      assert.equal(typeof adapter?.[method], 'function', `${plugin}: missing ${method}`)
    }
    assert.equal(adapter.getSnapshot(), false)
    let notifications = 0
    const unsubscribe = adapter.subscribe(() => notifications++)
    assert.equal(typeof unsubscribe, 'function', `${plugin}: subscribe must return disposer`)
    adapter.open()
    await settle()
    assert.equal(adapter.getSnapshot(), true, `${plugin}: open must activate the registered Tab`)
    // workbench-split.md Primary-entry intents (#2516): an untouched left-row Tab opens fullscreen.
    assert.equal(api.getFocus(), 'gui', `${plugin}: first left-row open of an untouched Tab must be right-panel fullscreen`)
    const tabId = state().splits.active
    assert.ok(tabs.has(tabId), `${plugin}: opened an unregistered Tab ${tabId}`)
    assert.equal(sidebarRight.isExpanded(), true, `${plugin}: official right panel must be expanded`)
    assert.equal(sidebarRight.active()?.kind, tabId, `${plugin}: official right panel must expose the current Tab`)
    assert.ok(notifications > 0, `${plugin}: subscription did not observe open`)
    assert.ok(!win.document.documentElement.dataset.dshProductStage, 'sidebar must not claim an overlay')
    // The user chooses three columns (chat-toggle); that choice is remembered per Tab.
    api.setFocus('split')
    await settle()
    assert.equal(api.getFocus(), 'split', `${plugin}: an explicit split choice must apply`)
    await setSessionSelected(true)
    assert.equal(api.getRailVerdict().winner, 'session', `${plugin}: selected conversation must own the single activation slot`)
    assert.equal(adapter.getSnapshot(), false, `${plugin}: sidebar row must yield to the selected conversation`)
    assert.equal(sidebarRight.active()?.kind, tabId, `${plugin}: session precedence must not close the current right Tab`)
    assert.equal(state().splits.tabs.filter((tab) => tab.id === tabId).length, 1, `${plugin}: session precedence must not duplicate its Tab`)
    await setSessionSelected(false)
    assert.equal(adapter.getSnapshot(), true, `${plugin}: sidebar row must recover when the conversation releases the activation slot`)
    api.closePanel()
    await settle()
    assert.equal(adapter.getSnapshot(), false)
    assert.equal(sidebarRight.isExpanded(), false, `${plugin}: close must collapse the official right panel`)
    adapter.open()
    await settle()
    assert.equal(adapter.getSnapshot(), true, `${plugin}: explicit open must restore a collapsed panel`)
    assert.equal(api.getFocus(), 'split', `${plugin}: sidebar reopen must restore the remembered split choice`)
    api.setFocus('split')
    adapter.open()
    await settle()
    assert.equal(api.getFocus(), 'split', `${plugin}: sidebar navigation must preserve a split preference`)
    api.setFocus('split')
    api.closePanel()
    await settle()
    adapter.open()
    await settle()
    assert.equal(api.getFocus(), 'split', `${plugin}: sidebar reopen must preserve a split preference`)
    assert.equal(state().splits.tabs.filter((tab) => tab.id === tabId).length, 1, `${plugin}: sidebar navigation must not duplicate its Tab`)
    for (const mode of ['split', 'gui']) {
      api.setFocus(mode)
      api.closePanel()
      await settle()
      assert.equal(api.getFocus(), 'chat')
      assert.equal(state().panelOpen, false, `${plugin}: closing must leave the session panel closed`)
      // Ordinary opens restore the current tab's remembered split/gui preference.
      assert.equal(await api.open({ tabId }), true, `${plugin}: ordinary reopen must succeed`)
      await settle()
      assert.equal(api.getFocus(), mode, `${plugin}: reopen must preserve ${mode} preference`)
    }
    const box = adapter.readBox()
    for (const key of ['top', 'left', 'width', 'height']) assert.ok(Number.isFinite(box[key]), `${plugin}: invalid readBox.${key}`)
    api.setFocus('split')
    adapter.set(false)
    await settle()
    assert.equal(adapter.getSnapshot(), false)
    adapter.set(true)
    await settle()
    assert.equal(adapter.getSnapshot(), true)
    assert.equal(api.getFocus(), 'split', `${plugin}: sidebar set(true) must preserve split focus`)
    assert.ok(!win.document.documentElement.dataset.dshProductStage, 'sidebar reopen must not claim an overlay')
    sessionId = 'qa-session-b'
    emit()
    await settle()
    assert.equal(adapter.getSnapshot(), false, `${plugin}: active Tab leaked across sessions`)
    assert.equal(sidebarRight.active(), null, `${plugin}: official current Tab leaked across sessions`)
    assert.equal(sidebarRight.mounted.getSnapshot(), sessionId, `${plugin}: sidebarRight service must follow the session`)
    assert.equal(api.getSnapshot()?.sessionId, sessionId, `${plugin}: workbench snapshot must follow the session`)
    assert.deepEqual(state().splits.tabs, [], `${plugin}: viewport leaked across sessions`)
    sessionId = 'qa-session-a'
    emit()
    await settle()
    assert.equal(adapter.getSnapshot(), true, `${plugin}: failed to restore session A`)
    assert.equal(sidebarRight.active()?.kind, tabId, `${plugin}: failed to restore the official current Tab in session A`)
    unsubscribe()
    const afterUnsubscribe = notifications
    adapter.close()
    await settle()
    assert.equal(adapter.getSnapshot(), false)
    assert.equal(notifications, afterUnsubscribe, `${plugin}: listener survived unsubscribe`)
    const registeredTabs = snapshotRegisteredTabs(nativeTabs)
    return {
      stage, plugin, selector: `[${datasetKey}]`, tabId, content: STAGE_CONTENT[stage],
      ...STAGE_STATUS[stage], adapter: 'six-methods-and-disposer', defaultFocus: 'gui',
      activationModel: 'official-right-tab-with-session-precedence',
      registeredTabs,
    }
  } finally {
    for (const dispose of disposers.reverse()) dispose()
    win.close()
  }
}

export async function captureStageContracts(root, stages = Object.keys(STAGE_CONTENT)) {
  assert.ok(stages.length > 0, 'Zero stage targets')
  const targets = []
  for (const stage of stages) targets.push(await captureStageContract(root, stage))
  return targets
}

/**
 * Verify that published extension workbench tabs remain reachable in the
 * right-sidebar Guide "More Tools" menu (development & production channels),
 * and that production Alpha gating blocks both `guide-unpinned` and `extension-tab`.
 */
export async function verifyGuideMoreToolsReachability(root, targets) {
  assert.ok(Array.isArray(targets) && targets.length > 0, 'Zero stage targets for More Tools reachability check')
  const defsByKind = new Map()
  for (const target of targets) {
    for (const def of target.registeredTabs ?? []) {
      const kind = typeof def?.kind === 'string' ? def.kind.trim() : ''
      if (kind && !defsByKind.has(kind)) defsByKind.set(kind, def)
    }
  }
  const allDefs = Array.from(defsByKind.values())
  assert.ok(
    allDefs.length >= targets.length,
    `Expected at least ${targets.length} registered right-sidebar tabs, got ${allDefs.length}`,
  )

  const hubRequire = createRequire(join(root, 'plugins/omnimux/package.json'))
  const { build } = hubRequire('esbuild')
  const loadModule = async (entry) => {
    const out = await build({
      absWorkingDir: root,
      entryPoints: [entry],
      bundle: true,
      packages: 'external',
      platform: 'browser',
      format: 'cjs',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
    })
    const mod = { exports: {} }
    new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, hubRequire)
    return mod.exports
  }

  const { resolveGuideMoreTools } = await loadModule('plugins/omnimux/src/client/guide-more-menu.jsx')
  const { isAlphaEntry } = await loadModule('plugins/omnimux/src/client/sidebar-explore-registry.js')
  const isAlphaKind = (kind) => {
    const prefix = kind.includes(':') ? kind.split(':')[0] : kind
    return Boolean(isAlphaEntry(prefix) || isAlphaEntry(kind))
  }
  const qualifiesAsExtension = (def) => (
    Boolean(def?.kind)
    && def.kind !== 'guide'
    && !(Array.isArray(def.patterns) && def.patterns.length > 0)
    && (def.priority ?? 'extension') === 'extension'
    && !(Array.isArray(def.guide) && def.guide.length > 0)
  )

  const expectedExtensionKinds = allDefs.filter(qualifiesAsExtension).map((def) => def.kind)
  assert.ok(
    expectedExtensionKinds.length >= targets.length,
    `Expected at least ${targets.length} qualifying extension tabs, got ${expectedExtensionKinds.length}`,
  )
  for (const target of targets) {
    assert.ok(defsByKind.has(target.tabId), `Stage ${target.stage} tab ${target.tabId} missing from captured registeredTabs`)
  }

  const devItems = resolveGuideMoreTools({
    entries: [],
    sidebarRightTabs: { entries: () => allDefs },
    exploreItems: [],
    channel: 'development',
  })
  const devKinds = new Set(devItems.map((item) => item.kind))
  const missingDev = expectedExtensionKinds.filter((kind) => !devKinds.has(kind))
  assert.deepEqual(missingDev, [], `Extension tab(s) missing from development More Tools menu: ${missingDev.join(', ')}`)

  assert.equal(
    isAlphaKind('omnimux-market:plaza'),
    false,
    'omnimux-market:plaza must remain non-Alpha so production reachability cannot collapse to empty',
  )
  const nonAlphaExpectedKinds = expectedExtensionKinds.filter((kind) => !isAlphaKind(kind))
  assert.ok(
    nonAlphaExpectedKinds.length > 0,
    'Expected at least one non-Alpha extension tab for production More Tools reachability check',
  )

  const prodItems = resolveGuideMoreTools({
    entries: [{ id: 'omnimux-avatar:studio:main', label: 'Avatar Alpha', pinned: false }],
    sidebarRightTabs: {
      entries: () => [
        ...allDefs,
        { kind: 'omnimux-avatar:studio', title: 'Avatar Studio', priority: 'extension' },
      ],
    },
    exploreItems: [],
    channel: 'production',
  })
  assert.ok(prodItems.length > 0, 'Production More Tools menu must remain non-empty')
  const prodKinds = new Set(prodItems.map((item) => item.kind))
  assert.equal(
    prodItems.some((item) => item.kind.startsWith('omnimux-avatar') || isAlphaKind(item.kind)),
    false,
    'Alpha plugin leaked into production More Tools menu (including truncated namespaced kind)',
  )
  const missingProd = nonAlphaExpectedKinds.filter((kind) => !prodKinds.has(kind))
  assert.deepEqual(missingProd, [], `Non-Alpha extension tab(s) missing from production More Tools menu: ${missingProd.join(', ')}`)

  return {
    checkedTabCount: expectedExtensionKinds.length,
    devCount: devItems.length,
    prodCount: prodItems.length,
  }
}
