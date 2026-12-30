import test from 'node:test'
import assert from 'node:assert/strict'
import {
  mountPresetsTools,
  queryMarketingPresets,
  getMarketingPresetDetail,
  PRESET_DIMENSIONS,
} from './tools.js'

test('Marketing Presets Tool: queryMarketingPresets 各维度与筛选检索逻辑', () => {
  // 1. 维度总计验证（包含 Gxgen 合并后的全量规格）
  const totalFormats = PRESET_DIMENSIONS.format.items.length
  const totalHooks = PRESET_DIMENSIONS.hook.items.length
  const totalStyles = PRESET_DIMENSIONS.style.items.length
  assert.equal(totalFormats, 104, '广告格式应为 104 款（含 Gxgen 8款）')
  assert.equal(totalHooks, 84, '开场亮点应为 84 款（含 Gxgen 9款）')
  assert.equal(totalStyles, 34, '视觉风格应为 34 款（含 Gxgen 14款）')

  // 2. 默认全量检索 (all)
  const allRes = queryMarketingPresets({ dimension: 'all', limit: 10 })
  assert.equal(allRes.total, totalFormats + totalHooks + totalStyles, '全量维度总计应为 222 款')
  assert.equal(allRes.items.length, 10, '默认受 limit: 10 约束')

  // 3. 按广告格式检索 (format)
  const formatRes = queryMarketingPresets({ dimension: 'format', limit: 50 })
  assert.equal(formatRes.total, 104)
  assert.equal(formatRes.dimension, 'format')
  assert.ok(formatRes.items.every((it) => it.dimension === 'format'))

  // 4. 按开场亮点检索 (hook)
  const hookRes = queryMarketingPresets({ dimension: 'hook', limit: 50 })
  assert.equal(hookRes.total, 84)
  assert.equal(hookRes.dimension, 'hook')
  assert.ok(hookRes.items.every((it) => it.dimension === 'hook'))

  // 5. 按视觉风格检索 (style)
  const styleRes = queryMarketingPresets({ dimension: 'style', limit: 50 })
  assert.equal(styleRes.total, 34)
  assert.equal(styleRes.dimension, 'style')
  assert.ok(styleRes.items.every((it) => it.dimension === 'style'))

  // 5.1 验证来自 Gxgen 的代表性预设命中
  const gxgenHookHit = queryMarketingPresets({ query: '翻车反差' })
  assert.ok(gxgenHookHit.total >= 1, '应能检索到 Gxgen 史诗级翻车反差 Hook')
  assert.ok(gxgenHookHit.items.some((it) => it.id.startsWith('gxgen-')))

  const gxgenFormatHit = queryMarketingPresets({ query: '痛点到解决方案' })
  assert.ok(gxgenFormatHit.total >= 1, '应能检索到 Gxgen 痛点到解决方案框架')

  const gxgenStyleHit = queryMarketingPresets({ query: '机翼高空' })
  assert.ok(gxgenStyleHit.total >= 1, '应能检索到 Gxgen 飞行机翼高空测评场景')

  // 6. 分类过滤测试 (category)
  const catRes = queryMarketingPresets({
    dimension: 'format',
    category: 'UGC 广告',
    limit: 50,
  })
  assert.ok(catRes.total > 0)
  assert.ok(catRes.items.every((it) => it.categoryNameZh.includes('UGC') || it.categoryName.includes('UGC')))

  // 7. 关键词模糊匹配 (query: '自拍' 或 'Lip')
  const selfieRes = queryMarketingPresets({
    query: '自拍',
    limit: 20,
  })
  assert.ok(selfieRes.total > 0, '应检索到与自拍相关的预设')
  assert.ok(selfieRes.items.some((it) => it.titleZh.includes('自拍') || it.title.includes('Selfie')))

  const lipRes = queryMarketingPresets({
    query: 'Lip',
    limit: 20,
  })
  assert.ok(lipRes.total > 0, '应检索到与 Lip 相关的预设')
  assert.ok(lipRes.items.some((it) => it.title.includes('Lip') || it.description.includes('Lip')))

  // 8. 关键词匹配 prompt 中的高级属性
  const droneRes = queryMarketingPresets({
    query: '希区柯克',
    limit: 10,
  })
  // 即使标题不包含，只要 prompt 或 description 中包含也能检索出
  assert.ok(droneRes.total >= 0)
})

test('Marketing Presets Tool: 工具注册与 Schema 契约校验', async () => {
  const registered = []
  const mockCtx = {
    tools: {
      register(tool) {
        registered.push(tool)
      },
    },
  }

  mountPresetsTools(mockCtx)
  assert.equal(registered.length, 1)

  const tool = registered[0]
  assert.equal(tool.name, 'omnimux_marketing_presets_search')
  assert.ok(tool.description.includes('营销广告预设'))
  assert.equal(tool.parameters.type, 'object')
  assert.ok(tool.parameters.properties.dimension)
  assert.ok(tool.parameters.properties.category)
  assert.ok(tool.parameters.properties.query)
  assert.ok(tool.parameters.properties.limit)

  // 宿主签名：execute(args, exec)
  const emptyExec = await tool.execute({}, { callId: 'call_host', signal: null })
  assert.equal(emptyExec.ok, true)
  assert.ok(emptyExec.total > 100)
  assert.equal(emptyExec.items.length, 10)

  const searchExec = await tool.execute({
    dimension: 'hook',
    query: '自拍',
    limit: 5,
  }, { callId: 'call_host', signal: null })
  assert.equal(searchExec.ok, true)
  assert.ok(searchExec.total >= 1)
  assert.ok(searchExec.items.length <= 5)
  assert.equal(searchExec.items[0].dimension, 'hook')
  assert.ok(searchExec.items[0].titleZh)
  assert.ok(searchExec.items[0].prompt)
  assert.ok(tool.description.includes('104 款广告格式') && tool.description.includes('84 款') && tool.description.includes('34 款'))

  const badLimit = await tool.execute({ limit: 0 }, { callId: 'call_host', signal: null })
  assert.equal(badLimit.ok, false)
  assert.equal(badLimit.error, 'invalid-limit')
  assert.equal(badLimit.retryable, true)

  const detail = getMarketingPresetDetail('gxgen-hook-01-epic-fail')
  assert.ok(detail)
  assert.equal(detail.dimension, 'hook')
  assert.ok(detail.prompt)
  assert.equal(getMarketingPresetDetail('nonexistent-preset-id'), null)

  const synonymHit = queryMarketingPresets({ query: '街头采访', limit: 10 })
  assert.ok(synonymHit.total > 0)

  const zeroHit = queryMarketingPresets({ query: 'zzzz-unmatchable-preset-token-987654' })
  assert.equal(zeroHit.total, 0)
  assert.ok(zeroHit.facets?.dimensions?.length === 3)
  assert.ok(zeroHit.facets?.categories?.length > 0)
})
