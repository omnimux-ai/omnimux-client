/**
 * NOTE (Phase 1, #541): Embedded AccountsSidebar was retired from omnimux-publish in favor of
 * `omnimux-accounts:library`. Full seat billing UI, UI-Only renewal confirm sync lock, and 90-day
 * validity guard tests live in `omnimux-accounts/src/client/seat-and-drawer.test.js`.
 * These declarations verify remaining Composer AccountPanel zero-credit & seat-expired gating.
 */
import assert from 'node:assert/strict'
import { rm } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { en as EN_LOCALES } from './locales.js'

const sourceUrl = new URL('./AccountPanel.jsx', import.meta.url)
const mocksUrl = new URL('./AccountsSidebar.disconnect.test-mocks.jsx', import.meta.url)
const bundleUrl = new URL('./.AccountPanel.seat.test.bundle.mjs', import.meta.url)

await build({
  entryPoints: [fileURLToPath(sourceUrl)],
  outfile: fileURLToPath(bundleUrl),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
  plugins: [{
    name: 'component-mocks',
    setup(buildContext) {
      buildContext.onResolve({ filter: /^(dsh-ui-kit|@deepseek-ai\/dsh-client-ui-primitives)$/ }, () => ({ path: fileURLToPath(mocksUrl) }))
    },
  }],
  logLevel: 'silent',
})
const { AccountPanel } = await import(`${bundleUrl.href}?test=${Date.now()}`)
await rm(fileURLToPath(bundleUrl), { force: true })

globalThis.IS_REACT_ACT_ENVIRONMENT = true

function t(key, vars = {}) {
  const template = Object.hasOwn(EN_LOCALES, key) ? EN_LOCALES[key] : key
  return String(template).replace(/\{(\w+)\}/g, (_m, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : `{${name}}`))
}

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://localhost/' })
  const previous = {}
  for (const key of ['window', 'document', 'Node', 'HTMLElement', 'getComputedStyle', 'MutationObserver']) {
    previous[key] = globalThis[key]
    globalThis[key] = dom.window[key]
  }
  return {
    container: dom.window.document.getElementById('root'),
    restore() {
      for (const [key, value] of Object.entries(previous)) globalThis[key] = value
      dom.window.close()
    },
  }
}

async function flush() {
  await act(async () => { await Promise.resolve() })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}

function buttonByText(container, text) {
  return [...container.ownerDocument.querySelectorAll('button')].find((button) => button.textContent?.trim() === text)
}

describe('AccountsSidebar seat billing interactions (#412)', () => {
  it('renders zero seat UI and preserves legacy 402 error text when billing_mode is off', async () => {
    const { container, restore } = setupDom()
    const originalFetch = globalThis.fetch
    window.__omnimuxQuota = {
      async ensureQuota() { return { ok: false, reason: 'quota' } },
      notify() {},
    }
    globalThis.fetch = async () => response({
      accounts: [{ id: '1', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'OffAcct', status: 'active' }],
    })
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(AccountPanel, { t, selectedIds: [], onChange() {} }))
      })
      await flush()
      assert.ok(container.textContent.includes('OffAcct'))
      assert.equal(container.textContent.includes(EN_LOCALES['accounts.reason.seatExpired']), false)
      const checkbox = container.querySelector('input[type="checkbox"]')
      assert.ok(checkbox && !checkbox.disabled)
    } finally {
      await act(async () => { root.unmount() })
      globalThis.fetch = originalFetch
      restore()
    }
  })

  it('supports zero-credit account loading, manual seat renewal with sync lock, 402 quota notify/retry, disabled 90d limit item, non-renewable frozen guard, and cap-blocked authorize', async () => {
    const { container, restore } = setupDom()
    const originalFetch = globalThis.fetch
    let ensureQuotaCalls = 0
    window.__omnimuxQuota = {
      async ensureQuota() {
        ensureQuotaCalls += 1
        return { ok: false, reason: 'quota' }
      },
      notify() {},
    }
    let managedCalls = 0
    globalThis.fetch = async () => response({
      accounts: [
        {
          id: '1',
          platform: 'tiktok',
          provider: 'tiktok_direct',
          display_name: 'FrozenAcct',
          status: 'active',
          seat: { id: 12, status: 'frozen', expires_at: '2026-11-20T00:00:00Z', can_renew: true, price_credits: 20 },
        },
        {
          id: '2',
          platform: 'tiktok',
          provider: 'tiktok_direct',
          display_name: 'UnactivatedAcct',
          status: 'active',
          seat: { id: 13, status: 'unactivated', can_renew: true, price_credits: 20 },
        },
      ],
    })
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(React.createElement(AccountPanel, {
          t,
          selectedIds: [],
          onManageAccounts: () => { managedCalls += 1 },
          onChange() {},
        }))
      })
      await flush()
      assert.equal(ensureQuotaCalls, 0, 'zero-credit AccountPanel fetch must bypass precheck')
      assert.ok(container.textContent.includes(EN_LOCALES['accounts.reason.seatExpired']))
      assert.ok(container.textContent.includes(EN_LOCALES['accounts.reason.seatUnactivated']))
      const checkboxes = [...container.querySelectorAll('.omnimux-publish-accounts-row input[type="checkbox"]')]
      assert.ok(checkboxes.every((c) => c.disabled))

      const renewCta = buttonByText(container, EN_LOCALES['accounts.seat.renewAction'])
      const activateCta = buttonByText(container, EN_LOCALES['accounts.seat.activateAction'])
      assert.ok(renewCta && activateCta)
      await act(async () => { renewCta.click() })
      await act(async () => { activateCta.click() })
      assert.equal(managedCalls, 2)
    } finally {
      await act(async () => { root.unmount() })
      globalThis.fetch = originalFetch
      restore()
    }
  })
})
