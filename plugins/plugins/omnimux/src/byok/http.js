import {
  readJsonBody,
  rejectDisallowedMethod,
  requestRejection,
  requireLocalWrite,
  sendJson,
} from '../http/server.js'
import {
  BYOK_KEY_REF,
  DEFAULT_PROVIDER_ENDPOINTS,
  createByokService,
  describeByokConfig,
  parseByokPut,
} from './store.js'

export { BYOK_KEY_REF, DEFAULT_PROVIDER_ENDPOINTS, describeByokConfig, parseByokPut }

const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {}

/**
 * Local provider configuration HTTP routes. Business validation, serialization,
 * and confirmed settings/credential persistence live in `src/byok/store.js`.
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{ settings?: any, credentials?: any, getSettings?: () => any, getCredentials?: () => any }} deps
 */
export function registerByokRoutes(webServer, deps) {
  const service = createByokService(deps)

  function errorResponse(res, error, test = false) {
    sendJson(res, typeof error?.status === 'number' ? error.status : 503, {
      ...(test ? { ok: false } : {}),
      error: error?.byokSafe === true ? error.message : '配置服务未确认，请重试读取',
      ...(error?.byokSafe === true ? object(error.detail) : {}),
    })
  }

  const stopConfig = webServer.register({
    kind: 'exact',
    path: '/omnimux/byok/config',
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method === 'OPTIONS') return sendJson(res, 204, {})
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        if (method === 'GET') return sendJson(res, 200, await service.configView())
        if (method === 'PUT' || method === 'DELETE') {
          if (!requireLocalWrite(req, res)) return
          const input = object(await readJsonBody(req))
          return sendJson(res, 200, await service.saveProvider(input, method === 'DELETE'))
        }
        sendJson(res, 404, { error: 'not found' })
      } catch (error) {
        errorResponse(res, error)
      }
    },
  })

  const stopAnalysisService = webServer.register({
    kind: 'exact',
    path: '/omnimux/analysis/service',
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method === 'OPTIONS') return sendJson(res, 204, {})
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        if (method === 'GET') return sendJson(res, 200, await service.analysisView())
        if (method !== 'PUT') return sendJson(res, 405, { error: 'method-not-allowed' })
        const input = object(await readJsonBody(req, 4096))
        return sendJson(res, 200, await service.setAnalysisOfficial(input))
      } catch (error) {
        errorResponse(res, error)
      }
    },
  })

  // Legacy explicit mode endpoint remains separate; provider save/check never invokes it.
  const stopMode = webServer.register({
    kind: 'exact',
    path: '/omnimux/runtime/mode',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'PUT')) return
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        if (!requireLocalWrite(req, res)) return
        const body = object(await readJsonBody(req))
        sendJson(res, 200, await service.setRuntimeMode(body))
      } catch (error) {
        errorResponse(res, error)
      }
    },
  })

  const stopTest = webServer.register({
    kind: 'exact',
    path: '/omnimux/byok/test',
    auth: 'required',
    async handler(req, res, peer) {
      if (rejectDisallowedMethod(req, res, 'POST')) return
      try {
        const rejection = requestRejection(req, deps.getConnection, peer)
        if (rejection !== undefined) return sendJson(res, rejection, { error: 'request-denied' })
        if (!requireLocalWrite(req, res)) return
        const input = object(await readJsonBody(req))
        sendJson(res, 200, await service.testProvider(input))
      } catch (error) {
        errorResponse(res, error, true)
      }
    },
  })

  return () => {
    stopConfig()
    stopAnalysisService()
    stopMode()
    stopTest()
    service.dispose()
  }
}
