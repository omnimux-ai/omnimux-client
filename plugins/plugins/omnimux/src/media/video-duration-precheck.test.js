import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import { readBundledSnapshot } from '../catalog/cloud/bundled.js'
import { resetCurrentSnapshotResolver, setCurrentSnapshotResolver } from '../catalog/cloud/current.js'
import { getContractIndex } from '../catalog/contract/index.js'
import { GUARD_CODES, guardSubmit } from '../catalog/contract/submit-guard/index.js'
import { resetRuntimeContractIndexCache } from '../catalog/runtime-index.js'
import { probeTextVideo } from '../text/video.js'
import { probeMediaAssets } from './asset-probe.js'
import { executeOmnimuxVideo } from './video.js'

const WEBM_STUB = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01])

function mp4WithoutMvhd() {
  const header = Buffer.alloc(16)
  header.writeUInt32BE(16, 0)
  header.write('ftyp', 4, 4, 'ascii')
  header.write('isom', 8, 4, 'ascii')
  return header
}

function mp4WithMvhd(seconds, timescale = 1_000) {
  const box = (type, payload) => {
    const header = Buffer.alloc(8)
    header.writeUInt32BE(header.length + payload.length, 0)
    header.write(type, 4, 4, 'ascii')
    return Buffer.concat([header, payload])
  }
  const mvhd = Buffer.alloc(20)
  mvhd.writeUInt32BE(timescale, 12)
  mvhd.writeUInt32BE(Math.round(seconds * timescale), 16)
  return Buffer.concat([
    box('ftyp', Buffer.from([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0])),
    box('moov', box('mvhd', mvhd)),
  ])
}

function sha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex')
}

function buildSeedance20SnapshotWithDurationLimit() {
  const snapshot = structuredClone(readBundledSnapshot().snapshot)
  const seedance = snapshot.models.find((m) => m.id === 'seedance-2-0')
  assert.ok(seedance, 'seedance-2-0 present in bundled snapshot')
  const multiRef = seedance.contract?.operations?.find((op) => op.id === 'video_multi_ref')
  assert.ok(multiRef, 'seedance-2-0#video_multi_ref present in bundled snapshot')
  const videoSlot = multiRef.inputs?.find((slot) => slot.slot === 'reference_videos')
  assert.ok(videoSlot, 'reference_videos slot present')
  videoSlot.totalMinDurationSec = 1.8
  videoSlot.totalMaxDurationSec = 15.2
  videoSlot.totalMinExclusive = true
  videoSlot.totalMaxExclusive = true
  return snapshot
}

describe('video duration precheck with non-blocking ffprobe fallback', () => {
  it('falls back to Hub ffprobe for local headerless MP4/WebM and triggers DURATION_EXCEEDED with video_trim hint without mutating files', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-ffprobe-precheck-'))
    const localVideo = join(dir, 'clip-overlong.webm')
    const dest = join(dir, 'out.mp4')
    writeFileSync(localVideo, WEBM_STUB)
    const beforeHash = sha256(localVideo)

    const snapshot = buildSeedance20SnapshotWithDurationLimit()
    setCurrentSnapshotResolver(() => ({ snapshot }))
    resetRuntimeContractIndexCache()
    t.after(() => {
      resetCurrentSnapshotResolver()
      resetRuntimeContractIndexCache()
      rmSync(dir, { recursive: true, force: true })
    })

    let resolveCalls = 0
    let execCalls = []
    let runtimeCalls = 0
    const ffmpegResolver = {
      async resolveAsync(opts) {
        resolveCalls += 1
        assert.equal(opts.requireFfprobe, true)
        return { missing: false, ffmpeg: '/mock/ffmpeg', ffprobe: '/mock/ffprobe' }
      },
    }
    const execFileFn = async (cmd, args, opts) => {
      execCalls.push({ cmd, args, opts })
      return { stdout: '18.500\n', stderr: '' }
    }

    await assert.rejects(
      () => executeOmnimuxVideo({
        model: 'seedance-2-0',
        operation: 'video_multi_ref',
        prompt: 'recreate pacing with video ref',
        dest,
        references: [{ type: 'video', role: 'reference', pathOrUrl: localVideo }],
        wait: false,
        env: { OMNIMUX_API_KEY: 'sk-test' },
        ffmpegResolver,
        execFileFn,
        runtime: {
          async execute() {
            runtimeCalls += 1
            return { taskId: 'unexpected', outputs: [] }
          },
        },
      }),
      (error) => {
        assert.equal(error.code, 'omnimux-invalid-request')
        assert.equal(error.details?.guardCode, GUARD_CODES.DURATION_EXCEEDED)
        assert.equal(error.details?.suggestedAction, 'video_trim')
        assert.match(error.message, /exceeds the documented maximum/)
        assert.match(error.message, /video_process\(capability="video_trim"\)/)
        return true
      },
    )

    assert.equal(resolveCalls, 1)
    assert.equal(execCalls.length, 1)
    assert.equal(execCalls[0].cmd, '/mock/ffprobe')
    assert.equal(execCalls[0].opts.windowsHide, true)
    assert.equal(execCalls[0].args.at(-1), localVideo)
    assert.equal(runtimeCalls, 0)
    assert.equal(sha256(localVideo), beforeHash, 'input video file bytes must never be altered')
  })

  it('uses primary durationFromIsoBmff when mvhd is present without spawning ffprobe', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-isobmff-primary-'))
    const localMp4 = join(dir, 'with-mvhd.mp4')
    writeFileSync(localMp4, mp4WithMvhd(9.25))
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    let called = false
    const probed = await probeTextVideo(localMp4, {
      ffmpegResolver: {
        async resolveAsync() {
          called = true
          return { missing: false, ffmpeg: '/mock/ffmpeg', ffprobe: '/mock/ffprobe' }
        },
      },
      execFileFn: async () => {
        called = true
        return { stdout: '99\n' }
      },
    })

    assert.equal(probed.mediaType, 'video/mp4')
    assert.equal(probed.durationSec, 9.25)
    assert.equal(called, false)
  })

  it('degrades cleanly when ffprobe is missing or fails on local video without mvhd', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-ffprobe-missing-'))
    const localMp4 = join(dir, 'no-mvhd.mp4')
    writeFileSync(localMp4, mp4WithoutMvhd())
    const beforeHash = sha256(localMp4)
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    const missingResult = await probeTextVideo(localMp4, {
      ffmpegResolver: {
        async resolveAsync() {
          return { missing: true, ffmpeg: '', ffprobe: '' }
        },
      },
    })
    assert.equal(missingResult.mediaType, 'video/mp4')
    assert.equal(missingResult.durationSec, undefined)

    const errorResult = await probeTextVideo(localMp4, {
      ffmpegResolver: {
        async resolveAsync() {
          return { missing: false, ffmpeg: '/mock/ffmpeg', ffprobe: '/mock/ffprobe' }
        },
      },
      execFileFn: async () => {
        throw new Error('ffprobe exited non-zero')
      },
    })
    assert.equal(errorResult.mediaType, 'video/mp4')
    assert.equal(errorResult.durationSec, undefined)
    assert.equal(sha256(localMp4), beforeHash)
  })

  it('property: async ffprobe durations above vs within seedance-2-0 limit enforce video_trim guidance accurately', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'omnimux-ffprobe-prop-'))
    const localVideo = join(dir, 'prop.webm')
    writeFileSync(localVideo, WEBM_STUB)
    const index = getContractIndex()
    t.after(() => rmSync(dir, { recursive: true, force: true }))

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ min: 20, max: 150 }).map((n) => ({ sec: n / 10, over: false })),
          fc.integer({ min: 153, max: 600 }).map((n) => ({ sec: n / 10, over: true })),
        ),
        async ({ sec, over }) => {
          const assets = await probeMediaAssets(
            { references: [{ type: 'video', role: 'reference', pathOrUrl: localVideo }] },
            {
              capability: 'video',
              seam: 'videoGenerate',
              ffmpegResolver: { async resolveAsync() { return { missing: false, ffmpeg: '/mock/ffmpeg', ffprobe: '/mock/ffprobe' } } },
              execFileFn: async () => ({ stdout: `${sec}\n` }),
            },
          )
          assert.equal(assets[0].durationSec, sec)
          const result = guardSubmit(
            {
              model: 'seedance-2-0',
              operation: 'video_multi_ref',
              prompt: 'ref clip',
              assets,
            },
            { index, profiles: index.profiles, seam: 'videoGenerate', capability: 'video', gatewayMembership: false, skipVendorMap: true },
          )
          if (over) {
            assert.equal(result.ok, false)
            assert.equal(result.code, GUARD_CODES.DURATION_EXCEEDED)
            assert.equal(result.details?.suggestedAction, 'video_trim')
            assert.match(result.message, /video_trim/)
          } else {
            assert.equal(result.ok, true, result.message)
          }
        },
      ),
      { numRuns: 24 },
    )
  })
})
