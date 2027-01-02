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
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { en, zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'getComputedStyle',
  'sessionStorage',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ label, side, children }) => (
    label
      ? h('span', { 'data-tip-label': label, 'data-tip-side': side || 'top' }, children)
      : children
  ),
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h('div', { role: 'menu' }, items.filter((item) => item.type !== 'separator').map((item) => h('button', {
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
const tEn = (key) => (typeof en[key] === 'string' ? en[key] : key)
const zhEntries = new Map(Object.entries(zh))
const tZh = (key) => {
  const value = zhEntries.get(key)
  return typeof value === 'string' ? value : key
}
const originalFetch = globalThis.fetch

async function flushUi(rounds = 12) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

async function waitForSelector(root, selector, maxRounds = 60) {
  for (let i = 0; i < maxRounds; i += 1) {
    const el = root.querySelector(selector)
    if (el) return el
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
  }
  return null
}

function makeFakeSeamState() {
  const state = {
    accounts: [],
    creatorInfoImpl: async () => ({
      creator_nickname: 'Studio Demo',
      creator_username: 'studio_demo',
      privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
      comment_disabled: false,
      duet_disabled: false,
      stitch_disabled: true,
      max_video_post_duration_sec: 600,
      can_post: true,
    }),
    presignCalls: [],
    putCalls: [],
    createPostCalls: [],
    getPostCalls: [],
    remotePosts: new Map(),
  }
  const seam = {
    listAccounts: async () => ({ accounts: state.accounts }),
    connectAccount: async () => ({ auth_url: 'https://www.tiktok.com/v2/auth/authorize/?client_key=demo' }),
    disconnectAccount: async ({ id }) => {
      state.accounts = state.accounts.filter((a) => String(a.id) !== String(id))
      return { ok: true }
    },
    creatorInfo: (args) => state.creatorInfoImpl(args),
    presignMedia: async (args) => {
      state.presignCalls.push(args)
      return {
        upload_url: 'https://upload.example.test/put/item-1',
        public_url: 'https://cdn.example.test/media/item-1',
        upload_method: 'PUT',
        headers: { 'If-None-Match': '*' },
      }
    },
    putPresignedMedia: async (args) => {
      state.putCalls.push(args)
      return { ok: true }
    },
    createPost: async (body, opts) => {
      state.createPostCalls.push({ body, opts })
      const postId = `remote_${state.createPostCalls.length}`
      state.remotePosts.set(postId, {
        id: postId,
        tiktok_status: 'PUBLISH_COMPLETE',
        published_url: 'https://www.tiktok.com/@studio_demo/video/123456',
      })
      return { id: postId, tiktok_status: 'PROCESSING_UPLOAD' }
    },
    getPost: async ({ id }) => {
      state.getPostCalls.push(id)
      return state.remotePosts.get(id) || { id, tiktok_status: 'PUBLISH_COMPLETE' }
    },
    getSeats: async () => ({ total: 5, used: state.accounts.length }),
    setAccountMeta: (id, patch, { caller }) => {
      assert.equal(caller, 'ui')
      const target = state.accounts.find((a) => String(a.id) === String(id))
      if (target) Object.assign(target, patch)
    },
  }
  return { state, seam }
}

const dirs = []
const disposables = []

async function mountApp(seam) {
  const dir = await mkdtemp(join(tmpdir(), 'omx-official-tt-e2e-'))
  dirs.push(dir)
  const lifecycleCleanups = []
  const ctx = {
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    tools: { register() {}, list: () => [] },
    webServer: { register: () => () => {} },
    get: (name) => (name === 'tools' ? ctx.tools : name === 'webServer' ? ctx.webServer : name === 'omnimuxOfficialSocial' ? seam : null),
    effect: (fn) => {
      const cleanup = fn()
      if (typeof cleanup === 'function') lifecycleCleanups.push(cleanup)
    },
  }
  const applied = apply(ctx, {
    releaseChannel: 'development',
    home: join(dir, 'home'),
    dshHome: join(dir, 'dsh'),
    platform: 'darwin',
  })
  const http = createHttpHandler(applied.dispatcher, ctx.logger)
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(String(url), 'http://127.0.0.1')
    const method = (init.method || 'GET').toUpperCase()
    const rawBody = init.body ? (typeof init.body === 'string' ? Buffer.from(init.body) : Buffer.from(init.body)) : Buffer.alloc(0)
    const parsedBody = rawBody.length > 0 && String(init.headers?.['Content-Type'] || '').includes('application/json')
      ? JSON.parse(rawBody.toString('utf8'))
      : undefined
    const res = await http.dispatch({
      method,
      url: `${parsed.pathname}${parsed.search}`,
      headers: init.headers || {},
      host: '127.0.0.1:4312',
      origin: 'http://127.0.0.1:4312',
      body: parsedBody,
      rawBody,
      fileName: init.headers?.['X-File-Name'] ? decodeURIComponent(init.headers['X-File-Name']) : 'media.mp4',
    })
    return new Response(JSON.stringify(res.body ?? {}), {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  const hostEl = document.createElement('div')
  document.body.appendChild(hostEl)
  const root = createRoot(hostEl)
  disposables.push(async () => {
    act(() => { root.unmount() })
    hostEl.remove()
    for (const fn of lifecycleCleanups) await fn()
    await applied.deviceDriver?.dispose?.()
    await applied.publishOrchestrator?.dispose?.({ waitMs: 500 })
  })
  return { applied, hostEl, root }
}

afterEach(async () => {
  globalThis.fetch = originalFetch
  dom.window.sessionStorage.clear()
  while (disposables.length > 0) {
    await disposables.pop()()
  }
  while (dirs.length > 0) {
    await rm(dirs.pop(), { recursive: true, force: true })
  }
})

describe('Official TikTok API channel & dual view modes E2E', () => {
  it('defaults fresh install to Clean Mode onboarding and toggles Local Matrix Extensions on and off', async () => {
    const { seam } = makeFakeSeamState()
    const { hostEl, root } = await mountApp(seam)

    act(() => {
      root.render(h(SocialStage, { t: tEn, visible: true, tab: { id: 'omnimux-social:workbench', meta: {} } }))
    })
    const onboarding = await waitForSelector(hostEl, '[data-official-onboarding="true"]')
    assert.ok(onboarding)
    const cleanTabs = [...hostEl.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')].map((el) => el.textContent.trim())
    assert.deepEqual(cleanTabs, ['Publishing', 'Accounts', 'Analytics'])
    const subTabs = [...hostEl.querySelectorAll('.omnimux-social-pub-subbar [role="tab"]')].map((el) => el.textContent.trim())
    assert.deepEqual(subTabs, ['Compose', 'Records'])
    assert.equal(hostEl.querySelector('[data-open-env-settings="true"]'), null)
    assert.equal(/video\.publish|user\.info\.basic|video\.upload/.test(hostEl.textContent), false)
    assert.match(hostEl.textContent, /Twinspace Labs LLC/)

    const gearBtn = hostEl.querySelector('[data-workspace-settings-trigger="true"]')
    assert.ok(gearBtn)
    await act(async () => { gearBtn.click() })
    await flushUi()
    assert.ok(hostEl.querySelector('[data-workspace-settings-popover="true"]'))

    const toggle = hostEl.querySelector('[data-toggle-local-matrix="true"]')
    assert.ok(toggle)
    assert.equal(toggle.getAttribute('aria-checked'), 'false')
    await act(async () => { toggle.click() })
    assert.ok(await waitForSelector(hostEl, '[data-open-env-settings="true"]'))
    await flushUi(10)
    const matrixTabs = [...hostEl.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')].map((el) => el.textContent.trim())
    assert.deepEqual(matrixTabs, ['Schedule', 'Analytics', 'Accounts', 'Warmup'])
    assert.ok(hostEl.querySelector('[data-open-env-settings="true"]'))

    const toggleBack = hostEl.querySelector('[data-toggle-local-matrix="true"]')
    await act(async () => { toggleBack.click() })
    await flushUi(10)
    for (let i = 0; i < 60 && hostEl.querySelector('[data-open-env-settings="true"]'); i += 1) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)) })
    }
    const restoredTabs = [...hostEl.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')].map((el) => el.textContent.trim())
    assert.deepEqual(restoredTabs, ['Publishing', 'Accounts', 'Analytics'])
    assert.equal(hostEl.querySelector('[data-open-env-settings="true"]'), null)
  })

  it('enforces TikTok compliance UX rules, publishes video with music_usage_confirmed=true, supports Photo mode, and blocks mixed channels', async () => {
    const { state, seam } = makeFakeSeamState()
    state.accounts = [{
      id: 101,
      username: 'studio_demo',
      display_name: 'Studio Demo',
      status: 'active',
      capabilities: { upload_draft: true, publish_direct: true, max_media_items: 1 },
      agent_usable: true,
    }]
    const { applied, hostEl, root } = await mountApp(seam)

    const videoSha = 'a'.repeat(64)
    const img1Sha = 'b'.repeat(64)
    const img2Sha = 'c'.repeat(64)
    dom.window.sessionStorage.setItem('omnimux:social:publishDraft', JSON.stringify({
      v: 1,
      mode: 'video',
      publishAction: 'publish',
      visibility: 'public',
      headless: true,
      title: '',
      caption: 'Hello TikTok Official API',
      tags: [],
      selectedAccountIds: ['official:tiktok_direct:101'],
      mediaItems: [{ sha256: videoSha, kind: 'video', fileName: 'clip.mp4', mimeType: 'video/mp4' }],
      coverMode: 'default',
      customCover: null,
    }))

    act(() => {
      root.render(h(SocialStage, { t: tEn, visible: true, tab: { id: 'omnimux-social:workbench', meta: {} } }))
    })
    const optsPanel = await waitForSelector(hostEl, '[data-official-tiktok-options="true"]')
    assert.ok(optsPanel)
    await flushUi(20)

    // Single-account rail collapsed, no extra consent checkbox, processing hint visible
    assert.equal(hostEl.querySelector('.omnimux-social-pub-accounts-rail'), null)
    assert.equal(hostEl.querySelector('[data-tt-check="consent"]'), null)
    assert.match(hostEl.querySelector('[data-tt-consent="true"]').textContent, /Music Usage Confirmation/)
    assert.match(hostEl.querySelector('[data-tt-consent-processing-hint="true"]').textContent, /few minutes to process/)

    // Live creator_info disabled stitch
    assert.equal(hostEl.querySelector('[data-tt-check="stitch"]').disabled, true)
    assert.equal(hostEl.querySelector('[data-tt-check="comment"]').disabled, false)
    assert.equal(hostEl.querySelector('[data-tt-check="comment"]').getAttribute('aria-checked'), 'false')

    // Privacy default empty -> publish disabled
    const privacyTrigger = hostEl.querySelector('[data-tt-privacy-trigger="true"]')
    assert.equal(privacyTrigger.getAttribute('data-empty'), 'true')
    const publishBtn = hostEl.querySelector('[data-tt-publish-btn="true"]')
    assert.equal(publishBtn.disabled, true)

    // Commercial toggle ON -> incomplete guard -> Branded content -> SELF_ONLY disabled with right-side tooltip + 2 links
    const commSwitch = hostEl.querySelector('[data-tt-switch="commercial"]')
    await act(async () => { commSwitch.click() })
    await flushUi()
    assert.ok(hostEl.querySelector('[data-tt-disclosure-incomplete="true"]'))

    const brandedCheck = hostEl.querySelector('[data-tt-check="branded-content"]')
    await act(async () => { brandedCheck.click() })
    await flushUi()
    assert.match(hostEl.querySelector('[data-tt-disclosure-label="true"]').textContent, /Paid partnership/)
    assert.match(hostEl.querySelector('[data-tt-consent="true"]').textContent, /Branded Content Policy/)
    assert.match(hostEl.querySelector('[data-tt-consent="true"]').textContent, /Music Usage Confirmation/)

    await act(async () => { privacyTrigger.click() })
    await flushUi()
    const selfOnlyOpt = hostEl.querySelector('[data-tt-privacy-option="SELF_ONLY"]')
    assert.equal(selfOnlyOpt.disabled, true)
    const tipWrap = hostEl.querySelector('[data-tt-branded-tip-anchor="true"]').closest('[data-tip-side]')
    assert.equal(tipWrap.getAttribute('data-tip-side'), 'right')
    assert.match(tipWrap.getAttribute('data-tip-label'), /Branded content visibility cannot be set to private/)

    // Choose Public -> button enabled -> verify publish payload receives music_usage_confirmed=true via dispatcher
    await act(async () => { hostEl.querySelector('[data-tt-privacy-option="PUBLIC_TO_EVERYONE"]').click() })
    await flushUi()
    assert.equal(hostEl.querySelector('[data-tt-publish-btn="true"]').disabled, false)

    // Verify backend publishNow rejects mixing official_api and browser accounts
    const localAcc = await applied.dispatcher.manageAccount({
      action: 'create',
      platform: 'tiktok',
      handle: '@local_mix_test',
      displayName: 'Local Mix Test',
    }, { caller: 'ui' })
    await assert.rejects(
      () => applied.dispatcher.managePublish({
        action: 'publish_now',
        platform: 'tiktok',
        accountIds: ['official:tiktok_direct:101', localAcc.account.id],
        mode: 'video',
        mediaHashes: [videoSha],
        caption: 'Mix test',
        confirm: true,
      }, { caller: 'ui' }),
      /official|mix|channel/i,
    )
    await applied.dispatcher.manageAccount({ action: 'delete', accountId: localAcc.account.id, confirm: true }, { caller: 'ui' })

    // Verify Direct Post UI submission sends music_usage_confirmed=true and renders 4-step progress stepper
    const stagedVideo = await applied.mediaStore.stageMediaBytes({
      bytes: Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00, 0x6d, 0x70, 0x34, 0x32, 0x69, 0x73, 0x6f, 0x6d]),
      fileName: 'clip.mp4',
    })
    const stagedSha = stagedVideo.sha256 || stagedVideo.media?.sha256
    assert.ok(stagedSha)
    dom.window.sessionStorage.setItem('omnimux:social:publishDraft', JSON.stringify({
      v: 1,
      mode: 'video',
      publishAction: 'publish',
      visibility: 'public',
      headless: true,
      title: '',
      caption: 'Hello TikTok Direct Post E2E',
      tags: [],
      selectedAccountIds: ['official:tiktok_direct:101'],
      mediaItems: [{ sha256: stagedSha, kind: 'video', fileName: 'clip.mp4', mimeType: 'video/mp4' }],
      coverMode: 'default',
      customCover: null,
    }))
    act(() => {
      root.render(h(SocialStage, { key: 'pub-submit', t: tEn, visible: true, tab: { id: 'omnimux-social:workbench', meta: {} } }))
    })
    const submitPrivTrigger = await waitForSelector(hostEl, '[data-tt-privacy-trigger="true"]:not([disabled])', 80)
    assert.ok(submitPrivTrigger)
    await act(async () => { submitPrivTrigger.click() })
    await flushUi()
    const pubOpt = await waitForSelector(hostEl, '[data-tt-privacy-option="PUBLIC_TO_EVERYONE"]', 40)
    assert.ok(pubOpt)
    await act(async () => { pubOpt.click() })
    await flushUi()
    const readyPublishBtn = hostEl.querySelector('[data-tt-publish-btn="true"]')
    assert.equal(readyPublishBtn.disabled, false)
    await act(async () => { readyPublishBtn.click() })
    await waitForSelector(hostEl, '[data-tt-stepper="true"]', 80)
    assert.equal(state.createPostCalls.length, 1)
    assert.equal(state.createPostCalls[0].body.tiktok_options.music_usage_confirmed, true)
    assert.equal(state.createPostCalls[0].body.tiktok_options.privacy_level, 'PUBLIC_TO_EVERYONE')
    assert.equal(state.putCalls.length, 1)
    assert.equal(state.putCalls[0].headers['If-None-Match'], '*')
    await waitForSelector(hostEl, '[data-tt-stepper="true"][data-stage="published"]', 400)
    assert.equal(hostEl.querySelector('[data-tt-stepper="true"]').getAttribute('data-stage'), 'published')

    // Verify expired creator_info surfaces Reconnect button
    state.creatorInfoImpl = async () => {
      const err = new Error('access_token_invalid: token expired')
      err.code = 'access_token_invalid'
      throw err
    }
    const refreshBtn = hostEl.querySelector('[data-tt-refresh-creator="true"]')
    await act(async () => { refreshBtn.click() })
    await flushUi(15)
    assert.ok(hostEl.querySelector('[data-tt-error-banner="true"]'))
    assert.ok(hostEl.querySelector('[data-tt-reconnect-btn="true"]'))

    // Verify Photo Mode hides Duet & Stitch and shows Title/Description/Cover pickers
    dom.window.sessionStorage.setItem('omnimux:social:publishDraft', JSON.stringify({
      v: 1,
      mode: 'image',
      publishAction: 'publish',
      visibility: 'public',
      headless: true,
      title: 'Photo Set',
      caption: 'Photo description',
      tags: [],
      selectedAccountIds: ['official:tiktok_direct:101'],
      mediaItems: [
        { sha256: img1Sha, kind: 'image', fileName: '1.jpg', mimeType: 'image/jpeg' },
        { sha256: img2Sha, kind: 'image', fileName: '2.jpg', mimeType: 'image/jpeg' },
      ],
      coverMode: 'default',
      customCover: null,
    }))
    act(() => {
      root.render(h(SocialStage, { key: 'photo', t: tEn, visible: true, tab: { id: 'omnimux-social:workbench', meta: {} } }))
    })
    await waitForSelector(hostEl, '#omx-pub-title')
    await flushUi(15)
    assert.ok(hostEl.querySelector('#omx-pub-title'))
    assert.ok(hostEl.querySelector('[data-tt-cover-pick="0"]'))
    assert.ok(hostEl.querySelector('[data-tt-cover-pick="1"]'))
    assert.equal(hostEl.querySelector('[data-tt-check="duet"]'), null)
    assert.equal(hostEl.querySelector('[data-tt-check="stitch"]'), null)
    assert.ok(hostEl.querySelector('[data-tt-check="comment"]'))
  })

  it('aligns Clean Mode analytics tab label across zh/en locales and makes at most one official account call on mount', async () => {
    assert.equal(zh.ttTitleNavAnalytics, '增长复盘')
    assert.equal(zh.ttTitleNavAnalytics, zh.tabAnalytics)
    assert.equal(en.ttTitleNavAnalytics, 'Analytics')
    assert.equal(en.ttTitleNavAnalytics, en.tabAnalytics)
    for (const label of [
      zh.ttTitleNavPublish,
      zh.ttTitleNavAccounts,
      zh.ttTitleNavAnalytics,
      zh.tabPublish,
      zh.tabAccounts,
      zh.tabAnalytics,
      en.ttTitleNavPublish,
      en.ttTitleNavAccounts,
      en.ttTitleNavAnalytics,
      en.tabPublish,
      en.tabAccounts,
      en.tabAnalytics,
    ]) {
      assert.equal(label.includes('·'), false, `unexpected middot in nav label: ${label}`)
    }

    const { seam } = makeFakeSeamState()
    let seamListCalls = 0
    const origListAccounts = seam.listAccounts
    seam.listAccounts = async (args) => {
      seamListCalls += 1
      return origListAccounts(args)
    }
    const { hostEl, root } = await mountApp(seam)

    act(() => {
      root.render(h(SocialStage, { t: tZh, visible: true, tab: { id: 'omnimux-social:workbench', meta: {} } }))
    })
    await waitForSelector(hostEl, '[data-official-onboarding="true"]')
    await flushUi(15)
    const zhCleanTabs = [...hostEl.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')].map((el) => el.textContent.trim())
    assert.deepEqual(zhCleanTabs, ['内容发布', '账号管理', '增长复盘'])
    assert.equal(seamListCalls <= 1, true, `expected <= 1 official listAccounts call on Clean Mode mount, got ${seamListCalls}`)
  })
})
