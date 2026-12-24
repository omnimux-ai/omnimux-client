import assert from 'node:assert/strict'
import { dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

/**
 * Real Chromium regression test for right-sidebar tab max-width capping (Issue #1183).
 *
 * Bundles the real `syncNativeRightbarControls` and `installSidebarToggleTopbar`
 * from `./sidebar-toggle-topbar.js`, mirrors the 4-layer runtime DOM, upstream
 * `dockkit.module.css` rules, host `svg { display: block }`, and BOTH
 * `border-box` and explicit `content-box` reset cases.
 */

const HERE = dirname(fileURLToPath(import.meta.url))
const LONG_DOUYIN_TITLE = '情商和幽默都能练，别着急慢慢来，我陪你一起练 #娱乐直播 #直播技巧 #主播真正的才艺 - 抖音'

const RUNTIME_BUNDLE = esbuild.buildSync({
  absWorkingDir: HERE,
  stdin: {
    contents: `
      import { syncNativeRightbarControls, installSidebarToggleTopbar } from './sidebar-toggle-topbar.js'
      window.__SIDEBAR_TAB_RUNTIME = { syncNativeRightbarControls, installSidebarToggleTopbar }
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

const GLOBE_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.3"/></svg>'
const CLOSE_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.5"/></svg>'
const PLUS_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.5"/></svg>'
const FOLDER_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M2 4h5l1 1.5H14V13H2V4Z" stroke="currentColor" stroke-width="1.3"/></svg>'

const STYLES = `
  /* Restore host default svg display:block so inline-block override is actually tested */
  svg { display: block; }
  /* Restore content-box inside .cb-probe so we prove border-box does not rely on fixture reset */
  :where(.cb-probe, .cb-probe *) { box-sizing: content-box; }
  html, body {
    margin: 0;
    padding: 0;
    font: 13px/1.4 system-ui, -apple-system, 'PingFang SC', sans-serif;
    background: #151517;
    color: #f9fafb;
  }
  .probe-pane { width: 960px; background: #1b1b1c; }
  .probe-pane-narrow { width: 390px; background: #1b1b1c; }
  .probe-float { width: 360px; background: #2c2c2e; }

  /* Mirror upstream ui-dockkit dockkit.module.css */
  ._tabStrip_dk {
    display: flex;
    flex: none;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 10px 6px 0 10px;
  }
  ._stripTabs_dk {
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    min-width: 0;
    overflow-x: auto;
    overflow-y: hidden;
  }
  ._stripFill_dk { flex: 1 1 0; min-width: 0; }
  ._tab_dk {
    position: relative;
    display: flex;
    flex: 0 1 auto;
    align-items: center;
    min-width: 80px;
    max-width: 170px;
    height: 28px;
    padding: 0 10px;
    font-size: 13px;
    line-height: 1;
    white-space: nowrap;
    border-radius: 8px;
  }
  ._tabTitle_dk {
    display: flex;
    flex: 1 1 auto;
    gap: 5px;
    align-items: center;
    min-width: 0;
    overflow: hidden;
    line-height: 1.4;
    mask-image: linear-gradient(to right, black calc(100% - 16px), transparent);
  }
  ._tabClose_dk {
    position: absolute;
    top: 4px;
    right: 4px;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    background: transparent;
  }
  ._addTab_dk, ._iconBtn_dk {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    background: transparent;
  }
  ._floatHeader_dk {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 40px;
    padding: 6px 6px 6px 10px;
  }
  ._floatTitle_dk { flex: 0 1 auto; }

  /* Mirror ui-sidebar-right inner wrapper */
  ._tabTitle_sr { display: contents; }

  /* Mirror TerminalTitle badge and input */
  ._badge_t {
    display: inline-flex;
    flex: none;
    align-items: center;
    padding: 0 4px;
    font-size: 11px;
    line-height: 16px;
  }
  ._title_t {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  ._name_t {
    width: 120px;
    min-width: 48px;
    max-width: 100%;
    padding: 0 4px;
    box-sizing: border-box;
  }

  /* Unrelated sibling component whose class contains _tab_ outside dockkit */
  .SegmentedTabs_tab_xyz {
    padding: 0 12px;
    max-width: none;
  }
`

function renderTab({ id, label, icon = '', quiet = false, withInput = false, badge = '', isTerminal = false }) {
  const badgeHtml = badge ? `<span class="_badge_t">${badge}</span>` : ''
  const inner = withInput
    ? `${icon}${badgeHtml}<input class="_name_t" value="${label}" />`
    : isTerminal
      ? `${icon}${badgeHtml}<span class="_title_t">${label}</span>`
      : `${icon}${badgeHtml}${label}`
  const close = quiet
    ? ''
    : `<button type="button" class="_tabClose_dk" data-dockkit-tab-close="${id}" aria-label="关闭">${CLOSE_SVG}</button>`
  return `
    <div role="tab" aria-selected="true" class="_tab_dk" data-dockkit-tab="${id}"${quiet ? ' data-dockkit-tab-quiet="true"' : ''}>
      <span class="_tabTitle_dk" data-dockkit-tab-title>
        <span class="_tabTitle_sr" data-sidebar-right-tab="${id}">
          <div data-slot="sidebar.right.pane.tab.title" style="display:contents;">${inner}</div>
        </span>
      </span>
      ${close}
    </div>`
}

const FIXTURE_HTML = `
  <div class="probe-pane">
    <div class="_tabStrip_dk" data-dockkit-strip="wide">
      <div class="_stripTabs_dk" data-dockkit-strip-tabs="wide">
        ${renderTab({ id: 'long-browser', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
        ${renderTab({ id: 'short-assets', label: '资产库' })}
        ${renderTab({ id: 'short-canvas', label: '创作画布' })}
        ${renderTab({ id: 'short-files', label: '文件', icon: FOLDER_SVG })}
        ${renderTab({ id: 'long-term', label: 'very-long-terminal-session-name-here', icon: FOLDER_SVG, badge: 'Agent', isTerminal: true })}
        ${renderTab({ id: 'rename-term', label: '终端', icon: FOLDER_SVG, badge: 'Agent', withInput: true })}
      </div>
      <button type="button" class="_addTab_dk" data-dockkit-add-tab="wide" aria-label="新建">${PLUS_SVG}</button>
      <div class="_stripFill_dk"></div>
      <button type="button" class="_iconBtn_dk" data-dockkit-split-button="wide" aria-label="分栏">${FOLDER_SVG}</button>
    </div>
  </div>

  <div class="probe-pane cb-probe">
    <div class="_tabStrip_dk" data-dockkit-strip="contentbox">
      <div class="_stripTabs_dk" data-dockkit-strip-tabs="contentbox">
        ${renderTab({ id: 'cb-long', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
      </div>
      <button type="button" class="_addTab_dk" data-dockkit-add-tab="contentbox" aria-label="新建">${PLUS_SVG}</button>
      <div class="_stripFill_dk"></div>
    </div>
  </div>

  <div class="probe-pane-narrow">
    <div class="_tabStrip_dk" data-dockkit-strip="narrow">
      <div class="_stripTabs_dk" data-dockkit-strip-tabs="narrow">
        ${renderTab({ id: 'n1', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
        ${renderTab({ id: 'n2', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
        ${renderTab({ id: 'n3', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
        ${renderTab({ id: 'n4', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG })}
      </div>
      <button type="button" class="_addTab_dk" data-dockkit-add-tab="narrow" aria-label="新建">${PLUS_SVG}</button>
      <div class="_stripFill_dk"></div>
      <button type="button" class="_iconBtn_dk" data-dockkit-split-button="narrow" aria-label="分栏">${FOLDER_SVG}</button>
    </div>
  </div>

  <div class="probe-pane">
    <div class="_tabStrip_dk" data-dockkit-strip="quiet">
      <div class="_stripTabs_dk" data-dockkit-strip-tabs="quiet">
        ${renderTab({ id: 'quiet-long', label: LONG_DOUYIN_TITLE, icon: GLOBE_SVG, quiet: true })}
      </div>
      <div class="_stripFill_dk"></div>
    </div>
  </div>

  <div class="probe-float">
    <header class="_floatHeader_dk" data-dockkit-float-grip="f1">
      <div class="_tab_dk _floatTitle_dk" data-dockkit-float-title>
        <span class="_tabTitle_dk" data-dockkit-tab-title>
          <span class="_tabTitle_sr" data-sidebar-right-tab="f1">
            <div data-slot="sidebar.right.pane.tab.title" style="display:contents;">${GLOBE_SVG}${LONG_DOUYIN_TITLE}</div>
          </span>
        </span>
      </div>
      <div class="_stripFill_dk"></div>
      <button type="button" class="_iconBtn_dk" data-dockkit-float-dock="f1" aria-label="停靠">${FOLDER_SVG}</button>
      <button type="button" class="_iconBtn_dk" data-dockkit-float-close="f1" aria-label="关闭">${CLOSE_SVG}</button>
    </header>
  </div>

  <div class="unrelated-host">
    <button type="button" class="SegmentedTabs_tab_xyz" id="unrelated-tab">这是一个不会被 dockkit 样式命中的长按钮标签文字</button>
  </div>

  <script>${RUNTIME_BUNDLE}</script>
`

test('e2e: right-sidebar tab caps at 200px with ellipsis, single-line icon, no selector leak, and overflow tooltip', () => {
  const result = runStyleDomProbe({
    name: 'sidebar-tab-max-width',
    styles: STYLES,
    html: FIXTURE_HTML,
    viewportHeight: 600,
    measure: `() => {
      window.__SIDEBAR_TAB_RUNTIME.syncNativeRightbarControls(document);
      const cleanup = window.__SIDEBAR_TAB_RUNTIME.installSidebarToggleTopbar(document);
      try {
        const rect = (el) => {
          const r = el.getBoundingClientRect();
          return {
            left: Math.round(r.left * 100) / 100,
            right: Math.round(r.right * 100) / 100,
            top: Math.round(r.top * 100) / 100,
            bottom: Math.round(r.bottom * 100) / 100,
            width: Math.round(r.width * 100) / 100,
            height: Math.round(r.height * 100) / 100,
          };
        };
        const longTab = document.querySelector('[data-dockkit-tab="long-browser"]');
        const longTitle = longTab.querySelector('[data-dockkit-tab-title]');
        const longInner = longTitle.querySelector('[data-sidebar-right-tab]');
        const longSvg = longTitle.querySelector('svg');
        const longClose = longTab.querySelector('[data-dockkit-tab-close]');
        const wideStrip = document.querySelector('[data-dockkit-strip="wide"]');
        const wideAdd = document.querySelector('[data-dockkit-add-tab="wide"]');

        const shortIds = ['short-assets', 'short-canvas', 'short-files'];
        const shorts = shortIds.map((id) => {
          const tab = document.querySelector('[data-dockkit-tab="' + id + '"]');
          const title = tab.querySelector('[data-dockkit-tab-title]');
          title.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
          return {
            id,
            width: rect(tab).width,
            scrollW: title.scrollWidth,
            clientW: title.clientWidth,
            maskImage: getComputedStyle(title).maskImage,
            tooltip: title.getAttribute('title'),
          };
        });

        longTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        const longTermTab = document.querySelector('[data-dockkit-tab="long-term"]');
        const longTermTitle = longTermTab.querySelector('[data-dockkit-tab-title]');
        longTermTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        const renameTab = document.querySelector('[data-dockkit-tab="rename-term"]');
        const renameTitle = renameTab.querySelector('[data-dockkit-tab-title]');
        const renameInput = renameTitle.querySelector('input');
        renameTitle.setAttribute('title', 'stale');
        renameTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));

        const cbTab = document.querySelector('[data-dockkit-tab="cb-long"]');
        const narrowStrip = document.querySelector('[data-dockkit-strip="narrow"]');
        const narrowTabsBox = document.querySelector('[data-dockkit-strip-tabs="narrow"]');
        const narrowAdd = document.querySelector('[data-dockkit-add-tab="narrow"]');
        const narrowSplit = document.querySelector('[data-dockkit-split-button="narrow"]');
        const narrowTabs = Array.from(narrowTabsBox.querySelectorAll('[data-dockkit-tab]')).map((el) => rect(el).width);

        const quietTab = document.querySelector('[data-dockkit-tab="quiet-long"]');
        const floatHeader = document.querySelector('[data-dockkit-float-grip="f1"]');
        const floatTitle = document.querySelector('[data-dockkit-float-title]');
        const floatDock = document.querySelector('[data-dockkit-float-dock="f1"]');
        const floatClose = document.querySelector('[data-dockkit-float-close="f1"]');
        const unrelated = document.getElementById('unrelated-tab');

        return {
          long: {
            tab: rect(longTab),
            title: rect(longTitle),
            svg: rect(longSvg),
            close: rect(longClose),
            strip: rect(wideStrip),
            add: rect(wideAdd),
            scrollW: longTitle.scrollWidth,
            clientW: longTitle.clientWidth,
            textOverflow: getComputedStyle(longTitle).textOverflow,
            overflowX: getComputedStyle(longTitle).overflowX,
            innerDisplay: getComputedStyle(longInner).display,
            svgDisplay: getComputedStyle(longSvg).display,
            boxSizing: getComputedStyle(longTab).boxSizing,
            tooltip: longTitle.getAttribute('title'),
          },
          shorts,
          longTerm: {
            width: rect(longTermTab).width,
            tooltip: longTermTitle.getAttribute('title'),
          },
          rename: {
            tooltip: renameTitle.getAttribute('title'),
            titleDisplay: getComputedStyle(renameTitle).display,
            titleRight: rect(renameTitle).right,
            inputRight: rect(renameInput).right,
            scrollW: renameTitle.scrollWidth,
            clientW: renameTitle.clientWidth,
          },
          contentBoxLongWidth: rect(cbTab).width,
          contentBoxSizing: getComputedStyle(cbTab).boxSizing,
          narrow: {
            tabs: narrowTabs,
            stripRight: rect(narrowStrip).right,
            addRight: rect(narrowAdd).right,
            splitRight: rect(narrowSplit).right,
            canScroll: narrowTabsBox.scrollWidth > narrowTabsBox.clientWidth,
          },
          quiet: {
            width: rect(quietTab).width,
            boxSizing: getComputedStyle(quietTab).boxSizing,
            paddingRight: getComputedStyle(quietTab).paddingRight,
          },
          float: {
            width: rect(floatTitle).width,
            boxSizing: getComputedStyle(floatTitle).boxSizing,
            paddingRight: getComputedStyle(floatTitle).paddingRight,
            headerRight: rect(floatHeader).right,
            dockRight: rect(floatDock).right,
            closeRight: rect(floatClose).right,
          },
          unrelated: {
            paddingRight: getComputedStyle(unrelated).paddingRight,
            maxWidth: getComputedStyle(unrelated).maxWidth,
          },
          tooltipAfterCleanup: (() => {
            cleanup();
            longTitle.removeAttribute('title');
            longTitle.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
            return longTitle.getAttribute('title');
          })(),
        };
      } finally {
        cleanup();
      }
    }`,
  })

  // 1. Long browser tab capped at 200px with native ellipsis and preserved display:contents wrapper
  assert.ok(result.long.tab.width >= 198 && result.long.tab.width <= 200, `long browser tab width should be ~200px, got ${result.long.tab.width}`)
  assert.ok(result.long.scrollW > result.long.clientW, `long title should overflow clientWidth (${result.long.scrollW} <= ${result.long.clientW})`)
  assert.equal(result.long.textOverflow, 'ellipsis')
  assert.equal(result.long.overflowX, 'hidden')
  assert.equal(result.long.innerDisplay, 'contents')

  // 2. Leading SVG icon stays inline on the same single line despite host svg { display: block }
  assert.equal(result.long.svgDisplay, 'inline-block')
  assert.equal(result.long.tab.height, 28)
  assert.ok(result.long.svg.height <= 16, `svg height should stay <= 16, got ${result.long.svg.height}`)
  assert.ok(result.long.svg.right < result.long.title.right, 'svg must stay inside title box')
  assert.ok(result.long.title.height <= 24, `title box must stay single line, got ${result.long.title.height}`)

  // 3. Title stays strictly left of close button, and + button remains inside strip
  assert.ok(result.long.title.right <= result.long.close.left, `title (${result.long.title.right}) overlaps close (${result.long.close.left})`)
  assert.ok(result.long.add.right <= result.long.strip.right, `add button (${result.long.add.right}) overflows strip (${result.long.strip.right})`)

  // 4. Short tabs stay untruncated with zero mask fade and zero tooltip
  for (const s of result.shorts) {
    assert.ok(s.scrollW <= s.clientW + 1, `${s.id} should not truncate (${s.scrollW} > ${s.clientW})`)
    assert.equal(s.maskImage, 'none', `${s.id} must not fade short label`)
    assert.ok(s.width >= 80 && s.width <= 140, `${s.id} width out of [80,140]: ${s.width}`)
    assert.equal(s.tooltip, null, `${s.id} must not set tooltip when untruncated`)
  }

  // 5. Tooltip sets full text on truncated tab, excludes terminal badge text, clears on rename input, and unbinds on cleanup
  assert.equal(result.long.tooltip, LONG_DOUYIN_TITLE)
  assert.ok(result.longTerm.width <= 200, `terminal tab width should be <= 200px, got ${result.longTerm.width}`)
  assert.equal(result.longTerm.tooltip, 'very-long-terminal-session-name-here')
  assert.equal(result.rename.tooltip, null)
  assert.equal(result.rename.titleDisplay, 'flex')
  assert.ok(result.rename.inputRight <= result.rename.titleRight + 0.5, `rename input (${result.rename.inputRight}) clipped past title (${result.rename.titleRight})`)
  assert.ok(result.rename.scrollW <= result.rename.clientW + 1, `rename title overflows (${result.rename.scrollW} > ${result.rename.clientW})`)
  assert.equal(result.tooltipAfterCleanup, null)

  // 6. Content-box reset container still enforces border-box and caps tab at <= 200px
  assert.equal(result.long.boxSizing, 'border-box')
  assert.equal(result.contentBoxSizing, 'border-box')
  assert.ok(result.contentBoxLongWidth <= 200, `content-box tab should still cap at 200px, got ${result.contentBoxLongWidth}`)

  // 7. Narrow 390px pane shrinks tabs into [80, 200], scrolls strip, and keeps chrome inside strip
  assert.ok(result.narrow.tabs.every((w) => w >= 80 && w <= 200), `narrow tabs out of [80,200]: ${result.narrow.tabs}`)
  assert.equal(result.narrow.canScroll, true, 'narrow strip with 4 long tabs must be scrollable')
  assert.ok(result.narrow.addRight <= result.narrow.stripRight, 'narrow + button must stay inside strip')
  assert.ok(result.narrow.splitRight <= result.narrow.stripRight, 'narrow split button must stay inside strip')

  // 8. Quiet lone tab & float header enforce border-box and cap at 200px with symmetric 10px padding-right
  assert.equal(result.quiet.boxSizing, 'border-box')
  assert.ok(result.quiet.width <= 200, `quiet tab width should be <= 200px, got ${result.quiet.width}`)
  assert.equal(result.quiet.paddingRight, '10px')
  assert.equal(result.float.boxSizing, 'border-box')
  assert.ok(result.float.width <= 200, `float title width should be <= 200px, got ${result.float.width}`)
  assert.equal(result.float.paddingRight, '10px')
  assert.ok(result.float.dockRight <= result.float.headerRight, 'float dock button must stay inside header')
  assert.ok(result.float.closeRight <= result.float.headerRight, 'float close button must stay inside header')

  // 9. Zero selector leakage onto unrelated _tab_ siblings outside dockkit
  assert.notEqual(result.unrelated.paddingRight, '28px')
  assert.equal(result.unrelated.maxWidth, 'none')
})
