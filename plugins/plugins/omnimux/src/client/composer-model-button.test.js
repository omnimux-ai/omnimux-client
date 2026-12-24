import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import {
  MODEL_COMPACT_ATTR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  MODEL_COMPACT_HARD_MIN_WIDTH_PX,
  MODEL_TRIGGER_LABEL_VAR,
  estimateModelExpandedWidth,
  findModelTriggerButton,
  measureRowRequiredWidth,
  resetModelButtonCompactState,
  resolveModelButtonCompact,
  resolveModelTriggerLabel,
  syncModelButtonCompact,
  syncModelTriggerLocale,
} from './composer-model-button.js'

afterEach(() => {
  resetModelButtonCompactState()
})

function stubStyle(win, map) {
  const orig = win.getComputedStyle.bind(win)
  win.getComputedStyle = (node) => {
    const base = orig(node)
    const over = map.get(node)
    if (!over) return base
    return new Proxy(base, {
      get(target, prop) {
        if (Object.hasOwn(over, prop)) return over[prop]
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
}

function setRect(el, width, height = 28) {
  el.getBoundingClientRect = () => ({ width, height, left: 0, right: width, top: 0, bottom: height })
}

function createCardFixture({
  cardWidth = 800,
  rowWidth = 800,
  rowPadding = 8,
  rowGap = 12,
  toolsRectWidth = 650,
  skillBtnWidth = 58,
  chipWidth = 0,
  chipLabelScrollWidth = 0,
  chipLabelMaxWidth = '130px',
  modelRectWidth = 60,
  modelDisplay = 'inline-flex',
  modelRootDisplay = 'block',
  inlineDensity = null,
  emptyModes = true,
  lang = 'zh-CN',
} = {}) {
  const dom = new JSDOM(`<!doctype html><html lang="${lang}"><body>
    <div data-composer-card>
      <div class="b_row">
        <div class="b_tools">
          <button type="button" class="b_add">+</button>
          <div class="b_modes">${emptyModes ? '' : '<span class="plan-chip">Plan</span>'}</div>
          <div data-slot="conversation.input.left">
            <button type="button" class="sh-picker-trigger">技能</button>
            ${chipWidth > 0 ? '<div class="sh-active-skill-chip"><span class="sh-chip-label">很长很长的技能名称用于验证截断钳制</span><span class="sh-chip-close">×</span></div>' : ''}
          </div>
        </div>
        <div class="b_trailing">
          <div class="b_standardControls">
            <div data-slot="conversation.input.right"></div>
            <div data-slot="conversation.input.model">
              <div class="m_root">
                <button type="button" aria-haspopup="menu" class="m_trigger">
                  <svg class="m_triggerIcon"></svg>
                  <span class="m_triggerLabel">Claude Sonnet</span>
                </button>
              </div>
            </div>
          </div>
          <button type="button" class="b_primary">↑</button>
        </div>
      </div>
    </div>
  </body></html>`)
  const win = dom.window
  const doc = win.document
  const card = doc.querySelector('[data-composer-card]')
  const row = doc.querySelector('.b_row')
  const tools = doc.querySelector('.b_tools')
  const modes = doc.querySelector('.b_modes')
  const left = doc.querySelector('[data-slot="conversation.input.left"]')
  const addBtn = doc.querySelector('.b_add')
  const skillBtn = doc.querySelector('.sh-picker-trigger')
  const chip = doc.querySelector('.sh-active-skill-chip')
  const chipLabel = doc.querySelector('.sh-chip-label')
  const chipClose = doc.querySelector('.sh-chip-close')
  const plan = doc.querySelector('.plan-chip')
  const trailing = doc.querySelector('.b_trailing')
  const std = doc.querySelector('.b_standardControls')
  const rightSlot = doc.querySelector('[data-slot="conversation.input.right"]')
  const modelWrap = doc.querySelector('[data-slot="conversation.input.model"]')
  const modelRoot = doc.querySelector('.m_root')
  const modelBtn = doc.querySelector('.m_trigger')
  const primary = doc.querySelector('.b_primary')

  if (inlineDensity) card.setAttribute('data-omnimux-inline-density', inlineDensity)

  setRect(card, cardWidth, 100)
  setRect(row, rowWidth, 40)
  setRect(tools, toolsRectWidth, 28)
  setRect(addBtn, 28, 28)
  setRect(skillBtn, skillBtnWidth, 28)
  setRect(trailing, 104, 32)
  setRect(modelBtn, modelRectWidth, 28)
  setRect(primary, 32, 32)
  if (plan) setRect(plan, 56, 28)
  if (chip) setRect(chip, chipWidth, 28)
  if (chipLabel) {
    setRect(chipLabel, chipLabelScrollWidth ? Math.min(chipLabelScrollWidth, parseFloat(chipLabelMaxWidth)) : chipWidth, 20)
    Object.defineProperty(chipLabel, 'scrollWidth', { value: chipLabelScrollWidth || chipWidth, configurable: true })
  }
  if (chipClose) setRect(chipClose, 16, 16)

  const styles = new Map([
    [row, { display: 'flex', flexDirection: 'row', columnGap: `${rowGap}px`, paddingLeft: `${rowPadding}px`, paddingRight: `${rowPadding}px`, borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [tools, { display: 'flex', flexDirection: 'row', columnGap: '6px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [modes, { display: 'flex', flexDirection: 'row', columnGap: '6px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [left, { display: 'flex', flexDirection: 'row', columnGap: '6px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [trailing, { display: 'flex', flexDirection: 'row', columnGap: '12px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [std, { display: 'flex', flexDirection: 'row', columnGap: '12px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [rightSlot, { display: 'flex', flexDirection: 'row', columnGap: '0px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [modelWrap, { display: 'flex', flexDirection: 'row', columnGap: '0px', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [modelRoot, { display: modelRootDisplay, paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }],
    [modelBtn, { display: modelDisplay, fontSize: '13px', fontWeight: '500', maxWidth: '220px' }],
  ])
  if (chip) styles.set(chip, { display: 'flex', flexDirection: 'row', columnGap: '6px', paddingLeft: '10px', paddingRight: '8px', borderLeftWidth: '1px', borderRightWidth: '1px' })
  if (chipLabel) styles.set(chipLabel, { display: 'inline-block', maxWidth: chipLabelMaxWidth })
  if (chipClose) styles.set(chipClose, { display: 'inline-flex' })
  stubStyle(win, styles)

  return { dom, win, doc, card, row, tools, modelBtn }
}

describe('resolveModelButtonCompact pure Schmitt-trigger rules', () => {
  it('enforces the 460px hard floor and inline icon sync', () => {
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 459, availableRowWidth: 443, requiredRowWidth: 180, wasCompact: false }),
      { compact: true, freeSpace: 0, reason: 'narrow-card' },
    )
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: Number.NaN, availableRowWidth: 800, requiredRowWidth: 180, wasCompact: false }),
      { compact: true, freeSpace: 0, reason: 'narrow-card' },
    )
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 460, availableRowWidth: 444, requiredRowWidth: 180, wasCompact: true }),
      { compact: false, freeSpace: 264, reason: 'loose' },
    )
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 680, availableRowWidth: 664, requiredRowWidth: 180, inlineDensity: 'icon', wasCompact: false }),
      { compact: true, freeSpace: 0, reason: 'inline-icon' },
    )
  })

  it('applies 24px enter and 48px exit thresholds with a 24px hysteresis deadband', () => {
    // Exact enter boundary
    assert.equal(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 476.1, wasCompact: false }).reason,
      'tight-row',
    )
    assert.equal(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 476, wasCompact: false }).compact,
      false,
    )
    // Inside deadband [24, 48): holds previous state in both directions
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 464, wasCompact: false }),
      { compact: false, freeSpace: 36, reason: 'loose' },
    )
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 464, wasCompact: true }),
      { compact: true, freeSpace: 36, reason: 'hysteresis-hold' },
    )
    // Exact exit boundary
    assert.equal(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 452.1, wasCompact: true }).compact,
      true,
    )
    assert.deepEqual(
      resolveModelButtonCompact({ cardWidth: 520, availableRowWidth: 500, requiredRowWidth: 452, wasCompact: true }),
      { compact: false, freeSpace: 48, reason: 'loose' },
    )
  })

  it('maintains anti-oscillation across full 320 -> 952 -> 320 sweeps', () => {
    for (const requiredRowWidth of [196, 480, 560]) {
      let compact = false
      let upTransitions = 0
      let downTransitions = 0
      for (let w = 320; w <= 952; w += 1) {
        const next = resolveModelButtonCompact({
          cardWidth: w,
          availableRowWidth: w - 16,
          requiredRowWidth,
          wasCompact: compact,
          hardMinWidthPx: MODEL_COMPACT_HARD_MIN_WIDTH_PX,
        }).compact
        if (w > 320 && next !== compact) upTransitions += 1
        compact = next
      }
      assert.ok(upTransitions <= 1, `expected <= 1 transition widening for req=${requiredRowWidth}, got ${upTransitions}`)
      for (let w = 952; w >= 320; w -= 1) {
        const next = resolveModelButtonCompact({
          cardWidth: w,
          availableRowWidth: w - 16,
          requiredRowWidth,
          wasCompact: compact,
          hardMinWidthPx: MODEL_COMPACT_HARD_MIN_WIDTH_PX,
        }).compact
        if (w < 952 && next !== compact) downTransitions += 1
        compact = next
      }
      assert.ok(downTransitions <= 1, `expected <= 1 transition narrowing for req=${requiredRowWidth}, got ${downTransitions}`)
      assert.equal(MODEL_COMPACT_ENTER_FREE_PX, 24)
      assert.equal(MODEL_COMPACT_EXIT_FREE_PX, 48)
    }
  })
})

describe('DOM measurement, flex-distortion immunity, and locale sync', () => {
  it('stays loose on wide screens even when flex-grow stretches .tools to fill the row', () => {
    // toolsRectWidth=680 simulates flex: 1 1 auto eating all leftover width; actual children are 28+6+58=92px.
    const { doc, card } = createCardFixture({ cardWidth: 800, rowWidth: 800, toolsRectWidth: 680, skillBtnWidth: 58 })
    syncModelButtonCompact(doc)
    assert.equal(card.hasAttribute(MODEL_COMPACT_ATTR), false)
    assert.equal(doc.documentElement.style.getPropertyValue(MODEL_TRIGGER_LABEL_VAR), '"模型"')
    resetModelButtonCompactState(doc)
  })

  it('collapses when .tools is clipped narrow by overflow:hidden while true content overflows', () => {
    // toolsRectWidth=200 simulates overflow:hidden shrinking .tools; real left content is 28+6+56+6+58+6+166=326px.
    const { doc, card, win, row, modelBtn } = createCardFixture({
      cardWidth: 480,
      rowWidth: 480,
      toolsRectWidth: 200,
      emptyModes: false,
      skillBtnWidth: 58,
      chipWidth: 166,
      chipLabelScrollWidth: 130,
      chipLabelMaxWidth: '130px',
    })
    const required = measureRowRequiredWidth(row, win, modelBtn, 60)
    // tools = add(28)+gap(6)+modes(56)+gap(6)+left(58+6+(10+130+6+16+8+2))=332; rowGap(12); trailing = model(60)+12+primary(32)=104; total=448
    // available = 480 - 16 = 464 => free = 16 (< 24) => compact
    assert.equal(Math.round(required), 448)
    syncModelButtonCompact(doc)
    assert.equal(card.getAttribute(MODEL_COMPACT_ATTR), 'true')
    resetModelButtonCompactState(doc)
  })

  it('clamps intentionally truncated chip labels by finite px max-width instead of scrollWidth', () => {
    const { win, row, modelBtn } = createCardFixture({
      cardWidth: 680,
      rowWidth: 680,
      chipWidth: 130,
      chipLabelScrollWidth: 320,
      chipLabelMaxWidth: '130px',
    })
    const required = measureRowRequiredWidth(row, win, modelBtn, 60)
    // 320px scrollWidth MUST clamp to 130px (never inflating demand by 190px)
    // tools = 28+6+(58+6+(10+130+6+16+8+2))=270; rowGap(12); trailing=60+12+32=104; total=386
    assert.equal(Math.round(required), 386)
  })

  it('isolates multiple composer cards and skips hidden model triggers (local CLI Bot chats)', () => {
    const a = createCardFixture({ cardWidth: 800, rowWidth: 800, skillBtnWidth: 58 })
    const b = createCardFixture({ cardWidth: 450, rowWidth: 450, skillBtnWidth: 58 })
    const c = createCardFixture({ cardWidth: 420, rowWidth: 420, modelDisplay: 'none' })
    const d = createCardFixture({ cardWidth: 420, rowWidth: 420, modelRootDisplay: 'none' })
    const doc = a.doc
    doc.body.append(b.card, c.card, d.card)
    // Adopt computed style proxies for the extra cards into doc.defaultView
    const origGet = a.win.getComputedStyle.bind(a.win)
    a.win.getComputedStyle = (node) => {
      if (b.card.contains(node)) return b.win.getComputedStyle(node)
      if (c.card.contains(node)) return c.win.getComputedStyle(node)
      if (d.card.contains(node)) return d.win.getComputedStyle(node)
      return origGet(node)
    }

    syncModelButtonCompact(doc)
    assert.equal(a.card.hasAttribute(MODEL_COMPACT_ATTR), false, 'wide card A must stay loose')
    assert.equal(b.card.getAttribute(MODEL_COMPACT_ATTR), 'true', 'narrow card B must collapse')
    assert.equal(c.card.hasAttribute(MODEL_COMPACT_ATTR), false, 'hidden model button C must be skipped')
    assert.equal(d.card.hasAttribute(MODEL_COMPACT_ATTR), false, 'wrapper-hidden model trigger D (CLI Bot chat) must be skipped')
    resetModelButtonCompactState(doc)
  })

  it('syncs localized closed-set labels and refreshes cached width on locale change', () => {
    const { doc } = createCardFixture({ lang: 'en-US' })
    assert.equal(resolveModelTriggerLabel(doc), 'Model')
    assert.equal(syncModelTriggerLocale(doc).changed, true)
    assert.equal(doc.documentElement.style.getPropertyValue(MODEL_TRIGGER_LABEL_VAR), '"Model"')
    assert.equal(syncModelTriggerLocale(doc).changed, false)

    doc.documentElement.setAttribute('lang', 'zh-CN')
    assert.equal(resolveModelTriggerLabel(doc), '模型')
    assert.equal(syncModelTriggerLocale(doc).changed, true)
    assert.equal(doc.documentElement.style.getPropertyValue(MODEL_TRIGGER_LABEL_VAR), '"模型"')

    // Unknown locale safely falls back to closed Chinese label without echoing raw input
    doc.documentElement.setAttribute('lang', 'xx-";background:red;"')
    assert.equal(resolveModelTriggerLabel(doc), '模型')
    assert.ok(estimateModelExpandedWidth('Model') > estimateModelExpandedWidth('模型'))
    assert.ok(findModelTriggerButton(doc.querySelector('.b_row')))
    resetModelButtonCompactState(doc)
    assert.equal(doc.documentElement.style.getPropertyValue(MODEL_TRIGGER_LABEL_VAR), '')
  })
})
