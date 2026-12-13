import { dshPrimitivesForTest } from '../../../../scripts/test-fixtures/dsh-primitives.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { runStyleDomProbe } from '../../../../scripts/test-fixtures/style-dom-probe.mjs'

test('recipe hint property: icon, label, and trailing space target the tooltip on either disabled menu row (#507)', async () => {
  const bundle = await build({
    plugins: [dshPrimitivesForTest()],
    stdin: {
      contents: `
          import React from 'react'
          import { flushSync } from 'react-dom'
          import { createRoot } from 'react-dom/client'
          import { InspirationContextMenu } from './InspirationContextMenu.jsx'
          import { InspirationCardMenu } from './InspirationCardMenu.jsx'
          import { buildCardMenuEntries } from './card-actions.js'
          import { injectInspirationStyles } from './styles.js'
          import { en, zh } from './locales.js'

          injectInspirationStyles()
          const root = createRoot(document.getElementById('root'))
          const measurements = []
          for (const [locale, dictionary] of [['zh', zh], ['en', en]]) {
            for (const theme of ['light', 'dark']) {
              document.body.toggleAttribute('data-ds-dark-theme', theme === 'dark')
              for (const kind of ['context', 'overflow']) {
                const t = key => dictionary[key] ?? key
                const { entries } = buildCardMenuEntries({
                  t, local: true, canSaveRecipe: false, awaitingAnalysis: true, onSaveRecipe() {}, onReplicate() {},
                })
                const menu = kind === 'context'
                  ? <InspirationContextMenu open point={{ x: 80, y: 100 }} entries={entries} />
                  : <InspirationCardMenu t={t} entries={entries} />
                flushSync(() => root.render(<React.Fragment key={locale + theme + kind}>{menu}</React.Fragment>))
                if (kind === 'overflow') {
                  flushSync(() => document.querySelector('.omx-card-more-trigger').click())
                }
                const row = [...document.querySelectorAll('button[role="menuitem"]')]
                  .find(button => button.textContent.includes(t('card.menu.saveRecipe')))
                if (!row) throw new Error('recipe row is missing')
                const bounds = row.getBoundingClientRect()
                const hits = [0.12, 0.5, 0.90].map(fraction => {
                  const hit = document.elementFromPoint(bounds.left + bounds.width * fraction, bounds.top + bounds.height / 2)
                  return Boolean(hit?.closest('.omx-menu-hint-target'))
                })
                measurements.push({ locale, theme, kind, disabled: row.disabled, hits, width: bounds.width })
              }
            }
          }
          window.recipeMeasurements = measurements
      `,
      resolveDir: fileURLToPath(new URL('.', import.meta.url)),
      loader: 'jsx',
    },
    bundle: true,
    platform: 'browser',
    loader: { '.css': 'empty' },
    jsx: 'automatic',
    write: false,
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const fixtureScript = JSON.stringify(bundle.outputFiles.at(0).text).replaceAll('<', '\\u003c')
  const widths = [640, 1100]
  const frames = widths.map(width => `<iframe title="Recipe menu at ${width}px" width="${width}" height="650"></iframe>`).join('')
  const results = runStyleDomProbe({
    name: 'recipe-menu-hit-area',
    viewportHeight: 1400,
    styles: 'iframe { display: block; border: 0; }',
    html: `${frames}<script>window.recipeFixture = ${fixtureScript}</script>`,
    measure: () => [...document.querySelectorAll('iframe')].map(frame => {
      // Each viewport uses a fresh document with the browser box model, outside the probe page's CSS reset.
      const page = frame.contentDocument
      const root = page.createElement('div')
      root.id = 'root'
      const script = page.createElement('script')
      script.textContent = window.recipeFixture
      page.body.append(root, script)
      return { width: frame.contentWindow.innerWidth, cases: frame.contentWindow.recipeMeasurements }
    }),
  })
  assert.deepEqual(results.map(({ width }) => width), widths)
  for (const { width, cases } of results) {
    assert.equal(cases.length, 8)
    for (const { locale, theme, kind, disabled, hits, width: rowWidth } of cases) {
      const label = `viewport=${width} locale=${locale} theme=${theme} menu=${kind}`
      assert.ok(disabled && rowWidth > 0, label)
      assert.deepEqual(hits, [true, true, true], label)
    }
  }
})
