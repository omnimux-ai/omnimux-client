/**
 * E2E: Unified Multi-Provider Account Hub (Phase 1, #541).
 * Covers merged tiktok_direct + zernio aggregation, platform alias normalization
 * (`twitter -> x`), partial provider degradation notice, AccountInspectorDrawer
 * group persistence with explicit provider routing, bilingual locale symmetry
 * without middle dots, and zero remaining undefined `--dsw-*` token debt.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh, en } from '../../src/client/locales.js'
import { STYLES } from '../../src/client/styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const clientDir = resolve(here, '../../src/client')
const scriptsDir = resolve(here, '../../../../scripts')
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')

const primitives = new Proxy({
  __esModule: true,
  Tooltip: ({ children }) => children,
  Modal: ({ open, title, children, footer }) => (open
    ? React.createElement('div', { role: 'dialog', 'aria-label': title || '' }, title ? React.createElement('h2', null, title) : null, children, footer)
    : null),
  Menu: () => null,
}, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadClientExport(filename, exportName) {
  const entry = join(clientDir, filename)
  const built = buildSync({
    stdin: { contents: readFileSync(entry, 'utf8'), resolveDir: clientDir, loader: 'jsx' },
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
  return new Map(Object.entries(mod.exports)).get(exportName)
}

function loadSection() {
  return loadClientExport('AccountsSection.jsx', 'AccountsSection')
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
  }
}

describe('Unified Accounts Hub E2E (#541)', () => {
  it('merges tiktok_direct + zernio, renders inspector drawer with channel/lane/capabilities, and handles partial provider failure', async () => {
    const AccountsSection = loadSection()
    const prevFetch = globalThis.fetch
    const patchRequests = []
    let failZernio = false

    globalThis.fetch = async (url, init = {}) => {
      const s = String(url)
      if (s.includes('/omnimux/accounts/seats')) {
        return new Response(JSON.stringify({
          billing_mode: 'seat',
          seats_purchased: 4,
          seats_occupied: 2,
          seats_vacant: 2,
          seats_cap: 20,
          seat_price_credits: 20,
          max_validity_days: 90,
          vacant_seats: [],
        }), { status: 200 })
      }
      if (init.method === 'PATCH') {
        patchRequests.push({ url: s, body: JSON.parse(init.body) })
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (s.includes('provider=zernio')) {
        if (failZernio) {
          return new Response(JSON.stringify({ error: 'zernio timeout' }), { status: 503 })
        }
        return new Response(JSON.stringify({
          accounts: [
            { id: 'zn-x', provider: 'zernio', platform: 'twitter', display_name: 'X Growth', status: 'active' },
          ],
        }), { status: 200 })
      }
      return new Response(JSON.stringify({
        accounts: [
          {
            id: 'tt-1',
            provider: 'tiktok_direct',
            platform: 'tiktok',
            display_name: 'TikTok Studio',
            status: 'active',
            capabilities: { upload_draft: true, publish_direct: true },
          },
        ],
      }), { status: 200 })
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const t = (key) => zh[key] || key

    try {
      await act(async () => { root.render(React.createElement(AccountsSection, { t, active: true, showHeader: true })) })
      await flush()

      assert.ok(host.textContent.includes('TikTok Studio'))
      assert.ok(host.textContent.includes('X Growth'))
      assert.ok(host.textContent.includes('Zernio 聚合'))
      assert.ok(host.textContent.includes('TikTok 直连'))
      assert.equal(host.textContent.includes('·'), false)

      // Open Inspector Drawer for X Growth (sorted after TikTok Studio)
      const inspectBtns = [...host.querySelectorAll('.omnimux-accounts-inspect-btn')]
      assert.equal(inspectBtns.length, 2)
      await act(async () => { inspectBtns[1].click() })
      await flush()

      assert.ok(document.body.textContent.includes('官方 API'))
      assert.ok(document.body.textContent.includes('Zernio 聚合'))

      // Save group via Inspector Drawer -> must route PATCH with provider=zernio
      const groupInput = document.body.querySelector(`input[aria-label="${zh.group}"]`)
      assert.ok(groupInput)
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(groupInput, '出海矩阵')
        groupInput._valueTracker?.setValue('')
        groupInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        groupInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      const saveBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.trim() === zh['inspector.saveGroup'])
      await act(async () => {
        saveBtn.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
      })
      await flush()
      assert.equal(patchRequests.length, 1)
      assert.equal(patchRequests[0].url, '/omnimux/accounts/zn-x?provider=zernio')
      assert.deepEqual(patchRequests[0].body, { group: '出海矩阵' })

      // Verify responsive drawer width clamp (`min(420px, 100vw)`) for 390px narrow viewports
      const drawerEl = [...document.body.querySelectorAll('[role="dialog"]')].find((el) => el.style?.width)
      assert.equal(drawerEl?.style?.width, 'min(420px, 100vw)')

      // Simulate partial provider outage on refresh -> keeps TikTok Studio and shows degradation banner
      failZernio = true
      const reauthBtn = [...document.body.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === zh.close)
      await act(async () => { reauthBtn?.click() })
      // Trigger visibility return refresh
      await act(async () => { root.render(React.createElement(AccountsSection, { t, active: false, showHeader: true })) })
      await flush()
      await act(async () => { root.render(React.createElement(AccountsSection, { t, active: true, showHeader: true })) })
      await flush()
      assert.ok(host.textContent.includes('TikTok Studio'))
      assert.ok(host.textContent.includes('部分通道拉取失败（Zernio 聚合），已保留可用账号'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })

  it('keeps zh/en locales symmetrical without middle dots and zero undefined --dsw-* debt', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    for (const [k, v] of Object.entries(zh)) {
      assert.equal(String(v).includes('·'), false, `zh.${k} contains middle dot`)
    }
    for (const [k, v] of Object.entries(en)) {
      assert.equal(String(v).includes('·'), false, `en.${k} contains middle dot`)
    }
    const stylesWithoutCanonicalSticky = STYLES.replace(
      /\.omx-stage-sticky\s*\{[\s\S]*?\}/,
      '',
    )
    assert.doesNotMatch(
      stylesWithoutCanonicalSticky,
      /--dsw-platform-|--dsw-alias-bg-primary|--dsw-alias-bg-secondary|--dsw-alias-bg-elevated|--dsw-alias-border[^-]|--dsw-alias-border-hover|--dsw-alias-state-warning-primary|--dsw-bg[^-]|--dsw-text-primary/,
    )
    const baseline = JSON.parse(readFileSync(join(scriptsDir, 'dsw-token-baseline.json'), 'utf8'))
    assert.deepEqual(baseline.entries['plugins/plugins/omnimux-accounts'], {
      'src/client/styles.js': {
        count: 1,
        tokens: ['--dsw-bg'],
        bare: 0,
        fallback: 1,
      },
    })
    assert.match(STYLES, /\.omnimux-accounts-drawer-body\s+\.omnimux-accounts-switch\b/)
    assert.match(STYLES, /\.omnimux-accounts-drawer-body\s+\.omnimux-accounts-switch\[aria-checked="true"\]\s+\.omnimux-accounts-switch-knob/)
  })

  it('ConnectModal maps structured SOCIAL_SEAT_CAP error to actionable Chinese guidance', async () => {
    const ConnectModal = loadClientExport('ConnectModal.jsx', 'ConnectModal')
    const prevFetch = globalThis.fetch
    const zhMap = new Map(Object.entries(zh))
    const tZh = (key) => zhMap.get(key) ?? key
    globalThis.fetch = async (_url, init = {}) => {
      if (String(init.method || 'GET').toUpperCase() === 'POST') {
        return new Response(JSON.stringify({ error: 'cap reached', code: 'SOCIAL_SEAT_CAP' }), { status: 409 })
      }
      return new Response(JSON.stringify({ accounts: [] }), { status: 200 })
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(React.createElement(ConnectModal, {
          t: tZh,
          accounts: [],
          watchConnect: () => () => {},
          onClose: () => {},
          onConnected: () => {},
        }))
      })
      await flush()
      const tkBtn = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('TikTok'))
      assert.ok(tkBtn)
      await act(async () => { tkBtn.click() })
      await flush()
      assert.ok(document.body.textContent?.includes(zh['seat.err.cap']))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })

  it('ConnectModal applies single-column grid modifier when only 1 shipped platform exists', async () => {
    const ConnectModal = loadClientExport('ConnectModal.jsx', 'ConnectModal')
    const zhMap = new Map(Object.entries(zh))
    const tZh = (key) => zhMap.get(key) ?? key
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(React.createElement(ConnectModal, {
          t: tZh,
          accounts: [],
          watchConnect: () => () => {},
          onClose: () => {},
          onConnected: () => {},
        }))
      })
      await flush()
      const grid = document.body.querySelector('.omnimux-accounts-platform-grid')
      assert.ok(grid)
      assert.equal(grid.classList.contains('omnimux-accounts-platform-grid--single'), true)
      const tkBtn = [...grid.querySelectorAll('button')].find((b) => b.textContent?.includes('TikTok'))
      assert.ok(tkBtn)
      assert.ok(tkBtn.textContent?.includes(zhMap.get('platform.desc.tiktok')))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
