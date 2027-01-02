import { useEffect, useMemo, useRef, useState } from 'react'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { Badge, Button, PageHeader, Tabs } from 'dsh-ui-kit'
import { resolveInitialTabId } from 'dsh-ui-kit/tab-order'
import { AccountsMatrixTab } from './AccountsMatrixTab.jsx'
import { ActivityCenterPopover } from './ActivityCenterPopover.jsx'
import { AnalyticsTab } from './analytics/AnalyticsTab.jsx'
import { api } from './api.js'
import { AutoOpsTab } from './automation/AutoOpsTab.jsx'
import { toLocalDateKey } from './calendar-utils.js'
import { DevicesTab } from './DevicesTab.jsx'
import { DeviceScreenModal } from './DeviceScreenModal.jsx'
import { EnvSettingsDrawer } from './EnvSettingsDrawer.jsx'
import { SOCIAL_TAB_ID } from './nav-constants.js'
import { OpsPulseBar } from './OpsPulseBar.jsx'
import { PublishHubTab } from './PublishHubTab.jsx'
import { RiskGuardTab } from './RiskGuardTab.jsx'
import { injectSocialStyles } from './styles.js'
import { useSocialData } from './use-social.js'

function SettingsGearGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1" />
    </svg>
  )
}

function resolveInstallerStage(overview, t, bootstrapping) {
  const agentInst = overview?.installer?.agent
  const coreInst = overview?.installer?.core
  const bootStatus = overview?.bootstrap?.status
  if (agentInst?.status === 'downloading') {
    return { active: true, canCancel: true, label: t('downloadingAgent'), percent: agentInst.progress?.percent ?? null }
  }
  if (agentInst?.status === 'extracting') {
    return { active: true, canCancel: false, label: t('extractingAgent'), percent: 100 }
  }
  if (coreInst?.status === 'downloading') {
    return { active: true, canCancel: true, label: t('downloadingCore'), percent: coreInst.progress?.percent ?? null }
  }
  if (coreInst?.status === 'extracting') {
    return { active: true, canCancel: false, label: t('extractingCore'), percent: 100 }
  }
  if (bootStatus === 'installing_agent') {
    return { active: true, canCancel: false, label: t('preparingAgent'), percent: null }
  }
  if (bootStatus === 'installing_core') {
    return { active: true, canCancel: false, label: t('preparingCore'), percent: null }
  }
  if (bootStatus === 'starting') {
    return { active: true, canCancel: false, label: t('preparingStarting'), percent: null }
  }
  if (bootstrapping) {
    const label = !overview?.agent?.installed
      ? t('preparingAgent')
      : !overview?.core?.installed
        ? t('preparingCore')
        : t('preparingStarting')
    return { active: true, canCancel: false, label, percent: null }
  }
  return { active: false, canCancel: false, label: null, percent: null }
}

function resolveHeaderBadge(overview, t, bootstrapping, { localMatrixEnabled = true } = {}) {
  if (!overview) return <Badge variant="neutral">{t('statusWaitingInit')}</Badge>
  if (!localMatrixEnabled) {
    const ready = Boolean(overview.workspace?.officialApiAvailable && overview.workspace?.officialSignedIn)
    if (ready) {
      const label = t('statusOfficialReady')
      return (
        <Tooltip label={label} side="right" delayMs={240} portal>
          <span
            className="omnimux-social-status-dot"
            data-tone="success"
            data-icon-only="true"
            role="status"
            aria-label={label}
          >
            <span className="omnimux-social-dot" aria-hidden="true" />
          </span>
        </Tooltip>
      )
    }
    return <Badge variant="neutral">{t('statusOfficialSignIn')}</Badge>
  }
  const inst = resolveInstallerStage(overview, t, bootstrapping)
  if (inst.active) {
    return <Badge variant="info">{t('statusPreparing')}</Badge>
  }
  if (overview.sidecar?.running) {
    const runningLabel = t('statusRunning')
    return (
      <Tooltip label={runningLabel} side="right" delayMs={240} portal>
        <span
          className="omnimux-social-status-dot"
          data-tone="success"
          data-icon-only="true"
          role="status"
          aria-label={runningLabel}
        >
          <span className="omnimux-social-dot" aria-hidden="true" />
        </span>
      </Tooltip>
    )
  }
  if (overview.sidecar?.state === 'starting') return <Badge variant="info">{t('statusStarting')}</Badge>
  if (
    overview.sidecar?.state === 'error' ||
    overview.bootstrap?.status === 'error' ||
    overview.bootstrap?.status === 'needs_authorization'
  ) {
    return <Badge variant="error">{t('statusError')}</Badge>
  }
  if (!overview.agent?.installed || !overview.core?.installed) {
    return <Badge variant="warning">{t('statusNeedsSetup')}</Badge>
  }
  return <Badge variant="neutral">{t('statusStopped')}</Badge>
}

const SOCIAL_TAB_ORDER_STORAGE_KEY = 'omnimux-social:tab-order'
const SOCIAL_PRIMARY_TAB_IDS = ['publish', 'analytics', 'accounts', 'automation']

export function SocialStage({ t, visible = true, tab, scope }) {
  useEffect(() => {
    injectSocialStyles()
  }, [])

  const analyticsRequestId = tab?.meta?.pageId === 'analytics' ? tab.meta.socialPageRequestId : undefined
  const [activeTab, setActiveTab] = useState(() =>
    analyticsRequestId ? 'analytics' : resolveInitialTabId(SOCIAL_TAB_ORDER_STORAGE_KEY, SOCIAL_PRIMARY_TAB_IDS, 'publish'),
  )
  const [accountsSubTab, setAccountsSubTab] = useState('all')
  const [envDrawerOpen, setEnvDrawerOpen] = useState(false)
  const [wsSettingsOpen, setWsSettingsOpen] = useState(false)
  const wsSettingsAnchorRef = useRef(null)
  const [publishSubTabRequest, setPublishSubTabRequest] = useState(null)
  const [surgingCount, setSurgingCount] = useState(0)
  const [everOpened, setEverOpened] = useState(visible)
  const [publishMounted, setPublishMounted] = useState(() => activeTab === 'publish')
  const [deviceScreenState, setDeviceScreenState] = useState(null)

  if (activeTab === 'publish' && !publishMounted) {
    setPublishMounted(true)
  }
  const [focusedDeviceId, setFocusedDeviceId] = useState(null)
  const [focusedAccountId, setFocusedAccountId] = useState(null)
  const [pendingAddAccountDevice, setPendingAddAccountDevice] = useState(null)

  const tabInstanceId = tab?.id
  useEffect(() => {
    if (!analyticsRequestId) return
    setActiveTab('analytics')
    // The native tab outlives its body. Consume only this request so a remount cannot replay it.
    const workbench = window.__omnimuxWorkbench
    if (tabInstanceId && workbench?.getTabOverlay?.(tabInstanceId)?.meta?.socialPageRequestId === analyticsRequestId) {
      workbench.updateTab(tabInstanceId, { meta: { socialPageRequestId: null } })
    }
  }, [analyticsRequestId, tabInstanceId])

  const sessionId = scope?.sessionId
  useEffect(() => {
    const workbench = window.__omnimuxWorkbench
    if (!visible || !tabInstanceId || !workbench?.registerContextContributor) return undefined
    const unregister = workbench.registerContextContributor(SOCIAL_TAB_ID, () => {
      const surface = workbench.getActiveSurface?.()
      if (surface?.instanceId !== tabInstanceId || (sessionId && surface.sessionId !== sessionId)) return null
      return { view: { pageId: activeTab } }
    }, { merge: true })
    workbench.notifyNativeTabStateChange?.()
    return unregister
  }, [activeTab, sessionId, tabInstanceId, visible])

  useEffect(() => {
    if (visible) setEverOpened(true)
    else {
      setDeviceScreenState(null)
      setEnvDrawerOpen(false)
      setWsSettingsOpen(false)
    }
  }, [visible])

  const {
    overview,
    updateWorkspaceSettings,
    accounts,
    groups,
    publishRecords,
    riskOverview,
    profiles,
    proxies,
    blocklists,
    extensions,
    devices,
    deviceGroups,
    deviceToolchain,
    progressTasks,
    progressTransport,
    clearCompletedProgressTasks,
    loading,
    overviewLoading,
    overviewError,
    overviewErrorKind,
    pollError,
    autoStartError,
    bootstrapping,
    startingSidecar,
    toast,
    notify,
    reloadAll,
    triggerAutoSetup,
    startSidecar,
    cancelSetup,
  } = useSocialData({ visible, t, loadOfficialAccounts: activeTab === 'accounts' })

  useEffect(() => {
    if (!wsSettingsOpen || !visible || typeof document === 'undefined') return undefined
    const handlePointerDown = (event) => {
      if (wsSettingsAnchorRef.current && !wsSettingsAnchorRef.current.contains(event.target)) {
        setWsSettingsOpen(false)
      }
    }
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') setWsSettingsOpen(false)
    }
    document.addEventListener('mousedown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('mousedown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [wsSettingsOpen, visible])

  const localMatrixEnabled = overview?.workspace ? overview.workspace.localMatrixEnabled === true : true
  const visibleAccounts = useMemo(
    () => (localMatrixEnabled ? accounts : (accounts || []).filter((a) => a?.runtimeKind === 'official_api')),
    [accounts, localMatrixEnabled],
  )
  const visiblePublishRecords = useMemo(
    () => (localMatrixEnabled
      ? publishRecords
      : (publishRecords || []).filter((r) => r?.runtimeKind === 'official_api' || (r?.tasks || []).some((tk) => tk?.runtimeKind === 'official_api'))),
    [publishRecords, localMatrixEnabled],
  )

  useEffect(() => {
    if (!localMatrixEnabled && activeTab === 'automation') {
      setActiveTab('publish')
    }
    if (!localMatrixEnabled && accountsSubTab !== 'all') {
      setAccountsSubTab('all')
    }
  }, [localMatrixEnabled, activeTab, accountsSubTab])

  const riskAlertCount = localMatrixEnabled
    ? Number(riskOverview?.summary?.restricted || 0) + Number(riskOverview?.summary?.openBreakers || 0)
    : 0

  const todayScheduledCount = useMemo(() => {
    const todayKey = toLocalDateKey(new Date())
    let count = 0
    for (const rec of visiblePublishRecords || []) {
      for (const task of rec?.tasks || []) {
        if (task?.status !== 'scheduled') continue
        const raw = task.effectiveRunAt || task.scheduledAt
        if (raw && toLocalDateKey(raw) === todayKey) count += 1
      }
    }
    return count
  }, [visiblePublishRecords])

  const attentionAccountCount = useMemo(() => {
    const flagged = new Set()
    for (const acc of visibleAccounts || []) {
      if (acc?.status === 'archived') continue
      if (acc?.loginState === 'expired' || acc?.loginState === 'needs_login' || acc?.loginState === 'suspended') {
        flagged.add(acc.id)
      }
    }
    for (const rec of visiblePublishRecords || []) {
      for (const task of rec?.tasks || []) {
        if (task?.status === 'needs_human_auth' || task?.status === 'uncertain') {
          flagged.add(task.accountId || task.id)
        }
      }
    }
    return flagged.size
  }, [visibleAccounts, visiblePublishRecords])

  const tabItems = localMatrixEnabled
    ? [
        { id: 'publish', label: t('tabPublish') },
        { id: 'analytics', label: t('tabAnalytics') },
        { id: 'accounts', label: t('tabAccounts'), badge: riskAlertCount || undefined },
        { id: 'automation', label: t('tabAutomation') },
      ]
    : [
        { id: 'publish', label: t('ttTitleNavPublish') },
        { id: 'accounts', label: t('ttTitleNavAccounts') },
        { id: 'analytics', label: t('ttTitleNavAnalytics') },
      ]

  const accountsSubItems = localMatrixEnabled
    ? [
        { id: 'all', label: t('accountsSubAll') },
        { id: 'devices', label: t('accountsSubDevices') },
        { id: 'risk', label: t('accountsSubRisk'), badge: riskAlertCount || undefined },
      ]
    : [{ id: 'all', label: t('accountsSubAll') }]

  const missingAgent = Boolean(localMatrixEnabled && overview?.agent && !overview.agent.installed)
  const missingCore = Boolean(localMatrixEnabled && overview?.core && overview.agent?.installed && !overview.core.installed)
  const instStage = localMatrixEnabled
    ? resolveInstallerStage(overview, t, bootstrapping)
    : { active: false, canCancel: false, label: null, percent: null }
  const unsupportedMissing = Boolean(localMatrixEnabled && overview && !overview.platform?.prebuiltSupported && overview.agent && !overview.agent.installed)
  const isDeviceView = activeTab === 'accounts' && accountsSubTab === 'devices'
  const isBrowserSetupSuppressed = !localMatrixEnabled || envDrawerOpen || isDeviceView || activeTab === 'automation'
  const setupBannerText = !localMatrixEnabled || !overview || instStage.active || isDeviceView
    ? null
    : unsupportedMissing
      ? overview.platform.unsupportedGuidance
      : overview.bootstrap?.error
        ? overview.bootstrap.error
        : missingAgent && !isBrowserSetupSuppressed
          ? t('setupReadyHint')
          : missingCore && !isBrowserSetupSuppressed
            ? t('setupNeedCoreHint')
            : null
  const runtimeErrorDetail =
    (localMatrixEnabled && !overview?.sidecar?.running && typeof overview?.sidecar?.lastError === 'string' && overview.sidecar.lastError.trim()) ||
    (localMatrixEnabled && typeof overview?.core?.problem === 'string' && overview.core.problem.trim()) ||
    (localMatrixEnabled && typeof overview?.agent?.problem === 'string' && overview.agent.problem.trim()) ||
    null
  const showSidecarStoppedBanner = Boolean(
    localMatrixEnabled &&
    !isDeviceView &&
    !envDrawerOpen &&
    !overviewError &&
    !overviewLoading &&
    !instStage.active &&
    !setupBannerText &&
    overview?.sidecar &&
    !overview.sidecar.running &&
    !missingAgent &&
    !missingCore,
  )

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-social-stage"
      data-visible={visible ? 'true' : 'false'}
      style={everOpened && !visible ? { display: 'none' } : undefined}
    >
      <div className="omnimux-social-stage-body omx-stage-scroll">
        <PageHeader
          className="omnimux-social-header"
          title={t('title')}
          badge={resolveHeaderBadge(overview, t, bootstrapping, { localMatrixEnabled })}
          actions={
            <div className="omnimux-social-header-actions">
              <ActivityCenterPopover
                tasks={progressTasks}
                transport={progressTransport}
                onClearCompleted={clearCompletedProgressTasks}
                onCancelTask={async (task) => {
                  try {
                    if (task.kind === 'publish' && task.recordId) {
                      await api.cancelPublishTask(task.recordId, task.taskId ? { taskId: task.taskId } : {})
                    } else if (task.kind === 'analytics') {
                      await api.cancelAnalyticsSync(task.taskId || task.id)
                    } else if (task.kind === 'device_batch') {
                      await api.cancelDeviceBatch(task.id)
                    }
                    await reloadAll({ silent: true })
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t('errorOperation'), true)
                  }
                }}
                onRetryTask={async (task) => {
                  try {
                    if (task.kind === 'publish' && task.recordId) {
                      await api.retryPublishTask(task.recordId, task.taskId ? { taskId: task.taskId, confirm: true } : { confirm: true })
                      await reloadAll({ silent: true })
                    }
                  } catch (err) {
                    notify(err instanceof Error ? err.message : t('errorOperation'), true)
                  }
                }}
                visible={visible}
                t={t}
              />
              {localMatrixEnabled && (
                <Button
                  variant="tonal"
                  size="sm"
                  data-open-env-settings="true"
                  aria-expanded={envDrawerOpen}
                  onClick={() => setEnvDrawerOpen(true)}
                >
                  {t('envSettingsBtn')}
                </Button>
              )}
              <div className="omnimux-social-ws-anchor" ref={wsSettingsAnchorRef}>
                <Button
                  variant="ghost"
                  size="sm"
                  leadingIcon={<SettingsGearGlyph />}
                  data-workspace-settings-trigger="true"
                  aria-label={t('wsSettingsTitle')}
                  aria-expanded={Boolean(visible && wsSettingsOpen)}
                  aria-haspopup="dialog"
                  onClick={() => setWsSettingsOpen((prev) => !prev)}
                />
                {Boolean(visible && wsSettingsOpen) && (
                  <div
                    className="omnimux-social-ws-popover"
                    role="dialog"
                    aria-label={t('wsSettingsTitle')}
                    data-workspace-settings-popover="true"
                  >
                    <span className="omnimux-social-ws-popover-title">{t('wsSettingsTitle')}</span>
                    <div className="omnimux-social-ws-row">
                      <div className="omnimux-social-ws-copy">
                        <span className="omnimux-social-field-label">{t('wsLocalMatrixLabel')}</span>
                        <span className="omnimux-social-subline">{t('wsLocalMatrixDesc')}</span>
                      </div>
                      <button /* exempt-ui01: 工作区本地矩阵模式切换开关 (role=switch) */
                        type="button"
                        role="switch"
                        aria-checked={localMatrixEnabled}
                        aria-label={t('wsLocalMatrixLabel')}
                        data-toggle-local-matrix="true"
                        className="omnimux-social-switch"
                        onClick={() => {
                          void updateWorkspaceSettings({ localMatrixEnabled: !localMatrixEnabled })
                        }}
                      >
                        <span className="omnimux-social-switch-thumb" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          }
        />

        <div className="omnimux-social-tabs-wrap omx-stage-sticky">
          <Tabs
            items={tabItems}
            activeId={activeTab}
            onChange={setActiveTab}
            reorderable
            orderStorageKey={SOCIAL_TAB_ORDER_STORAGE_KEY}
          />
        </div>

        <div className="omnimux-social-content" data-active-tab={activeTab}>
          {localMatrixEnabled && (
            <OpsPulseBar
              todayScheduledCount={todayScheduledCount}
              attentionAccountCount={attentionAccountCount}
              riskAlertCount={riskAlertCount}
              surgingCount={surgingCount}
              onClickSchedule={() => {
                setActiveTab('publish')
                setPublishSubTabRequest({ tab: 'calendar', nonce: Date.now() })
              }}
              onClickAttention={() => {
                setActiveTab('accounts')
                setAccountsSubTab('all')
              }}
              onClickRisk={() => {
                setActiveTab('accounts')
                setAccountsSubTab('risk')
              }}
              onClickSurging={() => {
                setActiveTab('analytics')
              }}
              t={t}
            />
          )}

          {overviewError && (
            <div className="omnimux-social-banner" data-tone="error" role="alert">
              <div className="omnimux-social-banner-copy">
                <span className="omnimux-social-banner-title">
                  {overviewErrorKind === 'server' ? t('serviceRequestErrorTitle') : t('serviceOfflineTitle')}
                </span>
                <span className="omnimux-social-banner-desc">
                  {overviewErrorKind === 'server'
                    ? t('serviceRequestErrorDesc').replace('{reason}', overviewError)
                    : t('serviceOfflineDesc')}
                </span>
                {overviewErrorKind !== 'server' && overviewError && (
                  <span className="omnimux-social-banner-desc">
                    {t('serviceOfflineDetail').replace('{reason}', overviewError)}
                  </span>
                )}
              </div>
              <Button variant="secondary" size="sm" loading={loading} onClick={() => void reloadAll()}>
                {overviewErrorKind === 'server' ? t('retryAction') : t('overviewRetry')}
              </Button>
            </div>
          )}

          {!overviewError && overviewLoading && (
            <div className="omnimux-social-banner" role="status">
              <div className="omnimux-social-banner-copy">
                <span className="omnimux-social-banner-title">{t('overviewLoadingTitle')}</span>
              </div>
            </div>
          )}

          {!overviewError && pollError && (
            <div className="omnimux-social-banner" data-tone="warn" role="status">
              <div className="omnimux-social-banner-copy">
                <span className="omnimux-social-banner-title">
                  {t('pollErrorBanner').replace('{reason}', pollError)}
                </span>
              </div>
              <Button variant="secondary" size="sm" loading={loading} onClick={() => void reloadAll()}>
                {t('refresh')}
              </Button>
            </div>
          )}

          {!overviewError && instStage.active && !envDrawerOpen && !isDeviceView && (
            <div className="omnimux-social-notice" data-tone="info" role="status">
              <div className="omnimux-social-notice-col">
                <span>
                  {typeof instStage.percent === 'number'
                    ? `${instStage.label} ${instStage.percent}%`
                    : instStage.label}
                </span>
                <div className="omnimux-social-progress-track">
                  <div
                    className="omnimux-social-progress-fill"
                    style={{ '--social-progress': (instStage.percent ?? 15) / 100 }}
                  />
                </div>
              </div>
              {instStage.canCancel && (
                <Button variant="outline" size="sm" onClick={() => void cancelSetup()}>
                  {t('cancelDownload')}
                </Button>
              )}
            </div>
          )}

          {!overviewError && !instStage.active && setupBannerText && (
            <div className="omnimux-social-notice" data-tone={overview?.bootstrap?.error || runtimeErrorDetail ? 'error' : undefined} role={overview?.bootstrap?.error || runtimeErrorDetail ? 'alert' : 'status'}>
              <div className="omnimux-social-notice-col">
                <span>{setupBannerText}</span>
                {!overview?.bootstrap?.error && runtimeErrorDetail && (
                  <span data-stage-runtime-error="true">{runtimeErrorDetail}</span>
                )}
              </div>
              <div className="omnimux-social-row">
                {!unsupportedMissing && (missingAgent || missingCore) && overview?.platform?.prebuiltSupported && (
                  <Button variant="primary" size="sm" loading={bootstrapping} onClick={() => void triggerAutoSetup()}>
                    {t('setupOneClick')}
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={() => setEnvDrawerOpen(true)}>
                  {t('goEnv')}
                </Button>
              </div>
            </div>
          )}

          {showSidecarStoppedBanner && (
            <div className="omnimux-social-banner" data-tone="warn" role="status">
              <div className="omnimux-social-banner-copy">
                <span className="omnimux-social-banner-title">{t('sidecarStoppedBannerTitle')}</span>
                <span className="omnimux-social-banner-desc">{t('sidecarStoppedBannerDesc')}</span>
                {(autoStartError || runtimeErrorDetail) && (
                  <span className="omnimux-social-field-error" data-stage-runtime-error="true">
                    {autoStartError || runtimeErrorDetail}
                  </span>
                )}
              </div>
              <div className="omnimux-social-row">
                <Button variant="primary" size="sm" loading={startingSidecar} onClick={() => void startSidecar()}>
                  {t('startSidecar')}
                </Button>
                <Button variant="secondary" size="sm" onClick={() => setEnvDrawerOpen(true)}>
                  {t('goEnv')}
                </Button>
              </div>
            </div>
          )}

          {publishMounted && (
            <div className="omnimux-social-tab-panel" data-active={activeTab === 'publish' ? 'true' : 'false'}>
              <PublishHubTab
                accounts={visibleAccounts}
                publishRecords={visiblePublishRecords}
                devices={devices}
                localMatrixEnabled={localMatrixEnabled}
                officialSignedIn={Boolean(overview?.workspace?.officialSignedIn)}
                onOpenDeviceScreen={setDeviceScreenState}
                active={activeTab === 'publish' && visible}
                stageVisible={visible}
                subTabRequest={publishSubTabRequest}
                onSubTabRequestHandled={() => setPublishSubTabRequest(null)}
                onAnalyticsSummaryChange={(summary) => {
                  if (typeof summary?.surgingCount === 'number') setSurgingCount(summary.surgingCount)
                }}
                onOpenAccounts={() => {
                  setActiveTab('accounts')
                  setAccountsSubTab('all')
                }}
                t={t}
                notify={notify}
                reloadAll={reloadAll}
              />
            </div>
          )}

          {activeTab === 'analytics' && (
            <AnalyticsTab
              accounts={visibleAccounts}
              progressTasks={progressTasks}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
              onOpenAccounts={() => {
                setActiveTab('accounts')
                setAccountsSubTab('all')
              }}
            />
          )}

          {activeTab === 'accounts' && (
            <div className="omnimux-social-accounts-space" data-accounts-space="true" data-accounts-subtab={accountsSubTab}>
              {localMatrixEnabled && (
                <div className="omnimux-social-accounts-subnav">
                  <Tabs
                    variant="pill"
                    size="sm"
                    aria-label={t('tabAccounts')}
                    items={accountsSubItems}
                    activeId={accountsSubTab}
                    onChange={setAccountsSubTab}
                  />
                </div>
              )}

              {accountsSubTab === 'all' && (
                <AccountsMatrixTab
                  overview={overview}
                  accounts={visibleAccounts}
                  groups={groups}
                  proxies={proxies}
                  devices={devices}
                  deviceToolchain={deviceToolchain}
                  localMatrixEnabled={localMatrixEnabled}
                  officialSignedIn={Boolean(overview?.workspace?.officialSignedIn)}
                  onOpenDeviceScreen={setDeviceScreenState}
                  focusedAccountId={focusedAccountId}
                  onClearFocusedAccount={() => setFocusedAccountId(null)}
                  pendingAddAccountDevice={pendingAddAccountDevice}
                  onClearPendingAddAccountDevice={() => setPendingAddAccountDevice(null)}
                  onNavigateDevice={(deviceId) => {
                    setFocusedDeviceId(deviceId)
                    setAccountsSubTab('devices')
                  }}
                  overviewLoading={overviewLoading}
                  overviewError={overviewError}
                  pollError={pollError}
                  onRetry={reloadAll}
                  stageVisible={visible}
                  t={t}
                  notify={notify}
                  reloadAll={reloadAll}
                />
              )}

              {accountsSubTab === 'devices' && (
                <DevicesTab
                  devices={devices}
                  deviceGroups={deviceGroups}
                  deviceToolchain={deviceToolchain}
                  accounts={accounts}
                  progressTasks={progressTasks}
                  loading={overviewLoading}
                  overviewError={overviewError}
                  stageVisible={visible}
                  screenOpen={Boolean(deviceScreenState)}
                  focusedDeviceId={focusedDeviceId}
                  onClearFocusedDevice={() => setFocusedDeviceId(null)}
                  onOpenDeviceScreen={(devOrState) =>
                    setDeviceScreenState(devOrState?.device ? devOrState : { device: devOrState })
                  }
                  onNavigateAccount={(accountId) => {
                    setFocusedAccountId(accountId)
                    setAccountsSubTab('all')
                  }}
                  onAddAccountForDevice={(deviceId) => {
                    setPendingAddAccountDevice(deviceId)
                    setAccountsSubTab('all')
                  }}
                  onReload={reloadAll}
                  onNotify={notify}
                  t={t}
                />
              )}

              {accountsSubTab === 'risk' && (
                <RiskGuardTab
                  riskOverview={riskOverview}
                  profiles={profiles}
                  stageVisible={visible}
                  t={t}
                  notify={notify}
                  reloadAll={reloadAll}
                />
              )}
            </div>
          )}

          {localMatrixEnabled && activeTab === 'automation' && (
            <AutoOpsTab
              accounts={accounts}
              devices={devices}
              profiles={profiles}
              riskOverview={riskOverview}
              progressTasks={progressTasks}
              onOpenDeviceScreen={setDeviceScreenState}
              onOpenAccounts={() => {
                setActiveTab('accounts')
                setAccountsSubTab('all')
              }}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}
        </div>
      </div>

      {toast && (
        <div
          className="omnimux-social-toast"
          role="status"
          data-error={toast.isError ? 'true' : 'false'}
        >
          {toast.message}
        </div>
      )}

      <EnvSettingsDrawer
        open={envDrawerOpen}
        onClose={() => setEnvDrawerOpen(false)}
        overview={overview}
        overviewLoading={overviewLoading}
        overviewError={overviewError}
        pollError={pollError}
        onRetry={reloadAll}
        stageVisible={visible}
        profiles={profiles}
        proxies={proxies}
        blocklists={blocklists}
        extensions={extensions}
        accounts={accounts}
        bootstrapping={bootstrapping}
        onAutoSetup={triggerAutoSetup}
        onCancelSetup={cancelSetup}
        t={t}
        notify={notify}
        reloadAll={reloadAll}
      />

      <DeviceScreenModal
        open={Boolean(deviceScreenState)}
        onClose={() => setDeviceScreenState(null)}
        device={
          deviceScreenState?.device
            ? (devices.find((d) => d.id === deviceScreenState.device.id) || deviceScreenState.device)
            : null
        }
        account={deviceScreenState?.account || null}
        accounts={accounts}
        loginSession={deviceScreenState?.loginSession || null}
        loginConfirming={Boolean(deviceScreenState?.loginConfirming)}
        onConfirmLogin={deviceScreenState?.onConfirmLogin}
        onCancelLogin={deviceScreenState?.onCancelLogin}
        publishContext={deviceScreenState?.publishContext || null}
        onConfirmPublish={deviceScreenState?.onConfirmPublish}
        onDeviceUpdated={reloadAll}
        onNotify={notify}
        t={t}
      />
    </div>
  )
}
