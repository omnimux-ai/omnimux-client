import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { ENGINES } from '../host/local-agents/engines.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileCreateBotBundle() {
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
        export { BotFormModal } from './commands.jsx'
        export { BotAgentPicker, buildAgentEntries } from './BotAgentPicker.jsx'
        export { BotAvatarPopover } from './BotAvatarPopover.jsx'
        export { BotProjectPopover } from './BotProjectPopover.jsx'
        export { BotTemplatesDialog } from './BotTemplatesDialog.jsx'
        export { AgentBrandIcon, AGENT_BRAND_MARK_IDS } from './AgentBrandIcon.jsx'
        export { BOT_TEMPLATES, BOT_TEMPLATE_CATEGORIES } from '../templates.js'
        export { DEFAULT_BOT_COLORS } from '../protocol.js'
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

const BUNDLE_CODE = await compileCreateBotBundle()

const makeTranslator = dict => (key, params) => {
  const tpl = dict[key] ?? key
  if (!params) return tpl
  return String(tpl).replace(/\{(\w+)\}/g, (_m, k) => String(params[k] ?? ''))
}

function mountDom(t) {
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

  const setInputValue = (el, val) => {
    const proto = el.tagName === 'TEXTAREA'
      ? dom.window.HTMLTextAreaElement.prototype
      : dom.window.HTMLInputElement.prototype
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
    setter.call(el, val)
    el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    el.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
  }

  const flush = async () => {
    await React.act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
    })
  }

  return { dom, doc: dom.window.document, React, root, mod: module.exports, setInputValue, flush }
}

const SAMPLE_CATALOGS = {
  models: [
    {
      ref: 'deepseek/deepseek-reasoner',
      provider: 'deepseek',
      providerName: 'DeepSeek',
      id: 'deepseek-reasoner',
      name: 'DeepSeek R1',
      reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
    },
    {
      ref: 'openai/gpt-5',
      provider: 'openai',
      providerName: 'OpenAI',
      id: 'gpt-5',
      name: 'GPT-5',
    },
    {
      ref: 'local-codex-cli/default',
      provider: 'local-codex-cli',
      providerName: 'Codex CLI',
      id: 'default',
      name: 'Default',
      isLocalCli: true,
      localInstalled: true,
    },
    {
      ref: 'local-codex-cli/gpt-5.4',
      provider: 'local-codex-cli',
      providerName: 'Codex CLI',
      id: 'gpt-5.4',
      name: 'GPT-5.4',
      isLocalCli: true,
      localInstalled: true,
      reasoning: { efforts: [{ id: 'medium', name: 'Medium' }, { id: 'xhigh', name: 'xhigh' }] },
    },
    {
      ref: 'local-auggie/default',
      provider: 'local-auggie',
      providerName: 'Auggie',
      id: 'default',
      name: 'Default',
      isLocalCli: true,
      localInstalled: true,
    },
    {
      ref: 'local-hermes/default',
      provider: 'local-hermes',
      providerName: 'Hermes',
      id: 'default',
      name: 'Default',
      isLocalCli: true,
      localInstalled: true,
    },
  ],
  agentPresets: [],
  permissions: {
    options: [
      { value: 'read-only', name: 'Read only' },
      { value: 'ask', name: 'Ask' },
      { value: 'workspace-write', name: 'Workspace write' },
      { value: 'review', name: 'Review' },
      { value: 'danger-full-access', name: 'Full access' },
    ],
  },
}

const SAMPLE_LOCAL_AGENTS = {
  builtIn: [
    { id: 'local-codex-cli', route: 'local-codex-cli', name: 'Codex CLI', kind: 'codex', available: true, signedIn: true, railOrder: 2, permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'] },
    { id: 'local-claude-code', route: 'local-claude-code', name: 'Claude Code', kind: 'claude', available: true, signedIn: false, signIn: 'claude auth login', railOrder: 1, permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'] },
    { id: 'local-hermes', route: 'local-hermes', name: 'Hermes', kind: 'acp', available: true, signedIn: true, railOrder: 9, permissionModes: ['read-only', 'ask', 'workspace-write', 'danger-full-access'] },
    { id: 'local-auggie', route: 'local-auggie', name: 'Auggie', kind: 'acp', available: true, signedIn: true, railOrder: 14, permissionModes: [] },
    { id: 'local-omp', route: 'local-omp', name: 'OMP', kind: 'acp', available: false, signedIn: null, railOrder: 6, permissionModes: ['read-only', 'ask', 'danger-full-access'] },
  ],
  custom: [],
  profiles: [],
}

test('BotFormModal converged layout: hero avatar popover, templates prefill, conflict suggestion, Cmd+Enter with IME guard, and standalone edit', async t => {
  const { dom, doc, React, root, mod, setInputValue, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  const calls = []
  let closed = 0

  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [{ id: 'b-1', name: '值班助理', sessionId: 's-1' }],
      rooms: [],
      workspaces: [{ value: 'ws-alpha', label: 'Alpha Repo' }, { value: 'ws-beta', label: 'Beta Docs' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      refreshLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      readLocalAgentModels: async () => ({ models: [] }),
      run: async payload => { calls.push(payload); return { botId: 'b-new' } },
      t: tr,
      onClose: () => { closed += 1 },
      onSaved: () => {},
    }))
  })
  await flush()

  const dlg = doc.querySelector('[role="dialog"].omx-bot-form-dialog.omx-bot-form-converged')
  assert.ok(dlg, 'converged BotFormModal must mount')
  assert.ok(dlg.querySelector('.omx-bot-form-band'), 'top soft tint band must render')
  assert.ok(dlg.querySelector('.omx-bot-hero-avatar-btn'), '64px avatar button must render')
  assert.equal(dlg.querySelector('.omx-bot-purpose-box')?.getAttribute('rows'), '5')
  assert.ok(dlg.querySelector('.omx-agent-picker-trigger'), 'full-width agent picker trigger must render')
  assert.ok(dlg.querySelector('.omx-project-pill-dashed'), 'dashed + link project pill must render')
  assert.equal(dlg.querySelector('.omx-bot-advanced-toggle'), null, 'create mode must omit More options toggle')
  assert.equal(dlg.querySelector('.omx-bot-advanced-panel'), null, 'create mode must omit More options panel')
  assert.ok(dlg.querySelector('.omx-bot-templates-btn'), 'templates button visible when empty')
  assert.equal(dlg.textContent.includes('·'), false, 'zero middle dots in converged modal')

  // Avatar popover opens, switches color syncing top band, and Escape only closes popover
  const band = dlg.querySelector('.omx-bot-form-band')
  await React.act(async () => { dlg.querySelector('.omx-bot-hero-avatar-btn').click() })
  const avPop = doc.body.querySelector('.omx-avatar-popover')
  assert.ok(avPop)
  const orangeSwatch = avPop.querySelector('.omx-bot-swatch[data-color="orange"]')
  assert.ok(orangeSwatch)
  await React.act(async () => { orangeSwatch.click() })
  assert.equal(band.getAttribute('data-color'), 'orange')
  await React.act(async () => {
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  assert.equal(doc.body.querySelector('.omx-avatar-popover'), null)
  assert.equal(closed, 0, 'Escape inside avatar popover must not close BotFormModal')

  // Templates modal (shared BotTemplatesDialog + src/templates.js): category filter starts with 全部, apply prefills fields
  await React.act(async () => { dlg.querySelector('.omx-bot-templates-btn').click() })
  const tplDlg = doc.body.querySelector('[role="dialog"].omx-tpl-dialog')
  assert.ok(tplDlg)
  const catPills = [...tplDlg.querySelectorAll('.omx-tpl-chip')]
  assert.equal(catPills[0].textContent.trim(), '全部')
  await React.act(async () => { catPills[1].click() })
  await React.act(async () => {
    [...tplDlg.querySelectorAll('button')].find(el => el.textContent.trim() === '使用此模板').click()
  })
  assert.equal(doc.body.querySelector('[role="dialog"].omx-tpl-dialog'), null)
  const nameInput = dlg.querySelector('.omx-bot-hero-name')
  assert.ok(nameInput.value.trim().length > 0, 'template must prefill Bot name')
  assert.ok(dlg.querySelector('.omx-bot-purpose-box').value.trim().length > 0, 'template must prefill purpose')
  assert.equal(dlg.querySelector('.omx-bot-templates-btn'), null, 'templates button hides once name or purpose is filled')
  assert.equal(dlg.querySelector('.omx-bot-template-banner')?.getAttribute('data-has-template'), 'true')

  // Duplicate name triggers conflict hint and one-click suggestion
  await React.act(async () => { setInputValue(nameInput, '值班助理') })
  const conflictBox = dlg.querySelector('.omx-bot-name-conflict')
  assert.ok(conflictBox)
  assert.equal(dlg.querySelector('button[type="submit"]').disabled, true)
  await React.act(async () => { conflictBox.querySelector('button').click() })
  assert.equal(nameInput.value, '值班助理 2')
  assert.equal(dlg.querySelector('button[type="submit"]').disabled, false)

  // IME composing blocks Cmd+Enter submit; normal Cmd+Enter submits standalone workDir: null
  const form = dlg.querySelector('form.omx-bot-form')
  await React.act(async () => {
    form.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true, cancelable: true }))
  })
  assert.equal(calls.length, 0, 'IME composing Cmd+Enter must not submit')
  await React.act(async () => {
    form.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true, cancelable: true }))
  })
  await flush()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].action, 'createBot')
  assert.equal(calls[0].name, '值班助理 2')
  assert.equal(calls[0].workDir, null)
  assert.equal(calls[0].workspaceId, undefined)

  // Every built-in template must use a valid DEFAULT_BOT_COLORS key
  const validColors = new Set(mod.DEFAULT_BOT_COLORS)
  for (const tpl of mod.BOT_TEMPLATES) {
    assert.equal(validColors.has(tpl.color), true, `template ${tpl.id} has invalid color "${tpl.color}"`)
  }

  // Standalone Bot edit mode (no workspaceId and no workDir) keeps Save button enabled
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      key: 'standalone-edit',
      open: true,
      mode: 'edit',
      bot: { id: 'b-solo', name: '独立助手', sessionId: 's-solo', segments: [], tasks: [] },
      hasAnyBot: true,
      bots: [{ id: 'b-solo', name: '独立助手', sessionId: 's-solo' }],
      rooms: [],
      workspaces: [],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      run: async payload => { calls.push(payload); return {} },
      t: tr,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  await flush()
  const editSubmit = doc.querySelector('[role="dialog"].omx-bot-form-dialog button[type="submit"]')
  assert.equal(editSubmit?.disabled, false, 'standalone Bot edit mode must keep Save enabled')
  const editPanel = doc.querySelector('[role="dialog"].omx-bot-form-dialog .omx-bot-advanced-panel')
  assert.ok(editPanel, 'edit mode must keep More options panel accessible for post-creation configuration')
  assert.equal(editPanel.hidden, false, 'edit mode opens More options panel by default')
})

test('PR #1524 review regressions: inline private workDir stays mounted per keystroke and lazily probed model keeps effort on submit', async t => {
  const { doc, React, root, mod, setInputValue, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  const calls = []

  // 1. In edit mode for a private Bot, type one character at a time — input element must remain mounted (same DOM node)
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      key: 'priv-edit',
      open: true,
      mode: 'edit',
      bot: { id: 'b-priv', name: '私密研报', private: true, workDir: '', sessionId: 's-priv', segments: [], tasks: [] },
      hasAnyBot: true,
      bots: [{ id: 'b-priv', name: '私密研报', private: true, workDir: '', sessionId: 's-priv' }],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Workspace 1' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      run: async payload => { calls.push(payload); return { botId: 'b-priv' } },
      t: tr,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  await flush()

  const editDlg = doc.querySelector('[role="dialog"].omx-bot-form-dialog')
  const workDirInput = editDlg.querySelector('input[placeholder="输入本地目录绝对路径"]')
  assert.ok(workDirInput)
  await React.act(async () => { setInputValue(workDirInput, '/') })
  await flush()
  assert.equal(editDlg.querySelector('input[placeholder="输入本地目录绝对路径"]'), workDirInput, 'first keystroke must not unmount inline private workDir input')
  await React.act(async () => { setInputValue(workDirInput, '/private/vault') })
  await flush()
  assert.equal(editDlg.querySelector('input[placeholder="输入本地目录绝对路径"]'), workDirInput)

  // 2. In create mode, pick a lazily probed local model with efforts, select 'high', and confirm submit carries effort: 'high'
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      key: 'hermes-create',
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Workspace 1' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      readLocalAgentModels: async route => ({
        models: [{ id: `${route}-reasoner`, name: 'Hermes Reasoner', reasoning: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] } }],
      }),
      run: async payload => { calls.push(payload); return { botId: 'b-hermes' } },
      t: tr,
      onClose: () => {},
      onSaved: () => {},
    }))
  })
  await flush()

  const dlg = doc.querySelector('[role="dialog"].omx-bot-form-dialog')
  const nameInput = dlg.querySelector('.omx-bot-hero-name')
  await React.act(async () => { setInputValue(nameInput, '私密研报') })
  await React.act(async () => { dlg.querySelector('.omx-agent-picker-trigger').click() })
  await flush()
  const pop = doc.body.querySelector('.omx-agent-picker-popover')
  await React.act(async () => {
    [...pop.querySelectorAll('.omx-agent-picker-rail-tab')].find(el => el.getAttribute('aria-label') === 'Hermes').click()
  })
  await flush()
  const reasonerRow = [...pop.querySelectorAll('.omx-agent-picker-model-row')].find(el => el.textContent.includes('Hermes Reasoner'))
  assert.ok(reasonerRow)
  await React.act(async () => { reasonerRow.click() })
  await flush()
  await React.act(async () => { dlg.querySelector('.omx-agent-picker-trigger').click() })
  await flush()
  const pop2 = doc.body.querySelector('.omx-agent-picker-popover')
  const highRadio = [...pop2.querySelectorAll('.omx-agent-picker-effort-row')].find(el => el.textContent.trim() === 'High')
  assert.ok(highRadio)
  assert.equal(highRadio.disabled, false)
  await React.act(async () => { highRadio.click() })
  await flush()
  await React.act(async () => {
    dlg.querySelector('button[type="submit"]').click()
  })
  await flush()

  assert.equal(calls.length, 1)
  assert.equal(calls[0].private, undefined)
  assert.equal(calls[0].workDir, null, 'create render must not inherit workDir from prior edit render')
  assert.equal(calls[0].model, 'local-hermes/local-hermes-reasoner')
  assert.equal(calls[0].effort, 'high', 'lazily probed model effort must survive submit')
})

test('BotAgentPicker: rail switching from local model, lazy probe + retry, cross-agent search, permission filtering, and nested .omx-perm-menu guard', async t => {
  const { dom, doc, React, root, mod, setInputValue, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  let refreshed = 0
  let probeAttempt = 0
  let deferredResolve
  const changes = []

  function Harness(props) {
    const [val, setVal] = React.useState(props.initialModel ?? 'local-codex-cli/gpt-5.4')
    const [effort, setEffort] = React.useState(props.initialEffort ?? 'medium')
    const [perm, setPerm] = React.useState(props.initialPerm ?? 'workspace-write')
    return React.createElement(mod.BotAgentPicker, {
      id: 'agent-pick',
      value: val,
      effort,
      permission: perm,
      models: SAMPLE_CATALOGS.models,
      localAgents: SAMPLE_LOCAL_AGENTS,
      permissionsCatalog: SAMPLE_CATALOGS.permissions,
      isPrivate: props.isPrivate ?? false,
      onChange: next => {
        changes.push(next)
        setVal(next.model)
        setEffort(next.effort)
        setPerm(next.permission)
      },
      onRefreshAll: async () => { refreshed += 1 },
      onProbeAgentModels: async route => {
        probeAttempt += 1
        if (probeAttempt === 1) {
          return new Promise(resolve => { deferredResolve = resolve })
        }
        if (probeAttempt === 2) {
          const err = new Error('boom')
          err.code = 'unavailable'
          throw err
        }
        return { models: [{ id: `${route}-pro`, name: 'Hermes Pro' }] }
      },
      t: tr,
    })
  }

  await React.act(async () => { root.render(React.createElement(Harness, {})) })
  await React.act(async () => { doc.querySelector('.omx-agent-picker-trigger').click() })
  await flush()

  const pop = doc.body.querySelector('.omx-agent-picker-popover')
  assert.ok(pop)
  assert.ok(pop.querySelector('.omx-agent-picker-default-row').textContent.includes('聊天默认'))

  // Rail order follows railOrder: Cloud (0), Claude Code (1), Codex CLI (2), Hermes (9), Auggie (14); uninstalled OMP hidden on rail
  const railTabs = [...pop.querySelectorAll('.omx-agent-picker-rail-tab')]
  assert.deepEqual(
    railTabs.map(el => el.getAttribute('aria-label')),
    ['云端模型', 'Claude Code', 'Codex CLI', 'Hermes', 'Auggie'],
  )

  // Regression check: when current value is a local model (local-codex-cli), clicking Cloud tab must NOT bounce back
  await React.act(async () => { railTabs[0].click() })
  await flush()
  assert.equal(railTabs[0].getAttribute('aria-selected'), 'true', 'clicking Cloud tab while local model selected must stick')
  assert.ok(pop.textContent.includes('DeepSeek R1'))

  // Clicking Hermes triggers lazy probe (shows 正在加载模型…)
  await React.act(async () => { railTabs[3].click() })
  await flush()
  assert.equal(railTabs[3].getAttribute('aria-selected'), 'true')
  assert.ok(pop.querySelector('.omx-agent-picker-status')?.textContent.includes('正在加载模型'))
  await React.act(async () => { deferredResolve({ models: [{ id: 'hermes-fast', name: 'Hermes Fast' }] }) })
  await flush()
  assert.ok(pop.textContent.includes('Hermes Fast'))

  // Refresh button invokes refreshAll + re-probes active route; 2nd probe fails and offers retry -> 3rd succeeds
  await React.act(async () => { pop.querySelector('.omx-agent-picker-refresh').click() })
  await flush()
  assert.equal(refreshed, 1)
  const retryBtn = [...pop.querySelectorAll('.omx-agent-picker-error button')].find(b => b.textContent.trim() === '重试')
  assert.ok(retryBtn, 'failed probe must show Retry button')
  await React.act(async () => { retryBtn.click() })
  await flush()
  assert.ok(pop.textContent.includes('Hermes Pro'))

  // Auggie exposes permissionModes: [] -> managed permission note and clears unsupported permission on commit
  await React.act(async () => { railTabs[4].click() })
  await flush()
  assert.ok(pop.querySelector('.omx-agent-picker-no-approvals')?.textContent.includes('由智能体自带权限控制'))
  const auggieRow = [...pop.querySelectorAll('.omx-agent-picker-model-row')].find(r => r.textContent.includes('默认配置'))
  await React.act(async () => { auggieRow.click() })
  await flush()
  assert.equal(changes.at(-1).model, 'local-auggie/default')
  assert.equal(changes.at(-1).permission, '', 'switching to Auggie must clear unsupported workspace-write permission')

  // Reopen, switch to Cloud, open nested .omx-perm-menu: Escape/click inside must NOT close parent agent picker
  await React.act(async () => { doc.querySelector('.omx-agent-picker-trigger').click() })
  await flush()
  const pop2 = doc.body.querySelector('.omx-agent-picker-popover')
  await React.act(async () => { pop2.querySelectorAll('.omx-agent-picker-rail-tab')[0].click() })
  await flush()
  const permTrigger = pop2.querySelector('.omx-agent-picker-perm-btn')
  await React.act(async () => { permTrigger.click() })
  await flush()
  const permMenu = doc.body.querySelector('.omx-perm-menu')
  assert.ok(permMenu)

  await React.act(async () => {
    doc.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await flush()
  assert.equal(doc.body.querySelector('.omx-perm-menu'), null, 'Escape closes nested perm menu first')
  assert.ok(doc.body.querySelector('.omx-agent-picker-popover'), 'parent agent picker must remain open after closing perm menu')

  // Click inside perm menu selects option without closing parent popover
  await React.act(async () => { permTrigger.click() })
  await flush()
  const askItem = [...doc.body.querySelectorAll('.omx-perm-menu [role="menuitem"]')].find(el => el.getAttribute('data-value') === 'ask')
  assert.ok(askItem)
  await React.act(async () => {
    askItem.dispatchEvent(new dom.window.PointerEvent('pointerdown', { bubbles: true }))
    askItem.click()
  })
  await flush()
  assert.ok(doc.body.querySelector('.omx-agent-picker-popover'), 'selecting from .omx-perm-menu must not dismiss parent picker')
  assert.equal(changes.at(-1).permission, 'ask')

  // Cross-agent search hides rail & effort column and finds uninstalled OMP CLI
  const searchInput = pop2.querySelector('.omx-agent-picker-search-input')
  await React.act(async () => { setInputValue(searchInput, 'omp') })
  await flush()
  assert.equal(pop2.querySelector('.omx-agent-picker-rail'), null)
  assert.equal(pop2.querySelector('.omx-agent-picker-effort'), null)
  assert.ok(pop2.textContent.includes('OMP'))
  assert.ok(pop2.textContent.includes('未安装'))

  // Private mode disables danger-full-access inside nested perm menu
  await React.act(async () => { root.render(React.createElement(Harness, { isPrivate: true, initialModel: 'deepseek/deepseek-reasoner', initialPerm: 'ask' })) })
  await flush()
  await React.act(async () => { pop2.querySelector('.omx-agent-picker-perm-btn').click() })
  await flush()
  const fullAccessItem = [...doc.body.querySelectorAll('.omx-perm-menu [role="menuitem"]')].find(el => el.getAttribute('data-value') === 'danger-full-access')
  assert.equal(fullAccessItem?.disabled, true, 'private Bot must disable danger-full-access')
})

test('BotProjectPopover switches standalone, workspace, custom dir, and enforces private mode lock', async t => {
  const { doc, React, root, mod, setInputValue, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  const events = []

  function Harness({ isPrivate = false }) {
    const [wsId, setWsId] = React.useState('')
    const [dir, setDir] = React.useState('')
    return React.createElement(mod.BotProjectPopover, {
      workspaceId: wsId,
      workDir: dir,
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      isPrivate,
      onSelectStandalone: () => { setWsId(''); setDir(''); events.push({ kind: 'standalone' }) },
      onSelectWorkspace: id => { setWsId(id); setDir(''); events.push({ kind: 'ws', id }) },
      onSelectCustomDir: d => { setWsId(''); setDir(d); events.push({ kind: 'dir', d }) },
      t: tr,
    })
  }

  await React.act(async () => { root.render(React.createElement(Harness, {})) })
  await React.act(async () => { doc.querySelector('.omx-project-pill-dashed').click() })
  await flush()
  const pop = doc.body.querySelector('.omx-project-popover')
  assert.ok(pop)
  const wsItem = [...pop.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent.includes('Core App'))
  await React.act(async () => { wsItem.click() })
  await flush()
  assert.deepEqual(events.at(-1), { kind: 'ws', id: 'ws-1' })
  assert.ok(doc.querySelector('.omx-project-chip-label')?.textContent.includes('Core App'))

  // Remove chip returns to standalone
  await React.act(async () => { doc.querySelector('.omx-project-chip-remove').click() })
  await flush()
  assert.deepEqual(events.at(-1), { kind: 'standalone' })

  // Custom folder path
  await React.act(async () => { doc.querySelector('.omx-project-pill-dashed').click() })
  await flush()
  await React.act(async () => {
    [...doc.body.querySelectorAll('.omx-project-pop-footer button')][0].click()
  })
  await flush()
  const dirInput = doc.body.querySelector('.omx-project-pop-custom input')
  await React.act(async () => { setInputValue(dirInput, '/tmp/my-folder') })
  await React.act(async () => {
    [...doc.body.querySelectorAll('.omx-project-pop-custom-actions button')].find(b => b.textContent.trim() === '使用目录').click()
  })
  await flush()
  assert.deepEqual(events.at(-1), { kind: 'dir', d: '/tmp/my-folder' })

  // Private mode opens directly into custom dir mode with no remove chip
  await React.act(async () => { root.render(React.createElement(Harness, { isPrivate: true })) })
  await flush()
  assert.equal(doc.querySelector('.omx-project-chip-remove'), null)
  await React.act(async () => { doc.querySelector('.omx-project-chip-trigger').click() })
  await flush()
  assert.ok(doc.body.querySelector('.omx-project-pop-custom'), 'private mode opens directly into custom dir form')
})

test('real Chromium: converged Create Bot modal and all L2 popovers satisfy opacity, z-index, font floor, zero overflow, and narrow layout', async t => {
  const { doc, React, root, mod, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)

  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      t: tr,
      onClose: () => {},
      onSaved: () => {},
      run: async () => ({}),
    }))
  })
  await flush()
  await React.act(async () => { doc.querySelector('.omx-agent-picker-trigger').click() })
  await flush()
  await React.act(async () => { doc.body.querySelector('.omx-agent-picker-perm-btn').click() })
  await flush()

  const modalMarkup = doc.querySelector('[role="dialog"].omx-bot-form-dialog').outerHTML
  const agentPopMarkup = doc.body.querySelector('.omx-agent-picker-popover').outerHTML
  const permMenuMarkup = doc.body.querySelector('.omx-perm-menu').outerHTML

  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const badgeCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/badge/Badge.module.css'), 'utf8')
  const buttonCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/button/Button.module.css'), 'utf8')
  const dialogCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/dialog/Dialog.module.css'), 'utf8')

  const probeCss = `
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      --dsw-radius-xs: 4px;
      --dsw-radius-sm: 8px;
      --dsw-radius-md: 12px;
      --dsw-radius-lg: 16px;
      --dsw-alias-bg-base: rgb(255, 255, 255);
      --dsw-alias-card-fill: rgb(250, 250, 250);
      --dsw-alias-bg-layer-2: rgb(255, 255, 255);
      --dsw-alias-bg-module-platform: rgb(245, 246, 247);
      --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.08);
      --dsw-specific-menu: rgb(248, 249, 250);
      --dsw-alias-border-l1: rgba(0, 0, 0, 0.06);
      --dsw-alias-border-l2: rgba(0, 0, 0, 0.12);
      --dsw-alias-border-l3: rgba(0, 0, 0, 0.16);
      --dsw-alias-label-primary: rgb(15, 17, 21);
      --dsw-alias-label-secondary: rgb(78, 84, 95);
      --dsw-alias-label-tertiary: rgb(110, 116, 126);
      --dsw-alias-state-business-primary: rgb(37, 99, 235);
      --dsw-alias-state-error-primary: rgb(220, 38, 38);
      --dsw-shadow-lv3: 0 12px 32px rgba(0, 0, 0, 0.18);
      --omnimux-accent-solid: rgb(37, 99, 235);
      --omnimux-accent-ring: rgb(37, 99, 235);
      --omnimux-accent-container: rgba(37, 99, 235, 0.12);
      --omnimux-accent-on-container: rgb(29, 78, 216);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
    }
    body[data-ds-dark-theme="true"] {
      --dsw-alias-bg-base: rgb(21, 21, 23);
      --dsw-alias-card-fill: rgb(33, 33, 35);
      --dsw-alias-bg-layer-2: rgb(36, 36, 40);
      --dsw-alias-bg-module-platform: rgb(46, 47, 52);
      --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.10);
      --dsw-specific-menu: rgb(42, 43, 48);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
      --dsw-alias-border-l3: rgba(255, 255, 255, 0.20);
      --dsw-alias-label-primary: rgb(249, 250, 251);
      --dsw-alias-label-secondary: rgb(207, 211, 214);
      --dsw-alias-label-tertiary: rgb(160, 166, 174);
    }
    .probe-stage { position: relative; min-height: 760px; padding: 24px; box-sizing: border-box; }
    ${badgeCss}
    ${buttonCss}
    ${dialogCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'create-bot-1to1-align',
    styles: probeCss,
    viewportWidth: 1280,
    viewportHeight: 800,
    html: `
      <div class="probe-stage" id="stage">
        ${modalMarkup}
        ${agentPopMarkup}
        ${permMenuMarkup}
        <div class="omx-avatar-popover" id="probe-av"></div>
        <div class="omx-project-popover" id="probe-proj"></div>
      </div>
    `,
    measure: () => {
      const parseAlpha = str => {
        const s = String(str || '').trim()
        if (s === 'transparent') return 0
        const m = s.match(/^rgba?\(\s*[\d.]+[,\s]+[\d.]+[,\s]+[\d.]+(?:\s*[,/]\s*([\d.]+))?\s*\)$/i)
        if (m) return m[1] === undefined ? 1 : Number(m[1])
        const c = s.match(/^color\(\s*srgb\s+[\d.]+\s+[\d.]+\s+[\d.]+(?:\s*\/\s*([\d.]+))?\s*\)$/i)
        if (c) return c[1] === undefined ? 1 : Number(c[1])
        return -1
      }
      const inspect = (dark, narrow) => {
        if (dark) document.body.setAttribute('data-ds-dark-theme', 'true')
        else document.body.removeAttribute('data-ds-dark-theme')
        const stage = document.getElementById('stage')
        stage.style.width = narrow ? '390px' : '1280px'
        stage.style.padding = narrow ? '12px' : '24px'

        const dlg = stage.querySelector('[role="dialog"].omx-bot-form-dialog')
        const band = dlg.querySelector('.omx-bot-form-band')
        const agentPop = stage.querySelector('.omx-agent-picker-popover')
        const permMenu = stage.querySelector('.omx-perm-menu')
        const avPop = document.getElementById('probe-av')
        const projPop = document.getElementById('probe-proj')
        if (narrow) {
          agentPop.style.setProperty('--omnimux-bots-popover-width', '366px')
          agentPop.style.setProperty('--omnimux-bots-popover-left', '12px')
        } else {
          agentPop.style.setProperty('--omnimux-bots-popover-width', '560px')
          agentPop.style.setProperty('--omnimux-bots-popover-left', '24px')
        }

        const popStats = [agentPop, permMenu, avPop, projPop].map(el => {
          const cs = getComputedStyle(el)
          return {
            cls: el.className,
            backdrop: cs.backdropFilter || 'none',
            alpha: parseAlpha(cs.backgroundColor),
            z: Number(cs.zIndex || 0),
          }
        })

        const minFont = Math.min(...[...dlg.querySelectorAll('*'), ...agentPop.querySelectorAll('*')]
          .map(el => parseFloat(getComputedStyle(el).fontSize))
          .filter(n => n > 0))

        const bandCs = getComputedStyle(band)
        const hasMiddot = dlg.textContent.includes('·') || agentPop.textContent.includes('·') || permMenu.textContent.includes('·')

        return {
          overflowX: dlg.scrollWidth > dlg.clientWidth + 1 || agentPop.scrollWidth > agentPop.clientWidth + 1,
          bandPointerEvents: bandCs.pointerEvents,
          minFont,
          hasMiddot,
          popStats,
        }
      }
      return {
        lightDesktop: inspect(false, false),
        darkDesktop: inspect(true, false),
        darkNarrow: inspect(true, true),
        lightNarrow: inspect(false, true),
      }
    },
  })

  for (const [label, m] of Object.entries(res)) {
    assert.equal(m.overflowX, false, `${label}: horizontal overflow`)
    assert.equal(m.bandPointerEvents, 'none', `${label}: top tint band must not block pointer clicks`)
    assert.ok(m.minFont >= 12, `${label}: min font ${m.minFont} < 12px`)
    assert.equal(m.hasMiddot, false, `${label}: middle dot found`)
    const agentStat = m.popStats.find(p => p.cls.includes('omx-agent-picker-popover'))
    const permStat = m.popStats.find(p => p.cls.includes('omx-perm-menu'))
    assert.ok(permStat.z > agentStat.z, `${label}: .omx-perm-menu z-index (${permStat.z}) must exceed .omx-agent-picker-popover (${agentStat.z})`)
    for (const p of m.popStats) {
      assert.equal(p.backdrop, 'none', `${label}: ${p.cls} must not use backdrop-filter`)
      assert.ok(p.alpha >= 0.94, `${label}: ${p.cls} alpha ${p.alpha} < 0.94`)
    }
  }
})

test('popover scroll anchoring keeps in-viewport triggers open and closes scrolled-out triggers', async t => {
  const { doc, React, root, mod, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  const win = doc.defaultView
  const inViewportRect = () => ({ top: 120, bottom: 156, left: 40, right: 240, width: 200, height: 36, x: 40, y: 120, toJSON: () => ({}) })
  const offScreenRect = () => ({ top: -80, bottom: -44, left: 40, right: 240, width: 200, height: 36, x: 40, y: -80, toJSON: () => ({}) })

  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      t: tr,
      onClose: () => {},
      onSaved: () => {},
      run: async () => ({}),
    }))
  })
  await flush()

  const targets = [
    { label: 'BotAgentPicker', triggerSel: '.omx-agent-picker-trigger', popoverSel: '.omx-agent-picker-popover' },
    { label: 'BotAvatarPopover', triggerSel: '.omx-bot-hero-avatar-btn', popoverSel: '.omx-avatar-popover' },
    { label: 'BotProjectPopover', triggerSel: '.omx-project-pill-dashed', popoverSel: '.omx-project-popover' },
  ]

  for (const target of targets) {
    const trigger = doc.querySelector(target.triggerSel)
    assert.ok(trigger, `${target.label}: trigger missing`)
    const origGetRect = trigger.getBoundingClientRect.bind(trigger)
    trigger.getBoundingClientRect = inViewportRect

    await React.act(async () => { trigger.click() })
    await flush()
    assert.ok(doc.body.querySelector(target.popoverSel), `${target.label}: popover should open`)

    await React.act(async () => { doc.dispatchEvent(new win.Event('scroll')) })
    await flush()
    assert.ok(doc.body.querySelector(target.popoverSel), `${target.label}: popover must stay open while trigger is in viewport`)

    trigger.getBoundingClientRect = offScreenRect
    await React.act(async () => { doc.dispatchEvent(new win.Event('scroll')) })
    await flush()
    assert.equal(doc.body.querySelector(target.popoverSel), null, `${target.label}: popover must close once trigger scrolls out of viewport`)

    trigger.getBoundingClientRect = origGetRect
  }
})

test('Phase 2 BotAgentPicker renders Pi, Muse, and ZCode in rail order with SVG marks and Pi self-managed permission hint', async t => {
  const { doc, React, root, mod, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)
  const phase2Agents = {
    builtIn: [
      { id: 'local-codex-cli', route: 'local-codex-cli', name: 'Codex CLI', kind: 'codex', available: true, signedIn: true, railOrder: 2, permissionModes: ['read-only', 'ask', 'workspace-write', 'danger-full-access'] },
      { id: 'local-pi', route: 'local-pi', name: 'Pi', kind: 'pi', available: true, signedIn: true, railOrder: 7, permissionModes: [] },
      { id: 'local-muse', route: 'local-muse', name: 'Muse', kind: 'muse', available: true, signedIn: true, railOrder: 25, permissionModes: ['read-only', 'ask', 'workspace-write', 'review', 'danger-full-access'] },
      { id: 'local-zcode', route: 'local-zcode', name: 'ZCode', kind: 'zcode', available: true, signedIn: true, railOrder: 28, permissionModes: ['read-only', 'ask', 'workspace-write', 'danger-full-access'] },
    ],
    custom: [],
    profiles: [],
  }

  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      sections: [],
      localAgents: phase2Agents,
      readCatalogs: async () => ({
        ...SAMPLE_CATALOGS,
        models: SAMPLE_CATALOGS.models.filter(m => !m.ref.startsWith('local-')),
      }),
      readLocalAgents: async () => phase2Agents,
      t: tr,
      onClose: () => {},
      onSaved: () => {},
      run: async () => ({}),
    }))
  })
  await flush()

  await React.act(async () => { doc.querySelector('.omx-agent-picker-trigger').click() })
  await flush()

  const tabs = [...doc.body.querySelectorAll('.omx-agent-picker-rail-tab')]
  const names = tabs.map(el => el.getAttribute('aria-label'))
  assert.deepEqual(names, ['云端模型', 'Codex CLI', 'Pi', 'Muse', 'ZCode'])

  for (const label of ['Pi', 'Muse', 'ZCode']) {
    const tab = tabs.find(el => el.getAttribute('aria-label') === label)
    assert.ok(tab.querySelector('svg.omx-agent-brand-svg'), `${label} must render dedicated SVG icon`)
    assert.equal(tab.querySelector('.omx-agent-brand-mono'), null, `${label} must not fall back to text monogram`)
  }

  const piTab = tabs.find(el => el.getAttribute('aria-label') === 'Pi')
  await React.act(async () => { piTab.click() })
  await flush()
  assert.equal(doc.body.querySelector('.omx-agent-picker-no-approvals')?.textContent?.trim(), mod.zh.agentManagedPermission)
})

test('real Chromium: template-applied BotFormModal fits above the fold at 1366x786 and 1280x720 without clipping meta bar or footer', async t => {
  const { doc, React, root, mod, flush } = mountDom(t)
  const tr = makeTranslator(mod.zh)

  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      open: true,
      mode: 'create',
      hasAnyBot: true,
      bots: [],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      t: tr,
      onClose: () => {},
      onSaved: () => {},
      run: async () => ({}),
    }))
  })
  await flush()

  await React.act(async () => { doc.querySelector('.omx-bot-templates-btn').click() })
  await flush()
  const tplDlg = doc.body.querySelector('[role="dialog"].omx-tpl-dialog')
  assert.ok(tplDlg, 'templates dialog must open')
  await React.act(async () => {
    [...tplDlg.querySelectorAll('button')].find(el => el.textContent.trim() === '使用此模板').click()
  })
  await flush()

  const dlgEl = doc.querySelector('[role="dialog"].omx-bot-form-dialog.omx-bot-form-converged')
  assert.ok(dlgEl, 'converged create modal must stay mounted after selecting template')
  assert.equal(dlgEl.querySelector('.omx-bot-advanced-toggle'), null, 'create mode must omit More options toggle')
  assert.equal(dlgEl.querySelector('.omx-bot-advanced-panel'), null, 'create mode must omit More options panel')
  const templateModalMarkup = dlgEl.outerHTML

  // Edit mode retains the expanded More options panel and scrolls internally without shrinking footer
  await React.act(async () => {
    root.render(React.createElement(mod.BotFormModal, {
      key: 'fold-edit',
      open: true,
      mode: 'edit',
      bot: { id: 'b-edit', name: '编辑验证', role: '主编', instructions: '保持稳定输出', sessionId: 's-edit', segments: [], tasks: [] },
      hasAnyBot: true,
      bots: [{ id: 'b-edit', name: '编辑验证', sessionId: 's-edit' }],
      rooms: [],
      workspaces: [{ value: 'ws-1', label: 'Core App' }],
      sections: [],
      localAgents: SAMPLE_LOCAL_AGENTS,
      readCatalogs: async () => SAMPLE_CATALOGS,
      readLocalAgents: async () => SAMPLE_LOCAL_AGENTS,
      t: tr,
      onClose: () => {},
      onSaved: () => {},
      run: async () => ({}),
    }))
  })
  await flush()
  const editDlgEl = doc.querySelector('[role="dialog"].omx-bot-form-dialog.omx-bot-form-converged')
  assert.ok(editDlgEl.querySelector('.omx-bot-advanced-panel'), 'edit mode must render More options panel')
  assert.equal(editDlgEl.querySelector('.omx-bot-advanced-panel').hidden, false, 'edit mode More options panel starts expanded')
  const expandedModalMarkup = editDlgEl.outerHTML

  const stylesCss = readFileSync(join(here, 'styles.css'), 'utf8')
  const badgeCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/badge/Badge.module.css'), 'utf8')
  const buttonCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/button/Button.module.css'), 'utf8')
  const dialogCss = readFileSync(join(repoRoot, 'packages/dsh-ui-kit/src/dialog/Dialog.module.css'), 'utf8')

  // Mirror host Modal.module.css shell rules BEFORE dialogCss and stylesCss so the
  // real min(56vh, 480px) cap and flex spacing are exercised faithfully.
  const probeCss = `
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
      --dsw-radius-xs: 4px;
      --dsw-radius-sm: 8px;
      --dsw-radius-md: 12px;
      --dsw-radius-lg: 16px;
      --dsw-radius-panel: 16px;
      --dsw-alias-bg-base: rgb(21, 21, 23);
      --dsw-alias-card-fill: rgb(33, 33, 35);
      --dsw-alias-bg-layer-2: rgb(36, 36, 40);
      --dsw-alias-bg-module-platform: rgb(46, 47, 52);
      --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.10);
      --dsw-specific-menu: rgb(42, 43, 48);
      --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
      --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
      --dsw-alias-border-l3: rgba(255, 255, 255, 0.20);
      --dsw-alias-label-primary: rgb(249, 250, 251);
      --dsw-alias-label-secondary: rgb(207, 211, 214);
      --dsw-alias-label-tertiary: rgb(160, 166, 174);
      --dsw-alias-state-business-primary: rgb(37, 99, 235);
      --dsw-alias-state-error-primary: rgb(220, 38, 38);
      --omnimux-accent-solid: rgb(37, 99, 235);
      --omnimux-accent-ring: rgb(37, 99, 235);
      --omnimux-accent-container: rgba(37, 99, 235, 0.12);
      --omnimux-accent-on-container: rgb(147, 197, 253);
      background: var(--dsw-alias-bg-base);
      color: var(--dsw-alias-label-primary);
    }
    [role="dialog"].omx-bot-form-dialog {
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: 20px;
      padding: 0 0 24px;
      max-height: min(82vh, 760px);
      overflow: hidden;
      border-radius: 16px;
      background: var(--dsw-alias-bg-layer-2);
    }
    /* Mirror real Modal.tsx structure: first child wraps header + body and receives contentClassName + dshUk-Dialog-body */
    [role="dialog"].omx-bot-form-dialog > div:first-child {
      display: flex;
      flex-direction: column;
      width: 100%;
    }
    [role="dialog"].omx-bot-form-dialog > div:first-child > div:first-child {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 22px 24px 12px;
    }
    [role="dialog"].omx-bot-form-dialog > div:first-child > div:first-child h2 {
      margin: 0;
      font-size: 16px;
      line-height: 24px;
      font-weight: 500;
    }
    [role="dialog"].omx-bot-form-dialog > div:first-child > div:first-child button {
      width: 28px;
      height: 28px;
      padding: 0;
      border: 0;
      background: transparent;
      flex: none;
    }
    [role="dialog"].omx-bot-form-dialog > div:first-child > div:last-child {
      display: flex;
      flex-direction: column;
      min-width: 0;
      margin-top: 8px;
      padding: 0 24px;
    }
    [role="dialog"].omx-bot-form-dialog > div:last-child {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      padding: 0 24px;
    }
    .omx-bot-form-dialog.omx-bot-form-converged {
      margin: 24px auto;
    }
    /* Match dsh-ui-kit Dialog.module.css body & header rules after host defaults */
    ${dialogCss.replace(/\.body\b/g, '.dshUk-Dialog-body')}
    ${badgeCss}
    ${buttonCss}
    ${stylesCss}
  `

  const res = runStyleDomProbe({
    name: 'create-bot-modal-fold-786',
    styles: probeCss,
    viewportHeight: 786,
    html: `
      <div id="collapsed">${templateModalMarkup}</div>
      <div id="expanded">${expandedModalMarkup}</div>
    `,
    measure: () => {
      const measureCase = rootId => {
        const dlg = document.querySelector(`#${rootId} [role="dialog"].omx-bot-form-dialog`)
        const content = dlg.firstElementChild
        const footer = dlg.lastElementChild
        const metaBar = dlg.querySelector('.omx-bot-meta-bar')
        const contentRect = content.getBoundingClientRect()
        const dlgRect = dlg.getBoundingClientRect()
        const footerRect = footer.getBoundingClientRect()
        const metaBarRect = metaBar.getBoundingClientRect()
        return {
          dlgH: Math.round(dlgRect.height),
          contentScrollH: Math.round(content.scrollHeight),
          contentClientH: Math.round(content.clientHeight),
          contentOverflowY: content.scrollHeight > content.clientHeight + 1,
          metaClipped: metaBarRect.bottom > contentRect.bottom + 1,
          footerClipped: footerRect.bottom > dlgRect.bottom + 1,
          footerH: Math.round(footerRect.height),
          overflowX: dlg.scrollWidth > dlg.clientWidth + 1,
          contentClass: content.className,
        }
      }
      return {
        collapsed: measureCase('collapsed'),
        expanded: measureCase('expanded'),
      }
    },
  })

  assert.equal(
    res.collapsed.contentOverflowY,
    false,
    `template-applied collapsed content must fit without scrolling (scrollHeight=${res.collapsed.contentScrollH}, clientHeight=${res.collapsed.contentClientH}, class=${res.collapsed.contentClass})`,
  )
  assert.ok(
    res.collapsed.contentScrollH <= 490,
    `template-applied collapsed content (${res.collapsed.contentScrollH}px) must stay within 1280x720 budget (<=490px)`,
  )
  assert.equal(res.collapsed.metaClipped, false, '.omx-bot-meta-bar must not clip below content container')
  assert.equal(res.collapsed.footerClipped, false, 'footer must fit inside dialog')
  assert.ok(res.collapsed.footerH >= 16, `footer must remain rendered (height=${res.collapsed.footerH})`)
  assert.equal(res.collapsed.overflowX, false, 'horizontal overflow')

  assert.equal(res.expanded.contentOverflowY, true, 'expanded advanced panel should scroll inside content container')
  assert.equal(res.expanded.footerClipped, false, 'footer must remain visible when advanced panel expands')
  assert.ok(
    res.expanded.footerH >= res.collapsed.footerH - 1,
    `footer must not shrink when expanded (collapsed=${res.collapsed.footerH}, expanded=${res.expanded.footerH})`,
  )
})

test('AgentBrandIcon renders cohesive monochrome SVG marks for cloud and all 32 built-in engines with profile badge and custom fallback', async t => {
  const { doc, React, root, mod } = mountDom(t)
  const expectedIds = ['cloud', ...Object.keys(ENGINES)]
  const markIds = new Set(mod.AGENT_BRAND_MARK_IDS)

  assert.equal(expectedIds.length, 33, 'expected cloud + 32 built-in engines')
  for (const id of expectedIds) {
    assert.equal(markIds.has(id), true, `missing AGENT_BRAND_MARK_IDS entry for ${id}`)
  }

  await React.act(async () => {
    root.render(React.createElement(
      'div',
      { id: 'brand-icons-test' },
      expectedIds.map(id => React.createElement(
        'span',
        { key: id, 'data-agent-id': id },
        React.createElement(mod.AgentBrandIcon, { agentId: id, size: 18 }),
      )),
      React.createElement(
        'span',
        { key: 'profile', 'data-agent-id': 'local-codex-cli@work' },
        React.createElement(mod.AgentBrandIcon, { agentId: 'local-codex-cli@work', size: 18 }),
      ),
      React.createElement(
        'span',
        { key: 'custom', 'data-agent-id': 'local-acp-my-tool' },
        React.createElement(mod.AgentBrandIcon, { agentId: 'local-acp-my-tool', size: 18 }),
      ),
    ))
  })

  for (const id of expectedIds) {
    const holder = doc.querySelector(`[data-agent-id="${id}"]`)
    const svg = holder?.querySelector('svg.omx-agent-brand-svg')
    assert.ok(svg, `built-in agent ${id} must render an SVG brand mark instead of monogram`)
    assert.equal(holder.querySelector('.omx-agent-brand-mono'), null, `${id} must not fall back to monogram`)
    assert.equal(svg.getAttribute('aria-hidden'), 'true', `${id} SVG must be aria-hidden`)
    assert.ok(svg.getAttribute('viewBox'), `${id} SVG must declare a viewBox`)
    assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|oklch\(/i.test(svg.outerHTML), false, `${id} SVG must stay strictly monochrome`)
  }

  const baseCodexSvg = doc.querySelector('[data-agent-id="local-codex-cli"] svg.omx-agent-brand-svg')?.outerHTML
  const profileHolder = doc.querySelector('[data-agent-id="local-codex-cli@work"]')
  const profileWrap = profileHolder?.querySelector('.omx-agent-brand-wrap')
  assert.equal(profileWrap?.getAttribute('data-profile'), 'true')
  assert.ok(profileHolder?.querySelector('.omx-agent-brand-profile-dot'), 'profile route must show corner dot')
  assert.equal(profileHolder?.querySelector('svg.omx-agent-brand-svg')?.outerHTML, baseCodexSvg)

  const customMono = doc.querySelector('[data-agent-id="local-acp-my-tool"] .omx-agent-brand-mono')
  assert.equal(customMono?.textContent, 'MT', 'unknown custom ACP route must fall back to 2-letter monogram')
})
