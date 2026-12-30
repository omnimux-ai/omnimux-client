export const BOTS_ROUTE = '/omnimux/bots'
export const BOTS_CHANGED = 'omnimux:bots-changed'
export const BOTS_ROOM_EVENT = 'omnimux:bots-room-event'
export const BOTS_APPROVAL = 'omnimux:bots-approval'
export const BOTS_MEMORY_CHANGED = 'omnimux:bots-memory-changed'
export const BOTS_LOCAL_AGENTS_CHANGED = 'omnimux:bots-local-agents-changed'

export const EFFORT_LEVELS = Object.freeze(['low', 'medium', 'high', 'xhigh'])
export const PERMISSION_PRESETS = Object.freeze(['read-only', 'ask', 'review', 'danger-full-access'])
export const MAX_EXTRA_DIRS = 8

export const DEFAULT_BOT_COLORS = Object.freeze([
  'deepseek', 'blue', 'violet', 'orange', 'green', 'magenta', 'cyan',
  'red', 'yellow', 'brown', 'gray', 'black', 'aurora',
  'charcoal', 'graphite', 'rose', 'sky', 'tangerine', 'cobalt',
])
export const LEGACY_BOT_COLORS = Object.freeze({
  kimi: 'charcoal',
  zai: 'graphite',
  minimax: 'rose',
  stepfun: 'sky',
  mimo: 'tangerine',
  qwen: 'cobalt',
})

export const SECTION_COLORS = Object.freeze(['blue', 'orange', 'green', 'violet', 'rose'])
export const SECTION_NAME_MAX = 32
export const BOT_NAME_MAX = 40
export const BOT_ROLE_MAX = 24

export const ERROR_CODES = Object.freeze([
  'invalid',
  'bad-request',
  'session-scope-mismatch',
  'forbidden',
  'not-found',
  'workspace-not-found',
  'closed',
  'stale',
  'conflict',
  'busy',
  'limit',
  'unavailable',
  'unknown-delivery',
  'creation-unknown',
  'timeout',
  'local-agent/invalid',
  'local-agent/forbidden',
  'local-agent/not-found',
  'local-agent/conflict',
  'local-agent/busy',
  'local-agent/unavailable',
])

export const TASK_SEND_MODES = Object.freeze(['queue', 'steer', 'interrupt'])
const TASK_SEND_MODE_SET = new Set(TASK_SEND_MODES)

/**
 * Normalize explicit `mode` (falling back to boolean `steer` when `mode` is omitted).
 * Returns `undefined` when an explicit non-empty `mode` is invalid.
 */
export function normalizeTaskSendMode(mode, steer = true) {
  if (mode === undefined || mode === null || mode === '') {
    return steer === false ? 'queue' : 'steer'
  }
  if (typeof mode !== 'string') return undefined
  const trimmed = mode.trim()
  if (!trimmed) return steer === false ? 'queue' : 'steer'
  return TASK_SEND_MODE_SET.has(trimmed) ? trimmed : undefined
}

export const CANCEL_CAUSES = Object.freeze(['user', 'parent_cancel', 'timeout', 'force_finish'])
const CANCEL_CAUSE_SET = new Set(CANCEL_CAUSES)

export function normalizeCancelCause(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return CANCEL_CAUSE_SET.has(trimmed) ? trimmed : undefined
}

export function inferCancelCause({ cancelCause, reason, by, actorId, code, hasParent = false } = {}) {
  const explicit = normalizeCancelCause(cancelCause)
  if (explicit) return explicit
  const text = String(reason ?? '')
  const actor = String(by ?? actorId ?? '').trim()
  if (code === 'work/timeout' || /\btime(?:d)?\s*out\b/i.test(text)) return 'timeout'
  if (/force[-_\s]?finish/i.test(text)) return 'force_finish'
  if (/parent|calling bot|cascade|upstream|bot stopped|bot deleted/i.test(text) || (hasParent && actor !== '' && actor !== 'user')) {
    return 'parent_cancel'
  }
  if (actor === 'user' || /\b(?:user|manual|request)\b/i.test(text)) return 'user'
  return hasParent ? 'parent_cancel' : 'user'
}
