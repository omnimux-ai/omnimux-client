import { useEffect, useState } from 'react'
import { Badge, Button, PageHeader, Tabs } from 'dsh-ui-kit'
import { AccountsMatrixTab } from './AccountsMatrixTab.jsx'
import { ActivityCenterPopover } from './ActivityCenterPopover.jsx'
import { AnalyticsTab } from './analytics/AnalyticsTab.jsx'
import { AutoOpsTab } from './automation/AutoOpsTab.jsx'
import { DevicesTab } from './DevicesTab.jsx'
import { DeviceScreenModal } from './DeviceScreenModal.jsx'
import { PublishHubTab } from './PublishHubTab.jsx'
import { RiskGuardTab } from './RiskGuardTab.jsx'
import { RuntimeEnvTab } from './RuntimeEnvTab.jsx'
import { api } from './api.js'
import { injectSocialStyles } from './styles.js'
import { useSocialData } from './use-social.js'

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

function resolveHeaderBadge(overview, t, bootstrapping) {
  if (!overview) return <Badge variant="neutral">{t('statusWaitingInit')}</Badge>
  const inst = resolveInstallerStage(overview, t, bootstrapping)
  if (inst.active) {
    return <Badge variant="info">{t('statusPreparing')}</Badge>
  }
  if (overview.sidecar?.running) {
    return (
      <span className="omnimux-social-status-dot" data-tone="success">
        <span className="omnimux-social-dot" aria-hidden="true" />
        <span>{t('statusRunning')}</span>
      </span>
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

export function SocialStage({ t, visible = true }) {
  useEffect(() => {
    injectSocialStyles()
  }, [])

  const [activeTab, setActiveTab] = useState('accounts')
  const [everOpened, setEverOpened] = useState(visible)
  const [publishMounted, setPublishMounted] = useState(false)
  const [deviceScreenState, setDeviceScreenState] = useState(null)

  if (activeTab === 'publish' && !publishMounted) {
    setPublishMounted(true)
  }
  const [focusedDeviceId, setFocusedDeviceId] = useState(null)
  const [focusedAccountId, setFocusedAccountId] = useState(null)
  const [pendingAddAccountDevice, setPendingAddAccountDevice] = useState(null)

  useEffect(() => {
    if (visible) setEverOpened(true)
    else setDeviceScreenState(null)
  }, [visible])

  const {
    overview,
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
  } = useSocialData({ visible, t })

  const riskAlertCount = Number(riskOverview?.summary?.restricted || 0) + Number(riskOverview?.summary?.openBreakers || 0)
  const tabItems = [
    { id: 'accounts', label: t('tabAccounts') },
    { id: 'devices', label: t('tabDevices') },
    { id: 'publish', label: t('tabPublish') },
    { id: 'automation', label: t('tabAutomation') },
    { id: 'analytics', label: t('tabAnalytics') },
    { id: 'risk', label: t('tabRisk'), badge: riskAlertCount || undefined },
    { id: 'runtime', label: t('tabEnv') },
  ]

  const missingAgent = Boolean(overview?.agent && !overview.agent.installed)
  const missingCore = Boolean(overview?.core && overview.agent?.installed && !overview.core.installed)
  const instStage = resolveInstallerStage(overview, t, bootstrapping)
  const unsupportedMissing = Boolean(overview && !overview.platform?.prebuiltSupported && overview.agent && !overview.agent.installed)
  const isDeviceTab = activeTab === 'devices'
  const isBrowserSetupSuppressed = activeTab === 'runtime' || isDeviceTab || activeTab === 'automation'
  const setupBannerText = !overview || instStage.active || isDeviceTab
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
    (!overview?.sidecar?.running && typeof overview?.sidecar?.lastError === 'string' && overview.sidecar.lastError.trim()) ||
    (typeof overview?.core?.problem === 'string' && overview.core.problem.trim()) ||
    (typeof overview?.agent?.problem === 'string' && overview.agent.problem.trim()) ||
    null
  const showSidecarStoppedBanner = Boolean(
    !isDeviceTab &&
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
          title={t('title')}
          badge={resolveHeaderBadge(overview, t, bootstrapping)}
          actions={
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
                    await api.retryPublishTask(task.recordId, task.taskId ? { taskId: task.taskId } : {})
                    await reloadAll({ silent: true })
                  }
                } catch (err) {
                  notify(err instanceof Error ? err.message : t('errorOperation'), true)
                }
              }}
              visible={visible}
              t={t}
            />
          }
        />

        <div className="omnimux-social-tabs-wrap omx-stage-sticky">
          <Tabs items={tabItems} activeId={activeTab} onChange={setActiveTab} />
        </div>

        <div className="omnimux-social-content" data-active-tab={activeTab}>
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

          {!overviewError && instStage.active && activeTab !== 'runtime' && activeTab !== 'devices' && (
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
                {!unsupportedMissing && (missingAgent || missingCore) && overview?.platform?.prebuiltSupported && activeTab !== 'runtime' && (
                  <Button variant="primary" size="sm" loading={bootstrapping} onClick={() => void triggerAutoSetup()}>
                    {t('setupOneClick')}
                  </Button>
                )}
                {activeTab !== 'runtime' && (
                  <Button variant="secondary" size="sm" onClick={() => setActiveTab('runtime')}>
                    {t('goEnv')}
                  </Button>
                )}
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
                {activeTab !== 'runtime' && (
                  <Button variant="secondary" size="sm" onClick={() => setActiveTab('runtime')}>
                    {t('goEnv')}
                  </Button>
                )}
              </div>
            </div>
          )}

          {activeTab === 'accounts' && (
            <AccountsMatrixTab
              overview={overview}
              accounts={accounts}
              groups={groups}
              proxies={proxies}
              devices={devices}
              deviceToolchain={deviceToolchain}
              onOpenDeviceScreen={setDeviceScreenState}
              focusedAccountId={focusedAccountId}
              onClearFocusedAccount={() => setFocusedAccountId(null)}
              pendingAddAccountDevice={pendingAddAccountDevice}
              onClearPendingAddAccountDevice={() => setPendingAddAccountDevice(null)}
              onNavigateDevice={(deviceId) => {
                setFocusedDeviceId(deviceId)
                setActiveTab('devices')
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

          {activeTab === 'devices' && (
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
                setActiveTab('accounts')
              }}
              onAddAccountForDevice={(deviceId) => {
                setPendingAddAccountDevice(deviceId)
                setActiveTab('accounts')
              }}
              onReload={reloadAll}
              onNotify={notify}
              t={t}
            />
          )}

          {publishMounted && (
            <div className="omnimux-social-tab-panel" data-active={activeTab === 'publish' ? 'true' : 'false'}>
              <PublishHubTab
                accounts={accounts}
                publishRecords={publishRecords}
                devices={devices}
                onOpenDeviceScreen={setDeviceScreenState}
                active={activeTab === 'publish' && visible}
                stageVisible={visible}
                onOpenAccounts={() => setActiveTab('accounts')}
                t={t}
                notify={notify}
                reloadAll={reloadAll}
              />
            </div>
          )}

          {activeTab === 'automation' && (
            <AutoOpsTab
              accounts={accounts}
              devices={devices}
              progressTasks={progressTasks}
              onOpenDeviceScreen={setDeviceScreenState}
              onOpenAccounts={() => setActiveTab('accounts')}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsTab
              accounts={accounts}
              progressTasks={progressTasks}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
              onOpenAccounts={() => setActiveTab('accounts')}
            />
          )}

          {activeTab === 'risk' && (
            <RiskGuardTab
              riskOverview={riskOverview}
              profiles={profiles}
              stageVisible={visible}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}

          {activeTab === 'runtime' && (
            <RuntimeEnvTab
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
