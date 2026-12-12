import { approvedOperationLabel } from '../catalog/contract/operation-label.js'
import { mapLegacyOperation } from '../catalog/contract/legacy-operation-map.js'
import { parseModelAndGroup } from '../catalog/serving/channel-groups.js'

const MAX_OPERATIONS = 20
const MAX_SUGGESTED_GROUPS = 12
const MAX_PARSE_DEPTH = 3
const IGNORED_WRAPPER_CODES = new Set(['ADAPTER_FAILED', 'adapter-failed'])

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function readText(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

/**
 * @param {unknown} value
 * @returns {Record<string, unknown> | undefined}
 */
function asRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : undefined
}

/**
 * @param {unknown} value
 * @returns {unknown}
 */
function parseJsonIfString(value) {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return value
  try {
    return JSON.parse(trimmed)
  } catch {
    return value
  }
}

const ALLOWED_QUOTE_KINDS = new Set(['fixed', 'linear', 'tiered', 'token', 'dynamic'])

/**
 * @param {unknown} raw
 * @returns {{ min: number, max: number } | undefined}
 */
function sanitizeNumericRange(raw) {
  const row = asRecord(raw)
  if (!row) return undefined
  if (typeof row.min === 'number' && Number.isFinite(row.min)
    && typeof row.max === 'number' && Number.isFinite(row.max)) {
    return { min: row.min, max: row.max }
  }
  return undefined
}

/**
 * @param {unknown} raw
 * @returns {Array<{ tier?: string, when: Record<string, string>, unitUsd: number, points: number }> | undefined}
 */
function sanitizePricingTiers(raw) {
  if (!Array.isArray(raw)) return undefined
  const out = []
  for (const item of raw) {
    if (out.length >= 16) break
    const rec = asRecord(item)
    const unitUsd = rec?.unitUsd ?? rec?.unit_usd
    const points = rec?.points
    if (!rec || typeof unitUsd !== 'number' || !Number.isFinite(unitUsd)
      || typeof points !== 'number' || !Number.isFinite(points)) continue
    const whenRow = asRecord(rec.when)
    /** @type {Record<string, string>} */
    const when = {}
    if (whenRow) {
      for (const [k, v] of Object.entries(whenRow)) {
        if (typeof v === 'string' && v.trim()) when[k] = v.trim()
      }
    }
    const tier = readText(rec.tier)
    out.push({ ...(tier ? { tier } : {}), when, unitUsd, points })
  }
  return out.length > 0 ? out : undefined
}

/**
 * @param {unknown} raw
 * @returns {Record<string, number> | undefined}
 */
function sanitizeNumberMap(raw) {
  const row = asRecord(raw)
  if (!row) return undefined
  /** @type {Record<string, number>} */
  const out = {}
  for (const [key, val] of Object.entries(row)) {
    if (Object.keys(out).length >= 16) break
    if (typeof val === 'number' && Number.isFinite(val)) out[key] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/**
 * Normalize a gateway pricing block without fabricating missing numbers.
 *
 * @param {unknown} raw
 * @returns {Record<string, unknown> | undefined}
 */
export function sanitizePricing(raw) {
  const row = asRecord(raw)
  if (!row) return undefined
  /** @type {Record<string, unknown>} */
  const out = {}
  const billingMode = readText(row.billingMode ?? row.billing_mode)
  if (billingMode) out.billingMode = billingMode

  for (const [camel, snake] of [
    ['unitPriceUsd', 'unit_price_usd'],
    ['groupRatio', 'group_ratio'],
    ['pointsEstimate', 'points_estimate'],
    ['effectiveUnitPriceUsd', 'effective_unit_price_usd'],
    ['discountRate', 'discount_rate'],
    ['priceRatio', 'price_ratio'],
    ['sortWeight', 'sort_weight'],
  ]) {
    const candidate = camel in row ? row[camel] : row[snake]
    if (candidate === null) out[camel] = null
    else if (typeof candidate === 'number' && Number.isFinite(candidate)) out[camel] = candidate
  }

  const pointsNote = readText(row.pointsNote ?? row.points_note)
  if (pointsNote) out.pointsNote = pointsNote

  const quoteKind = readText(row.quoteKind ?? row.quote_kind)
  if (quoteKind && ALLOWED_QUOTE_KINDS.has(quoteKind)) out.quoteKind = quoteKind

  const quoteUnit = readText(row.quoteUnit ?? row.quote_unit)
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

/**
 * @param {string} id
 * @param {string | undefined} [rawLabel]
 * @param {string | undefined} [rawLabelEn]
 * @returns {{ id: string, label: string, labelEn?: string }}
 */
function toOperationEntry(id, rawLabel, rawLabelEn) {
  const approved = approvedOperationLabel(id)
  const label = rawLabel || approved || id
  const labelEn = rawLabelEn && rawLabelEn !== label ? rawLabelEn : undefined
  return {
    id,
    label,
    ...(labelEn ? { labelEn } : {}),
  }
}

/**
 * @param {unknown} raw
 * @returns {Array<{ id: string, label: string, labelEn?: string }> | undefined}
 */
function parseOperationsList(raw) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  /** @type {Array<{ id: string, label: string, labelEn?: string }>} */
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_OPERATIONS) break
    if (typeof item === 'string') {
      const id = readText(item)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push(toOperationEntry(id))
      continue
    }
    const row = asRecord(item)
    if (!row) continue
    const id = readText(row.id ?? row.operation ?? row.operation_id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(toOperationEntry(id, readText(row.label), readText(row.labelEn ?? row.label_en)))
  }
  return out.length > 0 ? out : undefined
}

/**
 * @param {unknown} raw
 * @returns {Array<Record<string, unknown>> | undefined}
 */
function parseSuggestedGroupsList(raw) {
  if (!Array.isArray(raw)) return undefined
  const seen = new Set()
  /** @type {Array<Record<string, unknown>>} */
  const out = []
  for (const item of raw) {
    if (out.length >= MAX_SUGGESTED_GROUPS) break
    if (typeof item === 'string') {
      const id = readText(item)
      if (!id || seen.has(id)) continue
      seen.add(id)
      out.push({ id, label: id })
      continue
    }
    const row = asRecord(item)
    if (!row) continue
    const id = readText(row.id ?? row.group ?? row.groupId ?? row.group_id ?? row.wireGroup ?? row.wire_group)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label = readText(row.label ?? row.groupLabel ?? row.group_label) || id
    const wireGroup = readText(row.wireGroup ?? row.wire_group)
    const badge = readText(row.badge)
    const pricing = sanitizePricing(row.pricing)
    const supportedOperations = parseOperationsList(row.supportedOperations ?? row.supported_operations)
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
 * Extract only whitelisted generation metadata fields from a single record object.
 *
 * @param {Record<string, unknown>} src
 * @returns {Record<string, unknown> | undefined}
 */
function extractFromRecord(src) {
  const rawCode = readText(src.code ?? src.errorCode ?? src.error_code)
  const code = rawCode && !IGNORED_WRAPPER_CODES.has(rawCode) ? rawCode : undefined
  const model = readText(src.model ?? src.modelId ?? src.model_id)
  const group = readText(src.group ?? src.groupId ?? src.group_id ?? src.channelGroup ?? src.channel_group)
  const groupLabel = readText(src.groupLabel ?? src.group_label)
  const rawOperation = readText(src.operation ?? src.operationId ?? src.operation_id)
  const operation = rawOperation ? (mapLegacyOperation(rawOperation) || rawOperation) : undefined
  const operationLabel = readText(src.operationLabel ?? src.operation_label) ?? (operation ? approvedOperationLabel(operation) : undefined)
  const supportedOperations = parseOperationsList(src.supportedOperations ?? src.supported_operations)
  const suggestedGroups = parseSuggestedGroupsList(src.suggestedGroups ?? src.suggested_groups)
  const pricing = sanitizePricing(src.pricing)

  const hasStructuredSignal = Boolean(
    model || group || groupLabel || operation || operationLabel
    || supportedOperations || suggestedGroups || pricing,
  )
  if (!hasStructuredSignal) return undefined

  return {
    ...(code && !/\s/.test(code) ? { code: code.slice(0, 80) } : {}),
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
 * Parse companion upstream gateway structured error details from an HTTP error
 * body, task failure body, or wrapped Error/cause chain.
 *
 * @param {unknown} input
 * @param {Set<unknown>} [seen]
 * @param {number} [depth]
 * @returns {Record<string, unknown> | undefined}
 */
export function parseUpstreamStructuredError(input, seen = new Set(), depth = 0) {
  if (input == null || depth > MAX_PARSE_DEPTH) return undefined
  const value = parseJsonIfString(input)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  if (seen.has(value)) return undefined
  seen.add(value)

  const record = /** @type {Record<string, unknown>} */ (value)
  if (value instanceof Error) {
    // Never read top-level wrapper fields (e.g. runtime-kit ADAPTER_FAILED) as
    // gateway JSON; inspect only attached details / body / cause envelopes.
    for (const nested of [record.details, record.errorDetail, record.body, asRecord(record.response)?.body, record.cause]) {
      if (nested !== undefined) {
        const found = parseUpstreamStructuredError(nested, seen, depth + 1)
        if (found) return found
      }
    }
    return undefined
  }

  const errObj = asRecord(parseJsonIfString(record.error))
  const envelopeCodeRaw = readText(errObj?.code ?? errObj?.errorCode ?? errObj?.error_code ?? record.code ?? record.errorCode ?? record.error_code)
  const envelopeCode = envelopeCodeRaw && !IGNORED_WRAPPER_CODES.has(envelopeCodeRaw) && !/\s/.test(envelopeCodeRaw)
    ? envelopeCodeRaw.slice(0, 80)
    : undefined

  for (const candidate of [
    errObj?.details,
    record.details,
    errObj,
    record,
  ]) {
    const candidateObj = asRecord(parseJsonIfString(candidate))
    if (!candidateObj) continue
    const extracted = extractFromRecord(candidateObj)
    if (extracted) {
      return !extracted.code && envelopeCode
        ? { code: envelopeCode, ...extracted }
        : extracted
    }
  }

  for (const nested of [record.body, record.data, record.cause, asRecord(record.response)?.body]) {
    if (nested !== undefined) {
      const found = parseUpstreamStructuredError(nested, seen, depth + 1)
      if (found) return found
    }
  }
  return undefined
}

/**
 * @param {unknown} row
 * @returns {boolean}
 */
function isByokGroupRow(row) {
  const rec = asRecord(row)
  if (!rec) return false
  const id = typeof rec.id === 'string' ? rec.id.toLowerCase().trim() : ''
  const wire = typeof rec.wireGroup === 'string' ? rec.wireGroup.toLowerCase().trim() : ''
  return id.startsWith('byok-') || wire.startsWith('byok-') || rec.sourceType === 'byok'
}

/**
 * @param {Array<Record<string, unknown>>} operations
 * @returns {Array<{ id: string, label: string, labelEn?: string }>}
 */
function toContractOperationEntries(operations) {
  const seen = new Set()
  /** @type {Array<{ id: string, label: string, labelEn?: string }>} */
  const out = []
  for (const op of operations) {
    if (!op || op.listed === false) continue
    const id = readText(op.id)
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(toOperationEntry(id, readText(op.label), readText(op.labelEn)))
    if (out.length >= MAX_OPERATIONS) break
  }
  return out
}

/**
 * Resolve supported operations for one group row from contractModel / effectiveVideoOperations / constraints.
 *
 * @param {Record<string, unknown> | undefined} contractModel
 * @param {Record<string, unknown> | undefined} groupRow
 * @returns {{ entries: Array<{ id: string, label: string, labelEn?: string }>, rawOperations: Array<Record<string, unknown>> }}
 */
function resolveGroupOperations(contractModel, groupRow) {
  const effectiveMap = asRecord(contractModel?.effectiveVideoOperations)
  const wireKey = readText(groupRow?.wireGroup) || readText(groupRow?.id)
  if (effectiveMap && wireKey && Array.isArray(effectiveMap[wireKey])) {
    const rawOps = effectiveMap[wireKey].filter((op) => op && op.listed !== false)
    return { entries: toContractOperationEntries(rawOps), rawOperations: rawOps }
  }

  const baseOps = Array.isArray(contractModel?.operations)
    ? contractModel.operations.filter((op) => op && op.listed !== false)
    : []
  const constraints = asRecord(groupRow?.constraints)
  if (constraints && Array.isArray(constraints.operations)) {
    const allowed = new Set(
      constraints.operations
        .map((item) => readText(item))
        .filter(Boolean)
        .map((item) => mapLegacyOperation(item) || item),
    )
    const filtered = baseOps.filter((op) => {
      if (allowed.has(op.id)) return true
      return Array.isArray(op.aliases) && op.aliases.some((alias) => allowed.has(mapLegacyOperation(alias) || alias))
    })
    if (filtered.length > 0 || baseOps.length > 0) {
      return { entries: toContractOperationEntries(filtered), rawOperations: filtered }
    }
    const fallbackEntries = [...allowed].map((id) => toOperationEntry(id))
    return { entries: fallbackEntries, rawOperations: [] }
  }

  return { entries: toContractOperationEntries(baseOps), rawOperations: baseOps }
}

/**
 * @param {Record<string, unknown> | undefined} contractModel
 * @param {Record<string, unknown> | undefined} groupRow
 * @param {string} targetOperation
 * @returns {boolean}
 */
function groupSupportsOperation(contractModel, groupRow, targetOperation) {
  const { entries, rawOperations } = resolveGroupOperations(contractModel, groupRow)
  if (rawOperations.some((op) => op.id === targetOperation || (Array.isArray(op.aliases) && op.aliases.includes(targetOperation)))) {
    return true
  }
  if (entries.some((op) => op.id === targetOperation)) return true
  const hasExplicitGroupFilter = Boolean(
    asRecord(groupRow?.constraints)?.operations !== undefined
    || asRecord(contractModel?.effectiveVideoOperations),
  )
  return !hasExplicitGroupFilter && entries.length === 0
}

/**
 * @param {unknown[]} groups
 * @param {string | undefined} target
 * @returns {Record<string, unknown> | undefined}
 */
function findMatchingGroup(groups, target) {
  const needle = readText(target)?.toLowerCase()
  if (!needle) return undefined
  return groups.find((candidate) => {
    const rec = asRecord(candidate)
    if (!rec) return false
    const id = readText(rec.id)?.toLowerCase()
    const wire = readText(rec.wireGroup)?.toLowerCase()
    return id === needle || wire === needle
  })
}

/**
 * Build canonical structured generation error details from hub catalog truth
 * plus any structured upstream gateway metadata.
 *
 * @param {{
 *   code?: string,
 *   modelId?: string,
 *   group?: string,
 *   operation?: string,
 *   contractModel?: Record<string, unknown>,
 *   channelGroups?: Array<Record<string, unknown>>,
 *   upstreamDetails?: Record<string, unknown>,
 * }} args
 * @returns {Record<string, unknown> | undefined}
 */
export function buildHubGenerationErrorDetail(args) {
  const upstream = asRecord(args.upstreamDetails)
  const parsedModel = parseModelAndGroup(readText(upstream?.model) || readText(args.modelId) || '')
  const model = readText(args.contractModel?.id) || readText(parsedModel.modelId) || readText(args.modelId)
  const rawGroup = readText(upstream?.group) || readText(args.group) || readText(parsedModel.group)
  const rawOp = readText(upstream?.operation) || readText(args.operation)
  const canonicalOp = rawOp ? (mapLegacyOperation(rawOp) || rawOp) : undefined
  const rawUpstreamCode = readText(upstream?.code)
  const rawArgCode = readText(args.code)
  const code = (rawUpstreamCode && !IGNORED_WRAPPER_CODES.has(rawUpstreamCode) ? rawUpstreamCode : undefined)
    || (rawArgCode && !IGNORED_WRAPPER_CODES.has(rawArgCode) ? rawArgCode : undefined)

  const officialGroups = Array.isArray(args.channelGroups)
    ? args.channelGroups.filter((row) => asRecord(row) && row.enabled !== false && !isByokGroupRow(row))
    : []

  const noActiveLine = code === 'unknown-group' || code === 'line_selection_required' || code === 'line_capability_changed'
  const currentGroupRow = findMatchingGroup(officialGroups, rawGroup)

  const currentOps = currentGroupRow
    ? resolveGroupOperations(args.contractModel, currentGroupRow).entries
    : (officialGroups.length === 0 && args.contractModel
        ? resolveGroupOperations(args.contractModel, undefined).entries
        : [])
  const supportedOperations = Array.isArray(upstream?.supportedOperations) && upstream.supportedOperations.length > 0
    ? upstream.supportedOperations
    : (currentOps.length > 0 ? currentOps : undefined)

  /** @type {Array<Record<string, unknown>>} */
  let suggestedGroups = []
  if (Array.isArray(upstream?.suggestedGroups) && upstream.suggestedGroups.length > 0) {
    suggestedGroups = upstream.suggestedGroups.map((entry) => {
      const rec = asRecord(entry) ?? {}
      const catalogMatch = findMatchingGroup(officialGroups, readText(rec.id) || readText(rec.wireGroup))
      if (!catalogMatch) return rec
      const catalogPricing = sanitizePricing(catalogMatch.pricing)
      const catalogOps = resolveGroupOperations(args.contractModel, catalogMatch).entries
      return {
        ...rec,
        label: readText(rec.label) && rec.label !== rec.id
          ? rec.label
          : (readText(catalogMatch.label) || rec.label || catalogMatch.id),
        ...(readText(catalogMatch.wireGroup) && !rec.wireGroup ? { wireGroup: catalogMatch.wireGroup } : {}),
        ...(readText(catalogMatch.badge) && !rec.badge ? { badge: catalogMatch.badge } : {}),
        ...(catalogMatch.default === true ? { default: true } : {}),
        ...(!rec.pricing && catalogPricing ? { pricing: catalogPricing } : {}),
        ...(!rec.supportedOperations && catalogOps.length > 0 ? { supportedOperations: catalogOps } : {}),
      }
    })
  } else {
    const rawGroupLower = rawGroup?.toLowerCase()
    const currentIdLower = readText(currentGroupRow?.id)?.toLowerCase()
    const currentWireLower = readText(currentGroupRow?.wireGroup)?.toLowerCase()
    for (const row of officialGroups) {
      if (suggestedGroups.length >= MAX_SUGGESTED_GROUPS) break
      const rowIdLower = readText(row.id)?.toLowerCase()
      const rowWireLower = readText(row.wireGroup)?.toLowerCase()
      if (!noActiveLine && (
        (currentIdLower && rowIdLower === currentIdLower)
        || (currentWireLower && rowWireLower === currentWireLower)
        || (rawGroupLower && (rowIdLower === rawGroupLower || rowWireLower === rawGroupLower))
      )) {
        continue
      }
      if (canonicalOp && !groupSupportsOperation(args.contractModel, row, canonicalOp)) {
        continue
      }
      const pricing = sanitizePricing(row.pricing)
      const rowOps = resolveGroupOperations(args.contractModel, row).entries
      suggestedGroups.push({
        id: row.id,
        label: readText(row.label) || String(row.id),
        ...(readText(row.wireGroup) ? { wireGroup: row.wireGroup } : {}),
        ...(readText(row.badge) ? { badge: row.badge } : {}),
        ...(row.default === true ? { default: true } : {}),
        ...(pricing ? { pricing } : {}),
        ...(rowOps.length > 0 ? { supportedOperations: rowOps } : {}),
      })
    }
  }

  const groupLabel = readText(upstream?.groupLabel) || readText(currentGroupRow?.label)
  const matchedContractOp = canonicalOp && Array.isArray(args.contractModel?.operations)
    ? args.contractModel.operations.find((op) => op && op.listed !== false && op.id === canonicalOp)
    : undefined
  const operationLabel = readText(upstream?.operationLabel)
    || readText(matchedContractOp?.label)
    || (canonicalOp ? approvedOperationLabel(canonicalOp) : undefined)
  const pricing = sanitizePricing(upstream?.pricing ?? currentGroupRow?.pricing)

  const resolvedGroup = readText(upstream?.group) || readText(currentGroupRow?.id) || rawGroup
  const hasMeaningfulField = Boolean(
    model || resolvedGroup || groupLabel || canonicalOp || operationLabel
    || supportedOperations?.length || suggestedGroups.length || pricing,
  )
  if (!hasMeaningfulField) return undefined

  return {
    ...(code ? { code } : {}),
    ...(model ? { model } : {}),
    ...(resolvedGroup ? { group: resolvedGroup } : {}),
    ...(groupLabel ? { groupLabel } : {}),
    ...(canonicalOp ? { operation: canonicalOp } : {}),
    ...(operationLabel ? { operationLabel } : {}),
    ...(supportedOperations && supportedOperations.length > 0 ? { supportedOperations } : {}),
    ...(suggestedGroups.length > 0 ? { suggestedGroups } : {}),
    ...(pricing ? { pricing } : {}),
  }
}

/**
 * Attach structured generation error detail onto an existing Error / OmnimuxError
 * without disturbing existing keys (`guardCode`, `field`, `slot`, `diagnostics`, etc.).
 *
 * @template T
 * @param {T} error
 * @param {Record<string, unknown> | undefined} detail
 * @returns {T}
 */
const PRESERVED_ADMISSION_DETAIL_KEYS = ['guardCode', 'modelId', 'operationId', 'field', 'slot', 'diagnostics', 'reason', 'suggestedAction', 'suggestedModels']

export function attachGenerationErrorDetail(error, detail) {
  if (!detail || !error || typeof error !== 'object') return error
  const target = /** @type {{ details?: unknown }} */ (error)
  const existing = asRecord(target.details)
  if (!existing) {
    target.details = { ...detail }
    return error
  }
  /** @type {Record<string, unknown>} */
  const preserved = {}
  for (const key of PRESERVED_ADMISSION_DETAIL_KEYS) {
    if (existing[key] !== undefined) preserved[key] = existing[key]
  }
  target.details = { ...preserved, ...detail }
  return error
}
