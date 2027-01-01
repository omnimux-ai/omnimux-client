import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const directory = fileURLToPath(new URL('./', import.meta.url))

const built = await build({
  stdin: {
    contents: `export * from './openreel/core/export/export-worker.ts';`,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  plugins: [{
    name: 'export-worker-mediabunny-stub',
    setup(pluginBuild) {
      pluginBuild.onResolve({ filter: /^mediabunny$/ }, () => ({
        path: 'mediabunny-stub',
        namespace: 'mediabunny-stub',
      }))
      pluginBuild.onLoad({ filter: /.*/, namespace: 'mediabunny-stub' }, () => ({
        contents: `
          export const QUALITY_MEDIUM = 2000000;
          export const getFirstEncodableVideoCodec = async () => 'avc';
          export const getFirstEncodableAudioCodec = async () => 'aac';
          export class Mp4OutputFormat {
            getSupportedVideoCodecs() { return ['avc']; }
            getSupportedAudioCodecs() { return ['aac']; }
          }
          export class WebMOutputFormat extends Mp4OutputFormat {}
          export class MovOutputFormat extends Mp4OutputFormat {}
          export class BufferTarget { constructor() { this.buffer = new Uint8Array([1]).buffer; } }
          export class StreamTarget {}
          export class Output {
            addVideoTrack() {}
            addAudioTrack() {}
            setMetadataTags() {}
            async start() {}
            async finalize() {}
          }
          export class VideoSample {
            constructor(frame, options) {
              this.frame = frame;
              this.options = options;
              this.closeCount = 0;
              globalThis.__exportWorkerTestHook.onSample(this);
            }
            close() {
              this.closeCount += 1;
              globalThis.__exportWorkerTestHook.onSampleClose(this);
            }
          }
          export class VideoSampleSource {
            async add(sample) {
              return globalThis.__exportWorkerTestHook.onAdd(sample);
            }
            close() {}
          }
          export class AudioSampleSource {
            async add() {}
            close() {}
          }
        `,
        loader: 'js',
      }))
    },
  }],
})

async function createWorkerHarness(onAdd) {
  const messages = []
  const samples = []
  const events = []
  const prevHook = globalThis.__exportWorkerTestHook
  globalThis.__exportWorkerTestHook = {
    onSample(sample) {
      samples.push(sample)
    },
    onSampleClose() {
      events.push('sample-close')
    },
    async onAdd(sample) {
      events.push('source-add')
      return onAdd(sample)
    },
  }

  const sandboxSelf = { onmessage: null }
  const postMessage = (msg) => {
    events.push(`msg:${msg.type}`)
    messages.push(msg)
  }
  const testModule = { exports: {} }
  const runWorker = new Function('require', 'module', 'exports', 'self', 'postMessage', built.outputFiles.at(0).text)
  runWorker(require, testModule, testModule.exports, sandboxSelf, postMessage)

  const settings = {
    format: 'mp4',
    width: 320,
    height: 180,
    frameRate: 30,
    keyframeInterval: 30,
    audioSettings: { bitrate: 128 },
  }

  sandboxSelf.onmessage({
    data: {
      type: 'init',
      settings,
      projectName: 'sample-close-check',
    },
  })

  await waitFor(() => messages.some((m) => m.type === 'ready' || m.type === 'error'))
  const ready = messages.find((m) => m.type === 'ready')
  assert.ok(ready, `worker failed to initialize: ${JSON.stringify(messages)}`)

  return {
    messages,
    samples,
    events,
    send(data) {
      sandboxSelf.onmessage({ data })
    },
    settings,
    restore() {
      if (prevHook === undefined) delete globalThis.__exportWorkerTestHook
      else globalThis.__exportWorkerTestHook = prevHook
    },
  }
}

async function waitFor(predicate, maxTurns = 100) {
  for (let i = 0; i < maxTurns; i += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Timed out waiting for worker message')
}

test('export-worker processFrame closes VideoSample and ImageBitmap when videoSource.add succeeds', async () => {
  const harness = await createWorkerHarness(async () => {})
  try {
    let frameCloseCount = 0
    harness.send({
      type: 'addFrame',
      settings: harness.settings,
      frame: {
        close() {
          frameCloseCount += 1
          harness.events.push('frame-close')
        },
      },
      frameIndex: 0,
      timestamp: 0,
      totalFrames: 1,
    })
    await waitFor(() => harness.messages.some((m) => m.type === 'frameProcessed' || m.type === 'error'))
    assert.equal(harness.samples.length, 1)
    assert.equal(harness.samples.at(0).closeCount, 1)
    assert.equal(frameCloseCount, 1)
    const sampleCloseIdx = harness.events.indexOf('sample-close')
    const frameCloseIdx = harness.events.indexOf('frame-close')
    const processedIdx = harness.events.indexOf('msg:frameProcessed')
    assert.ok(sampleCloseIdx > -1 && sampleCloseIdx < processedIdx, 'VideoSample must close before frameProcessed')
    assert.ok(frameCloseIdx > -1 && frameCloseIdx < processedIdx, 'ImageBitmap must close before frameProcessed')
  } finally {
    harness.restore()
  }
})

test('export-worker processFrame closes VideoSample and ImageBitmap when videoSource.add throws', async () => {
  const harness = await createWorkerHarness(async () => {
    throw new Error('encoder rejected frame')
  })
  try {
    let frameCloseCount = 0
    harness.send({
      type: 'addFrame',
      settings: harness.settings,
      frame: {
        close() {
          frameCloseCount += 1
        },
      },
      frameIndex: 0,
      timestamp: 0,
      totalFrames: 1,
    })
    await waitFor(() => harness.messages.some((m) => m.type === 'error'))
    const errMsg = harness.messages.find((m) => m.type === 'error')
    assert.equal(errMsg.error, 'encoder rejected frame')
    assert.equal(harness.samples.length, 1)
    assert.equal(harness.samples.at(0).closeCount, 1, 'VideoSample must close when videoSource.add throws')
    assert.equal(frameCloseCount, 1, 'ImageBitmap must close once when videoSource.add throws')
  } finally {
    harness.restore()
  }
})

test('export-worker processFrame closes ImageBitmap without allocating VideoSample after cancel', async () => {
  const harness = await createWorkerHarness(async () => {})
  try {
    harness.send({ type: 'cancel' })
    let frameCloseCount = 0
    harness.send({
      type: 'addFrame',
      settings: harness.settings,
      frame: {
        close() {
          frameCloseCount += 1
        },
      },
      frameIndex: 0,
      timestamp: 0,
      totalFrames: 1,
    })
    await waitFor(() => frameCloseCount === 1)
    assert.equal(harness.samples.length, 0)
    assert.equal(frameCloseCount, 1)
  } finally {
    harness.restore()
  }
})
