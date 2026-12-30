/**
 * Authenticated HTTP routes for the Hub unified local Asset Trash.
 *
 *   GET    /omnimux/trash
 *   GET    /omnimux/trash/settings
 *   PUT    /omnimux/trash/settings
 *   POST   /omnimux/trash/items          (client-side published_app moves)
 *   POST   /omnimux/trash/empty
 *   POST   /omnimux/trash/:id/restore
 *   DELETE /omnimux/trash/:id
 *   GET    /omnimux/trash/:id/preview
 */
import * as fsp from 'node:fs/promises'
import { assertLocalWrite } from '../http/local-origin.js'
import { readJsonBody, requestRejection, sendJson } from '../http/server.js'
import { TrashError } from './store.js'

const TRASH_EXACT = '/omnimux/trash'
const TRASH_SETTINGS = '/omnimux/trash/settings'
const TRASH_ITEMS = '/omnimux/trash/items'
const TRASH_EMPTY = '/omnimux/trash/empty'
const TRASH_PREFIX = '/omnimux/trash'
const RESTORE_RE = /^\/omnimux\/trash\/([^/]+)\/restore$/
const PREVIEW_RE = /^\/omnimux\/trash\/([^/]+)\/preview$/
const ITEM_RE = /^\/omnimux\/trash\/([^/]+)$/

const RESPONSE_HEADERS = Object.freeze({
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
})

function json(res, status, data) {
  sendJson(res, status, data, { skipIfEnded: true, headers: RESPONSE_HEADERS })
}

function parseUrl(req) {
  try {
    return new URL(req.url || TRASH_EXACT, 'http://127.0.0.1')
  } catch {
    return null
  }
}

function handleError(res, error) {
  if (error instanceof TrashError) {
    json(res, error.status || 400, { ok: false, error: error.code, message: error.message })
    return
  }
  const code = typeof error?.code === 'string' ? error.code : 'internal'
  const status = typeof error?.status === 'number' && error.status >= 400 && error.status < 600 ? error.status : 500
  json(res, status, { ok: false, error: code, message: error?.message || 'trash operation failed' })
}

function guardWrite(req, res) {
  try {
    assertLocalWrite(req, { rejectSameSite: true })
    return true
  } catch {
    json(res, 403, { ok: false, error: 'not-local', message: 'cross-origin write refused' })
    return false
  }
}

/**
 * Register all unified trash routes on `webServer`.
 * @param {{ register: Function }} webServer
 * @param {{ assetTrash: ReturnType<import('./store.js').createAssetTrashService>, getConnection: () => unknown }} deps
 */
export function registerAssetTrashRoutes(webServer, { assetTrash, getConnection }) {
  if (!webServer || typeof webServer.register !== 'function' || !assetTrash) {
    return () => {}
  }
  const disposers = []

  const exactHandler = (pathName) => async (req, res, peer) => {
    const rejection = requestRejection(req, getConnection, peer)
    if (rejection !== undefined) {
      json(res, rejection, { ok: false, error: 'request-denied' })
      return
    }
    const parsed = parseUrl(req)
    if (!parsed) {
      json(res, 400, { ok: false, error: 'invalid-url' })
      return
    }
    try {
      if (pathName === TRASH_EXACT) {
        if (req.method !== 'GET') {
          json(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        const kind = parsed.searchParams.get('kind') || undefined
        const q = parsed.searchParams.get('q') || undefined
        const result = await assetTrash.list({ kind, q })
        json(res, 200, { ok: true, ...result })
        return
      }
      if (pathName === TRASH_SETTINGS) {
        if (req.method === 'GET') {
          const result = await assetTrash.getSettings()
          json(res, 200, { ok: true, ...result })
          return
        }
        if (req.method === 'PUT') {
          if (!guardWrite(req, res)) return
          const body = await readJsonBody(req)
          const result = await assetTrash.updateSettings({ retentionDays: body?.retentionDays })
          json(res, 200, { ok: true, ...result })
          return
        }
        json(res, 405, { ok: false, error: 'method-not-allowed' })
        return
      }
      if (pathName === TRASH_ITEMS) {
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        if (!guardWrite(req, res)) return
        const body = await readJsonBody(req)
        if (body?.kind !== 'published_app') {
          json(res, 400, { ok: false, error: 'invalid-kind', message: 'client endpoint accepts published_app only' })
          return
        }
        const appId = typeof body.originalId === 'string' && body.originalId.trim()
          ? body.originalId.trim()
          : (typeof body.payload?.appId === 'string' ? body.payload.appId.trim() : '')
        const manifest = body.payload?.manifest
        if (!appId || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
          json(res, 400, { ok: false, error: 'invalid-payload', message: 'appId and manifest object are required' })
          return
        }
        const result = await assetTrash.moveToTrash({
          kind: 'published_app',
          sourcePlugin: 'omnimux-workflow',
          originalId: appId,
          title: typeof body.title === 'string' ? body.title : appId,
          subtitle: typeof body.subtitle === 'string' ? body.subtitle : '',
          category: typeof body.category === 'string' ? body.category : '',
          previewDataUrl: typeof body.previewDataUrl === 'string' ? body.previewDataUrl : undefined,
          payload: { appId, manifest },
        })
        json(res, 200, { ok: true, ...result })
        return
      }
      if (pathName === TRASH_EMPTY) {
        if (req.method !== 'POST') {
          json(res, 405, { ok: false, error: 'method-not-allowed' })
          return
        }
        if (!guardWrite(req, res)) return
        const body = await readJsonBody(req).catch(() => ({}))
        const kind = typeof body?.kind === 'string' ? body.kind : undefined
        const result = await assetTrash.empty({ kind })
        json(res, 200, { ok: true, ...result })
      }
    } catch (error) {
      handleError(res, error)
    }
  }

  disposers.push(webServer.register({
    kind: 'prefix',
    path: TRASH_PREFIX,
    auth: 'required',
    handler: async (req, res, peer) => {
      const rejection = requestRejection(req, getConnection, peer)
      if (rejection !== undefined) {
        json(res, rejection, { ok: false, error: 'request-denied' })
        return
      }
      const parsed = parseUrl(req)
      if (!parsed) {
        json(res, 400, { ok: false, error: 'invalid-url' })
        return
      }
      if (
        parsed.pathname === TRASH_EXACT
        || parsed.pathname === TRASH_SETTINGS
        || parsed.pathname === TRASH_ITEMS
        || parsed.pathname === TRASH_EMPTY
      ) {
        await exactHandler(parsed.pathname)(req, res, peer)
        return
      }
      try {
        const restoreMatch = RESTORE_RE.exec(parsed.pathname)
        if (restoreMatch) {
          if (req.method !== 'POST') {
            json(res, 405, { ok: false, error: 'method-not-allowed' })
            return
          }
          if (!guardWrite(req, res)) return
          const id = decodeURIComponent(restoreMatch[1])
          const result = await assetTrash.restore(id)
          json(res, 200, result)
          return
        }

        const previewMatch = PREVIEW_RE.exec(parsed.pathname)
        if (previewMatch) {
          if (req.method !== 'GET') {
            json(res, 405, { ok: false, error: 'method-not-allowed' })
            return
          }
          const id = decodeURIComponent(previewMatch[1])
          const preview = await assetTrash.resolvePreview(id)
          if (!preview) {
            json(res, 404, { ok: false, error: 'not-found' })
            return
          }
          const bytes = await fsp.readFile(preview.path)
          res.writeHead(200, {
            ...RESPONSE_HEADERS,
            'content-type': preview.mime,
            'content-length': String(bytes.length),
          })
          res.end(bytes)
          return
        }

        const itemMatch = ITEM_RE.exec(parsed.pathname)
        if (itemMatch) {
          const id = decodeURIComponent(itemMatch[1])
          if (id === 'settings' || id === 'items' || id === 'empty') {
            json(res, 404, { ok: false, error: 'not-found' })
            return
          }
          if (req.method !== 'DELETE') {
            json(res, 405, { ok: false, error: 'method-not-allowed' })
            return
          }
          if (!guardWrite(req, res)) return
          const result = await assetTrash.purge(id)
          json(res, 200, result)
          return
        }

        json(res, 404, { ok: false, error: 'not-found' })
      } catch (error) {
        handleError(res, error)
      }
    },
  }))

  return () => {
    for (const dispose of disposers) {
      try { dispose?.() } catch (err) {
        console.debug('[omnimux-trash] route dispose warning:', err?.message || err)
      }
    }
  }
}
