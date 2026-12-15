import { EFFORT_LEVELS } from '../protocol.js'
import { ownChatSessions } from '../vendor/threads.js'
import { BotError } from './state.js'

const SESSION_ONLY_PERMISSION = 'auto'
const BOT_IDENTITY_SECTION = 'omnimux-bot-identity'

const normalizeKey = value => String(value ?? '').trim().toLowerCase()

export function splitModelRef(ref) {
  const index = typeof ref === 'string' ? ref.indexOf('/') : -1
  return index > 0 ? { provider: ref.slice(0, index), model: ref.slice(index + 1) } : undefined
}

function sameSelection(a, b) {
  if (!a || !b) return false
  return a.provider === b.provider
    && a.model === b.model
    && (a.reasoningEffort ?? undefined) === (b.reasoningEffort ?? undefined)
}

export function createRuntimeConfig(ctx, { getState, isLocalAgentRoute, warn = (msg, err) => ctx.logger?.warn?.(msg, err) } = {}) {
  let selecting = Promise.resolve()

  const bridge = () => ctx.get?.('omnimuxBotLlmBridge')
  const presetsService = () => ctx.get?.('agentPresets')
  const permService = () => ctx.get?.('permissionPresets')
  const sandboxPolicy = () => ctx.get?.('sandboxPolicy')
  const approvalService = () => ctx.get?.('approval')
  const defaultsService = () => ctx.get?.('agentDefaultModel')

  const reviewAvailable = () => Boolean(approvalService()?.setPolicy && sandboxPolicy())

  async function listSelectableModels(options = {}) {
    const svc = bridge()
    if (typeof svc?.listSelectableModels !== 'function') return []
    return svc.listSelectableModels(options)
  }

  async function resolveModel(text) {
    const wanted = String(text ?? '').trim()
    if (!wanted) throw new BotError('invalid', 'Model reference cannot be empty.')
    const models = await listSelectableModels({ fresh: true, includeUnavailable: false })
    if (models.length === 0 && wanted.includes('/')) {
      return wanted
    }
    const exact = models.find(entry => entry.ref === wanted)
    if (exact) return exact.ref
    const key = normalizeKey(wanted)
    const named = models.filter(entry => normalizeKey(entry.id) === key || normalizeKey(entry.name) === key)
    if (named.length === 1) return named[0].ref
    if (named.length > 1) {
      throw new BotError('conflict', `Model ${wanted} is served by more than one provider; use one of ${named.map(e => e.ref).join(', ')}`)
    }
    throw new BotError('not-found', `Model ${wanted} is not available.`)
  }

  async function reasoningOf(ref) {
    const route = splitModelRef(ref)
    if (!route) return undefined
    const svc = bridge()
    if (typeof svc?.resolveModelInfo === 'function') {
      const info = await svc.resolveModelInfo(route.provider, route.model).catch(() => undefined)
      if (info?.reasoning) return info.reasoning
    }
    const models = await listSelectableModels({ includeUnavailable: true })
    return models.find(entry => entry.ref === ref)?.reasoning
  }

  async function resolveEffort(ref, text) {
    if (text === undefined) return undefined
    if (text === null || text === '') return null
    const wanted = String(text).trim()
    const reasoning = await reasoningOf(ref)
    const efforts = reasoning?.efforts ?? []
    if (efforts.length === 0) {
      const route = splitModelRef(ref)
      if (route?.provider && isLocalAgentRoute?.(route.provider) === true) {
        throw new BotError('invalid', `Model ${ref} does not advertise reasoning effort levels.`)
      }
      if (EFFORT_LEVELS.includes(normalizeKey(wanted))) return normalizeKey(wanted)
      throw new BotError('invalid', `Model ${ref} does not advertise reasoning effort levels.`)
    }
    const key = normalizeKey(wanted)
    const matched = efforts.filter(e => normalizeKey(e.id) === key || normalizeKey(e.name) === key)
    if (matched.length === 1) return matched[0].id
    throw new BotError('invalid', `Thinking level ${wanted} is not available for ${ref}.`)
  }

  /**
   * Persist a session's model selection. Local CLI (`local-*`) routes bind
   * directly on the resolved live Agent after `resolveCallConfig` validation so
   * Bots never require `ctx.llm.listModels()` membership or overwrite `agentDefaultModel`.
   * Cloud/BYOK routes preserve C16-safe serialized `sessionController.selectModel`.
   */
  function selectSessionModel(sessionId, { provider, model, reasoningEffort }) {
    const run = selecting.then(async () => {
      const route = { provider, model, ...(reasoningEffort !== undefined ? { reasoningEffort } : {}) }
      const isLocal = typeof isLocalAgentRoute === 'function'
        ? isLocalAgentRoute(provider) === true
        : (typeof provider === 'string' && provider.startsWith('local-'))
      if (isLocal && typeof ctx.sessionController?.resolveAgent === 'function') {
        const resolvedAgent = await ctx.sessionController.resolveAgent(sessionId)
        if (resolvedAgent && typeof resolvedAgent === 'object' && 'error' in resolvedAgent && resolvedAgent.error) {
          throw resolvedAgent.error
        }
        const agent = resolvedAgent?.agent ?? resolvedAgent
        if (agent?.model && typeof agent.model.select === 'function') {
          const selected = { ...route }
          const svc = bridge()
          if (typeof svc?.resolveCallConfig === 'function') {
            await svc.resolveCallConfig(selected)
          }
          agent.model.select(selected)
          const selectionRecord = { requested: { ...route }, resolved: { ...selected } }
          const state = getState?.()
          if (state) {
            state.sessionModelSelections ??= {}
            state.sessionModelSelections[sessionId] = selectionRecord
          }
          return { selected: { ...selected }, selectionRecord }
        }
        if (typeof ctx.sessionController?.selectModel !== 'function') {
          throw new BotError('unavailable', `Cannot select local CLI model for session "${sessionId}".`)
        }
      }
      const defaults = defaultsService()
      const rawBefore = defaults?.currentSelection?.()
      const before = rawBefore && typeof rawBefore === 'object' ? { ...rawBefore } : undefined
      let result
      let threw = false
      try {
        result = await ctx.sessionController.selectModel({
          sessionId,
          provider,
          model,
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
        })
      } catch (err) {
        threw = true
        throw err
      } finally {
        const saved = result?.selected ?? route
        const shouldRestore = threw || !sameSelection(before, saved)
        if (before?.provider && before?.model && shouldRestore && typeof defaults?.saveSelection === 'function') {
          await defaults.saveSelection(before).catch(err => warn('omnimux-bots: failed to restore agentDefaultModel', err))
        }
      }
      const saved = result?.selected ?? route
      const selectionRecord = { requested: { ...route }, resolved: { ...saved } }
      const state = getState?.()
      if (state) {
        state.sessionModelSelections ??= {}
        state.sessionModelSelections[sessionId] = selectionRecord
      }
      return { ...(result ?? { selected: saved }), selectionRecord }
    })
    selecting = run.catch(() => {})
    return run
  }

  async function applyBotModel(bot, { sessions, sessionModelSelections } = {}) {
    const targetSessions = (sessions ?? ownChatSessions(bot)).filter(Boolean)
    if (!bot?.model) {
      delete bot.appliedModel
      delete bot.appliedEffort
      const defaultSel = defaultsService()?.currentSelection?.()
      if (defaultSel?.provider && defaultSel?.model && typeof ctx.sessionController?.selectModel === 'function') {
        for (const sessionId of targetSessions) {
          await selectSessionModel(sessionId, {
            provider: defaultSel.provider,
            model: defaultSel.model,
            ...(defaultSel.reasoningEffort !== undefined ? { reasoningEffort: defaultSel.reasoningEffort } : {}),
          }).catch(err => warn('omnimux-bots: failed to revert session model', err))
        }
      }
      const state = getState?.()
      for (const sessionId of targetSessions) {
        if (state?.sessionModelSelections) delete state.sessionModelSelections[sessionId]
        if (sessionModelSelections) delete sessionModelSelections[sessionId]
      }
      return { cleared: true, clearedSessionIds: targetSessions, selections: {} }
    }
    const route = splitModelRef(bot.model)
    if (!route) return undefined
    const selection = {
      ...route,
      ...(bot.effort ? { reasoningEffort: bot.effort } : {}),
    }
    const selections = {}
    for (const sessionId of targetSessions) {
      const res = await selectSessionModel(sessionId, selection)
      if (res?.selectionRecord) {
        selections[sessionId] = res.selectionRecord
        if (sessionModelSelections) sessionModelSelections[sessionId] = res.selectionRecord
      }
    }
    bot.appliedModel = bot.model
    if (bot.effort) bot.appliedEffort = bot.effort
    else delete bot.appliedEffort
    return {
      appliedModel: bot.appliedModel,
      ...(bot.appliedEffort ? { appliedEffort: bot.appliedEffort } : {}),
      selections,
    }
  }

  const isLocalProvider = (provider) => Boolean(
    provider && (isLocalAgentRoute?.(provider) === true || String(provider).startsWith('local-')),
  )

  function selectionFromModelEntry(entry) {
    if (!entry) return undefined
    const parsed = splitModelRef(entry.ref)
    const provider = entry.provider ?? parsed?.provider
    const model = entry.id ?? parsed?.model
    if (!provider || !model) return undefined
    return {
      provider,
      model,
      ...(entry.reasoning?.defaultEffort ? { reasoningEffort: entry.reasoning.defaultEffort } : {}),
    }
  }

  async function ensureVisionOrDefaultModel(sessionId) {
    if (!sessionId) return undefined
    let agent = ctx.agents?.get?.(sessionId)
    if (!agent && typeof ctx.sessionController?.resolveAgent === 'function') {
      const res = await ctx.sessionController.resolveAgent(sessionId).catch(() => undefined)
      agent = res?.agent
    }
    const current = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
    const hasSelectApi = typeof ctx.sessionController?.selectModel === 'function' || typeof agent?.model?.select === 'function'
    if (!hasSelectApi) return undefined

    const models = await listSelectableModels({ fresh: false, includeUnavailable: false }).catch(() => [])
    const nonLocalModels = models.filter((entry) => {
      const sel = selectionFromModelEntry(entry)
      return Boolean(sel && !isLocalProvider(sel.provider))
    })
    const visionModel = nonLocalModels.find(entry => Array.isArray(entry.inputModalities) && entry.inputModalities.includes('image'))
    const firstNonLocal = nonLocalModels[0]

    const currentIsLocal = isLocalProvider(current?.provider)
    const currentMeta = current?.provider && current?.model
      ? models.find((entry) => {
        const sel = selectionFromModelEntry(entry)
        return sel && sel.provider === current.provider && sel.model === current.model
      })
      : undefined
    const currentTextOnly = Boolean(
      currentMeta
      && Array.isArray(currentMeta.inputModalities)
      && !currentMeta.inputModalities.includes('image'),
    )

    let candidate
    if (!current?.provider || !current?.model) {
      candidate = selectionFromModelEntry(visionModel ?? firstNonLocal ?? models[0])
      if (!candidate) {
        const def = defaultsService()?.currentSelection?.()
        if (def?.provider && def?.model) {
          candidate = {
            provider: def.provider,
            model: def.model,
            ...(def.reasoningEffort !== undefined ? { reasoningEffort: def.reasoningEffort } : {}),
          }
        }
      }
    } else if ((currentIsLocal || currentTextOnly) && visionModel) {
      candidate = selectionFromModelEntry(visionModel)
    } else if (currentIsLocal && firstNonLocal) {
      candidate = selectionFromModelEntry(firstNonLocal)
    }

    if (!candidate || sameSelection(current, candidate)) return current
    if (typeof ctx.sessionController?.selectModel !== 'function' && typeof agent?.model?.select === 'function') {
      agent.model.select(candidate)
      return candidate
    }
    return selectSessionModel(sessionId, candidate).catch((err) => {
      warn(`omnimux-bots: could not ensure relay model for session "${sessionId}"`, err)
      return undefined
    })
  }

  async function sessionSupportsImages(sessionId, fallbackModelRef) {
    let agent = sessionId ? ctx.agents?.get?.(sessionId) : undefined
    if (!agent && sessionId && typeof ctx.sessionController?.resolveAgent === 'function') {
      const res = await ctx.sessionController.resolveAgent(sessionId).catch(() => undefined)
      agent = res?.agent ?? res
    }
    const current = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
    const recorded = sessionId ? getState?.()?.sessionModelSelections?.[sessionId]?.resolved : undefined
    const fallbackSel = fallbackModelRef ? splitModelRef(fallbackModelRef) : undefined
    const activeSel = (current?.provider && current?.model)
      ? current
      : ((recorded?.provider && recorded?.model)
          ? recorded
          : ((fallbackSel?.provider && fallbackSel?.model) ? fallbackSel : defaultsService()?.currentSelection?.()))

    const models = await listSelectableModels({ fresh: false, includeUnavailable: true }).catch(() => [])
    if (!Array.isArray(models) || models.length === 0) return undefined

    let match
    if (activeSel?.provider && activeSel?.model) {
      match = models.find((entry) => {
        const sel = selectionFromModelEntry(entry)
        return Boolean(sel && sel.provider === activeSel.provider && sel.model === activeSel.model)
      })
    } else if (fallbackModelRef) {
      const rawRef = String(fallbackModelRef).trim()
      match = models.find((entry) => {
        const sel = selectionFromModelEntry(entry)
        return entry?.id === rawRef || sel?.model === rawRef
      })
    }
    if (!match || !Array.isArray(match.inputModalities)) return undefined
    return match.inputModalities.includes('image')
  }

  async function validateAgentPreset(presetId) {
    const presets = presetsService()
    const prompt = ctx.get?.('systemPrompt') ?? ctx.systemPrompt
    if (typeof presets?.acquireScope !== 'function' || typeof prompt?.assemble !== 'function') {
      return { fits: true, unverified: true }
    }
    let lease
    try {
      lease = await presets.acquireScope(presetId)
      const assembly = await prompt.assemble({ scope: lease.key })
      const kept = (assembly?.sections ?? []).some(section => section?.name === BOT_IDENTITY_SECTION)
      return kept
        ? { fits: true }
        : { fits: false, reason: `Agent preset "${presetId}" replaces ${BOT_IDENTITY_SECTION}.` }
    } catch (error) {
      warn(`omnimux-bots: could not verify agent preset "${presetId}"`, error)
      return { fits: false, reason: `Could not verify agent preset "${presetId}".` }
    } finally {
      try {
        await lease?.[Symbol.asyncDispose]?.()
        if (typeof lease?.release === 'function') await lease.release()
      } catch (error) {
        warn(`omnimux-bots: failed to release preset scope for "${presetId}"`, error)
      }
    }
  }

  async function checkAgentPreset(presetId) {
    if (presetId === undefined) return undefined
    if (presetId === null || presetId === '') return null
    const clean = String(presetId).trim()
    const presets = presetsService()
    if (typeof presets?.list === 'function') {
      const rows = await presets.list()
      const row = Array.isArray(rows) ? rows.find(item => item?.id === clean) : undefined
      if (!row) throw new BotError('not-found', `Agent preset "${clean}" is not available.`)
      if (row.broken !== undefined) throw new BotError('invalid', `Agent preset "${clean}" cannot run: ${row.broken}`)
    }
    const fit = await validateAgentPreset(clean)
    if (!fit.fits) throw new BotError('invalid', fit.reason)
    return clean
  }

  async function listAgentPresets({ fit = false } = {}) {
    const presets = presetsService()
    if (!presets || typeof presets.list !== 'function') return []
    const rows = (await presets.list())
      .filter(row => typeof row?.id === 'string' && row.id !== '')
      .map(row => ({
        id: row.id,
        ...(typeof row.name === 'string' && row.name ? { name: row.name } : {}),
        ...(typeof row.description === 'string' && row.description ? { description: row.description } : {}),
        ...(row.broken === undefined ? {} : { broken: String(row.broken) }),
      }))
    if (!fit) return rows
    return Promise.all(rows.map(async (row) => {
      if (row.broken !== undefined) return row
      const checked = await validateAgentPreset(row.id)
      return checked.fits ? row : { ...row, broken: checked.reason }
    }))
  }

  function listPermissionPresets() {
    const service = permService()
    if (!service) return { options: [], defaultPreset: undefined }
    let rawOptions = []
    let defaultPreset = service.defaultPreset
    if (typeof service.catalog === 'function') {
      const catalog = service.catalog()
      rawOptions = Array.isArray(catalog?.options) ? catalog.options : []
      defaultPreset = catalog?.defaultPreset ?? defaultPreset
    } else if (Array.isArray(service.names)) {
      rawOptions = service.names.map(value => ({ value, name: value }))
    }
    const choices = rawOptions.filter(opt => opt && opt.value !== SESSION_ONLY_PERMISSION && opt.value !== 'review')
    if (reviewAvailable()) {
      choices.push({
        value: 'review',
        name: 'Review for me',
        description: 'Workspace sandbox with approval prompts on uncertain actions.',
      })
    }
    let defaultPresetName
    if (defaultPreset) {
      const matched = choices.find(opt => opt?.value === defaultPreset)
        ?? rawOptions.find(opt => opt?.value === defaultPreset)
      defaultPresetName = matched?.name || undefined
      if (!defaultPresetName && typeof service.resolve === 'function') {
        try {
          defaultPresetName = service.resolve(defaultPreset)?.name || undefined
        } catch (err) {
          warn(`omnimux-bots: could not resolve default permission preset "${defaultPreset}"`, err)
        }
      }
      if (!defaultPresetName) defaultPresetName = defaultPreset
    }
    return { options: choices, defaultPreset, ...(defaultPresetName ? { defaultPresetName } : {}) }
  }

  function isNeverApprovalPreset(name) {
    const clean = String(name ?? '').trim()
    if (!clean) return false
    if (clean === 'danger-full-access' || clean === 'never') return true
    const service = permService()
    if (typeof service?.resolve === 'function') {
      try {
        const resolved = service.resolve(clean)
        if (resolved && typeof resolved === 'object' && resolved.approval === 'never') {
          return true
        }
      } catch (err) {
        warn(`omnimux-bots: could not resolve permission preset "${clean}"`, err)
      }
    }
    if (typeof service?.catalog === 'function') {
      try {
        const options = service.catalog()?.options
        if (Array.isArray(options)) {
          const hit = options.find(opt => opt?.value === clean)
          if (hit?.approval === 'never') return true
        }
      } catch (err) {
        warn('omnimux-bots: could not inspect permission catalog', err)
      }
    }
    return false
  }

  function validatePermissionPreset(name, { actor, isPrivate = false } = {}) {
    if (actor !== undefined && actor !== 'user') {
      throw new BotError('forbidden', 'Only the user can change Bot permission settings.')
    }
    if (name === null) return null
    const wanted = String(name ?? '').trim()
    if (!wanted) throw new BotError('invalid', 'Permission preset cannot be empty.')
    if (wanted === SESSION_ONLY_PERMISSION) {
      throw new BotError('invalid', 'Auto review applies to one Session only and cannot be a Bot permission.')
    }
    if (isPrivate && isNeverApprovalPreset(wanted)) {
      throw new BotError('forbidden', 'Private Bots cannot use a permission preset that disables approval prompts.')
    }
    if (wanted === 'review') {
      if (!reviewAvailable()) throw new BotError('unavailable', 'Approval review is unavailable in this DeepSeek Harness.')
      return wanted
    }
    const service = permService()
    if (!service) throw new BotError('unavailable', 'Permission presets are unavailable in this DeepSeek Harness.')
    if (typeof service.resolve === 'function') {
      service.resolve(wanted)
    } else if (Array.isArray(service.names) && !service.names.includes(wanted)) {
      throw new BotError('not-found', `Unknown permission preset "${wanted}".`)
    }
    if (isPrivate && isNeverApprovalPreset(wanted)) {
      throw new BotError('forbidden', 'Private Bots cannot use a permission preset that disables approval prompts.')
    }
    return wanted
  }

  function supportsPreset(service, name) {
    if (!service || typeof service.set !== 'function') return false
    if (Array.isArray(service.names)) return service.names.includes(name)
    if (typeof service.resolve === 'function') {
      try {
        service.resolve(name)
        return true
      } catch {
        return false
      }
    }
    return false
  }

  async function applyPermission(bot, sessionId, room) {
    if (!sessionId) return undefined
    const service = permService()
    const approval = approvalService()
    const sandbox = sandboxPolicy()
    const isPrivate = bot?.private === true
    const roomPerm = room?.permission && room.permission !== 'default' ? room.permission : undefined
    let effective = roomPerm ?? bot?.permission
    if (!effective) {
      try {
        effective = listPermissionPresets().defaultPreset
      } catch (err) {
        warn('omnimux-bots: could not read default permission preset', err)
        effective = undefined
      }
    }
    if (!effective && room?.permission === 'default' && supportsPreset(service, 'default')) {
      effective = 'default'
    }
    if (!isPrivate && (!effective || effective === SESSION_ONLY_PERMISSION)) return undefined
    let agent = ctx.agents?.get?.(sessionId)
    if (!agent && typeof ctx.sessionController?.resolveAgent === 'function') {
      const res = await ctx.sessionController.resolveAgent(sessionId).catch(() => undefined)
      agent = res?.agent
    }
    if (!agent?.session) return undefined
    if (isPrivate && (!effective || effective === SESSION_ONLY_PERMISSION || isNeverApprovalPreset(effective))) {
      if (typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, 'workspace-write')
      } else if (supportsPreset(service, 'workspace-write')) {
        service.set(agent.session, 'workspace-write')
      } else if (supportsPreset(service, 'ask')) {
        service.set(agent.session, 'ask')
      }
      if (typeof approval?.setPolicy === 'function') {
        approval.setPolicy(agent, 'ask')
      }
      return effective && isNeverApprovalPreset(effective) ? 'workspace-write' : 'ask'
    }
    if (effective === 'review') {
      if (!reviewAvailable()) throw new BotError('unavailable', 'Approval review is unavailable.')
      if (typeof sandbox?.setMode === 'function') {
        sandbox.setMode(agent.session, 'workspace-write')
      } else if (supportsPreset(service, 'workspace-write')) {
        service.set(agent.session, 'workspace-write')
      } else if (supportsPreset(service, 'ask')) {
        service.set(agent.session, 'ask')
      } else if (typeof service?.set === 'function') {
        service.set(agent.session, 'workspace-write')
      }
      approval.setPolicy(agent, 'ask')
      return 'review'
    }
    let applied
    if (typeof service?.set === 'function' && effective) {
      service.set(agent.session, effective)
      applied = effective
    }
    if (isPrivate && typeof approval?.setPolicy === 'function') {
      const override = typeof approval.overrideOf === 'function' ? approval.overrideOf(agent.session) : undefined
      const cfgPolicy = approval.config?.policy
      if (override === 'never' || (override === undefined && cfgPolicy === 'never')) {
        approval.setPolicy(agent, 'ask')
      }
    }
    return applied
  }

  function assertUserOnlyConfigPatch(patch, actor) {
    const isBotActor = actor !== undefined && actor !== 'user'
    if (!isBotActor || !patch || typeof patch !== 'object') return
    if (patch.permission !== undefined) {
      throw new BotError('forbidden', 'Only the user can change approval and sandbox permissions.')
    }
    if (patch.agentPreset !== undefined) {
      throw new BotError('forbidden', 'Only the user can choose the agent preset of a Bot.')
    }
    if (patch.private !== undefined) {
      throw new BotError('forbidden', 'Only the user can change Bot privacy mode.')
    }
  }

  return Object.freeze({
    listSelectableModels,
    resolveModel,
    resolveEffort,
    selectSessionModel,
    applyBotModel,
    ensureVisionOrDefaultModel,
    sessionSupportsImages,
    validateAgentPreset,
    checkAgentPreset,
    listAgentPresets,
    listPermissionPresets,
    isNeverApprovalPreset,
    validatePermissionPreset,
    applyPermission,
    assertUserOnlyConfigPatch,
  })
}
