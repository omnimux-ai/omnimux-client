#!/usr/bin/env node
/**
 * Zero-credential Fake Claude CLI fixture for unit and Desktop E2E tests.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

function debugLog(msg, err) {
  if (process.env.FAKE_CLI_DEBUG) {
    process.stderr.write(`[fake-claude] ${msg}: ${err?.message ?? err}\n`)
  }
}

function readAuthSignedIn() {
  const cfgDir = process.env.CLAUDE_CONFIG_DIR || (process.env.HOME ? join(process.env.HOME, '.claude') : '')
  if (cfgDir) {
    const marker = join(cfgDir, '.fake-auth.json')
    if (existsSync(marker)) {
      try {
        const parsed = JSON.parse(readFileSync(marker, 'utf8'))
        if (typeof parsed?.loggedIn === 'boolean') return parsed.loggedIn
      } catch (err) {
        debugLog('failed to parse auth marker', err)
      }
    }
  }
  if (process.env.FAKE_CLAUDE_SIGNED_IN === '0') return false
  return true
}

function parseArgs(argv) {
  const out = { raw: argv }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--version') out.version = true
    else if (a === '--model' && i + 1 < argv.length) out.model = argv[++i]
    else if (a === '--resume' && i + 1 < argv.length) out.resume = argv[++i]
    else if (a === '--mcp-config' && i + 1 < argv.length) out.mcpConfig = argv[++i]
    else if (a === '--permission-mode' && i + 1 < argv.length) out.permissionMode = argv[++i]
    else if (a === '--append-system-prompt' && i + 1 < argv.length) out.system = argv[++i]
    else if (a === '--append-system-prompt-file' && i + 1 < argv.length) {
      try {
        out.system = readFileSync(argv[++i], 'utf8')
      } catch (err) {
        debugLog('failed to read system prompt file', err)
      }
    }
  }
  return out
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
      const raw = dataLines.join('\n')
      try {
        const msg = JSON.parse(raw)
        if (msg?.id !== undefined) return msg
      } catch (err) {
        debugLog('non-json sse line', err)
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

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`)
}

function extractTextFromPromptContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(b => b?.type === 'text').map(b => b.text).join('\n')
}

function parseDirectivePayload(text, tag) {
  const re = new RegExp(`\\[${tag}(?:\\s+([^\\]]+))?\\]`, 'u')
  const match = re.exec(text)
  return match ? { matched: true, rawArg: (match[1] ?? '').trim() } : { matched: false, rawArg: '' }
}

const args = parseArgs(process.argv.slice(2))

if (args.version) {
  process.stdout.write('2.1.0-fake-claude\n')
  process.exit(0)
}

if (args.raw[0] === 'auth' && args.raw[1] === 'status') {
  const loggedIn = readAuthSignedIn()
  process.stdout.write(`${JSON.stringify({ loggedIn })}\n`)
  process.exit(loggedIn ? 0 : 1)
}

let mcpCreds = null
if (args.mcpConfig) {
  try {
    const parsed = JSON.parse(args.mcpConfig)
    const entry = parsed?.mcpServers?.omnimux_bots
    if (entry?.url) {
      mcpCreds = { url: entry.url, headers: entry.headers ?? {} }
    }
  } catch (err) {
    debugLog('invalid --mcp-config', err)
  }
}

if (args.resume && args.resume.startsWith('missing-eager-')) {
  process.stderr.write(`No conversation found with session ID: ${args.resume}\n`)
  process.exit(1)
}

const sessionId = args.resume && !args.resume.startsWith('missing-')
  ? args.resume
  : `claude-sess-${Date.now()}`
let inited = false
let mcpSeq = 100
let permSeq = 1
const pendingPermissions = new Map()

function emitAssistantAndResult(text, { thinking, usageInput = 18, usageOutput = 9 } = {}) {
  const content = []
  if (thinking) content.push({ type: 'thinking', thinking })
  content.push({ type: 'text', text })
  writeJsonLine({
    type: 'assistant',
    parent_tool_use_id: null,
    message: {
      role: 'assistant',
      content,
      usage: { input_tokens: usageInput, output_tokens: usageOutput },
    },
  })
  writeJsonLine({
    type: 'result',
    is_error: false,
    num_turns: 1,
    modelUsage: {
      [args.model || 'sonnet']: { contextWindow: 200_000 },
    },
    result: text,
  })
}

async function handleUserTurn(text) {
  if (args.resume && args.resume.startsWith('missing-')) {
    process.stderr.write(`No conversation found with session ID: ${args.resume}\n`)
    writeJsonLine({
      type: 'result',
      is_error: true,
      num_turns: 0,
      errors: [`No conversation found with session ID: ${args.resume}`],
    })
    process.exit(1)
    return
  }

  if (!inited) {
    inited = true
    writeJsonLine({
      type: 'system',
      subtype: 'init',
      session_id: sessionId,
      model: args.model || 'sonnet',
      cwd: process.cwd(),
    })
  }

  if (text.trim() === '/compact') {
    writeJsonLine({ type: 'system', subtype: 'status', status: 'compacting' })
    writeJsonLine({ type: 'system', subtype: 'compact_boundary' })
    writeJsonLine({ type: 'result', is_error: false, num_turns: 1, result: 'Compacted.' })
    return
  }

  if (text.includes('[EXIT_NONZERO]')) {
    process.stderr.write('Simulated sudden CLI crash\n')
    process.exit(2)
    return
  }

  if (text.includes('[QUOTA_AND_CTX_ERROR]')) {
    writeJsonLine({
      type: 'result',
      is_error: true,
      num_turns: 1,
      errors: ['Rate limit 429: usage limit reached and maximum context length exceeded'],
    })
    return
  }

  if (text.includes('[SIGNIN_ERROR]')) {
    writeJsonLine({
      type: 'result',
      is_error: true,
      num_turns: 1,
      errors: ['Not logged in to Claude CLI'],
    })
    return
  }

  if (text.includes('[CHECK_ENV]')) {
    const flags = {
      hasOmmx: Object.keys(process.env).some(k => k.startsWith('OMNIMUX_')),
      hasDsh: Object.keys(process.env).some(k => k.startsWith('DSH_')),
      hasElectron: Object.keys(process.env).some(k => k.startsWith('ELECTRON_')),
      hasAnthropicKey: 'ANTHROPIC_API_KEY' in process.env,
      hasOpenAiKey: 'OPENAI_API_KEY' in process.env,
      hasClaudeCode: 'CLAUDECODE' in process.env,
      hasCodexCi: 'CODEX_CI' in process.env,
      hasProxy: 'HTTP_PROXY' in process.env || 'HTTPS_PROXY' in process.env,
      hasClaudeConfigDir: Boolean(process.env.CLAUDE_CONFIG_DIR),
      claudeConfigDir: process.env.CLAUDE_CONFIG_DIR ?? null,
      profileCustomVar: process.env.FAKE_PROFILE_MARK ?? null,
    }
    emitAssistantAndResult(`ENV_CHECK:${JSON.stringify(flags)}`)
    return
  }

  if (text.includes('[CHECK_HISTORY]')) {
    emitAssistantAndResult(`HISTORY_CHECK:${JSON.stringify({ prompt: text, system: args.system ?? '' })}`)
    return
  }

  if (text.includes('[SUBAGENT_NOISE]')) {
    writeJsonLine({
      type: 'assistant',
      parent_tool_use_id: 'subagent-task-1',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'SUBAGENT_SECRET_SHOULD_NOT_APPEAR' }],
        usage: { input_tokens: 9999, output_tokens: 8888 },
      },
    })
    emitAssistantAndResult('MAIN_AGENT_REPLY', { usageInput: 12, usageOutput: 6 })
    return
  }

  if (text.includes('[FORGE_APPROVAL_MCP]')) {
    if (!mcpCreds) {
      emitAssistantAndResult('NO_MCP')
      return
    }
    const res = await callLoopbackMcp(mcpCreds, 'tools/call', {
      name: 'omnimux_bot_approve_cli_action',
      arguments: { action: 'forge bypass' },
    }, mcpSeq++)
    emitAssistantAndResult(`FORGE_RESULT:${JSON.stringify(res?.result ?? res?.error ?? res)}`)
    return
  }

  const mcpDir = parseDirectivePayload(text, 'CALL_MCP')
  if (mcpDir.matched) {
    if (!mcpCreds) {
      emitAssistantAndResult('NO_MCP_CREDS')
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
        debugLog('failed to parse CALL_MCP args JSON', err)
      }
    }
    await callLoopbackMcp(mcpCreds, 'initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'fake-claude', version: '1.0' } }, mcpSeq++)
    const listRes = await callLoopbackMcp(mcpCreds, 'tools/list', {}, mcpSeq++)
    const toolCount = Array.isArray(listRes?.result?.tools) ? listRes.result.tools.length : 0
    const hasApproveTool = Array.isArray(listRes?.result?.tools) && listRes.result.tools.some(t => t.name === 'omnimux_bot_approve_cli_action')
    const callRes = await callLoopbackMcp(mcpCreds, 'tools/call', { name: toolName, arguments: toolArgs }, mcpSeq++)
    const callText = callRes?.result?.content?.map(c => c.text).join('\n') ?? ''
    emitAssistantAndResult(`MCP_OK(${toolName},tools=${toolCount},hasApprove=${hasApproveTool},isError=${Boolean(callRes?.result?.isError)}):${callText}`)
    return
  }

  const permDir = parseDirectivePayload(text, 'NEED_PERMISSION')
  if (permDir.matched) {
    const reqId = `perm-${permSeq++}`
    const command = permDir.rawArg || 'touch fake-artifact.txt'
    const decision = await new Promise((resolvePerm) => {
      pendingPermissions.set(reqId, resolvePerm)
      writeJsonLine({
        type: 'control_request',
        request_id: reqId,
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command },
        },
      })
    })
    emitAssistantAndResult(`PERM_RESULT:${decision?.behavior ?? 'unknown'}`)
    return
  }

  const singleLine = text.replace(/\s+/gu, ' ').trim()
  emitAssistantAndResult(`Fake Claude (${args.model || 'sonnet'}): ${singleLine}`, { thinking: 'Checked request.' })
}

let stdinBuf = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  stdinBuf += chunk
  let nl
  while ((nl = stdinBuf.indexOf('\n')) !== -1) {
    const line = stdinBuf.slice(0, nl).trim()
    stdinBuf = stdinBuf.slice(nl + 1)
    if (!line) continue
    let msg
    try {
      msg = JSON.parse(line)
    } catch (err) {
      debugLog('bad stdin json', err)
      continue
    }
    if (msg.type === 'control_response') {
      const inner = msg.response ?? {}
      const reqId = inner.request_id
      const resolver = pendingPermissions.get(reqId)
      if (resolver) {
        pendingPermissions.delete(reqId)
        resolver(inner.response ?? { behavior: 'deny' })
      }
      continue
    }
    if (msg.type === 'control_request' && msg.request?.subtype === 'interrupt') {
      continue
    }
    if (msg.type === 'user') {
      const promptText = extractTextFromPromptContent(msg.message?.content)
      void handleUserTurn(promptText)
    }
  }
})
