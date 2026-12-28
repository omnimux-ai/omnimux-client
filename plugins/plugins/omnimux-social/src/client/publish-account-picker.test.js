import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createAccountsStore } from '../accounts/store.js'
import { createLoginFlowManager, extractIdentityFromSnapshot } from '../accounts/login-flow.js'
import { STYLES } from './styles.js'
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

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const { PublishAccountAvatar, PublishAccountPicker } = loadClientModule('./PublishAccountPicker.jsx')
const { resolvePlatformInfo } = loadClientModule('./platforms.js')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('Publish account selector UI, avatar capture & store persistence', () => {
  it('renders avatar + platform badge, nickname, and uniform status while omitting profile container metadata', async () => {
    const prevFetch = globalThis.fetch
    const avatarPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const sampleAccounts = [
      {
        id: 'acc_tt_named',
        platform: 'tiktok',
        handle: '@global_channel',
        displayName: 'Global Brand Lab',
        avatarUrl: 'https://cdn.example.invalid/avatar-tt.jpg',
        profileId: 'prof_secret_01',
        profileName: 'tiktok-container-01',
        proxyLabel: '198.51.100.12:8080',
        group: 'Core Team',
        status: 'active',
        loginState: 'logged_in',
      },
      {
        id: 'acc_tt_blank',
        platform: 'tiktok',
        handle: '@',
        displayName: '',
        avatarUrl: null,
        profileId: 'prof_secret_02',
        profileName: 'tiktok-container-02',
        status: 'active',
        loginState: 'needs_login',
      },
      {
        id: 'acc_xhs_exp',
        platform: 'xhs',
        handle: '@redbook_studio',
        displayName: 'AI 创作笔记',
        avatarUrl: avatarPng,
        profileId: 'prof_xhs_01',
        profileName: 'xhs-container-01',
        status: 'active',
        loginState: 'expired',
      },
      {
        id: 'acc_x_susp',
        platform: 'x',
        handle: '@signal_x',
        displayName: '',
        avatarUrl: null,
        profileId: null,
        profileName: null,
        status: 'active',
        loginState: 'suspended',
      },
    ]

    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl || '')
      if (url.endsWith('/overview')) {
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
            accountStats: { accountsTotal: sampleAccounts.length, loggedInAccounts: 1, agentUsableAccounts: 4, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: ['Core Team'], accounts: sampleAccounts }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [], profiles: [], proxies: [] }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()
      const composeSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      assert.ok(composeSubTab)
      await act(async () => { composeSubTab.click() })
      await flushUi()

      // Entering compose with zero selected accounts opens right slide-over account selector drawer in document.body
      const drawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(drawer, 'account selector drawer must open before entering compose workspace')
      await act(async () => { drawer.querySelector('[data-drawer-platform="tiktok"]')?.click() })
      await flushUi()

      const grid = drawer.querySelector('.omnimux-social-pub-account-grid')
      assert.ok(grid, 'publish account picker grid renders inside drawer')
      const cards = [...grid.querySelectorAll('.omnimux-social-account-check')]
      assert.equal(cards.length, 2, 'filters to active TikTok accounts')

      const namedCard = grid.querySelector('[data-account-id="acc_tt_named"]')
      assert.ok(namedCard)
      const avatarImg = namedCard.querySelector('img.omnimux-social-account-avatar-img')
      assert.equal(avatarImg?.getAttribute('src'), 'https://cdn.example.invalid/avatar-tt.jpg')
      const badge = namedCard.querySelector('[data-platform-badge="tiktok"]')
      assert.ok(badge && badge.querySelector('svg'))
      assert.equal(namedCard.querySelector('.omnimux-social-account-name')?.textContent, 'Global Brand Lab')
      const namedStatus = namedCard.querySelector('.omnimux-social-account-status')
      assert.equal(namedStatus?.getAttribute('data-tone'), 'success')
      assert.equal(namedStatus?.textContent, zh.loginLoggedIn)
      assert.equal(namedCard.textContent.includes('tiktok-container-01'), false, 'must hide fingerprint container name')
      assert.equal(namedCard.textContent.includes('prof_secret_01'), false, 'must hide profileId')
      assert.equal(namedCard.textContent.includes('198.51.100.12'), false, 'must hide proxyLabel')
      assert.equal(namedCard.textContent.includes('Core Team'), false, 'must hide group name')
      assert.equal(namedCard.textContent.includes(zh.unassigned), false, 'must not show unassigned pill')

      const blankCard = grid.querySelector('[data-account-id="acc_tt_blank"]')
      assert.ok(blankCard)
      assert.equal(blankCard.querySelector('.omnimux-social-account-name')?.textContent, zh.accountUnnamed)
      assert.ok(blankCard.querySelector('.omnimux-social-account-avatar-fallback svg'), 'bare unnamed handle falls back to silhouette SVG')
      const blankStatus = blankCard.querySelector('.omnimux-social-account-status')
      assert.equal(blankStatus?.getAttribute('data-tone'), 'warn')
      assert.equal(blankStatus?.textContent, zh.loginNeedsLogin)
      assert.equal(blankCard.textContent.includes('tiktok-container-02'), false)

      // Toggle selection using existing checkbox selector contract
      const checkbox = namedCard.querySelector('input[type="checkbox"]')
      assert.equal(namedCard.getAttribute('data-selected'), 'false')
      await act(async () => { checkbox.click() })
      await flushUi()
      assert.equal(namedCard.getAttribute('data-selected'), 'true')

      // Switch platform to Xiaohongshu -> checks image data URI avatar + expired error tone
      await act(async () => { drawer.querySelector('[data-drawer-platform="xhs"]').click() })
      await flushUi()
      const xhsCard = drawer.querySelector('[data-account-id="acc_xhs_exp"]')
      assert.ok(xhsCard)
      assert.equal(xhsCard.querySelector('img.omnimux-social-account-avatar-img')?.getAttribute('src'), avatarPng)
      assert.ok(xhsCard.querySelector('[data-platform-badge="xhs"]'))
      assert.equal(xhsCard.querySelector('.omnimux-social-account-status')?.getAttribute('data-tone'), 'error')
      assert.equal(xhsCard.querySelector('.omnimux-social-account-status')?.textContent, zh.loginExpired)

      // Switch to X -> handle fallback & suspended status
      await act(async () => { drawer.querySelector('[data-drawer-platform="x"]').click() })
      await flushUi()
      const xCard = drawer.querySelector('[data-account-id="acc_x_susp"]')
      assert.equal(xCard.querySelector('.omnimux-social-account-name')?.textContent, '@signal_x')
      assert.equal(xCard.querySelector('.omnimux-social-account-avatar-fallback')?.textContent, 'S')
      assert.equal(xCard.querySelector('.omnimux-social-account-status')?.getAttribute('data-tone'), 'error')
      assert.equal(xCard.querySelector('.omnimux-social-account-status')?.textContent, zh.loginSuspended)

      // Confirm selected TikTok account -> closes drawer and populates left accounts rail
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]')?.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-pub-accounts-rail [data-rail-account-id="acc_tt_named"]'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('handles avatar image error fallback/reset, unknown loginState, and official platform color metadata', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(PublishAccountAvatar, {
          account: { id: 'a1', platform: 'tiktok', displayName: 'alpha Studio', handle: '@alpha', avatarUrl: 'https://cdn.example.invalid/bad.jpg' },
          label: 'alpha Studio',
        }))
      })
      const img = host.querySelector('img.omnimux-social-account-avatar-img')
      assert.ok(img)
      await act(async () => { img.dispatchEvent(new Event('error')) })
      const fallback = host.querySelector('.omnimux-social-account-avatar-fallback')
      assert.equal(fallback?.textContent, 'A', 'broken image falls back cleanly to uppercase monogram')

      await act(async () => {
        root.render(h(PublishAccountAvatar, {
          account: { id: 'a1', platform: 'tiktok', displayName: 'alpha Studio', handle: '@alpha', avatarUrl: 'https://cdn.example.invalid/good.jpg' },
          label: 'alpha Studio',
        }))
      })
      assert.ok(host.querySelector('img.omnimux-social-account-avatar-img'), 'avatar error resets when avatarUrl changes')

      const badge = host.querySelector('[data-platform-badge="tiktok"]')
      assert.ok(badge && resolvePlatformInfo('tiktok').color)

      // Neutral unknown loginState + unsafe javascript: and svg data: avatarUrl blocked + unrecognized platform defaults to unknown
      await act(async () => {
        root.render(h(PublishAccountPicker, {
          accounts: [
            {
              id: 'a_unk',
              platform: 'youtube',
              handle: '@channel_z',
              avatarUrl: 'javascript:alert(1)',
              loginState: 'unknown',
            },
            {
              id: 'a_svg',
              platform: 'threads',
              handle: '@threads_creator',
              avatarUrl: 'data:image/svg+xml;utf8,<svg/>',
              loginState: 'logged_in',
            },
            {
              id: 'a_wx',
              platform: 'wechat-channels',
              handle: '@wx_creator',
              loginState: 'logged_in',
            },
          ],
          selectedAccountIds: [],
          onToggleAccount: () => {},
          t: tZh,
        }))
      })
      assert.equal(host.querySelector('img'), null, 'disallowed javascript and svg data URLs must not render img')
      const threadsBadge = host.querySelector('[data-account-id="a_svg"] .omnimux-social-account-plat-badge')
      assert.equal(threadsBadge?.getAttribute('data-platform-badge'), 'unknown', 'unrecognized platform without brand hex uses unknown badge state')
      assert.equal(threadsBadge?.style.getPropertyValue('--stage-social-plat-bg'), '', 'unknown platform must not inject inline brand color')
      const wxBadge = host.querySelector('[data-account-id="a_wx"] .omnimux-social-account-plat-badge')
      assert.equal(wxBadge?.getAttribute('data-platform-badge'), 'wechat-channels')
      assert.ok(STYLES.includes('--dsw-alias-label-on-color'))
      assert.ok(STYLES.includes('--dsw-static-neutral-bluish-1000'))
      assert.ok(STYLES.includes('--dsw-alias-interactive-bg-hover-solid'))
      assert.ok(STYLES.includes('background-clip: padding-box;'))
      const unkStatus = host.querySelector('[data-account-id="a_unk"] .omnimux-social-account-status')
      assert.equal(unkStatus?.getAttribute('data-tone'), 'neutral')
      assert.equal(unkStatus?.textContent, zh.loginUnknown)

      assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
      for (const bundle of [zh, en]) {
        for (const [k, v] of Object.entries(bundle)) {
          assert.equal(String(v).includes('·'), false, `locale key "${k}" must not contain middot`)
        }
      }
    } finally {
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('persists validated avatarUrl in store and extracts optional avatarUrl during login detection', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'social-acc-avatar-'))
    try {
      const store = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
      const created = await store.create({
        platform: 'tiktok',
        handle: '@demo_tt',
        avatarUrl: '  https://cdn.example.invalid/tt.webp  ',
      })
      assert.equal(created.avatarUrl, 'https://cdn.example.invalid/tt.webp')

      const badCreated = await store.create({
        platform: 'x',
        handle: '@demo_x',
        avatarUrl: 'javascript:evil()',
      })
      assert.equal(badCreated.avatarUrl, null)

      const updated = await store.update(badCreated.id, { avatarUrl: 'https://cdn.example.invalid/x.jpg' })
      assert.equal(updated.avatarUrl, 'https://cdn.example.invalid/x.jpg')

      const cleared = await store.update(badCreated.id, { avatarUrl: '' })
      assert.equal(cleared.avatarUrl, null)

      const ttSnap = extractIdentityFromSnapshot({
        platform: 'tiktok',
        url: 'https://www.tiktok.com/@demo_tt',
        cookies: [{ name: 'sessionid', value: 'ok' }],
        dom: {
          extra: {
            tiktokUser: {
              uniqueId: 'demo_tt',
              nickName: 'Demo TT',
              uid: '9911',
              avatarUrl: 'https://p16.example.invalid/avatar.jpeg',
            },
          },
        },
      })
      assert.equal(ttSnap.avatarUrl, 'https://p16.example.invalid/avatar.jpeg')

      const ytSnap = extractIdentityFromSnapshot({
        platform: 'youtube',
        url: 'https://studio.youtube.com/channel/UC1',
        cookies: [{ name: 'SID', value: 'ok' }],
        dom: { ytAvatarPresent: true, ytAvatarSrc: 'https://yt3.example.invalid/photo.jpg', ytChannelName: '@DemoYT' },
      })
      assert.equal(ytSnap.avatarUrl, 'https://yt3.example.invalid/photo.jpg')

      const unsafeSnap = extractIdentityFromSnapshot({
        platform: 'x',
        url: 'https://x.com/home',
        cookies: [{ name: 'auth_token', value: 'ok' }],
        dom: { xProfileHref: '/demo_x', xAvatarSrc: 'data:text/html,<script>' },
      })
      assert.equal(unsafeSnap.avatarUrl, null)

      // Non-string object avatarThumb must not short-circuit creatorAvatarSrc fallback
      const objFallbackSnap = extractIdentityFromSnapshot({
        platform: 'tiktok',
        url: 'https://www.tiktok.com/@demo_obj',
        cookies: [{ name: 'sessionid', value: 'ok' }],
        dom: {
          creatorAvatarSrc: 'https://cdn.example.invalid/dom-fallback.jpg',
          extra: {
            tiktokUser: {
              uniqueId: 'demo_obj',
              nickName: 'Demo Obj',
              uid: '9912',
              avatarUrl: { nested: true },
            },
          },
        },
      })
      assert.equal(objFallbackSnap.avatarUrl, 'https://cdn.example.invalid/dom-fallback.jpg')

      // Post-settle final probe returning avatarUrl=null must preserve earlier captured avatarUrl
      let evalStep = 0
      const flowMgr = createLoginFlowManager({
        accountsStore: store,
        pollIntervalMs: 5,
        settleDelayMs: 5,
        defaultTimeoutMs: 3000,
        driver: {
          upsertProfile: async ({ name }) => ({ ok: true, profile: { id: 'prof_settle_check', name } }),
          openUrl: async () => ({ ok: true }),
          stopProfile: async () => ({ ok: true }),
          openCdpPage: async () => ({
            evalMain: async () => {
              evalStep += 1
              if (evalStep === 1) {
                return {
                  url: 'https://www.tiktok.com/@post_settle',
                  extra: {
                    tiktokUser: {
                      uniqueId: 'post_settle',
                      nickName: 'Post Settle',
                      uid: '777',
                      avatarUrl: 'https://p16.example.invalid/kept-avatar.png',
                    },
                  },
                }
              }
              return {
                url: 'https://www.tiktok.com/tiktokstudio',
                extra: {},
              }
            },
            getCookies: async () => [{ name: 'sessionid', value: 'sess_ok' }],
            dispose: async () => {},
          }),
        },
      })
      const loginRes = await flowMgr.startLogin({
        platform: 'tiktok',
        profileId: 'prof_settle_check',
        autoClose: true,
      }, { caller: 'ui' })
      const deadline = Date.now() + 2500
      let finishedSess = flowMgr.getSession(loginRes.session.id)
      while (finishedSess && !['completed', 'failed', 'timeout', 'cancelled', 'blocked'].includes(finishedSess.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
        finishedSess = flowMgr.getSession(loginRes.session.id)
      }
      assert.equal(finishedSess?.status, 'completed')
      assert.equal(finishedSess?.account?.avatarUrl, 'https://p16.example.invalid/kept-avatar.png')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
