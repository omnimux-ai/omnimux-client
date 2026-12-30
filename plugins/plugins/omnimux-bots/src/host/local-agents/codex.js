/**
 * Codex CLI local driver (`codex app-server --listen stdio://`).
 * `adapter.js` spawns one isolated CodexEngine per live session and per ephemeral
 * `ask()` call so in-memory threads never inherit stale MCP URLs or cross-session envs.
 */
import { spawn } from 'node:child_process'
import { EventQueue, JsonRpcPeer, wireProcess } from '../../vendor/local-agents/jsonrpc.js'
import { cleanEnv, launchOf, probeEnv, terminateChild } from './discover.js'
import { MCP_SERVER_NAME, isMetaToolCall, sortEfforts } from './engines.js'

const INIT_TIMEOUT_MS = 30_000
const START_TIMEOUT_MS = 60_000
const CONTROL_TIMEOUT_MS = 15_000

function unwrapShellCommand(cmd) {
  const s = String(cmd ?? '').trim()
  const m = /^(?:\/bin\/)?(?:sh|bash|zsh)\s+-lc\s+(['"])([\s\S]*)\1$/u.exec(s)
  return m ? m[2] : s
}

export class CodexEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.threads = new Map()
    this.forkSupported = true
    this.child = undefined
    this.peer = undefined
    this.initPromise = undefined
    this.isProbe = deps.isProbe === true
    this.retired = false
  }

  async ensurePeer(extraEnv = {}) {
    if (this.retired) {
      throw Object.assign(new Error(`${this.spec.name} disposed`), { code: 'LOCAL_AGENT_CLOSED' })
    }
    if (this.peer && this.child && this.child.exitCode === null) {
      await this.initPromise
      return this.peer
    }
    const baseArgs = Array.isArray(this.spec.args) && this.spec.args.length > 0
      ? this.spec.args
      : ['app-server', '--listen', 'stdio://']
    const env = this.isProbe
      ? probeEnv({ ...(this.spec.env ?? {}), ...extraEnv })
      : cleanEnv({ ...(this.spec.env ?? {}), ...extraEnv })
    const useProbeGroup = this.isProbe && process.platform !== 'win32'
    const launch = launchOf(this.executable, baseArgs)
    const child = this.spawnChild(launch.file, launch.args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: useProbeGroup,
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    await new Promise((resolveSpawn, rejectSpawn) => {
      const onError = (err) => rejectSpawn(err)
      child.once('error', onError)
      child.once('spawn', () => {
        child.removeListener('error', onError)
        resolveSpawn()
      })
    })
    if (this.retired) {
      terminateChild(child, { processGroup: useProbeGroup, forceKillAfterMs: this.isProbe ? 1_000 : 5_000 })
      throw Object.assign(new Error(`${this.spec.name} disposed`), { code: 'LOCAL_AGENT_CLOSED' })
    }
    const peer = new JsonRpcPeer((msg) => {
      if (child.stdin && !child.stdin.destroyed) {
        child.stdin.write(`${JSON.stringify(msg)}\n`)
      }
    })
    wireProcess(child, peer)
    this.child = child
    this.peer = peer

    let stderrBuf = ''
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (chunk) => { stderrBuf = (stderrBuf + chunk).slice(-8192) })

    peer.notificationHandler = (method, params) => this.onNotice(method, params)
    peer.requestHandler = (method, params) => this.onRequest(method, params)
    child.once('close', (code) => {
      const err = Object.assign(new Error(stderrBuf.trim() || `Codex exited (${code ?? 'signal'})`), { code: 'LOCAL_AGENT_EXIT' })
      for (const th of this.threads.values()) {
        th.dead = true
        th.peer = undefined
        if (th.turnId || th.pendingStart) {
          th.queue.push({ type: 'error', message: err.message, code: 'LOCAL_AGENT_EXIT' })
        }
        th.turnId = undefined
        th.queue.push({ type: 'closed' })
      }
      this.threads.clear()
      peer.close(err)
      this.peer = undefined
      this.child = undefined
    })

    this.initPromise = (async () => {
      await peer.request('initialize', { clientInfo: { name: 'omnimux-bots', title: null, version: '1' } }, { timeout: INIT_TIMEOUT_MS })
      peer.notify('initialized', {})
    })()
    await this.initPromise
    return peer
  }

  onNotice(method, params = {}) {
    const threadId = params.threadId ?? params.thread_id ?? params.turn?.threadId
    const th = threadId ? this.threads.get(threadId) : undefined
    if (!th) return

    if (method === 'turn/started') {
      const tid = params.turn?.id ?? params.turnId ?? params.id
      if (tid) {
        th.turnId = tid
        th.pendingStart = false
        th.pendingStartAborted = false
        if (th.cancelWhenStarted) {
          th.cancelWhenStarted = false
          const interrupt = this.peer?.request('turn/interrupt', { threadId: th.id, turnId: tid }, { timeout: CONTROL_TIMEOUT_MS })
          if (interrupt) {
            th.pendingInterrupt = interrupt
            void interrupt.then(
              () => { if (th.pendingInterrupt === interrupt) th.pendingInterrupt = undefined },
              (err) => {
                if (th.pendingInterrupt === interrupt) th.pendingInterrupt = undefined
                th.interruptFailed = true
                debug('deferred codex turn interrupt failed', err)
              },
            )
          }
        }
      }
      return
    }

    if (method === 'item/started' || method === 'item/completed') {
      const turnId = params.turnId ?? params.turn_id
      if (th.turnId && turnId && turnId !== th.turnId) return
      const item = params.item
      if (!item || typeof item !== 'object') return
      const kind = item.type
      if (kind === 'userMessage' || kind === 'user_message' || kind === 'developerMessage' || kind === 'developer_message') return
      if (kind === 'contextCompaction' || kind === 'context_compaction') {
        if (method === 'item/completed') th.queue.push({ type: 'compaction' })
        return
      }
      if (kind === 'agentMessage' || kind === 'agent_message') {
        if (method !== 'item/completed' || typeof item.text !== 'string' || item.text === '') return
        const owner = turnId ?? th.turnId
        if (owner !== undefined && typeof item.id === 'string' && item.id !== '') {
          const key = JSON.stringify([owner, item.id])
          const seen = th.completedMessages
          if (seen.has(key)) return
          seen.add(key)
          if (seen.size > 256) seen.delete(seen.values().next().value)
        }
        th.queue.push({ type: 'text', text: item.text })
        return
      }
      if (kind === 'reasoning') {
        if (method === 'item/completed' && typeof item.text === 'string' && item.text !== '') {
          th.queue.push({ type: 'thought', text: item.text })
        }
        return
      }
      if (method === 'item/started') {
        const team = kind === 'mcpToolCall' && item.server === MCP_SERVER_NAME
        if (kind === 'mcpToolCall' && isMetaToolCall(item.tool)) {
          th.queue.push({ type: 'status', text: `Discovering tool ${item.tool}` })
        } else {
          const detail = kind === 'commandExecution' ? unwrapShellCommand(item.command) : (item.tool ?? kind)
          th.queue.push({ type: 'activity', name: item.tool ?? kind, detail, team })
        }
      }
      return
    }

    if (method === 'thread/tokenUsage/updated') {
      const last = params.last ?? params.tokenUsage?.last
      const total = params.total ?? params.tokenUsage?.total
      const windowSize = params.modelContextWindow ?? params.tokenUsage?.modelContextWindow
      if (last && typeof last.totalTokens === 'number') {
        th.queue.push({
          type: 'context',
          context: {
            used: last.totalTokens,
            ...(typeof windowSize === 'number' && windowSize > 0 ? { size: windowSize } : {}),
          },
        })
      }
      if (total && typeof total === 'object') {
        const prev = th.lastTotal ?? { input: 0, output: 0, cached: 0, cacheWrite: 0, reasoning: 0 }
        const totalIn = total.inputTokens ?? 0
        const cached = total.cachedInputTokens ?? 0
        const cacheWrite = total.cacheWriteTokens ?? 0
        const uncached = Math.max(0, totalIn - cached - cacheWrite)
        const dIn = Math.max(0, uncached - prev.input)
        const dOut = Math.max(0, (total.outputTokens ?? 0) - prev.output)
        const dCacheRead = Math.max(0, cached - prev.cached)
        const dCacheWrite = Math.max(0, cacheWrite - prev.cacheWrite)
        const dReason = Math.max(0, (total.reasoningOutputTokens ?? 0) - prev.reasoning)
        th.lastTotal = {
          input: uncached,
          output: total.outputTokens ?? 0,
          cached,
          cacheWrite,
          reasoning: total.reasoningOutputTokens ?? 0,
        }
        if (dIn + dOut + dCacheRead + dCacheWrite > 0) {
          th.queue.push({
            type: 'usage',
            usage: {
              inputTokens: dIn,
              outputTokens: dOut,
              ...(dCacheRead > 0 ? { cacheReadTokens: dCacheRead } : {}),
              ...(dCacheWrite > 0 ? { cacheWriteTokens: dCacheWrite } : {}),
              ...(dReason > 0 ? { reasoningTokens: dReason } : {}),
            },
          })
        }
      }
      return
    }

    if (method === 'turn/completed') {
      const turn = params.turn ?? params
      const completedId = turn?.id ?? params.turnId
      if (th.turnId && completedId && completedId !== th.turnId) return
      th.turnId = undefined
      th.pendingStart = false
      th.pendingInterrupt = undefined
      th.interruptFailed = false
      th.pendingStartAborted = false
      th.compactionCancel = undefined
      if (turn?.status === 'failed') {
        th.queue.push({ type: 'error', message: turn.error?.message ?? 'Codex turn failed' })
      } else {
        th.queue.push({ type: 'done' })
      }
    }
  }

  onRequest(method, params = {}) {
    if (method === 'mcpServer/elicitation/request') {
      if (params.serverName === MCP_SERVER_NAME && params._meta?.codex_approval_kind === 'mcp_tool_call') {
        return { action: 'accept', content: null, _meta: null }
      }
      return undefined
    }

    const approvalMethods = new Set([
      'item/commandExecution/requestApproval',
      'item/fileChange/requestApproval',
      'execCommandApproval',
      'patchApproval',
    ])
    if (!approvalMethods.has(method)) return undefined

    const threadId = params.threadId ?? params.thread_id
    const th = threadId ? this.threads.get(threadId) : [...this.threads.values()][0]
    if (!th) return { decision: 'decline' }

    const rawDecisions = Array.isArray(params.availableDecisions)
      ? params.availableDecisions
      : (Array.isArray(params.decisions) ? params.decisions : ['accept', 'decline'])
    const options = rawDecisions.map((d) => {
      if (d === 'accept') return { optionId: 'accept', kind: 'allow_once', name: 'Allow once' }
      if (d === 'acceptForSession') return { optionId: 'acceptForSession', kind: 'allow_always', name: 'Allow for session' }
      if (d === 'decline' || d === 'cancel') return { optionId: d, kind: 'reject_once', name: 'Decline' }
      return { optionId: String(d), kind: 'other', name: String(d) }
    })

    const isFile = method === 'item/fileChange/requestApproval' || method === 'patchApproval'
    const action = isFile
      ? `Edit files in ${params.cwd ?? th.cwd ?? 'workspace'}`
      : `Run ${unwrapShellCommand(params.command ?? params.parsedCmd ?? 'command')}`

    return new Promise((resolveReply) => {
      th.queue.push({
        type: 'permission',
        id: String(params.itemId ?? params.callId ?? Date.now()),
        action,
        detail: JSON.stringify(params),
        evidence: JSON.stringify(params),
        cwd: params.cwd ?? th.cwd,
        changes: true,
        options,
        reply: (optionId) => resolveReply({ decision: optionId ?? 'decline' }),
      })
    })
  }

  async open({
    cwd,
    model,
    mode,
    review = false,
    resumeId,
    resumeOnly = false,
    ephemeral = false,
    instructions,
    mcp,
    extraEnv,
  } = {}) {
    const peer = await this.ensurePeer(extraEnv)
    const approvalPolicy = mode === 'danger-full-access' && !review ? 'never' : 'on-request'
    const sandbox = mode === 'read-only' || mode === 'workspace-write' || mode === 'danger-full-access' ? mode : 'workspace-write'
    const config = mcp?.url && mcp?.token
      ? { mcp_servers: { [MCP_SERVER_NAME]: { url: mcp.url, http_headers: { Authorization: `Bearer ${mcp.token}` } } } }
      : undefined
    const shared = {
      cwd,
      approvalsReviewer: 'user',
      ...(model && model !== 'default' ? { model } : {}),
      sandbox,
      approvalPolicy,
      ...(config ? { config } : {}),
    }

    let reply
    let resumed = false
    if (resumeId) {
      try {
        reply = await peer.request('thread/resume', { threadId: resumeId, ...shared }, { timeout: INIT_TIMEOUT_MS })
        resumed = true
      } catch (err) {
        if (resumeOnly) {
          throw Object.assign(new Error(err?.message || 'Codex thread could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
        }
      }
    }
    if (!reply) {
      const sysText = typeof instructions === 'function' ? instructions() : instructions
      reply = await peer.request('thread/start', {
        ...shared,
        ...(typeof sysText === 'string' && sysText.trim() ? { developerInstructions: sysText } : {}),
        ...(ephemeral ? { ephemeral: true } : {}),
      }, { timeout: START_TIMEOUT_MS })
    }
    const id = reply?.thread?.id ?? reply?.threadId
    if (!id) throw Object.assign(new Error('Codex returned no thread ID'), { code: 'LOCAL_AGENT_ERROR' })

    const queue = new EventQueue()
    const th = {
      id,
      cwd,
      resumed,
      peer,
      dead: false,
      completedMessages: new Set(),
      turnId: undefined,
      pendingStart: false,
      pendingStartAborted: false,
      cancelWhenStarted: false,
      pendingInterrupt: undefined,
      interruptFailed: false,
      compactionCancel: undefined,
      lastTotal: undefined,
      queue,
      send: async (input, { effort, onBeforeSend } = {}) => {
        if (this.isThreadDetached(th)) {
          throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
        }
        th.pendingStart = true
        th.pendingStartAborted = false
        try {
          if (this.isThreadDetached(th)) {
            throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
          }
          onBeforeSend?.()
          const started = await peer.request('turn/start', {
            threadId: id,
            input,
            ...(effort ? { effort } : {}),
          }, {
            timeout: 0,
            onReply: (res) => {
              const tid = res?.turn?.id ?? res?.id
              if (tid) th.turnId = tid
            },
          })
          th.pendingStart = false
          return started?.turn?.id ?? started?.id
        } catch (err) {
          th.pendingStart = false
          throw err
        }
      },
      canSteer: () => th.turnId !== undefined && !this.isThreadDetached(th) && this.peer !== undefined,
      steer: async (input) => {
        if (this.peer === undefined || this.isThreadDetached(th)) {
          throw Object.assign(new Error(`${this.spec.name} exited`), { code: 'LOCAL_AGENT_EXIT' })
        }
        if (!th.turnId) throw new Error('Codex turn is not active')
        const activePeer = this.peer
        if (activePeer === undefined || this.isThreadDetached(th)) {
          throw Object.assign(new Error(`${this.spec.name} exited`), { code: 'LOCAL_AGENT_EXIT' })
        }
        return activePeer.request('turn/steer', { threadId: id, expectedTurnId: th.turnId, input }, { timeout: CONTROL_TIMEOUT_MS })
      },
      injectDeveloper: async (text) => {
        try {
          await peer.request('thread/inject_items', {
            threadId: id,
            items: [{ type: 'developerMessage', text }],
          }, { timeout: CONTROL_TIMEOUT_MS })
          return { ok: true, unsupported: false }
        } catch (err) {
          if (err?.code === -32601) return { ok: false, unsupported: true }
          throw err
        }
      },
      compact: async () => {
        if (this.peer === undefined || this.isThreadDetached(th)) {
          throw Object.assign(new Error(`${this.spec.name} exited`), { code: 'LOCAL_AGENT_EXIT' })
        }
        await peer.request('thread/compact/start', { threadId: id }, { timeout: INIT_TIMEOUT_MS })
      },
      cancel: async () => {
        if (!th.turnId) {
          th.cancelWhenStarted = true
          if (th.pendingStart) th.pendingStartAborted = true
          return
        }
        const interrupt = peer.request('turn/interrupt', { threadId: id, turnId: th.turnId }, { timeout: CONTROL_TIMEOUT_MS })
        th.pendingInterrupt = interrupt
        try {
          await interrupt
        } catch (err) {
          th.interruptFailed = true
          throw err
        } finally {
          if (th.pendingInterrupt === interrupt) th.pendingInterrupt = undefined
        }
      },
      close: () => {
        th.dead = true
        th.turnId = undefined
        th.peer = undefined
        th.pendingInterrupt = undefined
        th.compactionCancel = undefined
        this.threads.delete(id)
        this.dispose()
      },
    }
    this.threads.set(id, th)
    return th
  }

  isThreadDetached(thread) {
    return !thread
      || thread.dead === true
      || this.peer === undefined
      || (thread.peer !== undefined && this.peer !== thread.peer)
  }

  hasPendingCancel(thread) {
    return thread !== undefined && (
      thread.pendingInterrupt !== undefined
      || thread.interruptFailed === true
      || thread.pendingStartAborted === true
      || thread.cancelWhenStarted === true
      || thread.compactionCancel !== undefined
    )
  }

  async listModels(extraEnv = {}, { signal } = {}) {
    if (this.retired || signal?.aborted) return []
    const onAbort = () => this.dispose()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const peer = await this.ensurePeer(extraEnv)
      const reply = await peer.request('model/list', {}, { timeout: INIT_TIMEOUT_MS })
      const raw = Array.isArray(reply?.data) ? reply.data : (Array.isArray(reply?.models) ? reply.models : [])
      return raw.filter(m => m && typeof m.id === 'string').map((m) => {
        const efforts = Array.isArray(m.supportedReasoningEfforts)
          ? sortEfforts(m.supportedReasoningEfforts.map((e) => {
              const id = typeof e === 'string' ? e : (e.id ?? e.reasoningEffort)
              const name = typeof e === 'string' ? e : (e.name ?? id)
              return id ? { id, name, ...(e.description ? { description: e.description } : {}) } : null
            }).filter(Boolean))
          : []
        return {
          id: m.id,
          name: typeof m.displayName === 'string' && m.displayName ? m.displayName : (m.name ?? m.id),
          ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}),
          ...(efforts.length > 0 ? { reasoning: { efforts } } : {}),
        }
      })
    } finally {
      signal?.removeEventListener('abort', onAbort)
    }
  }

  dispose() {
    this.retired = true
    for (const th of this.threads.values()) {
      th.dead = true
      th.turnId = undefined
      th.peer = undefined
    }
    if (this.child) {
      terminateChild(this.child, {
        processGroup: this.isProbe && process.platform !== 'win32',
        forceKillAfterMs: this.isProbe ? 1_000 : 5_000,
      })
      this.child = undefined
    }
    this.peer?.close()
    this.peer = undefined
    this.threads.clear()
  }
}
