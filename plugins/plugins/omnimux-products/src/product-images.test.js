/**
 * 实物商品图落盘的契约（AC-205 的落盘腿）。
 *
 * 商品图是远程 URL，而产品库的 `media[]` 只认磁盘上真实存在的绝对路径，所以这
 * 一步必须真的下载并写盘。这里盯四件事：候选地址的筛选、写盘纪律（0o700 / 0o600）、
 * 单张失败只跳过这一张、整批失败回滚已写的文件。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import fc from 'fast-check'
import {
  PRODUCT_IMAGES_MAX,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MIN_LONG_EDGE,
  PRODUCT_IMAGE_MIN_SIDE,
  buildProductImageName,
  downloadProductImages,
  isTinyProductImage,
  persistProductImages,
  productImageUrls,
  sniffRasterImageDimensions,
  sniffRasterImageExt,
} from './product-images.js'

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function workDir() {
  const root = mkdtempSync(join(tmpdir(), 'products-images-'))
  roots.push(root)
  return root
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const WEBP = Buffer.from('52494646080000005745425056503820', 'hex')

/**
 * 每个地址一个响应。给字符串就是纯文本（类型不认识），给 Buffer 就是图片。
 * @param {Record<string, { buffer?: Buffer, mime?: string, bytes?: string } | 'html' | 'boom'>} table
 */
function stubFetcher(table) {
  const calls = []
  return {
    calls,
    fetcher: async (url) => {
      calls.push(url)
      const row = table[url]
      if (row === undefined || row === 'boom') throw new Error('network down')
      if (row === 'html') {
        return {
          ok: true,
          headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
          body: new Response('<html></html>').body,
        }
      }
      return {
        ok: true,
        headers: {
          get: (name) => {
            const key = name.toLowerCase()
            if (key === 'content-type') return row.mime ?? 'image/png'
            if (key === 'content-length') return row.bytes ?? null
            return null
          },
        },
        body: new Response(row.buffer ?? PNG).body,
      }
    },
  }
}

describe('products · product image candidates', () => {
  it('keeps only http(s) urls, in order, without duplicates', () => {
    assert.deepEqual(productImageUrls([
      'https://cdn.example.com/a.jpg',
      'http://cdn.example.com/b.jpg',
      ' data:image/png;base64,AAAA',
      '/img/relative.jpg',
      'https://cdn.example.com/a.jpg',
      null,
      42,
      'https://cdn.example.com/c.jpg',
    ]), [
      'https://cdn.example.com/a.jpg',
      'http://cdn.example.com/b.jpg',
      'https://cdn.example.com/c.jpg',
    ])
  })

  it(`caps the gallery at ${PRODUCT_IMAGES_MAX} images`, () => {
    const many = Array.from({ length: 20 }, (_, i) => `https://cdn.example.com/${i}.jpg`)
    assert.equal(productImageUrls(many).length, PRODUCT_IMAGES_MAX)
    assert.equal(productImageUrls([]).length, 0)
    assert.deepEqual(productImageUrls(null), [])
  })

  it('names a file after the host, the slot and the extension', () => {
    const name = buildProductImageName('shop.example.com', 2, 'jpg', '20260914T000000Z', 'abcd1234')
    assert.equal(name, 'product-shop-example-com-02-20260914T000000Z-abcd1234.jpg')
    assert.match(buildProductImageName('shop.example.com', 1, 'webp'), /^product-shop-example-com-01-\d{8}T\d{6}Z-[0-9a-f]+\.webp$/)
  })
})

describe('products · persisting product images', () => {
  it('downloads each image into the media directory at 0o700 / 0o600', async () => {
    const root = workDir()
    const mediaDir = join(root, 'omnimux', 'products', 'media')
    const { fetcher, calls } = stubFetcher({
      'https://cdn.example.com/a.png': { buffer: PNG },
      'https://cdn.example.com/b.png': { buffer: WEBP, mime: 'image/webp' },
    })

    const rows = await persistProductImages({
      images: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'],
      url: 'https://shop.example.com/p/aurora-mug',
      mediaDir,
      fetcher,
    })

    assert.deepEqual(calls, ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'])
    assert.equal(rows.length, 2)
    assert.equal(statSync(mediaDir).mode & 0o777, 0o700)
    for (const [index, row] of rows.entries()) {
      assert.match(row.id, /^med_[0-9a-f]{8}$/)
      assert.equal(row.real_path.startsWith(join(mediaDir, 'product-shop-example-com-')), true)
      assert.equal(statSync(row.real_path).mode & 0o777, 0o600)
      assert.equal(readFileSync(row.real_path).length, PNG.length)
      assert.equal(row.original_name.endsWith(index === 0 ? '.png' : '.webp'), true)
    }
  })

  it('skips a page that answers HTML, a dead url and an oversized image without failing the batch', async () => {
    const root = workDir()
    const mediaDir = join(root, 'media')
    const { fetcher } = stubFetcher({
      'https://cdn.example.com/page': 'html',
      'https://cdn.example.com/dead.png': 'boom',
      'https://cdn.example.com/huge.png': { bytes: String(PRODUCT_IMAGE_MAX_BYTES + 1) },
      'https://cdn.example.com/good.jpg': { buffer: PNG },
    })

    const rows = await persistProductImages({
      images: [
        'https://cdn.example.com/page',
        'https://cdn.example.com/dead.png',
        'https://cdn.example.com/huge.png',
        'https://cdn.example.com/good.jpg',
      ],
      url: 'https://shop.example.com/p/aurora-mug',
      mediaDir,
      fetcher,
    })

    assert.equal(rows.length, 1, 'the one real image still lands')
    assert.equal(rows[0].original_name.includes('-04-'), true, 'the slot keeps the page order')
  })

  it('rolls back what it already wrote when a later write fails', async () => {
    const root = workDir()
    const mediaDir = join(root, 'media')
    const { fetcher } = stubFetcher({
      'https://cdn.example.com/a.png': { buffer: PNG },
      'https://cdn.example.com/b.png': { buffer: PNG },
    })
    let calls = 0
    const rows = await persistProductImages({
      images: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.png'],
      url: 'https://shop.example.com/p/aurora-mug',
      mediaDir,
      fetcher,
      deps: {
        write: async (file, buffer) => {
          calls += 1
          if (calls === 2) throw new Error('disk full')
          writeFileSync(file, buffer)
        },
      },
    })

    assert.deepEqual(rows, [], 'a half-written gallery is worse than none')
    assert.deepEqual(readdirSync(mediaDir), [], 'nothing survives the rollback')
  })

  it('answers an empty gallery instead of throwing when there is nowhere to write', async () => {
    const { fetcher, calls } = stubFetcher({ 'https://cdn.example.com/a.png': { buffer: PNG } })
    assert.deepEqual(await persistProductImages({ images: ['https://cdn.example.com/a.png'], fetcher }), [])
    assert.deepEqual(await persistProductImages({ images: [], mediaDir: '/tmp/nope', fetcher }), [])
    assert.deepEqual(await persistProductImages({ images: ['https://cdn.example.com/a.png'], mediaDir: '/tmp/nope' }), [])
    assert.equal(calls.length, 0, 'no media directory means no download at all')
  })
})

describe('product image remote boundary', () => {
  it('requires exact bytes for GIF, WebP and AVIF signatures', () => {
    const formats = [
      { ext: 'gif', signature: Buffer.from('GIF89a'), offsets: [0, 1, 2, 3, 4, 5] },
      { ext: 'webp', signature: WEBP, offsets: [0, 1, 2, 3, 8, 9, 10, 11] },
      { ext: 'avif', signature: Buffer.from('000000186674797061766966', 'hex'), offsets: [4, 5, 6, 7, 8, 9, 10, 11] },
    ]
    for (const { ext, signature, offsets } of formats) {
      assert.equal(sniffRasterImageExt(signature), ext)
      for (const offset of offsets) {
        const invalid = Buffer.from(signature)
        invalid.writeUInt8(invalid.readUInt8(offset) ^ 0x80, offset)
        assert.equal(sniffRasterImageExt(invalid), null, `${ext} signature byte ${offset} must match exactly`)
      }
    }
  })

  it('checks every redirect target and preserves signed public CDN URLs', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const calls = []
      const entries = await persistProductImages({
        images: ['https://shop.example/a'], mediaDir: workDir(),
        fetcher: async (url) => {
          calls.push(url)
          return calls.length === 1 ? new Response('', { status, headers: { location: 'https://cdn.example/b?sig=a%2Fb' } }) : new Response(PNG, { headers: { 'content-type': 'image/png' } })
        },
      })
      assert.equal(entries.length, 1)
      assert.deepEqual(calls, ['https://shop.example/a', 'https://cdn.example/b?sig=a%2Fb'])
    }
  })
  it('refuses private redirects without a second fetch and skips only the rejected image', async () => {
    const calls = []
    const entries = await persistProductImages({
      images: ['https://shop.example/bad', 'https://shop.example/good'], mediaDir: workDir(),
      fetcher: async (url) => {
        calls.push(url)
        return url.endsWith('/bad') ? new Response('', { status: 302, headers: { location: 'http://[::ffff:127.0.0.1]/secret' } }) : new Response(PNG, { headers: { 'content-type': 'image/png' } })
      },
    })
    assert.equal(entries.length, 1)
    assert.equal(calls.length, 2)
  })
  it('cancels a headerless endless image without retaining the excess', async () => {
    let cancelled = false, pulls = 0
    const entries = await persistProductImages({
      images: ['https://cdn.example/a'], mediaDir: workDir(), maxBytes: 5,
      fetcher: async () => new Response(new ReadableStream({
        pull(controller) { pulls++; controller.enqueue(new Uint8Array(3)) },
        cancel() { cancelled = true },
      }, { highWaterMark: 0 }), { headers: { 'content-type': 'image/png', 'content-length': '1' } }),
    })
    assert.deepEqual(entries, [])
    assert.equal(cancelled, true)
    assert.equal(pulls, 2)
  })
})

function makePngWithDims(width, height) {
  const buf = Buffer.alloc(24)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(buf, 0)
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  return buf
}

function makeGifWithDims(width, height) {
  const buf = Buffer.alloc(10)
  buf.write('GIF89a', 0, 'latin1')
  buf.writeUInt16LE(width, 6)
  buf.writeUInt16LE(height, 8)
  return buf
}

function makeJpegWithDims(width, height) {
  const buf = Buffer.alloc(18)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xe0
  buf.writeUInt16BE(4, 4)
  buf[6] = 0x00
  buf[7] = 0x00
  buf[8] = 0xff
  buf[9] = 0xc0
  buf.writeUInt16BE(8, 10)
  buf[12] = 8
  buf.writeUInt16BE(height, 13)
  buf.writeUInt16BE(width, 15)
  buf[17] = 1
  return buf
}

function makeWebpVp8xWithDims(width, height) {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'latin1')
  buf.write('WEBP', 8, 'latin1')
  buf.write('VP8X', 12, 'latin1')
  buf.writeUIntLE(width - 1, 24, 3)
  buf.writeUIntLE(height - 1, 27, 3)
  return buf
}

function makeWebpVp8lWithDims(width, height) {
  const buf = Buffer.alloc(25)
  buf.write('RIFF', 0, 'latin1')
  buf.write('WEBP', 8, 'latin1')
  buf.write('VP8L', 12, 'latin1')
  buf[20] = 0x2f
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)
  buf.writeUInt32LE(bits >>> 0, 21)
  return buf
}

function makeWebpVp8WithDims(width, height, keyframe = true) {
  const buf = Buffer.alloc(30)
  buf.write('RIFF', 0, 'latin1')
  buf.write('WEBP', 8, 'latin1')
  buf.write('VP8 ', 12, 'latin1')
  buf[20] = keyframe ? 0x00 : 0x01
  buf[23] = 0x9d
  buf[24] = 0x01
  buf[25] = 0x2a
  buf.writeUInt16LE(width & 0x3fff, 26)
  buf.writeUInt16LE(height & 0x3fff, 28)
  return buf
}

function makeBox(type, payload, sizeOverride = null) {
  const header = Buffer.alloc(8)
  header.writeUInt32BE(sizeOverride === null ? 8 + payload.length : sizeOverride, 0)
  header.write(type, 4, 'latin1')
  return Buffer.concat([header, payload])
}

function makeIspeBox(width, height) {
  const payload = Buffer.alloc(12)
  payload[0] = 0
  payload.writeUInt32BE(width, 4)
  payload.writeUInt32BE(height, 8)
  return makeBox('ispe', payload)
}

function makeAvifWithIspeList(dimsList) {
  const ftyp = makeBox('ftyp', Buffer.from('avif\x00\x00\x00\x00', 'latin1'))
  const ispes = dimsList.map((pair) => makeIspeBox(pair[0], pair[1]))
  const ipco = makeBox('ipco', Buffer.concat(ispes))
  const iprp = makeBox('iprp', ipco)
  const meta = makeBox('meta', Buffer.concat([Buffer.alloc(4), iprp]))
  return Buffer.concat([ftyp, meta])
}

describe('product image pixel dimension filtering', () => {
  it('parses PNG, GIF, JPEG, WebP VP8X/VP8L/VP8, AVIF dimensions safely and guards nested/ambiguous AVIF', () => {
    assert.deepEqual(sniffRasterImageDimensions(makePngWithDims(350, 955)), { width: 350, height: 955 })
    assert.deepEqual(sniffRasterImageDimensions(makeGifWithDims(16, 16)), { width: 16, height: 16 })
    assert.deepEqual(sniffRasterImageDimensions(makeJpegWithDims(500, 620)), { width: 500, height: 620 })
    assert.deepEqual(sniffRasterImageDimensions(makeWebpVp8xWithDims(800, 600)), { width: 800, height: 600 })
    assert.deepEqual(sniffRasterImageDimensions(makeWebpVp8lWithDims(140, 142)), { width: 140, height: 142 })
    assert.deepEqual(sniffRasterImageDimensions(makeWebpVp8WithDims(640, 480, true)), { width: 640, height: 480 })
    assert.equal(sniffRasterImageDimensions(makeWebpVp8WithDims(640, 480, false)), null)
    assert.deepEqual(sniffRasterImageDimensions(makeAvifWithIspeList([[1200, 1200]])), { width: 1200, height: 1200 })
    assert.equal(sniffRasterImageDimensions(makeAvifWithIspeList([[48, 48], [1200, 1200]])), null)
    assert.deepEqual(sniffRasterImageDimensions(makeAvifWithIspeList([[800, 800], [800, 800]])), { width: 800, height: 800 })
    const ftyp = makeBox('ftyp', Buffer.from('avif\x00\x00\x00\x00', 'latin1'))
    const nestedBoxes = []
    for (let i = 0; i < 12000; i += 1) {
      const h = Buffer.alloc(8)
      h.writeUInt32BE((12000 - i) * 8, 0)
      h.write('iprp', 4, 'latin1')
      nestedBoxes.push(h)
    }
    const craftedAvif = Buffer.concat([ftyp, Buffer.concat(nestedBoxes)])
    assert.equal(sniffRasterImageDimensions(craftedAvif), null)
    assert.equal(sniffRasterImageDimensions(Buffer.concat([ftyp, makeBox('meta', Buffer.alloc(8), 1)])), null)
    assert.equal(sniffRasterImageDimensions(PNG), null)
    assert.equal(sniffRasterImageDimensions(WEBP), null)
    assert.equal(sniffRasterImageDimensions(Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x01])), null)
    assert.equal(isTinyProductImage(null), false)
  })

  it('skips tiny UI raster icons in persistProductImages while keeping real product photos', async () => {
    const mediaDir = workDir()
    const { fetcher } = stubFetcher({
      'https://cdn.example.com/icon-16.png': { buffer: makePngWithDims(16, 16), mime: 'image/png' },
      'https://cdn.example.com/pin-12x14.gif': { buffer: makeGifWithDims(12, 14), mime: 'image/gif' },
      'https://cdn.example.com/bar-1x300.jpg': { buffer: makeJpegWithDims(1, 300), mime: 'image/jpeg' },
      'https://cdn.example.com/badge-48.png': { buffer: makePngWithDims(48, 48), mime: 'image/png' },
      'https://cdn.example.com/product.png': { buffer: makePngWithDims(350, 955), mime: 'image/png' },
      'https://cdn.example.com/swatch.jpg': { buffer: makeJpegWithDims(140, 140), mime: 'image/jpeg' },
    })

    const rows = await persistProductImages({
      images: [
        'https://cdn.example.com/icon-16.png',
        'https://cdn.example.com/pin-12x14.gif',
        'https://cdn.example.com/bar-1x300.jpg',
        'https://cdn.example.com/badge-48.png',
        'https://cdn.example.com/product.png',
        'https://cdn.example.com/swatch.jpg',
      ],
      url: 'https://shop.example.com/p/mascara',
      mediaDir,
      fetcher,
    })

    assert.equal(rows.length, 2)
    assert.equal(rows[0].original_name.includes('-05-'), true)
    assert.equal(rows[1].original_name.includes('-06-'), true)
  })

  it('downloads candidate images concurrently while preserving slot order', async () => {
    const urls = [
      'https://cdn.example.com/1.png',
      'https://cdn.example.com/2.png',
      'https://cdn.example.com/3.png',
      'https://cdn.example.com/4.png',
    ]
    let inFlight = 0
    let maxInFlight = 0
    const start = performance.now()
    const downloaded = await downloadProductImages({
      images: urls,
      fetcher: async () => {
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 80))
        inFlight -= 1
        return {
          ok: true,
          headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'image/png' : null) },
          body: new Response(makePngWithDims(300, 300)).body,
        }
      },
    })
    const elapsedMs = performance.now() - start
    assert.equal(maxInFlight, 4)
    assert.equal(elapsedMs < 240, true, `expected concurrent download under 240ms, got ${Math.round(elapsedMs)}ms`)
    assert.deepEqual(downloaded.map((row) => row.index), [0, 1, 2, 3])
  })

  it('property: PNG/GIF dimensions round-trip and tiny threshold matches exact bounds', () => {
    fc.assert(fc.property(
      fc.integer({ min: 1, max: 4000 }),
      fc.integer({ min: 1, max: 4000 }),
      (width, height) => {
        const pngDims = sniffRasterImageDimensions(makePngWithDims(width, height))
        const gifDims = sniffRasterImageDimensions(makeGifWithDims(width, height))
        assert.deepEqual(pngDims, { width, height })
        assert.deepEqual(gifDims, { width, height })
        const expectedTiny = Math.min(width, height) < PRODUCT_IMAGE_MIN_SIDE
          || Math.max(width, height) < PRODUCT_IMAGE_MIN_LONG_EDGE
        assert.equal(isTinyProductImage(pngDims), expectedTiny)
      },
    ), { numRuns: 100 })
  })
})
