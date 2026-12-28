import { randomUUID } from 'node:crypto'
import { NOT_HANDLED, decodePathParam } from './http/params.js'
import { handleRosterGet, handleRosterWrite } from './http/rosterRoutes.js'
import { handleTasksAndGovernanceGet, handleTasksAndGovernanceWrite } from './http/tasksAndGovernanceRoutes.js'
import { handleGroupGet, handleGroupWrite } from './http/groupRoutes.js'
import { handleMemoryGet, handleMemoryWrite } from './http/memoryRoutes.js'
import { handleLocalAgentsGet, handleLocalAgentsWrite } from './http/localAgentsRoutes.js'

export { decodePathParam }

const GET_HANDLERS = [
  handleRosterGet,
  handleTasksAndGovernanceGet,
  handleGroupGet,
  handleMemoryGet,
  handleLocalAgentsGet,
]

const WRITE_HANDLERS = [
  handleRosterWrite,
  handleTasksAndGovernanceWrite,
  handleGroupWrite,
  handleMemoryWrite,
  handleLocalAgentsWrite,
]

/** Create the host HTTP route dispatcher backed by runtime snapshot, actions, and domain services. */
export function createRuntimeHttpHandler({ snapshot, run, getRoomRelay, services }) {
  async function handleHttpRequest({ method, subpath, query = {}, body, signal } = {}) {
    const cleanSubpath = String(subpath ?? '').replace(/^\/+|\/+$/g, '')
    if (method === 'GET') {
      const ctx = { cleanSubpath, query, snapshot, signal, services }
      for (const handler of GET_HANDLERS) {
        const res = await handler(ctx)
        if (res !== NOT_HANDLED) return res
      }
      return undefined
    }

    const requestId = body?.requestId ?? `http-${randomUUID()}`
    const roomRelay = getRoomRelay()
    const ctx = { method, cleanSubpath, body, requestId, signal, run, roomRelay, services }
    for (const handler of WRITE_HANDLERS) {
      const res = await handler(ctx)
      if (res !== NOT_HANDLED) return res
    }
    return undefined
  }

  return { handleHttpRequest }
}
