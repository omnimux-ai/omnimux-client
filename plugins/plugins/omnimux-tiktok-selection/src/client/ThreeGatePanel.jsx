import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Badge,
  Button,
  CopyButton,
  Drawer,
  DropdownSelect,
  EmptyState,
  InputField,
  ModalDialog,
} from 'dsh-ui-kit'
import { api } from './api.js'

const ACTIVE_TASK_STATUSES = new Set(['queued', 'g1_running', 'g2_running', 'g3_running'])

function isTaskActive(task) {
  return Boolean(task && ACTIVE_TASK_STATUSES.has(task.status))
}

function countRetryableItems(task) {
  if (!task) return 0
  const g3Items = task.gateItems?.g3 || []
  const g2Items = task.gateItems?.g2 || []
  const g3ProductIds = new Set(g3Items.map((entry) => entry.productId))
  const retryable = new Set()
  for (const entry of g3Items) {
    if (entry.conclusion === 'incomplete') retryable.add(entry.productId)
  }
  for (const entry of g2Items) {
    if (entry.conclusion === 'pass' && !g3ProductIds.has(entry.productId)) {
      retryable.add(entry.productId)
    }
  }
  if (retryable.size > 0) return retryable.size
  return Number(task.metrics?.g3?.incomplete || 0)
}

function getStatusMeta(status, t) {
  switch (status) {
    case 'queued':
      return { label: t('gateQueued'), variant: 'neutral' }
    case 'g1_running':
      return { label: t('gateG1Running'), variant: 'info' }
    case 'g2_running':
      return { label: t('gateG2Running'), variant: 'info' }
    case 'g3_running':
      return { label: t('gateG3Running'), variant: 'info' }
    case 'completed':
      return { label: t('gateCompleted'), variant: 'success' }
    case 'stopped':
      return { label: t('gateStopped'), variant: 'warning' }
    case 'failed':
      return { label: t('gateFailed'), variant: 'error' }
    default:
      return { label: status || '—', variant: 'neutral' }
  }
}

function getConclusionMeta(conclusion, t) {
  switch (conclusion) {
    case 'pass':
      return { label: t('conclusionPass'), variant: 'success' }
    case 'fail':
      return { label: t('conclusionFail'), variant: 'error' }
    case 'incomplete':
      return { label: t('conclusionIncomplete'), variant: 'warning' }
    default:
      return { label: conclusion || '—', variant: 'neutral' }
  }
}

function formatSourceLabel(source, t) {
  switch (source) {
    case 'rank':
      return t('sourceRankOption')
    case 'search':
      return t('sourceSearchOption')
    case 'snapshot':
      return t('sourceSnapshotOption')
    default:
      return source || '—'
  }
}

const REASON_CODE_KEY_MAP = {
  G1_METRIC_MISSING: 'reasonG1MetricMissing',
  G1_TOTAL_SALES_HIGH: 'reasonG1TotalSalesHigh',
  G1_TOTAL_SALES_LOW: 'reasonG1TotalSalesLow',
  G1_SALES_7D_LOW: 'reasonG1Sales7dLow',
  G1_SALES_7D_HIGH: 'reasonG1Sales7dHigh',
  G1_CREATORS_HIGH: 'reasonG1CreatorsHigh',
  G1_CREATORS_LOW: 'reasonG1CreatorsLow',
  G1_COMMISSION_LOW: 'reasonG1CommissionLow',
  G1_COMMISSION_HIGH: 'reasonG1CommissionHigh',
  G1_RATING_LOW: 'reasonG1RatingLow',
  G1_AGE_OVER_WINDOW: 'reasonG1AgeOverWindow',
  G1_ACCEL_BASE_LOW: 'reasonG1AccelBaseLow',
  G1_ACCEL_LOW: 'reasonG1LowAccel',
  G1_LOW_ACCEL: 'reasonG1LowAccel',
  G1_PASS: 'reasonG1Pass',
  G2_CHANNEL_DATA_MISSING: 'reasonG2ChannelMissing',
  G2_CARD_RATIO_LOW: 'reasonG2CardRatioLow',
  G2_VIDEO_RATIO_HIGH: 'reasonG2VideoRatioHigh',
  G2_PASS: 'reasonG2Pass',
  G3_RISK_WORD_HIT: 'reasonG3RiskWordHit',
  G3_AI_INVALID_SCHEMA: 'reasonG3AiInvalidSchema',
  G3_AI_ERROR: 'reasonG3AiError',
  G3_RULES_PASS: 'reasonG3RulesPass',
  G3_EXCLUDED_CATEGORY: 'reasonG3ExcludedCategory',
  G3_BRAND_CONFIRMED: 'reasonG3BrandConfirmed',
  G3_PASS: 'reasonG3Pass',
  G3_AI_REJECTED: 'reasonG3AiRejected',
  G3_AI_UNAVAILABLE: 'reasonG3AiUnavailable',
  MANUAL_IGNORED: 'reasonManualIgnored',
  MANUAL_APPROVED: 'reasonManualApproved',
}

function formatReasonCode(code, t) {
  const key = REASON_CODE_KEY_MAP[code]
  return key ? t(key) : code || '—'
}

function formatRiskLabel(riskLevel, t) {
  switch (riskLevel) {
    case 'low':
      return t('riskLow')
    case 'medium':
      return t('riskMedium')
    case 'high':
      return t('riskHigh')
    default:
      return riskLevel || '—'
  }
}

function formatBrandRiskLabel(brandRisk, t) {
  switch (brandRisk) {
    case 'none':
      return t('brandRiskNone')
    case 'suspected':
      return t('brandRiskSuspected')
    case 'confirmed':
      return t('brandRiskConfirmed')
    default:
      return brandRisk || '—'
  }
}

export function ThreeGatePanel({ active = true, overview, t, onNotify, onLibraryChanged }) {
  const [source, setSource] = useState('rank')
  const [region, setRegion] = useState('US')
  const [category, setCategory] = useState('')
  const [keyword, setKeyword] = useState('')
  const [snapshotId, setSnapshotId] = useState('')
  const [showLogs, setShowLogs] = useState(false)
  const [sortField, setSortField] = useState('sales7d')
  const [totalSalesMax, setTotalSalesMax] = useState('50000')
  const [sales7dMin, setSales7dMin] = useState('50')
  const [creatorsMax, setCreatorsMax] = useState('1000')
  const [commissionMin, setCommissionMin] = useState('10')
  const [accelMin, setAccelMin] = useState('1.1')
  const [maxPages, setMaxPages] = useState('3')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [ratingMin, setRatingMin] = useState('4')
  const [listedDaysMax, setListedDaysMax] = useState('180')
  const [accelBase28dMin, setAccelBase28dMin] = useState('28')
  const [g2MinCardRatio, setG2MinCardRatio] = useState('20')
  const [g2MaxVideoRatio, setG2MaxVideoRatio] = useState('0')
  const [maxIngest, setMaxIngest] = useState('50')
  const [concurrency, setConcurrency] = useState('4')
  const [useAiAudit, setUseAiAudit] = useState(true)

  const [dryRunLoading, setDryRunLoading] = useState(false)
  const [dryRunResult, setDryRunResult] = useState(null)
  const [creating, setCreating] = useState(false)

  const [tasks, setTasks] = useState([])
  const [activeTask, setActiveTask] = useState(null)
  const [activeGate, setActiveGate] = useState('g3')
  const [conclusionFilter, setConclusionFilter] = useState('all')
  const [evidenceItem, setEvidenceItem] = useState(null)
  const [controllingTaskId, setControllingTaskId] = useState('')

  const wasPollingRef = useRef(false)
  const wasActiveRef = useRef(active)
  const mountedRef = useRef(true)
  const listSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const pollDetailSeqRef = useRef(0)
  const activeTaskIdRef = useRef(null)
  const pollInFlightRef = useRef(false)
  const isEn = t('allOption') === 'All'

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      listSeqRef.current += 1
      detailSeqRef.current += 1
      pollDetailSeqRef.current += 1
    }
  }, [])

  const regionOptions = useMemo(
    () =>
      (overview?.regions || [{ code: 'US', labelZh: '美国', labelEn: 'United States' }]).map((r) => ({
        value: r.code,
        label: `${isEn ? r.labelEn || r.code : r.labelZh || r.code} (${r.code})`,
      })),
    [overview, isEn],
  )
  const categoryOptions = useMemo(
    () => [{ value: '', label: t('allCategories') }, ...(overview?.categories || []).map((c) => ({ value: c, label: c }))],
    [overview, t],
  )
  const snapshotOptions = useMemo(
    () => [
      { value: '', label: t('unsetSnapshot') },
      ...(overview?.snapshots || []).map((s) => ({ value: s.id, label: `${s.name} (${s.itemCount})` })),
    ],
    [overview, t],
  )

  const refreshTasks = useCallback(
    async (keepActiveId, opts = {}) => {
      const fromPoll = opts?.fromPoll === true
      if (fromPoll && pollInFlightRef.current) return
      if (fromPoll) pollInFlightRef.current = true
      const listSeq = ++listSeqRef.current
      const pollSeq = keepActiveId ? ++pollDetailSeqRef.current : 0
      const startEpoch = detailSeqRef.current
      try {
        const res = await api.listTasks()
        if (!mountedRef.current || listSeq !== listSeqRef.current) return
        const nextTasks = res.tasks || []
        setTasks(nextTasks)
        if (keepActiveId) {
          if (startEpoch !== detailSeqRef.current || activeTaskIdRef.current !== keepActiveId) return
          const detail = await api.getTask(keepActiveId)
          if (
            !mountedRef.current
            || pollSeq !== pollDetailSeqRef.current
            || startEpoch !== detailSeqRef.current
            || activeTaskIdRef.current !== keepActiveId
          ) {
            return
          }
          setActiveTask(detail.task)
        }
      } catch (err) {
        if (!mountedRef.current || listSeq !== listSeqRef.current) return
        onNotify(err?.message || t('loadTasksFailed'), true)
      } finally {
        if (fromPoll) pollInFlightRef.current = false
      }
    },
    [onNotify, t],
  )

  useEffect(() => {
    void refreshTasks(null)
  }, [refreshTasks])

  useEffect(() => {
    if (active && !wasActiveRef.current) {
      void refreshTasks(activeTaskIdRef.current)
    }
    wasActiveRef.current = active
  }, [active, refreshTasks])

  const activeTaskRunning = isTaskActive(activeTask)
  const anyTaskRunning = activeTaskRunning || tasks.some(isTaskActive)

  useEffect(() => {
    if (wasPollingRef.current && !anyTaskRunning) {
      onLibraryChanged?.()
    }
    wasPollingRef.current = anyTaskRunning
  }, [anyTaskRunning, onLibraryChanged])

  useEffect(() => {
    if (!active || !anyTaskRunning) return undefined
    const targetId = activeTask?.id || null
    const timer = setInterval(() => {
      void refreshTasks(targetId, { fromPoll: true })
    }, 2000)
    return () => clearInterval(timer)
  }, [active, anyTaskRunning, activeTask?.id, refreshTasks])

  function buildCriteria() {
    return {
      source,
      region,
      category,
      keyword,
      snapshotId: source === 'snapshot' ? snapshotId || overview?.snapshots?.[0]?.id || '' : snapshotId,
      sortField,
      totalSalesMax: totalSalesMax === '' ? null : Number(totalSalesMax),
      sales7dMin: sales7dMin === '' ? null : Number(sales7dMin),
      creatorsMax: creatorsMax === '' ? null : Number(creatorsMax),
      commissionMin: commissionMin === '' ? null : Number(commissionMin),
      accelMin: accelMin === '' ? null : Number(accelMin),
      maxPages: Number(maxPages) || 3,
      ratingMin: ratingMin === '' ? null : Number(ratingMin),
      listedDaysMax: listedDaysMax === '' ? null : Number(listedDaysMax),
      accelBase28dMin: Number(accelBase28dMin) || 28,
      g2MinCardRatio: Number(g2MinCardRatio) || 0,
      g2MaxVideoRatio: Number(g2MaxVideoRatio) || 0,
      maxIngest: Number(maxIngest) || 50,
      concurrency: Number(concurrency) || 4,
      useAiAudit,
    }
  }

  async function handleDryRun() {
    setDryRunLoading(true)
    try {
      const res = await api.gateDryRun(buildCriteria())
      setDryRunResult(res)
    } catch (err) {
      onNotify(err?.message || t('dryRunFailed'), true)
    } finally {
      setDryRunLoading(false)
    }
  }

  async function handleConfirmCreate() {
    const opEpoch = ++detailSeqRef.current
    setCreating(true)
    try {
      const task = await api.createTask({
        criteria: { ...buildCriteria(), concurrency: Number(concurrency) || 4 },
        estimate: dryRunResult || undefined,
        awaitCompletion: false,
      })
      if (!mountedRef.current) return
      setDryRunResult(null)
      if (opEpoch === detailSeqRef.current) {
        detailSeqRef.current += 1
        activeTaskIdRef.current = task?.id || null
        setActiveTask(task)
        setActiveGate(task?.gateItems?.g3?.length ? 'g3' : task?.gateItems?.g2?.length ? 'g2' : 'g1')
      }
      await refreshTasks(task?.id || activeTaskIdRef.current)
      if (mountedRef.current) onLibraryChanged?.()
    } catch (err) {
      if (mountedRef.current) onNotify(err?.message || t('createTaskFailed'), true)
    } finally {
      if (mountedRef.current) setCreating(false)
    }
  }

  async function handleOpenTask(id) {
    const opEpoch = ++detailSeqRef.current
    try {
      const res = await api.getTask(id)
      if (!mountedRef.current || opEpoch !== detailSeqRef.current) return
      activeTaskIdRef.current = res.task?.id || id
      setActiveTask(res.task)
      setActiveGate(res.task.gateItems?.g3?.length ? 'g3' : res.task.gateItems?.g2?.length ? 'g2' : 'g1')
    } catch (err) {
      if (!mountedRef.current || opEpoch !== detailSeqRef.current) return
      onNotify(err?.message || t('loadTaskDetailFailed'), true)
    }
  }

  async function handleTaskControl(taskId, action, extra = {}) {
    const opEpoch = ++detailSeqRef.current
    setControllingTaskId(taskId)
    try {
      const payload = action === 'clone_run' || action === 'retry_incomplete'
        ? { action, awaitCompletion: false, ...extra }
        : { action, ...extra }
      const res = await api.controlTask(taskId, payload)
      if (!mountedRef.current) return
      if (res.task && opEpoch === detailSeqRef.current) {
        detailSeqRef.current += 1
        activeTaskIdRef.current = res.task.id || taskId
        setActiveTask(res.task)
      }
      await refreshTasks(opEpoch === detailSeqRef.current - 1 ? (res.task?.id || taskId) : activeTaskIdRef.current)
      if (mountedRef.current) onLibraryChanged?.()
    } catch (err) {
      if (mountedRef.current && opEpoch === detailSeqRef.current) {
        onNotify(err?.message || t('opFailed'), true)
      }
    } finally {
      if (mountedRef.current) setControllingTaskId((cur) => (cur === taskId ? '' : cur))
    }
  }

  const gateRows = useMemo(() => {
    const raw = activeTask?.gateItems?.[activeGate] || []
    if (conclusionFilter === 'all') return raw
    return raw.filter((item) => item.conclusion === conclusionFilter)
  }, [activeTask, activeGate, conclusionFilter])

  const evidenceSignals = useMemo(() => {
    if (!evidenceItem) return []
    const raw = evidenceItem.evidence && typeof evidenceItem.evidence === 'object' ? evidenceItem.evidence : {}
    return Object.entries(raw)
      .filter(([, val]) => val !== undefined && val !== null && typeof val !== 'object')
      .map(([k, val]) => ({ key: k, value: String(val) }))
  }, [evidenceItem])

  const activeStatusMeta = activeTask ? getStatusMeta(activeTask.status, t) : null

  return (
    <div className="omnimux-ttsel-stack-16">
      <div className="omnimux-ttsel-card">
        <div className="omnimux-ttsel-grid">
          <div className="omnimux-ttsel-field">
            <span className="omnimux-ttsel-label">{t('dataSourceLabel')}</span>
            <DropdownSelect
              aria-label={t('dataSourceLabel')}
              value={source}
              options={[
                { value: 'rank', label: t('sourceRankOption') },
                { value: 'search', label: t('sourceSearchOption') },
                { value: 'snapshot', label: t('sourceSnapshotOption') },
              ]}
              onChange={setSource}
            />
          </div>
          <div className="omnimux-ttsel-field">
            <span className="omnimux-ttsel-label">{t('regionLabel')}</span>
            <DropdownSelect aria-label={t('regionLabel')} value={region} options={regionOptions} onChange={setRegion} />
          </div>
          {source === 'search' && (
            <InputField label={t('keywordLabel')} value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder={t('keywordPlaceholder')} />
          )}
          {source === 'snapshot' && (
            <div className="omnimux-ttsel-field">
              <span className="omnimux-ttsel-label">{t('selectSnapshotPlaceholder')}</span>
              <DropdownSelect aria-label={t('selectSnapshotPlaceholder')} value={snapshotId} options={snapshotOptions} onChange={setSnapshotId} />
            </div>
          )}
          <div className="omnimux-ttsel-field">
            <span className="omnimux-ttsel-label">{t('categoryLabel')}</span>
            <DropdownSelect aria-label={t('categoryLabel')} value={category} options={categoryOptions} onChange={setCategory} />
          </div>
          <InputField label={t('totalSalesMaxLabel')} value={totalSalesMax} onChange={(e) => setTotalSalesMax(e.target.value)} suffix={t('unitPieces')} />
          <InputField label={t('sales7dMinLabel')} value={sales7dMin} onChange={(e) => setSales7dMin(e.target.value)} suffix={t('unitPieces')} />
          <InputField label={t('creatorsMaxLabel')} value={creatorsMax} onChange={(e) => setCreatorsMax(e.target.value)} suffix={t('unitCreators')} />
          <InputField label={t('commissionMinLabel')} value={commissionMin} onChange={(e) => setCommissionMin(e.target.value)} suffix="%" />
          <InputField label={t('accelMinLabel')} value={accelMin} onChange={(e) => setAccelMin(e.target.value)} suffix={t('unitTimes')} />
          <InputField label={t('maxPagesLabel')} value={maxPages} onChange={(e) => setMaxPages(e.target.value)} suffix={t('unitPages')} />
        </div>

        {showAdvanced && (
          <div className="omnimux-ttsel-grid">
            <InputField label={t('ratingMinLabel')} value={ratingMin} onChange={(e) => setRatingMin(e.target.value)} />
            <InputField label={t('listedDaysMaxLabel')} value={listedDaysMax} onChange={(e) => setListedDaysMax(e.target.value)} suffix={t('unitDays')} />
            <InputField label={t('accelBase28dLabel')} value={accelBase28dMin} onChange={(e) => setAccelBase28dMin(e.target.value)} suffix={t('unitPieces')} />
            <InputField label={t('g2CardMinLabel')} value={g2MinCardRatio} onChange={(e) => setG2MinCardRatio(e.target.value)} suffix="%" />
            <InputField label={t('g2VideoMaxLabel')} value={g2MaxVideoRatio} onChange={(e) => setG2MaxVideoRatio(e.target.value)} suffix="%" />
            <InputField label={t('maxIngestLabel')} value={maxIngest} onChange={(e) => setMaxIngest(e.target.value)} suffix={t('unitItems')} />
            <label className="omnimux-ttsel-check-row omnimux-ttsel-check-end">
              <input type="checkbox" checked={useAiAudit} onChange={(e) => setUseAiAudit(e.target.checked)} />
              <span>{t('enableG3AiAudit')}</span>
            </label>
          </div>
        )}

        <div className="omnimux-ttsel-row">
          <Button variant="primary" loading={dryRunLoading} onClick={handleDryRun}>
            {t('dryRunEstimate')}
          </Button>
          <Button variant="ghost" onClick={() => setShowAdvanced((v) => !v)}>
            {showAdvanced ? t('collapseAdvanced') : t('moreConditions')}
          </Button>
        </div>
      </div>

      {activeTask && (
        <div className="omnimux-ttsel-card">
          <div className="omnimux-ttsel-row">
            <strong>{activeTask.id}</strong>
            <Badge variant={activeStatusMeta.variant}>{activeStatusMeta.label}</Badge>
            <div className="omnimux-ttsel-row-end">
              {isTaskActive(activeTask) && (
                <Button size="sm" variant="danger" onClick={() => handleTaskControl(activeTask.id, 'stop')}>
                  {t('stopTask')}
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={() => refreshTasks(activeTask.id)}>
                {t('refresh')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={isTaskActive(activeTask) || controllingTaskId === activeTask.id || countRetryableItems(activeTask) === 0}
                onClick={() => handleTaskControl(activeTask.id, 'retry_incomplete')}
              >
                {t('retryIncomplete')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => handleTaskControl(activeTask.id, 'clone_run')}>
                {t('cloneAndRun')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  detailSeqRef.current += 1
                  activeTaskIdRef.current = null
                  setActiveTask(null)
                }}
              >
                {t('backToList')}
              </Button>
            </div>
          </div>

          <div className="omnimux-ttsel-stepper" role="tablist" aria-label={t('funnelStepsAria')}>
            <div className="omnimux-ttsel-step">
              <strong>{t('stepStartTitle')}</strong>
              <div className="omnimux-ttsel-step-metrics">
                <span>{formatSourceLabel(activeTask.criteria?.source, t)}</span>
                <span>{activeTask.criteria?.region}</span>
                <span>{activeTask.metrics?.fetchedPages ?? 0} {t('unitPages')}</span>
              </div>
            </div>
            {[
              { id: 'g1', title: t('stepG1Title'), m: activeTask.metrics?.g1 },
              { id: 'g2', title: t('stepG2Title'), m: activeTask.metrics?.g2 },
              { id: 'g3', title: t('stepG3Title'), m: activeTask.metrics?.g3 },
            ].map((stage) => (
              <Button
                key={stage.id}
                variant="ghost"
                className="omnimux-ttsel-step omnimux-ttsel-step-btn"
                data-active={activeGate === stage.id ? 'true' : 'false'}
                onClick={() => setActiveGate(stage.id)}
              >
                <strong>{stage.title}</strong>
                <span className="omnimux-ttsel-step-metrics">
                  <span>{t('inputLabel')} {stage.m?.input ?? 0}</span>
                  <span>{t('conclusionPass')} {stage.m?.pass ?? 0}</span>
                  <span>{t('conclusionFail')} {stage.m?.fail ?? 0}</span>
                  {(stage.m?.incomplete ?? 0) > 0 && (
                    <span>{t('conclusionIncomplete')} {stage.m.incomplete}</span>
                  )}
                </span>
              </Button>
            ))}
            <div className="omnimux-ttsel-step">
              <strong>{t('stepIngestTitle')}</strong>
              <div className="omnimux-ttsel-step-metrics">
                <span>{t('ingestedCountPrefix')}{activeTask.metrics?.ingestedCount ?? 0}</span>
              </div>
            </div>
          </div>

          <div className="omnimux-ttsel-details">
            <div className="omnimux-ttsel-row">
              <Button
                size="sm"
                variant="ghost"
                aria-expanded={showLogs}
                onClick={() => setShowLogs((prev) => !prev)}
              >
                {t('execLogs')}
              </Button>
              {showLogs && (activeTask.logs || []).length > 0 && (
                <div className="omnimux-ttsel-row-end">
                  <CopyButton text={(activeTask.logs || []).join('\n')} />
                </div>
              )}
            </div>
            {showLogs && (
              <div className="omnimux-ttsel-log">{(activeTask.logs || []).join('\n') || t('noLogsYet')}</div>
            )}
          </div>

          <div className="omnimux-ttsel-row">
            <strong>{activeGate.toUpperCase()} {t('gateDetailsSuffix')}</strong>
            <DropdownSelect
              aria-label={t('filterConclusionAria')}
              value={conclusionFilter}
              options={[
                { value: 'all', label: t('conclusionAll') },
                { value: 'pass', label: t('conclusionOnlyPass') },
                { value: 'fail', label: t('conclusionOnlyFail') },
                { value: 'incomplete', label: t('conclusionOnlyIncomplete') },
              ]}
              onChange={setConclusionFilter}
            />
          </div>

          <div className="omnimux-ttsel-table-wrap">
            <table className="omnimux-ttsel-table">
              <thead>
                <tr>
                  <th>{t('colConclusion')}</th>
                  <th>{t('colProduct')}</th>
                  <th>{t('colReasonCode')}</th>
                  <th>{t('colReasonSummary')}</th>
                  <th>{t('colKeyMetrics')}</th>
                  <th>{t('colActions')}</th>
                </tr>
              </thead>
              <tbody>
                {gateRows.map((row) => {
                  const conclusionMeta = getConclusionMeta(row.conclusion, t)
                  return (
                    <tr key={row.id}>
                      <td>
                        {row.conclusion === 'pass' ? (
                          <span className="omnimux-ttsel-status-ok">{conclusionMeta.label}</span>
                        ) : (
                          <Badge variant={conclusionMeta.variant}>{conclusionMeta.label}</Badge>
                        )}
                      </td>
                      <td>
                        <div className="omnimux-ttsel-prod-cell">
                          <div className="omnimux-ttsel-title-clamp">{row.title}</div>
                        </div>
                      </td>
                      <td>{formatReasonCode(row.reasonCode, t)}</td>
                      <td>{row.shortReason}</td>
                      <td className="omnimux-ttsel-num">
                        {activeGate === 'g1'
                          ? `${t('sales7dShort')} ${row.metrics?.sales7d ?? '—'}  ${row.metrics?.accelRatio ?? '—'}x`
                          : activeGate === 'g2'
                            ? `${row.metrics?.productCardRatio ?? '—'}% / ${row.metrics?.videoRatio ?? '—'}%`
                            : `${formatRiskLabel(row.metrics?.riskLevel, t)} / ${formatBrandRiskLabel(row.metrics?.brandRisk, t)}`}
                      </td>
                      <td>
                        <div className="omnimux-ttsel-row">
                          <Button size="sm" variant="secondary" onClick={() => setEvidenceItem(row)}>
                            {t('viewEvidence')}
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() =>
                              handleTaskControl(activeTask.id, 'override_row', {
                                itemId: row.id,
                                rowAction: row.conclusion === 'pass' ? 'ignore' : 'force_pass',
                              })
                            }
                          >
                            {row.conclusion === 'pass' ? t('actionIgnore') : t('actionForcePass')}
                          </Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="omnimux-ttsel-card">
        <div className="omnimux-ttsel-row">
          <strong>{t('tasksListTitle')} ({tasks.length})</strong>
          <div className="omnimux-ttsel-row-end">
            <Button size="sm" variant="secondary" onClick={() => refreshTasks(activeTask?.id)}>
              {t('refresh')}
            </Button>
          </div>
        </div>
        {tasks.length === 0 ? (
          <EmptyState title={t('noTasksYet')} />
        ) : (
          <div className="omnimux-ttsel-table-wrap">
            <table className="omnimux-ttsel-table">
              <thead>
                <tr>
                  <th>{t('colTaskId')}</th>
                  <th>{t('colStatus')}</th>
                  <th>G1</th>
                  <th>G2</th>
                  <th>G3</th>
                  <th>{t('colIngestCount')}</th>
                  <th>{t('dataSourceLabel')}</th>
                  <th>{t('regionLabel')}</th>
                  <th>{t('colStartTime')}</th>
                  <th>{t('colActions')}</th>
                </tr>
              </thead>
              <tbody>
                {tasks.map((task) => {
                  const statusMeta = getStatusMeta(task.status, t)
                  const active = isTaskActive(task)
                  return (
                    <tr key={task.id}>
                      <td className="omnimux-ttsel-num">
                        <Button size="sm" variant="ghost" onClick={() => handleOpenTask(task.id)}>
                          {task.id}
                        </Button>
                      </td>
                      <td>
                        {task.status === 'completed' ? (
                          <span className="omnimux-ttsel-status-ok">{statusMeta.label}</span>
                        ) : (
                          <Badge variant={statusMeta.variant}>{statusMeta.label}</Badge>
                        )}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {task.metrics?.g1?.pass ?? 0}/{task.metrics?.g1?.input ?? 0}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {task.metrics?.g2?.pass ?? 0}/{task.metrics?.g2?.input ?? 0}
                      </td>
                      <td className="omnimux-ttsel-num">
                        {task.metrics?.g3?.pass ?? 0}/{task.metrics?.g3?.input ?? 0}
                      </td>
                      <td className="omnimux-ttsel-num">{task.metrics?.ingestedCount ?? 0}</td>
                      <td>{formatSourceLabel(task.criteria?.source, t)}</td>
                      <td>{task.criteria?.region}</td>
                      <td className="omnimux-ttsel-num">
                        {new Date(task.startedAt).toLocaleString(isEn ? 'en-US' : 'zh-CN')}
                      </td>
                      <td>
                        <div className="omnimux-ttsel-row">
                          <Button size="sm" variant="secondary" onClick={() => handleOpenTask(task.id)}>
                            {t('viewTask')}
                          </Button>
                          {active ? (
                            <Button size="sm" variant="danger" onClick={() => handleTaskControl(task.id, 'stop')}>
                              {t('stopTask')}
                            </Button>
                          ) : (
                            <Button size="sm" variant="ghost" onClick={() => handleTaskControl(task.id, 'clone_run')}>
                              {t('rerunTask')}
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

      <ModalDialog
        open={Boolean(active && dryRunResult)}
        onClose={() => setDryRunResult(null)}
        title={t('confirmCreateTaskTitle')}
        size="lg"
        footer={
          <div className="omnimux-ttsel-row">
            <Button variant="secondary" onClick={() => setDryRunResult(null)}>
              {t('cancel')}
            </Button>
            <Button variant="primary" loading={creating} onClick={handleConfirmCreate}>
              {t('confirmCreateTask')}
            </Button>
          </div>
        }
      >
        {dryRunResult && (
          <div className="omnimux-ttsel-stack-14">
            <div className="omnimux-ttsel-kv-grid">
              <div className="omnimux-ttsel-kv">
                <span className="omnimux-ttsel-kv-k">{t('matchedTotalLabel')}</span>
                <span className="omnimux-ttsel-kv-v">{dryRunResult.matchedTotal}</span>
              </div>
              <div className="omnimux-ttsel-kv">
                <span className="omnimux-ttsel-kv-k">{t('maxProcessLabel')}</span>
                <span className="omnimux-ttsel-kv-v">{dryRunResult.maxProcessCount}</span>
              </div>
            </div>
            <div className="omnimux-ttsel-table-wrap">
              <table className="omnimux-ttsel-table omnimux-ttsel-table-compact">
                <thead>
                  <tr>
                    <th>{t('stageHeader')}</th>
                    <th>{t('maxCallsHeader')}</th>
                    <th>{t('noteHeader')}</th>
                  </tr>
                </thead>
                <tbody>
                  {(dryRunResult.stages || []).map((st) => (
                    <tr key={st.stage}>
                      <td>{st.stage}</td>
                      <td className="omnimux-ttsel-num">{st.maxCalls}</td>
                      <td>{st.unitCostNote}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <InputField label={t('concurrencyLabel')} value={concurrency} onChange={(e) => setConcurrency(e.target.value)} />
            <div className="omnimux-ttsel-label">{dryRunResult.summary}</div>
          </div>
        )}
      </ModalDialog>

      <Drawer
        open={Boolean(active && evidenceItem)}
        onClose={() => setEvidenceItem(null)}
        title={
          evidenceItem
            ? `${evidenceItem.gate.toUpperCase()} ${t('evidenceTitleSuffix')} ${evidenceItem.productId}`
            : t('evidenceDrawerFallback')
        }
        width={560}
      >
        {evidenceItem && (
          <div className="omnimux-ttsel-stack-14">
            <div className="omnimux-ttsel-kv-grid">
              <div className="omnimux-ttsel-kv">
                <span className="omnimux-ttsel-kv-k">{t('colConclusion')}</span>
                <span className="omnimux-ttsel-kv-v">
                  {getConclusionMeta(evidenceItem.conclusion, t).label}
                </span>
              </div>
              <div className="omnimux-ttsel-kv">
                <span className="omnimux-ttsel-kv-k">{t('colReasonCode')}</span>
                <span className="omnimux-ttsel-kv-v">{formatReasonCode(evidenceItem.reasonCode, t)}</span>
              </div>
            </div>
            {evidenceItem.detailReason && (
              <div className="omnimux-ttsel-card">
                <span className="omnimux-ttsel-label">{t('evidenceDetailLabel')}</span>
                <div>{evidenceItem.detailReason}</div>
              </div>
            )}
            {evidenceSignals.length > 0 && (
              <div className="omnimux-ttsel-card">
                <span className="omnimux-ttsel-label">{t('evidenceSignalsLabel')}</span>
                <div className="omnimux-ttsel-kv-list">
                  {evidenceSignals.map((sig) => (
                    <div key={sig.key} className="omnimux-ttsel-kv">
                      <span className="omnimux-ttsel-kv-k">{sig.key}</span>
                      <span className="omnimux-ttsel-kv-v">{sig.value}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            <details className="omnimux-ttsel-details">
              <summary>{t('rawEvidence')}</summary>
              <div className="omnimux-ttsel-evidence-pre">{JSON.stringify(evidenceItem.evidence || {}, null, 2)}</div>
            </details>
          </div>
        )}
      </Drawer>
    </div>
  )
}
