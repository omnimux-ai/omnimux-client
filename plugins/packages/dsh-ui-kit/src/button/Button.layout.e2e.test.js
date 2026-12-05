import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import fc from 'fast-check'
import React, { Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { loadBuiltButtonHarness } from './button-layout-fixture.mjs'

const h = React.createElement

const FIXTURE_CSS = `
.button-e2e-stage {
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  padding: 16px;
}
.button-e2e-stage[data-theme="dark"] {
  --dsw-alias-bg-layer-1: #16161a;
  --dsw-alias-bg-layer-2: #222228;
  --dsw-alias-border-l1: rgba(255, 255, 255, 0.12);
  --dsw-alias-border-l2: rgba(255, 255, 255, 0.18);
  --dsw-alias-border-l3: rgba(255, 255, 255, 0.28);
  --dsw-alias-label-primary: #f4f4f6;
  --dsw-alias-label-secondary: #a1a1aa;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-button-primary-fill: #3b82f6;
  --dsw-alias-button-primary-hover: #2563eb;
  --dsw-alias-interactive-bg-hover: rgba(255, 255, 255, 0.08);
  --dsw-alias-interactive-bg-active: rgba(255, 255, 255, 0.14);
  --dsw-alias-brand-primary: #60a5fa;
}
.button-e2e-stage[data-theme="light"] {
  --dsw-alias-bg-layer-1: #ffffff;
  --dsw-alias-bg-layer-2: #f4f5f7;
  --dsw-alias-border-l1: rgba(0, 0, 0, 0.09);
  --dsw-alias-border-l2: rgba(0, 0, 0, 0.15);
  --dsw-alias-border-l3: rgba(0, 0, 0, 0.25);
  --dsw-alias-label-primary: #18181b;
  --dsw-alias-label-secondary: #52525b;
  --dsw-alias-label-primary-foreground: #ffffff;
  --dsw-alias-button-primary-fill: #2563eb;
  --dsw-alias-button-primary-hover: #1d4ed8;
  --dsw-alias-interactive-bg-hover: rgba(0, 0, 0, 0.05);
  --dsw-alias-interactive-bg-active: rgba(0, 0, 0, 0.09);
  --dsw-alias-brand-primary: #2563eb;
}
.case-grid {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.choice-card-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: auto;
  padding: 14px 16px;
  white-space: normal;
  text-align: left;
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-assets-action-card {
  display: flex;
  justify-content: flex-start;
  align-items: center;
  gap: 14px;
  width: 100%;
  height: auto;
  min-height: 68px;
  padding: 14px 16px;
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-assets-card-icon-box {
  width: 40px;
  height: 40px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.omnimux-assets-card-text {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
}
.split-menu-box {
  width: 196px;
  border: 1px solid var(--dsw-alias-border-l2);
  padding: 4px;
}
.omnimux-assets-cloud-dimension-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  padding: 0 8px;
}
.omnimux-assets-cloud-dimension-option-label {
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  text-align: left;
}
.omnimux-assets-cloud-count {
  margin-left: 12px;
  flex-shrink: 0;
}
.omnimux-analytics-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: auto;
  padding: 0 10px;
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-analytics-pill-dot {
  width: 8px;
  height: 8px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--dsw-alias-brand-primary);
}
.omnimux-ttsel-step {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  width: 100%;
  height: auto;
  padding: 10px 12px;
  border-color: var(--dsw-alias-border-l2);
}
.omnimux-ttsel-step-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}
.single-trunc-wrap {
  width: 140px;
}
.single-trunc-btn {
  width: 100%;
}
.legacy-span-override {
  display: flex;
  width: 240px;
  border-color: var(--dsw-alias-border-l2);
}
.legacy-span-override > span {
  display: flex;
  justify-content: space-between;
  width: 100%;
}
`

function buildFixtureMarkup(Button) {
  return renderToStaticMarkup(
    h(
      'div',
      { className: 'case-grid' },
      h(
        Button,
        { variant: 'ghost', className: 'choice-card-btn', 'data-case': 'vertical-card' },
        h('strong', { 'data-part': 'v-title' }, '官方'),
        h('span', { 'data-part': 'v-desc' }, '登录后使用官方默认模型'),
      ),
      h(
        Button,
        { variant: 'ghost', className: 'omnimux-assets-action-card', 'data-case': 'action-card' },
        h(
          'span',
          { className: 'omnimux-assets-card-icon-box', 'data-part': 'act-icon' },
          h('svg', { width: 20, height: 20 }),
        ),
        h(
          'span',
          { className: 'omnimux-assets-card-text', 'data-part': 'act-text' },
          h('span', null, '新建文件夹'),
          h('span', null, '在当前目录下新建'),
        ),
      ),
      h(
        'div',
        { className: 'split-menu-box' },
        h(
          Button,
          { variant: 'ghost', size: 'xs', className: 'omnimux-assets-cloud-dimension-option', 'data-case': 'split-option' },
          h(
            'span',
            { className: 'omnimux-assets-cloud-dimension-option-label', 'data-part': 'split-label' },
            'Very long cloud dimension label that truncates cleanly',
          ),
          h('span', { className: 'omnimux-assets-cloud-count', 'data-part': 'split-count' }, '429'),
        ),
      ),
      h(
        Button,
        { variant: 'ghost', size: 'xs', className: 'omnimux-analytics-pill', 'data-case': 'metric-pill' },
        h(
          Fragment,
          null,
          h('span', { className: 'omnimux-analytics-pill-dot', 'data-part': 'pill-dot' }),
          h('span', { 'data-part': 'pill-name' }, '播放量'),
          h('strong', { 'data-part': 'pill-val' }, '12.4k'),
        ),
      ),
      h(
        Button,
        { variant: 'ghost', className: 'omnimux-ttsel-step', 'data-case': 'step-card' },
        h('strong', { 'data-part': 'step-title' }, '初筛 G1'),
        h(
          'span',
          { className: 'omnimux-ttsel-step-metrics', 'data-part': 'step-metrics' },
          h('span', null, '输入 120'),
          h('span', null, '通过 80'),
        ),
      ),
      h(
        'div',
        { className: 'single-trunc-wrap' },
        h(
          Button,
          { variant: 'secondary', className: 'single-trunc-btn', 'data-case': 'single-trunc' },
          'Super long single line button label exceeding container width',
        ),
      ),
      h(
        Button,
        { variant: 'primary', loading: true, 'data-case': 'single-loading' },
        'Submitting...',
      ),
      h(
        Button,
        { variant: 'ghost', className: 'legacy-span-override', 'data-case': 'consumer-override' },
        h('span', { 'data-part': 'ov-left' }, 'Left'),
        h('span', { 'data-part': 'ov-right' }, 'Right'),
      ),
    ),
  )
}

function measureCases() {
  const rect = (sel) => {
    const r = document.querySelector(sel).getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
  }
  const midY = (r) => (r.top + r.bottom) / 2

  const vTitle = rect('[data-part="v-title"]')
  const vDesc = rect('[data-part="v-desc"]')

  const actIcon = rect('[data-part="act-icon"]')
  const actText = rect('[data-part="act-text"]')

  const splitBtn = rect('[data-case="split-option"]')
  const splitLabel = rect('[data-part="split-label"]')
  const splitCount = rect('[data-part="split-count"]')
  const splitLabelEl = document.querySelector('[data-part="split-label"]')

  const dot = rect('[data-part="pill-dot"]')
  const pillName = rect('[data-part="pill-name"]')
  const pillVal = rect('[data-part="pill-val"]')

  const stepTitle = rect('[data-part="step-title"]')
  const stepMetrics = rect('[data-part="step-metrics"]')

  const singleTruncBtn = document.querySelector('[data-case="single-trunc"]')
  const singleTruncLabel = singleTruncBtn.querySelector('.dshUk-Button-label')
  const loadingBtn = document.querySelector('[data-case="single-loading"]')
  const loadingLabelEl = loadingBtn.querySelector('.dshUk-Button-loadingLabel')
  const overrideBtn = document.querySelector('[data-case="consumer-override"]')
  const overrideSpan = overrideBtn.querySelector('.dshUk-Button-label')

  return {
    cardGapY: Math.round((vDesc.top - vTitle.bottom) * 10) / 10,
    cardAlignX: Math.round(Math.abs(vDesc.left - vTitle.left) * 10) / 10,
    actGapX: Math.round((actText.left - actIcon.right) * 10) / 10,
    actMidDeltaY: Math.round(Math.abs(midY(actIcon) - midY(actText)) * 10) / 10,
    actIconW: Math.round(actIcon.width * 10) / 10,
    actIconH: Math.round(actIcon.height * 10) / 10,
    splitMidDeltaY: Math.round(Math.abs(midY(splitLabel) - midY(splitCount)) * 10) / 10,
    splitRightInset: Math.round((splitBtn.right - splitCount.right) * 10) / 10,
    splitGapX: Math.round((splitCount.left - splitLabel.right) * 10) / 10,
    splitOverflowed: splitLabelEl.scrollWidth > splitLabelEl.clientWidth,
    dotW: Math.round(dot.width * 10) / 10,
    dotH: Math.round(dot.height * 10) / 10,
    pillGap1: Math.round((pillName.left - dot.right) * 10) / 10,
    pillGap2: Math.round((pillVal.left - pillName.right) * 10) / 10,
    stepGapY: Math.round((stepMetrics.top - stepTitle.bottom) * 10) / 10,
    stepAlignX: Math.round(Math.abs(stepMetrics.left - stepTitle.left) * 10) / 10,
    singleHasContents: singleTruncBtn.querySelector('.dshUk-Button-labelContents') !== null,
    singleDisplay: getComputedStyle(singleTruncLabel).display,
    singleTruncated: singleTruncLabel.scrollWidth > singleTruncLabel.clientWidth,
    singleLabelW: Math.round(singleTruncLabel.clientWidth * 10) / 10,
    loadingHasContents: loadingBtn.querySelector('.dshUk-Button-labelContents') !== null,
    loadingOpacity: Math.round(Number(getComputedStyle(loadingLabelEl).opacity) * 100) / 100,
    overrideSpanDisplay: getComputedStyle(overrideSpan).display,
  }
}

describe('Button real Chromium composite & single-label layout (e2e)', () => {
  it('keeps generated composite card content in the button layout in Chromium (#538)', async () => {
    // For composite vertical cards with two or more elements and any supported wrapper shape, rendered elements keep the host button's vertical gap and shared left edge.
    const { Button, buttonCss } = await loadBuiltButtonHarness()
    const cards = [
      { theme: 'dark', width: 390, lines: 2, fragment: false },
      { theme: 'light', width: 240, lines: 2, fragment: true },
      ...fc.sample(fc.record({
        theme: fc.constantFrom('dark', 'light'),
        width: fc.integer({ min: 200, max: 520 }),
        lines: fc.integer({ min: 2, max: 5 }),
        fragment: fc.boolean(),
      }), { seed: 538, numRuns: 12 }),
    ]
    const markup = renderToStaticMarkup(cards.map(({ theme, width, lines, fragment }, index) => {
      const items = Array.from({ length: lines }, (_, line) =>
        h(line === 0 ? 'strong' : 'span', { key: line, 'data-line': line }, `Detail ${line + 1}`))
      return h('div', {
        key: index,
        className: 'button-e2e-stage',
        'data-theme': theme,
        style: { width, boxSizing: 'border-box' },
      }, h(Button, {
        variant: 'ghost', className: 'choice-card-btn', 'data-layout-case': index,
      }, fragment ? h(Fragment, null, items) : items))
    }))
    const measurements = runStyleDomProbe({
      name: 'button-generated-card-layout',
      styles: `${buttonCss}\n${FIXTURE_CSS}`,
      html: markup,
      viewportHeight: 960,
      measure: function () {
        return Array.from(document.querySelectorAll('[data-layout-case]'), (button) => {
          const rects = Array.from(button.querySelectorAll('[data-line]'), (item) => item.getBoundingClientRect())
          return {
            count: rects.length,
            leftDelta: rects.reduce((largest, box) => Math.max(largest, Math.abs(box.left - rects[0].left)), 0),
            gaps: rects.slice(1).map((box, i) => box.top - rects.at(i).bottom),
          }
        })
      },
    })
    assert.equal(measurements.length, cards.length)
    for (const [i, actual] of measurements.entries()) {
      const card = cards.at(i)
      const input = JSON.stringify(card)
      assert.equal(actual.count, card.lines, input)
      assert.ok(actual.leftDelta <= 1, `Left edges differ: ${input}`)
      assert.ok(actual.gaps.every((gap) => gap >= 7), `Card gaps collapsed to ${actual.gaps}: ${input}`)
    }
  })

  for (const scenario of [
    { label: 'darkDesktop', theme: 'dark', widthPx: 1280 },
    { label: 'lightNarrow', theme: 'light', widthPx: 390 },
  ]) {
    it(`preserves composite multi-element layouts and single-label box in ${scenario.label}`, async () => {
      const { Button, buttonCss } = await loadBuiltButtonHarness()
      const markup = buildFixtureMarkup(Button)

      const m = runStyleDomProbe({
        name: `button-layout-${scenario.label}`,
        styles: `${buttonCss}\n${FIXTURE_CSS}`,
        html: `<div class="button-e2e-stage" data-theme="${scenario.theme}" style="width:${scenario.widthPx}px;box-sizing:border-box">${markup}</div>`,
        viewportHeight: 960,
        measure: measureCases,
      })

      assert.ok(m.cardGapY >= 7, `[${scenario.label}] vertical card gap collapsed: ${m.cardGapY}px`)
      assert.ok(m.cardAlignX <= 1, `[${scenario.label}] vertical card left misaligned: ${m.cardAlignX}px`)

      assert.ok(m.actGapX >= 13, `[${scenario.label}] action card gap collapsed: ${m.actGapX}px`)
      assert.ok(m.actMidDeltaY <= 4, `[${scenario.label}] action card not vertically centered: ${m.actMidDeltaY}px`)
      assert.ok(m.actIconW >= 39 && m.actIconH >= 39, `[${scenario.label}] action icon collapsed: ${m.actIconW}x${m.actIconH}`)

      assert.ok(m.splitMidDeltaY <= 3, `[${scenario.label}] split option misaligned vertically: ${m.splitMidDeltaY}px`)
      assert.ok(m.splitRightInset <= 14, `[${scenario.label}] split count not pinned right: inset=${m.splitRightInset}px`)
      assert.ok(m.splitGapX >= 8, `[${scenario.label}] split option gap collapsed: ${m.splitGapX}px`)
      assert.equal(m.splitOverflowed, true, `[${scenario.label}] split option label failed to truncate`)

      assert.ok(m.dotW >= 7.5 && m.dotH >= 7.5, `[${scenario.label}] metric pill dot collapsed: ${m.dotW}x${m.dotH}`)
      assert.ok(m.pillGap1 >= 5 && m.pillGap2 >= 5, `[${scenario.label}] metric pill gaps collapsed: ${m.pillGap1}, ${m.pillGap2}`)

      assert.ok(m.stepGapY >= 5, `[${scenario.label}] step card vertical gap collapsed: ${m.stepGapY}px`)
      assert.ok(m.stepAlignX <= 1, `[${scenario.label}] step card misaligned: ${m.stepAlignX}px`)

      assert.equal(m.singleHasContents, false)
      assert.equal(m.singleDisplay, 'block')
      assert.equal(m.singleTruncated, true)
      assert.ok(m.singleLabelW <= 125, `[${scenario.label}] single-line label width exceeded parent: ${m.singleLabelW}`)
      assert.equal(m.loadingHasContents, false)
      assert.ok(m.loadingOpacity <= 0.9, `[${scenario.label}] loading opacity lost: ${m.loadingOpacity}`)

      assert.equal(m.overrideSpanDisplay, 'flex')
    })
  }
})
