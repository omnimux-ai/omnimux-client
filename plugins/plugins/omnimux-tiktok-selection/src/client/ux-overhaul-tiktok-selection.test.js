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
const { ThreeGatePanel } = loadModule('./ThreeGatePanel.jsx')
const { AutomationRiskPanel } = loadModule('./AutomationRiskPanel.jsx')

const makeTranslator = (dict) => (key) => (typeof dict[key] === 'string' ? dict[key] : key)
const tZh = makeTranslator(zh)
const tEn = makeTranslator(en)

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

function makeMockFetch({ initialTask } = {}) {
  const calls = []
  let activeTask = initialTask || {
    id: 'OMSEL-TEST-1',
    status: 'g2_running',
    criteria: { source: 'rank', region: 'US' },
    startedAt: '2026-12-01T10:00:00.000Z',
    logs: ['[G1] started'],
    metrics: { fetchedPages: 2, g1: { input: 20, pass: 5, fail: 15 }, g2: { input: 5, pass: 0, fail: 0 }, g3: { input: 0, pass: 0, fail: 0 }, ingestedCount: 0 },
    gateItems: {
      g1: [{ id: 'gi-1', gate: 'g1', productId: 'p-1', title: 'Mini Blender', conclusion: 'fail', reasonCode: 'G1_LOW_ACCEL', shortReason: 'Too slow', detailReason: 'Acceleration below 1.1x', evidence: { sales7d: 12, accelRatio: 0.9 } }],
      g2: [],
      g3: [],
    },
  }

  const libraryItems = [
    {
      id: 'lib-1',
      productId: 'p-100',
      region: 'US',
      title: 'Portable Serum Diffuser',
      coverUrl: '',
      priceDisplay: '$19.99',
      commissionRate: 15,
      sales7d: 320,
      selectionStatus: 'approved',
      assetStatus: 'ready',
      generatedImages: [{ id: 'img_1', status: 'ready', path: '/tmp/assets/img_1.png', model: 'flux-pro' }],
      generatedVideos: [{ id: 'vid_1', status: 'ready', path: '/tmp/assets/vid_1.mp4', model: 'veo-2' }],
      videoScript: {
        hook: 'Stop dull skin in 10 seconds',
        sellingPoints: ['Nano mist', 'USB-C rechargeable'],
        scenes: [{ timeRange: '0-3s', visual: 'Mist close-up', voiceover: 'Meet your pocket spa' }],
        cta: 'Tap orange cart now',
      },
    },
  ]

  globalThis.fetch = async (url, init = {}) => {
    const rawUrl = String(url)
    const path = rawUrl.replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
    const method = String(init.method || 'GET').toUpperCase()
    const body = init.body ? JSON.parse(init.body) : undefined
    calls.push({ url: rawUrl, path, method, body })

    if (method === 'GET' && path === '/overview') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stats: { tasksTotal: 1, libraryTotal: 1, approvedCount: 1, pendingCount: 0, assetsReadyCount: 1, activeSchedulesCount: 1 },
          capabilities: { hasSocialDataSeam: true },
          regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }],
          categories: ['Beauty & Personal Care'],
          snapshots: [],
          settings: { concurrency: 3, dailyAssetCap: 2000, excludedCategories: [], defaultImagePrompt: 'p', defaultVideoPrompt: 'v' },
        }),
      }
    }
    if (method === 'POST' && path === '/discovery/rank') {
      return { ok: true, status: 200, json: async () => ({ items: [], total: 0, page: 1 }) }
    }
    if (method === 'POST' && path === '/gate/dry-run') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ matchedTotal: 40, maxProcessCount: 20, stages: [{ stage: 'G1', maxCalls: 2, unitCostNote: 'Free' }], summary: 'OK' }),
      }
    }
    if (method === 'POST' && path === '/tasks') {
      return { ok: true, status: 200, json: async () => activeTask }
    }
    if (method === 'GET' && path === '/tasks') {
      return { ok: true, status: 200, json: async () => ({ tasks: [activeTask] }) }
    }
    if (method === 'GET' && path.startsWith('/tasks/')) {
      return { ok: true, status: 200, json: async () => ({ task: activeTask }) }
    }
    if (method === 'POST' && path.endsWith('/control')) {
      if (body?.action === 'stop') {
        activeTask = { ...activeTask, status: 'stopped' }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true, task: activeTask }) }
    }
    if (method === 'GET' && path === '/library') {
      return { ok: true, status: 200, json: async () => ({ items: libraryItems }) }
    }
    if (method === 'POST' && path === '/library/remove') {
      return { ok: true, status: 200, json: async () => ({ ok: true, removedCount: 1 }) }
    }
    if (method === 'GET' && path === '/schedules') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schedules: [{ id: 'sch-1', name: 'Morning US Watch', enabled: true, frequency: 'daily', timeOfDay: '09:00', timezone: 'UTC', region: 'US', source: 'rank', maxPages: 2, maxIngest: 20, totalIngested: 5, totalRuns: 1 }],
        }),
      }
    }
    if (method === 'GET' && path === '/runs') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          runs: [{ id: 'run-1', scheduleName: 'Morning US Watch', status: 'failed', trigger: 'manual', sourceSummary: 'US rank', pulledCount: 10, addedCount: 0, duplicatedCount: 0, blockedCount: 0, startedAt: '2026-12-01T10:00:00.000Z' }],
        }),
      }
    }
    if (method === 'GET' && path === '/risk-words') {
      return { ok: true, status: 200, json: async () => ({ words: [{ id: 'rw-1', term: 'Disney', zhName: '', enabled: true, source: 'Manual', createdAt: '2026-12-01T10:00:00.000Z' }] }) }
    }
    if (method === 'GET' && path === '/settings') {
      return { ok: true, status: 200, json: async () => ({ settings: { concurrency: 4, dailyAssetCap: 1500, excludedCategories: [], defaultImagePrompt: 'img', defaultVideoPrompt: 'vid' } }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }
  return calls
}

function findButton(root, text) {
  return [...root.querySelectorAll('button')].find((b) => b.textContent.trim() === text || b.textContent.includes(text))
}

function findTab(root, label) {
  return [...root.querySelectorAll('[role="tab"]')].find((b) => b.textContent.includes(label))
}

async function assertStopSurvivesLatePoll(initialStatus, initialLabel) {
  const prevFetch = globalThis.fetch
  const prevSetInterval = globalThis.setInterval
  const prevClearInterval = globalThis.clearInterval
  const intervals = []
  let nextTimerId = 500
  globalThis.setInterval = (fn, ms) => {
    if (Number(ms) === 2000) {
      const id = ++nextTimerId
      intervals.push({ id, fn })
      return id
    }
    return prevSetInterval(fn, ms)
  }
  globalThis.clearInterval = (id) => {
    const idx = intervals.findIndex((entry) => entry.id === id)
    if (idx >= 0) intervals.splice(idx, 1)
    prevClearInterval(id)
  }

  let currentStatus = initialStatus
  let resolveStalePollGet = null
  let holdNextPollGet = false
  const makeTask = (status) => ({
    id: 'OMSEL-RACE-1',
    status,
    criteria: { source: 'rank', region: 'US' },
    startedAt: '2026-12-01T10:00:00.000Z',
    logs: [],
    metrics: { fetchedPages: 1, g1: { input: 10, pass: 5, fail: 5 }, g2: { input: 5, pass: 0, fail: 0 }, g3: { input: 0, pass: 0, fail: 0 }, ingestedCount: 0 },
    gateItems: { g1: [], g2: [], g3: [] },
  })

  globalThis.fetch = async (url, opts = {}) => {
    const method = (opts.method || 'GET').toUpperCase()
    const path = String(url).split('?')[0].replace('/omnimux/tiktok-selection', '')
    if (method === 'GET' && path === '/tasks') {
      return { ok: true, status: 200, json: async () => ({ tasks: [makeTask(currentStatus)] }) }
    }
    if (method === 'GET' && path === '/tasks/OMSEL-RACE-1') {
      if (holdNextPollGet) {
        holdNextPollGet = false
        return new Promise((resolve) => { resolveStalePollGet = resolve })
      }
      return { ok: true, status: 200, json: async () => ({ task: makeTask(currentStatus) }) }
    }
    if (method === 'POST' && path === '/tasks/OMSEL-RACE-1/control') {
      currentStatus = 'stopped'
      return { ok: true, status: 200, json: async () => ({ ok: true, task: makeTask('stopped') }) }
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) }
  }

  const gateUi = mount(h(ThreeGatePanel, {
    overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
    t: tZh,
    onNotify: () => {},
  }))
  try {
    await flushUi()
    await act(async () => { findButton(gateUi.host, 'OMSEL-RACE-1').click() })
    await flushUi()
    assert.ok(gateUi.host.textContent.includes(initialLabel))
    assert.ok(intervals.length >= 1, 'polling interval should be registered')

    // Trigger poll whose getTask resolves stale running state late
    holdNextPollGet = true
    await act(async () => { intervals.at(-1).fn() })
    await flushUi()
    assert.equal(typeof resolveStalePollGet, 'function')

    await act(async () => { findButton(gateUi.host, zh.stopTask).click() })
    await flushUi()
    assert.ok(gateUi.host.textContent.includes(zh.gateStopped))

    resolveStalePollGet({ ok: true, status: 200, json: async () => ({ task: makeTask(initialStatus) }) })
    await flushUi()
    assert.ok(gateUi.host.textContent.includes(zh.gateStopped), initialStatus)
    assert.equal(gateUi.host.textContent.includes(initialLabel), false)
  } finally {
    gateUi.close()
    globalThis.fetch = prevFetch
    globalThis.setInterval = prevSetInterval
    globalThis.clearInterval = prevClearInterval
  }
}

describe('omnimux-tiktok-selection UX overhaul (Issue #432)', () => {
  it('keeps strict zh/en locale alignment, 6 exact tabs, and zero CJK in English panels', async () => {
    for (const [k, v] of [...Object.entries(zh), ...Object.entries(en)]) {
      assert.equal(v.includes('·'), false, `${k} must not contain middle dot`)
      assert.equal(/一键/.test(v), false, `${k} must not contain marketing copy`)
      assert.equal(/我/.test(v), false, `${k} must not contain 1st-person pronoun`)
    }
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())

    makeMockFetch()
    const stageUi = mount(h(TiktokSelectionStage, { t: tEn, visible: true }))
    await flushUi()
    for (const tabLabel of [en.tabDiscovery, en.tabThreeGate, en.tabLibrary, en.tabAssets, en.tabAutomation, en.tabRiskSettings]) {
      await act(async () => { findTab(stageUi.host, tabLabel).click() })
      await flushUi()
      assert.equal(/[\u4e00-\u9fff]/.test(stageUi.host.textContent), false, `EN panel ${tabLabel} leaked CJK: ${stageUi.host.textContent}`)
    }
    stageUi.close()
  })

  it('DiscoveryPanel renders English results and drawer cleanly without CJK or IMG placeholders', async () => {
    const prevFetch = globalThis.fetch
    globalThis.fetch = async (url, init = {}) => {
      const path = String(url).replace(/^\/omnimux\/tiktok-selection/, '').split('?')[0]
      if ((init.method || 'GET').toUpperCase() === 'POST' && path === '/discovery/rank') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{
              productId: 'p-en-1',
              rank: 1,
              title: 'Travel Brush Set',
              coverUrl: '',
              priceDisplay: '$14.99',
              totalSales: 12000,
              sales7d: 850,
              accelRatio: 1.35,
              commissionRate: 12,
              creatorsCount: 40,
              rating: 4.8,
              reviewCount: 310,
              shopName: 'Glow Studio',
              category: 'Beauty',
              inLibrary: false,
            }],
            total: 1,
            page: 1,
            totalPages: 1,
            cached: true,
          }),
        }
      }
      if (path.includes('/detail')) {
        return { ok: true, status: 200, json: async () => ({ status: 'cached', product: { productId: 'p-en-1', title: 'Travel Brush Set' } }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }
    try {
      const ui = mount(h(DiscoveryPanel, {
        overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: ['Beauty'], snapshots: [] },
        t: tEn,
        onNotify: () => {},
      }))
      try {
        await flushUi()
        await act(async () => { findButton(ui.host, en.queryRank).click() })
        await flushUi()
        assert.equal(ui.host.textContent.includes('IMG'), false)
        assert.equal(/[\u4e00-\u9fff]/.test(ui.host.textContent), false, `EN DiscoveryPanel leaked CJK: ${ui.host.textContent}`)
        await act(async () => { findButton(ui.host, 'Travel Brush Set').click() })
        await flushUi()
        assert.equal(document.body.textContent.includes('IMG'), false)
        assert.equal(/[\u4e00-\u9fff]/.test(document.body.textContent), false, `EN Discovery drawer leaked CJK: ${document.body.textContent}`)
      } finally {
        ui.close()
      }
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('ThreeGatePanel creates non-blocking tasks (awaitCompletion: false), exposes Stop, collapses raw JSON evidence, and avoids Badge variant=danger', async () => {
    const calls = makeMockFetch()
    const notifyCalls = []
    const ui = mount(h(ThreeGatePanel, {
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
      t: tZh,
      onNotify: (m, err) => notifyCalls.push({ m, err }),
    }))
    await flushUi()

    await act(async () => { findButton(ui.host, zh.dryRunEstimate).click() })
    await flushUi()
    const dialog = ui.host.querySelector('[role="dialog"]')
    assert.ok(dialog)
    await act(async () => { findButton(dialog, zh.confirmCreateTask).click() })
    await flushUi()

    const createCall = calls.find((c) => c.path === '/tasks' && c.method === 'POST')
    assert.ok(createCall)
    assert.equal(createCall.body.awaitCompletion, false)
    assert.equal(notifyCalls.filter((n) => !n.err).length, 0, 'clean createTask must not emit Show-Dont-Tell success toast')

    // Visible Stop button while active
    const stopBtn = findButton(ui.host, zh.stopTask)
    assert.ok(stopBtn)
    await act(async () => { stopBtn.click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path.endsWith('/control') && c.body?.action === 'stop'), true)

    // Evidence drawer keeps .omnimux-ttsel-evidence-pre collapsed inside <details>
    await act(async () => { findButton(ui.host, 'G1').click() })
    await flushUi()
    await act(async () => { findButton(ui.host, zh.viewEvidence).click() })
    await flushUi()
    const details = document.body.querySelector('details.omnimux-ttsel-details')
    assert.ok(details)
    assert.equal(details.hasAttribute('open'), false)
    assert.ok(details.querySelector('.omnimux-ttsel-evidence-pre'))

    ui.close()
  })

  it('LibraryAssetsPanel renders live Studio media & structured script, fixes ConfirmModal props, and re-queries on Reset', async () => {
    const calls = makeMockFetch()
    const notifyCalls = []
    const ui = mount(h(LibraryAssetsPanel, {
      assetsOnly: false,
      overview: { stats: { libraryTotal: 1, approvedCount: 1, pendingCount: 0, assetsReadyCount: 1 } },
      t: tZh,
      onNotify: (m, err) => notifyCalls.push({ m, err }),
    }))
    await flushUi()

    // Open Asset Studio & check image + video + structured script
    await act(async () => { findButton(ui.host, zh.assetStudio).click() })
    await flushUi()
    const studioImg = ui.host.querySelector('img.omnimux-ttsel-media-img')
    assert.ok(studioImg)
    assert.equal(studioImg.getAttribute('src'), '/omnimux/tiktok-selection/assets/media/lib-1/img_1')

    await act(async () => { findTab(ui.host, zh.studioVideosTab).click() })
    await flushUi()
    const studioVideo = ui.host.querySelector('video.omnimux-ttsel-media-video')
    assert.ok(studioVideo)
    assert.equal(studioVideo.getAttribute('src'), '/omnimux/tiktok-selection/assets/media/lib-1/vid_1')
    assert.ok(ui.host.textContent.includes('Stop dull skin in 10 seconds'))
    assert.equal(Boolean(findButton(ui.host, zh.close)), false)
    await act(async () => { findButton(ui.host.querySelector('[role="dialog"]'), '×')?.click?.() })

    // Close modal cleanly via unmount + remount clean instance for ConfirmModal & Reset checks
    ui.close()
    const calls2 = makeMockFetch()
    const ui2 = mount(h(LibraryAssetsPanel, {
      assetsOnly: false,
      overview: { stats: { libraryTotal: 1, approvedCount: 1, pendingCount: 0, assetsReadyCount: 1 } },
      t: tZh,
      onNotify: (m, err) => notifyCalls.push({ m, err }),
    }))
    await flushUi()

    const checkbox = ui2.host.querySelector('tbody input[type="checkbox"]')
    await act(async () => { checkbox.click() })
    await flushUi()
    await act(async () => { findButton(ui2.host, zh.batchRemove).click() })
    await flushUi()
    const confirmDialog = ui2.host.querySelector('[role="dialog"]')
    assert.ok(confirmDialog)
    assert.ok(confirmDialog.textContent.includes(zh.confirmRemovePrefix))
    assert.ok(findButton(confirmDialog, zh.cancel))
    await act(async () => { findButton(confirmDialog, zh.confirmRemove).click() })
    await flushUi()
    assert.equal(calls2.some((c) => c.path === '/library/remove' && c.body?.confirm === true), true)

    const libGetBeforeReset = calls2.filter((c) => c.path === '/library' && c.method === 'GET').length
    await act(async () => { findButton(ui2.host, zh.reset).click() })
    await flushUi()
    const libGetAfterReset = calls2.filter((c) => c.path === '/library' && c.method === 'GET').length
    assert.equal(libGetAfterReset > libGetBeforeReset, true, 'Reset must re-query library immediately')
    assert.equal(notifyCalls.filter((n) => !n.err).length, 0, 'clean library mutations must not emit routine success toasts')

    ui2.close()
  })

  it('AutomationRiskPanel guards deletions & reset defaults with ConfirmModal and disables empty modal submits', async () => {
    const calls = makeMockFetch()
    const ui = mount(h(AutomationRiskPanel, {
      section: 'automation',
      overview: {},
      t: tZh,
      onNotify: () => {},
    }))
    await flushUi()

    // Empty schedule submit is disabled
    await act(async () => { findButton(ui.host, zh.newSchedule).click() })
    await flushUi()
    const schDialog = ui.host.querySelector('[role="dialog"]')
    assert.equal(findButton(schDialog, zh.createScheduleSubmit).disabled, true)
    await act(async () => { findButton(schDialog, zh.cancel).click() })
    await flushUi()

    // Delete schedule requires ConfirmModal
    await act(async () => { findButton(ui.host, zh.deleteScheduleAction).click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/schedules' && c.body?.action === 'delete'), false)
    const delSchDialog = ui.host.querySelector('[role="dialog"]')
    await act(async () => { findButton(delSchDialog, zh.confirmDeleteSchedule).click() })
    await flushUi()
    assert.equal(calls.some((c) => c.path === '/schedules' && c.body?.action === 'delete' && c.body?.confirm === true), true)
    ui.close()

    // Risk section: Delete word + Reset defaults both require ConfirmModal
    const callsRisk = makeMockFetch()
    const riskUi = mount(h(AutomationRiskPanel, {
      section: 'risk',
      overview: {},
      t: tZh,
      onNotify: () => {},
    }))
    await flushUi()
    await act(async () => { findButton(riskUi.host, zh.deleteScheduleAction).click() })
    await flushUi()
    assert.equal(callsRisk.some((c) => c.path === '/risk-words' && c.body?.action === 'delete'), false)
    await act(async () => { findButton(riskUi.host.querySelector('[role="dialog"]'), zh.confirmDeleteWord).click() })
    await flushUi()
    assert.equal(callsRisk.some((c) => c.path === '/risk-words' && c.body?.action === 'delete' && c.body?.confirm === true), true)

    await act(async () => { findTab(riskUi.host, zh.systemSettings).click() })
    await flushUi()
    await act(async () => { findButton(riskUi.host, zh.resetDefaults).click() })
    await flushUi()
    assert.equal(callsRisk.some((c) => c.path === '/settings' && c.body?.action === 'reset'), false)
    await act(async () => { findButton(riskUi.host.querySelector('[role="dialog"]'), zh.confirmResetDefaults).click() })
    await flushUi()
    assert.equal(callsRisk.some((c) => c.path === '/settings' && c.body?.action === 'reset'), true)
    riskUi.close()
  })

  it('LibraryAssetsPanel and ThreeGatePanel drop stale out-of-order responses and stopped-task poll overwrites', async () => {
    const prevFetch = globalThis.fetch

    // 1. LibraryAssetsPanel: slower initial query resolves after newer explicit query
    let resolveSlowLibrary
    let libCall = 0
    globalThis.fetch = async (url) => {
      const path = String(url).split('?')[0].replace('/omnimux/tiktok-selection', '')
      if (path === '/library') {
        libCall += 1
        if (libCall === 1) {
          return new Promise((resolve) => { resolveSlowLibrary = resolve })
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{
              id: 'lib-fresh',
              productId: 'p-fresh',
              title: 'Fresh Query Product',
              region: 'US',
              selectionStatus: 'pending_review',
              assetStatus: 'none',
              generatedImages: [],
              generatedVideos: [],
              metrics: {},
            }],
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    }

    const libUi = mount(h(LibraryAssetsPanel, {
      assetsOnly: false,
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }] },
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      assert.equal(typeof resolveSlowLibrary, 'function')
      await act(async () => { findButton(libUi.host, zh.reset).click() })
      await flushUi()
      assert.ok(libUi.host.textContent.includes('Fresh Query Product'))

      resolveSlowLibrary({
        ok: true,
        status: 200,
        json: async () => ({
          items: [{
            id: 'lib-stale',
            productId: 'p-stale',
            title: 'Stale Old Product',
            region: 'US',
            selectionStatus: 'pending_review',
            assetStatus: 'none',
            generatedImages: [],
            generatedVideos: [],
            metrics: {},
          }],
        }),
      })
      await flushUi()
      assert.ok(libUi.host.textContent.includes('Fresh Query Product'))
      assert.equal(libUi.host.textContent.includes('Stale Old Product'), false)
    } finally {
      libUi.close()
      globalThis.fetch = prevFetch
    }
    await assertStopSurvivesLatePoll('g2_running', zh.gateG2Running)
  })

  it('LibraryAssetsPanel reloads with live filters after async mutation and ThreeGatePanel does not self-starve under slow >2s polls', async () => {
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const prevClearInterval = globalThis.clearInterval

    // Part 1: LibraryAssetsPanel mutation finishes after filter change -> uses latest query
    let resolveRemove
    const libUrls = []
    globalThis.fetch = async (url, opts = {}) => {
      const s = String(url)
      const path = s.split('?')[0].replace('/omnimux/tiktok-selection', '')
      if (path === '/library') {
        libUrls.push(s)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [{
              id: 'lib-live-1',
              productId: 'p-live-1',
              title: 'Live Filter Product',
              region: 'US',
              selectionStatus: 'pending_review',
              assetStatus: 'none',
              generatedImages: [],
              generatedVideos: [],
              metrics: {},
            }],
          }),
        }
      }
      if (path === '/library/remove' && (opts.method || 'GET').toUpperCase() === 'POST') {
        return new Promise((resolve) => { resolveRemove = resolve })
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }

    const libUi = mount(h(LibraryAssetsPanel, {
      assetsOnly: false,
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }] },
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      const checkbox = libUi.host.querySelector('tbody input[type="checkbox"]')
      await act(async () => { checkbox.click() })
      await act(async () => { findButton(libUi.host, zh.batchRemove).click() })
      await flushUi()
      const confirmBtn = findButton(libUi.host.querySelector('[role="dialog"]'), zh.confirmRemove)
      await act(async () => { confirmBtn.click() })
      await flushUi()
      assert.equal(typeof resolveRemove, 'function')

      const queryInput = libUi.host.querySelector(`input[placeholder="${zh.queryPlaceholder}"]`)
      assert.ok(queryInput, 'query input missing')
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(queryInput, 'FRESH_LIVE')
        queryInput._valueTracker?.setValue('')
        queryInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        queryInput.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
      })

      const callsBeforeResolve = libUrls.length
      resolveRemove({ ok: true, status: 200, json: async () => ({ ok: true, removedCount: 1 }) })
      await flushUi()
      assert.equal(libUrls.length > callsBeforeResolve, true)
      assert.ok(libUrls[libUrls.length - 1].includes('query=FRESH_LIVE'), `expected live query=FRESH_LIVE, got ${libUrls[libUrls.length - 1]}`)
    } finally {
      libUi.close()
    }

    // Part 2: ThreeGatePanel slow >2s poll is not invalidated by overlapping timer tick
    const intervals = []
    let timerSeq = 900
    globalThis.setInterval = (fn, ms, ...rest) => {
      if (Number(ms) === 2000) {
        const id = ++timerSeq
        intervals.push({ id, fn })
        return id
      }
      return prevSetInterval(fn, ms, ...rest)
    }
    globalThis.clearInterval = (id) => {
      const idx = intervals.findIndex((entry) => entry.id === id)
      if (idx >= 0) intervals.splice(idx, 1)
      prevClearInterval(id)
    }

    let listPollCount = 0
    let resolveSlowTasksList = null
    let holdNextTasksList = false
    let serverStatus = 'g2_running'
    const makeSlowTask = (status) => ({
      id: 'OMSEL-SLOW-1',
      status,
      criteria: { source: 'rank', region: 'US' },
      startedAt: '2026-12-01T10:00:00.000Z',
      logs: [],
      metrics: { fetchedPages: 1, g1: { input: 10, pass: 5, fail: 5 }, g2: { input: 5, pass: 5, fail: 0 }, g3: { input: 0, pass: 0, fail: 0 }, ingestedCount: 0 },
      gateItems: { g1: [], g2: [], g3: [] },
    })

    globalThis.fetch = async (url) => {
      const path = String(url).split('?')[0].replace('/omnimux/tiktok-selection', '')
      if (path === '/tasks') {
        listPollCount += 1
        if (holdNextTasksList) {
          holdNextTasksList = false
          return new Promise((resolve) => { resolveSlowTasksList = resolve })
        }
        return { ok: true, status: 200, json: async () => ({ tasks: [makeSlowTask(serverStatus)] }) }
      }
      if (path === '/tasks/OMSEL-SLOW-1') {
        return { ok: true, status: 200, json: async () => ({ task: makeSlowTask(serverStatus) }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }

    const slowUi = mount(h(ThreeGatePanel, {
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
      t: tZh,
      onNotify: () => {},
    }))
    try {
      await flushUi()
      await act(async () => { findButton(slowUi.host, 'OMSEL-SLOW-1').click() })
      await flushUi()
      assert.ok(slowUi.host.textContent.includes(zh.gateG2Running))

      holdNextTasksList = true
      serverStatus = 'completed'
      const pollsBefore = listPollCount
      await act(async () => { intervals[intervals.length - 1].fn() })
      await flushUi()
      assert.equal(listPollCount, pollsBefore + 1)

      // Overlapping 2s tick fires while first poll is still in flight -> must skip, not invalidate tick 1
      await act(async () => { intervals[intervals.length - 1].fn() })
      await flushUi()
      assert.equal(listPollCount, pollsBefore + 1, 'overlapping slow poll tick must be skipped')

      resolveSlowTasksList({ ok: true, status: 200, json: async () => ({ tasks: [makeSlowTask('completed')] }) })
      await flushUi()
      const slowDetailCard = [...slowUi.host.querySelectorAll('.omnimux-ttsel-card')]
        .find((card) => card.textContent.includes(zh.backToList))
      assert.ok(slowDetailCard, 'active task detail card missing')
      assert.ok(slowDetailCard.textContent.includes(zh.gateCompleted), 'slow first poll must still commit completed status inside detail card')
    } finally {
      slowUi.close()
      globalThis.fetch = prevFetch
      globalThis.setInterval = prevSetInterval
      globalThis.clearInterval = prevClearInterval
    }
  })

  it('ThreeGatePanel keeps polling visible task A when switching to task B fails', async () => {
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const prevClearInterval = globalThis.clearInterval

    const intervals = []
    let timerSeq = 1200
    globalThis.setInterval = (fn, ms, ...rest) => {
      if (Number(ms) === 2000) {
        const id = ++timerSeq
        intervals.push({ id, fn })
        return id
      }
      return prevSetInterval(fn, ms, ...rest)
    }
    globalThis.clearInterval = (id) => {
      const idx = intervals.findIndex((entry) => entry.id === id)
      if (idx >= 0) intervals.splice(idx, 1)
      prevClearInterval(id)
    }

    let taskAStatus = 'g2_running'
    const makeTask = (id, status) => ({
      id,
      status,
      criteria: { source: 'rank', region: 'US' },
      startedAt: '2026-12-01T10:00:00.000Z',
      logs: [],
      metrics: { fetchedPages: 1, g1: { input: 10, pass: 5, fail: 5 }, g2: { input: 5, pass: 5, fail: 0 }, g3: { input: 0, pass: 0, fail: 0 }, ingestedCount: 0 },
      gateItems: { g1: [], g2: [], g3: [] },
    })

    globalThis.fetch = async (url) => {
      const path = String(url).split('?')[0].replace('/omnimux/tiktok-selection', '')
      if (path === '/tasks') {
        return { ok: true, status: 200, json: async () => ({ tasks: [makeTask('OMSEL-A', taskAStatus), makeTask('OMSEL-B', 'completed')] }) }
      }
      if (path === '/tasks/OMSEL-A') {
        return { ok: true, status: 200, json: async () => ({ task: makeTask('OMSEL-A', taskAStatus) }) }
      }
      if (path === '/tasks/OMSEL-B') {
        return { ok: false, status: 500, json: async () => ({ error: 'detail-load-failed', message: 'Boom B' }) }
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) }
    }

    const notifyErrors = []
    const ui = mount(h(ThreeGatePanel, {
      overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
      t: tZh,
      onNotify: (msg, isErr) => { if (isErr) notifyErrors.push(msg) },
    }))
    try {
      await flushUi()
      await act(async () => { findButton(ui.host, 'OMSEL-A').click() })
      await flushUi()
      let detailCard = [...ui.host.querySelectorAll('.omnimux-ttsel-card')].find((c) => c.textContent.includes(zh.backToList))
      assert.ok(detailCard.textContent.includes('OMSEL-A'))
      assert.ok(detailCard.textContent.includes(zh.gateG2Running))

      // Attempt switch to B, which fails
      await act(async () => { findButton(ui.host, 'OMSEL-B').click() })
      await flushUi()
      assert.equal(notifyErrors.length, 1)

      // Next poll completes task A -> visible detail card for A must update cleanly to completed
      taskAStatus = 'completed'
      await act(async () => { await intervals[intervals.length - 1].fn() })
      await flushUi()
      detailCard = [...ui.host.querySelectorAll('.omnimux-ttsel-card')].find((c) => c.textContent.includes(zh.backToList))
      assert.ok(detailCard.textContent.includes('OMSEL-A'))
      assert.ok(detailCard.textContent.includes(zh.gateCompleted), 'task A detail card must still update after failed switch to task B')
    } finally {
      ui.close()
      globalThis.fetch = prevFetch
      globalThis.setInterval = prevSetInterval
      globalThis.clearInterval = prevClearInterval
    }
  })
})

it('property #532: every running gate stage submits without waiting and can be stopped for the same task ID', async () => {
  const previousFetch = globalThis.fetch
  try {
    for (const status of ['queued', 'g1_running', 'g2_running', 'g3_running']) {
      const task = {
        id: `OMSEL-${status}`,
        status,
        criteria: { source: 'rank', region: 'US' },
        logs: [],
        metrics: {},
        gateItems: { g1: [], g2: [], g3: [] },
      }
      const calls = makeMockFetch({ initialTask: task })
      const ui = mount(h(ThreeGatePanel, {
        overview: { regions: [{ code: 'US', labelZh: '美国', labelEn: 'United States' }], categories: [], snapshots: [] },
        t: tZh,
        onNotify: () => {},
      }))
      try {
        await act(async () => { findButton(ui.host, zh.dryRunEstimate).click() })
        const dialog = ui.host.querySelector('[role="dialog"]')
        assert.ok(dialog)
        await act(async () => { findButton(dialog, zh.confirmCreateTask).click() })
        const create = calls.find((call) => call.method === 'POST' && call.path === '/tasks')
        assert.equal(create?.body?.awaitCompletion, false, status)
        const detail = [...ui.host.querySelectorAll('.omnimux-ttsel-card')]
          .find((card) => findButton(card, zh.backToList))
        assert.ok(detail, 'the submitted task is visible before completion')
        await act(async () => { findButton(detail, zh.stopTask).click() })
        assert.equal(calls.filter((call) => call.path === `/tasks/${task.id}/control` && call.body?.action === 'stop').length, 1)
        assert.ok(detail.textContent.includes(zh.gateStopped), status)
      } finally {
        ui.close()
      }
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

it('property #532: clearing library query filters immediately re-queries the correct library or asset view', async () => {
  const previousFetch = globalThis.fetch
  try {
    for (const assetsOnly of [false, true]) {
      for (const query of ['Portable blender', '便携榨汁机']) {
        const calls = makeMockFetch()
        const ui = mount(h(LibraryAssetsPanel, { assetsOnly, overview: {}, t: tZh, onNotify: () => {} }))
        try {
          const input = ui.host.querySelector(`input[placeholder="${zh.queryPlaceholder}"]`)
          assert.ok(input)
          await act(async () => {
            input.value = query
            input._valueTracker?.setValue('')
            input.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
          })
          assert.equal(input.value, query)
          const mark = calls.length
          await act(async () => { findButton(ui.host, zh.reset).click() })
          assert.equal(input.value, '')
          const requests = calls.slice(mark).filter((call) => call.path === '/library' && call.method === 'GET')
          assert.equal(requests.length, 1, 'reset should reload immediately')
          const params = new URL(requests[0].url, 'http://localhost').searchParams
          assert.equal(params.has('query'), false)
          assert.equal(params.get('assetsOnly'), assetsOnly ? 'true' : null)
        } finally {
          ui.close()
        }
      }
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

it('property #532: every destructive automation and risk action sends zero writes on cancel and one on confirmation', async () => {
  const previousFetch = globalThis.fetch
  const actions = [
    { section: 'automation', path: '/schedules', action: 'delete', trigger: zh.deleteScheduleAction, confirm: zh.confirmDeleteSchedule },
    { section: 'risk', path: '/risk-words', action: 'delete', trigger: zh.deleteScheduleAction, confirm: zh.confirmDeleteWord },
    { section: 'risk', path: '/settings', action: 'reset', tab: zh.systemSettings, trigger: zh.resetDefaults, confirm: zh.confirmResetDefaults },
  ]
  try {
    for (const entry of actions) {
      for (const confirm of [true, false]) {
        const calls = makeMockFetch()
        const ui = mount(h(AutomationRiskPanel, { section: entry.section, overview: {}, t: tZh, onNotify: () => {} }))
        try {
          await act(async () => {})
          if (entry.tab) await act(async () => { findTab(ui.host, entry.tab).click() })
          const writes = () => calls.filter((call) => call.path === entry.path && call.body?.action === entry.action)
          await act(async () => { findButton(ui.host, entry.trigger).click() })
          assert.equal(writes().length, 0, 'opening confirmation cannot write')
          const dialog = ui.host.querySelector('[role="dialog"]')
          assert.ok(dialog)
          await act(async () => { findButton(dialog, confirm ? entry.confirm : zh.cancel).click() })
          assert.equal(writes().length, confirm ? 1 : 0)
          if (confirm && entry.action === 'delete') assert.equal(writes()[0].body.confirm, true)
        } finally {
          ui.close()
        }
      }
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

it('property #532: late library responses cannot replace the newest results even when both queries are pending', async () => {
  const previousFetch = globalThis.fetch
  try {
    for (const order of [[2, 1, 0], [1, 0, 2], [0, 2, 1]]) {
      const requests = []
      globalThis.fetch = async (url) => {
        assert.equal(String(url).split('?')[0], '/omnimux/tiktok-selection/library')
        return new Promise((resolve) => { requests.push(resolve) })
      }
      const ui = mount(h(LibraryAssetsPanel, { overview: {}, t: tZh, onNotify: () => {} }))
      try {
        for (let i = 0; i < 2; i += 1) {
          await act(async () => { findButton(ui.host, zh.reset).click() })
        }
        assert.equal(requests.length, 3)
        const title = (id) => `Property result ${id}`
        let newestReceived = false
        for (const id of order) {
          await act(async () => {
            requests.at(id)({
              ok: true,
              status: 200,
              json: async () => ({ items: [{
                id: String(id),
                productId: String(id),
                title: title(id),
                region: 'US',
                selectionStatus: 'pending_review',
                assetStatus: 'none',
                metrics: {},
              }] }),
            })
          })
          newestReceived ||= id === 2
          assert.equal(ui.host.textContent.includes(title(2)), newestReceived)
          assert.equal(ui.host.textContent.includes(title(0)), false)
          assert.equal(ui.host.textContent.includes(title(1)), false)
        }
      } finally {
        ui.close()
      }
    }
  } finally {
    globalThis.fetch = previousFetch
  }
})

it('property #532: a stale task poll from any running gate phase cannot overwrite a completed stop', async () => {
  for (const [status, label] of [
    ['g2_running', zh.gateG2Running],
    ['g1_running', zh.gateG1Running],
    ['g3_running', zh.gateG3Running],
  ]) {
    await assertStopSurvivesLatePoll(status, label)
  }
})
