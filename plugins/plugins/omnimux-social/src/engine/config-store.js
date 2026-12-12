import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SocialError } from '../errors.js'

const DEFAULT_CONFIG = Object.freeze({
  autoStartSidecar: false,
  autoRegisterMcp: true,
  rememberOrgKey: false,
  residentSessions: true,
  sessionIdleSeconds: 1800,
  maxLiveProfiles: 4,
  backgroundWindowStrategy: 'auto',
  collectionTransportModes: {},
  agentPath: null,
  corePath: null,
  geoipPath: null,
  teamServerUrl: null,
  orkGenerations: {},
})

const VALID_WINDOW_STRATEGIES = new Set(['auto', 'minimized', 'offscreen'])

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
  const rawStrategy = typeof src.backgroundWindowStrategy === 'string'
    ? src.backgroundWindowStrategy.trim().toLowerCase()
    : DEFAULT_CONFIG.backgroundWindowStrategy
  const backgroundWindowStrategy = VALID_WINDOW_STRATEGIES.has(rawStrategy)
    ? rawStrategy
    : DEFAULT_CONFIG.backgroundWindowStrategy
  const rawModes = src.collectionTransportModes
  const collectionTransportModes = {}
  if (rawModes && typeof rawModes === 'object' && !Array.isArray(rawModes)) {
    for (const [k, v] of Object.entries(rawModes)) {
      if (typeof v === 'string' && v.trim()) {
        collectionTransportModes[String(k).trim()] = v.trim().toLowerCase()
      }
    }
  }
  return {
    ...DEFAULT_CONFIG,
    ...src,
    residentSessions: src.residentSessions !== false,
    sessionIdleSeconds,
    maxLiveProfiles,
    backgroundWindowStrategy,
    collectionTransportModes,
    orkGenerations:
      src.orkGenerations && typeof src.orkGenerations === 'object'
        ? { ...src.orkGenerations }
        : {},
  }
}

/**
 * Atomic JSON configuration store under `$DSH_HOME/omnimux/social/config.json`.
 */
export function createConfigStore({ configFile, logger }) {
  let cache = null

  async function writeAtomic(doc) {
    const dir = dirname(configFile)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const tmp = `${configFile}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`
    await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
    try {
      await rename(tmp, configFile)
    } catch (err) {
      await rm(tmp, { force: true }).catch((rmErr) => {
        logger?.warn?.('omnimux-social: cleanup of temp config failed', { error: rmErr?.message })
      })
      throw err
    }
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

  async function update(patch) {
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
    cache = next
    await writeAtomic(next)
    return normalizeConfigDoc(next)
  }

  async function assertAndRecordOrkGeneration(serverUrl, generation) {
    const gen = Number(generation)
    if (!Number.isFinite(gen) || gen < 1) return 1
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
      await update({
        orkGenerations: {
          ...cfg.orkGenerations,
          [key]: gen,
        },
      })
    }
    return gen
  }

  return {
    load,
    update,
    assertAndRecordOrkGeneration,
  }
}
