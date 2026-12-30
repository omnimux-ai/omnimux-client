/**
 * Pure cooldown timer and quota-recheck helpers for `TurnFailureRecoveryCard`.
 * Keeps countdown cancellation and single-shot expiry deterministic under fake clocks.
 */

export const DEFAULT_CONSERVATIVE_COOLDOWN_MS = 15_000
export const COOLDOWN_TICK_MS = 250

/**
 * Determine whether a classified failure warrants a cooldown auto-resume timer.
 * Uses upstream `retryAfterMs` when present; falls back to a conservative cooldown
 * only for explicit `RATE_LIMIT` / HTTP 429 failures without fabricating quota values.
 * @param {{ category?: string, retryAfterMs?: number | null, code?: string, status?: number | null } | null | undefined} info
 * @returns {{ totalMs: number, source: 'upstream' | 'conservative' } | null}
 */
export function resolveRateLimitCooldown(info) {
  if (!info || info.category !== 'rate_limit') return null
  if (typeof info.retryAfterMs === 'number' && Number.isFinite(info.retryAfterMs) && info.retryAfterMs > 0) {
    return { totalMs: Math.round(info.retryAfterMs), source: 'upstream' }
  }
  if (info.code === 'RATE_LIMIT' || info.status === 429) {
    return { totalMs: DEFAULT_CONSERVATIVE_COOLDOWN_MS, source: 'conservative' }
  }
  return null
}

/**
 * Create a pauseable, single-shot countdown controller bound to a failure generation.
 * Calling `cancel()` permanently suppresses `onExpire()`.
 */
export function createCooldownController({
  totalMs,
  source = 'conservative',
  tickMs = COOLDOWN_TICK_MS,
  onTick,
  onExpire,
  setIntervalFn = globalThis.setInterval,
  clearIntervalFn = globalThis.clearInterval,
  nowFn = Date.now,
} = {}) {
  const safeTotalMs = typeof totalMs === 'number' && Number.isFinite(totalMs) && totalMs > 0
    ? Math.round(totalMs)
    : DEFAULT_CONSERVATIVE_COOLDOWN_MS
  const safeTickMs = typeof tickMs === 'number' && Number.isFinite(tickMs) && tickMs > 0
    ? Math.round(tickMs)
    : COOLDOWN_TICK_MS

  /** @type {'idle' | 'running' | 'paused' | 'expired' | 'cancelled'} */
  let status = 'idle'
  let remainingMs = safeTotalMs
  let endAt = 0
  let timerId = null
  let fired = false

  function stopTimer() {
    if (timerId !== null) {
      if (typeof clearIntervalFn === 'function') clearIntervalFn(timerId)
      timerId = null
    }
  }

  function getSnapshot() {
    const clamped = Math.max(0, Math.min(safeTotalMs, Math.round(remainingMs)))
    return {
      status,
      source,
      totalMs: safeTotalMs,
      remainingMs: clamped,
      remainingSec: Math.ceil(clamped / 1000),
      progressPct: Math.min(100, Math.max(0, Math.round(((safeTotalMs - clamped) / safeTotalMs) * 100))),
    }
  }

  function expireOnce() {
    if (fired || status === 'cancelled') return
    stopTimer()
    remainingMs = 0
    status = 'expired'
    fired = true
    onTick?.(getSnapshot())
    onExpire?.()
  }

  function handleTick() {
    if (status !== 'running' || fired) return
    remainingMs = Math.max(0, endAt - nowFn())
    if (remainingMs <= 0) {
      expireOnce()
      return
    }
    onTick?.(getSnapshot())
  }

  function beginInterval() {
    endAt = nowFn() + remainingMs
    status = 'running'
    if (typeof setIntervalFn === 'function') {
      timerId = setIntervalFn(handleTick, safeTickMs)
    }
    onTick?.(getSnapshot())
  }

  return Object.freeze({
    getSnapshot,
    start() {
      if (status === 'running' || status === 'expired' || status === 'cancelled') return
      if (remainingMs <= 0) {
        expireOnce()
        return
      }
      beginInterval()
    },
    pause() {
      if (status !== 'running') return
      remainingMs = Math.max(0, endAt - nowFn())
      stopTimer()
      status = 'paused'
      onTick?.(getSnapshot())
    },
    resume() {
      if (status !== 'paused') return
      if (remainingMs <= 0) {
        expireOnce()
        return
      }
      beginInterval()
    },
    cancel() {
      if (status === 'cancelled') return
      stopTimer()
      status = 'cancelled'
      fired = true
    },
  })
}

/**
 * Run a single quota recheck against `ensureQuota({ userInitiated: true })`
 * and classify the outcome without triggering retry loops when balance is still low.
 * @param {{ ensureQuota?: Function, isStillCurrent?: () => boolean }} [options]
 * @returns {Promise<{ outcome: 'unavailable' | 'stale' | 'recovered' | 'still-insufficient' | 'auth-required' | 'error' }>}
 */
export async function runQuotaRecheck({ ensureQuota, isStillCurrent = () => true } = {}) {
  if (typeof ensureQuota !== 'function') {
    return { outcome: 'unavailable' }
  }
  try {
    const res = await ensureQuota({ userInitiated: true })
    if (!isStillCurrent()) return { outcome: 'stale' }
    if (res?.ok === true) return { outcome: 'recovered' }
    if (res?.reason === 'quota') return { outcome: 'still-insufficient' }
    if (res?.reason === 'auth') return { outcome: 'auth-required' }
    return { outcome: 'error' }
  } catch {
    if (!isStillCurrent()) return { outcome: 'stale' }
    return { outcome: 'error' }
  }
}
