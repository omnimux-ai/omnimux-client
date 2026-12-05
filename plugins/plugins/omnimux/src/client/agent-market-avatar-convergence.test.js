/**
 * @file plugins/omnimux/src/client/agent-market-avatar-convergence.test.js
 * 比对输入框头像与专家市场合并前的输出。
 */

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { describe, it } from 'node:test'
import {
  resolveAgentPresetAvatar,
  resolvePresetCoverUrl,
} from './agent-preset-enhancer.js'
const avatarDigest = (urls) => createHash('sha256').update(JSON.stringify(urls)).digest('hex')

describe('Agent 输入框与专家市场头像收敛一致性契约', () => {
  const factoryPresets = [
    { name: '全能社媒操盘手', id: 'omni-agent' },
    { name: '全能营销操盘手', id: 'marketing-agent' },
    { name: '全能短剧操盘手', id: 'drama-agent' },
    { name: '代码开发', id: 'standard' },
    { name: '日常工作', id: 'daily-work' },
    { name: '创造模式', id: 'cordis' },
    { name: 'PTC 模式', id: 'ptc' },
    { name: '极简模式', id: 'minimal' },
  ]

  it('内置 Agent 预设在输入框与专家市场生成的头像完全 1:1 逐字相等', () => {
    const urls = factoryPresets.map(({ name, id }) => {
      const byName = resolveAgentPresetAvatar(name, { size: 20 })
      const byId = resolveAgentPresetAvatar(id, { size: 20 })
      assert.ok(byName, `${name} 应能成功解析出头像`)
      assert.ok(byId, `${id} 应能成功解析出头像`)
      assert.equal(byName.src, byId.src, `${name} 与 ${id} 应使用同一头像`)
      return byName.src
    })
    assert.equal(avatarDigest(urls), '8e2e37ee105b9aadfc9c4a859157945dc1fd96e4f5c45e9bc80f145387af3553')
  })

  it('所有预设头像输出均为锐利像素艺术矢量，彻底告别 blobatar 简笔圆脸表情', () => {
    for (const preset of factoryPresets) {
      const { src } = resolveAgentPresetAvatar(preset.id, { size: 20 })
      const svg = decodeURIComponent(src.split(',', 2)[1])
      assert.match(svg, /shape-rendering="crispEdges"/, '必须具备像素艺术抗模糊渲染标记')
      assert.match(svg, /viewBox="0 0 16 16"/, '必须基于 16x16 精致对称像素网格')
      assert.doesNotMatch(svg, /blobatar/, '严禁出现任何旧版 blobatar 痕迹')
    }
  })

  it('市场垂直专家在输入框与专家市场全部统一收敛至确定性像素艺术头像', () => {
    const marketHiredExperts = [
      { name: '选品专家', nameEn: 'Market Analyst', legacyName: '市场选品与竞品调研专家', id: 'ecom-market-research' },
      { name: '定价专家', nameEn: 'Pricing Strategist', legacyName: '产品定位与定价策略专家', id: 'ecom-product-strategy' },
      { name: '品牌管家', nameEn: 'Brand Curator', legacyName: '品牌与商品建档专家', id: 'ecom-brand-curator' },
      { name: '文案专家', nameEn: 'Listing Copywriter', legacyName: '跨境 Listing 与合规文案专家', id: 'ecom-listing-copy' },
      { name: '视觉专家', nameEn: 'Visual Designer', legacyName: '电商主图与商详视觉专家', id: 'ecom-visual-studio' },
      { name: '视频导演', nameEn: 'Video Director', legacyName: '带货短视频与爆款复刻导演', id: 'ecom-video-director' },
      { name: '本土专家', nameEn: 'Global Localizer', legacyName: '跨国本土化与多语广告专家', id: 'ecom-global-localizer' },
      { name: '广告专家', nameEn: 'Ads Optimizer', legacyName: '跨境广告诊断与买量优化专家', id: 'ecom-ads-optimizer' },
      { name: '评论运营', nameEn: 'Review Analyst', legacyName: '评论 VOC 与售后话术专家', id: 'ecom-review-voc' },
      { name: '达人运营', nameEn: 'Creator Manager', legacyName: '达人建联与社媒增长专家', id: 'ecom-creator-growth' },
    ]

    const urls = marketHiredExperts.map((exp) => {
      const { src: expectedDataUrl } = resolveAgentPresetAvatar(exp.id, { size: 20 })
      for (const alias of [exp.name, exp.nameEn, exp.legacyName]) {
        const resolved = resolveAgentPresetAvatar(alias, { size: 20 })
        assert.ok(resolved, `市场专家「${alias}」应能被输入框识别`)
        assert.equal(resolved.id, exp.id)
        assert.equal(resolved.src, expectedDataUrl, `输入框中「${alias}」必须展示确定性像素头像`)
        assert.doesNotMatch(resolved.src, /\.png$/, '严禁回退或读取写实人物封面图片')
      }
      return expectedDataUrl
    })
    // The Market browser suite checks this same pre-consolidation digest via resolveExpertAvatar.
    assert.equal(avatarDigest(urls), 'baebe9d6e7649c47ca9c6110a021d8af1c7aeeedc52bc50b65017a3c3c71bff0')
  })

  it('当官方封面路径需要解析时，能按插件规范解析出代理地址或透传合法地址', () => {
    assert.equal(resolvePresetCoverUrl('data:image/png;base64,123'), 'data:image/png;base64,123')
    assert.equal(resolvePresetCoverUrl('https://example.com/a.png'), 'https://example.com/a.png')
    assert.equal(
      resolvePresetCoverUrl('catalog/covers/test.png'),
      '/api/plugin/omnimux-market/icon?url=catalog%2Fcovers%2Ftest.png'
    )
  })
})
