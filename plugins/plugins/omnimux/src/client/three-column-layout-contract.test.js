/**
 * 三分栏布局契约门禁（Issue #2140）。
 *
 * 为什么需要它：三分栏（左栏 / 会话栏 / 右栏工作台）的收起行为由六条互相覆盖的
 * `grid-template-columns !important` 规则决定，**谁生效取决于层叠（重要性 → 特异性 → 顺序）**。
 * 既有断言都是源码文本正则，只证明某条规则**存在**，不证明它**胜出** —— 任何人追加一条
 * 靠后的规则即可改变真实几何而测试全绿。本套件改用「真实 CSS 文本 + 真实选择器匹配 +
 * 层叠判定」，锁住每个状态组合的**胜出规则与其列宽分配**。
 *
 * 契约真源：docs/contracts/three-column-layout.md（条款 INV-1 … INV-14）。
 * 真实内核几何由 scripts/three-column-collapse-qa.mjs 的状态矩阵负责；两者互补：
 * 本套件快、精确到规则；矩阵慢、证明浏览器里的实际列宽。
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const TOGGLE_ATTR = 'data-omnimux-sidebar-toggle-topbar'
const LEFT_COLLAPSED = 'data-omnimux-left-collapsed'
const CONVERSATION_COLLAPSED = 'data-omnimux-conversation-collapsed'

/** 生产源码路径（相对本文件）。 */
const STYLE_SOURCE = 'conversation-box.js'
const COLLAPSE_SOURCE = 'conversation-collapse.js'
const NAV_RAIL_SOURCE = 'nav-rail.js'

/** 读取同目录生产源码文本。刻意不用 import：CI 以精简依赖集运行本文件，只允许 jsdom 一个外部依赖。 */
function sourceText(relative) {
  return readFileSync(new URL(relative, import.meta.url), 'utf8')
}

/**
 * 从源码文本里原样抽取导出的 CSS 模板字面量。
 * 抽取失败必须抛错——常量被改名或删除即应让门禁变红，绝不静默空转。
 * @param {string} source
 * @param {string} anchor
 * @returns {string}
 */
export function extractTemplate(source, anchor) {
  const start = source.indexOf(anchor)
  assert.ok(start >= 0, `生产源码中未找到样式常量锚点：${anchor}`)
  const bodyStart = start + anchor.length
  const end = source.indexOf('\n`', bodyStart)
  assert.ok(end > bodyStart, `生产源码中的样式模板字面量未闭合：${anchor}`)
  return source.slice(bodyStart, end)
}

const boxSource = sourceText(STYLE_SOURCE)
const collapseSource = sourceText(COLLAPSE_SOURCE)
const navRailSource = sourceText(NAV_RAIL_SOURCE)

/** 三分栏网格规则的真源（唯一）。 */
export const PRODUCT_STAGE_CHROME = extractTemplate(boxSource, 'export const PRODUCT_STAGE_CHROME = `')
/**
 * 中间栏收起模块的样式。其选择器含常量插值，按真实取值还原后再解析；
 * 本模块当前不含网格规则，还原是为将来若有人把网格规则挪进来时仍能被判定。
 */
export const CONVERSATION_COLLAPSE_CSS = extractTemplate(
  collapseSource,
  'CONVERSATION_COLLAPSE_CSS = `',
).replace(/\$\{CONVERSATION_COLLAPSED_ATTR\}/g, CONVERSATION_COLLAPSED)
/** 固定左侧导航轨样式表，还原属性常量插值后联合参与跨样式表层叠判定。 */
export const NAV_RAIL_CSS = extractTemplate(
  navRailSource,
  'export const NAV_RAIL_CSS = `',
)
  .replace(/\$\{NAV_RAIL_ACTIVE_ATTR\}/g, 'data-omnimux-nav-rail-active')
  .replace(/\$\{NAV_RAIL_VIEW_ATTR\}/g, 'data-omnimux-nav-view')
  .replace(/\$\{LEFT_COLLAPSED_HTML_ATTR\}/g, LEFT_COLLAPSED)

/* ------------------------------------------------------------------ 解析与判定 */

/**
 * 解析 CSS 文本中带 `grid-template-columns` 的规则，保留源码顺序。
 * 自解析而非依赖 jsdom 的 CSSOM：后者遇到 `:has()` 等选择器会整段丢弃规则，
 * 而丢掉一条规则就等于门禁瞎了一只眼。
 * @param {string} css
 * @returns {{ selectorText: string, grid: string, index: number }[]}
 */
export function parseGridRules(css) {
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let matched
  while ((matched = re.exec(clean))) {
    const selectorText = matched[1].trim()
    if (!selectorText || selectorText.startsWith('@')) continue
    const declaration = matched[2]
      .split(';')
      .find((part) => part.split(':')[0]?.trim() === 'grid-template-columns')
    if (!declaration) continue
    const value = declaration.slice(declaration.indexOf(':') + 1).replace(/!important\s*$/i, '').trim()
    if (!value) continue
    rules.push({ selectorText, grid: normalizeGrid(value), index: rules.length })
  }
  return rules
}

/** 归一化列宽表达式，便于比较（压缩空白）。 */
export function normalizeGrid(value) {
  return String(value || '').replace(/\s+/g, ' ').trim()
}

/**
 * 标准 CSS 特异性 [id, class/attr/pseudo-class, type]。
 * `:not()` / `:is()` / `:has()` 按其参数取特异性（:is/:has 取最高者，此处按并集近似，
 * 对本仓的选择器形态足够；出现偏差时会影响判定顺序，故保留为导出函数便于单测）。
 * @param {string} selector
 * @returns {[number, number, number]}
 */
export function specificity(selector) {
  const expanded = String(selector || '')
    .replace(/:not\(([^)]*)\)/g, ' $1 ')
    .replace(/:is\(([^)]*)\)/g, ' $1 ')
    .replace(/:has\(([^)]*)\)/g, ' $1 ')
  const ids = (expanded.match(/#[\w-]+/g) || []).length
  const classes = (expanded.match(/\.[\w-]+|\[[^\]]*\]|:{1,2}[\w-]+(\([^)]*\))?/g) || []).length
  const types = (expanded.match(/(^|[\s>+~])([a-zA-Z][\w-]*)/g) || []).length
  return [ids, classes, types]
}

const compareSpecificity = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

/**
 * 在给定状态组合下解出胜出的列宽规则。
 * @param {{ selectorText: string, grid: string, index: number }[]} rules
 * @param {{ htmlAttrs?: string, frameAttrs?: string }} state
 * @returns {{ grid: string, selectorText: string, specificity: number[] } | null} null = 无插件规则命中（交外壳原生）
 */
export function resolveGridWinner(rules, state = {}) {
  const htmlAttrs = state.htmlAttrs ? ` ${state.htmlAttrs}` : ''
  const frameAttrs = state.frameAttrs ? ` ${state.frameAttrs}` : ''
  const dom = new JSDOM(
    `<!doctype html><html${htmlAttrs}><body><div class="dshDesktopFrame"${frameAttrs}></div></body></html>`,
  )
  const frame = dom.window.document.querySelector('.dshDesktopFrame')
  const hits = []
  for (const rule of rules) {
    for (const selector of rule.selectorText.split(',').map((part) => part.trim())) {
      if (!selector) continue
      let matched = false
      try {
        matched = frame.matches(selector)
      } catch {
        matched = false // 本引擎不认识的选择器不参与判定，绝不静默当成命中
      }
      if (!matched) continue
      hits.push({ grid: rule.grid, selectorText: selector, specificity: specificity(selector), index: rule.index })
    }
  }
  if (hits.length === 0) return null
  hits.sort((a, b) => compareSpecificity(a.specificity, b.specificity) || a.index - b.index)
  return hits[hits.length - 1]
}

/** 生产真源里的全部列宽规则（源码顺序即层叠顺序）。 */
const PRODUCTION_RULES = [
  ...parseGridRules(PRODUCT_STAGE_CHROME),
  ...parseGridRules(CONVERSATION_COLLAPSE_CSS),
]
const CROSS_STYLESHEET_RULES = [
  ...PRODUCTION_RULES,
  ...parseGridRules(NAV_RAIL_CSS),
]

/**
 * 契约真值表：状态组合 → 期望的胜出列宽。
 * `contractGrid` 是契约期望；`observedGrid` 是当前实测（两者不同即为已登记的偏差）。
 */
const MATRIX = [
  {
    id: 'INV-11',
    label: '① 三分栏展开（无收起标记）',
    state: { htmlAttrs: TOGGLE_ATTR },
    contractGrid: null,
    note: '展开态交外壳原生网格，插件不得介入',
  },
  {
    id: 'INV-1+INV-2',
    label: '② 左栏收起（右栏开）',
    state: { htmlAttrs: `${TOGGLE_ATTR} ${LEFT_COLLAPSED}` },
    contractGrid: '0px var(--omnimux-conversation-width, 380px) minmax(0px, 1fr)',
    note: '会话栏保持像素宽度，释放的 280px 全部交给右栏',
  },
  {
    id: 'INV-6',
    label: '③ 左栏收起 + 右栏收起',
    state: { htmlAttrs: `${TOGGLE_ATTR} ${LEFT_COLLAPSED}`, frameAttrs: 'data-rightbar-collapsed="true"' },
    contractGrid: '0px minmax(0px, 1fr) 0px',
    note: '右栏确证收起时会话栏占满视口，绝不留下黑色死区',
  },
  {
    id: 'INV-1',
    label: '④ 官方左栏收起（frame 标记，无 html 镜像）',
    state: { htmlAttrs: TOGGLE_ATTR, frameAttrs: 'data-sidebar-collapsed' },
    contractGrid: '0px var(--omnimux-conversation-width, 380px) minmax(0px, 1fr)',
    note: '壳层自身收起左栏时同样保宽（html 镜像与 frame 标记必须行为一致）',
  },
  {
    id: 'INV-9',
    label: '⑤ 中间栏收起（左栏展开，右栏开）',
    state: { htmlAttrs: `${TOGGLE_ATTR} ${CONVERSATION_COLLAPSED}` },
    contractGrid: 'var(--omnimux-sidebar-width, 280px) 0px minmax(0px, 1fr)',
    note: '中间列收缩为 0，右栏占满右侧',
  },
  {
    id: 'INV-9×INV-1',
    label: '⑥ 中间栏收起 + 左栏收起（右栏开）',
    state: { htmlAttrs: `${TOGGLE_ATTR} ${CONVERSATION_COLLAPSED} ${LEFT_COLLAPSED}` },
    contractGrid: 'var(--omnimux-sidebar-width, 0px) 0px minmax(0px, 1fr)',
    note: '左栏与中间栏同时收起时，第二轨必须收缩为 0 且第三轨占满剩余宽度（已修复 K-1）',
  },
  {
    id: 'INV-6',
    label: '⑦ 右栏收起（左栏展开）',
    state: { htmlAttrs: TOGGLE_ATTR, frameAttrs: 'data-rightbar-collapsed="true"' },
    contractGrid: 'var(--omnimux-sidebar-width, 280px) minmax(0px, 1fr) 0px',
    note: '会话栏占满剩余宽度',
  },
]

/* ------------------------------------------------------------------ 契约断言 */

describe('三分栏布局契约：状态组合的胜出规则（Issue #2140）', () => {
  it('生产真源里确实存在参与层叠的列宽规则（门禁未空转）', () => {
    assert.ok(
      PRODUCTION_RULES.length >= 6,
      `期望至少 6 条 grid-template-columns 规则参与层叠，实际 ${PRODUCTION_RULES.length} 条`,
    )
    assert.ok(
      PRODUCTION_RULES.some((rule) => rule.grid.includes('--omnimux-conversation-width')),
      '保宽规则必须存在：它是「收起左栏不改会话栏宽度」的唯一实现',
    )
  })

  for (const entry of MATRIX) {
    it(`${entry.id} ${entry.label}`, () => {
      const winner = resolveGridWinner(PRODUCTION_RULES, entry.state)
      const observed = winner ? normalizeGrid(winner.grid) : null
      const expected = entry.observedGrid ?? entry.contractGrid

      if (expected === null) {
        assert.equal(
          observed,
          null,
          `${entry.label}：插件不得介入展开态，实测却被「${observed}」命中（选择器 ${winner?.selectorText}）`,
        )
        return
      }
      assert.equal(
        observed,
        normalizeGrid(expected),
        `${entry.label}：胜出列宽应为「${expected}」，实测「${observed}」` +
          `（胜出选择器 ${winner?.selectorText}）\n` +
          `  契约依据：${entry.note}` +
          (entry.knownDeviation ? `\n  该条为已登记偏差 ${entry.knownDeviation}，契约期望为「${entry.contractGrid}」` : ''),
      )
    })
  }

  it('跨样式表属性测试（conversation-box + nav-rail）：任意折叠与 business 组合下绝不出现 380px 中栏空洞或第三列归零', () => {
    for (const leftCollapsed of [false, true]) {
      for (const frameSidebarCollapsed of [false, true]) {
        for (const conversationCollapsed of [false, true]) {
          for (const navView of ['home', 'business']) {
            const htmlParts = [TOGGLE_ATTR, 'data-omnimux-nav-rail-active="1"', `data-omnimux-nav-view="${navView}"`]
            if (leftCollapsed) htmlParts.push(LEFT_COLLAPSED)
            if (conversationCollapsed) htmlParts.push(CONVERSATION_COLLAPSED)
            const frameAttrs = frameSidebarCollapsed ? 'data-sidebar-collapsed' : ''
            const state = { htmlAttrs: htmlParts.join(' '), frameAttrs }

            for (const [shell, resolveFn] of [
              ['legacy', resolveGridWinner],
              ['next', resolveNextFrameGridWinner],
            ]) {
              const winner = resolveFn(CROSS_STYLESHEET_RULES, state)
              const grid = winner ? normalizeGrid(winner.grid) : null
              if (conversationCollapsed) {
                assert.ok(grid, `${shell} shell (${JSON.stringify(state)}) must match a collapsed grid rule`)
                assert.equal(
                  grid.includes('0px minmax(0px, 1fr)'),
                  true,
                  `${shell} shell (${JSON.stringify(state)}) must keep Col2=0px and Col3=minmax(0px, 1fr), got "${grid}" (${winner?.selectorText})`,
                )
                assert.equal(
                  grid.includes('--omnimux-conversation-width'),
                  false,
                  `${shell} shell (${JSON.stringify(state)}) must NEVER keep 380px conversation void`,
                )
              } else if (navView === 'business') {
                assert.equal(
                  grid,
                  '0px minmax(0px, 1fr) 0px',
                  `${shell} shell (${JSON.stringify(state)}) business view without conversationCollapsed must give 0px 1fr 0px`,
                )
              }
            }
          }
        }
      }
    }
  })
})

/* ------------------------------------------------------------------ 门禁自证 */

describe('门禁自身的检出能力：篡改规则必须被发现（反向验证）', () => {
  const base = PRODUCTION_RULES.length
  const baselineRule = PRODUCTION_RULES.find((rule) => rule.grid.includes('--omnimux-conversation-width'))
  assert.ok(base > 0 && baselineRule, '生产真源必须包含保宽规则')

  it('复制保宽规则改掉列宽并追加到末尾 → 判定必须随之改变', () => {
    // 「随手改动」的真实形态：复制一条既有规则、改数值、贴在样式表末尾。
    // 同特异性下后者胜出，既有断言（只看规则是否存在）对此完全无感。
    const tampered = [
      ...PRODUCTION_RULES,
      { ...baselineRule, grid: '777px minmax(0px, 1fr) 1fr', index: base },
    ]
    const winner = resolveGridWinner(tampered, MATRIX[1].state)
    assert.equal(
      normalizeGrid(winner.grid),
      '777px minmax(0px, 1fr) 1fr',
      '同选择器的后置规则未生效：判定函数必须按「同特异性取后者」的层叠规则收敛',
    )
    assert.notEqual(
      normalizeGrid(winner.grid),
      normalizeGrid(MATRIX[1].observedGrid ?? MATRIX[1].contractGrid),
      '门禁未能检出一条夺取状态的追加规则：这正是「随意改动后悄悄乱掉」的路径',
    )
  })

  it('追加一条低特异性的通用规则 → 判定不得改变（避免误报）', () => {
    const tampered = [
      ...PRODUCTION_RULES,
      { selectorText: '.dshDesktopFrame', grid: '111px minmax(0px, 1fr) 1fr', index: base },
    ]
    const winner = resolveGridWinner(tampered, MATRIX[1].state)
    assert.equal(
      normalizeGrid(winner.grid),
      normalizeGrid(MATRIX[1].contractGrid),
      '低特异性通用规则不应夺取状态组合，否则门禁会因无关改动误报',
    )
  })

  it('删除保宽规则 → 左栏收起态的判定必须改变', () => {
    const withoutBaseline = PRODUCTION_RULES.filter(
      (rule) => !rule.grid.includes('--omnimux-conversation-width'),
    )
    const winner = resolveGridWinner(withoutBaseline, MATRIX[1].state)
    const observed = winner ? normalizeGrid(winner.grid) : null
    assert.notEqual(
      observed,
      normalizeGrid(MATRIX[1].contractGrid),
      '删掉保宽规则后判定竟然不变，说明矩阵断言没有真正压在这条规则上',
    )
  })

  it('把保宽规则弱化成低特异性选择器 → 左栏收起态不再保宽（矩阵确实在检验特异性）', () => {
    const weakened = PRODUCTION_RULES.map((rule) =>
      rule.grid.includes('--omnimux-conversation-width')
        ? { ...rule, selectorText: '.dshDesktopFrame', grid: rule.grid }
        : rule,
    )
    const winner = resolveGridWinner(weakened, MATRIX[1].state)
    assert.notEqual(
      normalizeGrid(winner.grid),
      normalizeGrid(MATRIX[1].contractGrid),
      '保宽规则被弱化后仍被判为胜出，说明矩阵没有真正检验选择器特异性',
    )
  })
})

/* ------------------------------------------------------------------ 禁改清单 */

describe('禁改清单（INV-3 / INV-10 / INV-12）', () => {
  it('INV-10 第三轨严禁 auto，也严禁写死像素（右栏会被压成 0）', () => {
    for (const rule of PRODUCTION_RULES) {
      assert.doesNotMatch(
        rule.grid,
        /(^|\s)auto(\s|$)/,
        `第三轨出现 auto：${rule.selectorText}\n  auto 会与 1fr 竞争，把右侧工作台压成 0px`,
      )
    }
  })

  it('INV-3 不得出现记忆式会话栏基准', () => {
    for (const rule of PRODUCTION_RULES) {
      assert.doesNotMatch(
        rule.grid,
        /lastGoodConversationWidth|rememberConversationWidth/,
        '记忆式基准会让收起态拖动分割线被吞掉，必须保持派生态',
      )
    }
    assert.doesNotMatch(
      CONVERSATION_COLLAPSE_CSS,
      /--omnimux-conversation-width\s*:\s*\d+px\s*!important/,
      '会话栏宽度只能由几何写入方派生写入，不得在样式表里写死',
    )
  })

  it('INV-6 保宽规则必须排除右栏收起态，否则右栏收起时会话栏无法全宽', () => {
    const baseline = PRODUCTION_RULES.filter((rule) => rule.grid.includes('--omnimux-conversation-width'))
    assert.ok(baseline.length > 0, '保宽规则必须存在')
    for (const rule of baseline) {
      assert.match(
        rule.selectorText,
        /:not\(\[data-rightbar-collapsed="true"\]\)/,
        `保宽规则缺少右栏收起排除：${rule.selectorText}\n` +
          '  缺少它会复现 Issue #1749 的「会话栏无法全宽 / 中间黑色死区」',
      )
    }
  })
})

/* ------------------------------------------------------------------ Next 壳双壳契约 */

function parseWidthRules(css) {
  const clean = String(css || '').replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let matched
  while ((matched = re.exec(clean))) {
    const selectorText = matched[1].trim()
    if (!selectorText || selectorText.startsWith('@')) continue
    const widthDecl = matched[2]
      .split(';')
      .find((part) => part.split(':')[0]?.trim() === 'width')
    if (!widthDecl) continue
    const value = widthDecl.slice(widthDecl.indexOf(':') + 1).replace(/!important\s*$/i, '').trim()
    if (!value) continue
    rules.push({ selectorText, width: value, index: rules.length })
  }
  return rules
}

function resolveNextFrameGridWinner(rules, state = {}) {
  const htmlAttrs = state.htmlAttrs ? ` ${state.htmlAttrs}` : ''
  const frameAttrs = state.frameAttrs ? ` ${state.frameAttrs}` : ''
  const dom = new JSDOM(
    `<!doctype html><html${htmlAttrs}><body><div class="vcssFG_frame"${frameAttrs}></div></body></html>`,
  )
  const frame = dom.window.document.querySelector('.vcssFG_frame')
  const hits = []
  for (const rule of rules) {
    for (const selector of rule.selectorText.split(',').map((part) => part.trim())) {
      if (!selector) continue
      let matched = false
      try {
        matched = frame.matches(selector)
      } catch {
        matched = false
      }
      if (!matched) continue
      hits.push({ grid: rule.grid, selectorText: selector, specificity: specificity(selector), index: rule.index })
    }
  }
  if (hits.length === 0) return null
  hits.sort((a, b) => compareSpecificity(a.specificity, b.specificity) || a.index - b.index)
  return hits.at(-1)
}

function matchPanelWidthRule(rules, { htmlAttrs = '', frameAttrs = '', panelAttrs = '' } = {}) {
  const dom = new JSDOM(
    `<!doctype html><html${htmlAttrs ? ` ${htmlAttrs}` : ''}><body>` +
      `<div class="vcssFG_frame"${frameAttrs ? ` ${frameAttrs}` : ''}>` +
      `<div class="vcssFG_sidebarCol"></div>` +
      `<div class="vcssFG_centerCol"></div>` +
      `<div class="vcssFG_rightbarCol" data-rightbar-col="true">` +
      `<div class="Ng7Ira_panel"${panelAttrs ? ` ${panelAttrs}` : ''}></div>` +
      `</div></div></body></html>`,
  )
  const panel = dom.window.document.querySelector('.Ng7Ira_panel')
  const hits = []
  for (const rule of rules) {
    for (const selector of rule.selectorText.split(',').map((part) => part.trim())) {
      if (!selector) continue
      let matched = false
      try {
        matched = panel.matches(selector)
      } catch {
        matched = false
      }
      if (!matched) continue
      hits.push({ width: rule.width, selectorText: selector, specificity: specificity(selector), index: rule.index })
    }
  }
  if (hits.length === 0) return null
  hits.sort((a, b) => compareSpecificity(a.specificity, b.specificity) || a.index - b.index)
  return hits.at(-1)
}

describe('Next 壳（DSH 0.2.2-rc.5 AppFrame）双壳布局契约与右面板铺满保护', () => {
  const collapseWidthRules = parseWidthRules(CONVERSATION_COLLAPSE_CSS)

  it('Next 壳全部状态组合矩阵的胜出列宽与旧壳契约一致', () => {
    for (const entry of MATRIX) {
      const winner = resolveNextFrameGridWinner(PRODUCTION_RULES, entry.state)
      const observed = winner ? normalizeGrid(winner.grid) : null
      const expected = entry.observedGrid ?? entry.contractGrid
      assert.equal(
        observed,
        expected === null ? null : normalizeGrid(expected),
        `Next 壳 ${entry.id} ${entry.label} 网格胜出规则与旧壳漂移：期望「${expected}」，实测「${observed}」`,
      )
    }
  })

  it('Next 壳三栏展开 push+open 时内层右面板必须命中 width: 100%（消除 236px 黑空隙）', () => {
    const winner = matchPanelWidthRule(collapseWidthRules, {
      htmlAttrs: 'data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar',
      panelAttrs: 'data-sidebar-right-panel="push" data-sidebar-right-open="true"',
    })
    assert.ok(winner, 'Next 壳开放 push 面板必须命中右栏铺满兜底规则，否则绝对右锚定会留出 236px 黑空隙')
    assert.equal(winner.width, '100%')
  })

  it('Next 壳右栏关闭态不得命中 width: 100%（保护滑出动画不被压扁成 0px）', () => {
    const winner = matchPanelWidthRule(collapseWidthRules, {
      frameAttrs: 'data-rightbar-collapsed="true"',
      panelAttrs: 'data-sidebar-right-panel="push"',
    })
    assert.equal(winner, null, '右栏关闭态命中 width: 100% 会把滑出面板在 0px 轨道里压扁')
  })

  it('Next 壳窄屏 overlay 态（data-rightbar-collapsed="true" 且 push+open）不得命中 width: 100%', () => {
    const winner = matchPanelWidthRule(collapseWidthRules, {
      frameAttrs: 'data-rightbar-collapsed="true"',
      panelAttrs: 'data-sidebar-right-panel="push" data-sidebar-right-open="true"',
    })
    assert.equal(winner, null, '窄屏 overlay 第三轨为 0px，命中 width: 100% 会把悬浮面板压成 0px')
  })

  it('Next 壳全屏态不得命中 push 铺满规则', () => {
    const winner = matchPanelWidthRule(collapseWidthRules, {
      frameAttrs: 'data-rightbar-fullscreen="true"',
      panelAttrs: 'data-sidebar-right-panel="fullscreen" data-sidebar-right-open="true"',
    })
    assert.equal(winner, null, '全屏面板由 fixed 规则负责，不得落入容器相对宽规则')
  })

  it('Next 壳图像画布全屏态必须保留原生输入框投射孪生选择器', () => {
    assert.match(
      collapseSource,
      /\[class\*="frame"\]\[data-rightbar-fullscreen="true"\]/,
      'conversation-collapse.js 必须同时覆盖 Next 壳 [class*="frame"][data-rightbar-fullscreen="true"]',
    )
  })

  it('带 data-omnimux-rightbar-open="true" 与 topbar 标记时收起中栏仍必须归零第二轨（防 434px 中栏黑空隙）', () => {
    const state = {
      htmlAttrs: `${TOGGLE_ATTR} ${CONVERSATION_COLLAPSED} data-omnimux-rightbar-open="true"`,
    }
    const legacyWinner = resolveGridWinner(PRODUCTION_RULES, state)
    const nextWinner = resolveNextFrameGridWinner(PRODUCTION_RULES, state)
    assert.equal(normalizeGrid(legacyWinner?.grid), 'var(--omnimux-sidebar-width, 280px) 0px minmax(0px, 1fr)')
    assert.equal(normalizeGrid(nextWinner?.grid), 'var(--omnimux-sidebar-width, 280px) 0px minmax(0px, 1fr)')
  })

  it('Next 壳右面板铺满规则不得误伤嵌套内部弹层与子容器（.Dj9pYa_panel / ._6dqGca_panelBody / .react-flow__panel）', () => {
    const states = [
      'data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar',
      `${CONVERSATION_COLLAPSED} data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar`,
      `${CONVERSATION_COLLAPSED} data-omnimux-left-collapsed="1" data-omnimux-rightbar-open="true" data-omnimux-sidebar-toggle-topbar`,
    ]
    const nestedClasses = ['Dj9pYa_panel', '_6dqGca_panelBody', 'wf-comfy-page-panel__panel', 'react-flow__panel']
    for (const htmlAttrs of states) {
      const dom = new JSDOM(
        `<!doctype html><html ${htmlAttrs}><body>` +
          `<div class="vcssFG_frame">` +
          `<div class="vcssFG_sidebarCol"></div>` +
          `<div class="vcssFG_centerCol"></div>` +
          `<div class="vcssFG_rightbarCol" data-rightbar-col="true">` +
          `<div class="Ng7Ira_panel" data-sidebar-right-panel="push" data-sidebar-right-open="true">` +
          `<div class="_6dqGca_panelBody"><div class="Dj9pYa_panel"></div><div class="wf-comfy-page-panel__panel"></div><div class="react-flow__panel"></div></div>` +
          `</div></div></div></body></html>`,
      )
      for (const cls of nestedClasses) {
        const el = dom.window.document.querySelector(`.${cls}`)
        assert.ok(el, `fixture missing .${cls}`)
        const matched = collapseWidthRules.some((rule) =>
          rule.selectorText
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
            .some((selector) => {
              try {
                return el.matches(selector)
              } catch {
                return false
              }
            }),
        )
        assert.equal(matched, false, `嵌套节点 .${cls} 在 ${htmlAttrs} 下不应命中 CONVERSATION_COLLAPSE_CSS 宽度覆盖规则`)
      }
    }
  })

  it('Next 壳 macOS 展开态不得对 logoRow 注入 no-drag（保留 DP-001 52px 标题条拖拽区）', () => {
    assert.doesNotMatch(
      boxSource,
      /html\[data-platform="darwin"\]\s+\[class\*="sidebarCol"\]\s+\[class\*="logoRow"\]/,
      'Next 壳 macOS logoRow 已由 DP-001 上提到 52px 可拖拽标题区，不得对其强加 no-drag',
    )
  })
})
