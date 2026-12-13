import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createAccountsStore } from '../accounts/store.js'
import { createRiskController } from '../risk/controller.js'
import { buildAnalyticsDashboard } from './aggregator.js'
import { createAnalyticsService } from './service.js'
import { createAnalyticsStore } from './store.js'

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
})
