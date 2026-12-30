import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { resolveMediaSource } from '../agent/mediaSourceResolver.ts'
import { createLocalFileRoutes } from '../routes/localFileRoutes.ts'
import {
  MEDIA_DURATION_PROBE_MAX_BUFFER,
  MEDIA_DURATION_PROBE_TIMEOUT_MS,
  probeMediaDuration,
} from './probeMediaDuration.ts'

test('probeMediaDuration parses rounded duration with -- and shell:false bounds and fails safely without inventing 0', async () => {
  let capturedOptions
  let capturedArgs
  const ok = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => ['/usr/bin/ffprobe'],
    execFileFn: (_file, args, options, cb) => {
      capturedArgs = args
      capturedOptions = options
      cb(null, '12.3456\n9.0\n', '')
    },
  })
  assert.deepEqual(ok, { durationSec: 12.346 })
  assert.equal(capturedOptions.shell, false)
  assert.equal(capturedOptions.timeout, MEDIA_DURATION_PROBE_TIMEOUT_MS)
  assert.equal(capturedOptions.maxBuffer, MEDIA_DURATION_PROBE_MAX_BUFFER)
  assert.equal(capturedOptions.windowsHide, true)
  const sepIdx = capturedArgs.indexOf('--')
  assert.ok(sepIdx >= 0 && capturedArgs[sepIdx + 1] === '/tmp/demo.mp4')

  // ENOENT and EACCES fall through to next candidate
  const tried = []
  const fallback = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => ['/missing/ffprobe', '/denied/ffprobe', '/valid/ffprobe'],
    execFileFn: (file, _args, _options, cb) => {
      tried.push(file)
      if (file === '/missing/ffprobe') {
        const err = new Error('not found')
        err.code = 'ENOENT'
        cb(err, '', '')
        return
      }
      if (file === '/denied/ffprobe') {
        const err = Object.assign(new Error('denied'), { code: 'EACCES' })
        cb(err, '', '')
        return
      }
      cb(null, '4.2', '')
    },
  })
  assert.deepEqual(tried, ['/missing/ffprobe', '/denied/ffprobe', '/valid/ffprobe'])
  assert.deepEqual(fallback, { durationSec: 4.2 })

  // Invalid / zero / sub-0.5ms / N/A / missing ffprobe never invent 0
  for (const stdout of ['', 'N/A', 'N/A\n12.3', '0', '0.0004', '-1.5', 'NaN', 'Infinity']) {
    const res = await probeMediaDuration('/tmp/demo.mp4', {
      resolveCandidates: async () => ['/usr/bin/ffprobe'],
      execFileFn: (_f, _a, _o, cb) => cb(null, stdout, ''),
    })
    assert.equal(res.durationSec, null, stdout)
    assert.ok(res.error, stdout)
  }
  const missing = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => [],
  })
  assert.equal(missing.durationSec, null)
  assert.match(missing.error, /unavailable/)

  const resolveReject = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => { throw new Error('resolver boom') },
  })
  assert.equal(resolveReject.durationSec, null)
  assert.match(resolveReject.error, /resolver boom/)

  // Pre-aborted signal skips candidate resolution and rethrows reason
  const ac = new AbortController()
  const reason = new Error('cancelled')
  ac.abort(reason)
  let resolverCalled = false
  await assert.rejects(
    () => probeMediaDuration('/tmp/demo.mp4', {
      signal: ac.signal,
      resolveCandidates: async () => { resolverCalled = true; return ['/usr/bin/ffprobe'] },
    }),
    err => err === reason,
  )
  assert.equal(resolverCalled, false)

  // Abort during execFile rethrows signal.reason
  const ac2 = new AbortController()
  const reason2 = new Error('exec cancelled')
  await assert.rejects(
    () => probeMediaDuration('/tmp/demo.mp4', {
      signal: ac2.signal,
      resolveCandidates: async () => ['/usr/bin/ffprobe'],
      execFileFn: (_f, _a, _o, cb) => {
        ac2.abort(reason2)
        cb(new Error('ETIMEDOUT'), '', '')
      },
    }),
    err => err === reason2,
  )

  const invalidPath = await probeMediaDuration('/tmp/bad\0.mp4', {
    resolveCandidates: async () => ['/usr/bin/ffprobe'],
  })
  assert.equal(invalidPath.durationSec, null)
})

test('resolveMediaSource and localFileRoutes probe duration for video/audio, opt-in on route, and handle failures', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-dur-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mp4Path = join(dir, 'clip.mp4')
  writeFileSync(mp4Path, Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ]))
  const wavPath = join(dir, 'voice.wav')
  const wavBuf = Buffer.alloc(44)
  wavBuf.write('RIFF', 0)
  wavBuf.writeUInt32LE(36, 4)
  wavBuf.write('WAVE', 8)
  wavBuf.write('fmt ', 12)
  writeFileSync(wavPath, wavBuf)
  const pngPath = join(dir, 'frame.png')
  writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]))

  const probedPaths = []
  const probeStub = async (filePath) => {
    probedPaths.push(filePath)
    return { durationSec: 8.7512 }
  }

  const videoRes = await resolveMediaSource(
    { path: mp4Path },
    { workspaceId: 'ws-1', materialType: 'video', probeDuration: probeStub },
  )
  assert.equal(videoRes.ok, true)
  assert.equal(videoRes.data.durationSec, 8.751)
  assert.equal(videoRes.data.duration, 8.751)
  assert.equal(videoRes.data.mediaAssets[0].durationSec, 8.751)

  const audioRes = await resolveMediaSource(
    { path: wavPath },
    { workspaceId: 'ws-1', materialType: 'audio', probeDuration: probeStub },
  )
  assert.equal(audioRes.ok, true)
  assert.equal(audioRes.data.durationSec, 8.751)
  assert.equal(probedPaths.length, 2)

  const imgRes = await resolveMediaSource(
    { path: pngPath },
    { workspaceId: 'ws-1', materialType: 'image', probeDuration: probeStub },
  )
  assert.equal(imgRes.ok, true)
  assert.equal(probedPaths.length, 2)

  // resolveWorkspaceProjectFile probes when durationSec is null or 0, skips when > 0
  let wsItems = [{ id: 'a1', relative_path: 'clip.mp4', name: 'clip.mp4', durationSec: null }]
  const wsProbed = []
  const assetsStore = {
    resolveProjectFile: (_wsId, rel) => join(dir, rel),
    get: () => ({ items: wsItems }),
  }
  const wsNull = await resolveMediaSource(
    { url: '/omnimux-workflow/api/workspaces/ws-1/file?rel=clip.mp4' },
    {
      workspaceId: 'ws-1',
      materialType: 'video',
      assetsStore,
      probeDuration: async (p) => { wsProbed.push(p); return { durationSec: 6.1256 } },
    },
  )
  assert.equal(wsNull.ok, true)
  assert.equal(wsNull.data.durationSec, 6.126)
  assert.equal(wsProbed.length, 1)

  wsItems = [{ id: 'a1', relative_path: 'clip.mp4', name: 'clip.mp4', durationSec: 0 }]
  const wsZero = await resolveMediaSource(
    { assetId: 'a1' },
    {
      workspaceId: 'ws-1',
      materialType: 'video',
      assetsStore,
      probeDuration: async (p) => { wsProbed.push(p); return { durationSec: 3.5 } },
    },
  )
  assert.equal(wsZero.ok, true)
  assert.equal(wsZero.data.durationSec, 3.5)
  assert.equal(wsProbed.length, 2)

  wsItems = [{ id: 'a1', relative_path: 'clip.mp4', name: 'clip.mp4', durationSec: 9.9 }]
  const wsCached = await resolveMediaSource(
    { assetId: 'a1' },
    {
      workspaceId: 'ws-1',
      materialType: 'video',
      assetsStore,
      probeDuration: async (p) => { wsProbed.push(p); return { durationSec: 1.0 } },
    },
  )
  assert.equal(wsCached.ok, true)
  assert.equal(wsCached.data.durationSec, 9.9)
  assert.equal(wsProbed.length, 2)

  // Probe failure never blocks import
  const failRes = await resolveMediaSource(
    { path: mp4Path },
    { workspaceId: 'ws-1', materialType: 'video', probeDuration: async () => ({ durationSec: null, error: 'ffprobe unavailable' }) },
  )
  assert.equal(failRes.ok, true)
  assert.equal(failRes.data.durationSec, null)

  // localFileRoutes skips duration probing by default (canvas boot safety)
  const routeProbed = []
  const routes = createLocalFileRoutes({
    probeDuration: async (p) => {
      routeProbed.push(p)
      return { durationSec: 15.2 }
    },
  })
  const defaultResp = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    url: 'http://127.0.0.1/omnimux-workflow/api/local-file/probe',
    headers: { host: '127.0.0.1' },
    remoteAddress: '127.0.0.1',
    body: { paths: [mp4Path, wavPath, pngPath] },
  })
  assert.equal(defaultResp.status, 200)
  assert.equal(routeProbed.length, 0)
  assert.equal(defaultResp.body.items[0].durationSec, undefined)

  // Opt-in includeDuration: true probes video/audio and skips PNG
  const optInResp = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    url: 'http://127.0.0.1/omnimux-workflow/api/local-file/probe',
    headers: { host: '127.0.0.1' },
    remoteAddress: '127.0.0.1',
    body: { paths: [mp4Path, wavPath, pngPath], includeDuration: true },
  })
  assert.equal(optInResp.status, 200)
  assert.equal(optInResp.body.items[0].durationSec, 15.2)
  assert.equal(optInResp.body.items[1].durationSec, 15.2)
  assert.equal(optInResp.body.items[2].durationSec, undefined)
  assert.equal(routeProbed.length, 2)

  // Throwing duration probe on route still returns exists:true without durationSec
  const failingRoutes = createLocalFileRoutes({
    probeDuration: async () => { throw new Error('probe crashed') },
  })
  const failRouteResp = await failingRoutes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    url: 'http://127.0.0.1/omnimux-workflow/api/local-file/probe',
    headers: { host: '127.0.0.1' },
    remoteAddress: '127.0.0.1',
    body: { paths: [mp4Path], includeDuration: true },
  })
  assert.equal(failRouteResp.status, 200)
  assert.equal(failRouteResp.body.items[0].exists, true)
  assert.equal(failRouteResp.body.items[0].durationSec, undefined)

  // Aborted signal rethrows out of localFileRoutes probe
  const abortAc = new AbortController()
  const abortRoutes = createLocalFileRoutes({
    probeDuration: async () => {
      const err = new Error('aborted')
      abortAc.abort(err)
      throw err
    },
  })
  await assert.rejects(
    () => abortRoutes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
      url: 'http://127.0.0.1/omnimux-workflow/api/local-file/probe',
      headers: { host: '127.0.0.1' },
      remoteAddress: '127.0.0.1',
      signal: abortAc.signal,
      body: { paths: [mp4Path], includeDuration: true },
    }),
    /aborted/,
  )
})
