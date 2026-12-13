import { OmnimuxError } from '../errors/omnimux-error.js'
import { hasChannelEvidence, hasGroupFailoverEvidence } from '../errors/channel-classifier.js'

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
  const env = input.env ?? process.env
  let apiKey = (typeof input.apiKey === 'string' && input.apiKey.trim()) || ''
  let baseUrl = (typeof input.baseUrl === 'string' && input.baseUrl.trim()) || ''

  if (!apiKey) {
    apiKey = String(env.OMNIMUX_API_KEY || env.OMNIMUX_TOKEN || '').trim()
  }
  if (!baseUrl && env.OMNIMUX_BASE_URL) {
    baseUrl = String(env.OMNIMUX_BASE_URL).trim()
  }

  // Resolve hub key from credentials store only (never CPA / local providers).
  if (!apiKey && input.credentials && typeof input.credentials.resolve === 'function') {
    for (const ref of ['OMNIMUX_API_KEY', 'OMNIMUX_TOKEN']) {
      try {
        const hit = await input.credentials.resolve(ref)
        const val = hit && typeof hit.value === 'string' ? hit.value.trim() : ''
        if (val) {
          apiKey = val
          break
        }
      } catch {
        throw new OmnimuxError('official-credential-unavailable', '无法读取 OmniMux 调用凭据，请检查凭据服务')
      }
    }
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
  const fetcher = input.fetcher ?? fetch
  const requestHeaders = buildRequestHeaders(apiKey, input.headers)
  const candidates = Array.isArray(input.candidates) && input.candidates.length > 0
    ? input.candidates.slice(0, 4)
    : [input.model]

  for (const [attempt, candidateModel] of candidates.entries()) {
    const body = {
      model: candidateModel,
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

    let payload
    try {
      payload = await response.json()
    } catch {
      payload = {}
    }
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
    const text = extractAssistantText(payload)
    if (!text.trim()) {
      throw new OmnimuxError('omnimux-invalid-response', 'text complete produced no text')
    }
    const out = { mode: 'live', model: input.model, text }
    if (candidateModel !== input.model) {
      out.routedModel = candidateModel
    }
    return out
  }
}

function buildRequestHeaders(apiKey, extraHeaders) {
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
  const content = message?.content ?? first?.text
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && typeof part === 'object' && /** @type {any} */ (part).type === 'text')
      .map((part) => String(/** @type {any} */ (part).text || ''))
      .join('\n')
  }
  return ''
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
