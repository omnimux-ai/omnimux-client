import { OmnimuxError } from '../errors/omnimux-error.js'
import { createOfficialClient } from '../official/client.js'

export const DEFAULT_TWEET_WRITER_MODEL = 'x-tweet-writer'
export const DEFAULT_GATEWAY_ORIGIN = 'https://api.omnimux.ai'
export const MAX_SOURCE_CHARS = 4000
export const MAX_SPARK_CHARS = 500
export const MAX_CANDIDATES = 6
export const MAX_IDEMPOTENCY_KEY_LEN = 128
export const DEFAULT_TIMEOUT_MS = 85_000
export const DEFAULT_POLL_DELAYS_MS = Object.freeze([800, 1200, 1500])

export const FORBIDDEN_SCRAPE_FIELDS = Object.freeze([
  'source_url',
  'post_url',
  'quote_url',
  'tweet_url',
  'url',
  'urls',
])

const ALLOWED_INPUT_KEYS = Object.freeze([
  'mode',
  'sourceText',
  'lang',
  'spark',
  'candidateCount',
  'enableRank',
  'idempotencyKey',
])

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const SIMILARITY_REJECTED_RE = /originality similarity threshold/i

/**
 * Derive the gateway root origin without a trailing `/v1` segment.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveGatewayOrigin(env = process.env) {
  const raw = String(env?.OMNIMUX_BASE_URL || DEFAULT_GATEWAY_ORIGIN).trim()
  const cleaned = raw.replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '')
  return cleaned || DEFAULT_GATEWAY_ORIGIN
}

/**
 * Validate and normalize a single tweet-writer generation request.
 * Strictly rejects unknown keys and any third-party URL scraping field.
 * @param {unknown} raw
 * @returns {{
 *   mode: 'remake' | 'reply',
 *   sourceText: string,
 *   lang: 'zh' | 'en',
 *   spark?: string,
 *   candidateCount: number,
 *   enableRank: boolean,
 *   idempotencyKey?: string,
 * }}
 */
export function validateTweetWriterInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new OmnimuxError('omnimux-invalid-request', 'tweetWriter request must be an object', { status: 400 })
  }
  const input = /** @type {Record<string, unknown>} */ (raw)
  for (const key of Object.keys(input)) {
    const normalized = String(key).trim().toLowerCase()
    if (FORBIDDEN_SCRAPE_FIELDS.includes(normalized)) {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        `Third-party URL scraping is prohibited; pass sourceText instead of ${key}`,
        { status: 400 },
      )
    }
    if (!ALLOWED_INPUT_KEYS.includes(key)) {
      throw new OmnimuxError('omnimux-invalid-request', `Unsupported tweetWriter field: ${key}`, { status: 400 })
    }
  }

  if (input.mode !== 'remake' && input.mode !== 'reply') {
    throw new OmnimuxError('omnimux-invalid-request', "mode must be 'remake' or 'reply'", { status: 400 })
  }
  if (input.lang !== 'zh' && input.lang !== 'en') {
    throw new OmnimuxError('omnimux-invalid-request', "lang must be 'zh' or 'en'", { status: 400 })
  }
  if (typeof input.sourceText !== 'string') {
    throw new OmnimuxError('omnimux-invalid-request', 'sourceText is required', { status: 400 })
  }
  const sourceText = input.sourceText.trim()
  if (!sourceText || sourceText.length > MAX_SOURCE_CHARS) {
    throw new OmnimuxError(
      'omnimux-invalid-request',
      `sourceText must be non-empty and at most ${MAX_SOURCE_CHARS} characters`,
      { status: 400 },
    )
  }

  /** @type {string | undefined} */
  let spark
  if (input.spark !== undefined && input.spark !== null) {
    if (typeof input.spark !== 'string') {
      throw new OmnimuxError('omnimux-invalid-request', 'spark must be a string', { status: 400 })
    }
    const trimmedSpark = input.spark.trim()
    if (trimmedSpark.length > MAX_SPARK_CHARS) {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        `spark must be at most ${MAX_SPARK_CHARS} characters`,
        { status: 400 },
      )
    }
    if (trimmedSpark) spark = trimmedSpark
  }

  let candidateCount = 3
  if (input.candidateCount !== undefined && input.candidateCount !== null) {
    if (
      typeof input.candidateCount !== 'number'
      || !Number.isInteger(input.candidateCount)
      || input.candidateCount < 1
      || input.candidateCount > MAX_CANDIDATES
    ) {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        `candidateCount must be an integer between 1 and ${MAX_CANDIDATES}`,
        { status: 400 },
      )
    }
    candidateCount = input.candidateCount
  }

  let enableRank = true
  if (input.enableRank !== undefined && input.enableRank !== null) {
    if (typeof input.enableRank !== 'boolean') {
      throw new OmnimuxError('omnimux-invalid-request', 'enableRank must be a boolean', { status: 400 })
    }
    enableRank = input.enableRank
  }

  /** @type {string | undefined} */
  let idempotencyKey
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    if (typeof input.idempotencyKey !== 'string') {
      throw new OmnimuxError('omnimux-invalid-request', 'idempotencyKey must be a string', { status: 400 })
    }
    const key = input.idempotencyKey.trim()
    if (!key || key.length > MAX_IDEMPOTENCY_KEY_LEN || CONTROL_CHAR_RE.test(key)) {
      throw new OmnimuxError(
        'omnimux-invalid-request',
        `idempotencyKey must be a non-empty string up to ${MAX_IDEMPOTENCY_KEY_LEN} characters`,
        { status: 400 },
      )
    }
    idempotencyKey = key
  }

  return {
    mode: input.mode,
    sourceText,
    lang: input.lang,
    ...(spark !== undefined ? { spark } : {}),
    candidateCount,
    enableRank,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  }
}

function throwIfAborted(callerSignal, timeoutSignal) {
  if (callerSignal?.aborted) {
    throw new OmnimuxError('cancelled', '推文生成已取消', { status: 499 })
  }
  if (timeoutSignal?.aborted) {
    throw new OmnimuxError('tweet-writer-timeout', '推文生成超时，请稍后重试', { status: 504 })
  }
}

/**
 * Wait `ms` unless either AbortSignal fires.
 * @param {number} ms
 * @param {AbortSignal | undefined} callerSignal
 * @param {AbortSignal} timeoutSignal
 */
function sleepWithSignals(ms, callerSignal, timeoutSignal) {
  throwIfAborted(callerSignal, timeoutSignal)
  if (ms <= 0) return Promise.resolve()
  const combined = callerSignal ? AbortSignal.any([callerSignal, timeoutSignal]) : timeoutSignal
  return new Promise((resolve, reject) => {
    let timer
    const onAbort = () => {
      clearTimeout(timer)
      try {
        throwIfAborted(callerSignal, timeoutSignal)
      } catch (err) {
        reject(err)
      }
    }
    timer = setTimeout(() => {
      combined.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    combined.addEventListener('abort', onAbort, { once: true })
  })
}

function buildFailureError(message) {
  const clean = String(message || '推文生成失败').trim() || '推文生成失败'
  if (SIMILARITY_REJECTED_RE.test(clean)) {
    return new OmnimuxError('tweet-writer-similarity-rejected', clean, { status: 422 })
  }
  return new OmnimuxError('tweet-writer-failed', clean, { status: 502 })
}

function extractTerminalResult(job, input, fallbackTaskId) {
  const status = String(job?.status || '').trim().toLowerCase()
  const taskId = typeof job?.task_id === 'string' && job.task_id.trim() ? job.task_id.trim() : fallbackTaskId
  const results = Array.isArray(job?.results) ? job.results : []
  const item = results.find((row) => row && row.item_id === 'item_1') ?? results[0]

  if (status === 'succeeded' || (status === 'partial_failed' && item?.status === 'succeeded')) {
    const winner = typeof item?.winner === 'string' ? item.winner.trim() : ''
    if (!winner) {
      throw buildFailureError(item?.error || job?.error || '推文接口未返回可用正文')
    }
    const candidates = Array.isArray(item?.candidates) ? item.candidates : []
    const topScore = typeof candidates[0]?.rank_scores?.total === 'number'
      ? candidates[0].rank_scores.total
      : undefined
    const similarityScore = typeof item?.similarity_check?.score === 'number'
      ? item.similarity_check.score
      : undefined
    const extractedSpark = typeof item?.extracted_spark === 'string' && item.extracted_spark.trim()
      ? item.extracted_spark.trim()
      : undefined

    return {
      taskId,
      mode: item?.mode === 'remake' || item?.mode === 'reply' ? item.mode : input.mode,
      lang: item?.lang === 'zh' || item?.lang === 'en' ? item.lang : input.lang,
      winner,
      ...(extractedSpark !== undefined ? { extractedSpark } : {}),
      candidates,
      candidateCount: candidates.length,
      ...(topScore !== undefined ? { topScore } : {}),
      ...(item?.similarity_check ? { similarityCheck: item.similarity_check } : {}),
      ...(similarityScore !== undefined ? { similarityScore } : {}),
      ...(job?.usage ? { usage: job.usage } : {}),
    }
  }

  if (status === 'failed' || status === 'partial_failed' || item?.status === 'failed') {
    throw buildFailureError(item?.error || job?.error || '推文生成失败')
  }

  return null
}

/**
 * Submit one x-tweet-writer job to OmniMux Gateway and poll until completion.
 * @param {{
 *   fetcher?: typeof fetch,
 *   siteBaseUrl?: string,
 *   env?: Record<string, string | undefined>,
 *   resolveApiKey: () => Promise<string | undefined> | string | undefined,
 *   timeoutMs?: number,
 *   pollDelaysMs?: readonly number[],
 * }} deps
 * @param {unknown} request
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function runTweetWriterJob(deps, request, options = {}) {
  const input = validateTweetWriterInput(request)
  const callerSignal = options?.signal
  const env = deps?.env ?? process.env
  const timeoutMs = typeof deps?.timeoutMs === 'number' && deps.timeoutMs > 0 ? deps.timeoutMs : DEFAULT_TIMEOUT_MS
  const pollDelays = Array.isArray(deps?.pollDelaysMs) && deps.pollDelaysMs.length > 0
    ? deps.pollDelaysMs
    : DEFAULT_POLL_DELAYS_MS

  const timeoutController = new AbortController()
  const timer = setTimeout(() => {
    timeoutController.abort(new OmnimuxError('tweet-writer-timeout', '推文生成超时，请稍后重试', { status: 504 }))
  }, timeoutMs)

  const signal = callerSignal
    ? AbortSignal.any([callerSignal, timeoutController.signal])
    : timeoutController.signal

  const client = createOfficialClient({
    fetcher: deps?.fetcher,
    siteBaseUrl: deps?.siteBaseUrl || DEFAULT_GATEWAY_ORIGIN,
    apiBaseUrl: resolveGatewayOrigin(env),
    resolveApiKey: deps.resolveApiKey,
    resolveAccess: async () => ({ token: '' }),
  })

  const itemPayload = {
    item_id: 'item_1',
    mode: input.mode,
    source_text: input.sourceText,
    ...(input.spark !== undefined ? { spark: input.spark } : {}),
    lang: input.lang,
    candidate_count: input.candidateCount,
    enable_rank: input.enableRank,
  }

  const submitBody = {
    model: DEFAULT_TWEET_WRITER_MODEL,
    ...(input.idempotencyKey !== undefined ? { idempotency_key: input.idempotencyKey } : {}),
    defaults: {
      lang: input.lang,
      candidate_count: input.candidateCount,
      enable_rank: input.enableRank,
    },
    items: [itemPayload],
  }

  try {
    throwIfAborted(callerSignal, timeoutController.signal)
    const created = await client.withSk('/x-tweet-writer/v1/jobs', {
      method: 'POST',
      body: submitBody,
      signal,
    })

    if (created?.error) {
      const errMsg = typeof created.error === 'string'
        ? created.error
        : created.error?.message || created.error?.code || '推文任务提交失败'
      throw buildFailureError(errMsg)
    }

    const taskId = typeof created?.task_id === 'string' ? created.task_id.trim() : ''
    if (!taskId) {
      throw new OmnimuxError('omnimux-invalid-response', '推文接口未返回有效的 task_id', { status: 502 })
    }

    // JobCreatedResponse does not include `results`, so even an idempotently
    // replayed terminal submit must execute at least one GET status query.
    let attempt = 0
    while (true) {
      throwIfAborted(callerSignal, timeoutController.signal)
      const job = await client.withSk(`/x-tweet-writer/v1/jobs/${encodeURIComponent(taskId)}`, {
        method: 'GET',
        signal,
      })
      if (job?.error && !job?.status) {
        const errMsg = typeof job.error === 'string'
          ? job.error
          : job.error?.message || job.error?.code || '查询推文任务失败'
        throw buildFailureError(errMsg)
      }
      const settled = extractTerminalResult(job, input, taskId)
      if (settled !== null) return settled

      const delay = pollDelays[Math.min(attempt, pollDelays.length - 1)]
      attempt += 1
      await sleepWithSignals(delay, callerSignal, timeoutController.signal)
    }
  } catch (error) {
    throwIfAborted(callerSignal, timeoutController.signal)
    throw error
  } finally {
    clearTimeout(timer)
  }
}
