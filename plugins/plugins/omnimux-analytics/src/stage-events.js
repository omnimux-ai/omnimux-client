/**
 * Whitelist parsing for renderer-reported page and workbench tab events.
 *
 * The renderer is untrusted input for the Host: only closed event names and
 * closed field sets may cross the ingest route, so no free-form text can reach
 * the analytics queue or local rollup.
 *
 * Legacy full-screen stage events (`stage-open` / `stage-close`) stay accepted
 * alongside workbench tab events (`tab-open` / `tab-close`).
 */

/** Legacy full-screen stage event names. */
export const STAGE_EVENT_NAMES = Object.freeze(['stage-open', 'stage-close'])

/** Workbench tab event names. */
export const TAB_EVENT_NAMES = Object.freeze(['tab-open', 'tab-close'])

/** All accepted renderer event names. */
export const RENDERER_EVENT_NAMES = Object.freeze([...STAGE_EVENT_NAMES, ...TAB_EVENT_NAMES])

/** Maximum accepted stage or tab id length. */
export const MAX_STAGE_ID_LENGTH = 64

/** Longest accepted dwell time (24h); longer values mean a stuck clock. */
export const MAX_DWELL_MS = 24 * 60 * 60 * 1000

/** Stage and tab ids contain no spaces, slashes, or query fragments. */
const STAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u

const ALLOWED_STAGE_KEYS = new Set(['name', 'stage', 'dwellMs'])
const ALLOWED_TAB_KEYS = new Set(['name', 'tabId', 'dwellMs'])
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

/**
 * @typedef {{ name: string, data: { stage?: string, tabId?: string, dwellMs?: number } }} StageEvent
 */

function isValidIdentifier(value) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= MAX_STAGE_ID_LENGTH
    && STAGE_ID_PATTERN.test(value)
    && !RESERVED_KEYS.has(value)
}

function parseDwellMs(rawValue) {
  if (rawValue === undefined) return { valid: true, value: undefined }
  if (typeof rawValue !== 'number'
    || !Number.isSafeInteger(rawValue)
    || rawValue < 0
    || rawValue > MAX_DWELL_MS) {
    return { valid: false, value: undefined }
  }
  return { valid: true, value: rawValue }
}

/**
 * Parse one renderer-reported page or workbench tab event. Unknown event names,
 * unknown keys, malformed ids, and out-of-range dwell times return `undefined`.
 * @param {unknown} value
 * @returns {StageEvent | undefined}
 */
export function parseStageEvent(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = /** @type {Record<string, unknown>} */ (value)
  const name = raw.name
  if (typeof name !== 'string') return undefined

  const isStage = STAGE_EVENT_NAMES.includes(name)
  const isTab = TAB_EVENT_NAMES.includes(name)
  if (!isStage && !isTab) return undefined

  const allowedKeys = isStage ? ALLOWED_STAGE_KEYS : ALLOWED_TAB_KEYS
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) return undefined
  }

  const idKey = isStage ? 'stage' : 'tabId'
  const idValue = raw[idKey]
  if (!isValidIdentifier(idValue)) return undefined

  const dwell = parseDwellMs(raw.dwellMs)
  if (!dwell.valid) return undefined

  /** @type {{ stage?: string, tabId?: string, dwellMs?: number }} */
  const data = { [idKey]: idValue }
  if (dwell.value !== undefined) {
    data.dwellMs = dwell.value
  }

  return { name, data }
}
