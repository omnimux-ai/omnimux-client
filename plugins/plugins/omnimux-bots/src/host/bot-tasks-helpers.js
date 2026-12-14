import { buildFallbackContext } from '../vendor/context-pack.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, headOf, textOf } from './delivery.js'

export const TITLE_MAX = 80
export const BRIEF_KEPT = 4000
export const TEXT_KEPT = 2000
export const FORK_CONTEXT_RATIO_LIMIT = 0.6
export const FORK_EVENT_COUNT_LIMIT = 600
export const FALLBACK_SUMMARY_MAX_CHARS = 4000
export const REPORT_DEFAULT_LIMIT = 8000
export const REPORT_MAX_LIMIT = 16000
export const TERMINAL_TASK_STATUSES = new Set(['done', 'failed', 'stopped'])

export function oneLine(text, limit = TITLE_MAX) {
  return headOf(String(text ?? '').trim().replace(/\s+/g, ' '), limit)
}

function toBlockArrayContent(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw !== '') return [{ type: 'text', text: raw }]
  return []
}

export function summarizeRecentSessionContext(events, { maxTurns = 10, maxChars = FALLBACK_SUMMARY_MAX_CHARS, label = 'your own chat' } = {}) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const normalized = events
    .filter(event => event && typeof event === 'object')
    .map((event) => {
      if (event.type === 'user/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            content: blocks,
            ...(event.data?.message ? { message: { ...event.data.message, content: blocks } } : {}),
          },
        }
      }
      if (event.type === 'assistant/message') {
        const blocks = toBlockArrayContent(event.data?.message?.content ?? event.data?.content)
        return {
          ...event,
          data: {
            ...(event.data ?? {}),
            message: { ...(event.data?.message ?? {}), content: blocks },
          },
        }
      }
      return event
    })
  return buildFallbackContext({
    events: normalized,
    label,
    maxChars,
    maxItems: maxTurns,
    sourceKind: BOTS_SOURCE_KIND,
    handoffAck: HANDOFF_ACK,
  })
}

export function extractLastReply(events) {
  if (!Array.isArray(events) || events.length === 0) return ''
  const lastStart = events.findLastIndex(e => e?.type === 'turn/start')
  const slice = lastStart === -1 ? events : events.slice(lastStart)
  return slice
    .filter(e => e?.type === 'assistant/message')
    .map(e => textOf(e.data?.message?.content ?? e.data?.content ?? []).trim())
    .filter(Boolean)
    .join('\n\n')
    .trim()
}

export function extractContextOccupancy(events, contextWindow) {
  if (!Array.isArray(events) || events.length === 0) {
    return { ratio: undefined, ownEvents: 0, hasCompletedTurn: false }
  }
  let hasCompletedTurn = false
  let lastUsage
  for (const ev of events) {
    if (ev?.type === 'turn/end') hasCompletedTurn = true
    if (ev?.type === 'assistant/message' || ev?.type === 'turn/end') {
      const u = ev.data?.usage ?? ev.data?.message?.usage
      if (u && typeof u === 'object') lastUsage = u
    }
  }
  let ratio
  if (lastUsage && typeof contextWindow === 'number' && contextWindow > 0) {
    const inputTokens = Number(lastUsage.inputTokens ?? lastUsage.promptTokens ?? 0)
    const cacheRead = Number(lastUsage.cacheReadInputTokens ?? lastUsage.cachedTokens ?? 0)
    const cacheWrite = Number(lastUsage.cacheCreationInputTokens ?? 0)
    const total = Number.isFinite(lastUsage.totalContextTokens)
      ? lastUsage.totalContextTokens
      : (inputTokens + cacheRead + cacheWrite)
    if (Number.isFinite(total) && total >= 0) {
      ratio = total / contextWindow
    }
  }
  return { ratio, ownEvents: events.length, hasCompletedTurn }
}
