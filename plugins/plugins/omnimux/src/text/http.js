import { requestRejection } from '../host/request-authorization.js'
import { completeTextViaChat } from './chat.js'
import { OmnimuxError } from '../media/errors.js'

const HTTP_DEFAULT_MAX_TOKENS = 1000

function sendJsonResponse(res, status, body) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
  })
  res.end(text)
}

/**
 * Register local text complete HTTP routes on the webServer.
 * Endpoint: POST /omnimux/text/complete
 *
 * @param {{ register: (spec: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{
 *   getTextComplete?: () => { execute: Function } | undefined,
 *   textComplete?: { execute: Function },
 *   credentials?: object,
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
      if (rejection !== undefined) return sendJsonResponse(res, rejection, { ok: false, error: 'request-denied' })
      if (req.method === 'OPTIONS') { res.writeHead(204); return res.end() }

      if (req.method !== 'POST') {
        return sendJsonResponse(res, 405, { ok: false, error: 'method-not-allowed' })
      }

      try {
        const chunks = []
        let length = 0
        const limit = 65536
        for await (const chunk of req) {
          length += chunk.length
          if (length > limit) {
            return sendJsonResponse(res, 413, { ok: false, error: 'payload-too-large' })
          }
          chunks.push(chunk)
        }

        const raw = Buffer.concat(chunks).toString('utf8')
        const body = raw ? JSON.parse(raw) : {}
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : (typeof body.userMessage === 'string' ? body.userMessage.trim() : '')
        const system = typeof body.system === 'string' ? body.system.trim() : (typeof body.systemPrompt === 'string' ? body.systemPrompt.trim() : '')
        const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined
        const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : undefined
        const maxTokens = typeof body.maxTokens === 'number' && body.maxTokens > 0 ? body.maxTokens : undefined

        if (!prompt && !system) {
          return sendJsonResponse(res, 400, { ok: false, error: 'prompt is required' })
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
          return sendJsonResponse(res, 200, { ok: true, text: text.trim() })
        }

        // 2. 回退通道：通过 completeTextViaChat 直接连接已配置的模型供应商
        const chatResult = await completeTextViaChat({
          model: model || 'gemini-3.8-flash',
          prompt,
          system,
          maxTokens: maxTokens ?? HTTP_DEFAULT_MAX_TOKENS,
          credentials: deps.credentials,
          settings: deps.settings,
          env: deps.env ?? process.env,
          fetcher: deps.fetcher,
        })

        const text = typeof chatResult === 'string' ? chatResult : (chatResult?.text || chatResult?.content || '')
        if (!text.trim()) {
          return sendJsonResponse(res, 502, { ok: false, error: 'model returned empty text' })
        }

        return sendJsonResponse(res, 200, { ok: true, text: text.trim() })
      } catch (err) {
        return sendJsonResponse(res, err?.status || 500, { ok: false, error: err?.message || String(err),
          ...(typeof err?.code === 'string' ? { code: err.code } : {}) })
      }
    },
  })
}
