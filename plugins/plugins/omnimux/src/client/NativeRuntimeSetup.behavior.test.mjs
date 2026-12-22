import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import fc from 'fast-check'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { KNOWN_AGENTS } from '../agents/cli-registry.js'

const require = createRequire(import.meta.url)
const clientDir = fileURLToPath(new URL('.', import.meta.url))

const ZH = {
  'auth.gate.title': '登录 OmniMux',
  'auth.gate.close': '关闭',
  'auth.gate.cancel': '取消',
  'auth.gate.retry': '重试',
  'plugins.error': '登录失败。',
  'runtime.title': '运行方式',
  'runtime.startTitle': '开始使用 OmniMux',
  'runtime.hint': '文字和媒体由谁生成；账号、发布、额度仍需要登录',
  'runtime.official': '官方',
  'runtime.officialHint': '登录后使用官方默认模型',
  'runtime.officialCta': '登录 OmniMux',
  'runtime.officialContinueLogged': '继续（已登录）',
  'runtime.agent': '本地 Agent',
  'runtime.agentHint': '使用已安装的 Claude、Codex、Kimi、Qwen',
  'runtime.key': '使用自己的 Key',
  'runtime.keyHint': '使用自己的 API Key',
  'runtime.skip': '暂时跳过',
  'runtime.back': '返回',
  'runtime.noAgents': '暂无可用 Agent',
  'runtime.scan': '扫描',
  'runtime.scanning': '扫描中…',
  'runtime.scanFailed': '扫描失败，请重试',
  'runtime.cliPanelTitle': '本地 Agent',
  'runtime.cliTerminalLogin': '在终端登录',
  'runtime.cliHeader': '已安装的本地 Agent',
  'runtime.cliModelsUnavailable': '未取得模型，请重新扫描',
  'runtime.continue': '继续',
  'runtime.save': '保存',
  'runtime.testingConnection': '测试连接中…',
  'runtime.modelLabel': '模型',
  'runtime.cliDefaultSetting': '默认',
  'runtime.apiProvider': '服务商',
  'runtime.apiKey': 'API Key',
  'runtime.baseUrl': '接口地址',
  'runtime.model': '模型',
  'runtime.apiKeyPlaceholder': '粘贴 API Key',
  'runtime.keyRequired': '请填写接口地址和模型',
  'runtime.apiKeyRequired': '请填写 API Key',
  'runtime.responseUnconfirmed': '配置响应未确认',
  'runtime.error': '操作失败',
  'runtime.badgeConnected': '已连接',
  'runtime.badgeConnectionPending': '待连接',
  'runtime.retryConnection': '重试连接',
  'runtime.connectChat': '连接主聊天',
  'runtime.setChatDefault': '设为聊天默认',
  'runtime.composerModelsUnavailable': '主聊天暂无可选模型，请重试连接。',
  'runtime.composerDefaultUnavailable': '无法保存主聊天默认模型，请重试。',
  'runtime.badgeCliReady': '可复用本机登录',
  'runtime.badgeOAuth': '账号授权',
  'runtime.badgeCliOnly': '仅本机 CLI',
  'runtime.noCliNeeded': '无需安装 CLI，支持账号授权',
  'runtime.cliImportCta': '使用本机 {name} 登录',
  'runtime.cliImportContinueCta': '复用本机登录并继续',
  'runtime.oauthBrowserCta': '浏览器登录',
  'runtime.oauthBrowserContinueCta': '浏览器登录并继续',
  'runtime.oauthBrowserAltCta': '使用浏览器独立登录',
  'runtime.oauthDeviceCta': '设备码登录',
  'runtime.oauthDeviceContinueCta': '设备码登录并继续',
  'runtime.oauthManualCta': '浏览器授权登录',
  'runtime.oauthManualContinueCta': '授权码登录并继续',
  'runtime.oauthManualPlaceholder': '粘贴回调链接或授权码',
  'runtime.oauthManualSubmit': '验证授权',
  'runtime.oauthCancel': '取消',
  'runtime.oauthDisconnectCta': '断开连接',
  'runtime.oauthOpenPage': '打开授权页',
  'runtime.oauthCopyUrl': '复制链接',
  'runtime.oauthWaitingBrowser': '等待浏览器完成授权',
  'runtime.cliImportKeyringHint': '本机 CLI 凭据位于系统钥匙串，请使用浏览器授权登录',
}
const t = (key, params) => {
  const template = ZH[key] ?? key
  return params ? template.replace(/\{(\w+)\}/g, (_, name) => params[name] ?? '') : template
}

const stub = {
  Button: React.forwardRef(({ children, variant = 'secondary', loading: _loading, ...rest }, ref) => React.createElement('button', { ...rest, 'data-variant': variant, ref }, children)),
  ModalDialog: ({ open, title, closeLabel, onClose, children, footer }) => open
    ? React.createElement('section', { role: 'dialog', 'aria-label': title },
      React.createElement('button', { type: 'button', 'aria-label': closeLabel, onClick: onClose }), children, footer)
    : null,
  ConfirmModal: ({ open, title, message, onConfirm, onClose, cancelLabel, confirmLabel }) => (
    open ? React.createElement('div', { role: 'dialog', 'aria-label': title },
      message,
      React.createElement('button', { type: 'button', onClick: onClose }, cancelLabel || 'Cancel'),
      React.createElement('button', { type: 'button', onClick: onConfirm }, confirmLabel || 'Confirm'),
    ) : null
  ),
  InputField: ({ value, onChange, type = 'text', suffix: _suffix, ...rest }) => React.createElement('input', { ...rest, type, value, onChange }),
  DropdownSelect: ({ value, options, onChange, ...rest }) => React.createElement('select', {
    ...rest, value, onChange: (event) => onChange?.(event.target.value),
  }, (options ?? []).map((option) => React.createElement('option', { key: option.value, value: option.value, disabled: option.disabled }, option.label))),
}

async function loadSetup() {
  const output = await build({
    stdin: {
      contents: `export { NativeRuntimeSetup } from './NativeRuntimeSetup.jsx'
        export { AgentPanel } from './RuntimeModeSection.jsx'
        export { LoginGate } from './LoginGate.jsx'
        export { installAuthGlobal, resetAuthGate } from './auth-gate.js'`,
      resolveDir: clientDir,
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'dsh-ui-kit'],
    loader: { '.jsx': 'jsx' },
  })
  const mod = { exports: {} }
  const stubRequire = (id) => {
    if (id === 'dsh-ui-kit') return stub
    if (id === 'react-dom') return { createPortal: (children) => children }
    return require(id)
  }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(stubRequire, mod, mod.exports)
  return mod.exports
}

const { NativeRuntimeSetup: Setup, AgentPanel, LoginGate, installAuthGlobal, resetAuthGate } = await loadSetup()

function createScope(values = {}, user = {}) {
  const snapshot = { status: 'ready', value: { ...values }, user, writable: true }
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    set: async (field, value) => { snapshot.value = { ...snapshot.value, [field]: value } },
  }
}

function installFetch({ agents = [], beforeAgentCheck, onAgentsRequest, modeError = '', onMode, oauthHandlers = null, signedIn = false, onAgentSelect, onAgentImport, onAgentLogin } = {}) {
  const calls = []
  let agentScanCount = 0
  globalThis.fetch = async (path, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : {}
    calls.push({ path, method: init.method ?? 'GET', body })
    if (path.startsWith('/omnimux/auth/status')) return Response.json({ logged_in: signedIn })
    if (
      path === '/omnimux/agents'
      || path.startsWith('/omnimux/agents?refresh=1')
      || path.startsWith('/omnimux/agents?models=cached')
    ) {
      agentScanCount += 1
      if (typeof onAgentsRequest === 'function') {
        return await onAgentsRequest(path, agentScanCount)
      }
      return { ok: true, status: 200, json: async () => ({ agents }) }
    }
    if (path === '/omnimux/agents/select') {
      if (body.checkOnly) await beforeAgentCheck?.()
      else if (onAgentSelect) return onAgentSelect(body)
      return Response.json({ ok: true })
    }
    if (path === '/omnimux/agents/import-auth') {
      if (onAgentImport) return onAgentImport(body)
      return Response.json({ ok: true, connected: true, source: 'cli-import', providerId: 'openai-codex', models: ['gpt-6.1-sol'], defaultModel: 'gpt-6.1-sol' })
    }
    if (path === '/omnimux/agents/oauth/start' && oauthHandlers?.start) return { ok: true, status: 200, json: async () => oauthHandlers.start(body) }
    if (path.startsWith('/omnimux/agents/oauth/status') && oauthHandlers?.status) return { ok: true, status: 200, json: async () => oauthHandlers.status(path) }
    if (path === '/omnimux/agents/oauth/submit' && oauthHandlers?.submit) return { ok: true, status: 200, json: async () => oauthHandlers.submit(body) }
    if (path === '/omnimux/agents/oauth/cancel') return Response.json(oauthHandlers?.cancel?.(body) ?? { ok: true, cancelled: true })
    if (path === '/omnimux/agents/login') {
      return onAgentLogin?.(body) ?? Response.json({ ok: true, launched: true, mode: 'background' })
    }
    if (path === '/omnimux/byok/config' && init.method === 'PUT') return { ok: true, status: 200, json: async () => ({ saved: true, revision: 2 }) }
    if (path === '/omnimux/byok/config') return { ok: true, status: 200, json: async () => ({ revision: 1 }) }
    if (path === '/omnimux/runtime/mode') {
      if (modeError) return { ok: false, status: 400, json: async () => ({ error: modeError }) }
      onMode?.(body.mode)
      return { ok: true, status: 200, json: async () => ({ ok: true, mode: body.mode }) }
    }
    return { ok: true, status: 200, json: async () => ({}) }
  }
  return calls
}

async function mountElement(element, { withLoginGate = false } = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  if (withLoginGate) {
    resetAuthGate()
    installAuthGlobal(window)
  }
  const { createRoot } = await import('react-dom/client')
  const container = document.createElement('main')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(element)
  })
  await flush()
  return { document: dom.window.document, root }
}

async function renderSetup(values = {}, { withLoginGate = false, ...props } = {}, user = {}) {
  const scope = createScope(values, user)
  const { document, root } = await mountElement(
    React.createElement(React.Fragment, null,
      React.createElement(Setup, { t, scope, renderSurface: (children) => children, accountStatus: 'signed-out', ...props }),
      withLoginGate && React.createElement(LoginGate, { t }),
    ),
    { withLoginGate },
  )
  return { document, root, scope }
}

async function flush() {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

function byText(document, text) {
  return [...document.querySelectorAll('button')].find((node) => node.textContent.includes(text))
}

async function click(node) {
  assert.ok(node, 'button must exist')
  await act(async () => { node.click() })
  await flush()
}

function setInput(input, value) {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
  descriptor.set.call(input, value)
  input.dispatchEvent(new window.Event('input', { bubbles: true }))
}

test('hides for every configured channel and renders the fresh-install page', async () => {
  for (const values of [
    { runtimeMode: 'official' },
    { runtimeAgentId: 'claude' },
    { byokProviders: [{ provider: 'openai' }] },
    { runtimeKeyEndpoint: 'https://example.test' },
  ]) {
    const { document, root } = await renderSetup(values)
    assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
    await act(async () => { root.unmount() })
  }
  const { document, root } = await renderSetup({})
  assert.ok(document.querySelector('[data-omnimux-native-runtime]'))
  assert.ok(byText(document, '登录 OmniMux'))
  assert.ok(byText(document, '本地 Agent'))
  assert.ok(byText(document, '使用自己的 Key'))
  await act(async () => { root.unmount() })
})

test('distinguishes saved scenario choices from resolved schema defaults', async () => {
  const scenarioBindings = { analysis: { channel: 'official' } }
  const fresh = await renderSetup({ scenarioBindings })
  assert.ok(byText(fresh.document, '登录 OmniMux'))
  await act(async () => { fresh.root.unmount() })
  const configured = await renderSetup({ scenarioBindings }, {}, { scenarioBindings })
  const visible = Boolean(configured.document.querySelector('[data-omnimux-native-runtime]'))
  await act(async () => { configured.root.unmount() })
  assert.equal(visible, false)
})

test('offers OmniMux sign-in on entry even with a stored DeepSeek credential', async () => {
  const calls = installFetch()
  const { document, root } = await renderSetup({}, { accountStatus: 'credential-stored' })
  assert.ok(byText(document, '登录 OmniMux'))
  assert.equal(byText(document, '继续（已登录）'), undefined)
  assert.equal(calls.some(call => call.path === '/omnimux/runtime/mode'), false)
  let pending
  window.__omnimuxAuth = { ensureLogin: async (options) => { pending = options } }

  await click(byText(document, '登录 OmniMux'))
  assert.equal(pending.kind, 'explicit')
  assert.equal(pending.reason, 'desktop-onboarding')
  assert.equal(pending.keepOnRetry, true)
  assert.equal(calls.some(call => call.path === '/omnimux/runtime/mode'), false)
  await act(async () => { pending.onCancel('cancelled') })
  assert.equal(byText(document, '登录 OmniMux').disabled, false)
  assert.equal(document.activeElement, byText(document, '登录 OmniMux'))

  await click(byText(document, '登录 OmniMux'))
  await act(async () => { pending.onSuccess({ logged_in: true }) })
  assert.deepEqual(calls.filter(call => call.path === '/omnimux/runtime/mode').map(call => call.body), [{ mode: 'official', ifUnconfigured: true }])
  assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
  await act(async () => { root.unmount() })
})

test('renders the native dialog for first-run login and the workbench dialog for normal login', async () => {
  const calls = installFetch()
  const fetchFromHost = globalThis.fetch
  globalThis.fetch = async (path, init) => path === '/omnimux/auth/login'
    ? Response.json({ error: 'device service unavailable' }, { status: 503 })
    : fetchFromHost(path, init)
  const { document, root } = await renderSetup({}, { withLoginGate: true })
  try {
    const signIn = byText(document, '登录 OmniMux')
    await click(signIn)
    const dialog = document.querySelector('[role="dialog"][aria-label="登录 OmniMux"]')
    assert.ok(dialog, 'first-run intent renders the native dialog')
    assert.equal(document.querySelector('[data-omnimux-login-gate]'), null)

    await click(byText(dialog, '打开授权页'))
    assert.equal(dialog.querySelector('[role="alert"]')?.textContent, '登录失败。')
    assert.ok(byText(dialog, '重试'))
    await click(dialog.querySelector('button[aria-label="关闭"]'))
    assert.equal(signIn.disabled, false)
    assert.equal(document.activeElement, signIn)
    assert.equal(dialog.isConnected, false)
    assert.equal(calls.some(call => call.path === '/omnimux/runtime/mode'), false)

    await click(byText(document, '暂时跳过'))
    await act(async () => { await window.__omnimuxAuth.ensureLogin({ kind: 'explicit' }) })
    assert.ok(document.querySelector('[data-omnimux-login-gate]'))
    assert.equal(document.querySelector('[role="dialog"][aria-label="登录 OmniMux"]'), null)
  } finally {
    await act(async () => { root.unmount() })
    resetAuthGate()
  }
})

test('closing or cancelling a first-run dialog restores focus to the reenabled sign-in button', async () => {
  // For a first-run prompt or a failed authorization, dismissing with either visible control restores sign-in focus.
  const opening = fc.constantFrom('prompt', 'failed')
  const dismissal = fc.constantFrom('close', 'cancel')
  await fc.assert(fc.asyncProperty(opening, dismissal, async (phase, control) => {
    const calls = installFetch()
    const fetchFromHost = globalThis.fetch
    globalThis.fetch = async (path, init) => path === '/omnimux/auth/login'
      ? Response.json({ error: 'device service unavailable' }, { status: 503 })
      : fetchFromHost(path, init)
    const { document, root } = await renderSetup({}, { withLoginGate: true })
    try {
      const signIn = byText(document, '登录 OmniMux')
      await click(signIn)
      const dialog = document.querySelector('[role="dialog"][aria-label="登录 OmniMux"]')
      assert.ok(dialog)
      assert.equal(signIn.disabled, true)
      if (phase === 'failed') {
        await click(byText(dialog, '打开授权页'))
        assert.ok(dialog.querySelector('[role="alert"]'))
      }

      const button = control === 'close' ? dialog.querySelector('button[aria-label="关闭"]') : byText(dialog, '取消')
      button.focus()
      assert.equal(document.activeElement === button, true, 'dismissal control must receive focus')
      await click(button)
      assert.equal(dialog.isConnected, false)
      assert.equal(signIn.disabled, false)
      assert.equal(document.activeElement === signIn, true, 'dismissal must restore sign-in focus after reenable')
      assert.equal(calls.some(call => call.path === '/omnimux/runtime/mode'), false)
    } finally {
      await act(async () => { root.unmount() })
      resetAuthGate()
      document.defaultView.close()
    }
  }), { seed: 1498, numRuns: 8, examples: [['failed', 'close'], ['prompt', 'cancel']] })
})

test('keeps sign-in and skip available when the native handoff cannot read model settings', async () => {
  for (const [status, finished] of [['loading', true], ['unavailable', false]]) {
    const calls = installFetch()
    const snapshot = { status, value: undefined }
    const scope = { getSnapshot: () => snapshot, subscribe: () => () => {} }
    let handoffs = 0
    const onRuntimeReady = finished ? () => { handoffs++ } : undefined
    const { document, root } = await renderSetup({}, { scope, onRuntimeReady })
    try {
      const login = byText(document, '登录 OmniMux')
      assert.ok(login && byText(document, '跳过'), `Native handoff keeps recovery actions when settings are ${status}`)
      assert.equal(login.disabled, false)
      window.__omnimuxAuth = { ensureLogin: async ({ onSuccess }) => onSuccess({ logged_in: true }) }
      await click(login)
      assert.deepEqual(calls.filter(call => call.path === '/omnimux/runtime/mode').map(call => call.body), [{ mode: 'official', ifUnconfigured: true }])
      assert.equal(handoffs, finished ? 1 : 0)
      assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
    } finally {
      await act(async () => { root.unmount() })
    }
  }
})

test('keeps the handoff visible when the signed-in user cannot save a model source', async () => {
  const calls = installFetch({ signedIn: true, modeError: 'settings unavailable' })
  const snapshot = { status: 'unavailable', value: undefined }
  const scope = { getSnapshot: () => snapshot, subscribe: () => () => {} }
  let handoffs = 0
  const { document, root } = await renderSetup({}, { scope, onRuntimeReady: () => { handoffs++ } })
  try {
    await click(byText(document, '继续（已登录）'))
    assert.deepEqual(calls.filter(call => call.path === '/omnimux/runtime/mode').map(call => call.body), [{ mode: 'official', ifUnconfigured: true }])
    assert.equal(document.querySelector('[role=alert]')?.textContent, 'settings unavailable')
    assert.equal(byText(document, '继续（已登录）').disabled, false)
    assert.equal(handoffs, 0)
    await click(byText(document, '跳过'))
    assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
    assert.equal(handoffs, 1)
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('unreadable model settings and rejected writes leave a recoverable first-run handoff', async () => {
  // For a signed-in first run with unreadable settings, writes must be conditional and rejection must leave retry and skip available.
  const readStatus = fc.constantFrom('loading', 'unavailable')
  const writeStatus = fc.constantFrom(400, 503)
  const recovery = fc.constantFrom('retry', 'skip')
  await fc.assert(fc.asyncProperty(readStatus, writeStatus, recovery, async (status, failure, next) => {
    installFetch({ signedIn: true })
    const fetchFromHost = globalThis.fetch
    const writes = []
    globalThis.fetch = async (path, init) => {
      if (path !== '/omnimux/runtime/mode') return fetchFromHost(path, init)
      writes.push(JSON.parse(init.body))
      return writes.length === 1
        ? Response.json({ error: 'settings write refused' }, { status: failure })
        : Response.json({ ok: true, mode: 'official' })
    }
    const snapshot = { status, value: undefined }
    const scope = { getSnapshot: () => snapshot, subscribe: () => () => {} }
    let handoffs = 0
    const { document, root } = await renderSetup({}, { scope, onRuntimeReady: () => { handoffs++ } })
    try {
      const continueButton = byText(document, '继续（已登录）')
      assert.ok(continueButton && byText(document, '跳过'), 'model settings read must not block recovery actions')
      await click(continueButton)
      assert.deepEqual(writes, [{ mode: 'official', ifUnconfigured: true }], 'unreadable settings require a conditional write')
      assert.equal(document.querySelector('[role="alert"]')?.textContent, 'settings write refused')
      assert.equal(continueButton.disabled, false)
      assert.equal(handoffs, 0)
      await click(next === 'retry' ? continueButton : byText(document, '跳过'))
      assert.equal(writes.length, next === 'retry' ? 2 : 1)
      assert.ok(writes.every(write => write.mode === 'official' && write.ifUnconfigured))
      assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
      assert.equal(handoffs, 1)
    } finally {
      globalThis.fetch = fetchFromHost
      await act(async () => { root.unmount() })
      document.defaultView.close()
    }
  }), { seed: 2493, numRuns: 10, examples: [['unavailable', 400, 'skip'], ['loading', 503, 'retry']] })
})

test('uses an existing OmniMux session without launching authorization again', async () => {
  const calls = installFetch({ signedIn: true })
  const { document, root } = await renderSetup()
  await click(byText(document, '继续（已登录）'))
  assert.deepEqual(calls.filter(call => call.path === '/omnimux/runtime/mode').map(call => call.body), [{ mode: 'official', ifUnconfigured: true }])
  await act(async () => { root.unmount() })
})

test('agent scans, selects and tests an installed agent before writing runtimeMode', async () => {
  const check = Promise.withResolvers()
  const calls = installFetch({
    beforeAgentCheck: () => check.promise,
    onAgentSelect: (body) => {
      assert.equal(body.requireComposer, true)
      return Response.json({ ok: true, composerConnected: true, models: ['sonnet'], defaultModel: 'sonnet' })
    },
    agents: [
      { id: 'claude', name: 'Claude', installed: true, version: '1.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
      { id: 'codex', name: 'Codex', installed: false },
    ],
  })
  const { document, root } = await renderSetup({})
  await click(byText(document, '本地 Agent'))
  assert.ok(document.body.textContent.includes('Claude'))
  assert.ok(document.body.textContent.includes('Codex'))
  const headerActions = document.querySelector('.omx-agent-head-actions')
  assert.deepEqual([...headerActions.children].map((node) => node.textContent.trim()), ['扫描'])
  await click(byText(document, '扫描'))
  assert.ok(calls.some((call) => call.path === '/omnimux/agents?models=cached&refresh=1'))
  assert.equal(headerActions.children.length, 1)
  const card = [...document.querySelectorAll('.omx-agent-card')].find((node) => node.textContent.includes('Claude'))
  await click(card)
  await click(byText(document, '继续'))
  assert.deepEqual([...headerActions.children].map((node) => node.textContent.trim()), ['扫描', '测试连接中…'])
  assert.equal(byText(document, '扫描').disabled, true)
  assert.ok(calls.some((call) => call.path === '/omnimux/agents/select' && call.body.checkOnly === true))
  check.resolve()
  await flush()
  assert.ok(calls.some((call) => call.path === '/omnimux/agents/select' && call.body.checkOnly === undefined))
  assert.ok(calls.some((call) => call.path === '/omnimux/runtime/mode' && call.body.mode === 'agent'))
  await act(async () => { root.unmount() })
})


test('stays in agent setup when the composer catalog is still empty', async () => {
  const calls = installFetch({
    agents: [{
      id: 'codex', name: 'Codex CLI', installed: true, models: ['cli-hint'],
      subscription: { supported: true, credentialStored: true, connected: false, liveModels: [] },
    }],
    onAgentSelect: () => Response.json({ ok: false, error: 'composer-models-unavailable' }, { status: 503 }),
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '重试连接'))
    assert.ok(document.querySelector('[data-omnimux-native-runtime]'))
    assert.ok(document.body.textContent.includes('主聊天暂无可选模型'))
    assert.equal(calls.some((call) => call.path === '/omnimux/runtime/mode'), false)
    assert.equal(byText(document, '重试连接').disabled, false)
  } finally {
    await act(async () => { root.unmount() })
    document.defaultView.close()
  }
})

test('agent empty state is visible', async () => {
  installFetch({ agents: [] })
  const { document, root } = await renderSetup({})
  await click(byText(document, '本地 Agent'))
  assert.ok(document.body.textContent.includes('暂无可用 Agent'))
  await act(async () => { root.unmount() })
})

test('key validation stays on the page, then saves text-only config and writes runtimeMode', async () => {
  const calls = installFetch()
  const { document, root } = await renderSetup({})
  await click(byText(document, '使用自己的 Key'))
  const key = document.querySelector('#omnimux-key-api-key')
  const endpoint = document.querySelector('#omnimux-key-base-url')
  assert.ok(key && endpoint)
  await click(byText(document, '继续'))
  assert.ok(document.body.textContent.includes('请填写 API Key'))
  setInput(key, 'sk-test')
  setInput(endpoint, 'https://example.test/v1')
  await click(byText(document, '继续'))
  const saved = calls.find((call) => call.path === '/omnimux/byok/config' && call.method === 'PUT')
  assert.ok(saved)
  assert.equal(typeof saved.body.models.text, 'string')
  assert.ok(saved.body.models.text.length > 0)
  assert.deepEqual(saved.body.capabilities, ['text'])
  assert.ok(calls.some((call) => call.path === '/omnimux/runtime/mode' && call.body.mode === 'key'))
  assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
  await act(async () => { root.unmount() })
})

test('a failed runtime mode write keeps the page and shows the error', async () => {
  installFetch({ modeError: 'save failed', signedIn: true })
  const { document, root } = await renderSetup()
  await click(byText(document, '继续（已登录）'))
  assert.ok(document.querySelector('[data-omnimux-native-runtime]'))
  assert.ok(document.body.textContent.includes('save failed'))
  await act(async () => { root.unmount() })
})

test('skip is local-only and does not write runtimeMode', async () => {
  const calls = installFetch()
  const renderNavigation = ({ onSkip }) => React.createElement('button', { onClick: onSkip }, '暂时跳过')
  const { document, root } = await renderSetup({}, { renderNavigation })
  await click(byText(document, '暂时跳过'))
  assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
  assert.equal(calls.some((call) => call.path === '/omnimux/runtime/mode'), false)
  await act(async () => { root.unmount() })
})

test('Route 2: imports local signed-in Codex CLI credentials and completes onboarding', async () => {
  const calls = installFetch({
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        version: 'codex-cli 0.167.0',
        auth: { state: 'signed-in', method: 'command' },
        models: ['gpt-6.1-sol', 'gpt-6.2-sol'],
        subscription: {
          supported: true,
          providerId: 'openai-codex',
          connected: false,
          oauthMethods: ['browser', 'device_code'],
          cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
          liveModels: [],
        },
      },
    ],
  })
  const { document, root } = await renderSetup({})
  await click(byText(document, '本地 Agent'))
  const card = [...document.querySelectorAll('.omx-agent-card')].find((node) => node.textContent.includes('Codex'))
  assert.ok(card)
  assert.ok(card.textContent.includes('可复用本机登录'))
  await click(card)

  const modelSelect = document.querySelector('#omx-agent-model-codex')
  const footer = document.querySelector('.omx-agent-footer[data-footer-kind="import"]')
  assert.ok(modelSelect, 'Codex model selector is rendered')
  assert.ok(footer, 'card footer stays visible for importable subscription agent')
  assert.equal(
    Boolean(modelSelect.compareDocumentPosition(footer) & 4),
    true,
    'model selector must appear above the card footer in DOM order',
  )
  assert.equal(document.querySelector('.omx-agent-detail-actions'), null)

  const secondaryBtns = [...footer.querySelectorAll('.omx-agent-footer-secondary button')]
  assert.deepEqual(secondaryBtns.map((node) => node.textContent.trim()), ['使用浏览器独立登录', '设备码登录'])
  for (const btn of secondaryBtns) {
    assert.equal(btn.getAttribute('data-variant'), 'secondary')
  }

  const importBtn = footer.querySelector('[data-agent-footer-primary="import"]')
  assert.ok(importBtn)
  assert.equal(importBtn.textContent.trim(), '复用本机登录并继续')
  assert.equal(importBtn.getAttribute('data-variant'), 'primary')

  await act(async () => {
    modelSelect.value = 'gpt-6.2-sol'
    modelSelect.dispatchEvent(new window.Event('change', { bubbles: true }))
  })
  await click(importBtn)

  const importCall = calls.find((call) => call.path === '/omnimux/agents/import-auth')
  assert.ok(importCall)
  assert.equal(importCall.body.id, 'codex')
  assert.equal(importCall.body.model, 'gpt-6.2-sol')
  assert.equal(importCall.body.onboarding, true)
  assert.ok(calls.some((call) => call.path === '/omnimux/runtime/mode' && call.body.mode === 'agent'))
  assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
  await act(async () => { root.unmount() })
})

test('onboarding keeps the authorization retry available when an import has no selectable chat models', async () => {
  const row = {
    id: 'codex', name: 'Codex', installed: true, models: ['local-codex'],
    subscription: { supported: true, connected: false, cliImport: { importable: true }, liveModels: [] },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentImport: () => {
      row.subscription.credentialStored = true
      return Response.json({ ok: true, connected: false, models: [] })
    },
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '复用本机登录并继续'))
    assert.ok(document.querySelector('[data-omnimux-native-runtime]'))
    assert.equal(document.querySelector('[data-kind="pending"]')?.textContent, '待连接')
    assert.ok(byText(document, '重试连接'))
    assert.match(document.body.textContent, /主聊天暂无可选模型/)
    assert.ok(!calls.some((call) => call.path === '/omnimux/runtime/mode' && call.body.mode === 'agent'))
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('Route 1: allows selecting uninstalled Codex and drives browser OAuth + manual code submit', async () => {
  const openedUrls = []
  let attemptState = {
    ok: true,
    attemptId: 'att-1',
    agentId: 'codex',
    providerId: 'openai-codex',
    mode: 'browser',
    status: 'awaiting_user',
    notice: { message: 'Open browser', url: 'https://auth.openai.com/oauth/authorize?state=1' },
    pendingPrompt: { promptId: 'p-1', kind: 'text', message: 'Paste callback', placeholder: 'http://localhost:1455/...' },
    connected: false,
    models: [],
  }
  const calls = installFetch({
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        installed: false,
        version: '',
        auth: { state: 'unknown', method: 'none' },
        models: [],
        subscription: {
          supported: true,
          providerId: 'openai-codex',
          connected: false,
          oauthMethods: ['browser', 'device_code'],
          cliImport: { supported: true, importable: false, source: 'none', reason: 'missing' },
          liveModels: [],
        },
      },
    ],
    oauthHandlers: {
      start: () => attemptState,
      submit: () => {
        attemptState = { ...attemptState, status: 'authorized', connected: true, pendingPrompt: null, models: ['gpt-6.1-sol'] }
        return attemptState
      },
      status: () => ({ ok: true, attempt: attemptState }),
    },
  })
  const { document, root } = await renderSetup({})
  globalThis.window.open = (url) => { openedUrls.push(url) }
  await click(byText(document, '本地 Agent'))
  const card = [...document.querySelectorAll('.omx-agent-card')].find((node) => node.textContent.includes('Codex'))
  assert.ok(card)
  assert.equal(card.disabled, false, 'uninstalled OAuth-capable agent card must be selectable')
  await click(card)

  assert.equal(document.querySelector('.omx-agent-model-section'), null, 'no empty detail section wrapper when uninstalled OAuth agent has no extra content')
  const footer = document.querySelector('.omx-agent-footer[data-footer-kind="oauth"]')
  assert.ok(footer)
  assert.equal(footer.querySelector('[data-agent-footer-primary="oauth"]')?.textContent.trim(), '浏览器登录并继续')
  assert.deepEqual(
    [...footer.querySelectorAll('.omx-agent-footer-secondary button')].map((node) => node.textContent.trim()),
    ['设备码登录'],
  )

  await click(byText(document, '浏览器登录并继续'))
  assert.ok(calls.some((call) => call.path === '/omnimux/agents/oauth/start' && call.body.id === 'codex' && call.body.mode === 'browser'))
  assert.equal(calls.find((call) => call.path === '/omnimux/agents/oauth/start')?.body.onboarding, true)
  assert.deepEqual(openedUrls, ['https://auth.openai.com/oauth/authorize?state=1'])
  assert.equal(document.querySelector('.omx-agent-footer'), null, 'footer hides while inline OAuth box owns primary CTA')

  await click(byText(document, '取消'))
  assert.ok(document.querySelector('.omx-agent-footer[data-footer-kind="oauth"]'), 'footer returns after cancelling OAuth')

  await click(byText(document, '浏览器登录并继续'))
  const manualInput = document.querySelector('#omx-oauth-manual-codex')
  assert.ok(manualInput)
  await act(async () => { setInput(manualInput, 'http://localhost:1455/auth/callback?code=abc') })
  await click(byText(document, '验证授权'))
  assert.ok(calls.some((call) => call.path === '/omnimux/agents/oauth/submit' && call.body.attemptId === 'att-1'))
  await act(async () => { root.unmount() })
})

test('a late OAuth cancellation keeps onboarding open until the default write settles', async () => {
  const attempt = { ok: true, attemptId: 'committing-fixture', agentId: 'codex', status: 'exchanging' }
  let settled = false
  const calls = installFetch({
    agents: [{
      id: 'codex', name: 'Codex', installed: false,
      subscription: { supported: true, oauthMethods: ['browser'] },
    }],
    oauthHandlers: {
      start: () => attempt,
      cancel: () => ({ ...attempt, cancelled: false, cancellable: false }),
      status: () => ({
        attempt: settled ? { ...attempt, status: 'authorized', connected: true } : attempt,
      }),
    },
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '浏览器登录并继续'))
    await click(byText(document, '取消'))
    assert.equal(byText(document, '取消').disabled, true)
    assert.equal(document.querySelector('[data-oauth-status]')?.dataset.oauthStatus, 'exchanging')
    assert.equal(calls.some((call) => call.path === '/omnimux/runtime/mode'), false)
    settled = true
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1250)) })
    assert.ok(calls.some((call) => call.path === '/omnimux/runtime/mode' && call.body.mode === 'agent'))
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('Settings mode keeps existing CLI import copy while anchoring primary CTA below model selector', async () => {
  const calls = installFetch({
    agents: [
      {
        id: 'codex',
        name: 'Codex',
        installed: true,
        version: 'codex-cli 0.167.0',
        auth: { state: 'signed-in', method: 'command' },
        models: ['gpt-6.2-sol'],
        subscription: {
          supported: true,
          providerId: 'openai-codex',
          connected: false,
          oauthMethods: ['browser'],
          cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
          liveModels: [],
        },
      },
    ],
  })
  const noop = () => {}
  const scope = createScope({})
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t,
    scope,
    value: {},
    busy: false,
    setBusy: noop,
    error: '',
    setError: noop,
    notice: '',
    setNotice: noop,
    active: true,
  }))

  const card = [...document.querySelectorAll('.omx-agent-card')].find((node) => node.textContent.includes('Codex'))
  assert.ok(card)
  await click(card)

  const modelSelect = document.querySelector('#omx-agent-model-codex')
  const footer = document.querySelector('.omx-agent-footer[data-footer-kind="import"]')
  assert.ok(modelSelect && footer)
  assert.equal(Boolean(modelSelect.compareDocumentPosition(footer) & 4), true)
  const primary = footer.querySelector('[data-agent-footer-primary="import"]')
  assert.equal(primary?.textContent.trim(), '使用本机 Codex 登录')
  await click(byText(document, '保存'))
  assert.ok(calls.some(call => call.path === '/omnimux/agents/select' && call.body.requireComposer === false))
  assert.equal(calls.some(call => call.path === '/omnimux/agents/import-auth'), false)
  await act(async () => { root.unmount() })
})

test('chat authorization from Settings does not submit the local tool model as a chat choice', async () => {
  const model = 'local-tool-choice'
  const value = { runtimeAgentId: 'codex', runtimeAgentModel: model }
  const noop = () => {}
  const calls = installFetch({
    agents: [{
      id: 'codex', name: 'Codex', installed: true, models: [model], cliModels: [model], cliModelsSource: 'live',
      subscription: {
        supported: true, oauthMethods: ['browser'], cliImport: { importable: true }, connected: false,
      },
    }],
    oauthHandlers: { start: () => ({ ok: true, status: 'authorized', connected: true }) },
  })
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    assert.equal(document.querySelector('#omx-agent-model-codex').value, model)
    await click(document.querySelector('[data-agent-footer-primary="import"]'))
    await click(byText(document, '使用浏览器独立登录'))
    const writes = calls.filter((call) => ['/omnimux/agents/import-auth', '/omnimux/agents/oauth/start'].includes(call.path))
    assert.deepEqual(writes.map((call) => call.body), [
      { id: 'codex', composerOnly: true },
      { id: 'codex', composerOnly: true, mode: 'browser' },
    ])
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('agent onboarding stays recoverable after a failed chat default save and reopen', async () => {
  let snapshot = { status: 'ready', value: {} }
  let settingsChanged = () => {}
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      settingsChanged = listener
      return () => { settingsChanged = () => {} }
    },
  }
  const calls = installFetch({
    agents: [{ id: 'codex', name: 'Codex', installed: true, auth: { state: 'signed-in' } }],
    onAgentSelect: (body) => {
      assert.equal(body.onboarding, true)
      const pending = {
        runtimeAgentId: 'codex', runtimeAgentSetupPending: true,
        scenarioBindings: { text: { channel: 'agent' }, analysis: { channel: 'official' } },
      }
      snapshot = { status: 'ready', value: pending, user: pending }
      settingsChanged()
      return Response.json({ ok: false, error: 'composer-default-unavailable' }, { status: 503 })
    },
  })
  const { document, root } = await mountElement(React.createElement(Setup, { t, scope, renderSurface: (children) => children }))
  try {
    await click(byText(document, '本地 Agent'))
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '继续'))
    assert.ok(document.querySelector('[data-omnimux-native-runtime]'))
    assert.equal(document.querySelector('[role="alert"]').textContent, '无法保存主聊天默认模型，请重试。')
    assert.equal(calls.some(call => call.path === '/omnimux/runtime/mode'), false)
    await click(byText(document, '返回'))
    assert.ok(byText(document, '本地 Agent'))
  } finally {
    await act(async () => { root.unmount() })
  }
  const reopened = await renderSetup(snapshot.value, {}, snapshot.user)
  try {
    assert.ok(reopened.document.querySelector('[data-omnimux-native-runtime]'))
    await click(byText(reopened.document, '本地 Agent'))
    assert.ok(reopened.document.querySelector('.omx-agent-card'))
  } finally {
    await act(async () => { reopened.root.unmount() })
  }
})

test('local settings save the CLI default separately from retrying chat readiness', async () => {
  const row = {
    id: 'codex',
    name: 'Codex',
    installed: true,
    auth: { state: 'signed-in', method: 'command' },
    models: [],
    modelsSource: 'unavailable',
    cliModels: ['cli-model', 'another-cli-model'],
    cliModelsSource: 'live',
    subscription: { supported: true, credentialStored: true, connected: false, liveModels: [] },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentSelect: (body) => {
      if (!body.requireComposer) return Response.json({ ok: true, saved: true, composerConnected: false })
      if (!row.subscription.connected) return Response.json({ ok: false, error: 'composer-models-unavailable' }, { status: 503 })
      row.subscription.isChatDefault = true
      return Response.json({ ok: true, composerConnected: true })
    },
  })
  const noop = () => {}
  const value = { runtimeAgentId: 'codex', runtimeAgentModel: 'cli-model' }
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    const model = document.querySelector('#omx-agent-model-codex')
    assert.equal(model.disabled, false)
    assert.equal(model.value, 'cli-model')
    assert.ok(Array.from(model.options).some((option) => option.value === 'another-cli-model'))
    await act(async () => {
      model.value = ''
      model.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await click(byText(document, '保存'))
    const selections = () => calls.filter(call => call.path === '/omnimux/agents/select' && !call.body.checkOnly).map(call => call.body)
    assert.deepEqual(selections(), [{ id: 'codex', requireComposer: false, model: '' }])
    assert.equal(document.querySelector('[data-kind="pending"]')?.textContent, '待连接')
    await click(byText(document, '重试连接'))
    assert.deepEqual(selections().at(-1), { id: 'codex', requireComposer: true, composerOnly: true })

    row.subscription.connected = true
    await click(byText(document, '扫描'))
    await click(byText(document, '设为聊天默认'))
    assert.deepEqual(selections().at(-1), { id: 'codex', requireComposer: true, composerOnly: true })
    assert.equal(model.value, '')
    assert.ok(!byText(document, '设为聊天默认'))

    await act(async () => {
      model.value = 'another-cli-model'
      model.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    row.cliModels = ['cli-model']
    await click(byText(document, '扫描'))
    assert.equal(model.value, '')
    await click(byText(document, '保存'))
    assert.deepEqual(selections().at(-1), { id: 'codex', requireComposer: false, model: '' })
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('saving a local CLI tool signs into the installed program even when chat already has OAuth', async () => {
  const row = {
    id: 'codex', name: 'Codex', installed: true, cliModels: ['cli-model'], cliModelsSource: 'live',
    subscription: { supported: true, credentialStored: true, connected: true, isChatDefault: true },
  }
  const calls = installFetch({
    onAgentsRequest: () => {
      const signedIn = calls.some((call) => call.path === '/omnimux/agents/login')
      return Response.json({ agents: [{
        ...row, auth: { state: signedIn ? 'signed-in' : 'signed-out', loginSupported: true, method: 'command' },
      }] })
    },
    onAgentSelect: () => Response.json({ ok: true, saved: true, composerConnected: false }),
  })
  const value = { runtimeAgentId: 'codex' }
  const noop = () => {}
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    await click(byText(document, '保存'))
    const writes = calls.filter((call) => call.method === 'POST' && !call.body.checkOnly)
    assert.deepEqual(writes.map((call) => call.path), ['/omnimux/agents/login', '/omnimux/agents/select'])
    assert.deepEqual(writes.at(-1).body, { id: 'codex', requireComposer: false, model: '' })
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('settings only reopens an OAuth attempt that was started for chat settings', async () => {
  const value = { runtimeAgentId: 'codex' }
  const noop = () => {}
  for (const onboarding of [true, false]) {
    installFetch({
      agents: [{
        id: 'codex', name: 'Codex', installed: false,
        subscription: {
          supported: true, oauthMethods: ['browser'],
          activeOAuth: {
            attemptId: 'fixture-active', agentId: 'codex', status: 'awaiting_user',
            composerOnly: !onboarding, onboarding,
          },
        },
      }],
    })
    const { document, root } = await mountElement(React.createElement(AgentPanel, {
      t, value, scope: createScope(value), busy: false, active: true,
      error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
    }))
    try {
      assert.equal(Boolean(document.querySelector('[data-oauth-status]')), !onboarding)
    } finally {
      await act(async () => { root.unmount() })
    }
  }
})

test('settings chat retry without a local binary leaves the selected CLI tool alone', async () => {
  const row = {
    id: 'codex', name: 'Codex', installed: false,
    subscription: { supported: true, credentialStored: true, connected: false, liveModels: [] },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentSelect: (body) => {
      if (!row.subscription.connected) return Response.json({ ok: false, error: 'composer-models-unavailable' }, { status: 503 })
      if (body.model && !row.models.includes(body.model)) {
        return Response.json({ ok: false, error: 'composer-model-unavailable' }, { status: 422 })
      }
      row.subscription.isChatDefault = true
      return Response.json({ ok: true, composerConnected: true })
    },
  })
  const value = { runtimeAgentId: 'qwen', runtimeAgentModel: 'qwen-plus' }
  const noop = () => {}
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '重试连接'))
    const saved = calls.find(call => call.path === '/omnimux/agents/select' && !call.body.checkOnly)
    assert.deepEqual(saved.body, { id: 'codex', requireComposer: true, composerOnly: true })
    row.subscription.connected = true
    row.models = ['first-chat-model', 'explicit-chat-choice']
    row.subscription.liveModels = row.models
    await click(byText(document, '扫描'))
    const model = document.querySelector('#omx-agent-model-codex')
    await act(async () => {
      model.value = 'explicit-chat-choice'
      model.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await click(byText(document, '设为聊天默认'))
    assert.deepEqual(calls.filter(call => call.path === '/omnimux/agents/select' && !call.body.checkOnly).at(-1).body,
      { id: 'codex', requireComposer: true, composerOnly: true, model: 'explicit-chat-choice' })
    assert.ok(byText(document, '设为聊天默认'))
    row.models = ['first-chat-model']
    row.subscription.liveModels = row.models
    await click(byText(document, '扫描'))
    await click(byText(document, '设为聊天默认'))
    assert.deepEqual(calls.filter(call => call.path === '/omnimux/agents/select' && !call.body.checkOnly).at(-1).body,
      { id: 'codex', requireComposer: true, composerOnly: true, model: 'explicit-chat-choice' })
    assert.ok(!byText(document, '保存'))
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('an OAuth-only chat choice starts independently from the saved local model', async () => {
  const value = { runtimeAgentId: 'codex', runtimeAgentModel: 'saved-local-model' }
  const models = ['saved-local-model', 'current-chat-model']
  const noop = () => {}
  const calls = installFetch({
    agents: [{
      id: 'codex', name: 'Codex', installed: false, models,
      subscription: { supported: true, connected: true, credentialStored: true, liveModels: models, isChatDefault: true },
    }],
    onAgentSelect: () => Response.json({ ok: true, composerConnected: true }),
  })
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    const selector = document.querySelector('#omx-agent-model-codex')
    assert.equal(selector.value, '')
    await click(byText(document, '设为聊天默认'))
    const saved = calls.find((call) => call.path === '/omnimux/agents/select' && !call.body.checkOnly)
    assert.deepEqual(saved.body, { id: 'codex', requireComposer: true, composerOnly: true })
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('Qwen settings keep the opaque ACP model ID on the local tool path', async () => {
  const modelId = 'qwen-route:v1:synthetic-model'
  const row = {
    id: 'qwen', name: 'Qwen Code', installed: true, auth: { state: 'signed-in' },
    models: [modelId], modelsSource: 'live',
    subscription: { supported: false, usesLocalCli: true, connected: false, credentialStored: false, routeConfigured: false },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentSelect: (body) => {
      if (!body.requireComposer) return Response.json({ ok: true, composerConnected: false })
      row.subscription.routeConfigured = true
      return Response.json({ ok: false, error: 'composer-models-unavailable' }, { status: 503 })
    },
  })
  const value = { runtimeAgentId: 'qwen', runtimeAgentModel: '' }
  const noop = () => {}
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    const model = document.querySelector('#omx-agent-model-qwen')
    await act(async () => {
      model.value = modelId
      model.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    await click(byText(document, '保存'))
    await click(byText(document, '连接主聊天'))
    assert.deepEqual(calls.filter(call => call.path === '/omnimux/agents/select' && !call.body.checkOnly).map(call => call.body), [
      { id: 'qwen', requireComposer: false, model: modelId },
      { id: 'qwen', requireComposer: true, composerOnly: true },
    ])
    assert.equal(document.querySelector('[data-kind="pending"]')?.textContent, '待连接')
    assert.ok(byText(document, '重试连接'))
    assert.ok(byText(document, '断开连接'))

    Object.assign(row.subscription, { connected: true, isChatDefault: true })
    await click(byText(document, '扫描'))
    assert.equal(document.querySelector('[data-kind="connected"]')?.textContent, '已连接')
    assert.ok(byText(document, '断开连接'))
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('local CLI terminal sign-in keeps the saved tool and waits for an explicit chat connection', async () => {
  const id = 'grok'
  const row = {
    id, name: 'Grok Build', installed: true,
    auth: { state: 'signed-out', loginSupported: true },
    models: [], cliModels: [],
    subscription: { supported: false, usesLocalCli: true, connected: false },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentLogin: (body) => {
      assert.deepEqual(body, { id })
      row.auth = { ...row.auth, state: 'signed-in' }
      row.models = row.cliModels = ['fixture-grok-model']
      return Response.json({ ok: true, launched: true, mode: 'terminal' })
    },
    onAgentSelect: () => {
      row.subscription = { ...row.subscription, routeConfigured: true }
      return Response.json({ ok: false, error: 'composer-models-unavailable' }, { status: 503 })
    },
  })
  const value = { runtimeAgentId: 'codex', runtimeAgentModel: 'kept-model' }
  const noop = () => {}
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true,
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    await click(document.querySelector('.omx-agent-card'))
    await click(byText(document, '在终端登录'))
    assert.equal(calls.filter((call) => call.path === '/omnimux/agents/login').length, 1)
    assert.equal(calls.some((call) => call.path === '/omnimux/agents/select'), false)
    assert.equal(value.runtimeAgentId, 'codex')
    await click(byText(document, '连接主聊天'))
    const connect = calls.find((call) => call.path === '/omnimux/agents/select' && !call.body.checkOnly)
    assert.deepEqual(connect.body, { id, requireComposer: true, composerOnly: true })
    assert.ok(byText(document, '重试连接'))
    assert.equal(document.querySelector('[data-kind="pending"]')?.textContent, '待连接')
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('rescan during onboarding preserves the withdrawn CLI choice until reselection', async () => {
  const oldChoice = 'onboarding-picked-model'
  const retained = 'still-available-model'
  const row = {
    id: 'cursor', name: 'Cursor Agent', installed: true, auth: { state: 'signed-in', loginSupported: true },
    models: [oldChoice, retained], modelsSource: 'live',
    subscription: { supported: false, usesLocalCli: true, connected: false },
  }
  const calls = installFetch({
    onAgentsRequest: () => Response.json({ agents: [row] }),
    onAgentSelect: () => Response.json({ ok: false, error: 'composer-model-unavailable' }, { status: 422 }),
  })
  const value = { runtimeAgentId: 'cursor' }
  const noop = () => {}
  let verified = false
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t, value, scope: createScope(value), busy: false, active: true, onVerified: () => { verified = true },
    error: '', notice: '', setError: noop, setNotice: noop, setBusy: noop,
  }))
  try {
    const select = document.querySelector('#omx-agent-model-cursor')
    await act(async () => {
      select.value = oldChoice
      select.dispatchEvent(new window.Event('change', { bubbles: true }))
    })
    row.models = [retained]
    await click(byText(document, '扫描'))
    assert.equal(select.value, oldChoice)
    assert.equal([...select.options].find((option) => option.value === oldChoice)?.disabled, true)
    const action = document.querySelector('[data-agent-footer-primary="continue"]')
    assert.equal(action?.disabled, false)
    await click(action)
    const saving = calls.find((call) => call.path === '/omnimux/agents/select' && !call.body.checkOnly)
    assert.equal(saving?.body.model, oldChoice, JSON.stringify(calls))
    assert.equal(saving.body.onboarding, true)
    assert.equal(verified, false)
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('initial pending agent scan reserves one card per brand and converges once resolved', async () => {
  const firstScan = Promise.withResolvers()
  installFetch({
    onAgentsRequest: async () => await firstScan.promise,
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    const loadingGrid = document.querySelector('[data-agent-scan-state="loading"][role="status"][aria-busy="true"]')
    assert.ok(loadingGrid, 'pending initial scan renders loading skeleton container')
    assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, KNOWN_AGENTS.length)
    assert.equal(document.querySelectorAll('.omx-agent-card').length, 0)
    assert.equal(document.body.textContent.includes('暂无可用 Agent'), false, 'must not flash empty state while scan is pending')
    const scanningBtn = byText(document, '扫描中…')
    assert.ok(scanningBtn, 'scan button indicates loading state')
    assert.equal(scanningBtn.disabled, true, 'scan button is disabled while scanning')

    firstScan.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          { id: 'claude', name: 'Claude', installed: true, version: '1.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
          { id: 'codex', name: 'Codex', installed: false },
        ],
      }),
    })
    await flush()

    assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, 0)
    assert.equal(document.querySelectorAll('.omx-agent-card').length, 2)
    assert.ok(document.querySelector('[data-agent-scan-state="ready"]'))
    const readyBtn = byText(document, '扫描')
    assert.ok(readyBtn && readyBtn.disabled === false)
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('pending first scan reserves its loading state until the first response', async () => {
  // For any supported set of installed-agent scan rows, the pending scan renders skeletons until the response arrives.
  const supportedAgents = KNOWN_AGENTS.map(({ id }) => id)
  const scanned = fc.subarray(supportedAgents)
  const outcome = fc.constantFrom('ready', 'error')
  await fc.assert(fc.asyncProperty(scanned, outcome, async (ids, finished) => {
    const pending = Promise.withResolvers()
    installFetch({ onAgentsRequest: () => pending.promise })
    const { document, root } = await renderSetup({})
    try {
      await click(byText(document, '本地 Agent'))
      assert.ok(document.querySelector('[data-agent-scan-state="loading"][aria-busy="true"]'),
        'first pending scan must reserve skeleton space')
      assert.equal(document.body.textContent.includes('暂无可用 Agent'), false)
      assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, KNOWN_AGENTS.length)
      if (finished === 'error') {
        pending.resolve(Response.json({ error: 'scan-failed' }, { status: 502 }))
      } else {
        pending.resolve(Response.json({
          agents: ids.map(id => ({ id, name: id, installed: true, version: '1.0', models: ['fixture-model'] })),
        }))
      }
      await flush()
      assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, 0)
      assert.equal(document.querySelectorAll('.omx-agent-card').length, finished === 'ready' ? ids.length : 0)
      if (finished === 'error') assert.ok(document.querySelector('[data-agent-scan-state="error"][role="alert"]'))
    } finally {
      await act(async () => { root.unmount() })
      document.defaultView.close()
    }
  }), { seed: 554, numRuns: 9, examples: [[['claude', 'codex'], 'ready'], [[], 'error']] })
})

test('an importable agent commits the model selected directly above its primary footer action', async () => {
  // For any available Codex model selected at first run, the import button stays below the chooser and submits that model.
  const available = ['gpt-6.1-sol', 'gpt-6.2-sol', 'gpt-5.6-sol']
  const selections = fc.shuffledSubarray(available, { minLength: 2 })
    .chain(models => fc.integer({ min: 0, max: models.length - 1 }).map(index => [models, models.at(index)]))
  await fc.assert(fc.asyncProperty(selections, async ([models, selected]) => {
    const calls = installFetch({ agents: [{
      id: 'codex', name: 'Codex', installed: true, version: '1.0',
      auth: { state: 'signed-in', method: 'command' }, models,
      subscription: {
        supported: true, providerId: 'openai-codex', connected: false, oauthMethods: ['browser', 'device_code'],
        cliImport: { supported: true, importable: true, source: 'file', reason: 'file' }, liveModels: [],
      },
    }] })
    const { document, root } = await renderSetup({})
    try {
      await click(byText(document, '本地 Agent'))
      await click(document.querySelector('.omx-agent-card'))
      const select = document.querySelector('#omx-agent-model-codex')
      const button = document.querySelector('.omx-agent-footer [data-agent-footer-primary="import"]')
      assert.ok(select && button, 'first-run import button and model selector must both render')
      assert.ok(select.compareDocumentPosition(button) & document.defaultView.Node.DOCUMENT_POSITION_FOLLOWING,
        'import action must follow the model selector')
      await act(async () => {
        select.value = selected
        select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }))
      })
      await click(button)
      assert.equal(calls.find(call => call.path === '/omnimux/agents/import-auth')?.body.model, selected)
      assert.equal(calls.find(call => call.path === '/omnimux/runtime/mode')?.body.mode, 'agent')
      assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
    } finally {
      await act(async () => { root.unmount() })
      document.defaultView.close()
    }
  }), { seed: 562, numRuns: 8, examples: [[[['gpt-6.1-sol', 'gpt-6.2-sol'], 'gpt-6.2-sol']]] })
})

test('manual rescan keeps loaded cards mounted and ignores out-of-order stale responses', async () => {
  const staleFocusScan = Promise.withResolvers()
  const freshManualScan = Promise.withResolvers()
  const realDateNow = Date.now
  let fakeNow = realDateNow()
  Date.now = () => fakeNow
  installFetch({
    onAgentsRequest: async (_path, callIndex) => {
      if (callIndex === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            agents: [
              { id: 'claude', name: 'Claude', installed: true, version: '1.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
            ],
          }),
        }
      }
      if (callIndex === 2) return await staleFocusScan.promise
      return await freshManualScan.promise
    },
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    assert.equal(document.querySelectorAll('.omx-agent-card').length, 1)

    // Advance clock past auto-refresh window so a focus event launches an in-flight background scan.
    fakeNow += 31000
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'))
    })
    await flush()

    // Immediately click manual rescan before the focus scan settles.
    await click(byText(document, '扫描'))
    const rescanningGrid = document.querySelector('[data-agent-scan-state="rescanning"][aria-busy="true"]')
    assert.ok(rescanningGrid, 'rescanning keeps existing cards visible with busy marker')
    assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, 0)
    assert.equal(document.querySelectorAll('.omx-agent-card').length, 1)
    assert.equal(byText(document, '扫描中…')?.disabled, true)

    freshManualScan.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          { id: 'codex', name: 'Codex', installed: true, version: '0.167.0', auth: { state: 'signed-in' }, models: ['gpt-6-sol'] },
        ],
      }),
    })
    await flush()
    assert.ok(document.body.textContent.includes('Codex'))
    assert.equal(byText(document, '扫描')?.disabled, false)

    // Late arrival of the earlier background scan must be dropped cleanly.
    staleFocusScan.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          { id: 'stale', name: 'StaleAgent', installed: true, version: '0.0.1', models: ['old'] },
        ],
      }),
    })
    await flush()
    assert.ok(document.body.textContent.includes('Codex'))
    assert.equal(document.body.textContent.includes('StaleAgent'), false)
  } finally {
    Date.now = realDateNow
    await act(async () => { root.unmount() })
  }
})

test('initial scan failure renders recoverable alert instead of empty state and recovers on retry', async () => {
  const calls = installFetch({
    onAgentsRequest: async (_path, callIndex) => {
      if (callIndex === 1) {
        return { ok: false, status: 500, json: async () => ({ error: 'scan boom' }) }
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          agents: [
            { id: 'claude', name: 'Claude', installed: true, version: '2.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
          ],
        }),
      }
    },
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    const alert = document.querySelector('[role="alert"][data-agent-scan-state="error"]')
    assert.ok(alert, 'failed initial scan surfaces recoverable error banner')
    assert.ok(alert.textContent.includes('scan boom'))
    assert.equal(document.querySelectorAll('.omx-agent-skeleton-card').length, 0)
    assert.equal(document.body.textContent.includes('暂无可用 Agent'), false, 'must not show empty state on scan error')

    const retryBtn = byText(alert, '重试')
    assert.ok(retryBtn, 'error banner exposes retry button')
    await click(retryBtn)

    assert.ok(calls.some((call) => call.path === '/omnimux/agents?models=cached&refresh=1'))
    assert.equal(document.querySelector('[role="alert"][data-agent-scan-state="error"]'), null)
    assert.equal(document.querySelectorAll('.omx-agent-card').length, 1)
    assert.ok(document.body.textContent.includes('Claude'))
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('focus autoRefresh during active manual rescan does not wedge scanning state', async () => {
  const manualScan = Promise.withResolvers()
  const realDateNow = Date.now
  let fakeNow = realDateNow()
  Date.now = () => fakeNow
  let scanCalls = 0
  installFetch({
    onAgentsRequest: async () => {
      scanCalls += 1
      if (scanCalls === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            agents: [
              { id: 'claude', name: 'Claude', installed: true, version: '1.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
            ],
          }),
        }
      }
      return await manualScan.promise
    },
  })
  const { document, root } = await renderSetup({})
  try {
    await click(byText(document, '本地 Agent'))
    assert.equal(scanCalls, 1)

    await click(byText(document, '扫描'))
    assert.equal(scanCalls, 2)
    assert.equal(byText(document, '扫描中…')?.disabled, true)

    // Focus beyond 30s while explicit scan is still pending must not launch an overlapping silent scan.
    fakeNow += 31000
    await act(async () => {
      window.dispatchEvent(new window.Event('focus'))
    })
    await flush()
    assert.equal(scanCalls, 2)

    manualScan.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        agents: [
          { id: 'claude', name: 'Claude', installed: true, version: '1.0', auth: { state: 'signed-in' }, models: ['sonnet'] },
        ],
      }),
    })
    await flush()

    assert.ok(document.querySelector('[data-agent-scan-state="ready"]'))
    assert.equal(byText(document, '扫描')?.disabled, false)
  } finally {
    Date.now = realDateNow
    await act(async () => { root.unmount() })
  }
})

test('NativeRuntimeSetup stays mounted while PUT /byok/config or PUT /runtime/mode is in flight even if settings snapshot pushes byokProviders early', async () => {
  const byokPut = Promise.withResolvers()
  const runtimeMode = Promise.withResolvers()
  const listeners = new Set()
  let snapshot = { status: 'ready', value: {}, user: {}, writable: true }
  const scope = {
    getSnapshot: () => snapshot,
    subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
  }
  const emitSnapshot = (nextValue, nextUser = {}) => {
    snapshot = { status: 'ready', value: nextValue, user: nextUser, writable: true }
    for (const fn of listeners) fn()
  }

  const baseFetch = installFetch()
  const prevFetch = globalThis.fetch
  globalThis.fetch = async (path, init = {}) => {
    if (path === '/omnimux/byok/config' && init.method === 'PUT') {
      return await byokPut.promise
    }
    if (path === '/omnimux/runtime/mode' && init.method === 'PUT') {
      return await runtimeMode.promise
    }
    return prevFetch(path, init)
  }

  const { document, root } = await renderSetup({}, { scope })
  try {
    await click(byText(document, '使用自己的 Key'))
    await act(async () => {
      setInput(document.querySelector('#omnimux-key-api-key'), 'sk-race-test')
      setInput(document.querySelector('#omnimux-key-base-url'), 'https://example.test/v1')
    })
    await click(byText(document, '继续'))

    // Simulate settings push arriving mid-PUT /omnimux/byok/config (e.g. from invalidate stage)
    await act(async () => {
      emitSnapshot(
        { byokProviders: [{ provider: 'anthropic', saveState: 'pending' }], scenarioBindings: { text: { channel: 'byok', provider: 'anthropic' } } },
        { scenarioBindings: { text: { channel: 'byok', provider: 'anthropic' } } },
      )
    })
    assert.ok(document.querySelector('[data-omnimux-native-runtime]'), 'Setup must remain mounted while PUT /byok/config is pending')

    // Resolve PUT /byok/config -> triggers onVerified -> PUT /runtime/mode is now in flight
    await act(async () => {
      byokPut.resolve({ ok: true, status: 200, json: async () => ({ saved: true, revision: 2 }) })
    })
    await flush()
    assert.ok(document.querySelector('[data-omnimux-native-runtime]'), 'Setup must remain mounted while PUT /runtime/mode is pending')

    // Resolve PUT /runtime/mode -> setup completes and unmounts cleanly
    await act(async () => {
      runtimeMode.resolve({ ok: true, status: 200, json: async () => ({ ok: true, mode: 'key' }) })
    })
    await flush()
    assert.equal(document.querySelector('[data-omnimux-native-runtime]'), null)
    assert.ok(baseFetch.length >= 0)
  } finally {
    await act(async () => { root.unmount() })
  }
})

test('Settings AgentPanel hides the install-count status pill and updates Codex models after rescan', async () => {
  let scanPhase = 0
  const calls = installFetch({
    onAgentsRequest: async () => {
      scanPhase += 1
      const cliModels = scanPhase === 1 ? [] : ['gpt-6.2-sol', 'gpt-6.2-astra']
      const cliModelsSource = scanPhase === 1 ? 'unavailable' : 'live'
      return Response.json({
        agents: [
          {
            id: 'codex',
            name: 'Codex CLI',
            installed: true,
            version: 'codex-cli 0.167.0',
            auth: { state: 'signed-in', method: 'command', loginSupported: true },
            cliModels,
            cliModelsSource,
            models: ['gpt-6.1-sol'],
            modelsSource: 'live',
            subscription: {
              supported: true,
              providerId: 'openai-codex',
              connected: true,
              isChatDefault: false,
              credentialStored: true,
              oauthMethods: ['browser'],
              cliImport: { supported: true, importable: true, source: 'file', reason: 'file' },
              liveModels: ['gpt-6.1-sol'],
              activeOAuth: null,
            },
          },
        ],
      })
    },
  })

  const scope = createScope({ runtimeAgentId: 'codex', runtimeAgentModel: '' })
  const { document, root } = await mountElement(React.createElement(AgentPanel, {
    t,
    scope,
    value: scope.getSnapshot().value,
    busy: false,
    setBusy: () => {},
    error: '',
    setError: () => {},
    notice: '',
    setNotice: () => {},
    active: true,
  }))
  try {
    assert.equal(document.querySelector('.omx-agent-status'), null)
    assert.equal(/已安装\s*\d+\s*\/\s*已知\s*\d+/.test(document.body.textContent), false)
    assert.equal(document.body.textContent.includes('已知'), false)

    const codexCard = [...document.querySelectorAll('.omx-agent-card')].find((node) => node.textContent.includes('Codex CLI'))
    await click(codexCard)
    assert.ok(document.body.textContent.includes('未取得模型，请重新扫描'))
    assert.equal(document.querySelector('#omx-agent-model-codex')?.disabled, true)

    await click(byText(document, '扫描'))
    assert.ok(calls.some((call) => call.path === '/omnimux/agents?models=cached&refresh=1'))
    assert.equal(document.querySelector('.omx-agent-status'), null)
    assert.equal(document.body.textContent.includes('未取得模型，请重新扫描'), false)
    const select = document.querySelector('#omx-agent-model-codex')
    assert.equal(select?.disabled, false)
    assert.deepEqual([...select.querySelectorAll('option')].map((option) => option.value), ['', 'gpt-6.2-sol', 'gpt-6.2-astra'])
  } finally {
    await act(async () => { root.unmount() })
  }
})
