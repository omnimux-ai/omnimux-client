import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { installWebSocketHmr } from './client.js'

async function settle() { for (let i = 0; i < 8; i++) await setImmediate() }

function fixture(t) {
  const listeners = new Map()
  const trace = []
  const errors = []
  const events = {
    isHealthy: () => false,
    subscribe(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
      return () => listeners.get(type).delete(listener)
    },
    emit(type, payload) { for (const listener of [...(listeners.get(type) ?? [])]) listener({ payload }) },
  }
  const fiber = () => ({ runtime: { callback() {} }, await: async () => {} })
  const entry = {
    options: { name: 'omnimux' },
    fiber: fiber(),
    async refresh() { trace.push('refresh'); entry.fiber = fiber() },
  }
  const ctx = {
    loader: { entries: () => [entry] },
    modules: {
      manifest: { modules: [{ id: 'omnimux', rev: 'initial' }] },
      invalidate(id, rev) { trace.push(`invalidate:${rev}`) },
      async prefetch() { trace.push('prefetch') },
    },
    registry: { delete() { trace.push('unregister') } },
    logger: { warn: message => errors.push(message), error: error => errors.push(error) },
  }
  let snapshot = { epoch: 'host-1', entries: [{ id: 'omnimux', rev: 'initial' }] }
  const document = {
    defaultView: {
      fetch: async () => ({ ok: true, json: async () => snapshot }),
      location: { reload: () => trace.push('page-reload') },
    },
    querySelectorAll: () => [
      { getAttribute: () => 'omnimux', remove: () => trace.push('remove-style') },
      { getAttribute: () => 'other', remove: () => { throw new Error('removed unrelated style') } },
    ],
  }
  let dispose = () => {}
  function mount() { dispose = installWebSocketHmr(ctx, events, document) }
  t.after(() => dispose())
  const rebuilt = rev => events.emit('omnimux:hmr:rebuilt', { id: 'omnimux', rev })
  return { ctx, entry, document, events, listeners, trace, errors, rebuilt, mount, dispose: () => dispose(), setSnapshot: value => { snapshot = value } }
}

test('legacy pages wait for the new Host graph without activating a second HMR driver', async t => {
  const f = fixture(t)
  const native = { id: '@deepseek-ai/dsh-client-hmr', rev: 'old' }
  f.ctx.modules.manifest.modules.push(native)
  f.setSnapshot({ epoch: 'old-host', entries: [native, { id: 'omnimux', rev: 'v2' }] })
  f.mount()
  assert.equal(f.listeners.has('omnimux:hmr:rebuilt'), false)
  f.rebuilt('v2')
  f.events.emit('omnimux:connected')
  await settle()
  assert.deepEqual(f.trace, [])
  f.setSnapshot({ epoch: 'new-host', entries: [{ id: 'omnimux', rev: 'v3' }] })
  f.events.emit('omnimux:connected')
  await settle()
  assert.deepEqual(f.trace, ['page-reload'])
})

test('sync before Host upgrade cannot start a page reload loop', async t => {
  const f = fixture(t)
  f.ctx.modules.manifest.modules.push({ id: '@deepseek-ai/dsh-client-hmr', rev: 'old' })
  f.events.isHealthy = () => true
  const fetch = f.document.defaultView.fetch
  let hostUpgraded = false
  f.document.defaultView.fetch = async () => hostUpgraded ? fetch() : { ok: false, status: 404 }
  f.mount()
  await settle()
  assert.deepEqual(f.trace, [])
  assert.ok(f.errors.some(error => String(error).includes('HTTP 404')))
  hostUpgraded = true
  f.events.emit('omnimux:connected')
  await settle()
  assert.deepEqual(f.trace, ['page-reload'])
})

test('unmount cancels a pending legacy page migration', async t => {
  const f = fixture(t)
  f.ctx.modules.manifest.modules.push({ id: '@deepseek-ai/dsh-client-hmr', rev: 'old' })
  let respond
  f.document.defaultView.fetch = () => new Promise(resolve => { respond = resolve })
  f.mount()
  f.events.emit('omnimux:connected')
  f.dispose()
  respond({ ok: true, json: async () => ({ epoch: 'new-host', entries: [] }) })
  await settle()
  assert.deepEqual(f.trace, [])
})

test('reloads in lifecycle order, keeps unrelated styles, and deduplicates repeated notices', async t => {
  const f = fixture(t)
  f.mount()
  f.rebuilt('v2')
  f.rebuilt('v2')
  await settle()
  assert.deepEqual(f.trace, ['invalidate:v2', 'prefetch', 'unregister', 'remove-style', 'refresh'])
  assert.deepEqual(f.errors, [])
})

test('does not let a delayed snapshot roll a newer live notification backwards', async t => {
  const f = fixture(t)
  let respond
  f.document.defaultView.fetch = () => new Promise(resolve => { respond = resolve })
  f.mount()
  f.events.emit('omnimux:connected')
  f.rebuilt('v3')
  await settle()
  respond({ ok: true, json: async () => ({ epoch: 'host-1', entries: [{ id: 'omnimux', rev: 'v2' }] }) })
  await settle()
  assert.deepEqual(f.trace.filter(x => x.startsWith('invalidate')), ['invalidate:v3'])
})

test('reconnect catches missed revisions and a replaced Host refreshes the page', async t => {
  const f = fixture(t)
  f.mount()
  f.events.emit('omnimux:connected')
  await settle()
  f.setSnapshot({ epoch: 'host-1', entries: [{ id: 'omnimux', rev: 'missed' }] })
  f.events.emit('omnimux:connected')
  await settle()
  assert.ok(f.trace.includes('invalidate:missed'))
  f.setSnapshot({ epoch: 'host-2', entries: [{ id: 'omnimux', rev: 'new-startup' }] })
  f.events.emit('omnimux:connected')
  await settle()
  assert.equal(f.trace.at(-1), 'page-reload')
  assert.equal(f.trace.includes('invalidate:new-startup'), false)
})

test('hub self-reload keeps revision state across driver replacement', async t => {
  const f = fixture(t)
  const refresh = f.entry.refresh
  f.entry.refresh = async () => {
    f.dispose()
    await refresh()
    f.mount()
    f.events.emit('omnimux:connected')
  }
  f.setSnapshot({ epoch: 'host-1', entries: [{ id: 'omnimux', rev: 'v2' }] })
  f.mount()
  f.rebuilt('v2')
  await settle()
  assert.equal(f.trace.filter(x => x === 'refresh').length, 1)
  assert.deepEqual(f.errors, [])
})

test('unmount during prefetch cancels queued teardown', async t => {
  const f = fixture(t)
  let release
  f.ctx.modules.prefetch = () => new Promise(resolve => { release = resolve })
  f.mount()
  f.rebuilt('v2')
  await settle()
  f.dispose()
  release()
  await settle()
  assert.deepEqual(f.trace, ['invalidate:v2'])
})

test('fiberless materialization is reported and the same revision can retry', async t => {
  const f = fixture(t)
  const refresh = f.entry.refresh
  f.entry.refresh = async () => {}
  f.mount()
  f.rebuilt('v2')
  await settle()
  assert.ok(f.errors.some(error => String(error).includes('failed to materialize')))
  f.entry.refresh = refresh
  f.rebuilt('v2')
  await settle()
  assert.equal(f.trace.filter(x => x === 'invalidate:v2').length, 2)
  assert.ok(f.entry.fiber)
})

test('failed prefetch remains retryable and malformed notices are reported', async t => {
  const f = fixture(t)
  const prefetch = f.ctx.modules.prefetch
  f.ctx.modules.prefetch = async () => { throw new Error('missing bundle') }
  f.mount()
  f.rebuilt('v2')
  await settle()
  assert.equal(f.trace.includes('unregister'), false)
  f.ctx.modules.prefetch = prefetch
  f.rebuilt('v2')
  f.events.emit('omnimux:hmr:rebuilt', { id: 'omnimux' })
  await settle()
  assert.equal(f.trace.filter(x => x === 'invalidate:v2').length, 2)
  assert.ok(f.errors.some(error => String(error).includes('invalid HMR notification')))
})

test('preserves renderer-owned data-path stylesheets while removing factory-injected plugin styles', async t => {
  const f = fixture(t)
  f.document.querySelectorAll = () => [
    {
      getAttribute: (name) => name === 'data-plugin' ? 'omnimux' : null,
      hasAttribute: (name) => name === 'data-plugin',
      remove: () => f.trace.push('remove-legacy-style'),
    },
    {
      getAttribute: (name) => name === 'data-plugin' ? 'omnimux' : name === 'data-path' ? 'src/client/App.module.css' : null,
      hasAttribute: (name) => name === 'data-plugin' || name === 'data-path',
      remove: () => { throw new Error('removed renderer-owned stylesheet') },
    },
  ]
  f.mount()
  f.rebuilt('v2')
  await settle()
  assert.deepEqual(f.trace, ['invalidate:v2', 'prefetch', 'unregister', 'remove-legacy-style', 'refresh'])
  assert.deepEqual(f.errors, [])
})

test('ignores transient HTTP 503 during Host startup/shutdown and reconciles on reconnect', async t => {
  const f = fixture(t)
  const fetch = f.document.defaultView.fetch
  let unavailable = true
  f.document.defaultView.fetch = async () => (unavailable ? { ok: false, status: 503 } : fetch())
  f.setSnapshot({ epoch: 'host-1', entries: [{ id: 'omnimux', rev: 'v2' }] })
  f.mount()
  f.events.emit('omnimux:connected')
  await settle()
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, [])

  unavailable = false
  f.events.emit('omnimux:connected')
  await settle()
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, ['invalidate:v2', 'prefetch', 'unregister', 'remove-style', 'refresh'])
})

function multiPluginFixture(t, ids) {
  const listeners = new Map()
  const trace = []
  const errors = []
  const entries = ids.map(id => {
    const makeFiber = () => ({ runtime: { callback() {} }, await: async () => {} })
    const entry = {
      options: { name: id },
      fiber: makeFiber(),
      async refresh() {
        trace.push(`refresh:${id}`)
        entry.fiber = makeFiber()
      },
    }
    return entry
  })
  const events = {
    isHealthy: () => false,
    subscribe(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(listener)
      return () => listeners.get(type).delete(listener)
    },
    emit(type, payload) {
      for (const listener of [...(listeners.get(type) ?? [])]) listener({ payload })
    },
  }
  const ctx = {
    loader: { entries: () => entries },
    modules: {
      manifest: { modules: ids.map(id => ({ id, rev: 'initial' })) },
      invalidate(id, rev) { trace.push(`invalidate:${id}:${rev}`) },
      async prefetch(id) { trace.push(`prefetch:${id}`) },
    },
    registry: { delete() { trace.push('unregister') } },
    logger: { warn: message => errors.push(message), error: error => errors.push(error) },
  }
  let snapshot = { epoch: 'host-1', entries: ids.map(id => ({ id, rev: 'initial' })) }
  let fetchImpl = async () => ({ ok: true, status: 200, json: async () => snapshot })
  const defaultFetch = fetchImpl
  const document = {
    defaultView: {
      fetch: (url, init) => fetchImpl(url, init),
      location: { reload: () => trace.push('page-reload') },
    },
    querySelectorAll: () => [],
  }
  let dispose = () => {}
  function mount() { dispose = installWebSocketHmr(ctx, events, document) }
  t.after(() => dispose())
  const rebuilt = (id, rev) => events.emit('omnimux:hmr:rebuilt', { id, rev })
  return {
    ctx,
    entries,
    document,
    events,
    trace,
    errors,
    rebuilt,
    mount,
    dispose: () => dispose(),
    setSnapshot: value => { snapshot = value },
    setFetch: value => { fetchImpl = value ?? defaultFetch },
  }
}

function bundleLoadError(id, rev) {
  return new Error(`client-modules: could not load "${id}": bundle script plugins/??${id}/client.js&rev=${rev} failed to load (2 attempts)`)
}

test('disconnect cancels queued reloads, aborts snapshot fetches, and skips in-flight prefetch errors until reconnect', async t => {
  const ids = ['omnimux-assets', 'omnimux-influencer']
  const f = multiPluginFixture(t, ids)
  let rejectAssets
  const basePrefetch = f.ctx.modules.prefetch
  f.ctx.modules.prefetch = id => id === 'omnimux-assets'
    ? new Promise((_, reject) => { rejectAssets = reject })
    : basePrefetch(id)
  let snapshotAborted = false
  let rejectSnapshot
  f.setFetch((_url, init) => new Promise((_, reject) => {
    rejectSnapshot = reject
    init?.signal?.addEventListener('abort', () => {
      snapshotAborted = true
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    })
  }))
  f.mount()
  f.events.emit('omnimux:connected')
  f.rebuilt('omnimux-assets', 'v2')
  f.rebuilt('omnimux-influencer', 'v2')
  await settle()

  f.events.emit('omnimux:disconnected')
  rejectAssets(bundleLoadError('omnimux-assets', 'v2'))
  rejectSnapshot?.(Object.assign(new Error('aborted'), { name: 'AbortError' }))
  await settle()

  assert.equal(snapshotAborted, true)
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, ['invalidate:omnimux-assets:v2'])

  f.ctx.modules.prefetch = basePrefetch
  f.setFetch(null)
  f.setSnapshot({
    epoch: 'host-1',
    entries: ids.map(id => ({ id, rev: 'v2' })),
  })
  f.events.emit('omnimux:connected')
  await settle()

  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, [
    'invalidate:omnimux-assets:v2',
    'invalidate:omnimux-assets:v2',
    'prefetch:omnimux-assets',
    'unregister',
    'refresh:omnimux-assets',
    'invalidate:omnimux-influencer:v2',
    'prefetch:omnimux-influencer',
    'unregister',
    'refresh:omnimux-influencer',
  ])
})

test('bundle script failure before disconnect frame suppresses errors only when Host snapshot is unavailable', async t => {
  const unavailableCases = [
    { name: 'http-503', fetch: async () => ({ ok: false, status: 503 }) },
    { name: 'http-404', fetch: async () => ({ ok: false, status: 404 }) },
    { name: 'network-error', fetch: async () => { throw new TypeError('Failed to fetch') } },
  ]
  for (const row of unavailableCases) {
    const f = multiPluginFixture(t, ['omnimux-assets'])
    f.ctx.modules.prefetch = async () => { throw bundleLoadError('omnimux-assets', 'v2') }
    f.setFetch(row.fetch)
    f.mount()
    f.rebuilt('omnimux-assets', 'v2')
    await settle()
    assert.deepEqual(f.errors, [], `expected ${row.name} probe to suppress shutdown reload error`)
    f.dispose()
  }

  let probeCalls = 0
  const disposedRealm = multiPluginFixture(t, ['omnimux-assets'])
  disposedRealm.ctx.modules.prefetch = async () => { throw new Error('client-modules: Main Realm is disposed') }
  disposedRealm.setFetch(async () => {
    probeCalls += 1
    return { ok: true, status: 200, json: async () => ({ epoch: 'host-1', entries: [] }) }
  })
  disposedRealm.mount()
  disposedRealm.rebuilt('omnimux-assets', 'v2')
  await settle()
  assert.deepEqual(disposedRealm.errors, [])
  assert.equal(probeCalls, 0)
  disposedRealm.dispose()

  const healthyHostCases = [
    { name: 'http-200', fetch: async () => ({ ok: true, status: 200 }) },
    { name: 'http-401', fetch: async () => ({ ok: false, status: 401 }) },
    { name: 'http-403', fetch: async () => ({ ok: false, status: 403 }) },
    { name: 'http-500', fetch: async () => ({ ok: false, status: 500 }) },
    { name: 'probe-abort', fetch: async () => { throw Object.assign(new Error('timeout'), { name: 'AbortError' }) } },
  ]
  for (const row of healthyHostCases) {
    const f = multiPluginFixture(t, ['omnimux-assets'])
    f.ctx.modules.prefetch = async () => { throw bundleLoadError('omnimux-assets', 'v2') }
    f.setFetch(row.fetch)
    f.mount()
    f.rebuilt('omnimux-assets', 'v2')
    await settle()
    assert.ok(
      f.errors.some(error => String(error).includes('omnimux: HMR reload failed for omnimux-assets')),
      `expected ${row.name} probe to preserve genuine HMR reload error`,
    )
    f.dispose()
  }
})

test('stale reload queued before disconnect is skipped after reconnect', async t => {
  const f = multiPluginFixture(t, ['omnimux-assets', 'omnimux-influencer'])
  let releaseInfluencer
  const basePrefetch = f.ctx.modules.prefetch
  f.ctx.modules.prefetch = id => id === 'omnimux-influencer'
    ? new Promise(resolve => { releaseInfluencer = resolve })
    : basePrefetch(id)
  f.mount()
  f.rebuilt('omnimux-influencer', 'v2')
  f.rebuilt('omnimux-assets', 'v1-stale')
  await settle()

  f.events.emit('omnimux:disconnected')
  f.ctx.modules.prefetch = basePrefetch
  f.setSnapshot({
    epoch: 'host-1',
    entries: [
      { id: 'omnimux-influencer', rev: 'v2' },
      { id: 'omnimux-assets', rev: 'v2-fresh' },
    ],
  })
  f.events.emit('omnimux:connected')
  releaseInfluencer()
  await settle()

  assert.deepEqual(f.errors, [])
  assert.equal(f.trace.includes('invalidate:omnimux-assets:v1-stale'), false)
  assert.equal(f.trace.includes('invalidate:omnimux-assets:v2-fresh'), true)
  assert.equal(f.trace.includes('refresh:omnimux-assets'), true)
})

test('unmount while prefetch rejects does not log teardown error', async t => {
  const f = multiPluginFixture(t, ['omnimux-assets'])
  let rejectPrefetch
  f.ctx.modules.prefetch = () => new Promise((_, reject) => { rejectPrefetch = reject })
  f.mount()
  f.rebuilt('omnimux-assets', 'v2')
  await settle()

  f.dispose()
  rejectPrefetch(bundleLoadError('omnimux-assets', 'v2'))
  await settle()

  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, ['invalidate:omnimux-assets:v2'])
})

test('hub self-reload failure after old driver disposal is still logged', async t => {
  const f = multiPluginFixture(t, ['omnimux'])
  const entry = f.entries.at(0)
  entry.refresh = async () => {
    f.dispose()
    throw new Error('replacement factory crashed')
  }
  f.mount()
  f.rebuilt('omnimux', 'v2')
  await settle()

  assert.ok(f.errors.some(error => String(error).includes('omnimux: HMR reload failed for omnimux')))
  assert.ok(f.errors.some(error => String(error).includes('replacement factory crashed')))
})

test('transient unavailable probe without disconnect retries reconcile to recover the invalidated revision', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = multiPluginFixture(t, ['omnimux-assets'])
  let attempts = 0
  const basePrefetch = f.ctx.modules.prefetch
  f.ctx.modules.prefetch = async id => {
    attempts += 1
    if (attempts === 1) throw bundleLoadError(id, 'v2')
    return basePrefetch(id)
  }
  let hostUnavailable = true
  f.setFetch(async () => (
    hostUnavailable
      ? { ok: false, status: 503 }
      : { ok: true, status: 200, json: async () => ({ epoch: 'host-1', entries: [{ id: 'omnimux-assets', rev: 'v2' }] }) }
  ))
  f.mount()
  f.rebuilt('omnimux-assets', 'v2')
  await settle()
  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, ['invalidate:omnimux-assets:v2'])

  hostUnavailable = false
  t.mock.timers.tick(1500)
  await settle()

  assert.deepEqual(f.errors, [])
  assert.equal(attempts, 2)
  assert.deepEqual(f.trace, [
    'invalidate:omnimux-assets:v2',
    'invalidate:omnimux-assets:v2',
    'prefetch:omnimux-assets',
    'unregister',
    'refresh:omnimux-assets',
  ])
})

test('persistent 404 or 503 without disconnect surfaces snapshot error after retry delay', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const status of [404, 503]) {
    const f = multiPluginFixture(t, ['omnimux-assets'])
    f.ctx.modules.prefetch = async () => { throw bundleLoadError('omnimux-assets', 'v2') }
    f.setFetch(async () => ({ ok: false, status }))
    f.mount()
    f.rebuilt('omnimux-assets', 'v2')
    await settle()
    assert.deepEqual(f.errors, [])

    t.mock.timers.tick(1500)
    await settle()

    assert.ok(
      f.errors.some(error => String(error).includes(`HMR snapshot HTTP ${status}`)),
      `expected persistent HTTP ${status} retry to surface snapshot error`,
    )
    f.dispose()
  }
})

test('disconnect aborts a stalled availability probe that ignores signal and unblocks reconnect reloads', async t => {
  const f = multiPluginFixture(t, ['omnimux-assets'])
  let probeSignalAborted = false
  let failAssets = true
  const basePrefetch = f.ctx.modules.prefetch
  f.ctx.modules.prefetch = async id => {
    if (failAssets) throw bundleLoadError(id, 'v2')
    return basePrefetch(id)
  }
  f.setFetch((_url, init) => {
    init?.signal?.addEventListener('abort', () => { probeSignalAborted = true }, { once: true })
    return new Promise(() => {})
  })
  f.mount()
  f.rebuilt('omnimux-assets', 'v2')
  await settle()

  f.events.emit('omnimux:disconnected')
  await settle()
  assert.equal(probeSignalAborted, true)

  failAssets = false
  f.setFetch(null)
  f.setSnapshot({ epoch: 'host-1', entries: [{ id: 'omnimux-assets', rev: 'v2' }] })
  f.events.emit('omnimux:connected')
  await settle()

  assert.deepEqual(f.errors, [])
  assert.ok(f.trace.includes('refresh:omnimux-assets'))
})

test('real 1500ms availability probe timeout preserves genuine HMR reload error', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const f = multiPluginFixture(t, ['omnimux-assets'])
  f.ctx.modules.prefetch = async () => { throw bundleLoadError('omnimux-assets', 'v2') }
  f.setFetch((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(Object.assign(new Error('probe timed out'), { name: 'AbortError' }))
    }, { once: true })
  }))
  f.mount()
  f.rebuilt('omnimux-assets', 'v2')
  await settle()
  assert.deepEqual(f.errors, [])

  t.mock.timers.tick(1500)
  await settle()

  assert.ok(f.errors.some(error => String(error).includes('omnimux: HMR reload failed for omnimux-assets')))
})

test('healthy mount triggers initial reconcile and skips errors once disconnected', async t => {
  const f = multiPluginFixture(t, ['omnimux-assets'])
  f.events.isHealthy = () => true
  f.setSnapshot({ epoch: 'host-1', entries: [{ id: 'omnimux-assets', rev: 'v2' }] })
  f.mount()
  await settle()

  assert.deepEqual(f.errors, [])
  assert.deepEqual(f.trace, [
    'invalidate:omnimux-assets:v2',
    'prefetch:omnimux-assets',
    'unregister',
    'refresh:omnimux-assets',
  ])
})
