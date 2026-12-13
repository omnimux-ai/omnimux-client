import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { formatCompactNumber, formatPercent, formatSignedNumber } from './format.js'

export function AnalyticsKpiGrid({ kpi = {}, t }) {
  const safeKpi = kpi || {}
  const snapshotDays = Number(safeKpi?.followerDiff?.snapshotDays ?? 0)
  const followerDiffVal = safeKpi?.followerDiff?.value ?? null
  const hasFollowerDiff = snapshotDays >= 2 && followerDiffVal !== null && followerDiffVal !== undefined
  const best = safeKpi?.bestPost || null
  const bestMeta = best?.platform ? getPlatformMeta(best.platform) : null

  return (
    <div className="omnimux-social-analytics-kpi-grid">
      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiEr')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatPercent(safeKpi?.engagementRate?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiViews')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(safeKpi?.totalViews?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-subline">{t('anaKpiFollowers')}</span>
          {hasFollowerDiff ? (
            <span
              className="omnimux-social-muted-tag"
              title={Number(safeKpi?.followerDiff?.comparedAccountCount || 0) > 0
                ? t('anaFollowerCompared').replace('{n}', String(safeKpi.followerDiff.comparedAccountCount))
                : undefined}
            >
              {formatSignedNumber(followerDiffVal)}
            </span>
          ) : (
            <span className="omnimux-social-muted-tag">{t('anaDay1Tag')}</span>
          )}
        </div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(safeKpi?.totalFollowers?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiPosts')}</div>
        <div className="omnimux-social-analytics-kpi-val">
          {formatCompactNumber(safeKpi?.postsCount?.value)}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-subline">{t('anaKpiBest')}</span>
          {bestMeta && <span className="omnimux-social-muted-tag">{bestMeta.label}</span>}
        </div>
        <div className="omnimux-social-analytics-kpi-val omnimux-social-analytics-kpi-title" title={best?.title || ''}>
          {best?.title || '—'}
        </div>
        {best && (
          <div className="omnimux-social-subline omnimux-social-table-num">
            {best.views != null ? `${t('anaColViews')} ${formatCompactNumber(best.views)}` : `${t('anaColLikes')} ${formatCompactNumber(best.likes)}`}
          </div>
        )}
      </div>
    </div>
  )
}
