/**
 * 爆款对标板块派生层：常量与无状态筛选/格式化由 `@omnimux/client-shared/trending-format`
 * 提供单一真源；推荐算法排序委托 `omnimux-inspiration` 的 `recommendation-engine.js`。
 */

import { filterTrendingVideos } from '@omnimux/client-shared/trending-format'
import { sortTrendingByRecommendation } from '../../recommendation-engine.js'

export {
  TRENDING_DATA_VERSION,
  TRENDING_VIEW_BUCKETS,
  TRENDING_ENGAGEMENT_BUCKETS,
  TRENDING_RANGES,
  TRENDING_SORTS,
  TRENDING_ACCENT_COUNT,
  defaultTrendingFilters,
  formatCompactNumber,
  formatEngagementPercent,
  filterTrendingVideos,
  accentIndex,
} from '@omnimux/client-shared/trending-format'

/**
 * 排序（降序），返回新数组，不改动入参。
 * 主键缺失（NaN/null）一律当 0，排到末尾；同值时按 id 升序兜底，保证渲染顺序稳定。
 * @param {Array<object>} items
 * @param {string} sortKey
 * @returns {Array<object>}
 */
export function sortTrendingVideos(items, sortKey) {
  const list = Array.isArray(items) ? items.slice() : []
  const key = sortKey || 'recommend'
  if (key === 'recommend') {
    return sortTrendingByRecommendation(list)
  }
  return list.sort((a, b) => {
    const av = Number(a?.[key])
    const bv = Number(b?.[key])
    const safeA = Number.isFinite(av) ? av : 0
    const safeB = Number.isFinite(bv) ? bv : 0
    if (safeB !== safeA) return safeB - safeA
    return String(a?.id || '').localeCompare(String(b?.id || ''))
  })
}

/**
 * 先筛后排，供视图一次性消费。
 * @param {object} filters
 * @param {Array<object>} items
 * @returns {Array<object>}
 */
export function selectTrendingVideos(filters, items) {
  return sortTrendingVideos(filterTrendingVideos(items, filters), filters?.sort)
}
