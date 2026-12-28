import { useMemo, useState } from 'react'
import { Button, DropdownSelect, IconPlusOutline16 } from 'dsh-ui-kit'
import {
  deriveHeatmapModel,
  getMonthCells,
  getWeekDays,
  placePublishTasksOnCalendar,
  resolveDropTargetIso,
  TIME_BANDS,
  toLocalDatetimeInput,
} from './calendar-utils.js'
import { buildPlatformSelectOptions, PlatformBadge } from './platforms.js'

function ChevronLeftGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m8.8 3.2-3.8 3.8 3.8 3.8" />
    </svg>
  )
}

function ChevronRightGlyph() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m5.2 3.2 3.8 3.8-3.8 3.8" />
    </svg>
  )
}

function statusDotTone(status) {
  if (status === 'published' || status === 'saved_to_platform_draft') return 'success'
  if (status === 'needs_human_auth' || status === 'paused_schedule' || status === 'missed') return 'warn'
  if (status === 'failed' || status === 'uncertain') return 'error'
  return 'info'
}

function CalendarEntryPill({ entry, onSelectRecord, onDragStartEntry }) {
  return (
    <div
      className="omnimux-social-cal-pill"
      role="button"
      tabIndex={0}
      draggable={entry.draggable}
      data-calendar-task-id={entry.taskId}
      data-calendar-record-id={entry.recordId}
      data-status={entry.status}
      onDragStart={(e) => {
        if (!entry.draggable) return
        e.dataTransfer?.setData?.('text/plain', entry.id)
        onDragStartEntry?.(entry)
      }}
      onClick={() => onSelectRecord?.(entry.record)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelectRecord?.(entry.record)
        }
      }}
    >
      <div className="omnimux-social-cal-pill-top">
        <span className="omnimux-social-cal-pill-time">
          <PlatformBadge platform={entry.platform} size={16} shape="rounded" />
          <span className="omnimux-social-table-num">{entry.timeLabel}</span>
        </span>
        <span className="omnimux-social-dot" data-tone={statusDotTone(entry.status)} aria-hidden="true" />
      </div>
      <div className="omnimux-social-cal-pill-title">{entry.title || entry.handle}</div>
      {entry.handle && <div className="omnimux-social-cal-pill-acc">{entry.handle}</div>}
    </div>
  )
}

/**
 * Visual week/month content calendar with honest measured vs reference heatmap overlay,
 * drag-and-drop rescheduling for `scheduled`/`paused_schedule` tasks, and blank-slot quick compose.
 */
export function ContentCalendar({
  publishRecords = [],
  analyticsHeatmap = null,
  onSelectRecord,
  onRescheduleTask,
  onQuickScheduleAt,
  onNewCompose,
  onNotify,
  t,
}) {
  const [viewMode, setViewMode] = useState('week')
  const [anchorDate, setAnchorDate] = useState(() => new Date())
  const [heatmapOn, setHeatmapOn] = useState(true)
  const [platformFilter, setPlatformFilter] = useState('all')
  const [dragEntry, setDragEntry] = useState(null)
  const [dropKey, setDropKey] = useState(null)

  const english = t('calViewWeek') === 'Week'
  const weekDays = useMemo(() => getWeekDays(anchorDate, { english }), [anchorDate, english])
  const monthCells = useMemo(() => getMonthCells(anchorDate), [anchorDate])
  const heatModel = useMemo(() => deriveHeatmapModel(analyticsHeatmap, { english }), [analyticsHeatmap, english])
  const entries = useMemo(
    () => placePublishTasksOnCalendar(publishRecords, { platformFilter }),
    [publishRecords, platformFilter],
  )
  const platformOptions = useMemo(() => buildPlatformSelectOptions(t('filterAll')), [t])

  const entriesByDayBand = useMemo(() => {
    const map = new Map()
    for (const item of entries) {
      const k = `${item.dateKey}|${item.bandKey}`
      const list = map.get(k) || []
      list.push(item)
      map.set(k, list)
    }
    return map
  }, [entries])

  const entriesByDay = useMemo(() => {
    const map = new Map()
    for (const item of entries) {
      const list = map.get(item.dateKey) || []
      list.push(item)
      map.set(item.dateKey, list)
    }
    return map
  }, [entries])

  const shiftAnchor = (dir) => {
    const next = new Date(anchorDate)
    if (viewMode === 'month') next.setMonth(next.getMonth() + dir)
    else next.setDate(next.getDate() + dir * 7)
    setAnchorDate(next)
  }

  const periodLabel = viewMode === 'month'
    ? `${anchorDate.getFullYear()}-${String(anchorDate.getMonth() + 1).padStart(2, '0')}`
    : `${weekDays[0].monthNum}/${weekDays[0].dayNum} - ${weekDays[6].monthNum}/${weekDays[6].dayNum}`

  const handleDropCell = async (dateKey, bandKey) => {
    const active = dragEntry
    setDropKey(null)
    setDragEntry(null)
    if (!active || !active.draggable) return
    const target = resolveDropTargetIso(dateKey, bandKey)
    if (!target.ok) {
      if (target.isPast) onNotify?.(t('calDropPastError'), true)
      return
    }
    await onRescheduleTask?.(active.recordId, active.task, target.iso)
  }

  const handleQuickAdd = (dateKey, band) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
    if (!match) return
    const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), band.defaultHour, band.defaultMinute, 0, 0)
    const fallbackMs = Date.now() + 30 * 60_000
    const chosen = dt.getTime() > fallbackMs ? dt : new Date(fallbackMs)
    onQuickScheduleAt?.(toLocalDatetimeInput(chosen))
  }

  return (
    <div
      className="omnimux-social-cal-wrap"
      data-content-calendar="true"
      data-calendar-view={viewMode}
      data-calendar-heatmap={heatmapOn ? 'on' : 'off'}
      data-heatmap-source={heatModel.source}
    >
      <div className="omnimux-social-cal-toolbar">
        <div className="omnimux-social-row">
          <div className="omnimux-social-seg-group" role="group" aria-label={t('pubSubTabCalendar')}>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-seg-btn"
              data-cal-view-btn="week"
              data-active={viewMode === 'week' ? 'true' : 'false'}
              aria-pressed={viewMode === 'week'}
              onClick={() => setViewMode('week')}
            >
              {t('calViewWeek')}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              staticScale
              className="omnimux-social-seg-btn"
              data-cal-view-btn="month"
              data-active={viewMode === 'month' ? 'true' : 'false'}
              aria-pressed={viewMode === 'month'}
              onClick={() => setViewMode('month')}
            >
              {t('calViewMonth')}
            </Button>
          </div>

          <Button
            variant="secondary"
            size="xs"
            data-cal-heat-toggle="true"
            aria-pressed={heatmapOn}
            onClick={() => setHeatmapOn((v) => !v)}
          >
            {t('calHeatmapToggle')}
          </Button>

          <span
            className="omnimux-social-cal-legend"
            data-source={heatModel.source}
            data-heatmap-badge="true"
          >
            {heatModel.source === 'measured' ? t('calHeatmapMeasured') : t('calHeatmapReference')}
          </span>

          <DropdownSelect
            prefix={t('filterPrefixPlatform')}
            value={platformFilter}
            options={platformOptions}
            onChange={setPlatformFilter}
            aria-label={t('colPlatform')}
          />
        </div>

        <div className="omnimux-social-row">
          <div className="omnimux-social-cal-nav">
            <Button variant="ghost" size="xs" aria-label={t('calPrevPeriod')} onClick={() => shiftAnchor(-1)}>
              <ChevronLeftGlyph />
            </Button>
            <Button variant="ghost" size="xs" onClick={() => setAnchorDate(new Date())}>
              {t('calToday')}
            </Button>
            <Button variant="ghost" size="xs" aria-label={t('calNextPeriod')} onClick={() => shiftAnchor(1)}>
              <ChevronRightGlyph />
            </Button>
            <span className="omnimux-social-cal-period omnimux-social-table-num">{periodLabel}</span>
          </div>

          <Button
            variant="primary"
            size="sm"
            leadingIcon={<IconPlusOutline16 size={14} />}
            onClick={onNewCompose}
          >
            {t('pubAddDraft')}
          </Button>
        </div>
      </div>

      {viewMode === 'month' ? (
        <div className="omnimux-social-cal-frame">
          <div className="omnimux-social-cal-month-grid">
            {weekDays.map((day) => (
              <div key={`mh-${day.dayIndex}`} className="omnimux-social-cal-col-head omnimux-social-cal-month-head">
                {day.label}
              </div>
            ))}
            {monthCells.map((cell) => {
              const cellEntries = entriesByDay.get(cell.key) || []
              return (
                <div
                  key={cell.key}
                  className="omnimux-social-cal-month-cell"
                  data-muted={cell.inCurrentMonth ? 'false' : 'true'}
                  data-date-key={cell.key}
                >
                  <span className="omnimux-social-cal-month-num" data-today={cell.isToday ? 'true' : 'false'}>
                    {cell.dayNum}
                  </span>
                  {cellEntries.slice(0, 2).map((entry) => (
                    <Button
                      key={entry.id}
                      variant="ghost"
                      size="xs"
                      staticScale
                      className="omnimux-social-cal-month-pill"
                      onClick={() => onSelectRecord?.(entry.record)}
                    >
                      <PlatformBadge platform={entry.platform} size={14} shape="rounded" />
                      <span className="omnimux-social-table-num">{entry.timeLabel}</span>
                    </Button>
                  ))}
                  {cellEntries.length > 2 && (
                    <span className="omnimux-social-subline omnimux-social-table-num">
                      {t('calMoreCount').replace('{n}', String(cellEntries.length - 2))}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <div className="omnimux-social-cal-frame">
          <div className="omnimux-social-cal-week-grid">
            <div className="omnimux-social-cal-corner" />
            {weekDays.map((day) => (
              <div
                key={day.key}
                className="omnimux-social-cal-col-head"
                data-today={day.isToday ? 'true' : 'false'}
              >
                <span>{day.label}</span>
                <strong>{day.dayNum}</strong>
              </div>
            ))}

            {TIME_BANDS.map((band) => (
              <div key={band.key} className="omnimux-social-cal-band-row">
                <div className="omnimux-social-cal-band-label">
                  <span>{t(band.labelKey)}</span>
                  <span className="omnimux-social-table-num">{band.rangeText}</span>
                </div>
                {weekDays.map((day) => {
                  const cellKey = `${day.key}|${band.key}`
                  const heatLevel = heatmapOn ? (heatModel.intensityByDayBand.get(`${day.dayIndex}|${band.key}`) || 0) : 0
                  const cellEntries = entriesByDayBand.get(cellKey) || []
                  return (
                    <div
                      key={cellKey}
                      className="omnimux-social-cal-cell"
                      data-date-key={day.key}
                      data-band-key={band.key}
                      data-heat-level={heatLevel || undefined}
                      data-heat-source={heatLevel ? heatModel.source : undefined}
                      data-drop-hover={dropKey === cellKey ? 'true' : undefined}
                      onDragOver={(e) => {
                        if (!dragEntry) return
                        e.preventDefault()
                        if (dropKey !== cellKey) setDropKey(cellKey)
                      }}
                      onDragLeave={() => {
                        if (dropKey === cellKey) setDropKey(null)
                      }}
                      onDrop={(e) => {
                        e.preventDefault()
                        void handleDropCell(day.key, band.key)
                      }}
                    >
                      {cellEntries.map((entry) => (
                        <CalendarEntryPill
                          key={entry.id}
                          entry={entry}
                          onSelectRecord={onSelectRecord}
                          onDragStartEntry={setDragEntry}
                        />
                      ))}
                      <Button
                        variant="ghost"
                        size="xs"
                        staticScale
                        className="omnimux-social-cal-add-btn"
                        data-cal-quick-add={cellKey}
                        onClick={() => handleQuickAdd(day.key, band)}
                      >
                        {t('calAddHere')}
                      </Button>
                    </div>
                  )
                })}
              </div>
            ))}
          </div>

          <div className="omnimux-social-cal-agenda">
            {weekDays.map((day) => {
              const dayEntries = entriesByDay.get(day.key) || []
              return (
                <div key={day.key} className="omnimux-social-cal-agenda-day">
                  <div className="omnimux-social-cal-agenda-head" data-today={day.isToday ? 'true' : 'false'}>
                    <span>{`${day.label} ${day.monthNum}/${day.dayNum}`}</span>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => handleQuickAdd(day.key, TIME_BANDS[2])}
                    >
                      {t('calAddHere')}
                    </Button>
                  </div>
                  {dayEntries.length === 0 ? (
                    <span className="omnimux-social-subline">{t('calEmptyWeekHint')}</span>
                  ) : (
                    dayEntries.map((entry) => (
                      <CalendarEntryPill
                        key={entry.id}
                        entry={entry}
                        onSelectRecord={onSelectRecord}
                      />
                    ))
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
