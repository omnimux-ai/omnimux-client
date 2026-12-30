/**
 * Asynchronous, bounded rewind checkpoint registry for Hub (`omnimux`).
 *
 * Captures pre-turn artifact snapshots contributed by domain plugins
 * (`omnimux-workflow`, `omnimux-clip`, etc.) via `registerProvider(...)`
 * whenever a durable user message lands on a session.
 *
 * Invariants:
 * - Zero synchronous filesystem I/O: persistence uses `node:fs/promises` only.
 * - File paths are derived from `sha256(sessionId)` so arbitrary session IDs
 *   cannot traverse outside the checkpoints directory.
 * - In-memory storage is bounded by LRU session count and per-session count.
 * - Disk writes are serialized per session with atomic temp-file rename; reads
 *   await any in-flight write for the same session.
 */

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const MAX_REWIND_SESSIONS = 64
export const MAX_CHECKPOINTS_PER_SESSION = 30
const CHECKPOINT_SCHEMA_VERSION = 1

function sessionFileHash(sessionId) {
  return createHash('sha256').update(String(sessionId)).digest('hex')
}

function normalizeSessionId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed && trimmed.length <= 256 ? trimmed : ''
}

function normalizeMessageId(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  return trimmed && trimmed.length <= 256 ? trimmed : ''
}

function touchLru(map, key, value, limit) {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > limit) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

function trimCheckpoints(list) {
  if (!Array.isArray(list) || list.length === 0) return []
  const sorted = [...list].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))
  return sorted.length > MAX_CHECKPOINTS_PER_SESSION
    ? sorted.slice(sorted.length - MAX_CHECKPOINTS_PER_SESSION)
    : sorted
}

function sanitizeStoredCheckpoint(raw) {
  if (!raw || typeof raw !== 'object') return null
  const messageId = normalizeMessageId(raw.messageId)
  if (!messageId) return null
  const seq = typeof raw.seq === 'number' && Number.isSafeInteger(raw.seq) && raw.seq >= 0 ? raw.seq : -1
  if (seq < 0) return null
  const entries = Array.isArray(raw.entries)
    ? raw.entries.filter((item) => (
      item && typeof item === 'object'
      && typeof item.providerId === 'string' && item.providerId
      && typeof item.kind === 'string' && item.kind
      && typeof item.artifactId === 'string' && item.artifactId
    ))
    : []
  return {
    messageId,
    seq,
    capturedAt: typeof raw.capturedAt === 'number' && Number.isFinite(raw.capturedAt) ? raw.capturedAt : 0,
    entries,
  }
}

/**
 * Create the rewind checkpoint coordinator and provider registry.
 * @param {{ homeDir: string, logger?: { warn?: Function, debug?: Function } }} options
 */
export function createRewindCheckpointRegistry({ homeDir, logger } = {}) {
  const baseDir = join(String(homeDir || ''), 'omnimux', 'rewind-checkpoints')
  /** @type {Map<string, object>} */
  const providers = new Map()
  /** @type {Map<string, Array<object>>} */
  const memory = new Map()
  /** @type {Map<string, Promise<void>>} */
  const writeQueues = new Map()
  let dirReadyPromise = null

  function filePathFor(sessionId) {
    return join(baseDir, `${sessionFileHash(sessionId)}.json`)
  }

  function ensureDir() {
    if (!dirReadyPromise) {
      dirReadyPromise = mkdir(baseDir, { recursive: true, mode: 0o700 }).catch((error) => {
        dirReadyPromise = null
        throw error
      })
    }
    return dirReadyPromise
  }

  function enqueueWrite(sessionId, snapshot) {
    const prev = writeQueues.get(sessionId) ?? Promise.resolve()
    const payload = JSON.stringify({
      version: CHECKPOINT_SCHEMA_VERSION,
      sessionId,
      checkpoints: snapshot,
    })
    const next = prev
      .catch(() => {})
      .then(async () => {
        await ensureDir()
        const target = filePathFor(sessionId)
        const temp = `${target}.${randomUUID()}.tmp`
        try {
          await writeFile(temp, payload, { encoding: 'utf8', mode: 0o600 })
          await rename(temp, target)
        } catch (error) {
          try {
            await rm(temp, { force: true })
          } catch (cleanupErr) {
            logger?.debug?.('omnimux: rewind checkpoint temp cleanup failed', {
              message: cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
            })
          }
          logger?.warn?.('omnimux: rewind checkpoint write failed', {
            sessionId,
            message: error instanceof Error ? error.message : String(error),
          })
        }
      })
    writeQueues.set(sessionId, next)
    next.finally(() => {
      if (writeQueues.get(sessionId) === next) writeQueues.delete(sessionId)
    })
    return next
  }

  async function loadSessionCheckpoints(sessionId) {
    const sid = normalizeSessionId(sessionId)
    if (!sid) return []
    const pending = writeQueues.get(sid)
    if (pending) await pending
    if (memory.has(sid)) return memory.get(sid)
    try {
      const raw = await readFile(filePathFor(sid), 'utf8')
      const parsed = JSON.parse(raw)
      if (parsed?.version !== CHECKPOINT_SCHEMA_VERSION || !Array.isArray(parsed?.checkpoints)) {
        return []
      }
      const list = trimCheckpoints(parsed.checkpoints.map(sanitizeStoredCheckpoint).filter(Boolean))
      touchLru(memory, sid, list, MAX_REWIND_SESSIONS)
      return list
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        logger?.warn?.('omnimux: rewind checkpoint read failed', {
          sessionId: sid,
          message: error instanceof Error ? error.message : String(error),
        })
      }
      return []
    }
  }

  function registerProvider(provider) {
    if (
      !provider
      || typeof provider.id !== 'string' || !provider.id.trim()
      || typeof provider.kind !== 'string' || !provider.kind.trim()
      || typeof provider.capture !== 'function'
      || typeof provider.describeDiff !== 'function'
      || typeof provider.restore !== 'function'
    ) {
      throw new TypeError('rewind checkpoint provider requires id, kind, capture, describeDiff, and restore')
    }
    const id = provider.id.trim()
    providers.set(id, provider)
    return () => {
      if (providers.get(id) === provider) providers.delete(id)
    }
  }

  async function captureForMessage({ sessionId, messageId, seq, cwd } = {}) {
    const sid = normalizeSessionId(sessionId)
    const mid = normalizeMessageId(messageId)
    if (!sid || !mid || !Number.isSafeInteger(seq) || seq < 0) return null
    if (providers.size === 0) return null

    const entries = []
    for (const [providerId, provider] of providers.entries()) {
      try {
        const captured = await provider.capture({ sessionId: sid, messageId: mid, seq, cwd })
        if (!Array.isArray(captured)) continue
        for (const item of captured) {
          if (!item || typeof item !== 'object' || typeof item.artifactId !== 'string' || !item.artifactId.trim()) {
            continue
          }
          entries.push({
            providerId,
            kind: provider.kind,
            artifactId: item.artifactId.trim(),
            title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : item.artifactId.trim(),
            meta: item.meta && typeof item.meta === 'object' ? item.meta : {},
            payload: item.payload,
          })
        }
      } catch (error) {
        logger?.warn?.('omnimux: rewind checkpoint capture provider failed', {
          providerId,
          sessionId: sid,
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }

    const checkpoint = {
      messageId: mid,
      seq,
      capturedAt: Date.now(),
      entries,
    }
    const existing = await loadSessionCheckpoints(sid)
    const next = trimCheckpoints([...existing.filter((cp) => cp.messageId !== mid), checkpoint])
    touchLru(memory, sid, next, MAX_REWIND_SESSIONS)
    await enqueueWrite(sid, next)
    return checkpoint
  }

  async function getCheckpoint(sessionId, messageId) {
    const mid = normalizeMessageId(messageId)
    if (!mid) return null
    const list = await loadSessionCheckpoints(sessionId)
    return list.find((cp) => cp.messageId === mid) ?? null
  }

  async function describeCheckpointDiff(sessionId, messageId, ctx = {}) {
    const checkpoint = await getCheckpoint(sessionId, messageId)
    if (!checkpoint) {
      return { hasCheckpoint: false, artifacts: [], changedCount: 0 }
    }
    const artifacts = []
    for (const entry of checkpoint.entries) {
      const provider = providers.get(entry.providerId)
      if (!provider) {
        artifacts.push({
          kind: entry.kind,
          id: entry.artifactId,
          title: entry.title,
          available: false,
          changed: false,
        })
        continue
      }
      try {
        const diff = await provider.describeDiff(entry, { sessionId, ...ctx })
        if (diff && typeof diff === 'object') {
          artifacts.push({
            kind: entry.kind,
            id: entry.artifactId,
            title: entry.title,
            available: Boolean(diff.available),
            changed: Boolean(diff.changed),
            ...diff,
          })
        }
      } catch (error) {
        logger?.warn?.('omnimux: rewind checkpoint diff provider failed', {
          providerId: entry.providerId,
          artifactId: entry.artifactId,
          message: error instanceof Error ? error.message : String(error),
        })
        artifacts.push({
          kind: entry.kind,
          id: entry.artifactId,
          title: entry.title,
          available: false,
          changed: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
    return {
      hasCheckpoint: true,
      artifacts,
      changedCount: artifacts.filter((item) => item.available && item.changed).length,
    }
  }

  async function restoreCheckpoint(sessionId, messageId, { artifactIds, cwd, childSessionId } = {}) {
    const checkpoint = await getCheckpoint(sessionId, messageId)
    if (!checkpoint) return { restored: [], failed: [] }

    const filterIds = Array.isArray(artifactIds) && artifactIds.length > 0
      ? new Set(artifactIds.map((id) => String(id)))
      : null
    const restored = []
    const failed = []

    for (const entry of checkpoint.entries) {
      if (filterIds && !filterIds.has(entry.artifactId)) continue
      const provider = providers.get(entry.providerId)
      if (!provider) {
        failed.push({
          kind: entry.kind,
          id: entry.artifactId,
          title: entry.title,
          reason: 'provider-unavailable',
        })
        continue
      }
      try {
        const diff = await provider.describeDiff(entry, { sessionId, cwd, childSessionId })
        if (!diff?.available || !diff?.changed) continue
        const result = await provider.restore(entry, { sessionId, cwd, childSessionId })
        restored.push(result ?? {
          kind: entry.kind,
          id: entry.artifactId,
          title: entry.title,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        logger?.warn?.('omnimux: rewind checkpoint restore failed', {
          providerId: entry.providerId,
          artifactId: entry.artifactId,
          message,
        })
        failed.push({
          kind: entry.kind,
          id: entry.artifactId,
          title: entry.title,
          reason: message,
        })
      }
    }
    return { restored, failed }
  }

  async function inheritCheckpoints(parentSessionId, childSessionId, beforeSeq) {
    const parentId = normalizeSessionId(parentSessionId)
    const childId = normalizeSessionId(childSessionId)
    if (!parentId || !childId || parentId === childId) return 0
    if (!Number.isSafeInteger(beforeSeq) || beforeSeq <= 0) return 0
    const parentList = await loadSessionCheckpoints(parentId)
    const inherited = trimCheckpoints(parentList.filter((cp) => cp.seq < beforeSeq))
    if (inherited.length === 0) return 0
    touchLru(memory, childId, inherited, MAX_REWIND_SESSIONS)
    await enqueueWrite(childId, inherited)
    return inherited.length
  }

  async function flushAll() {
    const pending = [...writeQueues.values()]
    if (pending.length > 0) await Promise.allSettled(pending)
  }

  return Object.freeze({
    registerProvider,
    captureForMessage,
    getCheckpoint,
    describeCheckpointDiff,
    restoreCheckpoint,
    inheritCheckpoints,
    flushAll,
  })
}

/**
 * Mount the rewind checkpoint registry onto Hub's session event stream.
 * @param {object} ctx
 * @param {{ homeDir: string, logger?: { warn?: Function, debug?: Function } }} options
 */
export function mountRewindCheckpoints(ctx, { homeDir, logger } = {}) {
  const registry = createRewindCheckpointRegistry({ homeDir, logger })
  const disposers = []

  if (typeof ctx?.on === 'function') {
    const offEvent = ctx.on('session/event', (session, event) => {
      if (event?.type !== 'user/message') return
      if (event?.data?.source?.kind !== 'user') return
      const sessionId = normalizeSessionId(session?.id ?? event?.sessionId)
      const messageId = normalizeMessageId(event?.data?.id)
      const seq = event?.seq
      if (!sessionId || !messageId || !Number.isSafeInteger(seq) || seq < 0) return
      void registry.captureForMessage({
        sessionId,
        messageId,
        seq,
        cwd: session?.header?.cwd,
      }).catch((error) => {
        logger?.warn?.('omnimux: rewind checkpoint capture unhandled error', {
          sessionId,
          message: error instanceof Error ? error.message : String(error),
        })
      })
    })
    if (typeof offEvent === 'function') disposers.push(offEvent)
  }

  const dispose = () => {
    for (const off of disposers.splice(0).reverse()) {
      try {
        off()
      } catch (error) {
        logger?.debug?.('omnimux: rewind checkpoint disposer failed', {
          message: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose, 'omnimux: rewind checkpoints')
  }
  return Object.freeze({ ...registry, dispose })
}
