import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  SearchField,
} from 'dsh-ui-kit'
import { api } from '../api.js'
import { buildPlatformSelectOptions } from '../platforms.js'
import { AnalyticsChartsSection } from './AnalyticsChartsSection.jsx'
import { AnalyticsKpiGrid } from './AnalyticsKpiGrid.jsx'
import { AnalyticsTablesSection } from './AnalyticsTablesSection.jsx'
import { WorkGrowthDrawer } from './WorkGrowthDrawer.jsx'
import { formatRelativeSync } from './format.js'

const DEFAULT_DAYS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const DEFAULT_DAYS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const SEARCH_DEBOUNCE_MS = 280

export function AnalyticsTab({
  accounts = [],
  progressTasks = [],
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
  const [platformSort, setPlatformSort] = useState({ key: 'views', dir: 'desc' })
  const [postSort, setPostSort] = useState({ key: 'views', dir: 'desc' })
  const [dashboard, setDashboard] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [cancellingSync, setCancellingSync] = useState(false)
  const [syncError, setSyncError] = useState(null)
  const [healthFilter, setHealthFilter] = useState('all')
  const [postPage, setPostPage] = useState(1)
  const [postPageSize, setPostPageSize] = useState(20)
  const [selectedCompareIds, setSelectedCompareIds] = useState([])
  const [compareResult, setCompareResult] = useState(null)
  const [compareLoading, setCompareLoading] = useState(false)
  const [compareError, setCompareError] = useState(null)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [drawerWork, setDrawerWork] = useState(null)
  const [drawerHistory, setDrawerHistory] = useState([])
  const [drawerLoading, setDrawerLoading] = useState(false)
  const [drawerError, setDrawerError] = useState(null)

  const requestSeqRef = useRef(0)
  const compareSeqRef = useRef(0)
  const drawerSeqRef = useRef(0)
  const syncInFlightRef = useRef(false)
  const cancelInFlightRef = useRef(false)
  const prevActiveSyncIdRef = useRef(null)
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
    setDashboard(null)
    void loadDashboard()
  }, [loadDashboard])

  const rangeOptions = useMemo(() => ([
    { value: '7d', label: t('anaRange7d') },
    { value: '30d', label: t('anaRange30d') },
    { value: '90d', label: t('anaRange90d') },
  ]), [t])

  const platformOptions = useMemo(() => buildPlatformSelectOptions(t('filterAll')), [t])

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
    setHealthFilter('all')
    setPostPage(1)
  }

  useEffect(() => {
    setPostPage(1)
  }, [timeRange, platform, accountId, debouncedSearch, healthFilter])

  useEffect(() => {
    if (selectedCompareIds.length < 2) {
      setCompareResult(null)
      setCompareLoading(false)
      setCompareError(null)
      return
    }
    const seq = ++compareSeqRef.current
    setCompareLoading(true)
    setCompareError(null)
    api.compareAnalyticsWorks(selectedCompareIds)
      .then((res) => {
        if (!mountedRef.current || seq !== compareSeqRef.current) return
        setCompareResult(res)
        setCompareLoading(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== compareSeqRef.current) return
        setCompareError(err instanceof Error ? err.message : t('errorOperation'))
        setCompareLoading(false)
      })
  }, [selectedCompareIds, t])

  const handleToggleCompare = useCallback((workId) => {
    setSelectedCompareIds((prev) => {
      if (prev.includes(workId)) {
        return prev.filter((id) => id !== workId)
      }
      if (prev.length >= 5) {
        notify?.(t('anaCompareMaxToast'), true)
        return prev
      }
      return [...prev, workId]
    })
  }, [notify, t])

  const handleOpenGrowthDrawer = useCallback((post) => {
    if (!post?.id) return
    const seq = ++drawerSeqRef.current
    setDrawerOpen(true)
    setDrawerWork(post)
    setDrawerHistory([])
    setDrawerLoading(true)
    setDrawerError(null)
    api.getAnalyticsWorkHistory(post.id)
      .then((res) => {
        if (!mountedRef.current || seq !== drawerSeqRef.current) return
        if (res?.work) setDrawerWork(res.work)
        setDrawerHistory(Array.isArray(res?.history) ? res.history : [])
        setDrawerLoading(false)
      })
      .catch((err) => {
        if (!mountedRef.current || seq !== drawerSeqRef.current) return
        setDrawerError(err instanceof Error ? err.message : t('errorOperation'))
        setDrawerLoading(false)
      })
  }, [t])

  const activeSyncTask = useMemo(() => {
    const list = Array.isArray(progressTasks) ? progressTasks : []
    return (
      list.find((item) => item?.kind === 'analytics' && item?.status === 'running' && String(item.id || '').startsWith('analytics_'))
      || list.find((item) => item?.kind === 'analytics' && item?.status === 'running')
      || null
    )
  }, [progressTasks])

  const isSyncActive = syncing || Boolean(activeSyncTask)

  useEffect(() => {
    const prevId = prevActiveSyncIdRef.current
    const nextId = activeSyncTask?.id || null
    prevActiveSyncIdRef.current = nextId
    if (prevId && !nextId) {
      void Promise.all([
        mountedRef.current && currentLoad.current({ silent: true }),
        reloadAll?.({ silent: true }),
      ])
    }
  }, [activeSyncTask?.id, reloadAll])

  const handleCancelSync = async () => {
    const targetId = activeSyncTask?.taskId || activeSyncTask?.id
    if (!targetId || cancelInFlightRef.current) return
    cancelInFlightRef.current = true
    setCancellingSync(true)
    try {
      await api.cancelAnalyticsSync(targetId)
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setSyncError(msg)
      notify?.(msg, true)
    } finally {
      cancelInFlightRef.current = false
      if (mountedRef.current) setCancellingSync(false)
    }
  }

  const handleSyncNow = async () => {
    if (syncInFlightRef.current || activeSyncTask) return
    syncInFlightRef.current = true
    setSyncing(true)
    setSyncError(null)
    try {
      const res = await api.syncAnalytics({
        platform,
        ...(accountId !== 'all' ? { accountId } : {}),
        headless: true,
        autoClose: 'pool',
        async: true,
      })
      if (!res?.accepted) {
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
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('errorOperation')
      setSyncError(msg)
      notify?.(msg, true)
    } finally {
      syncInFlightRef.current = false
      if (mountedRef.current) setSyncing(false)
    }
  }

  const dayLabels = t('anaRange7d') === 'Last 7d' ? DEFAULT_DAYS_EN : DEFAULT_DAYS_ZH
  const emptyState = dashboard?.emptyState || null
  const reauthHandles = Array.isArray(emptyState?.reauthHandles) ? emptyState.reauthHandles.filter(Boolean) : []
  const lastSyncedLabel = formatRelativeSync(dashboard?.syncStatus?.lastSyncedAt, t)
  const hasAccounts = (accounts || []).some((acc) => acc.status !== 'archived')
  const isEmptyView = emptyState?.code === 'no_accounts' || emptyState?.code === 'no_data'
  const hasSearchQuery = debouncedSearch.trim() !== ''
  const hasNarrowingFilter = platform !== 'all' || accountId !== 'all' || hasSearchQuery
  const hasNoWorksInResult = (dashboard?.kpi?.postsCount?.value ?? 0) === 0 && (dashboard?.topPosts?.length ?? 0) === 0
  const isFilteredEmpty = Boolean(
    dashboard
    && !isEmptyView
    && hasNoWorksInResult
    && (
      hasSearchQuery
      || (
        (hasNarrowingFilter || (timeRange !== '30d' && (dashboard.platformBreakdown?.length ?? 0) === 0))
        && (dashboard.engagementOverTime?.buckets?.length ?? 0) === 0
        && !(dashboard.followerEvolution?.hasTrend)
      )
    ),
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
              loading={isSyncActive}
              disabled={!hasAccounts || isSyncActive}
              onClick={handleSyncNow}
            >
              {isSyncActive ? t('anaSyncing') : t('anaSyncNow')}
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

      {activeSyncTask && (
        <div className="omnimux-social-notice" data-tone="info" role="status" data-analytics-sync-bar="true">
          <div className="omnimux-social-notice-col">
            <span>
              {activeSyncTask.detail
                ? `${activeSyncTask.label || t('anaSyncing')} ${activeSyncTask.detail}`
                : (activeSyncTask.label || t('anaSyncing'))}
            </span>
          </div>
          <Button
            variant="secondary"
            size="sm"
            loading={cancellingSync}
            disabled={cancellingSync}
            data-analytics-sync-cancel="true"
            onClick={() => void handleCancelSync()}
          >
            {t('cancel')}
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
              <Button variant="primary" size="sm" loading={isSyncActive} disabled={!hasAccounts || isSyncActive} onClick={handleSyncNow}>
                {isSyncActive ? t('anaSyncing') : t('anaSyncNow')}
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
            timeRange={timeRange}
            hasNarrowingFilter={hasNarrowingFilter}
            onChangeTimeRange={setTimeRange}
            onResetFilters={handleResetFilters}
            onSyncNow={handleSyncNow}
            hasAccounts={hasAccounts}
            isSyncActive={isSyncActive}
            t={t}
          />
          <AnalyticsTablesSection
            dashboard={dashboard}
            platformSort={platformSort}
            setPlatformSort={setPlatformSort}
            postSort={postSort}
            setPostSort={setPostSort}
            healthFilter={healthFilter}
            onHealthFilterChange={(next) => {
              setHealthFilter(next)
              setPostPage(1)
            }}
            page={postPage}
            pageSize={postPageSize}
            onPageChange={setPostPage}
            onPageSizeChange={(nextSize) => {
              setPostPageSize(nextSize)
              setPostPage(1)
            }}
            selectedCompareIds={selectedCompareIds}
            compareResult={compareResult}
            compareLoading={compareLoading}
            compareError={compareError}
            onToggleCompare={handleToggleCompare}
            onClearCompare={() => setSelectedCompareIds([])}
            onInspectWork={handleOpenGrowthDrawer}
            exportFilename={`omnimux-social-analytics-${timeRange}.csv`}
            t={t}
          />
          <WorkGrowthDrawer
            open={drawerOpen}
            work={drawerWork}
            history={drawerHistory}
            loading={drawerLoading}
            error={drawerError}
            onRetry={() => drawerWork && handleOpenGrowthDrawer(drawerWork)}
            onClose={() => setDrawerOpen(false)}
            t={t}
          />
        </>
      )}
    </div>
  )
}
