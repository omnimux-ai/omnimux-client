/**
 * Muse Code local CLI driver (`muse serve` MSP JSON-RPC 2.0 over NDJSON stdio).
 * Original AGPL-3.0 implementation reusing OmniMux Bots `JsonRpcPeer`, `wireProcess`,
 * `EventQueue`, and `cleanEnv` isolation.
 */
import { spawn } from 'node:child_process'
import { EventQueue, JsonRpcPeer, wireProcess } from '../../vendor/local-agents/jsonrpc.js'
import { cleanEnv, launchOf, probeEnv, terminateChild } from './discover.js'
import { LOCAL_TEAM_TOOL_RE, MCP_SERVER_NAME, isMetaToolCall, sortEfforts } from './engines.js'

const INIT_TIMEOUT_MS = 30_000
const START_TIMEOUT_MS = 30_000
const CONTROL_TIMEOUT_MS = 15_000
const MSP_NOT_FOUND_CODE = -32004
const MSP_STALE_APPROVAL_CODE = -32010

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[muse]: ${msg}`, err?.message ?? err)
  }
}

function isContributorModel(entry) {
  const hay = [entry?.modelId, entry?.displayLabel, entry?.profileId]
    .filter(v => typeof v === 'string')
    .join(' ')
  return /contributor/i.test(hay)
}

function mapMuseModels(rawList) {
  if (!Array.isArray(rawList)) return []
  const seen = new Set()
  const out = []
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    if (isContributorModel(entry)) continue
    const id = typeof entry.modelId === 'string' ? entry.modelId.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)

    const descByEffort = new Map()
    for (const v of Array.isArray(entry.reasoningEffortVariants) ? entry.reasoningEffortVariants : []) {
      const effId = typeof v?.effort === 'string' ? v.effort.trim() : ''
      if (effId && !descByEffort.has(effId)) {
        descByEffort.set(effId, typeof v.description === 'string' ? v.description : undefined)
      }
    }
    const effortIds = new Set()
    for (const tier of Array.isArray(entry.variants) ? entry.variants : []) {
      const effId = typeof tier === 'string' ? tier.trim() : ''
      if (effId) effortIds.add(effId)
    }
    for (const effId of descByEffort.keys()) effortIds.add(effId)
    const efforts = sortEfforts([...effortIds].map(effId => ({
      id: effId,
      name: effId,
      ...(descByEffort.get(effId) ? { description: descByEffort.get(effId) } : {}),
    })))
    const defaultEffort = typeof entry.defaultReasoningEffort === 'string' && effortIds.has(entry.defaultReasoningEffort)
      ? entry.defaultReasoningEffort
      : undefined
    const contextWindow = Number(entry.contextLimit)
    out.push({
      id,
      name: typeof entry.displayLabel === 'string' && entry.displayLabel.trim() ? entry.displayLabel.trim() : id,
      ...(typeof entry.description === 'string' && entry.description.trim() ? { description: entry.description.trim() } : {}),
      ...(Number.isInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
      ...(efforts.length > 0 ? { reasoning: { efforts, ...(defaultEffort ? { defaultEffort } : {}) } } : {}),
    })
  }
  return out
}

function approvalModeFor(mode) {
  if (mode === 'read-only') return 'onRequest'
  if (mode === 'danger-full-access') return 'allowAll'
  return 'promptUnmatched'
}

function mapApprovalChoiceKind(choice) {
  const kind = String(choice?.kind ?? choice?.decision ?? choice?.choiceId ?? '').toLowerCase()
  if (kind.includes('deny') || kind.includes('reject') || kind.includes('decline') || kind.includes('cancel')) return 'reject_once'
  if (kind.includes('allow_always') || kind.includes('always') || kind.includes('session')) return 'allow_always'
  if (kind.includes('allow') || kind.includes('approve') || kind.includes('accept')) return 'allow_once'
  return 'other'
}

function isNotFoundError(err) {
  if (!err) return false
  if (err.code === MSP_NOT_FOUND_CODE) return true
  return /not found|no such session|unknown session/i.test(String(err.message ?? ''))
}

export class MuseEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.isProbe = deps.isProbe === true
    this.sessions = new Map()
    this.child = undefined
    this.peer = undefined
    this.initPromise = undefined
    this.grantedCapabilities = new Set()
    this.lastModelId = undefined
    this.contextLimits = new Map()
  }

  async ensurePeer(extraEnv = {}) {
    if (this.peer && this.child && this.child.exitCode === null) {
      await this.initPromise
      return this.peer
    }
    const baseArgs = Array.isArray(this.spec.args) && this.spec.args.length > 0 ? this.spec.args : ['serve']
    const env = this.isProbe
      ? probeEnv({ ...(this.spec.env ?? {}), ...extraEnv })
      : cleanEnv({ ...(this.spec.env ?? {}), ...extraEnv })
    const launch = launchOf(this.executable, baseArgs)
    const child = this.spawnChild(launch.file, launch.args, {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      ...(launch.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    })
    await new Promise((resolveSpawn, rejectSpawn) => {
      child.once('error', rejectSpawn)
      child.once('spawn', () => {
        child.removeListener('error', rejectSpawn)
        resolveSpawn()
      })
    })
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
    child.stderr?.on('data', chunk => { stderrBuf = (stderrBuf + chunk).slice(-8192) })
    peer.notificationHandler = (method, params) => this.onNotice(method, params)
    peer.requestHandler = () => undefined

    child.once('close', (code) => {
      const err = Object.assign(new Error(stderrBuf.trim() || `Muse exited (${code ?? 'signal'})`), { code: 'LOCAL_AGENT_EXIT' })
      for (const s of this.sessions.values()) {
        s.dead = true
        s.closed = true
        if (s.turnId || s.turnActive) {
          s.queue.push({ type: 'error', message: err.message, code: 'LOCAL_AGENT_EXIT' })
        }
        s.turnId = undefined
        s.turnActive = false
        s.pendingCancel = false
        s.settleCancel?.()
        s.queue.push({ type: 'closed' })
      }
      this.sessions.clear()
      peer.close(err)
      this.peer = undefined
      this.child = undefined
    })

    this.initPromise = (async () => {
      const res = await peer.request('initialize', {
        clientInfo: { name: 'omnimux-bots', version: '1' },
        capabilities: {
          experimentalApi: true,
          userInputDialogs: false,
          requestedCapabilities: ['sessionMcp', 'sessionRename'],
        },
      }, { timeout: INIT_TIMEOUT_MS })
      this.grantedCapabilities = new Set(Array.isArray(res?.grantedCapabilities) ? res.grantedCapabilities : [])
      peer.notify('initialized', {})
    })()
    try {
      await this.initPromise
    } catch (err) {
      this.dispose()
      throw err
    }
    return peer
  }

  async submitApprovalDecision(sessionId, approvalId, requirementId, choiceId) {
    if (!this.peer) return
    const send = reqId => this.peer.request('approval/decide', {
      sessionId,
      approvalId,
      requirementId: reqId,
      choiceId,
    }, { timeout: CONTROL_TIMEOUT_MS })
    try {
      await send(requirementId)
    } catch (err) {
      const freshReqId = err?.data?.currentRequirementId
      const isStale = err?.code === MSP_STALE_APPROVAL_CODE || Boolean(freshReqId)
      if (isStale && freshReqId !== undefined && freshReqId !== null) {
        await send(freshReqId)
        return
      }
      throw err
    }
  }

  onNotice(method, params = {}) {
    const sid = typeof params?.sessionId === 'string' ? params.sessionId : undefined
    const s = sid ? this.sessions.get(sid) : (this.sessions.size === 1 ? [...this.sessions.values()][0] : undefined)
    if (!s) return

    if (method === 'turn/started') {
      const tid = typeof params.turnId === 'string' ? params.turnId : undefined
      if (tid) {
        s.turnId = tid
        s.turnActive = true
        if (s.cancelWhenStarted) {
          s.cancelWhenStarted = false
          s.pendingCancel = true
          void this.interruptTurn(s.id, tid)
        }
      }
      return
    }

    if (method === 'item/delta') {
      if (s.pendingCancel) return
      const itemId = typeof params.itemId === 'string' ? params.itemId : ''
      const field = typeof params.field === 'string' ? params.field : ''
      const delta = typeof params.delta === 'string' ? params.delta : ''
      if (!itemId || !field || !delta) return
      if (field === 'text') {
        s.streamedTextIds.add(itemId)
        s.queue.push({ type: 'text', text: delta })
      } else if (field.startsWith('summary')) {
        s.streamedReasoningIds.add(itemId)
        s.queue.push({ type: 'thought', text: delta })
      }
      return
    }

    if (method === 'item/started' || method === 'item/completed') {
      const item = params.item
      if (!item || typeof item !== 'object') return
      const itemId = typeof item.itemId === 'string' ? item.itemId : ''
      if (item.kind === 'compaction' && method === 'item/completed') {
        if (s.compacting) s.sawCompactionEvent = true
        s.queue.push({ type: 'compaction' })
        return
      }
      if (s.pendingCancel) return
      if (item.kind === 'agentMessage' && method === 'item/completed') {
        if (itemId && s.streamedTextIds.has(itemId)) return
        if (typeof item.text === 'string' && item.text !== '') {
          s.queue.push({ type: 'text', text: item.text })
        }
        return
      }
      if (item.kind === 'reasoning' && method === 'item/completed') {
        if (itemId && s.streamedReasoningIds.has(itemId)) return
        const text = Array.isArray(item.summary) ? item.summary.join('\n\n') : item.text
        if (typeof text === 'string' && text !== '') {
          s.queue.push({ type: 'thought', text })
        }
        return
      }
      if (item.kind === 'toolCall' && method === 'item/started') {
        const toolName = String(item.tool ?? 'tool')
        if (isMetaToolCall(toolName)) {
          s.queue.push({ type: 'status', text: `Discovering tool ${toolName}` })
        } else {
          s.queue.push({
            type: 'activity',
            name: toolName,
            detail: item.bashTitle ?? toolName,
            team: LOCAL_TEAM_TOOL_RE.test(toolName),
          })
        }
        return
      }
      return
    }

    if (method === 'session/contextUsage') {
      if (s.pendingCancel) return
      const usedTokens = typeof params.usedTokens === 'number' ? params.usedTokens : null
      if (usedTokens === null) return
      const windowTokens = typeof params.windowTokens === 'number' && params.windowTokens > 0
        ? params.windowTokens
        : this.contextLimits.get(this.lastModelId)
      s.queue.push({
        type: 'context',
        context: {
          used: usedTokens,
          ...(typeof windowTokens === 'number' && windowTokens > 0 ? { size: windowTokens } : {}),
        },
      })
      return
    }

    if (method === 'approval/requested' || method === 'approval/updated') {
      const approvalId = typeof params.approvalId === 'string' ? params.approvalId : ''
      const reqRef = params.currentRequirementId
      const srcIdx = typeof reqRef?.sourceIndex === 'number' ? reqRef.sourceIndex : 0
      if (!approvalId) return
      const choices = Array.isArray(params.availableChoices) ? params.availableChoices : []
      const options = choices
        .filter(c => c && typeof c.choiceId === 'string')
        .map(c => ({
          optionId: c.choiceId,
          kind: mapApprovalChoiceKind(c),
          name: typeof c.label === 'string' && c.label ? c.label : c.choiceId,
        }))
      if (s.pendingCancel) {
        const denyId = options.find(o => o.kind === 'reject_once')?.optionId
        if (denyId) {
          void this.submitApprovalDecision(s.id, approvalId, reqRef, denyId)
            .catch(err => debug('muse auto-deny on cancel failed', err))
        }
        return
      }
      const dedupeKey = `${approvalId}:${srcIdx}`
      if (s.openApprovals.has(dedupeKey)) return
      s.openApprovals.add(dedupeKey)
      let replied = false
      s.queue.push({
        type: 'permission',
        id: dedupeKey,
        action: String(params.title ?? params.tool ?? params.summary ?? 'Muse action'),
        detail: JSON.stringify(params),
        evidence: JSON.stringify(params),
        cwd: s.cwd,
        changes: true,
        options,
        reply: (choiceId) => {
          if (replied) return
          replied = true
          s.openApprovals.delete(dedupeKey)
          const fallbackDeny = options.find(o => o.kind === 'reject_once')?.optionId
          const chosen = choiceId ?? fallbackDeny
          if (!chosen) return
          void this.submitApprovalDecision(s.id, approvalId, reqRef, chosen)
            .catch(err => debug('muse approval/decide failed', err))
        },
      })
      return
    }

    if (method === 'approval/resolved') {
      const approvalId = typeof params.approvalId === 'string' ? params.approvalId : ''
      if (approvalId) {
        for (const k of [...s.openApprovals]) {
          if (k.startsWith(`${approvalId}:`)) s.openApprovals.delete(k)
        }
      }
      return
    }

    if (method === 'userInput/requested') {
      const userInputId = typeof params.userInputId === 'string' ? params.userInputId : ''
      if (userInputId && this.peer) {
        void this.peer.request('userInput/cancel', {
          sessionId: s.id,
          userInputId,
          reason: 'dismissed',
        }, { timeout: CONTROL_TIMEOUT_MS }).catch(err => debug('muse userInput/cancel skipped', err))
      }
      return
    }

    if (method === 'turn/completed') {
      const evTurnId = typeof params.turnId === 'string' ? params.turnId : undefined
      if (evTurnId && s.cancelledTurnIds.has(evTurnId)) {
        s.cancelledTurnIds.delete(evTurnId)
        return
      }
      s.streamedTextIds.clear()
      s.streamedReasoningIds.clear()
      const wasLocalCancel = s.pendingCancel
      s.turnId = undefined
      s.turnActive = false
      s.pendingCancel = false
      s.cancelWhenStarted = false
      s.settleCancel()
      if (wasLocalCancel) return
      if (params.terminal === 'failed') {
        s.queue.push({ type: 'error', message: params.error?.message ?? params.reason ?? 'Muse turn failed' })
      } else if (params.terminal === 'cancelled') {
        s.queue.push({ type: 'error', code: 'ABORTED', message: 'Turn cancelled.' })
      } else {
        s.queue.push({ type: 'done' })
      }
    }
  }

  async interruptTurn(sessionId, turnId) {
    if (!this.peer || !turnId) return
    try {
      await this.peer.request('turn/interrupt', { sessionId, turnId }, { timeout: CONTROL_TIMEOUT_MS })
    } catch (err) {
      const unsupported = err?.code === -32601 || /method not found|not supported|unknown method/i.test(String(err?.message ?? ''))
      if (!unsupported || !this.peer) {
        debug('muse turn/interrupt failed without fallback', err)
        return
      }
      try {
        await this.peer.request('turn/cancel', { sessionId, turnId }, { timeout: CONTROL_TIMEOUT_MS })
      } catch (cancelErr) {
        debug('muse turn/cancel fallback failed', cancelErr)
      }
    }
  }

  async listModels(extraEnv = {}) {
    try {
      const peer = await this.ensurePeer(extraEnv)
      const reply = await peer.request('model/list', {}, { timeout: INIT_TIMEOUT_MS })
      const models = mapMuseModels(reply?.models)
      for (const m of models) {
        if (m.contextWindow) this.contextLimits.set(m.id, m.contextWindow)
      }
      return models
    } finally {
      this.dispose()
    }
  }

  async open({
    cwd,
    model,
    effort,
    mode = 'workspace-write',
    resumeId,
    resumeOnly = false,
    instructions,
    mcp,
    extraEnv,
  } = {}) {
    try {
      const peer = await this.ensurePeer(extraEnv)
      const approvalMode = approvalModeFor(mode)
      const config = {}
      if (typeof instructions === 'string' && instructions.trim() !== '') {
        config.developerPrompt = instructions.trim()
      }
      if (mcp?.url && mcp?.token && this.grantedCapabilities.has('sessionMcp')) {
        config.mcpServers = {
          [MCP_SERVER_NAME]: {
            transport: 'streamableHttp',
            url: mcp.url,
            headers: { Authorization: `Bearer ${mcp.token}` },
            mode: 'optional',
          },
        }
      }
      const hasConfig = Object.keys(config).length > 0

      let reply
      let resumed = false
      if (resumeId) {
        try {
          reply = await peer.request('session/resume', {
            sessionId: resumeId,
            excludeItems: true,
            ...(hasConfig ? { config } : {}),
          }, { timeout: START_TIMEOUT_MS })
          resumed = true
        } catch (err) {
          if (resumeOnly || !isNotFoundError(err)) {
            if (isNotFoundError(err)) {
              throw Object.assign(new Error(err?.message || 'Muse session could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
            }
            throw err
          }
        }
      }
      if (!reply) {
        reply = await peer.request('session/start', {
          workspaceRoot: cwd,
          approvalMode,
          ...(hasConfig ? { config } : {}),
        }, { timeout: START_TIMEOUT_MS })
      }

      const sessionId = reply?.session?.sessionId ?? reply?.sessionId
      if (!sessionId) {
        throw Object.assign(new Error('Muse returned no session ID'), { code: 'LOCAL_AGENT_ERROR' })
      }

      if (model && model !== 'default') {
        this.lastModelId = model
        await peer.request('session/setModel', {
          sessionId,
          model: { modelId: model },
        }, { timeout: CONTROL_TIMEOUT_MS }).catch(err => debug('muse setModel skipped', err))
      }
      if (effort) {
        await peer.request('session/setReasoningEffort', {
          sessionId,
          reasoningEffort: effort,
        }, { timeout: CONTROL_TIMEOUT_MS }).catch(err => debug('muse setReasoningEffort skipped', err))
      }

      const queue = new EventQueue()
      const cancelResolvers = []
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
      const handle = {
        id: sessionId,
        cwd,
        resumed,
        dead: false,
        closed: false,
        turnId: undefined,
        turnActive: false,
        pendingCancel: false,
        cancelWhenStarted: false,
        compacting: false,
        sawCompactionEvent: false,
        cancelledTurnIds: new Set(),
        streamedTextIds: new Set(),
        streamedReasoningIds: new Set(),
        openApprovals: new Set(),
        settleCancel,
        queue,
        send: async (inputParts, { effort: turnEffort, onBeforeSend } = {}) => {
          if (handle.closed || handle.dead || !this.peer) {
            throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
          }
          handle.turnActive = true
          handle.pendingCancel = false
          handle.cancelWhenStarted = false
          onBeforeSend?.()
          let res
          try {
            res = await this.peer.request('turn/start', {
              sessionId,
              input: inputParts,
              ifBusy: 'queue',
              ...(turnEffort ? { reasoningEffort: turnEffort } : {}),
            }, { timeout: START_TIMEOUT_MS })
          } catch (err) {
            handle.turnActive = false
            throw err
          }
          const tid = res?.turnId ?? res?.turn?.turnId
          if (tid) handle.turnId = tid
          return res
        },
        steer: async (inputParts, { effort: turnEffort } = {}) => {
          if (!this.peer || !handle.turnId) {
            throw new Error('Muse turn is not active')
          }
          return this.peer.request('turn/steer', {
            sessionId,
            expectedTurnId: handle.turnId,
            input: inputParts,
            ...(turnEffort ? { reasoningEffort: turnEffort } : {}),
          }, { timeout: CONTROL_TIMEOUT_MS })
        },
        compact: async () => {
          if (!this.peer || handle.closed) {
            throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
          }
          handle.compacting = true
          handle.sawCompactionEvent = false
          try {
            await this.peer.request('session/compact', { sessionId }, { timeout: 60_000 })
            if (!handle.sawCompactionEvent) queue.push({ type: 'compaction' })
            queue.push({ type: 'done' })
          } finally {
            handle.compacting = false
            handle.sawCompactionEvent = false
          }
        },
        cancel: async () => {
          handle.pendingCancel = true
          if (!handle.turnId) {
            handle.cancelWhenStarted = true
            return
          }
          const tid = handle.turnId
          const settled = waitCancelSettled(1500)
          await this.interruptTurn(sessionId, tid)
          await settled
          if (handle.pendingCancel) {
            if (tid) {
              handle.cancelledTurnIds.add(tid)
              if (handle.cancelledTurnIds.size > 32) {
                const oldest = handle.cancelledTurnIds.values().next().value
                handle.cancelledTurnIds.delete(oldest)
              }
            }
            handle.pendingCancel = false
            handle.turnActive = false
            handle.turnId = undefined
            settleCancel()
          }
        },
        close: () => {
          if (handle.closed) return
          handle.closed = true
          handle.dead = true
          handle.turnId = undefined
          handle.turnActive = false
          handle.pendingCancel = false
          handle.cancelWhenStarted = false
          settleCancel()
          this.sessions.delete(sessionId)
          this.dispose()
        },
      }
      this.sessions.set(sessionId, handle)
      return handle
    } catch (err) {
      this.dispose()
      throw err
    }
  }

  hasPendingCancel(handle) {
    return Boolean(handle?.pendingCancel || handle?.cancelWhenStarted)
  }

  dispose() {
    for (const s of this.sessions.values()) {
      s.dead = true
      s.closed = true
      s.turnId = undefined
      s.turnActive = false
      s.pendingCancel = false
      s.cancelWhenStarted = false
      s.settleCancel?.()
    }
    this.initPromise = undefined
    this.grantedCapabilities = new Set()
    if (this.child) {
      terminateChild(this.child)
      this.child = undefined
    }
    this.peer?.close()
    this.peer = undefined
    this.sessions.clear()
  }
}
