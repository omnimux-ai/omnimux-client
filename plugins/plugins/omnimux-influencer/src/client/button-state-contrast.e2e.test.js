import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'
import { STYLES } from './styles.js'

const buttonCss = readFileSync(new URL('../../../../packages/dsh-ui-kit/src/button/Button.module.css', import.meta.url), 'utf8')
const themeCss = `
  .light {
    --dsw-alias-bg-layer-1: rgb(247, 248, 250);
    --dsw-alias-label-primary: rgb(20, 21, 23);
    --dsw-alias-button-ghost-active-hover: rgb(214, 222, 233);
    --dsw-alias-interactive-bg-active: rgb(200, 210, 222);
  }
  .dark {
    --dsw-alias-bg-layer-1: rgb(29, 31, 35);
    --dsw-alias-label-primary: rgb(241, 244, 249);
    --dsw-alias-button-ghost-active-hover: rgb(50, 63, 79);
    --dsw-alias-interactive-bg-active: rgb(59, 78, 96);
  }
  .palette-sample { color: var(--inf-txt); background: var(--inf-surface); }
`

test('#588 property: selected character options keep their selected surface and readable foreground when hovered or pressed', () => {
  const cases = ['omnimux-influencer-stage', 'inf-modal-scope'].flatMap((scope) =>
    ['light', 'dark'].flatMap((theme) =>
      [390, 900].flatMap((width) =>
        ['hover', 'active'].map((state) => ({ scope, theme, width, state })))))

  // Same specificity as the pseudo-classes. The fixture varies CSS state without OS pointer timing.
  const controlledState = (css) => css.replace(/:(hover|active)\b/g, '[data-test-state="$1"]')
  const html = cases.map(({ scope, theme, width, state }) => `
    <section class="${scope} ${theme}" style="width:${width}px" data-case="${scope} ${theme} ${width} ${state}">
      <span class="palette-sample" aria-hidden="true"></span>
      <button type="button" class="button ghost inf-opt-card" data-selected="true" aria-pressed="true"
        data-test-state="${state}">Portrait</button>
    </section>`).join('')

  const results = runStyleDomProbe({
    name: 'influencer-selected-button-contrast',
    styles: `${themeCss}\n${controlledState(buttonCss)}\n${controlledState(STYLES)}`,
    html,
    measure: () => [...document.querySelectorAll('[data-case]')].map((root) => {
      const actual = getComputedStyle(root.querySelector('button'))
      const expected = getComputedStyle(root.querySelector('.palette-sample'))
      return {
        label: root.dataset.case,
        actual: [actual.backgroundColor, actual.color],
        expected: [expected.backgroundColor, expected.color],
      }
    }),
  })
  assert.equal(results.length, cases.length)
  for (const { label, actual, expected } of results) {
    assert.deepEqual(actual, expected, label)
  }
})
