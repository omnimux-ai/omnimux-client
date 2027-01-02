import { isModelEnabled } from '../gate/guard.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { resolveModelId } from '../catalog/contract/index.js'
import { parseModelAndGroup, resolveSnapshotDefaultGroup } from '../catalog/serving/channel-groups.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { usableSnapshotModels } from '../catalog/cloud/view.js'
import { getGatewayTextRows, getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { CHAT_MODEL_IDS, enabledTextModels, resolveTextRoute } from './catalog.js'
import { completeTextViaChat } from './chat.js'
import {
  buildStreamContent,
  isPlainObject,
  resolveDeclaredReasoning,
  resolvePiAiProviderProfile,
  streamTextReply,
} from './stream-reply.js'
import {
  dispatchOfficialChat,
  dispatchOfficialStream,
  packMediaParts,
  probeMediaReferences,
  resolveTextOutputCap,
  runOfficialSubmitGuard,
} from './official-dispatch.js'
import { createUnsupportedMediaError, describeMediaTypes } from './modality-error.js'

/**
 * Parse a stored `omnimux.toolModel` value ('provider:modelId').
 * @param {unknown} value
 * @returns {{ provider: string, model: string } | null}
 */
export function parseToolModel(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'auto') return null
  const sep = trimmed.indexOf(':')
  // The provider key never contains a colon, but a session model id can
  // (Ollama-style tags like 'llama3.1:8b'): split on the FIRST separator only
  // and let the non-empty halves decide validity.
  if (sep < 0) return { provider: '', model: '' }
  return { provider: trimmed.slice(0, sep).trim(), model: trimmed.slice(sep + 1).trim() }
}

/**
 * Normalize one `{ provider, model }` selection pair, or null when incomplete.
 * @param {unknown} selection
 * @returns {{ provider: string, model: string } | null}
 */
function readSelectionPair(selection) {
  if (!selection || typeof selection !== 'object') return null
  const row = /** @type {Record<string, unknown>} */ (selection)
  const provider = typeof row.provider === 'string' ? row.provider.trim() : ''
  const model = typeof row.model === 'string' ? row.model.trim() : ''
  return provider && model ? { provider, model } : null
}

function readAgentModel(agent) {
  if (!agent?.model || typeof agent.model.current !== 'function') return null
  try {
    return readSelectionPair(agent.model.current())
  } catch (cause) {
    console.debug('omnimux:text agent.model.current failed', cause instanceof Error ? cause.message : String(cause))
    return null
  }
}

/**
 * Resolve the active conversation's model from DSH host services:
 *   1. Session-bound `agents.get(sessionId).model.current()` when `sessionId` is provided
 *   2. Ambient `agents.currentInitiator().model.current()` inside an active agent turn
 *   3. `agentDefaultModel.currentSelection()` (updated whenever the user switches
 *      the chat model in the composer)
 * @param {{ sessionId?: unknown, agents?: any, agentDefaultModel?: any }} input
 * @returns {{ provider: string, model: string } | null}
 */
export function resolveSessionModel(input) {
  const rawSessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : input.sessionId
  const hasSessionId = rawSessionId !== undefined && rawSessionId !== null
    && (typeof rawSessionId !== 'string' || rawSessionId !== '')
  if (hasSessionId && input.agents && typeof input.agents.get === 'function') {
    try {
      const fromAgent = readAgentModel(input.agents.get(rawSessionId))
      if (fromAgent) return fromAgent
    } catch (cause) {
      console.debug('omnimux:text agents.get failed', cause instanceof Error ? cause.message : String(cause))
    }
  }
  if (input.agents && typeof input.agents.currentInitiator === 'function') {
    try {
      const fromInitiator = readAgentModel(input.agents.currentInitiator())
      if (fromInitiator) return fromInitiator
    } catch (cause) {
      console.debug('omnimux:text agents.currentInitiator failed', cause instanceof Error ? cause.message : String(cause))
    }
  }
  if (input.agentDefaultModel && typeof input.agentDefaultModel.currentSelection === 'function') {
    try {
      return readSelectionPair(input.agentDefaultModel.currentSelection())
    } catch (cause) {
      console.debug('omnimux:text agentDefaultModel.currentSelection failed', cause instanceof Error ? cause.message : String(cause))
      return null
    }
  }
  return null
}

/**
 * Resolve explicit `omnimux.toolModel` when the caller did not supply an
 * explicit model/channel/strategy override.
 * @param {Record<string, any>} input
 * @param {{ hasExplicitCallerRoute: boolean, readScenarioSettingsSafe: (settings: unknown) => Record<string, any> }} options
 * @returns {{ provider: string, model: string } | null}
 */
export function resolveExplicitToolModel(input, { hasExplicitCallerRoute, readScenarioSettingsSafe }) {
  const rawToolModel = input.toolModel !== undefined
    ? input.toolModel
    : readScenarioSettingsSafe(input.settings).toolModel
  const parsedToolModel = hasExplicitCallerRoute ? null : parseToolModel(rawToolModel)
  if (parsedToolModel !== null) {
    if (!parsedToolModel.provider || !parsedToolModel.model) {
      const stored = typeof rawToolModel === 'string' ? rawToolModel.trim() : ''
      throw new OmnimuxError('omnimux-unconfigured',
        `工具模型不可用${stored ? `（${stored}）` : ''}，请在设置中重新选择`)
    }
    return parsedToolModel
  }
  return null
}

/**
 * Resolve explicit `omnimux.toolModel` or fallback session model when the caller did
 * not supply an explicit model/channel/strategy override.
 * @param {Record<string, any>} input
 * @param {{ hasExplicitCallerRoute: boolean, readScenarioSettingsSafe: (settings: unknown) => Record<string, any> }} options
 * @returns {{ provider: string, model: string } | null}
 */
export function resolvePinnedTarget(input, options) {
  const explicitTool = resolveExplicitToolModel(input, options)
  if (explicitTool !== null) return explicitTool
  if (!options.hasExplicitCallerRoute) {
    return resolveSessionModel(input)
  }
  return null
}

function readCustomHeaders(profile, modelEntry) {
  const merged = {
    ...(isPlainObject(profile?.headers) ? profile.headers : {}),
    ...(isPlainObject(modelEntry?.headers) ? modelEntry.headers : {}),
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

function isExplicitlyDisabledOfficialModel(baseModelId, text, gate) {
  if (!baseModelId) return false
  if (!isModelEnabled(gate, baseModelId)) return true
  return (text.models ?? []).some((row) => row.id === baseModelId && row.enabled === false)
}

function contractAcceptedModalities(runtimeIndex, modelId) {
  if (!runtimeIndex || !modelId) return null
  const canonicalId = resolveModelId(runtimeIndex, modelId) ?? modelId
  const model = typeof runtimeIndex.get === 'function' ? runtimeIndex.get(canonicalId) : undefined
  if (!model || !Array.isArray(model.operations)) return null
  const modalities = new Set()
  for (const op of model.operations) {
    if (op?.output?.type !== 'text') continue
    for (const slot of Array.isArray(op.inputs) ? op.inputs : []) {
      if (typeof slot?.type === 'string' && slot.type) modalities.add(slot.type)
    }
  }
  return modalities.size > 0 ? modalities : null
}

function throwIfDelistedOfficialModel({ pinnedBaseModel, gatewayIds, gatewayTextRows, references, text, gate }) {
  if (!(gatewayIds.size > 0 && CHAT_MODEL_IDS.includes(pinnedBaseModel) && !gatewayIds.has(pinnedBaseModel))) {
    return
  }
  const requiredTypes = new Set(references.map((asset) => asset.type))
  const suggestedModels = gatewayTextRows
    .filter((row) => {
      if (!gatewayIds.has(row.id)) return false
      if (isExplicitlyDisabledOfficialModel(row.id, text, gate)) return false
      if (requiredTypes.size === 0) return true
      const mods = Array.isArray(row.inputCapability?.modalities) && row.inputCapability.modalities.length > 0
        ? row.inputCapability.modalities
        : (Array.isArray(row.input) && row.input.length > 0 ? row.input : ['text'])
      for (const type of requiredTypes) {
        if (!mods.includes(type)) return false
      }
      return true
    })
    .map((row) => row.id)
    .slice(0, 5)
  const suggested = suggestedModels[0] || ''
  throw new OmnimuxError(
    'omnimux-model-unavailable',
    `模型「${pinnedBaseModel}」当前不可用或已下架，请切换对话模型或在插件模型设置中重新选择${suggested ? `（当前推荐：${suggested}）` : ''}`,
    {
      details: {
        kind: 'text',
        savedModel: pinnedBaseModel,
        ...(suggested ? { suggestedModel: suggested } : {}),
        suggestedModels,
      },
    },
  )
}

function assertUnlistedOfficialModalities({ runtimeIndex, pinnedBaseModel, compositeModel, references }) {
  if (references.length === 0) return
  const accepted = contractAcceptedModalities(runtimeIndex, pinnedBaseModel)
  if (!accepted) return
  const unsupported = references.filter((asset) => !accepted.has(asset.type))
  if (unsupported.length > 0) {
    throw createUnsupportedMediaError({
      model: compositeModel,
      types: unsupported.map((asset) => asset.type),
    })
  }
}

function resolveNonOfficialComplexMediaProfile({ settings, pinnedTarget, compositeModel, references }) {
  const profile = resolvePiAiProviderProfile(settings, pinnedTarget.provider)
  const modelEntry = Array.isArray(profile?.models)
    ? profile.models.find((entry) => entry && typeof entry === 'object' && entry.id === pinnedTarget.model)
    : null
  const api = (typeof modelEntry?.api === 'string' && modelEntry.api.trim())
    || (typeof profile?.api === 'string' && profile.api.trim())
    || ''
  const providerBaseUrl = (typeof modelEntry?.baseUrl === 'string' && modelEntry.baseUrl.trim())
    || (typeof modelEntry?.baseURL === 'string' && modelEntry.baseURL.trim())
    || (typeof profile?.baseURL === 'string' && profile.baseURL.trim())
    || (typeof profile?.baseUrl === 'string' && profile.baseUrl.trim())
    || ''
  const complexReferences = references.filter((asset) => asset.type !== 'image')
  if (api !== 'openai-completions' || !/^https?:\/\//i.test(providerBaseUrl)) {
    throw createUnsupportedMediaError({
      model: compositeModel,
      types: complexReferences.map((asset) => asset.type),
    })
  }
  return { profile, modelEntry, providerBaseUrl, complexReferences }
}

/**
 * Validate whether a pinned session / tool model accepts the requested reference
 * modalities without reading local media files, credentials, or calling providers.
 * @param {{
 *   pinnedTarget: { provider: string, model: string },
 *   references: Array<import('./references.js').TextReference>,
 *   hasComplexMedia: boolean,
 *   text: ReturnType<import('./catalog.js').parseTextConfig>,
 *   gate: Record<string, any> | undefined,
 *   input: Record<string, any>,
 *   snapshot?: object,
 * }} params
 */
export function validatePinnedTargetModalities({
  pinnedTarget,
  references,
  hasComplexMedia,
  text,
  gate,
  input,
  snapshot,
}) {
  const compositeModel = `${pinnedTarget.provider}:${pinnedTarget.model}`
  if (pinnedTarget.provider === text.defaultProvider) {
    const { modelId: pinnedBaseModel } = parseModelAndGroup(pinnedTarget.model)
    if (isExplicitlyDisabledOfficialModel(pinnedBaseModel, text, gate)) {
      throw new OmnimuxError('unknown-model', `model '${pinnedBaseModel}' is not on the enabled text whitelist`)
    }
    const officialEnv = input.env ?? process.env
    const resolvedSnapshot = snapshot ?? input.snapshot ?? resolveCurrentSnapshot().snapshot
    const runtime = getRuntimeContractIndex({
      ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
      snapshot: resolvedSnapshot,
    })
    const gatewayTextRows = getGatewayTextRows({
      ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
      snapshot: resolvedSnapshot,
    })
    const gatewayIds = new Set(usableSnapshotModels(resolvedSnapshot).keys())
    throwIfDelistedOfficialModel({ pinnedBaseModel, gatewayIds, gatewayTextRows, references, text, gate })
    const enabledOfficial = enabledTextModels(text, gate, gatewayTextRows)
    const isWhitelisted = enabledOfficial.some((row) => row.id === pinnedBaseModel)
      && (gatewayIds.size === 0 || gatewayIds.has(pinnedBaseModel))
    if (isWhitelisted) {
      resolveTextRoute({
        model: pinnedTarget.model,
        references,
        snapshot: resolvedSnapshot,
      }, text, officialEnv, gate, gatewayTextRows, resolvedSnapshot)
      return
    }
    assertUnlistedOfficialModalities({
      runtimeIndex: runtime.index,
      pinnedBaseModel,
      compositeModel,
      references,
    })
    return
  }
  if (hasComplexMedia) {
    resolveNonOfficialComplexMediaProfile({
      settings: input.settings,
      pinnedTarget,
      compositeModel,
      references,
    })
  }
}

/**
 * Execute a pinned session / tool-model text request against either the official
 * provider (whitelisted or unlisted) or an arbitrary user-configured provider.
 * @param {{
 *   pinnedTarget: { provider: string, model: string },
 *   prompt: string,
 *   references: Array<import('./references.js').TextReference>,
 *   hasComplexMedia: boolean,
 *   reasoning: 'inherit' | 'minimal',
 *   text: ReturnType<import('./catalog.js').parseTextConfig>,
 *   gate: Record<string, any> | undefined,
 *   input: Record<string, any>,
 *   snapshot?: object,
 * }} params
 */
export async function executePinnedTextLane({
  pinnedTarget,
  prompt,
  references,
  hasComplexMedia,
  reasoning,
  text,
  gate,
  input,
  snapshot,
}) {
  const pinnedMaxTokens = resolveTextOutputCap(input, text.maxTokens, pinnedTarget.provider)
  const pinnedSystem = typeof input.system === 'string' ? input.system.trim() : ''
  const compositeModel = `${pinnedTarget.provider}:${pinnedTarget.model}`

  // Official OmniMux provider: enforce gate/disable rules symmetrically,
  // honor Contract v2 whitelist + SubmitGuard + @group candidates for
  // whitelisted models, and keep unlisted official session models (such as
  // the fresh desktop default `deepseek-v4-flash`) working on their
  // supported modalities while failing loudly on unsupported media.
  if (pinnedTarget.provider === text.defaultProvider) {
    const { modelId: pinnedBaseModel, group: pinnedInlineGroup } = parseModelAndGroup(pinnedTarget.model)
    if (isExplicitlyDisabledOfficialModel(pinnedBaseModel, text, gate)) {
      throw new OmnimuxError('unknown-model', `model '${pinnedBaseModel}' is not on the enabled text whitelist`)
    }
    const officialEnv = input.env ?? process.env
    const resolvedSnapshot = snapshot ?? input.snapshot ?? resolveCurrentSnapshot().snapshot
    const runtime = getRuntimeContractIndex({
      ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
      snapshot: resolvedSnapshot,
    })
    const gatewayTextRows = getGatewayTextRows({
      ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
      snapshot: resolvedSnapshot,
    })
    const gatewayIds = new Set(usableSnapshotModels(resolvedSnapshot).keys())
    throwIfDelistedOfficialModel({ pinnedBaseModel, gatewayIds, gatewayTextRows, references, text, gate })
    const enabledOfficial = enabledTextModels(text, gate, gatewayTextRows)
    const isWhitelisted = enabledOfficial.some((row) => row.id === pinnedBaseModel)
      && (gatewayIds.size === 0 || gatewayIds.has(pinnedBaseModel))

    if (isWhitelisted) {
      const route = resolveTextRoute({
        model: pinnedTarget.model,
        references,
        snapshot: resolvedSnapshot,
      }, text, officialEnv, gate, gatewayTextRows, resolvedSnapshot)
      // Declared downgrade target for this exact route: chat and stream lanes
      // read the same declaration so the reported effort cannot drift.
      const declaredReasoning = resolveDeclaredReasoning(input.settings, text.defaultProvider, route.modelId, reasoning)
      const wantsDirectChat = hasComplexMedia
        || (route.routed && route.candidates.length > 0)
        || typeof input.resolveOfficialApiKey === 'function'
      if (wantsDirectChat) {
        const { probed, assets } = await probeMediaReferences(references, input, { requireAttachments: false })
        const guardPlan = runOfficialSubmitGuard({
          prompt,
          modelId: route.modelId,
          operation: input.operation,
          assets,
          system: pinnedSystem,
          maxTokens: pinnedMaxTokens,
          runtimeIndex: runtime.index,
          specsDir: input.specsDir,
          gate,
          snapshot: resolvedSnapshot,
        })
        return dispatchOfficialChat({
          route,
          prompt,
          system: pinnedSystem,
          maxTokens: pinnedMaxTokens,
          references,
          probed,
          input,
          env: officialEnv,
          declaredReasoning,
          reasoning,
          guardPlan,
          modelOverride: compositeModel,
        })
      }
      if (!input.llm || typeof input.llm.stream !== 'function') {
        throw new OmnimuxError('needs-provider', 'textComplete requires ctx.llm')
      }
      const { probed, assets } = await probeMediaReferences(references, input, { requireAttachments: true })
      const guardPlan = runOfficialSubmitGuard({
        prompt,
        modelId: route.modelId,
        operation: input.operation,
        assets,
        system: pinnedSystem,
        maxTokens: pinnedMaxTokens,
        runtimeIndex: runtime.index,
        specsDir: input.specsDir,
        gate,
        snapshot: resolvedSnapshot,
      })
      return dispatchOfficialStream({
        provider: pinnedTarget.provider,
        modelId: route.modelId,
        prompt,
        system: pinnedSystem,
        maxTokens: pinnedMaxTokens,
        probed,
        input,
        declaredReasoning,
        reasoning,
        guardPlan,
        modelOverride: compositeModel,
      })
    }

    // Unlisted official session models (for example the desktop default) have
    // no whitelist row; resolve their declaration by the same base model id.
    const unlistedReasoning = resolveDeclaredReasoning(input.settings, text.defaultProvider, pinnedBaseModel, reasoning)

    assertUnlistedOfficialModalities({
      runtimeIndex: runtime.index,
      pinnedBaseModel,
      compositeModel,
      references,
    })
    if (hasComplexMedia || Boolean(pinnedInlineGroup) || typeof input.resolveOfficialApiKey === 'function') {
      const { probed } = await probeMediaReferences(references, input, { requireAttachments: false })
      const mediaParts = packMediaParts(references, probed)
      const unlistedGroup = pinnedInlineGroup
        ? undefined
        : resolveSnapshotDefaultGroup(pinnedBaseModel, resolvedSnapshot)
      const officialResult = await completeTextViaChat({
        model: pinnedTarget.model,
        ...(unlistedGroup ? { group: unlistedGroup } : {}),
        prompt,
        system: pinnedSystem,
        maxTokens: pinnedMaxTokens,
        mediaParts,
        env: officialEnv,
        fetcher: input.fetcher,
        signal: input.signal,
        apiKey: input.apiKey,
        baseUrl: input.baseUrl,
        credentials: input.credentials,
        settings: input.settings,
        resolveOfficialApiKey: input.resolveOfficialApiKey,
        ...(unlistedReasoning ? { reasoningEffort: unlistedReasoning.wire } : {}),
      })
      return {
        ...officialResult,
        model: compositeModel,
        ...(reasoning === 'inherit' ? {} : { reasoningEffort: unlistedReasoning?.effort ?? null }),
      }
    }
  }

  // Text and image inputs ride DSH native `ctx.llm.stream` on the exact
  // pinned provider:model; adapter, modality, and upstream errors surface
  // directly with zero fallback.
  if (!hasComplexMedia) {
    if (!input.llm || typeof input.llm.stream !== 'function') {
      throw new OmnimuxError('needs-provider', 'textComplete requires ctx.llm')
    }
    const { probed } = await probeMediaReferences(references, input, { requireAttachments: true })
    const content = await buildStreamContent(prompt, probed, input.attachments)
    const pinnedReasoning = resolveDeclaredReasoning(input.settings, pinnedTarget.provider, pinnedTarget.model, reasoning)
    const streamed = await streamTextReply(input.llm, {
      provider: pinnedTarget.provider,
      model: pinnedTarget.model,
      prompt,
      system: pinnedSystem,
      maxTokens: pinnedMaxTokens,
      content,
      signal: input.signal,
      sessionId: input.sessionId,
      reasoningPolicy: reasoning,
      ...(pinnedReasoning ? { preferredEffort: pinnedReasoning.effort } : {}),
    })
    return { ...streamed, model: compositeModel }
  }

  // Complex media (video / audio / document) on a non-omnimux session or
  // tool provider: stay strictly on the pinned provider:model. Only an
  // `openai-completions` profile with an explicit http(s) baseURL can carry
  // inline data URIs; every other protocol fails loudly without switching
  // models or leaking official credentials.
  const {
    profile,
    modelEntry,
    providerBaseUrl,
    complexReferences,
  } = resolveNonOfficialComplexMediaProfile({
    settings: input.settings,
    pinnedTarget,
    compositeModel,
    references,
  })
  const keyRef = typeof profile?.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : ''
  if (!keyRef) {
    throw new OmnimuxError(
      'omnimux-unconfigured',
      `当前模型提供方（${pinnedTarget.provider}）未配置凭据引用，无法发送${describeMediaTypes(complexReferences)}请求`,
    )
  }
  let providerApiKey = ''
  if (input.credentials && typeof input.credentials.resolve === 'function') {
    try {
      const hit = await input.credentials.resolve(keyRef)
      providerApiKey = typeof hit?.value === 'string' ? hit.value.trim() : ''
    } catch {
      throw new OmnimuxError(
        'omnimux-unconfigured',
        `无法读取模型提供方（${pinnedTarget.provider}）凭据 ${keyRef}，请检查凭据服务`,
      )
    }
  }
  const lookupEnv = input.env ?? process.env
  if (!providerApiKey && Object.hasOwn(lookupEnv, keyRef) && typeof lookupEnv[keyRef] === 'string') {
    providerApiKey = lookupEnv[keyRef].trim()
  }
  if (!providerApiKey) {
    throw new OmnimuxError(
      'omnimux-unconfigured',
      `当前模型提供方（${pinnedTarget.provider}）缺少凭据 ${keyRef}，请在模型设置中配置后重试`,
    )
  }
  const { probed } = await probeMediaReferences(references, input, { requireAttachments: false })
  const mediaParts = packMediaParts(references, probed)
  const customHeaders = readCustomHeaders(profile, modelEntry)
  const directResult = await completeTextViaChat({
    model: pinnedTarget.model,
    prompt,
    system: pinnedSystem,
    maxTokens: pinnedMaxTokens,
    mediaParts,
    env: {},
    fetcher: input.fetcher,
    signal: input.signal,
    apiKey: providerApiKey,
    baseUrl: providerBaseUrl,
    preserveBaseUrl: true,
    ...(customHeaders ? { headers: customHeaders } : {}),
    credentialScope: 'byok',
  })
  return { ...directResult, model: compositeModel }
}
