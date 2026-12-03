import { homedir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { ownChatSessions, retiredTaskSessionIds } from '../vendor/threads.js'
import { checkDirectoryOverlap, dshHomeOf, expandHome, realBeyond, within } from './folders.js'
import { sanitizeFolderId } from './memory-store.js'
import { BotError } from './state.js'

const foldPath = p => (process.platform === 'linux' ? String(p ?? '') : String(p ?? '').toLowerCase())
const HOST_MODULE_RE = /(?:['"`])(?:node:)?(?:fs(?:\/promises)?|child_process|sqlite)(?:['"`])|(?:['"`])better-sqlite3(?:['"`])|\bprocess\s*(?:\.\s*(?:binding|dlopen|getBuiltinModule)|\[\s*['"`](?:binding|dlopen|getBuiltinModule)['"`]\s*\])/i
const DRIVE_PATH_RE = /^([a-zA-Z]):[\\/](.*)$/
const MSYS_DRIVE_RE = /^\/([a-zA-Z])\/(.*)$/
const PROTECTED_BASENAMES = new Set([
  'coordination.sqlite', 'coordination.sqlite-wal', 'coordination.sqlite-shm',
  'chat-index.sqlite', 'chat-index.sqlite-wal', 'chat-index.sqlite-shm',
  'usage.sqlite', 'usage.sqlite-wal', 'usage.sqlite-shm',
  'host.lock', 'journal.jsonl', 'pending.json', 'mcp.json', 'telemetry.json',
])

export function hasDirectHostModuleAccess(code) {
  if (typeof code !== 'string' || code === '') return false
  if (HOST_MODULE_RE.test(code)) return true
  const collapsed = code.replace(/(['"`])\s*\+\s*\1/g, '')
  return collapsed !== code && HOST_MODULE_RE.test(collapsed)
}

function normalizeSlashAndDrive(token) {
  const raw = String(token ?? '').trim().replace(/^file:\/\//i, '')
  if (!raw) return []
  const out = new Set([raw])
  const fwd = raw.replace(/\\/g, '/')
  out.add(fwd)
  const drive = DRIVE_PATH_RE.exec(fwd)
  if (drive) {
    out.add(`/${drive[1].toLowerCase()}/${drive[2]}`)
  } else {
    const msys = MSYS_DRIVE_RE.exec(fwd)
    if (msys) out.add(`${msys[1].toUpperCase()}:/${msys[2]}`)
  }
  return [...out]
}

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

  const approvalSvc = () => ctx.get?.('approval')
  const presetsSvc = () => ctx.get?.('permissionPresets')
  const sandboxSvc = () => ctx.get?.('sandboxPolicy')
  const dshHomeSvc = () => ctx.get?.('dshHome')

  function rootsList() {
    const provided = typeof getDataRoots === 'function' ? getDataRoots() : undefined
    if (Array.isArray(provided) && provided.length > 0) return provided.filter(Boolean)
    return [dshHomeSvc() ?? dshHomeOf(process.env.DSH_HOME)]
  }

  function isPrivate(botId) {
    if (!botId) return false
    return getState?.()?.bots?.[botId]?.private === true
  }

  function protectedBots() {
    const state = getState?.() ?? {}
    const active = Object.values(state.bots ?? {}).filter(b => b?.private === true)
    const archived = Array.isArray(state.privateArchives) ? state.privateArchives.filter(Boolean) : []
    return [...active, ...archived]
  }

  function hasOtherProtectedBots(self) {
    return protectedBots().some(entry => entry && (!self || entry.id !== self))
  }

  function sharedProtectedSpecs(self) {
    const allProtected = protectedBots()
    if (allProtected.length === 0) return undefined
    const otherProtected = allProtected.filter(entry => !self || entry.id !== self)
    if (otherProtected.length === 0 && !isPrivate(self)) return undefined
    const state = getState?.() ?? {}
    const archiveActive = (Array.isArray(state.privateArchives) && state.privateArchives.length > 0)
      || allProtected.some(entry => entry?.archiving === true)
    const owner = otherProtected[0] ?? { id: '__host__', name: 'Host Persistence' }
    const sqlitePrefixes = []
    const exactOrDirPaths = []
    const dshRoots = []
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dshRoots.push(root)
      sqlitePrefixes.push(
        join(botsHome, 'coordination.sqlite'),
        join(botsHome, 'chat-index.sqlite'),
        join(botsHome, 'usage.sqlite'),
      )
      exactOrDirPaths.push(
        join(botsHome, 'host.lock'),
        join(botsHome, 'task-reports'),
        join(botsHome, 'handoff-results'),
        join(botsHome, 'memory', 'journal.jsonl'),
        join(botsHome, 'memory', 'pending.json'),
        join(botsHome, 'memory', 'summaries'),
        join(botsHome, 'memory', 'snapshots'),
        join(root, 'mcp.json'),
        join(root, 'telemetry.json'),
        join(root, 'sessions'),
        join(root, 'workspaces'),
        join(root, 'storage'),
      )
      if (archiveActive || otherProtected.length > 0) {
        exactOrDirPaths.push(join(botsHome, 'memory', 'archive'))
      }
    }
    return { owner, sqlitePrefixes, exactOrDirPaths, dshRoots }
  }

  function regionsOf(entry) {
    if (!entry?.id) return []
    const dirs = [entry.workDir, entry.archivePath, ...(entry.extraDirs ?? [])].filter(
      v => typeof v === 'string' && v.trim() !== '',
    )
    const folderId = sanitizeFolderId(entry.id)
    for (const root of rootsList()) {
      const botsHome = join(root, 'omnimux', 'bots')
      dirs.push(
        join(botsHome, 'memory', 'bots', folderId),
        join(root, 'browser-profiles', entry.id),
        join(root, 'browser-downloads', entry.id),
        join(root, 'side', `${entry.id}.json`),
        join(root, 'btw', entry.id),
      )
    }
    return [...new Set(dirs)]
  }

  function sessionsOf(entry) {
    if (!entry?.id) return []
    const ids = new Set([entry.id])
    if (Array.isArray(entry.sessionIds)) {
      for (const sid of entry.sessionIds) {
        if (typeof sid === 'string' && sid) ids.add(sid)
      }
    }
    if (entry.sessionId) {
      for (const sid of ownChatSessions(entry)) ids.add(sid)
      for (const sid of retiredTaskSessionIds(entry)) ids.add(sid)
      const state = getState?.() ?? {}
      for (const room of Object.values(state.rooms ?? {})) {
        if (room?.sessions?.[entry.id]) ids.add(room.sessions[entry.id])
        for (const seg of room?.segments?.[entry.id] ?? []) {
          if (seg?.sessionId) ids.add(seg.sessionId)
        }
      }
      const coordDb = getCoordDb?.()
      if (coordDb && !coordDb.isClosed?.()) {
        for (const work of coordDb.listWorks?.({ botId: entry.id, limit: 1000 }) ?? []) {
          if (work?.sessionId) ids.add(work.sessionId)
        }
      }
    }
    return [...ids]
  }

  async function canonicalVariants(rawPath, { base, memo } = {}) {
    if (typeof rawPath !== 'string' || rawPath.trim() === '') return []
    const trimmed = rawPath.trim()
    const forms = trimmed.includes('\\')
      ? [...new Set([trimmed, trimmed.replace(/\\/g, '/')])]
      : [trimmed]
    const out = new Set()
    for (const form of forms) {
      const expanded = expandHome(form)
      const resolved = base ? resolve(base, expanded) : resolve(expanded)
      const key = foldPath(resolved)
      let variants
      if (memo?.has(key)) {
        variants = await memo.get(key)
      } else {
        const compute = (async () => {
          const canonical = await realBeyond(resolved)
          return [...new Set([resolved, canonical])]
        })()
        if (memo) {
          memo.set(key, compute)
          compute.catch(() => memo.delete(key))
        }
        variants = await compute
      }
      for (const v of variants) out.add(v)
    }
    return [...out]
  }

  async function ownerOfPath(targetPath, { self, search = false, base, memo } = {}) {
    const candidates = await canonicalVariants(targetPath, { base, memo })
    if (candidates.length === 0) return undefined

    for (const entry of protectedBots()) {
      if (!entry || (self && entry.id === self)) continue
      for (const region of regionsOf(entry)) {
        const regionVariants = await canonicalVariants(region, { memo })
        for (const candidate of candidates) {
          for (const rv of regionVariants) {
            if (within(candidate, rv) || (search && within(rv, candidate))) {
              return { owner: entry, kind: 'region', matched: region }
            }
          }
        }
      }
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        const needle = foldPath(sid)
        for (const candidate of candidates) {
          const folded = foldPath(candidate)
          if (folded.includes(needle)) {
            return { owner: entry, kind: 'session', matched: sid }
          }
        }
      }
    }

    const shared = sharedProtectedSpecs(self)
    if (shared) {
      for (const dbPrefix of shared.sqlitePrefixes) {
        const dbVariants = await canonicalVariants(dbPrefix, { memo })
        const foldedPrefixes = dbVariants.map(foldPath)
        for (const candidate of candidates) {
          const fc = foldPath(candidate)
          for (let idx = 0; idx < dbVariants.length; idx += 1) {
            const dv = dbVariants[idx]
            if (fc.startsWith(foldedPrefixes[idx]) || within(candidate, dv) || (search && within(dv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: dbPrefix }
            }
          }
        }
      }
      for (const item of shared.exactOrDirPaths) {
        const itemVariants = await canonicalVariants(item, { memo })
        for (const candidate of candidates) {
          for (const iv of itemVariants) {
            if (within(candidate, iv) || (search && within(iv, candidate))) {
              return { owner: shared.owner, kind: 'shared', matched: item }
            }
          }
        }
      }
      for (const root of shared.dshRoots) {
        const rootVariants = await canonicalVariants(root, { memo })
        for (const candidate of candidates) {
          for (const rv of rootVariants) {
            if (within(candidate, rv)) {
              const rel = foldPath(relative(rv, candidate)).replace(/\\/g, '/')
              if (rel.startsWith('api-')) {
                return { owner: shared.owner, kind: 'shared', matched: join(root, 'api-*') }
              }
            }
          }
        }
      }
    }
    return undefined
  }

  async function ownerInText(text, { self, base, memo } = {}) {
    if (typeof text !== 'string' || text.trim() === '') return undefined
    const list = protectedBots()
    if (list.length === 0) return undefined

    const foldedText = foldPath(text)
    for (const entry of list) {
      if (!entry || (self && entry.id === self)) continue
      for (const sid of sessionsOf(entry)) {
        if (!sid || sid === entry.id) continue
        if (foldedText.includes(foldPath(sid))) {
          return { owner: entry, kind: 'session', matched: sid }
        }
      }
    }

    const roots = rootsList()
    const expandedText = text
      .replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, homedir())
      .replace(/\$\{DSH_HOME\}|\$DSH_HOME(?![A-Za-z0-9_])/g, roots[0] ?? dshHomeOf(process.env.DSH_HOME))

    const rawCandidates = new Set()
    for (const match of expandedText.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|`([^`]*)`/g)) {
      const inner = (match[1] ?? match[2] ?? match[3] ?? '').replace(/\\(.)/g, '$1').trim()
      if (inner) rawCandidates.add(inner)
    }
    for (const match of expandedText.matchAll(/(?:~|\.{1,2}|[A-Za-z]:)?(?:[\\/][^\s'"`;|&><()]+)+/g)) {
      if (match[0]) rawCandidates.add(match[0])
    }
    for (const token of expandedText.split(/[\s;|&><()]+/)) {
      const cleaned = token.replace(/^["'`]+|["'`,;)}\]]+$/g, '').trim()
      if (!cleaned) continue
      rawCandidates.add(cleaned)
      const eq = cleaned.indexOf('=')
      if (eq > 0 && eq < cleaned.length - 1) {
        rawCandidates.add(cleaned.slice(eq + 1).replace(/^["'`]+|["'`]+$/g, ''))
      }
    }

    const baseResolved = base ? await realBeyond(base).catch(() => resolve(base)) : undefined
    const protectedEntries = list.filter(entry => entry && (!self || entry.id !== self))
    const driveRegions = protectedEntries.flatMap(entry =>
      regionsOf(entry).flatMap(r => normalizeSlashAndDrive(r).map(v => ({ entry, region: r, norm: foldPath(v) }))),
    )

    for (const raw of rawCandidates) {
      const unescaped = raw.replace(/\\ /g, ' ').trim()
      if (!unescaped) continue
      for (const variant of normalizeSlashAndDrive(unescaped)) {
        const lower = variant.toLowerCase()
        const looksLikePath = variant.includes('/') || variant.includes('\\')
          || variant.startsWith('~') || variant.startsWith('.')
          || DRIVE_PATH_RE.test(variant)
          || PROTECTED_BASENAMES.has(lower)
        const baseHasProtectedChild = Boolean(baseResolved && protectedEntries.some(entry =>
          regionsOf(entry).some(r => within(r, baseResolved)),
        ))
        if (!looksLikePath && !baseHasProtectedChild) continue

        for (const dr of driveRegions) {
          const fn = foldPath(variant)
          if (fn === dr.norm || fn.startsWith(`${dr.norm.replace(/\/+$/, '')}/`)) {
            return { owner: dr.entry, kind: 'region', matched: dr.region }
          }
        }
        const hit = await ownerOfPath(variant, { self, search: true, base, memo })
        if (hit) return hit
      }
    }
    return undefined
  }

  async function privateClash(targetPath, { excludeBotId, base, memo } = {}) {
    return ownerOfPath(targetPath, { self: excludeBotId, search: true, base, memo })
  }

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
    if (!caller?.bot || caller.bot.private !== true) return false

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

  const offPreExecute = typeof ctx.on === 'function'
    ? ctx.on('tools/pre-execute', async (exec, next) => {
      if (!closed) {
        const caller = await callerOf(exec)
        if (caller?.bot?.private === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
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
        if (caller?.bot?.private === true) {
          await enforceNonNeverPolicy(exec?.agent, caller)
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
    hasDirectHostModuleAccess,
    privateClash,
    enforceNonNeverPolicy,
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
      offToolsExecute()
      offPreExecute()
      offAgentCreated()
    },
  })
}
