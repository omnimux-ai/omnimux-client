import { defineTool } from '@deepseek-ai/dsh-tools'
import { registerBotTool } from './tool-admission.js'
import { AVATAR_ACCESSORIES, AVATAR_EYES, AVATAR_OUTFITS, AVATAR_VARIANTS } from '../avatar.js'
import { cleanExtraDirs, cleanWorkDir } from './folders.js'
import { formatPendingQuestionsSection, sliceSafe } from './delivery.js'
import { formatBotDetailBlock, formatBotMutationReceipt } from './bot-readback.js'
import { BotError } from './state.js'
import {
  auditSkillCapabilities,
  cleanSkillDirs,
  resolveEffectiveBotSkillDirs,
  scanMultipleSkillDirs,
  scanWorkspaceSkills,
} from './workspace-skills.js'

function hasForbiddenBotMutation(args) {
  return args?.permission !== undefined
    || args?.agentPreset !== undefined
    || args?.agent_preset !== undefined
    || args?.private !== undefined
}

export function mountBotTeamTools(ctx, {
  getState,
  ownerOf,
  roster,
  runtimeConfig,
  runtimeEnv,
  teamBlueprint,
  workspaceSearch,
  scheduler,
  extraFolders,
  getTeamDir,
  getDataRoots,
  botMemoryEntryCount,
  needInputWorksFor,
  runningJobs,
} = {}) {
  if (typeof ctx.tools?.register !== 'function') {
    return { definitions: [], close() {} }
  }

  const resolveOwner = (agent) => {
    const id = agent?.id ?? agent?.session?.id
    if (!id) return undefined
    const owner = ownerOf?.(id)
    if (!owner || owner.blocked || !owner.bot) return undefined
    const liveAgent = ctx.agents?.get?.(id)
    if (liveAgent && liveAgent !== agent) return undefined
    return owner
  }

  const isMainCaller = (agent) => {
    const owner = resolveOwner(agent)
    return Boolean(owner && roster.isMain(owner.bot.id))
  }

  const botActivityStatus = (bot) => {
    const live = ctx.agents?.get?.(bot.sessionId)
    const activeJobCount = runningJobs?.(bot.sessionId)?.length ?? 0
    return live?.status === 'running'
      ? 'running'
      : (activeJobCount > 0 ? 'running (background job)' : 'idle')
  }

  const formatBotLine = (bot, selfId, state) => {
    if (bot.private === true && bot.id !== selfId) {
      return `- ${bot.name} (id: ${bot.id}${bot.role ? `, role: ${bot.role}` : ''}, private Bot, closed to other Bots)`
    }
    const secName = (state.sections ?? []).find(s => s.id === bot.sectionId)?.name
    const model = bot.appliedModel ?? bot.model
    const status = botActivityStatus(bot)
    const tags = [
      `id: ${bot.id}`,
      bot.role ? `role: ${bot.role}` : '',
      secName ? `section: "${secName}"` : '',
      model ? `model: ${model}` : '',
      bot.effort ? `effort: ${bot.effort}` : '',
      bot.workDir ? `workDir: ${bot.workDir}` : '',
      bot.extraDirs?.length ? `extraDirs: ${bot.extraDirs.join(', ')}` : '',
      roster.isMain(bot.id) ? 'Main Bot' : '',
      bot.private === true ? 'private' : '',
      bot.id === selfId ? 'you' : `status: ${status}`,
    ].filter(Boolean).join(', ')
    const desc = bot.instructions ? ` — ${sliceSafe(bot.instructions.split('\n')[0], 100)}` : ''
    return `- ${bot.name} (${tags})${desc}`
  }

  const listTool = defineTool({
    name: 'omnimux_bot_list',
    description: 'Inspect the team roster, current activity status, sections, visible group chats, and active delegation stages.',
    parameters: {
      bot: { type: 'string', description: 'Optional Bot id or exact name to inspect.' },
      work: { type: 'string', description: 'Optional work ref (e.g. W1) or id to inspect live delegation stage and queue blocker.' },
      include_hidden: { type: 'boolean', description: 'Include hidden Bots when true.' },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_list.')
      const state = getState()
      const db = scheduler?.coordDb && !scheduler.coordDb.isClosed?.() ? scheduler.coordDb : undefined

      const isArchivedPrivateBot = (botId) => Boolean(
        botId && Array.isArray(state.privateArchives) && state.privateArchives.some(a => a?.id === botId),
      )
      const isPrivateBotId = (botId) => Boolean(
        botId && (state.bots?.[botId]?.private === true || isArchivedPrivateBot(botId)),
      )
      const labelBot = (botId, emptyFallback, forcePrivate = false) => {
        if (!botId) return forcePrivate ? 'private Bot' : emptyFallback
        const bot = state.bots?.[botId]
        if (botId === owner.bot.id) return bot?.name || emptyFallback
        if (!bot) return (forcePrivate || isArchivedPrivateBot(botId)) ? 'private Bot' : 'former Bot'
        return bot.private === true ? 'private Bot' : (bot.name || 'former Bot')
      }

      const resolveCallerIdOfWork = (w) => {
        const call = typeof db?.listCalls === 'function'
          ? (db.listCalls({ childWorkId: w.workId, limit: 1 }) ?? [])[0]
          : undefined
        return call?.callerBotId
          ?? (w.parentWorkId ? db?.getWork?.(w.parentWorkId)?.botId : undefined)
          ?? w.meta?.callerBotId
      }

      const formatWorkSummaryLine = (w) => {
        const diag = typeof scheduler?.explainQueuedWork === 'function'
          ? scheduler.explainQueuedWork(w, { viewerBotId: owner.bot.id })
          : { stage: w.status, waitingReason: null, blockerBotName: null, blockerWorkRef: null, queuedMs: 0, staleWait: false }
        const callerId = resolveCallerIdOfWork(w)
        const forcePrivate = w.privacyScoped === true || w.visibility === 'private'
        const callerLabel = labelBot(callerId, 'system', forcePrivate)
        const targetLabel = labelBot(w.botId, 'former Bot', forcePrivate)
        const ref = w.workRef ? `#${w.workRef}` : w.workId
        const blocker = diag?.blockerBotName
          ? ` (${diag.blockerBotName}${diag.blockerWorkRef ? ` #${String(diag.blockerWorkRef).replace(/^#/, '')}` : ''})`
          : ''
        const waitPart = diag?.waitingReason ? `, waiting: ${diag.waitingReason}${blocker}` : ''
        const agePart = diag?.stage === 'queued' ? `, queued: ${Math.round((diag.queuedMs ?? 0) / 1000)}s` : ''
        const stalePart = diag?.staleWait ? ' [STALE]' : ''
        return `- ${ref} (${w.workId}): stage: ${diag?.stage ?? w.status}, from: ${callerLabel}, to: ${targetLabel}${waitPart}${agePart}${stalePart}`
      }

      if (typeof args?.work === 'string' && args.work.trim() !== '') {
        if (!db) throw new BotError('unavailable', 'Coordination database is unavailable.')
        const rawRef = args.work.trim()
        const normalizedRef = rawRef.replace(/^#/, '').toUpperCase()
        const rawFound = db.getWork?.(rawRef)
          ?? (typeof db.getWorkByRef === 'function'
            ? db.getWorkByRef(normalizedRef)
            : (db.listWorks?.({ limit: 500 }) ?? []).find(w => w && String(w.workRef ?? '').toUpperCase() === normalizedRef))
        const found = (rawFound && rawFound.kind !== 'foreground' && rawFound.originKind !== 'request_dedup')
          ? rawFound
          : undefined
        if (!found) {
          throw new BotError('forbidden', 'Work not accessible.')
        }
        const isMain = roster.isMain(owner.bot.id)
        const callerId = resolveCallerIdOfWork(found)
        const isParticipant = Boolean(found.botId === owner.bot.id || callerId === owner.bot.id)
        const involvesPrivate = Boolean(
          found.privacyScoped === true
          || found.visibility === 'private'
          || isPrivateBotId(found.botId)
          || isPrivateBotId(callerId),
        )
        const isRoomMember = Boolean(found.roomId && (state.rooms?.[found.roomId]?.members ?? []).includes(owner.bot.id))
        if (!isParticipant && (!isMain || involvesPrivate) && (!isRoomMember || involvesPrivate)) {
          throw new BotError('forbidden', 'Work not accessible.')
        }
        return formatWorkSummaryLine(found)
      }

      const allBots = Object.values(state.bots ?? {})
      if (allBots.length === 0) return 'No Bots yet.'

      const isSingleLookup = typeof args?.bot === 'string' && args.bot.trim() !== ''
      if (isSingleLookup) {
        const target = roster.resolveBotRef(args.bot.trim())
        return formatBotDetailBlock(target, state, {
          isMain: roster.isMain(target.id),
          status: botActivityStatus(target),
          selfId: owner.bot.id,
          viewerIsMain: roster.isMain(owner.bot.id),
        })
      }

      let filtered = allBots
      if (args?.include_hidden !== true) {
        filtered = allBots.filter(b => b.hidden !== true || b.id === owner.bot.id || roster.isMain(b.id))
      }

      const lines = [
        'Bots:',
        ...filtered.map(b => formatBotLine(b, owner.bot.id, state)),
      ]
      const sections = state.sections ?? []
      const rooms = Object.values(state.rooms ?? {}).filter(
        r => roster.isMain(owner.bot.id) || (r.members ?? []).includes(owner.bot.id),
      )
      lines.push('', rooms.length > 0
        ? `Group chats:\n${rooms.map(r => `- "${r.name}" (id: ${r.id})`).join('\n')}`
        : 'Group chats: none.')
      if (roster.isMain(owner.bot.id)) {
        if (sections.length > 0) {
          const counts = roster.sectionEntryCounts?.(state) ?? new Map()
          lines.push('', 'Sidebar sections:')
          for (const section of sections) {
            const count = counts.get(section.id) ?? 0
            lines.push(`- "${section.name}" [${section.id}] — ${count} ${count === 1 ? 'entry' : 'entries'}${count === 0 ? ' (empty)' : ''}`)
          }
        }
      } else if (sections.length > 0) {
        lines.push('', `Sections: ${sections.map(s => `"${s.name}" (${s.id})`).join(', ')}`)
      }
      if (db) {
        const isMain = roster.isMain(owner.bot.id)
        const activeDelegations = (db.listWorks?.({ activeOnly: true, order: 'asc', limit: 100 }) ?? []).filter(w => {
          if (!w || w.kind === 'foreground' || w.originKind === 'request_dedup') return false
          const callerId = resolveCallerIdOfWork(w)
          const isParticipant = w.botId === owner.bot.id || callerId === owner.bot.id
          if (isParticipant) return true
          if (!isMain) return false
          return w.privacyScoped !== true
            && w.visibility !== 'private'
            && !isPrivateBotId(w.botId)
            && !isPrivateBotId(callerId)
        })
        if (activeDelegations.length > 0) {
          lines.push('', 'Active delegations:', ...activeDelegations.slice(0, 20).map(formatWorkSummaryLine))
        }
      }
      if (typeof needInputWorksFor === 'function') {
        const pendingSection = formatPendingQuestionsSection(needInputWorksFor(owner.bot.id), {
          roomId: owner.room?.id,
          isTaskCaller: Boolean(owner.task),
          botOf: id => state.bots?.[id],
        })
        if (pendingSection) lines.push('', pendingSection.trimStart())
      }
      return lines.join('\n')
    },
  })

  const createTool = defineTool({
    name: 'omnimux_bot_create',
    description: 'Main Bot only. Hire a brand-new specialist Bot onto the team with its identity, instructions, brief, and directory.',
    parameters: {
      name: { type: 'string', required: true, description: 'Short display name for the new Bot.' },
      role: { type: 'string', required: true, description: 'Two-to-four character role label.' },
      instructions: { type: 'string', required: true, description: 'What this Bot is responsible for. Keep concise without repeating project AGENTS.md.' },
      brief: { type: 'string', description: 'Optional initial context sent to the new Bot.' },
      model: { type: 'string', description: 'Optional provider/model ref or model id.' },
      effort: { type: 'string', description: 'Optional reasoning effort level.' },
      work_dir: { type: 'string', description: 'Optional full path for the Bot working folder.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Optional list of up to 8 extra folders.' },
      skill_dirs: { type: 'array', items: { type: 'string' }, description: 'Optional list of up to 8 workspace or skill folders to bind.' },
      env_profile: { type: 'string', description: 'Optional shared runtime env profile id.' },
      section_id: { type: 'string', description: 'Optional sidebar section id or name.' },
      avatar: { type: 'string', description: `Optional silhouette code g1:<variant>.<accessory>.<outfit>.<eye>. variant: ${AVATAR_VARIANTS.join('|')}; accessory: ${AVATAR_ACCESSORIES.join('|')}; outfit: ${AVATAR_OUTFITS.join('|')}; eye: ${AVATAR_EYES.join('|')}. Omit for an automatic one.` },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_create.')
      if (!roster.isMain(owner.bot.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can create new Bots.')
      }
      if (hasForbiddenBotMutation(args)) {
        throw new BotError('forbidden', 'Only the user can configure permissions, agent presets, or privacy mode.')
      }
      const teamDir = getTeamDir?.()
      const dataRoots = getDataRoots?.()
      const workDir = typeof args?.work_dir === 'string' && args.work_dir.trim() !== ''
        ? await cleanWorkDir(args.work_dir, { teamDir, dataRoots, requireExists: false })
        : undefined
      if (workDir) {
        await extraFolders.approveFolder(exec, {
          path: workDir,
          who: { en: `the new Bot ${String(args.name ?? '').trim()}`, zh: `新 Bot ${String(args.name ?? '').trim()} ` },
        })
      }
      const extraDirs = args?.extra_dirs !== undefined
        ? await cleanExtraDirs(args.extra_dirs, { teamDir, dataRoots, requireExists: false })
        : undefined
      if (extraDirs?.length) {
        await extraFolders.approveExtraDirs(exec, {
          paths: extraDirs,
          who: { en: `the new Bot ${String(args.name ?? '').trim()}`, zh: `新 Bot ${String(args.name ?? '').trim()} ` },
        })
      }
      const stateBeforeCreate = getState()
      const skillDirs = args?.skill_dirs !== undefined
        ? await cleanSkillDirs(args.skill_dirs, {
            teamDir,
            dataRoots,
            bots: stateBeforeCreate.bots,
            rooms: stateBeforeCreate.rooms,
            privateArchives: stateBeforeCreate.privateArchives,
            isPrivate: false,
            requireExists: false,
          })
        : undefined
      if (skillDirs?.length) {
        await extraFolders.approveExtraDirs(exec, {
          paths: skillDirs,
          who: { en: `the new Bot ${String(args.name ?? '').trim()}`, zh: `新 Bot ${String(args.name ?? '').trim()} ` },
        })
      }
      const bot = await roster.createBot({
        name: args.name,
        role: args.role,
        instructions: args.instructions,
        ...(args.brief !== undefined ? { brief: args.brief } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
        ...(workDir !== undefined
          ? { workDir }
          : (owner.bot.workspaceId
            ? { workspaceId: owner.bot.workspaceId }
            : (owner.bot.workDir ? { workDir: owner.bot.workDir } : {}))),
        ...(extraDirs !== undefined ? { extraDirs } : {}),
        ...(skillDirs !== undefined ? { skillDirs } : {}),
        ...(args.env_profile !== undefined ? { envProfileId: args.env_profile } : {}),
        ...(args.section_id !== undefined ? { section: args.section_id } : {}),
        ...(typeof args.avatar === 'string' && args.avatar.trim() !== '' ? { avatar: args.avatar } : {}),
        createdBy: owner.bot.id,
      }, { actor: owner.bot.id })
      return formatBotMutationReceipt('Created', bot, getState(), {
        isMain: roster.isMain(bot.id),
        briefSent: typeof args.brief === 'string' && args.brief.trim() !== '',
      })
    },
  })

  const updateTool = defineTool({
    name: 'omnimux_bot_update',
    description: 'Modify an existing Bot profile, prompt instructions, avatar color, model, effort, folders, or section. Self-edit or Main Bot.',
    parameters: {
      bot_id: { type: 'string', description: 'Bot id or exact name to update; omit to update yourself.' },
      name: { type: 'string', description: 'New display name.' },
      role: { type: 'string', description: 'New role label.' },
      instructions: { type: 'string', description: 'Replacement instructions. Keep concise without repeating project AGENTS.md.' },
      color: { type: 'string', description: 'Avatar color id.' },
      model: { type: 'string', description: 'New provider/model ref or model id.' },
      effort: { type: 'string', description: 'Thinking level id, or empty string for default.' },
      work_dir: { type: 'string', description: 'Working folder path, or empty string to reset.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Replacement list of up to 8 extra folders.' },
      skill_dirs: { type: 'array', items: { type: 'string' }, description: 'Replacement list of up to 8 bound skill folders.' },
      env_profile: { type: 'string', description: 'Shared runtime env profile id, or empty string to clear.' },
      section_id: { type: 'string', description: 'Sidebar section id or name, or empty string to clear (Main Bot only).' },
      avatar: { type: 'string', description: 'Silhouette code in the same g1:variant.accessory.outfit.eye format as omnimux_bot_create.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_update.')
      if (hasForbiddenBotMutation(args)) {
        throw new BotError('forbidden', 'Only the user can change permissions, agent preset, or privacy mode.')
      }
      const ref = args?.bot_id ?? args?.bot
      const target = ref ? roster.resolveBotRef(ref) : owner.bot
      if (target.id !== owner.bot.id) {
        if (!roster.isMain(owner.bot.id)) {
          throw new BotError('forbidden', 'Only a Main Bot can update another Bot.')
        }
        if (target.private === true) {
          throw new BotError('forbidden', 'Private Bots cannot be updated by other Bots.')
        }
      }
      const teamDir = getTeamDir?.()
      const dataRoots = getDataRoots?.()
      const moving = typeof args?.work_dir === 'string'
      const workDir = moving && args.work_dir.trim() !== ''
        ? await cleanWorkDir(args.work_dir, { teamDir, dataRoots, requireExists: false })
        : undefined
      if (moving && workDir && workDir !== target.workDir) {
        await extraFolders.approveFolder(exec, {
          path: workDir,
          who: { en: target.name, zh: ` ${target.name} ` },
        })
      }
      const extraDirs = args?.extra_dirs !== undefined
        ? await cleanExtraDirs(args.extra_dirs, { teamDir, dataRoots, requireExists: false })
        : undefined
      if (extraDirs?.length) {
        await extraFolders.approveExtraDirs(exec, {
          paths: extraDirs,
          before: target.extraDirs ?? [],
          who: { en: target.name, zh: ` ${target.name} ` },
        })
      }
      const stateBeforeUpdate = getState()
      const skillDirs = args?.skill_dirs !== undefined
        ? await cleanSkillDirs(args.skill_dirs, {
            teamDir,
            dataRoots,
            bots: stateBeforeUpdate.bots,
            rooms: stateBeforeUpdate.rooms,
            privateArchives: stateBeforeUpdate.privateArchives,
            isPrivate: target.private === true,
            excludeBotId: target.id,
            requireExists: false,
          })
        : undefined
      if (skillDirs?.length) {
        await extraFolders.approveExtraDirs(exec, {
          paths: skillDirs,
          before: target.skillDirs ?? [],
          who: { en: target.name, zh: ` ${target.name} ` },
        })
      }

      const roleBefore = target.role ?? ''
      const instructionsBefore = target.instructions ?? ''
      const workDirBefore = target.workDir ?? ''

      const updated = await roster.updateBot({
        botId: target.id,
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.role !== undefined ? { role: args.role } : {}),
        ...(args.instructions !== undefined ? { instructions: args.instructions } : {}),
        ...(args.color !== undefined ? { color: args.color } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.effort !== undefined ? { effort: args.effort } : {}),
        ...(moving ? { workDir: workDir ?? null } : {}),
        ...(extraDirs !== undefined ? { extraDirs } : {}),
        ...(skillDirs !== undefined ? { skillDirs } : {}),
        ...(args.env_profile !== undefined ? { envProfileId: args.env_profile } : {}),
        ...(args.section_id !== undefined ? { section: args.section_id } : {}),
        ...(typeof args.avatar === 'string' && args.avatar.trim() !== '' ? { avatar: args.avatar } : {}),
      }, { actor: owner.bot.id })

      const profileChanged = (updated.role ?? '') !== roleBefore
        || (updated.instructions ?? '') !== instructionsBefore
        || (updated.workDir ?? '') !== workDirBefore
      const canNoteMemory = profileChanged
        && (target.id === owner.bot.id || target.private !== true)
        && typeof botMemoryEntryCount === 'function'
      const memCount = canNoteMemory ? await botMemoryEntryCount(updated.id) : 0
      const memNote = memCount > 0
        ? `\nMemory note: ${updated.name} still has ${memCount} private memory ${memCount === 1 ? 'entry' : 'entries'} from before this change; memory tidy will audit them against the new profile.`
        : ''

      return formatBotMutationReceipt('Updated', updated, getState(), {
        isMain: roster.isMain(updated.id),
        extraLines: memNote ? [memNote.trimStart()] : [],
      })
    },
  })

  const stopTool = defineTool({
    name: 'omnimux_bot_stop',
    description: 'Main Bot only. Interrupt an active Bot turn or background task immediately and record why silently.',
    parameters: {
      bot_id: { type: 'string', required: true, description: 'Target Bot id or exact name.' },
      task_id: { type: 'string', description: 'Optional specific background task id to stop.' },
      reason: { type: 'string', description: 'Optional reason logged silently.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_stop.')
      if (!roster.isMain(owner.bot.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can stop other Bots.')
      }
      const res = await roster.stopBot(args.bot_id ?? args.bot, {
        taskId: args.task_id,
        reason: args.reason,
        actorId: owner.bot.id,
      })
      if (args.task_id && res.stoppedSessionIds.length === 0) {
        throw new BotError('conflict', 'The Bot task has already ended or is changing state.')
      }
      return `Stopped ${res.name} (${res.stoppedSessionIds.length} session(s)).`
    },
  })

  const listModelsTool = defineTool({
    name: 'omnimux_bot_list_models',
    description: 'Query available provider/model options, local CLI engines, image capability, and reasoning levels.',
    parameters: {
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(_args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_list_models.')
      const models = await runtimeConfig.listSelectableModels({ fresh: true })
      if (models.length === 0) return 'No selectable models are configured.'
      return models.map((entry) => {
        const efforts = entry.reasoning?.efforts?.map(e => e.id) ?? []
        const parts = [
          entry.name !== entry.id ? entry.name : '',
          entry.isLocalCli ? `local CLI (${entry.providerName})` : '',
          entry.supportsImage ? 'images' : '',
          efforts.length > 0 ? `efforts: ${efforts.join(', ')}` : '',
        ].filter(Boolean)
        return `- ${entry.ref}${parts.length ? ` (${parts.join('; ')})` : ''}`
      }).join('\n')
    },
  })

  const deleteSectionTool = defineTool({
    name: 'omnimux_bot_delete_section',
    description: 'Main Bot only. Delete one empty sidebar section by its exact id from the Sidebar sections list in omnimux_bot_list. It never moves or deletes entries; use the sidebar menu to ungroup a section that still has entries.',
    parameters: {
      section_id: { type: 'string', required: true, description: 'Exact section id in brackets after its name in the Sidebar sections list.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_delete_section.')
      if (!roster.isMain(owner.bot.id)) {
        throw new BotError('forbidden', 'Only a Main Bot can delete sidebar sections.')
      }
      try {
        const deleted = await roster.deleteEmptySection(args?.section_id, { actorId: owner.bot.id })
        return `Deleted empty sidebar section "${deleted.name}" [${deleted.id}].`
      } catch (error) {
        if (error?.code === 'SECTION_UNKNOWN') return error.message
        if (error?.code === 'SECTION_FORBIDDEN') throw new BotError('forbidden', error.message)
        if (error?.code === 'SECTION_NOT_EMPTY') {
          const count = error.count ?? roster.sectionEntryCounts?.().get(args?.section_id) ?? 0
          return `Not deleted: section [${args?.section_id}] still has ${count} ${count === 1 ? 'entry' : 'entries'}. Move its entries out first, or use the sidebar menu's Ungroup section to dissolve it.`
        }
        throw error
      }
    },
  })

  const workspaceSkillsTool = defineTool({
    name: 'omnimux_bot_workspace_skills',
    description: 'Enumerate skills from a workspace folder or inspect effective bound skills and scan diagnostics (broken symlinks, loops, invalid metadata) for a Bot.',
    parameters: {
      path: { type: 'string', description: 'Optional absolute workspace or skill folder path to scan without binding.' },
      bot: { type: 'string', description: 'Optional Bot id or exact name to inspect its effective bound skills.' },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_workspace_skills.')
      const state = getState()
      const scanOpts = {
        signal: exec?.signal,
        teamDir: getTeamDir?.(),
        dataRoots: getDataRoots?.(),
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
      }
      const bridge = ctx.get?.('omnimuxBotLlmBridge')
      let availableModels
      let modelAvailabilityError
      if (typeof bridge?.listSelectableModels === 'function' && typeof runtimeConfig?.listSelectableModels === 'function') {
        try {
          availableModels = await runtimeConfig.listSelectableModels({ includeUnavailable: false })
        } catch (err) {
          modelAvailabilityError = String(err?.message ?? err?.code ?? 'model lookup failed').slice(0, 200)
          ctx.logger?.warn?.('omnimux-bots: skill audit model lookup failed', err)
        }
      }
      const resolveToolsForAgent = (agent) => {
        if (!agent || typeof ctx.tools?.getAll !== 'function') return { tools: undefined, error: undefined }
        try {
          return {
            tools: ctx.tools.getAll(agent).map(tool => tool?.name).filter(Boolean),
            error: undefined,
          }
        } catch (err) {
          ctx.logger?.warn?.('omnimux-bots: skill audit tool lookup failed', err)
          return { tools: undefined, error: String(err?.message ?? err?.code ?? 'tool lookup failed').slice(0, 200) }
        }
      }
      const formatResult = (header, boundDirs, skills, warnings, { envProfilesForAudit, boundEnvProfileIds, availableTools, toolAvailabilityError }) => {
        const audit = auditSkillCapabilities(skills, {
          availableTools,
          availableModels,
          toolAvailabilityError,
          modelAvailabilityError,
          envProfiles: envProfilesForAudit,
          boundEnvProfileIds,
        })
        const lines = [header]
        if (boundDirs) {
          lines.push(`Bound skillDirs: ${boundDirs.length > 0 ? boundDirs.join(', ') : 'none'}`)
        }
        if (skills.length === 0) {
          lines.push('Skills: none.')
        } else {
          lines.push(`Skills (${skills.length}):`)
          for (let i = 0; i < skills.length; i += 1) {
            const skill = skills[i]
            const auditEntry = audit.skills[i]
            const flags = [
              skill.source,
              skill.symlinked ? 'symlink' : '',
              auditEntry?.declared ? auditEntry.status : '',
            ].filter(Boolean).join(', ')
            lines.push(`- ${skill.name} [${flags}]: ${skill.description}`)
          }
        }
        if (audit.declaredCount > 0) {
          lines.push(`Capability audit (blocked: ${audit.blockedCount}, unchecked: ${audit.uncheckedCount}, degraded: ${audit.degradedCount}, ready: ${audit.readyCount}):`)
          for (const entry of audit.skills) {
            if (!entry.declared) continue
            const detail = [
              ...entry.missingRequired.map(item => `missing_required ${item.kind}:${item.name}${item.reason ? ` (${item.reason})` : ''}`),
              ...entry.missingOptional.map(item => `missing_optional ${item.kind}:${item.name}`),
              ...entry.unchecked.map(item => `unchecked ${item.kind}:${item.name}${item.reason ? ` (${item.reason})` : ''}`),
            ]
            lines.push(`- ${entry.name} [${entry.status}]${detail.length > 0 ? `: ${detail.join(', ')}` : ': all declared capabilities available'}`)
            for (const alt of entry.alternatives) {
              lines.push(`  - Advisory alternative (requires user approval, may incur cost${alt.modelId ? `, modelId: ${alt.modelId}` : ''}): ${alt.label}`)
            }
          }
        }
        if (warnings.length > 0) {
          lines.push(`Warnings (${warnings.length}):`)
          for (const warning of warnings) {
            lines.push(`- [${warning.kind}] ${warning.message}`)
          }
        }
        return lines.join('\n')
      }

      if (typeof args?.path === 'string' && args.path.trim() !== '') {
        const scanned = await scanWorkspaceSkills(args.path.trim(), {
          ...scanOpts,
          isPrivate: owner.bot.private === true,
          excludeBotId: owner.bot.id,
        })
        const { tools, error } = resolveToolsForAgent(exec?.agent)
        return formatResult(
          `Workspace skill scan: ${scanned.root}`,
          undefined,
          scanned.skills,
          scanned.warnings,
          { envProfilesForAudit: undefined, boundEnvProfileIds: undefined, availableTools: tools, toolAvailabilityError: error },
        )
      }

      const target = typeof args?.bot === 'string' && args.bot.trim() !== ''
        ? roster.resolveBotRef(args.bot.trim())
        : owner.bot
      if (target.private === true && target.id !== owner.bot.id) {
        throw new BotError('forbidden', 'Private Bot skills cannot be inspected by other Bots.')
      }
      const room = target.private !== true && target.id === owner.bot.id && owner.room?.id ? state.rooms?.[owner.room.id] : undefined
      const dirs = resolveEffectiveBotSkillDirs(target, room)
      const scanned = await scanMultipleSkillDirs(dirs, {
        ...scanOpts,
        isPrivate: target.private === true,
        excludeBotId: target.id,
      })
      const targetAgent = target.id === owner.bot.id ? exec?.agent : ctx.agents?.get?.(target.sessionId)
      const { tools, error } = resolveToolsForAgent(targetAgent)
      const boundEnvProfileIds = [target.envProfileId, room?.envProfileId].filter(Boolean)
      return formatResult(
        `Effective skills for ${target.name} (${target.id}):`,
        dirs,
        scanned.skills,
        scanned.warnings,
        { envProfilesForAudit: state.envProfiles, boundEnvProfileIds, availableTools: tools, toolAvailabilityError: error },
      )
    },
  })

  const envTool = defineTool({
    name: 'omnimux_bot_env',
    description: 'List, inspect, verify, or (Main Bot only) save/delete shared non-secret runtime environment profiles and declarative probes.',
    parameters: {
      action: { type: 'string', required: true, enum: ['list', 'get', 'save', 'delete', 'check'], description: 'Operation to perform.' },
      id: { type: 'string', description: 'Profile id for get, save, delete, or check.' },
      name: { type: 'string', description: 'Display name when saving.' },
      description: { type: 'string', description: 'Optional description when saving.' },
      path_prepend: { type: 'array', items: { type: 'string' }, description: 'Absolute dirs prepended to PATH (max 8).' },
      env_vars: { type: 'object', additionalProperties: true, description: 'Non-secret string env vars (max 32).' },
      probes: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Declarative binary, python_module, or path_exists probes (max 12).' },
      confirm: { type: 'boolean', description: 'Must be true to delete a profile.' },
    },
    isConcurrencySafe: args => ['list', 'get'].includes(args?.action),
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_env.')
      if (!runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
      const action = args?.action
      if (action === 'list') {
        const profiles = runtimeEnv.list()
        if (profiles.length === 0) return 'No runtime environment profiles configured.'
        return profiles.map((p) => {
          const status = p.lastCheck?.status ?? 'unchecked'
          const count = Array.isArray(p.probes) ? p.probes.length : 0
          return `- ${p.name} (id: ${p.id}, status: ${status}, probes: ${count})`
        }).join('\n')
      }
      if (action === 'get') {
        const id = String(args?.id ?? '').trim()
        if (!id) throw new BotError('invalid', 'id is required for action="get".')
        const profile = runtimeEnv.get(id)
        if (!profile) throw new BotError('not-found', `Runtime env profile "${id}" not found.`)
        return JSON.stringify(profile, null, 2)
      }
      if (action === 'check') {
        const id = String(args?.id ?? '').trim()
        if (!id) throw new BotError('invalid', 'id is required for action="check".')
        const checked = await runtimeEnv.check(id, { signal: exec?.signal })
        return JSON.stringify(checked, null, 2)
      }
      if (action === 'save') {
        if (!roster.isMain(owner.bot.id)) {
          throw new BotError('forbidden', 'Only a Main Bot can save runtime env profiles.')
        }
        const saved = await runtimeEnv.save({
          id: args?.id,
          name: args?.name,
          description: args?.description,
          pathPrepend: args?.path_prepend ?? args?.pathPrepend ?? [],
          envVars: args?.env_vars ?? args?.envVars ?? {},
          probes: args?.probes ?? [],
        })
        return JSON.stringify(saved, null, 2)
      }
      if (action === 'delete') {
        if (!roster.isMain(owner.bot.id)) {
          throw new BotError('forbidden', 'Only a Main Bot can delete runtime env profiles.')
        }
        const id = String(args?.id ?? '').trim()
        if (!id) throw new BotError('invalid', 'id is required for action="delete".')
        if (args?.confirm !== true) {
          return JSON.stringify({
            ok: false,
            error: 'confirmation-required',
            message: 'Deleting an env profile clears its bindings on Bots and groups. Pass confirm: true to proceed.',
          })
        }
        const removed = await runtimeEnv.delete(id, { confirm: true })
        return JSON.stringify(removed, null, 2)
      }
      throw new BotError('invalid', `Unsupported action "${String(action ?? '')}".`)
    },
  })

  const teamTool = defineTool({
    name: 'omnimux_bot_team',
    description: 'Create a full Bot team atomically (Main Bot only), check three-state readiness, or record real workflow verification evidence.',
    parameters: {
      action: { type: 'string', required: true, enum: ['create', 'readiness', 'record_verification'], description: 'Operation to perform.' },
      team: { type: 'string', description: 'Team group ID or name for readiness or record_verification.' },
      name: { type: 'string', description: 'Unique team group name when creating.' },
      section: { type: 'string', description: 'Optional sidebar section name or ID.' },
      members: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '2-12 specs ({ name, role, instructions, ... }) or { ref } for existing Bots.' },
      admin: { type: 'string', description: 'Admin Bot name or ID within members.' },
      reply_mode: { type: 'string', enum: ['admin', 'everyone'], description: 'Group reply mode.' },
      notice: { type: 'string', description: 'Optional pinned group notice.' },
      work_dir: { type: 'string', description: 'Shared working dir path.' },
      extra_dirs: { type: 'array', items: { type: 'string' }, description: 'Shared extra dirs (max 8).' },
      skill_dirs: { type: 'array', items: { type: 'string' }, description: 'Shared skill dirs (max 8).' },
      env_profile: { type: 'string', description: 'Shared runtime env profile id.' },
      run_probes: { type: 'boolean', description: 'Run bound env probes during readiness check.' },
      kind: { type: 'string', enum: ['handoff', 'end_to_end', 'publish', 'custom'], description: 'Verification kind.' },
      summary: { type: 'string', description: 'Verification summary (max 300 chars).' },
      evidence: { type: 'string', description: 'Observed verification evidence (max 1000 chars).' },
    },
    isConcurrencySafe: args => args?.action === 'readiness' && args?.run_probes !== true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_team.')
      if (!teamBlueprint) throw new BotError('unavailable', 'Team blueprint service is unavailable.')
      if (owner.bot.private === true) {
        throw new BotError('forbidden', 'Private Bots cannot access team blueprints or team readiness.')
      }
      if (hasForbiddenBotMutation(args) || args?.main !== undefined) {
        throw new BotError('forbidden', 'Only the user can configure permissions, agent presets, or privacy mode.')
      }
      const action = args?.action
      if (action === 'create') {
        if (!roster.isMain(owner.bot.id)) {
          throw new BotError('forbidden', 'Only a Main Bot can create a team blueprint.')
        }
        const res = await teamBlueprint.applyTeamBlueprint(args, { actor: owner.bot.id, exec })
        return JSON.stringify(res, null, 2)
      }
      const teamRef = String(args?.team ?? args?.name ?? '').trim()
      if (!teamRef) throw new BotError('invalid', 'team is required.')
      const stateObj = getState()
      const targetRoom = Object.values(stateObj.rooms ?? {}).find(r => r && (r.id === teamRef || String(r.name ?? '').trim().toLowerCase() === teamRef.toLowerCase()))
      const isMain = roster.isMain(owner.bot.id)
      const isMember = Boolean(targetRoom && (targetRoom.members ?? []).includes(owner.bot.id))
      const isAdmin = Boolean(targetRoom && targetRoom.admin === owner.bot.id)
      if (action === 'readiness') {
        if (!isMain && !isMember) {
          throw new BotError('forbidden', 'Only a Main Bot or team member can inspect team readiness.')
        }
        if (!targetRoom) throw new BotError('not-found', `Team group "${teamRef}" not found.`)
        const res = await teamBlueprint.evaluateTeamReadiness(targetRoom.id, {
          runProbes: args?.run_probes === true,
          signal: exec?.signal,
        })
        return JSON.stringify(res, null, 2)
      }
      if (action === 'record_verification') {
        if (!isMain && !isAdmin) {
          throw new BotError('forbidden', 'Only a Main Bot or team admin can record verification evidence.')
        }
        if (!targetRoom) throw new BotError('not-found', `Team group "${teamRef}" not found.`)
        const res = await teamBlueprint.recordTeamVerification(targetRoom.id, {
          kind: args?.kind ?? 'custom',
          summary: args?.summary,
          evidence: args?.evidence,
          verifiedBy: owner.bot.name || owner.bot.id,
        })
        return JSON.stringify(res, null, 2)
      }
      throw new BotError('invalid', `Unsupported action "${String(action ?? '')}".`)
    },
  })

  const workspaceSearchTool = defineTool({
    name: 'omnimux_bot_workspace_search',
    description: 'Search workspace file paths or text lines across hidden config folders (.agents, .venv, .dsh) and valid symlinks while pruning noisy metadata dirs and skipping protected paths.',
    parameters: {
      query: { type: 'string', required: true, description: 'Literal substring or wildcard (*, ?) pattern (max 256 chars).' },
      mode: { type: 'string', enum: ['files', 'content'], description: 'Match file paths ("files", default) or text lines ("content").' },
      path: { type: 'string', description: 'Absolute search root directory (defaults to caller working dir).' },
      file_glob: { type: 'string', description: 'Optional wildcard file filter for content mode.' },
      case_sensitive: { type: 'boolean', description: 'Match case sensitively (default false).' },
      include_hidden: { type: 'boolean', description: 'Include non-noisy hidden folders like .agents and .venv (default true).' },
      follow_symlinks: { type: 'boolean', description: 'Follow safe symlinks with cycle guards (default true).' },
      max_depth: { type: 'number', description: 'Max recursion depth (1-16, default 8).' },
      max_results: { type: 'number', description: 'Max returned hits (1-200, default 50).' },
    },
    isConcurrencySafe: () => true,
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const owner = resolveOwner(exec?.agent)
      if (!owner) throw new BotError('stale', 'Only active team Bot sessions can call omnimux_bot_workspace_search.')
      if (!workspaceSearch) throw new BotError('unavailable', 'Workspace search service is unavailable.')
      const result = await workspaceSearch.search({
        query: args?.query,
        mode: args?.mode,
        path: args?.path,
        fileGlob: args?.file_glob,
        caseSensitive: args?.case_sensitive,
        includeHidden: args?.include_hidden,
        followSymlinks: args?.follow_symlinks,
        maxDepth: args?.max_depth,
        maxResults: args?.max_results,
      }, {
        actorBot: owner.bot,
        room: owner.room,
        signal: exec?.signal,
      })
      return JSON.stringify(result, null, 2)
    },
  })

  const entries = [
    { def: listTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: createTool, when: ({ agent }) => isMainCaller(agent) },
    { def: updateTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: stopTool, when: ({ agent }) => isMainCaller(agent) },
    { def: listModelsTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: deleteSectionTool, when: ({ agent }) => isMainCaller(agent) },
    { def: workspaceSkillsTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: envTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: teamTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
    { def: workspaceSearchTool, when: ({ agent }) => Boolean(resolveOwner(agent)) },
  ]
  const definitions = entries.map(entry => entry.def)
  const disposers = entries.map(entry => registerBotTool(ctx.tools, entry.def, entry.when))

  return {
    definitions,
    close() {
      for (const release of disposers.reverse()) {
        try { release?.() } catch { /* ignore */ }
      }
    },
  }
}
