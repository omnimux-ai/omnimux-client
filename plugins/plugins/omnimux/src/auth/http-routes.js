import { requestRejection } from '../host/request-authorization.js'
import { createIdentity } from './identity.js'
import { OmnimuxError } from '../media/errors.js'
import {
  CLIENT_NAME,
  fetchSelf,
  pollDeviceToken,
  publicStatus,
  resolveSiteBaseUrl,
  startDeviceLogin,
} from './omnimux-auth.js'

/** Minimal prompt-privacy guard: refuse obvious API tokens without falsely matching task/model names. */
export const SECRET_PATTERN = /(?:^|[^A-Za-z0-9])sk-(?:proj-)?[A-Za-z0-9]{8,}|access_token/

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 * @param {string} [corsOrigin] Only public read-only endpoints may pass an explicit origin.
 */
export function sendJson(res, status, body, corsOrigin = '') {
  const text = JSON.stringify(body)
  if (SECRET_PATTERN.test(text)) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: 'refused to emit a secret' }))
    return
  }
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json; charset=utf-8' }
  if (corsOrigin !== '') {
    headers['Access-Control-Allow-Origin'] = corsOrigin
    headers['Access-Control-Allow-Headers'] = '*'
    headers['Access-Control-Allow-Methods'] = 'GET, POST, PUT, PATCH, DELETE, OPTIONS'
    headers['Access-Control-Allow-Private-Network'] = 'true'
  }
  res.writeHead(status, headers)
  res.end(text)
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [maxBytes] Optional UTF-8 byte bound; legacy calls remain unbounded.
 */
export async function readJsonBody(req, maxBytes = Infinity) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > maxBytes) throw Object.assign(new Error('request too large'), { code: 'request_too_large' })
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
  } catch {
    return null
  }
}

/**
 * Pure request handler used by tests and the webServer adapter.
 * @param {{
 *   store: ReturnType<typeof import('./store.js').createTokenStore>,
 *   pending: ReturnType<typeof import('./pending.js').createPendingStore>,
 *   siteBaseUrl: string,
 *   clientName?: string,
 *   fetcher?: typeof fetch,
 *   identity?: ReturnType<typeof import('./identity.js').createIdentity>,
 *   modelKeys?: ReturnType<typeof import('./model-key.js').createAccountModelKeyService>,
 *   onIdentityChanged?: () => void,
 *   onCloudAuthChanged?: (reason: string) => void | Promise<void>,
 *   capabilities?: Record<string, boolean>,
 * }} deps
 */
export function createAuthDispatcher(deps) {
  const siteBaseUrl = resolveSiteBaseUrl(deps.siteBaseUrl)
  const clientName = deps.clientName || CLIENT_NAME
  const fetcher = deps.fetcher ?? fetch
  const identity = deps.identity ?? createIdentity({
    store: deps.store,
    siteBaseUrl,
    fetcher,
  })
  const superseded = () => ({ status: 410, body: { kind: 'expired', error: 'login flow superseded' } })
  let loginGeneration = 0
  let credentialMutation = Promise.resolve()

  async function runCloudAuthChanged(reason) {
    if (typeof deps.onCloudAuthChanged !== 'function') return
    try {
      await deps.onCloudAuthChanged(reason)
    } catch (error) {
      console.warn(`[omnimux] cloud auth sync failed (${reason}):`, error instanceof Error ? error.message : String(error))
    }
  }

  function deviceRequestSignal(signal, timeoutMs = 10_000) {
    const deadline = AbortSignal.timeout(timeoutMs)
    return signal ? AbortSignal.any([signal, deadline]) : deadline
  }

  function mutateCredential(change) {
    const next = credentialMutation.then(change)
    // A failed mutation still rejects its own request and must not block the next one.
    credentialMutation = next.then(() => {}, () => {})
    return next
  }

  /**
   * @param {{ method: string, url: string, body?: unknown, signal?: AbortSignal }} req
   */
  async function dispatch(req) {
    const url = new URL(req.url, 'http://127.0.0.1')
    const method = req.method.toUpperCase()
    const path = url.pathname

    if (method === 'GET' && path === '/omnimux/capabilities') {
      return {
        status: 200,
        body: {
          identity: true,
          videoGenerate: true,
          imageGenerate: true,
          textComplete: true,
          official: false,
          ...deps.capabilities,
        },
      }
    }

    if (method === 'GET' && (path === '/omnimux/api/brands' || path === '/omnimux/brands')) {
      const { getAllBrands } = await import('../brand/model-brands.js')
      return {
        status: 200,
        body: {
          brands: getAllBrands(),
        },
      }
    }

    if (method === 'GET' && (path === '/omnimux/api/inspiration/cards' || path === '/omnimux/api/minimax/showcase')) {
      const cards = await import('../../assets/minimax-showcase/creation-cards.json', { with: { type: 'json' } })
      return {
        status: 200,
        body: cards.default || cards,
      }
    }

    if (method === 'GET' && path === '/omnimux/auth/status') {
      const loaded = await identity.load({ verify: url.searchParams.get('verify') === '1' })
      deps.onIdentityChanged?.()
      if (loaded.kind === 'token_invalid') {
        void runCloudAuthChanged('token-invalid')
      } else if (loaded.body?.logged_in === true) {
        void runCloudAuthChanged('status-logged-in')
      }
      const status = loaded.kind === 'token_invalid' ? 401 : loaded.kind === 'self_failed' ? 502 : 200
      return { status, body: loaded.body }
    }

    if ((method === 'GET' && path === '/omnimux/auth/model-keys')
      || (method === 'POST' && path === '/omnimux/auth/model-key')) {
      try {
        if (!deps.modelKeys) return { status: 503, body: { code: 'official-credential-unavailable', error: '分析凭据服务不可用，请重新打开应用' } }
        const body = method === 'GET' ? await deps.modelKeys.list() : await deps.modelKeys.select(req.body?.id)
        if (method === 'POST') {
          await runCloudAuthChanged('model-key-selected')
        }
        return { status: 200, body }
      } catch (error) {
        return { status: error instanceof OmnimuxError ? error.status || 503 : 503,
          body: { code: error instanceof OmnimuxError ? error.code : 'official-key-request-failed',
            error: error instanceof OmnimuxError ? error.message : '账号密钥读取未完成，请重试' } }
      }
    }

    if (method === 'POST' && path === '/omnimux/auth/login') {
      if (req.signal?.aborted) return superseded()
      // The Host stores one signed-in account. A newer sign-in replaces the pending flow.
      const generation = ++loginGeneration
      deps.pending.clear()
      try {
        const started = await startDeviceLogin({ fetcher, siteBaseUrl, clientName, signal: deviceRequestSignal(req.signal) })
        if (generation !== loginGeneration || req.signal?.aborted) return superseded()
        const flowId = deps.pending.save({
          deviceCode: started.deviceCode,
          expiresAt: Date.now() + started.expiresIn * 1000,
          intervalMs: started.intervalSec * 1000,
          siteBaseUrl,
        })
        return {
          status: 200,
          body: {
            flow_id: flowId,
            verification_url: started.verificationUrl,
            user_code: started.userCode,
            expires_in: started.expiresIn,
            interval: started.intervalSec,
          },
        }
      } catch (error) {
        return { status: 502, body: { error: error instanceof Error ? error.message : 'login start failed' } }
      }
    }

    if (method === 'POST' && path === '/omnimux/auth/poll') {
      const body = req.body && typeof req.body === 'object' ? /** @type {Record<string, unknown>} */ (req.body) : {}
      const flowId = typeof body.flow_id === 'string' ? body.flow_id : ''
      const pending = flowId ? deps.pending.get(flowId) : undefined
      if (!pending) return { status: 404, body: { kind: 'expired', error: 'login flow not found or expired' } }
      const revision = identity.getRevision()
      const generation = loginGeneration
      const isPending = () => generation === loginGeneration && !req.signal?.aborted
        && revision === identity.getRevision() && deps.pending.get(flowId) === pending
      if (!isPending()) return superseded()
      const signal = deviceRequestSignal(req.signal)
      const polled = await pollDeviceToken({
        fetcher,
        siteBaseUrl: pending.siteBaseUrl,
        deviceCode: pending.deviceCode,
        signal,
      })
      if (!isPending()) return superseded()
      if (signal.aborted) return { status: 504, body: { error: 'device token request timed out' } }
      if (polled.kind === 'success') {
        let profile = { id: polled.userId || undefined, username: polled.username || undefined }
        try {
          profile = await fetchSelf({
            fetcher,
            siteBaseUrl: pending.siteBaseUrl,
            token: polled.accessToken,
            signal: deviceRequestSignal(req.signal, 5_000),
          })
        } catch {
          // The token exchange already provides a profile fallback.
        }
        const loginRevision = await mutateCredential(async () => {
          // The flow can be cancelled during profile lookup or while a queued write runs.
          if (!isPending()) return undefined
          deps.pending.remove(flowId)
          const acceptedRevision = identity.invalidate()
          await deps.store.set(polled.accessToken, { userId: polled.userId, baseUrl: pending.siteBaseUrl })
          return acceptedRevision
        })
        if (loginRevision === undefined || identity.getRevision() !== loginRevision) return superseded()
        const current = await identity.isCurrent(loginRevision, polled.accessToken.trim())
        const shadowed = !current && (await deps.store.describe()).source === 'env'
        if (identity.getRevision() !== loginRevision || (!current && !shadowed)) return superseded()
        // An explicit environment override remains the current identity. Keep the
        // accepted login as a stored fallback without replacing that profile cache.
        if (current) {
          deps.store.writeProfileCache(profile)
          if (profile && profile.id != null && typeof deps.store.writeConfig === 'function') {
            deps.store.writeConfig({ userId: String(profile.id), baseUrl: pending.siteBaseUrl })
          }
        }
        deps.onIdentityChanged?.()
        await runCloudAuthChanged('login')
        return {
          status: 200,
          body: publicStatus({
            loggedIn: true,
            verified: true,
            siteBaseUrl: pending.siteBaseUrl,
            profile,
          }),
        }
      }
      if (polled.kind === 'pending' || polled.kind === 'slow_down') {
        return { status: 200, body: { kind: polled.kind, interval: polled.intervalSec } }
      }
      deps.pending.remove(flowId)
      const status = polled.kind === 'denied' ? 403 : 410
      return { status, body: { kind: polled.kind, error: polled.message } }
    }

    if (method === 'POST' && path === '/omnimux/auth/logout') {
      loginGeneration++
      identity.invalidate()
      deps.pending.clear()
      await mutateCredential(() => deps.store.unset())
      deps.onIdentityChanged?.()
      await runCloudAuthChanged('logout')
      return { status: 200, body: publicStatus({ loggedIn: false, verified: null, siteBaseUrl }) }
    }

    return { status: 404, body: { error: 'not found' } }
  }

  return { dispatch }
}

/**
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {ReturnType<typeof createAuthDispatcher>} dispatcher
 */
export function registerAuthRoutes(webServer, dispatcher, deps = {}) {
  const paths = [
    '/omnimux/auth/status',
    '/omnimux/auth/login',
    '/omnimux/auth/poll',
    '/omnimux/auth/logout',
    '/omnimux/auth/model-keys',
    '/omnimux/auth/model-key',
    '/omnimux/capabilities',
  ]
  const disposers = paths.map((path) => webServer.register({
    kind: 'exact',
    path,
    auth: 'required',
    async handler(req, res, peer) {
      const controller = new AbortController()
      const onClose = () => { if (!res.writableEnded) controller.abort() }
      res.once?.('close', onClose)
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        const body = req.method === 'POST' ? await readJsonBody(req) : undefined
        if (req.method === 'POST' && body === null) {
          sendJson(res, 400, { error: 'invalid json' })
          return
        }
        const result = await dispatcher.dispatch({
          method: req.method || 'GET',
          url: req.url || path,
          body,
          signal: controller.signal,
        })
        if (!controller.signal.aborted) sendJson(res, result.status, result.body)
      } catch {
        if (!controller.signal.aborted) sendJson(res, 500, { error: 'internal error' })
      } finally {
        res.removeListener?.('close', onClose)
      }
    },
  }))
  return () => {
    for (const dispose of disposers) dispose()
  }
}
