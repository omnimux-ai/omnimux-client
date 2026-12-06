#!/usr/bin/env node
/**
 * Zero-credential Fake Codex CLI (`app-server --listen stdio://`) fixture.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function debugLog(msg, err) {
  if (process.env.FAKE_CLI_DEBUG) {
    process.stderr.write(`[fake-codex] ${msg}: ${err?.message ?? err}\n`)
  }
}

function readAuthSignedIn() {
  const cfgDir = process.env.CODEX_HOME || (process.env.HOME ? join(process.env.HOME, '.codex') : '')
  if (cfgDir) {
    const marker = join(cfgDir, '.fake-auth.json')
    if (existsSync(marker)) {
      try {
        const parsed = JSON.parse(readFileSync(marker, 'utf8'))
        if (typeof parsed?.loggedIn === 'boolean') return parsed.loggedIn
      } catch (err) {
        debugLog('failed to parse codex auth marker', err)
      }
    }
  }
  if (process.env.FAKE_CODEX_SIGNED_IN === '0') return false
  return true
}

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('--version')) {
  process.stdout.write('0.9.0-fake-codex\n')
  process.exit(0)
}
if (rawArgs[0] === 'login' && rawArgs[1] === 'status') {
  const ok = readAuthSignedIn()
  process.stdout.write(ok ? 'Logged in using ChatGPT\n' : 'Not logged in\n')
  process.exit(ok ? 0 : 1)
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
  const id = `cx-host-${hostReqSeq++}`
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
        debugLog('non-json sse chunk', err)
      }
    }
  }
  return null
}

async function callLoopbackMcp(mcpCreds, method, params, reqId) {
  const headers = {
    'content-type': 'application/json',
    ...mcpCreds.headers,
  }
  const resp = await fetch(mcpCreds.url, {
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

function parseDirectivePayload(text, tag) {
  const re = new RegExp(`\\[${tag}(?:\\s+([^\\]]+))?\\]`, 'u')
  const match = re.exec(text)
  return match ? { matched: true, rawArg: (match[1] ?? '').trim() } : { matched: false, rawArg: '' }
}

const threads = new Map()
let threadSeq = 1
let turnSeq = 1
let mcpSeq = 1

async function handleTurnStart(id, params) {
  const threadId = params.threadId
  const th = threads.get(threadId)
  if (!th) {
    sendError(id, -32000, 'Thread not found')
    return
  }
  const turnId = `cx-turn-${turnSeq++}`
  sendReply(id, { turn: { id: turnId } })
  notify('turn/started', { threadId, turn: { id: turnId } })

  const promptText = Array.isArray(params.input)
    ? params.input.filter(b => b?.type === 'text').map(b => b.text).join('\n')
    : String(params.input ?? '')

  const finishText = (text) => {
    const itemId = `msg-${Date.now()}`
    notify('item/completed', {
      threadId,
      turnId,
      item: { id: itemId, type: 'agentMessage', text },
    })
    notify('thread/tokenUsage/updated', {
      threadId,
      turnId,
      last: { inputTokens: 20, outputTokens: 10 },
      total: { inputTokens: 20, outputTokens: 10 },
      modelContextWindow: 192_000,
    })
    notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } })
  }

  if (promptText.includes('[CHECK_ENV]')) {
    const flags = {
      hasOmmx: Object.keys(process.env).some(k => k.startsWith('OMNIMUX_')),
      hasDsh: Object.keys(process.env).some(k => k.startsWith('DSH_')),
      hasOpenAiKey: 'OPENAI_API_KEY' in process.env,
      hasCodexCi: 'CODEX_CI' in process.env,
      hasCodexHome: Boolean(process.env.CODEX_HOME),
      codexHome: process.env.CODEX_HOME ?? null,
      profileCustomVar: process.env.FAKE_PROFILE_MARK ?? null,
    }
    finishText(`CODEX_ENV:${JSON.stringify(flags)}`)
    return
  }

  if (promptText.includes('[CHECK_HISTORY]')) {
    finishText(`CODEX_HISTORY:${JSON.stringify({ prompt: promptText, instructions: th.instructions ?? '', injected: th.injected })}`)
    return
  }

  if (promptText.includes('[QUOTA_AND_CTX_ERROR]')) {
    notify('turn/completed', {
      threadId,
      turn: {
        id: turnId,
        status: 'failed',
        error: { message: '429 quota exceeded and context_length_exceeded' },
      },
    })
    return
  }

  if (promptText.includes('[NEED_PERMISSION_NO_ALLOW_ONCE]')) {
    const decision = await requestHost('item/commandExecution/requestApproval', {
      threadId,
      itemId: 'cmd-1',
      command: ['rm', '-rf', 'tmp-test'],
      cwd: th.cwd,
      availableDecisions: ['decline'],
    })
    finishText(`CODEX_PERM_NO_ONCE:${decision?.decision ?? 'none'}`)
    return
  }

  const permDir = parseDirectivePayload(promptText, 'NEED_PERMISSION')
  if (permDir.matched) {
    const decision = await requestHost('item/commandExecution/requestApproval', {
      threadId,
      itemId: 'cmd-2',
      command: ['echo', permDir.rawArg || 'ok'],
      cwd: th.cwd,
      availableDecisions: ['accept', 'decline'],
    })
    finishText(`CODEX_PERM:${decision?.decision ?? 'none'}`)
    return
  }

  const mcpDir = parseDirectivePayload(promptText, 'CALL_MCP')
  if (mcpDir.matched) {
    if (!th.mcpCreds) {
      finishText('NO_MCP')
      return
    }
    const elicit = await requestHost('mcpServer/elicitation/request', {
      serverName: 'omnimux_bots',
      _meta: { codex_approval_kind: 'mcp_tool_call' },
    })
    if (elicit?.action !== 'accept') {
      finishText(`ELICIT_DENIED:${JSON.stringify(elicit)}`)
      return
    }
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
    await callLoopbackMcp(th.mcpCreds, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake-codex', version: '1.0' } }, mcpSeq++)
    const callRes = await callLoopbackMcp(th.mcpCreds, 'tools/call', { name: toolName, arguments: toolArgs }, mcpSeq++)
    const callText = callRes?.result?.content?.map(c => c.text).join('\n') ?? ''
    finishText(`CODEX_MCP_OK(${toolName}):${callText}`)
    return
  }

  finishText(`Fake Codex (${th.model || 'gpt-5-codex'}): ${promptText.replace(/\s+/gu, ' ').trim()}`)
}

async function handleRequest(msg) {
  const { id, method, params = {} } = msg
  if (method === 'initialize') {
    sendReply(id, { capabilities: {} })
    return
  }
  if (method === 'model/list') {
    sendReply(id, {
      data: [
        {
          id: 'gpt-5-codex',
          displayName: 'GPT-5 Codex Fake',
          contextWindow: 192_000,
          supportedReasoningEfforts: [
            { reasoningEffort: 'low' },
            { reasoningEffort: 'high' },
          ],
          defaultReasoningEffort: 'high',
        },
        {
          id: 'gpt-5-mini',
          displayName: 'GPT-5 Mini Fake',
          contextWindow: 128_000,
        },
      ],
    })
    return
  }
  if (method === 'thread/start') {
    const tid = `cx-thread-${process.pid}-${threadSeq++}`
    const srv = params.config?.mcp_servers?.omnimux_bots
    const mcpCreds = srv?.url ? { url: srv.url, headers: srv.http_headers ?? {} } : null
    threads.set(tid, {
      id: tid,
      cwd: params.cwd,
      model: params.model,
      sandbox: params.sandbox,
      instructions: params.developerInstructions ?? '',
      injected: [],
      mcpCreds,
    })
    sendReply(id, { thread: { id: tid } })
    return
  }
  if (method === 'thread/resume') {
    const tid = params.threadId
    if (!tid || String(tid).startsWith('missing-')) {
      sendError(id, -32000, `thread not found: ${tid}`)
      return
    }
    const srv = params.config?.mcp_servers?.omnimux_bots
    const mcpCreds = srv?.url ? { url: srv.url, headers: srv.http_headers ?? {} } : null
    threads.set(tid, {
      id: tid,
      cwd: params.cwd,
      model: params.model,
      sandbox: params.sandbox,
      instructions: '',
      injected: [],
      mcpCreds,
    })
    sendReply(id, { thread: { id: tid } })
    return
  }
  if (method === 'thread/inject_items') {
    const th = threads.get(params.threadId)
    if (th && Array.isArray(params.items)) {
      th.injected.push(...params.items.map(it => it.text))
    }
    sendReply(id, { ok: true })
    return
  }
  if (method === 'thread/compact/start') {
    const tid = params.threadId
    const turnId = `cx-compact-${turnSeq++}`
    sendReply(id, { ok: true })
    notify('item/completed', { threadId: tid, turnId, item: { id: 'cmp-1', type: 'contextCompaction' } })
    notify('turn/completed', { threadId: tid, turn: { id: turnId, status: 'completed' } })
    return
  }
  if (method === 'turn/start') {
    await handleTurnStart(id, params)
    return
  }
  if (method === 'turn/interrupt') {
    sendReply(id, { ok: true })
    notify('turn/completed', { threadId: params.threadId, turn: { id: params.turnId, status: 'interrupted' } })
    return
  }
  sendError(id, -32601, `Method not found: ${method}`)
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
      debugLog('invalid rpc json', err)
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
