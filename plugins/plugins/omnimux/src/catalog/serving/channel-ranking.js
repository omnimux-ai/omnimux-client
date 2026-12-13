import { autoGroupIndex } from '../cloud/view.js'

/** Points used for ranking when a group publishes no numeric estimate. */
const UNPRICED_RANKING_POINTS = 1000

/**
 * Numeric point estimate only. Display-only notes (`当前参数不支持报价`) never
 * participate in ranking, so a note can never reorder the failover plan.
 * 支柱三：若声明内部排序权重 sortWeight 则优先用于排序，彻底解耦面向用户的 pointsEstimate。
 * P1b：积分口径已由快照推导并写在 `pricing.pointsEstimate`；本函数不再自建价格表。
 * 第二参数保留以兼容旧调用签名，不再参与推导。
 * @param {{ pricing?: { pointsEstimate?: number | string, sortWeight?: number, groupRatio?: number|null, priceRatio?: number|null } }} group
 * @param {string} [_modelId]
 * @returns {number | null}
 */
export function pointsOf(group, _modelId) {
  const weight = group.pricing?.sortWeight
  if (typeof weight === 'number' && Number.isFinite(weight)) return weight

  const points = group.pricing?.pointsEstimate
  if (typeof points === 'number' && Number.isFinite(points)) return points

  const rangeMin = group.pricing?.pointsRange?.min
  if (typeof rangeMin === 'number' && Number.isFinite(rangeMin)) return rangeMin

  // 网关不给可比对积分口径时（表达式计费 / 按词元计费），用快照分组倍率折算排序权重
  // （仅用于排序，不当作积分展示），绝不猜一个价格。
  const ratio = group.pricing?.groupRatio ?? group.pricing?.priceRatio
  return typeof ratio === 'number' && Number.isFinite(ratio) ? ratio * UNPRICED_RANKING_POINTS : null
}

/**
 * Calculate auto ranking score for a channel group (stability weight 70%, cost weight 30%).
 * Higher score = higher priority.
 */
function calculateAutoScore(group) {
  // 分组未公布 SLA 时用中性默认值参与排序，不对外声称稳定率。
  const stabilityPart = (group.sla?.stability24h ?? 80) * 0.7
  const price = pointsOf(group) ?? UNPRICED_RANKING_POINTS
  // Normalized inverse price score (0..30)
  const pricePart = Math.max(0, 30 - (price / 200))
  return stabilityPart + pricePart
}

/**
 * P1b: the automatic line order is the gateway's own `groups.auto` sequence.
 * Lines the gateway does not list there keep their snapshot order after the
 * automatic ones, ranked by the legacy stability/cost score so the result stays
 * deterministic. A local manifest can no longer inject or reorder the pool.
 *
 * @param {unknown} snapshot
 * @returns {(a: object, b: object) => number}
 */
function autoComparatorFor(snapshot) {
  return (a, b) => {
    const aIndex = autoGroupIndex(snapshot, a.wireGroup ?? a.id)
    const bIndex = autoGroupIndex(snapshot, b.wireGroup ?? b.id)
    const aAuto = aIndex >= 0
    const bAuto = bIndex >= 0
    if (aAuto !== bAuto) return aAuto ? -1 : 1
    if (aAuto && bAuto && aIndex !== bIndex) return aIndex - bIndex
    return calculateAutoScore(b) - calculateAutoScore(a)
  }
}

/**
 * Build the channel comparator for a normalized routing strategy (`auto`, `stability_first`, `cost_first`).
 * @param {string} strategy
 * @param {unknown} [snapshot]
 * @returns {(a: object, b: object) => number}
 */
export function comparatorFor(strategy, snapshot) {
  if (strategy === 'stability_first') {
    return (a, b) => {
      const stabDiff = (b.sla?.stability24h ?? 0) - (a.sla?.stability24h ?? 0)
      if (stabDiff !== 0) return stabDiff
      return (a.sla?.avgWaitTimeSec ?? 0) - (b.sla?.avgWaitTimeSec ?? 0)
    }
  }
  if (strategy === 'cost_first') {
    // Unpriced groups sort last: an unknown price must not win a cheapest-first race.
    return (a, b) => (pointsOf(a) ?? Number.POSITIVE_INFINITY) - (pointsOf(b) ?? Number.POSITIVE_INFINITY)
  }
  return autoComparatorFor(snapshot)
}
