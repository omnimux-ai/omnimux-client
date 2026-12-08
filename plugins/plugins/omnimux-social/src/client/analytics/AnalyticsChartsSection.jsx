import { Button } from 'dsh-ui-kit'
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
  const followerSeries = (followerEvo.series || []).map((s) => ({
    key: s.platform,
    label: s.label || getPlatformMeta(s.platform).label,
    color: resolveChartPlatformColor(s.platform),
    values: s.values || [],
  }))

  const cadence = dashboard?.strategy?.cadence || []
  const decay = dashboard?.strategy?.decay || []

  return (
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
          formatValue={isPercentMetric ? formatPercent : formatCompactNumber}
          emptyLabel={t('anaNoMatchedWorks')}
        />
      </div>

      <div className="omnimux-social-two-col">
        <div className="omnimux-social-card">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('anaPostsByPlatform')}</h2>
          </div>
          <HorizontalBarChart
            items={dashboard?.basicCharts?.postsPerPlatform || []}
            formatValue={formatCompactNumber}
            emptyLabel={t('anaNoMatchedWorks')}
          />
        </div>

        <div className="omnimux-social-card">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('anaLikesByPlatform')}</h2>
          </div>
          <HorizontalBarChart
            items={dashboard?.basicCharts?.likesPerPlatform || []}
            formatValue={formatCompactNumber}
            emptyLabel={t('anaNoMatchedWorks')}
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
            emptyLabel={t('anaNoMatchedWorks')}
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
            emptyLabel={t('anaNoMatchedWorks')}
          />
        </div>
      </div>

      {followerEvo.hasTrend ? (
        <div className="omnimux-social-card">
          <div className="omnimux-social-card-head">
            <h2 className="omnimux-social-card-title">{t('anaFollowerTitle')}</h2>
          </div>
          <LineAreaChart
            series={followerSeries}
            labels={followerDates}
            formatValue={formatCompactNumber}
            emptyLabel={t('anaFollowerDay1Note')}
          />
        </div>
      ) : (
        <div className="omnimux-social-card omnimux-social-card-compact">
          <div className="omnimux-social-card-head">
            <span className="omnimux-social-row">
              <h2 className="omnimux-social-card-title">{t('anaFollowerTitle')}</h2>
              <span className="omnimux-social-muted-tag">{t('anaDay1Tag')}</span>
            </span>
            <span className="omnimux-social-subline">{t('anaFollowerDay1Note')}</span>
          </div>
        </div>
      )}

      {(cadence.length > 0 || decay.length > 0) && (
        <details className="omnimux-social-disclosure">
          <summary>
            <span className="omnimux-social-row">
              <span>{t('anaStrategyTitle')}</span>
              <span className="omnimux-social-muted-tag">{cadence.length + decay.length}</span>
            </span>
          </summary>
          <div className="omnimux-social-disclosure-body">
            <div className="omnimux-social-two-col">
              <div>
                <h3 className="omnimux-social-section-title">{t('anaStrategyCadence')}</h3>
                <div className="omnimux-social-kv-list">
                  {cadence.map((row) => (
                    <div key={row.bracket} className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{row.bracket}</span>
                      <span className="omnimux-social-kv-v">
                        {row.avgEr != null ? formatPercent(row.avgEr) : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h3 className="omnimux-social-section-title">{t('anaStrategyDecay')}</h3>
                <div className="omnimux-social-kv-list">
                  {decay.map((row) => (
                    <div key={row.bucket} className="omnimux-social-kv">
                      <span className="omnimux-social-kv-k">{row.bucket}</span>
                      <span className="omnimux-social-kv-v">
                        {`${row.postsCount} / ${formatCompactNumber(row.views)}`}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </details>
      )}
    </>
  )
}
