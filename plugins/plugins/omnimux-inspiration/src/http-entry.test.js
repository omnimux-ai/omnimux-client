/**
 * HTTP-entry integration gate.
 *
 * Every other 对标账号 test drives `createRivalDispatcher` (or the service)
 * directly, which is exactly the blind spot that let a broken HTTP entry ship:
 * the dispatcher, the agent tools, and the client were all correct while
 * nothing routed a real request to them. This file therefore exercises
 * `apply(ctx)` — the production assembly — through the handler the plugin
 * registers on `webServer`, and asserts what an HTTP client actually receives.
 *
 * Layer under test:
 *   apply(ctx) → webServer prefix handler → dispatcher.dispatch
 *                                          ├── rival prefix  → rival dispatcher
 *                                          └── everything else → inspiration routes
 *
 * Offline: the only outbound seam is the hub's `omnimux_social_data` tool, which
 * is replaced by a counting stub, and the suite runs under `deny-network.mjs`.
 */

import assert from 'node:assert/strict'
import { PassThrough, Readable } from 'node:stream'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { apply } from './index.js'
import { confirmCreationDraftBasis, createEmptyCreationDraft } from './creation-draft.js'
import { LOCAL_PREFIX } from './http-routes.js'
import { createLocalStore } from './local-store.js'
import { resolveInspirationPaths } from './paths.js'
import { createRivalAccountsStore } from './rival/rival-accounts-store.js'
import { resolveRivalPaths } from './rival/rival-paths.js'
import { RIVAL_BOUNDARY, RIVAL_PREFIX } from './rival/rival-routes.js'

const USER_FIXTURE = {
  channel_id: 'UCabcdefghijklmnopqrstuv',
  nickname: 'Rival One',
  follower_count: 12_000,
  signature: 'cooking shorts',
}
const POSTS_FIXTURE = {
  items: [
    { id: '7321234567890123456', short_code: '7321234567890123456', desc: 'kitchen hack', play_count: 5000, digg_count: 400, comment_count: 30, share_count: 10, create_time: 1_700_000_000 },
  ],
}
const ACCOUNT_URL = 'https://www.youtube.com/@foo'

/** A `{ kind: 'prefix' }` route registered by `apply` through `mountHttp`. */
const registrations = []
/** Cloud-seam calls the stub served; the real network is denied by `deny-network.mjs`. */
const cloudCalls = []
const sandboxes = []

let savedDshHome = null

before(() => {
  savedDshHome = process.env.DSH_HOME
})

after(() => {
  if (savedDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = savedDshHome
})

beforeEach(() => {
  registrations.length = 0
  cloudCalls.length = 0
})

afterEach(() => {
  while (sandboxes.length > 0) rmSync(sandboxes.pop(), { recursive: true, force: true })
})

/**
 * The hub's social-data tool, replaced: every call is recorded so a test can
 * prove the cloud was never touched outside the stubbed seam.
 */
function makeCloudTool() {
  return {
    async fetch(args) {
      cloudCalls.push({ platform: args.platform, capability: args.capability, id: args.id })
      if (args.capability === 'user') {
        return { platform: args.platform, capability: 'user', field: 'channel_id', value: args.id, data: USER_FIXTURE }
      }
      return { platform: args.platform, capability: 'posts', field: 'channel_id', value: args.id, data: POSTS_FIXTURE }
    },
  }
}

/**
 * Boot the plugin exactly as the host does, against a throwaway `DSH_HOME`.
 *
 * The context shape mirrors the cordis one the host calls `apply` with:
 * `ctx.tools` for tool registration, `ctx.inject` for the async `webServer`
 * dependency, and `ctx.effect` for teardown. `ctx.get` is the hub seam; a test
 * passes the capability it wants the hub to have exposed (`inspirationShare`).
 * @param {{ capability?: Record<string, unknown>, socialTool?: { fetch: Function } }} [options]
 */
function bootPlugin(options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'inspiration-http-entry-'))
  sandboxes.push(root)
  // `apply` resolves the library and rival paths from `DSH_HOME` at mount time,
  // so pointing it at the sandbox is what keeps this test off the real library.
  process.env.DSH_HOME = root

  const registeredTools = []
  const effects = []
  const injects = []
  const connection = options.connection === undefined ? { requestRejection: () => undefined } : options.connection
  const ctx = {
    tools: {
      register(tool) {
        registeredTools.push(tool)
      },
    },
    get(capability) {
      if (capability === 'socialData') return options.socialTool || makeCloudTool()
      if (capability === 'connection') return connection
      return capability === 'inspirationShare' ? options.capability : undefined
    },
    inject(deps, callback) {
      injects.push({ deps, callback })
    },
    effect(callback, label) {
      effects.push({ callback, label })
    },
  }
  apply(ctx)

  const webServer = {
    register(route) {
      registrations.push(route)
      return () => {
        const index = registrations.indexOf(route)
        if (index >= 0) registrations.splice(index, 1)
      }
    },
  }
  // The host hands the resolved `webServer` back with the same `effect` seat the
  // outer context has, which is what the plugin registers its HTTP teardown on.
  for (const injected of injects) {
    injected.callback({
      webServer,
      get: (capability) => (capability === 'connection' ? connection : undefined),
      effect: (callback, label) => effects.push({ callback, label }),
    })
  }

  const prefixRoutes = registrations.filter((route) => route.path === LOCAL_PREFIX)
  assert.equal(
    prefixRoutes.length,
    1,
    `expected exactly one ${LOCAL_PREFIX} prefix route; the rival module must not register a second one`,
  )

  return { root, effects, registeredTools, route: prefixRoutes[0], prefixRoutes }
}

/**
 * @param {{ method?: string, url: string, headers?: Record<string, string>, body?: unknown, remoteAddress?: string }} request
 */
function makeReq({ method = 'GET', url, headers = {}, body, remoteAddress = '127.0.0.1' }) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from(payload === '' ? [] : [Buffer.from(payload, 'utf8')])
  req.method = method
  req.url = url
  req.socket = { remoteAddress }
  req.headers = { host: '127.0.0.1', ...(payload === '' ? {} : { 'content-type': 'application/json' }), ...headers }
  return req
}

function makeRes() {
  const state = { status: 0, headers: null, body: '' }
  const pass = new PassThrough()
  pass.state = state
  pass.writeHead = function (status, headers) {
    state.status = status
    state.headers = headers ? Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])) : {}
    return this
  }
  pass.json = function () {
    try {
      return state.body ? JSON.parse(state.body) : null
    } catch {
      return null
    }
  }
  pass.on('data', (chunk) => {
    state.body += chunk.toString('utf8')
  })
  return pass
}

/** Send one request through the prefix handler the plugin registered. */
async function httpCall(route, { method = 'GET', url, headers = {}, body } = {}) {
  const req = makeReq({ method, url, headers, body })
  const res = makeRes()
  await route.handler(req, res)
  if (!res.writableEnded) {
    await new Promise((resolve) => {
      res.once('finish', resolve)
      res.once('close', resolve)
      // Safety timeout in test
      setTimeout(resolve, 100)
    })
  }
  return { status: res.state.status, headers: res.state.headers, body: res.json(), raw: res.state.body }
}

describe('HTTP entry: import request cancellation', () => {
  const importPath = `${LOCAL_PREFIX}/import-url`
  const importBody = { url: 'https://x.com/creator/status/2111569272732553535', auto_analyze: false }

  function pendingImport() {
    let started
    let release
    let signal
    const entered = new Promise((resolve) => { started = resolve })
    const world = bootPlugin({ socialTool: { async fetch(_args, execution) {
      signal = execution?.signal
      started()
      await new Promise((resolve) => { release = resolve })
      return { data: { text: '离线请求生命周期检查' } }
    } } })
    const req = makeReq({ method: 'POST', url: importPath, body: importBody })
    const res = makeRes()
    return { world, req, res, entered, release: () => release(), signal: () => signal }
  }

  function unfinishedRequest() {
    const req = new Readable({ read() {} })
    req.method = 'POST'
    req.url = importPath
    req.headers = { host: '127.0.0.1', 'content-type': 'application/json' }
    return req
  }

  async function finishesPromptly(handling) {
    let timer
    try {
      return await Promise.race([handling.then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), 500) })])
    } finally {
      clearTimeout(timer)
    }
  }

  it('validates a fully read request despite an unrelated cancelled req.signal', async () => {
    const world = bootPlugin()
    const req = makeReq({ method: 'POST', url: importPath, body: {} })
    const controller = new AbortController()
    controller.abort()
    req.signal = controller.signal
    const res = makeRes()
    await world.route.handler(req, res)
    assert.equal(res.state.status, 400)
    assert.equal(res.json().error, 'url is required')
    assert.equal(req.listenerCount('aborted'), 0)
    assert.equal(res.listenerCount('close'), 0)
  })

  it('refuses a request whose transport was already aborted', async () => {
    const world = bootPlugin()
    const req = makeReq({ method: 'POST', url: importPath, body: {} })
    req.aborted = true
    const res = makeRes()
    await world.route.handler(req, res)
    assert.equal(res.state.status, 499)
    assert.equal(res.json().error, 'aborted')
    assert.equal(req.listenerCount('aborted'), 0)
    assert.equal(res.listenerCount('close'), 0)
  })

  it('refuses an already aborted request without waiting for future body events', async () => {
    const world = bootPlugin()
    const req = unfinishedRequest()
    req.aborted = true
    const res = makeRes()
    const handling = world.route.handler(req, res)
    try {
      assert.equal(await finishesPromptly(handling), true, 'an aborted request must not wait for body end/error')
      assert.equal(res.state.status, 499)
      assert.equal(res.json().error, 'aborted')
      for (const event of ['data', 'end', 'error', 'aborted']) assert.equal(req.listenerCount(event), 0, event)
      assert.equal(res.listenerCount('close'), 0)
    } finally {
      req.push(null)
      await handling
      req.destroy()
    }
  })

  it('cancels an unfinished body when the response closes and removes body listeners', async () => {
    const world = bootPlugin()
    const req = unfinishedRequest()
    req.push('{"url":')
    const res = makeRes()
    const handling = world.route.handler(req, res)
    try {
      assert.ok(req.listenerCount('data') > 0, 'the handler must be waiting for upload data')
      res.emit('close')
      assert.equal(await finishesPromptly(handling), true, 'a closed response must release the unfinished body read')
      assert.equal(res.state.status, 499)
      assert.equal(res.json().error, 'aborted')
      for (const event of ['data', 'end', 'error', 'aborted']) assert.equal(req.listenerCount(event), 0, event)
      assert.equal(res.listenerCount('close'), 0)
    } finally {
      req.push(null)
      await handling
      req.destroy()
    }
  })

  it('cancels an in-flight synchronous import on a real request abort', async () => {
    const active = pendingImport()
    const handling = active.world.route.handler(active.req, active.res)
    await active.entered
    active.req.aborted = true
    active.req.emit('aborted')
    active.release()
    await handling
    assert.equal(active.signal()?.aborted, true)
    assert.equal(active.res.state.status, 499)
    assert.equal(active.res.json().error, 'aborted')
    assert.equal(active.req.listenerCount('aborted'), 0)
    assert.equal(active.res.listenerCount('close'), 0)
  })

  it('cancels an in-flight import when the response closes before completion', async () => {
    const active = pendingImport()
    const handling = active.world.route.handler(active.req, active.res)
    await active.entered
    assert.equal(active.res.writableEnded, false)
    active.res.emit('close')
    active.release()
    await handling
    assert.equal(active.signal()?.aborted, true)
    assert.equal(active.res.state.status, 499)
    assert.equal(active.req.listenerCount('aborted'), 0)
    assert.equal(active.res.listenerCount('close'), 0)
  })

  it('keeps normal request close and response end successful, then removes cancellation listeners', async () => {
    const active = pendingImport()
    const handling = active.world.route.handler(active.req, active.res)
    await active.entered
    active.req.emit('close')
    const abortedAfterRequestClose = active.signal()?.aborted
    active.release()
    await handling
    assert.equal(abortedAfterRequestClose, false)
    assert.equal(active.res.state.status, 200)
    assert.equal(active.res.writableEnded, true)
    active.res.emit('close')
    active.req.emit('aborted')
    assert.equal(active.signal()?.aborted, false)
    assert.equal(active.req.listenerCount('aborted'), 0)
    assert.equal(active.req.listenerCount('close'), 0)
    assert.equal(active.res.listenerCount('close'), 0)
  })

  it('preserves the explicit cancellation signal of an agent tool invocation', async () => {
    const world = bootPlugin()
    const create = world.registeredTools.find((tool) => tool.name === 'inspiration_create')
    const controller = new AbortController()
    controller.abort()
    await assert.rejects(create.execute(importBody, { signal: controller.signal }), { name: 'AbortError' })
    assert.equal(cloudCalls.length, 0)
  })
})

/**
 * A real file on disk for a row's `local_paths`.
 *
 * The share preflight stats the file and the hub would upload it, so a path that
 * points nowhere is not the same test as one that points at bytes. Sparse: the
 * 100MB-limit case must not cost 100MB of disk.
 * @param {{ root: string }} world
 * @param {string} name
 * @param {number} bytes
 */
function writeMediaFile(world, name, bytes) {
  const paths = resolveInspirationPaths({ homeDir: world.root })
  const path = name.startsWith('covers/') || name.startsWith('videos/')
    ? join(paths.mediaDir, name)
    : join(world.root, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, '')
  truncateSync(path, bytes)
  return realpathSync(path)
}

/**
 * Seed a local inspiration row with server-managed `local_paths` directly in the
 * sandbox store (HTTP `POST /local` strips client-supplied `local_paths`).
 * @param {{ root: string }} world
 * @param {Record<string, unknown>} record
 * @returns {string} the new row's id
 */
function seedLocalItemWithMedia(world, record) {
  const paths = resolveInspirationPaths({ homeDir: world.root })
  const store = createLocalStore({ paths })
  return store.add(record).id
}

/**
 * Create one local inspiration row through the plugin's own HTTP entry.
 * @param {{ route: any }} world
 * @param {Record<string, unknown>} body
 * @returns {Promise<string>} the new row's id
 */
async function createLocalItem(world, body) {
  const created = await httpCall(world.route, { method: 'POST', url: LOCAL_PREFIX, body })
  assert.equal(created.status, 201, `POST ${LOCAL_PREFIX} → ${created.raw}`)
  return created.body.data.id
}

/**
 * Poll one row the way the page does, until it carries `status`.
 * @param {{ route: any }} world
 * @param {string} id
 * @param {string} status
 * @param {{ stage?: string }} [options]
 */
async function waitForShare(world, id, status, options = {}) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const row = (await httpCall(world.route, { url: `${LOCAL_PREFIX}/${id}` })).body.data
    if (row?.share_status === status && (!options.stage || row.share_stage === options.stage)) return row
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`row ${id} never reached ${status}${options.stage ? `/${options.stage}` : ''}`)
}

describe('HTTP entry: the rival prefix is reachable through the registered handler', () => {
  it('answers the account list on GET /rival-accounts with 200 rather than `not found`', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, { url: RIVAL_PREFIX })

    // This is the P0 assertion: the inspiration route table reads the segment
    // after `/local/` as an item id, so an unclaimed rival prefix answers the
    // item route's 404 `not found` — which is what the page rendered.
    assert.equal(response.status, 200, `GET ${RIVAL_PREFIX} → ${response.raw}`)
    assert.equal(response.body.error, undefined)
    assert.deepEqual(response.body.data.items, [])
    assert.equal(response.body.data.total, 0)
  })

  it('classifies a pasted URL on POST /rival-accounts/classify', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, {
      method: 'POST',
      url: `${RIVAL_PREFIX}/classify`,
      body: { url: ACCOUNT_URL },
    })

    assert.equal(response.status, 200, `POST ${RIVAL_PREFIX}/classify → ${response.raw}`)
    assert.equal(response.body.data.kind, 'account')
    assert.equal(response.body.data.platform, 'youtube')
    assert.equal(response.body.data.external_id, '@foo')
  })

  it('imports an account on POST /rival-accounts and serves it back on GET /<id>', async () => {
    const world = bootPlugin()
    const created = await httpCall(world.route, {
      method: 'POST',
      url: RIVAL_PREFIX,
      body: { url: ACCOUNT_URL, tags: ['cooking'] },
    })

    assert.equal(created.status, 201, `POST ${RIVAL_PREFIX} → ${created.raw}`)
    assert.equal(created.body.data.external_id, '@foo')
    assert.equal(created.body.data.platform, 'youtube')
    assert.deepEqual(created.body.data.tags, ['cooking'])
    assert.equal(created.body.data.profile_url, ACCOUNT_URL)
    const accountId = created.body.data.id
    assert.ok(accountId)

    const detail = await httpCall(world.route, { url: `${RIVAL_PREFIX}/${accountId}` })
    assert.equal(detail.status, 200, `GET ${RIVAL_PREFIX}/${accountId} → ${detail.raw}`)
    assert.equal(detail.body.data.account.id, accountId)
    assert.equal(detail.body.data.account.external_id, '@foo')

    const posts = await httpCall(world.route, { url: `${RIVAL_PREFIX}/${accountId}/posts` })
    assert.equal(posts.status, 200, `GET ${RIVAL_PREFIX}/${accountId}/posts → ${posts.raw}`)
    assert.ok(Array.isArray(posts.body.data.items))
  })

  it('serves the monitored posts of an account on GET /<id>/posts', async () => {
    const world = bootPlugin()
    const created = await httpCall(world.route, {
      method: 'POST',
      url: RIVAL_PREFIX,
      body: { url: ACCOUNT_URL },
    })
    const accountId = created.body.data.id
    // Seeding through the same store the module writes keeps this an HTTP test
    // (what a client receives) rather than a store test.
    const seed = createRivalAccountsStore({
      paths: resolveRivalPaths({ paths: resolveInspirationPaths({ homeDir: world.root }) }),
    })
    seed.writePosts(accountId, [
      { id: '7321234567890123456', desc: 'kitchen hack', play_count: 5000, digg_count: 400, create_time: 1_700_000_000 },
    ])

    const posts = await httpCall(world.route, { url: `${RIVAL_PREFIX}/${accountId}/posts` })
    assert.equal(posts.status, 200, `GET ${RIVAL_PREFIX}/${accountId}/posts → ${posts.raw}`)
    assert.equal(posts.body.data.items.length, 1)
    assert.equal(posts.body.data.items[0].id, '7321234567890123456')
    assert.equal(posts.body.data.account.id, accountId)
  })

  it('still answers 404 for an unknown sub-path of the rival prefix', async () => {
    const world = bootPlugin()
    // A catch-all that swallowed every `/rival-accounts/...` path would turn
    // this into a 200 (or a 500); the prefix must claim its own 404 instead.
    const response = await httpCall(world.route, { url: `${RIVAL_PREFIX}/nope/nope` })
    assert.equal(response.status, 404, `${RIVAL_PREFIX}/nope/nope → ${response.raw}`)
    assert.equal(response.body.error, 'not found')
  })

  it('does not let the rival prefix swallow a look-alike sibling path', async () => {
    const world = bootPlugin()
    // `/rival-accounts-extra` starts with the boundary text but is not inside
    // it, so it must stay on the inspiration router (which reads it as an item
    // id and answers its own not-found).
    const response = await httpCall(world.route, { url: `${LOCAL_PREFIX}/${RIVAL_BOUNDARY}-extra` })
    assert.equal(response.status, 404)
    assert.equal(response.body.error, 'not found')
  })

  it('keeps 405 on a wrong method instead of falling through to the inspiration router', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, { method: 'GET', url: `${RIVAL_PREFIX}/classify` })
    assert.equal(response.status, 405, `GET ${RIVAL_PREFIX}/classify → ${response.raw}`)
    assert.equal(response.body.code, 'method-not-allowed')
  })

  it('rejects a malformed JSON body before either dispatcher sees it', async () => {
    const world = bootPlugin()
    const req = makeReq({ method: 'POST', url: RIVAL_PREFIX })
    req.push(Buffer.from('{not json', 'utf8'))
    req.push(null)
    const res = makeRes()
    await world.route.handler(req, res)
    assert.equal(res.state.status, 400)
    assert.equal(res.json().error, 'invalid json')
  })
})

describe('HTTP entry: the existing inspiration endpoints are unchanged', () => {
  it('answers the library list on GET /omnimux/inspiration/local', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, { url: LOCAL_PREFIX })

    assert.equal(response.status, 200, `GET ${LOCAL_PREFIX} → ${response.raw}`)
    assert.deepEqual(response.body.data.items, [])
    assert.equal(response.body.data.total, 0)
    assert.ok(Array.isArray(response.body.data.platforms))
  })

  it('still reads an item by id on GET /omnimux/inspiration/local/<id>', async () => {
    const world = bootPlugin()
    const missing = await httpCall(world.route, { url: `${LOCAL_PREFIX}/does-not-exist` })
    assert.equal(missing.status, 404, `GET ${LOCAL_PREFIX}/does-not-exist → ${missing.raw}`)
    assert.equal(missing.body.error, 'not found')
  })

  it('returns a local library row when starring and unstarring through the HTTP entry', async () => {
    const world = bootPlugin()
    const id = await createLocalItem(world, { title: '可收藏素材', type: 'link' })
    const url = `${LOCAL_PREFIX}/${id}`

    for (const isFavorite of [true, false]) {
      const response = await httpCall(world.route, { method: 'PATCH', url, body: { is_favorite: isFavorite } })
      assert.equal(response.status, 200)
      assert.equal(response.body.data.is_favorite, isFavorite)
      assert.equal(response.body.data.is_local, true, 'the PATCH result must still render as a local card')
      const detail = await httpCall(world.route, { url })
      const list = await httpCall(world.route, { url: LOCAL_PREFIX })
      assert.deepEqual(detail.body.data, response.body.data)
      assert.deepEqual(list.body.data.items, [response.body.data])
    }

    const stored = createLocalStore({ paths: resolveInspirationPaths() }).readAll()[0]
    assert.equal(Object.hasOwn(stored, 'is_local'), false, 'the local marker belongs to the view')
    assert.equal(stored.is_favorite, false)
  })

  it('keeps the media stream route answering its own 404 for an absent file', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, { url: `${LOCAL_PREFIX}/media/covers/missing.jpg` })
    assert.equal(response.status, 404, `${LOCAL_PREFIX}/media/covers/missing.jpg → ${response.raw}`)
    assert.equal(response.body.error, 'file not found')
  })

  it('keeps the collection POST on the inspiration router (rival writes are not misrouted)', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, { method: 'POST', url: LOCAL_PREFIX, body: {} })
    assert.equal(response.status, 400, `POST ${LOCAL_PREFIX} → ${response.raw}`)
    assert.equal(response.body.error, 'title is required')
  })

  it('publishes through the hub capability and stores the link it returns', async () => {
    const calls = []
    const capability = {
      async publishLocal(args) {
        calls.push(args)
        args.onStage?.('uploading')
        args.onStage?.('publishing')
        return {
          shareId: 'insp_real123',
          shareUrl: 'https://omnimux.ai/s/insp_real123',
          storageBucket: 'omnimux-files',
          isAdmin: false,
          expiresAt: '2026-09-18T23:00:00+08:00',
          expiresIn: '72h',
        }
      },
    }
    const world = bootPlugin({ capability })
    const mediaPath = writeMediaFile(world, 'videos/clip.mp4', 2048)
    const id = seedLocalItemWithMedia(world, {
      title: '测试分享素材',
      content: '把产品放在晨光里拍',
      local_paths: { video: mediaPath },
    })

    const started = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${id}/share` })
    assert.equal(started.status, 202, `POST ${LOCAL_PREFIX}/${id}/share → ${started.raw}`)
    assert.equal(started.body.data.share_status, 'running')
    assert.equal(started.body.data.share_stage, 'preparing')
    assert.equal(started.body.data.share_url, null)

    const settled = await waitForShare(world, id, 'done')
    assert.equal(settled.share_url, 'https://omnimux.ai/s/insp_real123', 'the page renders the server link, not a local one')
    assert.equal(settled.share_id, 'insp_real123')
    assert.equal(settled.share_expires_in, '72h')
    assert.equal(settled.share_is_admin, false)
    assert.equal(settled.share_stage, null)
    assert.equal(settled.share_error, null)

    assert.equal(calls.length, 1)
    assert.equal(calls[0].media.path, mediaPath)
    assert.equal(calls[0].cover, null)
    assert.equal(calls[0].meta.title, '测试分享素材')
    // The published prompt is the same-video generation prompt synthesized from
    // the entry's own copy, not that copy verbatim (Issue #2047).
    assert.match(calls[0].meta.prompt, /^把产品放在晨光里拍/)
    assert.match(calls[0].meta.prompt, /电影级运镜与流畅主体动作演进/)
    assert.equal(calls[0].meta.category, 'seedance 2.5')
    assert.equal(calls[0].meta.model, 'seedance-2-5')
    assert.equal(calls[0].meta.mediaType, 'video')
  })

  it('shows the stage the job is really in, not a timer', async () => {
    let release = () => {}
    const gate = new Promise((resolve) => { release = resolve })
    const capability = {
      async publishLocal(args) {
        args.onStage?.('uploading')
        await gate
        args.onStage?.('publishing')
        return { shareId: 'insp_gated', shareUrl: 'https://omnimux.ai/s/insp_gated', expiresIn: '72h' }
      },
    }
    const world = bootPlugin({ capability })
    const mediaPath = writeMediaFile(world, 'videos/staged.mp4', 4096)
    const id = seedLocalItemWithMedia(world, {
      title: '分阶段校验',
      content: '分阶段校验提示词',
      local_paths: { video: mediaPath },
    })

    await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${id}/share` })
    const uploading = await waitForShare(world, id, 'running', { stage: 'uploading' })
    assert.equal(uploading.share_url, null, 'no link exists before the cloud answered')

    release()
    const settled = await waitForShare(world, id, 'done')
    assert.equal(settled.share_url, 'https://omnimux.ai/s/insp_gated')
  })

  it('reports a failed publish on the row and keeps no link', async () => {
    const capability = {
      async publishLocal() {
        throw new Error('未配置 OmniMux 网关密钥（sk-）：请在凭据中配置 OMNIMUX_API_KEY 后再分享')
      },
    }
    const world = bootPlugin({ capability })
    const mediaPath = writeMediaFile(world, 'videos/nokey.mp4', 1024)
    const id = seedLocalItemWithMedia(world, {
      title: '凭证缺失',
      content: '凭证缺失提示词',
      local_paths: { video: mediaPath },
    })

    await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${id}/share` })
    const failed = await waitForShare(world, id, 'failed')
    assert.match(failed.share_error, /网关密钥/)
    assert.equal(failed.share_url, null, 'a failure never leaves a link behind')
  })

  it('refuses the four cases the user can fix before any job starts', async () => {
    const world = bootPlugin({
      capability: { async publishLocal() { throw new Error('must not be called') } },
    })

    const noAssets = await createLocalItem(world, { title: '没有素材', content: '有提示词' })
    const missing = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${noAssets}/share` })
    assert.equal(missing.status, 400)
    assert.match(missing.body.error, /没有可上传的素材/)

    const paths = resolveInspirationPaths({ homeDir: world.root })
    const gone = seedLocalItemWithMedia(world, {
      title: '文件丢了',
      content: '有提示词',
      local_paths: { video: join(paths.videosDir, 'never-written.mp4') },
    })
    const absent = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${gone}/share` })
    assert.equal(absent.status, 400)
    assert.match(absent.body.error, /素材文件不存在/)

    const big = seedLocalItemWithMedia(world, {
      title: '超大素材',
      content: '有提示词',
      local_paths: { video: writeMediaFile(world, 'videos/big.mp4', 101 * 1024 * 1024) },
    })
    const oversized = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${big}/share` })
    assert.equal(oversized.status, 400)
    assert.match(oversized.body.error, /100MB/)

    const silentPath = writeMediaFile(world, 'videos/silent.mp4', 1024)
    const silent = seedLocalItemWithMedia(world, {
      title: '待清空标题',
      content: '',
      local_paths: { video: silentPath },
    })
    // Emptied through the row's own PATCH, the way an edit leaves it.
    await httpCall(world.route, { method: 'PATCH', url: `${LOCAL_PREFIX}/${silent}`, body: { title: '   ', content: '' } })
    const untitled = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${silent}/share` })
    assert.equal(untitled.status, 400)
    assert.match(untitled.body.error, /标题为空/)

    const promptlessPath = writeMediaFile(world, 'videos/promptless.mp4', 1024)
    const emptyPrompt = seedLocalItemWithMedia(world, {
      title: '有标题没提示词',
      local_paths: { video: promptlessPath },
    })
    const promptless = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${emptyPrompt}/share` })
    assert.equal(promptless.status, 400)
    assert.match(promptless.body.error, /提示词为空/)
  })

  it('says so when the hub exposes no share capability, instead of faking a link', async () => {
    const world = bootPlugin()
    const mediaPath = writeMediaFile(world, 'videos/nocap.mp4', 1024)
    const id = seedLocalItemWithMedia(world, {
      title: '中枢缺席',
      content: '提示词',
      local_paths: { video: mediaPath },
    })

    const response = await httpCall(world.route, { method: 'POST', url: `${LOCAL_PREFIX}/${id}/share` })
    assert.equal(response.status, 503)
    assert.match(response.body.error, /inspirationShare/)
    assert.equal(response.body.data, undefined)
  })
})

describe('HTTP entry: assembly completeness and teardown', () => {
  it('takes over the rival prefix through the single registered prefix route', async () => {
    const world = bootPlugin()
    // Structural half of the gate: no second route exists for the rival prefix,
    // and the one route that does exist answers rival requests. A future change
    // that splits the rival prefix into its own registration fails here.
    assert.equal(world.prefixRoutes.length, 1)
    assert.equal(world.route.kind, 'prefix')

    const owned = await httpCall(world.route, { url: RIVAL_PREFIX })
    assert.notEqual(owned.status, 404)
  })

  it('registers the plugin tools and exposes a teardown effect', () => {
    const world = bootPlugin()
    const names = world.registeredTools.map((tool) => tool.name)
    assert.ok(names.includes('inspiration_search'))
    assert.ok(names.includes('inspiration_rival_accounts'), names.join(','))
    assert.ok(world.effects.some((entry) => entry.label === 'omnimux-inspiration-rival-scheduler'))
    assert.ok(world.effects.some((entry) => entry.label === 'omnimux-inspiration-http-routes'))
  })

  it('answers OPTIONS preflight with 204 and full CORS headers so cross-origin pages can POST', async () => {
    const world = bootPlugin()
    const anonymous = await httpCall(world.route, { method: 'OPTIONS', url: `${LOCAL_PREFIX}/import-url` })
    assert.equal(anonymous.status, 204)
    assert.equal(anonymous.headers['access-control-allow-origin'], undefined)

    const sameOrigin = await httpCall(world.route, {
      method: 'OPTIONS',
      url: `${LOCAL_PREFIX}/import-url`,
      headers: { origin: 'http://127.0.0.1', host: '127.0.0.1' },
    })
    assert.equal(sameOrigin.status, 204)
    assert.equal(sameOrigin.headers['access-control-allow-origin'], 'http://127.0.0.1')
    assert.match(String(sameOrigin.headers['access-control-allow-methods']), /POST/)
  })

  it('answers through the injected cloud seam, never through a real client', async () => {
    const world = bootPlugin()
    // `deny-network.mjs` already replaces dns / net / tls / http(s) / fetch with
    // throwing stubs for this whole run, so an accidental egress fails the suite
    // loudly. What is left to hold here is the positive half: the module's one
    // outbound path is the tool the host injects, and it is not called except
    // when a request needs it.
    const created = await httpCall(world.route, {
      method: 'POST',
      url: RIVAL_PREFIX,
      body: { url: ACCOUNT_URL },
    })
    assert.equal(created.status, 201)
    assert.ok(cloudCalls.length >= 1, 'the injected social-data tool should serve the refresh cycle')
    assert.ok(
      cloudCalls.every((call) => call.platform === 'youtube'),
      `unexpected platform in cloud seam: ${JSON.stringify(cloudCalls)}`,
    )
  })
})

describe('HTTP entry: the media-export route is reachable through the registered handler', () => {
  it('answers a validation error on POST /fetch-media rather than the item route`s `not found`', async () => {
    const world = bootPlugin()
    const response = await httpCall(world.route, {
      method: 'POST',
      url: `${LOCAL_PREFIX}/fetch-media`,
      body: {},
    })

    // The same blind spot the rival prefix hit: an unclaimed sub-path is read as
    // an item id, so a route the extension depends on would answer 404 `not
    // found` and look like a missing feature instead of a bad request.
    assert.equal(response.status, 400, `POST /fetch-media → ${response.raw}`)
    assert.match(response.body.error, /url/)
  })

  it('serves local media with Cache-Control, ETag and answers 304 for matching If-None-Match', async () => {
    const world = bootPlugin()
    const filePath = writeMediaFile(world, 'covers/cover_test.jpg', 1024)
    assert.ok(filePath)

    const res200 = await httpCall(world.route, { url: `${LOCAL_PREFIX}/media/covers/cover_test.jpg` })
    assert.equal(res200.status, 200)
    assert.equal(res200.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.ok(res200.headers.etag, 'should have ETag')

    const res304 = await httpCall(world.route, {
      url: `${LOCAL_PREFIX}/media/covers/cover_test.jpg`,
      headers: { 'if-none-match': res200.headers.etag },
    })
    assert.equal(res304.status, 304)
    assert.equal(res304.headers['cache-control'], 'public, max-age=31536000, immutable')
  })

  it('supports projection=lean on GET /omnimux/inspiration/local to omit deconstruction', async () => {
    const world = bootPlugin()
    await createLocalItem(world, {
      title: '具有完整分镜的素材',
      content: '脚本正文',
      deconstruction: { hook: '超强Hook', target_goal: '提高转化' },
    })

    const fullRes = await httpCall(world.route, { url: `${LOCAL_PREFIX}` })
    assert.equal(fullRes.status, 200)
    assert.ok(fullRes.body.data.items[0].deconstruction, 'full list should include deconstruction')

    const leanRes = await httpCall(world.route, { url: `${LOCAL_PREFIX}?projection=lean` })
    assert.equal(leanRes.status, 200)
    assert.equal('deconstruction' in leanRes.body.data.items[0], false, 'lean list must omit deconstruction')
  })
})


describe('HTTP entry: local inspiration collections', () => {
  async function collectionWorld() {
    const world = bootPlugin()
    for (let n = 1; n <= 5; n++) await createLocalItem(world, { id: `local-${n}`, title: `本地参考${n}`, content: n === 2 ? '成员可搜索' : '', created_at: `2026-01-0${n}T00:00:00.000Z` })
    const call = (method, suffix, body) => httpCall(world.route, { method, url: `${LOCAL_PREFIX}${suffix}`, body })
    return { ...world, call }
  }

  it('keeps the same local collection membership in favorite and draft mutation responses', async () => {
    const world = await collectionWorld()
    const made = await httpCall(world.route, {
      method: 'POST', url: `${LOCAL_PREFIX}/collections`, body: { title: '参考合集', item_ids: ['local-1', 'local-2'] },
    })
    assert.equal(made.status, 201)
    const collectionId = made.body.data.id
    const itemUrl = `${LOCAL_PREFIX}/local-2`

    const favorite = await httpCall(world.route, { method: 'PATCH', url: itemUrl, body: { is_favorite: true } })
    assert.equal(favorite.status, 200)
    assert.equal(favorite.body.data.collection_id, collectionId, 'favoriting must not remove membership from the returned row')
    assert.equal(favorite.body.data.is_local, true)

    const row = favorite.body.data
    const draft = confirmCreationDraftBasis(row, {
      ...createEmptyCreationDraft(row), references: [{ kind: 'body' }], text: '原地保存参考草稿', manual: true,
    })
    const saved = await httpCall(world.route, { method: 'POST', url: `${itemUrl}/creation-draft`, body: { draft } })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.data.collection_id, collectionId)
    assert.equal(saved.body.data.is_local, true)
    assert.equal(saved.body.data.is_favorite, true)
    assert.equal(saved.body.data.creation_draft.text, '原地保存参考草稿')
    const inside = await httpCall(world.route, { url: `${LOCAL_PREFIX}?collection_id=${collectionId}` })
    assert.deepEqual(inside.body.data.items.find(item => item.id === 'local-2'), saved.body.data)
    const stored = createLocalStore({ paths: resolveInspirationPaths() }).readAll().find(item => item.id === 'local-2')
    assert.equal(Object.hasOwn(stored, 'collection_id'), false, 'membership is recorded in the collection, never in the row')
  })

  it('creates, lists, searches, renames, appends and removes through the actual registered prefix', async () => {
    const world = await collectionWorld()
    const made = await world.call('POST', '/collections', { title: '  我的合集  ', item_ids: ['local-2', 'local-1'] })
    assert.equal(made.status, 201)
    assert.equal(made.body.data.title, '我的合集')
    assert.equal(typeof made.body.undo_token, 'string')
    const id = made.body.data.id
    const all = await world.call('GET', '/collections')
    assert.equal(all.status, 200)
    assert.deepEqual(all.body.data.collection_names, ['我的合集'])
    const root = await world.call('GET', '?root_only=true&page_size=1&page=2')
    assert.equal(root.status, 200)
    assert.equal(root.body.data.total, 3)
    assert.equal(root.body.data.page_size, 1)
    assert.deepEqual(root.body.data.items.map((row) => row.id), ['local-4'])
    assert.equal(root.body.data.collections[0].item_count, 2)
    assert.equal((await world.call('GET', '')).body.data.total, 5)
    const searched = await world.call('GET', '?root_only=true&q=' + encodeURIComponent('成员可搜索'))
    assert.equal(searched.body.data.total, 0)
    assert.equal(searched.body.data.collections[0].id, id)
    assert.equal((await world.call('PATCH', `/collections/${id}`, { title: '新名称' })).body.data.title, '新名称')
    assert.deepEqual((await world.call('POST', `/collections/${id}/items`, { item_ids: ['local-3', 'local-3'] })).body.data.item_ids, ['local-2', 'local-1', 'local-3'])
    const inside = await world.call('GET', `?collection_id=${id}&page_size=1&page=2`)
    assert.deepEqual(inside.body.data.items.map((row) => row.id), ['local-1'])
    assert.equal(inside.body.data.collection.title, '新名称')
    const removed = await world.call('POST', `/collections/${id}/remove-items`, { item_ids: ['local-2'] })
    assert.deepEqual(removed.body.data.item_ids, ['local-1', 'local-3'])
    assert.equal((await world.call('GET', '/local-2')).status, 200)
    assert.equal(cloudCalls.length, 0)
  })

  it('returns authoritative read-only membership even when a read sweeps an interrupted import', async () => {
    const world = await collectionWorld()
    const made = await world.call('POST', '/collections', { title: '成员归属', item_ids: ['local-1', 'local-2'] })
    const id = made.body.data.id
    assert.equal((await world.call('GET', '/local-1')).body.data.collection_id, id)
    assert.equal(Object.hasOwn((await world.call('GET', '/local-3')).body.data, 'collection_id'), false)
    const file = resolveInspirationPaths({ homeDir: world.root }).libraryFile
    function interrupt() {
      const library = JSON.parse(readFileSync(file, 'utf8'))
      const row = library.items.find((item) => item.id === 'local-1')
      row.import_status = 'importing'
      row.import_started_at = '2000-01-01T00:00:00.000Z'
      writeFileSync(file, JSON.stringify(library))
    }
    interrupt()
    const single = (await world.call('GET', '/local-1')).body.data
    assert.equal(single.import_status, 'failed')
    assert.equal(single.collection_id, id)
    interrupt()
    const listed = (await world.call('GET', '')).body.data.items.find((row) => row.id === 'local-1')
    assert.equal(listed.import_status, 'failed')
    assert.equal(listed.collection_id, id)
    await world.call('PATCH', '/local-1', { content: '仍可编辑原帖' })
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).items.every((row) => !Object.hasOwn(row, 'collection_id')))
    await world.call('POST', `/collections/${id}/remove-items`, { item_ids: ['local-1'] })
    assert.equal(Object.hasOwn((await world.call('GET', '/local-1')).body.data, 'collection_id'), false)
    assert.equal(cloudCalls.length, 0)
  })

  it('carries current collection membership on immediate duplicate and pending import replies', async () => {
    const world = await collectionWorld()
    const url = 'https://x.com/creator/status/2098246364895547904'
    await world.call('PATCH', '/local-1', { content: '已有完整视频' })
    const file = resolveInspirationPaths({ homeDir: world.root }).libraryFile
    let library = JSON.parse(readFileSync(file, 'utf8'))
    const row = library.items.find((item) => item.id === 'local-1')
    row.source_url = url
    row.type = 'video'
    writeFileSync(file, JSON.stringify(library))
    const made = await world.call('POST', '/collections', { title: '重复导入归属', item_ids: ['local-1', 'local-2'] })
    for (const background of [false, true]) for (const return_existing of [false, true]) {
      const response = await world.call('POST', '/import-url', { url, background, return_existing })
      assert.equal(response.status, return_existing ? 200 : 409)
      assert.equal(response.body.data.collection_id, made.body.data.id)
    }
    library = JSON.parse(readFileSync(file, 'utf8'))
    const pending = library.items.find((item) => item.id === 'local-1')
    pending.import_status = 'importing'
    pending.import_stage = 'downloading'
    writeFileSync(file, JSON.stringify(library))
    const response = await world.call('POST', '/import-url', { url, background: true })
    assert.equal(response.status, 202)
    assert.equal(response.body.data.collection_id, made.body.data.id)
    assert.equal(response.body.data.import_stage, 'downloading')
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).items.every((item) => !Object.hasOwn(item, 'collection_id')))
    assert.equal(cloudCalls.length, 0)
  })

  it('rejects untrusted snapshots, malformed input, missing locals and cross-collection membership atomically', async () => {
    const world = await collectionWorld()
    const first = (await world.call('POST', '/collections', { title: '第一组', item_ids: ['local-1', 'local-2'] })).body.data
    await world.call('POST', '/collections', { title: '第二组', item_ids: ['local-3', 'local-4'] })
    const file = resolveInspirationPaths({ homeDir: world.root }).libraryFile
    const original = readFileSync(file, 'utf8')
    for (const [method, path, body, expected] of [
      ['POST', '/collections', { title: '不存在', item_ids: ['local-5', 'cloud-only'] }, 404],
      ['POST', '/collections', { title: '空白', item_ids: ['local-5', 'local-5'] }, 400],
      ['POST', `/collections/${first.id}/items`, { item_ids: ['local-5', 'local-3'] }, 409],
      ['PATCH', `/collections/${first.id}`, { title: '第二组' }, 409],
      ['POST', `/collections/${first.id}/items`, { item_ids: ['local-5'], collections: [] }, 400],
      ['POST', '/collections', [], 400],
      ['POST', '', { id: 123, title: '非法数字标识' }, 400],
      ['POST', '', { id: 'local-1', title: '重复本地标识' }, 409],
      ['POST', '/collections/undo', { token: 'forged-token' }, 409],
    ]) {
      const result = await world.call(method, path, body)
      assert.equal(result.status, expected, `${method} ${path}`)
      assert.equal(readFileSync(file, 'utf8'), original)
    }
    assert.equal((await world.call('GET', '?collection_id=missing')).status, 404)
    assert.equal(cloudCalls.length, 0)
  })

  it('undo preserves edits and later new rows and returns a clear conflict for later relationship changes', async () => {
    const world = await collectionWorld()
    const made = await world.call('POST', '/collections', { title: '可撤销', item_ids: ['local-1', 'local-2'] })
    const id = made.body.data.id
    await world.call('PATCH', '/local-1', { content: '撤销前编辑', is_favorite: true })
    await world.call('POST', '', { id: 'later', title: '后来新增' })
    assert.equal((await world.call('POST', '/collections/undo', { token: made.body.undo_token })).status, 200)
    assert.equal((await world.call('GET', '/local-1')).body.data.content, '撤销前编辑')
    assert.equal((await world.call('GET', '/later')).body.data.title, '后来新增')
    assert.equal((await world.call('GET', '/collections')).body.data.collections.length, 0)
    assert.equal((await world.call('POST', '/collections/undo', { token: made.body.undo_token })).status, 409)
    const newGroup = await world.call('POST', '/collections', { title: '后来合集', item_ids: ['local-1', 'local-2'] })
    await world.call('PATCH', `/collections/${newGroup.body.data.id}`, { title: '已有后续操作' })
    assert.equal((await world.call('POST', '/collections/undo', { token: newGroup.body.undo_token })).status, 409)
    assert.equal((await world.call('GET', `?collection_id=${id}`)).status, 404)
    assert.equal(cloudCalls.length, 0)
  })

  it('prunes references for actual single and batch deletes, retains empty groups, and refuses corrupt-file writes', async () => {
    const world = await collectionWorld()
    const made = await world.call('POST', '/collections', { title: '删除保留空壳', item_ids: ['local-1', 'local-2'] })
    await world.call('DELETE', '/local-1')
    assert.equal((await world.call('POST', '/collections/undo', { token: made.body.undo_token })).status, 409)
    await world.call('POST', '/batch-delete', { ids: ['local-2'] })
    const groups = (await world.call('GET', '/collections')).body.data.collections
    assert.equal(groups.length, 1)
    assert.equal(groups[0].item_count, 0)
    const file = resolveInspirationPaths({ homeDir: world.root }).libraryFile
    writeFileSync(file, '{broken-file')
    for (const [method, suffix, body] of [['POST', '', { title: '不要覆盖' }], ['POST', '/collections', { title: '不要覆盖', item_ids: ['local-3', 'local-4'] }], ['GET', '?root_only=true', undefined]]) {
      assert.equal((await world.call(method, suffix, body)).status, 500)
      assert.equal(readFileSync(file, 'utf8'), '{broken-file')
    }
    assert.equal(cloudCalls.length, 0)
  })
})
