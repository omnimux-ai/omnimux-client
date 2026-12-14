/**
 * Pure runtime-agent HTTP client, error message localization mapping, and OAuth CTA labels.
 * Decoupled from React components and browser state so UI and hooks share one canonical layer.
 */

export const ACTIVE_OAUTH_STATUSES = new Set(['starting', 'awaiting_user', 'exchanging'])

export const REFRESH_ON_AGENT_ERROR_CODES = new Set([
  'cli-account-changed',
  'cli-model-unavailable',
  'cli-models-unavailable',
  'cli-models-not-registered',
  'composer-models-unavailable',
  'composer-model-unavailable',
  'composer-default-unavailable',
  'credential-missing',
  'runtime-settings-conflict',
  'runtime-settings-unavailable',
])

const AGENT_ERROR_KEYS = {
  'api-key-route-exists': 'runtime.apiKeyRouteConflict',
  'keyring-or-external': 'runtime.cliImportKeyringHint',
  'api-key-mode': 'runtime.cliImportApiKeyHint',
  expired: 'runtime.cliImportExpired',
  missing: 'runtime.cliImportMissing',
  'credentials-unavailable': 'runtime.credentialsUnavailable',
  'cli-model-unavailable': 'runtime.cliModelUnavailable',
  'composer-model-unavailable': 'runtime.cliModelUnavailable',
  'cli-models-unavailable': 'runtime.cliModelsUnavailable',
  'cli-models-not-registered': 'runtime.cliModelsUnavailable',
  'cli-account-changed': 'runtime.cliAccountChanged',
  'composer-models-unavailable': 'runtime.composerModelsUnavailable',
  'composer-default-unavailable': 'runtime.composerDefaultUnavailable',
  'composer-default-in-progress': 'runtime.composerDefaultInProgress',
  'runtime-settings-conflict': 'runtime.agentSettingsConflict',
  'runtime-settings-unavailable': 'runtime.agentSettingsUnavailable',
  'composer-unsupported-agent': 'runtime.composerUnsupportedAgent',
  'authorization-required': 'runtime.composerAuthorizationRequired',
  'credential-missing': 'runtime.composerAuthorizationRequired',
  'authorization-unavailable': 'runtime.oauthUnavailable',
  'oauth-flow-unavailable': 'runtime.oauthUnavailable',
}

export async function api(path, init) {
  const response = await fetch(path, init)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) {
    throw new Error(typeof body.error === 'string' ? body.error : `HTTP ${response.status}`)
  }
  return body
}

export function formatAgentError(t, errorOrCode) {
  const code = errorOrCode instanceof Error ? errorOrCode.message : String(errorOrCode || '')
  const key = Object.hasOwn(AGENT_ERROR_KEYS, code) ? AGENT_ERROR_KEYS[code] : ''
  if (key) return t(key)
  return code || t('runtime.error')
}

export function shouldRefreshAgentsOnError(errorOrCode) {
  const code = errorOrCode instanceof Error ? errorOrCode.message : errorOrCode
  return REFRESH_ON_AGENT_ERROR_CODES.has(code)
}

export function oauthMethodLabel(t, method, preferAltBrowser) {
  if (method === 'device_code' || method === 'device') return t('runtime.oauthDeviceCta')
  if (method === 'copy_code' || method === 'manual_code') return t('runtime.oauthManualCta')
  return preferAltBrowser ? t('runtime.oauthBrowserAltCta') : t('runtime.oauthBrowserCta')
}

export function oauthPrimaryLabel(t, method, isOnboarding) {
  if (!isOnboarding) return oauthMethodLabel(t, method, false)
  if (method === 'device_code' || method === 'device') return t('runtime.oauthDeviceContinueCta')
  if (method === 'copy_code' || method === 'manual_code') return t('runtime.oauthManualContinueCta')
  return t('runtime.oauthBrowserContinueCta')
}
