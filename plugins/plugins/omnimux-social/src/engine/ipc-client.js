import { createConnection } from 'node:net'
import { SocialError } from '../errors.js'
import { verifySocketTrust } from '../paths.js'
import { redactLogLine } from '../redact.js'

let nextRequestId = 1

/**
 * Local IPC client for `fury-agent serve` over `FURY_SOCKET`
 * (Unix Domain Socket on macOS/Linux, Named Pipe on Windows).
 *
 * Matches upstream `v0.5.5` wire format:
 * - Request: `{"id":N,"method":"...","params":{...}}\n` (numeric ID)
 * - Response: `{"id":N,"ok":...}` or `{"id":N,"err":"...","code":"..."}`
 */
export function createIpcClient(opts) {
  const defaultTimeoutMs = opts.defaultTimeoutMs ?? 15_000

  async function call(method, params = {}, callOpts = {}) {
    if (typeof method !== 'string' || !method.trim()) {
      throw new SocialError('invalid-input', 'IPC method name is required')
    }
    const platform = opts.platform ?? process.platform
    if (platform !== 'win32') {
      const trust = await verifySocketTrust(opts.socketPath, {
        platform,
        uid: opts.uid,
        allowMissingDir: true,
        lstatImpl: opts.lstatImpl,
      })
      if (!trust.exists) {
        throw new SocialError('sidecar-offline', 'fury-agent sidecar is not running', {
          method,
          errno: 'ENOENT',
          socketPath: opts.socketPath,
        })
      }
    }

    const timeoutMs = callOpts.timeoutMs ?? defaultTimeoutMs
    const id = nextRequestId++
    const payload = `${JSON.stringify({ id, method, params: params ?? {} })}\n`

    return await new Promise((resolve, reject) => {
      let settled = false
      let buffer = ''

      const socket = createConnection(opts.socketPath)
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        socket.destroy()
        reject(new SocialError('ipc-timeout', `IPC method "${method}" timed out after ${timeoutMs}ms`, { method }))
      }, timeoutMs)

      const finish = (err, value) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        socket.destroy()
        if (err) reject(err)
        else resolve(value)
      }

      const handleParsedLine = (parsed) => {
        if (parsed && typeof parsed === 'object' && 'err' in parsed && parsed.err != null) {
          const upstreamCode = typeof parsed.code === 'string' && parsed.code ? parsed.code : 'ipc-error'
          const mappedCode =
            upstreamCode === 'not_found'
              ? 'not-found'
              : upstreamCode === 'conflict' || upstreamCode === 'in_use'
                ? 'conflict'
                : upstreamCode === 'invalid' || upstreamCode === 'bad_request'
                  ? 'invalid-input'
                  : 'ipc-error'
          finish(
            new SocialError(mappedCode, redactLogLine(String(parsed.err)), {
              method,
              upstreamCode,
            }),
          )
          return
        }
        finish(null, parsed?.ok ?? null)
      }

      socket.on('connect', () => {
        socket.write(payload, 'utf8')
      })

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8')
        const nl = buffer.indexOf('\n')
        if (nl === -1) return
        const line = buffer.slice(0, nl).trim()
        if (!line) return
        let parsed
        try {
          parsed = JSON.parse(line)
        } catch (err) {
          finish(
            new SocialError(
              'ipc-error',
              `Malformed JSON response from fury-agent for "${method}": ${err instanceof Error ? err.message : String(err)}`,
              { method },
            ),
          )
          return
        }
        handleParsedLine(parsed)
      })

      socket.on('error', (err) => {
        const errno = err && typeof err === 'object' && 'code' in err ? String(err.code) : ''
        if (errno === 'ENOENT' || errno === 'ECONNREFUSED') {
          finish(
            new SocialError('sidecar-offline', 'fury-agent sidecar is not running', {
              method,
              errno,
              socketPath: opts.socketPath,
            }),
          )
          return
        }
        finish(
          new SocialError('ipc-error', `IPC transport error on "${method}": ${redactLogLine(err.message)}`, {
            method,
            errno,
          }),
        )
      })

      socket.on('end', () => {
        if (settled) return
        const trimmed = buffer.trim()
        if (trimmed) {
          try {
            handleParsedLine(JSON.parse(trimmed))
            return
          } catch (err) {
            finish(
              new SocialError(
                'ipc-error',
                `Truncated IPC response on "${method}": ${err instanceof Error ? err.message : String(err)}`,
                { method },
              ),
            )
            return
          }
        }
        finish(new SocialError('ipc-error', `fury-agent closed IPC socket before replying to "${method}"`, { method }))
      })
    })
  }

  async function ping(timeoutMs = 1500) {
    return call('status', {}, { timeoutMs }).then(
      (info) => ({ ok: true, status: info, info }),
      (err) => ({
        ok: false,
        code: err instanceof SocialError ? err.code : 'sidecar-offline',
        message: err instanceof Error ? err.message : String(err),
      }),
    )
  }

  return {
    socketPath: opts.socketPath,
    call,
    ping,
  }
}
