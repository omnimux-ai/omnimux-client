import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createCloudCatalog } from './cloud-catalog.js'
import { createAssetsDispatcher, registerAssetsRoutes } from './http-routes.js'
import { createLibraryStore } from './library.js'
import { createMappingStore } from './mappings.js'
import { createArtifactStore } from './artifacts.js'

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

const tempDirs = []
afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

function makeFixture(rows, fetchImpl) {
  const root = mkdtempSync(join(tmpdir(), 'omx-assets-share-'))
  tempDirs.push(root)
  const catalogDir = join(root, 'catalog')
  const dataDir = join(root, 'data')
  const shareCacheDir = join(root, 'share-cache')
  mkdirSync(catalogDir, { recursive: true })
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(join(catalogDir, 'manifest.json'), JSON.stringify({
    version: '1',
    pageSize: 24,
    totalAssets: rows.length,
    categories: [{ id: 'scene', zh: '场景', en: 'Scene', total: rows.length, pages: 1, sub_categories: [] }],
  }))
  writeFileSync(join(catalogDir, 'index.json'), JSON.stringify(rows))
  const paths = {
    dir: dataDir,
    filesDir: join(dataDir, 'files'),
    libraryFile: join(dataDir, 'library.json'),
    mappingsFile: join(dataDir, 'mappings.json'),
    scansDir: join(dataDir, 'scans'),
    artifactsFile: join(dataDir, 'artifacts.json'),
    artifactsDir: join(dataDir, 'artifacts'),
    trustedRoot: root,
  }
  const mappings = createMappingStore({ paths })
  const artifacts = createArtifactStore({ paths })
  const library = createLibraryStore({ paths })
  const cloud = createCloudCatalog({
    catalogDir,
    shareCacheDir,
    library,
    trustedRoot: root,
    fetchImpl,
  })
  const dispatcher = createAssetsDispatcher({ mappings, artifacts, library, cloud, paths })
  return { root, catalogDir, dataDir, shareCacheDir, library, cloud, dispatcher }
}

function makeMockRes() {
  const res = new EventEmitter()
  res.statusCode = 0
  res.headers = {}
  res.headersSent = false
  res.writableEnded = false
  res.destroyed = false
  const chunks = []
  res.writeHead = (status, headers = {}) => {
    res.statusCode = status
    res.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
    res.headersSent = true
  }
  res.write = (chunk) => {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
    return true
  }
  res.end = (chunk) => {
    if (chunk !== undefined) res.write(chunk)
    res.writableEnded = true
    res.emit('finish')
    res.emit('close')
  }
  res.destroy = () => {
    res.destroyed = true
    res.emit('close')
  }
  res.bodyText = () => Buffer.concat(chunks).toString('utf8')
  return res
}

import { EventEmitter } from 'node:events'
function makeMockReq(method, url, headers = {}, bodyText = '') {
  const req = Readable.from(bodyText ? [Buffer.from(bodyText, 'utf8')] : [])
  req.method = method
  req.url = url
  req.headers = headers
  req.socket = { encrypted: false, remoteAddress: '127.0.0.1' }
  return req
}

describe('cloud share-local & save cancel/progress routes', () => {
  it('enforces auth: required and rejects unauthenticated requests via hostRequestRejection', async () => {
    const { dispatcher } = makeFixture([], async () => new Response(VALID_PNG, { status: 200 }))
    let registeredRoute = null
    registerAssetsRoutes({
      register(route) {
        registeredRoute = route
        return () => {}
      },
    }, dispatcher, {
      getConnection: () => ({ requestRejection: () => 401 }),
    })
    assert.equal(registeredRoute.auth, 'required')
    const req = makeMockReq('POST', '/omnimux/assets/cloud/share-local', { host: '127.0.0.1' }, JSON.stringify({ id: 'scene-1' }))
    const res = makeMockRes()
    await registeredRoute.handler(req, res, undefined)
    assert.equal(res.statusCode, 401)
  })

  it('materializes share-only asset locally, serves sandbox headers, and rejects symlinks', async () => {
    const rows = [
      {
        id: 'scene-share-only',
        category: 'scene',
        sub_category: '',
        name: 'Sunset Beach',
        description: 'Beach scene',
        media_type: 'image',
        media_url: 'https://assets.omnimux.ai/demo/sunset.png',
        cover_url: 'https://assets.omnimux.ai/demo/sunset.png',
        tags: [],
        meta: {},
      },
      {
        id: 'audio-preview-only',
        category: 'audio',
        sub_category: 'voiceover',
        name: 'Official Voice',
        description: 'Preview only',
        media_type: 'audio',
        media_url: 'https://assets.omnimux.ai/demo/voice.mp3',
        cover_url: '',
        tags: [],
        meta: { preview: { purpose: 'official-voice-preview' } },
      },
    ]
    const { dispatcher, shareCacheDir } = makeFixture(rows, async () => new Response(VALID_PNG, {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': String(VALID_PNG.byteLength) },
    }))

    // Official voice preview stays rejected.
    const denied = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/assets/cloud/share-local',
      body: { id: 'audio-preview-only' },
    })
    assert.equal(denied.status, 403)
    assert.equal(denied.body.error, 'voice-preview-only')

    // Materialize image locally into share-cache.
    const materialized = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/assets/cloud/share-local',
      body: { id: 'scene-share-only' },
    })
    assert.equal(materialized.status, 200)
    assert.match(materialized.body.url, /^\/omnimux\/assets\/cloud\/share-local\/file\?key=[0-9a-f]{32}$/)
    assert.equal(existsSync(materialized.body.real_path), true)

    // Serve through registerAssetsRoutes and check mandatory security headers.
    let registeredRoute = null
    registerAssetsRoutes({
      register(route) {
        registeredRoute = route
        return () => {}
      },
    }, dispatcher, {
      getConnection: () => ({ requestRejection: () => undefined }),
    })
    const fileReq = makeMockReq('GET', materialized.body.url, { host: '127.0.0.1' })
    const fileRes = makeMockRes()
    await registeredRoute.handler(fileReq, fileRes, { isLocal: true })
    assert.equal(fileRes.statusCode, 200)
    assert.equal(fileRes.headers['x-content-type-options'], 'nosniff')
    assert.equal(fileRes.headers['content-security-policy'], "sandbox; default-src 'none'")
    assert.equal(fileRes.headers['cross-origin-resource-policy'], 'same-origin')

    // Replace cached file with symlink -> must reject!
    const secretFile = join(shareCacheDir, '..', 'outside.txt')
    writeFileSync(secretFile, 'do-not-serve')
    unlinkSync(materialized.body.real_path)
    symlinkSync(secretFile, materialized.body.real_path)
    const symlinkResp = await dispatcher.dispatch({
      method: 'GET',
      url: materialized.body.url,
    })
    assert.equal(symlinkResp.status, 400)
    assert.equal(symlinkResp.body.error, 'path-denied')
  })

  it('rejects SVG/HTML payloads with 415 on share-local', async () => {
    const rows = [
      {
        id: 'scene-svg-fake',
        category: 'scene',
        sub_category: '',
        name: 'Bad SVG',
        description: 'Fake image',
        media_type: 'image',
        media_url: 'https://assets.omnimux.ai/demo/fake.png',
        cover_url: '',
        tags: [],
        meta: {},
      },
    ]
    const { dispatcher } = makeFixture(rows, async () => new Response('<svg onload="alert(1)"></svg>', {
      status: 200,
      headers: { 'content-type': 'image/svg+xml' },
    }))
    const resp = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/assets/cloud/share-local',
      body: { id: 'scene-svg-fake' },
    })
    assert.equal(resp.status, 415)
    assert.equal(resp.body.error, 'unsupported-media-type')
  })

  it('streams NDJSON progress on cloud/save and cleans up when aborted', async () => {
    const rows = [
      {
        id: 'scene-stream-1',
        category: 'scene',
        sub_category: '',
        name: 'Stream Scene',
        description: 'Test streaming',
        media_type: 'image',
        media_url: 'https://assets.omnimux.ai/demo/stream.png',
        cover_url: '',
        tags: [],
        meta: {},
      },
    ]
    const half = VALID_PNG.subarray(0, 12)
    const rest = VALID_PNG.subarray(12)
    const { dispatcher, library } = makeFixture(rows, async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(half)
        setTimeout(() => {
          controller.enqueue(rest)
          controller.close()
        }, 5)
      },
    }), {
      status: 200,
      headers: { 'content-type': 'image/png', 'content-length': String(VALID_PNG.byteLength) },
    }))

    let registeredRoute = null
    registerAssetsRoutes({
      register(route) {
        registeredRoute = route
        return () => {}
      },
    }, dispatcher, {
      getConnection: () => ({ requestRejection: () => undefined }),
    })

    const req = makeMockReq(
      'POST',
      '/omnimux/assets/cloud/save',
      {
        host: '127.0.0.1',
        'content-type': 'application/json',
        accept: 'application/x-ndjson, application/json',
      },
      JSON.stringify({ id: 'scene-stream-1' }),
    )
    const res = makeMockRes()
    await registeredRoute.handler(req, res, { isLocal: true })
    assert.equal(res.statusCode, 200)
    assert.match(res.headers['content-type'], /application\/x-ndjson/)
    const events = res.bodyText().trim().split('\n').map((line) => JSON.parse(line))
    assert.ok(events.some((e) => e.type === 'progress' && e.loaded > 0))
    assert.equal(events[events.length - 1].type, 'done')
    assert.equal(library.list().length, 1)

    // Now test abort before completion -> must not create a second library record.
    const rows2 = [
      ...rows,
      {
        id: 'scene-abort-1',
        category: 'scene',
        sub_category: '',
        name: 'Abort Scene',
        description: 'Aborted',
        media_type: 'image',
        media_url: 'https://assets.omnimux.ai/demo/abort.png',
        cover_url: '',
        tags: [],
        meta: {},
      },
    ]
    const abortFixture = makeFixture(rows2, async (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }, { once: true })
    }))
    const controller = new AbortController()
    const savePromise = abortFixture.cloud.saveToLocal('scene-abort-1', { signal: controller.signal })
    setTimeout(() => controller.abort(), 10)
    await assert.rejects(() => savePromise, { name: 'AbortError' })
    assert.equal(abortFixture.library.list().length, 0)
  })
})
