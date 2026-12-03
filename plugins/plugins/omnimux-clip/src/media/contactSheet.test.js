import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { resolveFfmpegBinAsync, runControlled } from '../motion/ffmpegPipe.js'
import { generateMediaContactSheet } from './contactSheet.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from './resolveToolMedia.js'

const DIGEST_X = 'e'.repeat(64)

function parseJpegDims(buf) {
  let offset = 2
  while (offset + 4 < buf.length) {
    if (buf[offset] !== 0xff) { offset += 1; continue }
    const marker = buf[offset + 1]
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue }
    const len = buf.readUInt16BE(offset + 2)
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
      || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) }
    }
    offset += 2 + len
  }
  return null
}

describe('generateMediaContactSheet & authorized media resolver (real FFmpeg)', () => {
  it('generates a multi-column timestamped JPEG contact sheet from a video, scales images, and rejects audio-only files', async (t) => {
    const bin = await resolveFfmpegBinAsync()
    assert.equal(bin.missing, false, 'Real FFmpeg must be installed on this host to run contact sheet verification')

    const work = mkdtempSync(join(tmpdir(), 'clip-contact-sheet-'))
    const home = join(work, 'home')
    const cwd = join(work, 'workspace')
    const outside = join(work, 'outside.mp4')
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))

    mkdirSync(cwd, { recursive: true })
    const videoFile = join(cwd, 'sample.mp4')
    const imageFile = join(cwd, 'poster.png')
    const audioFile = join(cwd, 'voice.wav')

    await runControlled({
      cmd: bin.ffmpeg,
      args: [
        '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=3',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
        videoFile,
      ],
      timeoutMs: 25_000,
    })
    await runControlled({
      cmd: bin.ffmpeg,
      args: ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x2266cc:s=800x450:d=0.1', '-frames:v', '1', imageFile],
      timeoutMs: 15_000,
    })
    await runControlled({
      cmd: bin.ffmpeg,
      args: ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=880:duration=1', audioFile],
      timeoutMs: 15_000,
    })
    writeFileSync(outside, readFileSync(videoFile))

    // Reject path escaping workspace cwd.
    await assert.rejects(
      () => resolveAuthorizedMediaFile({ path: '../outside.mp4' }, { paths, cwd }),
      (error) => error instanceof ClipDomainError && error.code === 'path-denied',
    )

    // Resolve legal workspace video + digest.
    const resolved = await resolveAuthorizedMediaFile({ path: 'sample.mp4' }, { paths, cwd })
    try {
      const digestOnly = await resolveAuthorizedMediaDigest({ path: 'sample.mp4' }, { cwd })
      assert.equal(digestOnly.sha256, resolved.sha256)
      assert.match(resolved.sha256, /^[0-9a-f]{64}$/)

      const sheet = await generateMediaContactSheet({
        paths,
        filePath: resolved.filePath,
        sha256: resolved.sha256,
        mimeType: resolved.mimeType,
        displayName: resolved.displayName,
        count: 6,
        columns: 3,
        tileWidth: 240,
        timestamps: true,
        bin,
      })
      assert.equal(sheet.mediaKind, 'video')
      assert.equal(sheet.hasAudio, true)
      assert.equal(sheet.width, 640)
      assert.equal(sheet.height, 360)
      assert.equal(sheet.contactSheet.columns, 3)
      assert.equal(sheet.contactSheet.rows, 2)
      assert.equal(sheet.contactSheet.frameCount, 6)
      assert.equal(sheet.frames.length, 6)
      assert.equal(typeof sheet.contactSheet.timestampsRendered, 'boolean')

      const jpg = readFileSync(sheet.contactSheet.path)
      assert.equal(jpg[0], 0xff)
      assert.equal(jpg[1], 0xd8)
      const dims = parseJpegDims(jpg)
      assert.ok(dims && dims.width > 700 && dims.height > 250, `Expected tiled grid dimensions, got ${JSON.stringify(dims)}`)
    } finally {
      await resolved.cleanup()
    }

    // Still image asset path.
    const resolvedImg = await resolveAuthorizedMediaFile({ path: 'poster.png' }, { paths, cwd })
    try {
      const imgSheet = await generateMediaContactSheet({
        paths,
        filePath: resolvedImg.filePath,
        sha256: resolvedImg.sha256,
        mimeType: resolvedImg.mimeType,
        displayName: resolvedImg.displayName,
        tileWidth: 320,
        bin,
      })
      assert.equal(imgSheet.mediaKind, 'image')
      assert.equal(imgSheet.contactSheet.columns, 1)
      assert.equal(imgSheet.contactSheet.rows, 1)
      assert.equal(imgSheet.contactSheet.width, 320)
    } finally {
      await resolvedImg.cleanup()
    }

    // Audio-only file rejected cleanly.
    const resolvedAudio = await resolveAuthorizedMediaFile({ path: 'voice.wav' }, { paths, cwd })
    try {
      await assert.rejects(
        () => generateMediaContactSheet({
          paths,
          filePath: resolvedAudio.filePath,
          sha256: resolvedAudio.sha256,
          mimeType: resolvedAudio.mimeType,
          displayName: resolvedAudio.displayName,
          bin,
        }),
        (error) => error instanceof ClipDomainError && error.code === 'unsupported-media',
      )
    } finally {
      await resolvedAudio.cleanup()
    }
  })

  it('fails closed with ffmpeg-missing when no ffmpeg binary can be resolved', async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'clip-no-ffmpeg-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: work, env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    const dummy = join(work, 'dummy.mp4')
    writeFileSync(dummy, Buffer.from([0, 1, 2, 3]))
    await assert.rejects(
      () => generateMediaContactSheet({
        paths,
        filePath: dummy,
        sha256: DIGEST_X,
        mimeType: 'video/mp4',
        displayName: 'dummy.mp4',
        bin: { ffmpeg: 'missing-ffmpeg', ffprobe: 'missing-ffprobe', missing: true },
      }),
      (error) => error instanceof ClipDomainError && error.code === 'ffmpeg-missing',
    )
  })
})
