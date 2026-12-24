import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VideoError } from '../errors.js'
import { isLosslessJson } from '../../lib/host-kit.js'
import * as probe from './capabilities/probe.js'
import * as scene from './capabilities/scene.js'
import * as compare from './capabilities/compare.js'
import * as forensics from './capabilities/forensics.js'
import * as survey from './capabilities/survey.js'

test('probe: classifyContainerForensics detects transcode, AIGC, C2PA, and camera tags', () => {
  const trans = probe.classifyContainerForensics({
    format: { tags: { comment: 'Tencent CAPD MTS vid:v0200fg10000' } },
    streams: [{ tags: { encoder: 'Wxmm_9000' } }],
  })
  assert.equal(trans.transcoded, true)
  assert.equal(trans.noise_cues_unreliable, true)
  assert.ok(trans.transcode_markers.includes('tencent_capd_mts'))
  assert.ok(trans.transcode_markers.includes('wxmm'))
  assert.ok(trans.transcode_markers.includes('vid_tag'))

  const aigc = probe.classifyContainerForensics({
    format: { tags: { aigc: '{"Label":"1","ContentProducer":"seedance"}', comment: 'c2pa manifest' } },
  })
  assert.equal(aigc.aigc_declared, true)
  assert.ok(aigc.aigc_markers.includes('aigc_tag'))
  assert.ok(aigc.aigc_markers.includes('seedance'))
  assert.ok(aigc.aigc_markers.includes('c2pa'))

  const cam = probe.classifyContainerForensics({
    format: { tags: { 'com.apple.quicktime.make': 'Apple', 'com.apple.quicktime.model': 'iPhone 16 Pro', major_brand: 'isom', title: 'Milan fashion runway' } },
  })
  assert.equal(cam.transcoded, false)
  assert.equal(cam.aigc_declared, false)
  assert.equal(cam.device_make, 'Apple')
  assert.equal(cam.device_model, 'iPhone 16 Pro')
  assert.equal(cam.encoder, null)

  const negAigc = probe.classifyContainerForensics({
    format: { tags: { aigc: '{"Label":"0","ContentProducer":"none"}' } },
  })
  assert.equal(negAigc.aigc_declared, false)
})

test('probe: execute returns lossless extended fields while preserving legacy keys', async () => {
  const stdout = JSON.stringify({
    streams: [
      { width: 720, height: 1280, duration: '5.0', codec_type: 'video', codec_name: 'h264', r_frame_rate: '30/1', avg_frame_rate: '30/1', nb_frames: '150' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100', channels: 2 },
    ],
    format: { duration: '5.0', size: '99999', bit_rate: '160000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2', tags: { comment: 'seedance' } },
  })
  const out = await probe.execute({ mediaUrl: '/a.mp4' }, { runFprobe: async () => stdout })
  assert.equal(out.result.fps, 30)
  assert.equal(out.result.nb_frames, 150)
  assert.equal(out.result.has_audio, true)
  assert.equal(out.result.audio_codec, 'aac')
  assert.equal(out.result.audio_sample_rate, 44100)
  assert.equal(out.result.forensic_tags.aigc_declared, true)
  assert.equal(isLosslessJson(out), true)
})

test('scene: classifyTransitions attaches transition metadata while defaulting to false', async () => {
  const w = 96; const h = 72
  const frameA = Buffer.alloc(w * h * 3, 20)
  const frameB = Buffer.alloc(w * h * 3, 200)
  const raw = Buffer.concat([...Array(10).fill(frameA), ...Array(10).fill(frameB)])
  const ctx = {
    dest: '/tmp/out',
    addFile() {},
    runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: w, height: h, r_frame_rate: '10/1', duration: '2.0', nb_frames: '20' }] }),
    runFfmpegRaw: async () => ({ stdout: raw }),
    runFfmpeg: async () => ({ stderr: '' }),
  }
  const plain = await scene.execute({ videoUrl: '/a.mp4', extractFrames: false }, ctx)
  assert.equal('contentCropBox' in plain.result, false)
  assert.equal('transition' in plain.result.cuts[0], false)

  const classified = await scene.execute({ videoUrl: '/a.mp4', extractFrames: false, classifyTransitions: true }, ctx)
  assert.ok(classified.result.contentCropBox)
  assert.ok(classified.result.cuts[0].transition)
  assert.equal(isLosslessJson(classified), true)
})

test('compare: validate reveal_slowmo params and buildRevealSlowmoArgs', async () => {
  assert.throws(() => compare.validate({ mode: 'reveal_slowmo', originalUrl: '/a.mp4', revealStartSeconds: 3, revealEndSeconds: 2 }), VideoError)
  assert.throws(() => compare.validate({ mode: 'reveal_slowmo', originalUrl: '/a.mp4', revealStartSeconds: 0, revealEndSeconds: 12 }), VideoError)
  compare.validate({ mode: 'reveal_slowmo', originalUrl: '/a.mp4', revealStartSeconds: 1, revealEndSeconds: 2 })

  await assert.rejects(
    () => compare.execute({
      originalUrl: '/a.mp4',
      remakeUrl: '/b.mp4',
      scoreDiff: true,
      worstFrameDest: '/tmp/same.mp4',
    }, {
      dest: '/tmp/same.mp4',
      tmpDir: '/tmp',
      addFile() {},
      materialize: async (u) => u,
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 64, height: 64, r_frame_rate: '10/1', duration: '1.0' }] }),
      runFfmpeg: async () => ({ stderr: '' }),
    }),
    /worstFrameDest must differ from dest/i,
  )

  const args = compare.buildRevealSlowmoArgs('/a.mp4', {
    width: 720, height: 1280, srcFps: 30, fps: 30, duration: 6,
    revealStartSeconds: 2, revealEndSeconds: 3, frameHoldSeconds: 0.2, freezeSeconds: 0.8, zoomFactor: 1.5, dest: '/out.mp4',
  })
  const fc = args[args.indexOf('-filter_complex') + 1]
  assert.match(fc, /setpts=6\.0000\*\(PTS-STARTPTS\)/)
  assert.match(fc, /concat=n=4:v=1:a=0\[v\]/)
})

test('forensics & survey: validation, pack_ir deterministic files, and lossless JSON', async () => {
  assert.throws(() => forensics.validate({}), VideoError)
  assert.throws(() => forensics.validate({ videoUrl: '/a.mp4', rhythmStepSeconds: 0.01 }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'bad' }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'zoom', startSeconds: 2, endSeconds: 1 }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'zoom', startSeconds: 0, endSeconds: 20 }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'overview', maxTiles: 2 }), VideoError)

  assert.throws(() => compare.validate({ mode: 'reveal_slowmo', originalUrl: '/a.mp4', revealStartSeconds: null, revealEndSeconds: 2 }), VideoError)
  assert.throws(() => compare.validate({ originalUrl: '/a.mp4', remakeUrl: '/b.mp4', worstFrameDest: 'file:///tmp/x.jpg' }), VideoError)
  assert.throws(() => compare.validate({ originalUrl: '/a.mp4', remakeUrl: '/b.mp4', worstFrameDest: '-bad.jpg' }), VideoError)
  assert.throws(() => compare.validate({ originalUrl: '/a.mp4', remakeUrl: '/b.mp4', worstFrameDest: 'relative/worst.jpg' }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'pack_ir', forensics: [] }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'pack_ir', maxAnalysisSeconds: 0 }), VideoError)
  assert.throws(() => survey.validate({ videoUrl: '/a.mp4', mode: 'zoom', startSeconds: '', endSeconds: 2 }), VideoError)

  const grid16x9 = survey.chooseSheetGrid(48, 1280, 720)
  assert.ok(grid16x9.tileW >= 240, `expected 16:9 48-tile width >= 240, got ${grid16x9.tileW}`)
  assert.ok(grid16x9.cols * grid16x9.tileW <= 1568 && grid16x9.rows * grid16x9.tileH <= 1568)
  const grid9x16 = survey.chooseSheetGrid(12, 720, 1280)
  assert.ok(grid9x16.cols * grid9x16.tileW <= 1568 && grid9x16.rows * grid9x16.tileH <= 1568)

  const dir = await mkdtemp(join(tmpdir(), 'omnimux-survey-ir-'))
  try {
    const out = await survey.execute({
      videoUrl: '/a.mp4',
      mode: 'pack_ir',
      forensics: {
        video: { width: 720, height: 1280, fps: 30, duration: 6, nbFrames: 180, hasAudio: true },
        analysisFps: 10,
        rhythmCurve: { stepSeconds: 0.25, values: [0.1, 0.9, 0.2], peakTimes: [0.375] },
        cuts: [{ frame: 30, time: 3.0, kind: 'wipe', transition: { type: 'wipe', start: 2.8, end: 3.2, duration: 0.4, direction: 'right' } }],
        shots: [{ index: 1, startFrame: 0, endFrame: 30, start: 0, end: 3, duration: 3, transitionIn: 'start', motion: { isStillMotion: false, cameraMode: 'static' }, prediction: { label: 'live-action', confidence: 0.52, unconfirmed: true } }],
        summary: { shotCount: 1, totalDetectedShots: 1, duplicateShotCount: 0, persistentOverlayCount: 0, unconfirmedShots: 1, transcoded: true, aigcDeclared: false },
        degraded: [],
      },
      analysisData: { shots: [{ index: 1, description: '手持商品展示' }] },
    }, {
      dest: dir,
      tmpDir: dir,
      addFile() {},
    })
    assert.equal(out.files.length, 4)
    assert.equal(isLosslessJson(out), true)
    const videoMd = await readFile(join(dir, 'VIDEO.md'), 'utf8')
    const timelineMd = await readFile(join(dir, 'video', 'timeline.md'), 'utf8')
    const rhythmMd = await readFile(join(dir, 'video', 'rhythm.md'), 'utf8')
    assert.match(videoMd, /平台二次转码/)
    assert.match(videoMd, /video\/timeline\.md/)
    assert.match(timelineMd, /made~/)
    assert.match(timelineMd, /手持商品展示/)
    assert.match(rhythmMd, /@30/)
    assert.match(rhythmMd, /wipe/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
