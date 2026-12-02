import { BOTS_CHANGED, BOTS_ROUTE } from '../protocol.js'

const empty = Object.freeze([])
const loading = { phase: 'loading', bots: empty, ownedSessionIds: empty, blockedSessionIds: empty }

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
  const lifetime = new AbortController()
  let snapshot = loading
  let currentRead

  function publish(next) {
    snapshot = next
    for (const listener of listeners) listener()
  }

  async function request(signal, input) {
    let response
    try {
      response = await fetcher(route, {
        signal, credentials: 'same-origin', redirect: 'error',
        ...(input === undefined ? {} : {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
        }),
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw failure('network')
    }
    if (!response.headers.get('content-type')?.startsWith('application/json')) throw failure('unavailable')
    const value = await response.json()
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
      publish({ ...next, phase: 'ready' })
    } catch (error) {
      if (currentRead === read && !read.signal.aborted) publish({ ...snapshot, phase: 'error', error: error.code })
    }
  }

  const unsubscribeChanges = events.subscribe(BOTS_CHANGED, refresh)
  const unsubscribeReconnect = events.subscribe('omnimux:connected', refresh)
  void refresh()

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => snapshot,
    refresh,
    async run(input) {
      // Store only the input fingerprint and request ID in this browser tab.
      const bytes = new TextEncoder().encode(JSON.stringify(input))
      const fingerprint = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')
      const key = `omnimux:bots:pending:${fingerprint}`
      const stored = withSessionStorage(readStorage, storage => storage.getItem(key))
      const requestId = pending.get(key) ?? stored ?? crypto.randomUUID()
      pending.set(key, requestId)
      withSessionStorage(readStorage, storage => storage.setItem(key, requestId))
      try {
        const { result } = await request(lifetime.signal, { ...input, requestId })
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
      unsubscribeChanges()
      unsubscribeReconnect()
      listeners.clear()
    },
  }
}

export function ownSession(bots, sessionId) {
  if (typeof sessionId !== 'string') return undefined
  for (const bot of bots) {
    if (bot.sessionId === sessionId) return { bot, current: true }
    if (bot.segments.some(part => part.sessionId === sessionId)) return { bot, current: false }
    for (const task of bot.tasks) {
      if (task.sessionId === sessionId) return { bot, task, current: true }
      if (task.segments.some(part => part.sessionId === sessionId)) return { bot, task, current: false }
    }
  }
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
