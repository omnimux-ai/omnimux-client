import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { zh, en } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const key of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent']) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.getComputedStyle = dom.window.getComputedStyle.bind(dom.window)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children,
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

const tZh = (key) => zh[key] ?? key
const tEn = (key) => en[key] ?? key

describe('omnimux-analytics UX overhaul (Issue #432)', () => {
  it('keeps zh and en locales aligned and removes middle-dot separators and dev jargon', () => {
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
    assert.equal(zh.title, '数据分析')
    assert.equal(en.title, 'Analytics')
    assert.equal(zh['empty.fetch_failed.description'].includes('后端路由'), false)
    for (const [k, v] of Object.entries(zh)) {
      assert.equal(String(v).includes('·'), false, `zh.${k} contains middle dot`)
    }
    for (const [k, v] of Object.entries(en)) {
      assert.equal(String(v).includes('·'), false, `en.${k} contains middle dot`)
    }
  })

  it('hides FilterBar, disables Export, and blocks body copy without leaking raw errors on fetch_failed and unauthorized', async () => {
    const prevMock = process.env.OMNIMUX_ANALYTICS_MOCK
    delete process.env.OMNIMUX_ANALYTICS_MOCK
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    const { AnalyticsStage } = loadModule('./AnalyticsStage.jsx')

    try {
      window.__omnimuxQuota = { ensureQuota: () => ({ ok: true }) }
      globalThis.fetch = async () => ({
        ok: false,
        status: 503,
        headers: { get: () => 'application/json' },
        json: async () => ({ error: 'INTERNAL_SECRET_TRACE 503' }),
      })

      const uiFail = mount(h(AnalyticsStage, { t: tZh, visible: true }))
      try {
        await flushUi()
        assert.equal(uiFail.host.querySelector('.omnimux-analytics-stage-filter'), null, 'FilterBar must be hidden on fetch_failed')
        const exportBtn = uiFail.host.querySelector(`[aria-label="${zh.export}"]`)
        assert.ok(exportBtn, 'Export button with resolved locale label missing')
        assert.equal(exportBtn.disabled, true, 'Export must be disabled on fetch_failed')
        assert.ok(uiFail.host.querySelector('[data-code="fetch_failed"] button'), 'Retry button missing')
        assert.equal(uiFail.host.textContent.includes(zh.subtitle), false)
        assert.equal(uiFail.host.textContent.includes('即将推出'), false)
        assert.equal(uiFail.host.textContent.includes('INTERNAL_SECRET_TRACE'), false)
      } finally {
        uiFail.close()
      }

      globalThis.fetch = async () => ({
        ok: false,
        status: 401,
        headers: { get: () => 'application/json' },
        json: async () => ({ error: 'unauthorized' }),
      })
      const uiAuth = mount(h(AnalyticsStage, { t: tZh, visible: true }))
      try {
        await flushUi()
        assert.equal(uiAuth.host.querySelector('.omnimux-analytics-stage-filter'), null, 'FilterBar must be hidden on unauthorized')
        assert.ok(uiAuth.host.querySelector('[data-code="unauthorized"] button'), 'Login button missing')
      } finally {
        uiAuth.close()
      }
    } finally {
      globalThis.fetch = prevFetch
      window.__omnimuxQuota = prevQuota
      if (prevMock !== undefined) process.env.OMNIMUX_ANALYTICS_MOCK = prevMock
    }
  })

  it('localizes StrategyCharts cadence brackets cleanly in English and strips middle dots/emoji symbols', () => {
    const { StrategyCharts } = loadModule('./components/StrategyCharts.jsx')
    const { FilterBar } = loadModule('./components/FilterBar.jsx')
    const { HeatmapChart } = loadModule('./components/HeatmapChart.jsx')

    const uiStrat = mount(h(StrategyCharts, {
      t: tEn,
      locale: 'en-US',
      strategy: {
        cadence: {
          brackets: ['1-5/wk', '6-10/wk', '11+/wk'],
          series: [{ platform: 'tiktok', erPercentPoints: [1.1, 2.3, 1.8] }],
          optimal: [{ platform: 'tiktok', labelZh: 'TikTok · 6-10', labelEn: 'TikTok · 6-10/wk' }],
        },
        accumulation: { windows: [{ labelZh: '1d', labelEn: '1d', pct: 40 }], milestones: { halfLabelZh: '50%' } },
      },
    }))
    assert.equal(/[\u4e00-\u9fff]/.test(uiStrat.host.textContent), false, 'English StrategyCharts leaked CJK text')
    assert.equal(uiStrat.host.textContent.includes('·'), false)
    uiStrat.close()

    const uiHeat = mount(h(HeatmapChart, {
      t: tZh,
      locale: 'zh-CN',
      heatmap: {
        dayLabelsZh: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
        cells: [],
        maxScore: 0,
        recommended: [{ dayOfWeek: 0, hour: 10, labelZh: '周日 10:00 · 互动指数 24', labelEn: 'Sun 10:00 · score 24' }],
      },
    }))
    assert.equal(uiHeat.host.textContent.includes('·'), false)
    uiHeat.close()

    const uiFilter = mount(h(FilterBar, {
      t: tZh,
      query: { platform: 'all', profileId: 'all', source: 'all', timeRange: '30d', searchQuery: '' },
      accounts: [{ id: 'a1', label: '@acct', expired: true }],
      disabled: false,
      onChange: () => {},
    }))
    assert.equal(uiFilter.host.innerHTML.includes('⚠'), false)
    uiFilter.close()
  })

  it('AnalyticsStage navigates to Accounts when EmptyState or Banner fires open_accounts or reauth', async () => {
    const prevMock = process.env.OMNIMUX_ANALYTICS_MOCK
    delete process.env.OMNIMUX_ANALYTICS_MOCK
    const prevFetch = globalThis.fetch
    const prevQuota = window.__omnimuxQuota
    const prevWorkbench = window.__omnimuxWorkbench
    const { AnalyticsStage } = loadModule('./AnalyticsStage.jsx')
    const { DASHBOARD_FIXTURE } = loadModule('./api.js')

    const openedTabs = []
    window.__omnimuxWorkbench = {
      open: (target) => { openedTabs.push(target) },
    }
    window.__omnimuxQuota = { ensureQuota: () => ({ ok: true }) }

    try {
      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          ...DASHBOARD_FIXTURE,
          emptyState: { code: 'no_accounts', action: 'open_accounts' },
        }),
      })
      const uiNoAccounts = mount(h(AnalyticsStage, { t: tZh, visible: true }))
      try {
        await flushUi()
        const bindBtn = uiNoAccounts.host.querySelector('[data-code="no_accounts"] button')
        assert.ok(bindBtn, 'no_accounts CTA button missing')
        act(() => { bindBtn.click() })
      } finally {
        uiNoAccounts.close()
      }

      globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          ...DASHBOARD_FIXTURE,
          emptyState: { code: 'auth_expired', action: 'reauth' },
        }),
      })
      const uiReauth = mount(h(AnalyticsStage, { t: tZh, visible: true }))
      try {
        await flushUi()
        const reauthBtn = uiReauth.host.querySelector('[data-code="auth_expired"] button')
        assert.ok(reauthBtn, 'auth_expired Banner reauth button missing')
        act(() => { reauthBtn.click() })
      } finally {
        uiReauth.close()
      }

      assert.deepEqual(openedTabs, [
        { tabId: 'omnimux-social:workbench' },
        { tabId: 'omnimux-social:workbench' },
      ])
    } finally {
      globalThis.fetch = prevFetch
      window.__omnimuxQuota = prevQuota
      window.__omnimuxWorkbench = prevWorkbench
      if (prevMock !== undefined) process.env.OMNIMUX_ANALYTICS_MOCK = prevMock
    }
  })
})

it('property #532: the legacy analytics stage disables export for blocked reports and disables sync without a signed-in account', async () => {
  const prevMock = process.env.OMNIMUX_ANALYTICS_MOCK
  const prevFetch = globalThis.fetch
  const prevQuota = window.__omnimuxQuota
  delete process.env.OMNIMUX_ANALYTICS_MOCK
  window.__omnimuxQuota = { ensureQuota: () => ({ ok: true }) }

  try {
    const { AnalyticsStage } = loadModule('./AnalyticsStage.jsx')
    const { DASHBOARD_FIXTURE } = loadModule('./api.js')
    const reports = [
      { code: 'fetch_failed', status: 503, sync: true },
      { code: 'unauthorized', status: 401, sync: false },
      { code: 'no_accounts', status: 200, sync: false },
      { code: 'no_data', status: 200, sync: true },
      { code: null, status: 200, sync: true },
    ]
    for (const t of [tZh, tEn]) {
      for (const { code, status, sync } of reports) {
        globalThis.fetch = async () => ({
          ok: status === 200,
          status,
          headers: { get: () => 'application/json' },
          json: async () => status === 200
            ? { ...DASHBOARD_FIXTURE, emptyState: code ? { code } : null }
            : { error: 'fixture report failed' },
        })
        const ui = mount(h(AnalyticsStage, { t, visible: true }))
        try {
          await flushUi()
          if (code) assert.ok(ui.host.querySelector(`[data-code="${code}"]`))
          assert.equal(Boolean(ui.host.querySelector('.omnimux-analytics-stage-filter')), code === null)
          const exportButton = ui.host.querySelector(`[aria-label="${t('export')}"]`)
          const syncButton = ui.host.querySelector('.omnimux-analytics-sync button')
          assert.ok(exportButton)
          assert.ok(syncButton)
          assert.equal(exportButton.disabled, code !== null, `export for ${code}`)
          assert.equal(syncButton.disabled, !sync, `sync for ${code}`)
        } finally {
          ui.close()
        }
      }
    }
  } finally {
    globalThis.fetch = prevFetch
    window.__omnimuxQuota = prevQuota
    if (prevMock !== undefined) process.env.OMNIMUX_ANALYTICS_MOCK = prevMock
  }
})

it('property #532: legacy analytics uses localized recovery messages for empty states and warning banners regardless of backend detail', () => {
  const { EmptyState, Banner } = loadModule('./components/EmptyState.jsx')
  for (const t of [tZh, tEn]) {
    for (const { Component, code, messageKey, action } of [
      { Component: EmptyState, code: 'fetch_failed', messageKey: 'description', action: 'retry' },
      { Component: EmptyState, code: 'unauthorized', messageKey: 'description', action: 'login' },
      { Component: Banner, code: 'network_error', messageKey: 'title', action: 'retry' },
      { Component: Banner, code: 'auth_expired', messageKey: 'title', action: 'reauth' },
    ]) {
      for (const detail of ['Fixture service unavailable', '夹具接口错误']) {
        const actions = []
        const ui = mount(h(Component, { t, hint: { code, action, detail }, onAction: (entry) => actions.push(entry) }))
        try {
          assert.ok(ui.host.textContent.includes(t(`empty.${code}.${messageKey}`)))
          assert.equal(ui.host.textContent.includes(detail), false)
          act(() => { ui.host.querySelector('button').click() })
          assert.deepEqual(actions, [action])
        } finally {
          ui.close()
        }
      }
    }
  }
})

it('property #532: all legacy analytics cadence brackets follow the selected locale in chart order', () => {
  const { StrategyCharts } = loadModule('./components/StrategyCharts.jsx')
  for (const { locale, t } of [{ locale: 'en-US', t: tEn }, { locale: 'zh-CN', t: tZh }]) {
    const entries = [['1-5/wk', 'low'], ['6-10/wk', 'mid'], ['11+/wk', 'high']]
    for (const ordered of [entries, [...entries].reverse()]) {
      const ui = mount(h(StrategyCharts, {
        t,
        locale,
        strategy: {
          cadence: {
            brackets: ordered.map(([key]) => key),
            series: [{ platform: 'tiktok', erPercentPoints: [1.1, 2.3, 1.8] }],
          },
        },
      }))
      try {
        const expected = ordered.map(([, label]) => t(`charts.bracket.${label}`))
        const labels = [...ui.host.querySelectorAll('svg text')].map((element) => element.textContent)
        assert.deepEqual(labels.filter((label) => expected.includes(label)), expected)
      } finally {
        ui.close()
      }
    }
  }
})
