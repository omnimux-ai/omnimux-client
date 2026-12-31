#!/usr/bin/env node
/**
 * Zero-credential Fake Muse CLI (`muse serve` MSP JSON-RPC 2.0) fixture.
 */
import { existsSync, writeFileSync } from 'node:fs'

const rawArgs = process.argv.slice(2)
if (rawArgs.includes('--version')) {
  process.stdout.write('1.4.30-fake-muse\n')
  process.exit(0)
}

function writeRpc(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function reply(id, result) {
  writeRpc({ jsonrpc: '2.0', id, result })
}

function replyError(id, code, message, data) {
  writeRpc({ jsonrpc: '2.0', id, error: { code, message, ...(data !== undefined ? { data } : {}) } })
}

function notify(method, params) {
  writeRpc({ jsonrpc: '2.0', method, params })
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

async function callMcp(mcpCfg, name, argsObj) {
  if (!mcpCfg?.url) return { error: 'no-mcp' }
  const resp = await fetch(mcpCfg.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(mcpCfg.headers ?? {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: argsObj } }),
  })
  const ctype = resp.headers.get('content-type') ?? ''
  return ctype.includes('text/event-stream') ? readSseFirstJsonResult(resp) : resp.json()
}

const sessions = new Map()
let sessSeq = 1
let turnSeq = 1
let staleRetrySent = false
let approvalAttemptCount = 0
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
  const { id, method, params = {} } = msg
  if (!method || id === undefined) return

  if (method === 'initialize') {
    const granted = process.env.FAKE_MUSE_NO_SESSION_MCP === '1'
      ? ['sessionRename']
      : ['sessionMcp', 'sessionRename']
    reply(id, { serverInfo: { name: 'fake-muse', version: '1.4.30' }, grantedCapabilities: granted, experimentalApi: true })
    return
  }

  if (method === 'model/list') {
    reply(id, {
      models: [
        {
          modelId: 'muse-pro',
          displayLabel: 'Muse Pro',
          description: 'Primary Muse model',
          contextLimit: 256000,
          isDefault: true,
          defaultReasoningEffort: 'high',
          variants: ['low', 'medium', 'high'],
          reasoningEffortVariants: [{ effort: 'high', description: 'Deep reasoning' }],
        },
        {
          modelId: 'muse-contributor-beta',
          displayLabel: 'Muse Contributor',
          profileId: 'contributor',
          contextLimit: 128000,
        },
      ],
    })
    return
  }

  if (method === 'session/start') {
    const failOnceFile = process.env.FAKE_MUSE_FAIL_OPEN_FILE
    if (failOnceFile && !existsSync(failOnceFile)) {
      writeFileSync(failOnceFile, 'failed')
      replyError(id, -32000, 'temporary muse session start failure')
      return
    }
    const sid = `muse-sess-${sessSeq++}`
    const st = {
      id: sid,
      approvalMode: params.approvalMode,
      config: params.config ?? {},
      model: 'muse-pro',
      effort: '',
      pendingApproval: null,
      forceCancelFallback: false,
    }
    sessions.set(sid, st)
    reply(id, { session: { sessionId: sid }, viewCursor: 'v1' })
    return
  }

  if (method === 'session/resume') {
    if (params.sessionId === 'missing-sess') {
      replyError(id, -32004, 'Session not found')
      return
    }
    const sid = params.sessionId
    const st = sessions.get(sid) ?? { id: sid, config: params.config ?? {}, model: 'muse-pro', effort: '', pendingApproval: null, forceCancelFallback: false }
    if (params.config) st.config = params.config
    sessions.set(sid, st)
    reply(id, { session: { sessionId: sid }, viewCursor: 'v2' })
    return
  }

  if (method === 'session/setModel') {
    const st = sessions.get(params.sessionId)
    if (st) st.model = params.model?.modelId ?? st.model
    reply(id, { ok: true })
    return
  }

  if (method === 'session/setReasoningEffort') {
    const st = sessions.get(params.sessionId)
    if (st) st.effort = params.reasoningEffort ?? st.effort
    reply(id, { ok: true })
    return
  }

  if (method === 'session/compact') {
    reply(id, { ok: true })
    return
  }

  if (method === 'userInput/cancel') {
    const st = sessions.get(params.sessionId)
    if (st) st.userInputCancelled = params.userInputId
    reply(id, { ok: true })
    return
  }

  if (method === 'approval/decide') {
    const st = sessions.get(params.sessionId)
    approvalAttemptCount += 1
    process.stderr.write(`MUSE_APPROVAL_ATTEMPT:${approvalAttemptCount}\n`)
    if (process.env.FAKE_MUSE_STALE_APPROVAL_ALWAYS === '1') {
      replyError(id, -32010, 'approval requirement stale', { currentRequirementId: { sourceIndex: approvalAttemptCount + 1 } })
      return
    }
    if (process.env.FAKE_MUSE_STALE_APPROVAL_ONCE === '1' && !staleRetrySent) {
      staleRetrySent = true
      replyError(id, -32010, 'approval requirement stale', { currentRequirementId: { sourceIndex: 2 } })
      return
    }
    reply(id, { ok: true })
    if (st?.pendingApproval) {
      const { turnId, reqIdx } = st.pendingApproval
      st.pendingApproval = null
      const finalReqIdx = params.requirementId?.sourceIndex ?? reqIdx
      notify('item/completed', { sessionId: st.id, item: { itemId: `m-perm-${turnId}`, kind: 'agentMessage', text: `MUSE_PERM:${params.choiceId}@${finalReqIdx}` } })
      notify('turn/completed', { sessionId: st.id, turnId, terminal: 'completed' })
    }
    return
  }

  if (method === 'turn/interrupt') {
    const st = sessions.get(params.sessionId)
    if (st?.forceCancelFallback) {
      replyError(id, -32601, 'turn/interrupt not supported')
      return
    }
    reply(id, { ok: true })
    notify('turn/completed', { sessionId: params.sessionId, turnId: params.turnId, terminal: 'cancelled' })
    return
  }

  if (method === 'turn/cancel') {
    reply(id, { ok: true })
    notify('item/delta', { sessionId: params.sessionId, itemId: `stale-${params.turnId}`, field: 'text', delta: 'STALE_MUSE_DELTA' })
    notify('turn/completed', { sessionId: params.sessionId, turnId: params.turnId, terminal: 'cancelled' })
    return
  }

  if (method === 'turn/start') {
    const st = sessions.get(params.sessionId)
    const tid = `muse-turn-${turnSeq++}`
    const text = (params.input ?? []).filter(p => p?.type === 'text').map(p => p.text).join('\n')
    if (text.includes('[EXIT_CRASH]')) {
      reply(id, { turnId: tid })
      process.stderr.write('fatal muse crash\n')
      process.exit(2)
    }
    reply(id, { turnId: tid })
    notify('turn/started', { sessionId: params.sessionId, turnId: tid })

    if (text.includes('[FORCE_CANCEL_FALLBACK]')) {
      if (st) st.forceCancelFallback = true
      return
    }

    if (text.includes('[USER_INPUT_TEST]')) {
      notify('userInput/requested', { sessionId: params.sessionId, userInputId: 'ui-1', questions: [] })
      setTimeout(() => {
        notify('item/completed', { sessionId: params.sessionId, item: { itemId: `m-ui-${tid}`, kind: 'agentMessage', text: `MUSE_UI_CANCELLED:${st?.userInputCancelled ?? 'none'}` } })
        notify('turn/completed', { sessionId: params.sessionId, turnId: tid, terminal: 'completed' })
      }, 40)
      return
    }

    if (text.includes('[NEED_PERMISSION')) {
      if (st) st.pendingApproval = { turnId: tid, reqIdx: 1 }
      notify('approval/requested', {
        sessionId: params.sessionId,
        approvalId: 'ap-1',
        title: 'Run shell command',
        currentRequirementId: { sourceIndex: 1 },
        availableChoices: [
          { choiceId: 'allow_once', label: 'Allow once', kind: 'allow_once' },
          { choiceId: 'deny', label: 'Deny', kind: 'reject_once' },
        ],
      })
      return
    }

    if (text.includes('[CALL_MCP')) {
      const m = /\[CALL_MCP\s+(\S+)\s+(\{[^\]]*\})\]/u.exec(text)
      const toolName = m?.[1] ?? 'omnimux_bot_list_directory'
      const argsObj = m?.[2] ? JSON.parse(m[2]) : {}
      const mcpCfg = st?.config?.mcpServers?.omnimux_bots
      const rpcRes = await callMcp(mcpCfg, toolName, argsObj)
      const out = rpcRes?.result?.content?.[0]?.text ?? JSON.stringify(rpcRes?.error ?? rpcRes)
      notify('item/delta', { sessionId: params.sessionId, itemId: `m-${tid}`, field: 'text', delta: `MUSE_MCP:${out}` })
      notify('item/completed', { sessionId: params.sessionId, item: { itemId: `m-${tid}`, kind: 'agentMessage', text: `MUSE_MCP:${out}` } })
      notify('turn/completed', { sessionId: params.sessionId, turnId: tid, terminal: 'completed' })
      return
    }

    const meta = {
      model: st?.model,
      effort: params.reasoningEffort || st?.effort,
      approvalMode: st?.approvalMode,
      hasDevPrompt: Boolean(st?.config?.developerPrompt?.includes('MUSE_SYS_MARKER')),
      hasMcp: Boolean(st?.config?.mcpServers?.omnimux_bots),
    }
    const outText = text.includes('[META_CHECK]') ? `MUSE_META:${JSON.stringify(meta)}` : `MUSE_ECHO:${text}`
    notify('item/delta', { sessionId: params.sessionId, itemId: `r-${tid}`, field: 'summary', delta: 'muse-thought' })
    notify('item/completed', { sessionId: params.sessionId, item: { itemId: `r-${tid}`, kind: 'reasoning', summary: ['muse-thought'] } })
    notify('item/delta', { sessionId: params.sessionId, itemId: `m-${tid}`, field: 'text', delta: outText })
    // Deliberately repeat full text in item/completed to verify MuseEngine suppresses duplicates
    notify('item/completed', { sessionId: params.sessionId, item: { itemId: `m-${tid}`, kind: 'agentMessage', text: outText } })
    notify('session/contextUsage', { sessionId: params.sessionId, usedTokens: 4200, windowTokens: 256000 })
    notify('turn/completed', { sessionId: params.sessionId, turnId: tid, terminal: 'completed' })
  }
}
