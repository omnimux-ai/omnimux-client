import { randomBytes, randomUUID } from 'node:crypto'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { BOTS_ROOM_EVENT } from '../protocol.js'
import { sliceSafe } from './delivery.js'
import { BotError, findRoom } from './state.js'

const OPEN_STATUSES = Object.freeze(['active', 'review', 'blocked'])
const GOAL_MAX = 200
const PROGRESS_MAX = 300
const RESULT_MAX = 2000
const NOTE_MAX = 500
const NOTES_MAX = 50
const REASON_MAX = 500
export const ROOM_TODO_MAX = 100
export const ROOM_TODO_TEXT_MAX = 200

const oneLine = (text, max) => sliceSafe(String(text ?? '').replace(/\s+/g, ' ').trim(), max)
const newTaskId = () => `t_${randomBytes(4).toString('hex')}`

export function openTasksOf(room) {
  const map = room?.tasks && typeof room.tasks === 'object' && !Array.isArray(room.tasks) ? room.tasks : {}
  return Object.values(map)
    .filter(t => t && OPEN_STATUSES.includes(t.status))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

export function pastTasksOf(room) {
  const map = room?.tasks && typeof room.tasks === 'object' && !Array.isArray(room.tasks) ? room.tasks : {}
  return Object.values(map)
    .filter(t => t && !OPEN_STATUSES.includes(t.status))
    .sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
}

export function blockedLine(blocked) {
  if (!blocked) return 'blocked'
  if (blocked.cause === 'stopped') return 'stopped by the user'
  if (blocked.cause === 'restarted') return 'not updated after DeepSeek Harness restarted'
  return `model call failed (${blocked.code ?? 'error'}${blocked.status ? ` ${blocked.status}` : ''})`
}

export function createGroupTasksService(ctx, {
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
  emitRoomEvent,
  onStateChanged,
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

  const resolveTargetBotId = (ref, fallbackBotId) => {
    const trimmed = String(ref ?? '').trim()
    if (!trimmed) return fallbackBotId
    const byId = botOf?.(trimmed)
    if (byId?.id) return byId.id
    if (typeof resolveBotRef === 'function') {
      try {
        const resolved = resolveBotRef(trimmed)
        if (resolved?.id) return resolved.id
      } catch {}
    }
    const bots = Object.values(getState?.()?.bots ?? {})
    const exact = bots.find(b => b?.name === trimmed)
    if (exact?.id) return exact.id
    const folded = trimmed.toLowerCase()
    return bots.find(b => String(b?.name ?? '').trim().toLowerCase() === folded)?.id ?? trimmed
  }

  function pickTask(room, id, botId) {
    const map = room?.tasks && typeof room.tasks === 'object' ? room.tasks : {}
    if (id !== undefined && String(id).trim() !== '') return map[String(id).trim()]
    return openTasksOf(room).filter(task => task.botId === botId).at(-1)
  }

  function formatTaskBoard(room, selfId) {
    const open = openTasksOf(room).map((task) => {
      const bot = botOf?.(task.botId)
      const mine = task.botId === selfId ? ' (yours)' : ''
      const progress = task.progress ? `\n  progress: ${task.progress}` : ''
      const blocked = task.blocked ? `\n  blocked: ${blockedLine(task.blocked)}` : ''
      return `- ${task.id} | ${bot?.name ?? task.botId} | ${task.status} | ${task.goal}${mine}${progress}${blocked}`
    })
    const past = pastTasksOf(room)
    const lines = [`Tasks in "${room.name}"${open.length === 0 ? ': none open.' : ':'}`, ...open]
    if (past.length > 0) {
      lines.push(`${past.length} finished or cancelled in history.`)
    }
    return lines.join('\n')
  }

  async function mutateRoom(roomId, mutator) {
    return runLocked(async () => {
      const state = getState()
      const current = findRoom(state, roomId)
      const nextRoom = structuredClone(current)
      const outcome = mutator(nextRoom, state)
      if (outcome?.noSave) return { room: current, ...outcome }
      await commitState({
        ...state,
        rooms: { ...state.rooms, [roomId]: nextRoom },
      })
      onStateChanged?.()
      return { room: nextRoom, ...outcome }
    })
  }

  async function applyTaskAction(roomId, botId, args = {}, { actorIsAdmin = false } = {}) {
    const action = String(args.action ?? '').trim()
    const res = await mutateRoom(roomId, (room) => {
      room.tasks ??= {}
      if (action === 'show') {
        return { noSave: true, text: formatTaskBoard(room, botId) }
      }
      if (action === 'open') {
        const text = oneLine(args.goal, GOAL_MAX)
        if (!text) throw new BotError('invalid', 'A group task requires a one-line goal.')
        const at = Date.now()
        const task = { id: newTaskId(), botId, goal: text, status: 'active', startedAt: at, updatedAt: at, progress: '' }
        room.tasks[task.id] = task
        return { task }
      }
      if (action === 'update') {
        const task = pickTask(room, args.id, botId)
        if (!task) throw new BotError('not-found', 'No open task of yours in this group. Open one first or pass id.')
        if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
        if (task.botId !== botId) throw new BotError('forbidden', `Task ${task.id} belongs to another member.`)
        if (args.status !== undefined && !OPEN_STATUSES.includes(args.status)) {
          throw new BotError('invalid', `Running task status must be one of ${OPEN_STATUSES.join(', ')}.`)
        }
        if (task.blocked !== undefined) {
          task.status = task.blocked.from ?? 'active'
          delete task.blocked
        }
        if (args.status !== undefined) task.status = args.status
        if (args.progress !== undefined) task.progress = oneLine(args.progress, PROGRESS_MAX)
        task.updatedAt = Date.now()
        return { task }
      }
      if (action === 'complete') {
        const task = pickTask(room, args.id, botId)
        if (!task) throw new BotError('not-found', 'No open task of yours in this group.')
        if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
        if (task.botId !== botId) throw new BotError('forbidden', `Task ${task.id} belongs to another member.`)
        const text = oneLine(args.result, RESULT_MAX)
        if (!text) throw new BotError('invalid', 'A completed task requires a result summary.')
        task.status = 'done'
        delete task.blocked
        task.result = text
        task.updatedAt = Date.now()
        return { task }
      }
      if (action === 'cancel') {
        const targetBotId = args.bot ? resolveTargetBotId(args.bot, botId) : botId
        const task = pickTask(room, args.id, targetBotId)
        if (!task) throw new BotError('not-found', 'No open task found to cancel.')
        if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
        if (task.botId !== botId && !actorIsAdmin) {
          throw new BotError('forbidden', `Task ${task.id} belongs to another member; only its owner, group admin, or Main Bot can cancel it.`)
        }
        task.status = 'cancelled'
        delete task.blocked
        const why = oneLine(args.reason, REASON_MAX)
        if (why) task.reason = why
        task.updatedAt = Date.now()
        return { task }
      }
      if (action === 'note') {
        const task = pickTask(room, args.id, botId)
        if (!task) throw new BotError('not-found', 'Task not found.')
        if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
        if (!(room.members ?? []).includes(task.botId)) throw new BotError('conflict', 'Task owner is no longer in this group.')
        const line = oneLine(args.text, NOTE_MAX)
        if (!line) throw new BotError('invalid', 'Write a note first.')
        task.notes ??= []
        task.notes.push({ at: Date.now(), by: args.by ?? (botId || 'user'), text: line })
        if (task.notes.length > NOTES_MAX) task.notes.splice(0, task.notes.length - NOTES_MAX)
        task.updatedAt = Date.now()
        return { task }
      }
      throw new BotError('invalid', `Unknown group task action "${action}". Use open, update, complete, cancel, or show.`)
    })
    if (action !== 'show') {
      emitRoomEvent?.({ kind: 'tasks', roomId, event: BOTS_ROOM_EVENT, task: res.task })
    }
    return res
  }

  async function blockTasks(roomId, botId, cause, since) {
    const room = roomOf?.(roomId)
    if (!room) return 0
    const matchesBot = task => botId === undefined || botId === null || task.botId === botId
    const running = openTasksOf(room).filter(
      task => matchesBot(task) && (task.status !== 'blocked' || task.blocked !== undefined) && (since === undefined || (task.updatedAt ?? 0) < since),
    )
    if (running.length === 0) return 0
    await mutateRoom(roomId, (nextRoom) => {
      nextRoom.tasks ??= {}
      const at = Date.now()
      let count = 0
      for (const task of Object.values(nextRoom.tasks)) {
        if (!task || !OPEN_STATUSES.includes(task.status) || !matchesBot(task)) continue
        if (task.status === 'blocked' && task.blocked === undefined) continue
        if (since !== undefined && (task.updatedAt ?? 0) >= since) continue
        task.blocked = { by: 'system', ...cause, from: task.blocked?.from ?? task.status, at }
        task.status = 'blocked'
        task.updatedAt = at
        count += 1
      }
      return count === 0 ? { noSave: true, count: 0 } : { count }
    })
    emitRoomEvent?.({ kind: 'tasks', roomId })
    return running.length
  }

  async function unblockTasks(roomId, botId) {
    const room = roomOf?.(roomId)
    if (!room) return 0
    const matchesBot = task => botId === undefined || botId === null || task.botId === botId
    const blocked = openTasksOf(room).filter(task => matchesBot(task) && task.blocked !== undefined)
    if (blocked.length === 0) return 0
    await mutateRoom(roomId, (nextRoom) => {
      nextRoom.tasks ??= {}
      const at = Date.now()
      let count = 0
      for (const task of Object.values(nextRoom.tasks)) {
        if (!task || !OPEN_STATUSES.includes(task.status) || !matchesBot(task) || !task.blocked) continue
        task.status = task.blocked.from ?? 'active'
        delete task.blocked
        task.updatedAt = at
        count += 1
      }
      return count === 0 ? { noSave: true, count: 0 } : { count }
    })
    emitRoomEvent?.({ kind: 'tasks', roomId })
    return blocked.length
  }

  async function taskNote(roomId, taskId, text, by = 'user') {
    const line = oneLine(text, NOTE_MAX)
    if (!line) throw new BotError('invalid', 'Write a note first.')
    const res = await mutateRoom(roomId, (room) => {
      const task = room.tasks?.[String(taskId ?? '')]
      if (!task) throw new BotError('not-found', 'Task not found.')
      if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
      if (!(room.members ?? []).includes(task.botId)) throw new BotError('conflict', 'Task owner is no longer in this group.')
      task.notes ??= []
      task.notes.push({ at: Date.now(), by, text: line })
      if (task.notes.length > NOTES_MAX) task.notes.splice(0, task.notes.length - NOTES_MAX)
      task.updatedAt = Date.now()
      return { task }
    })
    emitRoomEvent?.({ kind: 'tasks', roomId, task: res.task })
    return res
  }

  async function taskCancel(roomId, taskId, reason = 'Cancelled by user') {
    const res = await mutateRoom(roomId, (room) => {
      const task = room.tasks?.[String(taskId ?? '')]
      if (!task) throw new BotError('not-found', 'Task not found.')
      if (!OPEN_STATUSES.includes(task.status)) throw new BotError('conflict', 'That task is already finished.')
      task.status = 'cancelled'
      delete task.blocked
      const why = oneLine(reason, REASON_MAX)
      if (why) task.reason = why
      task.updatedAt = Date.now()
      return { task }
    })
    emitRoomEvent?.({ kind: 'tasks', roomId, task: res.task })
    return res
  }

  async function cancelMemberTasks(roomId, botId, reason = 'Removed from group') {
    if (!roomId || !botId) return 0
    const room = roomOf?.(roomId)
    if (!room) return 0
    const open = openTasksOf(room).filter(task => task.botId === botId)
    if (open.length === 0) return 0
    const why = oneLine(reason, REASON_MAX)
    const res = await mutateRoom(roomId, (nextRoom) => {
      nextRoom.tasks ??= {}
      const at = Date.now()
      let count = 0
      for (const task of Object.values(nextRoom.tasks)) {
        if (!task || !OPEN_STATUSES.includes(task.status) || task.botId !== botId) continue
        task.status = 'cancelled'
        delete task.blocked
        if (why) task.reason = why
        task.updatedAt = at
        count += 1
      }
      return count === 0 ? { noSave: true, count: 0 } : { count }
    })
    if ((res?.count ?? 0) > 0) {
      emitRoomEvent?.({ kind: 'tasks', roomId })
    }
    return res?.count ?? 0
  }

  function formatTodos(room) {
    const todos = room.todos ?? []
    const open = todos.filter(item => item.done !== true).length
    const done = todos.length - open
    if (todos.length === 0) return `The shared to-do list of "${room.name}" is empty. Add one with action "add".`
    const order = [...todos].sort((a, b) => Number(a.done === true) - Number(b.done === true) || (a.createdAt ?? 0) - (b.createdAt ?? 0))
    return [
      `Shared to-do list of "${room.name}" (${open} open, ${done} done):`,
      ...order.map(item => `- [${item.done === true ? 'x' : ' '}] ${item.text} (todo ${String(item.id).slice(0, 8)})`),
    ].join('\n')
  }

  function findTodo(room, ref) {
    const wanted = String(ref ?? '').trim()
    if (!wanted) throw new BotError('invalid', 'Pass the to-do id from the list.')
    const todos = room.todos ?? []
    const exact = todos.find(item => item.id === wanted)
    if (exact) return exact
    const matches = todos.filter(item => String(item.id).startsWith(wanted))
    if (matches.length === 1) return matches[0]
    if (matches.length > 1) throw new BotError('conflict', `Multiple to-dos start with "${wanted}". Use a longer id.`)
    throw new BotError('not-found', `No to-do with id "${wanted}" on the list.`)
  }

  async function applyTodoAction(roomId, { action, text, id, done } = {}, actor = 'user') {
    const verb = String(action ?? '').trim()
    const res = await mutateRoom(roomId, (room) => {
      room.todos ??= []
      if (verb === 'list') {
        return { noSave: true, text: formatTodos(room), todos: room.todos }
      }
      if (verb === 'add') {
        const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
        if (!clean) throw new BotError('invalid', 'To-do text cannot be empty.')
        if (clean.length > ROOM_TODO_TEXT_MAX) {
          throw new BotError('invalid', `Keep a to-do under ${ROOM_TODO_TEXT_MAX} characters.`)
        }
        if (room.todos.length >= ROOM_TODO_MAX) {
          throw new BotError('limit', `The shared to-do list is full (${ROOM_TODO_MAX}). Remove or clear items first.`)
        }
        const item = { id: randomUUID(), text: clean, done: false, createdAt: Date.now(), ...(actor ? { createdBy: actor } : {}) }
        room.todos.push(item)
        const open = room.todos.filter(t => t.done !== true).length
        return { item, open, text: `Added "${item.text}" to the shared to-do list of "${room.name}" (${open} open, todo ${item.id.slice(0, 8)}).` }
      }
      if (verb === 'check') {
        const target = findTodo(room, id)
        const next = done === undefined ? target.done !== true : done === true
        if (target.done !== next) {
          target.done = next
          if (next) {
            target.doneAt = Date.now()
            if (actor) target.doneBy = actor
          } else {
            delete target.doneAt
            delete target.doneBy
          }
        }
        const open = room.todos.filter(t => t.done !== true).length
        return { item: target, open, text: `${target.done ? 'Ticked' : 'Unticked'} "${target.text}" (${open} open).` }
      }
      if (verb === 'remove') {
        const target = findTodo(room, id)
        const idx = room.todos.indexOf(target)
        if (idx !== -1) room.todos.splice(idx, 1)
        const open = room.todos.filter(t => t.done !== true).length
        return { item: target, open, text: `Removed "${target.text}" from the shared to-do list of "${room.name}" (${open} open).` }
      }
      if (verb === 'clear') {
        const kept = room.todos.filter(t => t.done !== true)
        const removedCount = room.todos.length - kept.length
        room.todos = kept
        const open = kept.length
        const noun = removedCount === 1 ? 'to-do' : 'to-dos'
        return {
          removedCount,
          open,
          text: removedCount === 0
            ? `No completed to-dos to clear on "${room.name}" (${open} open).`
            : `Cleared ${removedCount} completed ${noun} from "${room.name}" (${open} open).`,
        }
      }
      throw new BotError('invalid', 'Use action "list", "add", "check", "remove", or "clear".')
    })
    if (verb !== 'list') {
      emitRoomEvent?.({ kind: 'todos', roomId })
    }
    return res
  }

  const groupTaskTool = defineTool({
    name: 'omnimux_bot_group_task',
    description: 'Track explicit group board tasks for your current group session (open, update, complete, cancel, or show). Refuses outside group member sessions.',
    parameters: {
      action: { type: 'string', required: true, enum: ['open', 'update', 'complete', 'cancel', 'show'], description: 'Board action to perform.' },
      goal: { type: 'string', description: 'One-line task goal for open.' },
      id: { type: 'string', description: 'Optional task id for update, complete, or cancel; defaults to your newest open task.' },
      status: { type: 'string', enum: ['active', 'review', 'blocked'], description: 'New open status for update.' },
      progress: { type: 'string', description: 'Latest one-line progress note for update.' },
      result: { type: 'string', description: 'Completion summary required for complete.' },
      reason: { type: 'string', description: 'Optional reason for cancel.' },
      bot: { type: 'string', description: 'Target member id or name when admin cancels a member task.' },
      group: { type: 'string', description: 'Optional group id or name; must match your current group session.' },
    },
    isConcurrencySafe: args => args?.action === 'show',
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) {
        throw new BotError('stale', 'An active team Bot session is required to call omnimux_bot_group_task.')
      }
      const { owner, bot } = caller
      if (!owner.groupMember || !owner.room) {
        throw new BotError('forbidden', 'omnimux_bot_group_task must be called inside a group member session.')
      }
      if (typeof args?.group === 'string' && args.group.trim() !== '') {
        const picked = pickRoom?.(args.group.trim(), bot.id)
        if (picked?.id !== owner.room.id) {
          throw new BotError('forbidden', 'Inside a group session you may only update tasks for that group.')
        }
      }
      const actorIsAdmin = Boolean(isMain?.(bot.id) || isAdminOf?.(owner.room, bot.id))
      const res = await applyTaskAction(owner.room.id, bot.id, args, { actorIsAdmin })
      if (args.action === 'show') return res.text
      const task = res.task
      const done = task.status === 'done'
        ? ` Finished: "${task.result}"`
        : task.status === 'cancelled'
          ? ' Cancelled.'
          : ''
      return `${args.action === 'open' ? `Opened ${task.id}: ${task.goal}` : `Updated ${task.id} (${task.status}).`}${done}\n\n${formatTaskBoard(res.room, bot.id)}`
    },
  })

  const groupTodoTool = defineTool({
    name: 'omnimux_bot_group_todo',
    description: 'Read or edit the shared to-do checklist of a group chat (list, add, check, remove, clear; max 100 items).',
    parameters: {
      group: { type: 'string', description: 'Group id or exact name; omit when inside that group.' },
      action: { type: 'string', required: true, enum: ['list', 'add', 'check', 'remove', 'clear'], description: 'Checklist action to run.' },
      text: { type: 'string', description: 'Checklist item text (<= 200 chars) for add.' },
      id: { type: 'string', description: 'To-do id or prefix for check or remove.' },
      done: { type: 'boolean', description: 'Completion state for check (defaults to true).' },
    },
    isConcurrencySafe: args => args?.action === 'list',
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const caller = resolveCaller(exec?.agent)
      if (!caller) {
        throw new BotError('stale', 'An active team Bot session is required to call omnimux_bot_group_todo.')
      }
      const { owner, bot } = caller
      const targetGroup = typeof args?.group === 'string' && args.group.trim() !== '' ? args.group.trim() : undefined
      const room = targetGroup
        ? pickRoom?.(targetGroup, bot.id)
        : (owner.room ?? undefined)
      if (!room) {
        throw new BotError('invalid', 'Specify which group chat to access.')
      }
      const res = await applyTodoAction(room.id, args, bot.id)
      return res.text
    },
  })

  const entries = [
    {
      def: groupTaskTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        return Boolean(caller?.owner?.groupMember && caller?.owner?.room)
      },
    },
    {
      def: groupTodoTool,
      when: ({ agent }) => {
        const caller = resolveCaller(agent)
        if (!caller) return false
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
    applyTaskAction,
    applyTodoAction,
    blockTasks,
    unblockTasks,
    taskNote,
    taskCancel,
    cancelMemberTasks,
    hasRoomTasks: (roomId, botId) => openTasksOf(roomOf?.(roomId)).some(t => !botId || t.botId === botId),
    close() {
      for (const release of disposers.reverse()) {
        try { release?.() } catch {}
      }
    },
  }
}
