import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const directory = new URL('./', import.meta.url).pathname
const vendor = new URL('./openreel/', import.meta.url).pathname
const bundleDir = mkdtempSync(join(tmpdir(), 'clip-webgpu-preview-unit-'))
const outfile = join(bundleDir, 'bundle.mjs')

await build({
  stdin: {
    contents: `
      export { WebGPURenderer } from './openreel/core/video/webgpu-renderer-impl.ts';
      export { WebGPUEffectsProcessor } from './openreel/core/video/webgpu-effects-processor.ts';
      export { createTransformMatrix } from './openreel/core/video/shaders/index.ts';
      export { syncRendererDimensions } from './openreel/web/components/editor/preview/renderer-resize.ts';
      export { PlaybackFrameCursor } from './openreel/web/components/editor/preview/playback-frame-cursor.ts';
    `,
    resolveDir: directory,
    loader: 'ts',
  },
  bundle: true,
  outfile,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  alias: {
    '@openreel/core': `${vendor}core`,
    '@openreel/ui': `${vendor}ui`,
    '@openreel/agent': `${vendor}agent`,
    '@openreel/creation-schema': `${vendor}creation-schema`,
  },
  loader: { '.wgsl': 'text', '.css': 'empty', '.svg': 'dataurl', '.wasm': 'dataurl' },
  define: { 'import.meta.env': '{}' },
})

const {
  WebGPURenderer,
  WebGPUEffectsProcessor,
  createTransformMatrix,
  syncRendererDimensions,
  PlaybackFrameCursor,
} = await import(pathToFileURL(outfile).href)

after(() => {
  rmSync(bundleDir, { recursive: true, force: true })
})

/**
 * Deferred-submit fake GPUDevice reproducing real WebGPU ordering:
 * - queue.writeBuffer() updates buffer contents immediately.
 * - renderPass.draw() / computePass.dispatchWorkgroups() record ONLY buffer
 *   references without snapshotting contents.
 * - queue.submit() snapshots each recorded draw/dispatch's bound buffer bytes,
 *   so reusing one uniform buffer across passes/draws overwrites earlier ones.
 */
function createDeferredSubmitGpuDevice() {
  const createdBuffers = []
  const submittedDraws = []
  const submittedDispatches = []
  let textureId = 0

  function makeTexture(desc = {}) {
    const tex = {
      id: ++textureId,
      label: desc.label ?? `tex-${textureId}`,
      size: desc.size ?? { width: 1, height: 1 },
      destroyed: false,
      createView() {
        return { texture: tex }
      },
      destroy() {
        tex.destroyed = true
      },
    }
    return tex
  }

  function makeBuffer(desc = {}) {
    const buf = {
      label: desc.label ?? 'buf',
      size: desc.size ?? 0,
      usage: desc.usage ?? 0,
      bytes: new Uint8Array(desc.size ?? 0),
      destroyed: false,
      destroy() {
        buf.destroyed = true
      },
      async mapAsync() {},
      getMappedRange() {
        return buf.bytes.buffer
      },
      unmap() {},
    }
    createdBuffers.push(buf)
    return buf
  }

  const copyToBufferCalls = []
  const createdPipelines = []

  const device = {
    lost: new Promise(() => {}),
    createTexture: (desc) => makeTexture(desc),
    createBuffer: (desc) => makeBuffer(desc),
    createSampler: () => ({}),
    createShaderModule: (desc) => ({ label: desc?.label }),
    createBindGroupLayout: (desc) => ({ label: desc?.label, entries: desc?.entries ?? [] }),
    createPipelineLayout: () => ({}),
    createRenderPipeline: (desc) => {
      const pipeline = { label: desc?.label, fragment: desc?.fragment }
      createdPipelines.push(pipeline)
      return pipeline
    },
    createComputePipeline: (desc) => ({ label: desc?.label }),
    createBindGroup: (desc) => ({ label: desc?.label, entries: desc?.entries ?? [] }),
    createCommandEncoder: () => {
      const pendingDraws = []
      const pendingDispatches = []
      return {
        copyTextureToTexture() {},
        copyTextureToBuffer(...args) {
          copyToBufferCalls.push(args)
        },
        beginRenderPass(desc) {
          let pipeline = null
          const groups = new Map()
          return {
            label: desc?.label,
            setPipeline(p) {
              pipeline = p
            },
            setBindGroup(slot, bg) {
              groups.set(slot, bg)
            },
            draw(count) {
              const g0 = groups.get(0)
              const g1 = groups.get(1)
              const uniformBuf = g0?.entries?.find((e) => e.binding === 0)?.resource?.buffer ?? null
              const texView = g1?.entries?.find((e) => e.binding === 1)?.resource ?? null
              pendingDraws.push({
                passLabel: desc?.label ?? '',
                pipelineLabel: pipeline?.label ?? '',
                vertexCount: count,
                uniformBuf,
                textureId: texView?.texture?.id ?? null,
              })
            },
            end() {},
          }
        },
        beginComputePass(desc) {
          let pipeline = null
          const groups = new Map()
          return {
            label: desc?.label,
            setPipeline(p) {
              pipeline = p
            },
            setBindGroup(slot, bg) {
              groups.set(slot, bg)
            },
            dispatchWorkgroups() {
              const g0 = groups.get(0)
              const uniformBuf = g0?.entries?.find((e) => e.binding === 2)?.resource?.buffer ?? null
              pendingDispatches.push({
                passLabel: desc?.label ?? '',
                pipelineLabel: pipeline?.label ?? '',
                uniformBuf,
              })
            },
            end() {},
          }
        },
        finish() {
          return { pendingDraws, pendingDispatches }
        },
      }
    },
    queue: {
      writeBuffer(buffer, offset, data) {
        const view = ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data)
        buffer.bytes.set(view.subarray(0, Math.min(view.byteLength, buffer.bytes.byteLength - offset)), offset)
      },
      copyExternalImageToTexture() {},
      submit(commandBuffers) {
        for (const cmd of commandBuffers) {
          for (const d of cmd.pendingDraws ?? []) {
            submittedDraws.push({
              ...d,
              snapshot: d.uniformBuf ? new Float32Array(d.uniformBuf.bytes.slice().buffer) : null,
            })
          }
          for (const c of cmd.pendingDispatches ?? []) {
            submittedDispatches.push({
              ...c,
              snapshot: c.uniformBuf ? new Float32Array(c.uniformBuf.bytes.slice().buffer) : null,
            })
          }
        }
      },
    },
    destroy() {},
  }

  return { device, createdBuffers, submittedDraws, submittedDispatches, copyToBufferCalls, createdPipelines }
}

function installWebGpuGlobals() {
  const prevNavigator = globalThis.navigator
  const prevImageData = globalThis.ImageData
  const prevCreateImageBitmap = globalThis.createImageBitmap
  const prevOffscreenCanvas = globalThis.OffscreenCanvas
  const prevTextureUsage = globalThis.GPUTextureUsage
  const prevBufferUsage = globalThis.GPUBufferUsage
  const prevShaderStage = globalThis.GPUShaderStage

  globalThis.GPUTextureUsage = {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  }
  globalThis.GPUBufferUsage = {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    UNIFORM: 64,
  }
  globalThis.GPUShaderStage = {
    VERTEX: 1,
    FRAGMENT: 2,
    COMPUTE: 4,
  }

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      gpu: {
        getPreferredCanvasFormat: () => 'bgra8unorm',
      },
    },
  })
  globalThis.ImageData = class FakeImageData {
    constructor(data, width, height) {
      this.data = data
      this.width = width
      this.height = height
    }
  }
  globalThis.createImageBitmap = async (data) => ({ width: data.width, height: data.height, close() {} })
  globalThis.OffscreenCanvas = class FakeOffscreenCanvas {
    constructor(width, height) {
      this.width = width
      this.height = height
      this.transferCount = 0
    }
    getContext() {
      return {
        configure() {},
        getCurrentTexture: () => ({ createView: () => ({}) }),
      }
    }
    transferToImageBitmap() {
      this.transferCount++
      return { width: this.width, height: this.height, transferred: true, close() {} }
    }
  }

  return () => {
    if (prevNavigator === undefined) delete globalThis.navigator
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator })
    if (prevImageData === undefined) delete globalThis.ImageData
    else globalThis.ImageData = prevImageData
    if (prevCreateImageBitmap === undefined) delete globalThis.createImageBitmap
    else globalThis.createImageBitmap = prevCreateImageBitmap
    if (prevOffscreenCanvas === undefined) delete globalThis.OffscreenCanvas
    else globalThis.OffscreenCanvas = prevOffscreenCanvas
    if (prevTextureUsage === undefined) delete globalThis.GPUTextureUsage
    else globalThis.GPUTextureUsage = prevTextureUsage
    if (prevBufferUsage === undefined) delete globalThis.GPUBufferUsage
    else globalThis.GPUBufferUsage = prevBufferUsage
    if (prevShaderStage === undefined) delete globalThis.GPUShaderStage
    else globalThis.GPUShaderStage = prevShaderStage
  }
}

function createInitializedRenderer(width, height, gpu) {
  const canvas = new globalThis.OffscreenCanvas(width, height)
  const renderer = new WebGPURenderer({ canvas, width, height })
  renderer.device = gpu.device
  renderer.context = canvas.getContext('webgpu')
  renderer.createFrameBuffers()
  renderer.createBindGroupLayouts()
  renderer.createUniformBuffers()
  renderer.createTextureSampler()
  renderer.compositePipeline = gpu.device.createRenderPipeline({ label: 'Composite Pipeline' })
  renderer.transformPipeline = gpu.device.createRenderPipeline({ label: 'Transform Pipeline' })
  renderer.borderRadiusPipeline = gpu.device.createRenderPipeline({ label: 'Border Radius Pipeline' })
  return renderer
}

describe('WebGPURenderer multi-layer uniform isolation', () => {
  it('preserves each layer matrix and opacity at queue.submit() time for transform, borderRadius, and mixed stacks', async () => {
    const restore = installWebGpuGlobals()
    try {
      const gpu = createDeferredSubmitGpuDevice()
      const W = 1080
      const H = 1920
      const renderer = createInitializedRenderer(W, H, gpu)

      const layerSpecs = [
        // Real portrait template stack: host (full), photo (bottom-left), PiP (top-left), overlay (full)
        { x: 0, y: 0, sx: 1, sy: 1, op: 1, r: 0 },
        { x: -362, y: 424, sx: 0.202, sy: 0.202, op: 0.9, r: 0 },
        { x: -372.5, y: -628, sx: 0.225, sy: 0.225, op: 0.85, r: 12 },
        { x: 120, y: -240, sx: 0.35, sy: 0.35, op: 0.7, r: 24 },
        { x: 0, y: 0, sx: 1, sy: 1, op: 1, r: 0 },
      ]

      for (const layerCount of [2, 3, 5]) {
        gpu.submittedDraws.length = 0
        const subset = layerSpecs.slice(0, layerCount)
        renderer.beginFrame()
        for (const s of subset) {
          const texture = gpu.device.createTexture({ size: { width: 720, height: 1280 } })
          renderer.renderLayer({
            texture,
            transform: {
              position: { x: s.x, y: s.y },
              scale: { x: s.sx, y: s.sy },
              rotation: 0,
              anchor: { x: 0.5, y: 0.5 },
              opacity: s.op,
            },
            effects: [],
            opacity: 1,
            borderRadius: s.r,
            pixelAspect: 1,
          })
        }
        await renderer.endFrame()

        const frameDraws = gpu.submittedDraws.filter((d) => d.passLabel === 'Frame Buffer Render Pass')
        assert.equal(frameDraws.length, subset.length)

        const transformBufs = new Set()
        const borderBufs = new Set()
        subset.forEach((s, i) => {
          const draw = frameDraws[i]
          const expected = createTransformMatrix(
            { x: s.x, y: s.y },
            { x: s.sx, y: s.sy },
            0,
            { x: 0.5, y: 0.5 },
            W,
            H,
            1,
          )
          assert.ok(draw.snapshot, `layer ${i} snapshot missing`)
          for (const k of [0, 5, 12, 13]) {
            assert.ok(
              Math.abs(draw.snapshot[k] - expected[k]) < 1e-5,
              `layer ${i} matrix[${k}] expected ${expected[k]}, got ${draw.snapshot[k]}`,
            )
          }
          assert.ok(
            Math.abs(draw.snapshot[16] - s.op) < 1e-5,
            `layer ${i} opacity expected ${s.op}, got ${draw.snapshot[16]}`,
          )
          if (s.r > 0) {
            assert.ok(!borderBufs.has(draw.uniformBuf), `border-radius layer ${i} reused a uniform buffer`)
            borderBufs.add(draw.uniformBuf)
          } else {
            assert.ok(!transformBufs.has(draw.uniformBuf), `transform layer ${i} reused a uniform buffer`)
            transformBufs.add(draw.uniformBuf)
          }
        })
      }

      const uniformBuffersBeforeDestroy = gpu.createdBuffers.filter((b) =>
        b.label.includes('Uniform Buffer'),
      )
      assert.ok(uniformBuffersBeforeDestroy.length >= 6)
      renderer.destroy()
      for (const buf of uniformBuffersBeforeDestroy) {
        assert.equal(buf.destroyed, true, `buffer ${buf.label} leaked on destroy()`)
      }
    } finally {
      restore()
    }
  })
})

describe('WebGPUEffectsProcessor blur uniform isolation (sibling path)', () => {
  it('keeps horizontal (1,0) and vertical (0,1) blur directions distinct at queue.submit() time', async () => {
    const restore = installWebGpuGlobals()
    try {
      const gpu = createDeferredSubmitGpuDevice()
      const processor = new WebGPUEffectsProcessor({ device: gpu.device, width: 320, height: 180 })
      await processor.initialize()

      const inputTex = gpu.device.createTexture({ size: { width: 320, height: 180 } })
      processor.processEffects(inputTex, [
        { id: 'b1', type: 'blur', enabled: true, params: { radius: 8 } },
      ])

      const blurDispatches = gpu.submittedDispatches.filter((d) =>
        d.passLabel.startsWith('Blur Compute Pass'),
      )
      assert.equal(blurDispatches.length, 2)
      assert.notEqual(
        blurDispatches[0].uniformBuf,
        blurDispatches[1].uniformBuf,
        'horizontal and vertical blur passes must not share one uniform buffer',
      )
      assert.deepEqual(
        [blurDispatches[0].snapshot[2], blurDispatches[0].snapshot[3]],
        [1, 0],
        'horizontal pass direction was overwritten',
      )
      assert.deepEqual(
        [blurDispatches[1].snapshot[2], blurDispatches[1].snapshot[3]],
        [0, 1],
        'vertical pass direction mismatch',
      )

      const blurBuffers = gpu.createdBuffers.filter((b) => b.label.includes('Blur Uniform Buffer'))
      assert.equal(blurBuffers.length, 2)
      processor.dispose()
      for (const buf of blurBuffers) {
        assert.equal(buf.destroyed, true, `${buf.label} leaked on dispose()`)
      }
    } finally {
      restore()
    }
  })
})

describe('syncRendererDimensions and WebGPURenderer.resize', () => {
  it('resizes when tracked renderer size differs from target even if DOM canvas already matches target', () => {
    const calls = []
    const renderer = { resize: (w, h) => calls.push([w, h]) }
    const domCanvas = { width: 1080, height: 1920 }

    // Initial renderer created at 1920x1080 while DOM canvas is already 1080x1920
    let size = syncRendererDimensions(renderer, { width: 1920, height: 1080 }, domCanvas.width, domCanvas.height)
    assert.deepEqual(calls, [[1080, 1920]])
    assert.deepEqual(size, { width: 1080, height: 1920 })

    // Repeated identical size is a no-op
    size = syncRendererDimensions(renderer, size, 1080, 1920)
    assert.deepEqual(calls, [[1080, 1920]])

    // Switch back to 4K half-res then portrait
    size = syncRendererDimensions(renderer, size, 1920, 1080)
    assert.deepEqual(size, { width: 1920, height: 1080 })
    // Async init / recreateDevice race (unknown current size -> null) forces sync
    size = syncRendererDimensions(renderer, null, 1080, 1920)
    assert.deepEqual(calls, [[1080, 1920], [1920, 1080], [1080, 1920]])

    // Invalid dimensions or missing renderer are ignored safely
    assert.deepEqual(syncRendererDimensions(null, size, 640, 360), size)
    assert.deepEqual(syncRendererDimensions(renderer, size, 0, 360), size)
    assert.equal(calls.length, 3)
  })

  it('skips frameBuffer recreation in WebGPURenderer.resize when dimensions are unchanged and recreates when changed', () => {
    const restore = installWebGpuGlobals()
    try {
      const gpu = createDeferredSubmitGpuDevice()
      const renderer = createInitializedRenderer(1920, 1080, gpu)
      const initialBuffers = [...renderer.frameBuffers]
      assert.equal(initialBuffers.length, 2)

      // Same size -> no recreation
      renderer.resize(1920, 1080)
      assert.equal(renderer.frameBuffers[0], initialBuffers[0])
      assert.equal(initialBuffers[0].destroyed, false)

      // Changed size -> old frameBuffers destroyed and new ones sized to 1080x1920
      renderer.resize(1080, 1920)
      assert.equal(initialBuffers[0].destroyed, true)
      assert.equal(initialBuffers[1].destroyed, true)
      assert.deepEqual(renderer.frameBuffers[0].size, { width: 1080, height: 1920 })

      renderer.destroy()
    } finally {
      restore()
    }
  })

  it('presents via transferToImageBitmap with zero MAP_READ readback and keeps composite pass unblended', async () => {
    const restore = installWebGpuGlobals()
    try {
      const gpu = createDeferredSubmitGpuDevice()
      const renderer = createInitializedRenderer(1080, 1920, gpu)
      await renderer.createCompositePipeline('bgra8unorm')
      await renderer.createTransformPipeline('rgba8unorm')
      await renderer.createBorderRadiusPipeline('rgba8unorm')

      const composite = gpu.createdPipelines.find((p) => p.label === 'Composite Pipeline' && p.fragment)
      const transform = gpu.createdPipelines.find((p) => p.label === 'Transform Pipeline' && p.fragment)
      const borderRadius = gpu.createdPipelines.find((p) => p.label === 'Border Radius Pipeline' && p.fragment)
      assert.ok(composite, 'composite pipeline must be created')
      assert.equal(composite.fragment.targets[0].blend, undefined, 'present pass must not double-blend premultiplied framebuffer')
      assert.ok(transform?.fragment?.targets?.[0]?.blend, 'transform pipeline must keep layer alpha blending')
      assert.ok(borderRadius?.fragment?.targets?.[0]?.blend, 'border radius pipeline must keep layer alpha blending')

      const buffersBefore = gpu.createdBuffers.length
      renderer.beginFrame()
      const bitmap = await renderer.endFrame()
      assert.equal(bitmap.transferred, true)
      assert.equal(bitmap.width, 1080)
      assert.equal(bitmap.height, 1920)
      assert.equal(renderer.canvas.transferCount, 1)
      assert.equal(gpu.copyToBufferCalls.length, 0, 'endFrame must not copyTextureToBuffer')
      const mapReadBuffers = gpu.createdBuffers
        .slice(buffersBefore)
        .filter((b) => (b.usage & globalThis.GPUBufferUsage.MAP_READ) !== 0)
      assert.equal(mapReadBuffers.length, 0, 'endFrame must not allocate MAP_READ staging buffers')
      renderer.destroy()
    } finally {
      restore()
    }
  })

  it('defers resize while endFrame() is suspended at queue submit/transfer and applies it once settled', async () => {
    const restore = installWebGpuGlobals()
    try {
      const gpu = createDeferredSubmitGpuDevice()
      const renderer = createInitializedRenderer(1920, 1080, gpu)
      const initialBuffers = [...renderer.frameBuffers]

      // Resize triggered inside transferToImageBitmap (while frameInFlight is true) must defer
      renderer.canvas.transferToImageBitmap = function () {
        this.transferCount++
        renderer.resize(1080, 1920)
        assert.equal(initialBuffers[0].destroyed, false)
        assert.equal(initialBuffers[1].destroyed, false)
        assert.equal(renderer.frameBuffers[0], initialBuffers[0])
        assert.deepEqual(renderer.frameBuffers[0].size, { width: 1920, height: 1080 })
        return { width: this.width, height: this.height, transferred: true, close() {} }
      }

      renderer.beginFrame()
      const bitmap = await renderer.endFrame()
      assert.equal(bitmap.width, 1920)
      assert.equal(bitmap.height, 1080)

      // Pending resize takes effect right after endFrame() settles
      assert.equal(initialBuffers[0].destroyed, true)
      assert.equal(initialBuffers[1].destroyed, true)
      assert.deepEqual(renderer.frameBuffers[0].size, { width: 1080, height: 1920 })

      renderer.destroy()
    } finally {
      restore()
    }
  })
})

describe('PlaybackFrameCursor sequential decode parity', () => {
  function createFakeSink(frameTimestamps) {
    let getCanvasCalls = 0
    let canvasesCalls = 0
    let openIterators = 0
    let closedIterators = 0

    const findLastAtOrBefore = (t) => {
      let match = null
      for (const ts of frameTimestamps) {
        if (ts <= t + 1e-8) match = ts
        else break
      }
      return match === null ? null : { canvas: { id: match }, timestamp: match, duration: 1 / 24 }
    }

    const sink = {
      async getCanvas(t) {
        getCanvasCalls++
        return findLastAtOrBefore(t)
      },
      canvases(start = 0) {
        canvasesCalls++
        openIterators++
        let idx = frameTimestamps.findIndex((ts) => ts >= start)
        if (idx === -1) idx = frameTimestamps.length
        else if (idx > 0 && frameTimestamps[idx] > start) idx -= 1
        let closed = false
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                if (closed || idx >= frameTimestamps.length) return { value: undefined, done: true }
                const ts = frameTimestamps[idx++]
                return { value: { canvas: { id: ts }, timestamp: ts, duration: 1 / 24 }, done: false }
              },
              async return() {
                if (!closed) {
                  closed = true
                  closedIterators++
                }
                return { value: undefined, done: true }
              },
            }
          },
        }
      },
    }

    return {
      sink,
      referenceFrame: findLastAtOrBefore,
      stats: () => ({ getCanvasCalls, canvasesCalls, openIterators, closedIterators }),
    }
  }

  it('matches reference frame selection across 0.9x VFR cadence with a single forward iterator', async () => {
    // Realistic 24fps-in-60fps alternating deltas (0.05s / 0.0333s) like the AI opening clip
    const vfr = []
    let t = 0
    for (let i = 0; i < 120; i++) {
      vfr.push(Number(t.toFixed(6)))
      t += i % 2 === 0 ? 0.05 : 1 / 30
    }
    // Forward seek past window (> 2.0s beyond current frame at ~3.0s) resets cursor once
    const vfrLong = [...vfr]
    let tLong = vfrLong[vfrLong.length - 1]
    for (let i = 0; i < 60; i++) {
      tLong += i % 2 === 0 ? 0.05 : 1 / 30
      vfrLong.push(Number(tLong.toFixed(6)))
    }
    const fakeLong = createFakeSink(vfrLong)
    const cursorLong = new PlaybackFrameCursor(fakeLong.sink, { forwardWindowSec: 2.0 })
    for (let f = 0; f <= 100; f++) {
      const q = (f / 30) * 0.9
      const actual = await cursorLong.getCanvas(q)
      const expected = fakeLong.referenceFrame(q)
      assert.equal(actual?.timestamp ?? null, expected?.timestamp ?? null, `mismatch at q=${q}`)
    }
    let st = fakeLong.stats()
    assert.equal(st.canvasesCalls, 1, 'sequential forward playback must open only 1 iterator')
    assert.equal(st.getCanvasCalls, 0, 'sequential forward playback must not call getCanvas()')

    const seekTime = vfrLong[vfrLong.length - 1]
    const seekFrame = await cursorLong.getCanvas(seekTime)
    assert.equal(seekFrame?.timestamp, fakeLong.referenceFrame(seekTime)?.timestamp)
    st = fakeLong.stats()
    assert.equal(st.canvasesCalls, 2)
    assert.equal(st.closedIterators, 1)

    // Reverse step delegates directly to getCanvas() and closes active iterator
    const backFrame = await cursorLong.getCanvas(0.25)
    assert.equal(backFrame?.timestamp, fakeLong.referenceFrame(0.25)?.timestamp)
    st = fakeLong.stats()
    assert.equal(st.getCanvasCalls, 1)
    assert.equal(st.closedIterators, 2)

    cursorLong.dispose()
    st = fakeLong.stats()
    assert.equal(st.openIterators, st.closedIterators)
  })

  it('returns null before first frame and passes through sinks without canvases()', async () => {
    const fake = createFakeSink([0.1, 0.2, 0.3])
    const cursor = new PlaybackFrameCursor(fake.sink)
    assert.equal(await cursor.getCanvas(0.0), null)
    assert.equal((await cursor.getCanvas(0.15))?.timestamp, 0.1)
    cursor.dispose()
    assert.equal(await cursor.getCanvas(0.2), null)

    const nativeCalls = []
    const nativeCursor = new PlaybackFrameCursor({
      async getCanvas(ts) {
        nativeCalls.push(ts)
        return { canvas: { id: ts }, timestamp: ts, duration: 1 / 30 }
      },
    })
    assert.equal((await nativeCursor.getCanvas(1.25))?.timestamp, 1.25)
    assert.deepEqual(nativeCalls, [1.25])
    nativeCursor.dispose()
  })

  it('closes and resets broken iterators on decode errors', async () => {
    let calls = 0
    let closed = 0
    const sink = {
      async getCanvas() {
        return null
      },
      canvases() {
        calls++
        if (calls === 1) {
          return {
            [Symbol.asyncIterator]() {
              return {
                async next() {
                  throw new Error('simulated decode error')
                },
                async return() {
                  closed++
                  return { value: undefined, done: true }
                },
              }
            },
          }
        }
        let emitted = false
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                if (emitted) return { value: undefined, done: true }
                emitted = true
                return { value: { canvas: { id: 'ok' }, timestamp: 0.5, duration: 1 / 30 }, done: false }
              },
              async return() {
                closed++
                return { value: undefined, done: true }
              },
            }
          },
        }
      },
    }

    const cursor = new PlaybackFrameCursor(sink)
    await assert.rejects(() => cursor.getCanvas(0.5), /simulated decode error/)
    assert.equal(closed, 1)
    const recovered = await cursor.getCanvas(0.5)
    assert.equal(recovered?.timestamp, 0.5)
    cursor.dispose()
    assert.equal(closed, 2)
  })

  it('reuses currentFrame on in-window reverse steps, closes iterator before out-of-window reverse getCanvas, and caches pre-first-frame canvases(0)', async () => {
    const events = []
    const timestamps = [0.2, 0.4, 0.6]
    let canvasesCalls = 0
    let getCanvasCalls = 0
    let closedIterators = 0
    let resolvePendingGet = null

    const sink = {
      async getCanvas(t) {
        getCanvasCalls++
        events.push(`getCanvas:${t}`)
        if (t === 0.55) {
          return new Promise((resolve) => {
            resolvePendingGet = () => resolve({ canvas: { id: 0.4 }, timestamp: 0.4, duration: 0.2 })
          })
        }
        let match = null
        for (const ts of timestamps) {
          if (ts <= t + 1e-8) match = ts
          else break
        }
        return match === null ? null : { canvas: { id: match }, timestamp: match, duration: 0.2 }
      },
      canvases(start = 0) {
        canvasesCalls++
        events.push(`canvases:${start}`)
        let idx = timestamps.findIndex((ts) => ts >= start)
        if (idx === -1) idx = Math.max(0, timestamps.length - 1)
        else if (idx > 0 && timestamps[idx] > start) idx -= 1
        let closed = false
        return {
          [Symbol.asyncIterator]() {
            return {
              async next() {
                if (closed || idx >= timestamps.length) return { value: undefined, done: true }
                const ts = timestamps[idx++]
                return { value: { canvas: { id: ts }, timestamp: ts, duration: 0.2 }, done: false }
              },
              async return() {
                if (!closed) {
                  closed = true
                  closedIterators++
                  events.push('close')
                }
                return { value: undefined, done: true }
              },
            }
          },
        }
      },
    }

    const cursor = new PlaybackFrameCursor(sink)
    // Repeated queries before the first frame reuse the single canvases(0) iterator
    assert.equal(await cursor.getCanvas(0.0), null)
    assert.equal(await cursor.getCanvas(0.05), null)
    assert.equal(await cursor.getCanvas(0.1), null)
    assert.equal(canvasesCalls, 1)
    assert.equal(closedIterators, 0)

    // Advance onto [0.2, 0.4), then reverse inside the same frame interval
    assert.equal((await cursor.getCanvas(0.3))?.timestamp, 0.2)
    assert.equal((await cursor.getCanvas(0.22))?.timestamp, 0.2)
    assert.equal(getCanvasCalls, 0)
    assert.equal(closedIterators, 0)

    // Reverse step before currentFrame.timestamp closes the active iterator BEFORE calling getCanvas
    events.length = 0
    assert.equal(await cursor.getCanvas(0.05), null)
    assert.deepEqual(events, ['close', 'getCanvas:0.05'])
    assert.equal(closedIterators, 1)
    assert.equal(getCanvasCalls, 1)

    // Returning null if disposed while reverse getCanvas is awaiting
    assert.equal((await cursor.getCanvas(0.65))?.timestamp, 0.6)
    const pendingReverse = cursor.getCanvas(0.55)
    await new Promise((resolve) => setImmediate(resolve))
    cursor.dispose()
    resolvePendingGet()
    assert.equal(await pendingReverse, null)

    // Also guard pass-through sinks without canvases() when disposed mid-await
    let releaseNative
    const nativeCursor = new PlaybackFrameCursor({
      getCanvas: () =>
        new Promise((resolve) => {
          releaseNative = () => resolve({ canvas: { id: 1 }, timestamp: 1, duration: 0.2 })
        }),
    })
    const pendingNative = nativeCursor.getCanvas(1)
    await new Promise((resolve) => setImmediate(resolve))
    nativeCursor.dispose()
    releaseNative()
    assert.equal(await pendingNative, null)
  })
})
