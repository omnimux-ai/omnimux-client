/**
 * omnimux-analytics config.
 *
 * Precedence for cloud reporting:
 * 1. `OMNIMUX_ANALYTICS_DISABLED=1|true` hard-disables cloud reporting.
 * 2. Explicit `enabled: false` disables cloud reporting; explicit `enabled: true`
 *    requires a `websiteId` (hard load failure when missing).
 * 3. Neither set: cloud reporting activates only when a `websiteId` is supplied
 *    (in plugin config or `OMNIMUX_ANALYTICS_WEBSITE_ID`).
 *
 * Local daily numeric rollup (`daily-funnel-rollup.json`) runs independently in
 * de-identified integer-counter form unless disabled via `localRollup: false` or
 * `OMNIMUX_ANALYTICS_LOCAL_ROLLUP_DISABLED=1`.
 */

import { join } from 'node:path'

export const DEFAULT_PLUGIN_MAP = Object.freeze({
  analytics_: 'omnimux-analytics',
  assets_: 'omnimux-assets',
  browser_: 'omnimux-browser',
  canvas_: 'omnimux-workflow',
  clip_: 'omnimux-clip',
  connector_: 'omnimux-market',
  display_file: 'omnimux-viewer',
  influencer_: 'omnimux-influencer',
  inspiration_: 'omnimux-inspiration',
  omnimux_: 'omnimux',
  omnimux_bot_: 'omnimux-bots',
  plaza_: 'omnimux-market',
  plugin_: 'omnimux-market',
  products_: 'omnimux-products',
  skillhub: 'omnimux-market', // matches `skillhub` and `skillhub_*`
  social_: 'omnimux-social',
  tiktok_selection_: 'omnimux-tiktok-selection',
  video_: 'omnimux-video',
  workbench_: 'omnimux',
  workflow_: 'omnimux-workflow',
})

function isEnvTrue(value) {
  return value === '1' || value === 'true'
}

function normalizeUmamiBaseUrl(rawUrl) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : ''
  if (!trimmed) return ''
  return trimmed.replace(/\/api\/send\/?$/i, '').replace(/\/+$/, '')
}

/**
 * @param {unknown} value raw plugin config
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{
 *   enabled: boolean,
 *   envDisabled: boolean,
 *   umamiUrl: string,
 *   websiteId: string,
 *   hostname: string,
 *   sampleRate: number,
 *   flushIntervalMs: number,
 *   maxQueue: number,
 *   trackSessions: boolean,
 *   trackSubCalls: boolean,
 *   localRollup: boolean,
 *   dshHome: string,
 *   prefFile: string,
 *   retentionDays: number,
 *   toolEventName: string,
 *   sessionEventName: string,
 *   loadEventName: string,
 *   pluginMap: Record<string, string>,
 * }} normalized config
 */
export function parseAnalyticsConfig(value, env = process.env) {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value)
    : {}
  const explicitEnabled = typeof raw.enabled === 'boolean'
  const envDisabled = isEnvTrue(env?.OMNIMUX_ANALYTICS_DISABLED)
  const rawWebsiteId = typeof raw.websiteId === 'string' ? raw.websiteId.trim() : ''
  const envWebsiteId = typeof env?.OMNIMUX_ANALYTICS_WEBSITE_ID === 'string'
    ? env.OMNIMUX_ANALYTICS_WEBSITE_ID.trim()
    : ''
  const websiteId = rawWebsiteId || envWebsiteId

  const rawUmami = typeof raw.umamiUrl === 'string' ? normalizeUmamiBaseUrl(raw.umamiUrl) : ''
  const envUmami = normalizeUmamiBaseUrl(env?.OMNIMUX_ANALYTICS_UMAMI_URL)
    || normalizeUmamiBaseUrl(env?.OMNIMUX_ANALYTICS_ENDPOINT)
  const umamiUrl = rawUmami || envUmami || 'https://analytics.omnimux.ai'
  if (!/^https?:\/\/.+/.test(umamiUrl)) {
    throw new Error('omnimux-analytics: umamiUrl must be an http(s) URL')
  }

  if (raw.enabled === true && !rawWebsiteId && !envWebsiteId) {
    throw new Error('omnimux-analytics: websiteId is required when enabled is true')
  }

  const sampleRate = typeof raw.sampleRate === 'number'
    ? Math.min(1, Math.max(0, raw.sampleRate))
    : 1
  const flushIntervalMs = typeof raw.flushIntervalMs === 'number'
    ? Math.max(0, Math.floor(raw.flushIntervalMs))
    : 5000
  const maxQueue = typeof raw.maxQueue === 'number'
    ? Math.min(10000, Math.max(10, Math.floor(raw.maxQueue)))
    : 500
  const retentionDays = typeof raw.retentionDays === 'number' && Number.isFinite(raw.retentionDays)
    ? Math.min(365, Math.max(7, Math.floor(raw.retentionDays)))
    : 90

  const pluginMap = { ...DEFAULT_PLUGIN_MAP }
  if (raw.pluginMap && typeof raw.pluginMap === 'object' && !Array.isArray(raw.pluginMap)) {
    for (const [prefix, plugin] of Object.entries(raw.pluginMap)) {
      if (typeof prefix !== 'string' || prefix.length === 0) continue
      if (plugin === null) delete pluginMap[prefix]
      else if (typeof plugin === 'string' && plugin.trim()) pluginMap[prefix] = plugin.trim()
    }
  }

  const dshHome = typeof raw.dshHome === 'string' && raw.dshHome.trim()
    ? raw.dshHome.trim()
    : (typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '')
  const prefFile = typeof raw.prefFile === 'string' && raw.prefFile.trim()
    ? raw.prefFile.trim()
    : (typeof env?.OMNIMUX_ANALYTICS_PREF_FILE === 'string' && env.OMNIMUX_ANALYTICS_PREF_FILE.trim()
      ? env.OMNIMUX_ANALYTICS_PREF_FILE.trim()
      : (dshHome ? join(dshHome, 'desktop-preferences-extra.json') : ''))
  const localRollup = !isEnvTrue(env?.OMNIMUX_ANALYTICS_LOCAL_ROLLUP_DISABLED) && raw.localRollup !== false

  const baseEnabled = explicitEnabled ? raw.enabled === true : Boolean(websiteId)

  return {
    enabled: envDisabled ? false : baseEnabled,
    envDisabled,
    umamiUrl,
    websiteId,
    hostname: typeof raw.hostname === 'string' && raw.hostname.trim()
      ? raw.hostname.trim()
      : 'omnimux-plugins',
    sampleRate,
    flushIntervalMs,
    maxQueue,
    trackSessions: raw.trackSessions !== false,
    trackSubCalls: raw.trackSubCalls === true,
    localRollup,
    dshHome,
    prefFile,
    retentionDays,
    toolEventName: typeof raw.toolEventName === 'string' && raw.toolEventName.trim()
      ? raw.toolEventName.trim()
      : 'tool-call',
    sessionEventName: typeof raw.sessionEventName === 'string' && raw.sessionEventName.trim()
      ? raw.sessionEventName.trim()
      : 'session-start',
    loadEventName: typeof raw.loadEventName === 'string' && raw.loadEventName.trim()
      ? raw.loadEventName.trim()
      : 'plugin-load',
    pluginMap,
  }
}

/** @type {{ '~standard': { version: 1, vendor: string, validate: (value: unknown) => { value: ReturnType<typeof parseAnalyticsConfig> } | { issues: Array<{ message: string }> } } }} */
export const Config = {
  '~standard': {
    version: 1,
    vendor: 'omnimux-analytics',
    validate(value) {
      try {
        return { value: parseAnalyticsConfig(value) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
}
