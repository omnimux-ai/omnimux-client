import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher, registerClipRoutes } from '../http/routes.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipVaultMediaProvider, persistToClipVault, inspectStagedMedia, sniffMime } from './clipVault.js'
import {
  computeProxyDimensions,
  createProxyTranscodeService,
  normalizeProxyPreset,
  probeProxyCapabilities,
} from './proxyTranscode.js'

const MP4_HEADER = Buffer.from([
  0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
  0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
])

async function createTempEnv() {
  const homeDir = await mkdtemp(join(tmpdir(), 'clip-proxy-test-'))
  const paths = ensureClipDirs(resolveClipPaths({ homeDir }))
  return {
    homeDir,
    paths,
    async cleanup() {
      await rm(homeDir, { recursive: true, force: true })
    },
  }
}

function buildMockMp4Bytes(label, totalBytes = 64) {
  const tag = Buffer.from(String(label))
  const size = Math.max(MP4_HEADER.length + tag.length, totalBytes)
  const buf = Buffer.alloc(size)
  MP4_HEADER.copy(buf, 0)
  tag.copy(buf, MP4_HEADER.length)
  return buf
}

async function createMockMp4Fixture(filePath, label, { totalBytes = 64 } = {}) {
  const bytes = buildMockMp4Bytes(label, totalBytes)
  await writeFile(filePath, bytes)
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
}

function createMockFfmpegHarness({ width = 1080, height = 1920, duration = '0.5', hasAudio = true, outputBytes = 300 * 1024 } = {}) {
  const calls = []
  const bin = { ffmpeg: 'mock-ffmpeg', ffprobe: 'mock-ffprobe', missing: false }
  const runChild = (cmd, args) => {
    if (cmd === bin.ffprobe) {
      const stdout = JSON.stringify({
        streams: [
          { codec_type: 'video', codec_name: 'h264', width, height, avg_frame_rate: '24/1' },
          ...(hasAudio ? [{ codec_type: 'audio', codec_name: 'aac' }] : []),
        ],
        format: { duration },
      })
      return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout, stderr: '' }) }
    }
    calls.push({ cmd, args: [...args] })
    const inputIdx = args.indexOf('-i')
    const inputPath = inputIdx >= 0 ? args[inputIdx + 1] : ''
    const vfIdx = args.indexOf('-vf')
    const scaleExpr = vfIdx >= 0 ? args[vfIdx + 1] : ''
    const outPath = args[args.length - 1]
    const payload = buildMockMp4Bytes(`${inputPath}|${scaleExpr}`, outputBytes)
    const done = writeFile(outPath, payload).then(() => ({ code: 0, stdout: '', stderr: '' }))
    return { child: { kill() {} }, done }
  }
  return { bin, calls, runChild }
}

async function readStreamChunks(openRange, size) {
  const chunks = []
  if (size > 0) {
    for await (const chunk of openRange(0, size - 1)) chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function createHttpHarness({ dispatcher, paths, connection }) {
  let registered = null
  const webServer = {
    register(entry) {
      registered = entry
      return () => { registered = null }
    },
  }
  registerClipRoutes(webServer, dispatcher, {
    paths,
    getConnection: () => connection,
  })
  const server = http.createServer((req, res) => {
    void registered.handler(req, res, undefined)
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

test('computeProxyDimensions preserves orientation, avoids upscaling, and returns even dims', () => {
  assert.deepEqual(computeProxyDimensions(3840, 2160, 'low'), { width: 960, height: 540 })
  assert.deepEqual(computeProxyDimensions(3840, 2160, 'medium'), { width: 1280, height: 720 })
  assert.deepEqual(computeProxyDimensions(3840, 2160, 'high'), { width: 1920, height: 1080 })

  assert.deepEqual(computeProxyDimensions(1080, 1920, 'low'), { width: 540, height: 960 })
  assert.deepEqual(computeProxyDimensions(1080, 1920, 'medium'), { width: 720, height: 1280 })
  assert.deepEqual(computeProxyDimensions(1080, 1920, 'high'), { width: 1080, height: 1920 })

  assert.deepEqual(computeProxyDimensions(1000, 1000, 'medium'), { width: 720, height: 720 })
  assert.deepEqual(computeProxyDimensions(640, 360, 'high'), { width: 640, height: 360 })
  const odd = computeProxyDimensions(1081, 1921, 'medium')
  assert.equal(odd.width % 2, 0)
  assert.equal(odd.height % 2, 0)

  assert.equal(normalizeProxyPreset(undefined), 'medium')
  assert.equal(normalizeProxyPreset('high'), 'high')
  assert.throws(() => normalizeProxyPreset('ultra'), (err) => err instanceof ClipDomainError && err.code === 'invalid-json')
})

test('probeProxyCapabilities reports missing FFmpeg without leaking binary paths', async () => {
  const missing = await probeProxyCapabilities({
    bin: { missing: true, ffmpeg: '/secret/local/bin/ffmpeg', installHint: 'Install FFmpeg' },
  })
  assert.deepEqual(missing, {
    available: false,
    presets: ['low', 'medium', 'high'],
    reason: 'ffmpeg-missing',
    runtimeHint: 'Install FFmpeg',
  })
  assert.equal(JSON.stringify(missing).includes('/secret/local'), false)

  const ok = await probeProxyCapabilities({ bin: { missing: false, ffmpeg: '/secret/local/bin/ffmpeg' } })
  assert.deepEqual(ok, { available: true, presets: ['low', 'medium', 'high'] })
  assert.equal(JSON.stringify(ok).includes('/secret/local'), false)
})

test('proxy service transcodes portrait MP4, hits LRU disk cache, honors cacheOnly, and evicts oldest', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())

  const mock = createMockFfmpegHarness({ width: 1080, height: 1920, duration: '0.5', hasAudio: true })
  const src1 = join(env.paths.tmpDir, 'src1.mp4')
  const src2 = join(env.paths.tmpDir, 'src2.mp4')
  const src3 = join(env.paths.tmpDir, 'src3.mp4')
  const clip1 = await createMockMp4Fixture(src1, 'clip-red')
  const clip2 = await createMockMp4Fixture(src2, 'clip-green')
  const clip3 = await createMockMp4Fixture(src3, 'clip-blue')

  const service = createProxyTranscodeService({
    paths: env.paths,
    bin: mock.bin,
    runChild: mock.runChild,
    maxCacheEntries: 2,
  })
  t.after(() => service.dispose())

  const first = await service.transcodeProxy({ sourcePath: src1, sourceSha256: clip1.sha256, preset: 'medium' })
  assert.equal(first.cached, false)
  assert.equal(first.width, 720)
  assert.equal(first.height, 1280)
  assert.match(first.proxySha256, /^[a-f0-9]{64}$/)
  const firstBytes = await readStreamChunks(first.openRange, first.size)
  assert.equal(sniffMime(firstBytes.subarray(0, 32)), 'video/mp4')
  assert.equal(mock.calls.length, 1)
  assert.ok(mock.calls[0].args.includes('-protocol_whitelist'))
  assert.ok(mock.calls[0].args.includes('file,pipe'))
  assert.ok(mock.calls[0].args.includes('scale=720:1280:flags=fast_bilinear,format=yuv420p'))
  assert.ok(mock.calls[0].args.includes('-movflags'))
  assert.ok(mock.calls[0].args.includes('+faststart'))

  const second = await service.transcodeProxy({ sourcePath: src1, sourceSha256: clip1.sha256, preset: 'medium' })
  assert.equal(second.cached, true)
  assert.equal(second.proxySha256, first.proxySha256)
  assert.equal(mock.calls.length, 1)

  const cacheHit = await service.transcodeProxy({ sourceSha256: clip1.sha256, preset: 'medium', cacheOnly: true })
  assert.equal(cacheHit.cached, true)
  await assert.rejects(
    () => service.transcodeProxy({ sourceSha256: clip2.sha256, preset: 'medium', cacheOnly: true }),
    (err) => err instanceof ClipDomainError && err.code === 'proxy-not-cached',
  )

  await new Promise((r) => setTimeout(r, 20))
  await service.transcodeProxy({ sourcePath: src2, sourceSha256: clip2.sha256, preset: 'medium' })
  await new Promise((r) => setTimeout(r, 20))
  await service.transcodeProxy({ sourcePath: src3, sourceSha256: clip3.sha256, preset: 'medium' })

  assert.equal(await service.readCachedProxy({ sourceSha256: clip1.sha256, preset: 'medium' }), null, 'oldest cache entry must be evicted')
  assert.ok(await service.readCachedProxy({ sourceSha256: clip2.sha256, preset: 'medium' }))
  assert.ok(await service.readCachedProxy({ sourceSha256: clip3.sha256, preset: 'medium' }))
})

test('proxy service deduplicates concurrent jobs and cancels only the aborted caller', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const srcPath = join(env.paths.tmpDir, 'mock.mp4')
  await writeFile(srcPath, Buffer.from('placeholder'))
  const sourceSha = createHash('sha256').update('dedup-source').digest('hex')
  const mp4Bytes = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ])

  let transcodeCalls = 0
  let releaseEncode
  const encodeStarted = new Promise((r) => { releaseEncode = r })
  const runChild = (cmd, args) => {
    if (cmd === 'mock-ffprobe') {
      const stdout = JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' }],
        format: { duration: '2.0' },
      })
      return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout, stderr: '' }) }
    }
    transcodeCalls += 1
    const outPath = args[args.length - 1]
    const child = { kill() {} }
    const done = encodeStarted.then(async () => {
      await writeFile(outPath, mp4Bytes)
      return { code: 0, stdout: '', stderr: '' }
    })
    return { child, done }
  }

  const service = createProxyTranscodeService({
    paths: env.paths,
    bin: { ffmpeg: 'mock-ffmpeg', ffprobe: 'mock-ffprobe', missing: false },
    runChild,
  })
  t.after(() => service.dispose())

  const acA = new AbortController()
  const acB = new AbortController()
  const pA = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: sourceSha, preset: 'low', signal: acA.signal })
  const pB = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: sourceSha, preset: 'low', signal: acB.signal })

  await new Promise((r) => setTimeout(r, 20))
  acA.abort()
  await assert.rejects(() => pA, (err) => err instanceof ClipDomainError && err.code === 'canceled')

  releaseEncode()
  const resB = await pB
  assert.equal(transcodeCalls, 1, 'concurrent identical requests must share one FFmpeg process')
  assert.equal(resB.width, 540)
  assert.equal(resB.height, 960)
  assert.equal(resB.cached, false)
})

test('proxy service rejects symlink cache entries, invalid digests, and missing FFmpeg fail-closed', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const outsideFile = join(env.homeDir, 'outside.mp4')
  await writeFile(outsideFile, Buffer.from('outside'))
  const fakeSha = createHash('sha256').update('symlink-test').digest('hex')
  await symlink(outsideFile, join(env.paths.proxiesDir, `${fakeSha}-medium.mp4`))
  await writeFile(join(env.paths.proxiesDir, `${fakeSha}-medium.meta.json`), JSON.stringify({
    sourceSha256: fakeSha,
    proxySha256: fakeSha,
    preset: 'medium',
    size: 7,
    mtimeMs: 0,
  }))

  const service = createProxyTranscodeService({
    paths: env.paths,
    bin: { missing: true, installHint: 'Install FFmpeg' },
  })
  t.after(() => service.dispose())

  await assert.rejects(
    () => service.readCachedProxy({ sourceSha256: fakeSha, preset: 'medium' }),
    (err) => err instanceof ClipDomainError && err.code === 'path-denied',
  )
  await assert.rejects(
    () => service.readCachedProxy({ sourceSha256: '../escape', preset: 'medium' }),
    (err) => err instanceof ClipDomainError && err.code === 'invalid-json',
  )
  await assert.rejects(
    () => service.transcodeProxy({ sourcePath: outsideFile, sourceSha256: createHash('sha256').update('missing-bin').digest('hex'), preset: 'medium' }),
    (err) => err instanceof ClipDomainError && err.code === 'ffmpeg-missing',
  )
})

test('HTTP proxy routes enforce auth, fail-closed security boundaries, MIME checks, and security headers', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const mock = createMockFfmpegHarness({ width: 1080, height: 1920, duration: '0.4', hasAudio: true })
  const srcPath = join(env.paths.tmpDir, 'http-src.mp4')
  const sample = await createMockMp4Fixture(srcPath, 'http-src-purple')
  const staged = await inspectStagedMedia({
    paths: env.paths,
    tempPath: srcPath,
    fileName: 'http-src.mp4',
    claimedMimeType: 'video/mp4',
  })
  const vaulted = await persistToClipVault({ paths: env.paths, ...staged })

  const vaultProvider = createClipVaultMediaProvider({ paths: env.paths })
  const store = createProjectStore({ paths: env.paths })
  store.save('proj_proxy_http', {
    id: 'proj_proxy_http',
    name: 'Proxy HTTP Test',
    settings: { width: 1080, height: 1920, frameRate: 24 },
    timeline: { tracks: [], subtitles: [], markers: [], duration: 0.4 },
    mediaLibrary: {
      items: [{
        id: 'med_1',
        name: 'http-src.mp4',
        type: 'video',
        metadata: { width: 1080, height: 1920, duration: 0.4, frameRate: 24 },
        omnimuxSource: {
          id: `vault:${vaulted.sha256}`,
          version: vaulted.sha256,
          digest: vaulted.sha256,
          handle: vaulted.handle,
        },
      }],
    },
  }, { expectedRevision: 0, revision: 1 })

  const proxyService = createProxyTranscodeService({ paths: env.paths, bin: mock.bin, runChild: mock.runChild })
  t.after(() => proxyService.dispose())

  const dispatcher = createClipDispatcher({
    paths: env.paths,
    store,
    proxyService,
    mediaFfmpeg: { bin: mock.bin, runChild: mock.runChild },
    getMediaResolver: () => ({
      open: (handle, ctx, signal) => vaultProvider.open(handle, ctx, signal),
    }),
  })

  // Missing connection service -> 503 fail-closed
  const noConnServer = await createHttpHarness({ dispatcher, paths: env.paths, connection: undefined })
  t.after(() => noConnServer.close())
  const noConnRes = await fetch(`${noConnServer.baseUrl}/omnimux-clip/api/media/proxy/capabilities`)
  assert.equal(noConnRes.status, 503)

  // Unauthenticated request -> 403
  const deniedServer = await createHttpHarness({
    dispatcher,
    paths: env.paths,
    connection: { requestRejection: () => 403 },
  })
  t.after(() => deniedServer.close())
  const deniedRes = await fetch(`${deniedServer.baseUrl}/omnimux-clip/api/media/proxy/capabilities`)
  assert.equal(deniedRes.status, 403)

  // Authenticated server
  const server = await createHttpHarness({
    dispatcher,
    paths: env.paths,
    connection: { requestRejection: () => undefined },
  })
  t.after(() => server.close())

  const caps = await fetch(`${server.baseUrl}/omnimux-clip/api/media/proxy/capabilities`).then((r) => r.json())
  assert.equal(caps.available, true)
  assert.deepEqual(caps.presets, ['low', 'medium', 'high'])

  // Reject raw path / sourceUrl fields
  const pathRes = await fetch(`${server.baseUrl}/omnimux-clip/api/projects/proj_proxy_http/media/med_1/proxy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path: '/etc/passwd' }),
  })
  assert.equal(pathRes.status, 403)

  // Reject non-octet-stream upload
  const wrongTypeRes = await fetch(`${server.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(wrongTypeRes.status, 415)

  // Reject SVG / non-video upload payload
  const svgRes = await fetch(`${server.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-clip-media-name': 'evil.svg', 'x-clip-media-mime': 'image/svg+xml' },
    body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'),
  })
  assert.equal(svgRes.status, 415)

  // Project media proxy route: miss then hit
  const p1 = await fetch(`${server.baseUrl}/omnimux-clip/api/projects/proj_proxy_http/media/med_1/proxy?preset=medium`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(p1.status, 200)
  assert.equal(p1.headers.get('content-type'), 'video/mp4')
  assert.equal(p1.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(p1.headers.get('content-security-policy'), "sandbox; default-src 'none'")
  assert.equal(p1.headers.get('cross-origin-resource-policy'), 'same-origin')
  assert.equal(p1.headers.get('x-clip-proxy-cached'), '0')
  assert.equal(p1.headers.get('x-clip-proxy-width'), '720')
  assert.equal(p1.headers.get('x-clip-proxy-height'), '1280')
  assert.match(p1.headers.get('x-content-sha256') ?? '', /^[a-f0-9]{64}$/)
  const p1Bytes = Buffer.from(await p1.arrayBuffer())
  assert.ok(p1Bytes.length > 0)

  const p2 = await fetch(`${server.baseUrl}/omnimux-clip/api/projects/proj_proxy_http/media/med_1/proxy?preset=medium`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(p2.status, 200)
  assert.equal(p2.headers.get('x-clip-proxy-cached'), '1')
  assert.equal(p2.headers.get('x-content-sha256'), p1.headers.get('x-content-sha256'))

  // Raw video upload route hits the same content-addressed disk cache
  const freshMp4 = join(env.paths.tmpDir, 'raw-upload.mp4')
  const rawSample = await createMockMp4Fixture(freshMp4, 'raw-upload-orange')
  const up1 = await fetch(`${server.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-clip-media-name': 'raw-upload.mp4',
      'x-clip-media-mime': 'video/mp4',
    },
    body: rawSample.bytes,
  })
  assert.equal(up1.status, 200)
  assert.equal(up1.headers.get('x-clip-proxy-source-sha256'), rawSample.sha256)
  assert.equal(up1.headers.get('x-clip-proxy-cached'), '0')
  assert.equal(up1.headers.get('x-clip-proxy-width'), '540')
  assert.equal(up1.headers.get('x-clip-proxy-height'), '960')
  const upBytes = Buffer.from(await up1.arrayBuffer())
  assert.ok(upBytes.length > 0)

  const up2 = await fetch(`${server.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-clip-media-name': 'raw-upload.mp4',
      'x-clip-media-mime': 'video/mp4',
    },
    body: rawSample.bytes,
  })
  assert.equal(up2.status, 200)
  assert.equal(up2.headers.get('x-clip-proxy-cached'), '1')
  assert.ok(sample.sha256)

  // Real 400 media_missing when project item has no Host source
  store.save('proj_proxy_missing_media', {
    id: 'proj_proxy_missing_media',
    name: 'Missing Media Test',
    settings: { width: 1080, height: 1920, frameRate: 24 },
    timeline: { tracks: [], subtitles: [], markers: [], duration: 0.4 },
    mediaLibrary: {
      items: [{
        id: 'med_local_only',
        name: 'local-only.mp4',
        type: 'video',
        metadata: { width: 1080, height: 1920, duration: 0.4, frameRate: 24 },
      }],
    },
  }, { expectedRevision: 0, revision: 1 })
  const missingMediaRes = await fetch(`${server.baseUrl}/omnimux-clip/api/projects/proj_proxy_missing_media/media/med_local_only/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  assert.equal(missingMediaRes.status, 400)
  const missingMediaBody = await missingMediaRes.json()
  assert.equal(missingMediaBody.error, 'media_missing')
})

test('proxy service serializes force replacement, handles both-callers-abort recovery, and disposes active jobs cleanly', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const srcPath = join(env.paths.tmpDir, 'mock-force.mp4')
  await writeFile(srcPath, Buffer.from('placeholder'))
  const sourceSha = createHash('sha256').update('force-and-abort-source').digest('hex')
  const mp4Bytes = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ])

  let activeEncodes = 0
  let maxConcurrentEncodes = 0
  let encodeSeq = 0
  let job1Started
  const job1StartedPromise = new Promise((r) => { job1Started = r })
  let job1Aborted = false
  let releaseJob1
  let blockJob1 = true

  const runChild = (cmd, args, options) => {
    if (cmd === 'mock-ffprobe') {
      const stdout = JSON.stringify({
        streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' }],
        format: { duration: '1.0' },
      })
      return { child: { kill() {} }, done: Promise.resolve({ code: 0, stdout, stderr: '' }) }
    }
    const seq = ++encodeSeq
    activeEncodes += 1
    maxConcurrentEncodes = Math.max(maxConcurrentEncodes, activeEncodes)
    const outPath = args[args.length - 1]
    const child = {
      kill() {
        if (seq === 1) job1Aborted = true
        releaseJob1?.()
      },
    }
    let done
    if (seq === 1 && blockJob1) {
      job1Started()
      done = new Promise((resolve) => {
        let finished = false
        const finish = () => {
          if (finished) return
          finished = true
          activeEncodes -= 1
          resolve({ code: job1Aborted || options?.signal?.aborted ? 1 : 0, stdout: '', stderr: 'aborted' })
        }
        releaseJob1 = finish
        options?.signal?.addEventListener?.('abort', finish, { once: true })
      })
    } else {
      done = Promise.resolve().then(async () => {
        await writeFile(outPath, mp4Bytes)
        activeEncodes -= 1
        return { code: 0, stdout: '', stderr: '' }
      })
    }
    return { child, done }
  }

  const service = createProxyTranscodeService({
    paths: env.paths,
    bin: { ffmpeg: 'mock-ffmpeg', ffprobe: 'mock-ffprobe', missing: false },
    runChild,
  })

  // Force replacement aborts job #1 and waits for settlement before launching job #2.
  const firstPromise = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: sourceSha, preset: 'medium' })
  await job1StartedPromise
  const secondPromise = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: sourceSha, preset: 'medium', force: true })
  await assert.rejects(() => firstPromise, (err) => err instanceof ClipDomainError && err.code === 'canceled')
  const secondRes = await secondPromise
  assert.equal(job1Aborted, true, 'force:true must abort the prior in-flight job')
  assert.equal(maxConcurrentEncodes, 1, 'force:true must serialize replacement jobs per key')
  assert.equal(secondRes.cached, false)

  // Both callers abort cancels the shared encode, and a subsequent call recovers cleanly.
  const abortSha = createHash('sha256').update('both-abort-source').digest('hex')
  blockJob1 = true
  encodeSeq = 0
  job1Aborted = false
  const jobAbortStarted = new Promise((r) => { job1Started = r })
  const ac1 = new AbortController()
  const ac2 = new AbortController()
  const p1 = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: abortSha, preset: 'low', signal: ac1.signal })
  const p2 = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: abortSha, preset: 'low', signal: ac2.signal })
  await jobAbortStarted
  ac1.abort()
  ac2.abort()
  await assert.rejects(() => p1, (err) => err instanceof ClipDomainError && err.code === 'canceled')
  await assert.rejects(() => p2, (err) => err instanceof ClipDomainError && err.code === 'canceled')
  blockJob1 = false
  const recovered = await service.transcodeProxy({ sourcePath: srcPath, sourceSha256: abortSha, preset: 'low' })
  assert.equal(recovered.cached, false)

  // dispose() aborts in-flight jobs without leaving unhandled rejections.
  const disposeSha = createHash('sha256').update('dispose-source').digest('hex')
  blockJob1 = true
  encodeSeq = 0
  const jobDisposeStarted = new Promise((r) => { job1Started = r })
  const disposedJob = service.transcodeProxy({ sourcePath: srcPath, sourceSha256: disposeSha, preset: 'high' })
  await jobDisposeStarted
  service.dispose()
  await assert.rejects(() => disposedJob, (err) => err instanceof ClipDomainError && err.code === 'canceled')
})

test('proxy LRU cache refreshes recency on hit and protects active openRange readers from eviction', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())

  // Use >256 KiB output so openRange yields multiple chunks and stays open across eviction pressure.
  const mock = createMockFfmpegHarness({ width: 1080, height: 1920, duration: '0.3', outputBytes: 600 * 1024 })
  const src1 = join(env.paths.tmpDir, 'lru1.mp4')
  const src2 = join(env.paths.tmpDir, 'lru2.mp4')
  const src3 = join(env.paths.tmpDir, 'lru3.mp4')
  const clip1 = await createMockMp4Fixture(src1, 'lru-red')
  const clip2 = await createMockMp4Fixture(src2, 'lru-green')
  const clip3 = await createMockMp4Fixture(src3, 'lru-blue')

  const service = createProxyTranscodeService({
    paths: env.paths,
    bin: mock.bin,
    runChild: mock.runChild,
    maxCacheEntries: 2,
  })
  t.after(() => service.dispose())

  await service.transcodeProxy({ sourcePath: src1, sourceSha256: clip1.sha256, preset: 'low' })
  await new Promise((r) => setTimeout(r, 25))
  await service.transcodeProxy({ sourcePath: src2, sourceSha256: clip2.sha256, preset: 'low' })
  await new Promise((r) => setTimeout(r, 25))
  // Touch clip1 via cache hit so clip2 becomes the oldest entry.
  const hit1 = await service.readCachedProxy({ sourceSha256: clip1.sha256, preset: 'low' })
  assert.ok(hit1)
  await new Promise((r) => setTimeout(r, 25))
  await service.transcodeProxy({ sourcePath: src3, sourceSha256: clip3.sha256, preset: 'low' })

  assert.equal(await service.readCachedProxy({ sourceSha256: clip2.sha256, preset: 'low' }), null, 'clip2 must be evicted after clip1 was refreshed')
  assert.ok(await service.readCachedProxy({ sourceSha256: clip1.sha256, preset: 'low' }), 'clip1 must remain cached after recency refresh')
  assert.ok(await service.readCachedProxy({ sourceSha256: clip3.sha256, preset: 'low' }))

  // Hold an openRange stream on clip1 while inserting clip2 again (exceeding maxCacheEntries: 2).
  const activeHit = await service.readCachedProxy({ sourceSha256: clip1.sha256, preset: 'low' })
  assert.ok(activeHit)
  const iterator = activeHit.openRange(0, activeHit.size - 1)
  const firstChunk = await iterator.next()
  assert.equal(firstChunk.done, false)
  await new Promise((r) => setTimeout(r, 25))
  await service.transcodeProxy({ sourcePath: src2, sourceSha256: clip2.sha256, preset: 'low' })
  // clip1 must still stream cleanly to completion despite eviction pressure.
  const rest = [firstChunk.value]
  for await (const chunk of iterator) rest.push(chunk)
  assert.equal(Buffer.concat(rest).length, activeHit.size)
})

test('POST /media/proxy enforces strict video magic bytes, pre-stage gates, and zero path leakage in errors', async (t) => {
  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const store = createProjectStore({ paths: env.paths })

  // Pre-stage missing FFmpeg -> 503 with zero staged temp files left behind
  const missingDispatcher = createClipDispatcher({
    paths: env.paths,
    store,
    mediaFfmpeg: { bin: { missing: true, installHint: 'Install FFmpeg' } },
  })
  const missingServer = await createHttpHarness({
    dispatcher: missingDispatcher,
    paths: env.paths,
    connection: { requestRejection: () => undefined },
  })
  t.after(() => missingServer.close())
  const missingRes = await fetch(`${missingServer.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-clip-media-name': 'clip.mp4', 'x-clip-media-mime': 'video/mp4' },
    body: Buffer.from('not-even-staged'),
  })
  assert.equal(missingRes.status, 503)
  assert.equal((await missingRes.json()).error, 'ffmpeg-missing')
  assert.deepEqual(await readdir(env.paths.tmpDir), [], 'missing FFmpeg must fail before staging upload bytes')

  // Track FFmpeg spawns for strict magic-byte rejection & error sanitization
  let spawnCount = 0
  const secretBin = { ffmpeg: join(env.homeDir, 'secret-bin', 'ffmpeg'), ffprobe: join(env.homeDir, 'secret-bin', 'ffprobe'), missing: false }
  let failMode = 'probe'
  const runChild = () => {
    spawnCount += 1
    if (failMode === 'probe') {
      return {
        child: { kill() {} },
        done: Promise.resolve({ code: 1, stdout: '', stderr: `Failed opening ${secretBin.ffprobe} on ${env.homeDir}/private.mp4` }),
      }
    }
    return {
      child: { kill() {} },
      done: Promise.resolve({ code: 1, stdout: '', stderr: `Error from ${secretBin.ffmpeg} reading ${env.homeDir}/private.mp4` }),
    }
  }
  const failingProxyService = createProxyTranscodeService({ paths: env.paths, bin: secretBin, runChild })
  t.after(() => failingProxyService.dispose())
  const strictDispatcher = createClipDispatcher({
    paths: env.paths,
    store,
    proxyService: failingProxyService,
    mediaFfmpeg: { bin: secretBin, runChild },
  })
  const strictServer = await createHttpHarness({
    dispatcher: strictDispatcher,
    paths: env.paths,
    connection: { requestRejection: () => undefined },
  })
  t.after(() => strictServer.close())

  // Invalid preset rejected pre-stage with 400
  const badPresetRes = await fetch(`${strictServer.baseUrl}/omnimux-clip/api/media/proxy?preset=ultra`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-clip-media-name': 'clip.mp4', 'x-clip-media-mime': 'video/mp4' },
    body: Buffer.from('not-staged'),
  })
  assert.equal(badPresetRes.status, 400)
  assert.equal(spawnCount, 0)

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
  const wavBytes = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00', 'binary')
  const spoofPayloads = [
    { name: 'playlist.mp4', mime: 'video/mp4', body: Buffer.from('ffconcat version 1.0\nfile /etc/passwd\n') },
    { name: 'page.mp4', mime: 'video/mp4', body: Buffer.from('<!doctype html><html><body>hi</body></html>') },
    { name: 'vector.mp4', mime: 'video/mp4', body: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') },
    { name: 'image.mp4', mime: 'video/mp4', body: pngBytes },
    { name: 'audio.mp4', mime: 'video/mp4', body: wavBytes },
    { name: 'fake.mp4', mime: 'video/svg+xml', body: Buffer.from('plain text payload') },
  ]
  for (const item of spoofPayloads) {
    const res = await fetch(`${strictServer.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        'x-clip-media-name': item.name,
        'x-clip-media-mime': item.mime,
      },
      body: item.body,
    })
    assert.equal(res.status, 415, `${item.name} (${item.mime}) must be rejected with 415`)
    assert.equal((await res.json()).error, 'unsupported-media')
  }
  assert.equal(spawnCount, 0, 'spoofed non-video payloads must never spawn FFmpeg/FFprobe')

  // Valid MP4 header triggering FFprobe / FFmpeg failures must sanitize error output
  const minimalMp4 = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ])
  failMode = 'probe'
  const probeErrRes = await fetch(`${strictServer.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-clip-media-name': 'clip.mp4', 'x-clip-media-mime': 'video/mp4' },
    body: minimalMp4,
  })
  assert.equal(probeErrRes.status, 500)
  const probeErrText = await probeErrRes.text()
  assert.equal(probeErrText.includes(env.homeDir), false)
  assert.equal(probeErrText.includes(secretBin.ffprobe), false)

  // FFmpeg failure (with mocked valid probe) must also strip all local paths
  const ffmpegFailService = createProxyTranscodeService({
    paths: env.paths,
    bin: secretBin,
    runChild(cmd) {
      if (cmd === secretBin.ffprobe) {
        return {
          child: { kill() {} },
          done: Promise.resolve({
            code: 0,
            stdout: JSON.stringify({
              streams: [{ codec_type: 'video', codec_name: 'h264', width: 1080, height: 1920, avg_frame_rate: '30/1' }],
              format: { duration: '1.0' },
            }),
            stderr: '',
          }),
        }
      }
      return {
        child: { kill() {} },
        done: Promise.resolve({ code: 1, stdout: '', stderr: `Error from ${secretBin.ffmpeg} reading ${env.homeDir}/private.mp4` }),
      }
    },
  })
  t.after(() => ffmpegFailService.dispose())
  const ffmpegFailDispatcher = createClipDispatcher({
    paths: env.paths,
    store,
    proxyService: ffmpegFailService,
    mediaFfmpeg: { bin: secretBin },
  })
  const ffmpegFailServer = await createHttpHarness({
    dispatcher: ffmpegFailDispatcher,
    paths: env.paths,
    connection: { requestRejection: () => undefined },
  })
  t.after(() => ffmpegFailServer.close())
  const transcodeErrRes = await fetch(`${ffmpegFailServer.baseUrl}/omnimux-clip/api/media/proxy?preset=low`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'x-clip-media-name': 'clip.mp4', 'x-clip-media-mime': 'video/mp4' },
    body: minimalMp4,
  })
  assert.equal(transcodeErrRes.status, 500)
  const transcodeErrText = await transcodeErrRes.text()
  assert.equal(transcodeErrText.includes(env.homeDir), false)
  assert.equal(transcodeErrText.includes(secretBin.ffmpeg), false)
})
