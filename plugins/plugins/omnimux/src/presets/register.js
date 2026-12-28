import { JSON_TOOL_OUTPUT } from '../tools/schema.js'

/**
 * Register the marketing presets search tool without eagerly importing the preset catalog.
 * @param {object} ctx
 */
export function mountPresetsTools(ctx) {
  ctx.tools?.register({
    name: 'omnimux_marketing_presets_search',
    description:
      '检索与查询官方营销广告预设（包含 96 款广告格式、75 款黄金前3秒开场亮点 Hook、20 款视觉风格），获取预设中英文名称、所属分类与完整的影视级提示词指导规范，供营销脚本策划、分镜拆解与爆款视频复刻使用。',
    parameters: {
      type: 'object',
      properties: {
        dimension: {
          type: 'string',
          enum: ['all', 'format', 'hook', 'style'],
          description:
            "查询的预设维度：'format'（广告视频结构/格式，96款）、'hook'（黄金前3秒开场亮点，75款）、'style'（画面视觉风格与光影，20款）、'all'（全部维度），缺省为 'all'。",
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
        const { queryMarketingPresets } = await import('./tools.js')
        const result = queryMarketingPresets(args || {})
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
