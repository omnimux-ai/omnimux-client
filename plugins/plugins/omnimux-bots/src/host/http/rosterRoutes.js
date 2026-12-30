import { NOT_HANDLED, decodePathParam } from './params.js'
import { buildBotProfileProjection } from '../bot-readback.js'
import { BotError } from '../state.js'

export async function handleRosterGet({ cleanSubpath, query, snapshot, signal, services }) {
  const { runtimeConfig, roster, workspaceSkills, runtimeEnv } = services
  if (cleanSubpath === 'state') return snapshot()
  if (cleanSubpath === 'env-profiles') {
    if (!runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
    return { envProfiles: runtimeEnv.list() }
  }
  const envGetMatch = /^env-profiles\/([^/]+)$/.exec(cleanSubpath)
  if (envGetMatch) {
    if (!runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
    const profile = runtimeEnv.get(decodePathParam(envGetMatch[1]))
    if (!profile) throw new BotError('not-found', 'Runtime environment profile not found.')
    return { envProfile: profile }
  }
  if (cleanSubpath === 'skills') {
    if (!workspaceSkills) throw new BotError('unavailable', 'Workspace skill discovery service is unavailable.')
    const botId = typeof query?.botId === 'string' && query.botId.trim() ? query.botId.trim() : undefined
    const roomId = typeof query?.roomId === 'string' && query.roomId.trim() ? query.roomId.trim() : undefined
    return workspaceSkills.scanForTarget({ botId, roomId, signal })
  }
  const botGetMatch = /^bots\/([^/]+)$/.exec(cleanSubpath)
  if (botGetMatch) {
    const rawRef = decodePathParam(botGetMatch[1])
    const state = snapshot()
    const bots = Array.isArray(state.bots) ? state.bots : Object.values(state.bots ?? {})
    const normalizedRef = rawRef.trim().toLowerCase()
    const bot = bots.find(entry => entry && entry.id === rawRef)
      ?? (normalizedRef
        ? bots.find(entry => entry && String(entry.name ?? '').trim().toLowerCase() === normalizedRef)
        : undefined)
    if (!bot) throw new BotError('not-found', `Bot "${rawRef}" not found.`)
    const mainIds = Array.isArray(state.mainBotIds) ? state.mainBotIds : []
    const isMain = typeof roster?.isMain === 'function' ? roster.isMain(bot.id) : mainIds.includes(bot.id)
    return {
      bot: buildBotProfileProjection(bot, state, {
        isMain,
        includeFullInstructions: true,
      }),
    }
  }
  if (cleanSubpath === 'models') {
    return {
      models: await runtimeConfig.listSelectableModels({
        fresh: query.fresh === '1' || query.fresh === 'true',
        includeUnavailable: query.includeUnavailable === '1' || query.includeUnavailable === 'true',
      }),
    }
  }
  if (cleanSubpath === 'presets') {
    return {
      agentPresets: await runtimeConfig.listAgentPresets({
        fit: query.fit === '1' || query.fit === 'true',
      }),
    }
  }
  if (cleanSubpath === 'permissions') {
    return runtimeConfig.listPermissionPresets()
  }
  if (cleanSubpath === 'catalogs') {
    const [models, agentPresets] = await Promise.all([
      runtimeConfig.listSelectableModels({ fresh: query.fresh === '1' || query.fresh === 'true' }),
      runtimeConfig.listAgentPresets({ fit: query.fit === '1' || query.fit === 'true' }),
    ])
    return {
      models,
      agentPresets,
      permissions: runtimeConfig.listPermissionPresets(),
    }
  }
  return NOT_HANDLED
}

export async function handleRosterWrite({ method, cleanSubpath, body, requestId, signal, run, services }) {
  if (method === 'POST' && cleanSubpath === 'env-profiles') {
    if (!services?.runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
    return { envProfile: await services.runtimeEnv.save(body) }
  }
  const envCheckMatch = /^env-profiles\/([^/]+)\/check$/.exec(cleanSubpath)
  if (envCheckMatch && method === 'POST') {
    if (!services?.runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
    return services.runtimeEnv.check(decodePathParam(envCheckMatch[1]), { signal })
  }
  const envDelMatch = /^env-profiles\/([^/]+)$/.exec(cleanSubpath)
  if (envDelMatch && method === 'DELETE') {
    if (!services?.runtimeEnv) throw new BotError('unavailable', 'Runtime environment service is unavailable.')
    if (body?.confirm !== true) {
      return {
        ok: false,
        error: 'confirmation-required',
        message: 'Deleting an env profile clears its bindings on Bots and groups. Pass confirm: true to proceed.',
      }
    }
    return services.runtimeEnv.delete(decodePathParam(envDelMatch[1]), { confirm: true })
  }
  if (method === 'POST' && cleanSubpath === 'skills/scan') {
    const workspaceSkills = services?.workspaceSkills
    if (!workspaceSkills) throw new BotError('unavailable', 'Workspace skill discovery service is unavailable.')
    const targetPath = typeof body?.path === 'string' ? body.path.trim() : ''
    if (!targetPath) throw new BotError('invalid', 'path is required to scan workspace skills.')
    const botId = typeof body?.botId === 'string' && body.botId.trim() ? body.botId.trim() : undefined
    const roomId = typeof body?.roomId === 'string' && body.roomId.trim() ? body.roomId.trim() : undefined
    return workspaceSkills.scanPath(targetPath, { botId, roomId, signal })
  }
  if (method === 'POST' && cleanSubpath === 'workspace/search') {
    const workspaceSearch = services?.workspaceSearch
    if (!workspaceSearch) throw new BotError('unavailable', 'Workspace search service is unavailable.')
    return workspaceSearch.search(body ?? {}, { signal })
  }
  if (method === 'POST' && cleanSubpath === 'actions') {
    return run(body, signal)
  }
  if (method === 'POST' && cleanSubpath === 'bots') {
    return run({ ...(body ?? {}), action: 'createBot', requestId }, signal)
  }
  const botMatch = /^bots\/([^/]+)$/.exec(cleanSubpath)
  if (botMatch && method === 'PATCH') {
    return run({ ...(body ?? {}), action: 'updateBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
  }
  if (botMatch && method === 'DELETE') {
    return run({ action: 'deleteBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
  }
  const mainMatch = /^bots\/([^/]+)\/main$/.exec(cleanSubpath)
  if (mainMatch && method === 'POST') {
    return run({ ...(body ?? {}), action: 'setMain', botId: decodePathParam(mainMatch[1]), requestId }, signal)
  }
  const stopMatch = /^bots\/([^/]+)\/stop$/.exec(cleanSubpath)
  if (stopMatch && method === 'POST') {
    return run({
      action: 'stopBot',
      botId: decodePathParam(stopMatch[1]),
      ...(body?.taskId !== undefined ? { taskId: body.taskId } : {}),
      ...(body?.reason !== undefined ? { reason: body.reason } : {}),
      requestId,
    }, signal)
  }
  const kickoffRetryMatch = /^bots\/([^/]+)\/kickoff-retry$/.exec(cleanSubpath)
  if (kickoffRetryMatch && method === 'POST') {
    return run({
      action: 'retryKickoff',
      botId: decodePathParam(kickoffRetryMatch[1]),
      requestId,
    }, signal)
  }
  if (method === 'POST' && cleanSubpath === 'sections') {
    return run({ ...(body ?? {}), action: 'saveSection', requestId }, signal)
  }
  if (method === 'POST' && cleanSubpath === 'sections/reorder') {
    return run({ ...(body ?? {}), action: 'reorderSections', requestId }, signal)
  }
  const secMatch = /^sections\/([^/]+)$/.exec(cleanSubpath)
  if (secMatch && method === 'PATCH') {
    return run({ ...(body ?? {}), action: 'saveSection', id: decodePathParam(secMatch[1]), requestId }, signal)
  }
  if (secMatch && method === 'DELETE') {
    return run({ action: 'deleteSection', id: decodePathParam(secMatch[1]), requestId }, signal)
  }
  return NOT_HANDLED
}
