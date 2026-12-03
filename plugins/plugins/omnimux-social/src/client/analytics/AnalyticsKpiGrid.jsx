import { Badge } from 'dsh-ui-kit'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { formatCompactNumber, formatPercent, formatSignedNumber } from './format.js'

export function AnalyticsKpiGrid({ kpi = {}, t }) {
  const snapshotDays = Number(kpi?.followerDiff?.snapshotDays ?? 0)
  const followerDiffVal = kpi?.followerDiff?.value ?? null
  const hasFollowerDiff = snapshotDays >= 2 && followerDiffVal !== null && followerDiffVal !== undefined
  const best = kpi?.bestPost || null
  const bestMeta = best?.platform ? getPlatformMeta(best.platform) : null

  return (
    <div className="omnimux-social-analytics-kpi-grid">
      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiEr')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatPercent(kpi?.engagementRate?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiViews')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(kpi?.totalViews?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-subline">{t('anaKpiFollowers')}</span>
          {hasFollowerDiff ? (
            <Badge variant={followerDiffVal >= 0 ? 'success' : 'error'}>
              {formatSignedNumber(followerDiffVal)}
            </Badge>
          ) : (
            <Badge variant="neutral">{t('anaDay1Tag')}</Badge>
          )}
        </div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(kpi?.totalFollowers?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiPosts')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(kpi?.postsCount?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-subline">{t('anaKpiBest')}</span>
          {bestMeta && <Badge variant="neutral">{bestMeta.label}</Badge>}
        </div>
        <div className="omnimux-social-analytics-kpi-val omnimux-social-analytics-kpi-title" title={best?.title || ''}>
          {best?.title || '—'}
        </div>
        {best && (
          <div className="omnimux-social-subline">
            {best.views != null ? `${t('anaColViews')} ${formatCompactNumber(best.views)}` : `${t('anaColLikes')} ${formatCompactNumber(best.likes)}`}
          </div>
        )}
      </div>
    </div>
  )
}
