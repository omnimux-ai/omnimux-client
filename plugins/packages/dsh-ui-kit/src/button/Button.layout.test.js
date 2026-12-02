import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import React, { Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadBuiltButtonHarness } from './button-layout-fixture.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUTTON_MODULE_CSS = readFileSync(join(HERE, 'Button.module.css'), 'utf8')
const h = React.createElement

describe('Button label wrapper contract (unit + built lib)', () => {
  it('adds dshUk-Button-labelContents only when 2+ React element children are present (including Fragments)', async () => {
    const { Button } = await loadBuiltButtonHarness()

    const compositeHtml = renderToStaticMarkup(
      h(
        Button,
        { variant: 'ghost' },
        h('strong', null, 'Title'),
        h('span', null, 'Description'),
      ),
    )
    assert.match(compositeHtml, /class="[^"]*\bdshUk-Button-label\b[^"]*\bdshUk-Button-labelContents\b[^"]*"/)

    const fragmentHtml = renderToStaticMarkup(
      h(
        Button,
        { variant: 'ghost', className: 'custom-btn' },
        h(
          Fragment,
          null,
          h('span', null, 'Alpha'),
          ' ',
          false,
          null,
          h('span', null, 'Beta'),
        ),
      ),
    )
    assert.match(fragmentHtml, /\bcustom-btn\b/)
    assert.match(fragmentHtml, /\bdshUk-Button-labelContents\b/)
  })

  it('omits dshUk-Button-labelContents for single text, interpolations, single element, leadingIcon, and loading state', async () => {
    const { Button } = await loadBuiltButtonHarness()
    const count = 3
    const singleCases = [
      h(Button, null, 'Save'),
      h(Button, null, count, ' items'),
      h(Button, null, 'Prefix ', false, h('span', null, 'OnlyOneElement')),
      h(Button, null, h('span', null, 'SingleElement')),
      h(Button, { leadingIcon: h('svg', { width: 14, height: 14 }) }, 'Create'),
      h(Button, { loading: true }, 'Save'),
    ]

    for (const element of singleCases) {
      const html = renderToStaticMarkup(element)
      assert.doesNotMatch(html, /\bdshUk-Button-labelContents\b/, `Unexpected labelContents in: ${html}`)
    }
  })

  it('keeps .labelContents at single-class (0,1,0) specificity in source CSS and emits into built lib CSS', async () => {
    const { buttonCss } = await loadBuiltButtonHarness()
    assert.match(BUTTON_MODULE_CSS, /(?:^|\n)\.labelContents\s*\{\s*display:\s*contents;\s*\}/)
    assert.doesNotMatch(BUTTON_MODULE_CSS, /\.button[^\n]*\.labelContents/)
    assert.match(buttonCss, /\.dshUk-Button-labelContents\s*\{\s*display:\s*contents;\s*\}/)
  })
})
