import { randomUUID } from 'node:crypto'
import {
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  DEFAULT_BOT_COLORS,
  LEGACY_BOT_COLORS,
  SECTION_COLORS,
  SECTION_NAME_MAX,
} from '../protocol.js'
import { avatarFromSeed, encodeAvatarShape, parseAvatarShape } from '../avatar.js'
import { applyReadOnlyBoundary, botTemplate, buildTemplateInstructions, templateKickoffText } from '../templates.js'
import { SOURCE_KIND } from '../vendor/context-messages.js'
import { nameProblem } from '../vendor/mentions.js'
import { foregroundAddress, isActiveTask, ownChatSessions, retiredTaskSessionIds } from '../vendor/threads.js'
import { checkDirectoryOverlap, cleanExtraDirs, cleanWorkDir, realBeyond, unquote } from './folders.js'
import { cleanSkillDirs } from './workspace-skills.js'
import { BotError, findBot } from './state.js'
import { workspaceDirectoryOf } from './sessions.js'

const normalizeName = value => String(value ?? '').trim().toLowerCase()

function currentColor(color) {
  if (typeof color !== 'string') return color
  return Object.hasOwn(LEGACY_BOT_COLORS, color) ? LEGACY_BOT_COLORS[color] : color
}

function isValidColor(color) {
  return typeof color === 'string' && (DEFAULT_BOT_COLORS.includes(color) || /^#[0-9a-f]{6}$/i.test(color))
}

function sanitizeKickoffError(err) {
  return String(err?.message || err?.code || 'Kickoff delivery failed')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
}

function mintKickoffRequestId(botId, seed) {
  const cleanSeed = String(seed ?? 'kickoff').replace(/[^a-zA-Z0-9_.:-]/g, '-').slice(0, 80)
  return `kickoff:${botId}:${cleanSeed}`.slice(0, 160)
}

// Normalizes an avatar input (a `g1:` code string or `{ shape }`) to the stored
// `{ shape }` form. Only complete, known codes are accepted so a Bot can never
// persist a profile the renderer cannot draw; legacy `image` payloads are dropped.
export function cleanAvatarInput(raw) {
  const code = typeof raw === 'string' ? raw.trim() : raw?.shape
  const dna = parseAvatarShape(code)
  if (!dna) throw new BotError('invalid', `Unknown Bot avatar \"${String(code ?? '').slice(0, 64)}\".`)
  return { shape: encodeAvatarShape(dna) }
}

export function createRosterService(ctx, {
  getState,
  commitState,
  runtimeConfig,
  extraFolders,
  privacy,
  localAgents,
  getParts,
  getCoordSessionIds,
  getTeamDir,
  getDataRoots,
  provisionSession,
  deliverMessage,
  stopTask,
  mintId,
  onBotStopped,
  onBotDeleted,
  onPrivateEnabled,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  const heldNames = new Set()
  const botUpdateHooks = new Set()
  const resolveWorkspacePath = id => workspaceDirectoryOf(ctx, id)

  function onBotUpdate(fn) {
    if (typeof fn !== 'function') return () => {}
    botUpdateHooks.add(fn)
    return () => { botUpdateHooks.delete(fn) }
  }

  function notifyBotUpdate(nextBot, prevBot) {
    for (const fn of [...botUpdateHooks]) {
      try {
        fn(nextBot, prevBot)
      } catch (err) {
        warn('omnimux-bots: onBotUpdate listener failed', err)
      }
    }
  }

  const splitProvider = (ref) => {
    const raw = typeof ref === 'string' ? ref.trim() : ''
    const idx = raw.indexOf('/')
    return idx > 0 ? raw.slice(0, idx) : undefined
  }
  const isLocalRef = (ref) => {
    const prov = splitProvider(ref)
    return Boolean(prov && (localAgents?.isLocalAgentRoute?.(prov) === true || prov.startsWith('local-')))
  }
  const engineKeyOf = (ref) => {
    const prov = splitProvider(ref)
    return (prov && (localAgents?.isLocalAgentRoute?.(prov) === true || prov.startsWith('local-'))) ? prov : 'model'
  }
  const engineLabelFor = (ref) => {
    const prov = splitProvider(ref)
    if (!prov || !isLocalRef(ref)) return 'Model API'
    const label = localAgents?.labelFor?.(prov)
    return label ? `${label} (${ref})` : ref
  }

  function findBotByName(name) {
    const key = normalizeName(name)
    if (!key) return undefined
    const state = getState()
    return Object.values(state.bots ?? {}).find(entry => normalizeName(entry.name) === key)
  }

  function resolveBotRef(ref) {
    const state = getState()
    if (typeof ref === 'string' && Object.hasOwn(state.bots, ref)) {
      return state.bots[ref]
    }
    const byName = findBotByName(ref)
    if (byName) return byName
    throw new BotError('not-found', `Bot "${ref}" not found.`)
  }

  function isMain(botId) {
    const state = getState()
    return Array.isArray(state.mainBotIds) && state.mainBotIds.includes(botId)
  }

  async function holdName(name, work) {
    const key = normalizeName(name)
    if (!key) throw new BotError('invalid', 'Bot name cannot be empty.')
    if (heldNames.has(key)) {
      throw new BotError('conflict', `A Bot named "${String(name).trim()}" is already being created or renamed.`)
    }
    heldNames.add(key)
    try {
      return await work()
    } finally {
      heldNames.delete(key)
    }
  }

  function cleanSectionName(text, selfId) {
    const clean = unquote(text).replace(/\s+/g, ' ').slice(0, SECTION_NAME_MAX)
    if (!clean) throw new BotError('invalid', 'Section name cannot be empty.')
    const state = getState()
    const clash = (state.sections ?? []).find(sec => sec.id !== selfId && normalizeName(sec.name) === normalizeName(clean))
    if (clash) throw new BotError('conflict', `Another section is already called "${clean}".`)
    return clean
  }

  function resolveEnvProfileInput(state, raw) {
    if (raw === undefined) return undefined
    if (raw === null || String(raw).trim() === '') return null
    const clean = String(raw).trim()
    if (!state?.envProfiles || !Object.hasOwn(state.envProfiles, clean)) {
      throw new BotError('not-found', `Unknown runtime env profile "${clean}".`)
    }
    return clean
  }

  function resolveSectionInput(state, { section, sectionId }, { allowCreate = true } = {}) {
    if (section === undefined && sectionId === undefined) return undefined
    const raw = section !== undefined ? section : sectionId
    if (raw === null || raw === '' || /^(none|null|无|未分组)$/i.test(String(raw).trim())) return null
    const list = (state.sections ??= [])
    const byId = list.find(sec => sec.id === raw)
    if (byId) return byId.id
    if (section === undefined) throw new BotError('not-found', `Unknown section "${raw}".`)
    const byName = list.find(sec => normalizeName(sec.name) === normalizeName(raw))
    if (byName) return byName.id
    const clean = cleanSectionName(raw)
    if (!allowCreate) return clean
    const created = { id: `sec-${randomUUID().slice(0, 8)}`, name: clean, order: list.length }
    list.push(created)
    return created.id
  }

  async function validateCandidateDirs({ workDir, extraDirs, skillDirs, isPrivate, excludeBotId }) {
    const state = getState()
    const teamDir = getTeamDir?.()
    const dataRoots = getDataRoots?.()
    let cleanedWorkDir
    if (workDir !== undefined && workDir !== null && workDir !== '') {
      cleanedWorkDir = await cleanWorkDir(workDir, { teamDir, dataRoots, requireExists: false })
      if (cleanedWorkDir) {
        await checkDirectoryOverlap({
          dir: cleanedWorkDir,
          isPrivate,
          teamDir,
          bots: state.bots,
          rooms: state.rooms,
          privateArchives: state.privateArchives,
          excludeBotId,
          resolveWorkspacePath,
        })
      }
    }
    let cleanedExtras
    if (extraDirs !== undefined) {
      if (isPrivate && Array.isArray(extraDirs) && extraDirs.length > 0) {
        throw new BotError('forbidden', 'Private Bots cannot have extra folders.')
      }
      cleanedExtras = await cleanExtraDirs(extraDirs, { teamDir, dataRoots, requireExists: false })
      for (const dir of cleanedExtras) {
        await checkDirectoryOverlap({
          dir,
          isPrivate,
          teamDir,
          bots: state.bots,
          rooms: state.rooms,
          privateArchives: state.privateArchives,
          excludeBotId,
          resolveWorkspacePath,
        })
      }
    }
    let cleanedSkillDirs
    if (skillDirs !== undefined) {
      cleanedSkillDirs = await cleanSkillDirs(skillDirs, {
        teamDir,
        dataRoots,
        bots: state.bots,
        rooms: state.rooms,
        privateArchives: state.privateArchives,
        isPrivate,
        excludeBotId,
        resolveWorkspacePath,
        requireExists: false,
      })
    }
    return { cleanedWorkDir, cleanedExtras, cleanedSkillDirs }
  }

  function assertNotPrivateClone(botOrRef) {
    const bot = typeof botOrRef === 'string' ? findBot(getState(), botOrRef) : botOrRef
    if (privacy?.assertNotPrivateClone) {
      privacy.assertNotPrivateClone(bot)
      return
    }
    if (bot?.private === true) {
      throw new BotError('forbidden', `Private Bot "${bot.name}" cannot be cloned or copied.`)
    }
  }

  async function createBot(input, { actor = 'user', operation } = {}) {
    const isBotActor = actor !== undefined && actor !== 'user'
    runtimeConfig.assertUserOnlyConfigPatch(input, actor)
    const cleanName = String(input.name ?? '').trim().slice(0, BOT_NAME_MAX)
    if (!cleanName) throw new BotError('invalid', 'Bot name cannot be empty.')
    const badName = nameProblem(cleanName)
    if (badName) throw new BotError('invalid', badName)
    if (findBotByName(cleanName)) {
      throw new BotError('conflict', `A Bot named "${cleanName}" already exists.`)
    }
    return holdName(cleanName, async () => {
      if (findBotByName(cleanName)) {
        throw new BotError('conflict', `A Bot named "${cleanName}" already exists.`)
      }
      const isPrivate = input.private === true
      if (isPrivate && input.main === true) {
        throw new BotError('forbidden', 'A private Bot cannot be a Main Bot.')
      }
      let template
      if (input.templateId !== undefined) {
        template = botTemplate(input.templateId)
        if (!template) {
          throw new BotError('invalid', `Unknown Bot template "${String(input.templateId).slice(0, 64)}".`)
        }
      }
      const enableFirstRun = input.firstRun !== undefined ? input.firstRun === true : Boolean(template)
      const effectiveRole = input.role !== undefined ? input.role : template?.role
      const effectiveColorInput = input.color !== undefined ? input.color : template?.color
      const effectiveAvatarInput = input.avatar !== undefined
        ? input.avatar
        : (template ? { shape: template.avatar } : undefined)
      const effectiveReadOnlyStart = input.readOnlyStart !== undefined
        ? input.readOnlyStart === true
        : Boolean(template?.readOnlyDefault)
      const baseInstructions = input.instructions !== undefined
        ? String(input.instructions).trim()
        : (template ? buildTemplateInstructions(template, { readOnlyStart: effectiveReadOnlyStart }) : undefined)
      const effectiveInstructions = baseInstructions !== undefined
        ? (input.readOnlyStart === true ? applyReadOnlyBoundary(baseInstructions, true) : baseInstructions)
        : (input.readOnlyStart === true ? applyReadOnlyBoundary('', true) : undefined)
      const presetId = isBotActor
        ? undefined
        : (input.agentPreset === undefined || input.agentPreset === null || input.agentPreset === ''
          ? undefined
          : await runtimeConfig.checkAgentPreset(input.agentPreset))
      const permission = input.permission !== undefined
        ? runtimeConfig.validatePermissionPreset(input.permission, { actor, isPrivate })
        : undefined
      let modelRef
      if (input.model !== undefined && input.model !== null && input.model !== '') {
        modelRef = await runtimeConfig.resolveModel(input.model)
      }
      const createOnLocal = Boolean(modelRef && isLocalRef(modelRef))
      if (isBotActor && createOnLocal) {
        throw new BotError('forbidden', 'Only the user can assign a local CLI engine to a Bot.')
      }
      const effectivePresetId = createOnLocal ? undefined : presetId
      if (input.effort !== undefined && input.effort !== null && input.effort !== '' && !modelRef) {
        throw new BotError('invalid', 'Pick a model before choosing a thinking level.')
      }
      const effortId = modelRef && input.effort !== undefined
        ? await runtimeConfig.resolveEffort(modelRef, input.effort)
        : undefined

      const { cleanedWorkDir, cleanedExtras, cleanedSkillDirs } = await validateCandidateDirs({
        workDir: input.workDir,
        extraDirs: createOnLocal ? undefined : input.extraDirs,
        skillDirs: input.skillDirs,
        isPrivate,
      })
      const workspaceDir = input.workspaceId
        ? resolveWorkspacePath(input.workspaceId)
        : undefined
      const effectivePrivateDir = cleanedWorkDir
        ?? (isPrivate && workspaceDir
          ? await cleanWorkDir(workspaceDir, { teamDir: getTeamDir?.(), dataRoots: getDataRoots?.(), requireExists: false })
          : undefined)
      if (isPrivate && !effectivePrivateDir) {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder separate from the team workspace.')
      }
      const finalWorkDir = isPrivate ? effectivePrivateDir : cleanedWorkDir
      if (privacy?.checkPrivacyChange) {
        await privacy.checkPrivacyChange(
          { private: false, extraDirs: cleanedExtras },
          { nextPrivate: isPrivate, workDir: finalWorkDir, extraDirs: cleanedExtras },
        )
      }
      if (workspaceDir && !isPrivate) {
        await checkDirectoryOverlap({
          dir: workspaceDir,
          isPrivate,
          teamDir: getTeamDir?.(),
          bots: getState().bots,
          rooms: getState().rooms,
          privateArchives: getState().privateArchives,
          resolveWorkspacePath,
        })
      }

      const resolvedEnvProfileId = resolveEnvProfileInput(getState(), input.envProfileId)
      const botId = mintId('bot')
      const sessionId = mintId('session-bot')
      const sessionCwd = finalWorkDir ?? (!isPrivate && input.workspaceId === undefined ? getTeamDir?.() : undefined)
      if (!sessionCwd && input.workspaceId === undefined) {
        throw new BotError('workspace-not-found', 'No default team directory or workspace is configured for this Bot.')
      }
      // Validate before provisioning so a malformed code can never leave an orphan session behind.
      const avatar = effectiveAvatarInput ? cleanAvatarInput(effectiveAvatarInput) : { shape: encodeAvatarShape(avatarFromSeed(botId)) }
      const checkWorkspaceBinding = await provisionSession(ctx, {
        getState,
        sessionId,
        ...(isPrivate && cleanedWorkDir ? {} : { workspaceId: input.workspaceId }),
        cwd: sessionCwd,
        expectedWorkspaceDirectory: sessionCwd === undefined ? workspaceDir : undefined,
        title: cleanName,
        agentPreset: effectivePresetId,
      })

      const hasV2Metadata = effectiveRole !== undefined
        || effectiveInstructions !== undefined
        || effectiveColorInput !== undefined
        || effectiveAvatarInput !== undefined
        || modelRef !== undefined
        || effortId !== undefined
        || effectivePresetId !== undefined
        || permission !== undefined
        || finalWorkDir !== undefined
        || cleanedExtras !== undefined
        || cleanedSkillDirs !== undefined
        || input.envProfileId !== undefined
        || input.section !== undefined
        || input.sectionId !== undefined
        || isPrivate
        || input.createdBy !== undefined
        || input.brief !== undefined
        || input.main !== undefined
        || input.templateId !== undefined
        || input.firstRun !== undefined
        || input.readOnlyStart !== undefined

      const color = isValidColor(currentColor(effectiveColorInput)) ? currentColor(effectiveColorInput) : undefined
      const kickoffRequestId = enableFirstRun ? mintKickoffRequestId(botId, input.requestId ?? mintId('kickoff')) : undefined

      const nextBot = {
        id: botId,
        name: cleanName,
        ...(!isPrivate && input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(finalWorkDir !== undefined ? { workDir: finalWorkDir } : {}),
        sessionId,
        segments: [],
        tasks: [],
        ...(effectiveRole !== undefined ? { role: String(effectiveRole).trim().slice(0, BOT_ROLE_MAX) } : {}),
        ...(effectiveInstructions !== undefined ? { instructions: String(effectiveInstructions).trim() } : {}),
        ...(color ? { color } : {}),
        avatar,
        ...(modelRef ? { model: modelRef } : {}),
        ...(effortId ? { effort: effortId } : {}),
        ...(effectivePresetId ? { agentPreset: effectivePresetId } : {}),
        ...(permission ? { permission } : {}),
        ...(cleanedExtras && cleanedExtras.length > 0 ? { extraDirs: cleanedExtras } : {}),
        ...(cleanedSkillDirs && cleanedSkillDirs.length > 0 ? { skillDirs: cleanedSkillDirs } : {}),
        ...(resolvedEnvProfileId ? { envProfileId: resolvedEnvProfileId } : {}),
        ...(isPrivate ? { private: true } : {}),
        ...(input.createdBy !== undefined ? { createdBy: input.createdBy } : {}),
        ...(hasV2Metadata ? { createdAt: Date.now() } : {}),
        ...(template ? { templateId: template.id } : {}),
        ...(enableFirstRun ? {
          firstRun: true,
          firstRunKickoff: {
            status: 'pending',
            requestId: kickoffRequestId,
            updatedAt: Date.now(),
          },
        } : {}),
      }

      const pendingSelections = {}
      if (modelRef) {
        await runtimeConfig.applyBotModel(nextBot, {
          sessions: [sessionId],
          sessionModelSelections: pendingSelections,
        }).catch(err => warn('omnimux-bots: applyBotModel failed', err))
      }

      // Re-read state immediately before committing after all async awaits
      const state = getState()
      if (resolvedEnvProfileId && (!state.envProfiles || !Object.hasOwn(state.envProfiles, resolvedEnvProfileId))) {
        throw new BotError('not-found', `Unknown runtime env profile "${resolvedEnvProfileId}".`)
      }
      if (findBotByName(cleanName)) {
        throw new BotError('conflict', `A Bot named "${cleanName}" already exists.`)
      }
      const nextSections = structuredClone(state.sections ?? [])
      const workingState = { ...state, sections: nextSections }
      const resolvedSectionId = !isPrivate
        ? resolveSectionInput(workingState, { section: input.section, sectionId: input.sectionId })
        : undefined
      if (resolvedSectionId) nextBot.sectionId = resolvedSectionId

      const nextMainIds = [...(state.mainBotIds ?? [])]
      const hasNonPrivateMain = nextMainIds.some(id => state.bots[id] && state.bots[id].private !== true)
      if (!isPrivate && (!hasNonPrivateMain || input.main === true)) {
        if (!nextMainIds.includes(botId)) nextMainIds.push(botId)
      }

      const nextOperations = { ...(state.operations ?? {}) }
      if (operation?.key && operation?.fingerprint) {
        nextOperations[operation.key] = {
          action: 'createBot',
          fingerprint: operation.fingerprint,
          botId,
          logicalAddress: foregroundAddress(botId),
          sessionId,
          stage: 'complete',
        }
      }

      const nextState = {
        ...workingState,
        bots: { ...state.bots, [botId]: nextBot },
        mainBotIds: nextMainIds,
        operations: nextOperations,
        sessionModelSelections: { ...(state.sessionModelSelections ?? {}), ...pendingSelections },
      }
      const rejection = checkWorkspaceBinding()
      if (rejection) {
        const selection = pendingSelections[sessionId]
        if (selection && state.sessionModelSelections?.[sessionId] === selection) {
          delete state.sessionModelSelections[sessionId]
        }
        await rejection
      }
      await commitState(nextState, { sessionId })

      if (permission || isPrivate) {
        await runtimeConfig.applyPermission(nextBot, sessionId).catch(err => warn('omnimux-bots: applyPermission failed', err))
      }
      if (!isPrivate && cleanedExtras?.length) {
        const session = ctx.sessions?.get?.(sessionId) ?? ctx.agents?.get?.(sessionId)?.session
        extraFolders?.syncWritableRoots?.(session, cleanedExtras)
      }

      if (enableFirstRun) {
        const kickoffText = templateKickoffText({ template, botName: cleanName, brief: input.brief })
        return (await deliverFirstRunKickoff(botId, sessionId, kickoffRequestId, kickoffText)) ?? nextBot
      }

      if (typeof input.brief === 'string' && input.brief.trim() !== '') {
        const briefText = `Initial brief:\n\n${input.brief.trim()}\n\nIntroduce yourself briefly and begin helping with this brief.`
        await deliverMessage?.({
          sessionId,
          requestId: input.requestId ?? `brief:${botId}`,
          text: briefText,
        }).catch(err => warn('omnimux-bots: initial brief delivery failed', err))
      }

      return nextBot
    })
  }

  async function persistKickoffStatus(botId, kickoffRequestId, nextKickoff) {
    const state = getState()
    const current = state.bots?.[botId]
    if (!current || current.firstRunKickoff?.requestId !== kickoffRequestId) return current
    const updated = { ...current, firstRunKickoff: nextKickoff }
    await commitState({ ...state, bots: { ...state.bots, [botId]: updated } })
    notifyBotUpdate(updated, current)
    return updated
  }

  async function deliverFirstRunKickoff(botId, sessionId, kickoffRequestId, kickoffText) {
    try {
      await deliverMessage?.({
        sessionId,
        requestId: kickoffRequestId,
        text: kickoffText,
        source: { kind: SOURCE_KIND, role: 'kickoff', botId },
      })
      return (await persistKickoffStatus(botId, kickoffRequestId, {
        status: 'sent',
        requestId: kickoffRequestId,
        updatedAt: Date.now(),
      })) ?? getState().bots?.[botId]
    } catch (err) {
      if (err?.delivered === true) {
        return (await persistKickoffStatus(botId, kickoffRequestId, {
          status: 'sent',
          requestId: kickoffRequestId,
          updatedAt: Date.now(),
        })) ?? getState().bots?.[botId]
      }
      warn('omnimux-bots: first-run kickoff delivery failed', err)
      return (await persistKickoffStatus(botId, kickoffRequestId, {
        status: 'failed',
        error: sanitizeKickoffError(err),
        requestId: kickoffRequestId,
        updatedAt: Date.now(),
      })) ?? getState().bots?.[botId]
    }
  }

  async function retryKickoff(botId, { requestId } = {}) {
    const state = getState()
    const bot = findBot(state, botId)
    if (bot.firstRun !== true || bot.firstRunKickoff?.status !== 'failed') return bot
    const template = bot.templateId ? botTemplate(bot.templateId) : undefined
    const kickoffRequestId = mintKickoffRequestId(bot.id, requestId ?? mintId('retry'))
    const pendingBot = {
      ...bot,
      firstRunKickoff: {
        status: 'pending',
        requestId: kickoffRequestId,
        updatedAt: Date.now(),
      },
    }
    await commitState({ ...state, bots: { ...state.bots, [bot.id]: pendingBot } })
    notifyBotUpdate(pendingBot, bot)
    const kickoffText = templateKickoffText({ template, botName: bot.name })
    return (await deliverFirstRunKickoff(bot.id, bot.sessionId, kickoffRequestId, kickoffText)) ?? pendingBot
  }

  async function completeFirstRun(botId) {
    const state = getState()
    const bot = state.bots?.[botId]
    if (!bot || bot.firstRun !== true) return { changed: false, bot }
    const nextBot = { ...bot, firstRun: false }
    await commitState({ ...state, bots: { ...state.bots, [botId]: nextBot } })
    notifyBotUpdate(nextBot, bot)
    return { changed: true, bot: nextBot }
  }

  async function updateBot(input, { actor = 'user' } = {}) {
    const state = getState()
    const bot = findBot(state, input.botId)
    runtimeConfig.assertUserOnlyConfigPatch(input, actor)

    const isBotActor = actor !== undefined && actor !== 'user'
    if (isBotActor) {
      if (bot.id !== actor && !isMain(actor)) {
        throw new BotError('forbidden', 'Only a Main Bot can update another Bot.')
      }
      if (bot.private === true && bot.id !== actor) {
        throw new BotError('forbidden', 'Private Bots cannot be updated by other Bots.')
      }
      if ((input.section !== undefined || input.sectionId !== undefined) && !isMain(actor)) {
        throw new BotError('forbidden', 'Only the user or a Main Bot can move Bots between sections.')
      }
    }

    const nextPrivate = input.private === undefined ? bot.private === true : input.private === true
    if (nextPrivate && isMain(bot.id)) {
      throw new BotError('forbidden', 'A Main Bot cannot be made private; demote it first.')
    }
    if (nextPrivate && Object.values(state.rooms ?? {}).some(r => Array.isArray(r?.members) && r.members.includes(bot.id))) {
      throw new BotError('forbidden', 'A Bot in a group chat cannot be made private; remove it from all groups first.')
    }

    let candidateName
    if (input.name !== undefined) {
      candidateName = String(input.name).trim().slice(0, BOT_NAME_MAX)
      if (!candidateName) throw new BotError('invalid', 'Bot name cannot be empty.')
      const badName = nameProblem(candidateName)
      if (badName) throw new BotError('invalid', badName)
    }

    const performUpdate = async () => {
      const currentState = getState()
      const target = findBot(currentState, input.botId)

      let nextName = target.name
      if (candidateName !== undefined) {
        const clash = findBotByName(candidateName)
        if (clash && clash.id !== target.id) {
          throw new BotError('conflict', `A Bot named "${candidateName}" already exists.`)
        }
        nextName = candidateName
      }

      let modelRef
      if (input.model !== undefined) {
        modelRef = input.model === null || input.model === ''
          ? null
          : await runtimeConfig.resolveModel(input.model)
      }
      const prevModelRef = target.model ?? target.appliedModel
      const nextModelRef = input.model !== undefined ? modelRef : prevModelRef
      const nextIsLocal = isLocalRef(nextModelRef)
      const switchingEngine = input.model !== undefined && engineKeyOf(prevModelRef) !== engineKeyOf(nextModelRef)
      if (switchingEngine && isBotActor) {
        throw new BotError('forbidden', 'Only the user can switch a Bot between built-in models and local CLI engines.')
      }

      const presetId = !nextIsLocal && input.agentPreset !== undefined
        ? await runtimeConfig.checkAgentPreset(input.agentPreset)
        : undefined
      const permission = input.permission !== undefined
        ? runtimeConfig.validatePermissionPreset(input.permission, { actor, isPrivate: nextPrivate })
        : undefined
      const effortRef = modelRef === undefined ? (target.model ?? target.appliedModel) : modelRef
      if (input.effort !== undefined && input.effort !== null && input.effort !== '' && !effortRef) {
        throw new BotError('invalid', 'Pick a model before choosing a thinking level.')
      }
      let effortId
      if (input.effort !== undefined) {
        effortId = input.effort === null || input.effort === ''
          ? null
          : await runtimeConfig.resolveEffort(effortRef, input.effort)
      } else if (modelRef && target.effort) {
        try {
          effortId = await runtimeConfig.resolveEffort(modelRef, target.effort)
        } catch (err) {
          if (err?.code === 'invalid') effortId = null
          else throw err
        }
      }

      const effectiveWorkDir = input.workDir !== undefined ? input.workDir : target.workDir
      const effectiveExtraDirs = nextIsLocal
        ? undefined
        : (input.extraDirs !== undefined ? input.extraDirs : target.extraDirs)
      const { cleanedWorkDir, cleanedExtras, cleanedSkillDirs } = await validateCandidateDirs({
        workDir: effectiveWorkDir,
        extraDirs: effectiveExtraDirs,
        skillDirs: input.skillDirs,
        isPrivate: nextPrivate,
        excludeBotId: target.id,
      })
      const wsDir = !effectiveWorkDir && target.workspaceId ? resolveWorkspacePath(target.workspaceId) : undefined
      const effectivePrivateDir = cleanedWorkDir
        ?? (nextPrivate && wsDir
          ? await cleanWorkDir(wsDir, { teamDir: getTeamDir?.(), dataRoots: getDataRoots?.(), requireExists: false })
          : undefined)
      if (nextPrivate && !effectivePrivateDir) {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder separate from the team workspace.')
      }
      const resolvedWorkDir = nextPrivate ? effectivePrivateDir : cleanedWorkDir
      if (privacy?.checkPrivacyChange) {
        await privacy.checkPrivacyChange(target, {
          nextPrivate,
          workDir: resolvedWorkDir,
          extraDirs: cleanedExtras,
          excludeBotId: target.id,
        })
      }
      if (!nextPrivate && wsDir) {
        await checkDirectoryOverlap({
          dir: wsDir,
          isPrivate: false,
          teamDir: getTeamDir?.(),
          bots: getState().bots,
          rooms: getState().rooms,
          privateArchives: getState().privateArchives,
          excludeBotId: target.id,
          resolveWorkspacePath,
        })
      }

      if (nextPrivate && target.private !== true) {
        const hasActiveTask = (target.tasks ?? []).some(t => t.status !== 'done' && t.status !== 'failed' && t.status !== 'stopped')
        const jobsSvc = ctx.get?.('jobs')
        const hasRunningJobs = sid => Boolean(sid && typeof jobsSvc?.list === 'function' && (jobsSvc.list(sid) ?? []).length > 0)
        const taskSessionIds = (target.tasks ?? []).flatMap(t => [t?.sessionId, ...(t?.segments ?? []).map(s => s?.sessionId)]).filter(Boolean)
        const hasRunningAgent = [target.sessionId, ...taskSessionIds].some(sid =>
          ctx.agents?.get?.(sid)?.status === 'running' || hasRunningJobs(sid),
        )
        const coordSids = typeof getCoordSessionIds === 'function' ? (getCoordSessionIds(target.id) ?? []) : []
        const hasActiveCoordWork = coordSids.some(sid => sid && sid !== target.sessionId)
        if (hasActiveTask || hasRunningAgent || hasActiveCoordWork) {
          await stopBot(target.id, { reason: 'Stopped when Bot became private.', actorId: 'user' })
        }
      }

      const partsSvc = getParts?.()
      const hadLiveFgAgent = Boolean(switchingEngine && ctx.agents?.get?.(target.sessionId))

      let rotatedSessionId
      let rotatedForEngine = false
      if (nextPrivate && target.private !== true) {
        rotatedSessionId = mintId('session-bot')
        rotatedForEngine = switchingEngine
        await provisionSession(ctx, {
          getState,
          privateBotId: target.private === true ? target.id : undefined,
          sessionId: rotatedSessionId,
          cwd: resolvedWorkDir,
          title: nextName,
          agentPreset: nextIsLocal ? undefined : (presetId ?? target.agentPreset),
        })
      } else if (switchingEngine) {
        rotatedSessionId = mintId('session-bot')
        rotatedForEngine = true
        await provisionSession(ctx, {
          getState,
          privateBotId: target.private === true ? target.id : undefined,
          sessionId: rotatedSessionId,
          ...(nextPrivate ? {} : { workspaceId: target.workspaceId }),
          cwd: resolvedWorkDir ?? wsDir ?? getTeamDir?.(),
          title: nextName,
          ...(nextIsLocal ? {} : { agentPreset: presetId ?? target.agentPreset }),
        })
      }

      let modelResult
      if (input.model !== undefined || input.effort !== undefined) {
        const modelTarget = { ...target }
        if (input.model !== undefined) {
          if (modelRef === null) {
            delete modelTarget.model
            delete modelTarget.appliedModel
            delete modelTarget.appliedEffort
            if (input.effort === undefined) delete modelTarget.effort
          } else {
            modelTarget.model = modelRef
          }
        }
        if (effortId !== undefined) {
          if (effortId === null) delete modelTarget.effort
          else modelTarget.effort = effortId
        }
        const roomSessions = Object.values(currentState.rooms ?? {})
          .map(r => r?.sessions?.[target.id])
          .filter(Boolean)
        const targetModelSessions = switchingEngine
          ? [...new Set([...roomSessions, ...(rotatedSessionId ? [rotatedSessionId] : [])])]
          : [...new Set([...ownChatSessions(target), ...roomSessions, ...(rotatedSessionId ? [rotatedSessionId] : [])])]
        if (targetModelSessions.length > 0) {
          modelResult = await runtimeConfig.applyBotModel(modelTarget, {
            sessions: targetModelSessions,
          }).catch((err) => {
            warn('omnimux-bots: applyBotModel failed', err)
            return undefined
          })
        }
      } else if (rotatedSessionId && (target.model || target.appliedModel)) {
        modelResult = await runtimeConfig.applyBotModel({
          ...target,
          model: target.model ?? target.appliedModel,
        }, {
          sessions: [rotatedSessionId],
        }).catch((err) => {
          warn('omnimux-bots: applyBotModel on private session rotation failed', err)
          return undefined
        })
      }

      // Re-read state immediately before committing after all async awaits
      const latestState = getState()
      const latestTarget = findBot(latestState, input.botId)
      if (candidateName !== undefined) {
        const clash = findBotByName(candidateName)
        if (clash && clash.id !== latestTarget.id) {
          throw new BotError('conflict', `A Bot named "${candidateName}" already exists.`)
        }
      }

      const updatedBot = { ...latestTarget, name: candidateName !== undefined ? candidateName : latestTarget.name }
      if (rotatedSessionId && (rotatedForEngine || latestTarget.private !== true)) {
        updatedBot.segments = [
          ...(latestTarget.segments ?? []),
          {
            sessionId: latestTarget.sessionId,
            endedAt: Date.now(),
            ...(rotatedForEngine ? { fallback: 'engine' } : {}),
          },
        ]
        updatedBot.sessionId = rotatedSessionId
      }
      if (input.role !== undefined) updatedBot.role = String(input.role).trim().slice(0, BOT_ROLE_MAX)
      if (input.instructions !== undefined) updatedBot.instructions = String(input.instructions).trim()
      if (input.color !== undefined) {
        if (input.color === null || input.color === '') delete updatedBot.color
        else if (isValidColor(currentColor(input.color))) updatedBot.color = currentColor(input.color)
        else throw new BotError('invalid', `Unknown Bot color "${input.color}".`)
      }
      if (input.avatar !== undefined) {
        if (input.avatar === null) delete updatedBot.avatar
        else updatedBot.avatar = cleanAvatarInput(input.avatar)
      }
      if (input.model !== undefined) {
        if (modelRef === null) {
          delete updatedBot.model
          delete updatedBot.appliedModel
          delete updatedBot.appliedEffort
          if (input.effort === undefined) delete updatedBot.effort
        } else {
          updatedBot.model = modelRef
        }
      }
      if (effortId !== undefined) {
        if (effortId === null) delete updatedBot.effort
        else updatedBot.effort = effortId
      }
      if (modelResult?.cleared) {
        delete updatedBot.appliedModel
        delete updatedBot.appliedEffort
      } else if (modelResult?.appliedModel) {
        updatedBot.appliedModel = modelResult.appliedModel
        if (modelResult.appliedEffort) updatedBot.appliedEffort = modelResult.appliedEffort
        else delete updatedBot.appliedEffort
      }
      if (nextIsLocal) {
        delete updatedBot.agentPreset
        delete updatedBot.extraDirs
      } else {
        if (presetId !== undefined) {
          if (presetId === null) delete updatedBot.agentPreset
          else updatedBot.agentPreset = presetId
        }
      }
      if (permission !== undefined) {
        if (permission === null) delete updatedBot.permission
        else updatedBot.permission = permission
      } else if (nextPrivate && runtimeConfig.isNeverApprovalPreset?.(updatedBot.permission)) {
        delete updatedBot.permission
      }
      if (input.private !== undefined) {
        if (nextPrivate) {
          updatedBot.private = true
          delete updatedBot.workspaceId
        } else {
          delete updatedBot.private
        }
      } else if (nextPrivate) {
        delete updatedBot.workspaceId
      }
      if (input.workDir !== undefined) {
        if (resolvedWorkDir === undefined) delete updatedBot.workDir
        else updatedBot.workDir = resolvedWorkDir
      } else if (nextPrivate && resolvedWorkDir !== undefined) {
        updatedBot.workDir = resolvedWorkDir
      }
      if (!nextIsLocal && input.extraDirs !== undefined) {
        if (!cleanedExtras || cleanedExtras.length === 0) delete updatedBot.extraDirs
        else updatedBot.extraDirs = cleanedExtras
      }
      if (input.skillDirs !== undefined) {
        if (!cleanedSkillDirs || cleanedSkillDirs.length === 0) delete updatedBot.skillDirs
        else updatedBot.skillDirs = cleanedSkillDirs
      }

      const nextSections = structuredClone(latestState.sections ?? [])
      const nextSelections = { ...(latestState.sessionModelSelections ?? {}) }
      if (modelResult?.clearedSessionIds) {
        for (const sid of modelResult.clearedSessionIds) delete nextSelections[sid]
      }
      if (modelResult?.selections) {
        Object.assign(nextSelections, modelResult.selections)
      }
      const workingState = { ...latestState, sections: nextSections, sessionModelSelections: nextSelections }
      if (input.envProfileId !== undefined) {
        const nextEnvId = resolveEnvProfileInput(latestState, input.envProfileId)
        if (nextEnvId === null || nextEnvId === undefined) delete updatedBot.envProfileId
        else updatedBot.envProfileId = nextEnvId
      }
      if (input.section !== undefined || input.sectionId !== undefined) {
        const secId = resolveSectionInput(workingState, { section: input.section, sectionId: input.sectionId })
        if (secId === null || secId === undefined) delete updatedBot.sectionId
        else updatedBot.sectionId = secId
      }
      if (typeof input.pinned === 'boolean') updatedBot.pinned = input.pinned
      if (typeof input.hidden === 'boolean') {
        if (input.hidden && isMain(latestTarget.id)) throw new BotError('conflict', 'A Main Bot cannot be hidden.')
        updatedBot.hidden = input.hidden
      }

      await commitState({
        ...workingState,
        bots: { ...workingState.bots, [latestTarget.id]: updatedBot },
      }, rotatedSessionId ? { sessionId: rotatedSessionId } : undefined)

      if (rotatedForEngine && rotatedSessionId) {
        await localAgents?.forgetSession?.(latestTarget.sessionId)?.catch?.(() => {})
        for (const r of Object.values(workingState.rooms ?? {})) {
          const rSid = r?.sessions?.[latestTarget.id]
          if (rSid) await localAgents?.forgetSession?.(rSid)?.catch?.(() => {})
        }
        if (hadLiveFgAgent && partsSvc?.finishEngineSwitchHandoff) {
          await partsSvc.finishEngineSwitchHandoff({
            oldSessionId: latestTarget.sessionId,
            newSessionId: rotatedSessionId,
            bot: updatedBot,
            engineLabel: engineLabelFor(nextModelRef),
          }).catch(err => warn('omnimux-bots: engine switch handoff failed', err))
        } else {
          await ctx.workspaceRegistry?.archiveSession?.(latestTarget.sessionId, { stopActivity: true })
            .catch(err => warn('omnimux-bots: archiveSession failed on engine rotation', err))
        }
      } else if (nextIsLocal && updatedBot.workDir !== latestTarget.workDir) {
        await localAgents?.forgetSession?.(latestTarget.sessionId)?.catch?.(() => {})
        for (const r of Object.values(workingState.rooms ?? {})) {
          const rSid = r?.sessions?.[latestTarget.id]
          if (rSid) await localAgents?.forgetSession?.(rSid)?.catch?.(() => {})
        }
      }

      if (nextIsLocal) {
        const latestAfterSwitch = getState().bots?.[latestTarget.id] ?? updatedBot
        for (const sid of [
          latestAfterSwitch.sessionId,
          ...ownChatSessions(latestAfterSwitch),
          ...(latestAfterSwitch.tasks ?? []).map(t => t?.sessionId).filter(Boolean),
        ]) {
          extraFolders?.clearWritableRoots?.(sid)
        }
      }

      if (updatedBot.name !== latestTarget.name) {
        await ctx.sessionController?.rename?.({ sessionId: updatedBot.sessionId, title: updatedBot.name })
          .catch(err => warn('omnimux-bots: session rename failed', err))
      }
      if (permission !== undefined || input.private !== undefined || nextPrivate) {
        const snapshotClearSessions = new Set([
          updatedBot.sessionId,
          ...ownChatSessions(updatedBot),
          ...(updatedBot.segments ?? []).map(s => s?.sessionId).filter(Boolean),
          ...(updatedBot.tasks ?? []).flatMap(t => [t?.sessionId, ...(t?.segments ?? []).map(s => s?.sessionId)]).filter(Boolean),
          ...Object.values(workingState.rooms ?? {}).map(r => r?.sessions?.[updatedBot.id]).filter(Boolean),
        ])
        for (const sid of snapshotClearSessions) {
          privacy?.clearScopedPolicySnapshot?.(sid)
        }
        await runtimeConfig.applyPermission(updatedBot, updatedBot.sessionId).catch(err => warn('omnimux-bots: applyPermission failed', err))
        if (nextPrivate) {
          await privacy?.enforceNonNeverPolicy?.(updatedBot.sessionId).catch(err => warn('omnimux-bots: enforceNonNeverPolicy failed', err))
        }
        for (const r of Object.values(workingState.rooms ?? {})) {
          const rSid = r?.sessions?.[updatedBot.id]
          if (rSid && r.permission === undefined) {
            await runtimeConfig.applyPermission(updatedBot, rSid, r).catch(err => warn('omnimux-bots: applyPermission on room failed', err))
          }
        }
      }
      if (nextPrivate && latestTarget.private !== true) {
        const taskSessions = (updatedBot.tasks ?? [])
          .flatMap(t => [t?.sessionId, ...(t?.segments ?? []).map(s => s?.sessionId)])
          .filter(Boolean)
        const sessionsToClear = new Set([
          latestTarget.sessionId,
          ...ownChatSessions(updatedBot),
          ...(updatedBot.segments ?? []).map(s => s?.sessionId).filter(Boolean),
          ...taskSessions,
        ])
        for (const sid of sessionsToClear) {
          extraFolders?.clearWritableRoots?.(sid)
        }
        if (rotatedSessionId) {
          await ctx.workspaceRegistry?.archiveSession?.(latestTarget.sessionId, { stopActivity: true })
            .catch(err => warn('omnimux-bots: archiveSession failed on private rotation', err))
        }
        for (const sid of taskSessions) {
          await ctx.workspaceRegistry?.archiveSession?.(sid, { stopActivity: true })
            .catch(err => warn('omnimux-bots: archiveSession failed on private task stop', err))
        }
        await onPrivateEnabled?.(updatedBot.id, updatedBot)?.catch?.(err => warn('omnimux-bots: private journal migration failed', err))
      } else if (input.extraDirs !== undefined) {
        const session = ctx.sessions?.get?.(updatedBot.sessionId) ?? ctx.agents?.get?.(updatedBot.sessionId)?.session
        extraFolders?.syncWritableRoots?.(session, updatedBot.extraDirs ?? [])
        for (const r of Object.values(workingState.rooms ?? {})) {
          const rSid = r?.sessions?.[updatedBot.id]
          if (rSid) {
            const rSess = ctx.sessions?.get?.(rSid) ?? ctx.agents?.get?.(rSid)?.session
            const dirs = extraFolders?.extraDirsOfSession?.(rSid) ?? []
            extraFolders?.syncWritableRoots?.(rSess, dirs)
          }
        }
      }
      notifyBotUpdate(updatedBot, latestTarget)
      return updatedBot
    }

    if (candidateName !== undefined && normalizeName(candidateName) !== normalizeName(bot.name)) {
      return holdName(candidateName, performUpdate)
    }
    return performUpdate()
  }

  async function setMain(botId, enabled, { primary = false, replace } = {}) {
    const state = getState()
    const bot = findBot(state, botId)
    if (enabled && bot.private === true) {
      throw new BotError('forbidden', `${bot.name} is private, so it cannot be a Main Bot.`)
    }
    const currentMains = [...(state.mainBotIds ?? [])]
    const others = currentMains.filter(id => id !== botId)
    let nextMains
    if (!enabled) {
      if (!currentMains.includes(botId)) return currentMains
      if (others.length === 0) {
        throw new BotError('conflict', 'The team needs at least one Main Bot.')
      }
      nextMains = others
    } else if (replace !== undefined && replace !== botId) {
      const idx = others.indexOf(replace)
      if (idx === -1) throw new BotError('invalid', 'Only an existing Main Bot can be replaced.')
      nextMains = others.with(idx, botId)
    } else if (primary) {
      nextMains = [botId, ...others]
    } else {
      nextMains = currentMains.includes(botId) ? currentMains : [...others, botId]
    }

    const bots = { ...state.bots }
    if (enabled && bots[botId]?.hidden) {
      bots[botId] = { ...bots[botId] }
      delete bots[botId].hidden
    }
    await commitState({ ...state, bots, mainBotIds: nextMains })
    return nextMains
  }

  async function stopBot(botId, { taskId, reason, actorId } = {}) {
    const bot = resolveBotRef(botId)
    if (actorId !== undefined && actorId !== 'user') {
      if (!isMain(actorId)) throw new BotError('forbidden', 'Only a Main Bot can stop other Bots.')
      if (bot.id === actorId) throw new BotError('invalid', 'You cannot stop yourself.')
      if (bot.private === true) throw new BotError('forbidden', 'Private Bots cannot be stopped by other Bots.')
    }

    const cleanReason = String(reason ?? '').trim() || 'Stopped by request.'
    if (taskId) {
      const task = (bot.tasks ?? []).find(t => t.id === taskId)
      if (!task) throw new BotError('not-found', `Task "${taskId}" not found for ${bot.name}.`)
      const result = await stopTask(bot.id, task.id, cleanReason, { actorId })
      return { botId: bot.id, name: bot.name, stoppedSessionIds: result.stopped ? [result.sessionId] : [], reason: cleanReason }
    }
    const foregroundSessionId = bot.sessionId
    const stoppedSessionIds = []
    const failures = []
    try {
      let agent = ctx.agents?.get?.(foregroundSessionId)
      if (!agent && typeof ctx.sessionController?.resolveAgent === 'function') {
        const res = await ctx.sessionController.resolveAgent(foregroundSessionId).catch(() => undefined)
        agent = res?.agent
      }
      if (typeof agent?.cancel === 'function') {
        agent.cancel({ kind: 'hook', reason: 'omnimux-bots/stopped' })
        await agent.whenIdle?.().catch(() => {})
      } else if (typeof ctx.sessionController?.cancel === 'function') {
        await ctx.sessionController.cancel({ sessionId: foregroundSessionId })
      }
      stoppedSessionIds.push(foregroundSessionId)
    } catch (cause) {
      failures.push(cause)
    }

    // The caller holds the shared state lock. Each task must reload and commit
    // under that lock even if a sibling's stop did not fully persist.
    for (const task of findBot(getState(), bot.id).tasks.filter(isActiveTask)) {
      try {
        const result = await stopTask(bot.id, task.id, cleanReason, { actorId, wholeBot: true })
        if (result.stopped) stoppedSessionIds.push(result.sessionId)
      } catch (cause) {
        failures.push(cause)
      }
    }

    const latestBot = findBot(getState(), bot.id)
    try {
      await onBotStopped?.(latestBot.id, { reason: cleanReason, actorId, foregroundSessionId, bot: latestBot })
    } catch (cause) {
      failures.push(cause)
    }
    if (failures.length === 1) throw failures[0]
    if (failures.length > 1) throw new AggregateError(failures, 'The Bot stop did not complete.')

    return {
      botId: latestBot.id,
      name: latestBot.name,
      stoppedSessionIds,
      reason: cleanReason,
    }
  }

  async function deleteBot(botId) {
    const state = getState()
    const bot = findBot(state, botId)
    const otherNonPrivate = Object.values(state.bots ?? {}).filter(entry => entry.id !== botId && entry.private !== true)
    if (isMain(botId) && otherNonPrivate.length > 0) {
      throw new BotError('conflict', 'Demote Main Bot before deleting while other non-private Bots exist.')
    }

    await stopBot(botId, { reason: `${bot.name} was deleted.` }).catch(() => {})

    const currentState = getState()
    const latestBot = findBot(currentState, botId)
    const roomSessionIds = []
    const nextRooms = structuredClone(currentState.rooms ?? {})
    const touchedRoomIds = []
    for (const [roomId, room] of Object.entries(nextRooms)) {
      if (!room || typeof room !== 'object') continue
      const isMember = Array.isArray(room.members) && room.members.includes(botId)
      const hasSession = Boolean(room.sessions?.[botId]) || Boolean(room.segments?.[botId]?.length)
      const isAdmin = room.admin === botId
      if (!isMember && !hasSession && !isAdmin) continue
      touchedRoomIds.push(roomId)
      if (room.sessions?.[botId]) {
        roomSessionIds.push(room.sessions[botId])
        delete room.sessions[botId]
      }
      for (const seg of room.segments?.[botId] ?? []) {
        if (seg?.sessionId) roomSessionIds.push(seg.sessionId)
      }
      if (room.segments) delete room.segments[botId]
      if (room.seen) delete room.seen[botId]
      if (Array.isArray(room.members)) {
        room.members = room.members.filter(id => id !== botId)
        if (!room.named && room.members.length > 0) {
          const names = room.members.map(id => (id === botId ? undefined : currentState.bots?.[id]?.name)).filter(Boolean)
          if (names.length > 0) room.name = names.slice(0, 3).join(', ')
        }
      }
      if (room.admin === botId) {
        room.admin = null
      }
      if (room.tasks && typeof room.tasks === 'object') {
        const at = Date.now()
        for (const task of Object.values(room.tasks)) {
          if (task && task.botId === botId && ['active', 'review', 'blocked'].includes(task.status)) {
            task.status = 'cancelled'
            delete task.blocked
            task.reason = `${latestBot.name} was deleted`
            task.updatedAt = at
          }
        }
      }
    }

    const coordSessionIds = typeof getCoordSessionIds === 'function'
      ? (getCoordSessionIds(botId) ?? [])
      : []

    const sessionIds = [...new Set([
      ...ownChatSessions(latestBot),
      ...(latestBot.segments ?? []).map(s => s.sessionId),
      ...((latestBot.tasks ?? []).flatMap(t => [t.sessionId, ...(t.segments ?? []).map(s => s.sessionId)])),
      ...retiredTaskSessionIds(latestBot),
      ...roomSessionIds,
      ...coordSessionIds,
    ].filter(Boolean))]

    const nextBots = { ...currentState.bots }
    delete nextBots[botId]

    const nextMains = (currentState.mainBotIds ?? []).filter(id => id !== botId)
    const nextOperations = {}
    for (const [opKey, op] of Object.entries(currentState.operations ?? {})) {
      if (op?.botId !== botId) nextOperations[opKey] = op
    }
    const nextSelections = { ...(currentState.sessionModelSelections ?? {}) }
    for (const sid of sessionIds) {
      delete nextSelections[sid]
      extraFolders?.clearWritableRoots?.(sid)
    }

    const nextArchives = [...(currentState.privateArchives ?? [])]
    if (latestBot.private === true) {
      let canonicalWorkDir = latestBot.workDir
      if (canonicalWorkDir) {
        try {
          canonicalWorkDir = await realBeyond(canonicalWorkDir)
        } catch (err) {
          warn('omnimux-bots: failed to canonicalize deleted private Bot workDir', err)
        }
      }
      const filtered = nextArchives.filter(entry => entry.id !== botId)
      filtered.push({
        id: latestBot.id,
        name: latestBot.name,
        ...(canonicalWorkDir ? { workDir: canonicalWorkDir } : {}),
        ...(latestBot.extraDirs?.length ? { extraDirs: [...latestBot.extraDirs] } : {}),
        sessionIds,
        archiving: true,
        archivedAt: Date.now(),
      })
      nextArchives.splice(0, nextArchives.length, ...filtered)
    }

    await commitState({
      ...currentState,
      bots: nextBots,
      rooms: nextRooms,
      mainBotIds: nextMains,
      operations: nextOperations,
      sessionModelSelections: nextSelections,
      privateArchives: nextArchives,
    })

    onBotDeleted?.(botId, { bot: latestBot, sessionIds, touchedRoomIds })

    for (const sid of sessionIds) {
      await ctx.workspaceRegistry?.archiveSession?.(sid, { stopActivity: true }).catch(() => {})
    }
    return { deletedBotId: botId, archivedSessionIds: sessionIds, touchedRoomIds }
  }

  async function saveSection({ id, name, collapsed, color, items, add, remove } = {}) {
    if (color !== undefined && color !== null && color !== '' && !SECTION_COLORS.includes(color)) {
      throw new BotError('invalid', `Unknown section color "${color}".`)
    }
    const state = getState()
    const sections = structuredClone(state.sections ?? [])
    const bots = structuredClone(state.bots ?? {})
    const rooms = structuredClone(state.rooms ?? {})

    let sec
    if (id !== undefined && id !== null && id !== '') {
      sec = sections.find(entry => entry.id === id)
      if (!sec) throw new BotError('not-found', `Unknown section "${id}".`)
      if (name !== undefined) sec.name = cleanSectionName(name, sec.id)
      if (typeof collapsed === 'boolean') {
        if (collapsed) sec.collapsed = true
        else delete sec.collapsed
      }
      if (color !== undefined) {
        if (color === null || color === '') delete sec.color
        else sec.color = color
      }
    } else {
      const clean = name !== undefined && String(name).trim() !== '' ? cleanSectionName(name) : `Section ${sections.length + 1}`
      sec = {
        id: `sec-${randomUUID().slice(0, 8)}`,
        name: clean,
        order: sections.length,
        ...(collapsed === true ? { collapsed: true } : {}),
        ...(SECTION_COLORS.includes(color) ? { color } : {}),
      }
      sections.push(sec)
    }

    const entryOf = entryId => bots[entryId] ?? rooms[entryId]
    if (Array.isArray(items)) {
      const keep = new Set(items)
      for (const entry of [...Object.values(bots), ...Object.values(rooms)]) {
        if (entry.sectionId === sec.id && !keep.has(entry.id)) delete entry.sectionId
      }
      for (const itemId of keep) {
        const entry = entryOf(itemId)
        if (entry) entry.sectionId = sec.id
      }
    }
    for (const itemId of add ?? []) {
      const entry = entryOf(itemId)
      if (entry) entry.sectionId = sec.id
    }
    for (const itemId of remove ?? []) {
      const entry = entryOf(itemId)
      if (entry && entry.sectionId === sec.id) delete entry.sectionId
    }

    await commitState({ ...state, sections, bots, rooms })
    return sec
  }

  function sectionEntryCounts(state = getState()) {
    const counts = new Map()
    const primaryMainId = Array.isArray(state.mainBotIds) ? state.mainBotIds[0] : undefined
    const add = (entry) => {
      if (!entry || entry.sectionId === undefined || (primaryMainId && entry.id === primaryMainId)) return
      counts.set(entry.sectionId, (counts.get(entry.sectionId) ?? 0) + 1)
    }
    for (const entry of Object.values(state.bots ?? {})) add(entry)
    for (const entry of Object.values(state.rooms ?? {})) add(entry)
    return counts
  }

  async function deleteSection(id) {
    const state = getState()
    const sections = state.sections ?? []
    if (!sections.some(sec => sec.id === id)) throw new BotError('not-found', `Unknown section "${id}".`)
    const nextSections = sections.filter(sec => sec.id !== id).map((sec, idx) => ({ ...sec, order: idx }))
    const nextBots = structuredClone(state.bots ?? {})
    const nextRooms = structuredClone(state.rooms ?? {})
    for (const entry of [...Object.values(nextBots), ...Object.values(nextRooms)]) {
      if (entry.sectionId === id) delete entry.sectionId
    }
    await commitState({ ...state, sections: nextSections, bots: nextBots, rooms: nextRooms })
    return { deletedSectionId: id }
  }

  async function deleteEmptySection(id, options = {}) {
    const assertAuthorized = () => {
      if (Object.hasOwn(options, 'actorId') && !isMain(options.actorId)) {
        const error = new Error('Only a Main Bot can delete sidebar sections.')
        error.code = 'SECTION_FORBIDDEN'
        throw error
      }
    }
    const checkPreconditions = () => {
      assertAuthorized()
      const currentState = getState()
      const found = (currentState.sections ?? []).find(sec => sec.id === id)
      if (found === undefined) {
        const error = new Error('Unknown section id. Call omnimux_bot_list again for the current sidebar sections.')
        error.code = 'SECTION_UNKNOWN'
        throw error
      }
      const count = sectionEntryCounts(currentState).get(id) ?? 0
      if (count !== 0) {
        const error = new Error('Section is not empty')
        error.code = 'SECTION_NOT_EMPTY'
        error.count = count
        throw error
      }
      return { currentState, found }
    }

    const { currentState, found } = checkPreconditions()
    const nextSections = (currentState.sections ?? [])
      .filter(sec => sec.id !== id)
      .map((sec, idx) => ({ ...sec, order: idx }))
    await commitState({ ...currentState, sections: nextSections })
    return { id, name: found.name }
  }

  async function reorderSections(ids) {
    if (!Array.isArray(ids)) throw new BotError('invalid', 'Section order must be an array of ids.')
    const state = getState()
    const byId = new Map((state.sections ?? []).map(sec => [sec.id, { ...sec }]))
    const next = []
    for (const secId of ids) {
      const sec = byId.get(secId)
      if (sec) {
        next.push(sec)
        byId.delete(secId)
      }
    }
    for (const sec of byId.values()) next.push(sec)
    const ordered = next.map((sec, idx) => ({ ...sec, order: idx }))
    await commitState({ ...state, sections: ordered })
    return ordered
  }

  async function setFlags(botId, { pinned, hidden, sectionId } = {}) {
    const state = getState()
    const bot = findBot(state, botId)
    const nextBot = { ...bot }
    if (typeof pinned === 'boolean') nextBot.pinned = pinned
    if (typeof hidden === 'boolean') {
      if (hidden && isMain(botId)) throw new BotError('conflict', 'A Main Bot cannot be hidden.')
      nextBot.hidden = hidden
    }
    if (sectionId !== undefined) {
      if (sectionId === null || sectionId === '') delete nextBot.sectionId
      else if ((state.sections ?? []).some(sec => sec.id === sectionId)) nextBot.sectionId = sectionId
      else throw new BotError('not-found', `Unknown section "${sectionId}".`)
    }
    await commitState({ ...state, bots: { ...state.bots, [botId]: nextBot } })
    notifyBotUpdate(nextBot, bot)
    return nextBot
  }

  return Object.freeze({
    isMain,
    findBotByName,
    resolveBotRef,
    resolveSectionInput,
    holdName,
    assertNotPrivateClone,
    createBot,
    retryKickoff,
    completeFirstRun,
    updateBot,
    deleteBot,
    setMain,
    stopBot,
    saveSection,
    deleteSection,
    deleteEmptySection,
    sectionEntryCounts,
    reorderSections,
    setFlags,
    onBotUpdate,
  })
}
