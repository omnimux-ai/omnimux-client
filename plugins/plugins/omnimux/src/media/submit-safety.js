import { createHash, randomUUID } from 'node:crypto'
import { canonicalStringify } from '../catalog/contract/load.js'

export const EXTERNAL_MEDIA_PROVIDERS = Object.freeze(['byok', 'fal', 'openai', 'openrouter', 'siliconflow', 'custom'])

/**
 * 判定指定的媒体提供商是否属于外部/BYOK 提供商（豁免官方 SubmitGuard 目录契约与官方版本头）。
 * @param {unknown} providerId
 * @returns {boolean}
 */
export function isExternalMediaProvider(providerId) {
  return typeof providerId === 'string' && EXTERNAL_MEDIA_PROVIDERS.includes(providerId.toLowerCase().trim())
}

const DEFINITE_NON_DELIVERY_NETWORK_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
])

const DEFINITE_NON_DELIVERY_APP_CODES = new Set([
  'omnimux-invalid-request',
  'omnimux-unconfigured',
  'needs-omnimux',
  'needs-provider',
  'unknown-group',
  'unknown-protocol',
  'omnimux-budget-exceeded',
  'omnimux-budget-unknown',
  'client-version-too-old',
  'quota-exceeded',
  'CHANNEL_UNAVAILABLE',
  'omnimux-failed',
  'official-permission-denied',
  'omnimux-task-conflict',
  'omnimux-task-ambiguous',
  'omnimux-aborted',
])

const AMBIGUOUS_NETWORK_CODES = new Set([
  'ETIMEDOUT',
  'ESOCKETTIMEDOUT',
  'ECONNRESET',
  'ECONNABORTED',
  'EPIPE',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'omnimux-task-timeout',
  'omnimux-invalid-response',
  'INVALID_RESPONSE',
])

const AMBIGUOUS_MESSAGE_RE = /(?:socket hang up|terminated|network error|other side closed|timed?\s*out|timeout|unexpected end of json|unexpected token|invalid json|invalid response|connection reset|broken pipe)/i

function collectErrorSignals(error, maxDepth = 6) {
  const codes = new Set()
  const names = new Set()
  const statuses = []
  const messages = []
  const seen = new Set()

  function visit(node, depth) {
    if (!node || typeof node !== 'object' || depth > maxDepth || seen.has(node)) return
    seen.add(node)
    if (typeof node.code === 'string' && node.code.trim()) codes.add(node.code.trim())
    if (typeof node.name === 'string' && node.name.trim()) names.add(node.name.trim())
    if (typeof node.status === 'number' && Number.isFinite(node.status)) statuses.push(node.status)
    if (typeof node.message === 'string' && node.message.trim()) messages.push(node.message.trim())
    if (node.cause) visit(node.cause, depth + 1)
    if (node.error && typeof node.error === 'object') visit(node.error, depth + 1)
  }

  visit(error, 0)
  return { codes, names, statuses, messages }
}

/**
 * 基于请求幂等键或稳定负载生成线级 `Idempotency-Key`（格式 `omx_<40hex>`）。
 * 携带相同 `requestKey` 与逻辑参数时必定得出同一标识；未传 `requestKey` 时结合 `taskRef`/随机串保证不碰撞。
 *
 * @param {{
 *   requestKey?: string,
 *   taskRef?: string,
 *   capability: string,
 *   model: string,
 *   operation?: string,
 *   payload?: Record<string, unknown>,
 * }} params
 * @returns {string}
 */
export function deriveMediaIdempotencyKey({ requestKey, taskRef, capability, model, operation, payload }) {
  const cleanRequestKey = typeof requestKey === 'string' ? requestKey.trim() : ''
  const canonicalPayload = canonicalStringify({
    requestKey: cleanRequestKey || undefined,
    nonce: cleanRequestKey ? undefined : (taskRef || randomUUID()),
    capability: capability || '',
    model: model || '',
    operation: operation || '',
    payload: payload || {},
  })
  const digest = createHash('sha256').update(canonicalPayload).digest('hex').slice(0, 40)
  return `omx_${digest}`
}

/**
 * 判断错误是否可确证「请求未送达或已被服务端明确拒收且不可能扣费」。
 * @param {unknown} error
 * @returns {boolean}
 */
export function isDefiniteNonDeliveryError(error) {
  if (!error || typeof error !== 'object') return false
  const { codes, statuses } = collectErrorSignals(error)

  for (const code of codes) {
    if (DEFINITE_NON_DELIVERY_NETWORK_CODES.has(code)) return true
    if (code.startsWith('ERR_TLS_') || code.startsWith('ERR_SSL_')) return true
    if (DEFINITE_NON_DELIVERY_APP_CODES.has(code)) return true
  }

  // HTTP 408 (Request Timeout) 可能发生在半程断连边界，其余 4xx 视为明确拒收
  for (const status of statuses) {
    if (status >= 400 && status < 500 && status !== 408) return true
  }

  return false
}

/**
 * 判断未拿到 `upstreamTaskId` 之前的提交失败是否处于「扣费/受理状态不明」的歧义边界。
 * 歧义错误严禁自动切换候选线路，也不得使用同 `requestKey` 无核实重投。
 *
 * @param {unknown} error
 * @param {{ submitted?: boolean }} [opts]
 * @returns {boolean}
 */
export function isAmbiguousSubmitError(error, { submitted = false } = {}) {
  if (submitted || !error || typeof error !== 'object') return false
  if (isDefiniteNonDeliveryError(error)) return false

  const { codes, names, statuses, messages } = collectErrorSignals(error)

  if (names.has('TimeoutError')) return true
  for (const code of codes) {
    if (AMBIGUOUS_NETWORK_CODES.has(code)) return true
  }
  for (const status of statuses) {
    if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
      return true
    }
  }
  for (const msg of messages) {
    if (AMBIGUOUS_MESSAGE_RE.test(msg)) return true
  }
  return false
}
