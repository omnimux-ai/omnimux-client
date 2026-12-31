import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { STYLES as SOCIAL_STYLES } from './styles.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGES_DIR = join(HERE, '../../../../packages')
const TABS_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/tabs/Tabs.module.css'), 'utf8')
const PAGE_HEADER_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/stage/PageHeader.module.css'), 'utf8')
const BUTTON_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/button/Button.module.css'), 'utf8')

const HOST_THEME_CSS = `
:where(.probe-host, .probe-host *) {
  box-sizing: content-box;
}
.probe-host[data-theme="dark"] {
  --dsw-alias-bg-base: #151517;
  --dsw-alias-bg-layer-1: #232324;
  --dsw-alias-bg-layer-2: #2c2c2e;
  --dsw-alias-bg-layer-3: #353638;
  --dsw-alias-bg-module-platform: #353638;
  --dsw-alias-card-fill: #212123;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.06);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.16);
  --dsw-alias-label-primary: #f9fafb;
  --dsw-alias-label-secondary: #cfd3d6;
  --dsw-alias-label-tertiary: #adb2b8;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: #b0b2ff;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
}
.probe-host[data-theme="light"] {
  --dsw-alias-bg-base: #ffffff;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #ffffff;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-alias-bg-module-platform: #f5f6f7;
  --dsw-alias-card-fill: #fafafa;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.04);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.10);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.12);
  --dsw-alias-label-primary: #0f1115;
  --dsw-alias-label-secondary: #61666b;
  --dsw-alias-label-tertiary: #81858c;
  --dsw-alias-interactive-bg-hover: rgba(38, 49, 72, 0.06);
  --dsw-alias-interactive-bg-active: rgba(38, 49, 72, 0.10);
  --dsw-alias-brand-primary: #4f46e5;
  --dsw-radius-sm: 8px;
  --dsw-radius-md: 12px;
  --dsw-radius-lg: 16px;
}
`

function buildSubTabBody(sub) {
  if (sub === 'calendar') {
    return `
      <div class="omnimux-social-cal-wrap" data-content-calendar="true">
        <div class="omnimux-social-cal-toolbar">
          <div class="omnimux-social-row">
            <div class="omnimux-social-seg-group" role="group">
              <button type="button" class="button ghost xs staticScale omnimux-social-seg-btn" data-active="true">周视图</button>
              <button type="button" class="button ghost xs staticScale omnimux-social-seg-btn" data-active="false">月视图</button>
            </div>
            <button type="button" class="button secondary xs">热度底色</button>
          </div>
          <div class="omnimux-social-row">
            <button type="button" class="button primary sm">新建草稿</button>
          </div>
        </div>
        <div class="omnimux-social-cal-frame" style="height:120px;">calendar</div>
      </div>`
  }
  if (sub === 'compose') {
    return `
      <div class="omnimux-social-pub-workbench">
        <aside class="omnimux-social-card omnimux-social-pub-accounts-rail" aria-label="发布账号">
          <h2 class="omnimux-social-pub-rail-title">发布账号</h2>
          <button type="button" class="button ghost staticScale omnimux-social-pub-batch-btn">批量设置</button>
        </aside>
        <div class="omnimux-social-card" style="height:1100px;">compose form</div>
      </div>`
  }
  return `
    <div class="omnimux-social-filterbar" style="height:32px;display:flex;align-items:center;">filterbar</div>
    <div class="omnimux-social-sched-banner" data-schedule-banner="true">
      <span>2 条定时任务</span>
      <button type="button" class="button danger xs">紧急暂停</button>
    </div>
    <div class="omnimux-social-pub-list" style="height:80px;">records list</div>
    <div class="omnimux-social-pagination"><span>共 1 条</span><span>1 / 1</span></div>`
}

function buildPublishMarkup({ width, theme, sub, id }) {
  return `
  <div id="${id}" class="probe-host" data-theme="${theme}" style="width:${width}px;height:700px;">
    <div class="omnimux-social-stage" data-visible="true">
      <div class="omnimux-social-stage-body omx-stage-scroll">
        <div class="pageHeader">
          <div class="heading"><h1 class="title">社媒运营</h1></div>
        </div>
        <div class="omnimux-social-tabs-wrap omx-stage-sticky">
          <div role="tablist" class="tabs underline" data-indicator="ready" style="--ind-x:4px;--ind-w:56px;">
            <span class="indicator" aria-hidden="true"></span>
            <button type="button" role="tab" aria-selected="true" class="tabItem active"><span class="label">内容排期</span></button>
            <button type="button" role="tab" aria-selected="false" class="tabItem"><span class="label">数据分析</span></button>
          </div>
        </div>
        <div class="omnimux-social-content" data-active-tab="publish">
          <div class="omnimux-social-tab-panel" data-active="true">
            <div class="omnimux-social-pub-subbar">
              <div role="tablist" class="tabs pill" data-indicator="ready" style="--ind-x:2px;--ind-w:76px;">
                <span class="indicator" aria-hidden="true"></span>
                <button type="button" role="tab" aria-selected="${sub === 'calendar'}" class="tabItem ${sub === 'calendar' ? 'active' : ''}"><span class="label">内容日历</span></button>
                <button type="button" role="tab" aria-selected="${sub === 'compose'}" class="tabItem ${sub === 'compose' ? 'active' : ''}"><span class="label">撰写内容</span></button>
                <button type="button" role="tab" aria-selected="${sub === 'records'}" class="tabItem ${sub === 'records' ? 'active' : ''}"><span class="label">发布记录</span></button>
              </div>
            </div>
            ${buildSubTabBody(sub)}
          </div>
          <div class="omnimux-social-tab-panel" data-active="false">inactive</div>
        </div>
      </div>
    </div>
  </div>`
}

const THEMES = ['dark', 'light']
const SUB_TABS = ['calendar', 'compose', 'records']

function runViewportSpacingCase(width) {
  const cases = []
  for (const theme of THEMES) {
    for (const sub of SUB_TABS) {
      cases.push({ theme, sub, id: `pub-gap-${width}-${theme}-${sub}` })
    }
  }

  const probeHtml = cases.map((c) => buildPublishMarkup({ width, theme: c.theme, sub: c.sub, id: c.id })).join('\n')

  const measured = runStyleDomProbe({
    name: `social-subtab-spacing-${width}`,
    styles: [HOST_THEME_CSS, SOCIAL_STYLES, TABS_CSS, PAGE_HEADER_CSS, BUTTON_CSS].join('\n'),
    html: width <= 820
      ? `<template id="narrow-tpl">${probeHtml}</template><iframe id="narrow-frame" style="width:${width}px;height:6400px;border:0;"></iframe>`
      : probeHtml,
    viewportHeight: 820,
    measure: function () {
      const frame = document.getElementById('narrow-frame')
      let rootDoc = document
      if (frame) {
        const tpl = document.getElementById('narrow-tpl')
        const cssText = Array.from(document.querySelectorAll('style'), (s) => s.textContent).join('\n')
        rootDoc = frame.contentDocument
        rootDoc.open()
        rootDoc.write(`<!doctype html><html><head><style>${cssText}</style></head><body>${tpl.innerHTML}</body></html>`)
        rootDoc.close()
        void rootDoc.body.offsetHeight
      }
      const round = (n) => Math.round(n * 10) / 10
      return Array.from(rootDoc.querySelectorAll('.probe-host'), (host) => {
        const scroll = host.querySelector('.omx-stage-scroll')
        const tabsWrap = host.querySelector('.omnimux-social-tabs-wrap')
        const activePanel = host.querySelector('.omnimux-social-tab-panel[data-active="true"]')
        const inactivePanel = host.querySelector('.omnimux-social-tab-panel[data-active="false"]')
        const subbar = activePanel.querySelector('.omnimux-social-pub-subbar')
        const panelStyle = rootDoc.defaultView.getComputedStyle(activePanel)
        const inactiveStyle = rootDoc.defaultView.getComputedStyle(inactivePanel)
        const nextEl = subbar.nextElementSibling
        const result = {
          id: host.id,
          sub: host.id.split('-').at(-1),
          panelDisplay: panelStyle.display,
          panelDirection: panelStyle.flexDirection,
          panelGap: panelStyle.rowGap,
          inactiveDisplay: inactiveStyle.display,
          inactiveHeight: round(inactivePanel.getBoundingClientRect().height),
          topGap: round(subbar.getBoundingClientRect().top - tabsWrap.getBoundingClientRect().bottom),
          subbarToNextGap: round(nextEl.getBoundingClientRect().top - subbar.getBoundingClientRect().bottom),
          overflowX: scroll.scrollWidth > scroll.clientWidth + 1,
        }
        const rail = activePanel.querySelector('.omnimux-social-pub-accounts-rail')
        if (rail) {
          result.railStickyTop = rootDoc.defaultView.getComputedStyle(rail).top
          scroll.scrollTop = 320
          result.railGapWhenScrolled = round(rail.getBoundingClientRect().top - tabsWrap.getBoundingClientRect().bottom)
          scroll.scrollTop = 0
        }
        const banner = activePanel.querySelector('.omnimux-social-sched-banner')
        if (banner) {
          const fb = activePanel.querySelector('.omnimux-social-filterbar')
          const list = activePanel.querySelector('.omnimux-social-pub-list')
          const pg = activePanel.querySelector('.omnimux-social-pagination')
          result.bannerMarginBottom = rootDoc.defaultView.getComputedStyle(banner).marginBottom
          result.filterToBannerGap = round(banner.getBoundingClientRect().top - fb.getBoundingClientRect().bottom)
          result.bannerToListGap = round(list.getBoundingClientRect().top - banner.getBoundingClientRect().bottom)
          result.listToPaginationGap = round(pg.getBoundingClientRect().top - list.getBoundingClientRect().bottom)
        }
        return result
      })
    },
  })

  return { measured, expectedCount: cases.length }
}

describe('omnimux-social publish sub-tab vertical spacing geometry', () => {
  it('keeps symmetric 16px vertical spacing at 1280px across themes, sub-tabs, and sticky rail scroll', () => {
    const { measured, expectedCount } = runViewportSpacingCase(1280)
    assert.equal(measured.length, expectedCount)
    for (const m of measured) {
      assert.equal(m.panelDisplay, 'flex', `${m.id}: active panel must use flex layout`)
      assert.equal(m.panelDirection, 'column', `${m.id}: active panel must stack vertically`)
      assert.equal(m.panelGap, '16px', `${m.id}: panel rowGap must be 16px`)
      assert.equal(m.inactiveDisplay, 'none', `${m.id}: inactive panel must stay hidden`)
      assert.equal(m.inactiveHeight, 0, `${m.id}: inactive panel height must be 0`)
      assert.equal(m.topGap, 16, `${m.id}: top spacing above subbar must be 16px`)
      assert.equal(m.subbarToNextGap, 16, `${m.id}: spacing below subbar must be 16px`)
      assert.equal(m.overflowX, false, `${m.id}: stage scroll container must not overflow horizontally`)
      if (m.sub === 'compose') {
        assert.equal(m.railStickyTop, '65px', `${m.id}: sticky accounts rail top offset must remain 65px`)
        assert.equal(m.railGapWhenScrolled >= 12, true, `${m.id}: scrolled sticky rail must keep >= 12px clearance`)
      }
      if (m.sub === 'records') {
        assert.equal(m.bannerMarginBottom, '0px', `${m.id}: schedule banner must not carry compensating bottom margin`)
        assert.equal(m.filterToBannerGap, 16, `${m.id}: filterbar-to-banner gap must be 16px`)
        assert.equal(m.bannerToListGap, 16, `${m.id}: banner-to-list gap must be 16px`)
        assert.equal(m.listToPaginationGap, 16, `${m.id}: list-to-pagination gap must be 16px`)
      }
    }
  })

  it('keeps symmetric 12px vertical spacing at 390px across themes and sub-tabs', () => {
    const { measured, expectedCount } = runViewportSpacingCase(390)
    assert.equal(measured.length, expectedCount)
    for (const m of measured) {
      assert.equal(m.panelDisplay, 'flex', `${m.id}: active panel must use flex layout`)
      assert.equal(m.panelDirection, 'column', `${m.id}: active panel must stack vertically`)
      assert.equal(m.panelGap, '12px', `${m.id}: panel rowGap must be 12px`)
      assert.equal(m.inactiveDisplay, 'none', `${m.id}: inactive panel must stay hidden`)
      assert.equal(m.inactiveHeight, 0, `${m.id}: inactive panel height must be 0`)
      assert.equal(m.topGap, 12, `${m.id}: top spacing above subbar must be 12px`)
      assert.equal(m.subbarToNextGap, 12, `${m.id}: spacing below subbar must be 12px`)
      assert.equal(m.overflowX, false, `${m.id}: stage scroll container must not overflow horizontally`)
      if (m.sub === 'records') {
        assert.equal(m.bannerMarginBottom, '0px', `${m.id}: schedule banner must not carry compensating bottom margin`)
        assert.equal(m.filterToBannerGap, 12, `${m.id}: filterbar-to-banner gap must be 12px`)
        assert.equal(m.bannerToListGap, 12, `${m.id}: banner-to-list gap must be 12px`)
        assert.equal(m.listToPaginationGap, 12, `${m.id}: list-to-pagination gap must be 12px`)
      }
    }
  })
})
