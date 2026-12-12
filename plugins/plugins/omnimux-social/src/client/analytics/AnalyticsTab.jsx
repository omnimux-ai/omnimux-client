import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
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
import { formatRelativeSync } from './format.js'

const DEFAULT_DAYS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const SEARCH_DEBOUNCE_MS = 280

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
  const [searchInput, setSearchInput] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [metric, setMetric] = useState('er')
  const [postSort, setPostSort] = useState({ key: 'views', dir: 'desc' })
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [syncError, setSyncError] = useState(null)

  const requestSeqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (searchInput === debouncedSearch) return undefined
    const timer = setTimeout(() => {
      setDebouncedSearch(searchInput)
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [searchInput, debouncedSearch])

  const loadDashboard = useCallback(async ({ silent = false } = {}) => {
    const seq = ++requestSeqRef.current
    if (!silent) {
      setLoading(true)
      setLoadError(null)
    }
    try {
      const res = await api.getAnalyticsDashboard({
        timeRange,
        platform,
        accountId,
        searchQuery: debouncedSearch,
      })
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setDashboard(res?.dashboard ?? res)
      setLoadError(null)
    } catch (err) {
      if (!mountedRef.current || seq !== requestSeqRef.current) return
      setLoadError(err instanceof Error ? err.message : t('errorOperation'))
    } finally {
      if (mountedRef.current && seq === requestSeqRef.current) {
        setLoading(false)
      }
    }
  }, [timeRange, platform, accountId, debouncedSearch, t])

  // A sync can finish after the user has switched filters.
  const currentLoad = useRef(loadDashboard)
  useEffect(() => {
    currentLoad.current = loadDashboard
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

  const handlePlatformChange = (nextPlatform) => {
    setPlatform(nextPlatform)
    if (accountId !== 'all') {
      const stillValid = (accounts || []).some(
        (acc) => acc.id === accountId && acc.status !== 'archived' && (nextPlatform === 'all' || acc.platform === nextPlatform),
      )
      if (!stillValid) setAccountId('all')
    }
  }

  const handleResetFilters = () => {
    setTimeRange('30d')
    setPlatform('all')
    setAccountId('all')
    setSearchInput('')
    setDebouncedSearch('')
  }

  const handleSyncNow = async () => {
    setSyncing(true)
    setSyncError(null)
    try {
      const res = await api.syncAnalytics({
        platform,
        ...(accountId !== 'all' ? { accountId } : {}),
        headless: true,
        autoClose: 'pool',
      })
      await Promise.all([
        mountedRef.current && currentLoad.current({ silent: true }),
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

  const dayLabels = t('anaRange7d') === 'Last 7d' ? DEFAULT_DAYS_EN : DEFAULT_DAYS_ZH
  const emptyState = dashboard?.emptyState || null
  const reauthHandles = Array.isArray(emptyState?.reauthHandles) ? emptyState.reauthHandles.filter(Boolean) : []
  const lastSyncedLabel = formatRelativeSync(dashboard?.syncStatus?.lastSyncedAt, t)
  const hasAccounts = (accounts || []).some((acc) => acc.status !== 'archived')
  const isEmptyView = emptyState?.code === 'no_accounts' || emptyState?.code === 'no_data'
  const hasSearch = debouncedSearch.trim() !== ''
  const hasNarrowingFilter = platform !== 'all' || accountId !== 'all' || hasSearch
  // Series include archived accounts, while totals can come from an active account's cache.
  const snapshotAccounts = (accounts || []).filter((account) =>
    accountId === 'all' ? account.platform === platform : account.id === accountId,
  )
  const { meta, followerEvolution } = dashboard || {}
  const hasFirstSnapshot = !hasSearch && meta?.timeRange === timeRange
    && meta.platform === platform && meta.accountId === accountId
    && followerEvolution?.daysCount === 1 && followerEvolution.series?.length > 0
    && snapshotAccounts.length > 0 && snapshotAccounts.every((account) => account.status !== 'archived')
    && dashboard.platformBreakdown?.some((row) => row.followersCount != null)
  const isFilteredEmpty = Boolean(
    dashboard
    && !isEmptyView
    && (hasNarrowingFilter || (timeRange !== '30d' && (dashboard.platformBreakdown?.length ?? 0) === 0))
    && (dashboard.kpi?.postsCount?.value ?? 0) === 0
    && (dashboard.topPosts?.length ?? 0) === 0
    && (dashboard.engagementOverTime?.buckets?.length ?? 0) === 0
    && !followerEvolution?.hasTrend
    && !hasFirstSnapshot,
  )

  return (
    <div className="omnimux-social-analytics-wrap">
      <FilterBar
        className="omnimux-social-filterbar"
        left={
          <>
            <SearchField
              value={searchInput}
              placeholder={t('anaSearchPlaceholder')}
              onValueChange={setSearchInput}
              onClear={() => {
                setSearchInput('')
                setDebouncedSearch('')
              }}
            />
            <div className="omnimux-social-filterbar-group">
              <DropdownSelect
                value={timeRange}
                options={rangeOptions}
                onChange={setTimeRange}
                aria-label={t('anaRange30d')}
              />
              <DropdownSelect
                value={platform}
                options={platformOptions}
                onChange={handlePlatformChange}
                prefix={t('filterPrefixPlatform')}
                aria-label={t('anaColPlatform')}
              />
              {accountOptions.length > 2 && (
                <DropdownSelect
                  value={accountId}
                  options={accountOptions}
                  onChange={setAccountId}
                  prefix={t('anaColAccount')}
                  aria-label={t('anaColAccount')}
                />
              )}
            </div>
          </>
        }
        actions={(!dashboard || isEmptyView) ? undefined : (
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

      {loadError && (
        <div className="omnimux-social-banner" data-tone="error" role="alert">
          <div className="omnimux-social-banner-copy">
            <div className="omnimux-social-banner-title">{t('anaErrorTitle')}</div>
            <div className="omnimux-social-banner-desc">{loadError}</div>
          </div>
          <Button variant="primary" size="sm" onClick={() => void loadDashboard()}>
            {t('anaRetry')}
          </Button>
        </div>
      )}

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

      {loading && !dashboard ? (
        <div
          className="omnimux-social-section"
          role="status"
          aria-busy="true"
          aria-label={t('anaLoadingTitle')}
        >
          <div className="omnimux-social-skeleton-grid">
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="omnimux-social-skeleton-card">
                <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-sm" />
                <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-lg" />
              </div>
            ))}
          </div>
          <div className="omnimux-social-two-col">
            {[0, 1].map((idx) => (
              <div key={idx} className="omnimux-social-skeleton-card">
                <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-sm" />
                <div className="omnimux-social-skeleton-line omnimux-social-skeleton-line-lg" />
                <div className="omnimux-social-skeleton-line" />
              </div>
            ))}
          </div>
        </div>
      ) : !dashboard ? null : emptyState?.code === 'no_accounts' ? (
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
      ) : isFilteredEmpty ? (
        <div className="omnimux-social-analytics-empty-box">
          <EmptyState
            title={t('filteredEmptyTitle')}
            description={t('filteredEmptyDesc')}
            action={(
              <Button variant="primary" size="sm" onClick={handleResetFilters}>
                {t('clearFilters')}
              </Button>
            )}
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
            postSort={postSort}
            setPostSort={setPostSort}
            exportFilename={`omnimux-social-analytics-${timeRange}.csv`}
            t={t}
          />
        </>
      )}
    </div>
  )
}
