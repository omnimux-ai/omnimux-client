import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'

export const TIME_BANDS = Object.freeze([
  Object.freeze({ key: 'morning', labelKey: 'calBandMorning', rangeText: '08:00 - 12:00', defaultHour: 9, defaultMinute: 30 }),
  Object.freeze({ key: 'afternoon', labelKey: 'calBandAfternoon', rangeText: '12:00 - 18:00', defaultHour: 14, defaultMinute: 30 }),
  Object.freeze({ key: 'evening', labelKey: 'calBandEvening', rangeText: '18:00 - 24:00', defaultHour: 20, defaultMinute: 0 }),
])

const WEEKDAY_LABELS_ZH = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const WEEKDAY_LABELS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function toLocalDateKey(input) {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function toLocalDatetimeInput(input) {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function formatLocalTimeHHMM(input) {
  const d = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(d.getTime())) return ''
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/**
 * Convert JS `getDay()` (0=Sun..6=Sat) to Monday-first index (0=Mon..6=Sun).
 */
export function mondayIndexOf(date) {
  const d = date instanceof Date ? date : new Date(date)
  return (d.getDay() + 6) % 7
}

export function resolveHourBand(hour) {
  if (hour < 12) return 'morning'
  if (hour < 18) return 'afternoon'
  return 'evening'
}

export function getWeekDays(anchorDate = new Date(), { english = false, todayDate = new Date() } = {}) {
  const base = new Date(anchorDate)
  base.setHours(0, 0, 0, 0)
  const monOffset = mondayIndexOf(base)
  const monday = new Date(base)
  monday.setDate(base.getDate() - monOffset)
  const todayKey = toLocalDateKey(todayDate)
  const labels = english ? WEEKDAY_LABELS_EN : WEEKDAY_LABELS_ZH
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday)
    d.setDate(monday.getDate() + i)
    const key = toLocalDateKey(d)
    return {
      key,
      date: d,
      dayIndex: i,
      label: labels[i],
      dayNum: d.getDate(),
      monthNum: d.getMonth() + 1,
      isToday: key === todayKey,
    }
  })
}

export function getMonthCells(anchorDate = new Date(), { todayDate = new Date() } = {}) {
  const base = new Date(anchorDate)
  const year = base.getFullYear()
  const month = base.getMonth()
  const first = new Date(year, month, 1)
  const startOffset = mondayIndexOf(first)
  const gridStart = new Date(year, month, 1 - startOffset)
  const todayKey = toLocalDateKey(todayDate)
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart)
    d.setDate(gridStart.getDate() + i)
    const key = toLocalDateKey(d)
    return {
      key,
      date: d,
      dayIndex: i % 7,
      dayNum: d.getDate(),
      inCurrentMonth: d.getMonth() === month,
      isToday: key === todayKey,
    }
  })
}

/**
 * Derive honest heatmap intensity model and 3 clickable recommended future slots.
 * Uses real analytics `heatmap.topSlots` / `heatmap.cells` when present; otherwise
 * falls back to clearly-labeled reference bands (`source: 'reference'`).
 */
export function deriveHeatmapModel(analyticsHeatmap, { nowMs = Date.now(), english = false } = {}) {
  const rawCells = Array.isArray(analyticsHeatmap?.cells) ? analyticsHeatmap.cells : []
  const rawTop = Array.isArray(analyticsHeatmap?.topSlots) ? analyticsHeatmap.topSlots : []
  const hasMeasured = rawTop.length > 0 || rawCells.some((c) => Number(c?.avgEr ?? c?.value ?? c?.score ?? c?.count ?? 0) > 0)

  const map = new Map()
  if (hasMeasured) {
    let maxVal = 0
    for (const c of rawCells) {
      const val = Number(c?.avgEr ?? c?.value ?? c?.score ?? c?.count ?? 0)
      if (Number.isFinite(val) && val > maxVal) maxVal = val
    }
    for (const c of rawCells) {
      const val = Number(c?.avgEr ?? c?.value ?? c?.score ?? c?.count ?? 0)
      if (!Number.isFinite(val) || val <= 0 || maxVal <= 0) continue
      const dayIdx = Number.isInteger(c?.day) ? c.day : Number.isInteger(c?.dayOfWeek) ? c.dayOfWeek : null
      const hour = Number.isInteger(c?.hour) ? c.hour : null
      if (dayIdx === null || dayIdx < 0 || dayIdx > 6 || hour === null) continue
      const band = resolveHourBand(hour)
      const ratio = val / maxVal
      const level = ratio >= 0.72 ? 3 : ratio >= 0.42 ? 2 : 1
      const cellKey = `${dayIdx}|${band}`
      map.set(cellKey, Math.max(map.get(cellKey) || 0, level))
    }
    for (const slot of rawTop) {
      const dayIdx = Number.isInteger(slot?.day) ? slot.day : Number.isInteger(slot?.dayOfWeek) ? slot.dayOfWeek : null
      const hour = Number.isInteger(slot?.hour) ? slot.hour : null
      if (dayIdx !== null && hour !== null) {
        map.set(`${dayIdx}|${resolveHourBand(hour)}`, 3)
      }
    }
  } else {
    // Reference engagement pattern (honestly marked as reference until local sync has samples)
    for (let d = 0; d < 7; d += 1) {
      map.set(`${d}|afternoon`, 1)
      map.set(`${d}|evening`, 2)
    }
  }

  const labels = english ? WEEKDAY_LABELS_EN : WEEKDAY_LABELS_ZH
  const baseDate = new Date(nowMs)
  const recommendedSlots = []
  const seenLocal = new Set()

  if (hasMeasured && rawTop.length > 0) {
    for (const slot of rawTop) {
      if (recommendedSlots.length >= 3) break
      const targetDayIdx = Number.isInteger(slot?.day) ? slot.day : Number.isInteger(slot?.dayOfWeek) ? slot.dayOfWeek : null
      const targetHour = Number.isInteger(slot?.hour) ? Math.max(0, Math.min(23, slot.hour)) : 20
      if (targetDayIdx === null || targetDayIdx < 0 || targetDayIdx > 6) continue
      const curDayIdx = mondayIndexOf(baseDate)
      let deltaDays = (targetDayIdx - curDayIdx + 7) % 7
      const candidate = new Date(baseDate)
      candidate.setDate(baseDate.getDate() + deltaDays)
      candidate.setHours(targetHour, 0, 0, 0)
      if (candidate.getTime() <= nowMs + 10 * 60_000) {
        candidate.setDate(candidate.getDate() + 7)
      }
      const localInput = toLocalDatetimeInput(candidate)
      if (seenLocal.has(localInput)) continue
      seenLocal.add(localInput)
      recommendedSlots.push({
        value: localInput,
        label: `${labels[mondayIndexOf(candidate)]} ${pad2(candidate.getHours())}:00`,
        source: 'measured',
      })
    }
  }

  if (recommendedSlots.length === 0) {
    const defaults = [
      { dayOffset: 0, hour: 20, minute: 0 },
      { dayOffset: 1, hour: 12, minute: 30 },
      { dayOffset: 1, hour: 19, minute: 30 },
    ]
    for (const def of defaults) {
      const candidate = new Date(baseDate)
      candidate.setDate(baseDate.getDate() + def.dayOffset)
      candidate.setHours(def.hour, def.minute, 0, 0)
      if (candidate.getTime() <= nowMs + 15 * 60_000) {
        candidate.setDate(candidate.getDate() + 1)
      }
      const localInput = toLocalDatetimeInput(candidate)
      if (seenLocal.has(localInput)) continue
      seenLocal.add(localInput)
      recommendedSlots.push({
        value: localInput,
        label: `${labels[mondayIndexOf(candidate)]} ${pad2(candidate.getHours())}:${pad2(candidate.getMinutes())}`,
        source: 'reference',
      })
    }
  }

  return {
    source: hasMeasured ? 'measured' : 'reference',
    intensityByDayBand: map,
    recommendedSlots,
  }
}

export function placePublishTasksOnCalendar(records = [], { platformFilter = 'all' } = {}) {
  const items = []
  for (const rec of records || []) {
    if (!rec || typeof rec !== 'object') continue
    const tasks = Array.isArray(rec.tasks) ? rec.tasks : []
    for (const task of tasks) {
      if (!task || typeof task !== 'object') continue
      const taskPlatform = normalizePlatformId(task.platform || rec.platform)
      if (platformFilter !== 'all' && taskPlatform !== normalizePlatformId(platformFilter)) continue
      const tsRaw = task.effectiveRunAt || task.scheduledAt || task.publishedAt || rec.updatedAt || rec.createdAt
      const parsedMs = tsRaw ? Date.parse(tsRaw) : NaN
      if (!Number.isFinite(parsedMs)) continue
      const dt = new Date(parsedMs)
      items.push({
        id: `${rec.id}:${task.id}`,
        recordId: rec.id,
        taskId: task.id,
        record: rec,
        task,
        platform: taskPlatform,
        handle: task.handle || '',
        title: rec.title || rec.caption || '',
        status: task.status || rec.status || 'draft',
        dateKey: toLocalDateKey(dt),
        bandKey: resolveHourBand(dt.getHours()),
        timeLabel: formatLocalTimeHHMM(dt),
        timestampMs: parsedMs,
        draggable: task.status === 'scheduled' || task.status === 'paused_schedule',
      })
    }
  }
  items.sort((a, b) => a.timestampMs - b.timestampMs)
  return items
}

export function resolveDropTargetIso(dateKey, bandKey, { nowMs = Date.now() } = {}) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''))
  if (!match) return { ok: false, isPast: false, iso: '', localInput: '' }
  const band = TIME_BANDS.find((b) => b.key === bandKey) || TIME_BANDS[2]
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), band.defaultHour, band.defaultMinute, 0, 0)
  if (Number.isNaN(dt.getTime())) return { ok: false, isPast: false, iso: '', localInput: '' }
  if (dt.getTime() < nowMs - 60_000) {
    return { ok: false, isPast: true, iso: dt.toISOString(), localInput: toLocalDatetimeInput(dt) }
  }
  return { ok: true, isPast: false, iso: dt.toISOString(), localInput: toLocalDatetimeInput(dt) }
}
