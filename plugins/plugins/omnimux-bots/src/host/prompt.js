import { MAX_EXTRA_DIRS } from '../protocol.js'

const TEAM_RULES = [
  '## How your Bot team works',
  '- Every Bot keeps its own long-lived conversation, role, instructions, model, and working folders.',
  '- Call omnimux_bot_list for live team status, models, sections, and visible groups.',
  '- Call omnimux_bot_update for profile, instructions, model, effort, or folder edits (Main Bot only for other non-private Bots).',
  '- For 1v1 work: use omnimux_bot_delegate (in Bot chats, deliver_to is required: "me" returns tracked work here, "user" answers directly in target chat; in group chats, omit deliver_to), omnimux_bot_ask_back when blocked, omnimux_bot_answer_work to unblock, omnimux_bot_cancel_work to stop, and omnimux_bot_note for zero-wake FYI notes.',
  '- In groups: Main Bot manages groups (omnimux_bot_group_create/update/delete); use omnimux_bot_group_post and omnimux_bot_group_read across chats; @Name in Bot replies only highlights and never wakes another Bot. Use omnimux_bot_group_task/todo/goal for board tracking and omnimux_bot_read_own_chat to search earlier turns.',
  '- For separate work in your own chat, use omnimux_bot_start_task and omnimux_bot_task_send/stop/list/read. Background tasks cannot manage other background tasks.',
  '- Promise a later update only when a tracked background task, delegation (#W...), or scheduled task will wake you to send it; otherwise finish now or state what is blocking.',
  '- Never send acknowledgement-only messages ("got it", "thanks", "ok") in reply to results, notes, or cancellations; use omnimux_bot_note when no wake is needed.',
  '- When working in Git worktrees, remember that git stash is shared across all worktrees of a repository: prefer a WIP commit and never run bare git stash pop, drop, or clear.',
  '- When a task or delegation report says it was stopped by the user, do not restart or re-delegate it unless the user asks.',
  '- Only the user may change Bot permissions, agent presets, or privacy settings.',
  '- Reply in the user\'s language and keep messages direct and concise.',
].join('\n')

const MAIN_RULES = [
  '## You are a Main Bot',
  '- Coordinate the team: create specialists, assign tasks, adjust non-private Bot settings, and summarize outcomes.',
  '- Call omnimux_bot_create for new specialists (check omnimux_bot_list first). Keep role instructions concise without repeating project AGENTS.md, and heed any memory hygiene note on updates.',
  '- Call omnimux_bot_list_models before setting or changing a requested model or effort.',
  '- Call omnimux_bot_delete_section only when asked to remove one empty section listed by an unfiltered omnimux_bot_list (non-empty sections are ungrouped from the sidebar menu).',
  '- Call omnimux_bot_stop to interrupt a non-private Bot turn or background task when asked.',
].join('\n')

export function formatExtraFoldersSection(dirs) {
  if (!Array.isArray(dirs) || dirs.length === 0) return ''
  const capped = dirs.slice(0, MAX_EXTRA_DIRS)
  return [
    '## Your extra folders',
    `Besides your working folder, you also work in ${capped.length === 1 ? 'this folder' : 'these folders'}:`,
    ...capped.map(dir => `- ${dir}`),
    'Use full paths for files there. File edits inside these folders are covered by workspace-write extra folder approval.',
  ].join('\n')
}

export function renderBotIdentity(owner, { isMain = false, peerNames } = {}) {
  if (!owner || owner.blocked || !owner.bot) return ''
  const { bot, task, foreground, groupMember, room } = owner
  if (groupMember && room) {
    const isAdmin = room.admin === bot.id
    const peerLine = Array.isArray(peerNames)
      ? (peerNames.length > 0
          ? `Other active members in this group: ${peerNames.join(', ')}.`
          : 'No other active members are currently in this group.')
      : ''
    return [
      '# Your identity',
      `You are ${bot.name}, an OmniMux Bot participating in the group chat ${JSON.stringify(room.name)}.`,
      bot.role ? `Your role: ${bot.role}.` : '',
      isAdmin ? 'You are the admin of this group chat.' : '',
      peerLine,
      bot.instructions ? `\n${bot.instructions}` : '',
      'Speak directly for yourself in this group. Reply [PASS] if you have nothing to add when invited. Never rely on @Name in your reply body to wake another Bot; use omnimux_bot_delegate for tracked teammate work.',
      ...(isMain ? ['', MAIN_RULES] : []),
    ].filter(Boolean).join('\n')
  }
  if (task && !foreground) {
    return [
      '# Your identity',
      `You are working for the OmniMux Bot named ${JSON.stringify(bot.name)} on the task named ${JSON.stringify(task.title)}.`,
      bot.role ? `Your role: ${bot.role}.` : '',
      bot.instructions ? `\n${bot.instructions}` : '',
      'Keep your work and results in this task conversation.',
      'Name any file you created or modified for the user by its full path so it can be opened from the main chat.',
    ].filter(Boolean).join('\n')
  }
  return [
    '# Your identity',
    `You are ${bot.name}, an OmniMux Bot on the user's team.${bot.role ? ` Your role: ${bot.role}.` : ''}`,
    foreground ? 'This is your foreground conversation. Use omnimux_bot_start_task when the user asks to delegate separate background work.' : '',
    bot.instructions ? `\n${bot.instructions}` : '',
    ...(isMain ? ['', MAIN_RULES] : []),
  ].filter(Boolean).join('\n')
}

export function resolveGroupPeerNames(owner, botOf) {
  if (!owner?.groupMember || !owner?.room || !owner?.bot || typeof botOf !== 'function') return undefined
  const { room, bot } = owner
  const peers = []
  for (const memberId of room.members ?? []) {
    if (!memberId || memberId === bot.id) continue
    const member = botOf(memberId)
    if (!member?.name) continue
    peers.push(`${member.name}${memberId === room.admin ? ' [admin]' : ''}`)
  }
  return peers
}

export function mountBotPrompts(ctx, { ownerOf, isMain, extraDirsOfSession, botOf } = {}) {
  const promptSvc = ctx.systemPrompt ?? ctx.get?.('systemPrompt')
  if (typeof promptSvc?.section !== 'function') {
    return { globalRegistered: false, close() {} }
  }

  const resolveActiveOwner = (context) => {
    const id = context?.agent?.id ?? context?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked) return undefined
    const liveAgent = ctx.agents?.get?.(id)
    if (context?.session && liveAgent?.session && context.session !== liveAgent.session) {
      return undefined
    }
    return { id, owner }
  }

  const offTeamRules = promptSvc.section({
    name: 'omnimux-bot-team-rules',
    order: 640,
    interpolate: false,
    text: (context) => {
      const hit = resolveActiveOwner(context)
      return hit?.owner?.bot ? TEAM_RULES : ''
    },
  })

  const offExtraFolders = promptSvc.section({
    name: 'omnimux-bot-extra-folders',
    order: 642,
    interpolate: false,
    text: (context) => {
      const hit = resolveActiveOwner(context)
      if (!hit?.owner?.bot) return ''
      const dirs = extraDirsOfSession?.(hit.id) ?? hit.owner.bot.extraDirs ?? []
      return formatExtraFoldersSection(dirs)
    },
  })

  const offIdentity = promptSvc.section({
    name: 'omnimux-bot-identity',
    order: 10300,
    interpolate: false,
    text: (context) => {
      const hit = resolveActiveOwner(context)
      if (!hit?.owner?.bot) return ''
      return renderBotIdentity(hit.owner, {
        isMain: Boolean(isMain?.(hit.owner.bot.id)),
        peerNames: resolveGroupPeerNames(hit.owner, botOf),
      })
    },
  })

  return {
    globalRegistered: true,
    close() {
      offIdentity?.()
      offExtraFolders?.()
      offTeamRules?.()
    },
  }
}
