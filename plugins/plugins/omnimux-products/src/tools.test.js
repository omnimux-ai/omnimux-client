import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { apply, PRODUCT_TOOL_NAMES } from './index.js'

let root
let prevHome

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
])

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'products-tools-'))
  prevHome = process.env.DSH_HOME
  process.env.DSH_HOME = root
  writeFileSync(join(root, 'hero.png'), VALID_PNG)
})

afterEach(() => {
  if (prevHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = prevHome
  rmSync(root, { recursive: true, force: true })
})

function harness(promptSections = [], services = {}) {
  /** @type {Map<string, any>} */
  const tools = new Map()
  const ctx = {
    get: (name) => (name === 'assetLibrary' ? services.assetLibrary : undefined),
    tools: {
      register(tool) {
        tools.set(tool.name, tool)
      },
    },
    systemPrompt: {
      section(spec) {
        promptSections.push(spec)
      },
    },
    inject() {},
  }
  apply(ctx)
  return tools
}

describe('products tools', () => {
  it('registers all seven tools including products_delete', () => {
    const promptSections = []
    const tools = harness(promptSections)
    assert.deepEqual([...tools.keys()], [...PRODUCT_TOOL_NAMES])
    assert.equal(tools.has('products_delete'), true)
    assert.equal(promptSections.length, 1)
    assert.equal(promptSections[0].name, 'products:ops')
    assert.equal(promptSections[0].order, 70)
    const promptText = typeof promptSections[0].text === 'function' ? promptSections[0].text() : promptSections[0].text
    assert.match(promptText, /\bproducts_delete\b/)
    assert.match(promptText, /confirm=true/)
    assert.doesNotMatch(promptText, /no products_delete tool/i)
  })

  it('create requires content; list/search/get/update/read_media share the store', async () => {
    const tools = harness()
    await assert.rejects(
      () => tools.get('products_create').execute({ name: '空货' }),
      (error) => error.code === 'content-required',
    )

    await assert.rejects(
      () => tools.get('products_create').execute({ name: 'a'.repeat(41), selling_points: '超长名称校验' }),
      (error) => error.code === 'name-invalid',
    )
    await assert.rejects(
      () => tools.get('products_create').execute({ name: 'foo/bar', selling_points: '斜杠校验' }),
      (error) => error.code === 'name-invalid',
    )

    const created = await tools.get('products_create').execute({
      name: '某防晒',
      selling_points: '清爽不粘腻',
      media: [{ real_path: join(root, 'hero.png') }],
    })
    assert.equal(created.product.cite, '@产品/某防晒')

    const listed = await tools.get('products_list').execute({})
    assert.equal(listed.products.length, 1)
    assert.equal(listed.products[0].media_count, 1)
    assert.equal(listed.products[0].media, undefined)

    const found = await tools.get('products_search').execute({ query: '清爽' })
    assert.equal(found.products[0].handle, '某防晒')

    const got = await tools.get('products_get').execute({ id: '某防晒' })
    assert.equal(got.product.brand_strategy, null)
    assert.equal(got.product.media.length, 1)

    const gallery = await tools.get('products_read_media').execute({ id: created.product.id })
    assert.equal(gallery.media.length, 1)

    const updated = await tools.get('products_update').execute({ id: created.product.id, price: '199' })
    assert.equal(updated.product.price, '199')

    await assert.rejects(
      () => tools.get('products_get').execute({ id: 'nope' }),
      (error) => error.code === 'product-not-found',
    )
  })

  it('create digital + strategy persists; strategy-only satisfies content; price-only update keeps strategy; delete works with confirm', async () => {
    const tools = harness()
    await assert.rejects(
      () => tools.get('products_create').execute({
        name: '空数字货',
        kind: 'digital',
      }),
      (error) => error.code === 'content-required',
    )

    await assert.rejects(
      () => tools.get('products_create').execute({ name: 'a'.repeat(41), selling_points: '超长名称校验' }),
      (error) => error.code === 'name-invalid',
    )
    await assert.rejects(
      () => tools.get('products_create').execute({ name: 'foo/bar', selling_points: '斜杠校验' }),
      (error) => error.code === 'name-invalid',
    )

    const created = await tools.get('products_create').execute({
      name: '数字货',
      kind: 'digital',
      brand_strategy: { brand_basic_info: { product: { name: 'X' } } },
    })
    assert.equal(created.product.kind, 'digital')
    assert.equal(created.product.brand_strategy.brand_basic_info.product.name, 'X')

    const updated = await tools.get('products_update').execute({
      id: created.product.id,
      price: '99',
    })
    assert.equal(updated.product.price, '99')
    assert.equal(updated.product.brand_strategy.brand_basic_info.product.name, 'X')

    // Test products_delete without confirm
    await assert.rejects(
      () => tools.get('products_delete').execute({ id: created.product.id, confirm: false }),
      (error) => error.code === 'confirmation-required',
    )

    // Test products_delete with confirm
    const deleteRes = await tools.get('products_delete').execute({ id: created.product.id, confirm: true })
    assert.equal(deleteRes.ok, true)
    assert.equal(deleteRes.id, created.product.id)
    assert.equal(deleteRes.deleted, true)

    // Verify it is gone
    await assert.rejects(
      () => tools.get('products_get').execute({ id: created.product.id }),
      (error) => error.code === 'product-not-found',
    )
  })

  it('links asset-ref objects and @asset/@角色 virtual refs without copying files, tracks live, and preserves assets on delete', async () => {
    const assetPath = join(root, 'asset-linxiao.png')
    writeFileSync(assetPath, VALID_PNG)
    const assets = new Map([
      ['ast_demo', {
        id: 'ast_demo',
        name: '林晓',
        handle: '林晓',
        type: 'character',
        cite: '@角色/林晓',
        files: [{ id: 'fil_1', original_name: 'linxiao.png', real_path: assetPath, kind: 'image', size: VALID_PNG.length }],
      }],
      ['ast_second', {
        id: 'ast_second',
        name: '棚拍背景',
        handle: '棚拍背景',
        type: 'scene',
        cite: '@场景/棚拍背景',
        files: [{ id: 'fil_2', original_name: 'bg.png', real_path: assetPath, kind: 'image', size: VALID_PNG.length }],
      }],
    ])
    const assetLibrary = {
      getAsset: (id) => assets.get(id) ?? [...assets.values()].find((a) => a.handle === id || a.name === id) ?? null,
      listAssets: () => [...assets.values()],
      resolveEntryPath: (assetId, fileId) => {
        const a = assets.get(assetId)
        const f = a?.files?.find((r) => r.id === fileId)
        if (!f) throw Object.assign(new Error('missing'), { code: 'path-not-found' })
        return { absolutePath: f.real_path, isDirectory: false }
      },
      listFileEntries: () => ({ entries: [] }),
    }
    const tools = harness([], { assetLibrary })

    const created = await tools.get('products_create').execute({
      name: '联动防晒',
      selling_points: '轻薄防晒',
      media: [
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_demo', file_id: 'fil_1' } },
        { real_path: '@asset/ast_second' },
        { real_path: '@角色/林晓' },
      ],
    })
    assert.equal(created.product.linked_asset_count, 3)
    const mediaDir = join(root, 'omnimux', 'products', 'media')
    assert.equal(existsSync(mediaDir) ? readdirSync(mediaDir).length : 0, 0)

    const listed = await tools.get('products_list').execute({})
    assert.equal(listed.products[0].linked_asset_count, 3)
    assert.equal(listed.products[0].linked_assets.length, 3)

    const found = await tools.get('products_search').execute({ query: '棚拍背景' })
    assert.equal(found.products.length, 1)

    // Rename source asset and verify live tracking on get & read_media.
    assets.get('ast_demo').name = '林晓新版'
    const got = await tools.get('products_get').execute({ id: created.product.id })
    assert.equal(got.product.linked_assets[0].asset_name, '林晓新版')

    const readMedia = await tools.get('products_read_media').execute({ id: created.product.id })
    assert.equal(readMedia.media.length, 3)
    assert.equal(readMedia.media[2].asset_ref.asset_name, '林晓新版')

    // Update removing one linked asset keeps the rest zero-copy.
    const updated = await tools.get('products_update').execute({
      id: created.product.id,
      media: [{ real_path: '@角色/林晓新版' }],
    })
    assert.equal(updated.product.linked_asset_count, 1)
    assert.equal(existsSync(mediaDir) ? readdirSync(mediaDir).length : 0, 0)

    await assert.rejects(
      () => tools.get('products_update').execute({
        id: created.product.id,
        media: [{ real_path: '@角色/棚拍背景' }],
      }),
      (err) => err.code === 'asset-not-found',
    )

    await tools.get('products_delete').execute({ id: created.product.id, confirm: true })
    assert.equal(existsSync(assetPath), true)
    assert.ok(assets.get('ast_demo'))
  })
})
