import { resolveExplicitOfficialApiKey } from '../auth/api-key.js'
import { OmnimuxError, clientVersionTooOldError } from '../errors/omnimux-error.js'
import { classifyQuotaFailure } from '../errors/quota-classifier.js'

export const DEFAULT_JEV_MODEL = 'jev'
export const DEFAULT_DECISIONS_BASE = 'https://api.omnimux.ai/v1'
const USER_AGENT = 'OmniMuxHub/0.1.2 (omnimux_jev_decision; +https://omnimux.ai)'

/**
 * Resolve Decisions Gateway Base URL from env or fallback.
 * @param {string | undefined} raw
 * @returns {string}
 */
export function resolveDecisionsBaseUrl(raw) {
  const base = String(raw || DEFAULT_DECISIONS_BASE).trim().replace(/\/+$/, '')
  if (!base) return DEFAULT_DECISIONS_BASE
  if (/\/v1$/i.test(base)) return base
  return `${base}/v1`
}

/**
 * Resolve Gateway API Key from official credentials:
 * 1. Explicit resolver function (sync or async)
 * 2. Dependency env or process environment (`OMNIMUX_API_KEY` / `OMNIMUX_TOKEN`)
 * 3. DSH credentials store service (`OMNIMUX_API_KEY` / `OMNIMUX_TOKEN`)
 *
 * @param {{
 *   resolveApiKey?: (options?: { env?: Record<string, string | undefined>, baseUrl?: string }) => Promise<string | undefined> | string | undefined,
 *   env?: Record<string, string | undefined>,
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 * }} deps
 * @param {{ env?: Record<string, string | undefined>, baseUrl?: string }} [options]
 * @returns {Promise<string>}
 */
export async function resolveGatewayApiKey(deps = {}, options = undefined) {
  const env = options?.env ?? (deps.env !== undefined ? deps.env : process.env)
  const baseUrl = options?.baseUrl ?? resolveDecisionsBaseUrl(env?.OMNIMUX_BASE_URL)
  if (typeof deps.resolveApiKey === 'function') {
    const fromResolver = await deps.resolveApiKey({ env, baseUrl })
    if (fromResolver && typeof fromResolver === 'string' && fromResolver.trim()) {
      return fromResolver.trim()
    }
  }

  const key = await resolveExplicitOfficialApiKey({
    env,
    credentials: deps.credentials,
  })
  if (key) return key

  throw new OmnimuxError(
    'omnimux-unconfigured',
    'set OMNIMUX_API_KEY or OMNIMUX_TOKEN to call the Jev decisions gateway',
  )
}

/**
 * Call the OmniMux upstream gateway decisions endpoint.
 *
 * @param {{
 *   fetcher?: typeof fetch,
 *   env?: Record<string, string | undefined>,
 *   credentials?: { resolve: (ref: string) => Promise<{ value?: string } | undefined> },
 *   resolveApiKey?: (options?: { env?: Record<string, string | undefined>, baseUrl?: string }) => Promise<string | undefined> | string | undefined,
 * }} deps
 * @param {{
 *   model?: string,
 *   state: unknown,
 *   questions: Record<string, unknown>,
 * }} body
 * @param {{ signal?: AbortSignal }} [options]
 */
export async function postDecisions(deps, body, options = {}) {
  const env = deps?.env ?? process.env
  const base = resolveDecisionsBaseUrl(env?.OMNIMUX_BASE_URL)
  const apiKey = await resolveGatewayApiKey(deps, { env, baseUrl: base })
  const fetchFn = deps?.fetcher || globalThis.fetch
  // System One path on the hub upstream; `/decisions` answers "Invalid URL" (docs/evidence/jev-systemone-endpoint/probe.json).
  const endpoint = `${base}/systemone`

  const res = await fetchFn(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'Accept': 'application/json',
      'User-Agent': USER_AGENT,
    },
    body: JSON.stringify({
      model: body.model || DEFAULT_JEV_MODEL,
      state: body.state,
      questions: body.questions,
    }),
    signal: options.signal,
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      // ignore
    }

    const classification = classifyQuotaFailure({ status: res.status, body: json ?? text })
    if (classification.kind === 'client-version-too-old') {
      throw clientVersionTooOldError(classification, { status: res.status })
    }
    if (classification.kind === 'quota-exceeded') {
      throw new OmnimuxError('quota-exceeded', classification.message, { status: res.status, details: classification })
    }
    if (classification.kind === 'needs-omnimux') {
      throw new OmnimuxError('needs-omnimux', classification.message, { status: res.status })
    }
    if (classification.kind === 'channel-unavailable') {
      throw new OmnimuxError(classification.code, classification.message, {
        status: res.status,
        retryable: classification.retryable,
      })
    }

    let errMsg = `Gateway decisions API failed with status ${res.status}`
    if (json?.error?.message) {
      errMsg = json.error.message
    } else if (json?.message) {
      errMsg = json.message
    } else if (text) {
      errMsg += `: ${text.slice(0, 300)}`
    }
    throw new OmnimuxError('omnimux-upstream-error', errMsg, { status: res.status })
  }

  return await res.json()
}
