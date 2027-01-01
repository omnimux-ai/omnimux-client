import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { hasChannelEvidence, hasGroupFailoverEvidence } from '../errors/channel-classifier.js'
import { assertRequestedModel, requestModelId, verifyModelReceipt } from './model-receipt.js'

const DEFAULT_CHAT_BASE = 'https://api.omnimux.ai/v1'
const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'

/**
 * One-shot chat-completions call used when `textComplete` cannot use
 * `ctx.llm.stream`: a `video` input (harness ImageMediaType cannot store video
 * MIME) or an explicit channel-group selection (`llm.stream` resolves a
 * declared model id, so it cannot carry `model@group`). Still not a parallel
 * chat tool: no tools, no parent history, same whitelist + return shape as the
 * stream path.
 *
 * Hub-only: never discovers or falls back to local CPA / localhost providers.
 * Explicit keys retain priority; the private account resolver is admitted only
 * for the default official API address. Identity tokens never enter this lane.
 * @param {{
 *   model: string,
 *   requiredModel?: string,
 *   group?: string,
 *   prompt: string,
 *   system?: string,
 *   maxTokens: number,
 *   mediaParts?: Array<{ type: 'image_url', image_url: { url: string } }>,
 *   candidates?: string[],
 *   env?: Record<string, string | undefined>,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 *   apiKey?: string,
 *   baseUrl?: string,
 *   preserveBaseUrl?: boolean,
 *   headers?: Record<string, string>,
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   settings?: { get: (section: string) => any },
 *   resolveOfficialApiKey?: (env: Record<string, string | undefined>) => Promise<string | undefined>,
 *   credentialScope?: 'official' | 'byok',
 *   reasoningEffort?: string,
 * }} input
 */
export async function completeTextViaChat(input) {
  const { requiredModel } = input
  const routedModels = Array.isArray(input.candidates) && input.candidates.length > 0
    ? input.candidates.slice(0, 4)
    : [input.model]
  const candidates = requiredModel
    ? routedModels.filter((model) => requestModelId(model) === requiredModel)
    : routedModels
  if (!candidates.length) assertRequestedModel(requiredModel, undefined)

  const env = input.env ?? process.env
  let apiKey = (typeof input.apiKey === 'string' && input.apiKey.trim()) || ''
  let baseUrl = (typeof input.baseUrl === 'string' && input.baseUrl.trim()) || ''

  if (!baseUrl && env.OMNIMUX_BASE_URL) {
    baseUrl = String(env.OMNIMUX_BASE_URL).trim()
  }

  // Resolve explicit env or hub credentials store only (never CPA / local providers).
  if (!apiKey) {
    apiKey = (await resolveExplicitOfficialApiKey({
      env,
      credentials: input.credentials,
      onCredentialError: () => {
        throw new OmnimuxError('official-credential-unavailable', '无法读取 OmniMux 调用凭据，请检查凭据服务')
      },
    })) ?? ''
  }

  if (!apiKey && typeof input.resolveOfficialApiKey === 'function') {
    if (normalizeBaseUrl(baseUrl || DEFAULT_CHAT_BASE) !== DEFAULT_CHAT_BASE) {
      throw new OmnimuxError('official-credential-destination-invalid', '账号分析凭据只能用于 OmniMux 官方服务，请检查接口地址')
    }
    apiKey = String(await input.resolveOfficialApiKey(env) || '').trim()
  }

  if (!apiKey) {
    throw new OmnimuxError('official-credential-required', '请在个人资料中启用 OmniMux 分析服务')
  }
  baseUrl = input.preserveBaseUrl && baseUrl
    ? baseUrl.replace(/\/+$/, '')
    : normalizeBaseUrl(baseUrl || DEFAULT_CHAT_BASE)
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  if (!prompt) {
    throw new OmnimuxError('omnimux-invalid-request', 'prompt is required')
  }
  const mediaParts = Array.isArray(input.mediaParts) ? input.mediaParts : []
  for (const part of mediaParts) {
    const partUrl = part?.type === 'image_url' ? part.image_url?.url : undefined
    if (typeof partUrl !== 'string' || !/^data:(?:image\/|video\/|audio\/|application\/pdf[;,])/.test(partUrl)) {
      throw new OmnimuxError('omnimux-invalid-request', 'media part url must be a valid data URI (image, video, audio, or PDF)')
    }
  }
  const system = typeof input.system === 'string' ? input.system.trim() : ''
  /** @type {Array<{ role: string, content: unknown }>} */
  const messages = []
  if (system) messages.push({ role: 'system', content: system })
  messages.push({
    role: 'user',
    content: [
      { type: 'text', text: prompt },
      ...mediaParts,
    ],
  })
  const rawGroup = input.credentialScope === 'byok' ? '' : input.group
  if (rawGroup !== undefined && rawGroup !== null && typeof rawGroup === 'string' && /[\r\n\x00-\x1f\x7f]/.test(rawGroup)) {
    throw new OmnimuxError('omnimux-invalid-request', 'invalid routing group header')
  }
  const routingGroup = typeof rawGroup === 'string' ? rawGroup.trim() : ''
  const fetcher = input.fetcher ?? fetch
  const requestHeaders = buildRequestHeaders(apiKey, input.headers, routingGroup)
  if (routingGroup && candidates.some((candidate) => typeof candidate === 'string' && candidate.includes('@'))) {
    throw new OmnimuxError('omnimux-invalid-request', 'cannot combine group header with @group candidates')
  }

  for (const [attempt, candidateModel] of candidates.entries()) {
    const body = {
      model: candidateModel,
      stream: false,
      max_tokens: input.maxTokens,
      messages,
      // Only the provider-declared wire value ever reaches the request: the
      // caller resolves it from the pi-ai profile, so an undeclared dialect is
      // never invented here.
      ...(typeof input.reasoningEffort === 'string' && input.reasoningEffort.trim()
        ? { reasoning_effort: input.reasoningEffort.trim() }
        : {}),
    }
    let response
    try {
      response = await fetcher(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify(body),
        ...(input.signal ? { signal: input.signal } : {}),
      })
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') {
        throw new OmnimuxError('omnimux-aborted', 'text complete aborted')
      }
      if (attempt + 1 < candidates.length && !input.signal?.aborted) {
        continue
      }
      throw new OmnimuxError(
        'omnimux-failed',
        `text complete transport failed: ${safeErrorMessage(error instanceof Error ? error.message : String(error), apiKey)}`,
      )
    }

    const { payload, sseText, sawSseReasoning, sseErrorPayload, sseModels } = await readChatResponse(response, Boolean(requiredModel))
    if (!response.ok) {
      const message = safeErrorMessage(pickErrorMessage(payload), apiKey) || `text complete HTTP ${response.status}`
      // 401 pins the credential, not the channel; a group switch cannot fix it.
      if (response.status === 401) {
        throw new OmnimuxError(input.credentialScope === 'byok' ? 'omnimux-unconfigured' : 'official-credential-rejected', message, { status: 401 })
      }
      // One chat completion carries no task handle, so a retry cannot double-charge.
      // A grouped plan may switch groups on permission/unknown-model wording; a
      // single-model request keeps the narrower channel-evidence rule.
      const groupSwitch = candidates.some((candidate) => candidate.includes('@'))
        ? hasGroupFailoverEvidence({ status: response.status, body: payload, message })
        : hasChannelEvidence({ status: response.status, body: payload, message })
      const retryableStatus = response.status === 503 || response.status === 429
      if ((groupSwitch || retryableStatus) && attempt + 1 < candidates.length && !input.signal?.aborted) {
        continue
      }
      if (response.status === 403) {
        throw new OmnimuxError(input.credentialScope === 'byok' ? 'omnimux-unconfigured' : 'official-permission-denied', message, { status: 403 })
      }
      throw new OmnimuxError('omnimux-failed', message)
    }
    if (sseErrorPayload || (requiredModel && payload.error)) {
      const streamError = safeErrorMessage(pickErrorMessage(sseErrorPayload ?? payload), apiKey)
        || (sseErrorPayload ? 'text complete stream failed' : 'text completion failed')
      throw new OmnimuxError('omnimux-failed', streamError)
    }
    const text = sseText || extractAssistantText(payload)
    if (!text.trim()) {
      const sawReasoning = sawSseReasoning || hasReasoningInPayload(payload)
      throw new OmnimuxError(
        'omnimux-invalid-response',
        sawReasoning
          ? '模型只返回了思考过程，没有给出正文，请重试或增大输出上限'
          : 'text complete produced no text',
      )
    }
    const modelReceipt = requiredModel
      ? verifyModelReceipt(requiredModel, candidateModel, sseModels ?? [payload.model])
      : null
    const out = { mode: 'live', model: input.model, text, ...(modelReceipt ? { modelReceipt } : {}) }
    if (candidateModel !== input.model) {
      out.routedModel = candidateModel
    }
    return out
  }
}

function buildRequestHeaders(apiKey, extraHeaders, routingGroup) {
  /** @type {Record<string, string>} */
  const headers = {
    'user-agent': DEFAULT_UA,
  }
  if (extraHeaders && typeof extraHeaders === 'object' && !Array.isArray(extraHeaders)) {
    for (const [rawKey, rawVal] of Object.entries(extraHeaders)) {
      const key = String(rawKey).trim()
      if (!key || typeof rawVal !== 'string') continue
      if (/[\r\n]/.test(key) || /[\r\n]/.test(rawVal)) continue
      const lower = key.toLowerCase()
      if (lower === 'authorization' || lower === 'content-type' || lower === 'accept') continue
      if (lower === 'user-agent') {
        headers['user-agent'] = rawVal
      } else {
        headers[key] = rawVal
      }
    }
  }
  headers.authorization = `Bearer ${apiKey}`
  headers['content-type'] = 'application/json'
  headers.accept = 'application/json'
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === 'x-omnimux-group') delete headers[key]
  }
  if (routingGroup) {
    headers['X-Omnimux-Group'] = routingGroup
  }
  return headers
}

function safeErrorMessage(value, key) {
  let safe = String(value || '').split(key).join('[已隐藏]')
  if (key.startsWith('sk-')) safe = safe.split(key.slice(3)).join('[已隐藏]')
  return safe.replace(/sk-[A-Za-z0-9_-]{8,}|Bearer\s+\S+/gi, '[已隐藏]')
}

/**
 * Normalize an OpenAI-compatible base URL. A path that already names the
 * protocol root (`/v1` or an `/openai` compatible suffix such as Gemini's
 * `/v1beta/openai`) is complete; appending another `/v1` there would 404.
 * @param {string} value
 */
export function normalizeBaseUrl(value) {
  const trimmed = String(value || '').trim().replace(/\/+$/, '')
  if (!trimmed) return DEFAULT_CHAT_BASE
  if (/\/v1$/i.test(trimmed) || /\/openai$/i.test(trimmed)) return trimmed
  return `${trimmed}/v1`
}

/**
 * Extract text content from a string or OpenAI-compatible content-parts array.
 * @param {unknown} content
 * @returns {string}
 */
function extractContentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part === 'object'
        && (/** @type {any} */ (part).type === 'text' || /** @type {any} */ (part).type === 'output_text'))
      .map((part) => String(/** @type {any} */ (part).text || ''))
      .join('\n')
  }
  return ''
}

/**
 * Check whether a non-streaming completion payload contains reasoning content
 * or reasoning token usage without final assistant text.
 * @param {unknown} payload
 * @returns {boolean}
 */
function hasReasoningInPayload(payload) {
  const row = payload && typeof payload === 'object' ? /** @type {Record<string, unknown>} */ (payload) : {}
  const choices = Array.isArray(row.choices) ? row.choices : []
  const first = choices[0] && typeof choices[0] === 'object'
    ? /** @type {Record<string, unknown>} */ (choices[0])
    : undefined
  const message = first?.message && typeof first.message === 'object'
    ? /** @type {Record<string, unknown>} */ (first.message)
    : undefined
  if (message?.reasoning_content || message?.reasoning) return true
  const usage = row.usage && typeof row.usage === 'object'
    ? /** @type {Record<string, unknown>} */ (row.usage)
    : undefined
  const details = usage?.completion_tokens_details && typeof usage.completion_tokens_details === 'object'
    ? /** @type {Record<string, unknown>} */ (usage.completion_tokens_details)
    : undefined
  return Number(details?.reasoning_tokens) > 0
}

/**
 * Assemble assistant text from an OpenAI-compatible `text/event-stream` response.
 * Some gateways stream `chat.completion.chunk` deltas even when `stream: false`
 * is requested; deltas are concatenated verbatim to preserve JSON formatting.
 * @param {string} rawText
 * @param {Set<unknown>} [reportedModels]
 * @returns {{ isSse: boolean, text: string, sawReasoning: boolean, errorPayload: Record<string, unknown> | null }}
 */
export function extractAssistantTextFromSse(rawText, reportedModels) {
  let isSse = false
  let assembled = ''
  let sawReasoning = false
  /** @type {Record<string, unknown> | null} */
  let errorPayload = null
  /** @type {string[]} */
  let dataLines = []

  const flush = () => {
    if (dataLines.length === 0) return
    const dataStr = dataLines.join('\n').trim()
    dataLines = []
    if (!dataStr || dataStr === '[DONE]') return
    let parsed
    try {
      parsed = JSON.parse(dataStr)
    } catch (cause) {
      console.debug('omnimux:chat SSE event JSON parse skipped', cause instanceof Error ? cause.name : 'ParseError')
      return
    }
    if (!parsed || typeof parsed !== 'object') return
    const row = /** @type {Record<string, unknown>} */ (parsed)
    if (reportedModels && Object.hasOwn(row, 'model')
      && (Array.isArray(row.choices) || row.object === 'chat.completion.chunk' || row.object === 'chat.completion')) {
      reportedModels.add(row.model)
    }
    if (row.error) {
      errorPayload = row
    }
    const usage = row.usage && typeof row.usage === 'object'
      ? /** @type {Record<string, unknown>} */ (row.usage)
      : undefined
    const usageDetails = usage?.completion_tokens_details && typeof usage.completion_tokens_details === 'object'
      ? /** @type {Record<string, unknown>} */ (usage.completion_tokens_details)
      : undefined
    if (Number(usageDetails?.reasoning_tokens) > 0) {
      sawReasoning = true
    }
    const choices = Array.isArray(row.choices) ? row.choices : []
    const first = choices[0] && typeof choices[0] === 'object'
      ? /** @type {Record<string, unknown>} */ (choices[0])
      : undefined
    if (!first) return
    const delta = first.delta && typeof first.delta === 'object'
      ? /** @type {Record<string, unknown>} */ (first.delta)
      : undefined
    const message = first.message && typeof first.message === 'object'
      ? /** @type {Record<string, unknown>} */ (first.message)
      : undefined
    if (delta?.reasoning_content || delta?.reasoning || message?.reasoning_content || message?.reasoning) {
      sawReasoning = true
    }
    const deltaText = extractContentText(delta?.content)
    if (deltaText) {
      assembled += deltaText
      return
    }
    if (!assembled && message?.content !== undefined) {
      const msgText = extractContentText(message.content)
      if (msgText) {
        assembled += msgText
        return
      }
    }
    if (typeof first.text === 'string' && first.text) {
      assembled += first.text
    }
  }

  for (const line of String(rawText ?? '').split(/\r?\n/)) {
    if (!line.trim()) {
      flush()
      continue
    }
    if (line.startsWith(':')) continue
    if (line.startsWith('data:')) {
      isSse = true
      const value = line.slice(5)
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value)
    }
  }
  flush()

  return { isSse, text: assembled, sawReasoning, errorPayload }
}

/**
 * Read a chat-completion HTTP response supporting both JSON payloads and
 * `text/event-stream` fallbacks while staying compatible with `{ json() }` mocks.
 * @param {any} response
 * @param {boolean} collectModels
 * @returns {Promise<{ payload: Record<string, unknown>, sseText: string, sawSseReasoning: boolean, sseErrorPayload: Record<string, unknown> | null, sseModels?: unknown[] }>}
 */
async function readChatResponse(response, collectModels) {
  const empty = { payload: {}, sseText: '', sawSseReasoning: false, sseErrorPayload: null }
  const contentType = typeof response?.headers?.get === 'function'
    ? String(response.headers.get('content-type') || '').toLowerCase()
    : ''
  if (typeof response?.text === 'function') {
    const rawText = await response.text()
    const trimmed = rawText.trim()
    const looksSse = contentType.includes('text/event-stream') || /(?:^|\r?\n)data:\s*/.test(trimmed)
    if (!looksSse) {
      if (!trimmed) return empty
      try {
        const parsed = JSON.parse(trimmed)
        return {
          payload: parsed && typeof parsed === 'object' ? parsed : {},
          sseText: '',
          sawSseReasoning: false,
          sseErrorPayload: null,
        }
      } catch (cause) {
        console.debug('omnimux:chat JSON parse failed, checking SSE fallback', cause instanceof Error ? cause.name : 'ParseError')
      }
    }
    const models = collectModels ? new Set() : undefined
    const sse = extractAssistantTextFromSse(rawText, models)
    if (sse.isSse) {
      return {
        payload: sse.errorPayload ?? {},
        sseText: sse.text,
        sawSseReasoning: sse.sawReasoning,
        sseErrorPayload: sse.errorPayload,
        ...(models ? { sseModels: [...models] } : {}),
      }
    }
    if (looksSse && trimmed) {
      try {
        const parsed = JSON.parse(trimmed)
        return {
          payload: parsed && typeof parsed === 'object' ? parsed : {},
          sseText: '',
          sawSseReasoning: false,
          sseErrorPayload: null,
        }
      } catch (cause) {
        console.debug('omnimux:chat mislabeled SSE JSON parse failed', cause instanceof Error ? cause.name : 'ParseError')
      }
    }
    return empty
  }
  try {
    const payload = await response.json()
    return {
      payload: payload && typeof payload === 'object' ? payload : {},
      sseText: '',
      sawSseReasoning: false,
      sseErrorPayload: null,
    }
  } catch (cause) {
    console.debug('omnimux:chat response.json() failed', cause instanceof Error ? cause.name : 'ParseError')
    return empty
  }
}

/**
 * @param {unknown} payload
 */
export function extractAssistantText(payload) {
  const row = payload && typeof payload === 'object' ? /** @type {Record<string, unknown>} */ (payload) : {}
  const choices = Array.isArray(row.choices) ? row.choices : []
  const first = choices[0] && typeof choices[0] === 'object'
    ? /** @type {Record<string, unknown>} */ (choices[0])
    : undefined
  const message = first?.message && typeof first.message === 'object'
    ? /** @type {Record<string, unknown>} */ (first.message)
    : undefined
  return extractContentText(message?.content ?? first?.text)
}

/**
 * @param {unknown} json
 */
function pickErrorMessage(json) {
  if (!json || typeof json !== 'object') return ''
  const row = /** @type {Record<string, unknown>} */ (json)
  const err = row.error
  if (typeof err === 'string') return err
  if (err && typeof err === 'object' && typeof /** @type {any} */ (err).message === 'string') {
    return /** @type {any} */ (err).message
  }
  return String(row.message || '')
}
