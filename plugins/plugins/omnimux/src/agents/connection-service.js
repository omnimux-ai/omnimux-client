import { isDeepStrictEqual } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { describeSettingsCached, invalidateDescribeCache } from '../settings/describe-cache.js'
import { findDescriptor, readPiAiProviderProfile } from '../settings/pi-ai-store.js'
import { resolveScenarioBindings } from '../settings/runtime-mode.js'
import { probeAgentAuth, launchAgentLogin } from './auth.js'
import { cliChatConnectionPatch, hasAcpChatAuthorization, isCliChatEnabled } from './cli-chat-settings.js'
import {
  inspectLocalCliCredential,
  readLocalCliOAuthGrant,
  subscriptionSpecFor,
} from './cli-credential-import.js'
import { KNOWN_AGENTS, getAcpAgent, getKnownAgent } from './cli-registry.js'
import {
  activateSubscriptionRoute,
  deactivateSubscriptionRoute,
  findDefaultModelEntry,
  hasStoredSubscriptionRecord,
  listLiveProviderModels,
  pickSubscriptionModel,
  saveSubscriptionDefault,
  syncLocalCliGrant,
} from './llm-route-sync.js'
import { getAgentCliCatalog, isSafeAgentModel, probeLocalAgent, resolveBinPath, scanLocalAgent, scanLocalAgents } from './local.js'
import { createAgentOAuthManager } from './oauth-session.js'
import {
  AGENT_SETTINGS_NAMESPACE as NAMESPACE,
  availableOAuthMethodsFor,
  bindAgentTextSettings,
  connectionErrorStatus,
  requireSameCliAccount,
  sameCliAccount,
} from './text-binding.js'
import { createUpdateChecker, detectInstallShape, runAgentUpdate } from './updates.js'
import { evaluateCliModelRequirements } from './cli-model-requirements.js'
import { probeAntigravityAuthMethods } from './antigravity-auth-probe.js'

const COMPOSER_CATALOG_RETRIES = [0, 30, 150, 400, 800, 1000]

function connectionErrorResult(result) {
  return {
    status: connectionErrorStatus(result),
    body: { ok: false, error: result.error, providerId: result.providerId },
  }
}

/**
 * Stateful domain orchestrator for agent discovery, auth probing, CLI credential reuse,
 * native OAuth connections, updates, and composer/agent mode binding.
 * @param {object} [deps]
 */
export function createAgentConnectionService(deps = {}) {
  const getSettings = () => (typeof deps.getSettings === 'function' ? deps.getSettings() : deps.settings)
  const getConfigEditor = () => (typeof deps.getConfigEditor === 'function' ? deps.getConfigEditor() : deps.configEditor)
  const getCredentials = () => (typeof deps.getCredentials === 'function' ? deps.getCredentials() : deps.credentials)
  const getAuthorization = () => (typeof deps.getAuthorization === 'function' ? deps.getAuthorization() : deps.authorization)
  const getLlm = () => (typeof deps.getLlm === 'function' ? deps.getLlm() : deps.llm)
  const getAgentDefaultModel = () => (
    typeof deps.getAgentDefaultModel === 'function' ? deps.getAgentDefaultModel() : deps.agentDefaultModel
  )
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
      const profile = readPiAiProviderProfile(getSettings(), getConfigEditor(), providerId, { fresh: true })
      if (profile?.apiKeyEnv) return { ok: false, error: 'api-key-route-exists', providerId }
      if (!profile) return { ok: false, error: 'composer-models-unavailable', providerId }
      if (!(await hasStoredSubscriptionRecord(getCredentials(), spec.recordKey))) {
        return { ok: false, error: 'credential-missing', providerId }
      }
    } else if (
      getAcpAgent(agentId)
      && !isCliChatEnabled(findDescriptor(getSettings()?.describe?.(), NAMESPACE)?.value, agentId)
    ) {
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
    const result = {
      ...activated,
      models: models.map((item) => item.id),
      defaultModel: pickSubscriptionModel(spec, models, preferred),
    }
    if (defaultChange) {
      if (defaultChange.revision !== composerDefaultRevision || !isDeepStrictEqual(defaultChange.selection, current)) {
        return { ok: false, error: 'runtime-settings-conflict', providerId }
      }
      beginCommit?.()
      const commitRevision = ++composerDefaultRevision
      try {
        if (!(await saveSubscriptionDefault(defaults, result, {
          editor: deps.getComposerDefaultEditor?.(),
          settings: getSettings(),
          expectedSelection: defaultChange.selection,
          expectedRevision: defaultChange.profileRevision,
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

  const scan = typeof deps.scan === 'function' ? deps.scan : (options = {}) => scanLocalAgents(undefined, options)
  const scanOne = typeof deps.scanOne === 'function' ? deps.scanOne : (id, options = {}) => scanLocalAgent(id, undefined, options)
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
  const updateCheck = typeof deps.updateCheck === 'function'
    ? deps.updateCheck
    : (agents, options) => checker.check(agents, options)
  const login = typeof deps.login === 'function' ? deps.login : (id) => launchAgentLogin(id)
  const update = typeof deps.update === 'function' ? deps.update : (id, options) => runAgentUpdate(id, options)
  const installShape = typeof deps.installShape === 'function'
    ? deps.installShape
    : (agent) => detectInstallShape(resolveBinPath(agent.bin))

  const updating = new Set()
  const connectionMutations = new Map()
  const latestCatalogScans = new Map()
  let disposed = false
  let prewarmScheduled = false
  let prewarmTimer = null
  let prewarmAbort = null

  function withConnectionMutation(id, mutate) {
    const next = (connectionMutations.get(id) ?? Promise.resolve()).then(mutate, mutate).finally(() => {
      invalidateDescribeCache(getSettings())
    })
    connectionMutations.set(id, next)
    return next.finally(() => {
      if (connectionMutations.get(id) === next) connectionMutations.delete(id)
    })
  }

  const oauthManager = createAgentOAuthManager({
    getAuthorization,
    hubEvents: deps.hubEvents,
    onAuthorized: ({ agentId, model, composerOnly, onboarding, defaultChange, signal, beginCommit }) => (
      withConnectionMutation(agentId, async () => {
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
            const rollback = await bindAgentTextSettings(
              settings, agentId, defaultModel, { source: 'oauth', composerOnly, onboarding, signal },
            )
            if (!rollback) throw Object.assign(new Error('settings-unavailable'), { status: 503 })
            return rollback
          },
        })
        return finishComposerConnection(agentId, activated, {
          defaultChange, signal, beginCommit, composerOnly, onboarding, requestedModel: model,
        })
      })
    ),
  })

  /** Sign-in state is only asked of CLIs that are actually installed; subscription status is always reported. */
  async function withAuthAndSubscription(rows, catalogScans, { skipPendingAcpAuth = false } = {}) {
    const settings = getSettings()
    const configEditor = getConfigEditor()
    const credentials = getCredentials()
    const authorization = getAuthorization()
    const llm = getLlm()
    const omnimuxDescriptorValue = findDescriptor(describeSettingsCached(settings), NAMESPACE)?.value
    let cliComposerCatalog
    const readCliComposerCatalog = () => (cliComposerCatalog ??= Promise.resolve().then(readComposerCatalog))

    return Promise.all(rows.map(async (row) => {
      const { modelEntries, cliAuthState, ...scanRow } = row
      const agent = getKnownAgent(row?.id)
      const acp = getAcpAgent(agent?.id)
      const loginSupported = Boolean(agent && agent.login)
      const cliModelsPending = row?.installed === true && row?.modelsSource === 'pending'
      let auth = { state: 'unknown', method: 'none', loginSupported }
      if (agent && row?.installed === true) {
        if (skipPendingAcpAuth && agent.auth?.kind === 'acp' && !cliAuthState && cliModelsPending) {
          auth = { state: 'unknown', method: 'none', loginSupported }
        } else {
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
      }

      const cliAuthorized = !acp || hasAcpChatAuthorization(acp, auth)
      const cliModels = cliModelsPending ? [] : (cliAuthorized ? row.models : [])
      const cliModelsSource = cliModelsPending
        ? 'pending'
        : (cliAuthorized ? row.modelsSource : 'unavailable')
      const cliCatalog = row.installed === true ? { cliModels, cliModelsSource } : {}
      const spec = agent ? subscriptionSpecFor(agent.id) : null
      if (!spec) {
        const cliReady = acp && row.installed && cliModels?.length > 0
        const routeConfigured = acp
          ? isCliChatEnabled(omnimuxDescriptorValue, agent.id)
          : false
        const locallyAvailable = acp && row.installed && cliAuthorized
        const { liveModels, isChatDefault } = routeConfigured && locallyAvailable
          ? await composerState(acp.providerId, readCliComposerCatalog)
          : { liveModels: [], isChatDefault: false }
        const finalAuth = cliReady && acp.allowUnverifiedAuth
          ? { state: 'signed-in', method: 'acp', loginSupported }
          : auth
        let authMethods = null
        if (agent?.id === 'antigravity' && row.installed === true) {
          let byokGeminiConfigured = false
          try {
            const credInfo = await credentials?.describe?.('OMNIMUX_MEDIA_KEY_GOOGLE')
            byokGeminiConfigured = credInfo?.configured === true
          } catch (error) {
            console.debug('[omnimux:antigravity-auth] BYOK Google credential describe skipped:', error?.code || error?.name || 'error')
          }
          authMethods = await probeAntigravityAuthMethods({
            authState: finalAuth.state,
            version: row.version,
            byokGeminiConfigured,
            ...(typeof deps.antigravityAuthProbeOptions === 'function' ? deps.antigravityAuthProbeOptions() : {}),
          })
        }
        return {
          ...scanRow,
          ...cliCatalog,
          ...(cliModelsPending && !routeConfigured
            ? { models: [], modelsSource: 'pending' }
            : (!cliAuthorized ? { models: cliModels, modelsSource: cliModelsSource } : {})),
          ...(routeConfigured ? { models: liveModels, modelsSource: liveModels.length ? 'live' : (cliModelsPending && !locallyAvailable ? 'pending' : 'unavailable') } : {}),
          auth: finalAuth,
          ...(authMethods ? { authMethods } : {}),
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
      const cliOwned = omnimuxDescriptorValue?.cliCatalogSources?.[agent.id] === 'cli'
      const catalogScan = catalogScans.get(agent.id)
      // Pending cached reads carry no live model verdict yet; never deactivate an active route from them.
      if (cliOwned && credentialStored && !cliModelsPending) {
        const changed = await withConnectionMutation(agent.id, async () => {
          const active = findDescriptor(settings?.describe?.(), NAMESPACE)?.value?.cliCatalogSources?.[agent.id] === 'cli'
          if (!active) return false
          const profile = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
          if (profile?.apiKeyEnv) return false
          const cli = readCliGrant(agent.id, { cliSignedIn: auth.state === 'signed-in' })
          const readLiveCliGrant = typeof deps.readCliGrant === 'function'
            ? async (id, opts) => deps.readCliGrant(id, { ...opts, cliSignedIn: auth.state === 'signed-in' })
            : undefined
          let syncRes = null
          if (cli?.ok && cli.grant) {
            syncRes = await syncLocalCliGrant({
              settings,
              configEditor,
              credentials,
              agentId: agent.id,
              ...(readLiveCliGrant ? { readCliGrant: readLiveCliGrant } : {}),
            })
          }
          const latestCli = syncRes?.updated
            ? readCliGrant(agent.id, { cliSignedIn: auth.state === 'signed-in' })
            : cli
          const stored = await credentials?.readRecord?.(spec.recordKey)
          const accountIdless = !latestCli?.grant?.payload?.accountId && !stored?.payload?.accountId
          if (syncRes?.reason === 'stored-fresher' && accountIdless) return false
          const matchedAccount = latestCli?.ok && sameCliAccount(stored, latestCli.grant)
          if (catalogScan && latestCatalogScans.get(agent.id) !== catalogScan.token) return false
          if (catalogScan && syncRes?.updated && accountIdless && !sameCliAccount(catalogScan?.grant, latestCli?.grant)) {
            return false
          }
          if (!catalogScan && row.installed && matchedAccount) return false
          // Opening Settings can withdraw an invalid link. Only a matching, current rescan publishes new models.
          const models = row.installed && matchedAccount && sameCliAccount(catalogScan?.grant, latestCli.grant)
            ? (modelEntries ?? (row.models ?? []).map((id) => ({ id })))
            : []
          if (!models.length) {
            if (!profile) return false
            const removed = await deactivateSubscriptionRoute({
              settings, configEditor, credentials, agentId: agent.id, deleteCredential: false,
            })
            return removed.ok && removed.routeRemoved
          }
          if (isDeepStrictEqual(readPiAiProviderProfile(settings, configEditor, spec.providerId, { layer: 'stored', fresh: true })?.models, models)) {
            return false
          }
          const updated = await activateSubscriptionRoute({
            settings, configEditor, credentials, llm, agentId: agent.id, cliModels: models,
          })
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

      const effectiveModels = replaceCliModels
        ? (liveModels.length > 0 ? liveModels : (!routeConfigured && !cliModelsPending ? (row.models ?? []) : []))
        : (cliModelsPending ? [] : (row.models ?? []))
      const skipCliUpdatePrompt = cliModelsPending && effectiveModels.length === 0
      const cliUpdatePrompt = row.installed === true && !skipCliUpdatePrompt
        ? evaluateCliModelRequirements(agent.id, row.version, effectiveModels)
        : null

      return {
        ...scanRow,
        ...cliCatalog,
        ...(replaceCliModels
          ? { models: liveModels, modelsSource: liveModels.length ? 'live' : 'unavailable' }
          : (cliModelsPending ? { models: [], modelsSource: 'pending' } : {})),
        auth,
        ...(cliUpdatePrompt ? { cliUpdatePrompt } : {}),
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

  function notifyCliAgents(agents, refresh) {
    for (const { auth, subscription } of agents) {
      if (subscription?.usesLocalCli && subscription.providerId
        && (refresh || (subscription.routeConfigured && auth.state === 'signed-out'))) {
        deps.notifyLlmModelsUpdated?.(subscription.providerId)
      }
    }
  }

  function recordCatalogScan(id, catalogScans) {
    const sources = findDescriptor(getSettings()?.describe?.(), NAMESPACE)?.value?.cliCatalogSources
    if (sources?.[id] !== 'cli') return
    const token = Symbol()
    latestCatalogScans.set(id, token)
    const before = readCliGrant(id, { cliSignedIn: false })
    catalogScans.set(id, { grant: before?.ok ? before.grant : null, token })
  }

  async function scanAgents({ refresh = false, modelsMode = 'full' } = {}) {
    if (modelsMode === 'cached') {
      const rows = await scan({ refresh, modelsMode: 'cached' })
      const agents = await withAuthAndSubscription(rows, new Map(), { skipPendingAcpAuth: true })
      notifyCliAgents(agents, false)
      return { status: 200, body: { agents, updatingIds: [...updating] } }
    }
    const catalogScans = new Map()
    if (refresh) {
      for (const { id } of KNOWN_AGENTS) recordCatalogScan(id, catalogScans)
    }
    const agents = await withAuthAndSubscription(await scan({ refresh }), catalogScans)
    notifyCliAgents(agents, refresh)
    return { status: 200, body: { agents, updatingIds: [...updating] } }
  }

  async function scanAgentModels({ id, refresh = false, signal } = {}) {
    const agent = getKnownAgent(id)
    if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
    if (disposed || signal?.aborted) return { status: 499, body: { ok: false, error: 'aborted' } }
    const catalogScans = new Map()
    if (refresh) recordCatalogScan(agent.id, catalogScans)
    const row = await scanOne(agent.id, { refresh, signal })
    if (disposed || signal?.aborted) return { status: 499, body: { ok: false, error: 'aborted' } }
    if (!row) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
    const [enriched] = await withAuthAndSubscription([row], catalogScans)
    if (disposed || signal?.aborted) return { status: 499, body: { ok: false, error: 'aborted' } }
    notifyCliAgents([enriched], refresh)
    return { status: 200, body: { ok: true, agent: enriched } }
  }

  async function runPrewarm() {
    if (disposed) return
    const abort = new AbortController()
    prewarmAbort = abort
    try {
      const { body } = await scanAgents({ refresh: false, modelsMode: 'cached' })
      if (disposed || abort.signal.aborted) return
      const configuredAgentId = findDescriptor(getSettings()?.describe?.(), NAMESPACE)?.value?.runtimeAgentId
      const targets = (body?.agents ?? []).filter((row) => {
        if (row?.installed !== true) return false
        const pending = row.modelsSource === 'pending' || row.cliModelsSource === 'pending'
        if (!pending) return false
        return getKnownAgent(row.id)?.auth?.kind === 'acp'
          || row.auth?.state === 'signed-in'
          || row.subscription?.cliImport?.importable === true
          || row.id === configuredAgentId
      })
      if (!targets.length) return
      await Promise.allSettled(targets.map((row) => scanAgentModels({
        id: row.id,
        refresh: false,
        signal: abort.signal,
      })))
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) {
        console.debug('[omnimux] agent prewarm failed:', error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (prewarmAbort === abort) prewarmAbort = null
    }
  }

  return {
    scanAgents,
    scanAgentModels,
    startPrewarm({ delayMs = 600 } = {}) {
      if (disposed || prewarmScheduled) return
      prewarmScheduled = true
      const waitMs = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : 600
      prewarmTimer = setTimeout(() => {
        prewarmTimer = null
        void runPrewarm()
      }, waitMs)
      prewarmTimer.unref?.()
    },

    async checkUpdates({ refresh = false } = {}) {
      const agents = await scan({ refresh, includeModels: false })
      const result = await updateCheck(agents, { refresh })
      return {
        status: 200,
        body: {
          checkedAt: Number.isFinite(result?.checkedAt) ? result.checkedAt : Date.now(),
          updates: result && typeof result.updates === 'object' && result.updates ? result.updates : {},
          updatingIds: [...updating],
        },
      }
    },

    async loginAgent(id) {
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
      const info = await probe(agent)
      if (!info || info.installed !== true) {
        return { status: 200, body: { ok: false, error: 'not-installed' } }
      }
      return { status: 200, body: await login(agent.id) }
    },

    async importCliAuth({ id, model = '', composerOnly = false, onboarding = false, setAsDefault } = {}) {
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
      const spec = subscriptionSpecFor(agent.id)
      if (!spec) return { status: 400, body: { ok: false, error: 'unsupported-agent' } }
      const defaultChange = captureComposerDefault(setAsDefault)
      return withConnectionMutation(agent.id, async () => {
        const credentials = getCredentials()
        if (typeof credentials?.modifyRecord !== 'function' || typeof credentials.readRecord !== 'function') {
          return { status: 503, body: { ok: false, error: 'credentials-unavailable' } }
        }
        const settings = getSettings()
        const configEditor = getConfigEditor()
        const existingProfile = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
        if (existingProfile && typeof existingProfile.apiKeyEnv === 'string' && existingProfile.apiKeyEnv.trim()) {
          return { status: 409, body: { ok: false, error: 'api-key-route-exists', providerId: spec.providerId } }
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
          return {
            status: 200,
            body: {
              ok: false,
              error: typeof parsed?.reason === 'string' ? parsed.reason : 'missing',
              fallbackOAuth: availableOAuthMethodsFor(spec, getAuthorization()).length > 0,
            },
          }
        }
        const cliModels = await probeModels(agent.id, { refresh: true })
        if (!cliModels.length) {
          return { status: 422, body: { ok: false, error: 'cli-models-unavailable' } }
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
            const rollback = await bindAgentTextSettings(
              settings, agent.id, defaultModel, { source: 'cli', composerOnly, onboarding },
            )
            if (!rollback) {
              throw Object.assign(new Error('settings-unavailable'), { status: 503 })
            }
            return rollback
          },
        })
        const activated = await finishComposerConnection(agent.id, prepared, {
          defaultChange, matchModels: true, composerOnly, onboarding, requestedModel: model,
        })
        if (!activated.ok) return connectionErrorResult(activated)
        return {
          status: 200,
          body: {
            ok: true,
            connected: true,
            source: 'cli-import',
            providerId: activated.providerId,
            models: activated.models,
            defaultModel: activated.defaultModel,
          },
        }
      })
    },

    async startOAuth({ id, mode, model = '', composerOnly = false, onboarding = false, setAsDefault } = {}) {
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
      const spec = subscriptionSpecFor(agent.id)
      if (!spec) return { status: 400, body: { ok: false, error: 'unsupported-agent' } }
      const existingProfile = readPiAiProviderProfile(getSettings(), getConfigEditor(), spec.providerId, { fresh: true })
      if (existingProfile && typeof existingProfile.apiKeyEnv === 'string' && existingProfile.apiKeyEnv.trim()) {
        return { status: 409, body: { ok: false, error: 'api-key-route-exists', providerId: spec.providerId } }
      }
      const result = await oauthManager.start({
        agentId: agent.id,
        mode,
        model,
        composerOnly,
        onboarding,
        setAsDefault: setAsDefault !== false,
        defaultChange: captureComposerDefault(setAsDefault),
      })
      const statuses = { 'authorization-unavailable': 503, 'composer-default-in-progress': 409 }
      return { status: result.ok ? 200 : statuses[result.error] ?? 400, body: result }
    },

    getOAuthStatus({ attemptId = '', agentId = '' } = {}) {
      return { ok: true, attempt: oauthManager.status({ attemptId, agentId }) }
    },

    submitOAuth({ attemptId = '', promptId = '', value = '' } = {}) {
      const result = oauthManager.submit({ attemptId, promptId, value })
      return { status: result.ok ? 200 : 400, body: result }
    },

    async cancelOAuth({ attemptId = '', agentId = '' } = {}) {
      return oauthManager.cancel({ attemptId, agentId })
    },

    async disconnectAgent(id) {
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
      const acp = getAcpAgent(agent.id)
      if (acp) {
        return withConnectionMutation(agent.id, async () => {
          const settings = getSettings()
          const descriptor = findDescriptor(settings?.describe?.(), NAMESPACE)
          if (!descriptor || typeof settings.update !== 'function') {
            return { status: 503, body: { ok: false, error: 'settings-unavailable' } }
          }
          const current = descriptor.value ?? {}
          await settings.update(NAMESPACE, {
            ...cliChatConnectionPatch(current, agent.id, false),
            ...(current.runtimeAgentId === agent.id && current.runtimeAgentUseCli !== true ? {
              runtimeAgentId: '',
              runtimeAgentModel: '',
              runtimeAgentVerified: false,
              scenarioBindings: { ...resolveScenarioBindings(current), text: { channel: 'pending' } },
            } : {}),
          }, descriptor.revision)
          invalidateDescribeCache(settings)
          deps.notifyLlmModelsUpdated?.(acp.providerId)
          await deps.refreshLiveLlmSnapshot?.()
          deps.hubEvents?.emit?.({ type: 'omnimux:model-catalog-updated' })
          return { status: 200, body: { ok: true, connected: false, providerId: acp.providerId } }
        })
      }
      const spec = subscriptionSpecFor(agent.id)
      if (!spec) return { status: 400, body: { ok: false, error: 'unsupported-agent' } }
      await oauthManager.cancel({ agentId: agent.id })
      return withConnectionMutation(agent.id, async () => {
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
        return {
          status: result.ok ? 200 : 500,
          body: {
            ok: result.ok,
            connected: false,
            providerId: result.providerId,
            routeRemoved: result.routeRemoved,
            ...(result.error ? { error: result.error } : {}),
          },
        }
      })
    },

    async updateAgent(id) {
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown-agent' } }
      const info = await probe(agent)
      if (!info || info.installed !== true) {
        return { status: 200, body: { ok: false, error: 'not-installed' } }
      }
      if (updating.has(agent.id)) {
        return { status: 409, body: { ok: false, error: 'update-in-progress' } }
      }
      updating.add(agent.id)
      let result = null
      try {
        result = await update(agent.id, { shape: installShape(agent) })
      } finally {
        updating.delete(agent.id)
      }
      return {
        status: 200,
        body: result && typeof result === 'object' ? result : { ok: false, error: 'update-failed' },
      }
    },

    async selectAgent(body = {}) {
      const id = typeof body?.id === 'string' ? body.id.trim() : ''
      const model = typeof body?.model === 'string' ? body.model.trim() : ''
      const settings = getSettings()
      const descriptor = findDescriptor(settings?.describe?.(), NAMESPACE)
      if (!descriptor) throw Object.assign(new Error('settings unavailable'), { status: 503 })
      const agent = getKnownAgent(id)
      if (!agent) return { status: 400, body: { ok: false, error: 'unknown agent' } }

      const composerOnly = body.composerOnly === true
      const onboarding = body.onboarding === true
      const requestsComposer = composerOnly || onboarding || body.requireComposer !== false
      const defaultChange = body.checkOnly !== true && requestsComposer
        ? captureComposerDefault(body.setAsDefault)
        : undefined
      const spec = subscriptionSpecFor(agent.id)
      const credentials = getCredentials()
      const hasSubscriptionCredential = spec
        ? await hasStoredSubscriptionRecord(credentials, spec.recordKey)
        : false

      const result = await probe(agent)
      const afterProbe = findDescriptor(settings.describe(), NAMESPACE)
      if (afterProbe?.revision !== descriptor.revision) {
        return connectionErrorResult({ error: 'runtime-settings-conflict' })
      }
      const installed = Boolean(result && result.installed === true)
      const localTool = body.requireComposer === false && !composerOnly && !onboarding
      if (!installed && (localTool || !hasSubscriptionCredential)) {
        return { status: 200, body: { ok: false, error: 'not-installed' } }
      }

      const requireComposer = composerOnly || onboarding || body.requireComposer === true || !installed
      const legacyConnection = body.requireComposer === undefined
      const acp = getAcpAgent(agent.id)

      if (body.checkOnly !== true && acp && (requireComposer || legacyConnection)) {
        const { providerId } = acp
        const cliModels = await probeModels(agent.id, { refresh: true })
        const auth = acp.allowUnverifiedAuth ? undefined : await authProbe(agent.id)
        if (!cliModels.length && auth?.state !== 'signed-out') {
          return connectionErrorResult({ error: 'cli-models-unavailable', providerId })
        }
        if (!hasAcpChatAuthorization(acp, auth)) {
          return connectionErrorResult({ error: 'authorization-required', providerId })
        }
        if (!getLlm()?.listProviders?.().some((provider) => provider.id === providerId)) {
          return connectionErrorResult({ error: 'cli-models-not-registered', providerId })
        }
        const modelIds = cliModels.map((item) => item.id)
        if ((composerOnly || onboarding) && model && !modelIds.includes(model)) {
          return connectionErrorResult({ error: 'composer-model-unavailable', providerId })
        }
        const defaultModel = modelIds.includes(model) ? model : modelIds[0]
        return withConnectionMutation(agent.id, async () => {
          if (!await bindAgentTextSettings(
            settings, agent.id, defaultModel, { expectedRevision: descriptor.revision, composerOnly, onboarding },
          )) {
            throw Object.assign(new Error('settings-unavailable'), { status: 503 })
          }
          const activated = await finishComposerConnection(agent.id, {
            ok: true, providerId, models: modelIds, defaultModel,
          }, { defaultChange, composerOnly, onboarding, requestedModel: model })
          if (!activated.ok) return connectionErrorResult(activated)
          return {
            status: 200,
            body: {
              ...activated,
              saved: !composerOnly,
              checkType: 'installed-program',
              version: result.version,
              composerConnected: true,
            },
          }
        })
      }

      let activated = null
      let importReason = ''
      if (body.checkOnly !== true) {
        if (requireComposer && !spec) {
          return { status: 409, body: { ok: false, error: 'composer-unsupported-agent' } }
        }
        if (spec && credentials && (requireComposer || legacyConnection)) {
          await withConnectionMutation(agent.id, async () => {
            const configEditor = getConfigEditor()
            const ready = await hasStoredSubscriptionRecord(credentials, spec.recordKey)
            const existingProfile = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
            const cliOwned = descriptor.value?.cliCatalogSources?.[agent.id] === 'cli'
            let cliModels
            let cliGrant
            if (installed && !existingProfile?.apiKeyEnv
              && (!ready || cliOwned) && typeof credentials.modifyRecord === 'function') {
              const parsed = readCliGrant(agent.id, { cliSignedIn: installed })
              if (parsed?.ok && parsed.grant) {
                let syncRes = null
                if (ready && cliOwned) {
                  const readLiveCliGrant = typeof deps.readCliGrant === 'function'
                    ? async (agentId, opts) => deps.readCliGrant(agentId, { ...opts, cliSignedIn: installed })
                    : undefined
                  syncRes = await syncLocalCliGrant({
                    settings,
                    configEditor,
                    credentials,
                    agentId: agent.id,
                    ...(readLiveCliGrant ? { readCliGrant: readLiveCliGrant } : {}),
                  })
                }
                const storedAfterSync = ready ? await credentials.readRecord?.(spec.recordKey) : undefined
                const latestParsed = syncRes?.updated
                  ? readCliGrant(agent.id, { cliSignedIn: installed })
                  : parsed
                const matches = ready && latestParsed?.ok && sameCliAccount(storedAfterSync, latestParsed.grant)
                if (!ready || matches) {
                  latestCatalogScans.delete(agent.id)
                  cliModels = await probeModels(agent.id, { refresh: true })
                  const latestGrant = requireSameCliAccount(
                    latestParsed?.ok ? latestParsed : parsed,
                    readCliGrant(agent.id, { cliSignedIn: installed }),
                  )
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
                    ...(cliModels ? { source: 'cli' } : {}),
                    expectedRevision: descriptor.revision,
                    composerOnly,
                    onboarding,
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
        if (activated && !activated.ok) return connectionErrorResult(activated)
        if (!activated && requireComposer) {
          return { status: 409, body: { ok: false, error: importReason || 'authorization-required', needsOAuth: true } }
        }
        if (!activated) {
          if (localTool && acp && agent.id !== 'qwen' && (await authProbe(agent.id))?.state === 'signed-out') {
            return { status: 409, body: { ok: false, error: 'authorization-required' } }
          }
          if (localTool && model) {
            const selectable = (acp || isSafeAgentModel(model))
              && (await probeModels(agent.id, { refresh: true })).some((entry) => entry.id === model)
            if (!selectable) {
              return { status: 422, body: { ok: false, error: 'cli-model-unavailable' } }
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
          invalidateDescribeCache(settings)
        }
      }

      return {
        status: 200,
        body: {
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
        },
      }
    },

    dispose() {
      disposed = true
      if (prewarmTimer) {
        clearTimeout(prewarmTimer)
        prewarmTimer = null
      }
      prewarmAbort?.abort()
      prewarmAbort = null
      oauthManager.dispose()
      stopComposerSelection?.()
    },
  }
}
