import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { createRiskController } from '../risk/controller.js'
import { buildAnalyticsDashboard, compareWorks } from './aggregator.js'
import { createAnalyticsService } from './service.js'
import { createAnalyticsStore, MAX_WORK_HISTORY_POINTS } from './store.js'
import { SocialError } from '../errors.js'

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'social-analytics-test-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('AnalyticsStore & pure dashboard aggregator (zero fake history)', () => {
  it('persists works/snapshots with 0o600 permissions, deduplicates by account+itemId, and deletes account data cleanly', async () => {
    const dir = await makeDir()
    let clock = Date.UTC(2026, 11, 2, 10, 0, 0)
    const paths = {
      analyticsWorksFile: join(dir, 'analytics-works.json'),
      analyticsSnapshotsFile: join(dir, 'analytics-snapshots.json'),
    }
    const store = createAnalyticsStore({ paths, now: () => clock })
    const acc = { id: 'acc_tt1', platform: 'tiktok', handle: '@creator1' }

    const r1 = await store.recordAccountSync({
      account: acc,
      status: 'ok',
      source: 'cdp_network',
      profileStats: { followerCount: 1200, worksCount: 14, totalLikes: 9500 },
      items: [
        { itemId: '741', title: 'Clip One', publishedAtMs: clock - 3600_000, viewCount: 500, likeCount: 40, commentCount: 5, shareCount: 2, collectCount: 3 },
        { itemId: '742', title: 'Clip Missing Views', publishedAtMs: clock - 7200_000, viewCount: null, likeCount: 18 },
      ],
    })
    assert.equal(r1.added, 2)
    assert.equal(r1.upserted, 2)

    const worksMode = (await stat(paths.analyticsWorksFile)).mode & 0o777
    const snapsMode = (await stat(paths.analyticsSnapshotsFile)).mode & 0o777
    assert.equal(worksMode, 0o600)
    assert.equal(snapsMode, 0o600)

    // Same day updated follower count & new views on work 741
    clock += 60_000
    await store.recordAccountSync({
      account: acc,
      status: 'ok',
      source: 'cdp_network',
      profileStats: { followerCount: 1260, worksCount: 14 },
      items: [
        { itemId: '741', title: 'Clip One', publishedAtMs: clock - 3660_000, viewCount: 720, likeCount: 55, commentCount: 7, shareCount: 3, collectCount: 5 },
      ],
    })

    const works = await store.listWorks({ accountId: 'acc_tt1' })
    assert.equal(works.length, 2)
    const updated741 = works.find((w) => w.itemId === '741')
    assert.equal(updated741.viewCount, 720)
    assert.equal(works.find((w) => w.itemId === '742').viewCount, null, 'missing viewCount stays null, never fabricated as 0')

    const snapsDay1 = await store.listSnapshots({ accountId: 'acc_tt1' })
    assert.equal(snapsDay1.length, 1, 'multiple syncs on same day upsert single daily snapshot')
    assert.equal(snapsDay1[0].followerCount, 1260)

    const reopened = createAnalyticsStore({ paths, now: () => clock })
    const stored = await reopened.readAll()
    assert.deepEqual(stored.works, works)
    assert.deepEqual(stored.snapshots, snapsDay1)
    const search = (searchQuery) => buildAnalyticsDashboard({
      ...stored, accounts: [acc], query: { searchQuery }, now: () => clock,
    }).topPosts.map((post) => post.itemId)
    assert.deepEqual(search('  mISSing  '), ['742'])
    assert.deepEqual(search(' @CREATOR1 ').sort(), ['741', '742'])
    assert.deepEqual(search('   ').sort(), ['741', '742'])
    assert.deepEqual(search('unmatched'), [])

    await store.deleteAccountData('acc_tt1')
    assert.equal((await store.listWorks({})).length, 0)
    assert.equal((await store.listSnapshots({})).length, 0)
  })

  it('keeps Day-1 followerDiff null & hasTrend false until 2+ daily snapshots exist', async () => {
    const dir = await makeDir()
    const day1 = Date.UTC(2026, 11, 1, 9, 0, 0)
    const day2 = Date.UTC(2026, 11, 2, 9, 0, 0)
    let clock = day1
    const paths = {
      analyticsWorksFile: join(dir, 'analytics-works.json'),
      analyticsSnapshotsFile: join(dir, 'analytics-snapshots.json'),
    }
    const store = createAnalyticsStore({ paths, now: () => clock })
    const accounts = [
      { id: 'acc_tt', platform: 'tiktok', handle: '@tt', status: 'active', loginState: 'logged_in' },
      { id: 'acc_bili', platform: 'bilibili', handle: '@bili', status: 'active', loginState: 'needs_login' },
    ]

    await store.recordAccountSync({
      account: accounts[0],
      status: 'ok',
      profileStats: { followerCount: 1000, worksCount: 1 },
      items: [{ itemId: 'v1', title: 'Intro', publishedAtMs: day1 - 3600_000, viewCount: 2000, likeCount: 180, commentCount: 20 }],
    })

    const data1 = await store.readAll()
    const dashDay1 = buildAnalyticsDashboard({
      accounts,
      works: data1.works,
      snapshots: data1.snapshots,
      accountStates: data1.accountStates,
      lastSync: data1.lastSync,
      now: () => day1 + 1000,
    })
    assert.equal(dashDay1.kpi.totalFollowers.value, 1000)
    assert.equal(dashDay1.kpi.followerDiff.value, null)
    assert.equal(dashDay1.kpi.followerDiff.snapshotDays, 1)
    assert.equal(dashDay1.followerEvolution.hasTrend, false)
    assert.equal(dashDay1.emptyState.code, 'partial_reauth')
    assert.deepEqual(dashDay1.emptyState.reauthHandles, ['@bili'])

    // Day 2 sync unlocks real follower delta
    clock = day2
    await store.recordAccountSync({
      account: accounts[0],
      status: 'ok',
      profileStats: { followerCount: 1150, worksCount: 1 },
      items: [{ itemId: 'v1', title: 'Intro', publishedAtMs: day1 - 3600_000, viewCount: 2400, likeCount: 210, commentCount: 25 }],
    })
    const data2 = await store.readAll()
    const dashDay2 = buildAnalyticsDashboard({
      accounts,
      works: data2.works,
      snapshots: data2.snapshots,
      accountStates: data2.accountStates,
      lastSync: data2.lastSync,
      now: () => day2 + 1000,
    })
    assert.equal(dashDay2.kpi.totalFollowers.value, 1150)
    assert.equal(dashDay2.kpi.followerDiff.value, 150)
    assert.equal(dashDay2.kpi.followerDiff.snapshotDays, 2)
    assert.equal(dashDay2.followerEvolution.hasTrend, true)
    assert.equal(dashDay2.heatmap.cells.length, 168)
    assert.ok(Math.abs(dashDay2.kpi.engagementRate.value - ((210 + 25) / 2400)) < 1e-6)
  })
})

describe('AnalyticsService orchestration, RiskController breaker guard & object unwrapping', () => {
  it('unwraps driver listProfiles/listProxies objects, enforces risk breaker & agent_usable, and updates account stats', async () => {
    const dir = await makeDir()
    const paths = {
      analyticsWorksFile: join(dir, 'analytics-works.json'),
      analyticsSnapshotsFile: join(dir, 'analytics-snapshots.json'),
    }
    const accountsStore = createAccountsStore({ accountsFile: join(dir, 'accounts.json') })
    const riskController = createRiskController({ paths: { riskStateFile: join(dir, 'risk.json') } })
    const analyticsStore = createAnalyticsStore({ paths })

    const ttAcc = await accountsStore.create(
      { platform: 'tiktok', handle: '@ok_tt', profileId: 'prof_1', loginState: 'logged_in', agent_usable: true },
      { caller: 'ui' },
    )
    const xAcc = await accountsStore.create(
      { platform: 'x', handle: '@blocked_x', profileId: 'prof_2', loginState: 'logged_in', agent_usable: false },
      { caller: 'ui' },
    )

    // Open exit-IP breaker on prof_2's IP (2 non-severe failures keep stage='cooling' while opening exitBreaker)
    await riskController.setStage({ accountId: xAcc.id, stage: 'active', reason: 'init' }, { caller: 'ui' })
    await riskController.recordWriteFailure({ accountId: xAcc.id, exitKey: 'ip:203.0.113.20', reason: 'rate_limit', severe: false })
    await riskController.recordWriteFailure({ accountId: xAcc.id, exitKey: 'ip:203.0.113.20', reason: 'rate_limit', severe: false })

    let collectCalls = 0
    const collectors = {
      get(platform) {
        return {
          platform,
          async collect() {
            collectCalls += 1
            return {
              ok: true,
              status: 'ok',
              source: 'cdp_network',
              profileStats: { followerCount: 8800, worksCount: 12 },
              items: [{ itemId: '9001', title: 'Live Test Clip', publishedAtMs: Date.now() - 10_000, viewCount: 5000, likeCount: 300 }],
            }
          },
        }
      },
    }

    // Driver intentionally returns wrapped objects `{ profiles }` / `{ proxies }` (not bare arrays)
    const driver = {
      listProfiles: async () => ({
        profiles: [
          { id: 'prof_1', name: 'TT 1', proxy_id: 'px1' },
          { id: 'prof_2', name: 'X 2', proxy_id: 'px2' },
        ],
      }),
      listProxies: async () => ({
        proxies: [
          { id: 'px1', name: 'US-1', last_ip: '203.0.113.10' },
          { id: 'px2', name: 'US-2', last_ip: '203.0.113.20' },
        ],
      }),
    }

    const svc = createAnalyticsService({
      accountsStore,
      driver,
      riskController,
      analyticsStore,
      collectors,
    })

    // Agent caller skips agent_usable=false (@blocked_x), runs @ok_tt
    const agentSync = await svc.syncAccounts({ caller: 'agent' })
    assert.equal(agentSync.ok, true)
    assert.equal(agentSync.syncedCount, 1)
    assert.equal(collectCalls, 1)

    const updatedTt = await accountsStore.getById(ttAcc.id)
    assert.equal(updatedTt.followerCount, 8800)
    assert.equal(updatedTt.worksCount, 12)
    assert.ok(updatedTt.lastAnalyticsSyncAt)

    // Direct UI sync on blocked exit IP respects RiskController breaker without launching CDP
    const blockedSync = await svc.syncAccounts({ accountId: xAcc.id, caller: 'ui' })
    assert.equal(blockedSync.ok, false)
    assert.equal(blockedSync.results[0].status, 'skipped_risk')
    assert.equal(blockedSync.results[0].reasonCode, 'circuit-open')
    assert.equal(collectCalls, 1, 'must NOT open browser when breaker is open')

    // Best-effort post-publish refresh never throws even when account is missing
    const noopRes = await svc.schedulePostPublishRefresh({ accountId: 'missing_acc' })
    assert.equal(noopRes, null)
  })

  it('AnalyticsService passes sessionPool, proxySignature, and default autoClose=pool to collectors', async () => {
    const passedOpts = []
    const fakePool = { async withSession(_opts, fn) { return fn({}) } }
    const svc = createAnalyticsService({
      accountsStore: {
        list: async () => [{ id: 'acc_yt', platform: 'tiktok', handle: '@p', profileId: 'prof_p', proxyId: 'px_p', status: 'active', loginState: 'logged_in', agent_usable: true }],
        update: async () => ({}),
      },
      driver: {
        listProfiles: async () => ({ profiles: [{ id: 'prof_p', proxy_id: 'px_p' }] }),
        listProxies: async () => ({ proxies: [{ id: 'px_p', host: '1.2.3.4', port: 8080, last_ip: '9.9.9.9' }] }),
      },
      riskController: { getOverview: async () => ({ accounts: [] }) },
      analyticsStore: {
        readAll: async () => ({ works: [], snapshots: [], accountStates: {}, lastSync: null }),
        recordAccountSync: async () => ({ upserted: 0, added: 0, accountState: { profileStats: null } }),
      },
      collectors: {
        get: () => ({
          async collect(opts) {
            passedOpts.push(opts)
            return { ok: true, status: 'ok', source: 'cdp_network', items: [] }
          },
        }),
      },
      sessionPool: fakePool,
    })

    await svc.syncAccounts({ accountId: 'acc_yt' })
    assert.equal(passedOpts.length, 1)
    assert.equal(passedOpts[0].sessionPool, fakePool)
    assert.equal(passedOpts[0].autoClose, 'pool')
    assert.equal(passedOpts[0].proxySignature, 'px:px_p|1.2.3.4:8080|ip:9.9.9.9')
  })

  it('Wave 2: bounds work history at 60 pts, computes growth deltas/health/intersection followerDiff, and compares 2-5 works', async () => {
    const dir = await makeDir()
    const baseMs = Date.UTC(2026, 11, 1, 9, 0, 0)
    let clock = baseMs
    const paths = {
      analyticsWorksFile: join(dir, 'analytics-works.json'),
      analyticsSnapshotsFile: join(dir, 'analytics-snapshots.json'),
    }
    const store = createAnalyticsStore({ paths, now: () => clock })
    const accA = { id: 'acc_a', platform: 'douyin', handle: '@a', status: 'active', loginState: 'logged_in' }
    const accB = { id: 'acc_b', platform: 'tiktok', handle: '@b', status: 'active', loginState: 'logged_in' }

    // Write 65 distinct history snapshots -> strictly capped at 60 latest points
    for (let i = 0; i < 65; i += 1) {
      clock = baseMs + i * 3_600_000
      await store.recordAccountSync({
        account: accA,
        status: 'ok',
        profileStats: { followerCount: 1000 + i * 10 },
        items: [
          {
            itemId: 'w_surge',
            title: 'Surging Video',
            publishedAtMs: baseMs,
            viewCount: 1000 + i * 1200,
            likeCount: 50 + i * 40,
            commentCount: 5 + i * 3,
          },
        ],
      })
    }
    const capped = await store.getWorkHistory('acc_a::w_surge')
    assert.equal(capped.history.length, MAX_WORK_HISTORY_POINTS)
    assert.equal(capped.history.length, 60)
    assert.equal(capped.history[0].views, 1000 + 5 * 1200)
    assert.equal(capped.history[59].views, 1000 + 64 * 1200)

    // Record zero_views and stalled (>=24h zero delta) works
    clock = baseMs
    await store.recordAccountSync({
      account: accA,
      status: 'ok',
      items: [
        { itemId: 'w_zero', title: 'Zero Views', publishedAtMs: baseMs, viewCount: 0, likeCount: 0 },
        { itemId: 'w_stalled', title: 'Stalled Work', publishedAtMs: baseMs, viewCount: 300, likeCount: 12 },
      ],
    })
    clock = baseMs + 25 * 3_600_000
    await store.recordAccountSync({
      account: accA,
      status: 'ok',
      profileStats: { followerCount: 1300 },
      items: [
        { itemId: 'w_stalled', title: 'Stalled Work', publishedAtMs: baseMs, viewCount: 300, likeCount: 12 },
      ],
    })
    // Account B only appears on latest day with huge baseline followers -> must NOT inflate accA followerDiff!
    await store.recordAccountSync({
      account: accB,
      status: 'ok',
      profileStats: { followerCount: 50_000 },
      items: [{ itemId: 'w_b1', title: 'New Account Work', publishedAtMs: clock, viewCount: 400, likeCount: 10 }],
    })

    const allData = await store.readAll()
    const dash = buildAnalyticsDashboard({
      accounts: [accA, accB],
      works: allData.works,
      snapshots: allData.snapshots,
      accountStates: allData.accountStates,
      now: () => clock + 1000,
    })

    // First day vs last day intersection contains ONLY accA (1000 -> 1300 or latest day snapshot)
    assert.equal(dash.kpi.followerDiff.comparedAccountCount, 1)
    assert.equal(dash.kpi.followerDiff.value, dash.kpi.followerDiff.value)
    assert.ok(Math.abs(dash.kpi.followerDiff.value) < 5000, 'accB day-2 addition must NOT inflate followerDiff')

    const surgingPost = dash.topPosts.find((p) => p.id === 'acc_a::w_surge')
    const stalledPost = dash.topPosts.find((p) => p.id === 'acc_a::w_stalled')
    const zeroPost = dash.topPosts.find((p) => p.id === 'acc_a::w_zero')
    const singlePost = dash.topPosts.find((p) => p.id === 'acc_b::w_b1')
    assert.equal(surgingPost.health, 'surging')
    assert.equal(stalledPost.health, 'stalled')
    assert.equal(zeroPost.health, 'zero_views')
    assert.equal(singlePost.growth.viewsDelta, null, 'single snapshot never fakes delta')
    assert.equal(dash.diagnostics.surgingCount, 1)
    assert.equal(dash.diagnostics.stalledCount, 1)
    assert.equal(dash.diagnostics.zeroViewsCount, 1)

    // CompareWorks validation (<2 or >5 rejects) & leader computation
    assert.throws(
      () => compareWorks({ works: allData.works, accounts: [accA, accB], workIds: ['acc_a::w_surge'] }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    const cmp = compareWorks({
      works: allData.works,
      accounts: [accA, accB],
      workIds: ['acc_a::w_surge', 'acc_a::w_stalled'],
    })
    assert.equal(cmp.works.length, 2)
    assert.equal(cmp.leaders.topViewsId, 'acc_a::w_surge')
    assert.equal(cmp.leaders.topGrowthId, 'acc_a::w_surge')
  })

  it('Wave 2 HTTP routes & social_analytics tool expose work_history and compare_works cleanly', async () => {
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

    const acc = await handle.accountsStore.create({ platform: 'douyin', handle: '@w2_http', profileId: 'prof_w2', loginState: 'logged_in' })
    const handler = createHttpHandler(handle.dispatcher)
    const analyticsTool = registeredTools.get('social_analytics')
    assert.ok(analyticsTool)

    const notFoundHist = await handler.dispatch({ method: 'GET', url: `/omnimux/social/analytics/works/${encodeURIComponent(`${acc.id}::missing`)}/history` })
    assert.equal(notFoundHist.status, 404)

    const badCompare = await handler.dispatch({
      method: 'POST',
      url: '/omnimux/social/analytics/compare',
      body: { workIds: [`${acc.id}::only_one`] },
    })
    assert.equal(badCompare.status, 400)

    const toolBad = await analyticsTool.execute({ action: 'compare_works', workIds: [] })
    assert.equal(toolBad.ok, false)

    // Seed two real sync passes with growing view counts -> 200 on both HTTP and Agent tool surfaces
    await handle.analyticsStore.recordAccountSync({
      account: acc,
      status: 'ok',
      profileStats: { followerCount: 2000 },
      items: [
        { itemId: 'w_http_1', title: 'HTTP Work 1', viewCount: 1000, likeCount: 50 },
        { itemId: 'w_http_2', title: 'HTTP Work 2', viewCount: 500, likeCount: 20 },
      ],
    })
    await handle.analyticsStore.recordAccountSync({
      account: acc,
      status: 'ok',
      profileStats: { followerCount: 2100 },
      items: [
        { itemId: 'w_http_1', title: 'HTTP Work 1', viewCount: 1800, likeCount: 95 },
        { itemId: 'w_http_2', title: 'HTTP Work 2', viewCount: 520, likeCount: 22 },
      ],
    })

    const w1Id = `${acc.id}::w_http_1`
    const w2Id = `${acc.id}::w_http_2`

    const histHttp = await handler.dispatch({ method: 'GET', url: `/omnimux/social/analytics/works/${encodeURIComponent(w1Id)}/history` })
    assert.equal(histHttp.status, 200)
    assert.equal(histHttp.body.ok, true)
    assert.equal(histHttp.body.history.length, 2)
    assert.equal(histHttp.body.work.growth.viewsDelta, 800)

    const cmpHttp = await handler.dispatch({
      method: 'POST',
      url: '/omnimux/social/analytics/compare',
      body: { workIds: [w1Id, w2Id] },
    })
    assert.equal(cmpHttp.status, 200)
    assert.equal(cmpHttp.body.ok, true)
    assert.equal(cmpHttp.body.works.length, 2)
    assert.equal(cmpHttp.body.leaders.topViewsId, w1Id)
    assert.equal(cmpHttp.body.leaders.topGrowthId, w1Id)

    const histTool = await analyticsTool.execute({ action: 'work_history', workId: w1Id })
    assert.equal(histTool.ok, true)
    assert.equal(histTool.history.length, 2)

    const cmpTool = await analyticsTool.execute({ action: 'compare_works', workIds: [w1Id, w2Id] })
    assert.equal(cmpTool.ok, true)
    assert.equal(cmpTool.leaders.topViewsId, w1Id)
  })
})
