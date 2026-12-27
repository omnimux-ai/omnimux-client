import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { EventQueue, JsonRpcPeer } from './jsonrpc.js'
import { lineSplitter } from './lines.js'
import { DEFAULT_BODY_TIMEOUT_MS, LoopbackMcp, flattenSchema } from './mcp.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = resolve(HERE, '../../..')
const VENDOR_FILES = [
  'src/vendor/local-agents/lines.js',
  'src/vendor/local-agents/jsonrpc.js',
  'src/vendor/local-agents/mcp.js',
  'src/vendor/local-agents/mcp-stdio.js',
]

const openServers = []
after(() => {
  for (const s of openServers.splice(0)) s.close()
})

test('M6 vendor local-agents files match LICENSE SHA-256 and pass purity invariants', () => {
  const licenseText = readFileSync(join(PKG_ROOT, 'LICENSE'), 'utf8')
  const registry = JSON.parse(readFileSync(resolve(PKG_ROOT, '../../scripts/license-registry.json'), 'utf8'))
  const registeredPaths = registry.packages['omnimux-bots'].upstream[0].paths

  for (const rel of VENDOR_FILES) {
    assert.equal(registeredPaths.includes(rel), true, `${rel} missing from license-registry.json`)
    const bytes = readFileSync(join(PKG_ROOT, rel))
    const actualSha = createHash('sha256').update(bytes).digest('hex')
    const escaped = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const m = licenseText.match(new RegExp(`${escaped}[\\s\\S]*?SHA-256:\\s*([0-9a-f]{64})`))
    assert.ok(m, `SHA-256 declaration missing in LICENSE for ${rel}`)
    assert.equal(actualSha, m[1], `SHA-256 mismatch for ${rel}`)

    const text = bytes.toString('utf8')
    assert.equal(/@deepseek-ai\//u.test(text), false, `${rel} must not import @deepseek-ai/*`)
    assert.equal(/\bdefineTool\b/u.test(text), false, `${rel} must not define tools`)
    assert.equal(/\bllm\s*\??\.\s*stream\s*\(/u.test(text), false, `${rel} must not contain llm.stream`)
    assert.equal(text.includes('·'), false, `${rel} must not contain middle dot`)
  }

  const stdioSource = readFileSync(join(HERE, 'mcp-stdio.js'), 'utf8')
  assert.equal(/from\s+['"]\./u.test(stdioSource), false, 'mcp-stdio.js must keep zero relative imports for app.asar extraction')
  assert.match(stdioSource, /OMNIMUX_BOTS_MCP_URL/)
  assert.match(stdioSource, /OMNIMUX_BOTS_MCP_TOKEN/)
})

test('lineSplitter enforces 64 MiB bound and preserves multi-chunk framing', () => {
  const seen = []
  const split = lineSplitter(line => seen.push(line), { maxLineChars: 16 })
  split('{"a":1}\n{"too":"long-line-over-16"}\n')
  split('next-part-')
  split('exceeds-16-chars-here\n')
  split('  ok  \n')
  assert.deepEqual(seen, ['{"a":1}', 'ok'])
})

test('JsonRpcPeer delivers responses in arrival order before notifications and handles requests', async () => {
  const sent = []
  const peer = new JsonRpcPeer(msg => sent.push(msg))
  const events = []
  const queue = new EventQueue()
  peer.notificationHandler = (method, params) => {
    events.push({ method, params })
    queue.push({ method, params })
  }
  peer.requestHandler = (method, params) => {
    if (method === 'ping_back') return { pong: params.n }
    return undefined
  }

  const p = peer.request('turn/start', { prompt: 'hi' }, {
    onReply: () => events.push({ method: 'reply-hook' }),
  })
  peer.handleLine(`${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { turnId: 't1' } })}\n`)
  peer.handleLine(`${JSON.stringify({ jsonrpc: '2.0', method: 'turn/completed', params: { turnId: 't1' } })}\n`)
  assert.deepEqual(await p, { turnId: 't1' })
  assert.deepEqual(events.map(e => e.method), ['reply-hook', 'turn/completed'])
  assert.deepEqual(await queue.next(), { method: 'turn/completed', params: { turnId: 't1' } })

  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'ping_back', params: { n: 42 } }))
  peer.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'nope', params: {} }))
  await new Promise(resolveDelay => setTimeout(resolveDelay, 10))
  assert.deepEqual(sent.find(m => m.id === 9), { jsonrpc: '2.0', id: 9, result: { pong: 42 } })
  assert.equal(sent.find(m => m.id === 10)?.error?.code, -32601)
})

test('LoopbackMcp flattens schemas and enforces auth, Origin, Content-Type, and 413 body cap', async () => {
  const mcp = new LoopbackMcp(
    () => [{
      name: 'omnimux_bot_list',
      description: 'List bots',
      parameters: {
        $defs: { x: { type: 'string' } },
        type: 'object',
        properties: {
          mode: { anyOf: [{ type: 'null' }, { type: 'string', const: 'a' }] },
        },
      },
    }],
    async ({ name, arguments: args }) => ({ text: `called:${name}:${JSON.stringify(args)}`, isError: false }),
    { maxBodyBytes: 256 },
  )
  openServers.push(mcp)
  const url = await mcp.listen()
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/)

  const unauth = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
  assert.equal(unauth.status, 401)

  const crossOrigin = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
  assert.equal(crossOrigin.status, 403)

  const wrongType = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'text/plain' },
    body: '{}',
  })
  assert.equal(wrongType.status, 415)

  const tooBig = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(400) } }),
  })
  assert.equal(tooBig.status, 413)

  const flattened = flattenSchema({
    type: 'object',
    $defs: { a: {} },
    properties: { v: { oneOf: [{ type: 'null' }, { type: 'string', const: 'k' }] } },
  })
  assert.deepEqual(flattened, { type: 'object', properties: { v: { type: 'string' } } })
})

test('mcp-stdio subprocess bridges initialize, tools/list, tools/call, and notifications/tools/list_changed', async () => {
  const mcp = new LoopbackMcp(
    () => [{ name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } }],
    async ({ name, arguments: args }) => ({ text: `${name}:${args.ok === true}`, isError: false }),
  )
  openServers.push(mcp)
  const url = await mcp.listen()

  const child = spawn(process.execPath, [join(HERE, 'mcp-stdio.js')], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, OMNIMUX_BOTS_MCP_URL: url, OMNIMUX_BOTS_MCP_TOKEN: mcp.token },
  })
  const received = []
  let waiters = []
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', lineSplitter((line) => {
    const msg = JSON.parse(line)
    received.push(msg)
    const pending = waiters
    waiters = []
    for (const fn of pending) fn()
  }))
  const waitUntil = (pred, timeoutMs = 4_000) => new Promise((resolveWait, rejectWait) => {
    const check = () => {
      if (pred()) { clearTimeout(t); resolveWait() }
    }
    const t = setTimeout(() => rejectWait(new Error(`Timed out waiting for stdio MCP message; seen=${JSON.stringify(received)}`)), timeoutMs)
    waiters.push(check)
    check()
  })

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })}\n`)
  await waitUntil(() => received.some(m => m.id === 1))
  const initReply = received.find(m => m.id === 1)
  assert.equal(initReply.result.serverInfo.name, 'omnimux-bots')

  // Allow GET SSE notification stream to connect, then push list_changed
  await new Promise(r => setTimeout(r, 80))
  mcp.notifyToolsChanged()
  await waitUntil(() => received.some(m => m.method === 'notifications/tools/list_changed'))

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })}\n`)
  await waitUntil(() => received.some(m => m.id === 2))
  assert.equal(received.find(m => m.id === 2).result.tools[0].name, 'omnimux_bot_list')

  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'omnimux_bot_list', arguments: { ok: true } } })}\n`)
  await waitUntil(() => received.some(m => m.id === 3))
  assert.equal(received.find(m => m.id === 3).result.content[0].text, 'omnimux_bot_list:true')

  child.stdin.end()
  const code = await new Promise(resolveExit => child.once('exit', resolveExit))
  assert.equal(code, 0)
})

test('LoopbackMcp enforces bodyTimeoutMs (408), detach/rebind bindingEpoch, and admissionEpoch gating', async () => {
  assert.equal(DEFAULT_BODY_TIMEOUT_MS, 30_000)
  const called = []
  const mcp = new LoopbackMcp(
    () => [{ name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } }],
    async ({ name, arguments: args, admissionEpoch }) => {
      called.push({ name, args, admissionEpoch })
      return { text: `ok:${name}:${admissionEpoch}`, isError: false }
    },
    { bodyTimeoutMs: 60 },
  )
  openServers.push(mcp)
  const url = await mcp.listen()
  const parsedUrl = new URL(url)

  // 1. Slow/incomplete POST body hits bodyTimeoutMs and returns 408
  const timeoutRes = await new Promise((resolveReq, rejectReq) => {
    const req = httpRequest({
      hostname: parsedUrl.hostname,
      port: parsedUrl.port,
      path: '/mcp',
      method: 'POST',
      headers: {
        authorization: `Bearer ${mcp.token}`,
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
      },
    })
    req.on('response', (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolveReq({ status: res.statusCode, body }))
    })
    req.on('error', rejectReq)
    req.write('{"jsonrpc":"2.0"')
  })
  assert.equal(timeoutRes.status, 408)

  // 2. Pre-cancel streaming POST tools/call is refused by admissionEpoch even after openAdmission()
  const slowMcp = new LoopbackMcp(
    () => [{ name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } }],
    async ({ name, admissionEpoch }) => {
      called.push({ name, admissionEpoch })
      return { text: `ran:${name}`, isError: false }
    },
  )
  openServers.push(slowMcp)
  const slowUrl = new URL(await slowMcp.listen())

  let sawChunkResolve
  const sawChunk = new Promise((r) => { sawChunkResolve = r })
  slowMcp.server.once('request', srvReq => srvReq.once('data', () => sawChunkResolve()))

  const stalePayload = JSON.stringify({
    jsonrpc: '2.0',
    id: 501,
    method: 'tools/call',
    params: { name: 'omnimux_bot_list', arguments: {} },
  })
  const splitAt = Math.floor(stalePayload.length / 2)
  const staleReq = httpRequest({
    hostname: slowUrl.hostname,
    port: slowUrl.port,
    path: '/mcp',
    method: 'POST',
    agent: false,
    headers: {
      authorization: `Bearer ${slowMcp.token}`,
      'content-type': 'application/json',
      'transfer-encoding': 'chunked',
    },
  })
  const staleResponse = new Promise((resolveReq, rejectReq) => {
    staleReq.on('response', (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolveReq({ status: res.statusCode, body }))
    })
    staleReq.on('error', rejectReq)
  })
  staleReq.write(stalePayload.slice(0, splitAt))
  await sawChunk

  slowMcp.closeAdmission('turn stopped by user')
  assert.ok(slowMcp.admissionError(0)?.isError)
  slowMcp.openAdmission()
  staleReq.end(stalePayload.slice(splitAt))
  const staleResult = await staleResponse
  assert.equal(staleResult.status, 200)
  assert.match(staleResult.body, /belongs to the cancelled turn/)
  assert.equal(called.length, 0)

  // 3. detach() / rebind() bindingEpoch rejects requests started before detach/rebind
  let detachChunkResolve
  const detachChunk = new Promise((r) => { detachChunkResolve = r })
  slowMcp.server.once('request', srvReq => srvReq.once('data', () => detachChunkResolve()))
  const detachReq = httpRequest({
    hostname: slowUrl.hostname,
    port: slowUrl.port,
    path: '/mcp',
    method: 'POST',
    agent: false,
    headers: {
      authorization: `Bearer ${slowMcp.token}`,
      'content-type': 'application/json',
      'transfer-encoding': 'chunked',
    },
  })
  const detachResponse = new Promise((resolveReq, rejectReq) => {
    detachReq.on('response', (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolveReq({ status: res.statusCode, body }))
    })
    detachReq.on('error', rejectReq)
  })
  detachReq.write(stalePayload.slice(0, splitAt))
  await detachChunk
  slowMcp.detach()
  assert.equal(slowMcp.detached, true)
  slowMcp.rebind(
    () => [{ name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } }],
    async ({ name, admissionEpoch }) => {
      called.push({ name, admissionEpoch })
      return { text: `rebound:${name}`, isError: false }
    },
  )
  assert.equal(slowMcp.detached, false)
  detachReq.end(stalePayload.slice(splitAt))
  const detachResult = await detachResponse
  assert.match(detachResult.body, /session state changed/)
  assert.equal(called.length, 0)

  // Fresh request after rebind succeeds and uses current admissionEpoch
  const freshRes = await fetch(slowUrl.href, {
    method: 'POST',
    headers: { authorization: `Bearer ${slowMcp.token}`, 'content-type': 'application/json' },
    body: stalePayload,
  })
  const freshBody = await freshRes.text()
  assert.match(freshBody, /rebound:omnimux_bot_list/)
  assert.equal(called.length, 1)
})

test('PR #4652: LoopbackMcp.exposedToolNames() returns a frozen read-only Set cached and invalidated across lifecycle transitions', async () => {
  let tools = [
    { name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } },
  ]
  const mcp = new LoopbackMcp(() => tools, async () => ({ text: 'ok', isError: false }))
  openServers.push(mcp)
  const url = await mcp.listen()

  const first = mcp.exposedToolNames()
  assert.deepEqual([...first], ['omnimux_bot_list'])
  assert.throws(() => first.add('evil'), TypeError)
  assert.throws(() => first.delete('omnimux_bot_list'), TypeError)
  assert.throws(() => first.clear(), TypeError)
  assert.equal(Object.isFrozen(first), true)
  // Same signature reuses cached Set instance
  assert.strictEqual(mcp.exposedToolNames(), first)

  // Updating tools refreshes exposedToolNames
  tools = [
    { name: 'omnimux_bot_list', description: 'List bots', parameters: { type: 'object', properties: {} } },
    { name: 'omnimux_bot_recall', description: 'Recall memory', parameters: { type: 'object', properties: {} } },
  ]
  const updated = mcp.exposedToolNames()
  assert.deepEqual([...updated].sort(), ['omnimux_bot_list', 'omnimux_bot_recall'])

  // tools/list updates cache when bindingEpoch matches
  const listRes = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${mcp.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(listRes.status, 200)
  assert.deepEqual([...mcp.exposedToolNames()].sort(), ['omnimux_bot_list', 'omnimux_bot_recall'])

  // notifyToolsChanged invalidates cache; rebind refreshes with new tools
  mcp.notifyToolsChanged()
  assert.equal(mcp.exposedToolsCache, undefined)
  mcp.detach()
  assert.equal(mcp.exposedToolsCache, undefined)
  mcp.rebind(() => [{ name: 'omnimux_bot_task_list', description: 'Tasks', parameters: { type: 'object', properties: {} } }], async () => ({ text: 'ok' }))
  assert.deepEqual([...mcp.exposedToolNames()], ['omnimux_bot_task_list'])

  // close returns empty read-only set
  mcp.close()
  assert.equal(mcp.exposedToolNames().size, 0)
  assert.throws(() => mcp.exposedToolNames().add('x'), TypeError)
})
