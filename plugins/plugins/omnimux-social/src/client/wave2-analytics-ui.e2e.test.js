import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { buildWorkHistoryCsv } from './analytics/csv.js'

const here = dirname(fileURLToPath(import.meta.url))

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
      window.__OMX_SOCIAL_W2_TEST = { React, ReactDOMClient, SocialStage, zh, en }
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

describe('Wave 2 UI E2E: PaginationBar, health filter, WorkCompareCard & WorkGrowthDrawer', () => {
  it('supports shared PaginationBar across Analytics and PublishHub, health filtering, 2-5 work compare, and single-work history CSV export', async (t) => {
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
      let resolveHistory = null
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
          return new Promise((resolve) => {
            resolveHistory = () => resolve({
              ok: true,
              status: 200,
              text: async () => JSON.stringify({
                ok: true,
                work: manyPosts[0],
                history: [
                  { at: '2026-12-01T10:00:00.000Z', date: '2026-12-01', views: 6800, likes: 250, comments: 18, shares: 4, collects: 7 },
                  { at: '2026-12-02T10:00:00.000Z', date: '2026-12-02', views: 10000, likes: 400, comments: 20, shares: 5, collects: 8 },
                ],
              }),
            })
          })
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_W2_TEST
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: (k) => dictZh[k] || k, visible: true }))
      })

      const tabs = [...mount.querySelectorAll('[role="tab"]')]
      const analyticsTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabAnalytics))
      await React.act(async () => { analyticsTabBtn.click() })

      const postsPager = mount.querySelector('[data-pagination-scope="analytics-posts"]')
      assert.ok(postsPager)
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 20)
      await React.act(async () => { postsPager.querySelector('[data-page-action="next"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 5)
      await React.act(async () => { postsPager.querySelector('[data-page-action="prev"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 20)

      const chk1 = mount.querySelector('[data-work-compare-check="acc_1::w_1"]')
      const chk2 = mount.querySelector('[data-work-compare-check="acc_1::w_2"]')
      await React.act(async () => { chk1.click(); chk2.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-work-compare-card="true"]')))
      assert.ok(compareCalls >= 1)
      await React.act(async () => { mount.querySelector('[data-compare-clear="true"]').click() })
      assert.equal(mount.querySelector('[data-work-compare-card="true"]'), null)

      await React.act(async () => { mount.querySelector('[data-health-filter="stalled"]').click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 1)
      assert.ok(mount.querySelector('[data-work-row-id="acc_1::w_2"]'))
      await React.act(async () => { mount.querySelector('[data-health-filter="all"]').click() })

      await React.act(async () => { mount.querySelector('[data-work-trend-btn="acc_1::w_1"]').click() })
      await t.waitFor(() => assert.ok(dom.window.document.querySelector('[data-work-growth-drawer="true"]')))
      assert.equal(historyCalls, 1)
      assert.ok(dom.window.document.querySelector('[data-drawer-history-loading="true"]'))
      assert.equal(dom.window.document.querySelector('[data-drawer-empty-history="true"]'), null)
      assert.equal(dom.window.document.querySelector('[data-work-history-export="true"]').disabled, true)

      await React.act(async () => { resolveHistory?.() })
      await t.waitFor(() => assert.equal(dom.window.document.querySelector('[data-drawer-history-loading="true"]'), null))
      assert.equal(dom.window.document.querySelector('[data-work-history-export="true"]').disabled, false)
      await React.act(async () => { dom.window.document.querySelector('[data-work-history-export="true"]').click() })
      assert.ok(exportedFilename.startsWith('omnimux-social-work-'))
      const bomBytes = new Uint8Array(await exportedBlob.arrayBuffer()).slice(0, 3)
      assert.deepEqual([...bomBytes], [0xef, 0xbb, 0xbf])
      assert.ok((await exportedBlob.text()).startsWith('CollectedAt,Date,Views'))

      const pubTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabPublish))
      await React.act(async () => { pubTabBtn.click() })
      const recordsSubBtn = [...mount.querySelectorAll('[role="tab"]')].find((btn) => btn.textContent.includes(dictZh.pubSubTabRecords))
      await React.act(async () => { recordsSubBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-pagination-scope="publish-records"]')))
      assert.equal(mount.querySelectorAll('[data-publish-record-id]').length, 20)
      await React.act(async () => { mount.querySelector('[data-pagination-scope="publish-records"] [data-page-action="next"]').click() })
      assert.equal(mount.querySelectorAll('[data-publish-record-id]').length, 4)
      await React.act(async () => { mount.querySelector('[data-pagination-scope="publish-records"] [data-page-action="prev"]').click() })
      assert.equal(mount.querySelectorAll('[data-publish-record-id]').length, 20)

      await React.act(async () => { mount.querySelector('[data-pub-batch-enter="true"]').click() })
      await React.act(async () => { mount.querySelector('[data-pub-select-all="true"]').click() })
      const selectedCountLabel = mount.querySelector('[data-pub-selected-count="true"]')?.textContent || ''
      assert.ok(selectedCountLabel.includes('20'), `expected page-scoped select-all to select 20 records, got ${selectedCountLabel}`)

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })
})
