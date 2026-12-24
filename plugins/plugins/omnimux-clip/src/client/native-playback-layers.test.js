import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const directory = fileURLToPath(new URL('./', import.meta.url))
const vendor = fileURLToPath(new URL('./openreel/', import.meta.url))
const require = createRequire(import.meta.url)

const built = await build({
  stdin: {
    contents: `
      export {
        planNativeCompositingPass,
        selectStartupImagePreloadOrder,
        shouldContinueStartupImagePreload,
      } from './openreel/web/components/editor/preview/native-layer-order.ts';
      export { createBitmapCache } from './openreel/web/components/editor/preview/bitmap-cache.ts';
      export { NativeImageLeaseManager } from './openreel/web/components/editor/preview/native-image-lease.ts';
    `,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  alias: {
    '@openreel/core': `${vendor}core`,
    '@openreel/ui': `${vendor}ui`,
    '@openreel/agent': `${vendor}agent`,
    '@openreel/creation-schema': `${vendor}creation-schema`,
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': JSON.stringify(import.meta.url),
  },
  plugins: [
    {
      name: 'unused-browser-workers',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\?worker&url$/ }, () => ({ path: 'worker', namespace: 'worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({ contents: 'export default "about:blank"' }))
        pluginBuild.onResolve({ filter: /\/decode-worker$/ }, () => ({ path: 'decode-worker', namespace: 'decode-worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'decode-worker' }, () => ({ contents: 'export function createDecodeWorkerUrl() { return ""; }' }))
      },
    },
  ],
})

const testModule = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles[0].text)(
  require,
  testModule,
  testModule.exports,
)
const {
  planNativeCompositingPass,
  selectStartupImagePreloadOrder,
  shouldContinueStartupImagePreload,
  createBitmapCache,
  NativeImageLeaseManager,
} = testModule.exports

function createDeferred() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function createFakeBitmap(width, height, onClose) {
  let closeCount = 0
  return {
    width,
    height,
    get closed() {
      return closeCount > 0
    },
    get closeCount() {
      return closeCount
    },
    close() {
      closeCount += 1
      onClose?.(closeCount)
    },
  }
}

function createLeaseFixture() {
  const versionMap = new Map()
  const pinnedCounts = new Map()
  const cache = createBitmapCache(0.4, {
    isPinned: (key) => (pinnedCounts.get(key) ?? 0) > 0,
  })
  let active = true
  const manager = new NativeImageLeaseManager({
    cache,
    versionMap,
    pinnedCounts,
    isActive: () => active,
  })
  return {
    cache,
    versionMap,
    pinnedCounts,
    manager,
    setActive(next) {
      active = next
    },
  }
}

async function flushMicrotasks(turns = 12) {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve()
  }
}

describe('native playback layer compositing order', () => {
  it('property: interleaves foreground images, video, background images, and overlays in exact descending track order', () => {
    const topologies = [
      {
        name: '10-track stack with hidden top track and multiple foreground image tracks above video',
        tracks: [
          { id: 't0-hidden', hidden: true, clips: [{ id: 'vid-hidden', kind: 'video', startTime: 0, duration: 30 }] },
          { id: 't1-audio', hidden: false, clips: [] },
          { id: 't2-text', hidden: false, clips: [] },
          { id: 't3-wipe', hidden: false, clips: [{ id: 'img-wipe', kind: 'image', startTime: 1.2, duration: 0.6 }] },
          { id: 't4-title', hidden: false, clips: [{ id: 'img-title', kind: 'image', startTime: 0, duration: 2.0 }] },
          { id: 't5-sticker', hidden: false, clips: [{ id: 'img-sticker', kind: 'image', startTime: 0.1, duration: 2.0 }] },
          { id: 't6-shape', hidden: false, clips: [] },
          { id: 't7-hero', hidden: false, clips: [{ id: 'img-hero', kind: 'image', startTime: 0, duration: 2.0 }] },
          { id: 't8-broll', hidden: false, clips: [{ id: 'vid-broll', kind: 'video', startTime: 25, duration: 2 }] },
          { id: 't9-bg-video', hidden: false, clips: [{ id: 'vid-bg', kind: 'video', startTime: 0, duration: 2.0 }] },
        ],
        shapes: [{ trackId: 't6-shape', id: 's1' }],
        texts: [{ trackId: 't2-text', id: 'txt1' }],
        motionTracks: new Set(['t6-shape']),
        times: [0.45, 1.35, 1.99],
        activeVideoAt: () => 'vid-bg',
      },
      {
        name: 'video sandwiched between background and foreground image tracks',
        tracks: [
          { id: 't0-fg', hidden: false, clips: [{ id: 'img-fg', kind: 'image', startTime: 0, duration: 5 }] },
          { id: 't1-vid', hidden: false, clips: [{ id: 'vid-mid', kind: 'video', startTime: 0, duration: 5 }] },
          { id: 't2-bg', hidden: false, clips: [{ id: 'img-bg', kind: 'image', startTime: 0, duration: 5 }] },
        ],
        shapes: [],
        texts: [{ trackId: 't0-fg', id: 'txt-top' }],
        motionTracks: new Set(),
        times: [0, 2.5, 4.9],
        activeVideoAt: () => 'vid-mid',
      },
    ]

    for (const topo of topologies) {
      for (const time of topo.times) {
        const videoId = topo.activeVideoAt(time)
        const steps = planNativeCompositingPass({
          tracks: topo.tracks,
          time,
          activeVideoClipId: videoId,
          transitionTrackIndex: null,
          isImageClip: (clip) => clip.kind === 'image',
          shapeClips: topo.shapes,
          textClips: topo.texts,
          hasMotionOnTrack: (track) => topo.motionTracks.has(track.id),
        })

        // Never emit hidden tracks.
        assert.ok(
          steps.every((step) => !topo.tracks[step.trackIndex].hidden),
          `${topo.name} @${time}: hidden track leaked into compositing steps`,
        )

        // Track indices must be non-increasing (bottom-to-top painter order).
        for (let i = 1; i < steps.length; i++) {
          assert.ok(
            steps[i].trackIndex <= steps[i - 1].trackIndex,
            `${topo.name} @${time}: track order inverted (${steps[i - 1].trackIndex} before ${steps[i].trackIndex})`,
          )
        }

        const videoStepIdx = steps.findIndex((step) => step.kind === 'video')
        assert.ok(videoStepIdx >= 0, `${topo.name} @${time}: expected active video step`)
        const videoTrackIdx = steps[videoStepIdx].trackIndex

        for (let i = 0; i < steps.length; i++) {
          const step = steps[i]
          if (step.kind !== 'image') continue
          if (step.trackIndex < videoTrackIdx) {
            assert.ok(
              i > videoStepIdx,
              `${topo.name} @${time}: foreground image ${step.clip.id} (track ${step.trackIndex}) must render after video (track ${videoTrackIdx})`,
            )
          } else if (step.trackIndex > videoTrackIdx) {
            assert.ok(
              i < videoStepIdx,
              `${topo.name} @${time}: background image ${step.clip.id} (track ${step.trackIndex}) must render before video (track ${videoTrackIdx})`,
            )
          }
        }
      }
    }
  })

  it('places background images before transition and foreground images/overlays after transition', () => {
    const tracks = [
      { id: 't0-fg-img', hidden: false, clips: [{ id: 'img-fg', kind: 'image', startTime: 1, duration: 2 }] },
      { id: 't1-text', hidden: false, clips: [] },
      { id: 't2-vid-tr', hidden: false, clips: [{ id: 'vid-a', kind: 'video', startTime: 0, duration: 2 }, { id: 'vid-b', kind: 'video', startTime: 1.5, duration: 2 }] },
      { id: 't3-bg-img', hidden: false, clips: [{ id: 'img-bg', kind: 'image', startTime: 1, duration: 2 }] },
    ]
    const steps = planNativeCompositingPass({
      tracks,
      time: 1.7,
      activeVideoClipId: 'vid-a',
      transitionTrackIndex: 2,
      isImageClip: (clip) => clip.kind === 'image',
      shapeClips: [{ trackId: 't0-fg-img', id: 's1' }],
      textClips: [{ trackId: 't1-text', id: 'txt1' }],
      hasMotionOnTrack: (track) => track.id === 't0-fg-img',
    })

    assert.deepEqual(
      steps.map((step) => `${step.kind}:${step.trackIndex}`),
      [
        'image:3',
        'transition:2',
        'texts:1',
        'image:0',
        'shapes:0',
        'motion:0',
      ],
    )
  })
})

describe('startup image bitmap preload budget and eviction safety', () => {
  it('prioritizes clips active at startPosition and prevents active evictions across 40 full-res PNGs', () => {
    const imageClips = []
    for (let i = 0; i < 40; i++) {
      imageClips.push({
        clip: { id: `img-${i}`, startTime: i * 0.75, duration: 1.4 },
        trackIndex: i % 5,
      })
    }

    for (const startPosition of [0, 0.45, 15, 28]) {
      const cache = createBitmapCache(0.4)
      const ordered = selectStartupImagePreloadOrder(imageClips, startPosition)
      const activeIds = imageClips
        .filter(({ clip }) => startPosition >= clip.startTime && startPosition < clip.startTime + clip.duration)
        .map(({ clip }) => clip.id)
      assert.ok(activeIds.length > 0, `expected active images at ${startPosition}s`)

      const firstBatchIds = ordered.slice(0, activeIds.length).map(({ clip }) => clip.id)
      assert.deepEqual(
        [...firstBatchIds].sort(),
        [...activeIds].sort(),
        `active clips at ${startPosition}s must be decoded first`,
      )

      const closed = []
      for (const { clip } of ordered) {
        if (!shouldContinueStartupImagePreload(clip, startPosition, cache.byteLength, cache.maxBytes)) {
          continue
        }
        cache.set(clip.id, {
          width: 1080,
          height: 1920,
          close() {
            closed.push(clip.id)
          },
        })
      }

      for (const activeId of activeIds) {
        assert.ok(
          cache.has(activeId),
          `active clip ${activeId} at ${startPosition}s must stay resident after startup preload`,
        )
        assert.ok(!closed.includes(activeId), `active clip ${activeId} must not be evicted`)
      }
      assert.ok(cache.byteLength <= cache.maxBytes, 'cache must remain within byte budget')
    }
  })
})

describe('native image bitmap lease and pinning lifetime', () => {
  it('shares oversized transient bitmaps across warmUpcoming and acquire without use-after-close, and skips known oversized keys on subsequent warmups', async () => {
    const { cache, manager } = createLeaseFixture()
    const oversizedDeferred = createDeferred()
    let decodeCalls = 0
    let closeCalls = 0
    const oversizedBitmap = createFakeBitmap(10000, 6000, () => {
      closeCalls += 1
    })
    assert.ok(10000 * 6000 * 4 > cache.maxBytes, 'fixture bitmap must exceed cache.maxBytes')

    const candidate = {
      clipId: 'img-oversized',
      version: 'v1',
      decode: () => {
        decodeCalls += 1
        return oversizedDeferred.promise
      },
    }

    manager.warmUpcoming([candidate])
    await flushMicrotasks(4)
    assert.equal(decodeCalls, 1)

    const frameLeasePromise = manager.acquire('img-oversized', 'v1', candidate.decode)
    oversizedDeferred.resolve(oversizedBitmap)
    const frameLease = await frameLeasePromise
    await flushMicrotasks()

    assert.ok(frameLease, 'active frame must receive oversized lease')
    assert.equal(frameLease.bitmap, oversizedBitmap)
    assert.equal(closeCalls, 0, 'warmUpcoming completing first must not close the bitmap while frame holds a lease')
    assert.equal(cache.has('img-oversized'), false, 'oversized bitmap must bypass ByteBudgetCache')

    frameLease.release()
    assert.equal(closeCalls, 1, 'bitmap must close exactly once when final lease releases')

    frameLease.release()
    assert.equal(closeCalls, 1, 'duplicate release must be idempotent')

    manager.warmUpcoming([candidate])
    await flushMicrotasks()
    assert.equal(decodeCalls, 1, 'known oversized (clipId, version) must be skipped by warmUpcoming')
  })

  it('pins all active bitmaps in a same-frame Promise.all exceeding maxBytes and trims back within budget after release', async () => {
    const { cache, pinnedCounts, manager } = createLeaseFixture()
    const totalClips = 25
    const closedIds = []
    const leases = await Promise.all(
      Array.from({ length: totalClips }, (_, i) => {
        const clipId = `img-active-${i}`
        return manager.acquire(clipId, 'v1', async () =>
          createFakeBitmap(1080, 1920, () => {
            closedIds.push(clipId)
          }),
        )
      }),
    )

    assert.equal(leases.length, totalClips)
    assert.ok(totalClips * 1080 * 1920 * 4 > cache.maxBytes, 'frame total must exceed cache.maxBytes')
    assert.equal(closedIds.length, 0, 'no active bitmap may be evicted or closed while frame leases are held')
    for (const lease of leases) {
      assert.ok(lease && !lease.bitmap.closed, 'every active bitmap must remain open during drawing')
    }

    for (const lease of leases) {
      lease.release()
    }
    assert.equal(pinnedCounts.size, 0, 'all pins must be released after frame finishes')
    assert.ok(cache.byteLength <= cache.maxBytes, `cache must trim back within budget (${cache.byteLength} <= ${cache.maxBytes})`)
  })

  it('runs warmUpcoming sequentially with active leases pinned and stops at 75% budget', async () => {
    const { cache, pinnedCounts, manager } = createLeaseFixture()
    const activeClosed = []
    const activeLeases = await Promise.all(
      Array.from({ length: 12 }, (_, i) => {
        const clipId = `img-hold-${i}`
        return manager.acquire(clipId, 'v1', async () =>
          createFakeBitmap(1080, 1920, () => {
            activeClosed.push(clipId)
          }),
        )
      }),
    )

    let inFlightCount = 0
    let maxConcurrency = 0
    let warmDecoded = 0
    const pendingDeferreds = []
    const candidates = Array.from({ length: 20 }, (_, i) => ({
      clipId: `img-warm-${i}`,
      version: 'v1',
      decode: () => {
        warmDecoded += 1
        inFlightCount += 1
        maxConcurrency = Math.max(maxConcurrency, inFlightCount)
        const d = createDeferred()
        pendingDeferreds.push(() => {
          inFlightCount -= 1
          d.resolve(createFakeBitmap(1080, 1920))
        })
        return d.promise
      },
    }))

    manager.warmUpcoming(candidates)
    for (let step = 0; step < 30; step++) {
      await flushMicrotasks(6)
      const finishNext = pendingDeferreds.shift()
      if (!finishNext) break
      finishNext()
    }
    await flushMicrotasks(12)

    assert.equal(maxConcurrency, 1, 'warmUpcoming must decode strictly one candidate at a time')
    assert.equal(activeClosed.length, 0, 'warmUpcoming must never evict or close pinned active bitmaps')
    assert.ok(warmDecoded < candidates.length, 'warmUpcoming must stop once cache hits 75% budget')
    assert.ok(cache.byteLength >= cache.maxBytes * 0.75, 'warmup should stop after reaching the 75% threshold')

    for (const lease of activeLeases) {
      lease.release()
    }
    assert.equal(pinnedCounts.size, 0)
  })

  it('keys in-flight decodes by (clipId, version) so a slow stale v1 cannot overwrite a newer v2', async () => {
    const { cache, versionMap, manager } = createLeaseFixture()
    const v1Deferred = createDeferred()
    const v2Deferred = createDeferred()
    let v1Closed = 0
    let v2Closed = 0
    const v1Bitmap = createFakeBitmap(1080, 1920, () => {
      v1Closed += 1
    })
    const v2Bitmap = createFakeBitmap(1080, 1920, () => {
      v2Closed += 1
    })

    const v1Promise = manager.acquire('img-ver', 'v1', () => v1Deferred.promise)
    const v2Promise = manager.acquire('img-ver', 'v2', () => v2Deferred.promise)

    v2Deferred.resolve(v2Bitmap)
    const v2Lease = await v2Promise
    assert.ok(v2Lease)
    assert.equal(v2Lease.bitmap, v2Bitmap)
    assert.equal(versionMap.get('img-ver'), 'v2')
    assert.equal(cache.peek('img-ver'), v2Bitmap)

    v1Deferred.resolve(v1Bitmap)
    const v1Lease = await v1Promise
    assert.ok(v1Lease)
    assert.equal(v1Lease.bitmap, v1Bitmap)
    assert.equal(versionMap.get('img-ver'), 'v2', 'slow v1 settlement must not overwrite cached v2 version')
    assert.equal(cache.peek('img-ver'), v2Bitmap, 'slow v1 settlement must not replace cached v2 bitmap')
    assert.equal(v1Closed, 0, 'v1 transient bitmap stays open until its lease releases')

    v1Lease.release()
    assert.equal(v1Closed, 1, 'v1 transient bitmap closes when its lease releases')
    assert.equal(v2Closed, 0, 'cached v2 bitmap remains open')

    v2Lease.release()
    assert.equal(v2Closed, 0)
  })
})

describe('Preview playback layer compositing wiring', () => {
  it('wires native layer planner, lease manager with isPinned, preload budget, image emphasisAnimation, adjustmentLayers, and particles', () => {
    const previewSource = readFileSync(
      join(directory, 'openreel/web/components/editor/Preview.tsx'),
      'utf8',
    )
    assert.match(previewSource, /from "\.\/preview\/native-layer-order"/)
    assert.match(previewSource, /from "\.\/preview\/native-image-lease"/)
    assert.match(previewSource, /const nativeImagePinnedCountsRef = useRef<Map<string, number>>\(new Map\(\)\);/)
    assert.match(previewSource, /isPinned: \(key\) => \(nativeImagePinnedCountsRef\.current\.get\(key\) \?\? 0\) > 0/)
    assert.match(previewSource, /new NativeImageLeaseManager\(/)
    assert.match(previewSource, /imageLeaseManager\.warmUpcoming\(upcoming\)/)
    assert.match(previewSource, /if \(\(project\.adjustmentLayers\?\.length \?\? 0\) > 0\)\s*\{\s*return \{ canUse: false, clips: \[\] \};\s*\}/)
    assert.match(previewSource, /selectStartupImagePreloadOrder\(\s*imageClips,\s*startPosition,\s*\)/)
    assert.match(previewSource, /shouldContinueStartupImagePreload\(/)
    assert.match(previewSource, /const acquireNativeImageLease = \(/)
    assert.match(previewSource, /const paintNativeFrame = async/)
    assert.match(previewSource, /planNativeCompositingPass\(\{/)
    assert.match(previewSource, /imgClip\.emphasisAnimation && imgClip\.emphasisAnimation\.type !== "none"/)
    const subjectResetMatches = previewSource.match(/subjectFrame\?\.close\(\);\s*subjectFrame = null;/g) ?? []
    assert.equal(subjectResetMatches.length, 3, 'paintNativeFrame must clear subjectFrame before each async captureSubjectFrame await')
    const particleMatches = previewSource.match(/drawProjectParticles\(ctx, project, currentPlayhead, layoutWidth, canvas\.height\)/g) ?? []
    assert.equal(particleMatches.length, 3, 'native, multi-track normal, and multi-track transition playback must all render project particle effects')
    assert.match(previewSource, /\(project\.adjustmentLayers\?\.length \?\? 0\) > 0 \|\|/)
  })
})
