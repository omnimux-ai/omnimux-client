/**
 * @file tools.js
 * 营销广告预设 Agent 工具：
 * 开放全量官方广告预设库（104 款广告格式、84 款开场亮点、34 款视觉风格，共 222 款），
 * 接入共享双语检索引擎并支持单条详情直读与零命中分类汇总。
 */

import {
  CREATIVE_HOOKS,
  CREATIVE_VISUAL_STYLES,
  CREATIVE_VIDEO_FORMATS,
} from '../../lib/presets-catalog.js'
import { buildFacetCounts, rankCatalogItems } from '../../lib/host-kit.js'
export { mountPresetsTools } from './register.js'

export const PRESET_DIMENSIONS = {
  format: {
    key: 'format',
    name: '广告格式',
    items: CREATIVE_VIDEO_FORMATS,
  },
  hook: {
    key: 'hook',
    name: '开场亮点',
    items: CREATIVE_HOOKS,
  },
  style: {
    key: 'style',
    name: '视觉风格',
    items: CREATIVE_VISUAL_STYLES,
  },
}

function normalizePresetRecord(dimKey, dimName, item) {
  const record = {
    id: item.id,
    dimension: dimKey,
    dimensionName: dimName,
    title: item.title,
    titleZh: item.titleZh || item.title,
    categorySlug: item.categorySlug || '',
    categoryName: item.categoryName || item.categorySlug,
    categoryNameZh: item.categoryNameZh || item.categoryName || item.categorySlug,
    description: item.description || '',
    prompt: item.prompt || '',
  }
  if (typeof item.durationSeconds === 'number' && Number.isFinite(item.durationSeconds)) {
    record.durationSeconds = item.durationSeconds
  }
  return record
}

/**
 * 统计预设维度与分类分布（供零命中回传提示与统一检索复用）
 * @param {'all' | 'format' | 'hook' | 'style'} [dimension='all']
 * @returns {{ dimensions: Array<{ id: string, count: number }>, categories: Array<{ id: string, count: number }> }}
 */
export function getMarketingPresetFacets(dimension = 'all') {
  const targetDim = String(dimension || 'all').toLowerCase().trim()
  const dimKeys = targetDim === 'all' || !PRESET_DIMENSIONS[targetDim]
    ? ['format', 'hook', 'style']
    : [targetDim]
  const pool = []
  for (const dimKey of dimKeys) {
    const dimConf = PRESET_DIMENSIONS[dimKey]
    if (!dimConf || !Array.isArray(dimConf.items)) continue
    for (const item of dimConf.items) {
      if (item) pool.push({ dimension: dimKey, category: item.categoryNameZh || item.categoryName || item.categorySlug || '' })
    }
  }
  const facets = buildFacetCounts(pool, {
    dimensions: (row) => row.dimension,
    categories: (row) => row.category,
  })
  return {
    dimensions: facets.dimensions || [],
    categories: facets.categories || [],
  }
}

/**
 * 按 ID 调阅单条营销预设完整规范
 * @param {string} presetId
 * @returns {object | null}
 */
export function getMarketingPresetDetail(presetId) {
  const needle = typeof presetId === 'string' ? presetId.trim() : ''
  if (!needle) return null
  for (const dimKey of ['format', 'hook', 'style']) {
    const dimConf = PRESET_DIMENSIONS[dimKey]
    if (!dimConf || !Array.isArray(dimConf.items)) continue
    const found = dimConf.items.find((item) => item && item.id === needle)
    if (found) return normalizePresetRecord(dimKey, dimConf.name, found)
  }
  return null
}

/**
 * 检索预设数据
 * @param {object} params
 * @param {'all' | 'format' | 'hook' | 'style'} [params.dimension='all']
 * @param {string} [params.category]
 * @param {string} [params.query]
 * @param {number} [params.limit=10]
 * @returns {{ total: number, dimension: string, items: Array<object>, facets?: { dimensions: Array<{ id: string, count: number }>, categories: Array<{ id: string, count: number }> } }}
 */
export function queryMarketingPresets({
  dimension = 'all',
  category,
  query,
  limit = 10,
} = {}) {
  const targetDim = String(dimension || 'all').toLowerCase().trim()
  const dimKeys = targetDim === 'all' || !PRESET_DIMENSIONS[targetDim]
    ? ['format', 'hook', 'style']
    : [targetDim]

  const catFilter = category ? String(category).toLowerCase().trim() : ''
  const qFilter = query ? String(query).trim() : ''
  const maxItems = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 10, 50))

  const filtered = []
  for (const dimKey of dimKeys) {
    const dimConf = PRESET_DIMENSIONS[dimKey]
    if (!dimConf || !Array.isArray(dimConf.items)) continue

    for (const item of dimConf.items) {
      if (!item) continue

      if (catFilter) {
        const catSlug = String(item.categorySlug || '').toLowerCase()
        const catName = String(item.categoryName || '').toLowerCase()
        const catNameZh = String(item.categoryNameZh || '').toLowerCase()
        const matchesCat =
          catSlug.includes(catFilter) ||
          catName.includes(catFilter) ||
          catNameZh.includes(catFilter)
        if (!matchesCat) continue
      }

      filtered.push(normalizePresetRecord(dimKey, dimConf.name, item))
    }
  }

  const ranked = qFilter
    ? rankCatalogItems(filtered, qFilter, {
        getFields: (item) => [
          { text: item.titleZh || '', weight: 6 },
          { text: item.title || '', weight: 5 },
          { text: [item.categoryNameZh, item.categoryName, item.categorySlug].filter(Boolean).join(' '), weight: 4 },
          { text: item.description || '', weight: 3 },
          { text: item.prompt || '', weight: 2.5 },
          { text: item.id || '', weight: 2 },
        ],
      }).map((entry) => entry.item)
    : filtered

  return {
    total: ranked.length,
    dimension: targetDim,
    items: ranked.slice(0, maxItems),
    ...(ranked.length === 0 ? { facets: getMarketingPresetFacets(targetDim) } : {}),
  }
}
