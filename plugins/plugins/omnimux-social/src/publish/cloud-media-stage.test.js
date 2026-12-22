import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { resolvePublicHost } from '../../lib/host-kit.js'
import { createSocialDispatcher } from '../dispatcher.js'
import { httpStatusForError } from '../errors.js'
import { createCloudMediaStager, downloadPublicMediaBytes, isReviewedCloudMediaProxyHost } from './cloud-media-stage.js'
import { createMediaStore } from './media-store.js'
import { createPublishOrchestrator } from './orchestrator.js'

const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
const MP4_BYTES = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00])

function makeMockRequestImpl(responder) {
  const calls = []
  const requestImpl = (url, options, onResponse) => {
    calls.push({ url, options })
    const req = new EventEmitter()
    req.destroyed = false
    req.destroy = () => {
      req.destroyed = true
    }
    req.end = () => {
      queueMicrotask(() => {
        if (req.destroyed) return
        const spec = typeof responder === 'function' ? responder(url, options, calls.length - 1) : responder
        if (spec?.error) {
          req.emit('error', spec.error)
          return
        }
        const res = new EventEmitter()
        res.statusCode = spec.statusCode ?? 200
        res.headers = spec.headers ?? {}
        res.destroyed = false
        res.resume = () => {}
        res.destroy = () => {
          res.destroyed = true
        }
        onResponse(res)
        if (spec.hang) return
        if (spec.chunks) {
          for (const chunk of spec.chunks) {
            if (res.destroyed || req.destroyed) return
            res.emit('data', chunk)
          }
          if (!res.destroyed && !req.destroyed) res.emit('end')
          return
        }
        if (!res.destroyed && !req.destroyed) {
          if (spec.body && spec.body.length > 0) res.emit('data', spec.body)
          res.emit('end')
        }
      })
    }
    return req
  }
  return { requestImpl, calls }
}

const publicResolveHost = async (rawUrl) => ({
  url: new URL(rawUrl),
  host: new URL(rawUrl).hostname,
  addresses: [{ address: '93.184.216.34', family: 4 }],
})

let tempDir
let mediaStore

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'social-cloud-stage-'))
  mediaStore = createMediaStore({ paths: { mediaDir: join(tempDir, 'media') } })
})

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe('omnimux-social cloud media staging & security boundaries', () => {
  it('stages validated public MP4 and JPEG cloud assets directly to publish media-store without mutating local asset library', async () => {
    let localSaveCalls = 0
    const { requestImpl, calls } = makeMockRequestImpl((url) => ({
      statusCode: 200,
      body: url.includes('video') ? MP4_BYTES : JPEG_BYTES,
    }))
    const assetLibraryService = {
      resolveCloudMedia: (id) => ({
        id,
        name: id === 'vid-1' ? 'Mariam outside' : 'City Street',
        category: id === 'vid-1' ? 'character' : 'scene',
        mediaType: id === 'vid-1' ? 'video' : 'image',
        url: id === 'vid-1' ? 'https://assets.omnimux.ai/video.mp4' : 'https://assets.omnimux.ai/city.jpg',
        ext: id === 'vid-1' ? '.mp4' : '.jpg',
      }),
      saveTypedAsset: () => {
        localSaveCalls += 1
        throw new Error('local library must never be mutated')
      },
    }

    const stager = createCloudMediaStager({
      mediaStore,
      getAssetLibraryService: () => assetLibraryService,
      resolveHostImpl: publicResolveHost,
      requestImpl,
    })

    const videoStaged = await stager.stageCloudMedia({ cloudAssetId: 'vid-1', kind: 'video' })
    assert.equal(videoStaged.kind, 'video')
    assert.equal(videoStaged.cloudAssetId, 'vid-1')
    assert.equal(videoStaged.fileName, 'Mariam outside.mp4')
    assert.match(videoStaged.sha256, /^[a-f0-9]{64}$/)

    const imageStaged = await stager.stageCloudMedia({ cloudAssetId: 'img-1', kind: 'image' })
    assert.equal(imageStaged.kind, 'image')
    assert.equal(imageStaged.fileName, 'City Street.jpg')

    assert.equal(calls[0].options.agent, false)
    assert.equal(calls[0].options.servername, 'assets.omnimux.ai')
    assert.equal(typeof calls[0].options.lookup, 'function')
    assert.equal(localSaveCalls, 0)
    const listed = await mediaStore.listMedia()
    assert.equal(listed.length, 2)
  })

  it('fails closed on missing service (503), unknown id (404), voice preview (403), invalid kind (400), oversize (413), and HTML/SVG spoofing (415)', async () => {
    const missingSvc = createCloudMediaStager({ mediaStore, getAssetLibraryService: () => null })
    await assert.rejects(
      () => missingSvc.stageCloudMedia({ cloudAssetId: 'vid-1' }),
      (err) => httpStatusForError(err) === 503 && err.code === 'runtime-unavailable',
    )

    const catalogErrors = new Map([
      ['missing', Object.assign(new Error('not found'), { code: 'catalog-not-found' })],
      ['voice', Object.assign(new Error('listen-only'), { code: 'voice-preview-only' })],
    ])
    const { requestImpl } = makeMockRequestImpl((url) => {
      if (url.includes('too-big-header')) return { statusCode: 200, headers: { 'content-length': '2000' }, body: JPEG_BYTES }
      if (url.includes('too-big-stream')) return { statusCode: 200, chunks: [Buffer.alloc(150), Buffer.alloc(150)] }
      if (url.includes('fake-html')) return { statusCode: 200, body: Buffer.from('<!doctype html><html>blocked</html>') }
      if (url.includes('fake-svg')) return { statusCode: 200, body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') }
      return { statusCode: 200, body: JPEG_BYTES }
    })

    const svc = {
      resolveCloudMedia: (id) => {
        if (catalogErrors.has(id)) throw catalogErrors.get(id)
        if (id === 'img-row') return { id, name: 'Scene', mediaType: 'image', url: 'https://assets.omnimux.ai/ok.jpg', ext: '.jpg' }
        return { id, name: 'Bad', mediaType: 'video', url: `https://assets.omnimux.ai/${id}.mp4`, ext: '.mp4' }
      },
    }
    const stager = createCloudMediaStager({
      mediaStore,
      getAssetLibraryService: () => svc,
      resolveHostImpl: publicResolveHost,
      requestImpl,
      maxBytes: 256,
      timeoutMs: 2000,
    })

    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: '' }), (e) => httpStatusForError(e) === 400)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'missing' }), (e) => httpStatusForError(e) === 404)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'voice' }), (e) => httpStatusForError(e) === 403)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'img-row', kind: 'video' }), (e) => httpStatusForError(e) === 400)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'too-big-header', kind: 'video' }), (e) => httpStatusForError(e) === 413)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'too-big-stream', kind: 'video' }), (e) => httpStatusForError(e) === 413)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'fake-html', kind: 'video' }), (e) => httpStatusForError(e) === 415)
    await assert.rejects(() => stager.stageCloudMedia({ cloudAssetId: 'fake-svg', kind: 'video' }), (e) => httpStatusForError(e) === 415)

    const { requestImpl: hangReq } = makeMockRequestImpl({ statusCode: 200, hang: true })
    await assert.rejects(
      () => downloadPublicMediaBytes('https://assets.omnimux.ai/slow.mp4', {
        resolveHostImpl: publicResolveHost,
        requestImpl: hangReq,
        timeoutMs: 60,
      }),
      (e) => httpStatusForError(e) === 504 && e.code === 'ipc-timeout',
    )
  })

  it('blocks private hosts/IPs, non-HTTPS protocols, private redirects, excessive redirect hops, and strips auth headers', async () => {
    await assert.rejects(
      () => downloadPublicMediaBytes('http://assets.omnimux.ai/clip.mp4', { resolveHostImpl: publicResolveHost }),
      (e) => httpStatusForError(e) === 400,
    )
    await assert.rejects(
      () => downloadPublicMediaBytes('https://127.0.0.1/clip.mp4', { resolveHostImpl: resolvePublicHost }),
      (e) => httpStatusForError(e) === 403,
    )
    await assert.rejects(
      () => downloadPublicMediaBytes('https://169.254.169.254/latest/meta-data', { resolveHostImpl: resolvePublicHost }),
      (e) => httpStatusForError(e) === 403,
    )

    const { requestImpl: privateRedirectReq } = makeMockRequestImpl({
      statusCode: 302,
      headers: { location: 'https://192.168.1.10/secret.mp4' },
    })
    await assert.rejects(
      () => downloadPublicMediaBytes('https://assets.omnimux.ai/a.mp4', {
        resolveHostImpl: resolvePublicHost,
        requestImpl: privateRedirectReq,
      }),
      (e) => httpStatusForError(e) === 403,
    )

    const { requestImpl: loopReq } = makeMockRequestImpl({
      statusCode: 302,
      headers: { location: 'https://assets.omnimux.ai/next.mp4' },
    })
    await assert.rejects(
      () => downloadPublicMediaBytes('https://assets.omnimux.ai/a.mp4', {
        resolveHostImpl: publicResolveHost,
        requestImpl: loopReq,
        maxRedirects: 2,
      }),
      (e) => httpStatusForError(e) === 502,
    )

    const { requestImpl: okRedirectReq, calls } = makeMockRequestImpl((_, __, idx) => (
      idx === 0
        ? { statusCode: 302, headers: { location: 'https://cdn.other.example/video.mp4' } }
        : { statusCode: 200, body: MP4_BYTES }
    ))
    const out = await downloadPublicMediaBytes('https://assets.omnimux.ai/a.mp4', {
      resolveHostImpl: publicResolveHost,
      requestImpl: okRedirectReq,
    })
    assert.equal(out.finalUrl, 'https://cdn.other.example/video.mp4')
    assert.equal(out.bytes.equals(MP4_BYTES), true)
    assert.equal(calls.length, 2)
    assert.equal(calls[1].options.headers?.Authorization, undefined)
    assert.equal(calls[1].options.headers?.Cookie, undefined)
  })

  it('wires cloudAssetId through orchestrator & dispatcher stage_media and rejects ambiguous sourcePath+cloudAssetId', async () => {
    const { requestImpl } = makeMockRequestImpl({ statusCode: 200, body: MP4_BYTES })
    const cloudMediaStager = createCloudMediaStager({
      mediaStore,
      getAssetLibraryService: () => ({
        resolveCloudMedia: (id) => ({ id, name: 'Demo', mediaType: 'video', url: 'https://assets.omnimux.ai/demo.mp4', ext: '.mp4' }),
      }),
      resolveHostImpl: publicResolveHost,
      requestImpl,
    })
    const orchestrator = createPublishOrchestrator({
      accountsStore: { list: async () => [] },
      driver: {},
      mediaStore,
      recordsStore: { getAll: async () => [] },
      riskController: {},
      cloudMediaStager,
    })
    const dispatcher = createSocialDispatcher({
      driver: {},
      accountsStore: { list: async () => [] },
      loginFlow: {},
      teamClient: {},
      configStore: {},
      riskController: {},
      publishOrchestrator: orchestrator,
      analyticsService: {},
    })

    const res = await dispatcher.managePublish({ action: 'stage_media', cloudAssetId: 'vid-demo', kind: 'video' }, { caller: 'ui' })
    assert.equal(res.ok, true)
    assert.equal(res.media.cloudAssetId, 'vid-demo')
    assert.equal(res.media.kind, 'video')

    await assert.rejects(
      () => dispatcher.managePublish({ action: 'stage_media', cloudAssetId: 'vid-demo', sourcePath: '/tmp/a.mp4' }, { caller: 'agent' }),
      (e) => httpStatusForError(e) === 400 && e.code === 'invalid-input',
    )

    // Public IP literals must omit TLS servername (preventing ERR_INVALID_ARG_VALUE)
    const { requestImpl: ipReq, calls: ipCalls } = makeMockRequestImpl({ statusCode: 200, body: MP4_BYTES })
    const ipOut = await downloadPublicMediaBytes('https://93.184.216.34/clip.mp4', {
      resolveHostImpl: publicResolveHost,
      requestImpl: ipReq,
    })
    assert.equal(ipOut.bytes.equals(MP4_BYTES), true)
    assert.equal(Object.hasOwn(ipCalls[0].options, 'servername'), false)

    // Sniff kind mismatch must fail BEFORE writing anything to mediaStore
    let storeWriteCount = 0
    const spyStore = {
      stageMediaBytes: async (...args) => {
        storeWriteCount += 1
        return mediaStore.stageMediaBytes(...args)
      },
    }
    const { requestImpl: jpegReq } = makeMockRequestImpl({ statusCode: 200, body: JPEG_BYTES })
    const spyStager = createCloudMediaStager({
      mediaStore: spyStore,
      getAssetLibraryService: () => ({
        resolveCloudMedia: (id) => ({ id, name: 'Spoofed', url: 'https://assets.omnimux.ai/x.mp4', ext: '.mp4' }),
      }),
      resolveHostImpl: publicResolveHost,
      requestImpl: jpegReq,
    })
    await assert.rejects(
      () => spyStager.stageCloudMedia({ cloudAssetId: 'spoof', kind: 'video' }),
      (e) => httpStatusForError(e) === 400 && e.code === 'media-invalid',
    )
    assert.equal(storeWriteCount, 0)
  })

  it('allows 198.18.0.0/15 fake-IP only for reviewed apex and catalog media hosts', async () => {
    const fakeProxyLookup = async () => [{ address: '198.18.31.188', family: 4 }]
    const fakeResolve = (u, opts) => resolvePublicHost(u, { ...opts, lookup: fakeProxyLookup })
    const { requestImpl, calls } = makeMockRequestImpl({ statusCode: 200, body: MP4_BYTES })

    for (const host of ['omnimux.ai', 'assets.omnimux.ai', 'files.omnimux.ai', 'media.aftermark.ai', 'media.aftermark.workers.dev']) {
      assert.equal(isReviewedCloudMediaProxyHost(host), true)
    }
    for (const host of [
      'evil.example',
      'attacker.workers.dev',
      'notomnimux.ai',
      '198.18.31.188',
      '.omnimux.ai',
      '..omnimux.ai',
      'foo..omnimux.ai',
      'omnimux.ai%evil.com',
      'omnimux.ai...',
      'foo.omnimux.ai\n',
      null,
      undefined,
    ]) {
      assert.equal(isReviewedCloudMediaProxyHost(host), false)
    }

    const apexOut = await downloadPublicMediaBytes('https://omnimux.ai/api/reference-templates/portrait/asset/front', {
      resolveHostImpl: fakeResolve,
      requestImpl,
    })
    assert.equal(apexOut.bytes.equals(MP4_BYTES), true)
    assert.equal(calls[0].options.servername, 'omnimux.ai')
    let pinnedIp = null
    calls[0].options.lookup('omnimux.ai', { all: false }, (_err, ip) => { pinnedIp = ip })
    assert.equal(pinnedIp, '198.18.31.188')

    const workerOut = await downloadPublicMediaBytes('https://media.aftermark.workers.dev/clip.mp4', {
      resolveHostImpl: fakeResolve,
      requestImpl,
    })
    assert.equal(workerOut.bytes.equals(MP4_BYTES), true)

    await assert.rejects(
      () => downloadPublicMediaBytes('https://evil.example/clip.mp4', { resolveHostImpl: fakeResolve, requestImpl }),
      (e) => httpStatusForError(e) === 403,
    )
    await assert.rejects(
      () => downloadPublicMediaBytes('https://198.18.31.188/clip.mp4', { resolveHostImpl: fakeResolve, requestImpl }),
      (e) => httpStatusForError(e) === 403,
    )
    await assert.rejects(
      () => downloadPublicMediaBytes('https://omnimux.ai/clip.mp4', {
        resolveHostImpl: (u, opts) => resolvePublicHost(u, { ...opts, lookup: async () => [{ address: '127.0.0.1', family: 4 }] }),
        requestImpl,
      }),
      (e) => httpStatusForError(e) === 403,
    )
  })
})
