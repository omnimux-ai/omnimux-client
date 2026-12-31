import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { BOT_NAME_MAX, BOT_ROLE_MAX } from '../protocol.js'
import { nameProblem } from '../vendor/mentions.js'
import { describeGoalPendingConfirmation } from '../vendor/goals-reducer.js'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir, isGuardedDataDir, realBeyond } from './folders.js'
import { MAX_GROUP_MEMBERS, MAX_NOTICE_CHARS, MAX_ROOM_NAME_CHARS, MIN_GROUP_MEMBERS, trimString, validateReplyMode } from './groups-helpers.js'
import { cleanAvatarInput } from './roster.js'
import { isPrivateProtectedPath } from './runtime-env.js'
import { workspaceDirectoryOf } from './sessions.js'
import { BotError } from './state.js'
import { auditSkillCapabilities, cleanSkillDirs } from './workspace-skills.js'

const MAX_VERIFICATION_RECORDS = 20
const VERIFICATION_KINDS = new Set(['handoff', 'end_to_end', 'publish', 'custom'])
const SKILL_BLOCKING_WARNING_KINDS = new Set([
  'broken-symlink',
  'symlink-loop',
  'invalid-frontmatter',
  'guarded-data-dir',
  'missing-root',
  'invalid-root',
  'private-overlap',
  'unreadable',
])
const UNGROUPED_SECTION_SENTINEL_RE = /^(none|null|无|未分组)$/i

function hasForbiddenTeamMutation(obj) {
  return obj?.permission !== undefined
    || obj?.agentPreset !== undefined
    || obj?.agent_preset !== undefined
    || obj?.private !== undefined
    || obj?.main !== undefined
}

function normalizeNameKey(value) {
  return String(value ?? '').trim().toLowerCase()
}

function pickEnvProfileId(obj) {
  const raw = obj?.env_profile !== undefined ? obj.env_profile : obj?.envProfileId
  if (raw === undefined) return undefined
  if (raw === null || String(raw).trim() === '') return null
  return String(raw).trim()
}

function pickWorkDir(obj) {
  return obj?.work_dir !== undefined ? obj.work_dir : obj?.workDir
}

function pickExtraDirs(obj) {
  return obj?.extra_dirs !== undefined ? obj.extra_dirs : obj?.extraDirs
}

function pickSkillDirs(obj) {
  return obj?.skill_dirs !== undefined ? obj.skill_dirs : obj?.skillDirs
}

/**
 * Create the team blueprint provisioning and honest three-state readiness service.
 */
export function createTeamBlueprintService({
  ctx,
  getState,
  commitState,
  withStateLock,
  roster,
  groups,
  extraFolders,
  runtimeConfig,
  runtimeEnv,
  workspaceSkills,
  scheduler,
  deliverMessage,
  getTeamDir,
  getDataRoots,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  const resolveWorkspacePath = id => workspaceDirectoryOf(ctx, id)

  async function validateOptionalEnvProfile(envProfileId, stateObj, contextLabel) {
    if (!envProfileId) return undefined
    if (!stateObj.envProfiles || !Object.hasOwn(stateObj.envProfiles, envProfileId)) {
      throw new BotError('not-found', `Unknown runtime env profile "${envProfileId}" on ${contextLabel}.`)
    }
    return envProfileId
  }

  async function validatePublicDirs({ workDir, extraDirs, skillDirs, stateObj, teamDir, dataRoots }) {
    let cleanedWorkDir
    if (workDir !== undefined && workDir !== null && String(workDir).trim() !== '') {
      cleanedWorkDir = await cleanWorkDir(workDir, { teamDir, dataRoots, requireExists: false })
      if (cleanedWorkDir) {
        await checkDirectoryOverlap({
          dir: cleanedWorkDir,
          isPrivate: false,
          teamDir,
          bots: stateObj.bots,
          rooms: stateObj.rooms,
          privateArchives: stateObj.privateArchives,
          resolveWorkspacePath,
        })
      }
    }
    let cleanedExtras
    if (extraDirs !== undefined) {
      cleanedExtras = await cleanExtraDirs(extraDirs, { teamDir, dataRoots, requireExists: false })
      for (const dir of cleanedExtras) {
        await checkDirectoryOverlap({
          dir,
          isPrivate: false,
          teamDir,
          bots: stateObj.bots,
          rooms: stateObj.rooms,
          privateArchives: stateObj.privateArchives,
          resolveWorkspacePath,
        })
      }
    }
    let cleanedSkills
    if (skillDirs !== undefined) {
      cleanedSkills = await cleanSkillDirs(skillDirs, {
        teamDir,
        dataRoots,
        bots: stateObj.bots,
        rooms: stateObj.rooms,
        privateArchives: stateObj.privateArchives,
        isPrivate: false,
        requireExists: false,
        resolveWorkspacePath,
      })
    }
    return { cleanedWorkDir, cleanedExtras, cleanedSkills }
  }

  async function applyTeamBlueprint(rawBlueprint, { actor = 'user', exec } = {}) {
    if (scheduler?.isReadOnly?.()) {
      throw new BotError('readonly', 'The Bot runtime is read-only.')
    }
    if (actor !== 'user' && !roster.isMain(actor)) {
      throw new BotError('forbidden', 'Only the user or a Main Bot can create a team blueprint.')
    }
    if (!rawBlueprint || typeof rawBlueprint !== 'object') {
      throw new BotError('invalid', 'Team blueprint must be an object.')
    }
    if (actor !== 'user' && hasForbiddenTeamMutation(rawBlueprint)) {
      throw new BotError('forbidden', 'Only the user can configure permissions, agent presets, or privacy mode.')
    }

    const stateObj = getState()
    const teamDir = getTeamDir?.()
    const dataRoots = getDataRoots?.()

    const cleanName = trimString(rawBlueprint.name).slice(0, MAX_ROOM_NAME_CHARS)
    if (!cleanName) {
      throw new BotError('invalid', 'Team name is required.')
    }
    const existingRoom = Object.values(stateObj.rooms ?? {}).find(r => r && normalizeNameKey(r.name) === normalizeNameKey(cleanName))
    if (existingRoom) {
      throw new BotError('conflict', `A group named "${cleanName}" already exists.`)
    }

    const rawMembers = Array.isArray(rawBlueprint.members) ? rawBlueprint.members : []
    if (rawMembers.length < MIN_GROUP_MEMBERS || rawMembers.length > MAX_GROUP_MEMBERS) {
      throw new BotError('invalid', `Team blueprint requires between ${MIN_GROUP_MEMBERS} and ${MAX_GROUP_MEMBERS} members (got ${rawMembers.length}).`)
    }

    const resolvedMode = validateReplyMode(rawBlueprint.reply_mode ?? rawBlueprint.mode ?? 'admin')
    const rawNotice = rawBlueprint.notice !== undefined ? String(rawBlueprint.notice).trim() : ''
    if (rawNotice.length > MAX_NOTICE_CHARS) {
      throw new BotError('invalid', `Team notice exceeds ${MAX_NOTICE_CHARS} characters.`)
    }

    const sharedEnvProfileId = await validateOptionalEnvProfile(pickEnvProfileId(rawBlueprint), stateObj, 'team')
    const sharedDirs = await validatePublicDirs({
      workDir: pickWorkDir(rawBlueprint),
      extraDirs: pickExtraDirs(rawBlueprint),
      skillDirs: pickSkillDirs(rawBlueprint),
      stateObj,
      teamDir,
      dataRoots,
    })

    const rawSectionInput = rawBlueprint.section !== undefined ? trimString(rawBlueprint.section) : ''
    const rawSection = UNGROUPED_SECTION_SENTINEL_RE.test(rawSectionInput) ? '' : rawSectionInput
    const existingSection = rawSection
      ? (stateObj.sections ?? []).find(sec => sec && (sec.id === rawSection || normalizeNameKey(sec.name) === normalizeNameKey(rawSection)))
      : undefined

    const memberPlans = []
    const seenExistingIds = new Set()
    const seenNewNames = new Set()
    const approvalPaths = new Set()
    const pushApprovalDir = (dir) => { if (typeof dir === 'string' && dir.trim()) approvalPaths.add(dir.trim()) }
    pushApprovalDir(sharedDirs.cleanedWorkDir)
    for (const d of sharedDirs.cleanedExtras ?? []) pushApprovalDir(d)
    for (const d of sharedDirs.cleanedSkills ?? []) pushApprovalDir(d)

    for (let idx = 0; idx < rawMembers.length; idx += 1) {
      const entry = rawMembers[idx]
      if (typeof entry === 'string' || (entry && typeof entry === 'object' && typeof entry.ref === 'string' && entry.ref.trim() !== '')) {
        const ref = typeof entry === 'string' ? entry.trim() : entry.ref.trim()
        const bot = roster.resolveBotRef(ref)
        if (bot.private === true) {
          throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a team blueprint.`)
        }
        if (seenExistingIds.has(bot.id)) {
          throw new BotError('conflict', `Duplicate member "${bot.name}" in team blueprint.`)
        }
        seenExistingIds.add(bot.id)
        memberPlans.push({ kind: 'existing', bot })
        continue
      }
      if (!entry || typeof entry !== 'object') {
        throw new BotError('invalid', `Member at index ${idx} must be a Bot reference or specification object.`)
      }
      if (actor !== 'user' && hasForbiddenTeamMutation(entry)) {
        throw new BotError('forbidden', 'Only the user can configure permissions, agent presets, or privacy mode.')
      }
      const memberName = trimString(entry.name).slice(0, BOT_NAME_MAX)
      if (!memberName) {
        throw new BotError('invalid', `New member at index ${idx} requires a name.`)
      }
      const badName = nameProblem(memberName)
      if (badName) throw new BotError('invalid', badName)
      const nameKey = normalizeNameKey(memberName)
      if (seenNewNames.has(nameKey)) {
        throw new BotError('conflict', `Duplicate member name "${memberName}" in team blueprint.`)
      }
      if (roster.findBotByName(memberName)) {
        throw new BotError('conflict', `A Bot named "${memberName}" already exists.`)
      }
      seenNewNames.add(nameKey)

      const role = trimString(entry.role).slice(0, BOT_ROLE_MAX)
      if (!role) {
        throw new BotError('invalid', `New member "${memberName}" requires a role.`)
      }
      const instructions = typeof entry.instructions === 'string' ? entry.instructions.trim() : ''
      if (!instructions) {
        throw new BotError('invalid', `New member "${memberName}" requires instructions.`)
      }

      let modelRef
      if (entry.model !== undefined && entry.model !== null && String(entry.model).trim() !== '') {
        modelRef = await runtimeConfig.resolveModel(String(entry.model).trim())
        if (actor !== 'user' && String(modelRef).startsWith('local-')) {
          throw new BotError('forbidden', 'Only the user can assign a local CLI engine to a Bot.')
        }
      }
      let effortId
      if (entry.effort !== undefined && entry.effort !== null && String(entry.effort).trim() !== '') {
        if (!modelRef) throw new BotError('invalid', `Pick a model before setting effort for "${memberName}".`)
        effortId = await runtimeConfig.resolveEffort(modelRef, String(entry.effort).trim())
      }

      if (entry.avatar !== undefined && entry.avatar !== null && entry.avatar !== '') {
        cleanAvatarInput(entry.avatar)
      }

      const memberEnvId = pickEnvProfileId(entry) !== undefined
        ? await validateOptionalEnvProfile(pickEnvProfileId(entry), stateObj, memberName)
        : sharedEnvProfileId
      const memberDirs = await validatePublicDirs({
        workDir: pickWorkDir(entry),
        extraDirs: pickExtraDirs(entry),
        skillDirs: pickSkillDirs(entry),
        stateObj,
        teamDir,
        dataRoots,
      })
      const effectiveWorkDir = memberDirs.cleanedWorkDir ?? sharedDirs.cleanedWorkDir
      const effectiveExtras = memberDirs.cleanedExtras ?? sharedDirs.cleanedExtras
      const effectiveSkills = memberDirs.cleanedSkills ?? sharedDirs.cleanedSkills
      pushApprovalDir(effectiveWorkDir)
      for (const d of effectiveExtras ?? []) pushApprovalDir(d)
      for (const d of effectiveSkills ?? []) pushApprovalDir(d)

      memberPlans.push({
        kind: 'new',
        brief: typeof entry.brief === 'string' && entry.brief.trim() ? entry.brief.trim() : undefined,
        spec: {
          name: memberName,
          role,
          instructions,
          ...(modelRef ? { model: modelRef } : {}),
          ...(effortId ? { effort: effortId } : {}),
          ...(effectiveWorkDir ? { workDir: effectiveWorkDir } : {}),
          ...(effectiveExtras ? { extraDirs: effectiveExtras } : {}),
          ...(effectiveSkills ? { skillDirs: effectiveSkills } : {}),
          ...(memberEnvId ? { envProfileId: memberEnvId } : {}),
          ...(typeof entry.avatar === 'string' && entry.avatar.trim() ? { avatar: entry.avatar.trim() } : {}),
        },
      })
    }

    const adminRef = rawBlueprint.admin !== undefined && rawBlueprint.admin !== null ? trimString(rawBlueprint.admin) : ''
    let adminPlanIndex = 0
    if (adminRef) {
      const adminKey = normalizeNameKey(adminRef)
      const matched = memberPlans.findIndex((item) => {
        if (item.kind === 'existing') {
          return item.bot.id === adminRef || normalizeNameKey(item.bot.name) === adminKey
        }
        return normalizeNameKey(item.spec.name) === adminKey
      })
      if (matched < 0) {
        throw new BotError('invalid', `Team admin "${adminRef}" must be one of the blueprint members.`)
      }
      adminPlanIndex = matched
    }

    // Request upfront directory approvals before creating any entity.
    if (exec && approvalPaths.size > 0 && typeof extraFolders?.approveExtraDirs === 'function') {
      await extraFolders.approveExtraDirs(exec, {
        paths: [...approvalPaths],
        before: [],
        who: { en: `team "${cleanName}"`, zh: `团队「${cleanName}」` },
      })
    }

    const createdBotIds = []
    const deferredBriefs = []
    let createdSectionId = null
    let createdRoomId = null
    let resolvedSectionId = existingSection?.id

    try {
      if (rawSection && !resolvedSectionId) {
        const createdSec = await roster.saveSection({ name: rawSection })
        createdSectionId = createdSec.id
        resolvedSectionId = createdSec.id
      }

      const memberIds = []
      const defaultTeamWorkDir = sharedDirs.cleanedWorkDir ?? teamDir
      for (const plan of memberPlans) {
        if (plan.kind === 'existing') {
          memberIds.push(plan.bot.id)
          continue
        }
        const bot = await roster.createBot({
          ...plan.spec,
          ...(plan.spec.workDir ? {} : (defaultTeamWorkDir ? { workDir: defaultTeamWorkDir } : {})),
          ...(resolvedSectionId ? { sectionId: resolvedSectionId } : {}),
          createdBy: actor === 'user' ? null : actor,
        }, { actor })
        createdBotIds.push(bot.id)
        memberIds.push(bot.id)
        if (plan.brief) {
          deferredBriefs.push({ botId: bot.id, sessionId: bot.sessionId, brief: plan.brief })
        }
      }

      const room = await groups.createGroup({
        name: cleanName,
        members: memberIds,
        admin: memberIds[adminPlanIndex],
        reply_mode: resolvedMode,
        ...(rawNotice ? { notice: rawNotice } : {}),
        ...(sharedDirs.cleanedWorkDir ? { work_dir: sharedDirs.cleanedWorkDir } : {}),
        ...(sharedDirs.cleanedExtras ? { extra_dirs: sharedDirs.cleanedExtras } : {}),
        ...(sharedDirs.cleanedSkills ? { skill_dirs: sharedDirs.cleanedSkills } : {}),
        ...(sharedEnvProfileId ? { env_profile: sharedEnvProfileId } : {}),
        ...(resolvedSectionId ? { sectionId: resolvedSectionId } : {}),
      }, { actor })
      createdRoomId = room.id

      // Deliver optional member briefs only after the full team commits past rollback.
      for (const item of deferredBriefs) {
        const briefText = `Initial brief:\n\n${item.brief}\n\nIntroduce yourself briefly and begin helping with this brief.`
        await deliverMessage?.({
          sessionId: item.sessionId,
          requestId: `brief:${item.botId}`,
          text: briefText,
        })?.catch?.(err => warn('omnimux-bots: team blueprint brief delivery failed', err))
      }

      const readiness = await evaluateTeamReadiness(room.id, { runProbes: false })
      return {
        ok: true,
        team: room,
        createdBotIds,
        createdSectionId,
        readiness,
      }
    } catch (cause) {
      // Roll back ONLY entities minted by this blueprint call; leave pre-existing entities untouched.
      if (createdRoomId) {
        await groups.deleteGroup(createdRoomId).catch(err => warn('omnimux-bots: team blueprint rollback deleteGroup failed', err))
      }
      for (const botId of [...createdBotIds].reverse()) {
        await roster.deleteBot(botId).catch(err => warn('omnimux-bots: team blueprint rollback deleteBot failed', err))
      }
      if (createdSectionId) {
        await roster.deleteEmptySection(createdSectionId).catch(err => warn('omnimux-bots: team blueprint rollback deleteSection failed', err))
      }
      throw cause
    }
  }

  async function evaluateTeamReadiness(roomRef, { runProbes = false, signal, availableTools, availableModels } = {}) {
    if (runProbes && scheduler?.isReadOnly?.()) {
      throw new BotError('readonly', 'The Bot runtime is read-only.')
    }
    const initialState = getState()
    const initialRoom = groups.pickRoom(roomRef, initialState)
    if (!initialRoom) throw new BotError('not-found', `Team group "${String(roomRef ?? '')}" not found.`)

    const initialMemberIds = Array.isArray(initialRoom.members) ? initialRoom.members : []
    const boundEnvIds = new Set()
    if (initialRoom.envProfileId) boundEnvIds.add(initialRoom.envProfileId)
    for (const memberId of initialMemberIds) {
      const bot = initialState.bots?.[memberId]
      if (bot?.envProfileId) boundEnvIds.add(bot.envProfileId)
    }

    const probeOverrides = new Map()
    if (runProbes && runtimeEnv) {
      for (const envId of boundEnvIds) {
        if (signal?.aborted) {
          probeOverrides.set(envId, { status: 'unchecked', error: 'aborted' })
          continue
        }
        if (!initialState.envProfiles || !Object.hasOwn(initialState.envProfiles, envId)) continue
        try {
          const checkRes = await runtimeEnv.check(envId, { signal })
          if (checkRes?.stale) {
            probeOverrides.set(envId, { status: 'unchecked', error: 'stale' })
          }
        } catch (err) {
          warn(`omnimux-bots: readiness probe failed for "${envId}"`, err)
          probeOverrides.set(envId, {
            status: 'failed',
            error: String(err?.message ?? err?.code ?? 'probe failed').slice(0, 240),
          })
        }
      }
    }

    const stateObj = getState()
    const room = groups.pickRoom(initialRoom.id, stateObj)
    if (!room) throw new BotError('not-found', `Team group "${initialRoom.id}" not found.`)
    const memberIds = Array.isArray(room.members) ? room.members : []
    const members = memberIds.map(id => stateObj.bots?.[id]).filter(Boolean)

    // Tier 1: created
    const memberCountValid = memberIds.length >= MIN_GROUP_MEMBERS && memberIds.length <= MAX_GROUP_MEMBERS
    const allMembersExist = members.length === memberIds.length
    const noPrivateMembers = members.every(bot => bot.private !== true)
    const adminValid = !room.admin || memberIds.includes(room.admin)
    const createdOk = memberCountValid && allMembersExist && noPrivateMembers && adminValid
    const created = {
      status: createdOk ? 'ready' : 'incomplete',
      memberCount: memberIds.length,
      memberCountValid,
      allMembersExist,
      noPrivateMembers,
      adminValid,
      hasSection: Boolean(room.sectionId),
    }

    // Tier 2: env_ready (honest check — never fabricate 'ready' without passing env probes)
    const teamDir = getTeamDir?.()
    const dataRoots = getDataRoots?.()
    const privacyOpts = { bots: stateObj.bots, privateArchives: stateObj.privateArchives, resolveWorkspacePath }
    const directoryIssues = []
    const dirsToCheck = new Set()
    for (const dir of [room.workDir, ...(room.extraDirs ?? [])]) {
      if (typeof dir === 'string' && dir.trim()) dirsToCheck.add(dir.trim())
    }
    for (const bot of members) {
      for (const dir of [bot.workDir, ...(bot.extraDirs ?? [])]) {
        if (typeof dir === 'string' && dir.trim()) dirsToCheck.add(dir.trim())
      }
      if (!bot.workDir && bot.workspaceId) {
        const wsPath = resolveWorkspacePath(bot.workspaceId)
        if (wsPath) {
          dirsToCheck.add(wsPath)
        } else {
          directoryIssues.push({ path: `workspace:${bot.workspaceId}`, status: 'missing' })
        }
      }
    }
    for (const dir of dirsToCheck) {
      const canonical = await realBeyond(dir)
      if (await isGuardedDataDir(canonical, { dataRoots, teamDir }) || await isPrivateProtectedPath(canonical, privacyOpts)) {
        directoryIssues.push({ path: dir, status: 'guarded' })
        continue
      }
      const info = await stat(canonical).catch(() => undefined)
      if (!info) {
        directoryIssues.push({ path: dir, status: 'missing' })
      } else if (!info.isDirectory()) {
        directoryIssues.push({ path: dir, status: 'not-directory' })
      }
    }

    const skillWarnings = []
    const uniqueSkillPaths = new Set()
    const roomSkills = []
    const memberSkillBuckets = []
    if (workspaceSkills) {
      const recordScan = (scan, targetBucket) => {
        for (const s of scan?.skills ?? []) {
          if (s?.path) uniqueSkillPaths.add(s.path)
          targetBucket.push(s)
        }
        for (const w of scan?.warnings ?? []) {
          if (SKILL_BLOCKING_WARNING_KINDS.has(w?.kind)) skillWarnings.push(w)
        }
      }
      if (Array.isArray(room.skillDirs) && room.skillDirs.length > 0) {
        recordScan(
          await workspaceSkills.scanForTarget({ roomId: room.id, signal }).catch(err => ({ skills: [], warnings: [{ kind: 'missing-root', message: String(err?.message ?? err?.code ?? 'scan failed') }] })),
          roomSkills,
        )
      }
      for (const bot of members) {
        if (!Array.isArray(bot.skillDirs) || bot.skillDirs.length === 0) continue
        const bucket = []
        recordScan(
          await workspaceSkills.scanForTarget({ botId: bot.id, signal }).catch(err => ({ skills: [], warnings: [{ kind: 'missing-root', message: String(err?.message ?? err?.code ?? 'scan failed') }] })),
          bucket,
        )
        memberSkillBuckets.push({ bot, skills: bucket })
      }
    }
    const skillCount = uniqueSkillPaths.size

    const allEnvIds = new Set()
    if (room.envProfileId) allEnvIds.add(room.envProfileId)
    for (const bot of members) {
      if (bot.envProfileId) allEnvIds.add(bot.envProfileId)
    }
    const envProfiles = []
    for (const envId of allEnvIds) {
      const profile = stateObj.envProfiles && Object.hasOwn(stateObj.envProfiles, envId)
        ? stateObj.envProfiles[envId]
        : undefined
      if (!profile) {
        envProfiles.push({ id: envId, name: null, status: 'missing', passed: 0, failed: 1, total: 1 })
        continue
      }
      const override = probeOverrides.get(envId)
      if (override) {
        envProfiles.push({
          id: profile.id,
          name: profile.name,
          status: override.status,
          passed: 0,
          failed: override.status === 'failed' ? 1 : 0,
          total: profile.probes?.length ?? 0,
          error: override.error,
        })
        continue
      }
      const lc = profile.lastCheck
      if (!lc || lc.status === 'unchecked') {
        envProfiles.push({ id: profile.id, name: profile.name, status: 'unchecked', passed: 0, failed: 0, total: profile.probes?.length ?? 0 })
      } else {
        envProfiles.push({
          id: profile.id,
          name: profile.name,
          status: lc.status,
          passed: lc.passed ?? 0,
          failed: lc.failed ?? 0,
          total: lc.total ?? 0,
          checkedAt: lc.checkedAt,
        })
      }
    }

    const effectiveEnvProfilesMap = {}
    for (const [id, profile] of Object.entries(stateObj.envProfiles ?? {})) {
      if (!profile) continue
      const override = probeOverrides.get(id)
      effectiveEnvProfilesMap[id] = override
        ? { ...profile, overrideStatus: override.status }
        : profile
    }
    const resolveMemberTools = (bot) => {
      if (availableTools !== undefined) return { tools: availableTools, error: undefined }
      if (typeof ctx.tools?.getAll !== 'function') return { tools: undefined, error: undefined }
      const agent = ctx.agents?.get?.(bot.sessionId)
      if (!agent) return { tools: undefined, error: undefined }
      try {
        return { tools: (ctx.tools.getAll(agent) ?? []).map(tool => tool?.name).filter(Boolean), error: undefined }
      } catch (err) {
        warn(`omnimux-bots: readiness tool lookup failed for "${bot.id}"`, err)
        return { tools: undefined, error: String(err?.message ?? err?.code ?? 'tool lookup failed').slice(0, 200) }
      }
    }
    const bridge = ctx.get?.('omnimuxBotLlmBridge')
    let effectiveModels = availableModels
    let modelAvailabilityError
    if (effectiveModels === undefined && typeof bridge?.listSelectableModels === 'function' && typeof runtimeConfig?.listSelectableModels === 'function') {
      try {
        effectiveModels = await runtimeConfig.listSelectableModels({ includeUnavailable: false })
      } catch (err) {
        modelAvailabilityError = String(err?.message ?? err?.code ?? 'model lookup failed').slice(0, 200)
        warn('omnimux-bots: readiness model lookup failed', err)
      }
    }
    const auditItems = []
    if (roomSkills.length > 0) {
      let sharedTools = availableTools
      let sharedToolsError
      if (sharedTools === undefined && members.length > 0) {
        const perMember = members.map(bot => resolveMemberTools(bot))
        const firstErr = perMember.find(item => item.error)?.error
        if (firstErr) {
          sharedToolsError = firstErr
        } else if (perMember.every(item => Array.isArray(item.tools))) {
          let intersect = new Set(perMember[0].tools)
          for (const item of perMember.slice(1)) {
            const set = new Set(item.tools)
            intersect = new Set([...intersect].filter(name => set.has(name)))
          }
          sharedTools = [...intersect]
        }
      }
      const roomAudit = auditSkillCapabilities(roomSkills, {
        availableTools: sharedTools,
        availableModels: effectiveModels,
        toolAvailabilityError: sharedToolsError,
        modelAvailabilityError,
        envProfiles: effectiveEnvProfilesMap,
        boundEnvProfileIds: room.envProfileId ? [room.envProfileId] : [],
      })
      for (const entry of roomAudit.skills) auditItems.push({ ...entry, ownerScope: 'room', ownerId: room.id })
    }
    for (const { bot, skills: botSkills } of memberSkillBuckets) {
      const { tools: botTools, error: botToolsError } = resolveMemberTools(bot)
      const botBoundEnvs = [bot.envProfileId, room.envProfileId].filter(Boolean)
      const botAudit = auditSkillCapabilities(botSkills, {
        availableTools: botTools,
        availableModels: effectiveModels,
        toolAvailabilityError: botToolsError,
        modelAvailabilityError,
        envProfiles: effectiveEnvProfilesMap,
        boundEnvProfileIds: botBoundEnvs,
      })
      for (const entry of botAudit.skills) auditItems.push({ ...entry, ownerScope: 'bot', ownerId: bot.id })
    }
    const skillCapabilityAudit = {
      skills: auditItems,
      declaredCount: auditItems.filter(s => s.declared).length,
      readyCount: auditItems.filter(s => s.status === 'ready').length,
      degradedCount: auditItems.filter(s => s.status === 'degraded').length,
      uncheckedCount: auditItems.filter(s => s.status === 'unchecked').length,
      blockedCount: auditItems.filter(s => s.status === 'blocked').length,
      hasBlocked: auditItems.some(s => s.status === 'blocked'),
    }

    const hasEnvFailure = directoryIssues.length > 0
      || skillWarnings.length > 0
      || skillCapabilityAudit.blockedCount > 0
      || envProfiles.some(p => p.status === 'failed' || p.status === 'missing')
    const hasEnvUnchecked = envProfiles.length === 0
      || envProfiles.some(p => p.status === 'unchecked')
      || skillCapabilityAudit.uncheckedCount > 0
    const envStatus = hasEnvFailure ? 'failed' : (hasEnvUnchecked ? 'unchecked' : 'ready')
    const env_ready = {
      status: envStatus,
      checkedDirCount: dirsToCheck.size,
      directoryIssues,
      skillCount,
      skillWarningCount: skillWarnings.length,
      skillWarnings: skillWarnings.slice(0, 10),
      blockedSkillCount: skillCapabilityAudit.blockedCount,
      skillCapabilityAudit,
      envProfiles,
      ...(envStatus === 'unchecked' && envProfiles.length === 0 ? { reason: 'no-env-profile-bound' } : {}),
    }

    // Tier 3: workflow_verified (only explicit persisted verification records flip to 'verified';
    // trivial [PASS] replies or room report settlements never count as workflow verification).
    const records = Array.isArray(room.readinessVerification) ? structuredClone(room.readinessVerification) : []
    const db = scheduler?.coordDb
    let completedWorkCount = 0
    if (db && !db.isClosed?.() && typeof db.listWorks === 'function') {
      const works = db.listWorks({ roomId: room.id, limit: 100 }) ?? []
      completedWorkCount = works.filter(w => w?.status === 'done' && String(w?.summary ?? '').trim() !== '[PASS]').length
    }
    const workflow_verified = {
      status: records.length > 0 ? 'verified' : 'not_verified',
      completedWorkCount,
      records,
    }

    return {
      teamId: room.id,
      teamName: room.name,
      checkedAt: Date.now(),
      created,
      env_ready,
      workflow_verified,
      pendingUserConfirmation: describeGoalPendingConfirmation(room.goal),
    }
  }

  async function recordTeamVerification(roomRef, { kind = 'custom', summary, evidence, verifiedBy = 'user' } = {}) {
    if (scheduler?.isReadOnly?.()) {
      throw new BotError('readonly', 'The Bot runtime is read-only.')
    }
    const cleanKind = String(kind ?? 'custom').trim().toLowerCase()
    if (!VERIFICATION_KINDS.has(cleanKind)) {
      throw new BotError('invalid', `Unsupported verification kind "${cleanKind}". Use handoff, end_to_end, publish, or custom.`)
    }
    const cleanSummary = trimString(summary).slice(0, 300)
    if (!cleanSummary) throw new BotError('invalid', 'Verification summary is required.')
    const cleanEvidence = trimString(evidence).slice(0, 1000)
    if (!cleanEvidence) throw new BotError('invalid', 'Verification evidence is required.')

    const targetRoom = groups.pickRoom(roomRef, getState())
    if (!targetRoom) throw new BotError('not-found', `Team group "${String(roomRef ?? '')}" not found.`)

    const record = {
      id: `ver-${randomUUID().slice(0, 8)}`,
      kind: cleanKind,
      summary: cleanSummary,
      evidence: cleanEvidence,
      verifiedBy: trimString(verifiedBy).slice(0, 160) || 'user',
      verifiedAt: Date.now(),
    }

    const mutate = typeof withStateLock === 'function' ? withStateLock : (fn => fn())
    await mutate(async () => {
      const current = getState()
      const draft = structuredClone(current)
      const room = draft.rooms?.[targetRoom.id]
      if (!room) throw new BotError('not-found', `Team group "${targetRoom.id}" not found.`)
      const prev = Array.isArray(room.readinessVerification) ? room.readinessVerification : []
      room.readinessVerification = [...prev, record].slice(-MAX_VERIFICATION_RECORDS)
      await commitState(draft)
    })

    return evaluateTeamReadiness(targetRoom.id, { runProbes: false })
  }

  return Object.freeze({
    applyTeamBlueprint,
    evaluateTeamReadiness,
    recordTeamVerification,
  })
}
