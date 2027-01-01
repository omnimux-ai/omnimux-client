import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { BRAND_STRATEGY_MODULE_KEYS } from './brand-strategy.js'
import { apply, PRODUCT_TOOL_NAMES } from './index.js'
import { createLibraryStore } from './library.js'
import { resolveProductsPaths } from './paths.js'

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
  /** @type {Map<string, any>} */
  const provided = new Map()
  const serviceMap = new Map(Object.entries(services))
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
    provide(name, value) {
      provided.set(name, value)
    },
    get(name) {
      if (serviceMap.has(name)) return serviceMap.get(name)
      return provided.get(name)
    },
    inject() {},
  }
  apply(ctx)
  return tools
}

function digitalStrategyFixture(overrides = {}) {
  return {
    brand_basic_info: {
      company: { name: 'StarLens', website: 'https://starlens.example.com', locale: 'cn' },
      product: { name: '星镜拍', category: 'AI 创作工具' },
    },
    content_angles: [
      {
        id: 'speed_01',
        title: '一键成片',
        description: '快速输出爆款卡点视频',
        target_audience: '短视频运营负责人',
        priority: 1,
      },
    ],
    tone_and_voice: { dos: ['直接给结果'], donts: ['夸大承诺'] },
    identity_and_product: {
      core_identity: '面向创作者的 AI 视频拍摄与模板工具',
      product_offering: ['智能模板', '卡点变装'],
      unique_advantage: ['低门槛出片'],
      problems_solved: ['剪辑耗时'],
      solutions: ['模板自动卡点'],
    },
    mission_and_positioning: {
      mission: '让每个人轻松拍出好内容',
      differentiation: ['开箱即用'],
      ownable_space: { statement: '创作者首选用镜', category: 'AI 视频', is_not: ['专业剪辑套件'] },
    },
    market_and_competition: {
      customer_segments: [{ name: '短视频博主', percentage: 70 }],
      competitors: [{ name: 'ExampleCut', website: 'https://example.com' }],
    },
    ...overrides,
  }
}

function createHubMock({ markdown, strategy, physical }) {
  const calls = []
  return {
    calls,
    pageFetch: {
      async fetch({ url }) {
        calls.push({ seam: 'pageFetch', url })
        return { title: '星镜拍官网', pageContent: markdown, url }
      },
    },
    headlessSkill: {
      async run(req) {
        calls.push({ seam: 'headlessSkill', skillName: req.skillName, model: req.model })
        if (req.skillName === 'products-digital-basics') {
          return {
            mode: 'headless-skill',
            model: 'mock-fast-model',
            data: {
              name: '星镜拍',
              brand: 'StarLens',
              selling_points: '智能卡点变装与模板出片',
              target_audience: '短视频运营负责人',
              categories: ['AI工具', '卡点变装'],
            },
          }
        }
        if (req.skillName === 'products-brand-strategy') {
          return {
            mode: 'headless-skill',
            model: 'mock-analysis-model',
            data: strategy ?? digitalStrategyFixture(),
          }
        }
        return {
          mode: 'headless-skill',
          model: 'mock-analysis-model',
          data: physical ?? {
            name: '保温杯',
            description: '316 不锈钢双层真空保温杯',
            features: '500ml, 316 不锈钢',
            selling_points: '长效保温, 防漏便携',
            brand: 'Aurora',
            target_audience: '通勤上班族',
            price: '129',
            sku: 'AUR-500',
            promotion: '满 100 减 10',
            categories: ['physicalproduct', 'drinkware'],
          },
        }
      },
    },
  }
}

function hasUndefined(val) {
  if (val === undefined) return true
  if (val === null || typeof val !== 'object') return false
  if (Array.isArray(val)) return val.some((item) => hasUndefined(item))
  return Object.values(val).some((item) => hasUndefined(item))
}

describe('products tools', () => {
  it('registers product tools including topics and confirmed deletion', () => {
    const promptSections = []
    const tools = harness(promptSections)
    assert.deepEqual([...tools.keys()], [...PRODUCT_TOOL_NAMES])
    assert.equal(tools.has('products_delete'), true)
    assert.equal(tools.has('products_topics'), true)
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

  it('products_import_from_link defaults to draft (no write), supports create with overrides, update fill_empty/overwrite, and retry by id', async () => {
    const failed = createLibraryStore({ paths: resolveProductsPaths() }).add({
      name: '导入失败旧品',
      kind: 'digital',
      link: 'https://starlens.example.com',
      status: 'import_failed',
      import_error: 'network-unreachable',
    })
    assert.equal(failed.status, 'import_failed')

    const hub = createHubMock({
      markdown: '星镜拍是一款面向创作者的 AI SaaS 工作流与 API 平台，支持智能卡点变装与模板出片。',
    })
    const promptSections = []
    const tools = harness(promptSections, hub)
    const promptText = promptSections[0].text()
    assert.match(promptText, /\bproducts_import_from_link\b/)
    assert.match(promptText, /mode="draft"/)

    // Validation guards
    await assert.rejects(
      () => tools.get('products_import_from_link').execute({ url: 'ftp://bad.example.com' }),
      (error) => error.code === 'invalid-url',
    )
    await assert.rejects(
      () => tools.get('products_import_from_link').execute({ url: 'https://starlens.example.com', mode: 'bad' }),
      (error) => error.code === 'mode-invalid',
    )
    await assert.rejects(
      () => tools.get('products_import_from_link').execute({ mode: 'update' }),
      (error) => error.code === 'id-required',
    )
    await assert.rejects(
      () => tools.get('products_import_from_link').execute({
        url: 'https://starlens.example.com',
        mode: 'create',
        overrides: { brand_strategy: { wrong_key: {} } },
      }),
      (error) => error.code === 'brand-strategy-invalid' && BRAND_STRATEGY_MODULE_KEYS.every((k) => error.message.includes(k)),
    )

    // Default draft mode writes nothing
    const drafted = await tools.get('products_import_from_link').execute({
      url: 'https://starlens.example.com',
      kind: 'digital',
    })
    assert.equal(drafted.mode, 'draft')
    assert.equal(hasUndefined(drafted), false)
    assert.equal(drafted.draft.brand_strategy.brand_basic_info.product.name, '星镜拍')
    assert.equal((await tools.get('products_list').execute({})).products.length, 1)
    assert.equal((await tools.get('products_list').execute({ status: 'import_failed' })).products.length, 1)

    // Create mode with overrides persists corrected product
    const created = await tools.get('products_import_from_link').execute({
      url: 'https://starlens.example.com',
      kind: 'digital',
      mode: 'create',
      overrides: { name: '星镜拍桌面版', categories: ['AI工具', '卡点变装'] },
    })
    assert.equal(created.mode, 'create')
    assert.equal(hasUndefined(created), false)
    assert.equal(created.product.name, '星镜拍桌面版')
    assert.deepEqual(created.product.categories, ['AI工具', '卡点变装'])
    assert.equal(created.product.brand_strategy.mission_and_positioning.mission, '让每个人轻松拍出好内容')

    // Update mode with fill_empty preserves existing selling_points/categories while filling missing fields
    const preset = await tools.get('products_create').execute({
      name: '待补全产品',
      kind: 'digital',
      selling_points: '手动卖点保留',
      link: 'https://starlens.example.com',
    })
    const filled = await tools.get('products_import_from_link').execute({
      mode: 'update',
      id: `@产品/待补全产品`,
      merge_strategy: 'fill_empty',
    })
    assert.equal(filled.mode, 'update')
    assert.equal(filled.product.id, preset.product.id)
    assert.equal(filled.product.selling_points, '手动卖点保留')
    assert.equal(filled.product.brand_strategy.brand_basic_info.product.name, '星镜拍')
    assert.equal(filled.product.status, 'active')
    assert.equal(hub.calls.some((c) => c.seam === 'headlessSkill' && c.skillName === 'products-brand-strategy'), true)

    // Overwrite mode replaces text fields from fresh parse
    const updatedOverwrite = await tools.get('products_import_from_link').execute({
      mode: 'update',
      id: preset.product.id,
      merge_strategy: 'overwrite',
      overrides: { selling_points: '覆盖后校正卖点' },
    })
    assert.equal(updatedOverwrite.product.selling_points, '覆盖后校正卖点')

    // Retry import_failed record without url: restores active status and clears error fields
    const retried = await tools.get('products_import_from_link').execute({
      mode: 'update',
      id: failed.id,
    })
    assert.equal(retried.mode, 'update')
    assert.equal(retried.product.id, failed.id)
    assert.equal(retried.product.status, 'active')
    assert.equal(retried.product.import_error, '')
    assert.equal(retried.product.import_started_at, null)
    assert.equal(retried.product.brand_strategy.brand_basic_info.product.name, '星镜拍')
  })

  it('supports virtual-ref update, partial brand_strategy merge, unknown-key rejection, incremental media cleanup, and cover switching', async () => {
    const secondImg = join(root, 'second.png')
    writeFileSync(secondImg, VALID_PNG)
    const services = {}
    const tools = harness([], services)

    const created = await tools.get('products_create').execute({
      name: '星镜拍Pro',
      kind: 'digital',
      selling_points: '初始卖点',
      brand_strategy: digitalStrategyFixture(),
      media: [{ real_path: join(root, 'hero.png') }],
    })
    const initialMediaId = created.product.media[0].id
    const initialManagedPath = created.product.media[0].real_path

    // Reject unknown brand_strategy key on create & update
    await assert.rejects(
      () => tools.get('products_create').execute({
        name: '非法战略',
        kind: 'digital',
        brand_strategy: { nope_mod: {} },
      }),
      (error) => error.code === 'brand-strategy-invalid' && BRAND_STRATEGY_MODULE_KEYS.every((k) => error.message.includes(k)),
    )
    await assert.rejects(
      () => tools.get('products_update').execute({
        id: '@产品/星镜拍Pro',
        brand_strategy: { unknown_module: {} },
      }),
      (error) => error.code === 'brand-strategy-invalid' && error.message.includes('unknown_module'),
    )

    // Virtual-ref update + partial brand_strategy merge preserves untouched modules
    const merged = await tools.get('products_update').execute({
      id: '@产品/星镜拍Pro',
      brand_strategy: {
        brand_basic_info: { product: { category: '桌面 AI 视频工具' } },
      },
    })
    assert.equal(merged.product.brand_strategy.brand_basic_info.product.category, '桌面 AI 视频工具')
    assert.equal(merged.product.brand_strategy.mission_and_positioning.mission, '让每个人轻松拍出好内容')

    // Reject conflicting full + incremental media
    await assert.rejects(
      () => tools.get('products_update').execute({
        id: created.product.id,
        media: [{ real_path: secondImg }],
        add_media: [{ real_path: secondImg }],
      }),
      (error) => error.code === 'media-invalid',
    )

    // Incremental add_media + cover_index switch
    const added = await tools.get('products_update').execute({
      id: `@product/${created.product.id}`,
      add_media: [{ real_path: secondImg }],
      cover_index: 1,
    })
    assert.equal(added.product.media.length, 2)
    const secondMediaId = added.product.media[1].id
    assert.equal(added.product.cover_media_id, secondMediaId)

    // Out-of-range cover_index, unknown cover_media_id, and mutually exclusive cover params fail loudly
    await assert.rejects(
      () => tools.get('products_update').execute({ id: created.product.id, cover_index: 5 }),
      (error) => error.code === 'cover-index-invalid' && /0\.\.1/.test(error.message),
    )
    await assert.rejects(
      () => tools.get('products_update').execute({ id: created.product.id, cover_media_id: 'med_missing' }),
      (error) => error.code === 'cover-media-not-found' && error.message.includes(secondMediaId),
    )
    await assert.rejects(
      () => tools.get('products_update').execute({ id: created.product.id, cover_index: 0, cover_media_id: secondMediaId }),
      (error) => error.code === 'cover-invalid',
    )

    // Incremental remove_media_ids cleans managed copy while preserving external original
    const afterRemove = await tools.get('products_update').execute({
      id: created.product.id,
      remove_media_ids: [initialMediaId],
    })
    assert.equal(afterRemove.product.media.length, 1)
    assert.equal(afterRemove.product.media[0].id, secondMediaId)
    assert.equal(existsSync(join(root, 'hero.png')), true)
    assert.equal(existsSync(initialManagedPath), false)

    // Explicit replace & clear brand_strategy
    const replaced = await tools.get('products_update').execute({
      id: created.product.id,
      brand_strategy_mode: 'replace',
      brand_strategy: { mission_and_positioning: { mission: '新使命' } },
    })
    assert.equal(replaced.product.brand_strategy.brand_basic_info.company.name, '')
    assert.equal(replaced.product.brand_strategy.mission_and_positioning.mission, '新使命')

    const cleared = await tools.get('products_update').execute({
      id: created.product.id,
      brand_strategy: null,
    })
    assert.equal(cleared.product.brand_strategy, null)
  })

  it('filters list/search by kind and status, compacts brand_strategy in tools, keeps full listViewOf in service, and diagnoses missing_media safely', async () => {
    let providedLibrary = null
    const tools = new Map()
    apply({
      tools: { register: (t) => tools.set(t.name, t) },
      systemPrompt: { section: () => {} },
      provide: (name, value) => { if (name === 'productsLibrary') providedLibrary = value },
      get: () => undefined,
      inject: () => {},
    })

    const dig = await tools.get('products_create').execute({
      name: '数字产品A',
      kind: 'digital',
      brand_strategy: digitalStrategyFixture(),
      media: [{ real_path: join(root, 'hero.png') }],
    })
    await tools.get('products_create').execute({
      name: '实物产品B',
      kind: 'physical',
      selling_points: '耐磨便携',
    })

    const digitalList = await tools.get('products_list').execute({ kind: 'digital' })
    assert.equal(digitalList.products.length, 1)
    assert.equal(digitalList.products[0].has_brand_strategy, true)
    assert.equal(digitalList.products[0].brand_strategy_modules.includes('brand_basic_info'), true)
    assert.equal(Object.hasOwn(digitalList.products[0], 'brand_strategy'), false)

    const physicalSearch = await tools.get('products_search').execute({ query: '产品', kind: 'physical', status: 'active' })
    assert.equal(physicalSearch.products.length, 1)
    assert.equal(physicalSearch.products[0].name, '实物产品B')
    assert.equal(physicalSearch.products[0].has_brand_strategy, false)

    await assert.rejects(
      () => tools.get('products_list').execute({ kind: 'virtual' }),
      (error) => error.code === 'kind-invalid',
    )
    await assert.rejects(
      () => tools.get('products_list').execute({ status: 'bogus' }),
      (error) => error.code === 'status-invalid',
    )

    // UI service projection keeps full brand_strategy for HTTP /state compatibility
    const uiRows = providedLibrary.list()
    const uiDigital = uiRows.find((r) => r.id === dig.product.id)
    assert.equal(uiDigital.brand_strategy.brand_basic_info.product.name, '星镜拍')

    // Missing media diagnostic hides host real_path
    const managedFile = dig.product.media[0].real_path
    unlinkSync(managedFile)
    const detail = await tools.get('products_get').execute({ id: dig.product.id })
    assert.equal(detail.product.media.length, 0)
    assert.equal(detail.product.missing_media_count, 1)
    assert.equal(detail.product.missing_media.length, 1)
    assert.equal(detail.product.missing_media[0].id, dig.product.media[0].id)
    assert.equal(Object.hasOwn(detail.product.missing_media[0], 'real_path'), false)
  })

  it('preserves existing brand_strategy on fill_empty import updates and cleans up newly copied media on failed writes', async () => {
    const partialHub = createHubMock({
      markdown: '星镜拍是一款面向创作者的 AI SaaS 工作流与 API 平台，支持智能卡点变装与模板出片。',
      strategy: {
        brand_basic_info: {
          company: { name: 'ParsedCo', website: '', locale: 'auto' },
          product: { name: '解析名', category: '' },
        },
        content_angles: [],
        tone_and_voice: { dos: [], donts: [] },
        identity_and_product: {
          core_identity: '',
          product_offering: [],
          unique_advantage: [],
          problems_solved: [],
          solutions: [],
        },
        mission_and_positioning: {
          mission: 'Parsed mission',
          differentiation: [],
          ownable_space: { statement: '', category: '', is_not: [] },
        },
        market_and_competition: {
          customer_segments: [],
          competitors: [{ name: 'ParsedRival', website: 'https://rival.example.com' }],
        },
      },
    })
    const tools = harness([], partialHub)
    const baseStrategy = digitalStrategyFixture({
      market_and_competition: {
        customer_segments: [{ name: '短视频博主', percentage: 70 }],
        competitors: [],
      },
    })
    const existing = await tools.get('products_create').execute({
      name: '既有战略品',
      kind: 'digital',
      link: 'https://starlens.example.com',
      brand_strategy: baseStrategy,
    })

    const filled = await tools.get('products_import_from_link').execute({
      mode: 'update',
      id: existing.product.id,
      merge_strategy: 'fill_empty',
    })
    assert.equal(filled.product.brand_strategy.brand_basic_info.company.name, 'StarLens')
    assert.equal(filled.product.brand_strategy.brand_basic_info.product.name, '星镜拍')
    assert.equal(filled.product.brand_strategy.content_angles.length, 1)
    assert.deepEqual(filled.product.brand_strategy.tone_and_voice.dos, ['直接给结果'])
    assert.equal(filled.product.brand_strategy.mission_and_positioning.mission, '让每个人轻松拍出好内容')
    assert.equal(filled.product.brand_strategy.market_and_competition.competitors.length, 1)
    assert.equal(filled.product.brand_strategy.market_and_competition.competitors[0].name, 'ParsedRival')

    // Overrides still layer explicitly on top of fill_empty result
    const filledWithOverride = await tools.get('products_import_from_link').execute({
      mode: 'update',
      id: existing.product.id,
      merge_strategy: 'fill_empty',
      overrides: { brand_strategy: { mission_and_positioning: { mission: '用户校正使命' } } },
    })
    assert.equal(filledWithOverride.product.brand_strategy.brand_basic_info.company.name, 'StarLens')
    assert.equal(filledWithOverride.product.brand_strategy.mission_and_positioning.mission, '用户校正使命')

    // Reject wrapper-masked unknown keys and malformed module container types on create/update
    await assert.rejects(
      () => tools.get('products_create').execute({
        name: '包装非法战略',
        kind: 'digital',
        brand_strategy: { bogus_outer: 1, brand_strategy: { brand_basic_info: { product: { name: 'A' } } } },
      }),
      (error) => error.code === 'brand-strategy-invalid' && error.message.includes('bogus_outer'),
    )
    await assert.rejects(
      () => tools.get('products_update').execute({
        id: existing.product.id,
        brand_strategy_mode: 'replace',
        brand_strategy: { brand_basic_info: 'bad' },
      }),
      (error) => error.code === 'brand-strategy-invalid',
    )

    // Roll back newly copied managed media when subsequent validation or store write fails
    const { mediaDir } = resolveProductsPaths()
    const beforeFiles = existsSync(mediaDir) ? readdirSync(mediaDir).sort() : []
    const leakCandidate = join(root, 'leak-check.png')
    writeFileSync(leakCandidate, VALID_PNG)

    await assert.rejects(
      () => tools.get('products_update').execute({
        id: existing.product.id,
        add_media: [{ real_path: leakCandidate }],
        cover_index: 99,
      }),
      (error) => error.code === 'cover-index-invalid',
    )
    await assert.rejects(
      () => tools.get('products_create').execute({
        name: '既有战略品',
        kind: 'digital',
        link: 'https://dup.example.com',
        media: [{ real_path: leakCandidate }],
      }),
      (error) => error.code === 'name-conflict',
    )
    const afterFiles = existsSync(mediaDir) ? readdirSync(mediaDir).sort() : []
    assert.deepEqual(afterFiles, beforeFiles)
    assert.equal(existsSync(leakCandidate), true)

    // Validate overrides.cover_media_id on import create mode and clean up copies
    await assert.rejects(
      () => tools.get('products_import_from_link').execute({
        url: 'https://starlens.example.com',
        kind: 'digital',
        mode: 'create',
        overrides: {
          name: '非法封面导入',
          media: [{ real_path: leakCandidate }],
          cover_media_id: 'med_missing_override',
        },
      }),
      (error) => error.code === 'cover-media-not-found',
    )
    const afterImportFiles = existsSync(mediaDir) ? readdirSync(mediaDir).sort() : []
    assert.deepEqual(afterImportFiles, beforeFiles)
  })

  it('dedupes asset-ref items on incremental add_media, keeps source assets on remove_media_ids, and reports broken asset-ref in missing_media without real_path', async () => {
    const assetPath = join(root, 'asset-ref-check.png')
    writeFileSync(assetPath, VALID_PNG)
    const assets = new Map([
      ['ast_a', {
        id: 'ast_a',
        name: '角色A',
        handle: '角色A',
        type: 'character',
        cite: '@角色/角色A',
        files: [{ id: 'fil_a', original_name: 'a.png', real_path: assetPath, kind: 'image', size: VALID_PNG.length }],
      }],
      ['ast_b', {
        id: 'ast_b',
        name: '场景B',
        handle: '场景B',
        type: 'scene',
        cite: '@场景/场景B',
        files: [{ id: 'fil_b', original_name: 'b.png', real_path: assetPath, kind: 'image', size: VALID_PNG.length }],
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
      name: '关联增量测试',
      selling_points: '零复制增量管理',
      media: [{ source: 'asset-ref', asset_ref: { asset_id: 'ast_a', file_id: 'fil_a' } }],
    })
    assert.equal(created.product.linked_asset_count, 1)

    // Incremental add_media keeps two distinct asset-refs, dedupes duplicate ast_a,
    // and assigns an id when cover_index targets a newly added asset-ref without one
    const added = await tools.get('products_update').execute({
      id: created.product.id,
      add_media: [
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_a', file_id: 'fil_a' } },
        { source: 'asset-ref', asset_ref: { asset_id: 'ast_b', file_id: 'fil_b' } },
      ],
      cover_index: 1,
    })
    assert.equal(added.product.linked_asset_count, 2)
    assert.equal(added.product.media.length, 2)
    assert.equal(added.product.cover_media_id, added.product.media[1].id)

    const idA = added.product.media[0].id
    const removed = await tools.get('products_update').execute({
      id: created.product.id,
      remove_media_ids: [idA],
    })
    assert.equal(removed.product.linked_asset_count, 1)
    assert.equal(existsSync(assetPath), true)
    assert.ok(assets.get('ast_a'))

    // Delete remaining source asset from library and confirm missing_media diagnoses cleanly without real_path
    assets.delete('ast_b')
    const detail = await tools.get('products_get').execute({ id: created.product.id })
    assert.equal(detail.product.missing_asset_count, 1)
    assert.equal(detail.product.missing_media_count, 1)
    assert.equal(detail.product.missing_media.length, 1)
    assert.equal(detail.product.missing_media[0].source, 'asset-ref')
    assert.equal(detail.product.missing_media[0].asset_ref.asset_id, 'ast_b')
    assert.equal(Object.hasOwn(detail.product.missing_media[0], 'real_path'), false)
  })
})
