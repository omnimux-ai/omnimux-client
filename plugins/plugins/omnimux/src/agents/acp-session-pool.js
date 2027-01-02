import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmError } from '@deepseek-ai/dsh-llm'
import {
  buildPromptForPlan,
  extractLatestSnapshotsMap,
  planAcpTurn,
  sha256Hex,
  utf8Bytes,
} from './acp-prompt-budget.js'
import { createAcpSessionStore } from './acp-session-store.js'

const DEFAULT_MAX_WORKERS = 8
const DEFAULT_CANCEL_ACK_TIMEOUT_MS = 1_500
const DEFAULT_IDLE_TIMEOUT_MS = 10 * 60_000

function nonNegInt(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.trunc(value)
    : undefined
}

function parseUsageUpdate(update) {
  if (!update || update.sessionUpdate !== 'usage_update') return null
  if (update._meta?.['cognition.ai/subagent_context']) return null
  const inputTokens = nonNegInt(
    update.inputTokens ?? update.promptTokens ?? update.input_tokens ?? update.prompt_tokens,
  )
  const outputTokens = nonNegInt(
    update.outputTokens ?? update.completionTokens ?? update.output_tokens ?? update.completion_tokens,
  )
  if (inputTokens === undefined || outputTokens === undefined) return null
  const usage = { inputTokens, outputTokens }
  const totalTokens = nonNegInt(update.totalTokens ?? update.total_tokens)
  if (totalTokens !== undefined) usage.totalTokens = totalTokens
  const cacheReadTokens = nonNegInt(update.cacheReadTokens ?? update.cache_read_tokens)
  if (cacheReadTokens !== undefined) usage.cacheReadTokens = cacheReadTokens
  const cacheWriteTokens = nonNegInt(update.cacheWriteTokens ?? update.cache_write_tokens)
  if (cacheWriteTokens !== undefined) usage.cacheWriteTokens = cacheWriteTokens
  const reasoningTokens = nonNegInt(update.reasoningTokens ?? update.reasoning_tokens)
  if (reasoningTokens !== undefined) usage.reasoningTokens = reasoningTokens
  return usage
}

function createWaitQueue() {
  const items = []
  const waiters = []
  let closed = false
  let failure = null

  return {
    push(item) {
      if (closed) return
      const waiter = waiters.shift()
      if (waiter) waiter.resolve({ value: item, done: false })
      else items.push(item)
    },
    end() {
      if (closed) return
      closed = true
      while (waiters.length > 0) waiters.shift().resolve({ value: undefined, done: true })
    },
    fail(error) {
      if (closed) return
      closed = true
      failure = error
      while (waiters.length > 0) waiters.shift().reject(error)
    },
    next() {
      if (items.length > 0) return Promise.resolve({ value: items.shift(), done: false })
      if (failure) return Promise.reject(failure)
      if (closed) return Promise.resolve({ value: undefined, done: true })
      return new Promise((resolve, reject) => waiters.push({ resolve, reject }))
    },
  }
}

function createPersistentClient(child, { name, maxProtocolBytes, protocolError }) {
  let nextId = 0
  let pendingText = ''
  let turnBytes = 0
  let closedError = null
  let activePrompt = null
  const pendingCalls = new Map()

  const failAll = (error) => {
    if (closedError) return
    closedError = error
    for (const entry of pendingCalls.values()) {
      entry.reject(error)
    }
    pendingCalls.clear()
    if (activePrompt) {
      activePrompt.queue.fail(error)
      activePrompt = null
    }
  }

  const send = (message) => {
    if (closedError) throw closedError
    if (!child.stdin?.writable) throw protocolError(name, 'closed its ACP input')
    const line = JSON.stringify({ jsonrpc: '2.0', ...message })
    if (Buffer.byteLength(line, 'utf8') > maxProtocolBytes) {
      throw new LlmError(name + ' request exceeds the ACP payload limit', 'INVALID_REQUEST')
    }
    child.stdin.write(line + '\n')
  }

  const handleFrame = (frame) => {
    if (frame?.jsonrpc !== '2.0') {
      failAll(protocolError(name))
      return
    }
    if (typeof frame.method === 'string') {
      if (frame.id !== undefined) {
        try {
          send(frame.method === 'session/request_permission'
            ? { id: frame.id, result: { outcome: { outcome: 'cancelled' } } }
            : { id: frame.id, error: { code: -32601, message: 'Unsupported client operation' } })
        } catch (error) {
          failAll(error instanceof LlmError ? error : protocolError(name, 'closed its ACP input'))
        }
      } else if (frame.method === 'session/update' && activePrompt) {
        activePrompt.queue.push(frame.params)
      }
      return
    }
    const entry = pendingCalls.get(frame.id)
    if (!entry) return
    pendingCalls.delete(frame.id)
    if (frame.error?.code === -32000) {
      entry.reject(new LlmError('Sign in to ' + name + ' before using this model', 'ACCOUNT_SIGN_IN_REQUIRED'))
      return
    }
    if (frame.error || !Object.hasOwn(frame, 'result')) {
      const err = protocolError(name, 'rejected an ACP request')
      err.rpcCode = frame.error?.code
      entry.reject(err)
      return
    }
    entry.resolve(frame.result)
  }

  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    if (closedError) return
    const chunkBytes = Buffer.byteLength(chunk, 'utf8')
    if (activePrompt) {
      turnBytes += chunkBytes
      if (turnBytes > maxProtocolBytes) {
        failAll(protocolError(name, 'ACP output exceeded its size limit'))
        return
      }
    }
    pendingText += chunk
    if (Buffer.byteLength(pendingText, 'utf8') > maxProtocolBytes) {
      failAll(protocolError(name, 'ACP output exceeded its size limit'))
      return
    }
    let newline
    while ((newline = pendingText.indexOf('\n')) >= 0) {
      const line = pendingText.slice(0, newline).trim()
      pendingText = pendingText.slice(newline + 1)
      if (!line) continue
      if (Buffer.byteLength(line, 'utf8') > maxProtocolBytes) {
        failAll(protocolError(name, 'ACP output exceeded its size limit'))
        return
      }
      let frame
      try {
        frame = JSON.parse(line)
      } catch {
        failAll(protocolError(name))
        return
      }
      handleFrame(frame)
    }
  })
  child.stdout.on('end', () => failAll(protocolError(name, 'exited before completing its ACP request')))
  child.stdout.on('error', (error) => {
    failAll(error instanceof LlmError ? error : protocolError(name, 'exited before completing its ACP request'))
  })

  const call = (method, params, { timeoutMs = 0, signal } = {}) => new Promise((resolve, reject) => {
    if (closedError) {
      reject(closedError)
      return
    }
    if (signal?.aborted) {
      reject(new LlmError(name + ' request was cancelled', 'ABORTED'))
      return
    }
    const id = ++nextId
    let timer = null
    const cleanup = () => {
      if (timer) clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      if (!pendingCalls.has(id)) return
      pendingCalls.delete(id)
      cleanup()
      reject(new LlmError(name + ' request was cancelled', 'ABORTED'))
    }
    pendingCalls.set(id, {
      resolve: (value) => {
        cleanup()
        resolve(value)
      },
      reject: (error) => {
        cleanup()
        reject(error)
      },
    })
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (!pendingCalls.has(id)) return
        pendingCalls.delete(id)
        cleanup()
        reject(new LlmError(name + ' did not respond in time', 'TIMEOUT'))
      }, timeoutMs)
      timer.unref?.()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      send({ id, method, params })
    } catch (error) {
      pendingCalls.delete(id)
      cleanup()
      reject(error)
    }
  })

  const beginPrompt = (sessionId, text, { timeoutMs = 0 } = {}) => {
    if (closedError) throw closedError
    const queue = createWaitQueue()
    const turn = { sessionId, queue, cancelled: false, settled: null }
    turnBytes = 0
    activePrompt = turn
    let timer = null
    const id = ++nextId
    const donePromise = new Promise((resolve, reject) => {
      pendingCalls.set(id, {
        resolve: (value) => {
          if (timer) clearTimeout(timer)
          if (activePrompt === turn) activePrompt = null
          queue.end()
          resolve(value)
        },
        reject: (error) => {
          if (timer) clearTimeout(timer)
          if (activePrompt === turn) activePrompt = null
          queue.fail(error)
          reject(error)
        },
      })
    })
    // Guard against unhandled rejection if the caller consumes via queue.next() only.
    donePromise.catch(() => undefined)
    turn.settled = donePromise

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const entry = pendingCalls.get(id)
        if (!entry) return
        pendingCalls.delete(id)
        entry.reject(new LlmError(name + ' did not respond in time', 'TIMEOUT'))
      }, timeoutMs)
      timer.unref?.()
    }

    try {
      send({ id, method: 'session/prompt', params: { sessionId, prompt: [{ type: 'text', text }] } })
    } catch (error) {
      if (timer) clearTimeout(timer)
      pendingCalls.delete(id)
      if (activePrompt === turn) activePrompt = null
      queue.fail(error)
      throw error
    }

    return {
      queue,
      settled: donePromise,
      cancel() {
        if (turn.cancelled || closedError) return
        turn.cancelled = true
        try {
          send({ method: 'session/cancel', params: { sessionId } })
        } catch (error) {
          debugLog('session/cancel write skipped', error?.code || error?.message)
        }
      },
    }
  }

  return {
    call,
    beginPrompt,
    fail(error) {
      failAll(error)
    },
    isClosed() {
      return closedError !== null
    },
  }
}

async function waitWithTimeout(promise, timeoutMs) {
  let timer = null
  try {
    return await Promise.race([
      promise.then(() => true, () => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function isWorkerAlive(worker) {
  return Boolean(
    worker
    && !worker.disposed
    && !worker.client.isClosed()
    && worker.child.exitCode === null
    && worker.child.signalCode === null,
  )
}

function debugLog(message, detail) {
  if (process.env.OMNIMUX_DEBUG) {
    console.debug(`[omnimux] acp-session-pool: ${message}`, detail ?? '')
  }
}

/**
 * Per-adapter persistent worker pool supporting stateful ACP delta turns,
 * idle recycling, LRU eviction, persisted session resume with budgeted handoff
 * fallback, pre-output cursor rollback, and process-group tree cleanup.
 */
export class AcpSessionPool {
  #spec
  #resolveCommand
  #spawnProcess
  #store
  #idleTimeoutMs
  #maxWorkers
  #cancelAckTimeoutMs
  #now
  #helpers
  #slots = new Map()
  #disposed = false
  #nextGeneration = 0
  #pruned = false

  constructor({
    spec,
    resolveCommand,
    spawnProcess = spawn,
    stateDir,
    idleTimeoutMs,
    maxWorkers = DEFAULT_MAX_WORKERS,
    cancelAckTimeoutMs = DEFAULT_CANCEL_ACK_TIMEOUT_MS,
    now = () => Date.now(),
    protocolHelpers,
  }) {
    this.#spec = spec
    this.#resolveCommand = resolveCommand
    this.#spawnProcess = spawnProcess
    this.#store = createAcpSessionStore({ stateDir, now })
    this.#idleTimeoutMs = Number.isInteger(idleTimeoutMs) && idleTimeoutMs > 0
      ? idleTimeoutMs
      : (spec?.cleanupPolicy?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS)
    this.#maxWorkers = Number.isInteger(maxWorkers) && maxWorkers > 0 ? maxWorkers : DEFAULT_MAX_WORKERS
    this.#cancelAckTimeoutMs = Number.isInteger(cancelAckTimeoutMs) && cancelAckTimeoutMs > 0
      ? cancelAckTimeoutMs
      : DEFAULT_CANCEL_ACK_TIMEOUT_MS
    this.#now = now
    this.#helpers = protocolHelpers
  }

  #getSlot(providerId, dshSessionId) {
    const slotKey = `${providerId}\0${dshSessionId}`
    let slot = this.#slots.get(slotKey)
    if (!slot) {
      slot = {
        slotKey,
        providerId,
        dshSessionId,
        generation: 0,
        disposed: false,
        queue: Promise.resolve(),
        worker: null,
        state: null,
        stateLoaded: false,
        idleTimer: null,
      }
      this.#slots.set(slotKey, slot)
    }
    return slot
  }

  #clearIdleTimer(slot) {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer)
      slot.idleTimer = null
    }
  }

  #armIdleTimer(slot, worker) {
    this.#clearIdleTimer(slot)
    if (this.#disposed || !isWorkerAlive(worker)) return
    const gen = worker.generation
    slot.idleTimer = setTimeout(() => {
      slot.idleTimer = null
      if (slot.worker?.generation === gen && !slot.worker.active) {
        void this.#stopSlotWorker(slot, { sendClose: true })
      }
    }, this.#idleTimeoutMs)
    slot.idleTimer.unref?.()
  }

  async #stopWorker(worker, { sendClose = false } = {}) {
    if (!worker || worker.stopping) return
    worker.stopping = true
    worker.disposed = true
    const { name } = this.#spec
    if (sendClose && worker.cliSessionId && !worker.client.isClosed()) {
      await waitWithTimeout(
        worker.client.call('session/close', { sessionId: worker.cliSessionId }, { timeoutMs: 500 }),
        600,
      )
    }
    worker.client.fail(this.#helpers.protocolError(name, 'ACP session closed'))
    try {
      await this.#helpers.stopChild(worker.child, worker.close, name)
    } catch (error) {
      debugLog('stopChild fallback warning', error?.message || error)
      this.#helpers.signalChildTree(worker.child, 'SIGKILL')
    } finally {
      if (worker.ephemeralCwd) {
        await rm(worker.ephemeralCwd, { recursive: true, force: true, maxRetries: 2 }).catch((error) => {
          if (error?.code !== 'ENOENT') debugLog('ephemeral cwd cleanup failed', error?.code || error?.message)
        })
      }
    }
  }

  async #stopSlotWorker(slot, options = {}) {
    this.#clearIdleTimer(slot)
    const worker = slot.worker
    if (!worker) return
    slot.worker = null
    await this.#stopWorker(worker, options)
  }

  #controlClient(worker, signal) {
    const timeoutMs = this.#helpers.START_TIMEOUT_MS
    return {
      call: (method, params, opts) => worker.client.call(method, params, {
        timeoutMs,
        signal,
        ...(opts && typeof opts === 'object' ? opts : {}),
      }),
    }
  }

  async #evictExcessIdleWorkers(keepSlotKey) {
    const live = []
    for (const slot of this.#slots.values()) {
      if (slot.worker && isWorkerAlive(slot.worker)) {
        live.push(slot)
      }
    }
    if (live.length <= this.#maxWorkers) return
    const candidates = live
      .filter((slot) => slot.slotKey !== keepSlotKey && !slot.disposed && !slot.worker.active)
      .sort((a, b) => a.worker.lastUsedAt - b.worker.lastUsedAt)
      .map((slot) => ({ slot, generation: slot.worker.generation }))
    let excess = live.length - this.#maxWorkers
    for (const { slot, generation } of candidates) {
      if (excess <= 0) break
      // Re-verify immediately before stopping so a worker that just began a turn is never killed mid-flight.
      if (slot.disposed || this.#slots.get(slot.slotKey) !== slot) continue
      if (slot.worker?.generation !== generation || slot.worker.active) continue
      excess -= 1
      await this.#stopSlotWorker(slot, { sendClose: true })
    }
  }

  async #spawnWorker(slot, command, signal) {
    const { name, args } = this.#spec
    this.#helpers.throwIfAborted(signal, name)
    if (typeof command?.bin !== 'string' || !command.bin) {
      throw new LlmError(name + ' is not installed', 'INVALID_CONFIG')
    }
    let ephemeralCwd = null
    let cwd = await this.#store.ensureWorkspaceDir(slot.providerId, slot.dshSessionId)
    if (!cwd) {
      ephemeralCwd = await mkdtemp(join(tmpdir(), 'omnimux-acp-'))
      cwd = await realpath(ephemeralCwd)
    }
    let worker = null
    try {
      this.#helpers.throwIfAborted(signal, name)
      const child = this.#spawnProcess(command.bin, args, {
        cwd,
        env: command.env,
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'ignore'],
      })
      const close = new Promise((resolve) => {
        child.once('exit', () => resolve(true))
        child.once('close', () => resolve(true))
      })
      const client = createPersistentClient(child, {
        name,
        maxProtocolBytes: this.#helpers.MAX_PROTOCOL_BYTES,
        protocolError: this.#helpers.protocolError,
      })
      child.on('error', () => client.fail(this.#helpers.protocolError(name, 'could not start its ACP session')))
      child.stdin.on('error', () => client.fail(this.#helpers.protocolError(name, 'closed its ACP input')))

      const gen = ++this.#nextGeneration
      worker = {
        generation: gen,
        child,
        close,
        client,
        cwd,
        ephemeralCwd,
        cliSessionId: null,
        session: null,
        agentCapabilities: {},
        currentModel: '',
        currentEffort: undefined,
        active: true,
        disposed: false,
        stopping: false,
        lastUsedAt: this.#now(),
      }
      child.once('exit', () => {
        if (slot.worker?.generation === gen) {
          this.#clearIdleTimer(slot)
          slot.worker = null
        }
        client.fail(this.#helpers.protocolError(name, 'exited before completing its ACP request'))
        if (ephemeralCwd && !worker.stopping) {
          void rm(ephemeralCwd, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined)
        }
      })

      const initialized = await client.call(
        'initialize',
        { protocolVersion: 1, clientCapabilities: {} },
        { timeoutMs: this.#helpers.START_TIMEOUT_MS, signal },
      )
      if (initialized?.protocolVersion !== 1) {
        throw this.#helpers.protocolError(name, 'does not support ACP version 1')
      }
      worker.agentCapabilities = initialized?.agentCapabilities && typeof initialized.agentCapabilities === 'object'
        ? initialized.agentCapabilities
        : {}
      return worker
    } catch (error) {
      if (worker) {
        await this.#stopWorker(worker)
      } else if (ephemeralCwd) {
        await rm(ephemeralCwd, { recursive: true, force: true, maxRetries: 2 }).catch(() => undefined)
      }
      throw error
    }
  }

  async #openNewSession(worker, sessionNewMeta, signal) {
    const baseParams = { cwd: worker.cwd, mcpServers: [] }
    let opened
    let usedMetaFallback = false
    try {
      opened = await worker.client.call(
        'session/new',
        sessionNewMeta ? { ...baseParams, _meta: sessionNewMeta } : baseParams,
        { timeoutMs: this.#helpers.START_TIMEOUT_MS, signal },
      )
    } catch (error) {
      const canFallbackWithoutMeta = Boolean(
        sessionNewMeta
        && !worker.client.isClosed()
        && !signal?.aborted
        && (error?.rpcCode === -32602 || error?.rpcCode === -32600),
      )
      if (!canFallbackWithoutMeta) {
        throw error
      }
      debugLog('session/new rejected _meta params, retrying without _meta', error?.message || error)
      usedMetaFallback = true
      opened = await worker.client.call('session/new', baseParams, {
        timeoutMs: this.#helpers.START_TIMEOUT_MS,
        signal,
      })
    }
    if (!this.#helpers.validId(opened?.sessionId)) {
      throw this.#helpers.protocolError(this.#spec.name)
    }
    worker.cliSessionId = opened.sessionId
    worker.session = await this.#helpers.applySafeMode(this.#controlClient(worker, signal), opened, this.#spec)
    worker.currentModel = ''
    worker.currentEffort = undefined
    return { usedMetaFallback }
  }

  async #tryResumeSession(worker, targetSessionId, signal, {
    expectedModel = '',
    expectedEffort = undefined,
    persistedModel = '',
    persistedEffort = '',
  } = {}) {
    const caps = worker.agentCapabilities ?? {}
    const canResume = this.#spec?.resumePreference === 'resume' || Boolean(caps?.session?.resume)
    const canLoad = Boolean(caps?.loadSession)
    const acceptResumed = async (resumed) => {
      const resolvedId = this.#helpers.validId(resumed?.sessionId) ? resumed.sessionId : targetSessionId
      const normalized = { ...(resumed && typeof resumed === 'object' ? resumed : {}), sessionId: resolvedId }
      const hasModes = Boolean(
        normalized.modes
        && (normalized.modes.currentModeId || Array.isArray(normalized.modes.availableModes)),
      )
      const hasModels = (Array.isArray(normalized.configOptions) && normalized.configOptions.length > 0)
        || (Array.isArray(normalized.models?.availableModels) && normalized.models.availableModels.length > 0)
      const matchesPersisted = persistedModel === expectedModel
        && (persistedEffort ?? '') === (expectedEffort ?? '')

      if (!hasModes && !hasModels) {
        if (this.#spec?.requireSafeMode === true || !matchesPersisted) return false
        worker.cliSessionId = resolvedId
        worker.session = normalized
        worker.currentModel = expectedModel
        worker.currentEffort = expectedEffort
        return true
      }

      const safeSession = await this.#helpers.applySafeMode(this.#controlClient(worker, signal), normalized, this.#spec)
      if (!hasModels) {
        if (!matchesPersisted) return false
        worker.cliSessionId = resolvedId
        worker.session = safeSession
        worker.currentModel = expectedModel
        worker.currentEffort = expectedEffort
        return true
      }
      worker.cliSessionId = resolvedId
      worker.session = safeSession
      worker.currentModel = ''
      worker.currentEffort = undefined
      return true
    }
    if (canResume) {
      try {
        const resumed = await worker.client.call(
          'session/resume',
          { sessionId: targetSessionId, cwd: worker.cwd, mcpServers: [] },
          { timeoutMs: this.#helpers.START_TIMEOUT_MS, signal },
        )
        if (await acceptResumed(resumed)) return { ok: true, poisoned: false }
      } catch (error) {
        if (error?.code === 'ACCOUNT_SIGN_IN_REQUIRED' || error?.code === 'ABORTED' || signal?.aborted) throw error
        if (error?.code === 'TIMEOUT') {
          debugLog('session/resume timed out, respawning for handoff', error?.message || error)
          return { ok: false, poisoned: true }
        }
        debugLog('session/resume failed, falling back', error?.message || error)
      }
    }
    if (canLoad) {
      try {
        const loaded = await worker.client.call(
          'session/load',
          { sessionId: targetSessionId, cwd: worker.cwd, mcpServers: [] },
          { timeoutMs: this.#helpers.START_TIMEOUT_MS, signal },
        )
        if (await acceptResumed(loaded)) return { ok: true, poisoned: false }
      } catch (error) {
        if (error?.code === 'ACCOUNT_SIGN_IN_REQUIRED' || error?.code === 'ABORTED' || signal?.aborted) throw error
        if (error?.code === 'TIMEOUT') {
          debugLog('session/load timed out, respawning for handoff', error?.message || error)
          return { ok: false, poisoned: true }
        }
        debugLog('session/load failed, falling back', error?.message || error)
      }
    }
    return { ok: false, poisoned: false }
  }

  async #applyModelAndEffort(worker, model, reasoningEffort, signal) {
    const control = this.#controlClient(worker, signal)
    let session = worker.session
    if (model && model !== worker.currentModel) {
      session = await this.#helpers.selectModel(control, session, this.#spec, model)
      worker.session = session
      worker.currentModel = model
      // Model changes can reset dependent reasoning option defaults.
      worker.currentEffort = undefined
    }
    if (reasoningEffort !== undefined && reasoningEffort !== worker.currentEffort) {
      session = await this.#helpers.selectReasoningEffort(control, session, this.#spec, reasoningEffort, model)
      worker.session = session
      worker.currentEffort = reasoningEffort
    }
  }

  async *streamTurn(options, resolveCommandFn = this.#resolveCommand) {
    const { name } = this.#spec
    if (this.#disposed) throw new LlmError(name + ' adapter is disposed', 'ABORTED')
    this.#helpers.throwIfAborted(options.signal, name)

    if (!this.#pruned) {
      this.#pruned = true
      void this.#store.pruneStale().catch(() => undefined)
    }

    const providerId = options.provider || this.#spec.providerId
    const dshSessionId = String(options.sessionId).trim()
    const slot = this.#getSlot(providerId, dshSessionId)
    const isCurrentSlot = () => !this.#disposed && !slot.disposed && this.#slots.get(slot.slotKey) === slot

    // Serialize overlapping requests for the same DSH session id.
    let releaseLock
    const prevQueue = slot.queue
    slot.queue = new Promise((resolve) => { releaseLock = resolve })
    await prevQueue.catch(() => undefined)

    let worker = null
    let promptHandle = null
    let sawOutput = false
    let finishedNormally = false
    let abortedBySignal = false
    let checkpoint = null
    let onAbort = null

    try {
      this.#helpers.throwIfAborted(options.signal, name)
      if (!isCurrentSlot()) throw new LlmError(name + ' adapter is disposed', 'ABORTED')
      this.#clearIdleTimer(slot)

      if (!slot.stateLoaded) {
        slot.state = await this.#store.load(providerId, dshSessionId)
        slot.stateLoaded = true
      }
      if (!isCurrentSlot()) throw new LlmError(name + ' adapter is disposed', 'ABORTED')

      checkpoint = slot.state ? structuredClone(slot.state) : null
      let plan = planAcpTurn({ state: slot.state, options, spec: this.#spec })
      let promptBuilt = buildPromptForPlan({ plan, spec: this.#spec, purpose: options.purpose })

      const command = await resolveCommandFn()
      this.#helpers.throwIfAborted(options.signal, name)
      if (!isCurrentSlot()) throw new LlmError(name + ' adapter is disposed', 'ABORTED')

      let reusedLive = false
      const openHandoffOnWorker = async (targetWorker) => {
        const { usedMetaFallback } = await this.#openNewSession(targetWorker, promptBuilt.sessionNewMeta, options.signal)
        if (usedMetaFallback) {
          promptBuilt = buildPromptForPlan({
            plan,
            spec: { ...this.#spec, systemPromptMeta: undefined },
            purpose: options.purpose,
          })
        }
      }

      if (plan.mode === 'delta' && isWorkerAlive(slot.worker) && slot.worker.cliSessionId === slot.state?.cliSessionId) {
        worker = slot.worker
        worker.active = true
        reusedLive = true
      } else if (plan.mode === 'delta' && slot.state?.cliSessionId) {
        await this.#stopSlotWorker(slot, { sendClose: false })
        worker = await this.#spawnWorker(slot, command, options.signal)
        if (!isCurrentSlot()) {
          await this.#stopWorker(worker)
          worker = null
          throw new LlmError(name + ' adapter is disposed', 'ABORTED')
        }
        slot.worker = worker
        const resumeResult = await this.#tryResumeSession(worker, slot.state.cliSessionId, options.signal, {
          expectedModel: options.model,
          expectedEffort: options.reasoningEffort,
          persistedModel: slot.state.modelId,
          persistedEffort: slot.state.reasoningEffort,
        })
        if (!resumeResult.ok) {
          if (resumeResult.poisoned) {
            await this.#stopSlotWorker(slot, { sendClose: false })
            worker = await this.#spawnWorker(slot, command, options.signal)
            if (!isCurrentSlot()) {
              await this.#stopWorker(worker)
              worker = null
              throw new LlmError(name + ' adapter is disposed', 'ABORTED')
            }
            slot.worker = worker
          }
          plan = {
            ...plan,
            mode: 'handoff',
            reason: resumeResult.poisoned ? 'resume-timeout' : 'resume-failed',
            deltaRecords: plan.records,
          }
          promptBuilt = buildPromptForPlan({ plan, spec: this.#spec, purpose: options.purpose })
          await openHandoffOnWorker(worker)
        }
      } else {
        await this.#stopSlotWorker(slot, { sendClose: true })
        worker = await this.#spawnWorker(slot, command, options.signal)
        if (!isCurrentSlot()) {
          await this.#stopWorker(worker)
          worker = null
          throw new LlmError(name + ' adapter is disposed', 'ABORTED')
        }
        slot.worker = worker
        await openHandoffOnWorker(worker)
      }

      // Align model & reasoning effort; if a reused live session refuses switching models in-place,
      // invalidate it and fall back cleanly to a fresh handoff session.
      try {
        await this.#applyModelAndEffort(worker, options.model, options.reasoningEffort, options.signal)
      } catch (error) {
        if (reusedLive
          && error instanceof LlmError
          && error.code === 'INVALID_RESPONSE'
          && !options.signal?.aborted
          && isCurrentSlot()) {
          await this.#stopSlotWorker(slot, { sendClose: true })
          worker = null
          plan = {
            ...plan,
            mode: 'handoff',
            reason: 'model-switch-reset',
            deltaRecords: plan.records,
          }
          promptBuilt = buildPromptForPlan({ plan, spec: this.#spec, purpose: options.purpose })
          worker = await this.#spawnWorker(slot, command, options.signal)
          if (!isCurrentSlot()) {
            await this.#stopWorker(worker)
            worker = null
            throw new LlmError(name + ' adapter is disposed', 'ABORTED')
          }
          slot.worker = worker
          await openHandoffOnWorker(worker)
          await this.#applyModelAndEffort(worker, options.model, options.reasoningEffort, options.signal)
        } else {
          throw error
        }
      }

      this.#helpers.throwIfAborted(options.signal, name)
      if (!isCurrentSlot()) throw new LlmError(name + ' adapter is disposed', 'ABORTED')

      promptHandle = worker.client.beginPrompt(worker.cliSessionId, promptBuilt.promptText, {
        timeoutMs: this.#helpers.PROMPT_TIMEOUT_MS,
      })
      let answer = ''
      let turnUsage = null
      onAbort = () => {
        abortedBySignal = true
        promptHandle?.cancel()
        promptHandle?.queue.fail(this.#helpers.abortError(name))
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      while (true) {
        const item = await promptHandle.queue.next()
        if (item.done) break
        const { sessionId: updatedSession, update } = item.value ?? {}
        if (updatedSession !== worker.cliSessionId) continue
        if (update?.sessionUpdate === 'agent_message_chunk'
          && update.content?.type === 'text'
          && typeof update.content.text === 'string'
          && update.content.text) {
          if (!sawOutput) {
            sawOutput = true
            yield { type: 'block-start', index: 0, blockType: 'text' }
          }
          answer += update.content.text
          yield { type: 'text-delta', index: 0, text: update.content.text }
        } else if (update?.sessionUpdate === 'usage_update') {
          const parsed = parseUsageUpdate(update)
          if (parsed) turnUsage = parsed
        }
      }
      const result = await promptHandle.settled
      if (abortedBySignal || options.signal?.aborted) {
        throw this.#helpers.abortError(name)
      }
      const reason = result?.stopReason
      if (reason === 'cancelled') throw new LlmError(name + ' cancelled the conversation', 'ABORTED')
      if (reason === 'refusal') throw new LlmError(name + ' refused the message', 'CONTENT_REFUSED')
      if (reason !== 'end_turn' && reason !== 'max_tokens') {
        throw this.#helpers.protocolError(name, 'did not complete the conversation')
      }
      if (!answer.trim()) throw new LlmError(name + ' returned no message text', 'EMPTY_RESPONSE')
      if (!isCurrentSlot()) throw new LlmError(name + ' adapter is disposed', 'ABORTED')

      const previousSnapshots = plan.mode === 'delta' && slot.state?.lastSentSnapshots
        ? slot.state.lastSentSnapshots
        : {}
      const updatedSnapshots = {
        ...previousSnapshots,
        ...extractLatestSnapshotsMap(plan.mode === 'delta' ? plan.deltaRecords : plan.records),
      }
      const nextState = {
        version: 1,
        providerId,
        dshSessionId,
        cliSessionId: worker.cliSessionId,
        modelId: options.model,
        reasoningEffort: options.reasoningEffort ?? '',
        systemPromptHash: plan.systemPromptHash,
        deliveredKeys: [...plan.allKeys, `assistant:${sha256Hex(answer)}`],
        lastSentSnapshots: updatedSnapshots,
        updatedAt: this.#now(),
      }
      await this.#store.save(providerId, dshSessionId, nextState)
      if (!isCurrentSlot()) {
        throw new LlmError(name + ' adapter is disposed', 'ABORTED')
      }
      slot.state = nextState
      worker.active = false
      worker.lastUsedAt = this.#now()
      this.#armIdleTimer(slot, worker)
      void this.#evictExcessIdleWorkers(slot.slotKey).catch((err) => debugLog('evict failed', err?.message || err))
      finishedNormally = true

      yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
      if (turnUsage) yield { type: 'usage', usage: turnUsage }
      yield { type: 'finish', reason: { kind: reason === 'max_tokens' ? 'max-tokens' : 'stop' } }
    } catch (error) {
      if (!finishedNormally) {
        const handle = promptHandle
        const activeWorker = worker
        promptHandle = null
        worker = null
        if (handle) {
          handle.cancel()
          await waitWithTimeout(handle.settled, this.#cancelAckTimeoutMs)
        }
        // Always retire the worker on any failure/rollback (including CONTENT_REFUSED and EMPTY_RESPONSE)
        // so the live CLI session can never stay out of sync with the rolled-back cursor.
        if (activeWorker && slot.worker === activeWorker) {
          await this.#stopSlotWorker(slot, { sendClose: false })
        } else if (activeWorker) {
          await this.#stopWorker(activeWorker)
        }
        if (!sawOutput && checkpoint !== undefined) {
          slot.state = checkpoint
        }
      }
      if (abortedBySignal || options.signal?.aborted) {
        throw this.#helpers.abortError(name)
      }
      throw error
    } finally {
      if (onAbort) options.signal?.removeEventListener('abort', onAbort)
      if (!finishedNormally) {
        const handle = promptHandle
        const activeWorker = worker
        promptHandle = null
        worker = null
        if (handle) {
          handle.cancel()
          await waitWithTimeout(handle.settled, this.#cancelAckTimeoutMs)
        }
        if (activeWorker && slot.worker === activeWorker) {
          await this.#stopSlotWorker(slot, { sendClose: false })
        } else if (activeWorker) {
          await this.#stopWorker(activeWorker)
        }
        if (!sawOutput && checkpoint !== undefined) {
          slot.state = checkpoint
        }
      }
      releaseLock()
    }
  }

  async stopSession(dshSessionId) {
    const key = String(dshSessionId ?? '').trim()
    if (!key) return
    const targets = []
    for (const [slotKey, slot] of this.#slots.entries()) {
      if (slot.dshSessionId === key) {
        slot.disposed = true
        targets.push(slot)
        this.#slots.delete(slotKey)
      }
    }
    await Promise.allSettled(targets.map((slot) => this.#stopSlotWorker(slot, { sendClose: true })))
  }

  async disposeSession(dshSessionId) {
    const key = String(dshSessionId ?? '').trim()
    if (!key) return
    const targets = []
    for (const [slotKey, slot] of this.#slots.entries()) {
      if (slot.dshSessionId === key) {
        slot.disposed = true
        targets.push(slot)
        this.#slots.delete(slotKey)
      }
    }
    await Promise.allSettled(targets.map(async (slot) => {
      await this.#stopSlotWorker(slot, { sendClose: true })
      await slot.queue.catch(() => undefined)
      await this.#store.delete(slot.providerId, slot.dshSessionId)
    }))
    // Also clean persisted state if no live slot existed in memory (e.g. cold restart delete).
    if (this.#spec?.providerId) {
      await this.#store.delete(this.#spec.providerId, key)
    }
  }

  async dispose() {
    this.#disposed = true
    const slots = [...this.#slots.values()]
    for (const slot of slots) slot.disposed = true
    this.#slots.clear()
    await Promise.allSettled(slots.map((slot) => this.#stopSlotWorker(slot, { sendClose: true })))
  }
}

export { utf8Bytes }
