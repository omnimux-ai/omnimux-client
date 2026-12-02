import { createHash, randomUUID } from 'node:crypto'

export const REQUEST_NAME_MAX = 200

const reqWorkId = caller => `reqlog:${caller}`
const encodeKey = key => createHash('sha256').update(key).digest('hex').slice(0, 32)
const admitDedupKey = (key, epoch) => `req:${encodeKey(key)}:admit:${epoch}`
const settleDedupKey = (key, epoch) => `req:${encodeKey(key)}:settle:${epoch}`
const fingerprintOf = payload => createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex')

export function createRequestsService({
  getCoordDb,
  getReadOnly,
  warn = () => {},
} = {}) {
  const runId = randomUUID()
  const inflight = new Map()
  const callerCache = new Map()
  const fallbackReceipts = new Map()

  const existingCoordDb = () => {
    const db = getCoordDb?.()
    return db && !db.isClosed?.() ? db : null
  }
  const writableCoordDb = () => {
    const db = existingCoordDb()
    return db && db.readonly !== true && getReadOnly?.() !== true ? db : null
  }

  function requestIdentity({ caller, context, name, payload }) {
    return {
      caller,
      context,
      name,
      key: `${caller}\u0000${context}\u0000${name}`,
      dedupKey: `req:${caller}:${context}:${name}`,
      print: fingerprintOf(payload),
    }
  }

  function syncCallerFromDb(caller) {
    const db = existingCoordDb()
    if (!db || typeof caller !== 'string' || caller === '') return undefined
    let bucket = callerCache.get(caller)
    if (bucket === undefined) {
      bucket = { loaded: false, lastSeq: 0, records: new Map() }
      callerCache.set(caller, bucket)
    }
    const workId = reqWorkId(caller)
    if (db.getWork(workId) === undefined) {
      bucket.loaded = true
      return bucket
    }
    let afterSeq = bucket.lastSeq
    while (true) {
      const rows = db.listInbox(workId, { afterSeq, limit: 500 })
      if (rows.length === 0) break
      for (const row of rows) {
        if (row.seq > afterSeq) afterSeq = row.seq
        const data = row.payload
        if (!data || typeof data !== 'object' || typeof data.key !== 'string') continue
        const epoch = Number.isInteger(data.epoch) ? data.epoch : 1
        const prev = bucket.records.get(data.key)
        if (data.op === 'admit') {
          if (prev === undefined || epoch >= prev.epoch) {
            bucket.records.set(data.key, {
              fingerprint: data.fingerprint,
              outcome: 'pending',
              run: data.run,
              at: data.at ?? row.createdAt,
              epoch,
            })
          }
        } else if (data.op === 'settle') {
          if (prev !== undefined && epoch < prev.epoch) continue
          if (data.outcome === 'unsent') {
            bucket.records.set(data.key, {
              fingerprint: undefined,
              outcome: 'unsent',
              at: data.at ?? row.createdAt,
              epoch,
            })
          } else {
            bucket.records.set(data.key, {
              fingerprint: prev?.fingerprint ?? data.fingerprint,
              outcome: data.outcome,
              ...(data.receipt !== undefined ? { receipt: data.receipt } : {}),
              run: prev?.run ?? data.run,
              at: data.at ?? row.createdAt,
              epoch,
            })
          }
        }
      }
      if (rows.length < 500) break
    }
    bucket.lastSeq = afterSeq
    bucket.loaded = true
    return bucket
  }

  function readRecord(request) {
    if (existingCoordDb()) {
      const bucket = syncCallerFromDb(request.caller)
      const hit = bucket?.records.get(request.key)
      if (hit !== undefined && hit.outcome !== 'unsent') return hit
    }
    return fallbackReceipts.get(request.key)
  }

  function nextEpochFor(request) {
    if (!existingCoordDb()) return 1
    const bucket = syncCallerFromDb(request.caller)
    const hit = bucket?.records.get(request.key)
    return hit === undefined ? 1 : hit.epoch + 1
  }

  function ensureReqWork(db, caller) {
    const workId = reqWorkId(caller)
    if (db.getWork(workId) !== undefined) return workId
    db.createWork({
      workId,
      botId: caller,
      kind: 'task',
      logicalAddress: workId,
      status: 'done',
      priority: 'background',
      originKind: 'request_dedup',
      visibility: 'private',
      privacyScoped: false,
      meta: { internal: true, purpose: 'request_idempotency' },
    })
    return workId
  }

  function writeDbEvent(db, caller, dedupKey, payload) {
    const workId = ensureReqWork(db, caller)
    return db.receiveMessage({
      workId,
      kind: 'note',
      dedupKey,
      senderAddress: `foreground:${caller}`,
      senderBotId: caller,
      payload,
      wake: false,
    })
  }

  function verdict(request, record) {
    if (record.fingerprint !== request.print) return { status: 'conflict' }
    if (record.outcome === 'delivered') {
      return record.receipt === undefined ? { status: 'expired' } : { status: 'replay', receipt: record.receipt }
    }
    if (record.outcome === 'uncertain') return { status: 'uncertain' }
    return undefined
  }

  async function knownRequest(request) {
    const record = readRecord(request)
    if (record === undefined) return undefined
    const seen = verdict(request, record)
    if (seen !== undefined) return seen
    if (record.run !== runId) return { status: 'uncertain' }
    const promise = inflight.get(request.key)
    if (promise === undefined) return { status: 'uncertain' }
    await promise.catch(() => {})
    const settled = readRecord(request)
    if (settled === undefined) return undefined
    return verdict(request, settled) ?? { status: 'uncertain' }
  }

  function settleRequest(db, request, epoch, outcome, receipt) {
    try {
      writeDbEvent(db, request.caller, settleDedupKey(request.key, epoch), {
        op: 'settle',
        key: request.key,
        ...(outcome === 'unsent' ? {} : { fingerprint: request.print }),
        outcome,
        ...(receipt !== undefined ? { receipt } : {}),
        at: Date.now(),
        epoch,
      })
      syncCallerFromDb(request.caller)
    } catch (error) {
      warn('omnimux-bots: settling request receipt failed', error)
    }
  }

  async function admitRequest(request, work) {
    const activeInflight = inflight.get(request.key)
    if (activeInflight !== undefined) {
      await activeInflight.catch(() => {})
      const after = readRecord(request)
      if (after === undefined) return admitRequest(request, work)
      return knownRequest(request)
    }
    const record = readRecord(request)
    if (record !== undefined) {
      const seen = verdict(request, record)
      if (seen !== undefined) return seen
      if (record.run !== runId) return { status: 'uncertain' }
      return { status: 'uncertain' }
    }
    if (getReadOnly?.() === true || (existingCoordDb() && existingCoordDb().readonly === true)) {
      return { status: 'readonly' }
    }

    const db = writableCoordDb()
    if (db) {
      const promise = (async () => {
        const rechecked = readRecord(request)
        if (rechecked !== undefined) return { __recheck: true }
        const epoch = nextEpochFor(request)
        const now = Date.now()
        const admitRes = writeDbEvent(db, request.caller, admitDedupKey(request.key, epoch), {
          op: 'admit',
          key: request.key,
          fingerprint: request.print,
          run: runId,
          at: now,
          epoch,
        })
        syncCallerFromDb(request.caller)
        if (admitRes.deduplicated) return { __recheck: true }

        try {
          const receipt = await work()
          if (request.unsent === true) {
            settleRequest(db, request, epoch, 'unsent')
            return receipt
          }
          settleRequest(db, request, epoch, 'delivered', receipt)
          return receipt
        } catch (error) {
          settleRequest(db, request, epoch, 'uncertain')
          throw error
        }
      })()
      inflight.set(request.key, promise)
      try {
        const result = await promise
        if (result && typeof result === 'object' && result.__recheck === true) {
          return knownRequest(request)
        }
        return { status: 'sent', receipt: result }
      } finally {
        inflight.delete(request.key)
      }
    }

    const fresh = { fingerprint: request.print, outcome: 'pending', at: Date.now(), run: runId }
    fallbackReceipts.set(request.key, fresh)
    const promise = (async () => {
      try {
        const receipt = await work()
        if (request.unsent === true) {
          fallbackReceipts.delete(request.key)
          return receipt
        }
        fresh.outcome = 'delivered'
        fresh.receipt = receipt
        fresh.at = Date.now()
        return receipt
      } catch (error) {
        fresh.outcome = 'uncertain'
        fresh.at = Date.now()
        throw error
      }
    })()
    inflight.set(request.key, promise)
    try {
      return { status: 'sent', receipt: await promise }
    } finally {
      inflight.delete(request.key)
    }
  }

  function forgetBotRequests(botId) {
    if (typeof botId !== 'string' || botId === '') return 0
    callerCache.delete(botId)
    let removed = 0
    const prefix = `${botId}\u0000`
    for (const key of fallbackReceipts.keys()) {
      if (key.startsWith(prefix)) {
        fallbackReceipts.delete(key)
        removed += 1
      }
    }
    return removed
  }

  function clearCache() {
    callerCache.clear()
    fallbackReceipts.clear()
  }

  return Object.freeze({
    requestIdentity,
    knownRequest,
    admitRequest,
    settleRequest,
    forgetBotRequests,
    clearCache,
  })
}
