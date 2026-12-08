import { useMemo, useState } from 'react'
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
import { formatCompactNumber, formatDateTime, formatPercent } from './format.js'
import { nextSortState, sortRows } from './sort.js'
import { resolveChartPlatformColor } from './SvgChart.jsx'

const PLATFORM_COLS = [
  ['label', 'anaColPlatform', 'left'],
  ['accountsCount', 'anaColAccounts', 'right'],
  ['followersCount', 'anaColFollowers', 'right'],
  ['postsCount', 'anaColPosts', 'right'],
  ['views', 'anaColViews', 'right'],
  ['likes', 'anaColLikes', 'right'],
  ['comments', 'anaColComments', 'right'],
  ['shares', 'anaColShares', 'right'],
  ['collects', 'anaColCollects', 'right'],
  ['er', 'anaColEr', 'right'],
]

const POST_COLS = [
  ['title', 'anaColTitle', 'left'],
  ['platformLabel', 'anaColPlatform', 'left'],
  ['handle', 'anaColAccount', 'left'],
  ['views', 'anaColViews', 'right'],
  ['likes', 'anaColLikes', 'right'],
  ['comments', 'anaColComments', 'right'],
  ['shares', 'anaColShares', 'right'],
  ['collects', 'anaColCollects', 'right'],
  ['er', 'anaColEr', 'right'],
  ['publishedAtMs', 'anaColPublished', 'right'],
]

export function AnalyticsTablesSection({
  dashboard = {},
  onExportCsv,
  sortKey,
  sortDir,
  onSortChange,
  t,
}) {
  const [platformSort, setPlatformSort] = useState({ key: 'views', dir: 'desc' })
  const [localPostSort, setLocalPostSort] = useState({ key: 'views', dir: 'desc' })
  const isControlledSort = sortKey !== undefined
  const postSort = useMemo(
    () => (isControlledSort ? { key: sortKey, dir: sortDir || 'desc' } : localPostSort),
    [isControlledSort, sortKey, sortDir, localPostSort],
  )
  const handlePostSort = (colKey) => {
    const next = nextSortState(postSort, colKey)
    if (!isControlledSort) {
      setLocalPostSort(next)
    }
    onSortChange?.(next)
  }

  const platformRows = useMemo(
    () => sortRows(dashboard?.platformBreakdown || [], platformSort),
    [dashboard?.platformBreakdown, platformSort],
  )
  const postRows = useMemo(
    () => sortRows(dashboard?.topPosts || [], postSort),
    [dashboard?.topPosts, postSort],
  )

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
            <TableHeader>
              <TableRow>
                {PLATFORM_COLS.map(([key, labelKey, align]) => (
                  <TableHead
                    key={key}
                    scope="col"
                    align={align}
                    sortable
                    sortDirection={platformSort.key === key ? platformSort.dir : null}
                    onClick={() => setPlatformSort((cur) => nextSortState(cur, key))}
                  >
                    {t(labelKey)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {platformRows.map((row) => {
                const meta = getPlatformMeta(row.platform)
                return (
                  <TableRow key={row.platform}>
                    <TableCell>
                      <span className="omnimux-social-row">
                        <svg width="8" height="8" viewBox="0 0 8 8" aria-hidden="true">
                          <circle cx="4" cy="4" r="4" fill={resolveChartPlatformColor(row.platform)} />
                        </svg>
                        <span>{row.label || meta.label}</span>
                      </span>
                    </TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.accountsCount)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.followersCount)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.postsCount)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.views)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.likes)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.comments)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.shares)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(row.collects)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatPercent(row.er)}</TableCell>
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
              onClick={() => onExportCsv?.(postRows, postSort)}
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
              <TableHeader>
                <TableRow>
                  {POST_COLS.map(([key, labelKey, align]) => (
                    <TableHead
                      key={key}
                      scope="col"
                      align={align}
                      sortable
                      sortDirection={postSort.key === key ? postSort.dir : null}
                      onClick={() => handlePostSort(key)}
                    >
                      {t(labelKey)}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {postRows.map((post) => (
                  <TableRow key={post.id || `${post.accountId}:${post.itemId}`}>
                    <TableCell className="omnimux-social-analytics-title-cell">
                      {post.url && /^https?:\/\//i.test(post.url) ? (
                        <a
                          href={post.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="omnimux-social-analytics-link"
                        >
                          {post.title || post.itemId}
                        </a>
                      ) : (
                        <span>{post.title || post.itemId}</span>
                      )}
                    </TableCell>
                    <TableCell>{post.platformLabel || post.platform}</TableCell>
                    <TableCell>{post.handle}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(post.views)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(post.likes)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(post.comments)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(post.shares)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(post.collects)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatPercent(post.er)}</TableCell>
                    <TableCell align="right" className="omnimux-social-table-num">{formatDateTime(post.publishedAt || post.publishedAtMs)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </div>
    </>
  )
}
