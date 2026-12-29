import { assertCapabilityEnabled, isToolEnabled } from '../gate/guard.js'
import { objectParams } from '../tools/schema.js'

export const MODELS_LIST_TOOL_NAME = 'omnimux_models_list'

const ALL_KINDS = Object.freeze(['image', 'video', 'audio', 'text'])

/**
 * Mount the on-demand read-only model catalog query tool (`omnimux_models_list`).
 * Exposes live defaults, selectable models, supported operations, and channel
 * groups without adding any always-on system prompt text.
 *
 * @param {{ tools: { register: (tool: object) => unknown } }} ctx
 * @param {{ listCatalog: () => Record<string, any>, gate?: object, jsonOut: object }} opts
 */
export function mountCatalogModelsTool(ctx, { listCatalog, gate, jsonOut }) {
  if (!ctx?.tools || typeof ctx.tools.register !== 'function') return
  if (!isToolEnabled(gate, MODELS_LIST_TOOL_NAME)) return

  ctx.tools.register({
    name: MODELS_LIST_TOOL_NAME,
    description:
      'List live available OmniMux models, active defaults, operations, and channel groups. Call before submit only when picking a specific model or diagnosing line errors.',
    parameters: objectParams({
      kind: {
        type: 'string',
        enum: [...ALL_KINDS],
        description: 'Optional category filter.',
      },
      operation: {
        type: 'string',
        description: 'Optional operation filter such as text_to_image or first_frame.',
      },
      include_groups: {
        type: 'boolean',
        description: 'Include enabled channel groups and points. Default true.',
      },
    }),
    output: jsonOut,
    async execute(rawArgs = {}) {
      const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
      assertCapabilityEnabled(gate, MODELS_LIST_TOOL_NAME, 'tool')
      const catalog = typeof listCatalog === 'function' ? listCatalog() : {}
      const requestedKind = typeof args.kind === 'string' && ALL_KINDS.includes(args.kind) ? args.kind : ''
      const kinds = requestedKind ? [requestedKind] : ALL_KINDS
      const opFilter = typeof args.operation === 'string' && args.operation.trim() ? args.operation.trim() : ''
      const includeGroups = args.include_groups !== false

      /** @type {Record<string, object>} */
      const defaults = {}
      /** @type {Array<object>} */
      const models = []

      for (const kind of kinds) {
        const meta = catalog.defaultsMeta?.[kind]
        defaults[kind] = {
          modelId: typeof catalog.defaults?.[kind] === 'string' ? catalog.defaults[kind] : '',
          source: typeof meta?.source === 'string' ? meta.source : 'none',
          ...(meta?.savedUnavailable ? { savedUnavailable: true, savedModelId: meta.savedModelId || '' } : {}),
        }

        const rows = Array.isArray(catalog[kind]) ? catalog[kind] : []
        for (const row of rows) {
          if (!row || row.selectable === false || row.executionStatus !== 'ready') continue
          const rawListedOps = (Array.isArray(row.operations) ? row.operations : [])
            .filter((op) => op && op.listed === true)
          const listedOps = rawListedOps
            .map((op) => op.id)
            .filter(Boolean)
          if (opFilter && !rawListedOps.some((op) => op.id === opFilter || (Array.isArray(op.aliases) && op.aliases.includes(opFilter)))) continue

          const enabledGroups = (Array.isArray(row.channelGroups) ? row.channelGroups : [])
            .filter((group) => group && group.enabled !== false)
          const defaultGroup = enabledGroups.find((group) => group.default === true)?.id ?? null

          const entry = {
            id: row.id,
            label: row.label || row.id,
            kind,
            operations: listedOps,
            ...(defaultGroup ? { defaultGroup } : {}),
          }

          if (includeGroups && enabledGroups.length > 0) {
            entry.groups = enabledGroups.map((group) => ({
              id: group.id,
              label: group.label || group.id,
              ...(group.default === true ? { default: true } : {}),
              ...(typeof group.pricing?.pointsEstimate === 'number' && Number.isFinite(group.pricing.pointsEstimate)
                ? { points: group.pricing.pointsEstimate }
                : {}),
            }))
          }
          models.push(entry)
        }
      }

      if (!requestedKind || requestedKind === 'text') {
        const analysisMeta = catalog.defaultsMeta?.analysis
        defaults.analysis = {
          modelId: typeof catalog.defaults?.analysis === 'string' ? catalog.defaults.analysis : '',
          source: typeof analysisMeta?.source === 'string' ? analysisMeta.source : 'none',
          ...(analysisMeta?.savedUnavailable ? { savedUnavailable: true, savedModelId: analysisMeta.savedModelId || '' } : {}),
        }
      }

      const rawToolModel = typeof catalog.toolModel === 'string' ? catalog.toolModel.trim() : ''
      const activeToolModel = rawToolModel && rawToolModel !== 'auto' ? rawToolModel : ''

      return {
        source: typeof catalog.source === 'string' ? catalog.source : 'omnimux',
        gatewaySource: typeof catalog.gateway?.source === 'string' ? catalog.gateway.source : 'none',
        defaults,
        ...(activeToolModel ? { toolModel: activeToolModel } : {}),
        models,
      }
    },
  })
}
