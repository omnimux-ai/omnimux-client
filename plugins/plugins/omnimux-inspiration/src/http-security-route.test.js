import assert from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { apply } from './index.js'
import {
  LOCAL_PREFIX,
  authorizeExtensionInspirationRequest,
} from './http-routes.js'
import { RIVAL_PREFIX } from './rival/rival-routes.js'

function makeReq({ method = 'GET', url, headers = {}, body, remoteAddress = '127.0.0.1' } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from(payload === '' ? [] : [Buffer.from(payload, 'utf8')])
  req.method = method
  req.url = url
  req.socket = { remoteAddress }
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
  res.on('data', (chunk) => {
    state.body += chunk.toString()
  })
  res.json = () => {
    try { return state.body ? JSON.parse(state.body) : null } catch { return null }
  }
  return res
}

async function httpCall(route, options) {
  const req = makeReq(options)
  const res = makeRes()
  await route.handler(req, res, options?.peer)
  if (!res.writableEnded) {
    await new Promise((resolve) => {
      res.once('finish', resolve)
      res.once('close', resolve)
      setTimeout(resolve, 100)
    })
  }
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
  const authListeners = []
  const ctx = {
    get connection() {
      throw new Error('cannot access non-injected service: connection')
    },
    tools: { register() {}, get() { return undefined } },
    get(name) {
      if (name === 'connection') return options.connection
      return undefined
    },
    on(event, listener) {
      if (event === 'webserver/authorize') authListeners.push(listener)
      return () => {}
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
    root,
    route,
    hostRoute,
    authListeners,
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
      assert.equal(typeof dshWorld.route.auth, 'function')
      assert.equal(
        dshWorld.route.auth({
          method: 'GET',
          url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}`),
          headers: { host: '127.0.0.1:64245' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        'required',
      )
      assert.equal(
        dshWorld.route.auth({
          method: 'POST',
          url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}/import-url`),
          headers: { host: '127.0.0.1:64245' },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        'required',
      )
      assert.equal(
        dshWorld.route.auth({
          method: 'POST',
          url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}/import-url`),
          headers: {
            host: '127.0.0.1:64245',
            origin: 'chrome-extension://abcdefghijklmnop',
          },
          socket: { remoteAddress: '127.0.0.1' },
        }),
        'anonymous',
      )
      assert.equal(
        dshWorld.route.auth({
          method: 'POST',
          url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}/import-url`),
          headers: {
            host: '127.0.0.1:64245',
            origin: 'chrome-extension://abcdefghijklmnop',
          },
          socket: { remoteAddress: '192.168.1.50' },
        }),
        'required',
      )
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

  it('rejects unauthenticated requests omitting Origin/Referer and non-loopback extension bridge attempts (#608)', async () => {
    const token = 'paired-bridge-token-0123456789abcdef'
    const extOrigin = 'chrome-extension://pairedextensionid1234'

    // 1. Missing connection & no peer -> fail-closed 503 on all reads, mutations, and media streams
    const noAuthWorld = bootPlugin()
    try {
      const mediaDir = join(noAuthWorld.root, 'omnimux', 'inspirations', 'media', 'covers')
      mkdirSync(mediaDir, { recursive: true })
      writeFileSync(join(mediaDir, 'sample.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
      writeFileSync(join(noAuthWorld.root, 'ext-bridge-token'), `${token}\n`, { mode: 0o600 })
      writeFileSync(join(noAuthWorld.root, 'ext-allowed-origins.json'), JSON.stringify([extOrigin]), { mode: 0o600 })

      for (const req of [
        { method: 'GET', url: LOCAL_PREFIX },
        { method: 'GET', url: `${LOCAL_PREFIX}/insp_missing` },
        { method: 'GET', url: `${LOCAL_PREFIX}/media/covers/sample.jpg` },
        { method: 'POST', url: LOCAL_PREFIX, body: { title: 'anon' } },
        { method: 'POST', url: `${LOCAL_PREFIX}/import-url`, body: { url: 'https://x.com/a/status/1' } },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/analyze`, body: { scope: 'post' } },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/translate`, body: { target_lang: 'zh' } },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/share`, body: {} },
        { method: 'POST', url: `${LOCAL_PREFIX}/batch-delete`, body: { ids: ['insp_1'] } },
        { method: 'DELETE', url: `${LOCAL_PREFIX}/insp_1` },
      ]) {
        const res = await httpCall(noAuthWorld.route, req)
        assert.equal(res.status, 503, `${req.method} ${req.url} without session/token must fail-closed 503`)
      }

      // Non-loopback LAN client with valid bridge token or allowlisted extension origin MUST be refused
      const lanWithToken = await httpCall(noAuthWorld.route, {
        method: 'POST',
        url: `${LOCAL_PREFIX}/import-url`,
        remoteAddress: '192.168.1.50',
        headers: { 'x-omnimux-bridge-token': token },
        body: { url: 'https://x.com/a/status/1' },
      })
      assert.equal(lanWithToken.status, 503)

      const lanWithOriginAndToken = await httpCall(noAuthWorld.route, {
        method: 'POST',
        url: LOCAL_PREFIX,
        remoteAddress: '192.168.1.50',
        headers: { origin: extOrigin, 'x-omnimux-bridge-token': token },
        body: { title: 'LAN spoof' },
      })
      assert.equal(lanWithOriginAndToken.status, 403)

      // Loopback extension token/origin MUST NOT unlock Host-only reads, media streams, analyze, translate, share, or delete
      for (const req of [
        { method: 'GET', url: LOCAL_PREFIX, headers: { 'x-omnimux-bridge-token': token } },
        { method: 'GET', url: `${LOCAL_PREFIX}/media/covers/sample.jpg`, headers: { 'x-omnimux-bridge-token': token } },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/analyze`, headers: { origin: extOrigin, 'x-omnimux-bridge-token': token }, body: {} },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/translate`, headers: { origin: extOrigin, 'x-omnimux-bridge-token': token }, body: {} },
        { method: 'POST', url: `${LOCAL_PREFIX}/insp_1/share`, headers: { origin: extOrigin, 'x-omnimux-bridge-token': token }, body: {} },
        { method: 'DELETE', url: `${LOCAL_PREFIX}/insp_1`, headers: { origin: extOrigin, 'x-omnimux-bridge-token': token } },
      ]) {
        const res = await httpCall(noAuthWorld.route, req)
        assert.ok([401, 403, 503].includes(res.status), `extension must not access ${req.method} ${req.url} (got ${res.status})`)
      }

      // Loopback (127.0.0.1, ::1, ::ffff:127.0.0.1) + valid bridge token succeeds on bridge POST endpoints
      for (const remoteAddress of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) {
        const created = await httpCall(noAuthWorld.route, {
          method: 'POST',
          url: LOCAL_PREFIX,
          remoteAddress,
          headers: { origin: extOrigin, 'x-omnimux-bridge-token': token },
          body: { title: `Paired ${remoteAddress}` },
        })
        assert.equal(created.status, 201, `expected 201 for loopback ${remoteAddress}`)
      }

      // Loopback without Origin/Referer still succeeds when valid X-OmniMux-Bridge-Token is supplied
      const tokenOnlyBridge = await httpCall(noAuthWorld.route, {
        method: 'POST',
        url: LOCAL_PREFIX,
        remoteAddress: '127.0.0.1',
        headers: { 'x-omnimux-bridge-token': token },
        body: { title: 'Loopback token-only bridge write' },
      })
      assert.equal(tokenOnlyBridge.status, 201)
    } finally {
      noAuthWorld.dispose()
    }

    // 2. Rejecting connection returns 401 for unauthenticated callers and admits valid Host session + peer
    const authWorld = bootPlugin({
      connection: { requestRejection: (req) => (req.headers.cookie === 'dsh=valid' ? undefined : 401) },
    })
    try {
      const mediaDir = join(authWorld.root, 'omnimux', 'inspirations', 'media', 'covers')
      mkdirSync(mediaDir, { recursive: true })
      writeFileSync(join(mediaDir, 'sample.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0]))
      writeFileSync(join(authWorld.root, 'ext-bridge-token'), `${token}\n`, { mode: 0o600 })

      const unauthRead = await httpCall(authWorld.route, { method: 'GET', url: LOCAL_PREFIX })
      assert.equal(unauthRead.status, 401)
      const unauthMedia = await httpCall(authWorld.route, { method: 'GET', url: `${LOCAL_PREFIX}/media/covers/sample.jpg` })
      assert.equal(unauthMedia.status, 401)
      const unauthPost = await httpCall(authWorld.route, { method: 'POST', url: LOCAL_PREFIX, body: { title: 'no-auth' } })
      assert.equal(unauthPost.status, 401)

      // Host cookie session succeeds on read, write, media, and delete
      const hostCreate = await httpCall(authWorld.route, {
        method: 'POST',
        url: LOCAL_PREFIX,
        headers: { origin: 'http://127.0.0.1:64245', cookie: 'dsh=valid' },
        body: { title: 'Host session item' },
      })
      assert.equal(hostCreate.status, 201)
      const itemId = hostCreate.body.data.id

      const hostRead = await httpCall(authWorld.route, {
        method: 'GET',
        url: LOCAL_PREFIX,
        headers: { cookie: 'dsh=valid' },
      })
      assert.equal(hostRead.status, 200)
      assert.equal(hostRead.body.data.items.length, 1)

      const hostMedia = await httpCall(authWorld.route, {
        method: 'GET',
        url: `${LOCAL_PREFIX}/media/covers/sample.jpg`,
        headers: { cookie: 'dsh=valid' },
      })
      assert.equal(hostMedia.status, 200)

      const hostDelete = await httpCall(authWorld.route, {
        method: 'DELETE',
        url: `${LOCAL_PREFIX}/${itemId}`,
        headers: { origin: 'http://127.0.0.1:64245', cookie: 'dsh=valid' },
      })
      assert.equal(hostDelete.status, 200)

      // DSH 0.2.3+ webserver/authorize hook admits paired loopback extension and denies non-loopback
      assert.equal(
        authorizeExtensionInspirationRequest(
          {
            method: 'POST',
            url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}/import-url`),
            headers: new Headers({
              host: '127.0.0.1:64245',
              origin: extOrigin,
              'x-omnimux-bridge-token': token,
            }),
            socket: { remoteAddress: '127.0.0.1' },
          },
          'anonymous',
          { dshHome: authWorld.root },
        )?.kind,
        'allow',
      )
      assert.deepEqual(
        authorizeExtensionInspirationRequest(
          {
            method: 'POST',
            url: new URL(`http://127.0.0.1:64245${LOCAL_PREFIX}/import-url`),
            headers: new Headers({
              host: '127.0.0.1:64245',
              origin: extOrigin,
              'x-omnimux-bridge-token': token,
            }),
            socket: { remoteAddress: '192.168.1.50' },
          },
          'anonymous',
          { dshHome: authWorld.root },
        ),
        { kind: 'deny', status: 403 },
      )
    } finally {
      authWorld.dispose()
    }
  })
})
