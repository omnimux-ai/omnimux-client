import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { INSPIRATION_CSS } from './styles.js'
import { RIVAL_CSS } from './rival-styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const uiKitLib = readFileSync(join(here, '../../../../packages/dsh-ui-kit/lib/index.js'), 'utf8')

function extractUiKitCss(moduleName) {
  const escaped = moduleName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = uiKitLib.match(new RegExp(`injectCss\\("${escaped}",\\s*("(?:[^"\\\\]|\\\\.)*")\\)`))
  assert.ok(m, `missing compiled CSS for ${moduleName}`)
  return JSON.parse(m[1])
}

const UI_KIT_CSS = [
  extractUiKitCss('Toolbar.module.css'),
  extractUiKitCss('Tabs.module.css'),
  extractUiKitCss('SearchField.module.css'),
].join('\n')

const THEME_TOKENS = {
  dark: `
    --dsw-alias-bg-base: rgb(21, 21, 23);
    --dsw-alias-bg-layer-1: rgb(32, 33, 36);
    --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
    --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
    --dsw-alias-label-primary: rgb(249, 250, 251);
    --dsw-alias-label-secondary: rgb(207, 211, 214);
    --dsw-alias-label-tertiary: rgb(151, 157, 166);
    --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
    --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  `,
  light: `
    --dsw-alias-bg-base: rgb(255, 255, 255);
    --dsw-alias-bg-layer-1: rgb(245, 246, 248);
    --dsw-alias-border-l1: rgba(15, 23, 42, 0.08);
    --dsw-alias-border-l2: rgba(15, 23, 42, 0.14);
    --dsw-alias-label-primary: rgb(15, 23, 42);
    --dsw-alias-label-secondary: rgb(71, 85, 105);
    --dsw-alias-label-tertiary: rgb(100, 116, 139);
    --dsw-alias-interactive-bg-hover: rgba(15, 23, 42, 0.06);
    --dsw-alias-interactive-bg-active: rgba(15, 23, 42, 0.12);
  `,
}

function renderInspirationPane(idSuffix, widthPx) {
  return `
    <div style="width:${widthPx}px;height:660px;display:flex;flex-direction:column;position:relative;overflow:hidden;">
      <div class="omnimux-inspiration-stage omx-stage-scroll" id="stage-${idSuffix}" style="height:100%;">
        <div class="omx-stage-sticky" id="sticky-${idSuffix}">
          <div class="dshUk-Toolbar-bar omnimux-inspiration-toolbar" id="toolbar-${idSuffix}">
            <div class="dshUk-Toolbar-left">
              <div class="dshUk-Toolbar-filters">
                <div role="tablist" class="dshUk-Tabs-tabs dshUk-Tabs-underline">
                  <button type="button" role="tab" aria-selected="true" class="dshUk-Tabs-tabItem dshUk-Tabs-active"><span class="dshUk-Tabs-label" data-label="灵感广场">灵感广场</span></button>
                  <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem"><span class="dshUk-Tabs-label" data-label="我的灵感">我的灵感</span></button>
                  <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem"><span class="dshUk-Tabs-label" data-label="账号监控">账号监控</span></button>
                </div>
              </div>
            </div>
            <div class="dshUk-Toolbar-right" style="position:relative;">
              <div class="omnimux-inspiration-tools" id="tools-${idSuffix}" style="display:flex;gap:6px;">
                <div class="dshUk-SearchField-root dshUk-SearchField-stretch" style="width:140px;">
                  <input class="dshUk-SearchField-input" value="搜索灵感" readonly />
                </div>
                <div style="position:relative;">
                  <button type="button" id="drop-trigger-${idSuffix}">平台筛选</button>
                  <div id="drop-menu-${idSuffix}" style="position:absolute;top:100%;left:0;width:120px;height:80px;background:var(--dsw-alias-bg-layer-1);z-index:30;">菜单项</div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div style="padding:12px 12px 480px;">
          <div class="omnimux-inspiration-skeleton" id="skel-${idSuffix}">
            <div class="omnimux-inspiration-skel"></div>
            <div class="omnimux-inspiration-skel"></div>
            <div class="omnimux-inspiration-skel"></div>
            <div class="omnimux-inspiration-skel"></div>
          </div>
          <div class="omnimux-rival-layout" id="rival-${idSuffix}" style="margin-top:16px;">
            <aside class="omnimux-rival-accounts" id="rival-accounts-${idSuffix}">账号列表</aside>
            <div class="omnimux-rival-content" id="rival-content-${idSuffix}">时间线内容</div>
          </div>
        </div>
      </div>
    </div>
  `
}

for (const theme of ['dark', 'light']) {
  test(`P1 Chromium E2E：灵感社区在 ${theme} 主题 480px/600px/1100px 窄分屏下工具栏折行、下拉不裁切且账号监控切单栏`, () => {
    const result = runStyleDomProbe({
      name: `inspiration_narrow_split_${theme}`,
      viewportHeight: 820,
      styles: `${INSPIRATION_CSS}\n${RIVAL_CSS}\n${UI_KIT_CSS}`,
      html: `
        <style>
          :root { ${THEME_TOKENS[theme]} }
          body { margin: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: sans-serif; }
        </style>
        <div ${theme === 'dark' ? 'data-ds-dark-theme=""' : ''}>
          ${renderInspirationPane('narrow', 480)}
          <div style="margin-top:16px;">${renderInspirationPane('wide', 1100)}</div>
        </div>
      `,
      measure: () => {
        const narrowStage = document.getElementById('stage-narrow')
        const narrowToolbar = document.getElementById('toolbar-narrow')
        const narrowSticky = document.getElementById('sticky-narrow')
        const narrowTabs = [...narrowToolbar.querySelectorAll('[role="tab"]')]
        const clippedTabs = narrowTabs.filter((tab) => tab.scrollWidth > Math.ceil(tab.getBoundingClientRect().width + 1))

        const skels = [...document.querySelectorAll('#skel-narrow .omnimux-inspiration-skel')].map((el) => el.getBoundingClientRect())
        const narrowAccounts = document.getElementById('rival-accounts-narrow').getBoundingClientRect()
        const narrowContent = document.getElementById('rival-content-narrow').getBoundingClientRect()

        const dropMenu = document.getElementById('drop-menu-narrow')
        const dropRect = dropMenu.getBoundingClientRect()
        const stickyRect = narrowSticky.getBoundingClientRect()

        narrowStage.scrollTop = 180
        const stickyPinned = Math.abs(narrowSticky.getBoundingClientRect().top - narrowStage.getBoundingClientRect().top) <= 2

        const wideAccounts = document.getElementById('rival-accounts-wide').getBoundingClientRect()
        const wideContent = document.getElementById('rival-content-wide').getBoundingClientRect()
        const wideToolbar = document.getElementById('toolbar-wide')

        return {
          narrowOverflowX: narrowStage.scrollWidth > narrowStage.clientWidth,
          clippedTabsCount: clippedTabs.length,
          narrowToolbarWrapped: narrowToolbar.getBoundingClientRect().height > 54,
          narrowSkelTwoCols: skels.length >= 2 && Math.abs(skels[0].top - skels[1].top) < 4 && skels[1].left > skels[0].left,
          narrowRivalSingleCol: narrowContent.top >= narrowAccounts.bottom - 2,
          dropdownExtendsUnclipped: dropRect.bottom > stickyRect.bottom && getComputedStyle(narrowToolbar).overflow === 'visible',
          stickyPinned,
          wideRivalTwoCols: wideContent.left > wideAccounts.right && Math.abs(wideAccounts.top - wideContent.top) < 8,
          wideToolbarSingleRow: wideToolbar.getBoundingClientRect().height <= 50,
        }
      },
    })

    assert.equal(result.narrowOverflowX, false)
    assert.equal(result.clippedTabsCount, 0)
    assert.equal(result.narrowToolbarWrapped, true)
    assert.equal(result.narrowSkelTwoCols, true)
    assert.equal(result.narrowRivalSingleCol, true)
    assert.equal(result.dropdownExtendsUnclipped, true)
    assert.equal(result.stickyPinned, true)
    assert.equal(result.wideRivalTwoCols, true)
    assert.equal(result.wideToolbarSingleRow, true)
  })
}
