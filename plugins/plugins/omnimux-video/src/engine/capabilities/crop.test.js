import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCropArgs, computeCropRect, execute, probeDisplayDimensions, validate } from './crop.js'

test('video_crop validate enforces bounds, normalized range, and keepAudio boolean', () => {
  assert.doesNotThrow(() => validate({ videoUrl: '/tmp/a.mp4', x: 0.1, y: 0.1, width: 0.5, height: 0.5, normalized: true }))
  assert.doesNotThrow(() => validate({ videoUrl: '/tmp/a.mp4', x: 10, y: 20, width: 100, height: 80, keepAudio: false }))

  for (const bad of [
    null,
    { x: 0, y: 0, width: 100, height: 100 },
    { videoUrl: '/tmp/a.mp4', x: -0.1, y: 0, width: 0.5, height: 0.5, normalized: true },
    { videoUrl: '/tmp/a.mp4', x: 0.8, y: 0, width: 0.5, height: 0.5, normalized: true },
    { videoUrl: '/tmp/a.mp4', x: 0, y: 0, width: 0.001, height: 0.5, normalized: true },
    { videoUrl: '/tmp/a.mp4', x: 0, y: 0, width: 1, height: 100, normalized: false },
    { videoUrl: '/tmp/a.mp4', x: 0, y: 0, width: 100, height: 100, normalized: 'yes' },
    { videoUrl: '/tmp/a.mp4', x: 0, y: 0, width: 100, height: 100, keepAudio: 'yes' },
  ]) {
    assert.throws(() => validate(bad))
  }
})

test('computeCropRect aligns coordinates and dimensions to even yuv420p pixels', () => {
  const norm = computeCropRect({
    srcW: 1920,
    srcH: 1080,
    x: 0.1,
    y: 0.1,
    width: 0.8,
    height: 0.8,
    normalized: true,
  })
  assert.deepEqual(norm, { x: 192, y: 108, width: 1536, height: 864 })

  const odd = computeCropRect({
    srcW: 320,
    srcH: 240,
    x: 13,
    y: 11,
    width: 151,
    height: 151,
    normalized: false,
  })
  assert.equal(odd.x % 2, 0)
  assert.equal(odd.y % 2, 0)
  assert.equal(odd.width % 2, 0)
  assert.equal(odd.height % 2, 0)
  assert.ok(odd.x + odd.width <= 320)
  assert.ok(odd.y + odd.height <= 240)

  const clamped = computeCropRect({
    srcW: 320,
    srcH: 240,
    x: 300,
    y: 220,
    width: 80,
    height: 80,
    normalized: false,
  })
  assert.deepEqual(clamped, { x: 300, y: 220, width: 20, height: 20 })

  assert.throws(() => computeCropRect({
    srcW: 320,
    srcH: 240,
    x: 320,
    y: 0,
    width: 20,
    height: 20,
    normalized: false,
  }))
})

test('probeDisplayDimensions swaps width and height on ±90° / ±270° rotation metadata', async () => {
  const fromSideData = await probeDisplayDimensions('/in.mp4', {
    runFprobe: async () => JSON.stringify({
      streams: [{ codec_type: 'video', width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }],
    }),
  })
  assert.deepEqual(fromSideData, { width: 1080, height: 1920 })

  const fromTag = await probeDisplayDimensions('/in.mp4', {
    runFprobe: async () => JSON.stringify({
      streams: [{ codec_type: 'video', width: 1280, height: 720, tags: { rotate: '270' } }],
    }),
  })
  assert.deepEqual(fromTag, { width: 720, height: 1280 })

  const unrotated = await probeDisplayDimensions('/in.mp4', {
    runFprobe: async () => JSON.stringify({
      streams: [{ codec_type: 'video', width: 1280, height: 720, tags: { rotate: '180' } }],
    }),
  })
  assert.deepEqual(unrotated, { width: 1280, height: 720 })
})

test('buildCropArgs configures yuv420p crop filter and audio retention mode', () => {
  const keep = buildCropArgs({ videoUrl: '/in.mp4', keepAudio: true }, { x: 16, y: 24, width: 200, height: 120 }, '/out.mp4')
  assert.ok(keep.includes('crop=200:120:16:24'))
  assert.ok(keep.includes('yuv420p'))
  assert.ok(keep.includes('-c:a') && keep.includes('aac'))
  assert.equal(keep.includes('-an'), false)

  const muted = buildCropArgs({ videoUrl: '/in.mp4', keepAudio: false }, { x: 0, y: 0, width: 100, height: 100 }, '/out.mp4')
  assert.ok(muted.includes('-an'))
  assert.equal(muted.includes('aac'), false)
})

test('video_crop execute probes display dimensions, aligns even crop rect, and invokes ffmpeg', async () => {
  const added = []
  const ffmpegCalls = []
  const res = await execute(
    { videoUrl: '/in.mp4', x: 0.25, y: 0.25, width: 0.5, height: 0.5, normalized: true, keepAudio: false },
    {
      dest: '/out.mp4',
      addFile: (p) => added.push(p),
      runFprobe: async () => JSON.stringify({
        streams: [{ codec_type: 'video', width: 240, height: 320, side_data_list: [{ rotation: -90 }] }],
      }),
      runFfmpeg: async (args) => { ffmpegCalls.push(args) },
    },
  )
  assert.deepEqual(added, ['/out.mp4'])
  assert.equal(ffmpegCalls.length, 1)
  assert.ok(ffmpegCalls[0].includes('crop=160:120:80:60'))
  assert.ok(ffmpegCalls[0].includes('-an'))
  assert.equal(res.files[0].meta.width, 160)
  assert.equal(res.files[0].meta.height, 120)
  assert.equal(res.files[0].meta.sourceWidth, 320)
  assert.equal(res.files[0].meta.sourceHeight, 240)
})
