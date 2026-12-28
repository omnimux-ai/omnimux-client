import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WorkshopQueryRequest } from './types.js'
import { sendJson } from './local-api-http.js'
import { RequestGuard, WORKSHOP_READ_METHODS } from './workshop-request-guard.js'
import type { WorkshopReadAuthorization, WorkshopReadMethod } from './workshop-request-guard.js'
import { WorkshopReadError } from './workshop-store.js'
import { WorkshopQueryError } from './workshop-query.js'
import type { WorkshopDetailRequest } from './workshop-sources.js'

export interface WorkshopApiHost {
  workshopCapabilities(req: IncomingMessage, peer?: unknown): Promise<unknown>
  workshopInventory(req: IncomingMessage, peer?: unknown): Promise<unknown>
  workshopQuery(req: IncomingMessage, request: WorkshopQueryRequest, peer?: unknown): Promise<unknown>
  workshopDetail(req: IncomingMessage, request: WorkshopDetailRequest, peer?: unknown): Promise<unknown>
}

/** Fixed, GET-only methods: authentication and scope checks precede payload decoding. */
export async function handleWorkshopApi(
  req: IncomingMessage,
  res: ServerResponse,
  method: WorkshopReadMethod,
  host: WorkshopApiHost,
  authorization: WorkshopReadAuthorization,
  peer?: unknown,
): Promise<void> {
  try {
    await new RequestGuard(authorization).authorizeHeaders(req, method, peer)
    if (!WORKSHOP_READ_METHODS.includes(method)) throw new WorkshopReadError('INVALID_REQUEST', 400)
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (
      (req.url?.length || 0) > 8192 ||
      [...url.searchParams.keys()].some((key) => key !== 'request') ||
      url.searchParams.getAll('request').length > 1
    ) {
      throw new WorkshopReadError('INVALID_REQUEST', 400)
    }

    const raw = url.searchParams.get('request')
    let result: unknown
    if (method === 'workshopCapabilities' || method === 'workshopInventory') {
      if (raw !== null) throw new WorkshopReadError('INVALID_REQUEST', 400)
      result = await host[method](req, peer)
    } else {
      if (!raw) throw new WorkshopReadError('INVALID_REQUEST', 400)
      let input: unknown
      try {
        input = JSON.parse(raw)
      } catch {
        throw new WorkshopReadError('INVALID_REQUEST', 400)
      }
      result =
        method === 'workshopQuery'
          ? await host.workshopQuery(req, input as WorkshopQueryRequest, peer)
          : await host.workshopDetail(req, input as WorkshopDetailRequest, peer)
    }
    res.setHeader('cache-control', 'no-store')
    return sendJson(res, 200, { ok: true, ...(result as object) })
  } catch (error) {
    const isWorkshopError = error instanceof WorkshopReadError || error instanceof WorkshopQueryError
    const code = isWorkshopError ? error.code : 'CAPABILITY_UNAVAILABLE'
    let status = 503
    if (error instanceof WorkshopReadError) {
      status = error.status
    } else if (code === 'INVALID_REQUEST') {
      status = 400
    } else if (code === 'CURSOR_EXPIRED') {
      status = 409
    }
    res.setHeader('cache-control', 'no-store')
    return sendJson(res, status, { ok: false, code, error: code, retryable: status >= 500 })
  }
}
