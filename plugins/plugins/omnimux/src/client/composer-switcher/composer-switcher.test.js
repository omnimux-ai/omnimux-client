import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh } from '../locales.js'
import { createComposerSwitcherStore } from './store.js'

const here = dirname(fileURLToPath(import.meta.url))
const req = createRequire(import.meta.url)

const tZh = (key, params) => {
  let text = zh[key] ?? key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v))
    }
  }
  return text
}

async function loadBundledComponents() {
  const result = await esbuild.build({
    stdin: {
      contents: `
        export { ComposerSwitcherTrigger } from './ComposerSwitcherTrigger.jsx'
        export { ComposerSwitcherPopover } from './ComposerSwitcherPopover.jsx'
        export { ComposerAuthChip } from './ComposerAuthChip.jsx'
        export { EffortSlider } from './EffortSlider.jsx'
      `,
      resolveDir: here,
      loader: 'js',
    },
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client', 'dsh-ui-kit'],
  })
  const mod = { exports: {} }
  const code = result.outputFiles[0].text
  const dshStub = {
    Button: React.forwardRef(function ButtonStub(
      { children, variant: _variant, size: _size, shape: _shape, loading, staticScale: _staticScale, leadingIcon: _leadingIcon, trailingIcon: _trailingIcon, type = 'button', disabled, ...rest },
      ref,
    ) {
      return React.createElement('button', { ref, type, disabled: Boolean(disabled || loading), ...rest }, children)
    }),
  }
  const customReq = (id) => (id === 'dsh-ui-kit' ? dshStub : req(id))
  const run = new Function('require', 'module', 'exports', code)
  run(customReq, mod, mod.exports)
  return { mod: mod.exports, cleanup: () => {} }
}

function makeDirectory(initial) {
  let snap = initial
  const listeners = new Set()
  return {
    store: {
      getSnapshot: () => snap,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn) },
    },
    set(next) {
      snap = { ...snap, ...next }
      for (const fn of [...listeners]) fn()
    },
  }
}

function setupDom() {
  const dom = new JSDOM('<!doctype html><html lang="zh-CN"><body><div id="app"></div></body></html>', {
    url: 'http://localhost/',
  })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.Event = dom.window.Event
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return {
    dom,
    cleanup() {
      dom.window.close()
      delete globalThis.window
      delete globalThis.document
    },
  }
}

test('ComposerSwitcherTrigger, Popover, EffortSlider, staged switch, Codex update, and AuthChip end-to-end in jsdom', async (t) => {
  const { mod, cleanup: cleanupBundle } = await loadBundledComponents()
  t.after(cleanupBundle)
  const { dom, cleanup: cleanupDom } = setupDom()
  let root = null
  t.after(() => {
    try {
      if (root) act(() => root.unmount())
    } finally {
      cleanupDom()
    }
  })

  const selections = []
  const updates = []
  const dir = makeDirectory({
    current: { provider: 'antigravity-cli', model: 'gemini-neon', reasoningEffort: 'high' },
    groups: [
      {
        id: 'omnimux',
        name: 'OmniMux',
        models: [{ id: 'gpt-5', name: 'GPT-5' }],
      },
      {
        id: 'openai-codex',
        name: 'Codex',
        models: [
          {
            id: 'gpt-5.6-luna',
            name: 'GPT-5.6-Luna',
            reasoning: {
              defaultEffort: 'medium',
              efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }],
            },
          },
        ],
      },
      {
        id: 'antigravity-cli',
        name: 'Antigravity',
        models: [
          {
            id: 'gemini-neon',
            name: 'Gemini Neon',
            reasoning: {
              defaultEffort: 'high',
              efforts: [{ id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' }, { id: 'xhigh', name: 'Extra High' }],
            },
          },
          { id: 'gemini-carbon', name: 'Gemini Carbon' },
        ],
      },
    ],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  })

  let codexUpgraded = false
  const store = createComposerSwitcherStore({
    eventTarget: dom.window,
    fetchApi: async (url, init) => {
      if (url === '/omnimux/agents/update') {
        updates.push(JSON.parse(init.body))
        codexUpgraded = true
        return { ok: true, version: '0.177.3' }
      }
      if (url.startsWith('/omnimux/agents?')) {
        return {
          updatingIds: [],
          agents: [
            {
              id: 'codex',
              name: 'Codex CLI',
              installed: true,
              version: codexUpgraded ? '0.177.3' : '0.168.0',
              ...(codexUpgraded
                ? {}
                : {
                    cliUpdatePrompt: {
                      agentId: 'codex',
                      currentVersion: '0.168.0',
                      requiredVersion: '0.177.3',
                      lockedModels: [{ id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', minVersion: '0.177.3' }],
                    },
                  }),
              subscription: { connected: true, oauthMethods: ['browser'], cliImport: { importable: true } },
            },
            {
              id: 'antigravity',
              name: 'Antigravity CLI',
              installed: true,
              version: 'agy 1.6.4',
              auth: { state: 'signed-in' },
              authMethods: {
                binaryName: 'agy',
                version: 'v1.6.4',
                activeMethod: 'google-account',
                methods: [
                  { id: 'google-account', detected: true },
                  { id: 'gemini-enterprise', detected: false },
                  { id: 'gemini-api-key', detected: false },
                  { id: 'google-agent-platform', detected: true },
                ],
              },
            },
          ],
        }
      }
      if (url === '/omnimux/byok/config') return { providers: [] }
      return { ok: true }
    },
  })

  root = createRoot(dom.window.document.getElementById('app'))

  const select = async (sel) => {
    selections.push(sel)
    dir.set({ current: sel })
    return { ok: true, value: undefined }
  }

  await act(async () => {
    root.render(
      React.createElement(
        'div',
        { 'data-composer-seat': '' },
        React.createElement(
          'div',
          { 'data-slot': 'conversation.input.model' },
          React.createElement(mod.ComposerSwitcherTrigger, {
            available: true,
            sessionId: 'sess-active',
            directory: dir.store,
            load: () => {},
            select,
            refreshCatalog: async () => {},
            isBlank: () => false,
            t: tZh,
            store,
            popoverComponent: mod.ComposerSwitcherPopover,
          }),
        ),
        React.createElement(
          'div',
          { 'data-composer-dock': '' },
          React.createElement(mod.ComposerAuthChip, {
            directory: dir.store,
            refreshCatalog: async () => {},
            t: tZh,
            store,
          }),
        ),
      ),
    )
  })

  // Trigger must use dialog popup & avoid legacy triggerLabel class hijack
  const trigger = dom.window.document.querySelector('[data-omx-composer-switcher-trigger="true"]')
  assert.ok(trigger)
  assert.equal(trigger.getAttribute('aria-haspopup'), 'dialog')
  assert.equal(trigger.innerHTML.includes('triggerLabel'), false)
  assert.match(trigger.textContent, /Gemini Neon/)
  assert.match(trigger.textContent, /高/)

  // Open switcher popover
  await act(async () => { trigger.click() })
  const popover = dom.window.document.querySelector('[data-omx-composer-switcher-popover="true"]')
  assert.ok(popover)

  // Switch rail to Codex -> version gate bar & locked model visible, click Update unlocks
  const codexTab = popover.querySelector('[data-agent-tab="codex"]')
  await act(async () => { codexTab.click() })
  assert.ok(popover.querySelector('[data-omx-cs-update-bar="codex"]'))
  assert.match(popover.textContent, /需要 Codex CLI 0\.177\.3\+/)
  assert.ok(popover.querySelector('[data-locked-model="gpt-6.3-astra"]'))

  await act(async () => { popover.querySelector('.omx-cs-update-btn').click() })
  assert.equal(updates.length, 1)
  assert.equal(updates[0].id, 'codex')
  assert.equal(popover.querySelector('[data-omx-cs-update-bar="codex"]'), null)

  // Clicking Codex model in active (non-blank) session stages confirmation without switching immediately
  const codexModel = popover.querySelector('[data-model-option="openai-codex:gpt-5.6-luna"]')
  await act(async () => { codexModel.click() })
  assert.equal(selections.length, 0)
  assert.ok(popover.querySelector('[data-omx-cs-staged="true"]'))
  assert.match(popover.textContent, /切换到 Codex CLI GPT-5\.6-Luna/)

  // Cancel staged, switch to Antigravity model (same agent -> immediate), then adjust effort slider
  await act(async () => { popover.querySelector('.omx-cs-staged-actions button:last-child').click() })
  assert.equal(popover.querySelector('[data-omx-cs-staged="true"]'), null)
  const agyTab = popover.querySelector('[data-agent-tab="antigravity"]')
  await act(async () => { agyTab.click() })
  const slider = popover.querySelector('[role="slider"]')
  await act(async () => {
    slider.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  })
  assert.equal(selections.at(-1)?.reasoningEffort, 'xhigh')

  // Auth chip renders for Antigravity with 4 methods and zero middle dots
  const authTrigger = dom.window.document.querySelector('[data-omx-composer-auth-trigger="antigravity"]')
  assert.ok(authTrigger)
  await act(async () => { authTrigger.click() })
  const authMenu = dom.window.document.querySelector('[data-omx-composer-auth-menu="antigravity"]')
  assert.ok(authMenu)
  assert.equal(authMenu.querySelectorAll('[data-auth-method]').length, 4)
  assert.match(authMenu.textContent, /运行于：你的 agy v1\.6\.4/)
  assert.equal(authMenu.textContent.includes('·'), false)

  // Switch provider to omnimux -> auth chip hides cleanly so empty dock collapses
  await act(async () => { dir.set({ current: { provider: 'omnimux', model: 'gpt-5' } }) })
  assert.equal(dom.window.document.querySelector('[data-omx-composer-auth-chip="true"]'), null)
})

test('hook-bearing useDocumentPortal toggles safely, AuthChip honors available=false and shows errors/OAuth, EffortSlider ignores right-click, refresh avoids duplicate scan, and short viewport stays bounded', async (t) => {
  const { mod, cleanup: cleanupBundle } = await loadBundledComponents()
  t.after(cleanupBundle)
  const { dom, cleanup: cleanupDom } = setupDom()
  let root = null
  t.after(() => {
    try {
      if (root) act(() => root.unmount())
    } finally {
      cleanupDom()
    }
  })

  // Mirrors DSH createDocumentPortal: returns a component that invokes React hooks.
  function createHookPortal() {
    return function TestDocumentPortal({ children }) {
      const [layer] = React.useState(() => {
        const el = dom.window.document.createElement('div')
        el.setAttribute('data-document-portal', '')
        return el
      })
      React.useLayoutEffect(() => {
        if (!layer.isConnected) dom.window.document.body.appendChild(layer)
        return () => layer.remove()
      }, [layer])
      return req('react-dom').createPortal(children, layer)
    }
  }
  const TestPortal = createHookPortal()
  const useDocumentPortal = () => TestPortal

  const requestedUrls = []
  let loginFail = true
  const store = createComposerSwitcherStore({
    eventTarget: dom.window,
    openUrl: () => {},
    pollIntervalMs: 60_000,
    fetchApi: async (url) => {
      requestedUrls.push(url)
      if (url === '/omnimux/agents/login') {
        return loginFail ? { ok: false, error: 'login-blocked' } : { ok: true }
      }
      if (url === '/omnimux/agents/oauth/start') {
        return {
          ok: true,
          attemptId: 'att-ui',
          agentId: 'codex',
          status: 'awaiting_user',
          cancellable: true,
          notice: { url: 'https://example.test/oauth', code: 'ZX99-11', message: 'Authorize in browser' },
          pendingPrompt: { promptId: 'prompt-1', kind: 'secret', message: 'Paste code' },
        }
      }
      if (url === '/omnimux/agents/oauth/cancel') return { ok: true, cancelled: true }
      if (url.startsWith('/omnimux/agents/models?')) {
        return { ok: true, agent: { id: 'codex', name: 'Codex CLI', installed: true, version: '0.177.3', subscription: { connected: true, oauthMethods: ['browser'], cliImport: { importable: false } } } }
      }
      if (url.startsWith('/omnimux/agents?')) {
        return {
          updatingIds: [],
          agents: [
            { id: 'codex', name: 'Codex CLI', installed: true, version: '0.177.3', subscription: { connected: false, oauthMethods: ['browser'], cliImport: { importable: false } } },
            { id: 'antigravity', name: 'Antigravity CLI', installed: true, version: 'agy 1.6.4', auth: { state: 'signed-out', loginSupported: true } },
          ],
        }
      }
      if (url === '/omnimux/byok/config') return { providers: [{ provider: 'openai', configured: true }] }
      return { ok: true }
    },
  })

  const dir = makeDirectory({
    current: { provider: 'openai-codex', model: 'gpt-5.6-luna', reasoningEffort: 'low' },
    groups: [
      {
        id: 'openai-codex',
        name: 'Codex',
        models: [{
          id: 'gpt-5.6-luna',
          name: 'GPT-5.6-Luna',
          reasoning: { defaultEffort: 'low', efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] },
        }],
      },
      { id: 'antigravity-cli', name: 'Antigravity', models: [{ id: 'gemini-neon', name: 'Gemini Neon' }] },
    ],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  })

  // Short viewport with card near top so popover must flip below instead of overflowing top < 0.
  Object.defineProperty(dom.window, 'innerHeight', { value: 280, configurable: true })
  Object.defineProperty(dom.window, 'innerWidth', { value: 1024, configurable: true })
  const selections = []
  const select = async (sel) => { selections.push(sel); return { ok: true } }

  root = createRoot(dom.window.document.getElementById('app'))
  await act(async () => {
    root.render(
      React.createElement(
        'div',
        { 'data-composer-seat': '' },
        React.createElement(
          'div',
          { 'data-composer-card': '' },
          React.createElement(mod.ComposerSwitcherTrigger, {
            available: true,
            sessionId: 'sess-1',
            directory: dir.store,
            load: () => {},
            select,
            refreshCatalog: async () => {},
            isBlank: () => true,
            t: tZh,
            useDocumentPortal,
            store,
            popoverComponent: mod.ComposerSwitcherPopover,
          }),
        ),
        React.createElement(mod.ComposerAuthChip, {
          available: false,
          directory: dir.store,
          refreshCatalog: async () => {},
          t: tZh,
          useDocumentPortal,
          store,
        }),
      ),
    )
  })
  assert.equal(dom.window.document.querySelector('[data-omx-composer-auth-chip="true"]'), null)

  // Mock card rect near top of short viewport.
  const card = dom.window.document.querySelector('[data-composer-card]')
  card.getBoundingClientRect = () => ({ top: 40, bottom: 100, left: 100, right: 600, width: 500, height: 60 })

  const trigger = dom.window.document.querySelector('[data-omx-composer-switcher-trigger="true"]')
  await act(async () => { trigger.click() })
  const popover = dom.window.document.querySelector('[data-omx-composer-switcher-popover="true"]')
  assert.ok(popover)
  assert.ok(dom.window.document.querySelector('[data-document-portal]'))
  assert.equal(popover.style.top, '108px', 'short viewport near top must flip below card')
  assert.equal(popover.style.maxHeight, '160px')

  // Refreshing a local agent tab issues single-agent /models refresh without duplicate full scan.
  requestedUrls.length = 0
  await act(async () => { popover.querySelector('.omx-cs-icon-btn').click() })
  assert.equal(requestedUrls.some((u) => u.startsWith('/omnimux/agents/models?id=codex')), true)
  assert.equal(requestedUrls.some((u) => u === '/omnimux/agents?refresh=1'), false)

  // EffortSlider ignores right-click on mouse.
  const slider = popover.querySelector('[role="slider"]')
  slider.getBoundingClientRect = () => ({ left: 0, right: 200, width: 200, top: 0, bottom: 22, height: 22 })
  await act(async () => {
    const ev = new dom.window.MouseEvent('pointerdown', { button: 2, clientX: 190, bubbles: true, cancelable: true })
    Object.defineProperty(ev, 'pointerType', { value: 'mouse' })
    slider.dispatchEvent(ev)
  })
  assert.equal(selections.length, 0)

  // Toggle auth chip open/close with hook-bearing DocumentPortal, verify inline error & OAuth UI.
  await act(async () => {
    root.render(
      React.createElement(mod.ComposerAuthChip, {
        available: true,
        directory: dir.store,
        refreshCatalog: async () => {},
        t: tZh,
        useDocumentPortal,
        store,
      }),
    )
  })
  const authBtn = dom.window.document.querySelector('[data-omx-composer-auth-trigger="codex"]')
  await act(async () => { authBtn.click() })
  let authMenu = dom.window.document.querySelector('[data-omx-composer-auth-menu="codex"]')
  assert.ok(authMenu)
  assert.match(authMenu.textContent, /已配置/)

  // Close and reopen to assert zero Rules-of-Hooks crash.
  await act(async () => { authBtn.click() })
  assert.equal(dom.window.document.querySelector('[data-omx-composer-auth-menu="codex"]'), null)
  await act(async () => { authBtn.click() })
  authMenu = dom.window.document.querySelector('[data-omx-composer-auth-menu="codex"]')
  assert.ok(authMenu)

  // Trigger OAuth -> menu stays open with code + prompt + cancel controls.
  await act(async () => { authMenu.querySelector('[data-auth-method="subscription"]').click() })
  assert.ok(dom.window.document.querySelector('[data-omx-cs-auth-oauth="codex"]'))
  assert.match(dom.window.document.querySelector('[data-omx-cs-auth-oauth="codex"]').textContent, /ZX99-11/)
  assert.equal(
    dom.window.document.querySelector('[data-omx-cs-auth-oauth="codex"] input')?.getAttribute('type'),
    'password',
  )
  await act(async () => {
    const cancelBtn = dom.window.document.querySelector('[data-omx-cs-auth-oauth="codex"] .omx-cs-btn-ghost')
    cancelBtn.click()
  })
  assert.equal(dom.window.document.querySelector('[data-omx-cs-auth-oauth="codex"]'), null)

  // Switch to Antigravity and verify failed terminal login stays open with inline alert.
  await act(async () => { dir.set({ current: { provider: 'antigravity-cli', model: 'gemini-neon' } }) })
  const agyAuthBtn = dom.window.document.querySelector('[data-omx-composer-auth-trigger="antigravity"]')
  await act(async () => { agyAuthBtn.click() })
  const agyMenu = dom.window.document.querySelector('[data-omx-composer-auth-menu="antigravity"]')
  await act(async () => { agyMenu.querySelector('[data-auth-method="google-account"]').click() })
  assert.match(dom.window.document.querySelector('[data-omx-cs-auth-error="true"]').textContent, /login-blocked/)
  store.dispose()
})

test('ComposerSwitcherPopover and ComposerAuthChip open below on top-seated 1440x900 home and above at bottom', async (t) => {
  const { mod, cleanup: cleanupBundle } = await loadBundledComponents()
  t.after(cleanupBundle)
  const { dom, cleanup: cleanupDom } = setupDom()
  let root = null
  t.after(() => {
    try {
      if (root) act(() => root.unmount())
    } finally {
      cleanupDom()
    }
  })

  const store = createComposerSwitcherStore({
    eventTarget: dom.window,
    pollIntervalMs: 60_000,
    fetchApi: async (url) => {
      if (url.startsWith('/omnimux/agents?')) {
        return {
          updatingIds: [],
          agents: [
            {
              id: 'antigravity',
              name: 'Antigravity CLI',
              installed: true,
              version: 'agy 1.6.4',
              auth: { state: 'signed-in' },
              authMethods: { binaryName: 'agy', version: 'v1.6.4', activeMethod: 'google-account', methods: [{ id: 'google-account', detected: true }] },
            },
          ],
        }
      }
      return { ok: true }
    },
  })
  const dir = makeDirectory({
    current: { provider: 'antigravity-cli', model: 'gemini-neon' },
    groups: [{ id: 'antigravity-cli', name: 'Antigravity', models: [{ id: 'gemini-neon', name: 'Gemini Neon' }] }],
    failures: [],
    status: 'ready',
    pending: null,
    error: null,
  })

  dom.window.innerWidth = 1440
  dom.window.innerHeight = 900

  root = createRoot(dom.window.document.getElementById('app'))
  await act(async () => {
    root.render(
      React.createElement(
        'div',
        { 'data-omnimux-starter-host': '' },
        React.createElement(
          'div',
          { 'data-composer-seat': '' },
          React.createElement(
            'div',
            { 'data-composer-card': '' },
            React.createElement(mod.ComposerSwitcherTrigger, {
              available: true,
              sessionId: 's-top',
              directory: dir.store,
              load: () => {},
              select: async () => ({ ok: true }),
              refreshCatalog: async () => {},
              isBlank: () => true,
              t: tZh,
              store,
              popoverComponent: mod.ComposerSwitcherPopover,
            }),
            React.createElement(mod.ComposerAuthChip, {
              available: true,
              directory: dir.store,
              refreshCatalog: async () => {},
              t: tZh,
              store,
            }),
          ),
        ),
      ),
    )
  })

  const card = dom.window.document.querySelector('[data-composer-card]')
  // availAbove = 230 (>= old 220 flip threshold), which previously flipped upward and clipped title
  card.getBoundingClientRect = () => ({ top: 250, bottom: 360, left: 380, right: 1060, width: 680, height: 110 })
  const authBtn = dom.window.document.querySelector('[data-omx-composer-auth-trigger="antigravity"]')
  authBtn.getBoundingClientRect = () => ({ top: 320, bottom: 348, left: 820, right: 920, width: 100, height: 28 })

  const switcherBtn = dom.window.document.querySelector('[data-omx-composer-switcher-trigger="true"]')
  await act(async () => { switcherBtn.click() })
  const switcherPop = dom.window.document.querySelector('[data-omx-composer-switcher-popover="true"]')
  assert.equal(switcherPop.getAttribute('data-placement'), 'bottom')
  assert.equal(switcherPop.style.top, '368px')
  assert.equal(switcherPop.style.bottom, 'auto')

  await act(async () => { authBtn.click() })
  const authMenu = dom.window.document.querySelector('[data-omx-composer-auth-menu="antigravity"]')
  assert.equal(authMenu.getAttribute('data-placement'), 'bottom')
  assert.equal(authMenu.style.top, '368px')
  assert.equal(authMenu.style.bottom, 'auto')

  // Move card to bottom -> both flip upward
  card.getBoundingClientRect = () => ({ top: 760, bottom: 880, left: 380, right: 1060, width: 680, height: 120 })
  authBtn.getBoundingClientRect = () => ({ top: 840, bottom: 868, left: 820, right: 920, width: 100, height: 28 })
  await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')) })
  assert.equal(switcherPop.getAttribute('data-placement'), 'top')
  assert.equal(switcherPop.style.top, 'auto')
  assert.equal(authMenu.getAttribute('data-placement'), 'top')
  assert.equal(authMenu.style.top, 'auto')
  store.dispose()
})
