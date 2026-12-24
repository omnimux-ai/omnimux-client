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
} = testModule.exports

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

describe('Preview playback layer compositing wiring', () => {
  it('wires native layer planner, preload budget, image emphasisAnimation, adjustmentLayers, and particles', () => {
    const previewSource = readFileSync(
      join(directory, 'openreel/web/components/editor/Preview.tsx'),
      'utf8',
    )
    assert.match(previewSource, /from "\.\/preview\/native-layer-order"/)
    assert.match(previewSource, /if \(\(project\.adjustmentLayers\?\.length \?\? 0\) > 0\)\s*\{\s*return \{ canUse: false, clips: \[\] \};\s*\}/)
    assert.match(previewSource, /selectStartupImagePreloadOrder\(\s*imageClips,\s*startPosition,\s*\)/)
    assert.match(previewSource, /shouldContinueStartupImagePreload\(/)
    assert.match(previewSource, /const ensureNativeImageBitmap = async/)
    assert.match(previewSource, /const paintNativeFrame = async/)
    assert.match(previewSource, /planNativeCompositingPass\(\{/)
    assert.match(previewSource, /imgClip\.emphasisAnimation && imgClip\.emphasisAnimation\.type !== "none"/)
    const particleMatches = previewSource.match(/drawProjectParticles\(ctx, project, currentPlayhead, layoutWidth, canvas\.height\)/g) ?? []
    assert.equal(particleMatches.length, 2, 'native and multi-track playback must both render project particle effects')
    assert.match(previewSource, /\(project\.adjustmentLayers\?\.length \?\? 0\) > 0 \|\|/)
  })
})
