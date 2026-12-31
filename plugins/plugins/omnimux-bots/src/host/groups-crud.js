import { randomUUID } from 'node:crypto'
import {
  resolveUserInvite,
  roomCall,
  roomVisible,
  waitsOnMember,
} from '../vendor/room-message.js'
import { roomMemberAddress } from '../vendor/threads.js'
import {
  digest,
  postReceipt,
  registerInvitations,
  roomPostKey,
} from './room-posts.js'
import { BotError } from './state.js'
import { cleanSkillDirs } from './workspace-skills.js'
import {
  MIN_GROUP_MEMBERS,
  MAX_GROUP_MEMBERS,
  groupBook,
  relayContextBook,
  trimString,
  parseMentions,
  assertWritable,
  normalizeRoomFiles,
  pickRoom,
  resolveMemberBot,
  validateRoomName,
  autoRoomName,
  validateReplyMode,
  validateNotice,
  effectiveRootsForMember,
  effectiveRoomRoots,
} from './groups-helpers.js'

export function createGroupCrudActions({
  ctx,
  getState,
  ownerOf,
  isMain,
  roster,
  privacy,
  scheduler,
  approvals,
  extraFolders,
  runtimeConfig,
  ledger,
  emitRoomEvent,
  onStateChanged,
  onGroupSkillsChanged,
  onGroupDeleted,
  getTeamDir,
  getDataRoots,
  graceMs,
  warn,
  memberStops,
  groupTasks,
  groupGoals,
  roomReports,
  findRoom,
  coordDb,
  writableCoordDb,
  mutateState,
  mutateRoom,
  memberStopGuard,
  withStoppingMembers,
  isMemberStopping,
  validateMembers,
  validatePermission,
  resolveRoomWorkDirs,
  reconcileLedger,
  appendRoomRow,
  publishRow,
  ensureMemberSession,
  ensureRoomSession,
  runMemberTurn,
  wakeInvitedSpeakers,
  stopMembers,
  assertStopped,
  stopRoomWork,
} = {}) {
  async function createGroup({
    name,
    members,
    admin,
    reply_mode,
    mode,
    notice,
    work_dir,
    workDir,
    extra_dirs,
    extraDirs,
    skill_dirs,
    skillDirs,
    env_profile,
    envProfileId,
    permission,
    section,
    sectionId,
    avatar,
  } = {}, { exec, actor } = {}) {
    assertWritable(scheduler?.isReadOnly)
    if (permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    const stateObj = getState()
    const memberIds = validateMembers(members, stateObj)
    const hasExplicitName = trimString(name) !== ''
    const cleanName = hasExplicitName
      ? validateRoomName(name, stateObj)
      : autoRoomName(memberIds, stateObj)
    let adminId = memberIds[0]
    if (admin !== undefined && admin !== null && trimString(admin) !== '') {
      const adminBot = resolveMemberBot(stateObj, admin)
      if (!adminBot || !memberIds.includes(adminBot.id)) {
        throw new BotError('invalid', 'Group admin must be one of the group members.')
      }
      adminId = adminBot.id
    }
    const resolvedMode = validateReplyMode(reply_mode ?? mode)
    const cleanNotice = validateNotice(notice)
    const resolvedPermission = validatePermission(permission, { actor })
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(work_dir ?? workDir, extra_dirs ?? extraDirs, stateObj)
    const rawSkillDirs = skill_dirs !== undefined ? skill_dirs : skillDirs
    const rawEnvProfile = env_profile !== undefined ? env_profile : envProfileId
    let resolvedEnvProfileId = null
    if (rawEnvProfile !== undefined && rawEnvProfile !== null && String(rawEnvProfile).trim() !== '') {
      const cleanEnvId = String(rawEnvProfile).trim()
      if (!stateObj.envProfiles || !Object.hasOwn(stateObj.envProfiles, cleanEnvId)) {
        throw new BotError('not-found', `Unknown runtime env profile "${cleanEnvId}".`)
      }
      resolvedEnvProfileId = cleanEnvId
    }
    const cleanSkills = rawSkillDirs !== undefined
      ? await cleanSkillDirs(rawSkillDirs, {
          teamDir: getTeamDir?.(),
          dataRoots: getDataRoots?.(),
          bots: stateObj.bots,
          rooms: stateObj.rooms,
          privateArchives: stateObj.privateArchives,
          isPrivate: false,
          requireExists: false,
        })
      : []
    const workingSections = structuredClone(stateObj.sections ?? [])
    const workingState = { ...stateObj, sections: workingSections }
    const resolvedSectionId = roster?.resolveSectionInput?.(workingState, { section, sectionId })
    const sectionsChanged = resolvedSectionId && workingSections.length !== (stateObj.sections ?? []).length

    if (exec) {
      const who = { en: `group "${cleanName}"`, zh: `群聊「${cleanName}」` }
      if (cleanDir) {
        await extraFolders?.approveFolder?.(exec, { path: cleanDir, who })
      }
      if (cleanExtras.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanExtras, before: [], who })
      }
      if (cleanSkills.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanSkills, before: [], who })
      }
    }

    const roomId = `room-${randomUUID().slice(0, 8)}`
    const room = {
      id: roomId,
      name: cleanName,
      named: hasExplicitName,
      members: memberIds,
      admin: adminId,
      mode: resolvedMode,
      ...(cleanNotice ? { notice: cleanNotice } : {}),
      ...(cleanDir ? { workDir: cleanDir } : {}),
      ...(cleanExtras.length > 0 ? { extraDirs: cleanExtras } : {}),
      ...(cleanSkills.length > 0 ? { skillDirs: cleanSkills } : {}),
      ...(resolvedEnvProfileId ? { envProfileId: resolvedEnvProfileId } : {}),
      permission: resolvedPermission,
      ...(resolvedSectionId ? { sectionId: resolvedSectionId } : {}),
      ...(avatar && typeof avatar === 'object' ? { avatar } : {}),
      sessions: {},
      segments: {},
      seq: 0,
      log: [],
      seen: {},
      tasks: {},
      todos: [],
      pastGoals: [],
      createdAt: Date.now(),
    }

    await mutateState((draft) => {
      if (resolvedEnvProfileId && (!draft.envProfiles || !Object.hasOwn(draft.envProfiles, resolvedEnvProfileId))) {
        throw new BotError('not-found', `Unknown runtime env profile "${resolvedEnvProfileId}".`)
      }
      if (sectionsChanged) draft.sections = workingSections
      draft.rooms[roomId] = room
    })
    onStateChanged()
    if (cleanSkills.length > 0) onGroupSkillsChanged?.(roomId)
    emitRoomEvent({ type: 'room-created', roomId, room: structuredClone(room) })
    try {
      const ensured = await ensureRoomSession(roomId)
      if (ensured?.sessionId) {
        const freshRoom = findRoom(getState(), roomId)
        if (freshRoom) return structuredClone(freshRoom)
      }
    } catch (err) {
      warn(`groups: initial relay provisioning deferred for "${roomId}": ${err?.message ?? String(err)}`)
    }
    return structuredClone(room)
  }

  async function updateGroup(roomRef, patch = {}, { exec, actor } = {}) {
    assertWritable(scheduler?.isReadOnly)
    if (patch?.permission !== undefined && actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    const nextName = patch.name !== undefined ? validateRoomName(patch.name, stateObj, existing.id) : existing.name
    let nextMembers = patch.members !== undefined ? validateMembers(patch.members, stateObj) : [...(existing.members ?? [])]
    if (Array.isArray(patch.add_members) && patch.add_members.length > 0) {
      for (const ref of patch.add_members) {
        const bot = resolveMemberBot(stateObj, ref)
        if (!bot) throw new BotError('not-found', `Bot "${String(ref ?? '')}" was not found.`)
        if (bot.private) throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
        if (!nextMembers.includes(bot.id)) nextMembers.push(bot.id)
      }
    }
    if (Array.isArray(patch.remove_members) && patch.remove_members.length > 0) {
      const toRemove = new Set()
      for (const ref of patch.remove_members) {
        const bot = resolveMemberBot(stateObj, ref)
        toRemove.add(bot?.id ?? trimString(ref))
      }
      nextMembers = nextMembers.filter(id => !toRemove.has(id))
    }
    if (nextMembers.length < MIN_GROUP_MEMBERS || nextMembers.length > MAX_GROUP_MEMBERS) {
      throw new BotError('invalid', `Group must have between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} members (got ${nextMembers.length}).`)
    }
    privacy?.checkNoPrivate?.(nextMembers)

    let nextAdmin = existing.admin
    if (patch.admin !== undefined) {
      const rawAdmin = typeof patch.admin === 'string' ? trimString(patch.admin).toLowerCase() : ''
      if (patch.admin === null || rawAdmin === '' || rawAdmin === 'none' || rawAdmin === 'nobody' || rawAdmin === 'null') {
        nextAdmin = null
      } else {
        const adminBot = resolveMemberBot(stateObj, patch.admin)
        if (!adminBot || !nextMembers.includes(adminBot.id)) {
          throw new BotError('invalid', 'Group admin must be one of the group members.')
        }
        nextAdmin = adminBot.id
      }
    } else if (nextAdmin && !nextMembers.includes(nextAdmin)) {
      nextAdmin = nextMembers[0]
    }

    const nextMode = (patch.reply_mode !== undefined || patch.mode !== undefined)
      ? validateReplyMode(patch.reply_mode ?? patch.mode)
      : (existing.mode ?? 'admin')
    const nextNotice = patch.notice !== undefined ? validateNotice(patch.notice) : (existing.notice ?? '')
    const nextPermission = patch.permission !== undefined
      ? validatePermission(patch.permission, { actor })
      : (existing.permission ?? 'default')

    const nextDirInput = patch.work_dir !== undefined ? patch.work_dir : (patch.workDir !== undefined ? patch.workDir : existing.workDir)
    const nextExtraInput = patch.extra_dirs !== undefined ? patch.extra_dirs : (patch.extraDirs !== undefined ? patch.extraDirs : existing.extraDirs)
    const { workDir: cleanDir, extraDirs: cleanExtras } = await resolveRoomWorkDirs(nextDirInput, nextExtraInput, stateObj)
    const hasSkillDirsPatch = patch.skill_dirs !== undefined || patch.skillDirs !== undefined
    const hasEnvProfilePatch = patch.env_profile !== undefined || patch.envProfileId !== undefined
    let nextEnvProfileId = existing.envProfileId
    if (hasEnvProfilePatch) {
      const rawEnv = patch.env_profile !== undefined ? patch.env_profile : patch.envProfileId
      if (rawEnv === null || String(rawEnv).trim() === '') {
        nextEnvProfileId = null
      } else {
        const cleanEnvId = String(rawEnv).trim()
        if (!stateObj.envProfiles || !Object.hasOwn(stateObj.envProfiles, cleanEnvId)) {
          throw new BotError('not-found', `Unknown runtime env profile "${cleanEnvId}".`)
        }
        nextEnvProfileId = cleanEnvId
      }
    }
    const cleanSkills = hasSkillDirsPatch
      ? await cleanSkillDirs(patch.skill_dirs !== undefined ? patch.skill_dirs : patch.skillDirs, {
          teamDir: getTeamDir?.(),
          dataRoots: getDataRoots?.(),
          bots: stateObj.bots,
          rooms: stateObj.rooms,
          privateArchives: stateObj.privateArchives,
          isPrivate: false,
          requireExists: false,
        })
      : existing.skillDirs

    if (exec) {
      const who = { en: `group "${nextName}"`, zh: `群聊「${nextName}」` }
      if (cleanDir && cleanDir !== existing.workDir) {
        await extraFolders?.approveFolder?.(exec, { path: cleanDir, who })
      }
      if (cleanExtras.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanExtras, before: existing.extraDirs ?? [], who })
      }
      if (hasSkillDirsPatch && cleanSkills.length > 0) {
        await extraFolders?.approveExtraDirs?.(exec, { paths: cleanSkills, before: existing.skillDirs ?? [], who })
      }
    }

    const hasSectionPatch = patch.section !== undefined || patch.sectionId !== undefined
    const workingSections = hasSectionPatch ? structuredClone(stateObj.sections ?? []) : null
    const nextSectionId = hasSectionPatch
      ? roster?.resolveSectionInput?.({ ...stateObj, sections: workingSections }, { section: patch.section, sectionId: patch.sectionId })
      : existing.sectionId
    const sectionsChanged = Boolean(hasSectionPatch && workingSections && workingSections.length !== (stateObj.sections ?? []).length)

    const removedMembers = (existing.members ?? []).filter(id => !nextMembers.includes(id))
    const saveMembership = () => mutateState((draft) => {
      if (sectionsChanged) draft.sections = workingSections
      const target = draft.rooms?.[existing.id]
      if (!target) return undefined
      target.name = nextName
      if (patch.name !== undefined) target.named = true
      target.members = nextMembers
      target.admin = nextAdmin
      target.mode = nextMode
      if (nextNotice) target.notice = nextNotice
      else delete target.notice
      target.permission = nextPermission
      if (cleanDir) target.workDir = cleanDir
      else delete target.workDir
      target.extraDirs = cleanExtras
      if (hasSkillDirsPatch) {
        if (cleanSkills.length > 0) target.skillDirs = cleanSkills
        else delete target.skillDirs
      }
      if (hasEnvProfilePatch) {
        if (nextEnvProfileId) {
          if (!draft.envProfiles || !Object.hasOwn(draft.envProfiles, nextEnvProfileId)) {
            throw new BotError('not-found', `Unknown runtime env profile "${nextEnvProfileId}".`)
          }
          target.envProfileId = nextEnvProfileId
        } else delete target.envProfileId
      }
      if (hasSectionPatch) {
        if (nextSectionId) target.sectionId = nextSectionId
        else delete target.sectionId
      }
      if (patch.avatar !== undefined) {
        if (patch.avatar && typeof patch.avatar === 'object') target.avatar = patch.avatar
        else delete target.avatar
      }
      for (const removedId of removedMembers) {
        if (target.sessions) delete target.sessions[removedId]
        if (target.segments) delete target.segments[removedId]
        if (target.seen) delete target.seen[removedId]
        if (target.memberDirs) delete target.memberDirs[removedId]
      }
      return structuredClone(target)
    })

    // Keep every departing member fenced through the roster commit, including
    // while a different member's native cancellation is still pending.
    const updatedRoom = await withStoppingMembers(existing.id, removedMembers, async () => {
      if (removedMembers.length) {
        assertStopped(await stopMembers(existing.id, removedMembers, 'Removed from group'))
        for (const id of removedMembers) {
          const sid = existing.sessions?.[id]
          if (sid) {
            approvals?.cancelApprovalsForSession?.(sid)
            extraFolders?.clearWritableRoots?.(sid)
          }
          for (const seg of existing.segments?.[id] ?? []) {
            const segId = seg?.sessionId
            if (segId && segId !== sid) {
              approvals?.cancelApprovalsForSession?.(segId)
              extraFolders?.clearWritableRoots?.(segId)
            }
          }
        }
      }
      return saveMembership()
    })

    for (const removedId of removedMembers) {
      await groupGoals()?.goalMemberRemoved?.(existing.id, removedId)?.catch?.(() => {})
      await groupTasks()?.cancelMemberTasks?.(existing.id, removedId, 'Removed from group')?.catch?.(() => {})
    }
    if (!nextAdmin && existing.admin) {
      await groupGoals()?.goalAdminCleared?.(existing.id, 'Group admin was cleared')?.catch?.(() => {})
    }

    for (const botId of updatedRoom?.members ?? []) {
      const sid = updatedRoom.sessions?.[botId]
      const bot = getState().bots?.[botId]
      if (sid && bot) {
        await runtimeConfig?.applyPermission?.(bot, sid, updatedRoom)
        const sessionObj = ctx.sessions?.get?.(sid) ?? ctx.agents?.get?.(sid)?.session ?? sid
        await extraFolders?.syncWritableRoots?.(sessionObj, effectiveRootsForMember(updatedRoom, bot))
      }
    }

    let finalRoom = updatedRoom
    if (updatedRoom?.sessionId) {
      if (updatedRoom.workDir !== existing.workDir) {
        try {
          await ensureRoomSession(existing.id)
          finalRoom = findRoom(getState(), existing.id) ?? updatedRoom
        } catch (err) {
          warn(`groups: relay rotation deferred for "${existing.id}": ${err?.message ?? String(err)}`)
        }
      } else {
        if (updatedRoom.name !== existing.name) {
          await ctx.sessionController?.rename?.({ sessionId: updatedRoom.sessionId, title: updatedRoom.name })?.catch?.(() => {})
        }
        const roomSessionObj = ctx.sessions?.get?.(updatedRoom.sessionId)
          ?? ctx.agents?.get?.(updatedRoom.sessionId)?.session
          ?? updatedRoom.sessionId
        await extraFolders?.syncWritableRoots?.(roomSessionObj, effectiveRoomRoots(updatedRoom))
      }
    }

    onStateChanged()
    const skillsChanged = hasSkillDirsPatch
      && JSON.stringify(cleanSkills ?? []) !== JSON.stringify(existing.skillDirs ?? [])
    const membersChanged = JSON.stringify(nextMembers) !== JSON.stringify(existing.members ?? [])
    if (skillsChanged || membersChanged) onGroupSkillsChanged?.(existing.id)
    emitRoomEvent({ type: 'room-updated', roomId: existing.id, room: structuredClone(finalRoom) })
    return structuredClone(finalRoom)
  }

  async function deleteGroup(roomRef) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const existing = pickRoom(roomRef, stateObj)
    if (!existing) throw new BotError('not-found', `Group "${String(roomRef ?? '')}" does not exist.`)

    await withStoppingMembers(existing.id, existing.members, async () => {
      await stopRoomWork(existing.id, { reason: 'Group deleted', quiet: true })
      await roomReports()?.forgetRoomReports?.(existing)
      if (existing.sessionId) {
        approvals?.cancelApprovalsForSession?.(existing.sessionId)
        await extraFolders?.clearWritableRoots?.(existing.sessionId)
      }
      for (const [memberId, sid] of Object.entries(existing.sessions ?? {})) {
        if (sid) {
          approvals?.cancelApprovalsForSession?.(sid)
          await extraFolders?.clearWritableRoots?.(sid)
        }
        for (const seg of existing.segments?.[memberId] ?? []) {
          const segId = seg?.sessionId
          if (segId && segId !== sid) {
            approvals?.cancelApprovalsForSession?.(segId)
            await extraFolders?.clearWritableRoots?.(segId)
          }
        }
      }
      for (const [memberId, segs] of Object.entries(existing.segments ?? {})) {
        if (existing.sessions?.[memberId]) continue
        for (const seg of segs ?? []) {
          const segId = seg?.sessionId
          if (segId) {
            approvals?.cancelApprovalsForSession?.(segId)
            await extraFolders?.clearWritableRoots?.(segId)
          }
        }
      }
      ledger?.drop?.(groupBook(existing.id))
      ledger?.drop?.(relayContextBook(existing.id))

      await mutateState((draft) => {
        if (draft.rooms) delete draft.rooms[existing.id]
      })
    }, { all: true })
    await onGroupDeleted?.(existing)
    onStateChanged()
    emitRoomEvent({ type: 'room-deleted', roomId: existing.id })
    return { deleted: true, roomId: existing.id, name: existing.name }
  }

  async function postUserMessage({
    requestId, expectedRelaySessionId, relayMessageIds, discardedRelayContextIds,
    roomId,
    text,
    files,
    contentParts,
    extraContextTexts,
    authorName = 'User',
    fromBotId = null,
    intent = 'chat',
    to,
    via,
    report_back = false,
    callerWorkId,
    fromSessionId,
  } = {}) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const room = pickRoom(roomId, stateObj)
    if (!room) throw new BotError('not-found', `Group "${String(roomId ?? '')}" does not exist.`)
    const cleanText = trimString(text)
    const cleanFiles = normalizeRoomFiles(files)
    const cleanParts = Array.isArray(contentParts) ? contentParts.filter(p => p && typeof p === 'object') : []
    const cleanExtras = Array.isArray(extraContextTexts)
      ? extraContextTexts.map(s => trimString(s)).filter(Boolean)
      : []
    if (!cleanText && cleanFiles.length === 0 && cleanParts.length === 0 && cleanExtras.length === 0) {
      throw new BotError('invalid', 'Message text or attachments are required.')
    }

    const postKey = roomPostKey(room.id, { requestId, expectedRelaySessionId, fromBotId, fromSessionId })
    const postDigest = digest([cleanText, cleanFiles, cleanParts, cleanExtras, intent, to, report_back, via])
    const receipt = await mutateRoom(room.id, async (target, draft) => {
      if (expectedRelaySessionId && expectedRelaySessionId !== target.sessionId) {
        throw new BotError('stale', 'This group has moved to a different session.')
      }
      if (fromBotId) {
        const owner = ownerOf?.(fromSessionId)
        if (!owner || owner.blocked || owner.bot?.id !== fromBotId || draft.bots[fromBotId]?.private ||
            (!isMain?.(fromBotId) && !target.members.includes(fromBotId))) {
          throw new BotError('forbidden', 'This Bot can no longer post to the group.')
        }
      }
      if (!writableCoordDb()) throw new BotError('unavailable', 'Group delivery storage is unavailable.')
      const stored = ledger.findByPostKey(groupBook(target.id), postKey)
      if (stored) {
        if (stored.postDigest !== postDigest) throw new BotError('conflict', 'Group request ID already used for different content.')
        if (stored.seq <= (target.seq ?? 0)) return { __skipSave: true, value: postReceipt(stored, true) }
        await reconcileLedger(target, postKey)
        return postReceipt(stored)
      }
      const members = target.members.map(id => draft.bots[id]).filter(Boolean)
      const explicit = Array.isArray(to) ? to.map(ref => resolveMemberBot(draft, ref)).filter(b => b && target.members.includes(b.id)) : []
      const route = intent === 'notice' ? roomVisible() : resolveUserInvite({
        members, adminId: target.admin, mode: target.mode ?? 'admin',
        mentions: explicit.length ? { all: false, found: explicit } : parseMentions(cleanText, members),
      })
      if (memberStops.get(target.id)?.pending || route.to?.some(id => isMemberStopping(target.id, id))) {
        throw new BotError('conflict', 'The group or recipient is stopping. Try sending again after it has stopped.')
      }
      const reportId = intent === 'request' && report_back === true ? randomUUID() : undefined
      if (reportId && !fromBotId) throw new BotError('invalid', 'report_back requires a calling Bot session.')
      delete target.stoppedAt
      delete target.idlePaused
      const caller = fromSessionId ? ownerOf?.(fromSessionId) : undefined
      const reportOrigin = reportId ? {
        parentWorkId: callerWorkId, fromTaskId: caller?.task?.id, fromRoomId: caller?.room?.id,
      } : undefined
      const row = await appendRoomRow(target, {
        from: fromBotId ?? 'user', fromName: authorName, text: cleanText,
        openingPost: true, postKey, postDigest, route, intent,
        ...(via !== undefined ? { via } : {}),
        ...(cleanFiles.length ? { files: cleanFiles } : {}),
        ...(cleanExtras.length || cleanParts.length ? { contextDigest: digest([cleanParts, cleanExtras]) } : {}),
        relaySessionId: target.sessionId,
        ...(expectedRelaySessionId && relayMessageIds?.length ? { relayMessageIds } : {}),
        ...(expectedRelaySessionId && discardedRelayContextIds?.length ? { discardedRelayContextIds } : {}),
        ...(reportId ? { reportId, reportOrigin, reportWorkId: 'room-report:' + reportId, scopedReport: explicit.length > 0 } : {}),
      })
      registerInvitations(coordDb(), target, row, roomReports())
      return postReceipt(row)
    })
    if (!receipt) throw new BotError('not-found', 'This group no longer exists.')
    if (receipt.reportBack) receipt.reportBack = roomReports()?.getReportById(receipt.reportBack.id) ?? receipt.reportBack
    if (receipt.replay) return receipt
    const { row, route } = receipt
    publishRow(row)
    await groupGoals()?.goalUserMessage?.(room.id)?.catch?.(err => warn('Group goal update failed', err))
    if (intent !== 'notice') {
      const latestRoom = findRoom(getState(), room.id)
      if (!latestRoom) throw new BotError('stale', 'Group was deleted during delivery.')
      roomReports()?.enterLate?.(row.reportId ?? room.id)
      void wakeInvitedSpeakers({
        room: latestRoom, inviteRoute: route, postKey,
        triggerText: cleanText, senderLabel: authorName, ordered: Boolean(route?.ordered),
        files: cleanFiles, contentParts: cleanParts, extraContextTexts: cleanExtras,
      }).catch(err => warn('Group delivery failed', err)).finally(() => {
        roomReports()?.leaveLate?.(row.reportId ?? room.id)
        void roomReports()?.settleRoomReports?.(room.id)?.catch(err => warn('Group report failed', err))
      })
    } else {
      await roomReports()?.settleRoomReports?.(room.id)
    }
    return receipt
  }

  async function callInGroup({
    roomId,
    callerBot,
    targetBot,
    text,
    parentWorkId,
    callerExchangeId,
    follows,
  }) {
    assertWritable(scheduler?.isReadOnly)
    const stateObj = getState()
    const room = findRoom(stateObj, roomId)
    if (!room) throw new BotError('not-found', `Group "${String(roomId ?? '')}" does not exist.`)
    if (!callerBot || !(room.members ?? []).includes(callerBot.id)) {
      throw new BotError('forbidden', `Caller Bot "${callerBot?.name ?? ''}" is not a member of group "${room.name}".`)
    }
    if (!targetBot || !(room.members ?? []).includes(targetBot.id)) {
      throw new BotError('forbidden', `Target Bot "${targetBot?.name ?? ''}" is not a member of group "${room.name}".`)
    }
    if (callerBot.id === targetBot.id) {
      throw new BotError('invalid', 'Cannot delegate to yourself inside a group.')
    }
    const dbForLookup = coordDb()
    const canReadDb = dbForLookup != null && !dbForLookup.isClosed?.()
    const isCallerWork = w => Boolean(
      w && w.kind === 'room_work'
      && (w.meta?.routeKind === 'invite'
        || w.meta?.kind === 'caller'
        || (w.parentWorkId == null && w.meta?.routeKind !== 'call')),
    )
    const callerMatchesExchange = (w, exchangeId) => isCallerWork(w)
      && (exchangeId === undefined
        || w.meta?.callerExchangeId === exchangeId
        || w.meta?.exchangeId === exchangeId
        || w.activeDeliveryKey === exchangeId)
    // Select the caller parent once before cycle checks and reuse it for both
    // cycle detection and writes; stale invite/caller parents from an earlier
    // exchange are dropped while nested room calls keep their real parent.
    let parentWork = canReadDb && parentWorkId ? dbForLookup.getWork(parentWorkId) : undefined
    if (isCallerWork(parentWork) && !callerMatchesExchange(parentWork, callerExchangeId)) {
      parentWork = undefined
    }
    if (!parentWork && canReadDb && callerExchangeId !== undefined) {
      parentWork = dbForLookup.listWorks({
        botId: callerBot.id,
        kind: 'room_work',
        roomId: room.id,
        activeOnly: true,
        limit: 20,
      }).find(w => callerMatchesExchange(w, callerExchangeId))
    }
    const effectiveParentWorkId = canReadDb ? parentWork?.workId : parentWorkId
    if (waitsOnMember(dbForLookup, room.id, callerBot.id, targetBot.id, { callerWorkId: effectiveParentWorkId })) {
      throw new BotError(
        'conflict',
        `${targetBot.name} is already waiting on your work in "${room.name}". Use omnimux_bot_ask_back or reply with your result.`,
      )
    }

    const cleanText = trimString(text)
    if (!cleanText) throw new BotError('invalid', 'Delegation text is required.')

    const callerIsCurrent = memberStopGuard(room.id, callerBot.id)
    const targetIsCurrent = memberStopGuard(room.id, targetBot.id)
    const canCall = () => callerIsCurrent() && targetIsCurrent()
    if (!canCall()) throw new BotError('stale', 'The group or member is stopping.')
    const targetSessionId = await ensureMemberSession(room, targetBot, { callerBotId: callerBot.id })
    let childWorkId
    const callId = `gcall-${randomUUID()}`
    const route = roomCall([targetBot.id], { expectsResult: true, follows, callId, parentWorkId: effectiveParentWorkId })
    const row = await mutateRoom(room.id, target => {
      if (!canCall() || target.sessionId !== room.sessionId || target.sessions?.[targetBot.id] !== targetSessionId ||
          !target.members.includes(callerBot.id) || !target.members.includes(targetBot.id) || target.stoppedAt) {
        throw new BotError('stale', 'The group changed before delegation.')
      }
      return appendRoomRow(target, {
        from: callerBot.id, fromName: callerBot.name, to: [targetBot.id], text: cleanText, route, callId,
      })
    })
    if (!row) throw new BotError('not-found', 'Group no longer exists.')
    if (!canCall()) throw new BotError('stale', 'The group or member stopped before delegation.')

    // Persist the intent before creating any required dependency. A failed
    // write or registration must never leave a child the caller waits on.
    if (writableCoordDb()) {
      const db = coordDb()
      childWorkId = db.transaction(() => {
        const { work } = db.createWork({
          botId: targetBot.id, kind: 'room_work', originKind: 'group', roomId: room.id,
          logicalAddress: roomMemberAddress(room.id, targetBot.id),
          parentWorkId: effectiveParentWorkId, status: 'idle', sessionId: targetSessionId, workspaceDir: room.workDir || undefined,
          title: `${room.name}: ${callerBot.name} -> ${targetBot.name}`,
          meta: { callId, callerBotId: callerBot.id, routeKind: 'call', follows, callSeq: row.seq, relay: room.sessionId },
        })
        if (effectiveParentWorkId) {
          db.createCall({
            callId, parentWorkId: effectiveParentWorkId, childWorkId: work.workId, callerBotId: callerBot.id,
            calleeBotId: targetBot.id, visibleScope: 'room', roomId: room.id,
            initialMessage: { text: cleanText }, meta: follows ? { follows } : undefined,
          })
        }
        roomReports()?.expandScopedReports?.(room.id, callerBot.id, [targetBot])
        return work.workId
      })
    }

    const turnResult = await runMemberTurn({
      roomId: room.id,
      botId: targetBot.id,
      triggerText: cleanText,
      senderLabel: callerBot.name,
      callerName: callerBot.name,
      routeKind: 'call',
      callId,
      parentWorkId: effectiveParentWorkId,
      askedBy: callerBot.id,
      workId: childWorkId,
      waitGraceMs: graceMs,
    })

    if (turnResult.yielded) {
      return {
        accepted: true,
        status: 'working',
        roomId: room.id,
        callId,
        workId: childWorkId,
        targetBotId: targetBot.id,
        targetName: targetBot.name,
        message: `${targetBot.name} has a pending call ${callId} in group "${room.name}" (yielded after ${graceMs}ms).`,
      }
    }

    if (effectiveParentWorkId && callId && writableCoordDb()) {
      const msg = coordDb().listInbox(effectiveParentWorkId, { unreadOnly: true, includeNotes: false })
        .find(m => m.kind === 'result' && m.callId === callId)
      if (msg) {
        try { coordDb().ackInboxSeq(effectiveParentWorkId, msg.seq) } catch {}
      }
    }

    return {
      accepted: true,
      status: turnResult.status ?? 'done',
      roomId: room.id,
      callId,
      workId: childWorkId,
      targetBotId: targetBot.id,
      targetName: targetBot.name,
      reply: turnResult.text ?? '',
      passed: Boolean(turnResult.passed),
    }
  }

  return {
    createGroup,
    updateGroup,
    deleteGroup,
    postUserMessage,
    callInGroup,
  }
}
