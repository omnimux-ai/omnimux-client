import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import {
  COMPOSER_COMPACT_ATTR,
  INLINE_DENSITY,
  INLINE_GEOMETRY_PROPERTIES,
  getInlineCardOverrides,
  measureInlineComposerDemand,
  releaseInlineComposerGeometry,
} from '../src/composer-geometry.js'

test('composer-geometry: shares inlineCardOverrides Map across duplicate module instances via Symbol.for', async () => {
  const freshUrl = new URL(`../src/composer-geometry.js?bust=${Date.now()}`, import.meta.url).href
  const second = await import(freshUrl)
  assert.equal(getInlineCardOverrides(), second.getInlineCardOverrides())
  assert.equal(COMPOSER_COMPACT_ATTR, 'data-omnimux-composer-density')
  assert.deepEqual(INLINE_GEOMETRY_PROPERTIES, ['width', 'max-width', 'margin-left', 'margin-right', 'left'])
})

test('composer-geometry: measures full-density row width cleanly and releases saved inline styles', () => {
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="card"><div class="row-top"><div class="tools" data-omx-quick-shortcut-controls><button>A</button></div></div></div></body></html>',
  )
  const card = dom.window.document.getElementById('card')
  const row = card.querySelector('.row-top')
  const btn = card.querySelector('button')
  card.getBoundingClientRect = () => ({ width: 520 })
  btn.getBoundingClientRect = () => ({ width: 96 })
  dom.window.getComputedStyle = (el) => {
    if (el === row) return { display: 'flex', flexDirection: 'row', columnGap: '8px', position: 'static', paddingLeft: '4px', paddingRight: '4px', borderLeftWidth: '0px', borderRightWidth: '0px' }
    if (el === btn || el.classList.contains('tools')) return { display: 'inline-flex', flexDirection: 'row', columnGap: '0px', position: 'static', paddingLeft: '0px', paddingRight: '0px', borderLeftWidth: '0px', borderRightWidth: '0px' }
    return { display: 'block', flexDirection: 'row', columnGap: '0px', position: 'static', paddingLeft: '10px', paddingRight: '10px', borderLeftWidth: '1px', borderRightWidth: '1px' }
  }

  card.setAttribute(INLINE_DENSITY, 'short')
  const demand = measureInlineComposerDemand(card)
  assert.equal(demand, 126)
  assert.equal(card.getAttribute(INLINE_DENSITY), 'short')

  card.style.setProperty('width', '400px', 'important')
  getInlineCardOverrides().set(card, [['width', '320px', ''], ['max-width', '', '']])
  releaseInlineComposerGeometry(card)
  assert.equal(card.style.getPropertyValue('width'), '320px')
  assert.equal(card.hasAttribute(INLINE_DENSITY), false)
  assert.equal(getInlineCardOverrides().has(card), false)
})
