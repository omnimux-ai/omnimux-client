import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  SearchField,
} from 'dsh-ui-kit'
import { api } from '../api.js'
import { SOCIAL_PLATFORMS } from '../platforms.js'
import { AnalyticsChartsSection } from './AnalyticsChartsSection.jsx'
import { AnalyticsKpiGrid } from './AnalyticsKpiGrid.jsx'
import { AnalyticsTablesSection } from './AnalyticsTablesSection.jsx'
import { buildAnalyticsCsv, downloadCsv } from './csv.js'
import { formatRelativeSync } from './format.js'

const DEFAULT_DAYS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export function AnalyticsTab({
  accounts = [],
  t,
  notify,
  reloadAll,
  onOpenAccounts,
}) {
  const [timeRange, setTimeRange] = useState('30d')
  const [platform, setPlatform] = useState('all')
  const [accountId, setAccountId] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [metric, setMetric] = useState('er')
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState(null)

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true)
    try {
      const res = await api.getAnalyticsDashboard({
        timeRange,
        platform,
        accountId,
        searchQuery,
      })
      setDashboard(res?.dashboard ?? res)
      setSyncError(null)
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [timeRange, platform, accountId, searchQuery, t])

  useEffect(() => {
    void loadDashboard()
  }, [loadDashboard])

  const rangeOptions = useMemo(() => ([
    { value: '7d', label: t('anaRange7d') },
    { value: '30d', label: t('anaRange30d') },
    { value: '90d', label: t('anaRange90d') },
  ]), [t])

  const platformOptions = useMemo(() => ([
    { value: 'all', label: t('filterAll') },
    ...SOCIAL_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
  ]), [t])

  const accountOptions = useMemo(() => {
    const list = (accounts || []).filter((acc) => (
      acc.status !== 'archived' && (platform === 'all' || acc.platform === platform)
    ))
    return [
      { value: 'all', label: t('filterAll') },
      ...list.map((acc) => ({
        value: acc.id,
        label: acc.displayName && acc.displayName !== acc.handle ? `${acc.handle} (${acc.displayName})` : acc.handle,
      })),
    ]
  }, [accounts, platform, t])

  useEffect(() => {
    if (accountId !== 'all' && !accountOptions.some((o) => o.value === accountId)) {
      setAccountId('all')
    }
  }, [accountId, accountOptions])

  const handleSyncNow = async () => {
    setSyncing(true)
    setSyncError(null)
    try {
      const res = await api.syncAnalytics({
        platform,
        ...(accountId !== 'all' ? { accountId } : {}),
        headless: true,
        autoClose: true,
      })
      await Promise.all([
        loadDashboard({ silent: true }),
        reloadAll?.({ silent: true }),
      ])
      if (res?.failedCount > 0) {
        const failedMsg = t('anaSyncPartialFail')
          .replace('{ok}', String(res.syncedCount || 0))
          .replace('{fail}', String(res.failedCount || 0))
        setSyncError(failedMsg)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setSyncError(msg)
      notify?.(msg, true)
    } finally {
      setSyncing(false)
    }
  }

  const handleExportCsv = () => {
    if (!dashboard) return
    const csv = buildAnalyticsCsv(dashboard)
    downloadCsv(csv, `omnimux-social-analytics-${timeRange}.csv`)
  }

  const dayLabels = t('anaRange7d') === 'Last 7d' ? DEFAULT_DAYS_EN : DEFAULT_DAYS_ZH
  const emptyState = dashboard?.emptyState || null
  const reauthHandles = Array.isArray(emptyState?.reauthHandles) ? emptyState.reauthHandles.filter(Boolean) : []
  const lastSyncedLabel = formatRelativeSync(dashboard?.syncStatus?.lastSyncedAt, t)
  const hasAccounts = (accounts || []).some((acc) => acc.status !== 'archived')
  const isEmptyView = emptyState?.code === 'no_accounts' || emptyState?.code === 'no_data'

  return (
    <div className="omnimux-social-analytics-wrap">
      <FilterBar
        className="omnimux-social-filterbar"
        filters={
          <>
            <DropdownSelect
              value={timeRange}
              options={rangeOptions}
              onChange={setTimeRange}
              aria-label={t('anaRange30d')}
            />
            <DropdownSelect
              value={platform}
              options={platformOptions}
              onChange={setPlatform}
              aria-label={t('anaColPlatform')}
            />
            {accountOptions.length > 2 && (
              <DropdownSelect
                value={accountId}
                options={accountOptions}
                onChange={setAccountId}
                aria-label={t('anaColAccount')}
              />
            )}
          </>
        }
        search={
          <SearchField
            value={searchQuery}
            placeholder={t('anaSearchPlaceholder')}
            onValueChange={setSearchQuery}
          />
        }
        actions={isEmptyView ? undefined : (
          <div className="omnimux-social-analytics-actions">
            <span className="omnimux-social-analytics-sync-note">{lastSyncedLabel}</span>
            <Button
              variant="primary"
              size="sm"
              loading={syncing}
              disabled={!hasAccounts || syncing}
              onClick={handleSyncNow}
            >
              {syncing ? t('anaSyncing') : t('anaSyncNow')}
            </Button>
          </div>
        )}
      />

      {syncError && (
        <div className="omnimux-social-notice" data-tone="error" role="alert">
          <span>{syncError}</span>
          {onOpenAccounts && (
            <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
              {t('anaGoAccounts')}
            </Button>
          )}
        </div>
      )}

      {!syncError && emptyState?.code === 'partial_reauth' && reauthHandles.length > 0 && (
        <div className="omnimux-social-notice" role="status">
          <span>{t('anaBannerReauth').replace('{handles}', reauthHandles.join(', '))}</span>
          {onOpenAccounts && (
            <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
              {t('anaGoAccounts')}
            </Button>
          )}
        </div>
      )}

      {emptyState?.code === 'no_accounts' ? (
        <div className="omnimux-social-analytics-empty-box">
          <EmptyState
            title={t('anaEmptyNoAccountsTitle')}
            description={t('anaEmptyNoAccountsDesc')}
            action={onOpenAccounts ? (
              <Button variant="primary" size="sm" onClick={onOpenAccounts}>
                {t('anaGoAccounts')}
              </Button>
            ) : undefined}
          />
        </div>
      ) : emptyState?.code === 'no_data' ? (
        <div className="omnimux-social-analytics-empty-box">
          <EmptyState
            title={t('anaEmptyNoDataTitle')}
            description={t('anaEmptyNoDataDesc')}
            action={(
              <Button variant="primary" size="sm" loading={syncing} disabled={!hasAccounts || syncing} onClick={handleSyncNow}>
                {syncing ? t('anaSyncing') : t('anaSyncNow')}
              </Button>
            )}
            secondaryAction={reauthHandles.length > 0 && onOpenAccounts ? (
              <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
                {t('anaGoAccounts')}
              </Button>
            ) : undefined}
          />
        </div>
      ) : (
        <>
          <AnalyticsKpiGrid kpi={dashboard?.kpi} t={t} />
          <AnalyticsChartsSection
            dashboard={dashboard}
            metric={metric}
            onMetricChange={setMetric}
            dayLabels={dayLabels}
            t={t}
          />
          <AnalyticsTablesSection
            dashboard={dashboard}
            onExportCsv={handleExportCsv}
            t={t}
          />
        </>
      )}
    </div>
  )
}
