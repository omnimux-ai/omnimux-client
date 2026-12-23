import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { link as fsLink, open as fsOpen } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { resolveProductsPaths } from './paths.js'
import { ensureSafeMediaDir, writeAtomicExclusive } from './media-fs.js'
import { persistProductImages } from './product-images.js'
import { publicFetch } from './public-fetch.js'
import { SCREENSHOT_REASON, SCREENSHOT_STATUS, outcomeOf } from './screenshot-contract.js'
import { captureSiteScreenshots, isConfirmedBlankPng, isSuspectedBlankFrame } from './site-shots.js'
import { persistSiteScreenshots } from './site-shots-store.js'

const roots = []
afterEach(() => {
  while (roots.length > 0) {
    rmSync(roots.pop(), { recursive: true, force: true })
  }
})

function workDir() {
  const dir = mkdtempSync(join(tmpdir(), 'products-sec-'))
  roots.push(dir)
  return dir
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

describe('omnimux-products security hardening regressions', () => {
  it('blocks non-standard ports in publicFetch and destroys upstream req when compressed stream closes early', async () => {
    for (const badUrl of [
      'https://example.com:8080/p',
      'http://example.com:6379/p',
      'http://example.com:443/p',
      'https://example.com:80/p',
    ]) {
      await assert.rejects(
        publicFetch(badUrl, {}, {
          request: () => {
            assert.fail(`must not dial ${badUrl}`)
          },
        }),
        /standard port/,
      )
    }

    let reqDestroyed = 0
    let incomingDestroyed = 0
    const gzipRes = await publicFetch('https://example.com/large.html', {}, {
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      request: (_target, options, done) => {
        const req = new EventEmitter()
        req.destroyed = false
        req.destroy = () => {
          req.destroyed = true
          reqDestroyed += 1
        }
        req.end = () => options.lookup('example.com', {}, (err) => {
          if (err) { req.emit('error', err); return }
          const incoming = new Readable({ read() {} })
          incoming.statusCode = 200
          incoming.headers = { 'content-encoding': 'gzip', 'content-type': 'text/html' }
          incoming.once('close', () => { incomingDestroyed += 1 })
          done(incoming)
        })
        return req
      },
    })
    await gzipRes.body?.cancel()
    await new Promise((r) => setTimeout(r, 15))
    assert.equal(incomingDestroyed >= 1, true, 'closing compressed response body must destroy incoming socket stream')
    assert.equal(reqDestroyed >= 1, true, 'closing compressed response body must destroy underlying req')
  })

  it('rejects SVG and spoofed non-raster bytes, re-extensions raster mismatches, blocks symlink ancestors, and retries EEXIST in persistProductImages', async () => {
    const mediaDir = join(workDir(), 'media')
    const jpgBytes = Buffer.from('ffd8ffe000104a4649460001', 'hex')
    const rows = await persistProductImages({
      images: [
        'https://cdn.example.com/icon.svg',
        'https://cdn.example.com/spoof.png',
        'https://cdn.example.com/photo.png',
      ],
      url: 'https://shop.example.com/p/magic',
      mediaDir,
      fetcher: async (u) => {
        if (u.endsWith('/icon.svg')) {
          return new Response('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml' },
          })
        }
        if (u.endsWith('/spoof.png')) {
          return new Response('<svg onload="alert(1)"/>', {
            status: 200,
            headers: { 'content-type': 'image/png' },
          })
        }
        return new Response(jpgBytes, { status: 200, headers: { 'content-type': 'image/png' } })
      },
    })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].original_name.endsWith('.jpg'), true, 'sniffed JPEG magic must determine persisted extension')

    const base = workDir()
    const home = join(base, 'home')
    const escapeTarget = join(base, 'outside')
    mkdirSync(home, { recursive: true })
    mkdirSync(escapeTarget, { recursive: true })
    symlinkSync(escapeTarget, join(home, 'omnimux'))
    const paths = resolveProductsPaths({ homeDir: home })
    const symRows = await persistProductImages({
      images: ['https://cdn.example.com/a.png'],
      url: 'https://shop.example.com/p/sym',
      paths,
      fetcher: async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
    })
    assert.deepEqual(symRows, [])
    assert.deepEqual(readdirSync(escapeTarget), [])

    const colDir = join(workDir(), 'collision')
    mkdirSync(colDir, { recursive: true })
    const existing = join(colDir, 'preexisting.png')
    writeFileSync(existing, 'keep-me')
    let linkCalls = 0
    const colRows = await persistProductImages({
      images: ['https://cdn.example.com/a.png'],
      url: 'https://shop.example.com/p/retry',
      mediaDir: colDir,
      fetcher: async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
      deps: {
        link: async (src, dst) => {
          linkCalls += 1
          if (linkCalls === 1) {
            const err = new Error('collision')
            err.code = 'EEXIST'
            throw err
          }
          return fsLink(src, dst)
        },
      },
    })
    assert.equal(colRows.length, 1)
    assert.equal(linkCalls, 2)
    assert.equal(existsSync(existing), true)
    assert.equal(readFileSync(existing, 'utf8'), 'keep-me')
  })

  it('rejects symlink ancestors under trustedRoot and retries EEXIST collisions in persistSiteScreenshots', async () => {
    const base = workDir()
    const home = join(base, 'home')
    const escapeTarget = join(base, 'outside')
    mkdirSync(home, { recursive: true })
    mkdirSync(escapeTarget, { recursive: true })
    symlinkSync(escapeTarget, join(home, 'omnimux'))
    const paths = resolveProductsPaths({ homeDir: home })
    const symRows = await persistSiteScreenshots({
      url: 'https://platform.example.com/',
      paths,
      outcomes: [outcomeOf('desktop', true, { width: 1440, height: 900 }, PNG.length, null, PNG)],
    })
    assert.deepEqual(symRows, [])
    assert.deepEqual(readdirSync(escapeTarget), [])

    const mediaDir = join(workDir(), 'collision-shots')
    mkdirSync(mediaDir, { recursive: true })
    const sentinel = join(mediaDir, 'keep-shot.png')
    writeFileSync(sentinel, 'sentinel')
    let linkCalls = 0
    const colRows = await persistSiteScreenshots({
      url: 'https://platform.example.com/',
      mediaDir,
      outcomes: [outcomeOf('desktop', true, { width: 1440, height: 900 }, PNG.length, null, PNG)],
      deps: {
        link: async (src, dst) => {
          linkCalls += 1
          if (linkCalls === 1) {
            const err = new Error('collision')
            err.code = 'EEXIST'
            throw err
          }
          return fsLink(src, dst)
        },
      },
    })
    assert.equal(colRows.length, 1)
    assert.equal(linkCalls, 2)
    assert.equal(readFileSync(sentinel, 'utf8'), 'sentinel')
  })

  it('keeps media writes inside real directories when the configured storage root has an alias', async () => {
    const base = workDir()
    const storage = join(base, 'storage')
    const alias = join(base, 'alias')
    mkdirSync(storage)
    symlinkSync(storage, alias, 'junction')

    for (const homeDir of [alias, join(alias, 'home')]) {
      const paths = resolveProductsPaths({ homeDir })
      let fetches = 0
      const images = await persistProductImages({
        images: ['https://cdn.example.com/image.png'],
        paths,
        fetcher: async () => {
          fetches += 1
          return new Response(PNG, { headers: { 'content-type': 'image/png' } })
        },
      })
      const screenshots = await persistSiteScreenshots({
        paths,
        outcomes: [outcomeOf('desktop', true, { width: 1440, height: 900 }, PNG.length, null, PNG)],
      })
      assert.deepEqual(images, [])
      assert.deepEqual(screenshots, [])
      assert.equal(fetches, 0, 'invalid media storage must be rejected before fetching')
      assert.deepEqual(readdirSync(storage), [], 'setup must not create directories through an alias')
    }
  })

  it('rejects mid-download media directory symlink swap (TOCTOU) before creating or publishing files', async () => {
    const base = workDir()
    const home = join(base, 'home')
    const escapeTarget = join(base, 'outside')
    const paths = resolveProductsPaths({ homeDir: home })
    mkdirSync(paths.mediaDir, { recursive: true })
    mkdirSync(escapeTarget, { recursive: true })

    const rows = await persistProductImages({
      images: ['https://cdn.example.com/a.png'],
      url: 'https://shop.example.com/p/toctou',
      paths,
      fetcher: async () => {
        // Simulate external process replacing the verified mediaDir with a symlink during async fetch.
        rmSync(paths.mediaDir, { recursive: true, force: true })
        symlinkSync(escapeTarget, paths.mediaDir)
        return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } })
      },
    })

    assert.deepEqual(rows, [])
    assert.deepEqual(readdirSync(escapeTarget), [])

    // Also simulate parent directory symlink swap DURING the filesystem write window (after ensureSafeMediaDir, inside open -> before link).
    const base2 = workDir()
    const home2 = join(base2, 'home')
    const escapeTarget2 = join(base2, 'outside')
    const paths2 = resolveProductsPaths({ homeDir: home2 })
    mkdirSync(paths2.mediaDir, { recursive: true })
    mkdirSync(escapeTarget2, { recursive: true })
    writeFileSync(join(escapeTarget2, 'foreign.png'), 'keep-foreign')
    let swapLinkCalls = 0
    let swapWriteCalls = 0
    const midWriteRows = await persistProductImages({
      images: ['https://cdn.example.com/a.png'],
      url: 'https://shop.example.com/p/midwrite-toctou',
      paths: paths2,
      fetcher: async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
      deps: {
        open: async (file, flags, mode) => {
          const handle = await fsOpen(file, flags, mode)
          rmSync(paths2.mediaDir, { recursive: true, force: true })
          symlinkSync(escapeTarget2, paths2.mediaDir)
          return {
            stat: () => handle.stat(),
            chmod: (m) => handle.chmod(m),
            writeFile: async (buf) => {
              swapWriteCalls += 1
              return handle.writeFile(buf)
            },
            sync: () => handle.sync(),
            close: () => handle.close(),
          }
        },
        link: async (src, dst) => {
          swapLinkCalls += 1
          return fsLink(src, dst)
        },
      },
    })
    assert.deepEqual(midWriteRows, [])
    assert.equal(swapWriteCalls, 0, 'mid-write swapped parent dir must abort before handle.writeFile() is called')
    assert.equal(swapLinkCalls, 0, 'mid-write swapped parent dir must fail before link() is ever called')
    assert.deepEqual(readdirSync(escapeTarget2), ['foreign.png'])
    assert.equal(readFileSync(join(escapeTarget2, 'foreign.png'), 'utf8'), 'keep-foreign')

    // Missing handle.stat() refuses to write and refuses to unlink temp without a recorded inode.
    const base3 = workDir()
    const paths3 = resolveProductsPaths({ homeDir: join(base3, 'home') })
    await ensureSafeMediaDir(paths3.mediaDir, { trustedRoot: paths3.trustedRoot })
    let noStatWrites = 0
    let noStatRmCalls = 0
    let openTmpHandle = null
    await assert.rejects(
      () => writeAtomicExclusive(join(paths3.mediaDir, 'no-stat.png'), PNG, {
        trustedRoot: paths3.trustedRoot,
        open: async (file, flags, mode) => {
          openTmpHandle = await fsOpen(file, flags, mode)
          return {
            writeFile: async (buf) => {
              noStatWrites += 1
              return openTmpHandle.writeFile(buf)
            },
            sync: () => openTmpHandle.sync(),
            close: () => openTmpHandle.close(),
          }
        },
        rm: async () => {
          noStatRmCalls += 1
        },
      }),
      /ownership/,
    )
    assert.equal(noStatWrites, 0)
    assert.equal(noStatRmCalls, 0)

    // Batch rollback skips unowned replacements (inode swap) in both product-images and site-shots-store.
    const base4 = workDir()
    const paths4 = resolveProductsPaths({ homeDir: join(base4, 'home') })
    const imgTargets = []
    let imgCall = 0
    const imgSwappedRollback = await persistProductImages({
      images: ['https://cdn.example.com/1.png', 'https://cdn.example.com/2.png'],
      url: 'https://shop.example.com/p/rollback-ownership',
      paths: paths4,
      fetcher: async () => new Response(PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
      deps: {
        write: async (file, buffer) => {
          imgCall += 1
          if (imgCall === 1) {
            writeFileSync(file, buffer)
            imgTargets.push(file)
            return
          }
          // Write replacement while original still exists so ext4/tmpfs allocates a distinct inode, then swap atomically.
          const replacement = `${imgTargets[0]}.foreign`
          writeFileSync(replacement, 'foreign-replaced-image')
          renameSync(replacement, imgTargets[0])
          throw new Error('second-image-failed')
        },
      },
    })
    assert.deepEqual(imgSwappedRollback, [])
    assert.equal(readFileSync(imgTargets[0], 'utf8'), 'foreign-replaced-image')

    const base5 = workDir()
    const paths5 = resolveProductsPaths({ homeDir: join(base5, 'home') })
    const shotTargets = []
    let shotCall = 0
    const shotSwappedRollback = await persistSiteScreenshots({
      url: 'https://platform.example.com/',
      paths: paths5,
      outcomes: [
        outcomeOf('desktop', true, { width: 1440, height: 900 }, 8, null, Buffer.from('frame-a')),
        outcomeOf('mobile', true, { width: 390, height: 844 }, 8, null, Buffer.from('frame-b')),
      ],
      deps: {
        write: async (file, buffer) => {
          shotCall += 1
          if (shotCall === 1) {
            writeFileSync(file, buffer)
            shotTargets.push(file)
            return
          }
          const replacement = `${shotTargets[0]}.foreign`
          writeFileSync(replacement, 'foreign-replaced-shot')
          renameSync(replacement, shotTargets[0])
          throw new Error('second-shot-failed')
        },
      },
    })
    assert.deepEqual(shotSwappedRollback, [])
    assert.equal(readFileSync(shotTargets[0], 'utf8'), 'foreign-replaced-shot')
  })

  it('marks viewport CAPTURE_FAILED when frame stays blank after retry, while accepting valid low-byte (<15KB) non-blank PNGs', async () => {
    const pageUrl = 'https://platform.example.com/'
    const noSleep = () => Promise.resolve()

    const blankStub = Buffer.alloc(4096)
    blankStub[0] = 0x89
    blankStub[1] = 0x50
    blankStub[2] = 0x4e
    blankStub[3] = 0x47
    blankStub.writeUInt32BE(1440, 16)
    blankStub.writeUInt32BE(900, 20)

    const stubResult = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/blank',
        userDataDir: '/tmp/omnimux-shots-blank-retry',
        async dispose() {},
      }),
      attach: async () => ({
        async navigate() {},
        async capture() { return blankStub },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(stubResult.report.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(stubResult.outcomes[0].ok, false)
    assert.equal(stubResult.outcomes[0].reason, SCREENSHOT_REASON.CAPTURE_FAILED)

    function pngChunk(type, data) {
      const len = Buffer.alloc(4)
      len.writeUInt32BE(data.length, 0)
      const typeBuf = Buffer.from(type, 'ascii')
      const crc = Buffer.alloc(4)
      crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])) >>> 0, 0)
      return Buffer.concat([len, typeBuf, data, crc])
    }
    function buildRgbaPng(width, height, fillRowFn) {
      const sig = Buffer.from('89504e470d0a1a0a', 'hex')
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(width, 0)
      ihdr.writeUInt32BE(height, 4)
      ihdr[8] = 8
      ihdr[9] = 6
      const stride = width * 4
      const raw = Buffer.alloc(height * (1 + stride))
      for (let y = 0; y < height; y += 1) {
        const rowStart = y * (1 + stride)
        raw[rowStart] = 0
        fillRowFn(raw, rowStart + 1, y, width)
      }
      const idat = deflateSync(raw, { level: 9 })
      return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))])
    }

    const lowByteValidPng = buildRgbaPng(1440, 900, (buf, off, y, w) => {
      const fill = y < 40 ? 0x10 : 0xff
      for (let x = 0; x < w; x += 1) {
        const px = off + x * 4
        buf[px] = fill
        buf[px + 1] = fill
        buf[px + 2] = fill
        buf[px + 3] = 0xff
      }
    })
    assert.equal(lowByteValidPng.length < 15360, true)
    assert.equal(isSuspectedBlankFrame(lowByteValidPng), true)
    assert.equal(isConfirmedBlankPng(lowByteValidPng), false)

    // Stripping IEND (truncated PNG) or corrupting a chunk CRC must be rejected even if early scanlines have variance.
    const truncatedPng = lowByteValidPng.subarray(0, lowByteValidPng.length - 12)
    assert.equal(isConfirmedBlankPng(truncatedPng), true)
    const badCrcPng = Buffer.from(lowByteValidPng)
    badCrcPng[badCrcPng.length - 1] ^= 0xff
    assert.equal(isConfirmedBlankPng(badCrcPng), true)

    const truncatedRes = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/truncated',
        userDataDir: '/tmp/omnimux-shots-truncated',
        async dispose() {},
      }),
      attach: async () => ({
        async navigate() {},
        async capture() { return truncatedPng },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(truncatedRes.report.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(truncatedRes.outcomes[0].ok, false)
    assert.equal(truncatedRes.outcomes[0].reason, SCREENSHOT_REASON.CAPTURE_FAILED)

    let lowByteCalls = 0
    const validRes = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/low-byte-valid',
        userDataDir: '/tmp/omnimux-shots-low-valid',
        async dispose() {},
      }),
      attach: async () => ({
        async navigate() {},
        async capture() {
          lowByteCalls += 1
          return lowByteValidPng
        },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(lowByteCalls >= 2, true)
    assert.equal(validRes.report.status, SCREENSHOT_STATUS.CAPTURED)
    assert.equal(validRes.outcomes[0].ok, true)
    assert.equal(validRes.outcomes[1].ok, true)

    const solidBlackPng = buildRgbaPng(1440, 900, (buf, off, _y, w) => {
      for (let x = 0; x < w; x += 1) {
        const px = off + x * 4
        buf[px] = 0
        buf[px + 1] = 0
        buf[px + 2] = 0
        buf[px + 3] = 0xff
      }
    })
    assert.equal(solidBlackPng.length < 15360, true)
    assert.equal(isConfirmedBlankPng(solidBlackPng), true)

    const solidRes = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/solid-black',
        userDataDir: '/tmp/omnimux-shots-solid-black',
        async dispose() {},
      }),
      attach: async () => ({
        async navigate() {},
        async capture() { return solidBlackPng },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(solidRes.report.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(solidRes.outcomes[0].ok, false)
    assert.equal(solidRes.outcomes[0].reason, SCREENSHOT_REASON.CAPTURE_FAILED)

    // Two 12-byte truncated frames (bypassing suspected-blank size check on retry) must still fail validation.
    const tinyTruncated = Buffer.from('89504e470d0a1a0a0000000d', 'hex')
    let twoTinyCalls = 0
    const twoTinyRes = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/tiny-trunc',
        userDataDir: '/tmp/omnimux-shots-tiny-trunc',
        async dispose() {},
      }),
      attach: async () => ({
        async navigate() {},
        async capture() {
          twoTinyCalls += 1
          return tinyTruncated
        },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(twoTinyCalls >= 2, true)
    assert.equal(twoTinyRes.report.status, SCREENSHOT_STATUS.FAILED)
    assert.equal(twoTinyRes.outcomes[0].reason, SCREENSHOT_REASON.CAPTURE_FAILED)

    // Initial valid low-byte non-blank frame is preserved if retry returns a corrupted 12-byte frame.
    const shotSeq = { desktop: 0, mobile: 0 }
    const validKeptRes = await captureSiteScreenshots({
      url: pageUrl,
      kind: 'digital',
      locate: () => '/bin/chrome',
      launch: async () => ({
        child: null,
        port: 9222,
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/browser/kept-valid',
        userDataDir: '/tmp/omnimux-shots-kept-valid',
        async dispose() {},
      }),
      attach: async (_handle, spec) => ({
        async navigate() {},
        async capture() {
          shotSeq[spec.kind] += 1
          return shotSeq[spec.kind] === 1 ? lowByteValidPng : tinyTruncated
        },
        async close() {},
      }),
      sleep: noSleep,
      settleMs: 10,
      retrySettleMs: 10,
    })
    assert.equal(validKeptRes.report.status, SCREENSHOT_STATUS.CAPTURED)
    assert.equal(validKeptRes.outcomes[0].bytes, lowByteValidPng.length)

    // 16-bit grayscale PNGs (colorType=0, bitDepth=16): uniform solid is blank, varied pixel is non-blank.
    function buildGray16Png(width, height, uniform) {
      const sig = Buffer.from('89504e470d0a1a0a', 'hex')
      const ihdr = Buffer.alloc(13)
      ihdr.writeUInt32BE(width, 0)
      ihdr.writeUInt32BE(height, 4)
      ihdr.writeUInt8(16, 8)
      ihdr.writeUInt8(0, 9)
      const stride = width * 2
      const raw = Buffer.alloc(height * (1 + stride))
      for (let y = 0; y < height; y += 1) {
        const rowOff = y * (1 + stride)
        raw.writeUInt8(0, rowOff)
        for (let x = 0; x < width; x += 1) {
          const val = !uniform && x === 0 && y === 0 ? 0xffff : 0x1234
          raw.writeUInt16BE(val, rowOff + 1 + x * 2)
        }
      }
      return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', Buffer.alloc(0))])
    }
    const uniformGray16 = buildGray16Png(1440, 900, true)
    const variedGray16 = buildGray16Png(1440, 900, false)
    assert.equal(uniformGray16.length < 15360, true)
    assert.equal(variedGray16.length < 15360, true)
    assert.equal(isSuspectedBlankFrame(uniformGray16), true)
    assert.equal(isConfirmedBlankPng(uniformGray16), true)
    assert.equal(isConfirmedBlankPng(variedGray16), false)

    // W3C PNG strictness: reject unknown critical chunk, tRNS before PLTE, and oversized palette for bitDepth;
    // accept valid 1-bit indexed PNG with PLTE <= 2 and tRNS after PLTE.
    const ihdr2x1 = Buffer.alloc(13)
    ihdr2x1.writeUInt32BE(2, 0)
    ihdr2x1.writeUInt32BE(1, 4)
    ihdr2x1.writeUInt8(8, 8)
    ihdr2x1.writeUInt8(6, 9)
    const ok2x1Idat = deflateSync(Buffer.from([0, 0x10, 0x20, 0x30, 0xff, 0xf0, 0x40, 0x50, 0xff]))
    const unknownCritical = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdr2x1),
      pngChunk('FAKE', Buffer.from('crit')),
      pngChunk('IDAT', ok2x1Idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    assert.equal(isConfirmedBlankPng(unknownCritical), true)

    const ihdrIdx1 = Buffer.alloc(13)
    ihdrIdx1.writeUInt32BE(2, 0)
    ihdrIdx1.writeUInt32BE(1, 4)
    ihdrIdx1.writeUInt8(1, 8)
    ihdrIdx1.writeUInt8(3, 9)
    const idx1Idat = deflateSync(Buffer.from([0, 0x80]))
    const trnsBeforePlte = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdrIdx1),
      pngChunk('tRNS', Buffer.from([0xff, 0x80])),
      pngChunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255])),
      pngChunk('IDAT', idx1Idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    assert.equal(isConfirmedBlankPng(trnsBeforePlte), true)

    const oversizedPlte = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdrIdx1),
      pngChunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255, 1, 2, 3])),
      pngChunk('IDAT', idx1Idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    assert.equal(isConfirmedBlankPng(oversizedPlte), true)

    const validIndexed1Bit = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdrIdx1),
      pngChunk('PLTE', Buffer.from([0, 0, 0, 255, 255, 255])),
      pngChunk('tRNS', Buffer.from([0xff, 0x80])),
      pngChunk('IDAT', idx1Idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    assert.equal(isConfirmedBlankPng(validIndexed1Bit), false)

    // Chunk type bytes with high bit set (>= 0x80) must be rejected before ASCII decoding.
    const highBitTypeBuf = Buffer.from([0x74 | 0x80, 0x45, 0x58, 0x74])
    const highBitData = Buffer.from('k\0v')
    const highBitLen = Buffer.alloc(4)
    highBitLen.writeUInt32BE(highBitData.length, 0)
    const highBitCrc = Buffer.alloc(4)
    highBitCrc.writeUInt32BE(crc32(Buffer.concat([highBitTypeBuf, highBitData])) >>> 0, 0)
    const highBitChunkPng = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      pngChunk('IHDR', ihdr2x1),
      highBitLen,
      highBitTypeBuf,
      highBitData,
      highBitCrc,
      pngChunk('IDAT', ok2x1Idat),
      pngChunk('IEND', Buffer.alloc(0)),
    ])
    assert.equal(isConfirmedBlankPng(highBitChunkPng), true)
  })
})
