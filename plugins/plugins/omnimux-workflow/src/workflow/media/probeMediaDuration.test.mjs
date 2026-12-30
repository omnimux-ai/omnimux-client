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

test('probeMediaDuration parses rounded duration with shell:false bounds and fails safely without inventing 0', async () => {
  let capturedOptions
  let capturedArgs
  const ok = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => ['/usr/bin/ffprobe'],
    execFileFn: (_file, args, options, cb) => {
      capturedArgs = args
      capturedOptions = options
      cb(null, '12.3456\n', '')
    },
  })
  assert.deepEqual(ok, { durationSec: 12.346 })
  assert.equal(capturedOptions.shell, false)
  assert.equal(capturedOptions.timeout, MEDIA_DURATION_PROBE_TIMEOUT_MS)
  assert.equal(capturedOptions.maxBuffer, MEDIA_DURATION_PROBE_MAX_BUFFER)
  assert.equal(capturedOptions.windowsHide, true)
  assert.ok(capturedArgs.includes('/tmp/demo.mp4'))

  // ENOENT falls through to next candidate
  const tried = []
  const fallback = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => ['/missing/ffprobe', '/valid/ffprobe'],
    execFileFn: (file, _args, _options, cb) => {
      tried.push(file)
      if (file === '/missing/ffprobe') {
        const err = new Error('not found')
        err.code = 'ENOENT'
        cb(err, '', '')
        return
      }
      cb(null, '4.2', '')
    },
  })
  assert.deepEqual(tried, ['/missing/ffprobe', '/valid/ffprobe'])
  assert.deepEqual(fallback, { durationSec: 4.2 })

  // Invalid / zero / N/A / missing ffprobe never invent 0
  for (const stdout of ['', 'N/A', '0', '-1.5', 'NaN']) {
    const res = await probeMediaDuration('/tmp/demo.mp4', {
      resolveCandidates: async () => ['/usr/bin/ffprobe'],
      execFileFn: (_f, _a, _o, cb) => cb(null, stdout, ''),
    })
    assert.equal(res.durationSec, null)
    assert.ok(res.error)
  }
  const missing = await probeMediaDuration('/tmp/demo.mp4', {
    resolveCandidates: async () => [],
  })
  assert.equal(missing.durationSec, null)
  assert.match(missing.error, /unavailable/)

  const invalidPath = await probeMediaDuration('/tmp/bad\0.mp4', {
    resolveCandidates: async () => ['/usr/bin/ffprobe'],
  })
  assert.equal(invalidPath.durationSec, null)
})

test('resolveMediaSource and localFileRoutes populate durationSec for video/audio and skip images', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'omx-dur-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Minimal MP4 ftyp header and PNG header so magic-byte sniffing passes
  const mp4Path = join(dir, 'clip.mp4')
  const mp4Header = Buffer.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
    0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    0x69, 0x73, 0x6f, 0x6d, 0x69, 0x73, 0x6f, 0x32,
  ])
  writeFileSync(mp4Path, mp4Header)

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
  assert.equal(probedPaths.length, 1)

  const imgRes = await resolveMediaSource(
    { path: pngPath },
    { workspaceId: 'ws-1', materialType: 'image', probeDuration: probeStub },
  )
  assert.equal(imgRes.ok, true)
  assert.equal(probedPaths.length, 1)

  const failRes = await resolveMediaSource(
    { path: mp4Path },
    { workspaceId: 'ws-1', materialType: 'video', probeDuration: async () => ({ durationSec: null, error: 'ffprobe unavailable' }) },
  )
  assert.equal(failRes.ok, true)
  assert.equal(failRes.data.durationSec, null)

  // localFileRoutes /api/local-file/probe populates durationSec for video, skips PNG
  const routeProbed = []
  const routes = createLocalFileRoutes({
    probeDuration: async (p) => {
      routeProbed.push(p)
      return { durationSec: 15.2 }
    },
  })
  const resp = await routes.tryHandle('POST', '/omnimux-workflow/api/local-file/probe', {
    url: 'http://127.0.0.1/omnimux-workflow/api/local-file/probe',
    headers: { host: '127.0.0.1' },
    remoteAddress: '127.0.0.1',
    body: { paths: [mp4Path, pngPath] },
  })
  assert.equal(resp.status, 200)
  assert.equal(resp.body.items[0].durationSec, 15.2)
  assert.equal(resp.body.items[1].durationSec, undefined)
  assert.equal(routeProbed.length, 1)
})
