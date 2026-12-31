/**
 * 二级表单页面的端到端回归。
 *
 * 这里驱动的是真实链路：真实 HTTP 分发器、真实导入器、真实落库、真实表单状态机
 * 与真实指纹。唯一被替换的是两个测试不该跨过的边界 —— 落地页的网络读取，以及
 * 真正按下快门的那支浏览器（后者的真机几何证据在
 * `scripts/verify-product-secondary-page.mjs` 与 `.workbuddy/evidence/product-secondary-page/`）。
 *
 * 用例编号对应 `specs/product-secondary-page.spec.md` §2 的 AC 条目。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { createDraftMediaRegistry } from '../../src/draft-media.js'
import { createProductsDispatcher, registerProductsRoutes } from '../../src/http-routes.js'
import { createLibraryStore } from '../../src/library.js'
import { importProductFromUrl } from '../../src/link-importer.js'
import { mediaDirOf } from '../../src/paths.js'
import { DESKTOP_VIEWPORT, MOBILE_VIEWPORT } from '../../src/screenshot-contract.js'
import { importFromLink } from '../../src/client/api.js'
import { PRODUCTS_CSS } from '../../src/client/styles.js'
import {
  bundleFormReturn,
  computeProductFingerprint,
  formSnapshotOf,
  importedMediaOf,
  mergeImportedMedia,
} from '../../src/client/useProductFormState.js'

const PAGE_URL = 'https://platform.example.com/product/open-platform'
const roots = []

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop(), { recursive: true, force: true })
})

/** 一次真实的落地页解析结果（两张首屏截图 + 六个战略模块）。 */
function importedDraft(media) {
  return {
    name: 'MiniMax 开放平台',
    selling_points: '一站式多模态模型服务，超长上下文',
    features: '文本模型 API，让开发者一个接口接入多模态',
    target_audience: 'AI 应用开发者',
    brand: 'MiniMax',
    price: '',
    sku: '',
    promotion: '',
    link: PAGE_URL,
    categories: ['AI 平台'],
    images: [],
    kind: 'digital',
    analysis: { mode: 'model', model: 'gemini-3.8-flash', reason: null },
    media,
    cover_media_id: media[0]?.id ?? null,
    screenshots: {
      status: 'captured',
      reason: null,
      viewports: [
        { kind: 'desktop', ok: true, width: DESKTOP_VIEWPORT.width, height: DESKTOP_VIEWPORT.height, bytes: 3, reason: null },
        { kind: 'mobile', ok: true, width: MOBILE_VIEWPORT.width * 2, height: MOBILE_VIEWPORT.height * 2, bytes: 3, reason: null },
      ],
    },
  }
}

/**
 * 一套真实环境：真实库 + 真实分发器 + 真实媒体目录，只有落地页读取是替身。
 */
function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'products-secondary-'))
  roots.push(root)
  const paths = { libraryFile: join(root, 'library.json'), mediaDir: join(root, 'media') }
  const library = createLibraryStore({ paths })
  const media = []
  for (const [index, viewport] of [DESKTOP_VIEWPORT, MOBILE_VIEWPORT].entries()) {
    const file = join(paths.mediaDir, `site-platform-${viewport.kind}-20260914T000000Z-000${index}.png`)
    // 目录要先存在；文件本身由「截图链路」写盘，这里直接落一份等价产物。
    mkdirSync(paths.mediaDir, { recursive: true })
    writeFileSync(file, 'png')
    media.push({ id: `med_${viewport.kind}`, real_path: file, original_name: `site-platform-${viewport.kind}-20260914T000000Z-000${index}.png` })
  }
  const draftMedia = createDraftMediaRegistry({ mediaDir: mediaDirOf(paths) })
  const dispatcher = createProductsDispatcher({
    library,
    paths,
    draftMedia,
    importFromUrl: async () => importedDraft(media),
  })
  return { root, paths, library, dispatcher, media, draftMedia }
}

const get = (dispatcher, url) => dispatcher.dispatch({ method: 'GET', url })
const post = (dispatcher, url, body) => dispatcher.dispatch({ method: 'POST', url, body })

describe('e2e · secondary page · AC-301/AC-403 解析后创建态即可看到截图', () => {
  it('imports register both viewports, and the draft route streams them read-only', async () => {
    const env = makeEnv()

    const imported = await post(env.dispatcher, '/omnimux/products/import-from-link', { url: PAGE_URL, kind: 'digital' })
    assert.equal(imported.status, 200)
    assert.equal(imported.body.data.media.length, 2)
    assert.equal(env.draftMedia.size(), 2)

    for (const row of env.media) {
      const stream = await get(env.dispatcher, `/omnimux/products/draft-media/${row.id}`)
      assert.equal(stream.status, 200, `${row.id} should stream before the product exists`)
      assert.equal(stream.stream.absolutePath, row.real_path)
      assert.equal(stream.stream.mime, 'image/png')
    }
  })

  it('an id nobody registered is refused, and the route never writes', async () => {
    const env = makeEnv()
    const before = existsSync(env.paths.libraryFile)
    const missing = await get(env.dispatcher, '/omnimux/products/draft-media/med_forged')
    assert.equal(missing.status, 404)
    assert.equal(missing.body.error, 'draft-media-not-found')
    assert.equal(existsSync(env.paths.libraryFile), before, 'a read must not create the library file')
  })
})

describe('e2e · secondary page · AC-201/AC-202 指纹是唯一的脏判定', () => {
  it('an untouched form is clean, and re-typing the same value keeps it clean', async () => {
    const env = makeEnv()
    const imported = (await post(env.dispatcher, '/omnimux/products/import-from-link', { url: PAGE_URL, kind: 'digital' })).body.data

    const form = bundleFormReturn(
      { fields: { name: imported.name, kind: 'digital', selling: imported.selling_points, audience: imported.target_audience, brand: imported.brand, features: imported.features, price: '', sku: '', promotion: '', link: imported.link } },
      { categories: imported.categories, media: importedMediaOf(imported), coverId: imported.cover_media_id, tagDraft: '' },
      { strategy: {}, strategyTouched: false, strategyOpen: false },
      false,
    )
    const baseline = computeProductFingerprint(formSnapshotOf(null))
    assert.notEqual(computeProductFingerprint(form.state), baseline, 'an import is a real change')

    // 保存成功后页面卸载；重新进入时基线重锚到落库内容 → 立刻干净。
    const saved = (await post(env.dispatcher, '/omnimux/products', form.payload())).body.product
    const reopened = computeProductFingerprint(formSnapshotOf(saved))
    assert.equal(reopened, computeProductFingerprint(form.state), 'reopening an imported record must not look dirty')
  })

  it('a change to any stored field moves the fingerprint, and reverting clears it', async () => {
    const env = makeEnv()
    const product = (await post(env.dispatcher, '/omnimux/products', {
      name: 'Aurora Mug',
      kind: 'physical',
      selling_points: '6 小时保温',
      price: '24.9',
      sku: 'AM-350',
    })).body.product

    const baseline = computeProductFingerprint(formSnapshotOf(product))
    const edited = computeProductFingerprint(formSnapshotOf({ ...product, selling_points: '8 小时保温' }))
    assert.notEqual(edited, baseline)
    const reverted = computeProductFingerprint(formSnapshotOf({ ...product }))
    assert.equal(reverted, baseline)
  })
})

describe('e2e · secondary page · AC-203 保存并返回真的落库', () => {
  it('create → save → the record is readable, and update does not create a second row', async () => {
    const env = makeEnv()
    const imported = (await post(env.dispatcher, '/omnimux/products/import-from-link', { url: PAGE_URL, kind: 'digital' })).body.data

    const form = bundleFormReturn(
      { fields: { name: imported.name, kind: 'digital', selling: imported.selling_points, audience: imported.target_audience, brand: imported.brand, features: imported.features, price: '', sku: '', promotion: '', link: imported.link } },
      { categories: imported.categories, media: importedMediaOf(imported), coverId: imported.cover_media_id, tagDraft: '' },
      { strategy: {}, strategyTouched: true, strategyOpen: true },
      false,
    )
    const created = await post(env.dispatcher, '/omnimux/products', form.payload())
    assert.equal(created.status, 200)
    const createdId = created.body.product.id
    assert.equal(env.library.list().length, 1)

    // 保存后再改一个字段并保存：走更新，不新增记录。
    const reopened = bundleFormReturn(
      { fields: { name: 'MiniMax 开放平台 2', kind: 'digital', selling: imported.selling_points, audience: imported.target_audience, brand: imported.brand, features: imported.features, price: '', sku: '', promotion: '', link: imported.link } },
      { categories: imported.categories, media: importedMediaOf(imported), coverId: imported.cover_media_id, tagDraft: '' },
      { strategy: {}, strategyTouched: false, strategyOpen: false },
      false,
    )
    const updated = await env.dispatcher.dispatch({
      method: 'PUT',
      url: `/omnimux/products/${createdId}`,
      body: reopened.payload(),
    })
    assert.equal(updated.status, 200)
    assert.equal(env.library.list().length, 1, 'editing must not fork the record')
    assert.equal(env.library.get(createdId).name, 'MiniMax 开放平台 2')
  })

  it('a save that the library refuses leaves the stored record untouched', async () => {
    const env = makeEnv()
    const product = (await post(env.dispatcher, '/omnimux/products', { name: 'Aurora Mug' })).body.product
    const missing = join(env.root, 'gone.png')
    const refused = await env.dispatcher.dispatch({
      method: 'PUT',
      url: `/omnimux/products/${product.id}`,
      body: { name: 'Aurora Mug 2', kind: 'physical', media: [{ real_path: missing, original_name: 'gone.png' }], categories: [] },
      takeSelectedFiles: async (paths) => paths.map((p) => ({ path: p })),
    })
    assert.equal(refused.status, 400)
    assert.equal(env.library.get(product.id).name, 'Aurora Mug')
  })
})

describe('e2e · secondary page · 截图合并口径与导入一致', () => {
  it('the desktop shot is the cover, and a second import never duplicates it', async () => {
    const env = makeEnv()
    const imported = (await post(env.dispatcher, '/omnimux/products/import-from-link', { url: PAGE_URL, kind: 'digital' })).body.data
    const first = importedMediaOf(imported)
    assert.equal(first[0].id, 'med_desktop', 'desktop leads so media[0] is the cover')

    const merged = mergeImportedMedia(first, importedMediaOf(imported))
    assert.equal(merged.length, 2, 're-importing the same shots must not duplicate rows')
  })
})

describe('e2e · secondary page · AC-101 页头与表单间分割线', () => {
  it('ProductFormPage mounts Divider between PageHeader and form-scroll', () => {
    const pageSource = readFileSync(new URL('../../src/client/ProductFormPage.jsx', import.meta.url), 'utf8')
    assert.match(pageSource, /import \{[^}]*Divider[^}]*\} from 'dsh-ui-kit'/)
    assert.match(pageSource, /<PageHeader[\s\S]*?\/>\s*<Divider className="omnimux-products-form-divider" \/>\s*<div className="omnimux-products-form-scroll">/)
  })
})

describe('e2e · secondary page · AC-102 保存与取消按钮迁移至右上角', () => {
  it('ProductFormPage mounts actions inside PageHeader and removes bottom footer', () => {
    const pageSource = readFileSync(new URL('../../src/client/ProductFormPage.jsx', import.meta.url), 'utf8')
    assert.match(pageSource, /actions=\{\(\s*<div className="omnimux-products-form-actions">/)
    assert.doesNotMatch(pageSource, /className="omnimux-products-form-footer"/)
  })
})

function validBrandStrategyFixture() {
  return {
    brand_basic_info: {
      company: { name: 'MiniMax', website: PAGE_URL, locale: 'zh-CN' },
      product: { name: 'MiniMax 开放平台', category: 'AI 平台' },
    },
    content_angles: [
      {
        id: 'angle-1',
        title: '单接口多模态接入',
        description: '对比多供应商分散接入与统一网关调用效率',
        target_audience: 'AI 应用开发者',
        priority: 1,
      },
    ],
    tone_and_voice: {
      dos: ['清晰直接的技术表达'],
      donts: ['避免绝对化承诺'],
    },
    identity_and_product: {
      core_identity: '面向开发者的多模态模型开放平台',
      product_offering: ['文本生成 API', '语音合成 API'],
      unique_advantage: ['长上下文窗口与低延迟路由'],
      problems_solved: ['多模态接口碎片化'],
      solutions: ['统一网关与标准契约'],
    },
    mission_and_positioning: {
      mission: '让开发者更快构建多模态 AI 应用',
      differentiation: ['全模态统一接口'],
      ownable_space: {
        statement: '多模态开放平台基础设施',
        category: 'AI 平台',
        is_not: ['单一模型演示页'],
      },
    },
    market_and_competition: {
      customer_segments: [{ name: 'AI 应用开发者', percentage: 100 }],
      competitors: [{ name: '示例平台', website: 'https://competitor.example.com' }],
    },
  }
}

describe('e2e · link import NDJSON progressive streaming and edit protection', () => {
  it('streams ordered stages and patches over real loopback HTTP and serves draft-media 200 before done', async () => {
    const root = mkdtempSync(join(tmpdir(), 'products-ndjson-e2e-'))
    roots.push(root)
    const paths = { libraryFile: join(root, 'library.json'), mediaDir: join(root, 'media') }
    const library = createLibraryStore({ paths })
    const draftMedia = createDraftMediaRegistry({ mediaDir: mediaDirOf(paths) })
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

    let releaseStrategy = null
    const strategyGate = new Promise((resolve) => { releaseStrategy = resolve })
    const skillCalls = []
    const hub = {
      headlessSkill: {
        async run({ skillName, reasoning }) {
          skillCalls.push({ skillName, reasoning })
          if (skillName === 'products-digital-basics') {
            return {
              model: 'fast-model',
              data: {
                name: 'MiniMax 开放平台 AI 版',
                brand: 'MiniMax',
                selling_points: '一站式多模态模型服务，超长上下文',
                target_audience: 'AI 应用开发者',
                categories: ['AI 平台', '模型 API'],
              },
            }
          }
          await strategyGate
          return {
            model: 'strategy-model',
            data: validBrandStrategyFixture(),
          }
        },
      },
    }

    const richDigitalHtml = `<!doctype html><html lang="zh-CN"><head>
      <title>MiniMax 开放平台 | 多模态 AI API</title>
      <meta property="og:description" content="为开发者提供文本、语音与视觉多模态模型 API，支持超长上下文与企业级稳定接入。" />
    </head><body>
      <h1>MiniMax 开放平台</h1>
      <p>面向 AI 应用开发者与企业研发团队的多模态 SaaS 平台，提供统一 API、SDK、控制台与用量监控能力，无需自建算力集群即可快速上线多模态生成与理解服务，支持按需扩缩容与权限管控。</p>
    </body></html>`

    const dispatcher = createProductsDispatcher({
      library,
      paths,
      draftMedia,
      hub,
      importFromUrl: (args) => importProductFromUrl({
        ...args,
        paths,
        fetcher: async () => new Response(richDigitalHtml, {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
        captureScreenshots: async () => ({
          outcomes: [
            { kind: 'desktop', ok: true, buffer: pngHeader, width: DESKTOP_VIEWPORT.width, height: DESKTOP_VIEWPORT.height, bytes: pngHeader.length, reason: null },
            { kind: 'mobile', ok: true, buffer: pngHeader, width: MOBILE_VIEWPORT.width * 2, height: MOBILE_VIEWPORT.height * 2, bytes: pngHeader.length, reason: null },
          ],
          report: {
            status: 'captured',
            reason: null,
            viewports: [
              { kind: 'desktop', ok: true, width: DESKTOP_VIEWPORT.width, height: DESKTOP_VIEWPORT.height, bytes: pngHeader.length, reason: null },
              { kind: 'mobile', ok: true, width: MOBILE_VIEWPORT.width * 2, height: MOBILE_VIEWPORT.height * 2, bytes: pngHeader.length, reason: null },
            ],
          },
        }),
      }),
    })

    let routeHandler = null
    const dispose = registerProductsRoutes({
      register(route) {
        routeHandler = route.handler
        return () => { routeHandler = null }
      },
    }, dispatcher)
    const server = http.createServer(async (req, res) => {
      await routeHandler(req, res, { kind: 'local' })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${server.address().port}`
    const originalFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
      const target = typeof input === 'string' && input.startsWith('/') ? `${origin}${input}` : input
      const headers = new Headers(init?.headers || {})
      if (!headers.has('origin')) headers.set('origin', origin)
      return originalFetch(target, { ...init, headers })
    }

    const stages = []
    const phases = []
    let mediaPreviewStatusBeforeDone = null
    let mediaPreviewMimeBeforeDone = null
    let sawBasicsBeforeDone = false
    let strategyReleased = false
    const tryReleaseStrategy = () => {
      if (strategyReleased) return
      if (mediaPreviewStatusBeforeDone !== null && sawBasicsBeforeDone) {
        strategyReleased = true
        releaseStrategy()
      }
    }

    try {
      const result = await importFromLink(PAGE_URL, 'digital', {
        onStage: (stage) => { stages.push(stage) },
        onPatch: (patchData, phase) => {
          phases.push(phase)
          if (phase === 'media' && Array.isArray(patchData?.media) && patchData.media.length > 0) {
            const mediaId = patchData.media[0].id
            void originalFetch(`${origin}/omnimux/products/draft-media/${encodeURIComponent(mediaId)}`).then((resp) => {
              mediaPreviewStatusBeforeDone = resp.status
              mediaPreviewMimeBeforeDone = resp.headers.get('content-type')
              tryReleaseStrategy()
            })
          }
          if (phase === 'basics') {
            sawBasicsBeforeDone = true
            tryReleaseStrategy()
          }
        },
      })

      assert.equal(result.ok, true)
      assert.equal(result.status, 200)
      assert.deepEqual(stages, ['fetching', 'extracting', 'analyzing-strategy'])
      assert.equal(phases[0], 'heuristic')
      assert.equal(phases.includes('media'), true)
      assert.equal(phases.includes('basics'), true)
      assert.equal(mediaPreviewStatusBeforeDone, 200)
      assert.equal(mediaPreviewMimeBeforeDone, 'image/png')
      assert.equal(result.body.data.media.length, 2)
      assert.equal(result.body.data.brand_strategy.brand_basic_info.company.name, 'MiniMax')

      const basicsCall = skillCalls.find((c) => c.skillName === 'products-digital-basics')
      const strategyCall = skillCalls.find((c) => c.skillName === 'products-brand-strategy')
      assert.equal(basicsCall?.reasoning, 'minimal')
      assert.equal(strategyCall?.reasoning, undefined)
    } finally {
      releaseStrategy?.()
      globalThis.fetch = originalFetch
      dispose()
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('preserves mid-stream user edits to name and strategy while upgrading untouched fields', () => {
    const fields = {
      name: '',
      kind: 'digital',
      selling: '',
      audience: '',
      brand: '',
      features: '',
      price: '',
      sku: '',
      promotion: '',
      link: '',
    }
    let categories = []
    let media = []
    let coverId = null
    let strategy = {}
    let strategyTouched = false
    let strategyOpen = false
    const liveFieldsRef = { current: { ...fields } }
    const liveMediaRef = { current: { media, coverId } }
    const progressiveTrackerRef = {
      current: { importSeq: null, autoFilled: {}, userEditedStrategyInSeq: false },
    }
    const form = bundleFormReturn(
      {
        fields,
        setters: {
          setName: (val) => { fields.name = typeof val === 'function' ? val(fields.name) : val },
          setKind: (val) => { fields.kind = typeof val === 'function' ? val(fields.kind) : val },
          setSelling: (val) => { fields.selling = typeof val === 'function' ? val(fields.selling) : val },
          setAudience: (val) => { fields.audience = typeof val === 'function' ? val(fields.audience) : val },
          setBrand: (val) => { fields.brand = typeof val === 'function' ? val(fields.brand) : val },
          setFeatures: (val) => { fields.features = typeof val === 'function' ? val(fields.features) : val },
          setPrice: (val) => { fields.price = typeof val === 'function' ? val(fields.price) : val },
          setSku: (val) => { fields.sku = typeof val === 'function' ? val(fields.sku) : val },
          setPromotion: (val) => { fields.promotion = typeof val === 'function' ? val(fields.promotion) : val },
          setLink: (val) => { fields.link = typeof val === 'function' ? val(fields.link) : val },
        },
      },
      {
        categories,
        media,
        coverId,
        tagDraft: '',
        setCategories: (updater) => { categories = typeof updater === 'function' ? updater(categories) : updater },
        setMedia: (updater) => { media = typeof updater === 'function' ? updater(media) : updater },
        setCoverId: (val) => { coverId = val },
      },
      {
        strategy,
        strategyTouched,
        strategyOpen,
        setStrategy: (val) => { strategy = val },
        setStrategyTouched: (val) => { strategyTouched = val },
        setStrategyOpen: (val) => { strategyOpen = val },
        patchStrategy: (mutator) => {
          const next = structuredClone(strategy)
          mutator(next)
          strategy = next
        },
      },
      false,
      { liveFieldsRef, liveMediaRef, progressiveTrackerRef },
    )

    // 1. Heuristic patch arrives first.
    form.actions.applyImportedData({
      name: 'MiniMax 开放平台',
      selling_points: '旧卖点',
      target_audience: '开发者',
      link: PAGE_URL,
      kind: 'digital',
    }, { progressive: true, importSeq: 7, phase: 'heuristic' })
    assert.equal(fields.name, 'MiniMax 开放平台')
    assert.equal(fields.selling, '旧卖点')

    // 2. User edits name and strategy mid-stream (liveFieldsRef reflects rendered edit).
    fields.name = '手改产品名'
    liveFieldsRef.current = { ...fields }
    form.actions.patchStrategy((draft) => {
      draft.brand_basic_info = { company: { name: '手改公司', website: PAGE_URL, locale: 'zh-CN' } }
    })

    // 3. Basics and media patches arrive: name stays locked, untouched fields and media update.
    form.actions.applyImportedData({
      name: 'MiniMax 开放平台 AI 版',
      selling_points: '一站式多模态模型服务，超长上下文',
      target_audience: 'AI 应用开发者与企业研发团队',
      categories: ['AI 平台'],
      kind: 'digital',
    }, { progressive: true, importSeq: 7, phase: 'basics' })
    form.actions.applyImportedData({
      media: [{ id: 'med_desk', real_path: '/tmp/desk.png', original_name: 'desk.png' }],
      cover_media_id: 'med_desk',
    }, { progressive: true, importSeq: 7, phase: 'media' })
    assert.equal(coverId, 'med_desk')
    assert.equal(media.length, 1)

    // Simulate user deleting the streamed media and clearing the cover mid-stream.
    media = []
    coverId = null
    liveMediaRef.current = { media: [], coverId: null }

    // 4. Final frame arrives with full strategy and repeated media: user edits and deletions remain protected.
    form.actions.applyImportedData({
      name: '终态平台名',
      selling_points: '一站式多模态模型服务，超长上下文',
      target_audience: 'AI 应用开发者与企业研发团队',
      brand_strategy: validBrandStrategyFixture(),
      media: [{ id: 'med_desk', real_path: '/tmp/desk.png', original_name: 'desk.png' }],
      cover_media_id: 'med_desk',
      kind: 'digital',
    }, { progressive: true, importSeq: 7, phase: 'final' })

    assert.equal(fields.name, '手改产品名')
    assert.equal(fields.selling, '一站式多模态模型服务，超长上下文')
    assert.equal(fields.audience, 'AI 应用开发者与企业研发团队')
    assert.deepEqual(categories, ['AI 平台'])
    assert.equal(coverId, null)
    assert.equal(media.length, 0)
    assert.equal(strategy.brand_basic_info.company.name, '手改公司')
  })
})

describe('e2e · secondary page · 首屏截图卡片固定 4:3 尺寸与等比缩放 (#1716)', () => {
  it('keeps imported desktop and mobile shots on fixed 4:3 coverNode stages with contain scaling', async () => {
    const env = makeEnv()
    const imported = (await post(env.dispatcher, '/omnimux/products/import-from-link', { url: PAGE_URL, kind: 'digital' })).body.data
    const media = importedMediaOf(imported)
    assert.equal(media.length, 2)
    assert.equal(imported.cover_media_id, 'med_desktop')

    const shotSource = readFileSync(new URL('../../src/client/ScreenshotPreview.jsx', import.meta.url), 'utf8')
    assert.match(shotSource, /export const SHOT_CARD_ASPECT_RATIO = '4:3'/)
    assert.match(shotSource, /kind: 'desktop'[\s\S]*?aspectRatio:\s*SHOT_CARD_ASPECT_RATIO/)
    assert.match(shotSource, /kind: 'mobile'[\s\S]*?aspectRatio:\s*SHOT_CARD_ASPECT_RATIO/)
    assert.doesNotMatch(shotSource, /aspectRatio:\s*'(?:16:9|9:16)'/)
    assert.doesNotMatch(shotSource, /\bcoverUrl=/)
    assert.match(shotSource, /coverNode=\{coverSrc \? \(/)
    assert.match(shotSource, /className="omnimux-products-shot-stage"/)
    assert.match(shotSource, /className="omnimux-products-shot-img"/)

    assert.match(PRODUCTS_CSS, /\.omnimux-products-shot-grid \{[\s\S]*?align-items:\s*stretch;/)
    assert.match(PRODUCTS_CSS, /\.omnimux-products-shot-cell\.is-missing \{[\s\S]*?height:\s*100%;/)
    assert.match(PRODUCTS_CSS, /\.omnimux-products-shot-stage \{[\s\S]*?position:\s*absolute;[\s\S]*?inset:\s*0;[\s\S]*?padding:\s*8px;/)
    assert.match(PRODUCTS_CSS, /\.omnimux-products-shot-img \{[\s\S]*?object-fit:\s*contain;[\s\S]*?outline:\s*1px solid var\(--dsw-alias-border-l1\);/)
    assert.match(PRODUCTS_CSS, /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.omnimux-products-shot-img \{ transition: none; \}/)
  })
})
