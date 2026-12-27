import { REPLY_KIND, buildCheckpointPack } from '../vendor/context-pack.js'
import {
  CHECKPOINT_PROMPT,
  STEWARD_SYSTEM,
  checkpointCount,
  checkpointTail,
  checkpointTailNote,
  checkpointText,
  parseDecision,
  selectRetainedRange,
  stewardRequest,
} from '../vendor/steward.js'
import { requestWindowRoute, splitRef } from './context-runtime.js'
import { BOTS_SOURCE_KIND, textOf } from './delivery.js'
import {
  SCAN_PAGES_LIMIT,
  TRAIL_TIMEOUT_MS,
  buildTrimmedExcerptMessages,
  clipWithReason,
  estimateTokensSimple,
  isOverflowFailure,
  serializeMessagesForAux,
  wakesModel,
} from './parts-helpers.js'

const COMPACTION_MARK = Symbol.for('omnimux-bots/compaction')
const SUMMARY_PARTIAL_FLOOR = 80
const NO_SUMMARY_NOTICE = '(No summary was written: no model was free to write it, so the messages the earlier part sent you are carried over word for word below. Read it from them, and omnimux_bot_read_own_chat finds the rest.)'
const CHECKPOINT_SHORTER_PROMPT = 'Your last summary was cut off or empty. Write a concise plain-text checkpoint summary covering Goals, Progress, Decisions, and Next step.'

export function createPartsCompaction({
  rt,
  ctx,
  config,
  contextRuntime,
  clock,
  RECENT_TOKENS_CAP,
  RECENT_LINE_CAP,
  TRAIL_TOKENS_CAP,
  NOTE_RETRY_TOKENS,
  NOTE_TIMEOUT_MS,
  STEWARD_TOKENS_CAP,
  STEWARD_TIMEOUT_MS,
  STEWARD_LINES_CAP,
  measureSessionTokens,
  tokensOf,
  isLocalSession,
  workingSizeOf,
  locateSessionOwner,
  partsOf,
  partsOfThread,
  partLines,
  recentToolActivity,
}) {
  const wrappedEngines = new Set()
  const activeCondensing = new Set()
  const activeSwitchRanges = new Map()
  const unmeasuredCondensed = new Set()
  const midTurnCondensedSet = new Set()
  const idleCompactions = new Map()

  function registerIdleCompaction(sessionId, ac) {
    let set = idleCompactions.get(sessionId)
    if (set === undefined) {
      set = new Set()
      idleCompactions.set(sessionId, set)
    }
    set.add(ac)
    return () => {
      const cur = idleCompactions.get(sessionId)
      if (cur === undefined) return
      cur.delete(ac)
      if (cur.size === 0) idleCompactions.delete(sessionId)
    }
  }

  function cancelIdleCompaction(sessionId) {
    const set = idleCompactions.get(sessionId)
    if (set === undefined) return false
    idleCompactions.delete(sessionId)
    for (const ac of set) ac.abort(new Error('idle compaction cancelled by incoming input'))
    return set.size > 0
  }

  const rejectCompaction = () => Promise.reject(new Error('A Bot conversation makes room on its own, and omnimux_bot_read_own_chat searches all of it.'))

function isBotSessionObj(target) {
  const sid = target?.session?.id
  return sid !== undefined && (rt.selfOf?.(sid) !== undefined || rt.roomOf?.(sid) !== undefined)
}

const shouldInterceptCompaction = target => isBotSessionObj(target) && !activeCondensing.has(target.session.id)

async function condenseRange(target, taskFn, { forSwitch = false, range } = {}) {
  const sid = target.session.id
  activeCondensing.add(sid)
  if (forSwitch) activeSwitchRanges.set(sid, range)
  try {
    const outcome = await taskFn()
    if (outcome !== null && outcome !== undefined) {
      contextRuntime.bumpEpoch(sid, forSwitch ? 'model-switch-compact' : 'compact-range')
      rt.renewMemory?.(sid)
    }
    return outcome
  } finally {
    activeCondensing.delete(sid)
    if (forSwitch) activeSwitchRanges.delete(sid)
  }
}

function findCompactionEngine(agent) {
  return [ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'), ctx.get?.('compaction')]
    .find(eng => typeof eng?.[COMPACTION_MARK]?.summarize === 'function')
}

function wrapEngine(engine) {
  if (!engine || engine[COMPACTION_MARK] !== undefined || typeof engine.compactIfNeeded !== 'function') return
  const saved = engine[COMPACTION_MARK] = {
    compactIfNeeded: engine.compactIfNeeded,
    compactNow: engine.compactNow,
    compactRegion: engine.compactRegion,
    ...(typeof engine.compactPressure === 'function' ? { compactPressure: engine.compactPressure } : {}),
    ...(typeof engine.summarize === 'function' ? { summarize: engine.summarize } : {}),
  }

  engine.compactIfNeeded = function compactIfNeededGuarded(target, trigger, signal) {
    if (shouldInterceptCompaction(target)) return Promise.resolve(null)
    return saved.compactIfNeeded.call(this, target, trigger, signal)
  }
  engine.compactNow = function compactNowGuarded(target, signal, commandId) {
    if (shouldInterceptCompaction(target)) return rejectCompaction()
    return saved.compactNow.call(this, target, signal, commandId)
  }
  if (saved.compactPressure) {
    engine.compactPressure = function compactPressureGuarded(target, header, signal, requireBelow) {
      if (shouldInterceptCompaction(target) && (isLocalSession(target.session) || rt.isLocalAgentRoute?.(header?.config?.provider ?? '') === true)) {
        return Promise.resolve(null)
      }
      return saved.compactPressure.call(this, target, header, signal, requireBelow)
    }
  }
  if (typeof saved.compactRegion === 'function') {
    engine.compactRegion = function compactRegionGuarded(start, end, target, signal) {
      if (!shouldInterceptCompaction(target)) return saved.compactRegion.call(this, start, end, target, signal)
      if (isLocalSession(target.session)) return Promise.resolve(null)
      if (!saved.summarize) return rejectCompaction()
      return condenseRange(target, () => saved.compactRegion.call(this, start, end, target, signal), {
        forSwitch: true,
        range: { start, end },
      })
    }
  }
  if (saved.summarize) {
    engine.summarize = function summarizeGuarded(input, agent, signal) {
      if (isBotSessionObj(agent)) return writeCheckpoint(input, agent, signal)
      return saved.summarize.call(this, input, agent, signal)
    }
  }
  wrappedEngines.add(engine)
}

function adoptCompaction(agent) {
  wrapEngine(ctx.get?.('agentPresets')?.serviceFor?.(agent, 'compaction'))
  wrapEngine(ctx.get?.('compaction'))
}

async function resolveAuxPlan(route) {
  const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
  const info = await bridge?.resolveModelInfo?.(route.provider, route.model).catch(() => undefined)
  const efforts = info?.reasoning?.efforts ?? []
  const effort = efforts.some(e => e.id === 'off') ? 'off' : efforts.at(0)?.id
  return {
    effort,
    limit: info?.defaultMaxTokens ?? NOTE_RETRY_TOKENS,
    window: info?.context?.contextWindow,
  }
}

async function invokeBridgeAux(route, { system, messages, maxTokens, effort, sessionId, purpose, signal }) {
  const bridge = rt.llmBridge?.() ?? ctx.get?.('omnimuxBotLlmBridge')
  if (!bridge || typeof bridge.completeAuxiliary !== 'function') {
    throw new Error('LLM bridge is unavailable.')
  }
  const res = await bridge.completeAuxiliary({
    provider: route.provider,
    model: route.model,
    ...(system ? { system } : {}),
    messages,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(effort !== undefined ? { reasoningEffort: effort } : {}),
    sessionId,
    purpose,
    signal,
    backoff: config.llmRetryBackoff,
  })
  const text = String(res?.text ?? '').trim()
  return {
    text,
    rawOutput: Array.isArray(res?.blocks) ? res.blocks : [{ type: 'text', text }],
    finish: res?.finish?.kind ?? 'stop',
    usage: res?.usage,
  }
}

async function summaryThrough(session, route, { head, tail, prompt, maxTokens, signal }) {
  const isSwitch = activeSwitchRanges.has(session.id)
  const candidates = [{ ...route }]
  if (isSwitch) {
    const botId = rt.selfOf?.(session.id)
    const bot = botId !== undefined ? rt.botOf?.(botId) : undefined
    const ref = bot ? await Promise.resolve(rt.desiredModel?.(bot)).catch(() => undefined) : undefined
    const parsed = splitRef(ref)
    if (parsed && candidates.every(c => c.provider !== parsed.provider || c.model !== parsed.model)) {
      candidates.push({ ...parsed })
    }
  }

  async function runAttempt(targetRoute, { routeMax, shorter = false, trimmed = false, trackMax } = {}) {
    const plan = await resolveAuxPlan(targetRoute)
    const instruction = `${shorter ? `${prompt}\n\n${CHECKPOINT_SHORTER_PROMPT}` : prompt}\n\nOutput only the summary as plain text, without calling any tools.`
    const history = [...head, ...tail]
    const messages = trimmed
      ? buildTrimmedExcerptMessages(history, instruction)
      : [...serializeMessagesForAux(history), { role: 'user', content: [{ type: 'text', text: instruction }] }]
    const windowQuarter = Number.isInteger(plan.window) && plan.window > 0 ? Math.max(512, Math.floor(plan.window * 0.25)) : NOTE_RETRY_TOKENS
    const effectiveMaxTokens = shorter ? Math.min(NOTE_RETRY_TOKENS, plan.limit, windowQuarter) : (routeMax ?? plan.limit)
    if (trackMax) trackMax.value = Number.isInteger(effectiveMaxTokens) && effectiveMaxTokens > 0 ? effectiveMaxTokens : undefined
    const res = await invokeBridgeAux(targetRoute, {
      system: 'You are writing a concise internal checkpoint summary for this conversation.',
      messages,
      maxTokens: effectiveMaxTokens,
      effort: shorter ? plan.effort : undefined,
      sessionId: session.id,
      purpose: 'compaction',
      signal,
    })
    return { summary: res.text, rawOutput: res.rawOutput, finish: res.finish, usage: res.usage }
  }

  async function learnOverflowForAttempt(targetRoute, err, sentMaxTokens, { learnCurrentLines = true } = {}) {
    if (!targetRoute?.provider || !targetRoute?.model || !isOverflowFailure(err)) return
    const learnRoute = sentMaxTokens !== undefined && sentMaxTokens !== targetRoute.maxTokens
      ? { ...targetRoute, maxTokens: sentMaxTokens }
      : targetRoute
    const currentLines = learnCurrentLines
      ? await contextRuntime.linesForSession?.(session, {
          route: learnRoute,
          checkRatio: config.checkRatio,
          checkTokens: config.checkTokens,
        }).catch(() => undefined)
      : undefined
    contextRuntime.learnWindowCeiling?.(learnRoute, {
      error: err,
      code: err?.code ?? err?.failure?.code,
      status: err?.status ?? err?.statusCode ?? err?.failure?.status ?? err?.failure?.statusCode,
      message: err?.message ?? err?.failure?.message,
      lastInputTokens: tokensOf(session),
      currentHard: currentLines?.hard,
      currentWindowSource: currentLines?.source,
    })
  }

  let lastErr
  for (let idx = 0; idx < candidates.length; idx += 1) {
    const candidate = candidates[idx]
    const routeMax = idx === 0 ? maxTokens : undefined
    const sentMax = { value: undefined }
    let bestPartial
    const trackPartial = (res) => {
      if (res?.finish === 'max-tokens' && res.summary.length >= SUMMARY_PARTIAL_FLOOR) {
        if (!bestPartial || res.summary.length > bestPartial.summary.length) bestPartial = res
      }
    }
    try {
      let res = await runAttempt(candidate, { routeMax, trackMax: sentMax })
      if (res.finish === 'max-tokens' || res.summary === '') {
        trackPartial(res)
        res = await runAttempt(candidate, { routeMax, shorter: true, trackMax: sentMax })
        trackPartial(res)
      }
      if (res.finish !== 'max-tokens' && res.summary !== '') {
        return { ...res, provider: candidate.provider, model: candidate.model }
      }
      if (bestPartial) {
        return { ...bestPartial, provider: candidate.provider, model: candidate.model }
      }
      throw new Error(res.finish === 'max-tokens' ? 'the checkpoint was cut off at the output limit' : 'the checkpoint was empty')
    } catch (err) {
      let finalErr = err
      if (!signal?.aborted && isOverflowFailure(finalErr)) {
        await learnOverflowForAttempt(candidate, finalErr, sentMax.value, { learnCurrentLines: true })
        try {
          const res = await runAttempt(candidate, { routeMax, shorter: true, trimmed: true, trackMax: sentMax })
          trackPartial(res)
          if (res.finish !== 'max-tokens' && res.summary !== '') {
            return { ...res, provider: candidate.provider, model: candidate.model }
          }
        } catch (retryErr) {
          finalErr = retryErr
          if (!signal?.aborted && isOverflowFailure(finalErr)) {
            await learnOverflowForAttempt(candidate, finalErr, sentMax.value, { learnCurrentLines: false })
          }
        }
      }
      if (!signal?.aborted && bestPartial) {
        return { ...bestPartial, provider: candidate.provider, model: candidate.model }
      }
      if (!isSwitch || signal?.aborted) throw finalErr
      lastErr = finalErr
    }
  }
  rt.warn('omnimux-bots: checkpoint for %s carries no summary; switch continues without one: %s', session.id, lastErr?.message ?? lastErr)
  return undefined
}

async function resolveLinesForSession(session, cfg = requestWindowRoute(session)) {
  if (!cfg?.provider || !cfg?.model) return undefined
  return contextRuntime.linesForSession(session, {
    route: cfg,
    checkRatio: config.checkRatio,
    checkTokens: config.checkTokens,
  })
}

async function packCheckpointContext(sessionId, { budget, group, number, includeRecent = false, tailText = '' }) {
  let anyKept = false
  const scanState = { continue: () => !anyKept }
  const packed = await buildCheckpointPack({
    lines: partLines(sessionId, AbortSignal.timeout(TRAIL_TIMEOUT_MS), { group, pages: SCAN_PAGES_LIMIT, read: scanState }),
    budget,
    recentLineMax: RECENT_LINE_CAP,
    toolMaxTokens: TRAIL_TOKENS_CAP,
    group,
    number,
    includeRecent,
    tailText,
    clock,
    clip: clipWithReason,
    estimateTokens: estimateTokensSimple,
    read: scanState,
    onKept: () => { anyKept = true },
  })
  const tools = includeRecent ? await recentToolActivity(sessionId, { maxTokens: packed.toolBudget }) : []
  return { recent: packed.recent, tools, kept: packed.kept, more: packed.more }
}

async function writeCheckpoint(input, agent, signal) {
  const session = agent.session
  const route = session?.requestHeader?.()?.config
  if (!route?.provider || !route?.model) throw new Error('the Session has not called a model yet')

  const head = input.messages ?? []
  const isSwitch = activeSwitchRanges.has(session.id)
  const range = activeSwitchRanges.get(session.id)
  const nodes = range ? measureSessionTokens(session)?.nodes : undefined
  const sIdx = nodes?.findIndex(n => n.seq === range.start) ?? -1
  const eIdx = nodes?.findIndex(n => n.seq === range.end) ?? -1
  const rangeTokens = (sIdx >= 0 && eIdx >= sIdx)
    ? nodes.slice(sIdx, eIdx + 1).reduce((sum, n) => sum + n.tokens, 0)
    : undefined

  const tail = checkpointTail(head, session.deriveMessages?.() ?? [])
  const prompt = tail.length === 0 ? CHECKPOINT_PROMPT : `${CHECKPOINT_PROMPT}\n\n${checkpointTailNote(tail)}`
  const written = await summaryThrough(session, route, { input, head, tail, prompt, maxTokens: route.maxTokens, signal })

  const owner = locateSessionOwner(session.id)
  const lines = await resolveLinesForSession(session).catch(() => undefined)
  const partNumber = !owner ? 1 : (owner.roomId === undefined ? partsOfThread(owner.botId, session.id).length : partsOf(undefined, owner.roomId).length)
  const tailText = (tail.length === 1 && tail[0]?.role === 'assistant') ? textOf(tail[0].content).trim() : ''

  const packed = await packCheckpointContext(session.id, {
    budget: Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4)),
    group: owner?.roomId !== undefined,
    number: partNumber,
    includeRecent: !isSwitch && tail.length <= 1,
    tailText,
  })

  const nextNumber = checkpointCount(head) + 1
  let summaryBody = written?.summary ?? NO_SUMMARY_NOTICE
  let moreFlag = packed.more
  const renderCk = (s, k, m, r = [], t = []) => checkpointText({
    number: nextNumber,
    summary: s,
    kept: k,
    more: m,
    recent: r,
    tools: t,
  })
  let text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)

  const meter = ctx.get?.('tokenMeter')
  if (typeof meter?.estimateMessage === 'function') {
    const replaced = rangeTokens ?? head.filter(m => m.role !== 'system').reduce((acc, m) => acc + meter.estimateMessage(m), 0)
    const budget = Math.floor(replaced * 0.95) - 112
    const tokenCost = val => meter.estimateMessage({ role: 'user', content: [{ type: 'text', text: val }] })

    while (packed.kept.length > 0 && tokenCost(text) > budget) {
      packed.kept.shift()
      moreFlag = true
      text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
    }
    while (packed.tools.length > 0 && tokenCost(text) > budget) {
      packed.tools.shift()
      text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
    }
    while (packed.recent.length > 0 && tokenCost(text) > budget) {
      packed.recent.shift()
      moreFlag = true
      text = renderCk(summaryBody, packed.kept, moreFlag, packed.recent, packed.tools)
    }
    if (isSwitch) {
      while (summaryBody.length > 0 && tokenCost(text) > budget) {
        summaryBody = summaryBody.slice(0, Math.floor(summaryBody.length * 0.75)).trimEnd()
        text = renderCk(summaryBody, [], true)
      }
      if (tokenCost(text) > budget) {
        const minimal = 'Earlier context: omnimux_bot_read_own_chat.'
        const tagged = `[Checkpoint ${nextNumber}] ${minimal}`
        text = tokenCost(tagged) <= budget ? tagged : minimal
      }
    }
  }

  return {
    summary: [{ type: 'text', text }],
    rawOutput: written?.rawOutput ?? [{ type: 'text', text: NO_SUMMARY_NOTICE }],
    llmStreamCall: written !== undefined,
    provider: written?.provider ?? route.provider,
    model: written?.model ?? route.model,
    ...(route.maxTokens !== undefined ? { maxTokens: route.maxTokens } : {}),
    ...(written?.usage !== undefined ? { usage: written.usage } : {}),
  }
}

function stewardAllowsCrossProvider(rt, ctx, agent, sources) {
  const archivedPrivate = Array.isArray(rt.state?.privateArchives) ? rt.state.privateArchives : []
  const isArchivedPrivateId = id => archivedPrivate.some(entry => entry?.id === id)
  const isArchivedPrivateSession = sid => archivedPrivate.some(entry => (
    entry?.id === sid || (Array.isArray(entry?.sessionIds) && entry.sessionIds.includes(sid))
  ))
  const isProvenNonPrivateBotId = (id) => {
    if (typeof id !== 'string' || id === '') return false
    if (isArchivedPrivateId(id)) return false
    const bot = rt.botOf?.(id)
    if (bot === undefined) return false
    return bot.private !== true && rt.isPrivate?.(id) !== true
  }
  // A regular foreground session can retain an approved private delegation after its work has ended.
  if (sources.length) {
    const owner = locateSessionOwner(agent.id)
    if (!owner?.botId) return false
    try {
      const db = rt.existingCoordDb?.() ?? rt.coordDb
      if (!db || db.isClosed?.()) return false
      const checked = new Map()
      const publicWork = id => {
        if (typeof id !== 'string' || !id) return undefined
        if (!checked.has(id)) checked.set(id, db.getWork(id))
        const work = checked.get(id)
        return work?.privacyScoped === false && (work.visibility === 'direct' || work.visibility === 'room')
          && isProvenNonPrivateBotId(work.botId) ? work : undefined
      }
      for (const source of sources) {
        if (source?.kind !== BOTS_SOURCE_KIND) return false
        // Notes and answers only identify the receiving work. Room transcripts and batches
        // can combine messages from several origins without recording each sending work.
        if (!['request', 'task', 'reply', 'ask_back'].includes(source.role)) return false
        if (source.coordDeliveredSeqs !== undefined
          && (!Array.isArray(source.coordDeliveredSeqs) || source.coordDeliveredSeqs.length !== 1)) return false
        const work = publicWork(source.coordWorkId)
        if (!work || work.sessionId !== agent.id || work.botId !== owner.botId
          || (work.roomId ?? undefined) !== owner.roomId) return false
        if (source.senderSessionId !== undefined && !isProvenNonPrivateBotId(source.senderSessionId)) return false
        if (source.role === 'reply' || source.role === 'ask_back') {
          const child = publicWork(source.role === 'reply' ? source.replyTo : source.askWork)
          if (child?.parentWorkId !== work.workId) return false
        }
      }
    } catch (error) {
      rt.warn?.('omnimux-bots: could not verify delegation history for auxiliary model selection', error)
      return false
    }
  }
  const isProvenNonPrivateRoom = (roomId) => {
    if (typeof roomId !== 'string' || roomId === '') return false
    const room = rt.roomOf?.(roomId)
    if (room === undefined) return false
    if (!Array.isArray(room.members) || room.members.length === 0) return false
    if (!room.members.every(isProvenNonPrivateBotId)) return false
    const isPrivateOrArchivedId = id => (
      isArchivedPrivateId(id) || rt.isPrivate?.(id) === true || rt.botOf?.(id)?.private === true
    )
    if (Object.keys(room.sessions ?? {}).some(isPrivateOrArchivedId)) return false
    if (Object.keys(room.segments ?? {}).some(isPrivateOrArchivedId)) return false
    if (Array.isArray(room.log) && room.log.some(line => isPrivateOrArchivedId(line?.botId))) return false
    return true
  }
  const seen = new Set()
  let cur = agent?.id
  while (typeof cur === 'string' && cur !== '' && !seen.has(cur) && seen.size < 16) {
    seen.add(cur)
    if (isArchivedPrivateSession(cur)) return false
    const ownerInfo = locateSessionOwner(cur)
    const botId = rt.selfOf?.(cur) ?? rt.taskOwners?.get?.(cur)?.botId ?? rt.pastOwners?.get?.(cur)?.botId ?? ownerInfo?.botId
    const roomId = rt.groupOwners?.get?.(cur)?.roomId
      ?? rt.taskOwners?.get?.(cur)?.roomId
      ?? rt.pastOwners?.get?.(cur)?.roomId
      ?? (rt.roomOf?.(cur) !== undefined ? cur : undefined)
      ?? ownerInfo?.roomId
    if (botId !== undefined) {
      if (!isProvenNonPrivateBotId(botId)) return false
      if (roomId !== undefined && !isProvenNonPrivateRoom(roomId)) return false
      return true
    }
    if (roomId !== undefined) {
      return isProvenNonPrivateRoom(roomId)
    }
    const nextParent = cur === agent?.id
      ? agent?.session?.header?.parentSession
      : ctx?.sessions?.get?.(cur)?.header?.parentSession
    cur = typeof nextParent === 'string' && nextParent !== '' ? nextParent : undefined
  }
  return false
}

async function askSteward(agent, { midTurn = false } = {}) {
  const session = agent.session
  const isLocal = isLocalSession(session)
  const cfg = session?.requestHeader?.()?.config
  if (!cfg?.provider || !cfg?.model) return undefined
  const isGroup = locateSessionOwner(agent.id)?.roomId !== undefined
  const lines = []
  const sources = []
  const onSource = source => {
    if (source?.kind !== 'user' && source?.kind !== REPLY_KIND && source?.kind !== 'schedule') sources.push(source)
  }
  for await (const l of partLines(agent.id, AbortSignal.timeout(TRAIL_TIMEOUT_MS), { group: isGroup, pages: SCAN_PAGES_LIMIT, onSource })) {
    lines.push({
      who: l.who,
      text: (l.who === 'you' || l.who === 'user') ? l.text.replace(/^(?:You|User): /, '') : l.text,
    })
    if (lines.length >= STEWARD_LINES_CAP) break
  }
  const checkpoints = isLocal ? (rt.localAgentContext?.(agent.id)?.compactions ?? 0) : checkpointCount(session.deriveMessages?.() ?? [])
  const prompt = stewardRequest({ lines, midTurn, checkpoints, group: isGroup })

  if (isLocal && typeof rt.localAgentAsk === 'function') {
    const raw = await rt.localAgentAsk(agent.id, {
      system: STEWARD_SYSTEM,
      prompt,
      signal: AbortSignal.timeout(STEWARD_TIMEOUT_MS),
    })
    return parseDecision(raw)
  }

  const askStewardOn = async (route, timeoutMs = STEWARD_TIMEOUT_MS) => {
    const { effort, limit } = await resolveAuxPlan(route)
    const baseMsgs = [{ role: 'user', content: [{ type: 'text', text: prompt }] }]
    const messages = rt.tagUsage ? rt.tagUsage(baseMsgs, { sessionId: agent.id, kind: 'compaction' }) : baseMsgs
    const res = await invokeBridgeAux(route, {
      system: STEWARD_SYSTEM,
      messages,
      maxTokens: Math.min(STEWARD_TOKENS_CAP, limit),
      effort,
      sessionId: session.id,
      purpose: 'compaction',
      signal: AbortSignal.timeout(timeoutMs),
    })
    return parseDecision(res.text)
  }

  const auxParsed = splitRef(rt.state?.prefs?.auxiliaryModel)
  const auxAllowed = Boolean(auxParsed?.model)
    && rt.isLocalAgentRoute?.(auxParsed.provider) !== true
    && !auxParsed.provider.startsWith('local-')
    && (auxParsed.provider === cfg.provider || stewardAllowsCrossProvider(rt, ctx, agent, sources))
  if (auxAllowed && (auxParsed.provider !== cfg.provider || auxParsed.model !== cfg.model)) {
    const auxTimeoutMs = Math.min(STEWARD_TIMEOUT_MS, Math.max(5_000, Math.floor(STEWARD_TIMEOUT_MS / 2)))
    try {
      const decision = await askStewardOn(auxParsed, auxTimeoutMs)
      if (decision !== undefined) return decision
      rt.warn?.('omnimux-bots: steward on auxiliary model %s/%s returned unparseable reply, falling back to session model', auxParsed.provider, auxParsed.model)
    } catch (error) {
      rt.warn?.('omnimux-bots: steward on auxiliary model %s/%s failed, falling back to session model: %s', auxParsed.provider, auxParsed.model, error?.message ?? error)
    }
  }
  return askStewardOn(cfg)
}

function detectActiveWork(agent) {
  const sid = agent.id
  const reasons = []
  let liveActivity = false
  if ((rt.runningJobs?.(sid)?.length ?? 0) > 0) {
    reasons.push('running-jobs')
    liveActivity = true
  }
  if (rt.hasSubagents?.(sid) === true) {
    reasons.push('running-subagents')
    liveActivity = true
  }
  if (rt.state.questions?.[sid] !== undefined) reasons.push('pending-question')
  if (rt.state.views?.[sid] !== undefined) reasons.push('pending-view')
  const owner = locateSessionOwner(sid)
  const room = owner?.roomId ? rt.roomOf?.(owner.roomId) : undefined
  if (room?.goal?.status === 'active' || room?.goal?.status === 'drafting') reasons.push('active-goal')
  return { reasons, liveActivity }
}

async function decide(agent, { midTurn = false } = {}) {
  if (!isLocalSession(agent.session) && !findCompactionEngine(agent)) return 'switch'
  const work = detectActiveWork(agent)
  if (work.reasons.length > 0) {
    ctx.logger?.info?.('omnimux-bots: steward short-circuited to compact for %s (%s)', agent.id, work.reasons.join(', '))
    return 'compact'
  }
  const fallback = midTurn ? 'compact' : 'switch'
  try {
    const choice = await askSteward(agent, { midTurn })
    if (choice !== undefined) return choice
    rt.warn('omnimux-bots: context steward gave no usable answer for %s; defaulting to %s', agent.id, fallback)
  } catch (err) {
    rt.warn('omnimux-bots: context steward failed for %s; defaulting to %s: %s', agent.id, fallback, err)
  }
  return fallback
}

function findProtectedCutoff(session) {
  if (typeof session?.eventAt === 'function' && Number.isInteger(session.seq) && session.seq > 0) {
    for (let s = session.seq - 1; s >= 0; s -= 1) {
      if (session.eventAt(s)?.type === 'turn/start') return s
    }
  }
  const nodes = session?.surface?.nodes
  if (!Array.isArray(nodes) || typeof session?.eventAt !== 'function') return undefined
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ev = session.eventAt(nodes[i])
    if (ev?.type === 'user/message' && wakesModel(ev.data?.source)) return nodes[i]
  }
  return undefined
}

function scanPrunableToolNodes(session, pruner, seqCeiling) {
  const surfaceNodes = session?.surface?.nodes
  if (!Array.isArray(surfaceNodes) || typeof pruner?.pruneContent !== 'function' || typeof session?.eventAt !== 'function') {
    return undefined
  }
  const tokenMeter = ctx.get?.('tokenMeter')
  const hits = []
  for (const nodeSeq of surfaceNodes) {
    if (seqCeiling !== undefined && nodeSeq >= seqCeiling) continue
    const ev = session.eventAt(nodeSeq)
    if (ev?.type !== 'tool/result') continue
    const origMsg = typeof session.deriveEventMessage === 'function' ? session.deriveEventMessage(ev) : ev.data?.message
    if (!Array.isArray(origMsg?.content)) continue
    const nextContent = pruner.pruneContent(origMsg.content)
    if (nextContent === null) continue
    const prevTokens = tokenMeter?.estimateMessage?.(origMsg) ?? estimateTokensSimple(textOf(origMsg.content))
    const nextTokens = tokenMeter?.estimateMessage?.({ ...origMsg, content: nextContent }) ?? estimateTokensSimple(textOf(nextContent))
    hits.push({
      seq: nodeSeq,
      ev,
      origMsg,
      nextContent,
      prevTokens,
      savedTokens: Math.max(0, prevTokens - nextTokens),
    })
  }
  return hits
}

function countPrunableToolResults(session, pruner, beforeSeq) {
  const hits = scanPrunableToolNodes(session, pruner, beforeSeq)
  if (!hits) return undefined
  let count = 0
  let saved = 0
  for (const h of hits) {
    count += 1
    saved += h.savedTokens
  }
  return { count, saved }
}

function applyOlderToolPruning(session, pruner, beforeSeq) {
  const hits = scanPrunableToolNodes(session, pruner, beforeSeq) ?? []
  const replacements = []
  for (const h of hits) {
    const frozenMsg = Object.freeze({
      ...h.origMsg,
      content: Object.freeze(h.nextContent.map(blk => Object.freeze({ ...blk }))),
    })
    session.append('compaction/prune', {
      shadowedRange: { start: h.seq, end: h.seq },
      shadowedSeqs: [h.seq],
      shadowedTokenCount: h.prevTokens,
    })
    const appended = session.append('tool/result', { ...h.ev.data, message: frozenMsg }, {
      surfaceOp: { op: 'replace', startSeq: h.seq, endSeq: h.seq },
      sourceEventSeqs: [h.seq],
    })
    replacements.push({ originalSeq: h.seq, replacementSeq: appended.seq })
  }
  return replacements
}

async function pruneToolResults(agent, { inTurn = false, target } = {}) {
  if (isLocalSession(agent.session)) return { pruned: 0 }
  if (!inTurn && agent?.status !== 'idle') return { busy: true, pruned: 0 }
  const pruner = ctx.get?.('agentPresets')?.serviceFor?.(agent, 'toolResultPruner') ?? ctx.get?.('toolResultPruner')
  if (typeof pruner?.pruneSession !== 'function') return { pruned: 0 }

  const runPrune = async () => {
    if (!inTurn) {
      let openTurn = false
      try {
        const b = ctx.get?.('agents')?.turnBoundaryOf?.(agent.session)
        openTurn = b?.openTurnStartSeq !== null && b?.openTurnStartSeq !== undefined
      } catch {}
      if (!openTurn) return { pruned: 0, deferred: true }
    }
    const before = tokensOf(agent.session)
    let totalPruned = 0
    if (inTurn && typeof pruner.pruneContent === 'function' && typeof agent.session?.append === 'function') {
      const cutoff = findProtectedCutoff(agent.session)
      if (cutoff !== undefined) {
        const dryAll = countPrunableToolResults(agent.session, pruner)
        const dryOld = countPrunableToolResults(agent.session, pruner, cutoff)
        if (dryAll && dryOld && dryAll.count > dryOld.count && dryOld.count > 0) {
          totalPruned += applyOlderToolPruning(agent.session, pruner, cutoff).length
          if (totalPruned > 0) {
            await ctx.sessions?.flush?.(agent.session)
            const afterOld = tokensOf(agent.session)
            if (target === undefined || (afterOld !== undefined && afterOld < target)) {
              return { pruned: totalPruned, before, after: afterOld }
            }
          }
        }
      }
    }
    const res = pruner.pruneSession(agent.session)
    totalPruned += res?.pruned?.length ?? 0
    if (totalPruned === 0) return { pruned: 0, before, after: before }
    await ctx.sessions?.flush?.(agent.session)
    return { pruned: totalPruned, before, after: tokensOf(agent.session) }
  }

  try {
    if (inTurn || typeof agent.runMaintenance !== 'function') return await runPrune()
    return await agent.runMaintenance(sig => (sig?.aborted ? { busy: true, pruned: 0 } : runPrune()))
  } catch (err) {
    if (!inTurn && (err?.code === 'busy' || err?.code === 'cancelled')) return { busy: true, pruned: 0 }
    rt.warn('omnimux-bots: pruning tool results for %s failed: %s', agent.id, err)
    return { pruned: 0 }
  }
}

async function condense(agent, lines, { inTurn = false, signal, outcome } = {}) {
  const idleController = !inTurn ? new AbortController() : undefined
  const releaseIdle = idleController !== undefined ? registerIdleCompaction(agent.id, idleController) : undefined
  const effectiveIdleSignal = idleController !== undefined
    ? AbortSignal.any(signal ? [idleController.signal, signal, AbortSignal.timeout(NOTE_TIMEOUT_MS)] : [idleController.signal, AbortSignal.timeout(NOTE_TIMEOUT_MS)])
    : undefined

  if (isLocalSession(agent.session) && typeof rt.localAgentCompact === 'function') {
    const before = workingSizeOf(agent.session)
    const prevEpoch = contextRuntime.epochOf(agent.id)
    try {
      const compactSig = effectiveIdleSignal ?? signal ?? AbortSignal.timeout(NOTE_TIMEOUT_MS)
      const res = typeof agent.runMaintenance === 'function'
        ? await agent.runMaintenance(held => rt.localAgentCompact(agent.id, AbortSignal.any([held, compactSig])))
        : await rt.localAgentCompact(agent.id, compactSig)
      if (res === 'unsupported') {
        contextRuntime.setPartBase(agent.id, before ?? 0)
        return undefined
      }
    } catch (err) {
      if (idleController?.signal.aborted || ['LOCAL_AGENT_BUSY', 'busy', 'cancelled'].includes(err?.code)) return undefined
      return false
    } finally {
      releaseIdle?.()
      contextRuntime.setCliCompactions(agent.id, rt.localAgentContext?.(agent.id)?.compactions ?? 0)
    }
    if (contextRuntime.epochOf(agent.id) === prevEpoch) contextRuntime.bumpEpoch(agent.id, 'cli-compact')
    rt.renewMemory?.(agent.id)
    const after = workingSizeOf(agent.session)
    contextRuntime.setPartBase(agent.id, after ?? 0)
    if (after === undefined) unmeasuredCondensed.add(agent.id)
    return after === undefined || after < lines.check
  }

  const engine = findCompactionEngine(agent)
  if (!engine) {
    releaseIdle?.()
    return false
  }
  const before = tokensOf(agent.session)
  const sid = agent.session.id
  const target = inTurn ? lines.hard : lines.check
  activeCondensing.add(sid)
  try {
    let condensed = null
    if (!inTurn) {
      condensed = await engine.compactNow(agent, effectiveIdleSignal)
    } else {
      const keepTokens = Math.min(Math.floor(lines.usable * 0.16), Math.floor(lines.check * 0.35))
      const span = typeof engine.compactRegion === 'function'
        ? selectRetainedRange(agent.session, measureSessionTokens(agent.session), keepTokens)
        : null
      if (!span) {
        condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal)
      } else {
        let didFallback = false
        try {
          condensed = await engine.compactRegion(span.start, span.end, agent, signal)
        } catch (regionFailure) {
          if (signal?.aborted) throw regionFailure
          didFallback = true
          condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal)
        }
        const postRegion = tokensOf(agent.session)
        if (!didFallback && condensed !== null && postRegion !== undefined && postRegion >= target) {
          await pruneToolResults(agent, { inTurn: true })
          const postPrune = tokensOf(agent.session)
          if (postPrune === undefined || postPrune >= target) {
            condensed = await engine.compactIfNeeded(agent, 'context-overflow', signal).catch(() => condensed) ?? condensed
          }
        }
      }
    }
    if (condensed === null) return false
  } catch (err) {
    if (idleController?.signal.aborted || (!inTurn && (err?.code === 'busy' || err?.code === 'cancelled'))) return undefined
    if (outcome && isOverflowFailure(err)) outcome.overflow = true
    rt.warn('omnimux-bots: condensing %s failed: %s', agent.id, err)
    return false
  } finally {
    releaseIdle?.()
    activeCondensing.delete(sid)
  }
  contextRuntime.bumpEpoch(sid, 'dsh-checkpoint')
  rt.renewMemory?.(sid)
  const afterTokens = tokensOf(agent.session) ?? before
  contextRuntime.setPartBase(agent.id, afterTokens)
  if (inTurn && afterTokens < target && afterTokens >= lines.check) midTurnCondensedSet.add(agent.id)
  else midTurnCondensedSet.delete(agent.id)
  return afterTokens < target
}

function restoreCompaction() {
  for (const sid of [...idleCompactions.keys()]) cancelIdleCompaction(sid)
  for (const engine of wrappedEngines) {
    for (const [key, method] of Object.entries(engine[COMPACTION_MARK] ?? {})) {
      delete engine[key]
      if (engine[key] !== method) engine[key] = method
    }
    delete engine[COMPACTION_MARK]
  }
  wrappedEngines.clear()
}

  function clearMidTurnCondensed(sessionId) {
    midTurnCondensedSet.delete(sessionId)
  }

  function forgetCompactionSession(sessionId) {
    cancelIdleCompaction(sessionId)
    unmeasuredCondensed.delete(sessionId)
    midTurnCondensedSet.delete(sessionId)
  }

  return {
    condenseRange,
    adoptCompaction,
    resolveAuxPlan,
    invokeBridgeAux,
    summaryThrough,
    resolveLinesForSession,
    writeCheckpoint,
    askSteward,
    detectActiveWork,
    decide,
    pruneToolResults,
    condense,
    cancelIdleCompaction,
    restoreCompaction,
    clearMidTurnCondensed,
    forgetCompactionSession,
  }
}
