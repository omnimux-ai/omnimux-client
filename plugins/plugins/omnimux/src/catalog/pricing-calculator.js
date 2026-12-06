/**
 * OmniMux points derivation from the gateway snapshot (P1b).
 *
 * Single source of truth for turning the gateway's own numbers — per-model
 * billing and the per-line group ratio — into platform credits/points:
 *
 *   1 USD = 10 Points (1 Point = $0.10 USD).
 *
 * There is deliberately NO local price table here. The hand-copied baselines
 * that used to live in this file drifted from the gateway and made the hub
 * quote prices nobody charged; every number now comes from the snapshot the
 * runtime already fetches (P1a). When the gateway bills by an expression, or by
 * reported tokens, no comparable number exists — the caller marks the line as
 * "无法比对" instead of inventing one.
 */

import { resolveCurrentSnapshot } from './cloud/current.js'
import { findSnapshotModel, snapshotGroupRatio } from './cloud/view.js'

export const USD_TO_POINTS_RATE = 10

/**
 * Points are quoted on a 5-second reference package for per-second billing.
 * It is a comparison baseline, not a product rule (the diff uses the same one).
 */
export const POINTS_REFERENCE_SECONDS = 5

/** Why a line has no comparable points estimate. */
export const PRICE_COMPARISON_UNAVAILABLE = Object.freeze({
  EXPR: '网关按计费表达式计价，无法逐项比对',
  PER_TOKEN: '网关按词元用量计价，无法给出固定积分预估',
  MISSING: '网关未公布可推导的单价或分组倍率',
  DYNAMIC: '网关按动态表达式计价，请以提交前报价为准',
})

const PER_TASK_QUOTE_UNITS = new Set(['request', 'image', 'count', 'credit'])

/** @param {unknown} value */
function text(value) {
  return typeof value === 'string' ? value.trim() : ''
}

/** @param {unknown} value @returns {number|null} */
function finiteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

/** @param {unknown} value @returns {number|null} */
function nonNegativeFiniteNumber(value) {
  const num = finiteNumber(value)
  return num !== null && num >= 0 ? num : null
}

/** @param {Record<string, unknown>} a @param {Record<string, unknown>} b */
function sameWhen(a, b) {
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length || keysA.length === 0) return false
  return keysA.every((k) => String(a[k] ?? '').trim().toLowerCase() === String(b[k] ?? '').trim().toLowerCase())
}

/** @param {unknown} value @returns {Record<string, unknown>} */
function objectOrEmpty(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
}

/** @param {number} value */
function round2(value) {
  return Math.round(value * 100) / 100
}

/** @param {unknown} value */
function usd(value) {
  const parsed = finiteNumber(value)
  return parsed === null ? '?' : parsed.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
}

/** @param {unknown} value */
function points(value) {
  const parsed = finiteNumber(value)
  return parsed === null ? '?' : String(parsed)
}

/**
 * Derive hub billing mode from a structured `billing_quote` when present.
 * Returns `null` when the quote omits unit hints (e.g. `dynamic`), allowing
 * callers to fall back to `contract.billing.unit` / `quota_type`.
 *
 * @param {unknown} billingQuote
 * @returns {'per_second'|'per_task'|'per_token'|null}
 */
function quoteBillingMode(billingQuote) {
  const quote = objectOrEmpty(billingQuote)
  const kind = text(quote.kind)
  const unit = text(quote.unit)
  if (kind === 'token' || unit === '1m_tokens') return 'per_token'
  if (unit === 'second') return 'per_second'
  if (kind === 'fixed' || PER_TASK_QUOTE_UNITS.has(unit)) return 'per_task'
  return null
}

/**
 * How the gateway charges for one model, expressed in the hub's billing-mode
 * vocabulary. Read from the gateway's own fields only:
 *
 *   - the structured `billing_quote` when present;
 *   - the gateway contract's `billing.unit` when it publishes one
 *     (`per_image` / `per_request` are the gateway's names for a per-call fixed price);
 *   - otherwise `quota_type`, where 1 means a fixed per-call price and 0 means
 *     a ratio applied to reported token usage.
 *
 * Returns `null` when the gateway says nothing usable, so the caller can mark
 * the line as uncomparable instead of guessing.
 *
 * @param {unknown} snapshotModel
 * @returns {'per_second'|'per_task'|'per_token'|null}
 */
export function gatewayBillingMode(snapshotModel) {
  const model = objectOrEmpty(snapshotModel)
  const fromQuote = quoteBillingMode(model.billingQuote)
  if (fromQuote) return fromQuote
  const contract = objectOrEmpty(model.contract)
  const unit = text(objectOrEmpty(contract.billing).unit)
  if (unit === 'per_second') return 'per_second'
  if (unit === 'per_task' || unit === 'per_image' || unit === 'per_request') return 'per_task'
  if (unit === 'per_token') return 'per_token'
  const quotaType = finiteNumber(model.billing?.quotaType)
  if (quotaType === 1) return 'per_task'
  if (quotaType === 0) return 'per_token'
  return null
}

/** The gateway's per-model base price in USD, or `null` when it publishes none. */
export function gatewayUnitPriceUsd(snapshotModel) {
  const model = objectOrEmpty(snapshotModel)
  const quote = objectOrEmpty(model.billingQuote)
  if (Object.keys(quote).length > 0) {
    return nonNegativeFiniteNumber(quote.base_usd ?? quote.baseUsd)
  }
  return nonNegativeFiniteNumber(objectOrEmpty(model.billing).modelPrice)
}

/** The gateway's billing expression for a model, or `''`. */
export function gatewayBillingExpr(snapshotModel) {
  return text(objectOrEmpty(objectOrEmpty(snapshotModel).billing).expr)
}

/** @param {Record<string, unknown>} tierWhen @param {Record<string, unknown>} dimensions */
function tierMatchesDimensions(tierWhen, dimensions) {
  for (const [key, expectedRaw] of Object.entries(dimensions)) {
    if (expectedRaw === undefined || expectedRaw === null || expectedRaw === '') continue
    const actualRaw = tierWhen[key]
    if (actualRaw === undefined || actualRaw === null) return false
    if (String(actualRaw).trim().toLowerCase() !== String(expectedRaw).trim().toLowerCase()) return false
  }
  return true
}

/** @param {Record<string, unknown>} rates */
function formatTokenRatesNote(rates) {
  const inputRate = finiteNumber(rates.input_usd_per_1m)
  const outputRate = finiteNumber(rates.output_usd_per_1m)
  if (inputRate !== null && outputRate !== null) {
    return `按词元计费，输入 $${usd(inputRate)} / 输出 $${usd(outputRate)} / 1M`
  }
  if (inputRate !== null) {
    return `按词元计费，输入 $${usd(inputRate)} / 1M`
  }
  return PRICE_COMPARISON_UNAVAILABLE.PER_TOKEN
}

/**
 * Resolve structured pricing details from the gateway's `billing_quote` (§6.8).
 *
 * Looks up `groups[wireGroup]` when available (and matching `groupRatio`), and
 * falls back to scaling top-level `base_usd` / `tiers` / `token_rates` by `ratio`.
 *
 * @param {unknown} billingQuote
 * @param {{
 *   wireGroup?: string,
 *   groupRatio?: number|null,
 *   dimensions?: Record<string, unknown>,
 *   baselineSeconds?: number,
 * }} [opts]
 */
export function resolveBillingQuote(billingQuote, opts = {}) {
  const quote = objectOrEmpty(billingQuote)
  const kind = text(quote.kind)
  if (!kind) return null

  const unit = text(quote.unit)
  const billingMode = quoteBillingMode(quote)
  const groupsMap = objectOrEmpty(quote.groups)
  const wireGroup = text(opts.wireGroup)
  const groupEntry = wireGroup && Object.hasOwn(groupsMap, wireGroup) ? objectOrEmpty(groupsMap[wireGroup]) : null
  const groupEntryRatio = groupEntry ? nonNegativeFiniteNumber(groupEntry.ratio) : null
  const callerSuppliedRatio = opts.groupRatio !== undefined && opts.groupRatio !== null && opts.groupRatio !== ''
  const explicitRatio = callerSuppliedRatio ? nonNegativeFiniteNumber(opts.groupRatio) : null
  const invalidExplicitRatio = callerSuppliedRatio && explicitRatio === null
  const ratio = invalidExplicitRatio ? null : (explicitRatio ?? groupEntryRatio)
  const usePrecomputedGroup = Boolean(
    !invalidExplicitRatio
    && groupEntry
    && (!callerSuppliedRatio || (groupEntryRatio !== null && explicitRatio !== null && Math.abs(explicitRatio - groupEntryRatio) < 1e-12)),
  )
  const baselineSeconds = nonNegativeFiniteNumber(opts.baselineSeconds) ?? POINTS_REFERENCE_SECONDS
  const secondsMultiplier = unit === 'second' ? baselineSeconds : 1
  const baseUsd = nonNegativeFiniteNumber(quote.base_usd ?? quote.baseUsd)

  if (kind === 'fixed' || kind === 'linear') {
    const groupUnitUsd = usePrecomputedGroup ? nonNegativeFiniteNumber(groupEntry?.unit_usd) : null
    const effectiveUnitPriceUsd = invalidExplicitRatio
      ? null
      : (groupUnitUsd !== null
          ? groupUnitUsd
          : (baseUsd !== null && ratio !== null ? baseUsd * ratio : null))
    const pointsEstimate = effectiveUnitPriceUsd !== null
      ? round2(effectiveUnitPriceUsd * secondsMultiplier * USD_TO_POINTS_RATE)
      : null
    return {
      quoteKind: kind,
      ...(unit ? { quoteUnit: unit } : {}),
      billingMode: billingMode ?? (kind === 'fixed' ? 'per_task' : 'per_task'),
      groupRatio: ratio,
      baseUsd,
      effectiveUnitPriceUsd,
      pointsEstimate,
      ...(pointsEstimate === null ? { pointsNote: PRICE_COMPARISON_UNAVAILABLE.MISSING } : {}),
    }
  }

  if (kind === 'tiered') {
    const rawGroupTiers = usePrecomputedGroup && Array.isArray(groupEntry?.tiers) ? groupEntry.tiers : null
    const rawBaseTiers = Array.isArray(quote.tiers) ? quote.tiers : []
    const resolvedTierEntries = invalidExplicitRatio
      ? []
      : rawGroupTiers
        ? rawGroupTiers
          .map((entry) => {
            const item = objectOrEmpty(entry)
            const unitUsd = nonNegativeFiniteNumber(item.unit_usd)
            if (unitUsd === null) return null
            const when = objectOrEmpty(item.when)
            const matchingBase = rawBaseTiers.find((candidate) => sameWhen(objectOrEmpty(candidate?.when), when))
            const tierBaseUsd = matchingBase ? nonNegativeFiniteNumber(matchingBase.base_usd) : null
            return {
              tierObj: {
                ...(text(item.tier) ? { tier: text(item.tier) } : {}),
                when,
                unitUsd,
                points: round2(unitUsd * secondsMultiplier * USD_TO_POINTS_RATE),
              },
              tierBaseUsd,
            }
          })
          .filter(Boolean)
        : rawBaseTiers
          .map((entry) => {
            const item = objectOrEmpty(entry)
            const tierBaseUsd = nonNegativeFiniteNumber(item.base_usd)
            if (tierBaseUsd === null || ratio === null) return null
            const unitUsd = tierBaseUsd * ratio
            return {
              tierObj: {
                ...(text(item.tier) ? { tier: text(item.tier) } : {}),
                when: objectOrEmpty(item.when),
                unitUsd,
                points: round2(unitUsd * secondsMultiplier * USD_TO_POINTS_RATE),
              },
              tierBaseUsd,
            }
          })
          .filter(Boolean)
    const resolvedTiers = resolvedTierEntries.map((entry) => entry.tierObj)

    const dimensions = objectOrEmpty(opts.dimensions)
    const hasDimensionFilter = Object.values(dimensions).some((v) => v !== undefined && v !== null && v !== '')
    const matchedEntries = hasDimensionFilter
      ? resolvedTierEntries.filter((entry) => tierMatchesDimensions(entry.tierObj.when, dimensions))
      : resolvedTierEntries
    const matchedTiers = matchedEntries.map((entry) => entry.tierObj)

    if (matchedTiers.length === 0) {
      return {
        quoteKind: kind,
        ...(unit ? { quoteUnit: unit } : {}),
        billingMode,
        groupRatio: ratio,
        baseUsd,
        tiers: resolvedTiers,
        pointsEstimate: null,
        pointsNote: PRICE_COMPARISON_UNAVAILABLE.MISSING,
      }
    }

    const ptsValues = matchedTiers.map((t) => t.points)
    const usdValues = matchedTiers.map((t) => t.unitUsd)
    const baseUsdValues = matchedEntries.map((e) => e.tierBaseUsd).filter((v) => v !== null)
    const allHaveBaseUsd = baseUsdValues.length === matchedEntries.length && baseUsdValues.length > 0
    const minPoints = Math.min(...ptsValues)
    const maxPoints = Math.max(...ptsValues)
    const minUsd = Math.min(...usdValues)
    const maxUsd = Math.max(...usdValues)
    const minBaseUsd = allHaveBaseUsd ? Math.min(...baseUsdValues) : null
    const maxBaseUsd = allHaveBaseUsd ? Math.max(...baseUsdValues) : null
    if (minPoints === maxPoints) {
      return {
        quoteKind: kind,
        ...(unit ? { quoteUnit: unit } : {}),
        billingMode,
        groupRatio: ratio,
        baseUsd,
        ...(minBaseUsd !== null && minBaseUsd === maxBaseUsd ? { matchedTierBaseUsd: minBaseUsd } : {}),
        tiers: resolvedTiers,
        effectiveUnitPriceUsd: minUsd,
        pointsEstimate: minPoints,
      }
    }
    return {
      quoteKind: kind,
      ...(unit ? { quoteUnit: unit } : {}),
      billingMode,
      groupRatio: ratio,
      baseUsd,
      tiers: resolvedTiers,
      pointsEstimate: null,
      pointsRange: { min: minPoints, max: maxPoints },
      unitPriceRangeUsd: { min: minUsd, max: maxUsd },
      ...(minBaseUsd !== null && maxBaseUsd !== null
        ? { baseUnitPriceRangeUsd: { min: minBaseUsd, max: maxBaseUsd } }
        : {}),
      pointsNote: `≈${minPoints}–${maxPoints} 积分`,
    }
  }

  if (kind === 'token') {
    const rawGroupRates = usePrecomputedGroup && groupEntry?.token_rates ? objectOrEmpty(groupEntry.token_rates) : null
    const rawBaseRates = objectOrEmpty(quote.token_rates)
    /** @type {Record<string, number>|null} */
    let tokenRates = null
    if (!invalidExplicitRatio && rawGroupRates && Object.keys(rawGroupRates).length > 0) {
      tokenRates = {}
      for (const [k, v] of Object.entries(rawGroupRates)) {
        const num = nonNegativeFiniteNumber(v)
        if (num !== null) tokenRates[k] = num
      }
    } else if (!invalidExplicitRatio && Object.keys(rawBaseRates).length > 0 && ratio !== null) {
      tokenRates = {}
      for (const [k, v] of Object.entries(rawBaseRates)) {
        const num = nonNegativeFiniteNumber(v)
        if (num !== null) tokenRates[k] = num * ratio
      }
    }
    return {
      quoteKind: kind,
      ...(unit ? { quoteUnit: unit } : {}),
      billingMode: 'per_token',
      groupRatio: ratio,
      baseUsd,
      ...(tokenRates && Object.keys(tokenRates).length > 0 ? { tokenRates } : {}),
      pointsEstimate: null,
      pointsNote: tokenRates && Object.keys(tokenRates).length > 0
        ? formatTokenRatesNote(tokenRates)
        : PRICE_COMPARISON_UNAVAILABLE.MISSING,
    }
  }

  return {
    quoteKind: kind,
    ...(unit ? { quoteUnit: unit } : {}),
    billingMode,
    groupRatio: ratio,
    baseUsd,
    pointsEstimate: null,
    pointsNote: PRICE_COMPARISON_UNAVAILABLE.DYNAMIC,
  }
}

/**
 * Reproduce the hub's points estimate from the gateway's own numbers.
 *
 * Returns `null` whenever the two sides are not comparable: an expression
 * without `billing_quote` overrides `model_price` upstream, tiered quotes with
 * multiple unmatched prices use `pointsRange`, token billing has no fixed package,
 * and a missing unit price or group ratio cannot be derived.
 *
 * @param {{
 *   billing?: object,
 *   billingQuote?: object,
 *   wireGroup?: string,
 *   dimensions?: Record<string, unknown>,
 *   billingMode?: string|null,
 *   groupRatio?: number|null,
 *   baselineSeconds?: number,
 * }} input
 * @returns {number|null}
 */
export function estimatePointsFromGateway(input = {}) {
  if (input.billingQuote && typeof input.billingQuote === 'object') {
    const resolved = resolveBillingQuote(input.billingQuote, {
      wireGroup: input.wireGroup,
      groupRatio: input.groupRatio,
      dimensions: input.dimensions,
      baselineSeconds: input.baselineSeconds,
    })
    return resolved ? resolved.pointsEstimate : null
  }
  const billing = objectOrEmpty(input.billing)
  if (text(billing.expr)) return null
  const modelPrice = nonNegativeFiniteNumber(billing.modelPrice)
  const ratio = nonNegativeFiniteNumber(input.groupRatio)
  if (modelPrice === null || ratio === null) return null
  const baselineSeconds = nonNegativeFiniteNumber(input.baselineSeconds) ?? POINTS_REFERENCE_SECONDS
  if (input.billingMode === 'per_second') {
    return round2(modelPrice * ratio * baselineSeconds * USD_TO_POINTS_RATE)
  }
  if (input.billingMode === 'per_task') return round2(modelPrice * ratio * USD_TO_POINTS_RATE)
  return null
}

/**
 * The pricing block one channel group carries, derived entirely from the
 * snapshot. `pointsEstimate` stays `null` (with a `pointsNote` and optional
 * `pointsRange` explaining why) whenever a single fixed number does not exist.
 *
 * @param {unknown} snapshotModel
 * @param {number|null} groupRatio the gateway's `group_ratio` for this line
 * @param {number|{ wireGroup?: string, baselineSeconds?: number, dimensions?: Record<string, unknown> }} [baselineSecondsOrOpts]
 * @param {{ wireGroup?: string, baselineSeconds?: number, dimensions?: Record<string, unknown> }} [maybeOpts]
 * @returns {{
 *   billingMode: string|null,
 *   unitPriceUsd: number|null,
 *   groupRatio: number|null,
 *   pointsEstimate: number|null,
 *   pointsNote?: string,
 *   quoteKind?: string,
 *   quoteUnit?: string,
 *   effectiveUnitPriceUsd?: number|null,
 *   pointsRange?: { min: number, max: number },
 *   unitPriceRangeUsd?: { min: number, max: number },
 *   tiers?: Array<Record<string, unknown>>,
 *   tokenRates?: Record<string, number>,
 * }}
 */
export function gatewayPricingBlock(
  snapshotModel,
  groupRatio,
  baselineSecondsOrOpts = POINTS_REFERENCE_SECONDS,
  maybeOpts = {},
) {
  const opts = baselineSecondsOrOpts && typeof baselineSecondsOrOpts === 'object'
    ? baselineSecondsOrOpts
    : (maybeOpts && typeof maybeOpts === 'object' ? maybeOpts : {})
  const baselineSeconds = typeof baselineSecondsOrOpts === 'number'
    ? baselineSecondsOrOpts
    : (opts.baselineSeconds ?? POINTS_REFERENCE_SECONDS)
  const model = objectOrEmpty(snapshotModel)
  const billing = objectOrEmpty(model.billing)
  const billingMode = gatewayBillingMode(model)
  const unitPriceUsd = gatewayUnitPriceUsd(model)
  const ratio = nonNegativeFiniteNumber(groupRatio)

  if (model.billingQuote && typeof model.billingQuote === 'object') {
    const resolved = resolveBillingQuote(model.billingQuote, {
      wireGroup: opts.wireGroup,
      groupRatio,
      dimensions: opts.dimensions,
      baselineSeconds,
    })
    if (resolved) {
      /** @type {Record<string, unknown>} */
      const block = {
        billingMode: billingMode ?? resolved.billingMode,
        unitPriceUsd,
        groupRatio: resolved.groupRatio ?? ratio,
        pointsEstimate: resolved.pointsEstimate,
        quoteKind: resolved.quoteKind,
        ...(resolved.quoteUnit ? { quoteUnit: resolved.quoteUnit } : {}),
        ...(resolved.effectiveUnitPriceUsd != null ? { effectiveUnitPriceUsd: resolved.effectiveUnitPriceUsd } : {}),
        ...(resolved.pointsRange ? { pointsRange: resolved.pointsRange } : {}),
        ...(resolved.unitPriceRangeUsd ? { unitPriceRangeUsd: resolved.unitPriceRangeUsd } : {}),
        ...(resolved.tiers ? { tiers: resolved.tiers } : {}),
        ...(resolved.tokenRates ? { tokenRates: resolved.tokenRates } : {}),
      }
      if (block.pointsEstimate === null) {
        block.pointsNote = resolved.pointsNote ?? PRICE_COMPARISON_UNAVAILABLE.MISSING
      }
      return /** @type {any} */ (block)
    }
  }

  const pointsEstimate = estimatePointsFromGateway({ billing, billingMode, groupRatio: ratio, baselineSeconds })
  /** @type {Record<string, unknown>} */
  const block = {
    billingMode,
    unitPriceUsd,
    groupRatio: ratio,
    pointsEstimate,
  }
  if (pointsEstimate === null) {
    block.pointsNote = text(billing.expr)
      ? PRICE_COMPARISON_UNAVAILABLE.EXPR
      : billingMode === 'per_token'
        ? PRICE_COMPARISON_UNAVAILABLE.PER_TOKEN
        : PRICE_COMPARISON_UNAVAILABLE.MISSING
  }
  return /** @type {any} */ (block)
}

const UNIT_LABEL_ZH = Object.freeze({
  second: '秒',
  image: '张',
  request: '次',
  count: '次',
  credit: '点',
})

/**
 * One-line billing description for the agent context block.
 *
 * P1b: derived from the gateway snapshot instead of the deleted local price
 * tables. Uses `billing_quote` when present; otherwise falls back to legacy
 * `billing` fields and declines to guess on unquoted expressions.
 *
 * @param {string} modelId runtime id, optionally `model@group`
 * @param {number} [groupRatio] explicit group multiplier
 * @param {{ snapshot?: object, dimensions?: Record<string, unknown> }} [opts]
 * @returns {string|null} null when the gateway does not sell the model at all
 */
export function describeModelBilling(modelId, groupRatio, opts = {}) {
  const raw = text(modelId)
  if (!raw) return null
  const at = raw.indexOf('@')
  const baseId = at > 0 ? raw.slice(0, at).trim() : raw
  const inlineGroup = at > 0 ? raw.slice(at + 1).trim() : ''
  const snapshot = opts.snapshot ?? resolveCurrentSnapshot().snapshot
  const model = findSnapshotModel(snapshot, baseId)
  if (!model) return null

  const billingMode = gatewayBillingMode(model)
  if (model.billingQuote && typeof model.billingQuote === 'object') {
    const quote = objectOrEmpty(model.billingQuote)
    const groupsMap = objectOrEmpty(quote.groups)
    const modelDefault = text(model.defaultGroup)
    const effectiveGroup = inlineGroup
      || (modelDefault && (Object.hasOwn(groupsMap, modelDefault) || snapshotGroupRatio(snapshot, modelDefault) !== null) ? modelDefault : '')
      || (Object.hasOwn(groupsMap, 'default') ? 'default' : '')
    const callerSupplied = groupRatio !== undefined && groupRatio !== null && groupRatio !== ''
    const resolvedRatio = callerSupplied
      ? groupRatio
      : ((effectiveGroup ? nonNegativeFiniteNumber(snapshotGroupRatio(snapshot, effectiveGroup)) : null)
        ?? (effectiveGroup && Object.hasOwn(groupsMap, effectiveGroup) ? nonNegativeFiniteNumber(groupsMap[effectiveGroup]?.ratio) : null)
        ?? (!inlineGroup && !effectiveGroup ? 1 : null))
    const resolved = resolveBillingQuote(quote, {
      wireGroup: effectiveGroup,
      groupRatio: resolvedRatio,
      dimensions: opts.dimensions,
    })
    if (resolved) {
      const ratioForDisplay = resolved.groupRatio ?? nonNegativeFiniteNumber(resolvedRatio)
      const ratioTag = ratioForDisplay !== null ? `分组倍率 ×${ratioForDisplay}` : '分组倍率未知'
      const scope = effectiveGroup ? `线路「${effectiveGroup}」${ratioTag}` : ratioTag
      const unitZh = UNIT_LABEL_ZH[resolved.quoteUnit ?? ''] ?? '次'
      const prefix = resolved.quoteUnit === 'second' ? '按秒计费' : `按${unitZh}计费`
      const unitSuffix = resolved.quoteUnit === 'second' ? `${POINTS_REFERENCE_SECONDS}秒` : unitZh

      if (resolved.pointsEstimate !== null) {
        const baseUnitUsd = resolved.baseUsd ?? resolved.matchedTierBaseUsd ?? null
        if (baseUnitUsd != null) {
          return `${prefix}，网关单价 ${usd(baseUnitUsd)} USD/${unitZh}，${scope} ≈ ${points(resolved.pointsEstimate)} 积分/${unitSuffix}`
        }
        if (resolved.effectiveUnitPriceUsd != null) {
          return `${prefix}（${scope}），折后单价 ${usd(resolved.effectiveUnitPriceUsd)} USD/${unitZh} ≈ ${points(resolved.pointsEstimate)} 积分/${unitSuffix}`
        }
        return `${prefix}，${scope} ≈ ${points(resolved.pointsEstimate)} 积分/${unitSuffix}`
      }
      if (resolved.pointsRange && resolved.unitPriceRangeUsd) {
        if (resolved.baseUnitPriceRangeUsd) {
          return `${prefix}，网关单价 ${usd(resolved.baseUnitPriceRangeUsd.min)}–${usd(resolved.baseUnitPriceRangeUsd.max)} USD/${unitZh}，${scope} ≈ ${points(resolved.pointsRange.min)}–${points(resolved.pointsRange.max)} 积分/${unitSuffix}`
        }
        return `${prefix}（${scope}），折后单价 ${usd(resolved.unitPriceRangeUsd.min)}–${usd(resolved.unitPriceRangeUsd.max)} USD/${unitZh} ≈ ${points(resolved.pointsRange.min)}–${points(resolved.pointsRange.max)} 积分/${unitSuffix}`
      }
      return `${scope}；${resolved.pointsNote ?? PRICE_COMPARISON_UNAVAILABLE.MISSING}`
    }
  }

  const unitPriceUsd = gatewayUnitPriceUsd(model)
  const ratio = nonNegativeFiniteNumber(groupRatio)
    ?? (inlineGroup ? nonNegativeFiniteNumber(snapshotGroupRatio(snapshot, inlineGroup)) : null)
    ?? nonNegativeFiniteNumber(snapshotGroupRatio(snapshot, 'default'))
    ?? 1
  const estimate = estimatePointsFromGateway({
    billing: model.billing,
    billingMode,
    groupRatio: ratio,
  })
  const scope = inlineGroup ? `线路「${inlineGroup}」分组倍率 ×${ratio}` : `分组倍率 ×${ratio}`
  if (estimate === null) {
    const reason = text(objectOrEmpty(model.billing).expr)
      ? PRICE_COMPARISON_UNAVAILABLE.EXPR
      : billingMode === 'per_token'
        ? PRICE_COMPARISON_UNAVAILABLE.PER_TOKEN
        : PRICE_COMPARISON_UNAVAILABLE.MISSING
    return `${scope}；${reason}`
  }
  if (billingMode === 'per_second') {
    return `按秒计费，网关单价 ${usd(unitPriceUsd)} USD/秒，${scope} ≈ ${points(estimate)} 积分/${POINTS_REFERENCE_SECONDS}秒`
  }
  if (billingMode === 'per_task') {
    return `按次计费，网关单价 ${usd(unitPriceUsd)} USD/次，${scope} ≈ ${points(estimate)} 积分/次`
  }
  return null
}
