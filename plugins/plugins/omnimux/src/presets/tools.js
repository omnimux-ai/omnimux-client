/**
 * @file tools.js
 * 营销广告预设 Agent 工具：
 * 开放全量官方广告预设库（96款广告格式、75款开场亮点、20款视觉风格），
 * 供 Agent 自主检索、匹配爆款创意结构与提取提示词工业级指导规范。
 */

import {
  CREATIVE_HOOKS,
  CREATIVE_VISUAL_STYLES,
  CREATIVE_VIDEO_FORMATS,
} from '../../lib/presets-catalog.js'
import { JSON_TOOL_OUTPUT } from '../tools/schema.js'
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

/**
 * 检索预设数据
 * @param {object} params
 * @param {'all' | 'format' | 'hook' | 'style'} [params.dimension='all']
 * @param {string} [params.category]
 * @param {string} [params.query]
 * @param {number} [params.limit=10]
 * @returns {{ total: number, dimension: string, items: Array<object> }}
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
  const qFilter = query ? String(query).toLowerCase().trim() : ''
  const maxItems = Math.max(1, Math.min(Number.isFinite(limit) ? Math.floor(limit) : 10, 50))

  const results = []

  for (const dimKey of dimKeys) {
    const dimConf = PRESET_DIMENSIONS[dimKey]
    if (!dimConf || !Array.isArray(dimConf.items)) continue

    for (const item of dimConf.items) {
      if (!item) continue

      // 1. 分类匹配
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

      // 2. 关键词模糊匹配 (title, titleZh, description, prompt, categoryName, categoryNameZh)
      if (qFilter) {
        const hay = [
          item.title,
          item.titleZh,
          item.description,
          item.prompt,
          item.categoryName,
          item.categoryNameZh,
          item.id,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()

        if (!hay.includes(qFilter)) continue
      }

      results.push({
        id: item.id,
        dimension: dimKey,
        dimensionName: dimConf.name,
        title: item.title,
        titleZh: item.titleZh || item.title,
        categoryName: item.categoryName || item.categorySlug,
        categoryNameZh: item.categoryNameZh || item.categoryName || item.categorySlug,
        description: item.description || '',
        prompt: item.prompt || '',
      })
    }
  }

  return {
    total: results.length,
    dimension: targetDim,
    items: results.slice(0, maxItems),
  }
}

