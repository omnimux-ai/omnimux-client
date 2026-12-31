import { useMemo } from 'react'
import {
  Badge,
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from 'dsh-ui-kit'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { SelectionCheckbox } from '../AccountCard.jsx'
import { PaginationBar } from '../PaginationBar.jsx'
import { PlatformBadge } from '../platforms.js'
import { ChartEmptyState } from './SvgChart.jsx'
import { healthLabelKey, healthVariant, WorkCompareCard } from './WorkCompareCard.jsx'
import { buildAnalyticsCsv, downloadCsv } from './csv.js'
import { formatCompactNumber, formatDateTime, formatPercent, formatSignedNumber } from './format.js'
import { nextSortState, sortRows } from './sort.js'

const METRIC_COLS = [
  ['views', 'anaColViews', 'right'],
  ['likes', 'anaColLikes', 'right'],
  ['comments', 'anaColComments', 'right'],
  ['shares', 'anaColShares', 'right'],
  ['collects', 'anaColCollects', 'right'],
  ['er', 'anaColEr', 'right'],
]

const PLATFORM_COLS = [
  ['label', 'anaColPlatform', 'left'],
  ['accountsCount', 'anaColAccounts', 'right'],
  ['followersCount', 'anaColFollowers', 'right'],
  ['postsCount', 'anaColPosts', 'right'],
  ...METRIC_COLS,
]

const POST_COLS = [
  ['title', 'anaColTitle', 'left'],
  ['platformLabel', 'anaColPlatform', 'left'],
  ['handle', 'anaColAccount', 'left'],
  ...METRIC_COLS,
  ['publishedAtMs', 'anaColPublished', 'right'],
]

const HEALTH_FILTERS = [
  ['all', 'anaHealthAll'],
  ['surging', 'anaHealthSurging'],
  ['stalled', 'anaHealthStalled'],
  ['zero_views', 'anaHealthZero'],
]

function metricCells(row) {
  return METRIC_COLS.map(([key, , align]) => (
    <TableCell key={key} align={align} className="omnimux-social-table-num">
      {key === 'er' ? formatPercent(row.er) : formatCompactNumber(row[key])}
    </TableCell>
  ))
}

export function AnalyticsTablesSection({
  dashboard,
  platformSort,
  setPlatformSort,
  postSort,
  setPostSort,
  healthFilter = 'all',
  onHealthFilterChange,
  page = 1,
  pageSize = 20,
  onPageChange,
  onPageSizeChange,
  selectedCompareIds = [],
  compareResult = null,
  compareLoading = false,
  compareError = null,
  onToggleCompare,
  onClearCompare,
  onInspectWork,
  exportFilename,
  t,
}) {
  const platformRows = useMemo(
    () => sortRows(dashboard.platformBreakdown || [], platformSort),
    [dashboard.platformBreakdown, platformSort],
  )
  const filteredByHealthPosts = useMemo(() => {
    const all = dashboard.topPosts || []
    if (!healthFilter || healthFilter === 'all') return all
    return all.filter((post) => post?.health === healthFilter)
  }, [dashboard.topPosts, healthFilter])
  const postRows = useMemo(
    () => sortRows(filteredByHealthPosts, postSort),
    [filteredByHealthPosts, postSort],
  )
  const totalPosts = postRows.length
  const totalPages = Math.max(1, Math.ceil(totalPosts / Math.max(1, pageSize)))
  const safePage = Math.max(1, Math.min(totalPages, page))
  const pagedPosts = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return postRows.slice(start, start + pageSize)
  }, [postRows, safePage, pageSize])

  const selectedSet = useMemo(() => new Set(selectedCompareIds), [selectedCompareIds])
  const diag = dashboard.diagnostics || {}

  const renderHeader = (columns, sort, setSort, extraHeads = null) => (
    <TableHeader>
      <TableRow>
        {columns.map(([key, labelKey, align]) => (
          <TableHead
            key={key}
            scope="col"
            align={align}
            sortable
            sortDirection={sort.key === key ? sort.dir : null}
            onClick={() => setSort((current) => nextSortState(current, key))}
          >
            {t(labelKey)}
          </TableHead>
        ))}
        {extraHeads}
      </TableRow>
    </TableHeader>
  )

  const handleExport = () => {
    const csv = buildAnalyticsCsv({ topPosts: postRows, platformBreakdown: platformRows })
    downloadCsv(csv, exportFilename)
  }

  const filterCounts = {
    all: (dashboard.topPosts || []).length,
    surging: diag.surgingCount ?? (dashboard.topPosts || []).filter((p) => p?.health === 'surging').length,
    stalled: diag.stalledCount ?? (dashboard.topPosts || []).filter((p) => p?.health === 'stalled').length,
    zero_views: diag.zeroViewsCount ?? (dashboard.topPosts || []).filter((p) => p?.health === 'zero_views').length,
  }

  return (
    <>
      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('anaPlatformTableTitle')}</h2>
            <span className="omnimux-social-muted-tag">{platformRows.length}</span>
          </span>
        </div>
        {platformRows.length === 0 ? (
          <ChartEmptyState icon="table" label={t('anaEmptyNoPlatforms')} compact />
        ) : (
          <div className="omnimux-social-analytics-table-scroll">
            <Table stickyHeader dense>
              {renderHeader(PLATFORM_COLS, platformSort, setPlatformSort)}
              <TableBody>
                {platformRows.map((row) => {
                  const meta = getPlatformMeta(row.platform)
                  return (
                    <TableRow key={row.platform}>
                      <TableCell className="omnimux-social-table-nowrap">
                        <span className="omnimux-social-table-inline-row">
                          <PlatformBadge platform={row.platform} size={16} shape="rounded" />
                          <span>{row.label || meta.label}</span>
                        </span>
                      </TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.accountsCount)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.followersCount)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.postsCount)}</TableCell>
                      {metricCells(row)}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <WorkCompareCard
        selectedCount={selectedCompareIds.length}
        comparison={compareResult}
        loading={compareLoading}
        error={compareError}
        onClear={onClearCompare}
        onInspectWork={onInspectWork}
        t={t}
      />

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('anaTopPostsTitle')}</h2>
            <span className="omnimux-social-muted-tag">{postRows.length}</span>
          </span>
          <div className="omnimux-social-row">
            {typeof onHealthFilterChange === 'function' && (
              <div className="omnimux-social-health-pills" role="group" aria-label={t('anaColHealth')}>
                {HEALTH_FILTERS.map(([id, key]) => (
                  <Button
                    key={id}
                    variant={healthFilter === id ? 'secondary' : 'ghost'}
                    size="xs"
                    data-health-filter={id}
                    aria-pressed={healthFilter === id}
                    onClick={() => onHealthFilterChange(id)}
                  >
                    {`${t(key)} ${filterCounts[id] ?? 0}`}
                  </Button>
                ))}
              </div>
            )}
            {postRows.length > 0 && <span className="omnimux-social-muted-tag">{t('anaCsvSortedNote')}</span>}
            <Button
              variant="outline"
              size="xs"
              disabled={postRows.length === 0 && platformRows.length === 0}
              onClick={handleExport}
            >
              {t('anaExportCsv')}
            </Button>
          </div>
        </div>
        {pagedPosts.length === 0 ? (
          <ChartEmptyState
            icon="table"
            label={healthFilter !== 'all' ? t('anaEmptyNoHealthMatch') : t('anaNoMatchedWorks')}
            action={healthFilter !== 'all' && typeof onHealthFilterChange === 'function' ? (
              <Button variant="secondary" size="xs" onClick={() => onHealthFilterChange('all')}>
                {t('anaShowAllWorks')}
              </Button>
            ) : null}
          />
        ) : (
          <div className="omnimux-social-analytics-table-scroll">
            <Table stickyHeader dense>
              {renderHeader(
                POST_COLS,
                postSort,
                setPostSort,
                <>
                  <TableHead scope="col" align="right">{t('anaColGrowth')}</TableHead>
                  <TableHead scope="col">{t('anaColHealth')}</TableHead>
                  <TableHead scope="col" align="right">{t('anaColActions')}</TableHead>
                </>,
              )}
              <TableBody>
                {pagedPosts.map((post) => {
                  const rowKey = post.id || `${post.accountId}:${post.itemId}`
                  const titleText = post.title || post.itemId || ''
                  const platformText = post.platformLabel || post.platform || ''
                  const handleText = post.handle || ''
                  const hKey = healthLabelKey(post.health)
                  const viewsDelta = post.growth?.viewsDelta
                  const isCompared = selectedSet.has(rowKey)
                  return (
                    <TableRow key={rowKey} data-work-row-id={rowKey}>
                      <TableCell className="omnimux-social-analytics-title-cell">
                        {post.url && /^https?:\/\//i.test(post.url) ? (
                          <a
                            href={post.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="omnimux-social-analytics-link omnimux-social-analytics-title-text"
                            title={titleText}
                          >
                            {titleText}
                          </a>
                        ) : (
                          <span className="omnimux-social-analytics-title-text" title={titleText}>
                            {titleText}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="omnimux-social-table-nowrap">{platformText}</TableCell>
                      <TableCell className="omnimux-social-table-nowrap">
                        <span className="omnimux-social-analytics-handle-text" title={handleText}>
                          {handleText}
                        </span>
                      </TableCell>
                      {metricCells(post)}
                      <TableCell align="right" className="omnimux-social-table-num">{formatDateTime(post.publishedAt || post.publishedAtMs)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">
                        {viewsDelta != null ? formatSignedNumber(viewsDelta) : '—'}
                      </TableCell>
                      <TableCell className="omnimux-social-table-nowrap">
                        {hKey ? (
                          post.health === 'healthy'
                            ? <span className="omnimux-social-muted-tag">{t(hKey)}</span>
                            : <Badge variant={healthVariant(post.health)}>{t(hKey)}</Badge>
                        ) : '—'}
                      </TableCell>
                      <TableCell align="right" className="omnimux-social-table-nowrap">
                        <div className="omnimux-social-row">
                          {typeof onToggleCompare === 'function' && (
                            <SelectionCheckbox
                              checked={isCompared}
                              label={`${t('anaActionCompare')} ${titleText}`}
                              dataProps={{ 'data-work-compare-check': rowKey }}
                              onToggle={() => onToggleCompare(rowKey)}
                            />
                          )}
                          {typeof onInspectWork === 'function' && (
                            <Button
                              variant="ghost"
                              size="xs"
                              data-work-trend-btn={rowKey}
                              onClick={() => onInspectWork(post)}
                            >
                              {t('anaActionTrend')}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
        <PaginationBar
          total={totalPosts}
          page={safePage}
          pageSize={pageSize}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          t={t}
          dataScope="analytics-posts"
        />
      </div>
    </>
  )
}
