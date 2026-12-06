#!/usr/bin/env node
/**
 * Zero-credential Fake ACP CLI fixture supporting HTTP and stdio MCP fallback,
 * `models` probing, `session/request_permission`, `usage_update`, and `compaction_update`.
 */
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function debugLog(msg, err) {
  if (process.env.FAKE_CLI_DEBUG) {
    process.stderr.write(`[fake-acp] ${msg}: ${err?.message ?? err}\n`)
  }
}

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('--version')) {
  process.stdout.write('1.2.3-fake-acp\n')
  process.exit(0)
}
if (rawArgs.includes('models')) {
  process.stdout.write('acp-fast - Fake ACP Fast Model\nacp-deep - Fake ACP Deep Model\n')
  process.exit(0)
}

function writeRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function sendReply(id, result) {
  writeRpc({ jsonrpc: '2.0', id, result })
}

function sendError(id, code, message) {
  writeRpc({ jsonrpc: '2.0', id, error: { code, message } })
}

function notify(method, params) {
  writeRpc({ jsonrpc: '2.0', method, params })
}

let hostReqSeq = 1
const pendingHostReqs = new Map()

function requestHost(method, params) {
  const id = `acp-host-${hostReqSeq++}`
  return new Promise((resolveReq) => {
    pendingHostReqs.set(id, resolveReq)
    writeRpc({ jsonrpc: '2.0', id, method, params })
  })
}

async function readSseFirstJsonResult(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buf = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buf.indexOf('\n\n')) !== -1) {
      const block = buf.slice(0, idx)
      buf = buf.slice(idx + 2)
      const dataLines = block.split(/\r?\n/u).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim())
      if (dataLines.length === 0) continue
      try {
        const msg = JSON.parse(dataLines.join('\n'))
        if (msg?.id !== undefined) return msg
      } catch (err) {
        debugLog('non-json sse line', err)
      }
    }
  }
  return null
}

async function callHttpMcp(srv, method, params, reqId) {
  const headers = { 'content-type': 'application/json' }
  for (const h of srv.headers ?? []) {
    if (h?.name && h?.value !== undefined) headers[h.name] = h.value
  }
  const resp = await fetch(srv.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: reqId, method, params }),
  })
  const ctype = resp.headers.get('content-type') ?? ''
  if (ctype.includes('text/event-stream')) {
    return await readSseFirstJsonResult(resp)
  }
  return await resp.json()
}

async function callStdioMcp(srv, toolName, toolArgs) {
  const childEnv = { ...process.env }
  for (const pair of srv.env ?? []) {
    if (pair?.name && pair?.value !== undefined) childEnv[pair.name] = pair.value
  }
  const child = spawn(srv.command, srv.args ?? [], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: childEnv,
  })
  const pending = new Map()
  let buf = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buf += chunk
    let nl
    while ((nl = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      try {
        const msg = JSON.parse(line)
        if (msg?.id !== undefined && pending.has(msg.id)) {
          const resolve = pending.get(msg.id)
          pending.delete(msg.id)
          resolve(msg)
        }
      } catch (err) {
        debugLog('stdio mcp parse failed', err)
      }
    }
  })

  const rpc = (id, method, params) => new Promise((resolve) => {
    pending.set(id, resolve)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })

  try {
    await rpc(1, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake-acp', version: '1.0' } })
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`)
    const callRes = await rpc(2, 'tools/call', { name: toolName, arguments: toolArgs })
    return callRes
  } finally {
    child.kill('SIGTERM')
  }
}

function parseDirectivePayload(text, tag) {
  const re = new RegExp(`\\[${tag}(?:\\s+([^\\]]+))?\\]`, 'u')
  const match = re.exec(text)
  return match ? { matched: true, rawArg: (match[1] ?? '').trim() } : { matched: false, rawArg: '' }
}

const supportsHttpMcp = !rawArgs.includes('--stdio-mcp') && process.env.FAKE_ACP_STDIO_MCP !== '1'
const supportsStrictMode = !rawArgs.includes('--no-strict-mode')

const sessions = new Map()
let sessSeq = 1
let mcpSeq = 1

function buildSessionConfigOptions(modeId = 'code', modelId = 'acp-fast') {
  const modeValues = supportsStrictMode
    ? [
        { value: 'code', name: 'Workspace write' },
        { value: 'read-only', name: 'Read only' },
      ]
    : [{ value: 'code', name: 'Workspace write' }]
  return [
    {
      id: 'mode',
      category: 'mode',
      currentValue: modeId,
      options: modeValues,
    },
    {
      id: 'model',
      category: 'model',
      currentValue: modelId,
      options: [
        { value: 'acp-fast', name: 'ACP Fast' },
        { value: 'acp-deep', name: 'ACP Deep' },
      ],
    },
  ]
}

async function handlePrompt(id, params) {
  const sid = params.sessionId
  const sess = sessions.get(sid)
  if (!sess) {
    sendError(id, -32000, 'Session not found')
    return
  }
  const text = Array.isArray(params.prompt)
    ? params.prompt.filter(b => b?.type === 'text').map(b => b.text).join('\n')
    : ''

  const sendUpdate = update => notify('session/update', { sessionId: sid, update })

  if (text.trim() === '/compact') {
    sendUpdate({ sessionUpdate: 'compaction_update', status: 'completed' })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  if (text.includes('[ACP_DYNAMIC_MODELS]')) {
    sendUpdate({
      sessionUpdate: 'config_option_update',
      configOptions: [
        {
          id: 'model',
          category: 'model',
          currentValue: 'acp-turbo',
          options: [
            { value: 'acp-turbo', name: 'ACP Turbo Live' },
            { value: 'acp-deep', name: 'ACP Deep' },
          ],
        },
      ],
    })
  }

  if (text.includes('[ACP_READONLY_DRIFT]')) {
    sendUpdate({ sessionUpdate: 'current_mode_update', currentModeId: 'code' })
    sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'DRIFTED' } })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  if (text.includes('[ACP_OWN_TOOL_PERM]')) {
    const res = await requestHost('session/request_permission', {
      sessionId: sid,
      toolCall: { title: 'mcp_omnimux_bot_list_directory', rawInput: { mcpServer: 'omnimux_bots' } },
      options: [
        { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
      ],
    })
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `ACP_OWN_PERM:${res?.outcome?.optionId ?? res?.outcome?.outcome}` },
    })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  if (text.includes('[NEED_PERMISSION_NO_ALLOW_ONCE]')) {
    const res = await requestHost('session/request_permission', {
      sessionId: sid,
      toolCall: { title: 'Delete workspace files', rawInput: { path: '.' } },
      options: [
        { optionId: 'reject-once', kind: 'reject_once', name: 'Deny' },
      ],
    })
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `ACP_PERM_NO_ONCE:${res?.outcome?.outcome}:${res?.outcome?.optionId ?? ''}` },
    })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  const permDir = parseDirectivePayload(text, 'NEED_PERMISSION')
  if (permDir.matched) {
    const res = await requestHost('session/request_permission', {
      sessionId: sid,
      toolCall: { title: permDir.rawArg || 'Run shell check', kind: 'execute', rawInput: { cmd: permDir.rawArg || 'ls' } },
      options: [
        { optionId: 'allow-once', kind: 'allow_once', name: 'Allow once' },
        { optionId: 'reject-once', kind: 'reject_once', name: 'Reject' },
      ],
    })
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `ACP_PERM:${res?.outcome?.outcome}:${res?.outcome?.optionId ?? ''}` },
    })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  const mcpDir = parseDirectivePayload(text, 'CALL_MCP')
  if (mcpDir.matched) {
    const parts = mcpDir.rawArg ? mcpDir.rawArg.split(/\s+/u) : []
    const toolName = parts[0] || 'omnimux_bot_list_directory'
    const argStr = mcpDir.rawArg.slice(toolName.length).trim()
    let toolArgs = {}
    if (argStr) {
      try {
        toolArgs = JSON.parse(argStr)
      } catch (err) {
        debugLog('failed to parse CALL_MCP args', err)
      }
    }
    let callRes
    if (sess.stdioServer) {
      callRes = await callStdioMcp(sess.stdioServer, toolName, toolArgs)
    } else if (sess.httpServer) {
      await callHttpMcp(sess.httpServer, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake-acp', version: '1.0' } }, mcpSeq++)
      callRes = await callHttpMcp(sess.httpServer, 'tools/call', { name: toolName, arguments: toolArgs }, mcpSeq++)
    } else {
      sendUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'NO_MCP_SERVER' } })
      sendReply(id, { stopReason: 'end_turn' })
      return
    }
    const callText = callRes?.result?.content?.map(c => c.text).join('\n') ?? ''
    sendUpdate({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: `ACP_MCP_OK(${sess.stdioServer ? 'stdio' : 'http'},${toolName}):${callText}` },
    })
    sendReply(id, { stopReason: 'end_turn' })
    return
  }

  sendUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking via ACP.' } })
  sendUpdate({
    sessionUpdate: 'usage_update',
    _meta: { 'cognition.ai/subagent_context': true },
    usedTokens: 99_999,
    contextSize: 99_999,
  })
  sendUpdate({ sessionUpdate: 'usage_update', usedTokens: 42, contextSize: 128_000 })
  sendUpdate({
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `Fake ACP (${sess.modelId}): ${text.replace(/\s+/gu, ' ').trim()}` },
  })
  sendReply(id, { stopReason: 'end_turn' })
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg
  if (method === 'initialize') {
    sendReply(id, {
      protocolVersion: 1,
      agentCapabilities: {
        mcpCapabilities: { http: supportsHttpMcp },
        session: { close: {} },
        promptCapabilities: { image: true },
      },
    })
    return
  }
  if (method === 'session/new' || method === 'session/load') {
    if (method === 'session/load' && (!params.sessionId || String(params.sessionId).startsWith('missing-'))) {
      sendError(id, -32000, `session not found: ${params.sessionId}`)
      return
    }
    const sid = method === 'session/load' ? params.sessionId : `acp-sess-${sessSeq++}`
    const httpServer = (params.mcpServers ?? []).find(s => s.type === 'http')
    const stdioServer = (params.mcpServers ?? []).find(s => s.type === 'stdio' || (typeof s.command === 'string' && s.command.length > 0))
    const modeId = params.cwd && existsSync(join(params.cwd, '.fake-ro')) ? 'read-only' : 'code'
    sessions.set(sid, {
      id: sid,
      cwd: params.cwd,
      modeId,
      modelId: 'acp-fast',
      httpServer,
      stdioServer,
    })
    const cfg = buildSessionConfigOptions(modeId, 'acp-fast')
    sendReply(id, {
      sessionId: sid,
      configOptions: cfg,
      modes: { currentModeId: modeId, availableModes: [{ id: 'code', name: 'Workspace write' }, ...(supportsStrictMode ? [{ id: 'read-only', name: 'Read only' }] : [])] },
    })
    notify('session/update', {
      sessionId: sid,
      update: {
        sessionUpdate: 'available_commands_update',
        availableCommands: [{ name: 'compact' }],
      },
    })
    return
  }
  if (method === 'session/set_config_option') {
    const sess = sessions.get(params.sessionId)
    if (sess) {
      if (params.configId === 'mode') sess.modeId = params.value
      if (params.configId === 'model') sess.modelId = params.value
    }
    sendReply(id, { ok: true })
    return
  }
  if (method === 'session/set_mode') {
    const sess = sessions.get(params.sessionId)
    if (sess) sess.modeId = params.modeId
    sendReply(id, { ok: true })
    return
  }
  if (method === 'session/set_model') {
    const sess = sessions.get(params.sessionId)
    if (sess) sess.modelId = params.modelId
    sendReply(id, { ok: true })
    return
  }
  if (method === 'session/prompt') {
    await handlePrompt(id, params)
    return
  }
  if (method === 'session/cancel' || method === 'session/close') {
    if (method === 'session/close') sessions.delete(params.sessionId)
    sendReply(id, { ok: true })
    return
  }
  sendError(id, -32601, `Unknown method ${method}`)
}

let buf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buf += chunk
  let nl
  while ((nl = buf.indexOf('\n')) !== -1) {
    const line = buf.slice(0, nl).trim()
    buf = buf.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch (err) {
      debugLog('invalid json rpc', err)
      continue
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const resolver = pendingHostReqs.get(msg.id)
      if (resolver) {
        pendingHostReqs.delete(msg.id)
        resolver(msg.result)
      }
      continue
    }
    if (msg.method) {
      void handleRequest(msg)
    }
  }
})
