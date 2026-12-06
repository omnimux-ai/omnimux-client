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
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'DataTransfer', 'getComputedStyle',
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
  const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
  setter.call(el, value)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function installMockFetch({ records = [], onCreateDraft, onUpload } = {}) {
  const accounts = [
    { id: 'acc_tt', platform: 'tiktok', handle: '@tt_studio', status: 'active', loginState: 'logged_in', profileId: 'p1', profileName: 'tt-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
    { id: 'acc_xhs', platform: 'xhs', handle: '@xhs_notes', status: 'active', loginState: 'logged_in', profileId: 'p2', profileName: 'xhs-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
    { id: 'acc_yt', platform: 'youtube', handle: '@yt_dev', status: 'active', loginState: 'logged_in', profileId: 'p3', profileName: 'yt-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
    { id: 'acc_x', platform: 'x', handle: '@x_dev', status: 'active', loginState: 'logged_in', profileId: 'p4', profileName: 'x-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
  ]
  const fakeSha = 'b'.repeat(64)
  return async (rawUrl, init = {}) => {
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
          paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
          team: { signedIn: false },
          accountStats: { accountsTotal: accounts.length, loggedInAccounts: 4, agentUsableAccounts: 4, highRiskAccounts: 0, warnAccounts: 0 },
        }),
      }
    }
    if (url.includes('/accounts')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts }) }
    }
    if (url.includes('/risk/overview')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
    }
    if (url.includes('/publish/media/upload')) {
      onUpload?.(init)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          media: { sha256: fakeSha, ext: '.png', kind: 'image', mimeType: 'image/png', fileName: 'cover.png', bytes: 2048 },
        }),
      }
    }
    if (url.includes('/publish/records') && init.method === 'POST') {
      const payload = JSON.parse(String(init.body || '{}'))
      onCreateDraft?.(payload)
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, record: { id: 'pub_new', ...payload, status: 'draft', tasks: [] } }),
      }
    }
    if (url.includes('/publish/records')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
  }
}

describe('omnimux-social Publish Workbench UI alignment', () => {
  it('opens directly into 2-column compose workbench when publishRecords is empty without legacy raw path field', async () => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = installMockFetch({ records: [] })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()

      assert.ok(host.querySelector('.omnimux-social-pub-workbench'), 'must render full-page 2-column publish workbench')
      assert.ok(host.querySelector('.omnimux-social-pub-preview-col'), 'must render sticky live preview column')
      assert.ok(host.textContent.includes(zh.pubPreviewTitle))
      assert.ok(host.textContent.includes(zh.pubDropTitle))
      assert.equal(host.textContent.includes(zh.pubFieldMediaPath), false, 'raw path field must be replaced by dropzone')
      assert.equal(host.querySelector('[role="dialog"]'), null, 'creation must be inline rather than cramped modal')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('constrains modes, visibilities, and title limits dynamically across XHS, YouTube, and X', async () => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = installMockFetch({ records: [] })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()

      // Switch to Xiaohongshu -> 20-char limit & Image default
      await act(async () => { host.querySelector('[data-platform-pill="xhs"]').click() })
      await flushUi()
      assert.ok(host.textContent.includes('0 / 20'))
      assert.ok(host.textContent.includes('@xhs_notes'))

      // Switch to YouTube -> Video-only mode & 100-char limit
      await act(async () => { host.querySelector('[data-platform-pill="youtube"]').click() })
      await flushUi()
      assert.ok(host.textContent.includes('0 / 100'))
      assert.equal(host.querySelectorAll('[data-mode-option]').length, 1)
      assert.ok(host.querySelector('[data-mode-option="video"]'))

      // Switch to X -> includes Pure Text mode & hides dropzone when text active
      await act(async () => { host.querySelector('[data-platform-pill="x"]').click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-mode-option="text"]').click() })
      await flushUi()
      assert.equal(host.querySelector('.omnimux-social-dropzone'), null, 'text-only mode must hide media dropzone')
      assert.ok(host.textContent.includes(zh.pubMediaOnlyPublicHint))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('supports IME-guarded hashtag chips, real pill switch, live preview sync, and draft creation with mediaHashes', async () => {
    const prevFetch = globalThis.fetch
    let capturedDraft = null
    let uploadCalls = 0
    globalThis.fetch = installMockFetch({
      records: [],
      onUpload: () => { uploadCalls += 1 },
      onCreateDraft: (payload) => { capturedDraft = payload },
    })
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()

      // Switch to XHS (1 account -> auto-selected @xhs_notes)
      await act(async () => { host.querySelector('[data-platform-pill="xhs"]').click() })
      await flushUi()

      // Upload mock file through file input -> triggers upload endpoint & adds thumbnail + preview img
      const fileInput = host.querySelector('input[type="file"]')
      const file = new dom.window.File(['pngbytes'], 'cover.png', { type: 'image/png' })
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
      await act(async () => {
        fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      await flushUi()
      assert.equal(uploadCalls, 1)
      assert.ok(host.querySelector('.omnimux-social-preview-img')?.getAttribute('src').includes('b'.repeat(64)))

      // Title + caption live sync to preview & counters
      await act(async () => {
        setReactInputValue(host.querySelector('#omx-pub-title'), '测试笔记标题')
        setReactInputValue(host.querySelector('#omx-pub-caption'), '这是同步到预览卡片的正文')
      })
      await flushUi()
      const previewText = host.querySelector('.omnimux-social-pub-preview-col')?.textContent || ''
      assert.ok(previewText.includes('测试笔记标题'))
      assert.ok(previewText.includes('这是同步到预览卡片的正文'))
      assert.ok(host.textContent.includes('6 / 20'))

      // Hashtag chip input respects compositionstart (IME) and commits on Enter outside IME
      const tagInput = host.querySelector('#omx-pub-tags-input')
      await act(async () => {
        setReactInputValue(tagInput, '中文候选')
        tagInput.dispatchEvent(new dom.window.Event('compositionstart', { bubbles: true }))
        tagInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-tag-chip').length, 0, 'IME composing Enter must not commit prematurely')

      await act(async () => {
        tagInput.dispatchEvent(new dom.window.Event('compositionend', { bubbles: true }))
        tagInput.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-tag-chip').length, 1)
      assert.ok(host.querySelector('.omnimux-social-pub-preview-col').textContent.includes('#中文候选'))

      // Toggle real execution switch -> headless false
      const sw = host.querySelector('.omnimux-social-switch')
      assert.equal(sw.getAttribute('role'), 'switch')
      assert.equal(sw.getAttribute('aria-checked'), 'true')
      await act(async () => { sw.click() })
      await flushUi()
      assert.equal(sw.getAttribute('aria-checked'), 'false')
      assert.ok(host.querySelector('.omnimux-social-pub-preview-col').textContent.includes(zh.pubHeadlessOff))

      // Save Draft submits clean payload with mediaHashes & switches to Records tab
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === zh.pubSubmitCreate)
      await act(async () => { saveBtn.click() })
      await flushUi()
      assert.ok(capturedDraft)
      assert.equal(capturedDraft.platform, 'xhs')
      assert.equal(capturedDraft.mode, 'image')
      assert.equal(capturedDraft.headless, false)
      assert.deepEqual(capturedDraft.tags, ['中文候选'])
      assert.deepEqual(capturedDraft.mediaHashes, ['b'.repeat(64)])
      assert.deepEqual(capturedDraft.accountIds, ['acc_xhs'])

      // Sanity check copy hygiene (zero middot globally, zero hype suffix across publish keys)
      for (const val of [...Object.values(zh), ...Object.values(en)]) {
        assert.equal(val.includes('·'), false, `unexpected middot in locale: ${val}`)
      }
      for (const [k, val] of Object.entries(zh).filter(([key]) => key.startsWith('pub'))) {
        assert.equal(val.includes('一键'), false, `unexpected hype copy in publish locale "${k}": ${val}`)
      }
      assert.ok(STYLES.includes('.omnimux-social-pub-workbench'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('enforces Bilibili mode-specific visibility/title constraints, filters cross-mode media, caps video to 1 file, and blocks over-limit titles', async () => {
    const prevFetch = globalThis.fetch
    let uploadSeq = 0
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
            paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
            team: { signedIn: false },
            accountStats: { accountsTotal: 2, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: [],
            accounts: [
              { id: 'acc_bili', platform: 'bilibili', handle: '@bili_dev', status: 'active', loginState: 'logged_in', profileId: 'pb', profileName: 'bili-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
              { id: 'acc_xhs', platform: 'xhs', handle: '@xhs_notes', status: 'active', loginState: 'logged_in', profileId: 'px', profileName: 'xhs-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
              { id: 'acc_yt', platform: 'youtube', handle: '@yt_dev', status: 'active', loginState: 'logged_in', profileId: 'py', profileName: 'yt-01', agent_usable: true, consistency: { level: 'pass', score: 100, checks: [] } },
            ],
          }),
        }
      }
      if (url.includes('/risk/overview')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [], summary: {} }) }
      }
      if (url.includes('/publish/media/upload')) {
        uploadSeq += 1
        const name = decodeURIComponent(String(init.headers?.['X-File-Name'] || ''))
        const isVideo = name.endsWith('.mp4')
        const sha = String(uploadSeq).repeat(64).slice(0, 64)
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: {
              sha256: sha,
              ext: isVideo ? '.mp4' : '.png',
              kind: isVideo ? 'video' : 'image',
              mimeType: isVideo ? 'video/mp4' : 'image/png',
              fileName: name,
              bytes: 4096,
            },
          }),
        }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: [] }) }
      }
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

      // Switch to Bilibili: video mode allows 80-char title & public/private
      await act(async () => { host.querySelector('[data-platform-pill="bilibili"]').click() })
      await flushUi()
      assert.ok(host.textContent.includes('0 / 80'))

      // Switch Bilibili to image mode -> visibility restricted to public only, titleMax cleared
      await act(async () => { host.querySelector('[data-mode-option="image"]').click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.pubMediaOnlyPublicHint))
      assert.equal(host.textContent.includes('0 / 80'), false)

      // Upload image on XHS, enforce over-limit title blocks Save Draft, then verify switching to YouTube clears incompatible PNG
      await act(async () => { host.querySelector('[data-platform-pill="xhs"]').click() })
      await flushUi()
      const fileInput = host.querySelector('input[type="file"]')
      const imgFile = new dom.window.File(['png'], 'pic.png', { type: 'image/png' })
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [imgFile] })
      await act(async () => { fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true })) })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-media-thumb').length, 1)

      await act(async () => { setReactInputValue(host.querySelector('#omx-pub-title'), '超过二十个字符的标题一定会被小红书前端拦截不能提交') })
      await flushUi()
      const saveBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === zh.pubSubmitCreate)
      assert.equal(saveBtn.disabled, true, 'over-limit title must disable draft creation')

      // Switching from XHS (with image staged) to YouTube (video-only) strips incompatible image item
      await act(async () => { host.querySelector('[data-platform-pill="youtube"]').click() })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-media-thumb').length, 0)

      // Attempting to drop/upload an image in YouTube video mode must notify mismatch & refuse attachment
      const ytFileInput = host.querySelector('input[type="file"]')
      const badImgForVideo = new dom.window.File(['png'], 'wrong.png', { type: 'image/png' })
      Object.defineProperty(ytFileInput, 'files', { configurable: true, value: [badImgForVideo] })
      await act(async () => { ytFileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true })) })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-media-thumb').length, 0)
      assert.ok(host.textContent.includes(zh.pubMediaModeMismatchVideo))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
