import { PARAMETER_NAME_MAP } from './gateway-parameters.js'
import {
  array,
  canonicalDocumentSlot,
  normalizeInputType,
  object,
  resolveCanonicalInputDescriptor,
  text,
} from './gateway-inputs.js'

export const OPENAI_VIDEO_OPERATIONS = new Set([
  'text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref', 'digital_human', 'video_upscale',
])
export const NATIVE_VIDEO_OPERATIONS = new Set([
  'text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref',
  'end_frame', 'video_edit', 'video_extend',
  'document_to_video', 'webpage_to_video',
])
export const OPENAI_VIDEO_PARAMETERS = new Set([
  'duration', 'aspectRatio', 'resolution', 'outputFormat',
  'resolutionLimit', 'fps', 'bitrateLevel', 'bitrate', 'scene', 'enhanceStyle',
])
export const NATIVE_VIDEO_PARAMETERS = new Set([...OPENAI_VIDEO_PARAMETERS, 'sound'])

const INHERITED_MEDIA_LIMIT_NUMERIC_KEYS = [
  'maxSizeMb',
  'minDurationSec',
  'maxDurationSec',
  'totalMinDurationSec',
  'totalMaxDurationSec',
  'combinedOutputMaxDurationSec',
]
const INHERITED_MEDIA_LIMIT_BOOLEAN_KEYS = ['maxSizeExclusive', 'totalMinExclusive', 'totalMaxExclusive']

/**
 * Determine whether the upstream transport for `protocol` and `operation.id`
 * can consume the given local input slot.
 *
 * @param {{ id: string }} operation
 * @param {string} protocol
 * @param {{ type?: string, slot?: string, role?: string, max?: unknown }} input
 * @returns {boolean}
 */
export function transportConsumesSlot(operation, protocol, input) {
  if (input.type === 'text') return input.slot === 'prompt'
  const { id } = operation
  if (input.type === 'image') {
    if (input.role === 'first_frame') return input.max === 1 && (id === 'first_frame' || id === 'first_last_frame')
    if (input.role === 'last_frame') return input.max === 1 && (id === 'first_last_frame' || (protocol === 'video_generations' && id === 'end_frame'))
    return input.role === 'reference' && (id === 'video_multi_ref'
      || (protocol === 'openai_video' && id === 'digital_human' && input.max === 1)
      || (protocol === 'video_generations' && (id === 'video_edit' || id === 'video_extend')))
  }
  if (input.type === 'video') {
    if (input.role === 'reference') {
      return id === 'video_multi_ref' || (protocol === 'video_generations' && id === 'video_edit')
    }
    return (protocol === 'video_generations' && input.role === 'source' && (id === 'video_edit' || id === 'video_extend'))
      || (protocol === 'openai_video' && input.role === 'source' && id === 'video_upscale' && input.max === 1)
  }
  if (input.type === 'audio') {
    return input.role === 'reference' && (id === 'video_multi_ref'
      || (protocol === 'openai_video' && id === 'digital_human' && input.max === 1)
      || (protocol === 'video_generations' && (id === 'video_edit' || id === 'video_extend')))
  }
  if (protocol !== 'video_generations') return false
  if (input.type === 'document') return (id === 'document_to_video' && (input.role === 'document' || input.slot === 'file_url'))
    || (id === 'webpage_to_video' && (input.role === 'webpage' || input.slot === 'link_url'))
  return false
}

/**
 * Fill missing upload caps and output formats on a group variant from the
 * model-level contract operation without loosening cardinality, roles, or
 * parameters that the variant owns.
 *
 * @param {Record<string, unknown>} rawVariant
 * @param {unknown} contractOperations
 * @returns {Record<string, unknown>}
 */
export function inheritVariantMediaLimits(rawVariant, contractOperations) {
  const variantId = text(rawVariant.id)
  const contractOp = array(contractOperations).find((op) => op && typeof op === 'object' && text(op.id) === variantId)
  if (!contractOp || typeof contractOp !== 'object') return rawVariant

  const contractOutput = object(contractOp.output)
  const variantOutput = object(rawVariant.output)
  const output = array(variantOutput.formats).length === 0 && array(contractOutput.formats).length > 0
    ? { ...variantOutput, formats: [...contractOutput.formats] }
    : rawVariant.output

  const contractInputs = array(contractOp.inputs).filter((entry) => entry && typeof entry === 'object')
  const inputs = array(rawVariant.inputs).map((entry) => {
    if (!entry || typeof entry !== 'object') return entry
    const rawInput = /** @type {Record<string, unknown>} */ (entry)
    const { slot, role, type } = resolveCanonicalInputDescriptor(
      text(rawInput.slot), text(rawInput.type), rawInput.role, rawInput.source,
    )
    const matched = (slot ? contractInputs.find((candidate) =>
      canonicalDocumentSlot(text(candidate.slot), text(candidate.type)) === slot) : undefined)
      ?? contractInputs.find((candidate) => {
        const desc = resolveCanonicalInputDescriptor(
          text(candidate.slot), text(candidate.type), candidate.role, candidate.source,
        )
        return desc.role === role && desc.type === type
      })
    if (!matched) return rawInput
    /** @type {Record<string, unknown>} */
    const enriched = { ...rawInput }
    if (array(rawInput.allowedMimes).length === 0 && array(matched.allowedMimes).length > 0) {
      enriched.allowedMimes = [...matched.allowedMimes]
    }
    for (const key of INHERITED_MEDIA_LIMIT_NUMERIC_KEYS) {
      if (enriched[key] === undefined && typeof matched[key] === 'number') enriched[key] = matched[key]
    }
    for (const key of INHERITED_MEDIA_LIMIT_BOOLEAN_KEYS) {
      if (enriched[key] === undefined && typeof matched[key] === 'boolean') enriched[key] = matched[key]
    }
    return enriched
  })

  return {
    ...rawVariant,
    output,
    inputs,
  }
}

/**
 * Project per-group validated effective video operation variants for a gateway model.
 * A view and its guard consume the same complete operation variants.
 *
 * @param {Record<string, unknown>} groups
 * @param {object} profiles
 * @param {Record<string, unknown>} contract
 * @param {(op: Record<string, unknown>, localModel: null, profiles: object, family: string, opts: object) => { operation?: Record<string, unknown> } | null} toLocalOperation
 */
export function effectiveVideoOperations(groups, profiles, contract, toLocalOperation) {
  return Object.fromEntries(Object.entries(groups).map(([wireGroup, variants]) => [
    wireGroup,
    array(variants).flatMap((raw) => {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.inputs) || !text(raw.modeKind)) return []
      const protocol = Object.hasOwn(raw, 'gateway_protocol')
        ? text(raw.gateway_protocol) : text(contract.gateway_protocol)
      const supportedOperations = protocol === 'openai_video' ? OPENAI_VIDEO_OPERATIONS
        : protocol === 'video_generations' ? NATIVE_VIDEO_OPERATIONS : null
      const supportedParameters = protocol === 'openai_video' ? OPENAI_VIDEO_PARAMETERS : NATIVE_VIDEO_PARAMETERS
      if (!supportedOperations?.has(raw.id) || raw.output?.type !== 'video') return []
      if (raw.inputGroups !== undefined && raw.inputGroups !== null && !Array.isArray(raw.inputGroups)) return []
      if (raw.inputs.some((input) => {
        if (!input || typeof input !== 'object') return true
        if (input.type === 'text') return false
        const isRequiredScalarDoc = normalizeInputType(text(input.type)) === 'document'
          && input.required === true
          && input.min === undefined
          && input.max === undefined
        if (isRequiredScalarDoc) return false
        return !Number.isSafeInteger(input.min) || !Number.isSafeInteger(input.max) || input.min < 0 || input.min > input.max
      })) return []
      const parameters = array(raw.parameters).filter((parameter) =>
        supportedParameters.has(PARAMETER_NAME_MAP[parameter?.name] ?? parameter?.name)
        && ['enum', 'integer', 'number', 'boolean', 'string'].includes(parameter?.type)
        && (parameter?.type !== 'enum' || parameter?.fixed !== undefined || array(parameter?.enum).length > 0))
      if (array(raw.parameters).some((parameter) => parameter?.required === true && !parameters.includes(parameter))) return []
      const enriched = inheritVariantMediaLimits(raw, contract.operations)
      const mapped = toLocalOperation({ ...enriched, parameters }, null, profiles, 'video', {
        effective: true, gatewayProtocol: protocol,
      })?.operation
      if (!mapped?.listed || mapped.inputs.length !== raw.inputs.length
        || mapped.inputs.some((input) => !transportConsumesSlot(mapped, protocol, input))) return []
      return [mapped]
    }),
  ]))
}
