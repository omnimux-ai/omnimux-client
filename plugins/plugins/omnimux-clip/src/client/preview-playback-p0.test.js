import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from 'mediabunny'

const clientDir = dirname(fileURLToPath(import.meta.url))
const vendorDir = join(clientDir, 'openreel')
const fixtureMp4 = join(clientDir, '..', '..', '..', '..', 'tests', 'fixtures', 'qa-workspace-media', 'assets', 'imported', 'fixture-video.mp4')
const bundleDir = mkdtempSync(join(tmpdir(), 'clip-p0-playback-'))
const outfile = join(bundleDir, 'bundle.mjs')

await build({
  stdin: {
    contents: `
      export {
        MemoryGovernor,
        computeGovernorLimit,
        estimateDecoderBytes,
        estimatePlaybackDecoderBytes,
        DECODER_BYTES_PER_PIXEL,
        DECODER_DPB_BYTES_PER_PIXEL,
        DECODER_SURFACE_BYTES_PER_PIXEL,
      } from './openreel/core/device/memory-governor.ts';
      export {
        MIN_LAYER_DECODE_ZOOM,
        canDecodeBelowMonitorSize,
        playbackSinkSize,
        resolveSinkDimensions,
      } from './openreel/web/components/editor/preview/playback-sink-size.ts';
      export { PlaybackCanvasStream } from './openreel/web/components/editor/preview/playback-canvas-stream.ts';
      export {
        PLAYBACK_LOOKAHEAD_S,
        createLookaheadPlanner,
        isLookaheadStale,
      } from './openreel/web/components/editor/preview/playback-lookahead.ts';
      export { canHoldLayerFrame } from './openreel/web/components/editor/preview/layer-frame.ts';
      export { reconcileActiveLayerDecoders } from './openreel/web/components/editor/preview/decoder-lifecycle.ts';
      export { DecoderRefusals, admitDecoder } from './openreel/web/components/editor/preview/decoder-refusals.ts';
      export { hydrateHostSystemMemory, resetHostSystemMemoryCacheForTest } from './live/host-memory.js';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  outfile,
  platform: 'node',
  format: 'esm',
  alias: {
    '@openreel/core': join(vendorDir, 'core'),
    '@openreel/ui': join(vendorDir, 'ui'),
    '@openreel/agent': join(vendorDir, 'agent'),
    '@openreel/creation-schema': join(vendorDir, 'creation-schema'),
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
})

const mod = await import(pathToFileURL(outfile).href)
const {
  MemoryGovernor,
  computeGovernorLimit,
  estimateDecoderBytes,
  estimatePlaybackDecoderBytes,
  DECODER_BYTES_PER_PIXEL,
  DECODER_DPB_BYTES_PER_PIXEL,
  DECODER_SURFACE_BYTES_PER_PIXEL,
  MIN_LAYER_DECODE_ZOOM,
  canDecodeBelowMonitorSize,
  playbackSinkSize,
  resolveSinkDimensions,
  PlaybackCanvasStream,
  PLAYBACK_LOOKAHEAD_S,
  createLookaheadPlanner,
  isLookaheadStale,
  canHoldLayerFrame,
  reconcileActiveLayerDecoders,
  DecoderRefusals,
  admitDecoder,
  hydrateHostSystemMemory,
  resetHostSystemMemoryCacheForTest,
} = mod

const GB = 1024 ** 3
const MB = 1024 ** 2

after(() => {
  rmSync(bundleDir, { recursive: true, force: true })
})

describe('MemoryGovernor high-RAM curve and downscaled playback decoder accounting', () => {
  it('preserves 8-16 GB limits and scales monotonically above 16 GB up to 6 GB', () => {
    assert.equal(computeGovernorLimit(8 * GB), Math.floor(2.4 * GB))
    assert.equal(computeGovernorLimit(16 * GB), 3 * GB)
    assert.equal(computeGovernorLimit(32 * GB), Math.floor(5.4 * GB))
    assert.equal(computeGovernorLimit(64 * GB), 6 * GB)
    assert.equal(computeGovernorLimit(128 * GB), 6 * GB)
    assert.equal(computeGovernorLimit(2 * GB), 1 * GB)
    assert.equal(computeGovernorLimit(null), Math.floor(2.4 * GB))
  })

  it('matches full-resolution estimateDecoderBytes and reduces accounting for downscaled split-screen sinks', () => {
    assert.equal(DECODER_DPB_BYTES_PER_PIXEL + DECODER_SURFACE_BYTES_PER_PIXEL, DECODER_BYTES_PER_PIXEL)
    assert.equal(estimatePlaybackDecoderBytes(3840, 2160), estimateDecoderBytes(3840, 2160))
    assert.equal(estimatePlaybackDecoderBytes(3840, 2160, 3840, 2160), estimateDecoderBytes(3840, 2160))
    assert.equal(estimatePlaybackDecoderBytes(1920, 1080, 3840, 2160), estimateDecoderBytes(1920, 1080))
    assert.equal(estimatePlaybackDecoderBytes(0, 1080), 0)

    const full1080 = estimatePlaybackDecoderBytes(1920, 1080, 1920, 1080)
    const half1080 = estimatePlaybackDecoderBytes(1920, 1080, 960, 540)
    assert.ok(half1080 < full1080 * 0.5, `expected half-size 1080p (${half1080}) < 50% of full (${full1080})`)

    // 4 simultaneous half-monitor 1080p split-screen tracks must fit inside the 8 GB default limit.
    const governor = new MemoryGovernor({ systemMemoryBytes: 8 * GB, heapBytes: () => 100 * MB })
    const releases = []
    for (let i = 0; i < 4; i++) {
      assert.equal(governor.canOpenDecoder(half1080), true, `layer ${i + 1} should fit on 8 GB budget`)
      releases.push(governor.registerDecoder(`split:${i}`, half1080))
    }
    assert.equal(governor.reading.decoders, 4)
    for (const release of releases) release()
    assert.equal(governor.reading.decoders, 0)
  })
})

describe('hydrateHostSystemMemory', () => {
  it('applies valid host systemMemoryBytes once and ignores offline or invalid payloads safely', async () => {
    resetHostSystemMemoryCacheForTest()
    const applied = []
    const ok = await hydrateHostSystemMemory({
      request: async (path) => {
        assert.equal(path, '/health')
        return { clip: true, systemMemoryBytes: 32 * GB }
      },
      apply: (bytes) => applied.push(bytes),
    })
    assert.deepEqual(ok, { applied: true, systemMemoryBytes: 32 * GB })
    assert.deepEqual(applied, [32 * GB])

    // Cached across calls unless force=true
    await hydrateHostSystemMemory({
      request: async () => {
        throw new Error('should not be called again')
      },
      apply: (bytes) => applied.push(bytes),
    })
    assert.equal(applied.length, 1)

    for (const bad of [{}, { systemMemoryBytes: -1 }, { systemMemoryBytes: Number.NaN }, { systemMemoryBytes: '32' }]) {
      const res = await hydrateHostSystemMemory({
        force: true,
        request: async () => bad,
        apply: (bytes) => applied.push(bytes),
      })
      assert.deepEqual(res, { applied: false, systemMemoryBytes: null })
    }
    const offline = await hydrateHostSystemMemory({
      force: true,
      request: async () => {
        throw Object.assign(new Error('offline'), { code: 'EDITOR_OFFLINE' })
      },
      apply: (bytes) => applied.push(bytes),
    })
    assert.deepEqual(offline, { applied: false, systemMemoryBytes: null })
    assert.equal(applied.length, 1)

    // Non-forced transient failure must NOT poison the cache permanently.
    resetHostSystemMemoryCacheForTest()
    const failedBoot = await hydrateHostSystemMemory({
      request: async () => {
        throw new Error('startup race')
      },
      apply: (bytes) => applied.push(bytes),
    })
    assert.deepEqual(failedBoot, { applied: false, systemMemoryBytes: null })
    const retriedBoot = await hydrateHostSystemMemory({
      request: async () => ({ clip: true, systemMemoryBytes: 16 * GB }),
      apply: (bytes) => applied.push(bytes),
    })
    assert.deepEqual(retriedBoot, { applied: true, systemMemoryBytes: 16 * GB })
    assert.deepEqual(applied, [32 * GB, 16 * GB])
  })
})

describe('Cut-boundary release-before-open ordering (bidirectional falsification)', () => {
  it('avoids decoder refusals on a 4->4 synchronized cut whereas open-before-release refuses', async () => {
    const layerCost = 200 * MB
    const limitBytes = Math.ceil((layerCost * 4.5) / 0.9) // Fits 4 layers, refuses a 5th.

    const runScenario = async (releaseFirst) => {
      const governor = new MemoryGovernor({
        rendererBaselineBytes: 0,
        heapBytes: () => 0,
      })
      governor.setLimitBytes(limitBytes)
      const refusals = new DecoderRefusals()
      const layers = new Map()
      let refusedCount = 0

      const openEntries = async (entries) => {
        for (const { clip } of entries) {
          if (admitDecoder(refusals, governor, clip.mediaId, layerCost) === 'refused') {
            refusedCount++
            continue
          }
          const release = governor.registerDecoder(`playback:${clip.id}`, layerCost)
          layers.set(clip.id, { input: { [Symbol.dispose]: release } })
        }
      }

      const outgoing = [0, 1, 2, 3].map((i) => ({ clip: { id: `out-${i}`, mediaId: `m-out-${i}` }, trackIndex: i }))
      const incoming = [0, 1, 2, 3].map((i) => ({ clip: { id: `in-${i}`, mediaId: `m-in-${i}` }, trackIndex: i }))
      await openEntries(outgoing)
      assert.equal(layers.size, 4)

      if (releaseFirst) {
        const activeClipIds = new Set(incoming.map(({ clip }) => clip.id))
        await reconcileActiveLayerDecoders({
          layers,
          lookahead: new Map(),
          activeClipIds,
          neededEntries: incoming,
          playheadTime: 2.0,
          isStale: () => false,
          onEvictLookahead: () => {},
          openEntries,
        })
      } else {
        // Legacy buggy order: open incoming while outgoing is still registered.
        await openEntries(incoming)
        for (const { clip } of outgoing) {
          layers.get(clip.id)?.input[Symbol.dispose]?.()
          layers.delete(clip.id)
        }
      }
      const openCountAfterCut = layers.size
      const decoderCountAfterCut = governor.reading.decoders
      for (const [, res] of layers) res.input[Symbol.dispose]?.()
      layers.clear()
      return { refusedCount, openCountAfterCut, decoderCountAfterCut }
    }

    const buggy = await runScenario(false)
    assert.ok(buggy.refusedCount >= 1, 'legacy open-before-release order must refuse incoming layers at a 4->4 cut')

    const fixed = await runScenario(true)
    assert.equal(fixed.refusedCount, 0, 'release-before-open order must admit all 4 incoming layers with zero refusals')
    assert.equal(fixed.openCountAfterCut, 4)
    assert.equal(fixed.decoderCountAfterCut, 4)
  })
})

describe('playbackSinkSize and small-layer downscale eligibility', () => {
  it('downscales static split-screen layers to 0.5x monitor size and keeps animated/cropped/effect layers full', () => {
    assert.equal(canDecodeBelowMonitorSize({ transform: { scale: { x: 0.25, y: 0.25 } } }), true)
    assert.equal(canDecodeBelowMonitorSize({ transform: { scale: { x: 0.25, y: 0.25 } }, emphasisAnimation: { type: 'none' } }), true)
    assert.equal(canDecodeBelowMonitorSize({ transform: { scale: { x: 0.25, y: 0.25 } }, emphasisAnimation: { type: 'pulse' } }), false)
    assert.equal(canDecodeBelowMonitorSize({ keyframes: [{}], transform: { scale: { x: 0.25, y: 0.25 } } }), false)
    assert.equal(canDecodeBelowMonitorSize({ effects: [{}], transform: { scale: { x: 0.25, y: 0.25 } } }), false)
    assert.equal(canDecodeBelowMonitorSize({ transform: { scale: { x: 0.25, y: 0.25 }, crop: { left: 0.1 } } }), false)

    const sink = playbackSinkSize(1080, 1920, 1920, 0.25, MIN_LAYER_DECODE_ZOOM)
    assert.deepEqual(sink, { height: 960 })
    assert.deepEqual(resolveSinkDimensions(1080, 1920, sink), { width: 540, height: 960 })

    assert.equal(playbackSinkSize(1080, 1920, 1920, 0.25, 1), null)
    assert.deepEqual(resolveSinkDimensions(1080, 1920, null), { width: 1080, height: 1920 })
  })
})

describe('PlaybackCanvasStream forward streaming and fallback', () => {
  function installFakeOffscreenCanvas() {
    const prev = globalThis.OffscreenCanvas
    const drawn = []
    globalThis.OffscreenCanvas = class FakeCanvas {
      constructor(width, height) {
        this.width = width
        this.height = height
      }
      getContext() {
        return {
          resetTransform() {},
          clearRect() {},
          fillRect() {},
          drawTag: drawn,
        }
      }
    }
    return {
      drawn,
      restore() {
        if (prev === undefined) delete globalThis.OffscreenCanvas
        else globalThis.OffscreenCanvas = prev
      },
    }
  }

  it('decodes forward once, closes skipped samples, alternates surfaces, and falls back on reverse/pressure/error', async () => {
    const fakeCanvas = installFakeOffscreenCanvas()
    try {
      const closedSamples = []
      const paintedTimestamps = []
      let seekCalls = 0
      let streamCalls = 0
      let iteratorReturns = 0
      let readAhead = true
      const timestamps = [0, 0.04, 0.08, 0.12, 0.16, 0.2, 0.24]

      const stream = new PlaybackCanvasStream(
        {
          canReadAhead: () => readAhead,
          async getCanvas(t) {
            seekCalls++
            return { canvas: { seekAt: t }, timestamp: t, duration: 0.04 }
          },
          samples(start) {
            streamCalls++
            let i = timestamps.findIndex((ts) => ts >= start)
            if (i < 0) i = timestamps.length
            return {
              async next() {
                if (i >= timestamps.length) return { value: undefined, done: true }
                const ts = timestamps[i++]
                return {
                  done: false,
                  value: {
                    timestamp: ts,
                    duration: 0.04,
                    drawWithFit() {
                      paintedTimestamps.push(ts)
                    },
                    close() {
                      closedSamples.push(ts)
                    },
                  },
                }
              },
              async return() {
                iteratorReturns++
                return { value: undefined, done: true }
              },
            }
          },
        },
        320,
        180,
      )

      const f0 = await stream.getCanvas(0)
      const f1 = await stream.getCanvas(0.09) // skips 0.04, paints 0.08
      assert.equal(f0.timestamp, 0)
      assert.equal(f1.timestamp, 0.08)
      assert.notEqual(f0.canvas, f1.canvas, 'must alternate between 2 surfaces')
      assert.equal(streamCalls, 1)
      assert.equal(seekCalls, 0)
      assert.ok(closedSamples.includes(0) && closedSamples.includes(0.04) && closedSamples.includes(0.08))

      // Reverse step delegates to getCanvas
      const rev = await stream.getCanvas(0.02)
      assert.equal(rev.timestamp, 0.02)
      assert.equal(seekCalls, 1)
      assert.equal(iteratorReturns, 1)

      // Forward again resumes streaming, then memory pressure switches permanently to seek fallback
      await stream.getCanvas(0.1)
      assert.equal(streamCalls, 2)
      readAhead = false
      await stream.getCanvas(0.15)
      assert.equal(seekCalls, 2)
      assert.ok(iteratorReturns >= 2)

      // Stream error fallback & synchronous iterator.return() throw cleanup
      readAhead = true
      let pendingClosed = false
      const errStream = new PlaybackCanvasStream(
        {
          canReadAhead: () => true,
          async getCanvas(t) {
            return { canvas: { recovered: true }, timestamp: t, duration: 0.04 }
          },
          samples() {
            let calls = 0
            return {
              async next() {
                calls++
                if (calls === 1) {
                  return {
                    done: false,
                    value: {
                      timestamp: 0.55,
                      duration: 0.04,
                      drawWithFit() {},
                      close() {
                        pendingClosed = true
                      },
                    },
                  }
                }
                throw new Error('decode boom')
              },
              return() {
                throw new Error('sync return boom')
              },
            }
          },
        },
        320,
        180,
      )
      const recovered = await errStream.getCanvas(0.6)
      assert.equal(recovered.canvas.recovered, true)
      assert.equal(pendingClosed, true, 'pending sample must still be closed even if iterator.return() throws synchronously')
      stream.dispose()
      errStream.dispose()
      assert.equal(await stream.getCanvas(0.2), null)
    } finally {
      fakeCanvas.restore()
    }
  })
})

describe('createLookaheadPlanner and canHoldLayerFrame', () => {
  it('pulls incoming transition clips forward and detects stale lookahead entries', () => {
    const plan = createLookaheadPlanner()
    const tracks = [
      {
        hidden: false,
        clips: [
          { id: 'c1', startTime: 0, duration: 3 },
          { id: 'c2', startTime: 3, duration: 3 },
        ],
      },
    ]
    const result = plan({
      tracks,
      transitionsByTrack: [[{ id: 't1', type: 'crossfade', clipAId: 'c1', clipBId: 'c2' }]],
      time: 1.0,
      horizonS: PLAYBACK_LOOKAHEAD_S,
      transitionWindow: () => ({ start: 2.5, end: 3.5 }),
      isDecodable: () => true,
    })
    assert.equal(result.clips.length, 1)
    assert.equal(result.clips[0].clipId, 'c2')
    assert.equal(result.clips[0].needAt, 2.5)
    assert.equal(result.clips[0].reason, 'transition')
    assert.equal(result.transitions[0].transitionId, 't1')

    assert.equal(isLookaheadStale({ needAt: 2.5, endTime: 6 }, 1.0, 2), false)
    assert.equal(isLookaheadStale({ needAt: 2.5, endTime: 6 }, 6.0, 2), true)
    assert.equal(isLookaheadStale({ needAt: 10.0, endTime: 13 }, 1.0, 2), true)
  })

  it('holds layer frames only within 250ms for identical active clip sets', () => {
    const setA = new Set(['a', 'b'])
    const pic = { time: 1.0, clipIds: setA }
    assert.equal(canHoldLayerFrame(pic, 1.1, new Set(['a', 'b'])), true)
    assert.equal(canHoldLayerFrame(pic, 1.25, new Set(['a', 'b'])), true)
    assert.equal(canHoldLayerFrame(pic, 1.26, new Set(['a', 'b'])), false)
    assert.equal(canHoldLayerFrame(pic, 0.9, new Set(['a', 'b'])), false)
    assert.equal(canHoldLayerFrame(pic, 1.1, new Set(['a', 'c'])), false)
    assert.equal(canHoldLayerFrame(pic, 1.1, new Set()), false)
    assert.equal(canHoldLayerFrame(null, 1.1, setA), false)
  })
})

describe('mediabunny BlobSource reader release', () => {
  it('cancels every blob stream reader after repeated seeks and disposal', async () => {
    const originalStream = Blob.prototype.stream
    let opened = 0
    let closed = 0
    Blob.prototype.stream = function trackedStream() {
      const readable = originalStream.call(this)
      const getReader = readable.getReader.bind(readable)
      readable.getReader = () => {
        const reader = getReader()
        opened++
        let finished = false
        const finish = () => {
          if (!finished) {
            finished = true
            closed++
          }
        }
        const read = reader.read.bind(reader)
        reader.read = async () => {
          const res = await read()
          if (res.done) finish()
          return res
        }
        const cancel = reader.cancel.bind(reader)
        reader.cancel = async (reason) => {
          finish()
          return cancel(reason)
        }
        return reader
      }
      return readable
    }
    try {
      const bytes = readFileSync(fixtureMp4)
      const blob = new Blob([bytes], { type: 'video/mp4' })
      for (let round = 0; round < 3; round++) {
        const input = new Input({ source: new BlobSource(blob, { maxCacheSize: 0 }), formats: ALL_FORMATS })
        const track = await input.getPrimaryVideoTrack()
        assert.ok(track, 'fixture video track must exist')
        const duration = await track.computeDuration()
        const sink = new EncodedPacketSink(track)
        for (const fraction of [0.8, 0.1, 0.6, 0.25, 0.9, 0]) {
          let packet = await sink.getKeyPacket(duration * fraction)
          for (let step = 0; step < 3 && packet; step++) packet = await sink.getNextPacket(packet)
        }
        input.dispose()
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
      assert.ok(opened > 0, 'expected Blob.stream readers to be opened')
      assert.equal(opened - closed, 0, `expected 0 leaked Blob.stream readers, got ${opened - closed}`)
    } finally {
      Blob.prototype.stream = originalStream
    }
  })
})
