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

export function AnalyticsTablesSection({ dashboard = {}, onExportCsv, t }) {
  const [platformSort, setPlatformSort] = useState({ key: 'views', dir: 'desc' })
  const [postSort, setPostSort] = useState({ key: 'views', dir: 'desc' })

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
                          <circle cx="4" cy="4" r="4" fill={meta.color} />
                        </svg>
                        <span>{row.label || meta.label}</span>
                      </span>
                    </TableCell>
                    <TableCell align="right">{formatCompactNumber(row.accountsCount)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.followersCount)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.postsCount)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.views)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.likes)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.comments)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.shares)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(row.collects)}</TableCell>
                    <TableCell align="right">{formatPercent(row.er)}</TableCell>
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
          <Button variant="outline" size="xs" onClick={() => onExportCsv?.(postRows)}>
            {t('anaExportCsv')}
          </Button>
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
                      onClick={() => setPostSort((cur) => nextSortState(cur, key))}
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
                    <TableCell align="right">{formatCompactNumber(post.views)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(post.likes)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(post.comments)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(post.shares)}</TableCell>
                    <TableCell align="right">{formatCompactNumber(post.collects)}</TableCell>
                    <TableCell align="right">{formatPercent(post.er)}</TableCell>
                    <TableCell align="right">{formatDateTime(post.publishedAt || post.publishedAtMs)}</TableCell>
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
