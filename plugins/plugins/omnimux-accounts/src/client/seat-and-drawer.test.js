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
import { en as EN_LOCALES } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const primitives = new Proxy({
  __esModule: true,
  Tooltip: ({ children }) => children,
  Modal: ({ open, title, description, children, footer }) => (open
    ? React.createElement(
      'div',
      { role: 'dialog', 'aria-label': title || '' },
      title ? React.createElement('h2', null, title) : null,
      description ? React.createElement('p', null, description) : null,
      children,
      footer,
    )
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => React.createElement(
    'div',
    null,
    anchor,
    children,
    open ? React.createElement('div', { role: 'menu' }, items.map((item) => React.createElement('button', {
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

function t(key) {
  return Object.hasOwn(EN_LOCALES, key) ? EN_LOCALES[key] : key
}

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 0))
    })
  }
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function deferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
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

function buttonByText(label) {
  return [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
}

async function openInspectorFor(host, cardIndex) {
  const cards = [...host.querySelectorAll('.omnimux-accounts-card')]
  assert.ok(cards[cardIndex], `missing card at index ${cardIndex}`)
  const more = cards[cardIndex].querySelector('.omnimux-accounts-more')
  assert.ok(more)
  await act(async () => { more.click() })
  const detailsItem = [...cards[cardIndex].querySelectorAll('[role="menuitem"]')].find((b) => b.textContent?.trim() === EN_LOCALES['card.inspect'])
  assert.ok(detailsItem)
  await act(async () => { detailsItem.click() })
  await flushUi()
}

describe('omnimux-accounts SeatSummaryBar & AccountInspectorDrawer billing interactions', () => {
  it('hides SeatSummaryBar when billing_mode is off while rendering accounts cleanly', async () => {
    const { AccountsSection } = loadModule('./AccountsSection.jsx')
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    window.__omnimuxQuota = {
      ensureQuota() { return { ok: false, reason: 'quota' } },
      notify() {},
    }
    globalThis.fetch = async (url) => {
      if (String(url).includes('/seats')) {
        return response({ billing_mode: 'off', seats_purchased: 0, seats_occupied: 0, seats_vacant: 0, seats_cap: 20, vacant_seats: [] })
      }
      if (String(url).includes('provider=zernio')) return response({ accounts: [] })
      return response({
        accounts: [{ id: 'off-1', provider: 'tiktok_direct', platform: 'tiktok', display_name: 'OffAcct', status: 'active' }],
      })
    }

    const ui = mount(React.createElement(AccountsSection, { t, active: true, showHeader: true }))
    try {
      await flushUi()
      assert.equal(ui.host.querySelector('.omnimux-accounts-seatbar'), null)
      assert.ok(ui.host.textContent.includes('OffAcct'))
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
      window.__omnimuxQuota = prevQuota
    }
  })

  it('supports zero-credit loading, Inspector Drawer seat billing details, UI-Only renewal sync lock, 402 quota notify, and limit guards', async () => {
    const { AccountsSection } = loadModule('./AccountsSection.jsx')
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    const quotaEvents = []
    let ensureQuotaCalls = 0
    window.__omnimuxQuota = {
      ensureQuota() {
        ensureQuotaCalls += 1
        return { ok: false, reason: 'quota' }
      },
      notify(payload, ctx) { quotaEvents.push({ payload, ctx }) },
    }
    const pendingRenew = deferred()
    let renewCalls = 0
    let seatCapMode = false
    let frozenRenewed = false
    const futureExpiry = new Date(Date.now() + 75 * 86400_000).toISOString()
    const graceUntil = new Date(Date.now() + 5 * 86400_000).toISOString()
    const renewedExpiry = new Date(Date.now() + 30 * 86400_000).toISOString()

    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      if (url.endsWith('/renew?provider=tiktok_direct') && init.method === 'POST') {
        renewCalls += 1
        if (renewCalls === 1) return pendingRenew.promise
        frozenRenewed = true
        return response({
          account_id: '2',
          seat: { id: 12, status: 'active', expires_at: renewedExpiry, can_renew: true, price_credits: 20 },
        })
      }
      if (url === '/omnimux/accounts/seats') {
        return response({
          billing_mode: 'seat',
          seats_purchased: seatCapMode ? 20 : 3,
          seats_occupied: seatCapMode ? 20 : 2,
          seats_vacant: seatCapMode ? 0 : 1,
          seats_cap: 20,
          seat_price_credits: 20,
          max_validity_days: 90,
          vacant_seats: seatCapMode ? [] : [{ id: 14, expires_at: renewedExpiry, swaps_remaining: 2, same_account_only: false }],
        })
      }
      if (url.includes('provider=zernio')) {
        return response({
          accounts: [
            { id: 'zn-1', provider: 'zernio', platform: 'twitter', display_name: 'Zebra Brand', status: 'active' },
          ],
        })
      }
      return response({
        accounts: [
          {
            id: '1',
            provider: 'tiktok_direct',
            platform: 'tiktok',
            display_name: 'Alpha Capped',
            status: 'active',
            capabilities: { upload_draft: true, publish_direct: false },
            seat: {
              id: 11,
              status: 'active',
              expires_at: futureExpiry,
              swaps_remaining: 2,
              can_renew: false,
              renew_blocked_reason: 'SOCIAL_SEAT_RENEW_LIMIT',
              price_credits: 20,
            },
          },
          {
            id: '2',
            provider: 'tiktok_direct',
            platform: 'tiktok',
            display_name: 'Beta Frozen',
            status: 'active',
            capabilities: { upload_draft: true, publish_direct: true },
            seat: frozenRenewed
              ? { id: 12, status: 'active', expires_at: renewedExpiry, swaps_remaining: 2, can_renew: true, price_credits: 20 }
              : { id: 12, status: 'frozen', expires_at: '2026-11-20T00:00:00Z', grace_until: graceUntil, swaps_remaining: 2, can_renew: true, price_credits: 20 },
          },
          {
            id: '3',
            provider: 'tiktok_direct',
            platform: 'tiktok',
            display_name: 'Gamma Elapsed',
            status: 'active',
            seat: {
              id: 13,
              status: 'frozen',
              expires_at: '2026-11-10T00:00:00Z',
              grace_until: '2026-11-17T00:00:00Z',
              swaps_remaining: 0,
              can_renew: false,
              renew_blocked_reason: 'SOCIAL_SEAT_EXPIRED',
              price_credits: 20,
            },
          },
        ],
      })
    }

    const ui = mount(React.createElement(AccountsSection, { t, active: true, showHeader: true }))
    try {
      await flushUi()

      assert.equal(ensureQuotaCalls, 0, 'zero-credit accounts must load with precheck:false without blocking ensureQuota')
      const seatBar = ui.host.querySelector('.omnimux-accounts-seatbar')
      assert.ok(seatBar)
      assert.ok(seatBar.textContent.includes('2/3'))
      assert.ok(seatBar.textContent.includes('1 vacant seat'))
      assert.equal(document.body.textContent.includes('·'), false, 'must render zero middle dots')

      // Card order is sorted by display_name asc: [0] Alpha Capped, [1] Beta Frozen, [2] Gamma Elapsed, [3] Zebra Brand
      // 1. Capped account renders disabled renew button inside Inspector Drawer
      await openInspectorFor(ui.host, 0)
      assert.ok(document.body.textContent.includes('Inbox draft'))
      assert.ok(document.body.textContent.includes('Reached 90-day max validity cap'))
      const cappedRenew = buttonByText('Renew seat')
      assert.ok(cappedRenew)
      assert.equal(cappedRenew.disabled, true)

      // 2. Non-renewable frozen account hides/blocks renew button and displays guard note
      await openInspectorFor(ui.host, 2)
      assert.ok(document.body.textContent.includes('Seat cannot be renewed'))
      assert.equal(buttonByText('Renew seat'), undefined)

      // 3. Renewable frozen account opens ConfirmModal, enforces sync lock, maps 402 + notifies, then succeeds on retry
      await openInspectorFor(ui.host, 1)
      assert.ok(document.body.textContent.includes('Direct post'))
      assert.ok(document.body.textContent.includes('grace day(s) left'))
      const renewBtn = buttonByText('Renew seat')
      assert.ok(renewBtn && !renewBtn.disabled)
      await act(async () => { renewBtn.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes('Confirm seat renewal'))
      assert.ok(document.body.textContent.includes('20 credits / 30 days'))

      const modalConfirmBtn = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Renew seat')
      assert.ok(modalConfirmBtn)
      await act(async () => {
        modalConfirmBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        modalConfirmBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      })
      assert.equal(renewCalls, 1, 'synchronous lock must block duplicate POST /renew requests')

      pendingRenew.resolve(response({ error: 'quota-exceeded', code: 'SOCIAL_SEAT_QUOTA', need_credits: 20 }, 402))
      await flushUi()
      assert.equal(quotaEvents.length, 1)
      assert.equal(quotaEvents[0].payload.status, 402)
      assert.ok(document.body.textContent.includes(EN_LOCALES['seat.err.quota']))

      seatCapMode = true
      await act(async () => { buttonByText('Renew seat').click() })
      await flushUi()
      const retryConfirmBtn = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Renew seat')
      await act(async () => { retryConfirmBtn.click() })
      await flushUi()
      assert.equal(renewCalls, 2)
      assert.ok(ui.host.querySelector('.omnimux-accounts-seatbar')?.textContent?.includes('Seat cap reached'))
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
      window.__omnimuxQuota = prevQuota
    }
  })
})
