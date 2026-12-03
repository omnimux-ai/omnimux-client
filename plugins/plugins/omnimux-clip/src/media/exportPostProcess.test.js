import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ASPECT_SHAPES,
  computeReframeGeometry,
  postProcessExportMp4,
  validateExportRangeOptions,
  validateExportRangeRequest,
  validateExportReframeOptions,
} from './exportPostProcess.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'

test('validateExportReframeOptions validates aspect shapes, focal coordinates, and defaults', () => {
  assert.deepEqual(ASPECT_SHAPES, ['original', '9:16', '1:1', '4:5'])
  assert.equal(validateExportReframeOptions({}), undefined)
  assert.equal(validateExportReframeOptions({ aspectShape: 'original' }), undefined)
  assert.deepEqual(validateExportReframeOptions({ aspectShape: '9:16' }), {
    aspectShape: '9:16',
    x: 0.5,
    y: 0.5,
  })
  assert.deepEqual(validateExportReframeOptions({ aspectShape: '4:5', reframe: { x: 0.25, y: 0.8 } }), {
    aspectShape: '4:5',
    x: 0.25,
    y: 0.8,
  })

  assert.throws(() => validateExportReframeOptions({ aspectShape: '16:10' }), { code: 'invalid-json' })
  assert.throws(() => validateExportReframeOptions({ reframe: { x: 0.5, y: 0.5 } }), { code: 'invalid-json' })
  assert.throws(() => validateExportReframeOptions({ aspectShape: 'original', reframe: { x: 0.5 } }), { code: 'invalid-json' })
  assert.throws(() => validateExportReframeOptions({ aspectShape: '9:16', reframe: { x: 1.2 } }), { code: 'invalid-json' })
  assert.throws(() => validateExportReframeOptions({ aspectShape: '9:16', reframe: { y: -0.1 } }), { code: 'invalid-json' })
  assert.throws(() => validateExportReframeOptions({ aspectShape: '9:16', reframe: { x: 0.5, z: 1 } }), { code: 'invalid-json' })
})

test('validateExportRangeRequest and validateExportRangeOptions resolve explicit and In/Out intervals safely', () => {
  assert.equal(validateExportRangeRequest({}), undefined)
  assert.equal(validateExportRangeOptions({}), undefined)

  assert.deepEqual(validateExportRangeRequest({ rangeOnly: true }), { mode: 'in_out' })
  assert.deepEqual(validateExportRangeRequest({ fromSec: 1.5, toSec: 4.5 }), {
    mode: 'explicit',
    startTime: 1.5,
    endTime: 4.5,
  })

  assert.deepEqual(
    validateExportRangeOptions({ rangeOnly: true, timelineInOut: { inSec: 2, outSec: 6.5 }, durationSec: 10 }),
    { startTime: 2, endTime: 6.5 },
  )
  assert.deepEqual(
    validateExportRangeOptions({ fromSec: 3, durationSec: 8 }),
    { startTime: 3, endTime: 8 },
  )

  assert.throws(
    () => validateExportRangeOptions({ rangeOnly: true, durationSec: 10 }),
    { code: 'export-range-missing' },
  )
  assert.throws(
    () => validateExportRangeOptions({ rangeOnly: false, fromSec: 1, toSec: 3, durationSec: 10 }),
    { code: 'invalid-json' },
  )
  assert.throws(
    () => validateExportRangeOptions({ fromSec: 5, toSec: 4, durationSec: 10 }),
    { code: 'invalid-json' },
  )
  assert.throws(
    () => validateExportRangeOptions({ fromSec: 1, toSec: 12, durationSec: 10 }),
    { code: 'invalid-json' },
  )
})

test('computeReframeGeometry computes bounded even crops and outputs across aspect ratios and focal extremes', () => {
  // 1280x720 landscape -> 9:16 portrait
  const left916 = computeReframeGeometry(1280, 720, '9:16', { x: 0.15, y: 0.5 })
  assert.deepEqual(left916, {
    cropW: 404,
    cropH: 720,
    cropX: 0,
    cropY: 0,
    outputWidth: 720,
    outputHeight: 1280,
  })

  const right916 = computeReframeGeometry(1280, 720, '9:16', { x: 0.85, y: 0.5 })
  assert.deepEqual(right916, {
    cropW: 404,
    cropH: 720,
    cropX: 876,
    cropY: 0,
    outputWidth: 720,
    outputHeight: 1280,
  })

  // 1920x1080 -> 1:1 and 4:5
  const sq = computeReframeGeometry(1920, 1080, '1:1', { x: 0, y: 1 })
  assert.equal(sq.cropW, 1080)
  assert.equal(sq.cropH, 1080)
  assert.equal(sq.cropX, 0)
  assert.equal(sq.cropY, 0)
  assert.equal(sq.outputWidth, 1080)
  assert.equal(sq.outputHeight, 1080)

  const portrait45 = computeReframeGeometry(1920, 1080, '4:5', { x: 1, y: 0.5 })
  assert.equal(portrait45.cropH, 1080)
  assert.equal(portrait45.cropW, 864)
  assert.equal(portrait45.cropX + portrait45.cropW, 1920)
  assert.equal(portrait45.outputWidth, 1080)
  assert.equal(portrait45.outputHeight, 1350)

  // Portrait source 1080x1920 -> 1:1 clamps vertical crop within [0, 1920]
  const fromPortrait = computeReframeGeometry(1080, 1920, '1:1', { x: 0.5, y: 0.9 })
  assert.equal(fromPortrait.cropW, 1080)
  assert.equal(fromPortrait.cropH, 1080)
  assert.equal(fromPortrait.cropX, 0)
  assert.ok(fromPortrait.cropY >= 0 && fromPortrait.cropY + fromPortrait.cropH <= 1920)
  assert.equal(fromPortrait.cropY % 2, 0)
  assert.equal(fromPortrait.outputWidth, 1080)
  assert.equal(fromPortrait.outputHeight, 1080)
})

test('postProcessExportMp4 builds crop/scale and optional combined two-pass loudnorm invocations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-post-process-'))
  try {
    const inputPath = join(dir, 'source.mp4')
    const outReframeOnly = join(dir, 'reframe-only.mp4')
    const outCombined = join(dir, 'reframe-loud.mp4')
    const inputBytes = Buffer.from('00000018ftypisom00000200isomiso2', 'latin1')
    writeFileSync(inputPath, inputBytes)

    // Reframe-only passes stream-copied audio & crop/scale filter
    const fake1 = createFakeMediaFfmpeg({
      probes: {
        [inputPath]: {
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '30/1' },
            { codec_type: 'audio', codec_name: 'aac' },
          ],
          format: { duration: '4.000' },
        },
      },
    })
    const res1 = await postProcessExportMp4({
      inputPath,
      outputPath: outReframeOnly,
      reframe: { aspectShape: '9:16', x: 0.85, y: 0.5 },
      bin: fake1.bin,
      runChild: fake1.runChild,
    })
    assert.equal(res1.width, 720)
    assert.equal(res1.height, 1280)
    assert.deepEqual(res1.reframe, {
      aspectShape: '9:16',
      x: 0.85,
      y: 0.5,
      cropW: 404,
      cropH: 720,
      cropX: 876,
      cropY: 0,
      outputWidth: 720,
      outputHeight: 1280,
    })
    assert.deepEqual(readFileSync(outReframeOnly), inputBytes)
    assert.equal(fake1.calls.length, 2)
    const vfArgs = fake1.calls[1].args
    assert.equal(vfArgs[vfArgs.indexOf('-protocol_whitelist') + 1], 'file,pipe')
    assert.equal(vfArgs[vfArgs.indexOf('-vf') + 1], 'crop=404:720:876:0,scale=720:1280:flags=lanczos,setsar=1')
    assert.equal(vfArgs[vfArgs.indexOf('-c:a') + 1], 'copy')

    // Combined reframe + loudness runs pass-1 measurement then single combined crop+scale+loudnorm encode
    const fake2 = createFakeMediaFfmpeg({
      probes: {
        [inputPath]: {
          streams: [
            { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '30/1' },
            { codec_type: 'audio', codec_name: 'aac' },
          ],
          format: { duration: '4.000' },
        },
      },
      loudnessStats: {
        input_i: '-20.20',
        input_tp: '-2.50',
        input_lra: '4.10',
        input_thresh: '-30.40',
        target_offset: '0.15',
      },
    })
    const res2 = await postProcessExportMp4({
      inputPath,
      outputPath: outCombined,
      reframe: { aspectShape: '1:1', x: 0.5, y: 0.5 },
      loudness: { targetLufs: -14, truePeakLimitDbtp: -1.5 },
      bin: fake2.bin,
      runChild: fake2.runChild,
    })
    assert.equal(res2.width, 1080)
    assert.equal(res2.height, 1080)
    assert.deepEqual(res2.loudness, {
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      measuredInputLufs: -20.2,
      measuredInputTruePeakDbtp: -2.5,
      applied: true,
    })
    const finalCallArgs = fake2.calls.at(-1).args
    assert.ok(finalCallArgs.includes('-vf'))
    assert.match(finalCallArgs[finalCallArgs.indexOf('-vf') + 1], /^crop=1080:1080:420:0,scale=1080:1080/)
    assert.match(finalCallArgs[finalCallArgs.indexOf('-af') + 1], /linear=true/)

    // Missing FFmpeg fails fast cleanly
    await assert.rejects(
      () => postProcessExportMp4({
        inputPath,
        outputPath: outReframeOnly,
        reframe: { aspectShape: '9:16', x: 0.5, y: 0.5 },
        bin: { ffmpeg: '', ffprobe: '', missing: true },
        runChild: fake1.runChild,
      }),
      { code: 'export-ffmpeg-missing' },
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
