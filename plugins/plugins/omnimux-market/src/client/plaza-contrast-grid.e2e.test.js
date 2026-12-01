import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const marketRoot = join(here, '../..')
const cssSource = readFileSync(join(here, 'css.js'), 'utf8')
const MARKET_CSS = /const CSS = `([\s\S]*)`\s*;/.exec(cssSource)?.[1] || ''
const plazaGridSource = readFileSync(join(here, 'plaza/PlazaCardGrid.jsx'), 'utf8')
const catalog = JSON.parse(readFileSync(join(marketRoot, 'catalog/index.json'), 'utf8'))
const stickmanItem = catalog.items.find((item) => item.id === 'sk-omx-stickman-video-director')

assert.ok(MARKET_CSS.length > 0, '必须提取到 omnimux-market CSS')
assert.ok(stickmanItem, 'catalog/index.json 必须包含 sk-omx-stickman-video-director')

const THEME_AND_BASE_CSS = `
html, body {
  margin: 0;
  padding: 0;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif;
}
:root {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #f5f6f8;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-card-fill: #fafafa;
  --dsw-alias-card-fill-hover: #f3f4f6;
  --dsw-alias-label-primary: #111318;
  --dsw-alias-label-secondary: #61666b;
  --dsw-alias-label-tertiary: #81858c;
  --dsw-alias-border-l2: rgba(17, 19, 24, 0.12);
  --dsw-alias-border-l3: rgba(17, 19, 24, 0.18);
  --dsw-alias-border-l4: rgba(17, 19, 24, 0.24);
  --dsw-static-neutral-1000: #000000;
  --dsw-static-amber-500: #f59e0b;
  --dsw-static-amber-600: #d97706;
  --dsw-static-deepseek-500: #4d6bfe;
  --dsw-static-deepseek-400: #60a5fa;
}
body[data-ds-dark-theme] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-bg-layer-1: #1b1b1d;
  --dsw-alias-bg-layer-2: #222225;
  --dsw-alias-card-fill: #212124;
  --dsw-alias-card-fill-hover: #28282c;
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.18);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.24);
}
`

function buildCardHtml(title, desc, category) {
  return `
    <div class="omnimux-creatify-card omx-skill-card featured-card" role="button" tabindex="0">
      <div class="omx-skill-card-header">
        <h3 class="omx-skill-card-title"><span>${title}</span></h3>
      </div>
      <p class="omx-skill-card-desc">${desc}</p>
      <div class="omx-skill-card-footer">
        <span class="omx-skill-card-category">${category}</span>
        <button type="button" class="omnimux-creatify-quick-try-btn">去试试</button>
      </div>
    </div>`
}

const PROBE_HTML = `
<div class="sh-plaza-body" style="width: 1388px; box-sizing: border-box;">
  <div class="sh-mkt">
    <div class="nav-bar">
      <div class="nav-tabs"><button class="nav-tab active">Skill</button></div>
      <div class="search-box">
        <svg class="search-icon" viewBox="0 0 16 16"><circle cx="7" cy="7" r="5"/></svg>
        <input id="probe-search-input" type="search" placeholder="搜索全部 Skill" />
      </div>
    </div>
    <div class="category-bar">
      <span class="category-label">场景分类</span>
      <button class="cat-btn active">全部</button>
    </div>
    <section class="featured-section" aria-label="新品上市">
      <div class="featured-title-bar" style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
        <h2 class="featured-title omx-plaza-section-title">新品上市</h2>
      </div>
      <div class="featured-grid cards-grid" id="probe-featured-grid">
        ${buildCardHtml(stickmanItem.title, stickmanItem.summary, '视频创作')}
        ${buildCardHtml('制作商品轮播图', '按商品图规划逐页文案与生图提示词', '商品视觉')}
        ${buildCardHtml('生成电商套图', '保留商品外观，一键生成主图与场景图', '商品视觉')}
        ${buildCardHtml('生成动态海报', '基于产品实拍图，制作微动态海报', '商品视觉')}
        ${buildCardHtml('分析类目市场', '解析类目导出表，测算容量与价格带', '市场洞察')}
      </div>
    </section>
    <section class="regular-section" data-omx-section="explore-more">
      <div class="regular-header">
        <div class="regular-title-row">
          <span class="omx-plaza-section-title" id="probe-explore-title">探索更多</span>
          <span class="regular-title-count" id="probe-explore-count">26</span>
        </div>
      </div>
      <div class="cards-grid" id="probe-regular-grid">
        ${buildCardHtml('分镜设定图', '根据参考图与剧本生成三视图与分镜', '视频创作')}
        ${buildCardHtml('运镜提示词', '将画面创意转为推拉摇移运镜提示词', '视频创作')}
        ${buildCardHtml('规划内容策略', '规划跨平台内容方向与选题排期', '营销增长')}
        ${buildCardHtml('生成广告文案', '为主流广告渠道生成多版本文案', '营销增长')}
        ${buildCardHtml('视频多语改编', '保留商品画面并适配多国语言版本', '营销增长')}
      </div>
    </section>
  </div>
</div>`

test('PlazaCardGrid 移除误导的查看全部按钮 (.see-all-btn)', () => {
  assert.doesNotMatch(plazaGridSource, /see-all-btn/, 'PlazaCardGrid 不得再渲染误导性的查看全部按钮')
  assert.doesNotMatch(plazaGridSource, /viewAllText/, 'PlazaCardGrid 不得保留无用 viewAllText')
})

test('Chromium E2E：亮/暗双主题 WCAG 对比度 >= 4.5:1、标题字阶有序、1440/1280 五列无截断且 <1060px 置顶单行横滚零孤卡', () => {
  const metrics = runStyleDomProbe({
    name: 'market-plaza-contrast-grid-e2e',
    viewportHeight: 900,
    styles: `${THEME_AND_BASE_CSS}\n${MARKET_CSS}`,
    html: PROBE_HTML,
    measure: () => {
      function parseRgb(str) {
        const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(String(str || ''))
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
      }
      function lum(rgb) {
        return rgb.reduce((acc, ch, idx) => {
          const s = ch / 255
          const lin = s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
          return acc + lin * [0.2126, 0.7152, 0.0722][idx]
        }, 0)
      }
      function contrast(fgStr, bgHex) {
        const fg = parseRgb(fgStr)
        if (!fg) return 0
        const bg = [
          parseInt(bgHex.slice(1, 3), 16),
          parseInt(bgHex.slice(3, 5), 16),
          parseInt(bgHex.slice(5, 7), 16),
        ]
        const l1 = lum(fg)
        const l2 = lum(bg)
        return Math.round(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)) * 100) / 100
      }
      function measureGrid(gridEl) {
        const cards = Array.from(gridEl.querySelectorAll('.omx-skill-card'))
        const tops = cards.map((c) => Math.round(c.getBoundingClientRect().top))
        const rowMap = new Map()
        for (const t of tops) rowMap.set(t, (rowMap.get(t) || 0) + 1)
        const heights = cards.map((c) => Math.round(c.getBoundingClientRect().height))
        const stickmanDesc = cards[0].querySelector('.omx-skill-card-desc')
        const descTruncated = stickmanDesc ? stickmanDesc.scrollHeight > stickmanDesc.clientHeight + 1 : false
        return {
          rowCounts: Array.from(rowMap.values()),
          uniqueRows: rowMap.size,
          maxCardHeight: Math.max(...heights),
          minCardHeight: Math.min(...heights),
          descTruncated,
          scrollWidth: gridEl.scrollWidth,
          clientWidth: gridEl.clientWidth,
          gridAutoFlow: getComputedStyle(gridEl).gridAutoFlow,
        }
      }
      function measureContrast(bgBase, bgInput, bgCard) {
        const input = document.getElementById('probe-search-input')
        const phColor = getComputedStyle(input, '::placeholder').color
        const catLabel = getComputedStyle(document.querySelector('.category-label')).color
        const featuredTitleColor = getComputedStyle(document.querySelector('.featured-title.omx-plaza-section-title')).color
        const exploreTitleColor = getComputedStyle(document.getElementById('probe-explore-title')).color
        const cardCat = getComputedStyle(document.querySelector('.omx-skill-card-category')).color
        return {
          placeholderContrast: contrast(phColor, bgInput),
          categoryLabelContrast: contrast(catLabel, bgBase),
          featuredTitleColor,
          exploreTitleColor,
          featuredTitleContrast: contrast(featuredTitleColor, bgBase),
          sectionTitleContrast: contrast(exploreTitleColor, bgBase),
          cardCategoryContrast: contrast(cardCat, bgCard),
        }
      }

      const bodyWrap = document.querySelector('.sh-plaza-body')
      const featuredGrid = document.getElementById('probe-featured-grid')
      const regularGrid = document.getElementById('probe-regular-grid')

      const featuredTitleEl = document.querySelector('.featured-title.omx-plaza-section-title')
      const exploreTitleEl = document.getElementById('probe-explore-title')
      const featuredTitleStyle = getComputedStyle(featuredTitleEl)
      const exploreTitleStyle = getComputedStyle(exploreTitleEl)
      const featuredTitleSizePx = parseFloat(featuredTitleStyle.fontSize)
      const featuredTitleMarginBottomPx = parseFloat(featuredTitleStyle.marginBottom)
      const titleSizePx = parseFloat(exploreTitleStyle.fontSize)
      const exploreTitleMarginBottomPx = parseFloat(exploreTitleStyle.marginBottom)
      const countSizePx = parseFloat(getComputedStyle(document.getElementById('probe-explore-count')).fontSize)

      // 1. 亮色主题对比度
      document.body.removeAttribute('data-ds-dark-theme')
      const lightContrast = measureContrast('#ffffff', '#f5f6f8', '#fafafa')

      // 2. 暗色主题对比度
      document.body.setAttribute('data-ds-dark-theme', '')
      const darkContrast = measureContrast('#151517', '#1b1b1d', '#212124')

      // 3. 1440px 桌面全屏等效容器宽度（1388px = 1440 - 52）
      bodyWrap.style.width = '1388px'
      featuredGrid.getBoundingClientRect()
      const at1440 = measureGrid(featuredGrid)

      // 4. 1280px 桌面全屏等效容器宽度（1228px = 1280 - 52）
      bodyWrap.style.width = '1228px'
      featuredGrid.getBoundingClientRect()
      const at1280 = measureGrid(featuredGrid)

      // 5. 窄分屏容器宽度（960px < 1060px）
      bodyWrap.style.width = '960px'
      featuredGrid.getBoundingClientRect()
      const at960Featured = measureGrid(featuredGrid)
      const at960Regular = measureGrid(regularGrid)
      const bodyOverflowAt960 = bodyWrap.scrollWidth > bodyWrap.clientWidth + 1

      return {
        featuredTitleSizePx,
        featuredTitleMarginBottomPx,
        titleSizePx,
        exploreTitleMarginBottomPx,
        countSizePx,
        lightContrast,
        darkContrast,
        at1440,
        at1280,
        at960Featured,
        at960Regular,
        bodyOverflowAt960,
      }
    },
  })

  assert.equal(metrics.featuredTitleSizePx, 13, '置顶区标题字号须覆写 .featured-title 收敛为 13px')
  assert.equal(metrics.featuredTitleMarginBottomPx, 0, '置顶区标题不得叠带 .featured-title 的 14px 底边距')
  assert.ok(metrics.titleSizePx === 13 && metrics.titleSizePx >= metrics.countSizePx, '探索区标题字号须为 13px 且不小于计数')
  assert.equal(metrics.exploreTitleMarginBottomPx, 0)

  for (const [themeName, bag, expectedSec] of [
    ['亮色', metrics.lightContrast, 'rgb(97, 102, 107)'],
    ['暗色', metrics.darkContrast, 'rgb(207, 211, 214)'],
  ]) {
    assert.ok(bag.placeholderContrast >= 4.5, `${themeName} 搜索 placeholder 对比度不足 4.5:1 (实测 ${bag.placeholderContrast})`)
    assert.ok(bag.categoryLabelContrast >= 4.5, `${themeName} 场景分类标签对比度不足 4.5:1 (实测 ${bag.categoryLabelContrast})`)
    assert.equal(bag.featuredTitleColor, expectedSec, `${themeName} 置顶区标题必须继承 --dsw-alias-label-secondary`)
    assert.equal(bag.exploreTitleColor, expectedSec, `${themeName} 探索区标题必须继承 --dsw-alias-label-secondary`)
    assert.ok(bag.featuredTitleContrast >= 4.5, `${themeName} 置顶区标题对比度不足 4.5:1 (实测 ${bag.featuredTitleContrast})`)
    assert.ok(bag.sectionTitleContrast >= 4.5, `${themeName} 探索区标题对比度不足 4.5:1 (实测 ${bag.sectionTitleContrast})`)
    assert.ok(bag.cardCategoryContrast >= 4.5, `${themeName} 卡片分类标签对比度不足 4.5:1 (实测 ${bag.cardCategoryContrast})`)
  }

  for (const [label, grid] of [['1440px (1388px 容器)', metrics.at1440], ['1280px (1228px 容器)', metrics.at1280]]) {
    assert.equal(grid.uniqueRows, 1, `${label} 下 5 张置顶卡必须排成严格单行，禁止 4+1 孤卡`)
    assert.deepEqual(grid.rowCounts, [5], `${label} 下置顶首行应满 5 列`)
    assert.equal(grid.descTruncated, false, `${label} 下火柴人视频导演简介不得出现 2 行省略号截断`)
    assert.ok(grid.maxCardHeight < 160, `${label} 下卡片应保持紧凑高度 (< 160px, 实测 ${grid.maxCardHeight}px)`)
  }

  assert.equal(metrics.at960Featured.uniqueRows, 1, '< 1060px 下置顶 5 卡应保持单行横向滚动，不得折行产生孤卡')
  assert.equal(metrics.at960Featured.gridAutoFlow, 'column')
  assert.ok(metrics.at960Featured.scrollWidth > metrics.at960Featured.clientWidth, '< 1060px 下置顶轨道应可横向滚动')
  assert.deepEqual(metrics.at960Regular.rowCounts, [3, 2], '< 1060px 下常规探索区应按 3 列排布')
  assert.equal(metrics.bodyOverflowAt960, false, '< 1060px 下页面容器不得发生整体横向溢出')
})
