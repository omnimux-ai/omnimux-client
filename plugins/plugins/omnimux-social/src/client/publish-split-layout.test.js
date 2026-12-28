import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { en, zh } from './locales.js'
import {
  buildSubmissionGroups,
  createEmptyBatchDraft,
  resolveAccountEffectiveDraft,
  resolveBatchCapabilities,
  validateAccountDraft,
} from './publish-draft-state.js'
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

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function setReactInputValue(el, value) {
  const proto = el.tagName === 'TEXTAREA'
    ? dom.window.HTMLTextAreaElement.prototype
    : dom.window.HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

describe('Left-Right Split Publish Page & Slide-Over Account Selector Drawer', () => {
  it('computes cross-platform batch capabilities, per-account overrides, validation issues, and grouped payloads purely', () => {
    const tt = { id: 'acc_tt', platform: 'tiktok', displayName: 'TT Main', handle: '@tt' }
    const xhs = { id: 'acc_xhs', platform: 'xhs', displayName: 'XHS Note', handle: '@xhs' }
    const xAcc = { id: 'acc_x', platform: 'x', displayName: 'X Post', handle: '@x' }

    const batch = {
      ...createEmptyBatchDraft('tiktok'),
      mode: 'video',
      title: '这是一个二十五个字以上的测试标题用于触发小红书超限限制检查',
      caption: 'Body text',
      visibility: 'private',
      mediaItems: [
        { sha256: 'v'.repeat(64), kind: 'video', fileName: 'clip.mp4', bytes: 1024 },
        { sha256: 'i'.repeat(64), kind: 'image', fileName: 'pic.png', bytes: 512 },
      ],
    }

    const batchCaps = resolveBatchCapabilities([tt, xhs, xAcc], 'text')
    assert.deepEqual(batchCaps.modes, ['video', 'image', 'text'])
    assert.deepEqual(batchCaps.visibilities, ['public'])
    assert.equal(batchCaps.incompatibleModeAccounts.length, 2)

    // Without override, XHS title exceeds 20-char limit while TT passes
    const xhsVal = validateAccountDraft(xhs, resolveAccountEffectiveDraft(xhs, batch, {}))
    assert.equal(xhsVal.valid, false)
    assert.deepEqual(xhsVal.issues, ['title_over_limit'])

    // Adding a second TikTok account shares group with first TT; overriding XHS creates independent valid group
    const tt2 = { id: 'acc_tt2', platform: 'tiktok', displayName: 'TT Two', handle: '@tt2' }
    const overrides = { acc_xhs: { title: '精简后短标题' } }
    const groups = buildSubmissionGroups([tt, tt2, xhs, xAcc], batch, overrides)
    assert.equal(groups.length, 3)

    const ttGroup = groups.find((g) => g.platform === 'tiktok')
    assert.deepEqual(ttGroup.accountIds, ['acc_tt', 'acc_tt2'])
    assert.deepEqual(ttGroup.payload.mediaHashes, ['v'.repeat(64)], 'video mode strips image attachments')

    const xhsGroup = groups.find((g) => g.platform === 'xhs')
    assert.equal(xhsGroup.payload.title, '精简后短标题')
    assert.equal(xhsGroup.payload.visibility, 'private')

    const xGroup = groups.find((g) => g.platform === 'x')
    assert.equal(xGroup.payload.visibility, 'public', 'X clamps unsupported private visibility down to public')
  })

  it('opens drawer from records before entering compose, stays on records on cancel, selects across platforms, edits per-account overrides, and submits grouped drafts cleanly', async () => {
    const prevFetch = globalThis.fetch
    const draftCalls = []
    const launchCalls = []
    let failSecondGroup = false

    const accounts = [
      { id: 'acc_xhs', platform: 'xhs', displayName: 'AI海外社媒获客', handle: '@xhs_ai', profileId: 'p_xhs', profileName: 'xhs-p1', status: 'active', loginState: 'expired' },
      { id: 'acc_tt1', platform: 'tiktok', displayName: '海外社媒营销老钟', handle: '@tt_zhong', profileId: 'p_tt1', profileName: 'tt-p1', status: 'active', loginState: 'logged_in' },
      { id: 'acc_tt2', platform: 'tiktok', displayName: '品牌出海备号', handle: '@tt_brand', profileId: 'p_tt2', status: 'active', loginState: 'logged_in' },
    ]
    const initialRecords = [
      { id: 'rec_0', platform: 'tiktok', title: 'Existing Publish', caption: 'Done', status: 'published', media: [], tasks: [{ id: 't0', accountId: 'acc_tt1', handle: '@tt_zhong', status: 'published' }] },
    ]

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true, path: '/mock/fury-agent' },
            core: { installed: true, path: '/mock/chrome' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: accounts.length, loggedInAccounts: 2, agentUsableAccounts: 3, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts/') && url.endsWith('/launch')) {
        launchCalls.push(url)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/accounts')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts }) }
      }
      if (url.includes('/publish/media/upload')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: { sha256: 'v'.repeat(64), ext: '.mp4', kind: 'video', mimeType: 'video/mp4', fileName: 'clip.mp4', bytes: 4096 },
          }),
        }
      }
      if (url.includes('/publish/records') && init.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'))
        draftCalls.push(body)
        if (failSecondGroup && draftCalls.length === 2) {
          return { ok: false, status: 500, text: async () => JSON.stringify({ message: 'Simulated group 2 failure' }) }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: { id: `pub_${draftCalls.length}`, ...body, status: 'draft', tasks: [] } }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: initialRecords }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // Navigate to Publish tab -> 发布记录 sub-tab
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsSubTab)
      await act(async () => { recordsSubTab.click() })
      await flushUi()
      assert.ok(host.textContent.includes('Existing Publish'))

      // Clicking New Post slides out right drawer WITHOUT leaving records
      const newPostBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubAddDraft)
      await act(async () => { newPostBtn.click() })
      await flushUi()
      let drawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(drawer)
      assert.ok(host.textContent.includes('Existing Publish'), 'records stay behind open drawer until confirmed')

      // Canceling stays on records
      const cancelDrawerBtn = [...drawer.closest('[role="dialog"]').querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelDrawerBtn.click() })
      await flushUi()
      assert.equal(host.querySelector('.omnimux-social-pub-accounts-rail'), null)

      // Open drawer again -> verify platform search + Select All visible on TikTok + multi-platform selection
      await act(async () => { newPostBtn.click() })
      await flushUi()
      drawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(drawer)

      // Search platform -> filter to TikTok
      const platSearch = drawer.querySelector(`input[placeholder="${zh.pubDrawerSearchPlatforms}"]`)
      await act(async () => { setReactInputValue(platSearch, 'TikTok') })
      await flushUi()
      assert.ok(drawer.querySelector('[data-drawer-platform="tiktok"]'))
      assert.equal(drawer.querySelector('[data-drawer-platform="xhs"]'), null)
      await act(async () => { setReactInputValue(platSearch, '') })
      await flushUi()

      // Select All visible TikTok accounts (2 accounts)
      await act(async () => { drawer.querySelector('[data-drawer-platform="tiktok"]').click() })
      await flushUi()
      const selectAllCheckbox = drawer.querySelector('.omnimux-social-drawer-select-all input[type="checkbox"]')
      await act(async () => { selectAllCheckbox.click() })
      await flushUi()
      assert.ok(drawer.closest('[role="dialog"]').textContent.includes(zh.pubDrawerSelectedCount.replace('{n}', '2')))

      // Add XHS account across platforms
      await act(async () => { drawer.querySelector('[data-drawer-platform="xhs"]').click() })
      await flushUi()
      await act(async () => { drawer.querySelector('[data-account-id="acc_xhs"] input[type="checkbox"]').click() })
      await flushUi()
      assert.ok(drawer.closest('[role="dialog"]').textContent.includes(zh.pubDrawerSelectedCount.replace('{n}', '3')))

      // Confirm -> closes drawer & enters left-right split layout with 3 accounts
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()
      const rail = host.querySelector('.omnimux-social-pub-accounts-rail')
      assert.ok(rail)
      assert.ok(rail.querySelector('.omnimux-social-search-full'))
      assert.equal(rail.querySelectorAll('[data-rail-account-id]').length, 3)

      // Conditional Auth Warning Banner renders because acc_xhs is expired & single affected account triggers openBrowser
      const alertBanner = host.querySelector('.omnimux-social-pub-auth-alert')
      assert.ok(alertBanner)
      assert.ok(alertBanner.textContent.includes(zh.pubAuthAlertTitle.replace('{n}', '1')))
      const openWinBtn = [...alertBanner.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.openBrowser)
      assert.ok(openWinBtn)
      await act(async () => { openWinBtn.click() })
      await flushUi()
      assert.equal(launchCalls.length, 1)

      // Attach valid video clip via drop event on upload zone, then typing over 20 chars in Batch marks XHS row as Title Too Long and disables submit
      const fileInput1 = host.querySelector('input[type="file"]')
      const videoFile1 = new dom.window.File(['mp4'], 'clip.mp4', { type: 'video/mp4' })
      const dropEvt1 = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      dropEvt1.dataTransfer = { files: [videoFile1] }
      await act(async () => { fileInput1.parentElement.dispatchEvent(dropEvt1) })
      await flushUi()
      await act(async () => {
        setReactInputValue(host.querySelector('#omx-pub-title'), '超过二十个字符的标题会自动标红提醒小红书超限')
        setReactInputValue(host.querySelector('#omx-pub-caption'), '多账号同步正文')
      })
      await flushUi()
      assert.equal(
        rail.querySelector('[data-rail-account-id="acc_xhs"] .omnimux-social-account-status')?.textContent,
        zh.pubIssueTitleTooLong,
      )
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      assert.equal(saveBtn.disabled, true)

      // Click XHS row to edit standalone short title -> fixes constraint & adds Custom badge
      await act(async () => { rail.querySelector('[data-rail-account-id="acc_xhs"] .omnimux-social-pub-rail-select').click() })
      await flushUi()
      assert.equal(rail.querySelector('[data-rail-account-id="acc_xhs"]').getAttribute('data-active'), 'true')
      await act(async () => { setReactInputValue(host.querySelector('#omx-pub-title'), '小红书专属短标题') })
      await flushUi()
      assert.ok(rail.querySelector('[data-rail-account-id="acc_xhs"]').textContent.includes(zh.pubCustomTag))
      assert.equal(saveBtn.disabled, false)

      // Partial failure check: group 1 succeeds, group 2 fails -> removes only succeeded account(s), keeps remaining
      failSecondGroup = true
      await act(async () => { saveBtn.click() })
      await flushUi()
      assert.equal(draftCalls.length, 2)
      // Since acc_xhs was selected first in CLEANED IDs? Wait: TikTok (acc_tt1, acc_tt2) were pushed before XHS! So group 1 (acc_tt1 + acc_tt2) succeeded and only acc_xhs stays!
      assert.equal(rail.querySelectorAll('[data-rail-account-id]').length, 1)
      assert.ok(rail.querySelector('[data-rail-account-id="acc_xhs"]'))

      // Retry remaining XHS draft -> succeeds cleanly & switches to Records
      failSecondGroup = false
      await act(async () => { saveBtn.click() })
      await flushUi()
      assert.equal(draftCalls.length, 3)
      assert.equal(draftCalls[2].platform, 'xhs')
      assert.equal(draftCalls[2].title, '小红书专属短标题')
      assert.ok(host.textContent.includes('Existing Publish'))

      // Verify platform brand color & non-stretching search field in reopened drawer
      const reopenNewPostBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubAddDraft)
      await act(async () => { reopenNewPostBtn.click() })
      await flushUi()
      const reopenDrawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(reopenDrawer.querySelector('.omnimux-social-acc-drawer-plat-col .omnimux-social-search-full'))
      assert.ok(reopenDrawer.querySelector('[data-drawer-platform="xhs"] .omnimux-social-acc-drawer-plat-icon')?.style.getPropertyValue('--stage-social-plat-bg'))
      const cancelReopen = [...reopenDrawer.closest('[role="dialog"]').querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelReopen?.click() })
      await flushUi()

      // Verify zero middot / zero forbidden copy / valid drawer & sticky CSS rules
      for (const val of [...Object.values(zh), ...Object.values(en)]) {
        assert.equal(val.includes('·'), false)
      }
      assert.ok(STYLES.includes('.omnimux-social-acc-drawer-split'))
      assert.ok(STYLES.includes('.omnimux-social-pub-auth-alert'))
      assert.ok(STYLES.includes('--dsw-alias-interactive-bg-hover-danger'))
      assert.ok(STYLES.includes('.omnimux-social-search-full.omnimux-social-search-full'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('clamps narrowed batch visibility to public when combining private-capable and public-only platforms and keeps record drawer preview styles', async () => {
    const prevFetch = globalThis.fetch
    const draftCalls = []
    const accounts = [
      { id: 'acc_tt', platform: 'tiktok', displayName: 'TT Main', handle: '@tt_main', status: 'active', loginState: 'logged_in' },
      { id: 'acc_x', platform: 'x', displayName: 'X Main', handle: '@x_main', status: 'active', loginState: 'logged_in' },
    ]
    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true, path: '/mock/fury-agent' },
            core: { installed: true, path: '/mock/chrome' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: accounts.length, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts }) }
      if (url.includes('/publish/media/upload')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: { sha256: 'v'.repeat(64), ext: '.mp4', kind: 'video', mimeType: 'video/mp4', fileName: 'clip.mp4', bytes: 4096 },
          }),
        }
      }
      if (url.includes('/publish/records') && init.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'))
        draftCalls.push(body)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, record: { id: `pub_${draftCalls.length}`, ...body, status: 'draft', tasks: [] } }) }
      }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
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

      // Pick TikTok only -> set batch visibility to Private
      const drawer1 = document.querySelector('[data-account-drawer="true"]')
      await act(async () => { drawer1.querySelector('[data-account-id="acc_tt"] input[type="checkbox"]').click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()

      const visTrigger = host.querySelector('.omnimux-social-pub-settings-grid button[aria-label]')
      await act(async () => { visTrigger.click() })
      await flushUi()
      const privOpt = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.includes(zh.pubVisPrivate))
      assert.ok(privOpt, 'Private option must be available for TikTok-only video batch')
      await act(async () => { privOpt.click() })
      await flushUi()

      // Reopen drawer and add X (public-only) -> batch visibility must clamp down to public matching UI
      await act(async () => { host.querySelector('[data-open-account-drawer="true"]').click() })
      await flushUi()
      const drawer2 = document.querySelector('[data-account-drawer="true"]')
      await act(async () => { drawer2.querySelector('[data-account-id="acc_x"] input[type="checkbox"]').click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()

      const fileInput2 = host.querySelector('input[type="file"]')
      const videoFile2 = new dom.window.File(['mp4'], 'clip.mp4', { type: 'video/mp4' })
      const dropEvt2 = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      dropEvt2.dataTransfer = { files: [videoFile2] }
      await act(async () => { fileInput2.parentElement.dispatchEvent(dropEvt2) })
      await flushUi()
      await act(async () => { setReactInputValue(host.querySelector('#omx-pub-caption'), 'Cross platform clamped check') })
      await flushUi()
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubSubmitCreate)
      await act(async () => { saveBtn.click() })
      await flushUi()

      assert.equal(draftCalls.length, 2)
      assert.equal(draftCalls[0].visibility, 'public')
      assert.equal(draftCalls[1].visibility, 'public')

      for (const cls of [
        '.omnimux-social-preview-img',
        '.omnimux-social-preview-video',
        '.omnimux-social-preview-tags',
        '.omnimux-social-preview-tag',
        '.omnimux-social-stage .omnimux-social-pub-batch-btn',
        '.omnimux-social-acc-drawer .omnimux-social-acc-drawer-plat-btn',
        '.omnimux-social-pub-rail-divider',
        '.omnimux-social-pub-rail-count',
        '.omnimux-social-crop-presets .omnimux-social-seg-btn',
      ]) {
        assert.ok(STYLES.includes(cls), `expected stylesheet rule ${cls}`)
      }
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('keeps a single Select Accounts CTA across empty/populated states, omits zero-count copy, and suppresses pure-white double strokes in STYLES', async () => {
    const prevFetch = globalThis.fetch
    const accounts = [
      { id: 'acc_tt', platform: 'tiktok', displayName: 'TT One', handle: '@tt_one', status: 'active', loginState: 'logged_in' },
      { id: 'acc_xhs', platform: 'xhs', displayName: 'XHS Two', handle: '@xhs_two', status: 'active', loginState: 'logged_in' },
    ]
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            driver: 'pibrowse',
            platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
            agent: { installed: true, path: '/mock/fury-agent' },
            core: { installed: true, path: '/mock/chrome' },
            widevine: { available: false },
            sidecar: { running: true, state: 'running' },
            mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
            accountStats: { accountsTotal: accounts.length, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts }) }
      if (url.includes('/publish/records')) return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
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

      // Dismiss initial drawer to inspect 0-account empty state
      const drawer = document.querySelector('[data-account-drawer="true"]')
      const cancelDrawerBtn = [...drawer.closest('[role="dialog"]').querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelDrawerBtn.click() })
      await flushUi()

      assert.equal(host.querySelectorAll('[data-open-account-drawer="true"]').length, 1, 'empty state must show exactly one Select Accounts CTA')
      assert.ok(host.querySelector('.omnimux-social-pub-rail-empty .omnimux-social-pub-rail-empty-title'))
      assert.ok(host.querySelector('.omnimux-social-pub-rail-divider'))
      assert.equal(host.querySelector('.omnimux-social-pub-rail-count'), null)
      assert.equal(host.textContent.includes(zh.pubRailCount.replace('{n}', '0')), false, 'must omit redundant 0-account rail count')
      assert.equal(host.textContent.includes(zh.pubContextBatchDesc.replace('{n}', '0')), false, 'must omit redundant 0-account context line')
      const subTabList = host.querySelector('.omnimux-social-pub-subbar [role="tablist"]')
      assert.ok(subTabList)
      assert.equal(subTabList.className.includes('sm'), false, 'publish subtabs must use default 32px size')

      // Select 2 accounts -> single CTA moves to header and inline count pill appears
      await act(async () => { host.querySelector('[data-open-account-drawer="true"]').click() })
      await flushUi()
      const reopened = document.querySelector('[data-account-drawer="true"]')
      await act(async () => {
        reopened.querySelector('[data-account-id="acc_tt"] input[type="checkbox"]').click()
        reopened.querySelector('[data-account-id="acc_xhs"] input[type="checkbox"]').click()
      })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]').click() })
      await flushUi()

      assert.equal(host.querySelectorAll('[data-open-account-drawer="true"]').length, 1, 'populated rail must keep a single header Select Accounts CTA')
      const countPill = host.querySelector('.omnimux-social-pub-rail-count')
      assert.equal(countPill?.textContent?.trim(), '2')
      assert.equal(countPill?.getAttribute('aria-label'), zh.pubRailCount.replace('{n}', '2'))

      // Stylesheet regression checks against double-stroked brand-primary borders & ghost inset shadows
      const batchActiveMatch = STYLES.match(/\.omnimux-social-pub-batch-btn\[aria-pressed="true"\][^{]*\{([^}]*)\}/)
      assert.ok(batchActiveMatch)
      assert.ok(batchActiveMatch[1].includes('box-shadow: none;'))
      assert.ok(batchActiveMatch[1].includes('border-color: var(--dsw-alias-border-l2);'))
      assert.equal(batchActiveMatch[1].includes('--dsw-alias-brand-primary'), false)

      const railItemActiveMatch = STYLES.match(/\.omnimux-social-pub-rail-item\[data-active="true"\]\s*\{([^}]*)\}/)
      assert.ok(railItemActiveMatch)
      assert.ok(railItemActiveMatch[1].includes('border-color: var(--dsw-alias-border-l2);'))
      assert.ok(railItemActiveMatch[1].includes('background: var(--dsw-alias-interactive-bg-active);'))
      assert.equal(railItemActiveMatch[1].includes('--dsw-alias-brand-primary'), false)

      const segActiveMatch = STYLES.match(/\.omnimux-social-crop-presets \.omnimux-social-seg-btn\[aria-pressed="true"\][^{]*\{([^}]*)\}/)
      assert.ok(segActiveMatch)
      assert.ok(segActiveMatch[1].includes('box-shadow: none;'))

      const railHeaderMatch = STYLES.match(/\.omnimux-social-pub-rail-head\s*\{([^}]*)\}/)
      assert.ok(railHeaderMatch, 'expected .omnimux-social-pub-rail-head rule')
      assert.ok(railHeaderMatch[1].includes('flex-wrap: wrap;'), 'rail header must wrap gracefully on narrow viewports or long locale copy')

      const railTitleMatch = STYLES.match(/\.omnimux-social-pub-rail-title\s*\{([^}]*)\}/)
      assert.ok(railTitleMatch, 'expected .omnimux-social-pub-rail-title rule')
      assert.ok(railTitleMatch[1].includes('white-space: nowrap;'), 'rail title must stay single-line')

      const activeCustomTagMatch = STYLES.match(/\.omnimux-social-pub-rail-item\[data-active="true"\]\s+\.omnimux-social-pub-custom-tag\s*\{([^}]*)\}/)
      assert.ok(activeCustomTagMatch, 'expected active custom tag contrast override rule')
      assert.ok(activeCustomTagMatch[1].includes('background: var(--dsw-alias-bg-layer-1);'), 'active custom tag must use layer-1 background for contrast')
      assert.ok(activeCustomTagMatch[1].includes('color: var(--dsw-alias-label-primary);'), 'active custom tag must use primary label color for contrast')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
