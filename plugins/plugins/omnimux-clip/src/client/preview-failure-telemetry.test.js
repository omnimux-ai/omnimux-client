import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  classifyPreviewFailureReason,
  collectActivePreviewFailureContext,
  createPreviewFailureReporter,
  formatPreviewFailureLog,
} from './preview/preview-failure-telemetry.js'

const clientDir = dirname(fileURLToPath(import.meta.url))
const windowsTsPath = join(clientDir, '..', '..', '..', '..', '..', 'app', 'dsh-desktop-next', 'src', 'main', 'windows.ts')

function loadDesktopClientReportedRegex() {
  const src = readFileSync(windowsTsPath, 'utf8')
  const match = /const CLIENT_REPORTED = (\/.+\/[a-z]*)/u.exec(src)
  assert.ok(match, 'expected CLIENT_REPORTED regex in desktop windows.ts')
  const lastSlash = match[1].lastIndexOf('/')
  return new RegExp(match[1].slice(1, lastSlash), match[1].slice(lastSlash + 1))
}

describe('preview-failure-telemetry', () => {
  it('formats a structured renderer error bypassing desktop CLIENT_REPORTED and leaks no paths, spaces, UNC, URLs, or filenames', () => {
    const clientReportedRe = loadDesktopClientReportedRegex()
    const samples = [
      'Failed loading /home/demo/My Secret Video.mp4 from https://example.com/private?token=abc',
      'C:\\Users\\Demo\\My Videos\\secret.mp4 seek failed',
      'Open /opt/private/file.mov failed',
      'Failed: \\\\server\\share\\secret.mp4',
      'File "secret-client-deck.mp4" could not be decoded (InvalidStateError)',
    ]

    for (const rawErr of samples) {
      const msg = formatPreviewFailureLog({
        failureKind: 'missing-frame-fallback',
        reasonCode: 'decode-returned-null',
        playheadSec: 2.346,
        hasReason: false,
        context: {
          activeVisualClips: 4,
          activeVideoClips: 2,
          missingBlobClips: 0,
          codecs: ['H264', 'avc1.640032', 'prores', 'vp9', 'av1'],
        },
        pausedError: rawErr,
      })

      assert.match(msg, /^\[omnimux-clip\] preview unavailable: missing-frame-fallback \(decode-returned-null\) /)
      assert.equal(clientReportedRe.test(msg), false)
      assert.doesNotMatch(msg, /My Secret|secret|file\.mov|example\.com|token=abc|server|share|\/home\/|\/opt\/|C:\\/i)

      const jsonPart = msg.slice(msg.indexOf('{'))
      assert.ok(jsonPart.length <= 220, `expected JSON payload <= 220 chars, got ${jsonPart.length}`)
      const detail = JSON.parse(jsonPart)
      assert.equal(detail.playheadSec, 2.35)
      assert.equal(detail.activeVisualClips, 4)
      assert.equal(detail.activeVideoClips, 2)
      assert.equal(detail.missingBlobClips, 0)
      assert.equal(detail.hasReason, false)
      assert.deepEqual(detail.codecs, ['h264', 'avc1.640032', 'prores', 'vp9'])
      assert.ok(typeof detail.error === 'string' && detail.error.length > 0)
    }

    // Verify worst-case JSON cap with 4 max-length codec tags and long error keyword.
    const cappedMsg = formatPreviewFailureLog({
      failureKind: 'render-error',
      reasonCode: 'paused-frame-error',
      playheadSec: 12345.67,
      hasReason: true,
      context: {
        activeVisualClips: 99,
        activeVideoClips: 99,
        missingBlobClips: 12,
        codecs: ['a'.repeat(30), 'b'.repeat(30), 'c'.repeat(30), 'd'.repeat(30)],
      },
      pausedError: 'FrameDecodeTimeoutError seek timed out while decoding',
    })
    const cappedJson = cappedMsg.slice(cappedMsg.indexOf('{'))
    assert.ok(cappedJson.length <= 220, `expected capped JSON <= 220 chars, got ${cappedJson.length}`)
  })

  it('deduplicates repeated reports within cooldown, allows distinct playhead buckets, prunes expired entries, and supports reset', () => {
    let clock = 1000
    const emitted = []
    const reporter = createPreviewFailureReporter({
      cooldownMs: 5000,
      windowMs: 60000,
      maxPerWindow: 200,
      now: () => clock,
      log: (msg) => emitted.push(msg),
    })

    const base = {
      projectId: 'proj-1',
      playheadSec: 0.02,
      failureKind: 'missing-frame-fallback',
      context: { activeVisualClips: 2, activeVideoClips: 1, missingBlobClips: 0, codecs: ['h264'] },
    }
    assert.equal(reporter.report(base).emitted, true)
    assert.equal(reporter.report({ ...base, playheadSec: 0.04 }).emitted, false)
    assert.equal(emitted.length, 1)

    // Different playhead bucket emits immediately.
    assert.equal(reporter.report({ ...base, playheadSec: 1.5 }).emitted, true)
    assert.equal(emitted.length, 2)

    // After cooldown expires, same bucket emits again.
    clock += 5000
    assert.equal(reporter.report(base).emitted, true)
    assert.equal(emitted.length, 3)

    // Trigger map pruning (> 64 entries) then verify reset immediately clears cooldown.
    for (let i = 0; i < 70; i += 1) {
      reporter.report({ ...base, playheadSec: i + 10 })
    }
    clock += 5000
    assert.equal(reporter.report({ ...base, playheadSec: 85 }).emitted, true)
    assert.equal(reporter.report({ ...base, playheadSec: 85 }).emitted, false)
    reporter.reset()
    assert.equal(reporter.report({ ...base, playheadSec: 85 }).emitted, true)
  })

  it('enforces sliding-window burst cap and recovers after window expiry', () => {
    let clock = 0
    const emitted = []
    const reporter = createPreviewFailureReporter({
      cooldownMs: 1000,
      windowMs: 10000,
      maxPerWindow: 3,
      now: () => clock,
      log: (msg) => emitted.push(msg),
    })

    for (let i = 0; i < 5; i += 1) {
      const res = reporter.report({
        projectId: 'proj-1',
        playheadSec: i,
        failureKind: 'render-error',
        pausedError: 'boom',
        context: { activeVisualClips: 1, activeVideoClips: 1, missingBlobClips: 0, codecs: [] },
      })
      if (i < 3) assert.equal(res.emitted, true)
      else {
        assert.equal(res.emitted, false)
        assert.equal(res.reason, 'rate-limited')
      }
    }
    assert.equal(emitted.length, 3)

    clock = 10000
    const recovered = reporter.report({
      projectId: 'proj-1',
      playheadSec: 9,
      failureKind: 'render-error',
      pausedError: 'boom',
      context: { activeVisualClips: 1, activeVideoClips: 1, missingBlobClips: 0, codecs: [] },
    })
    assert.equal(recovered.emitted, true)
    assert.equal(emitted.length, 4)
  })

  it('classifies all 4 reason codes accurately and ignores hidden or legacy graphics track hints', () => {
    assert.equal(classifyPreviewFailureReason({ explainedReason: 'ProRes unsupported', missingBlobClips: 1, pausedError: 'err' }), 'undecodable-codec')
    assert.equal(classifyPreviewFailureReason({ missingBlobClips: 1, pausedError: 'err' }), 'paused-frame-error')
    assert.equal(classifyPreviewFailureReason({ missingBlobClips: 1 }), 'media-blob-missing')
    assert.equal(classifyPreviewFailureReason({ missingBlobClips: 0 }), 'decode-returned-null')

    const videoBlobA = new Blob(['a'], { type: 'video/mp4' })
    const videoBlobHidden = new Blob(['h'], { type: 'video/mp4' })
    const mediaMap = new Map([
      ['v1', { type: 'video', name: 'private-video.mp4', blob: videoBlobA, metadata: { codec: 'H264' } }],
      ['v2', { type: 'video', name: 'hidden.mp4', blob: videoBlobHidden, metadata: { codec: 'hevc' } }],
      ['img1', { type: 'image', name: 'missing.png', blob: null, metadata: {} }],
      ['aud1', { type: 'audio', name: 'bgm.wav', blob: new Blob(['w']), metadata: {} }],
    ])

    const ctx = collectActivePreviewFailureContext(
      [
        { hidden: false, type: 'video', clips: [{ mediaId: 'v1', startTime: 0, duration: 5 }] },
        { hidden: true, type: 'video', clips: [{ mediaId: 'v2', startTime: 0, duration: 5 }] },
        { hidden: false, type: 'video', clips: [{ mediaId: 'img1', startTime: 0, duration: 5 }] },
        { hidden: false, type: 'graphics', clips: [{ mediaId: 'aud1', startTime: 0, duration: 5 }] },
      ],
      1.0,
      (id) => mediaMap.get(id),
    )

    assert.equal(ctx.activeVisualClips, 2)
    assert.equal(ctx.activeVideoClips, 1)
    assert.equal(ctx.missingBlobClips, 1)
    assert.deepEqual(ctx.blobs, [videoBlobA])
    assert.deepEqual(ctx.codecs, ['h264'])
    assert.doesNotMatch(JSON.stringify(ctx.codecs), /private-video|missing\.png|hidden\.mp4/)
  })

  it('wires Preview.tsx declaratively without altering PreviewFrameStatus UI', () => {
    const previewSrc = readFileSync(join(clientDir, 'openreel', 'web', 'components', 'editor', 'Preview.tsx'), 'utf8')
    assert.match(previewSrc, /from "\.\.\/\.\.\/\.\.\/\.\.\/preview\/preview-failure-telemetry\.js"/)
    assert.match(previewSrc, /createPreviewFailureReporter\(\)/)
    assert.match(previewSrc, /collectActivePreviewFailureContext\(/)
    assert.match(previewSrc, /previewFailureReporterRef\.current\?\.report\(/)
    const statusSrc = readFileSync(join(clientDir, 'openreel', 'web', 'components', 'editor', 'PreviewFrameStatus.tsx'), 'utf8')
    assert.doesNotMatch(statusSrc, /console\.error|preview-failure-telemetry/)
  })
})
