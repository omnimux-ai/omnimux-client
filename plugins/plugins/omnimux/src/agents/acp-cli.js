import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import { buildPromptForPlan, planAcpTurn } from './acp-prompt-budget.js'
import { AcpSessionPool } from './acp-session-pool.js'
import { normalizeAcpReasoning } from './reasoning-efforts.js'

export const START_TIMEOUT_MS = 8_000
export const PROMPT_TIMEOUT_MS = 120_000
export const MAX_PROTOCOL_BYTES = 8 * 1024 * 1024
const MODEL_ENUMERATION_TTL_MS = 1_000

export function protocolError(name, detail = 'returned an invalid ACP response') {
  return new LlmError(name + ' ' + detail, 'INVALID_RESPONSE')
}

export function unknownModel(name) {
  return new LlmError('The selected model is no longer listed by ' + name, 'UNKNOWN_MODEL')
}

export function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)
}

function selectOption(result, category) {
  const options = Array.isArray(result?.configOptions) ? result.configOptions : []
  const selects = options.filter((option) => option?.type === 'select' && validId(option.id))
  return selects.find((option) => option.category === category)
    ?? selects.find((option) => option.id === category && option.category == null)
}

function selectThoughtOption(result) {
  return selectOption(result, 'thought_level') ?? selectOption(result, 'reasoning_effort')
}

function choices(option) {
  const rows = Array.isArray(option?.options) ? option.options : []
  return rows.flatMap((row) => Array.isArray(row?.options) ? row.options : [row])
}

function legacyMetaReasoning(meta) {
  if (!meta || typeof meta !== 'object' || meta.supportsReasoningEffort === false) return undefined
  if (!Array.isArray(meta.reasoningEfforts)) return undefined
  const entries = meta.reasoningEfforts
    .map((item) => {
      if (typeof item === 'string') return item
      if (!item || typeof item !== 'object') return null
      const id = item.value ?? item.id
      const name = item.label ?? item.name ?? id
      return id ? { id, name, ...(typeof item.description === 'string' ? { description: item.description } : {}) } : null
    })
    .filter(Boolean)
  const fallbackDefault = meta.reasoningEfforts.find((item) => item && typeof item === 'object' && item.default === true)
  const defaultEffort = typeof meta.reasoningEffort === 'string'
    ? meta.reasoningEffort
    : (fallbackDefault?.value ?? fallbackDefault?.id)
  return normalizeAcpReasoning(entries, defaultEffort)
}

export function selectableModels(session, spec) {
  const option = selectOption(session, 'model')
  const legacy = Array.isArray(session?.models?.availableModels) ? session.models.availableModels : []
  const legacyById = new Map()
  for (const row of legacy) {
    if (validId(row?.modelId) && !legacyById.has(row.modelId)) {
      legacyById.set(row.modelId, row)
    }
  }
  const thoughtOpt = selectThoughtOption(session)
  const thoughtChoices = choices(thoughtOpt)
    .filter((choice) => validId(choice?.value))
    .map((choice) => ({
      id: choice.value,
      name: choice.name ?? choice.label ?? choice.value,
      ...(typeof choice.description === 'string' && choice.description ? { description: choice.description } : {}),
    }))

  const rows = legacy.length > 0 && (!option || spec.legacyModelConfigId)
    ? legacy.map((row) => ({ id: row?.modelId, name: row?.name, meta: row?._meta }))
    : choices(option).map((row) => ({ id: row?.value, name: row?.name, meta: row?._meta }))

  const suffixEffortsByModel = new Map()
  if (thoughtChoices.length > 0 && legacyById.size > 0) {
    for (const { id } of rows) {
      if (!validId(id)) continue
      const matched = thoughtChoices.filter((choice) => legacyById.has(`${id}-${choice.id}`))
      if (matched.length > 0) suffixEffortsByModel.set(id, matched)
    }
  }
  const hasAnySuffixSplit = suffixEffortsByModel.size > 0

  const models = new Map()
  for (const { id, name, meta: rowMeta } of rows) {
    if (!validId(id) || models.has(id)) continue
    const displayName = validId(name) && name.length <= 256 ? name : id
    const legacyRow = legacyById.get(id)
    const meta = legacyRow?._meta ?? rowMeta
    let reasoning
    if (meta && typeof meta === 'object' && (meta.supportsReasoningEffort === false || Array.isArray(meta.reasoningEfforts))) {
      reasoning = legacyMetaReasoning(meta)
    } else if (hasAnySuffixSplit) {
      const matched = suffixEffortsByModel.get(id)
      if (matched && matched.length > 0) {
        const currentLegacyId = session?.models?.currentModelId
        const activeSuffix = typeof currentLegacyId === 'string' && currentLegacyId.startsWith(`${id}-`)
          ? currentLegacyId.slice(id.length + 1)
          : undefined
        const defaultEffort = activeSuffix && matched.some((item) => item.id === activeSuffix)
          ? activeSuffix
          : thoughtOpt?.currentValue
        reasoning = normalizeAcpReasoning(matched, defaultEffort)
      }
    } else if (thoughtChoices.length > 0) {
      reasoning = normalizeAcpReasoning(thoughtChoices, thoughtOpt?.currentValue)
    }
    models.set(id, {
      id,
      name: displayName,
      ...(reasoning ? { reasoning } : {}),
    })
  }
  return [...models.values()]
}

async function* readFrames(stdout, name) {
  stdout.setEncoding('utf8')
  let pending = ''
  let bytes = 0
  for await (const chunk of stdout) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > MAX_PROTOCOL_BYTES) throw protocolError(name, 'ACP output exceeded its size limit')
    pending += chunk
    let newline
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline).trim()
      pending = pending.slice(newline + 1)
      if (!line) continue
      let frame
      try {
        frame = JSON.parse(line)
      } catch {
        throw protocolError(name)
      }
      if (frame?.jsonrpc !== '2.0') throw protocolError(name)
      yield frame
    }
  }
}

function createClient(child, name) {
  const frames = readFrames(child.stdout, name)
  let nextId = 0
  let cancelled = false
  const send = (message) => {
    const line = JSON.stringify({ jsonrpc: '2.0', ...message })
    if (Buffer.byteLength(line) > MAX_PROTOCOL_BYTES) {
      throw new LlmError(name + ' request exceeds the ACP payload limit', 'INVALID_REQUEST')
    }
    child.stdin.write(line + '\n')
  }
  async function* request(method, params) {
    const id = ++nextId
    send({ id, method, params })
    while (true) {
      const { value: frame, done } = await frames.next()
      if (done) throw protocolError(name, 'exited before completing its ACP request')
      if (typeof frame.method === 'string') {
        if (frame.id !== undefined) {
          send(frame.method === 'session/request_permission'
            ? { id: frame.id, result: { outcome: { outcome: 'cancelled' } } }
            : { id: frame.id, error: { code: -32601, message: 'Unsupported client operation' } })
        } else if (frame.method === 'session/update') {
          yield frame.params
        }
      } else if (frame.id === id) {
        if (frame.error?.code === -32000) {
          throw new LlmError('Sign in to ' + name + ' before using this model', 'ACCOUNT_SIGN_IN_REQUIRED')
        }
        if (frame.error || !Object.hasOwn(frame, 'result')) throw protocolError(name, 'rejected an ACP request')
        return frame.result
      }
    }
  }
  // Discard unsolicited updates while initializing or selecting configuration.
  async function call(method, params) {
    const operation = request(method, params)
    let message = await operation.next()
    while (!message.done) message = await operation.next()
    return message.value
  }
  return {
    call,
    request,
    cancel(sessionId) {
      if (cancelled || !child.stdin.writable) return
      cancelled = true
      send({ method: 'session/cancel', params: { sessionId } })
    },
  }
}

export function abortError(name) {
  return new LlmError(name + ' request was cancelled', 'ABORTED')
}

export function throwIfAborted(signal, name) {
  if (signal?.aborted) throw abortError(name)
}

async function waitClosed(close, ms) {
  let timer
  try {
    return await Promise.race([close, new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), ms)
    })])
  } finally {
    clearTimeout(timer)
  }
}

export function signalChildTree(child, signal) {
  if (process.platform !== 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
    try {
      process.kill(-child.pid, signal)
      return
    } catch (error) {
      if (error?.code === 'ESRCH' && (child.exitCode !== null || child.signalCode !== null)) return
      if (process.env.OMNIMUX_DEBUG) {
        console.debug('[omnimux] acp process-group signal fallback:', error?.code || 'error')
      }
    }
  }
  child.kill(signal)
}

export async function stopChild(child, exited, name) {
  try {
    child.stdin.end()
    if (await waitClosed(exited, 150)) {
      if (process.platform !== 'win32' && Number.isInteger(child.pid) && child.pid > 0) {
        signalChildTree(child, 'SIGTERM')
      }
      return
    }
    signalChildTree(child, 'SIGTERM')
    if (await waitClosed(exited, 250)) return
    signalChildTree(child, 'SIGKILL')
    if (!await waitClosed(exited, 500)) {
      throw protocolError(name, 'did not stop after its ACP session ended')
    }
  } finally {
    child.stdin.destroy()
    child.stdout.destroy()
  }
}

async function setConfigOption(client, sessionId, configId, value, name, label) {
  const result = await client.call('session/set_config_option', { sessionId, configId, value })
  const actual = Array.isArray(result?.configOptions)
    ? result.configOptions.find((option) => option?.id === configId)?.currentValue
    : undefined
  if (actual !== value) throw protocolError(name, 'did not apply the selected ' + label)
  return result.configOptions
}

// Legacy session/set_model and session/set_mode methods acknowledge a successful write with an object.
function acknowledged(result, field, value) {
  return result !== null && typeof result === 'object' && !Array.isArray(result)
    && (!Object.hasOwn(result, field) || result[field] === value)
}

export async function applySafeMode(client, session, spec) {
  const { safeModes = [], requireSafeMode, name } = spec
  if (!safeModes.length && !requireSafeMode) return session
  const option = selectOption(session, 'mode')
  if (option) {
    if (safeModes.includes(option.currentValue)) return session
    const mode = safeModes.find((id) => choices(option).some((choice) => choice?.value === id))
    if (mode) {
      const configOptions = await setConfigOption(client, session.sessionId, option.id, mode, name, 'mode')
      return { ...session, configOptions }
    }
  } else {
    const { currentModeId, availableModes } = session.modes ?? {}
    if (safeModes.includes(currentModeId)) return session
    const mode = Array.isArray(availableModes)
      ? safeModes.find((id) => availableModes.some((candidate) => candidate?.id === id))
      : undefined
    if (mode) {
      const result = await client.call('session/set_mode', { sessionId: session.sessionId, modeId: mode })
      if (!acknowledged(result, 'currentModeId', mode)) throw protocolError(name, 'did not apply the selected mode')
      return { ...session, modes: { ...session.modes, currentModeId: mode } }
    }
  }
  if (requireSafeMode) {
    throw new LlmError(name + ' did not offer a text-only session mode', 'UNSUPPORTED_OPTION')
  }
  return session
}

async function* withAcpSession({ bin, env, signal, spawnProcess = spawn }, spec, run) {
  const { args, name } = spec
  throwIfAborted(signal, name)
  if (typeof bin !== 'string' || !bin) throw new LlmError(name + ' is not installed', 'INVALID_CONFIG')
  let cwd
  let child
  let close
  let client
  let sessionId
  let timer
  let interrupted
  let closing = false
  const interrupt = (error) => {
    if (interrupted || closing) return
    interrupted = error
    if (sessionId) client.cancel(sessionId)
    child.stdout.destroy(interrupted)
  }
  const abort = () => interrupt(abortError(name))
  const armTimeout = (ms) => {
    clearTimeout(timer)
    timer = setTimeout(() => interrupt(new LlmError(name + ' did not respond in time', 'TIMEOUT')), ms)
  }
  try {
    cwd = await mkdtemp(join(tmpdir(), 'omnimux-acp-'))
    const sessionCwd = await realpath(cwd)
    throwIfAborted(signal, name)
    child = spawnProcess(bin, args, {
      cwd: sessionCwd,
      env,
      detached: process.platform !== 'win32',
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    close = new Promise((resolve) => {
      child.once('exit', () => resolve(true))
      child.once('close', () => resolve(true))
    })
    child.on('error', () => interrupt(protocolError(name, 'could not start its ACP session')))
    child.stdin.on('error', () => interrupt(protocolError(name, 'closed its ACP input')))
    client = createClient(child, name)
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    armTimeout(START_TIMEOUT_MS)
    const initialized = await client.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    })
    if (initialized?.protocolVersion !== 1) throw protocolError(name, 'does not support ACP version 1')
    const session = await client.call('session/new', { cwd: sessionCwd, mcpServers: [] })
    if (!validId(session?.sessionId)) throw protocolError(name)
    sessionId = session.sessionId
    const configured = await applySafeMode(client, session, spec)
    armTimeout(PROMPT_TIMEOUT_MS)
    return yield* run(client, configured)
  } catch (error) {
    if (interrupted) throw interrupted
    if (error instanceof LlmError) throw error
    throw protocolError(name, 'could not complete its ACP session')
  } finally {
    closing = true
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    try {
      try {
        if (child) await stopChild(child, close, name)
      } finally {
        if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 2 })
      }
    } catch (error) {
      if (error instanceof LlmError) throw error
      throw protocolError(name, 'could not clean up its temporary ACP session')
    }
  }
}

/** An ACP session may initialize before the CLI proves account or model access. */
export async function probeAcpCliSession(launch, spec) {
  try {
    const probe = withAcpSession(launch, spec, async function* (_client, session) {
      return selectableModels(session, spec)
    })
    const models = (await probe.next()).value
    return { models, authState: models.length ? 'signed-in' : 'unknown' }
  } catch (error) {
    const authState = error?.code === 'ACCOUNT_SIGN_IN_REQUIRED' ? 'signed-out' : 'unknown'
    return { models: [], authState }
  }
}

function textPrompt(options, spec, { legacyEphemeralFormat = true } = {}) {
  const plan = planAcpTurn({ state: null, options: { ...options, sessionId: undefined }, spec })
  return buildPromptForPlan({ plan, spec, purpose: options.purpose, legacyEphemeralFormat }).promptText
}

export async function selectModel(client, session, spec, model) {
  if (!selectableModels(session, spec).some(({ id }) => id === model)) throw unknownModel(spec.name)
  const selector = selectOption(session, 'model')
  const configId = selector?.id ?? spec.legacyModelConfigId
  if (configId) {
    const configOptions = await setConfigOption(client, session.sessionId, configId, model, spec.name, 'model')
    // Model changes can update dependent session options, including mode.
    const mode = selectOption(session, 'mode')
    if (mode && spec.safeModes?.includes(mode.currentValue)) {
      const current = configOptions.find((option) => option?.id === mode.id)?.currentValue
      if (!spec.safeModes.includes(current)) throw protocolError(spec.name, 'changed its text-only session mode')
    }
    return { ...session, configOptions }
  }
  if (session.models?.currentModelId === model) return session
  const result = await client.call('session/set_model', { sessionId: session.sessionId, modelId: model })
  if (!acknowledged(result, 'currentModelId', model)) throw protocolError(spec.name, 'did not apply the selected model')
  return { ...session, models: { ...session.models, currentModelId: model } }
}

export async function selectReasoningEffort(client, session, spec, reasoningEffort, model = '') {
  if (reasoningEffort === undefined) return session
  if (!validId(reasoningEffort)) {
    throw new LlmError(spec.name + ' does not support reasoning effort', 'UNSUPPORTED_REASONING_EFFORT')
  }
  const thoughtOpt = selectThoughtOption(session)
  const supportedByOption = choices(thoughtOpt).some((choice) => choice?.value === reasoningEffort)
  const selectedModelEntry = model ? selectableModels(session, spec).find((entry) => entry.id === model) : undefined
  const supportedByModel = !model || !selectedModelEntry
    ? true
    : Boolean(selectedModelEntry.reasoning?.efforts.some((effort) => effort.id === reasoningEffort))
  if (!thoughtOpt || !supportedByOption || !supportedByModel) {
    throw new LlmError(
      spec.name + ' does not support reasoning effort "' + reasoningEffort + '"',
      'UNSUPPORTED_REASONING_EFFORT',
    )
  }
  if (thoughtOpt.currentValue === reasoningEffort) return session
  const configOptions = await setConfigOption(client, session.sessionId, thoughtOpt.id, reasoningEffort, spec.name, 'reasoning effort')
  const mode = selectOption(session, 'mode')
  if (mode && spec.safeModes?.includes(mode.currentValue)) {
    const current = configOptions.find((option) => option?.id === mode.id)?.currentValue
    if (!spec.safeModes.includes(current)) throw protocolError(spec.name, 'changed its text-only session mode')
  }
  return { ...session, configOptions }
}

async function* promptAcp(client, session, spec, model, text, reasoningEffort) {
  const { sessionId } = session
  let activeSession = session
  if (model !== '') activeSession = await selectModel(client, activeSession, spec, model)
  if (reasoningEffort !== undefined) {
    activeSession = await selectReasoningEffort(client, activeSession, spec, reasoningEffort, model)
  }
  const prompt = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  let answer = ''
  let response
  try {
    response = await prompt.next()
    while (!response.done) {
      const { sessionId: updatedSession, update } = response.value ?? {}
      if (updatedSession === sessionId && update?.sessionUpdate === 'agent_message_chunk'
        && update.content?.type === 'text' && typeof update.content.text === 'string' && update.content.text) {
        if (!answer) yield { type: 'block-start', index: 0, blockType: 'text' }
        answer += update.content.text
        yield { type: 'text-delta', index: 0, text: update.content.text }
      }
      response = await prompt.next()
    }
  } finally {
    if (!response?.done) {
      client.cancel(sessionId)
      await prompt.return()
    }
  }
  const reason = response.value?.stopReason
  const { name } = spec
  if (reason === 'cancelled') throw new LlmError(name + ' cancelled the conversation', 'ABORTED')
  if (reason === 'refusal') throw new LlmError(name + ' refused the message', 'CONTENT_REFUSED')
  if (reason !== 'end_turn' && reason !== 'max_tokens') throw protocolError(name, 'did not complete the conversation')
  if (!answer.trim()) throw new LlmError(name + ' returned no message text', 'EMPTY_RESPONSE')
  yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
  return { kind: reason === 'max_tokens' ? 'max-tokens' : 'stop' }
}

/** One-shot local text can use the CLI default when no model is explicitly saved. */
export async function runAcpCliText(launch, spec, { model = '', prompt, system }) {
  const text = textPrompt({
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
  }, spec, { legacyEphemeralFormat: true })
  const reply = withAcpSession(launch, spec, (client, session) => promptAcp(client, session, spec, model, text))
  let answer = ''
  for await (const chunk of reply) {
    if (chunk.type === 'block-end') answer = chunk.block.text
  }
  return answer.trim()
}

function positiveContextWindow(value) {
  return Number.isInteger(value) && value >= 1 ? value : undefined
}

function modelInfo(provider, { id, name, reasoning, contextWindow }, spec, includeContext = false) {
  const resolvedContextWindow = includeContext
    ? (positiveContextWindow(contextWindow) ?? positiveContextWindow(spec?.defaultContextWindow))
    : undefined
  return {
    provider,
    id,
    name: name || id,
    inputModalities: ['text'],
    ...(resolvedContextWindow ? { context: { contextWindow: resolvedContextWindow } } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

const POOL_PROTOCOL_HELPERS = Object.freeze({
  MAX_PROTOCOL_BYTES,
  START_TIMEOUT_MS,
  PROMPT_TIMEOUT_MS,
  protocolError,
  unknownModel,
  abortError,
  throwIfAborted,
  validId,
  selectableModels,
  applySafeMode,
  selectModel,
  selectReasoningEffort,
  signalChildTree,
  stopChild,
})

export class AcpCliAdapter extends LlmAdapter {
  #modelEnumeration
  #pool
  #poolOptions

  constructor({
    spec,
    listModels,
    resolveCommand,
    spawnProcess,
    stateDir,
    idleTimeoutMs,
    maxWorkers,
    cancelAckTimeoutMs,
    poolNow,
    now = () => performance.now(),
  }) {
    super()
    this.spec = spec
    this.readModels = listModels
    this.resolveCommand = resolveCommand
    this.spawnProcess = spawnProcess
    this.now = now
    this.#poolOptions = {
      spec,
      resolveCommand: () => this.resolveCommand(),
      spawnProcess: spawnProcess ?? spawn,
      stateDir,
      idleTimeoutMs,
      maxWorkers,
      cancelAckTimeoutMs,
      now: poolNow ?? (() => Date.now()),
      protocolHelpers: POOL_PROTOCOL_HELPERS,
    }
  }

  #ensurePool() {
    if (!this.#pool) {
      this.#pool = new AcpSessionPool(this.#poolOptions)
    }
    return this.#pool
  }

  async stopSession(sessionId) {
    if (this.#pool) await this.#pool.stopSession(sessionId)
  }

  async disposeSession(sessionId) {
    if (this.#pool) await this.#pool.disposeSession(sessionId)
  }

  async dispose() {
    if (this.#pool) await this.#pool.dispose()
  }

  providerInfo(provider) {
    return { id: provider, name: this.spec.name }
  }

  async listModels(provider) {
    // DSH follows each list request with one resolve per advertised model.
    // Install a new scope up front so an older read cannot restore withdrawn entries.
    const enumeration = { provider, expiresAt: 0, entries: new Map() }
    this.#modelEnumeration = enumeration
    const rawModels = await this.readModels()
    const models = rawModels.map((model) => modelInfo(provider, model, this.spec, false))
    enumeration.entries = new Map(rawModels.map((entry) => [entry.id, entry]))
    enumeration.expiresAt = this.now() + MODEL_ENUMERATION_TTL_MS
    return models
  }

  async resolveModel(provider, model, signal) {
    const { name } = this.spec
    throwIfAborted(signal, name)
    const enumeration = this.#modelEnumeration
    const entries = enumeration?.provider === provider && enumeration?.expiresAt > this.now()
      ? enumeration.entries
      : undefined
    const listedEntry = entries?.get(model)
    entries?.delete(model)
    const match = listedEntry === undefined
      ? (await this.readModels()).find(({ id }) => id === model)
      : listedEntry
    throwIfAborted(signal, name)
    if (!match) throw unknownModel(name)
    return modelInfo(provider, match, this.spec, true)
  }

  async *stream(options) {
    const { name } = this.spec
    throwIfAborted(options.signal, name)
    if (!validId(options.model)) throw unknownModel(name)
    const plan = planAcpTurn({ state: null, options, spec: this.spec })
    if (plan.mode !== 'ephemeral') {
      yield* this.#ensurePool().streamTurn(options, () => this.resolveCommand())
      return
    }
    const { promptText } = buildPromptForPlan({
      plan,
      spec: this.spec,
      purpose: options.purpose,
      legacyEphemeralFormat: !options.purpose && !options.sessionId,
    })
    const command = await this.resolveCommand()
    const reason = yield* withAcpSession({ ...command, signal: options.signal, spawnProcess: this.spawnProcess }, this.spec,
      (client, session) => promptAcp(client, session, this.spec, options.model, promptText, options.reasoningEffort))
    yield { type: 'finish', reason }
  }
}
