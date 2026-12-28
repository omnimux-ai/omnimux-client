import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createAccountsStore } from '../accounts/store.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { createConfigStore } from '../engine/config-store.js'
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { en, zh } from './locales.js'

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
const basePrimitives = {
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
    open ? h('div', { role: 'menu' }, items.map((item) => (item?.type === 'separator'
      ? h('hr', { key: item.id, role: 'separator' })
      : h('button', {
          key: item.id,
          type: 'button',
          role: 'menuitem',
          disabled: Boolean(item.disabled),
          'data-danger': item.danger ? 'true' : undefined,
          onClick: () => {
            if (!item.disabled) onSelect?.(item.id)
          },
        }, item.label)))) : null,
  ),
}
const primitives = new Proxy(basePrimitives, {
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

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-batch-'))
  tempDirs.push(d)
  return d
}
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Account matrix multi-select, batch environment actions & network check', () => {
  it('supports backend batch actions, proxy-deduplicated check_network, confirm guard & tool parity', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const checkedProxyCalls = []
    const launchedProfileIds = []
    const stoppedProfileIds = []
    const cleanedAccountIds = []

    const driver = {
      getRuntimeStatus: async () => ({ sidecar: { running: true } }),
      listProfiles: async () => ({
        profiles: [
          { id: 'prof_1', name: 'tt-us-01', persona_id: 'macos_15', running: true, proxy_id: 'px_ok' },
          { id: 'prof_2', name: 'x-us-02', persona_id: 'macos_15', running: false, proxy_id: 'px_ok' },
          { id: 'prof_fail', name: 'yt-fail', persona_id: 'win_11', running: false, proxy_id: 'px_bad' },
        ],
        trash: [],
        groups: [],
      }),
      listProxies: async () => ({
        proxies: [
          {
            id: 'px_ok',
            name: 'us-01',
            kind: 'socks5',
            host: '198.51.100.12',
            port: 1080,
            last_country: 'US',
            last_ip: '198.51.100.12',
            last_latency_ms: 64,
            last_ok: true,
            last_checked_at: '2026-12-07T00:00:00.000Z',
          },
          {
            id: 'px_bad',
            name: 'de-02',
            kind: 'http',
            host: '203.0.113.8',
            port: 8080,
            last_country: 'DE',
            last_ip: '203.0.113.8',
            last_ok: false,
            last_error: 'timeout',
          },
        ],
      }),
      openUrl: async ({ profileId }) => {
        if (profileId === 'prof_fail') throw new Error('container_start_failed')
        launchedProfileIds.push(profileId)
        return { ok: true, profileId, reused: false }
      },
      stopProfile: async ({ id }) => {
        stoppedProfileIds.push(id)
        return { ok: true, id, stopped: true }
      },
      readPage: async () => ({
        url: 'https://www.tiktok.com/@a1',
        text: 'creator studio',
        pages: [{ url: 'https://www.tiktok.com/@a1', text: 'creator studio' }],
      }),
      checkProxy: async ({ proxyId }) => {
        checkedProxyCalls.push(proxyId)
        if (proxyId === 'px_bad') {
          return { ok: true, action: 'check', proxyId, result: { ok: false, error: 'proxy_timeout' } }
        }
        return { ok: true, action: 'check', proxyId, result: { ok: true, ip: '198.51.100.12', country: 'US', latency_ms: 82.4 } }
      },
    }

    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      analyticsService: {
        deleteAccountData: async (id) => {
          cleanedAccountIds.push(id)
        },
      },
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
    })
    const http = createHttpHandler(dispatcher)

    const a1 = await accountsStore.create({ platform: 'tiktok', handle: '@a1', profileId: 'prof_1', proxyId: 'px_ok' })
    const a2 = await accountsStore.create({ platform: 'x', handle: '@a2', profileId: 'prof_2' }) // inherits px_ok from prof_2
    const aFail = await accountsStore.create({ platform: 'youtube', handle: '@a3', profileId: 'prof_fail', proxyId: 'px_bad' })
    const aDirect = await accountsStore.create({ platform: 'xhs', handle: '@a4' })

    const listed = await dispatcher.listAccounts()
    const rowA1 = listed.accounts.find((r) => r.id === a1.id)
    assert.equal(rowA1.resolvedProxyId, 'px_ok')
    assert.equal(rowA1.proxyLatencyMs, 64)
    assert.equal(rowA1.proxyLastOk, true)

    // Single check-network route
    const singleNet = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${a1.id}/check-network`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(singleNet.status, 200)
    assert.equal(singleNet.body.ok, true)
    assert.equal(singleNet.body.latencyMs, 82)
    assert.equal(checkedProxyCalls.length, 1)

    // Batch check_network deduplicates shared proxy px_ok across a1 & a2, skips direct aDirect, isolates px_bad error
    checkedProxyCalls.length = 0
    const batchNet = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'check_network', accountIds: [a1.id, a2.id, aFail.id, aDirect.id] },
    })
    assert.equal(batchNet.status, 200)
    assert.equal(batchNet.body.ok, false)
    assert.equal(batchNet.body.succeeded, 2)
    assert.equal(batchNet.body.failed, 1)
    assert.equal(batchNet.body.skipped, 1)
    assert.deepEqual(checkedProxyCalls.sort(), ['px_bad', 'px_ok'])
    assert.equal(batchNet.body.results.find((r) => r.accountId === a2.id)?.latencyMs, 82)
    assert.equal(batchNet.body.results.find((r) => r.accountId === aDirect.id)?.status, 'skipped')
    assert.equal(batchNet.body.results.find((r) => r.accountId === aFail.id)?.error, 'proxy_timeout')

    // Batch launch isolates failure and skips unbound
    const batchLaunch = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'launch_browser', accountIds: [a1.id, aFail.id, aDirect.id] },
    })
    assert.equal(batchLaunch.status, 200)
    assert.equal(batchLaunch.body.succeeded, 1)
    assert.equal(batchLaunch.body.failed, 1)
    assert.equal(batchLaunch.body.skipped, 1)
    assert.deepEqual(launchedProfileIds, ['prof_1'])

    // Batch stop skips non-running
    const batchStop = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'stop_browser', accountIds: [a1.id, a2.id, aDirect.id] },
    })
    assert.equal(batchStop.status, 200)
    assert.equal(batchStop.body.succeeded, 1)
    assert.equal(batchStop.body.skipped, 2)
    assert.deepEqual(stoppedProfileIds, ['prof_1'])

    // Batch probe_login (skips unbound) and check_consistency
    const batchProbe = await dispatcher.manageAccount(
      { action: 'batch', batchAction: 'probe_login', accountIds: [a1.id, aDirect.id] },
      { caller: 'ui' },
    )
    assert.equal(batchProbe.succeeded, 1)
    assert.equal(batchProbe.skipped, 1)

    const batchCons = await dispatcher.manageAccount(
      { action: 'batch', batchAction: 'check_consistency', accountIds: [a1.id, a2.id] },
      { caller: 'ui' },
    )
    assert.equal(batchCons.succeeded, 2)

    // Batch size guard > 100
    const tooManyIds = Array.from({ length: 101 }, (_, idx) => `acc_${idx}`)
    const overLimit = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'archive', accountIds: tooManyIds },
    })
    assert.equal(overLimit.status, 400)
    assert.equal(overLimit.body.error, 'invalid-input')

    // Batch archive / restore / check_consistency
    const batchArch = await dispatcher.manageAccount(
      { action: 'batch', batchAction: 'archive', accountIds: [a2.id, aDirect.id] },
      { caller: 'ui' },
    )
    assert.equal(batchArch.succeeded, 2)
    assert.equal((await accountsStore.getById(a2.id)).status, 'archived')

    const batchRest = await dispatcher.manageAccount(
      { action: 'batch', batchAction: 'restore', accountIds: [a2.id] },
      { caller: 'ui' },
    )
    assert.equal(batchRest.succeeded, 1)
    assert.equal((await accountsStore.getById(a2.id)).status, 'active')

    // Batch delete requires confirm: true -> HTTP 400 without confirm
    const unconfirmedDel = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'delete', accountIds: [aDirect.id] },
    })
    assert.equal(unconfirmedDel.status, 400)
    assert.equal(unconfirmedDel.body.error, 'confirmation-required')

    const confirmedDel = await http.dispatch({
      method: 'POST',
      url: '/omnimux/social/accounts/batch',
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: { batchAction: 'delete', accountIds: [aFail.id, aDirect.id], confirm: true },
    })
    assert.equal(confirmedDel.status, 200)
    assert.equal(confirmedDel.body.succeeded, 2)
    assert.deepEqual(cleanedAccountIds.sort(), [aDirect.id, aFail.id].sort())
    assert.equal((await accountsStore.list()).length, 2)

    // Tool registration & schema parity
    const registeredTools = new Map()
    apply({
      tools: { register: (t) => registeredTools.set(t.name, t), list: () => [...registeredTools.values()] },
      logger: { warn: () => {}, info: () => {} },
      effect: () => {},
      provide: () => {},
    }, { releaseChannel: 'development', home: dir, dshHome: join(dir, 'dsh') })
    const acctTool = registeredTools.get('social_accounts_manage')
    assert.ok(acctTool.parameters.properties.action.enum.includes('check_network'))
    assert.ok(acctTool.parameters.properties.action.enum.includes('batch'))
    assert.ok('accountIds' in acctTool.parameters.properties)
    assert.ok('batchAction' in acctTool.parameters.properties)
    const toolDirectCheck = await acctTool.execute({ action: 'check_network', accountId: 'missing_acc' })
    assert.equal(toolDirectCheck.ok, false)
    const toolUnconfirmedBatchDel = await acctTool.execute({ action: 'batch', batchAction: 'delete', accountIds: [a1.id] })
    assert.equal(toolUnconfirmedBatchDel.ok, false)
    assert.equal(toolUnconfirmedBatchDel.error, 'confirmation-required')
  })

  it('supports card & table multi-select, Shift range select, floating batch bar & inline network pills', async () => {
    const prevFetch = globalThis.fetch
    const apiCalls = []
    let accountsState = [
      {
        id: 'acc_1',
        platform: 'tiktok',
        handle: '@studio_tt',
        group: 'us-team',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'prof_1',
        profileName: 'tt-us-01',
        profilePersona: 'macos_15',
        profileRunning: true,
        resolvedProxyId: 'px_1',
        proxyId: 'px_1',
        proxyLabel: '198.51.100.12:8080 (US)',
        proxyKind: 'socks5',
        agent_usable: true,
        consistency: { level: 'pass', score: 100, checks: [] },
      },
      {
        id: 'acc_2',
        platform: 'x',
        handle: '@brand_x',
        group: 'default',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'prof_2',
        profileName: 'x-eu-02',
        profilePersona: 'win_11',
        profileRunning: false,
        resolvedProxyId: 'px_2',
        proxyId: 'px_2',
        proxyLabel: '203.0.113.8:1080 (DE)',
        proxyKind: 'http',
        agent_usable: true,
        consistency: { level: 'pass', score: 100, checks: [] },
      },
      {
        id: 'acc_3',
        platform: 'xhs',
        handle: '@draft_xhs',
        group: 'default',
        status: 'active',
        loginState: 'needs_login',
        profileId: null,
        profileName: null,
        profileRunning: false,
        proxyId: null,
        proxyLabel: null,
        agent_usable: false,
        consistency: { level: 'warn', score: 72, checks: [] },
      },
    ]

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl || '')
      const method = String(init.method || 'GET').toUpperCase()
      const parsedBody = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null
      apiCalls.push({ method, url, body: parsedBody })

      if (url.includes('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            config: { autoStartSidecar: true },
            agent: { installed: true, source: 'managed' },
            core: { installed: true, source: 'managed' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: accountsState.length, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 1 },
          }),
        }
      }
      if (url.endsWith('/accounts/batch') && method === 'POST') {
        const { batchAction, accountIds = [] } = parsedBody || {}
        if (batchAction === 'check_network') {
          const results = accountIds.map((id) => {
            if (id === 'acc_1') return { accountId: 'acc_1', proxyId: 'px_1', status: 'ok', ok: true, latencyMs: 82, exitIp: '198.51.100.12' }
            if (id === 'acc_2') return { accountId: 'acc_2', proxyId: 'px_2', status: 'failed', ok: false, error: 'proxy_timeout' }
            return { accountId: id, status: 'skipped', ok: true, reason: 'direct_connection' }
          })
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ ok: false, batchAction, total: results.length, succeeded: 1, failed: 1, skipped: 1, results }),
          }
        }
        if (batchAction === 'delete') {
          accountsState = accountsState.filter((a) => !accountIds.includes(a.id))
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            batchAction,
            total: accountIds.length,
            succeeded: accountIds.length,
            failed: 0,
            skipped: 0,
            results: accountIds.map((id) => ({ accountId: id, status: 'ok', ok: true })),
          }),
        }
      }
      if (url.endsWith('/check-network') && method === 'POST') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, accountId: 'acc_1', status: 'ok', latencyMs: 65 }),
        }
      }
      if (url.includes('/accounts') && method === 'GET') {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, groups: ['us-team', 'default'], accounts: accountsState }),
        }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [], profiles: [], proxies: [] }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // Switch to 账号矩阵 space (default entry is now 内容排期)
      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTab)
      await act(async () => { accountsTab.click() })
      await flushUi()

      // Batch bar hidden at rest
      assert.equal(host.querySelector('[data-batch-bar="true"]'), null)

      // Shift+Click range selection from acc_1 to acc_3 selects all 3
      const chk1 = host.querySelector('[data-account-check="acc_1"]')
      const chk3 = host.querySelector('[data-account-check="acc_3"]')
      assert.ok(chk1 && chk3)
      await act(async () => { chk1.click() })
      await flushUi()
      assert.equal(host.querySelector('[data-account-id="acc_1"]')?.getAttribute('data-selected'), 'true')
      await act(async () => {
        chk3.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, shiftKey: true }))
      })
      await flushUi()

      const batchBar = host.querySelector('[data-batch-bar="true"]')
      assert.ok(batchBar, 'floating batch bar must appear when accounts selected')
      assert.ok(batchBar.textContent.includes(zh.selectedCount.replace('{n}', '3')))
      assert.ok(batchBar.querySelector('[data-batch-action="stop_browser"]'), 'stop shown when acc_1 running')

      // Check network updates inline pills on acc_1 & acc_2
      await act(async () => { batchBar.querySelector('[data-batch-action="check_network"]').click() })
      await flushUi()
      const batchNetCall = apiCalls.find((c) => c.url.endsWith('/accounts/batch') && c.body?.batchAction === 'check_network')
      assert.ok(batchNetCall && batchNetCall.body.accountIds.length === 3)
      assert.equal(host.querySelector('[data-account-net="acc_1"]')?.textContent, zh.networkCheckResultLatency.replace('{ms}', '82'))
      assert.equal(host.querySelector('[data-account-net="acc_2"]')?.textContent, zh.networkFailed)
      assert.equal(host.querySelector('[data-account-net="acc_3"]'), null, 'direct account stays clean')

      // Escape defers to open card Menu, defaultPrevented Escape, and focused SearchField input; clears at rest
      const cardMoreBtn = host.querySelector('[data-account-id="acc_1"] .omnimux-social-acc-more-btn')
      assert.ok(cardMoreBtn)
      await act(async () => { cardMoreBtn.click() })
      await flushUi()
      assert.ok(host.querySelector('[role="menu"]'), 'card menu opens')
      await act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      await flushUi()
      assert.ok(host.querySelector('[data-batch-bar="true"]'), 'Escape while card menu open must keep selection')
      await act(async () => { cardMoreBtn.click() }) // close card menu
      await flushUi()

      await act(async () => {
        const cancelledEsc = new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        cancelledEsc.preventDefault()
        document.dispatchEvent(cancelledEsc)
      })
      await flushUi()
      assert.ok(host.querySelector('[data-batch-bar="true"]'), 'defaultPrevented Escape must keep selection')

      const focusSearchInput = host.querySelector('.omnimux-social-filterbar input')
      assert.ok(focusSearchInput)
      focusSearchInput.focus()
      await act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      await flushUi()
      assert.ok(host.querySelector('[data-batch-bar="true"]'), 'Escape inside search input must keep selection')
      focusSearchInput.blur()

      // Escape at rest clears selection cleanly
      await act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      await flushUi()
      assert.equal(host.querySelector('[data-batch-bar="true"]'), null, 'Escape at rest clears selection')

      // Re-select all 3 before filter & table checks
      await act(async () => { host.querySelector('[data-account-check="acc_1"]').click() })
      await flushUi()
      await act(async () => {
        host.querySelector('[data-account-check="acc_3"]').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, shiftKey: true }))
      })
      await flushUi()

      // Proxy reassignment invalidates stale cached network latency pill
      accountsState = accountsState.map((a) => (a.id === 'acc_1' ? { ...a, resolvedProxyId: 'px_new', proxyId: 'px_new' } : a))
      assert.equal(host.querySelector(`header button[aria-label="${zh.refresh}"]`), null, 'header refresh button must be removed')
      assert.equal(host.querySelector(`header button[aria-label="${zh.close}"]`), null, 'header close button must be removed')
      await act(async () => { root.render(h(SocialStage, { t: tZh, visible: false })) })
      await flushUi()
      await act(async () => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()
      assert.equal(host.querySelector('[data-account-net="acc_1"]'), null, 'stale net pill cleared after proxy change')

      // Filter search prunes hidden selected IDs cleanly
      const searchInput = host.querySelector('.omnimux-social-filterbar input')
      assert.ok(searchInput)
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(searchInput, 'studio_tt')
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await flushUi()
      assert.ok(host.querySelector('[data-batch-bar="true"]')?.textContent.includes(zh.selectedCount.replace('{n}', '1')))
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(searchInput, '')
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
      })
      await flushUi()

      // Switch to Table view: keeps exact 8 th columns and syncs checkbox state
      const chk2 = host.querySelector('[data-account-check="acc_2"]')
      await act(async () => { chk2.click() })
      await flushUi()
      const tableBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.viewTable))
      await act(async () => { tableBtn.click() })
      await flushUi()
      assert.equal(host.querySelectorAll('th').length, 8, 'table must keep exact 8 columns')
      const tableMasterChk = host.querySelector('[data-account-select-all="table"]')
      assert.equal(tableMasterChk?.getAttribute('aria-checked'), 'mixed')
      await act(async () => { tableMasterChk.click() }) // selects all 3
      await flushUi()
      assert.equal(host.querySelector('[data-account-select-all="table"]')?.getAttribute('aria-checked'), 'true')

      // Open batch More menu and trigger archive
      const batchMoreBtn = host.querySelector('[data-batch-more="true"]')
      await act(async () => { batchMoreBtn.click() })
      await flushUi()
      const batchArchItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === zh.menuArchiveAccount)
      assert.ok(batchArchItem)
      await act(async () => { batchArchItem.click() })
      await flushUi()
      assert.ok(apiCalls.some((c) => c.url.endsWith('/accounts/batch') && c.body?.batchAction === 'archive' && c.body?.accountIds.length === 3))

      // Switch back to cards and delete acc_2 + acc_3 cleanly via ConfirmModal
      const cardsBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.viewCards))
      await act(async () => { cardsBtn.click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-account-check="acc_1"]').click() }) // deselect acc_1 -> leaves acc_2 & acc_3
      await flushUi()
      await act(async () => { host.querySelector('[data-batch-action="delete"]').click() })
      await flushUi()
      const dialog = document.querySelector('[role="dialog"]')
      assert.ok(dialog && dialog.textContent.includes(zh.batchDeleteTitle))
      const confirmBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === zh.batchDeleteConfirm.replace('{n}', '2'))
      assert.ok(confirmBtn)
      await act(async () => { confirmBtn.click() })
      await flushUi()
      assert.ok(apiCalls.some((c) => c.url.endsWith('/accounts/batch') && c.body?.batchAction === 'delete' && c.body?.confirm === true && c.body?.accountIds.length === 2))
      assert.equal(host.querySelectorAll('[data-account-id]').length, 1)
      assert.equal(host.querySelector('[data-batch-bar="true"]'), null, 'batch bar hides when deleted selection clears')

      assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
