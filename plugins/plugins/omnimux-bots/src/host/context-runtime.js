/**
 * Per-session context window resolution, token budget lines, capability profiling,
 * and serialized `state.contextParts` metadata persistence for OmniMux Bots.
 */
import { linesFor } from '../vendor/steward.js'
import {
  COMBINED_IO_TOKENS_TERM,
  MIN_LEARNED_WINDOW,
  hasRateOrOutputConfigRejection,
  isCombinedOverflowError,
  isTokenContextOverflow,
  parseCombinedOutputReserve,
  parseCombinedOutputReserveFromError,
  parseContextWindowLimit,
  parseContextWindowLimitFromError,
} from './overload.js'

export { COMBINED_IO_TOKENS_TERM, isTokenContextOverflow, parseCombinedOutputReserve, parseContextWindowLimit }

const LARGE_PREFIX_SHARE = 0.4

// Alpha.2 fills maxTokens before dispatch. Only the matching request header
// distinguishes an adapter default from a caller supplying the same number.
export function requestWindowRoute(session, attempted) {
  const header = session?.requestHeader?.()
  const logged = header?.config
  const route = attempted ?? logged
  if (!logged || header.adapterDefaults?.maxTokens !== true
    || route.provider !== logged.provider || route.model !== logged.model
    || route.maxTokens !== logged.maxTokens) return route
  return { ...route, adapterDefaults: header.adapterDefaults }
}

function explicitMaxTokens(route) {
  if (route?.adapterDefaults?.maxTokens === true) return undefined
  return Number.isInteger(route?.maxTokens) && route.maxTokens > 0 ? route.maxTokens : undefined
}

export function splitRef(modelRef) {
  if (typeof modelRef !== 'string') return undefined
  const raw = modelRef.trim()
  const sep = raw.indexOf('/')
  if (sep <= 0 || sep >= raw.length - 1) return undefined
  return {
    provider: raw.slice(0, sep),
    model: raw.slice(sep + 1),
  }
}

export function capabilitiesForKind(engineKind) {
  const kind = engineKind === 'claude' || engineKind === 'codex' || engineKind === 'acp'
    ? engineKind
    : 'model'
  const localCli = kind !== 'model'
  return {
    kind,
    isLocal: localCli,
    midTurnHook: !localCli,
    compactionMode: !localCli ? 'checkpoint' : (kind === 'acp' ? 'self' : 'command'),
    selfCompacts: localCli,
    canFork: !localCli,
    canMoveToBackground: true,
    instructionChannel: kind === 'codex' ? 'developer' : (kind === 'acp' ? 'prompt' : 'system'),
    prunesToolResults: !localCli,
    sessionCanBeLost: localCli,
  }
}

function extractSessionId(target) {
  if (typeof target === 'string') return target.length > 0 ? target : undefined
  if (!target || typeof target !== 'object') return undefined
  if (typeof target.sessionId === 'string' && target.sessionId.length > 0) return target.sessionId
  if (typeof target.session?.id === 'string' && target.session.id.length > 0) return target.session.id
  if (typeof target.id === 'string' && target.id.length > 0) return target.id
  return undefined
}

function classifyLocalKind(providerId) {
  if (providerId.startsWith('local-claude')) return 'claude'
  if (providerId.startsWith('local-codex')) return 'codex'
  return 'acp'
}

export function createContextRuntime(ctx, opts = {}) {
  const {
    getState,
    commitState,
    withStateLock,
    ownerOf,
    botOf,
    desiredModel,
    isLocalAgentRoute,
    isLocalAgentSession,
    localAgentSupportsFork,
    localAgentContext,
    localAgentOf,
    sessionTokens,
    isReadOnly,
    checkRatio,
    checkTokens,
    warn = () => {},
  } = opts

  const cachedModelInfo = new Map()
  const learnedCeilings = new Map()
  const lastDeclared = new Map()
  const lastDeclaredMaxTokens = new Map()
  const reserveWarned = new Set()
  const prefixAlertsSent = new Set()
  const stagedPatches = new Map()
  let routeGeneration = 0
  let stagedPruneSet = null
  let flushScheduled = false

  const modelRouteKey = (provider, model) => (
    typeof provider === 'string' && provider.length > 0 && typeof model === 'string' && model.length > 0
      ? `${provider}/${model}`
      : undefined
  )

  function learnedEntryOf(provider, model, { declared, declaredMaxTokens } = {}) {
    const key = modelRouteKey(provider, model)
    if (key === undefined) return undefined
    const entry = learnedCeilings.get(key)
    if (entry === undefined) return undefined
    if (declared !== undefined) {
      if (entry.declared === undefined) {
        entry.declared = declared
      } else if (entry.declared !== declared) {
        learnedCeilings.delete(key)
        return undefined
      }
    }
    if (declaredMaxTokens !== undefined) {
      if (entry.declaredMaxTokens === undefined) {
        entry.declaredMaxTokens = declaredMaxTokens
      } else if (entry.declaredMaxTokens !== declaredMaxTokens) {
        learnedCeilings.delete(key)
        return undefined
      }
    }
    return entry
  }

  function learnedCeilingOf(provider, model, options = {}) {
    return learnedEntryOf(provider, model, options)?.window
  }

  // Learns or tightens a per-`provider/model` runtime ceiling after genuine
  // token/context-window overflow, keeping total-window limits, unparsed input
  // estimates, and `route.maxTokens`-scoped combined input ceilings orthogonal.
  function learnWindowCeiling(route, {
    error,
    code,
    status,
    message,
    lastInputTokens,
    currentHard,
    currentWindowSource,
    expectedGeneration,
  } = {}) {
    const key = modelRouteKey(route?.provider, route?.model)
    if (key === undefined) return undefined
    if (expectedGeneration !== undefined && expectedGeneration !== routeGeneration) return undefined
    const failureSignal = error !== undefined && error !== null
      ? { code, status, message, cause: error }
      : { code, status, message }
    if (hasRateOrOutputConfigRejection(failureSignal, message)) return undefined
    const parsed = parseContextWindowLimitFromError(error, message)
    const parsedReserve = parseCombinedOutputReserveFromError(error, message)
    if (parsed !== undefined && parsedReserve !== undefined && (parsedReserve >= parsed || parsed - parsedReserve < MIN_LEARNED_WINDOW)) {
      return undefined
    }
    const genuineOverflow = parsed !== undefined || isTokenContextOverflow(failureSignal)
    if (!genuineOverflow) return undefined
    const localRoute = isLocalProvider(route.provider)
    const belowKnownHard = currentWindowSource === 'default'
      || (Number.isFinite(currentHard) && Number.isFinite(lastInputTokens) && lastInputTokens < currentHard)
    const estimated = !localRoute && belowKnownHard && Number.isFinite(lastInputTokens) && lastInputTokens > 0
      ? Math.max(MIN_LEARNED_WINDOW, Math.floor(lastInputTokens * 0.9))
      : undefined
    const candidate = parsed ?? estimated
    if (candidate === undefined) return undefined

    const declared = lastDeclared.get(key)
    const declaredMaxTokens = lastDeclaredMaxTokens.get(key)
    const sameGen = learnedCeilings.get(key)
    const existing = sameGen !== undefined && sameGen.generation === routeGeneration ? sameGen : undefined
    const explicitRouteMaxTokens = explicitMaxTokens(route)
    const combinedSignal = parsedReserve !== undefined || isCombinedOverflowError(failureSignal, message)

    const nextLimitWindow = parsed !== undefined
      ? (existing?.limitWindow !== undefined ? Math.min(existing.limitWindow, parsed) : parsed)
      : existing?.limitWindow
    const nextInputEstimate = !combinedSignal && estimated !== undefined
      ? (existing?.inputEstimate !== undefined ? Math.min(existing.inputEstimate, estimated) : estimated)
      : existing?.inputEstimate
    const next = existing !== undefined ? Math.min(existing.window, candidate) : candidate

    let nextDefaultInputCeiling = existing?.defaultInputCeiling
    let nextDefaultReserve = existing?.defaultReserve
    let nextDefaultReserveWindow = existing?.defaultReserveWindow
    if (explicitRouteMaxTokens === undefined && parsed !== undefined && parsedReserve !== undefined
      && parsedReserve < parsed && parsed - parsedReserve >= MIN_LEARNED_WINDOW) {
      const provenCeiling = Math.max(MIN_LEARNED_WINDOW, parsed - parsedReserve)
      nextDefaultInputCeiling = nextDefaultInputCeiling !== undefined
        ? Math.min(nextDefaultInputCeiling, provenCeiling)
        : provenCeiling
      if (nextDefaultReserveWindow === undefined || provenCeiling <= (nextDefaultReserveWindow - nextDefaultReserve)) {
        nextDefaultReserve = parsedReserve
        nextDefaultReserveWindow = parsed
      }
    }

    let nextExplicitInputCeilings = existing?.explicitInputCeilings instanceof Map
      ? new Map(existing.explicitInputCeilings)
      : undefined
    const inferredCombinedCeiling = combinedSignal && parsedReserve === undefined && !localRoute
      && belowKnownHard && Number.isFinite(lastInputTokens) && lastInputTokens > 0
      && (parsed === undefined || lastInputTokens < parsed)
      ? Math.max(MIN_LEARNED_WINDOW, Math.floor(lastInputTokens * 0.9))
      : undefined
    if (inferredCombinedCeiling !== undefined) {
      if (explicitRouteMaxTokens === undefined) {
        nextDefaultInputCeiling = nextDefaultInputCeiling !== undefined
          ? Math.min(nextDefaultInputCeiling, inferredCombinedCeiling)
          : inferredCombinedCeiling
      } else {
        if (nextExplicitInputCeilings === undefined) nextExplicitInputCeilings = new Map()
        const prevExplicit = nextExplicitInputCeilings.get(explicitRouteMaxTokens)
        nextExplicitInputCeilings.set(
          explicitRouteMaxTokens,
          prevExplicit !== undefined ? Math.min(prevExplicit, inferredCombinedCeiling) : inferredCombinedCeiling,
        )
      }
    } else if (explicitRouteMaxTokens !== undefined && parsed !== undefined && parsedReserve !== undefined
      && (parsedReserve > explicitRouteMaxTokens || parsed - explicitRouteMaxTokens < MIN_LEARNED_WINDOW)
      && parsed - parsedReserve >= MIN_LEARNED_WINDOW) {
      const enforcedCeiling = Math.max(MIN_LEARNED_WINDOW, parsed - parsedReserve)
      if (nextExplicitInputCeilings === undefined) nextExplicitInputCeilings = new Map()
      const prevExplicit = nextExplicitInputCeilings.get(explicitRouteMaxTokens)
      nextExplicitInputCeilings.set(explicitRouteMaxTokens, prevExplicit !== undefined ? Math.min(prevExplicit, enforcedCeiling) : enforcedCeiling)
    }

    learnedCeilings.set(key, {
      window: next,
      ...(nextLimitWindow !== undefined ? { limitWindow: nextLimitWindow } : {}),
      ...(nextInputEstimate !== undefined ? { inputEstimate: nextInputEstimate } : {}),
      ...(nextDefaultReserve !== undefined ? { defaultReserve: nextDefaultReserve, defaultReserveWindow: nextDefaultReserveWindow } : {}),
      ...(nextDefaultInputCeiling !== undefined ? { defaultInputCeiling: nextDefaultInputCeiling } : {}),
      ...(nextExplicitInputCeilings !== undefined && nextExplicitInputCeilings.size > 0 ? { explicitInputCeilings: nextExplicitInputCeilings } : {}),
      combinedLimit: Boolean(existing?.combinedLimit || combinedSignal),
      source: nextLimitWindow !== undefined && (nextInputEstimate === undefined || nextLimitWindow <= nextInputEstimate)
        ? 'learned-limit'
        : 'learned-overflow',
      at: Date.now(),
      generation: routeGeneration,
      declared,
      declaredMaxTokens,
    })
    return next
  }

  const readOnlyActive = () => isReadOnly?.() === true

  function readRecord(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    const patch = stagedPatches.get(sessionId)
    if (patch?.deleted) return undefined
    const persistedMap = getState?.()?.contextParts
    const base = persistedMap && typeof persistedMap === 'object' && !Array.isArray(persistedMap) && Object.hasOwn(persistedMap, sessionId)
      ? persistedMap[sessionId]
      : undefined
    if (stagedPruneSet && !stagedPruneSet.has(sessionId) && !patch) return undefined
    if (!patch) return base && typeof base === 'object' ? base : undefined
    const merged = { ...(base && typeof base === 'object' ? base : { epoch: 0 }), ...patch.fields }
    if (patch.clearGroupMeta) delete merged.groupMeta
    return merged
  }

  function scheduleFlush() {
    if (flushScheduled || readOnlyActive() || typeof commitState !== 'function') return
    flushScheduled = true
    queueMicrotask(async () => {
      flushScheduled = false
      if (readOnlyActive()) return
      const runCommit = async () => {
        const latestState = getState?.()
        if (!latestState) return
        const prevMap = latestState.contextParts && typeof latestState.contextParts === 'object' && !Array.isArray(latestState.contextParts)
          ? latestState.contextParts
          : {}
        const nextMap = structuredClone(prevMap)
        if (stagedPruneSet) {
          for (const key of Object.keys(nextMap)) {
            if (!stagedPruneSet.has(key)) delete nextMap[key]
          }
          stagedPruneSet = null
        }
        const entries = [...stagedPatches.entries()]
        stagedPatches.clear()
        for (const [sid, patch] of entries) {
          if (patch.deleted) {
            delete nextMap[sid]
            continue
          }
          const existing = nextMap[sid] && typeof nextMap[sid] === 'object' ? nextMap[sid] : { epoch: 0 }
          const updated = { ...existing, ...patch.fields }
          if (patch.clearGroupMeta) delete updated.groupMeta
          nextMap[sid] = updated
        }
        await commitState({ ...latestState, contextParts: nextMap })
      }
      try {
        if (typeof withStateLock === 'function') await withStateLock(runCommit)
        else await runCommit()
      } catch {
        // Deferred metadata writes are best-effort and must not crash callers.
      }
    })
  }

  function stageFieldUpdate(sessionId, fields, { clearGroupMeta = false, persist = true } = {}) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    const prev = stagedPatches.get(sessionId)
    const nextPatch = {
      deleted: false,
      clearGroupMeta: clearGroupMeta || Boolean(prev?.clearGroupMeta && !Object.hasOwn(fields, 'groupMeta')),
      fields: { ...(prev?.fields ?? {}), ...fields },
    }
    stagedPatches.set(sessionId, nextPatch)
    if (persist) scheduleFlush()
  }

  function readRouteObject(target, explicitRoute) {
    if (explicitRoute?.provider) return explicitRoute
    if (!target || typeof target !== 'object') return undefined
    const headerCfg = requestWindowRoute(target.session ?? target)
    if (headerCfg?.provider) return headerCfg
    if (target.route?.provider) return target.route
    return undefined
  }

  function resolveProviderId(target, explicitRoute) {
    const direct = readRouteObject(target, explicitRoute)
    if (direct?.provider) return direct.provider
    if (target && typeof target === 'object') {
      if (typeof target.provider === 'string' && target.provider.length > 0) return target.provider
      const botRef = target.bot ? splitRef(target.bot.model ?? target.bot.appliedModel) : undefined
      if (botRef?.provider) return botRef.provider
    }
    const sid = extractSessionId(target)
    if (!sid) return undefined
    const ownerBot = ownerOf?.(sid)?.bot ?? botOf?.(sid)
    return splitRef(ownerBot?.model ?? ownerBot?.appliedModel)?.provider
  }

  function isLocalProvider(providerId) {
    if (typeof providerId !== 'string' || providerId.length === 0) return false
    return (typeof isLocalAgentRoute === 'function' && isLocalAgentRoute(providerId) === true)
      || providerId.startsWith('local-')
  }

  function capabilitiesFor(target, explicitRoute) {
    const provider = resolveProviderId(target, explicitRoute)
    if (provider && isLocalProvider(provider)) {
      return {
        ...capabilitiesForKind(classifyLocalKind(provider)),
        canFork: localAgentSupportsFork?.(provider) === true,
      }
    }
    const sid = !provider ? extractSessionId(target) : undefined
    if (sid && isLocalAgentSession?.(sid) === true) {
      const bot = ownerOf?.(sid)?.bot
      const parsed = splitRef(localAgentOf?.(bot) ?? bot?.model ?? bot?.appliedModel)
      const localProv = parsed?.provider ?? ''
      return {
        ...capabilitiesForKind(classifyLocalKind(localProv)),
        canFork: parsed?.provider ? localAgentSupportsFork?.(parsed.provider) === true : false,
      }
    }
    return capabilitiesForKind('model')
  }

  const isLocal = (target, route) => capabilitiesFor(target, route).isLocal

  async function resolveRouteFor(target, explicitRoute) {
    const direct = readRouteObject(target, explicitRoute)
    if (direct?.provider && direct?.model) return direct
    const candidateBot = (target && typeof target === 'object' ? target.bot : undefined)
      ?? (() => {
        const sid = extractSessionId(target)
        return sid ? (ownerOf?.(sid)?.bot ?? botOf?.(sid)) : undefined
      })()
    if (!candidateBot) return undefined
    const desired = await desiredModel?.(candidateBot)?.catch?.(() => undefined)
    const ref = splitRef(desired ?? candidateBot.model ?? candidateBot.appliedModel)
    return (ref?.provider && ref?.model) ? ref : undefined
  }

  async function fetchModelInfo(provider, model, cacheMs = 0) {
    const bridge = ctx?.get?.('omnimuxBotLlmBridge')
    if (typeof bridge?.resolveModelInfo !== 'function') return undefined
    const key = `${provider}/${model}`
    if (cacheMs > 0) {
      const cached = cachedModelInfo.get(key)
      if (cached && Date.now() - cached.at < cacheMs) return cached.info
    }
    const resolved = await bridge.resolveModelInfo(provider, model).catch(() => undefined)
    if (cacheMs > 0) cachedModelInfo.set(key, { at: Date.now(), info: resolved })
    return resolved
  }

  async function resolveWindow(target, { route: explicitRoute, info: explicitInfo, cacheMs = 0, outputCap: rawOutputCap } = {}) {
    const sid = extractSessionId(target)
    const activeRoute = await resolveRouteFor(target, explicitRoute)
    if (!activeRoute?.provider || !activeRoute?.model) return undefined
    const key = modelRouteKey(activeRoute.provider, activeRoute.model)
    const explicitRouteMaxTokens = explicitMaxTokens(activeRoute)
    const outputCap = Number.isInteger(rawOutputCap) && rawOutputCap > 0 ? rawOutputCap : undefined

    const applyLearned = (
      resolved,
      observedDeclared,
      observedDeclaredMaxTokens,
      effectiveMaxTokens = explicitRouteMaxTokens,
      fallbackExplicitMaxTokens = undefined,
    ) => {
      if (key !== undefined && observedDeclared !== undefined) lastDeclared.set(key, observedDeclared)
      if (key !== undefined && observedDeclaredMaxTokens !== undefined) lastDeclaredMaxTokens.set(key, observedDeclaredMaxTokens)
      const entry = learnedEntryOf(activeRoute.provider, activeRoute.model, {
        declared: observedDeclared,
        declaredMaxTokens: observedDeclaredMaxTokens,
      })
      if (entry === undefined) return resolved

      const currentWindow = resolved.window
      const currentReserve = resolved.reserve ?? 0
      const limitWindow = entry.limitWindow
      const inputEstimate = entry.inputEstimate
      const tightenByLimit = limitWindow !== undefined && (currentWindow === undefined || limitWindow < currentWindow)
      const windowAfterLimit = tightenByLimit ? limitWindow : currentWindow
      const reserveAfterLimit = tightenByLimit && windowAfterLimit !== undefined && windowAfterLimit - currentReserve < MIN_LEARNED_WINDOW
        ? Math.ceil(windowAfterLimit / 2)
        : currentReserve
      const usableAfterLimit = windowAfterLimit === undefined
        ? undefined
        : (windowAfterLimit - reserveAfterLimit >= MIN_LEARNED_WINDOW
            ? windowAfterLimit - reserveAfterLimit
            : Math.floor(windowAfterLimit / 2))

      const useInputEstimateAsWindow = inputEstimate !== undefined
        && !tightenByLimit
        && (usableAfterLimit === undefined || inputEstimate < usableAfterLimit)
      const tightenWindow = tightenByLimit || useInputEstimateAsWindow
      const nextWindow = useInputEstimateAsWindow ? inputEstimate : windowAfterLimit

      const tightenReserve = explicitRouteMaxTokens === undefined
        && !useInputEstimateAsWindow
        && nextWindow !== undefined
        && entry.defaultReserve !== undefined
        && entry.defaultReserveWindow === nextWindow
        && entry.defaultReserve > reserveAfterLimit
        && entry.defaultReserve < nextWindow
        && nextWindow - entry.defaultReserve >= MIN_LEARNED_WINDOW

      const nextReserve = useInputEstimateAsWindow
        ? 0
        : (tightenReserve ? entry.defaultReserve : reserveAfterLimit)

      const baseUsable = nextWindow === undefined
        ? undefined
        : (nextWindow - nextReserve >= MIN_LEARNED_WINDOW
            ? nextWindow - nextReserve
            : Math.floor(nextWindow / 2))
      const explainedByDeclaredReserve = outputCap !== undefined
        && explicitRouteMaxTokens === undefined
        && observedDeclaredMaxTokens !== undefined
        && observedDeclaredMaxTokens !== null
        && entry.limitWindow !== undefined
        && entry.defaultInputCeiling !== undefined
        && entry.limitWindow > observedDeclaredMaxTokens
        && (entry.defaultReserve !== undefined
          ? entry.defaultReserve <= observedDeclaredMaxTokens
            && entry.defaultInputCeiling >= entry.limitWindow - observedDeclaredMaxTokens
          : entry.defaultInputCeiling >= Math.floor((entry.limitWindow - observedDeclaredMaxTokens) * 0.9))
      const defaultScoped = effectiveMaxTokens === undefined
        || (explicitRouteMaxTokens === undefined
            && outputCap !== undefined
            && observedDeclaredMaxTokens !== undefined
            && observedDeclaredMaxTokens !== null
            && effectiveMaxTokens < observedDeclaredMaxTokens
            && !explainedByDeclaredReserve)
        ? entry.defaultInputCeiling
        : undefined
      const explicitKey = effectiveMaxTokens ?? fallbackExplicitMaxTokens
      const explicitScoped = explicitKey !== undefined ? entry.explicitInputCeilings?.get(explicitKey) : undefined
      const scopedCeiling = defaultScoped !== undefined && explicitScoped !== undefined
        ? Math.min(defaultScoped, explicitScoped)
        : (defaultScoped ?? explicitScoped)
      const estimateCeiling = !useInputEstimateAsWindow ? inputEstimate : undefined
      const candidateCeiling = scopedCeiling !== undefined && estimateCeiling !== undefined
        ? Math.min(scopedCeiling, estimateCeiling)
        : (scopedCeiling ?? estimateCeiling)
      const effectiveInputCeiling = candidateCeiling !== undefined
        && candidateCeiling >= MIN_LEARNED_WINDOW
        && (baseUsable === undefined || candidateCeiling < baseUsable)
        ? candidateCeiling
        : undefined
      const tightenCeiling = effectiveInputCeiling !== undefined

      if (!tightenWindow && !tightenReserve && !tightenCeiling) return resolved
      return {
        ...resolved,
        window: nextWindow,
        reserve: nextReserve,
        source: 'learned',
        ...(effectiveInputCeiling !== undefined ? { inputCeiling: effectiveInputCeiling } : {}),
      }
    }

    if (isLocalProvider(activeRoute.provider)) {
      const cliSnapshot = sid ? localAgentContext?.(sid) : undefined
      const reportedSize = Number.isFinite(cliSnapshot?.size) && cliSnapshot.size > 0 ? cliSnapshot.size : undefined
      if (reportedSize !== undefined) {
        return { window: reportedSize, reserve: 0, source: 'cli-reported', reported: true, localContext: cliSnapshot }
      }
      const modelMeta = explicitInfo ?? await fetchModelInfo(activeRoute.provider, activeRoute.model, cacheMs)
      const declaredCtx = modelMeta?.context?.contextWindow
      const hasDeclared = Number.isInteger(declaredCtx) && declaredCtx > 0
      return applyLearned({
        window: hasDeclared ? declaredCtx : undefined,
        reserve: 0,
        source: hasDeclared ? 'model-declared' : 'default',
        reported: false,
        localContext: cliSnapshot,
      }, hasDeclared ? declaredCtx : null, null)
    }

    const modelMeta = explicitInfo ?? await fetchModelInfo(activeRoute.provider, activeRoute.model, cacheMs)
    const declaredCtx = modelMeta?.context?.contextWindow
    const hasDeclared = Number.isInteger(declaredCtx) && declaredCtx > 0
    const rawDeclaredMax = Number.isInteger(modelMeta?.defaultMaxTokens) && modelMeta.defaultMaxTokens > 0
      ? modelMeta.defaultMaxTokens
      : null
    const uncappedReserve = activeRoute.maxTokens ?? rawDeclaredMax
    const reserve = outputCap !== undefined
      ? (Number.isInteger(uncappedReserve) && uncappedReserve > 0
          ? Math.min(uncappedReserve, outputCap)
          : (hasDeclared ? outputCap : 0))
      : uncappedReserve
    const validReserve = Number.isInteger(reserve) && reserve > 0 ? reserve : 0
    const baseResolved = {
      window: hasDeclared ? declaredCtx : undefined,
      reserve: validReserve,
      source: hasDeclared ? 'model-declared' : 'default',
      reported: false,
    }
    if (outputCap === undefined && baseResolved.source !== 'default' && validReserve > 0 && baseResolved.window - validReserve < MIN_LEARNED_WINDOW) {
      const warnKey = `${activeRoute.provider}/${activeRoute.model}:${baseResolved.window}:${validReserve}`
      if (!reserveWarned.has(warnKey)) {
        reserveWarned.add(warnKey)
        warn(`omnimux-bots: configured maxTokens (${validReserve}) for ${activeRoute.provider}/${activeRoute.model} leaves insufficient input room in contextWindow (${baseResolved.window})`)
      }
    }
    const sentCappedMaxTokens = outputCap !== undefined
      ? (validReserve > 0 ? validReserve : outputCap)
      : undefined
    const effectiveMaxTokens = outputCap !== undefined
      ? (explicitRouteMaxTokens !== undefined
          ? Math.min(explicitRouteMaxTokens, outputCap)
          : (rawDeclaredMax === null || rawDeclaredMax <= outputCap ? undefined : outputCap))
      : explicitRouteMaxTokens
    const fallbackExplicitMaxTokens = effectiveMaxTokens === undefined ? sentCappedMaxTokens : undefined
    return applyLearned(baseResolved, hasDeclared ? declaredCtx : null, rawDeclaredMax, effectiveMaxTokens, fallbackExplicitMaxTokens)
  }

  async function linesForSession(session, { route, info, checkRatio: ratio = checkRatio, checkTokens: tokens = checkTokens, cacheMs = 0 } = {}) {
    const win = await resolveWindow(session, { route, info, cacheMs })
    if (!win) return undefined
    return {
      ...linesFor({
        window: win.window,
        reserve: win.reserve,
        checkRatio: ratio,
        checkTokens: tokens,
        inputCeiling: win.inputCeiling,
      }),
      source: win.source,
      reported: win.reported,
      localContext: win.localContext,
    }
  }

  const readNonNegInt = (sid, field) => {
    const v = readRecord(sid)?.[field]
    return Number.isInteger(v) && v >= 0 ? v : 0
  }

  const epochOf = sessionId => readNonNegInt(sessionId, 'epoch')

  function bumpEpoch(sessionId, reason) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return 0
    const bumped = epochOf(sessionId) + 1
    const update = { epoch: bumped }
    if (typeof reason === 'string' && reason.length > 0) update.lastBumpReason = reason
    stageFieldUpdate(sessionId, update, { clearGroupMeta: true })
    return bumped
  }

  function partBaseOf(sessionId) {
    const val = readRecord(sessionId)?.partBase
    return typeof val === 'number' && Number.isFinite(val) ? val : undefined
  }

  function setPartBase(sessionId, value) {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !Number.isFinite(value)) return
    if (partBaseOf(sessionId) !== value) stageFieldUpdate(sessionId, { partBase: value })
  }

  function lowerPartBase(sessionId, tokens) {
    if (!Number.isFinite(tokens)) return
    const prev = partBaseOf(sessionId)
    if (prev !== undefined && tokens < prev) setPartBase(sessionId, tokens)
  }

  const cliCompactionsOf = sessionId => readNonNegInt(sessionId, 'cliCompactions')

  function setCliCompactions(sessionId, count) {
    if (typeof sessionId !== 'string' || sessionId.length === 0 || !Number.isInteger(count) || count < 0) return
    if (cliCompactionsOf(sessionId) !== count) stageFieldUpdate(sessionId, { cliCompactions: count })
  }

  function groupMetaOf(sessionId) {
    const gm = readRecord(sessionId)?.groupMeta
    return gm && typeof gm === 'object' ? gm : undefined
  }

  function setGroupMeta(sessionId, meta, { persist = true } = {}) {
    if (typeof sessionId === 'string' && sessionId.length > 0 && meta && typeof meta === 'object') {
      stageFieldUpdate(sessionId, { groupMeta: meta }, { persist })
    }
  }

  function measure(session, { logTokens, route } = {}) {
    const sid = extractSessionId(session)
    const caps = capabilitiesFor(session, route)
    const logTok = logTokens !== undefined
      ? logTokens
      : (session && typeof session === 'object' ? sessionTokens?.(session) : undefined)
    const ep = epochOf(sid)
    if (!caps.isLocal) {
      return {
        kind: 'model',
        isLocal: false,
        workingTokens: logTok,
        logTokens: logTok,
        stale: false,
        reportedWindow: undefined,
        compactions: undefined,
        epoch: ep,
      }
    }
    const cliCtx = sid ? localAgentContext?.(sid) : undefined
    return {
      kind: caps.kind,
      isLocal: true,
      workingTokens: cliCtx?.used,
      logTokens: logTok,
      stale: cliCtx?.stale === true,
      reportedWindow: cliCtx?.size,
      compactions: cliCtx?.compactions ?? 0,
      epoch: ep,
    }
  }

  function checkPrefixShare(sessionId, { prefixTokens, usable } = {}) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
    if (!Number.isFinite(prefixTokens) || !Number.isFinite(usable) || prefixTokens <= 0 || usable <= 0) return undefined
    const fraction = prefixTokens / usable
    if (fraction >= LARGE_PREFIX_SHARE && !prefixAlertsSent.has(sessionId)) {
      prefixAlertsSent.add(sessionId)
      warn(`omnimux-bots: fixed prefix for ${sessionId} uses ${Math.round(fraction * 100)}% of usable context (${Math.round(prefixTokens)} / ${Math.round(usable)} tokens)`)
    }
    return fraction
  }

  function forget(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) return
    prefixAlertsSent.delete(sessionId)
    const present = Boolean(getState?.()?.contextParts && Object.hasOwn(getState().contextParts, sessionId))
    if (present || stagedPatches.has(sessionId)) {
      stagedPatches.set(sessionId, { deleted: true, clearGroupMeta: false, fields: {} })
      scheduleFlush()
    }
  }

  function prune(liveSessionIds) {
    if (!(liveSessionIds instanceof Set)) return 0
    const persisted = getState?.()?.contextParts
    const keys = new Set([
      ...(persisted && typeof persisted === 'object' ? Object.keys(persisted) : []),
      ...stagedPatches.keys(),
    ])
    let removedCount = 0
    for (const sid of keys) {
      if (!liveSessionIds.has(sid) && readRecord(sid) !== undefined) {
        prefixAlertsSent.delete(sid)
        stagedPatches.set(sid, { deleted: true, clearGroupMeta: false, fields: {} })
        removedCount += 1
      }
    }
    stagedPruneSet = new Set(liveSessionIds)
    if (removedCount > 0) scheduleFlush()
    return removedCount
  }

  function clearWindowCache() {
    routeGeneration += 1
    cachedModelInfo.clear()
    learnedCeilings.clear()
    lastDeclared.clear()
    lastDeclaredMaxTokens.clear()
    reserveWarned.clear()
  }

  return {
    capabilitiesFor,
    capabilitiesForKind,
    isLocal,
    resolveWindow,
    linesForSession,
    learnWindowCeiling,
    learnedCeilingOf,
    measure,
    checkPrefixShare,
    epochOf,
    bumpEpoch,
    partBaseOf,
    setPartBase,
    lowerPartBase,
    cliCompactionsOf,
    setCliCompactions,
    groupMetaOf,
    setGroupMeta,
    forget,
    prune,
    clearWindowCache,
  }
}
