import { formatOptionLabel } from '../../lib/model-contracts.js'
import { array, object, stringList, text } from './gateway-inputs.js'

/** Gateway parameter names → local logical request/UI names. */
export const PARAMETER_NAME_MAP = Object.freeze({
  aspect_ratio: 'aspectRatio',
  generate_audio: 'sound',
  output_format: 'outputFormat',
  resolution_limit: 'resolutionLimit',
  bitrate_level: 'bitrateLevel',
  enhance_style: 'enhanceStyle',
})

const NO_SYNTHETIC_MIN_DEFAULT_PARAMS = new Set(['seed', 'resolutionLimit', 'fps', 'bitrate', 'emo_happy', 'emo_sad', 'emo_angry'])

/** Default numeric enum/range parameters to their positive minimum when undeclared (never guess seed/upscale bounds). */
function numericMinDefault(name, values) {
  if (NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(name)) return undefined
  const nums = values.filter((value) => typeof value === 'number' && Number.isFinite(value))
  if (nums.length === 0) return undefined
  const positives = nums.filter((value) => value > 0)
  return positives.length > 0 ? Math.min(...positives) : Math.min(...nums)
}

/**
 * One gateway parameter's local definition. The gateway uses an array of
 * declarative entries; local contracts use a keyed definition object.
 *
 * @param {Record<string, unknown>} parameter
 * @param {boolean} [effective]
 * @returns {{ name: string, definition: Record<string, unknown> } | null}
 */
function toLocalParameter(parameter, effective = false) {
  const gatewayName = text(parameter.name)
  if (!gatewayName) return null
  const name = PARAMETER_NAME_MAP[gatewayName] ?? gatewayName
  const type = text(parameter.type)
  /** @type {Record<string, unknown>} */
  const definition = {}

  const normalizeEnumValue = (value) => {
    if (effective || typeof value !== 'string') return value
    if (name === 'resolution' && /^\d+p$/i.test(value)) return value.toLowerCase()
    return value
  }
  if (effective && parameter.required === true) definition.required = true

  if (parameter.fixed !== undefined) {
    const fixed = normalizeEnumValue(parameter.fixed)
    const fixedBoolean = type === 'boolean' || (effective && type === 'enum' && typeof fixed === 'boolean')
    definition.type = type === 'integer' || type === 'number' ? type : fixedBoolean ? 'boolean' : 'string'
    definition.options = [{ value: fixed, label: formatOptionLabel(name, fixed) }]
    definition.defaultValue = fixed
    if (name === 'resolution') definition.caseInsensitive = true
    return { name, definition }
  }

  const values = array(parameter.enum)
  const booleanEnum = effective && type === 'enum' && values.length > 0
    && values.every((value) => typeof value === 'boolean')
  if (type === 'boolean' || booleanEnum) {
    definition.type = 'boolean'
    if (effective) {
      if (values.length > 0) definition.options = values.map((value) => ({ value, label: formatOptionLabel(name, value) }))
      // The canvas renders a switch only when both positions can be submitted.
      if (values.length === 0 || (values.includes(true) && values.includes(false))) definition.supported = true
      if (parameter.default !== undefined) definition.defaultValue = parameter.default
      else if (values.length === 1) definition.defaultValue = values[0]
    } else {
      definition.defaultValue = parameter.default === true
    }
    return { name, definition }
  }

  if (type === 'enum') {
    if (values.length === 0) return null
    const normalizedValues = values.map(normalizeEnumValue)
    definition.type = normalizedValues.every((value) => typeof value === 'number') ? 'number' : 'string'
    definition.options = normalizedValues.map((value) => ({ value, label: formatOptionLabel(name, value) }))
    if (parameter.default !== undefined) definition.defaultValue = normalizeEnumValue(parameter.default)
    else if (normalizedValues.length === 1) definition.defaultValue = normalizedValues[0]
    else if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(name) && normalizedValues.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      const minDefault = numericMinDefault(name, normalizedValues)
      if (minDefault !== undefined) definition.defaultValue = minDefault
    }
    if (name === 'resolution' || (name === 'size' && normalizedValues.every((value) => typeof value === 'string' && /^\d+(?:\.\d+)?k$/i.test(value)))) {
      definition.caseInsensitive = true
    }
    return { name, definition }
  }

  if (type === 'integer' || type === 'number') {
    definition.type = type
    const range = {}
    if (parameter.minimum !== undefined) range.min = parameter.minimum
    if (parameter.maximum !== undefined) range.max = parameter.maximum
    if (parameter.step !== undefined) range.step = parameter.step
    if (effective && Array.isArray(parameter.enum) && parameter.enum.length > 0) {
      definition.options = parameter.enum.map((value) => ({ value, label: formatOptionLabel(name, value) }))
      if (parameter.enum.length === 1) definition.defaultValue = parameter.enum[0]
      else if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(name)) {
        const minDefault = numericMinDefault(name, parameter.enum)
        if (minDefault !== undefined) definition.defaultValue = minDefault
      }
    } else if (Object.keys(range).length > 0) {
      definition.range = range
      if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(name) && typeof range.min === 'number' && Number.isFinite(range.min)) {
        definition.defaultValue = range.min
      }
    }
    if (parameter.default !== undefined) definition.defaultValue = parameter.default
    return { name, definition }
  }

  definition.type = 'string'
  if (parameter.default !== undefined) definition.defaultValue = parameter.default
  return { name, definition }
}

/**
 * Detect gateway-internal `quality` parameters that only mirror `resolution` as an
 * upstream transport alias (e.g. nano-banana-2-1), so they do not leak into client UI or payloads.
 *
 * @param {Record<string, unknown>} entry
 * @param {Array<unknown>} allEntries
 * @returns {boolean}
 */
function isInternalResolutionQualityAlias(entry, allEntries) {
  if (text(entry?.name) !== 'quality') return false
  const hasResolution = allEntries.some((item) => item && typeof item === 'object' && text(item.name) === 'resolution')
  if (!hasResolution) return false
  const note = text(object(entry.limitSource).note)
  if (/内部传输别名|internal transport alias/i.test(note)) return true
  const enumValues = array(entry.enum)
  return enumValues.length > 0 && enumValues.every((value) => typeof value === 'string' && /^\d+(?:\.\d+)?k$/i.test(value.trim()))
}

/**
 * Convert gateway operation parameters to the local keyed definition map.
 *
 * @param {unknown} parameters
 * @param {boolean} [effective]
 * @returns {Record<string, unknown>}
 */
export function localParameterDefinitions(parameters, effective = false) {
  if (parameters && typeof parameters === 'object' && !Array.isArray(parameters)) {
    return { .../** @type {Record<string, unknown>} */ (parameters) }
  }
  /** @type {Record<string, unknown>} */
  const out = {}
  const rawEntries = array(parameters)
  for (const entry of rawEntries) {
    if (!entry || typeof entry !== 'object') continue
    const record = /** @type {Record<string, unknown>} */ (entry)
    if (isInternalResolutionQualityAlias(record, rawEntries)) continue
    const converted = toLocalParameter(record, effective)
    if (!converted) continue
    out[converted.name] = converted.definition
  }
  return out
}

/**
 * Legacy resolution compatibility for image contracts that publish only output
 * pixel sizes. Preserves all declared semantic K tiers (1K / 1.5K / 2K / 4K)
 * without collapsing multi-tier lists to a single tier.
 *
 * @param {unknown} sizes
 * @param {unknown} [preferredDefault]
 * @returns {{ type: 'string', options: Array<{ value: string, label: string }>, defaultValue?: string, caseInsensitive: boolean } | null}
 */
export function resolutionFromOutputSizes(sizes, preferredDefault) {
  const values = stringList(sizes).map((value) => value.trim())
  if (values.length === 0) return null
  const kTiers = []
  const seen = new Set()
  for (const value of values) {
    if (/^\d+(?:\.\d+)?k$/i.test(value)) {
      const canonical = value.toUpperCase()
      if (!seen.has(canonical)) {
        seen.add(canonical)
        kTiers.push(canonical)
      }
    }
  }
  if (kTiers.length > 0) {
    const matchedDefault = typeof preferredDefault === 'string'
      ? kTiers.find((tier) => tier.toLowerCase() === preferredDefault.trim().toLowerCase())
      : undefined
    const defaultValue = matchedDefault ?? (kTiers.length === 1 ? kTiers[0] : undefined)
    return {
      type: 'string',
      options: kTiers.map((value) => ({ value, label: value })),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      caseInsensitive: true,
    }
  }
  // Pixel-size lists such as 1024x1024 / 1536x1024 are the gateway's standard
  // image tier; the local catalog calls that tier 1K.
  const tokens = values.map((value) => value.toLowerCase())
  if (tokens.every((value) => /^\d+x\d+$/.test(value))) {
    return { type: 'string', options: [{ value: '1K', label: '1K' }], defaultValue: '1K', caseInsensitive: true }
  }
  return null
}

/** @param {unknown} definition */
function schemaOptions(definition) {
  return array(definition?.options).map((option) => {
    const row = object(option)
    return {
      value: row.value,
      ...(typeof row.label === 'string' && row.label.trim() ? { label: row.label } : {}),
    }
  })
}

/**
 * Model-level ModelParameterSchema for the workflow canvas. This is a display
 * projection only; operation-level definitions remain the guard authority.
 *
 * @param {Array<Record<string, unknown>>} operations
 * @param {Record<string, unknown>} contract
 * @returns {Record<string, unknown> | undefined}
 */
export function modelParameterSchema(operations, contract) {
  /** @type {Record<string, unknown>} */
  const schema = {}
  const promptMax = typeof contract.prompt_max_chars === 'number' && contract.prompt_max_chars > 0
    ? contract.prompt_max_chars
    : undefined
  if (promptMax !== undefined) schema.prompt = { maxLength: promptMax }

  for (const operation of operations) {
    const definitions = localParameterDefinitions(operation.parameters)
    for (const [name, definition] of Object.entries(definitions)) {
      if (schema[name] !== undefined) continue
      if (name === 'aspectRatio' || name === 'resolution' || name === 'quality' || name === 'outputFormat'
        || name === 'size' || name === 'version' || name === 'complexity' || name === 'background'
        || name === 'bitrateLevel' || name === 'scene' || name === 'enhanceStyle'
        || name === 'format' || name === 'emo_control_method') {
        const options = schemaOptions(definition)
        if (options.length === 0) continue
        schema[name] = {
          options,
          ...(definition.defaultValue !== undefined ? { defaultValue: String(definition.defaultValue) } : {}),
        }
        if (name === 'resolution' || definition.caseInsensitive === true) schema[name].caseInsensitive = true
      } else if (name === 'duration') {
        if (definition.range) {
          schema.duration = {
            range: definition.range,
            ...(typeof definition.defaultValue === 'number' ? { defaultValue: definition.defaultValue } : {}),
            ...(definition.allowAuto === true ? { allowAuto: true } : {}),
          }
        } else if (definition.options) {
          schema.duration = {
            options: schemaOptions(definition).map((option) => ({ ...option, value: Number(option.value) })),
            ...(typeof definition.defaultValue === 'number'
              ? { defaultValue: definition.defaultValue }
              : definition.defaultValue !== undefined
                ? { defaultValue: Number(definition.defaultValue) }
                : {}),
          }
        }
      } else if (name === 'sound' || name === 'instrumental') {
        schema[name] = { supported: true, defaultValue: definition.defaultValue === true }
      } else if (name === 'speed') {
        schema.speed = {
          type: definition.type ?? 'number',
          ...(definition.range ? { range: definition.range } : {}),
          ...(typeof definition.defaultValue === 'number' ? { defaultValue: definition.defaultValue } : {}),
        }
      } else if (name === 'seed' || name === 'resolutionLimit' || name === 'fps' || name === 'bitrate'
        || name === 'emo_happy' || name === 'emo_sad' || name === 'emo_angry') {
        schema[name] = { type: definition.type, ...(definition.range ? { range: definition.range } : {}) }
      }
    }
  }
  return Object.keys(schema).length > 0 ? schema : undefined
}
