import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { sendJson, readJsonBody } from '../auth/http-routes.js'
import { assertLocalWrite, readOriginHeaders } from '../apps/origin.js'
import { requestRejection } from '../host/request-authorization.js'
import { findDescriptor } from '../catalog/composer-sync.js'
import { resolveScenarioBindings } from '../settings/runtime-mode.js'
import { getAgentCliCatalog, isSafeAgentModel, scanLocalAgents, probeLocalAgent, resolveBinPath } from './local.js'
import { probeAgentAuth, launchAgentLogin } from './auth.js'
import { KNOWN_AGENTS, getKnownAgent, getAcpAgent } from './cli-registry.js'
import { cliChatConnectionPatch, hasAcpChatAuthorization, isCliChatEnabled } from './cli-chat-settings.js'
import { createUpdateChecker, runAgentUpdate, detectInstallShape } from './updates.js'
import {
  inspectLocalCliCredential,
  readLocalCliOAuthGrant,
  subscriptionSpecFor,
} from './cli-credential-import.js'
import {
  activateSubscriptionRoute,
  deactivateSubscriptionRoute,
  findDefaultModelEntry,
  hasStoredSubscriptionRecord,
  listLiveProviderModels,
  pickSubscriptionModel,
  readPiAiProviderProfile,
  saveSubscriptionDefault,
} from './llm-route-sync.js'
import { createAgentOAuthManager } from './oauth-session.js'

const NAMESPACE = 'omnimux'
const COMPOSER_CATALOG_RETRIES = [0, 30, 150, 400, 800, 1000]

function sendConnectionError(res, result) {
  const statuses = {
    'composer-models-unavailable': 503,
    'composer-model-unavailable': 422,
    'composer-default-unavailable': 503,
    'cli-models-not-registered': 503,
    'cli-models-unavailable': 422,
    'authorization-required': 409,
    'api-key-route-exists': 409,
    'credential-missing': 409,
    'runtime-settings-conflict': 409,
  }
  sendJson(res, statuses[result.error] ?? 500, { ok: false, error: result.error, providerId: result.providerId })
}

function assertLocal(req, res) {
  try {
    assertLocalWrite({
      ...readOriginHeaders(req),
      host: req.headers?.host,
      secure: Boolean(req.socket?.encrypted),
    }, { rejectSameSite: true })
    return true
  } catch {
    sendJson(res, 403, { error: 'not-local' })
    return false
  }
}

function sameCliAccount(stored, imported) {
  const current = stored?.kind === 'grant' ? stored.payload : null
  const next = imported?.payload
  if (!current || !next) return false
  if (current.accountId && next.accountId) return current.accountId === next.accountId
  return ['access', 'refresh'].some((field) => typeof current[field] === 'string'
    && current[field] && current[field] === next[field])
}

function requireSameCliAccount(before, after) {
  if (!after?.ok || !sameCliAccount(before?.grant, after.grant)) {
    throw Object.assign(new Error('cli-account-changed'), { status: 409 })
  }
  return after.grant
}

function methodNotAllowed(req, res, expected) {
  const method = (req.method || 'GET').toUpperCase()
  if (method === 'OPTIONS') {
    sendJson(res, 204, {})
    return true
  }
  if (method !== expected) {
    sendJson(res, 404, { error: 'not found' })
    return true
  }
  return false
}

async function readId(req) {
  const body = await readJsonBody(req)
  return body && typeof body.id === 'string' ? body.id.trim() : ''
}

async function restoreAgentTextBinding(settings, previous, applied, agentId, source) {
  const bindingPaths = [
    ['runtimeAgentId'], ['runtimeAgentModel'], ['runtimeAgentVerified'], ['runtimeAgentUseCli'],
    ['runtimeAgentSetupPending'], ['scenarioBindings', 'text', 'channel'],
  ]
    .filter(([key]) => Object.hasOwn(applied, key))
  const sourcePath = ['cliCatalogSources', agentId]
  const settingAt = (value, path) => path.reduce((field, key) => field?.[key], value)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const latest = findDescriptor(settings.describe(), NAMESPACE)
    if (!latest) throw new Error('settings-unavailable')
    const stillApplied = (path) => isDeepStrictEqual(settingAt(latest.value, path), settingAt(applied, path))
    const paths = bindingPaths.every(stillApplied) ? [...bindingPaths] : []
    if (source !== undefined && stillApplied(sourcePath)) paths.push(sourcePath)
    const ops = paths.map((path) => {
      const value = settingAt(previous, path)
      return value === undefined ? { op: 'unset', path } : { op: 'set', path, value }
    })
    if (!ops.length) return
    try {
      await settings.mutate(NAMESPACE, ops, latest.revision)
      return
    } catch (error) {
      if (error?.code !== 'SETTINGS_CONFLICT' || attempt > 0) throw error
    }
  }
}

async function bindAgentTextSettings(settings, agentId, model = '', { source, expectedRevision, composerOnly = false, onboarding = false, signal } = {}) {
  if (!settings || typeof settings.describe !== 'function' || typeof settings.update !== 'function') {
    return false
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal?.throwIfAborted()
    const descriptor = findDescriptor(settings.describe(), NAMESPACE)
    if (!descriptor) return false
    if (expectedRevision !== undefined && descriptor.revision !== expectedRevision) {
      throw Object.assign(new Error('runtime-settings-conflict'), { status: 409 })
    }
    const current = descriptor.value ?? (typeof settings.get === 'function' ? await settings.get(NAMESPACE) : {}) ?? {}
    const currentBindings = resolveScenarioBindings(current)
    const cleanModel = typeof model === 'string' ? model.trim() : ''
    const switchingAgent = current.runtimeAgentId !== agentId
    const nextModel = cleanModel || (switchingAgent ? '' : String(current.runtimeAgentModel || '').trim())
    const acp = getAcpAgent(agentId)
    if (
      (composerOnly || (!switchingAgent
        && current.runtimeAgentVerified === true
        && current.runtimeAgentUseCli !== true
        && Boolean(current.runtimeAgentSetupPending) === onboarding
        && currentBindings.text?.channel === 'agent'
        && String(current.runtimeAgentModel || '').trim() === nextModel))
      && (!acp || isCliChatEnabled(current, agentId))
      && (source === undefined || current.cliCatalogSources?.[agentId] === source)
    ) {
      return () => {}
    }
    const patch = {
      ...(!composerOnly ? {
        runtimeAgentId: agentId,
        runtimeAgentVerified: true,
        runtimeAgentUseCli: false,
        ...(onboarding || current.runtimeAgentSetupPending === true ? { runtimeAgentSetupPending: onboarding } : {}),
        scenarioBindings: { ...currentBindings, text: { channel: 'agent' } },
        runtimeAgentModel: nextModel,
      } : {}),
      ...(acp ? cliChatConnectionPatch(current, agentId, true) : {}),
      ...(source === undefined ? {} : { cliCatalogSources: { ...current.cliCatalogSources, [agentId]: source } }),
    }
    try {
      signal?.throwIfAborted()
      await settings.update(NAMESPACE, patch, descriptor.revision)
      return ({ preserveSource = false } = {}) => restoreAgentTextBinding(
        settings, descriptor.user ?? current, patch, agentId, preserveSource ? undefined : source,
      )
    } catch (error) {
      if (error?.code === 'SETTINGS_CONFLICT') {
        if (expectedRevision === undefined && attempt === 0) continue
        throw Object.assign(new Error('runtime-settings-conflict'), { status: 409 })
      }
      throw error
    }
  }
  return false
}

function availableOAuthMethodsFor(spec, authorization) {
  if (!spec) return []
  if (!authorization || typeof authorization.begin !== 'function') return []
  if (typeof authorization.describe === 'function') {
    try {
      const entry = authorization.describe(spec.recordKey)
      if (!entry || !Array.isArray(entry.methods) || !entry.methods.some((item) => item?.id === 'oauth')) {
        return []
      }
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] authorization.describe failed:', error?.message || 'error')
      return []
    }
  }
  return [...spec.oauthMethods]
}

/**
 * Local agent discovery, sign-in state, version state, and Route 1 (native
 * OAuth via `ctx.authorization`) + Route 2 (read-only local CLI credential
 * reuse) subscription orchestration.
 * @param {{ register: (route: { kind: string, path: string, handler: Function }) => () => void }} webServer
 * @param {{
 *   settings?: any,
 *   getSettings?: () => any,
 *   configEditor?: any,
 *   getConfigEditor?: () => any,
 *   credentials?: any,
 *   getCredentials?: () => any,
 *   authorization?: any,
 *   getAuthorization?: () => any,
 *   llm?: any,
 *   getLlm?: () => any,
 *   getComposerCatalog?: () => Promise<{ default?: { provider?: string, model?: string }, groups: Array<{ id: string, models: Array<{ id: string, name: string }> }> }> | undefined,
 *   getComposerLlm?: () => any,
 *   getComposerDefaultEditor?: () => any,
 *   onComposerSelection?: (listener: () => void) => () => void,
 *   agentDefaultModel?: any,
 *   getAgentDefaultModel?: () => any,
 *   hubEvents?: any,
 *   scan?: (options?: { refresh?: boolean }) => Promise<Array<object>>,
 *   probe?: (bin: string) => Promise<{ installed: boolean, version: string }>,
 *   authProbe?: (id: string) => Promise<{ state: string, method: string }>,
 *   probeModels?: (id: string, options?: { refresh?: boolean }) => Promise<Array<{ id: string, name?: string }>>,
 *   inspectCliCredential?: (id: string, options?: object) => object,
 *   readCliGrant?: (id: string, options?: object) => object,
 *   updateCheck?: (agents: Array<object>, options?: { refresh?: boolean }) => Promise<object>,
 *   login?: (id: string) => Promise<object>,
 *   update?: (id: string, options: { shape: string }) => Promise<object>,
 *   installShape?: (agent: object) => string,
 * }} deps
 */
export function registerAgentRoutes(webServer, deps = {}) {
  const getSettings = () => (typeof deps.getSettings === 'function' ? deps.getSettings() : deps.settings)
  const getConfigEditor = () => (typeof deps.getConfigEditor === 'function' ? deps.getConfigEditor() : deps.configEditor)
  const getCredentials = () => (typeof deps.getCredentials === 'function' ? deps.getCredentials() : deps.credentials)
  const getAuthorization = () => (typeof deps.getAuthorization === 'function' ? deps.getAuthorization() : deps.authorization)
  const getLlm = () => (typeof deps.getLlm === 'function' ? deps.getLlm() : deps.llm)
  const getAgentDefaultModel = () => (typeof deps.getAgentDefaultModel === 'function' ? deps.getAgentDefaultModel() : deps.agentDefaultModel)
  const readComposerCatalog = () => deps.getComposerCatalog?.()
  let composerDefaultRevision = 0
  const stopComposerSelection = deps.onComposerSelection?.(() => { composerDefaultRevision++ })

  function captureComposerDefault(setAsDefault) {
    if (setAsDefault === false) return undefined
    const entry = findDefaultModelEntry(deps.getComposerDefaultEditor?.())
    const descriptor = entry ? findDescriptor(getSettings()?.describe?.(), entry.options.id) : null
    return {
      revision: composerDefaultRevision,
      selection: getAgentDefaultModel()?.currentSelection?.(),
      profileRevision: descriptor?.revision,
    }
  }

  async function readSelectableModels(providerId, signal) {
    if (typeof deps.getComposerLlm === 'function') {
      const llm = deps.getComposerLlm()
      if (!llm) return []
      // SessionController uses these same registry checks for every catalog group.
      const models = await llm.listModels(providerId)
      await Promise.all(models.map(({ id }) => llm.resolveModelInfo(providerId, id, signal)))
      return models
    }
    const catalog = await readComposerCatalog()
    return catalog?.groups?.find((group) => group.id === providerId)?.models ?? []
  }

  async function composerState(providerId, read = readComposerCatalog) {
    try {
      const catalog = await read()
      const liveModels = (catalog?.groups?.find((group) => group.id === providerId)?.models ?? [])
        .map((model) => model?.id).filter((id) => typeof id === 'string' && id.trim())
      const isChatDefault = catalog?.default?.provider === providerId && liveModels.includes(catalog.default.model)
      return { liveModels, isChatDefault }
    } catch {
      return { liveModels: [], isChatDefault: false }
    }
  }

  async function finishComposerConnection(agentId, activated, {
    defaultChange, matchModels = false, composerOnly = false, onboarding = false, requestedModel = '', signal, beginCommit,
  } = {}) {
    if (!activated.ok) return activated
    signal?.throwIfAborted()
    const { providerId } = activated
    deps.notifyLlmModelsUpdated?.(providerId)
    const timeout = new AbortController()
    const waitSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
    let models
    try {
      const expected = matchModels ? activated.models.map((id) => ({ id })) : undefined
      const composerModels = { listModels: (id) => readSelectableModels(id, waitSignal) }
      models = await Promise.race([
        listLiveProviderModels(composerModels, providerId, expected, { retryDelays: COMPOSER_CATALOG_RETRIES, signal: waitSignal }),
        delay(4000, [], { signal: waitSignal }),
      ])
    } finally {
      timeout.abort()
    }
    signal?.throwIfAborted()
    const spec = subscriptionSpecFor(agentId)
    if (spec) {
      const profile = readPiAiProviderProfile(getSettings(), getConfigEditor(), providerId)
      if (profile?.apiKeyEnv) return { ok: false, error: 'api-key-route-exists', providerId }
      if (!profile) return { ok: false, error: 'composer-models-unavailable', providerId }
      if (!(await hasStoredSubscriptionRecord(getCredentials(), spec.recordKey))) {
        return { ok: false, error: 'credential-missing', providerId }
      }
    } else if (getAcpAgent(agentId)
      && !isCliChatEnabled(findDescriptor(getSettings()?.describe?.(), NAMESPACE)?.value, agentId)) {
      return { ok: false, error: 'runtime-settings-conflict', providerId }
    }
    signal?.throwIfAborted()
    if (!models.length) return { ok: false, error: 'composer-models-unavailable', providerId }
    const explicitModel = composerOnly || onboarding ? requestedModel : ''
    if (explicitModel && !models.some(({ id }) => id === explicitModel)) {
      return { ok: false, error: 'composer-model-unavailable', providerId }
    }
    const preserveDefault = composerOnly && !explicitModel
    const defaults = defaultChange || preserveDefault ? getAgentDefaultModel() : undefined
    const current = defaults?.currentSelection?.()
    const preferred = explicitModel || (preserveDefault && current?.provider === providerId ? current.model : activated.defaultModel)
    const result = { ...activated, models: models.map((item) => item.id), defaultModel: pickSubscriptionModel(spec, models, preferred) }
    if (defaultChange) {
      if (defaultChange.revision !== composerDefaultRevision || !isDeepStrictEqual(defaultChange.selection, current)) {
        return { ok: false, error: 'runtime-settings-conflict', providerId }
      }
      beginCommit?.()
      const commitRevision = ++composerDefaultRevision
      try {
        if (!(await saveSubscriptionDefault(defaults, result, {
          editor: deps.getComposerDefaultEditor?.(), settings: getSettings(),
          expectedSelection: defaultChange.selection, expectedRevision: defaultChange.profileRevision,
          hasNewerSelection: () => composerDefaultRevision !== commitRevision,
        }))) {
          return { ok: false, error: 'composer-default-unavailable', providerId }
        }
      } catch (error) {
        if (error?.code === 'SETTINGS_CONFLICT') return { ok: false, error: 'runtime-settings-conflict', providerId }
        throw error
      }
    }
    void Promise.resolve()
      .then(() => deps.refreshLiveLlmSnapshot?.())
      .then(() => deps.hubEvents?.emit?.({ type: 'omnimux:model-catalog-updated' }))
      .catch(() => console.warn('[omnimux] model catalog refresh failed after connection'))
    return result
  }

  const scan = typeof deps.scan === 'function'
    ? deps.scan
    : (options = {}) => scanLocalAgents(undefined, options)
  const probe = (agent) => typeof deps.probe === 'function' ? deps.probe(agent.bin) : probeLocalAgent(agent.id)
  const authProbe = typeof deps.authProbe === 'function' ? deps.authProbe : probeAgentAuth
  const probeModels = deps.probeModels ?? getAgentCliCatalog
  const inspectCli = typeof deps.inspectCliCredential === 'function'
    ? deps.inspectCliCredential
    : (id, options) => inspectLocalCliCredential(id, options)
  const readCliGrant = typeof deps.readCliGrant === 'function'
    ? deps.readCliGrant
    : (id, options) => readLocalCliOAuthGrant(id, options)
  const checker = createUpdateChecker()
  const updateCheck = typeof deps.updateCheck === 'function' ? deps.updateCheck : (agents, options) => checker.check(agents, options)
  const login = typeof deps.login === 'function' ? deps.login : (id) => launchAgentLogin(id)
  const update = typeof deps.update === 'function' ? deps.update : (id, options) => runAgentUpdate(id, options)
  const installShape = typeof deps.installShape === 'function'
    ? deps.installShape
    : (agent) => detectInstallShape(resolveBinPath(agent.bin))
  const updating = new Set()
  const connectionMutations = new Map()
  const latestCatalogScans = new Map()
  function withConnectionMutation(id, mutate) {
    const next = (connectionMutations.get(id) ?? Promise.resolve()).then(mutate, mutate)
    connectionMutations.set(id, next)
    return next.finally(() => {
      if (connectionMutations.get(id) === next) connectionMutations.delete(id)
    })
  }

  const oauthManager = createAgentOAuthManager({
    getAuthorization,
    hubEvents: deps.hubEvents,
    onAuthorized: ({ agentId, model, composerOnly, onboarding, defaultChange, signal, beginCommit }) => withConnectionMutation(agentId, async () => {
      latestCatalogScans.delete(agentId)
      const settings = getSettings()
      const configEditor = getConfigEditor()
      const credentials = getCredentials()
      const llm = getLlm()
      const activated = await activateSubscriptionRoute({
        settings,
        configEditor,
        credentials,
        llm,
        agentId,
        preferredModel: model,
        signal,
        async onReady(defaultModel) {
          const rollback = await bindAgentTextSettings(settings, agentId, defaultModel, { source: 'oauth', composerOnly, onboarding, signal })
          if (!rollback) throw Object.assign(new Error('settings-unavailable'), { status: 503 })
          return rollback
        },
      })
      return finishComposerConnection(agentId, activated, {
        defaultChange, signal, beginCommit, composerOnly, onboarding, requestedModel: model,
      })
    }),
  })

  /** Sign-in state is only asked of CLIs that are actually installed; subscription status is always reported. */
  async function withAuthAndSubscription(rows, catalogScans) {
    const settings = getSettings()
    const configEditor = getConfigEditor()
    const credentials = getCredentials()
    const authorization = getAuthorization()
    const llm = getLlm()
    let cliComposerCatalog
    const readCliComposerCatalog = () => (cliComposerCatalog ??= Promise.resolve().then(readComposerCatalog))

    return Promise.all(rows.map(async (row) => {
      const { modelEntries, cliAuthState, ...scanRow } = row
      const agent = getKnownAgent(row?.id)
      const acp = getAcpAgent(agent?.id)
      const loginSupported = Boolean(agent && agent.login)
      let auth = { state: 'unknown', method: 'none', loginSupported }
      if (agent && row?.installed === true) {
        let probed = null
        try {
          probed = cliAuthState ? { state: cliAuthState, method: 'acp' } : await authProbe(agent.id)
        } catch {
          probed = null
        }
        auth = {
          state: typeof probed?.state === 'string' ? probed.state : 'unknown',
          method: typeof probed?.method === 'string' ? probed.method : 'none',
          loginSupported,
        }
      }

      const cliAuthorized = !acp || hasAcpChatAuthorization(acp, auth)
      const cliModels = cliAuthorized ? row.models : []
      const cliModelsSource = cliAuthorized ? row.modelsSource : 'unavailable'
      const cliCatalog = row.installed === true ? { cliModels, cliModelsSource } : {}
      const spec = agent ? subscriptionSpecFor(agent.id) : null
      if (!spec) {
        const cliReady = acp && row.installed && cliModels?.length > 0
        const routeConfigured = acp
          ? isCliChatEnabled(findDescriptor(settings?.describe?.(), NAMESPACE)?.value, agent.id)
          : false
        const locallyAvailable = acp && row.installed && cliAuthorized
        const { liveModels, isChatDefault } = routeConfigured && locallyAvailable
          ? await composerState(acp.providerId, readCliComposerCatalog)
          : { liveModels: [], isChatDefault: false }
        return {
          ...scanRow,
          ...cliCatalog,
          ...(!cliAuthorized ? { models: cliModels, modelsSource: cliModelsSource } : {}),
          ...(routeConfigured ? { models: liveModels, modelsSource: liveModels.length ? 'live' : 'unavailable' } : {}),
          auth: cliReady && acp.allowUnverifiedAuth
            ? { state: 'signed-in', method: 'acp', loginSupported }
            : auth,
          subscription: {
            supported: false,
            ...(acp ? { usesLocalCli: true } : {}),
            providerId: routeConfigured ? acp.providerId : '',
            connected: liveModels.length > 0,
            routeConfigured,
            isChatDefault,
            credentialStored: false,
            oauthMethods: [],
            cliImport: { supported: false, importable: false, source: 'none', reason: 'unsupported' },
            liveModels,
            activeOAuth: null,
          },
        }
      }

      const credentialStored = await hasStoredSubscriptionRecord(credentials, spec.recordKey)
      const cliOwned = findDescriptor(settings?.describe?.(), NAMESPACE)?.value?.cliCatalogSources?.[agent.id] === 'cli'
      const catalogScan = catalogScans.get(agent.id)
      if (cliOwned && credentialStored) {
        const changed = await withConnectionMutation(agent.id, async () => {
          const active = findDescriptor(settings?.describe?.(), NAMESPACE)?.value?.cliCatalogSources?.[agent.id] === 'cli'
          if (!active) return false
          const cli = readCliGrant(agent.id, { cliSignedIn: auth.state === 'signed-in' })
          const matchedAccount = cli?.ok && sameCliAccount(await credentials?.readRecord?.(spec.recordKey), cli.grant)
          if (catalogScan && latestCatalogScans.get(agent.id) !== catalogScan.token) return false
          if (!catalogScan && row.installed && matchedAccount) return false
          const profile = readPiAiProviderProfile(settings, configEditor, spec.providerId)
          if (profile?.apiKeyEnv) return false
          // Opening Settings can withdraw an invalid link. Only a matching, current rescan publishes new models.
          const models = row.installed && matchedAccount && sameCliAccount(catalogScan?.grant, cli.grant)
            ? (modelEntries ?? (row.models ?? []).map((id) => ({ id })))
            : []
          if (!models.length) {
            if (!profile) return false
            const removed = await deactivateSubscriptionRoute({ settings, configEditor, credentials, agentId: agent.id, deleteCredential: false })
            return removed.ok && removed.routeRemoved
          }
          if (isDeepStrictEqual(readPiAiProviderProfile(settings, configEditor, spec.providerId, { layer: 'stored' })?.models, models)) {
            return false
          }
          const updated = await activateSubscriptionRoute({ settings, configEditor, credentials, llm, agentId: agent.id, cliModels: models })
          return updated.ok
        })
        if (changed) {
          await deps.refreshLiveLlmSnapshot?.()
          deps.hubEvents?.emit?.({ type: 'omnimux:model-catalog-updated' })
        }
      }
      const routeProfile = readPiAiProviderProfile(settings, configEditor, spec.providerId)
      const hasExplicitApiKey = Boolean(routeProfile && typeof routeProfile.apiKeyEnv === 'string' && routeProfile.apiKeyEnv.trim())
      const routeConfigured = Boolean(credentialStored && routeProfile && !hasExplicitApiKey)
      const replaceCliModels = routeConfigured || (credentialStored && cliOwned && !hasExplicitApiKey)
      const { liveModels, isChatDefault } = routeConfigured ? await composerState(spec.providerId) : { liveModels: [], isChatDefault: false }
      const oauthMethods = availableOAuthMethodsFor(spec, authorization)
      const cliImport = credentials || deps.inspectCliCredential
        ? inspectCli(agent.id, { cliSignedIn: auth.state === 'signed-in' })
        : { supported: true, importable: false, source: 'none', reason: 'missing' }
      const activeOAuth = oauthManager.status({ agentId: agent.id })

      return {
        ...scanRow,
        ...cliCatalog,
        ...(replaceCliModels ? { models: liveModels, modelsSource: liveModels.length ? 'live' : 'unavailable' } : {}),
        auth,
        subscription: {
          supported: true,
          providerId: spec.providerId,
          connected: liveModels.length > 0,
          isChatDefault,
          credentialStored,
          oauthMethods,
          cliImport,
          liveModels,
          activeOAuth,
        },
      }
    }))
  }

  const authorize = (req, res, peer) => {
    if (!assertLocal(req, res)) return false
    const rejection = requestRejection(req, deps.getConnection, peer)
    if (rejection !== undefined) {
      sendJson(res, rejection, { ok: false, error: rejection === 403 ? 'not-local' : 'request-denied' })
      return false
    }
    return true
  }

  const stopScan = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'GET')) return
      // A scan reveals what lives on this machine; same-origin + Host auth only.
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const refresh = url.searchParams.get('refresh') === '1'
        const catalogScans = new Map()
        if (refresh) {
          const token = Symbol()
          const sources = findDescriptor(getSettings()?.describe?.(), NAMESPACE)?.value?.cliCatalogSources
          for (const { id } of KNOWN_AGENTS) {
            if (sources?.[id] !== 'cli') continue
            latestCatalogScans.set(id, token)
            const before = readCliGrant(id, { cliSignedIn: false })
            catalogScans.set(id, { grant: before?.ok ? before.grant : null, token })
          }
        }
        const agents = await withAuthAndSubscription(await scan({ refresh }), catalogScans)
        for (const { auth, subscription } of agents) {
          if (subscription?.usesLocalCli && subscription.providerId
            && (refresh || (subscription.routeConfigured && auth.state === 'signed-out'))) {
            deps.notifyLlmModelsUpdated?.(subscription.providerId)
          }
        }
        sendJson(res, 200, { agents })
      } catch (error) {
        sendJson(res, 500, { error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopUpdates = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/updates',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'GET')) return
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const refresh = url.searchParams.get('refresh') === '1'
        const agents = await scan({ refresh, includeModels: false })
        const result = await updateCheck(agents, { refresh })
        sendJson(res, 200, {
          checkedAt: Number.isFinite(result?.checkedAt) ? result.checkedAt : Date.now(),
          updates: result && typeof result.updates === 'object' && result.updates ? result.updates : {},
        })
      } catch (error) {
        sendJson(res, 500, { error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopLogin = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/login',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const id = await readId(req)
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown-agent' })
          return
        }
        const info = await probe(agent)
        if (!info || info.installed !== true) {
          sendJson(res, 200, { ok: false, error: 'not-installed' })
          return
        }
        sendJson(res, 200, await login(agent.id))
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  // Route 2: Controlled one-way pull from allowlisted local CLI auth file into DSH ctx.credentials.
  const stopImportAuth = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/import-auth',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const id = typeof body?.id === 'string' ? body.id.trim() : ''
        const model = typeof body?.model === 'string' ? body.model.trim() : ''
        const composerOnly = body?.composerOnly === true
        const onboarding = body?.onboarding === true
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown-agent' })
          return
        }
        const spec = subscriptionSpecFor(agent.id)
        if (!spec) {
          sendJson(res, 400, { ok: false, error: 'unsupported-agent' })
          return
        }
        const defaultChange = captureComposerDefault(body?.setAsDefault)
        await withConnectionMutation(agent.id, async () => {
          const credentials = getCredentials()
          if (typeof credentials?.modifyRecord !== 'function' || typeof credentials.readRecord !== 'function') {
            sendJson(res, 503, { ok: false, error: 'credentials-unavailable' })
            return
          }

          const settings = getSettings()
          const configEditor = getConfigEditor()
          const existingProfile = readPiAiProviderProfile(settings, configEditor, spec.providerId)
          if (existingProfile && typeof existingProfile.apiKeyEnv === 'string' && existingProfile.apiKeyEnv.trim()) {
            sendJson(res, 409, { ok: false, error: 'api-key-route-exists', providerId: spec.providerId })
            return
          }
          latestCatalogScans.delete(agent.id)
          const previousGrant = await credentials.readRecord(spec.recordKey)

          let cliSignedIn = false
          try {
            const auth = await authProbe(agent.id)
            cliSignedIn = auth?.state === 'signed-in'
          } catch (error) {
            if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] import-auth pre-probe failed:', error?.message || 'error')
            cliSignedIn = false
          }
          const parsed = readCliGrant(agent.id, { cliSignedIn })
          if (!parsed || parsed.ok !== true || !parsed.grant) {
            sendJson(res, 200, {
              ok: false,
              error: typeof parsed?.reason === 'string' ? parsed.reason : 'missing',
              fallbackOAuth: availableOAuthMethodsFor(spec, getAuthorization()).length > 0,
            })
            return
          }

          const cliModels = await probeModels(agent.id, { refresh: true })
          if (!cliModels.length) {
            sendJson(res, 422, { ok: false, error: 'cli-models-unavailable' })
            return
          }
          const cliGrant = requireSameCliAccount(parsed, readCliGrant(agent.id, { cliSignedIn }))
          const prepared = await activateSubscriptionRoute({
            settings,
            configEditor,
            credentials,
            llm: getLlm(),
            agentId: agent.id,
            preferredModel: model,
            cliModels,
            cliGrant,
            previousGrant,
            async onReady(defaultModel) {
              const rollback = await bindAgentTextSettings(settings, agent.id, defaultModel, { source: 'cli', composerOnly, onboarding })
              if (!rollback) {
                throw Object.assign(new Error('settings-unavailable'), { status: 503 })
              }
              return rollback
            },
          })
          const activated = await finishComposerConnection(agent.id, prepared, {
            defaultChange, matchModels: true, composerOnly, onboarding, requestedModel: model,
          })
          if (!activated.ok) {
            sendConnectionError(res, activated)
            return
          }
          sendJson(res, 200, {
            ok: true,
            connected: true,
            source: 'cli-import',
            providerId: activated.providerId,
            models: activated.models,
            defaultModel: activated.defaultModel,
          })
        })
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        console.warn('[omnimux] import-auth route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  // Route 1: In-app native OAuth flow via DSH ctx.authorization.
  const stopOAuthStart = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/start',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const id = typeof body?.id === 'string' ? body.id.trim() : ''
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown-agent' })
          return
        }
        const spec = subscriptionSpecFor(agent.id)
        if (!spec) {
          sendJson(res, 400, { ok: false, error: 'unsupported-agent' })
          return
        }
        const existingProfile = readPiAiProviderProfile(getSettings(), getConfigEditor(), spec.providerId)
        if (existingProfile && typeof existingProfile.apiKeyEnv === 'string' && existingProfile.apiKeyEnv.trim()) {
          sendJson(res, 409, { ok: false, error: 'api-key-route-exists', providerId: spec.providerId })
          return
        }
        const result = await oauthManager.start({
          agentId: agent.id,
          mode: typeof body?.mode === 'string' ? body.mode.trim() : undefined,
          model: typeof body?.model === 'string' ? body.model.trim() : '',
          composerOnly: body?.composerOnly === true,
          onboarding: body?.onboarding === true,
          setAsDefault: body?.setAsDefault !== false,
          defaultChange: captureComposerDefault(body?.setAsDefault),
        })
        const statuses = { 'authorization-unavailable': 503, 'composer-default-in-progress': 409 }
        const status = result.ok ? 200 : statuses[result.error] ?? 400
        sendJson(res, status, result)
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        console.warn('[omnimux] oauth/start route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopOAuthStatus = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/status',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'GET')) return
      if (!authorize(req, res, peer)) return
      try {
        const url = new URL(req.url || '/', 'http://localhost')
        const attemptId = url.searchParams.get('attemptId') || ''
        const agentId = url.searchParams.get('id') || ''
        sendJson(res, 200, { ok: true, attempt: oauthManager.status({ attemptId, agentId }) })
      } catch (error) {
        console.warn('[omnimux] oauth/status route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, 500, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopOAuthSubmit = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/submit',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = oauthManager.submit({
          attemptId: typeof body?.attemptId === 'string' ? body.attemptId : '',
          promptId: typeof body?.promptId === 'string' ? body.promptId : '',
          value: typeof body?.value === 'string' ? body.value : '',
        })
        sendJson(res, result.ok ? 200 : 400, result)
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        console.warn('[omnimux] oauth/submit route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopOAuthCancel = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/oauth/cancel',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const result = await oauthManager.cancel({
          attemptId: typeof body?.attemptId === 'string' ? body.attemptId : '',
          agentId: typeof body?.id === 'string' ? body.id : '',
        })
        sendJson(res, 200, result)
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        console.warn('[omnimux] oauth/cancel route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopDisconnect = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/disconnect',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const id = await readId(req)
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown-agent' })
          return
        }
        const acp = getAcpAgent(agent.id)
        if (acp) {
          await withConnectionMutation(agent.id, async () => {
            const settings = getSettings()
            const descriptor = findDescriptor(settings?.describe?.(), NAMESPACE)
            if (!descriptor || typeof settings.update !== 'function') {
              sendJson(res, 503, { ok: false, error: 'settings-unavailable' })
              return
            }
            const current = descriptor.value ?? {}
            await settings.update(NAMESPACE, {
              ...cliChatConnectionPatch(current, agent.id, false),
              ...(current.runtimeAgentId === agent.id && current.runtimeAgentUseCli !== true ? {
                runtimeAgentId: '', runtimeAgentModel: '', runtimeAgentVerified: false,
                scenarioBindings: { ...resolveScenarioBindings(current), text: { channel: 'pending' } },
              } : {}),
            }, descriptor.revision)
            deps.notifyLlmModelsUpdated?.(acp.providerId)
            await deps.refreshLiveLlmSnapshot?.()
            deps.hubEvents?.emit?.({ type: 'omnimux:model-catalog-updated' })
            sendJson(res, 200, { ok: true, connected: false, providerId: acp.providerId })
          })
          return
        }
        const spec = subscriptionSpecFor(agent.id)
        if (!spec) {
          sendJson(res, 400, { ok: false, error: 'unsupported-agent' })
          return
        }
        await oauthManager.cancel({ agentId: agent.id })
        await withConnectionMutation(agent.id, async () => {
          latestCatalogScans.delete(agent.id)
          const result = await deactivateSubscriptionRoute({
            settings: getSettings(),
            configEditor: getConfigEditor(),
            credentials: getCredentials(),
            agentId: agent.id,
            deleteCredential: true,
          })
          await deps.refreshLiveLlmSnapshot?.()
          deps.hubEvents?.emit?.({ type: 'omnimux:model-catalog-updated' })
          sendJson(res, result.ok ? 200 : 500, {
            ok: result.ok,
            connected: false,
            providerId: result.providerId,
            routeRemoved: result.routeRemoved,
            ...(result.error ? { error: result.error } : {}),
          })
        })
      } catch (error) {
        if (error?.code === 'SETTINGS_CONFLICT') {
          sendConnectionError(res, { error: 'runtime-settings-conflict' })
          return
        }
        const status = typeof error?.status === 'number' ? error.status : 500
        console.warn('[omnimux] disconnect route error:', error instanceof Error ? error.message : String(error))
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopUpdate = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/update',
    auth: 'required',
    async handler(req, res, peer) {
      if (methodNotAllowed(req, res, 'POST')) return
      try {
        if (!authorize(req, res, peer)) return
        const id = await readId(req)
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown-agent' })
          return
        }
        const info = await probe(agent)
        if (!info || info.installed !== true) {
          sendJson(res, 200, { ok: false, error: 'not-installed' })
          return
        }
        if (updating.has(agent.id)) {
          sendJson(res, 409, { ok: false, error: 'update-in-progress' })
          return
        }
        updating.add(agent.id)
        let result = null
        try {
          result = await update(agent.id, { shape: installShape(agent) })
        } finally {
          updating.delete(agent.id)
        }
        sendJson(res, 200, result && typeof result === 'object' ? result : { ok: false, error: 'update-failed' })
      } catch (error) {
        const status = typeof error?.status === 'number' ? error.status : 500
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  const stopSelect = webServer.register({
    kind: 'exact',
    path: '/omnimux/agents/select',
    auth: 'required',
    async handler(req, res, peer) {
      const method = (req.method || 'GET').toUpperCase()
      if (method === 'OPTIONS') {
        sendJson(res, 204, {})
        return
      }
      if (method !== 'POST') {
        sendJson(res, 404, { error: 'not found' })
        return
      }
      try {
        if (!authorize(req, res, peer)) return
        const body = await readJsonBody(req)
        const id = typeof body?.id === 'string' ? body.id.trim() : ''
        const model = typeof body?.model === 'string' ? body.model.trim() : ''
        const settings = getSettings()
        const descriptor = findDescriptor(settings?.describe?.(), NAMESPACE)
        if (!descriptor) throw Object.assign(new Error('settings unavailable'), { status: 503 })
        const agent = getKnownAgent(id)
        if (!agent) {
          sendJson(res, 400, { ok: false, error: 'unknown agent' })
          return
        }

        const composerOnly = body.composerOnly === true
        const onboarding = body.onboarding === true
        const requestsComposer = composerOnly || onboarding || body.requireComposer !== false
        const defaultChange = body.checkOnly !== true && requestsComposer
          ? captureComposerDefault(body.setAsDefault) : undefined
        const spec = subscriptionSpecFor(agent.id)
        const credentials = getCredentials()
        const hasSubscriptionCredential = spec
          ? await hasStoredSubscriptionRecord(credentials, spec.recordKey)
          : false

        const result = await probe(agent)
        const afterProbe = findDescriptor(settings.describe(), NAMESPACE)
        if (afterProbe?.revision !== descriptor.revision) {
          sendConnectionError(res, { error: 'runtime-settings-conflict' })
          return
        }
        const installed = Boolean(result && result.installed === true)
        const localTool = body.requireComposer === false && !composerOnly && !onboarding
        if (!installed && (localTool || !hasSubscriptionCredential)) {
          sendJson(res, 200, { ok: false, error: 'not-installed' })
          return
        }

        const requireComposer = composerOnly || onboarding || body.requireComposer === true || !installed
        const legacyConnection = body.requireComposer === undefined
        const acp = getAcpAgent(agent.id)

        if (body.checkOnly !== true && acp && (requireComposer || legacyConnection)) {
          const { providerId } = acp
          const cliModels = await probeModels(agent.id, { refresh: true })
          const auth = acp.allowUnverifiedAuth ? undefined : await authProbe(agent.id)
          if (!cliModels.length && auth?.state !== 'signed-out') {
            sendConnectionError(res, { error: 'cli-models-unavailable', providerId })
            return
          }
          if (!hasAcpChatAuthorization(acp, auth)) {
            sendConnectionError(res, { error: 'authorization-required', providerId })
            return
          }
          if (!getLlm()?.listProviders?.().some((provider) => provider.id === providerId)) {
            sendConnectionError(res, { error: 'cli-models-not-registered', providerId })
            return
          }
          const modelIds = cliModels.map((item) => item.id)
          if ((composerOnly || onboarding) && model && !modelIds.includes(model)) {
            sendConnectionError(res, { error: 'composer-model-unavailable', providerId })
            return
          }
          const defaultModel = modelIds.includes(model) ? model : modelIds[0]
          await withConnectionMutation(agent.id, async () => {
            if (!await bindAgentTextSettings(settings, agent.id, defaultModel, { expectedRevision: descriptor.revision, composerOnly, onboarding })) {
              throw Object.assign(new Error('settings-unavailable'), { status: 503 })
            }
            const activated = await finishComposerConnection(agent.id, {
              ok: true, providerId, models: modelIds, defaultModel,
            }, { defaultChange, composerOnly, onboarding, requestedModel: model })
            if (!activated.ok) {
              sendConnectionError(res, activated)
              return
            }
            sendJson(res, 200, {
              ...activated, saved: !composerOnly, checkType: 'installed-program', version: result.version,
              composerConnected: true,
            })
          })
          return
        }

        let activated = null
        let importReason = ''
        if (body.checkOnly !== true) {
          if (requireComposer && !spec) {
            sendJson(res, 409, { ok: false, error: 'composer-unsupported-agent' })
            return
          }
          if (spec && credentials && (requireComposer || legacyConnection)) {
            await withConnectionMutation(agent.id, async () => {
              const configEditor = getConfigEditor()
              const ready = await hasStoredSubscriptionRecord(credentials, spec.recordKey)
              const existingProfile = readPiAiProviderProfile(settings, configEditor, spec.providerId)
              const cliOwned = descriptor.value?.cliCatalogSources?.[agent.id] === 'cli'
              let cliModels
              let cliGrant
              if (installed && !existingProfile?.apiKeyEnv
                && (!ready || cliOwned) && typeof credentials.modifyRecord === 'function') {
                const parsed = readCliGrant(agent.id, { cliSignedIn: installed })
                if (parsed?.ok && parsed.grant) {
                  const matches = ready && sameCliAccount(await credentials.readRecord?.(spec.recordKey), parsed.grant)
                  if (!ready || matches) {
                    latestCatalogScans.delete(agent.id)
                    cliModels = await probeModels(agent.id, { refresh: true })
                    const latestGrant = requireSameCliAccount(parsed, readCliGrant(agent.id, { cliSignedIn: installed }))
                    if (ready && !sameCliAccount(await credentials.readRecord?.(spec.recordKey), latestGrant)) {
                      throw Object.assign(new Error('cli-account-changed'), { status: 409 })
                    }
                    if (!cliModels.length) {
                      if (ready) await deactivateSubscriptionRoute({ settings, configEditor, credentials, agentId: agent.id, deleteCredential: false })
                      throw Object.assign(new Error('cli-models-unavailable'), { status: 422 })
                    }
                    if (!ready) cliGrant = latestGrant
                  }
                } else {
                  importReason = typeof parsed?.reason === 'string' ? parsed.reason : ''
                }
              }
              if (ready && cliOwned && !cliModels && !existingProfile?.models?.length) {
                throw Object.assign(new Error('cli-models-unavailable'), { status: 422 })
              }
              if (ready || cliGrant) {
                const prepared = await activateSubscriptionRoute({
                  settings,
                  configEditor,
                  credentials,
                  llm: getLlm(),
                  agentId: agent.id,
                  preferredModel: model,
                  cliModels,
                  cliGrant,
                  preserveModels: ready,
                  async onReady(defaultModel) {
                    if (!defaultModel) return
                    const rollback = await bindAgentTextSettings(settings, agent.id, defaultModel, {
                      ...(cliModels ? { source: 'cli' } : {}), expectedRevision: descriptor.revision, composerOnly, onboarding,
                    })
                    if (!rollback) {
                      throw Object.assign(new Error('settings-unavailable'), { status: 503 })
                    }
                    return rollback
                  },
                })
                activated = await finishComposerConnection(agent.id, prepared, {
                  defaultChange, matchModels: Boolean(cliModels), composerOnly, onboarding, requestedModel: model,
                })
              }
            })
          }
          if (activated && !activated.ok) {
            sendConnectionError(res, activated)
            return
          }
          if (!activated && requireComposer) {
            sendJson(res, 409, { ok: false, error: importReason || 'authorization-required', needsOAuth: true })
            return
          }
          if (!activated) {
            if (localTool && acp && agent.id !== 'qwen' && (await authProbe(agent.id))?.state === 'signed-out') {
              sendJson(res, 409, { ok: false, error: 'authorization-required' })
              return
            }
            if (localTool && model) {
              const selectable = (acp || isSafeAgentModel(model))
                && (await probeModels(agent.id, { refresh: true })).some((entry) => entry.id === model)
              if (!selectable) {
                sendJson(res, 422, { ok: false, error: 'cli-model-unavailable' })
                return
              }
            }
            const current = descriptor.value ?? await settings.get?.(NAMESPACE) ?? {}
            const writeModel = typeof body.model === 'string' || current.runtimeAgentId !== agent.id
            await settings.update(NAMESPACE, {
              runtimeAgentId: agent.id,
              runtimeAgentVerified: true,
              runtimeAgentUseCli: localTool || (current.runtimeAgentId === agent.id && current.runtimeAgentUseCli === true),
              ...(current.runtimeAgentSetupPending === true ? { runtimeAgentSetupPending: false } : {}),
              ...(writeModel ? { runtimeAgentModel: model } : {}),
              scenarioBindings: { ...resolveScenarioBindings(current), text: { channel: 'agent' } },
            }, descriptor.revision)
          }
        }

        sendJson(res, 200, {
          ok: true,
          checkType: installed ? 'installed-program' : 'subscription-oauth',
          saved: body.checkOnly !== true && !composerOnly,
          version: typeof result?.version === 'string' ? result.version : '',
          ...(spec && body.checkOnly !== true
            ? {
                composerConnected: Boolean(activated?.ok),
                ...(activated?.ok
                  ? { providerId: activated.providerId, models: activated.models, defaultModel: activated.defaultModel }
                  : legacyConnection ? { needsOAuth: true, ...(importReason ? { importReason } : {}) } : {}),
              }
            : {}),
        })
      } catch (error) {
        if (error?.code === 'SETTINGS_CONFLICT') {
          sendConnectionError(res, { error: 'runtime-settings-conflict' })
          return
        }
        const status = typeof error?.status === 'number' ? error.status : 500
        sendJson(res, status, { ok: false, error: typeof error?.message === 'string' ? error.message : String(error) })
      }
    },
  })

  return () => {
    oauthManager.dispose()
    stopComposerSelection?.()
    stopScan()
    stopUpdates()
    stopLogin()
    stopImportAuth()
    stopOAuthStart()
    stopOAuthStatus()
    stopOAuthSubmit()
    stopOAuthCancel()
    stopDisconnect()
    stopUpdate()
    stopSelect()
  }
}
