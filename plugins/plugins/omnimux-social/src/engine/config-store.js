import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { atomicWriteJson } from '../../lib/host-kit.js'
import { SocialError } from '../errors.js'

const DEFAULT_CONFIG = Object.freeze({
  autoStartSidecar: false,
  autoRegisterMcp: true,
  rememberOrgKey: false,
  localMatrixEnabled: null,
  residentSessions: true,
  sessionIdleSeconds: 1800,
  maxLiveProfiles: 4,
  publishUploadTimeoutSeconds: 600,
  backgroundWindowStrategy: 'auto',
  collectionBlockMedia: true,
  collectionTransportModes: {},
  agentPath: null,
  corePath: null,
  geoipPath: null,
  iphoneControlPath: null,
  defaultDeviceDriverBackend: 'auto',
  teamServerUrl: null,
  orkGenerations: {},
  notifications: {
    desktopEnabled: true,
    notifyOnSuccess: false,
    webhookUrl: null,
    webhookSecret: null,
  },
})

const VALID_WINDOW_STRATEGIES = new Set(['auto', 'minimized', 'offscreen'])
const VALID_DEVICE_DRIVER_BACKENDS = new Set(['auto', 'iphone_control', 'wda_direct'])

function normalizeConfigDoc(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const rawIdle = Number(src.sessionIdleSeconds)
  const sessionIdleSeconds = Number.isFinite(rawIdle)
    ? (rawIdle <= 0 ? 0 : Math.max(60, Math.min(7200, Math.trunc(rawIdle))))
    : DEFAULT_CONFIG.sessionIdleSeconds
  const rawMax = Number(src.maxLiveProfiles)
  const maxLiveProfiles = Number.isFinite(rawMax)
    ? Math.max(1, Math.min(6, Math.trunc(rawMax)))
    : DEFAULT_CONFIG.maxLiveProfiles
  const rawUploadSec = Number(src.publishUploadTimeoutSeconds)
  const publishUploadTimeoutSeconds = Number.isFinite(rawUploadSec)
    ? Math.max(120, Math.min(1800, Math.trunc(rawUploadSec)))
    : DEFAULT_CONFIG.publishUploadTimeoutSeconds
  const rawStrategy = typeof src.backgroundWindowStrategy === 'string'
    ? src.backgroundWindowStrategy.trim().toLowerCase()
    : DEFAULT_CONFIG.backgroundWindowStrategy
  const backgroundWindowStrategy = VALID_WINDOW_STRATEGIES.has(rawStrategy)
    ? rawStrategy
    : DEFAULT_CONFIG.backgroundWindowStrategy
  const rawIphoneControlPath = typeof src.iphoneControlPath === 'string' ? src.iphoneControlPath.trim() : ''
  const iphoneControlPath = rawIphoneControlPath &&
    !rawIphoneControlPath.includes('\0') &&
    isAbsolute(rawIphoneControlPath) &&
    !rawIphoneControlPath.split(/[\\/]+/).includes('..')
    ? rawIphoneControlPath
    : null
  const rawDriverBackend = typeof src.defaultDeviceDriverBackend === 'string'
    ? src.defaultDeviceDriverBackend.trim().toLowerCase()
    : DEFAULT_CONFIG.defaultDeviceDriverBackend
  const defaultDeviceDriverBackend = VALID_DEVICE_DRIVER_BACKENDS.has(rawDriverBackend)
    ? rawDriverBackend
    : DEFAULT_CONFIG.defaultDeviceDriverBackend
  const rawModes = src.collectionTransportModes
  const collectionTransportModes = {}
  if (rawModes && typeof rawModes === 'object' && !Array.isArray(rawModes)) {
    for (const [k, v] of Object.entries(rawModes)) {
      if (typeof v === 'string' && v.trim()) {
        collectionTransportModes[String(k).trim()] = v.trim().toLowerCase()
      }
    }
  }
  const rawNotif = src.notifications && typeof src.notifications === 'object' ? src.notifications : {}
  const rawWebhookUrl = typeof rawNotif.webhookUrl === 'string' && rawNotif.webhookUrl.trim() ? rawNotif.webhookUrl.trim() : null
  const rawWebhookSecret = typeof rawNotif.webhookSecret === 'string' && rawNotif.webhookSecret.trim() ? rawNotif.webhookSecret.trim() : null
  return {
    ...DEFAULT_CONFIG,
    ...src,
    localMatrixEnabled: typeof src.localMatrixEnabled === 'boolean' ? src.localMatrixEnabled : null,
    residentSessions: src.residentSessions !== false,
    sessionIdleSeconds,
    maxLiveProfiles,
    publishUploadTimeoutSeconds,
    backgroundWindowStrategy,
    collectionBlockMedia: src.collectionBlockMedia !== false,
    iphoneControlPath,
    defaultDeviceDriverBackend,
    collectionTransportModes,
    notifications: {
      desktopEnabled: rawNotif.desktopEnabled !== false,
      notifyOnSuccess: Boolean(rawNotif.notifyOnSuccess),
      webhookUrl: rawWebhookUrl,
      webhookSecret: rawWebhookSecret,
    },
    orkGenerations:
      src.orkGenerations && typeof src.orkGenerations === 'object'
        ? { ...src.orkGenerations }
        : {},
  }
}

const configWriteTails = new Map()

/**
 * Atomic JSON configuration store under `$DSH_HOME/omnimux/social/config.json`
 * with serialized read-modify-write updates per file.
 */
export function createConfigStore({ configFile, logger }) {
  let cache = null

  async function withWriteLock(fn) {
    const prev = configWriteTails.get(configFile) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => undefined, () => undefined)
    configWriteTails.set(configFile, tail)
    try {
      return await run
    } finally {
      if (configWriteTails.get(configFile) === tail) {
        configWriteTails.delete(configFile)
      }
    }
  }

  async function writeAtomic(doc) {
    await atomicWriteJson(configFile, doc, { mode: 0o600, dirMode: 0o700, fsync: false })
  }

  async function load() {
    if (cache) return normalizeConfigDoc(cache)
    try {
      const raw = await readFile(configFile, 'utf8')
      const parsed = JSON.parse(raw)
      cache = normalizeConfigDoc(parsed)
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger?.warn?.('omnimux-social: failed reading config.json, resetting defaults', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
      cache = normalizeConfigDoc(DEFAULT_CONFIG)
    }
    return normalizeConfigDoc(cache)
  }

  async function updateLocked(patch) {
    const current = await load()
    const next = normalizeConfigDoc({
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
      collectionTransportModes:
        patch?.collectionTransportModes && typeof patch.collectionTransportModes === 'object'
          ? { ...current.collectionTransportModes, ...patch.collectionTransportModes }
          : { ...(current.collectionTransportModes || {}) },
      orkGenerations:
        patch?.orkGenerations && typeof patch.orkGenerations === 'object'
          ? { ...current.orkGenerations, ...patch.orkGenerations }
          : { ...(current.orkGenerations || {}) },
    })
    await writeAtomic(next)
    cache = next
    return normalizeConfigDoc(next)
  }

  async function update(patch) {
    return withWriteLock(() => updateLocked(patch))
  }

  async function assertAndRecordOrkGeneration(serverUrl, generation) {
    const gen = Number(generation)
    if (!Number.isFinite(gen) || gen < 1) return 1
    return withWriteLock(async () => {
      const cfg = await load()
      const key = String(serverUrl || '').replace(/\/+$/, '').toLowerCase()
      const previous = Number(cfg.orkGenerations?.[key] || 0)
      if (previous > 0 && gen < previous) {
        throw new SocialError(
          'rollback-detected',
          `Team Server key generation rolled back (${gen} < ${previous}); refusing downgrade`,
        )
      }
      if (gen > previous) {
        await updateLocked({
          orkGenerations: {
            ...cfg.orkGenerations,
            [key]: gen,
          },
        })
      }
      return gen
    })
  }

  return {
    load,
    update,
    assertAndRecordOrkGeneration,
  }
}
