import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import {
  FFMPEG_PROTOCOL_WHITELIST,
  getFfmpegPoolStats,
  resolveFfmpegBinAsync,
  runControlled,
} from '../../motion/ffmpegPipe.js'
import { ensureClipDirs, resolveClipPaths } from '../../paths.js'
import { generateMediaContactSheet, probeMediaStreams } from '../contactSheet.js'
import { postProcessExportMp4 } from '../exportPostProcess.js'
import { measureMp4Loudness, normalizeMp4Loudness } from '../loudness.js'

function parseJpegDims(buf) {
  let offset = 2
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue }
    const marker = buf[offset + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const len = buf.readUInt16BE(offset + 2)
    if (len < 2 || offset + 2 + len > buf.length) break
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) }
    }
    offset += 2 + len
  }
  return null
}

describe('P3-C real FFmpeg numerical media regressions', () => {
  it('verifies 9:16 reframe dimensions, -14 LUFS loudness convergence, valid JPEG sheets, and pool drain', async (t) => {
    const bin = await resolveFfmpegBinAsync()
    if (bin.missing) {
      assert.fail('[environment-unavailable] FFmpeg and ffprobe binaries are required for test:media:live')
    }

    const work = mkdtempSync(join(tmpdir(), 'clip-p3c-live-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: join(work, 'home'), env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    mkdirSync(work, { recursive: true })

    const rawPath = join(work, 'synthetic-4s.mp4')
    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24:duration=4',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4,volume=-24dB',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest',
        rawPath,
      ],
      timeoutMs: 30_000,
    })

    // 1. Focal 9:16 reframe + -14 LUFS normalization + post-trim check
    const reframedPath = join(work, 'reframed-9x16-loudnorm.mp4')
    const trimmedReframePath = join(work, 'reframed-trimmed-2s.mp4')
    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-protocol_whitelist', FFMPEG_PROTOCOL_WHITELIST,
        '-ss', '0.5',
        '-t', '2.0',
        '-i', rawPath,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '128k',
        trimmedReframePath,
      ],
      timeoutMs: 30_000,
    })

    const postOut = await postProcessExportMp4({
      inputPath: trimmedReframePath,
      outputPath: reframedPath,
      reframe: { aspectShape: '9:16', x: 0.7, y: 0.5 },
      loudness: { targetLufs: -14, truePeakLimitDbtp: -1.5 },
      bin,
    })
    assert.equal(postOut.width, 720)
    assert.equal(postOut.height, 1280)
    assert.equal(postOut.width % 2, 0)
    assert.equal(postOut.height % 2, 0)
    assert.equal(postOut.loudness?.applied, true)

    const outProbe = await probeMediaStreams({ bin, filePath: reframedPath })
    assert.equal(outProbe.width, 720)
    assert.equal(outProbe.height, 1280)
    assert.ok(outProbe.durationSec >= 1.85 && outProbe.durationSec <= 2.25, `Duration ${outProbe.durationSec} out of tolerance`)

    const measuredOut = await measureMp4Loudness({
      inputPath: reframedPath,
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      bin,
    })
    assert.ok(
      measuredOut.stats.inputI >= -15.5 && measuredOut.stats.inputI <= -12.5,
      `Expected normalized integrated LUFS in [-15.5, -12.5], got ${measuredOut.stats.inputI}`,
    )
    assert.ok(
      measuredOut.stats.inputTp <= -0.5,
      `Expected true peak <= -0.5 dBTP, got ${measuredOut.stats.inputTp}`,
    )

    // 2. Direct loudness-only convergence check on raw 4s clip
    const loudOnlyPath = join(work, 'loudonly.mp4')
    const loudRes = await normalizeMp4Loudness({
      inputPath: rawPath,
      outputPath: loudOnlyPath,
      targetLufs: -14,
      truePeakLimitDbtp: -1.5,
      bin,
    })
    assert.equal(loudRes.applied, true)
    const measuredDirect = await measureMp4Loudness({ inputPath: loudOnlyPath, targetLufs: -14, bin })
    assert.ok(
      measuredDirect.stats.inputI >= -15.5 && measuredDirect.stats.inputI <= -12.5,
      `Expected direct normalized LUFS in [-15.5, -12.5], got ${measuredDirect.stats.inputI}`,
    )

    // 3. 4-parallel burst through defaultFfmpegPool contact sheets + pool drain check
    const rawBytes = readFileSync(rawPath)
    const sha256 = createHash('sha256').update(rawBytes).digest('hex')
    const sheets = await Promise.all(
      [0, 1, 2, 3].map((idx) => generateMediaContactSheet({
        paths,
        filePath: rawPath,
        sha256: `${sha256}-${idx}`,
        mimeType: 'video/mp4',
        displayName: `burst-${idx}.mp4`,
        count: 6,
        columns: 3,
        tileWidth: 160,
        timestamps: true,
        bin,
      })),
    )

    for (const sheet of sheets) {
      const sheetStat = statSync(sheet.contactSheet.path)
      assert.ok(sheetStat.size > 1024)
      const dims = parseJpegDims(readFileSync(sheet.contactSheet.path))
      assert.ok(dims && dims.width >= 480 && dims.height >= 160)
    }

    const poolStats = getFfmpegPoolStats()
    assert.equal(poolStats.media.active, 0)
    assert.equal(poolStats.media.queued, 0)
    assert.equal(poolStats.probe.active, 0)
    assert.equal(poolStats.probe.queued, 0)
  })
})
