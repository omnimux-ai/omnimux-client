import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from '../locales.js'
import * as rewindStoreMod from './store.js'

const reqFromHere = createRequire(import.meta.url)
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

const dshUiKit = {
  Button: React.forwardRef(function StubButton({ variant: _v, size: _s, loading, disabled, children, ...rest }, ref) {
    return React.createElement('button', { type: 'button', ref, disabled: Boolean(disabled || loading), ...rest }, children)
  }),
  IconButton: React.forwardRef(function StubIconButton({ variant: _v, size: _s, children, ...rest }, ref) {
    return React.createElement('button', { type: 'button', ref, ...rest }, children)
  }),
  Badge: function StubBadge({ variant: _v, size: _s, children, ...rest }) {
    return React.createElement('span', rest, children)
  },
  Switch: function StubSwitch({ size: _s, checked, onChange, disabled, ...rest }) {
    return React.createElement('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': String(Boolean(checked)),
      disabled: Boolean(disabled),
      onClick: () => { if (!disabled) onChange?.(!checked) },
      ...rest,
    })
  },
  ModalDialog: function StubModal({ open, title, footer, children, className }) {
    if (!open) return null
    return React.createElement('div', { role: 'dialog', className },
      React.createElement('h2', null, title),
      children,
      footer,
    )
  },
}

function loadJsxModule(relPath) {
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
    'dsh-ui-kit': dshUiKit,
    './store.js': rewindStoreMod,
  }
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', compiled.code)(mod, mod.exports, (id) => {
    if (id in mocks) return mocks[id]
    throw new Error(`Unexpected import ${id} in ${relPath}`)
  })
  return mod.exports
}

const { RewindActionButton } = loadJsxModule('RewindActionButton.jsx')
const { RewindConfirmDialog } = loadJsxModule('RewindConfirmDialog.jsx')

let dom = null
let root = null
let prevGlobals = null

async function renderEl(element) {
  if (!dom) {
    dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'http://127.0.0.1/',
    })
    prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT,
    }
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const { createRoot } = reqFromHere('react-dom/client')
    root = createRoot(dom.window.document.getElementById('root'))
  }
  await act(async () => {
    root.render(element)
  })
  return dom.window.document.getElementById('root')
}

async function flushMicrotasks() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10))
  })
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
    Object.assign(globalThis, prevGlobals)
    prevGlobals = null
  }
})

describe('session rewind locales', () => {
  it('maintains zh/en parity and zero middle dots', () => {
    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('rewind.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('rewind.')).sort()
    assert.ok(zhKeys.length >= 20)
    assert.deepEqual(zhKeys, enKeys)
    for (const key of zhKeys) {
      assert.equal(zh[key].includes('·'), false, `zh ${key} contains middle dot`)
      assert.equal(en[key].includes('·'), false, `en ${key} contains middle dot`)
    }
  })
})

describe('rewind store and navigation helper', () => {
  it('tracks open/close requests and queues prefill + canvas override on navigation', () => {
    const store = rewindStoreMod.createRewindStore()
    let calls = 0
    const off = store.subscribe(() => { calls += 1 })
    store.open({ sessionId: 's1', messageId: 'm1' })
    assert.deepEqual(store.getSnapshot().request, { sessionId: 's1', messageId: 'm1' })
    store.close()
    assert.equal(store.getSnapshot().request, null)
    assert.equal(calls, 2)
    off()

    const saved = new Map()
    const prefilled = []
    const opened = []
    rewindStoreMod.navigateToRewoundSession({
      childSessionId: 'child-1',
      returnedText: 'edited text',
      inheritedWorkspaceId: 'ws_demo',
      openSession: (id) => opened.push(id),
      storage: { setItem: (k, v) => saved.set(k, v) },
      sessionPrefill: { queueSessionPrefill: (req) => prefilled.push(req) },
    })
    assert.equal(saved.get(`${rewindStoreMod.SESSION_CANVAS_OVERRIDE_PREFIX}child-1`), 'ws_demo')
    assert.equal(prefilled.length, 1)
    assert.equal(prefilled[0].targetSessionId, 'child-1')
    assert.equal(prefilled[0].prompt, 'edited text')
    assert.deepEqual(opened, ['child-1'])
  })
})

describe('RewindActionButton', () => {
  it('hides on subagent/side/missing messageId and opens store on click', async () => {
    const store = rewindStoreMod.createRewindStore()
    const container1 = await renderEl(React.createElement(RewindActionButton, {
      sessionId: 's1',
      messageId: 'm1',
      useSession: (sel) => sel({ origin: 'subagent' }),
      t,
      store,
    }))
    assert.equal(container1.querySelector('[data-omx-rewind-action]'), null)

    const container2 = await renderEl(React.createElement(RewindActionButton, {
      sessionId: 's1',
      messageId: 'm1',
      useSession: (sel) => sel({ origin: null }),
      t,
      store,
    }))
    const btn = container2.querySelector('[data-omx-rewind-action]')
    assert.ok(btn)
    await act(async () => { btn.click() })
    assert.deepEqual(store.getSnapshot().request, { sessionId: 's1', messageId: 'm1' })
  })
})

describe('RewindConfirmDialog', () => {
  it('loads changed artifacts, toggles rollback switch, and handles execute with partial failures cleanly', async () => {
    const store = rewindStoreMod.createRewindStore()
    store.open({ sessionId: 's1', messageId: 'm2' })
    const opened = []
    const executeBodies = []

    const fetchImpl = async (url, init) => {
      if (url.startsWith('/omnimux/session-rewind/preview')) {
        return {
          ok: true,
          async json() {
            return {
              ok: true,
              sessionId: 's1',
              messageId: 'm2',
              mode: 'fork',
              isRunning: true,
              messagePreview: 'change shot 2',
              attachmentCount: 1,
              discardedMessageCount: 2,
              hasCheckpoint: true,
              changedArtifactCount: 2,
              artifacts: [
                { kind: 'workflow-canvas', id: 'ws_1', title: 'Canvas A', available: true, changed: true, fromVersion: 14, toVersion: 11, nodeDelta: 3 },
                { kind: 'clip-project', id: 'clip_1', title: 'Cut B', available: true, changed: true, fromRevision: 6, toRevision: 4 },
              ],
            }
          },
        }
      }
      executeBodies.push(JSON.parse(init.body))
      return {
        ok: true,
        async json() {
          return {
            ok: true,
            childSessionId: 's1-child',
            returnedText: 'change shot 2',
            inheritedWorkspaceId: 'ws_1',
            failedArtifacts: [{ kind: 'clip-project', id: 'clip_1', title: 'Cut B', reason: 'locked' }],
          }
        },
      }
    }

    const container = await renderEl(React.createElement(RewindConfirmDialog, {
      request: store.getSnapshot().request,
      t,
      openSession: (id) => opened.push(id),
      store,
      fetchImpl,
    }))
    await flushMicrotasks()

    const confirmBtn = container.querySelector('[data-omx-rewind-confirm]')
    assert.equal(confirmBtn.textContent, zh['rewind.confirmWithArtifacts'])
    assert.ok(container.textContent.includes(zh['rewind.runningWarning']))
    assert.ok(container.textContent.includes('Canvas A'))
    assert.ok(container.textContent.includes('Cut B'))

    const sw = container.querySelector('[data-omx-rewind-switch]')
    await act(async () => { sw.click() })
    assert.equal(confirmBtn.textContent, zh['rewind.confirmChatOnly'])
    await act(async () => { sw.click() })
    assert.equal(confirmBtn.textContent, zh['rewind.confirmWithArtifacts'])

    await act(async () => { confirmBtn.click() })
    await flushMicrotasks()

    assert.equal(executeBodies.length, 1)
    assert.equal(executeBodies[0].restoreArtifacts, true)
    assert.deepEqual(executeBodies[0].artifactIds, ['ws_1', 'clip_1'])
    assert.ok(container.querySelector('[data-omx-rewind-partial]'))
    assert.equal(opened.length, 0)

    const contBtn = container.querySelector('[data-omx-rewind-continue]')
    await act(async () => { contBtn.click() })
    assert.deepEqual(opened, ['s1-child'])
    assert.equal(store.getSnapshot().request, null)
  })

  it('disables rollback toggle when no snapshot exists', async () => {
    const store = rewindStoreMod.createRewindStore()
    store.open({ sessionId: 's1', messageId: 'm1' })
    const container = await renderEl(React.createElement(RewindConfirmDialog, {
      request: store.getSnapshot().request,
      t,
      store,
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return {
            ok: true,
            mode: 'fresh-start',
            isRunning: false,
            messagePreview: 'first prompt',
            attachmentCount: 0,
            discardedMessageCount: 1,
            hasCheckpoint: false,
            changedArtifactCount: 0,
            artifacts: [],
          }
        },
      }),
    }))
    await flushMicrotasks()
    const sw = container.querySelector('[data-omx-rewind-switch]')
    assert.equal(sw.disabled, true)
    assert.equal(sw.getAttribute('aria-checked'), 'false')
    assert.ok(container.textContent.includes(zh['rewind.rollbackHintMissing']))
    assert.equal(container.querySelector('[data-omx-rewind-confirm]').textContent, zh['rewind.confirmChatOnly'])
  })
})
