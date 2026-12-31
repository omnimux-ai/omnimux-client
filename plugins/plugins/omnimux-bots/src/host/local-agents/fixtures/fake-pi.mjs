#!/usr/bin/env node
/**
 * Zero-credential Fake Pi CLI (`pi --mode rpc`) fixture for integration testing.
 */
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('--version')) {
  process.stdout.write('1.5.2-fake-pi\n')
  process.exit(0)
}

function getFlag(name) {
  const idx = rawArgs.indexOf(name)
  return idx !== -1 && idx + 1 < rawArgs.length ? rawArgs[idx + 1] : undefined
}

const hasNoSession = rawArgs.includes('--no-session')
const hasNoMcp = rawArgs.includes('--no-mcp')
const sessionArg = getFlag('--session')
const toolsArg = getFlag('--tools')
const promptFile = getFlag('--append-system-prompt')
const extFile = getFlag('--extension')
let activeModel = getFlag('--model') || 'anthropic/claude-sonnet-4'
let activeEffort = 'medium'
const sysText = promptFile ? readFileSync(promptFile, 'utf8') : ''

const mcpServers = new Map()
let leakedMcpEnv = Boolean(process.env.OMB_PI_MCP_SERVERS)

async function loadExtension() {
  if (!extFile) return
  try {
    const mod = await import(pathToFileURL(extFile).href)
    if (typeof mod?.default === 'function') {
      mod.default({
        registerMcpServer(name, cfg) {
          mcpServers.set(name, cfg)
        },
      })
    }
  } catch (err) {
    process.stderr.write(`[fake-pi] extension error: ${err?.message ?? err}\n`)
  }
  leakedMcpEnv = Boolean(process.env.OMB_PI_MCP_SERVERS)
}

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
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
      } catch { /* ignore */ }
    }
  }
  return null
}

async function callMcp(name, argsObj) {
  const cfg = mcpServers.get('omnimux_bots')
  if (!cfg?.url) return { error: 'no-mcp' }
  const resp = await fetch(cfg.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(cfg.headers ?? {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: argsObj } }),
  })
  const ctype = resp.headers.get('content-type') ?? ''
  return ctype.includes('text/event-stream') ? readSseFirstJsonResult(resp) : resp.json()
}

let sessionSeq = 1
const currentSessionFile = hasNoSession ? undefined : (sessionArg || `pi-session-${sessionSeq++}.jsonl`)

let ready = loadExtension()
let lineBuf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  lineBuf += chunk
  let idx
  while ((idx = lineBuf.indexOf('\n')) !== -1) {
    const line = lineBuf.slice(0, idx).trim()
    lineBuf = lineBuf.slice(idx + 1)
    if (!line) continue
    void ready.then(() => handleLine(line))
  }
})
process.stdin.on('end', () => process.exit(0))

let aborting = false
const cmdLog = []

async function handleLine(line) {
  let msg
  try { msg = JSON.parse(line) } catch {
    emit({ type: 'response', command: 'parse', success: false, error: 'bad json' })
    return
  }
  const id = msg.id
  const cmd = msg.type

  if (cmd === 'get_available_models') {
    emit({
      id,
      type: 'response',
      command: cmd,
      success: true,
      data: {
        models: [
          { id: 'claude-sonnet-4', name: 'Claude Sonnet 4', provider: 'anthropic', reasoning: true, contextWindow: 200000 },
          { id: 'gpt-5-mini', name: 'GPT-5 Mini', provider: 'openai', reasoning: false, contextWindow: 128000 },
        ],
      },
    })
    return
  }

  if (cmd === 'get_state') {
    if (sessionArg === 'missing-sess.jsonl') {
      process.stderr.write('Session not found: missing-sess.jsonl\n')
      emit({ id, type: 'response', command: cmd, success: false, error: 'session not found' })
      return
    }
    emit({
      id,
      type: 'response',
      command: cmd,
      success: true,
      data: {
        sessionId: currentSessionFile ?? 'ephemeral',
        ...(currentSessionFile ? { sessionFile: currentSessionFile } : {}),
        thinkingLevel: activeEffort,
      },
    })
    return
  }

  if (cmd === 'set_model') {
    activeModel = `${msg.provider}/${msg.modelId}`
    emit({ id, type: 'response', command: cmd, success: true, data: { provider: msg.provider, id: msg.modelId } })
    return
  }

  if (cmd === 'set_thinking_level') {
    activeEffort = msg.level
    emit({ id, type: 'response', command: cmd, success: true })
    return
  }

  if (cmd === 'clear_queue') {
    cmdLog.push('clear_queue')
    emit({ id, type: 'response', command: cmd, success: true, data: { steering: [], followUp: [] } })
    return
  }

  if (cmd === 'abort') {
    cmdLog.push('abort')
    aborting = true
    emit({ id, type: 'response', command: cmd, success: true })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: 'STALE_PI_DELTA' } })
    emit({ type: 'agent_settled', aborted: true })
    return
  }

  if (cmd === 'compact') {
    emit({ type: 'compaction_end', reason: 'manual', aborted: false, willRetry: false, result: { tokensBefore: 500, estimatedTokensAfter: 120 } })
    emit({ id, type: 'response', command: cmd, success: true, data: { summary: 'ok' } })
    return
  }

  if (cmd === 'prompt') {
    const text = String(msg.message ?? '')
    if (text.includes('[HANDLED]')) {
      emit({ id, type: 'response', command: cmd, success: true, data: { disposition: 'handled' } })
      return
    }
    if (text.includes('[REJECT_PROMPT]')) {
      emit({ id, type: 'response', command: cmd, success: false, error: 'prompt rejected' })
      return
    }
    if (text.includes('[EXIT_CRASH]')) {
      emit({ id, type: 'response', command: cmd, success: true, data: { disposition: 'started' } })
      process.stderr.write('fatal pi crash\n')
      process.exit(2)
    }
    emit({ id, type: 'response', command: cmd, success: true, data: { disposition: 'started' } })
    aborting = false

    emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
    if (text.includes('[SLOW_ABORT]')) {
      setTimeout(() => {
        if (!aborting) emit({ type: 'agent_settled', aborted: false })
      }, 2000)
      return
    }
    if (text.includes('[ENV_CHECK]')) {
      const payload = JSON.stringify({
        leakedMcpEnv,
        hasMcpServer: mcpServers.has('omnimux_bots'),
        toolsArg: toolsArg ?? null,
        hasNoMcp,
        hasNoSession,
        model: activeModel,
        effort: activeEffort,
        sysHasMarker: sysText.includes('PI_SYS_MARKER'),
        cmdLog: [...cmdLog],
      })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: `ENV:${payload}` } })
      emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `ENV:${payload}` }], usage: { input: 20, output: 10 } } })
      emit({ type: 'agent_settled', aborted: false })
      return
    }
    if (text.includes('[CALL_MCP')) {
      const m = /\[CALL_MCP\s+(\S+)\s+(\{[^\]]*\})\]/u.exec(text)
      const toolName = m?.[1] ?? 'omnimux_bot_list_directory'
      const argsObj = m?.[2] ? JSON.parse(m[2]) : {}
      emit({ type: 'tool_execution_start', toolCallId: 'pi-tc-1', toolName, args: argsObj })
      const rpcRes = await callMcp(toolName, argsObj)
      const out = rpcRes?.result?.content?.[0]?.text ?? JSON.stringify(rpcRes?.error ?? rpcRes)
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: `PI_MCP:${out}` } })
      emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `PI_MCP:${out}` }], usage: { input: 12, output: 8 } } })
      emit({ type: 'agent_settled', aborted: false })
      return
    }
    emit({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta: 'pi-thought' } })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 1, delta: `PI_ECHO:${text}` } })
    emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: `PI_ECHO:${text}` }], usage: { input: 15, output: 9, cacheRead: 3 } } })
    emit({ type: 'agent_settled', aborted: false })
  }
}
