import { randomUUID } from 'node:crypto'
import {
  AUTOMATION_LIMITS,
  AUTOMATION_PLAN_FREQUENCIES,
  AUTOMATION_PLAN_STATUSES,
  AUTOMATION_TARGET_TYPES,
} from '../constants.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'
import { createSerializedQueue, normalizeUniqueIdList } from './store-utils.js'

const TIME_HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/
const DATE_YYYYMMDD_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const VALID_STAGGER_MODES = Object.freeze(['none', 'fixed', 'random'])
const WEEKDAY_MAP = Object.freeze({
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
})

const FORMATTER_CACHE = new Map()

function getTimeZoneFormatter(timeZone) {
  let cached = FORMATTER_CACHE.get(timeZone)
  if (cached) return cached
  try {
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    // Probe format once so invalid IANA identifiers throw deterministically inside normalization.
    cached.formatToParts(new Date(0))
  } catch (err) {
    throw new SocialError('invalid-input', `Invalid IANA timezone "${timeZone}": ${err?.message || 'unsupported'}`, {
      timeZone,
    })
  }
  FORMATTER_CACHE.set(timeZone, cached)
  return cached
}

function getZonedParts(utcMs, timeZone) {
  const formatter = getTimeZoneFormatter(timeZone)
  const parts = formatter.formatToParts(new Date(utcMs))
  const bag = {}
  for (const part of parts) {
    if (part.type !== 'literal') bag[part.type] = part.value
  }
  return {
    year: Number(bag.year),
    month: Number(bag.month),
    day: Number(bag.day),
    hour: Number(bag.hour) % 24,
    minute: Number(bag.minute),
    second: Number(bag.second),
    weekday: WEEKDAY_MAP[bag.weekday] ?? 0,
  }
}

/**
 * Resolve calendar (year, month, day, hour, minute) in an IANA timeZone to UTC epoch ms.
 * Runs two fixed-point offset passes so DST transitions settle cleanly.
 */
function zonedWallTimeToUtcMs({ year, month, day, hour, minute, timeZone }) {
  const targetUtcAsWall = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  let guess = targetUtcAsWall
  for (let i = 0; i < 2; i += 1) {
    const observed = getZonedParts(guess, timeZone)
    const observedAsUtc = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
      0,
    )
    guess += targetUtcAsWall - observedAsUtc
  }
  return guess
}

function addDaysToCalendarDate(year, month, day, deltaDays) {
  const shifted = new Date(Date.UTC(year, month - 1, day + deltaDays, 12, 0, 0, 0))
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
  }
}

function parseTimeHHMM(raw) {
  if (typeof raw !== 'string') {
    throw new SocialError('invalid-input', 'schedule.time is required (format HH:mm)')
  }
  const match = TIME_HHMM_RE.exec(raw.trim())
  if (!match) {
    throw new SocialError('invalid-input', `Invalid schedule.time "${raw}". Expected HH:mm (24h)`)
  }
  return {
    time: `${match[1]}:${match[2]}`,
    hour: Number(match[1]),
    minute: Number(match[2]),
  }
}

function parseCalendarDate(raw) {
  if (typeof raw !== 'string') {
    throw new SocialError('invalid-input', 'custom_dates entries must be YYYY-MM-DD strings')
  }
  const match = DATE_YYYYMMDD_RE.exec(raw.trim())
  if (!match) {
    throw new SocialError('invalid-input', `Invalid date "${raw}". Expected YYYY-MM-DD`)
  }
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    throw new SocialError('invalid-input', `Non-existent calendar date "${raw}"`)
  }
  return `${match[1]}-${match[2]}-${match[3]}`
}

export function resolveDefaultTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/**
 * Validate and normalize schedule configuration for a recurring or one-shot automation plan.
 */
export function normalizePlanSchedule(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new SocialError('invalid-input', 'schedule object is required')
  }
  const type = String(raw.type || '').trim()
  if (!AUTOMATION_PLAN_FREQUENCIES.includes(type)) {
    throw new SocialError(
      'invalid-input',
      `Invalid schedule.type "${type}". Allowed: ${AUTOMATION_PLAN_FREQUENCIES.join(', ')}`,
    )
  }
  const timeZone = typeof raw.timezone === 'string' && raw.timezone.trim()
    ? raw.timezone.trim()
    : resolveDefaultTimeZone()
  getTimeZoneFormatter(timeZone)

  if (type === 'once') {
    const parsedMs = Date.parse(raw.runAt)
    if (!Number.isFinite(parsedMs)) {
      throw new SocialError('invalid-input', 'schedule.runAt must be a valid ISO datetime for "once" plans')
    }
    return {
      type: 'once',
      runAt: new Date(parsedMs).toISOString(),
      timezone: timeZone,
    }
  }

  const { time } = parseTimeHHMM(raw.time)
  if (type === 'daily') {
    return { type: 'daily', time, timezone: timeZone }
  }

  if (type === 'weekly') {
    if (!Array.isArray(raw.daysOfWeek) || raw.daysOfWeek.length === 0) {
      throw new SocialError('invalid-input', 'schedule.daysOfWeek must be a non-empty array of integers 0-6')
    }
    const daySet = new Set()
    for (const entry of raw.daysOfWeek) {
      if (!Number.isInteger(entry) || entry < 0 || entry > 6) {
        throw new SocialError('invalid-input', `Invalid weekday "${entry}". Allowed integers: 0 (Sun) through 6 (Sat)`)
      }
      daySet.add(entry)
    }
    return {
      type: 'weekly',
      daysOfWeek: [...daySet].sort((a, b) => a - b),
      time,
      timezone: timeZone,
    }
  }

  if (!Array.isArray(raw.dates) || raw.dates.length === 0) {
    throw new SocialError('invalid-input', 'schedule.dates must be a non-empty array of YYYY-MM-DD strings')
  }
  const dateSet = new Set()
  for (const entry of raw.dates) {
    dateSet.add(parseCalendarDate(entry))
  }
  return {
    type: 'custom_dates',
    dates: [...dateSet].sort(),
    time,
    timezone: timeZone,
  }
}

/**
 * Validate stagger delay settings applied between sequential tasks on a shared batch.
 */
export function normalizeStagger(raw) {
  if (!raw || typeof raw !== 'object') {
    return { mode: 'none', fixedSeconds: 0, minSeconds: 0, maxSeconds: 0 }
  }
  const mode = raw.mode === undefined ? 'none' : String(raw.mode).trim()
  if (!VALID_STAGGER_MODES.includes(mode)) {
    throw new SocialError('invalid-input', `Invalid stagger.mode "${mode}". Allowed: ${VALID_STAGGER_MODES.join(', ')}`)
  }
  if (mode === 'none') {
    return { mode: 'none', fixedSeconds: 0, minSeconds: 0, maxSeconds: 0 }
  }
  if (mode === 'fixed') {
    const fixedSeconds = Number(raw.fixedSeconds ?? 0)
    if (!Number.isFinite(fixedSeconds) || fixedSeconds < 0 || fixedSeconds > 86_400) {
      throw new SocialError('invalid-input', 'stagger.fixedSeconds must be between 0 and 86400')
    }
    return { mode: 'fixed', fixedSeconds: Math.round(fixedSeconds), minSeconds: 0, maxSeconds: 0 }
  }
  const minSeconds = Number(raw.minSeconds ?? 0)
  const maxSeconds = Number(raw.maxSeconds ?? minSeconds)
  if (!Number.isFinite(minSeconds) || !Number.isFinite(maxSeconds) || minSeconds < 0 || maxSeconds > 86_400) {
    throw new SocialError('invalid-input', 'stagger.minSeconds and maxSeconds must be between 0 and 86400')
  }
  if (minSeconds > maxSeconds) {
    throw new SocialError('invalid-input', 'stagger.minSeconds cannot exceed stagger.maxSeconds')
  }
  return {
    mode: 'random',
    fixedSeconds: 0,
    minSeconds: Math.round(minSeconds),
    maxSeconds: Math.round(maxSeconds),
  }
}

function normalizeRetryPolicy(raw) {
  const maxAutoRetries = raw?.maxAutoRetries === undefined ? 1 : Number(raw.maxAutoRetries)
  if (!Number.isInteger(maxAutoRetries) || maxAutoRetries < 0 || maxAutoRetries > AUTOMATION_LIMITS.MAX_AUTO_RETRIES) {
    throw new SocialError(
      'invalid-input',
      `retryPolicy.maxAutoRetries must be an integer between 0 and ${AUTOMATION_LIMITS.MAX_AUTO_RETRIES}`,
    )
  }
  const backoffMs = raw?.backoffMs === undefined ? 5000 : Number(raw.backoffMs)
  if (!Number.isFinite(backoffMs) || backoffMs < 0 || backoffMs > 300_000) {
    throw new SocialError('invalid-input', 'retryPolicy.backoffMs must be between 0 and 300000')
  }
  return { maxAutoRetries, backoffMs: Math.round(backoffMs) }
}

/**
 * Compute the next UTC timestamp (ISO string) strictly after `fromMs` for the given schedule,
 * or null if no future execution remains.
 */
export function computeNextRunAt(schedule, fromMs = Date.now()) {
  const normalized = normalizePlanSchedule(schedule)
  const baseMs = Number.isFinite(Number(fromMs)) ? Number(fromMs) : Date.now()

  if (normalized.type === 'once') {
    const targetMs = Date.parse(normalized.runAt)
    return targetMs > baseMs ? new Date(targetMs).toISOString() : null
  }

  const { hour, minute } = parseTimeHHMM(normalized.time)
  const timeZone = normalized.timezone

  if (normalized.type === 'custom_dates') {
    for (const dateStr of normalized.dates) {
      const [y, m, d] = dateStr.split('-').map(Number)
      const candidateMs = zonedWallTimeToUtcMs({ year: y, month: m, day: d, hour, minute, timeZone })
      if (candidateMs > baseMs) {
        return new Date(candidateMs).toISOString()
      }
    }
    return null
  }

  const nowWall = getZonedParts(baseMs, timeZone)
  const allowedWeekdays = normalized.type === 'weekly' ? new Set(normalized.daysOfWeek) : null
  for (let offset = 0; offset <= 14; offset += 1) {
    const calendar = addDaysToCalendarDate(nowWall.year, nowWall.month, nowWall.day, offset)
    if (allowedWeekdays && !allowedWeekdays.has(calendar.weekday)) {
      continue
    }
    const candidateMs = zonedWallTimeToUtcMs({
      year: calendar.year,
      month: calendar.month,
      day: calendar.day,
      hour,
      minute,
      timeZone,
    })
    if (candidateMs > baseMs) {
      return new Date(candidateMs).toISOString()
    }
  }
  return null
}

/**
 * Persistent store for scheduled automation plans.
 */
export function createPlanStore({ paths, now = () => Date.now() } = {}) {
  if (!paths?.automationPlansFile) {
    throw new SocialError('invalid-input', 'paths.automationPlansFile is required')
  }
  const serialize = createSerializedQueue()

  async function readAll() {
    const data = await readJsonFile(paths.automationPlansFile, { plans: [] })
    const list = Array.isArray(data?.plans) ? data.plans : []
    return list.filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
  }

  async function writeAll(plans) {
    await writeJsonFileAtomic(paths.automationPlansFile, { plans }, 0o600)
  }

  async function list({ status, scriptId } = {}) {
    const plans = await readAll()
    const filtered = plans.filter((p) => {
      if (status && p.status !== status) return false
      if (scriptId && p.scriptId !== scriptId) return false
      return true
    })
    return structuredClone(filtered)
  }

  async function getById(id) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'planId is required')
    }
    const plans = await readAll()
    const found = plans.find((p) => p.id === id.trim())
    if (!found) {
      throw new SocialError('not-found', `定时计划不存在：${id}`, { planId: id })
    }
    return structuredClone(found)
  }

  async function findByDictId(dictId) {
    if (typeof dictId !== 'string' || !dictId.trim()) return []
    const target = dictId.trim()
    const plans = await readAll()
    return structuredClone(
      plans.filter(
        (plan) =>
          (Array.isArray(plan.dictIds) && plan.dictIds.includes(target)) ||
          plan.params?.dictId === target,
      ),
    )
  }

  async function create(input = {}) {
    if (typeof input.name !== 'string' || !input.name.trim()) {
      throw new SocialError('invalid-input', '计划名称不能为空')
    }
    if (typeof input.scriptId !== 'string' || !input.scriptId.trim()) {
      throw new SocialError('invalid-input', 'scriptId 不能为空')
    }
    const targetType = input.targetType ? String(input.targetType).trim() : 'mobile'
    if (!AUTOMATION_TARGET_TYPES.includes(targetType)) {
      throw new SocialError('invalid-input', `Invalid targetType "${targetType}". Expected one of: ${AUTOMATION_TARGET_TYPES.join(', ')}`)
    }
    const accountIds = normalizeUniqueIdList(input.accountIds, 'accountIds', {
      required: true,
      maxItems: AUTOMATION_LIMITS.MAX_ACCOUNT_BATCH,
    })
    const dictIds = input.dictIds !== undefined
      ? normalizeUniqueIdList(input.dictIds, 'dictIds', { required: false, maxItems: 20 })
      : input.params?.dictId
        ? [String(input.params.dictId).trim()]
        : []
    const schedule = normalizePlanSchedule(input.schedule)
    const stagger = normalizeStagger(input.stagger)
    const retryPolicy = normalizeRetryPolicy(input.retryPolicy)
    const requestedStatus = input.status ? String(input.status).trim() : 'enabled'
    if (!['enabled', 'paused'].includes(requestedStatus)) {
      throw new SocialError('invalid-input', 'Initial plan status must be "enabled" or "paused"')
    }
    const circuitBreakerThreshold =
      input.circuitBreakerThreshold === undefined
        ? AUTOMATION_LIMITS.DEFAULT_CIRCUIT_BREAKER_THRESHOLD
        : Number(input.circuitBreakerThreshold)
    if (!Number.isInteger(circuitBreakerThreshold) || circuitBreakerThreshold < 1 || circuitBreakerThreshold > 20) {
      throw new SocialError('invalid-input', 'circuitBreakerThreshold must be an integer between 1 and 20')
    }

    const currentMs = now()
    const nextRunAt = requestedStatus === 'enabled' ? computeNextRunAt(schedule, currentMs) : null
    if (requestedStatus === 'enabled' && !nextRunAt) {
      throw new SocialError('invalid-input', '启用状态下的计划没有可用的未来执行时间，请调整日程或改用立即执行')
    }

    return serialize(async () => {
      const plans = await readAll()
      const ts = new Date(currentMs).toISOString()
      const plan = {
        id: `plan_${randomUUID()}`,
        name: input.name.trim().slice(0, 120),
        scriptId: input.scriptId.trim(),
        targetType,
        accountIds,
        params: structuredClone(input.params ?? {}),
        dictIds,
        schedule,
        stagger,
        status: requestedStatus,
        pausedReason: null,
        retryPolicy,
        circuitBreakerThreshold,
        consecutiveAllFailedBatches: 0,
        nextRunAt,
        lastRunAt: null,
        lastRunId: null,
        createdAt: ts,
        updatedAt: ts,
      }
      plans.unshift(plan)
      await writeAll(plans)
      return structuredClone(plan)
    })
  }

  async function update(id, updater) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'planId is required')
    }
    const targetId = id.trim()
    return serialize(async () => {
      const plans = await readAll()
      const idx = plans.findIndex((p) => p.id === targetId)
      if (idx === -1) {
        throw new SocialError('not-found', `定时计划不存在：${targetId}`, { planId: targetId })
      }
      const current = structuredClone(plans[idx])
      const patch = typeof updater === 'function' ? await updater(current) : updater || {}
      const nextStatus = patch.status !== undefined ? String(patch.status).trim() : current.status
      if (!AUTOMATION_PLAN_STATUSES.includes(nextStatus)) {
        throw new SocialError('invalid-input', `Invalid plan status "${nextStatus}". Expected one of: ${AUTOMATION_PLAN_STATUSES.join(', ')}`)
      }
      const nextSchedule = patch.schedule !== undefined ? normalizePlanSchedule(patch.schedule) : current.schedule
      const nextStagger = patch.stagger !== undefined ? normalizeStagger(patch.stagger) : current.stagger
      const nextRetryPolicy =
        patch.retryPolicy !== undefined ? normalizeRetryPolicy(patch.retryPolicy) : current.retryPolicy
      const nextAccountIds =
        patch.accountIds !== undefined
          ? normalizeUniqueIdList(patch.accountIds, 'accountIds', {
              required: true,
              maxItems: AUTOMATION_LIMITS.MAX_ACCOUNT_BATCH,
            })
          : current.accountIds
      const nextParams = patch.params !== undefined ? structuredClone(patch.params) : current.params
      const nextDictIds =
        patch.dictIds !== undefined
          ? normalizeUniqueIdList(patch.dictIds, 'dictIds', { required: false, maxItems: 20 })
          : patch.params !== undefined
            ? nextParams?.dictId
              ? [String(nextParams.dictId).trim()]
              : []
            : current.dictIds

      const currentMs = now()
      let nextRunAt = current.nextRunAt
      if (patch.nextRunAt !== undefined) {
        nextRunAt = patch.nextRunAt
      } else if (nextStatus !== 'enabled') {
        nextRunAt = null
      } else if (patch.schedule !== undefined || (current.status !== 'enabled' && nextStatus === 'enabled')) {
        nextRunAt = computeNextRunAt(nextSchedule, currentMs)
        if (!nextRunAt) {
          throw new SocialError('invalid-input', '启用计划缺少未来可执行时间窗口')
        }
      }

      const updated = {
        ...current,
        ...patch,
        name: patch.name !== undefined ? String(patch.name).trim().slice(0, 120) : current.name,
        accountIds: nextAccountIds,
        params: nextParams,
        dictIds: nextDictIds,
        schedule: nextSchedule,
        stagger: nextStagger,
        retryPolicy: nextRetryPolicy,
        status: nextStatus,
        nextRunAt,
        updatedAt: new Date(currentMs).toISOString(),
      }
      if (!updated.name) {
        throw new SocialError('invalid-input', '计划名称不能为空')
      }
      plans[idx] = updated
      await writeAll(plans)
      return structuredClone(updated)
    })
  }

  /**
   * Atomically update all plans matching a callback in one disk write.
   * Used during scheduler startup reconciliation.
   */
  async function mutateAll(mutator) {
    return serialize(async () => {
      const plans = await readAll()
      const nextPlans = await mutator(structuredClone(plans))
      if (!Array.isArray(nextPlans)) return []
      if (JSON.stringify(plans) === JSON.stringify(nextPlans)) {
        return structuredClone(plans)
      }
      await writeAll(nextPlans)
      return structuredClone(nextPlans)
    })
  }

  async function remove(id) {
    if (typeof id !== 'string' || !id.trim()) {
      throw new SocialError('invalid-input', 'planId is required')
    }
    const targetId = id.trim()
    return serialize(async () => {
      const plans = await readAll()
      const idx = plans.findIndex((p) => p.id === targetId)
      if (idx === -1) {
        throw new SocialError('not-found', `定时计划不存在：${targetId}`, { planId: targetId })
      }
      const [removed] = plans.splice(idx, 1)
      await writeAll(plans)
      return { removed: true, plan: structuredClone(removed) }
    })
  }

  return {
    list,
    getById,
    findByDictId,
    create,
    update,
    mutateAll,
    remove,
  }
}
