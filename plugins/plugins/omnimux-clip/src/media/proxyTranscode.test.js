import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { ClipDomainError } from '../errors.js'
import { createClipDispatcher, registerClipRoutes } from '../http/routes.js'
import { resolveFfmpegBinAsync } from '../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createProjectStore } from '../store/projectStore.js'
import { createClipVaultMediaProvider, persistToClipVault, inspectStagedMedia, sniffMime } from './clipVault.js'
import { probeMediaStreams } from './contactSheet.js'
import {
  computeProxyDimensions,
  createProxyTranscodeService,
  normalizeProxyPreset,
  probeProxyCapabilities,
} from './proxyTranscode.js'

const execFileAsync = promisify(execFile)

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

async function generatePortraitMp4(bin, filePath, { color = 'red', width = 1080, height = 1920, duration = 0.5 } = {}) {
  await execFileAsync(bin.ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=${width}x${height}:d=${duration}:r=24`,
    '-f', 'lavfi', '-i', `anullsrc=r=48000:cl=stereo:d=${duration}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k',
    '-shortest',
    '-movflags', '+faststart',
    filePath,
  ])
  const bytes = await readFile(filePath)
  return {
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  }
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

test('real FFmpeg proxy service transcodes portrait MP4, hits LRU disk cache, honors cacheOnly, and evicts oldest', async (t) => {
  const bin = await resolveFfmpegBinAsync()
  assert.equal(bin.missing, false, 'Real ffmpeg/ffprobe must be installed for proxy transcode test')

  const env = await createTempEnv()
  t.after(() => env.cleanup())

  const src1 = join(env.paths.tmpDir, 'src1.mp4')
  const src2 = join(env.paths.tmpDir, 'src2.mp4')
  const src3 = join(env.paths.tmpDir, 'src3.mp4')
  const clip1 = await generatePortraitMp4(bin, src1, { color: 'red' })
  const clip2 = await generatePortraitMp4(bin, src2, { color: 'green' })
  const clip3 = await generatePortraitMp4(bin, src3, { color: 'blue' })

  const service = createProxyTranscodeService({ paths: env.paths, bin, maxCacheEntries: 2 })
  t.after(() => service.dispose())

  const first = await service.transcodeProxy({ sourcePath: src1, sourceSha256: clip1.sha256, preset: 'medium' })
  assert.equal(first.cached, false)
  assert.equal(first.width, 720)
  assert.equal(first.height, 1280)
  assert.match(first.proxySha256, /^[a-f0-9]{64}$/)
  const firstBytes = await readStreamChunks(first.openRange, first.size)
  assert.equal(sniffMime(firstBytes.subarray(0, 32)), 'video/mp4')
  const probed = await probeMediaStreams({ bin, filePath: first.filePath })
  assert.equal(probed.width, 720)
  assert.equal(probed.height, 1280)

  const second = await service.transcodeProxy({ sourcePath: src1, sourceSha256: clip1.sha256, preset: 'medium' })
  assert.equal(second.cached, true)
  assert.equal(second.proxySha256, first.proxySha256)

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
  const bin = await resolveFfmpegBinAsync()
  assert.equal(bin.missing, false)

  const env = await createTempEnv()
  t.after(() => env.cleanup())
  const srcPath = join(env.paths.tmpDir, 'http-src.mp4')
  const sample = await generatePortraitMp4(bin, srcPath, { color: 'purple', duration: 0.4 })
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

  const proxyService = createProxyTranscodeService({ paths: env.paths, bin })
  t.after(() => proxyService.dispose())

  const dispatcher = createClipDispatcher({
    paths: env.paths,
    store,
    proxyService,
    mediaFfmpeg: { bin },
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
  const rawSample = await generatePortraitMp4(bin, freshMp4, { color: 'orange', duration: 0.4 })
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
})
