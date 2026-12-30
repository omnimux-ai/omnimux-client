import { JSON_TOOL_OUTPUT } from '../tools/schema.js'

/**
 * Register creative templates search/detail tools without eagerly loading the JSON catalog.
 * @param {object} ctx
 */
export function mountTemplatesTools(ctx) {
  if (!ctx.tools || typeof ctx.tools.register !== 'function') return

  ctx.tools.register({
    name: 'omnimux_creative_templates_search',
    description:
      '检索与查询全量 402 条短视频灵感模板（395 套创意模板与 7 款精选应用，覆盖软件演示、黄金开场、真实种草、视效大片、模特试穿、行业精选、硬核评测），支持双语同义词与提示词摘要。',
    parameters: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description:
            "可选分类过滤（支持 Slug 或中文名，如 'hook-intro'/'黄金开场'、'apps-software'/'软件应用'、'ugc-review'/'真实种草'、'cinematic-vfx'/'视效大片'、'fashion-try-on'/'模特试穿'、'industry-packs'/'行业精选'、'durability-test'/'硬核评测'）。",
        },
        platform: {
          type: 'string',
          enum: ['creatify', 'pippit', 'higgsfield', 'creatok'],
          description: "可选来源平台过滤：'creatify'（电商与带货工作流）、'pippit'（社媒爆款广告）、'higgsfield'（视效与特效大片）、'creatok'（创意工具示例）。",
        },
        query: {
          type: 'string',
          description: "可选关键词模糊搜索（匹配标题、提示词、卖点或标签，如 '口红'、'3D 广告牌'、'防摔'、'SaaS' 等）。",
        },
        limit: {
          type: 'integer',
          description: '返回的最大模板条数，默认 10，最大 50。',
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
        const { queryCreativeTemplates } = await import('./tools.js')
        const result = queryCreativeTemplates(safeArgs)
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

  ctx.tools.register({
    name: 'omnimux_creative_template_get',
    description:
      '根据模板 ID 调阅指定灵感模板的完整提示词规范（Prompt）、影视分镜结构与底层工作流（Workflow 节点链与所用模型），为 Agent 提供完整的对标复刻与出片决策上下文。',
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: "模板唯一 ID（如 'tpl-creatify-8164bec4-098f-4a20-b3d4-108a5fb0b521' 或 'app-creatify-chasing-product'）。",
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
    output: JSON_TOOL_OUTPUT,
    execute: async (args = {}) => {
      try {
        const { id } = args || {}
        if (!id) {
          return { ok: false, error: 'Missing required parameter: id' }
        }
        const { getCreativeTemplateDetail } = await import('./tools.js')
        const detail = getCreativeTemplateDetail(id)
        if (!detail) {
          return {
            ok: false,
            error: `Template not found: ${id}`,
            retryable: true,
            remediation: 'Call omnimux_creative_templates_search or omnimux_catalog_search to find a valid template ID.',
          }
        }
        return {
          ok: true,
          template: detail,
        }
      } catch (err) {
        return {
          ok: false,
          error: err && err.message ? err.message : String(err || 'Unknown error'),
        }
      }
    },
  })
}
