/** Format extensions that local contract slots express as MIME types. */
export const MIME_BY_FORMAT = Object.freeze({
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

/** @param {unknown} value */
export function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** @param {unknown} value */
export function object(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
}

/** @param {unknown} value */
export function array(value) {
  return Array.isArray(value) ? value : []
}

/** @param {unknown} value */
export function stringList(value) {
  return array(value).map(text).filter(Boolean)
}

/** @param {string} format */
export function toMime(format) {
  const token = text(format).toLowerCase()
  return token.includes('/') ? token : (MIME_BY_FORMAT[token] ?? token)
}

/** @param {unknown} type */
export function normalizeInputType(type) {
  if (type === 'pdf' || type === 'url' || type === 'file') return 'document'
  return type
}

/**
 * Canonicalize gateway document slots (`file`/`url`) onto local `file_url`/`link_url`
 * while leaving LLM `pdf` slots intact.
 * @param {string} rawSlot
 * @param {string} rawType
 * @returns {string}
 */
export function canonicalDocumentSlot(rawSlot, rawType) {
  if (normalizeInputType(rawType) !== 'document') return rawSlot
  if (rawType === 'file' || rawSlot === 'file' || rawSlot === 'file_url') return 'file_url'
  if (rawType === 'url' || rawSlot === 'url' || rawSlot === 'link_url') return 'link_url'
  return rawSlot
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
 * @param {string} [operationId]
 * @returns {{ slot: string, type: unknown, role: string, source: string }}
 */
export function resolveCanonicalInputDescriptor(rawSlot, rawType, rawRole, rawSource, operationId = '') {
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
export function parseGatewayInputGroups(rawInputGroups, mappedInputs) {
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
export function inputCapabilityFor(operations) {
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
 * Find the local slot that corresponds to a gateway slot. It is used only to
 * retain a local conservative upload cap when the gateway did not publish one;
 * gateway-declared limits always win.
 *
 * @param {object | null} localOperation
 * @param {Record<string, unknown>} gatewayInput
 * @param {object | null} [localModel]
 */
export function findLocalInputTemplate(localOperation, gatewayInput, localModel) {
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
export function findLocalAudioInput(localOperation, gatewayInput) {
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
