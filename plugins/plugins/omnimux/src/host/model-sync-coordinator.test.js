import { AsyncLocalStorage } from 'node:async_hooks'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { readLocalCliOAuthGrantAsync } from '../agents/cli-credential-import.js'
import { resolveReadOnlySnapshot } from '../catalog/cloud/current.js'
import { parseHubConfig } from '../config.js'
import { mapBotEventToHubEvent, mountHostInjectedRoutes } from './http-wiring.js'
import { createModelSyncCoordinator } from './model-sync-coordinator.js'

describe('host/model-sync-coordinator & http-wiring lifecycle (#875)', () => {
  it('disposes registeredScope.watch, clears injected configEditor on unmount, and prevents post-dispose retry timers', async () => {
    let watchStopped = false
    const effectCleanups = []
    const editorCleanups = []
    let onConfigEditorMount = null
    let resolvePendingComposer = null
    const pendingCloudResolvers = []
    let composerSyncCalls = 0
    let cloudPendingCalls = 0

    const settingsService = {
      register() {
        return {
          get() { return {} },
          watch() {
            return () => { watchStopped = true }
          },
        }
      },
    }

    const ctx = {
      get(key) {
        if (key === 'settings') return settingsService
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      inject(deps, callback) {
        if (Array.isArray(deps) && deps.includes('configEditor')) {
          onConfigEditorMount = callback
        }
      },
      on() {},
      emit() {},
    }

    const coordinator = createModelSyncCoordinator(ctx, {
      hub: parseHubConfig({}),
      siteBaseUrl: 'https://omnimux.ai',
      modelKeys: { async resolve() { return null } },
      accountCatalog: {
        resolve: () => resolveReadOnlySnapshot(),
        diagnosticsView: () => ({}),
      },
      hubEvents: { emit() {} },
      composerSync: {
        async sync() {
          composerSyncCalls += 1
          return new Promise((resolve) => {
            resolvePendingComposer = resolve
          })
        },
      },
      cloudChatSync: {
        async sync() { return { ok: true } },
        async clear() { return { ok: true } },
        async syncIfPending() {
          cloudPendingCalls += 1
          return new Promise((resolve) => {
            pendingCloudResolvers.push(resolve)
          })
        },
      },
    })

    coordinator.start()
    assert.equal(typeof onConfigEditorMount, 'function')

    const mockEditor = { entries: async () => [] }
    onConfigEditorMount({
      configEditor: mockEditor,
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') editorCleanups.push(cleanup)
      },
    })
    assert.equal(coordinator.getConfigEditor(), mockEditor)

    const composerCallsBeforeDispose = composerSyncCalls
    const cloudCallsBeforeExplicit = cloudPendingCalls
    const cloudPromise = coordinator.runCloudChatSync({ mode: 'pending' })
    const composerPromise = coordinator.syncComposerList(0)

    // Dispose plugin before in-flight syncs settle
    for (const cleanup of effectCleanups) cleanup()
    assert.equal(watchStopped, true)

    // Unmount configEditor ref cleanly
    for (const cleanup of editorCleanups) cleanup()
    assert.equal(coordinator.getConfigEditor(), null)

    // Resolve the pre-dispose in-flight promises with retryable responses
    resolvePendingComposer?.({ reason: 'namespace-absent' })
    for (const resolveCloud of pendingCloudResolvers) resolveCloud({ retryable: true })
    await Promise.all([composerPromise, cloudPromise])

    // Wait slightly beyond the first 300ms backoff window to verify no retry timer was scheduled post-dispose
    await new Promise((resolve) => setTimeout(resolve, 350))
    assert.equal(composerSyncCalls, composerCallsBeforeDispose + 1)
    assert.equal(cloudPendingCalls, cloudCallsBeforeExplicit + 1)
  })

  it('maps bot events cleanly and clears httpDeps.sessionQuery when sessionQuery unmounts', () => {
    assert.deepEqual(mapBotEventToHubEvent({ type: 'room-event', payload: { id: 1 } }), {
      type: 'omnimux:bots-room-event',
      payload: { id: 1 },
    })
    assert.deepEqual(mapBotEventToHubEvent({ type: 'approval', payload: undefined }), {
      type: 'omnimux:bots-approval',
      payload: undefined,
    })
    assert.deepEqual(mapBotEventToHubEvent({ type: 'memory-changed' }), {
      type: 'omnimux:bots-memory-changed',
    })
    assert.deepEqual(mapBotEventToHubEvent({ type: 'local-agents-changed', payload: { count: 2 } }), {
      type: 'omnimux:bots-local-agents-changed',
      payload: { count: 2 },
    })
    assert.deepEqual(mapBotEventToHubEvent({ type: 'other' }), {
      type: 'omnimux:bots-changed',
    })

    const sessionCleanups = []
    let onSessionQueryMount = null
    const httpDeps = { sessionQuery: null }
    const ctx = {
      inject(deps, callback) {
        if (Array.isArray(deps) && deps.includes('sessionQuery')) {
          onSessionQueryMount = callback
        }
      },
    }

    mountHostInjectedRoutes(ctx, {
      hub: {},
      store: {},
      hubEvents: { emit() {} },
      mailbox: {},
      httpDeps,
      ffmpegResolver: null,
      sessionModelPreference: {},
      readReferenceStorageConfig: () => undefined,
    })

    assert.equal(typeof onSessionQueryMount, 'function')
    const mockQuery = { observeSession() {} }
    onSessionQueryMount({
      sessionQuery: mockQuery,
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') sessionCleanups.push(cleanup)
      },
    })
    assert.equal(httpDeps.sessionQuery, mockQuery)

    for (const cleanup of sessionCleanups) cleanup()
    assert.equal(httpDeps.sessionQuery, null)
  })

  it('ignores inherited Object.prototype property names in mapBotEventToHubEvent', () => {
    assert.deepEqual(mapBotEventToHubEvent({ type: 'toString' }), {
      type: 'omnimux:bots-changed',
    })
    assert.deepEqual(mapBotEventToHubEvent({ type: 'constructor', payload: { a: 1 } }), {
      type: 'omnimux:bots-changed',
      payload: { a: 1 },
    })
  })

  it('exits hmr.executing for background syncs triggered inside an active transaction', async () => {
    const hmrTx = new AsyncLocalStorage()
    const observedStores = {
      composer: [],
      cloud: [],
      reconcile: [],
    }
    const listeners = new Map()
    const effectCleanups = []
    const allSyncsDone = Promise.withResolvers()
    let adapterComposerDone = false
    let adapterCloudDone = false
    let reconcileDone = false
    const checkDone = () => {
      if (adapterComposerDone && adapterCloudDone && reconcileDone) allSyncsDone.resolve()
    }

    const fakeCredentials = { describeRecord: async () => ({ configured: false }) }
    const fakeEditor = { entries: () => [] }
    const fakeHmr = { executing: hmrTx }
    const ctx = {
      get(key) {
        if (key === 'credentials') return fakeCredentials
        if (key === 'configEditor') return fakeEditor
        if (key === 'hmr') return fakeHmr
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      inject() {},
      on(event, handler) {
        const list = listeners.get(event) ?? []
        list.push(handler)
        listeners.set(event, list)
      },
      emit() {},
    }

    await hmrTx.run(true, async () => {
      const coordinator = createModelSyncCoordinator(ctx, {
        hub: parseHubConfig({}),
        siteBaseUrl: 'https://omnimux.ai',
        modelKeys: { async resolve() { return null } },
        accountCatalog: {
          resolve: () => resolveReadOnlySnapshot(),
          diagnosticsView: () => ({}),
        },
        hubEvents: { emit() {} },
        composerSync: {
          async sync() {
            observedStores.composer.push(hmrTx.getStore())
            if (observedStores.composer.length >= 2) {
              adapterComposerDone = true
              checkDone()
            }
            return { written: false, reason: 'unchanged' }
          },
        },
        cloudChatSync: {
          async sync() {
            observedStores.cloud.push(hmrTx.getStore())
            return { ok: true }
          },
          async clear() { return { ok: true } },
          async syncIfPending() {
            observedStores.cloud.push(hmrTx.getStore())
            adapterCloudDone = true
            checkDone()
            return { ok: true }
          },
        },
        reconcileSubscriptions: async () => {
          observedStores.reconcile.push(hmrTx.getStore())
          reconcileDone = true
          checkDone()
          return []
        },
      })

      coordinator.start()
      for (const handler of listeners.get('llm/adapters-updated') ?? []) handler()
      for (const handler of listeners.get('settings/document-updated') ?? []) handler('omnimux')
      await allSyncsDone.promise
    })

    for (const cleanup of effectCleanups) cleanup()
    assert.ok(observedStores.composer.length >= 2)
    assert.ok(observedStores.cloud.length >= 2)
    assert.ok(observedStores.reconcile.length >= 1)
    assert.ok(observedStores.composer.every((store) => store === undefined), `composer saw store: ${String(observedStores.composer)}`)
    assert.ok(observedStores.cloud.every((store) => store === undefined), `cloud saw store: ${String(observedStores.cloud)}`)
    assert.ok(observedStores.reconcile.every((store) => store === undefined), `reconcile saw store: ${String(observedStores.reconcile)}`)
  })

  it('coalesces overlapping runSubscriptionReconcile triggers into one in-flight and one trailing run', async () => {
    const injectCallbacks = new Map()
    const effectCleanups = []
    let releaseFirstReconcile
    let reconcileStarts = 0
    const firstReconcileEntered = Promise.withResolvers()
    const secondReconcileDone = Promise.withResolvers()

    const fakeCredentials = { describeRecord: async () => ({ configured: false }) }
    const fakeEditor = { entries: () => [] }
    const ctx = {
      get(key) {
        if (key === 'credentials') return fakeCredentials
        if (key === 'configEditor') return fakeEditor
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      inject(deps, callback) {
        if (Array.isArray(deps)) {
          if (deps.includes('credentials')) injectCallbacks.set('credentials', callback)
          if (deps.includes('configEditor')) injectCallbacks.set('configEditor', callback)
        }
      },
      on() {},
      emit() {},
    }

    const coordinator = createModelSyncCoordinator(ctx, {
      hub: parseHubConfig({}),
      siteBaseUrl: 'https://omnimux.ai',
      modelKeys: { async resolve() { return null } },
      accountCatalog: {
        resolve: () => resolveReadOnlySnapshot(),
        diagnosticsView: () => ({}),
      },
      hubEvents: { emit() {} },
      composerSync: { async sync() { return { written: false, reason: 'unchanged' } } },
      cloudChatSync: { async sync() { return { ok: true } }, async clear() { return { ok: true } }, async syncIfPending() { return { ok: true } } },
      reconcileSubscriptions: async () => {
        reconcileStarts += 1
        if (reconcileStarts === 1) {
          firstReconcileEntered.resolve()
          await new Promise((resolve) => { releaseFirstReconcile = resolve })
        } else {
          secondReconcileDone.resolve()
        }
        return []
      },
    })

    coordinator.start()
    await firstReconcileEntered.promise
    injectCallbacks.get('credentials')?.({ credentials: fakeCredentials })
    injectCallbacks.get('configEditor')?.({ configEditor: fakeEditor })
    assert.equal(reconcileStarts, 1, 'overlapping triggers must coalesce behind the in-flight reconcile')

    releaseFirstReconcile()
    await secondReconcileDone.promise
    for (const cleanup of effectCleanups) cleanup()
    assert.equal(reconcileStarts, 2, 'coalesced triggers must run exactly one trailing reconcile')
  })

  it('syncs fresher CLI grants before llm/stream with single-flight coalescing and skips non-CLI routes', async () => {
    const now = Date.now()
    const stale = { kind: 'grant', payload: { type: 'oauth', access: 'old-at', refresh: 'old-rt', expires: now - 60_000, accountId: 'acct-1' } }
    const fresh = { kind: 'grant', payload: { type: 'oauth', access: 'new-at', refresh: 'new-rt', expires: now + 600_000, accountId: 'acct-1' } }
    const credRecords = new Map([['llm-pi-ai/openai-codex', stale]])
    const listeners = new Map()
    const effectCleanups = []
    let omnimuxCliSource = 'cli'
    let syncCalls = 0
    const syncEntered = Promise.withResolvers()
    const releaseSync = Promise.withResolvers()

    const fakeSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: omnimuxCliSource } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' }, omnimux: { apiKeyEnv: 'OMNIMUX_API_KEY' } } } },
      ],
    }
    const fakeCredentials = {
      describeRecord: async (key) => ({ configured: credRecords.has(key) }),
      readRecord: async (key) => credRecords.get(key),
      modifyRecord: async (key, mutate) => {
        const next = await mutate(credRecords.get(key))
        if (next !== undefined) credRecords.set(key, next)
        return credRecords.get(key)
      },
    }
    const ctx = {
      get(key) {
        if (key === 'settings') return fakeSettings
        if (key === 'credentials') return fakeCredentials
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      on(event, fn) {
        const list = listeners.get(event) ?? []
        list.push(fn)
        listeners.set(event, list)
      },
      emit() {},
    }

    const coordinator = createModelSyncCoordinator(ctx, {
      hub: parseHubConfig({}),
      siteBaseUrl: 'https://omnimux.ai',
      modelKeys: { async resolve() { return null } },
      accountCatalog: { resolve: () => resolveReadOnlySnapshot(), diagnosticsView: () => ({}) },
      hubEvents: { emit() {} },
      composerSync: { async sync() { return { written: false, reason: 'unchanged' } } },
      cloudChatSync: { async sync() { return { ok: true } }, async clear() { return { ok: true } }, async syncIfPending() { return { ok: true } } },
      reconcileSubscriptions: async () => [],
      syncCliGrant: async ({ agentId, forceOnAuthFailure }) => {
        assert.equal(agentId, 'codex')
        assert.equal(forceOnAuthFailure, false)
        syncCalls += 1
        syncEntered.resolve()
        await releaseSync.promise
        credRecords.set('llm-pi-ai/openai-codex', fresh)
        return { ok: true, updated: true, providerId: 'openai-codex', reason: 'synced' }
      },
    })
    coordinator.start()
    const streamListener = listeners.get('llm/stream')[0]

    // Non-subscription provider passes straight through synchronously.
    let sentinelCalled = 0
    const sentinel = { syncPass: true }
    assert.equal(streamListener({ provider: 'omnimux' }, () => { sentinelCalled += 1; return sentinel }), sentinel)
    assert.equal(sentinelCalled, 1)

    // oauth-owned openai-codex passes straight through synchronously.
    omnimuxCliSource = 'oauth'
    assert.equal(streamListener({ provider: 'openai-codex' }, () => { sentinelCalled += 1; return sentinel }), sentinel)
    assert.equal(sentinelCalled, 2)
    assert.equal(syncCalls, 0)

    // Concurrent CLI-owned calls coalesce behind one in-flight sync and read fresh grant before yielding.
    omnimuxCliSource = 'cli'
    const observedAccess = []
    const makeNext = () => (async function* () {
      observedAccess.push(credRecords.get('llm-pi-ai/openai-codex')?.payload?.access)
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()

    const s1 = streamListener({ provider: 'openai-codex' }, makeNext)
    const s2 = streamListener({ provider: 'openai-codex' }, makeNext)
    const consume = async (iter) => {
      const out = []
      for await (const chunk of iter) out.push(chunk)
      return out
    }
    const p1 = consume(s1)
    const p2 = consume(s2)
    await syncEntered.promise
    assert.equal(syncCalls, 1)
    assert.deepEqual(observedAccess, [])
    releaseSync.resolve()
    await Promise.all([p1, p2])
    assert.deepEqual(observedAccess, ['new-at', 'new-at'])
    for (const cleanup of effectCleanups) cleanup()
  })

  it('recovers once per (turn, step) on AUTH in agent/request-finish and falls through on repeat or unchanged grant', async () => {
    const listeners = new Map()
    const effectCleanups = []
    const syncCalls = []
    let nextResult = { ok: true, updated: true, providerId: 'openai-codex', reason: 'synced' }

    const fakeSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } } } },
      ],
    }
    const fakeCredentials = { describeRecord: async () => ({ configured: true }) }
    const ctx = {
      get(key) {
        if (key === 'settings') return fakeSettings
        if (key === 'credentials') return fakeCredentials
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      on(event, fn) {
        const list = listeners.get(event) ?? []
        list.push(fn)
        listeners.set(event, list)
      },
      emit() {},
    }

    const coordinator = createModelSyncCoordinator(ctx, {
      hub: parseHubConfig({}),
      siteBaseUrl: 'https://omnimux.ai',
      modelKeys: { async resolve() { return null } },
      accountCatalog: { resolve: () => resolveReadOnlySnapshot(), diagnosticsView: () => ({}) },
      hubEvents: { emit() {} },
      composerSync: { async sync() { return { written: false, reason: 'unchanged' } } },
      cloudChatSync: { async sync() { return { ok: true } }, async clear() { return { ok: true } }, async syncIfPending() { return { ok: true } } },
      reconcileSubscriptions: async () => [],
      syncCliGrant: async ({ agentId, forceOnAuthFailure }) => {
        syncCalls.push({ agentId, forceOnAuthFailure })
        return nextResult
      },
    })
    coordinator.start()
    const onFinish = listeners.get('agent/request-finish')[0]
    const session = {}
    const authPayload = (turn, step, provider = 'openai-codex') => ({
      agent: { session },
      turn,
      step,
      config: { provider },
      reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } },
      signal: new AbortController().signal,
    })

    let nextCalls = 0
    const next = async () => { nextCalls += 1; return { kind: 'fallthrough' } }

    // First AUTH failure on (1, 1) syncs with forceOnAuthFailure=true and triggers retry.
    assert.deepEqual(await onFinish(authPayload(1, 1), next), { kind: 'retry' })
    assert.deepEqual(syncCalls, [{ agentId: 'codex', forceOnAuthFailure: true }])
    assert.equal(nextCalls, 0)

    // Second AUTH failure on same (1, 1) skips recovery and calls next().
    assert.deepEqual(await onFinish(authPayload(1, 1), next), { kind: 'fallthrough' })
    assert.equal(syncCalls.length, 1)
    assert.equal(nextCalls, 1)

    // Next step (1, 2) with unchanged CLI grant falls through cleanly without looping.
    nextResult = { ok: true, updated: false, providerId: 'openai-codex', reason: 'unchanged' }
    assert.deepEqual(await onFinish(authPayload(1, 2), next), { kind: 'fallthrough' })
    assert.equal(syncCalls.length, 2)
    assert.equal(nextCalls, 2)

    // Non-AUTH error, non-CLI provider, or missing session/agent scope skips sync entirely (fail-closed).
    await onFinish({ ...authPayload(1, 3), reason: { kind: 'error', failure: { code: 'RATE_LIMIT', message: '429' } } }, next)
    await onFinish(authPayload(1, 4, 'omnimux'), next)
    await onFinish({ ...authPayload(1, 5), agent: undefined }, next)
    assert.equal(syncCalls.length, 2)
    assert.equal(nextCalls, 5)

    // payload.agent without session still enforces once-per-(turn, step).
    nextResult = { ok: true, updated: true, providerId: 'openai-codex', reason: 'synced' }
    const agentOnly = { id: 'agent-no-session' }
    assert.deepEqual(await onFinish({ ...authPayload(2, 1), agent: agentOnly }, next), { kind: 'retry' })
    assert.deepEqual(await onFinish({ ...authPayload(2, 1), agent: agentOnly }, next), { kind: 'fallthrough' })

    // Pre-aborted signal skips sync and delegates to next().
    const aborted = new AbortController()
    aborted.abort()
    assert.deepEqual(await onFinish({ ...authPayload(2, 2), signal: aborted.signal }, next), { kind: 'fallthrough' })
    assert.equal(syncCalls.length, 3)
    for (const cleanup of effectCleanups) cleanup()
  })

  it('retries a concurrent Session B on AUTH when Session A already advanced the CLI grant, and calls next() on mid-await dispose', async () => {
    const listeners = new Map()
    const effectCleanups = []
    let grantUpdated = false
    let disposeDuringSync = false
    let syncThrows = false
    const fakeSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } } } },
      ],
    }
    const fakeCredentials = { describeRecord: async () => ({ configured: true }) }
    const ctx = {
      get(key) {
        if (key === 'settings') return fakeSettings
        if (key === 'credentials') return fakeCredentials
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      on(event, fn) {
        const list = listeners.get(event) ?? []
        list.push(fn)
        listeners.set(event, list)
      },
      emit() {},
    }
    const coordinator = createModelSyncCoordinator(ctx, {
      hub: parseHubConfig({}),
      siteBaseUrl: 'https://omnimux.ai',
      modelKeys: { async resolve() { return null } },
      accountCatalog: { resolve: () => resolveReadOnlySnapshot(), diagnosticsView: () => ({}) },
      hubEvents: { emit() {} },
      composerSync: { async sync() { return { written: false, reason: 'unchanged' } } },
      cloudChatSync: { async sync() { return { ok: true } }, async clear() { return { ok: true } }, async syncIfPending() { return { ok: true } } },
      reconcileSubscriptions: async () => [],
      syncCliGrant: async () => {
        if (syncThrows) throw new Error('disk-error')
        if (disposeDuringSync) {
          for (const cleanup of effectCleanups.splice(0)) cleanup()
          return { ok: true, updated: false, providerId: 'openai-codex', reason: 'disposed' }
        }
        if (!grantUpdated) {
          grantUpdated = true
          return { ok: true, updated: true, providerId: 'openai-codex', reason: 'synced' }
        }
        return { ok: true, updated: false, providerId: 'openai-codex', reason: 'up-to-date' }
      },
    })
    coordinator.start()
    const streamListener = listeners.get('llm/stream')[0]
    const onFinish = listeners.get('agent/request-finish')[0]

    // Both sessions dispatch at revision 0.
    const drain = async (iter) => { for await (const _ of iter) {} }
    await drain(streamListener({ provider: 'openai-codex', sessionId: 'sess-a' }, async function* () { yield { type: 'finish', reason: { kind: 'stop' } } }))
    // Reset grantUpdated after pre-sync so A's AUTH performs the v1->v2 bump.
    grantUpdated = false
    let nextCalls = 0
    const next = async () => { nextCalls += 1; return { kind: 'fallthrough' } }
    // Session B records rev=0 before Session A recovers.
    const sessionB = { id: 'sess-b' }
    const sessionA = { id: 'sess-a' }
    // Simulate B having dispatched at rev=1 (after initial pre-sync) and A advancing rev to 2.
    await drain(streamListener({ provider: 'openai-codex', sessionId: 'sess-b' }, async function* () { yield { type: 'finish', reason: { kind: 'stop' } } }))
    grantUpdated = false
    assert.deepEqual(await onFinish({
      agent: { session: sessionA }, turn: 1, step: 1, config: { provider: 'openai-codex' },
      reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } }, signal: new AbortController().signal,
    }, next), { kind: 'retry' })
    // Session B hits AUTH next; sync returns updated:false, yet rev advanced since B dispatched so B retries once.
    assert.deepEqual(await onFinish({
      agent: { session: sessionB }, turn: 1, step: 1, config: { provider: 'openai-codex' },
      reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } }, signal: new AbortController().signal,
    }, next), { kind: 'retry' })
    assert.equal(nextCalls, 0)

    // Throwing syncCliGrant falls through to next().
    syncThrows = true
    assert.deepEqual(await onFinish({
      agent: { session: { id: 'sess-c' } }, turn: 1, step: 1, config: { provider: 'openai-codex' },
      reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } }, signal: new AbortController().signal,
    }, next), { kind: 'fallthrough' })
    assert.equal(nextCalls, 1)

    // Mid-await dispose delegates to next() instead of dropping the waterfall.
    syncThrows = false
    disposeDuringSync = true
    assert.deepEqual(await onFinish({
      agent: { session: { id: 'sess-d' } }, turn: 1, step: 1, config: { provider: 'openai-codex' },
      reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } }, signal: new AbortController().signal,
    }, next), { kind: 'fallthrough' })
    assert.equal(nextCalls, 2)
  })

  it('recovers an expired stored Codex grant from a temp CODEX_HOME/auth.json before dispatch so no 401 refresh fires', async () => {
    const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'omnimux-codex-e2e-'))
    const codexHome = path.join(tempHome, 'codex-home')
    fs.mkdirSync(codexHome, { recursive: true })
    const makeJwt = (expSec, accountId) => {
      const h = Buffer.from(JSON.stringify({ alg: 'RS256' })).toString('base64url')
      const b = Buffer.from(JSON.stringify({ exp: expSec, 'https://api.openai.com/auth': { chatgpt_account_id: accountId } })).toString('base64url')
      return `${h}.${b}.sig`
    }
    const nowSec = Math.floor(Date.now() / 1000)
    const expiredAccess = makeJwt(nowSec - 3600, 'acct-e2e')
    const freshAccess = makeJwt(nowSec + 86_400, 'acct-e2e')
    fs.writeFileSync(path.join(codexHome, 'auth.json'), JSON.stringify({
      auth_mode: 'chatgpt',
      tokens: { access_token: freshAccess, refresh_token: 'rt-fresh', account_id: 'acct-e2e' },
    }))

    const credRecords = new Map([['llm-pi-ai/openai-codex', {
      kind: 'grant',
      payload: { type: 'oauth', access: expiredAccess, refresh: 'rt-dead', expires: (nowSec - 3600) * 1000, accountId: 'acct-e2e' },
    }]])
    const listeners = new Map()
    const effectCleanups = []
    const fakeSettings = {
      describe: () => [
        { ns: 'omnimux', revision: 1, value: { cliCatalogSources: { codex: 'cli' } } },
        { ns: 'llm-pi-ai', revision: 1, value: { providers: { 'openai-codex': { displayName: 'Codex', transport: 'sse' } } } },
      ],
    }
    const fakeCredentials = {
      describeRecord: async (key) => ({ configured: credRecords.has(key) }),
      readRecord: async (key) => credRecords.get(key),
      modifyRecord: async (key, mutate) => {
        const next = await mutate(credRecords.get(key))
        if (next !== undefined) credRecords.set(key, next)
        return credRecords.get(key)
      },
    }
    const ctx = {
      get(key) {
        if (key === 'settings') return fakeSettings
        if (key === 'credentials') return fakeCredentials
        return undefined
      },
      effect(factory) {
        const cleanup = factory()
        if (typeof cleanup === 'function') effectCleanups.push(cleanup)
      },
      on(event, fn) {
        const list = listeners.get(event) ?? []
        list.push(fn)
        listeners.set(event, list)
      },
      emit() {},
    }

    try {
      const coordinator = createModelSyncCoordinator(ctx, {
        hub: parseHubConfig({}),
        siteBaseUrl: 'https://omnimux.ai',
        modelKeys: { async resolve() { return null } },
        accountCatalog: { resolve: () => resolveReadOnlySnapshot(), diagnosticsView: () => ({}) },
        hubEvents: { emit() {} },
        composerSync: { async sync() { return { written: false, reason: 'unchanged' } } },
        cloudChatSync: { async sync() { return { ok: true } }, async clear() { return { ok: true } }, async syncIfPending() { return { ok: true } } },
        reconcileSubscriptions: async () => [],
        readCliGrant: (agentId, opts) => readLocalCliOAuthGrantAsync(agentId, {
          ...opts,
          home: tempHome,
          env: { HOME: tempHome, CODEX_HOME: codexHome },
        }),
      })
      coordinator.start()

      const streamListener = listeners.get('llm/stream')[0]
      let refreshCalled = false
      const chunks = []
      for await (const chunk of streamListener({ provider: 'openai-codex' }, async function* () {
        const current = await fakeCredentials.readRecord('llm-pi-ai/openai-codex')
        if (Date.now() + 5 * 60 * 1000 >= current.payload.expires) {
          refreshCalled = true
          yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: '401' } } }
          return
        }
        assert.equal(current.payload.access, freshAccess)
        assert.equal(current.payload.refresh, 'rt-fresh')
        yield { type: 'finish', reason: { kind: 'stop' } }
      })) {
        chunks.push(chunk)
      }
      assert.equal(refreshCalled, false)
      assert.equal(chunks[0]?.reason?.kind, 'stop')
    } finally {
      for (const cleanup of effectCleanups) cleanup()
      fs.rmSync(tempHome, { recursive: true, force: true })
    }
  })
})
