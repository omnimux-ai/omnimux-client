import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import { JSDOM } from 'jsdom'
import { INLINE_DENSITY } from '@omnimux/client-shared/composer-geometry'
import {
  COMPOSER_COMPACT_DENSITY,
  COMPOSER_COMPACT_FULL_MIN_PX,
  COMPOSER_COMPACT_SHORT_MIN_PX,
  COMPOSER_COMPACT_CONVERSATION_MIN_PX,
  COMPOSER_WORKSPACE_MAX_WIDTH_PX,
  MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX,
  resolveModelButtonCompact,
  syncModelButtonCompact,
  applyComposerDensity,
  cancelScheduledPlaceMentionMenu,
  captureComposerSelection,
  composerDensityForWidth,
  ensureComposerCompactChrome,
  placeMentionMenu,
  resetComposerCompactForTests,
  sanitizeThumbnailUrl,
  schedulePlaceMentionMenu,
  syncHeroWorkspaceRowToCard,
  syncInlineComposerWidths,
} from './composer-compact.js'
import {
  COMPOSER_COMPACT_DENSITY as LAYOUT_DENSITY,
  COMPOSER_COMPACT_FULL_MIN_PX as LAYOUT_FULL_MIN_PX,
  COMPOSER_COMPACT_SHORT_MIN_PX as LAYOUT_SHORT_MIN_PX,
  COMPOSER_COMPACT_CONVERSATION_MIN_PX as LAYOUT_CONVERSATION_MIN_PX,
  COMPOSER_WORKSPACE_MAX_WIDTH_PX as LAYOUT_WORKSPACE_MAX_WIDTH_PX,
  MODEL_COMPACT_ATTR as LAYOUT_MODEL_COMPACT_ATTR,
  MODEL_TRIGGER_LABEL_VAR as LAYOUT_MODEL_TRIGGER_LABEL_VAR,
  MODEL_COMPACT_ENTER_FREE_PX as LAYOUT_MODEL_ENTER_FREE_PX,
  MODEL_COMPACT_EXIT_FREE_PX as LAYOUT_MODEL_EXIT_FREE_PX,
  resolveModelButtonCompact as layoutResolveModelButtonCompact,
  syncModelButtonCompact as layoutSyncModelButtonCompact,
  applyComposerDensity as layoutApplyComposerDensity,
  composerDensityForWidth as layoutComposerDensityForWidth,
  findComposerTarget,
  measureWidth,
  resetInlineComposerWidths,
  syncHeroWorkspaceRowToCard as layoutSyncHeroWorkspaceRowToCard,
  syncInlineComposerWidths as layoutSyncInlineComposerWidths,
} from './composer-density-layout.js'
import {
  cancelScheduledPlaceMentionMenu as mentionCancelScheduledPlaceMentionMenu,
  captureComposerSelection as mentionCaptureComposerSelection,
  placeMentionMenu as mentionPlaceMentionMenu,
  sanitizeThumbnailUrl as mentionSanitizeThumbnailUrl,
  schedulePlaceMentionMenu as mentionSchedulePlaceMentionMenu,
} from './composer-mention-menu.js'

const previousWindow = globalThis.window
const previousDocument = globalThis.document
const previousRaf = globalThis.requestAnimationFrame
const previousCancelRaf = globalThis.cancelAnimationFrame

afterEach(() => {
  resetInlineComposerWidths()
  resetComposerCompactForTests()
  cancelScheduledPlaceMentionMenu()
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
  if (previousDocument === undefined) delete globalThis.document
  else globalThis.document = previousDocument
  if (previousRaf === undefined) delete globalThis.requestAnimationFrame
  else globalThis.requestAnimationFrame = previousRaf
  if (previousCancelRaf === undefined) delete globalThis.cancelAnimationFrame
  else globalThis.cancelAnimationFrame = previousCancelRaf
})

describe('composer-compact extracted modules', () => {
  it('allows the plugin panel to fit the space beside the rail and restores the chat minimum on return', () => {
    const { window } = new JSDOM('<div class="centerCol"><main></main></div>')
    try {
      const { document } = window
      ensureComposerCompactChrome(document)
      const column = document.querySelector('.centerCol')
      const content = column.querySelector('main')
      const minimum = () => window.getComputedStyle(column).minWidth
      assert.equal(minimum(), '360px')
      content.innerHTML = '<section data-plugin-panel><div data-plugin-item-detail="ui-cua"></div></section>'
      assert.equal(minimum(), '0px')
      content.replaceChildren()
      assert.equal(minimum(), '360px')
    } finally {
      window.close()
    }
  })

  it('preserves identity parity across barrel re-exports and extracted submodules', () => {
    assert.strictEqual(COMPOSER_COMPACT_DENSITY, LAYOUT_DENSITY)
    assert.equal(COMPOSER_COMPACT_FULL_MIN_PX, LAYOUT_FULL_MIN_PX)
    assert.equal(COMPOSER_COMPACT_SHORT_MIN_PX, LAYOUT_SHORT_MIN_PX)
    assert.equal(COMPOSER_COMPACT_CONVERSATION_MIN_PX, LAYOUT_CONVERSATION_MIN_PX)
    assert.equal(COMPOSER_WORKSPACE_MAX_WIDTH_PX, LAYOUT_WORKSPACE_MAX_WIDTH_PX)
    assert.strictEqual(composerDensityForWidth, layoutComposerDensityForWidth)
    assert.strictEqual(syncHeroWorkspaceRowToCard, layoutSyncHeroWorkspaceRowToCard)
    assert.strictEqual(syncInlineComposerWidths, layoutSyncInlineComposerWidths)
    assert.strictEqual(applyComposerDensity, layoutApplyComposerDensity)
    assert.equal(MODEL_COMPACT_ATTR, LAYOUT_MODEL_COMPACT_ATTR)
    assert.equal(MODEL_TRIGGER_LABEL_VAR, LAYOUT_MODEL_TRIGGER_LABEL_VAR)
    assert.equal(MODEL_COMPACT_ENTER_FREE_PX, LAYOUT_MODEL_ENTER_FREE_PX)
    assert.equal(MODEL_COMPACT_EXIT_FREE_PX, LAYOUT_MODEL_EXIT_FREE_PX)
    assert.strictEqual(resolveModelButtonCompact, layoutResolveModelButtonCompact)
    assert.strictEqual(syncModelButtonCompact, layoutSyncModelButtonCompact)

    assert.strictEqual(schedulePlaceMentionMenu, mentionSchedulePlaceMentionMenu)
    assert.strictEqual(cancelScheduledPlaceMentionMenu, mentionCancelScheduledPlaceMentionMenu)
    assert.strictEqual(sanitizeThumbnailUrl, mentionSanitizeThumbnailUrl)
    assert.strictEqual(captureComposerSelection, mentionCaptureComposerSelection)
    assert.strictEqual(placeMentionMenu, mentionPlaceMentionMenu)
  })

  it('computes composerDensityForWidth thresholds and resolves target probe priority', () => {
    assert.equal(composerDensityForWidth(560), 'full')
    assert.equal(composerDensityForWidth(559), 'short')
    assert.equal(composerDensityForWidth(460), 'short')
    assert.equal(composerDensityForWidth(459), 'icon')
    assert.equal(composerDensityForWidth(0), 'icon')
    assert.equal(composerDensityForWidth(Number.NaN), 'icon')

    const emptyDom = new JSDOM('<!DOCTYPE html><html><body><div></div></body></html>')
    assert.equal(findComposerTarget(emptyDom.window.document), null)

    const colDom = new JSDOM('<!DOCTYPE html><html><body><div data-conversation-scroll></div></body></html>')
    const colEl = colDom.window.document.querySelector('[data-conversation-scroll]')
    assert.equal(findComposerTarget(colDom.window.document), colEl)

    const seatDom = new JSDOM(
      '<!DOCTYPE html><html><body><div data-conversation-scroll><div data-composer-seat></div></div></body></html>',
    )
    const seatEl = seatDom.window.document.querySelector('[data-composer-seat]')
    assert.equal(findComposerTarget(seatDom.window.document), seatEl)

    const cardDom = new JSDOM(
      '<!DOCTYPE html><html><body><div data-conversation-scroll><div data-composer-seat><div data-composer-card></div></div></div></body></html>',
    )
    const cardEl = cardDom.window.document.querySelector('[data-composer-card]')
    assert.equal(findComposerTarget(cardDom.window.document), cardEl)
    assert.equal(measureWidth({ getBoundingClientRect: () => ({ width: 512 }) }), 512)
    assert.equal(measureWidth(null), null)
  })

  it('restores inline composer geometry overrides and clears density attribute via resetInlineComposerWidths', () => {
    const dom = new JSDOM(`<!DOCTYPE html><html><body>
      <div class="centerCol">
        <div data-composer-seat>
          <div data-composer-card style="width: 360px; max-width: 500px !important;">
            <div class="c_row" style="display: flex;">
              <div class="c_tools" style="display: flex;">
                <div data-omx-quick-shortcut-controls style="display: flex;"><button type="button" id="shortcut-btn">Shortcut</button></div>
              </div>
              <div class="c_trailing" style="display: flex;"><button type="button" id="model-btn">Model</button></div>
            </div>
          </div>
        </div>
      </div>
    </body></html>`)
    const doc = dom.window.document
    globalThis.window = dom.window
    globalThis.document = doc

    const center = doc.querySelector('.centerCol')
    const seat = doc.querySelector('[data-composer-seat]')
    const card = doc.querySelector('[data-composer-card]')
    const shortcutBtn = doc.getElementById('shortcut-btn')
    const modelBtn = doc.getElementById('model-btn')

    center.getBoundingClientRect = () => ({ left: 0, right: 900, width: 900, top: 0, height: 400 })
    seat.getBoundingClientRect = () => ({ left: 0, right: 900, width: 900, top: 0, height: 200 })
    card.getBoundingClientRect = () => ({ left: 270, right: 630, width: 360, top: 0, height: 120 })
    shortcutBtn.getBoundingClientRect = () => ({ left: 280, right: 620, width: 340, top: 0, height: 32 })
    modelBtn.getBoundingClientRect = () => ({ left: 620, right: 760, width: 140, top: 0, height: 32 })

    syncInlineComposerWidths(doc)
    assert.equal(card.hasAttribute(INLINE_DENSITY), true)
    assert.ok(Number.parseFloat(card.style.getPropertyValue('width')) > 360)

    resetInlineComposerWidths()
    assert.equal(card.hasAttribute(INLINE_DENSITY), false)
    assert.equal(card.style.getPropertyValue('width'), '360px')
    assert.equal(card.style.getPropertyValue('max-width'), '500px')
    assert.equal(card.style.getPropertyPriority('max-width'), 'important')
  })

  it('enforces sanitizeThumbnailUrl length, character, and scheme boundaries', () => {
    const validOverpath = `https://example.com/${'a'.repeat(2028)}`
    assert.equal(sanitizeThumbnailUrl(validOverpath), validOverpath)
    assert.equal(sanitizeThumbnailUrl(`${validOverpath}x`), '')
    assert.equal(sanitizeThumbnailUrl('https://example.com/thumb.png'), 'https://example.com/thumb.png')
    assert.equal(sanitizeThumbnailUrl('http://localhost:8080/thumb.jpg'), 'http://localhost:8080/thumb.jpg')
    assert.equal(sanitizeThumbnailUrl('blob:http://localhost/abc-123'), 'blob:http://localhost/abc-123')
    assert.equal(sanitizeThumbnailUrl('/assets/preview.webp'), '/assets/preview.webp')
    assert.equal(sanitizeThumbnailUrl('./thumbs/item.png'), './thumbs/item.png')

    assert.equal(sanitizeThumbnailUrl('//evil.example/a.png'), '')
    assert.equal(sanitizeThumbnailUrl('javascript:alert(1)'), '')
    assert.equal(sanitizeThumbnailUrl('data:image/png;base64,AAAA'), '')
    assert.equal(sanitizeThumbnailUrl('file:///etc/passwd'), '')
    assert.equal(sanitizeThumbnailUrl('https://example.com/a\x00.png'), '')
    assert.equal(sanitizeThumbnailUrl('https://example.com/a"b.png'), '')
    assert.equal(sanitizeThumbnailUrl('https://example.com/a(b).png'), '')
    assert.equal(sanitizeThumbnailUrl('https://example.com/a\\b.png'), '')
  })

  it('captures selection inside composer editor only and cancels coalesced menu placement frames', () => {
    const dom = new JSDOM(`<!DOCTYPE html><html><body>
      <div id="outside">Outside text</div>
      <div data-composer-card>
        <div contenteditable="true" id="editor">Hello composer</div>
      </div>
    </body></html>`)
    const doc = dom.window.document
    globalThis.window = dom.window
    globalThis.document = doc

    const editorNode = doc.getElementById('editor').firstChild
    const outsideNode = doc.getElementById('outside').firstChild
    const sel = dom.window.getSelection()

    const outsideRange = doc.createRange()
    outsideRange.setStart(outsideNode, 0)
    outsideRange.setEnd(outsideNode, 4)
    sel.removeAllRanges()
    sel.addRange(outsideRange)
    assert.equal(captureComposerSelection(doc), null)

    const insideRange = doc.createRange()
    insideRange.setStart(editorNode, 0)
    insideRange.setEnd(editorNode, 5)
    sel.removeAllRanges()
    sel.addRange(insideRange)
    const cloned = captureComposerSelection(doc)
    assert.ok(cloned)
    assert.equal(cloned.toString(), 'Hello')
    assert.notStrictEqual(cloned, sel.getRangeAt(0))

    let nextHandle = 40
    const cancelled = []
    const queued = []
    dom.window.requestAnimationFrame = (cb) => {
      nextHandle += 1
      queued.push({ id: nextHandle, cb })
      return nextHandle
    }
    dom.window.cancelAnimationFrame = (id) => {
      cancelled.push(id)
    }

    schedulePlaceMentionMenu(doc)
    schedulePlaceMentionMenu(doc)
    assert.equal(queued.length, 1, 'second schedule call must coalesce within pending frame')
    cancelScheduledPlaceMentionMenu()
    assert.deepEqual(cancelled, [41])
  })

  it('disambiguates duplicate-title materials by extension, refuses ambiguous titles, and unmarks non-material menus', () => {
    const dom = new JSDOM(`<!DOCTYPE html><html><body>
      <div data-composer-card></div>
      <div data-trigger-menu data-source="material">
        <div role="option" id="dsh-slash-option-material-0">
          <span class="m_itemName">Hero</span>
          <span>png</span>
        </div>
        <div role="option" id="dsh-slash-option-material-1">
          <span class="m_itemName">DuplicateSameExt</span>
        </div>
      </div>
      <div data-trigger-menu id="plain-slash-menu" data-omnimux-mention-menu="true">
        <div role="option"><span class="m_itemName">/help</span></div>
      </div>
    </body></html>`)
    const doc = dom.window.document
    globalThis.document = doc
    globalThis.window = {
      __omnimuxAttachments: {
        getActiveSessionId() { return 's1' },
        getSnapshot() {
          return [
            { id: 'h-img', title: 'Hero', extension: '.png', previewUrl: 'https://cdn.example/hero-img.png' },
            { id: 'h-vid', title: 'Hero', extension: '.mp4', previewUrl: 'https://cdn.example/hero-vid.mp4' },
            { id: 'dup-1', title: 'DuplicateSameExt', extension: '.png', previewUrl: 'https://cdn.example/dup1.png' },
            { id: 'dup-2', title: 'DuplicateSameExt', extension: '.png', previewUrl: 'https://cdn.example/dup2.png' },
          ]
        },
        subscribeRoster() { return () => {} },
      },
    }

    placeMentionMenu(doc)

    const heroRow = doc.getElementById('dsh-slash-option-material-0')
    assert.equal(heroRow.getAttribute('data-omnimux-thumb'), 'true')
    assert.equal(heroRow.style.getPropertyValue('--omnimux-thumb'), 'url("https://cdn.example/hero-img.png")')

    const ambiguousRow = doc.getElementById('dsh-slash-option-material-1')
    assert.equal(ambiguousRow.hasAttribute('data-omnimux-thumb'), false)
    assert.equal(ambiguousRow.style.getPropertyValue('--omnimux-thumb'), '')

    const plainMenu = doc.getElementById('plain-slash-menu')
    assert.equal(plainMenu.hasAttribute('data-omnimux-mention-menu'), false)
  })
})
