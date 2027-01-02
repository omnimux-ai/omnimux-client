import { OmnimuxError } from '../errors/omnimux-error.js'
import { readPiAiProviderProfile } from '../settings/pi-ai-store.js'
import { saveProbedTextImage } from './image.js'
import { assertRequestedModel, verifyModelReceipt } from './model-receipt.js'

/** 识别已知思考通道引导词/纯思考断言的前缀特征 */
const REASONING_PREAMBLE_RE = /^(?:i['’]?m\s+thinking\s+through|let\s+me\s+think|thinking\s+process|thought\s*:)/i

/**
 * One-shot calls may ask for a cheaper reasoning policy than the session
 * default. `inherit` keeps whatever the route resolves on its own; `minimal`
 * picks the lowest level the selected model actually declares. It never
 * invents a level the route did not advertise.
 */
export const REASONING_POLICIES = Object.freeze(['inherit', 'minimal'])

/** DSH reasoning levels, least to greatest effort. */
export const THINKING_ORDER = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Read one provider's effective `llm-pi-ai` settings profile.
 * When DSH supplies `descriptor.value.providers`, treat it as authoritative
 * (already applying `base` + `user` + unset removals) so deleted base providers
 * or fields are never resurrected.
 * @param {unknown} settingsService
 * @param {string} providerId
 * @returns {Record<string, unknown> | null}
 */
export function resolvePiAiProviderProfile(settingsService, providerId) {
  return readPiAiProviderProfile(settingsService, null, providerId, {
    layer: 'effective',
    allowGet: true,
    onError: (stage, cause) => {
      console.debug(`omnimux:text settings.${stage} failed`, cause instanceof Error ? cause.message : String(cause))
    },
  })
}

/**
 * Validate and normalize the requested reasoning policy.
 * @param {unknown} value
 * @returns {'inherit' | 'minimal'}
 */
export function normalizeReasoningPolicy(value) {
  if (value === undefined || value === null || value === '') return 'inherit'
  const policy = typeof value === 'string' ? value.trim() : ''
  if (!REASONING_POLICIES.includes(policy)) {
    throw new OmnimuxError('omnimux-invalid-request', `reasoning must be one of: ${REASONING_POLICIES.join(', ')}`)
  }
  return /** @type {'inherit' | 'minimal'} */ (policy)
}

/**
 * Lowest reasoning level a provider profile explicitly declares for one model,
 * together with the wire value that level maps to.
 *
 * Only the declaration is trusted: an undeclared dialect is never guessed, so a
 * route that publishes no `reasoningEfforts` keeps its own default. `off` is
 * skipped because it means "omit the option", which is the provider default
 * rather than a downgrade.
 * @param {unknown} settingsService
 * @param {string} providerId
 * @param {string} modelId
 * @param {'inherit' | 'minimal'} policy
 * @returns {{ effort: string, wire: string } | null}
 */
export function resolveDeclaredReasoning(settingsService, providerId, modelId, policy) {
  if (policy !== 'minimal') return null
  const profile = resolvePiAiProviderProfile(settingsService, providerId)
  if (!profile || !modelId) return null
  const compat = isPlainObject(profile.compat) ? profile.compat : {}
  if (compat.supportsReasoningEffort === false) return null
  const entry = Array.isArray(profile.models)
    ? profile.models.find((row) => isPlainObject(row) && row.id === modelId)
    : undefined
  const declared = isPlainObject(entry) && isPlainObject(entry.reasoningEfforts) ? entry.reasoningEfforts : null
  if (!declared) return null
  const effort = THINKING_ORDER.find((level) => level !== 'off'
    && typeof declared[level] === 'string' && declared[level].trim() !== '')
  if (!effort) return null
  return { effort, wire: String(declared[effort]).trim() }
}

/**
 * Pick the effort to send on a prepared `ctx.llm` call.
 *
 * A declared level is sent only when the adapter advertises it. With no
 * declaration, or with a level the adapter does not accept, nothing is sent and
 * the route keeps its own default. Returning `null` leaves the call untouched.
 * @param {{ reasoning?: { efforts?: Array<{ id?: unknown }> } }} model
 * @param {string | undefined} preferredEffort
 * @returns {string | null}
 */
export function selectAdapterEffort(model, preferredEffort) {
  // Only a level the provider profile actually declared may be sent: pi-ai
  // reports synthetic `off`/`minimal` entries for hand-declared models, and
  // sending one would name a level the upstream never promised.
  if (!preferredEffort) return null
  const efforts = Array.isArray(model?.reasoning?.efforts)
    ? model.reasoning.efforts.map((row) => row?.id).filter((id) => typeof id === 'string' && id)
    : []
  return efforts.includes(preferredEffort) ? preferredEffort : null
}

/**
 * Build the `ctx.llm.stream` multimodal user content array, saving any probed images.
 * @param {string} prompt
 * @param {Array<any>} probed
 * @param {any} attachments
 * @returns {Promise<Array<object>>}
 */
export async function buildStreamContent(prompt, probed, attachments) {
  const content = [{ type: 'text', text: prompt }]
  for (const media of probed) {
    const attachment = await saveProbedTextImage(media, attachments)
    content.push({ type: 'image', attachment })
  }
  return content
}

/**
 * Collect one `ctx.llm.stream` completion into the textComplete result shape.
 *
 * Shared by the catalog route (provider=hub default) and the pinned session /
 * tool-model lane (provider=session provider key) so reasoning-channel
 * filtering, finish-error mapping, and the empty-body guard stay identical on
 * both paths.
 *
 * @param {{ stream: (options: object) => AsyncIterable<object>, prepareCall?: (config: object, signal: AbortSignal | undefined, configure: (controls: object, model: object) => object) => Promise<{ config: object, stream: (options: object) => AsyncIterable<object> }> }} llm
 * @param {{ provider: string, model: string, requiredModel?: string, prompt: string, system: string, maxTokens?: number, content: Array<object>, signal?: AbortSignal, sessionId?: unknown, reasoningPolicy?: string, preferredEffort?: string }} input
 */
export async function streamTextReply(llm, input) {
  const { requiredModel } = input
  assertRequestedModel(requiredModel, input.model)
  const policy = normalizeReasoningPolicy(input.reasoningPolicy)
  const config = { provider: input.provider, model: input.model, maxTokens: input.maxTokens }
  const request = {
    messages: [{ role: 'user', content: input.content }],
    // Mark auxiliary one-shot text-tool calls so stateful chat adapters isolate them from live conversation sessions.
    purpose: input.purpose ?? 'text-complete',
    ...(input.system ? { system: input.system } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
  }
  /** Effective level, recorded only when a downgrade was requested. */
  let appliedEffort = null
  let stream
  if (policy === 'minimal' && typeof llm.prepareCall === 'function') {
    // `prepareCall` resolves the exact model metadata and materializes adapter
    // defaults before dispatch; it also re-validates the level, so an effort the
    // adapter does not advertise is never sent.
    const prepared = await llm.prepareCall(config, input.signal, (controls, model) => {
      const effort = selectAdapterEffort(model, input.preferredEffort)
      if (!effort) return controls
      appliedEffort = effort
      return { ...controls, reasoningEffort: effort }
    })
    assertRequestedModel(requiredModel, prepared.config.model)
    stream = prepared.stream({ ...prepared.config, ...request })
  } else {
    // Legacy or test hosts expose only `stream`; keep the untouched call.
    stream = llm.stream({ ...config, ...request })
  }
  let assembled = ''
  let sawReasoning = false
  let finish
  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== 'object') continue
    const row = /** @type {Record<string, unknown>} */ (chunk)
    // Reasoning is a separate channel: it must never accumulate into the body,
    // otherwise a thinking preamble ships as the business answer.
    if (typeof row.type === 'string' && (row.type === 'reasoning-delta' || row.type === 'reasoning'
      || row.type === 'thinking-delta' || row.type === 'thinking')) {
      sawReasoning = true
      continue
    }
    if (row.type === 'text-delta' && typeof row.text === 'string') assembled += row.text
    if (row.type === 'block-end' && row.block && typeof row.block === 'object') {
      const block = /** @type {Record<string, unknown>} */ (row.block)
      if (block.type === 'reasoning' || block.type === 'thinking') {
        sawReasoning = true
        continue
      }
      if (block.type === 'text' && typeof block.text === 'string') {
        // A closed text block is authoritative for its own content: prefer it
        // over whatever partial deltas preceded it, especially if preceding deltas
        // only held reasoning preambles.
        const trimmedCurrent = assembled.trim()
        if (!trimmedCurrent || REASONING_PREAMBLE_RE.test(trimmedCurrent) || block.text.length > assembled.length) {
          assembled = block.text
        }
      }
    }
    if (row.type === 'finish') finish = row
  }
  const reason = finish && typeof finish.reason === 'object' && finish.reason
    ? /** @type {Record<string, unknown>} */ (finish.reason)
    : undefined
  if (reason?.kind === 'error' || reason?.kind === 'aborted') {
    const failure = reason.failure && typeof reason.failure === 'object'
      ? /** @type {Record<string, unknown>} */ (reason.failure)
      : undefined
    const message = typeof failure?.message === 'string' && failure.message.trim()
      ? failure.message
      : `text complete ${reason.kind}`
    throw new OmnimuxError('omnimux-failed', message)
  }
  const trimmedFinal = assembled.trim()
  if (!trimmedFinal || (REASONING_PREAMBLE_RE.test(trimmedFinal) && trimmedFinal.length < 120)) {
    throw new OmnimuxError('omnimux-invalid-response', (sawReasoning || REASONING_PREAMBLE_RE.test(trimmedFinal))
      ? '模型只返回了思考过程，没有给出正文，请重试或降低推理等级'
      : 'text complete produced no text')
  }
  let modelReceipt
  if (requiredModel) {
    const receipt = finish?.replayState?.response
    // Pi AI retains the provider-reported identity separately from the dispatched model.
    const reported = receipt?.kind === 'pi-ai' && receipt.version === 2 ? receipt : undefined
    modelReceipt = verifyModelReceipt(requiredModel, reported?.model, [reported?.responseModel])
  }
  return {
    mode: 'live',
    model: input.model,
    text: assembled,
    ...(modelReceipt ? { modelReceipt } : {}),
    ...(policy === 'inherit' ? {} : { reasoningEffort: appliedEffort }),
  }
}
