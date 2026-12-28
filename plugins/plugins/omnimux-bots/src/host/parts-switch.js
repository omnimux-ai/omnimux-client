import { randomUUID } from 'node:crypto'
import { pushThreadPart, successorOfMovedPart } from '../vendor/threads.js'
import { isContextOnlyMessage } from '../vendor/context-messages.js'
import { BOTS_SOURCE_KIND, HANDOFF_ACK, deliverPrompt, serviceOf, textOf } from './delivery.js'
import { BotError } from './state.js'
import {
  FOLDER_NOTE_INSTRUCTIONS,
  HANDOFF_NOTE_INSTRUCTIONS,
  HELD_RETRY_MAX_AGE_MS,
  HELD_RETRY_MAX_ATTEMPTS,
  HELD_RETRY_MS,
  TERMINAL_WORK_STATUSES,
  acceptPartialNote,
  estimateTokensSimple,
  findMissingRequiredSections,
  inspectActiveWorkSignals,
  isCleanupOnlySwitching,
  isSwitchingStalled,
  movePendingCardsOnDraft,
  normalizeNoteHeadings,
  serializeMessagesForAux,
} from './parts-helpers.js'

const NOTE_COOLDOWN_SCHEDULE = [60_000, 300_000, 900_000]
const PAUSE_RESUME_NOTE = 'OmniMux Bots paused your turn for a context check. Go on with it now from where you stopped.'
const HANDOFF_SHORTER_PROMPT = 'Your last handoff note was cut off. Write a tighter note keeping the same ## headings.'

export function createPartsSwitch({
  rt,
  ctx,
  contextRuntime,
  isReadOnly,
  RECENT_TOKENS_CAP,
  NOTE_RETRY_TOKENS,
  NOTE_TIMEOUT_MS,
  writeSegmentNote,
  measureSessionTokens,
  tokensOf,
  isLocalSession,
  workingSizeOf,
  locateSessionOwner,
  partsOf,
  partsOfThread,
  resolveRawNote,
  handoffPackage,
  handoffLines,
  resolveAuxPlan,
  invokeBridgeAux,
  resolveLinesForSession,
  detectActiveWork,
  decide,
  condense,
  clearMidTurnCondensed,
}) {
  const activeSwitches = new Map()
  const freshPartSizes = new Map()
  const noteCooldowns = new Map()
  const activeContextChecks = new Set()
  const heldFailureStats = new Map()
  let heldRetryTimer
  let heldBackInFlight = null

  const isBareHandoffAckMessage = (message) => {
    if (message?.role !== 'assistant') return false
    const content = Array.isArray(message.content) ? message.content : []
    if (content.some(block => block?.type === 'tool-call' || block?.type === 'tool_use')) return false
    return textOf(content).trim() === HANDOFF_ACK
  }

  const workAfterLastHandoff = (messages) => {
    const lastHandoffIdx = messages.findLastIndex(message => message?.source?.handoff === true)
    if (lastHandoffIdx === -1) return { lastHandoffIdx: -1, work: [] }
    const afterHandoff = messages.slice(lastHandoffIdx + 1)
    const work = afterHandoff.filter(message => message?.role !== 'system'
      && !isContextOnlyMessage(message)
      && !isBareHandoffAckMessage(message))
    return { lastHandoffIdx, work }
  }

  const isUnworkedHandoffPart = (session) => {
    let messages
    try {
      messages = session?.deriveMessages?.()
    } catch {
      return false
    }
    if (!Array.isArray(messages) || messages.length === 0) return false
    const { lastHandoffIdx, work } = workAfterLastHandoff(messages)
    if (lastHandoffIdx === -1 || work.length > 0) return false
    const source = messages[lastHandoffIdx]?.source
    return (source?.kind === BOTS_SOURCE_KIND || source?.kind === 'ds-bot')
      && source?.handoff === true
      && source?.resume !== true
  }

  const hasCommittedHandoff = (session) => {
    try {
      return (session?.deriveMessages?.() ?? []).some(message => message?.source?.handoff === true)
    } catch {
      return false
    }
  }

  const hasFreshPart = id => freshPartSizes.has(id)

  function consumeFreshPart(id, session) {
    const fresh = freshPartSizes.get(id)
    if (fresh === undefined) return false
    freshPartSizes.delete(id)
    const currentSize = workingSizeOf(session)
    // When Turn 1 bare HANDOFF_ACK already committed the handoff into session
    // and a queued message immediately started Turn 2 before idle checkContext ran,
    // `currentSize` already includes the handoff — do not double-count `+ fresh`.
    const base = hasCommittedHandoff(session)
      ? (Number.isFinite(currentSize) && currentSize > 0 ? currentSize : fresh)
      : (currentSize ?? 0) + fresh
    contextRuntime?.setPartBase?.(id, base)
    return true
  }

async function draftHandoffNote(agent, signal, { folder = false } = {}) {
  const sess = agent.session
  const activeRoute = sess?.requestHeader?.()?.config
  if (!activeRoute?.provider || !activeRoute?.model) {
    throw new Error('the Session has not called a model yet')
  }
  const baseNotePrompt = folder ? FOLDER_NOTE_INSTRUCTIONS : HANDOFF_NOTE_INSTRUCTIONS

  if (isLocalSession(sess) && typeof rt.localAgentNote === 'function') {
    const localNote = normalizeNoteHeadings(String(await rt.localAgentNote(agent.id, baseNotePrompt, signal) ?? '').trim())
    if (localNote && findMissingRequiredSections(localNote).length === 0) return { note: localNote, attempts: 1 }
    throw new Error('local agent note incomplete')
  }

  const plan = await resolveAuxPlan(activeRoute)
  const serialized = serializeMessagesForAux(sess.deriveMessages?.() ?? [])
  let shrinkTokens = false
  let reduceEffort = false
  let retryText

  for (let pass = 1; pass <= 2; pass += 1) {
    const promptText = `${retryText ?? baseNotePrompt}\n\nOutput the handoff note as plain Markdown text only, without calling any tools.`
    const tokenCap = (shrinkTokens && Number.isInteger(plan.window) && plan.window > 0)
      ? Math.min(NOTE_RETRY_TOKENS, plan.limit, Math.floor(plan.window * 0.25))
      : plan.limit
    const reply = await invokeBridgeAux(activeRoute, {
      system: 'You are writing a concise internal handoff note for this conversation.',
      messages: [...serialized, { role: 'user', content: [{ type: 'text', text: promptText }] }],
      maxTokens: tokenCap,
      effort: reduceEffort ? plan.effort : undefined,
      sessionId: sess.id,
      purpose: 'compaction',
      signal,
    })
    const note = normalizeNoteHeadings(reply.text)
    const missing = findMissingRequiredSections(note)
    if (reply.finish === 'max-tokens') {
      shrinkTokens = true
      reduceEffort = true
      retryText = HANDOFF_SHORTER_PROMPT
      if (acceptPartialNote(note, missing) && pass === 2) return { note, attempts: pass }
    } else if ((note && missing.length === 0) || (acceptPartialNote(note, missing) && pass === 2)) {
      return { note, attempts: pass }
    } else {
      retryText = missing.length > 0 ? `Include these required sections: ${missing.join(', ')}.` : HANDOFF_SHORTER_PROMPT
    }
  }
  throw new Error(`no usable note in 2 attempts on ${activeRoute.provider}/${activeRoute.model}: note incomplete or empty`)
}

function restoreParkedMessages(agent, messages) {
  if (!Array.isArray(messages) || messages.length === 0) return
  if (typeof agent.inbox?.prepend === 'function') agent.inbox.prepend(messages)
  else if (typeof agent.send === 'function') {
    for (const m of messages) agent.send(m, 'next-turn', false)
  }
}

async function commitPartSwitchState(mutator, freshId) {
  if (typeof rt.updateState === 'function') {
    return rt.updateState(mutator, { attachSessionId: freshId })
  }
  const res = await mutator(rt.state)
  if (res?.__skipSave) return res.value
  if (freshId && rt.state?.bots) {
    // Narrow unit-test mock compatibility when rt.updateState is omitted
    const botId = res?.botId
    if (botId && !res?.roomId) rt.chatOwners?.set?.(freshId, botId)
  }
  await rt.save?.()
  return res
}

async function startSwitch(agent, options = {}) {
  if (isReadOnly() || activeSwitches.has(agent.id)) return false
  const owner = locateSessionOwner(agent.id)
  if (!owner) return false
  const initialBot = owner.botId !== undefined ? rt.botOf?.(owner.botId) : undefined
  const initialRoom = owner.roomId !== undefined ? rt.roomOf?.(owner.roomId) : undefined
  if (!initialBot && !initialRoom) return false

  if (options.manual === true && !options.force) {
    const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
    const signals = inspectActiveWorkSignals({
      agent,
      baseSignals: detectActiveWork(agent),
      coordDb,
      locateSessionOwner,
    })
    if (initialRoom === undefined && signals.hasDelegatedWorkWait
      && signals.reasons.length === 1 && signals.reasons[0] === 'waiting-work') {
      throw new BotError('busy', 'Wait for the delegated work to finish before starting a new part', {
        details: { reason: 'delegated-work-wait' },
      })
    }
    if (signals.hasLiveActivity || (initialRoom !== undefined && rt.roomActive?.(initialRoom.id) === true)) {
      throw new BotError('busy', 'Wait for the current turn to finish before starting a new part')
    }
  }

  const job = {
    sessionId: agent.id,
    botId: initialBot?.id,
    roomId: initialRoom?.id,
    hard: options.hard === true,
    overflow: options.overflow === true,
    cutoff: options.cutoff === true,
    bare: options.bare === true,
    folder: options.folder === true,
    engine: options.engine === true,
    engineLabel: options.engineLabel,
    preset: options.preset === true,
    resume: options.resume === true,
    runtimeLost: options.runtimeLost === true,
    failed: options.failed,
    carry: [...(options.carry ?? [])],
  }

  const switchPromise = (async () => {
    const ac = new AbortController()
    const noteSignal = AbortSignal.any([ac.signal, AbortSignal.timeout(NOTE_TIMEOUT_MS)])
    const tokens = workingSizeOf(agent.session)
    const lines = await resolveLinesForSession(agent.session).catch(() => undefined)
    const parts = !initialBot
      ? partsOf(undefined, initialRoom.id)
      : (initialRoom ? partsOf(initialBot.id, initialRoom.id) : partsOfThread(initialBot.id, agent.id))
    const number = Math.max(parts.length, 1)
    const budget = Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4))
    const priorPart = parts.slice(0, -1).findLast(p => p?.endedAt !== undefined && !Number.isInteger(p.throughSeq)) ?? parts.at(-2)
    const priorNote = resolveRawNote(priorPart)
    const carriedMeta = priorNote ? { note: priorNote, noteFrom: priorPart.noteFrom ?? priorPart.number } : {}

    let written
    let noteError
    const needsNote = !job.preset && !job.engine && !job.overflow && !job.cutoff && !job.runtimeLost && job.failed === undefined && !job.bare && initialBot !== undefined
    if (needsNote) {
      try {
        written = await draftHandoffNote(agent, noteSignal, { folder: job.folder })
      } catch (err) {
        noteError = err
      }
    }
    if (!written && !job.hard && !job.engine && !job.runtimeLost && !job.bare && noteError !== undefined) {
      const count = (noteCooldowns.get(agent.id)?.count ?? 0) + 1
      const cooldown = NOTE_COOLDOWN_SCHEDULE[Math.min(count, NOTE_COOLDOWN_SCHEDULE.length) - 1]
      noteCooldowns.set(agent.id, { count, until: Date.now() + cooldown })
      if (job.carry.length > 0) {
        restoreParkedMessages(agent, job.carry.splice(0))
        if (job.resume && typeof serviceOf(ctx, 'sessions')?.flush === 'function') {
          await deliverPrompt(ctx, {
            sessionId: agent.id,
            requestId: `pause-note:${randomUUID()}`,
            text: PAUSE_RESUME_NOTE,
            mode: 'queue',
            source: { kind: BOTS_SOURCE_KIND, role: 'pause-note' },
          }).catch(() => {})
        }
      }
      return false
    }

    const fallback = written ? undefined
      : job.engine ? 'engine'
        : job.runtimeLost ? 'runtime-lost'
          : job.failed !== undefined ? 'failure'
            : job.overflow ? 'overflow'
              : job.cutoff ? 'cutoff'
                : job.preset ? 'preset'
                  : job.bare ? 'manual'
                    : 'failed'
    const noteBody = written ? written.note : carriedMeta.note
    const noteFrom = written ? undefined : carriedMeta.noteFrom
    const carried = job.bare
      ? { recent: [], earlier: [], tools: [], unlisted: 0, complete: true }
      : await handoffLines(agent.id, { budget, group: initialRoom !== undefined, number, activeTurn: job.resume })

    const dir = rt.workDirOf?.({ botId: initialBot?.id, roomId: initialRoom?.id })
    const title = initialRoom === undefined
      ? (initialBot?.name ?? 'Bot')
      : (initialBot === undefined ? initialRoom.name : `${initialBot.name} / ${initialRoom.name}`)
    const freshId = await rt.createSession?.(title, { dir, bot: initialBot, room: initialRoom })
    if (!freshId) throw new Error('Unable to create replacement session')

    const persistedNote = noteBody !== undefined ? await writeSegmentNote(agent.id, noteBody) : false
    const segment = {
      sessionId: agent.id,
      endedAt: Date.now(),
      ...(tokens !== undefined ? { tokens } : {}),
      ...(fallback !== undefined ? { fallback } : {}),
      ...(noteFrom !== undefined ? { noteFrom } : {}),
      ...(persistedNote ? { hasNote: true } : (noteBody !== undefined ? { note: noteBody } : {})),
    }

    const commitOutcome = await commitPartSwitchState((draft) => {
      const draftBot = job.botId ? draft.bots?.[job.botId] : undefined
      const draftRoom = job.roomId ? draft.rooms?.[job.roomId] : undefined
      if (job.botId && !draftBot) return { __skipSave: true, value: { aborted: true } }
      if (job.roomId && !draftRoom) return { __skipSave: true, value: { aborted: true } }

      if (!draftBot) {
        if (draftRoom.sessionId !== agent.id) return { __skipSave: true, value: { aborted: true } }
        ;(draftRoom.parts ??= []).push(segment)
        draftRoom.sessionId = freshId
      } else if (draftRoom) {
        if (draftRoom.sessions?.[draftBot.id] !== agent.id) return { __skipSave: true, value: { aborted: true } }
        draftRoom.segments ??= {}
        ;(draftRoom.segments[draftBot.id] ??= []).push(segment)
        draftRoom.sessions[draftBot.id] = freshId
      } else {
        if (!pushThreadPart(draftBot, agent.id, freshId, segment)) {
          return { __skipSave: true, value: { aborted: true } }
        }
        const succ = successorOfMovedPart(draftBot, freshId)
        if (succ !== undefined) job.next = succ
      }

      if (draftBot) movePendingCardsOnDraft(draft, agent.id, freshId)
      draft.switching ??= {}
      draft.switching[agent.id] = {
        next: freshId,
        ...(draftBot ? { botId: draftBot.id } : {}),
        ...(draftRoom ? { roomId: draftRoom.id } : {}),
        handoffPending: true,
      }
      return {
        aborted: false,
        botId: draftBot?.id,
        roomId: draftRoom?.id,
        roomSnapshot: draftRoom ? structuredClone(draftRoom) : undefined,
      }
    }, freshId)

    if (commitOutcome?.aborted) {
      return false
    }

    if (job.botId) {
      await rt.configureSession?.(freshId, { botId: job.botId, roomId: job.roomId })
    }

    const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
    if (coordDb && !coordDb.readonly && !coordDb.isClosed?.() && job.botId) {
      const fgWork = coordDb.getForegroundWork?.(job.botId)
      if (fgWork && fgWork.sessionId === agent.id) {
        coordDb.rebindSession?.(fgWork.workId, freshId)
      }
      const bySession = coordDb.getWorkBySessionId?.(agent.id)
      if (bySession && !TERMINAL_WORK_STATUSES.has(bySession.status) && bySession.workId !== fgWork?.workId) {
        coordDb.rebindSession?.(bySession.workId, freshId)
      }
    }

    await rt.moveSilentNotes?.(agent.id, freshId).catch(() => {})
    await rt.moveSchedules?.(agent.id, freshId).catch(() => {})

    const handoffText = handoffPackage({
      room: commitOutcome?.roomSnapshot ?? initialRoom,
      self: initialBot === undefined,
      segment,
      lines: carried,
      number: number + 1,
      resume: job.resume,
      overflow: job.overflow,
      cutoff: job.cutoff,
      runtimeLost: job.runtimeLost,
      failed: job.failed,
      bare: job.bare,
      folder: job.folder ? dir : undefined,
      engine: job.engine ? (job.engineLabel ?? 'the selected engine') : undefined,
      preset: job.preset,
    })
    freshPartSizes.set(freshId, estimateTokensSimple(handoffText))
    await deliverPrompt(ctx, {
      sessionId: freshId,
      requestId: `handoff:${randomUUID()}`,
      text: handoffText,
      mode: 'queue',
      source: { kind: BOTS_SOURCE_KIND, handoff: true, ...(job.resume ? { resume: true } : {}) },
    })

    const drainedNextStep = Array.isArray(agent.inbox?.nextStep) ? agent.inbox.nextStep.splice(0) : []
    const drainedNextTurn = Array.isArray(agent.inbox?.nextTurn) ? agent.inbox.nextTurn.splice(0) : []
    const queuedMsgs = [...job.carry.splice(0), ...drainedNextStep, ...drainedNextTurn]
    for (const msg of queuedMsgs) {
      const text = textOf(msg?.content ?? msg)
      if (!text) continue
      await deliverPrompt(ctx, {
        sessionId: freshId,
        requestId: `switch-fwd:${randomUUID()}`,
        text,
        mode: 'queue',
        source: msg?.source ?? { kind: BOTS_SOURCE_KIND },
      })
    }

    await commitPartSwitchState((draft) => {
      if (draft.switching) delete draft.switching[agent.id]
    })
    await serviceOf(ctx, 'workspaceRegistry')?.archiveSession?.(agent.id, { stopActivity: true }).catch(() => {})
    return true
  })()

  activeSwitches.set(agent.id, switchPromise)
  try {
    return await switchPromise
  } finally {
    if (activeSwitches.get(agent.id) === switchPromise) activeSwitches.delete(agent.id)
  }
}

async function heldBack({ keys: rawFilterKeys, retryStalled = false } = {}) {
  if (isReadOnly()) return
  const filterKeys = rawFilterKeys == null
    ? undefined
    : (rawFilterKeys instanceof Set
        ? rawFilterKeys
        : new Set(Array.isArray(rawFilterKeys) ? rawFilterKeys : [rawFilterKeys]))
  if (heldBackInFlight !== null && !retryStalled && filterKeys === undefined) {
    return heldBackInFlight
  }
  const run = (async () => {
    const pendingEntries = Object.entries(rt.state.switching ?? {})
    if (pendingEntries.length === 0) return

    const registry = serviceOf(ctx, 'workspaceRegistry')
    const completedIds = []
    const newlyStalledIds = []
    let hasRetryableRemaining = false

    for (const [oldId, info] of pendingEntries) {
      if (filterKeys !== undefined && !filterKeys.has(oldId)) continue
      if (!retryStalled && isSwitchingStalled(info)) continue
      if (!info || isCleanupOnlySwitching(info) || !info.next) {
        if (info?.archiveOnly === true) {
          await registry?.archiveSession?.(oldId, { stopActivity: true }).catch(() => {})
        }
        completedIds.push(oldId)
        heldFailureStats.delete(oldId)
        continue
      }
      try {
        await rt.moveSilentNotes?.(oldId, info.next)
        await rt.moveSchedules?.(oldId, info.next)
        await registry?.archiveSession?.(oldId, { stopActivity: true })
        completedIds.push(oldId)
        heldFailureStats.delete(oldId)
      } catch (error) {
        rt.warn?.('omnimux-bots: held part switch cleanup failed for %s: %s', oldId, error)
        const now = Date.now()
        const stat = heldFailureStats.get(oldId) ?? { attempts: 0, firstAt: now }
        stat.attempts += 1
        heldFailureStats.set(oldId, stat)
        if (stat.attempts >= HELD_RETRY_MAX_ATTEMPTS || now - stat.firstAt >= HELD_RETRY_MAX_AGE_MS) {
          newlyStalledIds.push(oldId)
        } else {
          hasRetryableRemaining = true
        }
      }
    }

    if (completedIds.length > 0 || newlyStalledIds.length > 0) {
      await commitPartSwitchState((draft) => {
        if (!draft.switching) return { __skipSave: true }
        for (const id of completedIds) delete draft.switching[id]
        for (const id of newlyStalledIds) {
          if (draft.switching[id]) draft.switching[id] = { ...draft.switching[id], stalled: true }
        }
      })
    }

    if (hasRetryableRemaining && heldRetryTimer === undefined) {
      const maxAttempts = Math.max(1, ...[...heldFailureStats.values()].map(s => s.attempts))
      const delay = HELD_RETRY_MS[Math.min(maxAttempts - 1, HELD_RETRY_MS.length - 1)]
      heldRetryTimer = setTimeout(() => {
        heldRetryTimer = undefined
        void heldBack().catch((error) => {
          rt.warn?.('omnimux-bots: held part switch retry failed: %s', error)
        })
      }, delay)
      heldRetryTimer.unref?.()
    }
  })()

  if (!retryStalled && filterKeys === undefined) {
    heldBackInFlight = run
  }
  try {
    return await run
  } finally {
    if (heldBackInFlight === run) heldBackInFlight = null
  }
}

async function checkContext(agent) {
  if (!agent || activeSwitches.has(agent.id) || activeContextChecks.has(agent.id) || isReadOnly()) {
    return
  }
  const freshEstimate = freshPartSizes.get(agent.id)
  const unworkedHandoff = isUnworkedHandoffPart(agent.session)
  if (freshEstimate !== undefined || unworkedHandoff) {
    if (unworkedHandoff) {
      freshPartSizes.delete(agent.id)
      const local = isLocalSession(agent.session)
      const measured = local ? undefined : measureSessionTokens(agent.session)
      const initialTokens = local ? workingSizeOf(agent.session) : measured?.totalTokens
      if (Number.isFinite(initialTokens) && initialTokens > 0) {
        const prevBase = contextRuntime?.partBaseOf?.(agent.id)
        if (prevBase === undefined || initialTokens > prevBase) {
          contextRuntime?.setPartBase?.(agent.id, initialTokens)
        }
        const lines = await resolveLinesForSession(agent.session).catch(() => undefined)
        if (lines !== undefined && Number.isFinite(measured?.nodes?.[0]?.tokens)) {
          contextRuntime?.checkPrefixShare?.(agent.id, { prefixTokens: measured.nodes[0].tokens, usable: lines.usable })
        }
        if (lines !== undefined && initialTokens >= lines.check) {
          rt.warn?.(
            'omnimux-bots: fresh handoff part %s opened at %d tokens (check line %d, hard line %d) with no new work yet; skipping automatic handoff until real conversation progresses',
            agent.id,
            initialTokens,
            lines.check,
            lines.hard,
          )
        }
      } else if (freshEstimate !== undefined) {
        contextRuntime?.setPartBase?.(agent.id, freshEstimate)
      }
      clearMidTurnCondensed(agent.id)
      return
    }
    if (!hasCommittedHandoff(agent.session)) return
    freshPartSizes.delete(agent.id)
  }
  if (isLocalSession(agent.session)) return
  const lines = await resolveLinesForSession(agent.session).catch(() => undefined)
  const tokens = measureSessionTokens(agent.session)?.totalTokens
  if (!lines || tokens === undefined || tokens < lines.check) {
    if (tokens !== undefined && lines && tokens < lines.check) clearMidTurnCondensed(agent.id)
    return
  }
  activeContextChecks.add(agent.id)
  try {
    if (agent.status !== 'idle') return
    const outcome = { overflow: false }
    if (await decide(agent, { midTurn: false }) === 'compact') {
      if (await condense(agent, lines, { inTurn: false, outcome }) !== false) return
    }
    if (activeSwitches.has(agent.id) || agent.status !== 'idle') return
    if (isUnworkedHandoffPart(agent.session)) {
      rt.warn?.('omnimux-bots: skipping idle part switch for unworked handoff part %s', agent.id)
      return
    }
    const isHard = (tokensOf(agent.session) ?? tokens) >= lines.hard || outcome.overflow
    if (!isHard && (noteCooldowns.get(agent.id)?.until ?? 0) > Date.now()) return
    const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
    const signals = inspectActiveWorkSignals({
      agent,
      baseSignals: detectActiveWork(agent),
      coordDb,
      locateSessionOwner,
    })
    if (!isHard && signals.liveActivity) return
    await startSwitch(agent, { hard: isHard, ...(outcome.overflow ? { overflow: true } : {}), idle: true })
  } finally {
    activeContextChecks.delete(agent.id)
  }
}

async function finishEngineSwitchHandoff({
  oldSessionId,
  newSessionId,
  bot,
  engineLabel,
} = {}) {
  if (!oldSessionId || !newSessionId || !bot) return false
  await rt.forgetLocalAgentSession?.(oldSessionId)?.catch?.(() => {})
  const coordDb = typeof rt.existingCoordDb === 'function' ? rt.existingCoordDb() : rt.coordDb
  if (coordDb && !coordDb.readonly && !coordDb.isClosed?.() && bot.id) {
    const fgWork = coordDb.getForegroundWork?.(bot.id)
    if (fgWork && fgWork.sessionId === oldSessionId) {
      coordDb.rebindSession?.(fgWork.workId, newSessionId)
    }
    const bySession = coordDb.getWorkBySessionId?.(oldSessionId)
    if (bySession && !TERMINAL_WORK_STATUSES.has(bySession.status) && bySession.workId !== fgWork?.workId) {
      coordDb.rebindSession?.(bySession.workId, newSessionId)
    }
  }
  await rt.moveSilentNotes?.(oldSessionId, newSessionId).catch(() => {})
  await rt.moveSchedules?.(oldSessionId, newSessionId).catch(() => {})

  const oldSess = serviceOf(ctx, 'sessions')?.get?.(oldSessionId)
  const oldTokens = oldSess ? workingSizeOf(oldSess) : undefined
  const lines = oldSess ? await resolveLinesForSession(oldSess).catch(() => undefined) : undefined
  const parts = partsOfThread(bot.id, newSessionId)
  const number = Math.max(parts.length, 1)
  const budget = Math.min(RECENT_TOKENS_CAP, Math.floor((lines?.check ?? 4 * RECENT_TOKENS_CAP) / 4))
  const segment = (bot.segments ?? []).at(-1) ?? { sessionId: oldSessionId, endedAt: Date.now(), fallback: 'engine' }
  const carried = await handoffLines(oldSessionId, { budget, group: false, number: Math.max(number - 1, 1) })
    .catch(() => ({ recent: [], earlier: [], tools: [], unlisted: 0, complete: true }))

  if ((carried.recent?.length ?? 0) > 0 || (carried.earlier?.length ?? 0) > 0 || (carried.tools?.length ?? 0) > 0) {
    const handoffText = handoffPackage({
      self: false,
      segment: { ...segment, ...(oldTokens !== undefined ? { tokens: oldTokens } : {}) },
      lines: carried,
      number,
      engine: engineLabel ?? 'the selected engine',
    })
    freshPartSizes.set(newSessionId, estimateTokensSimple(handoffText))
    await deliverPrompt(ctx, {
      sessionId: newSessionId,
      requestId: `handoff:${randomUUID()}`,
      text: handoffText,
      mode: 'queue',
      source: { kind: BOTS_SOURCE_KIND, handoff: true },
    }).catch(err => rt.warn('omnimux-bots: engine switch handoff delivery skipped for %s: %s', newSessionId, err))
  }

  await serviceOf(ctx, 'workspaceRegistry')?.archiveSession?.(oldSessionId, { stopActivity: true }).catch(() => {})
  return true
}

  function isSwitchingPart(id) {
    return activeSwitches.has(id)
  }

  function forgetSwitchSession(sessionId) {
    freshPartSizes.delete(sessionId)
    noteCooldowns.delete(sessionId)
    heldFailureStats.delete(sessionId)
    if (heldFailureStats.size === 0 && heldRetryTimer !== undefined) {
      clearTimeout(heldRetryTimer)
      heldRetryTimer = undefined
    }
  }

  return {
    startSwitch,
    heldBack,
    checkContext,
    finishEngineSwitchHandoff,
    isSwitchingPart,
    hasFreshPart,
    consumeFreshPart,
    isUnworkedHandoffPart,
    forgetSwitchSession,
  }
}
