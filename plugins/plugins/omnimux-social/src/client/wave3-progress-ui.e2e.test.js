import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))

const PRIMITIVES_STUB_SOURCE = `
import React from 'react'
const h = React.createElement
export const Tooltip = ({ children }) => children
export const Input = (props) => h('input', props)
export const Modal = ({ open, title, description, children, footer }) => (
  open ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer) : null
)
export const Menu = ({ open, items = [], onSelect, anchor, children }) => h(
  'div',
  null,
  anchor,
  children,
  open ? h('div', { role: 'menu' }, items.map((item) => h('button', {
    key: item.id,
    type: 'button',
    role: 'menuitem',
    onClick: () => onSelect?.(item.id),
  }, item.label))) : null,
)
`

const STAGE_BUNDLE = (await build({
  absWorkingDir: here,
  stdin: {
    contents: `
      import React from 'react'
      import * as ReactDOMClient from 'react-dom/client'
      import { SocialStage } from './SocialStage.jsx'
      import { zh, en } from './locales.js'
      window.__OMX_SOCIAL_W3_TEST = { React, ReactDOMClient, SocialStage, zh, en }
    `,
    resolveDir: here,
    loader: 'jsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'primitives-stub',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
          path: 'primitives-stub',
          namespace: 'primitives-stub',
        }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'primitives-stub' }, () => ({
          contents: PRIMITIVES_STUB_SOURCE,
          loader: 'jsx',
          resolveDir: here,
        }))
      },
    },
  ],
  logLevel: 'warning',
})).outputFiles[0].text

function createTestDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
    url: 'http://127.0.0.1/',
    runScripts: 'dangerously',
  })
  dom.window.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
  dom.window.cancelAnimationFrame = (id) => clearTimeout(id)
  dom.window.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.MessageChannel = class {
    port1 = { onmessage: null }
    port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
  }
  return dom
}

describe('Wave 3 UI E2E: SSE ActivityCenterPopover, polling fallback, RuntimeEnvTab timeout/diagnostics & RiskGuardTab presets', () => {
  it('streams SSE events into ActivityCenterPopover, copies redacted diagnostics, changes upload timeout, and switches risk presets', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let currentPreset = 'balanced'
      let currentTimeoutSec = 600
      let clearCalls = 0
      let diagCalls = 0
      let publishRecordsFetchCount = 0
      let copiedText = ''

      Object.defineProperty(dom.window, 'isSecureContext', { value: true, configurable: true })
      Object.defineProperty(dom.window.navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            copiedText = String(text)
          },
        },
        configurable: true,
      })

      dom.window.fetch = async (url, init = {}) => {
        const target = String(url)
        const body = init.body ? JSON.parse(init.body) : {}
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = {
            ok: true,
            activePreset: currentPreset,
            presets: [
              { id: 'conservative', activeQuota: { maxWritesPerHour: 4, maxWritesPerDay: 12 } },
              { id: 'balanced', activeQuota: { maxWritesPerHour: 8, maxWritesPerDay: 24 } },
              { id: 'high_volume', activeQuota: { maxWritesPerHour: 15, maxWritesPerDay: 50 } },
            ],
            accounts: [],
            activeBreakers: [],
            activeLocks: [],
            auditLog: [],
            summary: {},
          }
        } else if (target.includes('/risk/preset')) {
          currentPreset = body.preset || currentPreset
          payload = { ok: true, activePreset: currentPreset }
        } else if (target.includes('/overview')) {
          payload = {
            driver: 'pibrowse',
            sidecar: { running: true },
            platform: { prebuiltSupported: true },
            agent: { installed: true },
            core: { installed: true },
            config: {
              residentSessions: true,
              sessionIdleSeconds: 1800,
              maxLiveProfiles: 4,
              publishUploadTimeoutSeconds: currentTimeoutSec,
            },
          }
        } else if (target.includes('/runtime/paths')) {
          if (body.publishUploadTimeoutSeconds) currentTimeoutSec = body.publishUploadTimeoutSeconds
          payload = { ok: true, config: { publishUploadTimeoutSeconds: currentTimeoutSec } }
        } else if (target.includes('/runtime/diagnostics')) {
          diagCalls += 1
          payload = {
            ok: true,
            diagnostics: {
              generatedAt: '2026-12-13T13:20:00.000Z',
              sidecar: { running: true, lastError: 'ok <local-path>' },
              config: { publishUploadTimeoutSeconds: currentTimeoutSec },
              risk: { activePreset: currentPreset },
            },
          }
        } else if (target.includes('/progress/clear')) {
          clearCalls += 1
          payload = {
            ok: true,
            clearedCount: 1,
            tasks: [{ id: 'pub_live', kind: 'publish', label: '@demo - Live Upload', status: 'running', percent: 72 }],
          }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          publishRecordsFetchCount += 1
          payload = { ok: true, records: [{ id: 'rec_active', status: 'submitting', tasks: [{ id: 'tk_1', status: 'submitting' }] }] }
        } else if (target.includes('/proxies') || target.includes('/profiles') || target.includes('/blocklists') || target.includes('/extensions')) {
          payload = { ok: true, profiles: [], proxies: [], blocklists: [], extensions: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      assert.equal(instances.length, 1)
      assert.ok(instances[0].url.startsWith('/omnimux/social/progress/stream?clientId='))

      await React.act(async () => {
        instances[0].emit('snapshot', {
          tasks: [{ id: 'pub_done', kind: 'publish', label: '@demo - Done Post', status: 'completed', percent: 100 }],
        })
        instances[0].emit('task_update', {
          task: { id: 'pub_live', kind: 'publish', label: '@demo - Live Upload', status: 'running', percent: 72 },
        })
      })

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-popover="true"]')))
      assert.ok(mount.querySelector('[data-activity-transport="sse"]'))
      assert.ok(mount.querySelector('[data-activity-task-id="pub_live"]'))
      assert.ok(mount.querySelector('[data-activity-task-id="pub_done"]'))

      await React.act(async () => {
        mount.querySelector('[data-activity-clear="true"]').click()
      })
      assert.equal(clearCalls, 1)
      assert.equal(mount.querySelector('[data-activity-task-id="pub_done"]'), null)
      assert.ok(mount.querySelector('[data-activity-task-id="pub_live"]'))

      // Open EnvSettingsDrawer -> change upload timeout + copy redacted diagnostics
      const doc = dom.window.document
      const envBtn = mount.querySelector('[data-open-env-settings="true"]')
      assert.ok(envBtn)
      await React.act(async () => { envBtn.click() })
      const timeoutTrigger = doc.querySelector(`button[aria-label="${dictZh.envUploadTimeoutLabel}"]`)
      assert.ok(timeoutTrigger)
      await React.act(async () => { timeoutTrigger.click() })
      const opt20m = [...doc.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.includes('20'))
      assert.ok(opt20m)
      await React.act(async () => { opt20m.click() })
      assert.equal(currentTimeoutSec, 1200)

      await React.act(async () => { doc.querySelector('[data-runtime-copy-diag="true"]').click() })
      assert.equal(diagCalls, 1)
      assert.ok(copiedText.includes('"publishUploadTimeoutSeconds": 1200'))
      assert.equal(copiedText.includes(['', 'Users', ''].join('/')), false)

      const closeDrawerBtn = doc.querySelector('[role="dialog"] button[aria-label="关闭"], [role="dialog"] button[aria-label="Close drawer"]')
      if (closeDrawerBtn) {
        await React.act(async () => { closeDrawerBtn.click() })
      }

      // Verify outside mousedown closes popover, then reopen and verify SSE error -> polling -> SSE open transition
      await React.act(async () => {
        doc.dispatchEvent(new dom.window.MouseEvent('mousedown', { bubbles: true }))
      })
      assert.equal(mount.querySelector('[data-activity-popover="true"]'), null)
      await React.act(async () => { mount.querySelector('[data-activity-trigger="true"]').click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-popover="true"]')))
      await React.act(async () => { instances[0].emit('error') })
      assert.ok(mount.querySelector('[data-activity-transport="polling"]'))
      await React.act(async () => { instances[0].emit('open') })
      assert.ok(mount.querySelector('[data-activity-transport="sse"]'))
      await React.act(async () => { mount.querySelector('[data-activity-trigger="true"]').click() })

      // Switch to 账号矩阵 -> 风控详情 -> apply high_volume preset
      const tabs = [...mount.querySelectorAll('[role="tab"]')]
      const accountsTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabAccounts))
      await React.act(async () => { accountsTabBtn.click() })
      const riskTabBtn = [...mount.querySelectorAll('[role="tab"]')].find((btn) => btn.textContent.includes(dictZh.accountsSubRisk))
      await React.act(async () => { riskTabBtn.click() })
      assert.ok(mount.querySelector('[data-risk-presets="true"]'))
      assert.ok(mount.querySelector('[data-risk-preset="balanced"][data-active="true"]'))
      await React.act(async () => { mount.querySelector('[data-risk-preset-btn="high_volume"]').click() })
      assert.equal(currentPreset, 'high_volume')
      await t.waitFor(() => assert.ok(mount.querySelector('[data-risk-preset="high_volume"][data-active="true"]')))

      // Snapshot transition from active -> terminal (e.g. post-drain recovery) must refresh /publish/records
      const beforeRecoveryFetches = publishRecordsFetchCount
      await React.act(async () => {
        instances[0].emit('task_update', {
          task: { id: 'pub_drain_repro', kind: 'publish', label: '@demo - Drain Repro', status: 'running', percent: 45 },
        })
      })
      await React.act(async () => {
        instances[0].emit('snapshot', {
          tasks: [{ id: 'pub_drain_repro', kind: 'publish', label: '@demo - Drain Repro', status: 'completed', percent: 100 }],
        })
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount > beforeRecoveryFetches))

      React.act(() => { root.unmount() })
      assert.equal(instances[0].closed, true)
    } finally {
      dom.window.close()
    }
  })

  it('falls back to lightweight /progress/tasks polling when EventSource is unavailable', async (t) => {
    const dom = createTestDom()
    dom.window.EventSource = undefined

    try {
      let progressTasksFetchCount = 0
      let mockTasks = []
      const intervalCallbacks = []
      const origSetInterval = dom.window.setInterval
      const origClearInterval = dom.window.clearInterval
      dom.window.setInterval = (fn, ms, ...args) => {
        const entry = { fn, ms, cleared: false }
        intervalCallbacks.push(entry)
        return origSetInterval.call(dom.window, fn, ms, ...args)
      }
      dom.window.clearInterval = (id) => origClearInterval.call(dom.window, id)

      dom.window.fetch = async (url) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/progress/tasks')) {
          progressTasksFetchCount += 1
          payload = { ok: true, tasks: mockTasks }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })
      await t.waitFor(() => assert.ok(progressTasksFetchCount >= 1))
      assert.ok(intervalCallbacks.some((c) => c.ms === 8000), 'fallback mode must keep idle discovery polling active')

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-popover="true"]')))
      assert.ok(mount.querySelector('[data-activity-transport="polling"]'))
      assert.ok(mount.querySelector('[data-activity-empty="true"]'))

      // Simulate backend task started externally while UI was idle -> idle fallback poll discovers it
      mockTasks = [{ id: 'ana_1', kind: 'analytics', label: '@fallback (tiktok)', status: 'running', percent: 40 }]
      const idleCb = intervalCallbacks.find((c) => c.ms === 8000)?.fn
      await React.act(async () => { await idleCb?.() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-task-id="ana_1"]')))

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('refreshes /publish/records when a coalesced terminal task first appears in a recovery snapshot without looping', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let publishRecordsFetchCount = 0
      dom.window.fetch = async (url) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          publishRecordsFetchCount += 1
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount >= 1))

      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: [] })
      })

      const beforeCoalescedFetches = publishRecordsFetchCount
      const coalescedSnapshot = {
        tasks: [
          {
            id: 'pub_coalesced',
            kind: 'publish',
            label: '@demo - Coalesced Complete',
            status: 'completed',
            percent: 100,
            updatedAt: '2026-12-13T14:25:00.000Z',
          },
        ],
      }

      await React.act(async () => {
        instances[0].emit('snapshot', coalescedSnapshot)
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount > beforeCoalescedFetches))

      const afterRecovery = publishRecordsFetchCount
      await React.act(async () => {
        instances[0].emit('snapshot', coalescedSnapshot)
      })
      await new Promise((resolve) => setTimeout(resolve, 180))
      assert.equal(publishRecordsFetchCount, afterRecovery)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('refreshes Publish via terminalSeq across saturated 50-task snapshots and bounds client dedupe map across 500 completions', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let publishRecordsFetchCount = 0
      dom.window.fetch = async (url) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          publishRecordsFetchCount += 1
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount >= 1))

      // 1) Saturated 50-task list: overflow terminal task increments terminalSeq without changing the 50 tasks
      const activeTasks50 = Array.from({ length: 50 }, (_, i) => ({
        id: `sat_${i}`,
        kind: 'publish',
        label: `@demo - Active ${i}`,
        status: 'running',
        percent: 50,
        updatedAt: `2026-12-13T14:00:${String(i).padStart(2, '0')}.000Z`,
      }))
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: activeTasks50, terminalSeq: 0 })
      })
      const beforeOverflowRefresh = publishRecordsFetchCount
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: activeTasks50, terminalSeq: 1 })
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount > beforeOverflowRefresh))

      // Repeating terminalSeq=1 must be idempotent
      const afterOverflowRefresh = publishRecordsFetchCount
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: activeTasks50, terminalSeq: 1 })
      })
      await new Promise((resolve) => setTimeout(resolve, 160))
      assert.equal(publishRecordsFetchCount, afterOverflowRefresh)

      // 2) Uninterrupted 500 terminal task_update frames must stay bounded <= 50 in seenTerminalTasksRef
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: [], terminalSeq: 1 })
      })
      let maxSeenMapSize = 0
      const origMapSet = dom.window.Map.prototype.set
      dom.window.Map.prototype.set = function wrappedSet(k, v) {
        const res = origMapSet.call(this, k, v)
        if (typeof v === 'string' && v.startsWith('completed|') && this.size > maxSeenMapSize) {
          maxSeenMapSize = this.size
        }
        return res
      }
      try {
        for (let batch = 0; batch < 10; batch += 1) {
          await React.act(async () => {
            for (let k = 0; k < 50; k += 1) {
              const i = batch * 50 + k
              instances[0].emit('task_update', {
                terminalSeq: i + 2,
                task: {
                  id: `bulk_${i}`,
                  kind: 'publish',
                  label: `@demo - Bulk ${i}`,
                  status: 'completed',
                  percent: 100,
                  updatedAt: `2026-12-13T15:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
                },
              })
            }
          })
        }
      } finally {
        dom.window.Map.prototype.set = origMapSet
      }
      assert.ok(maxSeenMapSize > 0 && maxSeenMapSize <= 50, `seenTerminalTasks map must stay <= 50, got ${maxSeenMapSize}`)

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-popover="true"]')))
      assert.equal(mount.querySelectorAll('[data-activity-task-id]').length, 50)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('refreshes Publish when Clear Completed consumes a newer terminalSeq before recovery snapshot arrives', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let publishRecordsFetchCount = 0
      dom.window.fetch = async (url) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/progress/clear')) {
          payload = { ok: true, clearedCount: 2, tasks: [], terminalSeq: 2, hubEpoch: 'ep_1' }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          publishRecordsFetchCount += 1
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })
      await React.act(async () => {
        instances[0].emit('snapshot', {
          terminalSeq: 1,
          hubEpoch: 'ep_1',
          tasks: [
            {
              id: 'pub_old',
              kind: 'publish',
              label: '@demo - Older Done',
              status: 'completed',
              percent: 100,
              updatedAt: '2026-12-13T14:40:00.000Z',
            },
          ],
        })
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount >= 2))

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-activity-task-id="pub_old"]')))

      const beforeClearFetches = publishRecordsFetchCount
      // Click Clear Completed while a new completion has incremented terminalSeq=2 before recovery snapshot arrives
      await React.act(async () => {
        mount.querySelector('[data-activity-clear="true"]').click()
      })
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: [], terminalSeq: 2, hubEpoch: 'ep_1' })
      })
      await t.waitFor(() => assert.ok(publishRecordsFetchCount > beforeClearFetches))

      // Repeating recovery snapshot at terminalSeq=2 must stay idempotent
      const afterClearRefresh = publishRecordsFetchCount
      await React.act(async () => {
        instances[0].emit('snapshot', { tasks: [], terminalSeq: 2, hubEpoch: 'ep_1' })
      })
      await new Promise((resolve) => setTimeout(resolve, 160))
      assert.equal(publishRecordsFetchCount, afterClearRefresh)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('discards delayed out-of-order /progress/tasks fallback responses so completed tasks never revert to running', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let resolvePollStarted
      const pollStarted = new Promise((resolve) => {
        resolvePollStarted = resolve
      })
      let releaseStalePoll
      const stalePollGate = new Promise((resolve) => {
        releaseStalePoll = resolve
      })
      let progressPollCalls = 0

      dom.window.fetch = async (url) => {
        const target = String(url)
        if (target.includes('/progress/tasks')) {
          progressPollCalls += 1
          if (progressPollCalls === 1) {
            resolvePollStarted()
            const staleBody = await stalePollGate
            return { ok: true, status: 200, text: async () => JSON.stringify(staleBody) }
          }
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, tasks: [], terminalSeq: 3, hubEpoch: 'ep_race' }) }
        }
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      // Switch to polling mode so /progress/tasks starts in-flight and holds at terminalSeq=2
      await React.act(async () => {
        instances[0].emit('error')
      })
      await pollStarted

      // Meanwhile SSE recovers and delivers terminalSeq=3 marking pub_race completed
      await React.act(async () => {
        instances[0].emit('open')
        instances[0].emit('snapshot', {
          hubEpoch: 'ep_race',
          terminalSeq: 3,
          tasks: [
            {
              id: 'pub_race',
              kind: 'publish',
              label: '@demo - Race Task',
              status: 'completed',
              percent: 100,
              updatedAt: '2026-12-13T14:55:00.000Z',
            },
          ],
        })
      })

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      const raceRowBefore = await t.waitFor(() => {
        const el = mount.querySelector('[data-activity-task-id="pub_race"]')
        assert.ok(el)
        assert.ok(el.textContent.includes(dictZh.activityStatusDone))
        return el
      })
      assert.ok(raceRowBefore)

      // Now release the delayed in-flight HTTP response at stale terminalSeq=2 with status='running'
      await React.act(async () => {
        releaseStalePoll({
          ok: true,
          hubEpoch: 'ep_race',
          terminalSeq: 2,
          tasks: [
            {
              id: 'pub_race',
              kind: 'publish',
              label: '@demo - Race Task',
              status: 'running',
              percent: 40,
              updatedAt: '2026-12-13T14:54:00.000Z',
            },
          ],
        })
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 25))
      })

      const raceRowAfter = mount.querySelector('[data-activity-task-id="pub_race"]')
      assert.ok(raceRowAfter)
      assert.ok(raceRowAfter.textContent.includes(dictZh.activityStatusDone))
      assert.equal(raceRowAfter.textContent.includes(dictZh.activityStatusRunning), false)
      assert.equal(raceRowAfter.textContent.includes('40%'), false)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('rejects overtaken delayed responses from a prior hub epoch even when polling began before any SSE frame', async (t) => {
    const dom = createTestDom()
    const instances = []
    class MockEventSource {
      constructor(url, opts) {
        this.url = url
        this.opts = opts
        this.listeners = new Map()
        this.closed = false
        instances.push(this)
      }
      addEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        list.push(fn)
        this.listeners.set(type, list)
      }
      removeEventListener(type, fn) {
        const list = this.listeners.get(type) || []
        this.listeners.set(type, list.filter((item) => item !== fn))
      }
      emit(type, data) {
        const event = data !== undefined ? { data: JSON.stringify(data) } : {}
        for (const fn of this.listeners.get(type) || []) fn(event)
      }
      close() {
        this.closed = true
      }
    }
    dom.window.EventSource = MockEventSource

    try {
      let resolvePollStarted
      const pollStarted = new Promise((resolve) => {
        resolvePollStarted = resolve
      })
      let releaseHubAPoll
      const hubAPollGate = new Promise((resolve) => {
        releaseHubAPoll = resolve
      })
      let progressPollCalls = 0

      dom.window.fetch = async (url) => {
        const target = String(url)
        if (target.includes('/progress/tasks')) {
          progressPollCalls += 1
          if (progressPollCalls === 1) {
            resolvePollStarted()
            const body = await hubAPollGate
            return { ok: true, status: 200, text: async () => JSON.stringify(body) }
          }
          return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, tasks: [], hubEpoch: 'hub_b', progressSeq: 1, terminalSeq: 1 }) }
        }
        let payload = { ok: true }
        if (target.includes('/risk/overview')) {
          payload = { ok: true, activePreset: 'balanced', presets: [], accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }
        } else if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: false }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [], groups: [] }
        } else if (target.includes('/publish/records')) {
          payload = { ok: true, records: [] }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W3_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      // Enter polling BEFORE any SSE snapshot is emitted (lastHubEpochRef === null)
      await React.act(async () => {
        instances[0].emit('error')
      })
      await pollStarted

      // Now hub_b connects via SSE and marks pub_cross completed
      await React.act(async () => {
        instances[0].emit('open')
        instances[0].emit('snapshot', {
          hubEpoch: 'hub_b',
          progressSeq: 1,
          terminalSeq: 1,
          tasks: [
            {
              id: 'pub_cross',
              kind: 'publish',
              label: '@demo - Cross Epoch',
              status: 'completed',
              percent: 100,
              updatedAt: '2026-12-13T15:02:00.000Z',
            },
          ],
        })
      })

      await React.act(async () => {
        mount.querySelector('[data-activity-trigger="true"]').click()
      })
      await t.waitFor(() => {
        const el = mount.querySelector('[data-activity-task-id="pub_cross"]')
        assert.ok(el)
        assert.ok(el.textContent.includes(dictZh.activityStatusDone))
      })

      // Release delayed hub_a response even with higher numeric counters than hub_b
      await React.act(async () => {
        releaseHubAPoll({
          ok: true,
          hubEpoch: 'hub_a',
          progressSeq: 9,
          terminalSeq: 9,
          tasks: [
            {
              id: 'pub_cross',
              kind: 'publish',
              label: '@demo - Cross Epoch',
              status: 'running',
              percent: 40,
              updatedAt: '2026-12-13T15:01:00.000Z',
            },
          ],
        })
        await Promise.resolve()
        await new Promise((resolve) => setTimeout(resolve, 25))
      })

      const rowAfter = mount.querySelector('[data-activity-task-id="pub_cross"]')
      assert.ok(rowAfter)
      assert.ok(rowAfter.textContent.includes(dictZh.activityStatusDone))
      assert.equal(rowAfter.textContent.includes(dictZh.activityStatusRunning), false)
      assert.equal(rowAfter.textContent.includes('40%'), false)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })
})
