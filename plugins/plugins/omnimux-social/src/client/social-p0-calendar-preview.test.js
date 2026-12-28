import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import {
  deriveHeatmapModel,
  getMonthCells,
  getWeekDays,
  placePublishTasksOnCalendar,
  resolveDropTargetIso,
  TIME_BANDS,
  toLocalDateKey,
} from './calendar-utils.js'
import { en, zh } from './locales.js'
import { getPreviewSpec, PREVIEW_PLATFORM_IDS, resolvePreviewPlatform } from './preview-specs.js'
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

const { ContentCalendar } = loadClientModule('./ContentCalendar.jsx')
const { PublishLivePreview } = loadClientModule('./PublishLivePreview.jsx')
const { OpsPulseBar } = loadClientModule('./OpsPulseBar.jsx')
const { EnvSettingsDrawer } = loadClientModule('./EnvSettingsDrawer.jsx')
const { PublishComposer } = loadClientModule('./PublishComposer.jsx')
const tZh = (k) => (typeof zh[k] === 'string' ? zh[k] : k)

async function flushUi() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

describe('P0 calendar-utils & preview-specs pure contracts', () => {
  it('builds Monday-start week/month grids and honest measured vs reference heatmaps', () => {
    const anchor = new Date(2026, 11, 28, 12, 0, 0)
    const week = getWeekDays(anchor, { todayDate: anchor })
    assert.equal(week.length, 7)
    assert.equal(week[0].label, '周一')
    assert.equal(week[0].isToday, true)

    const month = getMonthCells(anchor, { todayDate: anchor })
    assert.equal(month.length, 42)
    assert.equal(month.filter((c) => c.inCurrentMonth).length, 31)
    assert.equal(month.filter((c) => c.isToday).length, 1)

    const refHeat = deriveHeatmapModel(null, { nowMs: anchor.getTime() })
    assert.equal(refHeat.source, 'reference')
    assert.equal(refHeat.recommendedSlots.length, 3)
    assert.ok(refHeat.intensityByDayBand.size > 0)

    const avgErOnlyHeat = deriveHeatmapModel({
      cells: [{ day: 0, hour: 19, avgEr: 0.085 }],
      topSlots: [],
    }, { nowMs: anchor.getTime() })
    assert.equal(avgErOnlyHeat.source, 'measured')
    assert.equal(avgErOnlyHeat.intensityByDayBand.get('0|evening'), 3)

    const measuredHeat = deriveHeatmapModel({
      cells: [{ day: 2, hour: 10, value: 12 }, { day: 2, hour: 20, value: 40 }],
      topSlots: [
        { day: 2, hour: 20, score: 40 },
        { day: 3, hour: 12, score: 30 },
        { day: 4, hour: 19, score: 25 },
      ],
    }, { nowMs: anchor.getTime() })
    assert.equal(measuredHeat.source, 'measured')
    assert.equal(measuredHeat.intensityByDayBand.get('2|evening'), 3)
    assert.equal(measuredHeat.recommendedSlots.length, 3)
    assert.equal(measuredHeat.recommendedSlots[0].source, 'measured')
    assert.equal(TIME_BANDS.length, 3)
  })

  it('places tasks onto calendar bands, marks draggable status, and rejects past drop targets', () => {
    const tomorrow = new Date(Date.now() + 2 * 86_400_000)
    tomorrow.setHours(19, 30, 0, 0)
    const tomorrowKey = toLocalDateKey(tomorrow)
    const records = [
      {
        id: 'rec_sched',
        platform: 'tiktok',
        title: 'Scheduled Clip',
        tasks: [
          { id: 't_sched', status: 'scheduled', accountId: 'a1', handle: '@tt_1', platform: 'tiktok', scheduledAt: tomorrow.toISOString() },
          { id: 't_paused', status: 'paused_schedule', accountId: 'a2', handle: '@tt_2', platform: 'tiktok', scheduledAt: tomorrow.toISOString() },
          { id: 't_done', status: 'published', accountId: 'a3', handle: '@tt_3', platform: 'tiktok', publishedAt: tomorrow.toISOString() },
          { id: 't_xhs', status: 'scheduled', accountId: 'a4', handle: '@xhs_1', platform: 'xhs', scheduledAt: tomorrow.toISOString() },
        ],
      },
    ]

    const allPlaced = placePublishTasksOnCalendar(records)
    assert.equal(allPlaced.length, 4)
    assert.equal(allPlaced.find((e) => e.taskId === 't_sched').draggable, true)
    assert.equal(allPlaced.find((e) => e.taskId === 't_paused').draggable, true)
    assert.equal(allPlaced.find((e) => e.taskId === 't_done').draggable, false)
    assert.equal(allPlaced.find((e) => e.taskId === 't_sched').bandKey, 'evening')

    const tiktokOnly = placePublishTasksOnCalendar(records, { platformFilter: 'tiktok' })
    assert.equal(tiktokOnly.length, 3)

    const pastRes = resolveDropTargetIso('2020-01-01', 'morning')
    assert.equal(pastRes.ok, false)
    assert.equal(pastRes.isPast, true)

    const futureRes = resolveDropTargetIso(tomorrowKey, 'evening')
    assert.equal(futureRes.ok, true)
    assert.ok(Number.isFinite(Date.parse(futureRes.iso)))
  })

  it('covers 6 preview platforms and safe-zone specs with fallback', () => {
    assert.deepEqual(PREVIEW_PLATFORM_IDS, ['tiktok', 'xhs', 'youtube', 'instagram', 'douyin', 'x'])
    assert.equal(getPreviewSpec('xhs').layout, 'xhs')
    assert.equal(getPreviewSpec('x').layout, 'feed')
    assert.equal(getPreviewSpec('tiktok').titleMax, null)
    assert.equal(getPreviewSpec('tiktok').safeZones.right, true)
    assert.equal(getPreviewSpec('instagram').titleMax, null)
    assert.equal(getPreviewSpec('x').titleMax, null)
    assert.equal(resolvePreviewPlatform({ activeAccount: { platform: 'douyin' }, manualPlatform: null }), 'douyin')
    assert.equal(resolvePreviewPlatform({ activeAccount: { platform: 'douyin' }, manualPlatform: 'xhs' }), 'xhs')
    assert.equal(resolvePreviewPlatform({ activeAccount: { platform: 'unknown-plat' }, selectedAccounts: [] }), 'tiktok')
  })

  it('keeps P0 CSS selectors aligned with ContentCalendar attributes and >=12px token rules', () => {
    assert.ok(STYLES.includes('.omnimux-social-cal-cell[data-heat-level="1"]'))
    assert.ok(STYLES.includes('.omnimux-social-cal-cell[data-drop-hover="true"]'))
    assert.ok(STYLES.includes('.omnimux-social-cal-month-cell[data-muted="true"]'))
    assert.ok(STYLES.includes('.omnimux-social-cal-month-num[data-today="true"]'))
    assert.ok(STYLES.includes('.omnimux-social-rail-group-chip.omnimux-social-rail-group-chip[data-active="true"]'))
    assert.equal(STYLES.includes('[data-heat="1"]'), false)
    assert.equal(STYLES.includes('[data-drop-target="true"]'), false)
    assert.equal(STYLES.includes('[data-outside="true"]'), false)
    assert.ok(STYLES.indexOf('.omnimux-social-pub-preview-panel {') < STYLES.indexOf('@container (max-width: 960px)'))
    assert.equal(Object.keys(zh).length, Object.keys(en).length)
  })
})

describe('P0 UI components: ContentCalendar, PublishLivePreview, OpsPulseBar, EnvSettingsDrawer, adaptive Composer', () => {
  it('renders ContentCalendar week/month views, heatmap legend, drag-drop reschedule, and quick-add', async () => {
    const tomorrow = new Date(Date.now() + 86_400_000)
    tomorrow.setHours(10, 0, 0, 0)
    const targetDay = new Date(Date.now() + 2 * 86_400_000)
    targetDay.setHours(19, 0, 0, 0)
    const targetKey = toLocalDateKey(targetDay)
    const rescheduled = []
    const quickTimes = []
    const notified = []
    const records = [{
      id: 'rec_1',
      platform: 'tiktok',
      title: 'Morning Launch',
      tasks: [{ id: 'task_1', status: 'scheduled', accountId: 'a1', handle: '@tt_live', platform: 'tiktok', scheduledAt: tomorrow.toISOString() }],
    }]

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(ContentCalendar, {
          publishRecords: records,
          analyticsHeatmap: null,
          onRescheduleTask: async (recId, task, iso) => { rescheduled.push({ recId, taskId: task.id, iso }) },
          onQuickScheduleAt: (localStr) => { quickTimes.push(localStr) },
          onNotify: (msg, isErr) => { notified.push({ msg, isErr }) },
          t: tZh,
        }))
      })
      await flushUi()

      assert.equal(host.querySelector('[data-content-calendar="true"]').getAttribute('data-heatmap-source'), 'reference')
      assert.equal(host.querySelector('[data-heatmap-badge="true"]').textContent, zh.calHeatmapReference)

      // Toggle heatmap off/on
      await act(async () => { host.querySelector('[data-cal-heat-toggle="true"]').click() })
      assert.equal(host.querySelector('[data-content-calendar="true"]').getAttribute('data-calendar-heatmap'), 'off')
      await act(async () => { host.querySelector('[data-cal-heat-toggle="true"]').click() })

      // Drag pill to a future evening slot
      const pill = host.querySelector('[data-calendar-task-id="task_1"]')
      const cell = host.querySelector(`[data-date-key="${targetKey}"][data-band-key="evening"]`)
      assert.ok(pill)
      if (cell) {
        await act(async () => { pill.dispatchEvent(new dom.window.Event('dragstart', { bubbles: true })) })
        await act(async () => { cell.dispatchEvent(new dom.window.Event('dragover', { bubbles: true, cancelable: true })) })
        assert.equal(cell.getAttribute('data-drop-hover'), 'true')
        await act(async () => { cell.dispatchEvent(new dom.window.Event('drop', { bubbles: true, cancelable: true })) })
        await flushUi()
        assert.equal(rescheduled.length, 1)
        assert.equal(rescheduled[0].recId, 'rec_1')
        assert.equal(rescheduled[0].taskId, 'task_1')
      }

      // Click blank quick-add button
      const quickBtn = host.querySelector('[data-cal-quick-add]')
      assert.ok(quickBtn)
      await act(async () => { quickBtn.click() })
      assert.equal(quickTimes.length, 1)

      // Switch to month view and confirm 7 weekday headers + 42 cells
      await act(async () => { host.querySelector('[data-cal-view-btn="month"]').click() })
      assert.equal(host.querySelectorAll('.omnimux-social-cal-month-head').length, 7)
      assert.equal(host.querySelectorAll('.omnimux-social-cal-month-cell').length, 42)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('syncs PublishLivePreview across 6 platforms and toggles safe-zone overlay', async () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(PublishLivePreview, {
          draft: { mode: 'video', title: 'Live Title', caption: 'Real caption sync', tags: ['launch'], mediaItems: [] },
          activeAccount: { platform: 'tiktok', handle: '@demo_tt' },
          selectedAccounts: [],
          t: tZh,
        }))
      })
      assert.equal(host.querySelectorAll('[data-preview-platform]').length, 6)
      assert.ok(host.textContent.includes('Real caption sync'))
      assert.ok(host.textContent.includes('#launch'))
      assert.equal(host.querySelector('[data-safe-zone-overlay="true"]'), null)

      await act(async () => { host.querySelector('[data-safe-zone-toggle="true"]').click() })
      assert.ok(host.querySelector('[data-safe-zone-overlay="true"]'))
      assert.ok(host.textContent.includes(zh.pubSafeZoneTop))
      assert.ok(host.textContent.includes(zh.pubSafeZoneRight))
      assert.ok(host.textContent.includes(zh.pubSafeZoneBottom))

      await act(async () => { host.querySelector('[data-preview-platform="xhs"]').click() })
      assert.equal(host.querySelector('.omnimux-social-phone-frame').getAttribute('data-layout'), 'xhs')
      assert.ok(host.textContent.includes('Live Title'))

      await act(async () => { host.querySelector('[data-preview-platform="x"]').click() })
      assert.equal(host.querySelector('.omnimux-social-phone-frame').getAttribute('data-layout'), 'feed')
      assert.equal(host.querySelector('[data-safe-zone-toggle="true"]'), null)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('hides OpsPulseBar when zero, renders clickable chips when non-zero, and hosts RuntimeEnvTab in EnvSettingsDrawer', async () => {
    const clicks = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(h(OpsPulseBar, { t: tZh }))
      })
      assert.equal(host.querySelector('[data-ops-pulse-bar="true"]'), null)

      await act(async () => {
        root.render(h(OpsPulseBar, {
          todayScheduledCount: 2,
          attentionAccountCount: 1,
          riskAlertCount: 3,
          surgingCount: 1,
          onClickSchedule: () => clicks.push('schedule'),
          onClickAttention: () => clicks.push('attention'),
          onClickRisk: () => clicks.push('risk'),
          onClickSurging: () => clicks.push('surging'),
          t: tZh,
        }))
      })
      for (const id of ['schedule', 'accounts', 'risk', 'surging']) {
        await act(async () => { host.querySelector(`[data-pulse-chip="${id}"]`).click() })
      }
      assert.deepEqual(clicks, ['schedule', 'attention', 'risk', 'surging'])

      await act(async () => {
        root.render(h(EnvSettingsDrawer, {
          open: true,
          onClose: () => {},
          overview: { sidecar: { running: true, state: 'running' }, agent: { installed: true }, core: { installed: true }, mcp: { registered: true, liveToolsCount: 15, expectedToolsCount: 15 } },
          stageVisible: true,
          profiles: [],
          proxies: [],
          blocklists: [],
          extensions: [],
          accounts: [],
          t: tZh,
          notify: () => {},
          reloadAll: async () => {},
        }))
      })
      assert.ok(document.body.querySelector('[data-env-settings-drawer="true"]'))
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })

  it('adapts PublishComposer to single-account mode and renders group & recommended slot chips in multi-account mode', async () => {
    const soloAcc = { id: 'a1', platform: 'tiktok', handle: '@solo', group: 'default', status: 'active', loginState: 'logged_in' }
    const multiAccs = [
      { id: 'a1', platform: 'tiktok', handle: '@m1', group: 'beauty', status: 'active', loginState: 'logged_in' },
      { id: 'a2', platform: 'xhs', handle: '@m2', group: 'beauty', status: 'active', loginState: 'logged_in' },
      { id: 'a3', platform: 'youtube', handle: '@m3', group: 'tech', status: 'active', loginState: 'logged_in' },
    ]
    const quickGroups = []
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      const baseProps = {
        active: true,
        activeEditorTarget: 'batch',
        activeDraft: { mode: 'video', title: '', caption: 'Hi', tags: [], visibility: 'public', mediaItems: [], scheduleEnabled: true, scheduleStartAt: '', staggerMinutes: 15, jitterMinutes: 5 },
        batchDraft: { mode: 'video', title: '', caption: 'Hi', tags: [], visibility: 'public', mediaItems: [], scheduleEnabled: true, scheduleStartAt: '', staggerMinutes: 15, jitterMinutes: 5 },
        capabilities: { modes: ['video', 'image'], visibilities: ['public', 'private'], titleMax: 100, captionMax: 2200, maxMedia: 1 },
        onUpdateDraft: () => {},
        onQuickSelectGroup: (g) => quickGroups.push(g),
        t: tZh,
      }
      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          selectedAccounts: [],
          totalActiveAccounts: 1,
          allActiveAccounts: [soloAcc],
        }))
      })
      assert.equal(host.querySelector('.omnimux-social-pub-workbench').getAttribute('data-single-account'), null)
      assert.ok(host.querySelector('.omnimux-social-pub-accounts-rail'))

      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          selectedAccounts: [soloAcc],
          totalActiveAccounts: 1,
          allActiveAccounts: [soloAcc],
        }))
      })
      assert.equal(host.querySelector('.omnimux-social-pub-workbench').getAttribute('data-single-account'), 'true')
      assert.equal(host.querySelector('.omnimux-social-pub-accounts-rail'), null)
      assert.ok(host.querySelector('[data-live-preview-panel="true"]'))
      assert.equal(host.querySelectorAll('[data-recommended-slot]').length, 3)

      await act(async () => {
        root.render(h(PublishComposer, {
          ...baseProps,
          selectedAccounts: multiAccs,
          totalActiveAccounts: 3,
          allActiveAccounts: multiAccs,
        }))
      })
      assert.equal(host.querySelector('.omnimux-social-pub-workbench').getAttribute('data-single-account'), null)
      assert.ok(host.querySelector('.omnimux-social-pub-accounts-rail'))
      const beautyChip = host.querySelector('[data-rail-group="beauty"]')
      assert.ok(beautyChip)
      await act(async () => { beautyChip.click() })
      assert.deepEqual(quickGroups, ['beauty'])
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
    }
  })
})
