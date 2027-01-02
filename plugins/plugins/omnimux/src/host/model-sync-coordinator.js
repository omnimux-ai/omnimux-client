import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { AcpCliAdapter } from '../agents/acp-cli.js'
import { hubHomeDir } from './paths.js'
import { probeAgentAuth } from '../agents/auth.js'
import { ACP_CHAT_AGENTS, hasAcpChatAuthorization, isCliChatEnabled } from '../agents/cli-chat-settings.js'
import { agentIdForSubscriptionProvider } from '../agents/cli-credential-import.js'
import {
  isCliOwnedSubscriptionRoute,
  reconcileSubscriptionRoutes,
  syncLocalCliGrant,
} from '../agents/llm-route-sync.js'
import { getAgentCliCatalog, resolveVerifiedAgentCliCommand } from '../agents/local.js'
import {
  OMNIMUX_CLOUD_API_KEY_REF,
  OMNIMUX_EXPLICIT_API_KEY_REF,
  createCloudChatRouteSync,
} from '../auth/cloud-chat-sync.js'
import { DEFAULT_MEDIA } from '../media/route.js'
import { DEFAULT_SITE } from '../auth/omnimux-auth.js'
import { createCatalogDiagnostics } from '../catalog/cloud/diagnostics.js'
import { createComposerListSync } from '../catalog/composer-sync.js'
import { buildModelCatalog } from '../catalog/list.js'
import { listSessionModels } from '../catalog/session-models.js'
import { SECRET_PATTERN } from '../http/server.js'
import {
  describeSettingsCached,
  invalidateDescribeCache,
  markSettingsEventBacked,
  unmarkSettingsEventBacked,
} from '../settings/describe-cache.js'
import { findDescriptor, PI_AI_NAMESPACE } from '../settings/pi-ai-store.js'
import { readScenarioSettings } from '../settings/runtime-mode.js'
import { SettingsConfig } from '../settings/schema.js'

const RETRY_DELAYS_MS = [300, 1000, 2500]

/**
 * Coordinates Hub catalog/model projection, ACP chat adapter registration,
 * composer text-model sync, cloud-chat route sync, subscription reconciliation,
 * and clean disposal of timers/watchers/injected refs on plugin unload.
 * @param {object} ctx
 * @param {{
 *   hub: any,
 *   siteBaseUrl: string,
 *   modelKeys: any,
 *   accountCatalog: any,
 *   hubEvents: any,
 *   homeDir?: string,
 *   onOmnimuxSettingsChanged?: () => void,
 *   composerSync?: { sync: Function },
 *   cloudChatSync?: { sync: Function, syncIfPending: Function, clear: Function },
 *   reconcileSubscriptions?: Function,
 *   syncCliGrant?: Function,
 *   readCliGrant?: Function,
 * }} deps
 */
export function createModelSyncCoordinator(ctx, deps) {
  const {
    hub,
    siteBaseUrl,
    modelKeys,
    accountCatalog,
    hubEvents,
    homeDir,
    onOmnimuxSettingsChanged,
  } = deps

  const acpStateDir = join(homeDir || hubHomeDir(), 'omnimux', 'acp-sessions')
  const acpAdapters = new Set()
  const disposeAcpAdapters = () => {
    const adapters = [...acpAdapters]
    acpAdapters.clear()
    for (const adapter of adapters) {
      void adapter.dispose().catch((error) => {
        ctx.logger?.warn?.('omnimux: acp adapter dispose failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
    }
  }
  const stopAcpSession = (sessionId) => {
    if (typeof sessionId !== 'string' || !sessionId.trim()) return
    for (const adapter of acpAdapters) {
      // DSH emits `session/disposed` on normal detach/shutdown too; stop the live worker
      // without deleting durable on-disk resume metadata.
      void adapter.stopSession(sessionId).catch((error) => {
        ctx.logger?.warn?.('omnimux: acp session stop failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
    }
  }

  let disposed = false
  let liveLlmModelSnapshot = []
  let liveLlmSnapshotGen = 0
  let registeredScope = null
  let stopScopeWatch = null
  let injectedConfigEditor = null
  let injectedCredentials = null
  let adapterRefresh = null
  let composerEventTimer = null
  let composerRetryTimer = null
  let composerWriteDepth = 0
  let pendingExternalPiAiUpdate = false
  let liveLlmRefreshInFlight = null
  let liveLlmRefreshPending = false
  let cloudSyncRetryTimer = null
  let reconcileInFlight = null
  let reconcilePending = false
  let catalogRevision = 0
  let catalogCache = null
  const inFlightCliGrantSyncs = new Map()
  const authRecoveryAttempts = new WeakMap()
  const cliGrantRevisions = new Map()
  const cliGrantUpdatedAt = new Map()
  const sessionDispatchRevs = new Map()
  const MAX_SESSION_DISPATCH_ENTRIES = 1024

  const getConfigEditor = () => (typeof ctx.get === 'function' ? ctx.get('configEditor') : undefined)
    ?? ctx.get?.('settings')?.ownerContext?.configEditor
    ?? injectedConfigEditor

  const getCredentials = () => (typeof ctx.get === 'function' ? ctx.get('credentials') : undefined)
    ?? injectedCredentials

  const getSettings = () => (typeof ctx.get === 'function' ? ctx.get('settings') : undefined)

  const ensureEventBackedSettings = (settingsService) => {
    if (typeof ctx.on === 'function' && settingsService) {
      markSettingsEventBacked(settingsService)
    }
  }

  const readDescriptors = (settingsService) => {
    if (!settingsService || typeof settingsService.describe !== 'function') return undefined
    return describeSettingsCached(settingsService)
  }

  // Exit DSH Hmr.executing explicitly rather than snapshotting an ambient store at
  // module load time, so reloads imported inside an active transaction still escape.
  const runOutsideHmr = (fn) => {
    const hmr = typeof ctx.get === 'function' ? ctx.get('hmr') : undefined
    return typeof hmr?.executing?.exit === 'function' ? hmr.executing.exit(fn) : fn()
  }

  const readOmnimuxSettings = (preloadedDescriptors) => {
    if (registeredScope && typeof registeredScope.get === 'function') return registeredScope.get()
    const settingsService = getSettings()
    if (settingsService && typeof settingsService.get === 'function') return settingsService.get('omnimux')
    if (preloadedDescriptors !== undefined) {
      return findDescriptor(preloadedDescriptors, 'omnimux')?.value
    }
    if (settingsService && typeof settingsService.describe === 'function') {
      try {
        return findDescriptor(readDescriptors(settingsService), 'omnimux')?.value
      } catch (error) {
        ctx.logger?.warn?.('omnimux: settings describe failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return undefined
  }

  const logHubSync = (event, detail) => {
    try {
      ctx.logger?.info?.(`omnimux: ${event}`, detail ?? {})
    } catch (error) {
      console.warn('[omnimux] hub logger failed:', error instanceof Error ? error.message : String(error))
    }
  }

  // Live snapshot of registered ctx.llm models so catalog-backed routes without
  // an explicit `models` array in settings (e.g. openai-codex, anthropic) also
  // surface in the synchronous `listCatalog().tools` picker.
  ctx.inject?.(['llm', 'settings'], (child) => {
    if (typeof child.llm?.registerAdapter !== 'function') return
    for (const spec of ACP_CHAT_AGENTS) {
      const canUseChat = async () => {
        if (!isCliChatEnabled(await readScenarioSettings(child.settings), spec.id)) return false
        const auth = spec.allowUnverifiedAuth ? undefined : await probeAgentAuth(spec.id)
        return hasAcpChatAuthorization(spec, auth)
      }
      const adapter = new AcpCliAdapter({
        spec,
        stateDir: acpStateDir,
        listModels: async () => (await canUseChat()) ? getAgentCliCatalog(spec.id) : [],
        async resolveCommand() {
          if (!(await canUseChat())) throw new Error(`${spec.name} chat is unavailable. Reconnect the CLI in Settings.`)
          return resolveVerifiedAgentCliCommand(spec.id)
        },
      })
      acpAdapters.add(adapter)
      child.effect?.(() => () => {
        acpAdapters.delete(adapter)
        void adapter.dispose().catch((error) => {
          ctx.logger?.warn?.('omnimux: acp adapter dispose failed', {
            message: error instanceof Error ? error.message : String(error),
          })
        })
      }, `omnimux: acp adapter ${spec.id}`)
      child.llm.registerAdapter([spec.providerId], adapter)
    }
  })

  const invalidateCatalogCache = () => {
    catalogRevision += 1
    catalogCache = null
    invalidateDescribeCache(getSettings())
  }

  const refreshLiveLlmSnapshot = () => {
    if (disposed) return Promise.resolve()
    if (liveLlmRefreshInFlight) {
      liveLlmRefreshPending = true
      return liveLlmRefreshInFlight
    }
    const run = (async () => {
      try {
        do {
          liveLlmRefreshPending = false
          if (disposed) return
          const llm = typeof ctx.get === 'function' ? ctx.get('llm') : undefined
          if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return
          const gen = ++liveLlmSnapshotGen
          try {
            const providers = llm.listProviders()
            const groups = await Promise.all((Array.isArray(providers) ? providers : []).map(async (entry) => {
              if (!entry || typeof entry.id !== 'string' || !entry.id.trim()) return null
              if (entry.id.startsWith('local-')) return null
              try {
                const models = await llm.listModels(entry.id)
                if (!Array.isArray(models) || models.length === 0) return null
                return {
                  providerId: entry.id,
                  providerName: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id,
                  models,
                }
              } catch (error) {
                console.warn('[omnimux] live llm listModels failed:', entry.id, error instanceof Error ? error.message : String(error))
                return null
              }
            }))
            if (!disposed && gen === liveLlmSnapshotGen) {
              liveLlmModelSnapshot = groups.filter(Boolean)
              catalogRevision += 1
              catalogCache = null
            }
          } catch (error) {
            console.warn('[omnimux] live llm snapshot refresh failed:', error instanceof Error ? error.message : String(error))
          }
        } while (!disposed && liveLlmRefreshPending)
      } finally {
        liveLlmRefreshInFlight = null
      }
    })()
    liveLlmRefreshInFlight = run
    return run
  }

  const buildCatalogCacheKey = (currentCatalogView, descriptors, settingsDefaults) => {
    const envKey = `${process.env.OMNIMUX_TEXT_DEFAULT_MODEL ?? ''}\0${process.env.OMNIMUX_IMAGE_MODEL ?? ''}\0${process.env.OMNIMUX_VIDEO_MODEL ?? ''}\0${process.env.OMNIMUX_AUDIO_MODEL ?? ''}`
    let piAiRev = ''
    if (descriptors === 'err') {
      piAiRev = 'err'
    } else if (descriptors !== undefined) {
      const desc = findDescriptor(descriptors, PI_AI_NAMESPACE)
      if (desc && desc.revision !== undefined) piAiRev = String(desc.revision)
    }
    const settingsKey = JSON.stringify(settingsDefaults ?? null)
    return {
      snapshot: currentCatalogView.snapshot,
      digest: currentCatalogView.digest ?? null,
      source: currentCatalogView.source ?? '',
      liveLlmSnapshotGen,
      catalogRevision,
      envKey,
      piAiRev,
      settingsKey,
    }
  }

  const catalogKeysEqual = (a, b) => (
    a.snapshot === b.snapshot
    && a.digest === b.digest
    && a.source === b.source
    && a.liveLlmSnapshotGen === b.liveLlmSnapshotGen
    && a.catalogRevision === b.catalogRevision
    && a.envKey === b.envKey
    && a.piAiRev === b.piAiRev
    && a.settingsKey === b.settingsKey
  )

  const getCachedCatalogEntry = () => {
    const currentCatalogView = accountCatalog.resolve()
    const settingsService = getSettings()
    let descriptors
    if (settingsService && typeof settingsService.describe === 'function') {
      try {
        descriptors = readDescriptors(settingsService)
      } catch (error) {
        descriptors = 'err'
        ctx.logger?.warn?.('omnimux: settings describe failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const settingsDefaults = readOmnimuxSettings(descriptors === 'err' ? undefined : descriptors)
    const key = buildCatalogCacheKey(currentCatalogView, descriptors, settingsDefaults)
    if (catalogCache && catalogKeysEqual(catalogCache.key, key)) {
      return catalogCache
    }
    const rawToolModel = typeof settingsDefaults?.toolModel === 'string' ? settingsDefaults.toolModel.trim() : ''
    const configuredToolModel = rawToolModel && rawToolModel !== 'auto' ? rawToolModel : ''
    const body = Object.freeze({
      ...buildModelCatalog({
        text: hub.text,
        media: hub.media,
        gate: hub.gate,
        env: process.env,
        settingsDefaults,
        // P1b: the runtime catalog follows the refreshed gateway view, so the
        // composer, the canvas and the submit guard all read one snapshot.
        snapshot: currentCatalogView.snapshot,
        snapshotSource: currentCatalogView.source,
        snapshotDigest: currentCatalogView.digest,
      }),
      // Session-reachable provider:model pairs for the tool-model picker.
      tools: listSessionModels(settingsService, liveLlmModelSnapshot, descriptors === 'err' ? undefined : descriptors),
      ...(configuredToolModel ? { toolModel: configuredToolModel } : {}),
    })
    catalogCache = { key, body, buf: null, etag: '' }
    return catalogCache
  }

  const listCatalog = () => getCachedCatalogEntry().body

  const listCatalogResponse = () => {
    const entry = getCachedCatalogEntry()
    if (!entry.buf) {
      const json = JSON.stringify(entry.body)
      if (SECRET_PATTERN.test(json)) {
        return { body: entry.body, buf: null, etag: '' }
      }
      entry.buf = Buffer.from(json, 'utf8')
      entry.etag = `"${createHash('sha256').update(entry.buf).digest('hex').slice(0, 16)}"`
    }
    return { body: entry.body, buf: entry.buf, etag: entry.etag }
  }

  const catalogDiagnostics = createCatalogDiagnostics({
    live: { resolve: accountCatalog.diagnosticsView },
    refresher: accountCatalog,
    listCatalog,
  })

  const cloudChatSync = deps.cloudChatSync ?? createCloudChatRouteSync({
    modelKeys,
    siteBaseUrl,
    catalogGatewayBaseUrl: siteBaseUrl === DEFAULT_SITE ? DEFAULT_MEDIA.providers.omnimux.baseUrl : siteBaseUrl,
    getCredentials,
    getSettings: () => (typeof ctx.get === 'function' ? ctx.get('settings') : undefined),
    getConfigEditor,
    notifyModelsUpdated: (provider) => {
      ctx.emit?.('llm/models-updated', provider)
      hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
      ctx.emit?.('omnimux/model-catalog-updated')
    },
    log: logHubSync,
  })

  const runCloudChatSync = (options = {}) => runOutsideHmr(async () => {
    if (cloudSyncRetryTimer) {
      clearTimeout(cloudSyncRetryTimer)
      cloudSyncRetryTimer = null
    }
    if (disposed) return { ok: false, state: 'disposed' }
    const mode = options.mode || 'sync'
    const retryStep = Number.isInteger(options.retryStep) ? options.retryStep : 0
    try {
      let res
      if (mode === 'clear') {
        return await cloudChatSync.clear()
      }
      if (mode === 'pending') {
        res = await cloudChatSync.syncIfPending({ retryStep })
      } else {
        res = await cloudChatSync.sync({
          autoSelect: options.autoSelect !== false,
          verify: options.verify === true,
          resetSuppressed: options.resetSuppressed !== false,
          retryStep,
        })
      }
      if (!disposed && res?.retryable === true && retryStep < RETRY_DELAYS_MS.length) {
        cloudSyncRetryTimer = setTimeout(() => {
          cloudSyncRetryTimer = null
          if (!disposed) void runCloudChatSync({ ...options, retryStep: retryStep + 1 })
        }, RETRY_DELAYS_MS[retryStep])
        cloudSyncRetryTimer.unref?.()
      }
      return res
    } catch (error) {
      logHubSync('cloud-chat-sync-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
      return { ok: false, state: 'unavailable' }
    }
  })

  const onCloudAuthChanged = async (reason) => {
    if (reason === 'logout' || reason === 'token-invalid') {
      await runCloudChatSync({ mode: 'clear' })
      return
    }
    if (reason === 'status-logged-in') {
      await runCloudChatSync({ mode: 'pending' })
      return
    }
    if (reason === 'model-key-selected') {
      await runCloudChatSync({ mode: 'sync', autoSelect: false, verify: false, resetSuppressed: true })
      return
    }
    await runCloudChatSync({ mode: 'sync', autoSelect: true, verify: true, resetSuppressed: true })
  }

  // The composer's text-model list is a settings surface of the pi-ai
  // provider route. Keep it in step with the hub across both legacy
  // settings.register hosts and DSH 0.2.2-rc.5 SettingsForms + configEditor hosts.
  const composerSync = deps.composerSync ?? createComposerListSync({
    getSettings: () => (typeof ctx.get === 'function' ? ctx.get('settings') : undefined),
    getConfigEditor,
    getAgentDefaultModel: () => (typeof ctx.get === 'function' ? ctx.get('agentDefaultModel') : undefined),
    log: logHubSync,
  })

  const syncComposerList = (retryStep = 0) => runOutsideHmr(async () => {
    if (composerRetryTimer) {
      clearTimeout(composerRetryTimer)
      composerRetryTimer = null
    }
    if (disposed) return
    const current = readOmnimuxSettings()
    const hiddenIds = current && typeof current === 'object' ? current.composerHiddenModels : undefined
    let hubText
    try {
      hubText = listCatalog().text
    } catch (error) {
      // `buildModelCatalog` is fail-closed: an unhealthy contract throws
      // rather than serving a partial directory. The composer keeps its last
      // accepted list, and plugin startup must not fail because of it.
      logHubSync('composer-list-hub-unavailable', {
        message: error instanceof Error ? error.message : String(error),
      })
      return
    }
    composerWriteDepth += 1
    try {
      const res = await composerSync.sync({ hubText, hiddenIds })
      if (res && res.reason !== 'unchanged') {
        logHubSync('composer-list-sync', {
          reason: res.reason,
          written: res.written,
          modelIds: res.modelIds,
        })
      }
      // If llm-pi-ai settings namespace registration lagged behind in
      // Cordis startup order, back off and retry up to 3 times so the list
      // converges without waiting for an external settings change.
      if (!disposed && res && res.reason === 'namespace-absent' && retryStep < RETRY_DELAYS_MS.length) {
        composerRetryTimer = setTimeout(() => {
          composerRetryTimer = null
          if (!disposed) void syncComposerList(retryStep + 1)
        }, RETRY_DELAYS_MS[retryStep])
        composerRetryTimer.unref?.()
      }
    } catch (error) {
      logHubSync('composer-list-write-failed', {
        message: error instanceof Error ? error.message : String(error),
      })
    } finally {
      composerWriteDepth = Math.max(0, composerWriteDepth - 1)
      if (composerWriteDepth === 0 && pendingExternalPiAiUpdate && !disposed) {
        pendingExternalPiAiUpdate = false
        void refreshLiveLlmSnapshot()
        scheduleComposerSync()
      }
    }
  })

  const scheduleComposerSync = () => {
    if (disposed || composerEventTimer) return
    composerEventTimer = runOutsideHmr(() => setImmediate(() => {
      composerEventTimer = null
      if (!disposed) void syncComposerList(0)
    }))
  }

  const reconcileSubRoutes = deps.reconcileSubscriptions ?? reconcileSubscriptionRoutes
  const syncCliGrantFn = deps.syncCliGrant ?? syncLocalCliGrant
  const readCliGrantFn = deps.readCliGrant

  const runCliGrantSync = (agentId, { forceOnAuthFailure = false } = {}) => {
    if (disposed) return Promise.resolve({ ok: true, updated: false, reason: 'disposed' })
    const key = `${agentId}:${forceOnAuthFailure ? 'force' : 'normal'}`
    const existing = inFlightCliGrantSyncs.get(key)
    if (existing) return existing
    const task = Promise.resolve().then(() => {
      if (disposed) return { ok: true, updated: false, reason: 'disposed' }
      return syncCliGrantFn({
        settings: getSettings(),
        configEditor: getConfigEditor(),
        credentials: getCredentials(),
        agentId,
        forceOnAuthFailure,
        ...(readCliGrantFn ? { readCliGrant: readCliGrantFn } : {}),
      })
    }).then((result) => {
      if (result?.updated === true) {
        cliGrantRevisions.set(agentId, (cliGrantRevisions.get(agentId) ?? 0) + 1)
        cliGrantUpdatedAt.set(agentId, Date.now())
      }
      return result
    }).finally(() => {
      if (inFlightCliGrantSyncs.get(key) === task) inFlightCliGrantSyncs.delete(key)
    })
    inFlightCliGrantSyncs.set(key, task)
    return task
  }

  const recordSessionDispatchRevision = (sessionId, agentId, rev) => {
    if (sessionId === undefined || sessionId === null || sessionId === '') return
    const key = `${agentId}:${String(sessionId)}`
    if (sessionDispatchRevs.has(key)) sessionDispatchRevs.delete(key)
    sessionDispatchRevs.set(key, rev)
    if (sessionDispatchRevs.size > MAX_SESSION_DISPATCH_ENTRIES) {
      const oldestKey = sessionDispatchRevs.keys().next().value
      if (oldestKey !== undefined) sessionDispatchRevs.delete(oldestKey)
    }
  }

  const runSubscriptionReconcile = () => {
    if (disposed) return
    const credentials = getCredentials()
    const settingsService = getSettings()
    const editor = getConfigEditor()
    if (!credentials || (!settingsService && !editor)) return
    if (reconcileInFlight) {
      reconcilePending = true
      return
    }
    runOutsideHmr(() => {
      reconcileInFlight = Promise.resolve().then(() => {
        if (disposed) return []
        const cred = getCredentials()
        const s = getSettings()
        const ed = getConfigEditor()
        if (!cred || (!s && !ed)) return []
        return reconcileSubRoutes({
          settings: s,
          configEditor: ed,
          credentials: cred,
          syncCliGrant: ({ agentId, forceOnAuthFailure = false }) => runCliGrantSync(agentId, { forceOnAuthFailure }),
          ...(readCliGrantFn ? { readCliGrant: readCliGrantFn } : {}),
        })
      }).then((removed) => {
        if (!disposed && Array.isArray(removed) && removed.length > 0) {
          hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
          ctx.emit?.('omnimux/model-catalog-updated')
        }
      }).catch((error) => {
        console.warn('[omnimux] subscription route reconcile failed:', error instanceof Error ? error.message : String(error))
      }).finally(() => {
        reconcileInFlight = null
        if (!disposed && reconcilePending) {
          reconcilePending = false
          runSubscriptionReconcile()
        }
      })
    })
  }

  const dispose = () => {
    disposed = true
    reconcilePending = false
    liveLlmRefreshPending = false
    pendingExternalPiAiUpdate = false
    inFlightCliGrantSyncs.clear()
    sessionDispatchRevs.clear()
    disposeAcpAdapters()
    const currentSettings = getSettings()
    unmarkSettingsEventBacked(currentSettings)
    invalidateDescribeCache(currentSettings)
    if (composerEventTimer) {
      clearImmediate(composerEventTimer)
      composerEventTimer = null
    }
    if (adapterRefresh) {
      clearImmediate(adapterRefresh)
      adapterRefresh = null
    }
    if (composerRetryTimer) {
      clearTimeout(composerRetryTimer)
      composerRetryTimer = null
    }
    if (cloudSyncRetryTimer) {
      clearTimeout(cloudSyncRetryTimer)
      cloudSyncRetryTimer = null
    }
    if (typeof stopScopeWatch === 'function') {
      stopScopeWatch()
      stopScopeWatch = null
    }
  }

  /**
   * Register optional programmable settings scope, attach host event/document listeners,
   * bind `configEditor` injection with cleanup, and trigger initial model syncs.
   * @returns {any | undefined} Legacy registered settings service when present.
   */
  const start = () => {
    // settings.register 仅在旧版可编程注册宿主上存在；DSH 0.2.2-rc.5 的 SettingsForms
    // 提供 describe/update/mutate，而无 register/get。按需注册命名空间，其余同步逻辑统一在外部执行。
    const omnimuxSettingsService = getSettings()
    ensureEventBackedSettings(omnimuxSettingsService)
    let legacySettings = undefined
    if (omnimuxSettingsService && typeof omnimuxSettingsService.register === 'function') {
      legacySettings = omnimuxSettingsService
      registeredScope = omnimuxSettingsService.register('omnimux', SettingsConfig, {
        base: {
          defaultTextModel: '',
          defaultImageModel: '',
          defaultVideoModel: '',
          defaultAudioModel: '',
        },
      })
    }

    if (registeredScope && typeof registeredScope.watch === 'function') {
      stopScopeWatch = registeredScope.watch(() => {
        if (disposed) return
        invalidateCatalogCache()
        onOmnimuxSettingsChanged?.()
        ctx.emit?.('omnimux/model-catalog-updated')
        scheduleComposerSync()
      })
    }
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => dispose, 'omnimux: route & composer sync timers')
    }

    // Subscription route lifecycle, cloud chat route sync, & live ctx.llm model snapshot
    // work across both legacy settings.register hosts and DSH 0.2.2-rc.5 schema-backed hosts.
    if (typeof ctx.on === 'function') {
      ctx.on('session/disposed', (session) => {
        if (disposed) return
        const sid = typeof session === 'string' ? session : (session?.id ?? session?.sessionId ?? '')
        stopAcpSession(sid)
      })
      ctx.on('session/event', (event) => {
        if (disposed || event?.type !== 'session/disposed') return
        const sid = event?.sessionId || event?.session?.id
        stopAcpSession(sid)
      })
      ctx.on('llm/adapters-updated', () => {
        invalidateCatalogCache()
        // Cordis emits once per provider, including while tearing down the app.
        // Read the settled registry once, or cancel the work if the hub also unloads.
        if (disposed || adapterRefresh) return
        adapterRefresh = runOutsideHmr(() => setImmediate(() => {
          adapterRefresh = null
          if (disposed) return
          void syncComposerList(0)
          void refreshLiveLlmSnapshot()
          if (getCredentials()) {
            void runCloudChatSync({ mode: 'pending' })
          }
        }))
      })
      ctx.on('llm/models-updated', () => {
        invalidateCatalogCache()
        void refreshLiveLlmSnapshot()
      })
      ctx.on('omnimux/model-catalog-updated', () => {
        invalidateCatalogCache()
        scheduleComposerSync()
      })
      ctx.on('credentials/record-updated', () => {
        if (disposed) return
        invalidateCatalogCache()
        runSubscriptionReconcile()
        void refreshLiveLlmSnapshot().then(() => {
          if (disposed) return
          hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
          ctx.emit?.('omnimux/model-catalog-updated')
        })
      })
      ctx.on('credentials/reference-updated', (ref) => {
        if (disposed) return
        if (ref === OMNIMUX_EXPLICIT_API_KEY_REF || ref === 'OMNIMUX_TOKEN' || ref === 'OMNIMUX_ACCESS_TOKEN') {
          if (getCredentials()) {
            void runCloudChatSync({ mode: 'pending' })
          }
        }
        if (ref === OMNIMUX_CLOUD_API_KEY_REF || ref === OMNIMUX_EXPLICIT_API_KEY_REF || ref === 'OMNIMUX_TOKEN') {
          invalidateCatalogCache()
          void refreshLiveLlmSnapshot().then(() => {
            if (disposed) return
            hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
            ctx.emit?.('omnimux/model-catalog-updated')
          })
        }
      })
      ctx.on('settings/document-updated', (ns) => {
        if (disposed) return
        invalidateDescribeCache(getSettings())
        if (ns === 'omnimux' || ns === PI_AI_NAMESPACE) {
          invalidateCatalogCache()
          if (ns === 'omnimux') {
            onOmnimuxSettingsChanged?.()
            hubEvents.emit({ type: 'omnimux:model-catalog-updated' })
            ctx.emit?.('omnimux/model-catalog-updated')
          }
          if (ns === PI_AI_NAMESPACE && composerWriteDepth > 0) {
            pendingExternalPiAiUpdate = true
            return
          }
          void refreshLiveLlmSnapshot()
          scheduleComposerSync()
        }
      })
      ctx.on('llm/stream', (options, next) => {
        if (disposed) return next()
        const agentId = agentIdForSubscriptionProvider(options?.provider)
        if (!agentId) return next()
        const credentials = getCredentials()
        const settingsService = getSettings()
        const editor = getConfigEditor()
        if (!credentials || (!settingsService && !editor)) return next()
        if (!isCliOwnedSubscriptionRoute(settingsService, editor, agentId)) return next()
        return (async function* () {
          if (!options?.signal?.aborted) {
            try {
              await runCliGrantSync(agentId, { forceOnAuthFailure: false })
            } catch (error) {
              ctx.logger?.warn?.('omnimux: pre-request CLI grant sync failed', {
                agentId,
                message: error instanceof Error ? error.message : String(error),
              })
            }
          }
          recordSessionDispatchRevision(options?.sessionId, agentId, cliGrantRevisions.get(agentId) ?? 0)
          yield* next()
        })()
      })
      ctx.on('agent/request-finish', async (payload, next) => {
        if (disposed || payload?.reason?.kind !== 'error' || payload.reason.failure?.code !== 'AUTH') {
          return next()
        }
        if (payload.signal?.aborted) return next()
        const agentId = agentIdForSubscriptionProvider(payload.config?.provider)
        if (!agentId) return next()
        const credentials = getCredentials()
        const settingsService = getSettings()
        const editor = getConfigEditor()
        if (!credentials || (!settingsService && !editor)) return next()
        if (!isCliOwnedSubscriptionRoute(settingsService, editor, agentId)) return next()

        const scope = payload.agent?.session ?? payload.agent
        if (!scope || typeof scope !== 'object') return next()
        const stepKey = `${payload.turn ?? ''}:${payload.step ?? ''}`
        let attempted = authRecoveryAttempts.get(scope)
        if (!attempted) {
          attempted = new Set()
          authRecoveryAttempts.set(scope, attempted)
        }
        if (attempted.has(stepKey)) return next()
        attempted.add(stepKey)

        let synced = null
        try {
          synced = await runCliGrantSync(agentId, { forceOnAuthFailure: true })
        } catch (error) {
          ctx.logger?.warn?.('omnimux: AUTH recovery CLI grant sync failed', {
            agentId,
            message: error instanceof Error ? error.message : String(error),
          })
          return next()
        }
        if (payload.signal?.aborted) return undefined
        if (disposed) return next()
        const sessionId = payload.agent?.session?.id ?? payload.sessionId
        const currentRev = cliGrantRevisions.get(agentId) ?? 0
        const revKey = sessionId !== undefined && sessionId !== null && sessionId !== '' ? `${agentId}:${String(sessionId)}` : ''
        const dispatchedRev = revKey ? sessionDispatchRevs.get(revKey) : undefined
        const updatedAt = cliGrantUpdatedAt.get(agentId) ?? 0
        const advancedSinceDispatch = (dispatchedRev !== undefined && currentRev > dispatchedRev)
          || (dispatchedRev === undefined && updatedAt > 0 && typeof payload.startTime === 'number' && updatedAt >= payload.startTime)
        if (synced?.updated === true || advancedSinceDispatch) return { kind: 'retry' }
        return next()
      })
    }

    void syncComposerList(0)
    void refreshLiveLlmSnapshot()
    runSubscriptionReconcile()
    if (getCredentials() || typeof ctx.inject !== 'function') {
      void runCloudChatSync({ mode: 'sync', autoSelect: true, verify: false, resetSuppressed: true })
    }

    // Credentials and ConfigEditor may arrive after apply time in Cordis boot order;
    // wait for them before issuing initial credential-backed syncs.
    if (typeof ctx.inject === 'function') {
      ctx.inject(['settings'], (settingsCtx) => {
        const s = settingsCtx?.settings ?? settingsCtx?.get?.('settings') ?? null
        if (!s || disposed) return
        ensureEventBackedSettings(s)
        settingsCtx?.effect?.(() => () => {
          unmarkSettingsEventBacked(s)
        }, 'omnimux: settings event-backed mark')
      })
      ctx.inject(['credentials'], (credCtx) => {
        const injected = credCtx?.credentials ?? credCtx?.get?.('credentials') ?? null
        injectedCredentials = injected
        credCtx?.effect?.(() => () => {
          if (injectedCredentials === injected) injectedCredentials = null
        }, 'omnimux: credentials ref')
        if (disposed) return
        runSubscriptionReconcile()
        void refreshLiveLlmSnapshot()
        void runCloudChatSync({ mode: 'sync', autoSelect: true, verify: false, resetSuppressed: true })
      })
      ctx.inject(['configEditor'], (editorCtx) => {
        const injected = editorCtx?.configEditor ?? editorCtx?.get?.('configEditor') ?? null
        injectedConfigEditor = injected
        editorCtx?.effect?.(() => () => {
          if (injectedConfigEditor === injected) injectedConfigEditor = null
        }, 'omnimux: configEditor ref')
        if (disposed) return
        runSubscriptionReconcile()
        void refreshLiveLlmSnapshot()
        scheduleComposerSync()
        if (getCredentials()) {
          void runCloudChatSync({ mode: 'pending' })
        }
      })
    }

    return legacySettings
  }

  return {
    listCatalog,
    listCatalogResponse,
    catalogDiagnostics,
    refreshLiveLlmSnapshot,
    runCloudChatSync,
    onCloudAuthChanged,
    syncComposerList,
    getConfigEditor,
    getCredentials,
    readOmnimuxSettings,
    start,
    dispose,
  }
}
