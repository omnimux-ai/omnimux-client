import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { HUB_CSS } from './styles.js'
import { ensureComposerCompactChrome, syncPermissionTriggerChrome } from './composer-compact.js'

const MARKET_CSS_SOURCE = readFileSync(
  new URL('../../../omnimux-market/src/client/css.js', import.meta.url),
  'utf8',
)

function extractMarketCss(source) {
  const start = source.indexOf('`')
  const end = source.lastIndexOf('`')
  assert.ok(start >= 0 && end > start, 'omnimux-market css.js must contain CSS template literal')
  return source.slice(start + 1, end)
}

function mountComposerDom() {
  // Mirrors real upstream DSH 0.3.0-rc.4 DOM: Menu wraps the permission button
  // in a span and does NOT emit aria-haspopup="menu" on the button itself.
  const dom = new JSDOM(`
    <!DOCTYPE html>
    <html data-omnimux-composer-density="full">
      <head></head>
      <body>
        <div data-composer-card>
          <div class="SdlYUW_row">
            <div class="SdlYUW_tools">
              <button type="button" class="SdlYUW_add" aria-label="添加指令">+</button>
              <div class="SdlYUW_modes">
                <div data-slot="conversation.input.permission" data-plugin="@deepseek-ai/dsh-client-ui-permission-presets" style="display: contents;">
                  <span class="aej_ha_root" style="anchor-name: --dsh-menu-trigger-test;">
                    <button type="button" class="iiGiKG_trigger" aria-label="访问模式，当前：工作区内修改">
                      <span class="iiGiKG_triggerIcon" aria-hidden="true">
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                          <path d="M5.5 6.5H10.5M5.5 10H8.5" stroke="currentColor" />
                        </svg>
                      </span>
                      <span class="iiGiKG_triggerLabel">工作区内修改</span>
                      <span class="iiGiKG_chevron" aria-hidden="true"><svg width="14" height="14"></svg></span>
                    </button>
                  </span>
                </div>
                <div data-slot="conversation.input.plan" data-plugin="@deepseek-ai/dsh-client-ui-plan" style="display: contents;">
                  <span class="PlanModeControl_wrap">
                    <button type="button" class="PlanModeControl_chip" aria-label="退出计划模式">计划中</button>
                  </span>
                </div>
              </div>
              <div data-slot="conversation.input.left">
                <div class="sh-picker-wrap">
                  <button type="button" class="sh-picker-trigger" data-omnimux-skill-picker aria-label="技能">
                    <span class="sh-picker-trigger-label">技能</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </body>
    </html>
  `)
  const { window } = dom
  const { document } = window

  const hubStyle = document.createElement('style')
  hubStyle.id = 'omnimux-hub-styles'
  hubStyle.textContent = HUB_CSS
  document.head.appendChild(hubStyle)

  const marketStyle = document.createElement('style')
  marketStyle.id = 'omnimux-market-styles'
  marketStyle.textContent = extractMarketCss(MARKET_CSS_SOURCE)
  document.head.appendChild(marketStyle)

  const compactStyle = ensureComposerCompactChrome(document)
  return { dom, window, document, compactStyle }
}

describe('composer permission icon button E2E (issue #1154)', () => {
  it('keeps permission button visible, ordered right of Skills, and isolated from PlanChip across HUB, market, and compact CSS', () => {
    const { window, document, compactStyle } = mountComposerDom()
    const addBtn = document.querySelector('[data-composer-card] button[class*="add"]')
    const leftSlot = document.querySelector('[data-composer-card] [data-slot="conversation.input.left"]')
    const modesEl = document.querySelector('[data-composer-card] [class*="modes"]')
    const permBtn = document.querySelector('[data-composer-card] [data-slot="conversation.input.permission"] button')
    const permLabel = permBtn.querySelector('[class*="triggerLabel"]')
    const permChevron = permBtn.querySelector('[class*="chevron"]')
    const planBtn = document.querySelector('[data-composer-card] [data-slot="conversation.input.plan"] button')

    assert.equal(permBtn.getAttribute('aria-haspopup'), null)
    assert.notEqual(window.getComputedStyle(permBtn).display, 'none')
    assert.equal(window.getComputedStyle(addBtn).order, '0')
    assert.equal(window.getComputedStyle(leftSlot).order, '1')
    assert.equal(window.getComputedStyle(modesEl).order, '2')

    assert.equal(window.getComputedStyle(permBtn).height, '28px')
    assert.equal(window.getComputedStyle(permBtn).minWidth, '28px')
    assert.equal(window.getComputedStyle(permBtn).borderRadius, '9999px')

    // PlanChip must stay unaffected (no forced 28x28 collapse or transparent reset).
    assert.notEqual(window.getComputedStyle(planBtn).width, '28px')
    assert.notEqual(window.getComputedStyle(planBtn).display, 'none')

    // Verify icon-only label/chevron collapse rule uses the real slot anchor without aria-haspopup.
    const css = compactStyle.textContent
    assert.match(
      css,
      /\[data-composer-card\] \[data-slot="conversation\.input\.permission"\] button:has\(\[class\*="triggerIcon"\]\) \[class\*="triggerLabel"\],\s*\[data-composer-card\] \[data-slot="conversation\.input\.permission"\] button:has\(\[class\*="triggerIcon"\]\) \[class\*="chevron"\]\{\s*display:none!important;\s*\}/,
    )
    assert.equal(permLabel.textContent, '工作区内修改')
    assert.ok(permChevron)
  })

  it('syncs tooltip and high-risk state across real permission markup without touching PlanChip or upstream auto title', () => {
    const { document } = mountComposerDom()
    const permBtn = document.querySelector('[data-composer-card] [data-slot="conversation.input.permission"] button')
    const planBtn = document.querySelector('[data-composer-card] [data-slot="conversation.input.plan"] button')

    syncPermissionTriggerChrome(document)
    assert.equal(permBtn.getAttribute('title'), '访问模式，当前：工作区内修改')
    assert.equal(permBtn.getAttribute('data-omnimux-perm-title'), '访问模式，当前：工作区内修改')
    assert.equal(permBtn.getAttribute('data-omnimux-permission-risk'), null)
    assert.equal(planBtn.getAttribute('title'), null)

    // Switch to danger-full-access (FullAccessArtwork path signature).
    permBtn.setAttribute('aria-label', '访问模式，当前：完全权限')
    permBtn.querySelector('svg').innerHTML = '<path d="M8 4.5V10" stroke="currentColor" />'
    syncPermissionTriggerChrome(document)
    assert.equal(permBtn.getAttribute('title'), '访问模式，当前：完全权限')
    assert.equal(permBtn.getAttribute('data-omnimux-permission-risk'), 'high')

    // Switch to read-only: risk clears and owned title updates.
    permBtn.setAttribute('aria-label', '访问模式，当前：仅可查看')
    permBtn.querySelector('svg').innerHTML = '<path d="M5 8L7 10L11 5" stroke="currentColor" />'
    syncPermissionTriggerChrome(document)
    assert.equal(permBtn.getAttribute('title'), '访问模式，当前：仅可查看')
    assert.equal(permBtn.getAttribute('data-omnimux-permission-risk'), null)

    // Upstream auto description must not be overwritten.
    permBtn.setAttribute('aria-label', '访问模式，当前：自动审查')
    permBtn.setAttribute('title', '无沙箱运行；每次原生工具调用前由同一模型进行实验性审查。')
    syncPermissionTriggerChrome(document)
    assert.equal(permBtn.getAttribute('title'), '无沙箱运行；每次原生工具调用前由同一模型进行实验性审查。')
  })
})
