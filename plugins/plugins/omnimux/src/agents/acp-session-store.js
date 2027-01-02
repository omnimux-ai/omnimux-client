import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const STORE_VERSION = 1
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const KEY_FILE_RE = /^[a-f0-9]{32}\.json$/

function hashSessionKey(providerId, dshSessionId) {
  return createHash('sha256')
    .update(`${String(providerId)}\0${String(dshSessionId)}`, 'utf8')
    .digest('hex')
    .slice(0, 32)
}

function sanitizeRecord(raw, providerId, dshSessionId, nowMs) {
  if (!raw || typeof raw !== 'object') return null
  if (raw.version !== STORE_VERSION) return null
  if (typeof raw.cliSessionId !== 'string' || !raw.cliSessionId.trim()) return null
  if (!Array.isArray(raw.deliveredKeys) || !raw.deliveredKeys.every((key) => typeof key === 'string')) return null
  const snapshots = {}
  if (raw.lastSentSnapshots && typeof raw.lastSentSnapshots === 'object' && !Array.isArray(raw.lastSentSnapshots)) {
    for (const [k, v] of Object.entries(raw.lastSentSnapshots)) {
      if (typeof k === 'string' && typeof v === 'string') snapshots[k] = v
    }
  }
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : nowMs
  return {
    version: STORE_VERSION,
    providerId: String(providerId),
    dshSessionId: String(dshSessionId),
    cliSessionId: raw.cliSessionId,
    modelId: typeof raw.modelId === 'string' ? raw.modelId : '',
    reasoningEffort: typeof raw.reasoningEffort === 'string' ? raw.reasoningEffort : '',
    systemPromptHash: typeof raw.systemPromptHash === 'string' ? raw.systemPromptHash : '',
    deliveredKeys: [...raw.deliveredKeys],
    lastSentSnapshots: snapshots,
    updatedAt,
  }
}

function debugLog(message, detail) {
  if (process.env.OMNIMUX_DEBUG) {
    console.debug(`[omnimux] acp-session-store: ${message}`, detail ?? '')
  }
}

/**
 * Async-only persisted store for minimal ACP session routing state.
 * Stores session identifiers and message hash cursors only — never credentials,
 * tokens, or raw conversation text. When `stateDir` is omitted, falls back to
 * an in-memory map without touching the filesystem.
 */
export function createAcpSessionStore({
  stateDir,
  now = () => Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
} = {}) {
  const memory = new Map()
  const writeChains = new Map()
  const useDisk = typeof stateDir === 'string' && stateDir.trim().length > 0
  const rootDir = useDisk ? stateDir : null
  const workspacesDir = useDisk ? join(stateDir, 'workspaces') : null

  const enqueue = (key, task) => {
    const prev = writeChains.get(key) ?? Promise.resolve()
    const next = prev.catch(() => undefined).then(task)
    writeChains.set(key, next)
    void next.finally(() => {
      if (writeChains.get(key) === next) writeChains.delete(key)
    })
    return next
  }

  const fileFor = (key) => join(rootDir, `${key}.json`)
  const workspaceFor = (key) => join(workspacesDir, key)

  return {
    persistent: useDisk,

    async load(providerId, dshSessionId) {
      const key = hashSessionKey(providerId, dshSessionId)
      if (!useDisk) {
        const entry = memory.get(key)
        return entry ? structuredClone(entry) : null
      }
      // Wait for any in-flight write for this session key before reading.
      const pending = writeChains.get(key)
      if (pending) await pending.catch(() => undefined)
      let text
      try {
        text = await readFile(fileFor(key), 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return null
        debugLog('read failed', error?.code || error?.message)
        return null
      }
      try {
        const parsed = JSON.parse(text)
        const record = sanitizeRecord(parsed, providerId, dshSessionId, now())
        if (!record) debugLog('ignored invalid session record', key)
        return record
      } catch (error) {
        debugLog('corrupt session record ignored', error?.message || 'parse-error')
        return null
      }
    },

    async save(providerId, dshSessionId, input) {
      const key = hashSessionKey(providerId, dshSessionId)
      const record = sanitizeRecord(
        {
          version: STORE_VERSION,
          providerId,
          dshSessionId,
          cliSessionId: input?.cliSessionId,
          modelId: input?.modelId,
          reasoningEffort: input?.reasoningEffort,
          systemPromptHash: input?.systemPromptHash,
          deliveredKeys: input?.deliveredKeys,
          lastSentSnapshots: input?.lastSentSnapshots,
          updatedAt: now(),
        },
        providerId,
        dshSessionId,
        now(),
      )
      if (!record) return null
      if (!useDisk) {
        memory.set(key, structuredClone(record))
        return structuredClone(record)
      }
      return enqueue(key, async () => {
        await mkdir(rootDir, { recursive: true, mode: 0o700 })
        const tmpName = `.${key}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
        const tmpPath = join(rootDir, tmpName)
        const targetPath = fileFor(key)
        try {
          await writeFile(tmpPath, JSON.stringify(record) + '\n', { encoding: 'utf8', mode: 0o600 })
          await rename(tmpPath, targetPath)
          return structuredClone(record)
        } catch (error) {
          await rm(tmpPath, { force: true }).catch(() => undefined)
          throw error
        }
      })
    },

    async ensureWorkspaceDir(providerId, dshSessionId) {
      if (!useDisk) return null
      const key = hashSessionKey(providerId, dshSessionId)
      const dir = workspaceFor(key)
      await mkdir(dir, { recursive: true, mode: 0o700 })
      return realpath(dir)
    },

    async delete(providerId, dshSessionId) {
      const key = hashSessionKey(providerId, dshSessionId)
      if (!useDisk) {
        memory.delete(key)
        return
      }
      await enqueue(key, async () => {
        await Promise.all([
          rm(fileFor(key), { force: true }).catch((error) => {
            if (error?.code !== 'ENOENT') debugLog('state delete failed', error?.code || error?.message)
          }),
          rm(workspaceFor(key), { recursive: true, force: true, maxRetries: 2 }).catch((error) => {
            if (error?.code !== 'ENOENT') debugLog('workspace delete failed', error?.code || error?.message)
          }),
        ])
      })
    },

    async pruneStale() {
      const cutoff = now() - maxAgeMs
      if (!useDisk) {
        let removed = 0
        for (const [key, entry] of memory.entries()) {
          if (entry.updatedAt < cutoff) {
            memory.delete(key)
            removed += 1
          }
        }
        return removed
      }
      let entries
      try {
        entries = await readdir(rootDir, { withFileTypes: true })
      } catch (error) {
        if (error?.code === 'ENOENT') return 0
        debugLog('prune readdir failed', error?.code || error?.message)
        return 0
      }
      let removed = 0
      const activeKeys = new Set()
      for (const entry of entries) {
        if (!entry.isFile() || !KEY_FILE_RE.test(entry.name)) continue
        const key = entry.name.slice(0, -'.json'.length)
        const filePath = join(rootDir, entry.name)
        let expired = false
        try {
          const parsed = JSON.parse(await readFile(filePath, 'utf8'))
          const updatedAt = Number(parsed?.updatedAt)
          expired = !Number.isFinite(updatedAt) || updatedAt < cutoff
        } catch {
          expired = true
        }
        if (expired) {
          await enqueue(key, async () => {
            await Promise.all([
              rm(filePath, { force: true }).catch(() => undefined),
              rm(workspaceFor(key), { recursive: true, force: true }).catch(() => undefined),
            ])
          })
          removed += 1
        } else {
          activeKeys.add(key)
        }
      }
      // Clean up orphaned workspace directories only when they are older than maxAgeMs,
      // so an in-flight Turn 1 workspace without a saved metadata file yet is never removed.
      try {
        const wsEntries = await readdir(workspacesDir, { withFileTypes: true })
        for (const entry of wsEntries) {
          if (!entry.isDirectory()) continue
          if (/^[a-f0-9]{32}$/.test(entry.name) && !activeKeys.has(entry.name)) {
            const wsPath = workspaceFor(entry.name)
            try {
              const info = await stat(wsPath)
              if (info.mtimeMs < cutoff) {
                await rm(wsPath, { recursive: true, force: true }).catch(() => undefined)
              }
            } catch (error) {
              if (error?.code !== 'ENOENT') debugLog('prune workspace stat failed', error?.code || error?.message)
            }
          }
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') debugLog('prune workspaces failed', error?.code || error?.message)
      }
      return removed
    },
  }
}
