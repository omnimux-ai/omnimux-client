import { OmnimuxError, clientVersionTooOldError } from './errors.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'
import { assertGuardOutput, assertGuardSubmit } from '../catalog/contract/submit-guard/index.js'
import { getRuntimeContractIndex } from '../catalog/runtime-index.js'
import { gatewayMembershipExemptReason } from '../catalog/serving/id-universe.js'
import { parseMediaConfig, resolveMediaAuth, resolveMediaRoute } from './route.js'
import { pickTranscriptionText, TRANSCRIPTION_PATH } from './vendors/omnimux.js'
import { isPublicAudioUrl, loadAudioBytes } from './stt-audio.js'

export { loadAudioBytes, mediaFromAudioMagic, durationFromAudioBytes } from './stt-audio.js'

/** Route capability key for speech-to-text (audio bytes in, text out). */
export const STT_CAPABILITY = 'stt'
// Models the wire serves straight from a public audio URL without first downloading the bytes.
// `seedasr-auc` is its own canonical contract model since #1789 (upstream: independent on-sale
// model on the official Volcengine direct channel, X-Api-Resource-Id `volc.seedasr.auc`); it is
// NOT an alias of doubao-asr-bigmodel, so both ids stay listed independently and neither
// normalizes onto the other.
export const URL_FIRST_MODELS = new Set(['doubao-asr-bigmodel', 'seedasr-auc', 'bigasr-auc'])
/** File-transport fallback for admitted STT requests (#780); also the fourth declared default. */
export const FILE_UPLOAD_MODEL = 'whisper-1'
const URL_REQUIRED_ERROR = /audio url is required|URL-first mode/i

/**
 * SubmitGuard options for one transcription model.
 *
 * P1b made the gateway snapshot the membership authority. The anonymous snapshot
 * publishes no transcription model, so a transcription default would be refused
 * as "delisted" — but the waiver is a **manifest declaration**
 * (`gatewayMembershipExempt` on the model's `auto-serving-manifest.json` row),
 * not a hardcoded relaxation in this file. An undeclared model keeps the
 * default: the membership gate stays closed and the operation's own listed
 * requirement is never relaxed.
 *
 * @param {unknown} modelId
 * @returns {{ gatewayMembership?: false }}
 */
export function speechToTextMembershipOptions(modelId) {
  return gatewayMembershipExemptReason(modelId) ? { gatewayMembership: false } : {}
}

/**
 * Speech-to-text execution: synchronous multipart response, no task poll.
 * @param {{
 *   audio: string,
 *   model?: string,
 *   operation?: string,
 *   provider?: string,
 *   language?: string,
 *   response_format?: 'json' | 'text' | 'verbose_json' | 'srt' | 'vtt',
 *   snapshot?: object,
 *   signal?: AbortSignal,
 *   env?: Record<string, string | undefined>,
 *   media?: unknown,
 *   fetcher?: typeof fetch,
 *   store?: { resolve: () => Promise<string | undefined> },
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 * }} input
 * @returns {Promise<{
 *   mode: 'live',
 *   model: string,
 *   text: string,
 *   language?: string,
 *   duration?: number,
 *   words?: Array<{ word: string, start: number, end: number }>,
 *   segments?: Array<{ id?: string | number, start: number, end: number, text: string, words?: Array<{ word: string, start: number, end: number }> }>,
 * }>}
 */
export async function executeOmnimuxSpeechToText(input) {
  if (!input || typeof input.audio !== 'string' || !input.audio.trim()) {
    throw new OmnimuxError('omnimux-invalid-request', 'audio is required (absolute path, http(s) URL, or data URI)')
  }
  const media = parseMediaConfig(input.media)
  const runtimeContractIndex = getRuntimeContractIndex({ snapshot: input.snapshot })
  const route = resolveMediaRoute(STT_CAPABILITY, input, media, input.env, runtimeContractIndex.snapshot)
  const guardPlan = assertGuardSubmit(
    {
      model: route.modelId,
      operation: input.operation ?? 'speech_to_text',
      audio: input.audio.trim(),
      language: input.language,
      response_format: input.response_format || 'json',
      seam: 'speechToText',
      capability: 'stt',
    },
    {
      index: runtimeContractIndex.index,
      snapshot: runtimeContractIndex.snapshot,
      seam: 'speechToText',
      capability: 'stt',
      outputType: 'text',
      // The gateway snapshot's anonymous floor publishes no transcription model, so
      // gating transcription on it would refuse the shipped whisper-1 default. The
      // waiver lives in auto-serving-manifest.json (reason + review date) and is read
      // here; an undeclared model keeps the membership gate closed. The operation's
      // own contract admission still applies either way.
      ...speechToTextMembershipOptions(route.modelId),
    },
  )
  const auth = await resolveMediaAuth(route, {
    env: input.env,
    store: input.store,
    credentials: input.credentials,
    ...(input.resolveOfficialApiKey ? { resolveOfficialApiKey: input.resolveOfficialApiKey } : {}),
  })
  const result = await transcribeSpeechToTextRequest({
    route: { ...route, modelId: guardPlan.modelId },
    apiKey: auth.apiKey,
    audio: guardPlan.logicalPayload.audio,
    language: input.language,
    response_format: guardPlan.vendorPayload.response_format ?? input.response_format,
    fetcher: input.fetcher,
    signal: input.signal,
  })
  assertGuardOutput(guardPlan, result, { capability: 'stt' })
  return result
}

/**
 * Internal wire primitive; callers must pass SubmitGuard before entering.
 * Whisper is the file-transport fallback for admitted STT requests (#780),
 * not a change to model listing or the user's saved selection.
 * @param {{
 *   route: Pick<ReturnType<typeof resolveMediaRoute>, 'baseUrl' | 'modelId'>,
 *   apiKey?: string,
 *   audio: string,
 *   language?: string,
 *   response_format?: string,
 *   fetcher?: typeof fetch,
 *   signal?: AbortSignal,
 * }} input
 * @returns {Promise<{
 *   mode: 'live',
 *   model: string,
 *   text: string,
 *   language?: string,
 *   duration?: number,
 *   words?: Array<{ word: string, start: number, end: number }>,
 *   segments?: Array<{ id?: string | number, start: number, end: number, text: string, words?: Array<{ word: string, start: number, end: number }> }>,
 * }>}
 */
export async function transcribeSpeechToTextRequest(input) {
  const publicUrl = isPublicAudioUrl(input.audio) ? input.audio.trim() : ''
  const modelId = !publicUrl && URL_FIRST_MODELS.has(input.route.modelId) ? FILE_UPLOAD_MODEL : input.route.modelId
  const responseFormat = input.response_format || 'json'
  const fetcher = input.fetcher ?? fetch
  const headers = {
    accept: ['json', 'verbose_json'].includes(responseFormat) ? 'application/json' : 'text/plain, application/json',
    ...(input.apiKey?.trim() ? { authorization: `Bearer ${input.apiKey.trim()}` } : {}),
  }
  const url = `${input.route.baseUrl}/${TRANSCRIPTION_PATH}`
  /** @type {Awaited<ReturnType<typeof loadAudioBytes>> | undefined} */
  let audio

  /** @param {string} effectiveModel @param {string} audioUrl */
  async function submit(effectiveModel, audioUrl) {
    input.signal?.throwIfAborted()
    const form = new FormData()
    // Known URL-first models do not need a local download or a redundant upload.
    if (!audioUrl || !URL_FIRST_MODELS.has(effectiveModel)) {
      audio ??= await loadAudioBytes(input.audio, {
        ...(input.fetcher ? { fetcher: input.fetcher } : {}),
        apiKey: input.apiKey,
        mediaResolver: input.mediaResolver,
        sessionId: input.sessionId,
        signal: input.signal,
      })
      form.append('file', new Blob([audio.bytes], { type: audio.contentType }), audio.filename)
    }
    if (audioUrl) {
      form.append('url', audioUrl)
      form.append('audio_url', audioUrl)
    }
    form.append('model', effectiveModel)
    if (typeof input.language === 'string' && input.language.trim()) {
      form.append('language', input.language.trim())
    }
    form.append('response_format', responseFormat)
    if (responseFormat === 'verbose_json') {
      form.append('timestamp_granularities[]', 'word')
      form.append('timestamp_granularities[]', 'segment')
    }
    input.signal?.throwIfAborted()
    const response = await fetcher(url, {
      method: 'POST', headers, body: form,
      ...(input.signal ? { signal: input.signal } : {}),
    })
    const body = await readTranscriptionBody(response)
    input.signal?.throwIfAborted()
    if (!response.ok) {
      const classified = classifyQuotaFailure({ status: response.status, body })
      if (classified.kind === 'client-version-too-old') {
        throw clientVersionTooOldError(classified, { status: response.status })
      }
      if (classified.kind === 'quota-exceeded') {
        throw new OmnimuxError('quota-exceeded', classified.message, { status: response.status, details: classified })
      }
      if (classified.kind === 'needs-omnimux' || classified.kind === 'channel-unavailable') {
        throw new OmnimuxError(classified.code, classified.message, { status: response.status })
      }
      const detail = pickTranscriptionError(body)
      if (effectiveModel !== FILE_UPLOAD_MODEL && URL_REQUIRED_ERROR.test(detail)) {
        // Retry once, with bytes only; never resubmit a rejected URL-first payload.
        return submit(FILE_UPLOAD_MODEL, '')
      }
      const message = safeTranscriptionError(detail, input.apiKey)
      throw new OmnimuxError('omnimux-request-failed',
        `speech-to-text request failed (HTTP ${response.status})${message ? `: ${message}` : ''}`,
        { status: response.status })
    }
    const text = typeof body === 'string' ? body : pickTranscriptionText(body)
    if (!text?.trim()) {
      throw new OmnimuxError('omnimux-invalid-response', 'speech-to-text response carried no text')
    }
    const verboseMeta = responseFormat === 'verbose_json' ? extractVerboseTranscriptMeta(body) : undefined
    return verboseMeta
      ? { mode: /** @type {const} */ ('live'), model: effectiveModel, text, ...verboseMeta }
      : { mode: /** @type {const} */ ('live'), model: effectiveModel, text }
  }

  try {
    return await submit(modelId, publicUrl)
  } catch (error) {
    if (input.signal?.aborted) {
      throw new OmnimuxError('omnimux-aborted', 'speech-to-text request aborted')
    }
    throw error
  }
}

/** @param {Response} response @returns {Promise<unknown>} */
async function readTranscriptionBody(response) {
  // A Response body is single-use, including a failed json() parse.
  let raw
  try {
    raw = await response.text()
  } catch {
    throw new OmnimuxError('omnimux-invalid-response', 'speech-to-text response could not be read')
  }
  const contentType = response.headers?.get?.('content-type')?.toLowerCase() ?? ''
  if (response.ok && (contentType.startsWith('text/') || contentType.includes('subrip'))) return raw
  try { return JSON.parse(raw) } catch { return raw }
}

/** @param {unknown} body @param {number} [depth] @returns {string} */
function pickTranscriptionError(body, depth = 0) {
  if (depth > 5 || body == null) return ''
  if (typeof body === 'string') return body.trim()
  if (typeof body !== 'object' || Array.isArray(body)) return ''
  for (const field of ['error', 'message', 'detail', 'data']) {
    const message = pickTranscriptionError(body[field], depth + 1)
    if (message) return message
  }
  return ''
}

/** @param {string} message @param {string} [apiKey] */
function safeTranscriptionError(message, apiKey) {
  let safe = apiKey?.trim() ? message.replaceAll(apiKey.trim(), '[redacted]') : message
  safe = safe.replace(/\bBearer\s+[^\s,;"']+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk|pat)-[a-z0-9_-]+/gi, '[redacted]')
    .replace(/\s+/g, ' ').trim()
  return safe.slice(0, 1024)
}

function normalizeWordTimings(rawWords, limit = 20000) {
  if (!Array.isArray(rawWords)) return undefined
  const words = []
  for (const entry of rawWords) {
    if (words.length >= limit) break
    if (!entry || typeof entry !== 'object') continue
    const token = typeof entry.word === 'string' ? entry.word.trim() : typeof entry.text === 'string' ? entry.text.trim() : ''
    if (!token || !Number.isFinite(entry.start) || !Number.isFinite(entry.end) || entry.start < 0 || entry.end < entry.start) continue
    words.push({ word: token.slice(0, 120), start: entry.start, end: entry.end })
  }
  return words
}

function extractVerboseTranscriptMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const data = raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : undefined
  const root = data && (data.segments !== undefined || data.words !== undefined || data.language !== undefined || data.duration !== undefined)
    ? data
    : raw
  const meta = {}
  const languageRaw = typeof root.language === 'string' ? root.language.trim() : ''
  if (languageRaw) meta.language = languageRaw.slice(0, 32)
  if (typeof root.duration === 'number' && Number.isFinite(root.duration) && root.duration >= 0) {
    meta.duration = root.duration
  }
  const words = normalizeWordTimings(root.words)
  if (words !== undefined) meta.words = words
  if (Array.isArray(root.segments)) {
    const segments = []
    for (const seg of root.segments) {
      if (segments.length >= 5000) break
      if (!seg || typeof seg !== 'object') continue
      const text = typeof seg.text === 'string' ? seg.text.trim() : ''
      if (!text || !Number.isFinite(seg.start) || !Number.isFinite(seg.end) || seg.start < 0 || seg.end < seg.start) continue
      const segWords = normalizeWordTimings(seg.words, 2000)
      segments.push({
        ...(typeof seg.id === 'number' && Number.isSafeInteger(seg.id) ? { id: seg.id }
          : typeof seg.id === 'string' && seg.id.trim() ? { id: seg.id.trim().slice(0, 64) } : {}),
        start: seg.start,
        end: seg.end,
        text: text.slice(0, 4000),
        ...(segWords && segWords.length > 0 ? { words: segWords } : {}),
      })
    }
    meta.segments = segments
  }
  return Object.keys(meta).length > 0 ? meta : undefined
}
