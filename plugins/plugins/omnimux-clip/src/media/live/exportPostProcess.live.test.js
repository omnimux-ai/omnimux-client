import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../../motion/ffmpegPipe.js'
import { probeMediaStreams } from '../contactSheet.js'
import { parseLoudnormJson } from '../loudness.js'
import { postProcessExportMp4 } from '../exportPostProcess.js'

async function extractCenterRgb(bin, videoPath, width, height, rawOutPath) {
  const cx = Math.floor(width / 2)
  const cy = Math.floor(height / 2)
  await runControlled({
    cmd: bin.ffmpeg,
    args: [
      '-hide_banner',
      '-loglevel', 'error',
      '-y',
      '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
      '-i', videoPath,
      '-vf', `format=rgb24,crop=1:1:${cx}:${cy}`,
      '-frames:v', '1',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      rawOutPath,
    ],
    timeoutMs: 15_000,
  })
  return readFileSync(rawOutPath)
}

test('live FFmpeg non-destructive multi-aspect focal reframe crops distinct focal subjects and normalizes loudness', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-reframe-live-'))
  try {
    const inputPath = join(dir, 'split-red-blue.mp4')
    const leftPortraitPath = join(dir, 'reframe-left-9x16.mp4')
    const rightPortraitPath = join(dir, 'reframe-right-9x16.mp4')
    const squareLoudPath = join(dir, 'reframe-square-loudnorm.mp4')

    // Synthesize 1280x720 video: left half pure red (#FF0000), right half pure blue (#0000FF), quiet 440Hz sine audio.
    execFileSync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'color=c=#FF0000:s=640x720:d=2:r=24',
      '-f', 'lavfi', '-i', 'color=c=#0000FF:s=640x720:d=2:r=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2,volume=-28dB',
      '-filter_complex', '[0:v][1:v]hstack=inputs=2[v]',
      '-map', '[v]',
      '-map', '2:a',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      inputPath,
    ], { stdio: 'ignore' })

    const bin = await resolveFfmpegBinAsync()
    assert.ok(bin && !bin.missing, 'FFmpeg must be available for live exportPostProcess test')

    // 1. Focal left (x=0.15) -> 9:16 (720x1280) captures RED side cleanly
    const leftResult = await postProcessExportMp4({
      inputPath,
      outputPath: leftPortraitPath,
      reframe: { aspectShape: '9:16', x: 0.15, y: 0.5 },
    })
    assert.equal(leftResult.width, 720)
    assert.equal(leftResult.height, 1280)
    const leftProbe = await probeMediaStreams({ bin, filePath: leftPortraitPath })
    assert.equal(leftProbe.width, 720)
    assert.equal(leftProbe.height, 1280)
    const leftPixel = await extractCenterRgb(bin, leftPortraitPath, 720, 1280, join(dir, 'left-pixel.rgb'))
    assert.ok(leftPixel.length >= 3)
    assert.ok(leftPixel[0] > 200 && leftPixel[1] < 50 && leftPixel[2] < 50, `Expected RED center pixel for x=0.15, got RGB(${leftPixel[0]}, ${leftPixel[1]}, ${leftPixel[2]})`)

    // 2. Focal right (x=0.85) -> 9:16 (720x1280) captures BLUE side cleanly
    const rightResult = await postProcessExportMp4({
      inputPath,
      outputPath: rightPortraitPath,
      reframe: { aspectShape: '9:16', x: 0.85, y: 0.5 },
    })
    assert.equal(rightResult.width, 720)
    assert.equal(rightResult.height, 1280)
    const rightProbe = await probeMediaStreams({ bin, filePath: rightPortraitPath })
    assert.equal(rightProbe.width, 720)
    assert.equal(rightProbe.height, 1280)
    const rightPixel = await extractCenterRgb(bin, rightPortraitPath, 720, 1280, join(dir, 'right-pixel.rgb'))
    assert.ok(rightPixel.length >= 3)
    assert.ok(rightPixel[2] > 200 && rightPixel[0] < 50 && rightPixel[1] < 50, `Expected BLUE center pixel for x=0.85, got RGB(${rightPixel[0]}, ${rightPixel[1]}, ${rightPixel[2]})`)

    // 3. Combined 1:1 reframe + two-pass -14 LUFS loudnorm
    const squareResult = await postProcessExportMp4({
      inputPath,
      outputPath: squareLoudPath,
      reframe: { aspectShape: '1:1', x: 0.5, y: 0.5 },
      loudness: { targetLufs: -14, truePeakLimitDbtp: -1.5 },
    })
    assert.equal(squareResult.width, 720)
    assert.equal(squareResult.height, 720)
    assert.equal(squareResult.loudness?.applied, true)
    const squareProbe = await probeMediaStreams({ bin, filePath: squareLoudPath })
    assert.equal(squareProbe.width, 720)
    assert.equal(squareProbe.height, 720)

    const verify = await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner',
        '-nostats',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-i', squareLoudPath,
        '-vn',
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
        '-f', 'null',
        '-',
      ],
      timeoutMs: 30_000,
    })
    const postStats = parseLoudnormJson(verify.stderr)
    const measuredOut = Number(postStats?.input_i)
    assert.ok(Number.isFinite(measuredOut), `Expected finite output LUFS, got ${postStats?.input_i}`)
    assert.ok(
      Math.abs(measuredOut - (-14)) <= 1.5,
      `Expected post-normalization loudness near -14 LUFS, got ${measuredOut}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
