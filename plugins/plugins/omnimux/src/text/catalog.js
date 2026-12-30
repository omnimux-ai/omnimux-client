import { isModelEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { usableSnapshotModels } from '../catalog/cloud/view.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { getHealthyContractIndex, projectChatRows } from '../catalog/project.js'
import {
  parseModelAndGroup,
  resolveChannelPlan,
  resolveSnapshotDefaultGroup,
  ROUTING_STRATEGIES,
} from '../catalog/serving/channel-groups.js'
import { normalizeTextReferences } from './references.js'

/**
 * Chat directory — H2 facade. The hardcoded CHAT_MODELS rows were physically
 * deleted; the directory is a projection of specs/text-models.yaml via
 * src/catalog/project.js. Gateway-public rows add their dynamic
 * `executionProfile` through the catalog; `cordis.patch.yml` only supplies the
 * provider transport and a bootstrap row. The dated evidence references that
 * justified each row's modalities live in the YAML research blocks
 * (docs/evidence/…).
 *
 * Fail-closed: contract parse / admission failure throws at module load.
 */
const __contractIndex = getHealthyContractIndex()

export const CHAT_MODELS = Object.freeze(projectChatRows(__contractIndex))

/**
 * The whitelist a request resolves against. Charts map to the table above
 * with an `enabled` flag; `defaultModel` is what an omitted `model` uses on
 * both text-only and image requests.
 */
export const CHAT_MODEL_IDS = Object.freeze(CHAT_MODELS.map((row) => row.id))

const CHAT_BY_ID = new Map(CHAT_MODELS.map((row) => [row.id, row]))

export const TEXT_ROLES = Object.freeze(['flagship', 'classic'])

export const DEFAULT_TEXT = Object.freeze({
  defaultProvider: 'omnimux',
  // Empty means the catalog/gateway resolves the default; buildModelCatalog
  // prefers an explicit user setting or a gateway recommendation.
  defaultModel: '',
  maxTokens: 4096,
  models: Object.freeze(CHAT_MODELS.map((row) => Object.freeze({
    id: row.id,
    brand: row.brand,
    role: row.role,
    enabled: true,
  }))),
})

/**
 * @param {unknown} value
 * @returns {typeof DEFAULT_TEXT}
 */
export function parseTextConfig(value) {
  if (value == null) return structuredClone(DEFAULT_TEXT)
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('omnimux: text config must be an object')
  }
  const input = /** @type {Record<string, unknown>} */ (value)
  const defaultProvider = typeof input.defaultProvider === 'string' && input.defaultProvider.trim()
    ? input.defaultProvider.trim()
    : DEFAULT_TEXT.defaultProvider
  const defaultModel = typeof input.defaultModel === 'string' && input.defaultModel.trim()
    ? input.defaultModel.trim()
    : DEFAULT_TEXT.defaultModel
  const maxTokens = parseMaxTokens(input.maxTokens)
  const models = input.models == null
    ? structuredClone(DEFAULT_TEXT.models)
    : parseModelRows(input.models)
  return { defaultProvider, defaultModel, maxTokens, models }
}

/**
 * Merges text.models enabled flags with gate.models.textComplete.
 * Local rows and gateway-contract text rows share the same enabled/gate rule.
 * A gateway row is always enabled by default; an explicit local row can still
 * disable the same id, and gate.models.textComplete can disable either.
 *
 * @param {ReturnType<typeof parseTextConfig>} text
 * @param {object} [gate]
 * @param {Array<{ id: string, brand?: string, role?: string, input?: string[], inputCapability?: object }>} [extraRows]
 */
export function enabledTextModels(text, gate, extraRows = []) {
  const rows = new Map((text.models ?? []).map((row) => [row.id, row]))
  for (const row of extraRows) {
    if (!row || typeof row.id !== 'string' || !row.id.trim()) continue
    const existing = rows.get(row.id)
    if (!existing) {
      rows.set(row.id, { ...row, enabled: true })
    } else if (
      (Array.isArray(row.inputCapability?.modalities) && row.inputCapability.modalities.length > 0)
      || (Array.isArray(row.input) && row.input.length > 0)
    ) {
      rows.set(row.id, {
        ...existing,
        ...(Array.isArray(row.input) && row.input.length > 0 ? { input: row.input } : {}),
        ...(Array.isArray(row.inputCapability?.modalities) && row.inputCapability.modalities.length > 0
          ? { inputCapability: row.inputCapability }
          : {}),
      })
    }
  }
  return [...rows.values()].filter((row) => row.enabled !== false && isModelEnabled(gate, row.id))
}

function rowModalities(row, chat) {
  if (Array.isArray(row?.inputCapability?.modalities) && row.inputCapability.modalities.length > 0) {
    return row.inputCapability.modalities
  }
  if (Array.isArray(row?.input) && row.input.length > 0) {
    return row.input
  }
  if (Array.isArray(chat?.input) && chat.input.length > 0) {
    return chat.input
  }
  return ['text']
}

/**
 * Resolve which model a one-shot request runs on. An omitted `model` uses
 * `text.defaultModel` on text-only, image, and video requests; `OMNIMUX_TEXT_
 * DEFAULT_MODEL` overlays it. The chosen row must be enabled; image/video
 * requests must land on a row whose contract includes that modality.
 * `image` and `video` are mutually exclusive on one request.
 * @param {{ model?: string, image?: string, video?: string, audio?: string, audioTrack?: object, references?: import('./references.js').TextReference[], strategy?: string, group?: string, allowedGroups?: unknown, snapshot?: object }} request
 * @param {ReturnType<typeof parseTextConfig>} text
 * @param {Record<string, string | undefined>} [env]
 * @param {object} [gate]
 * @param {Array<{ id: string, brand?: string, role?: string, input?: string[], inputCapability?: object }>} [extraRows]
 * @param {object} [snapshot]
 */
export function resolveTextRoute(request, text, env = process.env, gate, extraRows = [], snapshot) {
  const enabled = enabledTextModels(text, gate, extraRows)
  const references = normalizeTextReferences(request)
  const hasImage = references.some((asset) => asset.type === 'image')
  const hasVideo = references.some((asset) => asset.type === 'video')
  if (hasImage && hasVideo) {
    throw new OmnimuxError('omnimux-invalid-request', 'pass image or video, not both')
  }
  const requested = typeof request.model === 'string' ? request.model.trim() : ''
  const { modelId: baseModelId, group: inlineGroup } = parseModelAndGroup(requested)
  const explicitSnapshot = snapshot ?? request?.snapshot
  const resolvedSnapshot = explicitSnapshot !== undefined
    ? explicitSnapshot
    : resolveCurrentSnapshot().snapshot
  const gatewayIds = resolvedSnapshot ? new Set(usableSnapshotModels(resolvedSnapshot).keys()) : null
  const defaultPool = gatewayIds && gatewayIds.size > 0
    ? enabled.filter((item) => gatewayIds.has(item.id))
    : enabled
  const targetBaseModel = baseModelId || resolveDefaultModel(enabled, defaultPool, text.defaultModel, env, references, gatewayIds)
  const row = enabled.find((item) => item.id === targetBaseModel)
  if (!row) {
    throw new OmnimuxError('unknown-model', `model '${targetBaseModel}' is not on the enabled text whitelist`)
  }
  const chat = CHAT_BY_ID.get(row.id)
  const input = rowModalities(row, chat)
  for (const type of new Set(references.map((asset) => asset.type))) {
    if (!input.includes(type)) {
      throw new OmnimuxError('omnimux-invalid-request', `model '${row.id}' does not accept ${type} input`)
    }
  }
  const fieldGroup = typeof request.group === 'string' && request.group.trim() ? request.group.trim() : undefined
  const group = inlineGroup || fieldGroup
  const explicitStrategy = typeof request.strategy === 'string' && ROUTING_STRATEGIES.includes(request.strategy)
  const hasAllowedIntent = request.allowedGroups != null
    && (!Array.isArray(request.allowedGroups) || request.allowedGroups.length > 0)
  const allowedGroups = hasAllowedIntent ? request.allowedGroups : undefined
  // A channel selection cannot ride the streaming path: `llm.stream` resolves a
  // declared session model id, so `model@group` never reaches the gateway.
  // `routed` tells the executor to use the direct chat path instead.
  const plan = resolveChannelPlan(baseModelId ? requested : row.id, {
    // 只有调用方显式给了策略才算"有意图"；否则不能传 'auto'，
    // 否则会把「没选渠道」的请求当成按 auto 排名自动选组。
    ...(explicitStrategy ? { strategy: request.strategy } : {}),
    group: fieldGroup,
    allowedGroups,
    ...(resolvedSnapshot !== undefined ? { snapshot: resolvedSnapshot } : {}),
  })
  const hasRoutingIntent = Boolean(group || hasAllowedIntent || explicitStrategy)
  if (hasRoutingIntent && plan.candidates.length === 0) {
    const detail = plan.unresolvedGroups.length > 0 ? plan.unresolvedGroups.join(', ') : 'no enabled channel group'
    throw new OmnimuxError('unknown-group', `所选渠道分组不可用于 ${row.id}（${detail}）`)
  }
  // Honor the gateway snapshot's published default group for calls without explicit
  // routing intent so models sold outside `default` do not fall into the key's default group.
  const defaultGroup = !hasRoutingIntent
    ? resolveSnapshotDefaultGroup(row.id, resolvedSnapshot)
    : undefined

  return {
    providerId: text.defaultProvider,
    modelId: row.id,
    group: group ?? defaultGroup,
    strategy: hasRoutingIntent ? (explicitStrategy ? request.strategy : 'auto') : undefined,
    candidates: plan.candidates,
    unresolvedGroups: plan.unresolvedGroups,
    // A routed request must not use the streaming path: it would drop the group.
    routed: hasRoutingIntent,
    input,
    maxTokens: text.maxTokens,
  }
}

/**
 * @param {unknown} value
 */
function parseMaxTokens(value) {
  if (value == null) return DEFAULT_TEXT.maxTokens
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error('omnimux: text.maxTokens must be a positive number')
  }
  return value
}

/**
 * @param {unknown} value
 */
function parseModelRows(value) {
  if (!Array.isArray(value)) {
    throw new Error('omnimux: text.models must be an array')
  }
  const seen = new Set()
  return value.map((row, index) => {
    if (typeof row !== 'object' || row == null || Array.isArray(row)) {
      throw new Error(`omnimux: text.models[${index}] must be an object`)
    }
    const spec = /** @type {Record<string, unknown>} */ (row)
    const id = typeof spec.id === 'string' ? spec.id.trim() : ''
    if (!id) throw new Error(`omnimux: text.models[${index}].id is required`)
    const chat = CHAT_BY_ID.get(id)
    if (!chat) {
      throw new Error(`omnimux: text.models[${index}].id '${id}' is not in the chat directory`)
    }
    if (seen.has(id)) {
      throw new Error(`omnimux: text.models repeats id '${id}'`)
    }
    seen.add(id)
    const brand = typeof spec.brand === 'string' && spec.brand.trim()
      ? spec.brand.trim()
      : chat.brand
    const role = typeof spec.role === 'string' && spec.role.trim()
      ? spec.role.trim()
      : chat.role
    if (!TEXT_ROLES.includes(role)) {
      throw new Error(`omnimux: text.models[${index}].role must be one of ${TEXT_ROLES.join(', ')}`)
    }
    return {
      id,
      brand,
      role,
      enabled: spec.enabled !== false,
    }
  })
}

/**
 * @param {Array<{ id: string, input?: string[], inputCapability?: { modalities?: string[] } }>} enabled
 * @param {Array<{ id: string, input?: string[], inputCapability?: { modalities?: string[] } }>} defaultPool
 * @param {string} configDefault
 * @param {Record<string, string | undefined>} env
 * @param {Array<{ type: string }>} references
 * @param {Set<string> | null} gatewayIds
 */
function resolveDefaultModel(enabled, defaultPool, configDefault, env, references = [], gatewayIds = null) {
  const overlay = typeof env.OMNIMUX_TEXT_DEFAULT_MODEL === 'string' ? env.OMNIMUX_TEXT_DEFAULT_MODEL.trim() : ''
  const explicit = overlay || configDefault
  if (explicit) {
    if (!enabled.some((item) => item.id === explicit)) {
      throw new OmnimuxError(
        'unknown-model',
        `default text model '${explicit}' is not on the enabled text whitelist`,
      )
    }
    return explicit
  }
  if (defaultPool.length === 0) {
    throw new OmnimuxError(
      'needs-provider',
      gatewayIds && gatewayIds.size > 0
        ? 'no enabled text model is available in the current gateway catalog'
        : 'no enabled text model is available',
    )
  }
  if (references.length > 0) {
    const required = new Set(references.map((asset) => asset.type))
    const compatible = defaultPool.find((item) => {
      const mods = rowModalities(item, CHAT_BY_ID.get(item.id))
      for (const type of required) {
        if (!mods.includes(type)) return false
      }
      return true
    })
    if (compatible) return compatible.id
    const missingTypes = [...required].join(' / ')
    throw new OmnimuxError(
      'omnimux-invalid-request',
      `当前可用默认模型均不支持 ${missingTypes} 输入，请在模型设置中选择支持该模态的模型`,
    )
  }
  return defaultPool[0].id
}
