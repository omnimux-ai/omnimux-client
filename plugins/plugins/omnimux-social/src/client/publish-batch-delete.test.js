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

describe('Publish records batch actions toggle & batch delete workflow', () => {
  it('places secondary 批量操作 left of 新建发布, supports selection/Shift-range/Select-All/Escape/Cancel, locks active tasks, and handles partial + full batch delete', async () => {
    const prevFetch = globalThis.fetch
    const deleteCalls = []
    let failId = 'rec_draft_2'

    let records = [
      {
        id: 'rec_pub_1',
        platform: 'tiktok',
        title: '春季产品发布花絮',
        caption: 'First post',
        mode: 'video',
        status: 'published',
        media: [],
        updatedAt: '2026-12-07T10:02:00Z',
        tasks: [{ id: 't1', accountId: 'acc_tt', handle: '@creator_us', status: 'published' }],
      },
      {
        id: 'rec_draft_2',
        platform: 'xhs',
        title: '新品多图合集开箱',
        caption: 'Second post',
        mode: 'image',
        status: 'draft',
        media: [],
        updatedAt: '2026-12-07T09:46:00Z',
        tasks: [{ id: 't2', accountId: 'acc_xhs', handle: '@xhs_brand', status: 'draft' }],
      },
      {
        id: 'rec_multi_3',
        platform: 'youtube',
        title: '东南亚社媒自动化拆解',
        caption: 'Third post',
        mode: 'text',
        status: 'draft',
        media: [],
        updatedAt: '2026-12-07T08:30:00Z',
        tasks: [
          { id: 't3a', accountId: 'acc_yt1', handle: '@yt_one', status: 'draft' },
          { id: 't3b', accountId: 'acc_yt2', handle: '@yt_two', status: 'failed' },
        ],
      },
      {
        id: 'rec_active_4',
        platform: 'tiktok',
        title: '直播切片定时投递队列',
        caption: 'Active post',
        mode: 'video',
        status: 'queued',
        media: [],
        updatedAt: '2026-12-07T11:25:00Z',
        tasks: [{ id: 't4', accountId: 'acc_tt', handle: '@live_clip', status: 'queued' }],
      },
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
              { id: 'acc_tt', platform: 'tiktok', displayName: 'TT Main', handle: '@creator_us', status: 'active', loginState: 'logged_in' },
              { id: 'acc_xhs', platform: 'xhs', displayName: 'XHS Main', handle: '@xhs_brand', status: 'active', loginState: 'logged_in' },
            ],
          }),
        }
      }
      const delMatch = /\/publish\/records\/([^/?]+)$/.exec(url)
      if (delMatch && init.method === 'DELETE') {
        const id = decodeURIComponent(delMatch[1])
        const body = JSON.parse(String(init.body || '{}'))
        deleteCalls.push({ id, body })
        if (id === failId) {
          return { ok: false, status: 409, text: async () => JSON.stringify({ message: 'Simulated delete conflict' }) }
        }
        records = records.filter((r) => r.id !== id)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, deleted: id }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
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
      const recordsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsTab)
      await act(async () => { recordsTab.click() })
      await flushUi()

      // 1. Secondary button `批量操作` appears directly to the left of primary button `新建发布`
      const enterBatchBtn = host.querySelector('[data-pub-batch-enter="true"]')
      assert.ok(enterBatchBtn)
      assert.equal(enterBatchBtn.textContent.trim(), zh.pubBatchModeBtn)
      assert.equal(enterBatchBtn.nextElementSibling?.textContent.trim(), zh.pubAddDraft)
      assert.equal(enterBatchBtn.disabled, false)

      // Expand multi-account row before entering batch mode to ensure batch mode auto-collapses it
      const expandBtn = host.querySelector('[data-publish-record-id="rec_multi_3"] button[aria-expanded="false"]')
      assert.ok(expandBtn)
      await act(async () => { expandBtn.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-pub-subrow'))

      // 2. Enter batch mode: FilterBar swaps to batch toolbar, checkboxes render, row actions hide, subrows collapse
      await act(async () => { enterBatchBtn.click() })
      await flushUi()

      const batchBar = host.querySelector('[data-pub-batch-bar="true"]')
      assert.ok(batchBar)
      assert.equal(host.querySelector('.omnimux-social-filterbar'), null)
      assert.equal(host.querySelector('.omnimux-social-pub-subrow'), null)
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '0'))
      const batchDeleteBtn = batchBar.querySelector('[data-pub-batch-delete="true"]')
      assert.equal(batchDeleteBtn.disabled, true)
      assert.equal(host.querySelector('.omnimux-social-pub-list')?.getAttribute('data-batch-mode'), 'true')
      assert.equal(host.querySelectorAll('[data-publish-record-check]').length, 4)
      assert.equal(host.querySelectorAll('.omnimux-social-pub-actions-cell button').length, 0)

      // 3. Locked queued row cannot be toggled
      const lockedCheck = host.querySelector('[data-publish-record-check="rec_active_4"]')
      assert.equal(lockedCheck.getAttribute('aria-disabled'), 'true')
      await act(async () => { lockedCheck.click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-publish-record-id="rec_active_4"]').click() })
      await flushUi()
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '0'))

      // 4. Clicking selectable row toggles selection WITHOUT opening detail drawer
      await act(async () => { host.querySelector('[data-publish-record-id="rec_pub_1"]').click() })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]'), null)
      assert.equal(host.querySelector('[data-publish-record-id="rec_pub_1"]').getAttribute('data-selected'), 'true')
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '1'))
      assert.equal(batchDeleteBtn.disabled, false)
      assert.equal(batchBar.querySelector('[data-pub-select-all="true"]')?.getAttribute('aria-checked'), 'mixed')

      // Shift+Click on rec_multi_3 selects range rec_pub_1..rec_multi_3 (3 selectable items)
      const check3 = host.querySelector('[data-publish-record-check="rec_multi_3"]')
      await act(async () => {
        check3.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, shiftKey: true }))
      })
      await flushUi()
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '3'))
      assert.equal(batchBar.querySelector('[data-pub-select-all="true"]')?.getAttribute('aria-checked'), 'true')

      // Master Select All clears all; clicking again selects all 3 selectable items
      await act(async () => { batchBar.querySelector('[data-pub-select-all="true"]').click() })
      await flushUi()
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '0'))
      await act(async () => { batchBar.querySelector('[data-pub-select-all="true"]').click() })
      await flushUi()
      assert.equal(batchBar.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '3'))

      // 5. Clicking Cancel restores normal toolbar & clears selection
      await act(async () => { batchBar.querySelector('[data-pub-batch-cancel="true"]').click() })
      await flushUi()
      assert.equal(host.querySelector('[data-pub-batch-bar="true"]'), null)
      assert.ok(host.querySelector('[data-pub-batch-enter="true"]'))
      assert.equal(host.querySelectorAll('[data-publish-record-check]').length, 0)

      // Entering again and pressing Escape exits cleanly
      await act(async () => { host.querySelector('[data-pub-batch-enter="true"]').click() })
      await flushUi()
      assert.ok(host.querySelector('[data-pub-batch-bar="true"]'))
      await act(async () => {
        document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      await flushUi()
      assert.equal(host.querySelector('[data-pub-batch-bar="true"]'), null)

      // 6. Batch Delete: select rec_pub_1 + rec_draft_2 -> open modal -> cancel preserves selection -> confirm triggers partial failure handling
      await act(async () => { host.querySelector('[data-pub-batch-enter="true"]').click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-publish-record-check="rec_pub_1"]').click() })
      await act(async () => { host.querySelector('[data-publish-record-check="rec_draft_2"]').click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-pub-batch-delete="true"]').click() })
      await flushUi()

      const dlg = document.querySelector('[role="dialog"]')
      assert.ok(dlg)
      assert.ok(dlg.textContent.includes(zh.pubBatchDeleteModalTitle))
      assert.ok(dlg.textContent.includes(zh.pubBatchDeleteModalDesc.replace('{n}', '2')))
      const cancelModalBtn = [...dlg.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelModalBtn.click() })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]'), null)
      assert.equal(host.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '2'))

      // Confirm with rec_draft_2 failing -> deletes rec_pub_1, retains rec_draft_2 checked, shows partial error toast
      await act(async () => { host.querySelector('[data-pub-batch-delete="true"]').click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-pub-batch-confirm-delete="true"]').click() })
      await flushUi()

      assert.equal(deleteCalls.length, 2)
      assert.deepEqual(deleteCalls[0], { id: 'rec_pub_1', body: { confirm: true } })
      assert.equal(host.querySelector('[data-publish-record-id="rec_pub_1"]'), null)
      assert.ok(host.querySelector('[data-pub-batch-bar="true"]'), 'remains in batch mode on partial failure')
      assert.equal(host.querySelector('[data-publish-record-id="rec_draft_2"]')?.getAttribute('data-selected'), 'true')
      assert.equal(host.querySelector('[data-pub-selected-count="true"]')?.textContent, zh.pubBatchSelectedCount.replace('{n}', '1'))
      assert.ok(host.textContent.includes(zh.pubBatchDeletePartialErr.replace('{deleted}', '1').replace('{failed}', '1')))

      // Resolve conflict & delete remaining selected item -> deletes rec_draft_2 and exits batch mode back to normal toolbar
      failId = null
      await act(async () => { host.querySelector('[data-pub-batch-delete="true"]').click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-pub-batch-confirm-delete="true"]').click() })
      await flushUi()

      assert.equal(deleteCalls.length, 3)
      assert.equal(host.querySelector('[data-publish-record-id="rec_draft_2"]'), null)
      assert.equal(host.querySelector('[data-pub-batch-bar="true"]'), null)
      assert.ok(host.querySelector('[data-pub-batch-enter="true"]'))

      // Clear remaining active/draft records check: copy & styles invariants
      for (const val of [...Object.values(zh), ...Object.values(en)]) {
        assert.equal(val.includes('·'), false)
      }
      assert.ok(STYLES.includes('.omnimux-social-pub-batch-bar'))
      assert.ok(STYLES.includes('.omnimux-social-pub-list[data-batch-mode="true"]'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('disables 批量操作 button when publish records list is empty', async () => {
    const prevFetch = globalThis.fetch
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
            accountStats: { accountsTotal: 1, loggedInAccounts: 1, agentUsableAccounts: 1, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, groups: [], accounts: [{ id: 'a1', platform: 'tiktok', handle: '@a1', status: 'active', loginState: 'logged_in' }] }),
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

      // Switch to records subtab directly (zero records disables 批量操作)
      const recordsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      await act(async () => { recordsTab.click() })
      await flushUi()

      const enterBatchBtn = host.querySelector('[data-pub-batch-enter="true"]')
      assert.ok(enterBatchBtn)
      assert.equal(enterBatchBtn.disabled, true)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('disables row checkboxes while batch delete is in flight and keeps target checked until settled', async () => {
    const prevFetch = globalThis.fetch
    let releaseDelete = null
    let records = [
      { id: 'rec_1', platform: 'tiktok', title: 'Item 1', caption: 'C1', mode: 'text', status: 'draft', media: [], tasks: [{ id: 't1', accountId: 'a1', handle: '@a1', status: 'draft' }] },
      { id: 'rec_2', platform: 'tiktok', title: 'Item 2', caption: 'C2', mode: 'text', status: 'draft', media: [], tasks: [{ id: 't2', accountId: 'a1', handle: '@a1', status: 'draft' }] },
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
            accountStats: { accountsTotal: 1, loggedInAccounts: 1, agentUsableAccounts: 1, highRiskAccounts: 0, warnAccounts: 0 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups: [], accounts: [{ id: 'a1', platform: 'tiktok', handle: '@a1', status: 'active', loginState: 'logged_in' }] }) }
      }
      if (url.includes('/publish/records/') && init.method === 'DELETE') {
        await new Promise((resolve) => { releaseDelete = resolve })
        records = records.filter((r) => r.id !== 'rec_1')
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, deleted: 'rec_1' }) }
      }
      if (url.includes('/publish/records')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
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
      const recordsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsTab)
      await act(async () => { recordsTab.click() })
      await flushUi()

      await act(async () => { host.querySelector('[data-pub-batch-enter="true"]').click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-publish-record-check="rec_1"]').click() })
      await flushUi()
      await act(async () => { host.querySelector('[data-pub-batch-delete="true"]').click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-pub-batch-confirm-delete="true"]').click() })
      await flushUi()

      // While DELETE is pending: both row checkboxes disable, rec_1 stays checked until request settles
      assert.equal(host.querySelector('[data-publish-record-check="rec_1"]')?.getAttribute('aria-disabled'), 'true')
      assert.equal(host.querySelector('[data-publish-record-check="rec_1"]')?.getAttribute('aria-checked'), 'true')
      assert.equal(host.querySelector('[data-publish-record-check="rec_2"]')?.getAttribute('aria-disabled'), 'true')

      // Settle DELETE -> exits batch mode and leaves rec_2 in normal toolbar
      await act(async () => { releaseDelete?.() })
      await flushUi()
      assert.equal(host.querySelector('[data-publish-record-id="rec_1"]'), null)
      assert.ok(host.querySelector('[data-pub-batch-enter="true"]'))
    } finally {
      releaseDelete?.()
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})
