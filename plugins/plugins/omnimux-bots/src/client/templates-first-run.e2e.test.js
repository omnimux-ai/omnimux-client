import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { READ_ONLY_BOUNDARY_HEADING } from '../templates.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileBundle() {
  const katexCssStub = {
    name: 'katex-css-stub',
    setup(build) {
      build.onResolve({ filter: /katex.*\.css$/ }, args => ({ path: args.path, namespace: 'katex-stub' }))
      build.onLoad({ filter: /.*/, namespace: 'katex-stub' }, () => ({ contents: '', loader: 'js' }))
    },
  }
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { BotTree } from './tree.jsx'
        export { BotTemplatesDialog } from './BotTemplatesDialog.jsx'
        export { BotFormModal } from './commands.jsx'
        export { TaskActionDock } from './TaskHeaderBar.jsx'
        export { zh, en } from './locales.js'
      `,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'text', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty' },
    plugins: [dshPrimitivesForTest(), katexCssStub],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileBundle()

const makeT = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

function makeStore(initial) {
  let state = initial
  const listeners = new Set()
  const useStore = selector => {
    const React = require('react')
    return React.useSyncExternalStore(
      cb => { listeners.add(cb); return () => listeners.delete(cb) },
      () => selector(state),
    )
  }
  return {
    useStore,
    set(next) {
      state = next
      for (const cb of listeners) cb()
    },
    get: () => state,
  }
}

function setupDom(t) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const prevGlobals = new Map()
  const setGlobal = (key, val) => {
    prevGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true })
  }
  dom.window.matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  dom.window.requestAnimationFrame = cb => setTimeout(cb, 0)
  dom.window.cancelAnimationFrame = id => clearTimeout(id)
  setGlobal('window', dom.window)
  setGlobal('document', dom.window.document)
  setGlobal('Element', dom.window.Element)
  setGlobal('HTMLElement', dom.window.HTMLElement)
  setGlobal('Node', dom.window.Node)
  setGlobal('Event', dom.window.Event)
  setGlobal('MouseEvent', dom.window.MouseEvent)
  setGlobal('PointerEvent', dom.window.PointerEvent ?? dom.window.MouseEvent)
  setGlobal('KeyboardEvent', dom.window.KeyboardEvent)
  setGlobal('ResizeObserver', dom.window.ResizeObserver)
  setGlobal('requestAnimationFrame', dom.window.requestAnimationFrame)
  setGlobal('cancelAnimationFrame', dom.window.cancelAnimationFrame)
  setGlobal('getComputedStyle', dom.window.getComputedStyle.bind(dom.window))
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const React = require('react')
  const { createRoot } = require('react-dom/client')
  const module = { exports: {} }
  const fn = runInThisContext(`(function (require, module, exports) { ${BUNDLE_CODE}\n})`)
  fn(require, module, module.exports)
  const root = createRoot(dom.window.document.getElementById('root'))

  t.after(async () => {
    await React.act(async () => { root.unmount() })
    dom.window.close()
    for (const [key, desc] of prevGlobals.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
  })

  return { dom, React, root, mod: module.exports }
}

function setNativeValue(win, el, value) {
  const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter.call(el, value)
  el.dispatchEvent(new win.Event('input', { bubbles: true }))
}

test('empty onboard card opens template gallery, filters, prefills readOnlyStart form, validates duplicate names, and submits templateId + firstRun', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)
  const submitted = []

  const botsStore = makeStore({
    phase: 'ready',
    bots: [],
    mainBotIds: [],
    sections: [],
    rooms: [],
    roomRows: [],
    privateArchives: [],
    prefs: {},
    ownedSessionIds: [],
    blockedSessionIds: [],
    readOnly: false,
    tasks: [],
    works: [],
    recentStoppedWorks: [],
    pausedWorks: [],
    waiting: {},
    approvals: [],
    botActivity: {},
  })
  const sessionsStore = makeStore({ ids: [], byId: {} })
  const wsStore = makeStore({ items: [{ workspaceId: 'ws-team', title: 'Team' }] })
  const statusStore = makeStore(new Map())

  await React.act(async () => {
    root.render(React.createElement(mod.BotTree, {
      t: tZh,
      wide: true,
      useBots: botsStore.useStore,
      useSessions: sessionsStore.useStore,
      useWorkspaces: wsStore.useStore,
      useSessionStatus: statusStore.useStore,
      readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
      run: async payload => {
        submitted.push(payload)
        return { botId: 'bot-new', sessionId: 's-new' }
      },
      refresh: async () => {},
      openSession: () => {},
    }))
  })

  // Keep the 3-button .omx-bot-onboard-actions row aligned with the P0 sidebar; template button lives in sibling row
  const onboardBtns = [...dom.window.document.querySelectorAll('.omx-bot-onboard-actions button')]
  assert.deepEqual(onboardBtns.map(b => b.textContent.trim()), ['创建主 Bot', '自定义', '跳过'])
  const tplEntryBtn = dom.window.document.querySelector('.omx-bot-onboard-template-btn')
  assert.equal(tplEntryBtn?.textContent?.trim(), '从模板新建')

  await React.act(async () => { tplEntryBtn.click() })
  const socialChip = dom.window.document.querySelector('[data-tpl-category="social"]')
  assert.ok(socialChip)
  await React.act(async () => { socialChip.click() })
  assert.equal(dom.window.document.querySelectorAll('[role="option"][data-tpl-id]').length, 2)

  // Search narrows down to repo-code-reviewer across categories
  const allChip = dom.window.document.querySelector('[data-tpl-category="all"]')
  await React.act(async () => { allChip.click() })
  const searchInput = dom.window.document.querySelector('.omx-tpl-search-input input')
  await React.act(async () => { setNativeValue(dom.window, searchInput, '代码评审') })
  const rows = [...dom.window.document.querySelectorAll('[role="option"][data-tpl-id]')]
  assert.equal(rows.length, 1)
  assert.equal(rows[0].getAttribute('data-tpl-id'), 'repo-code-reviewer')

  // Select template -> opens prefilled BotFormModal
  const useBtn = [...dom.window.document.querySelectorAll('button')].find(b => b.textContent.trim() === '使用此模板')
  await React.act(async () => { useBtn.click() })

  const formDialog = dom.window.document.querySelector('.omx-bot-form-dialog')
  assert.ok(formDialog)
  const nameInput = formDialog.querySelector('input[placeholder="输入 Bot 名称"]')
  assert.equal(nameInput.value, '代码评审与排障助手')
  const textarea = formDialog.querySelector('textarea')
  assert.ok(textarea.value.includes(READ_ONLY_BOUNDARY_HEADING))

  // Toggle readOnlyStart switch off then back on -> updates boundary section live
  const roSwitch = formDialog.querySelector('[role="switch"][aria-label="默认只读起步"]')
  assert.equal(roSwitch.getAttribute('aria-checked'), 'true')
  await React.act(async () => { roSwitch.click() })
  assert.equal(textarea.value.includes(READ_ONLY_BOUNDARY_HEADING), false)
  await React.act(async () => { roSwitch.click() })
  assert.equal(textarea.value.includes(READ_ONLY_BOUNDARY_HEADING), true)

  // Submit sends templateId, firstRun, readOnlyStart
  const submitBtn = formDialog.querySelector('button[type="submit"]')
  assert.equal(submitBtn.disabled, false)
  await React.act(async () => { submitBtn.click() })
  await React.act(async () => { await new Promise(r => setImmediate(r)) })

  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].action, 'createBot')
  assert.equal(submitted[0].templateId, 'repo-code-reviewer')
  assert.equal(submitted[0].firstRun, true)
  assert.equal(submitted[0].readOnlyStart, true)
  assert.equal(dom.window.document.body.textContent.includes('·'), false)
})

test('FirstRunBootCard renders attached pending dock, failed retry, and disappears cleanly once kickoff finishes', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)
  const retried = []

  const botsStore = makeStore({
    phase: 'ready',
    bots: [{
      id: 'b-1',
      name: '爆款脚本编导',
      sessionId: 's-1',
      templateId: 'viral-script-editor',
      color: 'orange',
      firstRun: true,
      firstRunKickoff: { status: 'pending', requestId: 'kickoff:b-1:1', updatedAt: 1 },
      segments: [],
      tasks: [],
    }],
    mainBotIds: ['b-1'],
    sections: [],
    rooms: [],
    approvals: [],
    pausedWorks: [],
    tasks: [],
    works: [],
    botActivity: {},
    readOnly: false,
  })
  const botsClient = {
    subscribe: () => () => {},
    getSnapshot: () => botsStore.get(),
    retryKickoff: async (botId) => {
      retried.push(botId)
      const prev = botsStore.get()
      botsStore.set({
        ...prev,
        bots: prev.bots.map(b => b.id === botId ? { ...b, firstRunKickoff: { status: 'sent', requestId: 'kickoff:b-1:2', updatedAt: 2 } } : b),
      })
    },
  }

  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: tZh,
      sessionId: 's-1',
      useBots: botsStore.useStore,
      botsClient,
    }))
  })

  // Pending state shows compact attached 3-step boot dock (no duplicate header/badge echo)
  const dock = dom.window.document.querySelector('.omx-task-dock')
  assert.equal(dock?.getAttribute('data-attached-only'), 'true')
  assert.equal(dom.window.document.querySelector('.omx-first-run-card')?.getAttribute('data-omx-first-run-state'), 'pending')
  assert.equal(dom.window.document.querySelectorAll('.omx-first-run-step').length, 3)
  const pendingAvatar = dom.window.document.querySelector('.omx-first-run-avatar .omx-avatar')
  assert.equal(pendingAvatar?.getAttribute('data-state'), 'running')
  assert.equal(pendingAvatar?.getAttribute('data-watch'), 'true')

  // Failed state shows sanitized error and Retry button
  await React.act(async () => {
    const prev = botsStore.get()
    botsStore.set({
      ...prev,
      bots: [{ ...prev.bots[0], firstRunKickoff: { status: 'failed', error: '模型凭据校验超时', requestId: 'kickoff:b-1:1', updatedAt: 2 } }],
    })
  })
  const failedCard = dom.window.document.querySelector('.omx-first-run-card')
  assert.equal(failedCard?.getAttribute('data-omx-first-run-state'), 'failed')
  assert.equal(failedCard?.querySelector('.omx-first-run-avatar .omx-avatar')?.getAttribute('data-state'), 'failed')
  assert.match(failedCard.textContent, /模型凭据校验超时/)

  const retryBtn = [...failedCard.querySelectorAll('button')].find(b => b.textContent.trim() === '重新尝试')
  await React.act(async () => { retryBtn.click() })
  await React.act(async () => { await new Promise(r => setImmediate(r)) })
  assert.deepEqual(retried, ['b-1'])

  // After retry succeeds (sent & idle), dock vanishes completely with zero persistent hint banner
  assert.equal(dom.window.document.querySelector('.omx-first-run-hint'), null)
  assert.equal(dom.window.document.querySelector('.omx-first-run-card'), null)
  assert.equal(dom.window.document.querySelector('.omx-task-dock'), null)

  // When firstRun exits, dock remains absent
  await React.act(async () => {
    const prev = botsStore.get()
    botsStore.set({
      ...prev,
      bots: [{ ...prev.bots[0], firstRun: false }],
    })
  })
  assert.equal(dom.window.document.querySelector('.omx-task-dock'), null)
  assert.equal(dom.window.document.body.textContent.includes('·'), false)
})

test('FirstRunBootCard honors boolean sessionStatus.running and isolates retry errors across Bot switches', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)
  const statusStore = makeStore(new Map([['s-gen', { running: true }]]))
  const botsStore = makeStore({
    phase: 'ready',
    bots: [
      {
        id: 'b-gen',
        name: '脚本编导',
        sessionId: 's-gen',
        color: 'orange',
        firstRun: true,
        firstRunKickoff: { status: 'sent', requestId: 'kickoff:b-gen:1', updatedAt: 1 },
        segments: [],
        tasks: [],
      },
      {
        id: 'b-fail-a',
        name: 'Bot A',
        sessionId: 's-a',
        color: 'cyan',
        firstRun: true,
        firstRunKickoff: { status: 'failed', error: 'A failure', requestId: 'kickoff:b-a:1', updatedAt: 1 },
        segments: [],
        tasks: [],
      },
      {
        id: 'b-fail-b',
        name: 'Bot B',
        sessionId: 's-b',
        color: 'blue',
        firstRun: true,
        firstRunKickoff: { status: 'failed', error: 'B failure', requestId: 'kickoff:b-b:1', updatedAt: 1 },
        segments: [],
        tasks: [],
      },
    ],
    mainBotIds: ['b-gen'],
    sections: [],
    rooms: [],
    approvals: [],
    pausedWorks: [],
    tasks: [],
    works: [],
    botActivity: {},
    readOnly: false,
  })
  const botsClient = {
    subscribe: () => () => {},
    getSnapshot: () => botsStore.get(),
    retryKickoff: async () => {
      throw Object.assign(new Error('network error'), { code: 'unavailable' })
    },
  }

  // sent + running: true + empty preview keeps full 3-step boot card visible
  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: tZh,
      sessionId: 's-gen',
      useBots: botsStore.useStore,
      useSessionStatus: statusStore.useStore,
      botsClient,
    }))
  })
  assert.equal(dom.window.document.querySelector('.omx-first-run-card')?.getAttribute('data-omx-first-run-state'), 'pending')

  // Once running flips false, dock disappears completely without any persistent hint strip
  await React.act(async () => { statusStore.set(new Map([['s-gen', { running: false }]])) })
  assert.equal(dom.window.document.querySelector('.omx-first-run-card'), null)
  assert.equal(dom.window.document.querySelector('.omx-first-run-hint'), null)
  assert.equal(dom.window.document.querySelector('.omx-task-dock'), null)

  // Trigger retry error on Bot A, then switch to Bot B -> error must not leak
  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: tZh,
      sessionId: 's-a',
      useBots: botsStore.useStore,
      useSessionStatus: statusStore.useStore,
      botsClient,
    }))
  })
  const retryBtn = [...dom.window.document.querySelectorAll('.omx-first-run-card button')].find(b => b.textContent.trim() === '重新尝试')
  await React.act(async () => { retryBtn.click() })
  await React.act(async () => { await new Promise(r => setImmediate(r)) })
  assert.match(dom.window.document.querySelector('.omx-first-run-error-text').textContent, /暂不可用/)

  await React.act(async () => {
    root.render(React.createElement(mod.TaskActionDock, {
      t: tZh,
      sessionId: 's-b',
      useBots: botsStore.useStore,
      useSessionStatus: statusStore.useStore,
      botsClient,
    }))
  })
  assert.equal(dom.window.document.querySelector('.omx-first-run-error-text').textContent, 'B failure')
})

test('BotFormModal does not re-apply cleared template when bots list updates', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)
  const tpl = {
    id: 'viral-script-editor',
    category: 'creative',
    name: '爆款脚本编导',
    role: '脚本编导',
    avatar: 'g1:flame.headphones.none.focus',
    color: 'orange',
    watches: '参考视频',
    does: '输出脚本草稿',
    reports: '在本对话汇报',
    readOnlyDefault: true,
  }
  const baseProps = {
    open: true,
    mode: 'create',
    initialTemplate: tpl,
    onOpenTemplates: () => {},
    workspaces: [{ value: 'ws-team', label: 'Team' }],
    readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
    run: async () => ({ botId: 'b-new', sessionId: 's-new' }),
    t: tZh,
    onClose: () => {},
    onSaved: () => {},
  }
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, { ...baseProps, bots: [] }))
  })
  const clearBtn = [...dom.window.document.querySelectorAll('button')].find(b => b.textContent.trim() === '清空')
  await React.act(async () => { clearBtn.click() })
  const textarea = dom.window.document.querySelector('textarea')
  await React.act(async () => { setNativeValue(dom.window, textarea, '自定义定位') })

  // Re-render with updated bots array while parent still passes initialTemplate
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      ...baseProps,
      bots: [{ id: 'b-other', name: '其他助理' }],
    }))
  })
  assert.equal(dom.window.document.querySelector('textarea').value, '自定义定位')
  assert.equal(dom.window.document.querySelector('.omx-bot-template-banner'), null)
})

test('BotTemplatesDialog toggles narrow drilldown state and BotFormModal blocks duplicate Bot names', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)

  // Narrow-screen drilldown toggles data-drill between list and detail
  await React.act(async () => {
    root.render(React.createElement(mod.BotTemplatesDialog, {
      open: true,
      t: tZh,
      onSelectTemplate: () => {},
      onCreateBlank: () => {},
      onClose: () => {},
    }))
  })
  const shell = dom.window.document.querySelector('.omx-tpl-shell')
  assert.equal(shell?.getAttribute('data-drill'), 'list')
  const firstOption = dom.window.document.querySelector('[role="option"][data-tpl-id="viral-script-editor"]')
  await React.act(async () => { firstOption.click() })
  assert.equal(shell?.getAttribute('data-drill'), 'detail')
  const backBtn = dom.window.document.querySelector('.omx-tpl-back-btn')
  await React.act(async () => { backBtn.click() })
  assert.equal(shell?.getAttribute('data-drill'), 'list')

  // Duplicate Bot name validation blocks submit with inline warning
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      bots: [{ id: 'b-existing', name: '主助理', sessionId: 's-1', segments: [], tasks: [] }],
      workspaces: [{ value: 'ws-team', label: 'Team' }],
      readCatalogs: async () => ({ models: [], agentPresets: [], permissions: { options: [] } }),
      run: async () => ({ botId: 'b-new', sessionId: 's-new' }),
      t: tZh,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  const dialog = dom.window.document.querySelector('.omx-bot-form-dialog')
  const nameInput = dialog.querySelector('input[placeholder="输入 Bot 名称"]')
  await React.act(async () => { setNativeValue(dom.window, nameInput, '主助理') })
  const warn = dialog.querySelector('.omx-bot-inline-warn')
  assert.ok(warn)
  assert.match(warn.textContent, /已有同名 Bot/)
  assert.equal(dialog.querySelector('button[type="submit"]').disabled, true)
  assert.equal(dom.window.document.body.textContent.includes('·'), false)
})

test('BotTemplatesDialog supports keyboard navigation, Esc search reset, Enter/double-click/quick-use selection', async t => {
  const { dom, React, root, mod } = setupDom(t)
  const tZh = makeT(mod.zh)
  const picked = []
  let closed = 0

  await React.act(async () => {
    root.render(React.createElement(mod.BotTemplatesDialog, {
      open: true,
      t: tZh,
      onSelectTemplate: tpl => picked.push(tpl.id),
      onCreateBlank: () => {},
      onClose: () => { closed += 1 },
    }))
  })

  const frame = dom.window.document.querySelector('.omx-tpl-modal-frame')
  assert.ok(frame)
  // Modifier combos must be ignored so system shortcuts are not hijacked
  await React.act(async () => {
    frame.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    frame.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', metaKey: true, bubbles: true, cancelable: true }))
  })
  assert.equal(picked.length, 0)
  assert.equal(
    dom.window.document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-tpl-id'),
    'viral-script-editor',
  )

  // ArrowDown inside search moves selection from viral-script-editor to visual-art-director
  const searchInput = dom.window.document.querySelector('.omx-tpl-search-input input')
  await React.act(async () => {
    searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  assert.equal(
    dom.window.document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-tpl-id'),
    'visual-art-director',
  )

  // ArrowDown on header chip does NOT steal selection or focus
  const headerBlankBtn = [...dom.window.document.querySelectorAll('.omx-tpl-header button')].find(b => b.textContent.trim() === '空白新建')
  await React.act(async () => {
    headerBlankBtn.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })
  assert.equal(
    dom.window.document.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-tpl-id'),
    'visual-art-director',
  )

  // Enter confirms currently selected template
  await React.act(async () => {
    searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })
  assert.deepEqual(picked, ['visual-art-director'])

  // Shift+Escape does not reset search; plain Escape clears non-empty search query instead of closing
  await React.act(async () => { setNativeValue(dom.window, searchInput, '代码评审') })
  assert.equal(searchInput.value, '代码评审')
  await React.act(async () => {
    searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', shiftKey: true, bubbles: true, cancelable: true }))
  })
  assert.equal(searchInput.value, '代码评审')
  await React.act(async () => {
    searchInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  })
  assert.equal(searchInput.value, '')
  assert.equal(closed, 0)

  // Quick-use button is a sibling outside role="option" (valid ARIA 1.2)
  const thirdShell = dom.window.document.querySelector('[data-tpl-shell="social-content-ops"]')
  const thirdRow = thirdShell.querySelector('[role="option"]')
  assert.equal(thirdRow.querySelector('button'), null)
  await React.act(async () => {
    thirdRow.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true }))
  })
  const quickBtn = thirdShell.querySelector('.omx-tpl-row-use')
  assert.ok(quickBtn)
  await React.act(async () => { quickBtn.click() })
  assert.deepEqual(picked, ['visual-art-director', 'social-content-ops', 'social-content-ops'])

  // Role badge lives only in the right detail pane, never echoed inside list rows
  assert.equal(dom.window.document.querySelectorAll('.omx-tpl-row [class*="Badge"]').length, 0)
  assert.equal(dom.window.document.body.textContent.includes('·'), false)
})
