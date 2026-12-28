import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { after, afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { getPlatformIconSpec } from 'dsh-ui-kit/social-platforms'
import {
  PlatformBadge,
  resolvePlatformBadgeGlyphSize,
  resolvePlatformBadgeStyle,
  SOCIAL_PLATFORMS,
} from './platforms.js'
import { zh } from './locales.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
for (const key of [
  'window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
  'Element', 'Node', 'navigator', 'Event', 'KeyboardEvent', 'MouseEvent', 'File', 'Blob', 'getComputedStyle',
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] })
}
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

const h = React.createElement
const basePrimitives = {
  __esModule: true,
  Tooltip: ({ children }) => children || null,
  Input: (props) => h('input', props),
  Modal: ({ open, title, description, children, footer }) => (open
    ? h('div', { role: 'dialog', 'aria-label': title || '' }, title, description, children, footer)
    : null),
  Menu: ({ open, items = [], onSelect, anchor, children }) => h(
    'div',
    null,
    anchor,
    children,
    open ? h(
      'div',
      { role: 'menu' },
      items.map((entry, idx) => {
        if (!entry || entry.type === 'separator' || entry.type === 'label') return null
        return h(
          'button',
          {
            key: entry.id || idx,
            type: 'button',
            role: 'menuitem',
            onClick: () => onSelect?.(entry.id),
          },
          entry.icon || null,
          entry.label,
        )
      }),
    ) : null,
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

const CANONICAL_PLATFORMS = [
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'facebook',
  'douyin',
  'xhs',
  'kuaishou',
  'wechat-channels',
  'bilibili',
]

const SAMPLE_ACCOUNTS = [
  ...CANONICAL_PLATFORMS.map((platform, idx) => ({
    id: `acc_${platform.replace(/[^a-z0-9]/g, '_')}`,
    platform,
    handle: `@${platform}_user_${idx + 1}`,
    displayName: `${platform} Demo`,
    group: 'default',
    status: 'active',
    loginState: 'logged_in',
    profileId: `prof_${idx + 1}`,
    profileName: `${platform}-env-${idx + 1}`,
    profilePersona: 'macos_15',
    proxyId: null,
    proxyLabel: null,
    proxyKind: null,
    agent_usable: true,
    consistency: { level: 'pass', score: 100, checks: [] },
  })),
  {
    id: 'acc_threads_fallback',
    platform: 'threads',
    handle: '@threads_demo',
    displayName: 'Threads Fallback',
    group: 'default',
    status: 'active',
    loginState: 'needs_login',
    profileId: 'prof_threads',
    profileName: 'threads-env',
    profilePersona: 'macos_15',
    proxyId: null,
    proxyLabel: null,
    proxyKind: null,
    agent_usable: false,
    consistency: { level: 'pass', score: 100, checks: [] },
  },
]

const SAMPLE_RECORDS = [
  {
    id: 'rec_tt',
    platform: 'tiktok',
    title: 'TikTok Post',
    caption: 'TikTok caption',
    status: 'published',
    visibility: 'public',
    mode: 'video',
    updatedAt: '2026-12-12T10:00:00.000Z',
    media: [],
    tasks: [{ id: 't_tt', accountId: 'acc_tiktok', handle: '@tiktok_user_1', platform: 'tiktok', status: 'published', exitKey: 'direct' }],
  },
  {
    id: 'rec_dy',
    platform: 'douyin',
    title: 'Douyin Post',
    caption: 'Douyin caption',
    status: 'draft',
    visibility: 'public',
    mode: 'video',
    updatedAt: '2026-12-12T09:00:00.000Z',
    media: [],
    tasks: [{ id: 't_dy', accountId: 'acc_douyin', handle: '@douyin_user_6', platform: 'douyin', status: 'draft', exitKey: 'direct' }],
  },
  {
    id: 'rec_xhs',
    platform: 'xhs',
    title: 'XHS Post',
    caption: 'XHS caption',
    status: 'awaiting_confirm',
    visibility: 'public',
    mode: 'image',
    updatedAt: '2026-12-12T08:00:00.000Z',
    media: [],
    tasks: [{ id: 't_xhs', accountId: 'acc_xhs', handle: '@xhs_user_7', platform: 'xhs', status: 'awaiting_confirm', exitKey: 'direct' }],
  },
  {
    id: 'rec_wc',
    platform: 'wechat-channels',
    title: 'WeChat Channels Post',
    caption: 'WeChat caption',
    status: 'failed',
    visibility: 'public',
    mode: 'video',
    updatedAt: '2026-12-12T07:00:00.000Z',
    media: [],
    tasks: [{ id: 't_wc', accountId: 'acc_wechat_channels', handle: '@wechat-channels_user_9', platform: 'wechat-channels', status: 'failed', exitKey: 'direct' }],
  },
]

async function flushUi() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolveFn) => setTimeout(resolveFn, 0))
    })
  }
}

describe('Multi-platform account icon badges end-to-end across dsh-ui-kit SSOT and SocialStage', () => {
  const originalFetch = globalThis.fetch
  const cleanups = []

  afterEach(async () => {
    globalThis.fetch = originalFetch
    while (cleanups.length > 0) {
      await cleanups.pop()()
    }
  })

  it('maintains SSOT parity, distinct TikTok/Douyin brand badges, unknown fallback, and circular glyph scaling', () => {
    assert.deepEqual(SOCIAL_PLATFORMS.map((p) => p.id), CANONICAL_PLATFORMS)

    const tt = resolvePlatformBadgeStyle('tiktok')
    const dy = resolvePlatformBadgeStyle('douyin')
    const ig = resolvePlatformBadgeStyle('instagram')
    const xSpec = resolvePlatformBadgeStyle('x')
    const unk = resolvePlatformBadgeStyle('threads')
    const proto = resolvePlatformBadgeStyle('toString')

    assert.equal(tt.badgeId, 'tiktok')
    assert.equal(tt.surface, 'light')
    assert.equal(tt.style['--stage-social-plat-bg'], '#FFFFFF')

    assert.equal(dy.badgeId, 'douyin')
    assert.equal(dy.surface, 'dark')
    assert.equal(dy.style['--stage-social-plat-bg'], '#161823')

    assert.equal(xSpec.badgeId, 'x')
    assert.equal(xSpec.surface, 'dark')
    assert.equal(xSpec.style['--stage-social-plat-bg'], '#0F1419')

    assert.match(ig.style['--stage-social-plat-bg'], /^radial-gradient\(/)

    assert.equal(unk.badgeId, 'unknown')
    assert.equal(unk.surface, 'neutral')
    assert.equal(unk.style, undefined)
    assert.equal(proto.badgeId, 'unknown')
    assert.equal(proto.style, undefined)

    assert.equal(resolvePlatformBadgeGlyphSize(getPlatformIconSpec('xhs'), 16, 'circle'), 12)
    assert.equal(resolvePlatformBadgeGlyphSize(getPlatformIconSpec('x'), 16, 'circle'), 8)
    assert.equal(resolvePlatformBadgeGlyphSize(getPlatformIconSpec('xhs'), 24, 'circle'), 18)

    // Verify built client bundle contains the compiled SSOT icon spec & badge selectors
    const builtClientJs = readFileSync(resolve(here, '../../lib/client.stage.js'), 'utf8')
    assert.match(builtClientJs, /omnimux-social-plat-badge/)
    assert.match(builtClientJs, /data-platform-surface/)
    assert.match(builtClientJs, /#FA9D3B/)
    assert.match(builtClientJs, /#161823/)
  })

  it('renders crisp platform badges across Cards, Table + DropdownSelect, Inspector Drawer, Publish Records/Drawer, Risk, and Analytics without SVG title text leak', async () => {
    globalThis.fetch = async (rawUrl) => {
      const url = String(rawUrl || '')
      const okJson = (obj) => ({ ok: true, status: 200, text: async () => JSON.stringify(obj) })
      if (url.includes('/risk/overview')) {
        return okJson({
          ok: true,
          summary: { active: 10, cooling: 0, restricted: 0, openBreakers: 0 },
          activeBreakers: [],
          activeLocks: [],
          auditLog: [],
          accounts: SAMPLE_ACCOUNTS.map((a) => ({
            accountId: a.id,
            platform: a.platform,
            handle: a.handle,
            stage: 'active',
            exitKey: 'direct',
            quota: { writesLastHour: 0, maxWritesPerHour: 10, writesLastDay: 0, maxWritesPerDay: 50 },
          })),
        })
      }
      if (url.endsWith('/overview')) {
        return okJson({
          driver: 'pibrowse',
          platform: { targetKey: 'darwin-arm64', prebuiltSupported: true },
          config: { autoStartSidecar: true },
          agent: { installed: true, source: 'managed' },
          core: { installed: true, source: 'managed' },
          sidecar: { running: true, state: 'running' },
          mcp: { registered: true, liveToolsCount: 19, expectedToolsCount: 19 },
          accountStats: { accountsTotal: SAMPLE_ACCOUNTS.length, loggedInAccounts: 10, agentUsableAccounts: 10, highRiskAccounts: 0, warnAccounts: 0 },
        })
      }
      if (url.includes('/accounts')) return okJson({ ok: true, groups: ['default'], accounts: SAMPLE_ACCOUNTS })
      if (url.includes('/publish/records')) return okJson({ ok: true, records: SAMPLE_RECORDS })
      if (url.includes('/analytics/dashboard')) {
        return okJson({
          ok: true,
          dashboard: {
            meta: { timeRange: '30d', platform: 'all', accountId: 'all' },
            syncStatus: { lastSyncedAt: '2026-12-12T10:00:00.000Z' },
            emptyState: null,
            kpi: {
              engagementRate: { value: 0.08 },
              totalViews: { value: 50000 },
              totalFollowers: { value: 12000 },
              followerDiff: { value: null, snapshotDays: 1 },
              postsCount: { value: 10 },
              bestPost: { postId: 'p_1', platform: 'tiktok', title: 'Clip 1', views: 9000, likes: 800 },
            },
            basicCharts: {
              postsPerPlatform: CANONICAL_PLATFORMS.map((p) => ({ platform: p, label: p, value: 2 })),
              likesPerPlatform: CANONICAL_PLATFORMS.map((p) => ({ platform: p, label: p, value: 500 })),
              postsOverTime: { buckets: [{ key: '12-12', label: '12-12', posts: 10 }] },
            },
            engagementOverTime: { buckets: [{ key: '12-12', label: '12-12', er: 0.08, views: 50000 }] },
            heatmap: { cells: [], topSlots: [] },
            followerEvolution: { daysCount: 1, hasTrend: false, dates: ['2026-12-12'], series: [] },
            platformBreakdown: CANONICAL_PLATFORMS.map((p) => ({
              platform: p,
              label: p,
              accountsCount: 1,
              followersCount: 1000,
              postsCount: 2,
              views: 5000,
              likes: 400,
              comments: 10,
              shares: 5,
              collects: 5,
              er: 0.08,
            })),
            topPosts: CANONICAL_PLATFORMS.map((p) => ({
              id: `post_${p}`,
              itemId: `post_${p}`,
              handle: `@${p}_user_1`,
              platform: p,
              platformLabel: p,
              title: `${p} Top Post`,
              views: 5000,
              likes: 400,
              comments: 10,
              shares: 5,
              collects: 5,
              er: 0.08,
              publishedAtMs: Date.UTC(2026, 11, 12),
            })),
            strategy: { cadence: [{ bracket: '1-2/wk', avgEr: 0.08 }] },
          },
        })
      }
      return okJson({ ok: true, profiles: [], proxies: [], records: [] })
    }

    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    cleanups.push(async () => {
      await act(async () => { root.unmount() })
      host.remove()
    })

    await act(async () => {
      root.render(h(SocialStage, { t: tZh, visible: true }))
    })
    await flushUi()

    // Switch to 账号矩阵 space (default entry is now 内容排期)
    const accountsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
    assert.ok(accountsTab)
    await act(async () => { accountsTab.click() })
    await flushUi()

    // 1. Account cards cover all 10 platforms + unknown fallback without <svg><title> or redundant card header text
    const cards = [...host.querySelectorAll('.omnimux-social-acc-card')]
    assert.equal(cards.length, 11)
    assert.equal(host.querySelectorAll('svg title').length, 0)
    assert.equal(host.querySelectorAll('.omnimux-social-acc-card .omnimux-social-acc-identity .omnimux-social-muted-tag').length, 0)

    const cardLeadGlyphs = [...host.querySelectorAll('.omnimux-social-acc-card .omnimux-social-acc-lead-glyph[role="img"]')]
    assert.equal(cardLeadGlyphs.length, 11)
    const wcLeadGlyph = host.querySelector('.omnimux-social-acc-card[data-account-id="acc_wechat_channels"] .omnimux-social-acc-lead-glyph')
    const ttLeadGlyph = host.querySelector('.omnimux-social-acc-card[data-account-id="acc_tiktok"] .omnimux-social-acc-lead-glyph')
    const dyLeadGlyph = host.querySelector('.omnimux-social-acc-card[data-account-id="acc_douyin"] .omnimux-social-acc-lead-glyph')
    const xhsLeadGlyph = host.querySelector('.omnimux-social-acc-card[data-account-id="acc_xhs"] .omnimux-social-acc-lead-glyph')
    assert.equal(ttLeadGlyph.getAttribute('aria-label'), 'TikTok')
    assert.equal(ttLeadGlyph.getAttribute('title'), 'TikTok')
    assert.equal(wcLeadGlyph.getAttribute('aria-label'), '视频号')
    assert.equal(wcLeadGlyph.getAttribute('title'), '视频号')
    assert.equal(dyLeadGlyph.getAttribute('aria-label'), '抖音')
    assert.equal(dyLeadGlyph.getAttribute('title'), '抖音')
    assert.equal(xhsLeadGlyph.getAttribute('aria-label'), '小红书')
    assert.equal(xhsLeadGlyph.getAttribute('title'), '小红书')

    const cardBadges = [...host.querySelectorAll('.omnimux-social-acc-card .omnimux-social-plat-badge')]
    assert.deepEqual(
      cardBadges.map((el) => el.getAttribute('data-platform-badge')),
      [...CANONICAL_PLATFORMS, 'unknown'],
    )
    assert.equal(host.querySelector('.omnimux-social-acc-card [data-platform-badge="tiktok"]').getAttribute('data-platform-surface'), 'light')
    assert.equal(host.querySelector('.omnimux-social-acc-card [data-platform-badge="douyin"]').getAttribute('data-platform-surface'), 'dark')
    assert.equal(host.querySelector('.omnimux-social-acc-card [data-platform-badge="unknown"]').style.getPropertyValue('--stage-social-plat-bg'), '')

    // 2. Switch to Table view + open Platform DropdownSelect
    const tableBtn = [...host.querySelectorAll('.omnimux-social-seg-btn')].find((b) => b.textContent.includes(zh.viewTable))
    await act(async () => { tableBtn.click() })
    await flushUi()

    const tableBadges = [...host.querySelectorAll('.omnimux-social-table-wrap .omnimux-social-plat-badge')]
    assert.equal(tableBadges.length, 11)

    const platformFilterTrigger = host.querySelector(`button[aria-label="${zh.colPlatform}"]`)
    await act(async () => { platformFilterTrigger.click() })
    await flushUi()
    const menuBadges = [...host.querySelectorAll('[role="menu"] .omnimux-social-plat-badge')]
    assert.deepEqual(
      menuBadges.map((el) => el.getAttribute('data-platform-badge')),
      CANONICAL_PLATFORMS,
    )
    // Close dropdown and open AccountInspectorDrawer for wechat-channels
    await act(async () => { platformFilterTrigger.click() })
    const wcButton = [...host.querySelectorAll('.omnimux-social-table-acc-cell button')].find((b) => b.textContent.includes('@wechat-channels_user_9'))
    await act(async () => { wcButton.click() })
    await flushUi()
    const inspectorBadge = document.body.querySelector('[role="dialog"] [data-platform-badge="wechat-channels"]')
    assert.equal(inspectorBadge.getAttribute('data-platform-badge'), 'wechat-channels')
    const inspectorClose = document.body.querySelector('[role="dialog"] button[aria-label]')
    if (inspectorClose) await act(async () => { inspectorClose.click() })
    await flushUi()

    // 3. Publish tab -> Records & Account Selector Drawer
    const pubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabPublish))
    await act(async () => { pubTab.click() })
    await flushUi()
    const recordsSubTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabRecords))
    if (recordsSubTab) {
      await act(async () => { recordsSubTab.click() })
      await flushUi()
    }
    const recordBadges = [...host.querySelectorAll('[data-platform-badge]')]
      .map((el) => el.getAttribute('data-platform-badge'))
      .filter((id) => ['tiktok', 'douyin', 'xhs', 'wechat-channels'].includes(id))
    assert.equal(recordBadges.includes('tiktok'), true)
    assert.equal(recordBadges.includes('wechat-channels'), true)

    const composeTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.pubSubTabCompose))
    await act(async () => { composeTab.click() })
    await flushUi()

    const xhsRailSvg = document.body.querySelector('.omnimux-social-acc-drawer-plat-icon[data-platform-badge="xhs"] svg')
    assert.equal(xhsRailSvg.getAttribute('width'), '18')
    const xCornerSvg = document.body.querySelector('.omnimux-social-account-plat-badge[data-platform-badge="x"] svg')
    const xhsCornerSvg = document.body.querySelector('.omnimux-social-account-plat-badge[data-platform-badge="xhs"] svg')
    const unknownCornerBadge = document.body.querySelector('.omnimux-social-account-plat-badge[data-platform-badge="unknown"]')
    assert.equal(xCornerSvg.getAttribute('width'), '8')
    assert.equal(xhsCornerSvg.getAttribute('width'), '12')
    assert.equal(unknownCornerBadge.style.getPropertyValue('--stage-social-plat-bg'), '')

    // Confirm account selection to inspect PublishAccountPicker rail
    const firstCheck = document.body.querySelector('.omnimux-social-account-check input[type="checkbox"]')
    await act(async () => { firstCheck.click() })
    const confirmBtn = document.body.querySelector('[data-drawer-confirm-accounts="true"]')
    await act(async () => { confirmBtn.click() })
    await flushUi()
    const railBadges = [...host.querySelectorAll('.omnimux-social-pub-accounts-rail .omnimux-social-account-plat-badge')]
    assert.equal(railBadges.length, 1)

    // 4. Risk Guard (inside 账号矩阵 -> 风控详情) & Analytics tabs
    const accountsTabForRisk = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAccounts))
    await act(async () => { accountsTabForRisk.click() })
    await flushUi()
    const riskTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.accountsSubRisk))
    await act(async () => { riskTab.click() })
    await flushUi()
    const riskBadgeIds = [...host.querySelectorAll('.omnimux-social-risk-wrap .omnimux-social-plat-badge, .omnimux-social-content .omnimux-social-plat-badge')]
      .map((el) => el.getAttribute('data-platform-badge'))
    assert.equal(riskBadgeIds.length >= 11, true)
    for (const expectedId of ['tiktok', 'douyin', 'xhs', 'wechat-channels', 'unknown']) {
      assert.equal(riskBadgeIds.includes(expectedId), true)
    }

    const analyticsTab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent.includes(zh.tabAnalytics))
    await act(async () => { analyticsTab.click() })
    await flushUi()
    const analyticsBadges = [...host.querySelectorAll('.omnimux-social-analytics-wrap .omnimux-social-plat-badge')]
    assert.equal(analyticsBadges.length >= 10, true)
    assert.equal(host.querySelectorAll('.omnimux-social-plat-badge svg title').length, 0)
  })
})
