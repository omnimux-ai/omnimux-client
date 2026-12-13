import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

const source = readFileSync(new URL('./css.js', import.meta.url), 'utf8')
const css = /const CSS = `([\s\S]*?)`;/.exec(source)?.[1]
assert.ok(css, 'Expected the Market stylesheet')

test('market overlays and cover placeholders use the host surface in both themes', () => {
  const actual = runStyleDomProbe({
    name: 'market-surface-theme',
    // The plugin CI job uses a fixture palette so it can run without the DSH submodule.
    styles: `
      body { --dsw-alias-bg-layer-2: rgb(252, 253, 254); --dsw-alias-label-primary: rgb(15, 17, 21); }
      body[data-ds-dark-theme] { --dsw-alias-bg-layer-2: rgb(44, 44, 46); --dsw-alias-label-primary: rgb(249, 250, 251); }
      .host-surface { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
      ${css}`,
    html: `
      <div class="host-surface"></div>
      <div class="modal-overlay open"><div class="modal-dialog"><h3 class="modal-title">Install Skill</h3></div></div>
      <div class="sh-picker"></div>
      <div class="mine-dropdown-menu"></div>
      <div class="ws-more-menu"></div>
      <div class="featured-cover-wrap"></div>`,
    measure: () => [false, true].map(dark => {
      document.body.toggleAttribute('data-ds-dark-theme', dark)
      const host = getComputedStyle(document.querySelector('.host-surface'))
      const selectors = ['.modal-dialog', '.sh-picker', '.mine-dropdown-menu', '.ws-more-menu', '.featured-cover-wrap']
      return {
        theme: dark ? 'dark' : 'light',
        mismatchedSurfaces: selectors.filter(selector => (
          getComputedStyle(document.querySelector(selector)).backgroundColor !== host.backgroundColor
        )),
        titleUsesHostLabel: getComputedStyle(document.querySelector('.modal-title')).color === host.color,
      }
    }),
  })

  assert.deepEqual(actual, [
    { theme: 'light', mismatchedSurfaces: [], titleUsesHostLabel: true },
    { theme: 'dark', mismatchedSurfaces: [], titleUsesHostLabel: true },
  ])
})
