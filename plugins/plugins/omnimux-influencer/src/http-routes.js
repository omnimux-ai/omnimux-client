import { existsSync, createReadStream, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { InfluencerError, httpStatusForError } from './errors.js'

export const ROUTE_PREFIX = '/omnimux/influencer'

const DEFAULT_JSON_BODY_MAX_BYTES = 2 * 1024 * 1024
const UPLOAD_JSON_BODY_MAX_BYTES = 140 * 1024 * 1024
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const SECRET_PATTERNS = [
  /(?:^|[^A-Za-z0-9_-])sk-(?:(?:ant-api\d+|or-v\d+|proj|live|test|svcacct|admin)-[A-Za-z0-9_-]{16,}|[A-Za-z0-9_]{16,})/,
  /\b(?:access_token|refresh_token|api[_-]?key|client_secret|authorization)\s*\\?["']?\s*[:=]\s*\\?["']?(?:Bearer\s+)?[A-Za-z0-9._-]{16,}/i,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
]

const MEDIA_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
}

const here = dirname(fileURLToPath(import.meta.url))
const assetsDir = join(here, '..', 'assets')
const STATIC_ASSET_FILES = new Set([
  'cat.webp',
  'dog.webp',
  'motion-transfer-preview.webp',
  'object-swap-preview.webp',
  'recreate-preview.webp',
])

function isAllowedLocalHostname(hostname) {
  const host = String(hostname || '').toLowerCase()
  const unbracketed = host.replace(/^\[|\]$/g, '')
  return LOCAL_HOSTS.has(host) || LOCAL_HOSTS.has(unbracketed)
}

function parseLocalHostHeader(rawHost) {
  const raw = String(rawHost || '').trim()
  if (!raw) return null
  if (/[@/\\?#\s]/.test(raw)) return { valid: false }
  try {
    const u = new URL(`http://${raw}`)
    if (!isAllowedLocalHostname(u.hostname)) return { valid: false }
    return { valid: true, port: u.port || '' }
  } catch (err) {
    console.warn('omnimux-influencer: rejected malformed Host header', err?.message)
    return { valid: false }
  }
}

function isLocalUrlHeader(raw, { requireRootPath = false, expectedPort = null } = {}) {
  if (!raw) return true
  try {
    const u = new URL(raw)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    if (u.username || u.password) return false
    if (requireRootPath && (u.pathname !== '/' || u.search || u.hash)) return false
    if (!isAllowedLocalHostname(u.hostname)) return false
    if (expectedPort !== null) {
      const targetPort = expectedPort || (u.protocol === 'https:' ? '443' : '80')
      const actualPort = u.port || (u.protocol === 'https:' ? '443' : '80')
      if (actualPort !== targetPort) return false
    }
    return true
  } catch (err) {
    console.warn('omnimux-influencer: rejected malformed origin/referer', err?.message)
    return false
  }
}

export function assertLocalWrite(req) {
  const secFetchSite = String(req.secFetchSite || '').toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new InfluencerError('not-local', 'Cross-site write requests are rejected', 403)
  }
  const parsedHost = parseLocalHostHeader(req.host)
  if (parsedHost && !parsedHost.valid) {
    throw new InfluencerError('not-local', 'Non-local Host rejected', 403)
  }
  const checkPort = parsedHost ? parsedHost.port : null
  if (req.origin && !isLocalUrlHeader(req.origin, { requireRootPath: true, expectedPort: checkPort })) {
    throw new InfluencerError('not-local', 'Non-local Origin rejected', 403)
  }
  if (req.referer && !isLocalUrlHeader(req.referer, { requireRootPath: false, expectedPort: checkPort })) {
    throw new InfluencerError('not-local', 'Non-local Referer rejected', 403)
  }
}

export function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'refused-secret', message: 'Refused to emit sensitive value' }))
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(text)
}

function sendStream(res, status, stream) {
  let rs = null
  let cleaned = false
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (rs && !rs.destroyed) rs.destroy()
    if (stream?.fileHandle && typeof stream.fileHandle.close === 'function') {
      void stream.fileHandle.close().catch((err) => {
        console.warn('omnimux-influencer: stream close error', err?.message)
      })
    }
  }
  res.once?.('close', cleanup)
  res.once?.('error', cleanup)
  try {
    res.writeHead(status, {
      'Content-Type': stream.mime,
      'Content-Length': String(stream.size),
      'Cache-Control': 'private, max-age=30',
      ...MEDIA_SECURITY_HEADERS,
    })
    rs = stream.createStream ? stream.createStream() : createReadStream(stream.absolutePath)
    rs.once('close', cleanup)
    rs.on('error', () => {
      cleanup()
      if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: 'Media stream failed' })
      else res.destroy?.()
    })
    rs.pipe(res)
  } catch (err) {
    cleanup()
    throw err
  }
}

export async function readJsonBody(req, maxBytes = DEFAULT_JSON_BODY_MAX_BYTES) {
  const rawLen = headerOf(req, 'content-length')
  if (rawLen !== undefined) {
    const declared = Number.parseInt(String(rawLen), 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume?.()
      throw new InfluencerError('payload-too-large', 'Request body exceeds allowed size limit', 413)
    }
  }
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      req.destroy?.()
      throw new InfluencerError('payload-too-large', 'Request body exceeds allowed size limit', 413)
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch (err) {
    throw new InfluencerError('invalid-json', `Malformed JSON request body: ${err.message}`, 400)
  }
}

function headerOf(req, name) {
  const val = req.headers?.[name]
  return Array.isArray(val) ? val[0] : val
}

function hostRequestRejection(req, getConnection, peer) {
  if (peer !== undefined && peer !== null && typeof peer === 'object') return undefined
  try {
    const connection = getConnection?.()
    if (typeof connection?.requestRejection !== 'function') return 503
    const rejection = connection.requestRejection(req)
    return rejection === undefined
      ? undefined
      : (Number.isInteger(rejection) && rejection >= 400 && rejection <= 599 ? rejection : 403)
  } catch (err) {
    console.warn('omnimux-influencer: requestRejection threw', err?.message)
    return 503
  }
}

export function createHttpHandler(service, logger) {
  async function dispatch(req) {
    try {
      const method = String(req.method || 'GET').toUpperCase()
      const parsedUrl = new URL(req.url || `${ROUTE_PREFIX}/overview`, 'http://127.0.0.1')
      const pathname = parsedUrl.pathname.startsWith(ROUTE_PREFIX)
        ? parsedUrl.pathname.slice(ROUTE_PREFIX.length) || '/'
        : parsedUrl.pathname
      const body = req.body && typeof req.body === 'object' ? req.body : {}

      if (method !== 'GET' && method !== 'HEAD') {
        assertLocalWrite(req)
      }

      const staticMatch = /^\/static\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && staticMatch) {
        const file = basename(decodeURIComponent(staticMatch[1]))
        if (!STATIC_ASSET_FILES.has(file)) {
          throw new InfluencerError('not-found', 'Static asset not found', 404)
        }
        const abs = join(assetsDir, file)
        if (!existsSync(abs)) {
          throw new InfluencerError('not-found', 'Static asset missing', 404)
        }
        const st = statSync(abs)
        return {
          status: 200,
          stream: {
            absolutePath: abs,
            size: st.size,
            mime: 'image/webp',
            createStream: () => createReadStream(abs),
          },
        }
      }

      const mediaMatch = /^\/media\/(uploads|outputs|cache)\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && mediaMatch) {
        const stream = await service.uploads.openBucketStream(mediaMatch[1], mediaMatch[2])
        return { status: 200, stream }
      }

      if (method === 'GET' && (pathname === '/overview' || pathname === '/state')) {
        return { status: 200, body: await service.getOverview() }
      }
      if (method === 'GET' && pathname === '/model-config') {
        return { status: 200, body: service.getModelConfig() }
      }
      if (method === 'PUT' && pathname === '/model-config') {
        return { status: 200, body: service.updateModelConfig(body) }
      }
      if (method === 'POST' && pathname === '/model-config/reset') {
        return { status: 200, body: service.resetModelConfig(body.roles) }
      }
      if (method === 'POST' && pathname === '/randomize') {
        return { status: 200, body: service.randomize(body) }
      }
      if (method === 'POST' && pathname === '/generate/character') {
        return { status: 200, body: { task: await service.generateCharacterSheet({ ...body, wait: body.wait === true }) } }
      }
      if (method === 'POST' && pathname === '/generate/multiview') {
        return { status: 200, body: { task: await service.generateMultiView({ ...body, wait: body.wait === true }) } }
      }
      if (method === 'POST' && pathname === '/plan/motion') {
        return { status: 200, body: await service.planMotion(body) }
      }
      if (method === 'POST' && pathname === '/plan/recreate') {
        return { status: 200, body: await service.planRecreate(body) }
      }
      if (method === 'POST' && pathname === '/plan/recreate/cancel') {
        return { status: 200, body: service.cancelRecreate(body) }
      }
      if (method === 'POST' && pathname === '/generate/motion') {
        return { status: 200, body: { task: await service.generateMotionVideo({ ...body, wait: body.wait === true }) } }
      }
      if (method === 'GET' && pathname === '/tasks') {
        return { status: 200, body: service.listTasks() }
      }
      const taskDetailMatch = /^\/tasks\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && taskDetailMatch) {
        return { status: 200, body: service.getTask(decodeURIComponent(taskDetailMatch[1])) }
      }
      if (method === 'DELETE' && taskDetailMatch) {
        return {
          status: 200,
          body: service.deleteTask({
            taskId: decodeURIComponent(taskDetailMatch[1]),
            confirm: body.confirm === true,
          }),
        }
      }
      const taskRetryMatch = /^\/tasks\/([^/]+)\/retry$/.exec(pathname)
      if (method === 'POST' && taskRetryMatch) {
        return { status: 200, body: { task: await service.retryTask(decodeURIComponent(taskRetryMatch[1]), { wait: body.wait === true }) } }
      }
      if (method === 'GET' && pathname === '/references') {
        return { status: 200, body: await service.listReferences() }
      }
      if (method === 'POST' && pathname === '/upload') {
        return {
          status: 200,
          body: {
            item: await service.uploadFile({
              ...body,
              target: body.target,
              mode: body.mode,
              onlyText: body.onlyText,
              role: body.role,
            }),
          },
        }
      }
      if (method === 'POST' && pathname === '/pick-file') {
        return {
          status: 200,
          body: await service.pickNativeFile({
            ...body,
            target: body.target,
            mode: body.mode,
            onlyText: body.onlyText,
            role: body.role,
          }),
        }
      }
      if (method === 'POST' && pathname === '/assets/save') {
        return { status: 200, body: await service.saveToAssetLibrary(body, { allowLocalPath: false }) }
      }
      if (method === 'POST' && pathname === '/local-presets') {
        return { status: 200, body: { preset: service.saveLocalPreset(body) } }
      }
      const presetDelMatch = /^\/local-presets\/([^/]+)$/.exec(pathname)
      if (method === 'DELETE' && presetDelMatch) {
        const deleted = service.deleteLocalPreset(decodeURIComponent(presetDelMatch[1]))
        if (!deleted) throw new InfluencerError('not-found', 'Local preset not found', 404)
        return { status: 200, body: { deleted: true } }
      }

      throw new InfluencerError('not-found', `Route not found: ${method} ${pathname}`, 404)
    } catch (err) {
      logger?.warn?.('omnimux-influencer: http handler error', { code: err?.code, message: err?.message })
      return {
        status: httpStatusForError(err),
        body: {
          error: err?.code || 'internal',
          message: err?.message || 'Internal error',
          ...(err?.details !== undefined ? { details: err.details } : {}),
        },
      }
    }
  }

  return { dispatch }
}

export function registerInfluencerRoutes(webServer, service, logger, deps = {}) {
  const handler = createHttpHandler(service, logger)
  const dispose = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      let clientClosed = false
      const onClose = () => { clientClosed = true }
      res.once?.('close', onClose)
      req?.once?.('aborted', onClose)
      try {
        const rejection = hostRequestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: 'request-denied', message: 'Host authentication required' })
          return
        }
        const method = String(req.method || 'GET').toUpperCase()
        const reqPath = new URL(req.url || `${ROUTE_PREFIX}/overview`, 'http://127.0.0.1').pathname
        const maxBodyBytes = reqPath === `${ROUTE_PREFIX}/upload` ? UPLOAD_JSON_BODY_MAX_BYTES : DEFAULT_JSON_BODY_MAX_BYTES
        const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJsonBody(req, maxBodyBytes) : undefined
        const result = await handler.dispatch({
          method,
          url: req.url || `${ROUTE_PREFIX}/overview`,
          host: headerOf(req, 'host'),
          origin: headerOf(req, 'origin'),
          referer: headerOf(req, 'referer'),
          secFetchSite: headerOf(req, 'sec-fetch-site'),
          body,
        })
        if (clientClosed || req?.aborted || res.destroyed || res.writableEnded || res.closed) {
          if (result.stream?.fileHandle && typeof result.stream.fileHandle.close === 'function') {
            await result.stream.fileHandle.close().catch((err) => {
              logger?.warn?.('omnimux-influencer: aborted stream close failed', { error: err?.message })
            })
          }
          return
        }
        if (result.stream) {
          res.removeListener?.('close', onClose)
          sendStream(res, result.status, result.stream)
        } else {
          sendJson(res, result.status, result.body)
        }
      } catch (err) {
        logger?.warn?.('omnimux-influencer: request pipeline failed', { error: err?.message })
        if (!clientClosed && !res.destroyed && !res.writableEnded && !res.closed) {
          sendJson(res, httpStatusForError(err), { error: err?.code || 'internal', message: err?.message || 'Internal error' })
        }
      } finally {
        res.removeListener?.('close', onClose)
        req?.removeListener?.('aborted', onClose)
      }
    },
  })
  return () => {
    dispose()
  }
}
