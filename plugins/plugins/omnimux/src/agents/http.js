import {
  readJsonBody,
  rejectDisallowedMethod,
  requestRejection,
  requireLocalWrite,
  sendJson,
} from '../http/server.js'
import { createAgentConnectionService } from './connection-service.js'
import { connectionErrorStatus } from './text-binding.js'

function sendConnectionError(res, result) {
  sendJson(res, connectionErrorStatus(result), {
    ok: false,
    error: result.error,
    providerId: result.providerId,
  })
}

async function readId(req) {
  const body = await readJsonBody(req)
  return body && typeof body.id === 'string' ? body.id.trim() : ''
}

function sendRouteError(res, error, { mapSettingsConflict = false, warnLabel = '' } = {}) {
  if (mapSettingsConflict && error?.code === 'SETTINGS_CONFLICT') {
    sendConnectionError(res, { error: 'runtime-settings-conflict' })
    return
  }
  const status = typeof error?.status === 'number' ? error.status : 500
  if (warnLabel) {
    console.warn(`[omnimux] ${warnLabel} route error:`, error instanceof Error ? error.message : String(error))
  }
  sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
}

/**
 * HTTP routes for local agent discovery, sign-in state, version checks, native OAuth,
 * and read-only local CLI credential reuse. Domain orchestration lives in
 * `src/agents/connection-service.js` and `src/agents/text-binding.js`.
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {object} [deps]
 */
export function registerAgentRoutes(webServer, deps = {}) {
  const service = createAgentConnectionService(deps)

  const authorize = (req, res, peer) => {
    if (!requireLocalWrite(req, res)) return false
    const rejection = requestRejection(req, deps.getConnection, peer)
    if (rejection !== undefined) {
      sendJson(res, rejection, { ok: false, error: rejection === 403 ? 'not-local' : 'request-denied' })
      return false
    }
    return true
  }

  const stopScan = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'GET')) return
      // A scan reveals what lives on this machine; same-origin + Host auth only.
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const modelsMode = url.searchParams.get('models') === 'cached' ? 'cached' : undefined
        const result = await service.scanAgents({
          refresh: url.searchParams.get('refresh') === '1',
          ...(modelsMode ? { modelsMode } : {}),
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendJson(res, 500, { error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopModels = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/models',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'GET')) return
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const id = (url.searchParams.get('id') || '').trim()
        const result = await service.scanAgentModels({
          id,
          refresh: url.searchParams.get('refresh') === '1',
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'models' })
      }
    },
  })

  const stopUpdates = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/updates',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'GET')) return
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const result = await service.checkUpdates({ refresh: url.searchParams.get('refresh') === '1' })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendJson(res, 500, { error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopLogin = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/login',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const result = await service.loginAgent(await readId(req))
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error)
      }
    },
  })

  // Route 2: Controlled one-way pull from allowlisted local CLI auth file into DSH ctx.credentials.
  const stopImportAuth = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/import-auth',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = await service.importCliAuth({
          id: typeof body?.id === 'string' ? body.id.trim() : '',
          model: typeof body?.model === 'string' ? body.model.trim() : '',
          composerOnly: body?.composerOnly === true,
          onboarding: body?.onboarding === true,
          setAsDefault: body?.setAsDefault,
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'import-auth' })
      }
    },
  })

  // Route 1: In-app native OAuth flow via DSH ctx.authorization.
  const stopOAuthStart = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/start',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = await service.startOAuth({
          id: typeof body?.id === 'string' ? body.id.trim() : '',
          mode: typeof body?.mode === 'string' ? body.mode.trim() : undefined,
          model: typeof body?.model === 'string' ? body.model.trim() : '',
          composerOnly: body?.composerOnly === true,
          onboarding: body?.onboarding === true,
          setAsDefault: body?.setAsDefault,
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'oauth/start' })
      }
    },
  })

  const stopOAuthStatus = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/status',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'GET')) return
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const body = service.getOAuthStatus({
          attemptId: url.searchParams.get('attemptId') || '',
          agentId: url.searchParams.get('id') || '',
        })
        sendJson(res, 200, body)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'oauth/status' })
      }
    },
  })

  const stopOAuthSubmit = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/submit',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = service.submitOAuth({
          attemptId: typeof body?.attemptId === 'string' ? body.attemptId : '',
          promptId: typeof body?.promptId === 'string' ? body.promptId : '',
          value: typeof body?.value === 'string' ? body.value : '',
        })
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'oauth/submit' })
      }
    },
  })

  const stopOAuthCancel = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/cancel',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = await service.cancelOAuth({
          attemptId: typeof body?.attemptId === 'string' ? body.attemptId : '',
          agentId: typeof body?.id === 'string' ? body.id : '',
        })
        sendJson(res, 200, result)
      } catch (error) {
        sendRouteError(res, error, { warnLabel: 'oauth/cancel' })
      }
    },
  })

  const stopDisconnect = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/disconnect',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const result = await service.disconnectAgent(await readId(req))
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { mapSettingsConflict: true, warnLabel: 'disconnect' })
      }
    },
  })

  const stopUpdate = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/update',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const result = await service.updateAgent(await readId(req))
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error)
      }
    },
  })

  const stopSelect = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/select',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const result = await service.selectAgent(await readJsonBody(req))
        sendJson(res, result.status, result.body)
      } catch (error) {
        sendRouteError(res, error, { mapSettingsConflict: true })
      }
    },
  })

  if (deps.prewarm === true) {
    service.startPrewarm({ delayMs: deps.prewarmDelayMs })
  }

  return () => {
    service.dispose()
    stopScan()
    stopModels()
    stopUpdates()
    stopLogin()
    stopImportAuth()
    stopOAuthStart()
    stopOAuthStatus()
    stopOAuthSubmit()
    stopOAuthCancel()
    stopDisconnect()
    stopUpdate()
    stopSelect()
  }
}
