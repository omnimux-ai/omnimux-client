import { isDeepStrictEqual } from 'node:util'
import { invalidateDescribeCache } from '../settings/describe-cache.js'
import {
  readLocalCliOAuthGrantAsync,
  shouldAdoptLocalCliGrant,
  SUBSCRIPTION_PROVIDERS,
  subscriptionSpecFor,
} from './cli-credential-import.js'
import {
  extractPiAiProfileFromDescriptor,
  findDescriptor,
  findPiAiConfigEntry,
  PI_AI_NAMESPACE,
  readPiAiProviderProfile,
  withPiAiDescriptorRetry,
} from '../settings/pi-ai-store.js'

export { readPiAiProviderProfile }

// Tracks in-flight subscription route activations per providerId so background
// reconciliation never deletes a keyless route before credentials.modifyRecord commits.
const activeSubscriptionActivations = new Map()

const BYOK_DISPLAY_NAMES = Object.freeze({
  anthropic: 'Anthropic (BYOK)',
  openai: 'OpenAI (BYOK)',
  azure: 'Azure OpenAI (BYOK)',
  google: 'Google Gemini (BYOK)',
  ollama: 'Ollama Cloud (BYOK)',
  senseaudio: 'SenseAudio (BYOK)',
  aihubmix: 'AIHubMix (BYOK)',
  openrouter: 'OpenRouter (BYOK)',
  siliconflow: 'SiliconFlow (BYOK)',
  fal: 'Fal (BYOK)',
  custom: 'Custom (BYOK)',
})

const BYOK_API_PROTOCOL = Object.freeze({
  anthropic: 'anthropic-messages',
})

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

/** @param {string} provider */
export function byokPiAiRouteId(provider) {
  const normalized = nonEmptyString(provider).toLowerCase().replace(/[^a-z0-9-]/g, '-')
  return normalized ? `byok-${normalized}` : ''
}

/** @param {string} provider */
export function byokPiAiApiFor(provider) {
  const key = nonEmptyString(provider).toLowerCase()
  return BYOK_API_PROTOCOL[key] || 'openai-completions'
}

/** @param {string} provider */
export function byokPiAiDisplayName(provider) {
  const key = nonEmptyString(provider).toLowerCase()
  return BYOK_DISPLAY_NAMES[key] || `${key.toUpperCase()} (BYOK)`
}

function resolveEntry(configEditor) {
  return findPiAiConfigEntry(configEditor, {
    onError: (error) => {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] llm-route-sync configEditor entries failed:', error?.message || 'error')
    },
  })
}

/**
 * Atomically set or unset one `providers.<routeId>` entry in `llm-pi-ai` while
 * preserving `providers.omnimux` and every unrelated route untouched.
 * @param {{ settings?: any, configEditor?: any, routeId: string, value: Record<string, unknown> | undefined, protectApiKey?: boolean }} input
 * @returns {Promise<{ ok: boolean, changed: boolean, reason: string, error?: unknown }>}
 */
export async function mutatePiAiProviderRoute({ settings, configEditor, routeId, value, protectApiKey = false }) {
  if (!routeId) return { ok: false, changed: false, reason: 'invalid-route' }

  const apiKeyRoute = { ok: false, changed: false, reason: 'api-key-route-exists' }
  const op = value === undefined
    ? { op: 'unset', path: ['providers', routeId] }
    : { op: 'set', path: ['providers', routeId], value }

  if (settings && typeof settings.describe === 'function' && typeof settings.mutate === 'function') {
    const mutated = await withPiAiDescriptorRetry(
      settings,
      async (descriptor) => {
        if (protectApiKey && nonEmptyString(extractPiAiProfileFromDescriptor(descriptor, routeId)?.apiKeyEnv)) {
          return apiKeyRoute
        }
        if (value === undefined) {
          const userHas = isPlainObject(descriptor.user?.providers) && Object.prototype.hasOwnProperty.call(descriptor.user.providers, routeId)
          const baseHas = isPlainObject(descriptor.base?.providers) && Object.prototype.hasOwnProperty.call(descriptor.base.providers, routeId)
          if (!userHas && !baseHas) {
            return { ok: true, changed: false, reason: 'already-absent' }
          }
        }
        await settings.mutate(PI_AI_NAMESPACE, [op], descriptor.revision)
        return { ok: true, changed: true, reason: value === undefined ? 'unset' : 'set' }
      },
      {
        onDescribeError: (error) => {
          console.warn('[omnimux] llm-route-sync describe failed:', error instanceof Error ? error.message : String(error))
        },
        onConflict: () => {
          if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] llm-route-sync retrying mutate after conflict')
        },
      },
    )
    if (mutated.status === 'ok') return mutated.value
    if (mutated.status === 'describe-failed') {
      return { ok: false, changed: false, reason: 'describe-failed', error: mutated.error }
    }
    if (mutated.status === 'write-failed') {
      console.warn('[omnimux] llm-route-sync mutate failed:', mutated.error instanceof Error ? mutated.error.message : String(mutated.error))
    }
  }

  // Fallback for hosts where settings.mutate is absent (or tests providing only settings.update).
  if (value !== undefined && settings && typeof settings.describe === 'function' && typeof settings.update === 'function') {
    const updated = await withPiAiDescriptorRetry(
      settings,
      async (descriptor) => {
        if (protectApiKey && nonEmptyString(extractPiAiProfileFromDescriptor(descriptor, routeId)?.apiKeyEnv)) {
          return apiKeyRoute
        }
        await settings.update(PI_AI_NAMESPACE, { providers: { [routeId]: value } }, descriptor.revision)
        return { ok: true, changed: true, reason: 'updated' }
      },
      {
        onDescribeError: (error) => {
          console.warn('[omnimux] llm-route-sync describe failed:', error instanceof Error ? error.message : String(error))
        },
        onConflict: () => {
          if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] llm-route-sync retrying update after conflict')
        },
      },
    )
    if (updated.status === 'ok') return updated.value
    if (updated.status === 'describe-failed') {
      return { ok: false, changed: false, reason: 'describe-failed', error: updated.error }
    }
    if (updated.status === 'write-failed') {
      console.warn('[omnimux] llm-route-sync update failed:', updated.error instanceof Error ? updated.error.message : String(updated.error))
    }
  }

  if (configEditor && typeof configEditor.edit === 'function') {
    const entry = resolveEntry(configEditor)
    if (!entry) return { ok: false, changed: false, reason: 'namespace-absent' }
    try {
      let blocked = false
      await configEditor.edit(entry, (raw, inherited) => {
        const config = isPlainObject(raw) ? raw : {}
        const providers = isPlainObject(config.providers) ? { ...config.providers } : {}
        if (protectApiKey && nonEmptyString(extractPiAiProfileFromDescriptor({ user: config, base: inherited }, routeId)?.apiKeyEnv)) {
          blocked = true
          return raw
        }
        if (value === undefined) delete providers[routeId]
        else providers[routeId] = value
        return { ...config, providers }
      })
      invalidateDescribeCache(settings)
      if (blocked) return apiKeyRoute
      return { ok: true, changed: true, reason: value === undefined ? 'unset-config-editor' : 'set-config-editor' }
    } catch (error) {
      console.warn('[omnimux] llm-route-sync configEditor edit failed:', error instanceof Error ? error.message : String(error))
      return { ok: false, changed: false, reason: 'write-failed', error }
    }
  }

  return { ok: false, changed: false, reason: 'settings-unavailable' }
}

/**
 * Inspect whether a DSH credential record exists, is confirmed missing, or
 * could not be read due to a transient storage error.
 * @param {any} credentials
 * @param {string} recordKey
 * @returns {Promise<'configured' | 'missing' | 'unknown'>}
 */
async function querySubscriptionRecordState(credentials, recordKey) {
  if (!credentials || !recordKey) return 'unknown'
  if (typeof credentials.describeRecord === 'function') {
    try {
      const info = await credentials.describeRecord(recordKey)
      return info?.configured === true ? 'configured' : 'missing'
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] describeRecord failed:', error?.code || 'error')
      return 'unknown'
    }
  }
  if (typeof credentials.readRecord === 'function') {
    try {
      const record = await credentials.readRecord(recordKey)
      return record !== undefined && record !== null ? 'configured' : 'missing'
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] readRecord failed:', error?.code || 'error')
      return 'unknown'
    }
  }
  return 'unknown'
}

/**
 * Check whether a DSH credential record exists for a subscription route.
 * @param {any} credentials
 * @param {string} recordKey
 * @returns {Promise<boolean>}
 */
export async function hasStoredSubscriptionRecord(credentials, recordKey) {
  return (await querySubscriptionRecordState(credentials, recordKey)) === 'configured'
}

/**
 * List currently routable models for a registered `ctx.llm` provider.
 * Retries once after a microtask when `loader/volatile-update` settles asynchronously.
 * @param {any} llm
 * @param {string} providerId
 * @returns {Promise<Array<{ id: string, name: string }>>}
 */
export async function listLiveProviderModels(llm, providerId, expectedModels, { retryDelays, signal } = {}) {
  if (!llm || typeof llm.listModels !== 'function' || !providerId) return []
  const delays = retryDelays ?? (expectedModels ? [0, 20, 100, 250] : [0, 10])
  for (const delay of delays) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    signal?.throwIfAborted()
    try {
      const models = await llm.listModels(providerId)
      if (Array.isArray(models) && models.length > 0) {
        const rows = models
          .filter((model) => model && typeof model.id === 'string' && model.id.trim())
          .map((model) => ({
            id: model.id.trim(),
            name: nonEmptyString(model.name) || model.id.trim(),
          }))
        if (!expectedModels || (rows.length === expectedModels.length
          && rows.every((row, index) => row.id === expectedModels[index].id))) return rows
      }
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] listModels retrying:', providerId, error?.message || 'error')
    }
  }
  return []
}

/**
 * Pick the deterministic default model for a subscription provider strictly from
 * its live routable models — never inventing an unlisted model id.
 * @param {{ preferredDefaultModels?: readonly string[] }} spec
 * @param {Array<{ id: string }>} liveModels
 * @param {string} [preferredModel]
 */
export function pickSubscriptionModel(spec, liveModels, preferredModel = '') {
  const ids = liveModels.map((item) => item.id)
  if (ids.length === 0) return ''
  const chosen = nonEmptyString(preferredModel)
  if (chosen && ids.includes(chosen)) return chosen
  for (const candidate of spec?.preferredDefaultModels ?? []) {
    if (ids.includes(candidate)) return candidate
  }
  return ids[0]
}

/**
 * Activate a subscription provider route in `settings('llm-pi-ai')` after
 * verifying that its `ctx.credentials` grant record is stored.
 *
 * Refuses to overwrite an existing route that carries an explicit `apiKeyEnv`
 * (e.g. a user-configured Anthropic API key route in DSH Models settings).
 */
export async function activateSubscriptionRoute({
  settings,
  configEditor,
  credentials,
  llm,
  agentId,
  preferredModel = '',
  cliModels,
  cliGrant,
  previousGrant,
  onReady,
  preserveModels = false,
  signal,
}) {
  signal?.throwIfAborted()
  const spec = subscriptionSpecFor(agentId)
  if (!spec) return { ok: false, error: 'unsupported-agent' }

  const stored = cliGrant || await hasStoredSubscriptionRecord(credentials, spec.recordKey)
  if (!stored) return { ok: false, error: 'credential-missing', providerId: spec.providerId }

  const existing = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
  if (existing && nonEmptyString(existing.apiKeyEnv)) {
    return { ok: false, error: 'api-key-route-exists', providerId: spec.providerId }
  }

  if (Array.isArray(cliModels) && cliModels.length === 0) {
    return { ok: false, error: 'cli-models-unavailable', providerId: spec.providerId }
  }
  const profile = { ...spec.profile }
  if (cliModels) profile.models = cliModels
  else if (preserveModels && existing?.models?.length) profile.models = existing.models

  let rollbackBinding
  let preserveSource = false
  let routeWritten = false
  let complete = false
  const route = { settings, configEditor, routeId: spec.providerId, protectApiKey: true }
  function assertCliRoute() {
    if (!cliModels) return
    const current = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
    if (nonEmptyString(current?.apiKeyEnv)) {
      throw Object.assign(new Error('api-key-route-exists'), { status: 409 })
    }
    if (!current) throw Object.assign(new Error('cli-models-not-registered'), { status: 409 })
  }
  const activeCount = (activeSubscriptionActivations.get(spec.providerId) ?? 0) + 1
  activeSubscriptionActivations.set(spec.providerId, activeCount)
  try {
    signal?.throwIfAborted()
    const written = await mutatePiAiProviderRoute({ ...route, value: profile })
    if (!written.ok) return { ok: false, error: written.reason || 'route-write-failed', providerId: spec.providerId }
    routeWritten = true

    const liveModels = await listLiveProviderModels(llm, spec.providerId, cliModels, { signal })
    signal?.throwIfAborted()
    if (liveModels.length === 0) {
      return { ok: false, error: cliModels ? 'cli-models-not-registered' : 'composer-models-unavailable', providerId: spec.providerId }
    }
    const stillStored = cliGrant || await hasStoredSubscriptionRecord(credentials, spec.recordKey)
    signal?.throwIfAborted()
    if (!stillStored) return { ok: false, error: 'credential-missing', providerId: spec.providerId }
    const defaultModel = pickSubscriptionModel(cliModels ? null : spec, liveModels, preferredModel)
    const prepareBinding = async () => {
      assertCliRoute()
      if (onReady) {
        rollbackBinding = await onReady(defaultModel)
        assertCliRoute()
      }
    }
    if (cliGrant) {
      // The keyless route can register its model metadata before the grant is stored.
      // Commit under the credentials lock so a failed import never needs to delete a grant.
      await credentials.modifyRecord(spec.recordKey, async (current) => {
        if (!isDeepStrictEqual(current, previousGrant)) {
          throw Object.assign(new Error('cli-account-changed'), { status: 409 })
        }
        await prepareBinding()
        return cliGrant
      })
      invalidateDescribeCache(settings)
      try {
        assertCliRoute()
      } catch (error) {
        if (previousGrant === undefined) {
          // This grant is already durable. Keep its source to prevent reopening it as native OAuth.
          preserveSource = true
        } else {
          await credentials.modifyRecord(spec.recordKey, async (current) =>
            isDeepStrictEqual(current, cliGrant) ? previousGrant : undefined)
          invalidateDescribeCache(settings)
        }
        throw error
      }
    } else {
      await prepareBinding()
    }
    signal?.throwIfAborted()
    complete = true
    return { ok: true, providerId: spec.providerId, models: liveModels.map((item) => item.id), defaultModel }
  } finally {
    try {
      if (!complete && cliModels) {
        try {
          await rollbackBinding?.({ preserveSource })
        } finally {
          if (routeWritten) {
            const restored = await mutatePiAiProviderRoute({ ...route, value: existing ?? undefined })
            if (!restored.ok && restored.reason !== 'api-key-route-exists') throw new Error('cli-catalog-rollback-failed')
          }
        }
      }
    } finally {
      const remaining = (activeSubscriptionActivations.get(spec.providerId) ?? 1) - 1
      if (remaining > 0) activeSubscriptionActivations.set(spec.providerId, remaining)
      else activeSubscriptionActivations.delete(spec.providerId)
    }
  }
}

export function findDefaultModelEntry(editor) {
  const entries = editor?.entries().filter(({ options }) => options.name === '@deepseek-ai/dsh-agent-default-model')
  return entries?.length === 1 ? entries[0] : undefined
}

export async function saveSubscriptionDefault(agentDefaultModel, { providerId, defaultModel }, {
  editor, settings, expectedSelection, expectedRevision, hasNewerSelection,
} = {}) {
  if (!defaultModel || typeof agentDefaultModel?.saveSelection !== 'function') return false
  const isCurrent = () => {
    const current = agentDefaultModel.currentSelection?.()
    return current?.provider === providerId && current?.model === defaultModel
  }
  try {
    const selection = { provider: providerId, model: defaultModel }
    if (editor === null) return false
    if (editor) {
      const entry = findDefaultModelEntry(editor)
      if (!entry || !Number.isSafeInteger(expectedRevision)) return false
      // The DSH configuration editor serializes this comparison with composer writes.
      await editor.edit(entry, (current) => {
        const revision = findDescriptor(settings?.describe?.(), entry.options.id)?.revision
        if (hasNewerSelection?.() || revision !== expectedRevision || !isDeepStrictEqual(expectedSelection, agentDefaultModel.currentSelection())) {
          throw Object.assign(new Error('runtime-settings-conflict'), { code: 'SETTINGS_CONFLICT' })
        }
        return isCurrent() ? current : selection
      })
    } else {
      if (isCurrent()) return true
      await agentDefaultModel.saveSelection(selection)
    }
    return isCurrent()
  } catch (error) {
    if (error?.code === 'SETTINGS_CONFLICT') throw error
    console.warn('[omnimux] subscription default model could not be saved')
    return false
  }
}

/**
 * Disconnect a subscription provider: delete its `ctx.credentials` record (when
 * requested) and remove its keyless route from `settings('llm-pi-ai')` so no
 * unauthenticated zombie models linger in the composer dropdown.
 */
export async function deactivateSubscriptionRoute({
  settings,
  configEditor,
  credentials,
  agentId,
  deleteCredential = true,
}) {
  const spec = subscriptionSpecFor(agentId)
  if (!spec) return { ok: false, error: 'unsupported-agent' }

  const existingBefore = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
  const hadKeylessRoute = Boolean(existingBefore && !nonEmptyString(existingBefore.apiKeyEnv))

  if (deleteCredential && credentials && typeof credentials.deleteRecord === 'function') {
    await credentials.deleteRecord(spec.recordKey)
  }

  const existing = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
  if (!existing) {
    return { ok: true, providerId: spec.providerId, routeRemoved: hadKeylessRoute }
  }
  if (nonEmptyString(existing.apiKeyEnv)) {
    return { ok: true, providerId: spec.providerId, routeRemoved: false }
  }

  const removed = await mutatePiAiProviderRoute({
    settings,
    configEditor,
    routeId: spec.providerId,
    value: undefined,
    protectApiKey: true,
  })
  if (removed.reason === 'api-key-route-exists') return { ok: true, providerId: spec.providerId, routeRemoved: false }
  return {
    ok: removed.ok,
    providerId: spec.providerId,
    routeRemoved: removed.ok && (removed.changed || hadKeylessRoute),
    ...(removed.ok ? {} : { error: removed.reason }),
  }
}

function readOmnimuxCliCatalogSource(settings, configEditor, agentId) {
  if (!agentId) return ''
  if (settings && typeof settings.describe === 'function') {
    try {
      const descriptor = findDescriptor(settings.describe(), 'omnimux')
      if (descriptor) {
        const source = descriptor.value?.cliCatalogSources?.[agentId]
        return typeof source === 'string' ? source : ''
      }
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] llm-route-sync omnimux describe failed:', error?.message || 'error')
    }
  }
  if (configEditor && typeof configEditor.entries === 'function') {
    try {
      const rows = configEditor.entries()
      const entry = Array.isArray(rows) ? rows.find((row) => row?.options?.id === 'omnimux') : null
      const source = entry?.options?.config?.cliCatalogSources?.[agentId]
      return typeof source === 'string' ? source : ''
    } catch (error) {
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] llm-route-sync configEditor omnimux read failed:', error?.message || 'error')
    }
  }
  return ''
}

/**
 * True only when the subscription route is owned by local CLI import
 * (`cliCatalogSources[agentId] === 'cli'`) and carries no explicit `apiKeyEnv`.
 * @param {any} settings
 * @param {any} configEditor
 * @param {string} agentId
 * @returns {boolean}
 */
export function isCliOwnedSubscriptionRoute(settings, configEditor, agentId) {
  const spec = subscriptionSpecFor(agentId)
  if (!spec) return false
  if (readOmnimuxCliCatalogSource(settings, configEditor, spec.agentId) !== 'cli') return false
  const profile = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
  return Boolean(profile && !nonEmptyString(profile.apiKeyEnv))
}

function isStoredGrantFresher(current, candidate) {
  if (!current || typeof current !== 'object' || current.kind !== 'grant') return false
  if (!candidate || typeof candidate !== 'object' || candidate.kind !== 'grant') return false
  const curPayload = current.payload
  const candPayload = candidate.payload
  if (!curPayload || typeof curPayload !== 'object' || curPayload.type !== 'oauth') return false
  if (!candPayload || typeof candPayload !== 'object' || candPayload.type !== 'oauth') return false
  const curAcct = nonEmptyString(curPayload.accountId)
  const candAcct = nonEmptyString(candPayload.accountId)
  if ((curAcct || candAcct) && curAcct !== candAcct) return false
  const curExp = typeof curPayload.expires === 'number' && Number.isFinite(curPayload.expires) && curPayload.expires > 0
    ? curPayload.expires
    : 0
  const candExp = typeof candPayload.expires === 'number' && Number.isFinite(candPayload.expires) && candPayload.expires > 0
    ? candPayload.expires
    : 0
  return curExp > 0 && curExp > candExp
}

/**
 * Atomically sync a fresher local CLI OAuth grant into `ctx.credentials` for a
 * CLI-owned keyless subscription route. Re-checks route ownership, in-flight
 * activation state, local CLI file contents, and monotonic freshness inside
 * `credentials.modifyRecord` so a fresher stored grant is never downgraded.
 * @param {{
 *   settings?: any,
 *   configEditor?: any,
 *   credentials?: any,
 *   agentId: string,
 *   forceOnAuthFailure?: boolean,
 *   readCliGrant?: Function,
 *   now?: () => number,
 * }} input
 */
export async function syncLocalCliGrant({
  settings,
  configEditor,
  credentials,
  agentId,
  forceOnAuthFailure = false,
  readCliGrant,
  now,
}) {
  const spec = subscriptionSpecFor(agentId)
  if (!spec) return { ok: false, updated: false, reason: 'unsupported' }
  if (!credentials || typeof credentials.readRecord !== 'function' || typeof credentials.modifyRecord !== 'function') {
    return { ok: false, updated: false, providerId: spec.providerId, reason: 'credentials-unavailable' }
  }
  if ((activeSubscriptionActivations.get(spec.providerId) ?? 0) > 0) {
    return { ok: true, updated: false, providerId: spec.providerId, reason: 'activation-in-flight' }
  }
  if (!isCliOwnedSubscriptionRoute(settings, configEditor, spec.agentId)) {
    return { ok: true, updated: false, providerId: spec.providerId, reason: 'not-cli-owned' }
  }

  const readGrant = readCliGrant ?? readLocalCliOAuthGrantAsync
  const nowFn = typeof now === 'function' ? now : Date.now
  const current = await credentials.readRecord(spec.recordKey)
  const cli = await readGrant(spec.agentId, { cliSignedIn: true })
  if (!cli?.ok || !cli.grant) {
    return { ok: true, updated: false, providerId: spec.providerId, reason: cli?.reason || 'cli-unavailable' }
  }
  if (!shouldAdoptLocalCliGrant(current, cli.grant, { forceOnAuthFailure, now: nowFn() })) {
    const reason = isStoredGrantFresher(current, cli.grant) ? 'stored-fresher' : 'up-to-date'
    return { ok: true, updated: false, providerId: spec.providerId, reason }
  }

  let updated = false
  let storedFresher = false
  await credentials.modifyRecord(spec.recordKey, async (latestCurrent) => {
    if ((activeSubscriptionActivations.get(spec.providerId) ?? 0) > 0) return undefined
    if (!isCliOwnedSubscriptionRoute(settings, configEditor, spec.agentId)) return undefined
    const latestCli = await readGrant(spec.agentId, { cliSignedIn: true })
    if (!latestCli?.ok || !latestCli.grant) return undefined
    if (!shouldAdoptLocalCliGrant(latestCurrent, latestCli.grant, { forceOnAuthFailure, now: nowFn() })) {
      storedFresher = isStoredGrantFresher(latestCurrent, latestCli.grant)
      return undefined
    }
    updated = true
    return latestCli.grant
  })
  return {
    ok: true,
    updated,
    providerId: spec.providerId,
    reason: updated ? 'synced' : (storedFresher ? 'stored-fresher' : 'unchanged'),
  }
}

/**
 * Reconcile keyless subscription routes against `ctx.credentials`.
 * Removes any OmniMux-managed subscription route whose `llm-pi-ai/<id>` grant
 * was externally deleted so `dsh-llm-pi-ai.listModels()` never advertises
 * unauthenticated models, and opportunistically syncs fresher local CLI grants
 * for CLI-owned routes. Never touches routes that specify `apiKeyEnv`.
 */
export async function reconcileSubscriptionRoutes({ settings, configEditor, credentials, readCliGrant, syncCliGrant, now }) {
  if (!credentials) return []
  const runSync = syncCliGrant ?? syncLocalCliGrant
  const removed = []
  for (const spec of Object.values(SUBSCRIPTION_PROVIDERS)) {
    if ((activeSubscriptionActivations.get(spec.providerId) ?? 0) > 0) continue
    const existing = readPiAiProviderProfile(settings, configEditor, spec.providerId, { fresh: true })
    if (!existing || nonEmptyString(existing.apiKeyEnv)) continue
    const recordState = await querySubscriptionRecordState(credentials, spec.recordKey)
    if (recordState === 'configured') {
      if (isCliOwnedSubscriptionRoute(settings, configEditor, spec.agentId)) {
        try {
          await runSync({ settings, configEditor, credentials, agentId: spec.agentId, readCliGrant, now })
        } catch (error) {
          console.warn('[omnimux] cli grant reconcile failed:', spec.agentId, error instanceof Error ? error.message : String(error))
        }
      }
      continue
    }
    if (recordState !== 'missing') continue
    if ((activeSubscriptionActivations.get(spec.providerId) ?? 0) > 0) continue
    const res = await mutatePiAiProviderRoute({
      settings,
      configEditor,
      routeId: spec.providerId,
      value: undefined,
      protectApiKey: true,
    })
    if (res.ok && res.changed) removed.push(spec.providerId)
  }
  return removed
}

/**
 * Sync a BYOK text provider (`TextKeyPanel` / `PUT /omnimux/byok/config`) into
 * a collision-free `byok-<provider>` route in `settings('llm-pi-ai')`.
 */
export async function syncByokTextRoute({
  settings,
  configEditor,
  agentDefaultModel,
  provider,
  endpoint,
  model,
  credentialRef,
  bindAsDefault = false,
}) {
  const routeId = byokPiAiRouteId(provider)
  const cleanEndpoint = nonEmptyString(endpoint)
  const cleanModel = nonEmptyString(model)
  const cleanRef = nonEmptyString(credentialRef)
  if (!routeId || !cleanEndpoint || !cleanModel || !cleanRef) {
    return { ok: false, reason: 'invalid-byok-route' }
  }

  const profile = {
    displayName: byokPiAiDisplayName(provider),
    api: byokPiAiApiFor(provider),
    baseURL: cleanEndpoint,
    apiKeyEnv: cleanRef,
    models: [{ id: cleanModel }],
  }
  const written = await mutatePiAiProviderRoute({
    settings,
    configEditor,
    routeId,
    value: profile,
  })
  if (!written.ok) {
    return { ok: false, routeId, reason: written.reason }
  }

  if (bindAsDefault && agentDefaultModel && typeof agentDefaultModel.saveSelection === 'function') {
    try {
      await agentDefaultModel.saveSelection({ provider: routeId, model: cleanModel })
    } catch (error) {
      console.warn('[omnimux] saveSelection failed after BYOK sync:', error instanceof Error ? error.message : String(error))
    }
  }
  return { ok: true, routeId, model: cleanModel }
}

/** Remove a previously synced `byok-<provider>` text route from `settings('llm-pi-ai')`. */
export async function removeByokTextRoute({ settings, configEditor, provider }) {
  const routeId = byokPiAiRouteId(provider)
  if (!routeId) return { ok: true, changed: false, reason: 'invalid-route' }
  return mutatePiAiProviderRoute({
    settings,
    configEditor,
    routeId,
    value: undefined,
  })
}
