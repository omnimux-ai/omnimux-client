import { OmnimuxError } from '../errors/omnimux-error.js'
import { assertGuardOutput } from '../catalog/contract/submit-guard/index.js'
import { parseTextConfig, resolveTextRoute, CHAT_MODEL_IDS } from './catalog.js'
import { completeTextViaChat } from './chat.js'
import { normalizeTextReferences } from './references.js'
import { resolveHubMediaFields } from '../media/resolve-input.js'
import { resolveScenarioChoice, readScenarioSettings, assertScenarioRequestIntent } from '../settings/runtime-mode.js'
import { parseModelAndGroup, resolveRequestChannelIntent, ROUTING_STRATEGIES } from '../catalog/serving/channel-groups.js'
import { buildModelCatalog } from '../catalog/list.js'
import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { getGatewayTextRows, getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { normalizeReasoningPolicy, resolveDeclaredReasoning } from './stream-reply.js'
import {
  dispatchOfficialChat,
  dispatchOfficialStream,
  packMediaParts,
  probeMediaReferences,
  resolveTextOutputCap,
  runOfficialSubmitGuard,
} from './official-dispatch.js'
import {
  executePinnedTextLane,
  resolveExplicitToolModel,
  resolveSessionModel,
  validatePinnedTargetModalities,
} from './pinned-lane.js'
import { executeAgentTextLane } from './agent-lane.js'
import { resolveRequiredModel } from './model-receipt.js'

function safeReadScenarioSettings(settingsService) {
  try {
    return readScenarioSettings(settingsService)
  } catch (cause) {
    console.debug('omnimux:text readScenarioSettings failed', cause instanceof Error ? cause.message : String(cause))
    return {}
  }
}

function catalogRowModalities(row) {
  if (Array.isArray(row?.inputCapability?.modalities) && row.inputCapability.modalities.length > 0) {
    return row.inputCapability.modalities
  }
  if (Array.isArray(row?.input) && row.input.length > 0) {
    return row.input
  }
  return ['text']
}

function rowCoversReferences(row, references) {
  const modalities = catalogRowModalities(row)
  return references.every((asset) => modalities.includes(asset.type))
}

function isSelectableCatalogRow(row) {
  return Boolean(row && row.selectable !== false && row.executionStatus === 'ready')
}

function normalizeAgentAlias(input) {
  if (input.model !== '@agent' && input.model !== '@local') return input
  const alias = input.model.slice(1)
  if (input.group && !['agent', 'local'].includes(input.group)) {
    throw new OmnimuxError('omnimux-invalid-request', '本机助手与所选渠道相互冲突')
  }
  if (Array.isArray(input.allowedGroups) && input.allowedGroups.length
    && !input.allowedGroups.some((group) => group === 'agent' || group === 'local')) {
    throw new OmnimuxError('omnimux-invalid-request', '本机助手不在允许渠道范围内')
  }
  return { ...input, model: undefined, group: alias }
}

function resolveTextTargetState(input, references, text, gate) {
  try { assertScenarioRequestIntent(input) }
  catch (cause) { throw new OmnimuxError('omnimux-invalid-request', cause.message) }
  // Capture the gateway snapshot once per call so channel intent, contract
  // overlay, route planning, and submit guard evaluate the same view.
  const snapshot = input.snapshot ?? resolveCurrentSnapshot().snapshot
  const requestedIntent = resolveRequestChannelIntent(input, snapshot)
  const explicitModel = typeof input.model === 'string' ? input.model.trim() : ''
  const normalizedStrategy = typeof input.strategy === 'string' ? input.strategy.trim() : ''
  const hasExplicitStrategy = ROUTING_STRATEGIES.includes(normalizedStrategy)
  const hasExplicitAllowedGroups = Array.isArray(input.allowedGroups)
    && input.allowedGroups.some((group) => typeof group === 'string' && group.trim() !== '')
  const hasExplicitCallerRoute = Boolean(
    explicitModel
    || requestedIntent.requestedChannel
    || requestedIntent.effectiveChannel
    || hasExplicitStrategy
    || hasExplicitAllowedGroups,
  )
  const runtimeSettings = safeReadScenarioSettings(input.settings)
  const explicitToolTarget = resolveExplicitToolModel(input, {
    hasExplicitCallerRoute,
    readScenarioSettingsSafe: () => runtimeSettings,
  })
  const effectiveEnv = input.env ?? process.env
  let cachedCatalog = null
  const getCatalog = () => {
    if (!cachedCatalog) {
      cachedCatalog = buildModelCatalog({ text, gate, env: effectiveEnv, settingsDefaults: runtimeSettings, snapshot })
    }
    return cachedCatalog
  }
  /** @type {{ id: string, row: Record<string, any> } | null} */
  let explicitUserDefault = null
  let sessionTarget = null
  if (explicitToolTarget === null && !hasExplicitCallerRoute) {
    const rawExplicitSetting = String(
      references.length ? (runtimeSettings.defaultAnalysisModel ?? '') : (runtimeSettings.defaultTextModel ?? ''),
    ).trim()
    const envOverlay = typeof effectiveEnv?.OMNIMUX_TEXT_DEFAULT_MODEL === 'string'
      ? effectiveEnv.OMNIMUX_TEXT_DEFAULT_MODEL.trim()
      : ''
    const hasExplicitDefault = Boolean(
      (rawExplicitSetting && rawExplicitSetting !== 'auto')
      || (envOverlay && envOverlay !== 'auto' && references.length === 0),
    )
    if (hasExplicitDefault) {
      const catalog = getCatalog()
      const metaKey = references.length ? 'analysis' : 'text'
      const meta = catalog.defaultsMeta?.[metaKey]
      const chosenId = (meta?.source === 'user' || meta?.source === 'env') ? catalog.defaults?.[metaKey] : ''
      const chosenRow = chosenId ? catalog.text.find((row) => row.id === chosenId) : undefined
      if (isSelectableCatalogRow(chosenRow) && rowCoversReferences(chosenRow, references)) {
        explicitUserDefault = { id: chosenId, row: chosenRow }
      }
    }
    if (!explicitUserDefault) {
      sessionTarget = resolveSessionModel(input)
    }
  }
  return {
    snapshot,
    requestedIntent,
    runtimeSettings,
    explicitToolTarget,
    explicitUserDefault,
    sessionTarget,
    effectiveEnv,
    getCatalog,
  }
}

function resolveOfficialDefaultText({ text, references, explicitUserDefault, getCatalog }) {
  if (explicitUserDefault && explicitUserDefault.row.source !== 'custom') {
    return { ...text, defaultModel: explicitUserDefault.id }
  }
  const catalog = getCatalog()
  // `defaults.text` is the plain-text pick; `defaults.analysis` is already a
  // compatibility-filtered multimodal pick (catalog/list.js), so a saved id
  // that can't take the references degrades to it instead of an invalid call.
  const candidate = references.length
    ? catalog.defaults.analysis || catalog.defaults.text
    : catalog.defaults.text
  const compatible = catalog.text.find((row) => row.id === candidate)
  if (compatible && rowCoversReferences(compatible, references)) {
    return { ...text, defaultModel: candidate }
  }
  if (references.length > 0) {
    const fallbackRow = catalog.text.find((row) => isSelectableCatalogRow(row) && rowCoversReferences(row, references))
    if (fallbackRow) return { ...text, defaultModel: fallbackRow.id }
  } else if (candidate) {
    return { ...text, defaultModel: candidate }
  }
  return text
}

/**
 * Validate whether the resolved target model accepts every requested reference
 * modality before reading local files or compressing oversized videos.
 * Does not touch filesystem media, credentials, or upstream providers.
 * @param {Record<string, any>} rawInput
 */
export function preflightOmnimuxTextModalities(rawInput) {
  const input = normalizeAgentAlias(rawInput)
  const references = normalizeTextReferences(input)
  if (references.length === 0) return undefined
  const text = parseTextConfig(input.text)
  const gate = input.gate ?? input.hub?.gate
  const hasComplexMedia = references.some((asset) =>
    asset.type === 'video' || asset.type === 'audio' || asset.type === 'document')
  const state = resolveTextTargetState(input, references, text, gate)
  if (state.explicitToolTarget !== null) {
    validatePinnedTargetModalities({
      pinnedTarget: state.explicitToolTarget,
      references,
      hasComplexMedia,
      text,
      gate,
      input,
      snapshot: state.snapshot,
    })
    return { snapshot: state.snapshot }
  }
  if (state.explicitUserDefault !== null) {
    if (state.explicitUserDefault.row.source !== 'custom') {
      const gatewayTextRows = getGatewayTextRows({
        ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
        snapshot: state.snapshot,
      })
      const officialText = resolveOfficialDefaultText({
        text,
        references,
        explicitUserDefault: state.explicitUserDefault,
        getCatalog: state.getCatalog,
      })
      resolveTextRoute({
        model: input.model,
        references,
        strategy: input.strategy,
        group: input.group,
        allowedGroups: input.allowedGroups,
        snapshot: state.snapshot,
      }, officialText, state.effectiveEnv, gate, gatewayTextRows, state.snapshot)
    }
    return { snapshot: state.snapshot }
  }
  if (state.sessionTarget !== null) {
    validatePinnedTargetModalities({
      pinnedTarget: state.sessionTarget,
      references,
      hasComplexMedia,
      text,
      gate,
      input,
      snapshot: state.snapshot,
    })
    return { snapshot: state.snapshot }
  }

  const gatewayTextRows = getGatewayTextRows({
    ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
    snapshot: state.snapshot,
  })
  const gatewayTextIds = new Set(gatewayTextRows.map((row) => row.id))
  const scenario = 'analysis'
  const { modelId: inputModelId } = parseModelAndGroup(input.model)
  const channelIntent = state.requestedIntent
  const targetChannel = String(channelIntent.requestedChannel || channelIntent.effectiveChannel || '').toLowerCase().trim()
  const isExplicitAgent = targetChannel === 'agent' || targetChannel === 'local'
  if (isExplicitAgent) {
    throw new OmnimuxError('omnimux-invalid-request', '本机助手只承接纯文字，请配置素材理解服务')
  }
  const explicitOfficial = channelIntent.isOfficialChannel
    || Boolean(inputModelId && (CHAT_MODEL_IDS.includes(inputModelId) || gatewayTextIds.has(inputModelId)) && !targetChannel)
  let scenarioSettings = state.runtimeSettings
  if (channelIntent.isByokChannel || explicitOfficial) {
    const binding = channelIntent.isByokChannel
      ? { channel: 'byok', provider: channelIntent.byokProvider }
      : { channel: 'official' }
    scenarioSettings = {
      ...state.runtimeSettings,
      scenarioBindings: { ...state.runtimeSettings.scenarioBindings, [scenario]: binding },
    }
  }
  if (targetChannel && !channelIntent.isByokChannel && !channelIntent.isOfficialChannel) {
    throw new OmnimuxError('unknown-group', '所选文字渠道不可用')
  }
  const choice = resolveScenarioChoice(scenarioSettings, scenario)
  if (!choice.configured) {
    if (choice.channel === 'pending') {
      throw new OmnimuxError('analysis-service-unconfigured', '素材理解服务尚未确认，请选择分析服务')
    }
    throw new OmnimuxError('omnimux-unconfigured', choice.reason || '此用途尚未配置')
  }
  if (choice.channel === 'byok') return { snapshot: state.snapshot }
  if (choice.channel === 'agent') {
    throw new OmnimuxError('omnimux-invalid-request', '本机助手只承接纯文字，请配置素材理解服务')
  }
  const officialText = !input.model
    ? resolveOfficialDefaultText({ text, references, explicitUserDefault: null, getCatalog: state.getCatalog })
    : text
  resolveTextRoute({
    model: input.model,
    references,
    strategy: input.strategy,
    group: input.group,
    allowedGroups: input.allowedGroups,
    snapshot: state.snapshot,
  }, officialText, state.effectiveEnv, gate, gatewayTextRows, state.snapshot)
  return { snapshot: state.snapshot }
}

/**
 * One-shot expert completion. Default path: `ctx.llm.stream` (text / image).
 * Video path: bypass stream + attachments and POST chat completions with
 * `image_url` + `data:video/…` (spike-locked protocol). Not a chat turn: no
 * tools, no parent messages, no dest, no poll.
 *
 * SubmitGuard admits every normalized reference and its probed metadata before
 * the attachment store or provider is called. Unsupported media is rejected.
 *
 * @param {{
 *   prompt?: string,
 *   model?: string,
 *   requireModelReceipt?: boolean,
 *   operation?: string,
 *   image?: string,
 *   video?: string,
 *   audio?: string,
 *   document?: string,
 *   audioTrack?: object,
 *   references?: import('./references.js').TextReference[],
 *   system?: string,
 *   maxTokens?: number,
 *   defaultMaxTokens?: number,
 *   signal?: AbortSignal,
 *   sessionId?: unknown,
 *   env?: Record<string, string | undefined>,
 *   text?: unknown,
 *   gate?: object,
 *   hub?: { gate?: object, text?: unknown },
 *   llm?: { stream: (options: object) => AsyncIterable<object> },
 *   attachments?: { saveImage: Function, imageLimits?: object },
 *   fetcher?: typeof fetch,
 *   apiKey?: string,
 *   baseUrl?: string,
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   settings?: { get?: (section: string) => any, describe?: () => Array<Record<string, unknown>> },
 *   agents?: { get?: (id: unknown) => { model?: { current?: () => { provider?: string, model?: string } | undefined } } | undefined },
 *   agentDefaultModel?: { currentSelection?: () => { provider?: string, model?: string } | undefined },
 *   toolModel?: string,
 *   assetMeta?: object,
 *   snapshot?: object,
 * }} input
 */
export async function executeOmnimuxText(input) {
  const requiredModel = resolveRequiredModel(input)
  input = { ...input, requiredModel }
  input = normalizeAgentAlias(input)
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) {
    throw new OmnimuxError('omnimux-invalid-request', 'prompt is required')
  }
  // Reasoning policy is opt-in per call. Background mechanical work asks for
  // `minimal`; anything unset keeps the route default so analysis and
  // multimodal deconstruction are never silently weakened.
  const reasoning = normalizeReasoningPolicy(input.reasoning)
  const text = parseTextConfig(input.text)
  input = await resolveHubMediaFields(input, {
    mediaResolver: input.mediaResolver,
    sessionId: input.sessionId,
    signal: input.signal,
  })
  const references = normalizeTextReferences(input)
  // `minimal` exists for zero-side-effect text work only. Media analysis and
  // deconstruction must keep the route default: the repair retry is text-only,
  // so a weaker first pass would ask the model to fill gaps without the source.
  if (reasoning === 'minimal' && references.length > 0) {
    throw new OmnimuxError('omnimux-invalid-request', 'reasoning: minimal 只适用于纯文本机械环节，媒体分析请使用 inherit')
  }
  const hasComplexMedia = references.some((asset) =>
    asset.type === 'video' || asset.type === 'audio' || asset.type === 'document')
  const gate = input.gate ?? input.hub?.gate

  // Model resolution when the caller did not pin an explicit model or channel:
  //   1. Plugin config `omnimux.toolModel` (or per-call `input.toolModel`) when set;
  //   2. Explicit user-configured `defaultAnalysisModel` (for media refs) or
  //      `defaultTextModel` (for plain text) when usable in the live catalog;
  //   3. Otherwise the active session model (`agents.get(sessionId).model.current()`
  //      → `agents.currentInitiator().model.current()` → `agentDefaultModel.currentSelection()`);
  //   4. Otherwise the live snapshot-bounded catalog recommendation.
  // No silent fallback or implicit model switching: unsupported modalities,
  // missing providers, or upstream errors fail loudly so the user can switch
  // models or configure `toolModel`.
  const state = resolveTextTargetState(input, references, text, gate)
  const {
    snapshot,
    requestedIntent,
    runtimeSettings,
    explicitToolTarget,
    explicitUserDefault,
    sessionTarget,
    effectiveEnv,
    getCatalog,
  } = state
  if (explicitToolTarget !== null) {
    return executePinnedTextLane({
      pinnedTarget: explicitToolTarget,
      prompt,
      references,
      hasComplexMedia,
      reasoning,
      text,
      gate,
      input,
      snapshot,
    })
  }
  if (!explicitUserDefault && sessionTarget !== null) {
    return executePinnedTextLane({
      pinnedTarget: sessionTarget,
      prompt,
      references,
      hasComplexMedia,
      reasoning,
      text,
      gate,
      input,
      snapshot,
    })
  }

  const runtime = getRuntimeContractIndex({
    ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
    snapshot,
  })
  const gatewayTextRows = getGatewayTextRows({
    ...(input.catalogIndex ? { localIndex: input.catalogIndex } : {}),
    snapshot,
  })
  const gatewayTextIds = new Set(gatewayTextRows.map((row) => row.id))
  const scenario = references.length ? 'analysis' : 'text'
  const { modelId: inputModelId } = parseModelAndGroup(input.model)
  const channelIntent = requestedIntent
  const targetChannel = String(channelIntent.requestedChannel || channelIntent.effectiveChannel || '').toLowerCase().trim()
  const isExplicitAgent = targetChannel === 'agent' || targetChannel === 'local'
  const explicitOfficial = channelIntent.isOfficialChannel
    || Boolean(inputModelId && (CHAT_MODEL_IDS.includes(inputModelId) || gatewayTextIds.has(inputModelId)) && !targetChannel)
  let scenarioSettings = runtimeSettings
  let explicitByokModel = ''
  if (explicitUserDefault) {
    if (explicitUserDefault.row.source === 'custom' && explicitUserDefault.row.providerId) {
      scenarioSettings = {
        ...runtimeSettings,
        scenarioBindings: {
          ...runtimeSettings.scenarioBindings,
          [scenario]: { channel: 'byok', provider: explicitUserDefault.row.providerId },
        },
      }
      const prefix = `${explicitUserDefault.row.providerId}:`
      explicitByokModel = explicitUserDefault.row.label
        || (explicitUserDefault.id.startsWith(prefix) ? explicitUserDefault.id.slice(prefix.length) : explicitUserDefault.id)
    } else {
      scenarioSettings = {
        ...runtimeSettings,
        scenarioBindings: {
          ...runtimeSettings.scenarioBindings,
          [scenario]: { channel: 'official' },
        },
      }
    }
  } else if (channelIntent.isByokChannel || isExplicitAgent || explicitOfficial) {
    const binding = channelIntent.isByokChannel
      ? { channel: 'byok', provider: channelIntent.byokProvider }
      : { channel: isExplicitAgent ? 'agent' : 'official' }
    scenarioSettings = {
      ...runtimeSettings,
      scenarioBindings: { ...runtimeSettings.scenarioBindings, [scenario]: binding },
    }
  }
  const choice = resolveScenarioChoice(scenarioSettings, scenario)
  if (isExplicitAgent && references.length) throw new OmnimuxError('omnimux-invalid-request', '本机助手只承接纯文字，请配置素材理解服务')
  if (targetChannel && !channelIntent.isByokChannel && !isExplicitAgent && !channelIntent.isOfficialChannel) {
    throw new OmnimuxError('unknown-group', '所选文字渠道不可用')
  }
  if (!choice.configured) {
    if (scenario === 'analysis' && choice.channel === 'pending') {
      throw new OmnimuxError('analysis-service-unconfigured', '素材理解服务尚未确认，请选择分析服务')
    }
    throw new OmnimuxError('omnimux-unconfigured', choice.reason || '此用途尚未配置')
  }
  const useByok = choice.channel === 'byok'
  const useAgent = choice.channel === 'agent'
  if (useAgent && references.length) throw new OmnimuxError('omnimux-invalid-request', '本机助手只承接纯文字，请配置素材理解服务')
  const isOfficialRequest = choice.channel === 'official'
  if (isOfficialRequest && !input.env) input = { ...input, env: effectiveEnv }

  // A saved local CLI binding owns text execution. Other agent bindings
  // retain the authenticated route and its model-selection rules.
  if (useAgent) {
    return executeAgentTextLane({
      prompt,
      inputModelId,
      references,
      runtimeSettings,
      reasoning,
      text,
      input,
    })
  }

  // The official route — its whitelist, channel plan and submit guard — only
  // applies when the request actually rides it. A BYOK endpoint knows its own
  // model names, so none of that machinery may run for it.
  //
  // Task-model split: pure text rides `defaultTextModel`; multimodal
  // understanding (references.length > 0 → analysis scenario) rides
  // `defaultAnalysisModel`. Both must still be a catalog row whose `input`
  // covers every reference asset type — a saved id that the hub no longer
  // serves or that cannot take the asset simply falls back to the catalog
  // recommendation rather than silently submitting an incompatible call.
  let officialText = text
  if (isOfficialRequest && !input.model) {
    officialText = resolveOfficialDefaultText({ text, references, explicitUserDefault, getCatalog })
  }
  const route = useByok
    ? null
    : resolveTextRoute({
      model: input.model,
      references,
      strategy: input.strategy,
      group: input.group,
      allowedGroups: input.allowedGroups,
      snapshot,
    }, officialText, input.env, gate, gatewayTextRows, snapshot)

  const maxTokens = resolveTextOutputCap(input, route ? route.maxTokens : text.maxTokens, route?.providerId)
  const system = typeof input.system === 'string' ? input.system.trim() : ''

  const wantsChannels = Boolean(route && route.routed && route.candidates.length > 0)
  const usesAccountKeyResolver = isOfficialRequest && typeof input.resolveOfficialApiKey === 'function'
  const usesDirectChat = useByok || hasComplexMedia || wantsChannels || usesAccountKeyResolver
  const { probed, assets } = await probeMediaReferences(references, input, { requireAttachments: !usesDirectChat })
  // BYOK models are user-defined; the official submit/output guard does not
  // know them, so it only runs for the official route.
  const guardPlan = useByok
    ? { plan: null, byok: true }
    : runOfficialSubmitGuard({
      prompt,
      modelId: route.modelId,
      operation: input.operation,
      assets,
      system,
      maxTokens,
      runtimeIndex: runtime.index,
      specsDir: input.specsDir,
      gate,
      snapshot,
    })

  // BYOK mode: every text request goes directly to the user's endpoint.
  // This runs before the official channel/stream split so it always wins.
  if (useByok) {
    const mediaParts = packMediaParts(references, probed)
    const hit = await input.credentials?.resolve?.(choice.credentialRef)
    const byokKey = typeof hit?.value === 'string' ? hit.value.trim() : ''
    if (!byokKey) {
      throw new OmnimuxError('omnimux-unconfigured', '自备密钥未找到，请在设置中重新填写')
    }
    const byokEndpoint = choice.endpoint
    if (!byokEndpoint) {
      throw new OmnimuxError('omnimux-unconfigured', '自备密钥缺少接口地址')
    }
    // The user's endpoint knows their model, not the official directory's.
    // An explicit caller model wins; otherwise the tested runtimeKeyModel goes.
    const byokModel = (typeof input.model === 'string' ? input.model.split('@')[0].trim() : '') || explicitByokModel || choice.model
    if (!byokModel) {
      throw new OmnimuxError('omnimux-unconfigured', '自备密钥缺少模型名')
    }
    const result = await completeTextViaChat({
      model: byokModel,
      prompt,
      system,
      maxTokens,
      mediaParts,
      env: input.env,
      fetcher: input.fetcher,
      signal: input.signal,
      apiKey: byokKey,
      requiredModel,
      credentialScope: 'byok',
      baseUrl: byokEndpoint,
      credentials: input.credentials,
    })
    if (!guardPlan?.byok) {
      assertGuardOutput(guardPlan, result, { capability: 'text' })
    }
    return result
  }

  // A channel selection cannot ride `ctx.llm.stream`: the harness resolves the
  // model id against the provider's declared list, so `model@group` fails before
  // any request. Routing intent therefore uses the same direct chat path as a
  // video input, which carries the group and its failover candidates.
  const declaredReasoning = resolveDeclaredReasoning(input.settings, route.providerId, route.modelId, reasoning)
  if (hasComplexMedia || wantsChannels || usesAccountKeyResolver) {
    return dispatchOfficialChat({
      route,
      prompt,
      system,
      maxTokens,
      references,
      probed,
      input,
      env: input.env,
      declaredReasoning,
      reasoning,
      guardPlan,
    })
  }

  if (!input.llm || typeof input.llm.stream !== 'function') {
    throw new OmnimuxError('needs-provider', 'textComplete requires ctx.llm')
  }
  return dispatchOfficialStream({
    provider: route.providerId,
    modelId: route.modelId,
    prompt,
    system,
    maxTokens,
    probed,
    input,
    declaredReasoning,
    reasoning,
    guardPlan,
  })
}
