import { randomUUID } from 'node:crypto'
import { serviceOf, sliceSafe } from './delivery.js'
import { BotError } from './state.js'

const OUTCOMES = Object.freeze({
  allow: 'allowed-once',
  'allowed-once': 'allowed-once',
  reject: 'rejected',
  rejected: 'rejected',
})
const TERMINAL_WORK_STATUSES = new Set(['done', 'failed', 'stopped'])
const own = (table, key) => (table != null && typeof table === 'object' && Object.hasOwn(table, key) ? table[key] : undefined)

function cleanDisplayReason(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out = {}
  for (const [lang, text] of Object.entries(raw)) {
    if (typeof lang === 'string' && lang.length <= 16 && typeof text === 'string' && text.trim() !== '') {
      out[lang] = sliceSafe(text, 500)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function cleanRejectionReason(raw) {
  if (typeof raw !== 'string') return undefined
  const cleaned = raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim()
  return cleaned !== '' ? sliceSafe(cleaned, 500) : undefined
}

const sessionOf = agent => agent?.session?.id ?? agent?.id

export function createApprovalsService(ctx, {
  ownerOf,
  getState,
  getCoordDb,
  getReadOnly,
  isHiddenSession,
  onApprovalEvent,
  onApprovalRejected,
  onStateChanged,
  warn = () => {},
} = {}) {
  const pending = new Map()

  const isSwitching = (sessionId) => {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (ownerOf?.(sessionId)?.switching === true) return true
    return own(getState?.()?.switching, sessionId) !== undefined
  }

  const writableCoordDb = () => {
    const db = getCoordDb?.()
    return db && !db.isClosed?.() && db.readonly !== true && getReadOnly?.() !== true ? db : null
  }
  const readableCoordDb = () => {
    const db = getCoordDb?.()
    return db && !db.isClosed?.() ? db : null
  }

  function resolveOwner(agent) {
    const sessionId = sessionOf(agent)
    if (!sessionId) return undefined
    let ownerSessionId = sessionId
    let owner = ownerOf?.(sessionId)
    if (!owner && agent?.session?.header?.origin === 'subagent') {
      const agentsSvc = serviceOf(ctx, 'agents')
      const seen = new Set([sessionId])
      let parentId = agent.session.header.parentSession
      while (typeof parentId === 'string' && parentId !== '' && !seen.has(parentId) && seen.size < 16) {
        seen.add(parentId)
        const parentOwner = ownerOf?.(parentId)
        if (parentOwner) {
          owner = parentOwner
          ownerSessionId = parentId
          break
        }
        const parentAgent = agentsSvc?.get?.(parentId)
        if (parentAgent?.session?.header?.origin !== 'subagent') break
        parentId = parentAgent.session.header.parentSession
      }
    }
    if (!owner || owner.blocked || owner.archived || owner.switching || isSwitching(sessionId) || isSwitching(ownerSessionId) || !owner.bot) {
      return undefined
    }
    const hidden = typeof isHiddenSession === 'function'
      ? isHiddenSession(ownerSessionId, owner)
      : Boolean((owner.task && !owner.foreground) || owner.groupMember)
    if (!hidden) return undefined
    return {
      sessionId,
      ownerSessionId,
      botId: owner.bot.id,
      ...(owner.task ? { taskId: owner.task.id, taskTitle: owner.task.title } : {}),
      ...(owner.room ? { roomId: owner.room.id } : (owner.task?.roomId ? { roomId: owner.task.roomId } : {})),
    }
  }

  function isActiveOwner(owner) {
    if (!owner || owner.blocked || owner.archived || owner.switching || !owner.botId) return false
    const sid = owner.ownerSessionId ?? owner.sessionId
    if (typeof sid !== 'string' || sid === '' || isSwitching(owner.sessionId) || isSwitching(sid)) return false
    if (typeof ownerOf !== 'function') return true
    const current = ownerOf(sid)
    if (!current || current.blocked || current.archived || current.switching || current.bot?.id !== owner.botId) {
      return false
    }
    const curRoomId = current.room?.id ?? current.task?.roomId
    if (curRoomId !== owner.roomId) return false
    if (current.task?.id !== owner.taskId) return false
    return true
  }

  function canNotifyRejection(sessionId, botId, taskId, roomId, { requireOwner = true } = {}) {
    if (typeof sessionId !== 'string' || sessionId === '') return false
    if (isSwitching(sessionId)) return false
    if (typeof ownerOf !== 'function') return true
    const current = ownerOf(sessionId)
    if (!current) return !requireOwner
    if (current.blocked || current.archived || current.switching) return false
    if (botId !== undefined && current.bot?.id !== botId) return false
    if (taskId !== undefined && current.task?.id !== taskId) return false
    if (roomId !== undefined && (current.room?.id ?? current.task?.roomId) !== roomId) return false
    return true
  }

  function toView(entry) {
    const { resolve: _r, cancel: _c, coordWait: _cw, isAborted: _a, ownerSessionId: _os, archived: _ar, ...rest } = entry
    return {
      ...rest,
      answerable: typeof entry.resolve === 'function',
    }
  }

  function coordWorkOf(owner) {
    if (!isActiveOwner(owner)) return undefined
    const db = writableCoordDb()
    if (!db) return undefined
    try {
      if (owner.taskId !== undefined) {
        const byTask = db.getWork(`task:${owner.taskId}`) ?? db.getWork(owner.taskId)
        if (byTask && !TERMINAL_WORK_STATUSES.has(byTask.status) && byTask.botId === owner.botId) return byTask
      }
      for (const sid of new Set([owner.sessionId, owner.ownerSessionId].filter(Boolean))) {
        const bySid = db.getWorkBySessionId(sid)
        if (bySid && !TERMINAL_WORK_STATUSES.has(bySid.status) && bySid.botId === owner.botId
          && (owner.roomId === undefined || bySid.roomId === owner.roomId)) {
          return bySid
        }
      }
      if (owner.roomId !== undefined && owner.botId !== undefined) {
        const byAddr = db.getWorkByLogicalAddress(`room:${owner.roomId}:${owner.botId}`)
        if (byAddr && !TERMINAL_WORK_STATUSES.has(byAddr.status) && byAddr.botId === owner.botId) return byAddr
      }
    } catch {}
    return undefined
  }

  function openCoordWait(entry, owner) {
    const db = writableCoordDb()
    if (!db) return undefined
    const work = coordWorkOf(owner)
    if (!work) return undefined
    const waitId = `wt_appr_${entry.id}`
    try {
      db.addWait({
        waitId,
        workId: work.workId,
        kind: 'approval',
        targetId: `approval:${entry.id}`,
        required: true,
        meta: {
          approvalId: entry.id,
          tool: entry.toolName,
          reason: entry.reason,
          sessionId: entry.sessionId,
          ...(entry.ownerSessionId !== undefined ? { ownerSessionId: entry.ownerSessionId } : {}),
          botId: entry.botId,
          ...(entry.taskId !== undefined ? { taskId: entry.taskId, ...(entry.taskTitle ? { taskTitle: entry.taskTitle } : {}) } : {}),
          ...(entry.roomId !== undefined ? { roomId: entry.roomId } : {}),
          at: entry.at,
        },
      })
      return { waitId, workId: work.workId }
    } catch (error) {
      warn('omnimux-bots: failed to record approval wait', error)
      return undefined
    }
  }

  function settleCoordWait(coordWait, entry, outcome, rejectionReason) {
    const db = writableCoordDb()
    if (!db || !coordWait) return
    try {
      db.transaction(() => {
        const base = `[Approval ${outcome}] ${entry.toolName || 'tool'}${entry.reason ? `: ${entry.reason}` : ''}`
        const summary = rejectionReason ? sliceSafe(`${base} (User reason: ${rejectionReason})`, 600) : base
        const res = db.resolveWait({
          waitId: coordWait.waitId,
          status: outcome === 'cancelled' ? 'cancelled' : 'resolved',
          resolution: {
            approvalId: entry.id,
            outcome,
            ...(rejectionReason ? { rejectionReason } : {}),
          },
          inboxMessage: outcome === 'cancelled'
            ? undefined
            : {
                kind: 'answer',
                senderAddress: 'user',
                dedupKey: `approval:${entry.id}`,
                bodyPreview: summary,
                payload: {
                  approvalId: entry.id,
                  tool: entry.toolName,
                  outcome,
                  role: 'approval',
                  text: summary,
                  ...(rejectionReason ? { rejectionReason } : {}),
                },
              },
          wake: false,
        })
        if (res?.message?.seq !== undefined) {
          db.ackInboxSeq(coordWait.workId, res.message.seq)
        }
      })
    } catch (error) {
      warn('omnimux-bots: failed to settle approval wait', error)
    }
  }

  // IMPORTANT: Mount this BEFORE extraFolders so extraFolders ({ prepend: true })
  // prepends ahead of this hook and auto-approves covered extraDirs escalations first!
  const offApprovalRequest = typeof ctx.on === 'function'
    ? ctx.on('approval/request', (request, next) => {
      const owner = resolveOwner(request?.agent)
      if (!owner) return next()
      if (request?.signal?.aborted) return 'cancelled'

      const id = randomUUID()
      const displayReason = cleanDisplayReason(request.displayReason)
      const entry = {
        id,
        sessionId: owner.sessionId,
        ownerSessionId: owner.ownerSessionId,
        botId: owner.botId,
        ...(owner.taskId !== undefined ? { taskId: owner.taskId, ...(owner.taskTitle ? { taskTitle: owner.taskTitle } : {}) } : {}),
        ...(owner.roomId !== undefined ? { roomId: owner.roomId } : {}),
        toolName: String(request.toolName ?? ''),
        reason: sliceSafe(String(request.reason ?? ''), 500),
        summary: sliceSafe(String(request.reason ?? request.toolName ?? ''), 200),
        ...(displayReason ? { displayReason } : {}),
        at: Date.now(),
        createdAt: Date.now(),
      }
      entry.coordWait = openCoordWait(entry, owner)
      entry.isAborted = () => request?.signal?.aborted === true

      return new Promise((resolve) => {
        const settle = (outcome, { rejectionReason } = {}) => {
          if (!pending.has(id)) return false
          pending.delete(id)
          request?.signal?.removeEventListener?.('abort', onAbort)
          const effectiveReason = outcome === 'rejected' ? cleanRejectionReason(rejectionReason) : undefined
          settleCoordWait(entry.coordWait, entry, outcome, effectiveReason)
          const view = toView(entry)
          onApprovalEvent?.({
            action: outcome === 'cancelled' ? 'cancelled' : 'resolved',
            outcome,
            approval: view,
            ...(effectiveReason ? { rejectionReason: effectiveReason } : {}),
          })
          onStateChanged?.()
          resolve(outcome)
          if (effectiveReason && canNotifyRejection(entry.ownerSessionId ?? entry.sessionId, entry.botId, entry.taskId, entry.roomId, { requireOwner: true })) {
            onApprovalRejected?.({
              approval: view,
              reason: effectiveReason,
              ...(entry.ownerSessionId !== undefined ? { ownerSessionId: entry.ownerSessionId } : {}),
            })
          }
          return true
        }
        const onAbort = () => settle('cancelled')
        entry.resolve = settle
        entry.cancel = () => settle('cancelled')
        pending.set(id, entry)
        request?.signal?.addEventListener?.('abort', onAbort, { once: true })
        onApprovalEvent?.({ action: 'opened', approval: toView(entry) })
        onStateChanged?.()
        if (request?.signal?.aborted) settle('cancelled')
      })
    }, { prepend: true })
    : () => {}

  function approvalsView() {
    const live = [...pending.values()].map(toView)
    if (getReadOnly?.() !== true) return live
    const db = readableCoordDb()
    if (!db) return live
    const seen = new Set(live.map(item => item.id))
    try {
      for (const wait of db.listWaits({ kind: 'approval', status: 'open', limit: 200 })) {
        const meta = wait.meta ?? {}
        const id = meta.approvalId ?? (wait.targetId.startsWith('approval:') ? wait.targetId.slice(9) : wait.waitId)
        if (seen.has(id)) continue
        live.push({
          id,
          sessionId: meta.sessionId ?? '',
          ...(meta.botId !== undefined ? { botId: meta.botId } : {}),
          ...(meta.taskId !== undefined ? { taskId: meta.taskId, ...(meta.taskTitle ? { taskTitle: meta.taskTitle } : {}) } : {}),
          ...(meta.roomId !== undefined ? { roomId: meta.roomId } : {}),
          toolName: String(meta.tool ?? ''),
          reason: String(meta.reason ?? ''),
          summary: String(meta.reason ?? meta.tool ?? ''),
          at: meta.at ?? wait.createdAt,
          createdAt: meta.at ?? wait.createdAt,
          answerable: false,
        })
      }
    } catch {}
    return live
  }

  function waitsForApproval(sessionId) {
    if ([...pending.values()].some(entry => entry.sessionId === sessionId)) return true
    if (getReadOnly?.() === true) {
      return approvalsView().some(entry => entry.sessionId === sessionId)
    }
    return false
  }

  function resolveApproval(approvalId, rawDecision, options = {}) {
    const outcome = OUTCOMES[String(rawDecision ?? '').trim()]
    if (!outcome) {
      throw new BotError('invalid', 'Approval decision must be allowed-once (allow) or rejected (reject).')
    }
    const rawReason = typeof options === 'string' ? options : options?.reason
    const rejectionReason = outcome === 'rejected' ? cleanRejectionReason(rawReason) : undefined
    const entry = pending.get(String(approvalId ?? ''))
    if (entry?.resolve) {
      const ok = entry.resolve(outcome, { rejectionReason })
      if (!ok) throw new BotError('stale', 'This approval request is no longer open.')
      return {
        approvalId: entry.id,
        outcome,
        sessionId: entry.sessionId,
        ...(entry.taskId ? { taskId: entry.taskId } : {}),
        ...(rejectionReason ? { reason: rejectionReason } : {}),
      }
    }
    const db = writableCoordDb()
    if (db) {
      const key = String(approvalId ?? '')
      const wait = db.listWaits({ kind: 'approval', status: 'open', targetId: `approval:${key}`, limit: 1 })[0]
      if (wait) {
        const meta = wait.meta ?? {}
        const base = `[Approval ${outcome}] ${meta.tool || 'tool'}${meta.reason ? `: ${meta.reason}` : ''}`
        const summary = rejectionReason ? sliceSafe(`${base} (User reason: ${rejectionReason})`, 600) : base
        db.transaction(() => {
          const res = db.resolveWait({
            waitId: wait.waitId,
            status: 'resolved',
            resolution: {
              approvalId: key,
              outcome,
              ...(rejectionReason ? { rejectionReason } : {}),
            },
            inboxMessage: {
              kind: 'answer',
              senderAddress: 'user',
              dedupKey: `approval:${key}`,
              bodyPreview: summary,
              payload: {
                approvalId: key,
                tool: meta.tool ?? '',
                outcome,
                role: 'approval',
                text: summary,
                ...(rejectionReason ? { rejectionReason } : {}),
              },
            },
            wake: false,
          })
          if (res?.message?.seq !== undefined) db.ackInboxSeq(wait.workId, res.message.seq)
        })
        const approvalView = {
          id: key,
          ...meta,
          ...(meta.tool !== undefined && meta.toolName === undefined ? { toolName: String(meta.tool) } : {}),
        }
        onApprovalEvent?.({
          action: 'resolved',
          outcome,
          approval: approvalView,
          ...(rejectionReason ? { rejectionReason } : {}),
        })
        onStateChanged?.()
        if (rejectionReason && canNotifyRejection(meta.ownerSessionId ?? meta.sessionId, meta.botId, meta.taskId, meta.roomId, { requireOwner: meta.ownerSessionId !== undefined })) {
          onApprovalRejected?.({
            approval: approvalView,
            reason: rejectionReason,
            ...(meta.ownerSessionId !== undefined ? { ownerSessionId: meta.ownerSessionId } : {}),
          })
        }
        return {
          approvalId: key,
          outcome,
          sessionId: meta.sessionId,
          ...(rejectionReason ? { reason: rejectionReason } : {}),
        }
      }
    }
    throw new BotError('stale', 'This approval request is no longer open.')
  }

  function cancelApprovalsForSession(sessionId) {
    let count = 0
    for (const entry of [...pending.values()]) {
      if (entry.sessionId === sessionId) {
        if (entry.cancel?.()) count += 1
      }
    }
    return count
  }

  function cancelApprovalsForBot(botId) {
    let count = 0
    for (const entry of [...pending.values()]) {
      if (entry.botId === botId) {
        if (entry.cancel?.()) count += 1
      }
    }
    return count
  }

  function close() {
    offApprovalRequest()
    for (const entry of [...pending.values()]) {
      try { entry.cancel?.() } catch {}
    }
    pending.clear()
  }

  return {
    approvalsView,
    waitsForApproval,
    resolveApproval,
    cancelApprovalsForSession,
    cancelApprovalsForBot,
    close,
  }
}
