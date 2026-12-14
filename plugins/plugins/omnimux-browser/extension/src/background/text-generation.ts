import {
  BRIDGE_APPEND_COPILOT_LOG_METHOD,
  BRIDGE_EVALUATE_DECISION_METHOD,
  BRIDGE_TEXT_GENERATION_METHOD,
  BRIDGE_TWEET_WRITER_METHOD,
  parseTweetWriterOutcome,
  parseTweetWriterRequest,
  type BridgeCaps,
  type ServerFrame,
} from 'omnimux-browser/src/protocol.ts'
import { getUiLocale } from '../i18n.ts'
import { providerForModelId } from '../shared/model-catalog.ts'
import type { Settings } from './bridge-discovery.ts'
import { SessionTextCollector } from './session-completion.ts'

/** Twitter-copilot generation log ring buffer (Issue #3100). */
export const TWITTER_COPILOT_LOG_KEY = 'omnimux_twitter_copilot_log'
export const TWITTER_COPILOT_LOG_LIMIT = 100
export const TWEET_WRITER_RPC_TIMEOUT_MS = 95_000

/** Unwrap gateway RPC envelopes that carry a `{ result: { ok, value, error } }` payload. */
export function unwrapHostValue(raw: unknown): unknown {
  const response = (raw as { result?: { ok?: boolean; value?: unknown; error?: { message?: string } } } | null)?.result
  if (response === undefined) return raw
  if (response.ok === false) {
    throw new Error(response.error?.message || 'host rpc failed')
  }
  return response.value
}

/**
 * A failed pin is the user's explicit text model being unusable.
 *
 * Callers must not fall back silently to a different default model when this fails.
 */
export class TextGenerationPinError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TextGenerationPinError'
  }
}

interface PendingSessionCompletion {
  collector: SessionTextCollector
  resolve: (text: string) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

export interface TextGenerationControllerDeps {
  getSettings: () => Settings
  ensureBridgeForGeneration: (timeoutMs?: number) => Promise<void>
  waitForBridgeCaps: (timeoutMs?: number) => Promise<BridgeCaps | null>
  gatewayRpc: (method: string, payload: unknown, options?: { timeoutMs?: number }) => Promise<unknown>
  completeTextFallback: (systemPrompt: string, userMessage: string, model: string) => Promise<unknown>
}

/** Manage temporary text-generation sessions, model pinning, and X/Copilot message handling. */
export function createTextGenerationController({
  getSettings,
  ensureBridgeForGeneration,
  waitForBridgeCaps,
  gatewayRpc,
  completeTextFallback,
}: TextGenerationControllerDeps) {
  /** Poster opinions waiting on a temporary session turn, keyed by session id. */
  const pendingSessionCompletions = new Map<string, PendingSessionCompletion>()

  /**
   * Resolve a temporary poster-opinion session from its event stream.
   * Returns after the first matching collector reaches a final outcome.
   */
  function observeSessionCompletion(frame: ServerFrame): void {
    for (const [sessionId, entry] of pendingSessionCompletions) {
      if (!entry.collector.push(frame)) continue
      if (entry.collector.outcome === null) return
      clearTimeout(entry.timer)
      pendingSessionCompletions.delete(sessionId)
      const outcome = entry.collector.outcome
      if (!outcome.ok) {
        entry.reject(new Error(outcome.error || '会话没有完成'))
        return
      }
      if (entry.collector.text.trim() === '') {
        entry.reject(new Error('会话没有返回正文'))
        return
      }
      entry.resolve(entry.collector.text)
      return
    }
  }

  /** Resolve the required provider for a pinned text-generation model (#3629). */
  async function resolveTextProvider(modelId: string, savedProvider: string): Promise<string> {
    if (savedProvider !== '') return savedProvider
    let catalog: unknown
    try {
      catalog = unwrapHostValue(await gatewayRpc('session.modelCatalog', {}))
    } catch {
      catalog = undefined
    }
    const provider = providerForModelId(catalog, modelId)
    if (provider !== undefined && provider !== '') return provider
    const zh = getUiLocale() === 'zh'
    throw new TextGenerationPinError(zh
      ? `无法解析模型「${modelId}」的提供方：请在设置 → 文本生成模型与推理等级中选择模型目录里的模型`
      : `Cannot resolve a provider for model "${modelId}": pick a model from the catalog in Settings → Text Generation Model & Reasoning`)
  }

  /** Pin the temporary generation session to the configured text model. */
  async function pinTextGeneration(sessionId: string, provider: string, model: string, effort: string): Promise<void> {
    const payload: Record<string, unknown> = { sessionId, model, provider }
    if (effort !== '') payload.reasoningEffort = effort
    try {
      await gatewayRpc(BRIDGE_TEXT_GENERATION_METHOD, payload)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      const zh = getUiLocale() === 'zh'
      throw new TextGenerationPinError(zh
        ? `文本生成模型不可用（${model}）：${reason}`
        : `Text generation model unavailable (${model}): ${reason}`)
    }
  }

  /** Generate one opinion through a temporary chat session and always purge it afterwards. */
  async function completeTextWithSession(
    system: string,
    user: string,
    selection: Pick<Settings, 'textModel' | 'textProvider' | 'textEffort'>,
  ): Promise<string> {
    const created = unwrapHostValue(await gatewayRpc('session.create', {})) as { sessionId?: unknown } | undefined
    const sessionId = typeof created?.sessionId === 'string' ? created.sessionId : ''
    if (sessionId === '') throw new Error('会话创建失败')

    try {
      if (selection.textModel !== '') {
        const provider = await resolveTextProvider(selection.textModel, selection.textProvider)
        await pinTextGeneration(sessionId, provider, selection.textModel, selection.textEffort)
      }

      const prompt = [system.trim(), user.trim()].filter((part) => part !== '').join('\n\n')
      const collector = new SessionTextCollector(sessionId)
      const textPromise = new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          pendingSessionCompletions.delete(sessionId)
          reject(new Error('会话生成超时'))
        }, 90_000)
        pendingSessionCompletions.set(sessionId, { collector, resolve, reject, timer })
      })
      const submitted = gatewayRpc('session.prompt', {
        sessionId,
        mode: 'queue',
        content: [{ type: 'text', text: prompt }],
      }).then(unwrapHostValue)
      const [, text] = await Promise.all([submitted, textPromise])
      return text
    } finally {
      const pending = pendingSessionCompletions.get(sessionId)
      if (pending !== undefined) {
        clearTimeout(pending.timer)
        pendingSessionCompletions.delete(sessionId)
      }
      void gatewayRpc('bridge.session.purge', { sessionId }).catch(() => {})
    }
  }

  /**
   * Handle `chrome.runtime.onMessage` actions for Twitter Copilot and `pbs.twimg.com` image fetching.
   * Returns `true` when the message type was handled (async `sendResponse`), `false` otherwise.
   */
  function handleCopilotMessage(
    msg: unknown,
    sendResponse: (response?: unknown) => void,
  ): boolean {
    const m = msg as { type?: string } | null
    if (m?.type === 'DSH_FETCH_IMAGE_DATA_URL') {
      const url = String((m as { url?: unknown }).url || '')
      void (async () => {
        try {
          const parsed = new URL(url)
          if (parsed.protocol !== 'https:' || parsed.hostname !== 'pbs.twimg.com') {
            throw new Error('不支持的图片地址')
          }
          const response = await fetch(parsed.href, { credentials: 'omit', signal: AbortSignal.timeout(8000) })
          if (!response.ok) throw new Error(`图片读取失败（${response.status}）`)
          const bytes = new Uint8Array(await response.arrayBuffer())
          if (bytes.byteLength > 6 * 1024 * 1024) throw new Error('图片过大')
          const contentType = response.headers.get('content-type') || 'image/jpeg'
          let binary = ''
          for (let offset = 0; offset < bytes.length; offset += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000))
          }
          sendResponse({ ok: true, dataUrl: `data:${contentType};base64,${btoa(binary)}` })
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      })()
      return true
    }

    if (m?.type === 'DSH_TWITTER_COPILOT_GENERATE') {
      const payload = m as { systemPrompt?: string; userMessage?: string }
      const systemPrompt = payload.systemPrompt || ''
      const userMessage = payload.userMessage || ''

      void (async () => {
        try {
          await ensureBridgeForGeneration()
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
          return
        }
        const selection = getSettings()
        let sessionError: unknown = null
        try {
          const text = await completeTextWithSession(systemPrompt, userMessage, selection)
          sendResponse({ ok: true, text: text.trim() })
          return
        } catch (error) {
          sessionError = error
        }
        if (sessionError instanceof TextGenerationPinError || (selection.textModel !== '' && selection.textProvider !== '')) {
          sendResponse({ ok: false, message: sessionError instanceof Error ? sessionError.message : String(sessionError) })
          return
        }
        try {
          const result = await completeTextFallback(systemPrompt, userMessage, selection.textModel) as { text?: unknown }
          if (typeof result?.text !== 'string' || !result.text.trim()) throw new Error('模型没有返回正文')
          sendResponse({ ok: true, text: result.text.trim() })
        } catch (fallbackError) {
          const first = sessionError instanceof Error ? sessionError.message : String(sessionError)
          const second = fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
          sendResponse({ ok: false, message: first === second ? first : `${first}；回退失败：${second}` })
        }
      })()
      return true
    }

    if (m?.type === 'DSH_TWITTER_COPILOT_TWEET_WRITER') {
      const rawPayload = (m as { payload?: unknown }).payload
      void (async () => {
        const zh = getUiLocale() === 'zh'
        try {
          await ensureBridgeForGeneration()
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
          return
        }
        const negotiated = await waitForBridgeCaps()
        if (negotiated === null) {
          sendResponse({
            ok: true,
            outcome: {
              status: 'unavailable',
              message: zh ? '桌面桥接握手尚未完成，请稍后重试。' : 'Desktop bridge handshake did not finish — please retry.',
            },
          })
          return
        }
        if (negotiated.tweetWriter !== true) {
          sendResponse({
            ok: true,
            outcome: {
              status: 'unavailable',
              message: zh
                ? '当前桌面端版本不支持推文专用接口，请升级桌面应用后重试。'
                : 'This OmniMux desktop version does not support Tweet AI yet — update the app and retry.',
            },
          })
          return
        }
        const validRequest = parseTweetWriterRequest(rawPayload)
        if (validRequest === undefined) {
          sendResponse({
            ok: false,
            message: zh ? '推文专用接口请求参数无效' : 'Invalid Tweet AI request payload',
          })
          return
        }
        try {
          const rawOutcome = await gatewayRpc(BRIDGE_TWEET_WRITER_METHOD, validRequest, {
            timeoutMs: TWEET_WRITER_RPC_TIMEOUT_MS,
          })
          const outcome = parseTweetWriterOutcome(rawOutcome)
          if (outcome === null) {
            sendResponse({
              ok: false,
              message: zh ? '推文专用接口返回格式异常' : 'Invalid response from Tweet AI service',
            })
            return
          }
          sendResponse({ ok: true, outcome })
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      })()
      return true
    }

    if (m?.type === 'DSH_TWITTER_COPILOT_DECIDE') {
      void (async () => {
        try {
          const result = await gatewayRpc(BRIDGE_EVALUATE_DECISION_METHOD, (m as { args?: unknown }).args) as {
            decision?: unknown
            confidence?: unknown
          }
          sendResponse({ ok: true, decision: result?.decision, confidence: result?.confidence })
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      })()
      return true
    }

    if (m?.type === 'DSH_TWITTER_COPILOT_LOG') {
      const entry = (m as { entry?: unknown }).entry
      void (async () => {
        try {
          const got = await chrome.storage.local.get(TWITTER_COPILOT_LOG_KEY)
          const list = Array.isArray(got?.[TWITTER_COPILOT_LOG_KEY]) ? got[TWITTER_COPILOT_LOG_KEY] : []
          let persisted = false
          try {
            await gatewayRpc(BRIDGE_APPEND_COPILOT_LOG_METHOD, entry)
            persisted = true
          } catch (error) {
            console.warn('[twitter-copilot] log not persisted to host:', error)
          }
          const next = [...list, { ...(entry as Record<string, unknown>), persisted }].slice(-TWITTER_COPILOT_LOG_LIMIT)
          await chrome.storage.local.set({ [TWITTER_COPILOT_LOG_KEY]: next })
          sendResponse({ ok: true, persisted })
        } catch (error) {
          sendResponse({ ok: false, message: error instanceof Error ? error.message : String(error) })
        }
      })()
      return true
    }

    return false
  }

  return {
    observeSessionCompletion,
    resolveTextProvider,
    pinTextGeneration,
    completeTextWithSession,
    handleCopilotMessage,
  }
}
