import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { createManagedMediaDirProvider } from '../../lib/host-kit.js'
import { mountHostInjectedRoutes } from '../host/http-wiring.js'
import { createMediaResolver } from '../host/media-resolver.js'
import {
  DIRECT_MEDIA_GENERATE_ROUTE,
  DIRECT_MEDIA_REFERENCES_ROUTE,
  createScopedDirectMediaResolver,
  normalizeDirectReferenceUrl,
} from './direct-http.js'
import { clearGatewayUploadCache } from './gateway-upload.js'
import { resolveHubMediaFields, resolveHubMediaInput } from './resolve-input.js'

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])
const JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
])

function makePostRequest(url, body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))])
  req.method = 'POST'
  req.url = url
  req.headers = { 'content-type': 'application/json' }
  return req
}

function makeResponse() {
  const res = {
    status: 0,
    headers: null,
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers
    },
    end(text) {
      this.body = text || ''
    },
    json() {
      return JSON.parse(this.body || '{}')
    },
  }
  return res
}

function setupHostFixture(t) {
  clearGatewayUploadCache()
  const prevHome = process.env.DSH_HOME
  const tempHome = realpathSync(mkdtempSync(join(tmpdir(), 'omx-direct-media-resolver-')))
  process.env.DSH_HOME = tempHome
  t.after(() => {
    clearGatewayUploadCache()
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tempHome, { recursive: true, force: true })
  })

  const generationsDir = join(tempHome, 'omnimux', 'generations')
  const socialDir = join(tempHome, 'omnimux', 'social-fixture')
  const outsideDir = join(tempHome, 'outside')
  mkdirSync(generationsDir, { recursive: true })
  mkdirSync(socialDir, { recursive: true })
  mkdirSync(outsideDir, { recursive: true })

  const secretPath = join(outsideDir, 'secret.png')
  const socialPath = join(socialDir, 'private.png')
  writeFileSync(secretPath, PNG)
  writeFileSync(socialPath, PNG)

  const mediaResolver = createMediaResolver()
  mediaResolver.registerProvider(createManagedMediaDirProvider({
    scope: 'hub-generation',
    roots: generationsDir,
    urlPrefix: '/omnimux/api/media/file?name=',
  }))
  mediaResolver.registerProvider(createManagedMediaDirProvider({
    scope: 'social-media',
    buckets: { objects: socialDir },
    bucketField: 'bucket',
    urlPrefix: '/omnimux/api/media/file?social=',
  }))

  const routes = new Map()
  const webServer = {
    register(definition) {
      routes.set(definition.path, definition)
      return () => { routes.delete(definition.path) }
    },
  }
  const connection = { requestRejection: () => undefined }
  const ctx = {
    inject(deps, callback) {
      if (Array.isArray(deps) && deps.length === 1 && deps.at(0) === 'webServer') {
        callback({
          webServer,
          effect(factory) { factory() },
          get(name) {
            if (name === 'connection') return connection
            if (name === 'mediaResolver') return mediaResolver
            return undefined
          },
        })
      }
    },
    get(name) {
      if (name === 'connection') return connection
      if (name === 'mediaResolver') return mediaResolver
      return undefined
    },
  }

  const fakeStore = { resolve: async () => 'sk-fixture-key', read: async () => undefined, write: async () => {} }
  mountHostInjectedRoutes(ctx, {
    hub: {
      media: undefined,
      gate: undefined,
      official: { mount: false },
      apps: { bundledDir: '' },
    },
    store: fakeStore,
    hubEvents: { emit() {} },
    mailbox: {},
    httpDeps: {
      hub: {
        media: undefined,
        gate: undefined,
        official: { mount: false },
        apps: { bundledDir: '' },
      },
      store: fakeStore,
      identity: {},
      siteBaseUrl: 'https://omnimux.ai',
      homeDir: tempHome,
      profile: 'test',
      appsStore: { view: () => ({ apps: [] }) },
      tabsStore: { remove() {} },
      hubEvents: { emit() {} },
      getCredentials: () => ({ resolve: async () => ({ value: 'sk-fixture-key' }) }),
      resolveOfficialApiKey: async () => 'sk-fixture-key',
      getConnection: () => connection,
    },
    ffmpegResolver: null,
    mediaResolver,
    sessionModelPreference: {},
    readReferenceStorageConfig: () => undefined,
  })

  return {
    tempHome,
    generationsDir,
    secretPath,
    socialPath,
    mediaResolver,
    refsRoute: routes.get(DIRECT_MEDIA_REFERENCES_ROUTE),
    genRoute: routes.get(DIRECT_MEDIA_GENERATE_ROUTE),
  }
}

describe('direct-media scoped mediaResolver and single-entry normalization', () => {
  it('persists two references, resolves via scoped mediaResolver, syncs url/pathOrUrl, and uploads each image once', async (t) => {
    const fx = setupHostFixture(t)
    assert.ok(fx.refsRoute && fx.genRoute, 'direct media routes must be registered')

    const ref1Res = makeResponse()
    await fx.refsRoute.handler(makePostRequest(DIRECT_MEDIA_REFERENCES_ROUTE, {
      dataUrl: `data:image/png;base64,${PNG.toString('base64')}`,
      filename: 'one.png',
    }), ref1Res)
    assert.equal(ref1Res.status, 200)
    const ref1 = ref1Res.json()

    const ref2Res = makeResponse()
    await fx.refsRoute.handler(makePostRequest(DIRECT_MEDIA_REFERENCES_ROUTE, {
      dataUrl: `data:image/jpeg;base64,${JPEG.toString('base64')}`,
      filename: 'two.jpg',
    }), ref2Res)
    assert.equal(ref2Res.status, 200)
    const ref2 = ref2Res.json()

    // Verify resolveHubMediaFields syncs row.url with row.pathOrUrl
    const resolvedFields = await resolveHubMediaFields({
      references: [{
        slot: 'reference_image',
        type: 'image',
        role: 'reference',
        url: `http://127.0.0.1:45120${ref1.url}`,
        pathOrUrl: `http://127.0.0.1:45120${ref1.url}`,
      }],
    }, { mediaResolver: createScopedDirectMediaResolver(fx.mediaResolver) })
    const syncedRow = resolvedFields.references.at(0)
    assert.equal(syncedRow.pathOrUrl, ref1.path)
    assert.equal(syncedRow.url, ref1.path)

    const prevFetch = globalThis.fetch
    let uploadStreamCount = 0
    const generatePayloads = []
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url.endsWith('/files/upload/presign')) {
        return new Response(JSON.stringify({ msg: 'not supported' }), {
          status: 501,
          headers: { 'content-type': 'application/json' },
        })
      }
      if (url.endsWith('/files/upload/stream')) {
        uploadStreamCount += 1
        return new Response(JSON.stringify({
          data: { file_url: `https://assets.example.test/ref-${uploadStreamCount}.png` },
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (url.includes('/images/')) {
        generatePayloads.push(JSON.parse(String(init?.body || '{}')))
        return new Response(JSON.stringify({
          data: [{ b64_json: PNG.toString('base64') }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      throw new Error(`unexpected fetch URL in test: ${url}`)
    }

    try {
      const genRes = makeResponse()
      await fx.genRoute.handler(makePostRequest(DIRECT_MEDIA_GENERATE_ROUTE, {
        kind: 'image',
        model: 'muse-image',
        channel: 'pool',
        operation: 'image_to_image',
        prompt: 'two references test',
        requestKey: 'req-two-refs-1',
        wait: false,
        references: [
          { slot: 'reference_image', type: 'image', role: 'reference', url: ref1.url, pathOrUrl: ref1.url },
          { slot: 'reference_image', type: 'image', role: 'reference', url: ref2.url, pathOrUrl: ref2.url },
        ],
      }), genRes)
      assert.equal(genRes.status, 200, genRes.body)
      assert.equal(genRes.json().ok, true)
      assert.equal(uploadStreamCount, 2, 'each managed reference must be uploaded exactly once')
      assert.equal(generatePayloads.length, 1)

      // Legacy dsh-app://app and loopback origins normalize cleanly at HTTP ingress
      clearGatewayUploadCache()
      const legacyRes = makeResponse()
      await fx.genRoute.handler(makePostRequest(DIRECT_MEDIA_GENERATE_ROUTE, {
        kind: 'image',
        model: 'muse-image',
        channel: 'pool',
        operation: 'image_to_image',
        prompt: 'legacy origin retry test',
        requestKey: 'req-legacy-origin-1',
        wait: false,
        references: [
          {
            slot: 'reference_image',
            type: 'image',
            role: 'reference',
            url: `dsh-app://app${ref1.url}`,
            pathOrUrl: `dsh-app://app${ref1.url}`,
          },
          {
            slot: 'reference_image',
            type: 'image',
            role: 'reference',
            url: `http://127.0.0.1:45120${ref2.url}`,
            pathOrUrl: `http://127.0.0.1:45120${ref2.url}`,
          },
        ],
      }), legacyRes)
      assert.equal(legacyRes.status, 200, legacyRes.body)
      assert.equal(legacyRes.json().ok, true)
      assert.equal(uploadStreamCount, 4, 'legacy normalized references must also upload exactly once per image')
      assert.equal(generatePayloads.length, 2)
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it('fails closed on traversal, symlink escape, foreign plugin scopes, and missing mediaResolver', async (t) => {
    const fx = setupHostFixture(t)
    const refsDir = join(fx.generationsDir, 'refs')
    mkdirSync(refsDir, { recursive: true })
    symlinkSync(fx.secretPath, join(refsDir, 'escape.png'))

    const badRefs = [
      '/omnimux/api/media/file?name=..%2F..%2Foutside%2Fsecret.png',
      '/omnimux/api/media/file?name=refs%2Fescape.png',
      '@asset/foo',
      'rival:abc',
      '/omnimux/api/media/file?social=private.png',
    ]

    for (const [idx, badRef] of badRefs.entries()) {
      const res = makeResponse()
      await fx.genRoute.handler(makePostRequest(DIRECT_MEDIA_GENERATE_ROUTE, {
        kind: 'image',
        model: 'muse-image',
        channel: 'pool',
        operation: 'image_to_image',
        prompt: 'blocked ref test',
        requestKey: `req-bad-${idx}`,
        wait: false,
        references: [
          { slot: 'reference_image', type: 'image', role: 'reference', url: badRef, pathOrUrl: badRef },
        ],
      }), res)
      assert.equal(res.status, 400, `expected 400 for ${badRef}, got ${res.status}: ${res.body}`)
      assert.equal(res.body.includes(fx.tempHome), false, `error leaked tempHome for ${badRef}`)
    }

    const seenAuth = []
    const scopedSpy = createScopedDirectMediaResolver({
      async resolveReference(ref, auth, signal) {
        seenAuth.push(auth)
        return fx.mediaResolver.resolveReference(ref, auth, signal)
      },
    })
    const spyOk = await scopedSpy.resolveReference('/omnimux/api/media/file?social=private.png', { sessionId: 'untrusted' })
    assert.equal(spyOk.ok, false)
    assert.deepEqual(seenAuth, [{}], 'scoped direct resolver must never forward untrusted HTTP sessionId')

    const scoped = createScopedDirectMediaResolver(fx.mediaResolver)
    const foreignScopeCheck = await scoped.resolveReference('/omnimux/api/media/file?social=private.png')
    assert.equal(foreignScopeCheck.ok, false)

    await assert.rejects(
      () => resolveHubMediaInput('/OMNIMUX/API/MEDIA/FILE?name=refs%2Fupper.png', {}),
      (err) => err?.code === 'omnimux-invalid-request' && /media reference requires mediaResolver/.test(err.message),
    )

    assert.equal(
      normalizeDirectReferenceUrl('dsh-app://app/unrelated/route?x=1'),
      'dsh-app://app/unrelated/route?x=1',
    )

    await assert.rejects(
      () => resolveHubMediaInput('/omnimux/api/media/file?name=refs%2Fmissing.png', {}),
      (err) => err?.code === 'omnimux-invalid-request' && /media reference requires mediaResolver/.test(err.message),
    )
  })
})
