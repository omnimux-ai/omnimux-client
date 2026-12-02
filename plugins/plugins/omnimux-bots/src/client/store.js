import { BOTS_APPROVAL, BOTS_CHANGED, BOTS_ROUTE } from '../protocol.js'

const empty = Object.freeze([])
const emptyObject = Object.freeze({})
const ACTION_ROUTE_THRESHOLD_BYTES = 24 * 1024
const ACTIVE_TASK_STATUSES = new Set(['running', 'waiting_work', 'waiting_approval'])
const loading = {
  phase: 'loading',
  bots: empty,
  mainBotIds: empty,
  sections: empty,
  rooms: empty,
  privateArchives: empty,
  prefs: emptyObject,
  ownedSessionIds: empty,
  blockedSessionIds: empty,
  readOnly: false,
  tasks: empty,
  works: empty,
  pausedWorks: empty,
  waiting: emptyObject,
  approvals: empty,
}

function failure(code) {
  return Object.assign(new Error(code), { code })
}

function withSessionStorage(readStorage, action) {
  try {
    const storage = readStorage()
    return storage && action(storage)
  } catch (error) {
    if (error?.name !== 'SecurityError' && error?.name !== 'QuotaExceededError') throw error
    return undefined
  }
}

export function createBotClient({ fetcher, events, route = BOTS_ROUTE, readStorage = () => globalThis.sessionStorage }) {
  const listeners = new Set()
  const pending = new Map()
  const inFlightCatalogs = new Map()
  const lifetime = new AbortController()
  let snapshot = loading
  let currentRead

  function publish(next) {
    snapshot = next
    for (const listener of listeners) listener()
  }

  async function request(signal, input, targetRoute = route, bodyText) {
    let response
    try {
      response = await fetcher(targetRoute, {
        signal, credentials: 'same-origin', redirect: 'error',
        ...(input === undefined ? {} : {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: bodyText ?? JSON.stringify(input),
        }),
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw failure('network')
    }
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw failure('unavailable')
    const value = await response.json().catch(() => undefined)
    if (!response.ok || value?.ok !== true) throw failure(typeof value?.code === 'string' ? value.code : 'unavailable')
    return value
  }

  async function refresh() {
    if (lifetime.signal.aborted) return
    currentRead?.abort()
    const read = new AbortController()
    currentRead = read
    try {
      const { snapshot: next } = await request(read.signal)
      if (currentRead !== read || read.signal.aborted) return
      if (!Array.isArray(next?.bots) || !Array.isArray(next.ownedSessionIds) || !Array.isArray(next.blockedSessionIds)) {
        throw failure('unavailable')
      }
      publish({
        ...next,
        mainBotIds: Array.isArray(next.mainBotIds) ? next.mainBotIds : empty,
        sections: Array.isArray(next.sections) ? next.sections : empty,
        rooms: Array.isArray(next.rooms) ? next.rooms : empty,
        privateArchives: Array.isArray(next.privateArchives) ? next.privateArchives : empty,
        prefs: next.prefs && typeof next.prefs === 'object' ? next.prefs : emptyObject,
        readOnly: next.readOnly === true,
        tasks: Array.isArray(next.tasks) ? next.tasks : empty,
        works: Array.isArray(next.works) ? next.works : empty,
        pausedWorks: Array.isArray(next.pausedWorks) ? next.pausedWorks : empty,
        waiting: next.waiting && typeof next.waiting === 'object' ? next.waiting : emptyObject,
        approvals: Array.isArray(next.approvals) ? next.approvals : empty,
        phase: 'ready',
      })
    } catch (error) {
      if (currentRead === read && !read.signal.aborted) publish({ ...snapshot, phase: 'error', error: error.code })
    }
  }

  function readCatalogs({ fresh = false, fit = false } = {}) {
    const params = new URLSearchParams()
    if (fresh) params.set('fresh', '1')
    if (fit) params.set('fit', '1')
    const query = params.toString()
    const key = query || 'default'
    if (inFlightCatalogs.has(key)) return inFlightCatalogs.get(key)
    const target = `${route}/catalogs${query ? `?${query}` : ''}`
    const task = request(lifetime.signal, undefined, target).then(value => {
      const result = value?.result ?? {}
      return {
        models: Array.isArray(result.models) ? result.models : [],
        agentPresets: Array.isArray(result.agentPresets) ? result.agentPresets : [],
        permissions: result.permissions && typeof result.permissions === 'object'
          ? result.permissions
          : { options: [] },
      }
    }).finally(() => {
      if (inFlightCatalogs.get(key) === task) inFlightCatalogs.delete(key)
    })
    inFlightCatalogs.set(key, task)
    return task
  }

  async function postSubroute(subpath, body) {
    try {
      const { result } = await request(lifetime.signal, body ?? {}, `${route}/${subpath}`)
      return result
    } finally {
      void refresh()
    }
  }

  const unsubscribeChanges = events.subscribe(BOTS_CHANGED, refresh)
  const unsubscribeApprovals = events.subscribe(BOTS_APPROVAL, refresh)
  const unsubscribeReconnect = events.subscribe('omnimux:connected', refresh)
  void refresh()

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    refresh,
    readCatalogs,
    sendTask(taskId, { text, steer = true } = {}) {
      return postSubroute(`tasks/${encodeURIComponent(taskId)}/send`, { text, steer })
    },
    stopTask(taskId, { reason } = {}) {
      return postSubroute(`tasks/${encodeURIComponent(taskId)}/stop`, reason !== undefined ? { reason } : {})
    },
    async readTaskReport(taskId, { botId, offset = 0, limit = 8000 } = {}) {
      const params = new URLSearchParams()
      if (botId !== undefined && botId !== '') params.set('botId', String(botId))
      if (offset !== undefined) params.set('offset', String(offset))
      if (limit !== undefined) params.set('limit', String(limit))
      const query = params.toString()
      const target = `${route}/tasks/${encodeURIComponent(taskId)}/report${query ? `?${query}` : ''}`
      const { result } = await request(lifetime.signal, undefined, target)
      return result
    },
    fgHandoff({ botId, expectedSessionId, operationId } = {}) {
      return postSubroute('fg-handoff', {
        botId,
        ...(expectedSessionId !== undefined ? { expectedSessionId } : {}),
        operationId: operationId ?? crypto.randomUUID(),
      })
    },
    resumeWork(workId, opts = {}) {
      return postSubroute(`works/${encodeURIComponent(workId)}/resume`, opts ?? {})
    },
    cancelWork(workId, opts = {}) {
      return postSubroute(`works/${encodeURIComponent(workId)}/cancel`, opts ?? {})
    },
    resolveApproval(approvalId, decision) {
      return postSubroute(`approvals/${encodeURIComponent(approvalId)}/resolve`, { decision })
    },
    async run(input) {
      // Store only the input fingerprint and request ID in this browser tab.
      const encoder = new TextEncoder()
      const bytes = encoder.encode(JSON.stringify(input))
      const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')
      const key = `omnimux:bots:pending:${fingerprint}`
      const stored = withSessionStorage(readStorage, storage => storage.getItem(key))
      const requestId = pending.get(key) ?? stored ?? crypto.randomUUID()
      pending.set(key, requestId)
      withSessionStorage(readStorage, storage => storage.setItem(key, requestId))
      const payload = { ...input, requestId }
      const bodyText = JSON.stringify(payload)
      const bodyBytes = encoder.encode(bodyText).byteLength
      const targetRoute = route === BOTS_ROUTE && bodyBytes > ACTION_ROUTE_THRESHOLD_BYTES
        ? `${route}/actions`
        : route
      try {
        const { result } = await request(lifetime.signal, payload, targetRoute, bodyText)
        if (pending.get(key) === requestId) pending.delete(key)
        withSessionStorage(readStorage, storage => {
          if (storage.getItem(key) === requestId) storage.removeItem(key)
        })
        return result
      } finally {
        void refresh()
      }
    },
    dispose() {
      lifetime.abort()
      currentRead?.abort()
      inFlightCatalogs.clear()
      unsubscribeChanges()
      unsubscribeApprovals()
      unsubscribeReconnect()
      listeners.clear()
    },
  }
}

export function isMainBot(snapshot, botId) {
  return typeof botId === 'string' && Array.isArray(snapshot?.mainBotIds) && snapshot.mainBotIds.includes(botId)
}

export function ownSession(bots, sessionId) {
  if (typeof sessionId !== 'string') return undefined
  for (const bot of bots) {
    if (bot.sessionId === sessionId) return { bot, current: true }
    if ((bot.segments ?? []).some(part => part.sessionId === sessionId)) return { bot, current: false }
    for (const task of (bot.tasks ?? [])) {
      if (task.sessionId === sessionId) return { bot, task, current: true }
      if ((task.segments ?? []).some(part => part.sessionId === sessionId)) return { bot, task, current: false }
    }
  }
}

export function isActiveTask(task) {
  return Boolean(task && ACTIVE_TASK_STATUSES.has(task.status))
}

export function tasksForChat(snapshot, sessionId) {
  const match = ownSession(snapshot?.bots ?? [], sessionId)
  if (!match) return empty
  const allTasks = Array.isArray(snapshot?.tasks) && snapshot.tasks.length > 0
    ? snapshot.tasks
    : (match.bot.tasks ?? []).map(t => ({ ...t, botId: match.bot.id, origin: t.origin ?? 'task' }))
  const filtered = match.task
    ? allTasks.filter(t => t.id === match.task.id)
    : allTasks.filter(t => t.botId === match.bot.id && !t.roomId)
  return [...filtered].sort((a, b) => {
    const activeDiff = Number(isActiveTask(b)) - Number(isActiveTask(a))
    if (activeDiff !== 0) return activeDiff
    return (b.startedAt ?? b.endedAt ?? 0) - (a.startedAt ?? a.endedAt ?? 0)
  })
}

export function worksForBot(snapshot, botId, task) {
  const list = Array.isArray(snapshot?.works) ? snapshot.works : empty
  if (task) {
    return list.filter(w => (
      (task.workId && (w.workId === task.workId || w.rootWorkId === task.workId))
      || (task.sessionId && w.sessionId === task.sessionId)
    ))
  }
  return list.filter(w => w.fromBotId === botId || w.toBotId === botId)
}

export function pausedWorksForBot(snapshot, botId, task) {
  const list = Array.isArray(snapshot?.pausedWorks) ? snapshot.pausedWorks : empty
  if (task) {
    return list.filter(p => (
      (task.workId && p.id === task.workId)
      || (task.parentWorkId && p.id === task.parentWorkId)
    ))
  }
  return list.filter(p => p.from === botId || p.to === botId)
}

export function approvalsForChat(snapshot, sessionId, botId, task) {
  const list = Array.isArray(snapshot?.approvals) ? snapshot.approvals : empty
  if (task) {
    return list.filter(a => a.sessionId === sessionId || a.taskId === task.id)
  }
  return list.filter(a => a.sessionId === sessionId || a.botId === botId)
}

export function resolveApprovalReason(approval, locale) {
  if (!approval) return ''
  const display = approval.displayReason
  if (display && typeof display === 'object') {
    const rawLocale = String(locale ?? (typeof document !== 'undefined' ? document.documentElement?.lang : '') ?? '').toLowerCase()
    const baseLocale = rawLocale.split(/[-_]/)[0]
    const localized = display[rawLocale] ?? display[baseLocale] ?? display.zh ?? display.en
    if (typeof localized === 'string' && localized.trim()) return localized.trim()
  }
  const raw = String(approval.reason || approval.summary || approval.toolName || '').trim()
  return raw
}

export function bindComposerBlocks(client, blocks, locale, reason) {
  const active = new Map()
  function bind(sessionId) {
    const store = blocks.storeFor(sessionId)
    let owned
    const sync = () => {
      const current = store.getSnapshot()
      if (current !== undefined && current !== owned) return
      const text = reason()
      if (current?.reason === text) return
      owned = { reason: text }
      blocks.set(sessionId, owned)
    }
    const stop = store.subscribe(sync)
    sync()
    return {
      sync,
      release() {
        stop()
        if (store.getSnapshot() === owned) blocks.set(sessionId, undefined)
      },
    }
  }
  function update() {
    const ids = new Set(client.getSnapshot().blockedSessionIds)
    for (const [id, block] of active) {
      if (ids.has(id)) continue
      block.release()
      active.delete(id)
    }
    for (const id of ids) if (!active.has(id)) active.set(id, bind(id))
  }
  const stopChanges = client.subscribe(update)
  const stopLocale = locale.subscribe(() => { for (const block of active.values()) block.sync() })
  update()
  return () => {
    stopChanges()
    stopLocale()
    for (const block of active.values()) block.release()
  }
}
