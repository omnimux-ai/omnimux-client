import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { generatePixelAvatarDataUrl } from 'dsh-ui-kit/pixel-avatar'
import {
  AGENT_PRESET_AVATARS,
  AGENT_PRESET_CHANGED_EVENT,
  AGENT_PRESET_NAMES,
  BUILTIN_EXPERT_COVERS,
  MENU_AVATAR_SIZE_PX,
  MENU_ITEM_MIN_HEIGHT_PX,
  PRESET_AVATAR_HOST_KEY,
  PRESET_DESC_ATTR,
  PRESET_DUPLICATE_ATTR,
  PRESET_ICON_HIDDEN_ATTR,
  PRESET_ID_ATTR,
  PRESET_ITEM_ATTR,
  PRESET_MENU_ATTR,
  PRESET_MENU_AVATAR_CLASS,
  PRESET_SEAT_ATTR,
  PRESET_SEAT_AVATAR_CLASS,
  SEAT_AVATAR_SIZE_PX,
  agentPresetEnhancerState,
  applyAgentPresetAvatars,
  clearAgentPresetAvatarOverrides,
  clearInjectedAvatars,
  findAgentPresetMenus,
  findAgentPresetSeat,
  installAgentPresetAvatarEnhancer,
  isAgentPresetMenuItem,
  isAgentPresetSeatButton,
  readAgentPresetAvatarOverrides,
  registerAgentPresetAvatar,
  resetAgentPresetEnhancerForTests,
  resolveAgentPresetAvatar,
  resolveAgentPresetId,
  resolvePresetCoverUrl,
  seatLabelText,
  syncMenuAvatars,
  syncSeatAvatar,
  uninstallAgentPresetAvatarEnhancer,
} from './agent-preset-enhancer.js'
import {
  AGENT_PRESET_AVATARS as CATALOG_AVATARS,
  AGENT_PRESET_CHANGED_EVENT as CATALOG_CHANGED_EVENT,
  AGENT_PRESET_NAMES as CATALOG_NAMES,
  BUILTIN_EXPERT_COVERS as CATALOG_COVERS,
  MENU_AVATAR_SIZE_PX as CATALOG_MENU_SIZE_PX,
  MENU_ITEM_MIN_HEIGHT_PX as CATALOG_MENU_MIN_HEIGHT_PX,
  PRESET_AVATAR_HOST_KEY as CATALOG_HOST_KEY,
  PRESET_DESC_ATTR as CATALOG_DESC_ATTR,
  PRESET_DUPLICATE_ATTR as CATALOG_DUPLICATE_ATTR,
  PRESET_ICON_HIDDEN_ATTR as CATALOG_ICON_HIDDEN_ATTR,
  PRESET_ID_ATTR as CATALOG_ID_ATTR,
  PRESET_ITEM_ATTR as CATALOG_ITEM_ATTR,
  PRESET_MENU_ATTR as CATALOG_MENU_ATTR,
  PRESET_MENU_AVATAR_CLASS as CATALOG_MENU_AVATAR_CLASS,
  PRESET_SEAT_ATTR as CATALOG_SEAT_ATTR,
  PRESET_SEAT_AVATAR_CLASS as CATALOG_SEAT_AVATAR_CLASS,
  SEAT_AVATAR_SIZE_PX as CATALOG_SEAT_SIZE_PX,
  clearAgentPresetAvatarOverrides as catalogClearOverrides,
  readAgentPresetAvatarOverrides as catalogReadOverrides,
  registerAgentPresetAvatar as catalogRegisterAvatar,
  resolveAgentPresetAvatar as catalogResolveAvatar,
  resolveAgentPresetId as catalogResolveId,
  resolvePresetCoverUrl as catalogResolveCoverUrl,
} from './agent-preset-catalog.js'
import {
  applyAgentPresetAvatars as domApplyAvatars,
  clearInjectedAvatars as domClearInjected,
  findAgentPresetMenus as domFindMenus,
  findAgentPresetSeat as domFindSeat,
  isAgentPresetMenuItem as domIsMenuItem,
  isAgentPresetSeatButton as domIsSeatButton,
  seatLabelText as domSeatLabelText,
  syncMenuAvatars as domSyncMenus,
  syncSeatAvatar as domSyncSeat,
} from './agent-preset-dom.js'

const previousDocument = globalThis.document
const previousMutationObserver = globalThis.MutationObserver
const previousIconSrc = globalThis.iconSrc
const openWindows = []

afterEach(() => {
  resetAgentPresetEnhancerForTests()
  while (openWindows.length > 0) {
    openWindows.pop().close()
  }
  if (previousDocument === undefined) delete globalThis.document
  else globalThis.document = previousDocument
  if (previousMutationObserver === undefined) delete globalThis.MutationObserver
  else globalThis.MutationObserver = previousMutationObserver
  if (previousIconSrc === undefined) delete globalThis.iconSrc
  else globalThis.iconSrc = previousIconSrc
})

function createInstrumentedDoc(html) {
  const dom = new JSDOM(html)
  openWindows.push(dom.window)
  const rawDoc = dom.window.document
  const added = []
  const removed = []
  const active = []

  const instrumented = {
    body: rawDoc.body,
    documentElement: rawDoc.documentElement,
    defaultView: rawDoc.defaultView,
    createElement: (tag) => rawDoc.createElement(tag),
    querySelector: (selector) => rawDoc.querySelector(selector),
    querySelectorAll: (selector) => rawDoc.querySelectorAll(selector),
    addEventListener(type, listener, capture) {
      const entry = { type, listener, capture }
      added.push(entry)
      active.push(entry)
      rawDoc.addEventListener(type, listener, capture)
    },
    removeEventListener(type, listener, capture) {
      removed.push({ type, listener, capture })
      const index = active.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      )
      if (index >= 0) active.splice(index, 1)
      rawDoc.removeEventListener(type, listener, capture)
    },
  }

  return { dom, rawDoc, doc: instrumented, added, removed, active }
}

describe('agent-preset-enhancer extracted modules', () => {
  it('preserves strict reference parity between enhancer barrel and catalog/dom submodules', () => {
    assert.strictEqual(PRESET_SEAT_AVATAR_CLASS, CATALOG_SEAT_AVATAR_CLASS)
    assert.strictEqual(PRESET_MENU_AVATAR_CLASS, CATALOG_MENU_AVATAR_CLASS)
    assert.strictEqual(PRESET_MENU_ATTR, CATALOG_MENU_ATTR)
    assert.strictEqual(PRESET_ITEM_ATTR, CATALOG_ITEM_ATTR)
    assert.strictEqual(PRESET_DESC_ATTR, CATALOG_DESC_ATTR)
    assert.strictEqual(PRESET_DUPLICATE_ATTR, CATALOG_DUPLICATE_ATTR)
    assert.strictEqual(PRESET_SEAT_ATTR, CATALOG_SEAT_ATTR)
    assert.strictEqual(PRESET_ICON_HIDDEN_ATTR, CATALOG_ICON_HIDDEN_ATTR)
    assert.strictEqual(PRESET_ID_ATTR, CATALOG_ID_ATTR)
    assert.strictEqual(AGENT_PRESET_CHANGED_EVENT, CATALOG_CHANGED_EVENT)
    assert.strictEqual(PRESET_AVATAR_HOST_KEY, CATALOG_HOST_KEY)
    assert.equal(SEAT_AVATAR_SIZE_PX, CATALOG_SEAT_SIZE_PX)
    assert.equal(MENU_AVATAR_SIZE_PX, CATALOG_MENU_SIZE_PX)
    assert.equal(MENU_ITEM_MIN_HEIGHT_PX, CATALOG_MENU_MIN_HEIGHT_PX)
    assert.strictEqual(AGENT_PRESET_AVATARS, CATALOG_AVATARS)
    assert.strictEqual(AGENT_PRESET_NAMES, CATALOG_NAMES)
    assert.strictEqual(BUILTIN_EXPERT_COVERS, CATALOG_COVERS)
    assert.strictEqual(resolvePresetCoverUrl, catalogResolveCoverUrl)
    assert.strictEqual(registerAgentPresetAvatar, catalogRegisterAvatar)
    assert.strictEqual(clearAgentPresetAvatarOverrides, catalogClearOverrides)
    assert.strictEqual(readAgentPresetAvatarOverrides, catalogReadOverrides)
    assert.strictEqual(resolveAgentPresetId, catalogResolveId)
    assert.strictEqual(resolveAgentPresetAvatar, catalogResolveAvatar)

    assert.strictEqual(isAgentPresetSeatButton, domIsSeatButton)
    assert.strictEqual(findAgentPresetSeat, domFindSeat)
    assert.strictEqual(seatLabelText, domSeatLabelText)
    assert.strictEqual(syncSeatAvatar, domSyncSeat)
    assert.strictEqual(isAgentPresetMenuItem, domIsMenuItem)
    assert.strictEqual(findAgentPresetMenus, domFindMenus)
    assert.strictEqual(syncMenuAvatars, domSyncMenus)
    assert.strictEqual(applyAgentPresetAvatars, domApplyAvatars)
    assert.strictEqual(clearInjectedAvatars, domClearInjected)
  })

  it('resolves preset ids, override priority, and cover urls from catalog helpers', () => {
    assert.equal(resolveAgentPresetId(''), '')
    assert.equal(resolveAgentPresetId('全能社媒操盘手'), 'omni-agent')
    assert.equal(resolveAgentPresetId('custom-expert'), 'custom-expert')

    assert.equal(PRESET_AVATAR_HOST_KEY, '__omnimuxPresetAvatars')
    globalThis.__omnimuxPresetAvatars = { 'omni-agent': 'https://cdn.example/host.png' }
    assert.equal(resolveAgentPresetAvatar('omni-agent').src, 'https://cdn.example/host.png')

    assert.equal(registerAgentPresetAvatar('', 'https://cdn.example/empty.png'), false)
    assert.equal(registerAgentPresetAvatar('omni-agent', 'https://cdn.example/pinned.png'), true)
    assert.equal(resolveAgentPresetAvatar('全能社媒操盘手').src, 'https://cdn.example/pinned.png')

    clearAgentPresetAvatarOverrides()
    assert.equal(resolveAgentPresetAvatar('omni-agent').src, 'https://cdn.example/host.png')
    delete globalThis.__omnimuxPresetAvatars
    assert.equal(
      resolveAgentPresetAvatar('custom-expert', { size: 24 }).src,
      generatePixelAvatarDataUrl('custom-expert', { size: 24 }),
    )

    assert.equal(resolvePresetCoverUrl(''), '')
    assert.equal(resolvePresetCoverUrl('https://cdn.example/cover.png'), 'https://cdn.example/cover.png')
    globalThis.iconSrc = (path) => `/custom-icon/${path}`
    assert.equal(resolvePresetCoverUrl('covers/a.png'), '/custom-icon/covers/a.png')
    delete globalThis.iconSrc
    assert.equal(resolvePresetCoverUrl('covers/a.png'), '/api/plugin/omnimux-market/icon?url=covers%2Fa.png')
  })

  it('disconnects structural observer and removes click listener on supersede and teardown', () => {
    const html = `<!DOCTYPE html><html><body>
      <div data-composer-card>
        <button type="button" class="PnBhwW_seat" aria-haspopup="menu" aria-expanded="false">
          <span class="PnBhwW_seatLabel">全能社媒操盘手</span>
        </button>
      </div>
    </body></html>`
    const first = createInstrumentedDoc(html)
    const second = createInstrumentedDoc(html)

    const observedRecords = []
    const disconnectedObservers = new Set()
    const NativeObserver = first.dom.window.MutationObserver

    globalThis.MutationObserver = class extends NativeObserver {
      observe(target, options) {
        observedRecords.push({ instance: this, target, options })
        return super.observe(target, options)
      }
      disconnect() {
        disconnectedObservers.add(this)
        return super.disconnect()
      }
    }

    installAgentPresetAvatarEnhancer(first.doc)
    assert.equal(first.added.length, 1)
    assert.equal(first.active.length, 1)
    assert.equal(first.active[0].type, 'click')
    assert.equal(first.active[0].capture, true)

    const firstBodyObservers = observedRecords.filter((entry) => entry.target === first.doc.body)
    assert.equal(firstBodyObservers.length, 1, 'exactly one structural observer attaches to the first body')
    assert.ok(observedRecords.length >= 2, 'structural observer and seat observer must both be registered')

    installAgentPresetAvatarEnhancer(second.doc)
    assert.equal(first.active.length, 0, 'superseding install must detach prior document click listener')
    assert.equal(first.removed.length, 1)
    assert.strictEqual(first.removed[0].listener, first.added[0].listener)
    assert.equal(second.active.length, 1, 'new install keeps its own document click listener')

    for (const entry of observedRecords) {
      if (entry.target === first.doc.body || first.rawDoc.body.contains(entry.target)) {
        assert.equal(
          disconnectedObservers.has(entry.instance),
          true,
          'superseding install must disconnect every prior observer including structural body observer',
        )
      }
    }

    uninstallAgentPresetAvatarEnhancer()
    assert.equal(second.active.length, 0, 'teardown must detach active document click listener')
    assert.equal(second.removed.length, 1)
    assert.strictEqual(second.removed[0].listener, second.added[0].listener)
    assert.equal(
      disconnectedObservers.size,
      observedRecords.length,
      'teardown must leave zero live observers across structural and pool watchers',
    )

    const state = agentPresetEnhancerState()
    assert.equal(state.installed, false)
    assert.equal(state.observerDisconnected, state.observerCreated)
    assert.equal(state.seatsObserved, 0)
    assert.equal(state.menuRowsObserved, 0)
  })
})
