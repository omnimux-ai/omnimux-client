import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, linkSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { apply as applyProducts } from './index.js'
import { createLibraryStore } from './library.js'
import { createProductMediaProvider, resolveProductManagedMedia, verifyContainedProductMediaFile } from './media-provider.js'
import { resolveProductsPaths } from './paths.js'

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MP4_MAGIC = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00])

function makeWorkspace() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-products-media-provider-')))
  temps.push(home)
  const paths = resolveProductsPaths({ homeDir: home })
  mkdirSync(paths.mediaDir, { recursive: true })
  const library = createLibraryStore({ paths })
  const provider = createProductMediaProvider({ library, paths })
  return { home, paths, library, provider }
}

async function collectBytes(stream) {
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}

describe('omnimux-products product-media provider and managed media resolver', () => {
  it('stats, streams with range slicing, and resolves @product/@products/@产品 virtual refs and registered paths', async () => {
    const { paths, library, provider } = makeWorkspace()
    const pngBytes = Buffer.concat([PNG_MAGIC, Buffer.from('product-cover-png-bytes')])
    const pngSha = createHash('sha256').update(pngBytes).digest('hex')
    const pngPath = join(paths.mediaDir, 'cover.png')
    writeFileSync(pngPath, pngBytes)

    const mp4Bytes = Buffer.concat([MP4_MAGIC, Buffer.from('product-demo-video-bytes-012345')])
    const mp4Sha = createHash('sha256').update(mp4Bytes).digest('hex')
    const mp4Path = join(paths.mediaDir, 'demo.mp4')
    writeFileSync(mp4Path, mp4Bytes)

    const product = library.add({
      name: '双管睫毛膏',
      selling_points: '温水可卸纤长浓密',
      media: [
        { real_path: pngPath, original_name: 'hero-cover.png' },
        { real_path: mp4Path, original_name: 'demo-clip.mp4' },
      ],
    })
    const coverId = product.media[0].id
    const videoId = product.media[1].id

    const handle = { v: 1, scope: 'product-media', productId: product.id, mediaId: coverId }
    const st = await provider.stat(handle)
    assert.equal(st.status, 'ok')
    assert.equal(st.exists, true)
    assert.equal(st.currentSha256, pngSha)
    assert.equal(st.mimeType, 'image/png')
    assert.equal(st.displayName, 'hero-cover.png')
    assert.deepEqual(st.canonicalHandle, { ...handle, sha256: pngSha })

    const opened = await provider.open({ ...handle, sha256: pngSha })
    assert.deepEqual(await collectBytes(opened.openRange(4, 15)), pngBytes.subarray(4, 16))

    const videoStat = await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: videoId })
    assert.equal(videoStat.status, 'ok')
    assert.equal(videoStat.currentSha256, mp4Sha)
    assert.equal(videoStat.mimeType, 'video/mp4')

    const deps = { library, paths }
    for (const ref of [
      `@product/${product.id}`,
      `@product/${product.id}.png`,
      `@products/${product.id}`,
      `@产品/${product.handle}`,
      pngPath,
    ]) {
      const res = resolveProductManagedMedia(deps, ref)
      assert.equal(res.ok, true, ref)
      assert.equal(res.productId, product.id)
      assert.equal(res.mediaId, coverId)
    }
    const videoByRef = resolveProductManagedMedia(deps, `@product/${product.id}/${videoId}`)
    assert.equal(videoByRef.ok, true)
    assert.equal(videoByRef.mediaId, videoId)
    assert.equal(resolveProductManagedMedia(deps, mp4Path).mediaId, videoId)

    // cover_media_id takes precedence over is_primary / first media entry when mediaId is omitted.
    const customCover = library.update(product.id, { cover_media_id: videoId })
    assert.equal(customCover.cover_media_id, videoId)
    const defaultAfterCover = resolveProductManagedMedia(deps, `@product/${product.id}`)
    assert.equal(defaultAfterCover.ok, true)
    assert.equal(defaultAfterCover.mediaId, videoId)
  })

  it('rejects digest mismatch, missing records, non-media/active payloads, orphan files, and leaf/ancestor symlink escapes', async () => {
    const { home, paths, library, provider } = makeWorkspace()
    const validPng = join(paths.mediaDir, 'valid.png')
    writeFileSync(validPng, Buffer.concat([PNG_MAGIC, Buffer.from('ok')]))

    const spoofSvg = join(paths.mediaDir, 'svg.png')
    writeFileSync(spoofSvg, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

    const paddedHtml = join(paths.mediaDir, 'padded.png')
    writeFileSync(paddedHtml, `<!-- ${'x'.repeat(3000)} --><html><script>alert(1)</script></html>`)

    const iframeHtml = join(paths.mediaDir, 'iframe.png')
    writeFileSync(iframeHtml, '<iframe src="https://evil.example"></iframe>')

    const orphan = join(paths.mediaDir, 'orphan.png')
    writeFileSync(orphan, Buffer.concat([PNG_MAGIC, Buffer.from('orphan')]))

    const outside = join(home, 'outside.png')
    writeFileSync(outside, Buffer.concat([PNG_MAGIC, Buffer.from('secret')]))

    const realSubdir = join(paths.mediaDir, 'sub')
    mkdirSync(realSubdir, { recursive: true })
    const replacedPath = join(paths.mediaDir, 'replaced.png')
    writeFileSync(replacedPath, Buffer.concat([PNG_MAGIC, Buffer.from('orig')]))

    const product = library.add({
      name: '校验测试商品',
      selling_points: '安全校验测试',
      media: [
        { real_path: validPng, original_name: 'valid.png' },
        { real_path: spoofSvg, original_name: 'svg.png' },
        { real_path: paddedHtml, original_name: 'padded.png' },
        { real_path: iframeHtml, original_name: 'iframe.png' },
        { real_path: replacedPath, original_name: 'replaced.png' },
      ],
    })
    const [mValid, mSvg, mPadded, mIframe, mReplaced] = product.media

    // Digest mismatch
    const wrongHandle = { v: 1, scope: 'product-media', productId: product.id, mediaId: mValid.id, sha256: '0'.repeat(64) }
    assert.equal((await provider.stat(wrongHandle)).status, 'digest_mismatch')
    await assert.rejects(() => provider.open(wrongHandle), (err) => err.code === 'media-version-mismatch')

    // Missing product / media
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: 'prd_absent', mediaId: 'med_1' })).status, 'not_found')
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: 'med_absent' })).status, 'not_found')

    // Non-media magic payloads spoofed as .png
    for (const bad of [mSvg, mPadded, mIframe]) {
      const h = { v: 1, scope: 'product-media', productId: product.id, mediaId: bad.id }
      assert.equal((await provider.stat(h)).status, 'unsupported')
      await assert.rejects(() => provider.open(h), (err) => err.code === 'unsupported-media')
    }

    // Replace registered leaf with symlink -> outside
    unlinkSync(replacedPath)
    symlinkSync(outside, replacedPath)
    const symHandle = { v: 1, scope: 'product-media', productId: product.id, mediaId: mReplaced.id }
    assert.equal((await provider.stat(symHandle)).status, 'access_denied')
    await assert.rejects(() => provider.open(symHandle), (err) => err.code === 'access-denied')

    // Ancestor dir symlink escaping mediaDir
    const outsideDir = join(home, 'outside-dir')
    mkdirSync(outsideDir, { recursive: true })
    const escapedFile = join(outsideDir, 'escaped.png')
    writeFileSync(escapedFile, Buffer.concat([PNG_MAGIC, Buffer.from('escaped')]))
    const linkDir = join(paths.mediaDir, 'linked')
    symlinkSync(outsideDir, linkDir)
    const ancestorSymFile = join(linkDir, 'escaped.png')
    assert.equal(resolveProductManagedMedia({ library, paths }, ancestorSymFile).ok, false)

    // Unregistered orphan file, outside file, and traversal ref
    assert.equal(resolveProductManagedMedia({ library, paths }, orphan).ok, false)
    assert.equal(resolveProductManagedMedia({ library, paths }, outside).ok, false)
    assert.equal(resolveProductManagedMedia({ library, paths }, '@product/../escape.png').ok, false)
    assert.equal(resolveProductManagedMedia({ library, paths }, '@product/prd_absent').ok, false)

    // Error messages never leak host paths
    const denied = resolveProductManagedMedia({ library, paths }, replacedPath)
    assert.equal(denied.ok, false)
    assert.equal(denied.message.includes(home), false)

    // Non-OS symlinked mediaDir root itself is denied.
    const symlinkMediaDir = join(home, 'symlink-media-root')
    symlinkSync(paths.mediaDir, symlinkMediaDir)
    const symRootCheck = verifyContainedProductMediaFile(join(symlinkMediaDir, 'valid.png'), symlinkMediaDir)
    assert.equal(symRootCheck.ok, false)
    assert.equal(symRootCheck.reason, 'path-denied')
    assert.equal(symRootCheck.message.includes(home), false)
    const symRootResolve = resolveProductManagedMedia({ library, paths: { ...paths, mediaDir: symlinkMediaDir } }, `@product/${product.id}`)
    assert.equal(symRootResolve.ok, false)
    assert.equal(symRootResolve.reason, 'path-denied')
  })

  it('enforces strict magic-byte/extension matching, rejects UTF-16LE BOM and weak prefixes, prevents hardlink MIME poisoning, and honors rangeSignal', async () => {
    const { paths, library, provider } = makeWorkspace()
    const utf16Svg = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf16le')])
    const weakId3 = Buffer.from('ID3<script>alert(1)</script>')
    const weakFlac = Buffer.from('fLaC<script>alert(1)</script>')
    const weakOgg = Buffer.from('OggS<script>alert(1)</script>')
    const weakBmp = Buffer.from('BM<script>alert(1)</script>')
    const wavMagic = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1')
    const mkvMagic = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('matroska-test')])
    const validId3 = Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x00, 0x00])
    const validFlac = Buffer.from([0x66, 0x4c, 0x61, 0x43, 0x00, 0x00, 0x00, 0x22])
    const validOgg = Buffer.from([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00])
    const validBmp = Buffer.alloc(16, 0)
    validBmp[0] = 0x42
    validBmp[1] = 0x4d
    const dotDotName = join(paths.mediaDir, '..lead.png')
    const validPng = join(paths.mediaDir, 'real.png')
    const hardlinkMp4 = join(paths.mediaDir, 'hardlink.mp4')
    const pngPayload = Buffer.concat([PNG_MAGIC, Buffer.from('real-png-hardlink-data')])
    writeFileSync(validPng, pngPayload)
    linkSync(validPng, hardlinkMp4)
    writeFileSync(dotDotName, pngPayload)

    const badFiles = [
      ['bom.mp3', utf16Svg],
      ['bom.aac', utf16Svg],
      ['bom.png', utf16Svg],
      ['weak.mp3', weakId3],
      ['weak.flac', weakFlac],
      ['weak.ogg', weakOgg],
      ['weak.bmp', weakBmp],
      ['mismatch.mp3', pngPayload],
      ['mismatch.mp4', wavMagic],
    ]
    const goodFiles = [
      ['ok.mkv', mkvMagic, 'video/x-matroska'],
      ['ok.mp3', validId3, 'audio/mpeg'],
      ['ok.flac', validFlac, 'audio/flac'],
      ['ok.ogg', validOgg, 'audio/ogg'],
      ['ok.bmp', validBmp, 'image/bmp'],
    ]
    const mediaInputs = [
      { real_path: validPng, original_name: 'real.png' },
      { real_path: hardlinkMp4, original_name: 'hardlink.mp4' },
      { real_path: dotDotName, original_name: '..lead.png' },
    ]
    for (const [name, buf] of badFiles) {
      const p = join(paths.mediaDir, name)
      writeFileSync(p, buf)
      mediaInputs.push({ real_path: p, original_name: name })
    }
    for (const [name, buf] of goodFiles) {
      const p = join(paths.mediaDir, name)
      writeFileSync(p, buf)
      mediaInputs.push({ real_path: p, original_name: name })
    }

    const product = library.add({ name: '魔数严检商品', selling_points: 'strict sniffing', media: mediaInputs })
    const byName = new Map(product.media.map((m) => [m.original_name, m.id]))

    // Hardlink opened as .png first must NOT poison .mp4.
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get('real.png') })).mimeType, 'image/png')
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get('hardlink.mp4') })).status, 'unsupported')

    // Valid filename starting with `..` stays allowed (not mistaken for parent traversal).
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get('..lead.png') })).status, 'ok')

    for (const [name] of badFiles) {
      const st = await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get(name) })
      assert.equal(st.status, 'unsupported', name)
    }
    for (const [name, , expectedMime] of goodFiles) {
      const st = await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get(name) })
      assert.equal(st.status, 'ok', name)
      assert.equal(st.mimeType, expectedMime, name)
    }

    // Per-range abort signal cancels streaming cleanly.
    const opened = await provider.open({ v: 1, scope: 'product-media', productId: product.id, mediaId: byName.get('real.png') })
    const ac = new AbortController()
    ac.abort(new Error('range-aborted'))
    await assert.rejects(() => collectBytes(opened.openRange(0, 10, ac.signal)), /range-aborted/)

    // macOS /var -> /private/var OS root alias check (without realpathSync).
    if (process.platform === 'darwin') {
      const rawHome = mkdtempSync(join(tmpdir(), 'omnimux-products-darwin-root-'))
      temps.push(rawHome)
      const rawPaths = resolveProductsPaths({ homeDir: rawHome })
      mkdirSync(rawPaths.mediaDir, { recursive: true })
      const rawFile = join(rawPaths.mediaDir, 'darwin.png')
      writeFileSync(rawFile, pngPayload)
      assert.equal(verifyContainedProductMediaFile(rawFile, rawPaths.mediaDir).ok, true)
    }
  })

  it('wires productsLibrary.resolveManagedMedia and product-media provider in apply(ctx)', () => {
    const { home } = makeWorkspace()
    const prevHome = process.env.DSH_HOME
    process.env.DSH_HOME = home
    try {
      const provided = new Map()
      const registeredProviders = []
      const mediaResolverMock = {
        registerProvider(p) {
          registeredProviders.push(p)
          return () => {}
        },
      }
      applyProducts({
        provide(name, value) { provided.set(name, value) },
        inject(deps, cb) {
          if (deps.includes('mediaResolver')) {
            cb({ mediaResolver: mediaResolverMock, get: (n) => (n === 'mediaResolver' ? mediaResolverMock : undefined), effect: (fn) => fn() })
          }
        },
        effect(fn) { return fn() },
        get() { return undefined },
        tools: { register() {} },
        systemPrompt: { section() {} },
      })
      const seam = provided.get('productsLibrary')
      assert.ok(seam)
      assert.equal(typeof seam.resolveManagedMedia, 'function')
      assert.equal(registeredProviders.length, 1)
      assert.equal(registeredProviders[0].scope, 'product-media')
    } finally {
      if (prevHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = prevHome
    }
  })

  it('returns not-managed for outside paths and no-local-media for inside paths when mediaDir does not exist yet', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'omnimux-products-uninit-')))
    temps.push(home)
    const paths = resolveProductsPaths({ homeDir: home })
    const library = createLibraryStore({ paths })
    const outsideFile = join(home, 'external.mp4')
    writeFileSync(outsideFile, MP4_MAGIC)
    const insideFile = join(paths.mediaDir, 'missing.mp4')

    const outsideCheck = verifyContainedProductMediaFile(outsideFile, paths.mediaDir)
    assert.equal(outsideCheck.ok, false)
    assert.equal(outsideCheck.reason, 'not-managed')
    assert.equal(outsideCheck.message.includes(home), false)

    const outsideResolved = resolveProductManagedMedia({ library, paths }, outsideFile)
    assert.equal(outsideResolved.ok, false)
    assert.equal(outsideResolved.reason, 'not-managed')
    assert.equal(outsideResolved.message.includes(home), false)

    const insideCheck = verifyContainedProductMediaFile(insideFile, paths.mediaDir)
    assert.equal(insideCheck.ok, false)
    assert.equal(insideCheck.reason, 'no-local-media')

    const insideResolved = resolveProductManagedMedia({ library, paths }, insideFile)
    assert.equal(insideResolved.ok, false)
    assert.equal(insideResolved.reason, 'not-managed')

    const brokenRoot = join(home, 'broken-media-root')
    symlinkSync(join(home, 'nonexistent-target'), brokenRoot)
    const brokenCheck = verifyContainedProductMediaFile(outsideFile, brokenRoot)
    assert.equal(brokenCheck.ok, false)
    assert.equal(brokenCheck.reason, 'path-denied')
    assert.equal(brokenCheck.message.includes(home), false)

    const brokenResolved = resolveProductManagedMedia({ library, paths: { ...paths, mediaDir: brokenRoot } }, outsideFile)
    assert.equal(brokenResolved.ok, false)
    assert.equal(brokenResolved.reason, 'path-denied')
  })

  it('delegates linked asset-ref entries through mediaResolver library-file (incl. subPath & sha mismatch) and rejects dirs/text', async () => {
    const { home, paths, library } = makeWorkspace()
    const folder = join(paths.mediaDir, 'local-dir')
    mkdirSync(folder, { recursive: true })
    const note = join(paths.mediaDir, 'brief.md')
    writeFileSync(note, '# brief')

    const assetBytes = Buffer.concat([PNG_MAGIC, Buffer.from('linked-asset-bytes')])
    const assetSha = createHash('sha256').update(assetBytes).digest('hex')
    const assetDir = join(home, 'assets-vault')
    mkdirSync(join(assetDir, 'sub'), { recursive: true })
    const assetChild = join(assetDir, 'sub', 'hero.png')
    writeFileSync(assetChild, assetBytes)

    const assetLibrary = {
      getAsset: (id) => (id === 'ast_link' ? {
        id: 'ast_link',
        name: '共享图包',
        type: 'style',
        cite: '@风格包/共享图包',
        files: [{ id: 'fil_pack', original_name: 'pack', real_path: assetDir, kind: 'directory', is_dir: true }],
      } : null),
      resolveEntryPath: (assetId, fileId, subPath = '') => {
        if (assetId !== 'ast_link' || fileId !== 'fil_pack') throw Object.assign(new Error('missing'), { code: 'path-not-found' })
        return { absolutePath: subPath ? join(assetDir, subPath) : assetDir, isDirectory: !subPath }
      },
      listFileEntries: () => ({ entries: [] }),
    }
    const seenHandles = []
    const mediaResolver = {
      async stat(h) {
        seenHandles.push(['stat', h])
        const mismatch = h.sha256 && h.sha256 !== assetSha
        return {
          status: mismatch ? 'digest_mismatch' : 'ok',
          exists: true,
          currentSha256: assetSha,
          size: assetBytes.length,
          mimeType: 'image/png',
          displayName: 'hero.png',
          canonicalHandle: { ...h, sha256: assetSha },
        }
      },
      async open(h) {
        seenHandles.push(['open', h])
        if (h.sha256 && h.sha256 !== assetSha) {
          throw Object.assign(new Error('mismatch'), { code: 'media-version-mismatch' })
        }
        return {
          canonicalHandle: { ...h, sha256: assetSha },
          sha256: assetSha,
          size: assetBytes.length,
          mimeType: 'image/png',
          displayName: 'hero.png',
          async *openRange(start, end) { yield assetBytes.subarray(start, end + 1) },
        }
      },
    }

    const linkedLibrary = createLibraryStore({ paths, getAssetLibrary: () => assetLibrary })
    const product = linkedLibrary.add({
      name: '委派测试商品',
      media: [
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_link', file_id: 'fil_pack', sub_path: 'sub/hero.png' } },
        { real_path: folder, original_name: 'local-dir' },
        { real_path: note, original_name: 'brief.md' },
      ],
    })
    const [mLinked, mDir, mText] = product.media
    const provider = createProductMediaProvider({
      library: linkedLibrary,
      paths,
      getAssetLibrary: () => assetLibrary,
      getMediaResolver: () => mediaResolver,
    })

    const st = await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: mLinked.id })
    assert.equal(st.status, 'ok')
    assert.deepEqual(st.canonicalHandle, { v: 1, scope: 'product-media', productId: product.id, mediaId: mLinked.id, sha256: assetSha })
    assert.equal(seenHandles[0][1].scope, 'library-file')
    assert.equal(seenHandles[0][1].subPath, 'sub/hero.png')

    const opened = await provider.open({ v: 1, scope: 'product-media', productId: product.id, mediaId: mLinked.id, sha256: assetSha })
    assert.equal(opened.canonicalHandle.scope, 'product-media')
    assert.deepEqual(await collectBytes(opened.openRange(0, 7)), PNG_MAGIC)

    const mismatch = await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: mLinked.id, sha256: '0'.repeat(64) })
    assert.equal(mismatch.status, 'digest_mismatch')

    const resolvedRef = resolveProductManagedMedia({ library: linkedLibrary, paths, getAssetLibrary: () => assetLibrary }, `@product/${product.id}/${mLinked.id}`)
    assert.equal(resolvedRef.ok, true)
    assert.equal(resolvedRef.path, assetChild)

    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: mDir.id })).status, 'unsupported')
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: mText.id })).status, 'unsupported')

    // Regression: spoofed displayName on .svg, unsupported .wma, and delegated access_denied/unsupported errors on open().
    const badSvgFile = join(assetDir, 'sub', 'evil.svg')
    writeFileSync(badSvgFile, '<svg></svg>')
    const badWmaFile = join(assetDir, 'sub', 'legacy.wma')
    writeFileSync(badWmaFile, Buffer.from('3026b2758e66cf11a6d900aa0062ce6c00000000', 'hex'))
    const denyResolver = {
      async stat() { return { status: 'access_denied', exists: false } },
      async open() { throw Object.assign(new Error('denied'), { code: 'access-denied' }) },
    }
    const edgeProduct = linkedLibrary.add({
      name: '边界回归商品',
      media: [
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_link', file_id: 'fil_pack', sub_path: 'sub/evil.svg' }, original_name: 'hero.png' },
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_link', file_id: 'fil_pack', sub_path: 'sub/legacy.wma' }, original_name: 'legacy.wma' },
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_link', file_id: 'fil_pack', sub_path: 'sub/hero.png' }, original_name: 'hero.png' },
      ],
    })
    const [mSpoofSvg, mWma, mDenied] = edgeProduct.media
    assert.equal(resolveProductManagedMedia({ library: linkedLibrary, paths, getAssetLibrary: () => assetLibrary }, `@product/${edgeProduct.id}/${mSpoofSvg.id}`).ok, false)
    assert.equal((await provider.stat({ v: 1, scope: 'product-media', productId: edgeProduct.id, mediaId: mWma.id })).status, 'unsupported')
    const denyProvider = createProductMediaProvider({
      library: linkedLibrary,
      paths,
      getAssetLibrary: () => assetLibrary,
      getMediaResolver: () => denyResolver,
    })
    await assert.rejects(
      () => denyProvider.open({ v: 1, scope: 'product-media', productId: edgeProduct.id, mediaId: mDenied.id }),
      (err) => err.code === 'access-denied',
    )
    assert.ok(library)
  })

  it('returns not-managed for outside paths and fails closed for inside paths, virtual refs, and symlink loops when mediaDir is unconfigured, non-directory, or unreadable', async () => {
    const { home, paths, library } = makeWorkspace()
    const validPng = join(paths.mediaDir, 'virtual-ref-check.png')
    writeFileSync(validPng, Buffer.concat([PNG_MAGIC, Buffer.from('virtual-ref-bytes')]))
    const product = library.add({
      name: '不可用根目录回归商品',
      selling_points: '验证根目录异常判定',
      media: [{ real_path: validPng, original_name: 'virtual-ref-check.png' }],
    })
    const mediaId = product.media[0].id
    const outsideFile = join(home, 'external-outside.mp4')
    writeFileSync(outsideFile, MP4_MAGIC)

    // Root path itself must fail closed with path-denied (not not-managed).
    const normalSelf = verifyContainedProductMediaFile(paths.mediaDir, paths.mediaDir)
    assert.equal(normalSelf.ok, false)
    assert.equal(normalSelf.reason, 'path-denied')
    assert.equal(normalSelf.message, 'product media path must point to a file')
    const missingRoot = join(home, 'missing-media-root')
    const missingSelf = verifyContainedProductMediaFile(missingRoot, missingRoot)
    assert.equal(missingSelf.ok, false)
    assert.equal(missingSelf.reason, 'path-denied')
    assert.equal(missingSelf.message, 'product media path must point to a file')
    const symSelfRoot = join(home, 'sym-self-root')
    symlinkSync(paths.mediaDir, symSelfRoot)
    const symSelf = verifyContainedProductMediaFile(symSelfRoot, symSelfRoot)
    assert.equal(symSelf.ok, false)
    assert.equal(symSelf.reason, 'path-denied')
    assert.equal(symSelf.message, 'symlinked product media root is not allowed')

    // Unconfigured mediaDir: outside raw path returns not-managed; explicit @product ref fails closed.
    const unconfiguredCheck = verifyContainedProductMediaFile(outsideFile, '')
    assert.equal(unconfiguredCheck.ok, false)
    assert.equal(unconfiguredCheck.reason, 'not-managed')
    assert.equal(unconfiguredCheck.message.includes(home), false)

    const unconfiguredRaw = resolveProductManagedMedia({ library, paths: {} }, outsideFile)
    assert.equal(unconfiguredRaw.ok, false)
    assert.equal(unconfiguredRaw.reason, 'not-managed')
    assert.equal(unconfiguredRaw.message.includes(home), false)

    const unconfiguredRef = resolveProductManagedMedia({ library, paths: {} }, `@product/${product.id}`)
    assert.equal(unconfiguredRef.ok, false)
    assert.equal(unconfiguredRef.reason, 'path-denied')

    // Non-directory ancestor (ENOTDIR): outside path returns not-managed; inside/self path and provider stat/open fail closed.
    const fileAncestor = join(home, 'file-parent')
    writeFileSync(fileAncestor, 'not-a-directory')
    const notDirRoot = join(fileAncestor, 'media')

    const notDirOutside = verifyContainedProductMediaFile(outsideFile, notDirRoot)
    assert.equal(notDirOutside.ok, false)
    assert.equal(notDirOutside.reason, 'not-managed')
    assert.equal(notDirOutside.message.includes(home), false)

    const notDirResolved = resolveProductManagedMedia({ library, paths: { mediaDir: notDirRoot } }, outsideFile)
    assert.equal(notDirResolved.ok, false)
    assert.equal(notDirResolved.reason, 'not-managed')
    assert.equal(notDirResolved.message.includes(home), false)

    const notDirInside = verifyContainedProductMediaFile(join(notDirRoot, 'item.mp4'), notDirRoot)
    assert.equal(notDirInside.ok, false)
    assert.equal(notDirInside.reason, 'path-denied')
    assert.equal(notDirInside.message, 'product media directory unavailable')
    assert.equal(notDirInside.message.includes(home), false)

    const notDirSelf = verifyContainedProductMediaFile(notDirRoot, notDirRoot)
    assert.equal(notDirSelf.ok, false)
    assert.equal(notDirSelf.reason, 'path-denied')
    assert.equal(notDirSelf.message, 'product media directory unavailable')

    const notDirProvider = createProductMediaProvider({ library, paths: { mediaDir: notDirRoot } })
    const handle = { v: 1, scope: 'product-media', productId: product.id, mediaId }
    assert.equal((await notDirProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => notDirProvider.open(handle), (err) => err.code === 'access-denied')

    // Regular file as root itself: outside path returns not-managed; inside/self path fails closed.
    const fileRoot = join(home, 'media-as-file')
    writeFileSync(fileRoot, 'file-not-dir')

    const fileRootOutside = verifyContainedProductMediaFile(outsideFile, fileRoot)
    assert.equal(fileRootOutside.ok, false)
    assert.equal(fileRootOutside.reason, 'not-managed')
    assert.equal(fileRootOutside.message.includes(home), false)

    const fileRootInside = verifyContainedProductMediaFile(join(fileRoot, 'item.mp4'), fileRoot)
    assert.equal(fileRootInside.ok, false)
    assert.equal(fileRootInside.reason, 'path-denied')
    assert.equal(fileRootInside.message, 'product media directory unavailable')
    assert.equal(fileRootInside.message.includes(home), false)

    const fileRootSelf = verifyContainedProductMediaFile(fileRoot, fileRoot)
    assert.equal(fileRootSelf.ok, false)
    assert.equal(fileRootSelf.reason, 'path-denied')
    assert.equal(fileRootSelf.message, 'product media directory unavailable')

    // Permission-denied parent (EACCES): outside path returns not-managed; inside/self path and stat/open fail closed.
    const lockedParent = join(home, 'locked-parent')
    const lockedRoot = join(lockedParent, 'media')
    mkdirSync(lockedRoot, { recursive: true })
    const isPosixNonRoot = process.platform !== 'win32' && process.getuid?.() !== 0
    if (isPosixNonRoot) {
      chmodSync(lockedParent, 0o000)
      try {
        const lockedOutside = verifyContainedProductMediaFile(outsideFile, lockedRoot)
        assert.equal(lockedOutside.ok, false)
        assert.equal(lockedOutside.reason, 'not-managed')
        assert.equal(lockedOutside.message.includes(home), false)

        const lockedResolved = resolveProductManagedMedia({ library, paths: { mediaDir: lockedRoot } }, outsideFile)
        assert.equal(lockedResolved.ok, false)
        assert.equal(lockedResolved.reason, 'not-managed')
        assert.equal(lockedResolved.message.includes(home), false)

        const lockedInside = verifyContainedProductMediaFile(join(lockedRoot, 'item.mp4'), lockedRoot)
        assert.equal(lockedInside.ok, false)
        assert.equal(lockedInside.reason, 'path-denied')
        assert.equal(lockedInside.message, 'product media directory unavailable')
        assert.equal(lockedInside.message.includes(home), false)

        const lockedSelf = verifyContainedProductMediaFile(lockedRoot, lockedRoot)
        assert.equal(lockedSelf.ok, false)
        assert.equal(lockedSelf.reason, 'path-denied')
        assert.equal(lockedSelf.message, 'product media directory unavailable')

        const lockedProvider = createProductMediaProvider({ library, paths: { mediaDir: lockedRoot } })
        assert.equal((await lockedProvider.stat(handle)).status, 'access_denied')
        await assert.rejects(() => lockedProvider.open(handle), (err) => err.code === 'access-denied')
      } finally {
        chmodSync(lockedParent, 0o700)
      }
    }

    // Symlink loop (ELOOP) and non-OS symlink pointing to a regular file must still fail closed.
    const loopA = join(home, 'loop-a')
    const loopB = join(home, 'loop-b')
    symlinkSync(loopB, loopA)
    symlinkSync(loopA, loopB)
    const loopCheck = verifyContainedProductMediaFile(outsideFile, loopA)
    assert.equal(loopCheck.ok, false)
    assert.equal(loopCheck.reason, 'path-denied')
    assert.equal(loopCheck.message.includes(home), false)

    const loopProvider = createProductMediaProvider({ library, paths: { mediaDir: loopA } })
    assert.equal((await loopProvider.stat(handle)).status, 'access_denied')
    await assert.rejects(() => loopProvider.open(handle), (err) => err.code === 'access-denied')

    const symToFile = join(home, 'sym-to-file')
    symlinkSync(fileAncestor, symToFile)
    const symToFileCheck = verifyContainedProductMediaFile(outsideFile, join(symToFile, 'media'))
    assert.equal(symToFileCheck.ok, false)
    assert.equal(symToFileCheck.reason, 'path-denied')
    assert.equal(symToFileCheck.message.includes(home), false)
  })
})
