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

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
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

const { TiktokSelectionStage } = loadModule('./TiktokSelectionStage.jsx')
const { DiscoveryPanel } = loadModule('./DiscoveryPanel.jsx')
const { LibraryAssetsPanel } = loadModule('./LibraryAssetsPanel.jsx')
const { AutomationRiskPanel } = loadModule('./AutomationRiskPanel.jsx')
const { ThreeGatePanel } = loadModule('./ThreeGatePanel.jsx')

const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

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
      await new Promise((r) => setTimeout(r, 10))
    })
  }
}

function setInputValue(input, value) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  setter.call(input, value)
  input._valueTracker?.setValue('')
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
  input.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
}

function findButton(root, text) {
  return [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text || b.textContent.includes(text))
}

function findTab(root, label) {
  return [...root.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes(label))
}

describe('Batch 2 client regressions', () => {
  it('keeps internal tabs alive preserving discovery keyword draft and renders non-blocking job cards', async () => {
    const prevFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url).replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
      const body = init.body ? JSON.parse(init.body) : undefined
      calls.push({ path, method: String(init.method || 'GET').toUpperCase(), body })
      if (path === '/overview') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            stats: {},
            capabilities: { hasSocialDataSeam: true },
            regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }],
            categories: [],
            snapshots: [],
            settings: { concurrency: 3, dailyAssetCap: 1000, excludedCategories: [], defaultImagePrompt: 'p', defaultVideoPrompt: 'v' },
          }),
        }
      }
      if (path === '/jobs') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            jobs: [
              {
                id: 'job_run',
                kind: 'image',
                status: 'running',
                title: 'Running Batch',
                progress: { completed: 1, total: 2, failed: 0 },
                items: [],
              },
              {
                id: 'job_partial',
                kind: 'image',
                status: 'partial',
                title: 'Partial Batch',
                progress: { completed: 1, total: 2, failed: 1 },
                items: [{ itemId: 'lib-1', slotId: 'img-fail', kind: 'image', status: 'failed', error: 'timeout' }],
              },
            ],
          }),
        }
      }
      if (path === '/settings') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            settings: { concurrency: 3, dailyAssetCap: 1000, excludedCategories: [], defaultImagePrompt: 'p', defaultVideoPrompt: 'v' },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({ items: [], tasks: [], schedules: [], runs: [], words: [], accepted: true }) }
    }

    const ui = mount(h(TiktokSelectionStage, { t: tZh, visible: true }))
    try {
      await flushUi()
      assert.equal(ui.host.querySelectorAll('.omnimux-ttsel-tab-panel').length, 1)
      await act(async () => { findTab(ui.host, zh.modeSearch).click() })
      await flushUi()
      const searchInput = ui.host.querySelector(`input[placeholder="${zh.keywordTitlePlaceholder}"]`)
      assert.ok(searchInput)
      await act(async () => { setInputValue(searchInput, 'KeepAliveQuery') })

      // Verify async job cards render with progress, per-slot retry, and terminal dismiss
      const runningCard = ui.host.querySelector('[data-job-id="job_run"]')
      const partialCard = ui.host.querySelector('[data-job-id="job_partial"]')
      assert.ok(runningCard && partialCard)
      assert.ok(runningCard.textContent.includes('1/2'))
      assert.equal(Boolean(findButton(runningCard, zh.dismiss)), false)

      await act(async () => { findButton(partialCard, zh.retrySlot).click() })
      await flushUi()
      const retryCall = calls.find((c) => c.path === '/assets/generate' && c.body?.kind === 'retry_slot')
      assert.ok(retryCall)
      assert.equal(retryCall.body.itemId, 'lib-1')
      assert.equal(retryCall.body.slotId, 'img-fail')
      assert.equal(retryCall.body.awaitCompletion, false)

      await act(async () => { findButton(partialCard, zh.dismiss).click() })
      await flushUi()
      assert.equal(ui.host.querySelector('[data-job-id="job_partial"]'), null)

      // Switch to library tab and back -> discovery stays mounted and keeps keyword value
      await act(async () => { findTab(ui.host, zh.tabLibrary).click() })
      await flushUi()
      const discPanel = ui.host.querySelector('.omnimux-ttsel-tab-panel[data-tab="discovery"]')
      assert.equal(discPanel.getAttribute('data-active'), 'false')
      assert.equal(discPanel.hasAttribute('hidden'), true)

      // Open risk settings tab, edit concurrency draft, switch away & back -> draft not clobbered
      await act(async () => { findTab(ui.host, zh.tabRiskSettings).click() })
      await flushUi()
      await act(async () => { findTab(ui.host, zh.systemSettings).click() })
      await flushUi()
      const concInput = [...ui.host.querySelectorAll('input')].find((el) => el.value === '3')
      assert.ok(concInput)
      await act(async () => { setInputValue(concInput, '7') })
      await act(async () => { findTab(ui.host, zh.tabDiscovery).click() })
      await flushUi()
      assert.equal(searchInput.value, 'KeepAliveQuery')
      await act(async () => { findTab(ui.host, zh.tabRiskSettings).click() })
      await flushUi()
      assert.equal(concInput.value, '7')
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })

  it('shows bulk-add loading lock and dismissible inline blocked risk banner in DiscoveryPanel', async () => {
    const prevFetch = globalThis.fetch
    let resolveIngest
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url).replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
      if (path === '/discovery/rank') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              { productId: 'p1', rank: 1, title: 'Clean Mug', priceDisplay: '$12', inLibrary: false },
              { productId: 'p2', rank: 2, title: 'Blocked Brand Toy', priceDisplay: '$15', inLibrary: false },
            ],
            total: 2,
            page: 1,
            totalPages: 1,
          }),
        }
      }
      if (path === '/library/ingest' && (init.method || 'GET').toUpperCase() === 'POST') {
        return new Promise((resolve) => { resolveIngest = resolve })
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }

    const ui = mount(h(DiscoveryPanel, {
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      await act(async () => { findButton(ui.host, zh.queryRank).click() })
      await flushUi()

      const selectAll = ui.host.querySelector(`input[aria-label="${zh.selectPageAllAria}"]`)
      await act(async () => { selectAll.click() })
      await flushUi()

      const bulkBtn = findButton(ui.host, `${zh.addToLibrary} (2)`)
      const clearBtn = findButton(ui.host, zh.clearSelection)
      const rowCheckbox = ui.host.querySelector('tbody input[type="checkbox"]')
      await act(async () => { bulkBtn.click() })
      await flushUi()

      assert.equal(bulkBtn.disabled, true)
      assert.equal(clearBtn.disabled, true)
      assert.equal(rowCheckbox.disabled, true)

      resolveIngest({
        ok: true,
        status: 200,
        json: async () => ({
          addedCount: 1,
          duplicatedCount: 0,
          blockedCount: 1,
          added: [{ productId: 'p1' }],
          duplicated: [],
          blocked: [{ productId: 'p2', title: 'Blocked Brand Toy', hits: [{ term: 'Disney' }] }],
        }),
      })
      await flushUi()

      const alert = ui.host.querySelector('[role="alert"]')
      assert.ok(alert)
      assert.ok(alert.textContent.includes('Blocked Brand Toy'))
      assert.ok(alert.textContent.includes('Disney'))

      await act(async () => { findButton(alert, zh.dismiss).click() })
      await flushUi()
      assert.equal(ui.host.querySelector('[role="alert"]'), null)
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })

  it('Studio passes explicit counts/skipExisting:false, renders generating & retry slot, and AutomationRiskPanel tracks per-schedule active set', async () => {
    const prevFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url).replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
      const body = init.body ? JSON.parse(init.body) : undefined
      calls.push({ path, body })
      if (path === '/library') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{
              id: 'lib-studio',
              productId: 'p-studio',
              title: 'Studio Product',
              coverUrl: 'https://cdn.example.com/fallback.png',
              hasLocalCover: true,
              localCoverUrl: '/omnimux/tiktok-selection/assets/media/lib-studio/cover',
              selectionStatus: 'approved',
              assetStatus: 'generating',
              generatedImages: [
                { id: 'img-gen', kind: 'image', status: 'generating', path: '' },
                { id: 'img-bad', kind: 'image', status: 'failed', error: 'quota' },
              ],
              generatedVideos: [],
            }],
          }),
        }
      }
      if (path === '/schedules') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            schedules: [
              { id: 'sch-1', name: 'Schedule One', enabled: true, frequency: 'daily', timeOfDay: '09:00', timezone: 'UTC', region: 'US', source: 'rank', maxPages: 1, maxIngest: 10, totalIngested: 0, totalRuns: 0 },
              { id: 'sch-2', name: 'Schedule Two', enabled: true, frequency: 'daily', timeOfDay: '10:00', timezone: 'UTC', region: 'US', source: 'rank', maxPages: 1, maxIngest: 10, totalIngested: 0, totalRuns: 0 },
            ],
          }),
        }
      }
      if (path === '/runs') {
        return { ok: true, status: 200, json: async () => ({ runs: [] }) }
      }
      return { ok: true, status: 200, json: async () => ({ accepted: true }) }
    }

    const libUi = mount(h(LibraryAssetsPanel, { overview: {}, t: tZh, onNotify: () => {} }))
    try {
      await flushUi()
      const thumb = libUi.host.querySelector('img.omnimux-ttsel-thumb')
      assert.equal(thumb.getAttribute('src'), '/omnimux/tiktok-selection/assets/media/lib-studio/cover')
      await act(async () => { thumb.dispatchEvent(new dom.window.Event('error')) })
      await flushUi()
      assert.equal(thumb.getAttribute('src'), 'https://cdn.example.com/fallback.png')

      await act(async () => { findButton(libUi.host, zh.assetStudio).click() })
      await flushUi()
      assert.ok(libUi.host.querySelector('.omnimux-ttsel-generating-slot'))

      await act(async () => { findButton(libUi.host, zh.generateTwoImages).click() })
      await flushUi()
      const genImgCall = calls.find((c) => c.path === '/assets/generate' && c.body?.kind === 'image')
      assert.equal(genImgCall.body.countPerProduct, 2)
      assert.equal(genImgCall.body.skipExisting, false)
      assert.equal(genImgCall.body.awaitCompletion, false)

      await act(async () => { findButton(libUi.host, zh.retrySlot).click() })
      await flushUi()
      assert.ok(calls.some((c) => c.path === '/assets/generate' && c.body?.kind === 'retry_slot' && c.body?.slotId === 'img-bad'))

      await act(async () => { findTab(libUi.host, zh.studioVideosTab).click() })
      await flushUi()
      await act(async () => { findButton(libUi.host, zh.generateOneVideo).click() })
      await flushUi()
      const genVidCall = calls.find((c) => c.path === '/assets/generate' && c.body?.kind === 'video')
      assert.equal(genVidCall.body.countPerProduct, 1)
      assert.equal(genVidCall.body.skipExisting, false)
      assert.equal(genVidCall.body.awaitCompletion, false)
    } finally {
      libUi.close()
    }

    const schUi = mount(h(AutomationRiskPanel, {
      section: 'automation',
      overview: {},
      activeScheduleIds: new Set(['sch-1']),
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      const rows = [...schUi.host.querySelectorAll('tbody tr')]
      const btn1 = findButton(rows[0], zh.runNow)
      const btn2 = findButton(rows[1], zh.runNow)
      assert.equal(btn1.disabled, true)
      assert.equal(btn2.disabled, false)
    } finally {
      schUi.close()
      globalThis.fetch = prevFetch
    }
  })

  it('ThreeGatePanel disables retryIncomplete when 0 retryable items and sends awaitCompletion: false when enabled', async () => {
    const prevFetch = globalThis.fetch
    const calls = []
    const makeTask = (id, status, g2, g3) => ({
      id,
      status,
      criteria: { source: 'rank', region: 'US' },
      startedAt: '2026-12-01T10:00:00.000Z',
      logs: [],
      metrics: { g1: { input: 1, pass: 1, fail: 0 }, g2: { input: 1, pass: 1, fail: 0 }, g3: { input: g3.length, pass: 0, fail: 0, incomplete: g3.filter((x) => x.conclusion === 'incomplete').length } },
      gateItems: { g1: [], g2, g3 },
    })
    const taskNone = makeTask('T-NONE', 'completed', [{ id: 'g2-1', productId: 'p1', conclusion: 'pass' }], [{ id: 'g3-1', productId: 'p1', conclusion: 'pass' }])
    const taskSome = makeTask('T-SOME', 'stopped', [{ id: 'g2-2', productId: 'p2', conclusion: 'pass' }], [])

    globalThis.fetch = async (url, init = {}) => {
      const path = String(url).replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
      const body = init.body ? JSON.parse(init.body) : undefined
      calls.push({ path, body })
      if (path === '/tasks') return { ok: true, status: 200, json: async () => ({ tasks: [taskNone, taskSome] }) }
      if (path === '/tasks/T-NONE') return { ok: true, status: 200, json: async () => ({ task: taskNone }) }
      if (path === '/tasks/T-SOME') return { ok: true, status: 200, json: async () => ({ task: taskSome }) }
      if (path === '/tasks/T-SOME/control') return { ok: true, status: 200, json: async () => ({ ok: true, task: { ...taskSome, status: 'g3_running' } }) }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }

    const ui = mount(h(ThreeGatePanel, {
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      await act(async () => { findButton(ui.host, 'T-NONE').click() })
      await flushUi()
      assert.equal(findButton(ui.host, zh.retryIncomplete).disabled, true)

      await act(async () => { findButton(ui.host, 'T-SOME').click() })
      await flushUi()
      const retryBtn = findButton(ui.host, zh.retryIncomplete)
      assert.equal(retryBtn.disabled, false)
      await act(async () => { retryBtn.click() })
      await flushUi()
      const ctrlCall = calls.find((c) => c.path === '/tasks/T-SOME/control')
      assert.equal(ctrlCall.body.action, 'retry_incomplete')
      assert.equal(ctrlCall.body.awaitCompletion, false)
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
    }
  })
})
