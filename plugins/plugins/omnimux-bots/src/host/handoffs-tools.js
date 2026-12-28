import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { foregroundAddress } from '../vendor/threads.js'
import { headOf } from './delivery.js'
import { TERMINAL_STATUSES } from './handoffs-receipts.js'
import { REQUEST_NAME_MAX } from './requests.js'
import { BotError } from './state.js'

const NAME_MAX = 64

export function createHandoffTools({
  ctx,
  botOf,
  roster,
  privacy,
  scheduler,
  getBotTasks,
  onStateChanged,
  warn,
  coordDb,
  hasCoordDb,
  requests,
  spillLongMessage,
  findDbWork,
  resolveWork,
  closedWorkOf,
  resolveWorkForSession,
  upstreamOf,
  askBackWork,
  answerWork,
  cancelWork,
  needInputWorksFor,
  openWorksBetween,
  resolveCaller,
  dispatchDelegation,
}) {
  const textOutput = {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  }

  const delegateTool = defineTool({
    name: 'omnimux_bot_delegate',
    description: 'Delegate a concrete task or specific question to another teammate Bot. In a Bot chat, deliver_to is required: "me" opens tracked work (#W...) whose reply returns here; "user" answers directly in target chat with nothing returning. In group chats, omit deliver_to (results return in the group).',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot id or name from omnimux_bot_list.' },
      goal: { type: 'string', required: true, description: 'Self-contained task or question; target cannot see this chat.' },
      follow_up_to: { type: 'string', description: 'Cite completed work ref (e.g. W1) when delegating a follow-up from a result turn.' },
      deliver_to: { type: 'string', enum: ['me', 'user'], description: 'Required in Bot chats (omitted in group chats). "me" returns reply here; "user" answers user in target chat.' },
      when: { type: 'string', enum: ['now', 'queue'], description: 'For deliver_to "me" in Bot chats: "now" runs promptly (spawns background task if busy); "queue" runs at background priority.' },
      request_id: { type: 'string', description: 'Optional unique idempotency key (<= 64 chars) for safe retries.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_delegate.')
      const { sessionId, owner, bot: sender } = caller
      if (owner.task && owner.task.roomId !== undefined) {
        throw new BotError('forbidden', 'Background tasks in a group chat cannot delegate directly.')
      }
      const target = roster.resolveBotRef(String(args?.to ?? '').trim())
      if (target.id === sender.id) throw new BotError('invalid', 'You cannot delegate work to yourself.')
      if (target.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot receive delegated work from other Bots.')
      }
      const rawGoal = String(args?.goal ?? '').trim()
      if (!rawGoal) throw new BotError('invalid', 'Specify a concrete goal or question to delegate.')
      const reqName = typeof args?.request_id === 'string' ? args.request_id.trim() : ''
      if (reqName.length > NAME_MAX || reqName.length > REQUEST_NAME_MAX) {
        throw new BotError('invalid', `request_id must be at most ${NAME_MAX} characters.`)
      }
      const room = owner.room
      const roomId = room?.id
      const rawDeliver = args?.deliver_to
      if (!room && rawDeliver !== 'me' && rawDeliver !== 'user') {
        throw new BotError(
          'invalid',
          'Specify deliver_to: "me" (tracked work whose final reply returns privately to you) or "user" (direct handoff where the receiving Bot replies to the user in its own chat and nothing comes back to you).',
        )
      }
      const deliverTo = room ? 'me' : (rawDeliver === 'user' ? 'user' : 'me')
      const rawWhen = args?.when
      const when = rawWhen === 'queue' ? 'queue' : 'now'
      const followUp = String(args?.follow_up_to ?? '').trim().replace(/^#/, '').toUpperCase()

      const requestScope = {
        caller: sender.id,
        context: room ? `room:${roomId}` : 'chat',
        name: reqName,
      }
      const requestInput = { to: target.id, goal: rawGoal.replace(/\r\n?/g, '\n') }
      const canReadLegacyReceipt = Boolean(roomId)
        && (rawDeliver === undefined || rawDeliver === 'me')
        && (rawWhen === undefined || rawWhen === 'now' || rawWhen === 'queue')
      const identifyRequest = deliveryOptions => requests.requestIdentity({
        ...requestScope,
        payload: {
          ...requestInput,
          ...deliveryOptions,
          ...(followUp ? { followUp } : {}),
        },
      })
      const request = reqName === '' ? undefined : identifyRequest(room ? {} : { deliver_to: deliverTo, when })

      const formatRequestOutcome = (outcome) => {
        if (outcome.status === 'replay') return outcome.receipt
        if (outcome.status === 'conflict') throw new BotError('conflict', `request_id "${reqName}" was already used for different work.`)
        if (outcome.status === 'uncertain') throw new BotError('unknown-delivery', `Outcome of request_id "${reqName}" is uncertain; check status before retrying.`)
        if (outcome.status === 'expired') return `Request "${reqName}" was already admitted earlier.`
        if (outcome.status === 'readonly') throw new BotError('conflict', 'This window is read-only and cannot admit new delegations.')
        return outcome.receipt
      }

      if (request !== undefined) {
        const seen = await requests.knownRequest(request)
        // Older group requests stored these delivery options before the group dispatcher ignored them.
        if (seen?.status === 'conflict' && canReadLegacyReceipt) {
          const legacy = await requests.knownRequest(identifyRequest({ deliver_to: 'me', when }))
          if (legacy?.status === 'replay') return legacy.receipt
        }
        if (seen !== undefined) return formatRequestOutcome(seen)
      }

      const trigger = scheduler?.liveTurnInfo?.(sessionId)
      const resultRef = trigger?.resultRef ?? (trigger?.role === 'reply' ? (trigger.workRef ?? findDbWork(trigger.replyTo)?.workRef ?? trigger.replyTo) : undefined)
      const fromResult = Boolean(trigger?.role === 'reply' || trigger?.resultRef)
      const userTurn = trigger?.kind === 'user' && trigger?.role !== 'reply'
      if (fromResult && !userTurn && resultRef !== undefined) {
        const expected = String(resultRef).replace(/^#/, '').toUpperCase()
        if (!followUp) {
          throw new BotError('conflict', `This turn came from a completed result (${expected}); provide follow_up_to: "${expected}" for a distinct next task.`)
        }
        if (followUp !== expected) {
          throw new BotError('conflict', `follow_up_to must match the completed work that opened this turn (${expected}).`)
        }
      }

      const currentWork = resolveWorkForSession(sessionId, { ensureForeground: true })
      if ((sender.private === true || currentWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound delegation from a private Bot or privacy-scoped work requires user approval.')
      }
      const activeWorks = currentWork && currentWork.kind !== 'foreground' ? [currentWork.workId] : []
      if (upstreamOf(activeWorks).has(target.id)) {
        throw new BotError('conflict', `${target.name} is already waiting on your work. Call omnimux_bot_ask_back or reply with your result.`)
      }

      const parentWorkId = deliverTo === 'user' ? undefined : currentWork?.workId
      const send = () => dispatchDelegation({
        sender,
        target,
        text: rawGoal,
        fromSessionId: sessionId,
        fromPart: sessionId,
        parentWorkId,
        parentPrivacyScoped: currentWork?.privacyScoped === true,
        ...(owner.room?.id ? { roomId: owner.room.id } : {}),
        ...(owner.task?.id ? { taskId: owner.task.id } : {}),
        follows: followUp || undefined,
        toUser: deliverTo === 'user',
        when,
      })

      if (request === undefined) return await send()
      return formatRequestOutcome(await requests.admitRequest(request, send))
    },
  })

  const askBackTool = defineTool({
    name: 'omnimux_bot_ask_back',
    description: 'During delegated work (#W...), ask the calling Bot a blocking question without closing the work. Yields turn until answered.',
    parameters: {
      question: { type: 'string', required: true, description: 'Specific blocking question or decision needed from caller.' },
      work_id: { type: 'string', description: 'Optional work ref (e.g. W1) or id; defaults to current turn work.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_ask_back.')
      const { sessionId, bot: sender } = caller
      const question = String(args?.question ?? '').trim()
      if (!question) throw new BotError('invalid', 'Write the question you need answered.')
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const resolved = explicit !== undefined
        ? resolveWork(explicit)
        : (() => {
            const w = resolveWorkForSession(sessionId, { ensureForeground: false })
            return w && w.kind !== 'foreground' ? resolveWork(w.workId) : undefined
          })()
      if (resolved === undefined) {
        const closed = explicit !== undefined ? closedWorkOf(explicit) : undefined
        if (closed !== undefined) throw new BotError('stale', `Work #${closed.ref ?? closed.id} is already ${closed.status}.`)
        throw new BotError('not-found', 'No open delegated work found for this turn.')
      }
      if (resolved.work.to !== sender.id) {
        throw new BotError('forbidden', `Work #${resolved.work.ref ?? resolved.id} is not assigned to you.`)
      }
      if (resolved.dbWork.meta?.pendingSessionBind) {
        throw new BotError('busy', 'The background session is still being prepared.')
      }
      if (resolved.dbWork.apiMeta?.origin === 'bot-handoff' && resolved.dbWork.sessionId !== sessionId) {
        throw new BotError('forbidden', 'Only the assigned background session can ask about this work.')
      }
      const callerBot = botOf?.(resolved.work.from)
      if (!callerBot) throw new BotError('not-found', 'The calling Bot is no longer on the team.')
      if (callerBot.private === true && callerBot.id !== sender.id) {
        throw new BotError('forbidden', 'Private Bots cannot be contacted by other Bots.')
      }
      if ((sender.private === true || resolved.dbWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound ask_back from a private Bot or privacy-scoped work requires user approval.')
      }
      const long = await spillLongMessage(question, `Question from ${sender.name}.txt`)
      const outcome = askBackWork(resolved.id, question, {
        bodyPreview: headOf(long.text, 400),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'ask_back',
          askWork: resolved.id,
          ...(resolved.work.ref ? { workRef: resolved.work.ref } : {}),
          fromId: sender.id,
          fromName: sender.name,
          toId: callerBot.id,
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      if (outcome?.error === 'ask_cycle') {
        throw new BotError('conflict', `Cannot ask ${callerBot.name} back because it is already waiting on your question; ask the user instead.`)
      }
      if (outcome?.error !== undefined) {
        throw new BotError('conflict', `Cannot ask back on work #${resolved.work.ref ?? resolved.id}: ${outcome.error}.`)
      }
      await scheduler?.kickScheduler?.({ botId: callerBot.id, workId: outcome.targetWorkId })
      scheduler?.yieldToolTurn?.(exec, 'waiting_ask_back')
      onStateChanged?.()
      const ref = resolved.work.ref ? `#${resolved.work.ref}` : resolved.id
      return `Sent blocking question on work ${ref} to ${callerBot.name}. Your turn is paused until answered or cancelled.`
    },
  })

  const answerWorkTool = defineTool({
    name: 'omnimux_bot_answer_work',
    description: 'Save an answer to a teammate Bot\'s ask_back question on work you delegated (#W...) and check its current dispatch status.',
    parameters: {
      answer: { type: 'string', required: true, description: 'Decision or information needed to unblock the waiting Bot.' },
      work_id: { type: 'string', description: 'Optional work ref (e.g. W1) or id; defaults to the single waiting question.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_answer_work.')
      const { sessionId, bot: sender } = caller
      const answer = String(args?.answer ?? '').trim()
      if (!answer) throw new BotError('invalid', 'Write the answer to send.')
      const explicit = typeof args?.work_id === 'string' && args.work_id.trim() !== '' ? args.work_id.trim() : undefined
      const trigger = scheduler?.liveTurnInfo?.(sessionId)
      let resolved
      if (explicit !== undefined) {
        resolved = resolveWork(explicit)
      } else if (trigger?.askWork !== undefined) {
        resolved = resolveWork(trigger.askWork)
      } else {
        const waiting = needInputWorksFor(sender.id)
        if (waiting.length === 1) resolved = waiting[0]
        else if (waiting.length > 1) {
          throw new BotError('conflict', `Multiple works need your answer (${waiting.map(item => `#${item.work.ref ?? item.id}`).join(', ')}); pass work_id.`)
        }
      }
      if (resolved === undefined) {
        const closed = explicit !== undefined ? closedWorkOf(explicit) : undefined
        if (closed !== undefined) throw new BotError('stale', `Work #${closed.ref ?? closed.id} is already ${closed.status}.`)
        throw new BotError('not-found', 'No work is currently waiting for your answer.')
      }
      if (resolved.work.from !== sender.id) {
        throw new BotError('forbidden', `Work #${resolved.work.ref ?? resolved.id} was not delegated by you.`)
      }
      if (resolved.work.state !== 'need_input') {
        throw new BotError('conflict', `Work #${resolved.work.ref ?? resolved.id} is ${resolved.work.state}, not waiting for an answer.`)
      }
      const worker = botOf?.(resolved.work.to)
      if (!worker) throw new BotError('not-found', 'The assigned Bot is no longer on the team.')
      if (worker.private === true && worker.id !== sender.id) {
        throw new BotError('forbidden', 'Private Bots cannot be contacted by other Bots.')
      }
      if ((sender.private === true || resolved.dbWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound answer_work from a private Bot or privacy-scoped work requires user approval.')
      }
      const long = await spillLongMessage(answer, `Answer from ${sender.name}.txt`)
      const outcome = answerWork(resolved.id, long.text, {
        senderBotId: sender.id,
        senderAddress: foregroundAddress(sender.id),
        ...(long.bodyRef ? { bodyRef: long.bodyRef } : {}),
        payload: {
          role: 'answer',
          work: resolved.id,
          ...(resolved.work.ref ? { workRef: resolved.work.ref } : {}),
          fromId: sender.id,
          fromName: sender.name,
          toId: worker.id,
          text: long.text,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      if (outcome?.error !== undefined) {
        throw new BotError('conflict', `Could not answer work #${resolved.work.ref ?? resolved.id}: ${outcome.error}.`)
      }
      let dispatchError
      try {
        await scheduler?.kickScheduler?.({ botId: worker.id, workId: resolved.id, throwOnError: true })
      } catch (error) {
        dispatchError = error
        warn('omnimux-bots: answer saved but dispatch failed', error)
      }
      onStateChanged?.()
      const ref = resolved.work.ref ? `#${resolved.work.ref}` : resolved.id
      const current = coordDb()?.getWork(resolved.id)
      const warningSuffix = outcome.supersededWarning ? ` ${outcome.supersededWarning}` : ''
      const saved = `Answered ${worker.name} on work ${ref}. The answer was saved.${warningSuffix}`
      if (current?.status === 'failed') return `${saved} The work failed during dispatch.`
      if (current?.status === 'stopped' || current?.status === 'done') return `${saved} The work is ${current.status}.`
      if (current?.status === 'paused' || current?.status === 'needs_verification') return `${saved} The work needs review before it can continue.`
      if (dispatchError) return `${saved} Dispatch could not be confirmed. Check the work status before retrying.`
      if (current?.status === 'queued') return `${saved} The work is queued.`
      if (current?.status === 'running' && scheduler?.isWorkActive?.(current.workId)) return `${saved} The work is active and the answer is available in its inbox.`
      return `${saved} Waiting for the work to resume.`
    },
  })

  const cancelWorkTool = defineTool({
    name: 'omnimux_bot_cancel_work',
    description: 'Silently cancel an open, waiting, or paused work (#W... or Bot name). Aborts execution and logs reason without waking the target.',
    parameters: {
      target: { type: 'string', required: true, description: 'Work ref (e.g. W1), work id, or exact Bot name.' },
      reason: { type: 'string', description: 'Optional brief reason logged silently in target context.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_cancel_work.')
      const { sessionId, bot: sender } = caller
      const key = String(args?.target ?? '').trim()
      if (!key) throw new BotError('invalid', 'Specify a work ref (e.g. W1), work id, or Bot name to cancel.')
      const reason = String(args?.reason ?? '').trim()

      const byRef = resolveWork(key)
      let matches = []
      if (byRef !== undefined) {
        const fromBot = botOf?.(byRef.work.from)
        const toBot = botOf?.(byRef.work.to)
        if ((fromBot?.private === true && fromBot.id !== sender.id) || (toBot?.private === true && toBot.id !== sender.id)) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        if (byRef.work.from !== sender.id && !roster.isMain(sender.id)) {
          throw new BotError('forbidden', `Only the caller or a Main Bot can cancel work #${byRef.work.ref ?? byRef.id}.`)
        }
        matches = [byRef]
      } else {
        const closed = closedWorkOf(key)
        if (closed !== undefined) return `Work #${closed.ref ?? closed.id} is already ${closed.status}; nothing left to cancel.`
        const targetBot = roster.resolveBotRef(key)
        if (targetBot.private === true && targetBot.id !== sender.id) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        matches = openWorksBetween(sender.id, targetBot.id)
        if (matches.length === 0 && roster.isMain(sender.id) && hasCoordDb()) {
          matches = coordDb().listWorks({ botId: targetBot.id, activeOnly: true, limit: 100 })
            .filter(w => w.kind !== 'foreground' && w.originKind !== 'request_dedup')
            .map(w => resolveWork(w.workId))
            .filter(Boolean)
        }
        if (matches.some(item => {
          const fromBot = botOf?.(item.work.from)
          const toBot = botOf?.(item.work.to)
          return (fromBot?.private === true && fromBot.id !== sender.id) || (toBot?.private === true && toBot.id !== sender.id)
        })) {
          throw new BotError('forbidden', 'Private Bots cannot be cancelled or inspected by other Bots.')
        }
        if (matches.length === 0) return `No open delegated work for ${targetBot.name}; nothing to cancel.`
      }
      const callerWork = resolveWorkForSession(sessionId, { ensureForeground: false })
      if (
        (sender.private === true || callerWork?.privacyScoped === true || matches.some(m => m.dbWork?.privacyScoped === true))
        && !privacy?.isOutboundApproved?.(exec)
      ) {
        throw new BotError('forbidden', 'Outbound cancel_work from a private Bot or privacy-scoped work requires user approval.')
      }

      const cancelledRefs = []
      for (const item of matches) {
        const snap = cancelWork(item.id, { by: sender.id, reason, cascadeChildren: true })
        if (!snap) continue
        cancelledRefs.push(snap.ref ? `#${snap.ref}` : snap.id)
        await scheduler?.abortWorkExecution?.(item.id, { reason, by: sender.id, cascadeChildren: true }).catch(() => {})
        for (const childId of snap.stoppedChildren ?? []) {
          await scheduler?.abortWorkExecution?.(childId, { reason, by: sender.id, cascadeChildren: false }).catch(() => {})
        }
        if (snap.to && botOf?.(snap.to) && snap.state !== 'paused') {
          const noteText = reason || `Work ${snap.ref ? `#${snap.ref} ` : ''}was cancelled.`
          scheduler?.dispatchNote?.(
            `fg:${snap.to}`,
            `[Cancelled ${snap.ref ? `#${snap.ref}` : snap.id} by ${sender.name}]\n${noteText}`,
            {
              senderBotId: sender.id,
              senderAddress: foregroundAddress(sender.id),
              dedupKey: `cancel:${item.id}`,
              payload: { role: 'cancelled', workRef: snap.ref },
            },
          )
        }
      }
      await getBotTasks?.()?.flushSettled?.()
      void scheduler?.kickScheduler?.().catch(() => {})
      onStateChanged?.()
      return `Cancelled ${cancelledRefs.join(', ')} silently. Target Bot was not woken.`
    },
  })

  const noteTool = defineTool({
    name: 'omnimux_bot_note',
    description: 'Leave a zero-wake silent FYI note in another Bot\'s foreground inbox without waking it or requesting a reply.',
    parameters: {
      to: { type: 'string', required: true, description: 'Exact Bot id or name from omnimux_bot_list.' },
      note: { type: 'string', required: true, description: 'Factual note stored silently until the target Bot\'s next waking turn.' },
    },
    output: textOutput,
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_note.')
      const { owner, bot: sender } = caller
      if (owner.room) {
        throw new BotError('forbidden', 'omnimux_bot_note is only available in private chats, not group rooms.')
      }
      const target = roster.resolveBotRef(String(args?.to ?? '').trim())
      if (target.id === sender.id) throw new BotError('invalid', 'You cannot leave a note for yourself.')
      if (target.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot receive notes from other Bots.')
      }
      const callerWork = resolveWorkForSession(caller.sessionId, { ensureForeground: false })
      if ((sender.private === true || callerWork?.privacyScoped === true) && !privacy?.isOutboundApproved?.(exec)) {
        throw new BotError('forbidden', 'Outbound note from a private Bot or privacy-scoped work requires user approval.')
      }
      const rawNote = String(args?.note ?? '').trim()
      if (!rawNote) throw new BotError('invalid', 'Write a note to leave.')
      const long = await spillLongMessage(rawNote, `Note from ${sender.name}.txt`)
      const renderedText = `[Note from ${sender.name} | silent FYI]\n${long.text}`
      scheduler?.dispatchNote?.(`fg:${target.id}`, renderedText, {
        senderBotId: sender.id,
        senderAddress: foregroundAddress(sender.id),
        bodyPreview: headOf(long.text, 400),
        payload: {
          role: 'note',
          fromId: sender.id,
          fromName: sender.name,
          ...(long.files?.length ? { files: long.files } : {}),
          ...(long.length !== undefined ? { length: long.length } : {}),
        },
      })
      return `Left a silent note for ${target.name}. It was not woken and will read it on its next waking turn.`
    },
  })

  const hasIncomingOpenWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    const w = resolveWorkForSession(caller.sessionId, { ensureForeground: false })
    return Boolean(w && w.kind !== 'foreground' && !TERMINAL_STATUSES.has(w.status))
  }

  const canAnswerWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    const trigger = scheduler?.liveTurnInfo?.(caller.sessionId)
    if (trigger?.askWork !== undefined) return true
    return needInputWorksFor(caller.bot.id).length > 0
  }

  const canCancelWork = (agent) => {
    const caller = resolveCaller(agent)
    if (!caller) return false
    if (roster.isMain(caller.bot.id)) return true
    if (!hasCoordDb()) return false
    return coordDb().listCalls({ status: 'open', limit: 200 }).some(c => c.callerBotId === caller.bot.id)
  }

  const toolEntries = [
    {
      def: delegateTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        if (!caller) return false
        return !(caller.owner.task && caller.owner.task.roomId !== undefined)
      },
    },
    { def: askBackTool, when: ({ agent }) => hasIncomingOpenWork(agent) },
    { def: answerWorkTool, when: ({ agent }) => canAnswerWork(agent) },
    { def: cancelWorkTool, when: ({ agent }) => canCancelWork(agent) },
    {
      def: noteTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        return Boolean(caller && !caller.owner.room)
      },
    },
  ]

  const definitions = toolEntries.map(e => e.def)
  const disposers = typeof ctx.tools?.register === 'function'
    ? toolEntries.map(e => registerBotTool(ctx.tools, e.def, e.when))
    : []

  return {
    definitions,
    disposers,
  }
}
