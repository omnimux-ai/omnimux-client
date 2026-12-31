import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { BotError } from './state.js'
import { buildGroupReceipt } from './bot-readback.js'
import { pickRoom } from './groups-helpers.js'

export function createGroupTools({
  ctx,
  getState,
  ownerOf,
  isMain,
  privacy,
  coordDb,
  hasCoordDb,
  isSpeakingInRoom,
  readRoomHistory,
  createGroup,
  updateGroup,
  deleteGroup,
  postUserMessage,
  hasActiveRoomTurns,
  hasActiveRoomCalls,
} = {}) {
  function resolveToolCaller(agent) {
    const id = agent?.id ?? agent?.session?.id ?? agent?.sessionId
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const live = ctx.agents?.get?.(id)
    if (live && live !== agent) return undefined
    return { sessionId: id, owner, bot: owner.bot }
  }

  const allRooms = () => Object.values(getState()?.rooms ?? {}).filter(Boolean)
  const visibleRoomsFor = botId => allRooms().filter(r => isMain?.(botId) || (r.members ?? []).includes(botId))

  function requireCallerScope(context) {
    const caller = resolveToolCaller(context?.agent)
    if (!caller) {
      throw new BotError('forbidden', 'Only a Bot session can call group tools.')
    }
    return { sid: caller.sessionId, owner: caller.owner, bot: caller.bot }
  }

  function assertMainBot(owner, action) {
    if (!isMain?.(owner?.bot?.id)) {
      throw new BotError('forbidden', `Only a Main Bot can ${action}.`)
    }
  }

  function assertGroupManager(owner, room, action) {
    const isMainBot = Boolean(isMain?.(owner?.bot?.id))
    const isAdmin = room.admin === owner.bot.id && owner.groupMember && owner.room?.id === room.id
    if (!isMainBot && !isAdmin) {
      throw new BotError('forbidden', `Only a Main Bot or group admin can ${action}.`)
    }
  }

  function assertGroupReader(owner, room) {
    if (isMain?.(owner?.bot?.id)) return
    if ((room.members ?? []).includes(owner.bot.id)) return
    throw new BotError('forbidden', `Bot "${owner.bot.name}" is not a member of group "${room.name}".`)
  }

  const groupCreateTool = defineTool({
    name: 'omnimux_bot_group_create',
    description: 'Create a new multi-Bot group chat room with 2 to 12 non-private members, admin, reply mode, notice, and workspace dirs.',
    parameters: {
      name: { type: 'string', description: 'Optional unique group name; auto-generated from members if omitted.' },
      members: { type: 'array', required: true, items: { type: 'string' }, description: '2-12 Bot names or IDs.' },
      admin: { type: 'string', description: 'Optional admin Bot name or ID within members.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Default responder mode.' },
      notice: { type: 'string', description: 'Optional pinned group notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Optional shared working directory.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Up to 8 extra readable/writable directories.' },
      skill_dirs: { type: 'array', items: { type: 'string' }, description: 'Up to 8 shared workspace or skill folders.' },
      env_profile: { type: 'string', description: 'Optional shared runtime env profile id.' },
      section: { type: 'string', description: 'Optional sidebar section name or ID.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      assertMainBot(owner, 'create groups')
      if (args?.permission !== undefined) {
        throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
      }
      const createPatch = {
        ...(args?.name !== undefined ? { name: args.name } : {}),
        members: args?.members,
        ...(args?.admin !== undefined ? { admin: args.admin } : {}),
        ...(args?.reply_mode !== undefined ? { reply_mode: args.reply_mode } : {}),
        ...(args?.notice !== undefined ? { notice: args.notice } : {}),
        ...(args?.work_dir !== undefined ? { work_dir: args.work_dir } : {}),
        ...(args?.extra_dirs !== undefined ? { extra_dirs: args.extra_dirs } : {}),
        ...(args?.skill_dirs !== undefined ? { skill_dirs: args.skill_dirs } : {}),
        ...(args?.env_profile !== undefined ? { env_profile: args.env_profile } : {}),
        ...(args?.section !== undefined ? { section: args.section } : {}),
      }
      const room = await createGroup(createPatch, { exec: { ...context, name: 'omnimux_bot_group_create' }, actor: 'bot' })
      return JSON.stringify(buildGroupReceipt(room, getState()))
    },
  })

  const groupUpdateTool = defineTool({
    name: 'omnimux_bot_group_update',
    description: 'Modify an existing group room name, members, admin, reply mode, notice, or workspace settings.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name.' },
      name: { type: 'string', description: 'New unique group name.' },
      members: { type: 'array', items: { type: 'string' }, description: 'Full replacement 2-12 member list.' },
      add_members: { type: 'array', items: { type: 'string' }, description: 'Bot names or IDs to add.' },
      remove_members: { type: 'array', items: { type: 'string' }, description: 'Bot names or IDs to remove.' },
      admin: { type: 'string', description: 'New admin Bot, or "none" to clear.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Responder mode.' },
      notice: { type: 'string', description: 'Pinned notice (max 2000 chars).' },
      work_dir: { type: 'string', description: 'Working dir (Main Bot only).' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Extra dirs (Main Bot only).' },
      skill_dirs: { type: 'array', items: { type: 'string' }, description: 'Skill folders (Main Bot only).' },
      env_profile: { type: 'string', description: 'Shared env profile id (Main Bot only; empty clears).' },
      section: { type: 'string', description: 'Sidebar section (Main Bot only).' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupManager(owner, room, 'update this group')
      if (args?.permission !== undefined) {
        throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
      }
      const touchesHostConfig = args?.work_dir !== undefined
        || args?.workDir !== undefined
        || args?.extra_dirs !== undefined
        || args?.extraDirs !== undefined
        || args?.skill_dirs !== undefined
        || args?.skillDirs !== undefined
        || args?.env_profile !== undefined
        || args?.envProfile !== undefined
        || args?.envProfileId !== undefined
        || args?.section !== undefined
        || args?.sectionId !== undefined
      if (touchesHostConfig && !isMain?.(owner?.bot?.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can change group work_dir, extra_dirs, skill_dirs, env_profile, or section.')
      }
      const updatePatch = {
        ...(args?.name !== undefined ? { name: args.name } : {}),
        ...(args?.members !== undefined ? { members: args.members } : {}),
        ...(args?.add_members !== undefined ? { add_members: args.add_members } : {}),
        ...(args?.remove_members !== undefined ? { remove_members: args.remove_members } : {}),
        ...(args?.admin !== undefined ? { admin: args.admin } : {}),
        ...(args?.reply_mode !== undefined ? { reply_mode: args.reply_mode } : {}),
        ...(args?.notice !== undefined ? { notice: args.notice } : {}),
        ...(args?.work_dir !== undefined ? { work_dir: args.work_dir } : {}),
        ...(args?.extra_dirs !== undefined ? { extra_dirs: args.extra_dirs } : {}),
        ...(args?.skill_dirs !== undefined ? { skill_dirs: args.skill_dirs } : {}),
        ...(args?.env_profile !== undefined ? { env_profile: args.env_profile } : {}),
        ...(args?.section !== undefined ? { section: args.section } : {}),
      }
      const updated = await updateGroup(room.id, updatePatch, { exec: { ...context, name: 'omnimux_bot_group_update' }, actor: 'bot' })
      return JSON.stringify(buildGroupReceipt(updated, getState()))
    },
  })

  const groupDeleteTool = defineTool({
    name: 'omnimux_bot_group_delete',
    description: 'Permanently remove a group chat room and discard its ledger history. Requires confirm: true.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name to delete.' },
      confirm: { type: 'boolean', required: true, description: 'Must be true to confirm permanent deletion.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      assertMainBot(owner, 'delete groups')
      if (args?.confirm !== true) {
        return JSON.stringify({
          ok: false,
          error: 'confirmation-required',
          message: 'Deleting a group permanently removes its ledger and stops active turns. Pass confirm: true to proceed.',
        })
      }
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      if (hasActiveRoomTurns(room.id) || hasActiveRoomCalls(room.id)) {
        throw new BotError('busy', `Group "${room.name}" is in the middle of a round. Delete it after the round ends.`)
      }
      const res = await deleteGroup(room.id)
      return JSON.stringify({ ok: true, ...res })
    },
  })

  const groupPostTool = defineTool({
    name: 'omnimux_bot_group_post',
    description: 'Post a message into a group chat as a request, kickoff invite, or passive visible notice, optionally requesting a completion report.',
    parameters: {
      group: { type: 'string', required: true, description: 'Target group ID or name.' },
      text: { type: 'string', required: true, description: 'Message content to post.' },
      to: { type: 'array', items: { type: 'string' }, description: 'Optional target member names or IDs to invite.' },
      intent: { type: 'string', enum: ['request', 'notice', 'chat'], description: 'Delivery intent.' },
      report_back: { type: 'boolean', description: 'Await room settlement report when intent is request.' },
      request_id: { type: 'string', description: 'Reuse this ID (up to 200 characters) only to retry the same post.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { sid, owner, bot } = requireCallerScope(context)
      if (bot.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot post to group chats.')
      }
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupReader(owner, room)
      if (owner.groupMember && owner.room?.id === room.id && isSpeakingInRoom(bot.id, room.id)) {
        throw new BotError('forbidden', 'You cannot call omnimux_bot_group_post during your own speaking turn in this group; reply directly instead.')
      }
      const intent = args?.intent ?? 'request'
      if (intent === 'notice' && args?.report_back === true) {
        throw new BotError('invalid', 'report_back cannot be enabled when intent is notice.')
      }
      const callerInfo = await privacy?.callerOf?.(context)
      const activeWork = callerInfo?.work ?? (hasCoordDb() ? coordDb().getWorkBySessionId(sid) : undefined)
      if (activeWork?.privacyScoped === true && !privacy?.isOutboundApproved?.(context)) {
        throw new BotError('forbidden', 'Posting to a group chat from a privacy-scoped work requires user approval.')
      }
      const res = await postUserMessage({
        roomId: room.id,
        text: args?.text,
        authorName: bot.name,
        fromBotId: bot.id,
        requestId: args.request_id,
        intent,
        to: args?.to,
        report_back: Boolean(args?.report_back),
        callerWorkId: activeWork?.workId,
        fromSessionId: sid,
      })
      return JSON.stringify(res)
    },
  })

  const groupReadTool = defineTool({
    name: 'omnimux_bot_group_read',
    description: 'Inspect or search recent transcript rows in a group chat by sequence cursor or search query.',
    parameters: {
      group: { type: 'string', required: true, description: 'Group ID or name.' },
      seq: { type: 'integer', description: 'Center output around this message sequence number.' },
      before_seq: { type: 'integer', description: 'Read older messages strictly before this sequence number.' },
      query: { type: 'string', description: 'Keyword query across the group ledger.' },
      limit: { type: 'integer', description: 'Maximum rows to return (default 40).' },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
    },
    async execute(args, context) {
      const { owner } = requireCallerScope(context)
      const room = pickRoom(args?.group, getState())
      if (!room) throw new BotError('not-found', `Group "${String(args?.group ?? '')}" does not exist.`)
      assertGroupReader(owner, room)
      const result = readRoomHistory(room.id, {
        seq: args?.seq,
        beforeSeq: args?.before_seq,
        limit: args?.limit,
        query: args?.query,
      })
      return JSON.stringify(result)
    },
  })

  const toolEntries = [
    {
      def: groupCreateTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && isMain?.(caller.bot.id))
      },
    },
    {
      def: groupUpdateTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        if (!caller) return false
        if (isMain?.(caller.bot.id)) return allRooms().length > 0
        return Boolean(caller.owner.groupMember && caller.owner.room && caller.owner.room.admin === caller.bot.id)
      },
    },
    {
      def: groupDeleteTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && isMain?.(caller.bot.id) && allRooms().length > 0)
      },
    },
    {
      def: groupPostTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && visibleRoomsFor(caller.bot.id).length > 0)
      },
    },
    {
      def: groupReadTool,
      when: ({ agent }) => {
        const caller = resolveToolCaller(agent)
        return Boolean(caller && visibleRoomsFor(caller.bot.id).length > 0)
      },
    },
  ]
  const tools = toolEntries.map(entry => entry.def)
  const disposers = []
  if (typeof ctx.tools?.register === 'function') {
    for (const entry of toolEntries) {
      const off = registerBotTool(ctx.tools, entry.def, entry.when)
      if (typeof off === 'function') disposers.push(off)
    }
  }

  return { tools, disposers }
}
