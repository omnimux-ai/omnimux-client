import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'
import {
  COMPOSER_COMPACT_ATTR,
  COMPOSER_MENU_MIN_BELOW_PX,
  INLINE_DENSITY,
  INLINE_GEOMETRY_PROPERTIES,
  computeComposerPopoverVertical,
  getInlineCardOverrides,
  isComposerTopSeated,
  measureInlineComposerDemand,
  releaseInlineComposerGeometry,
  resolveComposerCard,
  shouldOpenComposerMenuBelow,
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

test('composer-geometry: shouldOpenComposerMenuBelow and computeComposerPopoverVertical cover top, multiline top, docked, split-compact, bottom, and short viewports', () => {
  const dom = new JSDOM(`<!doctype html><html data-omnimux-composer-density="full"><body>
    <div id="host" data-omnimux-starter-host="">
      <div id="seat" data-composer-seat="">
        <div id="top-card" data-composer-card=""><button id="top-btn"></button></div>
      </div>
    </div>
    <div id="active-seat" data-composer-seat="">
      <div id="bottom-card" data-composer-card=""><button id="bottom-btn"></button></div>
    </div>
    <button id="standalone"></button>
  </body></html>`)
  const doc = dom.window.document
  const win = dom.window
  const host = doc.getElementById('host')
  const seat = doc.getElementById('seat')
  const topCard = doc.getElementById('top-card')
  const topBtn = doc.getElementById('top-btn')
  const bottomCard = doc.getElementById('bottom-card')
  const bottomBtn = doc.getElementById('bottom-btn')
  const standalone = doc.getElementById('standalone')

  assert.equal(COMPOSER_MENU_MIN_BELOW_PX, 160)
  assert.equal(resolveComposerCard(topBtn, doc), topCard)
  assert.equal(resolveComposerCard(topCard, doc), topCard)
  assert.equal(resolveComposerCard(bottomBtn, doc), bottomCard)
  assert.equal(resolveComposerCard(standalone, doc), null)

  win.innerHeight = 900
  win.getComputedStyle = (el) => ({ justifyContent: el === seat ? 'flex-start' : 'flex-end' })

  // Wide home top-seated composer (typical 1440x900) opens below
  topCard.getBoundingClientRect = () => ({ top: 250, bottom: 360, height: 110 })
  assert.equal(isComposerTopSeated(topCard, doc, win), true)
  assert.equal(shouldOpenComposerMenuBelow(topBtn, win), true)
  const topVert = computeComposerPopoverVertical(topCard, win, { gap: 8, edgeMargin: 12, maxHeight: 460, minHeight: 120 })
  assert.equal(topVert.placement, 'bottom')
  assert.equal(topVert.top, 368)
  assert.equal(topVert.bottom, null)
  assert.equal(topVert.maxHeight, 460)

  // Multiline top-seated composer past midpoint still opens below while >= 160px remains
  topCard.getBoundingClientRect = () => ({ top: 440, bottom: 690, height: 250 })
  assert.equal(shouldOpenComposerMenuBelow(topCard, win), true)

  // When below room drops under 160px, fall back upward
  topCard.getBoundingClientRect = () => ({ top: 440, bottom: 760, height: 320 })
  assert.equal(shouldOpenComposerMenuBelow(topCard, win), false)

  // Scrolled sticky dock ([data-omnimux-dock-open]) disables top-seated override
  topCard.getBoundingClientRect = () => ({ top: 440, bottom: 690, height: 250 })
  host.setAttribute('data-omnimux-dock-open', '')
  assert.equal(isComposerTopSeated(topCard, doc, win), false)
  assert.equal(shouldOpenComposerMenuBelow(topCard, win), false)
  host.removeAttribute('data-omnimux-dock-open')

  // Split compact disables top-seated override
  doc.documentElement.setAttribute('data-omnimux-split-compact', '')
  assert.equal(isComposerTopSeated(topCard, doc, win), false)
  doc.documentElement.removeAttribute('data-omnimux-split-compact')

  // Active bottom-docked composer opens upward
  bottomCard.getBoundingClientRect = () => ({ top: 760, bottom: 880, height: 120 })
  assert.equal(shouldOpenComposerMenuBelow(bottomCard, win), false)
  const botVert = computeComposerPopoverVertical(bottomCard, win, { gap: 8, edgeMargin: 12, maxHeight: 460, minHeight: 120 })
  assert.equal(botVert.placement, 'top')
  assert.equal(botVert.top, null)
  assert.equal(botVert.bottom, 148)
  assert.equal(botVert.maxHeight, 460)

  // Missing rect.bottom falls back using height
  topCard.getBoundingClientRect = () => ({ top: 100, height: 120 })
  assert.equal(shouldOpenComposerMenuBelow(topCard, win), true)

  // Hidden zero-sized rect and detached node return false
  topCard.getBoundingClientRect = () => ({ top: 0, bottom: 0, width: 0, height: 0 })
  assert.equal(shouldOpenComposerMenuBelow(topCard, win), false)
  const detached = doc.createElement('div')
  detached.setAttribute('data-composer-card', '')
  detached.getBoundingClientRect = () => ({ top: 100, bottom: 200, width: 600, height: 100 })
  assert.equal(shouldOpenComposerMenuBelow(detached, win), false)

  // Standalone short viewport with tiny space above falls back below without overflowing bottom
  const soloDom = new JSDOM('<!doctype html><html><body><button id="standalone"></button></body></html>')
  const soloWin = soloDom.window
  const soloBtn = soloDom.window.document.getElementById('standalone')
  soloWin.innerHeight = 280
  soloBtn.getBoundingClientRect = () => ({ top: 40, bottom: 100, height: 60 })
  const shortVert = computeComposerPopoverVertical(soloBtn, soloWin, { gap: 8, edgeMargin: 12, maxHeight: 460, minHeight: 120 })
  assert.equal(shortVert.placement, 'bottom')
  assert.equal(shortVert.top, 108)
  assert.equal(shortVert.maxHeight, 160)

  // Tiny viewport caps maxHeight strictly within viewport bounds
  soloWin.innerHeight = 180
  const tinyVert = computeComposerPopoverVertical(soloBtn, soloWin, { gap: 8, edgeMargin: 12, maxHeight: 460, minHeight: 120 })
  assert.ok(tinyVert.maxHeight <= 180 - 24, 'tiny viewport maxHeight must not exceed viewport height minus margins')
  if (tinyVert.placement === 'bottom') {
    assert.ok(tinyVert.top + tinyVert.maxHeight <= 180 - 12, 'bottom placement must not overflow viewport bottom')
  }
  soloDom.window.close()
  dom.window.close()
})
