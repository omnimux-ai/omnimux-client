import { useMemo } from 'react'
import {
  Button,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from 'dsh-ui-kit'
import { getPlatformMeta } from 'dsh-ui-kit/social-platforms'
import { buildAnalyticsCsv, downloadCsv } from './csv.js'
import { formatCompactNumber, formatDateTime, formatPercent } from './format.js'
import { nextSortState, sortRows } from './sort.js'
import { resolveChartPlatformColor } from './SvgChart.jsx'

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
  exportFilename,
  t,
}) {
  const platformRows = useMemo(
    () => sortRows(dashboard.platformBreakdown || [], platformSort),
    [dashboard.platformBreakdown, platformSort],
  )
  const postRows = useMemo(
    () => sortRows(dashboard.topPosts || [], postSort),
    [dashboard.topPosts, postSort],
  )

  const renderHeader = (columns, sort, setSort) => (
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
      </TableRow>
    </TableHeader>
  )

  const handleExport = () => {
    const csv = buildAnalyticsCsv({ topPosts: postRows, platformBreakdown: platformRows })
    downloadCsv(csv, exportFilename)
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
                        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                          <circle cx="4" cy="4" r="4" fill={resolveChartPlatformColor(row.platform)} />
                        </svg>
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
      </div>

      <div className="omnimux-social-card">
        <div className="omnimux-social-card-head">
          <span className="omnimux-social-row">
            <h2 className="omnimux-social-card-title">{t('anaTopPostsTitle')}</h2>
            <span className="omnimux-social-muted-tag">{postRows.length}</span>
          </span>
          <div className="omnimux-social-row">
            <span className="omnimux-social-muted-tag">{t('anaCsvSortedNote')}</span>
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
        {postRows.length === 0 ? (
          <div className="omnimux-social-subline">{t('anaNoMatchedWorks')}</div>
        ) : (
          <div className="omnimux-social-analytics-table-scroll">
            <Table stickyHeader dense>
              {renderHeader(POST_COLS, postSort, setPostSort)}
              <TableBody>
                {postRows.map((post) => {
                  const titleText = post.title || post.itemId || ''
                  const platformText = post.platformLabel || post.platform || ''
                  const handleText = post.handle || ''
                  return (
                    <TableRow key={post.id || `${post.accountId}:${post.itemId}`}>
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
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </>
  )
}
