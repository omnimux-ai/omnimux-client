/**
 * Canonical model capabilities, routing, BYOK display, structured error,
 * and pricing label contracts shared across OmniMux Hub and client surfaces.
 *
 * Pure neutral ESM: zero external dependencies, zero Node builtins, zero browser globals.
 * Consumed directly via `@omnimux/client-shared/model-contracts` or bundled into
 * self-contained `<plugin>/lib/model-contracts.js` artifacts.
 */

export const LEGACY_OPERATION_MAP = Object.freeze({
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
  tts: 'text_to_speech',
  asr: 'speech_to_text',
  stt: 'speech_to_text',
  music: 'text_to_music',
  t2i: 'text_to_image',
  i2i: 'image_to_image',
  image_edit: 'multi_reference',
})

/**
 * Map a historical GenerationMode / canvas alias to its canonical operation id.
 * @param {string | undefined | null} raw
 * @returns {string}
 */
export function mapLegacyOperation(raw) {
  const key = String(raw ?? '').trim()
  if (!key) return ''
  return Object.prototype.hasOwnProperty.call(LEGACY_OPERATION_MAP, key)
    ? LEGACY_OPERATION_MAP[key]
    : key
}

export const BYOK_DEFAULT_BADGE = '自备 API Key / 直连专线'

export const BYOK_PROVIDER_DISPLAY_MAP = Object.freeze({
  fal: Object.freeze({
    id: 'byok-fal',
    label: '我的 fal.ai',
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: '按需自付',
    provider: 'fal-ai',
  }),
  openai: Object.freeze({
    id: 'byok-openai',
    label: '我的 OpenAI',
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: '按需自付',
    provider: 'openai',
  }),
  openrouter: Object.freeze({
    id: 'byok-openrouter',
    label: '我的 OpenRouter',
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: '按需自付',
    provider: 'custom-http',
  }),
  siliconflow: Object.freeze({
    id: 'byok-siliconflow',
    label: '我的 SiliconFlow',
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: '按需自付',
    provider: 'custom-http',
  }),
  custom: Object.freeze({
    id: 'byok-custom',
    label: '我的 自建端点',
    badge: BYOK_DEFAULT_BADGE,
    chipLabel: '内部专线',
    provider: 'custom-http',
  }),
})

/**
 * Split a model reference like `"seedance-2-0@standard"` into model id and group.
 * Callers that normalize product ids or fail-closed on multiple `@` pass options.
 * @param {unknown} input
 * @param {{ strictSingleAt?: boolean, normalizeModelId?: (id: string) => string }} [options]
 * @returns {{ modelId: string, group: string | null }}
 */
export function parseModelAndGroup(input, options = {}) {
  if (typeof input !== 'string') return { modelId: '', group: null }
  const trimmed = input.trim()
  if (!trimmed) return { modelId: '', group: null }
  const normalize = typeof options?.normalizeModelId === 'function'
    ? options.normalizeModelId
    : (id) => id
  const strictSingleAt = options?.strictSingleAt === true
  const atIndex = trimmed.indexOf('@')
  if (atIndex < 0) {
    return { modelId: normalize(trimmed), group: null }
  }
  if (strictSingleAt && atIndex !== trimmed.lastIndexOf('@')) {
    return { modelId: '', group: null }
  }
  const rawModel = trimmed.slice(0, atIndex).trim()
  const rawGroup = trimmed.slice(atIndex + 1).trim()
  const modelId = rawModel ? normalize(rawModel) : ''
  if (strictSingleAt && !modelId) {
    return { modelId: '', group: null }
  }
  return {
    modelId,
    group: rawGroup || null,
  }
}

function normalizedGroupId(value) {
  const id = typeof value === 'string' ? value.trim() : ''
  return id && id !== 'auto' ? id : undefined
}

/**
 * Read saved single-line and legacy routing fields into a normalized intent object.
 * @param {unknown} routing
 * @param {string | null} [inlineGroup]
 */
export function readChannelRouting(routing, inlineGroup) {
  const row = routing && typeof routing === 'object' && !Array.isArray(routing)
    ? routing
    : undefined
  const channelGroupId = normalizedGroupId(row?.channelGroupId)
  const legacyGroup = normalizedGroupId(row?.group)
  const modelGroup = normalizedGroupId(inlineGroup)
  const allowedGroups = (Array.isArray(row?.allowedGroups) ? row.allowedGroups : [])
    .map(normalizedGroupId)
    .filter((id) => id !== undefined)
  const requestedGroups = [
    ...new Set(
      [channelGroupId, ...allowedGroups, legacyGroup, modelGroup].filter((id) => id !== undefined),
    ),
  ]
  const rawStrategy = row?.strategy
  const strategy =
    rawStrategy === 'auto' || rawStrategy === 'cost_first' || rawStrategy === 'stability_first'
      ? rawStrategy
      : undefined
  return {
    channelGroupId,
    allowedGroups,
    requestedGroups,
    strategy,
    sourceType: row?.sourceType,
    pinnedGroup: channelGroupId ?? legacyGroup ?? modelGroup,
  }
}

/**
 * @param {string | { id?: string, category?: string, sourceType?: string } | null | undefined} groupOrId
 * @returns {boolean}
 */
export function isByokGroup(groupOrId) {
  if (typeof groupOrId === 'string') return groupOrId.startsWith('byok-')
  return Boolean(
    groupOrId
      && (groupOrId.category === 'byok'
        || groupOrId.sourceType === 'byok'
        || groupOrId.id?.startsWith('byok-')),
  )
}

/**
 * @param {{ enabled?: boolean, isAvailable?: boolean }} group
 * @returns {boolean}
 */
export function isChannelGroupAvailable(group) {
  return group.enabled !== false && group.isAvailable !== false
}

/**
 * Return the sole official enabled default line from a channel group list.
 * @template {{ id: string, default?: boolean, enabled?: boolean, isAvailable?: boolean, category?: string, sourceType?: string }} T
 * @param {readonly T[]} groups
 * @returns {T | undefined}
 */
export function findDefaultChannelGroup(groups) {
  const defaults = groups.filter(
    (group) => group.default === true && isChannelGroupAvailable(group) && !isByokGroup(group),
  )
  return defaults.length === 1 ? defaults[0] : undefined
}

/**
 * Resolve the explicitly requested line across `routing` and inline `@group`.
 * @template {{ id: string, wireGroup?: string, enabled?: boolean, isAvailable?: boolean, category?: string, sourceType?: string }} T
 * @param {readonly T[]} groups
 * @param {unknown} routing
 * @param {string | null} [inlineGroup]
 * @param {boolean} [requireConsistentSelection]
 * @returns {T | undefined}
 */
export function findSelectedChannelGroup(
  groups,
  routing,
  inlineGroup,
  requireConsistentSelection = false,
) {
  const { requestedGroups, sourceType } = readChannelRouting(routing, inlineGroup)
  if (!requestedGroups.length) return undefined
  const available = groups.filter(
    (group) => isChannelGroupAvailable(group) && (sourceType !== 'byok' || isByokGroup(group)),
  )
  const matches = requestedGroups.map((id) => {
    const exact = groups.find((group) => group.id === id)
    return exact
      ? available.filter((group) => group === exact)
      : available.filter((group) => group.wireGroup === id)
  })
  if (!requireConsistentSelection) {
    return matches.find((candidates) => candidates.length)?.[0]
  }
  const consistent = available.filter((group) =>
    matches.every((candidates) => candidates.includes(group)),
  )
  return consistent.length === 1 ? consistent[0] : undefined
}

export const MAX_GENERATION_ERROR_OPERATIONS = 20
export const MAX_GENERATION_ERROR_SUGGESTED_GROUPS = 12
export const MAX_GENERATION_ERROR_DEPTH = 3
export const IGNORED_GENERATION_WRAPPER_CODES = new Set(['ADAPTER_FAILED', 'adapter-failed'])
export const ALLOWED_QUOTE_KINDS = new Set(['fixed', 'linear', 'tiered', 'token', 'dynamic'])

function readTrimmedText(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function asPlainRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined
}

/**
 * Parse a JSON object/array envelope when delivered as a raw JSON string.
 * @param {unknown} value
 * @returns {unknown}
 */
export function parseJsonEnvelope(value) {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

function sanitizeNumericRange(raw) {
  const row = asPlainRecord(raw)
  if (!row) return undefined
  if (
    typeof row.min === 'number'
    && Number.isFinite(row.min)
    && typeof row.max === 'number'
    && Number.isFinite(row.max)
  ) {
    return { min: row.min, max: row.max }
  }
  return undefined
}

function sanitizePricingTiers(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (const item of raw) {
    if (out.length >= 16) break
    const rec = asPlainRecord(item)
    const unitUsd = rec?.unitUsd ?? rec?.unit_usd
    const points = rec?.points
    if (
      !rec
      || typeof unitUsd !== 'number'
      || !Number.isFinite(unitUsd)
      || typeof points !== 'number'
      || !Number.isFinite(points)
    ) {
      continue
    }
    const whenRow = asPlainRecord(rec.when)
    const when = {}
    if (whenRow) {
      for (const [k, v] of Object.entries(whenRow)) {
        if (typeof v === 'string' && v.trim()) when[k] = v.trim()
      }
    }
    const tier = readTrimmedText(rec.tier)
    out.push({ ...(tier ? { tier } : {}), when, unitUsd, points })
  }
  return out.length > 0 ? out : undefined
}

function sanitizeNumberMap(raw) {
  const row = asPlainRecord(raw)
  if (!row) return undefined
  const out = {}
  for (const [key, val] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break
    if (typeof val === 'number' && Number.isFinite(val)) out[key] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

const PRICING_NUMERIC_KEYS = Object.freeze([
  ['unitPriceUsd', 'unit_price_usd'],
  ['groupRatio', 'group_ratio'],
  ['pointsEstimate', 'points_estimate'],
  ['effectiveUnitPriceUsd', 'effective_unit_price_usd'],
  ['discountRate', 'discount_rate'],
  ['priceRatio', 'price_ratio'],
  ['sortWeight', 'sort_weight'],
])

/**
 * Sanitize a gateway pricing block without fabricating missing numbers.
 * @param {unknown} raw
 * @returns {Record<string, unknown> | undefined}
 */
export function sanitizeGenerationPricing(raw) {
  const row = asPlainRecord(raw)
  if (!row) return undefined
  const out = {}
  const billingMode = readTrimmedText(row.billingMode ?? row.billing_mode)
  if (billingMode) out.billingMode = billingMode

  for (const [camel, snake] of PRICING_NUMERIC_KEYS) {
    const val = Object.prototype.hasOwnProperty.call(row, camel) ? row[camel] : row[snake]
    if (val === null) {
      out[camel] = null
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[camel] = val
    }
  }

  const pointsNote = readTrimmedText(row.pointsNote ?? row.points_note)
  if (pointsNote) out.pointsNote = pointsNote

  const quoteKind = readTrimmedText(row.quoteKind ?? row.quote_kind)
  if (quoteKind && ALLOWED_QUOTE_KINDS.has(quoteKind)) out.quoteKind = quoteKind

  const quoteUnit = readTrimmedText(row.quoteUnit ?? row.quote_unit)
  if (quoteUnit) out.quoteUnit = quoteUnit

  const pointsRange = sanitizeNumericRange(row.pointsRange ?? row.points_range)
  if (pointsRange) out.pointsRange = pointsRange

  const unitPriceRangeUsd = sanitizeNumericRange(row.unitPriceRangeUsd ?? row.unit_price_range_usd)
  if (unitPriceRangeUsd) out.unitPriceRangeUsd = unitPriceRangeUsd

  const tiers = sanitizePricingTiers(row.tiers)
  if (tiers) out.tiers = tiers

  const tokenRates = sanitizeNumberMap(row.tokenRates ?? row.token_rates)
  if (tokenRates) out.tokenRates = tokenRates

  return Object.keys(out).length > 0 ? out : undefined
}

function buildOperationEntry(id, rawLabel, rawLabelEn, options) {
  const approved = typeof options?.resolveLabel === 'function' ? options.resolveLabel(id) : undefined
  const label = rawLabel || approved || id
  const resolvedEn = rawLabelEn
    || (typeof options?.resolveLabelEn === 'function' ? options.resolveLabelEn(id, label) : undefined)
  return {
    id,
    label,
    ...(resolvedEn && resolvedEn !== label ? { labelEn: resolvedEn } : {}),
  }
}

/**
 * Parse and deduplicate structured generation operation lists (max 20 entries).
 * @param {unknown} raw
 * @param {{ resolveLabel?: (id: string) => string | undefined, resolveLabelEn?: (id: string, label: string) => string | undefined }} [options]
 * @returns {Array<{ id: string, label: string, labelEn?: string }> | undefined}
 */
export function parseGenerationOperationsList(raw, options) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_OPERATIONS) break
    if (typeof item === 'string') {
      const id = readTrimmedText(item)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(buildOperationEntry(id, undefined, undefined, options))
      continue
    }
    const row = asPlainRecord(item)
    if (!row) continue
    const id = readTrimmedText(row.id ?? row.operation ?? row.operation_id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(
      buildOperationEntry(
        id,
        readTrimmedText(row.label),
        readTrimmedText(row.labelEn ?? row.label_en),
        options,
      ),
    )
  }
  return out.length > 0 ? out : undefined
}

/**
 * Parse and deduplicate structured suggested channel group lists (max 12 entries).
 * @param {unknown} raw
 * @param {{ resolveLabel?: (id: string) => string | undefined, resolveLabelEn?: (id: string, label: string) => string | undefined }} [options]
 * @returns {Array<Record<string, unknown>> | undefined}
 */
export function parseGenerationSuggestedGroups(raw, options) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_GENERATION_ERROR_SUGGESTED_GROUPS) break
    if (typeof item === 'string') {
      const id = readTrimmedText(item)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: id })
      continue
    }
    const row = asPlainRecord(item)
    if (!row) continue
    const id = readTrimmedText(
      row.id ?? row.group ?? row.groupId ?? row.group_id ?? row.wireGroup ?? row.wire_group,
    )
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label = readTrimmedText(row.label ?? row.groupLabel ?? row.group_label) || id
    const wireGroup = readTrimmedText(row.wireGroup ?? row.wire_group)
    const badge = readTrimmedText(row.badge)
    const pricing = sanitizeGenerationPricing(row.pricing)
    const supportedOperations = parseGenerationOperationsList(
      row.supportedOperations ?? row.supported_operations,
      options,
    )
    out.push({
      id,
      label,
      ...(wireGroup ? { wireGroup } : {}),
      ...(badge ? { badge } : {}),
      ...(row.default === true ? { default: true } : {}),
      ...(pricing ? { pricing } : {}),
      ...(supportedOperations ? { supportedOperations } : {}),
    })
  }
  return out.length > 0 ? out : undefined
}

/**
 * Extract only whitelisted generation error metadata fields from a plain record object.
 * @param {unknown} raw
 * @param {{
 *   resolveLabel?: (id: string) => string | undefined,
 *   resolveLabelEn?: (id: string, label: string) => string | undefined,
 *   resolveOperationLabel?: (id: string) => string | undefined,
 * }} [options]
 * @returns {Record<string, unknown> | undefined}
 */
export function extractGenerationErrorRecord(raw, options) {
  const parsed = parseJsonEnvelope(raw)
  const src = asPlainRecord(parsed)
  if (!src || src instanceof Error) return undefined

  const rawCode = readTrimmedText(src.code ?? src.errorCode ?? src.error_code)
  const code =
    rawCode && !IGNORED_GENERATION_WRAPPER_CODES.has(rawCode) && !/\s/.test(rawCode)
      ? rawCode.slice(0, 80)
      : undefined
  const model = readTrimmedText(src.model ?? src.modelId ?? src.model_id)
  const group = readTrimmedText(
    src.group ?? src.groupId ?? src.group_id ?? src.channelGroup ?? src.channel_group,
  )
  const groupLabel = readTrimmedText(src.groupLabel ?? src.group_label)
  const rawOperation = readTrimmedText(src.operation ?? src.operationId ?? src.operation_id)
  const operation = rawOperation ? mapLegacyOperation(rawOperation) || rawOperation : undefined
  const opLabelLookup = options?.resolveOperationLabel ?? options?.resolveLabel
  const operationLabel =
    readTrimmedText(src.operationLabel ?? src.operation_label)
    ?? (operation && typeof opLabelLookup === 'function' ? opLabelLookup(operation) : undefined)
  const supportedOperations = parseGenerationOperationsList(
    src.supportedOperations ?? src.supported_operations,
    options,
  )
  const suggestedGroups = parseGenerationSuggestedGroups(
    src.suggestedGroups ?? src.suggested_groups,
    options,
  )
  const pricing = sanitizeGenerationPricing(src.pricing)

  const hasStructuredSignal = Boolean(
    model
      || group
      || groupLabel
      || operation
      || operationLabel
      || supportedOperations
      || suggestedGroups
      || pricing,
  )
  if (!hasStructuredSignal) return undefined

  return {
    ...(code ? { code } : {}),
    ...(model ? { model } : {}),
    ...(group ? { group } : {}),
    ...(groupLabel ? { groupLabel } : {}),
    ...(operation ? { operation } : {}),
    ...(operationLabel ? { operationLabel } : {}),
    ...(supportedOperations ? { supportedOperations } : {}),
    ...(suggestedGroups ? { suggestedGroups } : {}),
    ...(pricing ? { pricing } : {}),
  }
}

/**
 * Format contract option display label uniformly across Hub, Workflow, and Viewer.
 * @param {string} name
 * @param {unknown} value
 * @returns {string}
 */
export function formatOptionLabel(name, value) {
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

/**
 * Format group ratio chip: `0.52` -> `5.2折`; `1.43` -> `×1.43`; `1` or missing -> `''`.
 * @param {number | null | undefined} rate
 * @returns {string}
 */
export function formatPriceChip(rate) {
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate === 1) return ''
  if (rate < 1) return `${Math.round(rate * 100) / 10}折`
  return `×${Math.round(rate * 100) / 100}`
}

/**
 * Format catalog line price faithfully without fabricating missing numeric quotes.
 * @param {{ pointsEstimate?: number | null, pointsRange?: { min?: number, max?: number } | null, pointsNote?: string | null, priceRatio?: number | null } | null | undefined} pricing
 * @param {{ emptyLabel?: string }} [options]
 * @returns {string}
 */
export function formatPriceLabel(pricing, options) {
  const emptyLabel =
    typeof options?.emptyLabel === 'string' ? options.emptyLabel : '当前参数不支持报价'
  const value = pricing?.pointsEstimate
  if (typeof value === 'number' && Number.isFinite(value)) return `≈${value} 积分`
  const bounds = pricing?.pointsRange
  if (
    bounds
    && typeof bounds.min === 'number'
    && Number.isFinite(bounds.min)
    && typeof bounds.max === 'number'
    && Number.isFinite(bounds.max)
  ) {
    return bounds.min === bounds.max
      ? `≈${bounds.min} 积分`
      : `≈${bounds.min}–${bounds.max} 积分`
  }
  const note = pricing?.pointsNote
  if (typeof note === 'string' && note.trim()) return note.trim()
  const ratio = pricing?.priceRatio
  if (typeof ratio === 'number' && Number.isFinite(ratio)) {
    return `×${Math.round(ratio * 100) / 100} 倍率`
  }
  return emptyLabel
}

/**
 * Format billing mode chip from catalog `billingMode`.
 * @param {string | null | undefined} billingMode
 * @returns {string}
 */
export function formatBillingLabel(billingMode) {
  if (billingMode === 'per_second') return '按秒计费'
  if (billingMode === 'per_task') return '按条计费'
  if (billingMode === 'per_token') return '按量计费'
  return ''
}

/**
 * Format points estimate string or the unquoted fallback state.
 * @param {number | null | undefined} pointsEstimate
 * @returns {string}
 */
export function formatPointsLabel(pointsEstimate) {
  return typeof pointsEstimate === 'number' && Number.isFinite(pointsEstimate)
    ? `≈${pointsEstimate} 积分`
    : '当前参数不支持报价'
}

const REFERENCE_DURATION_EXCLUDED_OPERATIONS = new Set([
  'video_extend',
  'digital_human',
  'video_upscale',
])
const DURATION_ALIGN_EPS = 1e-9
const DURATION_ROUND_TOLERANCE = 0.05
const USD_TO_POINTS_RATE = 10
const POINTS_REFERENCE_SECONDS = 5

/**
 * Format a positive video duration compactly for slot thumbnail badges.
 * Returns null when missing, non-finite, or non-positive so UI never renders placeholders.
 * @param {number | null | undefined} durationSec
 * @returns {string | null}
 */
export function formatCompactVideoDuration(durationSec) {
  if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec <= 0) {
    return null
  }
  if (durationSec < 60) {
    const rounded = Math.round(durationSec)
    if (Math.abs(durationSec - rounded) < DURATION_ROUND_TOLERANCE) {
      return `${Math.max(1, rounded)}s`
    }
    return `${Number(durationSec.toFixed(1))}s`
  }
  const totalSec = Math.round(durationSec)
  const minutes = Math.floor(totalSec / 60)
  const seconds = totalSec % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/**
 * Compute explicit one-click duration alignment target from reference video durations
 * and the active model/operation duration schema. Purely advisory; never mutates state.
 * @param {{
 *   referenceDurations?: ReadonlyArray<number | null | undefined>,
 *   durationSchema?: {
 *     range?: { min?: number, max?: number, step?: number } | null,
 *     options?: ReadonlyArray<number | { value?: number | string }> | null,
 *     allowAuto?: boolean,
 *   } | null,
 *   combinedOutputMaxDurationSec?: number | null,
 *   operationId?: string | null,
 *   currentDuration?: number | string | null,
 * }} [input]
 */
export function resolveReferenceDurationAlignment(input = {}) {
  const opId = typeof input?.operationId === 'string' ? mapLegacyOperation(input.operationId) || input.operationId.trim() : ''
  if (opId && REFERENCE_DURATION_EXCLUDED_OPERATIONS.has(opId)) {
    return { available: false, reason: 'operation_excluded' }
  }
  const rawDurations = Array.isArray(input?.referenceDurations) ? input.referenceDurations : []
  const valid = rawDurations.filter((d) => typeof d === 'number' && Number.isFinite(d) && d > 0)
  if (valid.length === 0) {
    return { available: false, reason: 'no_reference_video' }
  }

  const maxRefDurationSec = Math.max(...valid)
  const totalRefDurationSec = valid.reduce((sum, d) => sum + d, 0)
  const combinedMax = typeof input?.combinedOutputMaxDurationSec === 'number' && Number.isFinite(input.combinedOutputMaxDurationSec)
    ? input.combinedOutputMaxDurationSec
    : Number.POSITIVE_INFINITY
  const combinedRemaining = Number.isFinite(combinedMax) ? combinedMax - totalRefDurationSec : Number.POSITIVE_INFINITY

  const schema = input?.durationSchema && typeof input.durationSchema === 'object' ? input.durationSchema : null
  if (!schema) {
    return { available: false, reason: 'no_numeric_duration' }
  }

  const rawRange = schema.range && typeof schema.range === 'object' ? schema.range : null
  const rangeMin = Number(rawRange?.min)
  const rangeMax = Number(rawRange?.max)
  const rangeStep = Number(rawRange?.step) > 0 ? Number(rawRange.step) : 1
  const hasRange = Boolean(rawRange && Number.isFinite(rangeMin) && Number.isFinite(rangeMax) && rangeMin > 0 && rangeMax >= rangeMin)

  const currentNumeric = input?.currentDuration === undefined || input?.currentDuration === null || input?.currentDuration === ''
    ? Number.NaN
    : Number(input.currentDuration)

  if (hasRange) {
    if (rangeMin === rangeMax) {
      return { available: false, reason: 'fixed_duration' }
    }
    const effectiveMax = Math.min(rangeMax, combinedRemaining)
    const maxLattice = rangeMin + Math.floor((effectiveMax - rangeMin + DURATION_ALIGN_EPS) / rangeStep) * rangeStep
    if (effectiveMax < rangeMin - DURATION_ALIGN_EPS || maxLattice < rangeMin - DURATION_ALIGN_EPS) {
      return {
        available: true,
        disabled: true,
        targetDuration: null,
        maxRefDurationSec,
        clamped: true,
        clampedBy: 'combined_limit',
        label: `自动 (${Math.ceil(maxRefDurationSec)}s)`,
        alreadyAligned: false,
        reason: 'combined_limit_exceeded',
        message: '参考视频总时长已超出模型联合上限',
      }
    }
    const desired = Math.ceil(maxRefDurationSec)
    const snappedUp = desired <= rangeMin
      ? rangeMin
      : rangeMin + Math.ceil((desired - rangeMin - DURATION_ALIGN_EPS) / rangeStep) * rangeStep
    const alignedDuration = Number(Math.min(maxLattice, Math.max(rangeMin, snappedUp)).toFixed(6))
    const clamped = alignedDuration < maxRefDurationSec - DURATION_ROUND_TOLERANCE
    const clampedBy = !clamped
      ? null
      : (combinedRemaining < rangeMax - DURATION_ALIGN_EPS ? 'combined_limit' : 'model_max')
    return {
      available: true,
      disabled: false,
      targetDuration: alignedDuration,
      maxRefDurationSec,
      clamped,
      clampedBy,
      label: `自动 (${alignedDuration}s)`,
      alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration,
    }
  }

  const rawOptions = Array.isArray(schema.options) ? schema.options : []
  const positiveOptions = [...new Set(
    rawOptions
      .map((item) => Number(item && typeof item === 'object' ? item.value : item))
      .filter((val) => Number.isFinite(val) && val > 0),
  )].sort((a, b) => a - b)

  if (positiveOptions.length === 0) {
    return { available: false, reason: 'no_numeric_duration' }
  }
  if (positiveOptions.length <= 1) {
    return { available: false, reason: 'fixed_duration' }
  }

  const admissible = positiveOptions.filter((val) => val <= combinedRemaining + DURATION_ALIGN_EPS)
  if (admissible.length === 0) {
    return {
      available: true,
      disabled: true,
      targetDuration: null,
      maxRefDurationSec,
      clamped: true,
      clampedBy: 'combined_limit',
      label: `自动 (${Math.ceil(maxRefDurationSec)}s)`,
      alreadyAligned: false,
      reason: 'combined_limit_exceeded',
      message: '参考视频总时长已超出模型联合上限',
    }
  }
  const modelMax = positiveOptions[positiveOptions.length - 1]
  const alignedDuration = admissible.find((val) => val >= maxRefDurationSec - DURATION_ROUND_TOLERANCE)
    ?? admissible[admissible.length - 1]
  const clamped = alignedDuration < maxRefDurationSec - DURATION_ROUND_TOLERANCE
  const clampedBy = !clamped
    ? null
    : (combinedRemaining < modelMax - DURATION_ALIGN_EPS ? 'combined_limit' : 'model_max')
  return {
    available: true,
    disabled: false,
    targetDuration: alignedDuration,
    maxRefDurationSec,
    clamped,
    clampedBy,
    label: `自动 (${alignedDuration}s)`,
    alreadyAligned: Number.isFinite(currentNumeric) && currentNumeric === alignedDuration,
  }
}

function roundDynamicPoints(raw) {
  if (raw >= 10) return Math.round(raw)
  if (raw >= 1) return Math.round(raw * 10) / 10
  return Math.round(raw * 100) / 100
}

function formatDynamicPointsText(raw) {
  if (!Number.isFinite(raw) || raw < 0) return ''
  if (raw === 0) return '0'
  const rounded = roundDynamicPoints(raw)
  if (rounded === 0 && raw > 0) return '<0.01'
  if (rounded >= 10) return String(Math.round(rounded))
  if (rounded >= 1) return Number(rounded.toFixed(1)).toString()
  return Number(rounded.toFixed(2)).toString()
}

function clampImageQuantity(count) {
  const parsed = Number.parseInt(String(count ?? 1), 10)
  if (!Number.isFinite(parsed) || parsed < 1) return 1
  return Math.min(4, parsed)
}

function normalizeFiniteNonNegative(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function matchTierDimensions(when, dimensions) {
  if (!when || typeof when !== 'object') return true
  for (const [rawKey, expectedRaw] of Object.entries(when)) {
    const key = rawKey.toLowerCase()
    const expected = String(expectedRaw ?? '').trim().toLowerCase()
    if (!expected) continue
    let actual
    if (key === 'resolution') actual = dimensions.resolution
    else if (key === 'quality') actual = dimensions.quality
    else if (key === 'size') actual = dimensions.size
    else if (key === 'generate_audio' || key === 'sound') actual = dimensions.sound
    else continue
    if (actual === undefined || actual === null || actual === '') continue
    if (String(actual).trim().toLowerCase() !== expected) return false
  }
  return true
}

/**
 * Derive real-time generation points estimate solely from Hub-published catalog pricing.
 * Returns null for missing pricing, BYOK, per_token, or unquoted dynamic expressions.
 * @param {{
 *   pricing?: Record<string, any> | null,
 *   capability?: 'image' | 'video' | 'audio' | string,
 *   duration?: number | string | null,
 *   resolution?: string | null,
 *   quality?: string | null,
 *   size?: string | null,
 *   sound?: boolean | string | null,
 *   count?: number | string | null,
 * }} [input]
 */
export function estimateDynamicGenerationPoints(input = {}) {
  const pricing = input?.pricing
  if (!pricing || typeof pricing !== 'object') return null
  if (pricing.billingMode === 'per_token' || pricing.quoteKind === 'token' || pricing.billingMode === 'payg') {
    return null
  }

  const capability = typeof input?.capability === 'string' ? input.capability : 'image'
  const isPerSecond = capability === 'video' && (pricing.billingMode === 'per_second' || pricing.quoteUnit === 'second')
  const rawDuration = input?.duration === undefined || input?.duration === null || input?.duration === ''
    ? Number.NaN
    : Number(input.duration)
  const isAutoDuration = rawDuration === -1 || input?.duration === 'auto' || input?.duration === '-1'
  const hasPositiveDuration = Number.isFinite(rawDuration) && rawDuration > 0

  const soundDim = typeof input?.sound === 'boolean'
    ? String(input.sound)
    : (typeof input?.sound === 'string' && input.sound.trim() ? input.sound.trim().toLowerCase() : undefined)
  const dimensions = {
    resolution: typeof input?.resolution === 'string' && input.resolution.trim() ? input.resolution.trim() : undefined,
    quality: typeof input?.quality === 'string' && input.quality.trim() ? input.quality.trim() : undefined,
    size: typeof input?.size === 'string' && input.size.trim() ? input.size.trim() : undefined,
    sound: soundDim,
  }
  const hasSuppliedDimension = Object.values(dimensions).some((v) => v !== undefined)

  if (pricing.quoteKind === 'tiered' && Array.isArray(pricing.tiers) && pricing.tiers.length > 0) {
    let matched = pricing.tiers.filter((tier) => tier && typeof tier === 'object' && matchTierDimensions(tier.when, dimensions))
    if (matched.length === 0) {
      if (hasSuppliedDimension) return null
      matched = pricing.tiers.filter((tier) => tier && typeof tier === 'object')
    }
    const perUnitValues = matched
      .map((tier) => {
        const unitUsd = normalizeFiniteNonNegative(tier.unitUsd)
        if (unitUsd !== null) return unitUsd * USD_TO_POINTS_RATE
        const tierPts = normalizeFiniteNonNegative(tier.points)
        if (tierPts !== null) return isPerSecond ? tierPts / POINTS_REFERENCE_SECONDS : tierPts
        return null
      })
      .filter((v) => v !== null)
    if (perUnitValues.length === 0) return null

    if (isPerSecond) {
      if (isAutoDuration) {
        const minRaw = Math.min(...perUnitValues)
        const maxRaw = Math.max(...perUnitValues)
        if (minRaw === maxRaw) {
          return {
            kind: 'rate',
            points: roundDynamicPoints(minRaw),
            text: formatDynamicPointsText(minRaw),
            unitSuffix: '/秒',
            billingMode: 'per_second',
          }
        }
        return {
          kind: 'rate',
          points: null,
          range: { min: roundDynamicPoints(minRaw), max: roundDynamicPoints(maxRaw) },
          text: `${formatDynamicPointsText(minRaw)}–${formatDynamicPointsText(maxRaw)}`,
          unitSuffix: '/秒',
          billingMode: 'per_second',
        }
      }
      if (!hasPositiveDuration) return null
      const minTotal = Math.min(...perUnitValues) * rawDuration
      const maxTotal = Math.max(...perUnitValues) * rawDuration
      if (minTotal === maxTotal) {
        return {
          kind: 'exact',
          points: roundDynamicPoints(minTotal),
          text: formatDynamicPointsText(minTotal),
          unitSuffix: '',
          billingMode: 'per_second',
          durationSec: rawDuration,
        }
      }
      return {
        kind: 'range',
        points: null,
        range: { min: roundDynamicPoints(minTotal), max: roundDynamicPoints(maxTotal) },
        text: `${formatDynamicPointsText(minTotal)}–${formatDynamicPointsText(maxTotal)}`,
        unitSuffix: '',
        billingMode: 'per_second',
        durationSec: rawDuration,
      }
    }

    const quantity = capability === 'image' ? clampImageQuantity(input?.count) : 1
    const minTotal = Math.min(...perUnitValues) * quantity
    const maxTotal = Math.max(...perUnitValues) * quantity
    if (minTotal === maxTotal) {
      return {
        kind: 'exact',
        points: roundDynamicPoints(minTotal),
        text: formatDynamicPointsText(minTotal),
        unitSuffix: '',
        billingMode: pricing.billingMode || 'per_task',
      }
    }
    return {
      kind: 'range',
      points: null,
      range: { min: roundDynamicPoints(minTotal), max: roundDynamicPoints(maxTotal) },
      text: `${formatDynamicPointsText(minTotal)}–${formatDynamicPointsText(maxTotal)}`,
      unitSuffix: '',
      billingMode: pricing.billingMode || 'per_task',
    }
  }

  if (isPerSecond) {
    const effUsd = normalizeFiniteNonNegative(pricing.effectiveUnitPriceUsd)
    const unitUsd = normalizeFiniteNonNegative(pricing.unitPriceUsd)
    const ratio = normalizeFiniteNonNegative(pricing.groupRatio)
    const ptsEst = normalizeFiniteNonNegative(pricing.pointsEstimate)
    const ptsPerSec = effUsd !== null
      ? effUsd * USD_TO_POINTS_RATE
      : (unitUsd !== null && ratio !== null
          ? unitUsd * ratio * USD_TO_POINTS_RATE
          : (ptsEst !== null ? ptsEst / POINTS_REFERENCE_SECONDS : null))

    if (ptsPerSec !== null) {
      if (isAutoDuration) {
        return {
          kind: 'rate',
          points: roundDynamicPoints(ptsPerSec),
          text: formatDynamicPointsText(ptsPerSec),
          unitSuffix: '/秒',
          billingMode: 'per_second',
        }
      }
      if (!hasPositiveDuration) return null
      const total = ptsPerSec * rawDuration
      return {
        kind: 'exact',
        points: roundDynamicPoints(total),
        text: formatDynamicPointsText(total),
        unitSuffix: '',
        billingMode: 'per_second',
        durationSec: rawDuration,
      }
    }

    const range = pricing.pointsRange
    if (
      range
      && normalizeFiniteNonNegative(range.min) !== null
      && normalizeFiniteNonNegative(range.max) !== null
    ) {
      if (isAutoDuration) {
        const minRate = range.min / POINTS_REFERENCE_SECONDS
        const maxRate = range.max / POINTS_REFERENCE_SECONDS
        return {
          kind: 'rate',
          points: minRate === maxRate ? roundDynamicPoints(minRate) : null,
          ...(minRate < maxRate ? { range: { min: roundDynamicPoints(minRate), max: roundDynamicPoints(maxRate) } } : {}),
          text: minRate === maxRate
            ? formatDynamicPointsText(minRate)
            : `${formatDynamicPointsText(minRate)}–${formatDynamicPointsText(maxRate)}`,
          unitSuffix: '/秒',
          billingMode: 'per_second',
        }
      }
      if (!hasPositiveDuration) return null
      const minTotal = (range.min / POINTS_REFERENCE_SECONDS) * rawDuration
      const maxTotal = (range.max / POINTS_REFERENCE_SECONDS) * rawDuration
      return {
        kind: minTotal === maxTotal ? 'exact' : 'range',
        points: minTotal === maxTotal ? roundDynamicPoints(minTotal) : null,
        ...(minTotal < maxTotal ? { range: { min: roundDynamicPoints(minTotal), max: roundDynamicPoints(maxTotal) } } : {}),
        text: minTotal === maxTotal
          ? formatDynamicPointsText(minTotal)
          : `${formatDynamicPointsText(minTotal)}–${formatDynamicPointsText(maxTotal)}`,
        unitSuffix: '',
        billingMode: 'per_second',
        durationSec: rawDuration,
      }
    }
    return null
  }

  const fixedPoints = normalizeFiniteNonNegative(pricing.pointsEstimate)
  if (fixedPoints !== null) {
    const quantity = capability === 'image' ? clampImageQuantity(input?.count) : 1
    const total = fixedPoints * quantity
    return {
      kind: 'exact',
      points: roundDynamicPoints(total),
      text: formatDynamicPointsText(total),
      unitSuffix: '',
      billingMode: pricing.billingMode || 'per_task',
    }
  }

  return null
}
