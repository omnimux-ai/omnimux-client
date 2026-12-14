import { splitRef } from './context-runtime.js'
import { createCodedError } from './memory-store.js'
import {
  AUX_CALL_TIMEOUT_MS,
  PANEL_BUDGET_CAP,
  PANEL_MIN_BUDGET,
  extractProviderFailure,
} from './memory-helpers.js'

export function createMemoryLlm({ rt, ctx, noteWindow, windowTokenCap, isClosed }) {
  const activeControllers = new Set()
  const modelWindowCache = new Map()

  async function resolveModelForBot(bot) {
    if (!bot) return undefined
    if (typeof rt.desiredModel === 'function') {
      const wanted = await rt.desiredModel(bot)
      if (wanted) return wanted
    }
    if (bot.model) return bot.model
    if (bot.appliedModel) return bot.appliedModel
    if (typeof rt.defaultModel === 'function') {
      return await rt.defaultModel()
    }
    return undefined
  }

  function currentLanguage() {
    const injectedPrefs = typeof ctx?.get === 'function' ? ctx.get('prefs') : ctx?.prefs
    const raw = String(rt.state?.prefs?.language ?? injectedPrefs?.language ?? 'en').toLowerCase()
    return raw.startsWith('zh') ? 'Chinese (简体中文)' : 'English'
  }

  async function completeWithModel(modelRef, systemPrompt, prompt, tag) {
    if (isClosed()) {
      throw createCodedError('Memory service is closed.', 'unavailable')
    }
    const bridge = rt.llmBridge?.()
    if (!bridge || typeof bridge.completeAuxiliary !== 'function') {
      throw createCodedError('Auxiliary LLM bridge is unavailable.', 'unavailable')
    }
    const parsedRoute = splitRef(modelRef)
    if (!parsedRoute) {
      throw createCodedError(`Invalid Bot model reference "${String(modelRef ?? '')}".`, 'unavailable')
    }
    const controller = new AbortController()
    activeControllers.add(controller)
    const timer = setTimeout(() => controller.abort(new Error('Auxiliary completion timed out.')), AUX_CALL_TIMEOUT_MS)
    timer.unref?.()
    try {
      const res = await bridge.completeAuxiliary({
        provider: parsedRoute.provider,
        model: parsedRoute.model,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        prompt,
        sessionId: tag?.sessionId,
        purpose: tag?.kind ?? 'memory',
        cacheKey: tag?.cacheKey,
        signal: controller.signal,
      })
      const failure = extractProviderFailure(res)
      if (failure) throw createCodedError(failure, 'unavailable')
      const text = typeof res === 'string' ? res : String(res?.text ?? res?.content ?? '')
      if (text.trim() === '') {
        throw createCodedError('Auxiliary completion returned empty output.', 'unavailable')
      }
      const ctxWin = Number(res?.contextWindow ?? res?.model?.contextWindow ?? 0)
      if (Number.isFinite(ctxWin) && ctxWin > 0) {
        modelWindowCache.set(String(modelRef), ctxWin)
      }
      const targetBot = tag?.botId ? rt.botOf(tag.botId) : undefined
      if (targetBot && windowTokenCap(targetBot) === undefined) {
        void noteWindow(targetBot, tag?.sessionId).catch(() => {})
      }
      return text
    } catch (err) {
      if (err?.code === 'unavailable') throw err
      throw createCodedError(err?.message ?? String(err), 'unavailable')
    } finally {
      activeControllers.delete(controller)
      clearTimeout(timer)
    }
  }

  async function botShot(bot, systemPrompt, prompt, tag = {}) {
    if (!bot) throw createCodedError('No Bot is available for auxiliary completion.', 'unavailable')
    const model = await resolveModelForBot(bot)
    if (!model) {
      throw createCodedError(`No model is configured for Bot ${bot.name ?? bot.id}.`, 'unavailable')
    }
    const provider = splitRef(model)?.provider
    if (provider && rt.isLocalAgentRoute?.(provider) && typeof rt.localAgentAsk === 'function') {
      try {
        const text = await rt.localAgentAsk(bot, systemPrompt, prompt, { ...tag, botId: bot.id, route: provider })
        if (typeof text !== 'string' || text.trim() === '') {
          throw createCodedError('Local CLI auxiliary completion returned empty output.', 'unavailable')
        }
        return text
      } catch (err) {
        if (err?.code === 'unavailable') throw err
        throw createCodedError(err?.message ?? String(err), 'unavailable')
      }
    }
    return completeWithModel(model, systemPrompt, prompt, { ...tag, botId: bot.id })
  }

  async function estimatePanelCharBudget(keeper) {
    if (!keeper) return PANEL_MIN_BUDGET
    const modelRef = await resolveModelForBot(keeper).catch(() => undefined)
    const cachedWin = modelRef ? modelWindowCache.get(String(modelRef)) : undefined
    if (!(cachedWin > 0) && windowTokenCap(keeper) === undefined) {
      await noteWindow(keeper).catch(() => {})
    }
    const capTokens = windowTokenCap(keeper)
    const budgetTokens = cachedWin && cachedWin > 0
      ? Math.floor(cachedWin * 0.2)
      : (Number.isFinite(capTokens) && capTokens > 0 ? capTokens * 10 : 0)
    return Math.max(PANEL_MIN_BUDGET, Math.min(PANEL_BUDGET_CAP, budgetTokens * 3))
  }

  function abortActiveControllers() {
    for (const controller of [...activeControllers]) {
      try { controller.abort(new Error('Memory service closed.')) } catch {}
    }
    activeControllers.clear()
  }

  return {
    resolveModelForBot,
    currentLanguage,
    completeWithModel,
    botShot,
    estimatePanelCharBudget,
    abortActiveControllers,
  }
}
