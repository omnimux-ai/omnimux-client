import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PRODUCTS_CSS } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)

async function loadScreenshotPreview() {
  const recordedCards = []
  const result = await build({
    entryPoints: [join(here, 'ScreenshotPreview.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react/jsx-runtime', 'dsh-ui-kit'],
    plugins: [{
      name: 'shot-preview-test-stubs',
      setup(b) {
        b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            const React = require('react')
            export const CardGrid = ({ className, children }) =>
              React.createElement('div', { className }, children)
            export const EmptyState = ({ className, title, description }) =>
              React.createElement('div', { className }, title, description)
            export const MediaCard = (props) => {
              globalThis.__shotPreviewRecordedCards.push({
                aspectRatio: props.aspectRatio,
                coverUrl: props.coverUrl,
                hasCoverNode: props.coverNode != null,
                selected: props.selected,
                title: props.title,
                subtitle: props.subtitle,
              })
              return React.createElement(
                'div',
                { className: props.className, 'data-aspect-ratio': props.aspectRatio },
                props.coverNode,
                props.title,
                props.subtitle,
              )
            }
          `,
          loader: 'jsx',
        }))
      },
    }],
  })
  globalThis.__shotPreviewRecordedCards = recordedCards
  try {
    const mod = { exports: {} }
    const fn = new Function('exports', 'require', 'module', result.outputFiles.at(0).text)
    fn(mod.exports, (id) => nodeRequire(id), mod)
    return { mod: mod.exports, recordedCards }
  } finally {
    delete globalThis.__shotPreviewRecordedCards
  }
}

function captureRender(mod, recordedCards, props) {
  recordedCards.length = 0
  globalThis.__shotPreviewRecordedCards = recordedCards
  try {
    return renderToStaticMarkup(React.createElement(mod.ScreenshotPreview, props))
  } finally {
    delete globalThis.__shotPreviewRecordedCards
  }
}

describe('OmniMux Products ScreenshotPreview fixed 4:3 card contract (#1716)', () => {
  it('locks both desktop and mobile viewports to SHOT_CARD_ASPECT_RATIO = 4:3', async () => {
    const { mod } = await loadScreenshotPreview()
    assert.equal(mod.SHOT_CARD_ASPECT_RATIO, '4:3')
    assert.equal(mod.SHOT_VIEWPORTS.length, 2)
    for (const viewport of mod.SHOT_VIEWPORTS) {
      assert.equal(viewport.aspectRatio, '4:3', `${viewport.kind} must use fixed 4:3 aspect ratio`)
    }
  })

  it('renders both viewports through coverNode stage/img without passing cropping coverUrl', async () => {
    const { mod, recordedCards } = await loadScreenshotPreview()
    const media = [
      { id: 'med_desk', original_name: 'site-example-desktop-1.png', real_path: '/tmp/desk.png' },
      { id: 'med_mob', original_name: 'site-example-mobile-2.png', real_path: '/tmp/mob.png' },
    ]
    const html = captureRender(mod, recordedCards, {
      t: (key) => key,
      media,
      coverId: 'med_desk',
      srcOf: (file) => `/preview/${file.id}`,
      onSetCover: () => {},
    })

    assert.equal(recordedCards.length, 2)
    for (const card of recordedCards) {
      assert.equal(card.aspectRatio, '4:3')
      assert.equal(card.coverUrl, undefined)
      assert.equal(card.hasCoverNode, true)
    }
    assert.equal(recordedCards.at(0).selected, true)
    assert.equal(recordedCards.at(1).selected, false)
    assert.equal([...html.matchAll(/class="omnimux-products-shot-stage"/g)].length, 2)
    assert.equal([...html.matchAll(/class="omnimux-products-shot-img"/g)].length, 2)
    assert.match(html, /src="\/preview\/med_desk"/)
    assert.match(html, /src="\/preview\/med_mob"/)
  })

  it('omits coverNode and coverUrl when srcOf returns empty string so MediaCard shows its placeholder', async () => {
    const { mod, recordedCards } = await loadScreenshotPreview()
    const media = [
      { id: 'med_desk', original_name: 'site-example-desktop-1.png', real_path: '/tmp/desk.png' },
    ]
    const html = captureRender(mod, recordedCards, {
      t: (key) => key,
      media,
      coverId: null,
      srcOf: () => '',
      onSetCover: () => {},
    })
    assert.equal(recordedCards.length, 1)
    assert.equal(recordedCards.at(0).aspectRatio, '4:3')
    assert.equal(recordedCards.at(0).coverUrl, undefined)
    assert.equal(recordedCards.at(0).hasCoverNode, false)
    assert.doesNotMatch(html, /omnimux-products-shot-stage/)
    assert.match(html, /omnimux-products-shot-cell is-missing/)
  })

  it('keeps grid stretch, equal-height missing cell, contain stage, hairline outline, and reduced-motion rules', () => {
    const gridBlock = PRODUCTS_CSS.match(/\.omnimux-products-shot-grid \{[\s\S]*?\n\}/)
    assert.ok(gridBlock, 'missing .omnimux-products-shot-grid rule')
    assert.match(gridBlock.at(0), /align-items:\s*stretch;/)

    const missingBlock = PRODUCTS_CSS.match(/\.omnimux-products-shot-cell\.is-missing \{[\s\S]*?\n\}/)
    assert.ok(missingBlock, 'missing .omnimux-products-shot-cell.is-missing rule')
    assert.match(missingBlock.at(0), /height:\s*100%;/)
    assert.match(missingBlock.at(0), /box-sizing:\s*border-box;/)

    const stageBlock = PRODUCTS_CSS.match(/\.omnimux-products-shot-stage \{[\s\S]*?\n\}/)
    assert.ok(stageBlock, 'missing .omnimux-products-shot-stage rule')
    assert.match(stageBlock.at(0), /position:\s*absolute;/)
    assert.match(stageBlock.at(0), /inset:\s*0;/)
    assert.match(stageBlock.at(0), /box-sizing:\s*border-box;/)
    assert.match(stageBlock.at(0), /padding:\s*8px;/)
    assert.match(stageBlock.at(0), /background:\s*var\(--dsw-alias-bg-layer-2\);/)
    assert.doesNotMatch(stageBlock.at(0), /#[0-9a-f]{3,8}\b|rgba?\(/i)

    const imgBlock = PRODUCTS_CSS.match(/\.omnimux-products-shot-img \{[\s\S]*?\n\}/)
    assert.ok(imgBlock, 'missing .omnimux-products-shot-img rule')
    assert.match(imgBlock.at(0), /max-width:\s*100%;/)
    assert.match(imgBlock.at(0), /max-height:\s*100%;/)
    assert.match(imgBlock.at(0), /object-fit:\s*contain;/)
    assert.match(imgBlock.at(0), /outline:\s*1px solid var\(--dsw-alias-border-l1\);/)
    assert.match(imgBlock.at(0), /outline-offset:\s*-1px;/)
    assert.doesNotMatch(imgBlock.at(0), /#[0-9a-f]{3,8}\b|rgba?\(/i)

    assert.match(
      PRODUCTS_CSS,
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.omnimux-products-shot-img \{ transition: none; \}[\s\S]*?transform: none;/,
    )
  })
})
