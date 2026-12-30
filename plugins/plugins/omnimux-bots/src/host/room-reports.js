import { randomUUID } from 'node:crypto'
import { ACTIVE_TASK_STATUSES, taskAddress } from '../vendor/threads.js'
import { describeGoalPendingConfirmation } from '../vendor/goals-reducer.js'
import { sliceSafe } from './delivery.js'

const REPORT_WORK_PREFIX = 'room-report:'
const REPORT_CALL_PREFIX = 'call:report:'
const STOPPED_RELAYS_KEPT = 200
const TERMINAL_STATUSES = new Set(['done', 'failed', 'stopped'])
const MISSING_REPORT_CALLER = 'The original caller is no longer available to receive the group report.'

const reportWorkId = id => (String(id).startsWith(REPORT_WORK_PREFIX) ? String(id) : `${REPORT_WORK_PREFIX}${id}`)
const reportCallId = id => `${REPORT_CALL_PREFIX}${id}`
const isPrivateBot = bot => bot?.private === true

export function isReportWork(work) {
  return Boolean(
    work && (
      work.meta?.kind === 'room_report'
      || (typeof work.workId === 'string' && work.workId.startsWith(REPORT_WORK_PREFIX))
    ),
  )
}

export function createRoomReportsService({
  getCoordDb,
  getReadOnly,
  botOf,
  roomOf,
  ledger,
  approvals,
  botTasks,
  handoffs,
  scheduler,
  hasActiveRoomTurns,
  hasActiveRoomCalls,
  exitMemberRoomCalls,
  markGoalIdleOnStartup,
  warn = () => {},
} = {}) {
  const db = () => {
    const handle = getCoordDb?.() ?? scheduler?.coordDb
    return handle && !handle.isClosed?.() ? handle : null
  }
  const writableDb = () => {
    const handle = db()
    if (!handle || handle.readonly === true || getReadOnly?.() === true) return null
    return handle
  }

  const inFlightLate = new Map()
  const stoppedRelays = new Set()
  let disposed = false

  // Keyed by report ID for targeted invitations, otherwise by room ID.
  const enterLate = (key) => {
    inFlightLate.set(key, (inFlightLate.get(key) ?? 0) + 1)
  }
  const leaveLate = (key) => {
    const next = (inFlightLate.get(key) ?? 1) - 1
    if (next <= 0) inFlightLate.delete(key)
    else inFlightLate.set(key, next)
  }

  const rememberStoppedRelay = (id) => {
    if (typeof id !== 'string' || id === '') return
    stoppedRelays.add(id)
    if (stoppedRelays.size > STOPPED_RELAYS_KEPT) {
      stoppedRelays.delete(stoppedRelays.values().next().value)
    }
  }

  function projectReport(work) {
    if (!isReportWork(work)) return undefined
    const meta = work.meta ?? {}
    const statePatch = work.apiMeta ?? {}
    const merged = { ...meta, ...statePatch }
    const reportId = merged.reportId
      ?? (work.workId.startsWith(REPORT_WORK_PREFIX) ? work.workId.slice(REPORT_WORK_PREFIX.length) : work.workId)
    return {
      id: reportId,
      workId: work.workId,
      parentWorkId: work.parentWorkId ?? merged.parentWorkId,
      roomId: work.roomId ?? merged.roomId,
      botId: work.botId ?? merged.botId,
      name: merged.name ?? botOf?.(work.botId)?.name ?? 'Bot',
      status: merged.status ?? 'tracking',
      fromSeq: merged.fromSeq,
      ...(Array.isArray(merged.ids) ? { ids: merged.ids } : {}),
      ...(merged.paused === true || work.status === 'paused' ? { paused: true } : {}),
      passed: Array.isArray(merged.passed) ? merged.passed : [],
      failed: Array.isArray(merged.failed) ? merged.failed : [],
      worked: merged.worked === true,
      stopped: merged.stopped === true,
      neverStarted: merged.neverStarted === true,
      at: merged.at ?? work.createdAt ?? Date.now(),
      ...(merged.fromTaskId ? { fromTaskId: merged.fromTaskId } : {}),
      ...(merged.fromRoomId ? { fromRoomId: merged.fromRoomId } : {}),
      ...(merged.fromPart ? { fromPart: merged.fromPart } : {}),
      ...(merged.returnAddress ? { returnAddress: merged.returnAddress } : {}),
    }
  }

  function listActiveReports(roomId) {
    const handle = db()
    if (!handle) return []
    return handle.listWorks({
      kind: 'room_work',
      ...(roomId !== undefined ? { roomId } : {}),
      activeOnly: true,
      limit: 500,
    }).map(projectReport).filter(Boolean)
  }

  function getReportById(id) {
    if (typeof id !== 'string' || id === '') return undefined
    const handle = db()
    if (!handle) return undefined
    const work = handle.getWork(reportWorkId(id))
    if (!work || TERMINAL_STATUSES.has(work.status)) return undefined
    return projectReport(work)
  }

  function patchReport(id, patch) {
    const handle = writableDb()
    if (!handle || typeof id !== 'string' || id === '') return undefined
    const wId = reportWorkId(id)
    const work = handle.getWork(wId)
    if (!work || TERMINAL_STATUSES.has(work.status)) return undefined
    const updated = handle.updateApiMeta(wId, current => (
      typeof patch === 'function' ? patch(current) : { ...current, ...patch }
    ))
    return projectReport(updated)
  }

  function resolveCallerParentWork(handle, senderId, { parentWorkId, fromTaskId, fromRoomId }, { bound = false } = {}) {
    const address = taskAddress(fromTaskId)
    const originTask = address ? botOf?.(senderId)?.tasks?.find(task => task.id === fromTaskId) : undefined
    // A foreground handoff keeps its existing peer work under a new task ID.
    const taskWorkId = originTask?.workId ?? originTask?.exchangeId
    function acceptsReport(work) {
      if (!work || work.botId !== senderId || isReportWork(work)) return false
      // A previously bound, now closed parent can archive its result without a wake.
      if (TERMINAL_STATUSES.has(work.status)) return bound
      return !originTask || ACTIVE_TASK_STATUSES.has(originTask.status)
    }
    const isOriginTask = work => taskWorkId
      ? work.workId === taskWorkId && work.kind !== 'foreground'
      : work.kind === 'task'
        && (work.workId === address || work.logicalAddress === address || work.apiMeta?.taskId === fromTaskId)
    if (typeof parentWorkId === 'string' && parentWorkId !== '') {
      const explicit = handle.getWork(parentWorkId)
      if (!acceptsReport(explicit)) return undefined
      // A session lookup can surface the Bot's foreground work when its task or
      // room turn has already ended. Require the persisted scope to agree.
      if (address && !isOriginTask(explicit)) return undefined
      if (fromRoomId && (explicit.kind !== 'room_work' || explicit.roomId !== fromRoomId)) {
        return undefined
      }
      return explicit
    }
    // A room can have multiple turns for the same Bot. The room ID alone
    // cannot identify the work that opened this report.
    if (fromRoomId) return undefined
    if (address) {
      const taskWork = taskWorkId
        ? handle.getWork(taskWorkId)
        : handle.getWork(address) ?? handle.getWorkByLogicalAddress(address)
      return acceptsReport(taskWork) && isOriginTask(taskWork) ? taskWork : undefined
    }
    return handoffs?.ensureForegroundWorkForBot?.(senderId) ?? handle.ensureForegroundWork({
      botId: senderId,
      sessionId: botOf?.(senderId)?.sessionId ?? senderId,
      workspaceDir: botOf?.(senderId)?.workDir,
      privacyScoped: isPrivateBot(botOf?.(senderId)),
    }).work
  }

  function openRoomReportCall(room, {
    id,
    botId,
    name,
    status = 'tracking',
    fromSeq = (room?.seq ?? 0) + 1,
    ids,
    paused = false,
    parentWorkId,
    returnAddress,
    fromTaskId,
    fromRoomId,
    fromPart,
  } = {}) {
    const handle = writableDb()
    if (!handle || !room || !botId) return undefined
    const reportId = id ?? randomUUID()
    const wId = reportWorkId(reportId)
    const bot = botOf?.(botId)

    return handle.transaction(() => {
      const existing = handle.getWork(wId)
      if (existing && !TERMINAL_STATUSES.has(existing.status)) {
        const updated = handle.updateApiMeta(wId, current => ({
          ...current,
          status,
          fromSeq,
          ...(Array.isArray(ids) ? { ids } : {}),
          ...(paused ? { paused: true } : {}),
        }))
        return projectReport(updated)
      }
      const parentWork = resolveCallerParentWork(handle, botId, { parentWorkId, fromTaskId, fromRoomId })
      const lockedReturn = returnAddress ?? parentWork?.logicalAddress
      const at = Date.now()
      const meta = {
        kind: 'room_report',
        reportId,
        roomId: room.id,
        botId,
        name: name ?? bot?.name ?? 'Bot',
        status,
        fromSeq,
        ...(Array.isArray(ids) ? { ids } : {}),
        ...(paused ? { paused: true } : {}),
        passed: [],
        failed: [],
        worked: false,
        stopped: false,
        neverStarted: false,
        at,
        ...(fromTaskId ? { fromTaskId } : {}),
        ...(fromRoomId ? { fromRoomId } : {}),
        ...(fromPart ? { fromPart } : {}),
        parentWorkId: parentWork?.workId ?? parentWorkId,
        returnAddress: lockedReturn,
      }
      const created = handle.createWork({
        workId: wId,
        botId,
        kind: 'room_work',
        logicalAddress: `room-report:${room.id}:${reportId}`,
        status: paused ? 'paused' : 'waiting',
        priority: 'background',
        parentWorkId: parentWork?.workId,
        roomId: room.id,
        title: `Group report from "${room.name}"`,
        originKind: 'group_report',
        visibility: isPrivateBot(bot) ? 'private' : 'direct',
        privacyScoped: isPrivateBot(bot),
        meta,
      })
      if (created.created) {
        if (!parentWork) {
          // Keep a stable receipt for replaying the opening row and let the
          // group invitations proceed independently of its callback.
          return projectReport(handle.stopWork(wId, { reason: MISSING_REPORT_CALLER }).work)
        }
        try {
          handle.createCall({
            callId: reportCallId(reportId),
            parentWorkId: parentWork.workId,
            childWorkId: wId,
            callerBotId: botId,
            calleeBotId: botId,
            returnAddress: lockedReturn,
            visibleScope: isPrivateBot(bot) ? 'private' : 'direct',
            roomId: room.id,
            required: true,
            meta: { kind: 'room_report', reportId, roomId: room.id, role: 'report' },
          })
        } catch (error) {
          warn('omnimux-bots: attaching report call failed', error)
        }
      }
      return projectReport(created.work)
    })
  }

  function dropRoomReport(id) {
    const handle = writableDb()
    if (!handle || typeof id !== 'string' || id === '') return
    const wId = reportWorkId(id)
    const work = handle.getWork(wId)
    if (!work || TERMINAL_STATUSES.has(work.status)) return
    handle.stopWork(wId, { reason: 'Report cancelled before delivery' })
  }

  const hasRoomReportFor = (roomId, botId) => listActiveReports(roomId)
    .some(report => report.botId === botId && report.status === 'tracking' && !Array.isArray(report.ids))

  function trackScopedReport(room, botId, reportId, ids, afterSeq) {
    const existing = reportId ? getReportById(reportId) : undefined
    if (existing) {
      return patchReport(reportId, {
        status: 'tracking',
        ...(afterSeq !== undefined ? { fromSeq: afterSeq } : {}),
        ...(Array.isArray(ids) ? { ids } : {}),
      })
    }
    return openRoomReportCall(room, {
      id: reportId,
      botId,
      name: botOf?.(botId)?.name,
      status: 'tracking',
      fromSeq: afterSeq,
      ids,
    })
  }

  function expandScopedReports(roomId, callerId, callees) {
    if (!callerId || !Array.isArray(callees) || callees.length === 0) return
    for (const report of listActiveReports(roomId)) {
      if (report.status !== 'tracking' || !Array.isArray(report.ids)) continue
      if (!report.ids.includes(callerId)) continue
      const nextIds = [...report.ids]
      let changed = false
      for (const peer of callees) {
        const peerId = typeof peer === 'string' ? peer : peer?.id
        if (peerId && !nextIds.includes(peerId)) {
          nextIds.push(peerId)
          changed = true
        }
      }
      if (changed) patchReport(report.id, { ids: nextIds })
    }
  }

  function recordRoundOnReports(room, round, { aborted = false } = {}) {
    for (const report of listActiveReports(room.id)) {
      if (report.status !== 'tracking') continue
      if (round.replyForReportId && round.replyForReportId !== report.id) continue
      const toName = ref => botOf?.(ref)?.name ?? ref
      const names = Array.isArray(report.ids) ? report.ids.map(id => botOf?.(id)?.name).filter(Boolean) : undefined
      const rawPassed = (round.passed ?? []).map(toName).filter(Boolean)
      const rawFailed = (round.failed ?? []).map(toName).filter(Boolean)
      const passedAdd = names === undefined ? rawPassed : rawPassed.filter(n => names.includes(n))
      const failedAdd = names === undefined ? rawFailed : rawFailed.filter(n => names.includes(n))
      const passed = [...new Set([...(report.passed ?? []), ...passedAdd])]
      const failed = [...new Set([...(report.failed ?? []), ...failedAdd])]
      const worked = report.worked === true
        || (Array.isArray(round.slots)
          ? round.slots.some(slot => slot?.worked === true && (!Array.isArray(report.ids) || report.ids.includes(slot.id)))
          : round.worked === true)
      const stopped = report.stopped === true || aborted
      if (
        passed.length !== (report.passed?.length ?? 0)
        || failed.length !== (report.failed?.length ?? 0)
        || worked !== report.worked
        || stopped !== report.stopped
      ) {
        patchReport(report.id, { passed, failed, worked, stopped })
      }
    }
  }

  function hasOpenApprovalsInRoom(roomId, memberIds) {
    const open = approvals?.approvalsView?.() ?? []
    return open.some(a => a.roomId === roomId && (!Array.isArray(memberIds) || memberIds.includes(a.botId)))
  }

  function hasActiveRoomBgTasks(roomId, memberIds, ignoreTaskId) {
    const tasks = botTasks?.tasksView?.() ?? []
    return tasks.some(
      t => t.roomId === roomId
        && t.id !== ignoreTaskId
        && ACTIVE_TASK_STATUSES.has(t.status)
        && (!Array.isArray(memberIds) || memberIds.includes(t.botId)),
    )
  }

  function hasPausedRoomWork(roomId) {
    const handle = db()
    if (!handle) return false
    return handle.listWorks({ kind: 'room_work', roomId, status: 'paused', limit: 20 })
      .some(work => !isReportWork(work))
  }

  function isReportBusy(room, report, { startup = false } = {}) {
    if (report.status !== 'tracking') {
      if (!startup) return true
      if (hasActiveRoomTurns?.(room.id)) return true
      return false
    }
    // Keep ordinary room activity as a shared barrier. Another post's
    // targeted invitation cannot hold this report after its own replies.
    if (inFlightLate.has(room.id) || inFlightLate.has(report.id)) return true
    if (hasActiveRoomTurns?.(room.id, report.id)) return true
    if (hasOpenApprovalsInRoom(room.id, Array.isArray(report.ids) ? report.ids : undefined)) return true
    if (hasActiveRoomBgTasks(room.id, Array.isArray(report.ids) ? report.ids : undefined, report.fromTaskId)) return true
    if (hasActiveRoomCalls?.(room.id, {
      reportId: report.id,
      ...(Array.isArray(report.ids) ? { memberIds: report.ids } : {}),
      ignoreTaskId: report.fromTaskId,
      ignoreBotId: report.botId,
    })) {
      return true
    }

    if (!Array.isArray(report.ids)) {
      const activeGoalAdmin = room.admin && (room.members ?? []).includes(room.admin) && botOf?.(room.admin) !== undefined
      if (room.goal?.status === 'active' && room.goal.idle !== true && activeGoalAdmin) {
        if (!startup) return true
      }
    }
    return false
  }

  function matchesOpeningPost(report, parent) {
    // Older callers could be rebound to a later turn of the very same room.
    // Only the opening row still identifies the original turn in that case.
    const opening = Number.isSafeInteger(report.fromSeq)
      ? ledger?.record?.('group-' + report.roomId, report.fromSeq - 1)
      : undefined
    if (!opening?.openingPost || opening.reportId !== report.id) return !report.fromRoomId
    if (opening.from !== report.botId || opening.roomId !== report.roomId || opening.reportWorkId !== report.workId) return false
    const origin = opening.reportOrigin
    if (origin?.parentWorkId && origin.parentWorkId !== parent.workId) return false
    if (origin?.fromRoomId || report.fromRoomId) {
      return origin?.fromRoomId === report.fromRoomId && origin?.parentWorkId === parent.workId
    }
    return !origin?.fromTaskId || origin.fromTaskId === report.fromTaskId
  }

  function stopMisboundReport(handle, report, calls) {
    const ready = new Set()
    handle.transaction(() => {
      // A suppressed stop closes calls without waking their parents. Release
      // parked waits first so a separate, valid result cannot be stranded.
      for (const call of calls) {
        if (call.status !== 'open') continue
        const workId = call.parentWorkId
        const parent = handle.getWork(workId)
        if (parent?.status !== 'waiting' || parent.activeDeliveryKey) continue
        const group = parent.kind === 'room_work' && parent.originKind === 'group'
        const unread = handle.listInbox(workId, { unreadOnly: true, includeNotes: false, limit: -1 })
        const wake = group ? unread.some(m => m.kind === 'answer' || m.kind === 'result') : unread.length > 0
        const released = handle.resolveWait({
          workId, kind: 'call', targetId: call.callId, status: 'cancelled', wake,
        })
        if (released.workWoken) ready.add(workId)
        if (group && released.work?.status === 'idle') {
          // No remaining wait or result proves how this parked turn ended.
          handle.pauseWork(workId, { status: 'needs_verification', reason: 'room_delivery_unknown' })
        }
      }
      handle.stopWork(report.workId, { reason: MISSING_REPORT_CALLER, notifyParents: false })
    })
    for (const workId of ready) {
      void scheduler?.kickScheduler?.({ workId })?.catch(err => warn('Could not resume pending caller results', err))
    }
  }

  function reportTarget(handle, report) {
    const calls = handle.listCalls({ childWorkId: report.workId, limit: -1 })
    const parent = resolveCallerParentWork(handle, report.botId, {
      parentWorkId: report.parentWorkId ?? calls[0]?.parentWorkId,
      fromTaskId: report.fromTaskId,
      fromRoomId: report.fromRoomId,
    }, { bound: calls.length > 0 })
    if (!parent || !matchesOpeningPost(report, parent) || calls.some(call => call.parentWorkId !== parent.workId)) {
      stopMisboundReport(handle, report, calls)
      return
    }
    return { parent, bound: calls.length > 0 }
  }

  async function deliverRoomReport(room, report, { deleted = false, neverStarted = false } = {}) {
    const handle = writableDb()
    const bot = botOf?.(report.botId)
    if (!bot) {
      if (handle) handle.stopWork(report.workId, { reason: 'Report caller deleted' })
      return
    }
    let text
    let pendingUserConfirmation
    if (deleted) {
      text = `Group "${room.name}" was deleted before it finished.`
    } else if (neverStarted || report.neverStarted === true) {
      text = report.stopped === true
        ? `Work in "${room.name}" was stopped before your post started.`
        : `Your post in "${room.name}" did not start before restart.`
    } else {
      const from = report.fromSeq ?? ((room.seq ?? 0) + 1)
      const bookId = `group-${room.id}`
      const allRows = (ledger?.range?.(bookId, from, room.seq) ?? []).filter((record) => {
        if (!record || record.event !== undefined || record.openingPost === true) return false
        if (record.reportId && record.reportId === report.id) return false
        // Two posts can both be open while a member waits for a native job.
        if (record.replyForReportId && record.replyForReportId !== report.id) return false
        const senderId = record.botId ?? record.from
        if (!senderId || senderId === 'user' || senderId === 'system') return false
        if (record.session === true && record.botId === undefined && record.from === undefined) return false
        if (record.route?.kind === 'call') return false
        return true
      })
      const rowBotId = row => row.botId ?? row.from
      const rowWho = row => row.who ?? row.fromName ?? botOf?.(rowBotId(row))?.name ?? 'Member'
      const rowKind = row => row.kind ?? (row.passed === true ? 'passed' : (row.error !== undefined ? 'failed' : undefined))
      const rows = Array.isArray(report.ids) ? allRows.filter(row => report.ids.includes(rowBotId(row))) : allRows
      const lines = rows
        .filter(row => rowKind(row) === undefined && typeof row.text === 'string' && row.text.trim() !== '')
        .map(row => `${rowWho(row)}: ${row.text}`)
      const repliedNames = new Set(rows.filter(row => rowKind(row) === undefined).map(rowWho))
      const stoppedRows = rows.filter(row => rowKind(row) === 'stopped')
      const stoppedNames = [...new Set(stoppedRows.map(rowWho).filter(Boolean))]
      const passed = [...new Set(report.passed ?? [])].filter(name => !repliedNames.has(name) && !stoppedNames.includes(name))
      const failedRows = rows.filter(row => rowKind(row) === 'failed')
      const failedNames = [...new Set([...(report.failed ?? []), ...failedRows.map(rowWho).filter(Boolean)])]
      const goal = !Array.isArray(report.ids)
        ? (room.goal ?? (room.pastGoals ?? []).findLast(past => (past?.endedAt ?? 0) >= report.at))
        : undefined
      const goalPending = goal ? describeGoalPendingConfirmation(goal) : { required: false, status: 'none' }
      const isCompleteForReport = goal?.status === 'complete' && (goal.endedAt ?? 0) >= report.at
      const isPassedAwaitingClose = goal?.status === 'active' && goalPending.required === true
      if (isCompleteForReport || isPassedAwaitingClose) {
        pendingUserConfirmation = goalPending
      }
      const goalLine = !goal ? ''
        : isCompleteForReport
          ? `Goal "${goal.title}" completed.\nSummary: ${goal.summary}\nEvidence: ${goal.evidence}\nPending user confirmation: ${goalPending.guidance}`
          : goal.status === 'stopped' && (goal.endedAt ?? 0) >= report.at
            ? `Goal "${goal.title}" was stopped${goal.reason ? `: ${goal.reason}` : ''}.`
            : goal.status === 'paused'
              ? `Goal "${goal.title}" is paused; waiting for the user in "${room.name}".`
              : isPassedAwaitingClose
                ? `Goal "${goal.title}": every stage passed.${goal.idle === true ? ` Waiting for input from the user in "${room.name}".` : ''}\nPending user confirmation: ${goalPending.guidance}`
                : goal.status === 'drafting' || (goal.status === 'active' && goal.idle === true)
                  ? `Goal "${goal.title}" is waiting for input from the user in "${room.name}".`
                  : ''
      const unverified = handle?.listWorks({ roomId: room.id, kind: 'room_work', status: 'needs_verification', limit: -1 })
        .some(w => w.pauseReason === 'room_delivery_unknown' && (!report.ids || report.ids.includes(w.botId)))
      const pausedLine = unverified
        ? 'A member delivery is unconfirmed. Check the original group before retrying.'
        : report.paused === true || (!Array.isArray(report.ids) && hasPausedRoomWork(room.id))
        ? `Paused in "${room.name}": members made no measurable progress; waiting for the user there.`
        : ''
      const goalStopped = goal?.status === 'stopped' && (goal.endedAt ?? 0) >= report.at
      const stoppedDetails = stoppedRows
        .filter(row => row.stopCause || row.stopReason || row.partialPreview)
        .map(row => {
          const parts = [
            row.stopCause ? `cause=${row.stopCause}` : '',
            row.stopReason ? `reason=${row.stopReason}` : '',
            row.partialPreview ? `partial=${JSON.stringify(row.partialPreview)}` : '',
          ].filter(Boolean)
          return `- ${rowWho(row)}: ${parts.join(', ')}`
        })
      const stoppedGuidance = 'Do not treat stopped work as [PASS] or blindly redispatch without inspecting cause and partial output.'
      const stoppedLine = report.stopped === true && !goalStopped
        ? [`Work in "${room.name}" was stopped before finishing.`, ...stoppedDetails, stoppedGuidance].join('\n')
        : report.stopped !== true && stoppedNames.length > 0
          ? [`Stopped before finishing: ${stoppedNames.join(', ')}.`, ...stoppedDetails, stoppedGuidance].join('\n')
          : ''
      const failedLine = failedNames.length > 0
        ? `Could not answer due to model failure: ${failedNames.join(', ')}.`
        : ''
      text = [
        goalLine,
        lines.length > 0
          ? `Replies to your post (oldest first):\n${lines.join('\n')}`
          : (goalLine === '' && stoppedLine === '' && pausedLine === '' ? 'Nobody replied to your post.' : ''),
        pausedLine,
        stoppedLine,
        passed.length > 0 ? `Stayed silent: ${passed.join(', ')}.` : '',
        failedLine,
      ].filter(Boolean).join('\n\n') || 'Nobody replied to your post.'
    }

    if (!handle) return
    // Validate before creating an attachment and again after the await.
    let target = reportTarget(handle, report)
    if (!target) return
    let long
    if (handoffs?.spillLongMessage) {
      long = await handoffs.spillLongMessage(text, `Group report from ${room.name}.txt`)
      if (disposed || writableDb() !== handle) return
      target = reportTarget(handle, report)
      if (!target) return
    }
    const { parent, bound } = target
    const body = long?.text ?? text
    const outcome = deleted || report.stopped === true ? 'stopped' : 'done'
    const renderedText = `[Group chat "${room.name}" | replies to your post]\n${body}`
    const resultMeta = {
      role: 'report',
      roomId: room.id,
      replyTo: report.id,
      renderedText,
      ...(long?.files ? { files: long.files } : {}),
      ...(long?.length !== undefined ? { length: long.length } : {}),
      ...(pendingUserConfirmation ? { pendingUserConfirmation } : {}),
      source: { replyTo: report.id },
    }
    const settled = handle.settleWork({
      workId: report.workId,
      outcome,
      force: true,
      summary: body,
      resultRef: long?.bodyRef,
      resultMeta,
    })
    if (settled.alreadyTerminal) return

    const kickIds = new Set(settled.wokenParents ?? [])
    for (const call of settled.settledCalls ?? []) {
      if (call?.parentWorkId && handle.getWork(call.parentWorkId)?.status === 'queued') {
        kickIds.add(call.parentWorkId)
      }
    }
    if (!bound) {
      const recv = handle.receiveMessage({
        workId: parent.workId,
        kind: 'result',
        dedupKey: `call:${reportCallId(report.id)}:result`,
        senderAddress: `room-report:${room.id}:${report.id}`,
        senderBotId: report.botId,
        bodyRef: long?.bodyRef,
        bodyPreview: sliceSafe(body, 400),
        payload: resultMeta,
        wake: true,
      })
      if (recv.readyEnqueued || recv.work?.status === 'queued') {
        kickIds.add(parent.workId)
      }
    }
    for (const parentId of kickIds) {
      await scheduler?.kickScheduler?.({ workId: parentId }).catch(err => warn('omnimux-bots: kicking scheduler for room report failed', err))
    }
  }

  async function settleRoomReports(roomId, { startup = false } = {}) {
    if (!writableDb() || disposed) return
    const ready = []
    for (const report of listActiveReports(roomId)) {
      if (!botOf?.(report.botId)) {
        dropRoomReport(report.id)
        continue
      }
      let room = roomOf?.(report.roomId)
      if (!room) {
        ready.push({ room: { id: report.roomId, name: 'a group chat' }, report, deleted: true, neverStarted: false })
        continue
      }
      if (isReportBusy(room, report, { startup })) continue
      if (
        startup
        && !Array.isArray(report.ids)
        && room.goal?.status === 'active'
        && room.goal.idle !== true
      ) {
        const activeGoalAdmin = room.admin && (room.members ?? []).includes(room.admin) && botOf?.(room.admin) !== undefined
        if (activeGoalAdmin) {
          await markGoalIdleOnStartup?.(room.id)
          room = roomOf?.(report.roomId) ?? room
        }
      }
      const neverStarted = report.status !== 'tracking' || report.neverStarted === true
      ready.push({ room, report, deleted: false, neverStarted })
    }
    for (const item of ready) {
      await deliverRoomReport(item.room, item.report, { deleted: item.deleted, neverStarted: item.neverStarted })
    }
  }

  async function forgetRoomReports(room) {
    inFlightLate.delete(room.id)
    const active = listActiveReports(room.id)
    for (const report of active) {
      await deliverRoomReport(room, report, { deleted: true })
    }
  }

  async function forgetBotRoomReports(botId, touchedRooms = []) {
    for (const report of listActiveReports()) {
      if (report.botId === botId) dropRoomReport(report.id)
    }
    for (const room of touchedRooms) {
      await exitMemberRoomCalls?.(room, botId)
      await settleRoomReports(room.id)
    }
  }

  function stopRoomReports(roomId) {
    for (const report of listActiveReports(roomId)) {
      if (report.status === 'queued') {
        rememberStoppedRelay(report.id)
        patchReport(report.id, { neverStarted: true, stopped: true, status: 'tracking' })
      } else if (report.stopped !== true) {
        patchReport(report.id, { stopped: true })
      }
    }
  }

  return {
    listActiveReports,
    getReportById,
    patchReport,
    openRoomReportCall,
    dropRoomReport,
    hasRoomReportFor,
    trackScopedReport,
    expandScopedReports,
    recordRoundOnReports,
    settleRoomReports,
    forgetRoomReports,
    forgetBotRoomReports,
    stopRoomReports,
    enterLate,
    leaveLate,
    close() {
      disposed = true
      inFlightLate.clear()
      stoppedRelays.clear()
    },
  }
}
