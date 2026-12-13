import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { buildAnalyticsCsv, buildWorkHistoryCsv, sanitizeCsvCell } from './analytics/csv.js'
import { formatCompactNumber, formatPercent, formatRelativeSync, formatSignedNumber } from './analytics/format.js'
import { sortRows } from './analytics/sort.js'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'social-analytics-ui-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

const PRIMITIVES_STUB_SOURCE = `
import React from 'react'
const h = React.createElement
export const Tooltip = ({ children }) => children
export const Input = (props) => h('input', props)
export const Modal = ({ open, title, description, children, footer }) => (
  open ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer) : null
)
export const Menu = ({ open, items = [], onSelect, anchor, children }) => h(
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
)
`

const STAGE_BUNDLE = (await build({
  absWorkingDir: here,
  stdin: {
    contents: `
      import React from 'react'
      import * as ReactDOMClient from 'react-dom/client'
      import { SocialStage } from './SocialStage.jsx'
      import { zh, en } from './locales.js'
      window.__OMX_SOCIAL_TEST = { React, ReactDOMClient, SocialStage, zh, en }
    `,
    resolveDir: here,
    loader: 'jsx',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  loader: { '.css': 'empty' },
  plugins: [
    {
      name: 'primitives-stub',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives$/ }, () => ({
          path: 'primitives-stub',
          namespace: 'primitives-stub',
        }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'primitives-stub' }, () => ({
          contents: PRIMITIVES_STUB_SOURCE,
          loader: 'jsx',
          resolveDir: here,
        }))
      },
    },
  ],
  logLevel: 'warning',
})).outputFiles[0].text

describe('Analytics UI helpers: formatters, null-sink sorting, and CSV injection defense', () => {
  it('keeps tied rows stable, missing metrics last and platform labels in text order', () => {
    const rows = [
      { id: 'first', likes: 5, label: 'YouTube' },
      { id: 'unknown', likes: null },
      { id: 'zero', likes: 0, label: 'TikTok' },
      { id: 'absent' },
      { id: 'second', likes: 5, label: 'Instagram' },
    ]
    const ids = (key, dir) => sortRows(rows, { key, dir }).map((row) => row.id)
    assert.deepEqual(ids('likes', 'asc'), ['zero', 'first', 'second', 'unknown', 'absent'])
    assert.deepEqual(ids('likes', 'desc'), ['first', 'second', 'zero', 'unknown', 'absent'])
    assert.deepEqual(ids('label', 'asc'), ['second', 'zero', 'first', 'unknown', 'absent'])
    assert.deepEqual(ids('label', 'desc'), ['first', 'zero', 'second', 'unknown', 'absent'])
    assert.deepEqual(rows.map((row) => row.id), ['first', 'unknown', 'zero', 'absent', 'second'])
  })

  it('formats metrics honestly and neutralizes CSV formula injection', () => {
    assert.equal(formatCompactNumber(null), '—')
    assert.equal(formatCompactNumber(0), '0')
    assert.equal(formatCompactNumber(15_400), '15.4K')
    assert.equal(formatPercent(0.0525), '5.25%')
    assert.equal(formatPercent(null), '—')
    assert.equal(formatSignedNumber(120), '+120')
    assert.equal(formatSignedNumber(null), '—')

    const translate = (k) => zh[k] || k
    assert.equal(formatRelativeSync(null, translate), zh.anaNeverSynced)
    assert.equal(formatRelativeSync(new Date(1000).toISOString(), translate, 5000), zh.anaLastSyncedJustNow)
    assert.equal(formatRelativeSync(1_796_286_702_353, translate, 1_796_286_705_000), zh.anaLastSyncedJustNow)

    const sortedAsc = sortRows([{ n: null, id: 1 }, { n: 20, id: 2 }, { n: 5, id: 3 }], { key: 'n', dir: 'asc' })
    assert.deepEqual(sortedAsc.map((r) => r.id), [3, 2, 1])

    assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`)
    assert.equal(sanitizeCsvCell('+SUM(A1:A2)'), `'+SUM(A1:A2)`)
    assert.equal(sanitizeCsvCell('@AVERAGE(1,2)'), `"'@AVERAGE(1,2)"`)

    const csv = buildAnalyticsCsv({
      platformBreakdown: [{ platform: 'tiktok', label: 'TikTok', accountsCount: 1, followersCount: 1000, postsCount: 2, views: 5000, likes: 300, comments: 20, shares: 10, collects: 5, er: 0.067 }],
      topPosts: [{ itemId: 'p1', title: '=EVIL()', platform: 'tiktok', platformLabel: 'TikTok', handle: '@u1', views: 5000, likes: 300, comments: 20, shares: 10, collects: 5, er: 0.067, publishedAtMs: Date.UTC(2026, 11, 1) }],
    })
    assert.equal(csv.startsWith('\uFEFF'), true)
    assert.ok(csv.includes("'=EVIL()"))
  })
})

describe('Analytics HTTP routes, social_analytics tool & 5-tab <SocialStage /> integration', () => {
  it('exposes /analytics/* HTTP routes and social_analytics tool backed by same dispatcher', async () => {
    const dir = await makeDir()
    const registeredTools = new Map()
    const handle = apply(
      {
        tools: {
          register: (tool) => registeredTools.set(tool.name, tool),
          list: () => [...registeredTools.values()],
        },
        provide: () => {},
        logger: { warn: () => {}, info: () => {} },
        effect: () => {},
      },
      {
        releaseChannel: 'development',
        home: dir,
        dshHome: join(dir, 'dsh'),
      },
    )

    const handler = createHttpHandler(handle.dispatcher)
    const dashHttp = await handler.dispatch({ method: 'GET', url: '/omnimux/social/analytics/dashboard?timeRange=30d' })
    assert.equal(dashHttp.status, 200)
    assert.equal(dashHttp.body.ok, true)
    assert.equal(dashHttp.body.dashboard.emptyState.code, 'no_accounts')

    const analyticsTool = registeredTools.get('social_analytics')
    assert.ok(analyticsTool)
    const toolDash = await analyticsTool.execute({ action: 'dashboard', timeRange: '30d' })
    assert.equal(toolDash.ok, true)
    assert.equal(toolDash.dashboard.emptyState.code, 'no_accounts')

    const worksRes = await handler.dispatch({ method: 'GET', url: '/omnimux/social/analytics/works' })
    assert.equal(worksRes.status, 200)
    assert.deepEqual(worksRes.body.works, [])

    const snapsRes = await handler.dispatch({ method: 'GET', url: '/omnimux/social/analytics/snapshots' })
    assert.equal(snapsRes.status, 200)
    assert.deepEqual(snapsRes.body.snapshots, [])
  })

  it('renders 5 workspaces with Data Analytics tab, unwraps { ok, dashboard }, and emits zero middot (·)', async (t) => {
    const sampleDashboard = {
      meta: { timeRange: '30d', platform: 'all', accountId: 'all', boundAccountCount: 1, supportedPlatforms: ['tiktok'], filterAccounts: [] },
      syncStatus: { lastSyncedAt: new Date().toISOString(), source: 'local_browser', accountsSynced: 1, lastError: null, accountStates: {} },
      emptyState: null,
      kpi: {
        engagementRate: { value: 0.085 },
        totalViews: { value: 12400 },
        totalLikes: { value: 980 },
        totalFollowers: { value: 3200 },
        followerDiff: { value: null, snapshotDays: 1 },
        postsCount: { value: 4 },
        bestPost: { postId: 'w1', platform: 'tiktok', title: 'Local Capture Demo', views: 8900, likes: 710, er: 0.088 },
      },
      basicCharts: {
        postsPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 4 }],
        likesPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 980 }],
        postsOverTime: { grain: 'day', buckets: [{ key: '2026-12-01', label: '12-01', posts: 4, views: 12400, likes: 980, comments: 40, shares: 14, collects: 20, er: 0.085 }] },
      },
      engagementOverTime: {
        grain: 'day',
        totals: { views: 12400, likes: 980, comments: 40, shares: 14, collects: 20, er: 0.085 },
        buckets: [{ key: '2026-12-01', label: '12-01', posts: 4, views: 12400, likes: 980, comments: 40, shares: 14, collects: 20, er: 0.085 }],
      },
      heatmap: {
        cells: Array.from({ length: 168 }, (_, i) => ({ day: Math.floor(i / 24), hour: i % 24, count: i === 14 ? 2 : 0, engagement: i === 14 ? 100 : 0, score: i === 14 ? 50 : 0, level: i === 14 ? 4 : 0 })),
        topSlots: [{ day: 0, hour: 14, count: 2, score: 50 }],
        maxScore: 50,
      },
      followerEvolution: {
        daysCount: 1,
        hasTrend: false,
        dates: ['2026-12-01'],
        series: [{ platform: 'tiktok', label: 'TikTok', values: [3200] }],
      },
      platformBreakdown: [
        { platform: 'tiktok', label: 'TikTok', accountsCount: 1, followersCount: 3200, postsCount: 4, views: 12400, likes: 980, comments: 40, shares: 14, collects: 20, er: 0.085 },
        { platform: 'youtube', label: 'YouTube', views: 0, likes: null },
      ],
      topPosts: [
        { id: 'acc_1::w2', title: 'Missing', views: null, likes: 0 },
        { id: 'acc_1::w3', title: '=SUM(A1)', views: 0, likes: 1 },
        { id: 'acc_1::w1', itemId: 'w1', accountId: 'acc_1', handle: '@demo', platform: 'tiktok', platformLabel: 'TikTok', title: 'Local Capture Demo', views: 8900, likes: 710, comments: 30, shares: 10, collects: 12, er: 0.0856, publishedAtMs: Date.UTC(2026, 11, 1, 14, 0) },
      ],
      strategy: {
        cadence: [{ bracket: '1-2/wk', avgEr: 0.085, sampleWeeks: 1 }],
        decay: [{ bucket: '1-3d', postsCount: 4, views: 12400, engagement: 1054 }],
      },
    }

    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
      url: 'http://127.0.0.1/',
      runScripts: 'dangerously',
    })
    try {
      dom.window.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
      dom.window.cancelAnimationFrame = (id) => clearTimeout(id)
      dom.window.IS_REACT_ACT_ENVIRONMENT = true
      dom.window.MessageChannel = class {
        port1 = { onmessage: null }
        port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
      }
      dom.window.fetch = async (url) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: true }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [{ id: 'acc_1', platform: 'tiktok', handle: '@demo', status: 'active', loginState: 'logged_in' }], groups: [] }
        } else if (target.includes('/publish/records')) {
          payload = { ok: true, records: [] }
        } else if (target.includes('/risk/overview')) {
          payload = { ok: true, overview: { summary: {}, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [] } }
        } else if (target.includes('/analytics/dashboard')) {
          payload = { ok: true, dashboard: sampleDashboard }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)

      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      const tabs = [...mount.querySelectorAll('[role="tab"]')]
      assert.equal(tabs.length, 5)
      const analyticsTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabAnalytics))
      assert.ok(analyticsTabBtn, 'Analytics tab must be present in SocialStage')

      await React.act(async () => {
        analyticsTabBtn.click()
      })

      const text = mount.textContent || ''
      assert.equal(text.includes('Local Capture Demo'), true, 'Top post row must render from unwrapped dashboard')
      assert.equal(text.includes(dictZh.anaDay1Tag), true, 'Day-1 baseline badge must render when snapshotDays < 2')
      assert.equal(text.includes('·'), false, 'UI must contain zero middot (·) separators')

      const [platforms, posts] = mount.querySelectorAll('.omnimux-social-analytics-table-scroll table')
      const platformNames = () => [...platforms.querySelectorAll('tbody tr')].map((row) => row.cells[0].textContent)
      const platformViews = [...platforms.querySelectorAll('th')].find((th) => th.textContent.includes(dictZh.anaColViews))
      const titles = () => [...posts.querySelectorAll('tbody tr')].map((row) => row.cells[0].textContent)
      assert.deepEqual(titles(), ['Local Capture Demo', '=SUM(A1)', 'Missing'])
      const views = [...posts.querySelectorAll('th')].find((th) => th.textContent.includes(dictZh.anaColViews))
      assert.deepEqual(platformNames(), ['TikTok', 'YouTube'])
      React.act(() => platformViews.click())
      assert.equal(platformViews.getAttribute('aria-sort'), 'ascending')
      assert.deepEqual(platformNames(), ['YouTube', 'TikTok'])
      assert.equal(views.getAttribute('aria-sort'), 'descending')
      assert.deepEqual(titles(), ['Local Capture Demo', '=SUM(A1)', 'Missing'])
      const sortByKeyboard = (header, key) => {
        assert.equal(header.tabIndex, 0)
        header.focus()
        const focused = dom.window.document.activeElement
        assert.equal(focused, header)
        React.act(() => {
          focused.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true }))
        })
      }
      sortByKeyboard(views, 'Enter')
      assert.equal(views.getAttribute('aria-sort'), 'ascending')
      assert.deepEqual(titles(), ['=SUM(A1)', 'Local Capture Demo', 'Missing'])

      sortByKeyboard(platformViews, ' ')
      assert.equal(platformViews.getAttribute('aria-sort'), 'descending')
      assert.deepEqual(platformNames(), ['TikTok', 'YouTube'])
      assert.equal(views.getAttribute('aria-sort'), 'ascending')
      assert.deepEqual(titles(), ['=SUM(A1)', 'Local Capture Demo', 'Missing'])

      let file
      let filename
      dom.window.Blob = Blob
      dom.window.URL.createObjectURL = (blob) => { file = blob; return 'blob:export' }
      dom.window.URL.revokeObjectURL = () => {}
      dom.window.HTMLAnchorElement.prototype.click = function () { filename = this.download }
      const download = () => {
        const button = [...mount.querySelectorAll('button')].find((btn) => btn.textContent.includes(dictZh.anaExportCsv))
        React.act(() => button.click())
      }
      download()
      assert.equal(filename, 'omnimux-social-analytics-30d.csv')
      const [header, ...rows] = (await file.text()).trimEnd().split('\n')
      assert.equal(header, 'Title,Platform,Account,Views,Likes,Comments,Shares,Collects,ER,Published')
      assert.deepEqual(rows.map((row) => row.split(',')[0]), ["'=SUM(A1)", ...titles().slice(1)])
      assert.deepEqual(rows.map((row) => row.split(',')[3]), ['0', '8900', ''])

      // When there are no posts, the export switches to the visible platform rows.
      sampleDashboard.topPosts = []
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('.omnimux-social-analytics-table-scroll table')))
      const fallbackTable = mount.querySelector('.omnimux-social-analytics-table-scroll table')
      const fallbackViews = [...fallbackTable.querySelectorAll('th')].find((th) => th.textContent.includes(dictZh.anaColViews))
      React.act(() => fallbackViews.click())
      assert.equal(fallbackViews.getAttribute('aria-sort'), 'ascending')
      const names = [...fallbackTable.querySelectorAll('tbody tr')].map((row) => row.cells[0].textContent)
      assert.deepEqual(names, ['YouTube', 'TikTok'])
      download()
      const [platformHeader, ...platformRows] = (await file.text()).trimEnd().split('\n')
      assert.equal(platformHeader, 'Platform,Accounts,Followers,Posts,Views,Likes,Comments,Shares,Collects,ER')
      assert.deepEqual(platformRows.map((row) => row.split(',')[0]), names)
      assert.deepEqual(platformRows.map((row) => row.split(',')[4]), ['0', '12400'])

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })

  it('Wave 2 UI: PaginationBar (>20 works & publish records), health filter, 2-5 WorkCompareCard, and WorkGrowthDrawer CSV export', async (t) => {
    const csvSingle = buildWorkHistoryCsv(
      { id: 'acc_1::w1', itemId: 'w1', title: '=DANGEROUS()' },
      [{ at: '2026-12-01T10:00:00.000Z', date: '2026-12-01', views: 500, likes: 40, comments: 5, shares: 2, collects: 1 }],
    )
    assert.equal(csvSingle.startsWith('\uFEFF'), true)
    assert.ok(csvSingle.includes("'=DANGEROUS()"))

    const baseTime = Date.UTC(2026, 11, 1, 10, 0)
    const manyPosts = Array.from({ length: 25 }, (_, i) => ({
      id: `acc_1::w_${i + 1}`,
      itemId: `w_${i + 1}`,
      accountId: 'acc_1',
      handle: '@demo',
      platform: 'douyin',
      platformLabel: '抖音',
      title: `Work Row ${String(i + 1).padStart(2, '0')}`,
      views: 10000 - i * 200,
      likes: 400 - i * 5,
      comments: 20,
      shares: 5,
      collects: 8,
      er: 0.04,
      publishedAtMs: baseTime + i * 1000,
      growth: {
        viewsDelta: i === 0 ? 3200 : i === 1 ? 0 : 120,
        likesDelta: i === 0 ? 150 : 10,
        commentsDelta: 2,
        sharesDelta: 1,
        collectsDelta: 1,
        viewsRate: i === 0 ? 0.45 : 0.02,
        windowHours: 24,
        pointsCount: 2,
      },
      health: i === 0 ? 'surging' : i === 1 ? 'stalled' : i === 24 ? 'zero_views' : 'healthy',
    }))
    const sampleDash = {
      meta: { timeRange: '30d', platform: 'all', accountId: 'all', boundAccountCount: 1, supportedPlatforms: ['douyin'], filterAccounts: [] },
      syncStatus: { lastSyncedAt: new Date().toISOString(), source: 'local_browser', accountsSynced: 1, lastError: null, accountStates: {} },
      emptyState: null,
      kpi: {
        engagementRate: { value: 0.04 },
        totalViews: { value: 180000 },
        totalLikes: { value: 8000 },
        totalFollowers: { value: 4200 },
        followerDiff: { value: 120, snapshotDays: 2, comparedAccountCount: 1 },
        postsCount: { value: 25 },
        bestPost: { postId: 'w_1', platform: 'douyin', title: 'Work Row 01', views: 10000, likes: 400, er: 0.04 },
      },
      basicCharts: {
        postsPerPlatform: [{ platform: 'douyin', label: '抖音', value: 25 }],
        likesPerPlatform: [{ platform: 'douyin', label: '抖音', value: 8000 }],
        postsOverTime: { grain: 'day', buckets: [] },
      },
      engagementOverTime: { grain: 'day', totals: {}, buckets: [] },
      heatmap: { cells: [], topSlots: [], maxScore: 0 },
      followerEvolution: { daysCount: 2, hasTrend: true, dates: ['2026-12-01', '2026-12-02'], series: [] },
      platformBreakdown: [{ platform: 'douyin', label: '抖音', accountsCount: 1, followersCount: 4200, postsCount: 25, views: 180000, likes: 8000, comments: 500, shares: 125, collects: 200, er: 0.04 }],
      diagnostics: { zeroViewsCount: 1, stalledCount: 1, surgingCount: 1, healthyCount: 22 },
      topPosts: manyPosts,
      strategy: { cadence: [], decay: [] },
    }
    const manyRecords = Array.from({ length: 24 }, (_, idx) => ({
      id: `pub_${idx + 1}`,
      title: `Publish Record ${idx + 1}`,
      caption: `Body ${idx + 1}`,
      platform: 'douyin',
      status: 'draft',
      createdAt: new Date(baseTime + idx * 1000).toISOString(),
      updatedAt: new Date(baseTime + idx * 1000).toISOString(),
      tasks: [{ id: `pt_${idx + 1}`, accountId: 'acc_1', handle: '@demo', platform: 'douyin', status: 'draft' }],
    }))

    const dom = new JSDOM('<!doctype html><html><body><div id="mount"></div></body></html>', {
      url: 'http://127.0.0.1/',
      runScripts: 'dangerously',
    })
    try {
      dom.window.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
      dom.window.cancelAnimationFrame = (id) => clearTimeout(id)
      dom.window.IS_REACT_ACT_ENVIRONMENT = true
      dom.window.MessageChannel = class {
        port1 = { onmessage: null }
        port2 = { postMessage: () => setImmediate(() => this.port1.onmessage?.()) }
      }
      let compareCalls = 0
      let historyCalls = 0
      let exportedFilename = ''
      let exportedBlob = null
      dom.window.Blob = Blob
      dom.window.URL.createObjectURL = (blob) => { exportedBlob = blob; return 'blob:w2' }
      dom.window.URL.revokeObjectURL = () => {}
      dom.window.HTMLAnchorElement.prototype.click = function () { exportedFilename = this.download }

      dom.window.fetch = async (url, init = {}) => {
        const target = String(url)
        let payload = { ok: true }
        if (target.includes('/overview')) {
          payload = { driver: 'pibrowse', sidecar: { running: true }, platform: { prebuiltSupported: true }, agent: { installed: true }, core: { installed: true } }
        } else if (target.includes('/accounts')) {
          payload = { ok: true, accounts: [{ id: 'acc_1', platform: 'douyin', handle: '@demo', status: 'active', loginState: 'logged_in' }], groups: [] }
        } else if (target.includes('/publish/records/clear-stats')) {
          payload = { ok: true, stats: { total: 24, finished: 0, failed: 0, all_removable: 24, protectedActive: 0, protectedUncertain: 0 } }
        } else if (target.includes('/publish/records')) {
          payload = { ok: true, records: manyRecords }
        } else if (target.includes('/risk/overview')) {
          payload = { ok: true, overview: { summary: {}, accounts: [], activeBreakers: [], activeLocks: [], auditLog: [] } }
        } else if (target.includes('/analytics/dashboard')) {
          payload = { ok: true, dashboard: sampleDash }
        } else if (target.includes('/analytics/compare')) {
          compareCalls += 1
          const body = JSON.parse(init.body || '{}')
          const chosen = manyPosts.filter((p) => body.workIds.includes(p.id))
          payload = {
            ok: true,
            works: chosen,
            leaders: { topViewsId: chosen[0]?.id, topErId: chosen[0]?.id, topGrowthId: chosen[0]?.id },
          }
        } else if (target.includes('/analytics/works/') && target.endsWith('/history')) {
          historyCalls += 1
          payload = {
            ok: true,
            work: manyPosts[0],
            history: [
              { at: '2026-12-01T10:00:00.000Z', date: '2026-12-01', views: 6800, likes: 250, comments: 18, shares: 4, collects: 7 },
              { at: '2026-12-02T10:00:00.000Z', date: '2026-12-02', views: 10000, likes: 400, comments: 20, shares: 5, collects: 8 },
            ],
          }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      const tabs = [...mount.querySelectorAll('[role="tab"]')]
      const analyticsTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabAnalytics))
      await React.act(async () => { analyticsTabBtn.click() })

      // 1. Analytics pagination renders 20 rows on page 1, 5 rows on page 2
      const postsPager = mount.querySelector('[data-pagination-scope="analytics-posts"]')
      assert.ok(postsPager)
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 20)
      await React.act(async () => { postsPager.querySelector('[data-page-action="next"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 5)
      await React.act(async () => { postsPager.querySelector('[data-page-action="prev"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 20)

      // 2. Check 2 works -> triggers compare endpoint + renders WorkCompareCard, then clears cleanly
      const chk1 = mount.querySelector('[data-work-compare-check="acc_1::w_1"]')
      const chk2 = mount.querySelector('[data-work-compare-check="acc_1::w_2"]')
      await React.act(async () => { chk1.click(); chk2.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-work-compare-card="true"]')))
      assert.ok(compareCalls >= 1)
      await React.act(async () => { mount.querySelector('[data-compare-clear="true"]').click() })
      assert.equal(mount.querySelector('[data-work-compare-card="true"]'), null)

      // 3. Health filter filters cleanly to stalled work
      await React.act(async () => { mount.querySelector('[data-health-filter="stalled"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 1)
      assert.ok(mount.querySelector('[data-work-row-id="acc_1::w_2"]'))
      await React.act(async () => { mount.querySelector('[data-health-filter="all"]').click() })

      // 4. Open WorkGrowthDrawer and export single-work history CSV
      await React.act(async () => { mount.querySelector('[data-work-trend-btn="acc_1::w_1"]').click() })
      await t.waitFor(() => assert.ok(dom.window.document.querySelector('[data-work-growth-drawer="true"]')))
      assert.equal(historyCalls, 1)
      await React.act(async () => { dom.window.document.querySelector('[data-work-history-export="true"]').click() })
      assert.ok(exportedFilename.startsWith('omnimux-social-work-'))
      const bomBytes = new Uint8Array(await exportedBlob.arrayBuffer()).slice(0, 3)
      assert.deepEqual([...bomBytes], [0xef, 0xbb, 0xbf])
      assert.ok((await exportedBlob.text()).startsWith('CollectedAt,Date,Views'))

      // 5. Switch to PublishHub tab -> verifies shared PaginationBar on 24 publish records (20 on page 1, 4 on page 2)
      const pubTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabPublish))
      await React.act(async () => { pubTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-pagination-scope="publish-records"]')))
      assert.equal(mount.querySelectorAll('[data-publish-record-id]').length, 20)
      await React.act(async () => { mount.querySelector('[data-pagination-scope="publish-records"] [data-page-action="next"]').click() })
      assert.equal(mount.querySelectorAll('[data-publish-record-id]').length, 4)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })
})
