import { resolve } from 'node:path'
import { MAX_EXTRA_DIRS } from '../protocol.js'
import { serviceOf } from './delivery.js'
import {
  checkDirectoryOverlap,
  isFolder,
  isGuardedDataDir,
  realBeyond,
  within,
} from './folders.js'
import { BotError } from './state.js'

export const ESCALATION = 'escalate sandbox to danger-full-access:'
const PATH_ARGS = Object.freeze({ write: 'file_path', edit: 'file_path' })

export function extractPatchTargets(input) {
  if (typeof input !== 'string' || !input.trim()) return []
  const targets = []
  for (const line of input.split(/\r?\n/)) {
    const match = /^\*\*\*\s+(?:Update File|Add File|Delete File|Move to):\s*(.+?)\s*$/.exec(line)
    if (match?.[1]) targets.push(match[1])
  }
  return targets
}

export function fileTargetsOf(name, args) {
  if (Object.hasOwn(PATH_ARGS, name)) {
    const target = args?.[PATH_ARGS[name]]
    return typeof target === 'string' && target.trim() !== '' ? [target] : []
  }
  if (name === 'apply_patch') {
    return extractPatchTargets(args?.input)
  }
  return []
}

export function installExtraFolders(ctx, { getState, ownerOf, getTeamDir, getDataRoots, isLocalSession } = {}) {
  const escalating = new Map()
  const rootDisposers = new Map()
  const callKey = (sessionId, callId) => `${sessionId}\n${callId}`

  function sessionKeyOf(sessionOrId) {
    if (!sessionOrId) return undefined
    if (typeof sessionOrId === 'string') return sessionOrId
    return sessionOrId.id ?? sessionOrId.header?.id ?? sessionOrId
  }

  function isSwitchingSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const switching = getState?.()?.switching
    return Boolean(switching && typeof switching === 'object' && Object.hasOwn(switching, sessionId))
  }

  function liveOwnerOf(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    if (isSwitchingSession(sessionId)) return undefined
    const owner = ownerOf?.(sessionId)
    if (!owner?.bot || owner.blocked || owner.archived || owner.switching) return undefined
    return owner
  }

  function sameOwner(a, b) {
    return a !== undefined
      && b !== undefined
      && a.bot?.id === b.bot?.id
      && a.room?.id === b.room?.id
      && a.task?.id === b.task?.id
  }

  function engineOfBot(bot) {
    if (typeof bot?.appliedModel === 'string' && bot.appliedModel !== '') return bot.appliedModel
    if (typeof bot?.model === 'string' && bot.model !== '') return bot.model
    return typeof bot?.engine === 'string' && bot.engine !== '' ? bot.engine : undefined
  }

  function grantContextOf(session, botId) {
    const sid = sessionKeyOf(session)
    const stateBot = botId ? getState?.()?.bots?.[botId] : undefined
    const owner = sid ? ownerOf?.(sid) : undefined
    const bot = stateBot ?? (owner?.bot?.id === botId ? owner.bot : undefined)
    if (!bot || bot.private === true) return undefined
    if (isLocalSession?.(sid, bot) === true) return undefined
    const policy = serviceOf(ctx, 'sandboxPolicy')?.resolve?.({ session })
    if (policy?.mode !== 'workspace-write') return undefined
    const cwd = session?.header?.cwd
    const base = policy.workspaceRoot ?? cwd ?? bot.workDir ?? getTeamDir?.()
    if (!base) return undefined
    return {
      mode: policy.mode,
      workspaceRoot: policy.workspaceRoot ?? cwd,
      cwd,
      base,
      engine: engineOfBot(bot),
    }
  }

  function sameGrantContext(expected, session, botId) {
    if (expected === undefined) return true
    const latest = grantContextOf(session, botId)
    return latest !== undefined
      && latest.mode === expected.mode
      && latest.workspaceRoot === expected.workspaceRoot
      && latest.cwd === expected.cwd
      && latest.base === expected.base
      && latest.engine === expected.engine
  }

  function isSessionActiveForGrant({ sessionId, botId, roomId, taskId } = {}) {
    if (sessionId === undefined) return true
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (isSwitchingSession(sessionId)) return false
    const owner = ownerOf?.(sessionId)
    if (!owner?.bot || owner.blocked || owner.archived || owner.switching) return false
    if (owner.bot.private === true) return false
    if (botId !== undefined && owner.bot.id !== botId) return false
    if (taskId !== undefined) {
      if (owner.task?.id !== taskId) return false
      if (roomId !== undefined && (owner.room?.id ?? owner.task?.roomId) !== roomId) return false
      return true
    }
    if (roomId !== undefined) {
      if (!owner.groupMember || owner.room?.id !== roomId) return false
      const room = getState?.()?.rooms?.[roomId] ?? owner.room
      if (room?.sessions && owner.bot.id && room.sessions[owner.bot.id] !== undefined && room.sessions[owner.bot.id] !== sessionId) {
        return false
      }
      return true
    }
    if (owner.groupMember || owner.task) return false
    if (owner.bot.sessionId !== undefined && owner.bot.sessionId !== sessionId) return false
    return true
  }

  function extraDirsOfSession(sessionId) {
    const owner = liveOwnerOf(sessionId)
    if (!owner?.bot || owner.bot.private === true) return []
    if (isLocalSession?.(sessionId, owner.bot) === true) return []
    const room = owner.room
    const botDirs = room?.workDir !== undefined ? [] : (owner.bot.extraDirs ?? [])
    return [...new Set([...botDirs, ...(room?.extraDirs ?? [])])]
      .slice(0, MAX_EXTRA_DIRS)
  }

  function clearWritableRoots(sessionOrId) {
    const key = sessionKeyOf(sessionOrId)
    if (!key) return
    const prev = rootDisposers.get(key)
    if (!prev) return
    rootDisposers.delete(key)
    for (const dispose of prev.reverse()) {
      try { dispose?.() } catch (err) { ctx.logger?.warn?.('omnimux-bots: failed to dispose writable root', err) }
    }
  }

  function syncWritableRoots(sessionOrId, dirs) {
    const key = sessionKeyOf(sessionOrId)
    if (!key) return []
    clearWritableRoots(key)
    const owner = liveOwnerOf(key)
    if (!owner || owner.bot.private === true) return []
    if (isLocalSession?.(key, owner.bot) === true) return []
    const session = typeof sessionOrId === 'string'
      ? (serviceOf(ctx, 'sessions')?.get?.(sessionOrId) ?? serviceOf(ctx, 'agents')?.get?.(sessionOrId)?.session)
      : sessionOrId
    const policy = serviceOf(ctx, 'sandboxPolicy')
    if (!session || typeof session !== 'object' || typeof policy?.registerWritableRoot !== 'function') return []
    const disposers = []
    for (const dir of dirs ?? []) {
      if (typeof dir === 'string' && dir) {
        const dispose = policy.registerWritableRoot(session, dir)
        if (typeof dispose === 'function') disposers.push(dispose)
      }
    }
    if (disposers.length > 0) {
      rootDisposers.set(key, disposers)
    }
    return disposers
  }

  async function approveFolder(exec, { path, who }) {
    const teamDir = getTeamDir?.()
    if (!path) return
    const agent = exec?.agent
    const sessionId = sessionKeyOf(agent?.session ?? agent?.id)
    const initialOwner = sessionId !== undefined ? ownerOf?.(sessionId) : undefined
    if (sessionId !== undefined && typeof ownerOf === 'function'
      && (!initialOwner?.bot || initialOwner.blocked || initialOwner.archived || initialOwner.switching || isSwitchingSession(sessionId))) {
      throw new BotError('forbidden', 'Folder approval is unavailable for an inactive or switching Bot session.')
    }
    const canonicalPath = await realBeyond(path)
    const canonicalTeam = teamDir ? await realBeyond(teamDir) : undefined
    const midOwner = sessionId !== undefined ? ownerOf?.(sessionId) : undefined
    if (sessionId !== undefined && typeof ownerOf === 'function'
      && (!sameOwner(initialOwner, midOwner) || midOwner?.blocked || midOwner?.archived || midOwner?.switching || isSwitchingSession(sessionId))) {
      throw new BotError('forbidden', 'Bot session ownership changed during folder approval.')
    }
    if (canonicalTeam && within(canonicalPath, canonicalTeam)) return
    const policy = serviceOf(ctx, 'sandboxPolicy')
    if (midOwner?.bot?.private !== true && policy && agent?.session !== undefined) {
      const resolved = policy.resolve?.({ session: agent.session })
      if (resolved?.mode === 'danger-full-access') {
        const presets = serviceOf(ctx, 'permissionPresets')
        const current = typeof presets?.current === 'function' ? presets.current(agent.session) : undefined
        const configured = midOwner?.room?.permission ?? midOwner?.bot?.permission
        if ((!presets || current === 'danger-full-access')
          && (configured === undefined || configured === 'danger-full-access')) {
          if (exec?.signal?.aborted) throw new BotError('forbidden', 'Folder approval was cancelled.')
          return
        }
      }
    }
    const approval = serviceOf(ctx, 'approval')
    if (!approval || typeof approval.request !== 'function' || !agent?.session) {
      throw new BotError('forbidden', `Working in ${canonicalPath} requires user approval, which is unavailable here.`)
    }
    const outcome = await approval.request({
      agent,
      toolName: exec.name,
      ...(exec.callId !== undefined ? { callId: exec.callId } : {}),
      reason: `Allow ${who?.en ?? 'this Bot'} to work in ${canonicalPath}?`,
      displayReason: {
        en: `Allow ${who?.en ?? 'this Bot'} to work in ${canonicalPath}?`,
        zh: `允许${who?.zh ?? '该 Bot '}在 ${canonicalPath} 中工作吗？`,
      },
      ...(exec.signal ? { signal: exec.signal } : {}),
    })
    if (outcome === 'allowed-once') {
      const postOwner = sessionId !== undefined ? ownerOf?.(sessionId) : undefined
      if (sessionId !== undefined && typeof ownerOf === 'function'
        && (!sameOwner(initialOwner, postOwner)
          || postOwner?.bot?.private === true
          || postOwner?.bot?.private !== initialOwner?.bot?.private
          || isLocalSession?.(sessionId, postOwner?.bot) !== isLocalSession?.(sessionId, initialOwner?.bot)
          || postOwner?.bot?.model !== initialOwner?.bot?.model
          || postOwner?.blocked
          || postOwner?.archived
          || postOwner?.switching
          || isSwitchingSession(sessionId))) {
        throw new BotError('forbidden', 'Bot session ownership changed during folder approval.')
      }
      if (await realBeyond(path) !== canonicalPath) {
        throw new BotError('forbidden', 'Target folder changed during approval.')
      }
      return
    }
    if (outcome === 'cancelled') throw new BotError('forbidden', 'Folder approval was cancelled.')
    throw new BotError('forbidden', `Working in ${canonicalPath} was not approved.`)
  }

  async function approveExtraDirs(exec, { paths = [], before = [], who }) {
    for (const dir of paths) {
      if (!before.includes(dir)) {
        await approveFolder(exec, { path: dir, who })
      }
    }
  }

  async function covered(call, sessionId) {
    const owner = liveOwnerOf(sessionId)
    if (!owner?.bot || owner.bot.private === true || isLocalSession?.(sessionId, owner.bot) === true) return false
    const extras = extraDirsOfSession(sessionId)
    if (extras.length === 0) return false
    const grantContext = grantContextOf(call.session, owner.bot.id)
    if (grantContext === undefined) return false
    const extrasSnapshot = JSON.stringify(extras)

    const dirs = [grantContext.workspaceRoot, ...extras].filter(Boolean)
    const roots = (await Promise.all(dirs.map(async dir => (await isFolder(dir) ? realBeyond(dir) : undefined)))).filter(Boolean)
    if (roots.length === 0) return false

    const fsSvc = serviceOf(ctx, 'fs')
    const workspaceRegistry = serviceOf(ctx, 'workspaceRegistry')
    const state = getState?.()
    const dataRoots = getDataRoots?.()
    for (const target of call.targets) {
      let resolvedPath
      if (typeof fsSvc?.resolve === 'function' && typeof fsSvc.processPath === 'function' && typeof fsSvc.processPathFromHostPath === 'function') {
        try {
          resolvedPath = fsSvc.processPath(await fsSvc.resolve(target, { cwd: grantContext.base }))
          if (fsSvc.processPathFromHostPath(resolvedPath) !== resolvedPath) return false
        } catch {
          return false
        }
      } else {
        try {
          resolvedPath = await realBeyond(resolve(grantContext.base, target))
        } catch {
          return false
        }
      }
      if (!roots.some(root => within(resolvedPath, root))) return false
      if (await isGuardedDataDir(resolvedPath, { dataRoots, teamDir: getTeamDir?.() })) return false
      try {
        await checkDirectoryOverlap({
          dir: resolvedPath,
          isPrivate: false,
          bots: state?.bots ?? {},
          privateArchives: state?.privateArchives ?? [],
          excludeBotId: owner.bot.id,
          resolveWorkspacePath: id => workspaceRegistry?.get?.(id)?.path,
        })
      } catch {
        return false
      }
    }

    // Re-check after async disk I/O: segment may have rotated/switched, folders or engine
    // changed, or sandbox mode left `workspace-write` while resolving paths.
    const latest = liveOwnerOf(sessionId)
    if (!sameOwner(owner, latest) || latest.bot.private === true || isLocalSession?.(sessionId, latest.bot) === true) {
      return false
    }
    if (!isSessionActiveForGrant({
      sessionId,
      botId: owner.bot.id,
      roomId: owner.room?.id ?? owner.task?.roomId,
      taskId: owner.task?.id,
    })) {
      return false
    }
    if (!sameGrantContext(grantContext, call.session, owner.bot.id)) return false
    if (JSON.stringify(extraDirsOfSession(sessionId)) !== extrasSnapshot) return false
    return true
  }

  const offToolsExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/execute', async (exec, next) => {
      const sessionId = exec?.agent?.session?.id ?? exec?.agent?.id
      if (exec?.arguments?.sandbox_permissions === undefined || exec?.callId === undefined || sessionId === undefined) {
        return next()
      }
      const targets = fileTargetsOf(exec.name, exec.arguments)
      if (targets.length === 0) return next()
      const key = callKey(sessionId, exec.callId)
      escalating.set(key, { targets, session: exec.agent.session })
      try {
        return await next()
      } finally {
        escalating.delete(key)
      }
    })
    : () => {}

  const offApprovalRequest = typeof ctx.on === 'function'
    ? ctx.on('approval/request', async (request, next) => {
      const sessionId = request?.agent?.session?.id ?? request?.agent?.id
      const call = request?.callId === undefined || sessionId === undefined
        ? undefined
        : escalating.get(callKey(sessionId, request.callId))
      if (call === undefined || !String(request.reason ?? '').startsWith(ESCALATION)) {
        return next()
      }
      if (liveOwnerOf(sessionId) === undefined) return next()
      return (await covered(call, sessionId)) ? 'allowed-once' : next()
    }, { prepend: true })
    : () => {}

  const offAgentDisposed = typeof ctx.on === 'function'
    ? ctx.on('agent/disposed', ({ agent }) => {
      clearWritableRoots(agent?.session ?? agent?.id)
    })
    : () => {}

  return {
    extraDirsOfSession,
    syncWritableRoots,
    clearWritableRoots,
    registerWritableRoots: syncWritableRoots,
    approveFolder,
    approveExtraDirs,
    grantContextOf,
    sameGrantContext,
    isSessionActiveForGrant,
    close() {
      offAgentDisposed()
      offApprovalRequest()
      offToolsExecute()
      for (const key of [...rootDisposers.keys()]) {
        clearWritableRoots(key)
      }
      escalating.clear()
    },
  }
}
