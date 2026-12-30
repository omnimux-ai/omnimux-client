import { MAX_EXTRA_DIRS } from '../protocol.js'
import { renderRuntimeEnvContext } from './runtime-env.js'

const TEAM_RULES = [
  '## How your Bot team works',
  '- Every Bot keeps its own long-lived conversation, role, instructions, model, and working folders.',
  '- Call omnimux_bot_list for live team status, models, sections, and visible groups.',
  '- Call omnimux_bot_workspace_skills to inspect bound skills and diagnostics before searching for skills manually; bind cross-workspace folders via skill_dirs on create or update.',
  '- When a skill reports a missing required tool or model, do not silently substitute a paid alternative; disclose exact model IDs, potential cost, and ask user approval first.',
  '- Call omnimux_bot_env to inspect or verify shared runtime environment profiles instead of writing interpreter paths into role instructions.',
  '- Call omnimux_bot_team to provision a full team atomically or inspect three-state readiness (created, env_ready, workflow_verified).',
  '- Call omnimux_bot_workspace_search to locate files or text inside hidden tool folders (.agents, .venv, .dsh) or symlinked paths with privacy and cycle guards.',
  '- Call omnimux_bot_update for profile, instructions, model, effort, or folder edits (Main Bot only for other non-private Bots).',
  '- For 1v1 work: use omnimux_bot_delegate (in Bot chats, deliver_to is required: "me" returns tracked work here, "user" answers directly in target chat; in group chats, omit deliver_to), omnimux_bot_ask_back when blocked, omnimux_bot_answer_work to unblock, omnimux_bot_cancel_work to stop, and omnimux_bot_note for zero-wake FYI notes.',
  '- Queued delegation receipts mean work is not yet claimed or running; both caller and callee can inspect #W... stage and queue blockers via omnimux_bot_list (work) or omnimux_bot_task_list.',
  '- In groups: Main Bot manages groups (omnimux_bot_group_create/update/delete); use omnimux_bot_group_post and omnimux_bot_group_read across chats; @Name in Bot replies only highlights and never wakes another Bot. Use omnimux_bot_group_task/todo/goal for board tracking (group goal show/report bridges member progress; never pass session-local tree_... IDs) and omnimux_bot_read_own_chat to search earlier turns.',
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

const FIRST_RUN_RULES = [
  '## First-run guidance',
  '- This Bot is in its first-run session. Follow these rules only until the first real user turn finishes:',
  '- On the synthetic first-run kickoff signal: do not call any tools, do not read files, do not repeat your name, role, or template summary, and do not list a feature menu. Reply with one warm, concise greeting sentence ending in a single focused question about what to work on first.',
  '- On the user\'s first real message: if one key target (project, account, product link, or topic) is missing, ask only that one question. Otherwise immediately deliver one concrete, small, real result inside your read-only or draft boundaries.',
  '- After delivering that first small result, call omnimux_bot_update (without bot_id) to save the agreed focus into your instructions while preserving any existing "## 边界约定" or "## Boundaries" section. Confirm in one short sentence that it is saved and editable anytime.',
  '- Never give unsolicited feature tours or ask vague meta-questions such as how the user wants future reports formatted.',
].join('\n')

/** Return dynamic first-run rules strictly for active foreground own chats in first-run state. */
export function renderFirstRunRules(owner) {
  if (!owner || owner.blocked || !owner.bot) return ''
  if (owner.foreground !== true || owner.task || owner.groupMember) return ''
  if (owner.bot.firstRun !== true) return ''
  return FIRST_RUN_RULES
}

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

export function mountBotPrompts(ctx, { ownerOf, isMain, extraDirsOfSession, botOf, effectiveEnvProfileOf } = {}) {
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

  // Dynamic per-turn first-run guidance uses systemPrompt.context exclusively so
  // static TEAM_RULES and identity sections stay strictly cacheable.
  const offFirstRun = typeof promptSvc.context === 'function'
    ? promptSvc.context({
        name: 'omnimux-bot-first-run',
        order: 10310,
        interpolate: false,
        text: (context) => {
          const hit = resolveActiveOwner(context)
          return hit ? renderFirstRunRules(hit.owner) : ''
        },
      })
    : undefined

  // Dynamic per-turn runtime env profile summary keeps static prompt prefixes cacheable.
  const offRuntimeEnv = typeof promptSvc.context === 'function' && typeof effectiveEnvProfileOf === 'function'
    ? promptSvc.context({
        name: 'omnimux-bot-runtime-env',
        order: 10320,
        interpolate: false,
        text: (context) => {
          const hit = resolveActiveOwner(context)
          if (!hit?.owner?.bot) return ''
          return renderRuntimeEnvContext(effectiveEnvProfileOf(hit.id))
        },
      })
    : undefined

  return {
    globalRegistered: true,
    close() {
      offRuntimeEnv?.()
      offFirstRun?.()
      offIdentity?.()
      offExtraFolders?.()
      offTeamRules?.()
    },
  }
}
