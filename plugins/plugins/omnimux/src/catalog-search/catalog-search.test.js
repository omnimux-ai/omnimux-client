import assert from 'node:assert/strict'
import test from 'node:test'
import { descriptionSimilarity, toolDefinitionChars } from '../../../../scripts/agent-tools-suite/budget.mjs'
import { mountCatalogSearchTool, CATALOG_SEARCH_TOOL_NAME } from './register.js'
import { searchUnifiedCatalog } from './service.js'
import { mountTemplatesTools } from '../templates/register.js'
import { mountPresetsTools } from '../presets/register.js'
import { ALL_CREATIVE_TEMPLATES } from '../templates/data.js'
import { getCreativeTemplateDetail } from '../templates/tools.js'
import { PRESET_DIMENSIONS } from '../presets/tools.js'
import { createHubEventBus } from '../events/hub-event-bus.js'
import { CREATIVE_BRIEF_TOOL_NAME, createCreativeBriefCoordinator, mountCreativeBriefTool } from '../tools/creative-brief.js'
import { JSON_TOOL_OUTPUT } from '../tools/schema.js'

const FORBIDDEN_SCHEMA_KEYS = new Set([
  'minimum',
  'maximum',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'uniqueItems',
  'anyOf',
  'allOf',
  'not',
  'nullable',
  '$ref',
  '$defs',
])

function collectSchemaKeys(node, out = new Set()) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) collectSchemaKeys(item, out)
    return out
  }
  for (const [k, v] of Object.entries(node)) {
    out.add(k)
    collectSchemaKeys(v, out)
  }
  return out
}

function legacyIncludesCount(query) {
  const needle = String(query).toLowerCase().trim()
  let count = 0
  for (const item of ALL_CREATIVE_TEMPLATES) {
    const hay = [
      item.title,
      item.titleZh,
      item.titleEn,
      item.description,
      item.prompt,
      item.badge,
      item.categorySlug,
      item.id,
    ].filter(Boolean).join(' ').toLowerCase()
    if (hay.includes(needle)) count += 1
  }
  for (const dim of Object.values(PRESET_DIMENSIONS)) {
    for (const item of dim.items) {
      const hay = [
        item.title,
        item.titleZh,
        item.description,
        item.prompt,
        item.categoryName,
        item.categoryNameZh,
        item.id,
      ].filter(Boolean).join(' ').toLowerCase()
      if (hay.includes(needle)) count += 1
    }
  }
  return count
}

test('omnimux_catalog_search satisfies schema, budget, and description-distinctness contracts', () => {
  const registered = new Map()
  const fakeCtx = {
    tools: { register: (tool) => registered.set(tool.name, tool) },
    get: () => undefined,
  }
  mountCatalogSearchTool(fakeCtx)
  mountTemplatesTools(fakeCtx)
  mountPresetsTools(fakeCtx)

  const tool = registered.get(CATALOG_SEARCH_TOOL_NAME)
  assert.ok(tool, 'omnimux_catalog_search must register')
  assert.equal(typeof tool.output?.render, 'function')

  const chars = toolDefinitionChars(tool)
  assert.ok(chars <= 1500, `omnimux_catalog_search definition chars too large: ${chars} > 1500`)

  const keys = collectSchemaKeys(tool.parameters)
  for (const forbidden of FORBIDDEN_SCHEMA_KEYS) {
    assert.equal(keys.has(forbidden), false, `DSH forbidden schema keyword used: ${forbidden}`)
  }

  const tplTool = registered.get('omnimux_creative_templates_search')
  const presetTool = registered.get('omnimux_marketing_presets_search')
  const simTpl = descriptionSimilarity(tool.description, tplTool.description)
  const simPreset = descriptionSimilarity(tool.description, presetTool.description)
  assert.ok(simTpl < 0.55, `description too similar to templates tool: ${simTpl}`)
  assert.ok(simPreset < 0.55, `description too similar to presets tool: ${simPreset}`)
  assert.equal(tool.description.includes('\u00b7'), false)
})

test('searchUnifiedCatalog merges 4 buckets, supports detail_id readback, validates args, and isolates missing/slow seams', async () => {
  const mockCtx = {
    get(name) {
      if (name === 'assetLibrary') {
        return {
          searchAssets: async ({ query }) => ({
            assets: [{ id: 'ast_1', name: '林晓', type: 'character', cite: '@角色/林晓', tags: ['美妆'], description: '美妆达人' }],
            cloud_assets: [{ id: 'cloud_1', name: 'Beauty Studio', category: 'scene', sub_category: 'indoor', media_type: 'image', tags: ['beauty'], description: `query=${query}` }],
            cloud_total: 12,
          }),
        }
      }
      if (name === 'inspirationLibrary') {
        return {
          searchInspirations: async () => ({
            items: [{ id: 'insp_1', title: '口红开场拆解', platform: 'tiktok', type: 'video', tags: ['lipstick'], hook_summary: '前3秒特写' }],
            cloud_items: [{ id: '9001', cloud_id: '9001', local_id: null, title: 'Lipstick Viral', platform: 'tiktok', type: 'video', category: 'beauty', views: 500000, tags: ['beauty'] }],
            cloud_total: 8,
            cloud_status: 'ok',
          }),
        }
      }
      return undefined
    },
  }

  const res = await searchUnifiedCatalog(mockCtx, { query: '口红美妆', limit: 3 })
  assert.equal(res.ok, true)
  assert.equal(res.mode, 'search')
  assert.ok(res.buckets.templates.items.length > 0)
  assert.ok(res.buckets.presets.items.length > 0)
  assert.equal(res.buckets.assets.local_total, 1)
  assert.equal(res.buckets.assets.cloud_total, 12)
  assert.equal(res.buckets.assets.items.length, 2)
  assert.equal(res.buckets.inspirations.items.length, 2)
  assert.equal(res.buckets.inspirations.cloud_status, 'ok')
  assert.ok(res.next_steps.length >= 3)

  // Detail readback: template, featured app, preset, missing
  const tplDetail = await searchUnifiedCatalog(mockCtx, { detail_id: 'tpl-pippit-pippit-marketing-agent-01-mksg_4098107267844' })
  assert.equal(tplDetail.ok, true)
  assert.equal(tplDetail.source, 'template')
  assert.ok(tplDetail.item.promptZh)
  assert.ok(tplDetail.item.videoVariants.length > 0)

  const appDetail = await searchUnifiedCatalog(mockCtx, { detail_id: 'app-creatify-app-demo' })
  assert.equal(appDetail.ok, true)
  assert.equal(appDetail.source, 'template')
  assert.ok(appDetail.item.manifest)

  const presetDetail = await searchUnifiedCatalog(mockCtx, { detail_id: 'gxgen-hook-01-epic-fail' })
  assert.equal(presetDetail.ok, true)
  assert.equal(presetDetail.source, 'preset')
  assert.ok(presetDetail.item.prompt)

  const missingDetail = await searchUnifiedCatalog(mockCtx, { detail_id: 'does-not-exist-xyz' })
  assert.equal(missingDetail.ok, false)
  assert.equal(missingDetail.error, 'detail-not-found')
  assert.equal(missingDetail.retryable, true)

  // Runtime bounds validation
  for (const badLimit of [0, -1, 16, 1.5, '5']) {
    const out = await searchUnifiedCatalog(mockCtx, { limit: badLimit })
    assert.equal(out.ok, false)
    assert.equal(out.error, 'invalid-limit')
  }
  for (const badScopes of [[], ['bogus'], 'templates']) {
    const out = await searchUnifiedCatalog(mockCtx, { scopes: badScopes })
    assert.equal(out.ok, false)
    assert.equal(out.error, 'invalid-scopes')
  }

  // Unavailable seams are exposed transparently while templates/presets still succeed
  const emptyCtx = { get: () => undefined }
  const partial = await searchUnifiedCatalog(emptyCtx, { query: '口红' })
  assert.equal(partial.ok, true)
  assert.equal(partial.buckets.assets.status, 'unavailable')
  assert.equal(partial.buckets.inspirations.status, 'unavailable')
  assert.ok(partial.buckets.templates.items.length > 0)

  // Slow cloud inspiration fallback isolates timeout cleanly
  const slowCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async () => {
            await new Promise((resolve) => setTimeout(resolve, 150))
            return { total: 1, items: [{ id: 1, title: 'Slow' }] }
          },
        }
      }
      return undefined
    },
  }
  const timedOut = await searchUnifiedCatalog(slowCtx, { query: '口红', scopes: ['templates', 'inspirations'] }, { timeoutMs: 25 })
  assert.equal(timedOut.ok, true)
  assert.equal(timedOut.buckets.inspirations.cloud_status, 'timeout')
  assert.ok(timedOut.buckets.templates.items.length > 0)

  // Zero-hit returns facets
  const zero = await searchUnifiedCatalog(emptyCtx, { query: 'zzzz-unmatchable-987654321', scopes: ['templates', 'presets'] })
  assert.equal(zero.total_hits, 0)
  assert.ok(zero.facets?.templates?.categories?.length >= 5)
  assert.ok(zero.facets?.presets?.dimensions?.length === 3)

  // Punctuation-only query returns 0 + facets instead of dumping all 402 templates
  const punct = await searchUnifiedCatalog(emptyCtx, { query: '!!!', scopes: ['templates', 'presets'] })
  assert.equal(punct.total_hits, 0)
  assert.ok(punct.facets?.templates?.categories?.length >= 5)

  // Blank or non-string detail_id fails explicitly rather than falling through to browse-all
  for (const badDetail of ['', '   ', 123]) {
    const out = await searchUnifiedCatalog(emptyCtx, { detail_id: badDetail })
    assert.equal(out.ok, false)
    assert.equal(out.error, 'invalid-detail-id')
  }

  // include_cloud: false propagates and keeps inspirations bucket status 'ok' even with 0 local matches
  const skippedCtx = {
    get(name) {
      if (name === 'assetLibrary') {
        return {
          searchAssets: async (args) => {
            assert.equal(args.include_cloud, false)
            return { assets: [], cloud_total: 0 }
          },
        }
      }
      if (name === 'inspirationLibrary') {
        return {
          searchInspirations: async (args) => {
            assert.equal(args.include_cloud, false)
            return { items: [], cloud_status: 'skipped', cloud_total: 0 }
          },
        }
      }
      return undefined
    },
  }
  const skippedRes = await searchUnifiedCatalog(skippedCtx, { query: '口红', include_cloud: false, scopes: ['assets', 'inspirations'] })
  assert.equal(skippedRes.ok, true)
  assert.equal(skippedRes.buckets.inspirations.status, 'ok')
  assert.equal(skippedRes.buckets.inspirations.cloud_status, 'skipped')

  // Pre-aborted signal returns immediately without invoking inspirationCatalog.listItems
  let fallbackCalls = 0
  const preAbortedController = new AbortController()
  preAbortedController.abort()
  const abortCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async () => {
            fallbackCalls += 1
            return new Promise(() => {})
          },
        }
      }
      return undefined
    },
  }
  const abortedRes = await searchUnifiedCatalog(
    abortCtx,
    { query: '口红', scopes: ['inspirations'] },
    { signal: preAbortedController.signal, timeoutMs: 5000 },
  )
  assert.equal(fallbackCalls, 0)
  assert.equal(abortedRes.buckets.inspirations.cloud_status, 'aborted')

  // Short-ASCII synonym boundary guard over real bundled catalogs ('宠物' must NOT match 'catch'/'catalogue')
  const petRes = await searchUnifiedCatalog(emptyCtx, { query: '宠物', scopes: ['templates', 'presets'], limit: 10 })
  assert.equal(
    petRes.buckets.presets.items.some((it) => it.id === 'gxgen-hook-09-product-dodge'),
    false,
    '宠物 query must not match catch via prefix cat',
  )
})

test('10-query Chinese e-commerce & short-video benchmark: unified bilingual search outperforms legacy single-string includes', async (t) => {
  const queries = [
    '美妆护肤口红种草视频',
    'SaaS软件录屏演示',
    '防摔硬核测评开场',
    '女装穿搭模特试穿',
    '3D广告牌视效大片',
    '黄金前3秒开场钩子',
    '产品痛点到解决方案带货脚本',
    '街头采访反转种草',
    '微距特写质感展示',
    '咖啡抹茶饮品开箱',
  ]

  const emptyCtx = { get: () => undefined }
  let legacyMatchedQueries = 0
  let newMatchedQueries = 0
  let legacyTotalHits = 0
  let newTotalHits = 0

  for (const q of queries) {
    const legacyHits = legacyIncludesCount(q)
    const res = await searchUnifiedCatalog(emptyCtx, {
      query: q,
      scopes: ['templates', 'presets'],
      limit: 5,
    })
    const tplTotal = res.buckets.templates.total
    const presetTotal = res.buckets.presets.total
    const combinedTotal = tplTotal + presetTotal

    if (legacyHits > 0) legacyMatchedQueries += 1
    if (combinedTotal > 0) newMatchedQueries += 1
    legacyTotalHits += legacyHits
    newTotalHits += combinedTotal

    if (q === '防摔硬核测评开场') {
      const top2 = res.buckets.templates.items.slice(0, 2)
      assert.ok(top2.some((it) => it.categorySlug === 'durability-test'), 'durability query should rank durability-test in Top 2')
    }

    t.diagnostic(`query="${q}" legacy=${legacyHits} new=${combinedTotal} (tpl=${tplTotal}, preset=${presetTotal}) top="${res.buckets.templates.items[0]?.title || res.buckets.presets.items[0]?.titleZh || '-'}"`)
  }

  t.diagnostic(`summary: matchedQueries legacy=${legacyMatchedQueries}/10 vs new=${newMatchedQueries}/10; totalHits legacy=${legacyTotalHits} vs new=${newTotalHits}`)
  assert.ok(newMatchedQueries >= 9, `expected >= 9/10 queries matched, got ${newMatchedQueries}/10`)
  assert.ok(newMatchedQueries > legacyMatchedQueries, 'new search must match strictly more queries than legacy .includes()')
  assert.ok(newTotalHits > legacyTotalHits, 'new search must return strictly more relevant hits than legacy .includes()')
})

test('searchUnifiedCatalog exposes sanitized visual previews that resolve cleanly in mountCreativeBriefTool', async () => {
  const ctx = {
    get(name) {
      if (name === 'assetLibrary') {
        return {
          searchAssets: async () => ({
            assets: [{ id: 'asset-local-1', name: '本地主视觉', type: 'scene', tags: ['美妆'] }],
            cloud_assets: [
              {
                id: 'cloud-ok-1',
                name: '云端摄影棚',
                category: 'scene',
                thumb_url: 'https://assets.omnimux.ai/thumbs/cloud-ok-1.webp',
              },
              {
                id: 'cloud-unsafe-1',
                name: '非法协议',
                category: 'scene',
                thumb_url: 'javascript:alert(1)',
              },
            ],
            cloud_total: 2,
          }),
        }
      }
      return undefined
    },
  }

  const res = await searchUnifiedCatalog(ctx, { query: '口红', scopes: ['templates', 'assets'], limit: 3 })
  assert.equal(res.ok, true)
  const tplWithPreview = res.buckets.templates.items.find((it) => Boolean(it.previewUrl))
  assert.ok(tplWithPreview, 'template items should include sanitized previewUrl')
  assert.equal(Object.hasOwn(tplWithPreview, 'thumbnailUrl'), false, 'raw thumbnailUrl must not be leaked alongside previewUrl')
  const cloudOk = res.buckets.assets.items.find((it) => it.id === 'cloud-ok-1')
  const cloudUnsafe = res.buckets.assets.items.find((it) => it.id === 'cloud-unsafe-1')
  const localAsset = res.buckets.assets.items.find((it) => it.id === 'asset-local-1')
  assert.equal(cloudOk?.previewUrl, 'https://assets.omnimux.ai/thumbs/cloud-ok-1.webp')
  assert.equal(cloudUnsafe?.previewUrl, undefined)
  assert.equal(localAsset?.previewAssetId, '@asset/asset-local-1')
  assert.ok(res.next_steps.some((step) => step.includes('omnimux_ask_creative_brief')))

  const hubEvents = createHubEventBus()
  const requests = []
  const off = hubEvents.subscribe((event) => {
    if (event.type === 'omnimux:creative-brief-requested') {
      requests.push(event.payload)
      coordinator.resolve(event.payload.id, { selected: ['tpl'] })
    }
  })
  const coordinator = createCreativeBriefCoordinator({ hubEvents })
  const registered = new Map()
  mountCreativeBriefTool(
    { tools: { register: (def) => registered.set(def.name, def) } },
    {
      coordinator,
      mediaResolver: {
        resolveReference: async (ref) => (ref === '@asset/asset-local-1'
          ? { ok: true, handle: { v: 1, scope: 'library-file', libraryAssetId: 'asset-local-1', fileId: 'f1' } }
          : { ok: false }),
      },
      jsonOut: JSON_TOOL_OUTPUT,
    },
  )
  try {
    const out = await registered.get(CREATIVE_BRIEF_TOOL_NAME).execute(
      {
        question: '选择更贴合的视觉方向',
        options: [
          { id: 'tpl', label: tplWithPreview.title, previewUrl: tplWithPreview.previewUrl },
          { id: 'cloud', label: cloudOk.name, previewUrl: cloudOk.previewUrl },
          { id: 'local', label: localAsset.name, previewAssetId: localAsset.previewAssetId },
        ],
      },
      { agent: { session: { id: 'sess-visual-bridge' } } },
    )
    assert.equal(out.ok, true)
    assert.equal(out.status, 'submitted')
    assert.deepEqual(out.selected, ['tpl'])
    assert.equal(requests.length, 1)
    for (const opt of requests[0].options) {
      assert.equal(opt.previewStatus, 'ready')
      assert.ok(opt.previewUrl)
    }
  } finally {
    off()
    coordinator.disposeAll()
  }
})

test('real bundled catalog recall for narrow Chinese e-commerce terms and false-positive boundary guards', async () => {
  const emptyCtx = { get: () => undefined }
  for (const term of ['玻尿酸', '跑鞋', '蜡烛', '香薰蜡烛', '茶室', '静物', '大促海报', '降噪耳机', '榨汁杯', '暖光', '书房', '居家办公', '餐厅', '咖啡馆', '咖啡厅']) {
    const res = await searchUnifiedCatalog(emptyCtx, { query: term, scopes: ['templates', 'presets'], limit: 15 })
    assert.equal(res.ok, true, `${term} should succeed`)
    assert.ok(res.total_hits > 0, `expected ${term} to match bundled templates or presets, got 0`)
  }

  // Focused cluster checks: 茶室/暖光/书房/居家办公/餐厅/咖啡馆/咖啡厅 must stay tightly scoped
  const teaRoomRes = await searchUnifiedCatalog(emptyCtx, { query: '茶室', scopes: ['templates'], limit: 15 })
  assert.ok(teaRoomRes.buckets.templates.total > 0 && teaRoomRes.buckets.templates.total < 40, `expected focused 茶室 templates, got ${teaRoomRes.buckets.templates.total}`)
  const warmLightRes = await searchUnifiedCatalog(emptyCtx, { query: '暖光', scopes: ['templates'], limit: 15 })
  assert.ok(warmLightRes.buckets.templates.total > 0 && warmLightRes.buckets.templates.total < 40, `expected focused 暖光 templates, got ${warmLightRes.buckets.templates.total}`)
  const studyRes = await searchUnifiedCatalog(emptyCtx, { query: '书房', scopes: ['templates'], limit: 15 })
  assert.ok(studyRes.buckets.templates.total > 0 && studyRes.buckets.templates.total < 20, `expected focused 书房 templates, got ${studyRes.buckets.templates.total}`)
  const homeOfficeRes = await searchUnifiedCatalog(emptyCtx, { query: '居家办公', scopes: ['templates'], limit: 15 })
  assert.ok(homeOfficeRes.buckets.templates.total > 0 && homeOfficeRes.buckets.templates.total < 20, `expected focused 居家办公 templates, got ${homeOfficeRes.buckets.templates.total}`)
  const restaurantRes = await searchUnifiedCatalog(emptyCtx, { query: '餐厅', scopes: ['templates'], limit: 15 })
  assert.ok(restaurantRes.buckets.templates.total > 0 && restaurantRes.buckets.templates.total < 20, `expected focused 餐厅 templates, got ${restaurantRes.buckets.templates.total}`)
  const cafeRes = await searchUnifiedCatalog(emptyCtx, { query: '咖啡馆', scopes: ['templates'], limit: 15 })
  assert.ok(cafeRes.buckets.templates.total > 0 && cafeRes.buckets.templates.total < 15, `expected focused 咖啡馆 templates, got ${cafeRes.buckets.templates.total}`)
  const cafeHallRes = await searchUnifiedCatalog(emptyCtx, { query: '咖啡厅', scopes: ['templates'], limit: 15 })
  assert.ok(cafeHallRes.buckets.templates.total > 0 && cafeHallRes.buckets.templates.total < 15, `expected focused 咖啡厅 templates, got ${cafeHallRes.buckets.templates.total}`)

  const restaurantIds = new Set(restaurantRes.buckets.templates.items.map((it) => it.id))
  for (const cafeItem of cafeRes.buckets.templates.items) {
    assert.equal(restaurantIds.has(cafeItem.id), false, `咖啡馆 must not overlap 餐厅 template ${cafeItem.id}`)
  }

  // Non-vacuous negative boundary guard against real bundled template prompts/descriptions
  const jewelryRe = /\b(?:ring|jewelry|jewellery|necklace|bracelet|earring|bag|sunglasses|glasses|eyewear|accessory|accessories)(?:s|es)?\b|首饰|饰品|项链|耳环|手链|戒指|配饰|包包|手提包|背包|墨镜|太阳镜|眼镜/i
  const wearingWithoutJewelry = ALL_CREATIVE_TEMPLATES.filter((t) => {
    const full = [t.title, t.titleEn, t.descZh, t.descEn, t.promptZh, t.prompt].filter(Boolean).join(' ')
    return /\b(wearing|during|spring)\b/i.test(full) && !jewelryRe.test(full)
  })
  assert.ok(wearingWithoutJewelry.length >= 10, `expected non-vacuous corpus with >= 10 wearing/during/spring non-jewelry templates, got ${wearingWithoutJewelry.length}`)
  const wearingWithoutJewelryIds = new Set(wearingWithoutJewelry.map((t) => t.id))

  const ringRes = await searchUnifiedCatalog(emptyCtx, { query: '戒指', scopes: ['templates'], limit: 15 })
  assert.equal(ringRes.ok, true)
  for (const item of ringRes.buckets.templates.items) {
    assert.equal(wearingWithoutJewelryIds.has(item.id), false, `unexpected non-jewelry ring hit: ${item.id} ${item.titleEn}`)
    const detail = getCreativeTemplateDetail(item.id)
    const full = [detail?.title, detail?.titleEn, detail?.description, detail?.promptZh, detail?.prompt].filter(Boolean).join(' ')
    assert.equal(jewelryRe.test(full), true, `ring hit lacks jewelry/accessory terms: ${item.id}`)
  }

  // queryInspirationCatalogFallback retries once with canonical English peer on zero hits
  const fallbackQueries = []
  const fallbackCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async (params) => {
            fallbackQueries.push(params.q)
            if (params.q === '玻尿酸') return { total: 0, items: [] }
            if (params.q === 'skincare') return { total: 2, items: [{ id: 'c1', title: 'Skincare Serum Viral' }] }
            return { total: 0, items: [] }
          },
        }
      }
      return undefined
    },
  }
  const fbRes = await searchUnifiedCatalog(fallbackCtx, { query: '玻尿酸', scopes: ['inspirations'] }, { timeoutMs: 2000 })
  assert.deepEqual(fallbackQueries, ['玻尿酸', 'skincare'])
  assert.equal(fbRes.buckets.inspirations.items.length, 1)
  assert.equal(fbRes.buckets.inspirations.total, 2)

  // Skip retry when remaining wall-clock budget <= 300ms
  const tightQueries = []
  const tightCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async (params) => {
            tightQueries.push(params.q)
            await new Promise((resolve) => setTimeout(resolve, 60))
            return { total: 0, items: [] }
          },
        }
      }
      return undefined
    },
  }
  const tightRes = await searchUnifiedCatalog(tightCtx, { query: '玻尿酸', scopes: ['inspirations'] }, { timeoutMs: 250 })
  assert.deepEqual(tightQueries, ['玻尿酸'])
  assert.equal(tightRes.buckets.inspirations.total, 0)

  // No retry when primary query already returns items
  const directQueries = []
  const directCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async (params) => {
            directQueries.push(params.q)
            return { total: 1, items: [{ id: 'c2', title: 'Hit on first try' }] }
          },
        }
      }
      return undefined
    },
  }
  await searchUnifiedCatalog(directCtx, { query: '玻尿酸', scopes: ['inspirations'] }, { timeoutMs: 2000 })
  assert.deepEqual(directQueries, ['玻尿酸'])

  // No retry when signal is pre-aborted
  const abortedQueries = []
  const ac = new AbortController()
  ac.abort()
  const abortedCtx = {
    get(name) {
      if (name === 'inspirationCatalog') {
        return {
          listItems: async (params) => {
            abortedQueries.push(params.q)
            return { total: 0, items: [] }
          },
        }
      }
      return undefined
    },
  }
  const abortedOut = await searchUnifiedCatalog(abortedCtx, { query: '玻尿酸', scopes: ['inspirations'] }, { signal: ac.signal, timeoutMs: 2000 })
  assert.deepEqual(abortedQueries, [])
  assert.equal(abortedOut.buckets.inspirations.cloud_status, 'aborted')
})
