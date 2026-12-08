import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { ASSETS_CSS } from './styles.js'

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

function renderAssetsPane(idSuffix, widthPx) {
  return `
    <div style="width:${widthPx}px;height:620px;display:flex;flex-direction:column;position:relative;overflow:hidden;">
      <div class="omnimux-assets-stage omx-stage-scroll" id="stage-${idSuffix}" style="height:100%;">
        <div class="omx-stage-sticky" id="sticky-${idSuffix}">
          <div class="dshUk-Toolbar-bar omnimux-assets-stage-toolbar" id="toolbar-${idSuffix}">
            <div class="dshUk-Toolbar-left">
              <div class="dshUk-Toolbar-filters">
                <div role="tablist" class="dshUk-Tabs-tabs dshUk-Tabs-underline">
                  <button type="button" role="tab" aria-selected="true" class="dshUk-Tabs-tabItem dshUk-Tabs-active"><span class="dshUk-Tabs-label" data-label="本地">本地</span></button>
                  <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem"><span class="dshUk-Tabs-label" data-label="公共">公共</span></button>
                  <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem"><span class="dshUk-Tabs-label" data-label="产品库">产品库</span></button>
                  <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem"><span class="dshUk-Tabs-label" data-label="AI生成">AI生成</span></button>
                </div>
              </div>
            </div>
            <div class="dshUk-Toolbar-right">
              <div class="omnimux-assets-tools-cluster" id="cluster-${idSuffix}">
                <div class="omnimux-assets-search-wrap" id="search-${idSuffix}">
                  <div class="dshUk-SearchField-root dshUk-SearchField-stretch">
                    <input class="dshUk-SearchField-input" value="搜索资产" readonly />
                  </div>
                </div>
                <span style="display:inline-block;padding:4px 8px;">网格</span>
              </div>
            </div>
          </div>
        </div>
        <div style="padding:12px 12px 600px;">
          <div class="omnimux-assets-local-grid" id="grid-${idSuffix}">
            <div class="omnimux-assets-card" style="height:140px;">A1</div>
            <div class="omnimux-assets-card" style="height:140px;">A2</div>
            <div class="omnimux-assets-card" style="height:140px;">A3</div>
          </div>
        </div>
      </div>
    </div>
  `
}

for (const theme of ['dark', 'light']) {
  test(`P1 Chromium E2E：资产库在 ${theme} 主题 460px/1100px 窄分屏下工具栏自适应折行、4 个一级 Tab 零裁切、零横向溢出`, () => {
    const result = runStyleDomProbe({
      name: `assets_narrow_split_${theme}`,
      viewportHeight: 800,
      styles: `${ASSETS_CSS}\n${UI_KIT_CSS}`,
      html: `
        <style>
          :root { ${THEME_TOKENS[theme]} }
          body { margin: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: sans-serif; }
        </style>
        <div ${theme === 'dark' ? 'data-ds-dark-theme=""' : ''}>
          ${renderAssetsPane('narrow', 460)}
          <div style="margin-top:20px;">${renderAssetsPane('wide', 1100)}</div>
        </div>
      `,
      measure: () => {
        const narrowStage = document.getElementById('stage-narrow')
        const narrowToolbar = document.getElementById('toolbar-narrow')
        const narrowSticky = document.getElementById('sticky-narrow')
        const tabs = [...narrowToolbar.querySelectorAll('[role="tab"]')]
        const clippedTabs = tabs.filter((tab) => {
          const label = tab.querySelector('.dshUk-Tabs-label')
          return tab.scrollWidth > Math.ceil(tab.getBoundingClientRect().width + 1)
            || (label && label.scrollWidth > Math.ceil(label.getBoundingClientRect().width + 1))
        })
        const cluster = document.getElementById('cluster-narrow')
        const search = document.getElementById('search-narrow')
        const cards = [...document.querySelectorAll('#grid-narrow .omnimux-assets-card')].map((el) => el.getBoundingClientRect())

        narrowStage.scrollTop = 180
        const stickyPinned = Math.abs(narrowSticky.getBoundingClientRect().top - narrowStage.getBoundingClientRect().top) <= 2
        const wideToolbar = document.getElementById('toolbar-wide')

        return {
          narrowOverflowX: narrowStage.scrollWidth > narrowStage.clientWidth,
          clippedTabCount: clippedTabs.length,
          narrowToolbarWrapped: narrowToolbar.getBoundingClientRect().height > 54,
          clusterWrappedBelow: cluster.getBoundingClientRect().top >= tabs[0].getBoundingClientRect().bottom - 2,
          searchWithinStage: search.getBoundingClientRect().right <= narrowStage.getBoundingClientRect().right + 1,
          narrowTwoCols: cards.length >= 2 && Math.abs(cards[0].top - cards[1].top) < 4 && cards[1].left > cards[0].left,
          stickyPinned,
          wideToolbarSingleRow: wideToolbar.getBoundingClientRect().height <= 50,
        }
      },
    })

    assert.equal(result.narrowOverflowX, false)
    assert.equal(result.clippedTabCount, 0)
    assert.equal(result.narrowToolbarWrapped, true)
    assert.equal(result.clusterWrappedBelow, true)
    assert.equal(result.searchWithinStage, true)
    assert.equal(result.narrowTwoCols, true)
    assert.equal(result.stickyPinned, true)
    assert.equal(result.wideToolbarSingleRow, true)
  })
}
