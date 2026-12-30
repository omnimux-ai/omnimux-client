import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { BOTS_ROOM_EVENT } from '../protocol.js'
import {
  archiveGoal,
  BRIEF_MAX,
  completeGoal,
  describeGoalPendingConfirmation,
  draftGoal,
  DUTY_DRAFT as RAW_DUTY_DRAFT,
  dutyOf,
  GOAL_IDLE_NUDGES,
  headOf,
  noGoal,
  NUDGE_LINE as RAW_NUDGE_LINE,
  passGoal,
  pauseGoal,
  reportGoalTask,
  RESUME_LINE,
  resumeGoal,
  reviseGoal,
  reworkGoal,
  startGoal,
  stopGoal,
  TASK_LABEL,
  taskGoal,
  wrongState,
} from '../vendor/goals-reducer.js'
import { BotError, findRoom } from './state.js'

export const CLEAN_DUTY_DRAFT = RAW_DUTY_DRAFT
  .replace(/,\s*following the goal-grill skill:/i, ', following these alignment steps:')
  .replace(/\bgroup_goal\b/g, 'omnimux_bot_group_goal')
const CLEAN_NUDGE_LINE = RAW_NUDGE_LINE.replace(/\bDS Bot\b/g, 'OmniMux Bots')
const SESSION_LOCAL_PLAN_ID_RE = /^tree_[a-zA-Z0-9_-]+$/

function isSessionLocalPlanId(value) {
  return typeof value === 'string' && SESSION_LOCAL_PLAN_ID_RE.test(value.trim())
}

function sessionScopeMismatchError(rawId) {
  return new BotError(
    'session-scope-mismatch',
    `"${rawId}" is a session-local task tree ID, not a shared group goal or task ID. Use omnimux_bot_group_goal with action="show" (with a group id/name, or omit group inside that group) to inspect shared goal tasks (for example t1, t2).`,
  )
}

function formatGoalTaskDetails(task) {
  const parts = []
  if (task.note) parts.push(` — ${task.note}`)
  if (task.deliverable) parts.push(` | deliverable: ${task.deliverable}`)
  if (task.blocker) parts.push(` | blocker: ${task.blocker}`)
  return parts.join('')
}

export function createGroupGoalsService(ctx, {
  getState,
  commitState,
  withStateLock,
  ownerOf,
  botOf,
  roomOf,
  resolveBotRef,
  isMain,
  isAdminOf,
  pickRoom,
  logRoom,
  emitRoomEvent,
  onStateChanged,
  getRoomReports,
  getGroups,
  deliverGoalOutcome,
  warn = () => {},
} = {}) {
  let localChain = Promise.resolve()
  const runLocked = typeof withStateLock === 'function'
    ? withStateLock
    : (fn) => {
        const next = localChain.then(() => fn())
        localChain = next.then(() => undefined, () => undefined)
        return next
      }

  const resolveCaller = (agent) => {
    const id = agent?.id ?? agent?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const live = ctx.agents?.get?.(id)
    if (live && live !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  const visibleRoomsFor = (botId) => {
    const state = getState?.()
    return Object.values(state?.rooms ?? {}).filter(
      r => r && (isMain?.(botId) || (r.members ?? []).includes(botId)),
    )
  }

  const memberOfRoom = room => (ref) => {
    try {
      const bot = resolveBotRef?.(ref)
      return bot && (room.members ?? []).includes(bot.id) ? bot : undefined
    } catch {
      return undefined
    }
  }
  const memberNamesOfRoom = room => (room.members ?? []).map(id => botOf?.(id)?.name).filter(Boolean)
  const nameOf = id => botOf?.(id)?.name ?? 'a member'

  function ledgerLines(goal) {
    const lines = [`Goal: ${goal.title}`, `Objective: ${goal.objective}`, `Done when: ${goal.acceptance}`]
    if ((goal.constraints ?? []).length > 0) lines.push('Rules:', ...goal.constraints.map(rule => `- ${rule}`))
    lines.push('Stages:')
    ;(goal.stages ?? []).forEach((stage, index) => {
      const n = index + 1
      if (stage.status === 'passed') lines.push(`[passed] ${n}. ${stage.title}`)
      else if (index === goal.current) {
        lines.push(`[current] ${n}. ${stage.title} — done when: ${stage.acceptance}`)
        for (const task of stage.tasks ?? []) {
          const idTag = task.id ? ` (${task.id})` : ''
          lines.push(`  - ${nameOf(task.botId)}${idTag}: ${task.task} [${TASK_LABEL[task.status] ?? task.status}]${formatGoalTaskDetails(task)}`)
        }
        if ((stage.reworks ?? 0) > 0) {
          lines.push(`  Sent back ${stage.reworks} ${stage.reworks === 1 ? 'time' : 'times'}. Latest feedback: ${stage.feedback ?? ''}`)
        }
      } else {
        lines.push(`[next] ${n}. ${stage.title}: ${[...new Set((stage.tasks ?? []).map(task => nameOf(task.botId)))].join(', ')}`)
      }
    })
    const corrections = (goal.events ?? []).filter(event => event.kind === 'revise' && event.text).slice(-3).map(event => event.text)
    if (corrections.length > 0) lines.push(`Latest corrections from the user: ${corrections.join(' / ')}`)
    return lines
  }

  function memberLines(room, goal, member) {
    const stages = goal.stages ?? []
    const count = stages.length
    const stage = stages[goal.current]
    const lines = [
      `The group works toward: ${goal.title} — ${headOf(goal.objective ?? '', 600)}`,
      ...((goal.constraints ?? []).length > 0 ? [`Rules: ${goal.constraints.join('; ')}`] : []),
    ]
    if (!stage) lines.push('Every stage passed; the admin is checking the whole goal.')
    else {
      lines.push(`Current stage ${goal.current + 1} "${stage.title}", done when: ${stage.acceptance}`)
      const allTasks = stage.tasks ?? []
      const myTasks = allTasks.filter(task => task.botId === member.id)
      const otherTasks = allTasks.filter(task => task.botId !== member.id)
      if (myTasks.length === 0) lines.push('assigned_to_me: none in this stage.')
      else {
        lines.push('assigned_to_me:')
        for (const task of myTasks) {
          const idTag = task.id ? ` (${task.id})` : ''
          lines.push(`  - ${nameOf(task.botId)}${idTag}: ${task.task} [${TASK_LABEL[task.status] ?? task.status}]${formatGoalTaskDetails(task)}`)
        }
      }
      if (otherTasks.length > 0) {
        lines.push('Current stage tasks:')
        for (const task of otherTasks) {
          const idTag = task.id ? ` (${task.id})` : ''
          lines.push(`  - ${nameOf(task.botId)}${idTag}: ${task.task} [${TASK_LABEL[task.status] ?? task.status}]${formatGoalTaskDetails(task)}`)
        }
      }
      if (goal.status === 'active' && myTasks.length > 0) {
        lines.push('Update only your own assigned task via omnimux_bot_group_goal action="report" (status, note, deliverable, blocker).')
      }
    }
    lines.push('Work only toward this. When you finish your task, end your reply with the evidence: files changed, commands run, and observed output.')
    if (goal.status === 'paused') lines.push('The goal is paused: finish only what you are doing now and start no new stage work.')
    return { lines, stage: `${stage === undefined ? count : goal.current + 1}/${count}` }
  }

  function buildGoalPlan(room, actorId) {
    const goal = room?.goal
    if (!goal) return undefined
    const currentIndex = Number.isInteger(goal.current) ? goal.current : -1
    const stages = (goal.stages ?? []).map((stage, index) => ({
      index: index + 1,
      id: stage.id,
      title: stage.title,
      acceptance: stage.acceptance,
      status: stage.status,
      isCurrent: index === currentIndex,
      tasks: (stage.tasks ?? []).map(task => ({
        id: task.id,
        ownerId: task.botId,
        ownerName: nameOf(task.botId),
        task: task.task,
        status: task.status,
        assignedToMe: actorId !== 'user' && task.botId === actorId,
        ...(task.note ? { note: task.note } : {}),
        ...(task.deliverable ? { deliverable: task.deliverable } : {}),
        ...(task.blocker ? { blocker: task.blocker } : {}),
      })),
    }))
    const currentStage = stages[currentIndex]
    const assignedToMe = currentStage
      ? currentStage.tasks.filter(task => task.assignedToMe).map(task => ({ ...task, stage: currentStage.index }))
      : []
    return {
      id: goal.id,
      title: goal.title,
      status: goal.status,
      currentStage: currentStage ? currentStage.index : 0,
      stages,
      assigned_to_me: assignedToMe,
    }
  }

  function goalBlock(room, member, { nudge = false, resume = false } = {}) {
    const goal = room?.goal
    if (!goal || goal.status === 'complete' || goal.status === 'stopped') return ''
    const isAdmin = Boolean(isAdminOf?.(room, member.id))
    let block
    if (goal.status === 'drafting') {
      block = isAdmin
        ? ['<group_goal status="drafting">', `The user wants this group to reach a goal: ${goal.brief ?? ''}`, CLEAN_DUTY_DRAFT, '</group_goal>'].join('\n')
        : ['<group_goal status="drafting">', `The admin is aligning a new goal for this group with the user: ${headOf(goal.brief ?? '', 300)}. Help with facts when asked.`, '</group_goal>'].join('\n')
    } else if (isAdmin) {
      block = [`<group_goal status="${goal.status}">`, ...ledgerLines(goal), dutyOf(goal), '</group_goal>'].join('\n')
    } else {
      const view = memberLines(room, goal, member)
      block = [`<group_goal status="${goal.status}" stage="${view.stage}">`, ...view.lines, '</group_goal>'].join('\n')
    }
    if (isAdmin && nudge) block += `\n${CLEAN_NUDGE_LINE}`
    if (isAdmin && resume) block += `\n${RESUME_LINE}`
    return block
  }

  function formatPendingSuffix(goal) {
    const pending = describeGoalPendingConfirmation(goal)
    return pending.required ? `\nPending user confirmation (${pending.status}): ${pending.guidance}` : ''
  }

  function goalLedger(room, member) {
    const goal = room?.goal
    if (!goal) return noGoal(room)
    if (goal.status === 'complete') return `Goal "${goal.title}" is complete.${formatPendingSuffix(goal)}`
    if (goal.status === 'stopped') return `Goal "${goal.title}" was stopped${goal.reason ? `: ${goal.reason}` : ''}.`
    if (goal.status === 'drafting') {
      return isAdminOf?.(room, member.id)
        ? `The user wants this group to reach a goal: ${goal.brief ?? ''}`
        : `The admin is aligning a new goal for this group with the user: ${headOf(goal.brief ?? '', 300)}. Help with facts when asked.`
    }
    const base = isAdminOf?.(room, member.id) ? ledgerLines(goal).join('\n') : memberLines(room, goal, member).lines.join('\n')
    return `${base}${formatPendingSuffix(goal)}`
  }

  async function mutateRoom(roomId, mutator) {
    return runLocked(async () => {
      const state = getState()
      const current = findRoom(state, roomId)
      const nextRoom = structuredClone(current)
      const outcome = await mutator(nextRoom, state)
      if (outcome?.noSave) return { room: current, ...outcome }
      await commitState({
        ...state,
        rooms: { ...state.rooms, [roomId]: nextRoom },
      })
      onStateChanged?.()
      return { room: nextRoom, ...outcome }
    })
  }

  function formatGoalNotice(line = {}) {
    switch (line.event) {
      case 'draft': return 'The user asked for a goal for this group; the admin is aligning it with them.'
      case 'start': return `Goal "${line.title}" started with ${line.count} stages; stage 1 "${line.next ?? ''}" is current.`
      case 'pass': return line.next !== undefined
        ? `Goal "${line.title}": stage ${line.stage} of ${line.count} passed; stage ${line.stage + 1} "${line.next}" is current.`
        : `Goal "${line.title}": stage ${line.stage} of ${line.count} passed; every stage passed.`
      case 'rework': return `Goal "${line.title}": stage ${line.stage} was sent back: ${line.text ?? ''}`
      case 'revise': return `Goal "${line.title}" was changed: ${line.text ?? ''}`
      case 'pause': return line.text
        ? `Goal "${line.title}" is paused (${line.text}). Start no new stage work.`
        : `Goal "${line.title}" is paused. Start no new stage work.`
      case 'resume': return `Goal "${line.title}" is resumed.`
      case 'complete': return `Goal "${line.title}" is complete.`
      case 'stop': return `Goal "${line.title}" was stopped: ${line.text ?? ''}`
      default: return line.text ?? ''
    }
  }

  async function announce(room, reply) {
    if (!reply) return
    const text = formatGoalNotice(reply)
    await logRoom?.(room, {
      from: 'system',
      fromName: 'OmniMux Bots',
      who: 'OmniMux Bots',
      kind: 'notice',
      reason: 'goal',
      ...reply,
      ...(reply.text !== undefined ? { detail: reply.text } : {}),
      text,
    })
  }

  function notifyMainGoalOutcome(room, goal, { by, fromOwnChat = false, skip = false, cancellationFailed = false } = {}) {
    if (skip || (goal?.status !== 'complete' && goal?.status !== 'stopped')) return
    const state = getState?.()
    const mainBotId = state?.mainBotIds?.[0]
    if (!mainBotId || !botOf?.(mainBotId)) return
    if (fromOwnChat && by === mainBotId) return
    if (getRoomReports?.()?.hasRoomReportFor?.(room.id, mainBotId) === true) return
    const pending = describeGoalPendingConfirmation(goal)
    const text = goal.status === 'complete'
      ? `Goal "${goal.title}" in "${room.name}" is complete.\nSummary: ${goal.summary}\nEvidence: ${goal.evidence}\nSession goal handoff (pending user confirmation): ${pending.guidance}`
      : `Goal "${goal.title}" in "${room.name}" was stopped${goal.reason ? `: ${goal.reason}` : ''}.\nTell the user if it matters to them.`
    const report = cancellationFailed
      ? text + '\nMember session cancellation was not confirmed. Check for active turns before continuing.'
      : text
    void deliverGoalOutcome?.({
      botId: mainBotId,
      roomId: room.id,
      text: report,
      note: goal.status === 'complete' ? 'goal complete' : 'goal stopped',
    })?.catch(err => warn('omnimux-bots: goal outcome report failed', err))
  }

  async function executeGoalAction(roomId, args = {}, { actor = 'user', fromInsideTargetRoom = false, fromOwnChat = false } = {}) {
    const action = String(args?.action ?? '').trim()
    const isUser = actor === 'user' || actor === undefined
    let postStopKind = null
    let resultRef
    let resultPlan
    let nextPrompt = ''

    const stateBefore = getState?.()
    const rawRoomBefore = stateBefore?.rooms && Object.hasOwn(stateBefore.rooms, roomId) ? stateBefore.rooms[roomId] : undefined
    if (!isUser) {
      const actorBotBefore = stateBefore?.bots?.[actor]
      const isPrivateBefore = actorBotBefore?.private === true
      const canAccessBefore = !isPrivateBefore && (isMain?.(actor) || Boolean(rawRoomBefore && (rawRoomBefore.members ?? []).includes(actor)))
      if (!canAccessBefore) {
        if (isSessionLocalPlanId(roomId)) {
          throw sessionScopeMismatchError(String(roomId).trim())
        }
        throw new BotError('forbidden', 'You do not have access to that group goal.')
      }
    }
    if (!rawRoomBefore && isSessionLocalPlanId(roomId)) {
      throw sessionScopeMismatchError(String(roomId).trim())
    }

    const { room } = await mutateRoom(roomId, async (nextRoom, state) => {
      const actorBot = isUser ? undefined : state.bots?.[actor]
      const isPrivateActor = !isUser && actorBot?.private === true
      const canAccess = isUser || (!isPrivateActor && (isMain?.(actor) || (nextRoom.members ?? []).includes(actor)))
      if (!canAccess) {
        throw new BotError('forbidden', 'You do not have access to that group goal.')
      }
      if (typeof args?.task_id === 'string' && isSessionLocalPlanId(args.task_id)) {
        throw sessionScopeMismatchError(args.task_id.trim())
      }
      const admin = (nextRoom.members ?? []).map(id => state.bots?.[id]).filter(Boolean).find(b => isAdminOf?.(nextRoom, b.id))
      if (action === 'show') {
        const text = isUser
          ? (nextRoom.goal ? `${ledgerLines(nextRoom.goal).join('\n')}${formatPendingSuffix(nextRoom.goal)}` : noGoal(nextRoom))
          : goalLedger(nextRoom, actorBot ?? { id: actor })
        resultRef = text
        resultPlan = buildGoalPlan(nextRoom, isUser ? 'user' : actor)
        return { noSave: true, text, plan: resultPlan }
      }
      const of = memberOfRoom(nextRoom)
      if (action === 'report') {
        if (isUser || (isMain?.(actor) && !(nextRoom.members ?? []).includes(actor))) {
          throw new BotError('forbidden', 'Use action="task" to update member tasks; action="report" is for assigned group members updating their own task.')
        }
        const reportRes = reportGoalTask(nextRoom, args, actor, of)
        if (reportRes?.error) {
          throw new BotError(reportRes.code ?? 'invalid', reportRes.error)
        }
        resultRef = reportRes
        nextPrompt = 'Reported. The Main Bot and group admin see your updated status, deliverable, and blocker.'
        return { res: reportRes }
      }
      if (!isUser && !isMain?.(actor) && !isAdminOf?.(nextRoom, actor)) {
        throw new BotError(
          'forbidden',
          admin
            ? `Only ${admin.name}, the admin of "${nextRoom.name}", or a Main Bot can change its goal.`
            : `Only a Main Bot can change the goal of "${nextRoom.name}".`,
        )
      }
      if ((action === 'draft' || action === 'start' || action === 'resume') && !admin) {
        throw new BotError('conflict', `"${nextRoom.name}" has no admin, and a goal needs one to run it.`)
      }

      if (action === 'clear') {
        const g = nextRoom.goal
        if (!g) throw new BotError('not-found', noGoal(nextRoom))
        if (g.status === 'active' || g.status === 'paused') {
          throw new BotError('conflict', `The goal of "${nextRoom.name}" is ${g.status}; clear requires drafting, complete, or stopped.`)
        }
        if (g.status === 'drafting') delete nextRoom.goal
        else archiveGoal(nextRoom)
        return { cleared: true }
      }

      const names = memberNamesOfRoom(nextRoom)
      let res
      switch (action) {
        case 'draft':
          res = draftGoal(nextRoom, { brief: args.brief, title: args.title, by: actor })
          nextPrompt = 'Aligning. Ask the user only what is still open, then call omnimux_bot_group_goal start.'
          break
        case 'start':
          res = startGoal(nextRoom, args, actor, of, names)
          nextPrompt = 'Started. Hand out stage 1 tasks now.'
          break
        case 'revise':
          res = reviseGoal(nextRoom, args, actor, of, names)
          nextPrompt = 'Changed. Tell the group what changed and continue the current stage.'
          break
        case 'task':
          res = taskGoal(nextRoom, args, actor, of, names)
          break
        case 'pass':
          res = passGoal(nextRoom, args, actor)
          nextPrompt = res.goal === undefined ? ''
            : res.goal.stages[res.goal.current] !== undefined
              ? `Stage ${res.goal.current} passed. Stage ${res.goal.current + 1} "${res.goal.stages[res.goal.current].title}" is current.`
              : 'Every stage passed. Check overall acceptance and call omnimux_bot_group_goal complete.'
          break
        case 'rework':
          res = reworkGoal(nextRoom, args, actor, of, names)
          nextPrompt = res.autoPaused
            ? 'Paused after repeated reworks on this stage. Wait for the user to review and resume.'
            : 'Sent back for rework.'
          break
        case 'complete':
          res = completeGoal(nextRoom, args, actor)
          nextPrompt = 'Complete. Tell the user what was delivered.'
          break
        case 'pause':
          res = pauseGoal(nextRoom, actor, Date.now(), args.reason)
          nextPrompt = 'Paused. Start no new stage work until the goal is resumed.'
          break
        case 'resume':
          res = resumeGoal(nextRoom, actor)
          nextPrompt = 'Resumed. Take the next step now.'
          break
        case 'stop':
          res = stopGoal(nextRoom, args.reason, actor)
          nextPrompt = 'Stopped.'
          postStopKind = fromInsideTargetRoom ? 'others' : 'all'
          break
        default:
          throw new BotError('invalid', `Unknown goal action "${action}".`)
      }

      if (res?.error) {
        throw new BotError(res.code ?? 'invalid', res.error)
      }
      resultRef = res
      if (res?.reply) await announce(nextRoom, res.reply)
      return { res }
    })

    if (action === 'show') {
      const pendingUserConfirmation = describeGoalPendingConfirmation(room.goal)
      return {
        room,
        pendingUserConfirmation,
        text: resultRef ?? (room.goal ? `${ledgerLines(room.goal).join('\n')}${formatPendingSuffix(room.goal)}` : noGoal(room)),
        ...(resultPlan ? { plan: resultPlan } : {}),
      }
    }

    if (action === 'clear') {
      emitRoomEvent?.({ kind: 'goal', roomId })
      return { room, goal: undefined, text: `Cleared goal for "${room.name}".` }
    }

    // The goal is already durable. Finish its report and event even when
    // member cancellation fails, then surface the failure to the caller.
    let stopFailure
    try {
      if (postStopKind === 'others') {
        await getGroups?.()?.stopOtherRoomWork?.(roomId, actor, { reason: args.reason ?? 'Goal stopped' })
      } else if (postStopKind === 'all') {
        await getGroups?.()?.stopRoomWork?.(roomId, { reason: args.reason ?? 'Goal stopped' })
      }
    } catch (error) {
      stopFailure = error instanceof Error ? error : new BotError('unavailable', 'Group cancellation could not be confirmed.')
    }

    if (action === 'complete' || action === 'stop') {
      const mainBotId = getState?.()?.mainBotIds?.[0]
      const mainWaiting = mainBotId !== undefined && getRoomReports?.()?.hasRoomReportFor?.(roomId, mainBotId) === true
      notifyMainGoalOutcome(room, resultRef?.goal, { by: actor, fromOwnChat, skip: mainWaiting, cancellationFailed: Boolean(stopFailure) })
    }
    if (action === 'complete' || action === 'stop' || action === 'pause' || resultRef?.autoPaused === true) {
      void getRoomReports?.()?.settleRoomReports?.(roomId)?.catch?.(() => {})
    }

    // If user triggers draft or resume via HTTP, wake group admin via groups service
    if (isUser && (action === 'draft' || action === 'resume')) {
      const textPrompt = action === 'draft'
        ? `[Goal request]\n${String(args.brief ?? '').trim()}`
        : '[Goal resumed]'
      void getGroups?.()?.triggerGoalTurn?.(roomId, action, textPrompt)?.catch?.(err => warn('omnimux-bots: triggerGoalTurn failed', err))
    }

    emitRoomEvent?.({ kind: 'goal', roomId, goal: room.goal })

    if (stopFailure) throw stopFailure
    const viewer = isUser ? { id: 'user' } : (botOf?.(actor) ?? { id: actor })
    const summaryText = isUser
      ? (room.goal ? ledgerLines(room.goal).join('\n') : noGoal(room))
      : goalLedger(room, viewer)
    const plan = buildGoalPlan(room, isUser ? 'user' : actor)
    return {
      room,
      goal: room.goal,
      ...(plan ? { plan } : {}),
      text: nextPrompt ? `${summaryText}\n${nextPrompt}` : summaryText,
    }
  }

  async function goalDrive(room, round) {
    const goal = room?.goal
    const admin = room?.admin ? botOf?.(room.admin) : undefined
    if (!goal || goal.status !== 'active' || goal.idle === true || !admin || !(room.members ?? []).includes(admin.id)) return
    if (round?.stoppedOnly === true || (round?.slots?.length ?? 0) === 0) return

    const workedByOther = (round.slots ?? []).some(slot => slot.worked === true && slot.id !== admin.id)
    const adminPassedOnNudge = round.goalNudge === true && (round.slots ?? []).some(slot => slot.id === admin.id && slot.status === 'passed')

    const { nextIdle, nudgeCount } = await mutateRoom(room.id, (nextRoom) => {
      const g = nextRoom.goal
      if (!g || g.status !== 'active' || g.idle === true) return { noSave: true, nextIdle: true }
      if (round.userMessage === true || workedByOther) g.nudges = 0
      if (adminPassedOnNudge || (g.nudges ?? 0) >= GOAL_IDLE_NUDGES) {
        g.idle = true
        g.revision = (g.revision ?? 0) + 1
        g.updatedAt = Date.now()
        return { nextIdle: true, nudgeCount: g.nudges }
      }
      g.nudges = (g.nudges ?? 0) + 1
      g.revision = (g.revision ?? 0) + 1
      g.updatedAt = Date.now()
      return { nextIdle: false, nudgeCount: g.nudges }
    })

    if (nextIdle) {
      emitRoomEvent?.({ kind: 'goal', roomId: room.id })
      return
    }
    try {
      await getGroups?.()?.triggerGoalTurn?.(room.id, 'nudge', '[Goal check]')
    } catch (err) {
      warn(`omnimux-bots: goal nudge #${nudgeCount} failed`, err)
      await mutateRoom(room.id, (nextRoom) => {
        if (!nextRoom.goal) return { noSave: true }
        nextRoom.goal.idle = true
        nextRoom.goal.revision = (nextRoom.goal.revision ?? 0) + 1
        nextRoom.goal.updatedAt = Date.now()
        return {}
      }).catch(() => {})
      void getRoomReports?.()?.settleRoomReports?.(room.id)?.catch(() => {})
    }
  }

  async function goalUserStopped(roomId) {
    const room = roomOf?.(roomId)
    if (room?.goal?.status !== 'active') return
    await mutateRoom(roomId, (nextRoom) => {
      if (nextRoom.goal?.status !== 'active') return { noSave: true }
      nextRoom.goal.idle = true
      nextRoom.goal.revision = (nextRoom.goal.revision ?? 0) + 1
      nextRoom.goal.updatedAt = Date.now()
      return {}
    }).catch(() => {})
    emitRoomEvent?.({ kind: 'goal', roomId })
    void getRoomReports?.()?.settleRoomReports?.(roomId)?.catch(() => {})
  }

  async function markGoalIdleOnStartup(roomId) {
    const room = roomOf?.(roomId)
    if (room?.goal?.status !== 'active' || room.goal.idle === true) return false
    const res = await mutateRoom(roomId, async (nextRoom) => {
      if (nextRoom.goal?.status !== 'active' || nextRoom.goal.idle === true) {
        return { noSave: true, changed: false }
      }
      nextRoom.goal.idle = true
      nextRoom.goal.revision = (nextRoom.goal.revision ?? 0) + 1
      nextRoom.goal.updatedAt = Date.now()
      return { changed: true }
    }).catch(() => ({ changed: false }))
    if (res?.changed) emitRoomEvent?.({ kind: 'goal', roomId })
    return Boolean(res?.changed)
  }

  async function goalUserMessage(roomId) {
    const room = roomOf?.(roomId)
    const goal = room?.goal
    const stage = goal?.stages?.[goal.current]
    const hasReworkStreak = (stage?.reworksSinceResume ?? 0) > 0
    if (!goal || (goal.idle === undefined && (goal.nudges ?? 0) === 0 && !hasReworkStreak)) return
    await mutateRoom(roomId, (nextRoom) => {
      const g = nextRoom.goal
      if (!g) return { noSave: true }
      delete g.idle
      g.nudges = 0
      const st = g.stages?.[g.current]
      if (st && (st.reworksSinceResume ?? 0) > 0) st.reworksSinceResume = 0
      g.revision = (g.revision ?? 0) + 1
      g.updatedAt = Date.now()
      return {}
    }).catch(() => {})
  }

  async function goalAdminCleared(roomId, reason = 'no admin is assigned') {
    const room = roomOf?.(roomId)
    if (room?.goal?.status !== 'active') return false
    const res = await mutateRoom(roomId, async (nextRoom) => {
      if (nextRoom.goal?.status !== 'active') return { noSave: true }
      const paused = pauseGoal(nextRoom, 'system', Date.now(), reason)
      if (paused.error) return { noSave: true }
      await announce(nextRoom, paused.reply)
      return { paused }
    })
    if (res.paused) {
      emitRoomEvent?.({ kind: 'goal', roomId })
      void getRoomReports?.()?.settleRoomReports?.(roomId)?.catch(() => {})
      return true
    }
    return false
  }

  async function markGoalTasks(roomId, botId, from, to, note) {
    const room = roomOf?.(roomId)
    const goal = room?.goal
    if (!goal || (goal.status !== 'active' && goal.status !== 'paused')) return false
    const stage = goal.stages?.[goal.current]
    if (!stage || !(stage.tasks ?? []).some(t => t.botId === botId && (from === undefined || t.status === from))) {
      return false
    }
    let changed = false
    await mutateRoom(roomId, (nextRoom) => {
      const g = nextRoom.goal
      const st = g?.stages?.[g.current]
      if (!g || !st || (g.status !== 'active' && g.status !== 'paused')) return { noSave: true }
      for (const task of st.tasks ?? []) {
        if (task.botId !== botId) continue
        if (from !== undefined && task.status !== from) continue
        if (to !== undefined) task.status = to
        if (note !== undefined) task.note = note
        changed = true
      }
      if (!changed) return { noSave: true }
      g.revision = (g.revision ?? 0) + 1
      g.updatedAt = Date.now()
      return {}
    }).catch(() => {})
    if (changed) emitRoomEvent?.({ kind: 'goal', roomId })
    return changed
  }

  async function goalMemberRemoved(roomId, botId) {
    return markGoalTasks(roomId, botId, undefined, 'pending', 'Member left the group; use revise to reassign')
  }

  const groupGoalTool = defineTool({
    name: 'omnimux_bot_group_goal',
    description: 'Read, report own assigned task, or manage a group goal. Members: show, report; Main/admin: full lifecycle.',
    parameters: {
      group: { type: 'string', description: 'Group id/name; omit inside group.' },
      action: { type: 'string', required: true, enum: ['show', 'report', 'draft', 'start', 'revise', 'task', 'pass', 'rework', 'complete', 'pause', 'resume', 'stop'], description: 'Goal verb.' },
      title: { type: 'string', description: 'Title (<=80).' },
      brief: { type: 'string', description: 'Draft brief.' },
      objective: { type: 'string', description: 'Outcome.' },
      acceptance: { type: 'string', description: 'Done criteria.' },
      constraints: { type: 'array', items: { type: 'string' }, description: 'Rules.' },
      stages: {
        type: 'array',
        description: 'Stages (title, acceptance, tasks).',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            acceptance: { type: 'string' },
            tasks: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                properties: {
                  bot: { type: 'string' },
                  task: { type: 'string' },
                },
              },
            },
          },
        },
      },
      bot: { type: 'string', description: 'Member for task/rework.' },
      task_id: { type: 'string', description: 'Task id.' },
      stage: { type: 'integer', description: '1-based stage.' },
      status: { type: 'string', enum: ['pending', 'working', 'reported', 'done'], description: 'Task status.' },
      note: { type: 'string', description: 'Task note.' },
      deliverable: { type: 'string', description: 'Output summary.' },
      blocker: { type: 'string', description: 'Blocker reason.' },
      evidence: { type: 'string', description: 'Check evidence.' },
      reason: { type: 'string', description: 'Reason.' },
      summary: { type: 'string', description: 'Final summary.' },
    },
    isConcurrencySafe: args => args?.action === 'show',
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) {
        throw new BotError('stale', 'An active team Bot session is required to call omnimux_bot_group_goal.')
      }
      const { owner, bot } = caller
      const targetGroup = typeof args?.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined
      const room = targetGroup
        ? pickRoom?.(targetGroup, bot.id)
        : (owner.room ?? undefined)
      if (targetGroup && !room) {
        if (isSessionLocalPlanId(targetGroup)) {
          throw sessionScopeMismatchError(targetGroup)
        }
        if (bot.private === true || !isMain?.(bot.id)) {
          throw new BotError('forbidden', 'You do not have access to that group goal.')
        }
        throw new BotError('not-found', `Group "${targetGroup}" was not found.`)
      }
      if (bot.private === true) {
        throw new BotError('forbidden', 'You do not have access to that group goal.')
      }
      if (!room) {
        throw new BotError('invalid', 'Specify which group chat to access.')
      }
      const fromInsideTargetRoom = Boolean(owner.room?.id === room.id || owner.task?.roomId === room.id)
      const fromOwnChat = !owner.room && !owner.task
      const res = await executeGoalAction(room.id, args, {
        actor: bot.id,
        fromInsideTargetRoom,
        fromOwnChat,
      })
      return res.text
    },
  })

  const entries = [
    {
      def: groupGoalTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        if (!caller || caller.bot.private === true) return false
        return Boolean(caller.owner.room || visibleRoomsFor(caller.bot.id).length > 0)
      },
    },
  ]

  const definitions = entries.map(e => e.def)
  const disposers = typeof ctx.tools?.register === 'function'
    ? entries.map(e => registerBotTool(ctx.tools, e.def, e.when))
    : []

  return {
    definitions,
    BRIEF_MAX,
    GOAL_IDLE_NUDGES,
    goalBlock,
    goalLedger,
    executeGoalAction,
    applyGoalAction: (roomId, body, { actor = 'user' } = {}) => executeGoalAction(roomId, body, { actor }),
    goalDrive,
    goalUserStopped,
    markGoalIdleOnStartup,
    goalUserMessage,
    goalAdminCleared,
    goalMemberRemoved,
    goalTaskWorking: (roomId, botId) => markGoalTasks(roomId, botId, 'pending', 'working'),
    goalTaskReported: (roomId, botId) => markGoalTasks(roomId, botId, 'working', 'reported'),
    goalTaskReset: (roomId, botId, note) => markGoalTasks(roomId, botId, 'working', 'pending', note),
    close() {
      for (const release of disposers.reverse()) {
        try { release?.() } catch {}
      }
    },
  }
}
