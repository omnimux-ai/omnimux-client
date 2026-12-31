import assert from 'node:assert/strict'
import { mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createRequire } from 'node:module'
import {
  THUMB_MIN_SOURCE_BYTES,
  createMediaThumbnailCache,
  isThumbnailableImageMime,
  parseThumbWidth,
} from '../src/media-thumbnail.js'

const pluginRequire = createRequire(import.meta.url)
const testDir = dirname(fileURLToPath(import.meta.url))

function loadRealSharp() {
  try {
    const resolved = pluginRequire.resolve('sharp', {
      paths: [
        resolve(testDir, '../../../plugins/omnimux'),
        resolve(testDir, '../../..'),
        resolve(testDir, '..'),
      ],
    })
    const mod = pluginRequire(resolved)
    return mod?.default ?? mod
  } catch {
    return null
  }
}

describe('@omnimux/host-kit media-thumbnail', () => {
  let root = ''
  let cacheDir = ''

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'host-kit-thumb-'))
    cacheDir = join(root, 'cache')
  })

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('quantizes valid ?w= values upward into canonical width buckets and rejects invalid input', () => {
    assert.equal(parseThumbWidth(null), null)
    assert.equal(parseThumbWidth(''), null)
    assert.equal(parseThumbWidth('abc'), null)
    assert.equal(parseThumbWidth('-10'), null)
    assert.equal(parseThumbWidth('0'), null)
    assert.equal(parseThumbWidth('4097'), null)
    assert.equal(parseThumbWidth('12.5'), null)
    assert.equal(parseThumbWidth('100'), 160)
    assert.equal(parseThumbWidth('160'), 160)
    assert.equal(parseThumbWidth('200'), 256)
    assert.equal(parseThumbWidth('256'), 256)
    assert.equal(parseThumbWidth('320'), 384)
    assert.equal(parseThumbWidth('500'), 512)
    assert.equal(parseThumbWidth('700'), 768)
    assert.equal(parseThumbWidth('2048'), 768)
  })

  it('only marks static raster images as thumbnailable', () => {
    assert.equal(isThumbnailableImageMime('image/png'), true)
    assert.equal(isThumbnailableImageMime('image/jpeg; charset=binary'), true)
    assert.equal(isThumbnailableImageMime('image/webp'), true)
    assert.equal(isThumbnailableImageMime('image/avif'), true)
    assert.equal(isThumbnailableImageMime('image/heic'), true)
    assert.equal(isThumbnailableImageMime('image/svg+xml'), false)
    assert.equal(isThumbnailableImageMime('image/gif'), false)
    assert.equal(isThumbnailableImageMime('video/mp4'), false)
    assert.equal(isThumbnailableImageMime('audio/mpeg'), false)
    assert.equal(isThumbnailableImageMime(''), false)
  })

  it('skips small images, non-raster MIMEs, and missing cacheDir without invoking encoders', async () => {
    let encodeCalls = 0
    const cache = createMediaThumbnailCache({
      cacheDir,
      loadSharp: () => {
        encodeCalls += 1
        return null
      },
      runSips: async () => {
        encodeCalls += 1
        return false
      },
    })
    assert.equal(await cache.getThumbnail({ sourcePath: '/x.png', mime: 'image/png', size: THUMB_MIN_SOURCE_BYTES, mtimeMs: 1, width: 384 }), null)
    assert.equal(await cache.getThumbnail({ sourcePath: '/x.svg', mime: 'image/svg+xml', size: 200_000, mtimeMs: 1, width: 384 }), null)
    assert.equal(await cache.getThumbnail({ sourcePath: '/x.gif', mime: 'image/gif', size: 200_000, mtimeMs: 1, width: 384 }), null)
    assert.equal(await cache.getThumbnail({ sourcePath: '/x.mp4', mime: 'video/mp4', size: 200_000, mtimeMs: 1, width: 384 }), null)
    assert.equal(encodeCalls, 0)

    const disabled = createMediaThumbnailCache({ cacheDir: '' })
    assert.equal(await disabled.getThumbnail({ sourcePath: '/x.png', mime: 'image/png', size: 200_000, mtimeMs: 1, width: 384 }), null)
  })

  it('deduplicates concurrent requests for the same key and serves cached result on follow-up hits', async () => {
    let encodes = 0
    const src = join(root, 'big.png')
    await writeFile(src, Buffer.alloc(120_000, 7))
    const cache = createMediaThumbnailCache({
      cacheDir,
      loadSharp: () => () => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile(outPath) {
          encodes += 1
          await new Promise((r) => setTimeout(r, 25))
          await writeFile(outPath, Buffer.alloc(2048, 3))
        },
      }),
    })
    const req = { sourcePath: src, mime: 'image/png', size: 120_000, mtimeMs: 1000, width: 384 }
    const [first, second] = await Promise.all([cache.getThumbnail(req), cache.getThumbnail(req)])
    assert.equal(encodes, 1)
    assert.ok(first && second)
    assert.equal(first.mime, 'image/webp')
    assert.equal(first.cached, false)
    assert.equal(first.etag, second.etag)

    const hit = await cache.getThumbnail(req)
    assert.equal(encodes, 1)
    assert.equal(hit?.cached, true)
    assert.equal(hit?.size, 2048)
  })

  it('returns null when output is larger than source or when encoder throws, emitting a warning', async () => {
    const src = join(root, 'corrupt.png')
    await writeFile(src, Buffer.alloc(80_000, 1))
    const warnings = []
    const cacheFail = createMediaThumbnailCache({
      cacheDir,
      onWarn: (msg) => warnings.push(msg),
      loadSharp: () => () => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile() { throw new Error('corrupt input') },
      }),
    })
    assert.equal(await cacheFail.getThumbnail({ sourcePath: src, mime: 'image/png', size: 80_000, mtimeMs: 2000, width: 384 }), null)
    assert.ok(warnings.length >= 1)

    const cacheBloated = createMediaThumbnailCache({
      cacheDir,
      loadSharp: () => () => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile(outPath) {
          await writeFile(outPath, Buffer.alloc(90_000, 2))
        },
      }),
    })
    assert.equal(await cacheBloated.getThumbnail({ sourcePath: src, mime: 'image/png', size: 80_000, mtimeMs: 3000, width: 384 }), null)
  })

  it('caps concurrent encodes and drops requests aborted while waiting in queue', async () => {
    let active = 0
    let maxActive = 0
    let ranAborted = false
    const cache = createMediaThumbnailCache({
      cacheDir,
      maxConcurrency: 2,
      loadSharp: () => (sourcePath) => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile(outPath) {
          if (sourcePath.includes('item-2')) ranAborted = true
          active += 1
          if (active > maxActive) maxActive = active
          await new Promise((r) => setTimeout(r, 30))
          await writeFile(outPath, Buffer.alloc(1024, 5))
          active -= 1
        },
      }),
    })
    const abortCtrl = new AbortController()
    const jobs = [0, 1, 2, 3].map((idx) => cache.getThumbnail({
      sourcePath: join(root, `item-${idx}.png`),
      mime: 'image/png',
      size: 100_000,
      mtimeMs: idx + 1,
      width: 256,
      signal: idx === 2 ? abortCtrl.signal : undefined,
    }))
    abortCtrl.abort()
    const results = await Promise.all(jobs)
    assert.equal(maxActive, 2)
    assert.equal(results.at(2), null)
    assert.equal(ranAborted, false)
    assert.ok(results.at(0) && results.at(1) && results.at(3))
  })

  it('keeps a coalesced queued encode alive when only one caller aborts', async () => {
    let encodes = 0
    let markBlockerRunning
    let releaseBlocker
    const blockerRunning = new Promise((r) => { markBlockerRunning = r })
    const blockerGate = new Promise((r) => { releaseBlocker = r })
    const cache = createMediaThumbnailCache({
      cacheDir,
      maxConcurrency: 1,
      loadSharp: () => (sourcePath) => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile(outPath) {
          if (sourcePath.includes('blocker.png')) {
            markBlockerRunning()
            await blockerGate
          }
          if (sourcePath.includes('shared.png')) encodes += 1
          await writeFile(outPath, Buffer.alloc(1024, 6))
        },
      }),
    })
    const blocker = cache.getThumbnail({
      sourcePath: join(root, 'blocker.png'),
      mime: 'image/png',
      size: 100_000,
      mtimeMs: 1,
      width: 256,
    })
    await blockerRunning

    const abortA = new AbortController()
    const sharedReq = { sourcePath: join(root, 'shared.png'), mime: 'image/png', size: 100_000, mtimeMs: 2, width: 256 }
    const callerA = cache.getThumbnail({ ...sharedReq, signal: abortA.signal })
    const callerB = cache.getThumbnail(sharedReq)
    await new Promise((r) => setTimeout(r, 15))
    abortA.abort()
    releaseBlocker()

    const [blockerRes, resA, resB] = await Promise.all([blocker, callerA, callerB])
    assert.ok(blockerRes)
    assert.equal(resA, null)
    assert.ok(resB)
    assert.equal(resB.mime, 'image/webp')
    assert.equal(encodes, 1)
  })

  it('falls back to runSips when sharp is unavailable', async () => {
    let sipsCalls = 0
    const cache = createMediaThumbnailCache({
      cacheDir,
      loadSharp: () => null,
      runSips: async ({ outputPath }) => {
        sipsCalls += 1
        await writeFile(outputPath, Buffer.alloc(1500, 9))
        return true
      },
    })
    const out = await cache.getThumbnail({
      sourcePath: join(root, 'photo.jpg'),
      mime: 'image/jpeg',
      size: 150_000,
      mtimeMs: 55,
      width: 256,
    })
    assert.equal(sipsCalls, 1)
    assert.equal(out?.mime, 'image/jpeg')
    assert.equal(out?.size, 1500)
  })

  it('prunes oldest cached files when exceeding maxEntries', async () => {
    const cache = createMediaThumbnailCache({
      cacheDir,
      maxEntries: 2,
      maxBytes: 10 * 1024 * 1024,
      loadSharp: () => () => ({
        rotate() { return this },
        resize() { return this },
        webp() { return this },
        async toFile(outPath) {
          await writeFile(outPath, Buffer.alloc(1024, 1))
        },
      }),
    })
    const items = []
    for (let i = 0; i < 34; i += 1) {
      const res = await cache.getThumbnail({
        sourcePath: join(root, `p-${i}.png`),
        mime: 'image/png',
        size: 100_000,
        mtimeMs: 1000 + i,
        width: 160,
      })
      if (res) {
        const ts = new Date(Date.now() - (40 - i) * 1000)
        await utimes(res.absolutePath, ts, ts)
        items.push(res.absolutePath)
      }
    }
    await new Promise((r) => setTimeout(r, 80))
    const existsFlags = await Promise.all(items.map(async (p) => {
      try {
        await stat(p)
        return true
      } catch {
        return false
      }
    }))
    const remaining = existsFlags.filter(Boolean).length
    assert.ok(remaining <= 3, `expected LRU prune to trim old entries, remaining=${remaining}`)
  })

  it('produces a significantly smaller WebP when real sharp is present', async (t) => {
    const sharpFn = loadRealSharp()
    if (!sharpFn) {
      t.skip('[environment-unavailable] sharp unavailable in this environment')
      return
    }
    const raw = Buffer.alloc(1200 * 900 * 3)
    let seed = 0x12345678
    for (let i = 0; i < raw.length; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      raw.writeUInt8((seed >>> 24) & 0xff, i)
    }
    const src = join(root, 'noisy.png')
    await sharpFn(raw, { raw: { width: 1200, height: 900, channels: 3 } }).png().toFile(src)
    const srcInfo = await stat(src)
    assert.ok(srcInfo.size > 500_000, `expected noisy PNG > 500KB, got ${srcInfo.size}`)

    const cache = createMediaThumbnailCache({ cacheDir, loadSharp: () => sharpFn })
    const out = await cache.getThumbnail({
      sourcePath: src,
      mime: 'image/png',
      size: srcInfo.size,
      mtimeMs: srcInfo.mtimeMs,
      width: 384,
    })
    assert.ok(out)
    assert.equal(out.mime, 'image/webp')
    assert.ok(out.size < srcInfo.size * 0.25, `expected thumb <25% of source, got ${out.size}/${srcInfo.size}`)
    const meta = await sharpFn(out.absolutePath).metadata()
    assert.equal(meta.width, 384)
    assert.equal(meta.height, 288)
  })
})
