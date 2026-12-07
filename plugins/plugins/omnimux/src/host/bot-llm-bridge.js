/**
 * Controlled Hub LLM bridge exposed as `omnimuxBotLlmBridge` for `omnimux-bots`.
 *
 * Non-Hub plugins are barred from calling `ctx.llm` or `llm.stream()` directly
 * by `verify-plugin-boundaries.mjs`. This bridge lazily delegates to `ctx.get('llm')`
 * without making eager calls at plugin activation time and without leaking
 * credentials or mutating frozen `GenerateOptions` passed on `llm/stream`.
 */
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

const CATALOG_TTL_MS = 10_000
const RESOLVE_CONCURRENCY = 6
const TRANSIENT_LLM_CODES = new Set(['TRANSPORT', 'TIMEOUT', 'MALFORMED_RESPONSE'])
const GEMINI_MALFORMED = new Set([
  'Provider stopped with: MALFORMED_FUNCTION_CALL',
  'Provider stopped with: UNEXPECTED_TOOL_CALL',
  'Provider stopped with: MALFORMED_RESPONSE',
  'Unhandled stop reason: MALFORMED_RESPONSE',
])
const NON_RETRYABLE_ALWAYS_CODES = new Set([
  'AUTH', 'QUOTA', 'ACCOUNT_QUOTA', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL',
  'ACCOUNT_SIGN_IN_REQUIRED', 'ACCOUNT_SIGNED_OUT', 'ACCOUNT_TOKEN_INVALID',
  'INVALID_REQUEST', 'CONTENT_POLICY', 'CONTENT_REFUSED', 'CONTEXT_WINDOW_EXCEEDED',
  'NO_ADAPTER', 'UNKNOWN_MODEL', 'HOSTED_ENGINE_ROUTE',
  'ABORTED', 'CLIENT_UPGRADE_REQUIRED', 'MODEL_UNSUPPORTED', 'UNSUPPORTED_CONTENT',
  'UNSUPPORTED_OPTION', 'UNSUPPORTED_REASONING_EFFORT', 'INVALID_CONFIG',
  'NO_CREDENTIAL_STORE', 'INVALID_REPLAY_STATE', 'IMAGE_OFFLOAD_REQUIRED',
  'LOCAL_AGENT_MISSING', 'LOCAL_AGENT_SIGNIN', 'LOCAL_AGENT_QUOTA',
  'LOCAL_AGENT_EXIT', 'LOCAL_AGENT_ERROR', 'LOCAL_AGENT_SESSION_LOST',
])

const DEFAULT_RETRY_POLICY = Object.freeze({
  mode: 'normal',
  maxRetries: 2,
  initialDelayMs: 250,
  maxDelayMs: 2_000,
  jitterRatio: 0.2,
  retryableCodes: ['TRANSPORT', 'TIMEOUT'],
})

const MALFORMED_RETRIES = 2
const ALWAYS_AUX_RETRY_MAX = 6

function failureCode(failure) {
  const code = failure?.code
  return code === 'PI_AI_ERROR' && GEMINI_MALFORMED.has(failure?.message) ? 'MALFORMED_RESPONSE' : code
}

function canRetryPolicy(policy, code, retry) {
  if (policy?.mode !== 'normal' && policy?.mode !== 'always') return false
  if (NON_RETRYABLE_ALWAYS_CODES.has(code)) return false
  if (code === 'MALFORMED_RESPONSE') {
    const cap = policy.mode === 'normal' ? Math.min(MALFORMED_RETRIES, policy.maxRetries ?? MALFORMED_RETRIES) : MALFORMED_RETRIES
    return retry <= cap
  }
  if (policy.mode === 'always') return retry <= ALWAYS_AUX_RETRY_MAX
  return Array.isArray(policy.retryableCodes) && policy.retryableCodes.includes(code) && retry <= (policy.maxRetries ?? 0)
}

function retryDelayMs(policy, failure, retry, backoff, random) {
  const initialDelayMs = backoff?.initialDelayMs ?? policy.initialDelayMs ?? DEFAULT_RETRY_POLICY.initialDelayMs
  const maxDelayMs = backoff?.maxDelayMs ?? policy.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs
  const jitterRatio = backoff?.jitterRatio ?? policy.jitterRatio ?? DEFAULT_RETRY_POLICY.jitterRatio
  const providerAfter = failure?.providerRetryAfterMs
  if (providerAfter !== undefined && Number.isFinite(providerAfter) && providerAfter > 0) {
    if (providerAfter <= maxDelayMs) return providerAfter
    if (policy.mode === 'normal') return undefined
  }
  const exponential = Math.min(initialDelayMs * 2 ** Math.min(retry - 1, 1024), maxDelayMs)
  const jitter = 1 - jitterRatio + 2 * jitterRatio * random()
  return Math.max(0, Math.min(exponential * jitter, maxDelayMs))
}

function waitRetryDelay(delayMs, signal) {
  if (signal?.aborted) return Promise.resolve(false)
  if (delayMs <= 0) return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    timer.unref?.()
    function onAbort() {
      clearTimeout(timer)
      resolve(false)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function mapBounded(items, limit, worker) {
  const results = new Array(items.length)
  let nextIndex = 0
  async function run() {
    while (nextIndex < items.length) {
      const idx = nextIndex++
      results[idx] = await worker(items[idx], idx)
    }
  }
  const count = Math.min(limit, items.length)
  await Promise.all(Array.from({ length: count }, () => run()))
  return results
}

function normalizeReasoning(reasoning) {
  if (!reasoning || typeof reasoning !== 'object') return undefined
  const efforts = Array.isArray(reasoning.efforts)
    ? reasoning.efforts
      .filter((effort) => effort && typeof effort.id === 'string' && effort.id)
      .map((effort) => ({
        id: effort.id,
        name: typeof effort.name === 'string' && effort.name ? effort.name : effort.id,
        ...(typeof effort.description === 'string' && effort.description ? { description: effort.description } : {}),
      }))
    : []
  if (efforts.length === 0 && reasoning.defaultEffort === undefined) return undefined
  return {
    efforts,
    ...(typeof reasoning.defaultEffort === 'string' && reasoning.defaultEffort ? { defaultEffort: reasoning.defaultEffort } : {}),
  }
}

function normalizeSyntheticStream(replyText) {
  const text = String(replyText ?? '')
  return (async function* syntheticStream() {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    if (text.length > 0) {
      yield { type: 'text-delta', index: 0, text }
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })()
}

function streamError(code, message, failure, cause) {
  return Object.assign(new Error(message, cause ? { cause } : undefined), {
    code,
    ...(failure ? { failure } : {}),
  })
}

class BridgedLocalAgentAdapter extends LlmAdapter {
  constructor(impl) {
    super()
    this._impl = impl
  }

  providerInfo(provider) {
    if (typeof this._impl.providerInfo === 'function') return this._impl.providerInfo(provider)
    return super.providerInfo(provider)
  }

  providerRetryPolicy(provider) {
    if (typeof this._impl.providerRetryPolicy === 'function') return this._impl.providerRetryPolicy(provider)
    return super.providerRetryPolicy(provider)
  }

  imageRequestPricing(provider, model) {
    if (typeof this._impl.imageRequestPricing === 'function') return this._impl.imageRequestPricing(provider, model)
    return super.imageRequestPricing(provider, model)
  }

  imageRequestTarget(provider, model, image) {
    if (typeof this._impl.imageRequestTarget === 'function') return this._impl.imageRequestTarget(provider, model, image)
    return super.imageRequestTarget(provider, model, image)
  }

  listModels(_provider) {
    // Bots' local-* CLI routes stay executable via resolveModel/prepareCall/stream
    // without polluting DSH's global buildModelCatalog(ctx) used by main-chat pickers.
    return Promise.resolve([])
  }

  resolveModel(provider, model, signal) {
    if (typeof this._impl.resolveModel === 'function') return this._impl.resolveModel(provider, model, signal)
    return super.resolveModel(provider, model, signal)
  }

  prepareCall(provider, model, signal) {
    if (typeof this._impl.prepareCall === 'function') return this._impl.prepareCall(provider, model, signal)
    return super.prepareCall(provider, model, signal)
  }

  stream(options) {
    return this._impl.stream(options)
  }
}

async function consumeStream(stream) {
  const blockTexts = new Map()
  const blockOrder = []
  const unindexedFinalized = []
  let pendingUnindexed = ''
  const blocks = []
  let usage
  let finish
  for await (const chunk of stream) {
    if (!chunk || typeof chunk !== 'object') continue
    if (chunk.type === 'reasoning-delta' || chunk.type === 'reasoning' || chunk.type === 'thinking-delta' || chunk.type === 'thinking') {
      continue
    }
    if (chunk.type === 'text-delta' && typeof chunk.text === 'string') {
      if (chunk.index !== undefined && chunk.index !== null) {
        if (!blockTexts.has(chunk.index)) {
          blockTexts.set(chunk.index, '')
          blockOrder.push(chunk.index)
        }
        blockTexts.set(chunk.index, blockTexts.get(chunk.index) + chunk.text)
      } else {
        pendingUnindexed += chunk.text
      }
      continue
    }
    if (chunk.type === 'block-end' && chunk.block && typeof chunk.block === 'object') {
      if (chunk.block.type === 'reasoning' || chunk.block.type === 'thinking') continue
      blocks.push(chunk.block)
      if (chunk.block.type === 'text' && typeof chunk.block.text === 'string') {
        if (chunk.index !== undefined && chunk.index !== null) {
          if (!blockTexts.has(chunk.index)) {
            blockOrder.push(chunk.index)
          }
          const streamed = blockTexts.get(chunk.index) ?? ''
          if (!streamed || chunk.block.text.length >= streamed.length) {
            blockTexts.set(chunk.index, chunk.block.text)
          }
        } else {
          const finalText = !pendingUnindexed || chunk.block.text.length >= pendingUnindexed.length
            ? chunk.block.text
            : pendingUnindexed
          unindexedFinalized.push(finalText)
          pendingUnindexed = ''
        }
      }
      continue
    }
    if (chunk.type === 'usage' && chunk.usage) {
      usage = chunk.usage
      continue
    }
    if (chunk.type === 'finish') {
      finish = chunk.reason
    }
  }
  const indexedText = blockOrder.map((key) => blockTexts.get(key) ?? '').join('')
  const text = `${indexedText}${unindexedFinalized.join('')}${pendingUnindexed}`
  return { text, blocks, usage, finish }
}

/**
 * Create the Hub LLM bridge service for `omnimux-bots`.
 * @param {object} ctx
 * @param {{ listCatalog?: () => unknown, isProviderAvailable?: (providerId: string) => Promise<boolean> | boolean, now?: () => number, random?: () => number }} [deps]
 */
export function createBotLlmBridge(ctx, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now()
  const random = typeof deps.random === 'function' ? deps.random : Math.random
  let catalogCache = { at: 0, entries: [] }
  const localAdapters = new Map()

  const invalidateCache = () => {
    catalogCache = { at: 0, entries: [] }
  }

  if (typeof ctx?.on === 'function') {
    const offAdapters = ctx.on('llm/adapters-updated', invalidateCache)
    const offModels = ctx.on('llm/models-updated', invalidateCache)
    const offSettings = ctx.on('settings/document-updated', invalidateCache)
    const offCreds = ctx.on('credentials/record-updated', invalidateCache)
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        offAdapters?.()
        offModels?.()
        offSettings?.()
        offCreds?.()
      }, 'omnimux: bot llm bridge cache')
    }
  }

  function getLlm() {
    return typeof ctx?.get === 'function' ? ctx.get('llm') : ctx?.llm
  }

  function resolveModelInfo(provider, model, signal) {
    const llm = getLlm()
    if (!llm || typeof llm.resolveModelInfo !== 'function') return Promise.resolve(undefined)
    return llm.resolveModelInfo(provider, model, signal)
  }

  function resolveCallConfig(config, signal) {
    const llm = getLlm()
    if (!llm || typeof llm.resolveCallConfig !== 'function') {
      return Promise.resolve(config)
    }
    return llm.resolveCallConfig(config, signal)
  }

  function providerRetryPolicy(provider) {
    const llm = getLlm()
    if (!llm || typeof llm.providerRetryPolicy !== 'function') return undefined
    return llm.providerRetryPolicy(provider)
  }

  async function listSelectableModels({ fresh = false, includeUnavailable = false } = {}) {
    if (!fresh && catalogCache.entries.length > 0 && now() - catalogCache.at < CATALOG_TTL_MS) {
      return includeUnavailable
        ? catalogCache.entries.map((entry) => ({ ...entry }))
        : catalogCache.entries.filter((entry) => entry.selectable !== false).map((entry) => ({ ...entry }))
    }

    const llm = getLlm()
    const catalogSnapshot = (() => {
      try {
        return typeof deps.listCatalog === 'function' ? deps.listCatalog() : undefined
      } catch {
        return undefined
      }
    })()

    const catalogAvailability = new Map()
    if (Array.isArray(catalogSnapshot?.tools)) {
      for (const item of catalogSnapshot.tools) {
        if (!item || typeof item.id !== 'string') continue
        const sep = item.id.indexOf(':')
        const ref = sep > 0 ? `${item.id.slice(0, sep)}/${item.id.slice(sep + 1)}` : item.id
        catalogAvailability.set(ref, {
          label: typeof item.label === 'string' ? item.label : undefined,
          needsKey: item.needsKey === true,
          missingKeyReason: typeof item.missingKeyReason === 'string' ? item.missingKeyReason : undefined,
        })
      }
    }

    if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') {
      return []
    }

    const providers = Array.isArray(llm.listProviders()) ? llm.listProviders() : []
    const rawItems = []
    for (const provider of providers) {
      if (!provider || typeof provider.id !== 'string' || !provider.id.trim()) continue
      const providerId = provider.id.trim()
      const providerName = typeof provider.name === 'string' && provider.name.trim() ? provider.name.trim() : providerId
      const localAdapter = localAdapters.get(providerId)
      let models = []
      try {
        models = typeof localAdapter?.listModels === 'function'
          ? await localAdapter.listModels(providerId)
          : await llm.listModels(providerId)
      } catch {
        continue
      }
      if (!Array.isArray(models)) continue
      for (const model of models) {
        if (!model || typeof model.id !== 'string' || !model.id.trim()) continue
        const modelId = model.id.trim()
        const modelName = typeof model.name === 'string' && model.name.trim() ? model.name.trim() : modelId
        rawItems.push({ providerId, providerName, modelId, modelName, model })
      }
    }

    const resolvedInfos = await mapBounded(rawItems, RESOLVE_CONCURRENCY, async ({ providerId, modelId }) => {
      if (typeof llm.resolveModelInfo !== 'function') return undefined
      try {
        return await llm.resolveModelInfo(providerId, modelId)
      } catch {
        return undefined
      }
    })

    const providerAvailability = new Map()
    if (typeof deps.isProviderAvailable === 'function') {
      const uniqueProviders = [...new Set(rawItems.map((item) => item.providerId))]
      await mapBounded(uniqueProviders, RESOLVE_CONCURRENCY, async (providerId) => {
        try {
          providerAvailability.set(providerId, Boolean(await deps.isProviderAvailable(providerId)))
        } catch {
          providerAvailability.set(providerId, true)
        }
      })
    }

    const localInstalledByProvider = new Map()
    for (const { providerId } of rawItems) {
      if (localInstalledByProvider.has(providerId)) continue
      const localAdapter = localAdapters.get(providerId)
      if (typeof localAdapter?.isRouteInstalled === 'function') {
        localInstalledByProvider.set(providerId, Boolean(localAdapter.isRouteInstalled(providerId)))
      }
    }

    const entries = rawItems.map(({ providerId, providerName, modelId, modelName, model }, idx) => {
      const ref = `${providerId}/${modelId}`
      const info = resolvedInfos[idx]
      const input = Array.isArray(model.inputModalities)
        ? [...model.inputModalities]
        : (Array.isArray(info?.inputModalities) ? [...info.inputModalities] : undefined)
      const reasoning = normalizeReasoning(info?.reasoning)
      const cat = catalogAvailability.get(ref)
      const providerAvail = providerAvailability.has(providerId) ? providerAvailability.get(providerId) : true
      const needsKey = Boolean(model.needsKey === true || cat?.needsKey === true || providerAvail === false)
      const supportsImage = input === undefined ? true : input.includes('image')
      const localInstalled = localInstalledByProvider.has(providerId)
        ? localInstalledByProvider.get(providerId)
        : (typeof model.localInstalled === 'boolean' ? model.localInstalled : undefined)
      const selectable = !needsKey && localInstalled !== false
      return {
        ref,
        id: modelId,
        provider: providerId,
        providerName,
        name: modelName,
        label: cat?.label ?? `${modelName} (${providerName})`,
        ...(typeof model.description === 'string' && model.description ? { description: model.description } : {}),
        ...(input ? { input } : {}),
        supportsImage,
        isLocalCli: providerId.startsWith('local-'),
        ...(typeof localInstalled === 'boolean' ? { localInstalled } : {}),
        ...(reasoning ? { reasoning } : {}),
        ...(typeof info?.context?.contextWindow === 'number' ? { contextWindow: info.context.contextWindow } : {}),
        ...(typeof info?.defaultMaxTokens === 'number' ? { defaultMaxTokens: info.defaultMaxTokens } : {}),
        selectable,
        ...(needsKey ? { needsKey: true } : {}),
        ...(needsKey && cat?.missingKeyReason ? { missingKeyReason: cat.missingKeyReason } : {}),
      }
    })

    catalogCache = { at: now(), entries }
    return includeUnavailable
      ? entries.map((entry) => ({ ...entry }))
      : entries.filter((entry) => entry.selectable !== false).map((entry) => ({ ...entry }))
  }

  async function completeAuxiliary({
    provider,
    model,
    system,
    messages,
    prompt,
    maxTokens,
    reasoningEffort,
    reasoning,
    cacheKey,
    sessionId,
    purpose,
    signal,
    backoff,
  } = {}) {
    if (signal?.aborted) {
      throw streamError('ABORTED', 'Auxiliary completion aborted', { code: 'ABORTED', message: 'Auxiliary completion aborted' }, signal.reason)
    }
    const llm = getLlm()
    if (!llm || typeof llm.stream !== 'function') {
      throw streamError('unavailable', 'LLM service is unavailable.')
    }
    const effectiveEffort = reasoningEffort ?? reasoning
    const effectiveSessionId = sessionId ?? cacheKey
    const requestMessages = Array.isArray(messages)
      ? messages.map((msg) => (
          msg && typeof msg === 'object' && typeof msg.content === 'string'
            ? { ...msg, content: [{ type: 'text', text: msg.content }] }
            : msg
        ))
      : [{ role: 'user', content: [{ type: 'text', text: String(prompt ?? '') }] }]
    const request = {
      provider,
      model,
      messages: requestMessages,
      ...(system ? { system } : {}),
      ...(maxTokens !== undefined ? { maxTokens } : {}),
      ...(effectiveEffort !== undefined ? { reasoningEffort: effectiveEffort } : {}),
      ...(effectiveSessionId !== undefined ? { sessionId: effectiveSessionId } : {}),
      ...(purpose ? { purpose } : {}),
      ...(signal ? { signal } : {}),
    }

    const resolvePolicy = () => {
      try {
        return providerRetryPolicy(provider) ?? DEFAULT_RETRY_POLICY
      } catch {
        return DEFAULT_RETRY_POLICY
      }
    }

    for (let retry = 1; ; retry += 1) {
      let thrown
      let result
      try {
        result = await consumeStream(llm.stream(request))
      } catch (error) {
        thrown = error
      }

      if (thrown !== undefined) {
        const failure = thrown?.failure ?? { code: thrown?.code, message: thrown?.message || String(thrown) }
        const code = failureCode(failure) ?? thrown?.code
        if (signal?.aborted || !TRANSIENT_LLM_CODES.has(code)) throw thrown
        const policy = resolvePolicy()
        if (!canRetryPolicy(policy, code, retry)) throw thrown
        const delayMs = retryDelayMs(policy, failure, retry, backoff, random)
        if (delayMs === undefined) throw thrown
        if (!await waitRetryDelay(delayMs, signal)) {
          throw streamError('ABORTED', 'Auxiliary completion aborted', { code: 'ABORTED', message: 'aborted' }, signal?.reason)
        }
        continue
      }

      const finish = result.finish
      if (finish?.kind === 'error' && !signal?.aborted) {
        const failure = finish.failure ?? { code: 'ERROR', message: 'Auxiliary completion failed' }
        const code = failureCode(failure)
        if (TRANSIENT_LLM_CODES.has(code)) {
          const policy = resolvePolicy()
          if (canRetryPolicy(policy, code, retry)) {
            const delayMs = retryDelayMs(policy, failure, retry, backoff, random)
            if (delayMs !== undefined) {
              if (!await waitRetryDelay(delayMs, signal)) {
                throw streamError('ABORTED', 'Auxiliary completion aborted', { code: 'ABORTED', message: 'aborted' }, signal?.reason)
              }
              continue
            }
          }
        }
        throw streamError(code || 'ERROR', failure.message || 'Auxiliary completion failed', failure)
      }

      if (finish?.kind === 'aborted' || signal?.aborted) {
        const failure = finish?.failure ?? { code: 'ABORTED', message: 'Auxiliary completion aborted' }
        throw streamError(failure.code || 'ABORTED', failure.message || 'Auxiliary completion aborted', failure, signal?.reason)
      }

      return {
        text: result.text,
        blocks: result.blocks,
        usage: result.usage,
        finish: finish ?? { kind: 'stop' },
      }
    }
  }

  function registerLocalAgentAdapter(providers, adapter) {
    const llm = getLlm()
    if (!llm || typeof llm.registerAdapter !== 'function') {
      throw streamError('unavailable', 'LLM adapter registration is unavailable.')
    }
    if (!adapter || typeof adapter.stream !== 'function') {
      throw streamError('invalid', 'Local agent adapter must provide a stream() method.')
    }
    const wrapped = adapter instanceof LlmAdapter ? adapter : new BridgedLocalAgentAdapter(adapter)
    const providerList = (Array.isArray(providers) ? providers : [providers]).filter((p) => typeof p === 'string' && p.trim() !== '')
    const dispose = llm.registerAdapter(providers, wrapped)
    for (const p of providerList) {
      localAdapters.set(p, adapter)
    }
    return () => {
      for (const p of providerList) {
        if (localAdapters.get(p) === adapter) localAdapters.delete(p)
      }
      invalidateCache()
      return dispose?.()
    }
  }

  function notifyModelsUpdated(provider) {
    invalidateCache()
    if (typeof provider === 'string' && provider.trim() !== '') {
      ctx?.emit?.('llm/models-updated', provider.trim())
    }
  }

  function listRegisteredProviders() {
    const llm = getLlm()
    if (!llm || typeof llm.listProviders !== 'function') return []
    const list = llm.listProviders()
    return Array.isArray(list) ? list.map((p) => (p && typeof p === 'object' ? { ...p } : p)) : []
  }

  function registerZeroLlmInterceptor(predicateOrListener, fixedReply) {
    if (typeof ctx?.on !== 'function') {
      throw streamError('unavailable', 'Event interception is unavailable.')
    }
    if (typeof predicateOrListener !== 'function') {
      throw new TypeError('registerZeroLlmInterceptor requires a predicate or listener function')
    }
    const isPredicateMode = fixedReply !== undefined
    return ctx.on('llm/stream', (options, next) => {
      if (!isPredicateMode) {
        return predicateOrListener(options, next)
      }
      if (!predicateOrListener(options)) {
        return next(options)
      }
      const reply = typeof fixedReply === 'function' ? fixedReply(options) : fixedReply
      return normalizeSyntheticStream(reply)
    })
  }

  return Object.freeze({
    listSelectableModels,
    resolveModelInfo,
    resolveCallConfig,
    providerRetryPolicy,
    completeAuxiliary,
    registerLocalAgentAdapter,
    notifyModelsUpdated,
    listRegisteredProviders,
    registerZeroLlmInterceptor,
  })
}
