import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import {
  AUTH_GATE_POLICY,
  AUTH_GLOBAL_KEY,
  MAX_INTENTS,
  cancel,
  ensureLogin,
  getSnapshot,
  installAuthGlobal,
  resetAuthGate,
  retry,
  setRuntimeChoiceReader,
  subscribe,
} from './auth-gate.js'
import { describeLoginGate } from './login-gate-view.js'
import { getStatus, logout, peekStatusCache, rememberLoggedInStatus, resetStatusCache } from './api-auth.js'
import { runLogin } from './use-omnimux-auth.js'
import { getForcedWorkbenchFocus, withForcedWorkbenchFocus } from './workbench/forced-focus.js'

/**
 * A controllable fake device flow. `start()` drives the gate into `waiting`
 * synchronously; the test then drives the outcome by calling the captured
 * `onSuccess` / `onState`. No timers, no fetch, no `window`.
 */
function makeRunLogin() {
  let captured = null
  let count = 0
  const fn = (opts) => {
    count += 1
    captured = opts
    return {
      start() {
        captured.onState('starting')
        captured.onState('waiting', {
          flow_id: 'flow-1',
          user_code: 'ABCD',
          verification_url: 'https://verify.example/dev',
          interval: 5,
        })
      },
      stop() {},
      cancel() {},
    }
  }
  return { fn, captured: () => captured, count: () => count }
}

/**
 * @param {{
 *   loggedIn?: boolean
 *   peek?: { ok: boolean, status: number, body: any } | null
 *   getStatus?: (verify?: boolean) => Promise<{ ok: boolean, status: number, body: any }>
 *   delayMs?: number
 * }} [opts]
 * @returns {{
 *   win: {},
 *   gate: any,
 *   run: ReturnType<typeof makeRunLogin>,
 *   getStatusCallCount: () => number,
 * }}
 */
function install({ loggedIn = false, peek, getStatus } = {}) {
  const win = {}
  const run = makeRunLogin()
  let getStatusCallCount = 0
  const countedStatus = async (verify) => {
    getStatusCallCount += 1
    if (getStatus) return getStatus(verify)
    return { ok: true, status: 200, body: { logged_in: loggedIn, username: 'ada' } }
  }
  const overrides = {
    getStatus: countedStatus,
    runLogin: run.fn,
  }
  if (peek !== undefined) overrides.peekCache = () => peek
  installAuthGlobal(win, overrides)
  resetAuthGate()
  return {
    win,
    gate: win[AUTH_GLOBAL_KEY],
    run,
    getStatusCallCount: () => getStatusCallCount,
  }
}

function recordGateFrames() {
  const phases = []
  const unsub = subscribe(() => {
    const snap = getSnapshot()
    phases.push({
      phase: snap.phase,
      visible: describeLoginGate(snap).visible,
    })
  })
  return {
    phases,
    stop() { unsub() },
  }
}

describe('auth-gate store', () => {
  it('installs window.__omnimuxAuth idempotently', () => {
    const win = {}
    const a = installAuthGlobal(win, { getStatus: async () => ({ status: 200, body: {} }), runLogin: makeRunLogin().fn })
    const b = installAuthGlobal(win)
    assert.equal(a, b)
    assert.equal(win[AUTH_GLOBAL_KEY], a)
    assert.equal(typeof a.ensureLogin, 'function')
    assert.equal(typeof a.cancel, 'function')
    assert.equal(typeof a.subscribe, 'function')
    assert.equal(typeof a.getSnapshot, 'function')
  })

  it('short path: already logged in → onSuccess immediately, gate stays closed', async () => {
    const { gate, run } = install({ loggedIn: true })
    let resolved = null
    await gate.ensureLogin({ reason: 'x', onSuccess: (p) => { resolved = p } })
    assert.equal(resolved?.username, 'ada')
    assert.equal(getSnapshot().phase, 'closed')
    assert.equal(run.captured(), null, 'no device flow was started')
  })

  it('not logged in → opens the marketing prompt (device flow waits for CTA)', async () => {
    const { gate, run } = install({ loggedIn: false })
    await gate.ensureLogin({ reason: 'x', onSuccess: () => {} })
    const state = getSnapshot()
    assert.equal(state.phase, 'prompt')
    assert.equal(state.reason, 'x')
    assert.equal(run.count(), 0, 'device flow must not start until the CTA')
  })

  it('CTA begin() starts the device handshake and reaches waiting', async () => {
    const { gate, run } = install({ loggedIn: false })
    await gate.ensureLogin({ reason: 'x', onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
    gate.begin()
    const state = getSnapshot()
    assert.equal(state.phase, 'waiting')
    assert.equal(state.user_code, 'ABCD')
    assert.equal(state.verification_url, 'https://verify.example/dev')
    assert.equal(run.count(), 1)
  })

  it('single-gate: a second intent enqueues without re-opening the flow', async () => {
    const { gate, run } = install({ loggedIn: false })
    await gate.ensureLogin({ reason: 'a', onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
    assert.equal(run.count(), 0)
    // Second call while the gate is open: only enqueue, no second start.
    await gate.ensureLogin({ reason: 'b', onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
    assert.equal(run.count(), 0, 'the device flow must not start for a queued intent')
    gate.begin()
    assert.equal(getSnapshot().phase, 'waiting')
    assert.equal(run.count(), 1, 'the device flow must not restart for a queued intent')
  })

  it('poll success → resolveAll(profile) resumes every queued intent', async () => {
    const { gate, run } = install({ loggedIn: false })
    const seen = []
    await gate.ensureLogin({ reason: 'a', onSuccess: (p) => { seen.push({ kind: 'a', p }) } })
    await gate.ensureLogin({ reason: 'b', onSuccess: (p) => { seen.push({ kind: 'b', p }) } })
    gate.begin()
    run.captured().onSuccess({ logged_in: true, username: 'ada' })
    assert.deepEqual(seen, [
      { kind: 'a', p: { logged_in: true, username: 'ada' } },
      { kind: 'b', p: { logged_in: true, username: 'ada' } },
    ])
    assert.equal(getSnapshot().phase, 'closed')
  })

  it('cancel → every intent onCancel, gate closes', async () => {
    const { gate } = install({ loggedIn: false })
    const cancelled = []
    await gate.ensureLogin({ reason: 'a', onCancel: (r) => { cancelled.push(['a', r]) } })
    await gate.ensureLogin({ reason: 'b', onCancel: (r) => { cancelled.push(['b', r]) } })
    cancel('cancelled')
    assert.deepEqual(cancelled, [['a', 'cancelled'], ['b', 'cancelled']])
    assert.equal(getSnapshot().phase, 'closed')
  })

  it('denied → intents rejected, gate shows denied; retry re-opens the handshake', async () => {
    const { gate, run } = install({ loggedIn: false })
    const cancelled = []
    await gate.ensureLogin({ reason: 'a', onCancel: (r) => { cancelled.push(r) } })
    gate.begin()
    run.captured().onState('denied', { detail: 'nope' })
    assert.deepEqual(cancelled, ['denied'])
    assert.equal(getSnapshot().phase, 'denied')
    retry()
    assert.equal(getSnapshot().phase, 'waiting')
  })

  it('expired → intents rejected, gate shows expired', async () => {
    const { gate, run } = install({ loggedIn: false })
    const cancelled = []
    await gate.ensureLogin({ onCancel: (r) => { cancelled.push(r) } })
    gate.begin()
    run.captured().onState('expired', { detail: 'late' })
    assert.deepEqual(cancelled, ['expired'])
    assert.equal(getSnapshot().phase, 'expired')
  })

  it('keeps one poll in flight and completes first-run sign-in from the retried flow', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
    const previousWindow = globalThis.window
    globalThis.window = { setInterval, clearInterval, setTimeout, clearTimeout, open() {} }
    t.after(() => { globalThis.window = previousWindow; resetAuthGate() })
    const polls = []
    let flow = 0
    const deadlines = []
    t.mock.method(AbortSignal, 'timeout', () => {
      const deadline = new AbortController()
      deadlines.push(deadline)
      return deadline.signal
    })
    t.mock.method(globalThis, 'fetch', async (path, request) => {
      if (path === '/omnimux/auth/login') {
        return Response.json({ flow_id: `flow-${++flow}`, interval: 1 })
      }
      assert.equal(path, '/omnimux/auth/poll')
      return new Promise((resolve, reject) => {
        request.signal?.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        polls.push({ flowId: JSON.parse(request.body).flow_id, resolve, signal: request.signal })
      })
    })
    const flush = () => new Promise(resolve => setImmediate(resolve))
    const gate = installAuthGlobal({}, {
      getStatus: async () => ({ ok: true, status: 200, body: { logged_in: false } }),
      runLogin,
    })
    resetAuthGate()
    const completed = []
    await gate.ensureLogin({ kind: 'explicit', keepOnRetry: true, onSuccess: profile => completed.push(profile.id) })
    gate.begin()
    await flush()
    t.mock.timers.tick(1000)
    assert.deepEqual(polls.map(poll => poll.flowId), ['flow-1'])
    t.mock.timers.tick(2000)
    assert.equal(polls.length, 1)
    assert.ok(polls[0].signal, 'A stalled poll must have a deadline')
    deadlines.at(-1).abort(new DOMException('Poll timed out', 'TimeoutError'))
    await flush()
    assert.equal(gate.getSnapshot().phase, 'error')
    gate.retry()
    await flush()
    t.mock.timers.tick(1000)
    assert.deepEqual(polls.map(poll => poll.flowId), ['flow-1', 'flow-2'])
    polls[1].resolve(Response.json({ logged_in: true, id: 2 }))
    await flush()
    assert.deepEqual(completed, [2])
    assert.equal(gate.getSnapshot().phase, 'closed')
  })

  it('allows only one stalled poll at every advertised device-flow interval', async t => {
    // For a device login whose provider poll never returns in time, any number of poll ticks leave exactly one request active.
    const interval = fc.integer({ min: 1, max: 6 })
    const elapsedIntervals = fc.integer({ min: 2, max: 5 })
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
    const previousWindow = globalThis.window
    globalThis.window = { setInterval, clearInterval, setTimeout, clearTimeout, open() {} }
    t.after(() => { globalThis.window = previousWindow })
    const flush = () => new Promise(resolve => setImmediate(resolve))
    let polls = []
    let advertised
    t.mock.method(globalThis, 'fetch', async (path, request) => {
      if (path === '/omnimux/auth/login') return Response.json({ flow_id: 'flow-under-test', interval: advertised })
      assert.equal(path, '/omnimux/auth/poll')
      polls.push(request.signal)
      return new Promise((resolve, reject) => {
        const signal = request.signal
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    await fc.assert(fc.asyncProperty(interval, elapsedIntervals, async (seconds, ticks) => {
      advertised = seconds
      polls = []
      const flow = runLogin({ onSuccess: () => assert.fail('a held poll cannot verify login') })
      try {
        await flow.start()
        for (let tick = 0; tick < ticks; tick++) {
          t.mock.timers.tick(seconds * 1000)
          await flush()
        }
        assert.equal(polls.length, 1, 'a stalled device request must never overlap the next poll')
        assert.equal(polls.at(0)?.aborted, false)
        flow.cancel()
        assert.equal(polls.at(0)?.aborted, true, 'closing the flow must abort its active request')
      } finally {
        flow.cancel()
        await flush()
      }
    }), { seed: 1493, numRuns: 14, examples: [[1, 3]] })
  })

  it('ignores the old flow completion after the user starts a retry', async () => {
    const { gate, run } = install({ loggedIn: false })
    const completed = []
    await gate.ensureLogin({ kind: 'explicit', keepOnRetry: true, onSuccess: profile => completed.push(profile.id) })
    gate.begin()
    const previous = run.captured()
    previous.onState('error')
    gate.retry()
    previous.onSuccess({ logged_in: true, id: 1 })
    assert.equal(gate.getSnapshot().phase, 'waiting')
    assert.deepEqual(completed, [])
    run.captured().onSuccess({ logged_in: true, id: 2 })
    assert.deepEqual(completed, [2])
  })

  it('status read failure is treated as needs-login (opens the gate)', async () => {
    const win = {}
    const run = makeRunLogin()
    installAuthGlobal(win, {
      getStatus: async () => { throw new Error('boom') },
      runLogin: run.fn,
    })
    resetAuthGate()
    await win[AUTH_GLOBAL_KEY].ensureLogin({ onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
  })

  it('MAX_INTENTS overflow rejects only the 101st intent and keeps the queued 100', async () => {
    assert.equal(MAX_INTENTS, 100)
    const { gate, run } = install({ loggedIn: false })
    const resolved = []
    const cancelled = []
    for (let i = 0; i < MAX_INTENTS; i += 1) {
      await gate.ensureLogin({
        reason: `keep-${i}`,
        onSuccess: (profile) => { resolved.push(i) },
        onCancel: (reason) => { cancelled.push({ i, reason }) },
      })
    }
    assert.equal(getSnapshot().phase, 'prompt')

    let overflowCancel = 0
    await gate.ensureLogin({
      reason: 'overflow-101',
      onSuccess: () => { throw new Error('overflow intent must not resolve') },
      onCancel: (reason) => {
        overflowCancel += 1
        assert.equal(reason, 'overflow')
      },
    })
    assert.equal(overflowCancel, 1)
    assert.deepEqual(cancelled, [], 'queued intents must not be rejectAll-killed on overflow')
    assert.equal(getSnapshot().phase, 'prompt', 'gate stays on the marketing prompt')

    gate.begin()
    assert.equal(getSnapshot().phase, 'waiting')
    run.captured().onSuccess({ logged_in: true, username: 'ada' })
    assert.equal(resolved.length, MAX_INTENTS)
    assert.deepEqual(resolved, Array.from({ length: MAX_INTENTS }, (_, i) => i))
    assert.equal(getSnapshot().phase, 'closed')
    assert.equal(overflowCancel, 1)
  })

  it('MAX_INTENTS overflow still only rejects the new intent while waiting or error', async () => {
    const { gate, run } = install({ loggedIn: false })
    const resolved = []
    const cancelled = []
    for (let i = 0; i < MAX_INTENTS; i += 1) {
      await gate.ensureLogin({
        onSuccess: () => { resolved.push(i) },
        onCancel: (reason) => { cancelled.push(reason) },
      })
    }
    gate.begin()
    assert.equal(getSnapshot().phase, 'waiting')

    const waitingOverflow = []
    await gate.ensureLogin({
      onSuccess: () => { throw new Error('waiting overflow must not resolve') },
      onCancel: (reason) => { waitingOverflow.push(reason) },
    })
    assert.deepEqual(waitingOverflow, ['overflow'])
    assert.equal(getSnapshot().phase, 'waiting')
    assert.deepEqual(cancelled, [])

    run.captured().onState('error', { detail: 'net' })
    assert.equal(getSnapshot().phase, 'error')
    assert.equal(cancelled.length, MAX_INTENTS)
    assert.ok(cancelled.every((reason) => reason === 'error'))

    // After a terminal failure the queue is empty, so a new intent may enqueue
    // (and restart the handshake). Fill back to the cap, then overflow again.
    cancelled.length = 0
    const refill = []
    for (let i = 0; i < MAX_INTENTS; i += 1) {
      await gate.ensureLogin({
        onSuccess: () => { refill.push(i) },
        onCancel: (reason) => { cancelled.push(reason) },
      })
    }
    assert.equal(getSnapshot().phase, 'waiting')
    const errorOverflow = []
    await gate.ensureLogin({
      onSuccess: () => { throw new Error('error-phase overflow must not resolve') },
      onCancel: (reason) => { errorOverflow.push(reason) },
    })
    assert.deepEqual(errorOverflow, ['overflow'])
    assert.equal(getSnapshot().phase, 'waiting')
    run.captured().onSuccess({ logged_in: true, username: 'ada' })
    assert.equal(refill.length, MAX_INTENTS)
    assert.deepEqual(cancelled, [])
  })

  it('keeps first-run completion through a device-login retry and cancels it on close', async () => {
    const { gate, run } = install({ loggedIn: false })
    const completed = []
    const cancelled = []
    const ordinaryFailures = []
    const firstRun = { kind: 'explicit', keepOnRetry: true,
      onSuccess: profile => completed.push(profile), onCancel: reason => cancelled.push(reason) }

    await gate.ensureLogin(firstRun)
    await gate.ensureLogin({ onCancel: reason => ordinaryFailures.push(reason) })
    gate.begin()
    run.captured().onState('expired')
    assert.deepEqual(cancelled, [])
    assert.deepEqual(ordinaryFailures, ['expired'])
    retry()
    const profile = { logged_in: true, username: 'ada' }
    run.captured().onSuccess(profile)
    assert.deepEqual(completed, [profile])

    const signedOut = install({ loggedIn: false })
    await signedOut.gate.ensureLogin(firstRun)
    signedOut.gate.begin()
    signedOut.run.captured().onState('error')
    cancel()
    assert.deepEqual(cancelled, ['cancelled'])
  })

  it('keeps the onboarding dialog scoped to pending first-run requests', async () => {
    const { gate, run } = install({ loggedIn: false })
    const onboarding = { kind: 'explicit', reason: 'desktop-onboarding', keepOnRetry: true }

    await gate.ensureLogin({ kind: 'explicit', reason: 'account' })
    assert.notEqual(getSnapshot().onboarding, true)
    await gate.ensureLogin(onboarding)
    assert.equal(getSnapshot().onboarding, true)
    gate.begin()
    run.captured().onState('expired')
    await gate.ensureLogin({ kind: 'explicit', reason: 'account' })
    assert.equal(getSnapshot().reason, 'account')
    assert.equal(getSnapshot().onboarding, true)
    cancel()

    await gate.ensureLogin(onboarding)
    assert.equal(getSnapshot().onboarding, true)
    cancel()
    await gate.ensureLogin({ kind: 'explicit' })
    assert.equal(getSnapshot().onboarding, false)
  })

  it('finishes first-run sign-in only from the latest successful device attempt', async () => {
    // For retryable first-run device failures, previous receipts never complete the request and the final valid attempt completes it once.
    const failures = fc.array(fc.constantFrom('expired', 'denied', 'error'), { minLength: 1, maxLength: 5 })
    await fc.assert(fc.asyncProperty(failures, async trace => {
      const { gate, run } = install({ loggedIn: false })
      const results = []
      try {
        await gate.ensureLogin({
          kind: 'explicit', reason: 'desktop-onboarding', keepOnRetry: true,
          onSuccess: profile => results.push(profile.username),
          onCancel: reason => results.push(reason),
        })
        gate.begin()
        for (const failure of trace) {
          const previous = run.captured()
          previous.onState(failure)
          assert.deepEqual(results, [], 'a retryable failure must preserve first-run completion')
          retry()
          previous.onSuccess({ logged_in: true, username: 'previous-attempt' })
          assert.equal(getSnapshot().phase, 'waiting', 'old completion must not end the latest attempt')
          assert.deepEqual(results, [])
        }
        run.captured().onSuccess({ logged_in: true, username: 'latest-attempt' })
        assert.deepEqual(results, ['latest-attempt'])
        assert.equal(getSnapshot().phase, 'closed')
      } finally {
        resetAuthGate()
      }
    }), { seed: 493, numRuns: 22, examples: [[['expired']]] })
  })

  it('keeps pending first-run intents bound to the native onboarding dialog through retries', async () => {
    // With both login intents pending, the dialog stays in onboarding until first-run completion or cancellation.
    const interruption = fc.constantFrom('expired', 'error', 'denied')
    const completion = fc.constantFrom('success', 'cancel')
    await fc.assert(fc.asyncProperty(interruption, completion, async (failure, finish) => {
      const { gate, run } = install({ loggedIn: false })
      const results = []
      const profile = { logged_in: true, username: 'ada' }
      try {
        await gate.ensureLogin({ kind: 'explicit', reason: 'account' })
        assert.notEqual(getSnapshot().onboarding, true)
        await gate.ensureLogin({
          kind: 'explicit', reason: 'desktop-onboarding', keepOnRetry: true,
          onSuccess: account => results.push(account),
          onCancel: reason => results.push(reason),
        })
        assert.equal(getSnapshot().onboarding, true, 'first-run intent must own the dialog')
        gate.begin()
        run.captured().onState(failure)
        assert.deepEqual(results, [])
        await gate.ensureLogin({ kind: 'explicit', reason: 'account' })
        assert.equal(getSnapshot().reason, 'account')
        assert.equal(getSnapshot().onboarding, true, 'account retry must preserve pending first-run dialog')
        if (finish === 'success') run.captured().onSuccess(profile)
        else cancel()
        assert.deepEqual(results, [finish === 'success' ? profile : 'cancelled'])
        await gate.ensureLogin({ kind: 'explicit', reason: 'account' })
        assert.equal(getSnapshot().onboarding, false, 'ordinary intents cannot inherit completed first-run state')
      } finally {
        resetAuthGate()
      }
    }), { seed: 498, numRuns: 14, examples: [['expired', 'cancel']] })
  })

  it('resetting clears queued intents and returns to closed', async () => {
    const { gate, run } = install({ loggedIn: false })
    await gate.ensureLogin({ onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
    resetAuthGate()
    assert.equal(getSnapshot().phase, 'closed')
    assert.equal(run.captured(), null)
    // A reset gate should be able to reopen without stale intents.
    await gate.ensureLogin({ onSuccess: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')
  })

  it('T5 peek hit: onSuccess is sync, never emits checking, never HTTP, visible always false', () => {
    const peek = { ok: true, status: 200, body: { logged_in: true, username: 'ada' } }
    const { gate, getStatusCallCount } = install({ peek })
    const frames = recordGateFrames()
    let onSuccessCalled = false
    let onSuccessBeforeAwait = false
    const pending = gate.ensureLogin({
      onSuccess: () => { onSuccessCalled = true },
    })
    onSuccessBeforeAwait = onSuccessCalled
    frames.stop()
    assert.equal(onSuccessCalled, true)
    assert.equal(onSuccessBeforeAwait, true, 'onSuccess must fire before the first await')
    assert.ok(frames.phases.every((p) => p.visible === false))
    assert.ok(frames.phases.every((p) => p.phase !== 'checking'), 'cached hit must never emit checking')
    assert.equal(getStatusCallCount(), 0)
    assert.equal(getSnapshot().phase, 'closed')
    return pending
  })

  it('T5 cold path: logged-in HTTP may emit checking but visible stays false', async () => {
    const { gate, getStatusCallCount } = install({ loggedIn: true })
    const frames = recordGateFrames()
    let onSuccessCalled = false
    await gate.ensureLogin({ onSuccess: () => { onSuccessCalled = true } })
    frames.stop()
    assert.equal(onSuccessCalled, true)
    assert.ok(frames.phases.every((p) => p.visible === false), 'checking must never become a visible modal')
    assert.ok(frames.phases.some((p) => p.phase === 'checking'), 'cold path is allowed to emit checking')
    assert.equal(getSnapshot().phase, 'closed')
    assert.equal(getStatusCallCount(), 1)
  })

  it('T6 second ensureLogin during checking only enqueues; one HTTP; both onSuccess', async () => {
    let release
    const pendingStatus = new Promise((resolve) => { release = resolve })
    let getStatusCallCount = 0
    const { gate } = install({
      getStatus: async () => {
        getStatusCallCount += 1
        await pendingStatus
        return { ok: true, status: 200, body: { logged_in: true, username: 'ada' } }
      },
    })
    const seen = []
    const first = gate.ensureLogin({ onSuccess: (p) => { seen.push(['a', p.username]) } })
    assert.equal(getSnapshot().phase, 'checking')
    const second = gate.ensureLogin({ onSuccess: (p) => { seen.push(['b', p.username]) } })
    assert.equal(getSnapshot().phase, 'checking', 'second call must not reopen the gate')
    release()
    await Promise.all([first, second])
    assert.deepEqual(seen, [['a', 'ada'], ['b', 'ada']])
    assert.equal(getStatusCallCount, 1)
    assert.equal(getSnapshot().phase, 'closed')
  })

  it('T7 logout invalidates; the next ensureLogin opens the prompt', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async (path) => {
      assert.equal(path, '/omnimux/auth/logout')
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ ok: true }),
      }
    }
    try {
      const win = {}
      const run = makeRunLogin()
      installAuthGlobal(win, {
        peekCache: () => peekStatusCache(),
        getStatus: async () => ({ ok: true, status: 200, body: { logged_in: false } }),
        runLogin: run.fn,
      })
      resetAuthGate()
      rememberLoggedInStatus({ logged_in: true, username: 'ada' })
      const gate = win[AUTH_GLOBAL_KEY]
      let firstResolved = false
      await gate.ensureLogin({ onSuccess: () => { firstResolved = true } })
      assert.equal(firstResolved, true)
      assert.equal(getSnapshot().phase, 'closed')

      await logout()
      assert.equal(peekStatusCache(), null)
      await gate.ensureLogin({ onSuccess: () => { throw new Error('must not short-path after logout') } })
      assert.equal(getSnapshot().phase, 'prompt')
    } finally {
      globalThis.fetch = originalFetch
      resetStatusCache()
    }
  })

  it('desktop logout uses the Hub cache and discards a late signed-in response', async t => {
    resetAuthGate()
    t.after(resetAuthGate)

    const signedIn = { logged_in: true, username: 'fixture' }
    const beforeLogout = Promise.withResolvers()
    const duringLogout = Promise.withResolvers()
    const logoutResponse = Promise.withResolvers()
    const pendingReads = [beforeLogout.promise, duringLogout.promise]
    const fetch = t.mock.method(globalThis, 'fetch', (path, { method }) => {
      if (path === '/omnimux/auth/logout') {
        assert.equal(method, 'POST')
        assert.equal(peekStatusCache(), null, 'drop the cache before sending logout')
        return logoutResponse.promise
      }
      assert.equal(path, '/omnimux/auth/status')
      assert.equal(method, 'GET')
      assert.ok(pendingReads.length, 'unexpected status request')
      return pendingReads.shift()
    })

    const win = {}
    installAuthGlobal(win, { getStatus, peekCache: peekStatusCache })
    const api = win[AUTH_GLOBAL_KEY]
    rememberLoggedInStatus(signedIn)
    assert.equal(api.isLoggedIn(), true)

    const staleBefore = api.getStatus(false)
    const pendingLogout = api.logout()
    assert.equal(api.peekCache(), null)
    assert.equal(api.isLoggedIn(), false)
    const staleDuring = api.getStatus(false)

    const signedOut = { logged_in: false }
    logoutResponse.resolve(Response.json(signedOut))
    assert.deepEqual(await pendingLogout, { ok: true, status: 200, body: signedOut })
    assert.equal(api.getIdentitySnapshot()?.loggedIn, false)

    duringLogout.resolve(Response.json(signedIn))
    beforeLogout.resolve(Response.json(signedIn))
    assert.equal((await staleDuring).body.logged_in, true)
    assert.equal((await staleBefore).body.logged_in, true)
    assert.equal(api.peekCache(), null, 'late reads must not restore the cached login')
    assert.equal(api.getIdentitySnapshot()?.loggedIn, false)
    assert.equal(fetch.mock.callCount(), 3)
  })

  it('status ok:false is treated as needs-login even if body claims logged_in', async () => {
    const win = {}
    const run = makeRunLogin()
    installAuthGlobal(win, {
      getStatus: async () => ({ ok: false, status: 500, body: { logged_in: true, username: 'spoof' } }),
      runLogin: run.fn,
    })
    resetAuthGate()
    await win[AUTH_GLOBAL_KEY].ensureLogin({
      onSuccess: () => { throw new Error('must not admit on ok:false') },
    })
    assert.equal(getSnapshot().phase, 'prompt')
  })

  it('T8 AUTH_GATE_POLICY activates Policy D; cancel suppresses subsequent nav prompts while explicit and write are not suppressed', async () => {
    assert.equal(AUTH_GATE_POLICY.gateNavigation, true)
    assert.equal(AUTH_GATE_POLICY.suppressNavigationAfterCancel, true)
    assert.ok(Object.isFrozen(AUTH_GATE_POLICY))
    const { gate } = install({ loggedIn: false })

    // 1st nav prompt
    await gate.ensureLogin({ kind: 'nav', onCancel: () => {} })
    assert.equal(getSnapshot().phase, 'prompt')

    // User cancels
    cancel('cancelled')
    assert.equal(getSnapshot().phase, 'closed')

    // 2nd nav prompt is suppressed (resolves without opening modal)
    let navResolved = false
    await gate.ensureLogin({
      kind: 'nav',
      onSuccess: (p) => {
        navResolved = true
        assert.equal(p.suppressed, true)
      },
    })
    assert.equal(navResolved, true, 'subsequent nav after cancel is suppressed and resolved')
    assert.equal(getSnapshot().phase, 'closed', 'gate stays closed during suppressed nav')

    // Profile-style call without explicit kind defaults to nav (which is suppressed)
    let defaultKindResolved = false
    await gate.ensureLogin({
      onSuccess: (p) => {
        defaultKindResolved = true
        assert.equal(p.suppressed, true)
      },
    })
    assert.equal(defaultKindResolved, true, 'omitted kind defaults to nav and is suppressed after cancel')
    assert.equal(getSnapshot().phase, 'closed')

    // Explicit call (kind: 'explicit') is NOT suppressed and MUST reopen prompt
    await gate.ensureLogin({
      kind: 'explicit',
      reason: 'explicit-login',
      onSuccess: () => { throw new Error('explicit must not be suppressed') },
    })
    assert.equal(getSnapshot().phase, 'prompt', 'explicit operation opens the prompt even after cancel')
    assert.equal(getSnapshot().reason, 'explicit-login')

    // Cancel again
    cancel('cancelled-again')
    assert.equal(getSnapshot().phase, 'closed')

    // Write operation is NOT suppressed and still prompts
    await gate.ensureLogin({
      kind: 'write',
      reason: 'write-op',
      onSuccess: () => { throw new Error('write must not be suppressed') },
    })
    assert.equal(getSnapshot().phase, 'prompt', 'write operation still opens the prompt')
    assert.equal(getSnapshot().reason, 'write-op')
  })

  it('resetAuthGate also drops the session status cache', () => {
    rememberLoggedInStatus({ logged_in: true, username: 'ada' })
    assert.equal(peekStatusCache()?.body.logged_in, true)
    resetAuthGate()
    assert.equal(peekStatusCache(), null)
  })

  it('installAuthGlobal hydrates session cache and notifies subscribers when already logged in', async () => {
    resetAuthGate()
    const win = {}
    let ticks = 0
    const pending = new Promise((resolve) => {
      const unsub = subscribe(() => {
        ticks += 1
        unsub()
        resolve()
      })
    })
    const status = { ok: true, status: 200, body: { logged_in: true, username: 'admin' } }
    installAuthGlobal(win, {
      getStatusCached: async () => {
        rememberLoggedInStatus(status.body)
        return status
      },
      peekCache: () => peekStatusCache(),
      runLogin: makeRunLogin().fn,
    })
    await pending
    assert.equal(win[AUTH_GLOBAL_KEY].isLoggedIn(), true)
    assert.ok(ticks >= 1)
  })

  it('keeps prompting while the runtime choice is unknown or official', async () => {
    const { gate } = install({ loggedIn: false })
    setRuntimeChoiceReader(null)
    await gate.ensureLogin({ kind: 'explicit', action: 'generate', onSuccess: () => { throw new Error('no reader must still prompt') } })
    assert.equal(getSnapshot().phase, 'prompt')
    cancel('done')
    resetAuthGate()

    install({ loggedIn: false })
    setRuntimeChoiceReader(() => ({ runtimeMode: 'official' }))
    await ensureLogin({ kind: 'explicit', action: 'generate', onSuccess: () => { throw new Error('official must still prompt') } })
    assert.equal(getSnapshot().phase, 'prompt')
    setRuntimeChoiceReader(null)
  })

  it('lets a custom key generate without the official window but still gates accounts', async () => {
    install({ loggedIn: false })
    setRuntimeChoiceReader(() => ({
      runtimeMode: 'key',
      runtimeKeyEndpoint: 'https://example.test/v1',
      runtimeKeyModel: 'demo',
      runtimeKeyVerified: true,
    }))

    let bypassed = null
    await ensureLogin({
      kind: 'explicit',
      action: 'generate',
      onSuccess: (profile) => { bypassed = profile },
    })
    assert.equal(bypassed?.runtimeBypass, true)
    assert.equal(getSnapshot().phase, 'closed', 'generation does not open the window')

    await ensureLogin({ kind: 'explicit', action: 'accounts', onSuccess: () => { throw new Error('accounts must still prompt') } })
    assert.equal(getSnapshot().phase, 'prompt', 'account-bound action keeps the window')
    setRuntimeChoiceReader(null)
  })

  it('T9 hub apply warms the status cache without awaiting or setState', () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const source = readFileSync(join(here, 'index.js'), 'utf8')
    assert.match(source, /void getStatusCached\(\)\.catch\(\(\) => \{\}\)/)
    assert.match(source, /import \{ getStatusCached \} from '\.\/api\.js'/)
    assert.doesNotMatch(source, /await getStatusCached\(/)
  })

  it('access=cloud 异步鉴权恢复时仍接力保留 withForcedWorkbenchFocus', async () => {
    // For queued cloud-entry intents, delayed account verification or device sign-in preserves each caller's own GUI focus.
    const queuedModes = fc.array(fc.constantFrom('gui', 'plain'), { maxLength: 4 })
    const completions = fc.constantFrom('account-status', 'device-flow')
    await fc.assert(fc.asyncProperty(queuedModes, completions, async (others, completion) => {
      resetAuthGate()
      const accountStatus = Promise.withResolvers()
      const device = makeRunLogin()
      const gate = installAuthGlobal({}, {
        peekCache: () => null,
        getStatusCached: () => accountStatus.promise,
        runLogin: device.fn,
      })
      const modes = ['gui', ...others]
      const observed = []
      try {
        const pending = modes.map(mode => {
          const request = () => gate.ensureLogin({
            kind: 'explicit',
            action: 'cloud-entry',
            onSuccess: () => observed.push(getForcedWorkbenchFocus()),
          })
          return mode === 'gui' ? withForcedWorkbenchFocus('gui', request) : request()
        })
        assert.deepEqual(observed, [], 'callbacks must wait for the authorization result')
        assert.equal(getForcedWorkbenchFocus(), null)
        accountStatus.resolve({ ok: true, status: 200, body: { logged_in: completion === 'account-status' } })
        await Promise.all(pending)
        if (completion === 'device-flow') {
          assert.deepEqual(observed, [], 'opening the device prompt is not authorization')
          gate.begin()
          device.captured().onSuccess({ logged_in: true, username: 'ada' })
        }
        assert.deepEqual(observed, modes.map(mode => mode === 'gui' ? 'gui' : null),
          'async authorization must restore each queued continuation’s captured GUI focus')
        assert.equal(getForcedWorkbenchFocus(), null)
      } finally {
        resetAuthGate()
      }
    }), { seed: 2511, numRuns: 14, examples: [[[], 'account-status'], [['plain'], 'device-flow']] })

    resetAuthGate()
    const win = {}
    installAuthGlobal(win, {
      peekCache: () => null,
      getStatusCached: async () => {
        await new Promise((r) => setTimeout(r, 15))
        return { ok: true, status: 200, body: { logged_in: true, username: 'ada' } }
      },
      runLogin: makeRunLogin().fn,
    })

    let observedWrapped = undefined
    let observedPlain = undefined
    const pendingWrapped = withForcedWorkbenchFocus('gui', () =>
      ensureLogin({
        kind: 'explicit',
        action: 'cloud-entry',
        onSuccess: () => {
          observedWrapped = getForcedWorkbenchFocus()
        },
      }),
    )
    assert.equal(getForcedWorkbenchFocus(), null, '同步作用域退出后模块焦点应已清空')
    await pendingWrapped
    assert.equal(observedWrapped, 'gui', '异步 getStatusCached 解析后执行 onSuccess 时仍须恢复 gui 焦距')
    assert.equal(getForcedWorkbenchFocus(), null, '异步回调结束后须清理还原')

    resetStatusCache()
    await ensureLogin({
      kind: 'explicit',
      action: 'cloud-entry',
      onSuccess: () => {
        observedPlain = getForcedWorkbenchFocus()
      },
    })
    assert.equal(observedPlain, null, '未带强制焦距包裹时不得擅自注入')
  })
})
