import { Badge, Button } from 'dsh-ui-kit'
import { PlatformBadge } from '../platforms.js'
import { formatCompactNumber, formatPercent, formatSignedNumber } from './format.js'

export function healthVariant(health) {
  switch (health) {
    case 'surging':
      return 'success'
    case 'stalled':
      return 'warning'
    case 'zero_views':
      return 'error'
    default:
      return 'neutral'
  }
}

export function healthLabelKey(health) {
  switch (health) {
    case 'surging':
      return 'anaHealthSurging'
    case 'stalled':
      return 'anaHealthStalled'
    case 'zero_views':
      return 'anaHealthZero'
    case 'healthy':
      return 'anaHealthHealthy'
    default:
      return null
  }
}

export function WorkCompareCard({
  selectedCount = 0,
  comparison = null,
  loading = false,
  error = null,
  onClear,
  onInspectWork,
  t,
}) {
  if (selectedCount === 0) return null

  if (selectedCount === 1) {
    return (
      <div className="omnimux-social-notice" data-compare-hint="true" role="status">
        <span>{t('anaCompareHint')}</span>
        <Button variant="ghost" size="xs" onClick={onClear}>
          {t('anaCompareClear')}
        </Button>
      </div>
    )
  }

  const works = Array.isArray(comparison?.works) ? comparison.works : []
  const leaders = comparison?.leaders || {}

  return (
    <div className="omnimux-social-card" data-work-compare-card="true">
      <div className="omnimux-social-card-head">
        <span className="omnimux-social-row">
          <h3 className="omnimux-social-card-title">
            {t('anaCompareTitle').replace('{n}', String(selectedCount))}
          </h3>
        </span>
        <Button variant="outline" size="xs" data-compare-clear="true" onClick={onClear}>
          {t('anaCompareClear')}
        </Button>
      </div>

      {loading && works.length === 0 ? (
        <div className="omnimux-social-subline">{t('anaSyncing')}</div>
      ) : error ? (
        <div className="omnimux-social-notice" data-tone="error" role="alert">
          <span>{error}</span>
        </div>
      ) : (
        <div className="omnimux-social-compare-grid">
          {works.map((item) => {
            const hKey = healthLabelKey(item.health)
            const deltaText = item.growth?.viewsDelta != null ? formatSignedNumber(item.growth.viewsDelta) : '—'
            return (
              <div key={item.id} className="omnimux-social-compare-item" data-compare-work-id={item.id}>
                <div className="omnimux-social-row">
                  <span className="omnimux-social-table-inline-row">
                    <PlatformBadge platform={item.platform} size={14} shape="rounded" />
                    <strong className="omnimux-social-analytics-title-text" title={item.title || item.itemId}>
                      {item.title || item.itemId}
                    </strong>
                  </span>
                </div>
                <div className="omnimux-social-row">
                  {leaders.topViewsId === item.id && (
                    <Badge variant="success">{t('anaLeaderTopViews')}</Badge>
                  )}
                  {leaders.topErId === item.id && (
                    <Badge variant="info">{t('anaLeaderTopEr')}</Badge>
                  )}
                  {leaders.topGrowthId === item.id && (
                    <Badge variant="warning">{t('anaLeaderTopGrowth')}</Badge>
                  )}
                  {hKey && (
                    item.health === 'healthy'
                      ? <span className="omnimux-social-muted-tag">{t(hKey)}</span>
                      : <Badge variant={healthVariant(item.health)}>{t(hKey)}</Badge>
                  )}
                </div>
                <div className="omnimux-social-subline">
                  {`${t('anaColViews')} ${formatCompactNumber(item.views)} (${deltaText})`}
                </div>
                <div className="omnimux-social-subline">
                  {`${t('anaColLikes')} ${formatCompactNumber(item.likes)} ${t('anaColEr')} ${formatPercent(item.er)}`}
                </div>
                {typeof onInspectWork === 'function' && (
                  <div className="omnimux-social-row">
                    <Button variant="ghost" size="xs" onClick={() => onInspectWork(item)}>
                      {t('anaActionTrend')}
                    </Button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
