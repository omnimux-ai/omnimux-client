/**
 * ZCode local CLI driver (`zcode app-server --stdio` JSON-RPC 2.0 over NDJSON stdio).
 * Original AGPL-3.0 implementation reusing OmniMux Bots `JsonRpcPeer`, `wireProcess`,
 * `EventQueue`, safe `ZCODE_*` env allowlist stripping, scratch catalog probe storage,
 * and `requestId`-based deduplication for repeated permission broadcasts.
 */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventQueue, JsonRpcPeer, wireProcess } from '../../vendor/local-agents/jsonrpc.js'
import { cleanEnv, launchOf, probeEnv, terminateChild } from './discover.js'
import { LOCAL_TEAM_TOOL_RE, MCP_SERVER_NAME, isMetaToolCall, sortEfforts } from './engines.js'

const INIT_TIMEOUT_MS = 30_000
const START_TIMEOUT_MS = 30_000
const CONTROL_TIMEOUT_MS = 15_000
const MAX_SETTLED_PERMISSIONS = 256

const ZCODE_SAFE_ENV_KEYS = new Set([
  'ZCODE_STORAGE_DIR',
  'ZCODE_SESSION_DB_PATH',
  'ZCODE_PERSONAL_PROVIDER_CONFIG_FILE',
  'ZCODE_CLI_CREDENTIALS_FILE',
  'ZCODE_CLI_SETTINGS_FILE',
  'ZCODE_CREDENTIAL_SECRET',
  'ZCODE_CREDENTIAL_SECRET_FILE',
  'ZCODE_DATA_BASE_DIR',
  'ZCODE_NODE',
  'ZCODE_BASE_URL',
])

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[zcode]: ${msg}`, err?.message ?? err)
  }
}

function buildZcodeEnv(specEnv = {}, extraEnv = {}, isProbe = false) {
  const overlay = {}
  for (const [key, value] of Object.entries(specEnv ?? {})) {
    const upper = key.toUpperCase()
    if (upper.startsWith('ZCODE_') && !ZCODE_SAFE_ENV_KEYS.has(upper)) continue
    overlay[key] = value
  }
  for (const key of new Set([...Object.keys(process.env), ...Object.keys(extraEnv ?? {})])) {
    const upper = key.toUpperCase()
    if (upper.startsWith('ZCODE_') && !ZCODE_SAFE_ENV_KEYS.has(upper)) {
      overlay[key] = undefined
    }
  }
  for (const [key, value] of Object.entries(extraEnv ?? {})) {
    const upper = key.toUpperCase()
    if (upper.startsWith('ZCODE_') && !ZCODE_SAFE_ENV_KEYS.has(upper)) continue
    overlay[key] = value
  }
  return isProbe ? probeEnv(overlay) : cleanEnv(overlay)
}

function zcodeModeFor(mode) {
  if (mode === 'read-only') return 'build'
  if (mode === 'danger-full-access') return 'yolo'
  return 'edit'
}

function parseZcodeModelRef(raw) {
  if (typeof raw === 'string') {
    const clean = raw.trim()
    const slash = clean.indexOf('/')
    if (slash > 0 && slash < clean.length - 1) {
      return { providerId: clean.slice(0, slash), modelId: clean.slice(slash + 1) }
    }
    return null
  }
  if (raw && typeof raw === 'object') {
    const nested = raw.ref && typeof raw.ref === 'object' ? raw.ref : raw
    const providerId = typeof nested.providerId === 'string' ? nested.providerId.trim() : ''
    const modelId = typeof nested.modelId === 'string' ? nested.modelId.trim() : ''
    if (providerId && modelId) return { providerId, modelId }
  }
  return null
}

function parseZcodeModels(settings) {
  const modelRec = settings?.model && typeof settings.model === 'object' ? settings.model : null
  const available = Array.isArray(modelRec?.available) ? modelRec.available : []
  const thought = settings?.thoughtLevel && typeof settings.thoughtLevel === 'object' ? settings.thoughtLevel : null
  const fallbackLevels = Array.isArray(thought?.available)
    ? thought.available.map(e => (typeof e === 'string' ? e.trim() : String(e?.value ?? '').trim())).filter(Boolean)
    : []
  const fallbackDefault = typeof thought?.defaultLevel === 'string' ? thought.defaultLevel.trim() : undefined

  const currentRef = parseZcodeModelRef(modelRec?.current) ?? parseZcodeModelRef(modelRec?.lastUsed)
  const currentId = currentRef ? `${currentRef.providerId}/${currentRef.modelId}` : undefined

  const seen = new Set()
  const out = []
  for (const item of available) {
    if (!item || typeof item !== 'object') continue
    const ref = parseZcodeModelRef(item.ref ?? item)
    if (!ref) continue
    const id = `${ref.providerId}/${ref.modelId}`
    if (seen.has(id)) continue
    seen.add(id)

    const specReasoning = item.optionSpecs?.reasoningLevel ?? item.reasoningLevel
    let rawLevels = []
    let defaultEffort
    if (Array.isArray(specReasoning?.available)) {
      rawLevels = specReasoning.available.map(e => (typeof e === 'string' ? e.trim() : String(e?.value ?? '').trim())).filter(Boolean)
      defaultEffort = typeof specReasoning.defaultLevel === 'string' ? specReasoning.defaultLevel.trim() : undefined
    } else if (id === currentId && fallbackLevels.length > 0) {
      rawLevels = fallbackLevels
      defaultEffort = fallbackDefault
    }
    const efforts = sortEfforts([...new Set(rawLevels)].map(lvl => ({ id: lvl, name: lvl })))
    const name = (typeof item.name === 'string' && item.name.trim())
      || (typeof item.label === 'string' && item.label.trim())
      || (typeof item.displayName === 'string' && item.displayName.trim())
      || ref.modelId
    const desc = typeof item.providerName === 'string' && item.providerName.trim() ? item.providerName.trim() : undefined
    out.push({
      id,
      name,
      ...(desc ? { description: desc } : {}),
      ...(efforts.length > 0 ? { reasoning: { efforts, ...(defaultEffort && rawLevels.includes(defaultEffort) ? { defaultEffort } : {}) } } : {}),
    })
  }
  return out
}

function mapPermissionOptionKind(opt) {
  const hint = String(opt?.kind ?? opt?.response?.decision ?? opt?.id ?? '').toLowerCase()
  if (hint.includes('deny') || hint.includes('reject') || hint.includes('decline')) return 'reject_once'
  if (hint.includes('allow_always') || hint.includes('always') || hint.includes('session') || hint.includes('project')) return 'allow_always'
  if (hint.includes('allow') || hint.includes('accept')) return 'allow_once'
  return 'other'
}

function isNotFoundError(err) {
  if (!err) return false
  if (err.code === -32004) return true
  return /not found|no such session|unknown session/i.test(String(err.message ?? ''))
}

export class ZcodeEngine {
  constructor(spec, executable, deps = {}) {
    this.spec = spec
    this.executable = executable
    this.spawnChild = deps.spawnChild ?? spawn
    this.isProbe = deps.isProbe === true
    this.sessions = new Map()
    this.pendingPermissions = new Map() // requestId -> { resolvers, optionEntries, settled }
    this.child = undefined
    this.peer = undefined
  }

  async ensurePeer(extraEnv = {}, { isProbe = this.isProbe } = {}) {
    if (this.peer && this.child && this.child.exitCode === null) return this.peer
    const baseArgs = Array.isArray(this.spec.args) && this.spec.args.length > 0
      ? this.spec.args
      : ['app-server', '--stdio']
    const env = buildZcodeEnv(this.spec.env, extraEnv, isProbe)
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
    peer.requestHandler = (method, params) => this.onRequest(method, params)

    child.once('close', (code) => {
      const err = Object.assign(new Error(stderrBuf.trim() || `ZCode exited (${code ?? 'signal'})`), { code: 'LOCAL_AGENT_EXIT' })
      this.settleAllPermissionsDeny('ZCode process exited')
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

    return peer
  }

  settlePermission(requestId, replyObj) {
    const entry = this.pendingPermissions.get(requestId)
    if (!entry || entry.settled) return
    entry.settled = true
    this.pendingPermissions.delete(requestId)
    const settledMap = entry.session?.settledPermissions
    if (settledMap) {
      settledMap.set(requestId, replyObj)
      if (settledMap.size > MAX_SETTLED_PERMISSIONS) {
        const oldest = settledMap.keys().next().value
        settledMap.delete(oldest)
      }
    }
    for (const resolveFn of entry.resolvers) resolveFn(replyObj)
  }

  settleAllPermissionsDeny(reason = 'Cancelled by user') {
    for (const requestId of [...this.pendingPermissions.keys()]) {
      this.settlePermission(requestId, { decision: 'deny', reason })
    }
  }

  onRequest(method, params = {}) {
    if (method === 'session/requestRuntimePreferences') return {}
    if (method === 'session/readReplyLanguage') return { language: 'en' }
    if (method === 'interaction/requestOfficialMcpAuthHeaders') {
      throw Object.assign(new Error('Official MCP auth is unavailable'), { code: -32000 })
    }
    if (method === 'interaction/requestUserInput') {
      return { decision: 'deny', cancelled: true }
    }
    if (method !== 'interaction/requestPermission') return undefined

    const sid = typeof params.sessionId === 'string' ? params.sessionId : undefined
    const s = sid ? this.sessions.get(sid) : (this.sessions.size === 1 ? [...this.sessions.values()][0] : undefined)
    if (!s || s.mode === 'read-only' || s.pendingCancel) {
      const reason = s?.mode === 'read-only'
        ? 'Read-only session'
        : (s?.pendingCancel ? 'Turn cancelled' : 'Session unavailable')
      return { decision: 'deny', reason }
    }

    const requestId = typeof params.requestId === 'string' && params.requestId.trim() !== ''
      ? params.requestId.trim()
      : `zc-perm-${randomUUID()}`

    const existing = this.pendingPermissions.get(requestId)
    if (existing && !existing.settled) {
      return new Promise((resolveDup) => {
        existing.resolvers.push(resolveDup)
      })
    }
    if (s.settledPermissions.has(requestId)) {
      return s.settledPermissions.get(requestId)
    }

    const rawOptions = Array.isArray(params.options) && params.options.length > 0
      ? params.options
      : [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once', response: { decision: 'allow' } },
          { id: 'deny', label: 'Deny', kind: 'reject_once', response: { decision: 'deny', reason: 'Denied by user' } },
        ]
    const options = rawOptions.map((opt, idx) => ({
      optionId: String(opt?.id ?? opt?.optionId ?? `opt-${idx}`),
      kind: mapPermissionOptionKind(opt),
      name: String(opt?.label ?? opt?.name ?? opt?.id ?? `Option ${idx + 1}`),
      response: opt?.response && typeof opt.response === 'object' ? opt.response : undefined,
    }))

    const entry = {
      resolvers: [],
      settled: false,
      session: s,
    }
    this.pendingPermissions.set(requestId, entry)

    const p = new Promise((resolvePerm) => {
      entry.resolvers.push(resolvePerm)
    })

    s.queue.push({
      type: 'permission',
      id: requestId,
      action: String(params.title ?? params.toolName ?? params.description ?? 'ZCode action'),
      detail: JSON.stringify(params),
      evidence: JSON.stringify(params),
      cwd: s.cwd,
      changes: true,
      options: options.map(({ optionId, kind, name }) => ({ optionId, kind, name })),
      reply: (chosenId) => {
        const picked = options.find(o => o.optionId === chosenId)
        if (picked?.response) {
          this.settlePermission(requestId, picked.response)
        } else if (picked && (picked.kind === 'allow_once' || picked.kind === 'allow_always')) {
          this.settlePermission(requestId, { decision: 'allow' })
        } else {
          this.settlePermission(requestId, { decision: 'deny', reason: 'Denied by user' })
        }
      },
    })

    return p
  }

  onNotice(method, params = {}) {
    const sid = typeof params?.sessionId === 'string' ? params.sessionId : undefined
    const s = sid ? this.sessions.get(sid) : (this.sessions.size === 1 ? [...this.sessions.values()][0] : undefined)
    if (!s) return

    if (method === 'session/stateUpdated' || method === 'state.updated') {
      if (s.pendingCancel) return
      const snap = params.snapshot ?? params.patch ?? params
      const ctxUsage = snap?.runtime?.contextUsage
      const size = Number(ctxUsage?.size)
      const used = Number(ctxUsage?.used)
      if (Number.isFinite(size) && size > 0 && Number.isFinite(used) && used >= 0) {
        s.queue.push({ type: 'context', context: { used, size } })
      }
      return
    }

    if (method !== 'session/event') return
    const event = params.event && typeof params.event === 'object' ? params.event : params
    const type = typeof event?.type === 'string' ? event.type : ''
    const payload = event?.payload && typeof event.payload === 'object' ? event.payload : {}

    if (type === 'turn.started') {
      s.turnId = payload.turnId ?? event.turnId ?? s.turnId ?? `turn-${Date.now()}`
      s.turnActive = true
      return
    }
    if (type === 'model.streaming') {
      if (s.pendingCancel) return
      const kind = payload.kind
      if (kind === 'text_delta' && typeof payload.delta === 'string' && payload.delta !== '') {
        s.queue.push({ type: 'text', text: payload.delta })
      } else if (kind === 'reasoning_delta' && typeof payload.delta === 'string' && payload.delta !== '') {
        s.queue.push({ type: 'thought', text: payload.delta })
      } else if (kind === 'tool_input_start' || kind === 'tool_call') {
        const toolName = String(payload.toolName ?? 'tool')
        if (isMetaToolCall(toolName)) {
          s.queue.push({ type: 'status', text: `Discovering tool ${toolName}` })
        } else {
          s.queue.push({
            type: 'activity',
            name: toolName,
            input: payload.input,
            team: LOCAL_TEAM_TOOL_RE.test(toolName),
          })
        }
      }
      return
    }
    if (type === 'message.upserted' && payload.compactBoundary) {
      if (s.compacting) s.sawCompactionEvent = true
      s.queue.push({ type: 'compaction' })
      return
    }
    if (type === 'permission.resolved') {
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
      if (requestId) this.settlePermission(requestId, { decision: 'deny', reason: 'Resolved externally' })
      return
    }
    if (type === 'session.updated') {
      if (s.pendingCancel) return
      const windowSize = Number(payload.contextWindow)
      const usage = payload.usage && typeof payload.usage === 'object' ? payload.usage : null
      if (Number.isFinite(windowSize) && windowSize > 0 && usage) {
        const inputTokens = Number(usage.inputTokens ?? usage.input ?? 0)
        const outputTokens = Number(usage.outputTokens ?? usage.output ?? 0)
        const cacheReadTokens = Number(usage.cacheReadTokens ?? usage.cacheReadInputTokens ?? usage.cacheRead ?? 0)
        const cacheWriteTokens = Number(usage.cacheWriteTokens ?? usage.cacheCreationInputTokens ?? usage.cacheWrite ?? 0)
        s.queue.push({
          type: 'context',
          context: { used: inputTokens + cacheReadTokens + cacheWriteTokens, size: windowSize },
        })
        if (inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens > 0) {
          s.queue.push({
            type: 'usage',
            usage: {
              inputTokens: Math.max(0, inputTokens),
              outputTokens: Math.max(0, outputTokens),
              ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
              ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
            },
          })
        }
      }
      return
    }
    if (type === 'turn.completed') {
      const evTurnId = payload.turnId ?? event.turnId
      if (evTurnId && s.cancelledTurnIds.has(evTurnId)) {
        s.cancelledTurnIds.delete(evTurnId)
        return
      }
      const wasLocalCancel = s.pendingCancel
      s.turnId = undefined
      s.turnActive = false
      s.pendingCancel = false
      s.settleCancel()
      if (wasLocalCancel) return
      if (payload.resultType === 'cancelled') {
        s.queue.push({ type: 'error', code: 'ABORTED', message: 'Turn cancelled.' })
      } else {
        s.queue.push({ type: 'done' })
      }
      return
    }
    if (type === 'turn.failed') {
      const evTurnId = payload.turnId ?? event.turnId
      if (evTurnId && s.cancelledTurnIds.has(evTurnId)) {
        s.cancelledTurnIds.delete(evTurnId)
        return
      }
      const wasLocalCancel = s.pendingCancel
      s.turnId = undefined
      s.turnActive = false
      s.pendingCancel = false
      s.settleCancel()
      if (wasLocalCancel) return
      const msg = payload.error?.message ?? payload.message ?? payload.reason ?? 'ZCode turn failed'
      s.queue.push({ type: 'error', message: String(msg) })
    }
  }

  async listModels(extraEnv = {}, cwd) {
    const scratchDir = mkdtempSync(join(tmpdir(), 'omb-zcode-probe-'))
    const probeCwd = cwd || scratchDir
    try {
      chmodSync(scratchDir, 0o700)
      const peer = await this.ensurePeer({
        ...(extraEnv ?? {}),
        ZCODE_STORAGE_DIR: scratchDir,
        ZCODE_SESSION_DB_PATH: join(scratchDir, 'db.sqlite'),
      }, { isProbe: true })
      const created = await peer.request('session/create', {
        workspace: { workspaceKey: `local:${probeCwd}`, workspacePath: probeCwd },
        persistence: 'deferred',
        titleGenerationEnabled: false,
      }, { timeout: INIT_TIMEOUT_MS })
      return parseZcodeModels(created?.settings ?? null)
    } finally {
      this.dispose()
      try { rmSync(scratchDir, { recursive: true, force: true }) } catch (err) { debug('zcode scratch dir cleanup skipped', err) }
    }
  }

  async open({
    cwd,
    model,
    effort,
    mode = 'workspace-write',
    resumeId,
    resumeOnly = false,
    mcp,
    extraEnv,
  } = {}) {
    try {
      const peer = await this.ensurePeer(extraEnv)
      const isReadOnly = mode === 'read-only'
      const zcodeMode = zcodeModeFor(mode)
      const workspace = { workspaceKey: `local:${cwd}`, workspacePath: cwd }
      const modelRef = model && model !== 'default' ? parseZcodeModelRef(model) : null
      const mcpServers = mcp?.url && mcp?.token
        ? [{
            type: 'http',
            name: MCP_SERVER_NAME,
            url: mcp.url,
            headers: [{ name: 'Authorization', value: `Bearer ${mcp.token}` }],
            alwaysLoad: true,
          }]
        : undefined

      let snapshot
      let resumed = false
      if (resumeId) {
        try {
          snapshot = await peer.request('session/resume', {
            sessionId: resumeId,
            workspace,
            ...(effort ? { thoughtLevel: effort } : {}),
            ...(mcpServers ? { mcpServers } : {}),
          }, { timeout: START_TIMEOUT_MS })
          resumed = true
        } catch (err) {
          if (resumeOnly || !isNotFoundError(err)) {
            if (isNotFoundError(err)) {
              throw Object.assign(new Error(err?.message || 'ZCode session could not resume'), { code: 'LOCAL_AGENT_SESSION_LOST' })
            }
            throw err
          }
        }
      }
      if (!snapshot) {
        const basePayload = {
          workspace,
          persistence: 'deferred',
          ...(effort ? { thoughtLevel: effort } : {}),
          ...(mcpServers ? { mcpServers } : {}),
        }
        try {
          snapshot = await peer.request('session/create', {
            ...basePayload,
            ...(modelRef ? { model: modelRef } : {}),
          }, { timeout: START_TIMEOUT_MS })
        } catch (err) {
          if (modelRef && !effort && /reasoning level is required/i.test(String(err?.message ?? ''))) {
            snapshot = await peer.request('session/create', basePayload, { timeout: START_TIMEOUT_MS })
          } else {
            throw err
          }
        }
      }

      const sessionId = snapshot?.session?.id ?? snapshot?.session?.sessionId ?? snapshot?.sessionId
      if (!sessionId) {
        throw Object.assign(new Error('ZCode returned no session ID'), { code: 'LOCAL_AGENT_ERROR' })
      }

      try {
        await peer.request('session/setMode', { sessionId, mode: zcodeMode }, { timeout: CONTROL_TIMEOUT_MS })
      } catch (err) {
        if (err?.code !== -32601) debug('zcode session/setMode skipped', err)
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
        mode,
        resumed,
        dead: false,
        closed: false,
        turnId: undefined,
        turnActive: false,
        pendingCancel: false,
        compacting: false,
        sawCompactionEvent: false,
        cancelledTurnIds: new Set(),
        settledPermissions: new Map(),
        settleCancel,
        queue,
        send: async (text, images = [], { model: turnModel, effort: turnEffort, onBeforeSend } = {}) => {
          if (handle.closed || handle.dead || !this.peer) {
            throw Object.assign(new Error(`${this.spec.name} session closed`), { code: 'LOCAL_AGENT_EXIT' })
          }
          const effectiveRef = turnModel && turnModel !== 'default' ? parseZcodeModelRef(turnModel) : modelRef
          const effectiveEffort = turnEffort || effort
          const attachments = Array.isArray(images)
            ? images.map(img => ({
                type: 'image',
                mimeType: img.mimeType || 'image/png',
                data: img.data,
              }))
            : []
          handle.turnActive = true
          handle.pendingCancel = false
          onBeforeSend?.()
          try {
            return await this.peer.request('v4/command', {
              workspace,
              commandId: randomUUID(),
              clientId: 'omnimux-bots',
              sessionId,
              type: 'sendText',
              issuedAt: Date.now(),
              payload: {
                text: String(text ?? ''),
                ...(attachments.length > 0 ? { attachments } : {}),
                mode: zcodeMode,
                planEnabled: isReadOnly,
                ...(effectiveRef ? { model: effectiveRef } : {}),
                ...(effectiveEffort ? { thoughtLevel: effectiveEffort } : {}),
              },
            }, { timeout: START_TIMEOUT_MS })
          } catch (err) {
            handle.turnActive = false
            throw err
          }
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
          this.settleAllPermissionsDeny('Turn cancelled')
          if (!this.peer) return
          const tid = handle.turnId
          const settled = handle.turnActive ? waitCancelSettled(1500) : undefined
          await Promise.allSettled([
            this.peer.request('session/stop', { sessionId }, { timeout: 10_000 }),
            this.peer.request('v4/command', {
              workspace,
              commandId: randomUUID(),
              clientId: 'omnimux-bots',
              sessionId,
              type: 'stop',
              issuedAt: Date.now(),
              payload: {},
            }, { timeout: 10_000 }),
          ])
          if (settled) await settled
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
          settleCancel()
          this.settleAllPermissionsDeny('Session closed')
          if (this.peer) {
            void this.peer.request('session/close', { sessionId }, { timeout: 2_000 }).catch(err => debug('zcode session/close skipped', err))
          }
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
    return Boolean(handle?.pendingCancel)
  }

  dispose() {
    this.settleAllPermissionsDeny('ZCode disposed')
    for (const s of this.sessions.values()) {
      s.dead = true
      s.closed = true
      s.turnId = undefined
      s.turnActive = false
      s.pendingCancel = false
      s.settleCancel?.()
    }
    if (this.child) {
      terminateChild(this.child)
      this.child = undefined
    }
    this.peer?.close()
    this.peer = undefined
    this.sessions.clear()
  }
}
