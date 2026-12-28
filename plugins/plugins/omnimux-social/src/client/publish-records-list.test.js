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
const { PublishWorkThumb, PublishRecordList, PublishRecordDrawer } = loadClientModule('./PublishRecordList.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

const findOpenDetailDrawer = () => [...document.querySelectorAll('[role="dialog"]')].find(
  (d) => d.querySelector('h3')?.textContent === zh.pubDetailTitle
    && d.getAttribute('data-phase') !== 'closing'
    && !d.closest('[aria-hidden="true"]'),
)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('Publish records compact list, work thumbnails & detail drawer', () => {
  it('renders 56x56 video/image/text thumbnails, converges verbose fields, expands multi-account rows, and opens detail drawer', async () => {
    const prevFetch = globalThis.fetch
    const shaVideo = 'a'.repeat(64)
    const shaImg1 = 'b'.repeat(64)
    const shaImg2 = 'c'.repeat(64)

    let sampleRecords = [
      {
        id: 'rec_video',
        platform: 'tiktok',
        title: 'Seedance 2.5 AI Video Demo',
        caption: 'Say goodbye to endless queues! Full Seedance API marketing copy that belongs in the drawer.',
        visibility: 'public',
        headless: true,
        mode: 'video',
        createdAt: '2026-12-07T06:00:00.000Z',
        updatedAt: '2026-12-07T06:15:00.000Z',
        media: [{ sha256: shaVideo, kind: 'video', fileName: 'demo-clip-final.mp4', bytes: 6800000 }],
        tasks: [
          {
            id: 't_vid',
            accountId: 'acc_1',
            handle: '@creator_one',
            platform: 'tiktok',
            status: 'published',
            exitKey: 'ip:198.51.100.12',
            message: 'TikTok Studio post submitted and confirmed.',
            publishedUrl: 'https://www.tiktok.com/@creator_one/video/123456',
          },
        ],
      },
      {
        id: 'rec_images',
        platform: 'xhs',
        title: 'Desktop Workspace Setup',
        caption: 'Multi-image carousel guide.',
        visibility: 'friends',
        headless: false,
        mode: 'image',
        updatedAt: '2026-12-07T05:30:00.000Z',
        media: [
          { sha256: shaImg1, kind: 'image', fileName: 'desk-1.png', bytes: 420000 },
          { sha256: shaImg2, kind: 'image', fileName: 'desk-2.png', bytes: 380000 },
        ],
        tasks: [
          {
            id: 't_img',
            accountId: 'acc_2',
            handle: '@xhs_design',
            platform: 'xhs',
            status: 'awaiting_confirm',
            exitKey: 'ip:203.0.113.8',
            message: 'Media uploaded, waiting confirmation',
          },
        ],
      },
      {
        id: 'rec_multi_fail',
        platform: 'x',
        title: 'Multi Account Release Thread',
        caption: 'Release announcement post.',
        status: 'failed',
        visibility: 'public',
        mode: 'text',
        updatedAt: '2026-12-07T04:00:00.000Z',
        media: [],
        tasks: [
          {
            id: 't_x1',
            accountId: 'acc_3',
            handle: '@brand_x',
            platform: 'x',
            status: 'failed',
            exitKey: 'ip:198.51.100.99',
            message: 'Composer textarea selector timeout after login check',
          },
          {
            id: 't_x2',
            accountId: 'acc_4',
            handle: '@mirror_x',
            platform: 'x',
            status: 'draft',
            exitKey: 'ip:203.0.113.44',
            message: null,
          },
        ],
      },
    ]

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl || '')
      const method = String(init?.method || 'GET').toUpperCase()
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
            accountStats: { accountsTotal: 2, loggedInAccounts: 2, agentUsableAccounts: 2, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (method === 'DELETE' && url.includes('/publish/records/')) {
        const id = decodeURIComponent(url.split('/publish/records/')[1].split('?')[0])
        sampleRecords = sampleRecords.filter((r) => r.id !== id)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records: sampleRecords }) }
      }
      if (url.includes('/accounts')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts: [] }) }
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
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsSubTab)
      await act(async () => { recordsSubTab.click() })
      await flushUi()

      const listEl = host.querySelector('.omnimux-social-pub-list')
      assert.ok(listEl, 'compact list container must render')
      const rows = [...host.querySelectorAll('[data-publish-record-id]')]
      assert.equal(rows.length, 3)

      // 1. Video work row renders <video> first-frame thumbnail & hides long caption / exitKey / filename / routine log
      const vidRow = host.querySelector('[data-publish-record-id="rec_video"]')
      const videoEl = vidRow.querySelector('video.omnimux-social-pub-thumb-media')
      assert.ok(videoEl, 'video work must render <video> thumbnail')
      assert.ok(videoEl.getAttribute('src').includes(`${shaVideo}#t=0.1`))
      assert.equal(videoEl.getAttribute('preload'), 'metadata')
      assert.ok(vidRow.querySelector('.omnimux-social-pub-thumb-badge'), 'video play badge must render')
      assert.equal(vidRow.textContent.includes('Say goodbye to endless queues'), false, 'list row must converge long caption')
      assert.equal(vidRow.textContent.includes('ip:198.51.100.12'), false, 'list row must omit raw exitKey')
      assert.equal(vidRow.textContent.includes('demo-clip-final.mp4'), false, 'list row must omit raw filename text')
      assert.equal(vidRow.textContent.includes('TikTok Studio post submitted and confirmed.'), false, 'published row must omit routine log')
      const delBtn = [...vidRow.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubDeleteDraft)
      assert.ok(delBtn && delBtn.textContent.trim() === '删除', 'delete CTA uses concise Delete label')

      // 2. Multi-image work row renders <img> thumbnail + +1 badge & visibility tag
      const imgRow = host.querySelector('[data-publish-record-id="rec_images"]')
      const imgEl = imgRow.querySelector('img.omnimux-social-pub-thumb-media')
      assert.ok(imgEl && imgEl.getAttribute('src').includes(shaImg1))
      assert.equal(imgRow.querySelector('.omnimux-social-pub-thumb-badge')?.textContent, '+1')
      assert.ok(imgRow.textContent.includes(zh.pubVisFriends))

      // 3. Text work with failure renders fallback thumb, 1-line error hint, +1 account badge, and expands sub-rows
      const failRow = host.querySelector('[data-publish-record-id="rec_multi_fail"]')
      assert.ok(failRow.querySelector('.omnimux-social-pub-thumb-fallback'), 'text record renders monochrome fallback thumb')
      assert.ok(failRow.textContent.includes('+1'), 'multi-account record summarizes extra accounts')
      assert.equal(
        failRow.querySelector('.omnimux-social-pub-row-hint')?.textContent,
        'Composer textarea selector timeout after login check',
      )
      const expandBtn = [...failRow.querySelectorAll('button')].find((b) => b.textContent.includes(zh.pubDetailCollapseTasks) || b.textContent.includes('展开'))
      assert.ok(expandBtn)
      await act(async () => { expandBtn.click() })
      await flushUi()
      assert.equal(host.querySelectorAll('.omnimux-social-pub-subrow').length, 2, 'expand reveals 2 task sub-rows')

      // 4. Clicking video row opens PublishRecordDrawer with full caption, media filename/size, exitKey, link & log
      await act(async () => { vidRow.click() })
      await flushUi()
      const drawer = findOpenDetailDrawer()
      assert.ok(drawer && drawer.textContent.includes(zh.pubDetailTitle))
      assert.ok(drawer.textContent.includes('Say goodbye to endless queues'))
      assert.ok(drawer.textContent.includes('demo-clip-final.mp4'))
      assert.ok(drawer.textContent.includes('ip:198.51.100.12'))
      assert.ok(drawer.textContent.includes('TikTok Studio post submitted and confirmed.'))
      assert.ok(drawer.querySelector('a[href="https://www.tiktok.com/@creator_one/video/123456"]'))

      // 5. Keyboard Enter & Space inspect row, while button stopRowTrigger blocks accidental drawer open
      const closeBtn = drawer.querySelector('button[aria-label], button')
      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        closeBtn?.click()
      })
      await flushUi()

      const actionBtnInsideImgRow = [...imgRow.querySelectorAll('button')][0]
      assert.ok(actionBtnInsideImgRow, 'action button inside row must exist')
      await act(async () => {
        actionBtnInsideImgRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      await flushUi()
      assert.equal(
        Boolean(findOpenDetailDrawer()),
        false,
        'Enter inside an action button must not trigger row inspect drawer',
      )

      await act(async () => {
        imgRow.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }))
      })
      await flushUi()
      const imgDrawer = findOpenDetailDrawer()
      assert.ok(imgDrawer, 'Space key on list row opens detail drawer')
      assert.equal(imgDrawer.style.width, 'min(460px, 100vw)', 'drawer width must clamp cleanly to 100vw')

      // Delete from drawer footer opens confirm modal and closes drawer on confirm
      const drawerDelBtn = [...imgDrawer.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubDeleteConfirmBtn)
      assert.ok(drawerDelBtn, 'drawer footer has Delete publish record button')
      await act(async () => { drawerDelBtn.click() })
      await flushUi()
      const deleteModal = [...document.querySelectorAll('[role="dialog"]')].find((d) => d.getAttribute('aria-label') === zh.pubDeleteModalTitle)
      assert.ok(deleteModal, 'clicking drawer delete opens confirmation modal')
      const modalConfirmBtn = [...deleteModal.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubDeleteConfirmBtn)
      assert.ok(modalConfirmBtn)
      await act(async () => { modalConfirmBtn.click() })
      await flushUi()
      assert.equal(host.querySelector('[data-publish-record-id="rec_images"]'), null, 'deleted record leaves list')
      assert.equal(
        Boolean(findOpenDetailDrawer()),
        false,
        'deleting inspected record closes detail drawer',
      )

      // Locale parity & clean copy check
      assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
      for (const bundle of [zh, en]) {
        for (const [k, v] of Object.entries(bundle)) {
          assert.equal(String(v).includes('·'), false, `locale key "${k}" must not contain middot`)
        }
      }
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('aligns multi-account hint text/tone with displayStatus, falls back cleanly on media error, and locks active drawer delete', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      // 1. Media onError switches to fallback and resets when sha256 changes
      await act(async () => {
        root.render(h(PublishWorkThumb, {
          record: { id: 'r1', mode: 'image', title: 'Media Check', media: [{ sha256: '1'.repeat(64), kind: 'image', fileName: 'bad.png' }] },
          t: tZh,
        }))
      })
      const img = host.querySelector('img.omnimux-social-pub-thumb-media')
      assert.ok(img, 'initial image renders')
      await act(async () => { img.dispatchEvent(new Event('error')) })
      assert.ok(host.querySelector('.omnimux-social-pub-thumb-fallback'), 'media error switches to fallback icon')
      await act(async () => {
        root.render(h(PublishWorkThumb, {
          record: { id: 'r1', mode: 'image', title: 'Media Check', media: [{ sha256: '2'.repeat(64), kind: 'image', fileName: 'good.png' }] },
          t: tZh,
        }))
      })
      assert.ok(host.querySelector('img.omnimux-social-pub-thumb-media'), 'media error resets when sha256 changes')

      // 2. Multi-account hint matches displayStatus (needs_human_auth prefers auth message & warn tone over earlier failed task)
      const inspected = []
      const multiAuthRecord = {
        id: 'rec_auth_mix',
        platform: 'x',
        status: 'needs_human_auth',
        updatedAt: '2026-12-07T08:00:00Z',
        tasks: [
          { id: 't1', handle: '@one', status: 'failed', message: 'Network timeout occurred' },
          { id: 't2', handle: '@two', status: 'needs_human_auth', message: 'Complete sign-in checkpoint' },
        ],
      }
      await act(async () => {
        root.render(h(PublishRecordList, {
          records: [multiAuthRecord],
          inflightKeys: new Set(),
          busyKey: '',
          t: tZh,
          onInspect: (rec) => inspected.push(rec.id),
        }))
      })
      const hintEl = host.querySelector('.omnimux-social-pub-row-hint')
      assert.equal(hintEl?.textContent, 'Complete sign-in checkpoint', 'prefers task matching displayStatus')
      assert.equal(hintEl?.getAttribute('data-tone'), 'warn', 'tone matches actionableTask status (warn)')

      // Enter key on row inspects record
      const row = host.querySelector('[data-publish-record-id="rec_auth_mix"]')
      await act(async () => {
        row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
      assert.deepEqual(inspected, ['rec_auth_mix'])

      // 3. PublishRecordDrawer locks delete when record has active task
      await act(async () => {
        root.render(h(PublishRecordDrawer, {
          record: { id: 'rec_queued', platform: 'tiktok', status: 'queued', tasks: [{ id: 'tq', handle: '@q', status: 'queued' }] },
          inflightKeys: new Set(),
          busyKey: '',
          t: tZh,
          onClose: () => {},
        }))
      })
      const activeDrawer = findOpenDetailDrawer()
      assert.ok(activeDrawer, 'active record drawer renders cleanly')
      const lockedDelBtn = [...activeDrawer.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubDeleteConfirmBtn)
      assert.equal(lockedDelBtn?.disabled, true, 'active/queued record disables drawer delete button')
    } finally {
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
