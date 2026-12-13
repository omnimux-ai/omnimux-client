/**
 * Shared loopback-only CDP URL guards, `DevToolsActivePort` discovery, and
 * lightweight JSON-RPC over WebSocket transport for Node Host plugins.
 */
import { readFile } from 'node:fs/promises'

/** Loopback hostnames permitted for local Chrome DevTools WebSocket endpoints. */
export const LOOPBACK_CDP_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1', '[::1]'])

const LOOPBACK_CDP_HOST_SET = new Set(LOOPBACK_CDP_HOSTS)

function defaultCreateError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}

async function sleepWithAbort(sleep, ms, signal, makeError, onAbortWarning) {
  if (signal?.aborted) {
    throw makeError('aborted', 'DevTools port discovery aborted', { signal })
  }
  const waiting = Promise.resolve(sleep(ms))
  if (!signal) {
    await waiting
    return
  }
  let abortedFlag = false
  let onAbort = null
  const aborted = new Promise((_, reject) => {
    onAbort = () => {
      abortedFlag = true
      reject(makeError('aborted', 'DevTools port discovery aborted', { signal }))
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener?.('abort', onAbort, { once: true })
  })
  waiting.catch((err) => {
    if (abortedFlag) onAbortWarning?.(err)
  })
  try {
    await Promise.race([waiting, aborted])
  } finally {
    if (onAbort) signal.removeEventListener?.('abort', onAbort)
  }
  if (signal.aborted) {
    throw makeError('aborted', 'DevTools port discovery aborted', { signal })
  }
}

/**
 * Enforce strict `ws://` loopback WebSocket endpoints with an explicit port.
 *
 * @param {unknown} rawUrl
 * @param {{ createError?: (code: 'invalid-input' | 'insecure-endpoint', message: string) => Error }} [opts]
 * @returns {string}
 */
export function assertLoopbackWsUrl(rawUrl, opts = {}) {
  const makeError = opts.createError ?? defaultCreateError
  let parsed
  try {
    parsed = new URL(String(rawUrl ?? '').trim())
  } catch {
    throw makeError('invalid-input', 'CDP ws_endpoint must be a valid ws:// loopback URL')
  }
  if (parsed.protocol !== 'ws:') {
    throw makeError('insecure-endpoint', `Refusing non-ws CDP protocol "${parsed.protocol}"`)
  }
  const host = parsed.hostname.toLowerCase()
  if (!LOOPBACK_CDP_HOST_SET.has(host)) {
    throw makeError('insecure-endpoint', `Refusing non-loopback CDP host "${host}"`)
  }
  const port = Number(parsed.port)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw makeError('invalid-input', 'CDP ws_endpoint must include an explicit TCP port')
  }
  return parsed.toString()
}

/**
 * Parse a Chrome `DevToolsActivePort` file payload (`<port>\n<wsPath>`).
 *
 * @param {unknown} rawText
 * @param {{ requireWsPath?: boolean }} [opts]
 * @returns {{ port: number, wsPath: string, wsUrl: string } | null}
 */
export function parseDevToolsActivePort(rawText, opts = {}) {
  const lines = String(rawText ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  const port = Number(lines[0])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null
  }
  const rawWsPath = lines[1]
  if (opts.requireWsPath === true) {
    if (typeof rawWsPath !== 'string' || !rawWsPath.startsWith('/')) {
      return null
    }
  }
  const wsPath = typeof rawWsPath === 'string' && rawWsPath ? rawWsPath : '/devtools/browser'
  const normalizedPath = wsPath.startsWith('/') ? wsPath : `/${wsPath}`
  return {
    port,
    wsPath,
    wsUrl: `ws://127.0.0.1:${port}${normalizedPath}`,
  }
}

/**
 * Perform a single non-blocking read of a `DevToolsActivePort` file.
 *
 * @param {string} portFile
 * @param {{ requireWsPath?: boolean, readFileImpl?: (file: string, encoding: 'utf8') => Promise<string>, onWarning?: (err: unknown) => void }} [opts]
 * @returns {Promise<{ port: number, wsPath: string, wsUrl: string } | null>}
 */
export async function readDevToolsActivePort(portFile, opts = {}) {
  const requireWsPath = opts.requireWsPath ?? true
  const readFileImpl = opts.readFileImpl ?? readFile
  try {
    const raw = await readFileImpl(portFile, 'utf8')
    return parseDevToolsActivePort(raw, { requireWsPath })
  } catch (err) {
    if (err?.code !== 'ENOENT') opts.onWarning?.(err)
    return null
  }
}

/**
 * Poll a `DevToolsActivePort` file until Chromium publishes a valid port,
 * exiting early on abort or unexpected child exit.
 *
 * @param {string} portFile
 * @param {{
 *   budgetMs?: number,
 *   pollMs?: number,
 *   requireWsPath?: boolean,
 *   read?: (file: string) => string | Promise<string>,
 *   sleep?: (ms: number) => Promise<void>,
 *   now?: () => number,
 *   signal?: AbortSignal | null,
 *   child?: { exitCode?: number | null } | null,
 *   createError?: (kind: 'aborted' | 'child-exited' | 'timeout', message: string, detail?: object) => Error,
 *   onReadWarning?: (err: unknown) => void,
 *   onAbortWarning?: (err: unknown) => void,
 * }} [opts]
 * @returns {Promise<{ port: number, wsPath: string, wsUrl: string }>}
 */
export async function waitForDevToolsActivePort(portFile, opts = {}) {
  const budgetMs = Number.isFinite(opts.budgetMs) ? Number(opts.budgetMs) : 15_000
  const pollMs = Number.isFinite(opts.pollMs) && opts.pollMs > 0 ? Number(opts.pollMs) : 40
  const requireWsPath = opts.requireWsPath === true
  const read = opts.read ?? ((file) => readFile(file, 'utf8'))
  const sleep = opts.sleep ?? defaultSleep
  const now = opts.now ?? Date.now
  const signal = opts.signal ?? null
  const child = opts.child ?? null
  const makeError = opts.createError ?? defaultCreateError
  const deadline = now() + budgetMs

  const checkGuards = () => {
    if (signal?.aborted) {
      throw makeError('aborted', 'DevTools port discovery aborted', { signal })
    }
    if (child && child.exitCode !== null && child.exitCode !== undefined) {
      throw makeError('child-exited', `Headless Chromium exited unexpectedly (code=${child.exitCode}).`, { exitCode: child.exitCode })
    }
  }

  for (;;) {
    checkGuards()
    try {
      const text = await read(portFile)
      const parsed = parseDevToolsActivePort(text, { requireWsPath })
      if (parsed) return parsed
    } catch (err) {
      if (err?.code !== 'ENOENT') opts.onReadWarning?.(err)
    }
    checkGuards()
    if (now() >= deadline) {
      throw makeError('timeout', 'the browser never reported a debugging port', { budgetMs })
    }
    await sleepWithAbort(sleep, pollMs, signal, makeError, opts.onAbortWarning)
  }
}

/**
 * Create a lightweight loopback CDP request/response and event client over
 * either a validated `ws://` loopback URL or an already-constructed WebSocket.
 *
 * Transport listeners are registered immediately on construction so
 * synchronously opened WebSocket test doubles (`readyState === 1`) work
 * identically to real async sockets.
 *
 * @param {string | WebSocket} wsOrUrl
 * @param {{
 *   WebSocketImpl?: typeof WebSocket,
 *   defaultTimeoutMs?: number,
 *   forbiddenMethods?: ReadonlyArray<string>,
 *   createError?: (kind: string, message: string, detail?: object) => Error,
 *   onWarning?: (stage: string, err: unknown) => void,
 * }} [opts]
 */
export function createLoopbackCdpClient(wsOrUrl, opts = {}) {
  const makeError = opts.createError ?? defaultCreateError
  const onWarning = opts.onWarning
  const defaultTimeoutMs = Number.isFinite(opts.defaultTimeoutMs) && opts.defaultTimeoutMs > 0
    ? Number(opts.defaultTimeoutMs)
    : 0
  const forbiddenSet = new Set(Array.isArray(opts.forbiddenMethods) ? opts.forbiddenMethods : [])

  let safeUrl = null
  let ws
  if (typeof wsOrUrl === 'string') {
    safeUrl = assertLoopbackWsUrl(wsOrUrl, {
      createError: (code, message) => makeError(code, message),
    })
    const WebSocketImpl = opts.WebSocketImpl ?? globalThis.WebSocket
    if (typeof WebSocketImpl !== 'function') {
      throw makeError('runtime-unavailable', 'WebSocket client is unavailable in this runtime')
    }
    ws = new WebSocketImpl(safeUrl)
  } else {
    ws = wsOrUrl
    safeUrl = typeof ws?.url === 'string' ? ws.url : null
  }

  let nextId = 1
  let opened = ws.readyState === 1
  let closed = false
  let closeReason = null
  let openFailure = null

  /** @type {Set<{ resolve: Function, reject: Function, timer: ReturnType<typeof setTimeout> | null }>} */
  const openWaiters = new Set()
  /** @type {Map<number, { method: string, resolve: Function, reject: Function, timer: ReturnType<typeof setTimeout> | null }>} */
  const pending = new Map()
  /** @type {Map<string, Set<Function>>} */
  const listeners = new Map()
  /** @type {Set<(reason: string) => void>} */
  const closeListeners = new Set()

  const resolveOpenWaiters = () => {
    for (const waiter of [...openWaiters]) {
      openWaiters.delete(waiter)
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.resolve()
    }
  }

  const rejectOpenWaiters = (err) => {
    for (const waiter of [...openWaiters]) {
      openWaiters.delete(waiter)
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.reject(err)
    }
  }

  const failAll = (kind, reason, detail) => {
    if (closed) return
    closed = true
    closeReason = reason
    try {
      ws.removeEventListener?.('message', onMessage)
      ws.removeEventListener?.('close', onSocketClose)
      ws.removeEventListener?.('error', onSocketError)
      ws.removeEventListener?.('open', onSocketOpen)
    } catch {
      // Transport already torn down or stub omits removeEventListener.
    }
    const err = makeError(kind, reason, detail)
    for (const waiter of pending.values()) {
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.reject(err)
    }
    pending.clear()
    for (const cb of [...closeListeners]) {
      try {
        cb(reason)
      } catch {
        // Teardown listener isolation.
      }
    }
    closeListeners.clear()
    listeners.clear()
  }

  const onSocketOpen = () => {
    opened = true
    resolveOpenWaiters()
  }

  const onSocketError = (event) => {
    if (!opened && !openFailure) {
      openFailure = makeError('open-failed', event?.message || 'CDP WebSocket connection failed', { event })
      rejectOpenWaiters(openFailure)
    }
    failAll('socket-error', 'CDP connection error', { event })
  }

  const onSocketClose = () => {
    if (!opened) {
      rejectOpenWaiters(makeError('closed', 'CDP WebSocket closed before open'))
    }
    failAll('closed', 'CDP connection closed')
  }

  const onMessage = (event) => {
    const raw = typeof event === 'string' ? event : event?.data
    let payload = null
    try {
      payload = JSON.parse(String(raw ?? ''))
    } catch (err) {
      onWarning?.('parse', err)
      return
    }
    if (payload?.id != null && pending.has(payload.id)) {
      const waiter = pending.get(payload.id)
      pending.delete(payload.id)
      if (waiter.timer) clearTimeout(waiter.timer)
      if (payload.error) {
        const protocolMessage = String(payload.error.message ?? 'CDP error')
        waiter.reject(
          makeError('protocol-error', protocolMessage, {
            method: waiter.method,
            protocolMessage,
            protocolCode: payload.error.code,
          }),
        )
      } else {
        waiter.resolve(payload.result)
      }
      return
    }
    if (payload?.method) {
      const set = listeners.get(payload.method)
      if (!set) return
      for (const handler of [...set]) {
        try {
          handler(payload)
        } catch (err) {
          onWarning?.('listener', err)
        }
      }
    }
  }

  ws.addEventListener('message', onMessage)
  ws.addEventListener('close', onSocketClose)
  ws.addEventListener('error', onSocketError)
  if (!opened) {
    ws.addEventListener('open', onSocketOpen, { once: true })
  }

  return {
    wsUrl: safeUrl,
    ws,

    open(timeoutMs = 0) {
      if (openFailure) return Promise.reject(openFailure)
      if (closed || (typeof ws.readyState === 'number' && ws.readyState >= 2)) {
        return Promise.reject(makeError('closed', 'CDP WebSocket is already closed'))
      }
      if (opened || ws.readyState === 1) return Promise.resolve()
      return new Promise((resolve, reject) => {
        const waiter = { resolve, reject, timer: null }
        openWaiters.add(waiter)
        if (timeoutMs > 0) {
          waiter.timer = setTimeout(() => {
            openWaiters.delete(waiter)
            reject(makeError('open-timeout', 'Timed out connecting to loopback CDP WebSocket', { timeoutMs }))
          }, timeoutMs)
          if (typeof waiter.timer.unref === 'function') waiter.timer.unref()
        }
      })
    },

    send(method, params = {}, sessionId = undefined, timeoutMs = defaultTimeoutMs) {
      if (forbiddenSet.has(method)) {
        return Promise.reject(makeError('forbidden-method', `${method} is forbidden`, { method }))
      }
      if (closed || (typeof ws.readyState === 'number' && ws.readyState >= 2)) {
        return Promise.reject(makeError('closed', 'CDP connection closed', { method }))
      }
      const id = nextId++
      const message = { id, method, params, ...(sessionId ? { sessionId } : {}) }
      return new Promise((resolve, reject) => {
        const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Number(timeoutMs) : 0
        const timer = effectiveTimeout > 0
          ? setTimeout(() => {
              pending.delete(id)
              reject(makeError('timeout', `CDP command ${method} timed out after ${effectiveTimeout}ms`, { method, timeoutMs: effectiveTimeout }))
            }, effectiveTimeout)
          : null
        if (timer && typeof timer.unref === 'function') timer.unref()
        pending.set(id, { method, resolve, reject, timer })
        try {
          ws.send(JSON.stringify(message))
        } catch (err) {
          if (timer) clearTimeout(timer)
          pending.delete(id)
          reject(makeError('send-failed', err instanceof Error ? err.message : String(err), { cause: err, method }))
        }
      })
    },

    on(method, handler) {
      if (closed || !method || typeof handler !== 'function') return () => {}
      let set = listeners.get(method)
      if (!set) {
        set = new Set()
        listeners.set(method, set)
      }
      set.add(handler)
      return () => {
        set.delete(handler)
        if (set.size === 0) listeners.delete(method)
      }
    },

    onClose(handler) {
      if (typeof handler !== 'function') return () => {}
      if (closed) {
        try {
          handler(closeReason || 'CDP connection closed')
        } catch {
          // Teardown listener isolation.
        }
        return () => {}
      }
      closeListeners.add(handler)
      return () => closeListeners.delete(handler)
    },

    close(reason = 'CDP connection closed') {
      rejectOpenWaiters(makeError('closed-by-caller', reason))
      failAll('closed-by-caller', reason)
      try {
        ws.close()
      } catch (err) {
        onWarning?.('close', err)
      }
    },
  }
}
