import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { after, beforeEach, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const clientDir = fileURLToPath(new URL('./', import.meta.url))
const vendorDir = fileURLToPath(new URL('./openreel/', import.meta.url))
const require = createRequire(import.meta.url)

const built = await build({
  stdin: {
    contents: `export { extractAudioTracks } from './openreel/web/services/separate-audio';
      export {
        extractAudioTrackStreamCopy,
        normalizeAudioPacketForMux,
        probeAudioTracksFast,
        selectAudioStreamContainer,
      } from './openreel/core/media/extract-audio-stream';
      export { decodeAudioBufferStreaming } from './openreel/core/media/decode-audio-streaming';
      export { FFMPEG_DOWNLOAD_TIMEOUT_MS, fetchCoreFile, getFFmpegFallback } from './openreel/core/media/ffmpeg-fallback';
      export { getMediaEngine, isSupportedFormat, inferMediaType } from './openreel/core/media/mediabunny-engine';
      export { StorageEngine } from './openreel/core/storage/storage-engine';
      export { EffectsBridge } from './openreel/web/bridges/effects-bridge';
      export { getMediaBridge } from './openreel/web/bridges/media-bridge';
      export { backgroundTasks } from './openreel/core/tasks/task-registry';
      export { useProjectStore } from './openreel/web/stores/project-store';
      export { useTimelineStore } from './openreel/web/stores/timeline-store';
      export { useUIStore } from './openreel/web/stores/ui-store';
      export { AudioEngine } from './openreel/core/audio/audio-engine';
      export { loadAudioBuffer } from './openreel/web/utils/load-audio-buffer';
      export { resolveAudioBufferForClipOrMedia } from './live/native-analyze';
      export { zh } from './i18n/zh-CN.js';
      export { translateZh } from './i18n/translate.js';`,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  jsx: 'automatic',
  alias: {
    '@openreel/core': `${vendorDir}core`,
    '@openreel/ui': `${vendorDir}ui`,
    '@openreel/agent': `${vendorDir}agent`,
    '@openreel/creation-schema': `${vendorDir}creation-schema`,
  },
  define: {
    'import.meta.env': '{}',
    'import.meta.hot': 'undefined',
    'import.meta.url': JSON.stringify(import.meta.url),
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  plugins: [
    {
      name: 'unused-browser-workers',
      setup(pluginBuild) {
        pluginBuild.onResolve({ filter: /\?worker&url$/ }, () => ({ path: 'worker', namespace: 'worker' }))
        pluginBuild.onLoad({ filter: /.*/, namespace: 'worker' }, () => ({ contents: 'export default "about:blank"' }))
      },
    },
  ],
})

const hadLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const hadOffscreenCanvas = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas')
const hadSelf = Object.getOwnPropertyDescriptor(globalThis, 'self')
const hadAudioDecoder = Object.getOwnPropertyDescriptor(globalThis, 'AudioDecoder')
const hadAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext')
const originalFetch = globalThis.fetch

class TestCanvas {
  constructor(width, height) {
    this.width = width
    this.height = height
  }
  getContext() {
    return { drawImage() {} }
  }
  convertToBlob() {
    return Promise.resolve(new Blob(['canvas'], { type: 'image/png' }))
  }
}

Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: () => null, setItem() {}, removeItem() {} },
})
globalThis.OffscreenCanvas = TestCanvas
globalThis.self = globalThis
globalThis.AudioDecoder = {
  isConfigSupported: async ({ codec }) => ({
    supported: /^(?:mp4a|opus|mp3|flac)/i.test(String(codec ?? '')),
  }),
}

const cjsModule = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles[0].text)(require, cjsModule, cjsModule.exports)

const {
  extractAudioTracks,
  extractAudioTrackStreamCopy,
  normalizeAudioPacketForMux,
  probeAudioTracksFast,
  selectAudioStreamContainer,
  FFMPEG_DOWNLOAD_TIMEOUT_MS,
  fetchCoreFile,
  getFFmpegFallback,
  getMediaEngine,
  isSupportedFormat,
  inferMediaType,
  StorageEngine,
  EffectsBridge,
  getMediaBridge,
  backgroundTasks,
  useProjectStore,
  useTimelineStore,
  useUIStore,
  AudioEngine,
  loadAudioBuffer,
  resolveAudioBufferForClipOrMedia,
  zh,
  translateZh,
} = cjsModule.exports

const mb = await import('mediabunny')

mock.method(EffectsBridge.prototype, 'initialize', async () => {})
mock.method(StorageEngine.prototype, 'saveMedia', async () => {})
mock.method(StorageEngine.prototype, 'deleteMedia', async () => {})

after(() => {
  mock.restoreAll()
  globalThis.fetch = originalFetch
  if (hadLocalStorage) Object.defineProperty(globalThis, 'localStorage', hadLocalStorage)
  else delete globalThis.localStorage
  if (hadOffscreenCanvas) globalThis.OffscreenCanvas = hadOffscreenCanvas.value
  else delete globalThis.OffscreenCanvas
  if (hadSelf) Object.defineProperty(globalThis, 'self', hadSelf)
  else delete globalThis.self
  if (hadAudioDecoder) Object.defineProperty(globalThis, 'AudioDecoder', hadAudioDecoder)
  else delete globalThis.AudioDecoder
  if (hadAudioContext) Object.defineProperty(globalThis, 'AudioContext', hadAudioContext)
  else delete globalThis.AudioContext
})

function installUnpkgFetchTrap() {
  const blockedUrls = []
  globalThis.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input?.url ?? String(input)
    if (url.includes('unpkg.com')) {
      blockedUrls.push(url)
      throw new Error(`Blocked cold CDN fetch: ${url}`)
    }
    return originalFetch(input, init)
  }
  return blockedUrls
}

async function createAacMp4File(filename = 'long-recording.mp4', trackCount = 1) {
  const out = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new mb.BufferTarget(),
  })
  const vSrc = new mb.EncodedVideoPacketSource('vp9')
  out.addVideoTrack(vSrc)
  const audioSources = Array.from({ length: trackCount }, () => new mb.EncodedAudioPacketSource('aac'))
  for (const src of audioSources) out.addAudioTrack(src)
  await out.start()

  await vSrc.add(new mb.EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00]), 'key', 0, 1), {
    decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 64, codedHeight: 64 },
  })
  const asc = new Uint8Array([0x11, 0x90]) // 48kHz stereo AAC-LC
  for (const src of audioSources) {
    await src.add(new mb.EncodedPacket(new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]), 'key', 0, 0.5), {
      decoderConfig: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: asc },
    })
    await src.add(new mb.EncodedPacket(new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c]), 'key', 0.5, 0.5))
  }
  await out.finalize()
  return new File([new Uint8Array(out.target.buffer)], filename, { type: 'video/mp4' })
}

async function createOpusWebmFile(filename = 'clip.webm') {
  const out = new mb.Output({
    format: new mb.WebMOutputFormat(),
    target: new mb.BufferTarget(),
  })
  const vSrc = new mb.EncodedVideoPacketSource('vp8')
  const aSrc = new mb.EncodedAudioPacketSource('opus')
  out.addVideoTrack(vSrc)
  out.addAudioTrack(aSrc)
  await out.start()
  await vSrc.add(new mb.EncodedPacket(new Uint8Array([0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a]), 'key', 0, 1), {
    decoderConfig: { codec: 'vp8', codedWidth: 64, codedHeight: 64 },
  })
  // Valid 19-byte OpusHead RFC 7845 header (stereo, 48kHz).
  const opusHead = new Uint8Array([
    0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64,
    0x01, 0x02, 0x38, 0x01, 0x80, 0xbb, 0x00, 0x00,
    0x00, 0x00, 0x00,
  ])
  await aSrc.add(new mb.EncodedPacket(new Uint8Array([0xf8, 0xff, 0xfe]), 'key', 0, 0.02), {
    decoderConfig: { codec: 'opus', sampleRate: 48000, numberOfChannels: 2, description: opusHead },
  })
  await out.finalize()
  return new File([new Uint8Array(out.target.buffer)], filename, { type: 'video/webm' })
}

async function createPcmMp4File(filename = 'pcm-source.mp4') {
  const out = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new mb.BufferTarget(),
  })
  const vSrc = new mb.EncodedVideoPacketSource('vp9')
  const aSrc = new mb.EncodedAudioPacketSource('pcm-s16')
  out.addVideoTrack(vSrc)
  out.addAudioTrack(aSrc)
  await out.start()
  await vSrc.add(new mb.EncodedPacket(new Uint8Array([0x82, 0x49, 0x83, 0x42, 0x00]), 'key', 0, 0.25), {
    decoderConfig: { codec: 'vp09.00.10.08', codedWidth: 64, codedHeight: 64 },
  })
  const sampleCount = 12000 // 0.25s at 48kHz
  const pcm = new Uint8Array(sampleCount * 2 * 2)
  const view = new DataView(pcm.buffer)
  for (let i = 0; i < sampleCount; i++) {
    const val = Math.round(Math.sin((i / 48000) * 440 * Math.PI * 2) * 12000)
    view.setInt16(i * 4, val, true)
    view.setInt16(i * 4 + 2, -val, true)
  }
  await aSrc.add(new mb.EncodedPacket(pcm, 'key', 0, 0.25), {
    decoderConfig: { codec: 'pcm-s16', sampleRate: 48000, numberOfChannels: 2 },
  })
  await out.finalize()
  return new File([new Uint8Array(out.target.buffer)], filename, { type: 'video/mp4' })
}

class MockAudioContext {
  createBuffer(numberOfChannels, length, sampleRate) {
    const channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length))
    return {
      numberOfChannels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: (idx) => channels[idx],
    }
  }
  async decodeAudioData() {
    throw new Error('Fallback decodeAudioData should not be called when streaming succeeds')
  }
  async close() {}
}

beforeEach(() => {
  globalThis.fetch = originalFetch
  useProjectStore.getState().createNewProject('Separate Audio Test', { width: 320, height: 180, frameRate: 30 })
  useTimelineStore.getState().stop()
  useTimelineStore.getState().seekTo(0)
  useUIStore.getState().clearSelection()
})

test('extractAudioTracks extracts 1-track MP4, 2-track MP4, and WebM via stream copy with zero CDN wasm fetch or synchronous waveform', async () => {
  const blockedUrls = installUnpkgFetchTrap()
  assert.equal(isSupportedFormat('audio/mp4'), true)
  assert.equal(inferMediaType('audio/mp4'), 'audio')
  assert.equal(selectAudioStreamContainer('aac')?.mimeType, 'audio/mp4')
  assert.equal(selectAudioStreamContainer('opus')?.mimeType, 'audio/webm')

  await getMediaEngine().initialize()
  const engineProto = Object.getPrototypeOf(getMediaEngine())
  let waveformCalls = 0
  const waveformSpy = mock.method(engineProto, 'generateWaveform', async () => {
    waveformCalls++
    throw new Error('extractAudioTracks must not run blocking full-file waveform generation')
  })

  try {
    const existingPeaks = new Float32Array([0.1, 0.6, 0.3])
    const singleFile = await createAacMp4File('show-episode.mp4', 1)
    const singleItem = {
      id: 'media-single',
      name: singleFile.name,
      type: 'video',
      fileHandle: null,
      blob: singleFile,
      metadata: {
        duration: 1,
        width: 64,
        height: 64,
        frameRate: 30,
        codec: 'vp9',
        sampleRate: 48000,
        channels: 2,
        fileSize: singleFile.size,
        audioTrackCount: 1,
        hasVideo: true,
        hasAudio: true,
      },
      thumbnailUrl: null,
      waveformData: existingPeaks,
    }

    const singleSources = await extractAudioTracks(singleItem)
    assert.equal(singleSources.length, 1)
    assert.equal(singleSources[0].name, 'show-episode - Audio 1.m4a')
    assert.equal(singleSources[0].type, 'audio')
    assert.equal(singleSources[0].metadata.hasAudio, true)
    assert.equal(singleSources[0].metadata.hasVideo, false)
    assert.equal(singleSources[0].metadata.audioTrackCount, 1)
    assert.deepEqual(singleSources[0].waveformData, existingPeaks)
    assert.equal(waveformCalls, 0)

    const verifySingle = new mb.Input({ source: new mb.BlobSource(singleSources[0].blob), formats: mb.ALL_FORMATS })
    try {
      assert.equal((await verifySingle.getAudioTracks()).length, 1)
      assert.equal(await verifySingle.getPrimaryVideoTrack(), null)
    } finally {
      verifySingle[Symbol.dispose]?.()
    }

    const dualFile = await createAacMp4File('dual-audio.mp4', 2)
    const fastProbe = await probeAudioTracksFast(dualFile)
    assert.deepEqual(fastProbe, { status: 'ok', count: 2 })
    const dualItem = {
      ...singleItem,
      id: 'media-dual',
      name: dualFile.name,
      blob: dualFile,
      waveformData: null,
      metadata: { ...singleItem.metadata, fileSize: dualFile.size, audioTrackCount: undefined },
    }
    const dualSources = await extractAudioTracks(dualItem)
    assert.equal(dualSources.length, 2)
    assert.equal(dualSources[0].name, 'dual-audio - Audio 1.m4a')
    assert.equal(dualSources[1].name, 'dual-audio - Audio 2.m4a')
    assert.equal(dualSources[0].waveformData, null)
    assert.equal(waveformCalls, 0)

    const webmFile = await createOpusWebmFile('clip.webm')
    const webmCopy = await extractAudioTrackStreamCopy(webmFile, 0)
    assert.equal(webmCopy.status, 'ok')
    assert.equal(webmCopy.ext, '.webm')
    assert.equal(webmCopy.mimeType, 'audio/webm')

    assert.deepEqual(blockedUrls, [])
    assert.equal(getFFmpegFallback().isLoaded(), false)
  } finally {
    waveformSpy.mock.restore()
  }
})

test('normalizeAudioPacketForMux handles edts negative priming timestamps and non-monotonic packets for MP4 muxing', async () => {
  const clonePacket = (ts, dur, label = 'p') => ({
    timestamp: ts,
    duration: dur,
    label,
    clone(overrides) {
      return clonePacket(overrides.timestamp ?? ts, overrides.duration ?? dur, label)
    },
  })

  assert.equal(normalizeAudioPacketForMux(clonePacket(-0.02322, 0.02322), 0), null)
  const straddling = normalizeAudioPacketForMux(clonePacket(-0.0065, 0.02), 0)
  assert.equal(straddling.timestamp, 0)
  assert.equal(Math.abs(straddling.duration - 0.0135) < 1e-9, true)
  const outOfOrder = normalizeAudioPacketForMux(clonePacket(0.4, 0.02), 0.5)
  assert.equal(outOfOrder.timestamp, 0.5)

  // Real mediabunny Mp4OutputFormat rejects raw -0.02322s packets; normalized sequence succeeds cleanly.
  const asc = new Uint8Array([0x11, 0x90])
  const bytes = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c])
  const rawPackets = [
    new mb.EncodedPacket(bytes, 'key', -0.023219954648526078, 0.023219954648526078),
    new mb.EncodedPacket(bytes, 'key', 0, 0.023219954648526078),
    new mb.EncodedPacket(bytes, 'key', 0.023219954648526078, 0.023219954648526078),
  ]

  const out = new mb.Output({
    format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }),
    target: new mb.BufferTarget(),
  })
  const src = new mb.EncodedAudioPacketSource('aac')
  out.addAudioTrack(src)
  await out.start()
  let lastTs = 0
  let written = 0
  for (const pkt of rawPackets) {
    const norm = normalizeAudioPacketForMux(pkt, lastTs)
    if (!norm) continue
    await src.add(
      norm,
      written === 0 ? { decoderConfig: { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, description: asc } } : undefined,
    )
    lastTs = norm.timestamp
    written++
  }
  await out.finalize()
  assert.equal(written, 2)
  assert.equal(out.target.buffer.byteLength > 0, true)
})

test('separateAudio exposes reactive separatingClipIds, registers backgroundTasks, rejects reentry cleanly, and always releases locks', async () => {
  installUnpkgFetchTrap()
  const store = () => useProjectStore.getState()
  const baseFile = await createAacMp4File('episode-72m.mp4', 1)

  function createGatedFile(sourceFile) {
    let releaseGate
    let gatedOnce = false
    const gatePromise = new Promise((resolve) => {
      releaseGate = resolve
    })
    const proxy = new Proxy(sourceFile, {
      get(target, prop) {
        if (prop === 'slice') {
          return (...args) => {
            const sliceBlob = target.slice(...args)
            if (gatedOnce) return sliceBlob
            gatedOnce = true
            return {
              size: sliceBlob.size,
              type: sliceBlob.type,
              stream() {
                return new ReadableStream({
                  async start(controller) {
                    await gatePromise
                    const buf = await sliceBlob.arrayBuffer()
                    controller.enqueue(new Uint8Array(buf))
                    controller.close()
                  },
                })
              },
              async arrayBuffer() {
                await gatePromise
                return sliceBlob.arrayBuffer()
              },
              slice: (...innerArgs) => sliceBlob.slice(...innerArgs),
            }
          }
        }
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    return { proxy, release: () => releaseGate() }
  }

  const firstGate = createGatedFile(baseFile)
  const gatedFile = firstGate.proxy

  const project = store().project
  const videoTrack = {
    id: 'video-track-1',
    type: 'video',
    name: 'Video 1',
    muted: false,
    locked: false,
    hidden: false,
    solo: false,
    clips: [
      {
        id: 'clip-1',
        trackId: 'video-track-1',
        mediaId: 'media-1',
        startTime: 0,
        duration: 1,
        inPoint: 0,
        outPoint: 1,
        volume: 1,
        effects: [],
        audioEffects: [],
        keyframes: [],
      },
    ],
  }
  useProjectStore.setState({
    project: {
      ...project,
      mediaLibrary: {
        ingestPreset: 'proxy',
        items: [
          {
            id: 'media-1',
            name: 'episode-72m.mp4',
            type: 'video',
            fileHandle: null,
            blob: gatedFile,
            metadata: {
              duration: 1,
              width: 64,
              height: 64,
              frameRate: 30,
              codec: 'vp9',
              sampleRate: 48000,
              channels: 2,
              fileSize: baseFile.size,
              audioTrackCount: 1,
              hasVideo: true,
              hasAudio: true,
            },
            thumbnailUrl: null,
            waveformData: null,
          },
        ],
      },
      timeline: { ...project.timeline, tracks: [videoTrack] },
    },
  })

  const pendingSeparation = store().separateAudio('clip-1')
  assert.deepEqual(store().separatingClipIds, ['clip-1'])

  const activeTasks = backgroundTasks.getSnapshot().filter((task) => task.source === 'separate-audio' && task.status === 'running')
  assert.equal(activeTasks.length, 1)
  assert.equal(activeTasks[0].title, 'Separate Audio')

  const duplicateAttempt = await store().separateAudio('clip-1')
  assert.equal(duplicateAttempt.success, false)
  assert.equal(duplicateAttempt.error?.message, 'Audio separation is already in progress.')

  firstGate.release()
  const finished = await pendingSeparation
  assert.equal(finished.success, true)
  assert.deepEqual(store().separatingClipIds, [])

  const audioTrack = store().project.timeline.tracks.find((track) => track.type === 'audio')
  assert.notEqual(audioTrack, undefined)
  assert.equal(audioTrack.name, 'episode-72m - Audio 1')
  assert.equal(audioTrack.clips[0].metadata?.separatedFromClipId, 'clip-1')
  const updatedVideoClip = store().project.timeline.tracks[0].clips[0]
  assert.equal(updatedVideoClip.volume, 0)

  const alreadySeparated = await store().separateAudio('clip-1')
  assert.equal(alreadySeparated.success, false)
  assert.equal(alreadySeparated.error?.message, "This clip's audio has already been separated.")

  // Cancellation releases separatingClipIds cleanly.
  const secondGate = createGatedFile(baseFile)
  const latest = store().project
  useProjectStore.setState({
    project: {
      ...latest,
      mediaLibrary: {
        ...latest.mediaLibrary,
        items: latest.mediaLibrary.items.map((item) => (item.id === 'media-1' ? { ...item, id: 'media-cancel', blob: secondGate.proxy } : item)),
      },
      timeline: {
        ...latest.timeline,
        tracks: [
          {
            ...videoTrack,
            clips: [{ ...videoTrack.clips[0], id: 'clip-cancel', mediaId: 'media-cancel' }],
          },
        ],
      },
    },
  })
  const cancellingRun = store().separateAudio('clip-cancel')
  assert.deepEqual(store().separatingClipIds, ['clip-cancel'])
  const cancelTask = backgroundTasks.getSnapshot().find((task) => task.source === 'separate-audio' && task.status === 'running')
  assert.notEqual(cancelTask, undefined)
  backgroundTasks.cancel(cancelTask.id)
  secondGate.release()
  const cancelledResult = await cancellingRun
  assert.equal(cancelledResult.success, false)
  assert.equal(cancelledResult.error?.message, 'Audio separation was cancelled.')
  assert.deepEqual(store().separatingClipIds, [])
})

test('fetchCoreFile enforces per-attempt download timeout instead of hanging indefinitely', async () => {
  assert.equal(FFMPEG_DOWNLOAD_TIMEOUT_MS, 20000)
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener(
        'abort',
        () => reject(new DOMException('The operation was aborted', 'AbortError')),
        { once: true },
      )
    })

  const startedAt = Date.now()
  await assert.rejects(
    () => fetchCoreFile('ffmpeg-core.wasm', new AbortController().signal, 25),
    /FFmpeg download timed out after 25ms: ffmpeg-core\.wasm/,
  )
  assert.equal(Date.now() - startedAt < 5000, true)
})

test('brother audio decode paths (AudioEngine, loadAudioBuffer, native-analyze) stream PCM MP4 without touching unpkg.com', async () => {
  const blockedUrls = installUnpkgFetchTrap()
  globalThis.AudioContext = MockAudioContext

  const pcmFile = await createPcmMp4File('pcm-brother.mp4')
  const audioCtx = new MockAudioContext()

  const progressStages = []
  const loaded = await loadAudioBuffer(audioCtx, pcmFile, {
    onProgress: (p) => progressStages.push(p),
  })
  assert.notEqual(loaded, null)
  assert.equal(loaded.sampleRate, 48000)
  assert.equal(loaded.numberOfChannels, 2)
  assert.equal(progressStages.at(-1)?.progress, 1)

  const engine = new AudioEngine()
  const mediaItem = {
    id: 'pcm-media',
    name: pcmFile.name,
    type: 'video',
    fileHandle: null,
    blob: pcmFile,
    metadata: {
      duration: 0.25,
      width: 64,
      height: 64,
      frameRate: 30,
      codec: 'vp9',
      sampleRate: 48000,
      channels: 2,
      fileSize: pcmFile.size,
      audioTrackCount: 1,
      hasVideo: true,
      hasAudio: true,
    },
    thumbnailUrl: null,
    waveformData: null,
  }
  const engineBuffer = await engine.getAudioBuffer(mediaItem, audioCtx, 0)
  assert.notEqual(engineBuffer, null)
  assert.equal(engineBuffer.sampleRate, 48000)
  assert.equal(engineBuffer.numberOfChannels, 2)

  const project = {
    ...useProjectStore.getState().project,
    mediaLibrary: { ingestPreset: 'proxy', items: [mediaItem] },
  }
  const analyzed = await resolveAudioBufferForClipOrMedia(project, { mediaId: 'pcm-media' })
  assert.equal(analyzed.audioBuffer.sampleRate, 48000)
  assert.equal(analyzed.audioBuffer.numberOfChannels, 2)
  assert.deepEqual(blockedUrls, [])
})

test('zh-CN dictionary covers all separateAudio labels and errors cleanly without middle dots', () => {
  const keys = [
    'Separate Audio',
    'Separating audio…',
    'Could not separate audio',
    'Could not separate audio.',
    'Audio separation is already in progress.',
    "This clip's audio has already been separated.",
    'Unlock the video track before separating audio.',
    'The video or project changed during audio separation. Try again.',
    'Media has no audio to separate',
    'Relink the original video before separating its audio.',
    'This video has no recorded audio streams to separate.',
    'Audio separation was cancelled.',
  ]
  for (const key of keys) {
    assert.equal(Object.hasOwn(zh, key), true, `Missing zh translation for: ${key}`)
    const translated = translateZh(key)
    assert.notEqual(translated, key, `Translation must localize key: ${key}`)
    assert.equal(translated.includes('·'), false, `Unexpected middle dot in translation for ${key}: ${translated}`)
  }
})
