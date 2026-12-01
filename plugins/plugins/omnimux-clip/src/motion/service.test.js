import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher, registerClipRoutes } from '../http/routes.js'
import { collectUnreferencedBlobs, createClipVaultMediaProvider } from '../media/clipVault.js'
import { ensureClipDirs, motionLedgerPath, resolveClipPaths } from '../paths.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipTools } from '../tools.js'
import { createMotionClipService } from './service.js'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function fakeMp4Bytes(tag) {
  return Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x18]),
    Buffer.from('ftypisom'),
    Buffer.from([0x00, 0x00, 0x02, 0x00]),
    Buffer.from(`isommp41-${tag}-payload`),
  ])
}

function makeFixture(t, extra = {}) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-motion-svc-')))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
  const store = createProjectStore({ paths })
  let renderCalls = 0

  const renderer = extra.renderer ?? (async ({ spec, outputMp4Path }) => {
    renderCalls += 1
    const bytes = fakeMp4Bytes(`${spec.name}-${JSON.stringify(spec.params)}-r${renderCalls}`)
    writeFileSync(outputMp4Path, bytes)
    return {
      probe: { codec: 'h264', pixFmt: 'yuv420p', width: spec.width, height: spec.height, nbFrames: spec.totalFrames, durationSec: spec.durationSec },
      previewBuffers: { start: TINY_PNG, mid: TINY_PNG, end: TINY_PNG },
      blockedRequests: 0,
      ffmpegVersion: '7.1',
    }
  })

  const service = createMotionClipService({
    paths,
    getMediaResolver: extra.getMediaResolver,
    getAssetLibrary: extra.getAssetLibrary,
    getWorkflowClip: extra.getWorkflowClip,
    renderer,
    chromeProbe: extra.chromeProbe ?? (async () => '/mock/chrome'),
    ffmpegProbe: extra.ffmpegProbe ?? (async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: '7.1', missing: false })),
  })

  const dispatcher = createClipDispatcher({ paths, store, motionService: service })
  const tools = createClipTools({ store, motionService: service })
  const motionTool = tools.find((tool) => tool.name === 'clip_motion_clip')

  let handler
  registerClipRoutes({ register(route) { handler = route.handler; return () => {} } }, dispatcher, {
    getConnection: () => ({
      requestRejection: (req) => req.headers['deny-auth'] ? 401 : undefined,
    }),
  })

  t.after(() => {
    service.dispose()
    rmSync(home, { recursive: true, force: true })
  })

  async function callHttp(method, path, body, headers = {}) {
    const chunks = body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]
    const req = Object.assign(Readable.from(chunks), {
      method,
      url: `/omnimux-clip/api${path}`,
      headers: { host: '127.0.0.1:45120', ...headers },
    })
    const resObj = { headers: {}, status: 0, raw: Buffer.alloc(0), body: null }
    await handler(req, {
      writeHead(status, hdrs = {}) {
        resObj.status = status
        resObj.headers = Object.fromEntries(Object.entries(hdrs).map(([k, v]) => [k.toLowerCase(), v]))
      },
      end(chunk) {
        if (chunk !== undefined && chunk !== null) {
          resObj.raw = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
          if (String(resObj.headers['content-type'] || '').includes('application/json')) {
            resObj.body = JSON.parse(resObj.raw.toString('utf8'))
          }
        }
      },
    })
    return resObj
  }

  return { home, paths, service, motionTool, callHttp, getRenderCalls: () => renderCalls }
}

describe('motion clip service and HTTP parity', () => {
  it('supports validateOnly, versioned render to clip-vault, expectedVersion 409 lock, GC protection, and delete', async (t) => {
    const fx = makeFixture(t)
    const sampleHtml = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(() => {})</script></body></html>'

    // 1. validateOnly does not invoke renderer or create files
    const check = await fx.motionTool.execute({
      action: 'render',
      html: sampleHtml,
      params: { metric: 32 },
      validateOnly: true,
    })
    assert.equal(check.valid, true)
    assert.equal(check.runtime.chromeAvailable, true)
    assert.equal(check.runtime.ffmpegAvailable, true)
    assert.equal(fx.getRenderCalls(), 0)

    // 2. Render v1
    const v1 = await fx.motionTool.execute({
      action: 'render',
      name: 'Revenue Lift',
      html: sampleHtml,
      params: { metric: 32 },
      durationSec: 2,
      fps: 30,
    })
    assert.match(v1.motionClipId, /^mc_/)
    assert.equal(v1.version, 1)
    assert.equal(v1.vaultHandle.scope, 'clip-vault')
    assert.equal(v1.vaultHandle.sha256, v1.sha256)

    // 3. Stale or missing expectedVersion throws 409 motion-version-conflict
    await assert.rejects(
      () => fx.motionTool.execute({
        action: 'render',
        motionClipId: v1.motionClipId,
        expectedVersion: 99,
        params: { metric: 48 },
      }),
      (err) => err instanceof ClipDomainError && err.code === 'motion-version-conflict' && err.details?.currentVersion === 1,
    )

    // 4. params-only update reuses HTML and bumps version to 2
    const v2 = await fx.motionTool.execute({
      action: 'render',
      motionClipId: v1.motionClipId,
      expectedVersion: 1,
      params: { metric: 48 },
    })
    assert.equal(v2.version, 2)
    assert.notEqual(v2.sha256, v1.sha256)

    const fetched = await fx.motionTool.execute({ action: 'get', motionClipId: v1.motionClipId })
    assert.equal(fetched.html, sampleHtml)
    assert.deepEqual(fetched.params, { metric: 48 })
    assert.equal(fetched.versions.length, 2)

    // 5. clip-vault GC protects active motion clip blobs
    const gcRes = collectUnreferencedBlobs({ paths: fx.paths, graceMs: 0 })
    assert.equal(gcRes.removed, 0)
    const vault = createClipVaultMediaProvider({ paths: fx.paths })
    assert.equal((await vault.stat(v2.vaultHandle)).status, 'ok')

    // 6. Delete removes motion ledger without deleting referenced clip-vault blobs
    const delRes = await fx.motionTool.execute({ action: 'delete', motionClipId: v1.motionClipId })
    assert.equal(delRes.deleted, true)
    assert.equal(existsSync(join(fx.paths.motionDir, v1.motionClipId)), false)
    assert.equal((await vault.stat(v2.vaultHandle)).status, 'ok')
  })

  it('enforces HTTP fail-closed auth (401/503), 413 body limit, and PNG preview security headers', async (t) => {
    const fx = makeFixture(t)
    const html = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(() => {})</script></body></html>'

    // Auth denied -> 401
    const unauth = await fx.callHttp('GET', '/motion-clips', undefined, { 'deny-auth': '1' })
    assert.equal(unauth.status, 401)

    // Connection missing -> 503 fail-closed
    const dispatcher = createClipDispatcher({ paths: fx.paths, motionService: fx.service })
    let noConnHandler
    registerClipRoutes({ register(route) { noConnHandler = route.handler; return () => {} } }, dispatcher, {})
    const noConnRes = { status: 0 }
    await noConnHandler(
      Object.assign(Readable.from([]), { method: 'GET', url: '/omnimux-clip/api/motion-clips', headers: { host: '127.0.0.1' } }),
      { writeHead(s) { noConnRes.status = s }, end() {} },
    )
    assert.equal(noConnRes.status, 503)

    // Over 512 KiB POST body -> 413 schema-too-large
    const hugeBody = Buffer.from(JSON.stringify({ html: `<div>${'x'.repeat(520 * 1024)}</div>` }))
    const tooLarge = await fx.callHttp('POST', '/motion-clips/render', hugeBody)
    assert.equal(tooLarge.status, 413)
    assert.equal(tooLarge.body.error, 'schema-too-large')

    // Valid HTTP create -> 201, get preview PNG with nosniff + sandbox CSP
    const created = await fx.callHttp('POST', '/motion-clips/render', { html, name: 'HTTP Render' })
    assert.equal(created.status, 201)
    assert.equal(created.body.version, 1)

    const preview = await fx.callHttp('GET', `/motion-clips/${created.body.motionClipId}/preview/0`)
    assert.equal(preview.status, 200)
    assert.equal(preview.headers['content-type'], 'image/png')
    assert.equal(preview.headers['x-content-type-options'], 'nosniff')
    assert.equal(preview.headers['content-security-policy'], "sandbox; default-src 'none'")
    assert.equal(preview.headers['cross-origin-resource-policy'], 'same-origin')
    assert.equal(createHash('sha256').update(preview.raw).digest('hex'), createHash('sha256').update(TINY_PNG).digest('hex'))
  })

  it('fails closed with 503 diagnostic codes when Chromium or FFmpeg binaries are missing', async (t) => {
    const html = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(() => {})</script></body></html>'
    const noChrome = makeFixture(t, {
      chromeProbe: async () => null,
      renderer: async () => {
        throw new ClipDomainError('motion-chrome-missing', 'Chromium missing')
      },
    })
    const resChrome = await noChrome.callHttp('POST', '/motion-clips/render', { html })
    assert.equal(resChrome.status, 503)
    assert.equal(resChrome.body.error, 'motion-chrome-missing')

    const noFfmpeg = makeFixture(t, {
      ffmpegProbe: async () => ({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', version: null, missing: true }),
      renderer: async () => {
        throw new ClipDomainError('motion-ffmpeg-missing', 'FFmpeg missing')
      },
    })
    const resFfmpeg = await noFfmpeg.callHttp('POST', '/motion-clips/render', { html })
    assert.equal(resFfmpeg.status, 503)
    assert.equal(resFfmpeg.body.error, 'motion-ffmpeg-missing')
  })

  it('serializes expectedVersion updates under concurrency and maps asset/ledger domain errors', async (t) => {
    const fx = makeFixture(t, {
      renderer: async ({ spec, outputMp4Path }) => {
        await new Promise((resolve) => setTimeout(resolve, 40))
        writeFileSync(outputMp4Path, fakeMp4Bytes(`${spec.name}-${JSON.stringify(spec.params)}`))
        return {
          probe: { codec: 'h264', pixFmt: 'yuv420p', width: spec.width, height: spec.height, nbFrames: spec.totalFrames, durationSec: spec.durationSec },
          previewBuffers: { start: TINY_PNG, mid: TINY_PNG, end: TINY_PNG },
          blockedRequests: 0,
          ffmpegVersion: '7.1',
        }
      },
    })
    const html = '<html><body><script>window.__OMNIMUX_MOTION__.onFrame(() => {})</script></body></html>'
    const v1 = await fx.service.render({ name: 'Race Clip', html, params: { step: 1 } })
    assert.equal(v1.version, 1)

    // Fire two concurrent expectedVersion: 1 updates -> strictly 1 succeeds as v2, 1 fails 409 conflict
    const results = await Promise.allSettled([
      fx.service.render({ motionClipId: v1.motionClipId, expectedVersion: 1, params: { step: 2 } }),
      fx.service.render({ motionClipId: v1.motionClipId, expectedVersion: 1, params: { step: 3 } }),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    assert.equal(fulfilled.length, 1)
    assert.equal(fulfilled[0].value.version, 2)
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0].reason.code, 'motion-version-conflict')
    assert.equal(rejected[0].reason.details?.currentVersion, 2)

    // Corrupt meta.json -> HTTP 500 motion-render-failed (never 400 invalid-json)
    writeFileSync(motionLedgerPath(fx.paths, v1.motionClipId), '{not valid json')
    const corruptRes = await fx.callHttp('GET', `/motion-clips/${v1.motionClipId}`)
    assert.equal(corruptRes.status, 500)
    assert.equal(corruptRes.body.error, 'motion-render-failed')

    // resolveSceneAssets boundary / missing mapping
    const boundaryFx = makeFixture(t, {
      getMediaResolver: () => ({
        stat: async () => ({ status: 'missing' }),
        open: async () => { throw new Error('should not open') },
      }),
      getWorkflowClip: () => ({
        resolveProjectAsset() {
          const err = new Error('outside workspace')
          err.code = 'outside-project-boundary'
          throw err
        },
      }),
    })
    const deniedRes = await boundaryFx.callHttp('POST', '/motion-clips/render', {
      html,
      assets: [{ alias: 'a', workspaceId: 'ws_1', projectAssetId: 'pa_foreign' }],
    })
    assert.equal(deniedRes.status, 403)
    assert.equal(deniedRes.body.error, 'path-denied')

    const missingRes = await boundaryFx.callHttp('POST', '/motion-clips/render', {
      html,
      assets: [{ alias: 'a', libraryAssetId: 'ast_missing', fileId: 'fil_missing' }],
    })
    assert.equal(missingRes.status, 400)
    assert.equal(missingRes.body.error, 'media_missing')
  })
})
