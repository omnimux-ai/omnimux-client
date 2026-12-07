import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from './locales.js'
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
]) {
  if (dom.window[key]) {
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
  }
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const primitives = new Proxy({
  __esModule: true,
  Tooltip: ({ children }) => children,
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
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
  ),
}, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadClientModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    loader: { '.css': 'empty' },
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(
    mod,
    mod.exports,
    (id) => (id === '@deepseek-ai/dsh-client-ui-primitives' ? primitives : require(id)),
  )
  return mod.exports
}

const { AddAccountModal } = loadClientModule('./AddAccountModal.jsx')
const { AccountInspectorDrawer } = loadClientModule('./AccountInspectorDrawer.jsx')
const { AccountsMatrixTab } = loadClientModule('./AccountsMatrixTab.jsx')
const { formatProxyOptionLabel } = loadClientModule('./platforms.js')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('Client login completion polling, proxy label formatting & 1:1 env UI', () => {
  it('survives 1..4 transient polling errors during settling and auto-closes modal once completed; exits settling cleanly on terminal 5th/404 failure and raises toast above Modal', { timeout: 15_000 }, async () => {
    const toastBlock = STYLES.match(/\.omnimux-social-toast\s*\{[^}]*\}/)?.[0] || ''
    const toastZMatch = toastBlock.match(/z-index:\s*(\d+)/)
    assert.ok(toastZMatch && Number(toastZMatch[1]) > 1000, `toast z-index must exceed Modal mask 1000, got ${toastBlock}`)

    // Property 1: 1..4 transient HTTP errors in settling recover and complete cleanly
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 4 }), async (transientFailures) => {
      const prevFetch = globalThis.fetch
      let pollCount = 0
      globalThis.fetch = async (rawUrl) => {
        const url = String(rawUrl)
        if (url.endsWith('/accounts/login/start')) {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              session: { id: 'ls_retry', platform: 'tiktok', profileId: 'prof_uuid_hidden', status: 'waiting' },
            }),
          }
        }
        if (url.includes('/accounts/login/ls_retry')) {
          pollCount += 1
          if (pollCount === 1) {
            return {
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                ok: true,
                session: { id: 'ls_retry', platform: 'tiktok', profileId: 'prof_uuid_hidden', status: 'settling' },
              }),
            }
          }
          if (pollCount <= 1 + transientFailures) {
            return {
              ok: false,
              status: 500,
              text: async () => JSON.stringify({ ok: false, error: 'secret-redaction-guard', message: 'Transient 500 error' }),
            }
          }
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              session: {
                id: 'ls_retry',
                platform: 'tiktok',
                profileId: 'prof_uuid_hidden',
                status: 'completed',
                account: { id: 'acc_new', platform: 'tiktok', handle: '@recovered_creator' },
              },
            }),
          }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }

      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      let completedCount = 0
      const notifyCalls = []

      function Wrapper() {
        const [open, setOpen] = React.useState(true)
        return h(AddAccountModal, {
          open,
          onClose: () => setOpen(false),
          onSubmit: () => {},
          onLoggedIn: () => {
            completedCount += 1
            setOpen(false)
          },
          onNotify: (msg, isErr) => notifyCalls.push({ msg, isErr }),
          proxies: [{ id: 'px1', name: '203.0.113.10:12324', host: '203.0.113.10', port: 12324 }],
          t: tZh,
          submitting: false,
          loginPollIntervalMs: 5,
        })
      }

      try {
        act(() => { root.render(h(Wrapper)) })
        await flushUi()

        const startBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
        assert.ok(startBtn)
        await act(async () => { startBtn.click() })
        for (let i = 0; i < 40 && document.querySelector('[role="dialog"]'); i += 1) {
          await act(async () => { await new Promise((r) => setTimeout(r, 12)) })
        }

        assert.equal(document.querySelector('[role="dialog"]'), null, 'AddAccountModal must auto-close after transient recovery + completion')
        assert.equal(completedCount, 1)
        assert.equal(notifyCalls.length, 0)
      } finally {
        globalThis.fetch = prevFetch
        act(() => { root.unmount() })
        host.remove()
      }
    }), { seed: 777, numRuns: 4 })

    // Property 2: Terminal 5th failure transitions out of settling into error with inline notice & re-enabled Start button
    const prevFetch = globalThis.fetch
    let failCount = 0
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/accounts/login/start')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            session: { id: 'ls_fail', platform: 'tiktok', profileId: '01a250b7-raw-uuid', status: 'settling' },
          }),
        }
      }
      if (url.includes('/accounts/login/ls_fail')) {
        failCount += 1
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ ok: false, error: 'internal', message: 'Persist check failed persistently' }),
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const errorsNotified = []
    try {
      act(() => {
        root.render(h(AddAccountModal, {
          open: true,
          onClose: () => {},
          onSubmit: () => {},
          onLoggedIn: () => {},
          onNotify: (msg, isErr) => { if (isErr) errorsNotified.push(msg) },
          proxies: [],
          t: tZh,
          submitting: false,
          loginPollIntervalMs: 5,
        }))
      })
      await flushUi()
      const startBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
      await act(async () => { startBtn.click() })
      // Immediately verify no raw UUID & no container wording in status row during settling
      await flushUi()
      const modalTextSettling = document.querySelector('[role="dialog"]').textContent
      assert.equal(modalTextSettling.includes('01a250b7-raw-uuid'), false, 'must hide raw UUID in login status row')
      assert.equal(modalTextSettling.includes('会话写入容器中'), false)

      for (let i = 0; i < 40 && !document.querySelector('[role="dialog"] [role="alert"]'); i += 1) {
        await act(async () => { await new Promise((r) => setTimeout(r, 12)) })
      }
      assert.equal(failCount, 5)
      const dialog = document.querySelector('[role="dialog"]')
      assert.ok(dialog.querySelector('[role="alert"]')?.textContent.includes('Persist check failed persistently'))
      assert.ok(dialog.textContent.includes(zh.loginStateError))
      assert.ok([...dialog.querySelectorAll('button')].some((b) => b.textContent === zh.startLogin))
      assert.equal(errorsNotified.length, 1)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }

    // Property 3: 404 exits immediately without 5 retries & delayed out-of-order poll after reset/cancel is ignored
    const deferredPoll = Promise.withResolvers()
    let startedAfterReset = false
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/accounts/login/start')) {
        startedAfterReset = true
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            session: { id: 'ls_race', platform: 'tiktok', status: 'settling' },
          }),
        }
      }
      if (url.includes('/accounts/login/ls_race')) {
        return deferredPoll.promise
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }
    const raceHost = document.createElement('div')
    document.body.append(raceHost)
    const raceRoot = createRoot(raceHost)
    let raceLoggedIn = 0
    try {
      let setModalOpen
      function RaceWrap() {
        const [open, setOpen] = React.useState(true)
        setModalOpen = setOpen
        return h(AddAccountModal, {
          open,
          onClose: () => setOpen(false),
          onSubmit: () => {},
          onLoggedIn: () => { raceLoggedIn += 1 },
          onNotify: () => {},
          proxies: [],
          t: tZh,
          submitting: false,
          loginPollIntervalMs: 5,
        })
      }
      act(() => { raceRoot.render(h(RaceWrap)) })
      await flushUi()
      const btn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
      await act(async () => { btn.click() })
      assert.equal(startedAfterReset, true)
      await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
      // Cancel/close while ls_race GET is still pending
      await act(async () => { setModalOpen(false) })
      await flushUi()
      // Resolve stale delayed poll response with completed
      deferredPoll.resolve({
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          session: { id: 'ls_race', platform: 'tiktok', status: 'completed', account: { id: 'acc_stale', handle: '@stale' } },
        }),
      })
      await flushUi()
      assert.equal(raceLoggedIn, 0, 'stale delayed poll response after reset must never fire onLoggedIn')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { raceRoot.unmount() })
      raceHost.remove()
    }

    // Property 4: HTTP 404 exits settling immediately on 1st attempt without 5 retries
    let notFoundPolls = 0
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/accounts/login/start')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, session: { id: 'ls_404', platform: 'tiktok', status: 'settling' } }),
        }
      }
      if (url.includes('/accounts/login/ls_404')) {
        notFoundPolls += 1
        return { ok: false, status: 404, text: async () => JSON.stringify({ ok: false, error: 'not-found', message: 'Login session gone' }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }
    const nfHost = document.createElement('div')
    document.body.append(nfHost)
    const nfRoot = createRoot(nfHost)
    try {
      act(() => {
        nfRoot.render(h(AddAccountModal, {
          open: true,
          onClose: () => {},
          onSubmit: () => {},
          onLoggedIn: () => {},
          onNotify: () => {},
          proxies: [],
          t: tZh,
          submitting: false,
          loginPollIntervalMs: 5,
        }))
      })
      await flushUi()
      const btn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
      await act(async () => { btn.click() })
      for (let i = 0; i < 30 && !document.querySelector('[role="dialog"] [role="alert"]'); i += 1) {
        await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
      }
      await act(async () => { await new Promise((r) => setTimeout(r, 25)) })
      assert.equal(notFoundPolls, 1, '404 not-found must terminate polling immediately after 1st failure')
      assert.ok(document.querySelector('[role="dialog"] [role="alert"]')?.textContent.includes('Login session gone'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { nfRoot.unmount() })
      nfHost.remove()
    }
  })

  it('formats proxy labels without duplicate :port, removes container dropdowns in AddAccountModal & Drawer, and warns on delete cleanup failure', async () => {
    await fc.assert(fc.property(
      fc.record({
        host: fc.ipV4(),
        port: fc.integer({ min: 1024, max: 65535 }),
        mode: fc.constantFrom('hostPort', 'custom', 'empty'),
      }),
      ({ host, port, mode }) => {
        const proxy = {
          id: 'px',
          host,
          port,
          name: mode === 'hostPort' ? `${host}:${port}` : mode === 'custom' ? 'US-Node' : '',
        }
        const label = formatProxyOptionLabel(proxy)
        assert.equal(label.includes(`:${port}:${port}`), false, `duplicate port in "${label}"`)
        if (mode === 'hostPort' || mode === 'empty') {
          assert.equal(label, `${host}:${port}`)
        } else {
          assert.equal(label, `US-Node (${host}:${port})`)
        }
      },
    ), { seed: 777, numRuns: 24 })

    const prevFetch = globalThis.fetch
    let deleteResMode = 'failed'
    globalThis.fetch = async (rawUrl, init) => {
      const url = String(rawUrl)
      if (url.endsWith('/accounts/acc_1') && init?.method === 'DELETE') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            deleted: { id: 'acc_1' },
            profileCleanup: deleteResMode === 'failed'
              ? { profileId: 'prof_1', status: 'failed', purged: false, error: 'sidecar offline' }
              : { profileId: 'prof_1', status: 'purged', purged: true },
          }),
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const notifications = []

    try {
      // 1. AddAccountModal (login & manual tabs): NO fieldProfile dropdown & deduplicated proxy label
      act(() => {
        root.render(h(AddAccountModal, {
          open: true,
          onClose: () => {},
          onSubmit: () => {},
          onLoggedIn: () => {},
          onNotify: (msg, isErr) => notifications.push({ msg, isErr }),
          proxies: [{ id: 'px_1', name: '203.0.113.10:12324', host: '203.0.113.10', port: 12324 }],
          t: tZh,
          submitting: false,
        }))
      })
      await flushUi()
      assert.equal(document.querySelector('[aria-label="绑定指纹容器"]'), null)
      assert.equal(document.querySelector(`[aria-label="${zh.fieldProfile}"]`), null)
      const proxyTrigger = document.querySelector(`[aria-label="${zh.fieldProxy}"]`)
      await act(async () => { proxyTrigger?.click() })
      await flushUi()
      const menuItems = [...document.querySelectorAll('[role="menuitem"]')].map((m) => m.textContent)
      assert.ok(menuItems.includes('203.0.113.10:12324'))
      assert.equal(menuItems.some((m) => m.includes(':12324:12324')), false)

      // Switch to manual tab -> still no profile dropdown
      const manualTab = [...document.querySelectorAll('[role="tab"]')].find((el) => el.textContent === zh.tabManualCreate)
      await act(async () => { manualTab?.click() })
      await flushUi()
      assert.equal(document.querySelector(`[aria-label="${zh.fieldProfile}"]`), null)

      // 2. AccountInspectorDrawer: read-only 1:1 env row, conditional 初始化环境, deduplicated proxy & cleanup failure toast
      act(() => {
        root.render(h(AccountInspectorDrawer, {
          account: {
            id: 'acc_1',
            platform: 'tiktok',
            handle: '@creator_1',
            profileId: 'prof_1',
            profileName: 'tiktok-creator-1',
            profilePersona: 'macos-m1',
            proxyId: 'px_1',
            status: 'active',
            loginState: 'logged_in',
            agent_usable: true,
            consistency: { level: 'pass', score: 100, checks: [] },
          },
          proxies: [{ id: 'px_1', name: '203.0.113.10:12324', host: '203.0.113.10', port: 12324 }],
          t: tZh,
          onClose: () => {},
          onNotify: (msg, isErr) => notifications.push({ msg, isErr }),
          onChanged: async () => {},
        }))
      })
      await flushUi()
      assert.equal(document.querySelector(`[aria-label="${zh.colProfile}"]`), null, 'Drawer must NOT render cross-account profile dropdown')
      assert.ok(document.body.textContent.includes('tiktok-creator-1'))
      assert.equal(document.body.textContent.includes(zh.bindProfile), false, 'initialized account hides Init Environment button')
      assert.equal(document.body.textContent.includes(':12324:12324'), false)

      // Delete confirm shows updated cleanup warning & triggers deleteProfileCleanupWarn on cleanup.status=failed
      const delBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.deleteAccount)
      await act(async () => { delBtn.click() })
      await flushUi()
      const delDialog = document.querySelector('[role="dialog"]')
      assert.ok(delDialog.textContent.includes(zh.confirmDeleteAccountDesc))
      assert.equal(zh.confirmDeleteAccountDesc.includes('容器'), false)
      const confirmBtn = [...delDialog.querySelectorAll('button')].find((b) => b.textContent === zh.deleteAccount)
      await act(async () => { confirmBtn.click() })
      await flushUi()
      assert.ok(notifications.some((n) => n.isErr && n.msg === zh.deleteProfileCleanupWarn))

      // When profileId is missing -> shows 初始化环境 button & unassigned text
      notifications.length = 0
      deleteResMode = 'purged'
      act(() => {
        root.render(h(AccountInspectorDrawer, {
          account: {
            id: 'acc_2',
            platform: 'x',
            handle: '@uninit_x',
            profileId: null,
            status: 'active',
            loginState: 'needs_login',
            agent_usable: false,
            consistency: { level: 'warn', score: 75, checks: [] },
          },
          proxies: [],
          t: tZh,
          onClose: () => {},
          onNotify: (msg, isErr) => notifications.push({ msg, isErr }),
          onChanged: async () => {},
        }))
      })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.envStatusUnassigned))
      assert.ok([...document.querySelectorAll('button')].some((b) => b.textContent === zh.bindProfile))

      // Batch delete failure warning in AccountsMatrixTab when batch cleanup fails
      const matrixNotifications = []
      const matrixFetch = globalThis.fetch
      globalThis.fetch = async (rawUrl, init) => {
        const url = String(rawUrl)
        if (url.endsWith('/accounts/batch') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              batchAction: 'delete',
              total: 1,
              succeeded: 1,
              failed: 0,
              skipped: 0,
              results: [{ accountId: 'acc_1', status: 'ok', ok: true, profileCleanup: { profileId: 'prof_1', status: 'failed' } }],
            }),
          }
        }
        return matrixFetch(rawUrl, init)
      }
      act(() => {
        root.render(h(AccountsMatrixTab, {
          accounts: [{ id: 'acc_1', platform: 'tiktok', handle: '@c1', profileId: 'prof_1', status: 'active', loginState: 'logged_in', consistency: { level: 'pass', score: 100 } }],
          groups: ['default'],
          proxies: [],
          t: tZh,
          notify: (msg, isErr) => matrixNotifications.push({ msg, isErr }),
          reloadAll: async () => {},
        }))
      })
      await flushUi()
      await act(async () => { host.querySelector('[data-account-check="acc_1"]')?.click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-batch-action="delete"]')?.click() })
      await flushUi()
      const batchDialog = document.querySelector('[role="dialog"]')
      assert.ok(batchDialog.textContent.includes(zh.batchDeleteDesc.replace('{n}', '1')))
      assert.equal(zh.batchDeleteDesc.includes('容器'), false)
      const batchConfirmBtn = [...batchDialog.querySelectorAll('button')].find(
        (b) => b.textContent === zh.batchDeleteConfirm.replace('{n}', '1'),
      )
      assert.ok(batchConfirmBtn)
      await act(async () => { batchConfirmBtn.click() })
      await flushUi()
      assert.ok(matrixNotifications.some((n) => n.isErr && n.msg === zh.deleteProfileCleanupWarn))

      // Confirm zh & en keys still match cleanly
      assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('exits settling cleanly when cancel returns non-terminal or fails, and warns on trashed_only delete cleanup', async () => {
    const prevFetch = globalThis.fetch
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const notifications = []

    let cancelCallCount = 0
    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/accounts/login/start')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            session: { id: 'ls_cancel_settle', platform: 'tiktok', status: 'settling' },
          }),
        }
      }
      if (url.includes('/accounts/login/ls_cancel_settle/cancel')) {
        cancelCallCount += 1
        if (cancelCallCount === 1) {
          // Simulate non-terminal payload returned on cancel race
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({
              ok: true,
              session: { id: 'ls_cancel_settle', platform: 'tiktok', status: 'settling' },
            }),
          }
        }
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ ok: false, error: 'cancel-failed' }),
        }
      }
      if (url.includes('/accounts/') && init?.method === 'DELETE') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            deleted: { id: 'acc_trash', profileId: 'prof_trash' },
            profileCleanup: { profileId: 'prof_trash', status: 'trashed_only', purged: false, error: 'purge failed' },
          }),
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    try {
      act(() => {
        root.render(h(AddAccountModal, {
          open: true,
          onClose: () => {},
          onSubmit: () => {},
          onLoggedIn: () => {},
          onNotify: (msg, isErr) => notifications.push({ msg, isErr }),
          proxies: [],
          t: tZh,
          submitting: false,
          loginPollIntervalMs: 50,
        }))
      })
      await flushUi()

      // Case 1: Start enters settling, click cancelLogin -> even non-terminal response unblocks out of settling
      const startBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
      await act(async () => { startBtn.click() })
      await flushUi()
      const cancelBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.cancelLogin)
      assert.ok(cancelBtn)
      await act(async () => { cancelBtn.click() })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]').textContent.includes(zh.loginStateSettling), false)
      assert.ok([...document.querySelectorAll('[role="dialog"] button')].some((b) => b.textContent === zh.startLogin))

      // Case 2: Cancel rejects -> transitions out of settling into recoverable error
      const restartBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.startLogin)
      await act(async () => { restartBtn.click() })
      await flushUi()
      const cancelBtn2 = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.cancelLogin)
      await act(async () => { cancelBtn2.click() })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]').textContent.includes(zh.loginStateSettling), false)
      assert.ok(document.querySelector('[role="dialog"] [role="alert"]'))

      // Case 3: AccountInspectorDrawer surfaces deleteProfileCleanupWarn on trashed_only
      notifications.length = 0
      act(() => {
        root.render(h(AccountInspectorDrawer, {
          account: {
            id: 'acc_trash',
            platform: 'tiktok',
            handle: '@trash_only',
            profileId: 'prof_trash',
            status: 'active',
            loginState: 'logged_in',
            consistency: { level: 'pass', score: 100, checks: [] },
          },
          proxies: [],
          t: tZh,
          onClose: () => {},
          onNotify: (msg, isErr) => notifications.push({ msg, isErr }),
          onChanged: async () => {},
        }))
      })
      await flushUi()
      const delBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.deleteAccount)
      await act(async () => { delBtn.click() })
      await flushUi()
      const dialogs = [...document.querySelectorAll('[role="dialog"]')]
      const confirmDialog = dialogs.find((d) => d.textContent.includes(zh.confirmDeleteAccountDesc))
      const confirmDelBtn = [...confirmDialog.querySelectorAll('button')].find((b) => b.textContent === zh.deleteAccount)
      await act(async () => { confirmDelBtn.click() })
      await flushUi()
      assert.ok(notifications.some((n) => n.isErr && n.msg === zh.deleteProfileCleanupWarn))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
