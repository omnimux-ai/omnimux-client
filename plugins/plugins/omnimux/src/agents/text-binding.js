import { isDeepStrictEqual } from 'node:util'
import { findDescriptor } from '../settings/pi-ai-store.js'
import { invalidateDescribeCache } from '../settings/describe-cache.js'
import { resolveScenarioBindings } from '../settings/runtime-mode.js'
import { cliChatConnectionPatch, isCliChatEnabled } from './cli-chat-settings.js'
import { getAcpAgent } from './cli-registry.js'

export const AGENT_SETTINGS_NAMESPACE = 'omnimux'

export const CONNECTION_ERROR_STATUSES = Object.freeze({
  'composer-models-unavailable': 503,
  'composer-model-unavailable': 422,
  'composer-default-unavailable': 503,
  'cli-models-not-registered': 503,
  'cli-models-unavailable': 422,
  'authorization-required': 409,
  'api-key-route-exists': 409,
  'credential-missing': 409,
  'runtime-settings-conflict': 409,
})

/** @param {{ error?: string } | undefined} result */
export function connectionErrorStatus(result) {
  return CONNECTION_ERROR_STATUSES[result?.error] ?? 500
}

export function sameCliAccount(stored, imported) {
  const current = stored?.kind === 'grant' ? stored.payload : null
  const next = imported?.payload
  if (!current || !next) return false
  if (current.accountId && next.accountId) return current.accountId === next.accountId
  return ['access', 'refresh'].some((field) => (
    typeof current[field] === 'string' && current[field] && current[field] === next[field]
  ))
}

export function requireSameCliAccount(before, after) {
  if (!after?.ok || !sameCliAccount(before?.grant, after.grant)) {
    throw Object.assign(new Error('cli-account-changed'), { status: 409 })
  }
  return after.grant
}

export function availableOAuthMethodsFor(spec, authorization) {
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

export async function restoreAgentTextBinding(settings, previous, applied, agentId, source) {
  const bindingPaths = [
    ['runtimeAgentId'],
    ['runtimeAgentModel'],
    ['runtimeAgentVerified'],
    ['runtimeAgentUseCli'],
    ['runtimeAgentSetupPending'],
    ['scenarioBindings', 'text', 'channel'],
  ].filter(([key]) => Object.hasOwn(applied, key))
  const sourcePath = ['cliCatalogSources', agentId]
  const settingAt = (value, path) => path.reduce((field, key) => field?.[key], value)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const latest = findDescriptor(settings.describe(), AGENT_SETTINGS_NAMESPACE)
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
      await settings.mutate(AGENT_SETTINGS_NAMESPACE, ops, latest.revision)
      invalidateDescribeCache(settings)
      return
    } catch (error) {
      invalidateDescribeCache(settings)
      if (error?.code !== 'SETTINGS_CONFLICT' || attempt > 0) throw error
    }
  }
}

export async function bindAgentTextSettings(
  settings,
  agentId,
  model = '',
  { source, expectedRevision, composerOnly = false, onboarding = false, signal } = {},
) {
  if (!settings || typeof settings.describe !== 'function' || typeof settings.update !== 'function') {
    return false
  }
  for (let attempt = 0; attempt < 2; attempt += 1) {
    signal?.throwIfAborted()
    const descriptor = findDescriptor(settings.describe(), AGENT_SETTINGS_NAMESPACE)
    if (!descriptor) return false
    if (expectedRevision !== undefined && descriptor.revision !== expectedRevision) {
      throw Object.assign(new Error('runtime-settings-conflict'), { status: 409 })
    }
    const current = descriptor.value ?? (typeof settings.get === 'function' ? await settings.get(AGENT_SETTINGS_NAMESPACE) : {}) ?? {}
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
      await settings.update(AGENT_SETTINGS_NAMESPACE, patch, descriptor.revision)
      invalidateDescribeCache(settings)
      return ({ preserveSource = false } = {}) => restoreAgentTextBinding(
        settings, descriptor.user ?? current, patch, agentId, preserveSource ? undefined : source,
      )
    } catch (error) {
      invalidateDescribeCache(settings)
      if (error?.code === 'SETTINGS_CONFLICT') {
        if (expectedRevision === undefined && attempt === 0) continue
        throw Object.assign(new Error('runtime-settings-conflict'), { status: 409 })
      }
      throw error
    }
  }
  return false
}
