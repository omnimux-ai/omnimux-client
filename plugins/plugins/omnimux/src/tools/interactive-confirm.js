import { randomUUID } from 'node:crypto'

export const APPROVAL_REQUESTED_EVENT = 'omnimux:approval-requested'
export const APPROVAL_RESOLVED_EVENT = 'omnimux:approval-resolved'
export const MAX_GUIDANCE_LENGTH = 1000

const VALID_DECISIONS = new Set(['allow', 'deny', 'cancel'])
const REMEMBERABLE_RISK_KINDS = new Set(['media-cost'])

function sanitizeGuidance(raw) {
  if (typeof raw !== 'string') return ''
  return raw.trim().slice(0, MAX_GUIDANCE_LENGTH)
}

function normalizeSpecs(specs) {
  if (!Array.isArray(specs)) return []
  return specs
    .filter((item) => item && typeof item.label === 'string' && typeof item.value === 'string')
    .map((item) => ({
      label: item.label,
      value: item.value,
      ...(item.tone === 'warn' || item.tone === 'danger' ? { tone: item.tone } : {}),
    }))
}

function toPublicRequest(entry) {
  const { request } = entry
  return {
    id: entry.id,
    sessionId: request.sessionId,
    toolName: request.toolName,
    ...(request.callId ? { callId: request.callId } : {}),
    riskKind: request.riskKind,
    tone: request.tone === 'danger' ? 'danger' : 'warn',
    title: request.title,
    subtitle: request.subtitle,
    specs: request.specs,
    riskNote: request.riskNote,
    allowRemember: request.allowRemember,
    approveLabel: request.approveLabel,
    approveDanger: Boolean(request.approveDanger),
    placeholder: request.placeholder || '',
    estimatedPoints: request.estimatedPoints,
    priceStatus: request.priceStatus || null,
    accountBalance: entry.accountBalance,
    createdAt: entry.createdAt,
  }
}

/**
 * Coordinates interactive cost/risk approvals over HubEventBus with strict
 * server-side session-remember boundaries and single-use request tokens.
 *
 * @param {{
 *   hubEvents?: { emit?: Function, subscriberCount?: () => number },
 *   logger?: { warn?: Function },
 *   readAccountBalance?: () => number | null | Promise<number | null>,
 * }} [options]
 */
export function createInteractiveConfirmCoordinator(options = {}) {
  const hubEvents = options.hubEvents ?? null
  const logger = options.logger ?? null
  const readAccountBalance = typeof options.readAccountBalance === 'function' ? options.readAccountBalance : null

  /** @type {Map<string, { id: string, request: object, accountBalance: number | null, createdAt: string, resolve: Function, cleanupAbort: () => void }>} */
  const pending = new Map()
  /** @type {Map<string, Set<string>>} */
  const sessionRememberGrants = new Map()

  function emit(type, payload) {
    if (typeof hubEvents?.emit !== 'function') return
    try {
      hubEvents.emit({ type, payload })
    } catch (error) {
      logger?.warn?.('omnimux: interactive confirm emit failed', {
        type,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  function isRememberAllowed(request) {
    return Boolean(
      request
      && REMEMBERABLE_RISK_KINDS.has(request.riskKind)
      && request.allowRemember === true
      && typeof request.grantKey === 'string'
      && request.grantKey.length > 0,
    )
  }

  function canPrompt(sessionId) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false
    if (typeof hubEvents?.emit !== 'function') return false
    if (typeof hubEvents?.subscriberCount === 'function') {
      return hubEvents.subscriberCount() > 0
    }
    return false
  }

  function isRemembered(sessionId, request) {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return false
    if (!isRememberAllowed(request)) return false
    const grants = sessionRememberGrants.get(sessionId)
    return Boolean(grants && grants.has(request.grantKey))
  }

  function settleEntry(entry, result) {
    if (!pending.has(entry.id)) return false
    pending.delete(entry.id)
    entry.cleanupAbort()
    emit(APPROVAL_RESOLVED_EVENT, {
      id: entry.id,
      sessionId: entry.request.sessionId,
      decision: result.decision,
    })
    entry.resolve(result)
    return true
  }

  async function safeReadBalance() {
    if (!readAccountBalance) return null
    try {
      const value = await readAccountBalance()
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    } catch (error) {
      logger?.warn?.('omnimux: failed to read account balance for approval card', {
        message: error instanceof Error ? error.message : String(error),
      })
      return null
    }
  }

  async function requestConfirmation(rawRequest, { signal } = {}) {
    if (signal?.aborted) return { decision: 'cancel', guidance: '', remembered: false }

    const sessionId = typeof rawRequest?.sessionId === 'string' ? rawRequest.sessionId.trim() : ''
    const riskKind = typeof rawRequest?.riskKind === 'string' ? rawRequest.riskKind : 'destructive'
    const normalized = {
      sessionId,
      toolName: typeof rawRequest?.toolName === 'string' ? rawRequest.toolName : '',
      callId: typeof rawRequest?.callId === 'string' ? rawRequest.callId : '',
      riskKind,
      tone: rawRequest?.tone === 'danger' ? 'danger' : 'warn',
      title: typeof rawRequest?.title === 'string' ? rawRequest.title : '确认执行操作',
      subtitle: typeof rawRequest?.subtitle === 'string' ? rawRequest.subtitle : '',
      specs: normalizeSpecs(rawRequest?.specs),
      riskNote: typeof rawRequest?.riskNote === 'string' ? rawRequest.riskNote : '',
      grantKey: typeof rawRequest?.grantKey === 'string' ? rawRequest.grantKey : '',
      allowRemember: REMEMBERABLE_RISK_KINDS.has(riskKind) && rawRequest?.allowRemember === true && Boolean(rawRequest?.grantKey),
      approveLabel: typeof rawRequest?.approveLabel === 'string' ? rawRequest.approveLabel : '批准执行',
      approveDanger: Boolean(rawRequest?.approveDanger),
      placeholder: typeof rawRequest?.placeholder === 'string' ? rawRequest.placeholder : '',
      estimatedPoints: typeof rawRequest?.estimatedPoints === 'number' && Number.isFinite(rawRequest.estimatedPoints)
        ? rawRequest.estimatedPoints
        : null,
      priceStatus: typeof rawRequest?.priceStatus === 'string' ? rawRequest.priceStatus : null,
    }

    if (isRemembered(sessionId, normalized)) {
      return { decision: 'allow', guidance: '', remembered: true }
    }

    const accountBalance = await safeReadBalance()
    if (signal?.aborted) return { decision: 'cancel', guidance: '', remembered: false }

    const id = randomUUID()
    const createdAt = new Date().toISOString()

    return new Promise((resolve) => {
      const onAbort = () => {
        settleEntry(entry, { decision: 'cancel', guidance: '', remembered: false })
      }
      const entry = {
        id,
        request: normalized,
        accountBalance,
        createdAt,
        resolve,
        cleanupAbort: () => {
          if (signal && typeof signal.removeEventListener === 'function') {
            signal.removeEventListener('abort', onAbort)
          }
        },
      }
      pending.set(id, entry)
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', onAbort, { once: true })
      }
      emit(APPROVAL_REQUESTED_EVENT, toPublicRequest(entry))
    })
  }

  function resolve(id, body = {}) {
    if (typeof id !== 'string' || !id.trim()) {
      return { ok: false, code: 'invalid' }
    }
    const entry = pending.get(id)
    if (!entry) {
      return { ok: false, code: 'not-found' }
    }
    const decision = typeof body?.decision === 'string' ? body.decision.trim() : ''
    if (!VALID_DECISIONS.has(decision)) {
      return { ok: false, code: 'invalid' }
    }
    const guidance = sanitizeGuidance(body?.guidance)
    let remembered = false
    if (decision === 'allow' && body?.rememberInSession === true && isRememberAllowed(entry.request)) {
      const sid = entry.request.sessionId
      let grants = sessionRememberGrants.get(sid)
      if (!grants) {
        grants = new Set()
        sessionRememberGrants.set(sid, grants)
      }
      grants.add(entry.request.grantKey)
      remembered = true
    }
    settleEntry(entry, { decision, guidance, remembered })
    return {
      ok: true,
      id,
      decision,
      remembered,
    }
  }

  function listPending(sessionId) {
    const filterSid = typeof sessionId === 'string' && sessionId.trim() ? sessionId.trim() : ''
    const out = []
    for (const entry of pending.values()) {
      if (filterSid && entry.request.sessionId !== filterSid) continue
      out.push(toPublicRequest(entry))
    }
    return out
  }

  function disposeSession(sessionId) {
    const sid = typeof sessionId === 'string' ? sessionId.trim() : ''
    if (!sid) return
    sessionRememberGrants.delete(sid)
    for (const entry of [...pending.values()]) {
      if (entry.request.sessionId === sid) {
        settleEntry(entry, { decision: 'cancel', guidance: '', remembered: false })
      }
    }
  }

  function disposeAll() {
    sessionRememberGrants.clear()
    for (const entry of [...pending.values()]) {
      settleEntry(entry, { decision: 'cancel', guidance: '', remembered: false })
    }
  }

  return Object.freeze({
    canPrompt,
    isRemembered,
    requestConfirmation,
    resolve,
    listPending,
    disposeSession,
    disposeAll,
  })
}
