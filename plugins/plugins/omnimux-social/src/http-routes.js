import { ROUTE_PREFIX } from './constants.js'
import { SocialError, httpStatusForError } from './errors.js'
import { containsLeakedSecret, redactAny, redactLogLine } from './redact.js'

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

export function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  if (containsLeakedSecret(text)) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: false, error: 'secret-redaction-guard', message: 'Refused to emit secret material' }))
    return
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(text)
}

export async function readJsonBody(req) {
  const chunks = []
  let totalBytes = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buf.length
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new SocialError('invalid-input', 'Request body exceeds 2 MiB limit')
    }
    chunks.push(buf)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch (err) {
    throw new SocialError('invalid-json', `Malformed JSON request body: ${err instanceof Error ? err.message : String(err)}`)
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

function withConfirmStatus(res) {
  return {
    status: res?.ok === false && res?.error === 'confirmation-required' ? 400 : 200,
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
      if (method === 'POST' && pathname === '/runtime') {
        return withConfirmStatus(await dispatcher.manageRuntime(body, { caller: 'ui' }))
      }
      if (method === 'POST' && pathname === '/runtime/paths') {
        return withConfirmStatus(await dispatcher.configurePaths(body, { caller: 'ui' }))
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
            { action: 'probe_login', accountId: decodeURIComponent(accProbeMatch[1]) },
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
      const accConsistencyMatch = /^\/accounts\/([^/]+)\/consistency$/.exec(pathname)
      if (method === 'POST' && accConsistencyMatch) {
        return {
          status: 200,
          body: await dispatcher.checkConsistency({ accountId: decodeURIComponent(accConsistencyMatch[1]) }),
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
          return withConfirmStatus(
            await dispatcher.manageAccount({ action: 'delete', accountId, confirm: body.confirm ?? query.confirm }, { caller: 'ui' }),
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
      if (method === 'POST' && pathname === '/proxies/import') {
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: 'import_proxies' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/check') {
        const subAction = body.action === 'diagnose' ? 'diagnose_proxy' : body.action === 'rotate' ? 'rotate_proxy' : 'check_proxy'
        return { status: 200, body: await dispatcher.manageRuntime({ ...body, action: subAction }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/proxies/delete') {
        return withConfirmStatus(await dispatcher.manageRuntime({ ...body, action: 'delete_proxy' }, { caller: 'ui' }))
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
        return { status: 200, body: await dispatcher.manageTeamSync({ action: 'status' }) }
      }
      if (method === 'POST' && pathname === '/team/login') {
        return { status: 200, body: await dispatcher.manageTeamSync({ ...body, action: 'login' }) }
      }
      if (method === 'POST' && pathname === '/team/signup') {
        return { status: 200, body: await dispatcher.manageTeamSync({ ...body, action: 'signup' }) }
      }
      if (method === 'POST' && pathname === '/team/unlock') {
        return { status: 200, body: await dispatcher.manageTeamSync({ password: body.password, action: 'unlock' }) }
      }
      if (method === 'POST' && pathname === '/team/sync') {
        return withConfirmStatus(await dispatcher.manageTeamSync(body))
      }

      // Publish Hub
      if (method === 'GET' && pathname === '/publish/records') {
        return { status: 200, body: await dispatcher.listPublishRecords(query) }
      }
      if (method === 'POST' && pathname === '/publish/media/stage') {
        return { status: 200, body: await dispatcher.managePublish({ ...body, action: 'stage_media' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/publish/records') {
        return { status: 200, body: await dispatcher.managePublish({ ...body, action: 'create_draft' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/publish/now') {
        return withConfirmStatus(await dispatcher.managePublish({ ...body, action: 'publish_now' }, { caller: 'ui' }))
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
      const pubActionMatch = /^\/publish\/records\/([^/]+)\/(preflight|inject|confirm|publish-now|retry|resolve-uncertain)$/.exec(pathname)
      if (method === 'POST' && pubActionMatch) {
        const recordId = decodeURIComponent(pubActionMatch[1])
        const op = pubActionMatch[2]
        const actionMap = {
          preflight: 'preflight',
          inject: 'inject',
          confirm: 'confirm_publish',
          'publish-now': 'publish_now',
          retry: 'retry_task',
          'resolve-uncertain': 'resolve_uncertain',
        }
        return withConfirmStatus(
          await dispatcher.managePublish({ ...body, action: actionMap[op], recordId }, { caller: 'ui' }),
        )
      }

      // Risk Guard
      if (method === 'GET' && pathname === '/risk/overview') {
        return { status: 200, body: await dispatcher.getRiskOverview() }
      }
      if (method === 'POST' && pathname === '/risk/stage') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'set_stage' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/probe') {
        return { status: 200, body: await dispatcher.manageRisk({ ...body, action: 'run_probe' }, { caller: 'ui' }) }
      }
      if (method === 'POST' && pathname === '/risk/clear-lock') {
        return withConfirmStatus(await dispatcher.manageRisk({ ...body, action: 'clear_lock' }, { caller: 'ui' }))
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
        return { status: 200, body: await dispatcher.syncAnalytics(body, { caller: 'ui' }) }
      }
      if (method === 'GET' && pathname === '/analytics/works') {
        return { status: 200, body: await dispatcher.listAnalyticsWorks(query) }
      }
      if (method === 'GET' && pathname === '/analytics/snapshots') {
        return { status: 200, body: await dispatcher.listAnalyticsSnapshots(query) }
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
    console.warn('omnimux-social: hostRequestRejection failed', err instanceof Error ? err.message : String(err))
    return 503
  }
}

export function registerSocialRoutes(webServer, dispatcher, logger, deps = {}) {
  const handler = createHttpHandler(dispatcher, logger)
  const dispose = webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    auth: 'required',
    async handler(req, res, peer) {
      try {
        const rejection = hostRequestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) {
          sendJson(res, rejection, { ok: false, error: 'request-denied', message: 'Host authentication required' })
          return
        }
        const method = String(req.method || 'GET').toUpperCase()
        const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJsonBody(req) : undefined
        const result = await handler.dispatch({
          method,
          url: req.url || `${ROUTE_PREFIX}/overview`,
          host: headerOf(req, 'host'),
          origin: headerOf(req, 'origin'),
          referer: headerOf(req, 'referer'),
          secFetchSite: headerOf(req, 'sec-fetch-site'),
          body,
        })
        sendJson(res, result.status, result.body)
      } catch (err) {
        const safeMessage = redactLogLine(err instanceof Error ? err.message : 'Internal error')
        logger?.warn?.('omnimux-social: request failed', { error: safeMessage })
        sendJson(res, httpStatusForError(err), {
          ok: false,
          error: err instanceof SocialError ? err.code : 'internal',
          message: safeMessage,
        })
      }
    },
  })
  return () => {
    dispose()
  }
}
