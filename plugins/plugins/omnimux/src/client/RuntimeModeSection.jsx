import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button, ConfirmModal, DropdownSelect } from 'dsh-ui-kit'
import { useOmnimuxAuth } from './use-omnimux-auth.js'
import { ScenarioSelection } from './ScenarioSelection.jsx'
import { ProviderConfigPanel } from './ProviderConfigPanel.jsx'
import {
  agentFastScanUrl,
  agentModelSource,
  agentModelsUrl,
  agentUpdatesUrl,
  hasAgentChatSetup,
  resolveAgentFooterPlan,
  resolveAgentPanelViewState,
  shouldAutoRefresh,
  shouldBackgroundProbeAgent,
} from './agent-live-view.js'
import {
  api,
  formatAgentError,
  shouldRefreshAgentsOnError,
} from './agent-runtime-api.js'
import { useAgentOAuth } from './use-agent-oauth.js'
import {
  AgentOAuthBox,
  AgentPanelFooter,
  AgentScanGrid,
} from './AgentPanelParts.jsx'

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
  const [scenarioBusy, setScenarioBusy] = useState(false)
  const [agentBusy, setAgentBusy] = useState(false)
  const [mediaBusy, setMediaBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const mountedRef = useRef(true)
  const signingOutRef = useRef(false)

  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])

  // Official Cloud Auth integration via standard useOmnimuxAuth hook
  const auth = useOmnimuxAuth({ t })
  const cloudLogged = auth.state.phase === 'ready'
  const cloudAuthBusy = auth.state.phase === 'checking' || auth.state.phase === 'starting' || auth.state.phase === 'waiting'
  const cloudUser = auth.state.profile?.display_name || auth.state.profile?.username || ''

  const bannerDesc = cloudLogged ? t('runtime.cloudLoggedHint') : t('runtime.cloudHint')

  const handleCloudAction = useCallback(() => {
    if (cloudAuthBusy) return
    if (cloudLogged) {
      setConfirmLogoutOpen(true)
      return
    }
    const gate = typeof window !== 'undefined' ? window.__omnimuxAuth : undefined
    if (gate && typeof gate.ensureLogin === 'function') {
      void gate.ensureLogin({
        reason: t('auth.gate.reason.account'),
        kind: 'explicit',
        onSuccess: () => { void auth.recheck({ verify: true }) },
      })
    } else {
      void auth.beginLogin()
    }
  }, [cloudAuthBusy, cloudLogged, auth, t])

  const cloudLoggedTitle = t('runtime.cloudLoggedTitle')
  const cloudLoggedWithUser = cloudUser
    ? (/[\u4e00-\u9fff]/.test(cloudLoggedTitle) ? `${cloudLoggedTitle}（${cloudUser}）` : `${cloudLoggedTitle} (${cloudUser})`)
    : cloudLoggedTitle

  return (
    <div className="omx-runtime-section">
      <div className={`omx-cloud-banner ${cloudLogged ? 'logged' : ''}`}>
        <div className="omx-banner-content">
          <div className="omx-banner-title-row">
            <span
              className="omx-cloud-status-dot"
              data-connected={cloudLogged ? 'true' : 'false'}
              aria-hidden="true"
            />
            <strong>{cloudLogged ? cloudLoggedWithUser : t('runtime.cloudTitle')}</strong>
          </div>
          <p>{bannerDesc}</p>
        </div>
        <Button
          size="sm"
          variant={cloudLogged ? 'tonal' : 'primary'}
          className="omx-banner-btn"
          disabled={cloudAuthBusy}
          loading={cloudAuthBusy ? true : undefined}
          onClick={handleCloudAction}
        >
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
          if (signingOutRef.current || signingOut) return
          signingOutRef.current = true
          setSigningOut(true)
          Promise.resolve(auth.signOut()).finally(() => {
            signingOutRef.current = false
            if (mountedRef.current) {
              setSigningOut(false)
              setConfirmLogoutOpen(false)
            }
          })
        }}
      />

      <ScenarioSelection t={t} scope={scope} value={value} busy={scenarioBusy} setBusy={setScenarioBusy} setError={setError} />
      <div className="omx-segmented-tabs" role="tablist">
        <Button
          variant="ghost"
          role="tab"
          aria-selected={activeTab === 'cli'}
          className={`omx-tab-btn ${activeTab === 'cli' ? 'active' : ''}`}
          onClick={() => { setActiveTab('cli'); setError(''); setNotice('') }}
        >
          {t('runtime.tabCli')}
        </Button>
        <Button
          variant="ghost"
          role="tab"
          aria-selected={activeTab === 'media'}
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
          busy={agentBusy}
          setBusy={setAgentBusy}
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
          busy={mediaBusy}
          setBusy={setMediaBusy}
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
  showEmptyState = false,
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
  const [agentAction, setAgentAction] = useState('')
  const [confirmDisconnectTarget, setConfirmDisconnectTarget] = useState(null)
  const [loadingModelIds, setLoadingModelIds] = useState(() => new Set())
  const lastAutoRefreshRef = useRef(0)
  const aliveRef = useRef(true)
  const opInFlightRef = useRef(false)
  const updatingRef = useRef(false)
  const scanSeqRef = useRef(0)
  const agentsCountRef = useRef(0)
  const agentsRef = useRef([])
  const selectedAgentRef = useRef(value.runtimeAgentId || '')
  const scanningRef = useRef(true)
  const inFlightModelProbesRef = useRef(new Map())
  const modelProbeSeqRef = useRef(new Map())
  const probedScanByAgentRef = useRef(new Map())
  const tRef = useRef(t)
  const setErrorRef = useRef(setError)
  tRef.current = t
  setErrorRef.current = setError
  agentsCountRef.current = agents.length
  agentsRef.current = agents
  selectedAgentRef.current = selectedAgent
  scanningRef.current = scanning

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
    }
  }, [])

  const applyAgents = useCallback((list) => {
    agentsCountRef.current = list.length
    agentsRef.current = list
    setAgents(list)
  }, [])

  const updateLoadingModel = useCallback((id, active) => {
    if (!aliveRef.current) return
    setLoadingModelIds((prev) => {
      if (active ? prev.has(id) : !prev.has(id)) return prev
      const next = new Set(prev)
      if (active) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const mergeAgentRow = useCallback((nextRow) => {
    if (!aliveRef.current || !nextRow?.id) return
    setAgents((prev) => {
      const idx = prev.findIndex((item) => item && item.id === nextRow.id)
      const next = idx === -1 ? [...prev, nextRow] : prev.map((item, i) => (i === idx ? nextRow : item))
      agentsCountRef.current = next.length
      agentsRef.current = next
      return next
    })
  }, [])

  const markAgentModelsUnavailable = useCallback((id) => {
    if (!aliveRef.current) return
    setAgents((prev) => {
      let changed = false
      const next = prev.map((item) => {
        if (!item || item.id !== id) return item
        const patch = {}
        if (item.modelsSource === 'pending') patch.modelsSource = 'unavailable'
        if (item.cliModelsSource === 'pending') patch.cliModelsSource = 'unavailable'
        if (!Object.keys(patch).length) return item
        changed = true
        return { ...item, ...patch }
      })
      if (!changed) return prev
      agentsRef.current = next
      return next
    })
  }, [])

  const probeAgentModels = useCallback((id, options = {}) => {
    if (!id) return Promise.resolve(null)
    const refresh = options.refresh === true
    const currentScanSeq = scanSeqRef.current
    if (!refresh && options.onlyIfUnprobedForScan === true && probedScanByAgentRef.current.get(id) === currentScanSeq) {
      return Promise.resolve(null)
    }
    if (!refresh) {
      const existing = inFlightModelProbesRef.current.get(id)
      if (existing) return existing
    }
    probedScanByAgentRef.current.set(id, currentScanSeq)
    const seq = (modelProbeSeqRef.current.get(id) ?? 0) + 1
    modelProbeSeqRef.current.set(id, seq)
    updateLoadingModel(id, true)
    const task = (async () => {
      try {
        const data = await api(agentModelsUrl(id, refresh))
        if (!aliveRef.current || modelProbeSeqRef.current.get(id) !== seq) return null
        if (data?.agent && data.agent.id === id) {
          mergeAgentRow(data.agent)
          return data.agent
        }
        markAgentModelsUnavailable(id)
        return null
      } catch {
        if (aliveRef.current && modelProbeSeqRef.current.get(id) === seq) {
          markAgentModelsUnavailable(id)
        }
        return null
      } finally {
        if (inFlightModelProbesRef.current.get(id) === task) {
          inFlightModelProbesRef.current.delete(id)
        }
        if (aliveRef.current && modelProbeSeqRef.current.get(id) === seq) {
          updateLoadingModel(id, false)
        }
      }
    })()
    inFlightModelProbesRef.current.set(id, task)
    return task
  }, [markAgentModelsUnavailable, mergeAgentRow, updateLoadingModel])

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
      const data = await api(agentFastScanUrl(options.refresh === true))
      if (!aliveRef.current || seq !== scanSeqRef.current) return null
      if (!Array.isArray(data?.agents)) {
        throw new Error(tRef.current('runtime.scanFailed'))
      }
      applyAgents(data.agents)
      if (Array.isArray(data.updatingIds) && !updatingRef.current) {
        const activeUpdate = data.updatingIds.find((id) => typeof id === 'string' && id) || ''
        setUpdatingId(activeUpdate)
      }
      setScanPhase('ready')
      setScanError('')
      const activeId = selectedAgentRef.current
      if (options.refresh === true && activeId) {
        const selectedRow = data.agents.find((item) => item && item.id === activeId)
        if (selectedRow?.installed === true && (selectedRow.modelsSource === 'pending' || selectedRow.cliModelsSource === 'pending')) {
          void probeAgentModels(selectedRow.id, { refresh: true })
        }
      }
      for (const row of data.agents) {
        if (shouldBackgroundProbeAgent(row) && !(options.refresh === true && row.id === activeId)) {
          void probeAgentModels(row.id, { refresh: options.refresh === true })
        }
      }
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
  }, [applyAgents, probeAgentModels])

  const refreshUpdates = useCallback(async (options = {}) => {
    try {
      const data = await api(agentUpdatesUrl(options.refresh === true))
      if (aliveRef.current && data && data.updates && typeof data.updates === 'object') {
        setUpdates(data.updates)
      }
      if (aliveRef.current && Array.isArray(data?.updatingIds) && !updatingRef.current) {
        const activeUpdate = data.updatingIds.find((id) => typeof id === 'string' && id) || ''
        setUpdatingId(activeUpdate)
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
    if (shouldRefreshAgentsOnError(error)) {
      void refreshAgents({ silent: true })
    }
  }, [refreshAgents, setError, t])

  const {
    selectedOAuth,
    manualInput,
    setManualInput,
    startingOAuth,
    submittingManual,
    copiedKind,
    startOAuth,
    submitOAuthPrompt,
    cancelOAuth,
    copyText,
    clearOAuthForAgent,
  } = useAgentOAuth({
    agents,
    selectedAgent,
    isOnboarding,
    agentModel,
    busy,
    aliveRef,
    t,
    setError,
    setNotice,
    settleAuthorized,
    showConnectionError,
  })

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
    const target = agentsRef.current.find((item) => item && item.id === id)
    const pollSingleAcp = target?.subscription?.usesLocalCli === true && target?.auth?.method !== 'file'
    while (Date.now() < deadline && aliveRef.current) {
      const seq = ++scanSeqRef.current
      try {
        if (pollSingleAcp) {
          const data = await api(agentModelsUrl(id, true))
          if (!aliveRef.current) return false
          if (data?.agent && data.agent.id === id) {
            mergeAgentRow(data.agent)
            if (data.agent.auth?.state === 'signed-in') return true
          }
        } else {
          const data = await api(agentFastScanUrl(false))
          if (!aliveRef.current) return false
          if (Array.isArray(data?.agents)) {
            if (seq === scanSeqRef.current) {
              applyAgents(data.agents)
              setScanPhase('ready')
            }
            const row = data.agents.find((item) => item && item.id === id)
            if (row && row.auth && row.auth.state === 'signed-in') return true
          }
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
    if (opInFlightRef.current || busy || importingId || !target) return
    opInFlightRef.current = true
    setImportingId(target.id)
    setAgentAction('import')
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
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.cliImportMissing'))
      }
      if (res.connected !== true) throw new Error('composer-models-unavailable')
      if (isOnboarding && typeof res.defaultModel === 'string') setAgentModel(res.defaultModel)
      await settleAuthorized(target.id)
    } catch (err) {
      if (aliveRef.current) showConnectionError(err)
    } finally {
      opInFlightRef.current = false
      if (aliveRef.current) {
        setImportingId('')
        setAgentAction('')
        setBusy(false)
      }
    }
  }

  const disconnectAgent = async (target) => {
    if (opInFlightRef.current || busy || disconnectingId || !target) return
    opInFlightRef.current = true
    setDisconnectingId(target.id)
    setAgentAction('disconnect')
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await api('/omnimux/agents/disconnect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: target.id }),
      })
      if (!aliveRef.current) return
      if (!res || res.ok !== true) {
        throw new Error((res && res.error) || t('runtime.error'))
      }
      clearOAuthForAgent(target.id)
      await refreshAgents({ refresh: true })
    } catch (err) {
      console.warn('[omnimux] disconnect failed:', err instanceof Error ? err.message : String(err))
      if (aliveRef.current) setError(formatAgentError(t, err))
    } finally {
      opInFlightRef.current = false
      if (aliveRef.current) {
        setDisconnectingId('')
        setAgentAction('')
        setBusy(false)
      }
    }
  }

  const continueWithAgent = async ({ connectComposer = false, loginOnly = false } = {}) => {
    const agent = agents.find((item) => item && item.id === selectedAgent)
    const hasSubscription = agent?.subscription?.credentialStored === true || agent?.subscription?.connected === true
    if (opInFlightRef.current || busy || !agent || (!agent.installed && !hasAgentChatSetup(agent.subscription))) return
    const requireComposer = isOnboarding || !agent.installed || connectComposer
    const needsLogin = (!requireComposer || !hasSubscription) && selectedAuth?.state === 'signed-out'
    const isLoginFlow = (loginOnly || needsLogin) && selectedAuth?.loginSupported === true
    opInFlightRef.current = true
    setAgentAction(isLoginFlow ? 'login' : 'connect')
    setBusy(true)
    setError('')
    setNotice(isLoginFlow ? '' : t('runtime.testingConnection'))
    try {
      if (isLoginFlow) {
        const login = await api('/omnimux/agents/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: agent.id }),
        })
        if (!aliveRef.current) return
        if (!login || login.ok !== true || login.launched !== true) {
          if (login?.error === 'unsupported-platform' && login.manualCommand) {
            throw new Error(t('runtime.cliManualLogin', { command: login.manualCommand }))
          }
          throw new Error(t('runtime.cliLoginFail'))
        }
        setNotice(t(login.mode === 'background' ? 'runtime.cliLoginStarted' : 'runtime.cliLoginOpened'))
        if (loginOnly) {
          const rows = await refreshAgents({ refresh: true })
          if (aliveRef.current && rows?.some((item) => item.id === agent.id && item.auth?.state === 'signed-in')) setNotice('')
          return
        }
        if (!(await waitForSignedIn(agent.id))) throw new Error(t('runtime.cliLoginTimeout'))
        if (!aliveRef.current) return
        setAgentAction('connect')
        setNotice(t('runtime.testingConnection'))
      }
      if (loginOnly) return
      const checked = await api('/omnimux/agents/select', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agent.id, checkOnly: true }),
      })
      if (!aliveRef.current) return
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
      if (!aliveRef.current) return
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
        if (!aliveRef.current) return
        setTestedId(agent.id)
        setNotice(t('runtime.agentChecked', { name: agent.name }))
      }
    } catch (err) {
      if (!aliveRef.current) return
      setTestedId('')
      setNotice('')
      showConnectionError(err)
    } finally {
      opInFlightRef.current = false
      if (aliveRef.current) {
        setAgentAction('')
        setBusy(false)
      }
    }
  }

  const updateAgent = async (event, agent) => {
    event.stopPropagation()
    if (updatingRef.current || busy || updatingId || !agent?.id) return
    updatingRef.current = true
    setUpdatingId(agent.id)
    setError('')
    setNotice('')
    let keepUpdatingState = false
    try {
      const res = await api('/omnimux/agents/update', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: agent.id }),
      })
      if (!aliveRef.current) return
      if (res && res.ok) {
        await refreshAgents({ refresh: true })
        await refreshUpdates({ refresh: true })
        if (aliveRef.current) setNotice(t('runtime.cliUpdateDone'))
      } else if (res?.error === 'update-in-progress') {
        keepUpdatingState = true
        setUpdatingId(agent.id)
      } else {
        setError(t('runtime.cliUpdateFail'))
      }
    } catch (err) {
      if (!aliveRef.current) return
      const inProgress = err?.message === 'update-in-progress'
        || err?.code === 'update-in-progress'
        || err?.status === 409
      if (inProgress) {
        keepUpdatingState = true
        setUpdatingId(agent.id)
      } else {
        console.warn('[omnimux] agent update failed:', err instanceof Error ? err.message : String(err))
        setError(t('runtime.cliUpdateFail'))
      }
    } finally {
      updatingRef.current = false
      if (aliveRef.current && !keepUpdatingState) {
        setUpdatingId('')
      }
    }
  }

  const handleModelChange = (nextModel) => {
    if (busy) return
    if (chatOnlyFooter) setChatOnlyModel(nextModel)
    else setAgentModel(nextModel)
    setTestedId('')
  }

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
  const modelsLoading = Boolean(selected && (modelSource === 'pending' || loadingModelIds.has(selected.id)))
  const agentModels = Array.isArray(selectorCatalog?.models)
    ? [...new Set(selectorCatalog.models.filter((model) => typeof model === 'string' && model.trim()))]
    : []
  const stagedModel = isOnboarding || agentModels.includes(agentModel) ? agentModel : ''
  const selectedModel = chatOnlyFooter ? chatOnlyModel : stagedModel
  const modelOptions = [
    {
      value: '',
      label: modelsLoading
        ? t('runtime.modelsLoading')
        : t(chatOnlyFooter ? 'runtime.chatModelAutomatic' : 'runtime.cliDefaultSetting'),
    },
    ...agentModels.map((model) => ({ value: model, label: model })),
  ]
  if (selectedModel && !agentModels.includes(selectedModel)) {
    modelOptions.push({
      value: selectedModel,
      label: t('runtime.retiredModelChoice', { model: selectedModel }),
      disabled: true,
    })
  }

  useEffect(() => {
    if (!selected || selected.installed !== true) return
    if (modelSource !== 'pending' && selected.cliModelsSource !== 'pending') return
    void probeAgentModels(selected.id, { onlyIfUnprobedForScan: true })
  }, [selected?.id, selected?.installed, selected?.cliModelsSource, modelSource, probeAgentModels])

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
          {busy && agentAction === 'connect' ? (
            <span className="omx-agent-status busy">{t('runtime.testingConnection')}</span>
          ) : null}
        </div>
      </div>

      <AgentScanGrid
        t={t}
        viewState={viewState}
        scanError={scanError}
        busy={busy}
        scanning={scanning}
        agents={agents}
        selectedAgent={selectedAgent}
        onScanNow={scanNow}
        onSelectAgent={(row) => {
          if (row.id !== selectedAgent) {
            setAgentModel(row.id === value.runtimeAgentId ? (value.runtimeAgentModel || '') : '')
            setChatOnlyModel('')
          }
          setSelectedAgent(row.id)
          setTestedId('')
          setError('')
          setNotice('')
        }}
      />

      {hasSelectedSection ? (
        <div className="omx-agent-model-section">
          {showModelSelector ? (
            <>
              <div className="omx-agent-model-label">
                <span>{t('runtime.modelLabel')}</span>
                <span className="omx-agent-model-target">{selected.name}</span>
                {modelsLoading ? (
                  <span className="omx-agent-source" data-source="loading" role="status">
                    {t('runtime.modelsLoading')}
                  </span>
                ) : modelSource === 'live' && !subConnected ? (
                  <span className="omx-agent-source" data-source="live">
                    {t('runtime.modelsLive')}
                  </span>
                ) : null}
              </div>
              {!modelsLoading && modelSource === 'unavailable' ? (
                <p className="omx-agent-source-hint">{t('runtime.cliModelsUnavailable')}</p>
              ) : null}
              <DropdownSelect
                id={`omx-agent-model-${selected.id}`}
                value={selectedModel}
                placeholder={modelsLoading ? t('runtime.modelsLoading') : (chatOnlyFooter ? t('runtime.cliModelUnavailable') : undefined)}
                options={modelOptions}
                disabled={busy || modelsLoading || agentModels.length === 0}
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

          <AgentOAuthBox
            t={t}
            selectedId={selected?.id}
            selectedOAuth={selectedOAuth}
            copiedKind={copiedKind}
            manualInput={manualInput}
            submittingManual={submittingManual}
            onManualInputChange={setManualInput}
            onSubmitManual={() => { void submitOAuthPrompt() }}
            onCancelOAuth={() => { void cancelOAuth() }}
            onCopyText={(text, kind) => { void copyText(text, kind) }}
          />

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
                <Button variant="secondary" disabled={busy || startingOAuth} loading={startingOAuth ? true : undefined} onClick={() => { void startOAuth(selected, subOAuthMethods[0]) }}>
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
                <Button
                  variant="ghost"
                  loading={updatingId === selected.id}
                  disabled={busy || updatingId === selected.id}
                  onClick={(event) => { void updateAgent(event, selected) }}
                >
                  {updatingId === selected.id ? t('runtime.cliUpdating') : (updateVersion ? t('runtime.cliUpdateTo', { version: updateVersion }) : t('runtime.cliUpdate'))}
                </Button>
              ) : null}
              {testedId === selected.id ? <span className="omx-status-pass">{t('runtime.programChecked')}</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}

      <AgentPanelFooter
        t={t}
        footerPlan={footerPlan}
        selected={selected}
        busy={busy}
        scanning={scanning}
        importingId={importingId}
        startingOAuth={startingOAuth}
        isOnboarding={isOnboarding}
        subAuthorized={subAuthorized}
        chatOnlyFooter={chatOnlyFooter}
        needsCliLogin={needsCliLogin}
        continueLabel={continueLabel}
        onStartOAuth={(target, method) => { void startOAuth(target, method) }}
        onImportCliAuth={(target) => { void importCliAuth(target) }}
        onContinue={(opts) => { void continueWithAgent(opts) }}
      />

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
