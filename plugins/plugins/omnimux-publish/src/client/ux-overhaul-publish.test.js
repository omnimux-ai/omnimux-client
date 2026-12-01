import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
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

function loadModule(relPath) {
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

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    })
  }
}

const makeTranslator = (dict) => (key, vars = {}) => {
  const tpl = dict[key]
  if (typeof tpl !== 'string') return key
  return tpl.replace(/\{(\w+)\}/g, (_m, k) => (k in vars ? String(vars[k]) : `{${k}}`))
}

const tZh = makeTranslator(zh)
const tEn = makeTranslator(en)

describe('omnimux-publish UX overhaul (Issue #432)', () => {
  it('keeps zh and en locales aligned and free of middle-dot separators in UI strings', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh.title, '发布')
    assert.equal(en.title, 'Publish')
    for (const srcFile of ['./Composer/index.jsx', './Composer/DirectPostOptions.jsx']) {
      const code = readFileSync(resolve(here, srcFile), 'utf8')
      assert.equal(code.includes("' · '"), false, `${srcFile} still contains middle dot separator`)
    }
  })

  it('RecordsTable hides all-empty metric columns and shows populated metric columns cleanly', () => {
    const { RecordsTable } = loadModule('./views/RecordsTable.jsx')

    const emptyMetricRecords = [
      { id: 'r1', title: 'Draft One', type: 'image', status: 'draft', subtasks: [] },
    ]
    const uiNoMetrics = mount(h(RecordsTable, {
      t: tZh,
      records: emptyMetricRecords,
      selectedIds: new Set(),
      onToggleSelect: () => {},
      onToggleAll: () => {},
      onView: () => {},
      onEdit: () => {},
      onDelete: () => {},
      onRetry: () => {},
      sortField: 'date',
      sortOrder: 'desc',
      onSort: () => {},
    }))
    try {
      assert.equal(uiNoMetrics.host.querySelectorAll('.omnimux-publish-th-metric').length, 0)
    } finally {
      uiNoMetrics.close()
    }

    const withLikes = [
      { id: 'r2', title: 'Live One', type: 'video', status: 'submitted', likes: 42, subtasks: [{ platform: 'tiktok', status: 'published' }] },
    ]
    const uiWithLikes = mount(h(RecordsTable, {
      t: tEn,
      records: withLikes,
      selectedIds: new Set(),
      onToggleSelect: () => {},
      onToggleAll: () => {},
      onView: () => {},
      onEdit: () => {},
      onDelete: () => {},
      onRetry: () => {},
      sortField: 'date',
      sortOrder: 'desc',
      onSort: () => {},
    }))
    try {
      assert.equal(uiWithLikes.host.querySelectorAll('.omnimux-publish-th-metric').length, 1)
      assert.ok(uiWithLikes.host.textContent.includes('Likes'))
      assert.ok(uiWithLikes.host.textContent.includes('42'))
    } finally {
      uiWithLikes.close()
    }
  })

  it('PublishViewport surfaces list errors with Retry action and sorts table columns interactively', () => {
    const { PublishViewport } = loadModule('./views/PublishViewport.jsx')
    let retried = 0
    const uiErr = mount(h(PublishViewport, {
      t: tZh,
      viewMode: 'table',
      filteredRecords: [],
      listLoading: false,
      listError: 'load_failed',
      onRetryLoad: () => { retried += 1 },
      selectedIds: new Set(),
      isBatchMode: false,
      toastMsg: '',
      batchActions: { onToggleAll: () => {}, onBatchRetry: () => {}, onBatchDeleteDrafts: () => {}, onExitBatch: () => {} },
      itemActions: { onToggleSelect: () => {}, onView: () => {}, onEdit: () => {}, onDelete: () => {}, onRetry: () => {} },
    }))
    try {
      const retryBtn = [...uiErr.host.querySelectorAll('button')].find((b) => b.textContent === zh['records.retry'])
      assert.ok(retryBtn, 'retry CTA missing on list error')
      act(() => { retryBtn.click() })
      assert.equal(retried, 1)
    } finally {
      uiErr.close()
    }

    const uiSort = mount(h(PublishViewport, {
      t: tZh,
      viewMode: 'table',
      filteredRecords: [
        { id: '1', title: 'Early', status: 'draft', created_at: '2026-01-01T00:00:00Z', subtasks: [] },
        { id: '2', title: 'Late', status: 'draft', created_at: '2026-05-01T00:00:00Z', subtasks: [] },
      ],
      listLoading: false,
      listError: '',
      selectedIds: new Set(),
      isBatchMode: false,
      toastMsg: '',
      batchActions: { onToggleAll: () => {}, onBatchRetry: () => {}, onBatchDeleteDrafts: () => {}, onExitBatch: () => {} },
      itemActions: { onToggleSelect: () => {}, onView: () => {}, onEdit: () => {}, onDelete: () => {}, onRetry: () => {} },
    }))
    try {
      const dateHeader = uiSort.host.querySelector('th.omnimux-publish-col-date')
      assert.ok(dateHeader)
      act(() => { dateHeader.click() })
      const titlesDesc = [...uiSort.host.querySelectorAll('.omnimux-publish-td-title')].map((el) => el.textContent)
      assert.deepEqual(titlesDesc, ['Late', 'Early'])
      act(() => { dateHeader.click() })
      const titlesAsc = [...uiSort.host.querySelectorAll('.omnimux-publish-td-title')].map((el) => el.textContent)
      assert.deepEqual(titlesAsc, ['Early', 'Late'])
    } finally {
      uiSort.close()
    }
  })

  it('AccountPanel and AccountsSidebar expose Sign-in CTA when hub returns 401', async () => {
    const { AccountPanel } = loadModule('./AccountPanel.jsx')
    const { AccountsSidebar } = loadModule('./AccountsSidebar.jsx')
    const prevFetch = globalThis.fetch
    const prevAuth = window.__omnimuxAuth
    const loginCalls = []
    window.__omnimuxAuth = {
      ensureLogin(opts) { loginCalls.push(opts) },
    }
    globalThis.fetch = async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })

    const uiPanel = mount(h(AccountPanel, { t: tZh, selectedIds: [], onChange: () => {} }))
    try {
      await flushUi()
      const btn = [...uiPanel.host.querySelectorAll('button')].find((b) => b.textContent === zh['accounts.login'])
      assert.ok(btn, 'AccountPanel login button missing on 401')
      act(() => { btn.click() })
      assert.equal(loginCalls.length, 1)
    } finally {
      uiPanel.close()
    }

    const uiSidebar = mount(h(AccountsSidebar, { t: tZh }))
    try {
      await flushUi()
      const btn = [...uiSidebar.host.querySelectorAll('button')].find((b) => b.textContent === zh['acct.login'])
      assert.ok(btn, 'AccountsSidebar login button missing on 401')
      act(() => { btn.click() })
      assert.equal(loginCalls.length, 2)
    } finally {
      uiSidebar.close()
      globalThis.fetch = prevFetch
      window.__omnimuxAuth = prevAuth
    }
  })

  it('Composer skips leave prompt when untouched and opens 3-way UnsavedChangesDialog when modified', async () => {
    const { Composer } = loadModule('./Composer/index.jsx')
    const prevFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (url, opts) => {
      const s = String(url)
      calls.push({ url: s, method: opts?.method || 'GET' })
      if (s.includes('/capabilities')) return new Response(JSON.stringify({ platforms: {} }), { status: 200 })
      if (s.includes('/accounts')) return new Response(JSON.stringify({ accounts: [] }), { status: 200 })
      if (s.includes('/omnimux/publish/drafts') && opts?.method === 'POST') {
        return new Response(JSON.stringify({ record: { id: 'draft_saved_1' } }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }

    let backed = 0
    const uiClean = mount(h(Composer, {
      t: tZh,
      onBack: () => { backed += 1 },
      onSubmitted: () => {},
      onSaved: () => {},
    }))
    try {
      await flushUi()
      const videoCard = [...uiClean.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['type.video']))
      assert.ok(videoCard)
      act(() => { videoCard.click() })
      const backBtn = [...uiClean.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['form.back']))
      act(() => { backBtn.click() })
      assert.equal(backed, 1, 'clean newly-chosen composer exits without prompt')
      assert.equal(document.body.querySelector('[role="dialog"]'), null)
    } finally {
      uiClean.close()
    }

    backed = 0
    const uiDirty = mount(h(Composer, {
      t: tZh,
      onBack: () => { backed += 1 },
      onSubmitted: () => {},
      onSaved: () => {},
    }))
    try {
      await flushUi()
      const imageCard = [...uiDirty.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['type.image']))
      act(() => { imageCard.click() })
      const titleInput = uiDirty.host.querySelector(`input[placeholder="${zh['form.titlePlaceholder']}"]`)
      assert.ok(titleInput, 'title input missing')
      await act(async () => {
        const proto = dom.window.HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(titleInput, 'Draft Heading Changed')
        titleInput._valueTracker?.setValue('')
        titleInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        titleInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      const backBtn = [...uiDirty.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['form.back']))
      act(() => { backBtn.click() })
      assert.equal(backed, 0, 'dirty composer opens 3-way prompt before backing out')
      const dialog = document.body.querySelector('[role="dialog"]')
      assert.ok(dialog, 'UnsavedChangesDialog did not open')
      const saveExitBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === zh['form.unsaved.saveAndBack'])
      assert.ok(saveExitBtn)
      await act(async () => { saveExitBtn.click() })
      await flushUi()
      assert.equal(backed, 1, 'Save & Exit saves draft and leaves Composer')
      assert.ok(calls.some((c) => c.method === 'POST' && c.url.includes('/omnimux/publish/drafts')))
    } finally {
      uiDirty.close()
      globalThis.fetch = prevFetch
    }
  })

  it('PublishStage opens ConfirmModal for batch draft delete before deleting', async () => {
    const { PublishStage } = loadModule('./PublishStage.jsx')
    const prevFetch = globalThis.fetch
    let deleteRequests = 0
    globalThis.fetch = async (url, opts) => {
      const s = String(url)
      if (s.includes('/records/delete') || opts?.method === 'DELETE') deleteRequests += 1
      if (s.includes('/records')) {
        return new Response(JSON.stringify({
          records: [{ id: 'd1', title: 'Draft A', status: 'draft', type: 'image', subtasks: [] }],
        }), { status: 200 })
      }
      if (s.includes('/state')) {
        return new Response(JSON.stringify({ rev: '1', counts: { total: 1, draft: 1, submitted: 0, reviewing: 0, published: 0, failed: 0 } }), { status: 200 })
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }

    const ui = mount(h(PublishStage, { t: tZh, visible: true }))
    try {
      await flushUi()
      const draftsTab = [...ui.host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh['tab.drafts']))
      assert.ok(draftsTab)
      await act(async () => { draftsTab.click() })
      await flushUi()
      const batchBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent === zh['action.batch'])
      assert.ok(batchBtn)
      act(() => { batchBtn.click() })
      const selectAllBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent === zh['action.selectAll'])
      assert.ok(selectAllBtn)
      act(() => { selectAllBtn.click() })
      const delBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent === zh['action.batchDeleteDrafts'])
      assert.ok(delBtn)
      act(() => { delBtn.click() })
      assert.equal(deleteRequests, 0, 'batch delete must wait for ConfirmModal confirmation')
      assert.ok(document.body.textContent.includes(zh['action.batchDeleteConfirmTitle']))
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })

  it('Composer disables Save & Exit while upload is in flight and saves uploaded media once finished', async () => {
    const { Composer } = loadModule('./Composer/index.jsx')
    const prevFetch = globalThis.fetch
    let resolveUpload
    const uploadPromise = new Promise((resolve) => { resolveUpload = resolve })
    const savedBodies = []
    globalThis.fetch = async (url, opts) => {
      const s = String(url)
      if (s.includes('/capabilities')) return new Response(JSON.stringify({ platforms: {} }), { status: 200 })
      if (s.includes('/accounts')) return new Response(JSON.stringify({ accounts: [] }), { status: 200 })
      if (s.includes('/omnimux/publish/media') && opts?.method === 'POST') return uploadPromise
      if (s.includes('/omnimux/publish/drafts') && opts?.method === 'POST') {
        savedBodies.push(JSON.parse(String(opts.body || '{}')))
        return new Response(JSON.stringify({ record: { id: 'draft_with_media' } }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }

    let backed = 0
    const ui = mount(h(Composer, {
      t: tZh,
      onBack: () => { backed += 1 },
      onSubmitted: () => {},
      onSaved: () => {},
    }))
    try {
      await flushUi()
      const imageCard = [...ui.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['type.image']))
      act(() => { imageCard.click() })
      const fileInput = ui.host.querySelector('input[type="file"]')
      assert.ok(fileInput, 'file input missing')
      const fakeFile = new dom.window.File(['img'], 'photo.jpg', { type: 'image/jpeg' })
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [fakeFile] })
      act(() => {
        fileInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })
      const backBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['form.back']))
      act(() => { backBtn.click() })
      const dialog = document.body.querySelector('[role="dialog"]')
      assert.ok(dialog, 'UnsavedChangesDialog should open while upload is running')
      const saveExitBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === zh['form.unsaved.saveAndBack'])
      assert.ok(saveExitBtn)
      assert.equal(saveExitBtn.disabled, true, 'Save & Exit must be disabled during upload')
      act(() => { saveExitBtn.click() })
      assert.equal(savedBodies.length, 0, 'Save & Exit must not submit draft before upload resolves')

      resolveUpload(new Response(JSON.stringify({
        media: { id: 'm_delayed_1', kind: 'image', filename: 'photo.jpg', content_type: 'image/jpeg' },
      }), { status: 200 }))
      await flushUi()
      assert.equal(saveExitBtn.disabled, false, 'Save & Exit should re-enable once upload finishes')
      await act(async () => { saveExitBtn.click() })
      await flushUi()
      assert.equal(backed, 1)
      assert.equal(savedBodies.length, 1)
      assert.deepEqual(savedBodies[0].payload.media, [{ media_id: 'm_delayed_1' }])
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })

  it('useFeedData drops stale tab responses when requests settle out of order', async () => {
    const { useFeedData } = loadModule('./usePublishFeed.js')
    const prevFetch = globalThis.fetch
    let resolveFirstRecords
    const firstRecordsPromise = new Promise((resolve) => { resolveFirstRecords = resolve })
    let recordsCallCount = 0
    globalThis.fetch = async (url) => {
      const s = String(url)
      if (s.includes('/records')) {
        recordsCallCount += 1
        if (recordsCallCount === 1) return firstRecordsPromise
        return new Response(JSON.stringify({ records: [{ id: 'rec_newer' }] }), { status: 200 })
      }
      if (s.includes('/state')) {
        return new Response(JSON.stringify({ rev: String(recordsCallCount), counts: { total: 1, draft: 0, submitted: 0, reviewing: 0, published: 0, failed: 0 } }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }

    function Harness({ tab }) {
      const state = useFeedData(tab, true, 'list')
      return h('div', { 'data-loading': String(state.listLoading) }, state.records.map((r) => r.id).join(','))
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(Harness, { tab: 'draft' })) })
      await flushUi()
      act(() => { root.render(h(Harness, { tab: 'all' })) })
      await flushUi()
      assert.equal(host.textContent, 'rec_newer')

      resolveFirstRecords(new Response(JSON.stringify({ records: [{ id: 'rec_stale' }] }), { status: 200 }))
      await flushUi()
      assert.equal(host.textContent, 'rec_newer')
      assert.equal(host.firstElementChild.getAttribute('data-loading'), 'false')
    } finally {
      act(() => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })

  it('executeBatchDeleteDrafts omits routine toast on clean deletion while keeping error feedback on partial failure', async () => {
    const { executeBatchDeleteDrafts } = loadModule('./feed-helpers.js')
    const prevFetch = globalThis.fetch
    const toasts = []
    let refreshed = 0
    try {
      globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 })
      await executeBatchDeleteDrafts([{ id: 'd1', status: 'draft' }], new Set(['d1']), (m) => { toasts.push(m) }, () => { refreshed += 1 }, tZh)
      assert.deepEqual(toasts, [])
      assert.equal(refreshed, 1)

      globalThis.fetch = async () => new Response(JSON.stringify({ error: 'locked' }), { status: 409 })
      await executeBatchDeleteDrafts([{ id: 'd2', status: 'draft' }], new Set(['d2']), (m) => { toasts.push(m) }, () => { refreshed += 1 }, tZh)
      assert.equal(toasts.length, 1)
      assert.ok(toasts[0].includes('失败'))
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('useFeedData blocks stale loadList closure captured on previous tab from overwriting newer active tab', async () => {
    const { useFeedData } = loadModule('./usePublishFeed.js')
    const prevFetch = globalThis.fetch
    const recordQueries = []
    globalThis.fetch = async (url) => {
      const s = String(url)
      if (s.includes('/records')) {
        const status = new URL(s, 'http://localhost/').searchParams.get('status') || 'all'
        recordQueries.push(status)
        return new Response(JSON.stringify({ records: [{ id: `rec_${status}` }] }), { status: 200 })
      }
      if (s.includes('/state')) {
        return new Response(JSON.stringify({ rev: '1', counts: { total: 1, draft: 1, submitted: 0, reviewing: 0, published: 1, failed: 0 } }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }

    let apiState
    function Harness({ tab }) {
      apiState = useFeedData(tab, true, 'list')
      return h('div', null, apiState.records.map((r) => r.id).join(','))
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => { root.render(h(Harness, { tab: 'drafts' })) })
      await flushUi()
      const staleDraftsLoadList = apiState.loadList
      assert.equal(host.textContent, 'rec_draft')

      await act(async () => { root.render(h(Harness, { tab: 'published' })) })
      await flushUi()
      assert.equal(host.textContent, 'rec_published')

      // Invoking the stale loadList closure from drafts MUST NOT query drafts or overwrite published
      let okResult
      await act(async () => { okResult = await staleDraftsLoadList() })
      await flushUi()
      assert.equal(okResult, false)
      assert.equal(host.textContent, 'rec_published')
      assert.deepEqual(recordQueries, ['draft', 'published'])
    } finally {
      act(() => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })

  it('Composer intercepts Manage Accounts navigation with UnsavedChangesDialog when modified', async () => {
    const { Composer } = loadModule('./Composer/index.jsx')
    const prevFetch = globalThis.fetch
    let savedDrafts = 0
    globalThis.fetch = async (url, opts) => {
      const s = String(url)
      if (s.includes('/capabilities')) return new Response(JSON.stringify({ platforms: {} }), { status: 200 })
      if (s.includes('/accounts')) return new Response(JSON.stringify({ accounts: [] }), { status: 200 })
      if (s.includes('/omnimux/publish/drafts') && opts?.method === 'POST') {
        savedDrafts += 1
        return new Response(JSON.stringify({ record: { id: `draft_${savedDrafts}` } }), { status: 200 })
      }
      return new Response(JSON.stringify({}), { status: 200 })
    }

    let managedCalls = 0
    let backedCalls = 0
    const ui = mount(h(Composer, {
      t: tZh,
      onBack: () => { backedCalls += 1 },
      onManageAccounts: () => { managedCalls += 1 },
      onSubmitted: () => {},
      onSaved: () => {},
    }))
    try {
      await flushUi()
      const imageCard = [...ui.host.querySelectorAll('button')].find((b) => b.textContent.includes(zh['type.image']))
      act(() => { imageCard.click() })
      const titleInput = ui.host.querySelector(`input[placeholder="${zh['form.titlePlaceholder']}"]`)
      await act(async () => {
        const proto = dom.window.HTMLInputElement.prototype
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set
        setter.call(titleInput, 'Unsaved Title Before Accounts')
        titleInput._valueTracker?.setValue('')
        titleInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        titleInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })

      const addAcctBtn = [...ui.host.querySelectorAll('button')].find((b) => b.textContent === zh['acct.add'])
      assert.ok(addAcctBtn, 'empty AccountPanel manage accounts CTA missing')
      act(() => { addAcctBtn.click() })
      assert.equal(managedCalls, 0, 'Manage Accounts must wait for UnsavedChangesDialog when Composer is dirty')

      const dialog = document.body.querySelector('[role="dialog"]')
      assert.ok(dialog, 'UnsavedChangesDialog must open when leaving to Manage Accounts with unsaved edits')
      const saveGoBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === zh['form.unsaved.saveAndBack'])
      await act(async () => { saveGoBtn.click() })
      await flushUi()
      assert.equal(savedDrafts, 1)
      assert.equal(managedCalls, 1)
      assert.equal(backedCalls, 0)
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })
})
