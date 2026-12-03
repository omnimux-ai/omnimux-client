import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FFMPEG_PROTOCOL_WHITELIST, resolveFfmpegBinAsync, runControlled } from '../../motion/ffmpegPipe.js'
import { normalizeMp4Loudness, parseLoudnormJson } from '../loudness.js'

test('live FFmpeg two-pass loudnorm normalizes quiet MP4 audio to -14 LUFS', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clip-loudness-live-'))
  try {
    const inputPath = join(dir, 'quiet.mp4')
    const outputPath = join(dir, 'normalized.mp4')
    execFileSync('ffmpeg', [
      '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=24:duration=2',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2,volume=-30dB',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k',
      inputPath,
    ], { stdio: 'ignore' })

    const result = await normalizeMp4Loudness({
      inputPath,
      outputPath,
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
    })
    assert.equal(result.applied, true)
    assert.ok(result.measuredInputLufs < -22, `expected quiet input LUFS < -22, got ${result.measuredInputLufs}`)

    const bin = await resolveFfmpegBinAsync()
    const verify = await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner',
        '-nostats',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-i', outputPath,
        '-vn',
        '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11:print_format=json',
        '-f', 'null',
        '-',
      ],
      timeoutMs: 30_000,
    })
    const postStats = parseLoudnormJson(verify.stderr)
    const measuredOut = Number(postStats?.input_i)
    assert.ok(Number.isFinite(measuredOut), `expected finite output LUFS, got ${postStats?.input_i}`)
    assert.ok(
      Math.abs(measuredOut - (-14)) <= 1.5,
      `expected post-normalization loudness near -14 LUFS, got ${measuredOut}`,
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
