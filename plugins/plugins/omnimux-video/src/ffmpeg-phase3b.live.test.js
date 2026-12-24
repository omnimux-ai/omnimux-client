import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveBin } from './engine/ffmpeg.js'
import { createSemaphore } from './engine/queue.js'
import { executeVideoProcess } from './engine/job.js'
import { isLosslessJson } from '../lib/host-kit.js'

const SKIP = process.env.OMNIMUX_VIDEO_SKIP_FFMPEG === '1'
const bin = SKIP ? { missing: true } : resolveBin({})
const hasFfmpeg = !bin.missing
const maybe = hasFfmpeg ? test : test.skip

let dir = ''
let fixtureOverlay = ''
let fixtureNoAudio = ''
let fixtureTone = ''
let fixtureSilent = ''
let fixtureRhythm = ''

function ff(args) {
  execFileSync(bin.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}

before(async () => {
  if (!hasFfmpeg) return
  dir = await mkdtemp(join(tmpdir(), 'omnimux-video-p3b-live-'))
  fixtureOverlay = join(dir, 'overlay.mp4')
  fixtureNoAudio = join(dir, 'no-audio.mp4')
  fixtureTone = join(dir, 'tone.wav')
  fixtureSilent = join(dir, 'silent.wav')
  fixtureRhythm = join(dir, 'rhythm.wav')

  // 2-shot 6.4s clip (blue then red) with bottom white subtitle bar + 440Hz audio
  const fc = [
    '[0:v]drawbox=x=60:y=148:w=200:h=22:color=white:t=fill[v0]',
    '[1:v]drawbox=x=60:y=148:w=200:h=22:color=white:t=fill[v1]',
    '[v0][v1]concat=n=2:v=1:a=0[v]',
  ].join(';')
  ff([
    '-f', 'lavfi', '-i', 'color=c=0x2266cc:s=320x180:r=15:d=3.2',
    '-f', 'lavfi', '-i', 'color=c=0xcc3322:s=320x180:r=15:d=3.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6.4',
    '-filter_complex', fc, '-map', '[v]', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', fixtureOverlay,
  ])

  ff([
    '-f', 'lavfi', '-i', 'color=c=0x33aa55:s=320x180:r=15:d=2.0',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-an', fixtureNoAudio,
  ])

  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3.0', '-c:a', 'pcm_s16le', '-ar', '22050', '-ac', '1', fixtureTone])
  ff(['-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=22050', '-t', '2.0', '-c:a', 'pcm_s16le', fixtureSilent])
  // 120 BPM burst pulse synthesized via aevalsrc
  ff([
    '-f', 'lavfi',
    '-i', "aevalsrc='0.7*exp(-mod(t,0.5)*35)*(sin(2*PI*110*t)+0.4*sin(2*PI*220*t))+0.05*sin(2*PI*293.66*t)+0.05*sin(2*PI*440*t)':s=22050:d=6.0",
    '-c:a', 'pcm_s16le', fixtureRhythm,
  ])
})

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

const run = (capability, input, dest) => executeVideoProcess({
  capability,
  input,
  dest,
  bin,
  acquire: createSemaphore(2),
  procs: new Set(),
  videoConfig: { video: { ffmpegPath: bin.ffmpeg, maxConcurrent: 2 } },
})

maybe('live: video_clean_region cleans interior (delogo) and edge (boxblur) boxes plus previewDest', async () => {
  const outPath = join(dir, 'cleaned.mp4')
  const prevPath = join(dir, 'cleaned-preview.jpg')
  const res = await run('video_clean_region', {
    videoUrl: fixtureOverlay,
    regions: [
      { bbox: [0.18, 0.80, 0.64, 0.14], kind: 'subtitle_band', t0: 0.2, t1: 5.5 },
      { bbox: [0.0, 0.0, 0.2, 0.12], kind: 'corner_badge' },
    ],
    method: 'auto',
    previewDest: prevPath,
  }, outPath)
  assert.ok((await stat(outPath)).size > 1000)
  assert.ok((await stat(prevPath)).size > 500)
  assert.deepEqual(res.result.methodsUsed.sort(), ['blur', 'delogo'])
  assert.equal(isLosslessJson(res), true)
})

maybe('live: video_drive_prep prepare produces segments, preview sheet, and manifest; join concatenates & slices shots', async () => {
  const prepDir = join(dir, 'drive-prep')
  const prepRes = await run('video_drive_prep', {
    mode: 'prepare',
    videoUrl: fixtureOverlay,
    regions: 'auto',
    minSegmentSeconds: 2.0,
    maxSegmentSeconds: 4.0,
    preferredSegmentSeconds: 3.2,
    extractAudio: true,
  }, prepDir)
  assert.ok(prepRes.result.segmentCount >= 2)
  assert.ok((await stat(join(prepDir, 'segments-preview.jpg'))).size > 500)
  const manifest = JSON.parse(await readFile(join(prepDir, 'drive-manifest.json'), 'utf8'))
  assert.equal(manifest.segmentCount, prepRes.result.segmentCount)
  assert.equal(isLosslessJson(prepRes), true)

  const joinDir = join(dir, 'drive-join')
  const joinRes = await run('video_drive_prep', {
    mode: 'join',
    segments: prepRes.result.segments.map((s) => ({
      id: s.id,
      videoUrl: s.videoPath,
      targetDurationSeconds: 2.0,
    })),
    shotBoundaries: [
      { index: 1, start: 0, end: 2.0 },
      { index: 2, start: 2.0, end: 4.0 },
    ],
    keepAudio: false,
  }, joinDir)
  assert.ok((await stat(join(joinDir, 'joined.mp4'))).size > 1000)
  assert.ok((await stat(join(joinDir, 'shot-001.mp4'))).size > 500)
  assert.ok((await stat(join(joinDir, 'shot-002.mp4'))).size > 500)
  assert.equal(joinRes.result.shots.length, 2)
  assert.equal(isLosslessJson(joinRes), true)

  // keepAudio: true on muted segments must pad silence via anullsrc cleanly
  const joinAudioDir = join(dir, 'drive-join-audio')
  const joinAudioRes = await run('video_drive_prep', {
    mode: 'join',
    segments: prepRes.result.segments.map((s) => ({
      id: s.id,
      videoUrl: s.videoPath,
      targetDurationSeconds: 1.5,
    })),
    keepAudio: true,
  }, joinAudioDir)
  assert.ok((await stat(join(joinAudioDir, 'joined.mp4'))).size > 1000)
  assert.ok(joinAudioRes.result.degraded.includes('segment-audio-padded-silence'))
  assert.equal(isLosslessJson(joinAudioRes), true)

  // Missing segment must fail loudly without creating joined.mp4
  const badJoinDir = join(dir, 'drive-join-bad')
  await assert.rejects(
    () => run('video_drive_prep', {
      mode: 'join',
      segments: [
        { id: 'seg-001', videoUrl: prepRes.result.segments[0].videoPath },
        { id: 'seg-002', videoUrl: join(dir, 'does-not-exist.mp4') },
      ],
    }, badJoinDir),
    (e) => e.code === 'video-drive-segment-missing',
  )
})

maybe('live: audio_analyze handles no-audio video, silence, steady tone, and 120 BPM pulse track', async () => {
  const noAud = await run('audio_analyze', { mediaUrl: fixtureNoAudio }, dir)
  assert.equal(noAud.result.no_audio_stream, true)

  const silent = await run('audio_analyze', { mediaUrl: fixtureSilent }, dir)
  assert.equal(silent.result.silent, true)
  assert.equal(silent.result.music.present, false)

  const tone = await run('audio_analyze', { mediaUrl: fixtureTone }, dir)
  assert.equal(tone.result.steadyTone, true)
  assert.equal(tone.result.music.present, false)

  const rhythm = await run('audio_analyze', { mediaUrl: fixtureRhythm, cuts: [1.0, 2.5, 4.0] }, dir)
  assert.equal(rhythm.result.music.present, true)
  assert.ok(rhythm.result.music.bpm !== null && Math.abs(rhythm.result.music.bpm - 120) <= 6)
  assert.equal(isLosslessJson(rhythm), true)
})

maybe('live: audio_stems skips Python/uv setup cleanly for video without audio stream', async () => {
  const stemsDir = join(dir, 'stems-no-audio')
  const res = await run('audio_stems', { mediaUrl: fixtureNoAudio }, stemsDir)
  assert.equal(res.result.no_audio_stream, true)
  assert.deepEqual(res.files, [])
})

maybe('live: video_clean_region handles imageUrl -> .jpg output with previewDest on FFmpeg 8+', async () => {
  const srcImg = join(dir, 'src-frame.png')
  const cleanedJpg = join(dir, 'cleaned-frame.jpg')
  const prevJpg = join(dir, 'cleaned-frame-prev.jpg')
  ff([
    '-f', 'lavfi', '-i', 'color=c=0x2266cc:s=320x180:d=1',
    '-vf', 'drawbox=x=60:y=130:w=200:h=30:color=white:t=fill',
    '-frames:v', '1', srcImg,
  ])
  const res = await run('video_clean_region', {
    imageUrl: srcImg,
    regions: [{ bbox: [0.18, 0.72, 0.64, 0.17], kind: 'subtitle_band' }],
    method: 'auto',
    previewDest: prevJpg,
  }, cleanedJpg)
  assert.ok((await stat(cleanedJpg)).size > 500)
  assert.ok((await stat(prevJpg)).size > 500)
  assert.equal(res.result.previewPath, prevJpg)
  assert.equal(isLosslessJson(res), true)
})

maybe('live: video_clean_region cleans 4x4 edge box with boxblur chromaR=0 without crashing FFmpeg', async () => {
  const outPath = join(dir, 'cleaned-4x4.mp4')
  const res = await run('video_clean_region', {
    videoUrl: fixtureOverlay,
    regions: [{ bbox: [0.0, 0.0, 0.012, 0.02], kind: 'corner_badge' }],
    padFraction: 0,
    method: 'blur',
    keepAudio: false,
  }, outPath)
  assert.ok((await stat(outPath)).size > 500)
  assert.equal(res.result.cleanedRegions[0].method, 'blur')
  assert.ok(res.result.cleanedRegions[0].w <= 5 && res.result.cleanedRegions[0].h <= 5)
  assert.equal(isLosslessJson(res), true)
})

test('stems_engine.py passes AST syntax and --help checks without writing __pycache__', (t) => {
  const scriptPath = fileURLToPath(new URL('../scripts/stems_engine.py', import.meta.url))
  try {
    execFileSync('python3', ['-B', '-c', 'import ast, sys; ast.parse(open(sys.argv[1], encoding="utf-8").read(), filename=sys.argv[1])', scriptPath], { stdio: 'pipe' })
    const helpOut = execFileSync('python3', ['-B', scriptPath, '--help'], { encoding: 'utf8', stdio: 'pipe' })
    assert.match(helpOut, /--ffmpeg/)
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      t.skip('python3 not available in environment')
      return
    }
    throw err
  }
})
