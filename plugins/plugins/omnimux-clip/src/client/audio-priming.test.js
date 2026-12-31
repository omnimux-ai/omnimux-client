import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import * as mb from 'mediabunny'

const clientDir = fileURLToPath(new URL('./', import.meta.url))
const require = createRequire(import.meta.url)

const built = await build({
  stdin: {
    contents: `
      export { getAacEncoderPriming, measureSignalDelay } from './openreel/core/export/audio-priming';
      export { applyMp4AudioTiming, readMp4AudioEditOffsetSeconds } from './openreel/core/export/mp4-audio-timing';
    `,
    resolveDir: clientDir,
    loader: 'ts',
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
})

const cjsModule = { exports: {} }
new Function('require', 'module', 'exports', built.outputFiles.at(0).text)(
  require,
  cjsModule,
  cjsModule.exports,
)

const {
  getAacEncoderPriming,
  applyMp4AudioTiming,
  readMp4AudioEditOffsetSeconds,
} = cjsModule.exports

const AAC_FRAME_SAMPLES = 1024
const PROBE_LENGTH = 16384

function makeFakeAudioBuffer(channels, length, sampleRate) {
  const data = Array.from({ length: channels }, () => new Float32Array(length))
  return {
    numberOfChannels: channels,
    length,
    sampleRate,
    getChannelData(index) {
      return data.at(index)
    },
    copyToChannel(source, index) {
      data.at(index).set(source)
    },
  }
}

function installOfflineAudioContext() {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'OfflineAudioContext')
  class FakeOfflineAudioContext {
    constructor(channels, length, sampleRate) {
      this.channels = channels
      this.length = length
      this.sampleRate = sampleRate
    }
    createBuffer(channels, length, sampleRate) {
      return makeFakeAudioBuffer(channels, length, sampleRate)
    }
  }
  Object.defineProperty(globalThis, 'OfflineAudioContext', {
    configurable: true,
    writable: true,
    value: FakeOfflineAudioContext,
  })
  return () => {
    if (previous) Object.defineProperty(globalThis, 'OfflineAudioContext', previous)
    else delete globalThis.OfflineAudioContext
  }
}

async function buildMp4WithAacPackets({
  sampleRate,
  channels = 2,
  totalFrames,
  muxPrimingSamples,
  fastStart = 'in-memory',
  includeVideo = false,
  videoDurationSec = 0,
}) {
  let capturedMoov = null
  const format = fastStart === false
    ? new mb.Mp4OutputFormat({
        fastStart: false,
        onMoov(bytes) {
          capturedMoov = bytes
        },
      })
    : new mb.Mp4OutputFormat({ fastStart })
  const target = new mb.BufferTarget()
  const output = new mb.Output({ format, target })
  const audioSource = new mb.EncodedAudioPacketSource('aac')
  output.addAudioTrack(audioSource)
  let videoSource = null
  if (includeVideo) {
    videoSource = new mb.EncodedVideoPacketSource('avc')
    output.addVideoTrack(videoSource)
  }
  await output.start()

  const asc = sampleRate === 44100 ? new Uint8Array([0x12, 0x10]) : new Uint8Array([0x11, 0x90])
  const rawFrame = new Uint8Array([0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c])
  const frameCount = Math.ceil((totalFrames + muxPrimingSamples) / AAC_FRAME_SAMPLES)
  for (let i = 0; i < frameCount; i++) {
    const timestamp = (i * AAC_FRAME_SAMPLES - muxPrimingSamples) / sampleRate
    const duration = AAC_FRAME_SAMPLES / sampleRate
    await audioSource.add(
      new mb.EncodedPacket(rawFrame, 'key', timestamp, duration),
      i === 0
        ? { decoderConfig: { codec: 'mp4a.40.2', sampleRate, numberOfChannels: channels, description: asc } }
        : undefined,
    )
  }
  audioSource.close()

  if (videoSource) {
    const avcDescription = new Uint8Array([
      1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0x00, 0x04, 0x67, 0x64, 0x00, 0x1f, 0x01, 0x00, 0x02, 0x68, 0xee,
    ])
    await videoSource.add(
      new mb.EncodedPacket(new Uint8Array([0, 0, 0, 2, 0x65, 0x88]), 'key', 0, videoDurationSec),
      { decoderConfig: { codec: 'avc1.64001f', codedWidth: 16, codedHeight: 16, description: avcDescription } },
    )
    videoSource.close()
  }

  await output.finalize()
  return { buffer: target.buffer, moov: capturedMoov }
}

function createProbeLibrary({ actualPrimingSamples, muxPrimingSamples }) {
  let encodedInput = null
  class ProbeAudioBufferSource {
    constructor() {}
    async add(buffer) {
      encodedInput = buffer
    }
    close() {}
  }
  class ProbeOutput {
    constructor({ target }) {
      this.target = target
    }
    addAudioTrack(source) {
      this.source = source
    }
    async start() {}
    async finalize() {
      const builtMp4 = await buildMp4WithAacPackets({
        sampleRate: encodedInput.sampleRate,
        channels: encodedInput.numberOfChannels,
        totalFrames: encodedInput.length,
        muxPrimingSamples,
      })
      this.target.buffer = builtMp4.buffer
    }
    async cancel() {}
  }
  class ProbeAudioSampleSink {
    constructor(track) {
      this.track = track
    }
    async *samples() {
      const sampleRate = encodedInput.sampleRate
      const source = encodedInput.getChannelData(0)
      const totalRawSamples = Math.ceil((encodedInput.length + actualPrimingSamples) / AAC_FRAME_SAMPLES) * AAC_FRAME_SAMPLES
      const rawPcm = new Float32Array(totalRawSamples)
      rawPcm.set(source, actualPrimingSamples)
      for (let rawOffset = 0; rawOffset < totalRawSamples; rawOffset += AAC_FRAME_SAMPLES) {
        const chunk = rawPcm.subarray(rawOffset, rawOffset + AAC_FRAME_SAMPLES)
        const timestamp = (rawOffset - muxPrimingSamples) / sampleRate
        yield {
          timestamp,
          toAudioBuffer() {
            return {
              sampleRate,
              length: chunk.length,
              getChannelData() {
                return chunk
              },
            }
          },
          close() {},
        }
      }
    }
  }
  return {
    Output: ProbeOutput,
    BufferTarget: mb.BufferTarget,
    Mp4OutputFormat: mb.Mp4OutputFormat,
    AudioBufferSource: ProbeAudioBufferSource,
    Input: mb.Input,
    BufferSource: mb.BufferSource,
    ALL_FORMATS: mb.ALL_FORMATS,
    AudioSampleSink: ProbeAudioSampleSink,
  }
}

function makeBox(type, payloads) {
  const size = 8 + payloads.reduce((sum, item) => sum + item.length, 0)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  view.setUint32(0, size)
  out.set(new TextEncoder().encode(type), 4)
  let offset = 8
  for (const part of payloads) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function readChildren(boxBytes) {
  const result = []
  const view = new DataView(boxBytes.buffer, boxBytes.byteOffset, boxBytes.byteLength)
  const decoder = new TextDecoder()
  for (let offset = 8; offset < boxBytes.length;) {
    const size = view.getUint32(offset)
    result.push({
      type: decoder.decode(boxBytes.subarray(offset + 4, offset + 8)),
      bytes: boxBytes.slice(offset, offset + size),
    })
    offset += size
  }
  return result
}

function patchAudioTrackEdts(moovBytes, makeEdtsBoxes) {
  const decoder = new TextDecoder()
  const movieChildren = readChildren(moovBytes).map((child) => {
    if (child.type !== 'trak') return child.bytes
    const trackChildren = readChildren(child.bytes)
    const mdia = trackChildren.find((item) => item.type === 'mdia')
    const hdlr = mdia ? readChildren(mdia.bytes).find((item) => item.type === 'hdlr') : null
    if (!hdlr || decoder.decode(hdlr.bytes.subarray(16, 20)) !== 'soun') return child.bytes
    const withoutEdts = trackChildren.filter((item) => item.type !== 'edts').map((item) => item.bytes)
    const replacement = makeEdtsBoxes()
    return makeBox('trak', withoutEdts.concat(replacement))
  })
  return makeBox('moov', movieChildren)
}

function wrapMoovInMp4(moovBytes) {
  const ftyp = makeBox('ftyp', [
    new TextEncoder().encode('isom'),
    new Uint8Array([0, 0, 0, 0]),
    new TextEncoder().encode('isom'),
  ])
  const out = new Uint8Array(ftyp.length + moovBytes.length)
  out.set(ftyp, 0)
  out.set(moovBytes, ftyp.length)
  return out
}

function readAudioElstSummary(moovBytes) {
  const decoder = new TextDecoder()
  for (const child of readChildren(moovBytes)) {
    if (child.type !== 'trak') continue
    const trackChildren = readChildren(child.bytes)
    const mdia = trackChildren.find((item) => item.type === 'mdia')
    const hdlr = mdia ? readChildren(mdia.bytes).find((item) => item.type === 'hdlr') : null
    if (!hdlr || decoder.decode(hdlr.bytes.subarray(16, 20)) !== 'soun') continue
    const edtsBoxes = trackChildren.filter((item) => item.type === 'edts')
    const tkhd = trackChildren.find((item) => item.type === 'tkhd')
    const elst = edtsBoxes.length === 1 ? readChildren(edtsBoxes.at(0).bytes).find((item) => item.type === 'elst') : null
    if (!elst) return { edtsCount: edtsBoxes.length, elst: null, tkhdDuration: null }
    const elstView = new DataView(elst.bytes.buffer, elst.bytes.byteOffset, elst.bytes.byteLength)
    const version = elst.bytes.at(8)
    const entryCount = elstView.getUint32(12)
    const segmentDuration = version === 1 ? Number(elstView.getBigUint64(16)) : elstView.getUint32(16)
    const mediaTime = version === 1 ? Number(elstView.getBigInt64(24)) : elstView.getInt32(20)
    const tkhdView = new DataView(tkhd.bytes.buffer, tkhd.bytes.byteOffset, tkhd.bytes.byteLength)
    const tkhdDuration = tkhd.bytes.at(8) === 1 ? Number(tkhdView.getBigUint64(36)) : tkhdView.getUint32(28)
    return { edtsCount: edtsBoxes.length, elst: { version, entryCount, segmentDuration, mediaTime }, tkhdDuration }
  }
  return null
}

function readMovieHeader(moovBytes) {
  const mvhd = readChildren(moovBytes).find((item) => item.type === 'mvhd')
  const mvhdView = new DataView(mvhd.bytes.buffer, mvhd.bytes.byteOffset, mvhd.bytes.byteLength)
  const isV1 = mvhd.bytes.at(8) === 1
  return {
    timescale: mvhdView.getUint32(isV1 ? 28 : 20),
    duration: isV1 ? Number(mvhdView.getBigUint64(32)) : mvhdView.getUint32(24),
  }
}

test('getAacEncoderPriming measures true priming across mediabunny edit-list offsets without exceeding sample window', async () => {
  const restore = installOfflineAudioContext()
  try {
    const cases = [
      { sampleRate: 48000, channels: 2, bitrate: 192000, muxPrimingSamples: 2112, actualPrimingSamples: 2112 },
      { sampleRate: 48000, channels: 2, bitrate: 128000, muxPrimingSamples: 1024, actualPrimingSamples: 2112 },
      { sampleRate: 44100, channels: 2, bitrate: 160000, muxPrimingSamples: 2112, actualPrimingSamples: 1024 },
      { sampleRate: 48000, channels: 1, bitrate: 96000, muxPrimingSamples: 3136, actualPrimingSamples: 3136 },
      { sampleRate: 48000, channels: 2, bitrate: 256000, muxPrimingSamples: 0, actualPrimingSamples: 2112 },
    ]
    for (const item of cases) {
      const lib = createProbeLibrary({
        actualPrimingSamples: item.actualPrimingSamples,
        muxPrimingSamples: item.muxPrimingSamples,
      })
      const measured = await getAacEncoderPriming(lib, {
        sampleRate: item.sampleRate,
        channels: item.channels,
        bitrate: item.bitrate,
      })
      assert.equal(
        measured,
        item.actualPrimingSamples,
        `expected priming=${item.actualPrimingSamples} for rate=${item.sampleRate} mux=${item.muxPrimingSamples}`,
      )
    }
  } finally {
    restore()
  }
})

test('getAacEncoderPriming still rejects samples genuinely outside the probe window', async () => {
  const restore = installOfflineAudioContext()
  try {
    const lib = createProbeLibrary({ actualPrimingSamples: 9000, muxPrimingSamples: 2112 })
    await assert.rejects(
      () => getAacEncoderPriming(lib, { sampleRate: 48000, channels: 2, bitrate: 320000 }),
      /Audio timing probe exceeded its sample window\./,
    )
  } finally {
    restore()
  }
})

test('applyMp4AudioTiming replaces single mediabunny v0/v1 edit list in place and trims priming and tail padding', async () => {
  const sampleRate = 48000
  const audioFrames = 460800 // 9.6s at 48kHz
  const { moov } = await buildMp4WithAacPackets({
    sampleRate,
    channels: 2,
    totalFrames: audioFrames,
    muxPrimingSamples: 2112,
    fastStart: false,
    includeVideo: true,
    videoDurationSec: 9.6,
  })

  const before = readAudioElstSummary(moov)
  assert.equal(before.edtsCount, 1)
  assert.equal(before.elst.mediaTime, 2112)
  const movieHeader = readMovieHeader(moov)
  const expectedDuration = Math.round((audioFrames / sampleRate) * movieHeader.timescale)

  // Replace v0 edit list emitted by mediabunny@1.66.8
  const updatedFromV0 = applyMp4AudioTiming(moov, 1024, sampleRate, audioFrames)
  const afterV0 = readAudioElstSummary(updatedFromV0)
  assert.equal(afterV0.edtsCount, 1)
  assert.equal(afterV0.elst.version, 1)
  assert.equal(afterV0.elst.entryCount, 1)
  assert.equal(afterV0.elst.mediaTime, 1024)
  assert.equal(afterV0.elst.segmentDuration, expectedDuration)
  assert.equal(afterV0.tkhdDuration, expectedDuration)
  assert.equal(readMovieHeader(updatedFromV0).duration, expectedDuration)

  // Replace v1 edit list cleanly (idempotent)
  const updatedFromV1 = applyMp4AudioTiming(updatedFromV0, 2112, sampleRate, audioFrames)
  const afterV1 = readAudioElstSummary(updatedFromV1)
  assert.equal(afterV1.edtsCount, 1)
  assert.equal(afterV1.elst.mediaTime, 2112)
  assert.equal(afterV1.elst.segmentDuration, expectedDuration)

  // Legacy MP4 without edts still gets one appended
  const legacyMoov = patchAudioTrackEdts(moov, () => [])
  const updatedFromNone = applyMp4AudioTiming(legacyMoov, 2048, sampleRate, audioFrames)
  const afterNone = readAudioElstSummary(updatedFromNone)
  assert.equal(afterNone.edtsCount, 1)
  assert.equal(afterNone.elst.mediaTime, 2048)
  assert.equal(afterNone.elst.segmentDuration, expectedDuration)
  assert.equal(readMp4AudioEditOffsetSeconds(wrapMoovInMp4(updatedFromNone)), 2048 / sampleRate)

  // Verify real mediabunny demuxer reads back negative packet timestamp matching both raw and patched edit lists
  const { buffer: rawMp4, moov: rawMoov } = await buildMp4WithAacPackets({
    sampleRate,
    channels: 2,
    totalFrames: audioFrames,
    muxPrimingSamples: 2112,
    fastStart: false,
  })
  const input = new mb.Input({ source: new mb.BufferSource(rawMp4), formats: mb.ALL_FORMATS })
  try {
    const track = await input.getPrimaryAudioTrack()
    const firstPacket = await new mb.EncodedPacketSink(track).getFirstPacket()
    assert.equal(Math.round(firstPacket.timestamp * sampleRate), -2112)
  } finally {
    input.dispose()
  }
  assert.equal(readMp4AudioEditOffsetSeconds(new Uint8Array(rawMp4)), 2112 / sampleRate)

  const patchedMoov = applyMp4AudioTiming(rawMoov, 1024, sampleRate, audioFrames)
  const rawBytes = new Uint8Array(rawMp4)
  const moovOffset = rawBytes.length - rawMoov.length
  const patchedMp4 = new Uint8Array(moovOffset + patchedMoov.length)
  patchedMp4.set(rawBytes.subarray(0, moovOffset), 0)
  patchedMp4.set(patchedMoov, moovOffset)
  const patchedInput = new mb.Input({ source: new mb.BufferSource(patchedMp4), formats: mb.ALL_FORMATS })
  try {
    const track = await patchedInput.getPrimaryAudioTrack()
    const firstPacket = await new mb.EncodedPacketSink(track).getFirstPacket()
    assert.equal(Math.round(firstPacket.timestamp * sampleRate), -1024)
  } finally {
    patchedInput.dispose()
  }
  assert.equal(readMp4AudioEditOffsetSeconds(patchedMp4), 1024 / sampleRate)
})

test('applyMp4AudioTiming and readMp4AudioEditOffsetSeconds fail closed on unsupported edit lists', async () => {
  const { moov } = await buildMp4WithAacPackets({
    sampleRate: 48000,
    totalFrames: PROBE_LENGTH,
    muxPrimingSamples: 2112,
    fastStart: false,
  })

  // Empty edit (mediaTime = -1)
  const emptyEditPayload = new Uint8Array(20)
  const emptyView = new DataView(emptyEditPayload.buffer)
  emptyView.setUint32(4, 1)
  emptyView.setUint32(8, 100)
  emptyView.setInt32(12, -1)
  emptyView.setInt32(16, 0x00010000)
  const withEmptyEdit = patchAudioTrackEdts(moov, () => [makeBox('edts', [makeBox('elst', [emptyEditPayload])])])
  assert.throws(() => applyMp4AudioTiming(withEmptyEdit, 2112, 48000, PROBE_LENGTH), /already contains an edit list/)
  assert.throws(() => readMp4AudioEditOffsetSeconds(wrapMoovInMp4(withEmptyEdit)), /Unsupported MP4 audio edit list/)

  // Non-1.0 media rate
  const badRatePayload = new Uint8Array(20)
  const rateView = new DataView(badRatePayload.buffer)
  rateView.setUint32(4, 1)
  rateView.setUint32(8, 100)
  rateView.setInt32(12, 2112)
  rateView.setInt32(16, 0x00020000)
  const withBadRate = patchAudioTrackEdts(moov, () => [makeBox('edts', [makeBox('elst', [badRatePayload])])])
  assert.throws(() => applyMp4AudioTiming(withBadRate, 2112, 48000, PROBE_LENGTH), /already contains an edit list/)
  assert.throws(() => readMp4AudioEditOffsetSeconds(wrapMoovInMp4(withBadRate)), /Unsupported MP4 audio edit list/)

  // Multiple entries
  const multiEntryPayload = new Uint8Array(32)
  const multiView = new DataView(multiEntryPayload.buffer)
  multiView.setUint32(4, 2)
  multiView.setUint32(8, 100)
  multiView.setInt32(12, -1)
  multiView.setInt32(16, 0x00010000)
  multiView.setUint32(20, 500)
  multiView.setInt32(24, 0)
  multiView.setInt32(28, 0x00010000)
  const withMultiEntry = patchAudioTrackEdts(moov, () => [makeBox('edts', [makeBox('elst', [multiEntryPayload])])])
  assert.throws(() => applyMp4AudioTiming(withMultiEntry, 2112, 48000, PROBE_LENGTH), /already contains an edit list/)
  assert.throws(() => readMp4AudioEditOffsetSeconds(wrapMoovInMp4(withMultiEntry)), /Unsupported MP4 audio edit list/)

  // Duplicate edts boxes
  const singlePayload = new Uint8Array(20)
  const singleView = new DataView(singlePayload.buffer)
  singleView.setUint32(4, 1)
  singleView.setUint32(8, 100)
  singleView.setInt32(12, 2112)
  singleView.setInt32(16, 0x00010000)
  const edtsBox = makeBox('edts', [makeBox('elst', [singlePayload])])
  const withDuplicateEdts = patchAudioTrackEdts(moov, () => [edtsBox, edtsBox])
  assert.throws(() => applyMp4AudioTiming(withDuplicateEdts, 2112, 48000, PROBE_LENGTH), /already contains an edit list/)
  assert.throws(() => readMp4AudioEditOffsetSeconds(wrapMoovInMp4(withDuplicateEdts)), /Unsupported MP4 audio edit list/)
})

test('readMp4AudioEditOffsetSeconds returns 0 when moov has no edit list and handles extended mdat size', async () => {
  const { moov } = await buildMp4WithAacPackets({
    sampleRate: 48000,
    totalFrames: PROBE_LENGTH,
    muxPrimingSamples: 0,
    fastStart: false,
  })
  assert.equal(readMp4AudioEditOffsetSeconds(wrapMoovInMp4(moov)), 0)

  const ftyp = makeBox('ftyp', [
    new TextEncoder().encode('isom'),
    new Uint8Array([0, 0, 0, 0]),
    new TextEncoder().encode('isom'),
  ])
  const mdatExt = new Uint8Array(20)
  const mdatView = new DataView(mdatExt.buffer)
  mdatView.setUint32(0, 1) // largesize marker
  mdatExt.set(new TextEncoder().encode('mdat'), 4)
  mdatView.setBigUint64(8, 20n)
  const { moov: primingMoov } = await buildMp4WithAacPackets({
    sampleRate: 48000,
    totalFrames: PROBE_LENGTH,
    muxPrimingSamples: 2112,
    fastStart: false,
  })
  const fullMp4 = new Uint8Array(ftyp.length + mdatExt.length + primingMoov.length)
  fullMp4.set(ftyp, 0)
  fullMp4.set(mdatExt, ftyp.length)
  fullMp4.set(primingMoov, ftyp.length + mdatExt.length)
  assert.equal(readMp4AudioEditOffsetSeconds(fullMp4), 2112 / 48000)
})
