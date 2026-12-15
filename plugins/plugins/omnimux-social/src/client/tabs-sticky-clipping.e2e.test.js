import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { STYLES as SOCIAL_STYLES } from './styles.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGES_DIR = join(HERE, '../../../../packages')
const TABS_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/tabs/Tabs.module.css'), 'utf8')
const PAGE_HEADER_CSS = readFileSync(join(PACKAGES_DIR, 'dsh-ui-kit/src/stage/PageHeader.module.css'), 'utf8')

function loadSiblingTiktokSelectionStyles() {
  const src = readFileSync(join(HERE, '../../../omnimux-tiktok-selection/src/client/styles.js'), 'utf8')
  const executable = src
    .replace(/\bexport\s+const\s+/g, 'var ')
    .replace(/\bexport\s+function\s+/g, 'function ')
  const sandbox = {}
  vm.runInNewContext(executable, sandbox)
  assert.equal(typeof sandbox.STYLES, 'string', 'omnimux-tiktok-selection STYLES must be readable')
  return sandbox.STYLES
}

const HOST_THEME_CSS = `
:where(.probe-host, .probe-host *) {
  box-sizing: content-box;
}
.probe-host[data-theme="dark"] {
  --dsw-alias-bg-base: #111215;
  --dsw-alias-bg-layer-1: #181a1f;
  --dsw-alias-bg-layer-2: #20232a;
  --dsw-alias-bg-layer-3: #2a2e37;
  --dsw-alias-card-fill: #16181d;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.08);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.14);
  --dsw-alias-label-primary: #f4f5f7;
  --dsw-alias-label-secondary: #a1a7b3;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.06);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: #5e8bff;
}
.probe-host[data-theme="light"] {
  --dsw-alias-bg-base: #f7f8fa;
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f0f2f5;
  --dsw-alias-bg-layer-3: #ffffff;
  --dsw-alias-card-fill: #ffffff;
  --dsw-alias-border-l1: rgba(15, 23, 42, 0.10);
  --dsw-alias-border-l2: rgba(15, 23, 42, 0.16);
  --dsw-alias-label-primary: #111827;
  --dsw-alias-label-secondary: #4b5563;
  --dsw-alias-interactive-bg-hover: rgba(15, 23, 42, 0.05);
  --dsw-alias-interactive-bg-active: rgba(15, 23, 42, 0.10);
  --dsw-alias-brand-primary: #2563eb;
}
`

function buildSocialStageMarkup({ width, theme, contentHeight, id }) {
  return `
  <div id="${id}" class="probe-host" data-theme="${theme}" style="width:${width}px;height:760px;">
    <div class="omnimux-social-stage" data-visible="true">
      <div class="omnimux-social-stage-body omx-stage-scroll">
        <div class="pageHeader">
          <div class="heading"><h1 class="title">社媒运营</h1></div>
        </div>
        <div class="omnimux-social-tabs-wrap omx-stage-sticky">
          <div role="tablist" class="tabs underline" data-indicator="ready" style="--ind-x:96px;--ind-w:56px;">
            <span class="indicator" aria-hidden="true"></span>
            <button type="button" role="tab" aria-selected="false" class="tabItem">
              <span class="label">账号环境</span><span class="badge">6</span>
            </button>
            <button type="button" role="tab" aria-selected="true" class="tabItem active">
              <span class="label">内容发布</span>
            </button>
            <button type="button" role="tab" aria-selected="false" class="tabItem">
              <span class="label">数据分析</span>
            </button>
            <button type="button" role="tab" aria-selected="false" class="tabItem">
              <span class="label">风控守卫</span>
            </button>
            <button type="button" role="tab" aria-selected="false" class="tabItem">
              <span class="label">运行环境</span>
            </button>
          </div>
        </div>
        <div class="omnimux-social-content">
          <div class="omnimux-social-pub-workbench">
            <aside class="omnimux-social-card omnimux-social-pub-accounts-rail" aria-label="发布账号">
              <div style="height:140px;">批量设置</div>
            </aside>
            <div class="omnimux-social-card" style="height:${contentHeight}px;">
              作品表单（${contentHeight}px）
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>`
}

const HEIGHT_CASES = [300, 560, 700, 1200]
const THEME_CASES = ['dark', 'light']
const VIEWPORT_WIDTHS = [1280, 390]

describe('omnimux-social sticky tabs clipping & rail offset geometry (Issue #917)', () => {
  for (const width of VIEWPORT_WIDTHS) {
    it(`never shrinks tabs-wrap, clips underline indicator, or collides with sticky rail at ${width}px across content heights and themes`, () => {
      const cases = []
      for (const theme of THEME_CASES) {
        for (const contentHeight of HEIGHT_CASES) {
          cases.push({ theme, contentHeight, id: `case-${width}-${theme}-${contentHeight}` })
        }
      }
      const html = cases.map((c) => buildSocialStageMarkup({ width, ...c })).join('\n')

      const measured = runStyleDomProbe({
        name: `social-tabs-sticky-${width}`,
        styles: [HOST_THEME_CSS, SOCIAL_STYLES, TABS_CSS, PAGE_HEADER_CSS].join('\n'),
        html,
        viewportHeight: 820,
        measure: function () {
          return Array.from(document.querySelectorAll('.probe-host'), (host) => {
            const scroll = host.querySelector('.omx-stage-scroll')
            const wrap = host.querySelector('.omnimux-social-tabs-wrap')
            const ind = host.querySelector('.indicator')
            const rail = host.querySelector('.omnimux-social-pub-accounts-rail')
            const cs = getComputedStyle(wrap)
            const wRect = wrap.getBoundingClientRect()
            const iRect = ind.getBoundingClientRect()
            const padBottom = wRect.bottom - (Number.parseFloat(cs.borderBottomWidth) || 0)
            const initial = {
              id: host.id,
              flexShrink: cs.flexShrink,
              overflowX: cs.overflowX,
              overflowY: cs.overflowY,
              wrapHeight: Math.round(wRect.height * 10) / 10,
              wrapClientHeight: wrap.clientHeight,
              wrapScrollHeight: wrap.scrollHeight,
              wrapClientWidth: wrap.clientWidth,
              wrapScrollWidth: wrap.scrollWidth,
              indicatorVisibleInWrap: iRect.bottom <= padBottom + 0.25,
              indicatorGapToBorder: Math.round((padBottom - iRect.bottom) * 10) / 10,
              railStickyTop: getComputedStyle(rail).top,
            }
            scroll.scrollTop = 320
            const wRectScrolled = wrap.getBoundingClientRect()
            const rRectScrolled = rail.getBoundingClientRect()
            return {
              ...initial,
              railGapWhenScrolled: Math.round((rRectScrolled.top - wRectScrolled.bottom) * 10) / 10,
            }
          })
        },
      })

      assert.equal(measured.length, cases.length)
      const firstHeight = measured[0].wrapHeight
      for (const m of measured) {
        assert.equal(m.indicatorVisibleInWrap, true, `${m.id}: active underline indicator clipped`)
        assert.equal(m.wrapHeight, firstHeight, `${m.id}: height must not shift between short and overflowing content`)
      }
      for (const m of measured) {
        assert.equal(m.wrapHeight, 51, `${m.id}: tabs-wrap height must stay 51px (got ${m.wrapHeight})`)
        assert.equal(
          m.wrapScrollHeight,
          m.wrapClientHeight,
          `${m.id}: tabs-wrap must not create vertical overflow scroll (${m.wrapScrollHeight} vs ${m.wrapClientHeight})`,
        )
        assert.ok(
          Math.abs(m.indicatorGapToBorder) <= 0.5,
          `${m.id}: underline indicator must sit flush on bottom border, got gap=${m.indicatorGapToBorder}px`,
        )
        assert.equal(m.flexShrink, '0', `${m.id}: tabs-wrap must have flex-shrink: 0`)
        assert.equal(m.overflowY, 'hidden', `${m.id}: tabs-wrap must declare overflow-y: hidden`)
        if (width === 1280) {
          assert.equal(m.railStickyTop, '65px', `${m.id}: sticky accounts rail top offset must be 65px`)
          if (m.id.endsWith('-1200')) {
            assert.ok(
              m.railGapWhenScrolled >= 12,
              `${m.id}: scrolled sticky rail must keep >= 12px clearance below sticky tabs (got ${m.railGapWhenScrolled}px)`,
            )
          }
        }
        if (width === 390) {
          assert.ok(
            m.wrapScrollWidth > m.wrapClientWidth,
            `${m.id}: 390px narrow container should trigger horizontal scrolling on tabs-wrap`,
          )
        }
      }
    })
  }

  it('sibling path: omnimux-tiktok-selection sticky tabs-wrap resists flex-shrink even with overflow-x: auto', () => {
    const ttselStyles = loadSiblingTiktokSelectionStyles()
    const html = [300, 900].map((contentHeight) => `
      <div id="ttsel-${contentHeight}" class="probe-host" data-theme="dark" style="width:390px;height:760px;">
        <div class="omnimux-ttsel-stage" data-visible="true">
          <div class="omnimux-ttsel-stage-body omx-stage-scroll">
            <div class="pageHeader"><div class="heading"><h1 class="title">TikTok 跟爆选品</h1></div></div>
            <div class="omnimux-ttsel-tabs-wrap omx-stage-sticky" style="overflow-x:auto;">
              <div role="tablist" class="tabs underline" data-indicator="ready" style="--ind-x:4px;--ind-w:64px;">
                <span class="indicator" aria-hidden="true"></span>
                <button type="button" role="tab" aria-selected="true" class="tabItem active"><span class="label">选品发现</span></button>
                <button type="button" role="tab" aria-selected="false" class="tabItem"><span class="label">三关复核</span></button>
                <button type="button" role="tab" aria-selected="false" class="tabItem"><span class="label">选品库</span></button>
              </div>
            </div>
            <div class="omnimux-ttsel-content">
              <div style="height:${contentHeight}px;">panel</div>
            </div>
          </div>
        </div>
      </div>`).join('\n')

    const measured = runStyleDomProbe({
      name: 'ttsel-tabs-sticky-sibling',
      styles: [HOST_THEME_CSS, ttselStyles, TABS_CSS, PAGE_HEADER_CSS].join('\n'),
      html,
      viewportHeight: 820,
      measure: function () {
        return Array.from(document.querySelectorAll('.probe-host'), (host) => {
          const wrap = host.querySelector('.omnimux-ttsel-tabs-wrap')
          const ind = host.querySelector('.indicator')
          const cs = getComputedStyle(wrap)
          const wRect = wrap.getBoundingClientRect()
          const iRect = ind.getBoundingClientRect()
          const padBottom = wRect.bottom - (Number.parseFloat(cs.borderBottomWidth) || 0)
          return {
            id: host.id,
            flexShrink: cs.flexShrink,
            wrapHeight: Math.round(wRect.height * 10) / 10,
            wrapClientHeight: wrap.clientHeight,
            wrapScrollHeight: wrap.scrollHeight,
            indicatorVisibleInWrap: iRect.bottom <= padBottom + 0.25,
          }
        })
      },
    })

    assert.equal(measured.length, 2)
    for (const m of measured) {
      assert.equal(m.flexShrink, '0', `${m.id}: .omx-stage-sticky must enforce flex-shrink: 0`)
      assert.equal(m.wrapHeight, 51, `${m.id}: sibling tabs-wrap height must stay 51px`)
      assert.equal(m.wrapScrollHeight, m.wrapClientHeight, `${m.id}: sibling tabs-wrap must not gain vertical overflow`)
      assert.equal(m.indicatorVisibleInWrap, true, `${m.id}: sibling indicator clipped`)
    }
  })
})
