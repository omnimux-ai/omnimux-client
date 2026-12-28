import { normalizeConfiguredPath } from './resolver.js'
import { describeSettingsCached, invalidateDescribeCache } from '../settings/describe-cache.js'

const SAVE_KEYS = new Set(['ffmpegPath', 'expectedRevision'])
const DETECT_KEYS = new Set(['ffmpegPath'])

export function ffmpegConfigError(message, code = 'ffmpeg-config-invalid') {
  return Object.assign(new Error(message), { code })
}

function descriptorOf(settings, { fresh = false } = {}) {
  if (typeof settings?.describe !== 'function') {
    throw ffmpegConfigError('设置服务暂不可用', 'ffmpeg-settings-unavailable')
  }
  const descriptors = fresh ? settings.describe() : describeSettingsCached(settings)
  const descriptor = Array.isArray(descriptors)
    ? descriptors.find((row) => (row.namespace ?? row.ns ?? row.name) === 'omnimux')
    : undefined
  if (!descriptor || !Number.isSafeInteger(descriptor.revision)) {
    throw ffmpegConfigError('设置服务暂不可用', 'ffmpeg-settings-unavailable')
  }
  return descriptor
}

async function readSavedPath(settings, descriptor, readConfig) {
  let stored
  if (typeof readConfig === 'function') {
    stored = await readConfig()
  } else if (descriptor && typeof descriptor.value === 'object' && descriptor.value !== null) {
    stored = descriptor.value
  } else if (typeof settings?.get === 'function') {
    stored = await settings.get('omnimux')
  } else if (descriptor) {
    stored = {}
  } else {
    throw ffmpegConfigError('设置服务暂不可用', 'ffmpeg-settings-unavailable')
  }
  const normalized = normalizeConfiguredPath(stored?.ffmpegPath ?? '')
  return normalized.ok ? normalized.value : ''
}

function sanitizeDetected(result) {
  if (!result || typeof result !== 'object') {
    return {
      missing: true,
      ffmpeg: '',
      ffprobe: '',
      version: null,
      source: 'none',
      configuredPath: '',
      installHint: '',
      error: '',
    }
  }
  return {
    missing: Boolean(result.missing),
    ffmpeg: typeof result.ffmpeg === 'string' ? result.ffmpeg : '',
    ffprobe: typeof result.ffprobe === 'string' ? result.ffprobe : '',
    version: typeof result.version === 'string' ? result.version : null,
    source: typeof result.source === 'string' ? result.source : 'none',
    configuredPath: typeof result.configuredPath === 'string' ? result.configuredPath : '',
    ...(typeof result.envKey === 'string' && result.envKey ? { envKey: result.envKey } : {}),
    installHint: typeof result.installHint === 'string' ? result.installHint : '',
    error: typeof result.error === 'string' ? result.error : '',
  }
}

/**
 * Read persisted `ffmpegPath`, current settings revision, and live FFmpeg detection status.
 * @param {{ settings?: any, ffmpegResolver?: any, platform?: string }} deps
 */
export async function readFfmpegSettings({ settings, readConfig, ffmpegResolver, platform = process.platform }) {
  const descriptor = descriptorOf(settings)
  const ffmpegPath = await readSavedPath(settings, descriptor, readConfig)
  if (descriptorOf(settings, { fresh: true }).revision !== descriptor.revision) {
    throw ffmpegConfigError('设置已被更新，请刷新后重试', 'SETTINGS_CONFLICT')
  }
  const detected = ffmpegResolver
    ? await ffmpegResolver.resolveAsync({ forceRefresh: true, settings: { ffmpegPath }, platform })
    : null
  return {
    ffmpegPath,
    revision: descriptor.revision,
    platform,
    detected: sanitizeDetected(detected),
  }
}

/**
 * Persist updated `ffmpegPath` with optimistic revision concurrency, invalidate resolver cache,
 * and re-probe so UI and backend plugins reflect the updated path immediately.
 * @param {{ settings?: any, ffmpegResolver?: any, platform?: string }} deps
 * @param {unknown} request
 */
export async function saveFfmpegSettings(deps, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    throw ffmpegConfigError('保存请求无效')
  }
  for (const key of Object.keys(request)) {
    if (!SAVE_KEYS.has(key)) {
      throw ffmpegConfigError('保存请求包含不支持的字段')
    }
  }
  const descriptor = descriptorOf(deps.settings, { fresh: true })
  if (!Number.isSafeInteger(request.expectedRevision) || request.expectedRevision !== descriptor.revision) {
    throw ffmpegConfigError('设置已被更新，请刷新后重试', 'SETTINGS_CONFLICT')
  }
  const parsed = normalizeConfiguredPath(request.ffmpegPath ?? '')
  if (!parsed.ok) {
    throw ffmpegConfigError(parsed.error)
  }
  if (typeof deps.settings.update !== 'function') {
    throw ffmpegConfigError('设置服务暂不可用', 'ffmpeg-settings-unavailable')
  }

  await deps.settings.update('omnimux', { ffmpegPath: parsed.value }, request.expectedRevision)
  invalidateDescribeCache(deps.settings)
  deps.ffmpegResolver?.invalidate?.()
  return readFfmpegSettings(deps)
}

/**
 * Probe candidate `ffmpegPath` without persisting it to settings.
 * Empty `ffmpegPath` previews automatic detection (`ignoreSettings: true`).
 * @param {{ ffmpegResolver?: any, platform?: string }} deps
 * @param {unknown} request
 */
export async function detectFfmpegSettings(deps, request) {
  if (request !== undefined && request !== null && (typeof request !== 'object' || Array.isArray(request))) {
    throw ffmpegConfigError('检测请求无效')
  }
  const body = /** @type {Record<string, unknown>} */ (request ?? {})
  for (const key of Object.keys(body)) {
    if (!DETECT_KEYS.has(key)) {
      throw ffmpegConfigError('检测请求包含不支持的字段')
    }
  }
  const parsed = normalizeConfiguredPath(body.ffmpegPath ?? '')
  if (!parsed.ok) {
    throw ffmpegConfigError(parsed.error)
  }
  const platform = deps.platform ?? process.platform
  const detected = deps.ffmpegResolver
    ? await deps.ffmpegResolver.resolveAsync({
      ffmpegPath: parsed.value || undefined,
      ignoreSettings: !parsed.value,
      forceRefresh: true,
      platform,
    })
    : null
  return {
    platform,
    detected: sanitizeDetected(detected),
  }
}
