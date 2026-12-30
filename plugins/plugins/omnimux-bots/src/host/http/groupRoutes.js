import { BotError } from '../state.js'
import { NOT_HANDLED, decodePathParam } from './params.js'

export async function handleGroupGet({ cleanSubpath, query, snapshot, signal, services }) {
  const { groups, teamBlueprint } = services
  const teamReadinessMatch = /^teams\/([^/]+)\/readiness$/.exec(cleanSubpath)
  if (teamReadinessMatch) {
    if (!teamBlueprint) throw new BotError('unavailable', 'Team blueprint service is unavailable.')
    return teamBlueprint.evaluateTeamReadiness(decodePathParam(teamReadinessMatch[1]), { runProbes: false, signal })
  }
  if (cleanSubpath === 'room-rows') {
    const roomRows = groups.roomRowsView()
    if (query.roomId) {
      const history = groups.readRoomHistory(query.roomId, {
        seq: query.seq !== undefined ? Number(query.seq) : undefined,
        beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
        afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
        limit: query.limit !== undefined ? Number(query.limit) : undefined,
        query: query.query,
      })
      return { roomRows, ...history }
    }
    return { roomRows }
  }
  if (cleanSubpath === 'groups') {
    return { rooms: snapshot().rooms, roomRows: groups.roomRowsView() }
  }
  const groupRowsMatch = /^groups\/([^/]+)\/rows$/.exec(cleanSubpath)
  if (groupRowsMatch) {
    return groups.readRoomHistory(decodePathParam(groupRowsMatch[1]), {
      seq: query.seq !== undefined ? Number(query.seq) : undefined,
      beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
      afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
      limit: query.limit !== undefined ? Number(query.limit) : undefined,
      query: query.query,
    })
  }
  const groupGetMatch = /^groups\/([^/]+)$/.exec(cleanSubpath)
  if (groupGetMatch) {
    const room = groups.pickRoom(decodePathParam(groupGetMatch[1]))
    if (!room) throw new BotError('not-found', 'Group chat not found.')
    return {
      room: structuredClone(room),
      ...groups.readRoomHistory(room.id, {
        seq: query.seq !== undefined ? Number(query.seq) : undefined,
        beforeSeq: query.beforeSeq !== undefined ? Number(query.beforeSeq) : undefined,
        afterSeq: query.afterSeq !== undefined ? Number(query.afterSeq) : undefined,
        limit: query.limit !== undefined ? Number(query.limit) : undefined,
        query: query.query,
      }),
    }
  }
  return NOT_HANDLED
}

export async function handleGroupWrite({ method, cleanSubpath, body, requestId, signal, roomRelay, services }) {
  const { groups, groupTasks, groupGoals, teamBlueprint } = services
  if (method === 'POST' && cleanSubpath === 'teams') {
    if (!teamBlueprint) throw new BotError('unavailable', 'Team blueprint service is unavailable.')
    return teamBlueprint.applyTeamBlueprint(body, { actor: 'user' })
  }
  const teamCheckMatch = /^teams\/([^/]+)\/readiness\/check$/.exec(cleanSubpath)
  if (teamCheckMatch && method === 'POST') {
    if (!teamBlueprint) throw new BotError('unavailable', 'Team blueprint service is unavailable.')
    return teamBlueprint.evaluateTeamReadiness(decodePathParam(teamCheckMatch[1]), { runProbes: true, signal })
  }
  const teamVerifyMatch = /^teams\/([^/]+)\/readiness\/verify$/.exec(cleanSubpath)
  if (teamVerifyMatch && method === 'POST') {
    if (!teamBlueprint) throw new BotError('unavailable', 'Team blueprint service is unavailable.')
    return teamBlueprint.recordTeamVerification(decodePathParam(teamVerifyMatch[1]), { ...(body ?? {}), verifiedBy: 'user' })
  }
  if (method === 'POST' && cleanSubpath === 'groups') {
    return groups.createGroup(body, { actor: 'user' })
  }
  const groupMatch = /^groups\/([^/]+)$/.exec(cleanSubpath)
  if (groupMatch && method === 'PATCH') {
    return groups.updateGroup(decodePathParam(groupMatch[1]), body, { actor: 'user' })
  }
  if (groupMatch && method === 'DELETE') {
    return groups.deleteGroup(decodePathParam(groupMatch[1]))
  }
  const groupSessionMatch = /^groups\/([^/]+)\/session$/.exec(cleanSubpath)
  if (groupSessionMatch && method === 'POST') {
    return groups.ensureRoomSession(decodePathParam(groupSessionMatch[1]), { signal })
  }
  const groupPostMatch = /^groups\/([^/]+)\/post$/.exec(cleanSubpath)
  if (groupPostMatch && method === 'POST') {
    const { text, to, intent } = body ?? {}
    return groups.postUserMessage({
      text, to, intent, requestId,
      roomId: decodePathParam(groupPostMatch[1]),
      fromBotId: null,
      authorName: 'User',
      report_back: false,
    })
  }
  const groupRelayRetryMatch = /^groups\/([^/]+)\/relay-retry$/.exec(cleanSubpath)
  if (groupRelayRetryMatch && method === 'POST') {
    return roomRelay.retry(decodePathParam(groupRelayRetryMatch[1]), body?.id, signal)
  }
  const groupStopMatch = /^groups\/([^/]+)\/stop$/.exec(cleanSubpath)
  if (groupStopMatch && method === 'POST') {
    const roomId = decodePathParam(groupStopMatch[1])
    if (body?.botId) return groups.stopRoomMember(roomId, body.botId, body)
    return groups.stopRoomWork(roomId, body)
  }
  const groupTaskMatch = /^groups\/([^/]+)\/tasks$/.exec(cleanSubpath)
  if (groupTaskMatch && method === 'POST') {
    const roomId = decodePathParam(groupTaskMatch[1])
    return groupTasks.applyTaskAction(roomId, body?.botId ?? 'user', body, { actorIsAdmin: true })
  }
  const groupTaskIdMatch = /^groups\/([^/]+)\/tasks\/([^/]+)$/.exec(cleanSubpath)
  if (groupTaskIdMatch && method === 'PATCH') {
    const roomId = decodePathParam(groupTaskIdMatch[1])
    const taskId = decodePathParam(groupTaskIdMatch[2])
    return groupTasks.applyTaskAction(roomId, body?.botId ?? 'user', {
      ...(body ?? {}),
      id: taskId,
      action: body?.action ?? 'update',
    }, { actorIsAdmin: true })
  }
  const groupTodosMatch = /^groups\/([^/]+)\/todos$/.exec(cleanSubpath)
  if (groupTodosMatch && method === 'POST') {
    return groupTasks.applyTodoAction(decodePathParam(groupTodosMatch[1]), body, body?.botId ?? 'user')
  }
  const groupGoalMatch = /^groups\/([^/]+)\/goal$/.exec(cleanSubpath)
  if (groupGoalMatch && method === 'POST') {
    return groupGoals.applyGoalAction(decodePathParam(groupGoalMatch[1]), body, { actor: body?.actor ?? 'user' })
  }
  return NOT_HANDLED
}
