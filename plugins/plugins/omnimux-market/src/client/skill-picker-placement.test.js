import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import * as SkillShelf from './skill-picker-logic.js'
import { resolveComposerCard, shouldOpenComposerMenuBelow } from '../../../../packages/client-shared/src/composer-geometry.js'
import { loadClientModule } from '../../tests/helpers/client-esm-loader.mjs'

const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })

function walk(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.children || []) {
    const match = walk(child, predicate)
    if (match) return match
  }
  return null
}

test('SkillPickerPanel opens below on top-seated composer and above on bottom-docked composer', () => {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="host" data-omnimux-starter-host="">
      <div id="seat" data-composer-seat="">
        <div id="card" data-composer-card="">
          <button id="anchor" type="button">技能</button>
        </div>
      </div>
    </div>
  </body></html>`)
  const win = dom.window
  const doc = win.document
  const host = doc.getElementById('host')
  const card = doc.getElementById('card')
  const anchor = doc.getElementById('anchor')

  win.innerWidth = 1440
  win.innerHeight = 900
  card.getBoundingClientRect = () => ({ top: 240, bottom: 350, left: 380, right: 1060, width: 680, height: 110 })
  anchor.getBoundingClientRect = () => ({ top: 312, bottom: 340, left: 420, right: 484, width: 64, height: 28 })

  const states = new Map()
  let cursor = 0
  const layoutEffects = []
  const globals = {
    window: win,
    document: doc,
    setTimeout,
    clearTimeout,
  }
  const modules = {
    './boot.js': {
      h,
      SkillShelf,
      resolveComposerCard,
      shouldOpenComposerMenuBelow,
      SearchField: 'SearchField',
      useState: (initial) => {
        const idx = cursor++
        if (!states.has(idx)) states.set(idx, typeof initial === 'function' ? initial() : initial)
        return [states.get(idx), (value) => {
          const prev = states.get(idx)
          states.set(idx, typeof value === 'function' ? value(prev) : value)
        }]
      },
      useRef: (initial) => {
        const idx = cursor++
        if (!states.has(idx)) states.set(idx, { current: initial })
        return states.get(idx)
      },
      useEffect: () => {},
      useLayoutEffect: (fn) => { layoutEffects.push(fn) },
      useCallback: (fn) => fn,
    },
    './api.js': { api: async () => ({ body: { items: [] } }) },
    './i18n.js': { I18nProvider: 'I18nProvider', lookup: (key) => key },
    './portal.js': { createPortal: (node) => node },
    './session-create.js': {
      activateSharedToolSkill: () => {},
      createSkillSession: async () => ({ ok: true }),
      currentPlazaSessionId: () => 's1',
      skillCreationInputs: new Map(),
    },
    './runtime-state.js': { marketRuntime: { plazaSessions: null } },
  }

  const { SkillPickerPanel } = loadClientModule('./skill-picker.js', { globals, modules })
  const renderOnce = () => {
    cursor = 0
    layoutEffects.length = 0
    const tree = SkillPickerPanel({ open: true, anchorRef: { current: anchor }, onClose: () => {}, onPick: () => true, onExplore: () => {}, onCreate: async () => ({ ok: true }), t: (k) => k })
    for (const eff of layoutEffects) eff()
    return tree
  }

  // First pass runs place() while loading; second pass observes updated pos state
  renderOnce()
  const topTree = renderOnce()
  const topPanel = walk(topTree, (node) => node.props?.className === 'sh-picker')
  assert.equal(topPanel.props['data-placement'], 'bottom')
  assert.equal(topPanel.props.style.top, '358px')
  assert.equal(topPanel.props.style.maxHeight, '480px')

  // Dock composer at bottom -> flips upward
  host.setAttribute('data-omnimux-dock-open', '')
  card.getBoundingClientRect = () => ({ top: 760, bottom: 880, left: 380, right: 1060, width: 680, height: 120 })
  anchor.getBoundingClientRect = () => ({ top: 842, bottom: 870, left: 420, right: 484, width: 64, height: 28 })
  renderOnce()
  const botTree = renderOnce()
  const botPanel = walk(botTree, (node) => node.props?.className === 'sh-picker')
  assert.equal(botPanel.props['data-placement'], 'top')
  assert.ok(parseInt(botPanel.props.style.top, 10) < 760, 'bottom-docked skill picker must open above card top')
  const bootSource = readFileSync(new URL('./boot.js', import.meta.url), 'utf8')
  assert.match(bootSource, /\bresolveComposerCard\b/, 'boot.js must re-export resolveComposerCard')
  assert.match(bootSource, /\bshouldOpenComposerMenuBelow\b/, 'boot.js must re-export shouldOpenComposerMenuBelow')
  dom.window.close()
})
