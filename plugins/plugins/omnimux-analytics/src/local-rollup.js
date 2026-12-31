/**
 * Local lightweight daily numeric funnel rollup.
 *
 * Stores strictly integer counters keyed by UTC date (`YYYY-MM-DD`) in
 * `${dshHome}/omnimux-analytics/daily-funnel-rollup.json` with 90-day retention.
 * Uses strictly async `fs/promises` I/O with atomic temp+rename writes so the
 * Host event loop is never blocked and analytics failures never affect callers.
 */

import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

export const DEFAULT_RETENTION_DAYS = 90
export const ROLLUP_SCHEMA_VERSION = 1
export const ROLLUP_FILENAME = 'daily-funnel-rollup.json'

const VALID_DATE_RE = /^\d{4}-\d{2}-\d{2}$/u
const SOCIAL_ATTEMPT_STATUSES = new Set([
  'published',
  'saved_to_platform_draft',
  'failed',
  'needs_human_auth',
  'uncertain',
])
const RESERVED_KEYS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])

function toDateKey(date) {
  return (date instanceof Date ? date : new Date(date)).toISOString().slice(0, 10)
}

function emptyMap() {
  return Object.create(null)
}

function emptyDay() {
  return {
    socialPublish: { byStatus: emptyMap(), byPlatform: emptyMap(), byAction: emptyMap(), byTrigger: emptyMap() },
    socialResolution: emptyMap(),
    clipExport: { single: emptyMap(), recipeBatch: emptyMap(), batchItemsTotal: 0, batchItemsSucceeded: 0, batchItemsFailed: 0 },
    workflowRun: { byStatus: emptyMap(), byBucket: emptyMap(), byTrigger: emptyMap() },
    botTask: { byStatus: emptyMap(), byKind: emptyMap() },
    tabs: emptyMap(),
    stages: emptyMap(),
    toolCalls: { total: 0, errors: 0, byPlugin: emptyMap() },
  }
}

function inc(map, key, amount = 1) {
  if (!key || typeof key !== 'string' || !Number.isFinite(amount) || amount === 0) return
  if (RESERVED_KEYS.has(key)) return
  map[key] = (Object.hasOwn(map, key) && typeof map[key] === 'number' ? map[key] : 0) + amount
}

function mergeCounts(target, source) {
  if (!source || typeof source !== 'object') return
  for (const [k, v] of Object.entries(source)) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) inc(target, k, Math.floor(v))
  }
}

function mergeDwellMap(target, source) {
  if (!source || typeof source !== 'object') return
  for (const [id, entry] of Object.entries(source)) {
    if (RESERVED_KEYS.has(id) || !entry || typeof entry !== 'object') continue
    const cur = Object.hasOwn(target, id) ? target[id] : (target[id] = { opens: 0, dwellMs: 0 })
    const opens = Number(entry.opens)
    const dwellMs = Number(entry.dwellMs)
    if (Number.isFinite(opens) && opens > 0) cur.opens += Math.floor(opens)
    if (Number.isFinite(dwellMs) && dwellMs > 0) cur.dwellMs += Math.floor(dwellMs)
  }
}

function safeCount(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

function normalizeDay(raw) {
  const day = emptyDay()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return day
  mergeCounts(day.socialPublish.byStatus, raw.socialPublish?.byStatus)
  mergeCounts(day.socialPublish.byPlatform, raw.socialPublish?.byPlatform)
  mergeCounts(day.socialPublish.byAction, raw.socialPublish?.byAction)
  mergeCounts(day.socialPublish.byTrigger, raw.socialPublish?.byTrigger)
  mergeCounts(day.socialResolution, raw.socialResolution)

  mergeCounts(day.clipExport.single, raw.clipExport?.single)
  mergeCounts(day.clipExport.recipeBatch, raw.clipExport?.recipeBatch)
  day.clipExport.batchItemsTotal = safeCount(raw.clipExport?.batchItemsTotal)
  day.clipExport.batchItemsSucceeded = safeCount(raw.clipExport?.batchItemsSucceeded)
  day.clipExport.batchItemsFailed = safeCount(raw.clipExport?.batchItemsFailed)

  mergeCounts(day.workflowRun.byStatus, raw.workflowRun?.byStatus)
  mergeCounts(day.workflowRun.byBucket, raw.workflowRun?.byBucket)
  mergeCounts(day.workflowRun.byTrigger, raw.workflowRun?.byTrigger)

  mergeCounts(day.botTask.byStatus, raw.botTask?.byStatus)
  mergeCounts(day.botTask.byKind, raw.botTask?.byKind)

  mergeDwellMap(day.tabs, raw.tabs)
  mergeDwellMap(day.stages, raw.stages)

  day.toolCalls.total = safeCount(raw.toolCalls?.total)
  day.toolCalls.errors = safeCount(raw.toolCalls?.errors)
  mergeCounts(day.toolCalls.byPlugin, raw.toolCalls?.byPlugin)
  return day
}

/**
 * @param {{
 *   dshHome?: string,
 *   retentionDays?: number,
 *   flushDelayMs?: number,
 *   log?: { warn?: (...args: unknown[]) => void },
 * }} [options]
 */
export function createLocalRollup(options = {}) {
  const dshHome = typeof options.dshHome === 'string' ? options.dshHome.trim() : ''
  const retentionDays = typeof options.retentionDays === 'number' && Number.isFinite(options.retentionDays)
    ? Math.min(365, Math.max(7, Math.floor(options.retentionDays)))
    : DEFAULT_RETENTION_DAYS
  const flushDelayMs = typeof options.flushDelayMs === 'number' && Number.isFinite(options.flushDelayMs)
    ? Math.max(0, Math.floor(options.flushDelayMs))
    : 250
  const log = options.log ?? console

  const dir = dshHome ? join(dshHome, 'omnimux-analytics') : ''
  const filePath = dir ? join(dir, ROLLUP_FILENAME) : ''

  /** @type {Record<string, ReturnType<typeof emptyDay>>} */
  const days = Object.create(null)
  let loaded = !filePath
  let dirty = false
  let disposed = false
  /** @type {ReturnType<typeof setTimeout> | null} */
  let timer = null
  /** @type {Promise<void> | null} */
  let loadPromise = null
  /** @type {Promise<void> | null} */
  let writeChain = null

  function pruneOldDays(now = new Date()) {
    const cutoff = new Date(now.getTime() - (retentionDays - 1) * 86_400_000)
    const cutoffKey = toDateKey(cutoff)
    for (const key of Object.keys(days)) {
      if (!VALID_DATE_RE.test(key) || key < cutoffKey) {
        delete days[key]
      }
    }
  }

  function ensureLoaded() {
    if (loaded || !filePath) return Promise.resolve()
    if (!loadPromise) {
      loadPromise = (async () => {
        try {
          const text = await readFile(filePath, 'utf8')
          const parsed = JSON.parse(text)
          if (parsed && typeof parsed === 'object' && parsed.days && typeof parsed.days === 'object') {
            for (const [key, rawDay] of Object.entries(parsed.days)) {
              if (!VALID_DATE_RE.test(key)) continue
              const existing = days[key]
              const diskDay = normalizeDay(rawDay)
              if (!existing) {
                days[key] = diskDay
              } else {
                // Keep in-memory increments recorded before disk load completed.
                mergeCounts(existing.socialPublish.byStatus, diskDay.socialPublish.byStatus)
                mergeCounts(existing.socialPublish.byPlatform, diskDay.socialPublish.byPlatform)
                mergeCounts(existing.socialPublish.byAction, diskDay.socialPublish.byAction)
                mergeCounts(existing.socialPublish.byTrigger, diskDay.socialPublish.byTrigger)
                mergeCounts(existing.socialResolution, diskDay.socialResolution)
                mergeCounts(existing.clipExport.single, diskDay.clipExport.single)
                mergeCounts(existing.clipExport.recipeBatch, diskDay.clipExport.recipeBatch)
                existing.clipExport.batchItemsTotal += diskDay.clipExport.batchItemsTotal
                existing.clipExport.batchItemsSucceeded += diskDay.clipExport.batchItemsSucceeded
                existing.clipExport.batchItemsFailed += diskDay.clipExport.batchItemsFailed
                mergeCounts(existing.workflowRun.byStatus, diskDay.workflowRun.byStatus)
                mergeCounts(existing.workflowRun.byBucket, diskDay.workflowRun.byBucket)
                mergeCounts(existing.workflowRun.byTrigger, diskDay.workflowRun.byTrigger)
                mergeCounts(existing.botTask.byStatus, diskDay.botTask.byStatus)
                mergeCounts(existing.botTask.byKind, diskDay.botTask.byKind)
                mergeDwellMap(existing.tabs, diskDay.tabs)
                mergeDwellMap(existing.stages, diskDay.stages)
                existing.toolCalls.total += diskDay.toolCalls.total
                existing.toolCalls.errors += diskDay.toolCalls.errors
                mergeCounts(existing.toolCalls.byPlugin, diskDay.toolCalls.byPlugin)
              }
            }
          }
        } catch (error) {
          if (error?.code !== 'ENOENT') {
            log.warn?.(`[omnimux-analytics] failed to load local rollup: ${error instanceof Error ? error.message : String(error)}`)
          }
        } finally {
          loaded = true
          pruneOldDays()
        }
      })()
    }
    return loadPromise
  }

  function scheduleFlush() {
    if (!filePath || disposed) return
    dirty = true
    if (flushDelayMs === 0) {
      void flush()
      return
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = null
        void flush()
      }, flushDelayMs)
      timer.unref?.()
    }
  }

  async function writeNow() {
    if (!filePath) return
    await ensureLoaded()
    if (!dirty) return
    dirty = false
    pruneOldDays()
    const payload = JSON.stringify({
      schemaVersion: ROLLUP_SCHEMA_VERSION,
      updatedAt: new Date().toISOString(),
      days,
    })
    const tmpPath = `${filePath}.${randomUUID()}.tmp`
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 })
      await writeFile(tmpPath, payload, { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, filePath)
    } catch (error) {
      dirty = true
      log.warn?.(`[omnimux-analytics] failed to persist local rollup: ${error instanceof Error ? error.message : String(error)}`)
      await rm(tmpPath, { force: true }).catch(() => {})
    }
  }

  function flush() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!filePath) return Promise.resolve()
    const next = (writeChain ?? Promise.resolve()).then(writeNow)
    writeChain = next.finally(() => {
      if (writeChain === next) writeChain = null
    })
    return next
  }

  /**
   * @param {{ name: string, data?: Record<string, unknown> }} event
   * @param {Date} [now]
   */
  function record(event, now = new Date()) {
    if (!event || typeof event.name !== 'string') return
    const key = toDateKey(now)
    const day = days[key] ?? (days[key] = emptyDay())
    const data = event.data && typeof event.data === 'object' ? event.data : {}

    if (event.name === 'funnel-social-publish') {
      inc(day.socialPublish.byStatus, String(data.status ?? ''))
      inc(day.socialPublish.byPlatform, String(data.platform ?? 'other'))
      inc(day.socialPublish.byAction, String(data.publishAction ?? 'publish'))
      inc(day.socialPublish.byTrigger, String(data.trigger ?? 'unknown'))
    } else if (event.name === 'funnel-social-resolution') {
      inc(day.socialResolution, String(data.resolution ?? ''))
    } else if (event.name === 'funnel-clip-export') {
      const bucket = data.mode === 'recipe_batch' ? day.clipExport.recipeBatch : day.clipExport.single
      inc(bucket, String(data.status ?? ''))
      if (data.mode === 'recipe_batch') {
        if (typeof data.itemCount === 'number' && Number.isFinite(data.itemCount)) day.clipExport.batchItemsTotal += Math.max(0, Math.floor(data.itemCount))
        if (typeof data.succeededCount === 'number' && Number.isFinite(data.succeededCount)) day.clipExport.batchItemsSucceeded += Math.max(0, Math.floor(data.succeededCount))
        if (typeof data.failedCount === 'number' && Number.isFinite(data.failedCount)) day.clipExport.batchItemsFailed += Math.max(0, Math.floor(data.failedCount))
      }
    } else if (event.name === 'funnel-workflow-run') {
      inc(day.workflowRun.byStatus, String(data.status ?? ''))
      inc(day.workflowRun.byBucket, String(data.nodeCountBucket ?? '0'))
      inc(day.workflowRun.byTrigger, String(data.trigger ?? 'unknown'))
    } else if (event.name === 'funnel-bot-task') {
      inc(day.botTask.byStatus, String(data.status ?? ''))
      inc(day.botTask.byKind, String(data.kind ?? 'other'))
    } else if (event.name === 'tab-open' && typeof data.tabId === 'string') {
      if (RESERVED_KEYS.has(data.tabId)) return
      const entry = Object.hasOwn(day.tabs, data.tabId) ? day.tabs[data.tabId] : (day.tabs[data.tabId] = { opens: 0, dwellMs: 0 })
      entry.opens += 1
    } else if (event.name === 'tab-close' && typeof data.tabId === 'string') {
      if (RESERVED_KEYS.has(data.tabId)) return
      const entry = Object.hasOwn(day.tabs, data.tabId) ? day.tabs[data.tabId] : (day.tabs[data.tabId] = { opens: 0, dwellMs: 0 })
      if (typeof data.dwellMs === 'number' && Number.isFinite(data.dwellMs) && data.dwellMs > 0) {
        entry.dwellMs += Math.round(data.dwellMs)
      }
    } else if (event.name === 'stage-open' && typeof data.stage === 'string') {
      if (RESERVED_KEYS.has(data.stage)) return
      const entry = Object.hasOwn(day.stages, data.stage) ? day.stages[data.stage] : (day.stages[data.stage] = { opens: 0, dwellMs: 0 })
      entry.opens += 1
    } else if (event.name === 'stage-close' && typeof data.stage === 'string') {
      if (RESERVED_KEYS.has(data.stage)) return
      const entry = Object.hasOwn(day.stages, data.stage) ? day.stages[data.stage] : (day.stages[data.stage] = { opens: 0, dwellMs: 0 })
      if (typeof data.dwellMs === 'number' && Number.isFinite(data.dwellMs) && data.dwellMs > 0) {
        entry.dwellMs += Math.round(data.dwellMs)
      }
    } else if (event.name === 'tool-call') {
      day.toolCalls.total += 1
      if (data.isError === true) day.toolCalls.errors += 1
      if (typeof data.plugin === 'string') inc(day.toolCalls.byPlugin, data.plugin)
    } else {
      return
    }

    scheduleFlush()
  }

  /**
   * @param {{ days?: number, now?: Date }} [params]
   */
  async function summarize(params = {}) {
    await ensureLoaded()
    const windowDays = params.days === 14 || params.days === 30 ? params.days : 7
    const now = params.now instanceof Date ? params.now : new Date()
    const from = new Date(now.getTime() - (windowDays - 1) * 86_400_000)
    const fromDate = toDateKey(from)
    const toDate = toDateKey(now)

    const merged = emptyDay()
    let activeDays = 0
    for (const [dateKey, day] of Object.entries(days)) {
      if (dateKey < fromDate || dateKey > toDate) continue
      activeDays += 1
      mergeCounts(merged.socialPublish.byStatus, day.socialPublish.byStatus)
      mergeCounts(merged.socialPublish.byPlatform, day.socialPublish.byPlatform)
      mergeCounts(merged.socialPublish.byAction, day.socialPublish.byAction)
      mergeCounts(merged.socialPublish.byTrigger, day.socialPublish.byTrigger)
      mergeCounts(merged.socialResolution, day.socialResolution)
      mergeCounts(merged.clipExport.single, day.clipExport.single)
      mergeCounts(merged.clipExport.recipeBatch, day.clipExport.recipeBatch)
      merged.clipExport.batchItemsTotal += day.clipExport.batchItemsTotal
      merged.clipExport.batchItemsSucceeded += day.clipExport.batchItemsSucceeded
      merged.clipExport.batchItemsFailed += day.clipExport.batchItemsFailed
      mergeCounts(merged.workflowRun.byStatus, day.workflowRun.byStatus)
      mergeCounts(merged.workflowRun.byBucket, day.workflowRun.byBucket)
      mergeCounts(merged.workflowRun.byTrigger, day.workflowRun.byTrigger)
      mergeCounts(merged.botTask.byStatus, day.botTask.byStatus)
      mergeCounts(merged.botTask.byKind, day.botTask.byKind)
      mergeDwellMap(merged.tabs, day.tabs)
      mergeDwellMap(merged.stages, day.stages)
      merged.toolCalls.total += day.toolCalls.total
      merged.toolCalls.errors += day.toolCalls.errors
      mergeCounts(merged.toolCalls.byPlugin, day.toolCalls.byPlugin)
    }

    const published = merged.socialPublish.byStatus.published ?? 0
    const savedDraft = merged.socialPublish.byStatus.saved_to_platform_draft ?? 0
    const uncertainCount = merged.socialPublish.byStatus.uncertain ?? 0
    const automatedDeliveries = published + savedDraft
    let totalPublishAttempts = 0
    for (const [status, count] of Object.entries(merged.socialPublish.byStatus)) {
      if (SOCIAL_ATTEMPT_STATUSES.has(status)) totalPublishAttempts += count
    }

    return {
      schemaVersion: ROLLUP_SCHEMA_VERSION,
      days: windowDays,
      fromDate,
      toDate,
      activeDays,
      northStar: {
        automatedDeliveries,
        published,
        savedToPlatformDraft: savedDraft,
        totalPublishAttempts,
        firstPassDeliveryRate: totalPublishAttempts > 0
          ? Number((automatedDeliveries / totalPublishAttempts).toFixed(4))
          : null,
        uncertainCount,
        uncertainRate: totalPublishAttempts > 0
          ? Number((uncertainCount / totalPublishAttempts).toFixed(4))
          : null,
      },
      socialPublish: merged.socialPublish,
      socialResolution: merged.socialResolution,
      clipExport: merged.clipExport,
      workflowRun: merged.workflowRun,
      botTask: merged.botTask,
      tabs: merged.tabs,
      stages: merged.stages,
      toolCalls: merged.toolCalls,
    }
  }

  function dispose() {
    disposed = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  // Trigger initial background load without blocking startup.
  if (filePath) void ensureLoaded()

  return {
    filePath,
    record,
    flush,
    summarize,
    dispose,
  }
}
