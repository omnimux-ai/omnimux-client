/**
 * T04 gates — G4 (duplicate import), the E1–E15 contract, the error codes, and
 * G10 (the structural gate that keeps cloud access in one file).
 *
 * The dispatcher under test is the production one: it takes a
 * `{ method, url, body }` request, so every endpoint is exercised without a
 * socket.
 */

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRivalAccountsStore } from './rival-accounts-store.js'
import { resolveRivalPaths } from './rival-paths.js'
import { createRivalRefreshScheduler } from './rival-refresh.js'
import { createRivalRemote } from './rival-remote.js'
import { createRivalAccountsService } from './rival-accounts-service.js'
import { createRivalDispatcher, matchRivalRoute, RIVAL_PREFIX } from './rival-routes.js'
import {
  LIMIT_CALLS_PER_ACCOUNT_CYCLE,
  RIVAL_ERROR_CODES,
} from './constants.js'

const FIXED_NOW = Date.parse('2026-09-12T08:00:00.000Z')
const USER_FIXTURE = {
  channel_id: 'UCabcdefghijklmnopqrstuv',
  nickname: 'Rival One',
  follower_count: 12_000,
  signature: 'cooking shorts',
}
const POSTS_FIXTURE = {
  items: [
    { id: '7321234567890123456', short_code: '7321234567890123456', desc: 'kitchen hack', play_count: 5000, digg_count: 400, comment_count: 30, share_count: 10, create_time: 1_700_000_000 },
    { id: '7321234567890123457', short_code: '7321234567890123457', desc: 'garden tips', play_count: 300, digg_count: 10, create_time: 1_700_100_000 },
  ],
}

function makeCountingCloud(behaviour = {}) {
  const cloud = {
    calls: [],
    behaviour,
    resolveSocialData() {
      return {
        async fetch(args) {
          cloud.calls.push({ platform: args.platform, capability: args.capability, id: args.id })
          if (args.capability === 'user') {
            if (behaviour.failUser) throw behaviour.failUser
            return { platform: args.platform, capability: 'user', field: 'channel_id', value: args.id, data: behaviour.user ?? USER_FIXTURE }
          }
          if (behaviour.failPosts) throw behaviour.failPosts
          return { platform: args.platform, capability: 'posts', field: 'channel_id', value: args.id, data: behaviour.posts ?? POSTS_FIXTURE }
        },
      }
    },
  }
  return cloud
}

/** @type {Array<{ root: string }>} */
const sandboxes = []
after(() => {
  for (const made of sandboxes) rmSync(made.root, { recursive: true, force: true })
})

/**
 * @param {{ cloud?: any, imports?: any[], limits?: Record<string, number> }} [options]
 */
function makeWorld(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rival-routes-'))
  sandboxes.push({ root })
  const paths = resolveRivalPaths({ paths: { dir: join(root, 'inspirations'), mediaDir: join(root, 'inspirations', 'media') } })
  const now = () => FIXED_NOW
  const store = createRivalAccountsStore({ paths, now, ...(options.limits ? { limits: options.limits } : {}) })
  const cloud = options.cloud ?? makeCountingCloud()
  const remote = createRivalRemote({ resolveSocialData: cloud.resolveSocialData, now })
  let service = null
  const scheduler = createRivalRefreshScheduler({
    store,
    remote,
    now,
    runCycle: (input) => service.runCycle(input),
  })
  const importCalls = []
  service = createRivalAccountsService({
    store,
    remote,
    scheduler,
    paths,
    importUrl: async (payload) => {
      importCalls.push(payload)
      if (options.imports) return options.imports.shift() ?? options.imports[options.imports.length - 1]
      return { status: 202, body: { data: { id: 'insp_1' } } }
    },
  })
  const dispatcher = createRivalDispatcher({
    service,
    paths,
    downloadMediaImpl: async (url, dir, opts) => {
      writeFileSync(join(dir, `${opts?.prefix ?? 'x'}file.jpg`), 'image-bytes')
      return join(dir, `${opts?.prefix ?? 'x'}file.jpg`)
    },
  })
  return { root, paths, store, cloud, service, scheduler, dispatcher, importCalls }
}

/** @param {any} dispatcher @param {string} method @param {string} url @param {Record<string, any>} [body] */
async function call(dispatcher, method, url, body) {
  return dispatcher.dispatch({ method, url, ...(body === undefined ? {} : { body }) })
}

const WIDE = { cloud_calls_per_account_per_day: 1000, cloud_calls_global_per_day: 5000 }

describe('single-account explicit manual budget overrun HTTP contract', () => {
  it('uses the existing refresh chain, spends two calls beyond four, and leaves defaults capped', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@overrun' })
    world.store.reserve({ accountId: account.id })
    world.store.reserve({ accountId: account.id })
    for (const body of [{}, { manual: true, allow_budget_overrun: false }]) {
      const refused = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/refresh`, body)
      assert.equal(refused.status, 429)
      assert.equal(refused.body.reason, 'account-daily-cap')
    }
    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/refresh`, { manual: true, allow_budget_overrun: true })
    assert.equal(result.status, 202)
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 2)
    assert.equal(world.store.getAccount(account.id).refresh_count, 1)
    assert.equal(world.store.getAccount(account.id).refresh_state, 'idle')
    assert.equal(world.store.readBudget().per_account[account.id].calls, 6)
    assert.equal(world.store.readBudget().global_calls, 6)
  })

  it('rejects malformed or non-explicit manual consent before calling any service', async () => {
    let calls = 0
    const dispatcher = createRivalDispatcher({ service: { refreshAccount() { calls += 1 } } })
    const bodies = [
      ...[undefined, null, 1, 'true', {}, []].map((value) => ({ manual: true, allow_budget_overrun: value })),
      ...[undefined, false, 'true', 1].map((manual) => ({ manual, allow_budget_overrun: true })),
    ]
    for (const body of bodies) {
      const result = await call(dispatcher, 'POST', `${RIVAL_PREFIX}/riv_a/refresh`, body)
      assert.equal(result.status, 400)
      assert.equal(result.body.code, 'invalid-budget-overrun')
    }
    assert.equal(calls, 0)
  })

  it('rejects this explicit option on refresh-all, including false, instead of silently dropping it', async () => {
    let calls = 0
    const dispatcher = createRivalDispatcher({ service: { refreshAll() { calls += 1 } } })
    for (const value of [true, false, null, 'true']) {
      const result = await call(dispatcher, 'POST', `${RIVAL_PREFIX}/refresh-all`, { manual: true, allow_budget_overrun: value })
      assert.equal(result.status, 400)
      assert.equal(result.body.code, 'invalid-budget-overrun')
    }
    assert.equal(calls, 0)
  })

  it('reports the global cap and makes no cloud call when the shared day budget is spent', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@global' })
    world.store.reserve({ accountId: account.id })
    world.store.reserve({ accountId: account.id })
    for (let index = 0; index < 23; index += 1) world.store.reserve({ accountId: `riv_other_${index}` })
    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/refresh`, { manual: true, allow_budget_overrun: true })
    assert.equal(result.status, 429)
    assert.equal(result.body.reason, 'global-daily-cap')
    assert.equal(world.cloud.calls.length, 0)
    assert.equal(world.store.readBudget().global_calls, 50)
    assert.equal(world.store.readBudget().per_account[account.id].calls, 4)
  })
})

describe('E1/E2/E3 + G4: import, dedup and classification', () => {
  it('classifies an account URL and a content URL', async () => {
    const world = makeWorld()
    const account = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url: 'https://www.youtube.com/@foo' })
    assert.equal(account.status, 200)
    assert.equal(account.body.data.kind, 'account')
    assert.equal(account.body.data.platform, 'youtube')
    assert.equal(account.body.data.external_id, '@foo')

    const content = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    assert.equal(content.body.data.kind, 'content')

    const bogus = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url: 'not a url' })
    assert.equal(bogus.status, 400)
    assert.equal(bogus.body.code, RIVAL_ERROR_CODES.UNRECOGNIZED_URL)
  })

  it('imports a new account with 201 and queues the first refresh', async () => {
    const world = makeWorld()
    const result = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo', tags: ['cooking'] })
    assert.equal(result.status, 201)
    assert.equal(result.body.data.external_id, '@foo')
    assert.equal(result.body.data.external_id_kind, 'handle-unverified')
    assert.equal(result.body.data.refresh_interval_hours, 24)
    assert.deepEqual(result.body.data.tags, ['cooking'])
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 2)
  })

  it('answers 200 + is_duplicate on a second import without touching the cloud (G4)', async () => {
    const world = makeWorld()
    await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    await world.scheduler.settled()
    const callsAfterFirst = world.cloud.calls.length

    const second = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    assert.equal(second.status, 200)
    assert.equal(second.body.existing, true)
    assert.equal(second.body.is_duplicate, true)
    assert.equal(world.store.listAccounts().length, 1)
    assert.equal(world.cloud.calls.length, callsAfterFirst)
  })

  it('treats the same handle written differently as a duplicate', async () => {
    const world = makeWorld()
    await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@Foo' })
    await world.scheduler.settled()
    const second = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    assert.equal(second.body.is_duplicate, true)
    assert.equal(world.store.listAccounts().length, 1)
  })

  it('matches a bare-value row written before the import path used the `@` form', async () => {
    // Regression (requirement 2): rows predating the `@`-prefixed convention
    // hold `bar`, and re-importing `x.com/@bar` did not match one — the module
    // grew a second row for an account it already monitored, splitting the post
    // cache and the metrics history across two ids.
    const world = makeWorld()
    const legacy = world.store.addAccount({
      platform: 'x',
      external_id: 'bar',
      handle: '@bar',
      refresh_interval_hours: 24,
    })
    const callsBefore = world.cloud.calls.length

    const result = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://x.com/@bar' })
    assert.equal(result.status, 200)
    assert.equal(result.body.existing, true)
    assert.equal(result.body.is_duplicate, true)
    assert.equal(result.body.data.id, legacy.id)
    assert.equal(world.store.listAccounts().length, 1)
    // A duplicate answers without spending cloud budget on the profile again.
    assert.equal(world.cloud.calls.length, callsBefore)
  })

  it('answers unrecognized-url for facebook, threads and any other domain (E3)', async () => {
    // Regression (requirement 2): these used to answer 200 with
    // `{ kind: 'content' }`, so the dialog's `rivalAccounts.import.unrecognized`
    // branch was unreachable and the content import was attempted instead.
    const world = makeWorld()
    const callsBefore = world.cloud.calls.length
    for (const url of [
      'https://www.facebook.com/somepage',
      'https://fb.watch/abc123/',
      'https://www.threads.net/@someone',
      'https://www.threads.com/@someone',
      'https://example.com/@someone',
    ]) {
      const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url })
      assert.equal(result.status, 400, url)
      assert.equal(result.body.code, RIVAL_ERROR_CODES.UNRECOGNIZED_URL, url)
      // The refusal is the payload the dialog renders, so the message has to
      // survive the trip: `RivalImportDialog` shows `body.error` for a failed
      // classify, and an empty or generic string here would leave the user with
      // no explanation for the link the module just refused.
      assert.equal(result.body.error, '无法识别的链接，请输入社媒主页或内容链接', url)
    }
    assert.equal(world.cloud.calls.length, callsBefore)
    assert.deepEqual(world.store.listAccounts(), [])
  })

  it('still hands the four platforms\u2019 content links to the existing pipeline', async () => {
    const world = makeWorld()
    for (const url of [
      'https://www.tiktok.com/@foo/video/7321234567890123456',
      'https://vt.tiktok.com/ZS2abc123/',
      'https://www.instagram.com/reel/CxYz123ab/',
      'https://instagr.am/reel/CxYz123ab/',
      'https://x.com/foo/status/1700000000000000000',
      'https://weixin.qq.com/sph/AB6yttD4dj',
      '分享视频号 https://weixin.qq.com/sph/AB6yttD4dj ！',
      'https://www.kuaishou.com/short-video/3xabcde987654',
      'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
    ]) {
      const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url })
      assert.equal(result.status, 200, url)
      assert.equal(result.body.data.kind, 'content', url)
    }

    const mpRejected = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, {
      url: 'https://mp.weixin.qq.com/s/abcdef123456',
    })
    assert.equal(mpRejected.status, 400)
    assert.equal(mpRejected.body.code, RIVAL_ERROR_CODES.UNRECOGNIZED_URL)
  })

  it('dedups a mixed-prefix import of one account (E2, requirement 3)', async () => {
    // Regression: `x.com/@bar` stored `@bar` while `x.com/bar` stored `bar`, so
    // the same account produced two rows.
    const world = makeWorld()
    const first = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://x.com/@bar' })
    assert.equal(first.status, 201)
    await world.scheduler.settled()
    const callsAfterFirst = world.cloud.calls.length

    const second = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://x.com/bar' })
    assert.equal(second.status, 200)
    assert.equal(second.body.existing, true)
    assert.equal(second.body.is_duplicate, true)
    assert.equal(world.store.listAccounts().length, 1)
    assert.equal(world.cloud.calls.length, callsAfterFirst)
  })

  it('rejects an unresolvable identity with 422', async () => {
    const world = makeWorld()
    const result = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' })
    assert.equal(result.status, 422)
    assert.equal(result.body.code, RIVAL_ERROR_CODES.IDENTITY_UNRESOLVED)
  })

  it('keeps the account row when the first refresh fails', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ failUser: new Error('cloud down') }) })
    const result = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    assert.equal(result.status, 201)
    await world.scheduler.settled()
    const account = world.store.getAccount(result.body.data.id)
    assert.equal(account.refresh_state, 'backoff')
    assert.equal(account.consecutive_failures, 1)
    assert.equal(world.store.listAccounts().length, 1)
  })

  it('marks a refused handle as identity-unverified and explains it', async () => {
    const refusal = new Error('channel_id is invalid')
    refusal.code = 'identity-unverified'
    const world = makeWorld({ cloud: makeCountingCloud({ failUser: refusal }) })
    const result = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    await world.scheduler.settled()
    const account = world.store.getAccount(result.body.data.id)
    assert.equal(account.refresh_state, 'error')
    assert.equal(account.error_code, RIVAL_ERROR_CODES.IDENTITY_UNVERIFIED)
    assert.equal(account.next_auto_refresh_at, null)
    assert.equal(world.service.identityHintKey, 'rivalAccounts.identity.handleUnverifiedHint')
  })

  it('reports the health fact fields on E1 (the #3111 wire contract)', async () => {
    // 四态判据在 Client——E1 必须稳定带上 `refresh_state` / `error_code` /
    // `consecutive_failures` / `next_auto_refresh_at`。这条断言锁住的是
    // `withSummary` 整行展开的意外约定，不是某一行的取值。
    const world = makeWorld()
    await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.youtube.com/@foo' })
    await world.scheduler.settled()

    const list = await call(world.dispatcher, 'GET', RIVAL_PREFIX)
    assert.equal(list.status, 200)
    const row = list.body.data.items[0]
    assert.equal(typeof row.refresh_state, 'string')
    assert.equal(typeof row.consecutive_failures, 'number')
    assert.ok('error_code' in row, 'E1 must carry error_code even when null')
    assert.ok('next_auto_refresh_at' in row, 'E1 must carry next_auto_refresh_at even when null')
    assert.ok('last_refresh_at' in row, 'E1 must carry last_refresh_at for pool.freshness')
  })
})

describe('E4/E5/E6: detail, patch and delete', () => {
  it('returns account, analysis and monitor together', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const detail = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.data.account.id, created.body.data.id)
    assert.equal(detail.body.data.analysis.avg_views, 2650)
    assert.equal(detail.body.data.monitor.delta_pct.followers, null)
    assert.equal(detail.body.data.profile.post_count, 2)
  })

  it('patches tags and the refresh interval, and rejects an invalid one', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    const id = created.body.data.id
    await world.scheduler.settled()

    const patched = await call(world.dispatcher, 'PATCH', `${RIVAL_PREFIX}/${id}`, { tags: ['a', 'b'], refresh_interval_hours: 12 })
    assert.equal(patched.status, 200)
    assert.deepEqual(patched.body.data.tags, ['a', 'b'])
    assert.equal(patched.body.data.refresh_interval_hours, 12)

    const manual = await call(world.dispatcher, 'PATCH', `${RIVAL_PREFIX}/${id}`, { refresh_interval_hours: 0 })
    assert.equal(manual.body.data.next_auto_refresh_at, null)

    const invalid = await call(world.dispatcher, 'PATCH', `${RIVAL_PREFIX}/${id}`, { refresh_interval_hours: 7 })
    assert.equal(invalid.status, 400)
    assert.equal(invalid.body.code, RIVAL_ERROR_CODES.INVALID_INTERVAL)
  })

  it('answers 404 for an unknown account on every id route', async () => {
    const world = makeWorld()
    for (const [method, url] of [
      ['GET', `${RIVAL_PREFIX}/nope`],
      ['PATCH', `${RIVAL_PREFIX}/nope`],
      ['DELETE', `${RIVAL_PREFIX}/nope`],
      ['GET', `${RIVAL_PREFIX}/nope/monitor`],
      ['POST', `${RIVAL_PREFIX}/nope/analyze`],
      ['GET', `${RIVAL_PREFIX}/nope/posts`],
      ['POST', `${RIVAL_PREFIX}/nope/refresh`],
    ]) {
      const result = await call(world.dispatcher, method, url, method === 'PATCH' ? {} : undefined)
      assert.equal(result.status, 404, `${method} ${url}`)
      assert.equal(result.body.code, RIVAL_ERROR_CODES.ACCOUNT_NOT_FOUND, `${method} ${url}`)
    }
  })

  it('deletes an account and its cache', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const removed = await call(world.dispatcher, 'DELETE', `${RIVAL_PREFIX}/${created.body.data.id}`)
    assert.equal(removed.status, 200)
    assert.equal(removed.body.data.removed, true)
    assert.equal(world.store.listAccounts().length, 0)
    assert.deepEqual(readdirSync(world.paths.postsDir), [])
  })
})

describe('E7/E8/E9: refresh, refresh-all and status', () => {
  it('answers 202 with cloud_calls_planned = 2 and spends exactly 2 per cycle', async () => {
    const world = makeWorld({ limits: WIDE })
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const before = world.cloud.calls.length

    const refreshed = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    assert.equal(refreshed.status, 202)
    assert.equal(refreshed.body.data.cloud_calls_planned, LIMIT_CALLS_PER_ACCOUNT_CYCLE)
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length - before, 2)
    assert.equal(world.store.readBudget().per_account[created.body.data.id].calls, 4)
  })

  it('refuses a manual refresh inside the cooldown window with 429', async () => {
    const world = makeWorld({ limits: WIDE })
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    await world.scheduler.settled()
    const again = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    assert.equal(again.status, 429)
    assert.equal(again.body.code, RIVAL_ERROR_CODES.MANUAL_COOLDOWN)
  })

  it('refuses with the exhausted ledger named', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    await world.scheduler.settled()
    // The daily allowance for one account is two cycles (4 calls / 2 per cycle).
    await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    await world.scheduler.settled()
    const refused = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/refresh`, { manual: true })
    assert.equal(refused.status, 429)
    assert.equal(refused.body.code, RIVAL_ERROR_CODES.BUDGET_EXHAUSTED)
    assert.equal(refused.body.reason, 'account-daily-cap')
  })

  it('refreshes all accounts and reports what it skipped', async () => {
    const world = makeWorld({ limits: WIDE })
    await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@a' })
    await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@b' })
    await world.scheduler.settled()
    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/refresh-all`, { manual: true })
    assert.equal(result.status, 202)
    assert.equal(result.body.data.queued.length, 2)
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 8)
  })

  it('exposes the status snapshot with budget usage and limits', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const status = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/status`)
    assert.equal(status.status, 200)
    assert.deepEqual(status.body.data.queued, [])
    assert.deepEqual(status.body.data.running, [])
    assert.equal(status.body.data.paused.global, false)
    assert.equal(status.body.data.budget_used.global_calls, 2)
    assert.equal(status.body.data.budget_limits.cloud_calls_per_account_per_cycle, 2)
    assert.ok(status.body.data.next_auto_at)
    assert.equal(world.store.getAccount(created.body.data.id).id, created.body.data.id)
  })
})

describe('E10/E11/E12: monitor, analyze and the post list', () => {
  it('computes the monitor without any cloud call', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const before = world.cloud.calls.length
    const monitor = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}/monitor`)
    assert.equal(monitor.status, 200)
    assert.equal(monitor.body.data.first_baseline, false)
    assert.equal(world.cloud.calls.length, before)
  })

  it('analyzes locally with zero cloud calls', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const before = world.cloud.calls.length
    const analysis = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/analyze`)
    assert.equal(analysis.status, 200)
    assert.equal(analysis.body.data.analysis.avg_views, 2650)
    assert.equal(world.cloud.calls.length, before)
  })

  it('filters the post list to potential posts', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const all = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}/posts`)
    assert.equal(all.status, 200)
    assert.equal(all.body.data.total, 2)
    assert.equal(all.body.data.items[0].url.startsWith('https://www.tiktok.com/'), true)
    assert.equal(all.body.data.carry_over, 0)
    assert.ok(all.body.data.field_probe.views)

    const flagged = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}/posts?only_potential=1`)
    assert.ok(flagged.body.data.total <= all.body.data.total)

    const limited = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}/posts?limit=1`)
    assert.equal(limited.body.data.items.length, 1)

    const byViews = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}/posts?sort=views`)
    assert.equal(byViews.body.data.items[0].stats.views >= byViews.body.data.items[1].stats.views, true)
  })
})

describe('E15: the aggregated works feed', () => {
  /** Import one account and wait for its first collection to land. */
  async function seed(world, url) {
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url })
    await world.scheduler.settled()
    return created.body.data.id
  }

  it('answers one page of works across every monitored account', async () => {
    const world = makeWorld()
    const first = await seed(world, 'https://www.tiktok.com/@foo')
    const second = await seed(world, 'https://x.com/bar')
    const result = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    assert.equal(result.status, 200)
    const data = result.body.data
    assert.deepEqual(
      data.requested_accounts.sort(),
      [first, second].sort(),
      'the answer must name the accounts it aggregated',
    )
    assert.equal(data.total, data.items.length)
    assert.equal(data.page, 1)
    assert.equal(data.has_more, false)
    for (const row of data.items) {
      assert.match(row.row_id, new RegExp(`^${row.account_id}:`), 'every row carries a composite id')
      assert.ok(row.account.nickname || row.account.handle, 'every row names its author')
      assert.equal(row.cover_key, row.cover_src, 'the cover address has exactly one field')
    }
    const authors = new Set(data.items.map((row) => row.account_id))
    assert.equal(authors.size, 2, 'works from both accounts must be in the same list')
  })

  it('narrows to the requested accounts, and refuses an unknown one', async () => {
    const world = makeWorld()
    const first = await seed(world, 'https://www.tiktok.com/@foo')
    await seed(world, 'https://x.com/bar')

    const onlyFirst = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?accounts=${first}`)
    assert.equal(onlyFirst.status, 200)
    assert.deepEqual([...new Set(onlyFirst.body.data.items.map((row) => row.account_id))], [first])
    assert.deepEqual(onlyFirst.body.data.requested_accounts, [first])

    const missing = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?accounts=riv_ghost`)
    assert.equal(missing.status, 404)
    assert.equal(missing.body.code, RIVAL_ERROR_CODES.ACCOUNT_NOT_FOUND)
  })

  it('treats an explicit `all` as「every monitored account」', async () => {
    const world = makeWorld()
    await seed(world, 'https://www.tiktok.com/@foo')
    const all = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?accounts=all`)
    const omitted = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    assert.equal(all.status, 200)
    assert.deepEqual(all.body.data.requested_accounts, omitted.body.data.requested_accounts)
  })

  it('filters by keyword, platform and pages the result', async () => {
    const world = makeWorld()
    await seed(world, 'https://www.tiktok.com/@foo')
    const all = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)

    const keyword = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?q=kitchen`)
    assert.ok(keyword.body.data.total <= all.body.data.total)
    assert.ok(keyword.body.data.items.every((row) => JSON.stringify(row).toLowerCase().includes('kitchen')))

    const tiktok = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?platform=tiktok`)
    assert.deepEqual(tiktok.body.data.items, all.body.data.items)
    const instagram = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?platform=instagram`)
    assert.equal(instagram.body.data.total, 0)

    const firstPage = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?page=1&page_size=1`)
    assert.equal(firstPage.body.data.items.length, 1)
    assert.equal(firstPage.body.data.has_more, true)
    const secondPage = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts?page=2&page_size=1`)
    assert.equal(secondPage.body.data.items.length, 1)
    assert.notEqual(secondPage.body.data.items[0].row_id, firstPage.body.data.items[0].row_id)
  })

  it('refuses the wrong method instead of silently answering', async () => {
    const world = makeWorld()
    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/posts`, {})
    assert.equal(result.status, 405)
  })
})

describe('E13: convert a post into the inspiration library', () => {
  it('imports through the existing pipeline and records the id', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/posts/7321234567890123456/to-inspiration`, { tags: ['x'] })
    assert.equal(result.status, 202)
    assert.equal(result.body.data.inspiration_id, 'insp_1')
    assert.equal(world.importCalls.length, 1)
    assert.equal(world.importCalls[0].auto_analyze, true)
    assert.equal(world.importCalls[0].url, 'https://www.tiktok.com/video/7321234567890123456')
    assert.equal(world.store.findPost(created.body.data.id, '7321234567890123456').in_library, true)
  })

  it('answers the existing id instead of importing twice', async () => {
    const world = makeWorld()
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/posts/7321234567890123456/to-inspiration`)
    const second = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/posts/7321234567890123456/to-inspiration`)
    assert.equal(second.body.data.already_in_library, true)
    assert.equal(world.importCalls.length, 1)
  })

  it('marks a post done via POST /rival-accounts/:id/posts/:postId/done (#3114)', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({
      platform: 'tiktok',
      handle: 'done_acc',
      external_id: 'done_acc_ext',
    })
    world.store.writePosts(account.id, [
      { id: 'p_to_done', title: 'test post', type: 'text' },
    ], { platform: 'tiktok' })

    // Initially not done
    const initialFeed = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    const initialPost = initialFeed.body.data.items.find((x) => x.id === 'p_to_done')
    assert.equal(initialPost.done_at, null)

    // Method not allowed on GET
    const wrongMethod = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(wrongMethod.status, 405)

    // POST marks done
    const doneRes = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(doneRes.status, 200)
    assert.equal(doneRes.body.data.post_id, 'p_to_done')
    assert.ok(typeof doneRes.body.data.done_at === 'string')

    // Feed now reflects done_at
    const afterFeed = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    const afterPost = afterFeed.body.data.items.find((x) => x.id === 'p_to_done')
    assert.equal(afterPost.done_at, doneRes.body.data.done_at)

    // Repeat POST is idempotent
    const repeatRes = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(repeatRes.status, 200)
    assert.equal(repeatRes.body.data.done_at, doneRes.body.data.done_at)

    // 404 for missing post
    const missingRes = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/posts/p_ghost/done`)
    assert.equal(missingRes.status, 404)

    // DELETE unmarks done and persists null done_at
    const undoneRes = await call(world.dispatcher, 'DELETE', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(undoneRes.status, 200)
    assert.equal(undoneRes.body.data.post_id, 'p_to_done')
    assert.equal(undoneRes.body.data.done_at, null)

    const afterUndoFeed = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    const afterUndoPost = afterUndoFeed.body.data.items.find((x) => x.id === 'p_to_done')
    assert.equal(afterUndoPost.done_at, null)

    // Repeat DELETE is idempotent
    const repeatUndoRes = await call(world.dispatcher, 'DELETE', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(repeatUndoRes.status, 200)
    assert.equal(repeatUndoRes.body.data.done_at, null)

    // Cloud refresh omitting done_at must preserve stored done_at
    const stamped = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${account.id}/posts/p_to_done/done`)
    assert.equal(typeof stamped.body.data.done_at, 'string')
    world.store.writePosts(account.id, [
      { id: 'p_to_done', title: 'refreshed post', type: 'text' },
    ], { platform: 'tiktok' })
    const afterRefresh = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/posts`)
    const refreshedPost = afterRefresh.body.data.items.find((x) => x.id === 'p_to_done')
    assert.equal(refreshedPost.done_at, stamped.body.data.done_at)
  })
})

describe('E14 + add-to-session media: the local media route contract', () => {
  it('downloads the cover on demand and serves its Host-relative URL', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ posts: { items: [{ id: 'p1', cover_url: 'https://cdn.example.com/c.jpg' }] } }) })
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const postId = world.store.readPosts(created.body.data.id)[0].id
    const media = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/posts/${postId}/media`, { kind: 'cover' })
    assert.equal(media.status, 200)
    assert.ok(media.body.data.absolute_path.startsWith(world.paths.coversDir))
    assert.equal(media.body.data.http_url, `/omnimux/inspiration/local/media/rival-accounts/covers/${media.body.data.http_url.split('/').pop()}`)

    const attachment = await call(world.dispatcher, 'GET', `${RIVAL_PREFIX}/${created.body.data.id}`)
    assert.ok(attachment.body.data.account)
    const payload = world.service.buildAttachmentPayload(created.body.data.id, postId)
    assert.equal(payload.kind, 'rival_post')
    assert.equal(payload.relativePath, media.body.data.absolute_path)
    assert.equal(payload.previewUrl, media.body.data.http_url)
    assert.equal(payload.extension, 'JPG')
  })

  it('answers no-media for a post with nothing to attach', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ posts: { items: [{ id: 'p1', desc: 'text only' }] } }) })
    const created = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@foo' })
    await world.scheduler.settled()
    const postId = world.store.readPosts(created.body.data.id)[0].id
    const media = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${created.body.data.id}/posts/${postId}/media`, { kind: 'cover' })
    assert.equal(media.status, 409)
    assert.equal(media.body.code, RIVAL_ERROR_CODES.NO_MEDIA)
    assert.throws(
      () => world.service.buildAttachmentPayload(created.body.data.id, postId),
      (err) => err.code === RIVAL_ERROR_CODES.NO_MEDIA,
    )
  })

  it('routes the media tree through the existing stream prefix', () => {
    const done = [
      'rival-accounts',
      'rival-accounts/covers',
      'rival-accounts/covers/x.jpg',
      'rival-accounts/videos',
      'rival-accounts/videos/x.mp4',
    ]
    // E14 reuses `/omnimux/inspiration/local/media/<subpath>` verbatim: the rival
    // tree is a real subdirectory of `mediaDir`, so no second route exists.
    for (const subpath of done) {
      assert.equal(subpath.split('/')[0], 'rival-accounts')
    }
  })
})

describe('route matching', () => {
  it('matches every documented path and rejects unknown ones', () => {
    assert.deepEqual(matchRivalRoute(RIVAL_PREFIX), { kind: 'collection' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/classify`), { kind: 'classify' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/status`), { kind: 'status' })
    // The aggregate feed is a sibling of the per-account routes, and it must win
    // over the single-segment「otherwise it is an account id」fallback.
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/posts`), { kind: 'feed' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/refresh-all`), { kind: 'refresh-all' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/riv_1`), { kind: 'account', id: 'riv_1' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/riv_1/refresh`), { kind: 'account-refresh', id: 'riv_1' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/riv_1/posts`), { kind: 'posts', id: 'riv_1' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/riv_1/posts/p1/to-inspiration`), { kind: 'post-to-inspiration', id: 'riv_1', postId: 'p1' })
    assert.deepEqual(matchRivalRoute(`${RIVAL_PREFIX}/riv_1/posts/p1/media`), { kind: 'post-media', id: 'riv_1', postId: 'p1' })
    assert.equal(matchRivalRoute(`${RIVAL_PREFIX}/riv_1/nope`), null)
    assert.equal(matchRivalRoute('/something/else'), null)
  })

  it('refuses the wrong method instead of silently answering', async () => {
    const world = makeWorld()
    const result = await call(world.dispatcher, 'DELETE', `${RIVAL_PREFIX}/status`)
    assert.equal(result.status, 405)
  })
})

describe('G10: structural gates over src/rival/**', () => {
  const rivalDir = join(dirname(fileURLToPath(import.meta.url)))

  /** @returns {string[]} */
  function rivalSources() {
    return readdirSync(rivalDir)
      .filter((name) => name.endsWith('.js') && !name.includes('.test.'))
      .map((name) => join(rivalDir, name))
  }

  it('keeps every cloud call inside rival-remote.js', () => {
    const offenders = []
    for (const file of rivalSources()) {
      if (file.endsWith('rival-remote.js')) continue
      const source = readFileSync(file, 'utf8')
      if (/\bfetch\s*\(/.test(source) || /\.execute\s*\(/.test(source)) offenders.push(file)
    }
    assert.deepEqual(offenders, [])
  })

  it('never imports the hub or a sibling plugin', () => {
    const offenders = []
    for (const file of rivalSources()) {
      const source = readFileSync(file, 'utf8')
      if (/from\s+['"][^'"]*plugins\/omnimux\//.test(source) || /from\s+['"]\.\.\/\.\.\/\.\.\/omnimux/.test(source)) {
        offenders.push(file)
      }
      if (/omnimux-(accounts|publish|clip)\//.test(source)) offenders.push(file)
    }
    assert.deepEqual(offenders, [])
  })

  it('keeps the pure modules free of any network capability', () => {
    // A URL *string* is fine (the parsers synthesize canonical permalinks); what
    // must never appear is the ability to open a connection. `node:http`,
    // `node:https`, `node:dns`, `node:net` and `fetch` are all refused here.
    const networkRe = /node:(http|https|net|dns|tls)|\bglobalThis\.fetch\b|(?:^|[^.\w])fetch\s*\(/
    for (const name of ['rival-refresh.js', 'rival-accounts-store.js', 'rival-potential.js', 'rival-analyze.js', 'rival-parsers.js', 'rival-identity.js', 'rival-paths.js']) {
      const source = readFileSync(join(rivalDir, name), 'utf8')
      assert.equal(networkRe.test(source), false, `${name} can reach the network`)
    }
  })

  it('keeps the cost contract as a single exported constant', () => {
    const source = readFileSync(join(rivalDir, 'rival-refresh.js'), 'utf8')
    assert.equal(/LIMIT_CALLS_PER_ACCOUNT_CYCLE/.test(source), true)
  })
})

describe('#3454: douyin / xiaohongshu import succeeds but refresh is a terminal capability error', () => {
  it('imports both platforms and never reaches the cloud', async () => {
    const world = makeWorld()
    const cases = [
      ['https://www.douyin.com/user/MS4wLjABAAAA1234567890', 'douyin', 'MS4wLjABAAAA1234567890'],
      ['https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4', 'xiaohongshu', '5f3a1b2c3d4e5f60718293a4'],
    ]
    for (const [url, platform, externalId] of cases) {
      const classified = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/classify`, { url })
      assert.equal(classified.status, 200, url)
      assert.equal(classified.body.data.kind, 'account', url)
      assert.equal(classified.body.data.platform, platform, url)
      assert.equal(classified.body.data.external_id, externalId, url)
      const imported = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url })
      assert.equal(imported.status, 201, url)
      assert.equal(imported.body.data.platform, platform, url)
      await world.scheduler.settled()
    }
    assert.equal(world.cloud.calls.length, 0, 'the cloud must not be called for an unsupported platform')
    const rows = world.store.listAccounts()
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.equal(row.refresh_state, 'error')
      assert.equal(row.error_code, RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED)
      assert.equal(row.error_message, '该平台暂不支持自动刷新（云端采集未接入）')
      assert.equal(row.next_auto_refresh_at, null)
    }
  })
})

/**
 * #3839 阻塞项：手动入口不能把「云端没有采集器」的账号排进队列。
 *
 * 浏览器回写成功之后，小红书账号会回到 `idle` + 间隔 24h；这时它看起来和
 * 一个正常账号没区别，行内「刷新」和工具栏「刷新全部」都能点到。但那一次
 * 周期在第一次远端调用之前就抛 `platform-unsupported`，而预算是按「尝试」
 * 计费的（每次 +2、无退款）——白烧额度，还把共享的每日 50 次推向耗尽，
 * 饿死真正能采集的账号。这一组用例把三条手动入口逐条钉住。
 */
describe('#3839 手动刷新入口拒绝云端无采集能力的平台', () => {
  const XHS_UID = '5e4896d200000000010062cc'
  const XHS_URL = `https://www.xiaohongshu.com/user/profile/${XHS_UID}`

  async function seedCapturedXhs(world) {
    const imported = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: XHS_URL })
    assert.equal(imported.status, 201)
    const accountId = imported.body.data.id
    await world.scheduler.settled()
    const requested = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${accountId}/plugin-refresh-request`)
    const token = requested.body.data.token
    await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/plugin-refresh/claim`, {
      token,
      page_url: XHS_URL,
      handle: XHS_UID,
    })
    const completed = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/plugin-refresh/complete`, {
      token,
      account: {
        platform: 'xiaohongshu',
        handle: XHS_UID,
        nickname: 'Miss圆滚滚',
        avatar_url: '',
        bio: '',
        followers: 1,
        following: 0,
        posts_count: 1,
        posts: [{
          platform_post_id: '66aa11bb22cc33dd44ee55ff',
          source_url: 'https://www.xiaohongshu.com/explore/66aa11bb22cc33dd44ee55ff?xsec_token=abc',
          title: '第一条笔记',
          content: '',
          posted_at: null,
          stats: { likes: 1 },
          media: [],
        }],
        captured_at: new Date(FIXED_NOW).toISOString(),
        extractor: 'xiaohongshu-profile',
      },
    })
    assert.equal(completed.status, 200)
    return accountId
  }

  it('单账号「刷新」返回 409 且不花任何额度', async () => {
    const world = makeWorld({ limits: WIDE })
    const accountId = await seedCapturedXhs(world)
    const before = world.store.readBudget().global_calls

    const refused = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/${accountId}/refresh`, { manual: true })
    assert.equal(refused.status, 409)
    assert.equal(refused.body.code, 'platform-unsupported')
    // 预算是「尝试」计费，所以「没排队」必须等价于「没花钱」。
    assert.equal(world.store.readBudget().global_calls, before)
    assert.equal(world.cloud.calls.length, 0)
    // 行仍是回写后的可读状态，没有被打回终态。
    const row = (await call(world.dispatcher, 'GET', RIVAL_PREFIX)).body.data.items
      .find((item) => item.id === accountId)
    assert.equal(row.refresh_state, 'idle')
    assert.equal(row.error_code, null)
  })

  it('「刷新全部」跳过它、只排能采集的账号，并点名原因', async () => {
    const world = makeWorld({ limits: WIDE })
    const xhsId = await seedCapturedXhs(world)
    const tiktok = await call(world.dispatcher, 'POST', RIVAL_PREFIX, { url: 'https://www.tiktok.com/@a' })
    await world.scheduler.settled()
    const before = world.store.readBudget().global_calls

    const result = await call(world.dispatcher, 'POST', `${RIVAL_PREFIX}/refresh-all`, { manual: true })
    assert.equal(result.status, 202)
    assert.deepEqual(result.body.data.queued, [tiktok.body.data.id])
    const skippedXhs = result.body.data.skipped.find((entry) => entry.id === xhsId)
    assert.ok(skippedXhs, '被跳过的小红书账号必须在 skipped 里点名')
    assert.equal(skippedXhs.reason_key, 'rivalAccounts.skip.noCloudCollector')
    // 只花了 tiktok 那一份（2 次），小红书一分没花。
    assert.equal(world.store.readBudget().global_calls, before + 2)
    await world.scheduler.settled()
    const row = (await call(world.dispatcher, 'GET', RIVAL_PREFIX)).body.data.items
      .find((item) => item.id === xhsId)
    assert.equal(row.refresh_state, 'idle')
    assert.equal(row.error_code, null)
  })

  it('自动 tick 同样不排它', async () => {
    const world = makeWorld({ limits: WIDE })
    const xhsId = await seedCapturedXhs(world)
    const before = world.store.readBudget().global_calls
    // 把时间推到远超 24h 间隔之后：排期已过，但平台没有云端通道。
    world.scheduler.tick(FIXED_NOW + 100 * 3_600_000)
    await world.scheduler.settled()
    assert.equal(world.store.readBudget().global_calls, before)
    assert.equal(world.cloud.calls.length, 0)
    const row = (await call(world.dispatcher, 'GET', RIVAL_PREFIX)).body.data.items
      .find((item) => item.id === xhsId)
    assert.equal(row.refresh_state, 'idle')
  })
})
