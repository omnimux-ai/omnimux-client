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
  StatBar,
} from 'dsh-ui-kit'
import { api } from './api.js'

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

  const kpiItems = [
    { key: 'active', label: t('riskKpiActive'), value: summary.active ?? 0 },
    { key: 'cooling', label: t('riskKpiCooling'), value: summary.cooling ?? 0 },
    { key: 'restricted', label: t('riskKpiRestricted'), value: summary.restricted ?? 0 },
    { key: 'breakers', label: t('riskKpiBreakers'), value: summary.openBreakers ?? activeBreakers.length },
  ]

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
      <StatBar items={kpiItems} />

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

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <h2 className="omnimux-social-card-title">{t('riskBreakersTitle')}</h2>
          <Badge variant={activeBreakers.length > 0 ? 'error' : 'neutral'}>
            {activeBreakers.length + activeLocks.length}
          </Badge>
        </div>

        {activeBreakers.length === 0 && activeLocks.length === 0 ? (
          <div className="omnimux-social-subline">{t('riskNoBreakers')}</div>
        ) : (
          <div className="omnimux-social-item-list">
            {activeBreakers.map((breaker) => (
              <div key={`breaker:${breaker.exitKey}`} className="omnimux-social-list-row">
                <div className="omnimux-social-notice-col">
                  <div className="omnimux-social-row">
                    <Badge variant="error">{breaker.exitKey}</Badge>
                    <span className="omnimux-social-subline">{breaker.reason}</span>
                  </div>
                  <span className="omnimux-social-subline">{breaker.openUntil}</span>
                </div>
              </div>
            ))}
            {activeLocks.map((lock) => (
              <div key={`lock:${lock.exitKey}`} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant="warning">{lock.exitKey}</Badge>
                  <span className="omnimux-social-subline">{lock.taskId}</span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  loading={busyKey === `lock:${lock.exitKey}`}
                  onClick={() => runOp(`lock:${lock.exitKey}`, () => api.clearRiskLock({ exitKey: lock.exitKey, confirm: true }))}
                >
                  {t('riskReleaseLock')}
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <h2 className="omnimux-social-card-title">{t('riskAccountsTitle')}</h2>
          <Badge variant="neutral">{filteredAccounts.length}</Badge>
        </div>

        {filteredAccounts.length === 0 ? (
          <EmptyState
            title={t('emptyAccountsTitle')}
            description={t('emptyAccountsDesc')}
          />
        ) : (
          <div className="omnimux-social-card-grid">
            {filteredAccounts.map((item) => (
              <div key={item.accountId} className="omnimux-social-card">
                <div className="omnimux-social-card-head">
                  <div className="omnimux-social-row">
                    <strong>{item.handle}</strong>
                    <Badge variant="neutral">{item.platform}</Badge>
                  </div>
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
                    size="sm"
                    loading={busyKey === `probe:${item.accountId}`}
                    onClick={() => runOp(`probe:${item.accountId}`, () => api.runRiskProbe({ accountId: item.accountId }))}
                  >
                    {t('riskRunProbe')}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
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
            ))}
          </div>
        )}
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <h2 className="omnimux-social-card-title">{t('riskAuditTitle')}</h2>
          <Badge variant="neutral">{auditLog.length}</Badge>
        </div>
        {auditLog.length === 0 ? (
          <div className="omnimux-social-subline">{t('riskAuditEmpty')}</div>
        ) : (
          <div className="omnimux-social-item-list">
            {auditLog.slice(0, 12).map((entry) => (
              <div key={entry.id} className="omnimux-social-list-row">
                <div className="omnimux-social-row">
                  <Badge variant={entry.type === 'manual_override' ? 'warning' : 'neutral'}>{entry.type}</Badge>
                  <Badge variant="neutral">{entry.caller}</Badge>
                  <span>{entry.reason || entry.stage || entry.exitKey}</span>
                </div>
                <span className="omnimux-social-subline">{entry.at}</span>
              </div>
            ))}
          </div>
        )}
      </div>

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
