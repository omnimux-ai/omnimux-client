import {
  Badge,
  Button,
  Drawer,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from 'dsh-ui-kit'
import { PlatformBadge } from '../platforms.js'
import { healthLabelKey, healthVariant } from './WorkCompareCard.jsx'
import { buildWorkHistoryCsv, downloadCsv } from './csv.js'
import { formatCompactNumber, formatDateTime, formatPercent, formatSignedNumber } from './format.js'

export function WorkGrowthDrawer({
  open = false,
  work = null,
  history = [],
  loading = false,
  error = null,
  onRetry,
  onClose,
  t,
}) {
  const safeHistory = Array.isArray(history) ? history : []
  const growth = work?.growth || null
  const hKey = healthLabelKey(work?.health)
  const sortedPoints = [...safeHistory].reverse()

  const handleExport = () => {
    if (!work) return
    const csv = buildWorkHistoryCsv(work, safeHistory)
    const slug = String(work.itemId || work.id || 'work').replace(/[^a-zA-Z0-9_-]+/g, '_')
    downloadCsv(csv, `omnimux-social-work-${slug}.csv`)
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('anaDrawerTitle')}
      width="min(480px, 100vw)"
      footer={
        work ? (
          <div className="omnimux-social-toolbar-row">
            <Button variant="ghost" size="sm" onClick={onClose}>
              {t('anaDrawerClose')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              data-work-history-export="true"
              disabled={loading || safeHistory.length === 0}
              onClick={handleExport}
            >
              {t('anaDrawerExportCsv')}
            </Button>
          </div>
        ) : null
      }
    >
      {error ? (
        <div className="omnimux-social-banner" data-tone="error" role="alert">
          <div className="omnimux-social-banner-copy">
            <div className="omnimux-social-banner-title">{t('anaErrorTitle')}</div>
            <div className="omnimux-social-banner-desc">{error}</div>
          </div>
          {typeof onRetry === 'function' && (
            <Button variant="primary" size="xs" onClick={onRetry}>
              {t('anaRetry')}
            </Button>
          )}
        </div>
      ) : work ? (
        <div className="omnimux-social-drawer-section" data-work-growth-drawer="true">
          <div className="omnimux-social-card-head">
            <div className="omnimux-social-card-title">
              <PlatformBadge platform={work.platform} size={18} shape="rounded" />
              <span>{work.title || work.itemId}</span>
            </div>
            {hKey && <Badge variant={healthVariant(work.health)}>{t(hKey)}</Badge>}
          </div>

          <div className="omnimux-social-row">
            <span className="omnimux-social-subline" data-drawer-points-count="true">
              {loading
                ? t('anaSyncing')
                : t('anaDrawerPointsCount').replace('{n}', String(safeHistory.length))}
            </span>
            {growth?.windowHours != null && (
              <span className="omnimux-social-muted-tag">
                {t('anaDrawerWindowHours').replace('{h}', String(growth.windowHours))}
              </span>
            )}
          </div>

          <div className="omnimux-social-drawer-kpi-grid">
            <div className="omnimux-social-card">
              <div className="omnimux-social-subline">{t('anaColViews')}</div>
              <strong>{formatCompactNumber(work.views ?? work.viewCount)}</strong>
              <span className="omnimux-social-subline">
                {growth?.viewsDelta != null ? formatSignedNumber(growth.viewsDelta) : '—'}
              </span>
            </div>
            <div className="omnimux-social-card">
              <div className="omnimux-social-subline">{t('anaColLikes')}</div>
              <strong>{formatCompactNumber(work.likes ?? work.likeCount)}</strong>
              <span className="omnimux-social-subline">
                {growth?.likesDelta != null ? formatSignedNumber(growth.likesDelta) : '—'}
              </span>
            </div>
            <div className="omnimux-social-card">
              <div className="omnimux-social-subline">{t('anaColComments')}</div>
              <strong>{formatCompactNumber(work.comments ?? work.commentCount)}</strong>
              <span className="omnimux-social-subline">
                {growth?.commentsDelta != null ? formatSignedNumber(growth.commentsDelta) : '—'}
              </span>
            </div>
            <div className="omnimux-social-card">
              <div className="omnimux-social-subline">{t('anaColEr')}</div>
              <strong>{formatPercent(work.er)}</strong>
              <span className="omnimux-social-subline">
                {growth?.viewsRate != null ? formatPercent(growth.viewsRate) : '—'}
              </span>
            </div>
          </div>

          {loading ? (
            <div className="omnimux-social-subline" data-drawer-history-loading="true" role="status">
              {t('anaSyncing')}
            </div>
          ) : safeHistory.length < 2 && (
            <div className="omnimux-social-notice" data-drawer-empty-history="true" role="status">
              <span>{t('anaDrawerEmptyHistory')}</span>
            </div>
          )}

          {!loading && sortedPoints.length > 0 && (
            <div className="omnimux-social-analytics-table-scroll">
              <Table dense>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t('anaDrawerColTime')}</TableHead>
                    <TableHead scope="col" align="right">{t('anaColViews')}</TableHead>
                    <TableHead scope="col" align="right">{t('anaColLikes')}</TableHead>
                    <TableHead scope="col" align="right">{t('anaColComments')}</TableHead>
                    <TableHead scope="col" align="right">{t('anaColShares')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedPoints.map((pt, idx) => (
                    <TableRow key={`${pt.at}:${idx}`}>
                      <TableCell className="omnimux-social-table-nowrap">{formatDateTime(pt.at)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(pt.views)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(pt.likes)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(pt.comments)}</TableCell>
                      <TableCell align="right" className="omnimux-social-table-num">{formatCompactNumber(pt.shares)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      ) : null}
    </Drawer>
  )
}
