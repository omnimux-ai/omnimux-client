import { useEffect, useState } from 'react'
import { Divider, IconButton, IconDownloadOutline16, PageHeader } from 'dsh-ui-kit'
import { injectAnalyticsStyles } from './styles.js'
import { observeDashboardIdentity, useAnalyticsStore } from './store.js'
import { buildDashboardCsv, downloadCsv } from './csv.js'
import { ActionNavRow } from './components/ActionNavRow.jsx'
import { FilterBar } from './components/FilterBar.jsx'
import { KpiGrid } from './components/KpiGrid.jsx'
import { BasicCharts } from './components/BasicCharts.jsx'
import { EngagementChart } from './components/EngagementChart.jsx'
import { HeatmapChart } from './components/HeatmapChart.jsx'
import { FollowerEvolution } from './components/FollowerEvolution.jsx'
import { PlatformTable } from './components/PlatformTable.jsx'
import { TopPostsTable } from './components/TopPostsTable.jsx'
import { StrategyCharts } from './components/StrategyCharts.jsx'
import { Banner, EmptyState, LoadingState } from './components/EmptyState.jsx'

const TAB_ID = 'omnimux-analytics:library'

function canObserveLogin(gate) {
  return typeof gate?.subscribe === 'function' && typeof gate.isLoggedIn === 'function' && typeof gate.getSnapshot === 'function'
}

function canObserveIdentity(gate) {
  return typeof gate?.subscribeIdentity === 'function' && typeof gate.getIdentitySnapshot === 'function'
}

function readLocale() {
  if (typeof document === 'undefined') return 'zh-CN'
  const lang = document.documentElement.lang || ''
  return lang.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'
}

function openAccounts() {
  try {
    const workbench = window.__omnimuxWorkbench
    if (workbench && typeof workbench.open === 'function') {
      workbench.open({ tabId: 'omnimux-social:workbench' })
      return
    }
  } catch {}
}

/**
 * Social analytics workbench tab component in dsh-better-sidebar.
 * @param {{
 *   t: (key: string) => string,
 *   stage?: { getSnapshot: () => boolean, subscribe: Function, set: Function },
 *   store?: { reduce?: Function, getSnapshot?: Function },
 *   visible?: boolean,
 * }} props
 */
export function AnalyticsStage({ t, stage, store, visible = true }) {
  useEffect(() => { injectAnalyticsStyles() }, [])
  const everOpened = true

  useEffect(() => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (!api || typeof api.attachStore !== 'function' || !store) return undefined
    api.attachStore(store)
    return () => { api.detachStore?.(store) }
  }, [store])

  const [now, setNow] = useState(() => Date.now())
  const analyticsStore = useAnalyticsStore()
  const refresh = analyticsStore.refresh

  useEffect(() => {
    if (!visible) return undefined
    const timer = setInterval(() => { setNow(Date.now()) }, 30000)
    return () => { clearInterval(timer) }
  }, [visible])

  useEffect(() => {
    const gate = window.__omnimuxAuth
    let unsubscribe
    if (canObserveIdentity(gate)) {
      observeDashboardIdentity(gate.getIdentitySnapshot())
      unsubscribe = gate.subscribeIdentity(() => {
        const identity = gate.getIdentitySnapshot()
        if (observeDashboardIdentity(identity) && visible && identity.loggedIn) {
          void refresh({ userInitiated: true })
        }
      })
    }
    if (visible) void refresh()
    return unsubscribe
  }, [visible, refresh])

  const payload = analyticsStore.payload
  const empty = payload?.emptyState || null
  const blockingEmpty = Boolean(
    empty && (empty.code === 'no_accounts' || empty.code === 'no_data' || empty.code === 'unauthorized' || empty.code === 'fetch_failed'),
  )
  const locale = readLocale()

  useEffect(() => {
    if (!visible || empty?.code !== 'unauthorized') return
    const gate = window.__omnimuxAuth
    if (canObserveIdentity(gate) || !canObserveLogin(gate)) return
    let refreshing = false
    return gate.subscribe(() => {
      if (refreshing || gate.getSnapshot().phase !== 'closed' || !gate.isLoggedIn()) return
      refreshing = true
      void analyticsStore.refresh({ userInitiated: true }).finally(() => { refreshing = false })
    })
  }, [visible, empty?.code, analyticsStore.refresh])

  const handleAction = (action) => {
    if (action === 'retry') {
      void analyticsStore.refresh({ userInitiated: true })
    } else if (action === 'login') {
      const refreshDashboard = () => { void analyticsStore.refresh({ userInitiated: true }) }
      const gate = window.__omnimuxAuth
      if (typeof gate?.ensureLogin === 'function') {
        gate.ensureLogin({ kind: 'explicit', action: 'accounts', onSuccess: canObserveIdentity(gate) || canObserveLogin(gate) ? undefined : refreshDashboard })
      } else {
        refreshDashboard()
      }
    } else if (action === 'sync') {
      void analyticsStore.syncNow()
    } else if (action === 'bind' || action === 'open_accounts' || action === 'reauth') {
      openAccounts()
    }
  }

  const handleExport = () => {
    if (!payload || blockingEmpty) return
    const csv = buildDashboardCsv(payload, t, locale)
    const ymd = new Date().toISOString().slice(0, 10)
    downloadCsv(csv, `omnimux-analytics-${ymd}.csv`)
  }

  const handleClose = () => {
    const api = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (api && typeof api.closeTab === 'function') {
      api.closeTab(TAB_ID)
    } else {
      stage?.set?.(false)
    }
  }

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-analytics-stage omx-stage-scroll"
      data-visible={visible ? 'true' : 'false'}
      style={{
        display: visible ? 'flex' : 'none',
        position: 'relative',
        width: '100%',
        height: '100%',
        flexDirection: 'column',
        overflowY: 'auto',
        overflowX: 'hidden',
      }}
    >
      <PageHeader
        title={t('title')}
        actions={(
          <IconButton
            variant="outline"
            size="sm"
            onClick={handleExport}
            disabled={!payload || blockingEmpty || analyticsStore.phase === 'loading'}
            aria-label={t('export')}
            title={t('export')}
          >
            <IconDownloadOutline16 />
          </IconButton>
        )}
      />
      <Divider />
      {/* 吸附栈：一级 Tab + 筛选工具栏，随整页滚动到顶后固定（骨架契约 §二·补，Issue 1977） */}
      <div className="omx-stage-sticky">
      <ActionNavRow
        t={t}
        tab={analyticsStore.query.tab === 'inbox' ? 'posting' : analyticsStore.query.tab}
        syncStatus={payload?.syncStatus}
        syncing={analyticsStore.syncing}
        syncDisabled={empty?.code === 'no_accounts' || empty?.code === 'unauthorized'}
        now={now}
        onTabChange={(tab) => analyticsStore.setQuery({ tab })}
        onSync={() => { void analyticsStore.syncNow() }}
      />
      {!blockingEmpty ? (
        <FilterBar
          t={t}
          query={analyticsStore.query}
          accounts={payload?.meta?.filterAccounts}
          disabled={analyticsStore.syncing}
          onChange={(patch) => analyticsStore.setQuery(patch)}
        />
      ) : null}
      </div>
      <div className="omnimux-analytics-stage-body">
        {analyticsStore.phase === 'loading' && !payload ? (
          <LoadingState t={t} />
        ) : blockingEmpty ? (
          <EmptyState t={t} hint={empty} onAction={handleAction} />
        ) : !payload ? (
          <EmptyState t={t} hint={{ code: 'fetch_failed', action: 'retry' }} onAction={handleAction} />
        ) : (
          <>
            {empty && empty.code !== 'no_accounts' ? <Banner t={t} hint={empty} onAction={handleAction} /> : null}
            {analyticsStore.lastError && empty?.code !== 'network_error' ? (
              <Banner t={t} hint={{ code: 'network_error', action: 'retry' }} onAction={handleAction} />
            ) : null}
            <KpiGrid t={t} kpi={payload.kpi} timeRange={analyticsStore.query.timeRange} />
            <BasicCharts t={t} basicCharts={payload.basicCharts} timeRange={analyticsStore.query.timeRange} />
            <EngagementChart t={t} block={payload.engagementOverTime} locale={locale} />
            <section className="omnimux-analytics-grid-2">
              <HeatmapChart t={t} heatmap={payload.heatmap} locale={locale} />
              <FollowerEvolution t={t} block={payload.followerEvolution} />
            </section>
            <PlatformTable t={t} rows={payload.platformBreakdown} />
            <TopPostsTable t={t} rows={payload.topPosts} />
            <StrategyCharts t={t} strategy={payload.strategy} locale={locale} />
          </>
        )}
      </div>
    </div>
  )
}
