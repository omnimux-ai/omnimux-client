import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VideoError } from '../errors.js'
import { isLosslessJson } from '../../lib/host-kit.js'
import * as unitSplit from './capabilities/unit-split.js'
import * as retime from './capabilities/retime.js'
import * as compare from './capabilities/compare.js'
import * as scene from './capabilities/scene.js'

test('unit-split: validate, deterministic filename, weights, and proportional fallback', async () => {
  assert.throws(() => unitSplit.validate({}), (e) => e instanceof VideoError && e.code === 'video-invalid-input')
  assert.throws(() => unitSplit.validate({ videoUrl: '/a.mp4', shotCount: 1 }), VideoError)
  assert.throws(() => unitSplit.validate({ videoUrl: '/a.mp4', shots: [{}] }), VideoError)
  assert.throws(() => unitSplit.validate({ videoUrl: '/a.mp4', shotCount: 2, fallback: 'bad' }), VideoError)
  assert.equal(unitSplit.shotFilename(1), 'shot-001.mp4')
  assert.equal(unitSplit.shotFilename(12), 'shot-012.mp4')

  const w = unitSplit.resolvePlannedWeights([
    { startSeconds: 0, endSeconds: 1, durationSeconds: 1 },
    { startSeconds: 1, endSeconds: 4, durationSeconds: 3 },
  ])
  assert.ok(Math.abs(w.refDur[0] - 0.25) < 0.001)
  assert.ok(Math.abs(w.refDur[1] - 0.75) < 0.001)

  const frameBytes = 172 * 96 * 3
  const flatBuf = Buffer.alloc(frameBytes * 30, 80)
  const ffCalls = []
  const ctx = {
    dest: '/out-unit',
    tmpDir: '/tmp/u',
    addFile() {},
    materialize: async (u) => u,
    runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 32, height: 18, r_frame_rate: '10/1', duration: '3', nb_frames: '30' }] }),
    runFfmpegRaw: async () => ({ stdout: flatBuf }),
    runFfmpeg: async (args) => { ffCalls.push(args) },
  }
  const out = await unitSplit.execute({ videoUrl: '/u.mp4', shots: [{ id: '../../evil', durationSeconds: 1 }, { id: 'b', durationSeconds: 2 }] }, ctx)
  assert.equal(out.result.splitMode, 'proportional-fallback')
  assert.deepEqual(out.result.degraded, ['insufficient-pixel-cuts'])
  assert.deepEqual(out.files.map((f) => f.path), ['/out-unit/shot-001.mp4', '/out-unit/shot-002.mp4'])
  assert.equal(ffCalls.length, 2)
  assert.equal(isLosslessJson(out), true)

  await assert.rejects(
    () => unitSplit.execute({ videoUrl: '/u.mp4', shotCount: 2, fallback: 'none' }, ctx),
    (e) => e instanceof VideoError && e.code === 'video-unit-split-failed',
  )
})

test('retime: validate, speed policy, atempo chaining, args, and warp fallback', async () => {
  assert.throws(() => retime.validate({}), VideoError)
  assert.throws(() => retime.validate({ videoUrl: '/a.mp4', imageUrl: '/b.png', targetDurationSeconds: 2 }), VideoError)
  assert.throws(() => retime.validate({ videoUrl: '/a.mp4', targetDurationSeconds: 2, mode: 'warp' }), VideoError)
  assert.throws(() => retime.validate({ videoUrl: '/a.mp4', targetDurationSeconds: 2, mode: 'still_motion' }), VideoError)
  assert.throws(() => retime.validate({ imageUrl: '/b.png', targetDurationSeconds: 2, mode: 'smooth' }), VideoError)
  assert.throws(() => retime.validate({ videoUrl: '/a.mp4', targetDurationSeconds: 601 }), VideoError)

  assert.deepEqual(retime.resolveFitSpeed({ clipSeconds: 4, targetSeconds: 1.5, mode: 'smooth', bookend: false }), { speed: 1.0, appliedMode: 'trimmed' })
  assert.equal(retime.resolveFitSpeed({ clipSeconds: 4, targetSeconds: 1.5, mode: 'smooth', bookend: true }).speed > 2.5, true)
  assert.equal(retime.buildAtempoFilter(3.0), 'atempo=2.000000,atempo=1.500000')
  assert.equal(retime.buildAtempoFilter(0.25), 'atempo=0.500000,atempo=0.500000')

  const stillArgs = retime.buildStillMotionArgs('/img.png', { width: 720, height: 1280, fps: 30, targetFrames: 60, zoomPerSecond: 0.04, dest: '/o.mp4' })
  assert.equal(stillArgs.includes('-loop'), false)
  assert.ok(stillArgs.join(' ').includes('zoompan='))

  const videoArgs = retime.buildVideoRetimeArgs('/v.mp4', {
    headSeconds: 0.1,
    effectiveClipSeconds: 2.0,
    speed: 1.0,
    width: 320,
    height: 240,
    fps: 30,
    targetFrames: 60,
    targetSeconds: 2,
    useBlend: true,
    keepAudio: true,
    hasAudio: true,
    dest: '/o.mp4',
  })
  assert.ok(videoArgs.join(' ').includes('framerate=fps=30'))
  assert.ok(videoArgs.includes('-af'))

  const flatGray = Buffer.alloc(96 * 72 * 15, 64)
  const calls = []
  const out = await retime.execute(
    { videoUrl: '/g.mp4', refVideoUrl: '/r.mp4', mode: 'warp', targetDurationSeconds: 1 },
    {
      dest: '/out.mp4',
      addFile() {},
      materialize: async (u) => u,
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 240, r_frame_rate: '15/1', duration: '1' }] }),
      runFfmpegRaw: async () => ({ stdout: flatGray }),
      runFfmpegPipe: async () => { throw new Error('pipe should not run on flat motion') },
      runFfmpeg: async (args) => { calls.push(args) },
    },
  )
  assert.equal(out.result.appliedMode, 'smooth')
  assert.deepEqual(out.result.degraded, ['warp-no-motion'])
  assert.equal(calls.length, 1)
  assert.equal(isLosslessJson(out), true)
})

test('compare: validate, label sanitization, args, and drawtext-missing fallback', async () => {
  assert.throws(() => compare.validate({}), VideoError)
  assert.throws(() => compare.validate({ originalUrl: '/a.mp4' }), VideoError)
  assert.throws(() => compare.validate({ originalUrl: '/a.mp4', remakeUrl: '/b.mp4', layout: 'grid' }), VideoError)
  assert.equal(compare.sanitizeCompareLabel('hi\n\tthere', 'orig'), 'hi there')
  assert.ok(compare.escapeDrawtextText("a:b'c%d").includes('\\:'))
  assert.ok(compare.escapeDrawtextText("a:b'c%d").includes("'\\\\\\''"))

  const side = compare.buildCompareArgs('/a.mp4', '/b.mp4', { layout: 'side_by_side', height: 480, audioSource: 'remake', dest: '/c.mp4' })
  assert.ok(side.join(' ').includes('expansion=none'))
  assert.ok(side.join(' ').includes('hstack=inputs=2'))
  assert.ok(side.join(' ').includes('1:a?'))
  const top = compare.buildCompareArgs('/a.mp4', '/b.mp4', { layout: 'top_bottom', width: 360, audioSource: 'none', dest: '/c.mp4' })
  assert.ok(top.join(' ').includes('vstack=inputs=2'))
  assert.ok(top.includes('-an'))

  const calls = []
  const out = await compare.execute(
    { originalUrl: '/a.mp4', remakeUrl: '/b.mp4', showLabels: true },
    {
      dest: '/c.mp4',
      addFile() {},
      materialize: async (u) => u,
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 240, r_frame_rate: '30/1', duration: '2' }] }),
      runFfmpeg: async (args) => {
        calls.push(args)
        if (calls.length === 1) throw new VideoError('video-ffmpeg-failed', "No such filter: 'drawtext'")
      },
    },
  )
  assert.equal(calls.length, 2)
  assert.equal(out.result.labelsApplied, false)
  assert.deepEqual(out.result.degraded, ['drawtext-missing'])
  assert.equal(isLosslessJson(out), true)
})

test('scene: adaptive detector returns cuts/shots/scenes and falls back on duration cap, frame budget cap, or detector=ffmpeg', async () => {
  const legacyOut = await scene.execute(
    { videoUrl: '/a.mp4', detector: 'ffmpeg', extractFrames: false },
    {
      dest: '/frames',
      addFile() {},
      runFprobe: async () => { throw new Error('must not probe in ffmpeg mode') },
      runFfmpegRaw: async () => { throw new Error('must not decode raw in ffmpeg mode') },
      runFfmpeg: async () => ({ stderr: 'pts_time:1.5\n' }),
    },
  )
  assert.equal(legacyOut.result.detector, 'ffmpeg')
  assert.equal(isLosslessJson(legacyOut), true)

  const capOut = await scene.execute(
    { videoUrl: '/long.mp4', maxAdaptiveDurationSeconds: 10, extractFrames: false },
    {
      dest: '/frames',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 240, r_frame_rate: '30/1', duration: '20' }] }),
      runFfmpegRaw: async () => { throw new Error('must not decode raw above cap') },
      runFfmpeg: async () => ({ stderr: 'pts_time:5.0\n' }),
    },
  )
  assert.equal(capOut.result.detector, 'ffmpeg')
  assert.deepEqual(capOut.result.degraded, ['adaptive-duration-cap'])

  const frameBytes = 96 * 72 * 3
  const red = Buffer.alloc(frameBytes)
  const green = Buffer.alloc(frameBytes)
  for (let i = 0; i < frameBytes; i += 3) { red[i] = 255; green[i + 1] = 130 }
  const raw = Buffer.concat([...Array(12).fill(red), ...Array(12).fill(green)])
  const adaptiveOut = await scene.execute(
    { videoUrl: '/flat.mp4', extractFrames: false },
    {
      dest: '/frames',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 240, r_frame_rate: '10/1', duration: '2.4' }] }),
      runFfmpegRaw: async () => ({ stdout: raw }),
      runFfmpeg: async () => ({ stderr: '' }),
    },
  )
  assert.equal(adaptiveOut.result.detector, 'adaptive')
  assert.equal(adaptiveOut.result.count, 1)
  assert.equal(adaptiveOut.result.shotCount, 2)
  assert.equal(isLosslessJson(adaptiveOut), true)

  // Portrait 9:16 video > ~90s exceeds 128 MiB raw budget at 30fps and must fall back cleanly instead of throwing
  const budgetOut = await scene.execute(
    { videoUrl: '/portrait-long.mp4', maxAdaptiveDurationSeconds: 300, extractFrames: false },
    {
      dest: '/frames',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, r_frame_rate: '30/1', duration: '120' }] }),
      runFfmpegRaw: async () => { throw new Error('must not decode raw above 128 MiB budget') },
      runFfmpeg: async () => ({ stderr: 'pts_time:10.0\n' }),
    },
  )
  assert.equal(budgetOut.result.detector, 'ffmpeg')
  assert.deepEqual(budgetOut.result.degraded, ['adaptive-frame-budget-cap'])
})
