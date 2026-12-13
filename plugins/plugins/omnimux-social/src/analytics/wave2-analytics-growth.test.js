import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { SocialError } from '../errors.js'
import { createHttpHandler } from '../http-routes.js'
import { apply } from '../index.js'
import { buildAnalyticsDashboard, compareWorks } from './aggregator.js'
import { createAnalyticsStore, MAX_WORK_HISTORY_POINTS } from './store.js'

const tempDirs = []
async function makeDir() {
  const d = await mkdtemp(join(tmpdir(), 'social-wave2-analytics-'))
  tempDirs.push(d)
  return d
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('Wave 2 analytics: bounded work history, growth deltas, health diagnostics, intersection followerDiff & multi-work compare', () => {
  it('bounds work history at 60 points, collapses identical same-day syncs, computes health & intersection followerDiff, and compares 2-5 works', async () => {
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
    // Identical same-day repeat sync collapses in place (remains 60 points)
    clock += 60_000
    await store.recordAccountSync({
      account: accA,
      status: 'ok',
      profileStats: { followerCount: 1640 },
      items: [
        {
          itemId: 'w_surge',
          title: 'Surging Video',
          publishedAtMs: baseMs,
          viewCount: 1000 + 64 * 1200,
          likeCount: 50 + 64 * 40,
          commentCount: 5 + 64 * 3,
        },
      ],
    })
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
    // Account B appears ONLY on latest day with huge followers -> excluded from intersection followerDiff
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

    assert.equal(dash.kpi.followerDiff.comparedAccountCount, 1)
    assert.ok(Math.abs(dash.kpi.followerDiff.value) < 5000, 'accB day-2 addition must NOT inflate followerDiff')

    // Disjoint accounts -> empty intersection -> followerDiff null
    const disjointDash = buildAnalyticsDashboard({
      accounts: [accA, accB],
      works: [],
      snapshots: [
        { accountId: accA.id, platform: 'douyin', date: '2026-12-01', followerCount: 1000 },
        { accountId: accB.id, platform: 'tiktok', date: '2026-12-02', followerCount: 5000 },
      ],
      now: () => baseMs + 2 * 86_400_000,
    })
    assert.equal(disjointDash.kpi.followerDiff.value, null)
    assert.equal(disjointDash.kpi.followerDiff.comparedAccountCount, 0)

    const surgingPost = dash.topPosts.find((p) => p.id === 'acc_a::w_surge')
    const stalledPost = dash.topPosts.find((p) => p.id === 'acc_a::w_stalled')
    const zeroPost = dash.topPosts.find((p) => p.id === 'acc_a::w_zero')
    const singlePost = dash.topPosts.find((p) => p.id === 'acc_b::w_b1')
    assert.equal(surgingPost.health, 'surging')
    assert.equal(stalledPost.health, 'stalled')
    assert.equal(zeroPost.health, 'zero_views')
    assert.equal(singlePost.growth.viewsDelta, null)
    assert.equal(dash.diagnostics.surgingCount, 1)
    assert.equal(dash.diagnostics.stalledCount, 1)
    assert.equal(dash.diagnostics.zeroViewsCount, 1)

    // Multi-day contiguous view plateau across 3 snapshots (23h + 25h gaps) keeps stalledHours >= 24 and health === 'stalled'
    const stalledPlateauDash = buildAnalyticsDashboard({
      accounts: [accA],
      works: [{
        id: 'acc_a::w_plateau_3d',
        accountId: accA.id,
        platform: 'douyin',
        itemId: 'w_plateau_3d',
        title: 'Multi-day Plateau Work',
        publishedAtMs: baseMs,
        viewCount: 300,
        likeCount: 12,
        commentCount: 1,
        shareCount: 0,
        collectCount: 0,
        collectedAtMs: baseMs + 48 * 3_600_000,
        history: [
          { at: new Date(baseMs).toISOString(), date: '2026-12-01', views: 300, likes: 12, comments: 1, shares: 0, collects: 0 },
          { at: new Date(baseMs + 23 * 3_600_000).toISOString(), date: '2026-12-02', views: 300, likes: 12, comments: 1, shares: 0, collects: 0 },
          { at: new Date(baseMs + 48 * 3_600_000).toISOString(), date: '2026-12-03', views: 300, likes: 12, comments: 1, shares: 0, collects: 0 },
        ],
      }],
      snapshots: [],
      accountStates: {},
      now: () => baseMs + 48 * 3_600_000,
    })
    assert.equal(stalledPlateauDash.topPosts[0].growth.stalledHours, 48)
    assert.equal(stalledPlateauDash.topPosts[0].health, 'stalled')

    assert.throws(
      () => compareWorks({ works: allData.works, accounts: [accA, accB], workIds: ['acc_a::w_surge'] }),
      (err) => err instanceof SocialError && err.code === 'invalid-input',
    )
    assert.throws(
      () => compareWorks({
        works: allData.works,
        accounts: [accA, accB],
        workIds: ['a', 'b', 'c', 'd', 'e', 'f'],
      }),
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

  it('exposes /analytics/works/:workId/history, /analytics/compare and social_analytics tool work_history & compare_works', async () => {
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
