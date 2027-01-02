import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { transformSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import ReactDOM from 'react-dom'
import jsxRuntime from 'react/jsx-runtime'
import { createRoot } from 'react-dom/client'
import {
  CREATIVE_BRIEF_REQUESTED_EVENT,
  CREATIVE_BRIEF_RESOLVED_EVENT,
  OMNIMUX_CREATIVE_BRIEF_KIND,
  createCreativeBriefStore,
} from './store.js'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const here = dirname(fileURLToPath(import.meta.url))

function compileJsxModule(filename, overrides = {}) {
  const sourcePath = join(here, filename)
  const source = readFileSync(sourcePath, 'utf8')
  const compiled = transformSync(source, {
    loader: 'jsx',
    format: 'cjs',
    target: 'node22',
    jsx: 'automatic',
    sourcefile: sourcePath,
  })
  const mod = { exports: {} }
  const fakeRequire = (id) => {
    if (id === 'react') return React
    if (id === 'react-dom') return ReactDOM
    if (id === 'react/jsx-runtime') return jsxRuntime
    if (Object.hasOwn(overrides, id)) return overrides[id]
    throw new Error(`unexpected import in ${filename}: ${id}`)
  }
  new Function('module', 'exports', 'require', compiled.code)(mod, mod.exports, fakeRequire)
  return mod.exports
}

function createFakeEventsClient() {
  const map = new Map()
  return {
    subscribe(type, cb) {
      if (!map.has(type)) map.set(type, new Set())
      map.get(type).add(cb)
      return () => map.get(type)?.delete(cb)
    },
    emit(type, payload) {
      for (const cb of map.get(type) || []) cb({ type, payload })
    },
  }
}

function setReactTextareaValue(el, value) {
  const setter = Object.getOwnPropertyDescriptor(globalThis.window.HTMLTextAreaElement.prototype, 'value').set
  setter.call(el, value)
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'))
  assert.ok(propsKey, 'expected React props key on textarea')
  el[propsKey].onChange({ target: el })
}

function triggerReactFileChange(el, files) {
  const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'))
  assert.ok(propsKey, 'expected React props key on file input')
  el[propsKey].onChange({ target: { files, value: 'fake' } })
}

test('CreativeQuestionComposer handles previews, lightbox, product/asset/local attachments, and submit payload', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  const prevCreateUrl = globalThis.URL.createObjectURL
  const prevRevokeUrl = globalThis.URL.revokeObjectURL
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.URL.createObjectURL = () => 'blob:mock-local-thumb'
  const revokedUrls = []
  globalThis.URL.revokeObjectURL = (url) => revokedUrls.push(url)

  const { CreativeQuestionComposer } = compileJsxModule('CreativeQuestionComposer.jsx', {
    'dsh-ui-kit': {
      Button: ({ variant, size, shape, leadingIcon, trailingIcon, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, ...rest }, leadingIcon || null, children, trailingIcon || null),
      IconButton: ({ variant, size, shape, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, 'data-icon-button': 'true', ...rest }, children),
    },
    './store.js': { getGlobalCreativeBriefStore: () => null },
    '../composer-add/ProductPickerModal.jsx': {
      ProductPickerModal: ({ open, onConfirm }) => open
        ? React.createElement('button', {
            type: 'button',
            'data-stub-confirm-product': 'true',
            onClick: () => onConfirm({ id: 'prod-1', name: 'Travel Mug', coverUrl: '/omnimux-products/api/products/prod-1/media/m1' }),
          }, 'confirm-product')
        : null,
    },
    '../composer-add/AssetPickerModal.jsx': {
      AssetPickerModal: ({ open, onConfirm }) => open
        ? React.createElement('button', {
            type: 'button',
            'data-stub-confirm-asset': 'true',
            onClick: () => onConfirm([{ id: 'ast-1', name: 'Warm Kitchen', category: 'scene', thumbnailUrl: '/omnimux-assets/api/assets/ast-1/files/f1' }]),
          }, 'confirm-asset')
        : null,
    },
  })

  const events = createFakeEventsClient()
  const fetchCalls = []
  const store = createCreativeBriefStore({
    eventsClient: events,
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, body: init?.body ? JSON.parse(init.body) : null })
      return {
        ok: true,
        status: 200,
        async json() { return { ok: true, id: 'brief-1', status: 'submitted' } },
      }
    },
  })

  const published = new Map()
  const detachUi = store.attachUiSession({
    registerPendingInteraction(precedence) {
      assert.equal(precedence({}), 8)
      return (interaction) => {
        published.set(interaction.sessionId, interaction)
        return () => {
          if (published.get(interaction.sessionId) === interaction) published.delete(interaction.sessionId)
        }
      }
    },
  })

  const root = createRoot(dom.window.document.getElementById('root'))

  try {
    await act(async () => {
      events.emit(CREATIVE_BRIEF_REQUESTED_EVENT, {
        id: 'brief-1',
        sessionId: 'sess-1',
        question: '选择开场视觉方向',
        subtitle: '可多选并补充出镜参考',
        multiSelect: true,
        allowMaterialPick: true,
        allowCustom: true,
        options: [
          {
            id: 'opt-a',
            label: '晨光极简',
            tag: '推荐',
            description: '自然窗光与浅木台面',
            previewUrl: 'https://cdn.example.com/opt-a.png',
            previewStatus: 'ready',
          },
          {
            id: 'opt-b',
            label: '暗调质感',
            description: '高对比产品轮廓光',
            previewUrl: 'https://cdn.example.com/broken.png',
            previewStatus: 'ready',
          },
        ],
      })
    })

    const interaction = published.get('sess-1')
    assert.ok(interaction)
    assert.equal(interaction.kind, OMNIMUX_CREATIVE_BRIEF_KIND)

    await act(async () => {
      root.render(React.createElement(CreativeQuestionComposer, { pendingInteraction: interaction, store }))
    })

    assert.equal(dom.window.document.body.textContent.includes('\u00b7'), false)

    // Simulate broken preview image error -> shows explicit placeholder
    const brokenImg = dom.window.document.querySelector('[data-cq-option="opt-b"] img')
    assert.ok(brokenImg)
    await act(async () => {
      const propsKey = Object.keys(brokenImg).find((k) => k.startsWith('__reactProps$'))
      brokenImg[propsKey].onError()
    })
    assert.ok(dom.window.document.querySelector('[data-cq-preview-fallback="opt-b"]'))

    // Open enlarge lightbox portal and close with Escape
    await act(async () => {
      dom.window.document.querySelector('[data-cq-zoom="opt-a"]').click()
    })
    assert.ok(dom.window.document.querySelector('.omx-cq-lightbox'))
    await act(async () => {
      dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' }))
    })
    assert.equal(dom.window.document.querySelector('.omx-cq-lightbox'), null)

    // Select both options
    await act(async () => {
      dom.window.document.querySelector('[data-cq-option="opt-a"]').click()
      dom.window.document.querySelector('[data-cq-option="opt-b"]').click()
    })

    // Attach product via ProductPickerModal
    await act(async () => {
      dom.window.document.querySelector('[data-cq-pick="product"]').click()
    })
    await act(async () => {
      dom.window.document.querySelector('[data-stub-confirm-product]').click()
    })
    assert.ok(dom.window.document.querySelector('[data-cq-attachment="product:prod-1"]'))

    // Attach asset via AssetPickerModal
    await act(async () => {
      dom.window.document.querySelector('[data-cq-pick="asset"]').click()
    })
    await act(async () => {
      dom.window.document.querySelector('[data-stub-confirm-asset]').click()
    })
    assert.ok(dom.window.document.querySelector('[data-cq-attachment="asset:ast-1"]'))

    // Attach local file metadata
    const fileInput = dom.window.document.querySelector('[data-cq-file-input="true"]')
    await act(async () => {
      triggerReactFileChange(fileInput, [{ name: 'studio.png', type: 'image/png', size: 1234 }])
    })
    assert.equal(dom.window.document.querySelectorAll('.omx-cq-attachment-pill').length, 3)

    // Custom note
    const textarea = dom.window.document.querySelector('.omx-cq-textarea')
    await act(async () => {
      setReactTextareaValue(textarea, '节奏紧凑，前两秒特写')
    })

    // Submit
    const confirmBtn = dom.window.document.querySelector('button[data-variant="primary"]')
    assert.equal(confirmBtn.disabled, false)
    await act(async () => {
      confirmBtn.click()
    })

    assert.equal(fetchCalls.length, 1)
    assert.equal(fetchCalls[0].url, '/omnimux/creative-briefs/brief-1/resolve')
    assert.deepEqual(fetchCalls[0].body.selected, ['opt-a', 'opt-b'])
    assert.equal(fetchCalls[0].body.custom, '节奏紧凑，前两秒特写')
    assert.equal(fetchCalls[0].body.cancelled, false)
    assert.equal(fetchCalls[0].body.attachments.length, 3)
    const localWire = fetchCalls[0].body.attachments.find((a) => a.kind === 'local-file')
    assert.equal(localWire.name, 'studio.png')
    assert.equal(localWire.previewUrl, undefined)
    assert.equal(published.size, 0)

    await act(async () => {
      events.emit(CREATIVE_BRIEF_RESOLVED_EVENT, { id: 'brief-1', sessionId: 'sess-1' })
    })
  } finally {
    await act(async () => root.unmount())
    detachUi()
    store.dispose()
    assert.ok(revokedUrls.includes('blob:mock-local-thumb'))
    globalThis.URL.createObjectURL = prevCreateUrl
    globalThis.URL.revokeObjectURL = prevRevokeUrl
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})

test('NeedsYouIsland stays hidden onscreen, appears only offscreen, and scrolls/focuses on click', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div><div id="cards"></div></body></html>')
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  const prevIO = globalThis.IntersectionObserver
  const prevMO = globalThis.MutationObserver
  const prevRaf = globalThis.requestAnimationFrame
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.MutationObserver = dom.window.MutationObserver
  globalThis.requestAnimationFrame = (fn) => { fn(); return 1 }

  const ioInstances = []
  class FakeIntersectionObserver {
    constructor(cb) {
      this.cb = cb
      this.targets = new Set()
      ioInstances.push(this)
    }
    observe(el) { this.targets.add(el) }
    unobserve(el) { this.targets.delete(el) }
    disconnect() { this.targets.clear() }
    trigger(el, isIntersecting) {
      this.cb([{ target: el, isIntersecting }])
    }
  }
  globalThis.IntersectionObserver = FakeIntersectionObserver

  const { NeedsYouIsland } = compileJsxModule('NeedsYouIsland.jsx', {
    'dsh-ui-kit/button': {
      Button: ({ variant, size, shape, leadingIcon, trailingIcon, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, ...rest }, leadingIcon || null, children, trailingIcon || null),
    },
  })
  const root = createRoot(dom.window.document.getElementById('root'))

  try {
    await act(async () => {
      root.render(React.createElement(NeedsYouIsland, { t: (k) => (k === 'needsYouIsland.label' ? '等你确认' : k) }))
    })
    assert.equal(dom.window.document.querySelector('[data-needs-you-island]'), null)

    const card = dom.window.document.createElement('section')
    card.setAttribute('data-question-card', 'q-1')
    card.tabIndex = -1
    let scrolled = false
    let focused = false
    card.scrollIntoView = () => { scrolled = true }
    card.focus = () => { focused = true }

    await act(async () => {
      dom.window.document.getElementById('cards').appendChild(card)
      await new Promise((r) => setImmediate(r))
    })

    const io = ioInstances[0]
    assert.ok(io)
    assert.ok(io.targets.has(card))

    // Card onscreen -> island hidden
    await act(async () => {
      io.trigger(card, true)
    })
    assert.equal(dom.window.document.querySelector('[data-needs-you-island]'), null)

    // Card scrolled offscreen -> island shown
    await act(async () => {
      io.trigger(card, false)
    })
    const island = dom.window.document.querySelector('[data-needs-you-island]')
    assert.ok(island)
    assert.equal(island.textContent, '等你确认')
    assert.equal(island.textContent.includes('\u00b7'), false)

    await act(async () => {
      island.click()
    })
    assert.equal(scrolled, true)
    assert.equal(focused, true)

    // Card returns onscreen -> island hidden again
    await act(async () => {
      io.trigger(card, true)
    })
    assert.equal(dom.window.document.querySelector('[data-needs-you-island]'), null)

    // Card goes offscreen, then removed -> island disappears
    await act(async () => {
      io.trigger(card, false)
    })
    assert.ok(dom.window.document.querySelector('[data-needs-you-island]'))
    await act(async () => {
      card.remove()
      await new Promise((r) => setImmediate(r))
    })
    assert.equal(dom.window.document.querySelector('[data-needs-you-island]'), null)
  } finally {
    await act(async () => root.unmount())
    globalThis.requestAnimationFrame = prevRaf
    globalThis.MutationObserver = prevMO
    globalThis.IntersectionObserver = prevIO
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})

test('CreativeQuestionComposer wraps options/materials/custom in scrollable .omx-cq-body with pinned header/footer and narrow-screen layout guards', async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = dom.window
  globalThis.document = dom.window.document

  const { CreativeQuestionComposer } = compileJsxModule('CreativeQuestionComposer.jsx', {
    'dsh-ui-kit': {
      Button: ({ variant, size, shape, leadingIcon, trailingIcon, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, ...rest }, leadingIcon || null, children, trailingIcon || null),
      IconButton: ({ variant, size, shape, children, ...rest }) => React.createElement('button', { type: 'button', 'data-variant': variant, 'data-icon-button': 'true', ...rest }, children),
    },
    './store.js': { getGlobalCreativeBriefStore: () => null },
    '../composer-add/ProductPickerModal.jsx': { ProductPickerModal: () => null },
    '../composer-add/AssetPickerModal.jsx': { AssetPickerModal: () => null },
  })
  const root = createRoot(dom.window.document.getElementById('root'))
  try {
    await act(async () => {
      root.render(React.createElement(CreativeQuestionComposer, {
        pendingInteraction: {
          kind: OMNIMUX_CREATIVE_BRIEF_KIND,
          request: {
            id: 'brief-layout-1',
            question: '选择视觉风格方向',
            multiSelect: false,
            allowMaterialPick: true,
            allowCustom: true,
            options: [
              { id: 'opt-1', label: '风格一', previewUrl: 'https://cdn.example.com/1.png', previewStatus: 'ready' },
              { id: 'opt-2', label: '风格二', previewUrl: 'https://cdn.example.com/2.png', previewStatus: 'ready' },
              { id: 'opt-3', label: '风格三', previewUrl: 'https://cdn.example.com/3.png', previewStatus: 'ready' },
            ],
          },
        },
        store: { resolveBrief: async () => ({ ok: true }) },
      }))
    })

    const card = dom.window.document.querySelector('.omx-cq-card')
    assert.ok(card)
    const head = dom.window.document.querySelector('.omx-cq-head')
    const body = dom.window.document.querySelector('.omx-cq-body')
    const footer = dom.window.document.querySelector('.omx-cq-footer')
    assert.ok(head && body && footer)
    assert.equal(head.parentElement, card)
    assert.equal(body.parentElement, card)
    assert.equal(footer.parentElement, card)
    assert.ok(body.querySelector('.omx-cq-grid'))
    assert.ok(body.querySelector('.omx-cq-materials'))
    assert.ok(body.querySelector('.omx-cq-custom'))

    const styles = readFileSync(join(here, '../styles.js'), 'utf8')
    const blockOf = (selector) => {
      const start = styles.indexOf(`${selector} {`)
      assert.ok(start >= 0, `missing CSS block for ${selector}`)
      const end = styles.indexOf('}', start)
      return styles.slice(start, end + 1)
    }
    const cqCardCss = blockOf('.omx-cq-card')
    assert.match(cqCardCss, /box-sizing:\s*border-box/)
    assert.match(cqCardCss, /min-width:\s*0/)
    assert.match(cqCardCss, /max-width:/)
    assert.match(cqCardCss, /max-height:/)
    assert.match(cqCardCss, /overflow:\s*hidden/)

    const cqBodyCss = blockOf('.omx-cq-body')
    assert.match(cqBodyCss, /overflow-y:\s*auto/)
    assert.match(cqBodyCss, /min-height:\s*0/)
    assert.match(cqBodyCss, /padding:\s*2px/)

    const cqHeadCss = blockOf('.omx-cq-head')
    assert.match(cqHeadCss, /flex:\s*none/)

    const cqFooterCss = blockOf('.omx-cq-footer')
    assert.match(cqFooterCss, /flex:\s*none/)

    const baseApprovalCardCss = blockOf('.omx-approval-card')
    assert.doesNotMatch(baseApprovalCardCss, /\bmargin:/)
    assert.doesNotMatch(baseApprovalCardCss, /\bmax-height:/)

    const scopedApprovalCardCss = blockOf('.omx-approval-card[data-omnimux-composer-card="approval"]')
    assert.match(scopedApprovalCardCss, /box-sizing:\s*border-box/)
    assert.match(scopedApprovalCardCss, /min-width:\s*0/)
    assert.match(scopedApprovalCardCss, /max-height:/)
  } finally {
    await act(async () => root.unmount())
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})
