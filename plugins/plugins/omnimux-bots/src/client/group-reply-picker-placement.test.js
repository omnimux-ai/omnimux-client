import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const require = createRequire(import.meta.url)

async function loadGroupReplyPickerModule() {
  const out = await build({
    entryPoints: [join(here, 'GroupReplyPicker.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [resolve(repo, 'plugins/omnimux-bots/node_modules')],
    external: ['react', 'react-dom', 'react-dom/client', 'dsh-ui-kit', 'dsh-ui-kit/button', 'dsh-ui-kit/controls', '@deepseek-ai/dsh-client-ui-primitives'],
    loader: { '.jsx': 'jsx', '.js': 'jsx' },
  })
  const dshStub = {
    Button: React.forwardRef(({ children, size: _s, variant: _v, staticScale: _ss, trailingIcon, onClick, onMouseDown, disabled, className, role, type = 'button', ...rest }, ref) => (
      React.createElement('button', { ref, type, role, disabled, className, onClick, onMouseDown, ...rest }, children, trailingIcon)
    )),
    createPortalSafe: (node, target) => (target ? node : node),
  }
  const primitivesStub = {
    IconChevronDownOutlineRegular: () => React.createElement('span', { 'data-icon': 'chevron' }),
    IconUsersOutlineRegular: () => React.createElement('span', { 'data-icon': 'users' }),
    IconStopFillRegular: () => React.createElement('span', { 'data-icon': 'stop' }),
    Tooltip: ({ children }) => children,
  }
  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'dsh-ui-kit' || id === 'dsh-ui-kit/button' || id === 'dsh-ui-kit/controls') return dshStub
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    return require(id)
  }
  new Function('require', 'module', 'exports', out.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports
}

test('computeReplyPopoverPos avoids overlap on tight top space, checks boundaries, and isolates dock-open & rightbar flex-end', async () => {
  const { computeReplyPopoverPos } = await loadGroupReplyPickerModule()
  const dom = new JSDOM(`<!doctype html><html data-omnimux-composer-density="full"><body>
    <div id="host" data-omnimux-starter-host="">
      <div id="seat" data-composer-seat="">
        <div id="card" data-composer-card="">
          <button id="trig" type="button">所有人</button>
        </div>
      </div>
    </div>
  </body></html>`)
  const prevWin = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  try {
    const win = dom.window
    const host = win.document.getElementById('host')
    const seat = win.document.getElementById('seat')
    const card = win.document.getElementById('card')
    const trig = win.document.getElementById('trig')
    let seatJustify = 'flex-start'
    win.innerWidth = 1440
    win.innerHeight = 900
    win.getComputedStyle = (el) => ({ justifyContent: el === seat ? seatJustify : '' })

    // Wide home top-seated composer
    card.getBoundingClientRect = () => ({ top: 240, bottom: 350, left: 380, right: 1060, width: 680, height: 110 })
    trig.getBoundingClientRect = () => ({ top: 312, bottom: 340, left: 420, right: 500, width: 80, height: 28 })
    const topPos = computeReplyPopoverPos(trig)
    assert.equal(topPos.placement, 'bottom')
    assert.equal(topPos.top, 356)
    assert.equal(topPos.maxHeight, 280)

    // Tight below space (spaceBelow = 210, estHeight = 240): MUST NOT pull top above cardBottom (690)
    card.getBoundingClientRect = () => ({ top: 580, bottom: 690, left: 380, right: 1060, width: 680, height: 110 })
    trig.getBoundingClientRect = () => ({ top: 652, bottom: 680, left: 420, right: 500, width: 80, height: 28 })
    const tightPos = computeReplyPopoverPos(trig)
    assert.equal(tightPos.placement, 'bottom')
    assert.equal(tightPos.top, 696)
    assert.ok(tightPos.top >= 690, 'popover must never overlap composer card bottom')
    assert.equal(tightPos.maxHeight, 196)
    assert.ok(tightPos.top + tightPos.maxHeight <= 892, 'popover must stay inside viewport bottom margin')

    // Exact boundary: spaceBelow = 160 opens below; spaceBelow = 159 flips upward
    card.getBoundingClientRect = () => ({ top: 630, bottom: 740, left: 380, right: 1060, width: 680, height: 110 })
    trig.getBoundingClientRect = () => ({ top: 702, bottom: 730, left: 420, right: 500, width: 80, height: 28 })
    assert.equal(computeReplyPopoverPos(trig).placement, 'bottom')
    card.getBoundingClientRect = () => ({ top: 631, bottom: 741, left: 380, right: 1060, width: 680, height: 110 })
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')

    // Zero-sized hidden rect and non-finite cardRect fall back cleanly to trigger above placement
    trig.getBoundingClientRect = () => ({ top: 420, bottom: 448, left: 420, right: 500, width: 80, height: 28 })
    card.getBoundingClientRect = () => ({ top: 0, bottom: 0, width: 0, height: 0 })
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
    card.getBoundingClientRect = () => ({ top: Number.NaN, bottom: Number.NaN, width: 0, height: 0 })
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')

    // Isolated data-omnimux-dock-open (spaceBelow = 210 >= 160, spaceAbove = 580 > spaceBelow)
    card.getBoundingClientRect = () => ({ top: 580, bottom: 690, left: 380, right: 1060, width: 680, height: 110 })
    trig.getBoundingClientRect = () => ({ top: 652, bottom: 680, left: 420, right: 500, width: 80, height: 28 })
    host.setAttribute('data-omnimux-dock-open', '')
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
    host.removeAttribute('data-omnimux-dock-open')

    // Split-compact and short/icon density disable top-seated override
    win.document.documentElement.setAttribute('data-omnimux-split-compact', '')
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
    win.document.documentElement.removeAttribute('data-omnimux-split-compact')
    win.document.documentElement.setAttribute('data-omnimux-composer-density', 'short')
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
    win.document.documentElement.setAttribute('data-omnimux-composer-density', 'icon')
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
    win.document.documentElement.setAttribute('data-omnimux-composer-density', 'full')

    // Rightbar open (seat justify-content: flex-end) flips upward
    seatJustify = 'flex-end'
    assert.equal(computeReplyPopoverPos(trig).placement, 'top')
  } finally {
    globalThis.window = prevWin
    globalThis.document = prevDoc
    dom.window.close()
  }
})

test('GroupReplyPicker updates --omnimux-bots-popover-max-height when viewport shrinks on resize', async () => {
  const { GroupReplyPicker } = await loadGroupReplyPickerModule()
  const dom = new JSDOM(`<!doctype html><html data-omnimux-composer-density="full"><body>
    <div id="host" data-omnimux-starter-host="">
      <div id="seat" data-composer-seat="">
        <div id="card" data-composer-card="">
          <div id="root"></div>
        </div>
      </div>
    </div>
  </body></html>`)
  const prevWin = globalThis.window
  const prevDoc = globalThis.document
  const prevNode = globalThis.Node
  const prevHTMLElement = globalThis.HTMLElement
  const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.Node = dom.window.Node
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  let root = null
  try {
    const win = dom.window
    const seat = win.document.getElementById('seat')
    const card = win.document.getElementById('card')
    const container = win.document.getElementById('root')
    win.innerWidth = 1440
    win.innerHeight = 900
    win.getComputedStyle = (el) => ({ justifyContent: el === seat ? 'flex-start' : '' })
    card.getBoundingClientRect = () => ({ top: 440, bottom: 550, left: 380, right: 1060, width: 680, height: 110 })

    root = createRoot(container)
    await act(async () => {
      root.render(React.createElement(GroupReplyPicker, {
        members: [{ id: 'm1', name: 'Alice', role: 'Lead' }],
        t: (key) => key,
      }))
    })
    const trig = container.querySelector('[data-omx-reply-picker="true"]')
    trig.getBoundingClientRect = () => ({ top: 512, bottom: 540, left: 420, right: 500, width: 80, height: 28 })

    await act(async () => { trig.click() })
    const pop = win.document.querySelector('.omx-reply-picker-popover')
    assert.equal(pop.getAttribute('data-placement'), 'bottom')
    assert.equal(pop.style.getPropertyValue('--omnimux-bots-popover-top'), '556px')
    assert.equal(pop.style.getPropertyValue('--omnimux-bots-popover-max-height'), '280px')

    // Shrink viewport height: top stays 556px, only maxHeight changes (900 -> 720 => 720 - 556 - 8 = 156px)
    win.innerHeight = 720
    await act(async () => { win.dispatchEvent(new win.Event('resize')) })
    assert.equal(pop.style.getPropertyValue('--omnimux-bots-popover-top'), '556px')
    assert.equal(pop.style.getPropertyValue('--omnimux-bots-popover-max-height'), '156px')
  } finally {
    if (root) await act(async () => { root.unmount() })
    globalThis.window = prevWin
    globalThis.document = prevDoc
    globalThis.Node = prevNode
    globalThis.HTMLElement = prevHTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
    dom.window.close()
  }
})
