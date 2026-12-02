import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en as EN_LOCALES } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'navigator', 'Event', 'InputEvent', 'KeyboardEvent', 'MouseEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')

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
  Menu: () => null,
}, {
  get: (target, key) => (key in target ? target[key] : () => null),
  has: (target, key) => key in target,
  ownKeys: (target) => Reflect.ownKeys(target),
  getOwnPropertyDescriptor: (target, key) => Reflect.getOwnPropertyDescriptor(target, key),
})

function loadAccountsSection() {
  const entry = resolve(here, './AccountsSection.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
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
  return mod.exports.AccountsSection
}

function t(key) {
  return Object.hasOwn(EN_LOCALES, key) ? EN_LOCALES[key] : key
}

async function flush() {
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

async function openDisconnectConfirm(host, cardIndex = 0) {
  const moreBtns = [...host.querySelectorAll('.omnimux-accounts-more')]
  assert.ok(moreBtns[cardIndex], `missing more button at index ${cardIndex}`)
  await act(async () => { moreBtns[cardIndex].click() })
  const menuDisconnect = [...host.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent?.trim() === EN_LOCALES.disconnect)
  assert.ok(menuDisconnect)
  await act(async () => { menuDisconnect.click() })
  await flush()
}

function modalDisconnectButton() {
  return [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === EN_LOCALES.disconnect)
}

function modalCancelButton() {
  return [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === EN_LOCALES['action.cancel'])
}

describe('AccountsSection disconnect interaction (migrated from AccountsSidebar)', () => {
  it('cancels without DELETE, then deletes the selected same-name account with proper provider and refreshes GET', async () => {
    const AccountsSection = loadAccountsSection()
    const originalFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      calls.push({ path: url, method: init.method ?? 'GET' })
      if (url.includes('/seats')) return response({ billing_mode: 'off', vacant_seats: [] })
      if (init.method === 'DELETE') return response({ ok: true })
      if (url.includes('provider=zernio')) {
        return response({ accounts: [{ id: 'second/id', platform: 'x', provider: 'zernio', display_name: 'Twin', status: 'active' }] })
      }
      return response({ accounts: [{ id: 'first', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Twin', status: 'active' }] })
    }
    const ui = mount(React.createElement(AccountsSection, { t, active: true, showHeader: true }))
    try {
      await flush()
      await openDisconnectConfirm(ui.host, 1)
      assert.ok(document.body.textContent.includes('Twin'))
      await act(async () => { modalCancelButton().click() })
      await flush()
      assert.equal(calls.filter((call) => call.method === 'DELETE').length, 0)

      await openDisconnectConfirm(ui.host, 1)
      await act(async () => { modalDisconnectButton().click() })
      await flush()
      assert.deepEqual(calls.filter((call) => call.method === 'DELETE'), [
        { path: '/omnimux/accounts/second%2Fid?provider=zernio', method: 'DELETE' },
      ])
      assert.ok(calls.filter((call) => call.method === 'GET' && call.path.startsWith('/omnimux/accounts?')).length >= 4)
    } finally {
      ui.close()
      globalThis.fetch = originalFetch
    }
  })

  it('uses a synchronous lock for duplicate confirms and retains the failed account for retry', async () => {
    const AccountsSection = loadAccountsSection()
    const originalFetch = globalThis.fetch
    const pending = deferred()
    let deleteCalls = 0
    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      if (url.includes('/seats')) return response({ billing_mode: 'off', vacant_seats: [] })
      if (url.includes('provider=zernio')) return response({ accounts: [] })
      if (init.method === 'DELETE') {
        deleteCalls += 1
        if (deleteCalls === 1) return pending.promise
        return response({ ok: true })
      }
      return response({ accounts: [{ id: 'retry-id', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Twin', status: 'active' }] })
    }
    const ui = mount(React.createElement(AccountsSection, { t, active: true }))
    try {
      await flush()
      await openDisconnectConfirm(ui.host, 0)
      const confirm = modalDisconnectButton()
      assert.ok(confirm)
      await act(async () => {
        confirm.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
        confirm.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
      })
      assert.equal(deleteCalls, 1)
      pending.resolve(response({ error: 'blocked: Try again' }, 500))
      await flush()
      assert.ok(ui.host.textContent.includes('blocked: Try again'))
      assert.ok(ui.host.textContent.includes('Twin'), 'failed account stays rendered for retry')

      await openDisconnectConfirm(ui.host, 0)
      await act(async () => { modalDisconnectButton().click() })
      await flush()
      assert.equal(deleteCalls, 2)
    } finally {
      ui.close()
      globalThis.fetch = originalFetch
    }
  })

  it('allows another account to be disconnected after a successful close, including StrictMode remount checks', async () => {
    const AccountsSection = loadAccountsSection()
    const originalFetch = globalThis.fetch
    const deletedUrls = []
    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      if (url.includes('/seats')) return response({ billing_mode: 'off', vacant_seats: [] })
      if (url.includes('provider=zernio')) return response({ accounts: [] })
      if (init.method === 'DELETE') {
        deletedUrls.push(url)
        return response({ ok: true })
      }
      return response({
        accounts: [
          { id: 'first', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Alpha Twin', status: 'active' },
          { id: 'second', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Beta Twin', status: 'active' },
        ],
      })
    }
    const ui = mount(React.createElement(React.StrictMode, null, React.createElement(AccountsSection, { t, active: true })))
    try {
      await flush()
      await openDisconnectConfirm(ui.host, 0)
      await act(async () => { modalDisconnectButton().click() })
      await flush()
      await openDisconnectConfirm(ui.host, 1)
      await act(async () => { modalDisconnectButton().click() })
      await flush()
      assert.deepEqual(deletedUrls, [
        '/omnimux/accounts/first?provider=tiktok_direct',
        '/omnimux/accounts/second?provider=tiktok_direct',
      ])
    } finally {
      ui.close()
      globalThis.fetch = originalFetch
    }
  })

  it('does not update state when a late DELETE callback resolves after unmount', async () => {
    const AccountsSection = loadAccountsSection()
    const originalFetch = globalThis.fetch
    const originalError = console.error
    const pending = deferred()
    const errors = []
    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      if (url.includes('/seats')) return response({ billing_mode: 'off', vacant_seats: [] })
      if (url.includes('provider=zernio')) return response({ accounts: [] })
      if (init.method === 'DELETE') return pending.promise
      return response({ accounts: [{ id: 'late-id', platform: 'tiktok', provider: 'tiktok_direct', display_name: 'Twin' }] })
    }
    console.error = (...args) => { errors.push(args.join(' ')) }
    const ui = mount(React.createElement(AccountsSection, { t, active: true }))
    try {
      await flush()
      await openDisconnectConfirm(ui.host, 0)
      await act(async () => { modalDisconnectButton().click() })
      ui.close()
      pending.resolve(response({ ok: true }))
      await flush()
      assert.equal(errors.some((line) => /unmounted component|state update/i.test(line)), false)
    } finally {
      console.error = originalError
      globalThis.fetch = originalFetch
    }
  })

  it('isolates same-id accounts across tiktok_direct and zernio during selection, inspection, PATCH normalization, and DELETE (#541)', async () => {
    const AccountsSection = loadAccountsSection()
    const originalFetch = globalThis.fetch
    const patchCalls = []
    const deleteCalls = []
    let zernioDeleted = false

    globalThis.fetch = async (path, init = {}) => {
      const url = String(path)
      const method = String(init.method || 'GET').toUpperCase()
      if (url.includes('/seats')) return response({ billing_mode: 'off', vacant_seats: [] })
      if (method === 'PATCH') {
        const body = init.body ? JSON.parse(String(init.body)) : {}
        patchCalls.push({ url, body })
        // Server PATCH returns unnormalized `platform: 'twitter'` and drops `lane`
        return response({
          success: true,
          account: {
            id: 'shared-123',
            provider: 'zernio',
            platform: 'twitter',
            display_name: 'Zernio Collide',
            group: body.group ?? 'growth',
            agent_usable: body.agent_usable ?? true,
            status: 'active',
          },
        })
      }
      if (method === 'DELETE') {
        deleteCalls.push(url)
        zernioDeleted = true
        return response({ ok: true })
      }
      if (url.includes('provider=zernio')) {
        return response({
          accounts: zernioDeleted ? [] : [{
            id: 'shared-123',
            provider: 'zernio',
            platform: 'twitter',
            display_name: 'Zernio Collide',
            avatar_url: '/omnimux/avatar/zn-shared.png',
            status: 'active',
          }],
        })
      }
      return response({
        accounts: [{
          id: 'shared-123',
          provider: 'tiktok_direct',
          platform: 'tiktok',
          display_name: 'Alpha Direct Collide',
          status: 'active',
        }],
      })
    }

    const ui = mount(React.createElement(AccountsSection, { t, active: true }))
    try {
      await flush()
      const cards = [...ui.host.querySelectorAll('.omnimux-accounts-card')]
      assert.equal(cards.length, 2)
      const zernioCard = cards.find((c) => c.textContent?.includes('Zernio Collide'))
      const ttCard = cards.find((c) => c.textContent?.includes('Alpha Direct Collide'))
      assert.ok(zernioCard && ttCard)

      // Selecting Zernio card must NOT select TikTok card sharing id 'shared-123'
      const znCheckbox = zernioCard.querySelector('input[type="checkbox"]')
      const ttCheckbox = ttCard.querySelector('input[type="checkbox"]')
      await act(async () => { znCheckbox.click() })
      assert.equal(znCheckbox.checked, true)
      assert.equal(ttCheckbox.checked, false)
      assert.ok(ui.host.textContent?.includes('1 selected'))

      // Opening Details on Zernio card must inspect Zernio X row, NOT Alpha Direct Collide
      const znInspectBtn = zernioCard.querySelector('.omnimux-accounts-inspect-btn')
      await act(async () => { znInspectBtn.click() })
      await flush()
      assert.ok(document.body.textContent?.includes('Zernio Collide'))
      assert.equal(document.body.textContent?.includes('Alpha Direct Collide'), true)
      const drawer = [...document.body.querySelectorAll('[role="dialog"]')].find((d) => d.textContent?.includes('Channel'))
      assert.ok(drawer && drawer.textContent?.includes('Zernio Collide'))

      // Saving group must target provider=zernio and keep normalized platform 'x' (no raw 'twitter' tab)
      const groupInput = drawer.querySelector('.omnimux-accounts-drawer-groupform input')
      assert.ok(groupInput, 'group text input must be present inside drawer')
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      await act(async () => {
        setter.call(groupInput, 'growth')
        groupInput._valueTracker?.setValue('')
        groupInput.dispatchEvent(new window.Event('input', { bubbles: true }))
        groupInput.dispatchEvent(new window.Event('change', { bubbles: true }))
      })
      const saveBtn = [...drawer.querySelectorAll('button')].find((b) => b.textContent?.trim() === EN_LOCALES['inspector.saveGroup'])
      await act(async () => { saveBtn.click() })
      await flush()
      assert.deepEqual(patchCalls, [{ url: '/omnimux/accounts/shared-123?provider=zernio', body: { group: 'growth' } }])
      assert.equal([...ui.host.querySelectorAll('[role="tab"]')].some((tab) => tab.textContent?.toLowerCase() === 'twitter'), false)
      assert.equal(ttCard.textContent?.includes('growth'), false, 'tiktok_direct colliding row must stay isolated')

      // Disconnecting from Zernio inspector must DELETE provider=zernio and preserve Alpha Direct Collide
      const drawerDisconnect = [...drawer.querySelectorAll('button')].find((b) => b.textContent?.trim() === EN_LOCALES.disconnect)
      await act(async () => { drawerDisconnect.click() })
      await flush()
      await act(async () => { modalDisconnectButton().click() })
      await flush()
      assert.deepEqual(deleteCalls, ['/omnimux/accounts/shared-123?provider=zernio'])
      assert.equal(ui.host.querySelectorAll('.omnimux-accounts-card').length, 1)
      assert.ok(ui.host.textContent?.includes('Alpha Direct Collide'))
      assert.equal(ui.host.textContent?.includes('Zernio Collide'), false)
    } finally {
      ui.close()
      globalThis.fetch = originalFetch
    }
  })
})
