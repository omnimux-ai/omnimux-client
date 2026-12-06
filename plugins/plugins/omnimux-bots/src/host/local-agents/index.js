/**
 * Facade installing local CLI agents (Claude Code, Codex CLI, 22 built-in ACP CLIs,
 * custom ACP definitions, and isolated profiles), loopback MCP & 28th approval tool
 * `omnimux_bot_approve_cli_action`, lazy probing, and HTTP/route registration.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { splitRef } from '../context-runtime.js'
import { BotError } from '../state.js'
import { createLocalAgentAdapter } from './adapter.js'
import { AcpEngine } from './acp.js'
import { CodexEngine } from './codex.js'
import { findExecutable, probeSignIn, probeVersion, refreshSearchDirs, runProbeCommand, scanBuiltInEngines } from './discover.js'
import {
  ENGINES,
  baseRouteOf,
  customRoute,
  ensureProfileDir,
  isLocalAgentRoute as isLocalRouteSyntax,
  signInFor,
  splitProfileRoute,
  validateCustom,
  validateProfile,
} from './engines.js'

const PROBE_CONCURRENCY = 4

function debug(msg, err) {
  if (process.env.OMNIMUX_DEBUG_LOCAL_AGENTS) {
    console.debug(`omnimux-bots[local-agents]: ${msg}`, err?.message ?? err)
  }
}

async function mapBounded(items, limit, fn) {
  const results = new Array(items.length)
  let nextIdx = 0
  const runWorker = async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      results[idx] = await fn(items[idx], idx)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, Math.max(items.length, 1)) }, runWorker))
  return results
}

function slugCustomId(name) {
  const slug = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, '-')
    .replace(/^[^a-z0-9]+|-+$/gu, '')
    .slice(0, 28)
  return slug || `acp-${randomUUID().slice(0, 6)}`
}

export function installLocalAgents(rt, opts = {}) {
  const ctx = rt.ctx
  const warn = (...args) => rt.warn?.(...args)
  const homeDir = opts.homeDir ?? homedir()
  const profilesRoot = opts.profilesRoot ?? join(rt.home ?? homeDir, 'cli-profiles')
  const env = opts.env ?? process.env
  const searchDirsOpt = opts.searchDirs

  const probeCache = new Map()    // route -> { version, signedIn, models, probedAt }
  const modelCatalogs = new Map() // route -> { models, updatedAt }
  let registeredRoutes = new Set()
  let registrationHandle
  let lastScan = null
  let scanPromise = null
  let scanPromiseEpoch = -1
  let mutationEpoch = 0

  const readSection = () => {
    const raw = rt.state?.localAgents ?? {}
    return {
      custom: Array.isArray(raw.custom) ? raw.custom : [],
      profiles: Array.isArray(raw.profiles) ? raw.profiles : [],
      retiredProfiles: Array.isArray(raw.retiredProfiles) ? raw.retiredProfiles : [],
      sessions: raw.sessions && typeof raw.sessions === 'object' && !Array.isArray(raw.sessions) ? raw.sessions : {},
    }
  }

  function isKnownLocalRoute(route) {
    if (typeof route !== 'string' || route === '') return false
    if (Object.hasOwn(ENGINES, route)) return true
    const sec = readSection()
    if (sec.custom.some(c => c?.route === route)) return true
    if (sec.profiles.some(p => p?.route === route)) return true
    return isLocalRouteSyntax(route)
  }

  function resolveRouteMeta(route) {
    if (typeof route !== 'string' || route === '') return undefined
    const sec = readSection()
    const profile = sec.profiles.find(p => p?.route === route)
    const customEntry = sec.custom.find(c => c?.route === route)
    const baseRoute = profile ? profile.baseRoute : baseRouteOf(route)

    let spec
    if (Object.hasOwn(ENGINES, baseRoute)) {
      spec = ENGINES[baseRoute]
    } else if (customEntry) {
      spec = {
        id: customEntry.route,
        name: customEntry.name,
        kind: 'acp',
        cmd: customEntry.command,
        args: Array.isArray(customEntry.args) ? customEntry.args : [],
        custom: true,
      }
    } else {
      return undefined
    }

    const dirs = Array.isArray(searchDirsOpt)
      ? searchDirsOpt
      : refreshSearchDirs({ env, home: homeDir })
    let executable
    if (spec.custom) {
      if (customEntry?.id && customEntry?.command) {
        executable = findExecutable(customEntry.command, { env, home: homeDir, searchDirs: dirs })
      }
    } else {
      const candidates = Array.isArray(spec.cmds) ? spec.cmds : [spec.cmd]
      for (const cmd of candidates) {
        const foundExe = findExecutable(cmd, { env, home: homeDir, searchDirs: dirs })
        if (foundExe) {
          executable = foundExe
          try {
            executable = realpathSync(foundExe)
          } catch (err) {
            debug('realpath skipped', err)
          }
          break
        }
      }
    }

    const cachedModels = modelCatalogs.get(route)?.models
      ?? (profile ? modelCatalogs.get(baseRoute)?.models : undefined)
    return {
      route,
      baseRoute,
      spec,
      executable,
      profile,
      models: cachedModels,
    }
  }

  function toolsForSession(sessionId, admittedTools) {
    if (Array.isArray(admittedTools)) return admittedTools
    const agent = ctx?.agents?.get?.(sessionId)
    if (agent && typeof ctx?.tools?.schemas === 'function') {
      try {
        return ctx.tools.schemas(agent)
      } catch (err) {
        debug('ctx.tools.schemas failed', err)
        return []
      }
    }
    return []
  }

  async function readAttachmentBytes(attachment) {
    if (!attachment?.attachmentId) return undefined
    const svc = ctx?.get?.('attachments')
    if (typeof svc?.read === 'function') {
      return svc.read(attachment.attachmentId)
    }
    if (typeof attachment.path === 'string' && existsSync(attachment.path)) {
      return readFile(attachment.path)
    }
    return undefined
  }

  const adapter = createLocalAgentAdapter({
    resolveRouteMeta,
    isReadOnlySession: (sessionId) => {
      if (rt.readOnly?.() !== undefined) return true
      const owner = rt.ownerOf?.(sessionId)
      const perm = owner?.room?.permission && owner.room.permission !== 'default'
        ? owner.room.permission
        : owner?.bot?.permission
      if (perm === 'read-only' || perm === 'plan') return true
      const policy = ctx?.get?.('sandboxPolicy')?.resolve?.({ session: ctx?.sessions?.get?.(sessionId) })
      return policy?.mode === 'read-only'
    },
    resolveCwdForSession: (sessionId) => {
      const owner = rt.ownerOf?.(sessionId)
      if (owner?.bot || owner?.room) {
        return rt.workDirOf?.({ botId: owner.bot?.id, roomId: owner.room?.id })
      }
      return ctx?.sessions?.get?.(sessionId)?.header?.cwd
    },
    resolveModeForSession: (sessionId) => {
      const owner = rt.ownerOf?.(sessionId)
      const isPrivate = owner?.bot?.private === true
      const perm = owner?.room?.permission && owner.room.permission !== 'default'
        ? owner.room.permission
        : owner?.bot?.permission
      if (perm === 'read-only' || perm === 'plan') return 'read-only'
      if (!isPrivate && (perm === 'danger-full-access' || perm === 'never')) return 'danger-full-access'
      return 'workspace-write'
    },
    getPersistedCliSession: sessionId => readSection().sessions?.[sessionId],
    savePersistedCliSession: async (sessionId, record) => {
      if (rt.readOnly?.() !== undefined || typeof rt.updateState !== 'function') return
      const existing = readSection().sessions?.[sessionId]
      if (existing?.cliSessionId === record.cliSessionId && existing?.route === record.route) return
      await rt.updateState((draft) => {
        draft.localAgents ??= {}
        draft.localAgents.sessions ??= {}
        draft.localAgents.sessions[sessionId] = record
      }).catch(err => warn('omnimux-bots: could not persist local CLI session ID', err))
    },
    toolsForSession,
    readAttachmentBytes,
    onCatalogModelsChanged: (route) => {
      rt.llmBridge?.()?.notifyModelsUpdated?.(route)
    },
    ...(opts.spawnChild ? { spawnChild: opts.spawnChild } : {}),
  })

  function localAgentOf(target) {
    if (!target) return undefined
    const bot = typeof target === 'string'
      ? (rt.ownerOf?.(target)?.bot ?? (rt.selfOf?.(target) ? rt.botOf?.(rt.selfOf(target)) : undefined) ?? rt.botOf?.(target))
      : target
    const ref = bot?.model ?? bot?.appliedModel
    const route = splitRef(ref)?.provider
    if (route && isKnownLocalRoute(route)) return ref
    if (typeof target === 'string') {
      const persisted = readSection().sessions?.[target]
      if (persisted?.route) return `${persisted.route}/default`
    }
    return undefined
  }

  function isLocalAgentSession(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    const sessCfgProvider = ctx?.sessions?.get?.(sessionId)?.requestHeader?.()?.config?.provider
    if (sessCfgProvider && isKnownLocalRoute(sessCfgProvider)) return true
    if (adapter.contextOf(sessionId) !== undefined) return true
    if (readSection().sessions?.[sessionId]?.route) return true
    return localAgentOf(sessionId) !== undefined
  }

  function desiredRouteSet() {
    const sec = readSection()
    const routes = [
      ...Object.keys(ENGINES),
      ...sec.custom.map(c => c?.route).filter(Boolean),
      ...sec.profiles.map(p => p?.route).filter(Boolean),
    ]
    return [...new Set(routes)]
  }

  function applyRoutes() {
    const bridge = rt.llmBridge?.()
    if (!bridge || typeof bridge.registerLocalAgentAdapter !== 'function') return []

    const nextRoutes = desiredRouteSet()
    const externalProviders = new Set(
      (bridge.listRegisteredProviders?.() ?? [])
        .map(p => (typeof p === 'string' ? p : p?.id))
        .filter(id => id && !registeredRoutes.has(id)),
    )
    const filtered = nextRoutes.filter(r => !externalProviders.has(r))
    if (filtered.length === 0 && !registrationHandle) return []

    try {
      if (registrationHandle && typeof registrationHandle.replace === 'function') {
        registrationHandle.replace(filtered)
      } else {
        registrationHandle?.()
        registrationHandle = filtered.length > 0 ? bridge.registerLocalAgentAdapter(filtered, adapter) : undefined
      }
      registeredRoutes = new Set(filtered)
      return filtered
    } catch (err) {
      warn('omnimux-bots: local agent route registration skipped (%s)', err?.message ?? err)
      return []
    }
  }

  let unbindLlmWatch
  try {
    unbindLlmWatch = typeof ctx?.inject === 'function'
      ? ctx.inject(['llm'], () => { applyRoutes() })
      : undefined
  } catch (err) {
    debug('ctx.inject llm watch skipped', err)
  }

  async function scan({ probe = false, force = false, signal } = {}) {
    if (scanPromise && !probe && !force && scanPromiseEpoch === mutationEpoch) return scanPromise
    const myEpoch = mutationEpoch
    const run = async () => {
      const sec = readSection()
      const scanRes = scanBuiltInEngines({
        custom: sec.custom,
        profiles: sec.profiles,
        env,
        home: homeDir,
        ...(Array.isArray(searchDirsOpt) ? { searchDirs: searchDirsOpt } : {}),
      })

      const builtInEntries = Object.values(ENGINES)
      const detectedBuiltIn = await mapBounded(builtInEntries, PROBE_CONCURRENCY, async (spec) => {
        const hit = scanRes.found.get(spec.id)
        const prev = probeCache.get(spec.id)
        let version = prev?.version
        let signedIn = prev?.signedIn ?? null
        if (probe && hit?.executable) {
          version = await probeVersion(hit.executable, {
            signal,
            runCommand: opts.runCommand ?? runProbeCommand,
          })
          if (spec.signedIn) {
            signedIn = await probeSignIn(hit.executable, spec.signedIn, {
              extraEnv: spec.env ?? {},
              isolated: false,
              home: homeDir,
              signal,
              runCommand: opts.runCommand ?? runProbeCommand,
            })
          }
          probeCache.set(spec.id, { version, signedIn, probedAt: Date.now() })
        }
        return {
          route: spec.id,
          id: spec.id,
          name: spec.name,
          kind: spec.kind,
          cmd: spec.cmd,
          available: Boolean(hit?.executable),
          ...(hit?.executable ? { executable: hit.executable } : {}),
          ...(version ? { version } : {}),
          signedIn,
          signIn: spec.signIn,
          supportsProfiles: spec.supportsProfiles === true,
        }
      })

      const customEntries = await mapBounded(sec.custom, PROBE_CONCURRENCY, async (entry) => {
        const hit = scanRes.detectedCustom.get(entry.route)
        const prev = probeCache.get(entry.route)
        let version = prev?.version
        if (probe && hit?.executable) {
          version = await probeVersion(hit.executable, {
            signal,
            runCommand: opts.runCommand ?? runProbeCommand,
          })
          probeCache.set(entry.route, { version, signedIn: null, probedAt: Date.now() })
        }
        return {
          ...entry,
          kind: 'acp',
          available: Boolean(hit?.executable),
          ...(hit?.executable ? { executable: hit.executable } : {}),
          ...(version ? { version } : {}),
        }
      })

      const profileEntries = await mapBounded(sec.profiles, PROBE_CONCURRENCY, async (prof) => {
        const baseSpec = ENGINES[prof.baseRoute]
        const hit = scanRes.detectedProfiles.get(prof.route)
        const prev = probeCache.get(prof.route)
        let signedIn = prev?.signedIn ?? null
        if (probe && hit?.executable && baseSpec?.signedIn) {
          const extra = { [prof.profileEnv]: prof.configDir, ...(prof.env ?? {}) }
          signedIn = await probeSignIn(hit.executable, baseSpec.signedIn, {
            extraEnv: extra,
            isolated: true,
            home: homeDir,
            signal,
            runCommand: opts.runCommand ?? runProbeCommand,
          })
          probeCache.set(prof.route, { signedIn, probedAt: Date.now() })
        }
        return {
          ...prof,
          kind: baseSpec?.kind ?? 'codex',
          available: Boolean(hit?.executable),
          ...(hit?.executable ? { executable: hit.executable } : {}),
          signedIn,
          signIn: baseSpec ? signInFor(baseSpec, { configDir: prof.configDir, profileEnv: prof.profileEnv }) : '',
        }
      })

      const payload = {
        builtIn: detectedBuiltIn,
        custom: customEntries,
        profiles: profileEntries,
        retiredProfiles: sec.retiredProfiles,
        dirs: scanRes.dirs ?? refreshSearchDirs({ env, home: homeDir }),
        refreshedAt: Date.now(),
      }
      if (myEpoch === mutationEpoch) lastScan = payload
      return payload
    }
    scanPromiseEpoch = myEpoch
    const p = run()
    scanPromise = p.finally(() => {
      if (scanPromise === p) scanPromise = null
    })
    return p
  }

  async function freshList(route, { cwd } = {}) {
    if (!route || !isKnownLocalRoute(route)) {
      throw new BotError('local-agent/not-found', `Unknown local CLI route "${route}".`)
    }
    const meta = resolveRouteMeta(route)
    if (!meta?.executable) {
      throw new BotError('local-agent/unavailable', `${meta?.spec?.name ?? route} is not installed on PATH.`)
    }
    if (meta.spec.kind === 'claude') {
      const models = await adapter.listModels(route)
      return { route, models }
    }
    const extraEnv = {
      ...(meta.spec.env ?? {}),
      ...(meta.profile?.profileEnv && meta.profile?.configDir ? { [meta.profile.profileEnv]: meta.profile.configDir } : {}),
      ...(meta.profile?.env ?? {}),
    }
    let models = []
    if (meta.spec.kind === 'codex') {
      const eng = new CodexEngine(meta.spec, meta.executable, {
        isProbe: true,
        ...(opts.spawnChild ? { spawnChild: opts.spawnChild } : {}),
      })
      try {
        models = await eng.listModels(extraEnv)
      } finally {
        eng.dispose()
      }
    } else {
      const eng = new AcpEngine(meta.spec, meta.executable, {
        isProbe: true,
        ...(opts.spawnChild ? { spawnChild: opts.spawnChild } : {}),
      })
      try {
        models = await eng.probeModels(cwd ?? rt.workDirOf?.({}) ?? process.cwd(), extraEnv)
      } finally {
        eng.dispose()
      }
    }
    if (models.length > 0) {
      modelCatalogs.set(route, { models, updatedAt: Date.now() })
      rt.llmBridge?.()?.notifyModelsUpdated?.(route)
    }
    return { route, models: models.length > 0 ? models : await adapter.listModels(route) }
  }

  function emitChanged(extra = {}) {
    rt.emitLocalAgentsChanged?.({ ...snapshotView(), ...extra })
  }

  function snapshotView() {
    const sec = readSection()
    return {
      builtIn: lastScan?.builtIn ?? [],
      custom: sec.custom,
      profiles: sec.profiles,
      retiredProfiles: sec.retiredProfiles,
      dirs: lastScan?.dirs ?? [],
      refreshedAt: lastScan?.refreshedAt ?? null,
    }
  }

  async function localAgentsEndpoint(action, payload = {}) {
    if (action === 'list') {
      return await scan({ probe: payload.probe === true, signal: payload.signal })
    }
    if (action === 'refresh') {
      const res = await scan({ probe: true, signal: payload.signal })
      applyRoutes()
      emitChanged({ op: 'refresh' })
      return res
    }
    if (action === 'models') {
      return payload.fresh
        ? await freshList(payload.route, { cwd: payload.cwd })
        : { route: payload.route, models: await adapter.listModels(payload.route) }
    }

    if (rt.readOnly?.() !== undefined) {
      throw new BotError('readonly', 'Another window owns the Bot workspace lock.')
    }

    if (action === 'add-custom') {
      const check = validateCustom(payload)
      if (check.error) throw new BotError('local-agent/invalid', check.error)
      const sec = readSection()
      let candidateId = typeof payload.id === 'string' && payload.id.trim() !== ''
        ? slugCustomId(payload.id)
        : slugCustomId(check.name)
      if (sec.custom.some(c => c.id === candidateId)) {
        candidateId = `${candidateId}-${randomUUID().slice(0, 4)}`
      }
      const route = customRoute(candidateId)
      const bridge = rt.llmBridge?.()
      const externalProviders = new Set(
        (bridge?.listRegisteredProviders?.() ?? []).map(p => (typeof p === 'string' ? p : p?.id)),
      )
      if (Object.hasOwn(ENGINES, route) || sec.custom.some(c => c.route === route) || (externalProviders.has(route) && !registeredRoutes.has(route))) {
        throw new BotError('local-agent/conflict', `Local agent route "${route}" is already registered.`)
      }
      const entry = { id: candidateId, route, name: check.name, command: check.command, args: check.args }
      await rt.updateState((draft) => {
        draft.localAgents ??= {}
        draft.localAgents.custom = [...(Array.isArray(draft.localAgents.custom) ? draft.localAgents.custom : []), entry]
      })
      mutationEpoch += 1
      applyRoutes()
      const view = await scan({ probe: true, force: true })
      rt.llmBridge?.()?.notifyModelsUpdated?.(route)
      emitChanged({ op: 'add-custom', route })
      return { entry, ...view }
    }

    if (action === 'remove-custom') {
      const id = String(payload.id ?? '').trim()
      if (!id) throw new BotError('local-agent/invalid', 'Custom agent id is required.')
      const sec = readSection()
      const target = sec.custom.find(c => c.id === id || c.route === id)
      if (!target) throw new BotError('local-agent/not-found', `Custom agent "${id}" not found.`)
      await rt.updateState((draft) => {
        draft.localAgents ??= {}
        draft.localAgents.custom = (draft.localAgents.custom ?? []).filter(c => c.id !== target.id)
      })
      mutationEpoch += 1
      applyRoutes()
      const view = await scan({ probe: false, force: true })
      rt.llmBridge?.()?.notifyModelsUpdated?.(target.route)
      emitChanged({ op: 'remove-custom', route: target.route })
      return { deletedId: target.id, route: target.route, ...view }
    }

    if (action === 'add-profile') {
      const sec = readSection()
      const reservedProfileIds = new Set(
        Object.values(sec.sessions ?? {})
          .map(s => splitProfileRoute(s?.route))
          .filter(Boolean)
          .map(parts => `${parts.baseRoute}@${parts.profileId}`),
      )
      for (const bot of Object.values(rt.state?.bots ?? {})) {
        const prov = splitRef(bot?.model ?? bot?.appliedModel)?.provider
        if (splitProfileRoute(prov)) reservedProfileIds.add(prov)
      }
      const check = validateProfile({
        baseRoute: payload.baseRoute,
        id: payload.id,
        name: payload.name,
        configDir: payload.configDir,
        env: payload.env,
        profiles: sec.profiles,
        retiredProfiles: sec.retiredProfiles,
        reservedProfileIds,
        profilesRoot,
        homeDir,
        hostEnv: env,
      })
      if (check.error) {
        const isConflict = /already exists|overlaps|previously used|retired/i.test(check.error)
        throw new BotError(isConflict ? 'local-agent/conflict' : 'local-agent/invalid', check.error)
      }
      ensureProfileDir(check.profile.configDir)
      await rt.updateState((draft) => {
        draft.localAgents ??= {}
        draft.localAgents.profiles = [...(Array.isArray(draft.localAgents.profiles) ? draft.localAgents.profiles : []), check.profile]
      })
      mutationEpoch += 1
      applyRoutes()
      const view = await scan({ probe: true, force: true })
      rt.llmBridge?.()?.notifyModelsUpdated?.(check.profile.route)
      emitChanged({ op: 'add-profile', route: check.profile.route })
      return { profile: check.profile, ...view }
    }

    if (action === 'remove-profile') {
      const route = String(payload.route ?? '').trim()
      const sec = readSection()
      const target = sec.profiles.find(p => p.route === route || p.id === route)
      if (!target) throw new BotError('local-agent/not-found', `Profile "${route}" not found.`)
      await rt.updateState((draft) => {
        draft.localAgents ??= {}
        draft.localAgents.profiles = (draft.localAgents.profiles ?? []).filter(p => p.route !== target.route)
        const retired = new Set(Array.isArray(draft.localAgents.retiredProfiles) ? draft.localAgents.retiredProfiles : [])
        retired.add(target.route)
        draft.localAgents.retiredProfiles = [...retired]
      })
      mutationEpoch += 1
      applyRoutes()
      const view = await scan({ probe: false, force: true })
      rt.llmBridge?.()?.notifyModelsUpdated?.(target.route)
      emitChanged({ op: 'remove-profile', route: target.route })
      return { deletedRoute: target.route, ...view }
    }

    throw new BotError('not-found', `Unknown local-agents endpoint "${action}".`)
  }

  const approveActionTool = defineTool({
    name: 'omnimux_bot_approve_cli_action',
    description: 'Bridge a pending local CLI permission request to the user approval prompt and return a structured allow or deny decision.',
    parameters: {
      action: { type: 'string', required: true, description: 'Concise description of the CLI action awaiting approval.' },
      detail: { type: 'string', description: 'Optional raw parameters or file details for the CLI permission check.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value) }],
    },
    async execute(args, exec) {
      const action = String(args?.action ?? '').trim() || 'Approve local CLI action'
      const detail = typeof args?.detail === 'string' && args.detail.trim() !== '' ? args.detail.trim() : undefined
      const agent = exec?.agent
      const sessionId = agent?.id ?? agent?.session?.id
      if (!sessionId || !isLocalAgentSession(sessionId)) {
        return JSON.stringify({ decision: 'deny', error: 'Not a local CLI Bot session.' })
      }
      const approval = ctx?.get?.('approval')
      if (!approval || typeof approval.request !== 'function' || !agent?.session) {
        return JSON.stringify({ decision: 'deny', error: 'Approval service is unavailable.' })
      }
      const reason = detail ? `${action}\n${detail}` : action
      const outcome = await approval.request({
        agent,
        toolName: 'omnimux_bot_approve_cli_action',
        ...(exec?.callId !== undefined ? { callId: exec.callId } : {}),
        reason,
        displayReason: {
          en: `Allow local CLI action: ${action}`,
          zh: `允许本地 CLI 执行操作：${action}`,
        },
        ...(exec?.signal ? { signal: exec.signal } : {}),
      })
      return JSON.stringify({
        decision: outcome === 'allowed-once' ? 'allow' : 'deny',
        outcome,
      })
    },
  })

  const unregisterTool = typeof ctx?.tools?.register === 'function'
    ? ctx.tools.register(approveActionTool, {
        when: ({ agent }) => isLocalAgentSession(agent?.id ?? agent?.session?.id),
      })
    : () => {}

  async function localAgentAsk(target, systemOrOpts, promptArg, tagArg) {
    let sessionId
    let bot
    let system
    let prompt
    let signal
    let route
    if (systemOrOpts && typeof systemOrOpts === 'object' && !Array.isArray(systemOrOpts)) {
      sessionId = typeof target === 'string' ? target : (target?.session?.id ?? target?.id)
      bot = sessionId ? rt.ownerOf?.(sessionId)?.bot : undefined
      system = systemOrOpts.system
      prompt = systemOrOpts.prompt
      signal = systemOrOpts.signal
      route = systemOrOpts.route
    } else {
      bot = typeof target === 'string' ? rt.botOf?.(target) : target
      sessionId = tagArg?.sessionId ?? bot?.sessionId
      system = systemOrOpts
      prompt = promptArg
      signal = tagArg?.signal
      route = tagArg?.route
    }

    const headerRoute = sessionId ? ctx?.sessions?.get?.(sessionId)?.requestHeader?.()?.config?.provider : undefined
    const modelRefRoute = splitRef(bot?.model ?? bot?.appliedModel)?.provider
    const persistedRoute = sessionId ? readSection().sessions?.[sessionId]?.route : undefined
    const resolvedRoute = route ?? headerRoute ?? modelRefRoute ?? persistedRoute
    if (!resolvedRoute || !isKnownLocalRoute(resolvedRoute)) {
      throw new BotError('unavailable', 'No local CLI engine route is associated with this Bot.')
    }
    const cwd = (sessionId && rt.ownerOf?.(sessionId)?.bot)
      ? rt.workDirOf?.({ botId: rt.ownerOf(sessionId).bot.id, roomId: rt.ownerOf(sessionId).room?.id })
      : (bot ? rt.workDirOf?.({ botId: bot.id }) : process.cwd())
    return adapter.ask(sessionId ?? bot?.id, { route: resolvedRoute, cwd, system, prompt, signal, sessionId })
  }

  return Object.freeze({
    adapter,
    approveActionTool,
    applyRoutes,
    localAgentsEndpoint,
    isLocalAgentRoute: isKnownLocalRoute,
    isLocalAgentSession,
    localAgentOf,
    localAgentSupportsFork: _route => false,
    localAgentContext: sessionId => adapter.contextOf(sessionId),
    localAgentLaunchPreset: (route) => {
      const meta = resolveRouteMeta(route)
      return meta ? { id: route, kind: meta.spec.kind, available: Boolean(meta.executable) } : undefined
    },
    localAgentCapability: (route) => {
      const meta = resolveRouteMeta(route)
      if (!meta) return undefined
      return {
        route,
        kind: meta.spec.kind,
        supportsFork: false,
        supportsProfiles: meta.spec.supportsProfiles === true,
        available: Boolean(meta.executable),
      }
    },
    localAgentAsk,
    localAgentCompact: (sessionId, signal) => adapter.compact(sessionId, signal),
    localAgentNote: (sessionId, prompt, signal) => adapter.note(sessionId, prompt, signal),
    notifyLocalAgentToolsChanged: sessionId => adapter.notifyToolsChanged(sessionId),
    forgetLocalAgentSession: async (sessionId) => {
      adapter.forgetSession(sessionId)
      if (rt.readOnly?.() === undefined && readSection().sessions?.[sessionId] && typeof rt.updateState === 'function') {
        await rt.updateState((draft) => {
          if (draft.localAgents?.sessions) delete draft.localAgents.sessions[sessionId]
        }).catch(err => debug('forgetLocalAgentSession state cleanup skipped', err))
      }
    },
    pruneLocalAgentSessions: async (liveIds) => {
      if (!(liveIds instanceof Set) || rt.readOnly?.() !== undefined) return 0
      const sessions = readSection().sessions
      const stale = Object.keys(sessions).filter(sid => !liveIds.has(sid))
      for (const sid of stale) adapter.forgetSession(sid)
      if (stale.length > 0 && typeof rt.updateState === 'function') {
        await rt.updateState((draft) => {
          if (!draft.localAgents?.sessions) return { __skipSave: true }
          for (const sid of stale) delete draft.localAgents.sessions[sid]
        }).catch(err => debug('pruneLocalAgentSessions skipped', err))
      }
      return stale.length
    },
    snapshotView,
    scan,
    freshList,
    dispose() {
      try { unbindLlmWatch?.() } catch (err) { debug('unbindLlmWatch skipped', err) }
      try { unregisterTool?.() } catch (err) { debug('unregisterTool skipped', err) }
      try { registrationHandle?.() } catch (err) { debug('registrationHandle skipped', err) }
      registeredRoutes.clear()
      registrationHandle = undefined
      adapter.closeAll()
    },
  })
}
