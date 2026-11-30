// Replication recipe (复刻配方) validator. Structure is strict, vocabulary is free:
// slot kinds, shot kinds, transition types and caption styles come from real recipes,
// so unknown values pass instead of failing on an enum nobody can keep complete.
export const RECIPE_SCHEMA = 'omnimux.replication-recipe/v0.1'
export const RECIPE_MAX_BYTES = 256 * 1024
export const RECIPE_NAME_MAX = 40
export const DURATION_TOLERANCE_SEC = 0.5

const MAX_SEGMENTS = 64
const MAX_SLOTS = 128
const MAX_CHECKS = 64

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value, max = 4000) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const isNonNegative = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0
const isPositive = (value) => typeof value === 'number' && Number.isFinite(value) && value > 0

/**
 * @param {unknown} input
 * @param {{ knownTemplateIds?: Iterable<string> }} [options]
 * @returns {{ ok: boolean, errors: string[], warnings: string[], recipe?: object, totalDurationSec?: number }}
 */
export function validateRecipe(input, options = {}) {
  const errors = []
  const warnings = []
  const fail = (message) => { errors.push(message) }

  if (!isRecord(input)) return { ok: false, errors: ['recipe must be a JSON object'], warnings }
  let bytes = 0
  try { bytes = Buffer.byteLength(JSON.stringify(input), 'utf8') } catch { return { ok: false, errors: ['recipe is not serializable JSON'], warnings } }
  if (bytes > RECIPE_MAX_BYTES) return { ok: false, errors: [`recipe exceeds ${RECIPE_MAX_BYTES} bytes`], warnings }

  if (input.schema !== RECIPE_SCHEMA) fail(`schema must be ${RECIPE_SCHEMA}`)
  if (!isText(input.name, RECIPE_NAME_MAX) || input.name.trim() !== input.name) {
    fail(`name must be 1 to ${RECIPE_NAME_MAX} characters without surrounding spaces`)
  }
  if (!isText(input.summary, 2000)) fail('summary must be a non-empty string up to 2000 characters')

  if (!isRecord(input.source)) fail('source must be an object')
  else {
    if (!isText(input.source.kind, 64)) fail('source.kind must be a non-empty string')
    if (!isText(input.source.rights, 64)) fail('source.rights must be a non-empty string')
  }

  let scopeMin = 0
  let scopeMax = Infinity
  if (!isRecord(input.scope)) fail('scope must be an object')
  else {
    const { categories, platforms, aspect, durationSec } = input.scope
    if (!Array.isArray(categories) || !categories.every((item) => isText(item, 64))) fail('scope.categories must be an array of strings')
    if (!Array.isArray(platforms) || !platforms.every((item) => isText(item, 64))) fail('scope.platforms must be an array of strings')
    if (!isText(aspect, 16)) fail('scope.aspect must be a non-empty string')
    if (!isRecord(durationSec) || !isPositive(durationSec.min) || !isPositive(durationSec.max) || durationSec.min > durationSec.max) {
      fail('scope.durationSec must be { min, max } with 0 < min <= max')
    } else {
      scopeMin = durationSec.min
      scopeMax = durationSec.max
    }
  }

  if (!isRecord(input.audio)) fail('audio must be an object')
  else {
    const { music, ducking } = input.audio
    if (music !== undefined && (!isRecord(music) || (music.bpmHint !== undefined && !isPositive(music.bpmHint)))) {
      fail('audio.music must be an object and bpmHint must be a positive number')
    }
    if (ducking !== undefined && (!isRecord(ducking) || typeof ducking.enabled !== 'boolean'
      || (ducking.amountDb !== undefined && !isNonNegative(ducking.amountDb)))) {
      fail('audio.ducking must be { enabled: boolean, amountDb?: number >= 0 }')
    }
  }

  if (!isRecord(input.captions) || !isText(input.captions.style, 64)) fail('captions.style must be a non-empty string')
  else {
    if (input.captions.maxCharsPerLine !== undefined && !(Number.isInteger(input.captions.maxCharsPerLine) && input.captions.maxCharsPerLine > 0)) {
      fail('captions.maxCharsPerLine must be a positive integer')
    }
    if (input.captions.style === 'word-highlight') {
      warnings.push('captions.style word-highlight needs word timestamps; speech-to-text may return segment timestamps only, so captions fall back to segment level')
    }
  }

  // Slots first, so segments can reference them.
  const slotIds = new Set()
  if (!Array.isArray(input.slots) || input.slots.length === 0 || input.slots.length > MAX_SLOTS) fail(`slots must be a non-empty array of at most ${MAX_SLOTS}`)
  else {
    input.slots.forEach((slot, index) => {
      const at = `slots[${index}]`
      if (!isRecord(slot)) return fail(`${at} must be an object`)
      if (!isText(slot.id, 80)) fail(`${at}.id must be a non-empty string`)
      else if (slotIds.has(slot.id)) fail(`${at}.id duplicates ${slot.id}`)
      else slotIds.add(slot.id)
      if (!isText(slot.kind, 64)) fail(`${at}.kind must be a non-empty string`)
      if (typeof slot.required !== 'boolean') fail(`${at}.required must be a boolean`)
      if (!Array.isArray(slot.from) || !slot.from.every((item) => isText(item, 64))) fail(`${at}.from must be an array of strings`)
      if (slot.fallback !== undefined && !isText(slot.fallback, 1000)) fail(`${at}.fallback must be a non-empty string`)
      if (slot.constraints !== undefined && !isRecord(slot.constraints)) fail(`${at}.constraints must be an object`)
    })
  }

  const known = options.knownTemplateIds ? new Set(options.knownTemplateIds) : null
  const segmentIds = new Set()
  let totalDurationSec = 0
  if (!Array.isArray(input.segments) || input.segments.length === 0 || input.segments.length > MAX_SEGMENTS) {
    fail(`segments must be a non-empty array of at most ${MAX_SEGMENTS}`)
  } else {
    input.segments.forEach((segment, index) => {
      const at = `segments[${index}]`
      if (!isRecord(segment)) return fail(`${at} must be an object`)
      if (!isText(segment.id, 80)) fail(`${at}.id must be a non-empty string`)
      else if (segmentIds.has(segment.id)) fail(`${at}.id duplicates ${segment.id}`)
      else segmentIds.add(segment.id)
      if (!isText(segment.role, 80)) fail(`${at}.role must be a non-empty string`)
      if (!isPositive(segment.durationSec)) fail(`${at}.durationSec must be greater than 0`)
      else totalDurationSec += segment.durationSec
      if (segment.beatAnchor !== undefined && !(isNonNegative(segment.beatAnchor) || isText(segment.beatAnchor, 64))) {
        fail(`${at}.beatAnchor must be a number >= 0 or a non-empty string`)
      }
      if (!isRecord(segment.shot) || !isText(segment.shot.kind, 64)) fail(`${at}.shot.kind must be a non-empty string`)
      if (!isRecord(segment.copy) || typeof segment.copy.template !== 'string' || segment.copy.template.length > 2000
        || (segment.copy.maxChars !== undefined && !(Number.isInteger(segment.copy.maxChars) && segment.copy.maxChars >= 0))) {
        fail(`${at}.copy must be { template: string, maxChars?: integer >= 0 }`)
      }
      if (!Array.isArray(segment.graphics)) fail(`${at}.graphics must be an array`)
      else {
        segment.graphics.forEach((graphic, gIndex) => {
          const gAt = `${at}.graphics[${gIndex}]`
          if (!isRecord(graphic) || !isText(graphic.templateId, 128)) return fail(`${gAt}.templateId must be a non-empty string`)
          if (graphic.params !== undefined && !isRecord(graphic.params)) fail(`${gAt}.params must be an object`)
          if (known && !known.has(graphic.templateId)) warnings.push(`${gAt}.templateId ${graphic.templateId} is not a known graphic template`)
        })
      }
      if (!isRecord(segment.transitionOut) || !isText(segment.transitionOut.type, 64)
        || (segment.transitionOut.durationSec !== undefined && !isNonNegative(segment.transitionOut.durationSec))) {
        fail(`${at}.transitionOut must be { type: string, durationSec?: number >= 0 }`)
      }
      if (!Array.isArray(segment.slots) || !segment.slots.every((id) => isText(id, 80))) fail(`${at}.slots must be an array of slot ids`)
      else if (slotIds.size) {
        for (const id of segment.slots) if (!slotIds.has(id)) fail(`${at}.slots references unknown slot ${id}`)
      }
    })
    if (Number.isFinite(scopeMax) && (totalDurationSec < scopeMin - DURATION_TOLERANCE_SEC || totalDurationSec > scopeMax + DURATION_TOLERANCE_SEC)) {
      fail(`segment durations add up to ${Number(totalDurationSec.toFixed(2))}s, outside scope.durationSec ${scopeMin} to ${scopeMax} (tolerance ${DURATION_TOLERANCE_SEC}s)`)
    }
  }

  if (!Array.isArray(input.keep) || !input.keep.every((item) => isText(item, 1000))) fail('keep must be an array of strings')
  if (!Array.isArray(input.checks) || input.checks.length === 0 || input.checks.length > MAX_CHECKS) fail(`checks must be a non-empty array of at most ${MAX_CHECKS}`)
  else {
    input.checks.forEach((check, index) => {
      const at = `checks[${index}]`
      if (!isRecord(check) || !isNonNegative(check.atSec) || !isText(check.expect, 1000)) return fail(`${at} must be { atSec: number >= 0, expect: string }`)
      if (totalDurationSec > 0 && check.atSec > totalDurationSec + DURATION_TOLERANCE_SEC) fail(`${at}.atSec ${check.atSec} is beyond the recipe duration`)
    })
  }
  if (input.notes !== undefined && typeof input.notes !== 'string') fail('notes must be a string')

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    ...(errors.length === 0 ? { recipe: input, totalDurationSec: Number(totalDurationSec.toFixed(3)) } : {}),
  }
}
