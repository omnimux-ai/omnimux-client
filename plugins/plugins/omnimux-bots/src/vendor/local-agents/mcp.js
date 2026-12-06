// Adapted from DS Bot v0.4.3 (https://github.com/Fei-Craft/DS-Bot, commit 5a9dc8d3dc9e2dc22679a97e7028476ace62640c)
// Licensed under the Apache License, Version 2.0 (see ../LICENSE and ../NOTICE).
// Apache-2.0 §4(b) modification notice (2026-12-06):
// - De-branded serverInfo default to `{ name: 'omnimux-bots', version: '1' }` with optional `serverName`.
// - Hardened loopback MCP server with constant-time Bearer token verification (SHA-256 + timingSafeEqual),
//   loopback Host header validation, rejection of browser cross-origin requests (`Origin` header -> 403),
//   JSON Content-Type check (415), and streaming 4 MiB body limit (413).
//
// The loopback MCP server: one per CLI session, Streamable HTTP on 127.0.0.1
// with a random port and a per-session bearer token. It serves only the scoped
// OmniMux Bots team tools; every call is handed to the adapter, which emits it as
// a DSH tool call and answers here once the result arrives.
import { createServer } from 'node:http'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'

const PROTOCOL_VERSION = '2025-03-26'
const KEEPALIVE_MS = 20_000
const DEFAULT_MAX_BODY_BYTES = 4 * 1024 * 1024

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
    this.maxBodyBytes = Number.isInteger(options?.maxBodyBytes) && options.maxBodyBytes > 0
      ? options.maxBodyBytes
      : DEFAULT_MAX_BODY_BYTES
    this.calls = new Map()
    this.streams = new Set()
    this.server = createServer((request, response) => void this.serve(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    }))
    this.url = undefined
  }

  async listen() {
    await new Promise((resolve, reject) => this.server.listen(0, '127.0.0.1', () => resolve()).once('error', reject))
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
    const payload = `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`
    for (const stream of [...this.streams]) {
      try {
        stream.response.write(payload)
      } catch {
        stream.close()
      }
    }
  }

  close() {
    this.failAll(new Error('the session closed'))
    for (const stream of [...this.streams]) stream.close()
    this.streams.clear()
    this.server.close()
    this.server.closeIdleConnections?.()
    const timer = setTimeout(() => this.server.closeAllConnections?.(), 50)
    timer.unref?.()
    this.server.once('close', () => clearTimeout(timer))
  }

  serveStream(response) {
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
    const body = await readBody(request, this.maxBodyBytes)
    if (body === null) {
      response.writeHead(413, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32002, message: 'payload too large' } }))
      return
    }
    let message
    try { message = JSON.parse(body) } catch { response.writeHead(400); response.end(); return }
    const messages = Array.isArray(message) ? message : [message]
    // Notifications and responses get 202 with no body, per the spec.
    const calls = messages.filter(item => item?.method !== undefined && item?.id !== undefined)
    if (calls.length === 0) { response.writeHead(202); response.end(); return }
    const toolsCall = calls.find(item => item.method === 'tools/call')
    if (toolsCall !== undefined) {
      this.serveCall(toolsCall, response)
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
      case 'tools/list':
        return { jsonrpc: '2.0', id, result: { tools: this.tools().map(tool => ({ name: tool.name, description: tool.description ?? '', inputSchema: flattenSchema(tool.parameters ?? { type: 'object', properties: {} }) })) } }
      default:
        return { jsonrpc: '2.0', id, error: { code: -32601, message: `method not found: ${method}` } }
    }
  }

  // tools/call answers on an SSE stream: progress notifications keep the agent
  // patient while DSH runs the call, then the result arrives on the same stream.
  serveCall({ id, params }, response) {
    const callId = `mcp-${randomUUID()}`
    const progressToken = params?._meta?.progressToken ?? callId
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (value) => { try { response.write(`data: ${JSON.stringify(value)}\n\n`) } catch { /* stream closed */ } }
    let settled = false
    const cleanup = () => {
      if (settled) return
      settled = true
      clearInterval(timer)
      this.calls.delete(callId)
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
    response.on('close', cleanup)
    this.calls.set(callId, entry)
    this.onCall({ name: params?.name, arguments: params?.arguments ?? {}, callId })
      .then(entry.settle, error => entry.settle({ isError: true, text: error?.message ?? String(error) }))
  }
}

const readBody = (request, maxBytes) => {
  const lengthHeader = request.headers['content-length']
  if (lengthHeader !== undefined && (!/^\d+$/u.test(String(lengthHeader)) || Number(lengthHeader) > maxBytes)) {
    request.resume()
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let oversized = false
    request.on('data', (chunk) => {
      if (oversized) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      total += buf.length
      if (total > maxBytes) {
        oversized = true
        chunks.length = 0
        request.resume()
        resolve(null)
        return
      }
      chunks.push(buf)
    })
    request.on('end', () => {
      if (!oversized) resolve(Buffer.concat(chunks, total).toString('utf8'))
    })
    request.on('error', reject)
  })
}
