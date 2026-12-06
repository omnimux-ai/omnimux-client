import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import fc from 'fast-check'
import React, { Fragment } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { loadBuiltButtonHarness } from './button-layout-fixture.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BUTTON_MODULE_CSS = readFileSync(join(HERE, 'Button.module.css'), 'utf8')
const h = React.createElement

describe('Button label wrapper contract (unit + built lib)', () => {
  it('chooses the label layout from visible element children through fragments (#538)', async () => {
    // For text, empty slots, normal elements and nested fragments, two or more element children should use the composite label layout while the emitted button keeps the given element order.
    const { Button } = await loadBuiltButtonHarness()
    const content = fc.record({
      slots: fc.array(fc.constantFrom('empty', 'text', 'element'), { maxLength: 8 }),
      fragmentDepth: fc.integer({ min: 0, max: 3 }),
      loading: fc.boolean(),
      leadingIcon: fc.boolean(),
    })
    fc.assert(fc.property(content, ({ slots, fragmentDepth, loading, leadingIcon }) => {
      const elements = slots.flatMap((slot, i) => slot === 'element' ? [i] : [])
      let children = slots.map((slot, i) => {
        if (slot === 'element') return h('span', { key: i, 'data-property-item': i }, `Child ${i}`)
        return slot === 'text' ? ` text ${i} ` : null
      })
      for (let i = 0; i < fragmentDepth; i += 1) {
        children = [h(Fragment, { key: i }, children)]
      }
      const icon = leadingIcon ? h('svg', { width: 14, height: 14 }) : undefined
      const html = renderToStaticMarkup(h(Button, { loading, leadingIcon: icon }, children))
      assert.equal(html.includes('dshUk-Button-labelContents'), elements.length >= 2)
      assert.deepEqual([...html.matchAll(/data-property-item="(\d+)"/g)].map((match) => Number(match[1])), elements)
    }), {
      seed: 538,
      numRuns: 60,
      examples: [
        [{ slots: ['element', 'element'], fragmentDepth: 0, loading: false, leadingIcon: false }],
        [{ slots: ['element', 'text', 'empty', 'element'], fragmentDepth: 2, loading: false, leadingIcon: false }],
      ],
    })
  })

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
