import { BotError } from '../state.js'
import { NOT_HANDLED, decodePathParam } from './params.js'

export async function handleTasksAndGovernanceGet({ cleanSubpath, query, services }) {
  const { botTasks, approvals, privacy } = services
  if (cleanSubpath === 'tasks') {
    return { tasks: botTasks.tasksView(query.botId) }
  }
  const reportMatch = /^tasks\/([^/]+)\/report$/.exec(cleanSubpath)
  if (reportMatch) {
    return botTasks.readTaskReportContent(decodePathParam(reportMatch[1]), {
      botId: query.botId,
      offset: query.offset,
      limit: query.limit,
    })
  }
  if (cleanSubpath === 'approvals') {
    return { approvals: approvals.approvalsView() }
  }
  if (cleanSubpath === 'private-archives') {
    return { archives: privacy.archivesView() }
  }
  return NOT_HANDLED
}

export async function handleTasksAndGovernanceWrite({ method, cleanSubpath, body, requestId, signal, services }) {
  const { botTasks, approvals, privacy, groups, handoffs } = services
  const taskSendMatch = /^tasks\/([^/]+)\/send$/.exec(cleanSubpath)
  if (taskSendMatch && method === 'POST') {
    if (body?.mode !== undefined && body?.mode !== null && typeof body?.mode !== 'string') {
      throw new BotError('invalid', 'Task send mode must be a string.')
    }
    return botTasks.deliverToTask(decodePathParam(taskSendMatch[1]), {
      text: body?.text,
      steer: body?.steer !== false,
      ...(body?.mode !== undefined && body?.mode !== null ? { mode: body.mode } : {}),
      requestId,
      signal,
    })
  }
  const taskStopMatch = /^tasks\/([^/]+)\/stop$/.exec(cleanSubpath)
  if (taskStopMatch && method === 'POST') {
    const taskId = decodePathParam(taskStopMatch[1])
    const target = botTasks.tasksView().find(t => t.id === taskId)
    if (!target) throw new BotError('not-found', `Task "${taskId}" not found.`)
    return botTasks.stopTask(target.botId, taskId, body?.reason ?? 'Stopped by user')
  }
  if (method === 'POST' && cleanSubpath === 'fg-handoff') {
    return botTasks.moveForegroundToBackground({
      botId: body?.botId,
      expectedSessionId: body?.expectedSessionId,
      operationId: body?.operationId ?? requestId,
    })
  }
  const workResumeMatch = /^works\/([^/]+)\/resume$/.exec(cleanSubpath)
  if (workResumeMatch && method === 'POST') {
    const ref = decodePathParam(workResumeMatch[1])
    const work = handoffs.findDbWork(ref)
    if (work?.pauseReason === 'room_delivery_unknown') return groups.recheckRoomWork(work)
    return handoffs.resumePausedWork(ref, body)
  }
  const workCancelMatch = /^works\/([^/]+)\/cancel$/.exec(cleanSubpath)
  if (workCancelMatch && method === 'POST') {
    return handoffs.cancelWorkByUser(decodePathParam(workCancelMatch[1]), body)
  }
  const approvalMatch = /^approvals\/([^/]+)(?:\/resolve)?$/.exec(cleanSubpath)
  if (approvalMatch && method === 'POST') {
    if (body?.reason !== undefined && body?.reason !== null && typeof body?.reason !== 'string') {
      throw new BotError('invalid', 'Approval reason must be a string.')
    }
    return approvals.resolveApproval(decodePathParam(approvalMatch[1]), body?.decision ?? body?.outcome, {
      reason: body?.reason,
    })
  }
  const archiveReleaseMatch = /^private-archives\/([^/]+)\/release$/.exec(cleanSubpath)
  if (archiveReleaseMatch && method === 'POST') {
    return privacy.releaseArchive(decodePathParam(archiveReleaseMatch[1]), {
      confirmed: body?.confirmed === true,
    })
  }
  return NOT_HANDLED
}
