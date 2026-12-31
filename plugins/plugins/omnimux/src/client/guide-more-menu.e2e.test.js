import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * 真实 Chromium 端到端回归：右侧栏引导页「更多工具」菜单动态注册与左侧固定轨选择器隔离。
 *
 * 打包真实生产模块（sidebar-panel-chrome.js / nav-rail.js / guide-more-menu.jsx /
 * explore-more-menu.jsx / sidebar-coordinator.js / workbench/host-adapter.js）
 * 在真实 headless Chromium 中验证暗色、亮色、窄屏边界、点击替换引导页及左侧轨「更多」回归。
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const RUNTIME_BUNDLE = esbuild.buildSync({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import * as React from 'react'
      import { flushSync } from 'react-dom'
      import * as ReactDOMClient from 'react-dom/client'
      import { installSidebarGlobal } from './sidebar-coordinator.js'
      import { installSidebarPanelChrome } from './sidebar-panel-chrome.js'
      import { installNavRail } from './nav-rail.js'
      import { createExploreMoreMenuContent } from './explore-more-menu.jsx'
      import { createGuideMoreMenuContent } from './guide-more-menu.jsx'
      import { bindWorkbenchDeps } from './workbench/host-adapter.js'
      window.__GUIDE_MORE_E2E = {
        React,
        flushSync,
        ReactDOMClient,
        installSidebarGlobal,
        installSidebarPanelChrome,
        installNavRail,
        createExploreMoreMenuContent,
        createGuideMoreMenuContent,
        bindWorkbenchDeps,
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
}).outputFiles.at(0).text

const HOST_CSS = `
:root {
  --dsw-specific-sidebar-fill: #1b1c20;
  --dsw-alias-bg-base: #141519;
  --dsw-alias-bg-layer-1: #1b1c20;
  --dsw-alias-bg-layer-2: #24252a;
  --dsw-alias-bg-mask-1: rgba(0, 0, 0, 0.52);
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-border-l2-darkmode-thin: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-label-primary: #f4f5f7;
  --dsw-alias-label-secondary: #a1a6b3;
  --dsw-alias-label-tertiary: #737986;
  --dsw-shadow-lv2: 0 12px 32px rgba(0, 0, 0, 0.48);
  --omnimux-nav-rail-width: 52px;
}
html[data-theme="light"] {
  --dsw-alias-bg-base: #f5f6f8;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-border-l2: rgba(15, 17, 23, 0.14);
  --dsw-alias-label-primary: #15171c;
  --dsw-shadow-lv2: 0 12px 28px rgba(15, 17, 23, 0.16);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: 14px/1.4 system-ui, sans-serif; }
#root { display: flex; height: 100vh; }
.AppFrame_sidebarCol__qa { width: 220px; flex: none; display: none; }
.main-chat { flex: 1; min-width: 0; }
[data-sidebar-right-panel] { width: 440px; max-width: calc(100vw - 52px); flex: none; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; }
.GuideBody_moreAnchor__i2jkG { display: flex; width: 380px; max-width: 100%; }
.GuideBody_entry__i2jkG { width: 100%; min-height: 56px; padding: 14px 20px; border-radius: 16px; border: 0.5px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); text-align: left; }
[data-menu-material="translucent"] { position: fixed; z-index: 600; min-width: 240px; padding: 6px; border-radius: 12px; background: var(--dsw-menu-surface-fill, rgba(128,128,128,0.2)); backdrop-filter: var(--dsw-menu-backdrop-filter, blur(16px)); color: var(--dsw-alias-label-primary); }
.Menu_itemWrap__qa { display: flex; flex-direction: column; }
.Menu_item__qa { width: 100%; border: 0; border-radius: 8px; padding: 8px 10px; background: transparent; color: var(--dsw-alias-label-primary); display: flex; align-items: center; gap: 8px; text-align: left; }
.Menu_separator__qa { height: 0.5px; margin: 3px 8px; background: var(--dsw-alias-border-l2); }
`

const HOST_HTML = `
<div id="root">
  <div class="AppFrame_sidebarCol__qa" data-pane="sidebar">
    <nav class="SidebarRoot_panelList__cfsxsG">
      <span class="SidebarRoot_moreAnchor__cfsxsG">
        <button id="officialLeftMoreBtn" type="button" class="SidebarRoot_panelRow__cfsxsG" aria-label="更多" aria-haspopup="menu" aria-expanded="false">更多</button>
      </span>
    </nav>
  </div>
  <main class="main-chat"></main>
  <section id="rightPanel" data-sidebar-right-panel="push" data-sidebar-right-open="" data-sidebar-right-session="sess-1">
    <div id="guideRoot" data-sidebar-right-guide="">
      <span class="GuideBody_moreAnchor__i2jkG" id="rightMoreAnchor">
        <button id="rightMoreBtn" type="button" class="GuideBody_entry__i2jkG" aria-label="更多工具" aria-haspopup="menu" aria-expanded="false">更多工具</button>
      </span>
    </div>
  </section>
</div>
<script>${RUNTIME_BUNDLE.replace(/<\/script>/gi, '<\\/script>')}<\/script>
`

test('真实 Chromium：暗色/亮色/窄屏下右侧栏「更多工具」原地实体底展示插件并可替换引导页，且左侧轨「更多」保持 left:60px', () => {
  const result = runStyleDomProbe({
    name: 'guide-more-menu-e2e',
    styles: HOST_CSS,
    html: HOST_HTML,
    viewportHeight: 800,
    waitForCompletion: false,
    measure: () => {
      const api = window.__GUIDE_MORE_E2E
      const h = api.React.createElement
      document.documentElement.setAttribute('data-theme', 'dark')
      document.documentElement.setAttribute('data-omnimux-nav-rail-active', '1')
      const calls = []
      let activeTab = { id: 'guide-1', kind: 'guide' }
      const tabDefs = [
        { id: 'guide', kind: 'guide', priority: 'builtin', title: () => '开始' },
        { id: 'text', kind: 'text', priority: 'fallback', patterns: ['dsh-resource://file/**'], title: () => '文本' },
        { id: 'files', kind: 'files', priority: 'builtin', guide: [{ id: 'files', order: 10, title: () => '工作区文件' }], title: () => '工作区文件' },
        { id: 'omnimux-tab:omnimux-workflow:canvas', kind: 'omnimux-workflow:canvas', priority: 'extension', title: () => '创作画布' },
        { id: 'omnimux-tab:omnimux-clip:studio', kind: 'omnimux-clip:studio', priority: 'extension', title: () => '视频剪辑' },
        { id: 'vendor:notes', kind: 'vendor:notes', priority: 'extension', title: () => '团队笔记' },
      ]
      const fakeTabs = { entries: () => tabDefs, get: (k) => tabDefs.find((d) => d.kind === k), subscribe: () => () => {} }
      const fakeSidebarRight = {
        mounted: { getSnapshot: () => 'sess-1', subscribe: () => () => {} },
        isExpanded: () => true,
        isFullscreen: () => false,
        active: () => activeTab,
        openTab: (kind, opts) => {
          calls.push(['openTab', kind, opts ?? null])
          activeTab = { id: 'opened-' + kind, kind }
        },
        close: (id) => { calls.push(['close', id]) },
      }

      api.installSidebarGlobal()
      api.bindWorkbenchDeps({ sidebarRight: fakeSidebarRight, sidebarRightTabs: fakeTabs })
      api.installSidebarPanelChrome(document)
      api.installNavRail(document)

      function MenuItemButton({ icon, separatorBefore, onSelect, children }) {
        return h('div', { className: 'Menu_itemWrap__qa' },
          separatorBefore ? h('div', { className: 'Menu_separator__qa', role: 'separator' }) : null,
          h('button', { type: 'button', role: 'menuitem', className: 'Menu_item__qa', onClick: onSelect },
            icon ? h('span', { 'aria-hidden': 'true' }, icon) : null,
            h('span', null, children),
          ),
        )
      }

      const GuideContent = api.createGuideMoreMenuContent({ MenuItemButton })
      const ExploreContent = api.createExploreMoreMenuContent({ MenuItemButton })

      const anchor = document.getElementById('rightMoreAnchor')
      const placeRightMenu = (host, maxViewportWidth = window.innerWidth) => {
        const rect = anchor.getBoundingClientRect()
        const width = Math.min(Math.max(rect.width, 240), Math.min(480, maxViewportWidth - 24))
        const left = Math.max(12, Math.min(maxViewportWidth - 12 - width, Math.round(rect.right - width)))
        host.style.width = width + 'px'
        host.style.left = left + 'px'
        host.style.top = Math.round(Math.max(12, rect.top - 200)) + 'px'
      }

      let rightHost = null
      let rightRoot = null
      const closeRight = () => {
        if (rightRoot) { api.flushSync(() => { rightRoot.unmount() }); rightRoot = null }
        if (rightHost) { rightHost.remove(); rightHost = null }
      }
      const openRight = (maxViewportWidth = window.innerWidth, includeOfficialTail = true) => {
        closeRight()
        const host = document.createElement('div')
        host.id = 'e2eRightMore'
        host.setAttribute('data-menu-material', 'translucent')
        host.setAttribute('data-match-anchor-width', '')
        host.setAttribute('data-anchor-align', 'end')
        host.setAttribute('role', 'menu')
        host.className = 'Menu_list__qa GuideBody_moreMenu__i2jkG'
        placeRightMenu(host, maxViewportWidth)
        document.body.appendChild(host)
        const root = api.ReactDOMClient.createRoot(host)
        api.flushSync(() => {
          root.render(h(api.React.Fragment, null,
            // 对齐真实 DSH scoped-slots.tsx:1524：每个 list slot 注册项包裹在 display:contents 的 [data-slot-item] 内
            h('div', { 'data-slot-item': '', style: { display: 'contents' } },
              h(GuideContent, {
                entries: [{ id: 'files:files', label: '工作区文件', pinned: true }],
                onDismiss: () => { calls.push(['dismiss']); closeRight() },
                onOpen: (id) => { calls.push(['onOpen', id]) },
              }),
            ),
            includeOfficialTail
              ? h('div', { 'data-slot-item': '', style: { display: 'contents' } },
                h(MenuItemButton, { onSelect: () => { closeRight() } }, '浏览更多插件'),
                h(MenuItemButton, { onSelect: () => { closeRight() } }, '创建你的插件'),
              )
              : null,
          ))
        })
        rightHost = host
        rightRoot = root
      }

      // 1) Dark desktop (真实 [data-slot-item] 包裹下分隔线必须可见)
      openRight(window.innerWidth, true)
      const rightDarkEl = document.getElementById('e2eRightMore')
      const darkRect = rightDarkEl.getBoundingClientRect()
      const darkStyle = getComputedStyle(rightDarkEl)
      const dividerEl = rightDarkEl.querySelector('.omnimux-guide-more-divider')
      const darkState = {
        left: Math.round(darkRect.left),
        right: Math.round(darkRect.right),
        background: darkStyle.backgroundColor,
        backdropFilter: darkStyle.backdropFilter,
        shiftVar: rightDarkEl.style.getPropertyValue('--omnimux-more-menu-shift'),
        hasDivider: Boolean(dividerEl),
        dividerDisplay: dividerEl ? getComputedStyle(dividerEl).display : 'missing',
        extensionLabels: Array.from(rightDarkEl.querySelectorAll('[data-omnimux-guide-more-item]')).map((el) => el.textContent?.trim() || ''),
      }

      // 1b) 无后续 slot-item 时分隔线必须自动隐藏
      openRight(window.innerWidth, false)
      const soloDividerEl = document.getElementById('e2eRightMore').querySelector('.omnimux-guide-more-divider')
      const soloDividerDisplay = soloDividerEl ? getComputedStyle(soloDividerEl).display : 'missing'

      // 1c) 退化场景：模拟宿主移除 data-match-anchor-width 与 data-anchor-align="end" 后仍靠内容标记免被拉到左侧轨
      const degradedEl = document.getElementById('e2eRightMore')
      degradedEl.removeAttribute('data-match-anchor-width')
      degradedEl.setAttribute('data-anchor-align', 'start')
      const degradedLeft = Math.round(degradedEl.getBoundingClientRect().left)
      openRight(window.innerWidth, true)

      // 2) Click replace guide tab
      const canvasBtn = document.getElementById('e2eRightMore').querySelector('[data-omnimux-guide-more-item="omnimux-workflow:canvas"] [role="menuitem"]')
      canvasBtn.click()
      const clickState = {
        calls: calls.slice(),
        menuClosed: !document.getElementById('e2eRightMore'),
      }

      // 3) Light desktop
      document.documentElement.setAttribute('data-theme', 'light')
      openRight()
      const rightLightEl = document.getElementById('e2eRightMore')
      const lightStyle = getComputedStyle(rightLightEl)
      const lightState = {
        left: Math.round(rightLightEl.getBoundingClientRect().left),
        background: lightStyle.backgroundColor,
        backdropFilter: lightStyle.backdropFilter,
        borderTopColor: lightStyle.borderTopColor,
      }
      closeRight()

      // 4) Simulated narrow width clamp (680px; 真实 680x720 视口由 ego-browser 另行实测)
      document.documentElement.setAttribute('data-theme', 'dark')
      const narrowHost = document.createElement('div')
      narrowHost.id = 'e2eRightMoreNarrow'
      narrowHost.setAttribute('data-menu-material', 'translucent')
      narrowHost.setAttribute('data-match-anchor-width', '')
      narrowHost.setAttribute('data-anchor-align', 'end')
      narrowHost.setAttribute('role', 'menu')
      narrowHost.className = 'Menu_list__qa GuideBody_moreMenu__i2jkG'
      placeRightMenu(narrowHost, 680)
      document.body.appendChild(narrowHost)
      const narrowRect = narrowHost.getBoundingClientRect()
      const narrowState = {
        left: Math.round(narrowRect.left),
        right: Math.round(narrowRect.right),
        shiftVar: narrowHost.style.getPropertyValue('--omnimux-more-menu-shift'),
      }
      narrowHost.remove()

      // 5) Left rail More menu regression
      const leftHost = document.createElement('div')
      leftHost.id = 'e2eLeftMore'
      leftHost.setAttribute('data-menu-material', 'translucent')
      leftHost.setAttribute('data-anchor-align', 'start')
      leftHost.setAttribute('role', 'menu')
      leftHost.className = 'Menu_list__qa SidebarRoot_moreMenu__cfsxsG'
      leftHost.style.left = '8px'
      leftHost.style.top = '160px'
      document.body.appendChild(leftHost)
      const leftRoot = api.ReactDOMClient.createRoot(leftHost)
      api.flushSync(() => {
        leftRoot.render(h(ExploreContent, { entries: [{ id: 'plugins', label: '插件' }], onDismiss: () => {}, onOpen: () => {} }))
      })
      const leftRect = leftHost.getBoundingClientRect()
      const leftState = {
        left: Math.round(leftRect.left),
        background: getComputedStyle(leftHost).backgroundColor,
        backdropFilter: getComputedStyle(leftHost).backdropFilter,
        rows: Array.from(leftHost.querySelectorAll('[role="menuitem"]')).map((el) => el.textContent?.trim() || ''),
      }
      api.flushSync(() => { leftRoot.unmount() })
      leftHost.remove()

      return {
        done: true,
        darkState,
        soloDividerDisplay,
        degradedLeft,
        clickState,
        lightState,
        narrowState,
        leftState,
      }
    },
  })

  assert.equal(result.done, true, result.error || 'Chromium probe did not finish')
  assert.ok(result.darkState.left > 600, `右侧栏「更多工具」菜单不得被拉到左侧轨，实际 left=${result.darkState.left}`)
  assert.equal(result.darkState.background, 'rgb(36, 37, 42)')
  assert.equal(result.darkState.backdropFilter, 'none')
  assert.equal(result.darkState.shiftVar, '')
  assert.equal(result.darkState.hasDivider, true)
  assert.notEqual(result.darkState.dividerDisplay, 'none', '真实 [data-slot-item] 后续存在官方项时分隔线必须可见')
  assert.equal(result.soloDividerDisplay, 'none', '无后续非空 [data-slot-item] 时分隔线必须自动隐藏')
  assert.ok(result.degradedLeft > 600, `宿主移除 align/match 属性后仍应靠内容标记保持右侧锚定，实际 left=${result.degradedLeft}`)
  assert.deepEqual(result.darkState.extensionLabels, ['创作画布', '视频剪辑', '团队笔记'])

  assert.deepEqual(result.clickState.calls, [
    ['dismiss'],
    ['openTab', 'omnimux-workflow:canvas', { replaceTab: 'guide-1' }],
    ['close', 'guide-1'],
  ])
  assert.equal(result.clickState.menuClosed, true)

  assert.ok(result.lightState.left > 600)
  assert.equal(result.lightState.background, 'rgb(255, 255, 255)')
  assert.equal(result.lightState.backdropFilter, 'none')

  assert.ok(result.narrowState.left >= 12 && result.narrowState.right <= 668, '窄屏下菜单不得越出视口 12px 留白')
  assert.equal(result.narrowState.shiftVar, '')

  assert.equal(result.leftState.left, 60, '左侧固定轨「更多」菜单必须仍停靠在 left: 60px')
  assert.equal(result.leftState.backdropFilter, 'none')
  assert.ok(result.leftState.rows.includes('图像生成') && result.leftState.rows.includes('视频剪辑'))
})
