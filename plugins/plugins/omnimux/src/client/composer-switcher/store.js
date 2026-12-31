/**
 * Shared client store for the composer multi-agent switcher and auth-method chip.
 * Deduplicates /omnimux/agents and /omnimux/byok/config fetches, invalidates on
 * hub catalog events, tracks per-session staged cross-agent switches, and routes
 * every action through existing OmniMux HTTP endpoints.
 */
import { api } from '../agent-runtime-api.js'

const CATALOG_UPDATED_EVENT = 'omnimux:model-catalog-updated'

function createInitialState() {
  return {
    agents: [],
    updatingIds: [],
    byokConfig: null,
    status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
    error: '',
    lastLoadedAt: 0,
    busyAction: '', // '' | `update:<id>` | `import:<id>` | `oauth:<id>` | `login:<id>` | `connect:<id>` | `models:<id>`
    actionError: '',
    actionNotice: '',
    stagedBySession: {},
  }
}

export function createComposerSwitcherStore({
  fetchApi = api,
  eventTarget = typeof window !== 'undefined' ? window : null,
} = {}) {
  let state = createInitialState()
  const listeners = new Set()
  let inflightLoad = null
  let eventBound = false

  function emit() {
    for (const fn of [...listeners]) fn()
  }

  function update(patch) {
    state = { ...state, ...patch }
    emit()
  }

  const onCatalogUpdated = () => {
    void load({ force: true, cachedOnly: true })
  }

  function bindEvents() {
    if (eventBound || !eventTarget || typeof eventTarget.addEventListener !== 'function') return
    eventTarget.addEventListener(CATALOG_UPDATED_EVENT, onCatalogUpdated)
    eventBound = true
  }

  function unbindEvents() {
    if (!eventBound || !eventTarget || typeof eventTarget.removeEventListener !== 'function') return
    eventTarget.removeEventListener(CATALOG_UPDATED_EVENT, onCatalogUpdated)
    eventBound = false
  }

  async function load({ force = false, cachedOnly = false } = {}) {
    if (!force && state.status === 'ready' && state.lastLoadedAt > 0) return state
    if (inflightLoad && !force) return inflightLoad

    if (state.status !== 'ready') {
      update({ status: 'loading', error: '' })
    } else if (force) {
      update({ error: '' })
    }

    const agentsPath = cachedOnly
      ? '/omnimux/agents?models=cached'
      : (force ? '/omnimux/agents?refresh=1' : '/omnimux/agents?models=cached')

    const job = (async () => {
      try {
        const [agentsRes, byokRes] = await Promise.allSettled([
          fetchApi(agentsPath),
          fetchApi('/omnimux/byok/config'),
        ])
        if (agentsRes.status !== 'fulfilled') {
          throw agentsRes.reason
        }
        const agentsBody = agentsRes.value || {}
        const byokBody = byokRes.status === 'fulfilled' ? byokRes.value : state.byokConfig
        update({
          agents: Array.isArray(agentsBody.agents) ? agentsBody.agents : [],
          updatingIds: Array.isArray(agentsBody.updatingIds) ? agentsBody.updatingIds : [],
          byokConfig: byokBody || null,
          status: 'ready',
          error: '',
          lastLoadedAt: Date.now(),
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error || 'load-failed')
        console.debug('[omnimux:composer-switcher] load failed:', message)
        update({
          status: state.agents.length > 0 ? 'ready' : 'error',
          error: message,
        })
      } finally {
        if (inflightLoad === job) inflightLoad = null
      }
      return state
    })()
    inflightLoad = job
    return job
  }

  async function runAction(actionKey, fn) {
    update({ busyAction: actionKey, actionError: '', actionNotice: '' })
    try {
      const result = await fn()
      update({ busyAction: '' })
      return result
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || 'request-failed')
      console.debug(`[omnimux:composer-switcher] action ${actionKey} failed:`, message)
      update({ busyAction: '', actionError: message })
      return { ok: false, error: message }
    }
  }

  async function refreshAgentModels(agentId) {
    return runAction(`models:${agentId}`, async () => {
      const res = await fetchApi(`/omnimux/agents/models?id=${encodeURIComponent(agentId)}&refresh=1`)
      if (res?.agent?.id) {
        const next = state.agents.some((row) => row.id === res.agent.id)
          ? state.agents.map((row) => (row.id === res.agent.id ? res.agent : row))
          : [...state.agents, res.agent]
        update({ agents: next })
      }
      return res
    })
  }

  async function runAgentUpdate(agentId, { onCatalogRefresh } = {}) {
    return runAction(`update:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId }),
      })
      if (!res?.ok) {
        const err = res?.error || 'update-failed'
        update({ actionError: err })
        return res
      }
      await load({ force: true, cachedOnly: false })
      await onCatalogRefresh?.()
      return res
    })
  }

  async function importAgentAuth(agentId, { onCatalogRefresh } = {}) {
    return runAction(`import:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/import-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId, composerOnly: true, setAsDefault: false }),
      })
      if (!res?.ok) {
        const err = res?.error || 'import-failed'
        update({ actionError: err })
        return res
      }
      await load({ force: true, cachedOnly: true })
      await onCatalogRefresh?.()
      return res
    })
  }

  async function startAgentOAuth(agentId, mode) {
    return runAction(`oauth:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/oauth/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: agentId,
          ...(mode ? { mode } : {}),
          composerOnly: true,
          setAsDefault: false,
        }),
      })
      if (!res?.ok) {
        const err = res?.error || 'oauth-failed'
        update({ actionError: err })
      }
      return res
    })
  }

  async function launchAgentLogin(agentId) {
    return runAction(`login:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId }),
      })
      if (!res?.ok) {
        const err = res?.error || 'login-failed'
        update({ actionError: err })
      }
      return res
    })
  }

  async function connectAgent(agentId, model = '', { onCatalogRefresh } = {}) {
    return runAction(`connect:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/select', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: agentId,
          ...(model ? { model } : {}),
          composerOnly: true,
          setAsDefault: false,
        }),
      })
      if (!res?.ok) {
        const err = res?.error || 'connect-failed'
        update({ actionError: err })
        return res
      }
      await load({ force: true, cachedOnly: true })
      await onCatalogRefresh?.()
      return res
    })
  }

  function clearFeedback() {
    if (state.actionError || state.actionNotice) {
      update({ actionError: '', actionNotice: '' })
    }
  }

  function getStaged(sessionId) {
    if (!sessionId) return null
    return state.stagedBySession[sessionId] || null
  }

  function stageSwitch(sessionId, draft) {
    if (!sessionId) return
    update({
      stagedBySession: {
        ...state.stagedBySession,
        [sessionId]: draft,
      },
    })
  }

  function clearStaged(sessionId) {
    if (!sessionId || !state.stagedBySession[sessionId]) return
    const next = { ...state.stagedBySession }
    delete next[sessionId]
    update({ stagedBySession: next })
  }

  return {
    getSnapshot: () => state,
    subscribe(fn) {
      listeners.add(fn)
      if (listeners.size === 1) bindEvents()
      return () => {
        listeners.delete(fn)
        if (listeners.size === 0) unbindEvents()
      }
    },
    load,
    refreshAgentModels,
    runAgentUpdate,
    importAgentAuth,
    startAgentOAuth,
    launchAgentLogin,
    connectAgent,
    clearFeedback,
    getStaged,
    stageSwitch,
    clearStaged,
    resetForTests() {
      state = createInitialState()
      inflightLoad = null
      emit()
    },
    dispose() {
      unbindEvents()
      listeners.clear()
    },
  }
}

let singleton = null
export function getGlobalComposerSwitcherStore() {
  if (!singleton) singleton = createComposerSwitcherStore()
  return singleton
}
