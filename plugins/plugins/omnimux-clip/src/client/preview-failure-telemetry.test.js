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
// Must match app/dsh-desktop-next/src/main/windows.ts CLIENT_REPORTED suppression pattern.
const DESKTOP_CLIENT_REPORTED_RE = /^(?:slot entry crashed in '|slot factory occurrence crashed in '|Uncaught )/u

describe('preview-failure-telemetry', () => {
  it('formats a structured renderer error that bypasses desktop CLIENT_REPORTED suppression and leaks no paths or filenames', () => {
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
      pausedError: 'Failed loading /home/demo/secret-project/clip.mp4 from https://example.com/private?token=abc',
    })

    assert.match(msg, /^\[omnimux-clip\] preview unavailable: missing-frame-fallback \(decode-returned-null\) /)
    assert.equal(DESKTOP_CLIENT_REPORTED_RE.test(msg), false)
    assert.doesNotMatch(msg, /secret-project|clip\.mp4|example\.com|token=abc/)

    const jsonPart = msg.slice(msg.indexOf('{'))
    assert.ok(jsonPart.length <= 220, `expected JSON payload <= 220 chars, got ${jsonPart.length}`)
    const detail = JSON.parse(jsonPart)
    assert.equal(detail.playheadSec, 2.35)
    assert.equal(detail.activeVisualClips, 4)
    assert.equal(detail.activeVideoClips, 2)
    assert.equal(detail.missingBlobClips, 0)
    assert.equal(detail.hasReason, false)
    assert.deepEqual(detail.codecs, ['h264', 'avc1.640032', 'prores', 'vp9'])
    assert.match(detail.error, /<path>/)
    assert.match(detail.error, /<url>/)
  })

  it('deduplicates repeated reports within cooldown, allows distinct playhead buckets, and re-emits after cooldown', () => {
    let clock = 1000
    const emitted = []
    const reporter = createPreviewFailureReporter({
      cooldownMs: 5000,
      windowMs: 60000,
      maxPerWindow: 10,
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

  it('classifies all 4 reason codes and skips hidden tracks without leaking filenames', () => {
    assert.equal(classifyPreviewFailureReason({ explainedReason: 'ProRes unsupported', missingBlobClips: 1, pausedError: 'err' }), 'undecodable-codec')
    assert.equal(classifyPreviewFailureReason({ missingBlobClips: 1, pausedError: 'err' }), 'media-blob-missing')
    assert.equal(classifyPreviewFailureReason({ missingBlobClips: 0, pausedError: 'boom' }), 'paused-frame-error')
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
        { hidden: false, type: 'audio', clips: [{ mediaId: 'aud1', startTime: 0, duration: 5 }] },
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
