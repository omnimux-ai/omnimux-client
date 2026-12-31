/**
 * Shared client store for the composer multi-agent switcher and auth-method chip.
 * Deduplicates /omnimux/agents and /omnimux/byok/config fetches, guards async
 * settlements with monotonic generation counters, tracks per-action busy state
 * and scoped feedback, drives the in-place OAuth attempt lifecycle, and routes
 * every action through existing OmniMux HTTP endpoints.
 */
import { ACTIVE_OAUTH_STATUSES, api } from '../agent-runtime-api.js'
import { openAuthUrl } from '../use-omnimux-auth.js'

const CATALOG_UPDATED_EVENT = 'omnimux:model-catalog-updated'
const OAUTH_UPDATED_EVENT = 'omnimux:agent-oauth:updated'
const OAUTH_POLL_INTERVAL_MS = 1200
const OAUTH_MAX_POLL_FAILURES = 5

function createInitialState() {
  return {
    agents: [],
    updatingIds: [],
    byokConfig: null,
    status: 'idle', // 'idle' | 'loading' | 'ready' | 'error'
    error: '',
    lastLoadedAt: 0,
    busyActions: {},
    busyAction: '',
    actionError: '',
    actionNotice: '',
    errorsByScope: { popover: '', authChip: '' },
    noticesByScope: { popover: '', authChip: '' },
    oauthByAgent: {},
    stagedBySession: {},
  }
}

function normalizeScope(scope) {
  return scope === 'authChip' ? 'authChip' : 'popover'
}

function unwrapOAuthAttempt(payload) {
  if (!payload || typeof payload !== 'object') return null
  if (payload.attempt && typeof payload.attempt === 'object') return payload.attempt
  return payload
}

function syncLegacyFeedback(errorsByScope, noticesByScope) {
  return {
    errorsByScope,
    noticesByScope,
    actionError: errorsByScope.popover || errorsByScope.authChip || '',
    actionNotice: noticesByScope.popover || noticesByScope.authChip || '',
  }
}

export function createComposerSwitcherStore({
  fetchApi = api,
  eventTarget = typeof window !== 'undefined' ? window : null,
  openUrl = openAuthUrl,
  pollIntervalMs = OAUTH_POLL_INTERVAL_MS,
} = {}) {
  let state = createInitialState()
  const listeners = new Set()
  let inflightLoad = null
  let loadGeneration = 0
  const refreshGenByAgent = new Map()
  let eventBound = false
  let disposed = false
  let boundHub = null
  let unsubOAuthEvent = null

  const openedUrls = new Set()
  const oauthPollTimers = new Map()
  const oauthPollInFlight = new Set()
  const oauthPollFailures = new Map()
  const oauthScopeByAgent = new Map()
  const oauthCatalogRefreshByAgent = new Map()

  function emit() {
    for (const fn of [...listeners]) fn()
  }

  function update(patch) {
    state = { ...state, ...patch }
    emit()
  }

  function setScopedFeedback(scope, { error, notice } = {}) {
    const key = normalizeScope(scope)
    const nextErrors = {
      ...state.errorsByScope,
      ...(error !== undefined ? { [key]: error } : {}),
    }
    const nextNotices = {
      ...state.noticesByScope,
      ...(notice !== undefined ? { [key]: notice } : {}),
    }
    update(syncLegacyFeedback(nextErrors, nextNotices))
  }

  function stopOAuthPoll(agentId) {
    const timer = oauthPollTimers.get(agentId)
    if (timer !== undefined) {
      clearInterval(timer)
      oauthPollTimers.delete(timer)
    }
    oauthPollInFlight.delete(agentId)
    oauthPollFailures.delete(agentId)
  }

  function stopAllOAuthPolls() {
    for (const agentId of [...oauthPollTimers.keys()]) stopOAuthPoll(agentId)
    oauthScopeByAgent.clear()
    oauthCatalogRefreshByAgent.clear()
    openedUrls.clear()
  }

  function openAttemptUrlOnce(attempt) {
    const url = attempt?.notice?.url
    if (!url || !attempt?.attemptId || typeof openUrl !== 'function') return
    const key = `${attempt.attemptId}:${url}`
    if (openedUrls.has(key)) return
    openedUrls.add(key)
    openUrl(url)
  }

  function removeOAuthEntry(agentId) {
    if (!Object.hasOwn(state.oauthByAgent, agentId)) return state.oauthByAgent
    const next = { ...state.oauthByAgent }
    delete next[agentId]
    return next
  }

  function ensureOAuthPoll(agentId, attemptId) {
    if (disposed || !agentId || !attemptId) return
    const existing = oauthPollTimers.get(agentId)
    if (existing !== undefined && state.oauthByAgent[agentId]?.attemptId === attemptId) return
    stopOAuthPoll(agentId)
    const timer = setInterval(() => {
      if (disposed || oauthPollInFlight.has(agentId)) return
      const current = state.oauthByAgent[agentId]
      if (!current || current.attemptId !== attemptId || !ACTIVE_OAUTH_STATUSES.has(current.status)) {
        stopOAuthPoll(agentId)
        return
      }
      oauthPollInFlight.add(agentId)
      const isStale = () => disposed || oauthPollTimers.get(agentId) !== timer || state.oauthByAgent[agentId]?.attemptId !== attemptId
      fetchApi(`/omnimux/agents/oauth/status?attemptId=${encodeURIComponent(attemptId)}`)
        .then((data) => {
          if (isStale()) return
          oauthPollInFlight.delete(agentId)
          oauthPollFailures.delete(agentId)
          const next = unwrapOAuthAttempt(data)
          if (!next) {
            stopOAuthPoll(agentId)
            update({ oauthByAgent: removeOAuthEntry(agentId) })
            return
          }
          void applyOAuthAttempt(next)
        })
        .catch((error) => {
          if (isStale()) return
          oauthPollInFlight.delete(agentId)
          const failures = (oauthPollFailures.get(agentId) || 0) + 1
          oauthPollFailures.set(agentId, failures)
          const message = error instanceof Error ? error.message : String(error || 'oauth-failed')
          console.debug(`[omnimux:composer-switcher] oauth status poll failed (${failures}):`, message)
          if (failures >= OAUTH_MAX_POLL_FAILURES) {
            const scope = oauthScopeByAgent.get(agentId) || 'popover'
            stopOAuthPoll(agentId)
            oauthScopeByAgent.delete(agentId)
            oauthCatalogRefreshByAgent.delete(agentId)
            const nextErrors = { ...state.errorsByScope, [scope]: message }
            update({
              oauthByAgent: removeOAuthEntry(agentId),
              ...syncLegacyFeedback(nextErrors, state.noticesByScope),
            })
          }
        })
    }, pollIntervalMs)
    if (typeof timer?.unref === 'function') timer.unref()
    oauthPollTimers.set(agentId, timer)
  }

  async function applyOAuthAttempt(rawAttempt, { scope, onCatalogRefresh } = {}) {
    const attempt = unwrapOAuthAttempt(rawAttempt)
    const agentId = attempt?.agentId
    if (!agentId) return attempt
    if (scope) oauthScopeByAgent.set(agentId, normalizeScope(scope))
    if (typeof onCatalogRefresh === 'function') oauthCatalogRefreshByAgent.set(agentId, onCatalogRefresh)
    const effectiveScope = oauthScopeByAgent.get(agentId) || 'popover'

    openAttemptUrlOnce(attempt)

    if (attempt.status === 'authorized') {
      stopOAuthPoll(agentId)
      const refreshCb = oauthCatalogRefreshByAgent.get(agentId)
      oauthScopeByAgent.delete(agentId)
      oauthCatalogRefreshByAgent.delete(agentId)
      if (attempt.connected !== true) {
        const nextErrors = { ...state.errorsByScope, [effectiveScope]: 'composer-models-unavailable' }
        update({
          oauthByAgent: removeOAuthEntry(agentId),
          ...syncLegacyFeedback(nextErrors, state.noticesByScope),
        })
        return attempt
      }
      const nextErrors = { ...state.errorsByScope, [effectiveScope]: '' }
      update({
        oauthByAgent: removeOAuthEntry(agentId),
        ...syncLegacyFeedback(nextErrors, state.noticesByScope),
      })
      await load({ force: true, cachedOnly: true })
      await refreshCb?.()
      return attempt
    }

    if (attempt.status === 'failed') {
      stopOAuthPoll(agentId)
      oauthScopeByAgent.delete(agentId)
      oauthCatalogRefreshByAgent.delete(agentId)
      const nextErrors = { ...state.errorsByScope, [effectiveScope]: attempt.error || 'oauth-failed' }
      update({
        oauthByAgent: removeOAuthEntry(agentId),
        ...syncLegacyFeedback(nextErrors, state.noticesByScope),
      })
      return attempt
    }

    if (attempt.status === 'cancelled') {
      stopOAuthPoll(agentId)
      oauthScopeByAgent.delete(agentId)
      oauthCatalogRefreshByAgent.delete(agentId)
      update({ oauthByAgent: removeOAuthEntry(agentId) })
      return attempt
    }

    if (ACTIVE_OAUTH_STATUSES.has(attempt.status)) {
      update({
        oauthByAgent: {
          ...state.oauthByAgent,
          [agentId]: attempt,
        },
      })
      ensureOAuthPoll(agentId, attempt.attemptId)
    }
    return attempt
  }

  const onCatalogUpdated = () => {
    void load({ force: true, cachedOnly: true })
  }

  const onOAuthUpdated = (event) => {
    const attempt = unwrapOAuthAttempt(event?.payload)
    if (attempt?.agentId) void applyOAuthAttempt(attempt)
  }

  function ensureHubBinding() {
    if (disposed || !eventTarget) return
    const hub = eventTarget.__omnimuxHubEvents
    if (hub && typeof hub.subscribe === 'function' && hub !== boundHub) {
      if (typeof unsubOAuthEvent === 'function') {
        unsubOAuthEvent()
        unsubOAuthEvent = null
      }
      unsubOAuthEvent = hub.subscribe(OAUTH_UPDATED_EVENT, onOAuthUpdated)
      boundHub = hub
    }
  }

  function bindEvents() {
    if (!eventTarget) return
    if (!eventBound && typeof eventTarget.addEventListener === 'function') {
      eventTarget.addEventListener(CATALOG_UPDATED_EVENT, onCatalogUpdated)
      eventBound = true
    }
    ensureHubBinding()
  }

  function unbindEvents() {
    if (eventBound && typeof eventTarget?.removeEventListener === 'function') {
      eventTarget.removeEventListener(CATALOG_UPDATED_EVENT, onCatalogUpdated)
    }
    eventBound = false
    if (typeof unsubOAuthEvent === 'function') {
      unsubOAuthEvent()
      unsubOAuthEvent = null
    }
    boundHub = null
  }

  function mergeAdoptedOAuth(agents) {
    let nextOAuth = state.oauthByAgent
    let changed = false
    for (const row of agents) {
      const active = row?.subscription?.activeOAuth
      if (
        row?.id
        && active?.composerOnly === true
        && ACTIVE_OAUTH_STATUSES.has(active.status)
        && !nextOAuth[row.id]
      ) {
        if (!changed) nextOAuth = { ...nextOAuth }
        nextOAuth[row.id] = active
        changed = true
        ensureOAuthPoll(row.id, active.attemptId)
      }
    }
    return nextOAuth
  }

  async function load({ force = false, cachedOnly = false } = {}) {
    ensureHubBinding()
    if (!force && state.status === 'ready' && state.lastLoadedAt > 0) return state
    if (inflightLoad && !force) return inflightLoad

    const gen = ++loadGeneration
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
        if (gen !== loadGeneration) return state
        if (agentsRes.status !== 'fulfilled') {
          throw agentsRes.reason
        }
        const agentsBody = agentsRes.value || {}
        const nextAgents = Array.isArray(agentsBody.agents) ? agentsBody.agents : []
        const byokBody = byokRes.status === 'fulfilled' ? byokRes.value : state.byokConfig
        const oauthByAgent = mergeAdoptedOAuth(nextAgents)
        update({
          agents: nextAgents,
          updatingIds: Array.isArray(agentsBody.updatingIds) ? agentsBody.updatingIds : [],
          byokConfig: byokBody || null,
          oauthByAgent,
          status: 'ready',
          error: '',
          lastLoadedAt: Date.now(),
        })
      } catch (error) {
        if (gen !== loadGeneration) return state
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

  async function runAction(actionKey, fn, { scope = 'popover' } = {}) {
    if (state.busyActions[actionKey]) {
      return { ok: false, error: 'busy', skipped: true }
    }
    const key = normalizeScope(scope)
    const nextBusy = { ...state.busyActions, [actionKey]: true }
    const nextErrors = { ...state.errorsByScope, [key]: '' }
    const nextNotices = { ...state.noticesByScope, [key]: '' }
    update({
      busyActions: nextBusy,
      busyAction: Object.keys(nextBusy)[0] || '',
      ...syncLegacyFeedback(nextErrors, nextNotices),
    })
    try {
      return await fn()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || 'request-failed')
      console.debug(`[omnimux:composer-switcher] action ${actionKey} failed:`, message)
      setScopedFeedback(key, { error: message })
      return { ok: false, error: message }
    } finally {
      const settledBusy = { ...state.busyActions }
      delete settledBusy[actionKey]
      update({
        busyActions: settledBusy,
        busyAction: Object.keys(settledBusy)[0] || '',
      })
    }
  }

  async function refreshAgentModels(agentId, { scope = 'popover' } = {}) {
    return runAction(`models:${agentId}`, async () => {
      const baseLoadGen = loadGeneration
      const agentGen = (refreshGenByAgent.get(agentId) || 0) + 1
      refreshGenByAgent.set(agentId, agentGen)
      const res = await fetchApi(`/omnimux/agents/models?id=${encodeURIComponent(agentId)}&refresh=1`)
      if (loadGeneration !== baseLoadGen || refreshGenByAgent.get(agentId) !== agentGen) {
        return res
      }
      if (res?.agent?.id) {
        const next = state.agents.some((row) => row.id === res.agent.id)
          ? state.agents.map((row) => (row.id === res.agent.id ? res.agent : row))
          : [...state.agents, res.agent]
        update({ agents: next })
      }
      return res
    }, { scope })
  }

  async function runAgentUpdate(agentId, { onCatalogRefresh, scope = 'popover' } = {}) {
    return runAction(`update:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId }),
      })
      if (!res?.ok) {
        setScopedFeedback(scope, { error: res?.error || 'update-failed' })
        return res
      }
      await load({ force: true, cachedOnly: false })
      await onCatalogRefresh?.()
      return res
    }, { scope })
  }

  async function importAgentAuth(agentId, { onCatalogRefresh, scope = 'popover' } = {}) {
    return runAction(`import:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/import-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId, composerOnly: true, setAsDefault: false }),
      })
      if (!res?.ok) {
        setScopedFeedback(scope, { error: res?.error || 'import-failed' })
        return res
      }
      await load({ force: true, cachedOnly: true })
      await onCatalogRefresh?.()
      return res
    }, { scope })
  }

  async function startAgentOAuth(agentId, mode, { scope = 'popover', onCatalogRefresh } = {}) {
    ensureHubBinding()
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
        setScopedFeedback(scope, { error: res?.error || 'oauth-failed' })
        return res
      }
      await applyOAuthAttempt({ ...res, agentId: res.agentId || agentId }, { scope, onCatalogRefresh })
      return res
    }, { scope })
  }

  async function submitAgentOAuthPrompt(agentId, value, { scope = 'popover', onCatalogRefresh } = {}) {
    const attempt = state.oauthByAgent[agentId]
    const trimmed = String(value || '').trim()
    if (!attempt?.attemptId || !attempt?.pendingPrompt?.promptId || !trimmed) {
      return { ok: false, error: 'oauth-prompt-missing' }
    }
    return runAction(`oauth-submit:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/oauth/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          attemptId: attempt.attemptId,
          promptId: attempt.pendingPrompt.promptId,
          value: trimmed,
        }),
      })
      if (!res?.ok) {
        setScopedFeedback(scope, { error: res?.error || 'oauth-failed' })
        return res
      }
      await applyOAuthAttempt({ ...res, agentId: res.agentId || agentId }, { scope, onCatalogRefresh })
      return res
    }, { scope })
  }

  async function cancelAgentOAuth(agentId, { scope = 'popover' } = {}) {
    const attempt = state.oauthByAgent[agentId]
    if (!attempt?.attemptId) return { ok: true, cancelled: true }
    return runAction(`oauth-cancel:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/oauth/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId: attempt.attemptId, id: agentId }),
      })
      if (res?.cancelled === true || !res?.attemptId) {
        stopOAuthPoll(agentId)
        oauthScopeByAgent.delete(agentId)
        oauthCatalogRefreshByAgent.delete(agentId)
        update({ oauthByAgent: removeOAuthEntry(agentId) })
      } else if (res.cancellable === false) {
        update({
          oauthByAgent: {
            ...state.oauthByAgent,
            [agentId]: { ...attempt, cancellable: false },
          },
        })
      }
      return res
    }, { scope })
  }

  async function launchAgentLogin(agentId, { scope = 'popover' } = {}) {
    return runAction(`login:${agentId}`, async () => {
      const res = await fetchApi('/omnimux/agents/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agentId }),
      })
      if (!res?.ok) {
        setScopedFeedback(scope, { error: res?.error || 'login-failed' })
        return res
      }
      setScopedFeedback(scope, { notice: 'terminal-login-launched' })
      return res
    }, { scope })
  }

  async function connectAgent(agentId, model = '', { onCatalogRefresh, scope = 'popover' } = {}) {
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
        setScopedFeedback(scope, { error: res?.error || 'connect-failed' })
        return res
      }
      await load({ force: true, cachedOnly: true })
      await onCatalogRefresh?.()
      return res
    }, { scope })
  }

  function clearFeedback(scope) {
    if (!scope) {
      if (state.actionError || state.actionNotice) {
        update(syncLegacyFeedback(
          { popover: '', authChip: '' },
          { popover: '', authChip: '' },
        ))
      }
      return
    }
    const key = normalizeScope(scope)
    if (state.errorsByScope[key] || state.noticesByScope[key]) {
      setScopedFeedback(key, { error: '', notice: '' })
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
      else ensureHubBinding()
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
    submitAgentOAuthPrompt,
    cancelAgentOAuth,
    launchAgentLogin,
    connectAgent,
    clearFeedback,
    getStaged,
    stageSwitch,
    clearStaged,
    resetForTests() {
      disposed = false
      stopAllOAuthPolls()
      loadGeneration += 1
      refreshGenByAgent.clear()
      inflightLoad = null
      state = createInitialState()
      emit()
    },
    dispose() {
      disposed = true
      stopAllOAuthPolls()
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
