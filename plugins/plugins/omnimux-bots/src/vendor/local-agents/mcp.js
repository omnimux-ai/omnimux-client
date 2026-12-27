// Adapted from DS Bot v0.4.3 (https://github.com/Fei-Craft/DS-Bot, commit 5a9dc8d3dc9e2dc22679a97e7028476ace62640c)
// Licensed under the Apache License, Version 2.0 (see ../LICENSE and ../NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-06):
// - De-branded serverInfo default to `{ name: 'omnimux-bots', version: '1' }` with optional `serverName`.
// - Hardened loopback MCP server with constant-time Bearer token verification (SHA-256 + timingSafeEqual),
//   loopback Host header validation, rejection of browser cross-origin requests (`Origin` header -> 403),
//   JSON Content-Type check (415), and streaming 4 MiB body limit (413).
// Apache-2.0 §4(b) modification notice (2026-12-24):
// - Synced DS Bot upstream range `f45bf59c9..e818174f1` (PR #4145, commit `9ea708dbe` / `3dc40bdf3`):
//   added `admissionEpoch` (`closeAdmission`/`openAdmission`/`admissionError`), `bodyTimeoutMs` total-deadline
//   bounded slab `readBody` (408 timeout / 413 payload limit), and `detach`/`rebind` `bindingEpoch` isolation.
// - Preserved existing `omnimux-bots` hardening (SHA-256 + `timingSafeEqual` auth, `Origin` rejection,
//   `isLoopbackHost` validation, 415 Content-Type check, 4 MiB default body cap, and `omnimux-bots` `serverInfo`).
// Apache-2.0 §4(b) modification notice (2026-12-27):
// - Synced `exposedToolNames()` read-only cached Set (invalidated on `notifyToolsChanged`, `detach`, `rebind`,
//   `close`, and refreshed on `tools/list` when `bindingEpoch` matches) from upstream PR #4652.
//
// The loopback MCP server: one per CLI session, Streamable HTTP on 127.0.0.1
// with a random port and a per-session bearer token. It serves only the scoped
// OmniMux Bots team tools; every call is handed to the adapter, which emits it as
// a DSH tool call and answers here once the result arrives.
import { constants as bufferConstants } from 'node:buffer'
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const PROTOCOL_VERSION = '2025-03-26'
const KEEPALIVE_MS = 20_000
export const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024
export const DEFAULT_BODY_TIMEOUT_MS = 30_000
const BODY_SLAB_BYTES = 64 * 1024
const MAX_TIMEOUT_MS = 0x7fffffff
const MAX_BODY_LIMIT_BYTES = Math.min(bufferConstants.MAX_STRING_LENGTH, 256 * 1024 * 1024)

const readOnlyToolNameSetError = () => {
  throw new TypeError('exposedToolNames() returns a read-only Set')
}
const freezeToolNameSet = (names) => {
  Object.defineProperties(names, {
    add: { value: readOnlyToolNameSetError, enumerable: false, configurable: false, writable: false },
    delete: { value: readOnlyToolNameSetError, enumerable: false, configurable: false, writable: false },
    clear: { value: readOnlyToolNameSetError, enumerable: false, configurable: false, writable: false },
  })
  return Object.freeze(names)
}
const EMPTY_TOOL_NAMES = freezeToolNameSet(new Set())
const exposedToolsKey = (listed) => {
  const parts = []
  for (const tool of listed) {
    if (typeof tool?.name !== 'string' || tool.name === '') continue
    const descLen = typeof tool.description === 'string' ? tool.description.length : 0
    parts.push(`${tool.name.length}:${tool.name}:${descLen}`)
  }
  return parts.sort().join('\0')
}

function sha256Digest(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest()
}

function isLoopbackHost(hostHeader) {
  if (hostHeader === undefined) return true
  if (typeof hostHeader !== 'string' || hostHeader.trim() === '') return false
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`)
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

// Several CLIs refuse schemas with unions, refs or const, so every schema is
// flattened to plain JSON Schema before tools/list.
export function flattenSchema(node) {
  if (node === null || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map(flattenSchema)
  const out = {}
  for (const [key, value] of Object.entries(node)) {
    if (key === '$ref' || key === '$defs' || key === 'definitions' || key === 'const') continue
    if (key === 'oneOf' || key === 'anyOf' || key === 'allOf') {
      const branches = Array.isArray(value) ? value : []
      const first = branches.find(branch => branch?.type !== 'null')
      if (first !== undefined) Object.assign(out, flattenSchema(first))
      continue
    }
    out[key] = flattenSchema(value)
  }
  return out
}

export class LoopbackMcp {
  // onCall(name, args) -> Promise<{text, isError}> runs while the adapter waits
  // for the DSH result; it resolves when the tool call settles.
  constructor(tools, onCall, options = {}) {
    this.token = randomBytes(32).toString('hex')
    this.expectedAuthDigest = sha256Digest(`Bearer ${this.token}`)
    this.tools = tools
    this.onCall = onCall
    this.serverName = typeof options?.serverName === 'string' && options.serverName.trim() !== ''
      ? options.serverName.trim()
      : 'omnimux-bots'
    this.maxBodyBytes = Number.isSafeInteger(options?.maxBodyBytes) && options.maxBodyBytes > 0 && options.maxBodyBytes <= MAX_BODY_LIMIT_BYTES
      ? options.maxBodyBytes
      : DEFAULT_MAX_BODY_BYTES
    this.bodyTimeoutMs = Number.isSafeInteger(options?.bodyTimeoutMs) && options.bodyTimeoutMs > 0 && options.bodyTimeoutMs <= MAX_TIMEOUT_MS
      ? options.bodyTimeoutMs
      : DEFAULT_BODY_TIMEOUT_MS
    this.onToolsListed = options?.onToolsListed
    this.onStreamsEmpty = options?.onStreamsEmpty
    this.onCallClosed = options?.onCallClosed
    this.calls = new Map()
    this.streams = new Set()
    this.closed = false
    this.detached = false
    this.bindingEpoch = 0
    this.admissionEpoch = 0
    this.admissionClosedReason = undefined
    this.lastAdmissionCloseReason = undefined
    this.exposedToolsCache = undefined
    this.server = createServer((request, response) => void this.serve(request, response).catch(() => {
      try {
        if (!response.headersSent && !response.destroyed) response.writeHead(500)
        response.end()
      } catch { /* ignore response write error after disconnect */ }
    }))
    this.url = undefined
  }

  async listen() {
    if (this.closed) throw new Error('the session closed')
    await new Promise((resolve, reject) => this.server.listen(0, '127.0.0.1', () => resolve()).once('error', reject))
    if (this.closed) {
      this.server.close(() => {})
      this.server.closeAllConnections?.()
      throw new Error('the session closed')
    }
    const { port } = this.server.address()
    this.url = `http://127.0.0.1:${port}/mcp`
    return this.url
  }

  // A queued or in-flight tool call that the CLI cancelled, or that an abort
  // must fail instead of leaving the agent waiting.
  failAll(error) {
    for (const call of this.calls.values()) call.settle({ isError: true, text: error.message ?? String(error) })
    this.calls.clear()
  }

  // Notify connected MCP clients (Streamable HTTP GET SSE streams) that the
  // Bot's scoped team tool list changed so they refresh tools/list without restart.
  notifyToolsChanged() {
    this.exposedToolsCache = undefined
    const payload = `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`
    let notified = 0
    for (const stream of [...this.streams]) {
      try {
        stream.response.write(payload)
        notified += 1
      } catch {
        stream.close()
      }
    }
    return notified
  }

  // Invalidates every in-flight HTTP request whose headers arrived before
  // cancellation and blocks new tools/call admission until openAdmission().
  closeAdmission(reason = 'the turn was stopped') {
    this.admissionEpoch += 1
    this.admissionClosedReason = String(reason ?? 'the turn was stopped')
    this.lastAdmissionCloseReason = this.admissionClosedReason
    return this.admissionEpoch
  }

  // Opens a fresh admission epoch for the replacement prompt. Requests
  // captured in an earlier (pre-cancel or closed) epoch stay rejected.
  openAdmission() {
    this.admissionEpoch += 1
    this.admissionClosedReason = undefined
    return this.admissionEpoch
  }

  admissionError(epoch) {
    if (this.admissionClosedReason !== undefined || epoch !== this.admissionEpoch) {
      const reason = this.admissionClosedReason ?? this.lastAdmissionCloseReason ?? 'the turn was stopped'
      return { isError: true, text: `${reason}. This tool call belongs to the cancelled turn and was not run; the replacement prompt starts over.` }
    }
    return undefined
  }

  liveTools() {
    const listed = this.tools?.()
    return Array.isArray(listed) ? listed : []
  }

  cacheExposedToolNames(listed, key) {
    const names = new Set()
    for (const tool of listed) {
      if (typeof tool?.name === 'string' && tool.name !== '') names.add(tool.name)
    }
    const frozen = names.size === 0 ? EMPTY_TOOL_NAMES : freezeToolNameSet(names)
    this.exposedToolsCache = { key, names: frozen }
    return frozen
  }

  // Tool names currently exposed by this loopback server as a frozen read-only Set.
  exposedToolNames() {
    if (this.closed) return EMPTY_TOOL_NAMES
    const listed = this.liveTools()
    const key = exposedToolsKey(listed)
    const cached = this.exposedToolsCache
    if (cached !== undefined && cached.key === key) return cached.names
    return this.cacheExposedToolNames(listed, key)
  }

  // Detaches the loopback server from an idle live session while keeping its
  // listener, bearer token, and open SSE streams alive for a shared CLI process.
  detach() {
    if (this.closed) return
    let snapshot = []
    try {
      snapshot = [...this.liveTools()]
    } catch {
      snapshot = []
    }
    this.bindingEpoch += 1
    this.admissionEpoch += 1
    this.admissionClosedReason = undefined
    this.lastAdmissionCloseReason = undefined
    this.detached = true
    this.exposedToolsCache = undefined
    this.onToolsListed = undefined
    this.onStreamsEmpty = undefined
    this.onCallClosed = undefined
    this.tools = () => snapshot
    this.onCall = async () => ({ isError: true, text: 'The session is idle and not accepting tool calls.' })
    this.failAll(new Error('the session closed'))
  }

  // Rebinds a retained loopback server to a resumed live session's callbacks.
  rebind(tools, onCall, { onToolsListed, onStreamsEmpty, onCallClosed } = {}) {
    if (this.closed) return
    this.bindingEpoch += 1
    this.admissionEpoch += 1
    this.admissionClosedReason = undefined
    this.lastAdmissionCloseReason = undefined
    this.detached = false
    this.exposedToolsCache = undefined
    this.tools = tools
    this.onCall = onCall
    this.onToolsListed = onToolsListed
    this.onStreamsEmpty = onStreamsEmpty
    this.onCallClosed = onCallClosed
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.detached = false
    this.exposedToolsCache = undefined
    this.bindingEpoch += 1
    this.admissionEpoch += 1
    this.admissionClosedReason = undefined
    this.lastAdmissionCloseReason = undefined
    this.onToolsListed = undefined
    this.onStreamsEmpty = undefined
    this.onCallClosed = undefined
    this.tools = () => []
    this.onCall = async () => ({ isError: true, text: 'the session closed' })
    this.failAll(new Error('the session closed'))
    for (const stream of [...this.streams]) stream.close()
    this.streams.clear()
    if (this.server.listening) {
      this.server.close(() => {})
      this.server.closeIdleConnections?.()
      const timer = setTimeout(() => this.server.closeAllConnections?.(), 50)
      timer.unref?.()
      this.server.once('close', () => clearTimeout(timer))
    }
  }

  serveStream(response) {
    if (this.closed) {
      response.writeHead(503)
      response.end()
      return
    }
    response.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    })
    response.flushHeaders?.()
    let closed = false
    const stream = {
      response,
      close: () => {
        if (closed) return
        closed = true
        clearInterval(timer)
        this.streams.delete(stream)
        if (this.streams.size === 0) this.onStreamsEmpty?.()
        try { response.end() } catch { /* response already ended */ }
      },
    }
    const timer = setInterval(() => {
      try { response.write(': keepalive\n\n') } catch { stream.close() }
    }, KEEPALIVE_MS)
    timer.unref?.()
    response.on('close', stream.close)
    this.streams.add(stream)
  }

  async serve(request, response) {
    if (request.headers.origin !== undefined || !isLoopbackHost(request.headers.host)) {
      response.writeHead(403, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32003, message: 'forbidden' } }))
      return
    }
    const auth = typeof request.headers.authorization === 'string' ? request.headers.authorization : ''
    if (!timingSafeEqual(sha256Digest(auth), this.expectedAuthDigest)) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'unauthorized' } }))
      return
    }
    if (request.method === 'GET') {
      this.serveStream(response)
      return
    }
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return }
    const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
    if (contentType !== undefined && contentType !== 'application/json') {
      response.writeHead(415, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'unsupported content-type' } }))
      return
    }
    // Capture both bindingEpoch and admissionEpoch before reading the body so a
    // request that started while detached, bound to a previous live, or before
    // a turn cancellation cannot dispatch into a rebound live or a replacement
    // turn even if its body finishes streaming after admission reopens.
    const epoch = this.bindingEpoch
    const admissionEpoch = this.admissionEpoch
    let body
    try {
      body = await readBody(request, this.maxBodyBytes, this.bodyTimeoutMs)
    } catch (error) {
      if (response.destroyed || response.writableEnded) return
      const status = error?.code === 'BODY_TOO_LARGE' ? 413 : error?.code === 'BODY_TIMEOUT' ? 408 : 400
      const text = status === 413 ? 'payload too large' : status === 408 ? 'request body timeout' : 'request body read failed'
      const incomplete = !request.closed && !request.destroyed && !request.readableEnded
      response.writeHead(status, {
        'content-type': 'application/json',
        ...(incomplete ? { connection: 'close' } : {}),
      })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: status === 413 ? -32002 : -32000, message: text } }))
      if (incomplete) {
        const socket = request.socket
        const clearDrain = () => {
          clearTimeout(drainTimer)
          request.removeListener('end', clearDrain)
          request.removeListener('close', clearDrain)
          socket?.removeListener('close', clearDrain)
        }
        const drainTimer = setTimeout(() => {
          clearDrain()
          socket?.destroy()
        }, this.bodyTimeoutMs)
        drainTimer.unref?.()
        request.once('end', clearDrain)
        request.once('close', clearDrain)
        socket?.once('close', clearDrain)
      }
      return
    }
    let message
    try { message = JSON.parse(body) } catch { response.writeHead(400); response.end(); return }
    const messages = Array.isArray(message) ? message : [message]
    // Notifications and responses get 202 with no body, per the spec.
    const calls = messages.filter(item => item?.method !== undefined && item?.id !== undefined)
    if (calls.length === 0) { response.writeHead(202); response.end(); return }
    if (this.closed || epoch !== this.bindingEpoch) {
      const errMessage = this.closed ? 'the session closed' : 'The session state changed while handling the request.'
      const replies = calls.map(item => ({ jsonrpc: '2.0', id: item.id, error: { code: -32000, message: errMessage } }))
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify(Array.isArray(message) ? replies : replies[0]))
      return
    }
    const toolsCall = calls.find(item => item.method === 'tools/call')
    if (toolsCall !== undefined) {
      this.serveCall(toolsCall, response, epoch, admissionEpoch)
      return
    }
    const replies = calls.map(item => this.answer(item)).filter(Boolean)
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(Array.isArray(message) ? replies : replies[0]))
  }

  answer({ id, method, params }) {
    switch (method) {
      case 'initialize':
        return { jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? PROTOCOL_VERSION, capabilities: { tools: { listChanged: true } }, serverInfo: { name: this.serverName, version: '1' } } }
      case 'ping':
        return { jsonrpc: '2.0', id, result: {} }
      case 'tools/list': {
        const epoch = this.bindingEpoch
        const listed = this.liveTools()
        this.onToolsListed?.(listed)
        if (this.closed || this.bindingEpoch !== epoch) {
          this.exposedToolsCache = undefined
        } else {
          this.cacheExposedToolNames(listed, exposedToolsKey(listed))
        }
        return { jsonrpc: '2.0', id, result: { tools: listed.map(tool => ({ name: tool.name, description: tool.description ?? '', inputSchema: flattenSchema(tool.parameters ?? { type: 'object', properties: {} }) })) } }
      }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
    }
  }

  // tools/call answers on an SSE stream: progress notifications keep the agent
  // patient while DSH runs the call, then the result arrives on the same stream.
  serveCall({ id, params }, response, epoch = this.bindingEpoch, admissionEpoch = this.admissionEpoch) {
    const callId = `mcp-${randomUUID()}`
    const progressToken = params?._meta?.progressToken ?? callId
    const onCall = this.onCall
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    let settled = false
    const cleanup = () => {
      if (settled) return
      settled = true
      clearInterval(timer)
      this.calls.delete(callId)
    }
    const send = (value) => {
      try {
        if (!response.destroyed && !response.writableEnded) {
          response.write(`data: ${JSON.stringify(value)}\n\n`)
        }
      } catch {
        cleanup()
      }
    }
    const respondImmediately = (result) => {
      send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: result.text }], isError: result.isError === true } })
      response.end()
    }
    if (this.closed || epoch !== this.bindingEpoch) {
      respondImmediately({ isError: true, text: this.closed ? 'the session closed' : 'The session state changed while handling the request.' })
      return
    }
    const gated = this.admissionError(admissionEpoch)
    if (gated !== undefined) {
      respondImmediately(gated)
      return
    }
    const entry = {
      progress: 0,
      settle: (result) => {
        if (settled) return
        cleanup()
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: result.text }], isError: result.isError === true } })
        response.end()
      },
      cancel: () => {
        if (settled) return
        cleanup()
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'the call was cancelled' }], isError: true } })
        response.end()
      },
    }
    const timer = setInterval(() => {
      entry.progress += 1
      send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken, progress: entry.progress * KEEPALIVE_MS, message: 'waiting for the tool result' } })
    }, KEEPALIVE_MS)
    timer.unref?.()
    response.on('close', () => {
      if (settled) return
      cleanup()
      if (epoch === this.bindingEpoch) this.onCallClosed?.(callId)
    })
    this.calls.set(callId, entry)
    Promise.resolve()
      .then(() => {
        if (this.closed || epoch !== this.bindingEpoch) {
          return { isError: true, text: this.closed ? 'the session closed' : 'The session state changed while handling the request.' }
        }
        const gatedNow = this.admissionError(admissionEpoch)
        if (gatedNow !== undefined) return gatedNow
        return onCall({ name: params?.name, arguments: params?.arguments ?? {}, callId, admissionEpoch })
      })
      .then(entry.settle, error => entry.settle({ isError: true, text: error?.message ?? String(error) }))
  }
}

const bodyReadError = (code, message) => Object.assign(new Error(message), { code })

const readBody = (request, maxBytes, timeoutMs) => new Promise((resolve, reject) => {
  let slabs = null
  let slab = null
  let slabOffset = 0
  let total = 0
  let ended = false
  let settled = false
  let timer
  const cleanup = () => {
    clearTimeout(timer)
    request.removeListener('data', onData)
    request.removeListener('end', onEnd)
    request.removeListener('error', onError)
    request.removeListener('close', onClose)
    slabs = null
    slab = null
    slabOffset = 0
  }
  const fail = (error) => {
    if (settled) return
    settled = true
    cleanup()
    request.resume()
    reject(error)
  }
  const onData = (chunk) => {
    if (settled) return
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const len = buf.length
    if (len === 0) return
    if (len > maxBytes - total) {
      fail(bodyReadError('BODY_TOO_LARGE', `request body exceeds the ${maxBytes} byte limit`))
      return
    }
    let srcOffset = 0
    while (srcOffset < len) {
      if (slab === null || slabOffset === slab.length) {
        const remainingCap = maxBytes - total
        const allocSize = Math.min(BODY_SLAB_BYTES, remainingCap)
        slab = Buffer.allocUnsafe(allocSize)
        slabOffset = 0
        slabs.push(slab)
      }
      const copyLen = Math.min(len - srcOffset, slab.length - slabOffset)
      buf.copy(slab, slabOffset, srcOffset, srcOffset + copyLen)
      slabOffset += copyLen
      srcOffset += copyLen
      total += copyLen
    }
  }
  const onEnd = () => {
    if (settled) return
    ended = true
    settled = true
    const filledSlabs = slabs
    const lastOffset = slabOffset
    const byteCount = total
    cleanup()
    try {
      if (byteCount === 0 || filledSlabs === null || filledSlabs.length === 0) {
        resolve('')
        return
      }
      if (filledSlabs.length === 1) {
        resolve(filledSlabs[0].toString('utf8', 0, lastOffset))
        return
      }
      filledSlabs[filledSlabs.length - 1] = filledSlabs[filledSlabs.length - 1].subarray(0, lastOffset)
      resolve(Buffer.concat(filledSlabs, byteCount).toString('utf8'))
    } catch (error) {
      reject(error)
    }
  }
  const onError = error => fail(error)
  const onClose = () => {
    if (!ended) fail(bodyReadError('BODY_INCOMPLETE', 'the connection closed before the request body completed'))
  }
  const contentLength = request.headers['content-length']
  if (typeof contentLength === 'string' && /^\d+$/.test(contentLength) && BigInt(contentLength) > BigInt(maxBytes)) {
    fail(bodyReadError('BODY_TOO_LARGE', `request body exceeds the ${maxBytes} byte limit`))
    return
  }
  slabs = []
  timer = setTimeout(() => fail(bodyReadError('BODY_TIMEOUT', `request body did not complete within ${timeoutMs} ms`)), timeoutMs)
  timer.unref?.()
  request.on('data', onData)
  request.on('end', onEnd)
  request.on('error', onError)
  request.on('close', onClose)
})
