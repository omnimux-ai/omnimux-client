import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const clientDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = join(clientDir, '..', '..')
const vendorDir = join(clientDir, 'openreel')
const bundlePath = join(packageRoot, 'lib', 'client.studio.js')
const previewSourcePath = join(vendorDir, 'web', 'components', 'editor', 'Preview.tsx')
const e2eTmp = mkdtempSync(join(tmpdir(), 'clip-multitrack-e2e-'))
const e2eOutfile = join(e2eTmp, 'multitrack-e2e.mjs')

await build({
  stdin: {
    contents: `
      export { MemoryGovernor, estimatePlaybackDecoderBytes } from './openreel/core/device/memory-governor.ts';
      export {
        MIN_LAYER_DECODE_ZOOM,
        canDecodeBelowMonitorSize,
        playbackSinkSize,
        resolveSinkDimensions,
      } from './openreel/web/components/editor/preview/playback-sink-size.ts';
      export { reconcileActiveLayerDecoders } from './openreel/web/components/editor/preview/decoder-lifecycle.ts';
      export { DecoderRefusals, admitDecoder } from './openreel/web/components/editor/preview/decoder-refusals.ts';
      export { createLookaheadPlanner, isLookaheadStale } from './openreel/web/components/editor/preview/playback-lookahead.ts';
      export { TransitionEngine } from './openreel/core/video/transition-engine.ts';
      export { getTransitionBridge } from './openreel/web/bridges/transition-bridge.ts';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  outfile: e2eOutfile,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  alias: {
    '@openreel/core': join(vendorDir, 'core'),
    '@openreel/ui': join(vendorDir, 'ui'),
    '@openreel/agent': join(vendorDir, 'agent'),
    '@openreel/creation-schema': join(vendorDir, 'creation-schema'),
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
  plugins: [
    {
      name: 'stub-workers',
      setup(b) {
        b.onResolve({ filter: /\?(?:worker&url|clip-worker|url)$/ }, (args) => ({ path: args.path, namespace: 'stub-worker' }))
        b.onLoad({ filter: /.*/, namespace: 'stub-worker' }, () => ({ contents: 'export default "";', loader: 'js' }))
        b.onResolve({ filter: /\/decode-worker$/ }, (args) => ({ path: args.path, namespace: 'stub-decode-worker' }))
        b.onLoad({ filter: /.*/, namespace: 'stub-decode-worker' }, () => ({ contents: 'export const createDecodeWorkerUrl = () => ""; export default class {};', loader: 'js' }))
      },
    },
  ],
})

const {
  MemoryGovernor,
  estimatePlaybackDecoderBytes,
  MIN_LAYER_DECODE_ZOOM,
  canDecodeBelowMonitorSize,
  playbackSinkSize,
  resolveSinkDimensions,
  reconcileActiveLayerDecoders,
  DecoderRefusals,
  admitDecoder,
  createLookaheadPlanner,
  isLookaheadStale,
  TransitionEngine,
  getTransitionBridge,
} = await import(pathToFileURL(e2eOutfile).href)

after(() => {
  rmSync(e2eTmp, { recursive: true, force: true })
})

test('E2E: Preview.tsx and compiled studio bundle wire P0 playback optimizations and zero-readback GPU path', () => {
  const previewSrc = readFileSync(previewSourcePath, 'utf8')
  assert.ok(previewSrc.includes('reconcileActiveLayerDecoders'))
  assert.ok(previewSrc.includes('estimatePlaybackDecoderBytes'))
  assert.ok(previewSrc.includes('PlaybackCanvasStream'))
  assert.ok(previewSrc.includes('createLookaheadPlanner'))
  assert.ok(previewSrc.includes('canHoldLayerFrame'))
  assert.ok(previewSrc.includes('releaseAllSessionDecoders'))
  assert.ok(previewSrc.includes('speculative: true'))
  assert.ok(previewSrc.includes('resolvePlaybackEndPosition'))
  assert.ok(!previewSrc.includes('lastGoodFrameRef'))
  assert.ok(!previewSrc.includes('renderFrameWithGPU('))

  assert.ok(existsSync(bundlePath), 'Expected built lib/client.studio.js')
  const bundleText = readFileSync(bundlePath, 'utf8')
  assert.ok(bundleText.includes('systemMemoryBytes'), 'Expected host memory hydration in studio bundle')
  assert.ok(bundleText.includes('transferToImageBitmap'), 'Expected zero-readback WebGPU present in studio bundle')
  assert.ok(bundleText.includes('PlaybackCanvasStream'), 'Expected forward streaming decoder in studio bundle')
})

test('E2E: TransitionBridge.getTransitionWindow drives transition-early lookahead pre-roll', () => {
  const bridge = getTransitionBridge()
  const prevEngine = bridge.transitionEngine
  const engine = new TransitionEngine({ width: 1080, height: 1920 })
  bridge.transitionEngine = engine
  try {
    const clipA = { id: 'clip-a', trackId: 't1', mediaId: 'm1', startTime: 0, duration: 3, inPoint: 0, outPoint: 3 }
    const clipB = { id: 'clip-b', trackId: 't1', mediaId: 'm2', startTime: 3, duration: 3, inPoint: 0, outPoint: 3 }
    const transition = { id: 'tr-1', type: 'crossfade', clipAId: 'clip-a', clipBId: 'clip-b', duration: 1.0, params: { alignment: 'center' } }
    const win = bridge.getTransitionWindow(transition, clipA)
    assert.deepEqual(win, { start: 2.5, end: 3.5 })

    const plan = createLookaheadPlanner()({
      tracks: [{ hidden: false, clips: [clipA, clipB] }],
      transitionsByTrack: [[transition]],
      time: 1.0,
      horizonS: 2.0,
      transitionWindow: (tr, a) => bridge.getTransitionWindow(tr, a) ?? { start: a.startTime + a.duration, end: a.startTime + a.duration },
      isDecodable: () => true,
    })
    assert.equal(plan.clips.length, 1)
    assert.equal(plan.clips[0].clipId, 'clip-b')
    assert.equal(plan.clips[0].needAt, 2.5)
    assert.equal(plan.clips[0].reason, 'transition')
  } finally {
    bridge.transitionEngine = prevEngine
  }
})

test('E2E: 4-track split-screen timeline plays across synchronized cut and pauses with 0 refusals and 0 leaked decoders', async () => {
  const GB = 1024 ** 3
  const MB = 1024 ** 2
  const governor = new MemoryGovernor({ systemMemoryBytes: 8 * GB, heapBytes: () => 80 * MB })
  const refusals = new DecoderRefusals()
  const layers = new Map()
  const lookahead = new Map()
  const openDecoders = new Set()

  const tracks = [0, 1, 2, 3].map((i) => ({
    hidden: false,
    clips: [
      { id: `segA-${i}`, mediaId: `mediaA-${i}`, startTime: 0, duration: 2, transform: { scale: { x: 0.25, y: 0.25 } } },
      { id: `segB-${i}`, mediaId: `mediaB-${i}`, startTime: 2, duration: 2, transform: { scale: { x: 0.25, y: 0.25 } } },
    ],
  }))

  const planLookahead = createLookaheadPlanner()
  const openEntries = async (entries) => {
    await Promise.all(
      entries.map(async ({ clip }) => {
        const sinkSize = playbackSinkSize(
          1080,
          1920,
          1920,
          0.25,
          canDecodeBelowMonitorSize(clip) ? MIN_LAYER_DECODE_ZOOM : 1,
        )
        const resolved = resolveSinkDimensions(1080, 1920, sinkSize)
        const bytes = estimatePlaybackDecoderBytes(1080, 1920, resolved.width, resolved.height)
        assert.equal(admitDecoder(refusals, governor, clip.mediaId, bytes), 'admit', `unexpected refusal for ${clip.id}`)
        const release = governor.registerDecoder(`playback:${clip.id}`, bytes)
        const dispose = () => {
          if (!openDecoders.delete(dispose)) return
          release()
        }
        openDecoders.add(dispose)
        layers.set(clip.id, { input: { [Symbol.dispose]: dispose } })
      }),
    )
  }

  // Segment A (t = 1.0s)
  const segA = tracks.map((track, trackIndex) => ({ clip: track.clips[0], trackIndex }))
  await reconcileActiveLayerDecoders({
    layers,
    lookahead,
    activeClipIds: new Set(segA.map(({ clip }) => clip.id)),
    neededEntries: segA,
    playheadTime: 1.0,
    isStale: (entry, t) => isLookaheadStale(entry, t, 2),
    onEvictLookahead: () => {},
    openEntries,
    warmUpcoming: () => {
      const plan = planLookahead({
        tracks,
        transitionsByTrack: tracks.map(() => []),
        time: 1.0,
        transitionWindow: () => ({ start: 2, end: 2 }),
        isDecodable: () => true,
      })
      assert.equal(plan.clips.length, 4)
    },
  })
  assert.equal(layers.size, 4)
  assert.equal(governor.reading.decoders, 4)
  assert.equal(refusals.active(governor.epoch).length, 0)

  // Synchronized cut to Segment B (t = 2.0s)
  const segB = tracks.map((track, trackIndex) => ({ clip: track.clips[1], trackIndex }))
  await reconcileActiveLayerDecoders({
    layers,
    lookahead,
    activeClipIds: new Set(segB.map(({ clip }) => clip.id)),
    neededEntries: segB,
    playheadTime: 2.0,
    isStale: (entry, t) => isLookaheadStale(entry, t, 2),
    onEvictLookahead: () => {},
    openEntries,
  })
  assert.equal(layers.size, 4)
  assert.equal(governor.reading.decoders, 4)
  assert.equal(refusals.active(governor.epoch).length, 0)

  // Pause releases every open decoder
  for (const dispose of [...openDecoders]) dispose()
  layers.clear()
  assert.equal(openDecoders.size, 0)
  assert.equal(governor.reading.decoders, 0)
})
