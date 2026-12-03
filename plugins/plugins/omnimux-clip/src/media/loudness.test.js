import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeMp4Loudness, parseLoudnormJson, validateLoudnessOptions } from './loudness.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'

test('validateLoudnessOptions validates LUFS and true-peak bounds and rejects orphan truePeakLimitDbtp', () => {
  assert.equal(validateLoudnessOptions({}), undefined)
  assert.deepEqual(validateLoudnessOptions({ loudnessTargetLufs: -14 }), {
    targetLufs: -14,
    truePeakLimitDbtp: -1.5,
  })
  assert.deepEqual(validateLoudnessOptions({ loudnessTargetLufs: -16, truePeakLimitDbtp: -2 }), {
    targetLufs: -16,
    truePeakLimitDbtp: -2,
  })

  assert.throws(() => validateLoudnessOptions({ truePeakLimitDbtp: -1 }), { code: 'invalid-json' })
  assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -40 }), { code: 'invalid-json' })
  assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -4 }), { code: 'invalid-json' })
  assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -14, truePeakLimitDbtp: 0.5 }), { code: 'invalid-json' })
  assert.throws(() => validateLoudnessOptions({ loudnessTargetLufs: -14, truePeakLimitDbtp: -10 }), { code: 'invalid-json' })
})

test('parseLoudnormJson extracts the final measurement block ignoring malformed preceding braces', () => {
  const stderr = [
    '[AVFilterGraph @ 0x1] something {not json}',
    '[Parsed_loudnorm_0 @ 0x2]',
    '{"input_i": "-21.40", "input_tp": "-3.20", "input_lra": "3.10", "input_thresh": "-31.60", "target_offset": "0.10"}',
  ].join('\n')
  const parsed = parseLoudnormJson(stderr)
  assert.equal(parsed?.input_i, '-21.40')
  assert.equal(parsed?.target_offset, '0.10')
})

test('normalizeMp4Loudness executes two-pass loudnorm with protocol whitelist and returns measured stats', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-loudness-test-'))
  try {
    const inputPath = join(dir, 'in.mp4')
    const outputPath = join(dir, 'out.mp4')
    writeFileSync(inputPath, Buffer.from('00000018ftypisom00000200isomiso2', 'latin1'))

    const fake = createFakeMediaFfmpeg({
      loudnessStats: {
        input_i: '-22.50',
        input_tp: '-4.20',
        input_lra: '5.10',
        input_thresh: '-32.80',
        target_offset: '-0.35',
      },
    })
    const result = await normalizeMp4Loudness({
      inputPath,
      outputPath,
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      bin: fake.bin,
      runChild: fake.runChild,
    })

    assert.deepEqual(result, {
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      measuredInputLufs: -22.5,
      measuredInputTruePeakDbtp: -4.2,
      applied: true,
    })
    assert.ok(readFileSync(outputPath).length > readFileSync(inputPath).length)

    assert.equal(fake.calls.length, 3)
    const pass2AfIdx = fake.calls[2].args.indexOf('-af')
    const pass2Af = fake.calls[2].args[pass2AfIdx + 1]
    assert.match(pass2Af, /measured_I=-22\.5:/)
    assert.match(pass2Af, /linear=true/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('normalizeMp4Loudness reports missing FFmpeg, missing audio stream, silent audio, and failed passes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-loudness-err-'))
  try {
    const inputPath = join(dir, 'in.mp4')
    const outputPath = join(dir, 'out.mp4')
    writeFileSync(inputPath, Buffer.from('00000018ftypisom', 'latin1'))

    await assert.rejects(
      () => normalizeMp4Loudness({
        inputPath,
        outputPath,
        targetLufs: -14,
        bin: { ffmpeg: '', ffprobe: '', missing: true },
        runChild: createFakeMediaFfmpeg().runChild,
      }),
      { code: 'export-ffmpeg-missing' },
    )

    const videoOnly = createFakeMediaFfmpeg({
      probes: {
        [inputPath]: {
          streams: [{ codec_type: 'video', codec_name: 'h264', width: 640, height: 360 }],
          format: { duration: '2.000' },
        },
      },
    })
    await assert.rejects(
      () => normalizeMp4Loudness({
        inputPath,
        outputPath,
        targetLufs: -14,
        bin: videoOnly.bin,
        runChild: videoOnly.runChild,
      }),
      { code: 'export-loudness-no-audio' },
    )

    const silent = createFakeMediaFfmpeg({ loudnessStats: { input_i: '-inf' } })
    await assert.rejects(
      () => normalizeMp4Loudness({
        inputPath,
        outputPath,
        targetLufs: -14,
        bin: silent.bin,
        runChild: silent.runChild,
      }),
      { code: 'export-loudness-silent' },
    )

    const failPass1 = createFakeMediaFfmpeg({ loudnessFailPass1: true })
    await assert.rejects(
      () => normalizeMp4Loudness({
        inputPath,
        outputPath,
        targetLufs: -14,
        bin: failPass1.bin,
        runChild: failPass1.runChild,
      }),
      { code: 'export-loudness-failed' },
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
