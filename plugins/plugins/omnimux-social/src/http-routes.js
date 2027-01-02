import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { ROUTE_PREFIX } from './constants.js'
import { SocialError, httpStatusForError } from './errors.js'
import { MAX_UPLOAD_BYTES } from './publish/media-store.js'
import { containsLeakedSecret, redactAny, redactLogLine } from './redact.js'
import {
  hostRequestRejection as hostKitRequestRejection,
  HttpBodyError,
  parseByteRange as hostKitParseByteRange,
  readJsonBody as hostKitReadJsonBody,
  sendJson as hostKitSendJson,
} from '../lib/host-kit.js'

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024

function isAllowedOrigin(raw, expectedHost) {
  if (!raw) return true
  try {
    const parsed = new URL(raw)
    if (!LOCAL_HOSTS.has(parsed.hostname)) return false
    if (expectedHost && parsed.host.toLowerCase() !== String(expectedHost).toLowerCase()) {
      return false
    }
    return true
  } catch (err) {
    console.warn('omnimux-social: invalid origin header rejected', err instanceof Error ? err.message : String(err))
    return false
  }
}

export function assertLocalWrite(req) {
  const secFetchSite = String(req.secFetchSite || '').toLowerCase()
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    throw new SocialError('not-local', 'Cross-site write requests are rejected')
  }
  if (req.origin && !isAllowedOrigin(req.origin, req.host)) {
    throw new SocialError('not-local', 'Non-local or cross-port Origin rejected')
  }
  if (req.referer && !isAllowedOrigin(req.referer, req.host)) {
    throw new SocialError('not-local', 'Non-local or cross-port Referer rejected')
  }
}

export function sendJson(res, status, body, meta = {}) {
  hostKitSendJson(res, status, body, {
    secretGuard: containsLeakedSecret,
    secretErrorBody: { ok: false, error: 'secret-redaction-guard', message: 'Refused to emit secret material' },
    onSecretBlocked: () => meta.logger?.warn?.('omnimux-social: secret-redaction-guard blocked HTTP response', {
      route: meta.route || 'unknown',
      status,
    }),
  })
}

export async function readJsonBody(req) {
  try {
    return await hostKitReadJsonBody(req, { maxBytes: MAX_JSON_BODY_BYTES, onInvalidJson: 'throw' })
  } catch (err) {
    if (err instanceof HttpBodyError && err.code === 'payload-too-large') {
      throw new SocialError('invalid-input', 'Request body exceeds 2 MiB limit')
    }
    throw new SocialError('invalid-json', err instanceof Error ? err.message : String(err))
  }
}

export async function readBinaryBody(req, maxBytes = MAX_UPLOAD_BYTES) {
  const contentLen = headerOf(req, 'content-length')
  if (contentLen !== undefined) {
    const rawLen = String(contentLen).trim()
    const declared = Number(rawLen)
    if (!/^\d+$/.test(rawLen) || !Number.isSafeInteger(declared)) {
      throw new SocialError('invalid-input', 'Invalid Content-Length header')
    }
    if (declared > maxBytes) {
      throw new SocialError('payload-too-large', `Upload payload exceeds ${maxBytes} bytes limit`)
    }
  }
  const chunks = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > maxBytes) {
      throw new SocialError('payload-too-large', `Upload payload exceeds ${maxBytes} bytes limit`)
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function decodeHeaderFileName(rawHeader, logger) {
  if (typeof rawHeader !== 'string' || !rawHeader.trim()) return undefined
  try {
    return decodeURIComponent(rawHeader.trim())
  } catch (err) {
    logger?.warn?.('omnimux-social: invalid x-file-name header encoding ignored', {
      error: err instanceof Error ? err.message : String(err),
    })
    return undefined
  }
}

function parseByteRange(rangeHeader, totalSize) {
  if (!rangeHeader || !Number.isFinite(totalSize) || totalSize <= 0) return null
  return hostKitParseByteRange(rangeHeader, totalSize, { strict: true })
}

function pipePreviewStream(res, absolutePath, range, logger) {
  const fileStream = range
    ? createReadStream(absolutePath, { start: range.start, end: range.end })
    : createReadStream(absolutePath)
  fileStream.on('error', (err) => {
    logger?.warn?.('omnimux-social: media preview stream failed', { error: err instanceof Error ? err.message : String(err) })
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: 'internal', message: 'Failed to read media preview stream' })
      return
    }
    res.destroy()
  })
  res.on?.('close', () => {
    if (!res.writableEnded) fileStream.destroy()
  })
  fileStream.pipe(res)
}

export function sendMediaPreview(res, req, preview, logger) {
  const safeHeaders = {
    'Content-Type': preview.mimeType || 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'private, max-age=300',
    ...(preview.safeInline ? {} : { 'Content-Disposition': 'attachment' }),
  }
  const size = Number.isFinite(preview.size) && preview.size >= 0 ? Number(preview.size) : null
  const isHead = String(req?.method || 'GET').toUpperCase() === 'HEAD'

  if (size !== null) {
    const range = parseByteRange(headerOf(req, 'range'), size)
    if (range && 'invalid' in range) {
      res.writeHead(416, {
        ...safeHeaders,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes */${size}`,
      })
      res.end()
      return
    }
    if (range) {
      res.writeHead(206, {
        ...safeHeaders,
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
        'Content-Length': String(range.end - range.start + 1),
      })
      if (isHead) {
        res.end()
        return
      }
      pipePreviewStream(res, preview.absolutePath, range, logger)
      return
    }
  }

  res.writeHead(200, {
    ...safeHeaders,
    ...(size !== null ? { 'Accept-Ranges': 'bytes', 'Content-Length': String(size) } : {}),
  })
  if (isHead || size === 0) {
    res.end()
    return
  }
  pipePreviewStream(res, preview.absolutePath, null, logger)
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

function withConfirmStatus(res) {
  if (res?.ok === false && res?.error === 'confirmation-required') {
    return { status: 400, body: res }
  }
  const queued = Boolean(
    res?.ok !== false &&
    (res?.record?.status === 'queued' ||
      res?.run?.status === 'queued' ||
      (Array.isArray(res?.record?.tasks) && res.record.tasks.some((t) => t.status === 'queued'))),
  )
  return {
    status: queued ? 202 : 200,
    body: res,
  }
}

export function createHttpHandler(dispatcher, logger) {
  async function dispatch(req) {
    try {
      const method = String(req.method || 'GET').toUpperCase()
      const parsedUrl = new URL(req.url || `${ROUTE_PREFIX}/overview`, 'http://127.0.0.1')
      const pathname = parsedUrl.pathname.startsWith(ROUTE_PREFIX)
        ? parsedUrl.pathname.slice(ROUTE_PREFIX.length) || '/'
        : parsedUrl.pathname
      const query = queryToObject(parsedUrl.searchParams)
      const body = req.body && typeof req.body === 'object' ? req.body : {}

      if (method !== 'GET' && method !== 'HEAD') {
        assertLocalWrite(req)
      }

      // Overview & Runtime
      if (method === 'GET' && (pathname === '/overview' || pathname === '/status')) {
        return { status: 200, body: await dispatcher.getOverview() }
      }
      if (method === 'POST' && pathname === '/workspace/settings') {
        return { status: 200, body: await dispatcher.updateWorkspaceSettings(body) }
      }
      if (method === 'POST' && pathname === '/official/connect') {
        return { status: 200, body: await dispatcher.startOfficialConnect(body) }
      }
      if (method === 'POST' && pathname === '/official/accounts/refresh') {
        return { status: 200, body: await dispatcher.refreshOfficialAccounts() }
      }
      const officialCreatorMatch = /^\/official\/accounts\/([^/]+)\/creator-info$/.exec(pathname)
      if (method === 'GET' && officialCreatorMatch) {
        return {
          status: 200,
          body: await dispatcher.getOfficialCreatorInfo({ accountId: decodeURIComponent(officialCreatorMatch[1]) }),
        }
      }
      if (method === 'POST' && pathname === '/runtime') {
        return withConfirmStatus(await dispatcher.manageRuntime(body, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/runtime/paths') {
        return withConfirmStatus(await dispatcher.configurePaths(body, { caller: 'ui' }))
      }
      if (method === 'GET' && pathname === '/runtime/sessions') {
        return { status: 200, body: { ok: true, ...dispatcher.getResidentSessions() } }
      }
      if (method === 'POST' && pathname === '/runtime/sessions/release') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'release_sessions' }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/runtime/diagnostics') {
        return { status: 200, body: await dispatcher.getDiagnostics() }
      }
      if (method === 'GET' && pathname === '/progress/tasks') {
        return { status: 200, body: await dispatcher.listProgressTasks(query) }
      }
      if (method === 'POST' && pathname === '/progress/clear') {
        return { status: 200, body: await dispatcher.clearProgressTasks() }
      }

      // Accounts Matrix & Consistency
      if (method === 'GET' && pathname === '/accounts') {
        return { status: 200, body: await dispatcher.listAccounts(query) }
      }
      if (method === 'POST' && pathname === '/accounts') {
        return { status: 200, body: await dispatcher.manageAccount({ ...body, action: 'create' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/accounts/consistency') {
        return { status: 200, body: await dispatcher.checkConsistency({}) }
      }
      if (method === 'POST' && pathname === '/accounts/batch') {
        return withConfirmStatus(await dispatcher.manageAccount({ ...body, action: 'batch' }, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/accounts/login/start') {
        return { status: 200, body: await dispatcher.manageAccount({ ...body, action: 'start_login' }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/accounts/login/sessions') {
        return { status: 200, body: await dispatcher.manageAccount({ action: 'login_status' }, { caller: 'ui' }) }
      }
      const accLoginCancelMatch = /^\/accounts\/login\/([^/]+)\/cancel$/.exec(pathname)
      if (method === 'POST' && accLoginCancelMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { action: 'cancel_login', sessionId: decodeURIComponent(accLoginCancelMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const accLoginConfirmMatch = /^\/accounts\/login\/([^/]+)\/confirm$/.exec(pathname)
      if (method === 'POST' && accLoginConfirmMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { ...body, action: 'confirm_device_login', sessionId: decodeURIComponent(accLoginConfirmMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const accLoginGetMatch = /^\/accounts\/login\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && accLoginGetMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { action: 'login_status', sessionId: decodeURIComponent(accLoginGetMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const accAgentMatch = /^\/accounts\/([^/]+)\/agent-usable$/.exec(pathname)
      if (method === 'POST' && accAgentMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            {
              action: 'update',
              accountId: decodeURIComponent(accAgentMatch[1]),
              agent_usable: Boolean(body.agent_usable),
            },
            { caller: 'ui' },
          ),
        }
      }
      const accProbeMatch = /^\/accounts\/([^/]+)\/probe-login$/.exec(pathname)
      if (method === 'POST' && accProbeMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { action: 'probe_login', accountId: decodeURIComponent(accProbeMatch[1]), ...body },
            { caller: 'ui' },
          ),
        }
      }
      const accLaunchMatch = /^\/accounts\/([^/]+)\/launch$/.exec(pathname)
      if (method === 'POST' && accLaunchMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { action: 'launch_browser', accountId: decodeURIComponent(accLaunchMatch[1]), ...body },
            { caller: 'ui' },
          ),
        }
      }
      const accStopMatch = /^\/accounts\/([^/]+)\/stop$/.exec(pathname)
      if (method === 'POST' && accStopMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { action: 'stop_browser', accountId: decodeURIComponent(accStopMatch[1]), ...body },
            { caller: 'ui' },
          ),
        }
      }
      const accConsistencyMatch = /^\/accounts\/([^/]+)\/consistency$/.exec(pathname)
      if (method === 'POST' && accConsistencyMatch) {
        return {
          status: 200,
          body: await dispatcher.checkConsistency({ accountId: decodeURIComponent(accConsistencyMatch[1]) }),
        }
      }
      const accNetworkMatch = /^\/accounts\/([^/]+)\/check-network$/.exec(pathname)
      if (method === 'POST' && accNetworkMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAccount(
            { ...body, action: 'check_network', accountId: decodeURIComponent(accNetworkMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const accItemMatch = /^\/accounts\/([^/]+)$/.exec(pathname)
      if (accItemMatch) {
        const accountId = decodeURIComponent(accItemMatch[1])
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.getAccount(accountId) }
        }
        if (method === 'PATCH' || method === 'POST') {
          return withConfirmStatus(
            await dispatcher.manageAccount({ ...body, action: body.action || 'update', accountId }, { caller: 'ui' }),
          )
        }
        if (method === 'DELETE') {
          const rawDeleteProfile = body.deleteProfile ?? query.deleteProfile
          const deleteProfile = rawDeleteProfile === undefined
            ? undefined
            : typeof rawDeleteProfile === 'boolean'
              ? rawDeleteProfile
              : !/^(0|false|no|off)$/i.test(String(rawDeleteProfile).trim())
          return withConfirmStatus(
            await dispatcher.manageAccount(
              {
                action: 'delete',
                accountId,
                confirm: body.confirm ?? query.confirm,
                ...(deleteProfile !== undefined ? { deleteProfile } : {}),
              },
              { caller: 'ui' },
            ),
          )
        }
      }

      // Local iOS Devices
      if (method === 'GET' && pathname === '/devices') {
        return { status: 200, body: await dispatcher.manageDevices({ ...query, action: 'list' }, { caller: 'ui' }) }
      }
      if ((method === 'GET' || method === 'POST') && pathname === '/devices/discover') {
        return { status: 200, body: await dispatcher.manageDevices({ ...query, ...body, action: 'discover' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/devices') {
        return { status: 200, body: await dispatcher.manageDevices({ ...body, action: 'register' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/devices/probe') {
        return { status: 200, body: await dispatcher.manageDevices({ ...body, action: 'probe' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/devices/batch') {
        const res = await dispatcher.manageDevices({ ...body, action: 'batch' }, { caller: 'ui' })
        if (res?.accepted) return { status: 202, body: res }
        return withConfirmStatus(res)
      }
      const devBatchCancelMatch = /^\/devices\/batch\/([^/]+)\/cancel$/.exec(pathname)
      if (method === 'POST' && devBatchCancelMatch) {
        return {
          status: 200,
          body: await dispatcher.manageDevices(
            { action: 'cancel_batch', taskId: decodeURIComponent(devBatchCancelMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const devActionMatch = /^\/devices\/([^/]+)\/(connect|disconnect|health|diagnose|events|maintenance|release-lease|action|observe|batch-actions|launch-app|import-media)$/.exec(pathname)
      if (devActionMatch) {
        const deviceId = decodeURIComponent(devActionMatch[1])
        const op = devActionMatch[2]
        if (method === 'GET' && op === 'health') {
          return { status: 200, body: await dispatcher.manageDevices({ action: 'health', deviceId }, { caller: 'ui' }) }
        }
        if ((method === 'GET' || method === 'POST') && op === 'diagnose') {
          return { status: 200, body: await dispatcher.manageDevices({ action: 'diagnose', deviceId }, { caller: 'ui' }) }
        }
        if (method === 'GET' && op === 'events') {
          return { status: 200, body: await dispatcher.manageDevices({ action: 'events', deviceId, limit: query.limit }, { caller: 'ui' }) }
        }
        if ((method === 'GET' || method === 'POST') && op === 'observe') {
          const rawInclude = body?.includeImage ?? query.includeImage
          const includeImage = rawInclude === undefined
            ? undefined
            : typeof rawInclude === 'boolean'
              ? rawInclude
              : !/^(0|false|no|off)$/i.test(String(rawInclude).trim())
          const rawCompress = body?.compressImage ?? query.compressImage
          const compressImage = rawCompress === undefined
            ? undefined
            : typeof rawCompress === 'boolean'
              ? rawCompress
              : !/^(0|false|no|off)$/i.test(String(rawCompress).trim())
          const rawMaxElements = body?.maxElements ?? query.maxElements
          const maxElements = rawMaxElements !== undefined && rawMaxElements !== '' ? Number(rawMaxElements) : undefined
          const rawQuality = body?.imageQuality ?? query.imageQuality
          const imageQuality = rawQuality !== undefined && rawQuality !== '' ? Number(rawQuality) : undefined
          return {
            status: 200,
            body: await dispatcher.manageDevices(
              {
                action: 'observe',
                deviceId,
                ...(includeImage !== undefined ? { includeImage } : {}),
                ...(compressImage !== undefined ? { compressImage } : {}),
                ...(Number.isFinite(maxElements) ? { maxElements } : {}),
                ...(Number.isFinite(imageQuality) ? { imageQuality } : {}),
              },
              { caller: 'ui' },
            ),
          }
        }
        if (method === 'POST' && !['health', 'diagnose', 'events', 'observe'].includes(op)) {
          const actionMap = {
            connect: 'connect',
            disconnect: 'disconnect',
            maintenance: 'set_maintenance',
            'release-lease': 'release_lease',
            action: 'remote_action',
            'batch-actions': 'batch_actions',
            'launch-app': 'launch_app',
            'import-media': 'import_media',
          }
          const payload = op === 'action'
            ? { ...body, remoteAction: body.action || body.remoteAction, action: actionMap[op], deviceId }
            : { ...body, action: actionMap[op], deviceId }
          return { status: 200, body: await dispatcher.manageDevices(payload, { caller: 'ui' }) }
        }
      }
      const devItemMatch = /^\/devices\/([^/]+)$/.exec(pathname)
      if (devItemMatch) {
        const deviceId = decodeURIComponent(devItemMatch[1])
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageDevices({ action: 'get', deviceId }, { caller: 'ui' }) }
        }
        if (method === 'PATCH' || method === 'POST') {
          return { status: 200, body: await dispatcher.manageDevices({ ...body, action: body.action || 'update', deviceId }, { caller: 'ui' }) }
        }
        if (method === 'DELETE') {
          const rawDetach = body.detachAccounts ?? query.detachAccounts
          const detachAccounts = rawDetach === true || /^(1|true|yes)$/i.test(String(rawDetach || '').trim())
          return withConfirmStatus(
            await dispatcher.manageDevices(
              {
                action: 'remove',
                deviceId,
                confirm: body.confirm ?? query.confirm,
                detachAccounts,
              },
              { caller: 'ui' },
            ),
          )
        }
      }

      // Profiles & Personas
      if (method === 'GET' && pathname === '/profiles') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'list_profiles', query }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/personas') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'list_personas' }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/profiles/suggest-persona') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...query, action: 'suggest_persona' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/profiles/preview') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'preview_profile' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/profiles') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'upsert_profile' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/profiles/batch') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'batch_profiles' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/profiles/manage') {
        return withConfirmStatus(await dispatcher.manageRuntime(body, { caller: 'ui' }))
      }
      const launchMatch = /^\/profiles\/([^/]+)\/launch$/.exec(pathname)
      if (method === 'POST' && launchMatch) {
        return {
          status: 200,
          body: await dispatcher.manageRuntime(
            { ...body, action: 'launch_profile', id: decodeURIComponent(launchMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const stopMatch = /^\/profiles\/([^/]+)\/stop$/.exec(pathname)
      if (method === 'POST' && stopMatch) {
        return {
          status: 200,
          body: await dispatcher.manageRuntime(
            { action: 'stop_profile', id: decodeURIComponent(stopMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }

      // Proxies
      if (method === 'GET' && pathname === '/proxies') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'list_proxies' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'upsert_proxy' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/parse') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'parse_proxies' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/import') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'import_proxies' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/check') {
        const subAction = body.action === 'diagnose' ? 'diagnose_proxy' : body.action === 'rotate' ? 'rotate_proxy' : 'check_proxy'
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: subAction }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/sniff') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'sniff_proxy' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/delete') {
        return withConfirmStatus(await dispatcher.manageRuntime({ ...body, action: 'delete_proxy' }, { caller: 'ui' }))
      }

      // Browser Quick Warmup & Multi-Day Farms
      if (method === 'GET' && pathname === '/warmup/defaults') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'warm_defaults' }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/warmup/status') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'warm_status' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/warmup/start') {
        return withConfirmStatus(await dispatcher.manageRuntime({ ...body, action: 'warm_start' }, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/warmup/stop') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'warm_stop' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/warmup/clear') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'warm_clear' }, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/farms') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'farm_list' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/farms') {
        return withConfirmStatus(await dispatcher.manageRuntime({ ...body, action: 'farm_create' }, { caller: 'ui' }))
      }
      const farmPauseMatch = /^\/farms\/([^/]+)\/pause$/.exec(pathname)
      if (method === 'POST' && farmPauseMatch) {
        return {
          status: 200,
          body: await dispatcher.manageRuntime(
            { ...body, action: 'farm_pause', farmId: decodeURIComponent(farmPauseMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      const farmDelMatch = /^\/farms\/([^/]+)$/.exec(pathname)
      if (method === 'DELETE' && farmDelMatch) {
        return withConfirmStatus(
          await dispatcher.manageRuntime(
            { action: 'farm_delete', farmId: decodeURIComponent(farmDelMatch[1]), confirm: body.confirm ?? query.confirm },
            { caller: 'ui' },
          ),
        )
      }

      // Blocklists
      if (method === 'GET' && pathname === '/blocklists') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'list_blocklists' }, { caller: 'ui' }) }
      }
      const blGetMatch = /^\/blocklists\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && blGetMatch) {
        return {
          status: 200,
          body: await dispatcher.manageRuntime({ action: 'get_blocklist', name: decodeURIComponent(blGetMatch[1]) }, { caller: 'ui' }),
        }
      }
      if (method === 'POST' && pathname === '/blocklists') {
        const mapAction = body.action === 'delete' ? 'delete_blocklist' : body.action === 'save' ? 'save_blocklist' : body.action === 'bind' ? 'bind_blocklist' : body.action
        return withConfirmStatus(await dispatcher.manageRuntime({ ...body, action: mapAction }, { caller: 'ui' }))
      }

      // Extensions & Mirror
      if (method === 'GET' && pathname === '/extensions') {
        return { status: 200, body: await dispatcher.manageRuntime({ action: 'list_extensions' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/extensions') {
        return withConfirmStatus(await dispatcher.manageRuntime(body, { caller: 'ui' }))
      }

      // Team Sync
      if (method === 'GET' && pathname === '/team/status') {
        return { status: 200, body: await dispatcher.manageTeamSync({ action: 'status' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/team/login') {
        return { status: 200, body: await dispatcher.manageTeamSync({ ...body, action: 'login' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/team/signup') {
        return { status: 200, body: await dispatcher.manageTeamSync({ ...body, action: 'signup' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/team/unlock') {
        return { status: 200, body: await dispatcher.manageTeamSync({ password: body.password, action: 'unlock' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/team/sync') {
        return withConfirmStatus(await dispatcher.manageTeamSync(body, { caller: 'ui' }))
      }

      // Publish Hub
      if (method === 'GET' && pathname === '/publish/records') {
        return { status: 200, body: await dispatcher.listPublishRecords(query) }
      }
      if (method === 'POST' && pathname === '/publish/media/stage') {
        return { status: 200, body: await dispatcher.managePublish({ ...body, action: 'stage_media' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/publish/media/upload') {
        return {
          status: 200,
          body: await dispatcher.uploadPublishMedia({
            bytes: req.rawBody,
            fileName: req.fileName,
          }),
        }
      }
      const pubMediaGetMatch = /^\/publish\/media\/([a-f0-9]{64})$/i.exec(pathname)
      if ((method === 'GET' || method === 'HEAD') && pubMediaGetMatch) {
        const preview = await dispatcher.openPublishMediaPreview(pubMediaGetMatch[1])
        return { status: 200, preview }
      }
      const pubEvGetMatch = /^\/publish\/evidence\/(ev_[a-z0-9_-]{8,64}\.(?:jpg|png))$/i.exec(pathname)
      if ((method === 'GET' || method === 'HEAD') && pubEvGetMatch) {
        const preview = await dispatcher.openPublishEvidencePreview(pubEvGetMatch[1])
        return { status: 200, preview }
      }
      if (method === 'POST' && pathname === '/publish/records') {
        return { status: 200, body: await dispatcher.managePublish({ ...body, action: 'create_draft' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/publish/now') {
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, async: body.async !== false, action: 'publish_now' }, { caller: 'ui' }),
        )
      }
      if (method === 'POST' && pathname === '/publish/schedule') {
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, action: 'schedule_publish' }, { caller: 'ui' }),
        )
      }
      if (method === 'POST' && pathname === '/publish/emergency-pause') {
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, action: 'emergency_pause' }, { caller: 'ui' }),
        )
      }
      if (method === 'POST' && pathname === '/publish/resume-paused') {
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, action: 'resume_paused' }, { caller: 'ui' }),
        )
      }
      if (method === 'GET' && pathname === '/notifications/config') {
        return { status: 200, body: await dispatcher.getNotificationConfig() }
      }
      if (method === 'POST' && pathname === '/notifications/config') {
        return { status: 200, body: await dispatcher.saveNotificationConfig(body) }
      }
      if (method === 'POST' && pathname === '/notifications/test') {
        return { status: 200, body: await dispatcher.sendTestNotification() }
      }
      if (method === 'GET' && pathname === '/publish/records/clear-stats') {
        return { status: 200, body: await dispatcher.managePublish({ action: 'clear_stats' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/publish/records/clear') {
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, action: 'clear_records' }, { caller: 'ui' }),
        )
      }
      const pubGetMatch = /^\/publish\/records\/([^/]+)$/.exec(pathname)
      if (pubGetMatch) {
        const recordId = decodeURIComponent(pubGetMatch[1])
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.managePublish({ action: 'get', recordId }, { caller: 'ui' }) }
        }
        if (method === 'DELETE') {
          return withConfirmStatus(
            await dispatcher.managePublish(
              { action: 'delete', recordId, confirm: body.confirm ?? query.confirm },
              { caller: 'ui' },
            ),
          )
        }
      }
      const pubActionMatch = /^\/publish\/records\/([^/]+)\/(preflight|inject|confirm|publish-now|reschedule|retry|cancel|resolve-uncertain|open-manager)$/.exec(pathname)
      if (method === 'POST' && pubActionMatch) {
        const recordId = decodeURIComponent(pubActionMatch[1])
        const op = pubActionMatch[2]
        const actionMap = {
          preflight: 'preflight',
          inject: 'inject',
          confirm: 'confirm_publish',
          'publish-now': 'publish_now',
          reschedule: 'reschedule',
          retry: 'retry_task',
          cancel: 'cancel_task',
          'resolve-uncertain': 'resolve_uncertain',
          'open-manager': 'open_post_manager',
        }
        const asyncDefault = op === 'confirm' || op === 'publish-now' ? { async: body.async !== false } : {}
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, ...asyncDefault, action: actionMap[op], recordId }, { caller: 'ui' }),
        )
      }

      // Risk Guard
      if (method === 'GET' && pathname === '/risk/overview') {
        return { status: 200, body: await dispatcher.getRiskOverview() }
      }
      if (method === 'POST' && pathname === '/risk/stage') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'set_stage' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/preset') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'apply_preset' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/probe') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'run_probe' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/clear-lock') {
        return withConfirmStatus(await dispatcher.manageRisk({ ...body, action: 'clear_lock' }, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/risk/exit-ip-lock') {
        return withConfirmStatus(await dispatcher.manageRisk({ ...body, action: 'set_exit_ip_lock' }, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/risk/align-locale') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'align_locale' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/override') {
        return withConfirmStatus(
          await dispatcher.manageRisk({ ...body, action: 'manual_override' }, { caller: 'ui' }),
        )
      }

      // Local Browser Analytics
      if (method === 'GET' && pathname === '/analytics/dashboard') {
        return { status: 200, body: await dispatcher.getAnalyticsDashboard(query) }
      }
      if (method === 'POST' && pathname === '/analytics/sync') {
        const res = await dispatcher.syncAnalytics(body, { caller: 'ui' })
        return { status: res?.accepted ? 202 : 200, body: res }
      }
      const anaSyncCancelMatch = /^\/analytics\/sync\/([^/]+)\/cancel$/.exec(pathname)
      if (method === 'POST' && anaSyncCancelMatch) {
        return {
          status: 200,
          body: await dispatcher.manageAnalytics(
            { action: 'cancel_sync', taskId: decodeURIComponent(anaSyncCancelMatch[1]) },
            { caller: 'ui' },
          ),
        }
      }
      if (method === 'GET' && pathname === '/analytics/works') {
        return { status: 200, body: await dispatcher.listAnalyticsWorks(query) }
      }
      const workHistoryMatch = /^\/analytics\/works\/([^/]+)\/history$/.exec(pathname)
      if (method === 'GET' && workHistoryMatch) {
        return {
          status: 200,
          body: await dispatcher.getAnalyticsWorkHistory({ workId: decodeURIComponent(workHistoryMatch[1]) }),
        }
      }
      if (method === 'POST' && pathname === '/analytics/compare') {
        return { status: 200, body: await dispatcher.compareAnalyticsWorks({ workIds: body.workIds }) }
      }
      if (method === 'GET' && pathname === '/analytics/snapshots') {
        return { status: 200, body: await dispatcher.listAnalyticsSnapshots(query) }
      }

      // Local Browser Target Data Collection
      if (method === 'GET' && pathname === '/data/capabilities') {
        return { status: 200, body: await dispatcher.getDataCollectionCapabilities() }
      }
      if (method === 'GET' && pathname === '/data/transport-matrix') {
        return { status: 200, body: await dispatcher.getTransportMatrix() }
      }
      if (method === 'POST' && pathname === '/data/collect-profile') {
        return { status: 200, body: await dispatcher.collectProfile(body, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/data/collect-post') {
        return { status: 200, body: await dispatcher.collectPost(body, { caller: 'ui' }) }
      }

      // Local Automation Engine (scripts, keyword dicts, self-built plans, runs/diagnostics)
      if (method === 'GET' && pathname === '/automation/scripts') {
        return { status: 200, body: await dispatcher.manageAutoScripts({ ...query, action: query.action || 'list' }, { caller: 'ui' }) }
      }
      const autoScriptGetMatch = /^\/automation\/scripts\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && autoScriptGetMatch) {
        return { status: 200, body: await dispatcher.manageAutoScripts({ action: 'get', scriptId: decodeURIComponent(autoScriptGetMatch[1]) }, { caller: 'ui' }) }
      }

      if (pathname === '/automation/dicts') {
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageAutoDicts({ ...query, action: 'list' }, { caller: 'ui' }) }
        }
        if (method === 'POST') {
          return { status: 201, body: await dispatcher.manageAutoDicts({ ...body, action: 'create' }, { caller: 'ui' }) }
        }
      }
      const autoDictMatch = /^\/automation\/dicts\/([^/]+)$/.exec(pathname)
      if (autoDictMatch) {
        const dictId = decodeURIComponent(autoDictMatch[1])
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageAutoDicts({ action: 'get', dictId }, { caller: 'ui' }) }
        }
        if (method === 'PATCH') {
          return { status: 200, body: await dispatcher.manageAutoDicts({ ...body, action: 'update', dictId }, { caller: 'ui' }) }
        }
        if (method === 'DELETE') {
          return withConfirmStatus(
            await dispatcher.manageAutoDicts({ action: 'delete', dictId, confirm: body.confirm ?? query.confirm }, { caller: 'ui' }),
          )
        }
      }

      if (pathname === '/automation/plans') {
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageAutoPlans({ ...query, action: 'list' }, { caller: 'ui' }) }
        }
        if (method === 'POST') {
          return { status: 201, body: await dispatcher.manageAutoPlans({ ...body, action: 'create' }, { caller: 'ui' }) }
        }
      }
      if (method === 'POST' && pathname === '/automation/plans/conflicts') {
        return { status: 200, body: await dispatcher.manageAutoPlans({ ...body, action: 'detect_conflicts' }, { caller: 'ui' }) }
      }
      const autoPlanActionMatch = /^\/automation\/plans\/([^/]+)\/(pause|resume|run-now)$/.exec(pathname)
      if (method === 'POST' && autoPlanActionMatch) {
        const planId = decodeURIComponent(autoPlanActionMatch[1])
        const op = autoPlanActionMatch[2]
        const actionMap = { pause: 'pause', resume: 'resume', 'run-now': 'run_now' }
        return withConfirmStatus(
          await dispatcher.manageAutoPlans({ ...body, action: actionMap[op], planId }, { caller: 'ui' }),
        )
      }
      const autoPlanMatch = /^\/automation\/plans\/([^/]+)$/.exec(pathname)
      if (autoPlanMatch) {
        const planId = decodeURIComponent(autoPlanMatch[1])
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageAutoPlans({ action: 'get', planId }, { caller: 'ui' }) }
        }
        if (method === 'PATCH') {
          return { status: 200, body: await dispatcher.manageAutoPlans({ ...body, action: 'update', planId }, { caller: 'ui' }) }
        }
        if (method === 'DELETE') {
          return withConfirmStatus(
            await dispatcher.manageAutoPlans({ action: 'delete', planId, confirm: body.confirm ?? query.confirm }, { caller: 'ui' }),
          )
        }
      }

      if (pathname === '/automation/runs') {
        if (method === 'GET') {
          return { status: 200, body: await dispatcher.manageAutoRuns({ ...query, action: 'list' }, { caller: 'ui' }) }
        }
        if (method === 'POST') {
          return withConfirmStatus(
            await dispatcher.manageAutoRuns({ ...body, action: 'run' }, { caller: 'ui' }),
          )
        }
      }
      const autoRunActionMatch = /^\/automation\/runs\/([^/]+)\/(cancel|retry|resume-human-auth|logs)$/.exec(pathname)
      if (autoRunActionMatch) {
        const runId = decodeURIComponent(autoRunActionMatch[1])
        const op = autoRunActionMatch[2]
        if (method === 'GET' && op === 'logs') {
          return { status: 200, body: await dispatcher.manageAutoRuns({ action: 'logs', runId }, { caller: 'ui' }) }
        }
        if (method === 'POST' && op !== 'logs') {
          const actionMap = { cancel: 'cancel', retry: 'retry', 'resume-human-auth': 'resume_human_auth' }
          return withConfirmStatus(
            await dispatcher.manageAutoRuns({ ...body, action: actionMap[op], runId }, { caller: 'ui' }),
          )
        }
      }
      const autoRunMatch = /^\/automation\/runs\/([^/]+)$/.exec(pathname)
      if (method === 'GET' && autoRunMatch) {
        return { status: 200, body: await dispatcher.manageAutoRuns({ action: 'detail', runId: decodeURIComponent(autoRunMatch[1]) }, { caller: 'ui' }) }
      }

      return { status: 404, body: { ok: false, error: 'not-found', message: `Unknown route: ${method} ${pathname}` } }
    } catch (err) {
      const status = httpStatusForError(err)
      const safeMessage = redactLogLine(err instanceof Error ? err.message : 'Internal error')
      if (status >= 500) {
        logger?.warn?.('omnimux-social: HTTP dispatch error', { error: safeMessage })
      }
      return {
        status,
        body: {
          ok: false,
          error: err instanceof SocialError ? err.code : 'internal',
          message: safeMessage,
          ...(err instanceof SocialError && err.details ? { details: redactAny(err.details) } : {}),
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

export function registerSocialRoutes(webServer, dispatcher, logger, deps = {}) {
  const handler = createHttpHandler(dispatcher, logger)
  const dispose = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      const method = String(req.method || 'GET').toUpperCase()
      const rawUrl = req.url || `${ROUTE_PREFIX}/overview`
      let routeLabel = `${method} ${ROUTE_PREFIX}`
      try {
        const rejection = hostKitRequestRejection(req, deps.getConnection, peer, {
          onError: (err) => console.warn('omnimux-social: hostRequestRejection failed', err instanceof Error ? err.message : String(err)),
        })
        if (rejection !== undefined) {
          sendJson(res, rejection, { ok: false, error: 'request-denied', message: 'Host authentication required' }, {
            logger,
            route: routeLabel,
          })
          return
        }
        const parsedUrl = new URL(rawUrl, 'http://127.0.0.1')
        const pathname = parsedUrl.pathname.startsWith(ROUTE_PREFIX)
          ? parsedUrl.pathname.slice(ROUTE_PREFIX.length) || '/'
          : parsedUrl.pathname
        routeLabel = `${method} ${pathname}`

        if (method === 'GET' && pathname === '/progress/stream') {
          const clientId = parsedUrl.searchParams.get('clientId') || headerOf(req, 'x-client-id') || 'default'
          dispatcher.openProgressStream(res, { clientId })
          return
        }

        const writeContext = {
          host: headerOf(req, 'host'),
          origin: headerOf(req, 'origin'),
          referer: headerOf(req, 'referer'),
          secFetchSite: headerOf(req, 'sec-fetch-site'),
        }

        if (method === 'POST' && pathname === '/publish/media/upload') {
          assertLocalWrite(writeContext)
          const bytes = await readBinaryBody(req, MAX_UPLOAD_BYTES)
          const fileName = decodeHeaderFileName(headerOf(req, 'x-file-name'), logger)
          const uploaded = await dispatcher.uploadPublishMedia({ bytes, fileName })
          sendJson(res, 200, uploaded, { logger, route: routeLabel })
          return
        }

        const mediaGetMatch = /^\/publish\/media\/([a-f0-9]{64})$/i.exec(pathname)
        if ((method === 'GET' || method === 'HEAD') && mediaGetMatch) {
          const preview = await dispatcher.openPublishMediaPreview(mediaGetMatch[1])
          sendMediaPreview(res, req, preview, logger)
          return
        }

        const evidenceGetMatch = /^\/publish\/evidence\/(ev_[a-z0-9_-]{8,64}\.(?:jpg|png))$/i.exec(pathname)
        if ((method === 'GET' || method === 'HEAD') && evidenceGetMatch) {
          const preview = await dispatcher.openPublishEvidencePreview(evidenceGetMatch[1])
          sendMediaPreview(res, req, preview, logger)
          return
        }

        const devShotMatch = /^\/devices\/([^/]+)\/screenshot$/.exec(pathname)
        if (method === 'GET' && devShotMatch) {
          const deviceId = decodeURIComponent(devShotMatch[1])
          const shot = await dispatcher.getDeviceScreenshot(deviceId)
          res.writeHead(200, {
            'Content-Type': shot.mimeType || 'image/png',
            'Content-Length': String(shot.buffer.length),
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'no-store',
          })
          res.end(shot.buffer)
          return
        }

        const devStreamMatch = /^\/devices\/([^/]+)\/stream$/.exec(pathname)
        if (method === 'GET' && devStreamMatch) {
          const deviceId = decodeURIComponent(devStreamMatch[1])
          const ac = new AbortController()
          res.on?.('close', () => {
            if (!ac.signal.aborted) ac.abort()
          })
          const upstream = await dispatcher.openDeviceMjpegStream(deviceId, ac.signal)
          const contentType = upstream.headers?.get?.('content-type') || 'multipart/x-mixed-replace; boundary=--BoundaryString'
          if (!/^multipart\/x-mixed-replace\b/i.test(contentType)) {
            throw new SocialError('wda-unavailable', `Unexpected MJPEG stream Content-Type "${contentType}"`)
          }
          const nodeStream = Readable.fromWeb(upstream.body)
          res.writeHead(200, {
            'Content-Type': contentType,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'Cross-Origin-Resource-Policy': 'same-origin',
            'Cache-Control': 'no-store',
          })
          nodeStream.on('error', (streamErr) => {
            if (!ac.signal.aborted) {
              logger?.warn?.('omnimux-social: device MJPEG stream error', {
                deviceId,
                error: streamErr instanceof Error ? streamErr.message : String(streamErr),
              })
            }
            if (!res.writableEnded) res.destroy()
          })
          res.on?.('close', () => {
            nodeStream.destroy()
          })
          nodeStream.pipe(res)
          return
        }

        const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJsonBody(req) : undefined
        const result = await handler.dispatch({
          method,
          url: rawUrl,
          ...writeContext,
          body,
        })
        sendJson(res, result.status, result.body, { logger, route: routeLabel })
      } catch (err) {
        const status = httpStatusForError(err)
        const safeMessage = redactLogLine(err instanceof Error ? err.message : 'Internal error')
        logger?.warn?.('omnimux-social: request failed', { error: safeMessage })
        if (res.headersSent) {
          if (!res.writableEnded) res.destroy()
          return
        }
        if (status === 413) {
          res.setHeader?.('Connection', 'close')
        }
        sendJson(
          res,
          status,
          {
            ok: false,
            error: err instanceof SocialError ? err.code : 'internal',
            message: safeMessage,
            ...(err instanceof SocialError && err.code === 'stream-fallback-snapshot' && err.details?.mode
              ? { mode: err.details.mode }
              : {}),
          },
          { logger, route: routeLabel },
        )
      }
    },
  })
  return () => {
    dispose()
  }
}
