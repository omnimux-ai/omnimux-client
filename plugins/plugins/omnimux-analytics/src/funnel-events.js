/**
 * Closed whitelist schema for North Star (G5) automation funnel events emitted
 * passively over `hubEvents` (`omnimux:funnel`).
 *
 * Only finite enums, bounded integers, and sanitized machine error codes pass
 * through; every free-form or identifying field (prompts, titles, messages,
 * handles, accountIds, paths, URLs, workspaceIds, arguments) is dropped.
 */

export const FUNNEL_HUB_EVENT_TYPE = 'omnimux:funnel'

export const FUNNEL_EVENT_NAMES = Object.freeze([
  'funnel-social-publish',
  'funnel-social-resolution',
  'funnel-clip-export',
  'funnel-workflow-run',
  'funnel-bot-task',
])

const MAX_DURATION_MS = 24 * 60 * 60 * 1000
const MAX_BATCH_ITEMS = 1000
const MACHINE_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,31}(?:\/[A-Za-z0-9][A-Za-z0-9_.:-]{0,31})?$/u

const SOCIAL_PLATFORMS = new Set([
  'bilibili',
  'douyin',
  'facebook',
  'instagram',
  'kuaishou',
  'tiktok',
  'wechat-channels',
  'x',
  'xhs',
  'youtube',
  'other',
])
const SOCIAL_ACTIONS = new Set(['publish', 'platform_draft'])
const SOCIAL_RESOLUTIONS = new Set(['confirmed_published', 'confirmed_not_published'])
const SOCIAL_STATUSES = new Set([
  'published',
  'saved_to_platform_draft',
  'failed',
  'needs_human_auth',
  'uncertain',
  'cancelled',
])
const SOCIAL_TRIGGERS = new Set(['manual', 'agent', 'schedule', 'unknown'])

const CLIP_MODES = new Set(['single', 'recipe_batch'])
const CLIP_STATUSES = new Set(['done', 'partial', 'failed', 'canceled'])

const WORKFLOW_STATUSES = new Set(['completed', 'failed', 'cancelled'])
const WORKFLOW_TRIGGERS = new Set(['manual', 'agent', 'schedule', 'unknown'])
const WORKFLOW_BUCKETS = new Set(['0', '1-5', '6-20', '21-50', '51-100', '101+'])

const BOT_STATUSES = new Set(['done', 'failed', 'stopped'])
const BOT_KINDS = new Set(['foreground', 'task', 'call', 'ask', 'room', 'other'])

function pickMachineCode(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return MACHINE_CODE_RE.test(trimmed) ? trimmed : undefined
}

function pickDurationMs(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_DURATION_MS, Math.round(value))
}

function pickCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  return Math.min(MAX_BATCH_ITEMS, Math.floor(value))
}

/**
 * Bucket a workflow node count so raw graph sizes are never exposed individually.
 * @param {unknown} nodeCount
 * @returns {'0' | '1-5' | '6-20' | '21-50' | '51-100' | '101+'}
 */
export function bucketNodeCount(nodeCount) {
  if (typeof nodeCount !== 'number' || !Number.isFinite(nodeCount) || nodeCount <= 0) return '0'
  if (nodeCount <= 5) return '1-5'
  if (nodeCount <= 20) return '6-20'
  if (nodeCount <= 50) return '21-50'
  if (nodeCount <= 100) return '51-100'
  return '101+'
}

function pickEnum(value, allowed, fallback) {
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (allowed.has(normalized)) return normalized
  }
  return fallback
}

/**
 * Validate and project one raw `omnimux:funnel` hub event payload into a clean
 * `{ name, data }` analytics event. Returns `undefined` for malformed events.
 * @param {unknown} rawPayload
 * @returns {{ name: string, data: Record<string, string | number> } | undefined}
 */
export function parseFunnelEvent(rawPayload) {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) return undefined
  const raw = /** @type {Record<string, unknown>} */ (rawPayload)
  const eventName = typeof raw.event === 'string' ? raw.event.trim() : ''

  if (eventName === 'funnel-social-publish') {
    const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
    if (!SOCIAL_STATUSES.has(status)) return undefined
    /** @type {Record<string, string | number>} */
    const data = {
      platform: pickEnum(raw.platform, SOCIAL_PLATFORMS, 'other'),
      publishAction: pickEnum(raw.publishAction, SOCIAL_ACTIONS, 'publish'),
      status,
      trigger: pickEnum(raw.trigger, SOCIAL_TRIGGERS, 'unknown'),
    }
    const reasonCode = pickMachineCode(raw.reasonCode)
    if (reasonCode) data.reasonCode = reasonCode
    const durationMs = pickDurationMs(raw.durationMs)
    if (durationMs !== undefined) data.durationMs = durationMs
    return { name: eventName, data }
  }

  if (eventName === 'funnel-social-resolution') {
    const resolution = typeof raw.resolution === 'string' ? raw.resolution.trim().toLowerCase() : ''
    if (!SOCIAL_RESOLUTIONS.has(resolution)) return undefined
    /** @type {Record<string, string | number>} */
    const data = {
      platform: pickEnum(raw.platform, SOCIAL_PLATFORMS, 'other'),
      publishAction: pickEnum(raw.publishAction, SOCIAL_ACTIONS, 'publish'),
      resolution,
      trigger: pickEnum(raw.trigger, SOCIAL_TRIGGERS, 'unknown'),
    }
    return { name: eventName, data }
  }

  if (eventName === 'funnel-clip-export') {
    const mode = typeof raw.mode === 'string' ? raw.mode.trim().toLowerCase() : ''
    const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
    if (!CLIP_MODES.has(mode) || !CLIP_STATUSES.has(status)) return undefined
    /** @type {Record<string, string | number>} */
    const data = { mode, status }
    for (const countKey of ['itemCount', 'succeededCount', 'failedCount']) {
      const count = pickCount(raw[countKey])
      if (count !== undefined) data[countKey] = count
    }
    const durationMs = pickDurationMs(raw.durationMs)
    if (durationMs !== undefined) data.durationMs = durationMs
    const errorCode = pickMachineCode(raw.errorCode)
    if (errorCode) data.errorCode = errorCode
    return { name: eventName, data }
  }

  if (eventName === 'funnel-workflow-run') {
    const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
    if (!WORKFLOW_STATUSES.has(status)) return undefined
    const nodeCountBucket = (typeof raw.nodeCountBucket === 'string' && WORKFLOW_BUCKETS.has(raw.nodeCountBucket))
      ? raw.nodeCountBucket
      : bucketNodeCount(raw.nodeCount)
    /** @type {Record<string, string | number>} */
    const data = {
      status,
      nodeCountBucket,
      trigger: pickEnum(raw.trigger, WORKFLOW_TRIGGERS, 'unknown'),
    }
    const durationMs = pickDurationMs(raw.durationMs)
    if (durationMs !== undefined) data.durationMs = durationMs
    const errorCode = pickMachineCode(raw.errorCode)
    if (errorCode) data.errorCode = errorCode
    return { name: eventName, data }
  }

  if (eventName === 'funnel-bot-task') {
    const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : ''
    if (!BOT_STATUSES.has(status)) return undefined
    /** @type {Record<string, string | number>} */
    const data = {
      status,
      kind: pickEnum(raw.kind, BOT_KINDS, 'other'),
    }
    const durationMs = pickDurationMs(raw.durationMs)
    if (durationMs !== undefined) data.durationMs = durationMs
    const errorCode = pickMachineCode(raw.errorCode)
    if (errorCode) data.errorCode = errorCode
    return { name: eventName, data }
  }

  return undefined
}
