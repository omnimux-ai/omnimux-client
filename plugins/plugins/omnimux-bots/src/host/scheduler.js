import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { openCoordinationDb, requiresDeliveryProof, requiresToolVerification } from '../vendor/coordination-db.js'
import { foregroundAddress } from '../vendor/threads.js'
import { BotError } from './state.js'
import {
  BOTS_SOURCE_KIND,
  TASK_FOLLOW_UP_DELIVERY_PREFIX,
  createBotUserMessage,
  deliverPrompt,
  detectSupersededRevisionWarning,
  headOf,
  isContextOnlySource,
  isWakingMessage,
  listWorkInbox,
  createTurnToolTracker,
  queryDeliveryStatus,
  readSessionEvidence,
  targetRevisionOf,
  textOf,
  wakeSingleQueuedInput,
} from './delivery.js'

const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])
const TEXT_KEPT = 2000

// Keep work within a session ordered while letting independent sessions progress.
export function sessionQueue(limit) {
  const active = new Set()
  const pending = []
  function drain() {
    while (active.size < limit) {
      const index = pending.findIndex(item => !active.has(item.key))
      if (index < 0) return
      const [{ key, run, resolve, reject }] = pending.splice(index, 1)
      active.add(key)
      Promise.resolve().then(run).then(resolve, reject).finally(() => {
        active.delete(key)
        drain()
      })
    }
  }
  return (key, run) => new Promise((resolve, reject) => {
    pending.push({ key, run, resolve, reject })
    drain()
  })
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

const heldLocks = new Set()
process.once('exit', () => {
  for (const release of heldLocks) {
    try { release() } catch {}
  }
})

export function acquireHostLock(lockPath, {
  staleMs = 60_000,
  beatMs = 5_000,
  host = hostname(),
  pid = process.pid,
  isAlive = pidAlive,
  now = Date.now,
} = {}) {
  const token = randomUUID()
  let timer

  const read = () => {
    try {
      return JSON.parse(readFileSync(lockPath, 'utf8'))
    } catch (error) {
      return error?.code === 'ENOENT' ? undefined : null
    }
  }
  const age = () => {
    try {
      const mtime = statSync(lockPath).mtimeMs
      const parsed = read()
      const ts = typeof parsed?.updatedAt === 'number' ? Math.max(mtime, parsed.updatedAt) : mtime
      return now() - ts
    } catch {
      return Infinity
    }
  }
  const live = (holder) => {
    if (holder === undefined) return false
    if (holder === null) return age() < staleMs
    if (holder.host === host) {
      return holder.pid !== pid && isAlive(holder.pid) && age() < staleMs
    }
    return age() < staleMs
  }
  const owns = () => read()?.token === token

  const beat = () => {
    if (!owns()) {
      stop()
      return
    }
    const ts = now()
    try {
      const current = read()
      if (current && current.token === token) {
        writeFileSync(lockPath, JSON.stringify({ ...current, updatedAt: ts }), { mode: 0o600 })
        try { chmodSync(lockPath, 0o600) } catch {}
      }
      const time = new Date(ts)
      utimesSync(lockPath, time, time)
    } catch {}
  }

  const stop = () => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }

  function release() {
    stop()
    heldLocks.delete(release)
    if (owns()) {
      try { unlinkSync(lockPath) } catch {}
    }
  }

  function claim() {
    if (owns()) return undefined
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const ts = now()
        writeFileSync(lockPath, JSON.stringify({ pid, host, token, updatedAt: ts }), { flag: 'wx', mode: 0o600 })
        try { chmodSync(lockPath, 0o600) } catch {}
        stop()
        timer = setInterval(beat, beatMs)
        timer.unref?.()
        heldLocks.add(release)
        return undefined
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }
      const holder = read()
      if (live(holder)) return holder ?? {}
      const current = read()
      const unchanged = holder === null
        ? current === null
        : holder?.token !== undefined
          ? current?.token === holder.token
          : JSON.stringify(current) === JSON.stringify(holder)
      if (unchanged) {
        try { unlinkSync(lockPath) } catch {}
      }
    }
    return read() ?? {}
  }

  return { claim, owns, release, read }
}

export function enforceSecureDbPermissions(dbPath) {
  if (typeof dbPath !== 'string' || dbPath === '' || dbPath === ':memory:') return
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${dbPath}${suffix}`
    try {
      if (existsSync(file)) chmodSync(file, 0o600)
    } catch {}
  }
}

export function canonicalDir(dirPath) {
  if (typeof dirPath !== 'string' || dirPath.trim() === '') return undefined
  try {
    return realpathSync(dirPath)
  } catch {
    return dirPath
  }
}

export function createScheduler(ctx, {
  dshHome,
  getState,
  botOf,
  chatOf,
  teamDirOf,
  resolveLogicalSession,
  inputBlocked,
  isTaskFinishing,
  isQuarantined,
  waitsForApproval,
  onWorkSettled,
  onGroupWorkReady,
  onUnrecoveredWorkFailure,
  onSilentWorkStalled,
  runningJobsOfSession,
  hasActiveLocalCliActivity,
  getStallNotified,
  markStallNotified,
  silentCheckMs = 30 * 60 * 1000,
  silentSweepMs = 60_000,
  answerText,
  keepResultFile,
  buildTaskInfo,
  approvalsView,
  lockOptions,
  busyTimeoutMs = 5000,
  recoveryTimeoutMs = 30_000,
  recoveryRetryMs = 3_000,
  warn = () => {},
} = {}) {
  const botsDir = join(dshHome, 'omnimux', 'bots')
  mkdirSync(botsDir, { recursive: true, mode: 0o700 })
  try { chmodSync(botsDir, 0o700) } catch {}

  const lockPath = join(botsDir, 'host.lock')
  const dbPath = join(botsDir, 'coordination.sqlite')
  const lock = acquireHostLock(lockPath, lockOptions)
  const foreignHolder = lock.claim()
  let readOnly = foreignHolder !== undefined || Boolean(isQuarantined?.())

  let coordDb
  try {
    coordDb = openCoordinationDb({
      path: dbPath,
      home: botsDir,
      readonly: readOnly,
      busyTimeoutMs,
      logger: warn,
    })
  } catch (error) {
    if (!readOnly && (error?.code === 'SQLITE_READONLY' || error?.code === 'EACCES')) {
      readOnly = true
      lock.release()
      coordDb = openCoordinationDb({
        path: dbPath,
        home: botsDir,
        readonly: true,
        busyTimeoutMs,
        logger: warn,
      })
    } else {
      lock.release()
      throw error
    }
  }
  if (!readOnly) enforceSecureDbPermissions(dbPath)

  const workSettledListeners = new Set()
  const workHeldListeners = new Set()
  if (typeof onWorkSettled === 'function') workSettledListeners.add(onWorkSettled)
  const activeClaims = new Map()
  const activeWorkClaims = new Map()
  const liveTurns = new Map()
  const fallbackYieldedSessions = new Map()
  const strippedEmptyTurns = new Map()
  const pendingFallbackNoteAcks = new Map()
  const pendingDeliveryMeta = new Map()
  const dispatchListeners = new Map()
  const recoveryControllers = new Set()
  const recoveryRetries = new Map()
  const checkingReceipts = new Map()
  const recoveringSessions = new Set()
  const stallAlertInFlight = new Set()
  const probe = sessionQueue(3)
  const activate = sessionQueue(2)
  let startupDispatch
  let silentSweepTimer

  let disposed = false
  let pumping = null
  let pendingPumpAll = false
  const pendingBotIds = new Set()
  const pendingWorkIds = new Set()

  const isReadOnly = () => Boolean(readOnly || isQuarantined?.() || !lock.owns())
  const isStopped = () => disposed || !coordDb || coordDb.isClosed?.() || isReadOnly()

  const emitWorkSettled = (payload = {}) => {
    if (disposed) return
    const work = payload.work
    const workId = payload.workId ?? work?.workId
    const status = payload.status ?? work?.status ?? payload.outcome
    const normalized = {
      ...payload,
      ...(workId !== undefined ? { workId } : {}),
      ...(status !== undefined ? { status } : {}),
    }
    for (const listener of workSettledListeners) {
      try { listener(normalized) } catch (err) { warn('omnimux-bots: work settled listener failed', err) }
    }
  }

  const UNRECOVERED_HOLD_REASONS = new Set([
    'delivery_probe_timeout',
    'interrupted_tools',
    'delegate_delivery_unknown',
    'delivery_status_unreadable',
    'session_bind_unknown',
    'native_claim_returned',
    'follow_up_delivery_unknown',
    'delivery_status_unverified',
    'idle_loop',
    'ask_back_limit',
    'rework_limit',
    'no_progress',
  ])

  function applyDeliveryEffects(effect) {
    for (const workId of effect.wokenParents ?? []) pendingWorkIds.add(workId)
    for (const workId of effect.wokenAskers ?? []) pendingWorkIds.add(workId)
    // A hold is not a settlement. In particular, privacy and group listeners
    // must not release the original call when its tool outcome is unknown.
    if ((effect.paused && (effect.work?.status === 'needs_verification' || effect.work?.status === 'paused')) || effect.work?.status === 'waiting') {
      for (const listener of workHeldListeners) {
        try { listener(effect) } catch (err) { warn('omnimux-bots: work hold listener failed', err) }
      }
    }
    if (
      effect?.paused === true
      && effect.work
      && effect.work.kind !== 'foreground'
      && (effect.work.status === 'needs_verification' || effect.work.status === 'paused')
      && UNRECOVERED_HOLD_REASONS.has(effect.work.pauseReason)
      && typeof onUnrecoveredWorkFailure === 'function'
    ) {
      try { onUnrecoveredWorkFailure(effect.work) } catch (err) { warn('omnimux-bots: unrecovered failure alert callback failed', err) }
    }
  }

  function addWorkSettledListener(listener) {
    workSettledListeners.add(listener)
    return () => workSettledListeners.delete(listener)
  }

  function formatInboxBatch(work, unreadMessages) {
    const parts = []
    const hasSupersededCandidate = Number.isInteger(work?.revision)
      && unreadMessages.some((msg) => {
        const rev = targetRevisionOf(msg)
        return Number.isInteger(rev) && rev < work.revision
      })
    if (hasSupersededCandidate) {
      const inboxMessages = coordDb && !coordDb.isClosed?.()
        ? listWorkInbox(coordDb, work.workId)
        : []
      const warning = detectSupersededRevisionWarning({ work, unreadMessages, inboxMessages })
      if (warning) parts.push(warning)
    }
    for (const msg of unreadMessages) {
      const payloadText = typeof msg.payload?.text === 'string' && msg.payload.text !== '' ? msg.payload.text : undefined
      const fallbackText = payloadText ?? msg.bodyPreview ?? msg.bodyRef ?? ''
      if (typeof msg.payload?.renderedText === 'string' && msg.payload.renderedText !== '') {
        parts.push(msg.payload.renderedText)
      } else if (msg.kind === 'revise') {
        parts.push(`[Revision #${msg.targetRevision ?? work.revision}]\n${fallbackText}`)
      } else if (msg.kind === 'ask') {
        parts.push(`[Question from ${msg.senderAddress ?? 'teammate'} | wait ${msg.waitId ?? ''}]\n${fallbackText}`)
      } else if (msg.kind === 'answer') {
        parts.push(`[Answer | wait ${msg.waitId ?? ''}]\n${fallbackText}`)
      } else if (msg.kind === 'result') {
        parts.push(`[Result for call ${msg.callId ?? ''}]\n${fallbackText}`)
      } else {
        parts.push(fallbackText)
      }
    }
    return parts.filter(Boolean).join('\n\n')
  }

  function pruneStaleActiveClaim(sessionId) {
    const claim = activeClaims.get(sessionId)
    if (claim === undefined) return undefined
    if (coordDb && !coordDb.isClosed?.()) {
      const w = coordDb.getWork(claim.workId)
      if (!w || TERMINAL_WORK_STATUSES.has(w.status)) {
        activeClaims.delete(sessionId)
        if (activeWorkClaims.get(claim.workId) === sessionId) activeWorkClaims.delete(claim.workId)
        return undefined
      }
    }
    return claim
  }

  function collectBusySessions() {
    const busy = new Set()
    for (const sid of [...activeClaims.keys()]) {
      if (pruneStaleActiveClaim(sid) !== undefined) busy.add(sid)
    }
    for (const agent of ctx.agents?.list?.() ?? []) {
      if (agent?.status === 'running' && agent.id) busy.add(agent.id)
    }
    for (const sid of liveTurns.keys()) busy.add(sid)
    return busy
  }

  function hasCanonicalWorkspaceConflict(work) {
    if (work.kind === 'foreground' || work.workspaceMode !== 'write' || !work.workspaceDir) return false
    const targetDir = canonicalDir(work.workspaceDir)
    if (!targetDir) return false
    for (const active of activeClaims.values()) {
      const runningWork = coordDb.getWork(active.workId)
      if (!runningWork || runningWork.workId === work.workId) continue
      if (runningWork.kind === 'foreground' || runningWork.workspaceMode !== 'write') continue
      if (canonicalDir(runningWork.workspaceDir) === targetDir) return true
    }
    return false
  }

  function reportDispatch(workId, result) {
    for (const listener of dispatchListeners.get(workId) ?? []) listener(result)
  }

  async function dispatchClaimedWork(claim, { signal, onAttempt } = {}) {
    if (isStopped()) return 'stopped'
    const { work, claimToken, claimedRevision, claimedInboxSeq, unreadMessages } = claim
    if (work.meta?.pendingSessionBind) return 'deferred'
    if (work.kind === 'room_work' && work.originKind === 'group') {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'group_owned' })
      onGroupWorkReady?.(work)
      return 'deferred'
    }
    if (work.kind === 'foreground' && unreadMessages.length === 0) {
      coordDb.yieldWork({
        workId: work.workId,
        claimToken,
        nextStatus: 'idle',
        expectedRevision: claimedRevision,
        expectedInboxSeq: claimedInboxSeq,
      })
      return 'yielded'
    }
    const explicitSessionId = work.kind === 'foreground'
      ? unreadMessages.find(m => typeof m.payload?.sessionId === 'string' && m.payload.sessionId !== '')?.payload?.sessionId
      : undefined
    let sessionId = explicitSessionId ?? resolveLogicalSession?.(work.logicalAddress) ?? work.sessionId
    if (work.apiMeta?.origin === 'bot-handoff' && sessionId === chatOf?.(work.botId)) {
      sessionId = undefined
    }
    if (sessionId && isTaskFinishing?.(sessionId)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'task_finishing' })
      return 'deferred'
    }
    if (sessionId && inputBlocked?.(sessionId)) {
      if (work.kind !== 'foreground') {
        const bot = botOf?.(work.botId)
        const ownsDedicatedTask = work.originKind === 'task'
          || Boolean(work.apiMeta?.taskId)
          || Boolean(bot?.tasks?.some(t => t?.workId === work.workId || t?.id === work.workId))
        const liveFgSid = !ownsDedicatedTask && !work.roomId
          ? (resolveLogicalSession?.(foregroundAddress(work.botId)) ?? chatOf?.(work.botId))
          : undefined
        if (liveFgSid && !inputBlocked?.(liveFgSid)) {
          sessionId = liveFgSid
          if (sessionId !== work.sessionId) {
            coordDb.rebindSession(work.workId, sessionId)
          }
        } else {
          sessionId = undefined
        }
      } else {
        sessionId = undefined
      }
    }
    if (!sessionId) {
      if (work.kind !== 'foreground') {
        const res = coordDb.settleWork({
          workId: work.workId,
          outcome: 'failed',
          force: true,
          error: { code: 'coordination/unresolvable_address', message: `No active session for ${work.logicalAddress}` },
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
      } else {
        coordDb.yieldWork({
          workId: work.workId,
          claimToken,
          nextStatus: 'idle',
          expectedRevision: claimedRevision,
          expectedInboxSeq: claimedInboxSeq,
        })
      }
      return 'settled'
    }

    const liveAgent = ctx.agents?.get?.(sessionId)
    if (pruneStaleActiveClaim(sessionId) !== undefined || liveAgent?.status === 'running' || liveTurns.has(sessionId)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'session_busy' })
      return 'deferred'
    }
    if (hasCanonicalWorkspaceConflict(work)) {
      coordDb.requeueInterruptedWork(work.workId, { reason: 'workspace_write_busy' })
      return 'deferred'
    }

    if (!explicitSessionId && sessionId !== work.sessionId) {
      coordDb.rebindSession(work.workId, sessionId)
    }

    const deliveredSeqs = unreadMessages.map(m => m?.seq).filter(Number.isInteger)
    const throughSeq = deliveredSeqs.reduce((max, seq) => (seq > max ? seq : max), 0)
    const { deliveryKey, work: attempt } = coordDb.beginDeliveryAttempt({
      workId: work.workId,
      claimToken,
      throughSeq,
      sessionId,
    })

    onAttempt?.(attempt)
    const isCurrentAttempt = () => isCurrentDelivery(attempt, { allowTurnStart: true })
    const claimRecord = {
      workId: work.workId,
      claimToken,
      claimedRevision,
      claimedInboxSeq,
      deliveryKey,
      throughSeq,
      deliveredSeqs,
      logicalAddress: work.logicalAddress,
      delivering: true,
    }
    activeClaims.set(sessionId, claimRecord)
    activeWorkClaims.set(work.workId, sessionId)

    const body = formatInboxBatch(work, unreadMessages)
    const lastMsg = unreadMessages.at(-1)
    const msgPayload = lastMsg?.payload ?? {}
    const extraSource = msgPayload.source && typeof msgPayload.source === 'object' ? msgPayload.source : {}
    const resolvedRole = msgPayload.role
      ?? msgPayload.callMeta?.role
      ?? msgPayload.workMeta?.role
      ?? (lastMsg?.kind === 'ask' ? 'ask_back' : lastMsg?.kind === 'answer' ? 'answer' : lastMsg?.kind === 'result' ? 'reply' : 'request')
    const exchangeId = msgPayload.exchangeId ?? deliveryKey
    const sourceMeta = {
      ...extraSource,
      kind: BOTS_SOURCE_KIND,
      form: 'relay',
      role: resolvedRole,
      exchangeId,
      idempotencyKey: deliveryKey,
      coordWorkId: work.workId,
      coordThroughSeq: throughSeq,
      coordDeliveredSeqs: deliveredSeqs,
      coordRevision: claimedRevision,
      ...(work.kind !== 'foreground' ? { work: work.workId } : (typeof msgPayload.work === 'string' ? { work: msgPayload.work } : {})),
      ...(work.workRef ? { workRef: work.workRef } : {}),
      ...(msgPayload.replyTo ? { replyTo: msgPayload.replyTo } : {}),
      ...(msgPayload.askWork ? { askWork: msgPayload.askWork } : {}),
      ...(lastMsg?.senderBotId ? { senderSessionId: lastMsg.senderBotId } : {}),
    }

    pendingDeliveryMeta.set(deliveryKey, sourceMeta)

    try {
      const delivered = await deliverPrompt(ctx, {
        sessionId,
        requestId: deliveryKey,
        signal,
        canSend: () => !isStopped() && activeClaims.get(sessionId) === claimRecord &&
          coordDb.getWork(work.workId)?.activeDeliveryKey === deliveryKey,
        text: body || '(continue work)',
        mode: msgPayload.steer === true ? 'steer' : 'queue',
        source: sourceMeta,
      })
      if (signal?.aborted || isStopped()) return 'stopped'
      claimRecord.delivering = false
      reportDispatch(work.workId, { accepted: true, durabilityUnconfirmed: delivered.durabilityUnconfirmed })
      if (!readOnly) enforceSecureDbPermissions(dbPath)
      return 'dispatched'
    } catch (error) {
      if (signal?.aborted || isStopped()) return 'stopped'
      claimRecord.delivering = false
      if (error?.delivered === true) {
        warn('omnimux-bots: post-enqueue flush failed for work', error)
        reportDispatch(work.workId, { accepted: true, durabilityUnconfirmed: true, error })
        return 'dispatched'
      }
      // Keep ownership across the evidence read. A foreground result can otherwise
      // wake the original native input before its verification hold is durable.
      const releaseAttempt = () => {
        pendingDeliveryMeta.delete(deliveryKey)
        if (activeClaims.get(sessionId) !== claimRecord) return
        activeClaims.delete(sessionId)
        if (activeWorkClaims.get(work.workId) === sessionId) activeWorkClaims.delete(work.workId)
      }
      if (isStopped() || error?.code === 'coordination/closed') {
        releaseAttempt()
        return 'stopped'
      }
      warn('omnimux-bots: dispatching work failed', error)
      reportDispatch(work.workId, { accepted: false, error })
      if (!isCurrentAttempt()) {
        releaseAttempt()
        return 'stopped'
      }
      if (work.kind !== 'foreground' && (error?.code === 'not-found' || error?.code === 'session/not-found')) {
        releaseAttempt()
        const res = coordDb.settleWork({
          workId: work.workId,
          outcome: 'failed',
          force: true,
          error: { code: error.code, message: error.message },
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
        return 'failed'
      }

      let status
      try {
        status = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: deliveryKey }, { dshHome, signal })
        if (status.status === 'not_found' && (await readSessionEvidence(ctx, sessionId, signal)).status !== 'ok') {
          throw new BotError('unknown-delivery', 'Original session is unavailable.')
        }
      } catch (statusError) {
        if (signal?.aborted || !isCurrentAttempt()) return 'stopped'
        applyDeliveryEffects(coordDb.pauseWork(work.workId, {
          status: 'needs_verification',
          reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
          detail: {
            sessionId,
            deliveryKey,
            dispatchError: String(error?.message ?? error),
            statusError: String(statusError?.message ?? statusError),
          },
        }))
        return 'paused'
      } finally {
        releaseAttempt()
      }

      if (signal?.aborted || !isCurrentAttempt()) return 'stopped'
      if (status.consumed || status.status === 'running') {
        reportDispatch(work.workId, { accepted: true })
      }
      if (status.status === 'running') {
        activeClaims.set(sessionId, claimRecord)
        activeWorkClaims.set(work.workId, sessionId)
      } else {
        // Native insertion can succeed before the driver throws while waking.
        // Keep the original item available for an explicit proof-based resume.
        const verificationHold = status.status === 'queued' && !status.claimReturned
          ? { reason: 'delegate_delivery_unknown', detail: { sessionId, queuedAfterSendError: true } }
          : undefined
        const reconciled = reconcileReceipt({
          workId: work.workId,
          deliveryStatus: status,
          autoSettle: true,
          resumePending: true,
          verificationHold,
        })
        applyDeliveryEffects(reconciled)
        if (reconciled.settled) emitWorkSettled({ outcome: reconciled.work.status, ...reconciled })
      }
      return 'reconciled'
    }
  }

  function kickScheduler({ botId, workId, throwOnError = false, reportDelivery = false } = {}) {
    if (isStopped()) return Promise.resolve()

    if (startupDispatch && !workId) return startupDispatch()
    if (typeof workId === 'string' && workId !== '') pendingWorkIds.add(workId)
    else if (typeof botId === 'string' && botId !== '') pendingBotIds.add(botId)
    else pendingPumpAll = true

    const receipt = { accepted: false }
    let listenerEntry
    if ((throwOnError || reportDelivery) && typeof workId === 'string' && workId !== '') {
      listenerEntry = result => Object.assign(receipt, result)
      let set = dispatchListeners.get(workId)
      if (set === undefined) dispatchListeners.set(workId, set = new Set())
      set.add(listenerEntry)
    }

    if (pumping === null) {
      // Store the pump promise before SQLite can fail synchronously in its first pass.
      pumping = Promise.resolve().then(async () => {
        try {
          while (!isStopped() && (pendingPumpAll || pendingWorkIds.size > 0 || pendingBotIds.size > 0)) {
            const runAll = pendingPumpAll
            const runWorkIds = [...pendingWorkIds]
            const runBotIds = [...pendingBotIds]
            pendingPumpAll = false
            pendingWorkIds.clear()
            pendingBotIds.clear()

            for (const repairedWorkId of coordDb.reconcileOrphanWaits()) {
              if (!runWorkIds.includes(repairedWorkId)) runWorkIds.push(repairedWorkId)
            }
            const candidates = new Map()
            const addCandidates = filter => {
              for (const work of coordDb.listRecoverableRunning(filter)) candidates.set(work.workId, work)
            }
            if (runAll) {
              addCandidates({})
            } else {
              for (const workId of runWorkIds) addCandidates({ workId })
              for (const botId of runBotIds) addCandidates({ botId })
            }
            for (const work of candidates.values()) {
              // A new explicit answer can supersede a cold read. A broad pump cannot.
              if (!recoveringSessions.has(work.sessionId) || runWorkIds.includes(work.workId)) {
                if (work.originKind === 'bot' && work.kind === 'task' && work.activeDeliveryKey && work.sessionId
                  && !recoveringSessions.has(work.sessionId)) {
                  checkMissedEnd(work)
                } else if (work.hasReply && !activeWorkClaims.has(work.workId)) {
                  await recoverRunningWithNewInput(work)
                }
              }
            }

            const deferredWorkIds = new Set()
            const maxBatch = 64
            let dispatched = 0

            const claimAndDispatch = async (filter) => {
              if (isStopped()) return false
              try {
                if (filter.workId) {
                  const targetWork = coordDb.getWork(filter.workId)
                  if (targetWork?.kind === 'room_work' && targetWork?.originKind === 'group') {
                    if (targetWork.status === 'queued') {
                      onGroupWorkReady?.(targetWork)
                    }
                    return false
                  }
                } else {
                  const readyItems = coordDb.peekReady({
                    ...(filter.botId ? { botId: filter.botId } : {}),
                    limit: 200,
                  })
                  for (const item of readyItems) {
                    if (deferredWorkIds.has(item.workId)) continue
                    const w = coordDb.getWork(item.workId)
                    if (w?.kind === 'room_work' && w?.originKind === 'group') {
                      deferredWorkIds.add(item.workId)
                      if (w.status === 'queued') {
                        onGroupWorkReady?.(w)
                      }
                    }
                  }
                }
                const claim = coordDb.claimReady({
                  ...filter,
                  respectWorkspaceLock: true,
                  excludeWorkIds: deferredWorkIds,
                  excludeSessionIds: collectBusySessions(),
                  recoveringSessions: runWorkIds.includes(filter.workId) && candidates.has(filter.workId) ? undefined : recoveringSessions,
                })
                if (!claim) return false
                const outcome = startupDispatch
                  ? await activate(claim.work.workId, () => dispatchWithDeadline(claim))
                  : await dispatchClaimedWork(claim)
                if (outcome === 'stopped') return false
                if (outcome === 'deferred' || outcome === 'reconciled') deferredWorkIds.add(claim.work.workId)
                dispatched += 1
                return true
              } catch (error) {
                if (disposed || error?.code === 'coordination/closed') return false
                throw error
              }
            }

            for (const [index, targetWorkId] of runWorkIds.entries()) {
              if (dispatched >= maxBatch) {
                for (const workId of runWorkIds.slice(index)) pendingWorkIds.add(workId)
                break
              }
              await claimAndDispatch({ workId: targetWorkId })
            }
            if (!runAll) {
              for (const targetBotId of runBotIds) {
                while (dispatched < maxBatch) {
                  const more = await claimAndDispatch({ botId: targetBotId })
                  if (!more) break
                }
              }
            } else {
              while (dispatched < maxBatch) {
                const more = await claimAndDispatch({})
                if (!more) break
              }
            }
          }
        } finally {
          pumping = null
        }
      })
    }

    if (!listenerEntry) return pumping
    return pumping.finally(() => {
      const set = dispatchListeners.get(workId)
      set?.delete(listenerEntry)
      if (set?.size === 0) dispatchListeners.delete(workId)
    }).then(() => {
      if (throwOnError && receipt.error !== undefined) throw receipt.error
      if (reportDelivery) return receipt
    })
  }

  // D4: Deterministic turn yield for ask_back (DSH 0.2.3-alpha.2 lacks native yieldTurn).
  function yieldToolTurn(exec, reason = 'waiting_ask_back') {
    if (typeof exec?.yieldTurn === 'function') {
      exec.yieldTurn(reason)
      return
    }
    exec?.concludeTurn?.()
    const sessionId = exec?.sessionId ?? exec?.agent?.id ?? exec?.agent?.session?.id ?? exec?.session?.id
    if (typeof sessionId === 'string' && sessionId !== '') {
      fallbackYieldedSessions.set(sessionId, { reason, at: Date.now() })
    }
  }

  // D1: Zero-wake silent note (no scheduler wake!).
  function dispatchNote(target, msgSpec, opts = {}) {
    if (isStopped()) {
      return { delivered: false, queuedInDb: false, readonly: true }
    }
    const idempotencyKey = opts.idempotencyKey
      ?? opts.dedupKey
      ?? msgSpec?.source?.idempotencyKey
      ?? `note_${randomUUID()}`

    let workId = opts.workId
    let sessionId = opts.sessionId
    if (!workId) {
      if (typeof target === 'string' && target !== '') {
        const byId = coordDb.getWork(target)
        const byAddr = byId ?? coordDb.getWorkByLogicalAddress(target)
        const bySess = byAddr ?? coordDb.getWorkBySessionId(target)
        workId = bySess?.workId
        sessionId ??= bySess?.sessionId
        if (!workId) {
          const fgBotId = target.startsWith('fg:') ? target.slice(3)
            : (target.startsWith('foreground:') ? target.slice('foreground:'.length) : undefined)
          const fgBot = fgBotId ? botOf?.(fgBotId) : undefined
          if (fgBot !== undefined) {
            const ensured = coordDb.ensureForegroundWork({
              botId: fgBot.id,
              sessionId: sessionId ?? chatOf?.(fgBot.id) ?? fgBot.sessionId ?? null,
              workspaceDir: canonicalDir(fgBot.workDir ?? teamDirOf?.()),
              privacyScoped: fgBot.private === true,
            }).work
            workId = ensured.workId
            sessionId ??= ensured.sessionId
          }
        }
      }
    }
    if (!workId) {
      return { delivered: false, queuedInDb: false, idempotencyKey }
    }
    const renderedText = typeof msgSpec === 'string'
      ? msgSpec
      : (typeof msgSpec?.text === 'string' ? msgSpec.text : textOf(msgSpec?.content))
    const recv = coordDb.receiveMessage({
      workId,
      kind: 'note',
      dedupKey: opts.dedupKey ?? idempotencyKey,
      senderAddress: opts.senderAddress,
      senderBotId: opts.senderBotId,
      bodyPreview: opts.bodyPreview ?? renderedText.slice(0, 400),
      payload: { ...(opts.payload ?? {}), renderedText },
      dshIdempotencyKey: idempotencyKey,
      wake: false,
    })
    return {
      delivered: false,
      queuedInDb: true,
      idempotencyKey,
      workId,
      seq: recv?.message?.seq,
      deduplicated: Boolean(recv?.deduplicated),
    }
  }

  function recordDirectDeliveryAttempt({ workId, idempotencyKey, sessionId, meta } = {}) {
    if (isStopped() || !workId || !idempotencyKey) return
    coordDb.recordDirectDeliveryAttempt({ workId, idempotencyKey, sessionId })
    if (meta) pendingDeliveryMeta.set(idempotencyKey, meta)
  }

  function runningJobsCount(sessionId) {
    try {
      const list = ctx.get?.('jobs')?.list?.(sessionId)
      if (!Array.isArray(list)) return 0
      return list.filter(j => j && !['completed', 'failed', 'killed', 'exited', 'done', 'stopped'].includes(j.status)).length
    } catch {
      return 0
    }
  }

  function buildResultMeta(work, outcome, bodyText, failure) {
    const senderName = botOf?.(work.botId)?.name ?? 'The other Bot'
    const tag = work.workRef ? ` #${work.workRef}` : ''
    const parentWork = work.parentWorkId ? coordDb.getWork(work.parentWorkId) : undefined
    const grandAsker = parentWork && parentWork.kind !== 'foreground'
      ? botOf?.(coordDb.listCalls({ childWorkId: parentWork.workId, status: 'open', limit: 1 })[0]?.callerBotId)?.name
      : undefined
    const goesOn = grandAsker === undefined
      ? ''
      : ` | for the work ${grandAsker} asked you for; your answer goes to ${grandAsker} once everything you handed on is back`
    let renderedText
    if (outcome === 'done') {
      const header = `[Work${tag} completed by ${senderName} | closed${goesOn}; reply [PASS] if nothing needs to be told to the user]`
      renderedText = typeof bodyText === 'string' && bodyText !== '' ? `${header}\n${bodyText}` : header
    } else if (outcome === 'failed') {
      const errDetail = failure?.code
        ? ` (${failure.code}${failure.message ? `: ${failure.message}` : ''})`
        : ''
      renderedText = `[Work${tag} failed | ${senderName}]\n${senderName} could not complete this work${errDetail}.`
    } else {
      renderedText = `[Work${tag} stopped | ${senderName}]\n${senderName} was stopped before this work finished.`
    }
    return {
      role: 'reply',
      replyTo: work.workId,
      ...(work.workRef ? { workRef: work.workRef } : {}),
      senderName,
      renderedText,
      source: {
        replyTo: work.workId,
        ...(work.workRef ? { workRef: work.workRef } : {}),
        senderName,
      },
    }
  }

  function prepareAnswer(work, text) {
    const senderName = botOf?.(work.botId)?.name ?? 'The other Bot'
    const fullText = answerText?.(work.workId, text, senderName) ?? text
    const parent = work.parentWorkId ? coordDb.getWork(work.parentWorkId) : undefined
    const resultRef = parent && parent.kind !== 'foreground' ? keepResultFile?.(work.workId, fullText) : undefined
    if (fullText.length > TEXT_KEPT) coordDb.updateApiMeta(work.workId, { resultLength: fullText.length })
    return { summary: headOf(fullText, TEXT_KEPT), resultRef, resultMeta: buildResultMeta(work, 'done', fullText) }
  }

  function reconcileReceipt(options) {
    return coordDb.reconcileDeliveryStatus({
      ...options,
      prepareResult(work, text, outcome, error) {
        if (work.kind !== 'task' || work.originKind !== 'bot') return
        if (outcome === 'failed') return { resultMeta: buildResultMeta(work, outcome, '', error) }
        return prepareAnswer(work, text)
      },
    })
  }

  function markStrippedEmptyTurn(sessionId, turn) {
    if (typeof sessionId !== 'string' || sessionId === '') return
    const entry = liveTurns.get(sessionId)
    const effectiveTurn = Number.isInteger(turn) ? turn : entry?.turn
    if (strippedEmptyTurns.size >= 200) {
      strippedEmptyTurns.delete(strippedEmptyTurns.keys().next().value)
    }
    strippedEmptyTurns.set(sessionId, { turn: effectiveTurn, at: Date.now() })
    if (entry && (effectiveTurn === undefined || entry.turn === undefined || entry.turn === effectiveTurn)) {
      entry.strippedEmpty = true
    }
  }

  function handleSessionEvent(session, event) {
    if (!session || !event) return
    const sessionId = session.id ?? session.header?.id
    if (typeof sessionId !== 'string' || sessionId === '') return
    const existingTurn = liveTurns.get(sessionId)
    if (existingTurn && event.type !== 'turn/end') {
      existingTurn.lastActivityAt = Date.now()
    }

    if (event.type === 'turn/start') {
      fallbackYieldedSessions.delete(sessionId)
      const turnNum = event.data?.turn
      const existing = liveTurns.get(sessionId)
      const strippedMark = strippedEmptyTurns.get(sessionId)
      if (strippedMark && Number.isInteger(turnNum) && Number.isInteger(strippedMark.turn) && strippedMark.turn !== turnNum) {
        strippedEmptyTurns.delete(sessionId)
      }
      liveTurns.set(sessionId, {
        turn: turnNum,
        since: existing?.since ?? Date.now(),
        lastActivityAt: Date.now(),
        texts: [],
        steps: 0,
        tools: createTurnToolTracker(),
        info: existing?.info,
        strippedEmpty: false,
      })
      if (!isStopped()) {
        const active = activeClaims.get(sessionId)
        if (active && Number.isInteger(turnNum)) {
          try { coordDb.recordActiveTurn(active.workId, turnNum, { claimToken: active.claimToken }) } catch {}
        }
      }
      return
    }

    if (event.type === 'step/start') {
      strippedEmptyTurns.delete(sessionId)
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry) {
        turnEntry.steps = (turnEntry.steps ?? 0) + 1
        turnEntry.strippedEmpty = false
      }
      return
    }

    if (event.type?.startsWith('tool/')) {
      liveTurns.get(sessionId)?.tools.observe(event)
      return
    }

    if (event.type === 'user/message') {
      const rawSrc = event.data?.source
      const fallbackMeta = rawSrc?.rpcId ? pendingDeliveryMeta.get(rawSrc.rpcId) : undefined
      const src = fallbackMeta
        ? { ...fallbackMeta, ...rawSrc, kind: fallbackMeta.kind ?? rawSrc?.kind }
        : rawSrc
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry && src) {
        if (!turnEntry.info || (isContextOnlySource(turnEntry.info) && !isContextOnlySource(src))) {
          turnEntry.info = src
        }
      }
      if (!isStopped()) {
        const currentTurn = turnEntry?.turn
        if (src?.coordWorkId && Number.isInteger(src.coordNoteSeq)) {
          try { coordDb.ackInboxSeq(src.coordWorkId, src.coordNoteSeq, { turn: currentTurn }) } catch {}
        }
        if (src?.coordWorkId && Number.isInteger(src.coordExactSeq)) {
          try { coordDb.ackInboxSeq(src.coordWorkId, src.coordExactSeq, { turn: currentTurn }) } catch {}
        }
        if (src?.coordWorkId && Array.isArray(src.coordDeliveredSeqs)) {
          for (const seq of src.coordDeliveredSeqs) {
            if (Number.isInteger(seq)) {
              try { coordDb.ackInboxSeq(src.coordWorkId, seq, { turn: currentTurn }) } catch {}
            }
          }
        } else if (src?.coordWorkId && Number.isInteger(src.coordThroughSeq) && src.coordThroughSeq > 0) {
          try { coordDb.ackInbox(src.coordWorkId, src.coordThroughSeq, { turn: currentTurn }) } catch {}
        }
      }
      const pendingAck = pendingFallbackNoteAcks.get(sessionId)
      if (pendingAck && src?.coordNoteSeq !== undefined && Array.isArray(pendingAck.entries)) {
        const remaining = pendingAck.entries.filter(e => !(e.workId === src.coordWorkId && e.seq === src.coordNoteSeq))
        if (remaining.length === 0) pendingFallbackNoteAcks.delete(sessionId)
        else pendingAck.entries = remaining
      }
      return
    }

    if (event.type === 'assistant/message') {
      const turnEntry = liveTurns.get(sessionId)
      if (turnEntry) {
        const txt = textOf(event.data?.message?.content).trim()
        if (txt !== '') turnEntry.texts.push(txt)
      }
      return
    }

    if (event.type === 'turn/end') {
      const turnEntry = liveTurns.get(sessionId)
      const eventTurn = event.data?.turn
      const currentSession = ctx.sessions?.get?.(sessionId)
      if (currentSession && currentSession !== session) return
      // Receipt recovery can already have dispatched a newer revision. Do
      // not remove its claim, tool state or deferred acknowledgements.
      if (Number.isInteger(eventTurn)) {
        if (Number.isInteger(turnEntry?.turn) && eventTurn !== turnEntry.turn) return
        const claim = activeClaims.get(sessionId)
        if (!turnEntry && claim?.deliveryKey && !isStopped()) {
          const claimed = coordDb.getWork(claim.workId)
          if (claimed?.originKind === 'bot' && claimed.kind === 'task' && claimed.activeTurn !== eventTurn) return
        }
      }
      liveTurns.delete(sessionId)
      const fallbackYield = fallbackYieldedSessions.get(sessionId)
      if (fallbackYield !== undefined) fallbackYieldedSessions.delete(sessionId)
      pendingFallbackNoteAcks.delete(sessionId)
      const strippedMark = strippedEmptyTurns.get(sessionId)
      if (strippedMark !== undefined) strippedEmptyTurns.delete(sessionId)

      if (isStopped()) return

      const reason = event.data?.reason
      if (reason?.kind === 'aborted' && reason?.reason?.kind === 'disposed') return

      let active = activeClaims.get(sessionId)
      if (!active && turnEntry?.info?.coordWorkId) {
        const dbWork = coordDb.getWork(turnEntry.info.coordWorkId)
        if (dbWork && dbWork.kind !== 'foreground' && dbWork.kind !== 'room_work' && !TERMINAL_WORK_STATUSES.has(dbWork.status)) {
          active = {
            workId: dbWork.workId,
            claimToken: dbWork.claimToken,
            claimedRevision: dbWork.claimedRevision ?? dbWork.revision,
            claimedInboxSeq: dbWork.claimedInboxSeq ?? dbWork.lastDeliveredSeq ?? 0,
            deliveryKey: dbWork.activeDeliveryKey,
            throughSeq: turnEntry.info.coordThroughSeq ?? dbWork.lastDeliveredSeq ?? 0,
            logicalAddress: dbWork.logicalAddress,
            forceSettle: true,
          }
        }
      }
      if (!active) {
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      const matchesStrippedTurn = strippedMark !== undefined && (
        strippedMark.turn === undefined
        || (turnEntry?.turn ?? eventTurn) === undefined
        || strippedMark.turn === (turnEntry?.turn ?? eventTurn)
      )
      const isStrippedEmptyTurn = Boolean(
        (matchesStrippedTurn || turnEntry?.strippedEmpty === true)
        && (turnEntry?.steps ?? 0) === 0
        && (turnEntry?.texts?.length ?? 0) === 0
        && (turnEntry?.tools.count ?? 0) === 0,
      )
      const ranForActive = Boolean(
        turnEntry?.info?.coordWorkId === active.workId
        || (active.deliveryKey && turnEntry?.info?.idempotencyKey === active.deliveryKey)
        || (turnEntry?.info === undefined && ((turnEntry?.texts?.length ?? 0) > 0 || (turnEntry?.tools.count ?? 0) > 0)),
      )
      const liveAgent = ctx.agents?.get?.(sessionId)
      const activeMsgPendingInInbox = Boolean(
        liveAgent?.inbox && (
          (liveAgent.inbox.nextStep ?? []).some(m =>
            (active.deliveryKey && (m?.source?.idempotencyKey === active.deliveryKey || m?.source?.rpcId === active.deliveryKey))
            || m?.source?.coordWorkId === active.workId)
          || (liveAgent.inbox.nextTurn ?? []).some(m =>
            (active.deliveryKey && (m?.source?.idempotencyKey === active.deliveryKey || m?.source?.rpcId === active.deliveryKey))
            || m?.source?.coordWorkId === active.workId)
        ),
      )

      const work = coordDb.getWork(active.workId)
      const isYielded = fallbackYield !== undefined || reason?.kind === 'yielded'
      if (
        !active.forceSettle
        && !isYielded
        && work
        && work.kind !== 'foreground'
        && !TERMINAL_WORK_STATUSES.has(work.status)
        && reason?.kind !== 'error'
        && reason?.kind !== 'blocked'
        && reason?.kind !== 'aborted'
        && !ranForActive
        && (isStrippedEmptyTurn || active.delivering === true || activeMsgPendingInInbox)
      ) {
        // Turn ended without running this work's own prompt (e.g. a stripped empty step===1
        // user-handoff turn while #W1 is still queued in agent.inbox or delivery is in-flight).
        // Preserve activeClaims / pendingDeliveryMeta so Turn 2 executes and settles it.
        return
      }

      activeClaims.delete(sessionId)
      if (activeWorkClaims.get(active.workId) === sessionId) activeWorkClaims.delete(active.workId)
      if (active.deliveryKey) pendingDeliveryMeta.delete(active.deliveryKey)

      if (!work || TERMINAL_WORK_STATUSES.has(work.status)) return

      // DSH 0.3 can put the claimed input back before publishing turn/end.
      // A failure of that attempt does not terminate the still-queued job.
      if (activeMsgPendingInInbox && !ranForActive && work.kind !== 'foreground' && work.status !== 'stopping' &&
          ['error', 'blocked', 'aborted'].includes(reason?.kind)) {
        if (reason?.kind === 'aborted' && isTaskFinishing?.(sessionId)) return
        applyDeliveryEffects(coordDb.pauseWork(work.workId, {
          status: 'needs_verification', reason: 'native_claim_returned',
          detail: { sessionId, deliveryKey: active.deliveryKey },
        }))
        return
      }

      const ackDeliveredForActive = () => {
        if (!Array.isArray(active.deliveredSeqs)) return active.throughSeq
        const hasUnreadInterleavedNote = coordDb.listInbox(active.workId, { unreadOnly: true, includeNotes: true })
          .some(m => m.kind === 'note' && m.seq <= (active.throughSeq ?? 0))
        if (!hasUnreadInterleavedNote) return active.throughSeq
        for (const seq of active.deliveredSeqs) {
          if (Number.isInteger(seq)) {
            try { coordDb.ackInboxSeq(active.workId, seq) } catch {}
          }
        }
        return undefined
      }

      const failed = reason?.kind === 'error' || reason?.kind === 'blocked'
      const failure = failed ? reason.error ?? { code: 'turn/failed', message: 'Turn failed' } : undefined
      const key = active.deliveryKey
      const delegated = work.kind === 'task' && work.originKind === 'bot' && work.status === 'running'
        && key && key === work.activeDeliveryKey && turnEntry?.info?.coordWorkId === work.workId
        && (turnEntry.info.idempotencyKey ?? turnEntry.info.rpcId) === key
      const interruptedTools = delegated ? turnEntry.tools.interrupted() : []
      if (delegated && (failed || (interruptedTools.length && reason?.kind !== 'aborted'))) {
        // A yield can requeue a revision. Check unknown tool effects before releasing the claim.
        // Use the same verification policy for a live event and a recovered receipt.
        const res = reconcileReceipt({
          workId: work.workId, autoSettle: true, resumePending: true,
          deliveryStatus: {
            status: failed ? 'failed' : 'completed', consumed: true, idempotencyKey: key,
            turn: turnEntry.turn, error: failure, toolCalls: turnEntry.tools.count, interruptedTools,
          },
        })
        applyDeliveryEffects(res)
        if (res.settled) emitWorkSettled({ outcome: res.work.status, ...res })
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      if (isYielded || work.kind === 'foreground') {
        if (active.claimToken) {
          coordDb.yieldWork({
            workId: active.workId,
            claimToken: active.claimToken,
            nextStatus: isYielded ? 'waiting' : 'idle',
            expectedRevision: active.claimedRevision,
            expectedInboxSeq: active.claimedInboxSeq,
            ackThroughSeq: ackDeliveredForActive(),
          })
        } else {
          ackDeliveredForActive()
          if (isYielded && work.kind !== 'foreground') {
            try { coordDb.parkWaiting(active.workId) } catch {}
          }
        }
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      if (failed) {
        const res = coordDb.settleWork({
          workId: active.workId,
          outcome: 'failed',
          force: true,
          error: failure,
          resultMeta: buildResultMeta(work, 'failed', '', failure),
        })
        if (res.settled) emitWorkSettled({ outcome: 'failed', ...res })
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      if (reason?.kind === 'aborted') {
        if (isTaskFinishing?.(sessionId)) return
        const res = coordDb.settleWork({
          workId: active.workId,
          outcome: 'stopped',
          force: true,
          error: { code: 'turn/aborted', message: String(reason?.reason?.reason ?? reason?.reason?.kind ?? 'Turn aborted') },
          resultMeta: buildResultMeta(work, 'stopped', ''),
        })
        if (res.settled) emitWorkSettled({ outcome: 'stopped', ...res })
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      const openReqWaits = coordDb.listWaits({ workId: active.workId, status: 'open' }).filter(w => w.required)
      const hasJobs = runningJobsCount(sessionId) > 0
      const hasApproval = waitsForApproval?.(sessionId) === true
      if (openReqWaits.length > 0 || hasJobs || hasApproval) {
        if (active.claimToken) {
          coordDb.yieldWork({
            workId: active.workId,
            claimToken: active.claimToken,
            nextStatus: 'waiting',
            expectedRevision: active.claimedRevision,
            expectedInboxSeq: active.claimedInboxSeq,
            ackThroughSeq: ackDeliveredForActive(),
          })
        } else {
          ackDeliveredForActive()
          try { coordDb.parkWaiting(active.workId) } catch {}
        }
        queueMicrotask(() => { void kickScheduler() })
        return
      }

      // If this work is owned by a standalone background task (originKind === 'task' / 'fg-handoff' / 'api'),
      // bot-tasks.js handles full report persistence & task settlement on turn/end if not settled here.
      if (work.kind === 'task' && work.originKind === 'task') {
        return
      }

      const rawText = (turnEntry?.texts ?? []).join('\n\n').trim()
      const res = coordDb.settleWork({
        workId: active.workId,
        outcome: 'done',
        ...(active.forceSettle ? { force: true } : {
          claimToken: active.claimToken,
          expectedRevision: active.claimedRevision,
          expectedInboxSeq: active.claimedInboxSeq,
        }),
        ackThroughSeq: ackDeliveredForActive(),
        summary: rawText,
        prepareResult: prepareAnswer,
      })
      if (res.settled) emitWorkSettled({ outcome: 'done', ...res })
      queueMicrotask(() => { void kickScheduler() })
    }
  }

  // D1 + D4 pre-step hook (runs AFTER index.js inputBlocked check!).
  const offPreStep = typeof ctx.on === 'function'
    ? ctx.on('agent/pre-step', async ({ agent, step = 1, messages, signal }, next) => {
      const id = agent?.id ?? agent?.session?.id
      if (id !== undefined && inputBlocked?.(id)) {
        return { kind: 'reject' }
      }
      if (id !== undefined && step > 1 && fallbackYieldedSessions.has(id)) {
        return { kind: 'enter', messages: [] }
      }
      const decision = await next()
      if (decision?.kind === 'reject' || signal?.aborted || !Array.isArray(decision?.messages)) {
        return decision
      }
      if (step !== 1 || id === undefined) return decision
      const hasWakingDecision = decision.messages.some(isWakingMessage)
      const hasWakingRaw = !Array.isArray(messages) || messages.some(isWakingMessage)
      if (!hasWakingDecision || !hasWakingRaw) return decision

      if (!coordDb || coordDb.isClosed?.()) return decision

      const noteWorks = []
      const seenWorkIds = new Set()
      const addNoteWork = (w) => {
        if (w && !seenWorkIds.has(w.workId)) {
          seenWorkIds.add(w.workId)
          noteWorks.push(w)
        }
      }
      const state = getState?.()
      for (const b of Object.values(state?.bots ?? {})) {
        if (b?.sessionId === id) {
          addNoteWork(coordDb.getForegroundWork(b.id))
          break
        }
      }
      addNoteWork(coordDb.getWorkBySessionId(id))
      if (noteWorks.length === 0) return decision

      const unreadNotes = []
      for (const w of noteWorks) {
        for (const m of coordDb.listInbox(w.workId, { unreadOnly: true, includeNotes: true })) {
          if (m.kind === 'note') unreadNotes.push({ workId: w.workId, note: m })
        }
      }
      if (unreadNotes.length === 0) return decision

      const alreadyKeys = new Set(
        decision.messages.map(m => m?.source?.idempotencyKey ?? m?.source?.exchangeId).filter(Boolean),
      )
      const toPrepend = []
      const attachedEntries = []
      for (const { workId: noteWorkId, note } of unreadNotes) {
        const key = note.dshIdempotencyKey ?? note.dedupKey ?? `coord-note:${noteWorkId}:${note.seq}`
        if (alreadyKeys.has(key)) continue
        alreadyKeys.add(key)
        const text = note.payload?.renderedText ?? note.bodyPreview ?? ''
        if (text === '') continue
        toPrepend.push(createBotUserMessage({
          text,
          source: {
            kind: BOTS_SOURCE_KIND,
            form: 'relay',
            role: 'note',
            silent: true,
            idempotencyKey: key,
            coordWorkId: noteWorkId,
            coordNoteSeq: note.seq,
            ...(note.senderBotId ? { senderSessionId: note.senderBotId } : {}),
          },
        }))
        attachedEntries.push({ workId: noteWorkId, seq: note.seq })
      }
      if (toPrepend.length === 0) return decision
      pendingFallbackNoteAcks.set(id, { entries: attachedEntries })
      return {
        ...decision,
        messages: [...toPrepend, ...decision.messages],
      }
    })
    : () => {}

  const offSessionEvent = typeof ctx.on === 'function'
    ? ctx.on('session/event', (session, event) => {
      handleSessionEvent(session, event)
    })
    : () => {}

  // DSH emits session/event turn/end inside AgentLoop.turn() before kick() transitions
  // agent.status to 'idle', so microtask kicks from turn/end can still observe
  // liveAgent.status === 'running'. Re-kick once agent/status publishes 'idle'.
  const offAgentStatus = typeof ctx.on === 'function'
    ? ctx.on('agent/status', ({ agent, status } = {}) => {
      if (status !== 'idle' || isStopped()) return
      const sid = agent?.id ?? agent?.session?.id
      if (sid) {
        queueMicrotask(() => { void kickScheduler() })
      }
    })
    : () => {}

  function isCurrentDelivery(work, { allowTurnStart = false, allowRevisionAdvance = false } = {}) {
    if (isStopped()) return false
    const current = coordDb.getWork(work.workId)
    if (!current) return false
    // The same keyed input can acquire its first turn during send, timeout or
    // the one deferred evidence read. A different existing turn never matches.
    const rechecking = work.pauseReason === 'delivery_probe_timeout'
    const sameTurn = current.activeTurn === work.activeTurn
      || ((allowTurnStart || rechecking) && work.activeDeliveryKey && work.activeTurn == null && Number.isInteger(current.activeTurn))
    // A newer revision can remain unread behind the same native input.
    // Only do this for keyed activation/holds, never for stale result reads.
    const sameRevision = current.revision === work.revision
      || (allowRevisionAdvance && work.activeDeliveryKey && current.revision > work.revision)
    return current.status === work.status && current.pauseReason === work.pauseReason && current.sessionId === work.sessionId
      && current.activeDeliveryKey === work.activeDeliveryKey && sameTurn
      && current.claimToken === work.claimToken && sameRevision
      && current.deliveryAttempt === work.deliveryAttempt && current.lastDeliveredSeq === work.lastDeliveredSeq
  }

  function bindActiveDelivery(work, sessionId) {
    const claimRecord = {
      workId: work.workId,
      claimToken: work.claimToken,
      claimedRevision: work.claimedRevision ?? work.revision,
      claimedInboxSeq: work.claimedInboxSeq ?? work.lastDeliveredSeq ?? 0,
      deliveryKey: work.activeDeliveryKey,
      throughSeq: work.lastDeliveredSeq ?? work.claimedInboxSeq ?? 0,
      logicalAddress: work.logicalAddress,
    }
    activeClaims.set(sessionId, claimRecord)
    activeWorkClaims.set(work.workId, sessionId)
    return claimRecord
  }

  function holdParkedDelivery(work, sessionId, { retryMessageId, code, nativeQueue = false } = {}) {
    if (work.status !== 'running') return
    const held = coordDb.pauseWork(work.workId, {
      status: 'needs_verification',
      reason: nativeQueue ? 'native_claim_returned' : 'delegate_delivery_unknown',
      detail: {
        sessionId, deliveryKey: work.activeDeliveryKey, code,
        ...(retryMessageId ? { recheckPending: true, retryMessageId } : {}),
      },
    })
    applyDeliveryEffects(held)
    if (held.paused && retryMessageId) scheduleRecheck(held.work)
  }

  function holdUnconfirmedWake(work, sessionId, claim) {
    if (activeClaims.get(sessionId) !== claim) return false
    activeClaims.delete(sessionId)
    if (activeWorkClaims.get(work.workId) === sessionId) activeWorkClaims.delete(work.workId)
    if (!isCurrentDelivery(work, { allowTurnStart: true, allowRevisionAdvance: true })) return false
    holdParkedDelivery(work, sessionId, { nativeQueue: true })
    return true
  }

  function reclaimForAdoption(work, wakeQueuedInput = false) {
    if (work.status !== 'needs_verification') return work
    const resumed = coordDb.resumeWork(work.workId, {
      resumeChain: false, reclaimDeliveryKey: work.activeDeliveryKey, reclaimTurn: work.activeTurn, wakeQueuedInput,
    })
    return resumed.resumed ? resumed.work : undefined
  }

  function queueWakeWasIssued(work) {
    return Boolean(work?.activeDeliveryKey && work.apiMeta?.issuedQueueWakeKey === work.activeDeliveryKey)
  }

  function needsNativeQueueHold(work, proof) {
    if (!work?.activeDeliveryKey || proof.consumed) return false
    // DSH restores an interrupted, unopened claim on attachment. Cold
    // observation sees an aborted turn until the inbox is restored.
    if (proof.status === 'aborted' && proof.messageId &&
        (proof.turnEndKind === 'interrupted' || proof.cancelCause === 'interrupted')) return true
    return queueWakeWasIssued(work) && ['queued', 'aborted', 'not_found'].includes(proof.status)
  }

  function claimQueuedWake(work) {
    return coordDb.transaction(() => {
      const adopted = reclaimForAdoption(work, true)
      if (!adopted) return
      // The native inbox can still look queued after the Host exits mid-wake.
      // Keep one key per work and commit it before touching that inbox.
      coordDb.updateApiMeta(work.workId, { issuedQueueWakeKey: work.activeDeliveryKey })
      return adopted
    })
  }

  function activateParkedWithDeadline(work, sessionId, proof) {
    let attempt = work
    return withDeadline(
      signal => activateParkedDelivery(work, sessionId, proof, signal, resumed => { attempt = resumed }),
      () => holdTimedOut(attempt, sessionId, { allowRevisionAdvance: true }),
    )
  }

  async function activateParkedDelivery(work, sessionId, proof, signal, onWake) {
    const key = work.activeDeliveryKey
    const expectedId = proof.messageId
    const current = (allowRevisionAdvance = true) => !signal.aborted
      && isCurrentDelivery(work, { allowRevisionAdvance }) && !activeWorkClaims.has(work.workId)
    const available = () => !activeClaims.has(sessionId)
      && !inputBlocked?.(sessionId) && !isTaskFinishing?.(sessionId)
    if (!current()) return
    if (!available() || !key || !expectedId) {
      holdParkedDelivery(work, sessionId)
      return
    }

    let resolved
    try {
      const live = ctx.agents?.get?.(sessionId)
      resolved = live ? { agent: live } : await ctx.sessionController?.resolveAgent?.(sessionId)
    } catch (error) {
      resolved = { error }
    }
    if (!current()) return
    const { agent, error } = resolved ?? {}
    if (!available() || agent?.session?.header?.id !== sessionId || agent !== ctx.agents?.get?.(sessionId)) {
      // DSH resolution does not enqueue or wake. Only these resolution failures
      // justify one more attempt, and only after checking the original queue.
      const retryable = available() && ['gateway/internal', 'session/writer-held'].includes(error?.code)
        && work.apiMeta?.lastRecheckedDelivery !== key
      holdParkedDelivery(work, sessionId, { code: error?.code, retryMessageId: retryable ? expectedId : undefined })
      return
    }
    const matches = item => item?.id === expectedId && (item.source?.idempotencyKey === key || item.source?.rpcId === key)
    const parked = agent.inbox?.nextStep?.some(matches) || agent.inbox?.nextTurn?.some(matches)
    if (agent.status === 'running' && parked) {
      const adopted = reclaimForAdoption(work)
      if (adopted) bindActiveDelivery(adopted, sessionId)
      return
    }
    if (!parked || agent.status !== 'idle') {
      // The driver may have consumed the message during attachment. A stale
      // queue event alone cannot establish a live claim on an empty inbox.
      let receipt
      try {
        receipt = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: key }, { dshHome, signal })
      } catch (error) {
        if (current()) holdParkedDelivery(work, sessionId, { code: error?.code })
        return
      }
      if (!current()) return
      if (!available()) {
        holdParkedDelivery(work, sessionId)
        return
      }
      const running = receipt.status === 'running' && agent.status === 'running' && ctx.agents?.get?.(sessionId) === agent
      const terminal = receipt.consumed && ['completed', 'failed'].includes(receipt.status)
      if (!running && !terminal && !hasUncertainTools(work, receipt)) {
        holdParkedDelivery(work, sessionId)
        return
      }
      if (!running && !current(false)) {
        holdParkedDelivery(work, sessionId)
        return
      }
      const result = coordDb.transaction(() => {
        if (!reclaimForAdoption(work)) return
        return reconcileReceipt({ workId: work.workId, deliveryStatus: receipt, autoSettle: true, resumePending: true })
      })
      if (result?.action === 'adopt_live') bindActiveDelivery(result.work, sessionId)
      if (result) applyDeliveryEffects(result)
      if (result?.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      if (result && work.status === 'needs_verification') {
        queueMicrotask(() => { void kickScheduler() })
      }
      return
    }

    if (queueWakeWasIssued(coordDb.getWork(work.workId))
      || hasNativeActivity(sessionId, expectedId) || hasCanonicalWorkspaceConflict(work)) {
      holdParkedDelivery(work, sessionId, { nativeQueue: true })
      return
    }
    let adopted
    try {
      adopted = claimQueuedWake(work)
    } catch (error) {
      // The transaction rolled back before the native inbox was touched.
      // Hold this delivery without aborting recovery of unrelated sessions.
      warn('omnimux-bots: queued wake registration failed', error)
      if (current()) holdParkedDelivery(work, sessionId, { nativeQueue: true, code: error?.code })
      return
    }
    if (!adopted) return
    const claim = bindActiveDelivery(adopted, sessionId)
    onWake(adopted)
    // A failed wake may already have reached the native driver. Do not retry
    // it automatically or mistake a missing durability receipt for success.
    const woken = await wakeSingleQueuedInput(ctx, sessionId, key, expectedId).catch(() => false)
    if (!woken && !signal.aborted) holdUnconfirmedWake(adopted, sessionId, claim)
  }

  function hasUncertainTools(work, proof) {
    return work.kind === 'task' && work.originKind === 'bot' && proof.consumed
      && requiresToolVerification(proof, work.roomId == null)
  }

  async function resumeReturnedWork(work) {
    const { activeDeliveryKey: key, activeTurn, workId } = work
    const sessionId = work.pauseDetail?.sessionId ?? work.sessionId
    const unavailable = () => new BotError('unknown-delivery', 'The original queued delivery cannot be resumed safely.')
    if (!sessionId || (!key && !Number.isInteger(activeTurn)) || isStopped() || inputBlocked?.(sessionId)) throw unavailable()
    const agent = ctx.agents?.get?.(sessionId) ?? (await ctx.sessionController?.resolveAgent?.(sessionId))?.agent
    const proof = await queryDeliveryStatus(ctx, sessionId, key ? { idempotencyKey: key } : { turn: activeTurn }, { dshHome })
    if (!isCurrentDelivery(work) || !agent || agent !== ctx.agents?.get?.(sessionId) || agent.status !== 'idle' ||
        inputBlocked?.(sessionId) || hasLiveActivity(sessionId, workId, proof.status === 'queued' ? proof.messageId : undefined) ||
        hasCanonicalWorkspaceConflict(work)) throw unavailable()
    const completed = hasUncertainTools(work, proof) || (proof.consumed && !proof.interruptedTools?.length
      && ['completed', 'max-tokens', 'error', 'blocked'].includes(proof.turnEndKind))
    if ((!key || proof.status !== 'queued') && !completed) throw unavailable()
    if (completed) {
      const result = coordDb.transaction(() => {
        if (!coordDb.resumeWork(workId, { resumeChain: false, reclaimDeliveryKey: key, reclaimTurn: activeTurn }).resumed) throw unavailable()
        return reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
      })
      if (result.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      void kickScheduler()
      if (result.action === 'needs_verification') {
        return { resumed: false, resumedWorkIds: [], queuedWorkIds: [], work: result.work }
      }
      return { resumed: true, resumedWorkIds: [workId], queuedWorkIds: result.action === 'requeue' ? [workId] : [], work: result.work }
    }
    if (work.status !== 'needs_verification') throw unavailable()
    const adopted = claimQueuedWake(work)
    if (!adopted) throw unavailable()
    const claim = bindActiveDelivery(adopted, sessionId)
    const woken = await wakeSingleQueuedInput(ctx, sessionId, key, proof.messageId).catch(() => false)
    if (isStopped() || (!woken && holdUnconfirmedWake(adopted, sessionId, claim))) throw unavailable()
    return { resumed: true, resumedWorkIds: [workId], queuedWorkIds: [], work: coordDb.getWork(workId) }
  }

  function hasLiveActivity(sessionId, workId, expectedQueuedId) {
    if (activeWorkClaims.has(workId) || activeClaims.has(sessionId) || liveTurns.has(sessionId)) return true
    return hasNativeActivity(sessionId, expectedQueuedId)
  }

  function hasNativeActivity(sessionId, expectedQueuedId) {
    const agent = ctx.agents?.get?.(sessionId)
    const pending = item => !expectedQueuedId || item?.id !== expectedQueuedId
    if (agent?.status === 'running' || agent?.inbox?.nextStep?.some(pending) || agent?.inbox?.nextTurn?.some(pending)
      || waitsForApproval?.(sessionId) === true || runningJobsCount(sessionId) > 0) return true
    const subagents = ctx.get?.('subagents')
    if (!agent || !subagents?.capacityOf) return false
    try {
      return subagents.capacityOf(agent)?.running > 0
    } catch {
      return true
    }
  }

  // An idle driver may have persisted turn/end without notifying the scheduler.
  // Check only the original delivery and never wait for disk on the dispatch pump.
  function checkMissedEnd(work, retry = false) {
    const { workId, sessionId, activeDeliveryKey: key } = work
    if (!sessionId || !key || key.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)) return
    const pending = checkingReceipts.get(workId)
    if (pending) {
      if (pending.timer === undefined) {
        pending.requested = true
        return
      }
      clearTimeout(pending.timer)
      checkingReceipts.delete(workId)
    }
    const claim = activeClaims.get(sessionId)
    const turn = liveTurns.get(sessionId)
    const agent = ctx.agents?.get?.(sessionId)
    const session = agent?.session ?? ctx.sessions?.get?.(sessionId)
    if (claim && (claim.delivering || claim.workId !== workId || claim.deliveryKey !== key || claim.claimToken !== work.claimToken)) return
    if (turn && (!claim || turn.info?.coordWorkId !== workId || turn.turn !== work.activeTurn
      || (turn.info.idempotencyKey ?? turn.info.rpcId) !== key)) return
    const detachedReply = work.hasReply && !claim && !turn
    const canCheck = () => isCurrentDelivery(work) && !recoveringSessions.has(sessionId)
      && activeClaims.get(sessionId) === claim && liveTurns.get(sessionId) === turn
      && activeWorkClaims.get(workId) === (claim ? sessionId : undefined)
      && ctx.agents?.get?.(sessionId) === agent && (!agent || agent.status === 'idle')
      && (agent?.session ?? ctx.sessions?.get?.(sessionId)) === session
      && !isTaskFinishing?.(sessionId) && !hasNativeActivity(sessionId)
      && (detachedReply || (!inputBlocked?.(sessionId)
        && (resolveLogicalSession?.(work.logicalAddress) ?? sessionId) === sessionId))
    if (!canCheck()) return
    const check = { requested: false }
    let retryAfterTimeout = false
    checkingReceipts.set(workId, check)
    void probe(sessionId, () => withDeadline(async signal => {
      if (!canCheck()) return
      // An answer or result may need the original queue/hold policy. Share
      // the same per-session slot and deadline with missing-end probes.
      if (detachedReply) return recoverRunningWithNewInput(work, signal, canCheck)
      const proof = await queryDeliveryStatus(ctx, sessionId, { idempotencyKey: key }, { dshHome, signal })
      if (signal.aborted || !canCheck() || !proof.consumed || proof.idempotencyKey !== key
        || (Number.isInteger(work.activeTurn) && proof.turn !== work.activeTurn)) return
      // Required dependencies still block settlement. A verified tool interruption
      // must hold this delivery even when the turn yielded for an open question.
      if (!hasUncertainTools(work, proof)) {
        if (!['completed', 'failed'].includes(proof.status)) return
        if ((proof.yielded && !work.hasReply) || coordDb.hasBlockingWaits(workId)) {
          // A question registered before turn/end can now transition to waiting.
          // Reconciliation preserves open waits and dispatches an early answer once.
          if (proof.status !== 'completed' || !coordDb.listWaits({ workId, kind: 'ask', status: 'open', limit: 1 }).length) return
        }
      }
      const result = reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
      if (claim) {
        activeClaims.delete(sessionId)
        activeWorkClaims.delete(workId)
        pendingDeliveryMeta.delete(key)
      }
      if (turn) {
        liveTurns.delete(sessionId)
        pendingFallbackNoteAcks.delete(sessionId)
        strippedEmptyTurns.delete(sessionId)
        fallbackYieldedSessions.delete(sessionId)
      }
      applyDeliveryEffects(result)
      if (result.settled) emitWorkSettled({ outcome: result.work.status, ...result })
      return true
    }, () => {
      if (!canCheck()) return
      if (detachedReply) holdTimedOut(work, sessionId)
      else retryAfterTimeout = !retry
    })).catch(error => {
      warn('omnimux-bots: recovery of missing turn end failed', error)
    }).then(changed => {
      checkingReceipts.delete(workId)
      if (isStopped()) return
      if (changed) return kickScheduler()
      // The new idle driver can publish its only wakeup during the old read.
      // Coalesce concurrent requests into one fresh check with new ownership.
      const latest = coordDb.getWork(workId)
      if (latest?.status !== 'running') return
      if (check.requested || latest.revision !== work.revision || (!work.hasReply && coordDb.listRecoverableRunning({ workId })[0]?.hasReply)) {
        return kickScheduler({ workId })
      }
      if (retryAfterTimeout) {
        // The idle driver might never emit another event. Release the probe slot
        // now and give this exact delivery one more read after its writer drains.
        check.timer = setTimeout(() => {
          if (checkingReceipts.get(workId) !== check) return
          checkingReceipts.delete(workId)
          try {
            if (canCheck()) checkMissedEnd(work, true)
          } catch (error) {
            warn('omnimux-bots: retrying a missing turn end failed', error)
          }
        }, recoveryRetryMs)
        check.timer.unref?.()
        checkingReceipts.set(workId, check)
      }
    }).catch(error => warn('omnimux-bots: scheduling after receipt recovery failed', error))
  }

  async function recoverRunningWithNewInput(work, signal, canCheck) {
    if (isStopped()) return
    const sessionId = work.sessionId ?? resolveLogicalSession?.(work.logicalAddress)
    const routedSession = resolveLogicalSession?.(work.logicalAddress)
    const canRecover = () => !isStopped() && !isTaskFinishing?.(sessionId)
      && !hasLiveActivity(sessionId, work.workId)
      && (!routedSession || routedSession === sessionId || !hasLiveActivity(routedSession, work.workId))
    if (!sessionId || !canRecover()) return
    if (!work.activeDeliveryKey && !Number.isInteger(work.activeTurn)) {
      if (!inputBlocked?.(sessionId)) coordDb.recoverDetachedRunning(work)
      return
    }
    const followUpKey = work.activeDeliveryKey?.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)
    // Direct task follow-ups already have separate receipt recovery. Retain their original owner.
    if (followUpKey) return
    const query = work.activeDeliveryKey ? { idempotencyKey: work.activeDeliveryKey } : { turn: work.activeTurn }
    const isCurrent = () => !signal?.aborted && canRecover() && (canCheck ? canCheck() : isCurrentDelivery(work))
    let status
    try {
      status = await queryDeliveryStatus(ctx, sessionId, query, { dshHome, signal })
    } catch (error) {
      if (!isCurrent()) return
      applyDeliveryEffects(coordDb.pauseWork(work.workId, {
        status: 'needs_verification',
        reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
        detail: { sessionId, query, code: error?.code ?? null },
      }))
      return true
    }
    if (!isCurrent()) return
    if (needsNativeQueueHold(work, status)) {
      holdParkedDelivery(work, sessionId, { nativeQueue: true })
      return true
    }
    if ((status.status === 'queued' && !status.claimReturned) || status.status === 'running') return
    const interrupted = status.status === 'aborted' && ['interrupted', 'disposed'].includes(status.cancelCause)
    const hasProof = status.status !== 'not_found' && (status.status === 'aborted' ? interrupted : status.consumed === true)
    const verificationHold = inputBlocked?.(sessionId) || !hasProof
      ? { reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unverified', detail: { sessionId, query, status: status.status } }
      : undefined
    const reconciled = reconcileReceipt({
      workId: work.workId, deliveryStatus: status, autoSettle: true, resumePending: true, verificationHold,
    })
    applyDeliveryEffects(reconciled)
    if (reconciled.settled) emitWorkSettled({ outcome: reconciled.work?.status, ...reconciled })
    return reconciled.work?.status !== 'running'
  }

  // D2 Cold Crash Recovery on startup.
  async function adoptLiveWork({ reconcileTasks, recoverBinding } = {}) {
    if (isStopped()) return { skipped: true }

    // 1. Cancel orphan `approval` waits from before host restart.
    try {
      const liveApprovalIds = new Set(
        (approvalsView?.() ?? [])
          .filter(item => item?.answerable !== false && typeof item?.id === 'string')
          .map(item => item.id),
      )
      const openApprovalWaits = coordDb.listWaits({ kind: 'approval', status: 'open', limit: 500 })
      if (openApprovalWaits.length > 0) {
        coordDb.transaction(() => {
          for (const wait of openApprovalWaits) {
            const apprId = typeof wait.meta?.approvalId === 'string'
              ? wait.meta.approvalId
              : (typeof wait.targetId === 'string' && wait.targetId.startsWith('approval:')
                  ? wait.targetId.slice('approval:'.length)
                  : undefined)
            if (apprId !== undefined && liveApprovalIds.has(apprId)) continue
            coordDb.resolveWait({
              waitId: wait.waitId,
              status: 'cancelled',
              resolution: { reason: 'host_restarted' },
              wake: false,
            })
            const openReq = coordDb.listWaits({ workId: wait.workId, status: 'open', limit: 20 })
              .filter(item => item.required)
            if (openReq.length === 0) {
              const work = coordDb.getWork(wait.workId)
              if (work && (work.status === 'waiting' || work.status === 'idle')) {
                const unreadWaking = coordDb.listInbox(wait.workId, { unreadOnly: true, includeNotes: false, limit: 1 })
                if (unreadWaking.length > 0) {
                  coordDb.requeueInterruptedWork(wait.workId, { reason: 'orphan_approval_cleared' })
                }
              }
            }
          }
        })
      }
    } catch (error) {
      warn('omnimux-bots: cleaning orphan approval waits failed', error)
    }

    // 2. Ensure every Bot has its permanent foreground work bound to its latest session.
    const state = getState?.()
    for (const [id, bot] of Object.entries(state?.bots ?? {})) {
      if (!bot || typeof bot !== 'object') continue
      const botId = typeof bot.id === 'string' && bot.id !== '' ? bot.id : id
      const fgSession = chatOf?.(botId) ?? bot.sessionId ?? botId
      const { work } = coordDb.ensureForegroundWork({
        botId,
        workId: `fg:${botId}`,
        logicalAddress: foregroundAddress(botId),
        sessionId: fgSession,
        workspaceDir: canonicalDir(bot.workDir ?? teamDirOf?.()),
        privacyScoped: bot.private === true,
      })
      if (fgSession && work.sessionId !== fgSession && !work.activeDeliveryKey && !Number.isInteger(work.activeTurn)) {
        coordDb.rebindSession(work.workId, fgSession)
      }
    }

    // 3. Repair stale barriers before reconciling interrupted owners with their cold logs.
    coordDb.reconcileOrphanWaits()
    const liveTaskSessions = new Set()
    for (const agent of ctx.agents?.list?.() ?? []) {
      if (agent?.status === 'running' && agent.id) liveTaskSessions.add(agent.id)
    }

    const bindings = coordDb.listWorks({ kind: 'task', activeOnly: true, limit: -1 })
      .filter(work => work.meta?.pendingSessionBind)
    const bySession = new Map()
    for (const work of [...bindings, ...coordDb.listInterruptedWorks()]) {
      if (work.kind === 'room_work' && work.originKind === 'group') continue
      const followUpKey = work.activeDeliveryKey?.startsWith(TASK_FOLLOW_UP_DELIVERY_PREFIX)
        ? work.activeDeliveryKey.slice(TASK_FOLLOW_UP_DELIVERY_PREFIX.length) : undefined
      const originalSession = followUpKey === undefined ? undefined : getState?.()?.operations?.[followUpKey]?.sessionId
      const sessionId = work.meta?.pendingSessionId ?? originalSession ?? work.sessionId ?? resolveLogicalSession?.(work.logicalAddress)
      const group = sessionId ?? work.workId
      if (!bySession.has(group)) bySession.set(group, [])
      bySession.get(group).push({ work, sessionId, followUpKey })
      if (sessionId) recoveringSessions.add(sessionId)
    }

    // Idle events and newly released write locks use the same two activation slots.
    const scheduled = new Map()
    const notifiedGroups = new Set()
    startupDispatch = () => {
      if (isStopped()) return Promise.resolve()
      for (const { workId } of coordDb.peekReady({ limit: -1 })) {
        if (scheduled.has(workId) || notifiedGroups.has(workId)) continue
        const running = activate(workId, () => dispatchStartupReady(workId, notifiedGroups))
          .finally(() => scheduled.delete(workId))
        scheduled.set(workId, running)
      }
      return Promise.all(scheduled.values())
    }
    try {
      const reads = Array.from(bySession, async ([key, items]) => {
        for (const item of items) {
          const { work, sessionId } = item
          const parked = await probe(key, async () => {
            const allowRevisionAdvance = !work.meta?.pendingSessionBind && (work.status === 'running' || Boolean(retryMessageId(work)))
            if (!isCurrentDelivery(work, { allowRevisionAdvance }) || activeWorkClaims.has(work.workId)) return
            if (requiresDeliveryProof(work.pauseReason)) {
              scheduleRecheck(work)
              return
            }
            if (work.meta?.pendingSessionBind) {
              if (!recoverBinding) return
              await withDeadline(signal => recoverBinding(work, { signal }), () => {
                if (isCurrentDelivery(work) && coordDb.getWork(work.workId).meta?.pendingSessionBind) {
                  applyDeliveryEffects(coordDb.pauseWork(work.workId, { status: 'needs_verification', reason: 'session_bind_unknown' }))
                }
              })
              return
            }
            return withDeadline(
              signal => reconcileInterrupted(item, signal),
              () => holdTimedOut(work, sessionId, { allowRevisionAdvance }),
            )
          })
          if (parked) {
            // Keep this session fenced while its original input waits for a driver slot.
            // The read slot is free and the wake has its own deadline once admitted.
            await activate(key, () => activateParkedWithDeadline(parked.work, sessionId, parked.deliveryStatus))
          }
        }
        recoveringSessions.delete(items[0].sessionId)
        // Do not occupy a probe slot while waiting on an unrelated driver.
        void startupDispatch?.().catch(error => warn('omnimux-bots: early activation failed', error))
      })
      await Promise.all([...reads, startupDispatch()])
      await Promise.all(scheduled.values())
      if (isStopped()) return { skipped: true }
      // Include newly admitted tasks before the retirement pass inspects idle drivers.
      for (const sessionId of activeClaims.keys()) liveTaskSessions.add(sessionId)
      await reconcileTasks?.(liveTaskSessions)
      if (isStopped()) return { skipped: true }
      await startupDispatch()
      return { skipped: false }
    } finally {
      startupDispatch = undefined
      recoveringSessions.clear()
    }
  }

  // A host implementation can ignore cancellation. Bound the caller's wait as
  // well, then fence each late write against both the signal and the delivery.
  async function withDeadline(run, onTimeout) {
    const controller = new AbortController()
    const { signal } = controller
    recoveryControllers.add(controller)
    const expired = new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    const timer = setTimeout(() => controller.abort(), recoveryTimeoutMs)
    try {
      const result = await Promise.race([run(signal), expired])
      if (!signal.aborted) return result
      if (!isStopped()) onTimeout?.()
    } finally {
      clearTimeout(timer)
      recoveryControllers.delete(controller)
    }
  }

  async function dispatchStartupReady(workId, notifiedGroups) {
    if (isStopped()) return
    const work = coordDb.getWork(workId)
    if (work?.kind === 'room_work' && work.originKind === 'group') {
      notifiedGroups.add(workId)
      if (work.status === 'queued') onGroupWorkReady?.(work)
      return
    }
    const claim = coordDb.claimReady({
      workId, respectWorkspaceLock: true, recoveringSessions, excludeSessionIds: collectBusySessions(),
    })
    if (claim) return dispatchWithDeadline(claim)
  }

  function dispatchWithDeadline(claim) {
    if (!isCurrentDelivery(claim.work)) return 'stopped'
    let attempt
    return withDeadline(
      signal => dispatchClaimedWork(claim, { signal, onAttempt: work => { attempt = work } }),
      () => { if (attempt) holdTimedOut(attempt, attempt.sessionId) },
    )
  }

  function holdTimedOut(work, sessionId, { allowRevisionAdvance = false } = {}) {
    const claim = activeClaims.get(sessionId)
    const ownsAttempt = claim?.workId === work.workId && claim.deliveryKey === work.activeDeliveryKey
    // Starting the first native turn does not complete the outstanding flush.
    if (work.status !== 'running' || !isCurrentDelivery(work, { allowTurnStart: ownsAttempt, allowRevisionAdvance })) return
    if (ownsAttempt) {
      activeClaims.delete(sessionId)
      activeWorkClaims.delete(work.workId)
      pendingDeliveryMeta.delete(claim.deliveryKey)
    }
    const identity = work.activeDeliveryKey ?? work.activeTurn
    const held = coordDb.pauseWork(work.workId, {
      status: 'needs_verification', reason: 'delivery_probe_timeout',
      detail: { sessionId, recheckPending: identity != null && work.apiMeta?.lastRecheckedDelivery !== identity },
    })
    applyDeliveryEffects(held)
    scheduleRecheck(held.work)
  }

  function retryMessageId(work) {
    const id = work.pauseDetail?.retryMessageId
    return work.pauseReason === 'delegate_delivery_unknown' && typeof id === 'string' && id !== '' ? id : undefined
  }

  function scheduleRecheck(work) {
    if (!work.pauseDetail?.recheckPending || recoveryRetries.has(work.workId)) return
    if (work.pauseReason !== 'delivery_probe_timeout' && !retryMessageId(work)) return
    const sessionId = work.pauseDetail.sessionId
    const timer = setTimeout(() => {
      void probe(sessionId, () => {
        if (isCurrentDelivery(work, { allowRevisionAdvance: Boolean(retryMessageId(work)) })) {
          return withDeadline(signal => recheckOriginal(work, signal))
        }
      }).then(proof => {
        if (proof) return activate(sessionId, () => activateParkedWithDeadline(work, sessionId, proof))
      }).catch(error => warn('omnimux-bots: original delivery remains unverified', error))
        .finally(() => recoveryRetries.delete(work.workId))
    }, recoveryRetryMs)
    timer.unref?.()
    recoveryRetries.set(work.workId, timer)
  }

  async function recheckOriginal(work, signal) {
    const { workId, activeDeliveryKey: key, activeTurn, pauseDetail } = work
    const { sessionId } = pauseDetail
    // Consume the single retry before I/O. Reopening the Host cannot rearm it.
    coordDb.transaction(() => {
      coordDb.updateApiMeta(workId, { lastRecheckedDelivery: key ?? activeTurn })
      coordDb.pauseWork(workId, {
        status: 'needs_verification', reason: work.pauseReason, detail: { ...pauseDetail, recheckPending: false },
      })
    })
    const proof = await queryDeliveryStatus(ctx, sessionId, key ? { idempotencyKey: key } : { turn: activeTurn }, { dshHome, signal })
    // Timeouts and possibly accepted wakes only get a read. An explicit
    // pre-wake activation failure may retry the exact original queue item.
    const expectedId = retryMessageId(work)
    const allowRevisionAdvance = Boolean(expectedId && proof.status === 'queued')
    if (signal.aborted || !isCurrentDelivery(work, { allowRevisionAdvance }) || inputBlocked?.(sessionId) || activeClaims.has(sessionId)) return
    if (expectedId && key && proof.idempotencyKey === key && !queueWakeWasIssued(coordDb.getWork(workId))
      && proof.status === 'queued' && !proof.claimReturned && proof.messageId === expectedId) return proof
    const done = proof.consumed && ['completed', 'failed'].includes(proof.status) && !proof.interruptedTools?.length
    if (!done && proof.status !== 'running' && !hasUncertainTools(work, proof)) return
    const result = coordDb.transaction(() => {
      if (!coordDb.resumeWork(workId, { resumeChain: false, reclaimDeliveryKey: key, reclaimTurn: activeTurn }).resumed) return
      return reconcileReceipt({ workId, deliveryStatus: proof, autoSettle: true, resumePending: true })
    })
    if (result?.action === 'adopt_live') bindActiveDelivery(result.work, sessionId)
    if (result?.settled) emitWorkSettled({ outcome: result.work.status, ...result })
    if (result) await kickScheduler()
  }

  async function reconcileInterrupted({ work, sessionId, followUpKey }, signal) {
    const canReconcile = (allowRevisionAdvance = false) => !signal.aborted
      && isCurrentDelivery(work, { allowRevisionAdvance }) && !activeWorkClaims.has(work.workId)
    if (!sessionId) {
      if (work.kind !== 'foreground') {
        const settled = coordDb.settleWork({
          workId: work.workId, outcome: 'failed', force: true,
          error: { code: 'coordination/session_missing', message: `Session for ${work.logicalAddress} is gone after restart` },
        })
        if (settled.settled) emitWorkSettled({ outcome: 'failed', ...settled })
      }
      return
    }
    const query = work.activeDeliveryKey
      ? { idempotencyKey: work.activeDeliveryKey }
      : (Number.isInteger(work.activeTurn) ? { turn: work.activeTurn } : undefined)
    if (!query) {
      if (hasLiveActivity(sessionId, work.workId)) return
      if (work.kind === 'task' && coordDb.listInbox(work.workId, { unreadOnly: true, includeNotes: false, limit: 1 }).length === 0) return
      coordDb.requeueInterruptedWork(work.workId, { reason: 'restart_no_delivery_key' })
      return
    }
    let deliveryStatus
    try {
      deliveryStatus = await queryDeliveryStatus(ctx, sessionId, query, { dshHome, signal })
    } catch (error) {
      if (canReconcile(true)) applyDeliveryEffects(coordDb.pauseWork(work.workId, {
        status: 'needs_verification', reason: work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unreadable',
        detail: { sessionId, query, code: error?.code ?? null, message: String(error?.message ?? error) },
      }))
      return
    }
    const unconfirmedWake = needsNativeQueueHold(coordDb.getWork(work.workId), deliveryStatus)
    const allowRevisionAdvance = deliveryStatus.status === 'queued' || unconfirmedWake
    if (!canReconcile(allowRevisionAdvance)) return
    const blocked = inputBlocked?.(sessionId) === true
    const followUpUnknown = followUpKey !== undefined
      && (deliveryStatus.status === 'not_found' || deliveryStatus.status === 'aborted'
        || (blocked && ['running', 'queued'].includes(deliveryStatus.status)))
    const receiptMissing = deliveryStatus.status === 'not_found'
      && (blocked || work.originKind === 'bot' || (await readSessionEvidence(ctx, sessionId, signal)).status !== 'ok')
    if (!canReconcile(allowRevisionAdvance)) return
    const reason = unconfirmedWake ? 'native_claim_returned' : followUpUnknown ? 'follow_up_delivery_unknown'
      : work.originKind === 'bot' ? 'delegate_delivery_unknown' : 'delivery_status_unverified'
    const verificationHold = unconfirmedWake || followUpUnknown || receiptMissing || (blocked && ['queued', 'running', 'aborted'].includes(deliveryStatus.status))
      ? { reason, detail: { sessionId, query } }
      : undefined
    const reconciled = reconcileReceipt({
      workId: work.workId, deliveryStatus, autoSettle: true, resumePending: true, verificationHold,
    })
    if (reconciled.action === 'adopt_live') {
      if (deliveryStatus.status === 'queued') return { work: reconciled.work, deliveryStatus }
      if (activeClaims.has(sessionId)) holdParkedDelivery(reconciled.work, sessionId)
      else bindActiveDelivery(reconciled.work, sessionId)
    } else if (reconciled.settled) {
      emitWorkSettled({ outcome: reconciled.work.status, ...reconciled })
    }
  }

  async function abortWorkExecution(workOrId, { reason = 'Stopped', by, cascadeChildren = false } = {}) {
    const workId = typeof workOrId === 'string' ? workOrId : (workOrId?.workId ?? workOrId?.id)
    let sessionId = typeof workOrId === 'object' ? (workOrId?.sessionId ?? workOrId?.toSession) : undefined
    let settledResult

    if (workId && !isStopped()) {
      const existing = coordDb.getWork(workId)
      if (existing) {
        if (existing.meta?.pendingSessionBind) sessionId = undefined
        else sessionId ??= resolveLogicalSession?.(existing.logicalAddress) ?? existing.sessionId
        settledResult = coordDb.stopWork(workId, { reason, by, cascadeChildren })
        if (settledResult.settled) {
          emitWorkSettled({ outcome: 'stopped', ...settledResult })
        }
        for (const childId of settledResult.stoppedChildren ?? []) {
          const childWork = coordDb.getWork(childId)
          emitWorkSettled({
            outcome: 'stopped', workId: childId, status: childWork?.status ?? 'stopped', work: childWork,
          })
        }
      }
    }

    const mappedSession = workId ? activeWorkClaims.get(workId) : undefined
    sessionId ??= mappedSession
    if (mappedSession) {
      activeWorkClaims.delete(workId)
      if (activeClaims.get(mappedSession)?.workId === workId) activeClaims.delete(mappedSession)
    }

    if (typeof sessionId === 'string' && sessionId !== '') {
      strippedEmptyTurns.delete(sessionId)
      const jobsSvc = ctx.get?.('jobs')
      if (typeof jobsSvc?.list === 'function' && typeof jobsSvc?.kill === 'function') {
        for (const job of jobsSvc.list(sessionId) ?? []) {
          try { jobsSvc.kill(job.id, sessionId, reason) } catch {}
        }
      }
      const agent = ctx.agents?.get?.(sessionId)
        ?? (typeof ctx.sessionController?.resolveAgent === 'function'
          ? (await ctx.sessionController.resolveAgent(sessionId).catch(() => undefined))?.agent
          : undefined)
      if (agent) {
        if (agent.status === 'running') {
          try { agent.cancel?.({ kind: 'hook', reason: 'omnimux-bots/stopped' }, { keepInbox: false }) } catch {}
        }
        for (const msg of [...(agent.inbox?.nextStep ?? []), ...(agent.inbox?.nextTurn ?? [])]) {
          if (workId && (msg?.source?.coordWorkId === workId || msg?.source?.exchangeId === workId)) {
            agent.inbox?.remove?.(msg.id)
          }
        }
      }
    }

    for (const childId of settledResult?.stoppedChildren ?? []) {
      await abortWorkExecution(childId, { reason, by, cascadeChildren: false }).catch(() => {})
    }

    queueMicrotask(() => { void kickScheduler() })
    return { stopped: Boolean(settledResult?.settled || sessionId), work: settledResult?.work }
  }

  async function sweepSilentWorks(now = Date.now()) {
    if (
      isStopped()
      || !Number.isFinite(silentCheckMs)
      || silentCheckMs <= 0
      || typeof onSilentWorkStalled !== 'function'
    ) {
      return []
    }
    const notified = []
    const runningWorks = coordDb.listWorks({ status: 'running', limit: 200 })
    for (const work of runningWorks) {
      if (isStopped()) break
      if (!work || (work.kind !== 'task' && work.originKind !== 'bot')) continue
      if (typeof work.sessionId !== 'string' || work.sessionId === '') continue
      if (waitsForApproval?.(work.sessionId) === true) continue
      const openWaits = coordDb.listWaits({ workId: work.workId, status: 'open', limit: 20 })
      if (openWaits.some(w => w.required !== false)) continue
      const activeJobs = typeof runningJobsOfSession === 'function'
        ? (runningJobsOfSession(work.sessionId) ?? 0)
        : runningJobsCount(work.sessionId)
      if (activeJobs > 0) continue

      const turnLastAt = liveTurns.get(work.sessionId)?.lastActivityAt ?? 0
      const localCli = typeof hasActiveLocalCliActivity === 'function'
        ? hasActiveLocalCliActivity(work.sessionId)
        : undefined
      const lastActivityAt = Math.max(
        Number(work.updatedAt ?? 0) || 0,
        turnLastAt,
        Number(localCli?.lastActivityAt ?? 0) || 0,
      )
      const silentMs = now - lastActivityAt
      if (silentMs < silentCheckMs) continue

      const rawStallKey = `${work.workId}:r${work.revision ?? 0}:${work.activeDeliveryKey ?? work.updatedAt ?? 0}`
      const stallKey = rawStallKey.length <= 200
        ? rawStallKey
        : `stall_${createHash('sha256').update(rawStallKey).digest('hex').slice(0, 32)}`
      if (getStallNotified?.()?.[stallKey] !== undefined || stallAlertInFlight.has(stallKey)) continue

      stallAlertInFlight.add(stallKey)
      try {
        if (typeof markStallNotified === 'function') {
          await markStallNotified(stallKey, now)
        }
        await onSilentWorkStalled({ work, silentMs, stallKey })
        notified.push({ workId: work.workId, stallKey, silentMs })
      } catch (err) {
        warn('omnimux-bots: silent work check-in failed', err)
      } finally {
        stallAlertInFlight.delete(stallKey)
      }
    }
    return notified
  }

  if (!isStopped() && typeof onSilentWorkStalled === 'function' && Number.isFinite(silentSweepMs) && silentSweepMs > 0) {
    silentSweepTimer = setInterval(() => {
      void sweepSilentWorks().catch(err => warn('omnimux-bots: silent work sweep failed', err))
    }, silentSweepMs)
    silentSweepTimer.unref?.()
  }

  function close() {
    if (disposed) return
    disposed = true
    if (silentSweepTimer !== undefined) {
      clearInterval(silentSweepTimer)
      silentSweepTimer = undefined
    }
    stallAlertInFlight.clear()
    for (const controller of recoveryControllers) controller.abort()
    for (const timer of recoveryRetries.values()) clearTimeout(timer)
    recoveryRetries.clear()
    offPreStep()
    offSessionEvent()
    offAgentStatus()
    activeClaims.clear()
    activeWorkClaims.clear()
    liveTurns.clear()
    fallbackYieldedSessions.clear()
    strippedEmptyTurns.clear()
    pendingFallbackNoteAcks.clear()
    pendingDeliveryMeta.clear()
    pendingBotIds.clear()
    pendingWorkIds.clear()
    pendingPumpAll = false
    dispatchListeners.clear()
    workSettledListeners.clear()
    workHeldListeners.clear()
    for (const check of checkingReceipts.values()) clearTimeout(check.timer)
    checkingReceipts.clear()
    try { coordDb?.close?.() } catch {}
    if (!readOnly) enforceSecureDbPermissions(dbPath)
    lock.release()
  }

  return {
    coordDb,
    dbPath,
    lockPath,
    isReadOnly,
    isWorkActive: workId => activeWorkClaims.has(workId) || [...liveTurns.values()].some(turn => turn.info?.coordWorkId === workId),
    isLiveTurn: sessionId => liveTurns.has(sessionId),
    liveTurnInfo: sessionId => liveTurns.get(sessionId)?.info,
    liveTurnEntry: sessionId => liveTurns.get(sessionId),
    noteTurnInfo(sessionId, info) {
      const entry = liveTurns.get(sessionId)
      if (entry) entry.info = info
    },
    activeClaims,
    kickScheduler,
    yieldToolTurn,
    markStrippedEmptyTurn,
    dispatchNote,
    recordDirectDeliveryAttempt,
    handleSessionEvent,
    adoptLiveWork,
    resumeReturnedWork,
    abortWorkExecution,
    sweepSilentWorks,
    addWorkSettledListener,
    addWorkHeldListener(listener) {
      workHeldListeners.add(listener)
      return () => workHeldListeners.delete(listener)
    },
    notifyWorkHeld: applyDeliveryEffects,
    notifyWorkSettled: emitWorkSettled,
    close,
  }
}
