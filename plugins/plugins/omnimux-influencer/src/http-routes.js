import { constants } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import {
  HttpBodyError,
  readJsonBody as hostKitReadJsonBody,
  sendJson as hostKitSendJson,
  requestRejection,
} from '../lib/host-kit.js'
import { httpStatusForError, InfluencerError } from './errors.js'
import { sniffMediaFormat } from './media-security.js'
import { resolveContainedFilePath } from './paths.js'

const MAX_JSON_BODY = 1024 * 1024

function decodePathSegment(raw) {
  let decoded
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    throw new InfluencerError('invalid-input', 'Malformed URL encoding', 400)
  }
  if (decoded.includes('\0')) {
    throw new InfluencerError('invalid-input', 'Invalid path segment', 400)
  }
  return decoded
}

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

function sendJson(res, status, data) {
  return hostKitSendJson(res, status, data, {
    headers: { 'cache-control': 'no-store' },
    secretGuard: (text) => SECRET_PATTERNS.some((re) => re.test(text)),
    secretErrorBody: { error: 'response redacted due to secret policy', code: 'secret-redacted' },
  })
}

async function readJsonBody(req) {
  try {
    const parsed = await hostKitReadJsonBody(req, {
      maxBytes: MAX_JSON_BODY,
      checkContentLength: true,
      onInvalidJson: 'throw',
    })
    return parsed ?? {}
  } catch (err) {
    if (err instanceof HttpBodyError) {
      if (err.code === 'payload-too-large') {
        throw new InfluencerError('payload-too-large', err.message, 413)
      }
      throw new InfluencerError('invalid-json', err.message, 400)
    }
    throw err
  }
}

async function serveContainedMediaFile(res, baseDir, rawName, logger = null) {
  const absPath = resolveContainedFilePath(baseDir, rawName)
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)
  let fh
  try {
    fh = await openFile(absPath, openFlags)
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ELOOP' || err?.code === 'ENOTDIR') {
      return sendJson(res, 404, { error: 'File not found', code: 'not-found' })
    }
    throw err
  }
  let handedOff = false
  try {
    const stat = await fh.stat()
    if (!stat.isFile()) {
      return sendJson(res, 404, { error: 'File not found', code: 'not-found' })
    }
    const head = Buffer.alloc(64)
    const { bytesRead } = await fh.read(head, 0, head.length, 0)
    const sniffed = sniffMediaFormat(head.subarray(0, bytesRead))
    const headers = {
      ...MEDIA_SECURITY_HEADERS,
      'content-type': sniffed ? sniffed.mime : 'application/octet-stream',
      'content-length': String(stat.size),
      'cache-control': 'no-store',
    }
    if (!sniffed) {
      headers['content-disposition'] = 'attachment'
    }
    res.writeHead(200, headers)
    const stream = fh.createReadStream({ start: 0, autoClose: true })
    handedOff = true
    stream.on('error', () => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'Failed to read file', code: 'io-error' })
      } else {
        res.destroy()
      }
    })
    res.on('close', () => {
      stream.destroy()
    })
    stream.pipe(res)
  } finally {
    if (!handedOff) {
      await fh.close().catch((closeErr) => {
        if (logger?.warn) {
          logger.warn('omnimux-influencer: failed to close media file handle', { error: closeErr?.message })
        } else {
          console.warn('omnimux-influencer: failed to close media file handle', closeErr?.message)
        }
      })
    }
  }
}

export function createInfluencerHttpHandler(service, opts = {}) {
  return async function handleInfluencerHttp(req, res, peer) {
    try {
      const denied = requestRejection(req, opts.getConnection, peer)
      if (denied !== undefined) {
        return sendJson(res, denied, { error: 'request-denied' })
      }
      const method = (req.method || 'GET').toUpperCase()
      const urlObj = new URL(req.url || '/omnimux/influencer', 'http://localhost')
      const pathname = urlObj.pathname

      if (method === 'GET' && pathname === '/omnimux/influencer/config') {
        return sendJson(res, 200, await service.getConfig())
      }

      if (method === 'GET' && pathname === '/omnimux/influencer/overview') {
        const tier = urlObj.searchParams.get('tier') || undefined
        const locale = urlObj.searchParams.get('locale') || undefined
        const includeStyles = urlObj.searchParams.get('includeStyles') === '1'
        return sendJson(res, 200, await service.getOverview({ tier, locale, includeStyles }))
      }

      if (method === 'GET' && pathname === '/omnimux/influencer/tasks') {
        return sendJson(res, 200, await service.listTasks({
          page: urlObj.searchParams.get('page') || undefined,
          pageSize: urlObj.searchParams.get('pageSize') || urlObj.searchParams.get('page_size') || undefined,
          kind: urlObj.searchParams.get('kind') || undefined,
          status: urlObj.searchParams.get('status') || undefined,
          parentTaskId: urlObj.searchParams.get('parentTaskId') || urlObj.searchParams.get('parent_task_id') || undefined,
        }))
      }

      if (method === 'GET' && pathname.startsWith('/omnimux/influencer/tasks/')) {
        const rest = pathname.slice('/omnimux/influencer/tasks/'.length)
        const taskId = decodePathSegment(rest)
        return sendJson(res, 200, await service.listTasks({ taskId }))
      }

      if (method === 'POST' && pathname === '/omnimux/influencer/assets/sync-cloud') {
        const body = await readJsonBody(req)
        return sendJson(res, 200, await service.syncCloudArtifact(body))
      }

      if (method === 'POST' && pathname === '/omnimux/influencer/chat-handoff') {
        const body = await readJsonBody(req)
        return sendJson(res, 200, await service.prepareChatHandoff(body))
      }

      if (method === 'GET' && pathname.startsWith('/omnimux/influencer/outputs/')) {
        const rawName = decodePathSegment(pathname.slice('/omnimux/influencer/outputs/'.length))
        return await serveContainedMediaFile(res, service.outputsDir, rawName, opts.logger)
      }

      if (method === 'GET' && pathname.startsWith('/omnimux/influencer/cache/')) {
        const rawName = decodePathSegment(pathname.slice('/omnimux/influencer/cache/'.length))
        return await serveContainedMediaFile(res, service.cacheDir, rawName, opts.logger)
      }

      return sendJson(res, 404, { error: 'Not found', code: 'not-found' })
    } catch (err) {
      const status = httpStatusForError(err)
      return sendJson(res, status, {
        error: err?.message || 'Internal error',
        code: err?.code || 'internal-error',
        ...(err?.details ? { details: err.details } : {}),
      })
    }
  }
}

export function registerInfluencerRoutes(webServer, service, opts = {}) {
  const handler = createInfluencerHttpHandler(service, opts)
  const stopPrefix = webServer.register({
    kind: 'prefix',
    path: '/omnimux/influencer',
    auth: 'required',
    handler,
  })
  return () => {
    stopPrefix?.()
  }
}
