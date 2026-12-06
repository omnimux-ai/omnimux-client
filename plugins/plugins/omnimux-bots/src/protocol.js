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
