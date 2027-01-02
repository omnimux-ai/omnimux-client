import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRequire } from 'node:module'
import { parseByokPut } from '../../byok/store.js'
import { en, zh } from '../locales.js'
import * as autoRecovery from './auto-recovery.js'
import * as classify from './classify.js'
import * as quotaFailure from '../quota-failure.js'
import * as textKeyProviders from '../text-key-providers.js'

const dshUiKit = {
  Button: React.forwardRef(function StubButton({ variant: _variant, size: _size, children, ...rest }, ref) {
    return React.createElement('button', { type: 'button', ref, ...rest }, children)
  }),
}

function wrapTurnError(data) {
  return {
    key: `turn-error:${data.turn}:${data.seq}`,
    kind: 'turn-error',
    anchorSeq: data.seq,
    location: { kind: 'turn', turn: { turn: data.turn } },
    data: { kind: 'turn-error', ...data },
  }
}

const reqFromHere = createRequire(import.meta.url)
const ReactDomPkg = reqFromHere('react-dom')
const here = dirname(fileURLToPath(import.meta.url))
const t = (key, params) => {
  let text = zh[key] || key
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replace(`{${k}}`, String(v))
    }
  }
  return text
}

function loadJsxModule(relPath, extraMocks = {}) {
  const filePath = join(here, relPath)
  const source = readFileSync(filePath, 'utf8')
  const compiled = transformSync(source, {
    format: 'cjs',
    loader: 'jsx',
    jsx: 'automatic',
    target: 'node22',
    sourcefile: filePath,
  })
  const mocks = {
    react: React,
    'react/jsx-runtime': reqFromHere('react/jsx-runtime'),
    'react-dom': ReactDomPkg,
    'dsh-ui-kit': dshUiKit,
    './classify.js': classify,
    './auto-recovery.js': autoRecovery,
    '../quota-failure.js': quotaFailure,
    '../text-key-providers.js': textKeyProviders,
    ...extraMocks,
  }
  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id in mocks) return mocks[id]
    throw new Error(`Unexpected import ${id} in ${relPath}`)
  }
  new Function('module', 'exports', 'require', compiled.code)(mod, mod.exports, customRequire)
  return mod.exports
}

const { InlineByokKeyForm } = loadJsxModule('InlineByokKeyForm.jsx')
const { MoreModelsPopover } = loadJsxModule('MoreModelsPopover.jsx')
const { TurnFailureRecoveryCard } = loadJsxModule('TurnFailureRecoveryCard.jsx', {
  './InlineByokKeyForm.jsx': { InlineByokKeyForm },
  './MoreModelsPopover.jsx': { MoreModelsPopover },
})
const { FailedSendRecoveryBar } = loadJsxModule('FailedSendRecoveryBar.jsx')

let dom = null
let root = null
let prevGlobals = null
let createRootFn = null

async function mountJsdom() {
  dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1:8080/',
  })
  prevGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    navigatorDesc: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  if (!createRootFn) {
    createRootFn = (await import('react-dom/client')).createRoot
  }
  root = createRootFn(dom.window.document.getElementById('root'))
}

afterEach(async () => {
  if (root) {
    await act(async () => { root.unmount() })
    root = null
  }
  if (dom) {
    dom.window.close()
    dom = null
  }
  if (prevGlobals) {
    globalThis.window = prevGlobals.window
    globalThis.document = prevGlobals.document
    if (prevGlobals.navigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevGlobals.navigatorDesc)
    }
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevGlobals.IS_REACT_ACT_ENVIRONMENT
    prevGlobals = null
  }
})

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe('failure-recovery locales', () => {
  it('keeps zh/en parity and zero middle dots', () => {
    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('failureRecovery.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('failureRecovery.')).sort()
    assert.deepEqual(enKeys, zhKeys)
    assert.ok(zhKeys.length >= 40)
    for (const key of zhKeys) {
      assert.equal(zh[key].includes('·'), false, `zh ${key} contains middle dot`)
      assert.equal(en[key].includes('·'), false, `en ${key} contains middle dot`)
    }
  })
})

describe('InlineByokKeyForm', () => {
  it('loads revision, saves key via PUT, clears plaintext immediately, and invokes onSaved', async () => {
    await mountJsdom()
    const calls = []
    let savedProvider = null
    const fetcher = async (path, init) => {
      calls.push({ path, method: init?.method || 'GET', body: init?.body ? JSON.parse(init.body) : null })
      if (!init || init.method === 'GET') {
        return {
          ok: true,
          json: async () => ({
            revision: 7,
            providers: [{
              provider: 'anthropic',
              endpoint: 'https://api.anthropic.com',
              models: { text: 'claude-sonnet-4-5' },
              capabilities: ['image', 'video'],
            }],
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({ saved: true, revision: 8 }),
      }
    }

    await act(async () => {
      root.render(React.createElement(InlineByokKeyForm, {
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        t,
        fetcher,
        onSaved: (p) => { savedProvider = p },
        onCancel: () => {},
      }))
    })
    await flush()

    const keyInput = dom.window.document.getElementById('omx-fr-byok-key')
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    await act(async () => {
      const tracker = keyInput._valueTracker
      setter.call(keyInput, 'sk-test-secret-value')
      if (tracker) tracker.setValue('')
      keyInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })

    const saveBtn = [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent === zh['failureRecovery.byokSaveRetry'])
    assert.ok(saveBtn)
    await act(async () => { saveBtn.click() })
    await flush()

    assert.equal(savedProvider, 'anthropic', dom.window.document.querySelector('[role="alert"]')?.textContent || 'no alert')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].method, 'PUT')
    assert.equal(calls[1].body.expectedRevision, 7)
    assert.equal(calls[1].body.apiKey, 'sk-test-secret-value')
    assert.equal(calls[1].body.capabilities, undefined)
    // Verify against real Host parseByokPut validation so multi-capability providers never hit HTTP 400.
    const parsed = parseByokPut(calls[1].body)
    assert.deepEqual(parsed.models, { text: 'claude-sonnet-4-5' })
    assert.deepEqual(parsed.capabilities, ['text'])
    assert.equal(keyInput.value, '')
  })
})

describe('TurnFailureRecoveryCard', () => {
  it('collapses historical turns and expands latest rate-limit turn with alternate model switching', async () => {
    await mountJsdom()
    const selectCalls = []
    const retryCalls = []
    const dirSnapshot = {
      groups: [
        {
          id: 'omnimux',
          name: 'Official',
          models: [
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
            { id: 'gpt-5.2', name: 'GPT-5.2' },
          ],
        },
      ],
    }
    const directory = {
      load: async () => {},
      select: async (sel) => { selectCalls.push(sel); return { ok: true } },
      store: {
        subscribe: () => () => {},
        getSnapshot: () => dirSnapshot,
      },
    }

    const fetcher = async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        failure: {
          code: 'RATE_LIMIT',
          channelType: 'official',
          provider: 'omnimux',
          model: 'gemini-2.5-pro',
          status: 429,
          durationMs: 1200,
        },
      }),
    })

    const inspected = []
    // Historical turn wrapped as real DSH ChatNode stays collapsed
    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 10, turn: 1, step: 2, message: 'timeout', code: 'TIMEOUT' }),
        sessionId: 's-1',
        useChat: (sel) => sel({ order: ['n1', 'n2'], nodes: new Map([['n1', { turn: 1 }], ['n2', { turn: 3 }]]) }),
        useProjection: () => null,
        t,
        fetcher,
        inspectRequest: (turn, step) => inspected.push({ turn, step }),
      }))
    })
    await flush()
    assert.ok(dom.window.document.querySelector('[data-omx-fr-hist]'))
    assert.equal(dom.window.document.querySelector('[data-omx-fr-card]'), null)

    // Latest wrapped rate-limit turn shows alternate model buttons, inspectRequest, and switches + retries
    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 30, turn: 3, step: 1, message: 'rate limit', code: 'RATE_LIMIT' }),
        sessionId: 's-1',
        useChat: (sel) => sel({ order: ['n1', 'n2'], nodes: new Map([['n1', { turn: 1 }], ['n2', { turn: 3 }]]) }),
        useProjection: () => 30,
        t,
        fetcher,
        inspectRequest: (turn, step) => inspected.push({ turn, step }),
        getModelDirectories: () => ({ directoryFor: () => directory }),
        retryTurn: async (sid, seq) => { retryCalls.push({ sid, seq }); return { ok: true } },
      }))
    })
    await flush()

    assert.ok(dom.window.document.querySelector('[data-omx-fr-card]'))
    // Expand diagnostics and verify inspectRequest button uses unwrapped node.data turn & step
    const detailsBtn = [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent === zh['failureRecovery.requestDetails'])
    await act(async () => { detailsBtn.click() })
    const inspectBtn = [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent === zh['failureRecovery.inspectRequest'])
    assert.ok(inspectBtn, 'inspectRequest button must render for wrapped ChatNode')
    await act(async () => { inspectBtn.click() })
    assert.deepEqual(inspected, [{ turn: 3, step: 1 }])

    const altBtn = dom.window.document.querySelector('[data-omx-alt-model="omnimux/claude-sonnet-4-5"]')
    assert.ok(altBtn)
    await act(async () => { altBtn.click() })
    await flush()

    assert.deepEqual(selectCalls, [{ provider: 'omnimux', model: 'claude-sonnet-4-5' }])
    assert.deepEqual(retryCalls, [{ sid: 's-1', seq: 30 }])
  })

  it('hides duplicate primary button while InlineByokKeyForm is open and restores it on cancel', async () => {
    await mountJsdom()
    const fetcher = async (path) => {
      if (path.startsWith('/omnimux/session-failure')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            failure: {
              code: 'AUTH',
              channelType: 'byok',
              byokProvider: 'anthropic',
              provider: 'byok-anthropic',
              model: 'claude-sonnet-4-5',
              status: 401,
            },
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          revision: 3,
          providers: [{ provider: 'anthropic', endpoint: 'https://api.anthropic.com', models: { text: 'claude-sonnet-4-5' } }],
        }),
      }
    }

    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 40, turn: 4, step: 0, message: 'invalid key', code: 'AUTH' }),
        sessionId: 's-byok',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 4 }]]) }),
        useProjection: () => 40,
        t,
        fetcher,
      }))
    })
    await flush()

    const findUpdateBtn = () => [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent === zh['failureRecovery.byokAuthAction'])
    assert.ok(findUpdateBtn(), 'update key primary button must render initially')

    await act(async () => { findUpdateBtn().click() })
    await flush()

    assert.ok(dom.window.document.querySelector('[data-omx-fr-byok-form]'))
    assert.equal(findUpdateBtn(), undefined, 'duplicate update key button must hide while form is open')

    const cancelBtn = [...dom.window.document.querySelectorAll('[data-omx-fr-byok-form] button')]
      .find((btn) => btn.textContent === zh['failureRecovery.cancel'])
    assert.ok(cancelBtn)
    await act(async () => { cancelBtn.click() })
    await flush()

    assert.equal(dom.window.document.querySelector('[data-omx-fr-byok-form]'), null)
    assert.ok(findUpdateBtn(), 'update key primary button must reappear after cancel')
  })

  it('opens MoreModelsPopover in a portal, disables failed model, filters, selects, and closes on Escape', async () => {
    await mountJsdom()
    const selectCalls = []
    const retryCalls = []
    const dirSnapshot = {
      groups: [
        {
          id: 'omnimux',
          name: 'Official',
          models: [
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5' },
          ],
        },
        {
          id: 'openai-codex',
          name: 'Codex CLI',
          models: [
            { id: 'codex-default', name: 'Codex CLI' },
          ],
        },
      ],
    }
    const directory = {
      load: async () => {},
      select: async (sel) => { selectCalls.push(sel); return { ok: true } },
      store: {
        subscribe: () => () => {},
        getSnapshot: () => dirSnapshot,
      },
    }
    const fetcher = async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        failure: {
          code: 'RATE_LIMIT',
          channelType: 'official',
          provider: 'omnimux',
          model: 'gemini-2.5-pro',
          status: 429,
        },
      }),
    })

    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 50, turn: 5, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
        sessionId: 's-pop',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 5 }]]) }),
        useProjection: () => 50,
        t,
        fetcher,
        getModelDirectories: () => ({ directoryFor: () => directory }),
        retryTurn: async (sid, seq) => { retryCalls.push({ sid, seq }); return { ok: true } },
      }))
    })
    await flush()

    const moreBtn = [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent?.includes(zh['failureRecovery.moreModels']))
    assert.ok(moreBtn)
    await act(async () => { moreBtn.click() })
    await flush()

    const dialog = dom.window.document.body.querySelector('[role="dialog"]')
    assert.ok(dialog, 'popover must render in document.body portal')
    const disabledItem = [...dialog.querySelectorAll('button')].find((btn) => btn.disabled)
    assert.ok(disabledItem)
    assert.ok(disabledItem.textContent.includes(zh['failureRecovery.failedModelTag']))

    // Filter to Codex CLI
    const search = dialog.querySelector('input[type="search"]')
    const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
    await act(async () => {
      setter.call(search, 'codex')
      search.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
    })
    const filteredButtons = [...dialog.querySelectorAll('.omx-fr-popover-item')]
    assert.equal(filteredButtons.length, 1)
    assert.ok(filteredButtons[0].textContent.includes('Codex CLI'))

    // Escape closes popover
    await act(async () => {
      dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(dom.window.document.body.querySelector('[role="dialog"]'), null)

    // Reopen and select available model
    await act(async () => { moreBtn.click() })
    await flush()
    const pickBtn = [...dom.window.document.body.querySelectorAll('.omx-fr-popover-item')]
      .find((btn) => btn.textContent.includes('Codex CLI'))
    assert.ok(pickBtn)
    await act(async () => { pickBtn.click() })
    await flush()

    assert.deepEqual(selectCalls, [{ provider: 'openai-codex', model: 'codex-default' }])
    assert.deepEqual(retryCalls, [{ sid: 's-pop', seq: 50 }])
  })

  it('handles /compact success, error result, and undefined value cleanly without getting stuck', async () => {
    await mountJsdom()
    const cases = [
      { result: { ok: true, value: { result: { kind: 'success' } } }, expectRetry: 1, expectError: false },
      { result: { ok: true, value: { result: { kind: 'error', text: 'compact busy' } } }, expectRetry: 0, expectError: 'compact busy' },
      { result: { ok: true, value: undefined }, expectRetry: 0, expectError: zh['failureRecovery.compactFailed'] },
      { result: { ok: true, value: { matched: false } }, expectRetry: 0, expectError: zh['failureRecovery.compactFailed'] },
    ]
    for (const tc of cases) {
      let retries = 0
      await act(async () => {
        root.render(React.createElement(TurnFailureRecoveryCard, {
          key: String(Math.random()),
          node: wrapTurnError({ seq: 70, turn: 7, step: 0, message: 'overflow', code: 'CONTEXT_WINDOW_EXCEEDED' }),
          sessionId: 's-compact',
          useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 7 }]]) }),
          useProjection: () => 70,
          t,
          fetcher: async () => ({ ok: true, json: async () => ({ ok: true, failure: null }) }),
          runCompact: async () => tc.result,
          retryTurn: async () => { retries += 1; return { ok: true } },
        }))
      })
      await flush()
      const compactBtn = [...dom.window.document.querySelectorAll('button')]
        .find((btn) => btn.textContent === zh['failureRecovery.contextAction'])
      assert.ok(compactBtn)
      await act(async () => { compactBtn.click() })
      await flush()

      assert.equal(retries, tc.expectRetry)
      if (tc.expectError) {
        assert.equal(dom.window.document.querySelector('.omx-fr-spinner'), null)
        assert.equal(dom.window.document.querySelector('[role="alert"]')?.textContent, tc.expectError)
      }
    }
  })

  it('cancels in-flight model switch when Cancel is clicked so retryTurn never fires late', async () => {
    await mountJsdom()
    let resolveSelect
    let retryCount = 0
    const dirSnapshot = {
      groups: [
        {
          id: 'omnimux',
          name: 'Official',
          models: [
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'gpt-5.2', name: 'GPT-5.2' },
          ],
        },
      ],
    }
    const directory = {
      load: async () => {},
      select: () => new Promise((resolve) => { resolveSelect = resolve }),
      store: { subscribe: () => () => {}, getSnapshot: () => dirSnapshot },
    }
    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 80, turn: 8, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
        sessionId: 's-cancel',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 8 }]]) }),
        useProjection: () => 80,
        t,
        fetcher: async () => ({
          ok: true,
          json: async () => ({ ok: true, failure: { code: 'RATE_LIMIT', channelType: 'official', provider: 'omnimux', model: 'gemini-2.5-pro' } }),
        }),
        getModelDirectories: () => ({ directoryFor: () => directory }),
        retryTurn: async () => { retryCount += 1; return { ok: true } },
      }))
    })
    await flush()

    const altBtn = dom.window.document.querySelector('[data-omx-alt-model="omnimux/gpt-5.2"]')
    await act(async () => { altBtn.click() })
    const cancelBtn = [...dom.window.document.querySelectorAll('button')]
      .find((btn) => btn.textContent === zh['failureRecovery.cancel'])
    assert.ok(cancelBtn)
    await act(async () => { cancelBtn.click() })
    await act(async () => { resolveSelect({ ok: true }) })
    await flush()

    assert.equal(retryCount, 0)
  })

  it('shows rate-limit cooldown bar, supports pause/resume, auto-retries once on expiry, and cancels on model switch', async () => {
    await mountJsdom()
    const origSetInterval = globalThis.setInterval
    const origClearInterval = globalThis.clearInterval
    const origDateNow = Date.now
    let fakeNow = 50_000
    let timerId = 1
    const timers = new Map()
    Date.now = () => fakeNow
    globalThis.setInterval = (fn, ms) => {
      const id = timerId++
      timers.set(id, { fn, ms })
      return id
    }
    globalThis.clearInterval = (id) => { timers.delete(id) }

    const advance = async (ms) => {
      fakeNow += ms
      await act(async () => {
        for (const entry of [...timers.values()]) entry.fn()
      })
    }

    try {
      let retries = 0
      const dirSnapshot = {
        groups: [{
          id: 'omnimux',
          name: 'Official',
          models: [
            { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' },
            { id: 'gpt-5.2', name: 'GPT-5.2' },
          ],
        }],
      }
      const directory = {
        load: async () => {},
        select: async () => ({ ok: true }),
        store: { subscribe: () => () => {}, getSnapshot: () => dirSnapshot },
      }
      await act(async () => {
        root.render(React.createElement(TurnFailureRecoveryCard, {
          node: wrapTurnError({ seq: 90, turn: 9, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
          sessionId: 's-cooldown',
          useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 9 }]]) }),
          useProjection: () => 90,
          t,
          fetcher: async () => ({
            ok: true,
            json: async () => ({ ok: true, failure: { code: 'RATE_LIMIT', channelType: 'official', provider: 'omnimux', model: 'gemini-2.5-pro', status: 429, retryAfterMs: 3000 } }),
          }),
          getModelDirectories: () => ({ directoryFor: () => directory }),
          retryTurn: async () => { retries += 1; return { ok: true } },
        }))
      })
      await flush()

      const bar = dom.window.document.querySelector('[data-omx-fr-cooldown]')
      assert.ok(bar)
      assert.equal(bar.getAttribute('data-cooldown-source'), 'upstream')
      assert.equal(bar.getAttribute('data-cooldown-status'), 'running')

      const toggleBtn = dom.window.document.querySelector('[data-omx-fr-cooldown-toggle]')
      await act(async () => { toggleBtn.click() })
      assert.equal(bar.getAttribute('data-cooldown-status'), 'paused')
      await advance(5000)
      assert.equal(retries, 0)

      await act(async () => { toggleBtn.click() })
      assert.equal(bar.getAttribute('data-cooldown-status'), 'running')
      await advance(3000)
      await flush()
      assert.equal(retries, 1)

      // Switching model cancels cooldown so timer never fires late
      retries = 0
      await act(async () => {
        root.render(React.createElement(TurnFailureRecoveryCard, {
          key: 'second-turn',
          node: wrapTurnError({ seq: 91, turn: 10, step: 0, message: 'rate limit', code: 'RATE_LIMIT' }),
          sessionId: 's-cooldown-2',
          useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 10 }]]) }),
          useProjection: () => 91,
          t,
          fetcher: async () => ({
            ok: true,
            json: async () => ({ ok: true, failure: { code: 'RATE_LIMIT', channelType: 'official', provider: 'omnimux', model: 'gemini-2.5-pro', status: 429, retryAfterMs: 3000 } }),
          }),
          getModelDirectories: () => ({ directoryFor: () => directory }),
          retryTurn: async () => { retries += 1; return { ok: true } },
        }))
      })
      await flush()
      assert.ok(dom.window.document.querySelector('[data-omx-fr-cooldown]'))
      const altBtn = dom.window.document.querySelector('[data-omx-alt-model="omnimux/gpt-5.2"]')
      await act(async () => { altBtn.click() })
      await flush()
      assert.equal(retries, 1)
      await advance(10_000)
      assert.equal(retries, 1)
    } finally {
      Date.now = origDateNow
      globalThis.setInterval = origSetInterval
      globalThis.clearInterval = origClearInterval
    }
  })

  it('ignores focus before top-up, reports still-insufficient balance without looping, and resumes only after quota recovers', async () => {
    await mountJsdom()
    let ensureCalls = 0
    let ensureResult = { ok: false, reason: 'quota' }
    let openedWallet = 0
    let retries = 0
    const prevQuota = dom.window.__omnimuxQuota
    dom.window.__omnimuxQuota = {
      openWallet: () => { openedWallet += 1 },
      ensureQuota: async () => { ensureCalls += 1; return ensureResult },
    }
    try {
      await act(async () => {
        root.render(React.createElement(TurnFailureRecoveryCard, {
          node: wrapTurnError({ seq: 95, turn: 11, step: 0, message: 'insufficient quota', code: 'ACCOUNT_QUOTA' }),
          sessionId: 's-quota',
          useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 11 }]]) }),
          useProjection: () => 95,
          t,
          fetcher: async () => ({
            ok: true,
            json: async () => ({ ok: true, failure: { code: 'ACCOUNT_QUOTA', channelType: 'official', provider: 'omnimux', model: 'gemini-2.5-pro', status: 402 } }),
          }),
          retryTurn: async () => { retries += 1; return { ok: true } },
        }))
      })
      await flush()

      // Focus before clicking "去充值" must NOT probe quota
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')) })
      await flush()
      assert.equal(ensureCalls, 0)

      // Click "去充值" -> enters waiting state
      const topUpBtn = [...dom.window.document.querySelectorAll('button')]
        .find((b) => b.textContent === zh['failureRecovery.quotaAction'])
      assert.ok(topUpBtn)
      await act(async () => { topUpBtn.click() })
      assert.equal(openedWallet, 1)

      // Returning with insufficient balance shows hint and does NOT retry
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('focus')) })
      await flush()
      assert.equal(ensureCalls, 1)
      assert.equal(retries, 0)
      const hint = dom.window.document.querySelector('[data-omx-fr-quota-hint="still-insufficient"]')
      assert.ok(hint)
      assert.equal(hint.textContent, zh['failureRecovery.quotaStillInsufficient'])

      // Manual "复检并重试" checks quota first before resuming
      ensureResult = { ok: true }
      const recheckBtn = [...dom.window.document.querySelectorAll('button')]
        .find((b) => b.textContent === zh['failureRecovery.recheckRetry'])
      assert.ok(recheckBtn)
      await act(async () => { recheckBtn.click() })
      await flush()
      assert.equal(ensureCalls, 2)
      assert.equal(retries, 1)
    } finally {
      if (prevQuota === undefined) delete dom.window.__omnimuxQuota
      else dom.window.__omnimuxQuota = prevQuota
    }
  })
})

describe('FailedSendRecoveryBar', () => {
  it('renders on promptError, invokes retry and focus actions, dismisses current error, and re-shows on a new error', async () => {
    await mountJsdom()
    let submitted = 0
    let focused = 0
    const err1 = { op: 'send', error: { code: 'TRANSPORT', message: 'offline' } }
    const err2 = { op: 'send', error: { code: 'session/writer-held', message: 'busy' } }

    const renderWith = (promptError) => act(async () => {
      root.render(React.createElement(FailedSendRecoveryBar, {
        sessionId: 's-1',
        useSession: (sel) => sel({ promptError }),
        useInput: (sel) => sel({ phase: 'plain' }),
        inputActions: { submit: () => { submitted += 1 } },
        t,
        focusComposer: () => { focused += 1 },
      }))
    })

    await renderWith(err1)
    assert.ok(dom.window.document.querySelector('[data-omx-fr-send-bar]'))

    const buttons = [...dom.window.document.querySelectorAll('button')]
    await act(async () => { buttons[0].click() })
    await act(async () => { buttons[1].click() })
    assert.equal(submitted, 1)
    assert.equal(focused, 1)

    await act(async () => { buttons[2].click() })
    assert.equal(dom.window.document.querySelector('[data-omx-fr-send-bar]'), null)

    await renderWith(err2)
    const bar = dom.window.document.querySelector('[data-omx-fr-send-bar]')
    assert.ok(bar)
    assert.ok(bar.textContent.includes('草稿已完整保留'))
  })
})

describe('TurnFailureRecoveryCard channel-aware classification (F-02)', () => {
  it('renders BYOK model_not_found copy without official rate-limit text or cooldown, and opens model picker', async () => {
    await mountJsdom()
    const dirSnapshot = {
      groups: [
        {
          id: 'byok-openai',
          name: 'OpenAI (BYOK)',
          models: [
            { id: 'gpt-6.1-sol', name: 'gpt-6.1-sol' },
            { id: 'gpt-6.2-sol', name: 'gpt-6.2-sol' },
          ],
        },
      ],
    }
    const directory = {
      load: async () => {},
      select: async () => ({ ok: true }),
      store: { subscribe: () => () => {}, getSnapshot: () => dirSnapshot },
    }
    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 101, turn: 1, step: 0, code: 'SERVER', message: '503 model_not_found: gpt-6.1-sol' }),
        sessionId: 's-byok-mnf',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 1 }]]) }),
        useProjection: () => 101,
        t,
        fetcher: async () => ({
          ok: true,
          json: async () => ({
            ok: true,
            failure: {
              code: 'UNKNOWN_MODEL',
              channelType: 'byok',
              byokProvider: 'openai',
              provider: 'byok-openai',
              model: 'gpt-6.1-sol',
              status: 503,
            },
          }),
        }),
        getModelDirectories: () => ({ directoryFor: () => directory }),
      }))
    })
    await flush()

    const card = dom.window.document.querySelector('[data-omx-fr-card]')
    assert.ok(card)
    assert.equal(card.getAttribute('data-omx-fr-category'), 'model_not_found')
    assert.equal(dom.window.document.querySelector('[data-omx-fr-cooldown]'), null)
    assert.equal(card.textContent.includes('官方通道请求排队过多'), false)
    assert.equal(card.textContent.includes('当前模型暂时限流'), false)
    assert.ok(card.textContent.includes(zh['failureRecovery.modelNotFoundTitle']))
    assert.ok(card.textContent.includes('gpt-6.1-sol'))
    assert.equal(card.textContent.includes('·'), false)

    const switchBtn = [...card.querySelectorAll('button')]
      .find((b) => b.textContent === zh['failureRecovery.switchModelAction'])
    assert.ok(switchBtn)
    await act(async () => { switchBtn.click() })
    await flush()
    assert.ok(dom.window.document.body.querySelector('[role="dialog"]'))
  })

  it('uses BYOK copy on genuine 429 rate_limit and avoids rate-limit copy on CHANNEL_UNAVAILABLE', async () => {
    await mountJsdom()
    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        node: wrapTurnError({ seq: 102, turn: 1, step: 0, code: 'RATE_LIMIT', message: '429 rate limited' }),
        sessionId: 's-byok-rl',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 1 }]]) }),
        useProjection: () => 102,
        t,
        fetcher: async () => ({
          ok: true,
          json: async () => ({
            ok: true,
            failure: { code: 'RATE_LIMIT', channelType: 'byok', provider: 'byok-openai', model: 'gpt-6.2-sol', status: 429 },
          }),
        }),
      }))
    })
    await flush()
    const rlCard = dom.window.document.querySelector('[data-omx-fr-card]')
    assert.equal(rlCard.getAttribute('data-omx-fr-category'), 'rate_limit')
    assert.equal(rlCard.textContent.includes('官方通道请求排队过多'), false)
    assert.ok(rlCard.textContent.includes(zh['failureRecovery.rateLimitDescByok']))

    await act(async () => {
      root.render(React.createElement(TurnFailureRecoveryCard, {
        key: 'ch-unavail',
        node: wrapTurnError({ seq: 103, turn: 2, step: 0, code: 'CHANNEL_UNAVAILABLE', message: '无可用渠道' }),
        sessionId: 's-ch',
        useChat: (sel) => sel({ order: ['n1'], nodes: new Map([['n1', { turn: 2 }]]) }),
        useProjection: () => 103,
        t,
        fetcher: async () => ({
          ok: true,
          json: async () => ({
            ok: true,
            failure: { code: 'CHANNEL_UNAVAILABLE', channelType: 'byok', provider: 'byok-openai', model: 'gpt-6.2-sol', status: 503 },
          }),
        }),
      }))
    })
    await flush()
    const chCard = dom.window.document.querySelector('[data-omx-fr-card]')
    assert.equal(chCard.getAttribute('data-omx-fr-category'), 'channel_unavailable')
    assert.equal(dom.window.document.querySelector('[data-omx-fr-cooldown]'), null)
    assert.equal(chCard.textContent.includes('官方通道请求排队过多'), false)
    assert.ok(chCard.textContent.includes(zh['failureRecovery.channelUnavailableTitle']))
  })
})
