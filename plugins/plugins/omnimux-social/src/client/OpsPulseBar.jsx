import { Button } from 'dsh-ui-kit'

/**
 * Compact actionable ops pulse strip rendered only when at least one counter is non-zero.
 */
export function OpsPulseBar({
  todayScheduledCount = 0,
  attentionAccountCount = 0,
  riskAlertCount = 0,
  surgingCount = 0,
  onClickSchedule,
  onClickAttention,
  onClickRisk,
  onClickSurging,
  t,
}) {
  const chips = []
  if (todayScheduledCount > 0) {
    chips.push({
      id: 'schedule',
      tone: 'info',
      label: t('pulseScheduledToday').replace('{n}', String(todayScheduledCount)),
      onClick: onClickSchedule,
    })
  }
  if (attentionAccountCount > 0) {
    chips.push({
      id: 'accounts',
      tone: 'warn',
      label: t('pulseAccountsAttention').replace('{n}', String(attentionAccountCount)),
      onClick: onClickAttention,
    })
  }
  if (riskAlertCount > 0) {
    chips.push({
      id: 'risk',
      tone: 'error',
      label: t('pulseRiskAlerts').replace('{n}', String(riskAlertCount)),
      onClick: onClickRisk,
    })
  }
  if (surgingCount > 0) {
    chips.push({
      id: 'surging',
      tone: 'success',
      label: t('pulseSurgingWorks').replace('{n}', String(surgingCount)),
      onClick: onClickSurging,
    })
  }

  if (chips.length === 0) return null

  return (
    <div className="omnimux-social-pulse-bar" role="region" aria-label={t('pulseBarLabel')} data-ops-pulse-bar="true">
      <span className="omnimux-social-pulse-label">{t('pulseBarLabel')}</span>
      {chips.map((chip) => (
        <Button
          key={chip.id}
          variant="ghost"
          size="xs"
          staticScale
          className="omnimux-social-pulse-chip"
          data-pulse-chip={chip.id}
          onClick={chip.onClick}
        >
          <span className="omnimux-social-dot" data-tone={chip.tone} aria-hidden="true" />
          <span className="omnimux-social-table-num">{chip.label}</span>
        </Button>
      ))}
    </div>
  )
}
