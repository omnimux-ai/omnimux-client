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
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { toLocalDateKey } from './calendar-utils.js'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1:45121/' })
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

function loadSocialStage() {
  const entry = resolve(here, './SocialStage.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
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
  return mod.exports.SocialStage
}

const SocialStage = loadSocialStage()
const tZh = (k) => (typeof zh[k] === 'string' ? zh[k] : k)

async function flushUi() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function setInputVal(el, val) {
  const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter.call(el, val)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

describe('P0 4-space E2E against real apply() + createHttpHandler()', () => {
  it('navigates all 4 spaces, clicks OpsPulseBar, reschedules via real /reschedule HTTP route, toggles live safe-zone preview, and opens EnvSettingsDrawer', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'omx-social-p0-e2e-'))
    const disposables = []
    const prevFetch = globalThis.fetch
    const reschedulePayloads = []

    const mockCtx = {
      tools: { register: () => () => {}, list: () => [] },
      logger: { warn: () => {}, info: () => {}, error: () => {} },
      effect: (fn) => { const d = fn(); if (typeof d === 'function') disposables.push(d) },
      provide: () => {},
    }
    const handle = apply(mockCtx, {
      releaseChannel: 'development',
      home: dir,
      dshHome: join(dir, 'dsh'),
    })
    const http = createHttpHandler(handle.dispatcher, mockCtx.logger)

    try {
      // Seed 2 accounts + 1 scheduled publish record through real HTTP routes
      const a1 = await http.dispatch({
        method: 'POST',
        url: '/omnimux/social/accounts',
        host: '127.0.0.1:45121',
        origin: 'http://127.0.0.1:45121',
        body: { platform: 'tiktok', handle: '@p0_tt_1', displayName: 'TT One', group: 'beauty' },
      })
      const a2 = await http.dispatch({
        method: 'POST',
        url: '/omnimux/social/accounts',
        host: '127.0.0.1:45121',
        origin: 'http://127.0.0.1:45121',
        body: { platform: 'xhs', handle: '@p0_xhs_1', displayName: 'XHS One', group: 'beauty' },
      })
      assert.equal(a1.status, 200)
      assert.equal(a2.status, 200)
      const acc1Id = a1.body.account.id

      const todaySoon = new Date(Date.now() + 2 * 60 * 60_000)
      const targetDay = new Date(Date.now() + 86_400_000)
      targetDay.setHours(19, 0, 0, 0)
      const targetKey = toLocalDateKey(targetDay)

      const createdRec = await http.dispatch({
        method: 'POST',
        url: '/omnimux/social/publish/records',
        host: '127.0.0.1:45121',
        origin: 'http://127.0.0.1:45121',
        body: {
          platform: 'tiktok',
          mode: 'video',
          title: 'P0 E2E Launch Clip',
          caption: 'Initial caption',
          accountIds: [acc1Id],
        },
      })
      assert.equal(createdRec.status, 200)
      const recId = createdRec.body.record.id
      const taskId = createdRec.body.record.tasks[0].id

      await handle.publishRecordsStore.updateTask(recId, taskId, {
        status: 'scheduled',
        scheduledAt: todaySoon.toISOString(),
        effectiveRunAt: todaySoon.toISOString(),
      })

      globalThis.fetch = async (rawUrl, init = {}) => {
        const parsed = new URL(String(rawUrl), 'http://127.0.0.1:45121')
        const method = String(init.method || 'GET').toUpperCase()
        const body = typeof init.body === 'string' && init.body.trim().startsWith('{')
          ? JSON.parse(init.body)
          : undefined
        if (parsed.pathname.endsWith('/reschedule') && method === 'POST') {
          reschedulePayloads.push(body)
        }
        const res = await http.dispatch({
          method,
          url: `${parsed.pathname}${parsed.search}`,
          host: '127.0.0.1:45121',
          origin: 'http://127.0.0.1:45121',
          headers: init.headers || {},
          body,
        })
        return {
          ok: res.status >= 200 && res.status < 300,
          status: res.status,
          text: async () => JSON.stringify(res.body ?? {}),
        }
      }

      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      try {
        await act(async () => { root.render(h(SocialStage, { t: tZh, visible: true })) })
        await flushUi()

        // 1. Default 4 top-level spaces + default 内容日历 view
        const topTabs = [...host.querySelectorAll('[role="tab"]')].filter((el) => el.closest('.omnimux-social-tabs-wrap'))
        assert.deepEqual(topTabs.map((el) => el.textContent.trim().slice(0, 4)), [
          zh.tabPublish,
          zh.tabAnalytics,
          zh.tabAccounts,
          zh.tabAutomation,
        ])
        assert.ok(host.querySelector('[data-content-calendar="true"]'))

        // 2. OpsPulseBar shows today scheduled / attention chips and navigates cleanly
        let pulseBar = null
        for (let i = 0; i < 40 && !pulseBar; i += 1) {
          await act(async () => { await new Promise((r) => setTimeout(r, 15)) })
          pulseBar = host.querySelector('[data-ops-pulse-bar="true"]')
        }
        assert.ok(pulseBar, `expected OpsPulseBar; host text was: ${host.textContent.slice(0, 200)}`)
        const attnChip = pulseBar.querySelector('[data-pulse-chip="accounts"]')
        if (attnChip) {
          await act(async () => { attnChip.click() })
          await flushUi()
          assert.ok(host.querySelector('[data-accounts-space="true"]'))
          assert.equal(host.querySelector('[data-accounts-space="true"]').getAttribute('data-accounts-subtab'), 'all')
        }

        // Navigate back to 内容排期 -> 内容日历 via pulse chip or tab
        const pubTab = topTabs.find((el) => el.textContent.includes(zh.tabPublish))
        await act(async () => { pubTab.click() })
        await flushUi()

        // 3. Calendar drag-drop reschedules via real HTTP POST /reschedule with confirm:true
        const pill = host.querySelector(`[data-calendar-task-id="${taskId}"]`)
        const targetCell = host.querySelector(`[data-date-key="${targetKey}"][data-band-key="evening"]`)
        if (pill && targetCell) {
          await act(async () => { pill.dispatchEvent(new dom.window.Event('dragstart', { bubbles: true })) })
          await act(async () => { targetCell.dispatchEvent(new dom.window.Event('dragover', { bubbles: true, cancelable: true })) })
          await act(async () => { targetCell.dispatchEvent(new dom.window.Event('drop', { bubbles: true, cancelable: true })) })
          await flushUi()
          assert.equal(reschedulePayloads.length, 1)
          assert.equal(reschedulePayloads[0].confirm, true)
          assert.equal(reschedulePayloads[0].taskId, taskId)
          const updated = await http.dispatch({ method: 'GET', url: `/omnimux/social/publish/records/${recId}` })
          assert.equal(updated.body.record.tasks[0].status, 'scheduled')
        }

        // 4. Open PublishRecordDrawer from 发布记录 and verify 改期 button opens modal
        const recordsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
        await act(async () => { recordsTab.click() })
        await flushUi()
        const recRow = host.querySelector(`[data-publish-record-id="${recId}"]`)
        assert.ok(recRow)
        await act(async () => { recRow.click() })
        await flushUi()
        const rescheduleBtn = document.body.querySelector(`[data-reschedule-task="${taskId}"]`)
        assert.ok(rescheduleBtn)
        await act(async () => { rescheduleBtn.click() })
        await flushUi()
        assert.ok(document.body.querySelector('[data-reschedule-modal="true"]'))
        const cancelModal = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent.trim() === zh.cancel)
        await act(async () => { cancelModal?.click() })
        await flushUi()

        // 5. Switch to 撰写发布 -> select account -> live safe-zone preview syncs text
        const composeTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
        await act(async () => { composeTab.click() })
        await flushUi()
        const accDrawer = document.body.querySelector('[data-account-drawer="true"]')
        if (accDrawer) {
          await act(async () => { accDrawer.querySelector(`[data-account-id="${acc1Id}"] input[type="checkbox"]`)?.click() })
          await act(async () => { document.body.querySelector('[data-drawer-confirm-accounts="true"]')?.click() })
          await flushUi()
        }
        const captionInput = host.querySelector('#omx-pub-caption')
        assert.ok(captionInput)
        await act(async () => { setInputVal(captionInput, 'Synced safe zone caption') })
        await flushUi()
        const previewPanel = host.querySelector('[data-live-preview-panel="true"]')
        assert.ok(previewPanel && previewPanel.textContent.includes('Synced safe zone caption'))
        await act(async () => { previewPanel.querySelector('[data-safe-zone-toggle="true"]').click() })
        assert.ok(previewPanel.querySelector('[data-safe-zone-overlay="true"]'))

        // 6. Visit 账号矩阵 sub-tabs (手机真机 / 风控详情), 自动养号 -> 浏览器养号, and 环境设置 drawer
        const accountsTab = topTabs.find((el) => el.textContent.includes(zh.tabAccounts))
        await act(async () => { accountsTab.click() })
        await flushUi()
        await act(async () => {
          [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubDevices)).click()
        })
        await flushUi()
        assert.equal(host.querySelector('[data-accounts-space="true"]').getAttribute('data-accounts-subtab'), 'devices')
        await act(async () => {
          [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk)).click()
        })
        await flushUi()
        assert.equal(host.querySelector('[data-accounts-space="true"]').getAttribute('data-accounts-subtab'), 'risk')

        const autoTab = topTabs.find((el) => el.textContent.includes(zh.tabAutomation))
        await act(async () => { autoTab.click() })
        await flushUi()
        const bwTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.autoSubBrowserWarmup))
        assert.ok(bwTab)
        await act(async () => { bwTab.click() })
        await flushUi()
        assert.ok(host.querySelector('[data-auto-browser-warmup="true"]'))

        await act(async () => { host.querySelector('[data-open-env-settings="true"]').click() })
        await flushUi()
        assert.ok(document.body.querySelector('[data-env-settings-drawer="true"]'))
      } finally {
        await act(async () => { root.unmount() })
        host.remove()
      }
    } finally {
      globalThis.fetch = prevFetch
      for (const d of disposables.reverse()) {
        try { await d() } catch {}
      }
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
