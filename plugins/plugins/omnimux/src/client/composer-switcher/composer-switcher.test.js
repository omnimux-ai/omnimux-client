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
    external: ['react', 'react/jsx-runtime', 'react/jsx-dev-runtime', 'react-dom', 'react-dom/client'],
  })
  const mod = { exports: {} }
  const code = result.outputFiles[0].text
  const run = new Function('require', 'module', 'exports', code)
  run(req, mod, mod.exports)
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
