import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const TOOLBAR_CSS = readFileSync(join(HERE, 'Toolbar.module.css'), 'utf8')
const TABS_CSS = readFileSync(join(HERE, '../tabs/Tabs.module.css'), 'utf8')

const HARNESS_CSS = `
:where(.toolbar-probe-host, .toolbar-probe-host *) {
  box-sizing: content-box;
}
.toolbar-probe-host[data-theme="dark"] {
  --dsw-alias-bg-base: #111215;
  --dsw-alias-bg-layer-1: #181a1f;
  --dsw-alias-bg-layer-3: #2a2e37;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-label-primary: #f4f5f7;
  --dsw-alias-label-secondary: #a1a7b3;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.06);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: #5e8bff;
}
.toolbar-probe-host[data-theme="light"] {
  --dsw-alias-bg-base: #f7f8fa;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-alias-border-l1: rgba(15, 23, 42, 0.10);
  --dsw-alias-label-primary: #111827;
  --dsw-alias-label-secondary: #4b5563;
  --dsw-alias-interactive-bg-hover: rgba(15, 23, 42, 0.05);
  --dsw-alias-interactive-bg-active: rgba(15, 23, 42, 0.10);
  --dsw-alias-brand-primary: #2563eb;
}
.flex-scroll-stage {
  height: 480px;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--dsw-alias-bg-base);
}
.stage-header-fixed {
  flex: none;
  height: 56px;
}
.omx-stage-sticky {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, #111215);
  flex-shrink: 0;
}
`

function buildToolbarCase({ id, width, theme, contentHeight, wrappedSticky }) {
  const toolbarMarkup = `
    <div role="toolbar" class="bar" data-toolbar-probe="${id}">
      <div class="left">
        <div role="tablist" class="tabs underline" data-indicator="ready" style="--ind-x:4px;--ind-w:48px;">
          <span class="indicator" aria-hidden="true"></span>
          <button type="button" role="tab" aria-selected="true" class="tabItem active"><span class="label">本地项目</span></button>
          <button type="button" role="tab" aria-selected="false" class="tabItem"><span class="label">AI 应用</span></button>
          <button type="button" role="tab" aria-selected="false" class="tabItem"><span class="label">团队模板</span></button>
        </div>
      </div>
      <div class="right">
        <button type="button" style="height:28px;padding:0 10px;">新建</button>
      </div>
    </div>`

  return `
    <div id="${id}" class="toolbar-probe-host" data-theme="${theme}" style="width:${width}px;">
      <div class="flex-scroll-stage">
        <div class="stage-header-fixed">Header</div>
        ${wrappedSticky ? `<div class="omx-stage-sticky">${toolbarMarkup}</div>` : toolbarMarkup}
        <div style="padding:12px;">
          <div style="height:${contentHeight}px;">content (${contentHeight}px)</div>
        </div>
      </div>
    </div>`
}

describe('dsh-ui-kit Toolbar flex-shrink layout guard (Issue #917)', () => {
  for (const width of [1280, 390]) {
    it(`preserves 48px height and unclipped underline tabs inside vertical flex scroll stages at ${width}px`, () => {
      const cases = []
      for (const theme of ['dark', 'light']) {
        for (const contentHeight of [200, 700, 1400]) {
          for (const wrappedSticky of [false, true]) {
            cases.push({
              id: `tb-${width}-${theme}-${contentHeight}-${wrappedSticky ? 'sticky' : 'direct'}`,
              width,
              theme,
              contentHeight,
              wrappedSticky,
            })
          }
        }
      }
      const html = cases.map(buildToolbarCase).join('\n')

      const measured = runStyleDomProbe({
        name: `toolbar-flex-shrink-${width}`,
        styles: [HARNESS_CSS, TOOLBAR_CSS, TABS_CSS].join('\n'),
        html,
        viewportHeight: 820,
        measure: function () {
          return Array.from(document.querySelectorAll('.toolbar-probe-host'), (host) => {
            const bar = host.querySelector('[role="toolbar"]')
            const ind = host.querySelector('.indicator')
            const cs = getComputedStyle(bar)
            const bRect = bar.getBoundingClientRect()
            const iRect = ind.getBoundingClientRect()
            return {
              id: host.id,
              flexShrink: cs.flexShrink,
              height: Math.round(bRect.height * 10) / 10,
              indicatorVisibleInBar: iRect.bottom <= bRect.bottom + 0.25,
            }
          })
        },
      })

      assert.equal(measured.length, cases.length)
      for (const m of measured) {
        assert.equal(m.height, 48, `${m.id}: Toolbar .bar height must stay 48px (got ${m.height})`)
        assert.equal(m.indicatorVisibleInBar, true, `${m.id}: Tabs indicator inside Toolbar must not be clipped`)
      }
      for (const m of measured) {
        assert.equal(m.flexShrink, '0', `${m.id}: Toolbar .bar must declare flex-shrink: 0`)
      }
    })
  }
})
