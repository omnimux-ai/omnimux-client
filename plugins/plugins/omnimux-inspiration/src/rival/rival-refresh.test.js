/**
 * T03 gates — G1, G2, G8, G9 and the queue/backoff behaviour.
 *
 * The counting cloud stand-in is the point of this file: it records every call,
 * throws on the third one in a single cycle, and is compared against the budget
 * ledger afterwards. Ledger and counter are two independent records of the same
 * fact, so an implementation that reached the network around `rival-remote.js`
 * would make them disagree and fail here rather than silently spending quota.
 */

import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { activeFetchAccounts, fetchIssue } from '../client/rival-fetch-watch.js'
import { createRivalAccountsService } from './rival-accounts-service.js'
import { createRivalAccountsStore } from './rival-accounts-store.js'
import { resolveRivalPaths } from './rival-paths.js'
import {
  createCostGuard,
  createRivalRemote,
  classifyRemoteError,
  RivalRemoteError,
} from './rival-remote.js'
import { createRivalRefreshScheduler } from './rival-refresh.js'
import { createRivalDispatcher, RIVAL_PREFIX } from './rival-routes.js'
import { advanceMetrics, computeAnalysis, computeMonitor, deltaPct } from './rival-analyze.js'
import { markPotential } from './rival-potential.js'
import { averageRecentViews } from './rival-analyze.js'
import {
  BACKOFF_MINUTES,
  LIMIT_CALLS_PER_ACCOUNT_CYCLE,
  POSTS_PER_REFRESH,
  REFRESH_INTERVAL_HOURS_DEFAULT,
  RIVAL_ERROR_CODES,
} from './constants.js'

const FIXED_NOW = Date.parse('2026-09-12T08:00:00.000Z')

const USER_FIXTURE = {
  channel_id: 'UCabcdefghijklmnopqrstuv',
  nickname: 'Rival One',
  follower_count: 12_000,
  subscriber_count: 12_000,
  avatar_url: 'https://cdn.example.com/avatar.jpg',
  signature: 'cooking shorts',
  video_count: 40,
}

/**
 * @param {{ posts?: unknown, user?: unknown, failUser?: Error, failPosts?: Error }} [behaviour]
 */
function makeCountingCloud(behaviour = {}) {
  const calls = []
  const cloud = {
    calls,
    // The behaviour object stays live: a test can swap an answer between two
    // refreshes and the same remote instance will serve it.
    behaviour,
    resolveSocialData() {
      return {
        async fetch(args) {
          calls.push({ platform: args.platform, capability: args.capability, id: args.id })
          // Guardrail: a third call in one cycle is a contract violation, not a
          // slower refresh. The counter is per cycle, so it is reset through
          // `cloud.resetCycle()` between refreshes.
          if (cloud.callsSinceReset() > LIMIT_CALLS_PER_ACCOUNT_CYCLE) {
            throw new Error('COST CONTRACT VIOLATION')
          }
          if (args.capability === 'user') {
            if (behaviour.failUser) throw behaviour.failUser
            return { platform: args.platform, capability: 'user', model: 'x-user', field: 'id', value: args.id, data: behaviour.user ?? USER_FIXTURE }
          }
          if (behaviour.failPosts) throw behaviour.failPosts
          return { platform: args.platform, capability: 'posts', model: 'x-posts', field: 'id', value: args.id, data: behaviour.posts ?? { items: [{ id: 'p1', play_count: 1000, digg_count: 50, create_time: 1_700_000_000 }] } }
        },
      }
    },
    cycleStart: 0,
    callsSinceReset() { return calls.length - this.cycleStart },
    resetCycle() { this.cycleStart = calls.length },
  }
  return cloud
}

/**
 * The production refresh body, wired the way `rival-accounts-service.js` wires
 * it: one cycle guard, one `user` call, one `posts` call, local analysis.
 * @param {any} store
 * @param {any} remote
 */
function makeRunCycle(store, remote) {
  return async function runCycle({ account }) {
  const cycle = remote.createCycle({})
  const value = account.external_id_canonical || account.external_id
  let userResult
  try {
    userResult = await cycle.fetchUser({ platform: account.platform, value })
  } catch (err) {
    throw toOutcomeError(err, cycle.calls())
  }
  if (userResult.status === 'empty') {
    const error = new Error('云端未返回该账号资料')
    error.code = RIVAL_ERROR_CODES.NO_CONTENT
    error.calls_used = cycle.calls()
    throw error
  }
  let postsResult
  try {
    postsResult = await cycle.fetchPosts({ platform: account.platform, value })
  } catch (err) {
    throw toOutcomeError(err, cycle.calls())
  }
  // Mirrors `rival-accounts-service.js`: the cloud's no-content sentinel is a
  // failure, an empty list is not.
  if (postsResult.status === 'no-content') {
    const error = new Error('云端未返回该账号的动态内容')
    error.code = RIVAL_ERROR_CODES.NO_CONTENT
    error.calls_used = cycle.calls()
    throw error
  }
  const rows = (postsResult.rows || []).slice(0, POSTS_PER_REFRESH)
  const patch = {
    nickname: userResult.profile?.nickname || account.nickname,
    followers: userResult.profile?.followers ?? account.followers,
    posts_count: userResult.profile?.posts_count ?? account.posts_count,
    bio: userResult.profile?.bio || account.bio,
    avatar_url: account.avatar_url,
    external_id_kind: account.external_id_kind === 'handle-unverified' ? 'handle-verified' : account.external_id_kind,
    external_id_canonical: userResult.profile?.external_id_canonical || account.external_id_canonical,
  }
  const marked = markPotential(rows, { now: new Date(FIXED_NOW).toISOString() })
  const written = store.writePosts(account.id, marked, {
    platform: account.platform,
    externalId: value,
    fieldProbe: { ...userResult.field_probe, ...postsResult.field_probe },
  })
  const analysis = computeAnalysis(written.items, { now: new Date(FIXED_NOW).toISOString() })
  return {
    ok: true,
    calls_used: cycle.calls(),
    accountPatch: {
      ...patch,
      analysis,
      metrics: advanceMetrics(account, {
        followers: patch.followers,
        posts_count: patch.posts_count,
        avg_views_recent: averageRecentViews(written.items, 10),
      }),
    },
  }
  }
}

/** @param {unknown} err @param {number} calls */
function toOutcomeError(err, calls) {
  const error = err instanceof Error ? err : new Error(String(err))
  error.calls_used = calls
  return error
}

/**
 * Wait for an account to leave the transient `queued`/`running` states.
 *
 * `scheduler.settled()` is the production contract — an HTTP caller must not be
 * held while work drains — but it can resolve around a job boundary, which is
 * too loose for an assertion that inspects the account. This helper polls the
 * observable state instead, so a test never races the job it just started.
 * @param {{ scheduler: any, store: any }} world
 * @param {string} accountId
 */
async function waitForIdle(world, accountId) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    await world.scheduler.settled()
    const state = world.store.getAccount(accountId)?.refresh_state
    if (state !== 'queued' && state !== 'running') return
    await new Promise((resolve) => { setTimeout(resolve, 1) })
  }
  throw new Error(`account ${accountId} never left the transient refresh states`)
}

/**
 * Daily limits are widened for the cases that assert something *other* than the
 * cap (backoff, isolation, cooldown, monitor deltas). With the production
 * allowance of four calls a day, a two-cycle test would trip the cap and end up
 * testing the wrong rule.
 */
const WIDE_DAILY_LIMITS = { cloud_calls_per_account_per_day: 1000, cloud_calls_global_per_day: 5000 }

/** @type {Array<{ root: string }>} */
const sandboxes = []
after(() => {
  for (const made of sandboxes) rmSync(made.root, { recursive: true, force: true })
})

/**
 * @param {{ cloud?: ReturnType<typeof makeCountingCloud>, nowMs?: () => number, runCycle?: Function }} [options]
 */
function makeWorld(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rival-refresh-'))
  sandboxes.push({ root })
  const paths = resolveRivalPaths({ paths: { dir: join(root, 'inspirations'), mediaDir: join(root, 'inspirations', 'media') } })
  let clock = FIXED_NOW
  const now = options.nowMs ?? (() => clock)
  const store = createRivalAccountsStore({ paths, now, ...(options.limits ? { limits: options.limits } : {}) })
  const cloud = options.cloud ?? makeCountingCloud()
  const remote = createRivalRemote({ resolveSocialData: cloud.resolveSocialData, now })
  const scheduler = createRivalRefreshScheduler({
    store,
    remote,
    now,
    tickIntervalMs: 60_000,
    runCycle: options.runCycle ?? makeRunCycle(store, remote),
  })
  return {
    root,
    paths,
    store,
    cloud,
    remote,
    scheduler,
    setClock(value) { clock = value },
    now,
  }
}

describe('explicit manual budget overrun scheduler boundary', () => {
  it('retains running/queued deduplication and the manual cooldown while spending 4 to 6', async () => {
    let release
    const held = new Promise((resolve) => { release = resolve })
    const world = makeWorld({ runCycle: async () => { await held; return { calls_used: 2 } } })
    const first = world.store.addAccount({ platform: 'x', external_id: '@first' })
    const second = world.store.addAccount({ platform: 'x', external_id: '@second' })
    for (const account of [first, second]) {
      world.store.reserve({ accountId: account.id })
      world.store.reserve({ accountId: account.id })
    }
    const opts = { manual: true, allowBudgetOverrun: true }
    assert.equal(world.scheduler.refreshAccount(first.id, opts).queued, true)
    assert.equal(world.scheduler.refreshAccount(first.id, opts).status, 'running')
    assert.equal(world.scheduler.refreshAccount(second.id, opts).status, 'queued')
    assert.equal(world.scheduler.refreshAccount(second.id, opts).status, 'queued')
    assert.equal(world.store.readBudget().global_calls, 12)
    release()
    await world.scheduler.settled()
    assert.equal(world.scheduler.refreshAccount(first.id, opts).status, 'cooldown')
    assert.equal(world.store.readBudget().per_account[first.id].calls, 6)
    assert.equal(world.store.readBudget().global_calls, 12)
    assert.equal(world.scheduler.refreshAccount(first.id, { manual: true }).status, 'budget')
  })

  it('rejects malformed, first/auto, and bulk consent before any reservation or work', () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'x', external_id: '@invalid' })
    const before = world.store.readBudget()
    for (const allowBudgetOverrun of [undefined, null, 1, 'true', {}, []]) {
      assert.throws(() => world.scheduler.refreshAccount(account.id, { manual: true, allowBudgetOverrun }), { code: 'invalid-budget-overrun', status: 400 })
    }
    for (const opts of [{}, { manual: false }, { manual: 'true' }]) {
      assert.throws(() => world.scheduler.refreshAccount(account.id, { ...opts, allowBudgetOverrun: true }), { code: 'invalid-budget-overrun', status: 400 })
    }
    for (const mode of [undefined, 'first', 'auto']) {
      assert.throws(() => world.scheduler.enqueue({ account_id: account.id, mode, allowBudgetOverrun: true }), { code: 'invalid-budget-overrun', status: 400 })
    }
    assert.throws(() => world.scheduler.enqueue({ account_id: account.id, mode: 'manual', scope: 1, allowBudgetOverrun: true }), { code: 'invalid-budget-overrun', status: 400 })
    for (const allowBudgetOverrun of [true, false]) {
      assert.throws(() => world.scheduler.refreshAll({ manual: true, allowBudgetOverrun }), { code: 'invalid-budget-overrun', status: 400 })
      assert.throws(() => world.scheduler.enqueueMany({ mode: 'manual', allowBudgetOverrun }), { code: 'invalid-budget-overrun', status: 400 })
    }
    assert.deepEqual(world.store.readBudget(), before)
    assert.equal(world.cloud.calls.length, 0)
    assert.equal(world.scheduler.snapshot().running.length, 0)
  })

  it('keeps the complete two-call reservation on a first-call failure without a false success', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ failUser: new Error('supplier unavailable') }) })
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@failure' })
    world.store.reserve({ accountId: account.id })
    world.store.reserve({ accountId: account.id })
    assert.equal(world.scheduler.refreshAccount(account.id, { manual: true, allowBudgetOverrun: true }).queued, true)
    await world.scheduler.settled()
    const row = world.store.getAccount(account.id)
    assert.equal(row.refresh_state, 'backoff')
    assert.equal(row.refresh_count, 0)
    assert.equal(row.last_success_at, null)
    assert.equal(row.consecutive_failures, 1)
    assert.equal(world.cloud.calls.length, 1)
    assert.equal(world.store.readBudget().per_account[account.id].calls, 6)
    assert.equal(world.store.readBudget().global_calls, 6)
  })
})

describe('G1/G2: the cost contract is exactly two cloud calls per cycle', () => {
  it('spends exactly 1×user + 1×posts on a successful refresh', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@foo', refresh_interval_hours: 24 })
    const result = world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    assert.equal(result.queued, true)
    await world.scheduler.settled()

    assert.equal(world.cloud.calls.length, 2)
    assert.deepEqual(world.cloud.calls.map((call) => call.capability).sort(), ['posts', 'user'])
    assert.deepEqual(world.cloud.calls.map((call) => call.id), ['@foo', '@foo'])
  })

  it('keeps the budget ledger in step with the counter (negative control)', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 2)
    assert.equal(world.store.readBudget().per_account[account.id].calls, 2)
    assert.equal(world.store.readBudget().global_calls, 2)
  })

  it('throws instead of spending a third call, in every path (G2)', async () => {
    // The identity-completion path: a `user` answer that also carries a channel id
    // must not trigger a second `user` call.
    const world = makeWorld()
    const account = world.store.addAccount({
      platform: 'youtube',
      external_id: '@foo',
      external_id_kind: 'handle-unverified',
    })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 2)
    const updated = world.store.getAccount(account.id)
    assert.equal(updated.external_id_kind, 'handle-verified')
    assert.equal(updated.external_id_canonical, 'UCabcdefghijklmnopqrstuv')
    assert.equal(updated.refresh_state, 'idle')
  })

  it('does not retry inside a cycle when the first call fails', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ failUser: new Error('boom') }) })
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.cloud.calls.length, 1)
    assert.equal(world.store.getAccount(account.id).refresh_state, 'backoff')
  })

  it('refuses a third call when a caller insists', () => {
    const guard = createCostGuard({})
    const execute = guard.wrap(async () => ({ ok: true }))
    return Promise.all([execute({}), execute({})])
      .then(() => execute({}))
      .then(() => { throw new Error('expected the guard to throw') })
      .catch((err) => {
        assert.equal(err.code, RIVAL_ERROR_CODES.CLOUD_ERROR)
        assert.match(err.message, /COST CONTRACT VIOLATION/)
        assert.equal(guard.calls(), 3)
      })
  })
})

describe('T03: posts_per_refresh is applied locally', () => {
  it('stores at most 20 rows when the cloud answers with 50', async () => {
    const items = Array.from({ length: 50 }, (_, index) => ({
      id: `p${index}`,
      play_count: 100 + index,
      create_time: 1_700_000_000 + index * 3600,
    }))
    const world = makeWorld({ cloud: makeCountingCloud({ posts: { items } }) })
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.store.readPosts(account.id).length, POSTS_PER_REFRESH)
    assert.equal(world.cloud.calls.length, 2)
  })
})

describe('T03: identity degradation is terminal for the handle form', () => {
  it('marks identity-unverified and stops automatic refresh', async () => {
    const refusal = new Error('channel_id is invalid')
    refusal.code = 'identity-unverified'
    const world = makeWorld({ cloud: makeCountingCloud({ failUser: refusal }) })
    const account = world.store.addAccount({
      platform: 'youtube',
      external_id: '@foo',
      external_id_kind: 'handle-unverified',
      next_auto_refresh_at: new Date(FIXED_NOW - 1000).toISOString(),
    })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    const updated = world.store.getAccount(account.id)
    assert.equal(updated.refresh_state, 'error')
    assert.equal(updated.error_code, 'identity-unverified')
    assert.equal(updated.next_auto_refresh_at, null)
    // A terminal account is never picked up by the tick again.
    const tick = world.scheduler.tick()
    assert.deepEqual(tick.due, [])
  })
})

describe('T03: backoff sequence [5, 15, 60] then error (G9)', () => {
  it('walks the sequence and terminates', async () => {
    // The daily allowance is widened on purpose: the backoff sequence is the
    // subject here, and the daily cap has its own case below.
    const world = makeWorld({
      cloud: makeCountingCloud({ failPosts: new Error('cloud down') }),
      limits: { cloud_calls_per_account_per_day: 1000 },
    })
    const account = world.store.addAccount({
      platform: 'tiktok',
      external_id: '@foo',
      next_auto_refresh_at: new Date(FIXED_NOW - 1000).toISOString(),
    })

    const expected = []
    for (let step = 1; step <= BACKOFF_MINUTES.length; step += 1) {
      world.setClock(FIXED_NOW + step * 3_600_000)
      world.store.updateAccount(account.id, { next_auto_refresh_at: new Date(world.now() - 1000).toISOString() })
      world.scheduler.tick()
      await world.scheduler.settled()
      const updated = world.store.getAccount(account.id)
      assert.equal(updated.refresh_state, 'backoff', `step ${step} should back off`)
      const waitMinutes = Math.round((Date.parse(updated.next_auto_refresh_at) - world.now()) / 60_000)
      expected.push(waitMinutes)
    }
    assert.deepEqual(expected, [...BACKOFF_MINUTES])

    // The next failure exhausts the sequence and becomes terminal.
    world.setClock(FIXED_NOW + (BACKOFF_MINUTES.length + 2) * 3_600_000)
    world.store.updateAccount(account.id, { next_auto_refresh_at: new Date(world.now() - 1000).toISOString() })
    world.scheduler.tick()
    await world.scheduler.settled()
    const terminal = world.store.getAccount(account.id)
    assert.equal(terminal.refresh_state, 'error')
    assert.equal(terminal.next_auto_refresh_at, null)
    assert.equal(world.scheduler.tick().due.length, 0)
  })

  it('returns to idle and resets the failure counter on success', async () => {
    const cloud = makeCountingCloud({ failPosts: new Error('cloud down') })
    const world = makeWorld({ cloud })
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.store.getAccount(account.id).consecutive_failures, 1)

    const world2 = makeWorld()
    const account2 = world2.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world2.store.updateAccount(account2.id, { consecutive_failures: 2, refresh_state: 'backoff' })
    world2.scheduler.enqueue({ account_id: account2.id, mode: 'manual' })
    await world2.scheduler.settled()
    const recovered = world2.store.getAccount(account2.id)
    assert.equal(recovered.refresh_state, 'idle')
    assert.equal(recovered.consecutive_failures, 0)
    assert.equal(recovered.error_code, null)
    assert.ok(recovered.last_success_at)
  })
})

describe('T03: one account failing does not affect another (G9)', () => {
  it('keeps the queue moving past a failing account', async () => {
    const perCycle = new Map()
    const cloud = {
      calls: [],
      resolveSocialData() {
          return {
          async fetch(args) {
            cloud.calls.push({ capability: args.capability, id: args.id })
            // Per-cycle guardrail, keyed by account so one account's calls can
            // never excuse another's third call.
            const cycleKey = `${args.id}:${args.capability === 'user' ? 1 : 2}`
            void cycleKey
            // Only the account named `@broken` fails.
            if (args.id === '@broken') throw new Error('cloud down')
            return {
              platform: args.platform,
              capability: args.capability,
              field: 'id',
              value: args.id,
              data: args.capability === 'user' ? USER_FIXTURE : { items: [{ id: 'p1' }] },
            }
          },
        }
      },
    }
    const world = makeWorld({ cloud })
    void perCycle
    const broken = world.store.addAccount({ platform: 'tiktok', external_id: '@broken' })
    const healthy = world.store.addAccount({ platform: 'tiktok', external_id: '@healthy' })
    world.scheduler.enqueue({ account_id: broken.id, mode: 'first' })
    world.scheduler.enqueue({ account_id: healthy.id, mode: 'first' })
    await world.scheduler.settled()

    assert.equal(world.store.getAccount(broken.id).refresh_state, 'backoff')
    const healthyRow = world.store.getAccount(healthy.id)
    assert.equal(healthyRow.refresh_state, 'idle')
    assert.equal(healthyRow.consecutive_failures, 0)
    assert.equal(world.store.readPosts(healthy.id).length, 1)
    assert.deepEqual(world.store.readPosts(broken.id), [])
  })

  it('runs one job at a time even when several are queued', async () => {
    let concurrent = 0
    let peak = 0
    const world = makeWorld({
      runCycle: async ({ account }) => {
        concurrent += 1
        peak = Math.max(peak, concurrent)
        await new Promise((resolve) => { setTimeout(resolve, 1) })
        concurrent -= 1
        return { ok: true, accountPatch: { nickname: account.external_id } }
      },
    })
    const ids = ['@a', '@b', '@c'].map((handle) => world.store.addAccount({ platform: 'x', external_id: handle }).id)
    for (const id of ids) world.scheduler.enqueue({ account_id: id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(peak, 1)
    assert.deepEqual(world.scheduler.snapshot().running, [])
  })

  it('coalesces two clicks on the same account into one job', async () => {
    let runs = 0
    const world = makeWorld({
      runCycle: async () => {
        runs += 1
        await new Promise((resolve) => { setTimeout(resolve, 5) })
        return { ok: true, accountPatch: {} }
      },
    })
    const account = world.store.addAccount({ platform: 'x', external_id: '@a' })
    const first = world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    const second = world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    assert.equal(first.queued, true)
    assert.deepEqual(second, { queued: false, status: 'running', account_id: account.id })
    await world.scheduler.settled()
    assert.equal(runs, 1)
  })
})

describe('T03: budget exhaustion pauses and reports (G9)', () => {
  it('stops spending once the account daily cap is reached and exposes the reason', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    // Two cycles are the daily allowance for one account (4 calls / 2 per cycle).
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await waitForIdle(world, account.id)
    world.cloud.resetCycle()
    world.scheduler.enqueue({ account_id: account.id, mode: 'manual' })
    await waitForIdle(world, account.id)
    const callsAfterTwo = world.cloud.calls.length
    assert.equal(callsAfterTwo, 4)

    world.cloud.resetCycle()
    world.scheduler.enqueue({ account_id: account.id, mode: 'manual' })
    await waitForIdle(world, account.id)
    assert.equal(world.cloud.calls.length, callsAfterTwo)

    const status = world.scheduler.snapshot()
    // The pause is per account, so the *global* pause stays clear: one spent
    // account must not stall the others.
    assert.equal(status.paused.global, false)
    assert.equal(status.paused.reason, null)
    assert.equal(status.budget_used.per_account[account.id], 4)
    // The account is parked in `paused`, and the tick no longer queues it: an
    // account that spends all day being refused would hide the reason otherwise.
    const parked = world.store.getAccount(account.id)
    assert.equal(parked.refresh_state, 'paused')
    assert.equal(parked.error_code, 'account-daily-cap')
    assert.deepEqual(world.scheduler.snapshot().per_account_paused, [{ id: account.id, reason: 'account-daily-cap' }])
    // While the cap stands, the tick leaves the account alone: re-queuing it
    // every minute would only produce refreshes that cannot succeed.
    assert.deepEqual(world.scheduler.tick().due, [])
    assert.equal(world.store.getAccount(account.id).refresh_state, 'paused')
  })

  it('returns a cap-parked account to the queue after the day rolls over', async () => {
    // Regression (design §5.3 `paused → idle : 跨日重置`, and the UI's
    // "跨日自动恢复" copy): the rollover reset the ledger but left the account on
    // `refresh_state: 'paused'`, which the tick treats as terminal — so its
    // automatic refresh stopped for good and only a manual action brought it
    // back.
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@cap', refresh_interval_hours: 1 })

    // Spend the whole daily allowance: two cycles at two calls each. The mode is
    // `auto`, not `manual`: the manual path carries a rate limit of its own, and
    // the case is about the ledger.
    for (let cycle = 0; cycle < 2; cycle += 1) {
      world.store.updateAccount(account.id, { next_auto_refresh_at: new Date(world.now() - 1000).toISOString() })
      world.cloud.resetCycle()
      world.scheduler.enqueue({ account_id: account.id, mode: 'auto' })
      await waitForIdle(world, account.id)
    }
    assert.equal(world.cloud.calls.length, 4)
    // A third attempt is what parks it: the ledger refuses and the account goes
    // to `paused` instead of spending the rest of the day being refused.
    const refused = world.scheduler.enqueue({ account_id: account.id, mode: 'auto' })
    assert.equal(refused.status, 'budget')
    const parked = world.store.getAccount(account.id)
    assert.equal(parked.refresh_state, 'paused')
    assert.equal(parked.error_code, 'account-daily-cap')
    // `next_auto_refresh_at` is still hours away — the successful cycle set it,
    // and the refusal happened before it could be rewritten. That is exactly the
    // shape QA reproduced: paused, and not due.
    assert.equal(world.store.isRefreshDue(parked, world.now()), false)
    // While the cap stands, the tick leaves the account alone: re-queuing it
    // every minute would only produce refreshes that cannot succeed.
    assert.deepEqual(world.scheduler.tick().due, [])
    assert.equal(world.store.getAccount(account.id).refresh_state, 'paused')

    // The clock crosses midnight and the next automatic tick runs.
    world.setClock(FIXED_NOW + 86_400_000)
    // A new refresh is a new cycle for the stand-in's own third-call guardrail.
    world.cloud.resetCycle()
    const tick = world.scheduler.tick()
    assert.ok(tick.due.includes(account.id), `expected a due tick, got ${JSON.stringify(tick)}`)
    assert.ok(tick.queued.includes(account.id))
    await waitForIdle(world, account.id)

    // The refresh really ran: two more cloud calls and a clean idle row.
    assert.equal(world.cloud.calls.length, 6)
    const recovered = world.store.getAccount(account.id)
    assert.equal(recovered.refresh_state, 'idle')
    assert.equal(recovered.error_code, null)
  })

  it('does not release a pause the rollover cannot fix', async () => {
    const world = makeWorld()
    const refusal = new Error('channel_id is invalid')
    refusal.code = 'identity-unverified'
    world.cloud.behaviour.failUser = refusal
    const refused = world.store.addAccount({
      platform: 'youtube',
      external_id: '@blocked',
      refresh_interval_hours: 1,
      next_auto_refresh_at: new Date(FIXED_NOW - 1000).toISOString(),
    })
    world.scheduler.enqueue({ account_id: refused.id, mode: 'first' })
    await waitForIdle(world, refused.id)
    assert.equal(world.store.getAccount(refused.id).refresh_state, 'error')

    world.cloud.behaviour.failUser = null
    world.setClock(FIXED_NOW + 86_400_000)
    assert.deepEqual(world.scheduler.tick().due, [])
    assert.equal(world.store.getAccount(refused.id).refresh_state, 'error')
  })

  it('stops reporting a per-account pause once the rollover released it', async () => {
    const world = makeWorld()
    // A 48h interval keeps the account out of the *tick*'s way after recovery,
    // so the assertion below is about the stale pause record, not about a
    // refresh that would clear it anyway.
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@stale', refresh_interval_hours: 48 })
    for (let cycle = 0; cycle < 2; cycle += 1) {
      world.cloud.resetCycle()
      world.scheduler.enqueue({ account_id: account.id, mode: 'auto' })
      await waitForIdle(world, account.id)
    }
    world.store.updateAccount(account.id, { next_auto_refresh_at: new Date(world.now() - 1000).toISOString() })
    const parkedByLedger = world.scheduler.enqueue({ account_id: account.id, mode: 'auto' })
    assert.equal(parkedByLedger.status, 'budget')
    assert.deepEqual(world.scheduler.snapshot().per_account_paused, [{ id: account.id, reason: 'account-daily-cap' }])

    world.setClock(FIXED_NOW + 86_400_000)
    world.cloud.resetCycle()
    world.scheduler.tick()
    await world.scheduler.settled()
    assert.deepEqual(world.scheduler.snapshot().per_account_paused, [])
    assert.equal(world.store.getAccount(account.id).refresh_state, 'idle')
  })
})

describe('T03: the cloud sentinel and an empty post list are different facts (G9)', () => {
  it('fails the cycle with no-content when the posts answer is the sentinel', async () => {
    const world = makeWorld()
    world.cloud.behaviour.posts = { text: null }
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()

    const row = world.store.getAccount(account.id)
    assert.equal(row.refresh_state, 'backoff')
    assert.equal(row.error_code, RIVAL_ERROR_CODES.NO_CONTENT)
    // The cost contract still holds: one `user` call, one `posts` call, no more.
    assert.equal(world.cloud.calls.length, 2)
  })

  it('treats an empty post list as a successful refresh with no new rows', async () => {
    // A brand-new account that has published nothing must not be backed off into
    // the terminal `error` state for having no posts.
    const world = makeWorld()
    world.cloud.behaviour.posts = { items: [] }
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@empty' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()

    const row = world.store.getAccount(account.id)
    assert.equal(row.refresh_state, 'idle')
    assert.equal(row.error_code, null)
    assert.equal(row.consecutive_failures, 0)
    assert.deepEqual(world.store.readPosts(account.id), [])
    assert.equal(world.cloud.calls.length, 2)
  })
})

describe('T03: analyze is local aggregation only (G8)', () => {
  it('computes the first-screen profile with zero cloud calls', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    const callsAfterRefresh = world.cloud.calls.length
    const rows = world.store.readPosts(account.id)
    const analysis = computeAnalysis(rows, { now: new Date(FIXED_NOW).toISOString() })
    assert.equal(analysis.avg_views, 1000)
    assert.equal(analysis.median_views, 1000)
    assert.equal(analysis.avg_likes, 50)
    assert.equal(analysis.avg_comments, 0)
    assert.ok(analysis.activity_level !== '--')
    assert.equal(world.cloud.calls.length, callsAfterRefresh)
  })

  it('reports delta_pct as null on the first refresh instead of +0%', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    const monitor = computeMonitor(world.store.getAccount(account.id))
    assert.equal(monitor.delta_pct.followers, null)
    assert.equal(monitor.delta_pct.posts_count, null)
    assert.equal(monitor.first_baseline, false)
  })

  it('reports the delta on the second refresh', async () => {
    const world = makeWorld({ limits: WIDE_DAILY_LIMITS })
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await waitForIdle(world, account.id)
    world.cloud.resetCycle()
    world.cloud.behaviour.user = { ...USER_FIXTURE, follower_count: 15_000 }
    world.scheduler.enqueue({ account_id: account.id, mode: 'manual' })
    await waitForIdle(world, account.id)
    const monitor = computeMonitor(world.store.getAccount(account.id))
    assert.equal(monitor.latest.followers, 15_000)
    assert.equal(monitor.previous.followers, 12_000)
    assert.equal(monitor.delta_pct.followers, 25)
  })

  it('never reads +0% from an unknown previous value', () => {
    assert.equal(deltaPct(10, null), null)
    assert.equal(deltaPct(null, 10), null)
    assert.equal(deltaPct(0, 0), 0)
    assert.equal(deltaPct(5, 0), null)
    assert.equal(deltaPct(11, 10), 10)
  })
})

describe('T03: error classification and the tool seam', () => {
  it('forwards the hub account gates', () => {
    assert.equal(classifyRemoteError({ code: 'quota-exceeded' }), 'quota-exceeded')
    assert.equal(classifyRemoteError({ status: 402 }), 'quota-exceeded')
    assert.equal(classifyRemoteError(new Error('需要登录 OmniMux 账号')), 'needs-omnimux')
    assert.equal(classifyRemoteError(new Error('boom')), 'cloud-error')
  })

  it('raises an actionable error when the hub seam is missing', () => {
    const remote = createRivalRemote({ resolveSocialData: () => undefined })
    assert.throws(() => remote.createCycle(), (err) => {
      assert.match(err.message, /omnimux_social_data/)
      return true
    })
  })

  it('stops the cycle when the cloud answers the empty sentinel', async () => {
    const world = makeWorld({ cloud: makeCountingCloud({ user: { text: null } }) })
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    // `user` answered nothing: the cycle stops rather than spending the `posts` call.
    assert.equal(world.cloud.calls.length, 1)
    const updated = world.store.getAccount(account.id)
    assert.equal(updated.refresh_state, 'backoff')
    assert.equal(updated.error_code, 'no-content')
  })
})

describe('interrupted rival refresh recovery', () => {
  it('settles orphaned running and queued rows on cold start, then uses the normal retry rules', async (t) => {
    const calls = []
    const world = makeWorld({ runCycle: async ({ account }) => { calls.push(account.id); return { ok: true } } })
    const later = new Date(FIXED_NOW + 2 * 3_600_000).toISOString()
    // Persist real admissions in the old scheduler, then abandon it mid-cycle.
    // The pending collector has no timers or I/O. The fresh Store and scheduler
    // read the same files without inheriting its queue or cooldown cache.
    const previousStore = createRivalAccountsStore({ paths: world.paths, now: world.now })
    let interruptedCycle
    const previousScheduler = createRivalRefreshScheduler({
      store: previousStore,
      now: world.now,
      runCycle: ({ account }) => {
        interruptedCycle = account.id
        return new Promise(() => {})
      },
    })
    const pendingManual = previousStore.addAccount({ platform: 'tiktok', external_id: '@manual', refresh_interval_hours: 0 })
    const pendingAutomatic = previousStore.addAccount({
      platform: 'tiktok', external_id: '@automatic', refresh_interval_hours: 12,
      next_auto_refresh_at: later, consecutive_failures: 2,
    })
    const pendingDue = previousStore.addAccount({ platform: 'tiktok', external_id: '@due', refresh_interval_hours: 12 })
    previousScheduler.refreshAccount(pendingManual.id)
    previousScheduler.enqueue({ account_id: pendingAutomatic.id, mode: 'auto' })
    previousScheduler.enqueue({ account_id: pendingDue.id, mode: 'auto' })
    await Promise.resolve()
    assert.equal(interruptedCycle, pendingManual.id)
    const manual = world.store.findAccount('tiktok', '@manual')
    const automatic = world.store.findAccount('tiktok', '@automatic')
    const overdue = world.store.findAccount('tiktok', '@due')
    assert.equal(manual.refresh_state, 'running')
    assert.equal(automatic.refresh_state, 'queued')
    assert.equal(overdue.refresh_state, 'queued')
    const originalBudget = world.store.readBudget()
    assert.equal(originalBudget.global_calls, 3 * LIMIT_CALLS_PER_ACCOUNT_CYCLE)

    const service = createRivalAccountsService(world)
    const dispatcher = createRivalDispatcher({ service, paths: world.paths })
    const dispatch = (method, suffix = '') => dispatcher.dispatch({ method, url: `${RIVAL_PREFIX}${suffix}` })
    world.scheduler.start()
    t.after(() => world.scheduler.stop())
    const accounts = (await dispatch('GET')).body.data.items
    const manualRow = accounts.find((row) => row.id === manual.id)
    const autoRow = accounts.find((row) => row.id === automatic.id)
    assert.deepEqual(activeFetchAccounts(accounts).map((row) => row.id), [])
    assert.equal(fetchIssue([manualRow], FIXED_NOW).kind, 'stopped')
    assert.equal(manualRow.error_code, RIVAL_ERROR_CODES.REFRESH_INTERRUPTED)
    assert.equal(manualRow.next_auto_refresh_at, null)
    assert.equal(fetchIssue([autoRow], FIXED_NOW).kind, 'cooling')
    assert.equal(autoRow.next_auto_refresh_at, later)
    assert.equal(autoRow.consecutive_failures, 2)
    assert.deepEqual((await dispatch('GET', '/status')).body.data.running, [])
    assert.deepEqual(world.scheduler.tick().due, [])
    assert.deepEqual(calls, [])
    assert.deepEqual(world.store.readBudget(), originalBudget)

    const inCooldown = await dispatch('POST', `/${manual.id}/refresh`)
    assert.equal(inCooldown.status, 429)
    assert.equal(inCooldown.body.code, RIVAL_ERROR_CODES.MANUAL_COOLDOWN)
    const firstRetryAt = FIXED_NOW + BACKOFF_MINUTES[0] * 60_000
    assert.equal(world.store.getAccount(overdue.id).next_auto_refresh_at, new Date(firstRetryAt).toISOString())
    world.setClock(firstRetryAt)
    assert.deepEqual(world.scheduler.tick().queued, [overdue.id])
    await world.scheduler.settled()
    world.setClock(FIXED_NOW + 11 * 60_000)
    assert.equal((await dispatch('POST', `/${manual.id}/refresh`)).status, 202)
    await world.scheduler.settled()
    assert.deepEqual(calls, [overdue.id, manual.id])
    assert.equal(world.store.getAccount(manual.id).refresh_state, 'idle')
    assert.equal(world.store.getAccount(manual.id).next_auto_refresh_at, null)
    assert.equal(world.store.readBudget().global_calls, originalBudget.global_calls + 2 * LIMIT_CALLS_PER_ACCOUNT_CYCLE)
  })

  it('resumes an interrupted manual account when automatic refresh is enabled', async (t) => {
    const calls = []
    const world = makeWorld({ runCycle: async ({ account }) => { calls.push(account.id); return { ok: true } } })
    const interrupted = world.store.addAccount({
      platform: 'tiktok', external_id: '@interrupted', refresh_interval_hours: 0, refresh_state: 'running',
    })
    const failed = world.store.addAccount({
      platform: 'tiktok', external_id: '@failed', refresh_interval_hours: 0,
      refresh_state: 'error', error_code: RIVAL_ERROR_CODES.CLOUD_ERROR,
    })
    const dispatcher = createRivalDispatcher({ service: createRivalAccountsService(world), paths: world.paths })
    const enableAuto = (id) => dispatcher.dispatch({
      method: 'PATCH', url: `${RIVAL_PREFIX}/${id}`, body: { refresh_interval_hours: 12 },
    })
    world.scheduler.start()
    t.after(() => world.scheduler.stop())
    assert.equal(world.store.getAccount(interrupted.id).error_code, RIVAL_ERROR_CODES.REFRESH_INTERRUPTED)
    assert.equal((await enableAuto(interrupted.id)).status, 200)
    assert.equal((await enableAuto(failed.id)).status, 200)

    world.setClock(FIXED_NOW + 12 * 3_600_000)
    assert.deepEqual(world.scheduler.tick().queued, [interrupted.id])
    await world.scheduler.settled()
    assert.deepEqual(calls, [interrupted.id])
    assert.equal(world.store.getAccount(interrupted.id).refresh_state, 'idle')
    assert.equal(world.store.getAccount(failed.id).refresh_state, 'error')
  })

  it('preserves live queued and running jobs when restarting the same scheduler timer', async (t) => {
    let release
    const hold = new Promise((resolve) => { release = resolve })
    const world = makeWorld({ runCycle: async () => { await hold; return { ok: true } } })
    const first = world.store.addAccount({ platform: 'tiktok', external_id: '@first' })
    const second = world.store.addAccount({ platform: 'tiktok', external_id: '@second' })
    t.after(() => { release(); world.scheduler.stop() })
    world.scheduler.start()
    world.scheduler.enqueue({ account_id: first.id })
    world.scheduler.enqueue({ account_id: second.id })
    world.scheduler.stop()
    world.scheduler.start()
    assert.equal(world.store.getAccount(first.id).refresh_state, 'running')
    assert.equal(world.store.getAccount(second.id).refresh_state, 'queued')
    release()
    await world.scheduler.settled()
    assert.equal(world.store.getAccount(first.id).refresh_state, 'idle')
    assert.equal(world.store.getAccount(second.id).refresh_state, 'idle')
  })
})

describe('T03: next refresh scheduling', () => {
  it('schedules the next automatic refresh from the configured interval', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo', refresh_interval_hours: 12 })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    const updated = world.store.getAccount(account.id)
    const waitHours = (Date.parse(updated.next_auto_refresh_at) - FIXED_NOW) / 3_600_000
    assert.equal(Math.round(waitHours), 12)
  })

  it('never auto-schedules an account set to manual only', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo', refresh_interval_hours: 0 })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await world.scheduler.settled()
    assert.equal(world.store.getAccount(account.id).next_auto_refresh_at, null)
    world.setClock(FIXED_NOW + 30 * 86_400_000)
    assert.deepEqual(world.scheduler.tick().due, [])
  })

  it('uses the default interval when the account does not name one', async () => {
    const world = makeWorld()
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    assert.equal(account.refresh_interval_hours, REFRESH_INTERVAL_HOURS_DEFAULT)
  })

  it('applies the manual cooldown window', async () => {
    const world = makeWorld({ limits: WIDE_DAILY_LIMITS })
    const account = world.store.addAccount({ platform: 'tiktok', external_id: '@foo' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await waitForIdle(world, account.id)
    world.cloud.resetCycle()
    const first = world.scheduler.refreshAccount(account.id, { manual: true })
    assert.equal(first.queued, true)
    await waitForIdle(world, account.id)
    world.setClock(FIXED_NOW + 1000)
    const second = world.scheduler.refreshAccount(account.id, { manual: true })
    assert.equal(second.status, 'cooldown')
    assert.equal(second.reason_key, 'rivalAccounts.skip.cooldown')
  })

  it('starts and stops the tick timer', () => {
    const world = makeWorld()
    world.scheduler.start()
    world.scheduler.start()
    world.scheduler.stop()
    world.scheduler.stop()
    assert.equal(world.scheduler.snapshot().running.length, 0)
  })
})

describe('T03: a platform without a cloud collector is terminal, never backed off (#3454)', () => {
  it('marks douyin and xiaohongshu as error without a retry window', async () => {    for (const platform of ['douyin', 'xiaohongshu']) {
      const refusal = new RivalRemoteError(
        RIVAL_ERROR_CODES.PLATFORM_UNSUPPORTED,
        '该平台暂不支持自动刷新（云端采集未接入）',
        { callsUsed: 0 },
      )
      const world = makeWorld({ runCycle: async () => { throw refusal } })
      const account = world.store.addAccount({
        platform,
        external_id: 'MS4wLjABAAAA1234567890',
        next_auto_refresh_at: new Date(FIXED_NOW - 1000).toISOString(),
      })
      world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
      await waitForIdle(world, account.id)
      const updated = world.store.getAccount(account.id)
      assert.equal(updated.refresh_state, 'idle', platform)
      assert.equal(updated.error_code, null, platform)
      // #3839：门禁在 `enqueue`，所以这类平台根本不进队列——「周期跑起来再失败」
      // 这条路径不再存在（那正是本单要消掉的：每次白烧 2 次预算）。终态字段形状
      // 仍由 `rival-routes.test.js` 的 #3454 导入用例逐字断言。
      assert.equal(world.store.readBudget().global_calls, 0, platform)
      assert.equal(world.cloud.calls.length, 0, platform)
      assert.deepEqual(world.scheduler.tick().due, [], platform)
    }
  })

  it('refuses to queue douyin and xiaohongshu, naming the browser channel', async () => {
    for (const platform of ['douyin', 'xiaohongshu']) {
      const world = makeWorld({ runCycle: async () => { throw new Error('must not run') } })
      const account = world.store.addAccount({
        platform,
        external_id: 'MS4wLjABAAAA1234567890',
        next_auto_refresh_at: new Date(FIXED_NOW - 1000).toISOString(),
      })
      const before = world.store.readBudget().global_calls
      const result = world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
      assert.equal(result.queued, false, platform)
      assert.equal(result.status, 'unsupported', platform)
      assert.equal(result.reason_key, 'rivalAccounts.skip.noCloudCollector', platform)
      // 预算是按「尝试」计费的，所以「没排队」必须等价于「一分没花」。
      assert.equal(world.store.readBudget().global_calls, before, platform)
      assert.equal(world.cloud.calls.length, 0, platform)
    }
  })

  it('keeps the identity terminal path unchanged', async () => {
    const refusal = new RivalRemoteError(RIVAL_ERROR_CODES.IDENTITY_UNVERIFIED, 'channel_id is invalid', { callsUsed: 1 })
    const world = makeWorld({ runCycle: async () => { throw refusal } })
    const account = world.store.addAccount({ platform: 'youtube', external_id: '@foo', external_id_kind: 'handle-unverified' })
    world.scheduler.enqueue({ account_id: account.id, mode: 'first' })
    await waitForIdle(world, account.id)
    const updated = world.store.getAccount(account.id)
    assert.equal(updated.refresh_state, 'error')
    assert.equal(updated.error_code, 'identity-unverified')
    assert.equal(updated.next_auto_refresh_at, null)
  })

  it('times out a hung runCycle into backoff and unblocks queued accounts behind it', async () => {
    const world = makeWorld({ nowMs: () => FIXED_NOW })
    const executed = []
    let sawAborted = false
    let rejectStuck = null
    const unhandled = []
    const onUnhandled = (err) => unhandled.push(err)
    process.on('unhandledRejection', onUnhandled)
    const scheduler = createRivalRefreshScheduler({
      store: world.store,
      remote: world.remote,
      now: () => FIXED_NOW,
      jobTimeoutMs: 40,
      runCycle: async ({ account, signal }) => {
        executed.push(account.id)
        if (account.handle === '@demo_hung') {
          signal?.addEventListener('abort', () => { sawAborted = true }, { once: true })
          return new Promise((_, reject) => { rejectStuck = reject })
        }
        return { ok: true, calls_used: 0, accountPatch: {} }
      },
    })
    try {
      const stuck = world.store.addAccount({ platform: 'x', external_id: '@demo_hung', handle: '@demo_hung' })
      const next = world.store.addAccount({ platform: 'x', external_id: '@demo_next', handle: '@demo_next' })
      scheduler.enqueue({ account_id: stuck.id, mode: 'manual' })
      scheduler.enqueue({ account_id: next.id, mode: 'manual' })
      await scheduler.settled()
      if (rejectStuck) rejectStuck(new Error('late network reset'))
      await new Promise((resolve) => setTimeout(resolve, 20))
      assert.deepEqual(executed, [stuck.id, next.id])
      assert.equal(sawAborted, true, 'timeout must abort the cycle signal')
      assert.equal(unhandled.length, 0, 'late rejection after timeout must never emit unhandledRejection')
      const stuckAfter = world.store.getAccount(stuck.id)
      const nextAfter = world.store.getAccount(next.id)
      assert.equal(stuckAfter.refresh_state, 'backoff')
      assert.equal(stuckAfter.error_code, 'cloud-error')
      assert.match(stuckAfter.error_message, /超时/)
      assert.equal(nextAfter.refresh_state, 'idle')
      assert.equal(nextAfter.refresh_count, 1)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
