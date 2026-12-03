import { useEffect, useState } from 'react'
import { Badge, Button, PageHeader, Tabs } from 'dsh-ui-kit'
import { AccountsMatrixTab } from './AccountsMatrixTab.jsx'
import { AnalyticsTab } from './analytics/AnalyticsTab.jsx'
import { PublishHubTab } from './PublishHubTab.jsx'
import { RiskGuardTab } from './RiskGuardTab.jsx'
import { RuntimeEnvTab } from './RuntimeEnvTab.jsx'
import { SOCIAL_TAB_ID } from './sidebar-entry.js'
import { injectSocialStyles } from './styles.js'
import { useSocialData } from './use-social.js'

function resolveHeaderBadge(overview, t) {
  if (!overview) return <Badge variant="neutral">{t('statusWaitingInit')}</Badge>
  if (overview.sidecar?.running) return <Badge variant="success">{t('statusRunning')}</Badge>
  if (overview.sidecar?.state === 'starting') return <Badge variant="info">{t('statusStarting')}</Badge>
  if (overview.sidecar?.state === 'error') return <Badge variant="error">{t('statusError')}</Badge>
  if (overview.platform && !overview.platform.prebuiltSupported && !overview.agent?.installed) {
    return <Badge variant="warning">{t('statusNeedsSetup')}</Badge>
  }
  return <Badge variant="neutral">{t('statusStopped')}</Badge>
}

export function SocialStage({ t, stage, store, visible = true }) {
  useEffect(() => {
    injectSocialStyles()
  }, [])

  useEffect(() => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!wb || typeof wb.attachStore !== 'function' || !store) return undefined
    wb.attachStore(store)
    return () => {
      wb.detachStore?.(store)
    }
  }, [store])

  const [activeTab, setActiveTab] = useState('accounts')
  const [everOpened, setEverOpened] = useState(visible)

  useEffect(() => {
    if (visible) setEverOpened(true)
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
    loading,
    loadError,
    toast,
    notify,
    reloadAll,
  } = useSocialData({ visible, t })

  const handleClose = () => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (wb && typeof wb.closeTab === 'function') wb.closeTab(SOCIAL_TAB_ID)
    else stage?.set?.(false)
  }

  const riskAlertCount = Number(riskOverview?.summary?.restricted || 0) + Number(riskOverview?.summary?.openBreakers || 0)
  const tabItems = [
    { id: 'accounts', label: t('tabAccounts'), badge: accounts.length || undefined },
    { id: 'publish', label: t('tabPublish'), badge: publishRecords.length || undefined },
    { id: 'analytics', label: t('tabAnalytics') },
    { id: 'risk', label: t('tabRisk'), badge: riskAlertCount || undefined },
    { id: 'runtime', label: t('tabEnv') },
  ]

  const missingAgent = Boolean(overview && !overview.agent?.installed)
  const missingCore = Boolean(overview && overview.agent?.installed && !overview.core?.installed)
  const setupBannerText = !overview
    ? null
    : !overview.platform?.prebuiltSupported && !overview.agent?.installed
      ? overview.platform.unsupportedGuidance
      : missingAgent
        ? t('setupMissingAgent')
        : missingCore && activeTab !== 'runtime'
          ? t('setupMissingCore')
          : null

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
          badge={resolveHeaderBadge(overview, t)}
          onRefresh={() => reloadAll()}
          refreshing={loading}
          refreshTitle={t('refresh')}
          onClose={handleClose}
          closeTitle={t('close')}
        />

        <div className="omnimux-social-tabs-wrap omx-stage-sticky">
          <Tabs items={tabItems} activeId={activeTab} onChange={setActiveTab} />
        </div>

        <div className="omnimux-social-content">
          {loadError && (
            <div className="omnimux-social-notice" data-tone="error" role="alert">
              <span>{loadError}</span>
              <Button variant="secondary" size="sm" onClick={() => reloadAll()}>
                {t('refresh')}
              </Button>
            </div>
          )}

          {!loadError && setupBannerText && (
            <div className="omnimux-social-notice" role="status">
              <div className="omnimux-social-notice-col">
                <span>{setupBannerText}</span>
              </div>
              {activeTab !== 'runtime' && (
                <Button variant="secondary" size="sm" onClick={() => setActiveTab('runtime')}>
                  {t('goEnv')}
                </Button>
              )}
            </div>
          )}

          {activeTab === 'accounts' && (
            <AccountsMatrixTab
              overview={overview}
              accounts={accounts}
              groups={groups}
              profiles={profiles}
              proxies={proxies}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}

          {activeTab === 'publish' && (
            <PublishHubTab
              accounts={accounts}
              publishRecords={publishRecords}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}

          {activeTab === 'analytics' && (
            <AnalyticsTab
              accounts={accounts}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
              onOpenAccounts={() => setActiveTab('accounts')}
            />
          )}

          {activeTab === 'risk' && (
            <RiskGuardTab
              riskOverview={riskOverview}
              t={t}
              notify={notify}
              reloadAll={reloadAll}
            />
          )}

          {activeTab === 'runtime' && (
            <RuntimeEnvTab
              overview={overview}
              profiles={profiles}
              proxies={proxies}
              blocklists={blocklists}
              extensions={extensions}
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
    </div>
  )
}
