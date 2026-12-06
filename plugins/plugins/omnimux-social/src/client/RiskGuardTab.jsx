import { useMemo, useState } from 'react'
import {
  Badge,
  Button,
  DropdownSelect,
  EmptyState,
  FilterBar,
  InputField,
  ModalDialog,
  SearchField,
} from 'dsh-ui-kit'
import { api } from './api.js'
import { PlatformGlyph, resolvePlatformInfo } from './platforms.js'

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

export function RiskGuardTab({
  riskOverview,
  t,
  notify,
  reloadAll,
}) {
  const [search, setSearch] = useState('')
  const [stageFilter, setStageFilter] = useState('all')
  const [busyKey, setBusyKey] = useState(null)
  const [overrideTarget, setOverrideTarget] = useState(null)
  const [overrideStage, setOverrideStage] = useState('active')
  const [overrideReason, setOverrideReason] = useState('')

  const accounts = riskOverview?.accounts || []
  const activeBreakers = riskOverview?.activeBreakers || []
  const activeLocks = riskOverview?.activeLocks || []
  const auditLog = riskOverview?.auditLog || []
  const summary = riskOverview?.summary || {}

  const filteredAccounts = useMemo(() => {
    const q = search.trim().toLowerCase()
    return accounts.filter((item) => {
      if (stageFilter !== 'all' && item.stage !== stageFilter) return false
      if (q) {
        const hay = `${item.handle} ${item.platform} ${item.exitKey || ''} ${item.stage}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [accounts, stageFilter, search])

  const activeCount = summary.active ?? 0
  const coolingCount = summary.cooling ?? 0
  const restrictedCount = summary.restricted ?? 0
  const openBreakersCount = summary.openBreakers ?? activeBreakers.length

  const stageFilterOptions = [
    { value: 'all', label: t('filterAll') },
    { value: 'new', label: t('riskStageNew') },
    { value: 'warming', label: t('riskStageWarming') },
    { value: 'active', label: t('riskStageActive') },
    { value: 'cooling', label: t('riskStageCooling') },
    { value: 'restricted', label: t('riskStageRestricted') },
  ]
  const overrideStageOptions = [
    { value: 'active', label: t('riskStageActive') },
    { value: 'warming', label: t('riskStageWarming') },
    { value: 'new', label: t('riskStageNew') },
  ]

  const runOp = async (key, fn) => {
    setBusyKey(key)
    try {
      await fn()
      await reloadAll({ silent: true })
    } catch (err) {
      notify(err instanceof Error ? err.message : t('errorOperation'), true)
    } finally {
      setBusyKey(null)
    }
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

      <FilterBar
        className="omnimux-social-filterbar"
        search={
          <SearchField
            value={search}
            placeholder={t('riskSearchPlaceholder')}
            onValueChange={setSearch}
          />
        }
        filters={
          <DropdownSelect
            value={stageFilter}
            options={stageFilterOptions}
            onChange={setStageFilter}
            aria-label={t('colStatus')}
          />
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
            {activeBreakers.map((breaker) => (
              <div key={`breaker:${breaker.exitKey}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="error">{breaker.exitKey}</Badge>
                  <span className="omnimux-social-subline">{breaker.reason}</span>
                </div>
                <span className="omnimux-social-muted-tag omnimux-social-mono">{breaker.openUntil}</span>
              </div>
            ))}
            {activeLocks.map((lock) => (
              <div key={`lock:${lock.exitKey}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="warning">{lock.exitKey}</Badge>
                  <span className="omnimux-social-subline omnimux-social-mono">{lock.taskId}</span>
                </div>
                <Button
                  variant="outline"
                  size="xs"
                  loading={busyKey === `lock:${lock.exitKey}`}
                  onClick={() => runOp(`lock:${lock.exitKey}`, () => api.clearRiskLock({ exitKey: lock.exitKey, confirm: true }))}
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
          <EmptyState
            title={t('emptyAccountsTitle')}
            description={t('emptyAccountsDesc')}
          />
        ) : (
          <div className="omnimux-social-card-grid">
            {filteredAccounts.map((item) => {
              const pInfo = resolvePlatformInfo(item.platform)
              return (
                <div key={item.accountId} className="omnimux-social-card">
                  <div className="omnimux-social-card-head">
                    <span className="omnimux-social-card-title">
                      <PlatformGlyph platform={item.platform} size={14} />
                      <span>{item.handle}</span>
                      <span className="omnimux-social-muted-tag">{pInfo.label}</span>
                    </span>
                    {riskStageBadge(item.stage, t)}
                  </div>

                  <div className="omnimux-social-kv-list">
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('colProxy')}</span>
                      <span className="omnimux-social-kv-v omnimux-social-mono">{item.exitKey}</span>
                    </div>
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskQuotaLabel')}</span>
                      <span className="omnimux-social-kv-v">
                        {`${item.quota.writesLastHour}/${item.quota.maxWritesPerHour} | ${item.quota.writesLastDay}/${item.quota.maxWritesPerDay}`}
                      </span>
                    </div>
                    <div className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{t('riskProbeLabel')}</span>
                      <span className="omnimux-social-kv-v">
                        {`${item.recoveryProbesPassed}/${item.recoveryProbesRequired}`}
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
                      onClick={() => runOp(`probe:${item.accountId}`, () => api.runRiskProbe({ accountId: item.accountId }))}
                    >
                      {t('riskRunProbe')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => {
                        setOverrideStage('active')
                        setOverrideReason('')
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
              {auditLog.slice(0, 12).map((entry) => (
                <div key={entry.id} className="omnimux-social-list-row">
                  <div className="omnimux-social-row">
                    {entry.type === 'manual_override' ? (
                      <Badge variant="warning">{entry.type}</Badge>
                    ) : (
                      <span className="omnimux-social-mono">{entry.type}</span>
                    )}
                    <span className="omnimux-social-muted-tag">{entry.caller}</span>
                    <span className="omnimux-social-subline">{entry.reason || entry.stage || entry.exitKey}</span>
                  </div>
                  <span className="omnimux-social-muted-tag omnimux-social-mono">{entry.at}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>

      <ModalDialog
        open={Boolean(overrideTarget)}
        onClose={() => setOverrideTarget(null)}
        title={t('riskOverrideTitle')}
        footer={
          <div className="omnimux-social-row">
            <Button variant="secondary" onClick={() => setOverrideTarget(null)}>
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
                  await api.manualRiskOverride({
                    accountId: target.accountId,
                    exitKey: target.exitKey,
                    stage: overrideStage,
                    reason: overrideReason.trim(),
                    confirm: true,
                    clearExitBreaker: true,
                  })
                  setOverrideTarget(null)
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
          </div>
          <InputField
            label={t('riskOverrideReasonLabel')}
            placeholder={t('riskOverrideReasonPlaceholder')}
            required
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
          />
        </div>
      </ModalDialog>
    </>
  )
}
