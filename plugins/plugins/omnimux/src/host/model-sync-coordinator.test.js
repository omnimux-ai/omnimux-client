import { AsyncLocalStorage } from 'node:async_hooks'
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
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
})
