export const OMNIMUX_CREATIVE_BRIEF_KIND = 'omnimux-creative-brief'
export const CREATIVE_BRIEF_REQUESTED_EVENT = 'omnimux:creative-brief-requested'
export const CREATIVE_BRIEF_RESOLVED_EVENT = 'omnimux:creative-brief-resolved'
export const CREATIVE_BRIEFS_PENDING_PATH = '/omnimux/creative-briefs/pending'

/**
 * Client-side store syncing pending creative brief cards with DSH
 * `uiSession.registerPendingInteraction()` at precedence 8 so visual briefs
 * supersede DSH text-only questions (0) while yielding to cost/risk approvals (10).
 *
 * @param {{
 *   eventsClient?: { subscribe?: Function },
 *   fetchImpl?: typeof fetch,
 * }} [options]
 */
export function createCreativeBriefStore(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  /** @type {Map<string, { key: string, kind: string, sessionId: string, request: object }>} */
  const pendingById = new Map()
  const listeners = new Set()
  const activePublishers = new Map()
  let uiPublish = null
  let detachEvents = null
  let disposed = false

  function notify() {
    for (const listener of listeners) {
      try {
        listener()
      } catch (error) {
        console.error('[CreativeBriefStore] listener error:', error)
      }
    }
    syncUiSession()
  }

  function firstPendingBySession() {
    const first = new Map()
    for (const item of pendingById.values()) {
      if (!first.has(item.sessionId)) {
        first.set(item.sessionId, item)
      }
    }
    return first
  }

  function clearPublished() {
    for (const [, remove] of activePublishers) {
      try {
        remove()
      } catch (error) {
        console.debug('[CreativeBriefStore] remove published interaction failed:', error)
      }
    }
    activePublishers.clear()
  }

  function syncUiSession() {
    if (!uiPublish || disposed) return
    const nextBySession = firstPendingBySession()
    for (const [sid, record] of [...activePublishers.entries()]) {
      const next = nextBySession.get(sid)
      if (!next || next.key !== record.key) {
        try {
          record.remove()
        } catch (error) {
          console.debug('[CreativeBriefStore] remove stale interaction failed:', error)
        }
        activePublishers.delete(sid)
      }
    }
    for (const [sid, interaction] of nextBySession) {
      const existing = activePublishers.get(sid)
      if (existing && existing.key === interaction.key) continue
      const remove = uiPublish(interaction, async () => {
        if (pendingById.delete(interaction.key)) notify()
      })
      activePublishers.set(sid, { key: interaction.key, remove })
    }
  }

  function upsertRequest(request) {
    if (!request || typeof request.id !== 'string' || typeof request.sessionId !== 'string') return
    if (!request.id.trim() || !request.sessionId.trim()) return
    pendingById.set(request.id, {
      key: request.id,
      kind: OMNIMUX_CREATIVE_BRIEF_KIND,
      sessionId: request.sessionId,
      request,
    })
    notify()
  }

  function removeRequest(id) {
    if (typeof id !== 'string' || !pendingById.has(id)) return
    pendingById.delete(id)
    notify()
  }

  async function syncPending() {
    if (typeof fetchImpl !== 'function' || disposed) return
    try {
      const response = await fetchImpl(CREATIVE_BRIEFS_PENDING_PATH, { method: 'GET' })
      if (!response.ok) return
      const data = await response.json()
      if (disposed || !data?.ok || !Array.isArray(data.briefs)) return
      pendingById.clear()
      for (const req of data.briefs) {
        if (req && typeof req.id === 'string' && typeof req.sessionId === 'string') {
          pendingById.set(req.id, {
            key: req.id,
            kind: OMNIMUX_CREATIVE_BRIEF_KIND,
            sessionId: req.sessionId,
            request: req,
          })
        }
      }
      notify()
    } catch (error) {
      console.warn('[CreativeBriefStore] syncPending failed:', error)
    }
  }

  function bindEvents(eventsClient) {
    detachEvents?.()
    detachEvents = null
    if (!eventsClient || typeof eventsClient.subscribe !== 'function') return () => {}
    const unsubs = [
      eventsClient.subscribe(CREATIVE_BRIEF_REQUESTED_EVENT, (event) => {
        upsertRequest(event?.payload)
      }),
      eventsClient.subscribe(CREATIVE_BRIEF_RESOLVED_EVENT, (event) => {
        removeRequest(event?.payload?.id)
      }),
      eventsClient.subscribe('omnimux:connected', () => {
        void syncPending()
      }),
    ]
    const cleanup = () => {
      for (const off of unsubs) {
        if (typeof off === 'function') off()
      }
      if (detachEvents === cleanup) detachEvents = null
    }
    detachEvents = cleanup
    return cleanup
  }

  function attachUiSession(uiSession) {
    if (!uiSession || typeof uiSession.registerPendingInteraction !== 'function') return () => {}
    const publish = uiSession.registerPendingInteraction(() => 8)
    uiPublish = publish
    syncUiSession()
    return () => {
      if (uiPublish === publish) {
        clearPublished()
        uiPublish = null
      }
    }
  }

  async function resolveBrief(id, { selected = [], custom = '', attachments = [], cancelled = false } = {}) {
    if (typeof fetchImpl !== 'function') {
      return { ok: false, error: '当前环境不支持提交创作方案' }
    }
    try {
      const response = await fetchImpl(`/omnimux/creative-briefs/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cancelled: Boolean(cancelled),
          selected: Array.isArray(selected) ? selected : [],
          custom: typeof custom === 'string' ? custom : '',
          attachments: Array.isArray(attachments) ? attachments : [],
        }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) {
        const errCode = data?.error || `HTTP ${response.status}`
        if (response.status === 404) {
          removeRequest(id)
          return { ok: false, error: '该创作确认卡已失效或已被处理' }
        }
        return { ok: false, error: `提交失败（${errCode}）` }
      }
      removeRequest(id)
      return { ok: true, data }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, error: `网络请求失败（${message}）` }
    }
  }

  if (options.eventsClient) {
    bindEvents(options.eventsClient)
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot() {
      return pendingById
    },
    getPendingForSession(sessionId) {
      if (!sessionId) return null
      for (const item of pendingById.values()) {
        if (item.sessionId === sessionId) return item
      }
      return null
    },
    bindEvents,
    attachUiSession,
    syncPending,
    resolveBrief,
    upsertRequestForTests: upsertRequest,
    dispose() {
      disposed = true
      detachEvents?.()
      clearPublished()
      uiPublish = null
      pendingById.clear()
      listeners.clear()
    },
  }
}

const GLOBAL_BRIEF_KEY = Symbol.for('omnimux.creativeBrief.store')

export function getGlobalCreativeBriefStore() {
  if (!globalThis[GLOBAL_BRIEF_KEY]) {
    globalThis[GLOBAL_BRIEF_KEY] = createCreativeBriefStore()
  }
  return globalThis[GLOBAL_BRIEF_KEY]
}
