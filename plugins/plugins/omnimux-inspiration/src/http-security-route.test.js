import assert from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from './index.js'
import { LOCAL_PREFIX } from './http-routes.js'
import { RIVAL_PREFIX } from './rival/rival-routes.js'

function makeReq({ method = 'GET', url, headers = {}, body } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from(payload === '' ? [] : [Buffer.from(payload, 'utf8')])
  req.method = method
  req.url = url
  req.headers = { host: '127.0.0.1:64245', ...(payload === '' ? {} : { 'content-type': 'application/json' }), ...headers }
  return req
}

function makeRes() {
  const state = { status: 0, headers: {}, body: '' }
  const res = new PassThrough()
  res.state = state
  res.writeHead = function writeHead(status, headers) {
    state.status = status
    state.headers = headers || {}
    return this
  }
  res.end = function end(chunk) {
    if (chunk !== undefined) state.body += chunk.toString()
    this.emit('finish')
    return this
  }
  res.json = () => {
    try { return state.body ? JSON.parse(state.body) : null } catch { return null }
  }
  return res
}

async function httpCall(route, options) {
  const req = makeReq(options)
  const res = makeRes()
  await route.handler(req, res, options?.peer)
  return { status: res.state.status, headers: res.state.headers, body: res.json() }
}

function bootPlugin(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'inspiration-security-route-'))
  if (options.seedRivalPost) {
    const rivalDir = join(root, 'omnimux', 'inspirations', 'rival-accounts')
    const postsDir = join(rivalDir, 'posts')
    mkdirSync(postsDir, { recursive: true })
    writeFileSync(join(rivalDir, 'accounts.json'), JSON.stringify({
      version: 1,
      items: [{
        id: 'acc_1',
        platform: 'tiktok',
        identity_kind: 'handle',
        identity_value: 'alice',
        handle: 'alice',
        nickname: 'Alice',
        status: 'active',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }],
    }))
    writeFileSync(join(postsDir, 'acc_1.json'), JSON.stringify({
      version: 1,
      account_id: 'acc_1',
      items: [{
        id: 'post_1',
        account_id: 'acc_1',
        platform: 'tiktok',
        external_id: 'ext_1',
        url: 'https://www.tiktok.com/@alice/video/1',
        title: 'Seeded rival post',
        done_at: null,
        created_at: '2026-01-01T00:00:00.000Z',
      }],
    }))
  }
  const previous = process.env.DSH_HOME
  process.env.DSH_HOME = root
  const routes = []
  const ctx = {
    get connection() {
      throw new Error('cannot access non-injected service: connection')
    },
    tools: { register() {}, get() { return undefined } },
    get(name) {
      if (name === 'connection') return options.connection
      return undefined
    },
    inject(deps, callback) {
      if (!deps.includes('webServer')) return
      callback({
        get connection() {
          throw new Error('cannot access non-injected service: connection')
        },
        webServer: { register(route) { routes.push(route); return () => {} } },
        get(name) { return name === 'connection' ? options.connection : undefined },
        effect: () => () => {},
      })
    },
    effect() {},
  }
  apply(ctx)
  const route = routes.find((entry) => entry.path === LOCAL_PREFIX)
  const hostRoute = routes.find((entry) => entry.path === '/omnimux/inspiration/host')
  assert.ok(route, 'inspiration prefix route must be registered')
  assert.ok(hostRoute, 'inspiration host prefix route must be registered')
  return {
    route,
    hostRoute,
    dispose() {
      if (previous === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previous
      rmSync(root, { recursive: true, force: true })
    },
  }
}

describe('inspiration route-level security boundary', () => {
  it('does not grant CORS to a browser OPTIONS preflight', async () => {
    const world = bootPlugin()
    try {
      const res = await httpCall(world.route, {
        method: 'OPTIONS',
        url: `${LOCAL_PREFIX}/import-url`,
        headers: { origin: 'http://127.0.0.1:5173' },
      })
      assert.equal(res.status, 204)
      assert.equal(res.headers['Access-Control-Allow-Origin'], undefined)
    } finally {
      world.dispose()
    }
  })

  it('rejects unallowlisted browser-extension origins and allows explicitly allowlisted ones', async () => {
    const world = bootPlugin()
    try {
      const deniedPreflight = await httpCall(world.route, {
        method: 'OPTIONS',
        url: `${LOCAL_PREFIX}/import-url`,
        headers: { origin: 'chrome-extension://abcdefghijklmnop' },
      })
      assert.equal(deniedPreflight.status, 204)
      assert.equal(deniedPreflight.headers['Access-Control-Allow-Origin'], undefined)

      const deniedWrite = await httpCall(world.route, {
        method: 'POST',
        url: LOCAL_PREFIX,
        headers: { origin: 'chrome-extension://abcdefghijklmnop' },
        body: { title: 'untrusted extension write' },
      })
      assert.equal(deniedWrite.status, 403)
      assert.deepEqual(deniedWrite.body, { error: 'not-local' })

      const prevAllowed = process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS
      process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS = 'chrome-extension://abcdefghijklmnop'
      try {
        const allowedPreflight = await httpCall(world.route, {
          method: 'OPTIONS',
          url: `${LOCAL_PREFIX}/import-url`,
          headers: { origin: 'chrome-extension://abcdefghijklmnop' },
        })
        assert.equal(allowedPreflight.status, 204)
        assert.equal(allowedPreflight.headers['Access-Control-Allow-Origin'], 'chrome-extension://abcdefghijklmnop')
      } finally {
        if (prevAllowed === undefined) delete process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS
        else process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS = prevAllowed
      }
    } finally {
      world.dispose()
    }
  })

  it('rejects foreign GET and same-site POST', async () => {
    const world = bootPlugin()
    try {
      const foreign = await httpCall(world.route, {
        url: LOCAL_PREFIX,
        headers: { origin: 'https://evil.example' },
      })
      assert.equal(foreign.status, 403)
      assert.deepEqual(foreign.body, { error: 'not-local' })

      const sameSite = await httpCall(world.route, {
        method: 'POST',
        url: `${LOCAL_PREFIX}/import-url`,
        headers: { origin: 'http://127.0.0.1:5173', 'sec-fetch-site': 'same-site' },
        body: { url: 'https://x.com/creator/status/1' },
      })
      assert.equal(sameSite.status, 403)
      assert.deepEqual(sameSite.body, { error: 'not-local' })
    } finally {
      world.dispose()
    }
  })

  it('mounts post-done on auth=required host prefix for DSH 0.2.3-alpha.2 peer while blocking anonymous/extension callers', async () => {
    const anonDoneUrl = `${RIVAL_PREFIX}/acc_1/posts/post_1/done`
    const hostDoneUrl = '/omnimux/inspiration/host/rival-accounts/acc_1/posts/post_1/done'

    // 1. DSH 0.2.3-alpha.2 runtime shape: no connection service, Host authenticates peer before invoking auth='required' handler.
    const dshWorld = bootPlugin({ seedRivalPost: true })
    const prevAllowed = process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS
    process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS = 'chrome-extension://abcdefghijklmnop'
    try {
      assert.equal(dshWorld.route.auth, 'anonymous')
      assert.equal(dshWorld.hostRoute.auth, 'required')

      // Missing peer AND missing connection on hostRoute -> fail-closed 503.
      for (const method of ['POST', 'DELETE']) {
        const res = await httpCall(dshWorld.hostRoute, { method, url: hostDoneUrl })
        assert.equal(res.status, 503)
        assert.equal(res.body.error, 'auth-unavailable')

        // Anonymous prefix NEVER allows post-done mutations even for same-origin or allowlisted extensions.
        const anonLocal = await httpCall(dshWorld.route, {
          method,
          url: anonDoneUrl,
          headers: { origin: 'http://127.0.0.1:64245' },
        })
        assert.equal(anonLocal.status, 403)
        assert.equal(anonLocal.body.error, 'host-route-required')

        const anonExt = await httpCall(dshWorld.route, {
          method,
          url: anonDoneUrl,
          headers: { origin: 'chrome-extension://abcdefghijklmnop' },
        })
        assert.equal(anonExt.status, 403)
        assert.equal(anonExt.headers['Access-Control-Allow-Origin'], undefined)

        // Extension origin on hostRoute is refused even if a peer object is passed.
        const hostExt = await httpCall(dshWorld.hostRoute, {
          method,
          url: hostDoneUrl,
          headers: { origin: 'chrome-extension://abcdefghijklmnop' },
          peer: { id: 'admitted-host-peer' },
        })
        assert.equal(hostExt.status, 403)
        assert.equal(hostExt.body.error, 'unauthorized')
        assert.equal(hostExt.headers['Access-Control-Allow-Origin'], undefined)
      }

      // Admitted Host peer without legacy connection.requestRejection succeeds (200 POST & DELETE).
      const peerPost = await httpCall(dshWorld.hostRoute, {
        method: 'POST',
        url: hostDoneUrl,
        headers: { origin: 'http://127.0.0.1:64245' },
        peer: { id: 'admitted-host-peer' },
      })
      assert.equal(peerPost.status, 200)
      assert.equal(typeof peerPost.body?.data?.done_at, 'string')

      const peerDelete = await httpCall(dshWorld.hostRoute, {
        method: 'DELETE',
        url: hostDoneUrl,
        headers: { origin: 'http://127.0.0.1:64245' },
        peer: { id: 'admitted-host-peer' },
      })
      assert.equal(peerDelete.status, 200)
      assert.equal(peerDelete.body?.data?.done_at, null)

      // Host prefix restricts methods and non-post-done routes cleanly.
      const wrongMethod = await httpCall(dshWorld.hostRoute, {
        method: 'GET',
        url: hostDoneUrl,
        headers: { origin: 'http://127.0.0.1:64245' },
        peer: { id: 'admitted-host-peer' },
      })
      assert.equal(wrongMethod.status, 405)

      const otherRoute = await httpCall(dshWorld.hostRoute, {
        method: 'GET',
        url: '/omnimux/inspiration/host/rival-accounts',
        headers: { origin: 'http://127.0.0.1:64245' },
        peer: { id: 'admitted-host-peer' },
      })
      assert.equal(otherRoute.status, 404)
    } finally {
      dshWorld.dispose()
    }

    // 2. Legacy connection.requestRejection fallback still enforces 401 and admits cookie session.
    const rejectWorld = bootPlugin({
      seedRivalPost: true,
      connection: { requestRejection: (req) => (req.headers.cookie === 'dsh=ok' ? undefined : 401) },
    })
    try {
      for (const method of ['POST', 'DELETE']) {
        const unauthRes = await httpCall(rejectWorld.hostRoute, { method, url: hostDoneUrl })
        assert.equal(unauthRes.status, 401)
        assert.equal(unauthRes.body.error, 'unauthorized')
      }

      const postRes = await httpCall(rejectWorld.hostRoute, {
        method: 'POST',
        url: hostDoneUrl,
        headers: { origin: 'http://127.0.0.1:64245', cookie: 'dsh=ok' },
      })
      assert.equal(postRes.status, 200)
      assert.equal(typeof postRes.body?.data?.done_at, 'string')

      const deleteRes = await httpCall(rejectWorld.hostRoute, {
        method: 'DELETE',
        url: hostDoneUrl,
        headers: { origin: 'http://127.0.0.1:64245', cookie: 'dsh=ok' },
      })
      assert.equal(deleteRes.status, 200)
      assert.equal(deleteRes.body?.data?.done_at, null)
    } finally {
      if (prevAllowed === undefined) delete process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS
      else process.env.OMNIMUX_ALLOWED_EXTENSION_ORIGINS = prevAllowed
      rejectWorld.dispose()
    }
  })
})
