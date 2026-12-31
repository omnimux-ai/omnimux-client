import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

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
      window.__OMX_SOCIAL_SPARSE_TEST = { React, ReactDOMClient, SocialStage, zh, en }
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

describe('Analytics sparse & empty UI E2E', () => {
  it('handles >100% single-point ER, zero metrics, zero 168-cell heatmap, window-empty collapse, search empty with follower trend, Day-0 copy, and table empty resets', async (t) => {
    const emptyCells = Array.from({ length: 168 }, (_, i) => ({
      day: Math.floor(i / 24), hour: i % 24, count: 0, engagement: 0, score: 0, level: 0,
    }))
    const singleHighErDash = {
      meta: { timeRange: '30d', platform: 'all', accountId: 'all', boundAccountCount: 1 },
      syncStatus: { lastSyncedAt: new Date().toISOString(), accountsSynced: 1 },
      emptyState: null,
      kpi: {
        engagementRate: { value: 21.0333 },
        totalViews: { value: 330 },
        totalLikes: { value: 0 },
        totalFollowers: { value: 84 },
        followerDiff: { value: null, snapshotDays: 0 },
        postsCount: { value: 2 },
        bestPost: { postId: 'p1', platform: 'tiktok', title: 'High ER Clip', views: 330, likes: 0, er: 21.0333 },
      },
      basicCharts: {
        postsPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 2 }],
        likesPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 0 }],
        postsOverTime: { grain: 'week', buckets: [{ key: '2026-11-30', label: '11-30', posts: 2, views: 330, likes: 0, comments: 0, shares: 0, collects: 0, er: 21.0333 }] },
      },
      engagementOverTime: {
        grain: 'week',
        buckets: [{ key: '2026-11-30', label: '11-30', posts: 2, views: 330, likes: 0, comments: 0, shares: 0, collects: 0, er: 21.0333 }],
      },
      heatmap: { cells: emptyCells, topSlots: [], maxScore: 0 },
      followerEvolution: { daysCount: 0, hasTrend: false, dates: [], series: [] },
      platformBreakdown: [{ platform: 'tiktok', label: 'TikTok', accountsCount: 1, followersCount: 84, postsCount: 2, views: 330, likes: 0, comments: 0, shares: 0, collects: 0, er: 21.0333 }],
      diagnostics: { zeroViewsCount: 0, stalledCount: 0, surgingCount: 0, healthyCount: 2 },
      topPosts: [{ id: 'acc_1::p1', itemId: 'p1', accountId: 'acc_1', handle: '@demo', platform: 'tiktok', platformLabel: 'TikTok', title: 'High ER Clip', views: 330, likes: 0, comments: 0, shares: 0, collects: 0, er: 21.0333, publishedAtMs: Date.UTC(2026, 10, 30), health: 'healthy' }],
      strategy: { cadence: [{ bracket: '1-2/wk', avgEr: null, sampleWeeks: 0 }], decay: [{ bucket: '1-3d', postsCount: 0, views: 0 }] },
    }
    const windowEmptyDash = {
      ...singleHighErDash,
      meta: { timeRange: '7d', platform: 'all', accountId: 'all', boundAccountCount: 1 },
      kpi: { engagementRate: { value: null }, totalViews: { value: null }, totalLikes: { value: null }, totalFollowers: { value: 84 }, followerDiff: { value: null, snapshotDays: 0 }, postsCount: { value: 0 }, bestPost: null },
      basicCharts: { postsPerPlatform: [], likesPerPlatform: [], postsOverTime: { grain: 'day', buckets: [] } },
      engagementOverTime: { grain: 'day', buckets: [] },
      followerEvolution: { daysCount: 2, hasTrend: true, dates: ['2026-11-29', '2026-11-30'], series: [{ platform: 'tiktok', label: 'TikTok', values: [72, 84] }] },
      platformBreakdown: [],
      diagnostics: { zeroViewsCount: 0, stalledCount: 0, surgingCount: 0, healthyCount: 0 },
      topPosts: [],
      strategy: { cadence: [], decay: [] },
    }

    let currentDash = singleHighErDash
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
          payload = { ok: true, dashboard: currentDash }
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
      }

      const scriptEl = dom.window.document.createElement('script')
      scriptEl.textContent = STAGE_BUNDLE
      dom.window.document.body.appendChild(scriptEl)
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_SPARSE_TEST
      const lookup = (k) => {
        const pair = Object.entries(dictZh).find(([key]) => key === k)
        return pair ? pair[1] : k
      }
      const mount = dom.window.document.getElementById('mount')
      const root = ReactDOMClient.createRoot(mount)

      await React.act(async () => {
        root.render(React.createElement(SocialStage, { t: lookup, visible: true }))
      })
      const tabs = [...mount.querySelectorAll('.omnimux-social-tabs-wrap [role="tab"]')]
      const analyticsTabBtn = tabs.find((btn) => btn.textContent.includes(dictZh.tabAnalytics))
      await React.act(async () => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('svg[data-chart-kind="line-area"]')))

      const lineSvg = mount.querySelector('svg[data-chart-kind="line-area"]')
      assert.equal(lineSvg.getAttribute('data-chart-state'), 'single')
      const lineTicks = [...lineSvg.querySelectorAll('.omnimux-social-analytics-svg-axis')].map((el) => el.textContent)
      assert.deepEqual(lineTicks, ['0%', '1500%', '3000%', '11-30'])
      assert.equal(mount.querySelector('[data-single-value-pill="true"] text')?.textContent, '2103.33%')
      assert.equal(mount.querySelector('[data-chart-footnote="line"]')?.textContent, dictZh.anaSinglePeriodHint)

      assert.equal(mount.querySelectorAll('.omnimux-social-hbar-list').length, 1)
      assert.ok(mount.textContent.includes(dictZh.anaEmptyNoLikes))

      const barSvg = mount.querySelector('svg[data-chart-kind="simple-bar"]')
      assert.ok(barSvg)
      const barTicks = [...barSvg.querySelectorAll('.omnimux-social-analytics-svg-axis')].map((el) => el.textContent)
      assert.deepEqual(barTicks, ['0', '1', '2', '11-30'])
      assert.equal(barSvg.querySelector('.omnimux-social-analytics-svg-value')?.textContent, '2')

      assert.equal(mount.querySelectorAll('.omnimux-social-analytics-hm-cell').length, 0)
      assert.ok(mount.querySelector('[data-chart-empty="heatmap"]'))

      assert.equal(mount.querySelector('[data-follower-state]')?.getAttribute('data-follower-state'), 'empty')
      assert.ok(mount.textContent.includes(dictZh.anaFollowerEmptyNote))
      assert.equal(mount.textContent.includes(dictZh.anaDay1Tag), false)
      assert.equal(mount.querySelectorAll('[data-strategy-count]').length, 0)

      const commentsBtn = [...mount.querySelectorAll('.omnimux-social-seg-btn')].find((b) => b.textContent.includes(dictZh.anaMetricComments))
      await React.act(async () => { commentsBtn.click() })
      assert.equal(mount.querySelector('[data-chart-empty="trend"] .omnimux-social-chart-empty-title')?.textContent, dictZh.anaEmptyMetricZero.replace('{metric}', dictZh.anaMetricComments))

      await React.act(async () => { mount.querySelector('[data-health-filter="stalled"]').click() })
      assert.ok(mount.textContent.includes(dictZh.anaEmptyNoHealthMatch))
      const showAllBtn = [...mount.querySelectorAll('button')].find((b) => b.textContent.includes(dictZh.anaShowAllWorks))
      assert.ok(showAllBtn)
      await React.act(async () => { showAllBtn.click() })
      assert.equal(mount.querySelectorAll('[data-work-row-id]').length, 1)

      currentDash = windowEmptyDash
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-window-empty="true"]')))
      assert.equal(mount.querySelectorAll('svg[data-chart-kind="simple-bar"]').length, 0)
      assert.equal(mount.querySelectorAll('.omnimux-social-analytics-hm-cell').length, 0)
      assert.ok(mount.textContent.includes(dictZh.anaEmptyNoPlatforms))
      assert.equal(mount.querySelectorAll('.omnimux-social-analytics-kpi-val[data-empty="true"]').length, 3)
      assert.ok([...mount.querySelectorAll('[data-window-empty="true"] button')].some((b) => b.textContent.includes(dictZh.anaSwitchTo90d)))

      // Multi-point single-series LineAreaChart always reserves readout row & updates on keyboard focus
      const multiDash = {
        ...singleHighErDash,
        basicCharts: {
          postsPerPlatform: [
            { platform: 'tiktok', label: 'TikTok', value: 3 },
            { platform: 'youtube', label: 'YouTube', value: 1 },
          ],
          likesPerPlatform: [],
          postsOverTime: {
            grain: 'week',
            buckets: [
              { key: '2026-11-23', label: '11-23', posts: 2, views: 100, likes: 0, comments: 0, shares: 0, collects: 0, er: 0.04 },
              { key: '2026-11-30', label: '11-30', posts: 2, views: 200, likes: 0, comments: 0, shares: 0, collects: 0, er: 0.08 },
            ],
          },
        },
        engagementOverTime: {
          grain: 'week',
          buckets: [
            { key: '2026-11-23', label: '11-23', posts: 2, views: 100, likes: 0, comments: 0, shares: 0, collects: 0, er: 0.04 },
            { key: '2026-11-30', label: '11-30', posts: 2, views: 200, likes: 0, comments: 0, shares: 0, collects: 0, er: 0.08 },
          ],
        },
        heatmap: {
          cells: emptyCells.map((c, idx) => (idx === 14 ? { ...c, count: 2, engagement: 50, score: 25, level: 4 } : c)),
          topSlots: [{ day: 0, hour: 14, count: 2, score: 25 }],
          maxScore: 25,
        },
        followerEvolution: {
          daysCount: 2,
          hasTrend: true,
          dates: ['2026-11-29', '2026-11-30'],
          series: [{ platform: 'youtube', label: 'YouTube', values: [0, 0] }],
        },
      }
      currentDash = multiDash
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-chart-readout="line"]')))
      assert.deepEqual([...mount.querySelectorAll('.omnimux-social-hbar-share')].map((el) => el.textContent), ['75%', '25%'])
      assert.ok(mount.querySelector('[data-heatmap-sparse="true"]'))
      assert.ok(mount.textContent.includes(dictZh.anaEmptyMetricZero.replace('{metric}', dictZh.anaColFollowers)))
      const customStop = mount.querySelector('svg[data-chart-kind="line-area"] stop')
      assert.equal(customStop?.getAttribute('stop-color'), null)
      const hitRect = mount.querySelector('svg[data-chart-kind="line-area"] rect[tabindex="0"]')
      assert.ok(hitRect)
      await React.act(async () => {
        hitRect.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true }))
        hitRect.dispatchEvent(new dom.window.FocusEvent('focus', { bubbles: false }))
      })
      assert.ok(mount.querySelector('[data-chart-readout="line"]')?.textContent.includes('11-23'))

      currentDash = {
        ...windowEmptyDash,
        followerEvolution: { daysCount: 2, hasTrend: false, dates: ['2026-11-29', '2026-11-30'], series: [] },
        kpi: { ...windowEmptyDash.kpi, followerDiff: { value: null, snapshotDays: 2 } },
      }
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.equal(mount.querySelector('[data-follower-state]')?.getAttribute('data-follower-state'), 'no-overlap'))
      assert.ok(mount.textContent.includes(dictZh.anaFollowerNoOverlapNote))
      assert.equal(mount.textContent.includes(dictZh.anaFollowerPendingTag), false)

      currentDash = windowEmptyDash
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => assert.ok(mount.querySelector('[data-window-empty="true"]')))

      const searchInput = mount.querySelector('input[type="search"], input[placeholder*="搜索"]')
      assert.ok(searchInput)
      await React.act(async () => {
        const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
        setter.call(searchInput, 'unmatched-keyword-xyz')
        searchInput.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        await new Promise((r) => setTimeout(r, 340))
      })
      await t.waitFor(() => assert.ok(mount.textContent.includes(dictZh.filteredEmptyTitle)))

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })
})
