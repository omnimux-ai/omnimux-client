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
const { formatPersonaLabel, buildAccountCardMenuItems } = loadClientModule('./AccountCard.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function setInputVal(el, val) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  setter.call(el, val)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'omx-soc-card-menu-'))
  tempDirs.push(d)
  return d
}
afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('AccountCard Plan A compact layout, grouped overflow menu & backend stop parity', () => {
  it('enriches accounts with profilePersona/proxyKind and dispatches POST /accounts/:id/stop to stop_browser', async () => {
    const dir = await makeDir()
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const configStore = createConfigStore({ configFile: join(dir, 'config.json') })
    const stoppedIds = []

    const driver = {
      getRuntimeStatus: async () => ({}),
      listProfiles: async () => ({
        profiles: [
          { id: 'prof_1', name: 'tt-us-01', persona_id: 'macos_15', running: true, proxy_id: 'px_1' },
        ],
        trash: [],
        groups: [],
      }),
      listProxies: async () => ({
        proxies: [
          { id: 'px_1', name: 'us-proxy', kind: 'socks5', host: '198.51.100.12', port: 1080, last_country: 'US', last_ip: '198.51.100.12' },
        ],
      }),
      stopProfile: async ({ id }) => {
        stoppedIds.push(id)
        return { ok: true, id, stopped: true }
      },
    }

    const dispatcher = createSocialDispatcher({
      driver,
      accountsStore,
      teamClient: { getStatus: async () => ({ signedIn: false }) },
      configStore,
    })
    const http = createHttpHandler(dispatcher)

    const acc = await accountsStore.create({
      platform: 'tiktok',
      handle: '@studio_tt',
      profileId: 'prof_1',
      proxyId: 'px_1',
    })
    const listed = await dispatcher.listAccounts()
    assert.equal(listed.accounts[0].profilePersona, 'macos_15')
    assert.equal(listed.accounts[0].proxyKind, 'socks5')
    assert.equal(listed.accounts[0].profileRunning, true)

    const stopRes = await http.dispatch({
      method: 'POST',
      url: `/omnimux/social/accounts/${acc.id}/stop`,
      host: '127.0.0.1:45120',
      origin: 'http://127.0.0.1:45120',
      body: {},
    })
    assert.equal(stopRes.status, 200)
    assert.equal(stopRes.body.ok, true)
    assert.deepEqual(stoppedIds, ['prof_1'])
  })

  it('renders icon-led AccountCard metadata, grouped ⋮ overflow menu actions, and Drawer basic info editing', async () => {
    const prevFetch = globalThis.fetch
    const apiCalls = []
    let accountsState = [
      {
        id: 'acc_run',
        platform: 'tiktok',
        handle: '@studio_tt',
        displayName: 'North Studio',
        group: 'us-team',
        notes: 'initial note',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'prof_run',
        profileName: 'tt-us-01',
        profilePersona: 'macos_15',
        profileRunning: true,
        proxyId: 'px1',
        proxyLabel: '198.51.100.12:8080 (US)',
        proxyKind: 'http',
        agent_usable: true,
        consistency: { level: 'pass', score: 100, checks: [] },
      },
      {
        id: 'acc_idle',
        platform: 'x',
        handle: '@brand_x',
        displayName: 'Brand X',
        group: 'default',
        notes: '',
        status: 'active',
        loginState: 'needs_login',
        profileId: 'prof_idle',
        profileName: 'x-eu-04',
        profilePersona: 'win_11',
        profileRunning: false,
        proxyId: null,
        proxyLabel: null,
        proxyKind: null,
        agent_usable: false,
        consistency: { level: 'warn', score: 72, checks: [] },
      },
    ]

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      const method = String(init?.method || 'GET').toUpperCase()
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined
      if (method !== 'GET') apiCalls.push({ method, url, body: parsedBody })

      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            config: { autoStartSidecar: true },
            agent: { installed: true, source: 'managed', path: '/mock/fury-agent' },
            core: { installed: true, source: 'managed', path: '/mock/chrome' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: accountsState.length, loggedInAccounts: 1, agentUsableAccounts: 1, highRiskAccounts: 0, warnAccounts: 1 },
          }),
        }
      }
      if (url.includes('/accounts/login/start') && method === 'POST') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, session: { id: 'login_reauth_1', status: 'waiting', platform: 'tiktok' } }) }
      }
      if (url.includes('/accounts/login/') && method === 'POST') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, session: { id: 'login_reauth_1', status: 'cancelled' } }) }
      }
      if (url.includes('/accounts/') && url.endsWith('/agent-usable') && method === 'POST') {
        const id = url.split('/accounts/')[1].split('/agent-usable')[0]
        accountsState = accountsState.map((a) => (a.id === id ? { ...a, agent_usable: Boolean(parsedBody.agent_usable) } : a))
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, account: accountsState.find((a) => a.id === id) }) }
      }
      if (url.includes('/accounts/') && method === 'PATCH') {
        const id = url.split('/accounts/')[1]
        accountsState = accountsState.map((a) => (a.id === id ? { ...a, ...parsedBody } : a))
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, account: accountsState.find((a) => a.id === id) }) }
      }
      if (url.includes('/accounts/') && method === 'DELETE') {
        const id = url.split('/accounts/')[1]
        accountsState = accountsState.filter((a) => a.id !== id)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/accounts') && method === 'GET') {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: ['us-team', 'default'], accounts: accountsState }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [], profiles: [], proxies: [] }) }
    }

    assert.equal(formatPersonaLabel('macos_15'), 'macOS')
    assert.equal(formatPersonaLabel('win_11'), 'Windows')
    assert.equal(formatPersonaLabel('linux_x64'), 'Linux')
    assert.equal(formatPersonaLabel(''), null)

    const runningItems = buildAccountCardMenuItems({ account: accountsState[0], t: tZh, isBusy: false })
    assert.equal(runningItems.some((i) => i.id === 'stop_browser'), true)
    assert.equal(runningItems.find((i) => i.id === 'rerandomize')?.disabled, true)
    assert.equal(runningItems.find((i) => i.id === 'delete')?.danger, true)
    const idleItems = buildAccountCardMenuItems({ account: accountsState[1], t: tZh, isBusy: false })
    assert.equal(idleItems.some((i) => i.id === 'stop_browser'), false)
    assert.equal(idleItems.find((i) => i.id === 'rerandomize')?.disabled, false)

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

      assert.equal(zh.openBrowser, '启动')
      assert.equal(en.openBrowser, 'Launch')
      assert.equal(zh.loginLoggedIn, '在线')
      assert.equal(zh.loginExpired, '已过期')
      assert.equal(zh.kpiLoggedIn, '在线')
      assert.equal(en.loginLoggedIn, 'Online')
      assert.equal(en.loginExpired, 'Expired')
      assert.equal(en.kpiLoggedIn, 'Online')

      const runCard = host.querySelector('[data-account-id="acc_run"]')
      const idleCard = host.querySelector('[data-account-id="acc_idle"]')
      assert.ok(runCard && idleCard)
      assert.ok(runCard.textContent.includes(zh.windowRunning))
      assert.ok(runCard.textContent.includes('macOS'))
      assert.ok(runCard.textContent.includes('HTTP'))
      assert.ok(runCard.textContent.includes('us-team'))
      assert.ok(idleCard.textContent.includes(zh.directProxyShort))
      assert.equal(idleCard.textContent.includes('default'), false, 'default group row must stay hidden')
      assert.equal(runCard.querySelector('[role="switch"]'), null)
      assert.equal(idleCard.querySelector('[role="switch"]'), null)
      assert.equal(runCard.textContent.includes(zh.agentUsableOn), false)
      assert.equal(idleCard.textContent.includes(zh.agentUsableOff), false)

      // No redundant '详情' text button on cards; clicking card opens drawer cleanly
      assert.equal([...runCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.inspectAction), undefined)
      assert.equal([...idleCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.inspectAction), undefined)
      const lead = runCard.querySelector('.omnimux-social-acc-lead[data-selectable="true"]')
      assert.ok(lead?.querySelector('.omnimux-social-acc-lead-glyph'))
      assert.ok(lead?.querySelector('.omnimux-social-acc-lead-check [data-account-check="acc_run"]'))
      const handleBtn = runCard.querySelector('button.omnimux-social-acc-handle')
      assert.ok(handleBtn, 'account card handle button must exist')
      assert.equal(/\bdshUk-Button-button\b/.test(handleBtn.className), true, 'account card handle trigger must use dsh-ui-kit Button')

      await act(async () => { idleCard.click() })
      await flushUi()
      const cardClickDrawer = document.querySelector('[role="dialog"]')
      assert.ok(cardClickDrawer && cardClickDrawer.textContent.includes(zh.inspectorTitle))
      const closeCardDrawerBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.close || b.getAttribute('aria-label') === zh.close || /关闭抽屉|Close drawer/i.test(b.getAttribute('aria-label') || ''))
      await act(async () => { closeCardDrawerBtn?.click() })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]'), null)

      const launchWrap = runCard.querySelector('.omnimux-social-acc-launch-wrap')
      const launchBtn = launchWrap?.querySelector('.omnimux-social-acc-launch-btn')
      assert.ok(launchWrap && launchBtn)
      assert.equal(launchBtn.textContent, '启动')

      const styleText = document.getElementById('omnimux-social-styles')?.textContent || ''
      assert.ok(styleText.includes('.omnimux-social-acc-launch-wrap'))
      assert.ok(styleText.includes('opacity: 0'))
      assert.ok(styleText.includes('pointer-events: none'))
      assert.ok(styleText.includes('.omnimux-social-acc-lead-check'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:hover .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check'))
      assert.ok(styleText.includes('.omnimux-social-acc-card[data-selected="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check'))
      assert.ok(styleText.includes('.omnimux-social-card-grid[data-selecting="true"] .omnimux-social-acc-lead[data-selectable="true"] .omnimux-social-acc-lead-check'))
      assert.ok(styleText.includes('.omnimux-social-acc-copy'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:hover .omnimux-social-acc-copy'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-copy'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:hover .omnimux-social-acc-launch-wrap'))
      assert.ok(styleText.includes('.omnimux-social-acc-card:has(:focus-visible) .omnimux-social-acc-launch-wrap'))
      assert.ok(styleText.includes('.omnimux-social-acc-card[data-menu-open="true"] .omnimux-social-acc-launch-wrap'))
      assert.ok(styleText.includes('@media (hover: none)'))
      assert.equal(/transition:\s*all\b/i.test(styleText), false, 'transition: all must remain forbidden')

      // Open overflow menu on running card and verify separators + disabled rerandomize + data-menu-open sync
      const runMenuBtn = host.querySelector('[data-account-menu="acc_run"]')
      assert.ok(runMenuBtn)
      assert.equal(runCard.hasAttribute('data-menu-open'), false)
      assert.equal(runMenuBtn.getAttribute('aria-expanded'), 'false')
      await act(async () => { runMenuBtn.click() })
      await flushUi()
      assert.equal(runCard.getAttribute('data-menu-open'), 'true')
      assert.equal(runMenuBtn.getAttribute('aria-expanded'), 'true')
      assert.equal(document.querySelectorAll('[role="separator"]').length, 2)
      const menuStop = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === zh.stopBrowser)
      const menuRerand = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === zh.menuRandomizeFingerprint)
      assert.ok(menuStop && menuRerand)
      assert.equal(menuRerand.disabled, true)
      await act(async () => { menuStop.click() })
      await flushUi()
      assert.equal(runCard.hasAttribute('data-menu-open'), false)
      assert.equal(runMenuBtn.getAttribute('aria-expanded'), 'false')
      assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url.endsWith('/accounts/acc_run/stop')))

      // Open overflow menu on idle card and trigger probe + detect_suite + rerandomize + archive + delete confirm
      const triggerMenuAndClick = async (accountId, label) => {
        const btn = host.querySelector(`[data-account-menu="${accountId}"]`)
        await act(async () => { btn.click() })
        await flushUi()
        const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === label)
        assert.ok(item, `Missing menu item "${label}"`)
        await act(async () => { item.click() })
        await flushUi()
      }

      await triggerMenuAndClick('acc_idle', zh.probeLogin)
      assert.ok(apiCalls.some((c) => c.url.endsWith('/accounts/acc_idle/probe-login')))

      await triggerMenuAndClick('acc_idle', zh.menuFingerprintCheck)
      assert.ok(apiCalls.some((c) => c.url.endsWith('/profiles/manage') && c.body?.action === 'detect_suite' && c.body?.profileId === 'prof_idle'))

      await triggerMenuAndClick('acc_idle', zh.menuRandomizeFingerprint)
      assert.ok(apiCalls.some((c) => c.url.endsWith('/profiles/manage') && c.body?.action === 'rerandomize' && c.body?.profileId === 'prof_idle'))

      await triggerMenuAndClick('acc_idle', zh.menuArchiveAccount)
      assert.ok(apiCalls.some((c) => c.method === 'PATCH' && c.url.endsWith('/accounts/acc_idle') && c.body?.status === 'archived'))

      // Open drawer via '账号详情', edit basic info, save
      await triggerMenuAndClick('acc_run', zh.inspectorTitle)
      const nameInput = document.querySelector(`input[aria-label="${zh.fieldDisplayName}"]`)
      const groupInput = document.querySelector(`input[aria-label="${zh.fieldGroup}"]`)
      const notesInput = document.querySelector(`input[aria-label="${zh.fieldNotes}"]`)
      assert.ok(nameInput && groupInput && notesInput)
      await act(async () => {
        setInputVal(nameInput, 'US Studio Updated')
        setInputVal(groupInput, 'vip-launch')
        setInputVal(notesInput, 'ready for Q4')
      })
      await flushUi()
      const saveBasicBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.save)
      assert.equal(saveBasicBtn.disabled, false)
      await act(async () => { saveBasicBtn.click() })
      await flushUi()
      assert.ok(apiCalls.some((c) => c.method === 'PATCH' && c.url.endsWith('/accounts/acc_run') && c.body?.displayName === 'US Studio Updated' && c.body?.group === 'vip-launch' && c.body?.notes === 'ready for Q4'))

      const drawerSwitch = document.querySelector('[data-drawer-agent-toggle="acc_run"]')
      assert.ok(drawerSwitch)
      assert.equal(drawerSwitch.getAttribute('role'), 'switch')
      assert.equal(drawerSwitch.classList.contains('omnimux-social-switch'), true)
      assert.equal(drawerSwitch.getAttribute('aria-checked'), 'true')
      await act(async () => { drawerSwitch.click() })
      await flushUi()
      assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url.endsWith('/accounts/acc_run/agent-usable') && c.body?.agent_usable === false))
      assert.equal(document.querySelector('[data-drawer-agent-toggle="acc_run"]')?.getAttribute('aria-checked'), 'false')

      const closeBtn = [...document.querySelectorAll('button')].find((b) => b.textContent === zh.close || b.getAttribute('aria-label') === zh.close)
      await act(async () => { closeBtn?.click() })
      await flushUi()

      // Re-login menu action opens drawer and starts forceReauth login session
      await triggerMenuAndClick('acc_run', zh.reloginClearCookies)
      assert.ok(apiCalls.some((c) => c.method === 'POST' && c.url.endsWith('/accounts/login/start') && c.body?.accountId === 'acc_run' && c.body?.forceReauth === true))

      // Delete action from card menu opens ConfirmModal and deletes only on confirm
      await triggerMenuAndClick('acc_idle', zh.deleteAccount)
      const dialog = document.querySelector('[role="dialog"]')
      assert.ok(dialog && dialog.textContent.includes('@brand_x'))
      const confirmDeleteBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === zh.deleteAccount)
      assert.ok(confirmDeleteBtn)
      await act(async () => { confirmDeleteBtn.click() })
      await flushUi()
      assert.ok(apiCalls.some((c) => c.method === 'DELETE' && c.url.endsWith('/accounts/acc_idle')))

      assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
