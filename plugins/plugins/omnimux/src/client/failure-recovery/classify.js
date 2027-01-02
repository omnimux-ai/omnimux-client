/**
 * Pure classification, alternate-model recommendation, and turn-recency logic
 * for in-place failure recovery (`TurnFailureRecoveryCard` & `FailedSendRecoveryBar`).
 */

import { hasChannelEvidence } from '../../errors/channel-classifier.js'
import { hasQuotaEvidence } from '../../errors/quota-classifier.js'

const LOCAL_CLI_PROVIDER_IDS = new Set(['claude-code', 'codex', 'openai-codex', 'gemini-cli', 'kimi-coding'])
const CONTEXT_OVERFLOW_RE = /context[\s_-]*(?:length|window|limit)|maximum context|too many tokens|prompt is too long|token limit|image.*too large|request too large|payload too large/i
const MODEL_NOT_FOUND_RE = /\bmodel[_\s-]*not[_\s-]*found\b|\bunknown[\s_-]+model\b|\bmodel\s+["'`]?[\w.:/-]+["'`]?\s+(?:does not exist|not found|is not supported|unavailable)\b|模型不存在|未找到模型|不支持该模型|模型已下架/i
const LARGE_CONTEXT_MODEL_RE = /(?:gemini|claude|gpt-5|gpt-4\.1|o3|o4|qwen|deepseek)/i
const FLAGSHIP_MODEL_RE = /(?:claude-sonnet|claude-opus|gpt-5|gpt-4\.1|gpt-4o|gemini-2\.5-pro|gemini-3|deepseek-v3|deepseek-v4|deepseek-r1|qwen3)/i

function isModelNotFoundEvidence({ code, message }) {
  const normalizedCode = String(code || '').trim().toUpperCase()
  if (normalizedCode === 'MODEL_NOT_FOUND' || normalizedCode === 'UNKNOWN_MODEL') return true
  return MODEL_NOT_FOUND_RE.test(String(message || ''))
}

/**
 * Infer a provider's channel class on the client without importing Host-only modules.
 * Checks `byok-` prefix first so `byok-anthropic` stays distinct from local CLI.
 * @param {unknown} provider
 * @returns {'official' | 'byok' | 'local-cli' | 'unknown'}
 */
export function inferChannelTypeFromProvider(provider) {
  const id = typeof provider === 'string' ? provider.trim().toLowerCase() : ''
  if (!id) return 'unknown'
  if (id.startsWith('byok-') && id.length > 5) return 'byok'
  if (id === 'omnimux' || id.startsWith('omnimux-') || id === 'account') return 'official'
  if (LOCAL_CLI_PROVIDER_IDS.has(id) || id.startsWith('acp-') || id.startsWith('local-')) return 'local-cli'
  return 'unknown'
}

/**
 * Unwrap a DSH `ChatNode<'turn-error'>` wrapper into its inner `TurnErrorNode`
 * fields while tolerating flat `TurnErrorNode` objects in unit tests.
 * @param {Record<string, any> | null | undefined} node
 * @returns {Record<string, any> | null}
 */
export function unwrapTurnErrorNode(node) {
  if (!node || typeof node !== 'object') return null
  if (node.data && typeof node.data === 'object') {
    const inner = node.data
    return {
      ...inner,
      seq: typeof inner.seq === 'number' ? inner.seq : (typeof node.anchorSeq === 'number' ? node.anchorSeq : undefined),
      turn: typeof inner.turn === 'number' ? inner.turn : (typeof node.location?.turn?.turn === 'number' ? node.location.turn.turn : undefined),
    }
  }
  return node
}

/**
 * Classify a terminal turn failure using structured Host context and DSH node data.
 * @param {{ node?: Record<string, any> | null, hostFailure?: Record<string, any> | null }} input
 * @returns {{
 *   category: 'quota' | 'signed_out' | 'byok_auth' | 'context_overflow' | 'model_not_found' | 'channel_unavailable' | 'rate_limit' | 'server_error' | 'transient' | 'auth' | 'generic',
 *   tone: 'warn' | 'error',
 *   code: string,
 *   channelType: 'official' | 'byok' | 'local-cli' | 'unknown',
 *   byokProvider: string | null,
 *   provider: string | null,
 *   model: string | null,
 *   status: number | null,
 *   durationMs: number | null,
 *   retryAfterMs: number | null,
 * }}
 */
export function classifyTurnFailure({ node = null, hostFailure = null } = {}) {
  const turnNode = unwrapTurnErrorNode(node)
  const code = String(hostFailure?.code || turnNode?.code || '').trim()
  const message = String(turnNode?.message || hostFailure?.message || '').trim()
  const provider = typeof hostFailure?.provider === 'string' && hostFailure.provider.trim()
    ? hostFailure.provider.trim()
    : null
  const model = typeof hostFailure?.model === 'string' && hostFailure.model.trim()
    ? hostFailure.model.trim()
    : null
  const rawChannel = hostFailure?.channelType
  const channelType = rawChannel === 'official' || rawChannel === 'byok' || rawChannel === 'local-cli'
    ? rawChannel
    : inferChannelTypeFromProvider(provider)
  const byokProvider = channelType === 'byok'
    ? (typeof hostFailure?.byokProvider === 'string' && hostFailure.byokProvider.trim()
        ? hostFailure.byokProvider.trim().toLowerCase()
        : (provider && provider.toLowerCase().startsWith('byok-') ? provider.slice(5).toLowerCase() : null))
    : null
  const status = typeof hostFailure?.status === 'number' && Number.isInteger(hostFailure.status)
    ? hostFailure.status
    : null
  const durationMs = typeof hostFailure?.durationMs === 'number' && Number.isFinite(hostFailure.durationMs)
    ? hostFailure.durationMs
    : null
  const retryAfterMs = typeof hostFailure?.retryAfterMs === 'number' && Number.isFinite(hostFailure.retryAfterMs) && hostFailure.retryAfterMs > 0
    ? Math.round(hostFailure.retryAfterMs)
    : null

  let category = 'generic'
  if (
    code === 'QUOTA'
    || code === 'ACCOUNT_QUOTA'
    || code === 'quota-exceeded'
    || hasQuotaEvidence({ code, message })
  ) {
    category = 'quota'
  } else if (
    code === 'ACCOUNT_SIGN_IN_REQUIRED'
    || code === 'ACCOUNT_SIGNED_OUT'
    || code === 'ACCOUNT_TOKEN_INVALID'
    || code === 'needs-omnimux'
  ) {
    category = 'signed_out'
  } else if (
    (code === 'AUTH' || code === 'INVALID_CREDENTIAL' || code === 'MISSING_CREDENTIAL')
    && channelType === 'byok'
  ) {
    category = 'byok_auth'
  } else if (
    code === 'CONTEXT_LENGTH'
    || code === 'CONTEXT_OVERFLOW'
    || code === 'CONTEXT_WINDOW_EXCEEDED'
    || CONTEXT_OVERFLOW_RE.test(message)
  ) {
    category = 'context_overflow'
  } else if (
    isModelNotFoundEvidence({ code, message })
  ) {
    category = 'model_not_found'
  } else if (
    code === 'RATE_LIMIT'
    || code === 'OVERLOADED'
    || status === 429
  ) {
    category = 'rate_limit'
  } else if (
    code === 'CHANNEL_UNAVAILABLE'
    || hasChannelEvidence({ code, message })
  ) {
    category = 'channel_unavailable'
  } else if (code === 'SERVER') {
    category = 'server_error'
  } else if (
    code === 'TIMEOUT'
    || code === 'TRANSPORT'
    || code === 'EMPTY_RESPONSE'
    || code === 'STREAM_CLOSED'
    || code === 'INTERRUPTED'
    || code === 'INVALID_TOOL_ARGUMENTS'
  ) {
    category = 'transient'
  } else if (
    code === 'AUTH'
    || code === 'INVALID_CREDENTIAL'
    || code === 'MISSING_CREDENTIAL'
  ) {
    category = 'auth'
  }

  const tone = category === 'quota' || category === 'signed_out' || category === 'context_overflow'
    ? 'warn'
    : 'error'

  return {
    category,
    tone,
    code,
    channelType,
    byokProvider,
    provider,
    model,
    status,
    durationMs,
    retryAfterMs,
  }
}

function modelKey(provider, model) {
  return `${String(provider || '').trim().toLowerCase()}/${String(model || '').trim().toLowerCase()}`
}

function modelMatchScore(entry, category) {
  const haystack = `${entry.model} ${entry.name}`.toLowerCase()
  let score = 0
  if (category === 'context_overflow' && LARGE_CONTEXT_MODEL_RE.test(haystack)) score += 30
  if (category === 'byok_auth' && entry.channelType === 'official') score += 20
  if (category === 'quota' || category === 'signed_out') {
    if (entry.channelType === 'byok') score += 15
    if (entry.channelType === 'local-cli') score += 10
  }
  if (FLAGSHIP_MODEL_RE.test(haystack)) score += 10
  return score
}

/**
 * Compute recommended same-tier alternate models and grouped catalog options
 * for `MoreModelsPopover`, preserving coexisting Official / BYOK / Local CLI
 * channels without inventing options absent from the live catalog.
 *
 * @param {{
 *   groups?: ReadonlyArray<{ id: string, name?: string, models?: ReadonlyArray<{ id: string, name?: string, description?: string, badge?: unknown }> }>,
 *   failedProvider?: string | null,
 *   failedModel?: string | null,
 *   category?: string,
 *   maxCount?: number,
 * }} input
 */
export function selectAlternateModels({
  groups = [],
  failedProvider = null,
  failedModel = null,
  category = 'generic',
  maxCount,
} = {}) {
  const limit = Number.isInteger(maxCount) && maxCount > 0
    ? maxCount
    : (category === 'rate_limit' || category === 'model_not_found' || category === 'channel_unavailable' ? 3 : 2)
  const failedP = String(failedProvider || '').trim().toLowerCase()
  const failedM = String(failedModel || '').trim().toLowerCase()
  const failedKey = failedP && failedM ? `${failedP}/${failedM}` : ''

  const seen = new Set()
  const allNonFailed = []
  const moreGroups = []

  for (const group of Array.isArray(groups) ? groups : []) {
    const providerId = typeof group?.id === 'string' ? group.id.trim() : ''
    if (!providerId) continue
    const groupName = typeof group?.name === 'string' && group.name.trim() ? group.name.trim() : providerId
    const channelType = inferChannelTypeFromProvider(providerId)
    const items = []

    for (const rawModel of Array.isArray(group?.models) ? group.models : []) {
      const modelId = typeof rawModel?.id === 'string' ? rawModel.id.trim() : ''
      if (!modelId) continue
      const key = modelKey(providerId, modelId)
      if (seen.has(key)) continue
      seen.add(key)

      const modelName = typeof rawModel?.name === 'string' && rawModel.name.trim() ? rawModel.name.trim() : modelId
      const isFailed = Boolean(failedKey && key === failedKey)
      const entry = {
        key,
        provider: providerId,
        providerName: groupName,
        model: modelId,
        name: modelName,
        channelType,
        disabled: isFailed,
      }
      items.push(entry)
      if (!isFailed) allNonFailed.push(entry)
    }

    if (items.length > 0) {
      moreGroups.push({
        id: providerId,
        name: groupName,
        channelType,
        items,
      })
    }
  }

  let candidates = allNonFailed
  if (category === 'quota' || category === 'signed_out') {
    candidates = allNonFailed.filter((item) => item.channelType !== 'official')
  } else if (category === 'byok_auth' && failedP) {
    candidates = allNonFailed.filter((item) => item.provider.toLowerCase() !== failedP)
  }

  const ranked = candidates
    .map((item, idx) => ({ item, idx, score: modelMatchScore(item, category) }))
    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
    .slice(0, limit)
    .map(({ item }) => item)

  return {
    recommended: ranked,
    moreGroups,
    totalAvailable: allNonFailed.length,
  }
}

function readNodeEntry(chatNodes, key) {
  if (!chatNodes) return undefined
  if (typeof chatNodes.get === 'function') return chatNodes.get(key)
  return chatNodes[key]
}

function readNodeTurn(entry) {
  if (!entry || typeof entry !== 'object') return -Infinity
  if (typeof entry.turn === 'number' && Number.isFinite(entry.turn)) return entry.turn
  if (typeof entry.data?.turn === 'number' && Number.isFinite(entry.data.turn)) return entry.data.turn
  if (typeof entry.location?.turn?.turn === 'number' && Number.isFinite(entry.location.turn.turn)) {
    return entry.location.turn.turn
  }
  return -Infinity
}

/**
 * Determine whether a `turn-error` node belongs to the latest turn in the chat.
 * Historical older turns collapse into compact single-line rows.
 */
export function isLatestTurnNode({ node, chatOrder = [], chatNodes = null, continuationSeq = null } = {}) {
  const turnNode = unwrapTurnErrorNode(node)
  if (continuationSeq !== null && continuationSeq !== undefined && turnNode?.seq === continuationSeq) {
    return true
  }
  if (typeof turnNode?.turn !== 'number' || !Number.isFinite(turnNode.turn)) return true
  if (!Array.isArray(chatOrder) || chatOrder.length === 0 || !chatNodes) return true

  let maxTurn = -Infinity
  for (const key of chatOrder) {
    const turn = readNodeTurn(readNodeEntry(chatNodes, key))
    if (turn > maxTurn) maxTurn = turn
  }
  if (maxTurn === -Infinity) return true
  return turnNode.turn >= maxTurn
}

/**
 * Classify a Session `promptError` for `FailedSendRecoveryBar`.
 * Ignores `op === 'stop'` cancel failures so they are never shown as failed sends.
 * @param {{ op?: string, error?: { code?: string, message?: string, details?: Record<string, any> } } | null | undefined} promptError
 */
export function classifySendError(promptError) {
  if (promptError?.op === 'stop') return null
  const err = promptError?.error
  if (!err || typeof err !== 'object') return null
  const code = typeof err.code === 'string' ? err.code.trim() : ''
  const detail = typeof err.message === 'string' ? err.message.trim() : ''

  if (code === 'session/writer-held') {
    return { kind: 'busy', tone: 'warn', code, reason: '', detail: '' }
  }
  if (code === 'session/attachment-invalid' || code === 'subagent/attachment-invalid') {
    const reason = typeof err.details?.reason === 'string' ? err.details.reason.trim() : ''
    return { kind: 'attachment', tone: 'warn', code, reason, detail }
  }
  return { kind: 'rejected', tone: 'error', code, reason: '', detail }
}
