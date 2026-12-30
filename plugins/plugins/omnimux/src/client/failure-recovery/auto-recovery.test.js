import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  DEFAULT_CONSERVATIVE_COOLDOWN_MS,
  createCooldownController,
  resolveRateLimitCooldown,
  runQuotaRecheck,
} from './auto-recovery.js'

function createFakeClock(start = 10_000) {
  let now = start
  let nextId = 1
  const timers = new Map()
  return {
    nowFn: () => now,
    setIntervalFn(fn, ms) {
      const id = nextId++
      timers.set(id, { fn, ms, nextAt: now + ms })
      return id
    },
    clearIntervalFn(id) {
      timers.delete(id)
    },
    activeCount: () => timers.size,
    advance(ms) {
      const target = now + ms
      while (true) {
        let earliest = null
        for (const [id, entry] of timers) {
          if (entry.nextAt <= target && (!earliest || entry.nextAt < earliest.entry.nextAt)) {
            earliest = { id, entry }
          }
        }
        if (!earliest) break
        now = earliest.entry.nextAt
        earliest.entry.nextAt += earliest.entry.ms
        earliest.entry.fn()
      }
      now = target
    },
  }
}

describe('resolveRateLimitCooldown', () => {
  it('uses upstream retryAfterMs when available and conservative fallback only for RATE_LIMIT/429', () => {
    assert.deepEqual(
      resolveRateLimitCooldown({ category: 'rate_limit', retryAfterMs: 4200, code: 'RATE_LIMIT', status: 429 }),
      { totalMs: 4200, source: 'upstream' },
    )
    assert.deepEqual(
      resolveRateLimitCooldown({ category: 'rate_limit', retryAfterMs: null, code: 'RATE_LIMIT', status: null }),
      { totalMs: DEFAULT_CONSERVATIVE_COOLDOWN_MS, source: 'conservative' },
    )
    assert.deepEqual(
      resolveRateLimitCooldown({ category: 'rate_limit', retryAfterMs: null, code: 'SERVER', status: 429 }),
      { totalMs: DEFAULT_CONSERVATIVE_COOLDOWN_MS, source: 'conservative' },
    )
    assert.equal(resolveRateLimitCooldown({ category: 'rate_limit', retryAfterMs: null, code: 'SERVER', status: 500 }), null)
    assert.equal(resolveRateLimitCooldown({ category: 'quota', retryAfterMs: 5000, code: 'QUOTA', status: 402 }), null)
  })
})

describe('createCooldownController', () => {
  it('ticks deterministically, expires strictly once, and clears its interval', () => {
    const clock = createFakeClock()
    const snaps = []
    let expired = 0
    const ctrl = createCooldownController({
      totalMs: 3000,
      source: 'upstream',
      tickMs: 500,
      nowFn: clock.nowFn,
      setIntervalFn: clock.setIntervalFn,
      clearIntervalFn: clock.clearIntervalFn,
      onTick: (s) => snaps.push(s),
      onExpire: () => { expired += 1 },
    })

    ctrl.start()
    assert.equal(snaps[0].status, 'running')
    assert.equal(snaps[0].remainingSec, 3)
    assert.equal(clock.activeCount(), 1)

    clock.advance(1000)
    assert.equal(snaps.at(-1).remainingMs, 2000)
    assert.equal(expired, 0)

    clock.advance(5000)
    assert.equal(expired, 1)
    assert.equal(snaps.at(-1).status, 'expired')
    assert.equal(snaps.at(-1).progressPct, 100)
    assert.equal(clock.activeCount(), 0)

    ctrl.start()
    clock.advance(5000)
    assert.equal(expired, 1)
  })

  it('pauses and resumes from remaining duration without drifting or double-firing', () => {
    const clock = createFakeClock()
    let expired = 0
    const ctrl = createCooldownController({
      totalMs: 4000,
      source: 'conservative',
      tickMs: 500,
      nowFn: clock.nowFn,
      setIntervalFn: clock.setIntervalFn,
      clearIntervalFn: clock.clearIntervalFn,
      onExpire: () => { expired += 1 },
    })

    ctrl.start()
    clock.advance(1500)
    ctrl.pause()
    assert.equal(ctrl.getSnapshot().status, 'paused')
    assert.equal(ctrl.getSnapshot().remainingMs, 2500)
    assert.equal(clock.activeCount(), 0)

    clock.advance(10_000)
    assert.equal(expired, 0)
    assert.equal(ctrl.getSnapshot().remainingMs, 2500)

    ctrl.resume()
    assert.equal(ctrl.getSnapshot().status, 'running')
    clock.advance(2000)
    assert.equal(expired, 0)
    clock.advance(500)
    assert.equal(expired, 1)
    assert.equal(clock.activeCount(), 0)
  })

  it('permanently suppresses onExpire after cancel()', () => {
    const clock = createFakeClock()
    let expired = 0
    const ctrl = createCooldownController({
      totalMs: 2000,
      tickMs: 250,
      nowFn: clock.nowFn,
      setIntervalFn: clock.setIntervalFn,
      clearIntervalFn: clock.clearIntervalFn,
      onExpire: () => { expired += 1 },
    })

    ctrl.start()
    clock.advance(500)
    ctrl.cancel()
    assert.equal(ctrl.getSnapshot().status, 'cancelled')
    assert.equal(clock.activeCount(), 0)

    ctrl.resume()
    clock.advance(10_000)
    assert.equal(expired, 0)
  })
})

describe('runQuotaRecheck', () => {
  it('classifies recovered, still-insufficient, auth-required, unavailable, stale, and error cleanly', async () => {
    assert.deepEqual(await runQuotaRecheck({}), { outcome: 'unavailable' })
    assert.deepEqual(await runQuotaRecheck({ ensureQuota: async () => ({ ok: true }) }), { outcome: 'recovered' })
    assert.deepEqual(await runQuotaRecheck({ ensureQuota: async () => ({ ok: false, reason: 'quota' }) }), { outcome: 'still-insufficient' })
    assert.deepEqual(await runQuotaRecheck({ ensureQuota: async () => ({ ok: false, reason: 'auth' }) }), { outcome: 'auth-required' })
    assert.deepEqual(await runQuotaRecheck({ ensureQuota: async () => ({ ok: true }), isStillCurrent: () => false }), { outcome: 'stale' })
    assert.deepEqual(await runQuotaRecheck({ ensureQuota: async () => { throw new Error('network') } }), { outcome: 'error' })
  })
})
