import { OmnimuxError } from '../errors/omnimux-error.js'
import { isSafeAgentModel, runAgentText } from '../agents/local.js'
import { getAcpAgent } from '../agents/cli-registry.js'
import { isCliChatEnabled } from '../agents/cli-chat-settings.js'
import { subscriptionSpecFor } from '../agents/cli-credential-import.js'
import {
  hasStoredSubscriptionRecord,
  listLiveProviderModels,
  pickSubscriptionModel,
} from '../agents/llm-route-sync.js'
import { readPiAiProviderProfile } from '../settings/pi-ai-store.js'
import { streamTextReply } from './stream-reply.js'
import { resolveTextOutputCap } from './official-dispatch.js'
import { modelReceiptMissing } from './model-receipt.js'

/**
 * Execute a pure-text request against the configured local ACP agent, CLI subscription
 * route, or headless agent runner.
 * @param {{
 *   prompt: string,
 *   inputModelId: string,
 *   references: Array<import('./references.js').TextReference>,
 *   runtimeSettings: Record<string, any>,
 *   reasoning: 'inherit' | 'minimal',
 *   text: ReturnType<import('./catalog.js').parseTextConfig>,
 *   input: Record<string, any>,
 * }} params
 */
export async function executeAgentTextLane({
  prompt,
  inputModelId,
  references,
  runtimeSettings,
  reasoning,
  text,
  input,
}) {
  if (references.length > 0) {
    throw new OmnimuxError('omnimux-invalid-request', '本机助手目前只承接纯文字任务')
  }
  const agentId = String(runtimeSettings?.runtimeAgentId ?? '').trim()
  const { requiredModel } = input
  const agentModel = requiredModel || inputModelId || String(runtimeSettings?.runtimeAgentModel ?? '').trim()
  const useLocalCli = runtimeSettings?.runtimeAgentUseCli === true
  const acp = getAcpAgent(agentId)
  if (useLocalCli && !acp && agentModel && !isSafeAgentModel(agentModel)) {
    throw new OmnimuxError('unknown-model', '本机 CLI 模型不可用，请重新扫描后选择模型')
  }
  const subscriptionSpec = useLocalCli ? null : subscriptionSpecFor(agentId)
  const cliOwned = subscriptionSpec && runtimeSettings?.cliCatalogSources?.[subscriptionSpec.agentId] === 'cli'
  if (!useLocalCli && acp && isCliChatEnabled(runtimeSettings, agentId)) {
    if (requiredModel) throw modelReceiptMissing()
    const { providerId } = acp
    const liveModels = await listLiveProviderModels(input.llm, providerId)
    const model = agentModel || liveModels[0]?.id
    if (!liveModels.some((entry) => entry.id === model)) {
      throw new OmnimuxError('omnimux-failed', '本机助手模型不可用，请重新扫描本机 CLI')
    }
    const streamed = await streamTextReply(input.llm, {
      provider: providerId,
      model,
      system: input.system,
      maxTokens: resolveTextOutputCap(input, text.maxTokens, providerId),
      content: [{ type: 'text', text: prompt }],
      signal: input.signal,
      sessionId: input.sessionId,
    })
    return { ...streamed, model: `${providerId}:${model}` }
  }
  if (subscriptionSpec && input.llm && typeof input.llm.stream === 'function') {
    const routeProfile = readPiAiProviderProfile(input.settings, input.configEditor, subscriptionSpec.providerId)
    const hasExplicitApiKey = Boolean(
      routeProfile && typeof routeProfile.apiKeyEnv === 'string' && routeProfile.apiKeyEnv.trim(),
    )
    const credentialReady = !hasExplicitApiKey && (
      input.credentials
        ? await hasStoredSubscriptionRecord(input.credentials, subscriptionSpec.recordKey)
        : true
    )
    const liveModels = credentialReady
      ? await listLiveProviderModels(input.llm, subscriptionSpec.providerId)
      : []
    const selectedModel = agentModel || liveModels[0]?.id
    const subscriptionModel = cliOwned || requiredModel
      ? liveModels.find(({ id }) => id === selectedModel)?.id
      : pickSubscriptionModel(subscriptionSpec, liveModels, agentModel)
    if ((cliOwned || requiredModel) && liveModels.length > 0 && !subscriptionModel) {
      throw new OmnimuxError('unknown-model', '订阅清单中没有所选模型，请重新扫描本机 CLI')
    }
    if (subscriptionModel) {
      const system = typeof input.system === 'string' ? input.system.trim() : ''
      const maxTokens = resolveTextOutputCap(input, text.maxTokens, subscriptionSpec.providerId)
      const streamed = await streamTextReply(input.llm, {
        provider: subscriptionSpec.providerId,
        model: subscriptionModel,
        requiredModel,
        prompt,
        system,
        maxTokens,
        content: [{ type: 'text', text: prompt }],
        signal: input.signal,
        sessionId: input.sessionId,
        reasoningPolicy: reasoning,
      })
      return {
        ...streamed,
        model: `${subscriptionSpec.providerId}:${subscriptionModel}`,
      }
    }
  }
  if (requiredModel) throw modelReceiptMissing()
  if (cliOwned) {
    throw new OmnimuxError('omnimux-unconfigured', '导入的 CLI 订阅不可用，请重新连接本机 CLI')
  }
  try {
    const agentRequest = { id: agentId, prompt, model: agentModel }
    const text2 = typeof input.agentRun === 'function'
      ? await input.agentRun(agentRequest)
      : await runAgentText(agentRequest, {
        useQwenAcp: useLocalCli,
        system: input.system,
        signal: input.signal,
      })
    const result = {
      mode: 'live',
      model: String(runtimeSettings?.runtimeAgentId ?? 'agent'),
      text: text2,
    }
    if (agentModel) {
      result.agentModel = agentModel
    }
    return result
  } catch (error) {
    const message = typeof error?.message === 'string' ? error.message : String(error)
    throw new OmnimuxError('omnimux-failed', message)
  }
}
