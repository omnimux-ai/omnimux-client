/**
 * Gateway Contract v2 → local runtime contract adapter.
 *
 * The gateway's contract is the capability authority for models it sells. This
 * module only translates that data into the local ContractIndex model shape so
 * the existing catalog projection and SubmitGuard can consume it. It never
 * writes a local model contract and never invents a value the gateway did not
 * establish.
 */

import { isValidBrandId, sanitizeBrandIconPath } from './brand-contract.js'
import { mapLegacyOperation } from './contract/legacy-operation-map.js'
import { approvedOperationLabel, approvedVideoModeLabels } from './contract/operation-label.js'
import { executionProfileFromContract, isExecutionProfileComplete, mergeExecutionProfiles } from './execution-profile.js'

export const GATEWAY_CONTRACT_SCHEMA_VERSION = '2.0'

const OPENAI_VIDEO_OPERATIONS = new Set([
  'text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref', 'digital_human',
])
const NATIVE_VIDEO_OPERATIONS = new Set([
  'text_to_video', 'first_frame', 'first_last_frame', 'video_multi_ref',
  'end_frame', 'video_edit', 'video_extend',
  'document_to_video', 'webpage_to_video',
])
const OPENAI_VIDEO_PARAMETERS = new Set(['duration', 'aspectRatio', 'resolution', 'outputFormat'])
const NATIVE_VIDEO_PARAMETERS = new Set([...OPENAI_VIDEO_PARAMETERS, 'sound'])

/** Gateway operation ids that have a local historical name on some models. */
const GATEWAY_OPERATION_ALIASES = Object.freeze({
  image_to_image: ['multi_reference'],
  image_to_video: ['first_frame'],
  reference_to_video: ['video_multi_ref'],
  first_last_frame_to_video: ['first_last_frame'],
})

/** Gateway parameter names → local logical request/UI names. */
const PARAMETER_NAME_MAP = Object.freeze({
  aspect_ratio: 'aspectRatio',
  generate_audio: 'sound',
  output_format: 'outputFormat',
})

/** Format extensions that local contract slots express as MIME types. */
const MIME_BY_FORMAT = Object.freeze({
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  heif: 'image/heif',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  quicktime: 'video/quicktime',
  webm: 'video/webm',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  opus: 'audio/opus',
  spx: 'audio/speex',
  amr: 'audio/amr',
  aac: 'audio/aac',
  pdf: 'application/pdf',
})

const GROUP_BY_FAMILY = Object.freeze({
  llm: 'text',
  image: 'image',
  video: 'video',
  audio: 'audio',
})

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** @param {unknown} value */
function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
}

/** @param {unknown} value */
function array(value) {
  return Array.isArray(value) ? value : []
}

/** @param {string} id */
function humanizeId(id) {
  const parts = id.split(/[-_]/).filter(Boolean)
  let out = ''
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]
    const previous = parts[index - 1]
    const versionSegment = index > 0 && /^\d+$/.test(part) && /^\d+$/.test(previous)
    const label = part.charAt(0).toUpperCase() + part.slice(1)
    out += versionSegment ? `.${part}` : `${out ? ' ' : ''}${label}`
  }
  return out
}

/** Infer a display family when the gateway model has no local contract. */
function familyFor(id, contract, brandId = '') {
  const prefix = String(id).toLowerCase()
  if (brandId) {
    // Preserve product sub-families only under their owning canonical vendor so
    // an unrelated id prefix (e.g. `gpt-acme-vision` with `brand_id: acme-labs`)
    // never hijacks a gateway-declared brand into another vendor's family.
    if (brandId === 'bytedance') {
      if (prefix.startsWith('seedance')) return 'seedance'
      if (prefix.startsWith('seedream')) return 'seedream'
    }
    if (brandId === 'alibaba') {
      if (prefix.startsWith('wan') || prefix.startsWith('happywan')) return 'wan'
      if (prefix.startsWith('happyhorse')) return 'happyhorse'
    }
    return brandId
  }
  if (prefix.startsWith('gemini') || prefix.startsWith('nano-banana') || prefix.startsWith('imagen')) return 'google'
  if (prefix.startsWith('gpt') || prefix.startsWith('dall-e') || prefix.startsWith('openai')) return 'openai'
  if (prefix.startsWith('claude')) return 'anthropic'
  if (prefix.startsWith('deepseek')) return 'deepseek'
  if (prefix.startsWith('grok')) return 'grok'
  if (prefix.startsWith('kimi')) return 'kimi'
  if (prefix.startsWith('glm')) return 'zhipu'
  if (prefix.startsWith('suno')) return 'suno'
  if (prefix.startsWith('seedance')) return 'seedance'
  if (prefix.startsWith('seedream')) return 'seedream'
  if (prefix.startsWith('wan') || prefix.startsWith('happywan')) return 'wan'
  if (prefix.startsWith('minimax') || prefix.startsWith('hailuo')) return 'minimax'
  if (prefix.startsWith('muse')) return 'muse'
  if (prefix.startsWith('indextts') || prefix.startsWith('index-tts')) return 'indextts'
  return text(contract.family) || 'unknown'
}

/** @param {unknown} family */
function groupForFamily(family) {
  const key = text(family)
  return Object.hasOwn(GROUP_BY_FAMILY, key) ? GROUP_BY_FAMILY[key] : null
}

/** @param {string} format */
function toMime(format) {
  const token = text(format).toLowerCase()
  return token.includes('/') ? token : (MIME_BY_FORMAT[token] ?? token)
}

/** @param {unknown} value */
function stringList(value) {
  return array(value).map(text).filter(Boolean)
}

function formatOptionLabel(name, value) {
  if (name === 'aspectRatio') {
    return value === 'adaptive' || value === 'auto' ? '自适应' : String(value)
  }
  if (name === 'duration') {
    if (value === -1 || value === '-1' || value === 'auto') return '自动'
    const raw = String(value).trim()
    return /s$/i.test(raw) ? raw : `${raw}s`
  }
  if (typeof value === 'boolean') return value ? '开启' : '关闭'
  return String(value)
}

/** Default numeric enum/range parameters to their positive minimum when undeclared (never guess seed). */
function numericMinDefault(name, values) {
  if (name === 'seed') return undefined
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
    if (name === 'resolution') {
      if (/^\d+(?:\.\d+)?k$/i.test(value)) return value.toUpperCase()
      if (/^\d+p$/i.test(value)) return value.toLowerCase()
      return value
    }
    if (name === 'size' && /^\d+(?:\.\d+)?k$/i.test(value)) return value.toUpperCase()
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
    else if (name !== 'seed' && normalizedValues.every((value) => typeof value === 'number' && Number.isFinite(value))) {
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
      else if (name !== 'seed') {
        const minDefault = numericMinDefault(name, parameter.enum)
        if (minDefault !== undefined) definition.defaultValue = minDefault
      }
    } else if (Object.keys(range).length > 0) {
      definition.range = range
      if (name !== 'seed' && typeof range.min === 'number' && Number.isFinite(range.min)) {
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
function resolutionFromOutputSizes(sizes, preferredDefault) {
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
        || name === 'size' || name === 'version' || name === 'complexity' || name === 'background') {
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
      } else if (name === 'sound') {
        schema.sound = { supported: true, defaultValue: definition.defaultValue === true }
      } else if (name === 'seed') {
        schema.seed = { type: 'integer', ...(definition.range ? { range: definition.range } : {}) }
      }
    }
  }
  return Object.keys(schema).length > 0 ? schema : undefined
}

/** @param {unknown} type */
function normalizeInputType(type) {
  if (type === 'pdf' || type === 'url' || type === 'file') return 'document'
  return type
}

/**
 * Resolve canonical slot/type/role/source for one gateway input.
 *
 * Gateway contracts publish `wan-3.0` node-field inputs with `{ slot: "file", type: "file" }`
 * or `{ slot: "url", type: "url" }`; canonicalize them to the client/profile slot contract
 * (`file_url` / `link_url` with `node_field` source) while leaving LLM `pdf` slots intact.
 *
 * @param {string} rawSlot
 * @param {string} rawType
 * @param {unknown} [rawRole]
 * @param {unknown} [rawSource]
 * @returns {{ slot: string, type: string, role: string, source: string }}
 */
function canonicalDocumentSlot(rawSlot, rawType) {
  if (normalizeInputType(rawType) !== 'document') return rawSlot
  if (rawType === 'file' || rawSlot === 'file' || rawSlot === 'file_url') return 'file_url'
  if (rawType === 'url' || rawSlot === 'url' || rawSlot === 'link_url') return 'link_url'
  return rawSlot
}

function resolveCanonicalInputDescriptor(rawSlot, rawType, rawRole, rawSource, operationId = '') {
  const type = normalizeInputType(rawType)
  const slot = canonicalDocumentSlot(rawSlot, rawType)
  const defaultRole = slot === 'file_url'
    ? 'document'
    : slot === 'link_url'
      ? 'webpage'
      : slot === 'prompt'
        ? 'prompt'
        : (type === 'audio' && operationId === 'speech_to_text')
          ? 'source'
          : 'reference'
  const defaultSource = slot === 'file_url' || slot === 'link_url' || slot === 'prompt'
    ? 'node_field'
    : 'upstream_edge'
  return {
    slot,
    type,
    role: text(rawRole) || defaultRole,
    source: text(rawSource) || defaultSource,
  }
}

/**
 * Translate gateway `inputGroups` (`minTotal` -> `min`) and validate every
 * referenced slot against the converted non-text inputs.
 *
 * @param {unknown} rawInputGroups
 * @param {Array<Record<string, unknown>>} mappedInputs
 * @returns {{ ok: boolean, inputGroups?: Array<{ slots: string[], min: number, hint?: string }> }}
 */
function parseGatewayInputGroups(rawInputGroups, mappedInputs) {
  if (rawInputGroups === undefined || rawInputGroups === null) {
    return { ok: true, inputGroups: undefined }
  }
  if (!Array.isArray(rawInputGroups)) return { ok: false }
  const knownMediaSlots = new Set(
    mappedInputs.filter((input) => input?.type !== 'text' && typeof input?.slot === 'string' && input.slot).map((input) => input.slot),
  )
  const knownDocSlots = new Set(
    mappedInputs.filter((input) => input?.type === 'document' && typeof input?.slot === 'string' && input.slot).map((input) => input.slot),
  )
  /** @type {Array<{ slots: string[], min: number, hint?: string }>} */
  const parsed = []
  for (const entry of rawInputGroups) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { ok: false }
    if (!Array.isArray(entry.slots) || entry.slots.length === 0) return { ok: false }
    const min = Object.hasOwn(entry, 'minTotal') ? entry.minTotal : entry.min
    if (typeof min !== 'number' || !Number.isSafeInteger(min) || min < 1) return { ok: false }
    /** @type {string[]} */
    const slots = []
    const seen = new Set()
    for (const rawName of entry.slots) {
      const rawSlotName = text(rawName)
      const canonicalDocName = rawSlotName === 'file' ? 'file_url' : rawSlotName === 'url' ? 'link_url' : ''
      const slotName = knownMediaSlots.has(rawSlotName)
        ? rawSlotName
        : (canonicalDocName && knownDocSlots.has(canonicalDocName) ? canonicalDocName : '')
      if (!slotName || seen.has(slotName) || !knownMediaSlots.has(slotName)) return { ok: false }
      seen.add(slotName)
      slots.push(slotName)
    }
    /** @type {{ slots: string[], min: number, hint?: string }} */
    const group = { slots, min }
    if (typeof entry.hint === 'string' && entry.hint.trim()) group.hint = entry.hint.trim()
    parsed.push(group)
  }
  return { ok: true, inputGroups: parsed.length > 0 ? parsed : undefined }
}

/**
 * Modalities accepted by one operation set, in the legacy inputCapability
 * shape. This is only a display/fallback summary; operation inputs remain the
 * per-slot authority.
 *
 * @param {Array<Record<string, unknown>>} operations
 * @returns {{ modalities: string[] }}
 */
function inputCapabilityFor(operations) {
  const modalities = []
  for (const operation of operations) {
    for (const input of array(operation.inputs)) {
      const type = normalizeInputType(text(input.type))
      if (!modalities.includes(type)) modalities.push(type)
    }
  }
  return { modalities: modalities.length > 0 ? modalities : ['text'] }
}

/**
 * Convert one gateway input slot to a local InputSlotDto.
 *
 * @param {Record<string, unknown>} input
 * @param {{ operationId?: string }} [options]
 * @returns {Record<string, unknown> | null}
 */
export function localInputSlot(input, options = {}) {
  const descriptor = resolveCanonicalInputDescriptor(
    text(input.slot), text(input.type), input.role, input.source, options.operationId,
  )
  const { slot, type, role, source } = descriptor
  if (!slot || !['text', 'image', 'video', 'audio', 'document'].includes(type)) return null
  const required = input.required === true
  const declaredMin = typeof input.min === 'number' && Number.isSafeInteger(input.min) ? input.min : 0
  const min = Math.max(required ? 1 : 0, declaredMin)
  const max = input.max === null || input.max === undefined
    ? (required ? min : null)
    : input.max
  const out = {
    slot,
    type,
    role,
    source,
    min,
    max,
    ...(type === 'image' && role === 'reference' && input.firstItemRole === 'first_frame'
      ? { firstItemRole: input.firstItemRole }
      : {}),
    // Gateway v2 inputs declare cardinality/MIME but not the local editor's
    // value-source/composition hints. Infer the safe local defaults so the
    // canvas does not treat a declared slot as missing.
    valueSources: source === 'upstream_edge'
      ? ['upstream_output']
      : ['local_field', 'upstream_output'],
    ...(slot === 'prompt'
      ? { composition: { kind: 'content_with_instruction', localRole: 'instruction' } }
      : {}),
  }
  const mimes = stringList(input.allowedMimes).map(toMime).filter(Boolean)
  if (mimes.length > 0) out.allowedMimes = mimes
  for (const key of ['maxSizeMb', 'minDurationSec', 'maxDurationSec', 'totalMinDurationSec',
    'totalMaxDurationSec', 'combinedOutputMaxDurationSec']) {
    if (typeof input[key] === 'number') out[key] = input[key]
  }
  for (const key of ['maxSizeExclusive', 'totalMinExclusive', 'totalMaxExclusive']) {
    if (typeof input[key] === 'boolean') out[key] = input[key]
  }
  return out
}

/**
 * Find a local adapter profile that can execute one gateway operation.
 *
 * @param {object} profiles
 * @param {string} operationId
 * @param {string} outputType
 * @param {string} family
 * @returns {{ id: string, seam: string } | null}
 */
function findAdapterProfile(profiles, operationId, outputType, family) {
  const rows = array(profiles?.profiles).filter((profile) => profile && typeof profile === 'object')
  const candidates = rows.filter((profile) =>
    profile.status === 'live'
    && array(profile.operations).includes(operationId)
    && array(profile.outputTypes).includes(outputType))
  if (candidates.length === 0) return null
  const preferred = candidates.find((profile) =>
    (family === 'llm' && profile.id === 'textComplete')
    || (family === 'image' && profile.id === 'imageGenerate')
    || (family === 'video' && profile.id === 'videoGenerate')
    || (family === 'audio' && (profile.id === 'audioGenerate' || profile.id === 'speechToText')))
  const chosen = preferred ?? candidates[0]
  return { id: text(chosen.id), seam: text(chosen.seam) || text(chosen.id) }
}

/** @param {object} localModel @param {string} operationId */
function findLocalOperation(localModel, operationId) {
  const operations = array(localModel?.operations)
  const exact = operations.find((operation) => operation?.id === operationId)
  if (exact) return exact
  const aliases = GATEWAY_OPERATION_ALIASES[operationId] ?? []
  return operations.find((operation) => aliases.includes(operation?.id)) ?? null
}

/**
 * Find the local slot that corresponds to a gateway slot. It is used only to
 * retain a local conservative upload cap when the gateway did not publish one;
 * gateway-declared limits always win.
 *
 * @param {object | null} localOperation
 * @param {Record<string, unknown>} gatewayInput
 * @param {object | null} [localModel]
 */
function findLocalInputTemplate(localOperation, gatewayInput, localModel) {
  const inputs = [
    ...array(localOperation?.inputs),
    ...array(localModel?.operations).flatMap((operation) => array(operation.inputs)),
  ]
  const slot = text(gatewayInput.slot)
  const role = text(gatewayInput.role) || (slot === 'prompt' ? 'prompt' : 'reference')
  const type = normalizeInputType(text(gatewayInput.type))
  return inputs.find((input) => input?.slot === slot)
    ?? inputs.find((input) => input?.role === role && normalizeInputType(input?.type) === type)
    ?? null
}

/**
 * Resolve a gateway input to the matching local *audio* adapter slot.
 *
 * Audio adapters own their single input slot's name/role (e.g. the voice-clone
 * slot is `voice_sample`/`audio_track`, not the gateway's generic
 * `reference_audio`/`reference`). Match by slot, then role+type, then the sole
 * slot of the same media type, so the local execution contract wins.
 *
 * @param {object | null} localOperation
 * @param {Record<string, unknown>} gatewayInput
 */
function findLocalAudioInput(localOperation, gatewayInput) {
  const inputs = array(localOperation?.inputs)
  if (inputs.length === 0) return null
  const slot = text(gatewayInput.slot)
  const role = text(gatewayInput.role) || (slot === 'prompt' ? 'prompt' : 'reference')
  const type = normalizeInputType(text(gatewayInput.type))
  const sameType = inputs.filter((input) => normalizeInputType(input?.type) === type)
  return inputs.find((input) => input?.slot === slot)
    ?? inputs.find((input) => input?.role === role && normalizeInputType(input?.type) === type)
    ?? (sameType.length === 1 ? sameType[0] : null)
    ?? null
}

/**
 * Convert one gateway operation into the local operation shape.
 *
 * @param {Record<string, unknown>} gatewayOperation
 * @param {object | null} localModel
 * @param {object} profiles
 * @param {string} family
 * @param {{ effective?: boolean, gatewayProtocol?: string }} [options]
 * @returns {{ operation: Record<string, unknown>, adapterSupported: boolean } | null}
 */
function toLocalOperation(gatewayOperation, localModel, profiles, family, options = {}) {
  const gatewayId = text(gatewayOperation.id)
  if (!gatewayId) return null
  const localOp = findLocalOperation(localModel, gatewayId)
  const operationId = text(localOp?.id) || mapLegacyOperation(gatewayId) || gatewayId
  const output = object(gatewayOperation.output)
  const outputType = text(output.type)
  if (!['text', 'image', 'video', 'audio'].includes(outputType)) return null

  const localProfile = localOp?.implementation && typeof localOp.implementation === 'object'
    ? { id: text(localOp.implementation.profileId), seam: text(localOp.implementation.seam) }
    : null
  // A local YAML `profileId` is only a pointer; the profile registry remains
  // the execution authority. Never let a stale/missing profile claim support.
  const declaredProfile = localProfile?.id
    ? array(profiles?.profiles).find((candidate) =>
      candidate && candidate.id === localProfile.id && candidate.status === 'live'
      && array(candidate.operations).includes(operationId)
      && array(candidate.outputTypes).includes(outputType))
    : undefined
  const profile = declaredProfile
    ? { id: text(declaredProfile.id), seam: text(declaredProfile.seam) || text(declaredProfile.id) }
    : findAdapterProfile(profiles, operationId, outputType, family)
  const executable = gatewayOperation.executable === true
  const adapterSupported = Boolean(profile?.id)
  const inputs = array(gatewayOperation.inputs)
    .map((rawInput) => {
      const gatewayInput = object(rawInput)
      const mapped = localInputSlot(gatewayInput, { operationId })
      if (!mapped) return null
      const localInput = family === 'audio' && localOp
        ? findLocalAudioInput(localOp, gatewayInput)
        : findLocalInputTemplate(localOp, gatewayInput, localModel)
      if (localInput) {
        // Audio adapters own their slot contract (slot/role/cardinality): the
        // gateway's generic reference input is not interchangeable with the
        // local voice-clone slot, or the submit guard rejects a real request.
        if (family === 'audio' && localOp) {
          return { ...structuredClone(localInput), type: mapped.type }
        }
        // The local adapter may be stricter than the gateway (for example a
        // conservative 20 MB upload cap). Never use it to widen a gateway limit.
        if ((gatewayInput.max === undefined || gatewayInput.max === null) && localInput.max !== undefined) {
          mapped.max = localInput.max
        }
        if (mapped.maxSizeMb === undefined && localInput.maxSizeMb !== undefined) {
          mapped.maxSizeMb = localInput.maxSizeMb
        }
        // Audio adapters historically have a single prompt slot; do not inherit
        // the gateway's generic local/upstream composition envelope unless the
        // local audio operation declares it.
        if (family === 'audio' && !('valueSources' in localInput)) delete mapped.valueSources
        if (family === 'audio' && !('composition' in localInput)) delete mapped.composition
      }
      return mapped
    })
    .filter(Boolean)
  const parameters = localParameterDefinitions(gatewayOperation.parameters, options.effective === true)
  let resolutionDerivedFromOutputSizes = false
  if (!options.effective && !parameters.resolution) {
    const resolution = resolutionFromOutputSizes(output.sizes, parameters.size?.defaultValue)
    if (resolution) {
      parameters.resolution = resolution
      resolutionDerivedFromOutputSizes = true
    }
  }
  const localModelParameters = localModel?.parameters && typeof localModel.parameters === 'object'
    ? structuredClone(localModel.parameters)
    : undefined
  // Video parameters come solely from remote gateway contracts. Audio retains
  // temporary local merge only for models whose gateway contract still omits parameters.
  const effectiveParameters = localModelParameters && family === 'audio'
    ? { ...parameters, ...localModelParameters }
    : parameters

  const parsedInputGroups = parseGatewayInputGroups(gatewayOperation.inputGroups, inputs)
  if (options.effective && !parsedInputGroups.ok) return null
  const inputGroups = parsedInputGroups.inputGroups
    ?? (!options.effective && Array.isArray(localOp?.inputGroups) ? structuredClone(localOp.inputGroups) : undefined)

  const modeKind = family === 'video' ? text(gatewayOperation.modeKind) : ''
  const modeLabels = modeKind ? approvedVideoModeLabels(operationId, modeKind) : undefined
  // Older contracts retain the approved operation label and the existing YAML fallback.
  const approvedLabel = modeLabels?.label || (family === 'video' || family === 'audio'
    ? (approvedOperationLabel(operationId) || text(localOp?.label) || '')
    : (text(localOp?.label) || approvedOperationLabel(operationId) || ''))
  /** @type {Record<string, unknown>} */
  const operation = {
    id: operationId,
    ...(options.gatewayProtocol ? { gatewayProtocol: options.gatewayProtocol } : {}),
    ...(modeKind ? { modeKind } : {}),
    ...(approvedLabel ? { label: approvedLabel } : {}),
    ...(modeLabels?.labelEn ? { labelEn: modeLabels.labelEn } : {}),
    output: {
      type: outputType,
      ...(output.formats ? { allowedMimes: stringList(output.formats).map(toMime) } : {}),
      ...(output.sizes ? { sizes: stringList(output.sizes) } : {}),
    },
    inputs,
    ...(Object.keys(effectiveParameters).length > 0 ? { parameters: effectiveParameters } : {}),
    ...(resolutionDerivedFromOutputSizes ? { resolutionDerivedFromOutputSizes: true } : {}),
    // The gateway's executable bit is the admission signal. A missing local
    // adapter profile is a local implementation gap, not a model capability.
    listed: executable && adapterSupported,
    gatewaySource: true,
    research: localOp?.research ?? { status: 'draft', notes: 'Gateway Contract v2; local live evidence not recorded' },
    implementation: profile?.id
      ? { status: 'ready', profileId: profile.id, seam: profile.seam }
      : { status: 'none' },
    execution: localOp?.execution ?? (profile?.id
      ? { status: 'stub', profileId: profile.id, seam: profile.seam, notes: 'Gateway Contract v2' }
      : { status: 'none' }),
    ...(inputGroups ? { inputGroups } : {}),
    ...(localOp?.aliases ? { aliases: [...localOp.aliases] } : {}),
  }
  if (operationId !== gatewayId) operation.aliases = [...(operation.aliases ?? []), gatewayId]
  // The old local text contract split chat/vision_chat; gateway Contract v2
  // combines media inputs under chat. Keep the old id as a read-only alias.
  if (gatewayId === 'chat' && (localModel?.operations ?? []).some((candidate) => candidate?.id === 'vision_chat')) {
    operation.aliases = [...(operation.aliases ?? []), 'vision_chat']
  }
  if (Array.isArray(gatewayOperation.aliases)) {
    operation.aliases = [...(operation.aliases ?? []), ...stringList(gatewayOperation.aliases)]
  }
  return { operation, adapterSupported }
}

const INHERITED_MEDIA_LIMIT_NUMERIC_KEYS = [
  'maxSizeMb',
  'minDurationSec',
  'maxDurationSec',
  'totalMinDurationSec',
  'totalMaxDurationSec',
  'combinedOutputMaxDurationSec',
]
const INHERITED_MEDIA_LIMIT_BOOLEAN_KEYS = ['maxSizeExclusive', 'totalMinExclusive', 'totalMaxExclusive']

function transportConsumesSlot(operation, protocol, input) {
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
    return protocol === 'video_generations' && input.role === 'source' && (id === 'video_edit' || id === 'video_extend')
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
function inheritVariantMediaLimits(rawVariant, contractOperations) {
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

/** A view and its guard consume the same complete operation variants. */
function effectiveVideoOperations(groups, profiles, contract) {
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

/**
 * Resolve validated gateway brand presentation fields for a snapshot model.
 *
 * @param {Record<string, unknown>} snapshotModel
 * @param {Record<string, unknown>} contract
 * @param {Record<string, unknown>} snapshotBrands
 * @returns {{ brandId: string, brandName: string, brandIconPath: string }}
 */
function resolveGatewayBrand(snapshotModel, contract, snapshotBrands) {
  const rawRowId = snapshotModel.brandId !== undefined ? snapshotModel.brandId : snapshotModel.brand_id
  const rawContractId = contract.brand_id !== undefined ? contract.brand_id : contract.brandId
  const brandId = isValidBrandId(rawRowId)
    ? rawRowId
    : (isValidBrandId(rawContractId) ? rawContractId : '')
  const brandMeta = brandId && Object.hasOwn(snapshotBrands, brandId)
    ? object(snapshotBrands[brandId])
    : {}
  const contractMatches = !brandId || rawContractId === brandId
  const brandName = text(snapshotModel.brandName ?? snapshotModel.brand_name)
    || (contractMatches ? text(contract.brand_name ?? contract.brandName) : '')
    || text(brandMeta.name)
  const rawIconPath = (typeof snapshotModel.brandIconPath === 'string' && snapshotModel.brandIconPath.length > 0)
    ? snapshotModel.brandIconPath
    : ((typeof snapshotModel.brand_icon_path === 'string' && snapshotModel.brand_icon_path.length > 0)
        ? snapshotModel.brand_icon_path
        : ((typeof brandMeta.iconPath === 'string' && brandMeta.iconPath.length > 0)
            ? brandMeta.iconPath
            : brandMeta.icon_path))
  const brandIconPath = sanitizeBrandIconPath(rawIconPath) || ''
  return { brandId, brandName, brandIconPath }
}

/**
 * Build one runtime model from a gateway contract.
 *
 * @param {Record<string, unknown>} snapshotModel
 * @param {object | null} localModel
 * @param {object} profiles
 * @param {Record<string, unknown>} [snapshotBrands]
 * @returns {{ model: Record<string, unknown>, adapterSupported: boolean } | null}
 */
function toRuntimeModel(snapshotModel, localModel, profiles, snapshotBrands = {}) {
  const contract = object(snapshotModel.contract)
  if (text(contract.schemaVersion) !== GATEWAY_CONTRACT_SCHEMA_VERSION) return null
  const gatewayOperations = array(contract.operations)
  if (gatewayOperations.length === 0) return null
  const brand = resolveGatewayBrand(snapshotModel, contract, snapshotBrands)
  const family = text(localModel?.family) || familyFor(text(snapshotModel.id), contract, brand.brandId)
  const gatewayFamily = text(contract.family)
  const managementGroup = text(localModel?.managementGroup) || groupForFamily(gatewayFamily)
  if (!managementGroup) return null
  const gatewayProtocol = gatewayFamily === 'video' ? text(contract.gateway_protocol) : ''
  const effectiveVideo = gatewayFamily === 'video' && Object.hasOwn(snapshotModel, 'effectiveVideo')
    ? object(snapshotModel.effectiveVideo) : undefined

  const operations = []
  let anyAdapterSupported = false
  for (const raw of gatewayOperations) {
    if (!raw || typeof raw !== 'object') continue
    const result = toLocalOperation(/** @type {Record<string, unknown>} */ (raw), localModel, profiles, gatewayFamily, {
      gatewayProtocol,
    })
    if (!result) continue
    operations.push(result.operation)
    anyAdapterSupported ||= result.adapterSupported
  }
  if (operations.length === 0) return null

  const id = text(snapshotModel.id) || text(contract.model_id)
  if (!id) return null
  const rawDisplayName = text(snapshotModel.displayName)
  const explicitDisplayName = rawDisplayName && rawDisplayName !== id ? rawDisplayName : ''
  const listedOperations = operations.filter((operation) => operation.listed).map((operation) => operation.id)
  const parameters = modelParameterSchema(operations, contract)
  const localParameters = localModel?.parameters && typeof localModel.parameters === 'object'
    ? structuredClone(localModel.parameters)
    : undefined
  // Video parameters come solely from remote gateway contracts. Audio retains
  // temporary local merge only for models whose gateway contract still sends empty parameters.
  const effectiveParameters = gatewayFamily === 'audio' && localParameters
    ? { ...(parameters ?? {}), ...localParameters }
    : parameters
  const executionProfile = mergeExecutionProfiles(localModel?.executionProfile, executionProfileFromContract(contract))
  const model = {
    id,
    label: (effectiveVideo && explicitDisplayName) || text(localModel?.label) || explicitDisplayName || humanizeId(id),
    ...(text(localModel?.family) ? { family: text(localModel.family) } : { family }),
    ...(brand.brandId ? { brandId: brand.brandId } : {}),
    ...(brand.brandName ? { brandName: brand.brandName } : {}),
    ...(brand.brandIconPath ? { brandIconPath: brand.brandIconPath } : {}),
    ...(text(localModel?.badge) ? { badge: text(localModel.badge) } : {}),
    ...(text(localModel?.subtitle) ? { subtitle: text(localModel.subtitle) } : {}),
    ...(array(localModel?.aliases).length > 0 ? { aliases: [...localModel.aliases] } : {}),
    ...(text(localModel?.role) ? { role: text(localModel.role) } : { role: 'flagship' }),
    managementGroup,
    operations,
    inputCapability: inputCapabilityFor(operations),
    ...(executionProfile ? { executionProfile } : {}),
    executionStatus: !anyAdapterSupported
      ? 'unsupported'
      : managementGroup === 'text' && !isExecutionProfileComplete(executionProfile, gatewayFamily)
        ? 'unverified'
        : 'ready',
    ...(localModel?.routing && typeof localModel.routing === 'object'
      ? { routing: structuredClone(localModel.routing) }
      : {}),
    ...(effectiveParameters ? { parameters: effectiveParameters } : {}),
    listed: listedOperations.length > 0,
    listedOperations,
    research: localModel?.research ?? { status: 'draft', notes: 'Gateway Contract v2' },
    implementation: localModel?.implementation ?? { status: 'ready', profileId: '', seam: '' },
    execution: localModel?.execution ?? { status: 'stub', profileId: '', seam: '', notes: 'Gateway Contract v2' },
    gatewaySource: true,
    ...(effectiveVideo ? {
      effectiveVideoVersion: text(effectiveVideo.version) || 'invalid',
      effectiveVideoOperations: effectiveVideoOperations(object(effectiveVideo.groups), profiles, contract),
    } : {}),
    gatewaySchemaVersion: GATEWAY_CONTRACT_SCHEMA_VERSION,
    gatewayContractVersion: text(contract.contractVersion),
    gatewayStatus: text(contract.status) || 'documented',
    ...(array(contract.unknowns).length > 0 ? { gatewayUnknowns: stringList(contract.unknowns) } : {}),
  }
  if (!localModel?.implementation) {
    const firstProfiled = operations.find((operation) => operation.implementation?.profileId)
    model.implementation = firstProfiled?.implementation ?? { status: 'none' }
    model.execution = firstProfiled?.execution ?? { status: 'stub', profileId: '', seam: '' }
  }
  return { model, adapterSupported: anyAdapterSupported }
}

/**
 * Build gateway-backed runtime models from a snapshot.
 *
 * @param {object | undefined} snapshot
 * @param {object} localIndex
 * @param {object} [profiles]
 * @returns {{ models: Map<string, object>, adapterUnsupported: string[], missingContract: string[] }}
 */
export function gatewayContractModels(snapshot, localIndex, profiles = localIndex?.profiles) {
  const models = new Map()
  const adapterUnsupported = []
  const missingContract = []
  const localModels = localIndex && typeof localIndex.get === 'function'
    ? (id) => localIndex.get(id)
    : () => undefined

  const snapshotBrands = object(snapshot?.brands)
  for (const snapshotModel of array(snapshot?.models)) {
    if (!snapshotModel || typeof snapshotModel !== 'object') continue
    const id = text(snapshotModel.id)
    if (!id) continue
    const contract = object(snapshotModel.contract)
    const localModel = localModels(id) ?? null
    const localHasListed = (localModel?.operations ?? []).some((operation) => operation?.listed === true)
    if (Object.keys(contract).length === 0 || text(contract.schemaVersion) !== GATEWAY_CONTRACT_SCHEMA_VERSION) {
      if (!localHasListed) missingContract.push(id)
      continue
    }
    const result = toRuntimeModel(/** @type {Record<string, unknown>} */ (snapshotModel), localModel, profiles, snapshotBrands)
    if (!result) {
      if (!localHasListed) missingContract.push(id)
      continue
    }
    if (!result.adapterSupported) adapterUnsupported.push(id)
    models.set(id, result.model)
  }
  return { models, adapterUnsupported: [...new Set(adapterUnsupported)].sort(), missingContract: [...new Set(missingContract)].sort() }
}

/**
 * Text-directory rows derived from gateway-backed models.
 *
 * @param {object | undefined} snapshot
 * @param {object} localIndex
 * @param {object} [profiles]
 * @returns {Array<{ id: string, brand: string, role: string, input: string[], inputCapability?: object }>}
 */
export function gatewayTextRows(snapshot, localIndex, profiles = localIndex?.profiles) {
  const { models } = gatewayContractModels(snapshot, localIndex, profiles)
  const rows = []
  for (const model of models.values()) {
    if (model.managementGroup !== 'text') continue
    const textOps = (model.operations ?? []).filter((operation) =>
      operation.listed === true && operation.output?.type === 'text')
    if (textOps.length === 0) continue
    const inputCapability = model.inputCapability ?? { modalities: ['text'] }
    rows.push({
      id: model.id,
      brand: model.family || 'unknown',
      role: model.role === 'classic' ? 'classic' : 'flagship',
      input: Array.isArray(inputCapability.modalities) ? [...inputCapability.modalities] : ['text'],
      inputCapability,
      ...(model.executionProfile ? { executionProfile: structuredClone(model.executionProfile) } : {}),
      executionStatus: model.executionStatus,
    })
  }
  return rows.sort((left, right) => left.id.localeCompare(right.id))
}
