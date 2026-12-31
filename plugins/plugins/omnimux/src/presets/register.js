import { JSON_TOOL_OUTPUT } from '../tools/schema.js'

/**
 * Register the marketing presets search tool without eagerly importing the preset catalog.
 * @param {object} ctx
 */
export function mountPresetsTools(ctx) {
  ctx.tools?.register({
    name: 'omnimux_marketing_presets_search',
    description:
      '检索与查询官方营销广告预设（104 款广告格式、84 款黄金前3秒开场亮点 Hook、34 款视觉风格，共 222 款），支持双语同义词并获取中英文名称、分类与提示词规范。',
    parameters: {
      type: 'object',
      properties: {
        dimension: {
          type: 'string',
          enum: ['all', 'format', 'hook', 'style'],
          description:
            "查询的预设维度：'format'（广告格式，104款）、'hook'（开场亮点，84款）、'style'（视觉风格，34款）、'all'（全部 222 款），缺省为 'all'。",
        },
        category: {
          type: 'string',
          description:
            "可选的分类名称或 slug（如 '热门广告'、'UGC 广告'、'视觉效果'、'产品演示'、'ASMR'、'生活方式'、'多巴胺' 等）。",
        },
        query: {
          type: 'string',
          description:
            "可选的关键词模糊检索（支持中文名称、英文标题、描述内容、提示词要点模糊匹配，如 '口红'、'微距'、'开箱'、'反转' 等）。",
        },
        limit: {
          type: 'integer',
          description: '返回的最大预设条数，默认为 10，最大为 50。',
        },
      },
      additionalProperties: false,
    },
    output: JSON_TOOL_OUTPUT,
    execute: async (args = {}) => {
      try {
        const safeArgs = args && typeof args === 'object' ? args : {}
        if (safeArgs.limit !== undefined && (!Number.isInteger(safeArgs.limit) || safeArgs.limit < 1 || safeArgs.limit > 50)) {
          return {
            ok: false,
            error: 'invalid-limit',
            retryable: true,
            remediation: 'Pass an integer limit between 1 and 50.',
            total: 0,
            items: [],
          }
        }
        const { queryMarketingPresets } = await import('./tools.js')
        const result = queryMarketingPresets(safeArgs)
        return {
          ok: true,
          ...result,
        }
      } catch (err) {
        return {
          ok: false,
          error: err && err.message ? err.message : String(err || 'Unknown error'),
          total: 0,
          items: [],
        }
      }
    },
  })
}
