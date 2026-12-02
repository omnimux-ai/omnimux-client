import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { SocialError } from '../errors.js'
import { redactLogLine } from '../redact.js'

/**
 * Local Unix Socket / Windows Named Pipe NDJSON RPC client for out-of-process fury-agent.
 * Strictly communicates over local IPC socket (0o600), never opens a localhost TCP HTTP listener.
 *
 * @param {{ socketPath: string, defaultTimeoutMs?: number, logger?: { warn?: Function } }} opts
 */
export function createIpcClient({ socketPath, defaultTimeoutMs = 15_000, logger }) {
  function sendRaw(method, params = {}, { timeoutMs = defaultTimeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const id = randomUUID()
      const socket = createConnection({ path: socketPath })
      let settled = false
      let buffer = ''

      const finish = (err, result) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.removeAllListeners()
        socket.destroy()
        if (err) reject(err)
        else resolve(result)
      }

      const timer = setTimeout(() => {
        finish(new SocialError('sidecar-not-running', `IPC call "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)

      socket.once('error', (err) => {
        const msg = redactLogLine(err instanceof Error ? err.message : String(err))
        if (err?.code === 'ENOENT' || err?.code === 'ECONNREFUSED') {
          finish(new SocialError('sidecar-not-running', `Sidecar IPC socket unavailable: ${msg}`))
          return
        }
        logger?.warn?.('omnimux-social: IPC socket error', { method, error: msg })
        finish(new SocialError('runtime-unavailable', `IPC transport error: ${msg}`))
      })

      socket.once('connect', () => {
        const payload = JSON.stringify({ id, method, params }) + '\n'
        socket.write(payload)
      })

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const idx = buffer.indexOf('\n')
        if (idx === -1) return
        const line = buffer.slice(0, idx).trim()
        if (!line) return
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch (err) {
          finish(new SocialError('runtime-unavailable', `Malformed IPC JSON response: ${err?.message || err}`))
          return
        }
        if (parsed.error) {
          const errCode = typeof parsed.error?.code === 'string' ? parsed.error.code : 'runtime-unavailable'
          const errMsg = redactLogLine(parsed.error?.message || String(parsed.error))
          finish(new SocialError(errCode, errMsg))
          return
        }
        finish(null, parsed.result ?? parsed)
      })

      socket.once('end', () => {
        if (!settled) {
          finish(new SocialError('sidecar-not-running', `IPC socket closed before response for "${method}"`))
        }
      })
    })
  }

  async function call(method, params = {}, opts = {}) {
    return sendRaw(method, params, opts)
  }

  async function ping(timeoutMs = 800) {
    try {
      const res = await sendRaw('status', {}, { timeoutMs })
      return { ok: true, status: res }
    } catch (err) {
      logger?.warn?.('omnimux-social: IPC ping failed', { error: err instanceof Error ? err.message : String(err) })
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }
  }

  return {
    socketPath,
    call,
    ping,
  }
}
