/**
 * Pi coding agent local CLI driver (`pi --mode rpc` JSONL over stdin/stdout).
 * Original AGPL-3.0 implementation reusing OmniMux Bots `lineSplitter`, `EventQueue`,
 * `cleanEnv`, and `0o700` temporary prompt/extension isolation.
 */
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventQueue } from '../../vendor/local-agents/jsonrpc.js'
import { lineSplitter } from '../../vendor/local-agents/lines.js'
import { cleanEnv, launchOf, probeEnv, terminateChild } from './discover.js'
import { LOCAL_TEAM_TOOL_RE, MCP_SERVER_NAME, isMetaToolCall, sortEfforts } from './engines.js'

const INIT_TIMEOUT_MS = 15_000
const CONTROL_TIMEOUT_MS = 15_000
const READ_ONLY_TOOLS = 'read,grep,find,ls'
const PI_MCP_ENV = 'OMB_PI_MCP_SERVERS'
const PI_REASONING_EFFORTS = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[pi]: ${msg}`, err?.message ?? err)
  }
}

function buildPiMcpExtensionSource() {
  return [
    "const KEPT = Symbol.for('omnimux.bots.pi.mcp')",
    'export default function registerOmniMuxMcp(pi) {',
    `  if (globalThis[KEPT] === undefined) globalThis[KEPT] = process.env.${PI_MCP_ENV}`,
    `  delete process.env.${PI_MCP_ENV}`,
    '  const raw = globalThis[KEPT]',
    "  if (!raw || typeof pi?.registerMcpServer !== 'function') return",
    '  let servers',
    '  try {',
    '    servers = JSON.parse(raw)',
    '  } catch {',
    '    return',
    '  }',
    '  if (!servers || typeof servers !== \'object\') return',
    '  for (const [name, config] of Object.entries(servers)) {',
    '    try {',
    '      pi.registerMcpServer(name, config)',
    '    } catch (err) {',
    '      console.error(`omnimux-bots[pi]: could not register MCP server ${name}:`, err)',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n')
}

function mapPiUsage(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const inputTokens = Number(raw.input ?? raw.inputTokens ?? 0)
  const outputTokens = Number(raw.output ?? raw.outputTokens ?? 0)
  const cacheReadTokens = Number(raw.cacheRead ?? raw.cacheReadTokens ?? 0)
  const cacheWriteTokens = Number(raw.cacheWrite ?? raw.cacheWriteTokens ?? 0)
  const out = {
    inputTokens: Number.isFinite(inputTokens) && inputTokens > 0 ? Math.round(inputTokens) : 0,
    outputTokens: Number.isFinite(outputTokens) && outputTokens > 0 ? Math.round(outputTokens) : 0,
    ...(Number.isFinite(cacheReadTokens) && cacheReadTokens > 0 ? { cacheReadTokens: Math.round(cacheReadTokens) } : {}),
    ...(Number.isFinite(cacheWriteTokens) && cacheWriteTokens > 0 ? { cacheWriteTokens: Math.round(cacheWriteTokens) } : {}),
  }
  const total = out.inputTokens + out.outputTokens + (out.cacheReadTokens ?? 0) + (out.cacheWriteTokens ?? 0)
  return total > 0 ? out : undefined
}

function mapPiModels(rawList) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue
    const rawId = typeof item.id === 'string' ? item.id.trim() : ''
    if (!rawId) continue
    const provider = typeof item.provider === 'string' ? item.provider.trim() : ''
    const fullId = provider && !rawId.includes('/') ? `${provider}/${rawId}` : rawId
    if (seen.has(fullId)) continue
    seen.add(fullId)
    const contextWindow = Number(item.contextWindow)
    const entry = {
      id: fullId,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : rawId,
      ...(Number.isInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    }
    if (item.reasoning === true) {
      entry.reasoning = {
        efforts: sortEfforts(PI_REASONING_EFFORTS.map(id => ({ id, name: id }))),
      }
    }
    out.push(entry)
  }
  return out
}

function splitPiModelRef(modelRef) {
  const clean = String(modelRef ?? '').trim()
  const slash = clean.indexOf('/')
  if (slash > 0 && slash < clean.length - 1) {
    return { provider: clean.slice(0, slash), modelId: clean.slice(slash + 1) }
  }
  return null
}

function extractMessageTextBlocks(content) {
  if (typeof content === 'string') return content ? [content] : []
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string' && block.text !== '') {
      out.push(block.text)
    }
  }
  return out
}

export class PiEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.isProbe = deps.isProbe === true
    this.sessions = new Set()
    this.probeCleanups = new Set()
  }

  async listModels(extraEnv = {}) {
    const baseArgs = ['--mode', 'rpc', '--no-session']
    const env = probeEnv({ ...(this.spec.env ?? {}), ...extraEnv })
    const launch = launchOf(this.executable, baseArgs)
    const child = this.spawnChild(launch.file, launch.args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    const pending = new Map()
    let exited = false
    let stderrBuf = ''

    const rejectAll = (err) => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(err)
      }
      pending.clear()
    }
    let aborted = false
    let rejectSpawnWaiter = null
    const cleanupProbe = () => {
      aborted = true
      const err = new Error('Pi model probe aborted')
      if (rejectSpawnWaiter) {
        const rejectFn = rejectSpawnWaiter
        rejectSpawnWaiter = null
        rejectFn(err)
      }
      rejectAll(err)
      if (!exited) {
        try { child.stdin?.end() } catch (err2) { debug('pi probe stdin end skipped', err2) }
        terminateChild(child)
      }
    }
    this.probeCleanups.add(cleanupProbe)

    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', chunk => { stderrBuf = (stderrBuf + chunk).slice(-4096) })
    child.stdin?.on('error', () => {})
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', lineSplitter((line) => {
      let msg
      try { msg = JSON.parse(line) } catch (err) { debug('ignoring non-json pi probe line', err); return }
      if (msg?.type === 'response' && msg.id !== undefined && pending.has(String(msg.id))) {
        const entry = pending.get(String(msg.id))
        pending.delete(String(msg.id))
        clearTimeout(entry.timer)
        entry.resolve(msg)
      }
    }))
    child.once('close', (code) => {
      exited = true
      rejectAll(new Error(stderrBuf.trim() || `Pi exited (${code ?? 'signal'})`))
    })

    try {
      await new Promise((resolveSpawn, rejectSpawn) => {
        if (aborted) { rejectSpawn(new Error('Pi model probe aborted')); return }
        const onError = (err) => {
          rejectSpawnWaiter = null
          rejectSpawn(err)
        }
        const onSpawn = () => {
          rejectSpawnWaiter = null
          child.removeListener('error', onError)
          resolveSpawn()
        }
        rejectSpawnWaiter = (err) => {
          child.removeListener('error', onError)
          child.removeListener('spawn', onSpawn)
          child.once('error', () => {})
          rejectSpawn(err)
        }
        child.once('error', onError)
        child.once('spawn', onSpawn)
      })
      if (aborted) throw new Error('Pi model probe aborted')
      const resp = await new Promise((resolveResp, rejectResp) => {
        const reqId = 'pi-probe-models-1'
        const timer = setTimeout(() => {
          pending.delete(reqId)
          rejectResp(new Error('Pi model listing timed out'))
        }, INIT_TIMEOUT_MS)
        timer.unref?.()
        pending.set(reqId, { resolve: resolveResp, reject: rejectResp, timer })
        child.stdin?.write(`${JSON.stringify({ id: reqId, type: 'get_available_models' })}\n`)
      })
      if (resp?.success === false) {
        throw new Error(resp.error || 'Pi get_available_models failed')
      }
      return mapPiModels(resp?.data?.models)
    } finally {
      this.probeCleanups.delete(cleanupProbe)
      if (!exited) {
        try { child.stdin?.end() } catch (err) { debug('pi probe stdin end skipped', err) }
        terminateChild(child)
      }
    }
  }

  async open({
    cwd,
    model,
    effort,
    mode = 'workspace-write',
    system,
    resumeId,
    resumeOnly = false,
    ephemeral = false,
    mcp,
    extraEnv,
  } = {}) {
    const queue = new EventQueue()
    const isReadOnly = mode === 'read-only' || ephemeral
    const args = ['--mode', 'rpc']
    if (ephemeral) {
      args.push('--no-session')
    } else if (resumeId) {
      args.push('--session', resumeId)
    }
    if (isReadOnly) {
      args.push('--tools', READ_ONLY_TOOLS, '--no-mcp')
    }

    const parsedModel = model && model !== 'default' ? splitPiModelRef(model) : null
    if (model && model !== 'default' && !parsedModel) {
      args.push('--model', model)
    }

    let tempDir
    const cleanupTempDir = () => {
      if (!tempDir) return
      const dir = tempDir
      tempDir = undefined
      try { rmSync(dir, { recursive: true, force: true }) } catch (err) { debug('pi temp dir cleanup skipped', err) }
    }
    const ensureTempDir = () => {
      if (!tempDir) {
        tempDir = mkdtempSync(join(tmpdir(), 'omb-pi-'))
        chmodSync(tempDir, 0o700)
      }
      return tempDir
    }

    let child
    const envOverlay = { ...(this.spec.env ?? {}), ...(extraEnv ?? {}) }
    try {
      if (typeof system === 'string' && system.trim() !== '') {
        const promptPath = join(ensureTempDir(), 'system-prompt.txt')
        writeFileSync(promptPath, system, { flag: 'wx', mode: 0o600 })
        args.push('--append-system-prompt', promptPath)
      }

      if (mcp?.url && mcp?.token && !isReadOnly) {
        const extPath = join(ensureTempDir(), 'omb-pi-mcp.mjs')
        writeFileSync(extPath, buildPiMcpExtensionSource(), { flag: 'wx', mode: 0o600 })
        args.push('--extension', extPath)
        envOverlay[PI_MCP_ENV] = JSON.stringify({
          [MCP_SERVER_NAME]: {
            url: mcp.url,
            headers: { Authorization: `Bearer ${mcp.token}` },
          },
        })
      } else {
        envOverlay[PI_MCP_ENV] = undefined
      }

      const env = this.isProbe ? probeEnv(envOverlay) : cleanEnv(envOverlay)
      const launch = launchOf(this.executable, args)
      child = this.spawnChild(launch.file, launch.args, {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      })
    } catch (err) {
      cleanupTempDir()
      throw err
    }

    const onProcessExit = () => cleanupTempDir()
    process.once('exit', onProcessExit)

    let reqSeq = 1
    const pending = new Map()
    const cancelResolvers = []
    let compacting = false
    let sawCompactionEvent = false
    const settleCancel = () => {
      if (cancelResolvers.length === 0) return
      const list = cancelResolvers.splice(0)
      for (const fn of list) fn()
    }
    const waitCancelSettled = (timeoutMs = 1500) => new Promise((resolveWait) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        const idx = cancelResolvers.indexOf(finish)
        if (idx !== -1) cancelResolvers.splice(idx, 1)
        resolveWait()
      }
      const timer = setTimeout(finish, timeoutMs)
      timer.unref?.()
      cancelResolvers.push(finish)
    })
    const rejectPending = (err) => {
      for (const entry of pending.values()) {
        clearTimeout(entry.timer)
        entry.reject(err)
      }
      pending.clear()
    }

    const handle = {
      id: undefined,
      cwd,
      resumed: Boolean(resumeId && !ephemeral),
      resumeMissing: false,
      closed: false,
      turnActive: false,
      pendingCancel: false,
      currentEffort: effort || '',
      stderr: '',
      queue,
      sendCommand: (payload, { timeoutMs = CONTROL_TIMEOUT_MS } = {}) => {
        if (handle.closed || !child.stdin || child.stdin.destroyed) {
          return Promise.reject(Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' }))
        }
        const id = `pi-req-${reqSeq++}`
        return new Promise((resolveCmd, rejectCmd) => {
          let timer
          if (timeoutMs > 0) {
            timer = setTimeout(() => {
              pending.delete(id)
              rejectCmd(Object.assign(new Error(`Pi command "${payload.type}" timed out`), { code: 'LOCAL_AGENT_ERROR' }))
            }, timeoutMs)
            timer.unref?.()
          }
          pending.set(id, { resolve: resolveCmd, reject: rejectCmd, timer })
          try {
            child.stdin.write(`${JSON.stringify({ id, ...payload })}\n`)
          } catch (err) {
            clearTimeout(timer)
            pending.delete(id)
            rejectCmd(err)
          }
        })
      },
      send: async (text, images = [], { effort: turnEffort, onBeforeSend } = {}) => {
        if (handle.closed) {
          throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
        }
        if (turnEffort && turnEffort !== handle.currentEffort) {
          try {
            const effResp = await handle.sendCommand({ type: 'set_thinking_level', level: turnEffort }, { timeoutMs: CONTROL_TIMEOUT_MS })
            if (effResp?.success !== false) handle.currentEffort = turnEffort
          } catch (err) {
            debug('pi set_thinking_level skipped on turn', err)
          }
        }
        handle.turnActive = true
        handle.pendingCancel = false
        streamedAssistantText = false
        lastAssistantError = undefined
        onBeforeSend?.()
        const payload = {
          type: 'prompt',
          message: String(text ?? ''),
          ...(Array.isArray(images) && images.length > 0
            ? {
                images: images.map(img => ({
                  type: 'image',
                  data: img.data,
                  mimeType: img.mimeType || 'image/png',
                })),
              }
            : {}),
        }
        let resp
        try {
          resp = await handle.sendCommand(payload, { timeoutMs: INIT_TIMEOUT_MS })
        } catch (err) {
          handle.turnActive = false
          throw err
        }
        if (resp?.success === false) {
          handle.turnActive = false
          queue.push({ type: 'error', message: resp.error || 'Pi prompt rejected' })
          return resp
        }
        if (resp?.data?.disposition === 'handled') {
          handle.turnActive = false
          queue.push({ type: 'done' })
        }
        return resp
      },
      steer: async (text, images = []) => handle.sendCommand({
        type: 'steer',
        message: String(text ?? ''),
        ...(Array.isArray(images) && images.length > 0
          ? {
              images: images.map(img => ({
                type: 'image',
                data: img.data,
                mimeType: img.mimeType || 'image/png',
              })),
            }
          : {}),
      }),
      compact: async () => {
        compacting = true
        sawCompactionEvent = false
        try {
          const resp = await handle.sendCommand({ type: 'compact' }, { timeoutMs: 60_000 })
          if (resp?.success === false) {
            queue.push({ type: 'error', message: resp.error || 'Pi compaction failed' })
            return resp
          }
          if (!sawCompactionEvent) queue.push({ type: 'compaction' })
          queue.push({ type: 'done' })
          return resp
        } finally {
          compacting = false
          sawCompactionEvent = false
        }
      },
      cancel: async () => {
        handle.pendingCancel = true
        const settled = handle.turnActive ? waitCancelSettled(1500) : undefined
        await handle.sendCommand({ type: 'clear_queue' }, { timeoutMs: 5_000 }).catch(err => debug('pi clear_queue skipped', err))
        await handle.sendCommand({ type: 'abort' }, { timeoutMs: 10_000 }).catch(err => debug('pi abort skipped', err))
        if (settled) await settled
        if (handle.pendingCancel) {
          handle.pendingCancel = false
          handle.turnActive = false
          settleCancel()
        }
      },
      close: () => {
        if (handle.closed) return
        handle.closed = true
        handle.turnActive = false
        handle.pendingCancel = false
        settleCancel()
        process.removeListener('exit', onProcessExit)
        cleanupTempDir()
        rejectPending(Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' }))
        try { child.stdin?.end() } catch (err) { debug('pi stdin end skipped', err) }
        terminateChild(child)
        this.sessions.delete(handle)
      },
    }
    this.sessions.add(handle)

    let streamedAssistantText = false
    let lastAssistantError

    child.stdin?.on('error', () => {})
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => {
      handle.stderr = (handle.stderr + chunk).slice(-8192)
      if (/session.*not found|no such file|ENOENT/i.test(handle.stderr) && !handle.id && resumeId) {
        handle.resumeMissing = true
      }
    })

    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', lineSplitter((line) => {
      let msg
      try { msg = JSON.parse(line) } catch (err) { debug('ignoring non-json pi line', err); return }
      if (!msg || typeof msg !== 'object') return

      if (msg.type === 'response') {
        if (msg.id !== undefined && pending.has(String(msg.id))) {
          const entry = pending.get(String(msg.id))
          pending.delete(String(msg.id))
          clearTimeout(entry.timer)
          entry.resolve(msg)
        }
        return
      }

      if (msg.type === 'message_start' && msg.message?.role === 'assistant') {
        if (handle.pendingCancel) return
        streamedAssistantText = false
        return
      }

      if (msg.type === 'message_update') {
        if (handle.pendingCancel) return
        const inner = msg.assistantMessageEvent
        if (inner?.type === 'text_delta' && typeof inner.delta === 'string' && inner.delta !== '') {
          streamedAssistantText = true
          queue.push({ type: 'text', text: inner.delta })
        } else if (inner?.type === 'thinking_delta' && typeof inner.delta === 'string' && inner.delta !== '') {
          queue.push({ type: 'thought', text: inner.delta })
        }
        return
      }

      if (msg.type === 'message_end' && msg.message?.role === 'assistant') {
        if (handle.pendingCancel) return
        const usage = mapPiUsage(msg.message.usage)
        if (usage) queue.push({ type: 'usage', usage })
        if (!streamedAssistantText) {
          for (const text of extractMessageTextBlocks(msg.message.content)) {
            streamedAssistantText = true
            queue.push({ type: 'text', text })
          }
        }
        if (msg.message.stopReason === 'error' || (typeof msg.message.errorMessage === 'string' && msg.message.errorMessage.trim() !== '')) {
          lastAssistantError = msg.message.errorMessage || 'Pi assistant turn failed'
        }
        return
      }

      if (msg.type === 'tool_execution_start') {
        if (handle.pendingCancel) return
        const toolName = String(msg.toolName ?? 'tool')
        if (isMetaToolCall(toolName)) {
          queue.push({ type: 'status', text: `Discovering tool ${toolName}` })
        } else {
          queue.push({ type: 'activity', name: toolName, input: msg.args, team: LOCAL_TEAM_TOOL_RE.test(toolName) })
        }
        return
      }

      if (msg.type === 'compaction_end' && !msg.aborted && !msg.errorMessage) {
        if (compacting) sawCompactionEvent = true
        queue.push({ type: 'compaction' })
        return
      }

      if (msg.type === 'agent_settled') {
        handle.turnActive = false
        const wasLocalCancel = handle.pendingCancel
        handle.pendingCancel = false
        settleCancel()
        if (wasLocalCancel) {
          lastAssistantError = undefined
          return
        }
        if (msg.aborted === true) {
          queue.push({ type: 'error', code: 'ABORTED', message: 'Turn aborted.' })
        } else if (lastAssistantError) {
          const errText = lastAssistantError
          lastAssistantError = undefined
          queue.push({ type: 'error', message: errText })
        } else {
          queue.push({ type: 'done' })
        }
        return
      }
    }))

    child.once('close', (code) => {
      const wasActive = handle.turnActive
      handle.closed = true
      handle.turnActive = false
      handle.pendingCancel = false
      settleCancel()
      process.removeListener('exit', onProcessExit)
      cleanupTempDir()
      this.sessions.delete(handle)
      const exitErr = Object.assign(
        new Error(handle.stderr.trim() || `Pi exited unexpectedly (${code ?? 'signal'})`),
        { code: 'LOCAL_AGENT_EXIT' },
      )
      rejectPending(exitErr)
      if (wasActive || handle.resumeMissing) {
        queue.push({ type: 'error', message: exitErr.message, code: 'LOCAL_AGENT_EXIT', resumeMissing: handle.resumeMissing })
      }
      queue.push({ type: 'closed' })
    })

    try {
      await new Promise((resolveSpawn, rejectSpawn) => {
        child.once('error', rejectSpawn)
        child.once('spawn', () => {
          child.removeListener('error', rejectSpawn)
          resolveSpawn()
        })
      })
      if (!ephemeral) {
        const stateResp = await handle.sendCommand({ type: 'get_state' }, { timeoutMs: INIT_TIMEOUT_MS })
        if (stateResp?.success === false) {
          if (resumeId && resumeOnly) {
            throw Object.assign(new Error(stateResp.error || 'Pi session could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
          }
          throw Object.assign(new Error(stateResp.error || 'Pi get_state failed'), { code: 'LOCAL_AGENT_ERROR' })
        }
        const resolvedId = stateResp?.data?.sessionFile ?? stateResp?.data?.sessionId
        if (!resolvedId && resumeId && resumeOnly) {
          throw Object.assign(new Error('Pi session could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
        }
        handle.id = resolvedId || undefined
      }
      if (parsedModel) {
        const modelResp = await handle.sendCommand({ type: 'set_model', provider: parsedModel.provider, modelId: parsedModel.modelId }, { timeoutMs: CONTROL_TIMEOUT_MS })
        if (modelResp?.success === false) {
          debug('pi set_model failed', modelResp.error)
        }
      }
      if (effort) {
        const effResp = await handle.sendCommand({ type: 'set_thinking_level', level: effort }, { timeoutMs: CONTROL_TIMEOUT_MS })
        if (effResp?.success === false) {
          debug('pi set_thinking_level unsupported', effResp.error)
        }
      }
      return handle
    } catch (err) {
      const lost = handle.resumeMissing || err?.code === 'LOCAL_AGENT_SESSION_LOST'
      handle.close()
      if (lost && resumeId && resumeOnly) {
        throw Object.assign(new Error(err?.message || 'Pi session could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
      }
      throw err
    }
  }

  hasPendingCancel(handle) {
    return Boolean(handle?.pendingCancel)
  }

  dispose() {
    for (const cleanup of [...this.probeCleanups]) cleanup()
    this.probeCleanups.clear()
    for (const s of [...this.sessions]) s.close()
  }
}
