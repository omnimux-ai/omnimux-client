import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveBin } from './engine/ffmpeg.js'
import { createSemaphore } from './engine/queue.js'
import { executeVideoProcess } from './engine/job.js'
import { isLosslessJson } from '../lib/host-kit.js'

const SKIP = process.env.OMNIMUX_VIDEO_SKIP_FFMPEG === '1'
const bin = SKIP ? { missing: true } : resolveBin({})
const hasFfmpeg = !bin.missing
const maybe = hasFfmpeg ? test : test.skip

let dir = ''
let fixtureMulti = ''
let fixtureTagged = ''
let fixtureAltered = ''

function ff(args) {
  execFileSync(bin.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: 'inherit' })
}

before(async () => {
  if (!hasFfmpeg) return
  dir = await mkdtemp(join(tmpdir(), 'omnimux-video-p3a-live-'))
  fixtureMulti = join(dir, 'multi.mp4')
  fixtureTagged = join(dir, 'tagged.mp4')
  fixtureAltered = join(dir, 'altered.mp4')

  // Build 3-shot synthetic clip (A: blue, B: red, C: blue repeat of A) with letterbox bars and static bottom white bar
  const fc = [
    '[0:v]pad=320:240:0:30:black,drawbox=x=60:y=176:w=200:h=20:color=white:t=fill[v0]',
    '[1:v]pad=320:240:0:30:black,drawbox=x=60:y=176:w=200:h=20:color=white:t=fill[v1]',
    '[2:v]pad=320:240:0:30:black,drawbox=x=60:y=176:w=200:h=20:color=white:t=fill[v2]',
    '[v0][v1][v2]concat=n=3:v=1:a=0[v]',
  ].join(';')
  ff([
    '-f', 'lavfi', '-i', 'color=c=0x1e60d0:s=320x180:r=15:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=0xd03020:s=320x180:r=15:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=0x1e60d0:s=320x180:r=15:d=1.2',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3.6',
    '-filter_complex', fc, '-map', '[v]', '-map', '3:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', fixtureMulti,
  ])

  ff([
    '-i', fixtureMulti,
    '-metadata', 'comment=Tencent CAPD MTS aigc:seedance',
    '-c', 'copy',
    fixtureTagged,
  ])

  ff([
    '-f', 'lavfi', '-i', 'color=c=0x1e60d0:s=320x180:r=15:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=0xf5f5f5:s=320x180:r=15:d=1.2',
    '-f', 'lavfi', '-i', 'color=c=0x1e60d0:s=320x180:r=15:d=1.2',
    '-filter_complex', fc, '-map', '[v]',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p',
    '-an', fixtureAltered,
  ])
})

after(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

const acquire = createSemaphore(2)
const exec = (capability, input, dest) => executeVideoProcess({
  capability,
  input,
  dest,
  bin,
  acquire,
  procs: new Set(),
  videoConfig: { video: { ffmpegPath: '', maxConcurrent: 2 } },
})

maybe('live p3a: media_metadata parses fps, audio stream, and transcode/AIGC tags', async () => {
  const out = await exec('media_metadata', { mediaUrl: fixtureTagged }, undefined)
  assert.equal(out.result.fps, 15)
  assert.equal(out.result.has_audio, true)
  assert.equal(out.result.forensic_tags.transcoded, true)
  assert.equal(out.result.forensic_tags.aigc_declared, true)
  assert.equal(isLosslessJson(out), true)
})

maybe('live p3a: video_forensics detects cropBox, shots, sameClipAs, persistentOverlays, and rhythmCurve', async () => {
  const out = await exec('video_forensics', { videoUrl: fixtureMulti }, undefined)
  assert.equal(isLosslessJson(out), true)
  assert.ok(out.result.shots.length >= 3, `expected >=3 shots, got ${out.result.shots.length}`)
  assert.equal(out.result.sameClipGroups.length >= 1, true, 'expected repeated blue shot group')
  assert.equal(out.result.contentCropBox.hasBorders, true)
  assert.ok(out.result.rhythmCurve.values.length > 4)
  assert.ok(out.result.persistentOverlays.length >= 1, 'expected static bottom white bar overlay')
})

maybe('live p3a: video_scene_detect classifyTransitions=true attaches transition metadata', async () => {
  const outDir = join(dir, 'scene-out')
  const out = await exec('video_scene_detect', {
    videoUrl: fixtureMulti,
    classifyTransitions: true,
    extractFrames: false,
  }, outDir)
  assert.ok(out.result.cuts.length >= 2)
  assert.ok(out.result.cuts[0].transition)
  assert.ok(out.result.contentCropBox)
  assert.equal(isLosslessJson(out), true)
})

maybe('live p3a: video_survey overview, zoom, and pack_ir produce real sheets and layered IR', async () => {
  const ovDir = join(dir, 'survey-ov')
  const ov = await exec('video_survey', { videoUrl: fixtureMulti, mode: 'overview', maxTiles: 6 }, ovDir)
  assert.ok(ov.files.some((f) => f.path.endsWith('sheet-001.jpg')))
  assert.ok((await stat(join(ovDir, 'sheet-001.jpg'))).size > 500)
  assert.ok((await stat(join(ovDir, 'survey-index.json'))).size > 100)

  const zmDir = join(dir, 'survey-zm')
  const zm = await exec('video_survey', { videoUrl: fixtureMulti, mode: 'zoom', startSeconds: 0.8, endSeconds: 1.8, frameCount: 6 }, zmDir)
  assert.ok(zm.files.some((f) => f.path.endsWith('zoom-001.jpg')))
  assert.ok((await stat(join(zmDir, 'zoom-001.jpg'))).size > 500)

  const irDir = join(dir, 'survey-ir')
  const ir = await exec('video_survey', { videoUrl: fixtureTagged, mode: 'pack_ir' }, irDir)
  assert.equal(ir.files.length, 4)
  const videoMd = await readFile(join(irDir, 'VIDEO.md'), 'utf8')
  assert.match(videoMd, /VIDEO\.md/)
  assert.match(videoMd, /平台二次转码/)
})

maybe('live p3a: video_compare scoreDiff + worstFrameDest and reveal_slowmo', async () => {
  const cmpPath = join(dir, 'cmp.mp4')
  const worstPath = join(dir, 'worst.jpg')
  const cmp = await exec('video_compare', {
    originalUrl: fixtureMulti,
    remakeUrl: fixtureAltered,
    scoreDiff: true,
    worstFrameDest: worstPath,
    segmentSeconds: 1.2,
  }, cmpPath)
  assert.ok(cmp.result.diffScore)
  assert.ok(cmp.result.diffScore.minSimilarity < 0.7)
  assert.ok((await stat(worstPath)).size > 500)
  assert.equal(isLosslessJson(cmp), true)

  const revealPath = join(dir, 'reveal.mp4')
  const rev = await exec('video_compare', {
    originalUrl: fixtureMulti,
    mode: 'reveal_slowmo',
    revealStartSeconds: 1.0,
    revealEndSeconds: 1.5,
    leadInSeconds: 0.5,
    reactionSeconds: 0.5,
    frameHoldSeconds: 0.1,
    freezeSeconds: 0.4,
    zoomFactor: 1.3,
  }, revealPath)
  assert.equal(rev.result.mode, 'reveal_slowmo')
  assert.ok((await stat(revealPath)).size > 1000)
})
