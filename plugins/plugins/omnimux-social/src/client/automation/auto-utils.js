const ENGLISH_PRINTABLE_RE = /^[\x20-\x7E]+$/

export function parseKeywordLines(rawText = '') {
  const seen = new Set()
  const out = []
  for (const line of String(rawText || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || seen.has(trimmed)) continue
    seen.add(trimmed)
    out.push(trimmed)
  }
  return out
}

export function findNonEnglishKeywords(keywords = []) {
  return (keywords || []).filter((kw) => typeof kw === 'string' && kw.trim() && !ENGLISH_PRINTABLE_RE.test(kw.trim()))
}

export function shiftHHMM(timeStr = '09:00', deltaMinutes = 15) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(timeStr || '').trim())
  const baseH = match ? Number(match[1]) : 9
  const baseM = match ? Number(match[2]) : 0
  const total = ((baseH * 60 + baseM + deltaMinutes) % 1440 + 1440) % 1440
  const hh = String(Math.floor(total / 60)).padStart(2, '0')
  const mm = String(total % 60).padStart(2, '0')
  return `${hh}:${mm}`
}

export function formatScheduleSummary(schedule, t) {
  if (!schedule || typeof schedule !== 'object') return '-'
  if (schedule.type === 'daily') {
    return t('autoScheduleDaily').replace('{time}', schedule.time || '09:00')
  }
  if (schedule.type === 'weekly') {
    const labels = [
      t('autoWeekdaySun'),
      t('autoWeekdayMon'),
      t('autoWeekdayTue'),
      t('autoWeekdayWed'),
      t('autoWeekdayThu'),
      t('autoWeekdayFri'),
      t('autoWeekdaySat'),
    ]
    const days = (schedule.daysOfWeek || []).map((d) => labels[d] ?? String(d)).join(' ')
    return t('autoScheduleWeekly').replace('{days}', days).replace('{time}', schedule.time || '09:00')
  }
  if (schedule.type === 'once') {
    const raw = schedule.runAt ? String(schedule.runAt).slice(0, 16).replace('T', ' ') : '-'
    return t('autoScheduleOnce').replace('{time}', raw)
  }
  if (schedule.type === 'custom_dates') {
    return t('autoScheduleCustom')
      .replace('{n}', String((schedule.dates || []).length))
      .replace('{time}', schedule.time || '09:00')
  }
  return '-'
}

export function aggregateRunStats(run) {
  let videosWatched = 0
  let likes = 0
  let collects = 0
  let follows = 0
  for (const task of run?.tasks || []) {
    videosWatched += Number(task?.stats?.videosWatched || 0)
    likes += Number(task?.stats?.likes || 0)
    collects += Number(task?.stats?.collects || 0)
    follows += Number(task?.stats?.follows || 0)
  }
  return { videosWatched, likes, collects, follows }
}

function escapeCsvCell(value) {
  const raw = value === null || value === undefined ? '' : String(value)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw
  if (/[",\r\n]/.test(neutralized)) {
    return `"${neutralized.replace(/"/g, '""')}"`
  }
  return neutralized
}

export function buildAutoRunsCsv(runs = []) {
  const header = ['RunId', 'PlanId', 'ScriptId', 'Trigger', 'Status', 'ManualRetries', 'VideosWatched', 'Likes', 'Collects', 'Follows', 'ErrorCode', 'StartedAt']
  const rows = [header.join(',')]
  for (const run of runs) {
    const stats = aggregateRunStats(run)
    const firstErr = (run.tasks || []).find((t) => t?.errorCode)?.errorCode || ''
    rows.push(
      [
        run.id,
        run.planId || '',
        run.scriptId || '',
        run.trigger || '',
        run.status || '',
        Number(run.manualRetryCount || 0),
        stats.videosWatched,
        stats.likes,
        stats.collects,
        stats.follows,
        firstErr,
        run.startedAt || run.createdAt || '',
      ]
        .map(escapeCsvCell)
        .join(','),
    )
  }
  return `\uFEFF${rows.join('\n')}\n`
}

export function resolveLocalTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch (err) {
    console.warn('omnimux-social: timezone detection fallback to UTC', err instanceof Error ? err.message : String(err))
    return 'UTC'
  }
}

export function resolveRunStatusBadge(status, t) {
  switch (status) {
    case 'succeeded':
      return { variant: 'success', label: t('autoRunStatusSucceeded') }
    case 'running':
      return { variant: 'info', label: t('autoRunStatusRunning') }
    case 'queued':
      return { variant: 'neutral', label: t('autoRunStatusQueued') }
    case 'failed':
      return { variant: 'error', label: t('autoRunStatusFailed') }
    case 'cancelled':
      return { variant: 'neutral', label: t('autoRunStatusCancelled') }
    case 'needs_human_auth':
      return { variant: 'warning', label: t('autoRunStatusHumanAuth') }
    default:
      return { variant: 'neutral', label: status || '-' }
  }
}

export function resolvePlanStatusBadge(status, t) {
  switch (status) {
    case 'enabled':
      return { variant: 'success', label: t('autoPlanStatusEnabled') }
    case 'paused':
      return { variant: 'warning', label: t('autoPlanStatusPaused') }
    case 'completed':
      return { variant: 'neutral', label: t('autoPlanStatusCompleted') }
    default:
      return { variant: 'neutral', label: status || '-' }
  }
}

export function resolveTriggerLabel(trigger, t) {
  switch (trigger) {
    case 'schedule':
      return t('autoTriggerSchedule')
    case 'agent':
      return t('autoTriggerAgent')
    case 'retry':
      return t('autoTriggerRetry')
    case 'manual':
    default:
      return t('autoTriggerManual')
  }
}
