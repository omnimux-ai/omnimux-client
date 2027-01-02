import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const require = createRequire(import.meta.url)

async function loadComputeReplyPopoverPos() {
  const out = await build({
    entryPoints: [join(here, 'GroupReplyPicker.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [resolve(repo, 'plugins/omnimux-bots/node_modules')],
    external: ['react', 'react-dom', 'dsh-ui-kit', 'dsh-ui-kit/button', 'dsh-ui-kit/controls', '@deepseek-ai/dsh-client-ui-primitives'],
    loader: { '.jsx': 'jsx', '.js': 'jsx' },
  })
  const dshStub = { Button: 'button', createPortalSafe: (node) => node }
  const primitivesStub = {
    IconChevronDownOutlineRegular: 'span',
    IconUsersOutlineRegular: 'span',
    IconStopFillRegular: 'span',
    Tooltip: ({ children }) => children,
  }
  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'dsh-ui-kit' || id === 'dsh-ui-kit/button' || id === 'dsh-ui-kit/controls') return dshStub
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    return require(id)
  }
  new Function('require', 'module', 'exports', out.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports.computeReplyPopoverPos
}

test('computeReplyPopoverPos avoids overlap on tight top space and respects rightbar flex-end & bottom dock', async () => {
  const computeReplyPopoverPos = await loadComputeReplyPopoverPos()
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

    // Rightbar open (seat justify-content: flex-end) flips upward
    seatJustify = 'flex-end'
    const rightbarPos = computeReplyPopoverPos(trig)
    assert.equal(rightbarPos.placement, 'top')

    // Bottom-docked composer flips upward
    seatJustify = 'flex-start'
    host.setAttribute('data-omnimux-dock-open', '')
    card.getBoundingClientRect = () => ({ top: 760, bottom: 880, left: 380, right: 1060, width: 680, height: 120 })
    trig.getBoundingClientRect = () => ({ top: 842, bottom: 870, left: 420, right: 500, width: 80, height: 28 })
    const botPos = computeReplyPopoverPos(trig)
    assert.equal(botPos.placement, 'top')
    assert.ok(botPos.top < 760)
  } finally {
    globalThis.window = prevWin
    globalThis.document = prevDoc
    dom.window.close()
  }
})
