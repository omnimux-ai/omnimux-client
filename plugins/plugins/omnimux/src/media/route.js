import { OFFICIAL_API_KEY_REFS, resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { OmnimuxError } from './errors.js'
import { attachGenerationErrorDetail, buildHubGenerationErrorDetail } from './generation-error-detail.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { resolveSnapshotDefaultModel } from '../catalog/default-model.js'
import { getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { findSnapshotModel } from '../catalog/cloud/view.js'
import {
  effectiveVideoRequestedGroup,
  getModelChannelGroups,
  parseModelAndGroup,
  resolveChannelCandidates,
  resolveChannelPlan,
  ROUTING_STRATEGIES,
} from '../catalog/serving/channel-groups.js'
import {
  gatewayCandidates,
  PRODUCT_ID_ALIASES,
  toProductId,
} from '../catalog/serving/id-universe.js'

export {
  gatewayCandidates,
  parseModelAndGroup,
  resolveChannelCandidates,
  resolveChannelPlan,
  ROUTING_STRATEGIES,
  toProductId,
}
export const PROTOCOLS = Object.freeze(['openai-media'])
export const AUTH_MODES = Object.freeze(['auto', 'token', 'custom'])

/** @deprecated Compatibility names; these normalize to product IDs, not wire IDs. */
export const MEDIA_WIRE_MODEL_IDS = PRODUCT_ID_ALIASES
export const toMediaWireModelId = toProductId

export const DEFAULT_MEDIA = Object.freeze({
  defaultProvider: 'omnimux',
  authMode: 'auto',
  providers: Object.freeze({
    omnimux: Object.freeze({
      protocol: 'openai-media',
      baseUrl: 'https://api.omnimux.ai/v1',
      apiKeyEnv: 'OMNIMUX_API_KEY',
      models: Object.freeze({
        video: '',
        image: '',
        audio: '',
        stt: 'whisper-1',
      }),
    }),
  }),
})

/**
 * @param {unknown} value
 * @returns {typeof DEFAULT_MEDIA}
 */
export function parseMediaConfig(value) {
  if (value == null) return structuredClone(DEFAULT_MEDIA)
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('omnimux: media config must be an object')
  }
  const input = /** @type {Record<string, unknown>} */ (value)
  const authMode = typeof input.authMode === 'string' && input.authMode.trim()
    ? input.authMode.trim()
    : DEFAULT_MEDIA.authMode
  if (!AUTH_MODES.includes(authMode)) {
    throw new Error(`omnimux: media.authMode must be one of ${AUTH_MODES.join(', ')}`)
  }
  const defaultProvider = typeof input.defaultProvider === 'string' && input.defaultProvider.trim()
    ? input.defaultProvider.trim()
    : DEFAULT_MEDIA.defaultProvider
  const rawProviders = input.providers == null
    ? DEFAULT_MEDIA.providers
    : input.providers
  if (typeof rawProviders !== 'object' || rawProviders == null || Array.isArray(rawProviders)) {
    throw new Error('omnimux: media.providers must be an object')
  }
  /** @type {Record<string, { protocol: string, baseUrl: string, apiKeyEnv?: string, apiKey?: string, models: Record<string, string> }>} */
  const providers = {}
  for (const [id, row] of Object.entries(rawProviders)) {
    if (!id.trim()) throw new Error('omnimux: media provider id must be non-empty')
    if (typeof row !== 'object' || row == null || Array.isArray(row)) {
      throw new Error(`omnimux: media.providers.${id} must be an object`)
    }
    const spec = /** @type {Record<string, unknown>} */ (row)
    const fallback = DEFAULT_MEDIA.providers[id]
    const protocol = String(spec.protocol ?? fallback?.protocol ?? '')
    if (!PROTOCOLS.includes(protocol)) {
      throw new Error(`omnimux: media.providers.${id}.protocol must be one of ${PROTOCOLS.join(', ')}`)
    }
    const baseUrl = String(spec.baseUrl ?? fallback?.baseUrl ?? '').replace(/\/+$/, '')
    if (!baseUrl) throw new Error(`omnimux: media.providers.${id}.baseUrl is required`)
    const apiKeyEnv = spec.apiKeyEnv !== undefined
      ? String(spec.apiKeyEnv)
      : (fallback?.apiKeyEnv !== undefined ? String(fallback.apiKeyEnv) : '')
    const apiKey = typeof spec.apiKey === 'string'
      ? spec.apiKey
      : (typeof fallback?.apiKey === 'string' ? fallback.apiKey : undefined)
    if (!apiKeyEnv && apiKey === undefined) {
      throw new Error(`omnimux: media.providers.${id}.apiKeyEnv is required`)
    }
    const modelsIn = spec.models && typeof spec.models === 'object' && !Array.isArray(spec.models)
      ? /** @type {Record<string, unknown>} */ (spec.models)
      : {}
    /** @type {Record<string, string>} */
    const models = { ...(fallback?.models ?? {}) }
    for (const [cap, model] of Object.entries(modelsIn)) {
      if (typeof model === 'string' && model.trim()) models[cap] = model.trim()
    }
    /** @type {{ protocol: string, baseUrl: string, apiKeyEnv?: string, apiKey?: string, models: Record<string, string> }} */
    const rowObj = { protocol, baseUrl, models }
    if (apiKeyEnv) rowObj.apiKeyEnv = apiKeyEnv
    if (apiKey !== undefined) rowObj.apiKey = apiKey
    providers[id] = rowObj
  }
  if (!providers[defaultProvider]) {
    throw new Error(`omnimux: media.defaultProvider '${defaultProvider}' is not in media.providers`)
  }
  return { authMode, defaultProvider, providers }
}

/**
 * @param {string} capability
 * @param {{ provider?: string, model?: string, group?: string, strategy?: string, allowedGroups?: unknown, taskId?: string, taskRef?: string, resolution?: string }} request
 * @param {ReturnType<typeof parseMediaConfig>} media
 * @param {Record<string, string | undefined>} [env]
 * @param {object} [snapshot]
 */
export function resolveMediaRoute(capability, request, media, env = process.env, snapshot = resolveCurrentSnapshot().snapshot) {
  const providerId = typeof request.provider === 'string' && request.provider.trim()
    ? request.provider.trim()
    : media.defaultProvider
  const row = media.providers[providerId]
  if (!row) {
    throw new OmnimuxError('unknown-provider', `unknown media provider '${providerId}'`)
  }
  if (!PROTOCOLS.includes(row.protocol)) {
    throw new OmnimuxError('unknown-protocol', `unsupported media protocol '${row.protocol}'`)
  }
  const envBase = providerId === 'omnimux' ? env.OMNIMUX_BASE_URL : undefined
  const baseUrl = (envBase || row.baseUrl).replace(/\/+$/, '')
  const envModel = providerId === 'omnimux'
    ? (capability === 'video'
      ? env.OMNIMUX_VIDEO_MODEL
      : capability === 'image'
        ? env.OMNIMUX_IMAGE_MODEL
        : capability === 'audio'
          ? env.OMNIMUX_AUDIO_MODEL
          : capability === 'stt'
            ? env.OMNIMUX_STT_MODEL
            : undefined)
    : undefined
  const rawCatalogModelId = (typeof request.model === 'string' && request.model.trim()
    ? request.model.trim()
    : (envModel || row.models[capability] || ''))
  const catalogModelId = rawCatalogModelId || (
    providerId === 'omnimux' && capability !== 'stt'
      ? resolveSnapshotDefaultModel(capability, {
        snapshot,
        operation: typeof request.operation === 'string' ? request.operation : undefined,
      })
      : ''
  )
  const { modelId, group: inlineGroup } = parseModelAndGroup(catalogModelId)
  if (!modelId) {
    if (providerId === 'omnimux' && capability !== 'stt') {
      throw new OmnimuxError('omnimux-unconfigured', '当前用途没有可用模型，请先同步模型目录并选择默认模型')
    }
    throw new OmnimuxError('unknown-model', `no model configured for ${providerId}/${capability}`)
  }
  const fieldGroup = typeof request.group === 'string' && request.group.trim() ? request.group.trim() : undefined
  const requestedGroup = inlineGroup || fieldGroup
  const explicitStrategy = typeof request.strategy === 'string' && ROUTING_STRATEGIES.includes(request.strategy)
  const hasAllowedIntent = request.allowedGroups != null
    && (!Array.isArray(request.allowedGroups) || request.allowedGroups.length > 0)
  const allowedGroups = hasAllowedIntent ? request.allowedGroups : undefined
  const callerIntent = Boolean(requestedGroup || hasAllowedIntent || explicitStrategy)
  const catalogModel = providerId === 'omnimux' ? findSnapshotModel(snapshot, modelId) : undefined
  const throwUnknownGroup = (message, groupValue) => {
    const err = new OmnimuxError('unknown-group', message)
    const contractModel = providerId === 'omnimux'
      ? getRuntimeContractIndex({ snapshot }).index.get(modelId)
      : undefined
    const detail = buildHubGenerationErrorDetail({
      code: 'unknown-group',
      modelId,
      group: groupValue,
      operation: typeof request.operation === 'string' ? request.operation : undefined,
      contractModel,
      channelGroups: providerId === 'omnimux' ? getModelChannelGroups(modelId, snapshot) : [],
    })
    throw attachGenerationErrorDetail(err, detail)
  }
  const isCollect = [request.taskId, request.taskRef].some((id) => typeof id === 'string' && id.trim())
  const effective = capability === 'video' && !isCollect ? catalogModel?.effectiveVideo : undefined
  const effectiveGroup = effective ? effectiveVideoRequestedGroup(request) : undefined
  if (effective && !effectiveGroup) {
    throwUnknownGroup('请选择一条可用的视频线路并传入 group', requestedGroup)
  }

  const hasPublishedDefault = Object.hasOwn(catalogModel ?? {}, 'defaultGroup')
  const hasPublishedOrder = Object.hasOwn(catalogModel ?? {}, 'groupOrder')
  const hasSelectedLine = Boolean(requestedGroup || (Array.isArray(allowedGroups) && allowedGroups.length === 1))
  // Catalogs predating both fields retain their legacy route compatibility.
  const needsDefault = !isCollect && (hasPublishedDefault || hasPublishedOrder) && !hasSelectedLine
  const groups = providerId === 'omnimux' && (!callerIntent || needsDefault) ? getModelChannelGroups(modelId, snapshot) : []
  const preferred = groups.find((group) => group.default === true)
  const lineSelectionRequired = needsDefault && !preferred

  // Pin new submissions to the admitted line so they cannot fail over to a different price.
  // Task-ID lookups without a stored or explicit group leave the group unset.
  const pinned = isCollect || callerIntent || lineSelectionRequired || (hasPublishedDefault && !preferred)
    ? undefined : pinnedChannelGroup(groups, preferred, request)
  const pinnedWire = pinned ? (pinned.wireGroup || pinned.id) : undefined
  const group = effectiveGroup ?? requestedGroup ?? pinnedWire
  // This model's lines use incompatible size protocols; an explicitly selected
  // line cannot silently fail over with a body built for another line.
  const effectiveAllowedGroups = effective ? undefined : allowedGroups
    ?? (modelId === 'gpt-image-2.5' && ['standard', 'default', 'economy', 'pro', 'gpt-image-2.5-economy', 'gpt-image-2.5-pro'].includes(requestedGroup) ? [requestedGroup] : undefined)
    ?? (pinnedWire ? [pinnedWire] : undefined)
  const hasRoutingIntent = Boolean(group || hasAllowedIntent || effectiveAllowedGroups || explicitStrategy)

  const plan = providerId === 'omnimux' && !lineSelectionRequired
    ? resolveChannelPlan(catalogModelId, {
      ...(explicitStrategy ? { strategy: request.strategy } : {}),
      group: effectiveGroup ?? fieldGroup ?? pinnedWire,
      allowedGroups: effectiveAllowedGroups,
      snapshot,
    })
    : { candidates: lineSelectionRequired ? [] : [modelId], unresolvedGroups: [] }
  if (!lineSelectionRequired && hasRoutingIntent && plan.candidates.length === 0) {
    // Fail closed: an empty plan means every requested channel was excluded or
    // unknown. Falling back to the bare model would silently widen the pool.
    const detailText = plan.unresolvedGroups.length > 0 ? plan.unresolvedGroups.join(', ') : 'no enabled channel group'
    throwUnknownGroup(
      `所选渠道分组不可用于 ${modelId}（${detailText}）`,
      effectiveGroup ?? requestedGroup ?? plan.unresolvedGroups[0],
    )
  }

  const apiKey = readProviderKey(providerId, row.apiKeyEnv, row.apiKey, env)
  return {
    providerId,
    protocol: row.protocol,
    baseUrl,
    apiKey,
    apiKeyEnv: row.apiKeyEnv,
    authMode: media.authMode || 'auto',
    modelId,
    group,
    // Reported only when the caller actually asked for a policy, so a legacy
    // request can never be mistaken for an explicit strategy choice.
    strategy: hasRoutingIntent ? (explicitStrategy ? request.strategy : 'auto') : undefined,
    candidates: plan.candidates,
    // Channel ids the plan could not resolve (unknown group, or a model with no pool).
    unresolvedGroups: plan.unresolvedGroups,
    lineSelectionRequired,
    capability,
  }
}

/**
 * Pin the catalog default for a legacy request. Keep resolution-based routing
 * for old callers that specify a resolution without choosing a line.
 *
 * @param {ReturnType<typeof getModelChannelGroups>} groups
 * @param {ReturnType<typeof getModelChannelGroups>[number] | undefined} preferred
 * @param {{ resolution?: unknown }} request
 * @returns {{ wireGroup?: string, id: string } | undefined}
 */
function pinnedChannelGroup(groups, preferred, request) {
  const resolution = typeof request?.resolution === 'string' ? request.resolution.trim() : ''
  if (resolution) {
    const matchesResolution = (group) => {
      const constraint = group?.constraints?.parameters?.resolution
      return constraint?.fixed === resolution
        || (Array.isArray(constraint?.only) && constraint.only.includes(resolution))
    }
    if (preferred && (!preferred.constraints?.parameters?.resolution || matchesResolution(preferred))) return preferred
    const matching = groups.find(matchesResolution)
    if (matching) return matching
  }
  return preferred
}

/**
 * @param {string} providerId
 * @param {string | undefined} apiKeyEnv
 * @param {string | undefined} inlineApiKey
 * @param {Record<string, string | undefined>} env
 */
function readProviderKey(providerId, apiKeyEnv, inlineApiKey, env) {
  const primary = apiKeyEnv ? env[apiKeyEnv] ?? '' : ''
  if (primary) return primary
  if (providerId === 'omnimux' && env.OMNIMUX_TOKEN) return env.OMNIMUX_TOKEN
  if (typeof inlineApiKey === 'string') return inlineApiKey
  return ''
}

/**
 * @param {ReturnType<typeof resolveMediaRoute>} route
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   store?: { resolve: () => Promise<string | undefined> },
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   allowMissingOfficialKey?: boolean,
 * }} [deps]
 * @returns {Promise<{ apiKey: string, authType: 'api-key' | 'none' }>}
 */
export async function resolveMediaAuth(route, deps = {}) {
  const env = deps.env !== undefined ? deps.env : process.env

  // The official media API accepts API keys, not console access tokens.
  // Custom providers retain their own credential format without prefix inference.
  const isUsableKey = (value) => typeof value === 'string' && Boolean(value.trim())
    && (route.providerId !== 'omnimux' || value.trim().startsWith('sk-'))
  const envKeys = [
    route.apiKeyEnv ? env?.[route.apiKeyEnv] : undefined,
    ...(route.providerId === 'omnimux' ? OFFICIAL_API_KEY_REFS.map((ref) => env?.[ref]) : []),
  ]
  const envKey = envKeys.find(isUsableKey)
  if (envKey) {
    return { apiKey: envKey.trim(), authType: 'api-key' }
  }

  // Inline provider configuration follows the same policy; only custom providers
  // may explicitly opt out of authentication with 'none'.
  if (typeof route.apiKey === 'string') {
    if (route.providerId !== 'omnimux' && route.apiKey.trim() === 'none') {
      return { apiKey: '', authType: 'none' }
    }
    if (isUsableKey(route.apiKey)) {
      return { apiKey: route.apiKey.trim(), authType: 'api-key' }
    }
  }

  // Resolve only API-key references from the current operation's credential service.
  // Login PATs and account stores are not media API credentials.
  if (route.providerId === 'omnimux' && deps.credentials && typeof deps.credentials.resolve === 'function') {
    let resolutionError
    const credKey = await resolveExplicitOfficialApiKey({
      env: {},
      credentials: deps.credentials,
      accept: isUsableKey,
      onCredentialError: (_ref, cause) => {
        resolutionError ??= cause
      },
    })
    if (credKey) {
      return { apiKey: credKey, authType: 'api-key' }
    }
    if (resolutionError) {
      throw new OmnimuxError('needs-omnimux', '读取生成服务 API 密钥失败，请检查当前凭证配置', { cause: resolutionError })
    }
  }

  // Official gateway callers can opt into the signed-in account's managed `sk-`
  // key when no explicit OMNIMUX_API_KEY / OMNIMUX_TOKEN is configured. Login
  // PATs are still rejected by `isUsableKey`.
  if (route.providerId === 'omnimux' && typeof deps.resolveOfficialApiKey === 'function') {
    let accountKey
    try {
      accountKey = await deps.resolveOfficialApiKey({ env, baseUrl: route.baseUrl })
    } catch (error) {
      if (error instanceof OmnimuxError && error.code === 'official-credential-required') {
        throw new OmnimuxError('needs-omnimux', error.message, { status: 409, cause: error })
      }
      throw error
    }
    if (isUsableKey(accountKey)) {
      return { apiKey: accountKey.trim(), authType: 'api-key' }
    }
  }

  // 4. 若均未获取到：
  if (route.providerId === 'omnimux') {
    if (deps.allowMissingOfficialKey === true) return { apiKey: '', authType: 'none' }
    throw new OmnimuxError('needs-omnimux', '生成服务需要 API 密钥，请在当前凭证中配置 OMNIMUX_API_KEY；登录凭证不能用于生成')
  }
  throw new OmnimuxError('omnimux-unconfigured', `media provider '${route.providerId}' has no apiKey configured`)
}
