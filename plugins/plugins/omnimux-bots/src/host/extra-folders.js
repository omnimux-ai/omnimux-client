import { resolve } from 'node:path'
import { MAX_EXTRA_DIRS } from '../protocol.js'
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

  function extraDirsOfSession(sessionId) {
    const owner = ownerOf?.(sessionId)
    if (!owner?.bot || owner.blocked || owner.bot.private === true) return []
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
    const owner = ownerOf?.(key)
    if (owner?.bot?.private === true) return []
    if (isLocalSession?.(key, owner?.bot) === true) return []
    const session = typeof sessionOrId === 'string'
      ? (ctx.sessions?.get?.(sessionOrId) ?? ctx.agents?.get?.(sessionOrId)?.session)
      : sessionOrId
    const policy = ctx.get?.('sandboxPolicy')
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
    const canonicalPath = await realBeyond(path)
    if (teamDir) {
      const canonicalTeam = await realBeyond(teamDir)
      if (within(canonicalPath, canonicalTeam)) return
    }
    const policy = ctx.get?.('sandboxPolicy')
    const agent = exec?.agent
    if (policy && agent?.session !== undefined) {
      const resolved = policy.resolve?.({ session: agent.session })
      if (resolved?.mode === 'danger-full-access') {
        const presets = ctx.get?.('permissionPresets')
        const current = typeof presets?.current === 'function' ? presets.current(agent.session) : undefined
        if (!presets || current === 'danger-full-access') return
      }
    }
    const approval = ctx.get?.('approval')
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
    if (outcome === 'allowed-once') return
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
    const owner = ownerOf?.(sessionId)
    if (!owner?.bot || owner.bot.private === true) return false
    const extras = extraDirsOfSession(sessionId)
    if (extras.length === 0) return false
    const policy = ctx.get?.('sandboxPolicy')?.resolve?.({ session: call.session })
    if (policy?.mode !== 'workspace-write') return false
    const base = policy.workspaceRoot ?? call.session?.header?.cwd ?? owner.bot.workDir ?? getTeamDir?.()
    if (!base) return false

    const dirs = [policy.workspaceRoot ?? call.session?.header?.cwd, ...extras].filter(Boolean)
    const roots = (await Promise.all(dirs.map(async dir => (await isFolder(dir) ? realBeyond(dir) : undefined)))).filter(Boolean)
    if (roots.length === 0) return false

    const fsSvc = ctx.get?.('fs')
    const state = getState?.()
    const dataRoots = getDataRoots?.()
    for (const target of call.targets) {
      let resolvedPath
      if (typeof fsSvc?.resolve === 'function' && typeof fsSvc.processPath === 'function' && typeof fsSvc.processPathFromHostPath === 'function') {
        try {
          resolvedPath = fsSvc.processPath(await fsSvc.resolve(target, { cwd: base }))
          if (fsSvc.processPathFromHostPath(resolvedPath) !== resolvedPath) return false
        } catch {
          return false
        }
      } else {
        try {
          resolvedPath = await realBeyond(resolve(base, target))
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
          resolveWorkspacePath: id => ctx.workspaceRegistry?.get?.(id)?.path,
        })
      } catch {
        return false
      }
    }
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
