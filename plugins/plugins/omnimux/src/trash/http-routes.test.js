import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { registerAssetTrashRoutes } from './http-routes.js'
import { createAssetTrashService } from './store.js'

function createFakeServer() {
  const routes = []
  return {
    routes,
    register(route) {
      if (route.kind === 'prefix' && route.path.endsWith('/')) {
        throw new Error(`prefix route must not end with trailing slash: ${route.path}`)
      }
      routes.push(route)
      return () => {
        const idx = routes.indexOf(route)
        if (idx >= 0) routes.splice(idx, 1)
      }
    },
    async dispatch({ method = 'GET', url, headers = {}, body, rawBody }) {
      const pathname = new URL(url, 'http://127.0.0.1').pathname
      const route = routes.find((r) => (
        r.kind === 'exact'
          ? r.path === pathname
          : (pathname === r.path || pathname.startsWith(`${r.path}/`))
      ))
      assert.ok(route, `route not registered for ${pathname}`)
      const payload = rawBody !== undefined ? rawBody : (body === undefined ? '' : JSON.stringify(body))
      const req = Readable.from(payload ? [Buffer.from(payload)] : [])
      req.method = method
      req.url = url
      req.headers = {
        host: '127.0.0.1:3000',
        origin: 'http://127.0.0.1:3000',
        'content-type': 'application/json',
        ...headers,
      }
      req.socket = { remoteAddress: '127.0.0.1' }
      let status = 200
      let resHeaders = {}
      const chunks = []
      const res = {
        writableEnded: false,
        writeHead(code, h = {}) { status = code; resHeaders = h },
        end(data) {
          if (data) chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(String(data)))
          this.writableEnded = true
        },
      }
      await route.handler(req, res, undefined)
      const raw = Buffer.concat(chunks).toString('utf8')
      let json = null
      try { json = raw ? JSON.parse(raw) : null } catch { /* ignore */ }
      return { status, headers: resHeaders, body: json }
    },
  }
}

describe('AssetTrash HTTP routes', () => {
  it('enforces local-write origin guard and supports full CRUD/settings/restore/empty flow', async () => {
    const root = mkdtempSync(join(tmpdir(), 'omnimux-trash-http-'))
    try {
      const trash = createAssetTrashService({ home: root })
      const server = createFakeServer()
      const dispose = registerAssetTrashRoutes(server, {
        assetTrash: trash,
        getConnection: () => ({ requestRejection: () => undefined }),
      })

      const crossOrigin = await server.dispatch({
        method: 'PUT',
        url: '/omnimux/trash/settings',
        headers: { origin: 'https://evil.example' },
        body: { retentionDays: 7 },
      })
      assert.equal(crossOrigin.status, 403)

      // Capitalized Origin header bypasses lowercase-only host check and exercises guardWrite directly.
      const capCrossOrigin = await server.dispatch({
        method: 'PUT',
        url: '/omnimux/trash/settings',
        headers: { origin: undefined, Origin: 'https://evil.example' },
        body: { retentionDays: 7 },
      })
      assert.equal(capCrossOrigin.status, 403)

      const capSameSite = await server.dispatch({
        method: 'PUT',
        url: '/omnimux/trash/settings',
        headers: { 'Sec-Fetch-Site': 'same-site' },
        body: { retentionDays: 7 },
      })
      assert.equal(capSameSite.status, 403)

      const updated = await server.dispatch({
        method: 'PUT',
        url: '/omnimux/trash/settings',
        body: { retentionDays: 14 },
      })
      assert.equal(updated.status, 200)
      assert.equal(updated.body.settings.retentionDays, 14)

      const badKind = await server.dispatch({
        method: 'POST',
        url: '/omnimux/trash/items',
        body: { kind: 'local_asset', title: 'Forbidden' },
      })
      assert.equal(badKind.status, 400)

      const added = await server.dispatch({
        method: 'POST',
        url: '/omnimux/trash/items',
        body: {
          kind: 'published_app',
          originalId: 'app_1',
          title: '脚本应用',
          payload: { appId: 'app_1', manifest: { appId: 'app_1', metadata: { name: '脚本应用' } } },
        },
      })
      assert.equal(added.status, 200)
      const id = added.body.item.id

      const listed = await server.dispatch({ method: 'GET', url: '/omnimux/trash' })
      assert.equal(listed.status, 200)
      assert.equal(listed.body.total, 1)

      const restored = await server.dispatch({ method: 'POST', url: `/omnimux/trash/${id}/restore` })
      assert.equal(restored.status, 200)
      assert.equal(restored.body.pendingAck, true)
      assert.equal(restored.body.clientAction.type, 'restore-published-app')
      assert.equal((await server.dispatch({ method: 'GET', url: '/omnimux/trash' })).body.total, 1)

      const acked = await server.dispatch({ method: 'POST', url: `/omnimux/trash/${id}/ack-restore` })
      assert.equal(acked.status, 200)
      assert.equal((await server.dispatch({ method: 'GET', url: '/omnimux/trash' })).body.total, 0)

      const badEncoding = await server.dispatch({ method: 'POST', url: '/omnimux/trash/%E0%A4%A/restore' })
      assert.equal(badEncoding.status, 400)
      assert.equal(badEncoding.body.error, 'invalid-id')

      const added2 = await server.dispatch({
        method: 'POST',
        url: '/omnimux/trash/items',
        body: {
          kind: 'published_app',
          originalId: 'app_2',
          title: '待清空应用',
          payload: { appId: 'app_2', manifest: { appId: 'app_2', metadata: { name: '待清空应用' } } },
        },
      })

      // Malformed JSON, array payload, or non-string kind MUST NOT silently empty Trash.
      const malformedEmpty = await server.dispatch({
        method: 'POST',
        url: '/omnimux/trash/empty',
        rawBody: '{"kind":"product"',
      })
      assert.equal(malformedEmpty.status, 400)
      const nonStringKind = await server.dispatch({
        method: 'POST',
        url: '/omnimux/trash/empty',
        body: { kind: 123 },
      })
      assert.equal(nonStringKind.status, 400)
      assert.equal((await server.dispatch({ method: 'GET', url: '/omnimux/trash' })).body.total, 1)

      const purged = await server.dispatch({ method: 'DELETE', url: `/omnimux/trash/${added2.body.item.id}` })
      assert.equal(purged.status, 200)

      const emptied = await server.dispatch({ method: 'POST', url: '/omnimux/trash/empty', body: {} })
      assert.equal(emptied.status, 200)
      assert.equal(emptied.body.purgedCount, 0)

      dispose()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
