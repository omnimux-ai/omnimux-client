import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { ClipDomainError } from '../errors.js'
import { ensureClipDirs, resolveClipPaths } from '../paths.js'
import { createFakeMediaFfmpeg } from '../../test/media-ffmpeg-fixture.js'
import { generateMediaContactSheet } from './contactSheet.js'
import { resolveAuthorizedMediaDigest, resolveAuthorizedMediaFile } from './resolveToolMedia.js'

const DIGEST_X = 'e'.repeat(64)

describe('generateMediaContactSheet & authorized media resolver (deterministic injected FFmpeg)', () => {
  it('generates a multi-column timestamped JPEG contact sheet from a video, scales images, and rejects audio-only files', async (t) => {
    const fake = createFakeMediaFfmpeg({ supportsDrawtext: true })
    const work = mkdtempSync(join(tmpdir(), 'clip-contact-sheet-unit-'))
    const home = join(work, 'home')
    const cwd = join(work, 'workspace')
    const outside = join(work, 'outside.mp4')
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: home, env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))

    mkdirSync(cwd, { recursive: true })
    const videoFile = join(cwd, 'sample.mp4')
    const imageFile = join(cwd, 'poster.png')
    const audioFile = join(cwd, 'voice.wav')
    writeFileSync(videoFile, Buffer.from('fake-mp4-video-content'))
    writeFileSync(imageFile, Buffer.from('fake-png-image-content'))
    writeFileSync(audioFile, Buffer.from('fake-wav-audio-content'))
    writeFileSync(outside, Buffer.from('outside-mp4'))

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
        bin: fake.bin,
        runChild: fake.runChild,
      })
      assert.equal(sheet.mediaKind, 'video')
      assert.equal(sheet.hasAudio, true)
      assert.equal(sheet.width, 640)
      assert.equal(sheet.height, 360)
      assert.equal(sheet.contactSheet.columns, 3)
      assert.equal(sheet.contactSheet.rows, 2)
      assert.equal(sheet.contactSheet.frameCount, 6)
      assert.equal(sheet.contactSheet.timestampsRendered, true)
      assert.ok(sheet.contactSheet.width > 700 && sheet.contactSheet.height > 250)
      assert.equal(sheet.frames.length, 6)
      assert.ok(fake.calls.some((c) => c.args.some((a) => String(a).includes('drawtext=text='))))
      assert.ok(fake.calls.some((c) => c.args.some((a) => String(a).includes('tile=3x2:padding=6:margin=6:color=0x111318'))))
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
        bin: fake.bin,
        runChild: fake.runChild,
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
          bin: fake.bin,
          runChild: fake.runChild,
        }),
        (error) => error instanceof ClipDomainError && error.code === 'unsupported-media',
      )
    } finally {
      await resolvedAudio.cleanup()
    }
  })

  it('falls back cleanly when drawtext filter fails at runtime and cleans up temp frames', async (t) => {
    const fake = createFakeMediaFfmpeg({ supportsDrawtext: true, drawtextFailsAtRuntime: true })
    const work = mkdtempSync(join(tmpdir(), 'clip-drawtext-fallback-'))
    const paths = ensureClipDirs(resolveClipPaths({ homeDir: work, env: {} }))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    const dummy = join(work, 'sample.mp4')
    writeFileSync(dummy, Buffer.from('video-bytes'))

    const sheet = await generateMediaContactSheet({
      paths,
      filePath: dummy,
      sha256: DIGEST_X,
      mimeType: 'video/mp4',
      displayName: 'sample.mp4',
      count: 2,
      columns: 2,
      tileWidth: 200,
      timestamps: true,
      bin: fake.bin,
      runChild: fake.runChild,
    })
    assert.equal(sheet.contactSheet.timestampsRendered, false)
    assert.equal(sheet.contactSheet.frameCount, 2)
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
    await assert.rejects(
      () => generateMediaContactSheet({
        paths,
        filePath: dummy,
        sha256: DIGEST_X,
        mimeType: 'video/mp4',
        displayName: 'dummy.mp4',
        runChild: () => ({ child: { kill() {} }, done: Promise.resolve({ code: 1, stdout: '', stderr: 'not found' }) }),
      }),
      (error) => error instanceof ClipDomainError && error.code === 'ffmpeg-missing',
    )
  })
})
