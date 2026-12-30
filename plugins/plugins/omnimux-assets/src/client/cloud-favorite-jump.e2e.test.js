/**
 * End-to-end JSDOM behavioral verification for:
 * Cloud card favorite-to-local -> top floating toast with「查看」->
 * jump to local category, scroll into view, and temporary highlight ring.
 *
 * Bundles the real AssetsStage.jsx tree via esbuild while keeping React/ReactDOM
 * external and stubbing dsh-ui-kit primitives with lightweight DOM-faithful mirrors.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', '..', 'package.json'))
const { JSDOM } = pluginRequire('jsdom')

let sharedDom = null

/** Install persistent JSDOM globals without tearing down window between React scheduler flushes. */
function installDomGlobals() {
  if (!sharedDom) {
    sharedDom = new JSDOM('<!doctype html><html><head></head><body><div id="root"></div></body></html>', {
      url: 'http://127.0.0.1/',
      pretendToBeVisual: true,
    })
  }
  const { window } = sharedDom
  globalThis.window = window
  globalThis.document = window.document
  Object.defineProperty(globalThis, 'navigator', {
    value: window.navigator,
    configurable: true,
    writable: true,
  })
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Node = window.Node
  globalThis.Event = window.Event
  globalThis.MouseEvent = window.MouseEvent
  globalThis.FocusEvent = window.FocusEvent
  globalThis.KeyboardEvent = window.KeyboardEvent
  globalThis.CustomEvent = window.CustomEvent
  globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
  globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  globalThis.IntersectionObserver = class {
    constructor(cb) {
      this._cb = cb
    }
    observe(target) {
      Promise.resolve().then(() => {
        this._cb?.([{ isIntersecting: true, target }], this)
      })
    }
    unobserve() {}
    disconnect() {}
  }
  globalThis.matchMedia = () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return window
}

/** Build thin JSDOM stubs for external UI kit packages so real DOM events & data-* attributes work. */
function makeUiKitStub(React, ReactDOM) {
  const { forwardRef } = React
  const Button = forwardRef(({ variant, size, leadingIcon, trailingIcon, loading, children, className, disabled, onClick, type = 'button', ...rest }, ref) =>
    React.createElement(
      'button',
      {
        ref,
        type,
        className,
        disabled: Boolean(disabled || loading),
        'aria-busy': loading ? 'true' : undefined,
        onClick,
        ...rest,
      },
      leadingIcon,
      children,
      trailingIcon,
    ))
  const IconButton = forwardRef(({ variant, size, loading, children, className, disabled, onClick, type = 'button', ...rest }, ref) =>
    React.createElement(
      'button',
      {
        ref,
        type,
        className,
        disabled: Boolean(disabled || loading),
        'aria-busy': loading ? 'true' : undefined,
        onClick,
        ...rest,
      },
      children,
    ))
  const MediaCard = forwardRef(({ coverNode, title, subtitle, selected, className, onClick, ...rest }, ref) =>
    React.createElement(
      'div',
      {
        ref,
        className,
        'data-selected': selected ? 'true' : undefined,
        onClick,
        ...rest,
      },
      coverNode,
      title,
      subtitle,
    ))
  const Tabs = ({ items = [], activeId, onChange }) =>
    React.createElement(
      'div',
      { role: 'tablist' },
      items.map((item) =>
        React.createElement(
          'button',
          {
            key: item.id,
            type: 'button',
            role: 'tab',
            'data-tab-id': item.id,
            'aria-selected': activeId === item.id ? 'true' : 'false',
            onClick: () => onChange?.(item.id),
          },
          item.label,
        )),
    )
  const SearchField = ({ value, placeholder, onValueChange, onClear }) =>
    React.createElement(
      'div',
      { className: 'stub-search-field' },
      React.createElement('input', {
        type: 'search',
        'aria-label': placeholder || 'search',
        placeholder,
        value: value ?? '',
        onChange: (e) => onValueChange?.(e.target.value),
      }),
      value ? React.createElement('button', { type: 'button', onClick: onClear }, 'clear') : null,
    )
  const FilterBar = ({ className, filters, tools }) =>
    React.createElement('div', { className }, filters, tools)
  const PageHeader = ({ title, subtitle }) =>
    React.createElement('header', null, React.createElement('h1', null, title), subtitle ? React.createElement('p', null, subtitle) : null)
  const EmptyState = ({ title, description, action }) =>
    React.createElement('div', { 'data-kit': 'EmptyState' }, title, description, action)
  const Badge = ({ children, className }) => React.createElement('span', { className }, children)
  const Divider = () => React.createElement('hr', null)
  const ConfirmModal = ({ open, title, message, confirmLabel, cancelLabel, onConfirm, onClose }) =>
    open
      ? React.createElement(
          'div',
          { role: 'dialog', 'data-kit': 'ConfirmModal' },
          React.createElement('p', null, title),
          React.createElement('p', null, message),
          React.createElement('button', { type: 'button', onClick: onConfirm }, confirmLabel),
          React.createElement('button', { type: 'button', onClick: onClose }, cancelLabel),
        )
      : null
  const ModalDialog = ({ open, title, children, footer, onClose }) =>
    open
      ? React.createElement(
          'div',
          { role: 'dialog', 'data-kit': 'ModalDialog' },
          title,
          children,
          footer,
          React.createElement('button', { type: 'button', onClick: onClose }, 'close'),
        )
      : null
  const InputField = ({ value, onValueChange, onChange, ...rest }) =>
    React.createElement('input', {
      value: value ?? '',
      onChange: (e) => {
        onValueChange?.(e.target.value)
        onChange?.(e)
      },
      ...rest,
    })
  const DropdownSelect = ({ value, options = [], onChange }) =>
    React.createElement(
      'select',
      { value: value ?? '', onChange: (e) => onChange?.(e.target.value) },
      options.map((opt) => React.createElement('option', { key: opt.value, value: opt.value }, opt.label)),
    )
  const Table = ({ children, stickyHeader, dense, ...rest }) => React.createElement('table', rest, children)
  const TableHeader = ({ children, ...rest }) => React.createElement('thead', rest, children)
  const TableBody = ({ children, ...rest }) => React.createElement('tbody', rest, children)
  const TableRow = forwardRef(({ children, selected, ...rest }, ref) =>
    React.createElement('tr', { ref, 'data-selected': selected ? 'true' : undefined, ...rest }, children))
  const TableHead = ({ children, sortable, sortDirection, align, onSort, ...rest }) =>
    React.createElement('th', { ...rest, onClick: sortable ? onSort : undefined }, children)
  const TableCell = ({ children, align, ...rest }) => React.createElement('td', rest, children)
  const Icon = (name) => ({ size = 16 }) => React.createElement('svg', { width: size, height: size, 'data-icon': name })
  const createPortalSafe = (node, target) => ReactDOM.createPortal(node, target || globalThis.document.body)

  return {
    Button,
    IconButton,
    MediaCard,
    Tabs,
    SearchField,
    FilterBar,
    PageHeader,
    EmptyState,
    Badge,
    Divider,
    ConfirmModal,
    ModalDialog,
    InputField,
    DropdownSelect,
    Table,
    TableHeader,
    TableBody,
    TableRow,
    TableHead,
    TableCell,
    createPortalSafe,
    createWorkbenchSidebarEntry: () => () => {},
    IconEllipsisOutline16: Icon('ellipsis'),
    IconTrashOutline16: Icon('trash'),
  }
}

/** Bundle real AssetsStage.jsx with esbuild keeping React external and stubbing non-test external packages. */
async function loadBundle() {
  const result = await build({
    stdin: {
      contents: `
        export { AssetsStage } from './AssetsStage.jsx'
        export { zh } from './locales.js'
        export { CLOUD_NOTICE_MS } from './use-cloud-save.js'
      `,
      resolveDir: here,
      loader: 'jsx',
      sourcefile: 'cloud-favorite-jump-entry.jsx',
    },
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: [
      'react',
      'react-dom',
      'react-dom/client',
      'react/jsx-runtime',
      'dsh-ui-kit',
      'dsh-ui-kit/native-file-picker',
      '@deepseek-ai/dsh-client-ui-primitives',
      'omnimux-products/ui',
    ],
    plugins: [],
  })

  const React = pluginRequire('react')
  const ReactDOM = pluginRequire('react-dom')
  const kitStub = makeUiKitStub(React, ReactDOM)
  const primitivesStub = {
    Menu: ({ open, items = [], anchor, onSelect }) =>
      React.createElement(
        'div',
        { className: 'stub-menu' },
        anchor,
        open
          ? React.createElement(
              'div',
              { role: 'menu' },
              items
                .filter((item) => item && !item.type)
                .map((item) =>
                  React.createElement(
                    'button',
                    {
                      key: item.id,
                      type: 'button',
                      role: 'menuitem',
                      'data-menu-id': item.id,
                      onClick: (e) => {
                        e.stopPropagation()
                        onSelect?.(item.id)
                      },
                    },
                    item.label,
                  )),
            )
          : null,
      ),
  }
  const productsStub = {
    ProductFormPage: () => null,
    ProductGrid: () => null,
    CreateProductMenu: () => null,
    ChatIcon: () => null,
    createProduct: async () => ({ ok: false }),
    deleteProduct: async () => ({ ok: false }),
    deliverProductReference: async () => {},
    getProductForEdit: async () => ({ ok: false }),
    getState: async () => ({ ok: true, body: { products: [] } }),
    injectProductsStyles: () => {},
    pickPath: async () => ({ ok: false }),
    updateProduct: async () => ({ ok: false }),
    zh: {},
    en: {},
    NS: 'omnimux-products',
  }

  const customRequire = (id) => {
    if (id === 'react' || id === 'react-dom' || id === 'react-dom/client' || id === 'react/jsx-runtime') {
      return pluginRequire(id)
    }
    if (id === 'dsh-ui-kit') return kitStub
    if (id === 'dsh-ui-kit/native-file-picker') return { requestFilePicker: async () => null }
    if (id === '@deepseek-ai/dsh-client-ui-primitives') return primitivesStub
    if (id === 'omnimux-products/ui') return productsStub
    return pluginRequire(id)
  }

  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(customRequire, mod, mod.exports)
  return { ...mod.exports, React, createRoot: pluginRequire('react-dom/client').createRoot }
}

/** Flush React promises, timers, and animation frames deterministically inside React.act. */
async function flushStage(act, ticks = 4) {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise((r) => setTimeout(r, 8))
    })
  }
}

test('E2E: cloud favorite -> top toast pause/dismiss -> jump to local category & highlight -> delete resets', async (t) => {
  const window = installDomGlobals()
  const { AssetsStage, zh, CLOUD_NOTICE_MS, React, createRoot } = await loadBundle()
  const { act } = React
  const translate = (key) => zh[key] ?? key

  // Capture timer callbacks matching toast auto-dismiss (4500ms) and highlight duration (2400ms)
  // without stalling React scheduler timers.
  const origSetTimeout = window.setTimeout.bind(window)
  const origClearTimeout = window.clearTimeout.bind(window)
  const origGlobalSetTimeout = globalThis.setTimeout
  const origGlobalClearTimeout = globalThis.clearTimeout
  const toastTimers = new Map()
  const highlightTimers = new Map()
  let nextCapturedId = 900000

  const wrapSetTimeout = (fn, ms, ...args) => {
    if (ms === CLOUD_NOTICE_MS || ms === 2400) {
      const id = ++nextCapturedId
      const target = ms === CLOUD_NOTICE_MS ? toastTimers : highlightTimers
      target.set(id, () => fn(...args))
      return id
    }
    return origGlobalSetTimeout(fn, ms, ...args)
  }
  const wrapClearTimeout = (id) => {
    if (toastTimers.delete(id) || highlightTimers.delete(id)) return
    origGlobalClearTimeout(id)
  }
  globalThis.setTimeout = wrapSetTimeout
  globalThis.clearTimeout = wrapClearTimeout
  window.setTimeout = wrapSetTimeout
  window.clearTimeout = wrapClearTimeout

  // Spy on Element.scrollIntoView
  const origScrollIntoView = window.HTMLElement.prototype.scrollIntoView
  const scrollCalls = []
  window.HTMLElement.prototype.scrollIntoView = function (opts) {
    scrollCalls.push({ assetId: this.getAttribute('data-asset-id'), tag: this.tagName, opts })
  }

  // Stateful local + cloud catalog backend behind globalThis.fetch
  const localAssets = [
    {
      id: 'lib-hydrated-1',
      name: 'Hydrated Char',
      type: 'character',
      source: 'cloud:character-hydrated-1',
      created_at: new Date().toISOString(),
      files: [{ id: 'fh1', original_name: 'hyd.png' }],
      tags: [],
      description: '',
    },
    {
      id: 'lib-legacy-knight',
      name: 'Legacy Knight',
      type: 'character',
      source: 'cloud:character-modal-legacy',
      files: [{ id: 'legacy-knight-file', original_name: 'legacy-knight.png' }],
    },
  ]
  let lrev = 1
  let saveErrorMode = false
  let pendingSaveGate = null
  const saveRequests = []
  let lastSave

  const cloudRows = {
    character: [
      {
        id: 'character-hydrated-1',
        category: 'character',
        sub_category: 'female',
        name: 'Hydrated Char',
        description: 'Already local',
        media_type: 'image',
        cover_url: 'https://cdn.example.com/hyd.png',
        media_url: 'https://cdn.example.com/hyd.png',
        tags: [],
        meta: {},
      },
      {
        id: 'character-star-1',
        category: 'character',
        sub_category: 'female',
        name: 'Neon Hero',
        description: 'Main character',
        media_type: 'image',
        cover_url: 'https://cdn.example.com/hero.png',
        media_url: 'https://cdn.example.com/hero.png',
        tags: [],
        meta: {},
      },
      {
        id: 'character-modal-1',
        revision: 'r1',
        aliases: ['character-modal-legacy'],
        default_variant: 'front',
        variants: [{ key: 'front', angle: 'front' }, { key: 'back', angle: 'back' }],
        usages: ['preview', 'save', 'share'],
        category: 'character',
        sub_category: 'male',
        name: 'Modal Knight \u00b7 character-demo',
        description: 'For preview modal test',
        media_type: 'image',
        cover_url: 'https://cdn.example.com/knight.png',
        media_url: 'https://cdn.example.com/knight.png',
        tags: [],
        meta: {},
      },
    ],
    material: [
      {
        id: 'material-star-1',
        category: 'material',
        sub_category: 'texture',
        name: 'Gold Foil',
        description: 'Custom category target',
        media_type: 'image',
        cover_url: 'https://cdn.example.com/foil.png',
        media_url: 'https://cdn.example.com/foil.png',
        tags: [],
        meta: {},
      },
    ],
    audio: [
      {
        id: 'audio-official-1',
        category: 'audio',
        sub_category: 'bgm',
        name: 'Official Voice',
        description: 'Listen only',
        media_type: 'audio',
        cover_url: '',
        media_url: '',
        tags: [],
        meta: {
          preview: {
            purpose: 'official-voice-preview',
            state: 'verified-file',
            primary_url: 'https://cdn.example.com/voice.mp3',
          },
        },
      },
    ],
  }

  const manifestBody = {
    version: 'mock-r1',
    pageSize: 24,
    totalAssets: 5,
    categories: [
      { id: 'character', zh: '角色', en: 'Character', total: 3, pages: 1, sub_categories: [{ id: 'female', pages: 1 }, { id: 'male', pages: 1 }] },
      { id: 'scene', zh: '场景', en: 'Scenes', total: 0, pages: 0, sub_categories: [] },
      { id: 'prop', zh: '道具', en: 'Props', total: 0, pages: 0, sub_categories: [] },
      { id: 'material', zh: '素材', en: 'Material', total: 1, pages: 1, sub_categories: [{ id: 'texture', pages: 1 }] },
      { id: 'style', zh: '风格', en: 'Styles', total: 0, pages: 0, sub_categories: [] },
      { id: 'audio', zh: '声音', en: 'Audio', total: 1, pages: 1, sub_categories: [{ id: 'bgm', pages: 1 }] },
      { id: 'costume', zh: '服饰', en: 'Outfits', total: 0, pages: 0, sub_categories: [] },
      { id: 'pose', zh: '姿势', en: 'Poses', total: 0, pages: 0, sub_categories: [] },
      { id: 'accessory', zh: '配饰', en: 'Accessories', total: 0, pages: 0, sub_categories: [] },
      { id: 'furniture', zh: '家具', en: 'Furniture', total: 0, pages: 0, sub_categories: [] },
      { id: 'animal', zh: '动物', en: 'Animals', total: 0, pages: 0, sub_categories: [] },
      { id: 'lighting', zh: '灯光', en: 'Lighting', total: 0, pages: 0, sub_categories: [] },
    ],
  }

  const okJson = (body, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  })

  const customCategories = []
  const builtInLocalCategories = () => [
    { id: 'character', zh: '角色', en: 'Characters', kind: 'cloud' },
    { id: 'scene', zh: '场景', en: 'Scenes', kind: 'cloud' },
    { id: 'prop', zh: '道具', en: 'Props', kind: 'cloud' },
    { id: 'material', zh: '特效素材', en: 'Elements', kind: 'cloud' },
    { id: 'style', zh: '风格', en: 'Styles', kind: 'cloud' },
    { id: 'audio', zh: '声音', en: 'Audio', kind: 'cloud' },
    { id: 'costume', zh: '服饰', en: 'Outfits', kind: 'cloud' },
    { id: 'pose', zh: '姿势', en: 'Poses', kind: 'cloud' },
    { id: 'accessory', zh: '配饰', en: 'Accessories', kind: 'cloud' },
    { id: 'furniture', zh: '家具', en: 'Furniture', kind: 'cloud' },
    { id: 'animal', zh: '动物', en: 'Animals', kind: 'cloud' },
    { id: 'lighting', zh: '灯光', en: 'Lighting', kind: 'cloud' },
    { id: 'knowledge', zh: '提示词', en: 'Prompts', kind: 'builtin' },
    ...customCategories.map((c) => ({ ...c, zh: c.name, en: c.name, kind: 'custom' })),
  ]

  const origFetch = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const rawUrl = String(url)
    const parsed = new URL(rawUrl, 'http://127.0.0.1')
    const pathname = parsed.pathname

    if (pathname === '/omnimux/assets/state') {
      return okJson({
        assets: localAssets.map((a) => ({ ...a })),
        categories: builtInLocalCategories(),
        custom_categories: customCategories.map((c) => ({ ...c })),
        mappings: [],
        revisions: { lrev, arev: 0, mrev: 0 },
      })
    }
    if (pathname === '/omnimux/assets/categories' && init.method === 'POST') {
      const payload = JSON.parse(init.body)
      if (payload.action === 'create') {
        const cat = { id: `cat_${String(customCategories.length + 1).padStart(4, '0')}abcd`, name: String(payload.name || '').trim(), created_at: new Date().toISOString() }
        customCategories.push(cat)
        lrev += 1
        return okJson({ category: cat, categories: builtInLocalCategories(), custom_categories: customCategories.map((c) => ({ ...c })), lrev })
      }
      if (payload.action === 'rename') {
        const cat = customCategories.find((c) => c.id === payload.id)
        if (!cat) return okJson({ error: 'category-not-found' }, 404)
        cat.name = String(payload.name || '').trim()
        lrev += 1
        return okJson({ category: { ...cat }, categories: builtInLocalCategories(), custom_categories: customCategories.map((c) => ({ ...c })), lrev })
      }
      if (payload.action === 'delete') {
        assert.equal(payload.confirm, true)
        const idx = customCategories.findIndex((c) => c.id === payload.id)
        if (idx < 0) return okJson({ error: 'category-not-found' }, 404)
        customCategories.splice(idx, 1)
        let reassignedCount = 0
        for (const asset of localAssets) {
          if (asset.type === payload.id) {
            asset.type = 'custom'
            reassignedCount += 1
          }
        }
        lrev += 1
        return okJson({ id: payload.id, reassignedCount, categories: builtInLocalCategories(), custom_categories: customCategories.map((c) => ({ ...c })), lrev })
      }
    }
    if (pathname === '/omnimux/assets/cloud/manifest.json') {
      return okJson(manifestBody)
    }
    if (pathname.startsWith('/omnimux/assets/cloud/character/')) {
      return okJson({ items: cloudRows.character, total: cloudRows.character.length, totalPages: 1 })
    }
    if (pathname.startsWith('/omnimux/assets/cloud/material/')) {
      return okJson({ items: cloudRows.material, total: cloudRows.material.length, totalPages: 1 })
    }
    if (pathname.startsWith('/omnimux/assets/cloud/audio/')) {
      return okJson({ items: cloudRows.audio, total: cloudRows.audio.length, totalPages: 1 })
    }
    if (pathname === '/omnimux/assets/cloud/search') {
      const q = (parsed.searchParams.get('q') || '').trim().toLowerCase()
      const all = [...cloudRows.character, ...cloudRows.material, ...cloudRows.audio]
      const matched = all.filter((r) => r.name.toLowerCase().includes(q) || (r.description || '').toLowerCase().includes(q))
      return okJson({ items: matched, total: matched.length, totalPages: 1 })
    }
    if (pathname === '/omnimux/assets/cloud/save' && init.method === 'POST') {
      const payload = JSON.parse(init.body)
      saveRequests.push(payload.id)
      lastSave = payload
      if (pendingSaveGate) await pendingSaveGate()
      if (saveErrorMode) {
        return okJson({ error: 'INTERNAL_DB_SECRET_LEAK', message: 'INTERNAL_DB_SECRET_LEAK' }, 500)
      }
      const source = payload.revision ? `cloud:${payload.id}:${payload.revision}:${payload.variant}` : `cloud:${payload.id}`
      const existing = localAssets.find((a) => a.source === source)
      if (existing) return okJson({ asset: existing })
      const all = [...cloudRows.character, ...cloudRows.material]
      const row = all.find((r) => r.id === payload.id)
      assert.ok(row, `unexpected cloud id: ${payload.id}`)
      const targetType = row.category
      const created = {
        id: payload.variant ? `lib-${row.id}-${payload.variant}` : `lib-${row.id}`,
        name: row.name,
        type: targetType,
        source,
        created_at: new Date().toISOString(),
        files: [{ id: `file-${row.id}`, original_name: `${row.id}.png` }],
        tags: [],
        description: row.description || '',
      }
      localAssets.push(created)
      lrev += 1
      return okJson({ asset: created })
    }
    if (pathname === '/omnimux/assets/library/delete' && init.method === 'POST') {
      const payload = JSON.parse(init.body)
      const idx = localAssets.findIndex((a) => a.id === payload.id)
      if (idx >= 0) {
        localAssets.splice(idx, 1)
        lrev += 1
      }
      return okJson({ ok: true, lrev })
    }
    return okJson({ error: 'not-found' }, 404)
  }

  const container = window.document.getElementById('root')
  container.innerHTML = ''
  const root = createRoot(container)
  const stageStore = { getSnapshot: () => true, subscribe: () => () => {} }

  t.after(async () => {
    await act(async () => {
      root.unmount()
    })
    globalThis.fetch = origFetch
    globalThis.setTimeout = origGlobalSetTimeout
    globalThis.clearTimeout = origGlobalClearTimeout
    window.setTimeout = origSetTimeout
    window.clearTimeout = origClearTimeout
    window.HTMLElement.prototype.scrollIntoView = origScrollIntoView
  })

  await act(async () => {
    root.render(React.createElement(AssetsStage, { t: translate, productT: translate, stage: stageStore, visible: true }))
  })
  await flushStage(act, 6)

  // Switch to Cloud (公共) tab
  const cloudTabBtn = window.document.querySelector('[role="tab"][data-tab-id="cloud"]')
  assert.ok(cloudTabBtn, 'expected cloud tab trigger')
  await act(async () => {
    cloudTabBtn.click()
  })
  await flushStage(act, 8)

  // 1. Initial hydration marks already-local cloud item as collected (aria-pressed="true", disabled)
  const hydratedSaveBtn = window.document.querySelector('button[aria-label*="Hydrated Char"]')?.closest('.omnimux-assets-cloud-card')?.querySelector('.omnimux-assets-cloud-save')
    ?? Array.from(window.document.querySelectorAll('.omnimux-assets-cloud-card'))
      .find((card) => card.textContent?.includes('Hydrated Char'))
      ?.querySelector('.omnimux-assets-cloud-save')
  assert.ok(hydratedSaveBtn, 'expected save button on Hydrated Char card')
  assert.equal(hydratedSaveBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(hydratedSaveBtn.disabled, true)

  // 2. Official voice preview card renders zero favorite button
  const voiceCard = Array.from(window.document.querySelectorAll('.omnimux-assets-cloud-card'))
    .find((card) => card.textContent?.includes('Official Voice'))
  assert.ok(voiceCard, 'expected official voice card')
  assert.equal(voiceCard.querySelector('.omnimux-assets-cloud-save'), null)

  // 3. Error path: failed save shows sealed error toast without「查看」, allows retry
  const starBtnFor = (name) => Array.from(window.document.querySelectorAll('.omnimux-assets-cloud-card'))
    .find((card) => card.textContent?.includes(name))
    ?.querySelector('.omnimux-assets-cloud-save')

  saveErrorMode = true
  const heroSaveBtn = starBtnFor('Neon Hero')
  assert.ok(heroSaveBtn)
  assert.equal(heroSaveBtn.getAttribute('aria-pressed'), 'false')
  await act(async () => {
    heroSaveBtn.click()
  })
  await flushStage(act, 4)

  const errToast = window.document.querySelector('.omnimux-assets-save-toast')
  assert.ok(errToast, 'expected error toast in document.body')
  assert.ok(errToast.classList.contains('omnimux-assets-save-toast--error'))
  assert.equal(errToast.querySelector('.omnimux-assets-save-toast-action'), null)
  assert.equal(window.document.body.textContent.includes('INTERNAL_DB_SECRET_LEAK'), false)
  assert.equal(starBtnFor('Neon Hero').getAttribute('aria-pressed'), 'false')
  assert.equal(starBtnFor('Neon Hero').disabled, false)

  // Dismiss error toast manually via close button
  await act(async () => {
    errToast.querySelector('.omnimux-assets-save-toast-close').click()
  })
  assert.equal(window.document.querySelector('.omnimux-assets-save-toast'), null)

  // 4. Retry succeed path + in-flight busy check + toast hover/focus pause
  saveErrorMode = false
  let releasePendingSave = () => {}
  pendingSaveGate = () => new Promise((resolve) => { releasePendingSave = resolve })

  // Search in Cloud tab (triggers masonry search results) so we also verify clicking「查看」clears query
  const searchInput = window.document.querySelector('input[type="search"]')
  await act(async () => {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')
    descriptor.set.call(searchInput, 'Neon')
    searchInput.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => origGlobalSetTimeout(resolve, 330))
  })
  await flushStage(act, 4)

  await act(async () => {
    starBtnFor('Neon Hero').click()
  })
  // While request is in flight: aria-busy="true", not yet saved
  assert.equal(starBtnFor('Neon Hero').getAttribute('aria-busy'), 'true')
  assert.equal(starBtnFor('Neon Hero').getAttribute('aria-pressed'), 'false')

  pendingSaveGate = null
  await act(async () => {
    releasePendingSave()
  })
  await flushStage(act, 6)

  assert.equal(starBtnFor('Neon Hero').getAttribute('aria-pressed'), 'true')
  assert.equal(starBtnFor('Neon Hero').disabled, true)

  const toastEl = window.document.querySelector('.omnimux-assets-save-toast')
  assert.ok(toastEl, 'expected success portal toast in document.body')
  assert.equal(toastEl.classList.contains('omnimux-assets-save-toast--error'), false)
  assert.match(toastEl.textContent, /Neon Hero/)
  assert.match(toastEl.textContent, /角色/)
  const viewBtn = toastEl.querySelector('.omnimux-assets-save-toast-action')
  assert.ok(viewBtn)
  assert.equal(viewBtn.textContent, '查看')

  // Verify auto-dismiss timer active -> hover pauses -> leave resumes -> internal focus move stays paused
  assert.equal(toastTimers.size, 1)
  await act(async () => {
    toastEl.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
  })
  assert.equal(toastTimers.size, 0, 'hovering toast should pause dismiss timer')
  await act(async () => {
    toastEl.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true }))
  })
  assert.equal(toastTimers.size, 1, 'leaving toast should reschedule dismiss timer')

  const closeBtn = toastEl.querySelector('.omnimux-assets-save-toast-close')
  await act(async () => {
    viewBtn.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }))
  })
  assert.equal(toastTimers.size, 0, 'focusing inside toast should pause dismiss timer')
  await act(async () => {
    viewBtn.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: closeBtn }))
  })
  assert.equal(toastTimers.size, 0, 'moving focus between children inside toast must stay paused')

  // Hover enter + leave while focus stays inside toast must keep the timer paused
  await act(async () => {
    toastEl.dispatchEvent(new window.MouseEvent('mouseover', { bubbles: true }))
  })
  await act(async () => {
    toastEl.dispatchEvent(new window.MouseEvent('mouseout', { bubbles: true }))
  })
  assert.equal(toastTimers.size, 0, 'mouse leave while focused must not cancel focus pause')

  // Blur out completely resumes timer, then focus again before clicking view
  await act(async () => {
    closeBtn.dispatchEvent(new window.FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
  })
  assert.equal(toastTimers.size, 1, 'blurring outside toast must resume timer when not hovered')

  // 5. Click「查看」-> dismisses toast, switches to local + 角色 category, clears search, scrolls & highlights Grid card
  scrollCalls.length = 0
  await act(async () => {
    viewBtn.click()
  })
  await flushStage(act, 6)

  assert.equal(window.document.querySelector('.omnimux-assets-save-toast'), null)
  assert.equal(window.document.querySelector('[role="tab"][data-tab-id="local"]').getAttribute('aria-selected'), 'true')
  assert.equal(window.document.querySelector('input[type="search"]').value, '')
  const roleChip = Array.from(window.document.querySelectorAll('.omnimux-assets-local-nav .omnimux-assets-cloud-chip'))
    .find((btn) => btn.textContent === '角色')
  assert.equal(roleChip?.getAttribute('aria-pressed'), 'true')

  const localHeroCard = window.document.querySelector('[data-asset-id="lib-character-star-1"]')
  assert.ok(localHeroCard, 'expected jumped local character card in Grid view')
  assert.equal(localHeroCard.getAttribute('data-highlighted'), 'true')
  assert.ok(scrollCalls.some((c) => c.assetId === 'lib-character-star-1' && c.opts?.block === 'center'))

  // Firing the 2400ms highlight timer clears data-highlighted
  assert.equal(highlightTimers.size, 1)
  const [hlTimerId, hlCallback] = Array.from(highlightTimers.entries())[0]
  highlightTimers.delete(hlTimerId)
  await act(async () => {
    hlCallback()
  })
  assert.notEqual(window.document.querySelector('[data-asset-id="lib-character-star-1"]')?.getAttribute('data-highlighted'), 'true')

  // 6. Switch local to List view, save a `material` card -> preserves `material` (特效素材), highlights List <tr> row
  const listToggle = window.document.querySelector(`button[aria-label="${zh['view.list']}"]`)
  assert.ok(listToggle)
  await act(async () => {
    listToggle.click()
  })
  await flushStage(act, 3)

  await act(async () => {
    window.document.querySelector('[role="tab"][data-tab-id="cloud"]').click()
  })
  await flushStage(act, 6)

  await act(async () => {
    starBtnFor('Gold Foil').click()
  })
  await flushStage(act, 6)

  const matToast = window.document.querySelector('.omnimux-assets-save-toast')
  assert.ok(matToast)
  assert.match(matToast.textContent, /Gold Foil/)
  assert.match(matToast.textContent, /特效素材/)

  scrollCalls.length = 0
  await act(async () => {
    matToast.querySelector('.omnimux-assets-save-toast-action').click()
  })
  await flushStage(act, 6)

  const materialChip = Array.from(window.document.querySelectorAll('.omnimux-assets-local-nav .omnimux-assets-cloud-chip'))
    .find((btn) => btn.textContent === '特效素材')
  assert.equal(materialChip?.getAttribute('aria-pressed'), 'true')
  const listRow = window.document.querySelector('tr.omnimux-assets-list-row[data-asset-id="lib-material-star-1"]')
  assert.ok(listRow, 'expected jumped local material row in List view')
  assert.equal(listRow.getAttribute('data-highlighted'), 'true')
  assert.ok(scrollCalls.some((c) => c.assetId === 'lib-material-star-1' && c.tag === 'TR'))

  // Switch back to Grid view before deleting & testing preview modal save
  await act(async () => {
    window.document.querySelector(`button[aria-label="${zh['view.grid']}"]`).click()
  })
  await flushStage(act, 4)

  // 7. Delete lib-material-star-1 from UI menu -> returns to Cloud -> Gold Foil resets to uncollected
  const matCardMoreBtn = window.document.querySelector('[data-asset-id="lib-material-star-1"] .omnimux-assets-card-more-btn')
  assert.ok(matCardMoreBtn)
  await act(async () => {
    matCardMoreBtn.click()
  })
  await flushStage(act, 2)
  const deleteMenuItem = window.document.querySelector('[role="menuitem"][data-menu-id="delete"], [role="menuitem"][data-menu-id="remove"]')
  assert.ok(deleteMenuItem, 'expected delete menu item')
  await act(async () => {
    deleteMenuItem.click()
  })
  await flushStage(act, 2)
  const confirmBtn = window.document.querySelector('[data-kit="ConfirmModal"] button')
  assert.ok(confirmBtn, 'expected confirm delete button')
  await act(async () => {
    confirmBtn.click()
  })
  await flushStage(act, 6)
  assert.equal(window.document.querySelector('[data-asset-id="lib-material-star-1"]'), null)

  // Switch back to Cloud: Gold Foil must now be aria-pressed="false" and clickable again!
  await act(async () => {
    window.document.querySelector('[role="tab"][data-tab-id="cloud"]').click()
  })
  await flushStage(act, 6)
  const resetFoilBtn = starBtnFor('Gold Foil')
  assert.equal(resetFoilBtn.getAttribute('aria-pressed'), 'false')
  assert.equal(resetFoilBtn.disabled, false)

  // 8. Preview modal favorite -> toast pops -> click「查看」dismisses both toast and modal and jumps
  const knightBody = Array.from(window.document.querySelectorAll('.omnimux-assets-cloud-card'))
    .find((card) => card.textContent?.includes('Modal Knight'))
    ?.querySelector('.omnimux-assets-card-body')
  assert.ok(knightBody)
  await act(async () => {
    knightBody.click()
  })
  await flushStage(act, 4)
  const modalTitle = () => window.document.querySelector('.omnimux-assets-modal-title')?.textContent
  assert.equal(modalTitle(), 'Modal Knight')
  const variantGroup = window.document.querySelector('.omnimux-assets-modal-variants')
  assert.equal(variantGroup.querySelector('[aria-pressed="true"]').textContent, '正面')
  const backButton = [...variantGroup.querySelectorAll('button')].find((button) => button.textContent === '背面')
  await act(async () => { backButton.click() })
  assert.equal(modalTitle(), 'Modal Knight')
  assert.equal(backButton.getAttribute('aria-pressed'), 'true')
  const picture = window.document.querySelector('.omnimux-assets-modal-image')
  assert.match(picture.getAttribute('src'), /revision=r1&variant=back$/)
  const modalSaveBtn = window.document.querySelector('.omnimux-assets-modal-save')
  assert.ok(modalSaveBtn, 'expected preview modal save button')
  await act(async () => {
    modalSaveBtn.click()
  })
  await flushStage(act, 6)

  assert.deepEqual(lastSave, { id: 'character-modal-1', revision: 'r1', variant: 'back' })
  assert.equal(window.document.querySelector('.omnimux-assets-modal-save').getAttribute('aria-pressed'), 'true')
  await act(async () => {
    [...variantGroup.querySelectorAll('button')].find((button) => button.textContent === '正面').click()
  })
  assert.equal(modalTitle(), 'Modal Knight')
  const defaultSave = window.document.querySelector('.omnimux-assets-modal-save')
  assert.equal(defaultSave.getAttribute('aria-pressed'), 'false', 'legacy alias is not a saved revision')
  assert.equal(defaultSave.disabled, false)
  await act(async () => defaultSave.click())
  await flushStage(act, 6)
  assert.deepEqual(lastSave, { id: 'character-modal-1', revision: 'r1', variant: 'front' })

  const modalToast = window.document.querySelector('.omnimux-assets-save-toast')
  assert.ok(modalToast)
  await act(async () => {
    modalToast.querySelector('.omnimux-assets-save-toast-action').click()
  })
  await flushStage(act, 6)

  assert.equal(window.document.querySelector('.omnimux-assets-modal-save'), null, 'clicking 查看 must close preview modal')
  assert.equal(window.document.querySelector('.omnimux-assets-save-toast'), null)
  assert.equal(window.document.querySelector('[data-asset-id="lib-character-modal-1-front"]')?.getAttribute('data-highlighted'), 'true')
  assert.ok(window.document.querySelector('[data-asset-id="lib-legacy-knight"]'), 'existing legacy favorite remains in the local library')

  // 9. Verify local category bar parity with cloud categories + custom category CRUD lifecycle
  const getChipLabels = () => Array.from(
    window.document.querySelectorAll('.omnimux-assets-local-nav .omnimux-assets-cloud-chip'),
  ).map((btn) => btn.textContent.trim())
  assert.deepEqual(
    getChipLabels(),
    ['全部', '角色', '场景', '道具', '特效素材', '风格', '声音', '服饰', '姿势', '配饰', '家具', '动物', '灯光', '提示词', '自定义', '垃圾箱'],
  )

  const setInputValue = (el, val) => {
    el.value = val
    if (el._valueTracker && typeof el._valueTracker.setValue === 'function') {
      el._valueTracker.setValue('__omx_prev__')
    }
    el.dispatchEvent(new window.Event('input', { bubbles: true }))
    el.dispatchEvent(new window.Event('change', { bubbles: true }))
  }

  // Create custom category 品牌主视觉
  await act(async () => {
    window.document.querySelector('[data-omnimux-add-custom-category="true"]').click()
  })
  await flushStage(act, 2)
  await act(async () => {
    setInputValue(window.document.querySelector('[data-kit="ModalDialog"] input'), '品牌主视觉')
  })
  await act(async () => {
    Array.from(window.document.querySelectorAll('[data-kit="ModalDialog"] button'))
      .find((b) => b.textContent.trim() === '添加分类').click()
  })
  await flushStage(act, 4)
  assert.deepEqual(
    getChipLabels(),
    ['全部', '角色', '场景', '道具', '特效素材', '风格', '声音', '服饰', '姿势', '配饰', '家具', '动物', '灯光', '提示词', '品牌主视觉', '自定义', '垃圾箱'],
  )

  // Seed an asset in the newly created category, then verify rename & delete preserve it as custom
  const createdCatId = customCategories[0].id
  localAssets.push({
    id: 'lib-custom-brand-1',
    name: '主视觉封面',
    type: createdCatId,
    source: 'manual',
    created_at: new Date().toISOString(),
    files: [],
    tags: [],
    description: '',
  })
  lrev += 1

  // Rename via chip overflow menu
  await act(async () => {
    window.document.querySelector('.omnimux-assets-local-custom-more').click()
  })
  await flushStage(act, 2)
  await act(async () => {
    window.document.querySelector('[role="menuitem"][data-menu-id="rename"]').click()
  })
  await flushStage(act, 2)
  await act(async () => {
    setInputValue(window.document.querySelector('[data-kit="ModalDialog"] input'), '核心素材')
  })
  await act(async () => {
    Array.from(window.document.querySelectorAll('[data-kit="ModalDialog"] button'))
      .find((b) => b.textContent.trim() === '保存名称').click()
  })
  await flushStage(act, 4)
  assert.equal(getChipLabels().includes('核心素材'), true)
  assert.equal(getChipLabels().includes('品牌主视觉'), false)

  // Delete via chip overflow menu + ConfirmModal -> asset preserved under custom (未分类)
  await act(async () => {
    window.document.querySelector('.omnimux-assets-local-custom-more').click()
  })
  await flushStage(act, 2)
  await act(async () => {
    window.document.querySelector('[role="menuitem"][data-menu-id="delete"]').click()
  })
  await flushStage(act, 2)
  await act(async () => {
    Array.from(window.document.querySelectorAll('[data-kit="ConfirmModal"] button'))
      .find((b) => b.textContent.trim() === '确认删除').click()
  })
  await flushStage(act, 4)
  assert.equal(getChipLabels().includes('核心素材'), false)
  assert.equal(localAssets.find((a) => a.id === 'lib-custom-brand-1')?.type, 'custom')
})
