import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MAX_SPEECH_TEMPO,
  buildAudioMixArgs,
  computeSpeechTempo,
  execute,
  validate,
} from './audio-mix.js'

function hasFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' })
    execFileSync('ffprobe', ['-version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

test('video_audio_mix validate accepts valid inputs and rejects coercion/bounds', () => {
  assert.doesNotThrow(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav' }))
  assert.doesNotThrow(() => validate({
    videoUrl: '/v.mp4',
    audioUrl: '/a.wav',
    bgmUrl: '/b.wav',
    audioVolume: 1.2,
    bgmVolume: 0.4,
    offsetSec: 0.5,
    fitDuration: false,
    audioBitrate: '128k',
  }))

  assert.throws(() => validate({ videoUrl: '', audioUrl: '/a.wav' }), /videoUrl/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '  ' }), /audioUrl/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: '' }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', bgmVolume: true }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', bgmVolume: false }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', offsetSec: '   ' }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: ' 1.2 ' }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: [] }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: [1] }), /valid number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: Number.NaN }), /finite number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', offsetSec: Number.POSITIVE_INFINITY }), /finite number/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioVolume: 4 }), /\[0, 3\]/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', bgmVolume: -0.1 }), /\[0, 2\]/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', fitDuration: 'yes' }), /boolean/)
  assert.throws(() => validate({ videoUrl: '/v.mp4', audioUrl: '/a.wav', audioBitrate: 'abc' }), /audioBitrate/)
})

test('computeSpeechTempo only speeds up overflowing speech and clamps at MAX_SPEECH_TEMPO', () => {
  assert.equal(computeSpeechTempo(3, 5, 0, true), 1.0)
  assert.equal(computeSpeechTempo(6, 5, 0, false), 1.0)
  assert.equal(computeSpeechTempo(5.5, 5, 0, true), 1.1)
  assert.equal(computeSpeechTempo(20, 5, 0, true), MAX_SPEECH_TEMPO)
  assert.equal(computeSpeechTempo(4, 5, 1.5, true), Math.round((4 / 3.5) * 1000) / 1000)
})

test('buildAudioMixArgs emits lossless video copy, normalize=0 amix, adelay, atempo, and explicit -f mp4', () => {
  const withBgm = buildAudioMixArgs({
    videoPath: '/src.mp4',
    audioPath: '/speech.wav',
    bgmPath: '/bgm.wav',
    videoDuration: 4,
    speechTempo: 1.25,
    audioVolume: 1.1,
    bgmVolume: 0.35,
    offsetSec: 0.4,
    audioBitrate: '192k',
    dest: '/out.mp4',
  })
  const fc = withBgm[withBgm.indexOf('-filter_complex') + 1]
  assert.match(fc, /atempo=1\.25/)
  assert.match(fc, /adelay=400\|400/)
  assert.match(fc, /volume=1\.1/)
  assert.match(fc, /\[2:a:0\]volume=0\.35/)
  assert.match(fc, /amix=inputs=2:duration=first:dropout_transition=0:normalize=0\[aout\]/)
  assert.ok(withBgm.includes('-c:v') && withBgm[withBgm.indexOf('-c:v') + 1] === 'copy')
  assert.ok(withBgm.includes('-f') && withBgm[withBgm.indexOf('-f') + 1] === 'mp4')
  assert.equal(withBgm[withBgm.indexOf('-map', withBgm.indexOf('-map') + 1) + 1], '[aout]')

  const speechOnly = buildAudioMixArgs({
    videoPath: '/src.mp4',
    audioPath: '/speech.wav',
    videoDuration: 4,
    dest: '/out.mp4',
  })
  const fcOnly = speechOnly[speechOnly.indexOf('-filter_complex') + 1]
  assert.doesNotMatch(fcOnly, /amix/)
  assert.equal(speechOnly[speechOnly.indexOf('-map', speechOnly.indexOf('-map') + 1) + 1], '[speech]')
})

test('execute checks abort signal before touching dest', async () => {
  const ac = new AbortController()
  ac.abort()
  let touched = false
  await assert.rejects(
    execute(
      { videoUrl: '/v.mp4', audioUrl: '/a.wav' },
      {
        dest: '/out.mp4',
        signal: ac.signal,
        addFile: () => { touched = true },
        runFprobe: async (args) => JSON.stringify({
          streams: [{ codec_type: args.at(-1) === '/v.mp4' ? 'video' : 'audio', duration: '2' }],
          format: { duration: '2' },
        }),
        runFfmpeg: async () => { touched = true },
      },
    ),
    (err) => err?.code === 'video-canceled',
  )
  assert.equal(touched, false)
})

test('execute rejects videoUrl without video stream and bgmUrl without audio stream', async () => {
  await assert.rejects(
    execute(
      { videoUrl: '/no-video.mp4', audioUrl: '/a.wav' },
      {
        dest: '/out.mp4',
        addFile: () => {},
        runFprobe: async () => JSON.stringify({ streams: [{ codec_type: 'audio', duration: '2' }], format: { duration: '2' } }),
        runFfmpeg: async () => { throw new Error('should not invoke ffmpeg') },
      },
    ),
    /video stream/,
  )
  await assert.rejects(
    execute(
      { videoUrl: '/v.mp4', audioUrl: '/a.wav', bgmUrl: '/no-audio.mp4' },
      {
        dest: '/out.mp4',
        addFile: () => {},
        runFprobe: async (args) => {
          const target = args.at(-1)
          if (target === '/v.mp4') return JSON.stringify({ streams: [{ codec_type: 'video', duration: '2' }], format: { duration: '2' } })
          if (target === '/a.wav') return JSON.stringify({ streams: [{ codec_type: 'audio', duration: '2' }], format: { duration: '2' } })
          return JSON.stringify({ streams: [{ codec_type: 'video', duration: '2' }], format: { duration: '2' } })
        },
        runFfmpeg: async () => { throw new Error('should not invoke ffmpeg') },
      },
    ),
    /bgmUrl must contain a valid audio stream/,
  )
})

test('live FFmpeg smoke: mixes overflowing speech + BGM into h264+aac mp4 preserving duration', { skip: !hasFfmpeg() ? 'local ffmpeg/ffprobe unavailable; full mux smoke requires runtime acceptance' : false }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'audio-mix-smoke-'))
  try {
    const srcVideo = join(dir, 'src.mp4')
    const speechWav = join(dir, 'speech.wav')
    const bgmWav = join(dir, 'bgm.wav')
    const outMp4 = join(dir, 'out.mp4')

    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2:r=24', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', srcVideo], { stdio: 'ignore' })
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.6', '-ar', '24000', '-ac', '1', speechWav], { stdio: 'ignore' })
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=220:duration=2.0', '-ar', '44100', '-ac', '2', bgmWav], { stdio: 'ignore' })

    const res = await execute(
      {
        videoUrl: srcVideo,
        audioUrl: speechWav,
        bgmUrl: bgmWav,
        audioVolume: 1.0,
        bgmVolume: 0.3,
        offsetSec: 0,
        fitDuration: true,
      },
      {
        dest: outMp4,
        addFile: () => {},
        runFprobe: async (args) => execFileSync('ffprobe', args, { encoding: 'utf8' }),
        runFfmpeg: async (args) => execFileSync('ffmpeg', ['-y', ...args], { stdio: 'pipe' }),
      },
    )

    assert.equal(res.result.hasBgm, true)
    assert.ok(res.result.speechTempo > 1.2 && res.result.speechTempo <= MAX_SPEECH_TEMPO)
    assert.ok(statSync(outMp4).size > 1000)

    const probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,codec_name:format=duration', '-of', 'json', outMp4,
    ], { encoding: 'utf8' }))
    const vStream = probe.streams.find((s) => s.codec_type === 'video')
    const aStream = probe.streams.find((s) => s.codec_type === 'audio')
    assert.equal(vStream?.codec_name, 'h264')
    assert.equal(aStream?.codec_name, 'aac')
    const outDur = Number(probe.format.duration)
    assert.ok(outDur >= 1.8 && outDur <= 2.3, `unexpected output duration: ${outDur}`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
