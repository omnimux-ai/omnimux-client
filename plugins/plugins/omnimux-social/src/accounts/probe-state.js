import { readFile } from 'node:fs/promises'
import { atomicWriteJson } from '../../lib/host-kit.js'

export const PROBE_BACKOFF_MS = [30_000, 60_000, 120_000, 300_000]
export const probeFailureBackoff = new Map()
const probeStoreWriteTails = new Map()

/**
 * Persistent `0o600` login-probe failure backoff store so backoff survives host restarts
 * and resets automatically when an account's exit key changes or login succeeds.
 * @param {{ probeStateFile: string, logger?: object }} opts
 */
export function createProbeStateStore({ probeStateFile, logger = null } = {}) {
  let cache = null
  let loadPromise = null

  async function withWriteLock(fn) {
    const prev = probeStoreWriteTails.get(probeStateFile) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => undefined, () => undefined)
    probeStoreWriteTails.set(probeStateFile, tail)
    try {
      return await run
    } finally {
      if (probeStoreWriteTails.get(probeStateFile) === tail) {
        probeStoreWriteTails.delete(probeStateFile)
      }
    }
  }

  async function load() {
    if (cache) return cache
    if (!loadPromise) {
      loadPromise = readFile(probeStateFile, 'utf8')
        .then((raw) => {
          const parsed = JSON.parse(raw)
          cache = {
            version: 1,
            accounts: parsed?.accounts && typeof parsed.accounts === 'object' ? { ...parsed.accounts } : {},
          }
          return cache
        })
        .catch((err) => {
          if (err?.code !== 'ENOENT') {
            logger?.warn?.('omnimux-social: probe-state.json read warning', {
              error: err instanceof Error ? err.message : String(err),
            })
          }
          cache = { version: 1, accounts: {} }
          return cache
        })
        .finally(() => {
          loadPromise = null
        })
    }
    return loadPromise
  }

  async function persist(next) {
    cache = next
    const snapshot = structuredClone(next)
    await atomicWriteJson(probeStateFile, snapshot, { mode: 0o600, dirMode: 0o700, fsync: false })
  }

  return {
    async get(accountId) {
      if (!accountId) return null
      const state = await load()
      const entry = state.accounts[accountId]
      return entry ? { ...entry } : null
    },
    async recordFailure(accountId, { failures, retryAfterMs, lastError = '', lastExitKey = null, nowMs = Date.now() }) {
      if (!accountId) return null
      return withWriteLock(async () => {
        const state = await load()
        const entry = {
          failures: Number(failures) || 1,
          retryAfterMs: Number(retryAfterMs) || nowMs + PROBE_BACKOFF_MS[0],
          lastError: String(lastError || '').slice(0, 200),
          lastExitKey: lastExitKey || null,
          updatedAt: new Date(nowMs).toISOString(),
        }
        state.accounts[accountId] = entry
        await persist(state)
        return { ...entry }
      })
    },
    async clear(accountId) {
      if (!accountId) return
      await withWriteLock(async () => {
        const state = await load()
        if (!Object.hasOwn(state.accounts, accountId)) return
        delete state.accounts[accountId]
        await persist(state)
      })
    },
    async list() {
      const state = await load()
      return structuredClone(state.accounts)
    },
  }
}

export function resetLoginProbeBackoff(accountId = null) {
  if (accountId) probeFailureBackoff.delete(accountId)
  else probeFailureBackoff.clear()
}
