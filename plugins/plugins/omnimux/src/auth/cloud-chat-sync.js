import { isRouteReasoningCompatible } from '../catalog/composer-list.js'
import { findDescriptor, OMNIMUX_PROVIDER, PI_AI_NAMESPACE } from '../catalog/composer-sync.js'
import { readPiAiProviderProfile } from '../agents/llm-route-sync.js'

export const OMNIMUX_CLOUD_API_KEY_REF = 'OMNIMUX_CLOUD_API_KEY'
export const OMNIMUX_EXPLICIT_API_KEY_REF = 'OMNIMUX_API_KEY'

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

function findPiAiConfigEntry(configEditor) {
  if (!configEditor || typeof configEditor.entries !== 'function') return null
  try {
    const rows = configEditor.entries()
    return Array.isArray(rows)
      ? rows.find((row) => row && row.options && row.options.id === PI_AI_NAMESPACE) ?? null
      : null
  } catch (error) {
    console.warn('[omnimux] cloud-chat-sync configEditor entries failed:', error instanceof Error ? error.message : String(error))
    return null
  }
}

function urlOriginOrEmpty(rawUrl) {
  const value = nonEmptyString(rawUrl)
  if (!value) return ''
  try {
    return new URL(value).origin
  } catch (error) {
    console.warn('[omnimux] cloud-chat-sync invalid baseURL:', error instanceof Error ? error.message : String(error))
    return ''
  }
}

/**
 * Synchronize the signed-in OmniMux Cloud account's API key onto a dedicated
 * managed credential ref (`OMNIMUX_CLOUD_API_KEY`) and wire `providers.omnimux.apiKeyEnv`
 * so `dsh-llm-pi-ai` lists OmniMux Cloud chat models alongside CLI providers.
 *
 * Explicit `OMNIMUX_API_KEY` / `OMNIMUX_TOKEN` configuration, foreign baseURLs,
 * and custom user `apiKeyEnv` references are never overwritten or erased.
 *
 * @param {{
 *   modelKeys: {
 *     resolveChatKey: (opts?: { autoSelect?: boolean, verify?: boolean, env?: Record<string, string | undefined> }) => Promise<any>,
 *     isStillCurrentAccount: (userId: string | number) => Promise<boolean>,
 *   },
 *   siteBaseUrl: string,
 *   catalogGatewayBaseUrl?: string,
 *   getCredentials: () => any,
 *   getSettings: () => any,
 *   getConfigEditor: () => any,
 *   notifyModelsUpdated?: (provider: string) => void,
 *   log?: (event: string, detail?: Record<string, unknown>) => void,
 * }} deps
 */
export function createCloudChatRouteSync(deps) {
  const allowedOrigin = new URL(deps.catalogGatewayBaseUrl || deps.siteBaseUrl).origin
  const log = typeof deps.log === 'function' ? deps.log : () => {}

  let tail = Promise.resolve()
  let generation = 0
  let clearSeq = 0
  /** @type {{ userId: string, outcome: 'no-usable-key' } | null} */
  let suppressedUser = null

  const exclusive = (run) => {
    const pending = tail.then(run)
    tail = pending.then(() => undefined, (error) => {
      console.warn('[omnimux] cloud-chat-sync queued step failed:', error instanceof Error ? error.message : String(error))
    })
    return pending
  }

  function inspectOmnimuxRoute(settings, configEditor) {
    const profile = readPiAiProviderProfile(settings, configEditor, OMNIMUX_PROVIDER)
    if (!isPlainObject(profile)) {
      return { ok: false, reason: 'route-absent', profile: null, currentRef: '' }
    }
    const baseOrigin = urlOriginOrEmpty(profile.baseURL)
    if (!baseOrigin || baseOrigin !== allowedOrigin) {
      return { ok: false, reason: 'foreign-base-url', profile, currentRef: nonEmptyString(profile.apiKeyEnv) }
    }
    const currentRef = nonEmptyString(profile.apiKeyEnv)
    if (currentRef && currentRef !== OMNIMUX_EXPLICIT_API_KEY_REF && currentRef !== OMNIMUX_CLOUD_API_KEY_REF) {
      return { ok: false, reason: 'custom-api-key-env', profile, currentRef }
    }
    return { ok: true, reason: 'ok', profile, currentRef }
  }

  async function writeOmnimuxApiKeyEnv({ settings, configEditor, targetRef }) {
    const existing = readPiAiProviderProfile(settings, configEditor, OMNIMUX_PROVIDER)
    if (!isPlainObject(existing)) {
      return { ok: false, changed: false, reason: 'route-absent' }
    }
    if (nonEmptyString(existing.apiKeyEnv) === targetRef) {
      return { ok: true, changed: false, reason: 'unchanged' }
    }

    if (settings && typeof settings.describe === 'function' && typeof settings.mutate === 'function') {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let descriptor = null
        try {
          descriptor = findDescriptor(settings.describe(), PI_AI_NAMESPACE)
        } catch (error) {
          console.warn('[omnimux] cloud-chat-sync settings.describe failed:', error instanceof Error ? error.message : String(error))
          return { ok: false, changed: false, reason: 'describe-failed' }
        }
        if (!descriptor || !isPlainObject(descriptor.value?.providers?.[OMNIMUX_PROVIDER])) break
        try {
          await settings.mutate(
            PI_AI_NAMESPACE,
            [{ op: 'set', path: ['providers', OMNIMUX_PROVIDER, 'apiKeyEnv'], value: targetRef }],
            descriptor.revision,
          )
          return { ok: true, changed: true, reason: 'mutated' }
        } catch (error) {
          if (error && typeof error === 'object' && error.code === 'SETTINGS_CONFLICT' && attempt === 0) {
            continue
          }
          console.warn('[omnimux] cloud-chat-sync settings.mutate failed:', error instanceof Error ? error.message : String(error))
          break
        }
      }
    }

    if (configEditor && typeof configEditor.edit === 'function') {
      const entry = findPiAiConfigEntry(configEditor)
      if (!entry) return { ok: false, changed: false, reason: 'namespace-absent' }
      let missingRoute = false
      let alreadySame = false
      try {
        await configEditor.edit(entry, (raw, inherited) => {
          const config = isPlainObject(raw) ? raw : {}
          const rawProviders = isPlainObject(config.providers) ? config.providers : {}
          const baseProviders = isPlainObject(inherited?.providers) ? inherited.providers : {}
          const baseRoute = isPlainObject(baseProviders[OMNIMUX_PROVIDER]) ? baseProviders[OMNIMUX_PROVIDER] : null
          const rawRoute = isPlainObject(rawProviders[OMNIMUX_PROVIDER]) ? rawProviders[OMNIMUX_PROVIDER] : null
          if (!baseRoute && !rawRoute) {
            missingRoute = true
            return config
          }
          const effective = { ...(baseRoute || {}), ...(rawRoute || {}) }
          const nextRoute = { ...effective, apiKeyEnv: targetRef }
          const hasIncompatibleReasoning = Array.isArray(nextRoute.models)
            && nextRoute.models.length > 0
            && nextRoute.reasoning !== undefined
            && !isRouteReasoningCompatible(nextRoute.models, nextRoute.reasoning)
          if (hasIncompatibleReasoning) {
            delete nextRoute.reasoning
          }
          if (nonEmptyString(effective.apiKeyEnv) === targetRef && !hasIncompatibleReasoning) {
            alreadySame = true
            return config
          }
          return {
            ...config,
            providers: {
              ...rawProviders,
              [OMNIMUX_PROVIDER]: nextRoute,
            },
          }
        })
        if (missingRoute) return { ok: false, changed: false, reason: 'route-absent' }
        if (alreadySame) return { ok: true, changed: false, reason: 'unchanged' }
        return { ok: true, changed: true, reason: 'config-editor' }
      } catch (error) {
        console.warn('[omnimux] cloud-chat-sync configEditor.edit failed:', error instanceof Error ? error.message : String(error))
        return { ok: false, changed: false, reason: 'write-failed' }
      }
    }

    if (settings && typeof settings.describe === 'function' && typeof settings.update === 'function') {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let descriptor = null
        try {
          descriptor = findDescriptor(settings.describe(), PI_AI_NAMESPACE)
        } catch (error) {
          console.warn('[omnimux] cloud-chat-sync describe before update failed:', error instanceof Error ? error.message : String(error))
          return { ok: false, changed: false, reason: 'describe-failed' }
        }
        const effective = descriptor?.value?.providers?.[OMNIMUX_PROVIDER]
        if (!descriptor || !isPlainObject(effective)) break
        const userRoute = isPlainObject(descriptor.user?.providers?.[OMNIMUX_PROVIDER])
          ? descriptor.user.providers[OMNIMUX_PROVIDER]
          : {}
        try {
          await settings.update(
            PI_AI_NAMESPACE,
            { providers: { [OMNIMUX_PROVIDER]: { ...userRoute, apiKeyEnv: targetRef } } },
            descriptor.revision,
          )
          return { ok: true, changed: true, reason: 'updated' }
        } catch (error) {
          if (error && typeof error === 'object' && error.code === 'SETTINGS_CONFLICT' && attempt === 0) {
            continue
          }
          console.warn('[omnimux] cloud-chat-sync settings.update failed:', error instanceof Error ? error.message : String(error))
          break
        }
      }
    }

    return { ok: false, changed: false, reason: 'settings-unavailable' }
  }

  async function unsetManagedCredential(credentials) {
    if (!credentials || typeof credentials.unset !== 'function') return false
    let shouldUnset = true
    if (typeof credentials.describe === 'function') {
      try {
        const info = await credentials.describe(OMNIMUX_CLOUD_API_KEY_REF)
        if (!info?.configured) return false
        if (info.writable === false) {
          console.warn('[omnimux] managed cloud chat credential is read-only; cannot unset')
          return false
        }
      } catch (error) {
        console.warn('[omnimux] describe managed cloud credential failed:', error instanceof Error ? error.message : String(error))
      }
    } else if (typeof credentials.resolve === 'function') {
      try {
        const hit = await credentials.resolve(OMNIMUX_CLOUD_API_KEY_REF)
        if (!nonEmptyString(hit?.value)) shouldUnset = false
      } catch (error) {
        console.warn('[omnimux] resolve managed cloud credential failed:', error instanceof Error ? error.message : String(error))
      }
    }
    if (!shouldUnset) return false
    try {
      await credentials.unset(OMNIMUX_CLOUD_API_KEY_REF)
      return true
    } catch (error) {
      console.warn('[omnimux] unset managed cloud credential failed:', error instanceof Error ? error.message : String(error))
      return false
    }
  }

  async function clearManagedKeyAndRoute({ settings, configEditor, credentials }) {
    let routeChanged = false
    const existing = readPiAiProviderProfile(settings, configEditor, OMNIMUX_PROVIDER)
    if (isPlainObject(existing) && nonEmptyString(existing.apiKeyEnv) === OMNIMUX_CLOUD_API_KEY_REF) {
      const restored = await writeOmnimuxApiKeyEnv({
        settings,
        configEditor,
        targetRef: OMNIMUX_EXPLICIT_API_KEY_REF,
      })
      routeChanged = restored.ok && restored.changed
    }
    const credChanged = await unsetManagedCredential(credentials)
    if (routeChanged || credChanged) {
      deps.notifyModelsUpdated?.(OMNIMUX_PROVIDER)
      log('cloud-chat-route-cleared', { routeChanged, credChanged })
    }
    return { routeChanged, credChanged }
  }

  async function clear() {
    clearSeq += 1
    generation += 1
    suppressedUser = null
    return exclusive(async () => {
      const settings = deps.getSettings?.()
      const configEditor = deps.getConfigEditor?.()
      const credentials = deps.getCredentials?.()
      const res = await clearManagedKeyAndRoute({ settings, configEditor, credentials })
      return { ok: true, ...res }
    })
  }

  async function runSyncCore(options, myGen, myClearSeq) {
    if (myGen !== generation || myClearSeq !== clearSeq) {
      return { ok: false, state: 'superseded' }
    }
    const autoSelect = options.autoSelect !== false
    const verify = options.verify === true
    const retryStep = Number.isInteger(options.retryStep) ? options.retryStep : 0
    const settings = deps.getSettings?.()
    const configEditor = deps.getConfigEditor?.()
    const credentials = deps.getCredentials?.()

    const res = await deps.modelKeys.resolveChatKey({ autoSelect, verify })
    if (myGen !== generation || myClearSeq !== clearSeq) {
      return { ok: false, state: 'superseded' }
    }

    if (res.kind === 'explicit' || res.kind === 'signed-out' || res.kind === 'no-usable-key' || res.kind === 'missing') {
      if (res.kind === 'no-usable-key' && res.userId != null) {
        suppressedUser = { userId: String(res.userId), outcome: 'no-usable-key' }
      } else if (res.kind !== 'missing') {
        suppressedUser = null
      }
      await clearManagedKeyAndRoute({ settings, configEditor, credentials })
      return { ok: res.kind === 'explicit', state: res.kind }
    }

    if (res.kind === 'unavailable') {
      return { ok: false, state: 'unavailable', reason: res.code }
    }

    if (res.kind !== 'account' || !nonEmptyString(res.key)) {
      return { ok: false, state: 'unavailable', reason: 'invalid-key-result' }
    }

    suppressedUser = null
    const check = inspectOmnimuxRoute(settings, configEditor)
    if (!check.ok) {
      if (check.reason === 'route-absent') {
        return { ok: false, state: 'route-absent', retryable: retryStep < 3 }
      }
      await unsetManagedCredential(credentials)
      return { ok: false, state: check.reason }
    }

    if (!credentials || typeof credentials.set !== 'function' || typeof credentials.resolve !== 'function') {
      return { ok: false, state: 'credentials-unavailable' }
    }

    if (typeof credentials.describe === 'function') {
      try {
        const info = await credentials.describe(OMNIMUX_CLOUD_API_KEY_REF)
        if (info?.writable === false) {
          return { ok: false, state: 'credentials-read-only' }
        }
      } catch (error) {
        console.warn('[omnimux] cloud-chat-sync credentials.describe failed:', error instanceof Error ? error.message : String(error))
      }
    }

    let currentManaged = ''
    try {
      currentManaged = nonEmptyString((await credentials.resolve(OMNIMUX_CLOUD_API_KEY_REF))?.value)
    } catch (error) {
      console.warn('[omnimux] cloud-chat-sync credentials.resolve failed:', error instanceof Error ? error.message : String(error))
      return { ok: false, state: 'credentials-unavailable' }
    }

    let credChanged = false
    if (currentManaged !== res.key) {
      try {
        await credentials.set(OMNIMUX_CLOUD_API_KEY_REF, res.key)
        const verified = nonEmptyString((await credentials.resolve(OMNIMUX_CLOUD_API_KEY_REF))?.value)
        if (verified !== res.key) {
          return { ok: false, state: 'credential-save-unconfirmed' }
        }
        credChanged = true
      } catch (error) {
        console.warn('[omnimux] cloud-chat-sync credentials.set failed:', error instanceof Error ? error.message : String(error))
        return { ok: false, state: 'credential-save-failed' }
      }
    }

    // Fence 1: clear/account switch must abort & clean up; concurrent same-account sync yields cleanly.
    if (myClearSeq !== clearSeq || !(await deps.modelKeys.isStillCurrentAccount(res.userId))) {
      await clearManagedKeyAndRoute({ settings, configEditor, credentials })
      return { ok: false, state: 'account-changed' }
    }
    if (myGen !== generation) {
      return { ok: false, state: 'superseded' }
    }

    const written = await writeOmnimuxApiKeyEnv({
      settings,
      configEditor,
      targetRef: OMNIMUX_CLOUD_API_KEY_REF,
    })
    if (!written.ok) {
      await clearManagedKeyAndRoute({ settings, configEditor, credentials })
      return { ok: false, state: written.reason || 'route-write-failed', retryable: written.reason === 'namespace-absent' && retryStep < 3 }
    }

    // Fence 2: account must still match after route mutation.
    if (myClearSeq !== clearSeq || !(await deps.modelKeys.isStillCurrentAccount(res.userId))) {
      await clearManagedKeyAndRoute({ settings, configEditor, credentials })
      return { ok: false, state: 'account-changed' }
    }
    if (myGen !== generation) {
      return { ok: false, state: 'superseded' }
    }

    if (credChanged || written.changed) {
      deps.notifyModelsUpdated?.(OMNIMUX_PROVIDER)
      log('cloud-chat-route-synced', { selectedId: res.selectedId, credChanged, routeChanged: written.changed })
    }
    return {
      ok: true,
      state: 'cloud',
      selectedId: res.selectedId,
      changed: credChanged || written.changed,
    }
  }

  async function sync(options = {}) {
    const autoSelect = options.autoSelect !== false
    const myGen = ++generation
    const myClearSeq = clearSeq
    if (autoSelect && options.resetSuppressed !== false) {
      suppressedUser = null
    }
    return exclusive(() => runSyncCore(options, myGen, myClearSeq))
  }

  async function syncIfPending(options = {}) {
    const callerClearSeq = clearSeq
    return exclusive(async () => {
      if (callerClearSeq !== clearSeq) {
        return { ok: false, state: 'superseded' }
      }
      const probe = await deps.modelKeys.resolveChatKey({ autoSelect: false })
      if (callerClearSeq !== clearSeq) {
        return { ok: false, state: 'superseded' }
      }
      const settings = deps.getSettings?.()
      const configEditor = deps.getConfigEditor?.()
      const credentials = deps.getCredentials?.()

      if (probe.kind === 'signed-out') {
        return runSyncCore({ ...options, autoSelect: false }, generation, clearSeq)
      }
      if (probe.kind === 'explicit') {
        const current = inspectOmnimuxRoute(settings, configEditor)
        if (current.currentRef === OMNIMUX_CLOUD_API_KEY_REF) {
          return runSyncCore({ ...options, autoSelect: false }, generation, clearSeq)
        }
        return { ok: true, state: 'explicit' }
      }
      if (probe.kind === 'unavailable') {
        return { ok: false, state: 'unavailable', reason: probe.code }
      }
      const route = inspectOmnimuxRoute(settings, configEditor)
      if (!route.ok && (route.reason === 'foreign-base-url' || route.reason === 'custom-api-key-env')) {
        await unsetManagedCredential(credentials)
        return { ok: false, state: route.reason }
      }
      if (probe.kind === 'account') {
        let currentManaged = ''
        try {
          currentManaged = nonEmptyString((await credentials?.resolve?.(OMNIMUX_CLOUD_API_KEY_REF))?.value)
        } catch (error) {
          console.warn('[omnimux] syncIfPending credential check failed:', error instanceof Error ? error.message : String(error))
        }
        if (route.ok && route.currentRef === OMNIMUX_CLOUD_API_KEY_REF && currentManaged === probe.key) {
          return { ok: true, state: 'cloud', selectedId: probe.selectedId, changed: false }
        }
        const myGen = ++generation
        return runSyncCore({ ...options, autoSelect: true, resetSuppressed: false }, myGen, callerClearSeq)
      }
      if (probe.kind === 'missing' && probe.userId != null && suppressedUser
        && suppressedUser.userId === String(probe.userId) && suppressedUser.outcome === 'no-usable-key') {
        return { ok: false, state: 'no-usable-key' }
      }
      const myGen = ++generation
      return runSyncCore({ ...options, autoSelect: true, resetSuppressed: false }, myGen, callerClearSeq)
    })
  }

  return {
    sync,
    syncIfPending,
    clear,
  }
}
