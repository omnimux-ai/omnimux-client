import { OmnimuxError } from './errors.js'
import { gatewayPricingBlock, USD_TO_POINTS_RATE } from '../catalog/pricing-calculator.js'
import { findSnapshotModel } from '../catalog/cloud/view.js'
import { getModelChannelGroups } from '../catalog/serving/channel-groups.js'
import { splitRoutingCandidate } from './collect.js'
import { isExternalMediaProvider } from './submit-safety.js'

/**
 * 复用网关快照真实定价推导单次媒体提交的预估点数；缺失或 BYOK 时不虚构价格。
 * @param {{
 *   capability: string,
 *   route: { providerId?: string, modelId?: string, group?: string, candidates?: string[] },
 *   guardPlan?: { operationId?: string, byok?: boolean },
 *   input: Record<string, any>,
 *   snapshot?: unknown,
 * }} params
 */
export function evaluateMediaCostGuard({ capability, route, guardPlan, input, snapshot }) {
  const isByok = Boolean(guardPlan?.byok) || isExternalMediaProvider(route?.providerId)
  const rawCandidate = Array.isArray(route?.candidates) && route.candidates.length > 0 ? route.candidates[0] : ''
  const split = splitRoutingCandidate(rawCandidate)
  const wireGroup = split.group ?? (typeof route?.group === 'string' && route.group.trim() ? route.group.trim() : null)
  const count = capability === 'image' && Number.isFinite(Number(input?.n)) && Number(input.n) >= 1
    ? Math.floor(Number(input.n))
    : 1

  if (isByok) {
    return {
      priceStatus: 'byok',
      pointsEstimate: null,
      unitPoints: null,
      count,
      billingMode: null,
      groupRatio: null,
      wireGroup,
      pointsNote: 'external-provider-billing',
    }
  }

  const snapshotModel = snapshot && route?.modelId ? findSnapshotModel(snapshot, route.modelId) : undefined
  const groups = route?.modelId ? getModelChannelGroups(route.modelId, snapshot) : []
  const matchedGroup = wireGroup
    ? groups.find((row) => (row.wireGroup || row.id) === wireGroup || row.id === wireGroup)
    : (groups.find((row) => row.default) ?? groups[0])

  const groupRatio = typeof matchedGroup?.pricing?.groupRatio === 'number'
    ? matchedGroup.pricing.groupRatio
    : (typeof snapshot?.groups?.ratio?.[wireGroup || ''] === 'number' ? snapshot.groups.ratio[wireGroup] : null)

  const dimensions = {
    ...(typeof input?.resolution === 'string' && input.resolution.trim() ? { resolution: input.resolution.trim() } : {}),
    ...(typeof input?.quality === 'string' && input.quality.trim() ? { quality: input.quality.trim() } : {}),
    ...(typeof input?.size === 'string' && input.size.trim() ? { size: input.size.trim() } : {}),
  }

  const baselineSeconds = capability === 'video' && Number.isFinite(Number(input?.duration)) && Number(input.duration) > 0
    ? Number(input.duration)
    : undefined

  let pricing = matchedGroup?.pricing ?? null
  if (snapshotModel) {
    const derived = gatewayPricingBlock(snapshotModel, groupRatio, {
      ...(wireGroup ? { wireGroup } : {}),
      ...(baselineSeconds !== undefined ? { baselineSeconds } : {}),
      ...(Object.keys(dimensions).length > 0 ? { dimensions } : {}),
    })
    if (derived && (derived.pointsEstimate !== null || !pricing)) {
      pricing = derived
    }
  }

  const unitPoints = typeof pricing?.pointsEstimate === 'number' && Number.isFinite(pricing.pointsEstimate)
    ? pricing.pointsEstimate
    : null
  const pointsEstimate = unitPoints !== null
    ? Number((unitPoints * count).toFixed(4))
    : null

  return {
    priceStatus: pointsEstimate !== null ? 'quoted' : 'unknown',
    pointsEstimate,
    unitPoints,
    count,
    billingMode: typeof pricing?.billingMode === 'string' ? pricing.billingMode : null,
    groupRatio: typeof pricing?.groupRatio === 'number' ? pricing.groupRatio : groupRatio,
    wireGroup,
    ...(typeof pricing?.unitPriceUsd === 'number' ? { unitPriceUsd: pricing.unitPriceUsd } : {}),
    ...(typeof pricing?.pointsNote === 'string' ? { pointsNote: pricing.pointsNote } : {}),
    usdToPointsRate: USD_TO_POINTS_RATE,
  }
}

/**
 * 校验 max_points 预算参数及报价是否放行。
 * @param {{ quote: ReturnType<typeof evaluateMediaCostGuard>, maxPoints: unknown, allowUnknownCost?: boolean }} params
 */
export function assertMediaBudget({ quote, maxPoints, allowUnknownCost = false }) {
  if (maxPoints === undefined || maxPoints === null) return
  if (typeof maxPoints !== 'number' || !Number.isFinite(maxPoints) || maxPoints < 0) {
    throw new OmnimuxError('omnimux-invalid-request', 'max_points 必须为非负有限数字', {
      details: { maxPoints },
      retryable: true,
      remediation: 'Pass a non-negative finite number for max_points, or omit it to use normal submission quoting.',
      missingPrerequisite: 'valid-max-points',
    })
  }
  if (quote.priceStatus === 'byok') return
  if (quote.priceStatus === 'unknown') {
    if (allowUnknownCost) return
    throw new OmnimuxError(
      'omnimux-budget-unknown',
      `当前模型/线路无法预估点数（${quote.pointsNote || 'unknown'}），若确认放行请显式设置 allow_unknown_cost=true`,
      {
        details: { quote, maxPoints },
        retryable: true,
        remediation: 'Call omnimux_models_list to pick a quoted model/group, run dry_run=true to verify routing, or pass allow_unknown_cost=true after confirming.',
        nextAction: 'omnimux_models_list',
        missingPrerequisite: 'quoted-model-price',
      },
    )
  }
  if (quote.pointsEstimate !== null && quote.pointsEstimate > maxPoints) {
    throw new OmnimuxError(
      'omnimux-budget-exceeded',
      `预估消耗 ${quote.pointsEstimate} 点超过上限 ${maxPoints} 点，已拦截本次提交`,
      {
        details: { quote, maxPoints },
        retryable: true,
        remediation: 'Raise max_points, switch to a lower-cost model/group from omnimux_models_list, or test parameters with dry_run=true.',
        nextAction: 'omnimux_models_list',
        missingPrerequisite: 'sufficient-max-points',
      },
    )
  }
}
