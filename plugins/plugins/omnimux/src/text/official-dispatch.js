import { OmnimuxError } from '../errors/omnimux-error.js'
import {
  assertGuardOutput,
  assertGuardSubmit,
} from '../catalog/contract/submit-guard/index.js'
import { acpAgentForProvider } from '../agents/cli-chat-settings.js'
import { completeTextViaChat } from './chat.js'
import { probeTextImage, toImageUrlPart } from './image.js'
import { loadTextVideo, toVideoImageUrlPart } from './video.js'
import { loadTextAudio, toAudioImageUrlPart } from './audio.js'
import { loadTextDocument, toDocumentImageUrlPart } from './document.js'
import { buildStreamContent, streamTextReply } from './stream-reply.js'

export const MEDIA_TYPE_LABELS = Object.freeze({
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
})

/**
 * Format a human-readable list of reference media modalities for error messages.
 * @param {Array<{ type: string }>} references
 * @returns {string}
 */
export function describeMediaTypes(references) {
  const labels = [...new Set(references.map((asset) => MEDIA_TYPE_LABELS[asset.type] || asset.type))]
  return labels.join(' / ') || '多模态'
}

/**
 * Probe and normalize every multimodal reference asset for a text request.
 * @param {Array<import('./references.js').TextReference>} references
 * @param {Record<string, any>} input
 * @param {{ requireAttachments?: boolean }} [options]
 * @returns {Promise<{ probed: Array<any>, assets: Array<any> }>}
 */
export async function probeMediaReferences(references, input, { requireAttachments = false } = {}) {
  const hasImage = references.some((asset) => asset.type === 'image')
  if (hasImage && requireAttachments && (!input.attachments || typeof input.attachments.saveImage !== 'function')) {
    throw new OmnimuxError('needs-provider', 'image input requires ctx.attachments')
  }
  const probed = []
  const assets = []
  const imageAttachments = input.attachments ?? {}
  for (const asset of references) {
    const media = asset.type === 'image'
      ? await probeTextImage(asset.pathOrUrl, { attachments: imageAttachments, fetcher: input.fetcher, signal: input.signal })
      : asset.type === 'video'
        ? await loadTextVideo(asset.pathOrUrl, { signal: input.signal, fetcher: input.fetcher })
        : asset.type === 'audio'
          ? await loadTextAudio(asset.pathOrUrl, { signal: input.signal, fetcher: input.fetcher })
          : asset.type === 'document'
            ? await loadTextDocument(asset.pathOrUrl, { signal: input.signal, fetcher: input.fetcher })
            : null
    if (!media) {
      throw new OmnimuxError('omnimux-invalid-request', `text completion does not support ${asset.type} input`)
    }
    probed.push(media)
    assets.push({ ...asset, mime: media.mediaType, sizeBytes: media.sizeBytes ?? media.bytes })
  }
  return { probed, assets }
}

/**
 * Encode probed media objects into chat-completion multimodal `image_url` parts.
 * @param {Array<{ type: string }>} references
 * @param {Array<any>} probed
 * @returns {Array<object>}
 */
export function packMediaParts(references, probed) {
  const mediaParts = []
  for (const [index, asset] of references.entries()) {
    const media = probed[index]
    if (!media) continue
    if (asset.type === 'video') mediaParts.push(toVideoImageUrlPart(media))
    else if (asset.type === 'image') mediaParts.push(toImageUrlPart(media))
    else if (asset.type === 'audio') mediaParts.push(toAudioImageUrlPart(media))
    else if (asset.type === 'document') mediaParts.push(toDocumentImageUrlPart(media))
  }
  return mediaParts
}

/**
 * Build a predicate checking whether a model id is allowed by the active gate.
 * @param {Record<string, any> | undefined} gate
 * @returns {((modelId: string) => boolean) | undefined}
 */
export function buildGateAllows(gate) {
  if (!gate) return undefined
  return (modelId) => {
    const models = gate.models
    if (models && typeof models === 'object' && modelId in models) {
      return models[modelId] !== false
    }
    return true
  }
}

/**
 * Resolve effective output token limit; ACP providers reject implicit caps.
 * @param {Record<string, any>} input
 * @param {number | undefined} configured
 * @param {string | undefined} provider
 * @returns {number | undefined}
 */
export function resolveTextOutputCap(input, configured, provider) {
  // ACP has no output-cap control. Leave omitted caps unset and let the
  // adapter report an explicit cap as unsupported.
  const requested = input.maxTokens
  if (acpAgentForProvider(provider)) return requested
  return typeof requested === 'number' && Number.isFinite(requested) && requested > 0
    ? requested
    : (input.defaultMaxTokens ?? configured)
}

/**
 * Run canonical Contract v2 SubmitGuard admission for `textComplete`.
 * @param {{
 *   prompt: string,
 *   modelId: string,
 *   operation?: string,
 *   assets: Array<any>,
 *   system: string,
 *   maxTokens?: number,
 *   runtimeIndex: unknown,
 *   specsDir?: string,
 *   gate?: Record<string, any>,
 *   snapshot?: object,
 * }} params
 */
export function runOfficialSubmitGuard({
  prompt,
  modelId,
  operation,
  assets,
  system,
  maxTokens,
  runtimeIndex,
  specsDir,
  gate,
  snapshot,
}) {
  return assertGuardSubmit(
    {
      prompt,
      model: modelId,
      operation,
      assets,
      system,
      maxTokens,
      seam: 'textComplete',
      capability: 'text',
    },
    {
      index: runtimeIndex,
      specsDir,
      seam: 'textComplete',
      capability: 'text',
      outputType: 'text',
      gateAllows: buildGateAllows(gate),
      ...(snapshot !== undefined ? { snapshot } : {}),
    },
  )
}

/**
 * Dispatch an official chat completion request, run OutputGuard, and attach metadata.
 * @param {{
 *   route: { modelId: string, group?: string, routed?: boolean, candidates?: string[] },
 *   prompt: string,
 *   system: string,
 *   maxTokens?: number,
 *   references: Array<{ type: string }>,
 *   probed: Array<any>,
 *   input: Record<string, any>,
 *   env?: Record<string, string | undefined>,
 *   declaredReasoning: { effort: string, wire: string } | null,
 *   reasoning: 'inherit' | 'minimal',
 *   guardPlan: any,
 *   modelOverride?: string,
 * }} params
 */
export async function dispatchOfficialChat({
  route,
  prompt,
  system,
  maxTokens,
  references,
  probed,
  input,
  env,
  declaredReasoning,
  reasoning,
  guardPlan,
  modelOverride,
}) {
  const mediaParts = packMediaParts(references, probed)
  const result = await completeTextViaChat({
    model: route.modelId,
    candidates: route.candidates,
    ...(!route.routed && route.group ? { group: route.group } : {}),
    prompt,
    system,
    maxTokens,
    mediaParts,
    env,
    fetcher: input.fetcher,
    signal: input.signal,
    apiKey: input.apiKey,
    baseUrl: input.baseUrl,
    credentials: input.credentials,
    settings: input.settings,
    resolveOfficialApiKey: input.resolveOfficialApiKey,
    requiredModel: input.requiredModel,
    ...(declaredReasoning ? { reasoningEffort: declaredReasoning.wire } : {}),
  })
  assertGuardOutput(guardPlan, result, { capability: 'text' })
  return {
    ...result,
    ...(modelOverride ? { model: modelOverride } : {}),
    ...(reasoning === 'inherit' ? {} : { reasoningEffort: declaredReasoning?.effort ?? null }),
  }
}

/**
 * Dispatch an official `ctx.llm.stream` completion, save image attachments, and run OutputGuard.
 * @param {{
 *   provider: string,
 *   modelId: string,
 *   prompt: string,
 *   system: string,
 *   maxTokens?: number,
 *   probed: Array<any>,
 *   input: Record<string, any>,
 *   declaredReasoning: { effort: string, wire: string } | null,
 *   reasoning: 'inherit' | 'minimal',
 *   guardPlan: any,
 *   modelOverride?: string,
 * }} params
 */
export async function dispatchOfficialStream({
  provider,
  modelId,
  prompt,
  system,
  maxTokens,
  probed,
  input,
  declaredReasoning,
  reasoning,
  guardPlan,
  modelOverride,
}) {
  const content = await buildStreamContent(prompt, probed, input.attachments)
  const streamed = await streamTextReply(input.llm, {
    provider,
    model: modelId,
    requiredModel: input.requiredModel,
    prompt,
    system,
    maxTokens,
    content,
    signal: input.signal,
    sessionId: input.sessionId,
    reasoningPolicy: reasoning,
    ...(declaredReasoning ? { preferredEffort: declaredReasoning.effort } : {}),
  })
  assertGuardOutput(guardPlan, streamed, { capability: 'text' })
  return modelOverride ? { ...streamed, model: modelOverride } : streamed
}
