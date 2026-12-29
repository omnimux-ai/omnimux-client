import { useEffect, useMemo, useRef, useState } from 'react'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives'
import {
  Badge,
  Button,
  ConfirmModal,
  DropdownSelect,
  EmptyState,
  FilterBar,
  IconButton,
  IconCheckOutline16,
  IconEllipsisOutline16,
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
      return <span className="omnimux-social-muted-tag">{t('riskStageActive')}</span>
    case 'warming':
      return <span className="omnimux-social-muted-tag">{t('riskStageWarming')}</span>
    case 'new':
      return <span className="omnimux-social-muted-tag">{t('riskStageNew')}</span>
    case 'cooling':
      return <Badge variant="warning">{t('riskStageCooling')}</Badge>
    case 'restricted':
      return <Badge variant="error">{t('riskStageRestricted')}</Badge>
    default:
      return <span className="omnimux-social-muted-tag">{stage}</span>
  }
}

export function parseStrictInt(raw, min, max) {
  const str = String(raw ?? '').trim()
  if (!/^\d+$/.test(str)) return null
  const n = Number(str)
  if (!Number.isInteger(n) || n < min || n > max) return null
  return n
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
  const writeMs = parseEpochMs(item?.cooldownUntil ?? item?.openUntil ?? item?.exitBreakerUntil) ?? 0
  const readMs = parseEpochMs(item?.readCooldownUntil) ?? 0
  return Math.max(writeMs, readMs)
}

function formatCooldownMmSs(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
}

const AUDIT_EVENT_META = {
  manual_override: { key: 'riskAuditEvManualOverride', variant: 'warning' },
  circuit_breaker_opened: { key: 'riskAuditEvBreakerOpened', variant: 'error' },
  breaker_opened: { key: 'riskAuditEvBreakerOpened', variant: 'error' },
  write_failure_backoff: { key: 'riskAuditEvCooldown', variant: 'warning' },
  cooldown_started: { key: 'riskAuditEvCooldown', variant: 'warning' },
  recovery_probe_passed: { key: 'riskAuditEvProbeOk', variant: 'success' },
  probe_passed: { key: 'riskAuditEvProbeOk', variant: 'success' },
  probe_ok: { key: 'riskAuditEvProbeOk', variant: 'success' },
  recovery_probe_failed: { key: 'riskAuditEvProbeFail', variant: 'error' },
  probe_failed: { key: 'riskAuditEvProbeFail', variant: 'error' },
  recovery_restored: { key: 'riskAuditEvRecovered', variant: 'success' },
  clear_exit_lock: { key: 'riskAuditEvLockReleased', variant: 'neutral' },
  lock_released: { key: 'riskAuditEvLockReleased', variant: 'neutral' },
  stage_changed: { key: 'riskAuditEvStageChanged', variant: 'info' },
  preset_changed: { key: 'riskAuditEvPresetChanged', variant: 'info' },
  write_success: { key: 'riskAuditEvWriteSuccess', variant: 'success' },
  read_risk_backoff: { key: 'riskAuditEvReadRisk', variant: 'warning' },
  captcha_detected: { key: 'riskAuditEvCaptcha', variant: 'error' },
  verification_required: { key: 'riskAuditEvVerifyRequired', variant: 'warning' },
  exit_ip_lock_enabled: { key: 'riskAuditEvExitIpLockOn', variant: 'info' },
  exit_ip_lock_disabled: { key: 'riskAuditEvExitIpLockOff', variant: 'warning' },
  exit_ip_lock_rebound: { key: 'riskAuditEvExitIpLockRebind', variant: 'warning' },
  profile_locale_aligned: { key: 'riskAuditEvAlignLocale', variant: 'success' },
  warmup_started: { key: 'riskAuditEvWarmupStarted', variant: 'info' },
  warmup_stopped: { key: 'riskAuditEvWarmupStopped', variant: 'neutral' },
  farm_created: { key: 'riskAuditEvFarmCreated', variant: 'info' },
  farm_paused: { key: 'riskAuditEvFarmPaused', variant: 'warning' },
  farm_resumed: { key: 'riskAuditEvFarmResumed', variant: 'success' },
  farm_deleted: { key: 'riskAuditEvFarmDeleted', variant: 'warning' },
}

function renderPurityBadge(purity, t) {
  if (!purity || !purity.kind) return null
  const score = String(purity.score ?? 0)
  switch (purity.kind) {
    case 'mobile':
      return <Badge variant="success">{t('riskPurityMobile').replace('{score}', score)}</Badge>
    case 'residential':
      return <Badge variant="success">{t('riskPurityResidential').replace('{score}', score)}</Badge>
    case 'residential_isp':
      return <Badge variant="success">{t('riskPurityResidentialIsp').replace('{score}', score)}</Badge>
    case 'datacenter':
      return <Badge variant="warning">{t('riskPurityDatacenter').replace('{score}', score)}</Badge>
    default:
      return <Badge variant="neutral">{t('riskPurityUnknown').replace('{score}', score)}</Badge>
  }
}

function renderConsistencyBadge(level, t) {
  if (level === 'high') return <Badge variant="error">{t('riskConsistencyHigh')}</Badge>
  if (level === 'warn') return <Badge variant="warning">{t('riskConsistencyWarn')}</Badge>
  return <Badge variant="success">{t('riskConsistencyPass')}</Badge>
}

const AUDIT_REASON_MAP = {
  manual_lock_release: 'riskAuditReasonManualLock',
  lock_not_present: 'riskAuditReasonLockGone',
  publish_succeeded: 'riskAuditReasonPublishOk',
  probe_unhealthy: 'riskAuditReasonProbeUnhealthy',
  'consecutive failures': 'riskAuditReasonConsecutiveFail',
  healthy: 'riskAuditReasonHealthy',
  risk_challenge: 'riskAuditReasonChallenge',
  write_failed: 'riskAuditReasonWriteFailed',
}

function resolveAuditEventInfo(entry, t) {
  const rawType = String(entry?.type || entry?.action || '').trim()
  const known = AUDIT_EVENT_META[rawType]
  if (known) {
    return {
      rawType,
      label: t(known.key),
      variant: known.variant,
    }
  }
  return {
    rawType,
    label: t('riskAuditEvDefault'),
    variant: 'neutral',
  }
}

function resolveAuditCallerLabel(caller, t) {
  if (caller === 'ui') return t('riskAuditCallerManual')
  if (caller === 'system') return t('riskAuditCallerSystem')
  if (caller === 'agent') return t('riskAuditCallerAgent')
  return caller || t('riskAuditCallerSystem')
}

function resolveAuditReason(entry, t) {
  const raw = String(entry?.reason || '').trim()
  if (raw) {
    const mappedKey = AUDIT_REASON_MAP[raw.toLowerCase()]
    if (mappedKey) return t(mappedKey)
    return raw
  }
  if (entry?.stage) return entry.stage
  if (entry?.exitKey) return entry.exitKey
  return ''
}

export function RiskGuardTab({
  riskOverview,
  profiles = [],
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
  const [unlockExitTarget, setUnlockExitTarget] = useState(null)
  const [warmupOpen, setWarmupOpen] = useState(false)
  const [farmOpen, setFarmOpen] = useState(false)
  const [deleteFarmTarget, setDeleteFarmTarget] = useState(null)
  const [warmProfileIds, setWarmProfileIds] = useState([])
  const [warmUrlsText, setWarmUrlsText] = useState('')
  const [warmDwellMin, setWarmDwellMin] = useState('8')
  const [warmDwellMax, setWarmDwellMax] = useState('25')
  const [farmName, setFarmName] = useState('')
  const [farmDays, setFarmDays] = useState('7')
  const [farmAtOnce, setFarmAtOnce] = useState('2')
  const [farmSitesMin, setFarmSitesMin] = useState('3')
  const [farmSitesMax, setFarmSitesMax] = useState('6')
  const [warmFormError, setWarmFormError] = useState('')
  const [farmFormError, setFarmFormError] = useState('')
  const [snapshotAt, setSnapshotAt] = useState(() => Date.now())
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [openMenuAccountId, setOpenMenuAccountId] = useState(null)
  const menuTriggerRefs = useRef(new Map())

  const accounts = riskOverview?.accounts || []
  const activeBreakers = riskOverview?.activeBreakers || []
  const activeLocks = riskOverview?.activeLocks || []
  const collisionClusters = riskOverview?.collisionClusters || []
  const consistencySummary = riskOverview?.consistencySummary || {}
  const personaDiversity = riskOverview?.personaDiversity || null
  const warmupJobs = riskOverview?.warmupJobs || []
  const farms = riskOverview?.farms || []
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
  const activePresetLabel = t(presetLabelKeys[activePreset] || activePreset)
  const activeWarmupCount = warmupJobs.length + farms.length
  const [warmupDisclosureOpen, setWarmupDisclosureOpen] = useState(() => activeWarmupCount > 0)

  useEffect(() => {
    if (activeWarmupCount > 0) {
      setWarmupDisclosureOpen(true)
    }
  }, [activeWarmupCount])

  useEffect(() => {
    const ts = Date.now()
    setSnapshotAt(ts)
    setNowMs(ts)
  }, [riskOverview])

  useEffect(() => {
    if (!stageVisible) {
      setReleaseLockTarget(null)
      setUnlockExitTarget(null)
      setWarmupOpen(false)
      setFarmOpen(false)
      setDeleteFarmTarget(null)
      setOverrideTarget(null)
      setOpenMenuAccountId(null)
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
  const passCount = consistencySummary.pass ?? accounts.filter((a) => (a.consistency?.level || 'pass') === 'pass').length
  const warnCount = consistencySummary.warn ?? accounts.filter((a) => a.consistency?.level === 'warn').length
  const highCount = consistencySummary.high ?? accounts.filter((a) => a.consistency?.level === 'high').length
  const lockedCount = consistencySummary.lockedCount ?? accounts.filter((a) => a.strictExitIpLock).length
  const datacenterAccounts = accounts.filter((a) => a.ipPurity?.isDatacenter)
  const driftAccounts = accounts.filter((a) => a.consistency?.checks?.some((c) => c.id === 'exit_ip_drift_lock' && c.level === 'high'))
  const hasDiversityWarn = Boolean(personaDiversity?.concentrationWarning)
  const totalCollisionAlerts = collisionClusters.length + driftAccounts.length + datacenterAccounts.length + (hasDiversityWarn ? 1 : 0)

  const toggleWarmProfile = (pid) => {
    setWarmProfileIds((prev) => (prev.includes(pid) ? prev.filter((id) => id !== pid) : [...prev, pid]))
  }

  const parseWarmUrls = () => warmUrlsText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

  const openWarmupModal = async () => {
    setWarmProfileIds(profiles.slice(0, 1).map((p) => p.id).filter(Boolean))
    setWarmFormError('')
    setWarmupOpen(true)
    if (!warmUrlsText.trim()) {
      try {
        const res = await api.getWarmDefaults()
        if (Array.isArray(res?.urls) && res.urls.length > 0) {
          setWarmUrlsText(res.urls.join('\n'))
        }
      } catch (err) {
        notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    }
  }

  const openFarmModal = async () => {
    setWarmProfileIds(profiles.slice(0, 1).map((p) => p.id).filter(Boolean))
    setFarmFormError('')
    setFarmOpen(true)
    if (!warmUrlsText.trim()) {
      try {
        const res = await api.getWarmDefaults()
        if (Array.isArray(res?.urls) && res.urls.length > 0) {
          setWarmUrlsText(res.urls.join('\n'))
        }
      } catch (err) {
        notify?.(err instanceof Error ? err.message : t('errorOperation'), true)
      }
    }
  }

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

  const hasRiskAlerts = coolingCount > 0 || restrictedCount > 0 || openBreakersCount > 0

  return (
    <>
      {(accounts.length > 0 || hasRiskAlerts) && (
        <div className="omnimux-social-risk-summary-row">
          <div className="omnimux-social-summary-strip" data-risk-kpi-strip="true" aria-label={t('tabRisk')}>
            {(passCount > 0 || !hasRiskAlerts) && (
              <span className="omnimux-social-summary-item">
                <span>{t('riskKpiPass')}</span>
                <strong>{passCount}</strong>
              </span>
            )}
            {warnCount > 0 && (
              <span className="omnimux-social-summary-item" data-tone="warn">
                <span>{t('riskKpiWarn')}</span>
                <strong>{warnCount}</strong>
              </span>
            )}
            {highCount > 0 && (
              <span className="omnimux-social-summary-item" data-tone="error">
                <span>{t('riskKpiHigh')}</span>
                <strong>{highCount}</strong>
              </span>
            )}
            {lockedCount > 0 && (
              <span className="omnimux-social-summary-item">
                <span>{t('riskKpiLocked')}</span>
                <strong>{lockedCount}</strong>
              </span>
            )}
            {personaDiversity && personaDiversity.concentrationWarning && (
              <span
                className="omnimux-social-summary-item"
                data-risk-kpi-diversity="true"
                data-tone="warn"
              >
                <span>{t('riskKpiDiversity')}</span>
                <strong>{`${personaDiversity.uniquePersonasUsed}/${personaDiversity.totalProfiles}`}</strong>
              </span>
            )}
            {openBreakersCount > 0 && (
              <span className="omnimux-social-summary-item" data-tone="error">
                <span>{t('riskKpiBreakers')}</span>
                <strong>{openBreakersCount}</strong>
              </span>
            )}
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
            {activeCount > 0 && hasRiskAlerts && (
              <span className="omnimux-social-summary-item">
                <span>{t('riskKpiActive')}</span>
                <strong>{activeCount}</strong>
              </span>
            )}
          </div>
          <span className="omnimux-social-muted-tag" data-risk-current-preset="true">
            {t('riskCurrentPresetSummary').replace('{name}', activePresetLabel)}
          </span>
        </div>
      )}

      {totalCollisionAlerts > 0 && (
        <div
          className="omnimux-social-card omnimux-social-risk-alert-card"
          data-risk-alerts-card="true"
          data-has-high={collisionClusters.length > 0 || driftAccounts.length > 0 ? 'true' : 'false'}
        >
          <div className="omnimux-social-card-head">
            <span className="omnimux-social-row">
              <h2 className="omnimux-social-card-title">{t('riskCollisionCardTitle')}</h2>
              <Badge variant={collisionClusters.length > 0 || driftAccounts.length > 0 ? 'error' : 'warning'}>
                {totalCollisionAlerts}
              </Badge>
            </span>
            <span className="omnimux-social-subline">{t('riskCollisionHint')}</span>
          </div>
          <div className="omnimux-social-item-list">
            {collisionClusters.map((cluster) => (
              <div key={cluster.id} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="error">{t('riskCollisionTag')}</Badge>
                  <strong>{resolvePlatformInfo(cluster.platform).label}</strong>
                  <span className="omnimux-social-mono">{cluster.exitKey}</span>
                  <span className="omnimux-social-subline">
                    {cluster.accounts.map((a) => a.handle).join(', ')}
                  </span>
                </div>
                <Badge variant="error">{t('riskCollisionBlocked')}</Badge>
              </div>
            ))}
            {driftAccounts.map((acc) => (
              <div key={`drift:${acc.accountId}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="error">{t('riskDriftTag')}</Badge>
                  <strong>{acc.handle}</strong>
                  <span className="omnimux-social-mono">
                    {`${acc.boundExitIp || '—'} -> ${acc.exitIp || '—'}`}
                  </span>
                </div>
                <Badge variant="error">{t('riskDriftLocked')}</Badge>
              </div>
            ))}
            {datacenterAccounts.map((acc) => (
              <div key={`dc:${acc.accountId}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="warning">{t('riskDatacenterTag')}</Badge>
                  <strong>{acc.handle}</strong>
                  <span className="omnimux-social-mono">{acc.ipPurity?.reason || acc.exitIp || ''}</span>
                </div>
                <Badge variant="warning">{t('riskDatacenterHint')}</Badge>
              </div>
            ))}
            {hasDiversityWarn && (
              <div className="omnimux-social-list-row" data-risk-diversity-alert="true">
                <div className="omnimux-social-row">
                  <Badge variant="warning">{t('riskDiversityWarnTag')}</Badge>
                  <strong>{personaDiversity.topPersonaId || '—'}</strong>
                  <span className="omnimux-social-subline">
                    {t('riskDiversityWarnDesc').replace('{count}', String(personaDiversity.topPersonaCount ?? personaDiversity.totalProfiles))}
                  </span>
                </div>
                <Badge variant="warning">{t('riskConsistencyWarn')}</Badge>
              </div>
            )}
          </div>
        </div>
      )}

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

      {(activeBreakers.length > 0 || activeLocks.length > 0) && (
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
                    <span className="omnimux-social-kv-v omnimux-social-mono">{breaker.exitKey}</span>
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
                  <span className="omnimux-social-kv-v omnimux-social-mono">{lock.exitKey}</span>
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
              const showProbeRow = item.stage === 'cooling' || item.stage === 'restricted' || remainingMs > 0
              const showVerifyPrimary = Boolean(item.verificationUrl && item.profileId)
              const showAlignPrimary = Boolean(!showVerifyPrimary && item.alignable && item.profileId)
              const isCardMenuOpen = Boolean(stageVisible && openMenuAccountId === item.accountId)
              const cardMenuItems = []
              if (showVerifyPrimary && item.alignable && item.profileId) {
                cardMenuItems.push({
                  id: 'align_locale',
                  label: t('riskAlignLocaleBtn'),
                  disabled: busyKey === `align:${item.accountId}`,
                })
              }
              if (item.strictExitIpLock) {
                cardMenuItems.push({
                  id: 'unlock_exit_ip',
                  label: t('riskUnlockExitIpBtn'),
                  disabled: busyKey === `unlock_exit:${item.accountId}`,
                })
              } else if (item.exitIp) {
                cardMenuItems.push({
                  id: 'lock_exit_ip',
                  label: t('riskLockExitIpBtn'),
                  disabled: busyKey === `lock_exit:${item.accountId}`,
                })
              }
              cardMenuItems.push({
                id: 'probe',
                label: t('riskRunProbe'),
                disabled: busyKey === `probe:${item.accountId}`,
              })
              cardMenuItems.push({ type: 'separator', id: 'sep_override' })
              cardMenuItems.push({
                id: 'manual_override',
                label: t('riskManualOverride'),
                danger: true,
              })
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
                      {(item.consistency?.level === 'warn' || item.consistency?.level === 'high') && renderConsistencyBadge(item.consistency.level, t)}
                      {item.strictExitIpLock && (
                        <Badge variant="info" data-exit-lock-badge={item.accountId}>
                          {t('riskExitLockedBadge')}
                        </Badge>
                      )}
                      {item.activeWarmupFarm && (
                        <Badge variant="warning" data-cold-start-lock-badge={item.accountId}>
                          {t('riskColdStartLockBadge')}
                        </Badge>
                      )}
                      {riskStageBadge(item.stage, t)}
                    </div>
                  </div>

                  <div className="omnimux-social-kv-list">
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskExitIpLabel')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-mono" title={item.exitKey}>
                        {item.exitIp ? `${item.exitIp}${item.exitCountry ? ` (${item.exitCountry})` : ''}` : item.exitKey}
                      </span>
                    </div>
                    {item.strictExitIpLock && item.boundExitIp && (
                      <div className="omnimux-social-kv">
                        <span className="omnimux-social-kv-k">{t('riskBoundIpLabel')}</span>
                        <span className="omnimux-social-kv-v omnimux-social-mono">{item.boundExitIp}</span>
                      </div>
                    )}
                    {item.ipPurity?.kind && (
                      <div className="omnimux-social-kv">
                        <span className="omnimux-social-kv-k">{t('riskPurityLabel')}</span>
                        <span className="omnimux-social-kv-v">{renderPurityBadge(item.ipPurity, t)}</span>
                      </div>
                    )}
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskQuotaLabel')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-table-num">
                        {t('riskAccountQuotaSummary')
                          .replace('{h}', String(quota.writesLastHour ?? 0))
                          .replace('{hMax}', String(quota.maxWritesPerHour ?? 0))
                          .replace('{d}', String(quota.writesLastDay ?? 0))
                          .replace('{dMax}', String(quota.maxWritesPerDay ?? 0))}
                      </span>
                    </div>
                    {showProbeRow && (
                      <div className="omnimux-social-kv">
                        <span className="omnimux-social-kv-k">{t('riskProbeLabel')}</span>
                        <span className="omnimux-social-kv-v omnimux-social-table-num">
                          {`${item.recoveryProbesPassed ?? 0}/${item.recoveryProbesRequired ?? 3}`}
                        </span>
                      </div>
                    )}
                    {(() => {
                      const readCdMs = parseEpochMs(item.readCooldownUntil)
                      if (!readCdMs || readCdMs <= nowMs) return null
                      return (
                        <div className="omnimux-social-kv">
                          <span className="omnimux-social-kv-k">{t('riskReadCooldownLabel')}</span>
                          <span className="omnimux-social-kv-v omnimux-social-mono omnimux-social-table-num">
                            {formatCooldownMmSs(readCdMs - nowMs)}
                          </span>
                        </div>
                      )
                    })()}
                  </div>

                  {item.consistency && item.consistency.level !== 'pass' && (
                    <div className="omnimux-social-risk-issues">
                      {item.consistency.checks
                        .filter((c) => c && (c.level === 'high' || c.level === 'warn'))
                        .slice(0, 3)
                        .map((c) => (
                          <div key={c.id}>{c.message}</div>
                        ))}
                    </div>
                  )}

                  {item.lastFailureReason && (
                    <div className="omnimux-social-subline">{item.lastFailureReason}</div>
                  )}

                  <div className="omnimux-social-risk-card-footer">
                    <div className="omnimux-social-row">
                      {showVerifyPrimary ? (
                        <Button
                          variant="primary"
                          size="xs"
                          data-risk-go-verify-btn={item.accountId}
                          loading={busyKey === `verify:${item.accountId}`}
                          onClick={() => void runOp(`verify:${item.accountId}`, () => api.launchAccountBrowser(item.accountId, { url: item.verificationUrl }))}
                        >
                          {t('riskGoVerifyBtn')}
                        </Button>
                      ) : showAlignPrimary ? (
                        <Button
                          variant="primary"
                          size="xs"
                          data-align-locale-btn={item.accountId}
                          loading={busyKey === `align:${item.accountId}`}
                          onClick={() => void runOp(`align:${item.accountId}`, () => api.alignRiskLocale({ accountId: item.accountId }))}
                        >
                          {t('riskAlignLocaleBtn')}
                        </Button>
                      ) : !showProbeRow ? (
                        <span className="omnimux-social-muted-tag">{t('riskCardHealthyStatus')}</span>
                      ) : null}
                    </div>
                    <Menu
                      open={isCardMenuOpen}
                      portal
                      dense
                      align="end"
                      anchorRef={{ current: menuTriggerRefs.current.get(item.accountId) || null }}
                      returnFocus={() => menuTriggerRefs.current.get(item.accountId) || null}
                      items={cardMenuItems}
                      onSelect={(actionId) => {
                        setOpenMenuAccountId(null)
                        if (actionId === 'align_locale') {
                          void runOp(`align:${item.accountId}`, () => api.alignRiskLocale({ accountId: item.accountId }))
                        } else if (actionId === 'lock_exit_ip') {
                          void runOp(`lock_exit:${item.accountId}`, () => api.setExitIpLock({ accountId: item.accountId, enabled: true, exitIp: item.exitIp }))
                        } else if (actionId === 'unlock_exit_ip') {
                          setUnlockExitTarget(item)
                        } else if (actionId === 'probe') {
                          void handleRunProbe(item)
                        } else if (actionId === 'manual_override') {
                          setOverrideStage('warming')
                          setOverrideReason('')
                          setOverrideClearBreaker(false)
                          setOverrideTarget(item)
                        }
                      }}
                      onClose={() => setOpenMenuAccountId(null)}
                      anchor={(
                        <IconButton
                          ref={(node) => {
                            if (node) menuTriggerRefs.current.set(item.accountId, node)
                            else menuTriggerRefs.current.delete(item.accountId)
                          }}
                          variant="ghost"
                          size="xs"
                          staticScale
                          data-risk-card-menu={item.accountId}
                          aria-label={t('riskMoreActions')}
                          aria-haspopup="menu"
                          aria-expanded={isCardMenuOpen}
                          onClick={() => setOpenMenuAccountId((prev) => (prev === item.accountId ? null : item.accountId))}
                        >
                          <IconEllipsisOutline16 size={15} />
                        </IconButton>
                      )}
                    />
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      <details className="omnimux-social-disclosure" data-risk-presets="true">
        <summary>
          <span className="omnimux-social-row">
            <span>{t('riskPresetsTitle')}</span>
            <span className="omnimux-social-muted-tag">
              {t('riskCurrentPresetSummary').replace('{name}', activePresetLabel)}
            </span>
          </span>
        </summary>
        <div className="omnimux-social-disclosure-body">
          <div className="omnimux-social-risk-preset-grid">
            {presetDefinitions.map((preset) => {
              const isActive = preset.id === activePreset
              const q = preset.activeQuota || {}
              const quotaText = t('riskPresetQuotaSummary')
                .replace('{hr}', String(q.maxWritesPerHour ?? '—'))
                .replace('{day}', String(q.maxWritesPerDay ?? '—'))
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
                  </div>
                  <span className="omnimux-social-subline omnimux-social-table-num">{quotaText}</span>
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
      </details>

      <details
        className="omnimux-social-disclosure"
        data-risk-warmup-card="true"
        open={warmupDisclosureOpen}
        onToggle={(e) => setWarmupDisclosureOpen(e.currentTarget.open)}
      >
        <summary>
          <span className="omnimux-social-row">
            <span>{t('riskWarmupCardTitle')}</span>
            <span className="omnimux-social-muted-tag">
              {activeWarmupCount > 0
                ? t('riskWarmupActiveSummary').replace('{n}', String(activeWarmupCount))
                : t('riskWarmupIdleSummary')}
            </span>
          </span>
        </summary>
        <div className="omnimux-social-disclosure-body">
          {warmupJobs.length === 0 && farms.length === 0 ? (
            <div className="omnimux-social-subline">{t('riskWarmupEmpty')}</div>
          ) : (
            <div className="omnimux-social-item-list">
              {warmupJobs.map((job) => {
                const isFinished = Boolean(job.finished)
                const isStopped = Boolean(job.stopped)
                const pid = job.profile_id || job.profileId || ''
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
                      {(job.cookies_before !== undefined || job.cookies_now !== undefined) && (
                        <span className="omnimux-social-subline omnimux-social-mono">
                          {t('riskWarmupCookieDelta')
                            .replace('{before}', String(job.cookies_before ?? 0))
                            .replace('{now}', String(job.cookies_now ?? 0))}
                        </span>
                      )}
                    </div>
                    <div className="omnimux-social-row">
                      {!isFinished && !isStopped && (
                        <Button
                          variant="outline"
                          size="xs"
                          loading={busyKey === `warm_stop:${pid}`}
                          onClick={() => void runOp(`warm_stop:${pid}`, () => api.stopWarmup({ profileId: pid }))}
                        >
                          {t('riskWarmupStopBtn')}
                        </Button>
                      )}
                      {isFinished && (
                        <Button
                          variant="ghost"
                          size="xs"
                          loading={busyKey === 'warm_clear'}
                          onClick={() => void runOp('warm_clear', () => api.clearWarmup())}
                        >
                          {t('riskWarmupClearBtn')}
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
              {farms.map((farm) => {
                const isPaused = farm.paused === true || farm.status === 'paused'
                const spec = farm.spec || {}
                const farmId = farm.id || ''
                const lo = Array.isArray(spec.sites_per_day) ? spec.sites_per_day[0] : 3
                const hi = Array.isArray(spec.sites_per_day) ? spec.sites_per_day[1] : 6
                return (
                  <div key={`farm:${farmId}`} className="omnimux-social-list-row">
                    <div>
                      <div className="omnimux-social-row">
                        <strong>{farm.name || spec.name || farmId}</strong>
                        <Badge variant={isPaused ? 'neutral' : 'success'}>
                          {isPaused ? t('riskFarmPausedBadge') : t('riskFarmActiveBadge')}
                        </Badge>
                        {!isPaused && <Badge variant="warning">{t('riskColdStartLockBadge')}</Badge>}
                      </div>
                      <div className="omnimux-social-subline">
                        {t('riskFarmMeta')
                          .replace('{days}', String(spec.days ?? 7))
                          .replace('{atOnce}', String(spec.at_once ?? 2))
                          .replace('{lo}', String(lo))
                          .replace('{hi}', String(hi))}
                      </div>
                    </div>
                    <div className="omnimux-social-row">
                      <Button
                        variant="secondary"
                        size="xs"
                        loading={busyKey === `farm_pause:${farmId}`}
                        onClick={() => void runOp(`farm_pause:${farmId}`, () => api.pauseFarm(farmId, !isPaused))}
                      >
                        {isPaused ? t('riskFarmResumeBtn') : t('riskFarmPauseBtn')}
                      </Button>
                      <Button
                        variant="danger"
                        size="xs"
                        onClick={() => setDeleteFarmTarget(farm)}
                      >
                        {t('riskFarmDeleteBtn')}
                      </Button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <div className="omnimux-social-row">
            <Button
              variant="secondary"
              size="xs"
              data-risk-open-warmup-btn="true"
              onClick={() => void openWarmupModal()}
            >
              {t('riskWarmupStartBtn')}
            </Button>
            <Button
              variant="primary"
              size="xs"
              data-risk-open-farm-btn="true"
              onClick={() => void openFarmModal()}
            >
              {t('riskWarmupFarmBtn')}
            </Button>
          </div>
        </div>
      </details>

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
                const eventInfo = resolveAuditEventInfo(entry, t)
                const callerLabel = resolveAuditCallerLabel(entry.caller, t)
                const reasonText = resolveAuditReason(entry, t)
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
        open={Boolean(deleteFarmTarget)}
        onClose={() => setDeleteFarmTarget(null)}
        title={t('riskFarmDeleteTitle')}
        message={t('riskFarmDeleteDesc')}
        confirmVariant="danger"
        confirmLabel={t('riskFarmDeleteBtn')}
        cancelLabel={t('cancel')}
        confirmLoading={Boolean(deleteFarmTarget && busyKey === `farm_del:${deleteFarmTarget.id}`)}
        onConfirm={() => {
          const target = deleteFarmTarget
          if (!target?.id) return
          void runOp(`farm_del:${target.id}`, async () => {
            const res = await api.deleteFarm(target.id, true)
            setDeleteFarmTarget(null)
            return res
          })
        }}
      />

      <ModalDialog
        open={warmupOpen}
        onClose={() => { if (busyKey !== 'warm_start') setWarmupOpen(false) }}
        title={t('riskWarmupModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'warm_start'} onClick={() => setWarmupOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'warm_start'}
              disabled={warmProfileIds.length === 0 || warmProfileIds.length > 6}
              onClick={() => {
                const dwellMin = parseStrictInt(warmDwellMin, 3, 120)
                const dwellMax = parseStrictInt(warmDwellMax, 3, 120)
                if (dwellMin === null || dwellMax === null || dwellMin > dwellMax) {
                  setWarmFormError(t('riskWarmupDwellInvalid'))
                  return
                }
                setWarmFormError('')
                void runOp('warm_start', async () => {
                  const urls = parseWarmUrls()
                  const res = await api.startWarmup({
                    profileIds: warmProfileIds,
                    ...(urls.length > 0 ? { urls } : {}),
                    dwellSeconds: [dwellMin, dwellMax],
                    confirm: true,
                  })
                  setWarmupOpen(false)
                  return res
                })
              }}
            >
              {t('riskWarmupConfirmBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('riskWarmupProfilesLabel')}</label>
            <div className="omnimux-social-check-list">
              {profiles.map((p) => (
                <label key={p.id} className="omnimux-social-check-inline">
                  <input
                    type="checkbox"
                    checked={warmProfileIds.includes(p.id)}
                    onChange={() => toggleWarmProfile(p.id)}
                  />
                  <span>{p.name || p.id}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('riskWarmupUrlsLabel')}</label>
            <textarea
              className="omnimux-social-textarea omnimux-social-mono"
              rows={3}
              value={warmUrlsText}
              onChange={(e) => setWarmUrlsText(e.target.value)}
            />
          </div>
          <div className="omnimux-social-preview-grid">
            <InputField
              label={t('riskWarmupDwellMinLabel')}
              value={warmDwellMin}
              onChange={(e) => {
                setWarmDwellMin(e.target.value)
                if (warmFormError) setWarmFormError('')
              }}
            />
            <InputField
              label={t('riskWarmupDwellMaxLabel')}
              value={warmDwellMax}
              onChange={(e) => {
                setWarmDwellMax(e.target.value)
                if (warmFormError) setWarmFormError('')
              }}
            />
          </div>
          {warmFormError && (
            <div className="omnimux-social-field-error" role="alert" data-warmup-form-error="true">
              {warmFormError}
            </div>
          )}
        </div>
      </ModalDialog>

      <ModalDialog
        open={farmOpen}
        onClose={() => { if (busyKey !== 'farm_create') setFarmOpen(false) }}
        title={t('riskFarmModalTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" disabled={busyKey === 'farm_create'} onClick={() => setFarmOpen(false)}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              loading={busyKey === 'farm_create'}
              disabled={warmProfileIds.length === 0}
              onClick={() => {
                const days = parseStrictInt(farmDays, 1, 90)
                if (days === null) {
                  setFarmFormError(t('riskFarmDaysInvalid'))
                  return
                }
                const atOnce = parseStrictInt(farmAtOnce, 1, 6)
                if (atOnce === null) {
                  setFarmFormError(t('riskFarmAtOnceInvalid'))
                  return
                }
                const sitesMin = parseStrictInt(farmSitesMin, 1, 50)
                const sitesMax = parseStrictInt(farmSitesMax, 1, 50)
                if (sitesMin === null || sitesMax === null || sitesMin > sitesMax) {
                  setFarmFormError(t('riskFarmSitesInvalid'))
                  return
                }
                setFarmFormError('')
                void runOp('farm_create', async () => {
                  const urls = parseWarmUrls()
                  const res = await api.createFarm({
                    name: farmName.trim() || undefined,
                    profileIds: warmProfileIds,
                    ...(urls.length > 0 ? { urls } : {}),
                    days,
                    atOnce,
                    sitesPerDay: [sitesMin, sitesMax],
                    confirm: true,
                  })
                  setFarmOpen(false)
                  return res
                })
              }}
            >
              {t('riskFarmConfirmBtn')}
            </Button>
          </div>
        }
      >
        <div className="omnimux-social-kv-list">
          <InputField
            label={t('riskFarmNameLabel')}
            value={farmName}
            onChange={(e) => setFarmName(e.target.value)}
          />
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('riskWarmupProfilesLabel')}</label>
            <div className="omnimux-social-check-list">
              {profiles.map((p) => (
                <label key={p.id} className="omnimux-social-check-inline">
                  <input
                    type="checkbox"
                    checked={warmProfileIds.includes(p.id)}
                    onChange={() => toggleWarmProfile(p.id)}
                  />
                  <span>{p.name || p.id}</span>
                </label>
              ))}
            </div>
          </div>
          <div className="omnimux-social-field-group">
            <label className="omnimux-social-field-label">{t('riskWarmupUrlsLabel')}</label>
            <textarea
              className="omnimux-social-textarea omnimux-social-mono"
              rows={3}
              value={warmUrlsText}
              onChange={(e) => setWarmUrlsText(e.target.value)}
            />
          </div>
          <div className="omnimux-social-preview-grid">
            <InputField
              label={t('riskFarmDaysLabel')}
              value={farmDays}
              onChange={(e) => {
                setFarmDays(e.target.value)
                if (farmFormError) setFarmFormError('')
              }}
            />
            <InputField
              label={t('riskFarmAtOnceLabel')}
              value={farmAtOnce}
              onChange={(e) => {
                setFarmAtOnce(e.target.value)
                if (farmFormError) setFarmFormError('')
              }}
            />
            <InputField
              label={t('riskFarmSitesMinLabel')}
              value={farmSitesMin}
              onChange={(e) => {
                setFarmSitesMin(e.target.value)
                if (farmFormError) setFarmFormError('')
              }}
            />
            <InputField
              label={t('riskFarmSitesMaxLabel')}
              value={farmSitesMax}
              onChange={(e) => {
                setFarmSitesMax(e.target.value)
                if (farmFormError) setFarmFormError('')
              }}
            />
          </div>
          {farmFormError && (
            <div className="omnimux-social-field-error" role="alert" data-farm-form-error="true">
              {farmFormError}
            </div>
          )}
        </div>
      </ModalDialog>

      <ConfirmModal
        open={Boolean(unlockExitTarget)}
        onClose={() => setUnlockExitTarget(null)}
        title={t('riskUnlockExitIpTitle')}
        message={t('riskUnlockExitIpDesc').replace('{handle}', unlockExitTarget?.handle || '')}
        confirmVariant="danger"
        confirmLabel={t('riskUnlockExitIpConfirm')}
        cancelLabel={t('cancel')}
        confirmLoading={Boolean(unlockExitTarget && busyKey === `unlock_exit:${unlockExitTarget.accountId}`)}
        onConfirm={() => {
          const target = unlockExitTarget
          if (!target) return
          void runOp(`unlock_exit:${target.accountId}`, async () => {
            const res = await api.setExitIpLock({ accountId: target.accountId, enabled: false, confirm: true })
            if (res && res.ok === false) {
              throw new Error(res.message || res.error || t('errorOperation'))
            }
            setUnlockExitTarget(null)
            return res
          })
        }}
      />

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
