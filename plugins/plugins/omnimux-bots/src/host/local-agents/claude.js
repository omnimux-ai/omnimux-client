/**
 * Claude Code local CLI driver (`claude --print --input-format stream-json --output-format stream-json`).
 * Supports lazy `system/init`, base64 image blocks, `can_use_tool` permission bridge,
 * `/compact`, older-CLI flag downgrades, missing-`result` grace recovery, and `0o700` prompt files.
 */
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventQueue } from '../../vendor/local-agents/jsonrpc.js'
import { lineSplitter } from '../../vendor/local-agents/lines.js'
import { cleanEnv, launchOf, terminateChild } from './discover.js'
import { MCP_SERVER_NAME, isMetaToolCall } from './engines.js'

const SYS_PROMPT_FILE_THRESHOLD = process.platform === 'win32' ? 4_000 : 64_000
const DEFAULT_RESULT_GRACE_MS = 30_000
const UNCONFIRMED_RESULT_GRACE_MS = 60_000
const READ_TOOLS = new Set(['Read', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookRead'])
const TERMINAL_STOPS = new Set(['end_turn', 'stop_sequence', 'refusal', 'model_context_window_exceeded'])

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[claude]: ${msg}`, err?.message ?? err)
  }
}

export const CLAUDE_MODELS = Object.freeze([
  { id: 'default', name: 'CLI default' },
  { id: 'opus', name: 'Opus' },
  { id: 'sonnet', name: 'Sonnet' },
  { id: 'haiku', name: 'Haiku' },
])

export class ClaudeEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.sessions = new Set()
    this.noPromptFile = false
    this.noPartialMessages = false
    this.noHookEvents = false
    this.forkSupported = true
  }

  listModels() {
    return CLAUDE_MODELS.map(m => ({ ...m }))
  }

  async open({
    cwd,
    model,
    mode,
    system,
    resumeId,
    forkSession = false,
    mcp,
    extraEnv,
    resultGraceMs = DEFAULT_RESULT_GRACE_MS,
  } = {}) {
    const queue = new EventQueue()
    const args = [...(this.spec.args ?? []), '--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose']
    if (!this.noPartialMessages) args.push('--include-partial-messages')
    if (!this.noHookEvents) args.push('--include-hook-events')
    if (resumeId) {
      args.push('--resume', resumeId)
      if (forkSession && this.forkSupported) args.push('--fork-session')
    }

    let promptTempDir
    if (typeof system === 'string' && system.length > 0) {
      if (!this.noPromptFile && system.length > SYS_PROMPT_FILE_THRESHOLD) {
        promptTempDir = mkdtempSync(join(tmpdir(), 'omb-claude-sys-'))
        chmodSync(promptTempDir, 0o700)
        const filePath = join(promptTempDir, 'system-prompt.txt')
        writeFileSync(filePath, system, { flag: 'wx', mode: 0o600 })
        args.push('--append-system-prompt-file', filePath)
      } else {
        args.push('--append-system-prompt', system)
      }
    }

    const mappedMode = this.spec.modes?.[mode] ?? (mode === 'read-only' ? 'plan' : (mode === 'workspace-write' ? 'acceptEdits' : undefined))
    if (mappedMode) args.push('--permission-mode', mappedMode)
    if (model && model !== 'default') args.push('--model', model)
    args.push('--permission-prompt-tool', 'stdio')
    if (mcp?.url && mcp?.token) {
      args.push(
        '--mcp-config',
        JSON.stringify({
          mcpServers: {
            [MCP_SERVER_NAME]: {
              type: 'http',
              url: mcp.url,
              headers: { Authorization: `Bearer ${mcp.token}` },
            },
          },
        }),
        '--allowedTools',
        `mcp__${MCP_SERVER_NAME}`,
      )
    }

    const cleanupPromptDir = () => {
      if (!promptTempDir) return
      const dir = promptTempDir
      promptTempDir = undefined
      try { rmSync(dir, { recursive: true, force: true }) } catch (err) { debug('prompt dir cleanup skipped', err) }
    }
    const env = cleanEnv({ ...(this.spec.env ?? {}), ...(extraEnv ?? {}) })
    const launch = launchOf(this.executable, args)
    const child = this.spawnChild(launch.file, launch.args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })

    const onProcessExit = () => cleanupPromptDir()
    process.once('exit', onProcessExit)

    let initResolve
    const initPromise = new Promise((res) => { initResolve = res })
    const handle = {
      id: undefined,
      model: model && model !== 'default' ? model : undefined,
      cwd,
      resumed: Boolean(resumeId),
      resumeMissing: false,
      turnActive: false,
      compacting: false,
      inHook: false,
      pendingCancel: false,
      cancelledPrompts: 0,
      pendingToolUses: new Set(),
      pendingPermissions: new Map(),
      sawAssistantText: false,
      sawStreamEvent: false,
      stopReason: undefined,
      stderr: '',
      closed: false,
      graceTimer: undefined,
      queue,
      whenSessionId: () => initPromise,
      toolRunning: () => handle.pendingToolUses.size > 0,
      write: (obj) => {
        if (handle.closed || child.stdin?.destroyed) return false
        try {
          child.stdin.write(`${JSON.stringify(obj)}\n`)
          return true
        } catch (err) {
          debug('stdin write failed', err)
          return false
        }
      },
      send: (text, images = [], { onBeforeSend } = {}) => {
        const content = [{ type: 'text', text }]
        for (const img of images) {
          content.push({
            type: 'image',
            source: { type: 'base64', media_type: img.mimeType || 'image/png', data: img.data },
          })
        }
        handle.turnActive = true
        handle.sawAssistantText = false
        handle.sawStreamEvent = false
        handle.stopReason = undefined
        clearTimeout(handle.graceTimer)
        onBeforeSend?.()
        return handle.write({ type: 'user', message: { role: 'user', content } })
      },
      steer: (text, images = []) => handle.send(text, images),
      compact: () => handle.send('/compact'),
      cancel: () => {
        clearTimeout(handle.graceTimer)
        if (handle.turnActive) {
          handle.pendingCancel = true
          handle.cancelledPrompts += 1
        }
        const ok = handle.write({ type: 'control_request', request: { subtype: 'interrupt' } })
        if (!ok) {
          handle.pendingCancel = false
        }
        return ok
      },
      close: () => {
        if (handle.closed) return
        handle.closed = true
        handle.pendingCancel = false
        handle.cancelledPrompts = 0
        clearTimeout(handle.graceTimer)
        process.removeListener('exit', onProcessExit)
        cleanupPromptDir()
        terminateChild(child)
        this.sessions.delete(handle)
        initResolve(handle.id)
      },
    }
    this.sessions.add(handle)

    const maybeStartGrace = () => {
      clearTimeout(handle.graceTimer)
      if (!handle.turnActive || handle.closed || !handle.sawAssistantText) return
      if (handle.compacting || handle.inHook || handle.pendingToolUses.size > 0 || handle.pendingPermissions.size > 0) return
      const isTerminal = TERMINAL_STOPS.has(handle.stopReason) || !handle.sawStreamEvent
      const delay = isTerminal ? resultGraceMs : Math.max(resultGraceMs * 2, UNCONFIRMED_RESULT_GRACE_MS)
      handle.graceTimer = setTimeout(() => {
        if (handle.closed || !handle.turnActive) return
        handle.turnActive = false
        queue.push({ type: 'done', synthetic: true })
        handle.close()
      }, delay)
      handle.graceTimer.unref?.()
    }

    await new Promise((resolveSpawn, rejectSpawn) => {
      const onError = (err) => {
        cleanupPromptDir()
        process.removeListener('exit', onProcessExit)
        this.sessions.delete(handle)
        rejectSpawn(err)
      }
      child.once('error', onError)
      child.once('spawn', () => {
        child.removeListener('error', onError)
        resolveSpawn()
      })
    })

    child.stdin.on('error', () => {})
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      handle.stderr = (handle.stderr + chunk).slice(-8192)
      if (/unknown option.*--append-system-prompt-file/i.test(chunk)) this.noPromptFile = true
      if (/unknown option.*--include-partial-messages/i.test(chunk)) this.noPartialMessages = true
      if (/unknown option.*--include-hook-events/i.test(chunk)) this.noHookEvents = true
      if (/unknown option.*--fork-session/i.test(chunk)) this.forkSupported = false
      if (/no conversation found/i.test(handle.stderr)) handle.resumeMissing = true
    })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', lineSplitter((line) => {
      let msg
      try { msg = JSON.parse(line) } catch (err) { debug('ignoring non-json claude line', err); return }
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'system') {
        if (msg.subtype === 'init') {
          handle.id = typeof msg.session_id === 'string' ? msg.session_id : handle.id
          if (typeof msg.model === 'string' && msg.model) handle.model = msg.model
          if (typeof msg.cwd === 'string' && msg.cwd) handle.cwd = msg.cwd
          initResolve(handle.id)
          queue.push({ type: 'init', sessionId: handle.id, model: handle.model, cwd: handle.cwd })
          return
        }
        if (msg.subtype === 'status' && msg.status === 'compacting') {
          handle.compacting = true
          clearTimeout(handle.graceTimer)
          return
        }
        if (msg.subtype === 'compact_boundary') {
          handle.compacting = false
          queue.push({ type: 'compaction' })
          maybeStartGrace()
          return
        }
        if (msg.subtype === 'hook_started') {
          handle.inHook = true
          clearTimeout(handle.graceTimer)
          return
        }
        if (msg.subtype === 'hook_response') {
          handle.inHook = false
          maybeStartGrace()
          return
        }
      }

      if (msg.type === 'stream_event' && msg.parent_tool_use_id == null) {
        handle.sawStreamEvent = true
        const ev = msg.event
        if (ev?.type === 'message_delta') {
          if (typeof ev.delta?.stop_reason === 'string') handle.stopReason = ev.delta.stop_reason
        } else if (ev?.type === 'message_stop') {
          maybeStartGrace()
        }
        return
      }

      if (msg.type === 'assistant') {
        if (msg.parent_tool_use_id != null) return
        const message = msg.message ?? msg
        const usage = message.usage
        if (usage && typeof usage === 'object') {
          const input = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0)
          const output = usage.output_tokens ?? 0
          queue.push({
            type: 'usage',
            usage: {
              inputTokens: usage.input_tokens ?? 0,
              outputTokens: output,
              ...(usage.cache_read_input_tokens !== undefined ? { cacheReadTokens: usage.cache_read_input_tokens } : {}),
              ...(usage.cache_creation_input_tokens !== undefined ? { cacheWriteTokens: usage.cache_creation_input_tokens } : {}),
            },
            context: { used: input + output },
          })
        }
        for (const block of Array.isArray(message.content) ? message.content : []) {
          if (!block || typeof block !== 'object') continue
          if (block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
            handle.sawAssistantText = true
            queue.push({ type: 'text', text: block.text })
          } else if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking !== '') {
            queue.push({ type: 'thought', text: block.thinking })
          } else if (block.type === 'tool_use') {
            if (block.id) handle.pendingToolUses.add(block.id)
            if (typeof block.name === 'string' && !READ_TOOLS.has(block.name)) handle.cwd = undefined
            const team = typeof block.name === 'string' && block.name.startsWith(`mcp__${MCP_SERVER_NAME}__`)
            if (isMetaToolCall(block.name)) {
              queue.push({ type: 'status', text: `Discovering tool ${block.name}` })
            } else {
              queue.push({ type: 'activity', name: block.name, input: block.input, team })
            }
          }
        }
        maybeStartGrace()
        return
      }

      if (msg.type === 'user' && msg.parent_tool_use_id == null) {
        const blocks = Array.isArray(msg.message?.content) ? msg.message.content : []
        for (const block of blocks) {
          if (block?.type === 'tool_result' && block.tool_use_id) {
            handle.pendingToolUses.delete(block.tool_use_id)
          }
        }
        maybeStartGrace()
        return
      }

      if (msg.type === 'control_request' && msg.request?.subtype === 'can_use_tool') {
        clearTimeout(handle.graceTimer)
        const req = msg.request
        const reqId = msg.request_id
        const toolName = String(req.tool_name ?? req.tool ?? 'tool')
        const inputObj = req.input ?? {}
        const action = toolName === 'Bash' && typeof inputObj.command === 'string'
          ? `Run ${inputObj.command}`
          : `${toolName} ${typeof inputObj.file_path === 'string' ? inputObj.file_path : ''}`.trim()
        let replied = false
        handle.pendingPermissions.set(reqId, true)
        queue.push({
          type: 'permission',
          id: String(reqId),
          action,
          detail: JSON.stringify(inputObj),
          evidence: JSON.stringify(req),
          cwd: handle.cwd,
          changes: !READ_TOOLS.has(toolName),
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
          ],
          reply: (optionId) => {
            if (replied) return
            replied = true
            handle.pendingPermissions.delete(reqId)
            const allow = optionId === 'allow'
            handle.write({
              type: 'control_response',
              response: {
                subtype: 'success',
                request_id: reqId,
                response: allow
                  ? { behavior: 'allow', updatedInput: inputObj }
                  : { behavior: 'deny', message: 'The user denied this action.' },
              },
            })
            maybeStartGrace()
          },
        })
        return
      }

      if (msg.type === 'result') {
        clearTimeout(handle.graceTimer)
        handle.turnActive = false
        handle.pendingCancel = false
        handle.cancelledPrompts = 0
        const usageMap = msg.modelUsage && typeof msg.modelUsage === 'object' ? msg.modelUsage : undefined
        const modelEntry = usageMap?.[handle.model] ?? (usageMap ? Object.values(usageMap)[0] : undefined)
        if (typeof modelEntry?.contextWindow === 'number' && modelEntry.contextWindow > 0) {
          queue.push({ type: 'context', context: { size: modelEntry.contextWindow } })
        }
        if (typeof msg.num_turns === 'number') {
          queue.push({ type: 'usage', usage: { calls: msg.num_turns } })
        }
        if (msg.is_error) {
          if (!handle.id && (msg.num_turns ?? 0) === 0 && resumeId) {
            handle.resumeMissing = true
          }
          const errText = Array.isArray(msg.errors) && msg.errors.length > 0
            ? msg.errors.join('; ')
            : String(msg.result ?? msg.error ?? 'Claude execution failed')
          queue.push({ type: 'error', message: errText, resumeMissing: handle.resumeMissing })
        } else {
          if (typeof msg.result === 'string' && msg.result && !handle.sawAssistantText) {
            queue.push({ type: 'text', text: msg.result })
          }
          queue.push({ type: 'done' })
        }
      }
    }))

    child.once('close', (code) => {
      clearTimeout(handle.graceTimer)
      const wasActive = handle.turnActive
      handle.closed = true
      handle.turnActive = false
      handle.pendingCancel = false
      handle.cancelledPrompts = 0
      process.removeListener('exit', onProcessExit)
      cleanupPromptDir()
      this.sessions.delete(handle)
      initResolve(handle.id)
      if (wasActive) {
        if (code === 0 && handle.sawAssistantText && !handle.resumeMissing) {
          queue.push({ type: 'done', synthetic: true })
        } else {
          const msg = handle.stderr.trim() || `Claude exited unexpectedly (${code ?? 'signal'})`
          queue.push({ type: 'error', message: msg, code, resumeMissing: handle.resumeMissing })
        }
      } else if (handle.resumeMissing) {
        queue.push({ type: 'error', message: handle.stderr.trim() || 'No conversation found', code, resumeMissing: true })
      }
      queue.push({ type: 'closed' })
    })

    return handle
  }

  hasPendingCancel(session) {
    return session !== undefined && (Boolean(session.pendingCancel) || (session.cancelledPrompts ?? 0) > 0)
  }

  dispose() {
    for (const s of [...this.sessions]) s.close()
  }
}
