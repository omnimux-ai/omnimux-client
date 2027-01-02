import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const require = createRequire(import.meta.url)

async function loadClipContextChip() {
  const output = await build({
    entryPoints: [join(here, 'ClipContextChip.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    nodePaths: [resolve(repo, 'plugins/omnimux/node_modules')],
    external: ['react', 'react-dom', 'dsh-ui-kit', 'dsh-ui-kit/button', '@deepseek-ai/dsh-client-ui-primitives'],
    loader: { '.jsx': 'jsx', '.js': 'jsx', '.ts': 'ts', '.tsx': 'tsx' },
  })
  const dshStub = {
    Button: ({ children, role, onClick, disabled, variant: _v, size: _s, staticScale: _ss, ...rest }) => (
      React.createElement('button', { type: 'button', role, disabled, onClick, ...rest }, children)
    ),
  }
  const primitivesStub = {
    IconSparkleMedium: () => React.createElement('span', { 'data-icon': 'sparkle' }),
  }
  const mod = { exports: {} }
  const customRequire = (id) => {
    if (id === 'dsh-ui-kit' || id === 'dsh-ui-kit/button') return dshStub
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    return require(id)
  }
  new Function('require', 'module', 'exports', output.outputFiles[0].text)(customRequire, mod, mod.exports)
  return mod.exports.ClipContextChip
}

describe('ClipContextChip unified attachment rail card', () => {
  it('mounts ClipContextChip inside AttachmentTrayRail and consolidates compact card & opaque popover CSS', () => {
    const traySource = readFileSync(join(here, 'AttachmentTray.tsx'), 'utf8')
    const stylesJsSource = readFileSync(join(here, '../styles.js'), 'utf8')
    const dockStylesSource = readFileSync(join(here, 'dockStyles.ts'), 'utf8')
    const cssSource = readFileSync(join(here, 'styles.css'), 'utf8')

    // Clip card must render inside AttachmentTrayRail (inside .omx-attachment-dock -> .omx-attachment-tray)
    const railStart = traySource.indexOf('const AttachmentTrayRail')
    const railEnd = traySource.indexOf('const SHOW_MANUAL_LINK_BUTTON')
    const railSection = traySource.slice(railStart, railEnd)
    assert.match(railSection, /<ClipContextChip/)
    assert.match(traySource, /const hasRailContent = hasClip \|\| hasOmnimux \|\| hasNative;/)

    const returnStart = traySource.indexOf('return (\n    <>')
    const dockStart = traySource.indexOf('className="omx-attachment-dock"', returnStart)
    assert.ok(dockStart > returnStart)
    assert.doesNotMatch(traySource.slice(returnStart, dockStart), /<ClipContextChip/)

    // Legacy full-width rules in client/styles.js must be removed while focus ring stays intact
    assert.match(stylesJsSource, /\[data-composer-card\]\[data-omnimux-clip-focus\]:focus-within/)
    assert.doesNotMatch(stylesJsSource, /\.omx-clip-context-chip/)

    // Both dockStyles.ts and styles.css define the unified 40px / 110-165px card,
    // place .omx-clip-context-* overrides strictly after .omx-att-card__file-ext,
    // scope inner overrides and popover buttons to beat base file-card and Button.module.css rules,
    // and keep the L2 popover opaque with zero backdrop-filter.
    for (const sheet of [dockStylesSource, cssSource]) {
      assert.match(sheet, /\.omx-att-card--file\s*\{[^}]*height:\s*40px;[^}]*min-width:\s*110px;[^}]*max-width:\s*165px;[^}]*border-radius:\s*8px;/)
      const fileExtIndex = sheet.indexOf('.omx-att-card__file-ext')
      const clipChipIndex = sheet.indexOf('.omx-clip-context-chip')
      assert.ok(fileExtIndex >= 0 && clipChipIndex > fileExtIndex, '.omx-clip-context-chip must follow .omx-att-card__file-ext')
      assert.match(sheet, /\.omx-clip-context-chip\s*\{[^}]*padding:\s*0;/)
      assert.match(sheet, /\.omx-clip-context-chip\s+\.omx-clip-context-icon\s*\{[^}]*color:\s*var\(--dsw-alias-brand-primary\);/)
      assert.match(sheet, /\.omx-clip-context-chip\s+\.omx-clip-context-title\s*\{[^}]*max-width:\s*100%;/)
      assert.match(sheet, /\.omx-clip-context-chip\s+\.omx-clip-context-sub\s*\{[^}]*font-size:\s*10px;[^}]*text-transform:\s*none;/)
      assert.match(sheet, /\.omx-clip-context-popover\s+button\.omx-clip-context-pin:not\(:disabled\)/)
      assert.match(sheet, /\.omx-clip-context-popover\s+button\.omx-clip-context-pill:not\(:disabled\)/)
      assert.match(sheet, /\.omx-clip-context-popover\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2\);/)
      const popoverMatch = sheet.match(/\.omx-clip-context-popover\s*\{[^}]*\}/)
      assert.ok(popoverMatch, 'popover rule must exist')
      assert.doesNotMatch(popoverMatch[0], /backdrop-filter/)
      assert.doesNotMatch(sheet, /\u00b7/)
    }
  })

  it('keeps resting card compact without empty placeholder, toggles popover, closes on Escape/outside/dismiss/null', async () => {
    const ClipContextChip = await loadClipContextChip()
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><button id="outside">outside</button></body></html>', {
      url: 'http://127.0.0.1/',
    })
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    const prevNode = globalThis.Node
    const prevHTMLElement = globalThis.HTMLElement
    const prevCustomEvent = globalThis.CustomEvent
    const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.Node = dom.window.Node
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.CustomEvent = dom.window.CustomEvent
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    const dismissed = []
    const inserted = []
    const anchor = dom.window.document.createElement('span')
    const bridge = {
      dismiss: (a) => dismissed.push(a),
      togglePin: () => false,
    }
    const baseClip = {
      mode: 'studio',
      title: 'Spring Opening 27s Cut',
      playheadSec: 12.4,
      durationSec: 139.1,
      selectedClips: [],
    }
    let root
    try {
      const container = dom.window.document.getElementById('root')
      root = createRoot(container)
      await act(async () => {
        root.render(React.createElement(ClipContextChip, {
          bridge,
          anchor,
          clip: baseClip,
          pinned: false,
          onInsertMention: (ref, label) => inserted.push({ ref, label }),
        }))
      })

      const card = container.querySelector('.omx-att-card.omx-att-card--file.omx-clip-context-chip')
      assert.ok(card, 'card must share omx-att-card--file footprint classes')
      assert.equal(card.textContent.includes('未选中片段'), false, 'must omit empty selection placeholder')
      assert.equal(card.textContent.includes('独立剪辑'), false, 'must avoid mode echo when project title exists')
      assert.match(card.textContent, /Spring Opening 27s Cut/)
      assert.match(card.textContent, /00:12\.4 \/ 02:19\.1/)
      assert.equal(dom.window.document.querySelector('.omx-clip-context-popover'), null)

      const trigger = card.querySelector('.omx-clip-context-trigger')
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')

      // Click opens portaled L2 popover
      await act(async () => { trigger.click() })
      let popover = dom.window.document.body.querySelector('.omx-clip-context-popover')
      assert.ok(popover, 'popover must render in document.body on click')
      assert.equal(trigger.getAttribute('aria-expanded'), 'true')
      assert.equal(popover.textContent.includes('未选中片段'), false, 'popover must omit empty selection placeholder')
      assert.match(popover.textContent, /独立剪辑/)

      // Controlled-mode @ mention insertion inside popover
      const playheadPill = popover.querySelector('.omx-clip-context-pill')
      assert.ok(playheadPill, 'playhead pill must be clickable in controlled mode')
      await act(async () => { playheadPill.click() })
      assert.deepEqual(inserted, [{ ref: 'clip:playhead', label: '播放头' }])

      // Escape closes popover and restores focus to card trigger
      await act(async () => {
        dom.window.document.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      assert.equal(dom.window.document.body.querySelector('.omx-clip-context-popover'), null)
      assert.equal(trigger.getAttribute('aria-expanded'), 'false')
      assert.equal(dom.window.document.activeElement, trigger, 'Escape must return focus to card trigger')

      // Reopen then close via outside pointerdown
      await act(async () => { trigger.click() })
      assert.ok(dom.window.document.body.querySelector('.omx-clip-context-popover'))
      await act(async () => {
        const outside = dom.window.document.getElementById('outside')
        outside.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }))
      })
      assert.equal(dom.window.document.body.querySelector('.omx-clip-context-popover'), null)

      // Reopen then dismiss via corner remove button without toggling trigger
      await act(async () => { trigger.click() })
      const removeBtn = card.querySelector('.omx-att-card__remove-btn')
      assert.ok(removeBtn)
      await act(async () => { removeBtn.click() })
      assert.deepEqual(dismissed, [anchor])
      assert.equal(dom.window.document.body.querySelector('.omx-clip-context-popover'), null)

      // Reopen then clear clip to null -> popover closes automatically
      await act(async () => { trigger.click() })
      assert.ok(dom.window.document.body.querySelector('.omx-clip-context-popover'))
      await act(async () => {
        root.render(React.createElement(ClipContextChip, {
          bridge,
          anchor,
          clip: null,
          pinned: false,
        }))
      })
      assert.equal(dom.window.document.body.querySelector('.omx-clip-context-popover'), null)
      assert.equal(container.querySelector('.omx-clip-context-chip'), null)
    } finally {
      if (root) await act(async () => { root.unmount() })
      globalThis.window = prevWin
      globalThis.document = prevDoc
      globalThis.Node = prevNode
      globalThis.HTMLElement = prevHTMLElement
      globalThis.CustomEvent = prevCustomEvent
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      dom.window.close()
    }
  })

  it('opens popover below composer card without overlapping when top-seated and above when bottom-docked', async () => {
    const ClipContextChip = await loadClipContextChip()
    const dom = new JSDOM(`<!doctype html><html data-omnimux-composer-density="full"><body>
      <div id="host" data-omnimux-starter-host="">
        <div id="seat" data-composer-seat="">
          <div id="composer" data-composer-card="">
            <div id="root"></div>
          </div>
        </div>
      </div>
    </body></html>`)
    const prevWin = globalThis.window
    const prevDoc = globalThis.document
    const prevNode = globalThis.Node
    const prevHTMLElement = globalThis.HTMLElement
    const prevCustomEvent = globalThis.CustomEvent
    const prevActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.Node = dom.window.Node
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.CustomEvent = dom.window.CustomEvent
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    let root = null
    try {
      dom.window.innerWidth = 1440
      dom.window.innerHeight = 900
      const host = dom.window.document.getElementById('host')
      const composer = dom.window.document.getElementById('composer')
      const container = dom.window.document.getElementById('root')
      const anchor = dom.window.document.createElement('div')
      const bridge = {
        getSnapshot: () => ({ clips: [], pinned: false }),
        subscribe: () => () => {},
        setPinned: () => {},
        insertReference: () => {},
        dismiss: () => {},
      }
      const clip = {
        sessionId: 'clip-pos',
        title: 'Demo Clip',
        range: { start: 0, end: 5 },
        tracks: [],
        selectionCount: 1,
      }
      // Top-seated composer with tight space below (spaceBelow = 160 -> must NOT overlap card bottom 740)
      composer.getBoundingClientRect = () => ({ top: 620, bottom: 740, left: 380, right: 1060, width: 680, height: 120 })
      root = createRoot(container)
      await act(async () => {
        root.render(React.createElement(ClipContextChip, { bridge, anchor, clip, pinned: false }))
      })
      const card = container.querySelector('.omx-clip-context-chip')
      card.getBoundingClientRect = () => ({ top: 640, bottom: 680, left: 400, right: 540, width: 140, height: 40 })
      const trigger = card.querySelector('.omx-clip-context-trigger')
      await act(async () => { trigger.click() })
      const pop = dom.window.document.body.querySelector('.omx-clip-context-popover')
      assert.equal(pop.getAttribute('data-placement'), 'bottom')
      const topPx = parseInt(pop.style.top, 10)
      const maxHPx = parseInt(pop.style.maxHeight, 10)
      assert.ok(topPx >= 748, 'popover top must stay below composer card bottom + gap')
      assert.ok(maxHPx <= 900 - topPx - 12, 'popover maxHeight must stay within bottom margin')

      // Bottom-docked flips upward
      host.setAttribute('data-omnimux-dock-open', '')
      composer.getBoundingClientRect = () => ({ top: 760, bottom: 880, left: 380, right: 1060, width: 680, height: 120 })
      card.getBoundingClientRect = () => ({ top: 780, bottom: 820, left: 400, right: 540, width: 140, height: 40 })
      await act(async () => { dom.window.dispatchEvent(new dom.window.Event('resize')) })
      assert.equal(pop.getAttribute('data-placement'), 'top')
    } finally {
      if (root) await act(async () => { root.unmount() })
      globalThis.window = prevWin
      globalThis.document = prevDoc
      globalThis.Node = prevNode
      globalThis.HTMLElement = prevHTMLElement
      globalThis.CustomEvent = prevCustomEvent
      globalThis.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      dom.window.close()
    }
  })
})
