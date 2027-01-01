import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const directory = fileURLToPath(new URL('./', import.meta.url))
const vendor = fileURLToPath(new URL('./openreel/', import.meta.url))

const built = await build({
  stdin: {
    contents: `export { VideoEngine } from './openreel/core/video/video-engine.ts';`,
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
  },
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': JSON.stringify(import.meta.url),
  },
  loader: {
    '.wgsl': 'text',
    '.css': 'empty',
    '.svg': 'dataurl',
    '.wasm': 'dataurl',
    '.webp': 'dataurl',
    '.jpg': 'dataurl',
  },
  plugins: [{
    name: 'video-engine-worker-stubs',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /\?(?:worker&url|clip-worker|url)$/ }, () => ({
        path: 'worker-stub',
        namespace: 'worker-stub',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'worker-stub' }, () => ({
        contents: 'export default "about:blank";',
        loader: 'js',
      }))
      pluginBuild.onResolve({ filter: /\/decode-worker$/ }, () => ({
        path: 'decode-worker-stub',
        namespace: 'decode-worker-stub',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'decode-worker-stub' }, () => ({
        contents: 'export const createDecodeWorkerUrl = () => ""; export default class {};',
        loader: 'js',
      }))
    },
  }],
})

const testModule = { exports: {} }
const loaded = new Function('require', 'module', 'exports', built.outputFiles.at(0).text)
loaded(require, testModule, testModule.exports)
const { VideoEngine } = testModule.exports

function createTrackedSample(timestamp, rotation = 0) {
  let sampleCloseCount = 0
  let frameCloseCount = 0
  const sample = {
    timestamp,
    displayWidth: 160,
    displayHeight: 90,
    rotation,
    toVideoFrame() {
      return {
        close() {
          frameCloseCount += 1
        },
      }
    },
    draw() {},
    close() {
      sampleCloseCount += 1
    },
    get sampleCloseCount() {
      return sampleCloseCount
    },
    get frameCloseCount() {
      return frameCloseCount
    },
  }
  return sample
}

function createFakeMediabunny(sampleFactory) {
  let inputDisposeCount = 0
  class FakeInput {
    constructor() {
      this[Symbol.dispose] = () => {
        inputDisposeCount += 1
      }
    }
    async getPrimaryVideoTrack() {
      return {
        async canDecode() {
          return true
        },
      }
    }
  }
  class FakeBlobSource {}
  class FakeVideoSampleSink {
    async getSample(time) {
      return sampleFactory.getSample(time)
    }
    async *samplesAtTimestamps(timestamps) {
      for (const item of sampleFactory.forTimestamps(timestamps)) {
        yield item
      }
    }
  }
  return {
    mediabunny: {
      Input: FakeInput,
      ALL_FORMATS: [],
      BlobSource: FakeBlobSource,
      VideoSampleSink: FakeVideoSampleSink,
    },
    getInputDisposeCount: () => inputDisposeCount,
  }
}

function createEngine(mediabunny) {
  const engine = new VideoEngine({ preloadAhead: 1, preloadBehind: 0, maxFrames: 8 })
  engine.initialized = true
  engine.mediabunny = mediabunny
  return engine
}

function withBitmapGlobals(createBitmapImpl, fn) {
  const prevCreateImageBitmap = globalThis.createImageBitmap
  const prevOffscreenCanvas = globalThis.OffscreenCanvas
  globalThis.createImageBitmap = createBitmapImpl
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(width, height) {
      this.width = width
      this.height = height
    }
    getContext() {
      return {}
    }
  }
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (prevCreateImageBitmap === undefined) delete globalThis.createImageBitmap
      else globalThis.createImageBitmap = prevCreateImageBitmap
      if (prevOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas
      else globalThis.OffscreenCanvas = prevOffscreenCanvas
    })
}

const sampleMediaItem = {
  id: 'media-1',
  type: 'video',
  blob: new Blob(['placeholder'], { type: 'video/mp4' }),
  metadata: { duration: 2 },
}

test('preloadFrames closes VideoSample when sampleToUprightBitmap throws', async () => {
  const unrotated = createTrackedSample(0, 0)
  const rotated = createTrackedSample(1_000_000, 90)
  const { mediabunny, getInputDisposeCount } = createFakeMediabunny({
    forTimestamps: () => [null, unrotated],
  })
  const engine = createEngine(mediabunny)

  await withBitmapGlobals(async () => {
    throw new Error('bitmap decode failed')
  }, async () => {
    await assert.rejects(() => engine.preloadFrames(sampleMediaItem, 0, 30), /bitmap decode failed/)
  })
  assert.equal(unrotated.frameCloseCount, 1, 'unrotated VideoFrame must close on bitmap error')
  assert.equal(unrotated.sampleCloseCount, 1, 'unrotated VideoSample must close on bitmap error')
  assert.equal(getInputDisposeCount(), 1)

  const rotatedEnv = createFakeMediabunny({
    forTimestamps: () => [rotated],
  })
  const rotatedEngine = createEngine(rotatedEnv.mediabunny)
  await withBitmapGlobals(async () => {
    throw new Error('rotated bitmap decode failed')
  }, async () => {
    await assert.rejects(() => rotatedEngine.preloadFrames(sampleMediaItem, 0, 30), /rotated bitmap decode failed/)
  })
  assert.equal(rotated.sampleCloseCount, 1, 'rotated VideoSample must close on bitmap error')
  assert.equal(rotatedEnv.getInputDisposeCount(), 1)
})

test('preloadFrames closes VideoSample when cacheFrame throws or bitmap is null', async () => {
  const onCacheError = createTrackedSample(0, 0)
  const cacheErrEnv = createFakeMediabunny({
    forTimestamps: () => [onCacheError],
  })
  const cacheErrEngine = createEngine(cacheErrEnv.mediabunny)
  cacheErrEngine.cacheFrame = () => {
    throw new Error('cache write failed')
  }

  await withBitmapGlobals(async () => ({ width: 160, height: 90, close() {} }), async () => {
    await assert.rejects(() => cacheErrEngine.preloadFrames(sampleMediaItem, 0, 30), /cache write failed/)
  })
  assert.equal(onCacheError.sampleCloseCount, 1, 'VideoSample must close even when cacheFrame throws')
  assert.equal(cacheErrEnv.getInputDisposeCount(), 1)

  const nullBitmapSample = createTrackedSample(0, 0)
  const nullEnv = createFakeMediabunny({
    forTimestamps: () => [nullBitmapSample],
  })
  const nullEngine = createEngine(nullEnv.mediabunny)
  await withBitmapGlobals(async () => null, async () => {
    await nullEngine.preloadFrames(sampleMediaItem, 0, 30)
  })
  assert.equal(nullBitmapSample.sampleCloseCount, 1, 'VideoSample must close when bitmap is null')
})

test('preloadFramesRange closes VideoSample on bitmap throw, cacheFrame throw, and success', async () => {
  const bitmapThrowSample = createTrackedSample(0, 0)
  const env1 = createFakeMediabunny({ forTimestamps: () => [null, bitmapThrowSample] })
  const engine1 = createEngine(env1.mediabunny)
  await withBitmapGlobals(async () => {
    throw new Error('range bitmap failed')
  }, async () => {
    await assert.rejects(
      () => engine1.preloadFramesRange(sampleMediaItem.blob, 'media-1', 0, 0.05, 30),
      /range bitmap failed/,
    )
  })
  assert.equal(bitmapThrowSample.frameCloseCount, 1)
  assert.equal(bitmapThrowSample.sampleCloseCount, 1, 'preloadFramesRange must close VideoSample on bitmap throw')
  assert.equal(env1.getInputDisposeCount(), 1)

  const cacheThrowSample = createTrackedSample(0, 0)
  const env2 = createFakeMediabunny({ forTimestamps: () => [cacheThrowSample] })
  const engine2 = createEngine(env2.mediabunny)
  engine2.cacheFrame = () => {
    throw new Error('range cache failed')
  }
  await withBitmapGlobals(async () => ({ width: 160, height: 90, close() {} }), async () => {
    await assert.rejects(
      () => engine2.preloadFramesRange(sampleMediaItem.blob, 'media-1', 0, 0.05, 30),
      /range cache failed/,
    )
  })
  assert.equal(cacheThrowSample.sampleCloseCount, 1, 'preloadFramesRange must close VideoSample on cache throw')
  assert.equal(env2.getInputDisposeCount(), 1)

  const okSample = createTrackedSample(0, 0)
  const env3 = createFakeMediabunny({ forTimestamps: () => [okSample] })
  const engine3 = createEngine(env3.mediabunny)
  await withBitmapGlobals(async () => ({ width: 160, height: 90, close() {} }), async () => {
    await engine3.preloadFramesRange(sampleMediaItem.blob, 'media-1', 0, 0.05, 30)
  })
  assert.equal(okSample.sampleCloseCount, 1)
  assert.equal(engine3.getCacheStats().entries, 1)
  engine3.clearCache()
})

test('decodeFrame closes VideoSample on success, null bitmap, and bitmap throw', async () => {
  const okSample = createTrackedSample(0, 0)
  const env1 = createFakeMediabunny({ getSample: () => okSample })
  const engine1 = createEngine(env1.mediabunny)
  const fakeBitmap = { width: 160, height: 90, close() {} }
  const decoded = await withBitmapGlobals(async () => fakeBitmap, () => engine1.decodeFrame(sampleMediaItem, 0))
  assert.equal(decoded, fakeBitmap)
  assert.equal(okSample.sampleCloseCount, 1)
  assert.equal(env1.getInputDisposeCount(), 1)

  const throwSample = createTrackedSample(0, 0)
  const env2 = createFakeMediabunny({ getSample: () => throwSample })
  const engine2 = createEngine(env2.mediabunny)
  const fallback = await withBitmapGlobals(async () => {
    throw new Error('decode bitmap error')
  }, () => engine2.decodeFrame(sampleMediaItem, 0))
  assert.equal(fallback, null)
  assert.equal(throwSample.frameCloseCount, 1)
  assert.equal(throwSample.sampleCloseCount, 1)
  assert.equal(env2.getInputDisposeCount(), 1)
})
