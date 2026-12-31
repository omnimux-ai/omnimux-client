import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Badge, Button, PageHeader, Tabs } from 'dsh-ui-kit'
import { resolveInitialTabId } from 'dsh-ui-kit/tab-order'
import { api } from './api.js'
import { AutomationRiskPanel } from './AutomationRiskPanel.jsx'
import { DiscoveryPanel } from './DiscoveryPanel.jsx'
import { LibraryAssetsPanel } from './LibraryAssetsPanel.jsx'
import { SELECTION_TAB_ID } from './sidebar-entry.js'
import { injectTiktokSelectionStyles } from './styles.js'
import { ThreeGatePanel } from './ThreeGatePanel.jsx'

const ACTIVE_JOB_STATUSES = new Set(['queued', 'running'])
const TTSEL_TAB_ORDER_STORAGE_KEY = 'omnimux-tiktok-selection:tab-order'
const TTSEL_PRIMARY_TAB_IDS = ['discovery', 'gate', 'library', 'assets', 'automation', 'risk']

function isJobActive(job) {
  return Boolean(job && ACTIVE_JOB_STATUSES.has(job.status))
}

function getJobStatusMeta(status, t) {
  switch (status) {
    case 'queued':
      return { label: t('jobQueued'), variant: 'neutral' }
    case 'running':
      return { label: t('jobRunning'), variant: 'info' }
    case 'completed':
      return { label: t('jobCompleted'), variant: 'success' }
    case 'partial':
      return { label: t('jobPartial'), variant: 'warning' }
    case 'failed':
      return { label: t('jobFailed'), variant: 'error' }
    default:
      return { label: status || '—', variant: 'neutral' }
  }
}

function getJobKindLabel(kind, t) {
  switch (kind) {
    case 'script':
      return t('jobKindScript')
    case 'image':
      return t('jobKindImage')
    case 'video':
      return t('jobKindVideo')
    case 'retry_slot':
      return t('jobKindRetrySlot')
    case 'sync_omnimux_products':
      return t('jobKindSync')
    case 'enrich_channel':
      return t('jobKindEnrich')
    case 'schedule_run':
      return t('jobKindSchedule')
    default:
      return kind || ''
  }
}

export function TiktokSelectionStage({ t, visible = true }) {
  useEffect(() => {
    injectTiktokSelectionStyles()
  }, [])

  const [initialTab] = useState(() =>
    resolveInitialTabId(TTSEL_TAB_ORDER_STORAGE_KEY, TTSEL_PRIMARY_TAB_IDS, 'discovery'),
  )
  const [activeTab, setActiveTab] = useState(initialTab)
  const [mountedTabs, setMountedTabs] = useState(() => new Set([initialTab]))
  const [overview, setOverview] = useState(null)
  const [refreshing, setRefreshing] = useState(false)
  const [libraryToken, setLibraryToken] = useState(0)
  const [jobs, setJobs] = useState([])
  const [dismissedJobIds, setDismissedJobIds] = useState(() => new Set())
  const [retryingSlots, setRetryingSlots] = useState(() => new Set())
  const [toast, setToast] = useState(null)
  const toastTimerRef = useRef(null)
  const mountedRef = useRef(true)
  const jobsPollInFlightRef = useRef(false)
  const wasJobsActiveRef = useRef(false)
  // Native tabs default to keepMounted: false; server-side jobs continue and reload on remount.
  const [everOpened, setEverOpened] = useState(visible)
  useEffect(() => {
    if (visible) setEverOpened(true)
  }, [visible])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    }
  }, [])

  const notify = useCallback((message, isError = false) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current)
    setToast({ message, isError })
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null
      setToast((cur) => (cur?.message === message ? null : cur))
    }, 3200)
  }, [])

  const loadOverview = useCallback(async () => {
    setRefreshing(true)
    try {
      const data = await api.getOverview()
      if (!mountedRef.current) return
      setOverview(data)
    } catch (err) {
      if (!mountedRef.current) return
      notify(err?.message || t('initStageError'), true)
    } finally {
      if (mountedRef.current) setRefreshing(false)
    }
  }, [notify, t])

  const refreshJobs = useCallback(async (opts = {}) => {
    const fromPoll = opts?.fromPoll === true
    if (fromPoll && jobsPollInFlightRef.current) return
    if (fromPoll) jobsPollInFlightRef.current = true
    try {
      const data = await api.listJobs()
      if (!mountedRef.current) return
      setJobs(Array.isArray(data?.jobs) ? data.jobs : [])
    } catch (err) {
      if (!mountedRef.current || fromPoll) return
      notify(err?.message || t('opFailed'), true)
    } finally {
      if (fromPoll) jobsPollInFlightRef.current = false
    }
  }, [notify, t])

  useEffect(() => {
    if (visible) {
      void loadOverview()
      void refreshJobs()
    }
  }, [visible, loadOverview, refreshJobs])

  const bumpLibrary = useCallback(() => {
    setLibraryToken((n) => n + 1)
    void loadOverview()
  }, [loadOverview])

  const hasActiveJobs = jobs.some(isJobActive)

  useEffect(() => {
    if (wasJobsActiveRef.current && !hasActiveJobs) {
      bumpLibrary()
    }
    wasJobsActiveRef.current = hasActiveJobs
  }, [hasActiveJobs, bumpLibrary])

  useEffect(() => {
    if (!visible || !hasActiveJobs) return undefined
    const timer = setInterval(() => {
      void refreshJobs({ fromPoll: true })
    }, 2000)
    return () => clearInterval(timer)
  }, [visible, hasActiveJobs, refreshJobs])

  const activeScheduleIds = useMemo(() => {
    const set = new Set()
    for (const job of jobs) {
      if (isJobActive(job) && job.kind === 'schedule_run' && job.targetId) {
        set.add(job.targetId)
      }
    }
    return set
  }, [jobs])

  const visibleJobs = useMemo(
    () => jobs.filter((job) => !dismissedJobIds.has(job.id)),
    [jobs, dismissedJobIds],
  )

  const handleTabChange = useCallback((nextTab) => {
    setActiveTab(nextTab)
    setMountedTabs((prev) => {
      if (prev.has(nextTab)) return prev
      const next = new Set(prev)
      next.add(nextTab)
      return next
    })
  }, [])

  const handleDismissJob = useCallback((jobId) => {
    setDismissedJobIds((prev) => {
      const next = new Set(prev)
      next.add(jobId)
      return next
    })
  }, [])

  const handleRetrySlot = useCallback(async ({ itemId, slotId, kind }) => {
    if (!itemId || !slotId) return
    const key = `${itemId}:${slotId}`
    setRetryingSlots((prev) => {
      const next = new Set(prev)
      next.add(key)
      return next
    })
    try {
      await api.generateAssets({
        kind: 'retry_slot',
        itemId,
        slotId,
        ...(kind === 'image' || kind === 'video' ? { slotKind: kind } : {}),
        awaitCompletion: false,
      })
      await refreshJobs()
      bumpLibrary()
    } catch (err) {
      notify(err?.message || t('opFailed'), true)
    } finally {
      if (mountedRef.current) {
        setRetryingSlots((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      }
    }
  }, [bumpLibrary, notify, refreshJobs, t])

  const handleClose = () => {
    const wb = typeof window !== 'undefined' ? window.__omnimuxWorkbench : undefined
    if (wb && typeof wb.closeTab === 'function') wb.closeTab(SELECTION_TAB_ID)
  }

  const tabItems = [
    { id: 'discovery', label: t('tabDiscovery') },
    { id: 'gate', label: t('tabThreeGate') },
    { id: 'library', label: t('tabLibrary') },
    { id: 'assets', label: t('tabAssets') },
    { id: 'automation', label: t('tabAutomation') },
    { id: 'risk', label: t('tabRiskSettings') },
  ]

  const renderTabPanel = (id, node) => {
    if (!mountedTabs.has(id)) return null
    const isActive = activeTab === id
    return (
      <div
        key={id}
        className="omnimux-ttsel-tab-panel"
        data-tab={id}
        data-active={isActive ? 'true' : 'false'}
        hidden={!isActive}
        aria-hidden={isActive ? undefined : 'true'}
      >
        {node}
      </div>
    )
  }

  return (
    <div
      role="region"
      aria-label={t('title')}
      aria-hidden={visible ? undefined : 'true'}
      className="omnimux-ttsel-stage"
      data-visible={visible ? 'true' : 'false'}
      style={everOpened && !visible ? { display: 'none' } : undefined}
    >
      <div className="omnimux-ttsel-stage-body omx-stage-scroll">
        <PageHeader
          title={t('title')}
          badge={
            overview?.capabilities?.hasSocialDataSeam ? null : (
              <Badge variant="warning">{t('snapshotModeBadge')}</Badge>
            )
          }
          onRefresh={() => {
            void loadOverview()
            void refreshJobs()
          }}
          refreshing={refreshing}
          refreshTitle={t('refresh')}
          onClose={handleClose}
          closeTitle={t('close')}
        />

        <div className="omnimux-ttsel-tabs-wrap omx-stage-sticky">
          <Tabs
            items={tabItems}
            activeId={activeTab}
            onChange={handleTabChange}
            reorderable
            orderStorageKey={TTSEL_TAB_ORDER_STORAGE_KEY}
          />
        </div>

        <div className="omnimux-ttsel-content">
          {visibleJobs.length > 0 && (
            <div className="omnimux-ttsel-jobs-strip" role="region" aria-label={t('asyncJobsTitle')}>
              {visibleJobs.map((job) => {
                const statusMeta = getJobStatusMeta(job.status, t)
                const active = isJobActive(job)
                const completed = Number(job.progress?.completed || 0)
                const total = Number(job.progress?.total || 0)
                const failedItems = (job.items || []).filter(
                  (item) => item && item.status === 'failed' && item.itemId && item.slotId,
                )
                return (
                  <div key={job.id} className="omnimux-ttsel-job-card" data-job-id={job.id} data-job-status={job.status}>
                    <div className="omnimux-ttsel-job-head">
                      <strong>{getJobKindLabel(job.kind, t)}</strong>
                      <div className="omnimux-ttsel-row">
                        <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                        {!active && (
                          <Button size="sm" variant="ghost" onClick={() => handleDismissJob(job.id)}>
                            {t('dismiss')}
                          </Button>
                        )}
                      </div>
                    </div>
                    <div className="omnimux-ttsel-job-meta">
                      <span>{job.title}</span>
                      <span>{completed}/{total}</span>
                    </div>
                    {job.error && failedItems.length === 0 && (
                      <div className="omnimux-ttsel-job-fail-row">
                        <span>{job.error}</span>
                      </div>
                    )}
                    {failedItems.length > 0 && (
                      <div className="omnimux-ttsel-job-fails">
                        {failedItems.map((entry) => {
                          const retryKey = `${entry.itemId}:${entry.slotId}`
                          return (
                            <div key={retryKey} className="omnimux-ttsel-job-fail-row">
                              <span>{entry.error || t('slotFailedLabel')}</span>
                              <Button
                                size="sm"
                                variant="secondary"
                                loading={retryingSlots.has(retryKey)}
                                onClick={() => handleRetrySlot({
                                  itemId: entry.itemId,
                                  slotId: entry.slotId,
                                  kind: entry.kind,
                                })}
                              >
                                {t('retrySlot')}
                              </Button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          {renderTabPanel(
            'discovery',
            <DiscoveryPanel
              active={visible && activeTab === 'discovery'}
              overview={overview}
              t={t}
              onNotify={notify}
              onLibraryChanged={bumpLibrary}
              onSnapshotsChanged={loadOverview}
            />,
          )}
          {renderTabPanel(
            'gate',
            <ThreeGatePanel
              active={visible && activeTab === 'gate'}
              overview={overview}
              t={t}
              onNotify={notify}
              onLibraryChanged={bumpLibrary}
            />,
          )}
          {renderTabPanel(
            'library',
            <LibraryAssetsPanel
              active={visible && activeTab === 'library'}
              assetsOnly={false}
              overview={overview}
              t={t}
              onNotify={notify}
              refreshToken={libraryToken}
              onLibraryChanged={bumpLibrary}
              onJobsChanged={refreshJobs}
              onRetrySlot={handleRetrySlot}
            />,
          )}
          {renderTabPanel(
            'assets',
            <LibraryAssetsPanel
              active={visible && activeTab === 'assets'}
              assetsOnly={true}
              overview={overview}
              t={t}
              onNotify={notify}
              refreshToken={libraryToken}
              onLibraryChanged={bumpLibrary}
              onJobsChanged={refreshJobs}
              onRetrySlot={handleRetrySlot}
            />,
          )}
          {renderTabPanel(
            'automation',
            <AutomationRiskPanel
              active={visible && activeTab === 'automation'}
              section="automation"
              overview={overview}
              activeScheduleIds={activeScheduleIds}
              t={t}
              onNotify={notify}
              onOverviewChanged={loadOverview}
              onJobsChanged={refreshJobs}
            />,
          )}
          {renderTabPanel(
            'risk',
            <AutomationRiskPanel
              active={visible && activeTab === 'risk'}
              section="risk"
              overview={overview}
              activeScheduleIds={activeScheduleIds}
              t={t}
              onNotify={notify}
              onOverviewChanged={loadOverview}
              onJobsChanged={refreshJobs}
            />,
          )}
        </div>
      </div>

      {toast && (
        <div className="omnimux-ttsel-toast" role="status" data-error={toast.isError ? 'true' : 'false'}>
          {toast.message}
        </div>
      )}
    </div>
  )
}
