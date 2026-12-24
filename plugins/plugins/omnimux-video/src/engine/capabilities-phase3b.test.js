import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VideoError } from '../errors.js'
import { isLosslessJson } from '../../lib/host-kit.js'
import { createPythonRuntimeResolver } from './python-runtime.js'
import { classifyContainerForensics } from './capabilities/probe.js'
import { classifyTransitionSpan } from './forensics-math.js'
import * as cleanRegion from './capabilities/clean-region.js'
import * as drivePrep from './capabilities/drive-prep.js'
import * as audioAnalyze from './capabilities/audio-analyze.js'
import * as audioStems from './capabilities/audio-stems.js'

const invalid = async (promise) => {
  try { await promise; return null } catch (e) { return e }
}

// ---------------------------------------------------------------------------
// Phase 3A deferred notes
// ---------------------------------------------------------------------------

test('probe: bare Spanish "veo" comment does not falsely declare AIGC, explicit veo3/google veo does', () => {
  const spanish = classifyContainerForensics({ format: { tags: { comment: 'veo el mar desde la playa' } }, streams: [] })
  assert.equal(spanish.aigc_declared, false)
  assert.deepEqual(spanish.aigc_markers, [])

  const veo3 = classifyContainerForensics({ format: { tags: { comment: 'generated with veo-3' } }, streams: [] })
  assert.equal(veo3.aigc_declared, true)
  assert.ok(veo3.aigc_markers.includes('veo'))

  const googleVeo = classifyContainerForensics({ format: { tags: { comment: 'Google Veo clip' } }, streams: [] })
  assert.equal(googleVeo.aigc_declared, true)
  assert.ok(googleVeo.aigc_markers.includes('veo'))
})

test('forensics-math: 1-frame white flash between unequal-luma scenes classifies as flash', () => {
  const w = 32
  const h = 24
  const fill = (val) => new Uint8Array(w * h).fill(val)
  const grayFrames = [
    fill(40), fill(40), fill(40), fill(40),
    fill(252),
    fill(180), fill(180), fill(180), fill(180),
  ]
  const luma = grayFrames.map((f) => f[0])
  const tr = classifyTransitionSpan(grayFrames, luma, w, h, 4, 'cut', 15)
  assert.equal(tr.type, 'flash')
  assert.equal(tr.via, 'white')
})

// ---------------------------------------------------------------------------
// Shared python-runtime factory isolation
// ---------------------------------------------------------------------------

test('python-runtime: separate resolver instances maintain isolated caches and error codes', async () => {
  const a = createPythonRuntimeResolver({
    label: 'engine_a',
    modules: ['mod_a'],
    errorCode: 'engine-a-missing',
    installHint: 'install a',
  })
  const b = createPythonRuntimeResolver({
    label: 'engine_b',
    modules: ['mod_b'],
    errorCode: 'engine-b-missing',
    installHint: 'install b',
  })
  const pickA = await a.selectPython({ runProbe: async (bin) => { if (bin !== 'python3.12') throw new Error("No module named 'mod_a'") } })
  assert.equal(pickA, 'python3.12')
  const errB = await invalid(b.selectPython({ configured: '/bad/py', runProbe: async () => { throw new Error("No module named 'mod_b'") } }))
  assert.equal(errB.code, 'engine-b-missing')
  assert.match(errB.message, /configured python/)

  // Non-VideoError abort with signal.aborted === true must propagate rather than falling through to uv.
  const ac = new AbortController()
  ac.abort()
  let uvCalled = false
  await assert.rejects(
    () => b.resolveRuntime({
      runProbe: async () => { throw new Error('aborted') },
      runUvProbe: async () => { uvCalled = true },
      signal: ac.signal,
    }),
    /aborted/i,
  )
  assert.equal(uvCalled, false)
})

// ---------------------------------------------------------------------------
// video_clean_region
// ---------------------------------------------------------------------------

test('clean-region: validate enforces XOR videoUrl/imageUrl, bounds, and safe previewDest', () => {
  assert.throws(() => cleanRegion.validate({}), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', imageUrl: '/b.png' }), VideoError)
  assert.throws(() => cleanRegion.validate({ imageUrl: '/b.png', regions: 'auto' }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', regions: [] }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', regions: [{ bbox: [0.8, 0.1, 0.5, 0.2] }] }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', regions: [{ bbox: [1.0, 0.1, 0.001, 0.2] }] }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', previewDest: 'file:///tmp/p.jpg' }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', previewDest: '-bad.jpg' }), VideoError)
  assert.throws(() => cleanRegion.validate({ videoUrl: '/a.mp4', previewDest: 'rel/p.jpg' }), VideoError)
  cleanRegion.validate({ videoUrl: '/a.mp4', regions: 'auto', previewDest: '/tmp/prev.jpg' })
  cleanRegion.validate({ imageUrl: '/a.png', regions: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] })
})

test('clean-region: resolvePixelRegions chooses delogo when >=2px inside border and boxblur at edge', () => {
  const { resolved } = cleanRegion.resolvePixelRegions([
    { bbox: [0.2, 0.3, 0.3, 0.1], kind: 'title' },
    { bbox: [0.0, 0.85, 0.5, 0.15], kind: 'subtitle_band' },
  ], 640, 360, { padFraction: 0.012, method: 'auto' })
  assert.equal(resolved[0].method, 'delogo')
  assert.equal(resolved[1].method, 'blur')

  const fc = cleanRegion.buildCleanFilterComplex(resolved, { isImage: false })
  assert.match(fc, /delogo=x=\d+:y=\d+:w=\d+:h=\d+/)
  assert.match(fc, /boxblur=\d+:2:\d+:2/)
  assert.match(fc, /overlay=/)
})

test('clean-region: expandRegionTimings holds subtitle line up to next line within same vertical band', () => {
  const out = cleanRegion.expandRegionTimings([
    { bbox: [0.1, 0.8, 0.8, 0.08], sub: true, t0: 1.0, t1: 2.0 },
    { bbox: [0.1, 0.8, 0.8, 0.08], sub: true, t0: 2.4, t1: 3.0 },
  ], { timePadSeconds: 0.1, subtitleHoldSeconds: 0.8, duration: 5.0 })
  // First line held to 2.4 (not 2.8) then padded +0.1 -> 2.5
  assert.equal(out[0].t0, 0.9)
  assert.equal(out[0].t1, 2.5)
  assert.equal(out[1].t0, 2.3)
  assert.equal(out[1].t1, 3.9)
})

test('clean-region: previewDest collision rejected and preview failure unlinks cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-clean-prev-'))
  try {
    const dest = join(dir, 'cleaned.mp4')
    const err = await invalid(cleanRegion.execute(
      { videoUrl: '/local/a.mp4', regions: [{ bbox: [0.2, 0.2, 0.2, 0.1] }], previewDest: dest },
      { dest, tmpDir: dir, addFile() {}, runFprobe: async () => '{}', runFfmpeg: async () => {} },
    ))
    assert.equal(err.code, 'video-invalid-input')

    const previewPath = join(dir, 'preview.jpg')
    await writeFile(previewPath, 'stale')
    let call = 0
    const out = await cleanRegion.execute(
      { videoUrl: '/local/a.mp4', regions: [{ bbox: [0.2, 0.2, 0.2, 0.1] }], previewDest: previewPath },
      {
        dest,
        tmpDir: dir,
        addFile() {},
        runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 180, duration: '2' }] }),
        runFfmpeg: async () => {
          call += 1
          if (call === 2) throw new VideoError('video-ffmpeg-failed', 'preview boom')
        },
      },
    )
    assert.ok(out.result.degraded.includes('preview-render-failed'))
    assert.equal(out.result.previewPath, undefined)
    await assert.rejects(() => stat(previewPath), { code: 'ENOENT' })

    // previewDest equal to sourcePath must be rejected before spawning FFmpeg.
    const srcErr = await invalid(cleanRegion.execute(
      { videoUrl: dest, regions: [{ bbox: [0.2, 0.2, 0.2, 0.1] }], previewDest: dest },
      { dest: join(dir, 'other.mp4'), tmpDir: dir, addFile() {}, runFprobe: async () => '{}', runFfmpeg: async () => {} },
    ))
    assert.equal(srcErr.code, 'video-invalid-input')
    assert.match(srcErr.message, /source input/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// video_drive_prep
// ---------------------------------------------------------------------------

test('drive-prep: masked motion curve ignores active overlay region and cut picker prefers cuts or calm beat troughs', () => {
  const w = 40; const h = 40
  const frames = []
  for (let i = 0; i < 6; i += 1) {
    const g = new Uint8Array(w * h).fill(100)
    // Flashing bottom subtitle region (y >= 32)
    const barVal = i % 2 === 0 ? 0 : 255
    for (let y = 32; y < h; y += 1) for (let x = 0; x < w; x += 1) g[y * w + x] = barVal
    frames.push(g)
  }
  const unmasked = drivePrep.computeMaskedMotionCurve(frames, w, h, 12, [])
  const masked = drivePrep.computeMaskedMotionCurve(frames, w, h, 12, [{ bbox: [0, 0.78, 1, 0.22] }])
  assert.ok(unmasked.energies.every((e) => e > 20))
  assert.ok(masked.energies.every((e) => e === 0))

  // Prefer source cut inside window
  const times = Array.from({ length: 120 }, (_, i) => i * 0.1)
  const energies = times.map((t) => (Math.abs(t - 4.2) < 0.15 ? 0.05 : 1.0))
  const byCut = drivePrep.selectDriveCutPoints(0, 8.0, times, energies, [4.2], [3.9], { min: 2.5, max: 6.0, preferred: 4.0 }, 120)
  assert.equal(byCut.length, 1)
  assert.equal(byCut[0].reason, 'cut')
  assert.equal(byCut[0].time, 3.9)

  // Without cuts, pick calm trough near beat
  const byBeat = drivePrep.selectDriveCutPoints(0, 8.0, times, energies, [4.2], [], { min: 2.5, max: 6.0, preferred: 4.0 }, 120)
  assert.equal(byBeat.length, 1)
  assert.equal(byBeat[0].reason, 'beat')
  assert.ok(Math.abs(byBeat[0].time - 4.2) <= 0.15)
})

test('drive-prep: join fails loudly on missing/empty segment and never spawns FFmpeg', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-drive-join-'))
  try {
    const validFile = join(dir, 'seg1.mp4')
    await writeFile(validFile, 'data')
    let ffmpegCalls = 0
    const err = await invalid(drivePrep.execute(
      {
        mode: 'join',
        segments: [
          { id: 'seg-001', videoUrl: validFile },
          { id: 'seg-002', videoUrl: join(dir, 'missing.mp4') },
        ],
      },
      {
        dest: dir,
        tmpDir: dir,
        addFile() {},
        materialize: async (p) => p,
        runFprobe: async () => '{}',
        runFfmpeg: async () => { ffmpegCalls += 1 },
      },
    ))
    assert.ok(err instanceof VideoError)
    assert.equal(err.code, 'video-drive-segment-missing')
    assert.equal(ffmpegCalls, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// audio_analyze & audio_stems
// ---------------------------------------------------------------------------

test('audio-analyze: bypasses decode cleanly when input has no audio stream', async () => {
  let rawCalls = 0
  const out = await audioAnalyze.execute(
    { mediaUrl: '/local/silent.mp4' },
    {
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video', width: 320, height: 180, duration: '2.0' }], format: { duration: '2.0' } }),
      runFfmpegRaw: async () => { rawCalls += 1; return { stdout: Buffer.alloc(0) } },
    },
  )
  assert.equal(rawCalls, 0)
  assert.equal(out.result.no_audio_stream, true)
  assert.equal(out.result.hasAudio, false)
  assert.equal(isLosslessJson(out), true)
})

test('audio-stems: bypasses Python/uv runtime probe when input has no audio stream', async () => {
  let probeCalls = 0
  let uvCalls = 0
  const out = await audioStems.execute(
    { mediaUrl: '/local/no-audio.mp4' },
    {
      dest: '/tmp/stems-out',
      tmpDir: '/tmp',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'video' }] }),
      runStemsRuntimeProbe: async () => { probeCalls += 1 },
      runUvProbe: async () => { uvCalls += 1 },
    },
  )
  assert.equal(probeCalls, 0)
  assert.equal(uvCalls, 0)
  assert.equal(out.result.no_audio_stream, true)
})

test('audio-stems: maps missing deps to audio-stems-deps-missing and passes --ffmpeg in uv mode', async () => {
  audioStems.clearStemsPythonCache()
  const err = await invalid(audioStems.execute(
    { mediaUrl: '/local/with-audio.mp4' },
    {
      dest: '/tmp/stems-out',
      tmpDir: '/tmp',
      addFile() {},
      bin: { ffmpeg: '/opt/bin/ffmpeg' },
      videoConfig: { video: { pythonPath: '/bad/py' } },
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'audio' }] }),
      runStemsRuntimeProbe: async () => { throw Object.assign(new Error('missing'), { stderrTail: "No module named 'onnxruntime'" }) },
    },
  ))
  assert.equal(err.code, 'audio-stems-deps-missing')
  assert.match(err.message, /configured python/)

  audioStems.clearStemsPythonCache()
  let seenUvArgs = null
  const out = await audioStems.execute(
    { mediaUrl: '/local/with-audio.mp4', threads: 2 },
    {
      dest: '/tmp/stems-out',
      tmpDir: '/tmp',
      addFile() {},
      bin: { ffmpeg: '/opt/bin/ffmpeg' },
      runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'audio' }] }),
      runStemsRuntimeProbe: async () => { throw Object.assign(new Error('missing'), { stderrTail: "No module named 'onnxruntime'" }) },
      runUvProbe: async () => {},
      runUv: async (args) => {
        seenUvArgs = args
        return {
          stdout: JSON.stringify({
            type: 'complete',
            model: 'UVR-MDX-NET-Inst_HQ_3.onnx',
            sampleRate: 44100,
            durationSeconds: 3.5,
            originalDb: -12.3,
            vocalsDb: -15.4,
            musicDb: -16.2,
          }),
        }
      },
    },
  )
  assert.ok(seenUvArgs.includes('numpy'))
  assert.ok(seenUvArgs.includes('onnxruntime'))
  assert.ok(!seenUvArgs.some((a) => String(a).includes('opencv')))
  assert.equal(seenUvArgs[seenUvArgs.indexOf('--ffmpeg') + 1], '/opt/bin/ffmpeg')
  assert.equal(seenUvArgs[seenUvArgs.indexOf('--threads') + 1], '2')
  assert.equal(out.files.length, 3)
  assert.equal(out.result.python, 'uv (managed python 3.11)')
  assert.equal(isLosslessJson(out), true)
})

test('audio-stems: rejects unsafe modelPath before spawn and ignores untrusted modelUrl/modelsDir', async () => {
  for (const badModelPath of ['--bad', 'file:///tmp/m.onnx', 'rel/model.onnx']) {
    assert.throws(() => audioStems.validate({ mediaUrl: '/local/a.mp4', modelPath: badModelPath }), VideoError)
  }
  const args = audioStems.buildStemsCliArgs(
    { mediaUrl: '/local/a.mp4', modelUrl: 'http://127.0.0.1/evil.onnx', modelsDir: '/tmp/evil' },
    { scriptPath: '/opt/stems_engine.py', inputPath: '/local/a.mp4', outputDir: '/tmp/out', ffmpegBin: 'ffmpeg' },
  )
  assert.ok(!args.includes('--model-url'))
  assert.ok(!args.includes('--models-dir'))
})

test('drive-prep: validate delegates array regions to clean-region validation', () => {
  assert.throws(() => drivePrep.validate({ mode: 'prepare', videoUrl: '/local/a.mp4', regions: [] }), VideoError)
  assert.throws(() => drivePrep.validate({ mode: 'prepare', videoUrl: '/local/a.mp4', regions: [{ bbox: [0.9, 0.9, 0.5, 0.5] }] }), VideoError)
  drivePrep.validate({ mode: 'prepare', videoUrl: '/local/a.mp4', regions: [{ bbox: [0.1, 0.8, 0.5, 0.1] }] })
})
