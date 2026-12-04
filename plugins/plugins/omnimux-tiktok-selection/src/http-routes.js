import { createReadStream } from 'node:fs'
import { SelectionError, httpStatusForError } from './errors.js'

export const ROUTE_PREFIX = '/omnimux/tiktok-selection'
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const MAX_JSON_BODY_BYTES = 4 * 1024 * 1024
const SNAPSHOT_IMPORT_PATH = '/discovery/import'
const MAX_SNAPSHOT_IMPORT_BODY_BYTES = 16 * 1024 * 1024
// Block actual secret values without false-positiving on ordinary product titles
// or TikTok Shop URL slugs such as "...mask-hyaluronic-acid-serum..." or "sk-ii-facial-treatment-...".
export const SECRET_PATTERNS = [
  /(?:^|[^A-Za-z0-9_-])sk-(?:(?:ant-api\d+|or-v\d+|proj|live|test|svcacct|admin)-[A-Za-z0-9_-]{16,}|[A-Za-z0-9_]{16,})/,
  /\b(?:access_token|refresh_token|api[_-]?key|client_secret|authorization)\s*\\?["']?\s*[:=]\s*\\?["']?(?:Bearer\s+)?[A-Za-z0-9._-]{16,}/i,
  /\bBearer\s+[A-Za-z0-9._-]{16,}/i,
]

export function assertLocalWrite(req) {
  const secFetchSite = String(req.secFetchSite || '').trim().toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new SelectionError('not-local', 'Cross-site write requests are rejected')
  }
  let expectedOrigin = null
  if (req.host !== undefined) {
    if (typeof req.host !== 'string' || !req.host || /[\s/?#@\\]/.test(req.host)) {
      throw new SelectionError('not-local', 'Invalid Host header rejected')
    }
    try {
      const expectedUrl = new URL(`${req.secure === true ? 'https' : 'http'}://${req.host}`)
      if (expectedUrl.username || expectedUrl.password || expectedUrl.host !== req.host || !LOCAL_HOSTS.has(expectedUrl.hostname)) {
        throw new SelectionError('not-local', 'Non-local Host header rejected')
      }
      expectedOrigin = expectedUrl.origin
    } catch (err) {
      if (err instanceof SelectionError) throw err
      throw new SelectionError('not-local', 'Invalid Host header rejected')
    }
  }
  for (const [label, candidate, canonicalOriginOnly] of [
    ['Origin', req.origin, true],
    ['Referer', req.referer, false],
  ]) {
    if (candidate === undefined || candidate === '') continue
    if (typeof candidate !== 'string') {
      throw new SelectionError('not-local', `Non-local ${label} rejected`)
    }
    let parsed
    try {
      parsed = new URL(candidate)
    } catch {
      throw new SelectionError('not-local', `Non-local ${label} rejected`)
    }
    if (
      parsed.username
      || parsed.password
      || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      || !LOCAL_HOSTS.has(parsed.hostname)
      || (canonicalOriginOnly && parsed.origin !== candidate)
    ) {
      throw new SelectionError('not-local', `Non-local ${label} rejected`)
    }
    if (expectedOrigin !== null && parsed.origin !== expectedOrigin) {
      throw new SelectionError('not-local', `Cross-origin ${label} rejected`)
    }
  }
}

export function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  if (SECRET_PATTERNS.some((pattern) => pattern.test(text))) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'refused to emit a secret' }))
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(text)
}

const MEDIA_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
}

export function sendMediaStream(res, status, stream) {
  let rs = null
  let cleaned = false
  const closeHandle = () => {
    if (stream?.fileHandle && typeof stream.fileHandle.close === 'function') {
      void stream.fileHandle.close().catch(() => {})
    }
  }
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (rs && !rs.destroyed) rs.destroy()
    closeHandle()
  }
  res.once('close', cleanup)
  res.once('error', cleanup)
  if (res.destroyed || res.writableEnded || res.closed) {
    cleanup()
    return
  }
  try {
    res.writeHead(status, {
      'Content-Type': stream.mime,
      'Content-Length': String(stream.size),
      'Cache-Control': 'private, max-age=30',
      ...MEDIA_SECURITY_HEADERS,
    })
    if (res.destroyed || res.writableEnded || res.closed) {
      cleanup()
      return
    }
    rs = stream.fileHandle && typeof stream.fileHandle.createReadStream === 'function'
      ? stream.fileHandle.createReadStream({ start: 0, autoClose: true })
      : createReadStream(stream.absolutePath)
    rs.once('close', cleanup)
    rs.on('error', () => {
      cleanup()
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal', message: 'Media stream failed' })
        return
      }
      if (!res.destroyed) res.destroy()
    })
    if (res.destroyed || res.writableEnded || res.closed) {
      cleanup()
      return
    }
    rs.pipe(res)
  } catch (err) {
    cleanup()
    throw err
  }
}

export async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const tooLarge = () => new SelectionError('payload-too-large', `request body exceeds ${maxBytes} bytes`)
  if (Number(headerOf(req, 'content-length')) > maxBytes) throw tooLarge()

  const chunks = []
  let bytes = 0
  // Keep the socket open long enough to send a 413 when the limit is reached.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxBytes) throw tooLarge()
    chunks.push(buffer)
  }
  if (bytes === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
  } catch (err) {
    throw new SelectionError('invalid-json', `Malformed JSON request body: ${err.message}`)
  }
}

function queryToObject(searchParams) {
  const out = {}
  for (const [k, v] of searchParams.entries()) {
    if (v === 'true') out[k] = true
    else if (v === 'false') out[k] = false
    else out[k] = v
  }
  return out
}

function parseRouteUrl(url) {
  const { pathname, searchParams } = new URL(url || `${ROUTE_PREFIX}/overview`, 'http://127.0.0.1')
  return {
    pathname: pathname.startsWith(ROUTE_PREFIX) ? pathname.slice(ROUTE_PREFIX.length) || '/' : pathname,
    searchParams,
  }
}

export function createHttpHandler(dispatcher, logger) {
  async function dispatch(req) {
    try {
      const method = String(req.method || 'GET').toUpperCase()
      const { pathname, searchParams } = parseRouteUrl(req.url)
      const query = queryToObject(searchParams)
      const body = req.body && typeof req.body === 'object' ? req.body : {}

      if (method !== 'GET' && method !== 'HEAD') {
        assertLocalWrite(req)
      }

      if (method === 'GET' && (pathname === '/overview' || pathname === '/state')) {
        return { status: 200, body: await dispatcher.getOverview() }
      }
      if (method === 'POST' && pathname === '/discovery/rank') {
        return { status: 200, body: await dispatcher.queryRank(body) }
      }
      if (method === 'POST' && pathname === '/discovery/search') {
        return { status: 200, body: await dispatcher.searchProducts(body) }
      }
      if (method === 'POST' && pathname === SNAPSHOT_IMPORT_PATH) {
        return { status: 200, body: await dispatcher.importSnapshot(body) }
      }
      if (method === 'POST' && pathname === '/discovery/detail') {
        return { status: 200, body: await dispatcher.getProductDetail(body) }
      }
      if (method === 'POST' && pathname === '/gate/dry-run') {
        return { status: 200, body: await dispatcher.gateDryRun(body) }
      }
      if (method === 'GET' && pathname === '/tasks') {
        return { status: 200, body: await dispatcher.listTasks(query) }
      }
      if (method === 'POST' && pathname === '/tasks') {
        return { status: 200, body: await dispatcher.createTask(body) }
      }
      const taskDetailMatch = /^\/tasks\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && taskDetailMatch) {
        return { status: 200, body: await dispatcher.getTask({ taskId: decodeURIComponent(taskDetailMatch[1]) }) }
      }
      const taskCtrlMatch = /^\/tasks\/([^/]+)\/control$/.exec(pathname)
      if (method === 'POST' && taskCtrlMatch) {
        return { status: 200, body: await dispatcher.controlTask({ ...body, taskId: decodeURIComponent(taskCtrlMatch[1]) }) }
      }
      if (method === 'GET' && pathname === '/library') {
        return { status: 200, body: await dispatcher.listLibrary(query) }
      }
      if (method === 'POST' && pathname === '/library/ingest') {
        return { status: 200, body: await dispatcher.ingestProducts(body) }
      }
      if (method === 'POST' && pathname === '/library/status') {
        return { status: 200, body: await dispatcher.updateStatus(body) }
      }
      if (method === 'POST' && pathname === '/library/remove') {
        const res = await dispatcher.removeProducts(body)
        return { status: res?.ok === false ? 400 : 200, body: res }
      }
      if (method === 'POST' && pathname === '/assets/generate') {
        return { status: 200, body: await dispatcher.generateAssets(body) }
      }
      const mediaMatch = /^\/assets\/media\/([^/]+)\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && mediaMatch) {
        return {
          status: 200,
          stream: await dispatcher.getAssetMedia({
            itemId: decodeURIComponent(mediaMatch[1]),
            slotId: decodeURIComponent(mediaMatch[2]),
          }),
        }
      }
      if (method === 'GET' && pathname === '/schedules') {
        return { status: 200, body: await dispatcher.manageSchedule({ action: 'list' }) }
      }
      if (method === 'POST' && pathname === '/schedules') {
        const res = await dispatcher.manageSchedule(body)
        return { status: res?.ok === false ? 400 : 200, body: res }
      }
      if (method === 'GET' && pathname === '/runs') {
        return { status: 200, body: await dispatcher.listRuns(query) }
      }
      if (method === 'GET' && pathname === '/risk-words') {
        return { status: 200, body: await dispatcher.manageRiskWords({ action: 'list', ...query }) }
      }
      if (method === 'POST' && pathname === '/risk-words') {
        const res = await dispatcher.manageRiskWords(body)
        return { status: res?.ok === false ? 400 : 200, body: res }
      }
      if (method === 'GET' && pathname === '/settings') {
        return { status: 200, body: await dispatcher.manageSettings({ action: 'get' }) }
      }
      if (method === 'POST' && pathname === '/settings') {
        return { status: 200, body: await dispatcher.manageSettings(body) }
      }

      return { status: 404, body: { error: 'not-found', message: `Unknown route: ${method} ${pathname}` } }
    } catch (err) {
      const status = httpStatusForError(err)
      if (status >= 500) {
        logger?.warn?.('omnimux-tiktok-selection: HTTP dispatch error', { error: err?.message })
      }
      return {
        status,
        body: {
          error: err?.code || 'internal',
          message: err?.message || 'Internal error',
          ...(err?.details ? { details: err.details } : {}),
        },
      }
    }
  }

  return { dispatch }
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
    return rejection === undefined ? undefined : (Number.isInteger(rejection) && rejection >= 400 && rejection <= 599 ? rejection : 403)
  } catch {
    return 503
  }
}

export function registerSelectionRoutes(webServer, dispatcher, logger, deps = {}) {
  const handler = createHttpHandler(dispatcher, logger)
  const dispose = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      let clientClosed = false
      const onClientClose = () => { clientClosed = true }
      res.once?.('close', onClientClose)
      req?.once?.('aborted', onClientClose)
      try {
        const rejection = hostRequestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { error: 'request-denied', message: 'Host authentication required' })
          return
        }
        const request = {
          method: String(req.method || 'GET').toUpperCase(),
          url: req.url,
          origin: headerOf(req, 'origin'),
          referer: headerOf(req, 'referer'),
          secFetchSite: headerOf(req, 'sec-fetch-site'),
          host: headerOf(req, 'host'),
          secure: Boolean(req.socket?.encrypted),
        }
        let maxBytes = MAX_JSON_BODY_BYTES
        if (request.method === 'POST' && parseRouteUrl(request.url).pathname === SNAPSHOT_IMPORT_PATH) {
          // Snapshot files are sent as a string inside JSON, which adds escaping overhead.
          assertLocalWrite(request)
          maxBytes = MAX_SNAPSHOT_IMPORT_BODY_BYTES
        }
        const readsBody = request.method === 'POST' || request.method === 'PUT' || request.method === 'DELETE'
        const body = readsBody ? await readJsonBody(req, maxBytes) : undefined
        const result = await handler.dispatch({ ...request, body })
        if (clientClosed || req?.aborted || res.destroyed || res.writableEnded || res.closed) {
          if (result.stream?.fileHandle && typeof result.stream.fileHandle.close === 'function') {
            await result.stream.fileHandle.close().catch(() => {})
          }
          return
        }
        if (result.stream) {
          res.removeListener?.('close', onClientClose)
          sendMediaStream(res, result.status, result.stream)
        } else {
          sendJson(res, result.status, result.body)
        }
      } catch (err) {
        const bodyTooLarge = err instanceof SelectionError && err.code === 'payload-too-large'
        const localWriteDenied = err instanceof SelectionError && err.code === 'not-local'
        if (!bodyTooLarge && !localWriteDenied) {
          logger?.warn?.('omnimux-tiktok-selection: request failed', { error: err?.message })
        }
        if (!clientClosed && !res.destroyed && !res.writableEnded && !res.closed) {
          if (res.headersSent) {
            res.destroy?.()
          } else {
            if (bodyTooLarge || localWriteDenied) res.setHeader('Connection', 'close')
            sendJson(res, bodyTooLarge ? 413 : httpStatusForError(err), {
              error: err?.code || 'internal',
              message: err?.message || 'internal error',
            })
          }
        }
      } finally {
        res.removeListener?.('close', onClientClose)
        req?.removeListener?.('aborted', onClientClose)
      }
    },
  })
  return () => {
    dispose()
  }
}
