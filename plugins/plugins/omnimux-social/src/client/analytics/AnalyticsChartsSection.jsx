import { Button, EmptyState } from 'dsh-ui-kit'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { formatCompactNumber, formatPercent } from './format.js'
import {
  HeatmapGrid,
  HorizontalBarChart,
  LineAreaChart,
  resolveChartPlatformColor,
  SimpleBarChart,
} from './SvgChart.jsx'

const ENGAGEMENT_METRICS = [
  ['er', 'anaMetricEr', true],
  ['views', 'anaMetricViews', false],
  ['likes', 'anaMetricLikes', false],
  ['comments', 'anaMetricComments', false],
  ['shares', 'anaMetricShares', false],
  ['collects', 'anaMetricCollects', false],
]

export function AnalyticsChartsSection({
  dashboard = {},
  metric = 'er',
  onMetricChange,
  dayLabels,
  timeRange = '30d',
  hasNarrowingFilter = false,
  onChangeTimeRange,
  onResetFilters,
  onSyncNow,
  hasAccounts = false,
  isSyncActive = false,
  t,
}) {
  const buckets = dashboard?.engagementOverTime?.buckets || []
  const timeLabels = buckets.map((b) => b.label || b.key)
  const metricEntry = ENGAGEMENT_METRICS.find(([key]) => key === metric) || ENGAGEMENT_METRICS[0]
  const [, metricLabelKey, isPercentMetric] = metricEntry
  const metricSeries = [
    {
      key: metric,
      label: t(metricLabelKey),
      values: buckets.map((b) => (b[metric] === undefined ? null : b[metric])),
    },
  ]

  const followerEvo = dashboard?.followerEvolution || {}
  const followerDates = (followerEvo.dates || []).map((d) => String(d).slice(5))
  const followerDays = Number(followerEvo.daysCount ?? followerDates.length ?? 0)
  const followerSeries = (followerEvo.series || []).map((s) => ({
    key: s.platform,
    label: s.label || getPlatformMeta(s.platform).label,
    color: resolveChartPlatformColor(s.platform),
    values: s.values || [],
  }))

  const postsPerPlatform = dashboard?.basicCharts?.postsPerPlatform || []
  const hasWindowWorks = (dashboard?.kpi?.postsCount?.value ?? 0) > 0
    || (dashboard?.topPosts?.length ?? 0) > 0
    || buckets.length > 0
    || postsPerPlatform.some((item) => Number(item?.value || 0) > 0)

  const cadence = dashboard?.strategy?.cadence || []
  const decay = dashboard?.strategy?.decay || []
  const populatedCadenceCount = cadence.filter((row) => row?.avgEr != null).length
  const populatedDecayCount = decay.filter((row) => Number(row?.postsCount || 0) > 0).length
  const populatedStrategyCount = populatedCadenceCount + populatedDecayCount

  let windowAction = undefined
  if (timeRange !== '90d' && !hasNarrowingFilter && typeof onChangeTimeRange === 'function') {
    windowAction = (
      <Button variant="primary" size="sm" onClick={() => onChangeTimeRange('90d')}>
        {t('anaSwitchTo90d')}
      </Button>
    )
  } else if (hasNarrowingFilter && typeof onResetFilters === 'function') {
    windowAction = (
      <Button variant="primary" size="sm" onClick={onResetFilters}>
        {t('clearFilters')}
      </Button>
    )
  } else if (typeof onSyncNow === 'function') {
    windowAction = (
      <Button variant="primary" size="sm" loading={isSyncActive} disabled={!hasAccounts || isSyncActive} onClick={onSyncNow}>
        {isSyncActive ? t('anaSyncing') : t('anaSyncNow')}
      </Button>
    )
  }

  return (
    <>
      {!hasWindowWorks ? (
        <div className="omnimux-social-analytics-empty-box" data-window-empty="true">
          <EmptyState
            title={t('anaWindowEmptyTitle')}
            description={t('anaWindowEmptyDesc')}
            action={windowAction}
          />
        </div>
      ) : (
        <>
          <div className="omnimux-social-card">
            <div className="omnimux-social-card-head">
              <h2 className="omnimux-social-card-title">{t('anaEngagementTitle')}</h2>
              <div className="omnimux-social-seg-group" role="group" aria-label={t('anaEngagementTitle')}>
                {ENGAGEMENT_METRICS.map(([key, labelKey]) => (
                  <Button
                    key={key}
                    size="xs"
                    variant="ghost"
                    staticScale
                    className="omnimux-social-seg-btn"
                    data-active={metric === key ? 'true' : 'false'}
                    onClick={() => onMetricChange?.(key)}
                  >
                    {t(labelKey)}
                  </Button>
                ))}
              </div>
            </div>
            <LineAreaChart
              series={metricSeries}
              labels={timeLabels}
              isPercent={isPercentMetric}
              integerOnly={!isPercentMetric}
              formatValue={isPercentMetric ? formatPercent : formatCompactNumber}
              emptyLabel={t('anaEmptyNoTrend')}
              allZeroLabel={t('anaEmptyMetricZero').replace('{metric}', t(metricLabelKey))}
              singlePointNote={t('anaSinglePeriodHint')}
            />
          </div>

          <div className="omnimux-social-two-col">
            <div className="omnimux-social-card">
              <div className="omnimux-social-card-head">
                <h2 className="omnimux-social-card-title">{t('anaPostsByPlatform')}</h2>
              </div>
              <HorizontalBarChart
                items={postsPerPlatform}
                formatValue={formatCompactNumber}
                emptyLabel={t('anaEmptyNoPosts')}
              />
            </div>

            <div className="omnimux-social-card">
              <div className="omnimux-social-card-head">
                <h2 className="omnimux-social-card-title">{t('anaLikesByPlatform')}</h2>
              </div>
              <HorizontalBarChart
                items={dashboard?.basicCharts?.likesPerPlatform || []}
                formatValue={formatCompactNumber}
                emptyLabel={t('anaEmptyNoLikes')}
              />
            </div>
          </div>

          <div className="omnimux-social-two-col">
            <div className="omnimux-social-card">
              <div className="omnimux-social-card-head">
                <h2 className="omnimux-social-card-title">{t('anaPostsOverTime')}</h2>
              </div>
              <SimpleBarChart
                buckets={dashboard?.basicCharts?.postsOverTime?.buckets || []}
                metricKey="posts"
                formatValue={formatCompactNumber}
                emptyLabel={t('anaEmptyNoCadence')}
                singlePointNote={t('anaSinglePeriodPostHint')}
              />
            </div>

            <div className="omnimux-social-card">
              <div className="omnimux-social-card-head">
                <h2 className="omnimux-social-card-title">{t('anaHeatmapTitle')}</h2>
              </div>
              <HeatmapGrid
                cells={dashboard?.heatmap?.cells || []}
                topSlots={dashboard?.heatmap?.topSlots || []}
                dayLabels={dayLabels}
                topSlotsLabel={t('anaTopSlotsLabel')}
                axisHint={t('anaHeatmapAxisHint')}
                sparseNote={t('anaHeatmapSparseHint')}
                emptyLabel={t('anaEmptyNoHeatmap')}
              />
            </div>
          </div>
        </>
      )}

      {followerEvo.hasTrend && followerSeries.length > 0 ? (
        <div className="omnimux-social-card">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('anaFollowerTitle')}</h2>
          </div>
          <LineAreaChart
            series={followerSeries}
            labels={followerDates}
            integerOnly
            formatValue={formatCompactNumber}
            emptyLabel={t('anaFollowerEmptyNote')}
            allZeroLabel={t('anaEmptyMetricZero').replace('{metric}', t('anaColFollowers'))}
          />
        </div>
      ) : (
        <div className="omnimux-social-card omnimux-social-card-compact" data-follower-state={followerDays >= 2 ? 'no-overlap' : followerDays === 1 ? 'day1' : 'empty'}>
          <div className="omnimux-social-card-head">
            <span className="omnimux-social-row">
              <h2 className="omnimux-social-card-title">{t('anaFollowerTitle')}</h2>
              <span className="omnimux-social-muted-tag">
                {followerDays >= 2 ? t('anaFollowerNoOverlapTag') : followerDays === 1 ? t('anaDay1Tag') : t('anaFollowerPendingTag')}
              </span>
            </span>
            <span className="omnimux-social-subline">
              {followerDays >= 2 ? t('anaFollowerNoOverlapNote') : followerDays === 1 ? t('anaFollowerDay1Note') : t('anaFollowerEmptyNote')}
            </span>
          </div>
        </div>
      )}

      {populatedStrategyCount > 0 && (
        <details className="omnimux-social-disclosure" data-strategy-count={String(populatedStrategyCount)}>
          <summary>
            <span className="omnimux-social-row">
              <span>{t('anaStrategyTitle')}</span>
              <span className="omnimux-social-muted-tag">{populatedStrategyCount}</span>
            </span>
          </summary>
          <div className="omnimux-social-disclosure-body">
            <div className="omnimux-social-two-col">
              <div>
                <h3 className="omnimux-social-section-title">{t('anaStrategyCadence')}</h3>
                <div className="omnimux-social-kv-list">
                  {cadence.map((row) => {
                    const isEmpty = row?.avgEr == null
                    return (
                      <div key={row.bracket} className={isEmpty ? 'omnimux-social-kv omnimux-social-kv-muted' : 'omnimux-social-kv'}>
                        <span className="omnimux-social-kv-k">{row.bracket}</span>
                        <span className="omnimux-social-kv-v">
                          {isEmpty ? '—' : formatPercent(row.avgEr)}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div>
                <h3 className="omnimux-social-section-title">{t('anaStrategyDecay')}</h3>
                <div className="omnimux-social-kv-list">
                  {decay.map((row) => {
                    const isEmpty = Number(row?.postsCount || 0) <= 0
                    return (
                      <div key={row.bucket} className={isEmpty ? 'omnimux-social-kv omnimux-social-kv-muted' : 'omnimux-social-kv'}>
                        <span className="omnimux-social-kv-k">{row.bucket}</span>
                        <span className="omnimux-social-kv-v">
                          {`${row.postsCount} / ${formatCompactNumber(row.views)}`}
                        </span>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
          </div>
        </details>
      )}
    </>
  )
}
