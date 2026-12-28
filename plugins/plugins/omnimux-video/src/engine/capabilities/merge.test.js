import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { VideoError } from '../../errors.js'
import * as merge from './merge.js'

test('merge: validate rejects unknown mode', () => {
  assert.throws(
    () => merge.validate({ videoUrls: ['/a.mp4', '/b.mp4'], mode: 'bogus' }),
    (e) => e instanceof VideoError && e.code === 'video-invalid-input',
  )
})

test('merge: auto mode uses stream copy when video/fps/audio match', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-merge-auto-'))
  const calls = []
  const ctx = {
    dest: join(dir, 'out.mp4'),
    tmpDir: dir,
    materialize: async (u) => u,
    runFprobe: async () => JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, pix_fmt: 'yuv420p', avg_frame_rate: '30/1' },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
      ],
      format: { duration: '2.0' },
    }),
    runFfmpeg: async (a) => calls.push(a),
    addFile() {},
  }
  try {
    const out = await merge.execute({ videoUrls: ['/a.mp4', '/b.mp4'], mode: 'auto', keepAudio: true }, ctx)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].includes('-c') && calls[0].includes('copy'))
    assert.equal(out.result.appliedMode, 'copy')
    assert.equal(out.result.normalized, false)
    assert.equal(out.result.durationSeconds, 4)
    assert.equal(out.result.hasAudio, true)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('merge: auto mode normalizes heterogeneous clips and synthesizes silence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-merge-norm-'))
  const calls = []
  let probeIdx = 0
  const ctx = {
    dest: join(dir, 'out.mp4'),
    tmpDir: dir,
    materialize: async (u) => u,
    runFprobe: async () => {
      probeIdx += 1
      if (probeIdx === 1) {
        return JSON.stringify({
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, pix_fmt: 'yuv420p', avg_frame_rate: '30/1' },
            { codec_type: 'audio', codec_name: 'aac', sample_rate: '44100', channels: 1 },
          ],
          format: { duration: '2.0' },
        })
      }
      return JSON.stringify({
        streams: [
          { codec_type: 'video', codec_name: 'hevc', width: 1280, height: 720, pix_fmt: 'yuv420p', avg_frame_rate: '25/1' },
        ],
        format: { duration: '1.5' },
      })
    },
    runFfmpeg: async (a) => calls.push(a),
    addFile() {},
  }
  try {
    const out = await merge.execute({ videoUrls: ['/a.mp4', '/b.mp4'], mode: 'auto', keepAudio: true }, ctx)
    assert.equal(calls.length, 1)
    const args = calls[0]
    const filterIdx = args.indexOf('-filter_complex')
    assert.ok(filterIdx >= 0)
    const filter = args[filterIdx + 1]
    assert.match(filter, /anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:1\.5000/)
    assert.match(filter, /concat=n=2:v=1:a=1\[vout\]\[aout\]/)
    assert.equal(out.result.appliedMode, 'reencode')
    assert.equal(out.result.normalized, true)
    assert.equal(out.result.hasAudio, true)
    assert.equal(out.result.durationSeconds, 3.5)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('merge: normalize mode respects keepAudio false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'omnimux-video-merge-mute-'))
  const calls = []
  const ctx = {
    dest: join(dir, 'out.mp4'),
    tmpDir: dir,
    materialize: async (u) => u,
    runFprobe: async () => JSON.stringify({
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 640, height: 360, pix_fmt: 'yuv420p', avg_frame_rate: '30/1' },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
      ],
      format: { duration: '2.0' },
    }),
    runFfmpeg: async (a) => calls.push(a),
    addFile() {},
  }
  try {
    const out = await merge.execute({ videoUrls: ['/a.mp4', '/b.mp4'], mode: 'normalize', keepAudio: false }, ctx)
    assert.equal(calls.length, 1)
    assert.ok(calls[0].includes('-an'))
    const filter = calls[0][calls[0].indexOf('-filter_complex') + 1]
    assert.match(filter, /concat=n=2:v=1:a=0\[vout\]/)
    assert.equal(out.result.appliedMode, 'reencode')
    assert.equal(out.result.hasAudio, false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('merge: validate rejects non-string mode arrays', () => {
  assert.throws(
    () => merge.validate({ videoUrls: ['/a.mp4', '/b.mp4'], mode: ['auto'] }),
    (e) => e instanceof VideoError && e.code === 'video-invalid-input',
  )
})

test('merge: findAutoMergeMismatch flags missing fps, attached_pic ignored, and audio sub-params', () => {
  const p1 = merge.parseMergeProbe(JSON.stringify({
    streams: [
      { codec_type: 'video', codec_name: 'h264', profile: 'High', width: 640, height: 360, pix_fmt: 'yuv420p', time_base: '1/15360', avg_frame_rate: '30/1', disposition: { attached_pic: 1 } },
      { codec_type: 'video', codec_name: 'h264', profile: 'Main', width: 640, height: 360, pix_fmt: 'yuv420p', time_base: '1/15360', avg_frame_rate: '30/1', duration: 'N/A' },
      { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', sample_fmt: 'fltp', channels: 2, channel_layout: 'stereo', duration: '1.8' },
    ],
  }))
  assert.equal(p1.video.profile, 'Main')
  assert.equal(p1.durationSeconds, 1.8)

  const pMissingFps = { ...p1, video: { ...p1.video, fps: 0 } }
  assert.equal(merge.findAutoMergeMismatch([p1, pMissingFps], true), 'fps')

  const pDiffLayout = { ...p1, audio: { ...p1.audio, channel_layout: 'mono' } }
  assert.equal(merge.findAutoMergeMismatch([p1, pDiffLayout], true), 'audio_channel_layout')

  const pDiffProfile = { ...p1, video: { ...p1.video, profile: 'High' } }
  assert.equal(merge.findAutoMergeMismatch([p1, pDiffProfile], true), 'profile')
})

test('merge: default mode copy keeps stream-copy behavior and supports special chars & >2 clips', async () => {
  const dir = await mkdtemp(join(tmpdir(), "omnimux video 'merge'-"))
  const calls = []
  const ctx = {
    dest: join(dir, 'out.mp4'),
    tmpDir: dir,
    materialize: async (u) => u,
    runFprobe: async () => JSON.stringify({
      streams: [{ codec_name: 'h264', width: 321, height: 241, pix_fmt: 'yuv420p' }],
    }),
    runFfmpeg: async (a) => calls.push(a),
    addFile() {},
  }
  try {
    const out = await merge.execute({ videoUrls: ["/a'1.mp4", '/b 2.mp4', '/c.mp4'] }, ctx)
    assert.equal(calls.length, 1)
    assert.equal(out.result.appliedMode, 'copy')
    assert.equal(out.result.normalized, false)
    assert.equal(out.result.clipCount, 3)

    const normArgs = merge.buildNormalizeMergeArgs(
      ["/a'1.mp4", '/b 2.mp4', '/c.mp4'],
      [
        { video: { width: 321, height: 241, fps: 30 }, audio: null, durationSeconds: 0.02 },
        { video: { width: 321, height: 241, fps: 30 }, audio: null, durationSeconds: 1.0 },
        { video: { width: 321, height: 241, fps: 30 }, audio: null, durationSeconds: 1.0 },
      ],
      { width: 322, height: 242, fps: 30, outputAudio: true, dest: join(dir, 'norm.mp4') },
    )
    const filter = normArgs[normArgs.indexOf('-filter_complex') + 1]
    assert.match(filter, /atrim=0:0\.0200/)
    assert.match(filter, /concat=n=3:v=1:a=1\[vout\]\[aout\]/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
