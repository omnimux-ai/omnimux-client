import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'

export const QWEN_CLI_PROVIDER = 'qwen-cli'

const START_TIMEOUT_MS = 8_000
const PROMPT_TIMEOUT_MS = 120_000
const MAX_PROTOCOL_BYTES = 8 * 1024 * 1024
const QWEN_ARGS = ['--acp', '--chat-recording=false', '--safe-mode', '--approval-mode=plan', '--max-tool-calls=0']

function protocolError(message = 'Qwen Code returned an invalid ACP response') {
  return new LlmError(message, 'INVALID_RESPONSE')
}

function validId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096
    && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value)
}

function selectableModels(session) {
  const modelOption = Array.isArray(session?.configOptions)
    ? session.configOptions.find((option) => option?.id === 'model')
    : undefined
  const rows = Array.isArray(session?.models?.availableModels)
    ? session.models.availableModels.map((row) => ({ id: row?.modelId, name: row?.name }))
    : (Array.isArray(modelOption?.options) ? modelOption.options : []).flatMap((option) =>
        Array.isArray(option?.options) ? option.options : [option])
      .map((option) => ({ id: option?.value, name: option?.name }))
  const models = new Map()
  for (const { id, name } of rows) {
    if (!validId(id) || models.has(id)) continue
    const displayName = validId(name) && name.length <= 256 ? name : id
    models.set(id, { id, name: displayName })
  }
  return [...models.values()]
}

async function* readFrames(stdout) {
  stdout.setEncoding('utf8')
  let pending = ''
  let bytes = 0
  for await (const chunk of stdout) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > MAX_PROTOCOL_BYTES) throw protocolError('Qwen Code ACP output exceeded its size limit')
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
        throw protocolError()
      }
      if (frame?.jsonrpc !== '2.0') throw protocolError()
      yield frame
    }
  }
}

function createClient(child) {
  const frames = readFrames(child.stdout)
  let nextId = 0
  const send = (message) => {
    const line = JSON.stringify({ jsonrpc: '2.0', ...message })
    if (Buffer.byteLength(line) > MAX_PROTOCOL_BYTES) {
      throw new LlmError('Qwen Code request exceeds the ACP payload limit', 'INVALID_REQUEST')
    }
    child.stdin.write(line + '\n')
  }
  async function* request(method, params) {
    const id = ++nextId
    send({ id, method, params })
    while (true) {
      const { value: frame, done } = await frames.next()
      if (done) throw protocolError('Qwen Code exited before completing its ACP request')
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
          throw new LlmError('Sign in to Qwen Code before using this model', 'ACCOUNT_SIGN_IN_REQUIRED')
        }
        if (frame.error || !Object.hasOwn(frame, 'result')) throw protocolError('Qwen Code rejected an ACP request')
        return frame.result
      }
    }
  }
  // Ignore unsolicited updates while initializing or switching the model.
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
      if (child.stdin.writable) send({ method: 'session/cancel', params: { sessionId } })
    },
  }
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw new LlmError('Qwen Code request was cancelled', 'ABORTED')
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

async function stopChild(child, close) {
  child.stdin.end()
  if (await waitClosed(close, 150)) return
  child.kill('SIGTERM')
  if (await waitClosed(close, 250)) return
  child.kill('SIGKILL')
  if (!await waitClosed(close, 500)) {
    child.stdin.destroy()
    child.stdout.destroy()
    throw protocolError('Qwen Code did not stop after its ACP session ended')
  }
}

async function* withQwenSession({ bin, env, signal, spawnProcess = spawn }, run) {
  throwIfAborted(signal)
  if (typeof bin !== 'string' || !bin) throw new LlmError('Qwen Code is not installed', 'INVALID_CONFIG')
  let cwd
  let child
  let close
  let client
  let sessionId
  let timer
  let interrupted
  const interrupt = (error) => {
    if (interrupted) return
    interrupted = error
    if (sessionId) client.cancel(sessionId)
    child?.stdout.destroy(interrupted)
  }
  const abort = () => interrupt(new LlmError('Qwen Code request was cancelled', 'ABORTED'))
  const armTimeout = (ms) => {
    clearTimeout(timer)
    timer = setTimeout(() => interrupt(new LlmError('Qwen Code did not respond in time', 'TIMEOUT')), ms)
  }
  try {
    cwd = await mkdtemp(join(tmpdir(), 'omnimux-qwen-'))
    throwIfAborted(signal)
    child = spawnProcess(bin, QWEN_ARGS, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    close = new Promise((resolve) => { child.once('close', () => resolve(true)) })
    child.on('error', () => interrupt(protocolError('Qwen Code could not start its ACP session')))
    child.stdin.on('error', () => interrupt(protocolError('Qwen Code closed its ACP input')))
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    armTimeout(START_TIMEOUT_MS)
    client = createClient(child)
    const initialized = await client.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
    })
    if (initialized?.protocolVersion !== 1) throw protocolError('Qwen Code does not support ACP version 1')
    const session = await client.call('session/new', { cwd, mcpServers: [] })
    if (!validId(session?.sessionId)) throw protocolError()
    sessionId = session.sessionId
    armTimeout(PROMPT_TIMEOUT_MS)
    return yield* run(client, session)
  } catch (error) {
    if (interrupted) throw interrupted
    if (error instanceof LlmError) throw error
    throw protocolError('Qwen Code could not complete its ACP session')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
    try {
      if (child) await stopChild(child, close)
      if (cwd) await rm(cwd, { recursive: true, force: true, maxRetries: 2 })
    } catch (error) {
      if (error instanceof LlmError) throw error
      throw protocolError('Qwen Code could not clean up its temporary ACP session')
    }
  }
}

/** Read the authenticated CLI's selectable routes and discard its raw ACP data. */
export async function probeQwenCliModels({ bin, env, spawnProcess }) {
  try {
    const probe = withQwenSession({ bin, env, spawnProcess }, async function* (_client, session) {
      return selectableModels(session)
    })
    return (await probe.next()).value
  } catch {
    // Missing, signed-out, incompatible, and failed probes authorize no model.
    return []
  }
}

function textPrompt(options) {
  // An ordinary DSH turn carries optional tool schemas. An explicit tool
  // requirement or advanced generation control cannot be applied through ACP.
  if (options.reasoningEffort !== undefined || options.temperature !== undefined
    || options.maxTokens !== undefined || options.stop?.length
    || (options.toolChoice !== undefined && !['auto', 'none'].includes(options.toolChoice))) {
    throw new LlmError('Qwen Code supports plain text conversation controls only', 'UNSUPPORTED_OPTION')
  }
  const history = []
  if (options.system) history.push({ role: 'system', text: options.system })
  for (const message of options.messages) {
    const parts = []
    for (const block of message.content) {
      if (block.type === 'text') parts.push(block.text)
      else if (block.type !== 'reasoning' && block.type !== 'tool-addition' && block.type !== 'tool-removal') {
        throw new LlmError('Qwen Code supports text messages only', 'UNSUPPORTED_CONTENT')
      }
    }
    if (parts.length) history.push({ role: message.role, text: parts.join('\n') })
  }
  if (!history.some(({ role }) => role === 'user')) {
    throw new LlmError('Qwen Code requires a user message', 'INVALID_REQUEST')
  }
  return 'Answer the final user message in text without using tools. The JSON contains the preceding conversation and its message roles.\n'
    + JSON.stringify(history)
}

async function* promptQwen(client, session, model, text) {
  if (!selectableModels(session).some(({ id }) => id === model)) {
    throw new LlmError('The selected model is no longer listed by Qwen Code', 'UNKNOWN_MODEL')
  }
  const sessionId = session.sessionId
  const selected = await client.call('session/set_config_option', { sessionId, configId: 'model', value: model })
  const activeModel = Array.isArray(selected?.configOptions)
    ? selected.configOptions.find((option) => option?.id === 'model')?.currentValue
    : undefined
  if (activeModel !== model) throw protocolError('Qwen Code did not apply the selected model')
  const prompt = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
  let answer = ''
  let response = await prompt.next()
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
  const reason = response.value?.stopReason
  if (reason === 'cancelled') throw new LlmError('Qwen Code cancelled the conversation', 'ABORTED')
  if (reason === 'refusal') throw new LlmError('Qwen Code refused the message', 'CONTENT_REFUSED')
  if (reason !== 'end_turn' && reason !== 'max_tokens') throw protocolError('Qwen Code did not complete the conversation')
  if (!answer.trim()) throw new LlmError('Qwen Code returned no message text', 'EMPTY_RESPONSE')
  yield { type: 'block-end', index: 0, block: { type: 'text', text: answer } }
  return { kind: reason === 'max_tokens' ? 'max-tokens' : 'stop' }
}

/** Run a saved ACP model directly without registering a Host model provider. */
export async function runQwenCliText(launch, { model, prompt, system, maxTokens }) {
  const text = textPrompt({
    system,
    maxTokens,
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
  })
  const reply = withQwenSession(launch, (client, session) => promptQwen(client, session, model, text))
  let answer = ''
  for await (const chunk of reply) {
    if (chunk.type === 'block-end') answer = chunk.block.text
  }
  return answer.trim()
}

export class QwenCliAdapter extends LlmAdapter {
  constructor({ listModels, resolveCommand, spawnProcess }) {
    super()
    this.readModels = listModels
    this.resolveCommand = resolveCommand
    this.spawnProcess = spawnProcess
  }

  providerInfo(provider) {
    return { id: provider, name: 'Qwen Code' }
  }

  async listModels(provider) {
    return (await this.readModels()).map(({ id, name }) => ({
      provider, id, name: name || id, inputModalities: ['text'],
    }))
  }

  async resolveModel(provider, model, signal) {
    throwIfAborted(signal)
    const match = (await this.listModels(provider)).find(({ id }) => id === model)
    throwIfAborted(signal)
    if (!match) throw new LlmError('The selected model is no longer listed by Qwen Code', 'UNKNOWN_MODEL')
    return match
  }

  async *stream(options) {
    throwIfAborted(options.signal)
    const text = textPrompt(options)
    const command = await this.resolveCommand()
    const reason = yield* withQwenSession({ ...command, signal: options.signal, spawnProcess: this.spawnProcess }, (client, session) =>
      promptQwen(client, session, options.model, text))
    yield { type: 'finish', reason }
  }
}
