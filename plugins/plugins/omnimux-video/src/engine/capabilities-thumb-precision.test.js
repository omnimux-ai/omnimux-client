import { test } from 'node:test'
import assert from 'node:assert/strict'
import { VideoError } from '../errors.js'
import * as thumb from './capabilities/thumb.js'

test('thumb: validate rejects unknown mode and negative timeSeconds', () => {
  assert.throws(() => thumb.validate({ videoUrl: '/a.mp4', mode: 'middle' }), (e) => e.code === 'video-invalid-input')
  assert.throws(() => thumb.validate({ videoUrl: '/a.mp4', mode: 'time', timeSeconds: -0.5 }), (e) => e.code === 'video-invalid-input')
  assert.throws(() => thumb.validate({ videoUrl: '/a.mp4', mode: 'time', timeSeconds: Number.NaN }), (e) => e.code === 'video-invalid-input')
  thumb.validate({ videoUrl: '/a.mp4', mode: 'first' })
  thumb.validate({ videoUrl: '/a.mp4', mode: 'last' })
  thumb.validate({ videoUrl: '/a.mp4', mode: 'time', timeSeconds: 0 })
})

test('thumb: originalResolution omits scale filter for first/last/time builders', () => {
  const first = thumb.buildFirstFrameArgs({ videoUrl: '/a.mp4', originalResolution: true }, '/o.png')
  assert.equal(first.includes('-vf'), false)
  assert.deepEqual(first.slice(0, 6), ['-i', '/a.mp4', '-map', '0:v:0', '-frames:v', '1'])

  const last = thumb.buildLastFrameArgs({ videoUrl: '/a.mp4', originalResolution: true }, '/o.png', 4.5)
  assert.equal(last.includes('-vf'), false)
  assert.deepEqual(last.slice(0, 8), ['-ss', '4.5', '-i', '/a.mp4', '-map', '0:v:0', '-vsync', '0'])
  assert.ok(last.includes('-update') && last[last.indexOf('-update') + 1] === '1')

  const exactShort = thumb.buildExactTimeFrameArgs({ videoUrl: '/a.mp4', timeSeconds: 1.5, originalResolution: true }, '/o.png')
  assert.deepEqual(exactShort, ['-i', '/a.mp4', '-ss', '1.5', '-map', '0:v:0', '-frames:v', '1', '/o.png'])

  const exactLong = thumb.buildExactTimeFrameArgs({ videoUrl: '/a.mp4', timeSeconds: 5.5, originalResolution: true }, '/o.png')
  assert.deepEqual(exactLong, ['-ss', '3.5', '-i', '/a.mp4', '-ss', '2', '-map', '0:v:0', '-frames:v', '1', '/o.png'])
})

test('thumb: precision modes handle first, short/long last fallback, EOF, and exactTime miss', async () => {
  // first frame
  const firstCalls = []
  const firstOut = await thumb.execute(
    { videoUrl: '/a.mp4', mode: 'first', originalResolution: true },
    {
      dest: '/first.png',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ duration: '10', width: 640, height: 360 }] }),
      runFfmpeg: async (args) => { firstCalls.push(args) },
    },
  )
  assert.equal(firstCalls.length, 1)
  assert.equal(firstCalls[0].includes('-ss'), false)
  assert.equal(firstOut.files[0].meta.mode, 'first')
  assert.equal(firstOut.files[0].meta.width, 640)
  assert.equal(firstOut.files[0].meta.height, 360)

  // last frame on long video: tail window misses -> retries from 0
  const lastCalls = []
  const lastOut = await thumb.execute(
    { videoUrl: '/long.mp4', mode: 'last', originalResolution: true },
    {
      dest: '/last.png',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ duration: '10', width: 640, height: 360 }] }),
      runFfmpeg: async (args) => { lastCalls.push(args) },
      fileExists: () => lastCalls.length >= 2,
    },
  )
  assert.equal(lastCalls.length, 2)
  assert.deepEqual(lastCalls[0].slice(0, 2), ['-ss', '8'])
  assert.equal(lastCalls[1].includes('-ss'), false)
  assert.equal(lastOut.files[0].meta.mode, 'last')

  // last frame on short video skips tail seek
  const shortCalls = []
  await thumb.execute(
    { videoUrl: '/short.mp4', mode: 'last', originalResolution: true },
    {
      dest: '/short.png',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ duration: '1.8', width: 320, height: 180 }] }),
      runFfmpeg: async (args) => { shortCalls.push(args) },
    },
  )
  assert.equal(shortCalls.length, 1)
  assert.equal(shortCalls[0].includes('-ss'), false)

  // time near EOF (prefers stream duration over longer format duration) routes to last
  const eofCalls = []
  const eofOut = await thumb.execute(
    { videoUrl: '/eof.mp4', mode: 'time', timeSeconds: 2.98, exactTime: true, originalResolution: true },
    {
      dest: '/eof.png',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ duration: '3.0', width: 640, height: 360 }], format: { duration: '6.0' } }),
      runFfmpeg: async (args) => { eofCalls.push(args) },
    },
  )
  assert.equal(eofCalls.length, 1)
  assert.equal(eofCalls[0].includes('-update'), true)
  assert.equal(eofOut.files[0].meta.mode, 'last')

  // exactTime miss falls back to last frame instead of legacy RETRY_TIMES [1, 0.5, ...]
  const missCalls = []
  const missOut = await thumb.execute(
    { videoUrl: '/miss.mp4', mode: 'time', timeSeconds: 1.5, exactTime: true, originalResolution: true },
    {
      dest: '/miss.png',
      addFile() {},
      runFprobe: async () => JSON.stringify({ streams: [{ duration: '5.0', width: 640, height: 360 }] }),
      runFfmpeg: async (args) => {
        missCalls.push(args)
        if (missCalls.length === 1) throw new VideoError('video-ffmpeg-failed', 'past pts')
      },
    },
  )
  assert.equal(missCalls.length, 2)
  assert.equal(missCalls[1].includes('-update'), true)
  assert.equal(missOut.files[0].meta.mode, 'last')
})
