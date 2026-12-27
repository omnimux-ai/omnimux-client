import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInThisContext } from 'node:vm'
import { Context } from '@deepseek-ai/cordis'
import * as esbuild from 'esbuild'
import { JSDOM } from 'jsdom'
import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import { bindBotConversationPresentation } from './conversation-presentation.js'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '../../../..')
const require = createRequire(import.meta.url)

async function compileBundle() {
  const result = await esbuild.build({
    absWorkingDir: here,
    stdin: {
      contents: `
        export { MemoryPanel } from './MemoryPanel.jsx'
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
    plugins: [dshPrimitivesForTest()],
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    nodePaths: [join(repoRoot, 'node_modules'), join(here, '../../node_modules')],
    logLevel: 'silent',
  })
  return result.outputFiles[0].text
}

const BUNDLE_CODE = await compileBundle()

function makeTranslator(dict) {
  return (key, params = {}) => {
    let text = dict[key] ?? key
    for (const [k, v] of Object.entries(params)) text = text.replaceAll(`{${k}}`, String(v))
    return text
  }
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
  dom.window.innerWidth = 1280
  dom.window.innerHeight = 900
  dom.window.matchMedia = () => ({ matches: false, media: '', addEventListener() {}, removeEventListener() {} })
  dom.window.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  dom.window.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 0)
  dom.window.cancelAnimationFrame = id => clearTimeout(id)

  for (const key of [
    'window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent',
    'CustomEvent', 'getComputedStyle', 'DOMParser', 'MutationObserver', 'ResizeObserver',
    'requestAnimationFrame', 'cancelAnimationFrame', 'navigator',
  ]) {
    setGlobal(key, dom.window[key])
  }
  setGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  const mod = { exports: {} }
  runInThisContext(`(function(require, module, exports) {\n${BUNDLE_CODE}\n})`)(require, mod, mod.exports)
  const ui = mod.exports
  const React = require('react')
  const { act } = React
  const { createRoot } = require('react-dom/client')
  const container = dom.window.document.getElementById('root')
  const root = createRoot(container)

  t.after(async () => {
    await act(async () => {
      root.unmount()
      await new Promise(r => setTimeout(r, 10))
    })
    for (const [key, desc] of prevGlobals) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else delete globalThis[key]
    }
    dom.window.close()
  })

  const flush = async () => {
    await act(async () => {
      await new Promise(r => setTimeout(r, 20))
    })
  }
  return { dom, doc: dom.window.document, ui, React, act, root, container, t: makeTranslator(ui.zh), flush }
}

test('MemoryPanel Settings loads auxiliary model APIs, hides local CLIs, saves, clears, and preserves on partial config responses', async t => {
  const h = mountDom(t)
  const configCalls = []
  let catalogReads = 0
  let storedAux = null

  const makeView = () => ({
    botId: 'bot-lead',
    keys: { own: 'bot:bot-lead', team: 'team' },
    places: [{ kind: 'bot', key: 'bot:bot-lead', name: '主编' }],
    entries: [],
    sizes: { own: 0, team: 0 },
    limits: { bot: 8000, group: 12000, team: 4000 },
    memoryAutoRecall: true,
    auxiliaryModel: storedAux,
    summary: null,
    fresh: true,
    summarizing: false,
    tidy: {},
    error: null,
  })

  const botsClient = {
    readMemoryView: async () => makeView(),
    readCatalogs: async () => {
      catalogReads += 1
      return {
        models: [
          {
            ref: 'openai/gpt-4.1-mini',
            id: 'gpt-4.1-mini',
            provider: 'openai',
            providerName: 'OpenAI',
            name: 'GPT-4.1 mini',
            isLocalCli: false,
            selectable: true,
          },
          {
            ref: 'deepseek/deepseek-chat',
            id: 'deepseek-chat',
            provider: 'deepseek',
            providerName: 'DeepSeek',
            name: 'DeepSeek Chat',
            isLocalCli: false,
            selectable: true,
          },
          {
            ref: 'local-claude-code/sonnet',
            id: 'sonnet',
            provider: 'local-claude-code',
            providerName: 'Claude Code',
            name: 'Claude Sonnet CLI',
            isLocalCli: true,
            localInstalled: true,
            selectable: true,
          },
        ],
      }
    },
    setMemoryConfig: async (patch) => {
      configCalls.push(patch)
      if (Object.hasOwn(patch, 'auxiliaryModel')) {
        storedAux = patch.auxiliaryModel
        return { ok: true, memoryAutoRecall: true, memoryLimits: { bot: 8000, group: 12000, team: 4000 }, auxiliaryModel: storedAux }
      }
      // Simulate a partial response omitting auxiliaryModel to ensure syncedConfig does not mask it with undefined
      return { ok: true, memoryAutoRecall: patch.autoRecall !== false, memoryLimits: { bot: 8000, group: 12000, team: 4000 } }
    },
  }

  await h.act(async () => {
    h.root.render(h.React.createElement(h.ui.MemoryPanel, {
      owner: { botId: 'bot-lead', name: '主编' },
      botsClient,
      t: h.t,
    }))
  })
  await h.flush()

  const settingsTab = [...h.container.querySelectorAll('[role="tab"]')].find(el => el.textContent.includes(h.ui.zh.memViewSettings))
  assert.ok(settingsTab)
  await h.act(async () => { settingsTab.click() })
  await h.flush()

  assert.equal(catalogReads, 1)
  const trigger = h.container.querySelector(`button[aria-label="${h.ui.zh.memAuxModelTitle}"]`)
  assert.ok(trigger)
  assert.match(trigger.textContent, new RegExp(h.ui.zh.memAuxModelUseBot))
  assert.equal(h.container.textContent.includes('·'), false)

  // Open dropdown: cloud APIs visible, local CLI hidden
  await h.act(async () => { trigger.click() })
  await h.flush()
  const bodyText = h.doc.body.textContent
  assert.ok(bodyText.includes('GPT-4.1 mini'))
  assert.ok(bodyText.includes('DeepSeek Chat'))
  assert.equal(bodyText.includes('Claude Sonnet CLI'), false)
  assert.equal(bodyText.includes('·'), false)

  // Select GPT-4.1 mini -> posts { auxiliaryModel: 'openai/gpt-4.1-mini' }
  const pickMini = [...h.doc.body.querySelectorAll('[role="option"], [role="menuitem"], button')]
    .find(el => el.textContent.includes('GPT-4.1 mini') && el !== trigger)
  assert.ok(pickMini)
  await h.act(async () => { pickMini.click() })
  await h.flush()
  assert.deepEqual(configCalls.at(0), { auxiliaryModel: 'openai/gpt-4.1-mini' })
  assert.match(trigger.textContent, /GPT-4\.1 mini/)

  // Toggling autoRecall with a partial server response omitting auxiliaryModel preserves the selection
  const autoRecallSwitch = h.container.querySelector('button[role="switch"]')
  assert.ok(autoRecallSwitch)
  await h.act(async () => { autoRecallSwitch.click() })
  await h.flush()
  assert.match(trigger.textContent, /GPT-4\.1 mini/)

  // Selecting default option clears auxiliaryModel to null
  await h.act(async () => { trigger.click() })
  await h.flush()
  const pickDefault = [...h.doc.body.querySelectorAll('[role="option"], [role="menuitem"], button')]
    .find(el => el.textContent.includes(h.ui.zh.memAuxModelUseBot) && el !== trigger)
  assert.ok(pickDefault)
  await h.act(async () => { pickDefault.click() })
  await h.flush()
  assert.deepEqual(configCalls.at(-1), { auxiliaryModel: null })
  assert.match(trigger.textContent, new RegExp(h.ui.zh.memAuxModelUseBot))
})

test('Cordis ctx.inject scope keeps non-enumerable services when wired explicitly (never object spread)', async () => {
  const observable = (value) => {
    const listeners = new Set()
    return {
      getSnapshot: () => value,
      subscribe(listener) {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
    }
  }
  const client = observable({ bots: [{ id: 'bot-1', sessionId: 'foreground', segments: [], tasks: [] }], ownedSessionIds: ['foreground'] })
  const mounted = observable('foreground')
  const list = observable({ phase: 'ready', ids: [], byId: {}, projectionsBySession: {} })
  const boundSession = { sessionId: 'foreground' }
  const uiSession = { adapter: { current: observable(undefined) } }
  const definitions = new Map()
  const activations = []
  const root = new Context()
  let spreadLostSidebar
  let seenUiSession

  root.provide('uiConversation', {
    views: {
      register(definition) {
        definitions.set(definition.target, definition)
        return () => definitions.delete(definition.target)
      },
    },
    binding: targetBinding => ({ activate: target => activations.push({ targetBinding, target }) }),
  })
  root.provide('sessions', { list, binding: id => (id === 'foreground' ? boundSession : undefined) })
  root.provide('sidebarRight', { mounted })
  root.provide('uiSession', uiSession)

  const fiber = root.plugin({
    name: 'test-presentation-wiring',
    apply(ctx) {
      ctx.inject(['uiConversation', 'sessions', 'sidebarRight'], (scope) => {
        spreadLostSidebar = ({ ...scope }).sidebarRight
        seenUiSession = scope.get?.('uiSession') ?? ctx.get?.('uiSession')
        const dispose = bindBotConversationPresentation(client, {
          uiConversation: scope.uiConversation,
          sessions: scope.sessions,
          sidebarRight: scope.sidebarRight,
          uiSession: seenUiSession,
        })
        scope.effect(() => dispose)
      })
    },
  })
  await fiber
  assert.equal(spreadLostSidebar, undefined, 'Cordis Proxy drops injected services under object spread')
  assert.equal(seenUiSession, uiSession)
  assert.deepEqual(activations.map(entry => entry.targetBinding), [boundSession])
  await fiber.dispose()

  const entrySource = readFileSync(new URL('./index.js', import.meta.url), 'utf8')
  const start = entrySource.indexOf('bindBotConversationPresentation(client, {')
  assert.ok(start !== -1, 'expected bindBotConversationPresentation wiring in client/index.js')
  const end = entrySource.indexOf('})', start)
  const block = entrySource.slice(start, end)
  assert.equal(block.includes('...scope'), false, 'client/index.js must not spread Cordis scope')
  for (const key of ['uiConversation:', 'sessions:', 'sidebarRight:']) {
    assert.ok(block.includes(key), `expected explicit ${key} wiring`)
  }
})
