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
        ensureDrawableCanvasSize,
        hasDrawableDimensions,
        formatMultiTrackFrameError,
        pinCacheKey,
        storeBitmapWithoutOverwrite,
        createGpuLayerBitmap,
      } from './openreel/web/components/editor/preview/multitrack-frame-guard.ts';
      export { drawFrameWithTransform } from './openreel/web/components/editor/preview/canvas-renderers.ts';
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
  ensureDrawableCanvasSize,
  hasDrawableDimensions,
  formatMultiTrackFrameError,
  pinCacheKey,
  storeBitmapWithoutOverwrite,
  createGpuLayerBitmap,
  drawFrameWithTransform,
  createBitmapCache,
} = testModule.exports

function createFakeBitmap(width, height) {
  let closeCount = 0
  return {
    get width() {
      return closeCount > 0 ? 0 : width
    },
    get height() {
      return closeCount > 0 ? 0 : height
    },
    get closed() {
      return closeCount > 0
    },
    get closeCount() {
      return closeCount
    },
    close() {
      closeCount += 1
    },
  }
}

function createStrictDrawContext() {
  let saveDepth = 0
  let drawCalls = 0
  return {
    globalAlpha: 1,
    filter: 'none',
    get saveDepth() {
      return saveDepth
    },
    get drawCalls() {
      return drawCalls
    },
    save() {
      saveDepth += 1
    },
    restore() {
      saveDepth -= 1
    },
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    roundRect() {},
    clip() {},
    drawImage(source, _a, _b, sw, sh) {
      drawCalls += 1
      if (!source || !(source.width > 0) || !(source.height > 0)) {
        throw new DOMException(
          'The image argument is a canvas element with a width or height of 0.',
          'InvalidStateError',
        )
      }
      if (typeof sw === 'number' && typeof sh === 'number' && (!(sw > 0) || !(sh > 0))) {
        throw new DOMException('Source crop rectangle is empty.', 'InvalidStateError')
      }
    },
  }
}

describe('multi-track preview frame DOMException guards', () => {
  it('ensures drawable canvas dimensions before offscreen allocation and drawImage', () => {
    const collapsed = { width: 0, height: 0 }
    assert.deepEqual(ensureDrawableCanvasSize(collapsed, 1280, 720), { width: 1280, height: 720 })
    assert.equal(collapsed.width, 1280)
    assert.equal(collapsed.height, 720)

    const unrecoverable = { width: 0, height: 1080 }
    assert.equal(ensureDrawableCanvasSize(unrecoverable, 0, 720), null)

    const healthy = { width: 640, height: 360 }
    assert.deepEqual(ensureDrawableCanvasSize(healthy, 1280, 720), { width: 640, height: 360 })
    assert.equal(healthy.width, 640)
    assert.equal(healthy.height, 360)

    assert.equal(hasDrawableDimensions(null), false)
    assert.equal(hasDrawableDimensions({ width: 0, height: 720 }), false)
    assert.equal(hasDrawableDimensions({ width: 640, height: 360 }), true)
  })

  it('skips zero-sized sources, closed ImageBitmaps, and empty crops in drawFrameWithTransform', () => {
    const closed = createFakeBitmap(1920, 1080)
    closed.close()
    const cases = [
      { label: 'closed bitmap', frame: closed, transform: undefined },
      { label: 'zero-size canvas', frame: { width: 0, height: 0 }, transform: undefined },
      {
        label: 'zero-width crop',
        frame: { width: 1280, height: 720 },
        transform: { crop: { x: 0.2, y: 0, width: 0, height: 1 } },
      },
    ]

    for (const entry of cases) {
      const ctx = createStrictDrawContext()
      assert.doesNotThrow(
        () => drawFrameWithTransform(ctx, entry.frame, entry.transform, 1280, 720),
        `drawFrameWithTransform must not throw on ${entry.label}`,
      )
      assert.equal(ctx.drawCalls, 0, `expected no drawImage call for ${entry.label}`)
      assert.equal(ctx.saveDepth, 0, `expected balanced save/restore for ${entry.label}`)
    }

    const validCtx = createStrictDrawContext()
    drawFrameWithTransform(validCtx, { width: 1280, height: 720 }, undefined, 1280, 720)
    assert.equal(validCtx.drawCalls, 1)
    assert.equal(validCtx.saveDepth, 0)
  })

  it('formats DOMException with stage and redacted details instead of [object DOMException]', () => {
    const domErr = new DOMException('The image source is not usable.', 'InvalidStateError')
    const formatted = formatMultiTrackFrameError(domErr, 'decode-frames')
    assert.ok(formatted.includes('stage=decode-frames'), formatted)
    assert.ok(formatted.includes('InvalidStateError'), formatted)
    assert.ok(!formatted.includes('[object DOMException]'), formatted)

    const crossRealm = { name: 'AbortError', message: '[object DOMException]' }
    assert.equal(formatMultiTrackFrameError(crossRealm, 'composite'), 'stage=composite AbortError')

    const chromiumDrawImageErr = new DOMException(
      "Failed to execute 'drawImage' on 'CanvasRenderingContext2D': The image argument is a canvas element with a width or height of 0.",
      'InvalidStateError',
    )
    const chromiumFormatted = formatMultiTrackFrameError(chromiumDrawImageErr, 'present')
    assert.ok(chromiumFormatted.includes('with a width or height of 0.'), chromiumFormatted)

    const sensitive = new DOMException(
      'Cannot decode path:/home/demo/media/sample.mp4 from blob:https://example.invalid/token-123 ws://example.invalid/live C:/demo/file.mp4',
      'NotReadableError',
    )
    const redacted = formatMultiTrackFrameError(sensitive, 'image-decode')
    assert.ok(redacted.includes('NotReadableError'), redacted)
    assert.ok(!redacted.includes('/home/demo/media/sample.mp4'), redacted)
    assert.ok(!redacted.includes('blob:'), redacted)
    assert.ok(!redacted.includes('ws://'), redacted)
    assert.ok(!redacted.includes('C:/demo/file.mp4'), redacted)
    assert.ok(redacted.includes('[redacted]'), redacted)

    assert.equal(formatMultiTrackFrameError(null, 'present'), 'stage=present UnknownError')
  })

  it('handles zero-sized, closed, and throwing fallback canvases in createGpuLayerBitmap', async () => {
    const warnings = []
    const onWarn = (msg, detail) => warnings.push(`${msg} ${detail}`)

    const closedBitmap = createFakeBitmap(1920, 1080)
    closedBitmap.close()
    assert.equal(
      await createGpuLayerBitmap(closedBitmap, {
        isBitmap: (val) => Boolean(val && typeof val.close === 'function'),
        onWarn,
      }),
      null,
    )

    const liveBitmap = createFakeBitmap(1280, 720)
    const liveResult = await createGpuLayerBitmap(liveBitmap, {
      isBitmap: (val) => Boolean(val && typeof val.close === 'function'),
      onWarn,
    })
    assert.equal(liveResult?.bitmap, liveBitmap)
    assert.equal(liveResult?.owned, false)

    let calls = 0
    assert.equal(
      await createGpuLayerBitmap(
        { width: 0, height: 720 },
        {
          isBitmap: () => false,
          createBitmap: async () => {
            calls += 1
            return createFakeBitmap(1280, 720)
          },
          onWarn,
        },
      ),
      null,
    )
    assert.equal(calls, 0)

    const failed = await createGpuLayerBitmap(
      { width: 640, height: 360 },
      {
        isBitmap: () => false,
        createBitmap: async () => {
          throw new DOMException('The source image could not be decoded.', 'InvalidStateError')
        },
        onWarn,
      },
    )
    assert.equal(failed, null)
    assert.equal(warnings.length, 1)
    assert.ok(warnings.at(0)?.includes('InvalidStateError'))
    assert.ok(!warnings.at(0)?.includes('[object DOMException]'))

    const zeroReturned = createFakeBitmap(0, 0)
    assert.equal(
      await createGpuLayerBitmap(
        { width: 640, height: 360 },
        {
          isBitmap: () => false,
          createBitmap: async () => zeroReturned,
          onWarn,
        },
      ),
      null,
    )
    assert.equal(zeroReturned.closeCount, 1)

    const created = createFakeBitmap(640, 360)
    const okResult = await createGpuLayerBitmap(
      { width: 640, height: 360 },
      {
        isBitmap: () => false,
        createBitmap: async () => created,
        onWarn,
      },
    )
    assert.equal(okResult?.bitmap, created)
    assert.equal(okResult?.owned, true)
  })

  it('keeps pinned image bitmaps alive across concurrent writes and budget shrinks', () => {
    const pinnedCounts = new Map()
    const cache = createBitmapCache(0.4, {
      isPinned: (key) => (pinnedCounts.get(key) ?? 0) > 0,
    })
    cache.setBudget(4096)

    const first = createFakeBitmap(32, 32) // 4096 bytes
    const duplicate = createFakeBitmap(32, 32)
    const second = createFakeBitmap(32, 32)

    assert.equal(storeBitmapWithoutOverwrite(cache, 'clip-a', first), 'stored')
    const releasePin = pinCacheKey(pinnedCounts, 'clip-a', cache)

    // Background warmup must keep existing bitmap and close the duplicate.
    assert.equal(storeBitmapWithoutOverwrite(cache, 'clip-a', duplicate), 'kept-existing')
    assert.equal(first.closed, false)
    assert.equal(duplicate.closeCount, 1)

    // Inserting a second full-budget image and shrinking budget must not evict pinned clip-a.
    assert.equal(storeBitmapWithoutOverwrite(cache, 'clip-b', second), 'stored')
    assert.equal(first.closed, false)
    cache.setBudget(1024)
    assert.equal(first.closed, false)

    // Releasing the pin trims the deferred over-budget cache idempotently.
    releasePin()
    releasePin()
    assert.equal(first.closed, true)
    assert.equal(second.closed, true)
    assert.equal(pinnedCounts.size, 0)

    // Oversized bitmap returns 'rejected' without being closed by the cache.
    const huge = createFakeBitmap(64, 64) // 16384 bytes > 1024
    assert.equal(storeBitmapWithoutOverwrite(cache, 'clip-huge', huge), 'rejected')
    assert.equal(huge.closed, false)
    huge.close()

    // Unpinned dead 0x0 cache entry may be replaced by a healthy bitmap, whereas a pinned dead entry is preserved.
    cache.setBudget(4096)
    const dead = createFakeBitmap(32, 32)
    assert.equal(storeBitmapWithoutOverwrite(cache, 'clip-dead', dead), 'stored')
    dead.close()
    const releaseDeadPin = pinCacheKey(pinnedCounts, 'clip-dead', cache)
    const blockedReplacement = createFakeBitmap(32, 32)
    assert.equal(
      storeBitmapWithoutOverwrite(cache, 'clip-dead', blockedReplacement, (key) => (pinnedCounts.get(key) ?? 0) > 0),
      'kept-existing',
    )
    assert.equal(blockedReplacement.closeCount, 1)
    releaseDeadPin()
    const healthyReplacement = createFakeBitmap(32, 32)
    assert.equal(
      storeBitmapWithoutOverwrite(cache, 'clip-dead', healthyReplacement, (key) => (pinnedCounts.get(key) ?? 0) > 0),
      'stored',
    )
    assert.equal(healthyReplacement.closed, false)
    cache.clear()
  })

  it('wires all guards into Preview.tsx multi-track and single-clip playback paths', () => {
    const previewSource = readFileSync(
      join(directory, 'openreel/web/components/editor/Preview.tsx'),
      'utf8',
    )
    assert.ok(previewSource.includes('inFlightImagePinnedCountsRef'), 'expected image pin map ref')
    assert.ok(previewSource.includes('storeBitmapWithoutOverwrite('), 'expected warmup non-overwrite guard')
    assert.match(
      previewSource,
      /ensureDrawableCanvasSize\(\s*canvas,\s*previewRes\.width,\s*previewRes\.height,?\s*\)/,
      'expected offscreen canvas size guard',
    )
    assert.ok(!previewSource.includes('mainCtx.drawImage(offscreenCanvasRef.current!'), 'expected guarded offscreen drawImage')
    assert.ok(previewSource.includes('createGpuLayerBitmap(frame)'), 'expected safe GPU bitmap creation')
    assert.ok(previewSource.includes('framePinReleases.pop()?.()'), 'expected finally pin release cleanup')
    assert.ok(!previewSource.includes('console.error("[Preview] Multi-track frame error:", error);'), 'must not log raw DOMException')
    assert.ok(previewSource.includes('formatMultiTrackFrameError(error, frameStage)'), 'expected formatted multi-track error log')
    assert.match(
      previewSource,
      /if\s*\(!isActive\)\s*return;\s*console\.error\(\s*"\[Preview\] Multi-track frame error:"/,
      'expected stale-session guard before multi-track catch cleanup',
    )
    assert.match(
      previewSource,
      /input\[Symbol\.dispose\]\?\.\(\);\s*if\s*\(!isActive\)\s*return;\s*console\.error\(\s*"\[Preview\] Frame error:"/,
      'expected single-clip catch to dispose input before !isActive return',
    )
    assert.ok(previewSource.includes('let pendingOwned = ownsCachedBitmap ? cachedBitmap : null;'), 'expected owned oversized bitmap cleanup on effect error')
    assert.ok(previewSource.includes('formatMultiTrackFrameError(error, "single-clip")'), 'expected sibling single-clip error formatting')
  })
})
