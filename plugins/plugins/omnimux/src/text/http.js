import { resolveCurrentSnapshot } from '../catalog/cloud/current.js'
import { buildModelCatalog } from '../catalog/list.js'
import { parseModelAndGroup, resolveSnapshotDefaultGroup } from '../catalog/serving/channel-groups.js'
import { parseToolModel } from './pinned-lane.js'
import { readScenarioSettings } from '../settings/runtime-mode.js'
import { readJsonBody, requestRejection, sendJson } from '../http/server.js'
import { completeTextViaChat } from './chat.js'
import { OmnimuxError } from '../errors/omnimux-error.js'

const HTTP_DEFAULT_MAX_TOKENS = 1000
const MAX_TEXT_HTTP_BODY_BYTES = 65536

/**
 * Register local text complete HTTP routes on the webServer.
 * Endpoint: POST /omnimux/text/complete
 *
 * @param {{ register: (spec: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{
 *   getTextComplete?: () => { execute: Function } | undefined,
 *   textComplete?: { execute: Function },
 *   getCredentials?: () => object | undefined,
 *   credentials?: object,
 *   getSettings?: () => object | undefined,
 *   settings?: object,
 *   env?: Record<string, string | undefined>,
 * }} [deps]
 * @returns {() => void} stop handle
 */
export function registerTextCompleteRoutes(webServer, deps = {}) {
  return webServer.register({
    kind: 'exact',
    path: '/omnimux/text/complete',
    auth: 'required',
    async handler(req, res, peer) {
      const rejection = requestRejection(req, deps.getConnection, peer)
      if (rejection !== undefined) return sendJson(res, rejection, { ok: false, error: 'request-denied' })
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }

      if (req.method !== 'POST') {
        return sendJson(res, 405, { ok: false, error: 'method-not-allowed' })
      }

      try {
        let body
        try {
          body = await readJsonBody(req, MAX_TEXT_HTTP_BODY_BYTES)
        } catch (err) {
          if (err?.code === 'request_too_large') {
            return sendJson(res, 413, { ok: false, error: 'payload-too-large' })
          }
          throw err
        }
        if (body === null || typeof body !== 'object') {
          return sendJson(res, 400, { ok: false, error: 'invalid-json' })
        }
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : (typeof body.userMessage === 'string' ? body.userMessage.trim() : '')
        const system = typeof body.system === 'string' ? body.system.trim() : (typeof body.systemPrompt === 'string' ? body.systemPrompt.trim() : '')
        const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined
        const maxTokens = typeof body.maxTokens === 'number' && body.maxTokens > 0 ? body.maxTokens : undefined

        if (!prompt && !system) {
          return sendJson(res, 400, { ok: false, error: 'prompt is required' })
        }

        // The registered seam owns the chosen service. Its failure must never
        // submit the prompt a second time through a different channel.
        const textComplete = deps.getTextComplete?.() ?? deps.textComplete
        if (textComplete && typeof textComplete.execute === 'function') {
          const result = await textComplete.execute({
            prompt,
            system,
            model,
            ...(maxTokens === undefined ? { defaultMaxTokens: HTTP_DEFAULT_MAX_TOKENS } : { maxTokens }),
            ...(sessionId ? { sessionId } : {}),
          })
          const text = typeof result === 'string' ? result : (result?.text || result?.content || '')
          if (!text.trim()) throw new OmnimuxError('omnimux-invalid-response', 'model returned empty text')
          return sendJson(res, 200, { ok: true, text: text.trim() })
        }

        // 2. 回退通道：通过 completeTextViaChat 直接连接已配置的模型供应商
        const settings = deps.getSettings?.() ?? deps.settings
        const runtimeSettings = readScenarioSettings(settings)
        if (!model) {
          const parsedToolModel = parseToolModel(runtimeSettings?.toolModel)
          if (parsedToolModel !== null) {
            throw new OmnimuxError(
              'omnimux-unconfigured',
              '工具模型需通过 textComplete 服务执行，请在服务就绪后重试或检查模型设置',
            )
          }
        }
        const credentials = deps.getCredentials?.() ?? deps.credentials
        const env = deps.env ?? process.env
        const snapshot = resolveCurrentSnapshot().snapshot
        const catalog = buildModelCatalog({
          env,
          settingsDefaults: runtimeSettings,
          snapshot,
          ...(deps.gate ? { gate: deps.gate } : {}),
        })
        const fallbackModel = model || catalog.defaults.text
        if (!fallbackModel) {
          throw new OmnimuxError('omnimux-unconfigured', '当前没有可用的默认文本模型，请先在模型设置中同步模型目录')
        }
        const chosenRow = !model ? catalog.text.find((row) => row.id === fallbackModel) : undefined
        if (chosenRow?.source === 'custom') {
          throw new OmnimuxError(
            'omnimux-unconfigured',
            '自定义供应商默认模型需通过 textComplete 服务执行，请在服务就绪后重试',
          )
        }
        const parsedFallback = parseModelAndGroup(fallbackModel)
        const fallbackGroup = parsedFallback.group
          ? undefined
          : resolveSnapshotDefaultGroup(parsedFallback.modelId || fallbackModel, snapshot)
        const chatResult = await completeTextViaChat({
          model: fallbackModel,
          ...(fallbackGroup ? { group: fallbackGroup } : {}),
          prompt,
          system,
          maxTokens: maxTokens ?? HTTP_DEFAULT_MAX_TOKENS,
          credentials,
          settings,
          env,
          fetcher: deps.fetcher,
        })

        const text = typeof chatResult === 'string' ? chatResult : (chatResult?.text || chatResult?.content || '')
        if (!text.trim()) {
          return sendJson(res, 502, { ok: false, error: 'model returned empty text' })
        }

        return sendJson(res, 200, { ok: true, text: text.trim() })
      } catch (err) {
        return sendJson(res, err?.status || 500, { ok: false, error: err?.message || String(err),
          ...(typeof err?.code === 'string' ? { code: err.code } : {}) })
      }
    },
  })
}
