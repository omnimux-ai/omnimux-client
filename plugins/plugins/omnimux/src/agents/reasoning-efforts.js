/**
 * Shared normalization helpers for CLI and ACP reasoning-effort metadata.
 *
 * Keeps external CLI level names compatible with `@deepseek-ai/dsh-llm-pi-ai`
 * (`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`) and orders
 * ACP efforts in canonical ascending intensity.
 */

export const DSH_THINKING_LEVELS = Object.freeze([
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
])

const THINKING_LEVEL_SET = new Set(DSH_THINKING_LEVELS)
const THINKING_RANK = new Map(DSH_THINKING_LEVELS.map((level, index) => [level, index]))

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

function safeDisplayText(value, maxLength = 256) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > maxLength || /[\p{Cc}\p{Cf}]/u.test(trimmed)) return ''
  return trimmed
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

/**
 * Normalize CLI or catalog reasoning-effort declarations into a
 * `dsh-llm-pi-ai`-compatible `reasoningEfforts` dict.
 *
 * Unknown upstream levels (such as Codex's `ultra`) are omitted so schema
 * validation in `llm-pi-ai` never rejects valid models, and `'none'` is
 * mapped to `off: 'none'`. Returns `undefined` when no non-`off` level survives.
 *
 * @param {unknown} rawLevels
 * @returns {Record<string, string | null> | undefined}
 */
export function normalizePiAiReasoningEfforts(rawLevels) {
  /** @type {Map<string, string | null>} */
  const collected = new Map()

  if (Array.isArray(rawLevels)) {
    for (const item of rawLevels) {
      const rawName = typeof item === 'string'
        ? item
        : (isPlainObject(item) ? (item.effort ?? item.value ?? item.id) : '')
      const level = nonEmptyString(rawName).toLowerCase()
      if (!level) continue
      if (level === 'none') {
        collected.set('off', 'none')
        continue
      }
      if (level === 'off') {
        const wire = isPlainObject(item) ? nonEmptyString(item.wire) : ''
        if (!collected.has('off') || wire) {
          collected.set('off', wire || null)
        }
        continue
      }
      if (THINKING_LEVEL_SET.has(level)) {
        collected.set(level, level)
      }
    }
  } else if (isPlainObject(rawLevels)) {
    for (const level of DSH_THINKING_LEVELS) {
      if (!Object.prototype.hasOwnProperty.call(rawLevels, level)) continue
      const raw = rawLevels[level]
      if (level === 'off' && raw === null) {
        collected.set('off', null)
        continue
      }
      const wire = nonEmptyString(raw)
      if (wire) collected.set(level, wire)
    }
  } else {
    return undefined
  }

  /** @type {Record<string, string | null>} */
  const out = {}
  let hasThinkingLevel = false
  for (const level of DSH_THINKING_LEVELS) {
    if (!collected.has(level)) continue
    out[level] = collected.get(level) ?? null
    if (level !== 'off') hasThinkingLevel = true
  }
  return hasThinkingLevel ? out : undefined
}

/**
 * Filter upstream modality lists down to `pi-ai` supported request modalities.
 * @param {unknown} rawModalities
 * @returns {Array<'text' | 'image'> | undefined}
 */
export function normalizePiAiInputModalities(rawModalities) {
  if (!Array.isArray(rawModalities)) return undefined
  const seen = new Set()
  for (const item of rawModalities) {
    if (typeof item !== 'string') continue
    const normalized = item.trim().toLowerCase()
    if (normalized === 'text' || normalized === 'image') seen.add(normalized)
  }
  if (seen.size === 0) return undefined
  const out = []
  if (seen.has('text')) out.push('text')
  if (seen.has('image')) out.push('image')
  return out
}

/**
 * Return `value` when it is a safe positive integer, otherwise `undefined`.
 * @param {unknown} value
 * @returns {number | undefined}
 */
export function positiveInt(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

/**
 * Normalize ACP reasoning effort options into DSH `LlmModelReasoningInfo`.
 * Orders known levels by `DSH_THINKING_LEVELS` ascending and retains any
 * custom ACP effort identifiers afterward in original order.
 *
 * @param {unknown} rawEfforts
 * @param {unknown} [defaultEffort]
 * @returns {{ efforts: Array<{ id: string, name: string, description?: string }>, defaultEffort?: string } | undefined}
 */
export function normalizeAcpReasoning(rawEfforts, defaultEffort) {
  if (!Array.isArray(rawEfforts) || rawEfforts.length === 0) return undefined
  const deduped = new Map()
  for (const item of rawEfforts) {
    const rawId = typeof item === 'string'
      ? item
      : (isPlainObject(item) ? (item.id ?? item.value) : '')
    const id = safeDisplayText(rawId, 128)
    if (!id || deduped.has(id)) continue
    const rawName = isPlainObject(item) ? (item.name ?? item.label) : ''
    const fallbackName = THINKING_LEVEL_SET.has(id)
      ? `${id.charAt(0).toUpperCase()}${id.slice(1)}`
      : id
    const name = safeDisplayText(rawName, 128) || fallbackName
    const description = isPlainObject(item) ? safeDisplayText(item.description, 512) : ''
    deduped.set(id, {
      id,
      name,
      ...(description ? { description } : {}),
    })
  }
  if (deduped.size === 0) return undefined

  const indexed = [...deduped.values()].map((entry, index) => ({ entry, index }))
  indexed.sort((left, right) => {
    const leftRank = THINKING_RANK.get(left.entry.id.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    const rightRank = THINKING_RANK.get(right.entry.id.toLowerCase()) ?? Number.MAX_SAFE_INTEGER
    if (leftRank !== rightRank) return leftRank - rightRank
    return left.index - right.index
  })
  const efforts = indexed.map(({ entry }) => entry)
  const cleanDefault = safeDisplayText(defaultEffort, 128)
  const hasDefault = Boolean(cleanDefault && deduped.has(cleanDefault))
  return {
    efforts,
    ...(hasDefault ? { defaultEffort: cleanDefault } : {}),
  }
}
