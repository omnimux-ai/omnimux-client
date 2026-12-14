import { useEffect, useMemo, useState } from 'react'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconCheckOutline16,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { formatDateTime } from './analytics/format.js'
import { api } from './api.js'
import { buildPlatformSelectOptions, PlatformBadge, resolvePlatformInfo } from './platforms.js'

function riskStageBadge(stage, t) {
  switch (stage) {
    case 'active':
      return <Badge variant="success">{t('riskStageActive')}</Badge>
    case 'warming':
      return <Badge variant="info">{t('riskStageWarming')}</Badge>
    case 'new':
      return <Badge variant="neutral">{t('riskStageNew')}</Badge>
    case 'cooling':
      return <Badge variant="warning">{t('riskStageCooling')}</Badge>
    case 'restricted':
      return <Badge variant="error">{t('riskStageRestricted')}</Badge>
    default:
      return <Badge variant="neutral">{stage}</Badge>
  }
}

function parseEpochMs(raw) {
  if (raw === null || raw === undefined || raw === '') return null
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null
  const trimmed = String(raw).trim()
  if (!trimmed) return null
  if (/^\d+$/.test(trimmed)) {
    const n = Number(trimmed)
    return Number.isFinite(n) ? n : null
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function resolveCooldownDeadlineMs(item, snapshotAtMs) {
  const relMsRaw = item?.retryAfterMs ?? item?.cooldownRemainingMs
  if (relMsRaw !== null && relMsRaw !== undefined && Number.isFinite(Number(relMsRaw))) {
    const relMs = Number(relMsRaw)
    return relMs > 0 ? snapshotAtMs + relMs : 0
  }
  const tsMs = parseEpochMs(item?.cooldownUntil ?? item?.openUntil ?? item?.exitBreakerUntil)
  return tsMs ?? 0
}

function formatCooldownMmSs(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const AUDIT_EVENT_META = {
  manual_override: { zh: '人工覆盖解封', en: 'Manual override', variant: 'warning' },
  circuit_breaker_opened: { zh: '触发出口熔断', en: 'Circuit breaker opened', variant: 'error' },
  breaker_opened: { zh: '触发出口熔断', en: 'Circuit breaker opened', variant: 'error' },
  write_failure_backoff: { zh: '进入退避冷却', en: 'Cooldown started', variant: 'warning' },
  cooldown_started: { zh: '进入退避冷却', en: 'Cooldown started', variant: 'warning' },
  recovery_probe_passed: { zh: '恢复探针通过', en: 'Recovery probe passed', variant: 'success' },
  probe_passed: { zh: '恢复探针通过', en: 'Recovery probe passed', variant: 'success' },
  probe_ok: { zh: '恢复探针通过', en: 'Recovery probe passed', variant: 'success' },
  recovery_probe_failed: { zh: '恢复探针失败', en: 'Recovery probe failed', variant: 'error' },
  probe_failed: { zh: '恢复探针失败', en: 'Recovery probe failed', variant: 'error' },
  recovery_restored: { zh: '账号恢复正常', en: 'Account recovered', variant: 'success' },
  clear_exit_lock: { zh: '释放并发锁', en: 'Lock released', variant: 'neutral' },
  lock_released: { zh: '释放并发锁', en: 'Lock released', variant: 'neutral' },
  stage_changed: { zh: '风控阶段变更', en: 'Stage changed', variant: 'info' },
  preset_changed: { zh: '切换风控预设', en: 'Risk preset changed', variant: 'info' },
  write_success: { zh: '发布写入成功', en: 'Publish write succeeded', variant: 'success' },
}

const AUDIT_REASON_MAP = {
  manual_lock_release: { zh: '人工释放并发锁', en: 'Manual lock release' },
  lock_not_present: { zh: '锁已释放', en: 'Lock already released' },
  publish_succeeded: { zh: '发布成功', en: 'Publish succeeded' },
  probe_unhealthy: { zh: '会话状态异常', en: 'Session unhealthy' },
  'consecutive failures': { zh: '连续失败触发', en: 'Consecutive failures' },
  healthy: { zh: '会话正常', en: 'Session healthy' },
  risk_challenge: { zh: '平台风控验证', en: 'Platform risk challenge' },
  write_failed: { zh: '写入操作失败', en: 'Write failed' },
}

function resolveAuditEventInfo(entry, isEn) {
  const rawType = String(entry?.type || entry?.action || '').trim()
  const known = AUDIT_EVENT_META[rawType]
  if (known) {
    return {
      rawType,
      label: isEn ? known.en : known.zh,
      variant: known.variant,
    }
  }
  return {
    rawType,
    label: isEn ? 'Risk event' : '风控事件',
    variant: 'neutral',
  }
}

function resolveAuditCallerLabel(caller, isEn) {
  if (caller === 'ui') return isEn ? 'Owner UI' : '界面操作'
  if (caller === 'system') return isEn ? 'System' : '系统'
  if (caller === 'agent') return isEn ? 'Agent' : 'AI 代理'
  return caller || (isEn ? 'System' : '系统')
}

function resolveAuditReason(entry, isEn) {
  const raw = String(entry?.reason || '').trim()
  if (raw) {
    const mapped = AUDIT_REASON_MAP[raw.toLowerCase()]
    if (mapped) return isEn ? mapped.en : mapped.zh
    return raw
  }
  if (entry?.stage) return entry.stage
  if (entry?.exitKey) return entry.exitKey
  return ''
}

export function RiskGuardTab({
  riskOverview,
  stageVisible = true,
  t,
  notify,
  reloadAll,
}) {
  const [search, setSearch] = useState('')
  const [platformFilter, setPlatformFilter] = useState('all')
  const [stageFilter, setStageFilter] = useState('all')
  const [busyKey, setBusyKey] = useState(null)
  const [overrideTarget, setOverrideTarget] = useState(null)
  const [overrideStage, setOverrideStage] = useState('warming')
  const [overrideReason, setOverrideReason] = useState('')
  const [overrideClearBreaker, setOverrideClearBreaker] = useState(false)
  const [releaseLockTarget, setReleaseLockTarget] = useState(null)
  const [snapshotAt, setSnapshotAt] = useState(() => Date.now())
  const [nowMs, setNowMs] = useState(() => Date.now())

  const isEn = t('tabRisk') === 'Risk Guard'
  const accounts = riskOverview?.accounts || []
  const activeBreakers = riskOverview?.activeBreakers || []
  const activeLocks = riskOverview?.activeLocks || []
  const auditLog = riskOverview?.auditLog || []
  const summary = riskOverview?.summary || {}
  const activePreset = riskOverview?.activePreset || 'balanced'
  const presetDefinitions = Array.isArray(riskOverview?.presets) && riskOverview.presets.length > 0
    ? riskOverview.presets
    : [
        { id: 'conservative', activeQuota: { maxWritesPerHour: 4, maxWritesPerDay: 12 } },
        { id: 'balanced', activeQuota: { maxWritesPerHour: 8, maxWritesPerDay: 24 } },
        { id: 'high_volume', activeQuota: { maxWritesPerHour: 15, maxWritesPerDay: 50 } },
      ]
  const presetLabelKeys = {
    conservative: 'riskPresetConservative',
    balanced: 'riskPresetBalanced',
    high_volume: 'riskPresetHighVolume',
  }

  useEffect(() => {
    const ts = Date.now()
    setSnapshotAt(ts)
    setNowMs(ts)
  }, [riskOverview])

  useEffect(() => {
    if (!stageVisible) {
      setReleaseLockTarget(null)
      setOverrideTarget(null)
    }
  }, [stageVisible])

  const hasActiveCooldown = useMemo(() => {
    for (const breaker of activeBreakers) {
      if (resolveCooldownDeadlineMs(breaker, snapshotAt) > nowMs) return true
    }
    for (const acc of accounts) {
      if (resolveCooldownDeadlineMs(acc, snapshotAt) > nowMs) return true
    }
    return false
  }, [activeBreakers, accounts, snapshotAt, nowMs])

  useEffect(() => {
    if (!hasActiveCooldown) return undefined
    const timer = setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => clearInterval(timer)
  }, [hasActiveCooldown])

  const accountById = useMemo(
    () => new Map(accounts.map((acc) => [acc.accountId, acc])),
    [accounts],
  )

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((item) => {
      if (platformFilter !== 'all' && item.platform !== platformFilter) return false
      if (stageFilter !== 'all' && item.stage !== stageFilter) return false
      if (q) {
        const pInfo = resolvePlatformInfo(item.platform)
        const hay = `${item.handle} ${item.platform} ${pInfo.label} ${item.exitKey || ''} ${item.stage} ${item.lastFailureReason || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [accounts, platformFilter, stageFilter, search])

  const activeCount = summary.active ?? 0
  const coolingCount = summary.cooling ?? 0
  const restrictedCount = summary.restricted ?? 0
  const openBreakersCount = summary.openBreakers ?? activeBreakers.length

  const platformFilterOptions = useMemo(() => buildPlatformSelectOptions(t('filterAll')), [t])

  const stageFilterOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'new', label: t('riskStageNew') },
    { value: 'warming', label: t('riskStageWarming') },
    { value: 'active', label: t('riskStageActive') },
    { value: 'cooling', label: t('riskStageCooling') },
    { value: 'restricted', label: t('riskStageRestricted') },
  ]
  const overrideStageOptions = [
    { value: 'warming', label: t('riskStageWarming') },
    { value: 'active', label: t('riskStageActive') },
    { value: 'new', label: t('riskStageNew') },
  ]

  const runOp = async (key, fn, { onSuccess } = {}) => {
    setBusyKey(key)
    try {
      const res = await fn()
      await reloadAll?.({ silent: true })
      onSuccess?.(res)
      return res
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
      return null
    } finally {
      setBusyKey(null)
    }
  }

  const handleRunProbe = async (item) => {
    setBusyKey(`probe:${item.accountId}`)
    try {
      const res = await api.runRiskProbe({ accountId: item.accountId })
      await reloadAll?.({ silent: true })
      if (res && res.ok === false) {
        const reason = res.probe?.reason || res.error || res.reason || res.message || t('errorOperation')
        notify?.(t('riskProbeFailErr').replace('{reason}', String(reason)), true)
        return
      }
      notify?.(t('riskProbeOkMsg'), false)
    } catch (err) {
      notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyKey(null)
    }
  }

  const hasActiveFilters = search.trim() !== '' || platformFilter !== 'all' || stageFilter !== 'all'
  const resetFilters = () => {
    setSearch('')
    setPlatformFilter('all')
    setStageFilter('all')
  }

  const canConfirmOverride = overrideReason.trim().length > 0 && busyKey !== 'override'

  return (
    <>
      <div className="omnimux-social-summary-strip" aria-label={t('tabRisk')}>
        <span className="omnimux-social-summary-item">
          <span>{t('riskKpiActive')}</span>
          <strong>{activeCount}</strong>
        </span>
        {coolingCount > 0 && (
          <span className="omnimux-social-summary-item" data-tone="warn">
            <span>{t('riskKpiCooling')}</span>
            <strong>{coolingCount}</strong>
          </span>
        )}
        {restrictedCount > 0 && (
          <span className="omnimux-social-summary-item" data-tone="error">
            <span>{t('riskKpiRestricted')}</span>
            <strong>{restrictedCount}</strong>
          </span>
        )}
        {openBreakersCount > 0 && (
          <span className="omnimux-social-summary-item" data-tone="error">
            <span>{t('riskKpiBreakers')}</span>
            <strong>{openBreakersCount}</strong>
          </span>
        )}
      </div>

      <div className="omnimux-social-card omnimux-social-card-compact" data-risk-presets="true">
        <div className="omnimux-social-card-head">
          <h2 className="omnimux-social-card-title">{t('riskPresetsTitle')}</h2>
          <Badge variant="info" data-risk-active-preset={activePreset}>
            {t(presetLabelKeys[activePreset] || 'riskPresetBalanced')}
          </Badge>
        </div>
        <div className="omnimux-social-risk-preset-grid">
          {presetDefinitions.map((preset) => {
            const isActive = preset.id === activePreset
            const q = preset.activeQuota || {}
            const quotaText = `${q.maxWritesPerHour ?? '—'}/h ${q.maxWritesPerDay ?? '—'}/d`
            return (
              <div
                key={preset.id}
                className="omnimux-social-risk-preset-card"
                data-risk-preset={preset.id}
                data-active={isActive ? 'true' : 'false'}
              >
                <div className="omnimux-social-row">
                  <strong className="omnimux-social-activity-title">
                    {t(presetLabelKeys[preset.id] || preset.id)}
                  </strong>
                  {isActive && <Badge variant="success">{t('riskPresetActiveTag')}</Badge>}
                </div>
                <span className="omnimux-social-subline omnimux-social-mono">{quotaText}</span>
                <Button
                  variant={isActive ? 'secondary' : 'primary'}
                  size="xs"
                  data-risk-preset-btn={preset.id}
                  disabled={isActive || (Boolean(busyKey) && busyKey.startsWith('apply_preset:'))}
                  loading={busyKey === `apply_preset:${preset.id}`}
                  onClick={() => void runOp(`apply_preset:${preset.id}`, () => api.applyRiskPreset({ preset: preset.id }))}
                >
                  {isActive ? t('riskPresetInUse') : t('riskPresetApply')}
                </Button>
              </div>
            )
          })}
        </div>
      </div>

      <FilterBar
        className="omnimux-social-filterbar"
        left={
          <>
            <SearchField
              value={search}
              placeholder={t('riskSearchPlaceholder')}
              onValueChange={setSearch}
            />
            <div className="omnimux-social-filterbar-group">
              <DropdownSelect
                value={platformFilter}
                options={platformFilterOptions}
                onChange={setPlatformFilter}
                prefix={t('filterPrefixPlatform')}
                aria-label={t('colPlatform')}
              />
              <DropdownSelect
                value={stageFilter}
                options={stageFilterOptions}
                onChange={setStageFilter}
                prefix={t('filterPrefixRisk')}
                aria-label={t('colStatus')}
              />
            </div>
          </>
        }
      />

      {activeBreakers.length === 0 && activeLocks.length === 0 ? (
        <div className="omnimux-social-card omnimux-social-card-compact">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('riskBreakersTitle')}</h2>
            <span className="omnimux-social-subline">{t('riskNoBreakers')}</span>
          </div>
        </div>
      ) : (
        <div className="omnimux-social-card">
          <div className="omnimux-social-card-head">
            <span className="omnimux-social-row">
              <h2 className="omnimux-social-card-title">{t('riskBreakersTitle')}</h2>
              <Badge variant={activeBreakers.length > 0 ? 'error' : 'warning'}>
                {activeBreakers.length + activeLocks.length}
              </Badge>
            </span>
          </div>
          <div className="omnimux-social-item-list">
            {activeBreakers.map((breaker) => {
              const deadlineMs = resolveCooldownDeadlineMs(breaker, snapshotAt)
              const remainingMs = Math.max(0, deadlineMs - nowMs)
              const formattedOpenUntil = formatDateTime(breaker.openUntil)
              return (
                <div key={`breaker:${breaker.exitKey}`} className="omnimux-social-list-row">
                  <div className="omnimux-social-row">
                    <Badge variant="error">{breaker.exitKey}</Badge>
                    <span className="omnimux-social-subline">{breaker.reason}</span>
                  </div>
                  {remainingMs > 0 ? (
                    <span className="omnimux-social-cooldown-pill" title={breaker.openUntil || ''}>
                      {t('riskCooldownRemaining').replace('{time}', formatCooldownMmSs(remainingMs))}
                    </span>
                  ) : (
                    <span className="omnimux-social-muted-tag omnimux-social-mono" title={breaker.openUntil || ''}>
                      {formattedOpenUntil !== '—' ? formattedOpenUntil : breaker.openUntil}
                    </span>
                  )}
                </div>
              )
            })}
            {activeLocks.map((lock) => (
              <div key={`lock:${lock.exitKey}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="warning">{lock.exitKey}</Badge>
                  <span className="omnimux-social-subline omnimux-social-mono" title={lock.taskId}>
                    {lock.taskId}
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  loading={busyKey === `lock:${lock.exitKey}`}
                  onClick={() => setReleaseLockTarget(lock)}
                >
                  {t('riskReleaseLock')}
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="omnimux-social-section">
        <div className="omnimux-social-section-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('riskAccountsTitle')}</h2>
            <span className="omnimux-social-muted-tag">{filteredAccounts.length}</span>
          </span>
        </div>

        {filteredAccounts.length === 0 ? (
          hasActiveFilters && accounts.length > 0 ? (
            <EmptyState
              title={t('filteredEmptyTitle')}
              description={t('filteredEmptyDesc')}
              action={(
                <Button variant="primary" size="sm" onClick={resetFilters}>
                  {t('clearFilters')}
                </Button>
              )}
            />
          ) : (
            <EmptyState
              title={t('emptyAccountsTitle')}
              description={t('emptyAccountsDesc')}
            />
          )
        ) : (
          <div className="omnimux-social-card-grid">
            {filteredAccounts.map((item) => {
              const pInfo = resolvePlatformInfo(item.platform)
              const quota = item.quota || {}
              const deadlineMs = resolveCooldownDeadlineMs(item, snapshotAt)
              const remainingMs = Math.max(0, deadlineMs - nowMs)
              return (
                <div key={item.accountId} className="omnimux-social-card">
                  <div className="omnimux-social-card-head">
                    <span className="omnimux-social-card-title">
                      <PlatformBadge platform={item.platform} size={18} shape="rounded" />
                      <span>{item.handle}</span>
                      <span className="omnimux-social-muted-tag">{pInfo.label}</span>
                    </span>
                    <div className="omnimux-social-row">
                      {remainingMs > 0 && (
                        <span className="omnimux-social-cooldown-pill">
                          {t('riskCooldownRemaining').replace('{time}', formatCooldownMmSs(remainingMs))}
                        </span>
                      )}
                      {riskStageBadge(item.stage, t)}
                    </div>
                  </div>

                  <div className="omnimux-social-kv-list">
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('colProxy')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-mono" title={item.exitKey}>
                        {item.exitKey}
                      </span>
                    </div>
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskQuotaLabel')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-table-num">
                        {`${quota.writesLastHour ?? 0}/${quota.maxWritesPerHour ?? 0} | ${quota.writesLastDay ?? 0}/${quota.maxWritesPerDay ?? 0}`}
                      </span>
                    </div>
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskProbeLabel')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-table-num">
                        {`${item.recoveryProbesPassed ?? 0}/${item.recoveryProbesRequired ?? 3}`}
                      </span>
                    </div>
                  </div>

                  {item.lastFailureReason && (
                    <div className="omnimux-social-subline">{item.lastFailureReason}</div>
                  )}

                  <div className="omnimux-social-row">
                    <Button
                      variant="secondary"
                      size="xs"
                      loading={busyKey === `probe:${item.accountId}`}
                      onClick={() => void handleRunProbe(item)}
                    >
                      {t('riskRunProbe')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setOverrideStage('warming')
                        setOverrideReason('')
                        setOverrideClearBreaker(false)
                        setOverrideTarget(item)
                      }}
                    >
                      {t('riskManualOverride')}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <details className="omnimux-social-disclosure">
        <summary>
          <span className="omnimux-social-row">
            <span>{t('riskAuditTitle')}</span>
            {auditLog.length > 0 && (
              <span className="omnimux-social-muted-tag">{auditLog.length}</span>
            )}
          </span>
        </summary>
        <div className="omnimux-social-disclosure-body">
          {auditLog.length === 0 ? (
            <div className="omnimux-social-subline">{t('riskAuditEmpty')}</div>
          ) : (
            <div className="omnimux-social-item-list">
              {auditLog.map((entry) => {
                const eventInfo = resolveAuditEventInfo(entry, isEn)
                const callerLabel = resolveAuditCallerLabel(entry.caller, isEn)
                const reasonText = resolveAuditReason(entry, isEn)
                const targetAccount = entry.accountId ? (accountById.get(entry.accountId)?.handle || entry.accountId) : ''
                const formattedAt = formatDateTime(entry.at)
                return (
                  <div key={entry.id} className="omnimux-social-list-row">
                    <div className="omnimux-social-row">
                      <Badge variant={eventInfo.variant} title={eventInfo.rawType}>
                        {eventInfo.label}
                      </Badge>
                      <span className="omnimux-social-muted-tag">{callerLabel}</span>
                      {targetAccount && (
                        <span className="omnimux-social-kv-v" title={targetAccount}>
                          {targetAccount}
                        </span>
                      )}
                      {entry.exitKey && (
                        <span className="omnimux-social-muted-tag omnimux-social-mono" title={entry.exitKey}>
                          {entry.exitKey}
                        </span>
                      )}
                      {reasonText && (
                        <span className="omnimux-social-subline" title={reasonText}>
                          {reasonText}
                        </span>
                      )}
                    </div>
                    <span className="omnimux-social-muted-tag omnimux-social-mono omnimux-social-table-num" title={entry.at || ''}>
                      {formattedAt !== '—' ? formattedAt : entry.at}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </details>

      <ConfirmModal
        open={Boolean(releaseLockTarget)}
        onClose={() => setReleaseLockTarget(null)}
        title={t('riskReleaseLockTitle')}
        message={t('riskReleaseLockDesc').replace('{key}', releaseLockTarget?.exitKey || '')}
        confirmVariant="danger"
        confirmLabel={t('riskReleaseLockConfirm')}
        cancelLabel={t('cancel')}
        confirmLoading={Boolean(releaseLockTarget && busyKey === `lock:${releaseLockTarget.exitKey}`)}
        onConfirm={() => {
          const target = releaseLockTarget
          if (!target) return
          void runOp(`lock:${target.exitKey}`, async () => {
            const res = await api.clearRiskLock({ exitKey: target.exitKey, confirm: true })
            if (res && res.ok === false) {
              throw new Error(res.message || res.error || t('errorOperation'))
            }
            setReleaseLockTarget(null)
            return res
          })
        }}
      />

      <ModalDialog
        open={Boolean(overrideTarget)}
        onClose={() => {
          if (busyKey !== 'override') setOverrideTarget(null)
        }}
        title={t('riskOverrideTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              disabled={busyKey === 'override'}
              onClick={() => setOverrideTarget(null)}
            >
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'override'}
              disabled={!canConfirmOverride}
              onClick={() => {
                const target = overrideTarget
                if (!target) return
                void runOp('override', async () => {
                  const res = await api.manualRiskOverride({
                    accountId: target.accountId,
                    exitKey: target.exitKey,
                    stage: overrideStage,
                    reason: overrideReason.trim(),
                    confirm: true,
                    clearExitBreaker: Boolean(overrideClearBreaker),
                  })
                  if (res && res.ok === false) {
                    throw new Error(res.message || res.error || t('errorOperation'))
                  }
                  setOverrideTarget(null)
                  return res
                })
              }}
            >
              {t('riskOverrideConfirm')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-subline">{t('riskOverrideDesc')}</div>
          {overrideTarget && (
            <div className="omnimux-social-kv">
              <span className="omnimux-social-kv-k">{t('colAccount')}</span>
              <span className="omnimux-social-kv-v">{overrideTarget.handle}</span>
            </div>
          )}
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('riskOverrideTargetStage')}</label>
            <DropdownSelect
              value={overrideStage}
              options={overrideStageOptions}
              onChange={setOverrideStage}
              aria-label={t('riskOverrideTargetStage')}
            />
            <div className="omnimux-social-subline">{t('riskOverrideTargetHint')}</div>
          </div>
          <InputField
            label={t('riskOverrideReasonLabel')}
            placeholder={t('riskOverrideReasonPlaceholder')}
            required
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
          />
          <label
            className="omnimux-social-drawer-select-all"
            data-checked={overrideClearBreaker ? 'true' : 'false'}
          >
            <input
              type="checkbox"
              className="omnimux-social-account-input"
              checked={overrideClearBreaker}
              disabled={busyKey === 'override'}
              onChange={(e) => setOverrideClearBreaker(e.target.checked)}
            />
            <span className="omnimux-social-account-check-box" aria-hidden="true">
              {overrideClearBreaker ? <IconCheckOutline16 size={11} /> : null}
            </span>
            <span>{t('riskClearBreakerLabel')}</span>
          </label>
        </div>
      </ModalDialog>
    </>
  )
}
