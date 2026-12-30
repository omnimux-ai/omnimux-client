import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, describe, it } from 'node:test'
import { createLibraryStore as createProductsLibrary } from '../../src/library.js'
import { createProductsDispatcher, sendPreview } from '../../src/http-routes.js'
import { createProductMediaProvider } from '../../src/media-provider.js'
import { resolveProductsPaths } from '../../src/paths.js'

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xff, 0xff, 0x3f,
  0x00, 0x05, 0xfe, 0x02, 0xfe, 0xa7, 0x35, 0x81,
  0x84, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
])
const WAV_BYTES = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00', 'latin1')

const temps = []
afterEach(() => {
  while (temps.length) rmSync(temps.pop(), { recursive: true, force: true })
})

async function capturePreviewResponse(stream, method = 'GET', rangeHeader = '') {
  let status = 0
  let headers = {}
  const chunks = []
  const res = new PassThrough()
  res.writeHead = (s, h) => { status = s; headers = h }
  res.on('data', (chunk) => chunks.push(chunk))
  const done = new Promise((resolveDone) => res.once('finish', resolveDone))
  sendPreview(res, 200, stream, { method, headers: rangeHeader ? { range: rangeHeader } : {} })
  await done
  return { status, headers, body: Buffer.concat(chunks) }
}

/**
 * In-test disk-backed assetLibrary seam + library-file mediaResolver harness
 * (keeps omnimux-products free of cross-plugin private src/ imports).
 */
function createDiskAssetLibraryHarness(initialAssets) {
  const assets = new Map(initialAssets.map((a) => [a.id, a]))
  const resolveContained = (baseDir, subPath = '') => {
    const cleanRoot = resolve(baseDir)
    if (!subPath) return cleanRoot
    const target = resolve(cleanRoot, ...subPath.split('/'))
    if (target !== cleanRoot && !target.startsWith(cleanRoot + sep)) {
      throw Object.assign(new Error('path escapes asset root'), { code: 'path-denied' })
    }
    return target
  }
  const seam = {
    getAsset: (id) => {
      const a = assets.get(id)
      return a ? JSON.parse(JSON.stringify(a)) : null
    },
    listAssets: () => [...assets.values()].map((a) => JSON.parse(JSON.stringify(a))),
    resolveEntryPath: (assetId, fileId, subPath = '') => {
      const a = assets.get(assetId)
      if (!a) throw Object.assign(new Error('missing asset'), { code: 'asset-not-found' })
      const f = (a.files || []).find((row) => row.id === fileId)
      if (!f) throw Object.assign(new Error('missing file'), { code: 'path-not-found' })
      const absolutePath = resolveContained(f.real_path, subPath)
      const st = statSync(absolutePath)
      return { absolutePath, isDirectory: st.isDirectory(), file: f }
    },
    listFileEntries: (assetId, fileId, subPath = '') => {
      const { absolutePath } = seam.resolveEntryPath(assetId, fileId, subPath)
      const names = readdirSync(absolutePath).sort()
      return {
        asset_id: assetId,
        file_id: fileId,
        path: subPath,
        entries: names.map((name) => {
          const full = join(absolutePath, name)
          const st = statSync(full)
          const rel = subPath ? `${subPath}/${name}` : name
          return {
            name,
            relative_path: rel,
            size: st.isDirectory() ? 0 : st.size,
            is_dir: st.isDirectory(),
            type: st.isDirectory() ? 'directory' : 'document',
          }
        }),
      }
    },
    resolvePreview: (assetId, fileId, subPath = '') => {
      const { absolutePath } = seam.resolveEntryPath(assetId, fileId, subPath)
      const st = statSync(absolutePath)
      return {
        absolutePath,
        mime: absolutePath.endsWith('.wav') ? 'audio/wav' : 'image/png',
        size: st.size,
      }
    },
    readTextFile: async (assetId, fileId, subPath = '') => {
      const { absolutePath } = seam.resolveEntryPath(assetId, fileId, subPath)
      const content = readFileSync(absolutePath, 'utf8')
      return { content, name: basename(absolutePath), size: Buffer.byteLength(content, 'utf8') }
    },
    rename(id, name) {
      const a = assets.get(id)
      if (a) a.name = name
    },
    remove(id) {
      assets.delete(id)
    },
  }

  const mediaResolver = {
    async stat(handle) {
      if (handle.scope !== 'library-file') return { status: 'unsupported', exists: false }
      const { absolutePath, isDirectory } = seam.resolveEntryPath(handle.libraryAssetId, handle.fileId, handle.subPath || '')
      if (isDirectory) return { status: 'unsupported', exists: false }
      const bytes = readFileSync(absolutePath)
      const digest = createHash('sha256').update(bytes).digest('hex')
      return {
        status: handle.sha256 && handle.sha256 !== digest ? 'digest_mismatch' : 'ok',
        exists: true,
        currentSha256: digest,
        size: bytes.length,
        mimeType: absolutePath.endsWith('.wav') ? 'audio/wav' : 'image/png',
        displayName: basename(absolutePath),
        canonicalHandle: { ...handle, sha256: digest },
      }
    },
    async open(handle) {
      const st = await mediaResolver.stat(handle)
      if (st.status !== 'ok') throw Object.assign(new Error('not ok'), { code: 'media-not-found' })
      const { absolutePath } = seam.resolveEntryPath(handle.libraryAssetId, handle.fileId, handle.subPath || '')
      const bytes = readFileSync(absolutePath)
      return {
        canonicalHandle: st.canonicalHandle,
        sha256: st.currentSha256,
        size: bytes.length,
        mimeType: st.mimeType,
        displayName: st.displayName,
        async *openRange(start = 0, end = bytes.length - 1) {
          yield bytes.subarray(start, end + 1)
        },
      }
    },
  }

  return { seam, mediaResolver }
}

describe('e2e · product asset-library live links & multi-format materials (#1646)', () => {
  it('stages multi-format local items, links assets with zero copy, tracks renames/deletes live, serves files/text/Range, delegates via mediaResolver, and deletes safely', async () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'e2e-prd-asset-')))
    temps.push(home)

    const productsPaths = resolveProductsPaths({ homeDir: home })
    mkdirSync(productsPaths.mediaDir, { recursive: true })

    const srcDir = join(home, 'inputs')
    const localPack = join(srcDir, 'local-pack')
    const assetPack = join(srcDir, 'asset-pack')
    mkdirSync(join(localPack, 'sub'), { recursive: true })
    mkdirSync(join(assetPack, 'nested'), { recursive: true })

    const coverFile = join(srcDir, 'cover.png')
    const audioFile = join(srcDir, 'voice.wav')
    const noteFile = join(srcDir, 'notes.md')
    const svgFile = join(srcDir, 'bad.svg')
    const envFile = join(srcDir, '.env')
    const assetHero = join(srcDir, 'linxiao.png')
    const assetFrame = join(assetPack, 'nested', 'frame.png')
    const assetBrief = join(assetPack, 'nested', 'brief.md')
    writeFileSync(coverFile, PNG_BYTES)
    writeFileSync(audioFile, WAV_BYTES)
    writeFileSync(noteFile, '# 产品卖点')
    writeFileSync(svgFile, '<svg><script>alert(1)</script></svg>')
    writeFileSync(envFile, 'SECRET=1')
    writeFileSync(assetHero, PNG_BYTES)
    writeFileSync(join(localPack, 'sub', 'script.md'), '# 本地脚本')
    writeFileSync(assetBrief, '# 资产话术')
    writeFileSync(assetFrame, PNG_BYTES)

    const { seam: assetLibrarySeam, mediaResolver } = createDiskAssetLibraryHarness([
      {
        id: 'ast_char',
        name: '林晓',
        type: 'character',
        cite: '@角色/林晓',
        files: [{ id: 'fil_hero', original_name: 'linxiao.png', real_path: assetHero, kind: 'image', size: PNG_BYTES.length }],
      },
      {
        id: 'ast_pack',
        name: '品牌包',
        type: 'knowledge',
        cite: '@知识包/品牌包',
        files: [{ id: 'fil_pack', original_name: 'asset-pack', real_path: assetPack, kind: 'directory', is_dir: true }],
      },
    ])

    const productsLib = createProductsLibrary({ paths: productsPaths, getAssetLibrary: () => assetLibrarySeam })
    const productProvider = createProductMediaProvider({
      library: productsLib,
      paths: productsPaths,
      getAssetLibrary: () => assetLibrarySeam,
      getMediaResolver: () => mediaResolver,
    })

    const dispatcher = createProductsDispatcher({ library: productsLib, paths: productsPaths })
    const grant = async (paths) => paths.map((p) => ({ path: p }))

    // Reject active payloads & sensitive files on stage.
    for (const [badPath, code] of [[svgFile, 'unsupported-media-type'], [envFile, 'path-denied']]) {
      const rej = await dispatcher.dispatch({
        method: 'POST',
        url: '/omnimux/products/media/stage',
        body: { paths: [badPath] },
        takeSelectedFiles: grant,
      })
      assert.equal(rej.body.error, code)
    }

    // Stage local image, folder, audio, and text.
    const staged = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products/media/stage',
      body: { paths: [coverFile, localPack, audioFile, noteFile] },
      takeSelectedFiles: grant,
    })
    assert.equal(staged.status, 200)
    assert.equal(staged.body.media.length, 4)
    const managedCountBeforeLink = readdirSync(productsPaths.mediaDir).length
    assert.equal(managedCountBeforeLink, 4)

    // Create product mixing staged local entries + whole asset + folder + nested folder children.
    const created = await dispatcher.dispatch({
      method: 'POST',
      url: '/omnimux/products',
      body: {
        name: '星镜拍联动',
        kind: 'digital',
        media: [
          ...staged.body.media,
          { source: 'asset-ref', asset_ref: { asset_id: 'ast_char' } },
          { source: 'asset-ref', asset_ref: { asset_id: 'ast_pack', file_id: 'fil_pack' } },
          { source: 'asset-ref', asset_ref: { asset_id: 'ast_pack', file_id: 'fil_pack', sub_path: 'nested/frame.png' } },
          { source: 'asset-ref', asset_ref: { asset_id: 'ast_pack', file_id: 'fil_pack', sub_path: 'nested/brief.md' } },
        ],
      },
    })
    assert.equal(created.status, 200)
    // Zero-copy invariant: linking assets adds zero entries under products/media.
    assert.equal(readdirSync(productsPaths.mediaDir).length, managedCountBeforeLink)

    const product = created.body.product
    assert.equal(product.linked_asset_count, 4)
    const localDirMed = product.media.find((m) => m.source === 'managed' && m.is_dir)
    const localAudioMed = product.media.find((m) => m.source === 'managed' && m.kind === 'audio')
    const localTextMed = product.media.find((m) => m.source === 'managed' && m.kind === 'text')
    const linkedCharMed = product.media.find((m) => m.asset_ref?.asset_id === 'ast_char')
    const linkedFrameMed = product.media.find((m) => m.asset_ref?.sub_path === 'nested/frame.png')
    const linkedBriefMed = product.media.find((m) => m.asset_ref?.sub_path === 'nested/brief.md')

    // Folder listing & UTF-8 text preview.
    const listedLocal = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${localDirMed.id}/files?path=sub` })
    assert.equal(listedLocal.status, 200)
    assert.equal(listedLocal.body.entries[0].name, 'script.md')

    const textLocal = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${localTextMed.id}/text` })
    assert.equal(textLocal.status, 200)
    assert.equal(textLocal.text, '# 产品卖点')

    const textLinked = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${linkedBriefMed.id}/text` })
    assert.equal(textLinked.status, 200)
    assert.equal(textLinked.text, '# 资产话术')

    // Range 206 / 416 / HEAD streaming on managed audio.
    const audioStream = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}/media/${localAudioMed.id}` })
    assert.equal(audioStream.status, 200)
    const r206 = await capturePreviewResponse(audioStream.stream, 'GET', 'bytes=0-3')
    assert.equal(r206.status, 206)
    assert.deepEqual(r206.body, WAV_BYTES.subarray(0, 4))
    assert.equal(r206.headers['Content-Security-Policy'], "sandbox; default-src 'none'")
    assert.equal((await capturePreviewResponse(audioStream.stream, 'GET', 'bytes=9999-10000')).status, 416)
    const rHead = await capturePreviewResponse(audioStream.stream, 'HEAD', 'bytes=0-3')
    assert.equal(rHead.status, 206)
    assert.equal(rHead.body.length, 0)

    // product-media provider delegation to library-file (including nested sub_path).
    const stFrame = await productProvider.stat({ v: 1, scope: 'product-media', productId: product.id, mediaId: linkedFrameMed.id })
    assert.equal(stFrame.status, 'ok')
    assert.equal(stFrame.mimeType, 'image/png')
    assert.equal(stFrame.canonicalHandle.scope, 'product-media')
    const openedFrame = await productProvider.open({ v: 1, scope: 'product-media', productId: product.id, mediaId: linkedFrameMed.id })
    const frameChunks = []
    for await (const chunk of openedFrame.openRange(0, 7)) frameChunks.push(chunk)
    assert.deepEqual(Buffer.concat(frameChunks), PNG_BYTES.subarray(0, 8))

    // Live tracking: renaming source asset immediately reflects on GET.
    assetLibrarySeam.rename('ast_char', '林晓-已改名')
    const refreshed = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}` })
    assert.equal(refreshed.status, 200)
    assert.equal(refreshed.body.product.linked_assets.find((a) => a.asset_id === 'ast_char').asset_name, '林晓-已改名')

    // Missing degradation: removing source asset marks missing on view and retains row in edit view.
    assetLibrarySeam.remove('ast_char')
    const viewAfterDel = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}` })
    assert.equal(viewAfterDel.body.product.missing_asset_count, 1)
    assert.equal(viewAfterDel.body.product.linked_assets.find((a) => a.id === linkedCharMed.id).status, 'missing')
    const editAfterDel = await dispatcher.dispatch({ method: 'GET', url: `/omnimux/products/${product.id}?view=edit` })
    assert.equal(editAfterDel.body.product.media.find((m) => m.id === linkedCharMed.id).status, 'missing')

    // Product delete cleans managed copies/dirs and never touches remaining Asset Library items/files.
    const delRes = await dispatcher.dispatch({ method: 'DELETE', url: `/omnimux/products/${product.id}` })
    assert.equal(delRes.status, 200)
    assert.equal(existsSync(localDirMed.real_path), false)
    assert.equal(existsSync(assetFrame), true)
    assert.ok(assetLibrarySeam.getAsset('ast_pack'))
  })
})
