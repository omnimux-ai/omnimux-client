import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import {
  GUIDE_MORE_ITEM_ATTR,
  MORE_MENU_SELECTOR,
  NAV_RAIL_MORE_ANCHOR_SELECTOR,
  NAV_RAIL_SELECTOR,
  PANEL_CHROME_CSS,
  PANEL_CHROME_STYLE_ID,
  PANEL_ENTRY_SELECTOR,
  PANEL_MENU_GAP,
  PANEL_MENU_MIN_WIDTH,
  PANEL_MENU_VIEWPORT_MARGIN,
  PANEL_ROW_METRICS,
  RIGHTBAR_GUIDE_MORE_MENU_SELECTOR,
  computePanelMenuOffset,
  computePanelMenuPlacement,
  computePanelMenuVerticalOffset,
  ensurePanelChromeStyles,
  installSidebarPanelChrome,
  isLeftSidebarMoreMenu,
  isRightbarGuideMoreMenu,
  positionPanelMenu,
} from './sidebar-panel-chrome.js'

const PRODUCT_ROW = {
  height: 32,
  radius: 8,
  paddingX: 8,
  marginX: 4,
  gap: 6,
  iconSize: 14,
  fontSize: 14,
  lineHeight: 20,
}

test('行度量真源与产品自定义行逐项一致', () => {
  assert.deepEqual({ ...PANEL_ROW_METRICS }, PRODUCT_ROW)
})

test('样式把官方 panel 行压到产品行度量', () => {
  assert.match(PANEL_CHROME_CSS, new RegExp(`min-height: ${PRODUCT_ROW.height}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`padding: 0 ${PRODUCT_ROW.paddingX}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`margin: 0 ${PRODUCT_ROW.marginX}px`))
  assert.match(PANEL_CHROME_CSS, /border-inline:\s*0/, '0.2.2-rc.5 .panelRow 带 3px 透明 border-inline，必须清零防双重缩进')
  assert.match(PANEL_CHROME_CSS, new RegExp(`gap: ${PRODUCT_ROW.gap}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`border-radius: ${PRODUCT_ROW.radius}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`font-size: ${PRODUCT_ROW.fontSize}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`line-height: ${PRODUCT_ROW.lineHeight}px`))
  assert.match(PANEL_CHROME_CSS, new RegExp(`width: ${PRODUCT_ROW.iconSize}px`))

  const rowRules = PANEL_CHROME_CSS.split('\n').filter((line) => /panelRow|panelGlyph/.test(line))
  assert.ok(rowRules.length > 0)
  for (const line of rowRules) {
    assert.match(line, /data-pane="sidebar"|sidebarCol/, `panel 行规则必须在侧栏作用域内: ${line}`)
  }
})

/** 把 CSS 拆成「选择器 → 声明块」的规则数组（去掉注释；本文件的规则都是单选择器块）。 */
function cssRules(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('}')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const index = chunk.indexOf('{')
      return { selector: chunk.slice(0, index).trim(), body: chunk.slice(index + 1).trim() }
    })
}

test('收起态排除：度量规则只在没有 data-sidebar-collapsed 时命中', () => {
  // 只覆盖度量类规则：新增的「隐藏非更多面板行」规则在两种状态下都生效，
  // 因此它不带收起态前缀，由下一条用例单独断言。
  const metricRules = cssRules(PANEL_CHROME_CSS)
    .filter((rule) => /panelRow|panelGlyph/.test(rule.selector))
    .filter((rule) => /min-height|padding|margin|gap|border-radius|font-size|line-height|width|height/.test(rule.body))
  assert.ok(metricRules.length > 0, '必须存在度量规则')
  for (const rule of metricRules) {
    assert.match(
      rule.selector,
      /^html:not\(:has\(\[data-sidebar-collapsed\]\)\)/,
      `轨道态不得被文字行度量撑开: ${rule.selector}`,
    )
  }
})

test('官方面板行折叠：非「更多」面板行在展开态与收起态都不显示', () => {
  assert.equal(PANEL_ENTRY_SELECTOR, '[class*="panelEntry"]')
  const hideRules = cssRules(PANEL_CHROME_CSS)
    .filter((rule) => /panelRow/.test(rule.selector) && /display:\s*none/.test(rule.body))
  assert.equal(hideRules.length, 1, '只允许一条隐藏规则（不要为展开 / 收起各写一份）')
  const rule = hideRules[0]
  assert.match(rule.selector, /:not\(\[aria-haspopup="menu"\]\)/, '只隐藏非「更多」面板行')
  assert.match(
    rule.selector,
    /\[class\*="panelEntry"\]:has\(\[class\*="panelRow"\]:not\(\[aria-haspopup="menu"\]\)\)/,
    '0.2.2-rc.5 必须同步隐藏外层 panelEntry，消除空容器 2px 缝隙与残留 unpin 按钮',
  )
  assert.match(rule.selector, /data-pane="sidebar"|sidebarCol/, '规则必须限定在侧栏作用域内')
  assert.doesNotMatch(rule.selector, /data-sidebar-collapsed/, '折叠在收起态同样生效，不带收起态排除')
})

test('「更多」菜单去透明：覆盖该实例的材质变量并禁用毛玻璃', () => {
  assert.match(PANEL_CHROME_CSS, /--dsw-menu-surface-fill: var\(--dsw-alias-bg-layer-2, var\(--dsw-alias-bg-base\)\)/)
  assert.match(PANEL_CHROME_CSS, /--dsw-menu-backdrop-filter: none/)
  assert.match(PANEL_CHROME_CSS, /translate: var\(--omnimux-more-menu-shift, 0\) var\(--omnimux-more-menu-shift-y, 0\)/)
  assert.ok(PANEL_CHROME_CSS.includes(`${MORE_MENU_SELECTOR}:not(:has([${GUIDE_MORE_ITEM_ATTR}])) {`))
  assert.ok(PANEL_CHROME_CSS.includes(`html[data-omnimux-nav-rail-active="1"] ${MORE_MENU_SELECTOR}:not(:has([${GUIDE_MORE_ITEM_ATTR}])) {`))
  assert.match(MORE_MENU_SELECTOR, /data-menu-material="translucent"/)
  assert.match(MORE_MENU_SELECTOR, /class\*="moreMenu"/)
})

test('反例：其它官方浮层不命中「更多」菜单材质选择器', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  const doc = dom.window.document

  const plainMenu = doc.createElement('div')
  plainMenu.setAttribute('data-menu-material', 'translucent')
  plainMenu.className = 'SomeMenu_list__abc'
  doc.body.append(plainMenu)
  assert.equal(doc.querySelector(MORE_MENU_SELECTOR), null)

  const sameName = doc.createElement('div')
  sameName.className = 'SidebarRoot_moreMenu__xyz'
  doc.body.append(sameName)
  assert.equal(doc.querySelector(MORE_MENU_SELECTOR), null)

  const moreMenu = doc.createElement('div')
  moreMenu.setAttribute('data-menu-material', 'translucent')
  moreMenu.className = 'SidebarRoot_moreMenu__xyz'
  doc.body.append(moreMenu)
  assert.equal(doc.querySelector(MORE_MENU_SELECTOR), moreMenu)
})

test('placement：常规把菜单左边界摆到侧栏右侧 + 间隙，宽度不变', () => {
  const placement = computePanelMenuPlacement({
    sidebarRight: 280,
    menuLeft: 8,
    menuWidth: 288,
    viewportWidth: 1440,
  })
  assert.equal(placement.offset, 280 + PANEL_MENU_GAP - 8)
  assert.equal(placement.maxWidth, null)
  assert.equal(8 + placement.offset, 288)
})

test('placement：右侧空间不足时收窄菜单，而不是压回侧栏', () => {
  const placement = computePanelMenuPlacement({
    sidebarRight: 280,
    menuLeft: 8,
    menuWidth: 288,
    viewportWidth: 560,
  })
  assert.equal(placement.offset, 280 + PANEL_MENU_GAP - 8, '菜单仍然摆在侧栏右侧')
  assert.equal(placement.maxWidth, 560 - PANEL_MENU_VIEWPORT_MARGIN - (280 + PANEL_MENU_GAP))
  assert.ok(288 + placement.maxWidth <= 560 - PANEL_MENU_VIEWPORT_MARGIN, '收窄后不越出视口留白')
})

test('placement：连最小可用宽度都放不下时保持官方位置', () => {
  const viewportWidth = 280 + PANEL_MENU_GAP + PANEL_MENU_VIEWPORT_MARGIN + PANEL_MENU_MIN_WIDTH - 1
  const placement = computePanelMenuPlacement({
    sidebarRight: 280,
    menuLeft: 8,
    menuWidth: 288,
    viewportWidth,
  })
  assert.deepEqual(placement, { offset: 0, maxWidth: null })
})

test('placement：菜单已在目标右侧时位移为 0', () => {
  const placement = computePanelMenuPlacement({
    sidebarRight: 280,
    menuLeft: 400,
    menuWidth: 288,
    viewportWidth: 1440,
  })
  assert.deepEqual(placement, { offset: 0, maxWidth: null })
})

test('placement：非法几何一律保持官方位置', () => {
  for (const bad of [
    { sidebarRight: Number.NaN, menuLeft: 8, menuWidth: 288, viewportWidth: 1440 },
    { sidebarRight: 280, menuLeft: Number.POSITIVE_INFINITY, menuWidth: 288, viewportWidth: 1440 },
    { sidebarRight: 280, menuLeft: 8, menuWidth: 0, viewportWidth: 1440 },
  ]) {
    assert.deepEqual(computePanelMenuPlacement(bad), { offset: 0, maxWidth: null })
  }
})

test('computePanelMenuOffset 与 placement 的位移一致', () => {
  const input = { sidebarRight: 280, menuLeft: 8, menuWidth: 288, viewportWidth: 1440 }
  assert.equal(computePanelMenuOffset(input), computePanelMenuPlacement(input).offset)
})

function buildGeometryDom({ menuLeft = 8, menuWidth = 288, sidebarRight = 280 } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
  const doc = dom.window.document

  const column = doc.createElement('div')
  column.className = 'AppFrame_sidebarCol__abc'
  column.setAttribute('data-pane', 'sidebar')
  column.getBoundingClientRect = () => ({
    left: 0, right: sidebarRight, width: sidebarRight, top: 0, bottom: 800, height: 800, x: 0, y: 0,
    toJSON() {},
  })
  doc.body.append(column)

  const menu = doc.createElement('div')
  menu.setAttribute('data-menu-material', 'translucent')
  menu.className = 'SidebarRoot_moreMenu__abc'
  menu.getBoundingClientRect = () => {
    const applied = Number.parseFloat(menu.style.getPropertyValue('--omnimux-more-menu-shift')) || 0
    const left = menuLeft + applied
    return {
      left, right: left + menuWidth, width: menuWidth,
      top: 100, bottom: 400, height: 300, x: left, y: 100, toJSON() {},
    }
  }
  doc.body.append(menu)
  return { dom, doc, menu, column }
}

test('positionPanelMenu：把位移写进自定义属性，且逐帧调用不叠加', () => {
  const { doc, menu } = buildGeometryDom()
  const first = positionPanelMenu(menu, doc)
  assert.equal(first, 280 + PANEL_MENU_GAP - 8)
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-shift'), `${first}px`)

  const second = positionPanelMenu(menu, doc)
  assert.equal(second, first)
})

test('positionPanelMenu：菜单或侧栏缺失时返回 0 且不抛错', () => {
  const dom = new JSDOM('<!doctype html><body></body>')
  assert.equal(positionPanelMenu(null, dom.window.document), 0)
  assert.equal(positionPanelMenu(dom.window.document.createElement('div'), dom.window.document), 0)
})

test('ensurePanelChromeStyles：幂等注入，不产生第二个样式节点', () => {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>')
  const doc = dom.window.document
  const first = ensurePanelChromeStyles(doc)
  const second = ensurePanelChromeStyles(doc)
  assert.equal(first, second)
  assert.equal(doc.querySelectorAll(`#${PANEL_CHROME_STYLE_ID}`).length, 1)
  assert.equal(first.textContent, PANEL_CHROME_CSS)
})

test('installSidebarPanelChrome：菜单出现即接管，卸载后不再写属性', async () => {
  const { doc, menu } = buildGeometryDom()
  menu.remove()

  const uninstall = installSidebarPanelChrome(doc)
  assert.ok(doc.getElementById(PANEL_CHROME_STYLE_ID))

  doc.body.append(menu)
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(
    menu.style.getPropertyValue('--omnimux-more-menu-shift'),
    `${280 + PANEL_MENU_GAP - 8}px`,
  )

  uninstall()
  menu.style.removeProperty('--omnimux-more-menu-shift')
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-shift'), '')
})

test('installSidebarPanelChrome：二次安装不重复注入样式节点', () => {
  const { doc } = buildGeometryDom()
  const offA = installSidebarPanelChrome(doc)
  const offB = installSidebarPanelChrome(doc)
  assert.equal(doc.querySelectorAll(`#${PANEL_CHROME_STYLE_ID}`).length, 1)
  offA()
  offB()
})

test('纵向：菜单顶边对齐触发按钮顶边', () => {
  assert.equal(
    computePanelMenuVerticalOffset({ anchorTop: 200, menuTop: 236, menuHeight: 400, viewportHeight: 900 }),
    -36,
  )
})

test('纵向：视口底部放不下时整体上移，两端都不越出留白', () => {
  const input = { anchorTop: 700, menuTop: 736, menuHeight: 400, viewportHeight: 900 }
  const offsetY = computePanelMenuVerticalOffset(input)
  assert.ok(
    input.menuTop + offsetY + input.menuHeight <= input.viewportHeight - PANEL_MENU_VIEWPORT_MARGIN,
    '底边不得越过视口下留白',
  )
  assert.ok(input.menuTop + offsetY >= PANEL_MENU_VIEWPORT_MARGIN, '顶边不得越过视口上留白')
})

test('纵向：顶部放不下时按上留白收住', () => {
  const input = { anchorTop: 4, menuTop: 40, menuHeight: 300, viewportHeight: 900 }
  const offsetY = computePanelMenuVerticalOffset(input)
  assert.equal(input.menuTop + offsetY, PANEL_MENU_VIEWPORT_MARGIN)
})

test('纵向：菜单比视口还高时贴顶，交给官方滚动', () => {
  const input = { anchorTop: 300, menuTop: 336, menuHeight: 1200, viewportHeight: 900 }
  const offsetY = computePanelMenuVerticalOffset(input)
  assert.equal(input.menuTop + offsetY, PANEL_MENU_VIEWPORT_MARGIN)
})

test('纵向：非法几何一律 0', () => {
  for (const bad of [
    { anchorTop: Number.NaN, menuTop: 236, menuHeight: 400, viewportHeight: 900 },
    { anchorTop: 200, menuTop: Number.POSITIVE_INFINITY, menuHeight: 400, viewportHeight: 900 },
    { anchorTop: 200, menuTop: 236, menuHeight: 0, viewportHeight: 900 },
    { anchorTop: 200, menuTop: 236, menuHeight: 400, viewportHeight: 0 },
  ]) {
    assert.equal(computePanelMenuVerticalOffset(bad), 0)
  }
})

test('样式：translate 同时消费横纵两个自定义属性', () => {
  assert.match(
    PANEL_CHROME_CSS,
    /translate: var\(--omnimux-more-menu-shift, 0\) var\(--omnimux-more-menu-shift-y, 0\)/,
  )
})

test('positionPanelMenu：锚点存在时写入纵向位移，且逐帧不叠加', () => {
  const { doc, menu } = buildGeometryDom()
  const anchor = doc.createElement('span')
  anchor.className = 'SidebarRoot_moreAnchor__abc'
  anchor.getBoundingClientRect = () => ({
    left: 0, right: 280, width: 280, top: 200, bottom: 232, height: 32, x: 0, y: 200, toJSON() {},
  })
  doc.body.append(anchor)
  menu.getBoundingClientRect = () => {
    const appliedX = Number.parseFloat(menu.style.getPropertyValue('--omnimux-more-menu-shift')) || 0
    const appliedY = Number.parseFloat(menu.style.getPropertyValue('--omnimux-more-menu-shift-y')) || 0
    const left = 8 + appliedX
    const top = 236 + appliedY
    return {
      left, right: left + 288, width: 288,
      top, bottom: top + 400, height: 400, x: left, y: top, toJSON() {},
    }
  }

  positionPanelMenu(menu, doc)
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-shift-y'), '-36px', '顶边对齐按钮顶边')

  positionPanelMenu(menu, doc)
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-shift-y'), '-36px', '逐帧跟随不得累积')
})

test('positionPanelMenu：固定左侧导航激活时基于导航栏更多按钮锚定并写入纵向位置变量', () => {
  assert.ok(NAV_RAIL_SELECTOR.includes('data-omnimux-nav-rail'))
  assert.ok(NAV_RAIL_MORE_ANCHOR_SELECTOR.includes('more'))

  const dom = new JSDOM('<!doctype html><html data-omnimux-nav-rail-active="1"><body></body></html>')
  const doc = dom.window.document

  const rail = doc.createElement('aside')
  rail.setAttribute('data-omnimux-nav-rail', '1')
  rail.getBoundingClientRect = () => ({ top: 0, bottom: 900, left: 0, right: 52, width: 52, height: 900 })
  const moreBtn = doc.createElement('button')
  moreBtn.setAttribute('data-omnimux-rail-item', 'more')
  moreBtn.getBoundingClientRect = () => ({ top: 240, bottom: 276, left: 6, right: 46, width: 40, height: 36 })
  rail.appendChild(moreBtn)
  doc.body.appendChild(rail)

  const menu = doc.createElement('div')
  menu.setAttribute('role', 'menu')
  menu.getBoundingClientRect = () => ({ top: 240, bottom: 440, left: 60, right: 260, width: 200, height: 200 })
  doc.body.appendChild(menu)

  positionPanelMenu(menu, doc)
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-top'), '240px')
})

test('右侧栏引导页「更多工具」菜单不命中左侧 MORE_MENU_SELECTOR，且 positionPanelMenu / observer 均不干预', async () => {
  const dom = new JSDOM('<!doctype html><html data-omnimux-nav-rail-active="1"><head></head><body></body></html>')
  const doc = dom.window.document

  const rail = doc.createElement('aside')
  rail.setAttribute('data-omnimux-nav-rail', '1')
  rail.getBoundingClientRect = () => ({ top: 0, bottom: 900, left: 0, right: 52, width: 52, height: 900 })
  const railMore = doc.createElement('button')
  railMore.setAttribute('data-omnimux-rail-item', 'more')
  railMore.getBoundingClientRect = () => ({ top: 240, bottom: 276, left: 6, right: 46, width: 40, height: 36 })
  rail.appendChild(railMore)
  doc.body.appendChild(rail)

  const rightMenuByWidth = doc.createElement('div')
  rightMenuByWidth.setAttribute('data-menu-material', 'translucent')
  rightMenuByWidth.setAttribute('data-match-anchor-width', '')
  rightMenuByWidth.setAttribute('data-anchor-align', 'end')
  rightMenuByWidth.className = 'GuideBody_moreMenu__i2jkG'
  rightMenuByWidth.getBoundingClientRect = () => ({ top: 420, bottom: 680, left: 880, right: 1260, width: 380, height: 260 })

  const rightMenuByRowAttr = doc.createElement('div')
  rightMenuByRowAttr.setAttribute('data-menu-material', 'translucent')
  rightMenuByRowAttr.className = 'GuideBody_moreMenu__fallback'
  const toolRow = doc.createElement('div')
  toolRow.setAttribute(GUIDE_MORE_ITEM_ATTR, 'omnimux-clip:studio')
  rightMenuByRowAttr.appendChild(toolRow)

  assert.equal(rightMenuByWidth.matches(MORE_MENU_SELECTOR), false)
  assert.equal(rightMenuByWidth.matches(RIGHTBAR_GUIDE_MORE_MENU_SELECTOR), true)
  assert.equal(isRightbarGuideMoreMenu(rightMenuByWidth), true)
  assert.equal(isLeftSidebarMoreMenu(rightMenuByWidth), false)
  assert.equal(isRightbarGuideMoreMenu(rightMenuByRowAttr), true)
  assert.equal(isLeftSidebarMoreMenu(rightMenuByRowAttr), false)

  const uninstall = installSidebarPanelChrome(doc)
  try {
    doc.body.appendChild(rightMenuByWidth)
    doc.body.appendChild(rightMenuByRowAttr)
    await new Promise((resolve) => setTimeout(resolve, 40))

    assert.equal(positionPanelMenu(rightMenuByWidth, doc), 0)
    assert.equal(positionPanelMenu(rightMenuByRowAttr, doc), 0)
    for (const prop of ['--omnimux-more-menu-shift', '--omnimux-more-menu-shift-y', '--omnimux-more-menu-top']) {
      assert.equal(rightMenuByWidth.style.getPropertyValue(prop), '')
      assert.equal(rightMenuByRowAttr.style.getPropertyValue(prop), '')
    }
  } finally {
    uninstall()
    dom.window.close()
  }
})

test('positionPanelMenu 定位左侧菜单锚点时忽略右侧栏引导页同名 moreAnchor', () => {
  const { doc, menu, column } = buildGeometryDom()
  const guideHost = doc.createElement('div')
  guideHost.setAttribute('data-sidebar-right-guide', '')
  const rightAnchor = doc.createElement('span')
  rightAnchor.className = 'GuideBody_moreAnchor__i2jkG'
  rightAnchor.getBoundingClientRect = () => ({
    left: 880, right: 1260, width: 380, top: 640, bottom: 696, height: 56, x: 880, y: 640, toJSON() {},
  })
  guideHost.appendChild(rightAnchor)
  doc.body.appendChild(guideHost)

  const leftAnchor = doc.createElement('span')
  leftAnchor.className = 'SidebarRoot_moreAnchor__abc'
  leftAnchor.getBoundingClientRect = () => ({
    left: 0, right: 280, width: 280, top: 200, bottom: 232, height: 32, x: 0, y: 200, toJSON() {},
  })
  column.appendChild(leftAnchor)

  menu.getBoundingClientRect = () => ({
    left: 8, right: 296, width: 288, top: 236, bottom: 636, height: 400, x: 8, y: 236, toJSON() {},
  })

  positionPanelMenu(menu, doc)
  assert.equal(menu.style.getPropertyValue('--omnimux-more-menu-shift-y'), '-36px')
})

test('右侧栏「更多工具」菜单样式具备实体底与描边阴影，且不强制固定定位或位移', () => {
  const rules = cssRules(PANEL_CHROME_CSS).filter(
    (rule) => !/:not\(:has\(\[data-omnimux-guide-more-item\]\)\)/.test(rule.selector)
      && /:is\(\[data-match-anchor-width\]|:has\(\[data-omnimux-guide-more-item\]\)/.test(rule.selector),
  )
  assert.ok(rules.length > 0, '必须为右侧栏引导页菜单声明实体底样式')
  const rightRule = rules.find((rule) => /--dsw-menu-surface-fill/.test(rule.body))
  assert.ok(rightRule, '必须覆盖 --dsw-menu-surface-fill')
  assert.match(rightRule.body, /--dsw-menu-backdrop-filter:\s*none/)
  assert.doesNotMatch(rightRule.body, /position:\s*fixed|translate:|left:\s*calc/)

  // 真实 DSH list slot 把每项包在 [data-slot-item]（display: contents）内，禁止使用会无条件隐藏分隔线的裸规则
  const dividerRules = cssRules(PANEL_CHROME_CSS).filter((rule) => /omnimux-guide-more-divider/.test(rule.selector))
  for (const rule of dividerRules) {
    assert.doesNotMatch(rule.selector, /(^|,)\s*\.omnimux-guide-more-divider:last-child\s*(,|$)/)
  }
})
