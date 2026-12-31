import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { formatCompactNumber, formatPercent, formatSignedNumber } from './format.js'

export function AnalyticsKpiGrid({ kpi = {}, t }) {
  const safeKpi = kpi || {}
  const snapshotDays = Number(safeKpi?.followerDiff?.snapshotDays ?? 0)
  const followerDiffVal = safeKpi?.followerDiff?.value ?? null
  const hasFollowerDiff = snapshotDays >= 2 && followerDiffVal !== null && followerDiffVal !== undefined
  const best = safeKpi?.bestPost || null
  const bestMeta = best?.platform ? getPlatformMeta(best.platform) : null

  const erText = formatPercent(safeKpi?.engagementRate?.value)
  const viewsText = formatCompactNumber(safeKpi?.totalViews?.value)
  const followersText = formatCompactNumber(safeKpi?.totalFollowers?.value)
  const postsText = formatCompactNumber(safeKpi?.postsCount?.value)
  const bestTitle = best?.title || '—'

  return (
    <div className="omnimux-social-analytics-kpi-grid">
      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiEr')}</div>
        <div className="omnimux-social-analytics-kpi-val" data-empty={erText === '—' ? 'true' : undefined}>
          {erText}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiViews')}</div>
        <div className="omnimux-social-analytics-kpi-val" data-empty={viewsText === '—' ? 'true' : undefined}>
          {viewsText}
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
            <span className="omnimux-social-muted-tag">
              {snapshotDays >= 2 ? t('anaFollowerNoOverlapTag') : snapshotDays === 1 ? t('anaDay1Tag') : t('anaFollowerPendingTag')}
            </span>
          )}
        </div>
        <div className="omnimux-social-analytics-kpi-val" data-empty={followersText === '—' ? 'true' : undefined}>
          {followersText}
        </div>
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-subline">{t('anaKpiPosts')}</div>
        <div className="omnimux-social-analytics-kpi-val" data-empty={postsText === '—' ? 'true' : undefined}>
          {postsText}
        </div>
      </div>

      <div className="omnimux-social-card omnimux-social-analytics-kpi-best">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-subline">{t('anaKpiBest')}</span>
          {bestMeta && <span className="omnimux-social-muted-tag">{bestMeta.label}</span>}
        </div>
        <div
          className="omnimux-social-analytics-kpi-val omnimux-social-analytics-kpi-title"
          data-empty={bestTitle === '—' ? 'true' : undefined}
          title={best?.title || ''}
        >
          {bestTitle}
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
