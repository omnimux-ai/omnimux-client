/**
 * Per-session context window resolution, token budget lines, capability profiling,
 * and serialized `state.contextParts` metadata persistence for OmniMux Bots.
 */
import { linesFor } from '../vendor/steward.js'

const LARGE_PREFIX_SHARE = 0.4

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
  const prefixAlertsSent = new Set()
  const stagedPatches = new Map()
  let stagedPruneSet = null
  let flushScheduled = false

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
    const headerCfg = (target.session ?? target)?.requestHeader?.()?.config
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

  async function resolveWindow(target, { route: explicitRoute, info: explicitInfo, cacheMs = 0 } = {}) {
    const sid = extractSessionId(target)
    const activeRoute = await resolveRouteFor(target, explicitRoute)
    if (!activeRoute?.provider || !activeRoute?.model) return undefined

    if (isLocalProvider(activeRoute.provider)) {
      const cliSnapshot = sid ? localAgentContext?.(sid) : undefined
      const reportedSize = Number.isFinite(cliSnapshot?.size) && cliSnapshot.size > 0 ? cliSnapshot.size : undefined
      if (reportedSize !== undefined) {
        return { window: reportedSize, reserve: 0, source: 'cli-reported', reported: true, localContext: cliSnapshot }
      }
      const modelMeta = explicitInfo ?? await fetchModelInfo(activeRoute.provider, activeRoute.model, cacheMs)
      const declaredCtx = modelMeta?.context?.contextWindow
      const hasDeclared = Number.isInteger(declaredCtx) && declaredCtx > 0
      return {
        window: hasDeclared ? declaredCtx : undefined,
        reserve: 0,
        source: hasDeclared ? 'model-declared' : 'default',
        reported: false,
        localContext: cliSnapshot,
      }
    }

    const modelMeta = explicitInfo ?? await fetchModelInfo(activeRoute.provider, activeRoute.model, cacheMs)
    const declaredCtx = modelMeta?.context?.contextWindow
    const hasDeclared = Number.isInteger(declaredCtx) && declaredCtx > 0
    const rawMax = activeRoute.maxTokens ?? modelMeta?.defaultMaxTokens
    return {
      window: hasDeclared ? declaredCtx : undefined,
      reserve: Number.isInteger(rawMax) && rawMax > 0 ? rawMax : 0,
      source: hasDeclared ? 'model-declared' : 'default',
      reported: false,
    }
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
    cachedModelInfo.clear()
  }

  return {
    capabilitiesFor,
    capabilitiesForKind,
    isLocal,
    resolveWindow,
    linesForSession,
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
