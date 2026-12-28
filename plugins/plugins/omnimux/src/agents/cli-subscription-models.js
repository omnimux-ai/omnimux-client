import { execFile, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { KIMI_MANAGED_PROVIDER, KIMI_OAUTH_KEY } from './cli-credential-import.js'
import { normalizePiAiReasoningEfforts, positiveInt } from './reasoning-efforts.js'

const execFileAsync = promisify(execFile)
const PROBE_TIMEOUT_MS = 5000
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const CLAUDE_INITIALIZE_ID = 'omnimux-model-catalog'
const CLAUDE_ARGS = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--no-session-persistence', '--setting-sources', 'user',
  '--settings', '{"disableAllHooks":true}', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
]

function validModelId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value)
}

function addModel(models, id, displayName, extras = {}) {
  if (!validModelId(id) || models.has(id)) return
  const name = typeof displayName === 'string' ? displayName.trim() : ''
  const contextWindow = positiveInt(extras.contextWindow)
  const input = Array.isArray(extras.input) && extras.input.length > 0 ? extras.input : undefined
  const reasoningEfforts = extras.reasoningEfforts === false
    ? false
    : normalizePiAiReasoningEfforts(extras.reasoningEfforts)
  models.set(id, {
    id,
    ...(name && name.length <= 128 && !/[\x00-\x1f\x7f]/.test(name) ? { name } : {}),
    ...(contextWindow ? { contextWindow } : {}),
    ...(input ? { input } : {}),
    ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
  })
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function claudeModels(response) {
  const models = new Map()
  for (const row of Array.isArray(response?.models) ? response.models : []) {
    const id = row?.resolvedModel ?? row?.value
    // CLI aliases such as `sonnet` are valid locally, but the Messages route
    // needs the exact API model ID reported by the CLI.
    if (typeof id === 'string' && id.startsWith('claude-')) {
      const reasoningEfforts = row?.supportsEffort === false
        ? false
        : (Array.isArray(row?.supportedEffortLevels)
            ? (normalizePiAiReasoningEfforts(row.supportedEffortLevels) ?? false)
            : undefined)
      addModel(models, id, row.value === 'default' ? undefined : row.displayName, {
        ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
      })
    }
  }
  return [...models.values()]
}

/**
 * Run the Claude Agent SDK initialize handshake without starting a model turn.
 * The control response also includes account information. Keep only its models.
 */
export async function probeClaudeCliModels({ bin, env }, spawnProcess = spawn) {
  if (!bin) return []
  return new Promise((resolve) => {
    let child
    try {
      child = spawnProcess(bin, CLAUDE_ARGS, {
        cwd: tmpdir(),
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        detached: process.platform !== 'win32',
      })
    } catch {
      resolve([])
      return
    }

    let bytes = 0
    let buffer = ''
    let result
    let killTimer
    const deadline = setTimeout(() => stop([]), PROBE_TIMEOUT_MS)

    function signalChild(sig) {
      if (process.platform !== 'win32' && typeof child.pid === 'number' && child.pid > 0) {
        try {
          process.kill(-child.pid, sig)
          return
        } catch (err) {
          if (err?.code !== 'ESRCH') {
            console.debug?.('omnimux: process group signal failed', { pid: child.pid, sig, code: err?.code })
          }
        }
      }
      try {
        child.kill(sig)
      } catch (err) {
        if (err?.code !== 'ESRCH') {
          console.debug?.('omnimux: child signal failed', { pid: child.pid, sig, code: err?.code })
        }
      }
    }

    function stop(models) {
      if (result) return
      result = models
      clearTimeout(deadline)
      child.stdin.end()
      signalChild('SIGTERM')
      killTimer = setTimeout(() => signalChild('SIGKILL'), 250)
      killTimer.unref?.()
    }

    child.once('error', () => stop([]))
    child.stdin.on('error', () => stop([]))
    child.once('close', () => {
      clearTimeout(deadline)
      clearTimeout(killTimer)
      resolve(result ?? [])
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk) => {
      if (result) return
      bytes += Buffer.byteLength(chunk)
      if (bytes > MAX_OUTPUT_BYTES) {
        stop([])
        return
      }
      buffer += chunk
      let newline = buffer.indexOf('\n')
      while (newline !== -1) {
        const message = parseJson(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (message?.type === 'control_response' && message.response?.request_id === CLAUDE_INITIALIZE_ID) {
          const response = message.response
          stop(response.subtype === 'success' ? claudeModels(response.response) : [])
          return
        }
        newline = buffer.indexOf('\n')
      }
    })
    child.stdin.write(JSON.stringify({
      type: 'control_request',
      request_id: CLAUDE_INITIALIZE_ID,
      request: { subtype: 'initialize' },
    }) + '\n')
  })
}

/** Read the managed Kimi Code provider's configured models without opening a session. */
export async function probeKimiCliModels({ bin, env }, run = execFileAsync) {
  if (!bin) return []
  let payload
  try {
    const { stdout } = await run(bin, ['provider', 'list', '--json'], {
      cwd: tmpdir(),
      env: { ...process.env, ...env },
      encoding: 'utf8',
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    })
    payload = parseJson(stdout)
  } catch {
    return []
  }
  const provider = payload?.providers?.[KIMI_MANAGED_PROVIDER]
  // The Host can reuse the managed file slot for this subscription.
  if (provider?.type !== 'kimi' || provider.oauth?.storage !== 'file' || provider.oauth?.key !== KIMI_OAUTH_KEY
    || provider.apiKey || provider.apiKeyEnv) return []

  const models = new Map()
  for (const row of Object.values(payload.models ?? {})) {
    if (row?.provider !== KIMI_MANAGED_PROVIDER) continue
    const reasoningEfforts = Array.isArray(row.supportEfforts)
      ? (normalizePiAiReasoningEfforts(row.supportEfforts) ?? false)
      : undefined
    const contextWindow = positiveInt(row.maxContextSize)
    const input = Array.isArray(row.capabilities) && row.capabilities.includes('image_in')
      ? ['text', 'image']
      : undefined
    addModel(models, row.model, row.displayName, {
      ...(contextWindow ? { contextWindow } : {}),
      ...(input ? { input } : {}),
      ...(reasoningEfforts !== undefined ? { reasoningEfforts } : {}),
    })
  }
  return [...models.values()]
}
