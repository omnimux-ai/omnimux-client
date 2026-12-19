import { lstat as fsLstat } from 'node:fs/promises'
import net from 'node:net'
import { homedir } from 'node:os'
import { dirname, isAbsolute, resolve, sep } from 'node:path'
import { PassThrough, Readable } from 'node:stream'
import { resolveCurrentUid } from '../paths.js'
import { redactLogLine } from '../redact.js'
import { SocialError } from '../errors.js'

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_LINE_BYTES = 16 * 1024 * 1024
const DEFAULT_HANDSHAKE_MAX_BYTES = 64 * 1024
const DEFAULT_HEADER_MAX_BYTES = 32 * 1024
const DEFAULT_WDA_FORWARD_MAX_RESPONSE_BYTES = 20 * 1024 * 1024
const DEFAULT_MJPEG_CONNECT_TIMEOUT_MS = 5_000
const HEADER_TERMINATOR = Buffer.from('\r\n\r\n')

function scrubErr(msg, maxLen = 280) {
  const cleaned = redactLogLine(String(msg || '').trim())
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen)}…` : cleaned
}

function validateSocketPathSyntax(socketPath) {
  if (typeof socketPath !== 'string' || !socketPath.trim()) {
    throw new SocialError('insecure-socket', 'External iphone-control socket path must be a non-empty string')
  }
  if (socketPath.includes('\0')) {
    throw new SocialError('insecure-socket', 'External iphone-control socket path must not contain null bytes')
  }
  if (!isAbsolute(socketPath)) {
    throw new SocialError('insecure-socket', 'External iphone-control socket path must be absolute')
  }
  const segments = socketPath.split(/[\\/]+/)
  if (segments.includes('..')) {
    throw new SocialError('insecure-socket', 'External iphone-control socket path must not contain parent traversal segments')
  }
  return socketPath
}

function normalizeUserRoots({ home, xdgRoots, env }) {
  const rawRoots = []
  const sourceEnv = env ?? process.env
  const resolvedHome = home ?? sourceEnv?.HOME ?? homedir()
  if (typeof resolvedHome === 'string' && resolvedHome.trim() && isAbsolute(resolvedHome.trim())) {
    rawRoots.push(resolve(resolvedHome.trim()))
  }
  for (const key of ['XDG_RUNTIME_DIR', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME']) {
    const val = sourceEnv?.[key]
    if (typeof val === 'string' && val.trim() && isAbsolute(val.trim())) {
      rawRoots.push(resolve(val.trim()))
    }
  }
  if (Array.isArray(xdgRoots)) {
    for (const root of xdgRoots) {
      if (typeof root === 'string' && root.trim() && isAbsolute(root.trim())) {
        rawRoots.push(resolve(root.trim()))
      }
    }
  }
  return [...new Set(rawRoots)]
}

/**
 * Verify an external iphone-control Unix socket fail-closed.
 * Unlike omnimux-social's own 0700 socket dir invariant, external installs may keep parent dirs at 0755;
 * this check enforces: non-symlink 0600 (no group/world rwx) socket owned by current UID, non-symlink
 * user-owned parent dir with no group/world write bits, and no symlink ancestors inside user-owned roots.
 */
export async function verifyExternalSocketTrust(socketPath, opts = {}) {
  const platform = opts.platform ?? process.platform
  if (platform === 'win32') {
    throw new SocialError('unsupported-platform', 'iphone-control Unix socket IPC requires macOS or Linux')
  }
  const rawPath = validateSocketPathSyntax(socketPath)
  const lstatFn = opts.lstatImpl ?? fsLstat
  const expectedUid = resolveCurrentUid({ platform, uid: opts.uid })
  if (expectedUid === null) {
    throw new SocialError('insecure-socket', 'Unable to determine POSIX UID for external IPC socket verification')
  }

  let sockStat
  try {
    sockStat = await lstatFn(rawPath)
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
    if (code === 'ENOENT') {
      throw new SocialError('device-offline', 'iphone-control control socket not found', { code: 'ENOENT' })
    }
    throw new SocialError('insecure-socket', 'Failed to inspect iphone-control socket path', { code })
  }

  if (sockStat.isSymbolicLink() || !sockStat.isSocket()) {
    throw new SocialError('insecure-socket', 'External iphone-control socket must be a non-symlink Unix domain socket')
  }
  if (sockStat.uid !== expectedUid) {
    throw new SocialError(
      'insecure-socket',
      `External iphone-control socket owner UID (${sockStat.uid}) does not match current user (${expectedUid})`,
    )
  }
  const socketMode = sockStat.mode & 0o777
  if ((socketMode & 0o077) !== 0) {
    throw new SocialError(
      'insecure-socket',
      `External iphone-control socket permissions (0${socketMode.toString(8)}) must not allow group or world access (expected 0600)`,
    )
  }

  const parentDir = dirname(rawPath)
  let dirStat
  try {
    dirStat = await lstatFn(parentDir)
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
    throw new SocialError('insecure-socket', 'Failed to inspect iphone-control socket parent directory', { code })
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new SocialError('insecure-socket', 'External iphone-control socket parent must be a non-symlink directory')
  }
  if (dirStat.uid !== expectedUid) {
    throw new SocialError(
      'insecure-socket',
      `External iphone-control socket parent owner UID (${dirStat.uid}) does not match current user (${expectedUid})`,
    )
  }
  const dirMode = dirStat.mode & 0o777
  if ((dirMode & 0o022) !== 0) {
    throw new SocialError(
      'insecure-socket',
      `External iphone-control socket parent permissions (0${dirMode.toString(8)}) must not allow group or world write access`,
    )
  }

  // Walk intermediate ancestors strictly inside user-controlled roots (avoids flagging OS symlinks like /tmp -> /private/tmp).
  const userRoots = normalizeUserRoots({ home: opts.home, xdgRoots: opts.xdgRoots, env: opts.env })
  const normalizedParent = resolve(parentDir)
  for (const root of userRoots) {
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`
    if (!normalizedParent.startsWith(prefix)) continue
    let cur = dirname(normalizedParent)
    while (cur !== root && cur.startsWith(prefix)) {
      let ancStat
      try {
        ancStat = await lstatFn(cur)
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
        throw new SocialError('insecure-socket', 'Failed to inspect ancestor directory under user root', { code })
      }
      if (ancStat.isSymbolicLink()) {
        throw new SocialError('insecure-socket', 'External iphone-control socket path must not traverse symlinks inside user directories')
      }
      const next = dirname(cur)
      if (next === cur) break
      cur = next
    }
  }

  return { ok: true, dirMode, socketMode, uid: sockStat.uid }
}

function buildEnvelope(request, { expectUdid, cancelOnClose = true, lang = 'zh' } = {}) {
  const payload = { ...request }
  if (expectUdid) payload.expect_udid = String(expectUdid)
  if (cancelOnClose) payload.cancel_on_close = true
  if (lang) payload.lang = String(lang)
  return `${JSON.stringify(payload)}\n`
}

function classifyIpcErrorCode(resp) {
  const msg = String(resp?.message || '')
  if (/timed?\s*out|超时/i.test(msg)) return 'ipc-timeout'
  if (/手机未连接|正在控制的设备或连接变了|not connected|absent|offline|claimed_elsewhere|由实例.+控制|device.*changed/i.test(msg)) {
    return 'device-offline'
  }
  if (/WDA.*未就绪|WDA.*not ready|WDA.*超时|wda_forward|task is active|任务正在运行/i.test(msg)) {
    return 'wda-unavailable'
  }
  return 'ipc-error'
}

function toStructuredIpcError(resp) {
  const msg = scrubErr(resp?.message || 'iphone-control IPC error')
  return new SocialError(classifyIpcErrorCode(resp), msg, {
    upstreamError: msg,
    retryAsGesture: Boolean(resp?.retry_as_gesture),
    delivery: resp?.failure?.delivery ?? 'unknown',
    stage: resp?.failure?.stage ?? 'unknown',
  })
}

function parseResponseLine(lineBuf) {
  const text = lineBuf.toString('utf8').trim()
  if (!text) {
    throw new SocialError('ipc-error', 'iphone-control returned an empty response line')
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (err) {
    throw new SocialError('ipc-error', `Invalid JSON from iphone-control: ${scrubErr(err?.message)}`)
  }
  if (!parsed || typeof parsed !== 'object' || typeof parsed.kind !== 'string') {
    throw new SocialError('ipc-error', 'Malformed response envelope from iphone-control')
  }
  if (parsed.kind === 'error') {
    throw toStructuredIpcError(parsed)
  }
  return parsed
}

function parseHttpHead(headBuf) {
  const text = headBuf.toString('latin1')
  const lines = text.split('\r\n')
  const statusLine = lines.shift() || ''
  const statusMatch = /^HTTP\/\d+\.\d+\s+(\d{3})(?:\s+(.*))?$/i.exec(statusLine)
  if (!statusMatch) {
    throw new SocialError('wda-unavailable', `Invalid HTTP status line from iphone-control tunnel: ${scrubErr(statusLine, 120)}`)
  }
  const status = Number(statusMatch[1])
  const statusText = statusMatch[2] || ''
  const headers = new Headers()
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon <= 0) continue
    const key = line.slice(0, colon).trim()
    const val = line.slice(colon + 1).trim()
    if (!key) continue
    headers.append(key, val)
  }
  return { status, statusText, headers }
}

function decodeChunkedBody(rawBuf, maxBytes) {
  const parts = []
  let total = 0
  let offset = 0
  while (offset < rawBuf.length) {
    const lineEnd = rawBuf.indexOf('\r\n', offset)
    if (lineEnd === -1) {
      throw new SocialError('wda-unavailable', 'Truncated chunked HTTP response from WDA forward tunnel')
    }
    const sizeToken = rawBuf.subarray(offset, lineEnd).toString('ascii').split(';')[0].trim()
    if (!/^[0-9a-fA-F]+$/.test(sizeToken)) {
      throw new SocialError('wda-unavailable', 'Malformed chunk size in WDA forward HTTP response')
    }
    const chunkSize = Number.parseInt(sizeToken, 16)
    offset = lineEnd + 2
    if (chunkSize === 0) {
      return Buffer.concat(parts, total)
    }
    if (offset + chunkSize + 2 > rawBuf.length) {
      throw new SocialError('wda-unavailable', 'Incomplete chunk payload from WDA forward tunnel')
    }
    total += chunkSize
    if (total > maxBytes) {
      throw new SocialError('wda-unavailable', `WDA forward response exceeds ${maxBytes} byte limit`)
    }
    parts.push(rawBuf.subarray(offset, offset + chunkSize))
    offset += chunkSize + 2
  }
  throw new SocialError('wda-unavailable', 'Unterminated chunked HTTP response from WDA forward tunnel')
}

function mapSocketError(err) {
  if (err instanceof SocialError) return err
  const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined
  if (code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'EPIPE') {
    return new SocialError('device-offline', `iphone-control daemon is unreachable (${code})`, { code })
  }
  return new SocialError('ipc-error', `iphone-control socket error: ${scrubErr(err?.message)}`, { code })
}

/**
 * Create a Unix Domain Socket NDJSON IPC client for Derrors/iphone-control.
 */
export function createIphoneControlIpc({
  platform = process.platform,
  uid,
  home,
  env,
  xdgRoots,
  lstatImpl,
  connectImpl = (path) => net.createConnection({ path }),
  defaultTimeoutMs = DEFAULT_TIMEOUT_MS,
  lang = 'zh',
} = {}) {
  const baseTrustOpts = { platform, uid, home, env, xdgRoots, lstatImpl }

  function mergeTrustOpts(override) {
    return override ? { ...baseTrustOpts, ...override } : baseTrustOpts
  }

  async function sendRequest(socketPath, request, opts = {}) {
    if (!request || typeof request !== 'object' || typeof request.op !== 'string' || !request.op.trim()) {
      throw new SocialError('invalid-input', 'IPC request requires a non-empty op field')
    }
    await verifyExternalSocketTrust(socketPath, mergeTrustOpts(opts.trustOpts))

    const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) ? Math.max(100, Number(opts.timeoutMs)) : defaultTimeoutMs
    const maxLineBytes = Number.isFinite(Number(opts.maxLineBytes)) ? Number(opts.maxLineBytes) : DEFAULT_MAX_LINE_BYTES
    const envelope = buildEnvelope(request, {
      expectUdid: opts.expectUdid,
      cancelOnClose: opts.cancelOnClose !== false,
      lang: opts.lang ?? lang,
    })
    const connect = opts.connectImpl ?? connectImpl
    const signal = opts.signal

    return new Promise((resolvePromise, rejectPromise) => {
      let settled = false
      let totalBytes = 0
      const chunks = []
      let socket = null
      let timer = null

      const finish = (err, value) => {
        if (settled) return
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort)
        }
        if (socket && !socket.destroyed) {
          socket.destroy()
        }
        if (err) rejectPromise(err)
        else resolvePromise(value)
      }

      const onAbort = () => {
        finish(new SocialError('ipc-error', 'iphone-control IPC request aborted', { aborted: true }))
      }

      if (signal?.aborted) {
        onAbort()
        return
      }
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      timer = setTimeout(() => {
        finish(new SocialError('ipc-timeout', `iphone-control IPC request timed out after ${timeoutMs}ms`, { op: request.op }))
      }, timeoutMs)

      try {
        socket = connect(socketPath)
      } catch (err) {
        finish(mapSocketError(err))
        return
      }

      socket.on('connect', () => {
        if (settled) return
        socket.write(envelope, 'utf8')
      })

      socket.on('data', (chunk) => {
        if (settled) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        const nlIdx = buf.indexOf(0x0a)
        if (nlIdx !== -1) {
          const head = buf.subarray(0, nlIdx)
          totalBytes += head.length
          if (totalBytes > maxLineBytes) {
            finish(new SocialError('ipc-error', `iphone-control IPC response exceeds ${maxLineBytes} byte limit`))
            return
          }
          chunks.push(head)
          let parsed
          try {
            parsed = parseResponseLine(Buffer.concat(chunks, totalBytes))
          } catch (parseErr) {
            finish(parseErr)
            return
          }
          finish(null, parsed)
          return
        }
        totalBytes += buf.length
        if (totalBytes > maxLineBytes) {
          finish(new SocialError('ipc-error', `iphone-control IPC response exceeds ${maxLineBytes} byte limit`))
          return
        }
        chunks.push(buf)
      })

      socket.on('error', (err) => {
        finish(mapSocketError(err))
      })

      socket.on('close', () => {
        if (!settled) {
          finish(new SocialError('device-offline', 'iphone-control socket closed before replying'))
        }
      })
    })
  }

  async function openMjpegStream(socketPath, opts = {}) {
    await verifyExternalSocketTrust(socketPath, mergeTrustOpts(opts.trustOpts))

    const connectTimeoutMs = Number.isFinite(Number(opts.connectTimeoutMs))
      ? Math.max(100, Number(opts.connectTimeoutMs))
      : DEFAULT_MJPEG_CONNECT_TIMEOUT_MS
    const connect = opts.connectImpl ?? connectImpl
    const signal = opts.signal
    const envelope = buildEnvelope({ op: 'mjpeg_stream' }, {
      expectUdid: opts.expectUdid,
      cancelOnClose: true,
      lang: opts.lang ?? lang,
    })

    return new Promise((resolvePromise, rejectPromise) => {
      let stage = 'line'
      let settled = false
      let pending = Buffer.alloc(0)
      let passThrough = null
      let socket = null
      let timer = null

      const failHandshake = (err) => {
        if (settled) return
        settled = true
        if (timer) {
          clearTimeout(timer)
          timer = null
        }
        if (signal && onAbort) {
          signal.removeEventListener('abort', onAbort)
        }
        if (socket && !socket.destroyed) {
          socket.destroy()
        }
        rejectPromise(err)
      }

      const onAbort = () => {
        if (!settled) {
          failHandshake(new SocialError('wda-unavailable', 'MJPEG stream aborted before opening'))
          return
        }
        if (socket && !socket.destroyed) socket.destroy()
        if (passThrough && !passThrough.destroyed) passThrough.destroy()
      }

      if (signal?.aborted) {
        onAbort()
        return
      }
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }

      timer = setTimeout(() => {
        failHandshake(new SocialError('wda-unavailable', `iphone-control MJPEG stream connect timeout after ${connectTimeoutMs}ms`))
      }, connectTimeoutMs)

      try {
        socket = connect(socketPath)
      } catch (err) {
        failHandshake(mapSocketError(err))
        return
      }

      const onData = (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (stage === 'body') return
        pending = pending.length > 0 ? Buffer.concat([pending, buf]) : buf

        if (stage === 'line') {
          const nlIdx = pending.indexOf(0x0a)
          if (nlIdx === -1) {
            if (pending.length > DEFAULT_HANDSHAKE_MAX_BYTES) {
              failHandshake(new SocialError('ipc-error', 'MJPEG handshake line exceeds size limit'))
            }
            return
          }
          const lineBuf = pending.subarray(0, nlIdx)
          pending = pending.subarray(nlIdx + 1)
          let parsed
          try {
            parsed = parseResponseLine(lineBuf)
          } catch (err) {
            failHandshake(err)
            return
          }
          if (parsed.kind !== 'text') {
            failHandshake(new SocialError('wda-unavailable', `Unexpected MJPEG handshake kind "${parsed.kind}"`))
            return
          }
          stage = 'headers'
        }

        if (stage === 'headers') {
          const endIdx = pending.indexOf(HEADER_TERMINATOR)
          if (endIdx === -1) {
            if (pending.length > DEFAULT_HEADER_MAX_BYTES) {
              failHandshake(new SocialError('wda-unavailable', 'MJPEG HTTP headers exceed size limit'))
            }
            return
          }
          const headBuf = pending.subarray(0, endIdx)
          const leftover = pending.subarray(endIdx + HEADER_TERMINATOR.length)
          pending = Buffer.alloc(0)

          let head
          try {
            head = parseHttpHead(headBuf)
          } catch (err) {
            failHandshake(err)
            return
          }
          if (head.status < 200 || head.status >= 300) {
            failHandshake(new SocialError('wda-unavailable', `MJPEG tunnel returned HTTP ${head.status}`))
            return
          }
          const contentType = head.headers.get('content-type') || ''
          if (!/^multipart\/x-mixed-replace\b/i.test(contentType)) {
            failHandshake(new SocialError('wda-unavailable', `Unexpected MJPEG stream Content-Type "${contentType}"`))
            return
          }

          stage = 'body'
          socket.off('data', onData)
          settled = true
          if (timer) {
            clearTimeout(timer)
            timer = null
          }

          passThrough = new PassThrough()
          passThrough.on('close', () => {
            if (signal && onAbort) signal.removeEventListener('abort', onAbort)
            if (socket && !socket.destroyed) socket.destroy()
          })
          socket.on('error', (streamErr) => {
            if (passThrough && !passThrough.destroyed) {
              passThrough.destroy(mapSocketError(streamErr))
            }
          })
          if (leftover.length > 0) {
            passThrough.write(leftover)
          }
          socket.pipe(passThrough)

          resolvePromise({
            headers: new Headers({ 'content-type': contentType }),
            body: Readable.toWeb(passThrough),
          })
        }
      }

      socket.on('connect', () => {
        if (settled) return
        socket.write(envelope, 'utf8')
      })
      socket.on('data', onData)
      socket.on('error', (err) => {
        if (!settled) failHandshake(mapSocketError(err))
      })
      socket.on('close', () => {
        if (!settled) {
          failHandshake(new SocialError('wda-unavailable', 'iphone-control closed MJPEG stream before sending HTTP headers'))
        }
      })
    })
  }

  function createWdaForwardFetch(socketPath, udid, factoryOpts = {}) {
    const maxResponseBytes = Number.isFinite(Number(factoryOpts.maxResponseBytes))
      ? Number(factoryOpts.maxResponseBytes)
      : DEFAULT_WDA_FORWARD_MAX_RESPONSE_BYTES
    const fallbackTimeoutMs = Number.isFinite(Number(factoryOpts.defaultTimeoutMs))
      ? Number(factoryOpts.defaultTimeoutMs)
      : defaultTimeoutMs

    return async function wdaForwardFetch(url, init = {}) {
      await verifyExternalSocketTrust(socketPath, mergeTrustOpts(factoryOpts.trustOpts))

      const parsedUrl = new URL(String(url))
      const method = String(init.method || 'GET').toUpperCase()
      const requestPath = `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`
      const hdrs = new Headers(init.headers || undefined)
      hdrs.set('Host', '127.0.0.1')
      hdrs.set('Connection', 'close')

      let bodyBuf = null
      if (init.body !== undefined && init.body !== null) {
        if (Buffer.isBuffer(init.body)) bodyBuf = init.body
        else if (init.body instanceof Uint8Array) bodyBuf = Buffer.from(init.body)
        else bodyBuf = Buffer.from(String(init.body), 'utf8')
        hdrs.set('Content-Length', String(bodyBuf.length))
      }

      const reqLines = [`${method} ${requestPath} HTTP/1.1`]
      for (const [k, v] of hdrs.entries()) {
        if (/[\r\n]/.test(k) || /[\r\n]/.test(v)) {
          throw new SocialError('invalid-input', 'Invalid header characters in WDA forward request')
        }
        reqLines.push(`${k}: ${v}`)
      }
      const reqHeadBuf = Buffer.from(`${reqLines.join('\r\n')}\r\n\r\n`, 'latin1')
      const envelope = buildEnvelope({ op: 'wda_forward', udid: String(udid) }, {
        expectUdid: String(udid),
        cancelOnClose: true,
        lang: factoryOpts.lang ?? lang,
      })

      const connect = factoryOpts.connectImpl ?? connectImpl
      const signal = init.signal
      const timeoutMs = Number.isFinite(Number(factoryOpts.timeoutMs)) ? Number(factoryOpts.timeoutMs) : fallbackTimeoutMs

      return new Promise((resolvePromise, rejectPromise) => {
        let stage = 'line'
        let settled = false
        let pending = Buffer.alloc(0)
        let httpHead = null
        let declaredContentLength = null
        let isChunked = false
        let bodyParts = []
        let bodyBytes = 0
        let socket = null
        let timer = null

        const finish = (err, res) => {
          if (settled) return
          settled = true
          if (timer) {
            clearTimeout(timer)
            timer = null
          }
          if (signal && onAbort) {
            signal.removeEventListener('abort', onAbort)
          }
          if (socket && !socket.destroyed) {
            socket.destroy()
          }
          if (err) rejectPromise(err)
          else resolvePromise(res)
        }

        const finalizeHttpResponse = () => {
          const rawBody = bodyParts.length === 1 ? bodyParts[0] : Buffer.concat(bodyParts, bodyBytes)
          let finalBody = rawBody
          if (isChunked) {
            try {
              finalBody = decodeChunkedBody(rawBody, maxResponseBytes)
            } catch (decodeErr) {
              finish(decodeErr)
              return
            }
          }
          const nullBodyStatus = httpHead.status === 204 || httpHead.status === 304 || method === 'HEAD'
          finish(null, new Response(nullBodyStatus ? null : finalBody, {
            status: httpHead.status,
            statusText: httpHead.statusText,
            headers: httpHead.headers,
          }))
        }

        const onAbort = () => {
          const reason = signal?.reason
          finish(
            reason instanceof Error
              ? reason
              : new SocialError('wda-unavailable', 'WDA forward request aborted'),
          )
        }

        if (signal?.aborted) {
          onAbort()
          return
        }
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true })
        }

        timer = setTimeout(() => {
          finish(new SocialError('ipc-timeout', `WDA forward request timed out after ${timeoutMs}ms`))
        }, timeoutMs)

        try {
          socket = connect(socketPath)
        } catch (err) {
          finish(mapSocketError(err))
          return
        }

        socket.on('connect', () => {
          if (settled) return
          socket.write(envelope, 'utf8')
        })

        socket.on('data', (chunk) => {
          if (settled) return
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)

          if (stage === 'body') {
            bodyBytes += buf.length
            if (bodyBytes > maxResponseBytes) {
              finish(new SocialError('wda-unavailable', `WDA forward response exceeds ${maxResponseBytes} byte limit`))
              return
            }
            bodyParts.push(buf)
            if (!isChunked && declaredContentLength !== null && bodyBytes >= declaredContentLength) {
              bodyParts = [Buffer.concat(bodyParts, bodyBytes).subarray(0, declaredContentLength)]
              bodyBytes = declaredContentLength
              finalizeHttpResponse()
            }
            return
          }

          pending = pending.length > 0 ? Buffer.concat([pending, buf]) : buf

          if (stage === 'line') {
            const nlIdx = pending.indexOf(0x0a)
            if (nlIdx === -1) {
              if (pending.length > DEFAULT_HANDSHAKE_MAX_BYTES) {
                finish(new SocialError('ipc-error', 'WDA forward handshake line exceeds size limit'))
              }
              return
            }
            const lineBuf = pending.subarray(0, nlIdx)
            pending = pending.subarray(nlIdx + 1)
            let parsed
            try {
              parsed = parseResponseLine(lineBuf)
            } catch (err) {
              finish(err)
              return
            }
            if (parsed.kind !== 'text') {
              finish(new SocialError('wda-unavailable', `Unexpected WDA forward handshake kind "${parsed.kind}"`))
              return
            }
            stage = 'headers'
            socket.write(reqHeadBuf)
            if (bodyBuf && bodyBuf.length > 0) {
              socket.write(bodyBuf)
            }
          }

          if (stage === 'headers') {
            const endIdx = pending.indexOf(HEADER_TERMINATOR)
            if (endIdx === -1) {
              if (pending.length > DEFAULT_HEADER_MAX_BYTES) {
                finish(new SocialError('wda-unavailable', 'WDA forward HTTP headers exceed size limit'))
              }
              return
            }
            const headBuf = pending.subarray(0, endIdx)
            const leftover = pending.subarray(endIdx + HEADER_TERMINATOR.length)
            pending = Buffer.alloc(0)
            try {
              httpHead = parseHttpHead(headBuf)
            } catch (err) {
              finish(err)
              return
            }
            const te = (httpHead.headers.get('transfer-encoding') || '').toLowerCase()
            isChunked = te.includes('chunked')
            const clHeader = httpHead.headers.get('content-length')
            if (!isChunked && clHeader !== null && /^\d+$/.test(clHeader.trim())) {
              declaredContentLength = Number(clHeader.trim())
            }
            stage = 'body'
            if (leftover.length > 0) {
              bodyBytes += leftover.length
              if (bodyBytes > maxResponseBytes) {
                finish(new SocialError('wda-unavailable', `WDA forward response exceeds ${maxResponseBytes} byte limit`))
                return
              }
              bodyParts.push(leftover)
            }
            if (!isChunked && declaredContentLength === 0) {
              finalizeHttpResponse()
            } else if (!isChunked && declaredContentLength !== null && bodyBytes >= declaredContentLength) {
              bodyParts = [Buffer.concat(bodyParts, bodyBytes).subarray(0, declaredContentLength)]
              bodyBytes = declaredContentLength
              finalizeHttpResponse()
            }
          }
        })

        socket.on('error', (err) => {
          finish(mapSocketError(err))
        })

        socket.on('end', () => {
          if (settled) return
          if (stage === 'body') {
            finalizeHttpResponse()
          }
        })

        socket.on('close', () => {
          if (settled) return
          if (stage === 'body') {
            finalizeHttpResponse()
          } else {
            finish(new SocialError('wda-unavailable', 'iphone-control closed WDA forward tunnel prematurely'))
          }
        })
      })
    }
  }

  return {
    verifyExternalSocketTrust: (socketPath, opts) => verifyExternalSocketTrust(socketPath, mergeTrustOpts(opts)),
    sendRequest,
    openMjpegStream,
    createWdaForwardFetch,
  }
}
