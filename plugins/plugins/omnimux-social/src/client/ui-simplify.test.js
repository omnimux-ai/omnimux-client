import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createNativeTabOverlayStore } from '@omnimux/client-shared/native-workbench-tab'
import { buildAnalyticsDashboard } from '../analytics/aggregator.js'
import { en, zh } from './locales.js'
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

const { SocialStage } = loadClientModule('./SocialStage.jsx')
const tZh = (key) => (typeof zh[key] === 'string' ? zh[key] : key)

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
  }
}

function setInputVal(el, val) {
  const setter = Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value').set
  setter.call(el, val)
  el.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
}

function createMockFetch({
  groups = [],
  analyticsEmptyState = null,
  accounts = [
    {
      id: 'acc_ok',
      platform: 'tiktok',
      handle: '@studio_tt',
      status: 'active',
      loginState: 'logged_in',
      profileId: 'p1',
      profileName: 'tt-01',
      proxyId: 'px1',
      proxyLabel: 'US-01',
      agent_usable: true,
      consistency: { level: 'pass', score: 100, checks: [] },
    },
    {
      id: 'acc_warn',
      platform: 'xhs',
      handle: '@draft_xhs',
      status: 'active',
      loginState: 'needs_login',
      profileId: null,
      proxyId: null,
      agent_usable: false,
      consistency: { level: 'warn', score: 72, checks: [] },
    },
  ],
  records = [
    {
      id: 'rec_1',
      platform: 'tiktok',
      title: 'Single Task Draft',
      caption: 'Simplified card test',
      visibility: 'private',
      status: 'draft',
      media: [],
      tasks: [{ id: 't1', accountId: 'acc_ok', handle: '@studio_tt', platform: 'tiktok', exitKey: 'ip:198.51.100.2', status: 'draft' }],
    },
  ],
  onProxyUpsert,
  onProfileUpsert,
} = {}) {
  return async (rawUrl, init = {}) => {
    const url = String(rawUrl)
    if (url.includes('/risk/overview')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          accounts: [
            {
              accountId: 'acc_ok',
              handle: '@studio_tt',
              platform: 'tiktok',
              exitKey: 'ip:198.51.100.2',
              stage: 'active',
              quota: { writesLastHour: 0, maxWritesPerHour: 3, writesLastDay: 1, maxWritesPerDay: 10 },
              recoveryProbesPassed: 3,
              recoveryProbesRequired: 3,
            },
          ],
          activeBreakers: [],
          activeLocks: [],
          auditLog: [{ id: 'a1', type: 'probe_passed', caller: 'system', reason: 'healthy', at: '2026-12-06T12:00:00Z' }],
          summary: { active: 1, warming: 0, cooling: 0, restricted: 0, openBreakers: 0, activeLocks: 0 },
        }),
      }
    }
    if (url.endsWith('/overview')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          driver: 'pibrowse',
          platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
          config: { autoStartSidecar: true },
          agent: { installed: true, source: 'managed', path: '/mock/fury-agent' },
          core: { installed: true, source: 'managed', path: '/mock/chrome' },
          widevine: { available: false },
          sidecar: { running: true, state: 'running' },
          mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
          paths: { socketPath: '/mock/soc.sock', dataDir: '/mock/data' },
          team: { signedIn: false },
          accountStats: {
            accountsTotal: accounts.length,
            loggedInAccounts: 1,
            agentUsableAccounts: 1,
            highRiskAccounts: 0,
            warnAccounts: 1,
          },
        }),
      }
    }
    if (url.includes('/accounts')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, groups, accounts }) }
    }
    if (url.includes('/publish/records')) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, records }) }
    }
    if (url.includes('/analytics/dashboard')) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          dashboard: {
            meta: { timeRange: '30d', platform: 'all', accountId: 'all' },
            syncStatus: { lastSyncedAt: new Date().toISOString() },
            emptyState: analyticsEmptyState,
            kpi: {
              engagementRate: { value: 0.085 },
              totalViews: { value: 12400 },
              totalFollowers: { value: 3200 },
              followerDiff: { value: null, snapshotDays: 1 },
              postsCount: { value: 4 },
              bestPost: { postId: 'p1', platform: 'tiktok', title: 'Top Clip', views: 8900, likes: 710 },
            },
            basicCharts: {
              postsPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 4 }],
              likesPerPlatform: [{ platform: 'tiktok', label: 'TikTok', value: 980 }],
              postsOverTime: { buckets: [{ key: '12-01', label: '12-01', posts: 4 }] },
            },
            engagementOverTime: { buckets: [{ key: '12-01', label: '12-01', er: 0.085, views: 12400 }] },
            heatmap: { cells: [], topSlots: [] },
            followerEvolution: { daysCount: 1, hasTrend: false, dates: ['2026-12-01'], series: [] },
            platformBreakdown: [{ platform: 'tiktok', label: 'TikTok', accountsCount: 1, followersCount: 3200, postsCount: 4, views: 12400, likes: 980, comments: 10, shares: 5, collects: 4, er: 0.085 }],
            topPosts: [{ id: 'p1', itemId: 'p1', handle: '@studio_tt', platform: 'tiktok', platformLabel: 'TikTok', title: 'Top Clip', views: 8900, likes: 710, comments: 10, shares: 5, collects: 4, er: 0.085, publishedAtMs: Date.UTC(2026, 11, 1) }],
            strategy: {
              cadence: [{ bracket: '1-2/wk', avgEr: 0.085 }],
              decay: [{ bucket: '1-3d', postsCount: 4, views: 12400 }],
            },
          },
        }),
      }
    }
    if (url.endsWith('/proxies') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'))
      onProxyUpsert?.(body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, proxy: { id: 'px_new', ...body } }) }
    }
    if (url.endsWith('/profiles') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body || '{}'))
      onProfileUpsert?.(body)
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, profile: { id: 'prof_new', ...body } }) }
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        profiles: [{ id: 'p1', name: 'tt-01', running: false }],
        proxies: [{ id: 'px1', name: 'US-01', kind: 'http', host: '198.51.100.2', port: 8080 }],
        blocklists: [],
        extensions: [],
      }),
    }
  }
}

describe('omnimux-social visual simplification & convergence contracts', () => {
  it('converges header chrome, StatBar strips, card pills, disclosures, and modals across all 5 workspaces', async () => {
    const prevFetch = globalThis.fetch
    let createdProxy = null
    let createdProfile = null
    globalThis.fetch = createMockFetch({
      groups: ['default'],
      analyticsEmptyState: { code: 'partial_reauth', reauthHandles: ['@draft_xhs'] },
      onProxyUpsert: (body) => { createdProxy = body },
      onProfileUpsert: (body) => { createdProfile = body },
    })

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // 1. Header uses icon-only green status dot without visible text when running
      const headerEl = host.querySelector('header')
      const headerDot = host.querySelector('header .omnimux-social-status-dot[data-tone="success"][data-icon-only="true"]')
      assert.ok(headerDot, 'header must render icon-only success status dot when running')
      assert.equal(headerDot.getAttribute('role'), 'status')
      assert.equal(headerDot.getAttribute('aria-label'), zh.statusRunning)
      assert.equal(headerDot.textContent.trim(), '', 'header running status dot must omit visible text label')
      assert.equal(headerEl?.textContent.includes(zh.statusRunning), false, 'header must not show visible statusRunning text')

      // Switch to 账号矩阵 space (default entry is now 内容排期)
      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTab)
      await act(async () => { accountsTab.click() })
      await flushUi()

      // 2. Accounts tab omits summary strip (FilterBar leads directly), hides default-only group dropdown, separates healthy pass vs warn badge
      assert.equal(host.querySelector('.omnimux-social-summary-strip'), null, 'accounts tab must not render summary strip')
      assert.equal(host.querySelector(`[aria-label="${zh.colGroup}"]`), null, 'default-only groups must hide group DropdownSelect')
      const okCard = host.querySelector('[data-account-id="acc_ok"]')
      const warnCard = host.querySelector('[data-account-id="acc_warn"]')
      assert.ok(okCard && warnCard)
      assert.equal(okCard.textContent.includes(zh.consistencyPass), false, 'healthy card must hide redundant pass badge')
      assert.equal(okCard.textContent.includes(zh.probeLogin), false, 'card footer must drop redundant probe button')
      assert.equal(okCard.querySelector('[role="switch"]'), null, 'account card must not render agent toggle switch')
      assert.equal(okCard.textContent.includes(zh.agentUsableOff), false, 'account card must hide Manual Only label')
      assert.equal(okCard.textContent.includes(zh.agentUsableOn), false, 'account card must hide AI Allowed label')
      assert.ok(warnCard.textContent.includes(zh.consistencyWarn), 'non-pass card must still warn')

      // Opening card opens drawer with AI pill switch enabled
      await act(async () => { okCard.click() })
      await flushUi()
      const drawerSwitch = document.querySelector('[data-drawer-agent-toggle="acc_ok"]')
      assert.ok(drawerSwitch, 'inspector drawer must render pill agent switch')
      assert.equal(drawerSwitch.getAttribute('role'), 'switch')
      assert.equal(drawerSwitch.classList.contains('omnimux-social-switch'), true)
      assert.equal(drawerSwitch.getAttribute('aria-checked'), 'true')
      const drawerClose = document.querySelector('[role="dialog"] button[aria-label]')
      await act(async () => { drawerClose?.click() })
      await flushUi()

      // Accounts toolbar moves infrequent checkAllConsistency into overflow menu
      const toolbarInlineAudit = [...host.querySelectorAll('[role="toolbar"] button')].find((b) => b.textContent.includes(zh.checkAllConsistency))
      assert.equal(toolbarInlineAudit, undefined, 'checkAllConsistency must be folded into overflow menu')
      const accMoreBtn = host.querySelector('[data-accounts-more-menu="true"]')
      assert.ok(accMoreBtn)
      await act(async () => { accMoreBtn.click() })
      await flushUi()
      const auditMenuItem = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.includes(zh.checkAllConsistency))
      assert.ok(auditMenuItem, 'checkAllConsistency must be accessible via accounts overflow menu')
      await act(async () => { accMoreBtn.click() })
      await flushUi()

      // Table mode merges platform into Account column
      const tableModeBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.viewTable))
      await act(async () => { tableModeBtn.click() })
      await flushUi()
      const headers = [...host.querySelectorAll('th')].map((th) => th.textContent.trim())
      assert.equal(headers.length, 8, 'merged platform into Account column (8 columns total)')
      assert.equal(headers.includes(zh.colPlatform), false, 'standalone Platform column must be removed')

      // Add Account modal puts Group + Profile into collapsible <details>
      const addAccBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.includes(zh.addAccount))
      await act(async () => { addAccBtn.click() })
      await flushUi()
      assert.ok(document.querySelector('[role="dialog"] details.omnimux-social-disclosure'))
      const cancelModalBtn = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === zh.cancel)
      await act(async () => { cancelModalBtn.click() })
      await flushUi()

      // 3. Publish tab: Records removes summary strip & 0-StatBar and deduplicates single-task badge/preflight; Compose removes preview table bloat
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsSubTab)
      await act(async () => { recordsSubTab.click() })
      await flushUi()
      assert.equal(host.querySelector('.omnimux-social-summary-strip'), null, 'publish records tab must not render summary strip')
      const recCard = [...host.querySelectorAll('[data-publish-record-id]')].find((c) => c.textContent.includes('Single Task Draft'))
      const preflightButtons = [...recCard.querySelectorAll('button')].filter((b) => b.textContent.trim() === zh.pubRunPreflight)
      assert.equal(preflightButtons.length, 1, 'single-task record must not render duplicate header preflight button')

      const composeSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
      await act(async () => { composeSubTab.click() })
      await flushUi()
      // Empty selection opens slide-over account drawer; active TikTok platform shows count 1 while X (0) hides 0
      const drawer = document.querySelector('[data-account-drawer="true"]')
      assert.ok(drawer, 'entering compose with zero accounts opens slide-over selector drawer')
      assert.equal(drawer.querySelector('[data-drawer-platform="tiktok"]').textContent.includes('1'), true)
      assert.equal(drawer.querySelector('[data-drawer-platform="x"]').textContent.includes('0'), false)
      await act(async () => { drawer.querySelector('[data-account-id="acc_ok"] input[type="checkbox"]')?.click() })
      await flushUi()
      await act(async () => { document.querySelector('[data-drawer-confirm-accounts="true"]')?.click() })
      await flushUi()
      // Split workspace renders left accounts rail + right form without bloated preview KV table, and folds advanced publish settings
      assert.ok(host.querySelector('.omnimux-social-pub-accounts-rail [data-rail-account-id="acc_ok"]'))
      assert.ok(host.querySelector('.omnimux-social-pub-form'))
      assert.equal(host.querySelector('.omnimux-social-kv-list'), null)
      const advDetails = host.querySelector('details[data-publish-advanced="true"]')
      assert.ok(advDetails)
      assert.equal(advDetails.open, false, 'advanced publish settings must default collapsed')
      assert.ok(advDetails.textContent.includes(zh.pubAdvancedDefaultSummary))
      const draftActionBtn = advDetails.querySelector('[data-publish-action-option="platform_draft"]')
      await act(async () => { draftActionBtn?.click() })
      await flushUi()
      assert.equal(advDetails.open, true, 'selecting non-default publish option must auto-expand advanced settings')
      assert.ok(advDetails.querySelector('[data-publish-advanced-summary="true"]')?.textContent.includes(zh.pubActionPlatformDraft))
      await act(async () => { advDetails.querySelector('[data-publish-action-option="publish"]')?.click() })
      await flushUi()

      // 4. Analytics tab hides redundant account dropdown when <=1 active account, folds strategy cards into <details>, compacts Day-1 card
      const analyticsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAnalytics))
      await act(async () => { analyticsTab.click() })
      await flushUi()
      assert.ok(host.querySelector(`[aria-label="${zh.anaColAccount}"]`), '2 active accounts across all platforms show account filter')
      const banner = host.querySelector('.omnimux-social-analytics-wrap [role="status"]')
      assert.ok(banner.textContent.includes(zh.anaBannerReauth.replace('{handles}', '@draft_xhs')))
      assert.equal(banner.querySelector('button').textContent.trim(), zh.anaGoAccounts)
      await act(async () => banner.querySelector('button').click())
      assert.ok(host.querySelector('[role="tab"][aria-selected="true"]').textContent.includes(zh.tabAccounts))
      assert.equal(host.querySelector('.omnimux-social-analytics-wrap'), null)
      await act(async () => analyticsTab.click())
      await flushUi()
      const platBtn = host.querySelector(`.omnimux-social-analytics-wrap [aria-label="${zh.anaColPlatform}"]`)
      await act(async () => { platBtn.click() })
      await flushUi()
      const ttMenuItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === 'TikTok')
      assert.ok(ttMenuItem)
      await act(async () => { ttMenuItem.click() })
      await flushUi()
      assert.equal(host.querySelector(`[aria-label="${zh.anaColAccount}"]`), null, 'filtering to platform with 1 active account hides account filter')
      assert.ok(host.querySelector('.omnimux-social-card-compact'), 'Day-1 follower evolution without trend must use compact card')
      assert.ok(host.querySelector('details.omnimux-social-disclosure'), 'secondary strategy panels fold into <details>')

      // 5. Risk Guard sub-tab (under 账号矩阵) eliminates nested outer card wrapping card-grid & folds audit log into <details>
      const accountsTabForRisk = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      await act(async () => { accountsTabForRisk.click() })
      await flushUi()
      const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk))
      await act(async () => { riskTab.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-section > .omnimux-social-card-grid'), 'risk card-grid must NOT be wrapped in another outer .omnimux-social-card')
      assert.ok(host.querySelector('.omnimux-social-card .omnimux-social-card-grid') === null)
      const riskPresetsDisc = host.querySelector('details[data-risk-presets="true"]')
      const riskWarmupDisc = host.querySelector('details[data-risk-warmup-card="true"]')
      assert.ok(riskPresetsDisc && riskPresetsDisc.open === false, 'risk presets disclosure must default collapsed')
      assert.ok(riskWarmupDisc && riskWarmupDisc.open === false, 'idle warmup disclosure must default collapsed')
      const riskKpiStrip = host.querySelector('[data-risk-kpi-strip="true"]')
      assert.equal(riskKpiStrip?.textContent.includes(zh.riskKpiWarn), false, 'zero-count warn KPI must be hidden')
      assert.equal(riskKpiStrip?.textContent.includes(zh.riskKpiHigh), false, 'zero-count high KPI must be hidden')
      assert.equal(riskKpiStrip?.textContent.includes(zh.riskKpiLocked), false, 'zero-count locked KPI must be hidden')
      const healthyRiskCard = host.querySelector('.omnimux-social-section .omnimux-social-card')
      assert.equal(healthyRiskCard?.textContent.includes(zh.riskConsistencyPass), false, 'healthy risk card must hide redundant pass badge')
      assert.equal(healthyRiskCard?.textContent.includes(zh.riskProbeLabel), false, 'healthy risk card must hide idle recovery probe row')
      assert.ok(host.querySelectorAll('details.omnimux-social-disclosure').length >= 3)

      // 6. EnvSettingsDrawer opens modals for adding proxy/profile & folds diagnostics and team sync into <details>
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      const envDrawer = document.body.querySelector('[data-env-settings-drawer="true"]')
      assert.ok(envDrawer)
      const runtimeDisclosures = envDrawer.querySelectorAll('details.omnimux-social-disclosure')
      assert.equal(runtimeDisclosures.length, 2, 'RuntimeEnvTab should fold advanced diagnostics and team sync into 2 disclosures')
      assert.equal(envDrawer.querySelectorAll(`input[placeholder="${zh.proxyHostPlaceholder}"]`).length, 0, 'no permanent inline 5-input proxy row')

      // Trigger Add Proxy modal and verify DropdownSelect + submission
      const addProxyBtn = [...envDrawer.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProxy)
      await act(async () => { addProxyBtn.click() })
      await flushUi()
      const dialog = [...document.querySelectorAll('[role="dialog"]')].filter((d) => d.querySelector(`input[placeholder="${zh.proxyHostPlaceholder}"]`)).at(-1)
      assert.ok(dialog)
      setInputVal(dialog.querySelector(`input[placeholder="${zh.proxyHostPlaceholder}"]`), '198.51.100.44')
      setInputVal(dialog.querySelector(`input[placeholder="${zh.proxyPortPlaceholder}"]`), '9090')
      await flushUi()
      const submitProxyBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProxy)
      await act(async () => { submitProxyBtn.click() })
      await flushUi()
      assert.equal(createdProxy?.host, '198.51.100.44')
      assert.equal(createdProxy?.port, 9090)

      // Trigger Add Profile modal inside EnvSettingsDrawer and submit
      const addProfileBtn = [...envDrawer.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProfile)
      await act(async () => { addProfileBtn.click() })
      await flushUi()
      const profDialog = [...document.querySelectorAll('[role="dialog"]')].filter((d) => d.querySelector(`input[placeholder="${zh.profileNamePlaceholder}"]`)).at(-1)
      assert.ok(profDialog)
      setInputVal(profDialog.querySelector(`input[placeholder="${zh.profileNamePlaceholder}"]`), 'creator-02')
      await flushUi()
      const submitProfBtn = [...profDialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProfile)
      await act(async () => { submitProfBtn.click() })
      await flushUi()
      assert.equal(createdProfile?.name, 'creator-02')

      // Verify copy hygiene & canonical scroll CSS untouched
      for (const val of [...Object.values(zh), ...Object.values(en)]) {
        assert.equal(val.includes('·'), false)
      }
      assert.equal(/\bunlock\b/i.test(en.teamLogin), false)
      assert.ok(STYLES.includes('position: sticky;\n  top: 0;\n  z-index: 20;'))
      assert.ok(STYLES.includes('.omnimux-social-switch[aria-checked="true"]:hover:not(:disabled):not([aria-disabled="true"])'))
      assert.ok(STYLES.includes('.omnimux-social-seg-btn[data-active="true"]:hover:not(:disabled):not([aria-disabled="true"])'))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('resets stale groupFilter when custom groups disappear on reload', async () => {
    const prevFetch = globalThis.fetch
    let phase = 1
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview')) {
        return createMockFetch()('/overview')
      }
      if (url.includes('/accounts')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            groups: phase === 1 ? ['vip', 'default'] : ['default'],
            accounts: [
              { id: 'a1', platform: 'tiktok', handle: '@vip_acc', group: phase === 1 ? 'vip' : 'default', status: 'active', loginState: 'logged_in', consistency: { level: 'pass', score: 100 } },
              { id: 'a2', platform: 'xhs', handle: '@base_acc', group: 'default', status: 'active', loginState: 'logged_in', consistency: { level: 'pass', score: 100 } },
            ],
          }),
        }
      }
      return createMockFetch()(rawUrl)
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTab)
      await act(async () => { accountsTab.click() })
      await flushUi()

      const groupBtn = host.querySelector(`[aria-label="${zh.colGroup}"]`)
      assert.ok(groupBtn, 'custom groups show group DropdownSelect')
      await act(async () => { groupBtn.click() })
      await flushUi()
      const vipItem = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === 'vip')
      assert.ok(vipItem)
      await act(async () => { vipItem.click() })
      await flushUi()
      assert.equal(host.querySelectorAll('[data-account-id]').length, 1, 'filtered to single vip account')

      phase = 2
      assert.equal(host.querySelector('header button[aria-label="刷新"]'), null, 'page header must omit refresh button')
      assert.equal(host.querySelector('header button[aria-label="关闭"]'), null, 'page header must omit close button')
      await act(async () => { root.render(h(SocialStage, { t: tZh, visible: false })) })
      await act(async () => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      assert.equal(host.querySelector(`[aria-label="${zh.colGroup}"]`), null, 'hides group DropdownSelect after custom group removed')
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2, 'stale groupFilter resets to all so default accounts stay visible')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('guards offline startup, filtered empty reset, drawer dirty close, runtime proxy port validation, and publish draft Edit/discard flow', async () => {
    const prevFetch = globalThis.fetch
    let failOverview = true
    const proxyUpserts = []
    const baseFetch = createMockFetch({
      onProxyUpsert: (b) => { proxyUpserts.push(b) },
    })

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.endsWith('/overview') && failOverview) {
        return { ok: false, status: 503, text: async () => JSON.stringify({ error: 'Offline' }) }
      }
      if (url.includes('/proxies') && init.method === 'POST') {
        const body = JSON.parse(String(init.body || '{}'))
        proxyUpserts.push(body)
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, proxy: { id: 'px_new', ...body } }) }
      }
      return baseFetch(rawUrl, init)
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // 1. Offline banner + retry recovery
      assert.ok(host.textContent.includes(zh.serviceOfflineTitle))
      failOverview = false
      const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.overviewRetry)
      assert.ok(retryBtn)
      await act(async () => { retryBtn.click() })
      await flushUi()
      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTab)
      await act(async () => { accountsTab.click() })
      await flushUi()
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2)

      // 2. Chinese platform search + filtered empty state reset
      const searchInput = host.querySelector(`input[placeholder="${zh.searchPlaceholder}"]`)
      assert.ok(searchInput)
      await act(async () => { setInputVal(searchInput, '小红书') })
      await flushUi()
      assert.equal(host.querySelectorAll('[data-account-id]').length, 1)
      assert.ok(host.querySelector('[data-account-id="acc_warn"]'))

      await act(async () => { setInputVal(searchInput, 'no-such-match') })
      await flushUi()
      assert.ok(host.textContent.includes(zh.filteredEmptyTitle))
      const clearFiltersBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.clearFilters)
      assert.ok(clearFiltersBtn)
      await act(async () => { clearFiltersBtn.click() })
      await flushUi()
      assert.equal(host.querySelectorAll('[data-account-id]').length, 2)

      // 3. Drawer dirty-close confirm guard (open via card click)
      const accOkCard = host.querySelector('[data-account-id="acc_ok"]')
      assert.ok(accOkCard)
      assert.equal([...accOkCard.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.inspectAction), undefined)
      await act(async () => { accOkCard.click() })
      await flushUi()
      const displayInput = document.querySelector(`[role="dialog"] input[aria-label="${zh.fieldDisplayName}"]`)
      assert.ok(displayInput)
      await act(async () => { setInputVal(displayInput, 'Changed Name') })
      await flushUi()
      const drawerDialog = document.querySelector('[role="dialog"]')
      const drawerCloseBtn = drawerDialog?.querySelector(`button[aria-label="Close drawer"], button[aria-label="关闭抽屉"], button[aria-label="${zh.close}"]`)
      assert.ok(drawerCloseBtn)
      await act(async () => { drawerCloseBtn.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.drawerUnsavedTitle))
      const discardDrawerBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.drawerDiscardConfirm)
      assert.ok(discardDrawerBtn)
      await act(async () => { discardDrawerBtn.click() })
      await flushUi()

      // 4. Runtime proxy port validation inside EnvSettingsDrawer rejects invalid port before network
      const openEnvBtn = host.querySelector('[data-open-env-settings="true"]')
      assert.ok(openEnvBtn)
      await act(async () => { openEnvBtn.click() })
      await flushUi()
      const envDrawer = document.body.querySelector('[data-env-settings-drawer="true"]')
      assert.ok(envDrawer)
      const openAddProxyBtn = [...envDrawer.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProxy)
      assert.ok(openAddProxyBtn)
      await act(async () => { openAddProxyBtn.click() })
      await flushUi()
      const proxyDialog = [...document.querySelectorAll('[role="dialog"]')].filter((d) => d.querySelector(`input[placeholder="${zh.proxyHostPlaceholder}"]`)).at(-1)
      const hostInput = proxyDialog?.querySelector(`input[placeholder="${zh.proxyHostPlaceholder}"]`)
      const portInput = proxyDialog?.querySelector(`input[placeholder="${zh.proxyPortPlaceholder}"]`)
      assert.ok(proxyDialog && hostInput && portInput)
      await act(async () => {
        setInputVal(hostInput, '203.0.113.10')
        setInputVal(portInput, '99999')
      })
      await flushUi()
      const submitProxyBtn = [...proxyDialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.addProxy)
      await act(async () => { submitProxyBtn.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.proxyPortInvalid))
      assert.equal(proxyUpserts.length, 0)
      const cancelProxyBtn = [...proxyDialog.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelProxyBtn?.click() })
      await flushUi()
      const closeEnvBtn = document.body.querySelector(`[role="dialog"] button[aria-label="${zh.close}"]`)
      if (closeEnvBtn) {
        await act(async () => { closeEnvBtn.click() })
        await flushUi()
      }

      // 5. Publish draft Edit -> Compose + dirty Cancel confirmation guard
      const publishTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { publishTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsSubTab)
      await act(async () => { recordsSubTab.click() })
      await flushUi()
      const editDraftBtn = host.querySelector('[data-pub-edit-record="rec_1"]')
      assert.ok(editDraftBtn)
      await act(async () => { editDraftBtn.click() })
      await flushUi()
      const titleField = host.querySelector('#omx-pub-title')
      assert.equal(titleField?.value, 'Single Task Draft')
      await act(async () => { setInputVal(titleField, 'Modified Draft Headline') })
      await flushUi()
      const cancelComposeBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.cancel)
      await act(async () => { cancelComposeBtn.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes(zh.pubDiscardDraftTitle))
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('renders Analytics loading skeleton/retry and enforces RiskGuard cooldowns, {ok:false} probe error, unlock confirm & warming override default', async () => {
    const prevFetch = globalThis.fetch
    let analyticsTabActive = false
    let analyticsAttempt = 0
    let resolvePendingAnalytics
    const pendingFirstAnalytics = new Promise((r) => { resolvePendingAnalytics = r })
    const overridePayloads = []
    let releaseLockCalls = 0
    const baseFetch = createMockFetch()

    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.includes('/analytics/dashboard')) {
        if (!analyticsTabActive) {
          return baseFetch(rawUrl, init)
        }
        analyticsAttempt += 1
        if (analyticsAttempt === 1) {
          await pendingFirstAnalytics
          return { ok: false, status: 500, text: async () => JSON.stringify({ error: 'SQLite locked' }) }
        }
        return baseFetch(rawUrl, init)
      }
      if (url.includes('/risk/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            accounts: [
              {
                accountId: 'acc_cool',
                handle: '@cooling_tt',
                platform: 'tiktok',
                exitKey: 'ip:198.51.100.9',
                stage: 'cooling',
                retryAfterMs: 134000,
                quota: { writesLastHour: 1, maxWritesPerHour: 3, writesLastDay: 2, maxWritesPerDay: 10 },
                recoveryProbesPassed: 1,
                recoveryProbesRequired: 3,
              },
            ],
            activeBreakers: [{ exitKey: 'ip:198.51.100.9', retryAfterMs: 90000, reason: 'rate_limit' }],
            activeLocks: [{ exitKey: 'ip:198.51.100.9', taskId: 'task_lock_1', ttlMs: 12000 }],
            auditLog: [{ id: 'a1', type: 'circuit_breaker_opened', caller: 'policy', reason: 'rate_limit', at: '2026-12-06T12:00:00Z' }],
            summary: { active: 0, warming: 0, cooling: 1, restricted: 0, openBreakers: 1, activeLocks: 1 },
          }),
        }
      }
      if (url.includes('/risk/probe')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: false, error: 'Checkpoint blocked probe' }) }
      }
      if (url.includes('/risk/clear-lock')) {
        releaseLockCalls += 1
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      if (url.includes('/risk/override')) {
        overridePayloads.push(JSON.parse(String(init.body || '{}')))
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }
      }
      return baseFetch(rawUrl, init)
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // 1. Analytics loading skeleton -> error retry -> success
      analyticsTabActive = true
      const anaTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAnalytics))
      await act(async () => { anaTab.click() })
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-analytics-wrap [role="status"][aria-busy="true"]'))
      assert.ok(host.querySelector('.omnimux-social-skeleton-grid'), 'must render loading skeleton on first Analytics fetch')
      assert.equal(host.textContent.includes(zh.anaDay1Tag), false, 'must NOT fake baseline while loading')

      resolvePendingAnalytics()
      await flushUi()
      assert.ok(host.querySelector('.omnimux-social-analytics-wrap [role="alert"]').textContent.includes(zh.anaErrorTitle))
      assert.equal(host.querySelector('[aria-busy="true"]'), null)
      const retryAnaBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.anaRetry)
      assert.ok(retryAnaBtn)
      await act(async () => { retryAnaBtn.click() })
      await flushUi()
      assert.ok(host.textContent.includes(zh.anaKpiViews))

      // 2. Risk Guard sub-tab (under 账号矩阵) FilterBar alignment, cooldown countdown, HTTP-200 {ok:false} probe error, confirmed lock release, safe override
      const accountsTabForRisk = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      await act(async () => { accountsTabForRisk.click() })
      await flushUi()
      const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk))
      await act(async () => { riskTab.click() })
      await flushUi()

      const riskToolbar = host.querySelector('[role="toolbar"]')
      assert.ok(riskToolbar)
      const searchInBar = riskToolbar.querySelector(`input[placeholder="${zh.riskSearchPlaceholder}"]`)
      const firstFilterBtn = riskToolbar.querySelector('button')
      assert.ok(searchInBar && firstFilterBtn)
      assert.ok(searchInBar.compareDocumentPosition(firstFilterBtn) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING, 'Search must precede filter dropdowns in FilterBar')
      assert.ok(host.textContent.includes('02:14'))

      const coolMenuBtn = host.querySelector('[data-risk-card-menu="acc_cool"]')
      assert.ok(coolMenuBtn)
      await act(async () => { coolMenuBtn.click() })
      await flushUi()
      const probeBtn = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === zh.riskRunProbe)
      assert.ok(probeBtn)
      await act(async () => { probeBtn.click() })
      await flushUi()
      const errToast = host.querySelector('.omnimux-social-toast[data-error="true"]')
      assert.ok(errToast && errToast.textContent.includes('Checkpoint blocked probe'))

      const releaseBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.riskReleaseLock)
      await act(async () => { releaseBtn.click() })
      await flushUi()
      assert.equal(releaseLockCalls, 0, 'releasing lock must require explicit ConfirmModal first')
      assert.ok(document.body.textContent.includes(zh.riskReleaseLockTitle))
      const confirmReleaseBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.riskReleaseLockConfirm)
      await act(async () => { confirmReleaseBtn.click() })
      await flushUi()
      assert.equal(releaseLockCalls, 1)

      await act(async () => { coolMenuBtn.click() })
      await flushUi()
      const overrideBtn = [...document.querySelectorAll('[role="menuitem"]')].find((b) => b.textContent.trim() === zh.riskManualOverride)
      assert.ok(overrideBtn)
      await act(async () => { overrideBtn.click() })
      await flushUi()
      const reasonInput = document.querySelector(`[role="dialog"] input`)
      assert.ok(reasonInput)
      await act(async () => { setInputVal(reasonInput, 'Verified in creator studio') })
      await flushUi()
      const confirmOverrideBtn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.riskOverrideConfirm)
      await act(async () => { confirmOverrideBtn.click() })
      await flushUi()
      assert.equal(overridePayloads[0]?.stage, 'warming')
      assert.equal(overridePayloads[0]?.clearExitBreaker, false)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('renders AccountInspectorDrawer consistency check badges without ReferenceError and closes portaled overlays when SocialStage becomes hidden', async () => {
    const prevFetch = globalThis.fetch
    const accountsWithChecks = [
      {
        id: 'acc_chk',
        platform: 'tiktok',
        handle: '@chk_tt',
        displayName: 'Check Account',
        status: 'active',
        loginState: 'logged_in',
        profileId: 'p1',
        profileName: 'tt-chk',
        agent_usable: true,
        consistency: {
          level: 'warn',
          score: 68,
          checks: [{ id: 'c_tz', level: 'warn', message: 'Timezone offset mismatch check' }],
        },
      },
    ]
    const baseFetch = createMockFetch({ accounts: accountsWithChecks })
    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (url.includes('/risk/overview')) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            accounts: [],
            activeBreakers: [],
            activeLocks: [{ exitKey: 'ip:203.0.113.9', taskId: 'job_keepalive', ttlMs: 15000 }],
            auditLog: [],
            summary: { active: 0, warming: 0, cooling: 0, restricted: 0, openBreakers: 0, activeLocks: 1 },
          }),
        }
      }
      return baseFetch(rawUrl, init)
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      // 1. Open Inspector Drawer via card click inside 账号矩阵 and verify consistency check row renders cleanly with consistencyBadgeVariant
      const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      assert.ok(accountsTab)
      await act(async () => { accountsTab.click() })
      await flushUi()
      const accChkCard = host.querySelector('[data-account-id="acc_chk"]')
      assert.ok(accChkCard)
      await act(async () => { accChkCard.click() })
      await flushUi()
      assert.ok(document.body.textContent.includes('Timezone offset mismatch check'))
      const closeDrawerBtn = document.querySelector('[role="dialog"] button[aria-label="Close drawer"], [role="dialog"] button[aria-label="关闭抽屉"]')
      await act(async () => { closeDrawerBtn?.click() })
      await flushUi()

      // 2. Open portaled modal in PublishHubTab (record details) then hide stage -> must close portaled overlay
      const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
      await act(async () => { pubTab.click() })
      await flushUi()
      const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
      assert.ok(recordsSubTab)
      await act(async () => { recordsSubTab.click() })
      await flushUi()
      const recRow = host.querySelector('[data-publish-record-id="rec_1"]')
      assert.ok(recRow)
      await act(async () => { recRow.click() })
      await flushUi()
      assert.ok(document.querySelector('[role="dialog"]'), 'PublishRecordDrawer should be open before stage hides')
      act(() => { root.render(h(SocialStage, { t: tZh, visible: false })) })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]'), null, 'Publish portaled drawer must close when stageVisible turns false')

      // 3. Re-show stage, open RiskGuardTab unlock ConfirmModal inside 账号矩阵 -> 风控详情, then hide stage -> must close portaled dialog
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()
      const accountsTab2 = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
      await act(async () => { accountsTab2.click() })
      await flushUi()
      const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk))
      await act(async () => { riskTab.click() })
      await flushUi()
      const releaseBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.riskReleaseLock)
      assert.ok(releaseBtn)
      await act(async () => { releaseBtn.click() })
      await flushUi()
      assert.ok(document.querySelector('[role="dialog"]'), 'Risk lock confirm dialog should be open before stage hides')
      act(() => { root.render(h(SocialStage, { t: tZh, visible: false })) })
      await flushUi()
      assert.equal(document.querySelector('[role="dialog"]'), null, 'RiskGuard portaled dialog must close when stageVisible turns false')
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })

  it('keeps overview status badge healthy when /accounts returns 500 and distinguishes server errors from offline errors on /overview', async () => {
    const prevFetch = globalThis.fetch
    let failMode = 'accounts500'
    const baseFetch = createMockFetch()
    globalThis.fetch = async (rawUrl, init = {}) => {
      const url = String(rawUrl)
      if (failMode === 'accounts500' && url.endsWith('/accounts')) {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({
            ok: false,
            error: 'secret-redaction-guard',
            message: 'Refused to emit secret material',
          }),
        }
      }
      if (failMode === 'overview500' && url.endsWith('/overview')) {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({
            ok: false,
            error: 'internal',
            message: 'Ledger JSON corrupted',
          }),
        }
      }
      return baseFetch(rawUrl, init)
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      act(() => { root.render(h(SocialStage, { t: tZh, visible: true })) })
      await flushUi()

      const headerEl = host.querySelector('header')
      const headerDot = host.querySelector('header .omnimux-social-status-dot[data-tone="success"][data-icon-only="true"]')
      assert.ok(headerDot, 'header badge must reflect live runtime even if /accounts fails')
      assert.equal(headerDot.getAttribute('role'), 'status')
      assert.equal(headerDot.getAttribute('aria-label'), zh.statusRunning)
      assert.equal(headerDot.textContent.trim(), '')
      assert.equal(headerEl?.textContent.includes(zh.statusRunning), false)
      assert.equal(host.textContent.includes(zh.statusWaitingInit), false)
      assert.equal(host.textContent.includes(zh.serviceOfflineTitle), false)
      assert.equal(host.textContent.includes(zh.emptyAccountsTitle), false, 'must not render empty accounts CTA when /accounts failed')
      assert.ok(host.textContent.includes('Refused to emit secret material'))

      failMode = 'overview500'
      const refreshBtn = [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === zh.refresh)
      assert.ok(refreshBtn)
      await act(async () => { refreshBtn.click() })
      await flushUi()

      assert.ok(host.textContent.includes(zh.serviceRequestErrorTitle))
      assert.ok(host.textContent.includes('Ledger JSON corrupted'))
      assert.equal(host.textContent.includes(zh.serviceOfflineTitle), false)
    } finally {
      globalThis.fetch = prevFetch
      act(() => { root.unmount() })
      host.remove()
    }
  })
})

it('opens the growth review on a native navigation request and leaves manual page selection in control', async (t) => {
  const previousFetch = globalThis.fetch
  const previousWorkbench = window.__omnimuxWorkbench
  const instanceId = 'social-tab-instance'
  const sessionId = 'social-session'
  const contributors = new Map()
  const overlays = createNativeTabOverlayStore()
  globalThis.fetch = createMockFetch({ accounts: [], records: [] })
  window.__omnimuxWorkbench = {
    getTabOverlay: overlays.get,
    updateTab: overlays.updateTab,
    getActiveSurface: () => ({ instanceId, sessionId, panelOpen: true }),
    registerContextContributor(kind, contribute) {
      contributors.set(kind, contribute)
      return () => contributors.delete(kind)
    },
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  t.after(() => {
    act(() => root.unmount())
    host.remove()
    globalThis.fetch = previousFetch
    window.__omnimuxWorkbench = previousWorkbench
  })
  const render = (revision, socialPageRequestId) => act(async () => {
    overlays.syncFromNavigation(instanceId, { revision, params: { meta: { pageId: 'analytics', socialPageRequestId } } })
    const meta = overlays.get(instanceId).meta
    root.render(h(SocialStage, { t: tZh, visible: true, tab: { id: instanceId, meta }, scope: { sessionId } }))
  })
  const expectPage = (pageId, label) => {
    assert.equal(host.querySelector('.omnimux-social-content')?.dataset.activeTab, pageId)
    assert.ok([...host.querySelectorAll('[role="tab"][aria-selected="true"]')].some(tab => tab.textContent.trim() === label))
    assert.equal(contributors.get('omnimux-social:workbench')?.()?.view?.pageId, pageId)
  }

  await render(1, 'first-review-request')
  await flushUi()
  expectPage('analytics', zh.tabAnalytics)
  assert.ok(host.querySelector('.omnimux-social-analytics-wrap'))

  const schedule = [...host.querySelectorAll('[role="tab"]')].find(tab => tab.textContent.trim() === zh.tabPublish)
  await act(async () => schedule.click())
  await render(1, 'first-review-request')
  expectPage('publish', zh.tabPublish)

  await act(async () => root.render(null))
  await render(1, 'first-review-request')
  await flushUi()
  expectPage('publish', zh.tabPublish)

  await render(2, 'second-review-request')
  await flushUi()
  expectPage('analytics', zh.tabAnalytics)
})

describe('social analytics dashboard lifecycle', () => {
  const { AnalyticsTab } = loadClientModule('./analytics/AnalyticsTab.jsx')

  function mountDashboard(t, props) {
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    t.after(() => {
      act(() => root.unmount())
      host.remove()
    })
    act(() => root.render(h(AnalyticsTab, { t: tZh, ...props })))
    return host
  }

  it('keeps the latest platform after stale success and failure, then resets empty filters', async (t) => {
    const pending = []
    t.mock.method(globalThis, 'fetch', (url) => new Promise((resolve) => pending.push({ url, resolve })))
    const host = mountDashboard(t)
    const filter = host.querySelector(`[aria-label="${zh.anaColPlatform}"]`)
    const choose = async (label) => {
      await act(async () => filter.click())
      const option = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === label)
      await act(async () => option.click())
    }
    await choose('TikTok')
    await choose('YouTube')
    assert.equal(pending.length, 3)
    assert.match(pending[1].url, /platform=tiktok/)
    assert.match(pending[2].url, /platform=youtube/)
    await act(async () => pending[2].resolve(Response.json({ dashboard: { topPosts: [] } })))
    assert.ok(host.textContent.includes(zh.filteredEmptyTitle))
    await act(async () => pending[0].resolve(Response.json({ dashboard: { emptyState: { code: 'no_accounts' } } })))
    await act(async () => pending[1].resolve(Response.json({ message: 'stale' }, { status: 500 })))
    assert.equal(host.querySelector('[role="alert"]'), null)
    assert.ok(host.textContent.includes(zh.filteredEmptyTitle))
    const clear = [...host.querySelectorAll('button')].find((btn) => btn.textContent.trim() === zh.clearFilters)
    await act(async () => clear.click())
    assert.equal(pending.length, 4)
    assert.equal(pending[3].url, pending[0].url)
    await act(async () => pending[3].resolve(Response.json({ dashboard: { emptyState: { code: 'no_data' } } })))
    assert.ok(host.textContent.includes(zh.anaEmptyNoDataTitle))
  })

  async function verifyPendingFilter(t, field, value, expectedParam) {
    const accounts = [{ id: 'yt', platform: 'youtube' }, { id: 'tt', platform: 'tiktok' }]
    const snapshots = [{ accountId: 'yt', platform: 'youtube', date: '2026-12-01', followerCount: 31 }]
    const dashboard = buildAnalyticsDashboard({ accounts, snapshots, now: () => Date.UTC(2026, 11, 2) })
    const next = Promise.withResolvers()
    t.mock.method(globalThis, 'fetch', async (url) =>
      url.includes(expectedParam) ? next.promise : Response.json({ dashboard }))
    const host = mountDashboard(t, { accounts })
    await flushUi()
    const exportButton = () => [...host.querySelectorAll('button')].find((btn) => btn.textContent.trim() === zh.anaExportCsv)
    assert.ok(exportButton())
    await act(async () => host.querySelector(`[aria-label="${field}"]`).click())
    const option = [...host.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.trim() === value)
    await act(async () => option.click())
    assert.equal(Boolean(exportButton()), false)
    await act(async () => next.resolve(Response.json({ message: 'unavailable' }, { status: 503 })))
    assert.ok(host.querySelector('[role="alert"]'))
    assert.equal(Boolean(exportButton()), false)
  }

  it('withholds a previous one-day dashboard while a platform change is pending or failed', (t) =>
    verifyPendingFilter(t, zh.anaColPlatform, 'TikTok', 'platform=tiktok'))
  it('withholds a previous one-day dashboard while a date change is pending or failed', (t) =>
    verifyPendingFilter(t, zh.anaRange30d, zh.anaRange7d, 'timeRange=7d'))

  async function checkFilteredSnapshot(t, followerCount, otherAccount) {
    const accounts = [{ id: 'one', platform: 'youtube', status: 'active' }]
    const snapshots = [{ accountId: 'one', platform: 'youtube', date: '2026-12-01', followerCount }]
    if (otherAccount) {
      accounts[0].followerCount = otherAccount.cached
      accounts.push({ id: 'two', platform: 'youtube', status: otherAccount.status, followerCount: 42 })
      snapshots.push({ accountId: 'two', platform: 'youtube', date: otherAccount.date, followerCount: 42 })
    }
    t.mock.method(globalThis, 'fetch', async (url) => {
      const query = Object.fromEntries(new URL(url, window.location.href).searchParams)
      const dashboard = buildAnalyticsDashboard({ accounts, snapshots, query, now: () => Date.UTC(2026, 11, 2) })
      return Response.json({ dashboard })
    })
    // The account list may predate an archive performed through the Agent tool.
    const visible = otherAccount?.stale ? accounts.map((acc) => ({ ...acc, status: 'active' })) : accounts
    const host = mountDashboard(t, { accounts: visible })
    await flushUi()
    const button = (label) => [...host.querySelectorAll('button')].find((btn) => btn.textContent.trim() === label)
    if (followerCount !== null) {
      assert.ok(button(zh.anaExportCsv))
      assert.equal(host.querySelector('tbody tr').cells[2].textContent, String(followerCount))
    }
    await act(async () => host.querySelector(`[aria-label="${zh.anaColPlatform}"]`).click())
    await act(async () => button('YouTube').click())
    if (followerCount === null) {
      assert.ok(host.textContent.includes(zh.filteredEmptyTitle))
      assert.equal(Boolean(button(zh.anaExportCsv)), false)
    } else {
      t.mock.timers.enable({ apis: ['setTimeout'] })
      await act(async () => setInputVal(host.querySelector('input'), 'missing work'))
      await act(async () => t.mock.timers.tick(300))
      assert.ok(host.textContent.includes(zh.filteredEmptyTitle))
      assert.equal(button(zh.anaExportCsv), undefined)
    }
  }

  it('filters one day of snapshots with 31 followers and no works', (t) => checkFilteredSnapshot(t, 31))
  it('filters one day of snapshots with 0 followers and no works', (t) => checkFilteredSnapshot(t, 0))
  it('filters one day of snapshots with null followers and no works', (t) => checkFilteredSnapshot(t, null))
  it('filters one day of snapshots without substituting cached counts', (t) =>
    checkFilteredSnapshot(t, null, { status: 'active', date: '2026-09-01' }))
  it('filters one day of snapshots without exposing an empty row for archived data', (t) =>
    checkFilteredSnapshot(t, null, { status: 'archived', date: '2026-12-01' }))

  it('filters one day of snapshots when archived samples and active cached counts coexist', (t) =>
    checkFilteredSnapshot(t, null, { status: 'archived', date: '2026-12-01', cached: 31 }))

  it('filters one day of snapshots after another client archives the account that supplied the sample', (t) =>
    checkFilteredSnapshot(t, null, { status: 'archived', date: '2026-12-01', cached: 31, stale: true }))

  it('refreshes the currently selected platform when an earlier sync completes', async (t) => {
    const sync = Promise.withResolvers()
    const reads = []
    const syncTargets = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/analytics/sync')) {
        const body = JSON.parse(init.body)
        syncTargets.push([init.method, body.platform, body.accountId, body.autoClose])
        return sync.promise
      }
      const platform = new URL(url, window.location.href).searchParams.get('platform') || 'all'
      reads.push(platform)
      const topPosts = [{ id: '1', title: platform + ' result ' + reads.length, views: 8 }]
      return Response.json({ dashboard: { topPosts } })
    })
    const host = mountDashboard(t, { accounts: [{ id: 'one', platform: 'youtube', status: 'active' }] })
    await flushUi()
    const button = (text) => [...host.querySelectorAll('button')].find((btn) => btn.textContent.trim() === text)
    await act(async () => button(zh.anaSyncNow).click())
    await act(async () => host.querySelector(`[aria-label="${zh.anaColPlatform}"]`).click())
    await act(async () => button('YouTube').click())
    const title = () => host.querySelector('.omnimux-social-analytics-title-cell').textContent
    assert.equal(title(), 'youtube result 2')
    await act(async () => sync.resolve(Response.json({ syncedCount: 1, failedCount: 0 })))
    assert.equal(title(), 'youtube result 3')
    assert.deepEqual(syncTargets, [['POST', 'all', undefined, 'pool']])
    assert.deepEqual(reads, ['all', 'youtube', 'youtube'])
  })

  it('offers account setup for no accounts and lets sync recover from failure without exporting empty data', async (t) => {
    let code = 'no_accounts'
    let syncs = 0
    const openAccounts = t.mock.fn()
    const notify = t.mock.fn()
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      if (url.endsWith('/analytics/sync')) {
        assert.equal(init.method, 'POST')
        syncs += 1
        if (syncs === 1) return Response.json({ message: 'sync unavailable' }, { status: 503 })
        return Response.json({ syncedCount: 1, failedCount: 1 })
      }
      return Response.json({ dashboard: { emptyState: { code } } })
    })
    const host = mountDashboard(t, { onOpenAccounts: openAccounts, notify, accounts: [{ id: 'a', status: 'active' }] })
    await flushUi()
    const button = (name) => [...host.querySelectorAll('button')].find((btn) => btn.textContent.trim() === name)
    assert.ok(host.textContent.includes(zh.anaEmptyNoAccountsTitle))
    assert.equal(button(zh.anaExportCsv), undefined)
    await act(async () => button(zh.anaGoAccounts).click())
    assert.equal(openAccounts.mock.callCount(), 1)

    code = 'no_data'
    await act(async () => host.querySelector(`[aria-label="${zh.anaRange30d}"]`).click())
    await act(async () => button(zh.anaRange7d).click())
    assert.ok(host.textContent.includes(zh.anaEmptyNoDataTitle))
    assert.equal(button(zh.anaExportCsv), undefined)
    await act(async () => button(zh.anaSyncNow).click())
    assert.match(host.querySelector('[role="alert"]').textContent, /sync unavailable/)
    assert.deepEqual(notify.mock.calls[0].arguments, ['sync unavailable', true])
    assert.equal(button(zh.anaSyncNow).disabled, false)
    await act(async () => button(zh.anaSyncNow).click())
    assert.equal(syncs, 2)
    assert.ok(host.querySelector('[role="alert"]').textContent.includes(zh.anaSyncPartialFail.replace('{ok}', '1').replace('{fail}', '1')))
  })
})
