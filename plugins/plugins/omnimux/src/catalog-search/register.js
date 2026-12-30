import { JSON_TOOL_OUTPUT, objectParams } from '../tools/schema.js'

export const CATALOG_SEARCH_TOOL_NAME = 'omnimux_catalog_search'

/**
 * Register the unified always-on built-in catalog search entry without eagerly
 * importing template, preset, or catalog JSON payloads at Hub boot.
 * @param {object} ctx
 */
export function mountCatalogSearchTool(ctx) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return

  ctx.tools.register({
    name: CATALOG_SEARCH_TOOL_NAME,
    description:
      'Search OmniMux built-in creative catalogs in one call across 402 video templates, 222 marketing presets, local and 6,375+ public assets, and viral inspirations. Pass detail_id to read a full template or preset specification directly.',
    parameters: objectParams({
      query: {
        type: 'string',
        description: 'Chinese or English creative keywords (e.g. skincare UGC, SaaS demo).',
      },
      scopes: {
        type: 'array',
        items: {
          type: 'string',
          enum: ['templates', 'presets', 'assets', 'inspirations'],
        },
        description: 'Subset of catalogs to search; defaults to all four.',
      },
      category: {
        type: 'string',
        description: 'Optional category, preset dimension (format/hook/style), or asset shelf.',
      },
      detail_id: {
        type: 'string',
        description: 'Template or preset ID to read full bilingual prompt, workflow, or manifest.',
      },
      include_cloud: {
        type: 'boolean',
        description: 'Include bundled/cloud public assets and inspirations (default true).',
      },
      limit: {
        type: 'integer',
        description: 'Max items per bucket (1-15, default 5).',
      },
    }),
    output: JSON_TOOL_OUTPUT,
    execute: async (args = {}, exec = {}) => {
      try {
        const { searchUnifiedCatalog } = await import('./service.js')
        return await searchUnifiedCatalog(ctx, args, exec)
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err || 'Unknown error'),
        }
      }
    },
  })
}
