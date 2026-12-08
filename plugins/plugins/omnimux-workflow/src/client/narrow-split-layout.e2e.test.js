import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { WORKFLOW_CSS } from './styles.js'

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
    --dsw-alias-card-fill: rgb(30, 31, 34);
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
    --dsw-alias-card-fill: rgb(249, 250, 251);
  `,
}

function buildWorkflowStageMarkup(paneWidth) {
  return `
    <div id="split-pane" style="width:${paneWidth}px;height:640px;display:flex;flex-direction:column;position:relative;overflow:hidden;">
      <div class="omnimux-workflow-library-page omx-stage-scroll" id="wf-stage" style="height:100%;">
        <div style="height:48px;flex:none;">创作画布</div>
        <div class="dshUk-Toolbar-bar omnimux-workflow-library-filter omx-stage-sticky" id="wf-filter">
          <div class="dshUk-Toolbar-left">
            <div class="dshUk-Toolbar-filters">
              <div role="tablist" class="dshUk-Tabs-tabs dshUk-Tabs-underline">
                <button type="button" role="tab" aria-selected="true" class="dshUk-Tabs-tabItem dshUk-Tabs-active" id="tab-local"><span class="dshUk-Tabs-label" data-label="本地项目">本地项目</span></button>
                <button type="button" role="tab" aria-selected="false" class="dshUk-Tabs-tabItem" id="tab-apps"><span class="dshUk-Tabs-label" data-label="AI应用">AI应用</span></button>
              </div>
            </div>
          </div>
          <div class="dshUk-Toolbar-right">
            <div class="dshUk-SearchField-root dshUk-SearchField-stretch">
              <input class="dshUk-SearchField-input" value="搜索项目名称" readonly />
            </div>
            <div class="omnimux-workflow-filter-tools">
              <span style="display:inline-block;padding:4px 8px;">全部</span>
              <span style="display:inline-block;padding:4px 8px;">最近更新</span>
            </div>
          </div>
        </div>
        <div class="omnimux-workflow-library-body" style="padding-top:16px;padding-bottom:600px;">
          <div class="omnimux-workflow-grid" id="wf-grid">
            <div class="omnimux-workflow-card" style="height:160px;">卡片 1</div>
            <div class="omnimux-workflow-card" style="height:160px;">卡片 2</div>
            <div class="omnimux-workflow-card" style="height:160px;">卡片 3</div>
            <div class="omnimux-workflow-card" style="height:160px;">卡片 4</div>
          </div>
        </div>
      </div>
    </div>
  `
}

for (const theme of ['dark', 'light']) {
  test(`P1 Chromium E2E：创作画布在 1600px 视口嵌 ${theme} 主题 460px/1100px 右栏分屏下 AI应用不裁切、Toolbar 折行、零横溢且卡片 >= 2 列`, () => {
    const result = runStyleDomProbe({
      name: `workflow_narrow_split_${theme}`,
      viewportHeight: 800,
      styles: `${WORKFLOW_CSS}\n${UI_KIT_CSS}`,
      html: `
        <style>
          :root { ${THEME_TOKENS[theme]} }
          body { margin: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: sans-serif; }
        </style>
        <div id="theme-host" ${theme === 'dark' ? 'data-ds-dark-theme=""' : ''}>
          ${buildWorkflowStageMarkup(460)}
          <div id="wide-host" style="margin-top:20px;">${buildWorkflowStageMarkup(1100).replace(/id="wf-stage"/g, 'id="wf-stage-wide"').replace(/id="wf-filter"/g, 'id="wf-filter-wide"').replace(/id="wf-grid"/g, 'id="wf-grid-wide"').replace(/id="tab-local"/g, 'id="tab-local-wide"').replace(/id="tab-apps"/g, 'id="tab-apps-wide"')}</div>
        </div>
      `,
      measure: () => {
        const stage = document.getElementById('wf-stage')
        const filter = document.getElementById('wf-filter')
        const tabLocal = document.getElementById('tab-local')
        const tabApps = document.getElementById('tab-apps')
        const tabAppsLabel = tabApps.querySelector('.dshUk-Tabs-label')
        const filterRight = filter.querySelector('.dshUk-Toolbar-right')
        const cards = [...document.querySelectorAll('#wf-grid .omnimux-workflow-card')].map((el) => el.getBoundingClientRect())

        stage.scrollTop = 180
        const stickyTopAfterScroll = Math.round(filter.getBoundingClientRect().top)
        const stageTop = Math.round(stage.getBoundingClientRect().top)

        const wideFilter = document.getElementById('wf-filter-wide')
        const wideCards = [...document.querySelectorAll('#wf-grid-wide .omnimux-workflow-card')].map((el) => el.getBoundingClientRect())

        return {
          narrowFilterHeight: Math.round(filter.getBoundingClientRect().height),
          narrowOverflowX: stage.scrollWidth > stage.clientWidth,
          tabLocalClipped: tabLocal.scrollWidth > Math.ceil(tabLocal.getBoundingClientRect().width + 1),
          tabAppsClipped: tabApps.scrollWidth > Math.ceil(tabApps.getBoundingClientRect().width + 1)
            || tabAppsLabel.scrollWidth > Math.ceil(tabAppsLabel.getBoundingClientRect().width + 1),
          tabAppsWidth: Math.round(tabApps.getBoundingClientRect().width),
          rightWrappedBelowTabs: filterRight.getBoundingClientRect().top >= tabApps.getBoundingClientRect().bottom - 2,
          stickyPinned: Math.abs(stickyTopAfterScroll - stageTop) <= 2,
          narrowTwoCols: cards.length >= 2 && Math.abs(cards[0].top - cards[1].top) < 4 && cards[1].left > cards[0].left,
          wideSingleRow: Math.round(wideFilter.getBoundingClientRect().height) <= 50,
          wideMoreColsThanNarrow: wideCards.filter((c) => Math.abs(c.top - wideCards[0].top) < 4).length > 2,
        }
      },
    })

    assert.equal(result.narrowOverflowX, false)
    assert.equal(result.tabLocalClipped, false)
    assert.equal(result.tabAppsClipped, false)
    assert.equal(result.tabAppsWidth >= 40, true)
    assert.equal(result.rightWrappedBelowTabs, true)
    assert.equal(result.narrowFilterHeight > 52, true)
    assert.equal(result.stickyPinned, true)
    assert.equal(result.narrowTwoCols, true)
    assert.equal(result.wideSingleRow, true)
    assert.equal(result.wideMoreColsThanNarrow, true)
  })
}
