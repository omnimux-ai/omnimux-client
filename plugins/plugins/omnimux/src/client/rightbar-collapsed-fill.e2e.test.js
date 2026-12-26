import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * 真实 Chromium 端到端回归：全屏创作画布切回首页（及直接折叠全屏、多会话隐藏）时，
 * 验证内联铺满宽度立即释放、收起态停靠区显式 visibility:visible 节点不穿透、
 * 收起态全屏面板无残留左边界细线、独立浮窗不受影响、重新展开恢复可见。
 *
 * 直接打包生产模块 `rightbar-collapsed-fill.js` 与 `sidebar-toggle-topbar.js`，
 * 并还原 DSH 0.3.0-rc.5 `SidebarRight.module.css` 与 `AppFrame.module.css` 的真实盒模型与变换规则。
 */

const HERE = dirname(fileURLToPath(import.meta.url))

const RUNTIME_BUNDLE = esbuild.buildSync({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import {
        COLLAPSED_ATTR,
        FILL_MARK_ATTR,
        syncCollapsedPanelFill,
        releaseCollapsedPanelFill,
      } from './rightbar-collapsed-fill.js'
      import { syncNativeRightbarControls } from './sidebar-toggle-topbar.js'
      window.__BLEED_RUNTIME = {
        COLLAPSED_ATTR,
        FILL_MARK_ATTR,
        syncCollapsedPanelFill,
        releaseCollapsedPanelFill,
        syncNativeRightbarControls,
      }
    `,
    resolveDir: HERE,
    loader: 'js',
  },
  bundle: true,
  write: false,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  logLevel: 'silent',
}).outputFiles[0].text

/**
 * 精确镜像 DSH 0.3.0-rc.5 `AppFrame.module.css` 与 `SidebarRight.module.css` 的布局、裁剪与隐藏规则，
 * 同时显式还原宿主默认 `content-box`，防止 `style-dom-probe.mjs` 全局 reset 掩盖盒模型差异。
 */
const HOST_RC5_RIGHTBAR_CSS = `
:where([class*="frame"], [class*="frame"] *) {
  box-sizing: content-box;
}
:root {
  --omnimux-nav-rail-width: 52px;
  --omnimux-sidebar-width: 280px;
  --dsw-alias-border-l4: rgba(255, 255, 255, 0.24);
  --dsw-alias-bg-base: #141416;
  --ds-transition-duration-slow: 0ms;
  --ds-ease-in-out: ease;
}
html[data-theme="light"] {
  --dsw-alias-border-l4: rgba(15, 23, 42, 0.22);
  --dsw-alias-bg-base: #f8fafc;
}
html, body {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}
@property --dsh-sidebar-right-panel-width {
  syntax: '<length>';
  inherits: false;
  initial-value: 0px;
}
.AppFrame_frame__rc5 {
  position: relative;
  display: grid;
  grid-template-columns: 280px minmax(0px, 1fr) 0px;
  height: 900px;
  margin-left: var(--omnimux-nav-rail-width, 52px);
  width: calc(var(--qa-viewport-width, 1600px) - var(--omnimux-nav-rail-width, 52px));
  overflow: hidden;
}
.AppFrame_sidebarCol__rc5 {
  grid-column: 1;
  min-width: 0;
  overflow: hidden;
}
.AppFrame_centerCol__rc5 {
  grid-column: 2;
  min-width: 0;
  overflow: hidden;
  background: var(--dsw-alias-bg-base);
}
.AppFrame_rightbarCol__rc5 {
  grid-column: 3;
  position: relative;
  min-width: 0;
  overflow: visible;
}
.Tf3VAG_session {
  display: contents;
}
.Tf3VAG_session[hidden] {
  display: none;
}
.Tf3VAG_panel {
  width: var(--dsh-sidebar-right-panel-width);
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: clip;
  pointer-events: none;
}
.Tf3VAG_panel:not([data-sidebar-right-open]) {
  --dsh-sidebar-width: var(--dsh-sidebar-right-panel-width);
}
.Tf3VAG_panel [data-dockkit-host="dock"] {
  transform: translateX(var(--dsh-sidebar-width));
  visibility: hidden;
  width: 100%;
  height: 100%;
  position: relative;
}
.Tf3VAG_panel[data-sidebar-right-open] [data-dockkit-host="dock"] {
  transform: none;
  visibility: visible;
}
.Tf3VAG_panel [data-dockkit-float] {
  position: fixed;
  top: 40px;
  left: 80px;
  width: 120px;
  height: 80px;
  visibility: visible;
}
.react-flow__node {
  position: absolute;
  left: 458px;
  top: 155px;
  width: 120px;
  height: 180px;
}
.wf-handle__plus {
  position: absolute;
  left: 480px;
  top: 180px;
  width: 24px;
  height: 24px;
  visibility: visible;
}
.wf-slot-wells svg {
  display: block;
  width: 20px;
  height: 20px;
  visibility: visible;
}
.omnimux-inspiration-card-overlay {
  position: absolute;
  left: 480px;
  top: 220px;
  width: 60px;
  height: 30px;
  visibility: visible;
}
`

function runScenarioProbe({ name, theme, viewportWidth, normalRightbarWidth }) {
  return runStyleDomProbe({
    name,
    viewportHeight: 900,
    styles: HOST_RC5_RIGHTBAR_CSS,
    html: `
      <div class="AppFrame_frame__rc5" style="--qa-viewport-width:${viewportWidth}px">
        <div class="AppFrame_sidebarCol__rc5"></div>
        <div class="AppFrame_centerCol__rc5" id="center-col"></div>
        <div class="AppFrame_rightbarCol__rc5">
          <div class="Tf3VAG_session" data-sidebar-right-session="session-a">
            <div class="Tf3VAG_panel" id="panel-a" data-sidebar-right-panel="fullscreen" data-sidebar-right-open
                 style="--dsh-sidebar-right-panel-width: calc(100vw + 1px)">
              <div data-dockkit-host="dock" id="dock-a">
                <div class="react-flow__node" id="rf-node" style="visibility: visible">NODE</div>
                <svg width="80" height="40" id="rf-svg"><g id="rf-edge-text" visibility="visible"><text x="10" y="20">EDGE</text></g></svg>
                <div class="wf-handle__plus" id="wf-plus"></div>
                <div class="wf-slot-wells"><svg id="wf-slot-svg" width="20" height="20"></svg></div>
                <div class="omnimux-inspiration-card-overlay" id="insp-overlay"></div>
              </div>
              <div data-dockkit-float="float-1" id="float-pane">FLOAT</div>
            </div>
          </div>
          <div class="Tf3VAG_session" data-sidebar-right-session="session-b" hidden>
            <div class="Tf3VAG_panel" id="panel-b" data-sidebar-right-panel="push" aria-hidden="true"
                 style="--dsh-sidebar-right-panel-width: ${normalRightbarWidth}px">
              <div data-dockkit-host="dock" id="dock-b"></div>
            </div>
          </div>
        </div>
      </div>
      <script>${RUNTIME_BUNDLE}</script>
    `,
    measure: new Function(`
      const viewportWidth = ${viewportWidth};
      const normalRightbarWidth = ${normalRightbarWidth};
      const theme = ${JSON.stringify(theme)};
      const root = document.documentElement;
      root.setAttribute('data-theme', theme);
      root.setAttribute('data-omnimux-nav-rail-active', '1');
      root.setAttribute('data-omnimux-nav-view', 'business');
      root.style.setProperty('--omnimux-nav-rail-width', '52px');
      root.style.setProperty('--omnimux-sidebar-width', '280px');
      const rt = window.__BLEED_RUNTIME;
      rt.syncNativeRightbarControls(document);
      const panelA = document.getElementById('panel-a');
      const panelB = document.getElementById('panel-b');
      const sessionA = document.querySelector('[data-sidebar-right-session="session-a"]');
      const sessionB = document.querySelector('[data-sidebar-right-session="session-b"]');
      const dockA = document.getElementById('dock-a');
      const rfNode = document.getElementById('rf-node');
      const rfEdgeText = document.getElementById('rf-edge-text');
      const wfPlus = document.getElementById('wf-plus');
      const wfSlotSvg = document.getElementById('wf-slot-svg');
      const inspOverlay = document.getElementById('insp-overlay');
      const floatPane = document.getElementById('float-pane');
      const centerCol = document.getElementById('center-col');

      const readNodeVis = () => ({
        rfNode: getComputedStyle(rfNode).visibility,
        rfEdgeText: getComputedStyle(rfEdgeText).visibility,
        wfPlus: getComputedStyle(wfPlus).visibility,
        wfSlotSvg: getComputedStyle(wfSlotSvg).visibility,
        inspOverlay: getComputedStyle(inspOverlay).visibility,
        floatPane: getComputedStyle(floatPane).visibility,
      });

      // 1. 初始全屏打开创作页（写入内联全屏宽度）
      root.setAttribute(rt.COLLAPSED_ATTR, '');
      const openHeld = rt.syncCollapsedPanelFill(document);
      const openSnapshot = {
        held: openHeld,
        inlineWidth: panelA.style.getPropertyValue('width'),
        panelWidth: Math.round(panelA.getBoundingClientRect().width),
        vis: readNodeVis(),
      };

      // 2. 场景 A：从全屏创作页切回首页（模拟 SidebarRight.tsx 真实提交）
      root.removeAttribute(rt.COLLAPSED_ATTR);
      root.setAttribute('data-omnimux-nav-view', 'home');
      panelA.setAttribute('data-sidebar-right-panel', 'push');
      panelA.removeAttribute('data-sidebar-right-open');
      panelA.setAttribute('aria-hidden', 'true');
      panelA.style.setProperty('--dsh-sidebar-right-panel-width', normalRightbarWidth + 'px');
      const homeSync = rt.syncCollapsedPanelFill(document);
      const homeRect = panelA.getBoundingClientRect();
      const dockRect = dockA.getBoundingClientRect();
      const centerRect = centerCol.getBoundingClientRect();
      const rfNodeRect = rfNode.getBoundingClientRect();
      const homeSnapshot = {
        syncResult: homeSync,
        inlineWidth: panelA.style.getPropertyValue('width'),
        hasMark: panelA.hasAttribute(rt.FILL_MARK_ATTR),
        panelWidth: Math.round(homeRect.width),
        dockLeft: Math.round(dockRect.left),
        centerRight: Math.round(centerRect.right),
        rfNodeLeft: Math.round(rfNodeRect.left),
        vis: readNodeVis(),
      };

      // 3. 场景 C：重新展开后恢复可见
      root.setAttribute(rt.COLLAPSED_ATTR, '');
      root.setAttribute('data-omnimux-nav-view', 'business');
      panelA.setAttribute('data-sidebar-right-panel', 'fullscreen');
      panelA.setAttribute('data-sidebar-right-open', '');
      panelA.removeAttribute('aria-hidden');
      panelA.style.setProperty('--dsh-sidebar-right-panel-width', 'calc(100vw + 1px)');
      const reopenHeld = rt.syncCollapsedPanelFill(document);
      const reopenSnapshot = {
        held: reopenHeld,
        vis: readNodeVis(),
        rfNodeLeft: Math.round(rfNode.getBoundingClientRect().left),
      };

      // 4. 场景 B：保持 fullscreen 模式直接收起（不切回 push），覆盖 home 视图（命中 5.1 的 0.5px border-left）与 business 视图
      root.removeAttribute(rt.COLLAPSED_ATTR);
      panelA.removeAttribute('data-sidebar-right-open');
      panelA.setAttribute('aria-hidden', 'true');
      rt.syncCollapsedPanelFill(document);
      const businessPanelCs = getComputedStyle(panelA);
      root.setAttribute('data-omnimux-nav-view', 'home');
      const homeFsPanelCs = getComputedStyle(panelA);
      const directCollapseSnapshot = {
        inlineWidth: panelA.style.getPropertyValue('width'),
        hasMark: panelA.hasAttribute(rt.FILL_MARK_ATTR),
        businessBorderHidden: businessPanelCs.borderLeftStyle === 'none' || businessPanelCs.borderLeftWidth === '0px' || businessPanelCs.borderLeftColor === 'rgba(0, 0, 0, 0)',
        homeFsBorderColor: homeFsPanelCs.borderLeftColor,
        homeFsBorderWidth: homeFsPanelCs.borderLeftWidth,
        vis: readNodeVis(),
      };
      root.setAttribute('data-omnimux-nav-view', 'business');

      // 5. 场景 D：重新在会话 A 全屏持锁后切换到会话 B（会话 A 外层置 hidden）
      root.setAttribute(rt.COLLAPSED_ATTR, '');
      panelA.setAttribute('data-sidebar-right-open', '');
      panelA.removeAttribute('aria-hidden');
      rt.syncCollapsedPanelFill(document);
      const beforeSwitchMark = panelA.hasAttribute(rt.FILL_MARK_ATTR);
      sessionA.setAttribute('hidden', '');
      sessionB.removeAttribute('hidden');
      root.removeAttribute(rt.COLLAPSED_ATTR);
      rt.syncCollapsedPanelFill(document);
      const multiSessionSnapshot = {
        beforeSwitchMark,
        afterInlineWidth: panelA.style.getPropertyValue('width'),
        afterHasMark: panelA.hasAttribute(rt.FILL_MARK_ATTR),
      };

      return { openSnapshot, homeSnapshot, reopenSnapshot, directCollapseSnapshot, multiSessionSnapshot, viewportWidth };
    `),
  })
}

test('Chromium 暗色桌面视口（1600px）：全屏切回首页释放内联宽度且停靠节点不穿透，浮窗不受影响', () => {
  const m = runScenarioProbe({ name: 'bleed-dark-desktop', theme: 'dark', viewportWidth: 1600, normalRightbarWidth: 551 })
  assert.equal(m.openSnapshot.held, true)
  assert.equal(m.openSnapshot.panelWidth, 1548)
  assert.equal(m.openSnapshot.vis.rfNode, 'visible')

  assert.equal(m.homeSnapshot.syncResult, false)
  assert.equal(m.homeSnapshot.inlineWidth, '', '切回首页后必须清空内联 width')
  assert.equal(m.homeSnapshot.hasMark, false, '切回首页后必须移除持锁标记')
  assert.equal(m.homeSnapshot.panelWidth, 551, `面板宽度应回到 551px，实际 ${m.homeSnapshot.panelWidth}px`)
  assert.ok(m.homeSnapshot.dockLeft >= m.viewportWidth, `停靠区应完全移出视口右缘(${m.viewportWidth})，实际 left=${m.homeSnapshot.dockLeft}`)
  assert.ok(m.homeSnapshot.rfNodeLeft >= m.viewportWidth, `画布节点不得重叠对话区(${m.homeSnapshot.centerRight})，实际 left=${m.homeSnapshot.rfNodeLeft}`)
  assert.equal(m.homeSnapshot.vis.rfNode, 'hidden', '收起态 .react-flow__node 必须继承隐藏')
  assert.equal(m.homeSnapshot.vis.rfEdgeText, 'hidden', '收起态 SVG edge text 必须继承隐藏')
  assert.equal(m.homeSnapshot.vis.wfPlus, 'hidden', '收起态 .wf-handle__plus 必须继承隐藏')
  assert.equal(m.homeSnapshot.vis.wfSlotSvg, 'hidden', '收起态 .wf-slot-wells svg 必须继承隐藏')
  assert.equal(m.homeSnapshot.vis.inspOverlay, 'hidden', '收起态 .omnimux-inspiration-card-overlay 必须继承隐藏')
  assert.equal(m.homeSnapshot.vis.floatPane, 'visible', '独立浮窗 [data-dockkit-float] 不得被隐藏')

  assert.equal(m.reopenSnapshot.held, true)
  assert.equal(m.reopenSnapshot.vis.rfNode, 'visible', '重新展开后画布节点必须恢复可见')
  assert.ok(m.reopenSnapshot.rfNodeLeft < m.viewportWidth, '重新展开后画布节点必须回到视口内')

  assert.equal(m.directCollapseSnapshot.inlineWidth, '', '保持 fullscreen 直接收起也必须清空内联 width')
  assert.equal(m.directCollapseSnapshot.hasMark, false)
  assert.equal(m.directCollapseSnapshot.businessBorderHidden, true, 'business 视图收起态全屏面板不得绘制左边界细线')
  assert.equal(m.directCollapseSnapshot.homeFsBorderColor, 'rgba(0, 0, 0, 0)', 'home 视图收起态全屏面板左边界细线必须透明')
  assert.equal(m.directCollapseSnapshot.vis.rfNode, 'hidden')

  assert.equal(m.multiSessionSnapshot.beforeSwitchMark, true)
  assert.equal(m.multiSessionSnapshot.afterInlineWidth, '', '切走后后台会话 A 必须清空内联 width')
  assert.equal(m.multiSessionSnapshot.afterHasMark, false)
})

test('Chromium 亮色与窄屏容器（390px）：同样释放内联宽度、隐藏停靠节点且无左边界残留', () => {
  const light = runScenarioProbe({ name: 'bleed-light-desktop', theme: 'light', viewportWidth: 1600, normalRightbarWidth: 551 })
  assert.equal(light.homeSnapshot.inlineWidth, '')
  assert.equal(light.homeSnapshot.panelWidth, 551)
  assert.equal(light.homeSnapshot.vis.rfNode, 'hidden')
  assert.equal(light.homeSnapshot.vis.floatPane, 'visible')
  assert.equal(light.directCollapseSnapshot.businessBorderHidden, true)
  assert.equal(light.directCollapseSnapshot.homeFsBorderColor, 'rgba(0, 0, 0, 0)')

  const narrow = runScenarioProbe({ name: 'bleed-dark-narrow', theme: 'dark', viewportWidth: 390, normalRightbarWidth: 320 })
  assert.equal(narrow.homeSnapshot.inlineWidth, '')
  assert.equal(narrow.homeSnapshot.panelWidth, 320)
  assert.equal(narrow.homeSnapshot.vis.rfNode, 'hidden')
  assert.equal(narrow.directCollapseSnapshot.businessBorderHidden, true)
  assert.equal(narrow.directCollapseSnapshot.homeFsBorderColor, 'rgba(0, 0, 0, 0)')
})
