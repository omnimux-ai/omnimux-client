import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, ConfirmModal, DropdownSelect, InputField } from 'dsh-ui-kit'
import { openAuthUrl, useOmnimuxAuth } from './use-omnimux-auth.js'
import { ScenarioSelection } from './ScenarioSelection.jsx'
import { ProviderConfigPanel } from './ProviderConfigPanel.jsx'
import { AgentBrandIcon } from './agent-brand-icons.jsx'
import {
  AGENT_SKELETON_COUNT,
  agentCardSubtitle,
  agentConnectionBadge,
  agentModelSource,
  agentScanUrl,
  agentUpdatesUrl,
  countInstalledAgents,
  hasAgentChatSetup,
  isAgentSelectable,
  resolveAgentFooterPlan,
  resolveAgentPanelViewState,
  shouldAutoRefresh,
} from './agent-live-view.js'

const ACTIVE_OAUTH_STATUSES = new Set(['starting', 'awaiting_user', 'exchanging'])

async function api(path, init) {
  const response = await fetch(path, init)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`)
  }
  return body
}

function formatAgentError(t, errorOrCode) {
  const code = errorOrCode instanceof Error ? errorOrCode.message : String(errorOrCode || '')
  switch (code) {
    case 'api-key-route-exists':
      return t('runtime.apiKeyRouteConflict')
    case 'keyring-or-external':
      return t('runtime.cliImportKeyringHint')
    case 'api-key-mode':
      return t('runtime.cliImportApiKeyHint')
    case 'expired':
      return t('runtime.cliImportExpired')
    case 'missing':
      return t('runtime.cliImportMissing')
    case 'credentials-unavailable':
      return t('runtime.credentialsUnavailable')
    case 'cli-model-unavailable':
    case 'composer-model-unavailable':
      return t('runtime.cliModelUnavailable')
    case 'cli-models-unavailable':
    case 'cli-models-not-registered':
      return t('runtime.cliModelsUnavailable')
    case 'cli-account-changed':
      return t('runtime.cliAccountChanged')
    case 'composer-models-unavailable':
      return t('runtime.composerModelsUnavailable')
    case 'composer-default-unavailable':
      return t('runtime.composerDefaultUnavailable')
    case 'composer-default-in-progress':
      return t('runtime.composerDefaultInProgress')
    case 'runtime-settings-conflict':
      return t('runtime.agentSettingsConflict')
    case 'runtime-settings-unavailable':
      return t('runtime.agentSettingsUnavailable')
    case 'composer-unsupported-agent':
      return t('runtime.composerUnsupportedAgent')
    case 'authorization-required':
    case 'credential-missing':
      return t('runtime.composerAuthorizationRequired')
    case 'authorization-unavailable':
    case 'oauth-flow-unavailable':
      return t('runtime.oauthUnavailable')
    default:
      return code || t('runtime.error')
  }
}

function oauthMethodLabel(t, method, preferAltBrowser) {
  if (method === 'device_code' || method === 'device') return t('runtime.oauthDeviceCta')
  if (method === 'copy_code' || method === 'manual_code') return t('runtime.oauthManualCta')
  return preferAltBrowser ? t('runtime.oauthBrowserAltCta') : t('runtime.oauthBrowserCta')
}

function oauthPrimaryLabel(t, method, isOnboarding) {
  if (!isOnboarding) return oauthMethodLabel(t, method, false)
  if (method === 'device_code' || method === 'device') return t('runtime.oauthDeviceContinueCta')
  if (method === 'copy_code' || method === 'manual_code') return t('runtime.oauthManualContinueCta')
  return t('runtime.oauthBrowserContinueCta')
}

/**
 * Re-architected OmniMux Models and Media Providers Section.
 * Dual-tab coexistence (Local CLI for text + Media Generation Providers),
 * topped with OmniMux Cloud status banner and grounded with global readiness indicator.
 *
 * @param {{
 *   t: (key: string, params?: Record<string, string>) => string,
 *   scope?: {
 *     getSnapshot: () => object,
 *     subscribe: (listener: () => void) => () => void,
 *     set: (field: string, value: unknown) => Promise<void>,
 *   },
 * }} props
 */
export function RuntimeModeSection({ t, scope }) {
  const snapshot = useSyncExternalStore(
    (listener) => {
      if (!scope || typeof scope.subscribe !== 'function') return () => {}
      return scope.subscribe(listener)
    },
    () => (scope && typeof scope.getSnapshot === 'function'
      ? scope.getSnapshot()
      : { status: 'unavailable', value: undefined, writable: false }),
  )
  const value = snapshot && typeof snapshot.value === 'object' && snapshot.value ? snapshot.value : {}

  const [activeTab, setActiveTab] = useState('cli')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  // Official Cloud Auth integration via standard useOmnimuxAuth hook
  const auth = useOmnimuxAuth({ t })
  const cloudLogged = auth.state.phase === 'ready'
  const cloudUser = auth.state.profile?.display_name || auth.state.profile?.username || ''

  let bannerDesc = t('runtime.cloudHint')
  if (cloudLogged) {
    bannerDesc = cloudUser ? `${cloudUser} - ${t('runtime.cloudLoggedHint')}` : t('runtime.cloudLoggedHint')
  }

  const handleCloudAction = useCallback(() => {
    if (cloudLogged) {
      setConfirmLogoutOpen(true)
    } else {
      void auth.beginLogin()
    }
  }, [cloudLogged, auth])

  return (
    <div className="omx-runtime-section">
      <div className={`omx-cloud-banner ${cloudLogged ? 'logged' : ''}`}>
        <div className="omx-banner-content">
          <strong>{cloudLogged ? t('runtime.cloudLoggedTitle') : t('runtime.cloudTitle')}</strong>
          <p>{bannerDesc}</p>
        </div>
        <Button variant="secondary" className="omx-banner-btn" onClick={handleCloudAction}>
          {cloudLogged ? t('runtime.logout') : t('runtime.loginOrRegister')}
        </Button>
      </div>

      <ConfirmModal
        open={confirmLogoutOpen}
        onClose={() => { if (!signingOut) setConfirmLogoutOpen(false) }}
        title={t('runtime.logout')}
        message={t('profile.confirmLogout')}
        cancelLabel={t('auth.gate.cancel')}
        confirmLabel={t('runtime.logout')}
        confirmVariant="danger"
        confirmLoading={signingOut}
        onConfirm={() => {
          if (signingOut) return
          setSigningOut(true)
          Promise.resolve(auth.signOut()).finally(() => {
            setSigningOut(false)
            setConfirmLogoutOpen(false)
          })
        }}
      />

      <ScenarioSelection t={t} scope={scope} value={value} busy={busy} setBusy={setBusy} setError={setError} />
      <div className="omx-segmented-tabs" role="tablist">
        <Button
          variant="ghost"
          role="tab"
          aria-selected={activeTab === 'cli'}
          disabled={busy}
          className={`omx-tab-btn ${activeTab === 'cli' ? 'active' : ''}`}
          onClick={() => { setActiveTab('cli'); setError(''); setNotice('') }}
        >
          {t('runtime.tabCli')}
        </Button>
        <Button
          variant="ghost"
          role="tab"
          aria-selected={activeTab === 'media'}
          disabled={busy}
          className={`omx-tab-btn ${activeTab === 'media' ? 'active' : ''}`}
          onClick={() => { setActiveTab('media'); setError(''); setNotice('') }}
        >
          {t('runtime.tabMedia')}
        </Button>
      </div>

      <div hidden={activeTab !== 'cli'}>
        <AgentPanel
          t={t}
          scope={scope}
          value={value}
          busy={busy}
          setBusy={setBusy}
          error={error}
          setError={setError}
          notice={notice}
          setNotice={setNotice}
          active={activeTab === 'cli'}
        />
      </div>

      <div hidden={activeTab !== 'media'}>
        <ProviderConfigPanel
          t={t}
          scope={scope}
          value={value}
          busy={busy}
          setBusy={setBusy}
          error={error}
          setError={setError}
          notice={notice}
          setNotice={setNotice}
        />
      </div>

      {error ? <p className="omnimux-models-card__error" role="status">{error}</p> : null}
      {notice ? <p className="omnimux-models-card__desc" role="status">{notice}</p> : null}
    </div>
  )
}

/**
 * CLI Agents discovery and detail configuration panel
 */
function AgentPanel({
  t, scope, value, busy, setBusy, error, setError, notice, setNotice, onVerified, active,
  showEmptyState = false, showInstallSummary = true,
}) {
  const isOnboarding = typeof onVerified === 'function'
  const [agents, setAgents] = useState([])
  const [scanPhase, setScanPhase] = useState('loading')
  const [scanning, setScanning] = useState(true)
  const [scanError, setScanError] = useState('')
  const [selectedAgent, setSelectedAgent] = useState(value.runtimeAgentId || '')
  const initialAgentModel = typeof value.runtimeAgentModel === 'string'
    ? value.runtimeAgentModel
    : ''
  const [agentModel, setAgentModel] = useState(initialAgentModel)
  const [chatOnlyModel, setChatOnlyModel] = useState('')
  const [testedId, setTestedId] = useState('')
  const [updates, setUpdates] = useState({})
  const [updatingId, setUpdatingId] = useState('')
  const [importingId, setImportingId] = useState('')
  const [disconnectingId, setDisconnectingId] = useState('')
  const [confirmDisconnectTarget, setConfirmDisconnectTarget] = useState(null)
  const [oauthAttempt, setOAuthAttempt] = useState(null)
  const [manualInput, setManualInput] = useState('')
  const [submittingManual, setSubmittingManual] = useState(false)
  const [copiedKind, setCopiedKind] = useState('')
  const lastAutoRefreshRef = useRef(0)
  const oauthPollRef = useRef(null)
  const openedUrlsRef = useRef(new Set())
  const aliveRef = useRef(true)
  const scanSeqRef = useRef(0)
  const agentsCountRef = useRef(0)
  const scanningRef = useRef(true)
  const tRef = useRef(t)
  const setErrorRef = useRef(setError)
  tRef.current = t
  setErrorRef.current = setError
  agentsCountRef.current = agents.length
  scanningRef.current = scanning

  const stopOAuthPoll = useCallback(() => {
    if (oauthPollRef.current !== null) {
      clearInterval(oauthPollRef.current)
      oauthPollRef.current = null
    }
  }, [])

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      stopOAuthPoll()
    }
  }, [stopOAuthPoll])

  const openAttemptUrlOnce = useCallback((attempt) => {
    const url = attempt?.notice?.url
    if (!url || !attempt?.attemptId) return
    const key = `${attempt.attemptId}:${url}`
    if (openedUrlsRef.current.has(key)) return
    openedUrlsRef.current.add(key)
    openAuthUrl(url)
  }, [])

  const applyAgents = useCallback((list) => {
    agentsCountRef.current = list.length
    setAgents(list)
  }, [])

  const refreshAgents = useCallback(async (options = {}) => {
    const silent = options.silent === true
    const seq = ++scanSeqRef.current
    if (!silent) {
      scanningRef.current = true
      setScanning(true)
      setScanError('')
      lastAutoRefreshRef.current = Date.now()
      if (agentsCountRef.current === 0) {
        setScanPhase('loading')
      }
    }
    try {
      const data = await api(agentScanUrl(options.refresh === true))
      if (!aliveRef.current || seq !== scanSeqRef.current) return null
      if (!Array.isArray(data?.agents)) {
        throw new Error(tRef.current('runtime.scanFailed'))
      }
      applyAgents(data.agents)
      setScanPhase('ready')
      setScanError('')
      return data.agents
    } catch (err) {
      if (!aliveRef.current || seq !== scanSeqRef.current) return null
      const fallback = tRef.current('runtime.scanFailed')
      const message = formatAgentError(tRef.current, err) || fallback
      if (agentsCountRef.current === 0) {
        setScanPhase('error')
        setScanError(message)
      } else if (!silent) {
        setErrorRef.current?.(message)
      }
      return null
    } finally {
      if (aliveRef.current && seq === scanSeqRef.current) {
        scanningRef.current = false
        setScanning(false)
      }
    }
  }, [applyAgents])

  const refreshUpdates = useCallback(async (options = {}) => {
    try {
      const data = await api(agentUpdatesUrl(options.refresh === true))
      if (aliveRef.current && data && data.updates && typeof data.updates === 'object') {
        setUpdates(data.updates)
      }
    } catch {
      // best-effort：版本检查不可用时不得渲染任何版本状态
    }
  }, [])

  useEffect(() => {
    // The mount read counts as this panel's first refresh, so becoming the
    // visible tab right afterwards must not scan a second time.
    lastAutoRefreshRef.current = Date.now()
    void refreshAgents().then((rows) => {
      if (Array.isArray(rows) && rows.length > 0) return refreshUpdates()
      return undefined
    })
  }, [refreshAgents, refreshUpdates])

  /**
   * Re-read the panel after the user comes back to it. A scan costs a few
   * local process calls, so repeated focus events stay inside one 30s window
   * and a hidden document never triggers it.
   */
  const autoRefresh = useCallback(() => {
    if (scanningRef.current) return
    const visibility = typeof document === 'undefined' ? 'visible' : document.visibilityState
    if (!shouldAutoRefresh(lastAutoRefreshRef.current, Date.now(), visibility)) return
    lastAutoRefreshRef.current = Date.now()
    void refreshAgents({ silent: agentsCountRef.current > 0 }).then((rows) => {
      if (Array.isArray(rows) && rows.length > 0) return refreshUpdates()
      return undefined
    })
  }, [refreshAgents, refreshUpdates])

  useEffect(() => {
    if (active !== true) return
    autoRefresh()
  }, [active, autoRefresh])

  useEffect(() => {
    if (active !== true || typeof window === 'undefined') return undefined
    const onFocus = () => autoRefresh()
    const onVisibility = () => { if (document.visibilityState === 'visible') autoRefresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener?.('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener?.('visibilitychange', onVisibility)
    }
  }, [active, autoRefresh])

  // Resume authorization in the surface that requested it.
  useEffect(() => {
    if (!selectedAgent) return
    const row = agents.find((item) => item && item.id === selectedAgent)
    const activeAttempt = row?.subscription?.activeOAuth
    const sameSurface = activeAttempt?.onboarding === isOnboarding && activeAttempt?.composerOnly === !isOnboarding
    if (sameSurface && ACTIVE_OAUTH_STATUSES.has(activeAttempt.status)) {
      setOAuthAttempt((prev) => (prev && prev.attemptId === activeAttempt.attemptId ? prev : activeAttempt))
    }
  }, [agents, selectedAgent, isOnboarding])

  const settleAuthorized = useCallback(async (agentId) => {
    if (typeof onVerified === 'function') {
      // Fire before any readback: saving binds runtimeAgentId and closes onboarding.
      onVerified(agentId)
    }
    if (scope && typeof scope.adoptRevision === 'function') {
      try {
        await scope.adoptRevision()
      } catch (err) {
        console.warn('[omnimux] adoptRevision failed after subscription auth:', err instanceof Error ? err.message : String(err))
      }
    }
    await refreshAgents({ refresh: true })
  }, [onVerified, refreshAgents, scope])

  const showConnectionError = useCallback((error) => {
    if (!aliveRef.current) return
    setError(formatAgentError(t, error))
    const code = error instanceof Error ? error.message : error
    if ([
      'cli-account-changed', 'cli-model-unavailable', 'cli-models-unavailable', 'cli-models-not-registered',
      'composer-models-unavailable', 'composer-model-unavailable', 'composer-default-unavailable', 'credential-missing',
      'runtime-settings-conflict', 'runtime-settings-unavailable',
    ].includes(code)) {
      void refreshAgents({ silent: true })
    }
  }, [refreshAgents, setError, t])

  // Poll OAuth status while an authorization attempt is active.
  useEffect(() => {
    stopOAuthPoll()
    if (!oauthAttempt || !oauthAttempt.attemptId || !ACTIVE_OAUTH_STATUSES.has(oauthAttempt.status)) {
      return undefined
    }
    let inFlight = false
    const attemptId = oauthAttempt.attemptId
    oauthPollRef.current = setInterval(() => {
      if (inFlight || !aliveRef.current) return
      inFlight = true
      api(`/omnimux/agents/oauth/status?attemptId=${encodeURIComponent(attemptId)}`).then((data) => {
        inFlight = false
        if (!aliveRef.current) return
        const next = data && data.attempt ? data.attempt : null
        if (!next) {
          stopOAuthPoll()
          setOAuthAttempt(null)
          return
        }
        openAttemptUrlOnce(next)
        if (next.status === 'authorized') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          setManualInput('')
          if (next.connected !== true) {
            showConnectionError('composer-models-unavailable')
            return
          }
          setError('')
          setNotice('')
          void settleAuthorized(next.agentId)
          return
        }
        if (next.status === 'failed') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          showConnectionError(next.error || t('runtime.oauthFailed'))
          return
        }
        if (next.status === 'cancelled') {
          stopOAuthPoll()
          setOAuthAttempt(null)
          return
        }
        setOAuthAttempt(next)
      }).catch((err) => {
        inFlight = false
        console.warn('[omnimux] oauth status poll failed:', err instanceof Error ? err.message : String(err))
      })
    }, 1200)
    return () => stopOAuthPoll()
  }, [oauthAttempt?.attemptId, oauthAttempt?.status, openAttemptUrlOnce, setError, setNotice, settleAuthorized, showConnectionError, stopOAuthPoll, t])

  const scanNow = useCallback(() => {
    if (busy || scanning) return
    setErrorRef.current?.('')
    void refreshAgents({ refresh: true }).then((rows) => {
      if (Array.isArray(rows) && rows.length > 0) return refreshUpdates({ refresh: true })
      return undefined
    })
  }, [busy, scanning, refreshAgents, refreshUpdates])

  const waitForSignedIn = async (id) => {
    const deadline = Date.now() + 120000
    while (Date.now() < deadline && aliveRef.current) {
      const seq = ++scanSeqRef.current
      try {
        const data = await api('/omnimux/agents')
        if (!aliveRef.current) return false
        if (Array.isArray(data?.agents)) {
          if (seq === scanSeqRef.current) {
            applyAgents(data.agents)
            setScanPhase('ready')
          }
          const row = data.agents.find((item) => item && item.id === id)
          if (row && row.auth && row.auth.state === 'signed-in') return true
        }
      } catch {
        // Poll best-effort; a transient scan failure must not abort login.
      }
      if (!aliveRef.current) return false
      await new Promise((resolve) => setTimeout(resolve, 3000))
    }
    return false
  }

  const importCliAuth = async (target) => {
    if (busy || importingId || !target) return
    setImportingId(target.id)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await api('/omnimux/agents/import-auth', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          ...(isOnboarding ? { onboarding: true } : { composerOnly: true }),
          ...(isOnboarding && agentModel ? { model: agentModel } : {}),
        }),
      })
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.cliImportMissing'))
      }
      if (res.connected !== true) throw new Error('composer-models-unavailable')
      if (isOnboarding && typeof res.defaultModel === 'string') setAgentModel(res.defaultModel)
      await settleAuthorized(target.id)
    } catch (err) {
      showConnectionError(err)
    } finally {
      if (aliveRef.current) {
        setImportingId('')
        setBusy(false)
      }
    }
  }

  const startOAuth = async (target, mode) => {
    if (busy || !target) return
    setError('')
    setNotice('')
    setManualInput('')
    try {
      const res = await api('/omnimux/agents/oauth/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          id: target.id,
          ...(mode ? { mode } : {}),
          ...(isOnboarding ? { onboarding: true } : { composerOnly: true }),
          ...(isOnboarding && agentModel ? { model: agentModel } : {}),
        }),
      })
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.oauthFailed'))
      }
      openAttemptUrlOnce(res)
      if (res.status === 'authorized') {
        setOAuthAttempt(null)
        if (res.connected !== true) throw new Error('composer-models-unavailable')
        await settleAuthorized(target.id)
        return
      }
      if (res.status === 'failed') {
        setOAuthAttempt(null)
        showConnectionError(res.error || t('runtime.oauthFailed'))
        return
      }
      setOAuthAttempt(res)
    } catch (err) {
      showConnectionError(err)
    }
  }

  const submitOAuthPrompt = async () => {
    if (!oauthAttempt?.attemptId || !oauthAttempt?.pendingPrompt?.promptId || submittingManual) return
    const trimmed = manualInput.trim()
    if (!trimmed) return
    setSubmittingManual(true)
    setError('')
    try {
      const res = await api('/omnimux/agents/oauth/submit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          attemptId: oauthAttempt.attemptId,
          promptId: oauthAttempt.pendingPrompt.promptId,
          value: trimmed,
        }),
      })
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.oauthFailed'))
      }
      setManualInput('')
      if (res.status === 'authorized') {
        stopOAuthPoll()
        setOAuthAttempt(null)
        if (res.connected !== true) throw new Error('composer-models-unavailable')
        await settleAuthorized(res.agentId || oauthAttempt.agentId)
      } else {
        setOAuthAttempt(res)
      }
    } catch (err) {
      showConnectionError(err)
    } finally {
      if (aliveRef.current) setSubmittingManual(false)
    }
  }

  const cancelOAuth = async () => {
    if (!oauthAttempt || oauthAttempt.cancellable === false) return
    const attemptId = oauthAttempt.attemptId
    const agentId = oauthAttempt.agentId
    try {
      const result = await api('/omnimux/agents/oauth/cancel', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ attemptId, id: agentId }),
      })
      if (!aliveRef.current) return
      if (result?.cancelled === true || !result?.attemptId) {
        setOAuthAttempt((current) => current?.attemptId === attemptId ? null : current)
        setManualInput('')
        setError('')
      } else if (result.cancellable === false) {
        setOAuthAttempt((current) => current?.attemptId === attemptId ? { ...current, cancellable: false } : current)
      }
    } catch (err) {
      console.warn('[omnimux] oauth cancel failed:', err instanceof Error ? err.message : String(err))
    }
  }

  const disconnectAgent = async (target) => {
    if (busy || disconnectingId || !target) return
    setDisconnectingId(target.id)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await api('/omnimux/agents/disconnect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: target.id }),
      })
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.error'))
      }
      if (oauthAttempt && oauthAttempt.agentId === target.id) {
        stopOAuthPoll()
        setOAuthAttempt(null)
      }
      await refreshAgents({ refresh: true })
    } catch (err) {
      console.warn('[omnimux] disconnect failed:', err instanceof Error ? err.message : String(err))
      if (aliveRef.current) setError(formatAgentError(t, err))
    } finally {
      if (aliveRef.current) {
        setDisconnectingId('')
        setBusy(false)
      }
    }
  }

  const copyText = async (text, kind) => {
    if (!text) return
    try {
      await navigator?.clipboard?.writeText?.(text)
      if (!aliveRef.current) return
      setCopiedKind(kind)
      setTimeout(() => {
        if (aliveRef.current) setCopiedKind((prev) => (prev === kind ? '' : prev))
      }, 1800)
    } catch (err) {
      console.warn('[omnimux] clipboard copy failed:', err instanceof Error ? err.message : String(err))
    }
  }

  const continueWithAgent = async ({ connectComposer = false, loginOnly = false } = {}) => {
    const agent = agents.find((item) => item && item.id === selectedAgent)
    const hasSubscription = agent?.subscription?.credentialStored === true || agent?.subscription?.connected === true
    if (busy || !agent || (!agent.installed && !hasAgentChatSetup(agent.subscription))) return
    const requireComposer = isOnboarding || !agent.installed || connectComposer
    setBusy(true)
    setError('')
    setNotice(t('runtime.testingConnection'))
    try {
      const needsLogin = (!requireComposer || !hasSubscription) && selectedAuth?.state === 'signed-out'
      if ((loginOnly || needsLogin) && selectedAuth?.loginSupported === true) {
        const login = await api('/omnimux/agents/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: agent.id }),
        })
        if (!login || login.ok !== true || login.launched !== true) {
          if (login?.error === 'unsupported-platform' && login.manualCommand) {
            throw new Error(t('runtime.cliManualLogin', { command: login.manualCommand }))
          }
          throw new Error(t('runtime.cliLoginFail'))
        }
        setNotice(t(login.mode === 'background' ? 'runtime.cliLoginStarted' : 'runtime.cliLoginOpened'))
        if (loginOnly) {
          const rows = await refreshAgents({ refresh: true })
          if (rows?.some((item) => item.id === agent.id && item.auth?.state === 'signed-in')) setNotice('')
          return
        }
        if (!(await waitForSignedIn(agent.id))) throw new Error(t('runtime.cliLoginTimeout'))
        setNotice(t('runtime.testingConnection'))
      }
      if (loginOnly) return
      const checked = await api('/omnimux/agents/select', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agent.id, checkOnly: true }),
      })
      if (!checked || checked.ok !== true) {
        throw new Error((checked && checked.error) || t('runtime.agentFail'))
      }
      const saved = await api('/omnimux/agents/select', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(connectComposer
          ? { id: agent.id, requireComposer, composerOnly: true, ...(chatOnlyFooter && chatOnlyModel ? { model: chatOnlyModel } : {}) }
          : { id: agent.id, requireComposer, model: stagedModel, ...(isOnboarding ? { onboarding: true } : {}) }),
      })
      if (!saved || saved.ok !== true) {
        throw new Error((saved && saved.error) || t('runtime.agentFail'))
      }
      if (requireComposer && saved.composerConnected !== true) throw new Error('composer-models-unavailable')
      if (saved.composerConnected === true) {
        if (!connectComposer && typeof saved.defaultModel === 'string') setAgentModel(saved.defaultModel)
        setNotice('')
        await settleAuthorized(agent.id)
      } else {
        if (scope && typeof scope.adoptRevision === 'function') await scope.adoptRevision()
        setTestedId(agent.id)
        setNotice(t('runtime.agentChecked', { name: agent.name }))
      }
    } catch (err) {
      setTestedId('')
      setNotice('')
      showConnectionError(err)
    } finally {
      setBusy(false)
    }
  }

  const updateAgent = async (event, agent) => {
    event.stopPropagation()
    if (busy || updatingId) return
    setUpdatingId(agent.id)
    setError('')
    setNotice('')
    try {
      const res = await api('/omnimux/agents/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agent.id }),
      })
      if (res && res.ok) {
        await refreshAgents({ refresh: true })
        await refreshUpdates({ refresh: true })
        setNotice(t('runtime.cliUpdateDone'))
      } else {
        setError(t('runtime.cliUpdateFail'))
      }
    } catch {
      setError(t('runtime.cliUpdateFail'))
    } finally {
      setUpdatingId('')
    }
  }

  const handleModelChange = (nextModel) => {
    if (busy) return
    if (chatOnlyFooter) setChatOnlyModel(nextModel)
    else setAgentModel(nextModel)
    setTestedId('')
  }

  const installedCount = countInstalledAgents(agents)
  const selected = agents.find((item) => item && item.id === selectedAgent) || null
  const selectedAuth = selected && selected.auth && typeof selected.auth === 'object' ? selected.auth : null
  const selectedSub = selected && selected.subscription && typeof selected.subscription === 'object' ? selected.subscription : null
  const subSupported = Boolean(selectedSub && selectedSub.supported === true)
  const subConnected = selectedSub?.connected === true
  const subAuthorized = hasAgentChatSetup(selectedSub)
  const subOAuthMethods = Array.isArray(selectedSub?.oauthMethods)
    ? selectedSub.oauthMethods.map((method) => (typeof method === 'string' ? method.trim() : '')).filter(Boolean)
    : []
  const subImportReason = typeof selectedSub?.cliImport?.reason === 'string' ? selectedSub.cliImport.reason : ''
  const selectedOAuth = oauthAttempt && selected && oauthAttempt.agentId === selected.id && ACTIVE_OAUTH_STATUSES.has(oauthAttempt.status)
    ? oauthAttempt
    : null
  const selectedUpdate = selected && updates[selected.id] && typeof updates[selected.id] === 'object' ? updates[selected.id] : null
  const showSelectedUpdate = selectedUpdate !== null && selectedUpdate.state === 'available' && selectedUpdate.supported === true
  const updateVersion = selectedUpdate && typeof selectedUpdate.latest === 'string' ? selectedUpdate.latest : ''
  const footerPlan = resolveAgentFooterPlan({ selected, selectedOAuth })
  const hasLocalTool = !isOnboarding && selected?.installed === true
  const canSaveLocalTool = hasLocalTool && !selectedOAuth
  const usesLocalCli = selectedSub?.usesLocalCli === true
  const canLoginCli = usesLocalCli && selected?.installed === true && selectedAuth?.loginSupported === true
  const needsCliLogin = canLoginCli && selectedAuth.state === 'signed-out'
  const showCliLogin = canLoginCli && selectedAuth.state === 'unknown'
  const showLocalSave = canSaveLocalTool && !needsCliLogin && footerPlan.primary?.kind !== 'continue'
  const chatOnlyFooter = !isOnboarding && selected?.installed !== true && subAuthorized
  const connectLocalChat = usesLocalCli && selected?.installed === true && !subAuthorized
  const showChatAction = !isOnboarding && !selectedOAuth && !chatOnlyFooter && !needsCliLogin
    && (connectLocalChat || (subAuthorized && selectedSub?.isChatDefault !== true))
  let continueLabel = isOnboarding ? 'runtime.continue' : 'runtime.save'
  if (needsCliLogin) continueLabel = 'runtime.cliTerminalLogin'
  else if (chatOnlyFooter && subConnected) continueLabel = 'runtime.setChatDefault'
  else if (subAuthorized && !subConnected && !canSaveLocalTool) continueLabel = 'runtime.retryConnection'
  else if (isOnboarding && connectLocalChat) continueLabel = 'runtime.connectChat'
  const showModelSelector = Boolean(selected && (selected.installed === true || subAuthorized))
  const showImportWarning = Boolean(
    subSupported
    && !subConnected
    && !selectedOAuth
    && (subImportReason === 'keyring-or-external' || subImportReason === 'api-key-mode'),
  )
  const hasSelectedUtilityActions = Boolean(
    subAuthorized
    || showCliLogin
    || showLocalSave
    || showChatAction
    || showSelectedUpdate
    || testedId === selected?.id,
  )
  const hasSelectedSection = Boolean(
    selected && (showModelSelector || showImportWarning || selectedOAuth || hasSelectedUtilityActions),
  )
  const selectorCatalog = hasLocalTool && Array.isArray(selected?.cliModels)
    ? { models: selected.cliModels, modelsSource: selected.cliModelsSource }
    : selected
  const modelSource = agentModelSource(selectorCatalog)
  const agentModels = Array.isArray(selectorCatalog?.models)
    ? [...new Set(selectorCatalog.models.filter((model) => typeof model === 'string' && model.trim()))]
    : []
  const stagedModel = isOnboarding || agentModels.includes(agentModel) ? agentModel : ''
  const selectedModel = chatOnlyFooter ? chatOnlyModel : stagedModel
  const modelOptions = [
    { value: '', label: t(chatOnlyFooter ? 'runtime.chatModelAutomatic' : 'runtime.cliDefaultSetting') },
    ...agentModels.map((model) => ({ value: model, label: model })),
  ]
  if (selectedModel && !agentModels.includes(selectedModel)) {
    modelOptions.push({
      value: selectedModel,
      label: t('runtime.retiredModelChoice', { model: selectedModel }),
      disabled: true,
    })
  }

  const viewState = resolveAgentPanelViewState({
    scanPhase,
    scanning,
    agentCount: agents.length,
    showEmptyState,
  })

  return (
    <div className="omx-agent-shell">
      <div className="omx-agent-head">
        <div>
          <h3 className="omx-agent-title">{t('runtime.cliPanelTitle')}</h3>
          <p className="omx-agent-subtitle">{t('runtime.cliHeader')}</p>
        </div>
        <div className="omx-agent-head-actions">
          <Button variant="secondary" loading={scanning} disabled={busy || scanning} onClick={scanNow}>
            {scanning ? t('runtime.scanning') : t('runtime.scan')}
          </Button>
          {(busy || (showInstallSummary && (viewState === 'loading' || agents.length > 0))) && (
            <span className={`omx-agent-status ${busy || scanning ? 'busy' : ''}`} data-installed={String(installedCount)} data-known={String(agents.length)}>
              {busy
                ? t('runtime.testingConnection')
                : viewState === 'loading'
                  ? t('runtime.scanning')
                  : agents.length > 0
                    ? t('runtime.cliCountInstalled', { installed: String(installedCount), known: String(agents.length) })
                    : null}
            </span>
          )}
        </div>
      </div>

      {viewState === 'loading' ? (
        <div className="omx-agent-grid-wrap">
          <div
            className="omx-agent-grid omx-agent-skeleton-grid"
            role="status"
            aria-busy="true"
            aria-label={t('runtime.scanning')}
            data-agent-scan-state="loading"
          >
            {Array.from({ length: AGENT_SKELETON_COUNT }, (_, index) => (
              <div key={index} className="omx-agent-skeleton-card" aria-hidden="true">
                <span className="omx-agent-skeleton-icon" />
                <span className="omx-agent-skeleton-copy">
                  <span className="omx-agent-skeleton-head">
                    <span className="omx-agent-skeleton-bar is-title" />
                    <span className="omx-agent-skeleton-bar is-badge" />
                  </span>
                  <span className="omx-agent-skeleton-bar is-sub" />
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {viewState === 'error' ? (
        <div className="omx-agent-scan-error" role="alert" data-agent-scan-state="error">
          <span className="omx-agent-scan-error-text">{scanError || t('runtime.scanFailed')}</span>
          <Button variant="secondary" size="sm" disabled={busy || scanning} onClick={scanNow}>
            {t('auth.gate.retry')}
          </Button>
        </div>
      ) : null}

      {viewState === 'empty' ? (
        <p className="omx-agent-empty" role="status" data-agent-scan-state="empty">{t('runtime.noAgents')}</p>
      ) : null}

      {agents.length > 0 ? (
        <div className="omx-agent-grid-wrap">
          <div
            className={`omx-agent-grid is-loaded${viewState === 'rescanning' ? ' is-scanning' : ''}`}
            aria-busy={viewState === 'rescanning' ? 'true' : undefined}
            data-agent-scan-state={viewState}
          >
            {agents.map((row) => {
              const selectable = isAgentSelectable(row)
              const isSelected = selectedAgent === row.id
              const badge = agentConnectionBadge(t, row)
              return (
                <Button
                  key={row.id}
                  variant="ghost"
                  className={`omx-agent-card ${isSelected ? 'selected' : ''} ${selectable ? '' : 'disabled'}`}
                  disabled={!selectable}
                  aria-pressed={isSelected ? 'true' : 'false'}
                  onClick={() => {
                    if (!selectable) return
                    if (row.id !== selectedAgent) {
                      setAgentModel(row.id === value.runtimeAgentId ? (value.runtimeAgentModel || '') : '')
                      setChatOnlyModel('')
                    }
                    setSelectedAgent(row.id)
                    setTestedId('')
                    setError('')
                    setNotice('')
                  }}
                >
                  <span className="omx-agent-icon" data-agent-icon={row.id} aria-hidden="true"><AgentBrandIcon id={row.id} name={row.name} /></span>
                  <span className="omx-agent-card-copy">
                    <span className="omx-agent-card-head">
                      <span className="omx-agent-name">{row.name}</span>
                      {badge ? <span className="omx-agent-badge" data-kind={badge.kind}>{badge.label}</span> : null}
                    </span>
                    <span className="omx-agent-version">
                      {agentCardSubtitle(t, row)}
                    </span>
                  </span>
                </Button>
              )
            })}
          </div>
        </div>
      ) : null}

      {hasSelectedSection ? (
        <div className="omx-agent-model-section">
          {showModelSelector ? (
            <>
              <div className="omx-agent-model-label">
                <span>{t('runtime.modelLabel')}</span>
                <span className="omx-agent-model-target">{selected.name}</span>
                {modelSource === 'live' && !subConnected ? (
                  <span className="omx-agent-source" data-source="live">
                    {t('runtime.modelsLive')}
                  </span>
                ) : null}
              </div>
              {modelSource === 'unavailable' ? (
                <p className="omx-agent-source-hint">{t('runtime.cliModelsUnavailable')}</p>
              ) : null}
              <DropdownSelect
                id={`omx-agent-model-${selected.id}`}
                value={selectedModel}
                placeholder={chatOnlyFooter ? t('runtime.cliModelUnavailable') : undefined}
                options={modelOptions}
                disabled={busy || agentModels.length === 0}
                onChange={handleModelChange}
              />
            </>
          ) : null}

          {showImportWarning ? (
            <>
              {subImportReason === 'keyring-or-external' ? (
                <p className="omx-agent-warn" role="status">{t('runtime.cliImportKeyringHint')}</p>
              ) : null}
              {subImportReason === 'api-key-mode' ? (
                <p className="omx-agent-warn" role="status">{t('runtime.cliImportApiKeyHint')}</p>
              ) : null}
            </>
          ) : null}

          {selectedOAuth ? (
            <div className="omx-oauth-box" role="region" aria-live="polite" data-oauth-status={selectedOAuth.status}>
              <div className="omx-oauth-head">
                <span className="omx-oauth-status">
                  {selectedOAuth.status === 'exchanging'
                    ? t('runtime.oauthExchanging')
                    : selectedOAuth.notice?.code
                      ? t('runtime.oauthWaitingDevice')
                      : selectedOAuth.status === 'awaiting_user'
                        ? t('runtime.oauthWaitingBrowser')
                        : t('runtime.oauthStarting')}
                </span>
                <Button variant="ghost" disabled={selectedOAuth.cancellable === false} onClick={() => { void cancelOAuth() }}>
                  {t('runtime.oauthCancel')}
                </Button>
              </div>
              {selectedOAuth.notice?.code ? (
                <div className="omx-device-code-row">
                  <code className="omx-device-code">{selectedOAuth.notice.code}</code>
                  <Button variant="secondary" onClick={() => { void copyText(selectedOAuth.notice.code, 'code') }}>
                    {copiedKind === 'code' ? t('runtime.oauthCopied') : t('runtime.oauthCopyCode')}
                  </Button>
                </div>
              ) : null}
              {selectedOAuth.notice?.url ? (
                <div className="omx-oauth-actions">
                  <Button variant="primary" onClick={() => openAuthUrl(selectedOAuth.notice.url)}>
                    {t('runtime.oauthOpenPage')}
                  </Button>
                  <Button variant="secondary" onClick={() => { void copyText(selectedOAuth.notice.url, 'url') }}>
                    {copiedKind === 'url' ? t('runtime.oauthCopied') : t('runtime.oauthCopyUrl')}
                  </Button>
                </div>
              ) : null}
              {selectedOAuth.pendingPrompt ? (
                <div className="omx-oauth-manual-row">
                  <InputField
                    id={`omx-oauth-manual-${selected.id}`}
                    aria-label={selectedOAuth.pendingPrompt.message || t('runtime.oauthManualPlaceholder')}
                    type={selectedOAuth.pendingPrompt.kind === 'secret' ? 'password' : 'text'}
                    value={manualInput}
                    placeholder={selectedOAuth.pendingPrompt.placeholder || t('runtime.oauthManualPlaceholder')}
                    disabled={submittingManual}
                    onChange={(event) => setManualInput(event.target.value)}
                  />
                  <Button
                    variant="secondary"
                    disabled={submittingManual || !manualInput.trim()}
                    onClick={() => { void submitOAuthPrompt() }}
                  >
                    {t('runtime.oauthManualSubmit')}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          {hasSelectedUtilityActions ? (
            <div className="omx-agent-selected-actions">
              {showCliLogin ? (
                <Button variant="secondary" disabled={busy || scanning} onClick={() => { void continueWithAgent({ loginOnly: true }) }}>
                  {t('runtime.cliTerminalLogin')}
                </Button>
              ) : null}
              {showLocalSave ? (
                <Button variant="secondary" disabled={busy || scanning} onClick={() => { void continueWithAgent() }}>
                  {t('runtime.save')}
                </Button>
              ) : null}
              {showChatAction ? (
                <Button variant="secondary" disabled={busy || scanning} onClick={() => { void continueWithAgent({ connectComposer: true }) }}>
                  {t(connectLocalChat ? 'runtime.connectChat' : subConnected ? 'runtime.setChatDefault' : 'runtime.retryConnection')}
                </Button>
              ) : null}
              {subAuthorized && selectedSub?.cliImport?.importable && !selectedOAuth ? (
                <Button variant="secondary" disabled={busy} onClick={() => { void importCliAuth(selected) }}>
                  {t('runtime.cliImportCta', { name: selected.name })}
                </Button>
              ) : null}
              {subAuthorized && subOAuthMethods.length > 0 && !selectedOAuth ? (
                <Button variant="secondary" disabled={busy} onClick={() => { void startOAuth(selected, subOAuthMethods[0]) }}>
                  {t('runtime.oauthReauthCta')}
                </Button>
              ) : null}
              {subAuthorized ? (
                <Button
                  variant="ghost"
                  disabled={busy || disconnectingId === selected.id}
                  onClick={() => setConfirmDisconnectTarget(selected)}
                >
                  {disconnectingId === selected.id ? t('runtime.oauthDisconnecting') : t('runtime.oauthDisconnectCta')}
                </Button>
              ) : null}
              {showSelectedUpdate ? (
                <Button variant="ghost" disabled={busy || updatingId === selected.id} onClick={(event) => { void updateAgent(event, selected) }}>
                  {updatingId === selected.id ? t('runtime.cliUpdating') : (updateVersion ? t('runtime.cliUpdateTo', { version: updateVersion }) : t('runtime.cliUpdate'))}
                </Button>
              ) : null}
              {testedId === selected.id ? <span className="omx-status-pass">{t('runtime.programChecked')}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {footerPlan.visible && footerPlan.primary ? (
        <div
          className="omx-agent-footer"
          data-has-selection={selected ? 'true' : 'false'}
          data-footer-kind={footerPlan.primary.kind}
        >
          {footerPlan.secondary.length > 0 ? (
            <div className="omx-agent-footer-secondary">
              {footerPlan.secondary.map((action) => (
                <Button
                  key={action.method}
                  variant="secondary"
                  disabled={busy}
                  onClick={() => { void startOAuth(selected, action.method) }}
                >
                  {oauthMethodLabel(t, action.method, footerPlan.primary.kind === 'import' && action.method === 'browser')}
                </Button>
              ))}
            </div>
          ) : null}
          {footerPlan.primary.kind === 'import' ? (
            <Button
              variant="primary"
              className="omx-agent-footer-primary"
              data-agent-footer-primary="import"
              loading={importingId === selected.id}
              disabled={busy || importingId === selected.id}
              onClick={() => { void importCliAuth(selected) }}
            >
              {importingId === selected.id
                ? t('runtime.cliImporting')
                : isOnboarding
                  ? t('runtime.cliImportContinueCta')
                  : t('runtime.cliImportCta', { name: selected.name })}
            </Button>
          ) : footerPlan.primary.kind === 'oauth' ? (
            <Button
              variant="primary"
              className="omx-agent-footer-primary"
              data-agent-footer-primary="oauth"
              disabled={busy}
              onClick={() => { void startOAuth(selected, footerPlan.primary.method) }}
            >
              {oauthPrimaryLabel(t, footerPlan.primary.method, isOnboarding)}
            </Button>
          ) : (
            <Button
              variant="primary"
              className="omx-agent-footer-primary"
              data-agent-footer-primary="continue"
              disabled={busy || scanning || !selected || (!selected.installed && !subAuthorized)}
              onClick={() => { void continueWithAgent({ connectComposer: chatOnlyFooter, loginOnly: needsCliLogin }) }}
            >
              {t(continueLabel)}
            </Button>
          )}
        </div>
      ) : null}

      <ConfirmModal
        open={Boolean(confirmDisconnectTarget)}
        onClose={() => { if (!disconnectingId) setConfirmDisconnectTarget(null) }}
        title={t('runtime.oauthDisconnectCta')}
        message={confirmDisconnectTarget
          ? t(confirmDisconnectTarget.subscription?.usesLocalCli ? 'runtime.confirmCliDisconnect' : 'runtime.confirmDisconnect', {
              name: confirmDisconnectTarget.name || confirmDisconnectTarget.id,
            })
          : ''}
        cancelLabel={t('auth.gate.cancel')}
        confirmLabel={t('runtime.oauthDisconnectCta')}
        confirmVariant="danger"
        confirmLoading={Boolean(disconnectingId)}
        onConfirm={() => {
          if (!confirmDisconnectTarget || disconnectingId) return
          const target = confirmDisconnectTarget
          void disconnectAgent(target).finally(() => {
            if (aliveRef.current) setConfirmDisconnectTarget(null)
          })
        }}
      />
    </div>
  )
}


/** Existing settings export uses the single provider draft surface. */
function ByokPanel(props) {
  return <ProviderConfigPanel {...props} />
}

export { ByokPanel, AgentPanel }
