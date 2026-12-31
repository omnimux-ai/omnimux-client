import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { en, zh } from './locales.js'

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
      window.__OMX_SOCIAL_POLISH_TEST = { React, ReactDOMClient, SocialStage, zh, en }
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

function makeDashboard(platform, label, values) {
  return {
    meta: { timeRange: '30d', platform: 'all', accountId: 'all', boundAccountCount: 1 },
    syncStatus: { lastSyncedAt: new Date().toISOString(), accountsSynced: 1 },
    emptyState: null,
    kpi: {
      engagementRate: { value: 0.06 },
      totalViews: { value: 300 },
      totalLikes: { value: 18 },
      totalFollowers: { value: values[values.length - 1] },
      followerDiff: { value: values[values.length - 1] - values[0], snapshotDays: 2, comparedAccountCount: 1 },
      postsCount: { value: 4 },
      bestPost: { postId: 'p1', platform, title: 'Sample Clip', views: 200, likes: 12, er: 0.06 },
    },
    basicCharts: {
      postsPerPlatform: [{ platform, label, value: 4 }],
      likesPerPlatform: [{ platform, label, value: 18 }],
      postsOverTime: {
        grain: 'week',
        buckets: [
          { key: '2026-11-23', label: '11-23', posts: 2, views: 100, likes: 4, comments: 0, shares: 0, collects: 0, er: 0.04 },
          { key: '2026-11-30', label: '11-30', posts: 2, views: 200, likes: 14, comments: 2, shares: 0, collects: 0, er: 0.08 },
        ],
      },
    },
    engagementOverTime: {
      grain: 'week',
      buckets: [
        { key: '2026-11-23', label: '11-23', posts: 2, views: 100, likes: 4, comments: 0, shares: 0, collects: 0, er: 0.04 },
        { key: '2026-11-30', label: '11-30', posts: 2, views: 200, likes: 14, comments: 2, shares: 0, collects: 0, er: 0.08 },
      ],
    },
    heatmap: { cells: [], topSlots: [], maxScore: 0 },
    followerEvolution: {
      daysCount: 2,
      hasTrend: true,
      dates: ['2026-11-29', '2026-11-30'],
      series: [{ platform, label, values }],
    },
    platformBreakdown: [{ platform, label, accountsCount: 1, followersCount: values[values.length - 1], postsCount: 4, views: 300, likes: 18, comments: 2, shares: 0, collects: 0, er: 0.06 }],
    diagnostics: { zeroViewsCount: 0, stalledCount: 0, surgingCount: 0, healthyCount: 4 },
    topPosts: [],
    strategy: { cadence: [], decay: [] },
  }
}

describe('Analytics chart polish E2E (gradient CSS var, follower copy, SVG a11y)', () => {
  it('aligns no-overlap follower copy with window start/end snapshot days', () => {
    assert.ok(zh.anaFollowerNoOverlapNote.includes('窗口首尾两日'))
    assert.equal(zh.anaFollowerNoOverlapNote.includes('连续两日'), false)
    assert.ok(en.anaFollowerNoOverlapNote.includes('start and end day'))
  })

  it('uses --omnimux-social-stop-color on SVG gradient stops for YouTube hex and TikTok CSS token, fixes bar/line ARIA semantics', async (t) => {
    let currentDash = makeDashboard('youtube', 'YouTube', [10, 20])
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
          payload = { ok: true, accounts: [{ id: 'acc_1', platform: 'youtube', handle: '@demo', status: 'active', loginState: 'logged_in' }], groups: [] }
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
      const { React, ReactDOMClient, SocialStage, zh: dictZh } = dom.window.__OMX_SOCIAL_POLISH_TEST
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
      await t.waitFor(() => assert.equal(mount.querySelectorAll('svg[data-chart-kind="line-area"]').length, 2))

      // YouTube follower chart (second line-area SVG): hex color via --omnimux-social-stop-color, no stop-color attr
      const ytCharts = [...mount.querySelectorAll('svg[data-chart-kind="line-area"]')]
      const ytFollowerSvg = ytCharts[1]
      const ytStop = ytFollowerSvg.querySelector('stop.omnimux-social-analytics-svg-stop')
      assert.ok(ytStop)
      assert.equal(ytStop.getAttribute('stop-color'), null)
      assert.equal(ytStop.style.getPropertyValue('--omnimux-social-stop-color'), '#FF0000')
      assert.equal(ytCharts[0].getAttribute('role'), 'group')
      assert.equal(ytFollowerSvg.getAttribute('role'), 'group')

      // Hit-rect aria-labels include both date and formatted value
      const engHit = ytCharts[0].querySelector('rect[tabindex="0"]')
      assert.equal(engHit?.getAttribute('aria-label'), '11-23  4.00%')
      const followerHit = ytFollowerSvg.querySelector('rect[tabindex="0"]')
      assert.equal(followerHit?.getAttribute('aria-label'), '11-29  10')
      await React.act(async () => {
        followerHit.dispatchEvent(new dom.window.FocusEvent('focusin', { bubbles: true }))
        followerHit.dispatchEvent(new dom.window.FocusEvent('focus', { bubbles: false }))
      })
      assert.equal(mount.querySelectorAll('[data-chart-readout="line"]')[1]?.textContent, '11-29  10')

      // SimpleBarChart uses role="group" + role="graphics-symbol" with zero nested listitem
      const barSvg = mount.querySelector('svg[data-chart-kind="simple-bar"]')
      assert.equal(barSvg?.getAttribute('role'), 'group')
      assert.equal(barSvg?.querySelectorAll('[role="listitem"]').length, 0)
      const firstBar = barSvg?.querySelector('[data-bar-idx="0"]')
      assert.equal(firstBar?.getAttribute('role'), 'graphics-symbol')
      assert.equal(firstBar?.getAttribute('aria-label'), '11-23: 2')

      // TikTok follower chart: CSS var token passed through --omnimux-social-stop-color, no presentation attr
      currentDash = makeDashboard('tiktok', 'TikTok', [80, 96])
      React.act(() => { tabs[0].click() })
      React.act(() => { analyticsTabBtn.click() })
      await t.waitFor(() => {
        const list = mount.querySelectorAll('svg[data-chart-kind="line-area"]')
        assert.equal(list.length, 2)
        assert.equal(list[1].querySelector('rect[tabindex="0"]')?.getAttribute('aria-label'), '11-29  80')
      })
      const ttFollowerStop = mount.querySelectorAll('svg[data-chart-kind="line-area"]')[1].querySelector('stop.omnimux-social-analytics-svg-stop')
      assert.ok(ttFollowerStop)
      assert.equal(ttFollowerStop.getAttribute('stop-color'), null)
      assert.equal(ttFollowerStop.style.getPropertyValue('--omnimux-social-stop-color'), 'var(--omnimux-accent-solid, var(--dsw-alias-brand-primary))')

      React.act(() => { root.unmount() })
    } finally {
      dom.window.close()
    }
  })
})
