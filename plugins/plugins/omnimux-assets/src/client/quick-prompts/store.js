/**
 * Shared client store for Quick Prompts state and popover open state.
 * Subscribes to hub `omnimux:assets:changed` events and window focus so edits
 * made inside the Asset Library text editor or another window sync live.
 */
import {
  deleteQuickPrompt,
  exportQuickPrompts,
  fetchQuickPrompts,
  importQuickPrompts,
  moveQuickPrompt,
  setQuickPromptsUi,
  toggleQuickPromptPin,
  upsertQuickPrompt,
} from './api.js'

const FOCUS_REFRESH_THROTTLE_MS = 2000

const INITIAL_SNAPSHOT = Object.freeze({
  loaded: false,
  loading: false,
  error: '',
  rev: 0,
  ui: Object.freeze({ collapsed: true }),
  items: Object.freeze([]),
  openSessionId: null,
  captureSpan: null,
})

function normalizePayload(raw) {
  if (!raw || typeof raw !== 'object') return null
  const items = Array.isArray(raw.items) ? raw.items : []
  return {
    rev: Number.isFinite(Number(raw.rev)) ? Number(raw.rev) : 0,
    ui: { collapsed: raw?.ui?.collapsed !== false },
    items,
  }
}

export function createQuickPromptsClientStore(deps = {}) {
  const api = {
    fetch: deps.fetchQuickPrompts ?? fetchQuickPrompts,
    exportData: deps.exportQuickPrompts ?? exportQuickPrompts,
    upsert: deps.upsertQuickPrompt ?? upsertQuickPrompt,
    remove: deps.deleteQuickPrompt ?? deleteQuickPrompt,
    togglePin: deps.toggleQuickPromptPin ?? toggleQuickPromptPin,
    move: deps.moveQuickPrompt ?? moveQuickPrompt,
    setUi: deps.setQuickPromptsUi ?? setQuickPromptsUi,
    importData: deps.importQuickPrompts ?? importQuickPrompts,
  }

  let snapshot = INITIAL_SNAPSHOT
  const listeners = new Set()
  let inFlightLoad = null
  let pendingForceLoad = false
  let lastFetchAt = 0
  let globalListenersMounted = false
  let globalCleanup = null

  function emit() {
    for (const listener of listeners) {
      listener()
    }
  }

  function update(patch) {
    snapshot = { ...snapshot, ...patch }
    emit()
  }

  function applyData(raw) {
    const normalized = normalizePayload(raw)
    if (!normalized) return false
    update({
      loaded: true,
      loading: false,
      error: '',
      rev: normalized.rev,
      ui: normalized.ui,
      items: normalized.items,
    })
    return true
  }

  function mountGlobalSync() {
    if (globalListenersMounted || typeof window === 'undefined') return
    globalListenersMounted = true
    const cleanups = []
    const onHubEvent = (event) => {
      if (!event || !event.type || event.type === 'omnimux:assets:changed') {
        void load({ force: true })
      }
    }
    const hubEvents = window.__omnimuxHubEvents
    if (hubEvents && typeof hubEvents.subscribe === 'function') {
      const unsub = hubEvents.subscribe('omnimux:assets:changed', onHubEvent)
      if (typeof unsub === 'function') cleanups.push(unsub)
    }
    const onWindowWake = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      if (Date.now() - lastFetchAt < FOCUS_REFRESH_THROTTLE_MS) return
      void load({ force: true })
    }
    window.addEventListener('focus', onWindowWake)
    cleanups.push(() => window.removeEventListener('focus', onWindowWake))
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onWindowWake)
      cleanups.push(() => document.removeEventListener('visibilitychange', onWindowWake))
    }
    globalCleanup = () => {
      for (const fn of cleanups) fn()
      globalListenersMounted = false
      globalCleanup = null
    }
  }

  async function load({ force = false } = {}) {
    if (inFlightLoad) {
      if (force) pendingForceLoad = true
      return inFlightLoad
    }
    if (snapshot.loaded && !force) return snapshot
    lastFetchAt = Date.now()
    if (!snapshot.loaded) update({ loading: true, error: '' })
    inFlightLoad = (async () => {
      try {
        const res = await api.fetch()
        if (!res?.ok) {
          const message = String(res?.body?.message || res?.body?.error || `HTTP ${String(res?.status || 500)}`)
          update({ loaded: true, loading: false, error: message })
          return null
        }
        applyData(res.body)
        return res.body
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        update({ loaded: true, loading: false, error: message })
        return null
      } finally {
        inFlightLoad = null
        if (pendingForceLoad) {
          pendingForceLoad = false
          void load({ force: true })
        }
      }
    })()
    return inFlightLoad
  }

  function ensureLoaded() {
    mountGlobalSync()
    if (!snapshot.loaded && !inFlightLoad) {
      void load()
    }
  }

  function openForSession(sessionId, captureSpan = null) {
    mountGlobalSync()
    update({ openSessionId: sessionId || '__default__', captureSpan })
    void load({ force: true })
  }

  function closePopover() {
    if (snapshot.openSessionId === null) return
    update({ openSessionId: null, captureSpan: null })
  }

  function toggleForSession(sessionId, captureSpan = null) {
    const key = sessionId || '__default__'
    if (snapshot.openSessionId === key) closePopover()
    else openForSession(key, captureSpan)
  }

  async function runMutation(promise) {
    let res
    try {
      res = await promise
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, error: message, body: null }
    }
    if (!res?.ok) {
      const message = String(res?.body?.message || res?.body?.error || `HTTP ${String(res?.status || 500)}`)
      return { ok: false, error: message, body: res?.body }
    }
    if (res.body?.data) applyData(res.body.data)
    else await load({ force: true })
    return { ok: true, body: res.body }
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    getSnapshot() {
      return snapshot
    },
    ensureLoaded,
    load,
    openForSession,
    closePopover,
    toggleForSession,
    upsert: (input) => runMutation(api.upsert(input)),
    remove: (id) => runMutation(api.remove(id)),
    togglePin: (id, pinned) => runMutation(api.togglePin(id, pinned)),
    move: (id, direction) => runMutation(api.move(id, direction)),
    setUi: (patch) => runMutation(api.setUi(patch)),
    importJson: (data, mode) => runMutation(api.importData(data, mode)),
    exportJson: () => api.exportData(),
    dispose() {
      globalCleanup?.()
      listeners.clear()
      snapshot = INITIAL_SNAPSHOT
      inFlightLoad = null
      pendingForceLoad = false
    },
  }
}

let singletonStore = null

export function getGlobalQuickPromptsStore() {
  if (!singletonStore) {
    singletonStore = createQuickPromptsClientStore()
  }
  return singletonStore
}

export function resetGlobalQuickPromptsStore() {
  singletonStore?.dispose()
  singletonStore = null
}
