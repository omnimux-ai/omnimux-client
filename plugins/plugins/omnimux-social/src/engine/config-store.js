import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { SocialError } from '../errors.js'

const DEFAULT_CONFIG = Object.freeze({
  autoStartSidecar: false,
  autoRegisterMcp: true,
  rememberOrgKey: false,
  agentPath: null,
  corePath: null,
  geoipPath: null,
  teamServerUrl: null,
  orkGenerations: {},
})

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
    if (cache) return { ...cache, orkGenerations: { ...(cache.orkGenerations || {}) } }
    try {
      const raw = await readFile(configFile, 'utf8')
      const parsed = JSON.parse(raw)
      cache = {
        ...DEFAULT_CONFIG,
        ...(parsed && typeof parsed === 'object' ? parsed : {}),
        orkGenerations:
          parsed?.orkGenerations && typeof parsed.orkGenerations === 'object'
            ? { ...parsed.orkGenerations }
            : {},
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger?.warn?.('omnimux-social: failed reading config.json, resetting defaults', {
          error: err instanceof Error ? err.message : String(err),
        })
      }
      cache = { ...DEFAULT_CONFIG, orkGenerations: {} }
    }
    return { ...cache, orkGenerations: { ...(cache.orkGenerations || {}) } }
  }

  async function update(patch) {
    const current = await load()
    const next = {
      ...current,
      ...(patch && typeof patch === 'object' ? patch : {}),
      orkGenerations:
        patch?.orkGenerations && typeof patch.orkGenerations === 'object'
          ? { ...current.orkGenerations, ...patch.orkGenerations }
          : { ...(current.orkGenerations || {}) },
    }
    cache = next
    await writeAtomic(next)
    return { ...next, orkGenerations: { ...next.orkGenerations } }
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
