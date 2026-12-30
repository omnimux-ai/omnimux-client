import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createLibraryStore, isDigitalProduct, normalizeBrandStrategy, ProductsError } from './library.js'

let root
let realFile

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'products-library-'))
  realFile = join(root, 'hero.png')
  writeFileSync(realFile, 'png')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function makeStore() {
  return createLibraryStore({
    paths: { libraryFile: join(root, 'store', 'library.json') },
  })
}

describe('LibraryStore add/list', () => {
  it('UI create may save with name only', () => {
    const store = makeStore()
    const product = store.add({ name: '某防晒' })
    assert.match(product.id, /^prd_[0-9a-f]{8}$/)
    assert.equal(product.kind, 'physical')
    assert.equal(product.status, 'active')
    assert.equal(product.brand_strategy, null)
    assert.equal(product.source, 'manual')
    assert.equal(product.handle, '某防晒')
    assert.equal(product.cite, '@产品/某防晒')
    assert.equal(product.selling_points, '')
    assert.equal(product.description, '')
    assert.equal(store.revision(), 1)
  })

  it('agent create without selling_points and description throws content-required', () => {
    const store = makeStore()
    assert.throws(
      () => store.add({ name: '空货', requireContent: true }),
      (error) => error instanceof ProductsError && error.code === 'content-required',
    )
    assert.throws(
      () => store.add({ name: '空货', requireContent: true, selling_points: '  ', description: '' }),
      (error) => error.code === 'content-required',
    )
    const ok = store.add({ name: '某防晒', requireContent: true, selling_points: '清爽不粘腻' })
    assert.equal(ok.name, '某防晒')
  })

  it('rejects blank names, slashes, and duplicate handles with 409 semantics', () => {
    const store = makeStore()
    assert.throws(() => store.add({ name: '  ' }), (error) => error.code === 'name-required')
    assert.throws(() => store.add({ name: 'a/b' }), (error) => error.code === 'name-invalid')
    store.add({ name: '某防晒' })
    assert.throws(() => store.add({ name: '某防晒' }), (error) => error.code === 'name-conflict')
  })

  it('search hits selling_points, brand, and sku', () => {
    const store = makeStore()
    store.add({ name: '某防晒', selling_points: '清爽不粘腻', brand: '安耐晒', sku: 'AN-01' })
    store.add({ name: '唇釉', selling_points: '显白' })
    assert.equal(store.list({ query: '清爽' }).length, 1)
    assert.equal(store.list({ query: '安耐晒' })[0].name, '某防晒')
    assert.equal(store.list({ query: 'AN-01' }).length, 1)
  })
})

describe('LibraryStore path refs', () => {
  function invalidMediaCases() {
    return [
      { media: [null], code: 'media-path-invalid' },
      { media: [{ real_path: '' }], code: 'media-path-invalid' },
      { media: [{ real_path: 'relative/hero.png' }], code: 'media-path-invalid' },
      { media: [{ real_path: `${realFile}\0` }], code: 'media-path-invalid' },
      { media: [{ real_path: join(root, 'missing.png') }], code: 'media-path-unavailable' },
    ]
  }

  it('rejects invalid paths on create without persisting a partial product', () => {
    const store = makeStore()
    for (const { media, code } of invalidMediaCases()) {
      assert.throws(
        () => store.add({ name: '定妆货', media: [{ real_path: realFile }, ...media] }),
        (error) => error instanceof ProductsError && error.code === code,
      )
      assert.deepEqual(store.list(), [])
      assert.equal(store.revision(), 0)
      assert.equal(existsSync(join(root, 'store', 'library.json')), false)
    }
    assert.equal(readFileSync(realFile, 'utf8'), 'png')
  })

  it('rejects invalid media updates before mutating any product fields or persisted state', () => {
    const store = makeStore()
    const product = store.add({ name: '某防晒', price: '99', media: [{ real_path: realFile }] })
    const before = store.get(product.id)
    const file = join(root, 'store', 'library.json')
    const persisted = readFileSync(file, 'utf8')
    for (const { media, code } of invalidMediaCases()) {
      assert.throws(
        () => store.update(product.id, {
          name: '新名称', kind: 'digital', price: '199', categories: ['新类别'], language: 'en',
          media: [{ real_path: realFile }, ...media], cover_media_id: null,
          brand_strategy: { brand_basic_info: { product: { name: '新战略' } } },
        }),
        (error) => error instanceof ProductsError && error.code === code,
      )
      assert.deepEqual(store.get(product.id), before)
      assert.equal(store.revision(), 1)
      assert.equal(readFileSync(file, 'utf8'), persisted)
    }
    assert.equal(readFileSync(realFile, 'utf8'), 'png')
  })

  it('rejects unreadable paths and preserves an existing product', () => {
    const store = createLibraryStore({
      paths: { libraryFile: join(root, 'store', 'library.json') },
      fs: { accessSync: () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }) } },
    })
    const product = store.add({ name: '某防晒' })
    const before = store.get(product.id)
    assert.throws(
      () => store.update(product.id, { name: '新名称', media: [{ real_path: realFile }] }),
      (error) => error.code === 'media-path-unavailable',
    )
    assert.deepEqual(store.get(product.id), before)
    assert.equal(store.revision(), 1)
  })

  it('hides persisted media that vanish later without changing the source file', () => {
    const store = makeStore()
    const product = store.add({
      name: '定妆货',
      media: [{ real_path: realFile }],
    })
    assert.equal(product.media.length, 1)
    assert.equal(product.media[0].real_path, realFile)

    const gone = join(root, 'gone.jpg')
    writeFileSync(gone, 'jpg')
    store.update(product.id, { media: [{ real_path: realFile }, { real_path: gone }] })
    rmSync(gone)
    const view = store.getView(product.id)
    assert.equal(view.media.length, 1)
    assert.equal(view.media[0].real_path, realFile)
    assert.equal(view.missing_media_count, 1)
    assert.equal(statSync(realFile).isFile(), true)
  })

  it('remove drops the JSON record and never unlinks the real file', () => {
    const store = makeStore()
    const product = store.add({ name: '某防晒', media: [{ real_path: realFile }] })
    store.remove(product.id)
    assert.equal(store.list().length, 0)
    assert.equal(statSync(realFile).isFile(), true)
  })
})

describe('kind + brand_strategy persist', () => {
  it('normalizeBrandStrategy(null|undefined|"") === null', () => {
    assert.equal(normalizeBrandStrategy(null), null)
    assert.equal(normalizeBrandStrategy(undefined), null)
    assert.equal(normalizeBrandStrategy(''), null)
  })

  it('[] / 1 throw brand-strategy-invalid', () => {
    assert.throws(
      () => normalizeBrandStrategy([]),
      (error) => error instanceof ProductsError && error.code === 'brand-strategy-invalid',
    )
    assert.throws(
      () => normalizeBrandStrategy(1),
      (error) => error instanceof ProductsError && error.code === 'brand-strategy-invalid',
    )
  })

  it('empty object → null', () => {
    assert.equal(normalizeBrandStrategy({}), null)
  })

  it('partial product name persists and fills missing keys', () => {
    const out = normalizeBrandStrategy({ brand_basic_info: { product: { name: 'X' } } })
    assert.equal(out.brand_basic_info.product.name, 'X')
    assert.equal(out.brand_basic_info.company.locale, 'auto')
    assert.equal(out.brand_basic_info.company.name, '')
    assert.deepEqual(out.content_angles, [])
    assert.deepEqual(out.tone_and_voice, { dos: [], donts: [] })
    assert.equal(out.identity_and_product.core_identity, '')
    assert.deepEqual(out.mission_and_positioning.ownable_space, { statement: '', category: '', is_not: [] })
    assert.deepEqual(out.market_and_competition, { customer_segments: [], competitors: [] })
  })

  it('unknown keys such as fileId are dropped', () => {
    const out = normalizeBrandStrategy({
      fileId: 'keep-me-not',
      file_id: 'nope',
      signed_url: 'https://example',
      brand_basic_info: { product: { name: 'X', extra: 1 } },
    })
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'fileId'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'file_id'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'signed_url'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(out.brand_basic_info.product, 'extra'), false)
  })

  it('isDigitalProduct is true only for digital + persisted strategy', () => {
    const strategy = normalizeBrandStrategy({ brand_basic_info: { product: { name: 'X' } } })
    assert.equal(isDigitalProduct({ kind: 'digital', brand_strategy: null }), false)
    assert.equal(isDigitalProduct({ kind: 'digital', brand_strategy: strategy }), true)
    assert.equal(isDigitalProduct({ kind: 'physical', brand_strategy: strategy }), false)
  })

  it('add digital without strategy or selling copy is allowed on UI; strategy stays null', () => {
    const store = makeStore()
    const product = store.add({ name: '数字货', kind: 'digital' })
    assert.equal(product.kind, 'digital')
    assert.equal(product.brand_strategy, null)
  })

  it('agent digital create accepts strategy or link as content', () => {
    const store = makeStore()
    const viaStrategy = store.add({
      name: '战略货',
      kind: 'digital',
      requireContent: true,
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    assert.equal(viaStrategy.brand_strategy.brand_basic_info.product.name, 'X')
    const viaLink = store.add({
      name: '链接货',
      kind: 'digital',
      requireContent: true,
      link: 'https://example.com',
    })
    assert.equal(viaLink.link, 'https://example.com')
    assert.throws(
      () => store.add({ name: '空数字货', kind: 'digital', requireContent: true }),
      (error) => error instanceof ProductsError && error.code === 'content-required',
    )
  })

  it('add digital + selling_points + strategy round-trips', () => {
    const store = makeStore()
    const product = store.add({
      name: '数字货',
      kind: 'digital',
      selling_points: '订阅制',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    assert.equal(product.kind, 'digital')
    assert.equal(product.brand_strategy.brand_basic_info.product.name, 'X')
    const got = store.get(product.id)
    assert.equal(got.brand_strategy.brand_basic_info.product.name, 'X')
  })

  it('add kind nope → kind-invalid', () => {
    const store = makeStore()
    assert.throws(
      () => store.add({ name: '坏货', kind: 'nope' }),
      (error) => error instanceof ProductsError && error.code === 'kind-invalid',
    )
  })

  it('omitted kind defaults to physical', () => {
    const store = makeStore()
    const product = store.add({ name: '实体货' })
    assert.equal(product.kind, 'physical')
  })

  it('source url-import | brand-analysis is written as manual', () => {
    const store = makeStore()
    const a = store.add({ name: '抓取货', source: 'url-import' })
    const b = store.add({ name: '分析货', source: 'brand-analysis' })
    assert.equal(a.source, 'manual')
    assert.equal(b.source, 'manual')
  })

  it('hand-written json with strategy hydrates non-null on a new store', () => {
    const file = join(root, 'store', 'library.json')
    mkdirSync(join(root, 'store'), { recursive: true })
    writeFileSync(file, `${JSON.stringify({
      schema: 1,
      revision: 1,
      products: [{
        id: 'prd_abc12345',
        name: '手写货',
        handle: '手写货',
        kind: 'digital',
        description: '',
        selling_points: '卖点',
        target_audience: '',
        brand: '',
        features: '',
        price: '',
        sku: '',
        promotion: '',
        categories: [],
        language: 'auto',
        status: 'active',
        link: '',
        media: [],
        cover_media_id: null,
        brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
        source: 'manual',
        created_at: '2026-01-01T00:00:00.000Z',
        updated_at: '2026-01-01T00:00:00.000Z',
      }],
    }, null, 2)}\n`)
    const store = createLibraryStore({ paths: { libraryFile: file } })
    const got = store.get('prd_abc12345')
    assert.ok(got.brand_strategy)
    assert.equal(got.brand_strategy.brand_basic_info.product.name, 'X')
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).products[0].brand_strategy.brand_basic_info.product.name, 'X')
  })

  it('update only price does not clear strategy', () => {
    const store = makeStore()
    const product = store.add({
      name: '某防晒',
      selling_points: '清爽',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    const updated = store.update(product.id, { price: '199' })
    assert.equal(updated.price, '199')
    assert.equal(updated.brand_strategy.brand_basic_info.product.name, 'X')
  })

  it('update brand_strategy:null clears', () => {
    const store = makeStore()
    const product = store.add({
      name: '某防晒',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    const updated = store.update(product.id, { brand_strategy: null })
    assert.equal(updated.brand_strategy, null)
  })

  it('update omitting the key keeps strategy', () => {
    const store = makeStore()
    const product = store.add({
      name: '某防晒',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    const updated = store.update(product.id, { sku: 'AN-01' })
    assert.equal(updated.sku, 'AN-01')
    assert.equal(updated.brand_strategy.brand_basic_info.product.name, 'X')
  })

  it('illegal kind on update → kind-invalid', () => {
    const store = makeStore()
    const product = store.add({ name: '某防晒' })
    assert.throws(
      () => store.update(product.id, { kind: 'service' }),
      (error) => error instanceof ProductsError && error.code === 'kind-invalid',
    )
  })

  it('get() clones brand_strategy so UI cannot mutate the in-memory store', () => {
    const store = makeStore()
    const product = store.add({
      name: '某防晒',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    const first = store.get(product.id)
    first.brand_strategy.brand_basic_info.product.name = 'mutated'
    const second = store.get(product.id)
    assert.equal(second.brand_strategy.brand_basic_info.product.name, 'X')
  })
})

describe('LibraryStore corrupt JSON', () => {
  it('explicitly fails when library.json is not valid JSON', () => {
    const file = join(root, 'store', 'library.json')
    mkdirSync(join(root, 'store'), { recursive: true })
    writeFileSync(file, '{not json')
    assert.throws(
      () => createLibraryStore({ paths: { libraryFile: file } }),
      (error) => error instanceof ProductsError && error.code === 'library-corrupt',
    )
  })
})

describe('LibraryStore directories, multi-format & asset-ref live tracking', () => {
  function makeMockAssetLibrary(initialAssets = []) {
    const assets = new Map(initialAssets.map((a) => [a.id, a]))
    const methods = {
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
        if (subPath && subPath.includes('..')) throw Object.assign(new Error('denied'), { code: 'path-denied' })
        const target = subPath ? join(f.real_path, subPath) : f.real_path
        const st = statSync(target)
        return { absolutePath: target, isDirectory: st.isDirectory(), file: f }
      },
      listFileEntries: (assetId, fileId, subPath = '') => {
        const { absolutePath } = methods.resolveEntryPath(assetId, fileId, subPath)
        return {
          asset_id: assetId,
          file_id: fileId,
          path: subPath,
          entries: [
            { name: 'clip.mp4', relative_path: subPath ? `${subPath}/clip.mp4` : 'clip.mp4', ext: '.mp4', size: 12, mtime: '2026-01-01T00:00:00.000Z', is_dir: false, type: 'video' },
            { name: 'script.md', relative_path: subPath ? `${subPath}/script.md` : 'script.md', ext: '.md', size: 10, mtime: '2026-01-01T00:00:00.000Z', is_dir: false, type: 'document' },
          ],
          dir: absolutePath,
        }
      },
      resolvePreview: (assetId, fileId, subPath = '') => {
        const { absolutePath } = methods.resolveEntryPath(assetId, fileId, subPath)
        const st = statSync(absolutePath)
        return { absolutePath, mime: absolutePath.endsWith('.wav') ? 'audio/wav' : 'image/png', size: st.size }
      },
      readTextFile: async (assetId, fileId, subPath = '') => {
        const { absolutePath } = methods.resolveEntryPath(assetId, fileId, subPath)
        return { content: readFileSync(absolutePath, 'utf8'), name: subPath || 'script.md', size: statSync(absolutePath).size, ext: '.md' }
      },
      __set: (asset) => assets.set(asset.id, asset),
      __delete: (id) => assets.delete(id),
    }
    return methods
  }

  it('accepts local directories (skipping inner symlinks), rejects symlinked root dir, and classifies audio/text/document', async () => {
    const dir = join(root, 'pack')
    mkdirSync(join(dir, 'sub'), { recursive: true })
    const note = join(dir, 'notes.md')
    const wav = join(dir, 'voice.wav')
    const pdf = join(dir, 'spec.pdf')
    const symChild = join(dir, 'bad-link.png')
    writeFileSync(note, '# Hello world')
    writeFileSync(wav, Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'))
    writeFileSync(pdf, '%PDF-1.4\n%%EOF\n')
    symlinkSync(realFile, symChild)

    const symDir = join(root, 'sym-pack')
    symlinkSync(dir, symDir)

    const store = makeStore()
    assert.throws(
      () => store.add({ name: '符号链接目录', media: [{ real_path: symDir }] }),
      (error) => error instanceof ProductsError && error.code === 'media-path-unavailable',
    )

    const product = store.add({
      name: '多格式素材包',
      media: [
        { real_path: dir, original_name: '素材包' },
        { real_path: wav, original_name: 'voice.wav' },
        { real_path: note, original_name: 'notes.md' },
        { real_path: pdf, original_name: 'spec.pdf' },
      ],
    })
    assert.equal(product.media.length, 4)
    const [mDir, mAudio, mText, mDoc] = product.media
    assert.equal(mDir.kind, 'directory')
    assert.equal(mDir.is_dir, true)
    assert.equal(mDir.entries_count, 4) // sub, notes.md, spec.pdf, voice.wav (symlink skipped)
    assert.equal(mDir.entries.some((e) => e.name === 'bad-link.png'), false)
    assert.equal(mAudio.kind, 'audio')
    assert.equal(mText.kind, 'text')
    assert.equal(mDoc.kind, 'document')

    const listed = store.listMediaEntries(product.id, mDir.id, '')
    assert.equal(listed.source, 'managed')
    assert.equal(listed.entries.some((e) => e.name === 'bad-link.png'), false)

    const readDoc = await store.readMediaText(product.id, mDir.id, 'notes.md')
    assert.equal(readDoc.content, '# Hello world')

    await assert.rejects(
      () => store.readMediaText(product.id, mDir.id, '../hero.png'),
      (error) => error instanceof ProductsError && error.code === 'path-denied',
    )

    const binPath = join(dir, 'binary.txt')
    writeFileSync(binPath, Buffer.from([0x61, 0x00, 0x62]))
    await assert.rejects(
      () => store.readMediaText(product.id, mDir.id, 'binary.txt'),
      (error) => error instanceof ProductsError && error.code === 'file-not-text',
    )

    const bigPath = join(dir, 'big.txt')
    writeFileSync(bigPath, Buffer.alloc(2 * 1024 * 1024 + 10, 0x61))
    await assert.rejects(
      () => store.readMediaText(product.id, mDir.id, 'big.txt'),
      (error) => error instanceof ProductsError && error.code === 'file-too-large',
    )

    const audioPreview = store.resolvePreview(product.id, mAudio.id)
    assert.equal(audioPreview.mime, 'audio/wav')
    const childPreview = store.resolvePreview(product.id, mDir.id, 'voice.wav')
    assert.equal(childPreview.mime, 'audio/wav')
  })

  it('tracks asset-ref links live, deduplicates, preserves missing links on edit, degrades cleanly, and never deletes asset files', async () => {
    const assetDir = join(root, 'asset-folder')
    mkdirSync(join(assetDir, 'nested'), { recursive: true })
    const scriptPath = join(assetDir, 'nested', 'script.md')
    const wavPath = join(assetDir, 'voice.wav')
    writeFileSync(scriptPath, 'v1 script')
    writeFileSync(wavPath, Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'))

    const assetLib = makeMockAssetLibrary([
      {
        id: 'ast_single',
        name: '林晓',
        type: 'character',
        cite: '@角色/林晓',
        files: [{ id: 'fil_wav', original_name: 'voice.wav', real_path: wavPath, kind: 'audio', size: 16 }],
      },
      {
        id: 'ast_pack',
        name: '脚本包',
        type: 'knowledge',
        cite: '@知识包/脚本包',
        files: [
          { id: 'fil_dir', original_name: 'asset-folder', real_path: assetDir, kind: 'directory', is_dir: true },
          { id: 'fil_extra', original_name: 'hero.png', real_path: realFile, kind: 'image', size: 3 },
        ],
      },
    ])

    let activeLib = assetLib
    const store = createLibraryStore({
      paths: { libraryFile: join(root, 'store', 'library.json') },
      getAssetLibrary: () => activeLib,
    })

    const created = store.add({
      name: '联动产品',
      media: [
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_single' } },
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_single' } }, // duplicate dropped
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_pack' } },
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_pack', file_id: 'fil_dir', sub_path: 'nested/script.md' } },
      ],
    })
    assert.equal(created.media.length, 3)
    assert.equal(created.linked_asset_count, 3)
    assert.equal(created.missing_asset_count, 0)
    assert.equal(created.linked_assets.length, 3)

    // Live update in Asset Library reflects immediately on read.
    assetLib.__set({
      id: 'ast_single',
      name: '林晓新名',
      type: 'character',
      cite: '@角色/林晓新名',
      files: [{ id: 'fil_wav', original_name: 'voice-v2.wav', real_path: wavPath, kind: 'audio', size: 32 }],
    })
    const liveView = store.getView(created.id)
    assert.equal(liveView.media[0].original_name, 'voice-v2.wav')
    assert.equal(liveView.linked_assets[0].asset_name, '林晓新名')

    const textDoc = await store.readMediaText(created.id, created.media[2].id)
    assert.equal(textDoc.content, 'v1 script')
    const listedPack = store.listMediaEntries(created.id, created.media[1].id, '')
    assert.equal(listedPack.entries.length, 2)
    const previewAudio = store.resolvePreview(created.id, created.media[0].id)
    assert.equal(previewAudio.mime, 'audio/wav')

    // Missing asset explicit degradation while retaining row in getForEdit and allowing unrelated updates.
    assetLib.__delete('ast_single')
    const degraded = store.getView(created.id)
    assert.equal(degraded.missing_asset_count, 1)
    assert.equal(degraded.linked_assets[0].status, 'missing')
    const editView = store.getForEdit(created.id)
    assert.equal(editView.media[0].status, 'missing')
    assert.equal(editView.media.length, 3)

    const updated = store.update(created.id, { price: '299', media: editView.media })
    assert.equal(updated.price, '299')
    assert.equal(updated.linked_asset_count, 3)

    // Unavailable assetLibrary seam degrades to status: 'unavailable'.
    activeLib = null
    const unavail = store.getView(created.id)
    assert.equal(unavail.linked_assets.every((a) => a.status === 'unavailable'), true)

    // Deleting product never removes files or remaining assets in Asset Library.
    activeLib = assetLib
    store.remove(created.id)
    assert.equal(existsSync(scriptPath), true)
    assert.equal(existsSync(wavPath), true)
    assert.ok(assetLib.getAsset('ast_pack'))
  })
})
