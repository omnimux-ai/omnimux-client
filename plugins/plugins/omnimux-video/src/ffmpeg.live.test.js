import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBin, spawnFfmpeg, spawnFfprobe } from './engine/ffmpeg.js'
import { executeVideoProcess } from './engine/job.js'
import { createSemaphore } from './engine/queue.js'
import { VideoError } from './errors.js'

/**
 * Live smoke tests against a real ffmpeg. Skipped when
 * OMNIMUX_VIDEO_SKIP_FFMPEG=1 or when ffmpeg/ffprobe are not on PATH.
 */
const SKIP = process.env.OMNIMUX_VIDEO_SKIP_FFMPEG === '1'
const bin = resolveBin({})
const enabled = !SKIP && !bin.missing

let dir
const acquire = createSemaphore(1)
const videoConfig = { video: { ffmpegPath: '', maxConcurrent: 1 } }
const runFfmpeg = (args) => spawnFfmpeg({ bin, args, timeoutMs: 120_000 })
const runFprobe = (args) => spawnFfprobe({ bin, args, timeoutMs: 30_000 })

before(async () => {
  if (!enabled) return
  dir = await mkdtemp(join(tmpdir(), 'omnimux-video-live-'))
  // 1s color block with audio
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-y', join(dir, 'fixture.mp4'),
  ])
  // 1s color block WITHOUT audio
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', join(dir, 'noaudio.mp4'),
  ])
  // second same-encoded clip for merge
  await runFfmpeg([
    '-f', 'lavfi', '-i', 'color=c=green:s=320x240:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1',
    '-c:v', 'libx264', '-c:a', 'aac', '-shortest', '-y', join(dir, 'fixture2.mp4'),
  ])
  // two still images
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=320x240:d=1', '-frames:v', '1', '-y', join(dir, 'img1.png')])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=1', '-frames:v', '1', '-y', join(dir, 'img2.png')])
})

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

const maybe = (name, fn) => {
  if (!enabled) {
    test(name, { skip: 'no ffmpeg (set OMNIMUX_VIDEO_SKIP_FFMPEG=1 to skip explicitly)' }, () => {})
    return
  }
  test(name, fn)
}

const exec = (capability, input, dest) => executeVideoProcess({
  capability, input, dest, bin, acquire, procs: new Set(), videoConfig,
})

maybe('smoke: media_metadata reads duration/width/height', async () => {
  const out = await exec('media_metadata', { mediaUrl: join(dir, 'fixture.mp4') }, undefined)
  assert.equal(out.mode, 'live')
  assert.ok(Math.abs(out.result.duration - 1) < 0.2, `duration ${out.result.duration}`)
  assert.equal(out.result.width, 320)
  assert.equal(out.result.height, 240)
})

maybe('smoke: video_trim 0-0.5s produces a file', async () => {
  const dest = join(dir, 'trim.mp4')
  const out = await exec('video_trim', { videoUrl: join(dir, 'fixture.mp4'), startSeconds: 0, durationSeconds: 0.5 }, dest)
  assert.equal(out.mode, 'live')
  await assert.doesNotReject(() => stat(dest))
  const meta = await exec('media_metadata', { mediaUrl: dest }, undefined)
  assert.ok(Math.abs(meta.result.duration - 0.5) < 0.15, `trimmed duration ${meta.result.duration}`)
})

maybe('smoke: video_split two segments in dest dir', async () => {
  const destDir = join(dir, 'split-dir')
  const out = await exec('video_split', {
    videoUrl: join(dir, 'fixture.mp4'),
    segments: [{ startSeconds: 0, durationSeconds: 0.4 }, { startSeconds: 0.4, endSeconds: 0.9 }],
  }, destDir)
  assert.equal(out.files.length, 2)
  assert.ok(out.files.every((f) => /segment-\d{3}\.mp4$/.test(f.path)))
  await assert.doesNotReject(() => stat(join(destDir, 'segment-001.mp4')))
  await assert.doesNotReject(() => stat(join(destDir, 'segment-002.mp4')))
})

maybe('smoke: audio_extract with audio track', async () => {
  const dest = join(dir, 'audio.mp3')
  const out = await exec('audio_extract', { videoUrl: join(dir, 'fixture.mp4'), outputFormat: 'mp3' }, dest)
  assert.equal(out.mode, 'live')
  assert.ok(!out.no_audio_stream)
  await assert.doesNotReject(() => stat(dest))
})

maybe('smoke: audio_extract on no-audio video → no_audio_stream true under result', async () => {
  const out = await exec('audio_extract', { videoUrl: join(dir, 'noaudio.mp4') }, join(dir, 'nope.mp3'))
  assert.equal(out.mode, 'live')
  assert.equal(out.result?.no_audio_stream, true)
  assert.equal(out.result?.duration, 0)
  assert.deepEqual(out.files, [])
})

maybe('smoke: video_scene_detect finds cuts and extracts frames', async () => {
  // Two high-contrast solid-color clips (red → white), concat into a 2s cut.
  // High contrast is required: ffmpeg's `scene` metric stays near-zero for
  // subtle hue flips (e.g. red→green), so we assert on a detectable jump.
  const red = join(dir, 'sc-red.mp4')
  const white = join(dir, 'sc-white.mp4')
  const sceneIn = join(dir, 'scene.mp4')
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', red])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=white:s=320x240:d=1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', white])
  await runFfmpeg([
    '-i', red, '-i', white,
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[out]',
    '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', sceneIn,
  ])
  const destDir = join(dir, 'scene-dir')
  const out = await exec('video_scene_detect', { videoUrl: sceneIn }, destDir)
  assert.equal(out.mode, 'live')
  assert.ok(out.result?.count >= 1, `scene count should be >= 1, got ${out.result?.count}`)
  await assert.doesNotReject(() => stat(join(destDir, 'frame-001.jpg')))
})

maybe('smoke: video_merge two same-encoded clips', async () => {
  const dest = join(dir, 'merged.mp4')
  const out = await exec('video_merge', {
    videoUrls: [join(dir, 'fixture.mp4'), join(dir, 'fixture2.mp4')],
    keepAudio: true,
  }, dest)
  assert.equal(out.mode, 'live')
  await assert.doesNotReject(() => stat(dest))
  const meta = await exec('media_metadata', { mediaUrl: dest }, undefined)
  assert.ok(Math.abs(meta.result.duration - 2) < 0.3, `merged duration ${meta.result.duration}`)
})

maybe('smoke: slideshow_export two images', async () => {
  const dest = join(dir, 'slideshow.mp4')
  const out = await exec('slideshow_export', {
    imageUrls: [join(dir, 'img1.png'), join(dir, 'img2.png')],
    durationPerImage: 0.5,
    resolution: '720p',
    aspectRatio: '9:16',
    transitionType: 'none',
  }, dest)
  assert.equal(out.mode, 'live')
  await assert.doesNotReject(() => stat(dest))
  assert.equal(out.result.canvas, '720x1280')
})

maybe('smoke: video_export two clips, 720x1280 canvas', async () => {
  const dest = join(dir, 'export.mp4')
  const out = await exec('video_export', {
    clips: [
      { url: join(dir, 'fixture.mp4'), type: 'video', duration: 0.6 },
      { url: join(dir, 'fixture2.mp4'), type: 'video', duration: 0.6 },
    ],
    resolution: '720p',
    aspectRatio: '9:16',
    frameRate: 30,
  }, dest)
  assert.equal(out.mode, 'live')
  await assert.doesNotReject(() => stat(dest))
  const probe = await runFprobe(['-select_streams', 'v:0', '-show_entries', 'stream=width,height,duration', '-of', 'json', dest])
  const info = JSON.parse(probe)
  const s = info.streams[0]
  assert.equal(s.width, 720)
  assert.equal(s.height, 1280)
  assert.ok(Math.abs(Number(s.duration) - 1.2) < 0.4, `export duration ${s.duration}`)
})

maybe('smoke: video_export burns subtitles (or reports missing libass)', async () => {
  const dest = join(dir, 'export-sub.mp4')
  const input = {
    clips: [
      { url: join(dir, 'fixture.mp4'), type: 'video', duration: 0.6 },
      { url: join(dir, 'fixture2.mp4'), type: 'video', duration: 0.6 },
    ],
    resolution: '720p',
    aspectRatio: '9:16',
    frameRate: 30,
    subtitles: { segments: [{ start: 0, duration: 0.6, text: 'hello world' }] },
  }
  const libass = await hasFilter('ass')
  try {
    const out = await exec('video_export', input, dest)
    assert.equal(out.mode, 'live')
    await assert.doesNotReject(() => stat(dest))
    const probe = await runFprobe(['-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', dest])
    const s = JSON.parse(probe).streams[0]
    assert.equal(s.width, 720)
    assert.equal(s.height, 1280)
  } catch (error) {
    if (libass) throw error // should have worked
    // Documented environment limitation: no libass in this ffmpeg build.
    assert.equal(error.code, 'video-export-failed')
    assert.match(error.hint ?? '', /libass/)
  }
})

/** True when the current ffmpeg exposes the given filter. */
async function hasFilter(name) {
  try {
    const { stdout } = await runFfmpeg(['-filters'])
    return new RegExp(`\\s${name}\\s`).test(stdout)
  } catch {
    return false
  }
}

maybe('smoke: video_depth produces grayscale depth output with audio', async () => {
  const dest = join(dir, 'depth.mp4')
  const out = await executeVideoProcess({
    capability: 'video_depth',
    input: {
      videoUrl: join(dir, 'fixture.mp4'),
      maxEdge: 308,
      keepAudio: true,
      durationSeconds: 0.5,
      provider: 'cpu',
    },
    dest,
    bin,
    acquire,
    procs: new Set(),
    videoConfig: { video: { ffmpegPath: '', maxConcurrent: 1, pythonPath: '', modelsDir: '' } },
  })
  assert.equal(out.mode, 'live')
  assert.equal(out.files[0].path, dest)
  const st = await stat(dest)
  assert.ok(st.size > 1000)
  const probeStdout = await runFprobe([
    '-show_entries', 'stream=codec_type,width,height',
    '-of', 'json',
    dest,
  ])
  const info = JSON.parse(probeStdout || '{}')
  const hasVideo = (info.streams || []).some((s) => s.codec_type === 'video')
  const hasAudio = (info.streams || []).some((s) => s.codec_type === 'audio')
  assert.equal(hasVideo, true)
  assert.equal(hasAudio, true)
})

maybe('smoke: bogus ffmpegPath → ffmpeg-missing', async () => {
  const missing = resolveBin({ ffmpegPath: '/nonexistent/ffmpeg-xyz' })
  assert.equal(missing.missing, true)
  await assert.rejects(
    () => executeVideoProcess({
      capability: 'video_trim',
      input: { videoUrl: join(dir, 'fixture.mp4') },
      dest: join(dir, 'never.mp4'),
      bin: missing,
      acquire: async (fn) => fn(),
      procs: new Set(),
      videoConfig,
    }),
    (e) => e instanceof VideoError && e.code === 'ffmpeg-missing',
  )
})

maybe('smoke: adaptive video_scene_detect catches same-luma flat flip and ignores 1-frame white flash', async () => {
  const r = join(dir, 'ad-red.mp4')
  const g = join(dir, 'ad-green.mp4')
  const w = join(dir, 'ad-white.mp4')
  const r2 = join(dir, 'ad-red2.mp4')
  const seq = join(dir, 'ad-seq.mp4')
  const fadeSeq = join(dir, 'ad-fade.mp4')
  const black = join(dir, 'ad-black.mp4')
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=0xFF0000:s=160x120:r=15:d=0.8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', r])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=0xFFFFFF:s=160x120:r=15:d=0.07', '-frames:v', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', w])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=0xFF0000:s=160x120:r=15:d=0.8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', r2])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=0x008200:s=160x120:r=15:d=0.8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', g])
  await runFfmpeg([
    '-i', r, '-i', w, '-i', r2, '-i', g,
    '-filter_complex', '[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[out]',
    '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', seq,
  ])
  const out = await exec('video_scene_detect', { videoUrl: seq, extractFrames: false }, join(dir, 'ad-out'))
  assert.equal(out.result.detector, 'adaptive')
  assert.equal(out.result.count, 1, `expected 1 cut (flash rejected, same-luma flip detected), got ${JSON.stringify(out.result.cuts)}`)
  assert.ok(out.result.cuts[0].time > 1.3 && out.result.cuts[0].time < 2.0)

  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=0x000000:s=160x120:r=15:d=0.3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', black])
  await runFfmpeg([
    '-i', r, '-i', black, '-i', g,
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[out]',
    '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', fadeSeq,
  ])
  const fadeOut = await exec('video_scene_detect', { videoUrl: fadeSeq, extractFrames: false }, join(dir, 'ad-fade-out'))
  assert.equal(fadeOut.result.detector, 'adaptive')
  assert.ok(fadeOut.result.cuts.length >= 1, `expected fade cut, got ${JSON.stringify(fadeOut.result.cuts)}`)
})

maybe('smoke: video_unit_split recovers unequal pixel cuts and falls back proportionally on single-color clip', async () => {
  const s1 = join(dir, 'u-1.mp4')
  const s2 = join(dir, 'u-2.mp4')
  const s3 = join(dir, 'u-3.mp4')
  const unit = join(dir, 'u-all.mp4')
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=15:d=0.8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s1])
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=s=160x120:r=15:d=1.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s2])
  await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=yellow:s=160x120:r=15:d=0.8', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', s3])
  await runFfmpeg([
    '-i', s1, '-i', s2, '-i', s3,
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[out]',
    '-map', '[out]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', unit,
  ])
  const splitDir = join(dir, 'unit-split-dir')
  const out = await exec('video_unit_split', { videoUrl: unit, shotCount: 3 }, splitDir)
  assert.equal(out.result.splitMode, 'pixel-cuts')
  assert.equal(out.files.length, 3)
  assert.ok(out.result.shots[0].durationSeconds > 0.6 && out.result.shots[0].durationSeconds < 1.0)
  assert.ok(out.result.shots[1].durationSeconds > 1.2 && out.result.shots[1].durationSeconds < 1.6)
  assert.ok(out.result.shots[2].durationSeconds > 0.6 && out.result.shots[2].durationSeconds < 1.0)

  const fbDir = join(dir, 'unit-split-fb')
  const fbOut = await exec('video_unit_split', { videoUrl: join(dir, 'noaudio.mp4'), shotCount: 2 }, fbDir)
  assert.equal(fbOut.result.splitMode, 'proportional-fallback')
  assert.deepEqual(fbOut.result.degraded, ['insufficient-pixel-cuts'])
  assert.equal(fbOut.files.length, 2)
})

maybe('smoke: video_retime supports smooth, bookend=false trim, seamTrim, warp, and still_motion', async () => {
  const src2s = join(dir, 'rt-2s.mp4')
  const ref2s = join(dir, 'rt-ref.mp4')
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=s=160x120:r=15:d=2.0', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', src2s])
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=15:d=1.2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', ref2s])

  const smoothDest = join(dir, 'rt-smooth.mp4')
  const smoothOut = await exec('video_retime', { videoUrl: src2s, targetFrames: 18, fps: 15, mode: 'smooth', bookend: true }, smoothDest)
  assert.equal(smoothOut.result.appliedMode, 'smooth')
  const smoothMeta = await exec('media_metadata', { mediaUrl: smoothDest }, undefined)
  assert.ok(Math.abs(smoothMeta.result.duration - 1.2) < 0.2)

  const trimDest = join(dir, 'rt-trim.mp4')
  const trimOut = await exec('video_retime', { videoUrl: src2s, targetDurationSeconds: 1.0, fps: 15, mode: 'smooth', bookend: false }, trimDest)
  assert.equal(trimOut.result.appliedMode, 'trimmed')
  assert.equal(trimOut.result.speed, 1)

  const seamDest = join(dir, 'rt-seam.mp4')
  const seamOut = await exec('video_retime', {
    videoUrl: src2s,
    targetFrames: 15,
    fps: 15,
    mode: 'even',
    seamTrimHeadFrames: 1,
    seamTrimTailFrames: 6,
  }, seamDest)
  assert.equal(seamOut.result.seamTrimHeadFrames, 1)
  assert.equal(seamOut.result.seamTrimTailFrames, 6)
  await assert.doesNotReject(() => stat(seamDest))

  const warpDest = join(dir, 'rt-warp.mp4')
  const warpOut = await exec('video_retime', {
    videoUrl: src2s,
    refVideoUrl: ref2s,
    targetFrames: 18,
    fps: 15,
    mode: 'warp',
  }, warpDest)
  assert.ok(['warped', 'smooth'].includes(warpOut.result.appliedMode))
  await assert.doesNotReject(() => stat(warpDest))

  const stillImg = join(dir, 'rt-still.png')
  await runFfmpeg(['-f', 'lavfi', '-i', 'testsrc=s=160x120:d=1', '-frames:v', '1', '-y', stillImg])
  const stillDest = join(dir, 'rt-still.mp4')
  const stillOut = await exec('video_retime', {
    imageUrl: stillImg,
    targetFrames: 20,
    fps: 10,
    width: 160,
    height: 120,
    zoomPerSecond: 0.15,
    panXPerSecond: 0.05,
  }, stillDest)
  assert.equal(stillOut.result.appliedMode, 'still_motion')
  const raw = await runFfmpeg([
    '-i', stillDest, '-vf', 'select=eq(n\\,0)+eq(n\\,19),scale=32:24', '-fps_mode', 'vfr', '-f', 'rawvideo', '-pix_fmt', 'gray', '-y', join(dir, 'rt-still-pair.raw'),
  ])
  void raw
  const { readFile } = await import('node:fs/promises')
  const pairBuf = await readFile(join(dir, 'rt-still-pair.raw'))
  assert.equal(pairBuf.length, 32 * 24 * 2)
  let delta = 0
  for (let i = 0; i < 32 * 24; i += 1) delta += Math.abs(pairBuf[i] - pairBuf[32 * 24 + i])
  assert.ok(delta > 0, 'still_motion zoompan must animate between first and last frame')
})

maybe('smoke: video_compare outputs side_by_side and top_bottom stacked dimensions', async () => {
  const sideDest = join(dir, 'cmp-side.mp4')
  await exec('video_compare', {
    originalUrl: join(dir, 'fixture.mp4'),
    remakeUrl: join(dir, 'fixture2.mp4'),
    layout: 'side_by_side',
    height: 240,
    audioSource: 'original',
    showLabels: true,
    originalLabel: "a';[0:v]null[x]",
    remakeLabel: "b':textfile=/etc/passwd",
  }, sideDest)
  const sideMeta = await exec('media_metadata', { mediaUrl: sideDest }, undefined)
  assert.equal(sideMeta.result.width, 640)
  assert.equal(sideMeta.result.height, 240)

  const topDest = join(dir, 'cmp-top.mp4')
  await exec('video_compare', {
    originalUrl: join(dir, 'fixture.mp4'),
    remakeUrl: join(dir, 'fixture2.mp4'),
    layout: 'top_bottom',
    width: 320,
    audioSource: 'none',
    showLabels: false,
  }, topDest)
  const topMeta = await exec('media_metadata', { mediaUrl: topDest }, undefined)
  assert.equal(topMeta.result.width, 320)
  assert.equal(topMeta.result.height, 480)
})