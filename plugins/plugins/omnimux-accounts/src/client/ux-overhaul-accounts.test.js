import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh, en } from './locales.js'
import { findConnectedChange, snapshotConnectBaseline } from './use-accounts.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
  Modal: ({ open, title, description, children, footer }) => (open
    ? h(
      'div',
      { role: 'dialog', 'aria-label': title || '' },
      title ? h('h2', null, title) : null,
      description ? h('p', null, description) : null,
      children,
      footer,
    )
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
}
const primitives = new Proxy(basePrimitives, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

async function flushUi() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function loadModule(relPath) {
  const entry = resolve(here, relPath)
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: entry.endsWith('.jsx') ? 'jsx' : 'js' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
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

function mount(element) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => { root.render(element) })
  return {
    host,
    close() {
      act(() => { root.unmount() })
      host.remove()
    },
  }
}

const tZh = (key) => zh[key] || key

describe('omnimux-accounts UX overhaul (Issue #432)', () => {
  it('keeps zh and en locales symmetrical and free of middle-dot separators', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh.title, '账号')
    assert.equal(en.title, 'Accounts')
    for (const [k, v] of Object.entries(zh)) {
      assert.equal(String(v).includes('·'), false, `zh.${k} contains middle dot`)
    }
    for (const [k, v] of Object.entries(en)) {
      assert.equal(String(v).includes('·'), false, `en.${k} contains middle dot`)
    }
  })

  it('detects new accounts, platform increases, and re-authorized existing accounts without false positives', () => {
    const baseRows = [
      { id: 'acc-1', platform: 'tiktok', status: 'expired', expires_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' },
    ]
    const baseline = snapshotConnectBaseline(baseRows)

    // Unchanged list -> not detected
    assert.deepEqual(findConnectedChange('tiktok', baseRows, baseline, 1), { detected: false, row: null })

    // Re-authorization recovers existing expired account -> active
    const recoveredRows = [
      { id: 'acc-1', platform: 'tiktok', status: 'active', expires_at: '2026-06-01T00:00:00Z', updated_at: '2026-05-01T00:00:00Z' },
    ]
    const reauthMatch = findConnectedChange('tiktok', recoveredRows, baseline, 1)
    assert.equal(reauthMatch.detected, true)
    assert.equal(reauthMatch.row?.id, 'acc-1')

    // Brand-new account -> detected
    const addedRows = [...baseRows, { id: 'acc-2', platform: 'tiktok', status: 'active' }]
    const newMatch = findConnectedChange('tiktok', addedRows, baseline, 1)
    assert.equal(newMatch.detected, true)
    assert.equal(newMatch.row?.id, 'acc-2')
  })

  it('ConnectModal hides unshipped coming channels, keeps waiting modal open until authorized, and sanitizes 500 errors', async () => {
    const { ConnectModal } = loadModule('./ConnectModal.jsx')

    // 1. No coming-soon channels strip, 500 error shows friendly message without raw HTTP code
    const prevFetch = globalThis.fetch
    globalThis.fetch = async () => ({
      ok: false,
      status: 500,
      headers: { get: () => 'application/json' },
      json: async () => ({ error: 'HTTP 500 internal trace' }),
    })
    let connected = 0
    const uiErr = mount(h(ConnectModal, {
      t: tZh,
      accounts: [],
      watchConnect: () => () => {},
      onClose: () => {},
      onConnected: () => { connected += 1 },
    }))
    assert.equal(document.body.textContent.includes('即将支持'), false)
    assert.equal(document.body.textContent.includes('Instagram、YouTube'), false)
    const tiktokBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent.includes('TikTok'))
    assert.ok(tiktokBtn, 'TikTok platform card missing')
    await act(async () => { tiktokBtn.click() })
    const errAlert = document.body.querySelector('[role="alert"]')
    assert.ok(errAlert, 'error alert missing')
    assert.equal(errAlert.textContent, zh['connect.errorGeneric'])
    assert.equal(errAlert.textContent.includes('500'), false)
    uiErr.close()

    // 2. Successful /connect -> waiting phase -> "完成授权" keeps modal open on not-detected, succeeds once detected
    let verifyStage = 0
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({ auth_url: 'https://example.test/oauth' }),
    })
    const uiWait = mount(h(ConnectModal, {
      t: tZh,
      accounts: [{ id: 'acc-1', platform: 'tiktok', status: 'expired' }],
      initialPlatform: 'tiktok',
      watchConnect: () => () => {},
      verifyConnect: async () => {
        verifyStage += 1
        if (verifyStage === 1) return { ok: true, detected: false, row: null, status: 200 }
        return { ok: true, detected: true, row: { id: 'acc-1', status: 'active' }, status: 200 }
      },
      onClose: () => { throw new Error('must not close when authorization is not detected yet') },
      onConnected: () => { connected += 1 },
    }))
    await act(async () => { await Promise.resolve() })
    const doneBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === zh['connect.done'])
    assert.ok(doneBtn, 'verify connection button missing in waiting phase')
    await act(async () => { doneBtn.click() })
    await flushUi()
    assert.equal(connected, 0)
    assert.equal(document.body.querySelector('[role="alert"]')?.textContent, zh['connect.notYetDetected'])

    await act(async () => { doneBtn.click() })
    await flushUi()
    assert.equal(connected, 1)
    uiWait.close()
    globalThis.fetch = prevFetch
  })

  it('AccountCard and AccountTable expose selection checkboxes, Reauthorize CTA for problem statuses, and no card middle dot', () => {
    const { AccountCard } = loadModule('./AccountCard.jsx')
    const { AccountTable } = loadModule('./AccountTable.jsx')

    const toggled = []
    const reauthed = []
    const disconnected = []
    const expiringRow = {
      id: 'exp-1',
      display_name: 'Creator Exp',
      username: 'creator',
      platform: 'tiktok',
      status: 'expiring',
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      agent_usable: true,
    }
    const activeRow = {
      id: 'ok-1',
      display_name: 'Creator OK',
      platform: 'tiktok',
      status: 'active',
      agent_usable: true,
    }

    const uiCard = mount(h('div', null,
      h(AccountCard, {
        t: tZh,
        account: expiringRow,
        selected: true,
        busy: '',
        onToggleSelect: (id) => toggled.push(id),
        onReauthorize: (p) => reauthed.push(p),
        onAgentToggle: () => {},
        onDisconnect: (id, name) => disconnected.push([id, name]),
      }),
      h(AccountCard, {
        t: tZh,
        account: activeRow,
        selected: false,
        busy: '',
        onToggleSelect: (id) => toggled.push(id),
        onReauthorize: (p) => reauthed.push(p),
        onAgentToggle: () => {},
        onDisconnect: (id, name) => disconnected.push([id, name]),
      }),
    ))

    assert.equal(uiCard.host.textContent.includes('·'), false)
    const cards = uiCard.host.querySelectorAll('.omnimux-accounts-card')
    assert.equal(cards[0].getAttribute('data-selected'), 'true')
    assert.equal(cards[1].getAttribute('data-selected'), 'false')
    const reauthBtns = [...uiCard.host.querySelectorAll('button')].filter((b) => b.textContent === zh['action.reauthorize'])
    assert.equal(reauthBtns.length, 1, 'only expiring/expired/error card renders reauthorize CTA')
    act(() => { reauthBtns[0].click() })
    assert.deepEqual(reauthed, ['tiktok'])

    const menuBtns = [...uiCard.host.querySelectorAll('.omnimux-accounts-more')]
    act(() => { menuBtns[0].click() })
    const discItem = [...uiCard.host.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === zh.disconnect)
    assert.ok(discItem)
    act(() => { discItem.click() })
    assert.deepEqual(disconnected, [['exp-1', 'Creator Exp']])
    uiCard.close()

    const uiTable = mount(h(AccountTable, {
      t: tZh,
      accounts: [expiringRow],
      selected: new Set(['exp-1']),
      sortKey: 'display_name',
      sortDir: 'asc',
      busy: '',
      onSortHeader: () => {},
      onToggleSelect: (id) => toggled.push(id),
      onToggleSelectAll: () => {},
      onReauthorize: (p) => reauthed.push(p),
      onAgentToggle: () => {},
      onDisconnect: (id, name) => disconnected.push([id, name]),
    }))
    const tableReauth = [...uiTable.host.querySelectorAll('button')].find((b) => b.textContent === zh['action.reauthorize'])
    assert.ok(tableReauth, 'table row for expiring account renders reauthorize CTA')
    uiTable.close()
  })

  it('AccountsSection uses ConfirmModal for single disconnect and provides Reset Filters on empty search results', async () => {
    const { AccountsSection } = loadModule('./AccountsSection.jsx')
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url) => {
      if (String(url).includes('/accounts') && !String(url).includes('disconnect')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            accounts: [
              { id: 'u1', provider: 'tiktok_direct', display_name: 'Shop Alpha', platform: 'tiktok', status: 'expired', agent_usable: true },
            ],
          }),
        }
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ ok: true }) }
    }

    const ui = mount(h(AccountsSection, { t: tZh, active: true, showHeader: true }))
    await flushUi()

    // No subtitle rendered inside PageHeader, FilterBar shows '全部' and '状态' placeholder instead of duplicating '全部'
    assert.equal(ui.host.textContent.includes(zh.subtitle), false)
    assert.ok([...ui.host.querySelectorAll('[role="tab"]')].some((tab) => tab.textContent === zh.all))
    const statusTrigger = ui.host.querySelector(`[aria-label="${zh['filter.status']}"]`)
    assert.ok(statusTrigger?.textContent.includes(zh['filter.status']))

    // Filter by "正常连接" overview card when only an expired account exists -> shows empty results + Reset Filters button
    const connectedStat = ui.host.querySelector('.omnimux-accounts-stat--connected')
    assert.ok(connectedStat, 'overview connected stat button missing')
    await act(async () => { connectedStat.click() })
    await flushUi()
    const resetBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent === zh['action.resetFilters'])
    assert.ok(resetBtn, 'reset filters CTA missing on empty filtered results')
    await act(async () => { resetBtn.click() })
    await flushUi()
    assert.ok(ui.host.textContent.includes('Shop Alpha'))

    // Single disconnect opens ConfirmModal
    const moreBtn = ui.host.querySelector('.omnimux-accounts-more')
    await act(async () => { moreBtn.click() })
    const discItem = [...ui.host.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent === zh.disconnect)
    await act(async () => { discItem.click() })
    assert.ok(document.body.textContent.includes(zh['disconnect.singleTitle']))

    ui.close()
    globalThis.fetch = prevFetch
  })

  it('findConnectedChange ignores updated_at-only or non-active changes and scopes detection to targetAccountId', () => {
    const { AccountCard } = loadModule('./AccountCard.jsx')
    const { AccountTable } = loadModule('./AccountTable.jsx')

    const baseRows = [
      { id: 'acc-1', platform: 'tiktok', status: 'expired', expires_at: '2026-01-01T00:00:00Z', connected_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', agent_usable: true },
      { id: 'acc-2', platform: 'tiktok', status: 'expired', expires_at: '2026-01-01T00:00:00Z', connected_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', agent_usable: true },
    ]
    const baseline = snapshotConnectBaseline(baseRows)

    // Metadata-only updated_at / agent_usable change must NOT count as connected
    const metaEdited = [
      { ...baseRows[0], agent_usable: false, updated_at: '2026-07-01T00:00:00Z' },
      baseRows[1],
    ]
    assert.deepEqual(findConnectedChange('tiktok', metaEdited, baseline, 2), { detected: false, row: null })

    // Non-active status with bumped expires_at must NOT count as connected
    const stillExpired = [
      { ...baseRows[0], status: 'expired', expires_at: '2026-08-01T00:00:00Z' },
      baseRows[1],
    ]
    assert.deepEqual(findConnectedChange('tiktok', stillExpired, baseline, 2), { detected: false, row: null })

    // Scoped targetAccountId ('acc-1'): recovering 'acc-2' or adding 'acc-3' must NOT match 'acc-1'
    const otherRecovered = [
      baseRows[0],
      { ...baseRows[1], status: 'active', expires_at: '2026-09-01T00:00:00Z' },
      { id: 'acc-3', platform: 'tiktok', status: 'active' },
    ]
    assert.deepEqual(findConnectedChange('tiktok', otherRecovered, baseline, 2, 'acc-1'), { detected: false, row: null })

    // Scoped targetAccountId ('acc-1') matches once 'acc-1' itself becomes active
    const targetRecovered = [
      { ...baseRows[0], status: 'active', expires_at: '2026-09-01T00:00:00Z' },
      baseRows[1],
    ]
    const targetedMatch = findConnectedChange('tiktok', targetRecovered, baseline, 2, 'acc-1')
    assert.equal(targetedMatch.detected, true)
    assert.equal(targetedMatch.row?.id, 'acc-1')

    // AccountCard & AccountTable forward (platform, id) cleanly to onReauthorize
    const reauthCalls = []
    const uiCard = mount(h(AccountCard, {
      t: tZh,
      account: baseRows[0],
      selected: false,
      busy: '',
      onToggleSelect: () => {},
      onReauthorize: (platform, accountId) => { reauthCalls.push(['card', platform, accountId]) },
      onAgentToggle: () => {},
      onDisconnect: () => {},
    }))
    act(() => {
      uiCard.host.querySelector('.omnimux-accounts-reauth-btn').click()
    })
    uiCard.close()

    const uiTable = mount(h(AccountTable, {
      t: tZh,
      accounts: [baseRows[0]],
      selected: new Set(),
      sortKey: 'display_name',
      sortDir: 'asc',
      busy: '',
      onSortHeader: () => {},
      onToggleSelect: () => {},
      onToggleSelectAll: () => {},
      onReauthorize: (platform, accountId) => { reauthCalls.push(['table', platform, accountId]) },
      onAgentToggle: () => {},
      onDisconnect: () => {},
    }))
    act(() => {
      uiTable.host.querySelector('.omnimux-accounts-reauth-btn').click()
    })
    uiTable.close()

    assert.deepEqual(reauthCalls, [
      ['card', 'tiktok', 'acc-1'],
      ['table', 'tiktok', 'acc-1'],
    ])
  })

  it('ConnectModal drops late connect/verify callbacks after close and verifyConnect preserves newer watchers', async () => {
    const { ConnectModal } = loadModule('./ConnectModal.jsx')
    const { useAccounts } = loadModule('./use-accounts.js')
    const prevFetch = globalThis.fetch
    const prevOpen = window.open
    const prevSetTimeout = globalThis.setTimeout
    const prevClearTimeout = globalThis.clearTimeout

    // Case 1: Closing modal while connectAccount is still in flight drops the late auth_url / watch
    let resolveConnect
    let watchStarted = 0
    let connectedCount = 0
    window.open = () => null
    globalThis.fetch = async (url, opts) => {
      if (String(url).includes('/accounts') && opts?.method === 'POST') {
        return new Promise((resolve) => { resolveConnect = resolve })
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ accounts: [] }) }
    }
    const uiLateConnect = mount(h(ConnectModal, {
      t: tZh,
      accounts: [],
      initialPlatform: 'tiktok',
      watchConnect: () => {
        watchStarted += 1
        return () => {}
      },
      onClose: () => {},
      onConnected: () => { connectedCount += 1 },
    }))
    try {
      await flushUi()
      assert.equal(typeof resolveConnect, 'function')
      uiLateConnect.close()
      resolveConnect({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ auth_url: 'https://example.com/oauth' }),
      })
      await flushUi()
      assert.equal(watchStarted, 0, 'watchConnect must not start after modal closed')
      assert.equal(connectedCount, 0)

      // Case 2: Closing modal while verifyConnect is in flight drops late onConnected
      let resolveVerify
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes('/accounts') && opts?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ auth_url: 'https://example.com/oauth' }),
          }
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ accounts: [] }) }
      }
      const uiLateVerify = mount(h(ConnectModal, {
        t: tZh,
        accounts: [],
        initialPlatform: 'tiktok',
        watchConnect: () => () => {},
        verifyConnect: async () => new Promise((resolve) => { resolveVerify = resolve }),
        onClose: () => {},
        onConnected: () => { connectedCount += 1 },
      }))
      try {
        await flushUi()
        const doneBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === zh['connect.done'])
        assert.ok(doneBtn)
        act(() => { doneBtn.click() })
        await flushUi()
        assert.equal(typeof resolveVerify, 'function')
        uiLateVerify.close()
        resolveVerify({ ok: true, detected: true, row: { id: 'late-1' }, status: 200 })
        await flushUi()
        assert.equal(connectedCount, 0, 'onConnected must not fire after modal closes')
      } finally {
        uiLateVerify.close()
      }

      // Case 3: verifyConnect completing from an earlier check must NOT stop a newer watchConnect started while in flight
      let resolveStaleVerifyList
      let verifyCount = 0
      let accountRows = [{ id: 'acc-1', provider: 'tiktok_direct', platform: 'tiktok', status: 'expired' }]
      globalThis.fetch = async (url) => {
        const s = String(url)
        if (s.includes('/accounts/seats')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ billing_mode: 'off', vacant_seats: [] }),
          }
        }
        if (s.includes('/accounts') && s.includes('provider=zernio')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ accounts: [] }),
          }
        }
        if (s.includes('/accounts')) {
          verifyCount += 1
          if (verifyCount === 2) {
            return new Promise((resolve) => { resolveStaleVerifyList = resolve })
          }
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ accounts: accountRows }),
          }
        }
        return { ok: false, status: 404, json: async () => ({}) }
      }
      const scheduledTimers = []
      let fakeId = 100
      globalThis.setTimeout = (fn, ms, ...rest) => {
        if (Number(ms) >= 4000) {
          const id = ++fakeId
          scheduledTimers.push({ id, fn })
          return id
        }
        return prevSetTimeout(fn, ms, ...rest)
      }
      globalThis.clearTimeout = (id) => {
        const idx = scheduledTimers.findIndex((entry) => entry.id === id)
        if (idx >= 0) scheduledTimers.splice(idx, 1)
        prevClearTimeout(id)
      }

      let apiRef
      function HookHarness() {
        apiRef = useAccounts()
        return h('div', null, apiRef.phase)
      }
      const uiHook = mount(h(HookHarness))
      try {
        await flushUi()
        const verifyBaseline = snapshotConnectBaseline(accountRows)
        const pendingVerify = apiRef.verifyConnect('tiktok', verifyBaseline, 1, 'acc-1')
        await flushUi()
        assert.equal(typeof resolveStaleVerifyList, 'function')

        let newWatchHit = null
        apiRef.watchConnect('tiktok', (row) => { newWatchHit = row }, '')
        assert.equal(scheduledTimers.length, 1)

        // Resolve earlier verifyConnect with matching acc-1 -> must NOT stop the newer watchConnect!
        resolveStaleVerifyList({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ accounts: [{ id: 'acc-1', provider: 'tiktok_direct', platform: 'tiktok', status: 'active' }] }),
        })
        await pendingVerify
        assert.equal(scheduledTimers.length, 1, 'stale verifyConnect must preserve newer watcher timer')

        accountRows = [{ id: 'acc-new', provider: 'tiktok_direct', platform: 'tiktok', status: 'active' }]
        await act(async () => {
          await scheduledTimers[0].fn()
        })
        assert.equal(newWatchHit?.id, 'acc-new')

        // Case 4: stale verifyConnect resolving with 401 or 200 match after a newer watcher starts must not mutate phase or accounts
        accountRows = [{ id: 'acc-1', provider: 'tiktok_direct', platform: 'tiktok', status: 'expired' }]
        await act(async () => { await apiRef.refresh() })
        await flushUi()
        assert.equal(apiRef.phase, 'ready')
        assert.equal(apiRef.accounts.length, 1)

        const baseForStale = snapshotConnectBaseline(accountRows)
        verifyCount = 1 // Next fetch (verifyCount === 2) holds on resolveStaleVerifyList
        const stale401Verify = apiRef.verifyConnect('tiktok', baseForStale, 1, 'acc-1')
        await flushUi()
        apiRef.watchConnect('tiktok', () => {}, '')
        resolveStaleVerifyList({ ok: false, status: 401, headers: { get: () => 'application/json' }, json: async () => ({ error: 'unauthorized' }) })
        const res401 = await stale401Verify
        assert.equal(res401.stale, true)
        assert.equal(apiRef.phase, 'ready', 'stale 401 verifyConnect must not flip phase to need-login')
        assert.equal(apiRef.accounts.length, 1, 'stale 401 verifyConnect must not clear accounts')

        verifyCount = 1
        const stale200Verify = apiRef.verifyConnect('tiktok', baseForStale, 1, 'acc-1')
        await flushUi()
        apiRef.watchConnect('tiktok', () => {}, '')
        resolveStaleVerifyList({
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({ accounts: [{ id: 'acc-1', provider: 'tiktok_direct', platform: 'tiktok', status: 'active' }] }),
        })
        const res200 = await stale200Verify
        assert.equal(res200.stale, true)
        assert.equal(apiRef.accounts[0]?.status, 'expired', 'stale 200 verifyConnect must not overwrite account list')
      } finally {
        uiHook.close()
      }

      // Case 5: ConnectModal treats { stale: true, status: 401 } from verifyConnect as stale no-op without calling onClose or stopping watcher
      let modalCloseCount = 0
      let watcherStopCount = 0
      globalThis.fetch = async (url, opts) => {
        if (String(url).includes('/accounts') && opts?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            json: async () => ({ auth_url: 'https://example.com/oauth' }),
          }
        }
        return { ok: true, status: 200, headers: { get: () => 'application/json' }, json: async () => ({ accounts: [] }) }
      }
      const uiStaleCheck = mount(h(ConnectModal, {
        t: tZh,
        accounts: [],
        initialPlatform: 'tiktok',
        watchConnect: () => () => { watcherStopCount += 1 },
        verifyConnect: async () => ({ ok: false, detected: false, stale: true, row: null, status: 401 }),
        onClose: () => { modalCloseCount += 1 },
        onConnected: () => { connectedCount += 1 },
      }))
      try {
        await flushUi()
        const doneBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent === zh['connect.done'])
        assert.ok(doneBtn)
        await act(async () => { doneBtn.click() })
        await flushUi()
        assert.equal(modalCloseCount, 0, 'stale verify result must not close modal even if status === 401')
        assert.equal(watcherStopCount, 0, 'stale verify result must not stop active watcher')
        assert.equal(doneBtn.disabled, false, 'Verify button resets out of checking state')
      } finally {
        uiStaleCheck.close()
      }
    } finally {
      globalThis.setTimeout = prevSetTimeout
      globalThis.clearTimeout = prevClearTimeout
      globalThis.fetch = prevFetch
      window.open = prevOpen
    }
  })
})
