const REBUILT_EVENT = 'omnimux:hmr:rebuilt'
const STATE_KEY = Symbol.for('omnimux.hmr.state')
const LEGACY_HMR_ID = '@deepseek-ai/dsh-client-hmr'
const SHUTDOWN_PROBE_TIMEOUT_MS = 1500
const BUNDLE_LOAD_ERROR_RE = /bundle script .+ failed to load/i
const REALM_DISPOSED_ERROR_RE = /Main Realm is disposed/i

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

function isBundleLoadError(error) {
  return BUNDLE_LOAD_ERROR_RE.test(errorMessage(error))
}

function isRealmDisposedError(error) {
  return REALM_DISPOSED_ERROR_RE.test(errorMessage(error))
}

/**
 * Serial plugin replacement using the installed Loader and module services.
 * The unload order follows dsh-client-hmr at the repository's Harness pin.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{subscribe: Function, isHealthy?: Function}} events
 * @param {Document} document
 */
export function installWebSocketHmr(ctx, events, document, options = {}) {
  const target = document.defaultView
  const fetchSnapshot = options.fetch ?? target.fetch.bind(target)
  const reloadPage = options.reloadPage ?? (() => target.location.reload())
  const legacyDriver = ctx.modules.manifest.modules.some(({ id }) => id === LEGACY_HMR_ID)
  if (target[STATE_KEY]?.modules !== ctx.modules) {
    target[STATE_KEY] = {
      modules: ctx.modules,
      revisions: new Map(ctx.modules.manifest.modules.map(({ id, rev }) => [id, rev])),
      queue: Promise.resolve(),
      epoch: null,
    }
  }
  // State outlives the hub fiber so its own rebuild cannot restart from boot revisions.
  const state = target[STATE_KEY]
  let disposed = false
  let connectionLost = false
  // Bumped on connect/disconnect so queued reloads from a prior socket generation cannot run after reconnect.
  let connectionEpoch = 0
  let snapshotRequest = null
  const notifications = new Map()

  const isReloadCancelled = queuedEpoch => disposed || connectionLost || queuedEpoch !== connectionEpoch

  async function isHostUnavailable() {
    const probe = new AbortController()
    const timer = setTimeout(() => probe.abort(), SHUTDOWN_PROBE_TIMEOUT_MS)
    try {
      const response = await fetchSnapshot('/omnimux/hmr/revisions', { signal: probe.signal })
      return response.status === 503 || response.status === 404
    } catch (error) {
      return error?.name !== 'AbortError'
    } finally {
      clearTimeout(timer)
    }
  }

  async function reload(id, rev, queuedEpoch) {
    if (isReloadCancelled(queuedEpoch) || state.revisions.get(id) === rev) return
    const entry = [...ctx.loader.entries()].find(row => row.options.name === id)
    if (!entry) throw new Error(`HMR entry is not loaded: ${id}`)

    ctx.modules.invalidate(id, rev)
    state.revisions.delete(id)
    await ctx.modules.prefetch(id)
    // Unmount or Host disconnect during prefetch must not tear down a plugin afterwards.
    if (isReloadCancelled(queuedEpoch)) return
    const oldFiber = entry.fiber
    if (oldFiber) {
      if (oldFiber.runtime !== null) ctx.registry.delete(oldFiber.runtime.callback)
      while (oldFiber.inertia !== undefined) await oldFiber.inertia
      delete entry.fiber
    }
    for (const style of document.querySelectorAll('style[data-plugin]')) {
      // Preserve renderer-owned meta.stylesheets nodes (data-path) while cleaning factory-injected styles.
      const managedByRenderer = typeof style.hasAttribute === 'function'
        ? style.hasAttribute('data-path')
        : (typeof style.getAttribute === 'function' && style.getAttribute('data-path') != null && style.getAttribute('data-path') !== id)
      if (style.getAttribute('data-plugin') === id && !managedByRenderer) style.remove()
    }
    await entry.refresh()
    if (!entry.fiber) throw new Error(`HMR entry failed to materialize: ${id}`)
    await entry.fiber.await()
    state.revisions.set(id, rev)
  }

  function enqueue(payload) {
    if (!payload || typeof payload.id !== 'string' || typeof payload.rev !== 'string') {
      ctx.logger.warn('omnimux: invalid HMR notification')
      return
    }
    const queuedEpoch = connectionEpoch
    state.queue = state.queue.then(() => reload(payload.id, payload.rev, queuedEpoch)).catch(async error => {
      if (isReloadCancelled(queuedEpoch) || isRealmDisposedError(error)) return
      // During shutdown the bundle route can fail a few milliseconds before WebSocket close reaches the renderer.
      if (isBundleLoadError(error) && await isHostUnavailable()) return
      if (isReloadCancelled(queuedEpoch)) return
      ctx.logger.error(`omnimux: HMR reload failed for ${payload.id}`)
      ctx.logger.error(error)
    })
  }
  async function reconcile() {
    snapshotRequest?.abort()
    const request = new AbortController()
    snapshotRequest = request
    const observed = new Map(notifications)
    const timer = setTimeout(() => request.abort(), 5000)
    try {
      const response = await fetchSnapshot('/omnimux/hmr/revisions', { signal: request.signal })
      if (response.status === 503) return
      if (!response.ok) throw new Error(`HMR snapshot HTTP ${response.status}`)
      const snapshot = await response.json()
      if (disposed || connectionLost || snapshotRequest !== request) return
      if (typeof snapshot.epoch !== 'string' || !Array.isArray(snapshot.entries)
        || snapshot.entries.some(row => typeof row?.id !== 'string' || typeof row?.rev !== 'string')) {
        throw new Error('Invalid HMR revision snapshot')
      }
      if (legacyDriver) {
        // A synced client can precede Host restart. Migrate only once the Host graph is ready.
        if (!snapshot.entries.some(({ id }) => id === LEGACY_HMR_ID)) reloadPage()
        return
      }
      if (state.epoch !== null && state.epoch !== snapshot.epoch) {
        // Host startup assigns new opaque revisions to all modules, including boot modules.
        reloadPage()
        return
      }
      state.epoch = snapshot.epoch
      for (const row of snapshot.entries) {
        if (notifications.get(row.id) === observed.get(row.id)) enqueue(row)
      }
    } catch (error) {
      if (!disposed && !connectionLost && snapshotRequest === request) ctx.logger.error(error)
    } finally {
      clearTimeout(timer)
      if (snapshotRequest === request) snapshotRequest = null
    }
  }
  const unsubscribe = legacyDriver ? () => {} : events.subscribe(REBUILT_EVENT, ({ payload }) => {
    if (typeof payload?.id === 'string') notifications.set(payload.id, (notifications.get(payload.id) ?? 0) + 1)
    enqueue(payload)
  })
  const unsubscribeConnected = events.subscribe('omnimux:connected', () => {
    connectionEpoch += 1
    connectionLost = false
    void reconcile()
  })
  const unsubscribeDisconnected = events.subscribe('omnimux:disconnected', () => {
    connectionEpoch += 1
    connectionLost = true
    snapshotRequest?.abort()
  })
  if (events.isHealthy()) void reconcile()
  return () => {
    disposed = true
    unsubscribe()
    unsubscribeConnected()
    unsubscribeDisconnected()
    snapshotRequest?.abort()
  }
}
