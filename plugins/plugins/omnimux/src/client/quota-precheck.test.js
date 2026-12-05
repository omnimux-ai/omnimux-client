import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fc from 'fast-check'
import { quotaGuard } from 'dsh-ui-kit/quota-request'
import { getStatus, logout, peekStatusCache, rememberLoggedInStatus, resetStatusCache } from './api-auth.js'
import { ensureQuota, resetQuotaPrecheck, setQuotaPrecheckImpl } from './quota-precheck.js'

afterEach(() => {
  resetQuotaPrecheck()
  resetStatusCache()
})

test('0 余额拦截并只通知一次', async () => {
  let calls = 0
  let notices = 0
  setQuotaPrecheckImpl({ getStatus: async () => { calls += 1; return { ok: true, status: 200, body: { logged_in: true, quota_usd: 0 } } }, notify: () => { notices += 1 } })
  assert.deepEqual(await ensureQuota({ capability: 'x' }), { ok: false, reason: 'quota' })
  assert.deepEqual(await ensureQuota({ capability: 'x' }), { ok: false, reason: 'quota' })
  assert.equal(calls, 1)
  assert.equal(notices, 2)
})

test('正余额放行并在 TTL 内复用', async () => {
  let calls = 0
  setQuotaPrecheckImpl({ getStatus: async () => { calls += 1; return { ok: true, status: 200, body: { logged_in: true, quota_usd: 1 } } } })
  assert.deepEqual(await ensureQuota(), { ok: true })
  assert.deepEqual(await ensureQuota(), { ok: true })
  assert.equal(calls, 1)
})

test('concurrent user retries refresh a cached denial once and reuse the recovered balance', async () => {
  let balance = 0
  let reads = 0
  setQuotaPrecheckImpl({
    getStatus: async () => {
      reads += 1
      return { ok: true, status: 200, body: { logged_in: true, quota_usd: balance } }
    },
    notify: () => {},
  })
  const retry = { capability: 'publish', userInitiated: true }
  assert.deepEqual(await ensureQuota(retry), { ok: false, reason: 'quota' })
  balance = 1
  const results = await Promise.all([ensureQuota(retry), ensureQuota(retry)])
  assert.deepEqual(results, [{ ok: true }, { ok: true }])
  assert.deepEqual(await ensureQuota(retry), { ok: true })
  assert.equal(reads, 2)
})

test('5xx fail-open 且不通知', async () => {
  let notices = 0
  setQuotaPrecheckImpl({ getStatus: async () => ({ ok: false, status: 503, body: { error: 'down' } }), notify: () => { notices += 1 } })
  assert.deepEqual(await ensureQuota(), { ok: true })
  assert.equal(notices, 0)
})

test('未登录触发登录且不通知', async () => {
  let logged = 0
  let notices = 0
  setQuotaPrecheckImpl({ getStatus: async () => ({ ok: true, status: 200, body: { logged_in: false } }), ensureLogin: ({ onSuccess }) => { logged += 1; onSuccess() }, notify: () => { notices += 1 } })
  assert.deepEqual(await ensureQuota(), { ok: false, reason: 'auth' })
  assert.equal(logged, 1)
  assert.equal(notices, 0)
})

test('logout and newly observed accounts do not reuse another account’s balance', async (t) => {
  let profile = { logged_in: true, id: 'a', quota_usd: 0 }
  let verifies = 0
  let logins = 0
  let unavailable = false
  setQuotaPrecheckImpl({ ensureLogin: ({ onCancel }) => { logins++; onCancel() } })
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (unavailable) return Response.json({ error: 'unavailable' }, { status: 503 })
    if (url === '/omnimux/auth/logout') profile = { logged_in: false }
    if (url === '/omnimux/auth/status?verify=1') verifies++
    return Response.json(profile)
  })
  assert.deepEqual(await ensureQuota(), { ok: false, reason: 'quota' })
  rememberLoggedInStatus(peekStatusCache().body) // the login gate’s cached navigation path
  assert.deepEqual(await ensureQuota(), { ok: false, reason: 'quota' })
  assert.equal(verifies, 1)
  await logout()
  assert.deepEqual(await ensureQuota(), { ok: false, reason: 'auth' })
  assert.equal(logins, 1)
  profile = { logged_in: true, id: 'b', quota_usd: 5 }
  rememberLoggedInStatus(profile)
  assert.deepEqual(await ensureQuota(), { ok: true })
  unavailable = true
  await getStatus()
  unavailable = false
  profile = { logged_in: true, id: 'c', quota_usd: 0 }
  await getStatus() // separate account-status read observes a different signed-in user
  assert.deepEqual(await ensureQuota(), { ok: false, reason: 'quota' })
  assert.equal(verifies, 4)
})

test('a late empty balance cannot show a warning or replace the newly signed-in account’s positive balance', async () => {
  const oldStatus = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  let notices = 0
  setQuotaPrecheckImpl({
    getStatus: async () => {
      if (++reads > 1) return { ok: true, body: { logged_in: true, quota_usd: 5 } }
      started.resolve()
      return oldStatus.promise
    },
    notify: () => { notices++ },
  })
  rememberLoggedInStatus({ id: 'a' })
  const oldCheck = ensureQuota()
  await started.promise
  rememberLoggedInStatus({ id: 'b' })
  assert.deepEqual(await ensureQuota(), { ok: true })
  oldStatus.resolve({ ok: true, body: { logged_in: true, quota_usd: 0 } })
  assert.deepEqual(await oldCheck, { ok: false, reason: 'auth' })
  assert.deepEqual(await ensureQuota(), { ok: true })
  assert.equal(notices, 0)
  assert.equal(reads, 2)
})

test('an old verification cannot resume a write or overwrite the next account’s pending verification', async (t) => {
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const firstStarted = Promise.withResolvers()
  const secondStarted = Promise.withResolvers()
  let reads = 0
  t.mock.method(globalThis, 'fetch', (path) => {
    assert.equal(path, '/omnimux/auth/status?verify=1')
    reads++
    if (reads === 1) { firstStarted.resolve(); return first.promise }
    secondStarted.resolve()
    return second.promise
  })
  const oldWindow = globalThis.window
  globalThis.window = { __omnimuxQuota: { ensureQuota } }
  t.after(() => { if (oldWindow === undefined) delete globalThis.window; else globalThis.window = oldWindow })
  let writes = 0
  const write = quotaGuard(async () => { writes++; return { ok: true, status: 200 } }, { userInitiated: true })
  rememberLoggedInStatus({ id: 'a' })
  const oldWrite = write()
  await firstStarted.promise
  rememberLoggedInStatus({ id: 'b' })
  const newCheck = ensureQuota()
  first.resolve(Response.json({ logged_in: true, id: 'a', quota_usd: 10 }))
  assert.equal((await oldWrite).status, 401)
  assert.equal(writes, 0)
  await secondStarted.promise
  const concurrent = ensureQuota()
  second.resolve(Response.json({ logged_in: true, id: 'b', quota_usd: 0 }))
  for (const result of await Promise.all([newCheck, concurrent, ensureQuota()])) {
    assert.deepEqual(result, { ok: false, reason: 'quota' })
  }
  assert.equal(reads, 2)
})

test('502 self_failed fails open without opening LoginGate or corrupting subsequent verified balance', async (t) => {
  let logins = 0
  let notices = 0
  let phase = '502'
  setQuotaPrecheckImpl({
    ensureLogin: ({ onCancel }) => { logins++; onCancel() },
    notify: () => { notices++ },
  })
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(url, '/omnimux/auth/status?verify=1')
    if (phase === '502') {
      return Response.json({ logged_in: false, verified: false, base_url: 'https://omnimux.ai' }, { status: 502 })
    }
    return Response.json({ logged_in: true, id: 'user-502', quota_usd: 12 })
  })

  assert.deepEqual(await ensureQuota({ userInitiated: true }), { ok: true })
  assert.equal(logins, 0, '502 self_failed must not trigger LoginGate')
  assert.equal(notices, 0)

  phase = 'ok'
  assert.deepEqual(await ensureQuota({ userInitiated: true }), { ok: true })
  assert.equal(logins, 0)
})

test('unsigned-to-signed-in verify transition returns quota result instead of stale auth failure', async (t) => {
  let logins = 0
  let phase = 'unsigned'
  setQuotaPrecheckImpl({
    ensureLogin: ({ onCancel }) => { logins++; onCancel() },
    notify: () => {},
  })
  t.mock.method(globalThis, 'fetch', async () => {
    if (phase === 'unsigned') return Response.json({ logged_in: false, verified: null, base_url: 'https://omnimux.ai' })
    return Response.json({ logged_in: true, id: 'u1', username: 'ada', quota_usd: 5 })
  })

  // Initial unverified status check observes logged_in: false (sets lastIdentity.logged_in = false).
  await getStatus(false)
  // User signs in externally / via shared store, then clicks action triggering ensureQuota().
  phase = 'signed-in'
  assert.deepEqual(await ensureQuota({ userInitiated: true }), { ok: true })
  assert.equal(logins, 0, 'valid signed-in verify response must not fail as auth')
})

test('ensureQuota waits for async ensureLogin completion instead of resolving when prompt opens', async () => {
  let deferredCallbacks = null
  setQuotaPrecheckImpl({
    getStatus: async () => ({ ok: true, status: 200, body: { logged_in: false } }),
    ensureLogin: async (opts) => {
      deferredCallbacks = opts
    },
    notify: () => {},
  })

  let settled = false
  const pending = ensureQuota({ userInitiated: true }).then((res) => {
    settled = true
    return res
  })
  await new Promise((r) => setTimeout(r, 15))
  assert.equal(settled, false, 'async ensureLogin opening prompt must not resolve login() early')
  deferredCallbacks.onCancel()
  assert.deepEqual(await pending, { ok: false, reason: 'auth' })
})

test('transient verification failures never open login and a later valid balance governs quota', async (t) => {
  // For a failed verification response followed by a signed-in response, quota uses the verified balance and never prompts login.
  const statusCode = fc.constantFrom(502, 503, 504)
  const balance = fc.integer({ min: 0, max: 100 })
  let response
  t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, '/omnimux/auth/status?verify=1')
    return response
  })
  await fc.assert(fc.asyncProperty(statusCode, balance, async (status, quota) => {
    resetQuotaPrecheck()
    resetStatusCache()
    let prompts = 0
    setQuotaPrecheckImpl({
      ensureLogin: ({ onCancel }) => { prompts++; onCancel() },
      notify: () => {},
    })
    response = Response.json({ logged_in: false, verified: false }, { status })
    assert.deepEqual(await ensureQuota({ userInitiated: true }), { ok: true })
    assert.equal(prompts, 0)

    response = Response.json({ logged_in: true, id: 'verified-account', quota_usd: quota })
    assert.deepEqual(await ensureQuota({ userInitiated: true }), quota > 0
      ? { ok: true }
      : { ok: false, reason: 'quota' })
    assert.equal(prompts, 0)
  }), { seed: 633, numRuns: 24, examples: [[502, 12]] })
})

test('first verified signed-in status after an unsigned observation uses that account’s quota', async (t) => {
  // For an unsigned observation followed by a verified account, the original check and later checks use the same verified quota.
  const balance = fc.integer({ min: 0, max: 100 })
  let body
  let reads = 0
  t.mock.method(globalThis, 'fetch', async () => { reads++; return Response.json(body) })
  await fc.assert(fc.asyncProperty(balance, async quota => {
    resetQuotaPrecheck()
    resetStatusCache()
    reads = 0
    let prompts = 0
    setQuotaPrecheckImpl({
      ensureLogin: ({ onCancel }) => { prompts++; onCancel() },
      notify: () => {},
    })
    body = { logged_in: false, verified: null }
    await getStatus(false)
    body = { logged_in: true, id: 'new-account', quota_usd: quota }
    const expected = quota > 0 ? { ok: true } : { ok: false, reason: 'quota' }
    assert.deepEqual(await ensureQuota(), expected)
    assert.deepEqual(await ensureQuota(), expected)
    assert.equal(reads, 2, 'later check must reuse the first verified balance')
    assert.equal(prompts, 0)
  }), { seed: 1633, numRuns: 20, examples: [[5], [0]] })
})

test('a quota precheck remains pending until an opened sign-in dialog finishes', async () => {
  // For any number of overlapping checks, a genuinely signed-out quota check stays pending until dialog dismissal or completion.
  const audience = fc.integer({ min: 1, max: 6 })
  const finish = fc.constantFrom('onCancel', 'onSuccess')
  await fc.assert(fc.asyncProperty(audience, finish, async (count, finishMethod) => {
    resetQuotaPrecheck()
    resetStatusCache()
    const opened = Promise.withResolvers()
    let prompts = 0
    let settled = 0
    setQuotaPrecheckImpl({
      getStatus: async () => ({ ok: true, status: 200, body: { logged_in: false } }),
      ensureLogin: async opts => { prompts++; opened.resolve(opts) },
      notify: () => {},
    })
    const checks = Array.from({ length: count }, () => ensureQuota({ userInitiated: true }).then(result => {
      settled++
      return result
    }))
    const callbacks = await opened.promise
    try {
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(settled, 0, 'opening the dialog is not a sign-in result')
      assert.equal(prompts, 1)
    } finally {
      if (finishMethod === 'onCancel') callbacks.onCancel()
      else callbacks.onSuccess()
      assert.deepEqual(await Promise.all(checks), Array.from({ length: count }, () => ({ ok: false, reason: 'auth' })))
    }
  }), { seed: 2633, numRuns: 18, examples: [[1, 'onCancel']] })
})
