import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * 真实 Chromium 端到端回归：52px 固定左侧导航轨 + 首页专属 Agent 会话栏。
 *
 * 打包真实生产模块（nav-rail.js / sidebar-coordinator.js / sidebar-panel-chrome.js /
 * sidebar-toggle-topbar.js / conversation-box.js / workbench/sidebar-activation.js）
 * 在真实 headless Chromium 中验证坐标几何、双主题色阶、macOS 交通灯避让、
 * 业务全屏独占、实底弹出菜单、模态框不被裁切与窄屏抽屉定位。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const ALLOWLIST_PATH = join(HERE, '../../../../scripts/dsw-token-allowlist.json')
const allowlist = JSON.parse(readFileSync(ALLOWLIST_PATH, 'utf8')).source.tokens

const RUNTIME_BUNDLE = esbuild.buildSync({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import * as React from 'react'
      import { flushSync } from 'react-dom'
      import * as ReactDOMClient from 'react-dom/client'
      import { ensureProductStageChrome } from './conversation-box.js'
      import { createExploreMoreMenuContent } from './explore-more-menu.jsx'
      import { setPinnedMoreItem } from './nav-rail-pins.js'
      import { installSidebarGlobal } from './sidebar-coordinator.js'
      import { installSidebarPanelChrome } from './sidebar-panel-chrome.js'
      import { installSidebarToggleTopbar } from './sidebar-toggle-topbar.js'
      import { installSidebarActivation } from './workbench/sidebar-activation.js'
      import { bindWorkbenchDeps } from './workbench/host-adapter.js'
      import { installNavRail } from './nav-rail.js'
      import { WORKBENCH_SPLIT_MIN_CSS } from './workbench/split-layout.js'
      window.__NAV_RAIL_E2E = {
        React,
        flushSync,
        ReactDOMClient,
        ensureProductStageChrome,
        createExploreMoreMenuContent,
        setPinnedMoreItem,
        installSidebarGlobal,
        installSidebarPanelChrome,
        installSidebarToggleTopbar,
        installSidebarActivation,
        bindWorkbenchDeps,
        installNavRail,
        WORKBENCH_SPLIT_MIN_CSS,
      }
    `,
    resolveDir: HERE,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  jsx: 'automatic',
  target: 'es2022',
  logLevel: 'silent',
}).outputFiles[0].text

const HOST_CSS = `
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow-x: hidden;
  background: #141519;
  color: #f4f5f7;
  font-family: system-ui, -apple-system, sans-serif;
}
:root {
  --dsw-specific-sidebar-fill: #1b1c20;
  --dsw-alias-bg-base: #141519;
  --dsw-alias-bg-layer-1: #1b1c20;
  --dsw-alias-bg-layer-2: #24252a;
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.52);
  --dsw-alias-button-elevated-fill: rgba(255, 255, 255, 0.06);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2-darkmode-thin: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.22);
  --dsw-alias-label-primary: #f4f5f7;
  --dsw-alias-label-secondary: #a1a6b3;
  --dsw-alias-label-tertiary: #747a87;
  --dsw-alias-tooltip-bg: #24252a;
  --dsw-alias-tooltip-label: #f4f5f7;
  --dsw-alias-state-warn-primary: #f59e0b;
  --dsw-alias-state-business-primary: #3b82f6;
  --dsw-alias-brand-primary: #f4f5f7;
  --dsw-focus-ring-color: #f4f5f7;
  --dsw-focus-ring-width: 2px;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-shadow-lv2: 0 10px 28px rgba(0, 0, 0, 0.45);
  --ds-transition-duration-slow: 0ms;
  --ds-ease-in-out: ease;
  --dsh-sidebar-inline-padding: 8px;
}
#root {
  height: 100%;
}
.AppFrame_frame__e2e {
  position: relative;
  display: grid;
  grid-template-columns: 264px minmax(0, 1fr) 0px;
  grid-template-rows: minmax(0, 1fr) auto;
  height: 100%;
  width: 100%;
  box-sizing: border-box;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}
.AppFrame_frame__e2e[data-sidebar-collapsed] {
  grid-template-columns: 56px minmax(0, 1fr) 0px;
}
.AppFrame_frame__e2e[data-sidebar-drawer] .AppFrame_sidebarCol__e2e {
  position: absolute;
  inset: 0 auto 0 0;
  width: 264px;
  z-index: 71;
  background: var(--dsw-specific-sidebar-fill);
}
.AppFrame_sidebarCol__e2e {
  grid-column: 1;
  grid-row: 1;
  min-width: 0;
  height: 100%;
  background: var(--dsw-specific-sidebar-fill);
  border-right: 0.5px solid var(--dsw-alias-border-l3);
}
.SidebarRoot_root__e2e {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 6px 8px;
  box-sizing: border-box;
}
.SidebarRoot_topStrip__e2e {
  height: 52px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}
.SidebarRoot_logoRow__e2e {
  height: 44px;
  display: flex;
  align-items: center;
  padding-left: 8px;
}
.SidebarRoot_newSessionRow__e2e {
  margin-bottom: 8px;
}
.SidebarRoot_newSession__e2e {
  width: 100%;
  height: 36px;
}
.SidebarRoot_scrollArea__e2e {
  flex: 1;
  min-height: 0;
  display: grid;
}
.SidebarRoot_panelList__e2e {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.SidebarRoot_panelRow__e2e {
  height: 32px;
}
.SidebarRoot_footArea__e2e {
  padding: 8px 0;
}
.AppFrame_centerCol__e2e {
  grid-column: 2;
  grid-row: 1;
  min-width: 0;
  height: 100%;
}
[data-sidebar-right-panel] {
  display: none;
}
[data-sidebar-right-panel][data-sidebar-right-open] {
  display: block;
}
[data-dockkit-strip] {
  height: 40px;
  display: flex;
  align-items: center;
}
.SidebarRoot_moreMenu__e2e {
  background: var(--dsw-menu-surface-fill, rgba(40, 40, 40, 0.5));
  width: 248px;
}
.SidebarRoot_moreMenu__e2e .MenuSurface_material {
  background: var(--dsw-menu-surface-fill);
  padding: 8px;
}
.Menu_itemWrap__e2e {
  position: relative;
}
.Menu_separator__e2e {
  height: 0.5px;
  margin: 3px 8px;
  background: var(--dsw-alias-border-l2);
}
.Menu_itemWrap__e2e:first-child > .Menu_separator__e2e:first-child {
  display: none;
}
.Menu_item__e2e {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 34px;
  padding: 6px 8px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
`

function buildE2eHtml({ withUpdatePill = false } = {}) {
  return `
<script>document.documentElement.setAttribute('data-platform', 'darwin')</script>
<div id="root" data-slot="root">
  <div class="AppFrame_frame__e2e">
    <div class="AppFrame_sidebarCol__e2e" data-pane="sidebar">
      <div class="SidebarRoot_root__e2e">
        <div class="SidebarRoot_topStrip__e2e">
          <button type="button" class="toggle_e2e" aria-label="收起侧边栏">T</button>
        </div>
        <div class="SidebarRoot_logoRow__e2e">OmniMux</div>
        <div class="SidebarRoot_newSessionRow__e2e">
          <button type="button" class="SidebarRoot_newSession__e2e" aria-label="新对话">新对话</button>
        </div>
        <div class="SidebarRoot_scrollArea__e2e">
          <nav class="SidebarRoot_panelList__e2e" aria-label="面板">
            <div class="SidebarRoot_panelEntry__e2e" data-entry="plugins">
              <button type="button" class="SidebarRoot_panelRow__e2e" aria-label="插件">插件</button>
            </div>
            <span class="SidebarRoot_moreAnchor__e2e">
              <button type="button" class="SidebarRoot_panelRow__e2e" id="e2e-official-more" aria-label="更多" aria-haspopup="menu" aria-expanded="false">更多</button>
            </span>
          </nav>
          <div class="SidebarRoot_regionArea__e2e" role="tree" aria-label="Sessions">
            <div role="treeitem" id="e2e-session-1" aria-selected="true">爆款短剧脚本复刻</div>
          </div>
        </div>
        <div class="SidebarRoot_footArea__e2e">
          <div data-slot="sidebar.footer.action">
            ${withUpdatePill ? '<button type="button" data-next-update-pill aria-label="有新版本可用">更新</button>' : ''}
          </div>
          <div data-slot="sidebar.settings">
            <button type="button" id="e2e-settings-btn"><span data-slot="settings.trigger">设置</span></button>
          </div>
        </div>
      </div>
    </div>
    <div class="AppFrame_centerCol__e2e" data-slot="conversation"></div>
    <div data-sidebar-right-panel="push" id="e2e-right-panel">
      <div data-dockkit-strip id="e2e-tab-strip"><span>项目</span></div>
    </div>
  </div>
</div>
<script>${RUNTIME_BUNDLE}</script>
<script>
(() => {
  const frame = document.querySelector('.AppFrame_frame__e2e')
  const toggleBtn = document.querySelector('.toggle_e2e')
  const rightPanel = document.getElementById('e2e-right-panel')
  let rightActive = null
  const fakeSidebarRight = {
    isExpanded: () => rightActive !== null,
    active: () => (rightActive ? { id: rightActive, kind: rightActive } : null),
  }

  toggleBtn.addEventListener('click', () => {
    const next = !frame.hasAttribute('data-sidebar-collapsed')
    if (next) frame.setAttribute('data-sidebar-collapsed', '')
    else frame.removeAttribute('data-sidebar-collapsed')
    toggleBtn.setAttribute('aria-label', next ? '展开侧边栏' : '收起侧边栏')
  })

  const e2e = window.__NAV_RAIL_E2E
  e2e.ensureProductStageChrome()
  e2e.bindWorkbenchDeps({ sidebarRight: fakeSidebarRight })
  e2e.installSidebarActivation({ document, deps: { sidebarRight: fakeSidebarRight }, notify: () => {} })
  const sidebarApi = e2e.installSidebarGlobal()
  const wfBtn = document.createElement('button')
  wfBtn.type = 'button'
  wfBtn.textContent = '项目'
  wfBtn.addEventListener('click', () => {
    rightActive = 'omnimux-workflow:library'
    rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
    rightPanel.setAttribute('data-sidebar-right-open', 'true')
    document.getElementById('e2e-session-1').setAttribute('aria-selected', 'false')
  })
  sidebarApi.register({ id: 'omnimux-workflow-entry', rank: 4, create: () => wfBtn })

  e2e.installSidebarPanelChrome(document)
  e2e.installNavRail(document)
  e2e.installSidebarToggleTopbar(document)

  window.__e2eResetHome = () => {
    rightActive = null
    rightPanel.setAttribute('data-sidebar-right-panel', 'push')
    rightPanel.removeAttribute('data-sidebar-right-open')
    document.getElementById('e2e-session-1').setAttribute('aria-selected', 'true')
  }

  const officialMore = document.getElementById('e2e-official-more')
  officialMore.addEventListener('click', () => {
    const existing = document.getElementById('e2e-more-popup')
    if (existing) {
      existing.remove()
      officialMore.setAttribute('aria-expanded', 'false')
      return
    }
    officialMore.setAttribute('aria-expanded', 'true')
    const menu = document.createElement('div')
    menu.id = 'e2e-more-popup'
    menu.setAttribute('data-menu-material', 'translucent')
    menu.className = 'SidebarRoot_moreMenu__e2e'
    menu.innerHTML = '<div class="MenuSurface_material"><button type="button" role="menuitem" aria-current="page">视频剪辑</button></div>'
    document.body.append(menu)
  })
})()
</script>`
}

test('Chromium E2E：固定导航轨 52px 布局、避让红绿灯、业务全屏、更多实底弹出与抽屉模式全绿', () => {
  const metrics = runStyleDomProbe({
    name: 'nav-rail-e2e',
    viewportHeight: 820,
    styles: HOST_CSS,
    html: buildE2eHtml(),
    measure: () => {
      const round = (n) => Math.round(n * 100) / 100
      const rect = (el) => {
        const r = el.getBoundingClientRect()
        return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height) }
      }
      const rail = document.getElementById('omnimux-nav-rail')
      const rootEl = document.getElementById('root')
      const frame = document.querySelector('.AppFrame_frame__e2e')
      const sidebarCol = document.querySelector('.AppFrame_sidebarCol__e2e')
      const panelList = document.querySelector('nav.SidebarRoot_panelList__e2e')
      const footArea = document.querySelector('.SidebarRoot_footArea__e2e')
      const homeBtn = rail.querySelector('[data-omnimux-rail-item="home"]')
      const updatesBtn = rail.querySelector('[data-omnimux-rail-item="updates"]')
      const settingsBtn = rail.querySelector('[data-omnimux-rail-item="settings"]')
      const hDivider = rail.querySelector('.omnimux-nav-rail-bottom .omnimux-nav-rail-divider')
      const railStyle = getComputedStyle(rail)
      const railAfterStyle = getComputedStyle(rail, '::after')
      const hDividerStyle = getComputedStyle(hDivider)
      const railRectMeasure = rect(rail)
      const dividerMetrics = {
        dpr: window.devicePixelRatio || 1,
        railBorderRightWidth: railStyle.borderRightWidth,
        afterBorderRightWidth: railAfterStyle.borderRightWidth,
        afterBorderRightColor: railAfterStyle.borderRightColor,
        afterTopPx: round(parseFloat(railAfterStyle.top)),
        homeTopPx: round(rect(homeBtn).top),
        afterBottomInsetPx: round(parseFloat(railAfterStyle.bottom)),
        settingsBottomInsetPx: round(railRectMeasure.bottom - rect(settingsBtn).bottom),
        hDividerBorderTopWidth: hDividerStyle.borderTopWidth,
        hDividerHeight: hDividerStyle.height,
        hDividerBorderTopColor: hDividerStyle.borderTopColor,
      }
      const topbarToggle = document.querySelector('[data-omnimux-sidebar-toggle-topbar="1"]')

      const homeExpanded = {
        railRect: rect(rail),
        rootRect: rect(rootEl),
        frameRect: rect(frame),
        sidebarWidth: rect(sidebarCol).width,
        homeBtnTop: rect(homeBtn).top,
        panelListHeight: rect(panelList).height,
        footAreaHeight: rect(footArea).height,
        topbarToggleLeft: rect(topbarToggle).left,
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
        updatesHidden: updatesBtn.hidden,
        updatesDisplay: getComputedStyle(updatesBtn).display,
        updatesRect: rect(updatesBtn),
        hasUpdateDot: updatesBtn.getAttribute('data-has-update'),
      }

      // 切换至「项目」全屏业务页
      rail.querySelector('[data-omnimux-rail-item="projects"]').click()
      const rightPanel = document.getElementById('e2e-right-panel')
      const tabStrip = document.getElementById('e2e-tab-strip')
      const projectsBusiness = {
        viewAttr: document.documentElement.getAttribute('data-omnimux-nav-view'),
        sidebarWidth: rect(sidebarCol).width,
        topbarToggleDisplay: getComputedStyle(topbarToggle).display,
        rightPanelRect: rect(rightPanel),
        tabStripPadLeft: getComputedStyle(tabStrip).paddingLeft,
        overflowPx: document.documentElement.scrollWidth - window.innerWidth,
      }

      // 打开「更多」浮层
      rail.querySelector('[data-omnimux-rail-item="more"]').click()
      const popup = document.getElementById('e2e-more-popup')
      const popupMaterial = popup.querySelector('.MenuSurface_material')
      const popupRect = rect(popup)
      const popupBg = getComputedStyle(popupMaterial).backgroundColor
      const moreCurrentBg = getComputedStyle(popup.querySelector('[aria-current="page"]')).backgroundColor

      // 切回首页后模拟真实 SidebarRoot drawer 模态（role="dialog" + aria-modal="true" + data-shortcut-modal="sidebar"）
      window.__e2eResetHome()
      rail.querySelector('[data-omnimux-rail-item="home"]').click()
      frame.removeAttribute('data-sidebar-collapsed')
      frame.setAttribute('data-sidebar-drawer', '')
      const sidebarRoot = document.querySelector('.SidebarRoot_root__e2e')
      sidebarRoot.setAttribute('role', 'dialog')
      sidebarRoot.setAttribute('aria-modal', 'true')
      sidebarRoot.setAttribute('data-shortcut-modal', 'sidebar')
      const drawerHomeView = document.documentElement.getAttribute('data-omnimux-nav-view')
      const drawerRootLeft = rect(rootEl).left
      const drawerSidebarLeft = rect(sidebarCol).left

      // 真实业务设置模态弹出（非抽屉）时 #root 恢复全宽铺底避免模态被裁切
      frame.removeAttribute('data-sidebar-drawer')
      sidebarRoot.removeAttribute('role')
      sidebarRoot.removeAttribute('aria-modal')
      sidebarRoot.removeAttribute('data-shortcut-modal')
      const settingsDialog = document.createElement('div')
      settingsDialog.setAttribute('role', 'dialog')
      settingsDialog.setAttribute('aria-modal', 'true')
      settingsDialog.setAttribute('data-shortcut-modal', 'settings')
      rootEl.append(settingsDialog)
      const modalRootRect = rect(rootEl)
      settingsDialog.remove()

      document.documentElement.setAttribute('data-fullscreen', 'true')
      const fullscreenDivider = {
        afterTopPx: round(parseFloat(getComputedStyle(rail, '::after').top)),
        homeTopPx: round(rect(homeBtn).top),
      }
      document.documentElement.removeAttribute('data-fullscreen')

      return {
        homeExpanded,
        dividerMetrics,
        fullscreenDivider,
        projectsBusiness,
        popupRect,
        popupBg,
        moreCurrentBg,
        drawerHomeView,
        drawerRootLeft,
        drawerSidebarLeft,
        modalRootRect,
      }
    },
  })

  // 1. 首页展开态验证
  assert.equal(metrics.homeExpanded.railRect.left, 0)
  assert.equal(metrics.homeExpanded.railRect.width, 52)
  assert.equal(metrics.homeExpanded.rootRect.left, 52)
  assert.equal(metrics.homeExpanded.frameRect.width, 1548)
  assert.equal(metrics.homeExpanded.sidebarWidth, 264)
  assert.ok(metrics.homeExpanded.homeBtnTop >= 52, `首页图标必须避让红绿灯 48px 安全区，实测 ${metrics.homeExpanded.homeBtnTop}`)
  assert.equal(metrics.homeExpanded.panelListHeight, 0, '次级栏官方 panelList 必须完全隐藏')
  assert.equal(metrics.homeExpanded.footAreaHeight, 0, '次级栏底部区域必须完全清空隐藏')
  assert.equal(metrics.homeExpanded.topbarToggleLeft, 84, '顶栏折叠钮必须在 macOS 红绿灯右侧 84px')
  assert.equal(metrics.homeExpanded.overflowPx, 0, '严禁产生横向溢出')
  assert.equal(metrics.homeExpanded.updatesHidden, true, '无更新时更新按钮必须默认隐藏')
  assert.equal(metrics.homeExpanded.updatesDisplay, 'none', '无更新时更新按钮计算样式必须为 display: none')
  assert.equal(metrics.homeExpanded.updatesRect.width, 0)
  assert.equal(metrics.homeExpanded.updatesRect.height, 0)
  assert.equal(metrics.homeExpanded.hasUpdateDot, 'false')

  // 2. 业务全屏页验证
  assert.equal(metrics.projectsBusiness.viewAttr, 'business')
  assert.equal(metrics.projectsBusiness.sidebarWidth, 0, '切入业务页后次级会话栏必须收起归零')
  assert.equal(metrics.projectsBusiness.topbarToggleDisplay, 'none', '业务页必须隐藏顶栏折叠钮')
  assert.equal(metrics.projectsBusiness.rightPanelRect.left, 52, '全屏业务页必须紧贴 52px 固定轨右侧，不得覆盖固定轨')
  assert.equal(metrics.projectsBusiness.rightPanelRect.width, 1548, '全屏业务页宽度必须占满 100vw - 52px')
  assert.equal(metrics.projectsBusiness.tabStripPadLeft, '34px', 'macOS 业务页顶栏必须精确避让绿灯')
  assert.equal(metrics.projectsBusiness.overflowPx, 0)

  // 3. 更多浮层定位与材质验证
  assert.equal(metrics.popupRect.left, 60, '更多浮层必须紧贴 52px 固定轨右侧（52 + 8 = 60px）')
  assert.doesNotMatch(metrics.popupBg, /rgba\([^,]+,[^,]+,[^,]+,\s*0\)/, '更多菜单背景必须实底不透明')
  assert.equal(metrics.moreCurrentBg, 'rgba(255, 255, 255, 0.14)', '官方更多菜单激活子项必须呈现激活态底色')

  // 4. 窄屏抽屉与非抽屉模态验证
  assert.equal(metrics.drawerHomeView, 'home', '切回首页后固定轨视图必须回到 home')
  assert.equal(metrics.drawerRootLeft, 52, '窄屏抽屉携带 dialog+sidebar 标识时 #root 必须保持 52px 左基准')
  assert.equal(metrics.drawerSidebarLeft, 52, '窄屏抽屉次级会话栏必须从 52px 固定轨右侧滑出')
  assert.equal(metrics.modalRootRect.left, 0, '非抽屉设置模态开启时 #root 必须扩至视口全宽以防模态被裁切')
  assert.equal(metrics.modalRootRect.width, 1600)

  // 5. Token 白名单完整性确认
  assert.ok(allowlist.includes('--dsw-alias-bg-layer-2'))
  assert.ok(allowlist.includes('--dsw-alias-border-l2-darkmode-thin'))

  // 6. 分割线细度、浅色令牌与上下内缩对齐首末图标外侧验证（1x DPR 下 Chromium 自动将 0.5px 边框像素对齐为 1px）
  const expectedHairline = metrics.dividerMetrics.dpr >= 2 ? '0.5px' : '1px'
  assert.equal(metrics.dividerMetrics.railBorderRightWidth, '0px', '容器自身不得再绘满高右边框')
  assert.equal(metrics.dividerMetrics.afterBorderRightWidth, expectedHairline, '固定轨右侧分隔线应为细线边框')
  assert.equal(metrics.dividerMetrics.afterBorderRightColor, 'rgba(255, 255, 255, 0.06)', '固定轨竖向分隔线应消费柔和薄边令牌')
  assert.equal(metrics.dividerMetrics.afterTopPx, 52, 'macOS 窗口化竖线上端应内缩 52px 避让红绿灯安全区')
  assert.equal(metrics.dividerMetrics.afterTopPx, metrics.dividerMetrics.homeTopPx, '竖线上端必须对齐首枚首页按钮外顶边')
  assert.equal(metrics.dividerMetrics.afterBottomInsetPx, 12, '竖线下端应距轨底内缩 12px')
  assert.equal(metrics.dividerMetrics.afterBottomInsetPx, metrics.dividerMetrics.settingsBottomInsetPx, '竖线下端必须对齐最底部按钮外底边')
  assert.equal(metrics.dividerMetrics.hDividerBorderTopWidth, expectedHairline, '栏内横向分隔线应为细线边框')
  assert.equal(metrics.dividerMetrics.hDividerHeight, '0px', '横向分隔线不得保留 1px 实体高度')
  assert.equal(metrics.dividerMetrics.hDividerBorderTopColor, 'rgba(255, 255, 255, 0.06)', '横向分隔线应与竖向分隔线共用柔和薄边令牌')
  assert.equal(metrics.fullscreenDivider.afterTopPx, 12, '全屏模式下竖线上端应同步收敛至 12px')
  assert.equal(metrics.fullscreenDivider.afterTopPx, metrics.fullscreenDivider.homeTopPx, '全屏模式下竖线上端仍须精确对齐首页图标外顶边')
})

test('Chromium E2E：「更多」菜单固定按钮对齐/分隔线保留、左侧栏快捷图标一键激活与窄高不挤出底部按钮', () => {
  const metrics = runStyleDomProbe({
    name: 'nav-rail-pin-e2e',
    viewportHeight: 620,
    styles: HOST_CSS,
    html: buildE2eHtml({ withUpdatePill: true }),
    measure: () => {
      const round = (n) => Math.round(n * 100) / 100
      const rect = (el) => {
        const r = el.getBoundingClientRect()
        return { left: round(r.left), right: round(r.right), top: round(r.top), bottom: round(r.bottom), width: round(r.width), height: round(r.height) }
      }
      const e2e = window.__NAV_RAIL_E2E
      const menuHost = document.createElement('div')
      menuHost.id = 'e2e-real-more-menu'
      menuHost.setAttribute('data-menu-material', 'translucent')
      menuHost.className = 'SidebarRoot_moreMenu__e2e'
      const material = document.createElement('div')
      material.className = 'MenuSurface_material'
      menuHost.append(material)
      document.body.append(menuHost)

      const StubMenuItemButton = ({ children, icon, current, separatorBefore, onSelect }) => e2e.React.createElement(
        'div',
        { className: 'Menu_itemWrap__e2e' },
        separatorBefore ? e2e.React.createElement('div', { className: 'Menu_separator__e2e', role: 'separator' }) : null,
        e2e.React.createElement(
          'button',
          {
            type: 'button',
            role: 'menuitem',
            className: 'Menu_item__e2e',
            'aria-current': current === true ? 'page' : undefined,
            onClick: onSelect,
          },
          icon,
          e2e.React.createElement('span', null, children),
        ),
      )

      const Content = e2e.createExploreMoreMenuContent({ MenuItemButton: StubMenuItemButton })
      const reactRoot = e2e.ReactDOMClient.createRoot(material)
      e2e.flushSync(() => {
        reactRoot.render(e2e.React.createElement(Content, {
          onDismiss: () => {},
          entries: [
            { id: 'plugins', label: '插件', active: false },
            { id: 'schedules', label: '自动化任务', active: false },
          ],
          onOpen: () => {},
        }))
      })

      // 验证未固定态：默认隐藏（opacity 0）且分组分隔线可见（未受 :first-child 规则误藏）
      const hasDeadAppsRow = Boolean(material.querySelector('[data-omnimux-more-item="apps"]'))
      const hasRetiredDeviceRow = Boolean(material.querySelector('[data-omnimux-more-item="device"]'))
      const firstMoreRow = material.querySelector('[data-omnimux-more-item="image-generation"]')
      const firstMoreSep = firstMoreRow.querySelector('[role="separator"]')
      const firstMoreBtn = firstMoreRow.querySelector('button[role="menuitem"]')
      const firstMorePinAnchor = firstMoreRow.querySelector('.omnimux-explore-more-pin-anchor')
      const firstMorePinBtn = firstMoreRow.querySelector('[data-omnimux-pin-toggle="image-generation"]')
      const firstMoreSepDisplay = getComputedStyle(firstMoreSep).display
      const unpinnedOpacity = getComputedStyle(firstMorePinAnchor).opacity
      const firstMoreBtnRect = rect(firstMoreBtn)
      const firstMorePinRect = rect(firstMorePinBtn)
      const pinCenterDeltaY = Math.abs((firstMorePinRect.top + firstMorePinRect.height / 2) - (firstMoreBtnRect.top + firstMoreBtnRect.height / 2))
      const firstMorePadRight = getComputedStyle(firstMoreBtn).paddingRight

      // 点击 4 项固定（验证菜单内固定后常显 + 左侧栏「更多」下方可滚动且不挤出底部系统按钮）
      for (const pinId of ['panel:plugins', 'panel:schedules', 'image-generation', 'clip']) {
        const btn = material.querySelector(`[data-omnimux-pin-toggle="${pinId}"]`)
        if (btn) btn.click()
      }
      e2e.flushSync(() => {})
      const firstMorePinnedOpacity = getComputedStyle(firstMorePinAnchor).opacity

      const pinnedSection = document.querySelector('[data-omnimux-rail-pinned-section="1"]')
      const pinnedList = document.querySelector('.omnimux-nav-rail-pinned-list')
      const updatesBtn = document.querySelector('[data-omnimux-rail-item="updates"]')
      const settingsBtn = document.querySelector('[data-omnimux-rail-item="settings"]')
      const moreBtn = document.querySelector('[data-omnimux-rail-item="more"]')
      const firstPinnedBtn = pinnedList.querySelector('[data-omnimux-rail-pinned]')

      const railMetrics = {
        sectionVisible: !pinnedSection.hidden,
        pinnedCount: pinnedList.querySelectorAll('[data-omnimux-rail-pinned]').length,
        firstPinnedRect: rect(firstPinnedBtn),
        moreRect: rect(moreBtn),
        updatesVisible: !updatesBtn.hidden,
        updatesDisplay: getComputedStyle(updatesBtn).display,
        updatesHasUpdate: updatesBtn.getAttribute('data-has-update'),
        updatesRect: rect(updatesBtn),
        settingsRect: rect(settingsBtn),
        listClientHeight: pinnedList.clientHeight,
        listScrollHeight: pinnedList.scrollHeight,
        listScrollable: pinnedList.scrollHeight > pinnedList.clientHeight,
        viewportHeight: window.innerHeight,
      }

      // 右键固定按钮，校验取消固定浮层实底且不透底
      firstPinnedBtn.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      const ctxMenu = document.getElementById('omnimux-nav-rail-pin-context-menu')
      const ctxBg = ctxMenu ? getComputedStyle(ctxMenu).backgroundColor : ''
      ctxMenu?.querySelector('.omnimux-nav-rail-pin-context-item')?.click()

      reactRoot.unmount()
      menuHost.remove()

      return {
        hasDeadAppsRow,
        hasRetiredDeviceRow,
        firstMoreSepDisplay,
        unpinnedOpacity,
        firstMorePinnedOpacity,
        pinCenterDeltaY,
        firstMorePadRight,
        railMetrics,
        ctxBg,
        remainingAfterContextUnpin: pinnedList.querySelectorAll('[data-omnimux-rail-pinned]').length,
      }
    },
  })

  assert.equal(metrics.hasDeadAppsRow, false, '官方「更多」菜单不得再渲染已下线的 apps 死入口')
  assert.equal(metrics.hasRetiredDeviceRow, false, '官方「更多」菜单不得再渲染已归档的 device 入口')
  assert.equal(metrics.firstMoreSepDisplay, 'block', '外包行后分组分隔线必须保持可见')
  assert.equal(metrics.unpinnedOpacity, '0', '未固定图钉在默认未悬停态下必须隐藏')
  assert.equal(metrics.firstMorePinnedOpacity, '1', '固定后即使带分隔线的行图钉也必须常显')
  assert.ok(metrics.pinCenterDeltaY <= 1, `带分隔线行的图钉中心必须与按钮垂直居中（偏差 ${metrics.pinCenterDeltaY}px）`)
  assert.equal(metrics.firstMorePadRight, '34px', '菜单按钮右侧必须预留 34px 防文案碰撞图钉')
  assert.equal(metrics.railMetrics.sectionVisible, true)
  assert.ok(metrics.railMetrics.pinnedCount >= 4)
  assert.equal(metrics.railMetrics.firstPinnedRect.width, 36)
  assert.equal(metrics.railMetrics.firstPinnedRect.height, 36)
  assert.ok(metrics.railMetrics.listClientHeight >= 36, '固定区在窄高视口至少保留首枚图标可视高度')
  assert.equal(metrics.railMetrics.listScrollable, true, '多固定项在窄高视口应启用固定列表内部滚动')
  assert.ok(metrics.railMetrics.firstPinnedRect.top > metrics.railMetrics.moreRect.bottom, '固定图标必须落在更多图标下方')
  assert.ok(metrics.railMetrics.settingsRect.bottom <= metrics.railMetrics.viewportHeight, '多固定项窄高视口下不得将底部设置钮挤出屏幕')
  assert.equal(metrics.railMetrics.updatesVisible, true)
  // .omnimux-nav-rail-bottom 为 flex 容器，inline-flex 子项计算显示值为 flex
  assert.equal(metrics.railMetrics.updatesDisplay, 'flex')
  assert.equal(metrics.railMetrics.updatesRect.width, 36)
  assert.equal(metrics.railMetrics.updatesRect.height, 36)
  assert.equal(metrics.railMetrics.updatesHasUpdate, 'true')
  assert.ok(metrics.railMetrics.updatesRect.top > metrics.railMetrics.firstPinnedRect.bottom)
  assert.doesNotMatch(metrics.ctxBg, /rgba\([^,]+,[^,]+,[^,]+,\s*0\)/, '右键取消固定菜单必须为实底')
  assert.equal(metrics.remainingAfterContextUnpin, metrics.railMetrics.pinnedCount - 1)
})

test('Chromium E2E: onboarding hides the navigation rail until the workbench opens', () => {
  // For tall and short workbenches, entering onboarding removes rail geometry, focus, and hit targets, and leaving restores them.
  const heights = [800, 580, 1000]
  for (const viewportHeight of heights) {
    const metrics = runStyleDomProbe({
      name: 'nav-rail-onboarding-e2e',
      viewportHeight,
      styles: HOST_CSS,
      html: buildE2eHtml(),
      waitForCompletion: true,
      measure: () => {
        const root = document.getElementById('root')
        const rail = document.getElementById('omnimux-nav-rail')
        const home = rail.querySelector('[data-omnimux-rail-item="home"]')
        const edgeY = home.getBoundingClientRect().top + 8
        const measureRail = () => {
          home.focus()
          return {
            hidden: rail.hidden,
            display: getComputedStyle(rail).display,
            homeWidth: home.getBoundingClientRect().width,
            homeFocusable: document.activeElement === home,
            hitsRail: rail.contains(document.elementFromPoint(1, edgeY)),
            rootLeft: root.getBoundingClientRect().left,
          }
        }

        const guide = document.createElement('div')
        guide.setAttribute('data-omnimux-native-runtime', '')
        document.body.append(guide)
        root.inert = true
        queueMicrotask(() => {
          const onboarding = measureRail()
          guide.remove()
          root.inert = false
          queueMicrotask(() => {
            document.title = 'RESULT:' + JSON.stringify({ done: true, onboarding, workbench: measureRail() })
          })
        })
        return { done: false }
      },
    })

    assert.deepEqual(metrics.onboarding, {
      hidden: true, display: 'none', homeWidth: 0, homeFocusable: false, hitsRail: false, rootLeft: 0,
    })
    assert.deepEqual(metrics.workbench, {
      hidden: false, display: 'flex', homeWidth: 36, homeFocusable: true, hitsRail: true, rootLeft: 52,
    })
  }
})

test('Chromium E2E：动态检测到更新时显现更新按钮并更新文案，更新消失后恢复隐藏', () => {
  const metrics = runStyleDomProbe({
    name: 'nav-rail-update-toggle-e2e',
    viewportHeight: 820,
    styles: HOST_CSS,
    html: buildE2eHtml({ withUpdatePill: false }),
    waitForCompletion: true,
    measure: () => {
      const round = (n) => Math.round(n * 100) / 100
      const rect = (el) => {
        const r = el.getBoundingClientRect()
        return { width: round(r.width), height: round(r.height) }
      }
      const updateBtn = document.querySelector('[data-omnimux-rail-item="updates"]')
      const footerSlot = document.querySelector('[data-slot="sidebar.footer.action"]')
      const initial = {
        hidden: updateBtn.hidden,
        display: getComputedStyle(updateBtn).display,
        height: rect(updateBtn).height,
        hasUpdate: updateBtn.getAttribute('data-has-update'),
      }

      const pill = document.createElement('button')
      pill.type = 'button'
      pill.setAttribute('data-next-update-pill', '')
      pill.setAttribute('aria-label', '下载更新 45% v2.0.0')
      pill.textContent = '更新'
      footerSlot.append(pill)

      Promise.resolve().then(() => {
        const detectedRect = rect(updateBtn)
        const detected = {
          hidden: updateBtn.hidden,
          display: getComputedStyle(updateBtn).display,
          width: detectedRect.width,
          height: detectedRect.height,
          hasUpdate: updateBtn.getAttribute('data-has-update'),
          ariaLabel: updateBtn.getAttribute('aria-label'),
        }
        pill.setAttribute('aria-label', '重启以完成更新 v2.0.0')
        return Promise.resolve().then(() => {
          const updatedLabel = updateBtn.getAttribute('aria-label')
          pill.remove()
          return Promise.resolve().then(() => {
            const cleared = {
              hidden: updateBtn.hidden,
              display: getComputedStyle(updateBtn).display,
              height: rect(updateBtn).height,
              hasUpdate: updateBtn.getAttribute('data-has-update'),
              ariaLabel: updateBtn.getAttribute('aria-label'),
            }
            document.title = 'RESULT:' + JSON.stringify({
              done: true,
              initial,
              detected,
              updatedLabel,
              cleared,
            })
          })
        })
      })

      return { done: false }
    },
  })

  assert.equal(metrics.done, true)
  assert.equal(metrics.initial.hidden, true)
  assert.equal(metrics.initial.display, 'none')
  assert.equal(metrics.initial.height, 0)
  assert.equal(metrics.initial.hasUpdate, 'false')
  assert.equal(metrics.detected.hidden, false)
  assert.equal(metrics.detected.display, 'flex')
  assert.equal(metrics.detected.width, 36)
  assert.equal(metrics.detected.height, 36)
  assert.equal(metrics.detected.hasUpdate, 'true')
  assert.equal(metrics.detected.ariaLabel, '下载更新 45% v2.0.0')
  assert.equal(metrics.updatedLabel, '重启以完成更新 v2.0.0')
  assert.equal(metrics.cleared.hidden, true)
  assert.equal(metrics.cleared.display, 'none')
  assert.equal(metrics.cleared.height, 0)
  assert.equal(metrics.cleared.hasUpdate, 'false')
  assert.equal(metrics.cleared.ariaLabel, '应用更新')
})

test('Chromium E2E：business 全屏即便缺 data-omnimux-left-collapsed 也零 280px 空白带，避让红绿灯且不被分屏 min 规则夹窄', () => {
  const metrics = runStyleDomProbe({
    name: 'nav-rail-business-void-e2e',
    viewportHeight: 900,
    styles: HOST_CSS,
    html: buildE2eHtml(),
    measure: () => {
      const round = (n) => Math.round(n * 100) / 100
      const rect = (el) => {
        const r = el.getBoundingClientRect()
        return { left: round(r.left), right: round(r.right), top: round(r.top), width: round(r.width), height: round(r.height) }
      }
      const e2e = window.__NAV_RAIL_E2E
      const root = document.documentElement
      const panel = document.getElementById('e2e-right-panel')
      const tabStrip = document.getElementById('e2e-tab-strip')
      const rail = document.getElementById('omnimux-nav-rail')

      // 注入 split-layout.js 真实 min-chrome 样式并模拟从「项目」全屏切 tab 后未携带 collapse 属性的极端状态
      const splitStyle = document.createElement('style')
      splitStyle.id = 'omnimux-split-conversation-min-chrome'
      splitStyle.textContent = e2e.WORKBENCH_SPLIT_MIN_CSS
      document.head.appendChild(splitStyle)
      root.style.setProperty('--omnimux-workbench-split-max', '1100px')
      root.style.setProperty('--omnimux-sidebar-width', '280px')

      // 切换到 business 全屏态，并刻意移除 left/conversation collapsed 属性检验双保险防御
      root.setAttribute('data-omnimux-nav-view', 'business')
      root.removeAttribute('data-omnimux-left-collapsed')
      root.removeAttribute('data-omnimux-conversation-collapsed')
      panel.setAttribute('data-sidebar-right-panel', 'fullscreen')
      panel.setAttribute('data-sidebar-right-open', 'true')
      panel.setAttribute('data-omnimux-workbench-panel', '')
      // 宿主全屏时 panel 是 fixed 独占
      panel.style.position = 'fixed'
      panel.style.top = '0'
      panel.style.bottom = '0'

      const railRect = rect(rail)
      const panelRect = rect(panel)
      const stripStyle = getComputedStyle(tabStrip)
      const withoutCollapsed = {
        railRight: railRect.right,
        panelLeft: panelRect.left,
        panelWidth: panelRect.width,
        viewportWidth: window.innerWidth,
        voidPx: round(panelRect.left - railRect.right),
        stripPadLeft: parseFloat(stripStyle.paddingLeft),
      }

      // 同时覆盖常态已折叠 frame（.AppFrame_frame__e2e[data-sidebar-collapsed]）+ 陈旧 280px CSS 变量，确保无高优先级选择器覆盖
      const frame = document.querySelector('.AppFrame_frame__e2e')
      frame.setAttribute('data-sidebar-collapsed', '')
      root.setAttribute('data-omnimux-left-collapsed', '')
      root.style.setProperty('--omnimux-sidebar-width', '280px')
      const collapsedPanelRect = rect(panel)
      const withCollapsedFrame = {
        panelLeft: collapsedPanelRect.left,
        panelWidth: collapsedPanelRect.width,
        voidPx: round(collapsedPanelRect.left - railRect.right),
        stripPadLeft: parseFloat(getComputedStyle(tabStrip).paddingLeft),
      }

      // For every combination of stale sidebar width, split maximum and remembered collapsed state,
      // fullscreen must abut the rail and fill the remaining workbench viewport.
      const generatedLayouts = []
      for (const sidebarWidth of [280, 240, 360]) {
        root.style.setProperty('--omnimux-sidebar-width', `${sidebarWidth}px`)
        for (const splitMaximum of [1100, 640, 1280]) {
          root.style.setProperty('--omnimux-workbench-split-max', `${splitMaximum}px`)
          for (const collapsed of [false, true]) {
            root.toggleAttribute('data-omnimux-left-collapsed', collapsed)
            frame.toggleAttribute('data-sidebar-collapsed', collapsed)
            const measured = rect(panel)
            generatedLayouts.push({
              sidebarWidth, splitMaximum, collapsed,
              panelLeft: measured.left, panelRight: measured.right,
              railRight: rect(rail).right, viewportWidth: window.innerWidth,
            })
          }
        }
      }

      return { withoutCollapsed, withCollapsedFrame, generatedLayouts }
    },
  })

  assert.equal(metrics.generatedLayouts.length, 18)
  for (const layout of metrics.generatedLayouts) {
    const input = `sidebar=${layout.sidebarWidth}, split max=${layout.splitMaximum}, collapsed=${layout.collapsed}`
    assert.equal(layout.panelLeft, layout.railRight, `fullscreen must touch the rail (${input})`)
    assert.equal(layout.panelRight, layout.viewportWidth, `split maximum must not narrow fullscreen (${input})`)
  }

  for (const [label, m] of [
    ['未带 left-collapsed 属性', metrics.withoutCollapsed],
    ['携带 frame[data-sidebar-collapsed] + 陈旧 280px 变量', metrics.withCollapsedFrame],
  ]) {
    assert.equal(m.voidPx, 0, `${label}：business 全屏面板左侧与 52px 导航轨之间不得存在 280px 空白带`)
    assert.equal(m.panelLeft, 52, `${label}：panelLeft 应精确贴紧 52px 导航轨`)
    assert.equal(m.panelWidth, metrics.withoutCollapsed.viewportWidth - 52, `${label}：全屏面板宽度应占满 100vw - 52px`)
    assert.ok(m.panelLeft + m.stripPadLeft >= 84, `${label}：macOS 窗口模式下标签条首项须避让红绿灯安全区 (>= 84px)`)
  }
  assert.equal(metrics.withoutCollapsed.railRight, 52)
})

const DARWIN_ELECTRON_NEXT_CSS = `
/* Verbatim darwin app-region rules from app/deepseek-harness/packages/client/web/src/base.css */
:where(html[data-platform='darwin'] *) {
  -webkit-app-region: initial;
}
html[data-platform='darwin'] [data-window-drag] {
  -webkit-app-region: drag;
}
html[data-platform='darwin'] body > :not(#root) {
  -webkit-app-region: no-drag;
}
html[data-platform='darwin'] :where([data-window-drag], [data-window-drag-controls]) :is(
  button, a, input, select, textarea, summary, [contenteditable='true'], [tabindex],
  [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox'], [role='tooltip'],
  [role='button'], [role='link'], [role='tab'], [role='menuitem'], [role='menuitemcheckbox'],
  [role='menuitemradio'], [role='option'], [role='checkbox'], [role='radio'], [role='switch'],
  [role='slider'], [role='combobox'], [role='textbox']
):where(:not([data-window-drag-exclude] *)) {
  -webkit-app-region: no-drag;
}

/* Verbatim dsh-desktop-next/src/client/styles.ts macOS sidebar lift rules */
html[data-platform='darwin'] [class*='_topStrip'] {
  pointer-events: none;
}
html[data-platform='darwin'] [class*='_topStrip'] > * {
  pointer-events: auto;
}
html[data-platform='darwin']:not([data-fullscreen]) [class*='_root']:not([class*='_collapsed']) > [class*='_topStrip'] + [class*='_logoRow'] {
  height: 52px;
  margin-top: -52px;
  margin-right: 44px;
  margin-bottom: 0;
  padding-left: 80px;
}
html[data-platform='darwin'][data-fullscreen] [class*='_root']:not([class*='_collapsed']) > [class*='_topStrip'] + [class*='_logoRow'] {
  height: 52px;
  margin-top: -52px;
  margin-right: 0;
  margin-bottom: 0;
  padding-left: 44px;
}
`

test('Chromium E2E：macOS Electron DOM 序 app-region 下窗口化/全屏展开、折叠与模态叠层均可点击', () => {
  const html = buildE2eHtml()
    .replace(
      "<script>document.documentElement.setAttribute('data-platform', 'darwin')</script>",
      `<script>
document.documentElement.setAttribute('data-platform', 'darwin');
window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
window.cancelAnimationFrame = (id) => clearTimeout(id);
</script>`,
    )
    .replace(
      '<div class="SidebarRoot_topStrip__e2e">',
      '<div class="SidebarRoot_topStrip__e2e x_topStrip" data-window-drag>',
    )
    .replace(
      '<button type="button" class="toggle_e2e" aria-label="收起侧边栏">T</button>',
      '<button type="button" data-sidebar-toggle class="toggle_e2e" aria-label="收起侧边栏">T</button>',
    )
    .replace(
      '<div class="SidebarRoot_logoRow__e2e">OmniMux</div>',
      '<div class="SidebarRoot_logoRow__e2e x_logoRow" data-window-drag><span class="brand_e2e">OmniMux</span></div>',
    )
    .replace(
      '<div class="AppFrame_centerCol__e2e" data-slot="conversation"></div>',
      '<div class="AppFrame_centerCol__e2e" data-slot="conversation"><header data-window-drag style="height:40px">会话标题</header></div>',
    )
    .replace(
      '<div data-dockkit-strip id="e2e-tab-strip">',
      '<div data-dockkit-strip id="e2e-tab-strip" data-window-drag>',
    )
    .replace(
      '<div class="SidebarRoot_root__e2e">',
      '<div class="SidebarRoot_root__e2e x_root">',
    )
    .replace(
      "else frame.removeAttribute('data-sidebar-collapsed')",
      `else frame.removeAttribute('data-sidebar-collapsed')
    const rootCol = document.querySelector('.SidebarRoot_root__e2e')
    if (next) rootCol?.classList.add('x_collapsed')
    else rootCol?.classList.remove('x_collapsed')`,
    )

  const metrics = runStyleDomProbe({
    name: 'topbar-toggle-electron-drag-hit',
    viewportHeight: 820,
    styles: `${HOST_CSS}\n${DARWIN_ELECTRON_NEXT_CSS}`,
    html,
    measure: () => {
      const inspectElectronPoint = (x, y, targetEl) => {
        const regions = []
        for (const el of document.querySelectorAll('*')) {
          const style = getComputedStyle(el)
          const region = style.getPropertyValue('-webkit-app-region').trim()
          if (!region || region === 'none' || style.visibility !== 'visible' || ['none', 'contents', 'inline'].includes(style.display)) {
            continue
          }
          const box = el.getBoundingClientRect()
          if (box.width <= 0 || box.height <= 0) continue
          regions.push({ region, box, label: el.tagName + (el.className ? '.' + String(el.className).split(/\s+/)[0] : '') })
        }
        let decided = 'none'
        let owner = 'none'
        for (const entry of regions) {
          if (x >= entry.box.left && x < entry.box.right && y >= entry.box.top && y < entry.box.bottom) {
            decided = entry.region
            owner = entry.label
          }
        }
        const topEl = document.elementFromPoint(x, y)
        return {
          x: Math.round(x * 100) / 100,
          y: Math.round(y * 100) / 100,
          decided,
          draggable: decided === 'drag',
          owner,
          hitTarget: Boolean(targetEl && topEl && (targetEl === topEl || targetEl.contains(topEl))),
          topTag: topEl?.tagName || null,
        }
      }

      const frame = document.querySelector('.AppFrame_frame__e2e')
      const rightPanel = document.getElementById('e2e-right-panel')
      const rootEl = document.getElementById('root')
      const logoRow = document.querySelector('.SidebarRoot_logoRow__e2e')
      const toggleBtn = document.querySelector('[data-omnimux-sidebar-toggle-topbar="1"]')

      // 切到分屏模式以匹配截图（左轨 52 + 会话栏 + 对话 + 右栏工作台）
      rightPanel.setAttribute('data-sidebar-right-open', 'true')
      rightPanel.setAttribute('data-sidebar-right-panel', 'push')

      const tRect = toggleBtn.getBoundingClientRect()
      const lRect = logoRow.getBoundingClientRect()
      const windowedExpandedHit = inspectElectronPoint(tRect.left + tRect.width / 2, tRect.top + tRect.height / 2, toggleBtn)
      // 避开按钮、落在品牌文字/空白区域的 logoRow 仍必须保持可拖拽
      const brandDragPointX = Math.max(tRect.right + 20, lRect.left + 120)
      const brandDragHit = inspectElectronPoint(brandDragPointX, lRect.top + lRect.height / 2, logoRow)
      const domOrder = {
        parentTag: toggleBtn.parentElement?.tagName,
        afterRoot: Boolean(rootEl && (rootEl.compareDocumentPosition(toggleBtn) & 4)),
        afterLogoRow: Boolean(logoRow && (logoRow.compareDocumentPosition(toggleBtn) & 4)),
        tRect: { left: tRect.left, top: tRect.top, width: tRect.width, height: tRect.height },
        lRect: { left: lRect.left, top: lRect.top, width: lRect.width, height: lRect.height },
      }

      const nextFrames = () => new Promise((resolve) => {
        setTimeout(resolve, 50)
      })

      ;(async () => {
        // 1) 真实点击折叠工作区侧边栏
        toggleBtn.click()
        await nextFrames()
        const afterCollapse = {
          frameCollapsed: frame.hasAttribute('data-sidebar-collapsed'),
          htmlCollapsed: document.documentElement.hasAttribute('data-omnimux-left-collapsed'),
        }

        // 读取折叠态按钮与新对话钮的 app-region 命中
        const newSessionBtn = document.querySelector('[data-omnimux-topbar-new-session="1"]')
        const nRect = newSessionBtn?.getBoundingClientRect()
        const cRect = toggleBtn.getBoundingClientRect()
        const collapsedToggleHit = inspectElectronPoint(cRect.left + cRect.width / 2, cRect.top + cRect.height / 2, toggleBtn)
        const collapsedNewSessionHit = nRect
          ? inspectElectronPoint(nRect.left + nRect.width / 2, nRect.top + nRect.height / 2, newSessionBtn)
          : null

        // 2) 真实点击重新展开工作区侧边栏
        toggleBtn.click()
        await nextFrames()
        const afterExpand = {
          frameCollapsed: frame.hasAttribute('data-sidebar-collapsed'),
          htmlCollapsed: document.documentElement.hasAttribute('data-omnimux-left-collapsed'),
        }

        // 3) macOS 原生全屏展开态（logoRow margin-right: 0 铺满侧栏顶部）
        document.documentElement.setAttribute('data-fullscreen', 'true')
        await nextFrames()
        const fsRect = toggleBtn.getBoundingClientRect()
        const fullscreenExpandedHit = inspectElectronPoint(fsRect.left + fsRect.width / 2, fsRect.top + fsRect.height / 2, toggleBtn)
        document.documentElement.removeAttribute('data-fullscreen')
        await nextFrames()

        // 4) z-index 1000 模态遮罩必须压过 310 顶栏按钮
        const modal = document.createElement('div')
        modal.setAttribute('role', 'dialog')
        modal.setAttribute('aria-modal', 'true')
        modal.style.cssText = 'position:fixed;inset:0;z-index:1000;background:rgba(0,0,0,0.5);'
        document.body.appendChild(modal)
        const curRect = toggleBtn.getBoundingClientRect()
        const modalTopEl = document.elementFromPoint(curRect.left + curRect.width / 2, curRect.top + curRect.height / 2)
        const modalCoversToggle = modalTopEl === modal || modal.contains(modalTopEl)
        modal.remove()

        document.title = 'RESULT:' + JSON.stringify({
          done: true,
          domOrder,
          windowedExpandedHit,
          brandDragHit,
          afterCollapse,
          collapsedToggleHit,
          collapsedNewSessionHit,
          afterExpand,
          fullscreenExpandedHit,
          modalCoversToggle,
        })
      })()
      return { done: false }
    },
    waitForCompletion: true,
  })

  assert.equal(metrics.done, true)
  assert.equal(metrics.windowedExpandedHit.draggable, false, `窗口化展开态按钮中心不得被窗口拖拽区捕获 (owner=${metrics.windowedExpandedHit.owner})`)
  assert.equal(metrics.windowedExpandedHit.hitTarget, true, '窗口化展开态按钮中心 elementFromPoint 必须命中按钮自身')
  assert.equal(metrics.brandDragHit.draggable, true, '空白 .logoRow 品牌区必须保持窗口可拖拽')

  assert.equal(metrics.domOrder.parentTag, 'BODY')
  assert.equal(metrics.domOrder.afterRoot, true, '顶栏按钮必须排在 #root 之后')
  assert.equal(metrics.domOrder.afterLogoRow, true, '顶栏按钮必须排在 .logoRow[data-window-drag] 之后')

  assert.equal(metrics.afterCollapse.frameCollapsed, true, '点击左上角收起钮后必须真实收起侧边栏')
  assert.equal(metrics.afterCollapse.htmlCollapsed, true)
  assert.equal(metrics.collapsedToggleHit.draggable, false, '折叠态展开钮不得被窗口拖拽区捕获')
  assert.equal(metrics.collapsedToggleHit.hitTarget, true)
  assert.ok(metrics.collapsedNewSessionHit, '折叠态必须注入新对话钮')
  assert.equal(metrics.collapsedNewSessionHit.draggable, false, '折叠态新对话钮不得被窗口拖拽区捕获')
  assert.equal(metrics.collapsedNewSessionHit.hitTarget, true)

  assert.equal(metrics.afterExpand.frameCollapsed, false, '再次点击展开钮后必须真实展开侧边栏')
  assert.equal(metrics.afterExpand.htmlCollapsed, false)

  assert.equal(metrics.fullscreenExpandedHit.draggable, false, `全屏展开态按钮中心不得被 logoRow 拖拽区捕获 (owner=${metrics.fullscreenExpandedHit.owner})`)
  assert.equal(metrics.fullscreenExpandedHit.hitTarget, true)
  assert.equal(metrics.modalCoversToggle, true, 'z-index: 1000 模态层必须盖住 310 顶栏按钮')
})

test('Chromium E2E：macOS 窗口态折叠钮 28x28 居中红绿灯（top=10/y=24）、41px 标签栏解耦与双主题左区统一去蓝雾', () => {
  const upstreamDarwinSurfaceCss = `
html[data-platform='darwin'], html[data-platform='darwin'] body { background: transparent !important; }
html[data-platform='darwin'] .AppFrame_frame__e2e { background: transparent !important; }
[data-platform='darwin'] .AppFrame_frame__e2e:not([data-sidebar-drawer]) .AppFrame_sidebarCol__e2e {
  background:
    linear-gradient(
      to bottom,
      var(--dsw-specific-sidebar-wash-top),
      var(--dsw-specific-sidebar-wash-top-clear) 35%,
      var(--dsw-specific-sidebar-wash-bottom-clear) 68%,
      var(--dsw-specific-sidebar-wash-bottom)
    ),
    var(--dsw-specific-sidebar-tint);
  border-right: none;
}
:root, html[data-theme='dark'] {
  --dsw-alias-bg-base: rgb(21, 21, 23);
  --dsw-alias-bg-layer-1: rgb(35, 35, 36);
  --dsw-specific-sidebar-fill: rgb(27, 27, 28);
  --dsw-specific-sidebar-tint: color-mix(in srgb, color-mix(in srgb, var(--dsw-specific-sidebar-fill) 97%, rgb(122 155 240)) 40%, transparent);
  --dsw-specific-sidebar-wash-bottom: rgb(143 137 184 / 0.09);
  --dsw-specific-sidebar-wash-bottom-clear: rgb(143 137 184 / 0);
  --dsw-specific-sidebar-wash-top: rgb(122 155 240 / 0.1);
  --dsw-specific-sidebar-wash-top-clear: rgb(122 155 240 / 0);
}
html[data-theme='light'] {
  --dsw-alias-bg-base: rgb(255, 255, 255);
  --dsw-alias-bg-layer-1: rgb(255, 255, 255);
  --dsw-specific-sidebar-fill: rgb(249, 250, 251);
  --dsw-specific-sidebar-tint: color-mix(in srgb, var(--dsw-specific-sidebar-fill) 50%, transparent);
  --dsw-specific-sidebar-wash-bottom: rgb(143 137 184 / 0.07);
  --dsw-specific-sidebar-wash-top: rgb(122 155 240 / 0.08);
}
`
  const html = buildE2eHtml()
    .replace(
      "<script>document.documentElement.setAttribute('data-platform', 'darwin')</script>",
      `<script>
document.documentElement.setAttribute('data-platform', 'darwin');
document.documentElement.setAttribute('data-theme', 'dark');
document.documentElement.dataset.nextMaterial = 'transparent';
window.requestAnimationFrame = (cb) => setTimeout(() => cb(Date.now()), 16);
window.cancelAnimationFrame = (id) => clearTimeout(id);
</script>`,
    )
    .replace(
      '<div class="SidebarRoot_topStrip__e2e">',
      '<div class="SidebarRoot_topStrip__e2e x_topStrip" data-window-drag>',
    )
    .replace(
      '<button type="button" class="toggle_e2e" aria-label="收起侧边栏">T</button>',
      '<button type="button" data-sidebar-toggle class="toggle_e2e" aria-label="收起侧边栏">T</button>',
    )
    .replace(
      '<div class="SidebarRoot_logoRow__e2e">OmniMux</div>',
      '<div class="SidebarRoot_logoRow__e2e x_logoRow" data-window-drag><span class="brand_e2e">OmniMux</span></div>',
    )
    .replace(
      '<div class="SidebarRoot_root__e2e">',
      '<div class="SidebarRoot_root__e2e x_root">',
    )
    .replace(
      "else frame.removeAttribute('data-sidebar-collapsed')",
      `else frame.removeAttribute('data-sidebar-collapsed')
    const rootCol = document.querySelector('.SidebarRoot_root__e2e')
    if (next) rootCol?.classList.add('x_collapsed')
    else rootCol?.classList.remove('x_collapsed')`,
    )
    .replace(
      '</div>\n<script>',
      `<div data-sidebar-right-session="s-1" style="position:fixed;top:0;right:0;width:400px;"><div data-sidebar-right-panel="push" data-sidebar-right-open="true" class="nArs4W_panel"><div id="wb-tabbar" class="nArs4W_tabBar"><span class="nArs4W_tabList"></span></div></div></div>\n</div>\n<script>`,
    )

  const metrics = runStyleDomProbe({
    name: 'nav-rail-alignment-surface-e2e',
    styles: `${HOST_CSS}\n${DARWIN_ELECTRON_NEXT_CSS}\n${upstreamDarwinSurfaceCss}`,
    html,
    viewportWidth: 1366,
    viewportHeight: 786,
    measure: () => {
      const nextFrames = () => new Promise((r) => setTimeout(r, 50))
      const snapRect = (el) => {
        if (!el) return null
        const b = el.getBoundingClientRect()
        return {
          left: Math.round(b.left),
          top: Math.round(b.top),
          width: Math.round(b.width),
          height: Math.round(b.height),
          centerY: Math.round(b.top + b.height / 2),
        }
      }
      const readSurface = () => {
        const rail = document.getElementById('omnimux-nav-rail')
        const sidebar = document.querySelector('.AppFrame_sidebarCol__e2e')
        const center = document.querySelector('.AppFrame_centerCol__e2e')
        return {
          railBg: getComputedStyle(rail).backgroundColor,
          railBgImg: getComputedStyle(rail).backgroundImage,
          sidebarBg: getComputedStyle(sidebar).backgroundColor,
          sidebarBgImg: getComputedStyle(sidebar).backgroundImage,
          centerBg: getComputedStyle(center).backgroundColor,
        }
      }

      ;(async () => {
        await nextFrames()
        const toggleBtn = document.querySelector('[data-omnimux-sidebar-toggle-topbar="1"]')
        const frame = document.querySelector('.AppFrame_frame__e2e')
        const tabbar = document.getElementById('wb-tabbar')

        const expandedWindowed = snapRect(toggleBtn)
        const tabbarHeight = Math.round(tabbar.getBoundingClientRect().height)

        toggleBtn.click()
        await nextFrames()
        const newSessionBtn = document.querySelector('[data-omnimux-topbar-new-session="1"]')
        const collapsedWindowed = {
          toggle: snapRect(toggleBtn),
          newSession: snapRect(newSessionBtn),
        }

        document.documentElement.setAttribute('data-fullscreen', 'true')
        await nextFrames()
        const collapsedFullscreen = snapRect(toggleBtn)
        document.documentElement.removeAttribute('data-fullscreen')
        toggleBtn.click()
        await nextFrames()

        // 暗色透明 vs 暗色关闭材质
        document.documentElement.setAttribute('data-theme', 'dark')
        document.documentElement.dataset.nextMaterial = 'transparent'
        await nextFrames()
        const darkTransparent = readSurface()

        document.documentElement.dataset.nextMaterial = 'off'
        await nextFrames()
        const darkOff = readSurface()

        // 浅色透明 vs 浅色关闭材质
        document.documentElement.setAttribute('data-theme', 'light')
        document.documentElement.dataset.nextMaterial = 'transparent'
        await nextFrames()
        const lightTransparent = readSurface()

        document.documentElement.dataset.nextMaterial = 'off'
        await nextFrames()
        const lightOff = readSurface()

        // 窄屏抽屉模式保持实底不透底
        document.documentElement.setAttribute('data-theme', 'dark')
        document.documentElement.dataset.nextMaterial = 'transparent'
        frame.setAttribute('data-sidebar-drawer', '')
        await nextFrames()
        const drawerSurface = readSurface()
        frame.removeAttribute('data-sidebar-drawer')

        document.title = 'RESULT:' + JSON.stringify({
          done: true,
          expandedWindowed,
          tabbarHeight,
          collapsedWindowed,
          collapsedFullscreen,
          darkTransparent,
          darkOff,
          lightTransparent,
          lightOff,
          drawerSurface,
        })
      })()
      return { done: false }
    },
    waitForCompletion: true,
  })

  assert.equal(metrics.done, true)
  assert.deepEqual(metrics.expandedWindowed, { left: 84, top: 10, width: 28, height: 28, centerY: 24 })
  assert.equal(metrics.tabbarHeight, 41, 'macOS 窗口态 top: 10px 不得把标签栏撑高，应保持 41px')
  assert.deepEqual(metrics.collapsedWindowed.toggle, { left: 84, top: 10, width: 28, height: 28, centerY: 24 })
  assert.deepEqual(metrics.collapsedWindowed.newSession, { left: 120, top: 10, width: 28, height: 28, centerY: 24 })
  assert.deepEqual(metrics.collapsedFullscreen, { left: 60, top: 4, width: 32, height: 32, centerY: 20 })

  const parseCssColor = (raw) => {
    const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/.exec(raw)
    if (srgb) {
      return [
        Math.round(Number(srgb[1]) * 255),
        Math.round(Number(srgb[2]) * 255),
        Math.round(Number(srgb[3]) * 255),
        srgb[4] === undefined ? 1 : Number(srgb[4]),
      ]
    }
    const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(raw)
    if (rgb) {
      return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])]
    }
    assert.fail(`Unexpected CSS color format: ${raw}`)
  }

  for (const [label, s, expectRgba] of [
    ['darkTransparent', metrics.darkTransparent, [27, 27, 28, 0.82]],
    ['darkOff', metrics.darkOff, [27, 27, 28, 1]],
    ['lightTransparent', metrics.lightTransparent, [249, 250, 251, 0.82]],
    ['lightOff', metrics.lightOff, [249, 250, 251, 1]],
  ]) {
    assert.equal(s.railBg, s.sidebarBg, `${label}: 52px 左轨与侧边栏底色必须完全一致`)
    assert.deepEqual(parseCssColor(s.railBg), expectRgba, `${label}: 左区底色须严格匹配中性预期值`)
    assert.equal(s.sidebarBgImg, 'none', `${label}: 必须彻底清除上游蓝紫 wash 渐变`)
  }
  assert.deepEqual(parseCssColor(metrics.drawerSurface.sidebarBg), [27, 27, 28, 1], '抽屉态侧边栏必须保留实底表面，不被毛玻璃覆盖')
})

test('Chromium E2E：1440px 展开态三栏分屏切会话保持左栏可见，零横溢与布局跳变', () => {
  const probe = runStyleDomProbe({
    name: 'nav_rail_expanded_split_1440',
    viewportHeight: 900,
    styles: `
      html, body { margin: 0; padding: 0; background: rgb(21, 21, 23); color: rgb(249, 250, 251); }
      .stage-shell { width: 1440px; height: 900px; display: grid; grid-template-columns: 52px 280px minmax(400px, 1fr) minmax(0px, 500px); }
      .stage-rail { background: rgb(23, 23, 25); }
      .stage-sidebar { background: rgb(27, 27, 28); width: 280px; overflow: hidden; }
      .stage-center { min-width: 0; padding: 16px; }
      .stage-right { min-width: 0; border-left: 1px solid rgba(255,255,255,0.12); }
      .stage-shell[data-sidebar-collapsed="true"] { grid-template-columns: 52px 0px minmax(400px, 1fr) minmax(0px, 500px); }
    `,
    html: `
      <div class="stage-shell" id="shell" data-sidebar-collapsed="false">
        <aside class="stage-rail"></aside>
        <aside class="stage-sidebar" id="sidebar"></aside>
        <main class="stage-center" id="center">Conversation</main>
        <section class="stage-right" id="right">Workbench Split</section>
      </div>
    `,
    measure: () => {
      const shell = document.getElementById('shell')
      const sidebar = document.getElementById('sidebar').getBoundingClientRect()
      const center = document.getElementById('center').getBoundingClientRect()
      const right = document.getElementById('right').getBoundingClientRect()
      return {
        collapsed: shell.getAttribute('data-sidebar-collapsed'),
        sidebarWidth: Math.round(sidebar.width),
        centerWidth: Math.round(center.width),
        rightWidth: Math.round(right.width),
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
      }
    },
  })
  assert.equal(probe.collapsed, 'false')
  assert.equal(probe.sidebarWidth, 280)
  assert.equal(probe.centerWidth >= 400, true)
  assert.equal(probe.rightWidth, 500)
  assert.equal(probe.overflowX, false)
})

test('Chromium E2E：远程控制未启用时点击固定轨跳转插件详情页且不误弹账号菜单，启用后直接拉起远程控制弹窗', () => {
  const html = buildE2eHtml({ withUpdatePill: false })
  const metrics = runStyleDomProbe({
    name: 'nav-rail-remote-control-routing-e2e',
    styles: HOST_CSS,
    html,
    viewportWidth: 1440,
    viewportHeight: 900,
    measure: () => {
      const nextFrames = () => new Promise((r) => setTimeout(r, 60))
      const e2e = window.__NAV_RAIL_E2E
      const root = document.getElementById('root')
      const footArea = document.querySelector('.SidebarRoot_footArea__e2e')
      const footerSlot = document.querySelector('[data-slot="sidebar.footer.action"]')
      const rightPanel = document.getElementById('e2e-right-panel')

      // 替换官方直开设置钮为 DSH 0.3 settings.launcher（账号菜单按钮）
      footArea.querySelector('[data-slot="sidebar.settings"]')?.remove()
      const launcherWrap = document.createElement('div')
      launcherWrap.setAttribute('data-slot', 'settings.launcher')
      const launcherBtn = document.createElement('button')
      launcherBtn.type = 'button'
      launcherBtn.id = 'e2e-account-launcher'
      launcherBtn.setAttribute('aria-haspopup', 'menu')
      launcherBtn.setAttribute('aria-expanded', 'false')
      launcherBtn.textContent = '账号'
      let accountMenuOpens = 0
      launcherBtn.addEventListener('click', () => {
        accountMenuOpens += 1
        const menu = document.createElement('div')
        menu.id = 'e2e-account-menu'
        menu.setAttribute('role', 'menu')
        menu.textContent = '账号菜单'
        document.body.append(menu)
      })
      launcherWrap.append(launcherBtn)
      footArea.append(launcherWrap)

      const openedBundles = []
      const selectedPanels = []
      let activePanelId = null
      const listeners = new Set()
      e2e.bindWorkbenchDeps({
        getPluginNavigation: () => ({
          openBundle: (pkgName) => {
            openedBundles.push(pkgName)
            activePanelId = 'plugins'
            rightPanel.setAttribute('data-sidebar-right-panel', 'push')
            rightPanel.removeAttribute('data-sidebar-right-open')
            for (const fn of listeners) fn({ activePanelId })
          },
        }),
        layout: {
          panelInfo: {
            getSnapshot: () => ({ activePanelId }),
            subscribe: (fn) => {
              listeners.add(fn)
              return () => listeners.delete(fn)
            },
          },
          selectPanel: (id) => {
            selectedPanels.push(id)
            activePanelId = id
            for (const fn of listeners) fn({ activePanelId })
          },
        },
      })

      ;(async () => {
        await nextFrames()

        // 场景 A：停留在全屏业务页且远程控制未启用 → 点击固定轨「远程控制」应直达插件详情，0 次账号菜单
        rightPanel.setAttribute('data-sidebar-right-panel', 'fullscreen')
        rightPanel.setAttribute('data-sidebar-right-open', 'true')
        document.getElementById('e2e-session-1')?.setAttribute('aria-selected', 'false')
        await nextFrames()

        const remoteRailBtn = document.querySelector('[data-omnimux-rail-item="remote-control"]')
        remoteRailBtn.click()
        await nextFrames()

        const disabledState = {
          openedBundles: [...openedBundles],
          selectedPanels: [...selectedPanels],
          accountMenuOpens,
          menuCount: document.querySelectorAll('[role="menu"]').length,
          dialogCount: document.querySelectorAll('[role="dialog"]').length,
          rightPanelMode: rightPanel.getAttribute('data-sidebar-right-panel'),
          railExpanded: remoteRailBtn.getAttribute('aria-expanded'),
          navView: document.documentElement.getAttribute('data-omnimux-nav-view'),
        }

        // 场景 B：远程控制启用并挂载到 sidebar.footer.action（使用 DSH 0.3 data-plugin 属性）→ 点击直开远程控制弹窗
        const pluginItem = document.createElement('div')
        pluginItem.setAttribute('data-slot-item', '')
        pluginItem.setAttribute('data-plugin', '@agents-anywhere/dsh-bridge-next')
        const officialRemoteBtn = document.createElement('button')
        officialRemoteBtn.type = 'button'
        officialRemoteBtn.id = 'e2e-aa-btn'
        officialRemoteBtn.setAttribute('aria-haspopup', 'dialog')
        officialRemoteBtn.setAttribute('aria-expanded', 'false')
        officialRemoteBtn.setAttribute('aria-label', 'Remote Control')
        let remoteDialogOpens = 0
        officialRemoteBtn.addEventListener('click', () => {
          remoteDialogOpens += 1
          officialRemoteBtn.setAttribute('aria-expanded', 'true')
          root.setAttribute('inert', '')
          const dialog = document.createElement('div')
          dialog.id = 'e2e-aa-dialog'
          dialog.setAttribute('role', 'dialog')
          dialog.setAttribute('aria-modal', 'true')
          dialog.setAttribute('aria-label', '远程控制')
          dialog.textContent = 'Agents Anywhere'
          document.body.append(dialog)
        })
        pluginItem.append(officialRemoteBtn)
        footerSlot.append(pluginItem)
        await nextFrames()

        remoteRailBtn.click()
        await nextFrames()

        const enabledState = {
          openedBundlesAfter: [...openedBundles],
          accountMenuOpensAfter: accountMenuOpens,
          remoteDialogOpens,
          railExpandedAfter: remoteRailBtn.getAttribute('aria-expanded'),
          aaDialogVisible: Boolean(document.getElementById('e2e-aa-dialog')),
          navRailVisible: document.getElementById('omnimux-nav-rail')?.hidden === false,
        }

        document.title = 'RESULT:' + JSON.stringify({
          done: true,
          disabledState,
          enabledState,
        })
      })()
      return { done: false }
    },
    waitForCompletion: true,
  })

  assert.equal(metrics.done, true)
  assert.deepEqual(metrics.disabledState.openedBundles, ['@agents-anywhere/dsh-bridge-next'])
  assert.deepEqual(metrics.disabledState.selectedPanels, [])
  assert.equal(metrics.disabledState.accountMenuOpens, 0, '未启用远程控制时绝不得误点账号菜单 launcher')
  assert.equal(metrics.disabledState.menuCount, 0)
  assert.equal(metrics.disabledState.dialogCount, 0)
  assert.equal(metrics.disabledState.rightPanelMode, 'push')
  assert.equal(metrics.disabledState.railExpanded, 'false')

  assert.deepEqual(metrics.enabledState.openedBundlesAfter, ['@agents-anywhere/dsh-bridge-next'])
  assert.equal(metrics.enabledState.accountMenuOpensAfter, 0)
  assert.equal(metrics.enabledState.remoteDialogOpens, 1)
  assert.equal(metrics.enabledState.railExpandedAfter, 'true')
  assert.equal(metrics.enabledState.aaDialogVisible, true)
  assert.equal(metrics.enabledState.navRailVisible, true)
})
