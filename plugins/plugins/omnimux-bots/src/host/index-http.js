import { randomUUID } from 'node:crypto'
import { BotError } from './state.js'

/** Decode a single URL path segment or fail with a structured invalid error. */
export function decodePathParam(raw) {
  try {
    return decodeURIComponent(raw)
  } catch (cause) {
    throw new BotError('invalid', 'Malformed URL path parameter.', { cause })
  }
}

/** Create the host HTTP route dispatcher backed by runtime snapshot, actions, and domain services. */
export function createRuntimeHttpHandler({ snapshot, run, getRoomRelay, services }) {
  async function handleHttpRequest({ method, subpath, query = {}, body, signal } = {}) {
    const {
      runtimeConfig,
      botTasks,
      approvals,
      privacy,
      groups,
      groupTasks,
      groupGoals,
      handoffs,
      memory,
      localAgents,
    } = services
    const roomRelay = getRoomRelay()

    const cleanSubpath = String(subpath ?? '').replace(/^\/+|\/+$/g, '')
    if (method === 'GET') {
      if (cleanSubpath === 'state') return snapshot()
      if (cleanSubpath === 'models') {
        return {
          models: await runtimeConfig.listSelectableModels({
            fresh: query.fresh === '1' || query.fresh === 'true',
            includeUnavailable: query.includeUnavailable === '1' || query.includeUnavailable === 'true',
          }),
        }
      }
      if (cleanSubpath === 'presets') {
        return {
          agentPresets: await runtimeConfig.listAgentPresets({
            fit: query.fit === '1' || query.fit === 'true',
          }),
        }
      }
      if (cleanSubpath === 'permissions') {
        return runtimeConfig.listPermissionPresets()
      }
      if (cleanSubpath === 'catalogs') {
        const [models, agentPresets] = await Promise.all([
          runtimeConfig.listSelectableModels({ fresh: query.fresh === '1' || query.fresh === 'true' }),
          runtimeConfig.listAgentPresets({ fit: query.fit === '1' || query.fit === 'true' }),
        ])
        return {
          models,
          agentPresets,
          permissions: runtimeConfig.listPermissionPresets(),
        }
      }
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
      if (cleanSubpath === 'memory') {
        return memory.memoryView({
          botId: query.botId,
          roomId: query.roomId,
          summarize: query.summarize === '1' || query.summarize === 'true',
          regenerate: query.regenerate === '1' || query.regenerate === 'true',
        })
      }
      if (cleanSubpath === 'memory/history') {
        return memory.memoryHistory({
          botId: query.botId,
          roomId: query.roomId,
          before: query.before,
        })
      }
      if (cleanSubpath === 'local-agents') {
        return localAgents.localAgentsEndpoint('list', {
          probe: query.probe === '1' || query.probe === 'true',
          signal,
        })
      }
      if (cleanSubpath === 'local-agents/models') {
        return localAgents.localAgentsEndpoint('models', {
          route: query.route,
          cwd: query.cwd,
          fresh: query.fresh === '1' || query.fresh === 'true',
        })
      }
      return undefined
    }

    const requestId = body?.requestId ?? `http-${randomUUID()}`
    if (method === 'POST' && cleanSubpath === 'actions') {
      return run(body, signal)
    }
    if (method === 'POST' && cleanSubpath === 'bots') {
      return run({ ...(body ?? {}), action: 'createBot', requestId }, signal)
    }
    const botMatch = /^bots\/([^/]+)$/.exec(cleanSubpath)
    if (botMatch && method === 'PATCH') {
      return run({ ...(body ?? {}), action: 'updateBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
    }
    if (botMatch && method === 'DELETE') {
      return run({ action: 'deleteBot', botId: decodePathParam(botMatch[1]), requestId }, signal)
    }
    const mainMatch = /^bots\/([^/]+)\/main$/.exec(cleanSubpath)
    if (mainMatch && method === 'POST') {
      return run({ ...(body ?? {}), action: 'setMain', botId: decodePathParam(mainMatch[1]), requestId }, signal)
    }
    const stopMatch = /^bots\/([^/]+)\/stop$/.exec(cleanSubpath)
    if (stopMatch && method === 'POST') {
      return run({
        action: 'stopBot',
        botId: decodePathParam(stopMatch[1]),
        ...(body?.taskId !== undefined ? { taskId: body.taskId } : {}),
        ...(body?.reason !== undefined ? { reason: body.reason } : {}),
        requestId,
      }, signal)
    }
    if (method === 'POST' && cleanSubpath === 'sections') {
      return run({ ...(body ?? {}), action: 'saveSection', requestId }, signal)
    }
    if (method === 'POST' && cleanSubpath === 'sections/reorder') {
      return run({ ...(body ?? {}), action: 'reorderSections', requestId }, signal)
    }
    const secMatch = /^sections\/([^/]+)$/.exec(cleanSubpath)
    if (secMatch && method === 'PATCH') {
      return run({ ...(body ?? {}), action: 'saveSection', id: decodePathParam(secMatch[1]), requestId }, signal)
    }
    if (secMatch && method === 'DELETE') {
      return run({ action: 'deleteSection', id: decodePathParam(secMatch[1]), requestId }, signal)
    }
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
    if (method === 'POST' && cleanSubpath === 'memory/ask') return memory.memoryAsk(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/add') return memory.memoryAdd(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/edit') return memory.memoryEdit(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/forget') return memory.memoryForget(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/pin') return memory.memoryPin(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/layer') return memory.memoryLayer(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/move') return memory.memoryMove(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/restore') return memory.memoryRestore(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/tidy-undo') return memory.memoryTidyUndo(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/tidy') return memory.memoryTidyRun(body ?? {})
    if (method === 'POST' && cleanSubpath === 'memory/config') return memory.setMemoryConfig(body ?? {})
    if (method === 'POST' && cleanSubpath === 'local-agents/refresh') {
      return localAgents.localAgentsEndpoint('refresh', { signal })
    }
    if (method === 'POST' && cleanSubpath === 'local-agents/custom') {
      return localAgents.localAgentsEndpoint('add-custom', body ?? {})
    }
    const localCustomMatch = /^local-agents\/custom\/([^/]+)$/.exec(cleanSubpath)
    if (localCustomMatch && method === 'DELETE') {
      return localAgents.localAgentsEndpoint('remove-custom', { id: decodePathParam(localCustomMatch[1]) })
    }
    if (method === 'POST' && cleanSubpath === 'local-agents/profiles') {
      return localAgents.localAgentsEndpoint('add-profile', body ?? {})
    }
    const localProfileMatch = /^local-agents\/profiles\/([^/]+)$/.exec(cleanSubpath)
    if (localProfileMatch && method === 'DELETE') {
      return localAgents.localAgentsEndpoint('remove-profile', { route: decodePathParam(localProfileMatch[1]) })
    }
    return undefined
  }

  return { handleHttpRequest }
}
