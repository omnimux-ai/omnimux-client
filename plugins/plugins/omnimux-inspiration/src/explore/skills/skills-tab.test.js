import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import snapshot from '@omnimux/client-shared/featured-skills'
import { filterSkillsByCategory, buildSkillPrompt, resolveSkillTitle, resolveSkillSummary, isLocaleEn } from '@omnimux/client-shared/featured-skills-data'
import { guideZh, guideEn } from '../catalog.js'

const guideZhMap = new Map(Object.entries(guideZh))
const guideEnMap = new Map(Object.entries(guideEn))
import { readCatalog, buildSnapshot } from '../../../../../scripts/generate-featured-skills.mjs'

const require = createRequire(import.meta.url)

// ─────────────────────────────────────────────────────────────
// 1. 数据层纯函数
// ─────────────────────────────────────────────────────────────

test('featured-skills-data: filterSkillsByCategory 按分类筛选', () => {
  const list = [
    { id: 's1', category: 'sk-commerce' },
    { id: 's2', category: 'sk-marketing' },
    { id: 's3', category: 'sk-commerce' },
  ]
  assert.equal(filterSkillsByCategory(list, '').length, 3, '空分类代表全部/精选')
  assert.equal(filterSkillsByCategory(list, 'all').length, 3)
  assert.deepEqual(
    filterSkillsByCategory(list, 'sk-commerce').map((s) => s.id),
    ['s1', 's3'],
  )
  assert.deepEqual(filterSkillsByCategory(list, 'sk-marketing').map((s) => s.id), ['s2'])
  assert.deepEqual(filterSkillsByCategory(list, 'unknown'), [])
  assert.deepEqual(filterSkillsByCategory(null, 'sk-commerce'), [])
})

test('featured-skills-data: buildSkillPrompt 生成清晰的技能预填指令', () => {
  const prompt = buildSkillPrompt({
    title: '3D动画短片',
    summary: '用途：生成 3D 动画分镜脚本与画面设定。',
  })
  assert.ok(prompt.includes('使用技能「3D动画短片」'))
  assert.ok(prompt.includes('用途：生成 3D 动画分镜脚本与画面设定。'))
  assert.ok(prompt.includes('请按照该技能的规范和步骤，帮我完成以下任务：'))

  // 英文环境测试
  const tEn = (key) => guideEnMap.get(key) || key
  const promptEn = buildSkillPrompt({
    title: 'Shopee Keyword Analysis',
    titleEn: 'Shopee Keyword Analysis',
    summary: 'Shopee hot-search word ranking, detail, trend and related items using shopee-mcp.',
    summaryEn: 'Shopee hot-search word ranking, detail, trend and related items using shopee-mcp.',
  }, tEn)
  assert.ok(promptEn.includes('Use skill "Shopee Keyword Analysis"'))
  assert.ok(promptEn.includes('Purpose: Shopee hot-search word ranking'))
  assert.ok(promptEn.includes('Please follow the guidelines and steps of this skill'))

  assert.equal(buildSkillPrompt(null), '')
  assert.equal(buildSkillPrompt({}), '请按照该技能的规范和步骤，帮我完成以下任务：')
})

test('featured-skills-data: resolveSkillTitle & resolveSkillSummary 双语自适应与回退', () => {
  const tZh = (key) => guideZhMap.get(key) || key
  const tEn = (key) => guideEnMap.get(key) || key

  const shopeeSkill = {
    id: 'sk-shopee-keyword-analysis',
    skill: 'shopee-keyword-analysis',
    title: 'Shopee Keyword Analysis',
    titleZh: 'Shopee 关键词分析',
    titleEn: 'Shopee Keyword Analysis',
    summary: 'Shopee hot-search word ranking, detail, trend and related items using shopee-mcp.',
    summaryZh: '使用 shopee-mcp 进行 Shopee 热搜词排名、详情、趋势及关联商品分析。',
    summaryEn: 'Shopee hot-search word ranking, detail, trend and related items using shopee-mcp.',
  }

  // 1. 中文环境下优先展示中文名称与描述
  assert.equal(resolveSkillTitle(shopeeSkill, tZh), 'Shopee 关键词分析', '中文环境下必须解析为中文技能名称')
  assert.equal(resolveSkillSummary(shopeeSkill, tZh), '提供 Shopee 热搜词排名、详情、趋势及关联商品分析。')

  // 2. 英文环境下优先展示英文名称与描述
  assert.equal(resolveSkillTitle(shopeeSkill, tEn), 'Shopee Keyword Analysis', '英文环境下必须解析为英文技能名称')
  assert.equal(resolveSkillSummary(shopeeSkill, tEn), 'Analyze Shopee trending search keywords, rankings, and related listings.')

  // 3. 缺省或未传 t 时，默认遵循中文优先
  assert.equal(resolveSkillTitle(shopeeSkill), 'Shopee 关键词分析', '无 t 时默认遵循中文系统语言')

  // 4. 国风与官方视频类技能在英文环境下的 titleEn 表现
  const animationSkill = {
    id: 'sk-omx-3d-animation-short-generator',
    skill: '3d-animation-short-generator',
    title: '3D动画短片',
    titleZh: '3D动画短片',
    titleEn: '3D Animation Short Film',
    summary: '根据故事创意完成角色场景设定...',
    summaryZh: '根据故事创意完成角色场景设定...',
    summaryEn: 'Generate unified 3D animation shorts...',
  }
  assert.equal(resolveSkillTitle(animationSkill, tZh), '3D动画短片')
  assert.equal(resolveSkillTitle(animationSkill, tEn), '3D Animation Short Film', '官方视频技能在英文环境下返回 titleEn')

  // 5. 字典覆盖测试
  const customT = (key) => key === 'skill.name.custom-slug' ? '自定义覆盖标题' : key
  assert.equal(resolveSkillTitle({ skill: 'custom-slug', title: 'Default' }, customT), '自定义覆盖标题')
})

test('featured-skills-data: 快照文件格式与约束', () => {
  assert.equal(snapshot.schema, 'omnimux.session-guide.featured-skills/v1')
  assert.ok(Array.isArray(snapshot.skills))
  assert.ok(Array.isArray(snapshot.categories))
  assert.equal(snapshot.skills.length, 47, '精选技能必须有 47 条（Phase A 垂直精品全量入库 + UGC 逐镜复刻 + 爆款图文裂变 + 短剧带货创作 + App 社媒短视频创作 + Wave 2B 5 项视觉内核 + 剧情影视导演 + AI 口播短视频）')
  assert.equal(snapshot.categories.length, 6, '在册场景分类必须为 6 个有成员的真实场景')
  for (const s of snapshot.skills) {
    assert.ok(s.id && s.title, '技能条目必须包含 id 与 title')
    assert.ok(s.titleZh, `条目 ${s.id} 必须包含 titleZh`)
    assert.ok(s.titleEn, `条目 ${s.id} 必须包含 titleEn`)
    assert.ok(s.summaryZh, `条目 ${s.id} 必须包含 summaryZh`)
    assert.ok(s.summaryEn, `条目 ${s.id} 必须包含 summaryEn`)
  }
})

test('featured-skills-data: 快照与市场目录完全一致（新鲜度门禁）', () => {
  const catalog = readCatalog()
  const expected = buildSnapshot(catalog)
  assert.deepEqual(snapshot, expected, 'featured-skills.json 必须与目录构建结果一致')
})

// ─────────────────────────────────────────────────────────────
// 2. 组件交互与双 Tab 渲染测试
// ─────────────────────────────────────────────────────────────

const FIXTURE_HTML = `
<!doctype html>
<html>
  <body>
    <div id="root" data-phase="hero">
      <div id="seat"></div>
      <div id="composer-band">
        <div data-composer-card="true" style="height: 166px;">
          <input data-composer-input="true" />
        </div>
      </div>
    </div>
  </body>
</html>
`

function withDom(html) {
  const dom = new JSDOM(html, { url: 'http://localhost/' })
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    HTMLElement: globalThis.HTMLElement,
    Event: globalThis.Event,
    MouseEvent: globalThis.MouseEvent,
    sessionStorage: globalThis.sessionStorage,
    act: globalThis.IS_REACT_ACT_ENVIRONMENT,
  }
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Event = dom.window.Event
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.sessionStorage = dom.window.sessionStorage
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return {
    dom,
    restore() {
      globalThis.window = previous.window
      globalThis.document = previous.document
      globalThis.HTMLElement = previous.HTMLElement
      globalThis.Event = previous.Event
      globalThis.MouseEvent = previous.MouseEvent
      globalThis.sessionStorage = previous.sessionStorage
      globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act
      dom.window.close()
    },
  }
}

async function loadComponent(entry) {
  const output = await build({
    entryPoints: [new URL(entry, import.meta.url).pathname],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    external: ['react'],
    loader: { '.json': 'json' },
  })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(require, module, module.exports)
  return module.exports
}

const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const click = (el) => act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })) })

test('TrendingReplicateSection: 头部渲染「创作灵感 / Skill」双 Tab 并支持平滑切换', async () => {
  const { TrendingReplicateSection, DOCK_OPEN_ATTR } = await loadComponent('../trending/TrendingReplicateSection.jsx')
  const env = withDom(FIXTURE_HTML)
  const host = document.querySelector('#root')
  const root = createRoot(host.querySelector('#seat'))
  let appliedPrompt = ''

  try {
    await act(async () => {
      root.render(React.createElement(TrendingReplicateSection, {
        t: (key) => key,
        onApplyPrompt: (p) => { appliedPrompt = p },
      }))
    })
    await flush()

    // 1. 验证双 Tab 渲染
    const tabTrending = host.querySelector('#tab-trending')
    const tabSkills = host.querySelector('#tab-skills')
    assert.ok(tabTrending, '必须渲染创作灵感 Tab')
    assert.ok(tabSkills, '必须渲染 Skill Tab')
    assert.equal(tabTrending.getAttribute('aria-selected'), 'true', '默认选中创作灵感')
    assert.equal(tabSkills.getAttribute('aria-selected'), 'false')

    // 默认展示对标内容
    assert.ok(host.querySelector('#tabpanel-trending'), '默认挂载对标内容区')
    assert.equal(host.querySelector('#tabpanel-skills'), null)

    // 2. 点击切换到 Skill Tab
    await click(tabSkills)
    await flush()

    assert.equal(tabTrending.getAttribute('aria-selected'), 'false')
    assert.equal(tabSkills.getAttribute('aria-selected'), 'true', '点击后 Skill Tab 选中')
    assert.ok(host.querySelector('#tabpanel-skills'), '切换后挂载 Skill 面板')
    assert.equal(host.querySelector('#tabpanel-trending'), null)
    assert.equal(host.querySelector('.omnimux-trending-source-badge'), null, 'Tab 头部不得包含「来自灵感库」或工坊徽章')
    assert.equal(host.querySelector('.omnimux-trending-subtitle'), null, '头部不得包含副标题（图 2 元素彻底移除）')

    // 3. 验证分类胶囊
    const chips = host.querySelectorAll('.omnimux-skills-chip')
    assert.equal(chips.length, 7, '应有 1 个全选「全部」+ 6 个场景分类胶囊')
    assert.equal(chips[0].getAttribute('aria-pressed'), 'true', '默认全部分类按下')

    // 4. 验证技能卡片渲染与图 2 规范对齐
    const cards = host.querySelectorAll('.omnimux-skill-card')
    assert.equal(cards.length, snapshot.skills.length, '全部分类下展示与快照条目数一致的精选卡片（每技能恰好渲染一次）')

    // 验证前 3 张置顶热门精选与前 6 张置顶新品上市
    const expectedTop3Titles = [
      '复刻爆款视频',
      '创作带货视频',
      '拆解视频',
    ]
    const actualTop3Titles = Array.from(cards).slice(0, 3).map((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim())
    assert.deepEqual(actualTop3Titles, expectedTop3Titles, '前 3 张卡片必须为热门精选')

    // 验证卡片内容规范（右上角微光层、点阵覆盖、常驻简介、无署名与 MiniMax 残留）
    const sampleCard = cards[0]
    const auraLayer = sampleCard.querySelector('.omx-skill-card-aura')
    assert.ok(auraLayer, '技能卡片必须渲染柔和氛围微光层')
    assert.ok(String(auraLayer.style.background || '').includes('radial-gradient'), '微光层必须应用极光径向渐变')
    const overlay = sampleCard.querySelector('.omnimux-creatify-dot-overlay')
    assert.ok(overlay, '技能卡片必须渲染点阵覆盖层')
    assert.equal(sampleCard.querySelector('.omnimux-skill-card-attribution'), null, '卡片不得渲染署名行')
    assert.equal(sampleCard.querySelector('.omnimux-skill-card-author'), null, '卡片不得渲染署名文本')
    assert.equal(host.textContent.includes('MiniMax'), false, '技能面板不得出现 MiniMax 字样')

    // 5. 点击分类胶囊筛选
    await click(chips[1]) // 第一个场景分类
    await flush()
    const filteredCards = host.querySelectorAll('.omnimux-skill-card')
    assert.ok(filteredCards.length > 0 && filteredCards.length < snapshot.skills.length, '点击分类胶囊后数量减少')

    // 6. 点击卡片触发指令预填与激活态
    const useBtn = filteredCards[0].querySelector('.omnimux-skill-card-btn')
    assert.ok(useBtn, '技能卡片上必须有调用按钮')
    const ariaOrText = `${useBtn.getAttribute('aria-label') || ''} ${useBtn.textContent || ''}`
    assert.ok(ariaOrText.includes('skills.card.use') || ariaOrText.includes('使用 Skill'), '按钮可访问名称或文案必须对应使用技能/Skill')
    await click(useBtn)
    await flush()

    assert.equal(appliedPrompt, '为我解释下这个技能的最佳使用方式。', '输入框只预填一句说明请求')
    assert.equal(appliedPrompt.includes('/'), false, '输入框不得出现斜杠指令')
    assert.equal(useBtn.getAttribute('aria-pressed'), 'true', '点击后卡片按钮状态为 pressed')
    assert.ok(filteredCards[0].classList.contains('is-active'), '点击后技能卡片具备 is-active 样式')
    assert.equal(host.hasAttribute(DOCK_OPEN_ATTR), true, '选用 Skill 与复刻同源：同样必须先把输入框吸底')

    // 7. 再次点击同一技能卡片归还/取消接管
    await click(useBtn)
    await flush()
    assert.equal(useBtn.getAttribute('aria-pressed'), 'false', '再次点击后取消 pressed')
    assert.equal(filteredCards[0].classList.contains('is-active'), false, '再次点击后移除 is-active')
    assert.equal(host.hasAttribute(DOCK_OPEN_ATTR), false, '再次点击同一 Skill 必须归还输入框')

    await act(async () => root.unmount())
  } finally {
    env.restore()
  }
})

test('TrendingReplicateSection: 技能卡片名称跟随 DSH 语言环境精准适配中英文双语', async () => {
  const { TrendingReplicateSection } = await loadComponent('../trending/TrendingReplicateSection.jsx')
  const env = withDom(FIXTURE_HTML)
  const host = document.querySelector('#root')
  const root = createRoot(host.querySelector('#seat'))
  let appliedPrompt = ''

  try {
    // 1. 中文语言环境（t 使用 guideZh）
    const tZh = (key) => guideZhMap.get(key) || key
    await act(async () => {
      root.render(React.createElement(TrendingReplicateSection, {
        t: tZh,
        onApplyPrompt: (p) => { appliedPrompt = p },
      }))
    })
    await flush()

    // 切换到 Skill Tab
    await click(host.querySelector('#tab-skills'))
    await flush()

    // 在短视频分类验证火柴人视频导演并点击触发指令预填（随后切换到投放与增长验证内容策略与社媒配文）
    const chips = host.querySelectorAll('.omnimux-skills-chip')
    await click(chips[1])
    await flush()

    const videoCardsZh = host.querySelectorAll('.omnimux-skill-card')
    const videoTitlesZh = Array.from(videoCardsZh).map((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim())
    assert.ok(videoTitlesZh.includes('火柴人视频导演'), '中文环境下必须显示 "火柴人视频导演"')

    const stickmanCard = Array.from(videoCardsZh).find((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim() === '火柴人视频导演')
    await click(stickmanCard.querySelector('.omnimux-skill-card-btn'))
    await flush()
    assert.equal(appliedPrompt, '为我解释下这个技能的最佳使用方式。', '中文环境只预填说明请求，技能名不进输入框')

    await click(chips[5])
    await flush()

    const cardsZh = host.querySelectorAll('.omnimux-skill-card')
    const titlesZh = Array.from(cardsZh).map((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim())

    // 验证中文环境下成功适配为中文标题，且旧技能已全部从精选下架
    assert.ok(titlesZh.includes('规划内容策略'), '中文环境下必须显示 "规划内容策略"')
    assert.ok(titlesZh.includes('生成社媒配文'), '中文环境下必须显示 "生成社媒配文"')
    assert.ok(!titlesZh.includes('Shopee 关键词分析'), '旧版 Shopee 关键词分析已下架')
    assert.ok(!titlesZh.includes('亚马逊关键词流量分析'), '旧版 亚马逊关键词流量分析已下架')

    // 2. 英文语言环境（t 使用 guideEn）
    const tEn = (key) => guideEnMap.get(key) || key
    await act(async () => {
      root.render(React.createElement(TrendingReplicateSection, {
        t: tEn,
        onApplyPrompt: (p) => { appliedPrompt = p },
      }))
    })
    await flush()

    // 验证投放与增长运营分类英文标题，并在短视频分类验证 Stickman Video Director
    const cardsEn = host.querySelectorAll('.omnimux-skill-card')
    const titlesEn = Array.from(cardsEn).map((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim())

    assert.ok(titlesEn.includes('Content Strategy'), '英文环境下必须显示 "Content Strategy"')
    assert.ok(titlesEn.includes('Social Caption'), '英文环境下必须显示 "Social Caption"')
    assert.ok(!titlesEn.includes('Shopee Keyword Analysis'), 'Shopee Keyword Analysis 已从精选中下架')
    assert.ok(!titlesEn.includes('Amazon Keyword Traffic Analysis'), 'Amazon Keyword Traffic Analysis 已从精选中下架')

    const chipsEn = host.querySelectorAll('.omnimux-skills-chip')
    await click(chipsEn[1])
    await flush()
    const videoTitlesEn = Array.from(host.querySelectorAll('.omnimux-skill-card')).map((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim())
    assert.ok(videoTitlesEn.includes('Stickman Video Director'), '英文环境下必须显示 "Stickman Video Director"')
    await click(chipsEn[5])
    await flush()

    // 点击另一技能卡片（Content Strategy）并验证指令预填为英文
    const growthCardsEn = host.querySelectorAll('.omnimux-skill-card')
    const unwrapCardEn = Array.from(growthCardsEn).find((c) => c.querySelector('.omnimux-skill-card-title')?.textContent?.trim() === 'Content Strategy')
    await click(unwrapCardEn.querySelector('.omnimux-skill-card-btn'))
    await flush()
    assert.equal(appliedPrompt, 'Please explain the best way to use this skill.', '英文环境只预填英文说明请求')

    await act(async () => root.unmount())
  } finally {
    env.restore()
  }
})
