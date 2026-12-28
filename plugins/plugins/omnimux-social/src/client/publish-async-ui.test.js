import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh } from './locales.js'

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

function makeDeferred() {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

describe('PublishHubTab Async Non-Blocking UI & 1500ms Polling', () => {
  it('keeps confirm modals open with loading while network is pending, displays queued badge with disabled delete, preserves headless on retry, and polls until settled', async () => {
    const prevFetch = globalThis.fetch
    let records = [
      {
        id: 'rec_awaiting',
        platform: 'tiktok',
        title: 'Ready Single Confirm',
        visibility: 'private',
        headless: true,
        status: 'awaiting_confirm',
        tasks: [{ id: 't_await', accountId: 'acc_tt', handle: '@tt_user', status: 'awaiting_confirm' }],
      },
      {
        id: 'rec_failed_vis',
        platform: 'tiktok',
        title: 'Visible Retry Record',
        visibility: 'private',
        headless: false,
        autoClose: false,
        status: 'failed',
        tasks: [{ id: 't_fail', accountId: 'acc_tt', handle: '@tt_user', status: 'failed' }],
      },
    ]

    const publishNowGate = makeDeferred()
    const confirmGate = makeDeferred()
    let recordListCalls = 0
    const recordNowPayloads = []

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            agent: { installed: true, source: 'test' },
            core: { installed: true },
            sidecar: { running: true, state: 'running' },
            counts: { accounts: 1, profiles: 1, proxies: 1 },
          }),
        }
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            accounts: [{ id: 'acc_tt', platform: 'tiktok', handle: '@tt_user', status: 'active', loginState: 'logged_in', profileId: 'p1', agent_usable: true, consistency: { level: 'pass', score: 100 } }],
            groups: [],
          }),
        }
      }
      if (url.includes('/publish/media/upload')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            media: { sha256: 'a'.repeat(64), ext: '.mp4', kind: 'video', mimeType: 'video/mp4', fileName: 'async-clip.mp4', bytes: 2048 },
          }),
        }
      }
      if (url.includes('/publish/now')) {
        const body = JSON.parse(String(init.body || '{}'))
        await publishNowGate.promise
        const queuedRec = {
          id: 'rec_created_async',
          platform: body.platform,
          title: body.title,
          visibility: body.visibility,
          headless: true,
          status: 'queued',
          tasks: [{ id: 't_q1', accountId: 'acc_tt', handle: '@tt_user', status: 'queued', message: 'Queued for background publishing' }],
        }
        records = [queuedRec, ...records]
        return { ok: true, status: 202, text: async () => JSON.stringify({ ok: true, record: queuedRec }) }
      }
      if (url.includes('/publish/records/rec_awaiting/confirm')) {
        await confirmGate.promise
        records = records.map((r) => (r.id === 'rec_awaiting'
          ? { ...r, status: 'queued', tasks: [{ ...r.tasks[0], status: 'queued' }] }
          : r))
        return { ok: true, status: 202, text: async () => JSON.stringify({ ok: true, record: records.find((r) => r.id === 'rec_awaiting') }) }
      }
      if (url.includes('/publish/records/rec_failed_vis/publish-now')) {
        recordNowPayloads.push(JSON.parse(String(init.body || '{}')))
        return { ok: true, status: 202, text: async () => JSON.stringify({ ok: true, record: records.find((r) => r.id === 'rec_failed_vis') }) }
      }
      if (url.includes('/publish/records')) {
        recordListCalls += 1
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profiles: [{ id: 'p1' }], proxies: [], blocklists: [], extensions: [] }) }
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

      // 1. Test single-click confirm modal stays open with loading while confirm fetch is pending, then settles cleanly
      const confirmBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubConfirmBtn)
      assert.ok(confirmBtn)
      await act(async () => { confirmBtn.click() })
      await flushUi()

      let dialog = host.querySelector('[role="dialog"]')
      assert.ok(dialog)
      const modalConfirmBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubConfirmBtn)
      await act(async () => { modalConfirmBtn.click() })
      assert.ok(host.querySelector('[role="dialog"]'), 'ConfirmModal must remain open with loading while pending')
      assert.equal(modalConfirmBtn.disabled, true)
      const awaitingCardInFlight = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Ready Single Confirm'))
      const confirmCardBtnInFlight = [...awaitingCardInFlight.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubConfirmBtn)
      const deleteCardBtnInFlight = [...awaitingCardInFlight.querySelectorAll('button')].find((b) => (b.textContent.trim() === zh.pubDeleteDraft || b.getAttribute('aria-label') === zh.pubDeleteDraft))
      assert.equal(confirmCardBtnInFlight.disabled, true)
      assert.equal(deleteCardBtnInFlight.disabled, true)

      // Launch a second op concurrently on the failed card and verify card #1 remains disabled independently (inflightKeys Set)
      const failedCardBeforeResolve = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Visible Retry Record'))
      const preflightCard2Btn = [...failedCardBeforeResolve.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubRunPreflight)
      await act(async () => { preflightCard2Btn.click() })
      assert.equal(deleteCardBtnInFlight.disabled, true)

      confirmGate.resolve()
      await flushUi()
      assert.equal(host.querySelector('[role="dialog"]'), null)

      // 2. Retry failed record with headless=false preserves headless: false
      const failedCard = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Visible Retry Record'))
      assert.ok(failedCard)
      const retryNowBtn = [...failedCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubNowBtn)
      await act(async () => { retryNowBtn.click() })
      await flushUi()
      dialog = host.querySelector('[role="dialog"]')
      assert.ok(dialog)
      const dialogPublishNowBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubNowBtn)
      await act(async () => { dialogPublishNowBtn.click() })
      await flushUi()
      assert.equal(recordNowPayloads[0]?.headless, false)
      assert.equal(recordNowPayloads[0]?.autoClose, false)

      // 3. Create new publish-now auto-selects the sole active account directly into compose -> upload video -> submits -> switches to records on settle -> auto-polls
      const composeBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubAddDraft)
      await act(async () => { composeBtn.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-pub-workbench[data-single-account="true"]'))
      assert.ok(host.querySelector('[data-live-preview-panel="true"]'))

      const fileInput = host.querySelector('input[type="file"]')
      const videoFile = new dom.window.File(['mp4'], 'async-clip.mp4', { type: 'video/mp4' })
      const dropEvt = new dom.window.Event('drop', { bubbles: true, cancelable: true })
      dropEvt.dataTransfer = { files: [videoFile] }
      await act(async () => { fileInput.parentElement.dispatchEvent(dropEvt) })
      await flushUi()

      await act(async () => {
        setReactInputValue(host.querySelector('#omx-pub-title'), 'Async UI Post')
        setReactInputValue(host.querySelector('#omx-pub-caption'), 'Async UI caption')
      })
      await flushUi()

      const submitNowBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubNowBtn)
      assert.equal(submitNowBtn.disabled, false)
      await act(async () => { submitNowBtn.click() })
      await flushUi()
      dialog = host.querySelector('[role="dialog"]')
      assert.ok(dialog)
      const finalNowBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.pubNowBtn)
      await act(async () => { finalNowBtn.click() })
      // Modal remains open with confirmLoading while fetch is pending without premature tab flash
      assert.ok(host.querySelector('[role="dialog"]'))

      publishNowGate.resolve()
      await flushUi()
      assert.equal(host.querySelector('[role="dialog"]'), null)
      assert.ok(host.textContent.includes(zh.pubSubTabRecords))

      const queuedCard = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Async UI Post'))
      assert.ok(queuedCard)
      assert.ok(queuedCard.textContent.includes(zh.pubStageQueued))
      const delBtnWhileQueued = [...queuedCard.querySelectorAll('button')].find((b) => (b.textContent.trim() === zh.pubDeleteDraft || b.getAttribute('aria-label') === zh.pubDeleteDraft))
      assert.equal(delBtnWhileQueued.disabled, true)

      // Verify 1500ms background poll fires and stops once record finishes
      const callsBeforePoll = recordListCalls
      records = records.map((r) => ({ ...r, status: 'published', tasks: r.tasks.map((t) => ({ ...t, status: 'published' })) }))
      await act(async () => {
        await new Promise((r) => setTimeout(r, 1750))
      })
      await flushUi()
      assert.ok(recordListCalls > callsBeforePoll)

      const settledCard = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Async UI Post'))
      const delBtnAfterSettled = [...settledCard.querySelectorAll('button')].find((b) => (b.textContent.trim() === zh.pubDeleteDraft || b.getAttribute('aria-label') === zh.pubDeleteDraft))
      assert.equal(delBtnAfterSettled.disabled, false)
    } finally {
      act(() => { root.unmount() })
      host.remove()
      globalThis.fetch = prevFetch
    }
  })
})
