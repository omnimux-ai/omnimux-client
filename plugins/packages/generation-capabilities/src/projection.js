/**
 * Pure contract-level media parameter projection, line constraint narrowing,
 * grouped effective video variant merging, and duration normalization.
 *
 * Zero UI, React, Node builtin, or canvas-topology dependencies.
 */

import { checkParameterMember } from './parameters.js'

const RANGE_STEP_EPS = 1e-9
const MAX_RANGE_EXPANSION_STEPS = 120
const numAbs = (x) => (x < 0 ? -x : x)
const numFloor = (x) => {
  if (!Number.isFinite(x)) return x
  const t = x - (x % 1)
  return x < t ? t - 1 : t
}
const numCeil = (x) => {
  if (!Number.isFinite(x)) return x
  const f = numFloor(x)
  return f < x ? f + 1 : f
}
const numRound = (x) => (Number.isFinite(x) ? numFloor(x + 0.5) : x)
const numMin = (...values) => {
  let out = Infinity
  for (const v of values) {
    if (Number.isNaN(v)) return NaN
    if (v < out) out = v
  }
  return out
}
const numMax = (...values) => {
  let out = -Infinity
  for (const v of values) {
    if (Number.isNaN(v)) return NaN
    if (v > out) out = v
  }
  return out
}
const NO_SYNTHETIC_MIN_DEFAULT_PARAMS = new Set(['seed', 'resolutionLimit', 'fps', 'bitrate'])
const VIDEO_ENUM_FIELDS = Object.freeze(['aspectRatio', 'resolution', 'outputFormat'])
const IMAGE_CORE_FIELDS = Object.freeze(['aspectRatio', 'resolution', 'quality', 'background', 'outputFormat'])

const LEGACY_OPERATION_ALIASES = Object.freeze({
  reference: 'video_multi_ref',
  first_last_frame: 'first_last_frame',
  first_frame: 'first_frame',
  end_frame: 'end_frame',
  endframe: 'end_frame',
  'end-frame': 'end_frame',
  text_to_video: 'text_to_video',
  i2v: 'first_frame',
  t2v: 'text_to_video',
  flf: 'first_last_frame',
  avatar: 'digital_human',
  digital_human: 'digital_human',
  t2i: 'text_to_image',
  i2i: 'image_to_image',
  image_edit: 'multi_reference',
})

/** @param {unknown} value @returns {value is Record<string, any>} */
function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value */
function hasValue(value) {
  return value !== undefined && value !== null && value !== ''
}

/** @param {unknown} option */
function optionValueOf(option) {
  return isRecord(option) ? option.value : option
}

/** @param {unknown} raw */
function canonicalizeOpId(raw) {
  if (typeof raw !== 'string') return ''
  const key = raw.trim()
  if (!key) return ''
  return Object.prototype.hasOwnProperty.call(LEGACY_OPERATION_ALIASES, key)
    ? LEGACY_OPERATION_ALIASES[key]
    : key
}

/** @param {number} value */
function roundDurationValue(value) {
  return Number(value.toFixed(6))
}

/** @param {number} delta @param {number} step */
function isStepAligned(delta, step) {
  const ratio = delta / step
  return numAbs(ratio - numRound(ratio)) <= RANGE_STEP_EPS
}

/** @param {number} min @param {number} max @param {number} step */
function effectiveRangeMax(min, max, step) {
  const steps = numFloor((max - min + RANGE_STEP_EPS) / step)
  return roundDurationValue(min + numMax(0, steps) * step)
}

/** @param {unknown} left @param {unknown} right @param {boolean} [caseInsensitive] */
function valuesEqual(left, right, caseInsensitive = false) {
  if (Object.is(left, right)) return true
  if (caseInsensitive && typeof left === 'string' && typeof right === 'string') {
    return left.toLowerCase() === right.toLowerCase()
  }
  return false
}

/**
 * Default label formatter used when a contract option omits `label`.
 * @param {string} field
 * @param {unknown} value
 */
function defaultOptionLabel(field, value) {
  if (field === 'aspectRatio') {
    return value === 'auto' || value === 'adaptive' ? '自适应' : String(value)
  }
  if (field === 'duration') {
    if (value === -1 || value === '-1' || value === 'auto') return '自动'
    const raw = String(value).trim()
    return /s$/i.test(raw) ? raw : `${raw}s`
  }
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return String(value)
}

/**
 * Normalize an option list into `{ value, label }` objects preserving order.
 * @param {string} field
 * @param {unknown} options
 */
function normalizeOptions(field, options) {
  if (!Array.isArray(options)) return []
  return options
    .map((item) => {
      const isObj = isRecord(item)
      const raw = isObj ? item.value : item
      if (raw === undefined || raw === null) return null
      const value = typeof raw === 'boolean' || typeof raw === 'number' ? raw : String(raw)
      const label = isObj && typeof item.label === 'string' && item.label.trim()
        ? item.label.trim()
        : defaultOptionLabel(field, value)
      return { value, label }
    })
    .filter(Boolean)
}

/**
 * Merge model-level parameter definitions with operation-level overrides.
 * Operation declarations replace whole model fields. `image_upscale` owns its
 * schema directly, and `background` is scoped strictly to operations that
 * declare it whenever operation-level parameter blocks exist on the model.
 *
 * @param {Record<string, any> | undefined | null} modelParameters
 * @param {Record<string, any> | undefined | null} operationParameters
 * @param {{ operationId?: string, modelDeclaresAnyOpParams?: boolean }} [options]
 * @returns {Record<string, any>}
 */
export function mergeOperationParameters(modelParameters, operationParameters, options = {}) {
  const opId = typeof options.operationId === 'string' ? options.operationId : ''
  const opParams = isRecord(operationParameters) ? operationParameters : undefined
  if (opId === 'image_upscale') {
    return opParams ? { ...opParams } : {}
  }
  const base = isRecord(modelParameters) ? { ...modelParameters } : {}
  if (opParams) {
    Object.assign(base, opParams)
  }
  if (options.operationId !== undefined) {
    if (opParams && Object.prototype.hasOwnProperty.call(opParams, 'background')) {
      base.background = opParams.background
    } else if ((opParams || options.modelDeclaresAnyOpParams) && Object.prototype.hasOwnProperty.call(base, 'background')) {
      delete base.background
    }
  }
  return base
}

/**
 * @param {Record<string, any>} range
 * @param {unknown} value
 */
function withinBounds(range, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false
  const min = typeof range.min === 'number' ? range.min : undefined
  const max = typeof range.max === 'number' ? range.max : undefined
  if (min !== undefined && value < min) return false
  if (max !== undefined && value > max) return false
  return true
}

/**
 * Narrow a single parameter definition against a channel line constraint.
 * Returns `null` when the constraint cannot be applied without widening.
 *
 * @param {string} field
 * @param {Record<string, any>} definition
 * @param {Record<string, any>} constraint
 * @returns {Record<string, any> | null}
 */
export function applyParameterLineConstraint(field, definition, constraint) {
  if (constraint.supported === false) return { supported: false, options: [] }
  const options = Array.isArray(definition.options) ? definition.options : []
  const range = isRecord(definition.range) ? definition.range : null
  const fold = definition.caseInsensitive === true

  if (constraint.fixed !== undefined) {
    if (options.length > 0) {
      const kept = options.filter((opt) => valuesEqual(optionValueOf(opt), constraint.fixed, fold))
      if (kept.length === 0) return null
      const matchedVal = optionValueOf(kept[0])
      return { ...definition, options: kept, defaultValue: matchedVal, range: undefined, allowAuto: undefined }
    }
    if (range && !withinBounds(range, constraint.fixed)) return null
    if (range && range.step !== undefined && range.min !== undefined) {
      const check = checkParameterMember({ range }, constraint.fixed)
      if (check.status !== 'member' && !(definition.allowAuto === true && constraint.fixed === -1)) return null
    }
    return {
      ...definition,
      options: [{ value: constraint.fixed, label: defaultOptionLabel(field, constraint.fixed) }],
      defaultValue: constraint.fixed,
      range: undefined,
      allowAuto: undefined,
    }
  }

  if (Array.isArray(constraint.only)) {
    if (options.length === 0) return null
    const kept = options.filter((opt) =>
      constraint.only.some((candidate) => valuesEqual(optionValueOf(opt), candidate, fold)))
    if (kept.length === 0) return null
    const keepsDefault = kept.some((opt) => valuesEqual(optionValueOf(opt), definition.defaultValue, fold))
    return { ...definition, options: kept, ...(keepsDefault ? {} : { defaultValue: optionValueOf(kept[0]) }) }
  }

  return null
}

/**
 * Narrow a keyed parameter definition map against channel line constraints.
 * Returns the original reference when no field changed; never mutates inputs.
 *
 * @param {Record<string, any> | undefined | null} parameters
 * @param {Record<string, any> | undefined | null} constraints
 * @returns {Record<string, any>}
 */
export function narrowParametersByConstraints(parameters, constraints) {
  if (!isRecord(parameters)) return {}
  if (!isRecord(constraints)) return parameters
  let changed = false
  const next = { ...parameters }
  for (const [field, constraint] of Object.entries(constraints)) {
    const definition = parameters[field]
    if (!isRecord(definition) || !isRecord(constraint)) continue
    const applied = applyParameterLineConstraint(field, definition, constraint)
    if (!applied) continue
    next[field] = applied
    changed = true
  }
  return changed ? next : parameters
}

/**
 * @param {Array<{ min: number, max: number, step: number }>} positiveRanges
 * @param {number[]} positiveOptionValues
 */
function tryMergeContinuousRange(positiveRanges, positiveOptionValues) {
  if (positiveRanges.length === 0) return null

  const firstStep = positiveRanges[0].step
  if (positiveRanges.every((range) => numAbs(range.step - firstStep) <= RANGE_STEP_EPS)) {
    const sorted = [...positiveRanges].sort((left, right) => (left.min - right.min) || (left.max - right.max))
    let mergedMin = sorted[0].min
    let mergedMax = sorted[0].max
    let sameStepContiguous = true

    for (let index = 1; index < sorted.length; index += 1) {
      const current = sorted[index]
      if (!isStepAligned(current.min - mergedMin, firstStep)
        || current.min > mergedMax + firstStep + RANGE_STEP_EPS) {
        sameStepContiguous = false
        break
      }
      mergedMax = numMax(mergedMax, current.max)
    }

    if (sameStepContiguous) {
      let remaining = [...positiveOptionValues]
      let absorbed = true
      while (absorbed && remaining.length > 0) {
        absorbed = false
        const nextRemaining = []
        for (const value of remaining) {
          if (value >= mergedMin - RANGE_STEP_EPS
            && value <= mergedMax + RANGE_STEP_EPS
            && isStepAligned(value - mergedMin, firstStep)) {
            absorbed = true
          } else if (numAbs((mergedMin - firstStep) - value) <= RANGE_STEP_EPS) {
            mergedMin = value
            absorbed = true
          } else if (numAbs((mergedMax + firstStep) - value) <= RANGE_STEP_EPS) {
            mergedMax = value
            absorbed = true
          } else {
            nextRemaining.push(value)
          }
        }
        remaining = nextRemaining
      }
      if (remaining.length === 0 && mergedMax > mergedMin + RANGE_STEP_EPS) {
        return { min: mergedMin, max: mergedMax, step: firstStep }
      }
    }
  }

  let minDeclaredStep = Infinity
  const values = new Set()
  for (const range of positiveRanges) {
    minDeclaredStep = numMin(minDeclaredStep, range.step)
    const steps = numFloor((range.max - range.min + RANGE_STEP_EPS) / range.step)
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) return null
    for (let index = 0; index <= steps; index += 1) {
      values.add(roundDurationValue(range.min + index * range.step))
    }
  }
  for (const value of positiveOptionValues) {
    values.add(roundDurationValue(value))
  }

  const sortedValues = [...values].sort((left, right) => left - right)
  if (sortedValues.length < 2) return null
  const step = roundDurationValue(sortedValues[1] - sortedValues[0])
  if (step <= RANGE_STEP_EPS || step > minDeclaredStep + RANGE_STEP_EPS) return null

  for (let index = 2; index < sortedValues.length; index += 1) {
    const prevIdx = index - 1
    const diff = sortedValues[index] - sortedValues[prevIdx]
    if (numAbs(diff - step) > RANGE_STEP_EPS) return null
  }

  const lastIdx = sortedValues.length - 1
  return {
    min: sortedValues[0],
    max: sortedValues[lastIdx],
    step,
  }
}

/**
 * Merge multiple duration definitions across grouped video variants.
 * @param {readonly Record<string, any>[]} durations
 * @param {Record<string, any>} fallback
 */
export function mergeDurationDefinitions(durations, fallback = {}) {
  const base = { ...fallback }
  delete base.supported
  delete base.range
  delete base.options
  delete base.allowAuto

  let hasAuto = false
  let autoOption
  const positiveRanges = []
  const positiveOptions = new Map()

  for (const definition of durations) {
    if (definition.allowAuto === true) hasAuto = true
    for (const option of definition.options ?? []) {
      const numeric = Number(optionValueOf(option))
      if (!Number.isFinite(numeric)) continue
      const normalizedOpt = isRecord(option) ? option : { value: numeric, label: defaultOptionLabel('duration', numeric) }
      if (numeric === -1) {
        hasAuto = true
        autoOption ??= normalizedOpt
      } else if (numeric > 0 && !positiveOptions.has(numeric)) {
        positiveOptions.set(numeric, normalizedOpt)
      }
    }
    const range = definition.range
    if (!range) continue
    if (range.min === -1 && range.max === -1) {
      hasAuto = true
      autoOption ??= { value: -1, label: '自动' }
      continue
    }
    const step = range.step ?? 1
    if (Number.isFinite(range.min)
      && range.min > 0
      && Number.isFinite(step)
      && step > 0
      && Number.isFinite(range.max)
      && range.max >= range.min) {
      positiveRanges.push({
        min: range.min,
        max: effectiveRangeMax(range.min, range.max, step),
        step,
      })
    }
  }

  const sortedPositiveOptions = () => [...positiveOptions.values()].sort((left, right) => Number(left.value) - Number(right.value))

  if (positiveRanges.length === 0) {
    const options = sortedPositiveOptions()
    if (options.length > 0) {
      return {
        ...base,
        options,
        ...(hasAuto ? { allowAuto: true } : {}),
      }
    }
    if (hasAuto) {
      return {
        ...base,
        options: [autoOption ?? { value: -1, label: '自动' }],
      }
    }
    return fallback
  }

  const mergedRange = tryMergeContinuousRange(positiveRanges, [...positiveOptions.keys()])
  if (mergedRange) {
    return {
      ...base,
      range: mergedRange,
      ...(hasAuto ? { allowAuto: true } : {}),
    }
  }

  for (const range of positiveRanges) {
    const steps = numFloor((range.max - range.min + RANGE_STEP_EPS) / range.step)
    if (!Number.isFinite(steps) || steps > MAX_RANGE_EXPANSION_STEPS) continue
    for (let index = 0; index <= steps; index += 1) {
      const value = roundDurationValue(range.min + index * range.step)
      if (!positiveOptions.has(value)) {
        positiveOptions.set(value, { value, label: `${value}s` })
      }
    }
  }

  const expandedOptions = sortedPositiveOptions()
  if (expandedOptions.length > 0) {
    return {
      ...base,
      options: expandedOptions,
      ...(hasAuto ? { allowAuto: true } : {}),
    }
  }
  return fallback
}

/**
 * Derive sound capability across a set of variant definitions or a single schema definition.
 * Distinguishes: switchable (`supported: true`), fixed (`supported: false, fixed: boolean`),
 * and unsupported (`supported: false`).
 *
 * @param {readonly (Record<string, any> | undefined)[]} soundDefinitions
 * @returns {{ supported: boolean, fixed?: boolean, defaultValue?: boolean }}
 */
export function resolveSoundDomain(soundDefinitions) {
  let sawTrue = false
  let sawFalse = false
  let sawSwitch = false
  let defaultValue

  for (const def of soundDefinitions) {
    if (!isRecord(def)) continue
    if (def.supported === true) {
      sawSwitch = true
      sawTrue = true
      sawFalse = true
      if (defaultValue === undefined && typeof def.defaultValue === 'boolean') defaultValue = def.defaultValue
      continue
    }
    const opts = Array.isArray(def.options) ? def.options.map(optionValueOf) : []
    if (opts.length > 0) {
      if (opts.includes(true)) sawTrue = true
      if (opts.includes(false)) sawFalse = true
      if (defaultValue === undefined && typeof def.defaultValue === 'boolean') defaultValue = def.defaultValue
      continue
    }
    if (def.supported === false) {
      if (typeof def.fixed === 'boolean') {
        if (def.fixed) sawTrue = true
        else sawFalse = true
        if (defaultValue === undefined) defaultValue = def.fixed
      }
      continue
    }
    if (typeof def.defaultValue === 'boolean') {
      if (def.defaultValue) sawTrue = true
      else sawFalse = true
      if (defaultValue === undefined) defaultValue = def.defaultValue
    }
  }

  if (sawSwitch || (sawTrue && sawFalse)) {
    return { supported: true, defaultValue: defaultValue ?? false }
  }
  if (sawTrue) {
    return { supported: false, fixed: true, defaultValue: true }
  }
  if (sawFalse) {
    return { supported: false, fixed: false, defaultValue: false }
  }
  return { supported: false }
}

/**
 * Filter active video variants belonging to `operationId`.
 * @param {readonly Record<string, any>[] | undefined} variants
 * @param {string | undefined} operationId
 */
function matchingVideoVariants(variants, operationId) {
  if (!Array.isArray(variants)) return []
  const target = canonicalizeOpId(operationId)
  return variants.filter((variant) => {
    if (!isRecord(variant)) return false
    if (variant.listed === false) return false
    if (variant.output?.type && variant.output.type !== 'video') return false
    if (!target) return true
    if (variant.id === operationId || canonicalizeOpId(variant.id) === target) return true
    return Array.isArray(variant.aliases) && variant.aliases.some((alias) => alias === operationId || canonicalizeOpId(alias) === target)
  })
}

/**
 * Merge all grouped effective video operation variants matching `operationId`
 * into a unified display parameter schema (never widening beyond published variants).
 *
 * @param {readonly Record<string, any>[] | undefined} variants
 * @param {string | undefined} operationId
 * @returns {Record<string, any>}
 */
export function mergeEffectiveVideoVariants(variants, operationId) {
  const matched = matchingVideoVariants(variants, operationId)
  if (matched.length === 0) return {}
  if (matched.length === 1) {
    const singleParams = isRecord(matched[0].parameters) ? { ...matched[0].parameters } : {}
    if (singleParams.sound !== undefined) {
      singleParams.sound = resolveSoundDomain([singleParams.sound])
    }
    return singleParams
  }

  /** @type {Record<string, any>} */
  const merged = {}
  for (const field of VIDEO_ENUM_FIELDS) {
    const defs = matched.map((v) => v.parameters?.[field]).filter((d) => isRecord(d) && Array.isArray(d.options) && d.options.length > 0)
    if (defs.length === 0) continue
    const seen = new Map()
    let defaultValue
    const caseInsensitive = defs.some((def) => def.caseInsensitive === true)
    for (const def of defs) {
      if (defaultValue === undefined && hasValue(def.defaultValue)) defaultValue = def.defaultValue
      for (const opt of normalizeOptions(field, def.options)) {
        const key = caseInsensitive && typeof opt.value === 'string' ? opt.value.toLowerCase() : String(opt.value)
        if (!seen.has(key)) seen.set(key, opt)
      }
    }
    const options = [...seen.values()]
    const matchedDefault = defaultValue !== undefined
      ? options.find((o) => valuesEqual(o.value, defaultValue, caseInsensitive))?.value
      : undefined
    merged[field] = {
      options,
      ...(matchedDefault !== undefined ? { defaultValue: matchedDefault } : options[0] ? { defaultValue: options[0].value } : {}),
      ...(caseInsensitive ? { caseInsensitive: true } : {}),
    }
  }

  const durations = matched.map((v) => v.parameters?.duration).filter(isRecord)
  if (durations.length > 0) {
    merged.duration = mergeDurationDefinitions(durations, durations[0])
  }

  const sounds = matched.map((v) => v.parameters?.sound).filter(isRecord)
  if (sounds.length > 0) {
    merged.sound = resolveSoundDomain(sounds)
  }

  return merged
}

/** @param {string} key @param {Record<string, any> | undefined} def */
function resolveDefaultForDefinition(key, def) {
  if (!isRecord(def) || def.supported === false) return undefined
  if (hasValue(def.defaultValue)) return def.defaultValue
  const opts = Array.isArray(def.options) ? def.options : []
  const range = isRecord(def.range) ? def.range : null
  if (opts.length === 1 && !range) return optionValueOf(opts[0])
  if (!NO_SYNTHETIC_MIN_DEFAULT_PARAMS.has(key)) {
    if (range && typeof range.min === 'number' && Number.isFinite(range.min)) return range.min
    if (opts.length > 0) {
      const vals = opts.map(optionValueOf)
      if (vals.every((v) => typeof v === 'number' && Number.isFinite(v))) {
        const positives = vals.filter((v) => v > 0)
        return positives.length > 0 ? numMin(...positives) : numMin(...vals)
      }
    }
  }
  return undefined
}

/** @param {Record<string, any>} def @param {unknown} value */
function valueFitsDefinition(def, value) {
  if (!isRecord(def)) return false
  if (def.supported === false) {
    if (Array.isArray(def.options) && def.options.length > 0) {
      return def.options.some((o) => valuesEqual(optionValueOf(o), value, def.caseInsensitive === true))
    }
    if (typeof def.fixed === 'boolean') return value === def.fixed
    return false
  }
  if (def.supported === true && typeof value === 'boolean') return true
  const check = checkParameterMember(def, value, { mode: 'legacyGuard' })
  return check.status === 'member'
}

/**
 * Find one coherent effective video variant matching `operationId` and `candidateParams`,
 * prioritizing `changedKey` when the user just edited one control. Reconciles sibling fields
 * that fall outside the matched variant to that variant's valid defaults.
 *
 * @param {readonly Record<string, any>[] | undefined} variants
 * @param {string | undefined} operationId
 * @param {Record<string, any> | undefined} candidateParams
 * @param {string} [changedKey]
 * @returns {{ variant: Record<string, any> | null, reconciledParams: Record<string, any> }}
 */
export function matchEffectiveVideoVariant(variants, operationId, candidateParams = {}, changedKey) {
  const matched = matchingVideoVariants(variants, operationId)
  if (matched.length === 0) {
    return { variant: null, reconciledParams: { ...candidateParams } }
  }
  const params = isRecord(candidateParams) ? candidateParams : {}
  const declaredFields = new Set(matched.flatMap((v) => Object.keys(isRecord(v.parameters) ? v.parameters : {})))

  const fitsAll = (variant) => {
    const defs = isRecord(variant.parameters) ? variant.parameters : {}
    for (const field of declaredFields) {
      if (!hasValue(params[field])) continue
      if (!Object.prototype.hasOwnProperty.call(defs, field)) return false
      if (!valueFitsDefinition(defs[field], params[field])) return false
    }
    return true
  }

  let chosen = matched.find(fitsAll) ?? null
  if (!chosen && changedKey && hasValue(params[changedKey])) {
    chosen = matched.find((variant) => {
      const def = variant.parameters?.[changedKey]
      return isRecord(def) && valueFitsDefinition(def, params[changedKey])
    }) ?? null
  }
  if (!chosen) chosen = matched[0]

  const defs = isRecord(chosen.parameters) ? chosen.parameters : {}
  /** @type {Record<string, any>} */
  const reconciled = {}
  for (const [key, def] of Object.entries(defs)) {
    if (!isRecord(def)) continue
    if (key === 'sound') {
      const soundDomain = resolveSoundDomain([def])
      if (soundDomain.supported) {
        reconciled.sound = typeof params.sound === 'boolean' ? params.sound : (soundDomain.defaultValue ?? false)
      } else if (typeof soundDomain.fixed === 'boolean') {
        reconciled.sound = soundDomain.fixed
      }
      continue
    }
    if (def.supported === false) continue
    if (hasValue(params[key]) && valueFitsDefinition(def, params[key])) {
      reconciled[key] = params[key]
      continue
    }
    const fallback = resolveDefaultForDefinition(key, def)
    if (hasValue(fallback)) {
      reconciled[key] = fallback
    } else if (Array.isArray(def.options) && def.options.length > 0) {
      reconciled[key] = optionValueOf(def.options[0])
    }
  }
  return { variant: chosen, reconciledParams: reconciled }
}

/**
 * Clamp and snap a candidate duration to a projected duration domain.
 * @param {unknown} value
 * @param {{ min?: number | null, max?: number | null, step?: number, defaultValue?: number | null, allowAuto?: boolean, options?: number[] | null, declared?: boolean } | undefined} domain
 * @returns {number | undefined}
 */
export function normalizeProjectedDuration(value, domain) {
  if (!domain || domain.declared === false) return undefined
  const isUnset = value === undefined || value === null || value === ''
  if (Array.isArray(domain.options)) {
    if (domain.options.length === 0) return undefined
    if (isUnset) return domain.defaultValue ?? undefined
    const numeric = Number(value)
    if (domain.options.includes(numeric)) return numeric
    if (domain.allowAuto && numeric === -1) return -1
    return domain.defaultValue ?? undefined
  }
  const min = Number(domain.min)
  const max = Number(domain.max)
  if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) return undefined
  if (isUnset) return domain.defaultValue ?? min
  const step = Number(domain.step) > 0 ? Number(domain.step) : 1
  const numeric = Number(value)
  if (domain.allowAuto && numeric === -1) return -1
  if (!Number.isFinite(numeric)) return domain.defaultValue ?? min
  const clamped = numMin(max, numMax(min, numeric))
  if (checkParameterMember({ range: { min, max, step } }, clamped).status === 'member') return clamped
  const steps = (clamped - min) / step
  const snapped = min + numRound(steps) * step
  return numMin(max, numMax(min, snapped))
}

/**
 * Project a declared video duration definition + line constraint into a UI-ready domain.
 * Returns `{ declared: false, ... }` when neither model/op nor constraint declares duration.
 *
 * @param {Record<string, any> | undefined} durDef
 * @param {Record<string, any> | undefined} durConstraint
 */
export function computeDurationDomain(durDef, durConstraint) {
  const hasDurDef = isRecord(durDef) && (
    hasValue(durDef.defaultValue)
    || hasValue(durDef.default)
    || isRecord(durDef.range)
    || Number.isFinite(Number(durDef.min))
    || Number.isFinite(Number(durDef.max))
    || (Array.isArray(durDef.options) && durDef.options.length > 0)
    || durDef.allowAuto === true
  )
  const hasDurConstraint = isRecord(durConstraint) && (
    durConstraint.fixed !== undefined
    || Array.isArray(durConstraint.only)
    || durConstraint.min !== undefined
    || durConstraint.max !== undefined
    || durConstraint.supported === false
  )
  if (!hasDurDef && !hasDurConstraint) {
    return { declared: false, min: null, max: null, step: 1, defaultValue: undefined, allowAuto: false, options: [] }
  }
  if (durDef?.supported === false || durConstraint?.supported === false) {
    return { declared: false, min: null, max: null, step: 1, defaultValue: undefined, allowAuto: false, options: [] }
  }

  const def = isRecord(durDef) ? durDef : {}
  const constraint = isRecord(durConstraint) ? durConstraint : {}
  const modelMin = Number(def.range?.min ?? def.min)
  const modelMax = Number(def.range?.max ?? def.max)
  const constraintMin = Number(constraint.min)
  const constraintMax = Number(constraint.max)
  const hasModelMin = Number.isFinite(modelMin)
  const hasModelMax = Number.isFinite(modelMax)
  const hasConstraintMin = Number.isFinite(constraintMin)
  const hasConstraintMax = Number.isFinite(constraintMax)
  const minBound = hasModelMin && hasConstraintMin
    ? numMax(modelMin, constraintMin)
    : (hasConstraintMin ? constraintMin : (hasModelMin ? modelMin : NaN))
  const maxBound = hasModelMax && hasConstraintMax
    ? numMin(modelMax, constraintMax)
    : (hasConstraintMax ? constraintMax : (hasModelMax ? modelMax : NaN))
  const hasMinBound = Number.isFinite(minBound)
  const hasMaxBound = Number.isFinite(maxBound)

  const modelStep = Number(def.range?.step ?? def.step)
  const stepDur = Number.isFinite(modelStep) && modelStep > 0 ? modelStep : 1

  const rawOptions = Array.isArray(def.options)
    ? def.options.map((opt) => Number(optionValueOf(opt)))
    : []
  const positiveDeclaredOptions = [...new Set(
    rawOptions.filter((n) => Number.isFinite(n) && n > 0),
  )].sort((a, b) => a - b)

  const hasRangeStep = Boolean(
    isRecord(def.range) && Number.isFinite(Number(def.range.step)) && Number(def.range.step) > 0,
  )
  const hasDeclaredRange = Boolean(hasModelMin || hasModelMax || hasRangeStep)
  const hasPositiveOptions = positiveDeclaredOptions.length > 0
  const modelAllowsAuto = def.allowAuto === true || rawOptions.includes(-1)
  const isAutoOnlyWithoutRange = !hasDeclaredRange && !hasMinBound && !hasMaxBound
    && !hasPositiveOptions && (rawOptions.length > 0 || def.allowAuto === true)

  const fixedNum = constraint.fixed === undefined || constraint.fixed === null || constraint.fixed === ''
    ? NaN
    : Number(constraint.fixed)
  const hasFixed = Number.isFinite(fixedNum)
  const hasOnly = Array.isArray(constraint.only)
  const allowAuto = Boolean(
    modelAllowsAuto
    && (!hasFixed || fixedNum === -1)
    && (!hasOnly || constraint.only.some((a) => Number(a) === -1)),
  )

  const matchesRangeStep = (n) => {
    if (!hasModelMin || !(stepDur > 0)) return true
    return checkParameterMember({ range: { min: modelMin, step: stepDur } }, n).status === 'member'
  }
  const inModelRange = (n) => (
    hasDeclaredRange
    && (!hasModelMin || n >= modelMin)
    && (!hasModelMax || n <= modelMax)
    && matchesRangeStep(n)
  )
  const inModelOptions = (n) => hasPositiveOptions && positiveDeclaredOptions.includes(n)
  const isModelAdmitted = (n) => {
    if (!Number.isFinite(n)) return false
    if (n === -1) return modelAllowsAuto
    if (n <= 0) return false
    if (!hasDeclaredRange && !hasPositiveOptions) return !isAutoOnlyWithoutRange
    return inModelRange(n) || inModelOptions(n)
  }

  const hasOffLatticePositiveOption = hasDeclaredRange
    && positiveDeclaredOptions.some((n) => !inModelRange(n))
  const isDiscreteDuration = hasFixed
    || hasOnly
    || isAutoOnlyWithoutRange
    || (hasPositiveOptions && !hasDeclaredRange)
    || hasOffLatticePositiveOption

  const preferredDur = Number(def.defaultValue ?? def.default)
  const admittedPreferredDur = (
    Number.isFinite(preferredDur)
    && preferredDur > 0
    && isModelAdmitted(preferredDur)
    && (!hasConstraintMin || preferredDur >= constraintMin)
    && (!hasConstraintMax || preferredDur <= constraintMax)
  ) ? preferredDur : 0

  let rawCandidates = []
  if (isDiscreteDuration) {
    if (hasFixed) {
      rawCandidates = [fixedNum]
    } else if (hasOnly) {
      rawCandidates = constraint.only.map((opt) => Number(opt))
    } else if (hasOffLatticePositiveOption) {
      const enumMin = hasMinBound ? minBound : (hasMaxBound ? numMin(4, numMax(1, maxBound)) : 4)
      const enumMax = hasMaxBound
        ? maxBound
        : numMax(15, enumMin, admittedPreferredDur, ...positiveDeclaredOptions)
      const latticeStart = hasModelMin
        ? modelMin + numCeil((enumMin - modelMin - 1e-9) / stepDur) * stepDur
        : enumMin
      const rangeVals = []
      if (latticeStart <= enumMax + 1e-9) {
        const count = numMin(1000, numFloor((enumMax - latticeStart + 1e-9) / stepDur))
        for (let i = 0; i <= count; i += 1) {
          rangeVals.push(latticeStart + i * stepDur)
        }
      }
      rawCandidates = [...(allowAuto ? [-1] : []), ...rangeVals, ...positiveDeclaredOptions]
    } else if (hasPositiveOptions && !hasDeclaredRange) {
      rawCandidates = [...(allowAuto ? [-1] : []), ...positiveDeclaredOptions]
    } else if (isAutoOnlyWithoutRange && allowAuto) {
      rawCandidates = [-1]
    }
  }

  const durationOptions = isDiscreteDuration
    ? [...new Set(
        rawCandidates
          .filter((n) => isModelAdmitted(n))
          .filter((n) => (
            (!hasFixed || n === fixedNum)
            && (!hasOnly || constraint.only.some((a) => Number(a) === n))
            && (n === -1 || ((!hasConstraintMin || n >= constraintMin) && (!hasConstraintMax || n <= constraintMax)))
          )),
      )].sort((a, b) => a - b)
    : []

  const rawEffectiveMin = hasMinBound ? minBound : (hasMaxBound ? numMin(4, numMax(1, maxBound)) : 4)
  const rawEffectiveMax = hasMaxBound ? maxBound : numMax(15, rawEffectiveMin, admittedPreferredDur)
  const effectiveMin = !isDiscreteDuration && hasModelMin && stepDur > 0
    ? modelMin + numCeil((rawEffectiveMin - modelMin - 1e-9) / stepDur) * stepDur
    : rawEffectiveMin
  const effectiveMax = !isDiscreteDuration && hasModelMin && stepDur > 0
    ? modelMin + numFloor((rawEffectiveMax - modelMin + 1e-9) / stepDur) * stepDur
    : rawEffectiveMax
  const impossibleContinuousRange = !isDiscreteDuration && effectiveMin > effectiveMax
  const useDiscreteOutput = isDiscreteDuration || impossibleContinuousRange
  const effectiveDiscreteOptions = isDiscreteDuration
    ? durationOptions
    : (impossibleContinuousRange && allowAuto ? [-1] : [])

  const lastDiscreteIdx = effectiveDiscreteOptions.length - 1
  const minDur = useDiscreteOutput
    ? (effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[0] : null)
    : effectiveMin
  const maxDur = useDiscreteOutput
    ? (effectiveDiscreteOptions.length > 0 ? effectiveDiscreteOptions[lastDiscreteIdx] : null)
    : effectiveMax

  let defaultDuration
  if (useDiscreteOutput) {
    defaultDuration = effectiveDiscreteOptions.length > 0
      ? (effectiveDiscreteOptions.includes(preferredDur) ? preferredDur : effectiveDiscreteOptions[0])
      : null
  } else {
    const continuousDomain = { declared: true, min: effectiveMin, max: effectiveMax, step: stepDur, options: null, allowAuto }
    const candidate = (allowAuto && preferredDur === -1)
      ? -1
      : (Number.isFinite(preferredDur) && preferredDur > 0 ? preferredDur : effectiveMin)
    defaultDuration = normalizeProjectedDuration(candidate, continuousDomain)
  }

  return {
    declared: true,
    min: minDur,
    max: maxDur,
    step: stepDur,
    defaultValue: defaultDuration,
    allowAuto,
    options: useDiscreteOutput ? effectiveDiscreteOptions : null,
  }
}

/**
 * Project one enum domain preserving catalog order, canonical values, and readOnly state.
 * Never fabricates fallback values when the field is undeclared or disabled.
 *
 * @param {string} field
 * @param {Record<string, any> | undefined} def
 * @param {Record<string, any> | undefined} constraint
 */
function projectEnumDomain(field, def, constraint) {
  if (!isRecord(def) || def.supported === false || constraint?.supported === false) {
    return { options: [], defaultValue: undefined, readOnly: false, declared: false }
  }
  const rawList = Array.isArray(def.options) ? def.options : []
  if (rawList.length === 0) {
    return { options: [], defaultValue: undefined, readOnly: false, declared: false }
  }
  const fold = def.caseInsensitive === true
  const options = normalizeOptions(field, rawList)
    .map((opt) => {
      const value = String(opt.value)
      return { value, rawVal: value, label: opt.label }
    })
    .filter(({ value }) => (
      (constraint?.fixed === undefined || valuesEqual(value, String(constraint.fixed), fold))
      && (!Array.isArray(constraint?.only) || constraint.only.some((allowed) => valuesEqual(value, String(allowed), fold)))
    ))
  const preferredRaw = def.defaultValue ?? def.default
  const preferred = preferredRaw !== undefined && preferredRaw !== null ? String(preferredRaw) : ''
  const defaultValue = options.find((opt) => valuesEqual(opt.value, preferred, fold))?.value ?? options[0]?.value
  return {
    options,
    defaultValue,
    readOnly: options.length === 1,
    declared: options.length > 0,
  }
}

/**
 * Pure contract projection entry point for both image and video media surfaces.
 * Uses ZERO hardcoded ratio/resolution/sound fallbacks.
 *
 * @param {{
 *   kind: 'image' | 'video',
 *   model?: Record<string, any> | null,
 *   channel?: Record<string, any> | null,
 *   operationId?: string,
 *   currentParams?: Record<string, any>,
 * }} input
 */
export function projectMediaParameterDomains(input) {
  const kind = input?.kind === 'video' ? 'video' : 'image'
  const rawModel = isRecord(input?.model?.raw) ? input.model.raw : (isRecord(input?.model) ? input.model : {})
  const channel = isRecord(input?.channel) ? input.channel : {}
  const constraints = isRecord(channel.constraints?.parameters) ? channel.constraints.parameters : {}

  if (kind === 'image') {
    const effectiveOps = Array.isArray(channel.effectiveOperations) && channel.effectiveOperations.length > 0
      ? channel.effectiveOperations.filter((op) => isRecord(op) && op.listed !== false && (!op.output?.type || op.output.type === 'image'))
      : []
    if (effectiveOps.length > 0) {
      const requestedOp = input?.operationId
        ? effectiveOps.find((op) => op.id === input.operationId || canonicalizeOpId(op.id) === canonicalizeOpId(input.operationId))
        : undefined
      const activeOp = requestedOp ?? effectiveOps[0]
      const opParams = isRecord(activeOp?.parameters) ? activeOp.parameters : {}
      /** @type {Record<string, any>} */
      const out = {
        isGrouped: true,
        operations: [...new Set(effectiveOps.map((op) => op.id).filter((id) => typeof id === 'string' && id))],
        operationId: activeOp?.id,
      }
      for (const field of IMAGE_CORE_FIELDS) {
        out[field] = projectEnumDomain(field, opParams[field], constraints[field])
      }
      return out
    }
    const modelOps = Array.isArray(rawModel.operations) ? rawModel.operations : []
    const modelDeclaresAnyOpParams = modelOps.some((op) => isRecord(op?.parameters))
    const activeOp = input?.operationId
      ? modelOps.find((op) => op?.id === input.operationId || canonicalizeOpId(op?.id) === canonicalizeOpId(input.operationId))
      : undefined
    const mergedParams = mergeOperationParameters(
      rawModel.parameters,
      activeOp?.parameters,
      {
        operationId: input?.operationId,
        modelDeclaresAnyOpParams,
      },
    )
    /** @type {Record<string, any>} */
    const out = {}
    for (const field of IMAGE_CORE_FIELDS) {
      out[field] = projectEnumDomain(field, mergedParams[field], constraints[field])
    }
    return out
  }

  // Video projection: grouped `effectiveOperations` take precedence over legacy model schema.
  const effectiveOps = Array.isArray(channel.effectiveOperations) && channel.effectiveOperations.length > 0
    ? channel.effectiveOperations.filter((op) => isRecord(op) && op.listed !== false && (!op.output?.type || op.output.type === 'video'))
    : []
  const isGrouped = effectiveOps.length > 0

  if (isGrouped) {
    const operationIds = [...new Set(effectiveOps.map((op) => op.id).filter((id) => typeof id === 'string' && id))]
    const requestedOp = input?.operationId && matchingVideoVariants(effectiveOps, input.operationId).length > 0
      ? input.operationId
      : (channel.defaultOperationId && operationIds.includes(channel.defaultOperationId) ? channel.defaultOperationId : operationIds[0])
    const choiceSchema = mergeEffectiveVideoVariants(effectiveOps, requestedOp)
    const { variant } = matchEffectiveVideoVariant(effectiveOps, requestedOp, input?.currentParams)
    return {
      isGrouped: true,
      operations: operationIds,
      operationId: requestedOp,
      effectiveVariant: variant,
      aspectRatio: projectEnumDomain('aspectRatio', choiceSchema.aspectRatio, undefined),
      resolution: projectEnumDomain('resolution', choiceSchema.resolution, undefined),
      outputFormat: projectEnumDomain('outputFormat', choiceSchema.outputFormat, undefined),
      sound: choiceSchema.sound ? resolveSoundDomain([choiceSchema.sound]) : { supported: false },
      duration: computeDurationDomain(choiceSchema.duration, undefined),
    }
  }

  const rawOps = Array.isArray(rawModel.operations) ? rawModel.operations : []
  const allowedOpIds = Array.isArray(channel.constraints?.operations) ? channel.constraints.operations : null
  const modelOps = rawOps.filter((op) => {
    if (!isRecord(op) || op.listed === false) return false
    if (op.output?.type && op.output.type !== 'video') return false
    if (allowedOpIds && !allowedOpIds.includes(op.id)) return false
    return true
  })
  const operationIds = [...new Set(modelOps.map((op) => canonicalizeOpId(op.id) || op.id).filter(Boolean))]
  const activeOp = input?.operationId
    ? modelOps.find((op) => op.id === input.operationId || canonicalizeOpId(op.id) === canonicalizeOpId(input.operationId))
    : modelOps[0]
  const mergedParams = mergeOperationParameters(
    rawModel.parameters,
    activeOp?.parameters,
    { operationId: activeOp?.id ?? input?.operationId },
  )
  const soundDef = mergedParams.sound
  const soundConstraint = constraints.sound
  const soundDomain = (() => {
    if (soundConstraint?.supported === false) return { supported: false }
    if (typeof soundConstraint?.fixed === 'boolean') {
      return { supported: false, fixed: soundConstraint.fixed, defaultValue: soundConstraint.fixed }
    }
    if (Array.isArray(soundConstraint?.only)) {
      const hasT = soundConstraint.only.includes(true)
      const hasF = soundConstraint.only.includes(false)
      if (hasT && hasF) return resolveSoundDomain([soundDef])
      if (hasT) return { supported: false, fixed: true, defaultValue: true }
      if (hasF) return { supported: false, fixed: false, defaultValue: false }
      return { supported: false }
    }
    return isRecord(soundDef) ? resolveSoundDomain([soundDef]) : { supported: false }
  })()

  return {
    isGrouped: false,
    operations: operationIds,
    operationId: activeOp?.id ?? input?.operationId,
    effectiveVariant: null,
    aspectRatio: projectEnumDomain('aspectRatio', mergedParams.aspectRatio, constraints.aspectRatio),
    resolution: projectEnumDomain('resolution', mergedParams.resolution, constraints.resolution),
    outputFormat: projectEnumDomain('outputFormat', mergedParams.outputFormat, constraints.outputFormat),
    sound: soundDomain,
    duration: computeDurationDomain(mergedParams.duration, constraints.duration),
  }
}
