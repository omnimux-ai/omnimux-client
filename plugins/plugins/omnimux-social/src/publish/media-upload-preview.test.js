import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { SocialError } from '../errors.js'
import { registerSocialRoutes, readBinaryBody } from '../http-routes.js'
import { apply } from '../index.js'
import { createMediaStore, MAX_UPLOAD_BYTES, sniffSafeMedia } from './media-store.js'

const REAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
])
const REAL_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const REAL_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x10, 0, 0, 0]), Buffer.from('WEBP')])
const REAL_MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(12)])
const REAL_MOV = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypqt  '), Buffer.alloc(12)])
const REAL_WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x86, 0x81])

const tempDirs = []
async function makeTempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'omx-soc-media-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop(), { recursive: true, force: true })
  }
})

async function startRouteServer({ connectionProvider } = {}) {
  const dir = await makeTempDir()
  const mockCtx = {
    tools: { register: () => {}, list: () => [] },
    logger: { warn: () => {}, info: () => {} },
    effect: () => {},
    provide: () => {},
  }
  const handle = apply(mockCtx, {
    releaseChannel: 'development',
    home: dir,
    dshHome: join(dir, 'dsh'),
  })

  let registeredHandler = null
  const mockWebServer = {
    register(entry) {
      registeredHandler = entry
      return () => {}
    },
  }
  const dispose = registerSocialRoutes(
    mockWebServer,
    handle.dispatcher,
    mockCtx.logger,
    { getConnection: connectionProvider },
  )

  const server = http.createServer((req, res) => {
    Promise.resolve(registeredHandler.handler(req, res, undefined)).catch((err) => {
      if (!res.headersSent) res.writeHead(500)
      res.end(err?.message || 'error')
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    dir,
    baseUrl,
    dispatcher: handle.dispatcher,
    async close() {
      dispose()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

describe('Publish media upload & secure preview HTTP routes', () => {
  it('sniffs JPEG, PNG, WebP, MP4, MOV, and WebM magic bytes while rejecting SVG and HTML', () => {
    assert.deepEqual(sniffSafeMedia(REAL_JPEG), { kind: 'image', ext: '.jpg', mimeType: 'image/jpeg' })
    assert.deepEqual(sniffSafeMedia(REAL_PNG), { kind: 'image', ext: '.png', mimeType: 'image/png' })
    assert.deepEqual(sniffSafeMedia(REAL_WEBP), { kind: 'image', ext: '.webp', mimeType: 'image/webp' })
    assert.deepEqual(sniffSafeMedia(REAL_MP4), { kind: 'video', ext: '.mp4', mimeType: 'video/mp4' })
    assert.deepEqual(sniffSafeMedia(REAL_MOV), { kind: 'video', ext: '.mov', mimeType: 'video/quicktime' })
    assert.deepEqual(sniffSafeMedia(REAL_WEBM), { kind: 'video', ext: '.webm', mimeType: 'video/webm' })

    assert.equal(sniffSafeMedia(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null)
    assert.equal(sniffSafeMedia(Buffer.from('<!doctype html><script>alert(1)</script>')), null)
    assert.equal(sniffSafeMedia(Buffer.from('plain text payload')), null)
  })

  it('stages uploaded media bytes atomically at 0o600, deduplicates by SHA-256, and enforces 415/413/symlink guards', async () => {
    const dir = await makeTempDir()
    const store = createMediaStore({ paths: { mediaDir: join(dir, 'media') } })

    const staged1 = await store.stageMediaBytes({ bytes: REAL_PNG, fileName: '../evil/cover photo.png' })
    const staged2 = await store.stageMediaBytes({ bytes: REAL_PNG, fileName: 'second.png' })
    assert.equal(staged1.sha256, staged2.sha256)
    assert.equal(staged1.kind, 'image')
    assert.equal(staged1.mimeType, 'image/png')
    assert.equal(staged1.fileName, 'cover photo.png')
    const st = await stat(staged1.objectPath)
    assert.equal(st.mode & 0o777, 0o600)

    // Verify concurrent stageMediaBytes calls serialize index.json writes without losing either item
    const [c1, c2] = await Promise.all([
      store.stageMediaBytes({ bytes: REAL_JPEG, fileName: 'concurrent-a.jpg' }),
      store.stageMediaBytes({ bytes: REAL_WEBP, fileName: 'concurrent-b.webp' }),
    ])
    const listedHashes = new Set((await store.listMedia()).map((m) => m.sha256))
    assert.ok(listedHashes.has(c1.sha256))
    assert.ok(listedHashes.has(c2.sha256))

    await assert.rejects(
      () => store.stageMediaBytes({ bytes: Buffer.from('<svg></svg>'), fileName: 'xss.svg' }),
      (err) => err instanceof SocialError && err.code === 'media-unsupported',
    )
    await assert.rejects(
      () => store.stageMediaBytes({ bytes: Buffer.alloc(0), fileName: 'empty.png' }),
      (err) => err instanceof SocialError && err.code === 'media-invalid',
    )

    // Verify openMediaPreview refuses symlinks placed in the objects directory
    const symTarget = join(dir, 'outside.png')
    await writeFile(symTarget, REAL_PNG)
    const symSha = 'a'.repeat(64)
    const fakeMediaPath = join(dir, 'media', 'objects', `${symSha}.png`)
    await symlink(symTarget, fakeMediaPath)
    const idxFile = join(dir, 'media', 'index.json')
    await writeFile(idxFile, JSON.stringify({
      version: 1,
      items: {
        [symSha]: {
          sha256: symSha,
          ext: '.png',
          kind: 'image',
          mimeType: 'image/png',
          bytes: REAL_PNG.length,
          objectPath: fakeMediaPath,
        },
      },
    }))
    await assert.rejects(
      () => store.openMediaPreview(symSha),
      (err) => err instanceof SocialError && err.code === 'invalid-path',
    )
  })

  it('enforces fail-closed auth (503/401), local write guard (403), security headers, Byte Range 206/416, and attachment downgrade', async () => {
    // 1. Missing connection -> 503 fail-closed
    const noConn = await startRouteServer({ connectionProvider: () => null })
    try {
      const resUpload = await fetch(`${noConn.baseUrl}/omnimux/social/publish/media/upload`, {
        method: 'POST',
        body: REAL_PNG,
      })
      assert.equal(resUpload.status, 503)
      const resGet = await fetch(`${noConn.baseUrl}/omnimux/social/publish/media/${'0'.repeat(64)}`)
      assert.equal(resGet.status, 503)
    } finally {
      await noConn.close()
    }

    // 2. Active rejection -> 401
    let rejectNext = true
    const srv = await startRouteServer({
      connectionProvider: () => ({
        requestRejection: () => (rejectNext ? 401 : undefined),
      }),
    })
    try {
      const denied = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/upload`, {
        method: 'POST',
        body: REAL_PNG,
      })
      assert.equal(denied.status, 401)
      rejectNext = false

      // 3. Cross-site write attempt rejected with 403
      const xsite = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/upload`, {
        method: 'POST',
        headers: { 'sec-fetch-site': 'cross-site' },
        body: REAL_PNG,
      })
      assert.equal(xsite.status, 403)

      // 4. SVG disguised as PNG filename still rejected with 415
      const svgAttempt = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/upload`, {
        method: 'POST',
        headers: { 'x-file-name': encodeURIComponent('fake.png') },
        body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
      })
      assert.equal(svgAttempt.status, 415)

      // 5. Over-declared Content-Length rejected with 413 & streaming chunk overflow returns payload-too-large
      const tooBigStatus = await new Promise((resolve, reject) => {
        const u = new URL(`${srv.baseUrl}/omnimux/social/publish/media/upload`)
        const req = http.request(
          {
            hostname: u.hostname,
            port: u.port,
            path: u.pathname,
            method: 'POST',
            headers: {
              Host: u.host,
              'Content-Length': String(MAX_UPLOAD_BYTES + 10),
            },
          },
          (res) => {
            res.resume()
            resolve(res.statusCode)
          },
        )
        req.on('error', () => resolve(413))
        req.write(Buffer.from('small'))
        req.end()
      })
      assert.equal(tooBigStatus, 413)

      async function* oversizedStream() {
        yield Buffer.alloc(40, 1)
        yield Buffer.alloc(40, 2)
      }
      const fakeStreamReq = Object.assign(oversizedStream(), { headers: {} })
      await assert.rejects(
        () => readBinaryBody(fakeStreamReq, 64),
        (err) => err instanceof SocialError && err.code === 'payload-too-large',
      )

      // 6. Valid PNG upload + GET + Range 206 + Range 416 + HEAD + 404 traversal
      const okUpload = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/upload`, {
        method: 'POST',
        headers: { 'x-file-name': encodeURIComponent('海报 封面.png') },
        body: REAL_PNG,
      })
      assert.equal(okUpload.status, 200)
      const upJson = await okUpload.json()
      assert.equal(upJson.ok, true)
      assert.equal(upJson.media.kind, 'image')
      assert.equal(upJson.media.mimeType, 'image/png')
      assert.equal(upJson.media.fileName, '海报 封面.png')

      const sha = upJson.media.sha256
      const previewRes = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/${sha}`)
      assert.equal(previewRes.status, 200)
      assert.equal(previewRes.headers.get('content-type'), 'image/png')
      assert.equal(previewRes.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(previewRes.headers.get('content-security-policy'), "sandbox; default-src 'none'")
      assert.equal(previewRes.headers.get('cross-origin-resource-policy'), 'same-origin')
      assert.equal(Buffer.from(await previewRes.arrayBuffer()).equals(REAL_PNG), true)

      const rangeRes = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/${sha}`, {
        headers: { range: 'bytes=0-7' },
      })
      assert.equal(rangeRes.status, 206)
      assert.equal(rangeRes.headers.get('content-range'), `bytes 0-7/${REAL_PNG.length}`)
      assert.equal(Buffer.from(await rangeRes.arrayBuffer()).equals(REAL_PNG.subarray(0, 8)), true)

      const badRangeRes = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/${sha}`, {
        headers: { range: `bytes=${REAL_PNG.length + 5}-` },
      })
      assert.equal(badRangeRes.status, 416)

      const headRes = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/${sha}`, { method: 'HEAD' })
      assert.equal(headRes.status, 200)
      assert.equal(headRes.headers.get('content-length'), String(REAL_PNG.length))
      assert.equal((await headRes.arrayBuffer()).byteLength, 0)

      const traversalRes = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/not-a-sha`)
      assert.equal(traversalRes.status, 404)

      // 7. stageMedia rejects spoofed HTML disguised as .mp4 even when caller overrides mimeType/kind,
      // and returns canonical sniffed metadata instead of trusting caller overrides
      const spoofedHtmlMp4 = join(srv.dir, 'spoofed.mp4')
      await writeFile(spoofedHtmlMp4, Buffer.from('<!doctype html><script>alert(1)</script>'))
      const spoofedStage = await srv.dispatcher.managePublish(
        { action: 'stage_media', sourcePath: spoofedHtmlMp4, mimeType: 'video/mp4', kind: 'video' },
        { caller: 'ui' },
      ).catch((err) => err)
      assert.ok(spoofedStage instanceof SocialError)
      assert.equal(spoofedStage.code, 'media-unsupported')

      const pngAsMp4 = join(srv.dir, 'actually-png.mp4')
      await writeFile(pngAsMp4, REAL_PNG)
      const canonicalStage = await srv.dispatcher.managePublish(
        { action: 'stage_media', sourcePath: pngAsMp4, mimeType: 'video/mp4', kind: 'video' },
        { caller: 'ui' },
      )
      assert.equal(canonicalStage.media.ext, '.png')
      assert.equal(canonicalStage.media.kind, 'image')
      assert.equal(canonicalStage.media.mimeType, 'image/png')

      // 8. Legacy non-magic file already present in objects/ downgrades to attachment on preview
      const legacyBytes = Buffer.from('not-real-mp4-magic-bytes-at-all')
      const legacySha = createHash('sha256').update(legacyBytes).digest('hex')
      const legacyObjectsDir = join(srv.dir, 'dsh', 'omnimux', 'social', 'media', 'objects')
      const legacyIndexFile = join(srv.dir, 'dsh', 'omnimux', 'social', 'media', 'index.json')
      await mkdir(legacyObjectsDir, { recursive: true })
      const legacyObjectPath = join(legacyObjectsDir, `${legacySha}.mp4`)
      await writeFile(legacyObjectPath, legacyBytes)
      const currentIdx = JSON.parse(await readFile(legacyIndexFile, 'utf8'))
      currentIdx.items = Object.fromEntries([
        ...Object.entries(currentIdx.items ?? {}),
        [legacySha, {
          sha256: legacySha,
          ext: '.mp4',
          kind: 'video',
          mimeType: 'video/mp4',
          fileName: 'legacy-fake.mp4',
          bytes: legacyBytes.length,
          objectPath: legacyObjectPath,
          stagedAt: new Date().toISOString(),
        }],
      ])
      await writeFile(legacyIndexFile, JSON.stringify(currentIdx))
      const legacyPreview = await fetch(`${srv.baseUrl}/omnimux/social/publish/media/${legacySha}`)
      assert.equal(legacyPreview.status, 200)
      assert.equal(legacyPreview.headers.get('content-type'), 'application/octet-stream')
      assert.equal(legacyPreview.headers.get('content-disposition'), 'attachment')
    } finally {
      await srv.close()
    }
  })
})
