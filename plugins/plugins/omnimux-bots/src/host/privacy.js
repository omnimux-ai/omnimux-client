import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { serviceOf } from './delivery.js'
import { checkDirectoryOverlap, realBeyond, within } from './folders.js'
import { BotError, indexSessions } from './state.js'
import { hasDirectHostModuleAccess } from './privacy-shell-expand.js'
import { createPrivacyPathScope } from './privacy-path-scope.js'
import { createPrivacyTextOwner } from './privacy-text-owner.js'

export {
  assertSafeShellInputText,
  expandBraceAlternations,
  expandBraceAlternationsWithMeta,
  expandParamString,
  extractAttachedOptionPathTails,
  extractCommandSubstitutionScripts,
  findInteractiveHistexpandReason,
  hasDirectHostModuleAccess,
  normalizeCodeExpressions,
  parseSequenceBody,
} from './privacy-shell-expand.js'

export {
  applySegmentAssignmentsToVars,
  expandShellTilde,
  isAssignPartUnquotedTilde,
  isFormUnquotedTilde,
  splitPosixCellsWithIfs,
} from './privacy-shell-vars.js'

export {
  extractCdActionFromSegment,
  extractCdTargetFromSegment,
  extractSubshellScriptsFromSegment,
  getSegmentAttachedArgShortFlags,
  getSegmentAttachedPathArgSpecs,
  isCdCommandName,
} from './privacy-shell-gate.js'

export { parseShellSegments } from './privacy-shell-parser.js'

export { safeAccessibleDir } from './privacy-path-scope.js'

function sessionRefOf(execOrAgent) {
  const agent = execOrAgent?.agent ?? execOrAgent
  return agent?.id ?? agent?.session?.id
}

function safeResolvePreset(presets, name, warn) {
  if (!name || typeof presets?.resolve !== 'function') return undefined
  try {
    return presets.resolve(name)
  } catch (err) {
    warn?.(`omnimux-bots: could not resolve permission preset "${name}"`, err)
    return undefined
  }
}

async function checkPrivateSessionDirectories(ctx, state, botId, workDir) {
  const sessions = serviceOf(ctx, 'sessions')
  const ids = [...indexSessions(state)].flatMap(([id, owner]) =>
    !owner.blocked && (owner.bot?.id === undefined || owner.bot.id !== botId)
      && owner.bot?.private !== true && (owner.bot || owner.room)
      ? [id] : [])
  if (ids.length === 0) return

  const unverified = cause => new BotError('unavailable', 'Could not verify the working folders of current Bot sessions.', { cause })
  const headers = new Map(ids.map(id => [id, sessions?.get(id)?.header]))
  const missing = ids.filter(id => headers.get(id) === undefined)
  if (missing.length > 0) {
    // The exact-ID filter reads persisted headers without loading the Agent or its events.
    const query = serviceOf(ctx, 'sessionQuery')
    if (typeof query?.filterSessions !== 'function') throw unverified()
    const records = await query.filterSessions([{ kind: 'id', values: missing }]).catch(cause => { throw unverified(cause) })
    const remaining = new Set(missing)
    for (const { header } of records) {
      if (!remaining.delete(header?.id)) throw unverified()
      headers.set(header.id, header)
    }
    if (remaining.size > 0) throw unverified()
  }

  const candidate = await realBeyond(workDir)
  for (const [id, header] of headers) {
    const cwd = header?.cwd
    if (header?.id !== id || header.origin === 'subagent' || typeof cwd !== 'string' || !isAbsolute(cwd) || cwd.includes('\0')) {
      throw unverified()
    }
    const canonical = await realpath(cwd).catch(cause => { throw unverified(cause) })
    if (within(candidate, canonical) || within(canonical, candidate)) {
      throw new BotError('conflict', 'The private folder overlaps a working folder of a current Bot session.')
    }
  }
}

export function createPrivacyService(ctx, {
  getState,
  updateState,
  ownerOf,
  isMain,
  getTeamDir,
  getDataRoots,
  resolveWorkspacePath,
  getCoordDb,
  getWorkForSession,
  warn = (msg, err) => ctx.logger?.warn?.(msg, err),
} = {}) {
  let crossBoundaryGuard = null
  let closed = false
  const approvedOutboundExecs = new WeakSet()
  const scopedPolicySnapshots = new Map()

  const approvalSvc = () => ctx.get?.('approval')
  const presetsSvc = () => ctx.get?.('permissionPresets')
  const sandboxSvc = () => ctx.get?.('sandboxPolicy')
  const dshHomeSvc = () => ctx.get?.('dshHome')

  const {
    rootsList,
    isPrivate,
    protectedBots,
    hasOtherProtectedBots,
    regionsOf,
    sessionsOf,
    ownerOfPath,
    symlinkMapInBase,
    symlinksInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    privateClash,
  } = createPrivacyPathScope({
    getState,
    getDataRoots,
    dshHomeSvc,
    getCoordDb,
    warn,
  })

  const { ownerInText } = createPrivacyTextOwner({
    rootsList,
    protectedBots,
    hasOtherProtectedBots,
    regionsOf,
    sessionsOf,
    ownerOfPath,
    symlinkMapInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    warn,
  })

  async function resolveLiveSession(sessionId) {
    const liveAgent = ctx.agents?.get?.(sessionId)
    if (liveAgent?.session) return { agent: liveAgent, session: liveAgent.session }
    const directSession = ctx.sessions?.get?.(sessionId)
    if (directSession) return { agent: liveAgent, session: directSession }
    if (typeof ctx.sessionController?.resolveAgent === 'function') {
      try {
        const res = await ctx.sessionController.resolveAgent(sessionId)
        const agent = res?.agent ?? res
        if (agent?.session) return { agent, session: agent.session }
      } catch (err) {
        warn('omnimux-bots: failed to resolve agent session in privacy guard', err)
      }
    }
    return { agent: liveAgent, session: undefined }
  }

  async function callerOf(exec) {
    let curAgent = exec?.agent
    const initialSid = sessionRefOf(exec)
    let sid = initialSid
    if (!sid) return undefined
    const seen = new Set()

    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const owner = ownerOf?.(sid)
      if (owner?.bot && !owner.blocked) {
        const work = typeof getWorkForSession === 'function'
          ? (getWorkForSession(initialSid, owner) ?? (initialSid !== sid ? getWorkForSession(sid, owner) : undefined))
          : undefined
        return {
          bot: owner.bot,
          botId: owner.bot.id,
          owner,
          sessionId: sid,
          ...(work ? { work } : {}),
          privacyScoped: Boolean(owner.bot?.private === true || work?.privacyScoped === true),
        }
      }
      let session = curAgent?.session
      if (!session || (session.id !== undefined && session.id !== sid)) {
        const resolved = await resolveLiveSession(sid)
        session = resolved.session
      }
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
      curAgent = ctx.agents?.get?.(parentId)
    }
    return undefined
  }

  async function callerBotIdOf(exec) {
    return (await callerOf(exec))?.botId
  }

  async function ownerOfSession(sessionId, { selfBotId } = {}) {
    if (typeof sessionId !== 'string' || !sessionId) return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    let sid = sessionId
    const seen = new Set()
    while (sid && !seen.has(sid)) {
      seen.add(sid)
      const directOwner = ownerOf?.(sid)
      const directBotId = directOwner?.bot?.id ?? directOwner?.privateArchive?.id
      if (directBotId && directBotId !== selfBotId) {
        const matched = list.find(entry => entry.id === directBotId)
        if (matched) return matched
      }
      for (const entry of list) {
        if (selfBotId && entry.id === selfBotId) continue
        if (sessionsOf(entry).includes(sid)) return entry
      }
      const { session } = await resolveLiveSession(sid)
      const parentId = session?.header?.parentSession
      if (typeof parentId !== 'string' || !parentId || seen.has(parentId)) break
      sid = parentId
    }
    return undefined
  }

  async function resolveTargetAgent(agentOrSessionId) {
    if (agentOrSessionId && typeof agentOrSessionId === 'object' && agentOrSessionId.session) {
      return agentOrSessionId
    }
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return undefined
    const resolved = await resolveLiveSession(sid)
    return resolved.agent ?? (resolved.session ? { id: sid, session: resolved.session, inject() {} } : undefined)
  }

  async function enforceNonNeverPolicy(agentOrSessionId, resolvedCaller) {
    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (!caller?.bot || (caller.bot.private !== true && caller.privacyScoped !== true)) return false

    const sid = agent.session.id
    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()

    const override = typeof approval?.overrideOf === 'function' ? approval.overrideOf(agent.session) : undefined
    const cfgPolicy = approval?.config?.policy
    const effective = typeof approval?.effectivePolicy === 'function'
      ? approval.effectivePolicy(agent.session)
      : (override ?? cfgPolicy)
    const currentPreset = typeof presets?.current === 'function' ? presets.current(agent.session) : undefined
    const presetSpec = currentPreset ? safeResolvePreset(presets, currentPreset, warn) : undefined
    const isNever = effective === 'never'
      || override === 'never'
      || (override === undefined && cfgPolicy === 'never')
      || presetSpec?.approval === 'never'
      || currentPreset === 'danger-full-access'

    const currentSandbox = typeof sandbox?.modeOf === 'function'
      ? sandbox.modeOf(agent.session)
      : sandbox?.resolve?.({ session: agent.session })?.mode
    const isDangerSandbox = currentPreset === 'danger-full-access' || currentSandbox === 'danger-full-access'

    if (caller.bot.private === true) {
      if (sid) scopedPolicySnapshots.delete(sid)
    } else if (sid && !scopedPolicySnapshots.has(sid) && (isNever || isDangerSandbox)) {
      scopedPolicySnapshots.set(sid, {
        botId: caller.bot.id,
        preset: currentPreset,
        sandboxMode: currentSandbox,
        approvalPolicy: effective ?? override ?? cfgPolicy ?? 'never',
        usedPresetFallback: isDangerSandbox && typeof sandbox?.setMode !== 'function',
      })
    }

    if (!isNever && !isDangerSandbox) return false

    let changed = false
    if (isDangerSandbox) {
      if (typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, 'workspace-write')
        changed = true
      } else if (typeof presets?.set === 'function' && Array.isArray(presets.names) && presets.names.includes('workspace-write')) {
        presets.set(agent.session, 'workspace-write')
        changed = true
      }
    }
    if (isNever && typeof approval?.setPolicy === 'function') {
      approval.setPolicy(agent, 'ask')
      changed = true
    }
    return changed
  }

  async function restoreNonPrivatePolicy(agentOrSessionId, resolvedCaller) {
    const sid = typeof agentOrSessionId === 'string' ? agentOrSessionId : sessionRefOf(agentOrSessionId)
    if (!sid) return false
    const snap = scopedPolicySnapshots.get(sid)
    if (!snap) return false

    const agent = await resolveTargetAgent(agentOrSessionId)
    if (!agent?.session) return false
    const caller = resolvedCaller ?? await callerOf({ agent })
    if (caller?.bot?.private === true || caller?.privacyScoped === true) return false

    scopedPolicySnapshots.delete(sid)
    if (!caller?.bot || caller.bot.id !== snap.botId) return false

    const approval = approvalSvc()
    const presets = presetsSvc()
    const sandbox = sandboxSvc()
    let restored = false

    if (snap.usedPresetFallback && snap.preset && snap.preset !== 'custom' && typeof presets?.set === 'function') {
      presets.set(agent.session, snap.preset)
      restored = true
    } else {
      if (snap.sandboxMode && typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, snap.sandboxMode)
        restored = true
      }
      if (snap.approvalPolicy && typeof approval?.setPolicy === 'function') {
        approval.setPolicy(agent, snap.approvalPolicy)
        restored = true
      }
    }
    return restored
  }

  function clearScopedPolicySnapshot(sessionId) {
    if (typeof sessionId === 'string' && sessionId) {
      scopedPolicySnapshots.delete(sessionId)
    }
  }

  async function onWorkSettled(settled) {
    if (closed) return false
    const sid = settled?.work?.sessionId ?? (settled?.workId ? getCoordDb?.()?.getWork?.(settled.workId)?.sessionId : undefined)
    if (!sid || !scopedPolicySnapshots.has(sid)) return false
    return restoreNonPrivatePolicy(sid)
  }

  async function checkPrivacyChange(botOrCandidate, { nextPrivate, workDir, extraDirs, excludeBotId } = {}) {
    const state = getState?.() ?? {}
    const botId = excludeBotId ?? botOrCandidate?.id
    const targetPrivate = nextPrivate === undefined ? botOrCandidate?.private === true : nextPrivate === true
    const candidateExtras = extraDirs !== undefined ? extraDirs : (botOrCandidate?.extraDirs ?? [])
    const teamDir = getTeamDir?.()

    if (targetPrivate) {
      if (botId && isMain?.(botId)) {
        throw new BotError('forbidden', 'A Main Bot cannot be made private; demote it first.')
      }
      if (botId && Object.values(state.rooms ?? {}).some(room => Array.isArray(room?.members) && room.members.includes(botId))) {
        throw new BotError('forbidden', 'A Bot in a group chat cannot be made private; remove it from all groups first.')
      }
      if (Array.isArray(candidateExtras) && candidateExtras.length > 0) {
        throw new BotError('forbidden', 'Private Bots cannot have extra folders.')
      }
      if (typeof workDir !== 'string' || workDir.trim() === '') {
        throw new BotError('forbidden', 'Private Bots require a dedicated working folder separate from the team workspace.')
      }
      await checkDirectoryOverlap({
        dir: workDir,
        isPrivate: true,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
      if (botOrCandidate?.private !== true || botOrCandidate.workDir !== workDir) {
        await checkPrivateSessionDirectories(ctx, state, botId, workDir)
      }
      return
    }

    const dirs = [workDir, ...(Array.isArray(candidateExtras) ? candidateExtras : [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    for (const dir of dirs) {
      await checkDirectoryOverlap({
        dir,
        isPrivate: false,
        teamDir,
        bots: state.bots ?? {},
        rooms: state.rooms ?? {},
        privateArchives: state.privateArchives ?? [],
        excludeBotId: botId,
        resolveWorkspacePath,
      })
    }
  }

  function checkNoPrivate(botIds = []) {
    const state = getState?.() ?? {}
    for (const id of botIds ?? []) {
      const bot = state.bots?.[id]
      if (bot?.private === true) {
        throw new BotError('forbidden', `Private Bot "${bot.name}" cannot join a group chat.`)
      }
    }
  }

  function assertNotPrivateClone(bot) {
    if (bot?.private === true) {
      throw new BotError('forbidden', `Private Bot "${bot.name}" cannot be cloned or copied.`)
    }
  }

  function archivesView() {
    const list = getState?.()?.privateArchives
    if (!Array.isArray(list)) return []
    return list.filter(Boolean).map(entry => ({
      id: entry.id,
      name: entry.name,
      ...(entry.workDir ? { workDir: entry.workDir } : {}),
      ...(entry.archivedAt !== undefined ? { archivedAt: entry.archivedAt } : {}),
      ...(entry.archiving ? { archiving: true } : {}),
    }))
  }

  async function releaseArchive(archiveId, { confirmed = false, mutator } = {}) {
    if (confirmed !== true) {
      throw new BotError('forbidden', 'Releasing a protected private archive requires explicit confirmation.')
    }
    const cleanId = String(archiveId ?? '').trim()
    if (!cleanId) throw new BotError('invalid', 'Archive id is required.')
    const applyUpdate = typeof mutator === 'function' ? mutator : updateState
    if (typeof applyUpdate !== 'function') {
      throw new BotError('unavailable', 'Archive release is unavailable without state mutator.')
    }
    return applyUpdate((draft) => {
      const archives = Array.isArray(draft.privateArchives) ? draft.privateArchives : []
      const idx = archives.findIndex(entry => entry?.id === cleanId)
      if (idx === -1) {
        throw new BotError('not-found', `Private archive "${cleanId}" not found.`)
      }
      const [removed] = archives.splice(idx, 1)
      draft.privateArchives = archives
      return {
        releasedId: cleanId,
        archive: {
          id: removed.id,
          name: removed.name,
          ...(removed.workDir ? { workDir: removed.workDir } : {}),
        },
      }
    })
  }

  function markOutboundApproved(exec) {
    if (exec && (typeof exec === 'object' || typeof exec === 'function')) {
      approvedOutboundExecs.add(exec)
    }
  }

  function isOutboundApproved(exec) {
    return Boolean(exec && approvedOutboundExecs.has(exec))
  }

  function setCrossBoundaryGuard(fn) {
    crossBoundaryGuard = typeof fn === 'function' ? fn : null
  }

  const offAgentCreated = typeof ctx.on === 'function'
    ? ctx.on('agent/created', ({ agent }) => {
      if (!agent?.session) return
      void enforceNonNeverPolicy(agent).catch(err => warn('omnimux-bots: failed to enforce privacy policy on agent/created', err))
    })
    : () => {}

  const offPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent }, next) => {
      if (!closed && agent?.session) {
        const caller = await callerOf({ agent })
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(agent, caller)
        } else if (scopedPolicySnapshots.has(agent.session.id)) {
          await restoreNonPrivatePolicy(agent, caller)
        }
      }
      return next()
    })
    : () => {}

  const offPreExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/pre-execute', async (exec, next) => {
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
      }
      return next()
    }, { prepend: true })
    : () => {}

  const offToolsExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/execute', async (exec, next) => {
      let guardResult
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true || caller?.privacyScoped === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
        } else if (exec?.agent?.session && scopedPolicySnapshots.has(exec.agent.session.id)) {
          await restoreNonPrivatePolicy(exec.agent, caller)
        }
        if (crossBoundaryGuard) {
          guardResult = await crossBoundaryGuard(exec, caller)
        }
      }
      const result = await next()
      if (!closed && typeof guardResult?.after === 'function') {
        return guardResult.after(result)
      }
      return result
    }, { prepend: true })
    : () => {}

  return Object.freeze({
    isPrivate,
    protectedBots,
    hasOtherProtectedBots,
    regionsOf,
    sessionsOf,
    callerOf,
    callerBotIdOf,
    ownerOfPath,
    ownerOfSession,
    ownerInText,
    symlinksInBase,
    symlinkNamesInBase,
    collectNestedSymlinks,
    hasDirectHostModuleAccess,
    privateClash,
    enforceNonNeverPolicy,
    restoreNonPrivatePolicy,
    clearScopedPolicySnapshot,
    onWorkSettled,
    checkPrivacyChange,
    checkNoPrivate,
    assertNotPrivateClone,
    archivesView,
    releaseArchive,
    markOutboundApproved,
    isOutboundApproved,
    setCrossBoundaryGuard,
    close() {
      closed = true
      crossBoundaryGuard = null
      scopedPolicySnapshots.clear()
      offToolsExecute()
      offPreExecute()
      offPreStep()
      offAgentCreated()
    },
  })
}
