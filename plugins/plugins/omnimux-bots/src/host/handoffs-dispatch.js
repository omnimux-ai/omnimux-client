import { randomUUID } from 'node:crypto'
import { foregroundAddress, returnAddress } from '../vendor/threads.js'
import { headOf } from './delivery.js'
import { canonicalDir } from './scheduler.js'

export function createHandoffsDispatch({
  ctx,
  getState,
  ownerOf,
  scheduler,
  getBotTasks,
  getGroups,
  onStateChanged,
  warn,
  coordDb,
  hasCoordDb,
  nextWorkRef,
  spillLongMessage,
  workspaceOf,
  ensureForegroundWorkForBot,
  createCall,
}) {
  const resolveCaller = (agent) => {
    const id = agent?.id ?? agent?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const liveAgent = ctx.agents?.get?.(id)
    if (liveAgent && liveAgent !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  async function dispatchReceipt({ target, workId, workRef, backgroundTitle, toUser = false }) {
    const ref = `${workRef ? `#${workRef} ` : ''}(${workId})`
    let delivery
    try {
      delivery = await scheduler.kickScheduler({ workId, reportDelivery: true })
    } catch (error) {
      warn('omnimux-bots: scheduling delegated work failed', error)
    }
    let work
    try {
      if (hasCoordDb()) work = coordDb().getWork(workId)
    } catch (error) {
      warn('omnimux-bots: reading delegate delivery receipt failed', error)
    }
    onStateChanged?.()

    const needsVerification = `Work ${ref} delivery needs verification. Check this work before sending anything again.`
    if (work?.status === 'done') return `Work ${ref} already completed on ${target.name}.`
    if (work?.status === 'failed' || work?.status === 'stopped') {
      const reason = typeof work.error?.message === 'string' ? headOf(work.error.message, 200) : ''
      return `Work ${ref} ${work.status}.${reason ? ` ${reason}` : ''}`
    }
    if (work?.status === 'stopping') return `Work ${ref} is being stopped.`
    if (delivery?.durabilityUnconfirmed) {
      return `Work ${ref} was accepted by ${target.name}, but durability is unconfirmed. Do not send it again.`
    }
    if (work?.status === 'needs_verification') return needsVerification
    if (work?.status === 'paused') return `Work ${ref} is paused. Check its status before continuing.`
    if (delivery?.accepted) {
      if (toUser) return `Sent ${ref} to ${target.name} to answer the user directly in its own chat.`
      const background = backgroundTitle ? ` in background task "${backgroundTitle}"` : ''
      return `Delegated work ${ref} to ${target.name}${background}. Its reply will return automatically when finished.`
    }
    if (work?.status === 'queued') {
      const diag = typeof scheduler?.explainQueuedWork === 'function'
        ? scheduler.explainQueuedWork(work, { viewerBotId: target.id })
        : null
      const blockerText = diag?.blockerBotName
        ? ` held by ${diag.blockerBotName}${diag.blockerWorkRef ? ` #${String(diag.blockerWorkRef).replace(/^#/, '')}` : ''}`
        : ''
      const reasonPart = diag?.waitingReason ? `; waiting: ${diag.waitingReason}${blockerText}` : ''
      const stalePart = diag?.staleWait ? `; stale wait (${Math.round(diag.queuedMs / 1000)}s)` : ''
      return `Queued work ${ref} for ${target.name} (stage: queued, not yet claimed or running${reasonPart}${stalePart}).`
    }
    if (work?.meta?.pendingSessionBind === true) {
      return `Work ${ref} is waiting for its background session.`
    }
    return needsVerification
  }

  async function dispatchDelegation({
    sender,
    target,
    text,
    fromSessionId,
    fromPart,
    parentWorkId,
    parentPrivacyScoped = false,
    roomId,
    taskId,
    follows,
    toUser,
    when,
  }) {
    const groups = roomId && !toUser ? getGroups?.() : undefined
    if (groups?.callInGroup) {
      const callerExchangeId = scheduler?.liveTurnInfo?.(fromSessionId)?.exchangeId
      const res = await groups.callInGroup({
        roomId,
        callerBot: sender,
        targetBot: target,
        text,
        parentWorkId,
        callerExchangeId,
        follows,
      })
      return typeof res === 'string' ? res : JSON.stringify(res)
    }

    const long = await spillLongMessage(text, `Request from ${sender.name}.txt`)
    const priority = when === 'queue' ? 'background' : 'interactive'
    const targetTasks = getBotTasks?.()
    const useBotHandoff = !toUser
      && when !== 'queue'
      && typeof targetTasks?.shouldSpawnPeerTask === 'function'
      && targetTasks.shouldSpawnPeerTask(target.id)
    const callerReturnAddr = returnAddress(
      { state: getState?.(), existingCoordDb: coordDb },
      {
        sessionId: fromSessionId,
        botId: sender.id,
        workId: parentWorkId,
        ...(roomId ? { roomId } : {}),
        ...(taskId ? { taskId } : {}),
      },
    ) ?? foregroundAddress(sender.id)

    if (useBotHandoff) {
      const workId = `w_${randomUUID()}`
      const res = createCall({
        workId,
        parentWorkId: parentWorkId ?? ensureForegroundWorkForBot(sender.id)?.workId,
        callerBotId: sender.id,
        calleeBotId: target.id,
        returnAddr: callerReturnAddr,
        title: headOf(text.trim(), 80),
        priority,
        initialMessage: {
          kind: 'request',
          senderBotId: sender.id,
          bodyPreview: headOf(long.text, 400),
          ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
          payload: {
            role: 'request',
            text: long.text,
            ...(long.files?.length ? { files: long.files } : {}),
            ...(long.length !== undefined ? { length: long.length } : {}),
            ...(follows ? { follows } : {}),
          },
        },
        meta: { ...targetTasks.reserveHandoffTask(target), ...(fromPart ? { fromPart } : {}) },
      })
      const spawned = await targetTasks.spawnBotHandoffTask(target, fromSessionId, {
        fromBot: sender,
        fromPart,
        parentWork: parentWorkId,
        text: long.text,
        exchangeId: res.workId,
      })
      return dispatchReceipt({ target, workId: res.workId, workRef: res.workRef, backgroundTitle: spawned?.title })
    }

    if (toUser) {
      const targetFg = ensureForegroundWorkForBot(target.id)
      const workId = `w_${randomUUID()}`
      const db = coordDb()
      const ref = nextWorkRef()
      const fgSession = target.sessionId
      const scopedPrivacy = Boolean(sender.private === true || target.private === true || parentPrivacyScoped === true)
      db.createWork({
        workId,
        workRef: ref,
        botId: target.id,
        kind: 'task',
        logicalAddress: foregroundAddress(target.id),
        status: 'idle',
        priority,
        title: headOf(text.trim(), 80),
        originKind: 'bot',
        visibility: scopedPrivacy ? 'private' : 'direct',
        privacyScoped: scopedPrivacy,
        sessionId: fgSession,
        workspaceDir: canonicalDir(workspaceOf(target)),
        meta: { callerBotId: sender.id, deliverTo: 'user' },
      })
      db.receiveMessage({
        workId,
        kind: 'request',
        senderAddress: foregroundAddress(sender.id),
        senderBotId: sender.id,
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'request',
          audience: 'user',
          text: long.text,
          renderedText: `[Request from ${sender.name} | reply directly to the user in your own chat]\n${long.text}`,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
        wake: true,
      })
      return dispatchReceipt({ target, workId, workRef: ref, toUser: true })
    }

    const res = createCall({
      parentWorkId: parentWorkId ?? ensureForegroundWorkForBot(sender.id)?.workId,
      callerBotId: sender.id,
      calleeBotId: target.id,
      returnAddr: callerReturnAddr,
      title: headOf(text.trim(), 80),
      priority,
      initialMessage: {
        kind: 'request',
        senderBotId: sender.id,
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'request',
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
          ...(follows ? { follows } : {}),
        },
      },
      meta: { ...(fromPart ? { fromPart } : {}) },
    })
    return dispatchReceipt({ target, workId: res.workId, workRef: res.workRef })
  }

  return {
    resolveCaller,
    dispatchReceipt,
    dispatchDelegation,
  }
}
