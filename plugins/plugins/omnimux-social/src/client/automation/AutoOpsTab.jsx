import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconButton,
  IconRefreshOutline16,
  ModalDialog,
  SearchField,
  Tabs,
} from 'dsh-ui-kit'
import { formatDateTime } from '../analytics/format.js'
import { api } from '../api.js'
import { PlatformBadge } from '../platforms.js'
import {
  aggregateRunStats,
  buildAutoRunsCsv,
  formatScheduleSummary,
  resolvePlanStatusBadge,
  resolveRunStatusBadge,
  resolveTriggerLabel,
} from './auto-utils.js'
import { KeywordDictModal } from './KeywordDictModal.jsx'
import { RunDiagnosisDrawer } from './RunDiagnosisDrawer.jsx'
import { WarmupConfigDrawer } from './WarmupConfigDrawer.jsx'

const MAX_MANUAL_RETRIES = 5

export function AutoOpsTab({
  accounts = [],
  devices = [],
  profiles = [],
  riskOverview = null,
  progressTasks = [],
  onOpenDeviceScreen,
  onOpenAccounts,
  t,
  notify,
  reloadAll,
}) {
  const mountedRef = useRef(true)
  const planActionInFlightRef = useRef(new Set())
  const runActionInFlightRef = useRef(new Set())
  const prevAutoProgressSigRef = useRef('')
  const [subTab, setSubTab] = useState('scripts')
  const [scripts, setScripts] = useState([])
  const [telemetry, setTelemetry] = useState(null)
  const [dicts, setDicts] = useState([])
  const [plans, setPlans] = useState([])
  const [runs, setRuns] = useState([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [busyId, setBusyId] = useState(null)

  const [configOpen, setConfigOpen] = useState(false)
  const [dictOpen, setDictOpen] = useState(false)
  const [contractScript, setContractScript] = useState(null)
  const [paramsPlan, setParamsPlan] = useState(null)
  const [deletePlanTarget, setDeletePlanTarget] = useState(null)
  const [selectedRunId, setSelectedRunId] = useState(null)

  const [runSearch, setRunSearch] = useState('')
  const [runStatusFilter, setRunStatusFilter] = useState('all')
  const [runTriggerFilter, setRunTriggerFilter] = useState('all')

  const refreshData = useCallback(async ({ silent = false } = {}) => {
    if (!silent) {
      setLoading(true)
      setLoadError('')
    }
    try {
      const [scriptsRes, dictsRes, plansRes, runsRes] = await Promise.all([
        api.listAutoScripts(),
        api.listAutoDicts(),
        api.listAutoPlans(),
        api.listAutoRuns({ limit: 100 }),
      ])
      if (!mountedRef.current) return
      setScripts(Array.isArray(scriptsRes?.scripts) ? scriptsRes.scripts : [])
      setTelemetry(scriptsRes?.status || null)
      setDicts(Array.isArray(dictsRes?.dicts) ? dictsRes.dicts : [])
      setPlans(Array.isArray(plansRes?.plans) ? plansRes.plans : [])
      setRuns(Array.isArray(runsRes?.runs) ? runsRes.runs : [])
    } catch (err) {
      if (!mountedRef.current) return
      if (!silent) {
        const msg = err instanceof Error ? err.message : t('autoLoadError')
        setLoadError(msg)
      }
    } finally {
      if (!silent && mountedRef.current) setLoading(false)
    }
  }, [t])

  useEffect(() => {
    mountedRef.current = true
    void refreshData()
    return () => {
      mountedRef.current = false
    }
  }, [refreshData])

  const autoProgressSig = useMemo(() => {
    const items = (Array.isArray(progressTasks) ? progressTasks : []).filter((task) => task?.kind === 'automation')
    return items.map((task) => `${task.id}:${task.status}:${task.updatedAt || ''}`).join('|')
  }, [progressTasks])

  useEffect(() => {
    if (!prevAutoProgressSigRef.current) {
      prevAutoProgressSigRef.current = autoProgressSig
      return
    }
    if (prevAutoProgressSigRef.current !== autoProgressSig) {
      prevAutoProgressSigRef.current = autoProgressSig
      void refreshData({ silent: true })
    }
  }, [autoProgressSig, refreshData])

  const filteredRuns = useMemo(() => {
    const q = runSearch.trim().toLowerCase()
    return runs.filter((run) => {
      if (runStatusFilter !== 'all' && run.status !== runStatusFilter) return false
      if (runTriggerFilter !== 'all' && run.trigger !== runTriggerFilter) return false
      if (!q) return true
      const taskText = (run.tasks || []).map((item) => `${item.accountId || ''} ${item.errorCode || ''}`).join(' ')
      const hay = `${run.id || ''} ${run.scriptId || ''} ${run.planId || ''} ${taskText}`.toLowerCase()
      return hay.includes(q)
    })
  }, [runs, runSearch, runStatusFilter, runTriggerFilter])

  const selectedRun = useMemo(
    () => runs.find((r) => r.id === selectedRunId) || null,
    [runs, selectedRunId],
  )

  const handlePlanAction = async (plan, op) => {
    if (!plan?.id || planActionInFlightRef.current.has(plan.id)) return
    planActionInFlightRef.current.add(plan.id)
    setBusyId(plan.id)
    try {
      if (op === 'pause') await api.pauseAutoPlan(plan.id)
      else if (op === 'resume') await api.resumeAutoPlan(plan.id)
      else if (op === 'run_now') {
        await api.runAutoPlanNow(plan.id)
        setSubTab('runs')
      } else if (op === 'delete') {
        await api.deleteAutoPlan(plan.id, true)
        setDeletePlanTarget(null)
      }
      await refreshData()
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      planActionInFlightRef.current.delete(plan.id)
      setBusyId(null)
    }
  }

  const handleRunRowAction = async (run, op) => {
    if (!run?.id || runActionInFlightRef.current.has(run.id)) return
    runActionInFlightRef.current.add(run.id)
    setBusyId(run.id)
    try {
      if (op === 'cancel') await api.cancelAutoRun(run.id, true)
      else if (op === 'retry') await api.retryAutoRun(run.id)
      await refreshData()
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      runActionInFlightRef.current.delete(run.id)
      setBusyId(null)
    }
  }

  const handleExportCsv = () => {
    const csv = buildAutoRunsCsv(filteredRuns)
    if (typeof URL?.createObjectURL !== 'function' || typeof document === 'undefined') return
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const href = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = href
    link.download = 'omnimux-automation-runs.csv'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(href)
  }

  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts])
  const deviceMap = useMemo(() => new Map(devices.map((d) => [d.id, d])), [devices])

  const warmupJobs = Array.isArray(riskOverview?.warmupJobs) ? riskOverview.warmupJobs : []
  const browserFarms = Array.isArray(riskOverview?.farms) ? riskOverview.farms : []

  const subTabItems = [
    { id: 'scripts', label: t('autoSubTabScripts') },
    { id: 'browser_warmup', label: t('autoSubBrowserWarmup'), badge: (warmupJobs.filter((j) => !j.finished && !j.stopped).length + browserFarms.filter((f) => !f.paused && f.status !== 'paused' && f.status !== 'completed' && f.done !== true).length) || undefined },
    { id: 'plans', label: t('autoSubTabPlans'), badge: plans.filter((p) => p.status === 'enabled').length || undefined },
    { id: 'runs', label: t('autoSubTabRuns') },
  ]

  const runStatusOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'queued', label: t('autoRunStatusQueued') },
    { value: 'running', label: t('autoRunStatusRunning') },
    { value: 'succeeded', label: t('autoRunStatusSucceeded') },
    { value: 'failed', label: t('autoRunStatusFailed') },
    { value: 'cancelled', label: t('autoRunStatusCancelled') },
    { value: 'needs_human_auth', label: t('autoRunStatusHumanAuth') },
  ]

  const runTriggerOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'schedule', label: t('autoTriggerSchedule') },
    { value: 'agent', label: t('autoTriggerAgent') },
    { value: 'manual', label: t('autoTriggerManual') },
    { value: 'retry', label: t('autoTriggerRetry') },
  ]

  const readyDeviceCount =
    telemetry?.readyDeviceCount ?? devices.filter((d) => d?.status === 'ready' && d?.wdaReady).length
  const schedulerRunning = Boolean(telemetry?.scheduler?.running)

  return (
    <div className="omnimux-social-auto-wrap" data-automation-tab="true">
      <div className="omnimux-social-auto-subnav">
        <Tabs items={subTabItems} activeId={subTab} onChange={setSubTab} size="sm" />
        <div className="omnimux-social-auto-subnav-actions">
          <Button variant="secondary" size="sm" onClick={() => setDictOpen(true)}>
            {t('autoDictsBtn')}
          </Button>
          <IconButton
            aria-label={t('autoRefresh')}
            variant="ghost"
            size="sm"
            loading={loading}
            onClick={() => void refreshData()}
          >
            <IconRefreshOutline16 />
          </IconButton>
        </div>
      </div>

      {loadError && (
        <div className="omnimux-social-auto-callout" data-tone="error" role="alert">
          <div className="omnimux-social-auto-slider-head">
            <span>{loadError}</span>
            <Button variant="secondary" size="xs" onClick={() => void refreshData()}>
              {t('retryAction')}
            </Button>
          </div>
        </div>
      )}

      {subTab === 'scripts' && (
        <div className="omnimux-social-auto-layout">
          <div className="omnimux-social-auto-wrap">
            {scripts.length === 0 ? (
              <EmptyState title={loading ? t('autoLoadingText') : t('autoScriptEmpty')} />
            ) : (
              scripts.map((script) => (
                <section
                  key={script.id}
                  className="omnimux-social-auto-script-card"
                  data-script-id={script.id}
                >
                  <div className="omnimux-social-auto-script-head">
                    <div>
                      <h2 className="omnimux-social-auto-script-title">
                        <PlatformBadge platform={script.platform} size={20} shape="rounded" />
                        <span>{script.name}</span>
                      </h2>
                    </div>
                    <span className="omnimux-social-auto-mono">{`v${script.version}`}</span>
                  </div>
                  <p className="omnimux-social-auto-script-desc">{script.description}</p>
                  <div className="omnimux-social-auto-meta-row">
                    <span>{t('autoScriptTagMobile')}</span>
                    <span>{t('autoScriptZeroLlm')}</span>
                    <span className="omnimux-social-auto-mono">{script.id}</span>
                  </div>
                  <div className="omnimux-social-auto-actions-row">
                    <Button variant="primary" size="sm" onClick={() => setConfigOpen(true)}>
                      {t('autoConfigureWarmup')}
                    </Button>
                    <Button variant="secondary" size="sm" onClick={() => setContractScript(script)}>
                      {t('autoViewContract')}
                    </Button>
                  </div>
                </section>
              ))
            )}
          </div>

          <aside className="omnimux-social-auto-telemetry" aria-label={t('autoStatScheduler')}>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoStatScripts')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {t('autoUnitCount').replace('{n}', String(telemetry?.scriptCount ?? scripts.length))}
              </span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoStatDevices')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {t('autoUnitDevices').replace('{n}', String(readyDeviceCount))}
              </span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoStatScheduler')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {schedulerRunning ? t('autoSchedulerActive') : t('autoSchedulerStopped')}
              </span>
            </div>
            <div className="omnimux-social-auto-telemetry-row">
              <span className="omnimux-social-auto-telemetry-k">{t('autoStatDicts')}</span>
              <span className="omnimux-social-auto-telemetry-v">
                {t('autoUnitCount').replace('{n}', String(telemetry?.dictCount ?? dicts.length))}
              </span>
            </div>
          </aside>
        </div>
      )}

      {subTab === 'browser_warmup' && (
        <div className="omnimux-social-card omnimux-social-card-compact" data-auto-browser-warmup="true">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('riskWarmupCardTitle')}</h2>
            <span className="omnimux-social-muted-tag omnimux-social-table-num">
              {t('autoUnitCount').replace('{n}', String(profiles.length))}
            </span>
          </div>
          {warmupJobs.length === 0 && browserFarms.length === 0 ? (
            <EmptyState
              title={t('riskWarmupEmpty')}
              action={onOpenAccounts ? (
                <Button variant="secondary" size="sm" onClick={onOpenAccounts}>
                  {t('pubGoAccounts')}
                </Button>
              ) : undefined}
              compact
            />
          ) : (
            <div className="omnimux-social-item-list">
              {warmupJobs.map((job) => {
                const pid = job.profile_id || job.profileId || ''
                const isFinished = Boolean(job.finished)
                const isStopped = Boolean(job.stopped)
                return (
                  <div key={`warm:${pid}`} className="omnimux-social-list-row">
                    <div className="omnimux-social-row">
                      <strong>{job.name || pid}</strong>
                      <Badge variant={isStopped ? 'neutral' : isFinished ? 'success' : 'info'}>
                        {isStopped
                          ? t('riskWarmupStoppedBadge')
                          : isFinished
                            ? t('riskWarmupFinishedBadge')
                            : t('riskWarmupRunningBadge')
                                .replace('{done}', String(job.done ?? 0))
                                .replace('{total}', String(job.total ?? 0))}
                      </Badge>
                    </div>
                    {!isFinished && !isStopped && (
                      <Button
                        variant="outline"
                        size="xs"
                        loading={busyId === `warm_stop:${pid}`}
                        onClick={async () => {
                          setBusyId(`warm_stop:${pid}`)
                          try {
                            await api.stopWarmup({ profileId: pid })
                            await reloadAll?.({ silent: true })
                          } catch (err) {
                            notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
                          } finally {
                            setBusyId(null)
                          }
                        }}
                      >
                        {t('riskWarmupStopBtn')}
                      </Button>
                    )}
                  </div>
                )
              })}
              {browserFarms.map((farm) => {
                const farmId = farm.id || ''
                const isPaused = farm.paused === true || farm.status === 'paused'
                const spec = farm.spec || {}
                return (
                  <div key={`farm:${farmId}`} className="omnimux-social-list-row">
                    <div className="omnimux-social-row">
                      <strong>{farm.name || spec.name || farmId}</strong>
                      <Badge variant={isPaused ? 'neutral' : 'success'}>
                        {isPaused ? t('riskFarmPausedBadge') : t('riskFarmActiveBadge')}
                      </Badge>
                    </div>
                    <Button
                      variant="secondary"
                      size="xs"
                      loading={busyId === `farm_pause:${farmId}`}
                      onClick={async () => {
                        setBusyId(`farm_pause:${farmId}`)
                        try {
                          await api.pauseFarm(farmId, !isPaused)
                          await reloadAll?.({ silent: true })
                        } catch (err) {
                          notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
                        } finally {
                          setBusyId(null)
                        }
                      }}
                    >
                      {isPaused ? t('riskFarmResumeBtn') : t('riskFarmPauseBtn')}
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {subTab === 'plans' && (
        plans.length === 0 ? (
          <EmptyState
            title={t('autoPlansEmptyTitle')}
            description={t('autoPlansEmptyDesc')}
            action={
              <Button variant="primary" size="sm" onClick={() => setConfigOpen(true)}>
                {t('autoPlansGoScripts')}
              </Button>
            }
          />
        ) : (
          <div className="omnimux-social-auto-table-scroll">
            <table className="omnimux-social-auto-table">
              <thead>
                <tr>
                  <th>{t('autoPlanColName')}</th>
                  <th>{t('autoPlanColTargets')}</th>
                  <th>{t('autoPlanColSchedule')}</th>
                  <th>{t('autoPlanColBreaker')}</th>
                  <th>{t('autoPlanColStatus')}</th>
                  <th>{t('autoPlanColNextRun')}</th>
                  <th>{t('autoPlanColActions')}</th>
                </tr>
              </thead>
              <tbody>
                {plans.map((plan) => {
                  const statusMeta = resolvePlanStatusBadge(plan.status, t)
                  const busy = busyId === plan.id
                  return (
                    <tr key={plan.id} data-plan-id={plan.id}>
                      <td>
                        <div>{plan.name}</div>
                        <div className="omnimux-social-auto-mono">{plan.id}</div>
                      </td>
                      <td>
                        {t('autoUnitCount').replace('{n}', String((plan.accountIds || []).length))}
                      </td>
                      <td>{formatScheduleSummary(plan.schedule, t)}</td>
                      <td>{`${plan.consecutiveAllFailedBatches || 0} / ${plan.circuitBreakerThreshold || 3}`}</td>
                      <td>
                        <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                      </td>
                      <td>{plan.nextRunAt ? formatDateTime(plan.nextRunAt) : '-'}</td>
                      <td>
                        <div className="omnimux-social-auto-row-actions">
                          {plan.status === 'enabled' ? (
                            <Button
                              variant="secondary"
                              size="xs"
                              disabled={busy}
                              onClick={() => void handlePlanAction(plan, 'pause')}
                            >
                              {t('autoPlanActionPause')}
                            </Button>
                          ) : plan.status === 'paused' ? (
                            <Button
                              variant="secondary"
                              size="xs"
                              disabled={busy}
                              onClick={() => void handlePlanAction(plan, 'resume')}
                            >
                              {t('autoPlanActionResume')}
                            </Button>
                          ) : null}
                          <Button
                            variant="secondary"
                            size="xs"
                            disabled={busy}
                            onClick={() => void handlePlanAction(plan, 'run_now')}
                          >
                            {t('autoPlanActionRunNow')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            onClick={() => setParamsPlan(plan)}
                          >
                            {t('autoPlanActionParams')}
                          </Button>
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            onClick={() => setDeletePlanTarget(plan)}
                          >
                            {t('autoPlanActionDelete')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {subTab === 'runs' && (
        <div className="omnimux-social-auto-wrap">
          <FilterBar
            search={
              <SearchField
                stretch
                value={runSearch}
                placeholder={t('autoRunSearchPlaceholder')}
                onValueChange={setRunSearch}
                onClear={() => setRunSearch('')}
              />
            }
            filters={
              <>
                <DropdownSelect
                  aria-label={t('autoRunFilterStatus')}
                  prefix={t('autoRunFilterStatus')}
                  value={runStatusFilter}
                  options={runStatusOptions}
                  onChange={setRunStatusFilter}
                />
                <DropdownSelect
                  aria-label={t('autoRunFilterTrigger')}
                  prefix={t('autoRunFilterTrigger')}
                  value={runTriggerFilter}
                  options={runTriggerOptions}
                  onChange={setRunTriggerFilter}
                />
              </>
            }
            actions={
              <Button
                variant="secondary"
                size="sm"
                disabled={filteredRuns.length === 0}
                onClick={handleExportCsv}
              >
                {t('autoRunExportCsv')}
              </Button>
            }
          />

          {filteredRuns.length === 0 ? (
            <EmptyState
              title={t('autoRunsEmptyTitle')}
              description={t('autoRunsEmptyDesc')}
            />
          ) : (
            <div className="omnimux-social-auto-table-scroll">
              <table className="omnimux-social-auto-table">
                <thead>
                  <tr>
                    <th>{t('autoRunColId')}</th>
                    <th>{t('autoRunColTrigger')}</th>
                    <th>{t('autoRunColTargets')}</th>
                    <th>{t('autoRunColStatus')}</th>
                    <th>{t('autoRunColStats')}</th>
                    <th>{t('autoRunColTime')}</th>
                    <th>{t('autoRunColActions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRuns.map((run) => {
                    const statusMeta = resolveRunStatusBadge(run.status, t)
                    const stats = aggregateRunStats(run)
                    const retryUsed = Math.max(Number(run.manualRetryCount || 0), Number(run.manualRetriesTriggered || 0))
                    const retryLimitReached = retryUsed >= MAX_MANUAL_RETRIES
                    const firstTask = (run.tasks || [])[0]
                    const acc = firstTask ? accountMap.get(firstTask.accountId) : null
                    const dev = firstTask?.deviceId ? deviceMap.get(firstTask.deviceId) : null
                    const isActive = run.status === 'queued' || run.status === 'running'
                    const busy = busyId === run.id
                    return (
                      <tr key={run.id} data-run-id={run.id}>
                        <td className="omnimux-social-auto-mono">{run.id}</td>
                        <td>{resolveTriggerLabel(run.trigger, t)}</td>
                        <td>{acc?.handle || firstTask?.accountId || '-'}{dev ? ` / ${dev.name}` : ''}</td>
                        <td>
                          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                        </td>
                        <td>
                          {stats.videosWatched + stats.likes + stats.collects > 0
                            ? t('autoStatsSummary')
                                .replace('{w}', String(stats.videosWatched))
                                .replace('{l}', String(stats.likes))
                                .replace('{c}', String(stats.collects))
                            : t('autoStatsEmpty')}
                        </td>
                        <td>{formatDateTime(run.startedAt || run.createdAt)}</td>
                        <td>
                          <div className="omnimux-social-auto-row-actions">
                            <Button
                              variant="secondary"
                              size="xs"
                              onClick={() => setSelectedRunId(run.id)}
                            >
                              {t('autoRunActionDiagnose')}
                            </Button>
                            {isActive && (
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={busy}
                                onClick={() => void handleRunRowAction(run, 'cancel')}
                              >
                                {t('autoRunActionCancel')}
                              </Button>
                            )}
                            {!isActive && run.status !== 'succeeded' && (
                              <Button
                                variant="ghost"
                                size="xs"
                                disabled={busy || retryLimitReached}
                                title={retryLimitReached ? t('autoRunRetryLimitTip') : undefined}
                                onClick={() => void handleRunRowAction(run, 'retry')}
                              >
                                {`${t('autoRunActionRetry')} ${retryUsed}/${MAX_MANUAL_RETRIES}`}
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      <WarmupConfigDrawer
        open={configOpen}
        onClose={() => setConfigOpen(false)}
        accounts={accounts}
        devices={devices}
        dicts={dicts}
        onOpenAccounts={onOpenAccounts}
        onDeviceUpdated={reloadAll}
        onSubmitted={async (targetSubTab) => {
          setSubTab(targetSubTab)
          await refreshData()
        }}
        notify={notify}
        t={t}
      />

      <KeywordDictModal
        open={dictOpen}
        onClose={() => setDictOpen(false)}
        dicts={dicts}
        onChanged={refreshData}
        notify={notify}
        t={t}
      />

      <RunDiagnosisDrawer
        run={selectedRun}
        accounts={accounts}
        devices={devices}
        onClose={() => setSelectedRunId(null)}
        onChanged={refreshData}
        onOpenDeviceScreen={onOpenDeviceScreen}
        notify={notify}
        t={t}
      />

      <ModalDialog
        open={Boolean(contractScript)}
        onClose={() => setContractScript(null)}
        title={t('autoContractTitle')}
        size="lg"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setContractScript(null)}>
            {t('close')}
          </Button>
        }
      >
        <pre className="omnimux-social-auto-code-pre">
          {contractScript ? JSON.stringify(contractScript, null, 2) : ''}
        </pre>
      </ModalDialog>

      <ModalDialog
        open={Boolean(paramsPlan)}
        onClose={() => setParamsPlan(null)}
        title={t('autoPlanParamsTitle')}
        size="md"
        footer={
          <Button variant="secondary" size="sm" onClick={() => setParamsPlan(null)}>
            {t('close')}
          </Button>
        }
      >
        <pre className="omnimux-social-auto-code-pre">
          {paramsPlan ? JSON.stringify(paramsPlan, null, 2) : ''}
        </pre>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(deletePlanTarget)}
        title={t('autoPlanDeleteTitle')}
        message={t('autoPlanDeleteDesc').replace('{name}', deletePlanTarget?.name || '')}
        confirmLabel={t('autoPlanActionDelete')}
        confirmVariant="danger"
        onConfirm={() => {
          if (deletePlanTarget) void handlePlanAction(deletePlanTarget, 'delete')
        }}
        onClose={() => setDeletePlanTarget(null)}
      />
    </div>
  )
}
