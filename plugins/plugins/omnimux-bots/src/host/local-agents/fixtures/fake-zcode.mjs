#!/usr/bin/env node
/**
 * Zero-credential Fake ZCode CLI (`zcode app-server --stdio`) fixture.
 */
import { existsSync, writeFileSync } from 'node:fs'

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('--version')) {
  process.stdout.write('4.2.1-fake-zcode\n')
  process.exit(0)
}

function writeRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function reply(id, result) {
  writeRpc({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message) {
  writeRpc({ jsonrpc: '2.0', id, error: { code, message } })
}

function notify(method, params) {
  writeRpc({ jsonrpc: '2.0', method, params })
}

let reqSeq = 1
const pendingHostReqs = new Map()
function requestHost(method, params, explicitId) {
  const id = explicitId ?? `zc-host-${reqSeq++}`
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
      } catch { /* ignore */ }
    }
  }
  return null
}

async function callMcp(mcpServer, name, argsObj) {
  if (!mcpServer?.url) return { error: 'no-mcp' }
  const headers = { 'content-type': 'application/json' }
  for (const pair of mcpServer.headers ?? []) {
    if (pair?.name && pair?.value) headers[pair.name] = pair.value
  }
  const resp = await fetch(mcpServer.url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: argsObj } }),
  })
  const ctype = resp.headers.get('content-type') ?? ''
  return ctype.includes('text/event-stream') ? readSseFirstJsonResult(resp) : resp.json()
}

const sessions = new Map()
let sessSeq = 1
let turnSeq = 1
let lineBuf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  lineBuf += chunk
  let idx
  while ((idx = lineBuf.indexOf('\n')) !== -1) {
    const line = lineBuf.slice(0, idx).trim()
    lineBuf = lineBuf.slice(idx + 1)
    if (!line) continue
    void handleLine(line)
  }
})
process.stdin.on('end', () => process.exit(0))

async function handleLine(line) {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) {
    const resolver = pendingHostReqs.get(msg.id)
    if (resolver) {
      pendingHostReqs.delete(msg.id)
      resolver(msg.result ?? msg.error)
    }
    return
  }

  const { id, method, params = {} } = msg
  if (!method || id === undefined) return

  if (method === 'session/create') {
    const failOnceFile = process.env.FAKE_ZCODE_FAIL_OPEN_FILE
    if (failOnceFile && !existsSync(failOnceFile)) {
      writeFileSync(failOnceFile, 'failed')
      replyError(id, -32000, 'temporary zcode session create failure')
      return
    }
    if (process.env.FAKE_ZCODE_REQUIRE_REASONING === '1' && params.model && !params.thoughtLevel) {
      replyError(id, -32602, 'reasoning level is required for selected model')
      return
    }
    const sid = `zc-sess-${sessSeq++}`
    const st = {
      id: sid,
      mode: 'edit',
      mcpServers: params.mcpServers ?? [],
      model: params.model ?? null,
      effort: params.thoughtLevel ?? null,
    }
    sessions.set(sid, st)
    reply(id, {
      session: { id: sid },
      settings: {
        model: {
          current: { providerId: 'zai', modelId: 'glm-5' },
          available: [
            {
              ref: { providerId: 'zai', modelId: 'glm-5' },
              name: 'GLM-5',
              providerName: 'Z.ai',
              optionSpecs: { reasoningLevel: { available: ['low', 'medium', 'high'], defaultLevel: 'medium' } },
            },
            {
              ref: { providerId: 'zai', modelId: 'glm-5-flash' },
              name: 'GLM-5 Flash',
              providerName: 'Z.ai',
            },
          ],
        },
        thoughtLevel: { available: ['low', 'medium', 'high'], defaultLevel: 'medium' },
      },
    })
    if (process.env.FAKE_ZCODE_PROBE_AUDIT === '1') {
      process.stderr.write(`PROBE_AUDIT:${JSON.stringify({
        storageDir: process.env.ZCODE_STORAGE_DIR ?? null,
        dbPath: process.env.ZCODE_SESSION_DB_PATH ?? null,
        unsafeLeaked: Boolean(process.env.ZCODE_UNSAFE_DESKTOP_TOKEN),
      })}\n`)
    }
    return
  }

  if (method === 'session/resume') {
    if (params.sessionId === 'missing-sess') {
      replyError(id, -32004, 'Session not found')
      return
    }
    const sid = params.sessionId
    const st = sessions.get(sid) ?? { id: sid, mode: 'edit', mcpServers: params.mcpServers ?? [] }
    if (params.mcpServers) st.mcpServers = params.mcpServers
    sessions.set(sid, st)
    reply(id, { session: { id: sid } })
    return
  }

  if (method === 'session/setMode') {
    const st = sessions.get(params.sessionId)
    if (st) st.mode = params.mode
    reply(id, { snapshot: { settings: { permission: { mode: params.mode } } } })
    return
  }

  if (method === 'session/compact') {
    reply(id, { ok: true })
    return
  }

  if (method === 'session/stop') {
    reply(id, { ok: true })
    return
  }

  if (method === 'session/close') {
    sessions.delete(params.sessionId)
    reply(id, { ok: true })
    return
  }

  if (method === 'v4/command') {
    const sid = params.sessionId
    const st = sessions.get(sid)
    if (params.type === 'stop') {
      reply(id, { ok: true })
      notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: 'STALE_ZC_DELTA' } } })
      notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { resultType: 'cancelled' } } })
      return
    }
    if (params.type !== 'sendText') {
      reply(id, { ok: true })
      return
    }
    const text = String(params.payload?.text ?? '')
    const tid = `zc-turn-${turnSeq++}`
    if (text.includes('[EXIT_CRASH]')) {
      reply(id, { ok: true })
      process.stderr.write('fatal zcode crash\n')
      process.exit(2)
    }
    reply(id, { ok: true, turnId: tid })
    notify('session/event', { sessionId: sid, event: { type: 'turn.started', payload: { turnId: tid } } })

    if (text.includes('[WAIT_STOP]')) {
      return
    }

    if (text.includes('[ENV_CHECK]')) {
      const payload = JSON.stringify({
        unsafeLeaked: Boolean(process.env.ZCODE_UNSAFE_DESKTOP_TOKEN),
        safeKept: process.env.ZCODE_BASE_URL ?? null,
        mode: params.payload?.mode ?? st?.mode,
        planEnabled: Boolean(params.payload?.planEnabled),
        model: params.payload?.model ?? null,
        effort: params.payload?.thoughtLevel ?? null,
        hasMcp: Boolean(st?.mcpServers?.[0]?.url),
        storageDir: process.env.ZCODE_STORAGE_DIR ?? null,
      })
      notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: `ZC_ENV:${payload}` } } })
      notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { turnId: tid, resultType: 'success' } } })
      return
    }

    if (text.includes('[NEED_PERMISSION_LATE_DUP')) {
      const r1 = await requestHost('interaction/requestPermission', {
        sessionId: sid,
        requestId: 'zc-late-dup-req-1',
        title: 'Modify file',
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once', response: { decision: 'allow', scope: 'once' } },
          { id: 'deny', label: 'Deny', kind: 'reject_once', response: { decision: 'deny', reason: 'user-denied' } },
        ],
      }, 'zc-late-frame-1')
      const r2 = await requestHost('interaction/requestPermission', {
        sessionId: sid,
        requestId: 'zc-late-dup-req-1',
        title: 'Modify file',
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once', response: { decision: 'allow', scope: 'once' } },
          { id: 'deny', label: 'Deny', kind: 'reject_once', response: { decision: 'deny', reason: 'user-denied' } },
        ],
      }, 'zc-late-frame-2')
      notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: `ZC_LATE_PERM:${r1?.decision}/${r2?.decision}` } } })
      notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { turnId: tid, resultType: 'success' } } })
      return
    }

    if (text.includes('[NEED_PERMISSION')) {
      const p1 = requestHost('interaction/requestPermission', {
        sessionId: sid,
        requestId: 'zc-dup-req-1',
        title: 'Modify file',
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once', response: { decision: 'allow', scope: 'once' } },
          { id: 'deny', label: 'Deny', kind: 'reject_once', response: { decision: 'deny', reason: 'user-denied' } },
        ],
      }, 'zc-frame-1')
      const p2 = requestHost('interaction/requestPermission', {
        sessionId: sid,
        requestId: 'zc-dup-req-1',
        title: 'Modify file',
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once', response: { decision: 'allow', scope: 'once' } },
          { id: 'deny', label: 'Deny', kind: 'reject_once', response: { decision: 'deny', reason: 'user-denied' } },
        ],
      }, 'zc-frame-2')
      const [r1, r2] = await Promise.all([p1, p2])
      notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: `ZC_PERM:${r1?.decision}/${r2?.decision}` } } })
      notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { turnId: tid, resultType: 'success' } } })
      return
    }

    if (text.includes('[CALL_MCP')) {
      const m = /\[CALL_MCP\s+(\S+)\s+(\{[^\]]*\})\]/u.exec(text)
      const toolName = m?.[1] ?? 'omnimux_bot_list_directory'
      const argsObj = m?.[2] ? JSON.parse(m[2]) : {}
      const rpcRes = await callMcp(st?.mcpServers?.[0], toolName, argsObj)
      const out = rpcRes?.result?.content?.[0]?.text ?? JSON.stringify(rpcRes?.error ?? rpcRes)
      notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: `ZC_MCP:${out}` } } })
      notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { turnId: tid, resultType: 'success' } } })
      return
    }

    notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'reasoning_delta', delta: 'zc-thought' } } })
    notify('session/event', { sessionId: sid, event: { type: 'model.streaming', payload: { kind: 'text_delta', delta: `ZC_ECHO:${text}` } } })
    notify('session/stateUpdated', { sessionId: sid, snapshot: { runtime: { contextUsage: { used: 3100, size: 128000 } } } })
    notify('session/event', { sessionId: sid, event: { type: 'turn.completed', payload: { turnId: tid, resultType: 'success' } } })
  }
}
