import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import fc from 'fast-check'
import { JSDOM } from 'jsdom'
import { en, zh } from './locales.js'
import { PRODUCTS_CSS } from './styles.js'
import { importFromLink } from './api.js'

const here = dirname(fileURLToPath(import.meta.url))
const nodeRequire = createRequire(import.meta.url)
const read = (file) => readFileSync(join(here, file), 'utf8')

async function loadProductsComponent(filename) {
  const result = await build({
    entryPoints: [join(here, filename)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime', 'dsh-ui-kit'],
    plugins: [{
      name: 'ux-products-test-stubs',
      setup(b) {
        b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            const React = require('react')
            export const Button = ({ children, onClick, disabled, ...rest }) =>
              React.createElement('button', { type: 'button', onClick, disabled, ...rest }, children)
            export const IconButton = ({ children, onClick, disabled, ...rest }) =>
              React.createElement('button', { type: 'button', onClick, disabled, ...rest }, children)
            export const MediaCard = ({ coverNode, title, subtitle, children, onClick, ...rest }) =>
              React.createElement('div', { onClick, ...rest }, coverNode, title, subtitle, children)
            export const DropdownSelect = () => null
            export const InputField = () => null
          `,
          loader: 'jsx',
        }))
      },
    }],
  })
  const mod = { exports: {} }
  const fn = new Function('exports', 'require', 'module', result.outputFiles[0].text)
  fn(mod.exports, (id) => nodeRequire(id), mod)
  return mod.exports
}

describe('UX overhaul regression: omnimux-products', () => {
  it('preserves typed whitespace in strategy list fields until blur and stores the normalized items (#519 draft property)', async () => {
    const drafts = fc.array(fc.record({
      word: fc.constantFrom('利益点', 'broad audience', '✨'),
      left: fc.integer({ min: 0, max: 3 }),
      right: fc.integer({ min: 1, max: 3 }),
    }), { minLength: 2, maxLength: 5 })
    const { StrategyField } = await loadProductsComponent('ProductStrategyFields.jsx')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    const previousWindow = globalThis.window
    const previousDocument = globalThis.document
    const previousActEnv = globalThis.IS_REACT_ACT_ENVIRONMENT
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    let current
    function Form() {
      const [strategy, update] = React.useState({ points: [] })
      current = strategy
      return React.createElement(StrategyField, {
        t: (key) => key,
        field: { type: 'list', path: 'points', labelKey: 'Points' },
        strategy,
        patchStrategy(fn) {
          update((previous) => {
            const next = { ...previous }
            fn(next)
            return next
          })
        },
      })
    }
    let key = 0
    try {
      await fc.assert(fc.asyncProperty(drafts, async (items) => {
        await React.act(async () => { root.render(React.createElement(Form, { key: ++key })) })
        const textarea = container.querySelector('textarea')
        const typed = items.map(({ word, left, right }) => ' '.repeat(left) + word + ' '.repeat(right)).join('\n') + '\n'
        await React.act(async () => {
          textarea.setRangeText(typed, 0, textarea.value.length, 'end')
          textarea.dispatchEvent(new dom.window.Event('input', { bubbles: true }))
        })
        assert.deepEqual(current.points, items.map(({ word }) => word))
        assert.equal(textarea.value, typed)
        await React.act(async () => {
          textarea.dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }))
        })
        assert.equal(textarea.value, items.map(({ word }) => word).join('\n'))
      }), {
        seed: 519, numRuns: 12,
        examples: [[[{ word: '利益点', left: 0, right: 1 }, { word: 'broad audience', left: 0, right: 1 }]]],
      })
    } finally {
      await React.act(async () => { root.unmount() })
      dom.window.close()
      globalThis.window = previousWindow
      globalThis.document = previousDocument
      globalThis.IS_REACT_ACT_ENVIRONMENT = previousActEnv
    }
  })

  it('cleans titles, removes middots, fixes import copy, and aligns locales', () => {
    assert.equal(zh['stage.title'], '产品库')
    assert.equal(en['stage.title'], 'Products')
    assert.equal(zh['section.import'], '链接导入')
    assert.equal(zh['add.chatButton'], '加入对话')
    assert.equal(en['add.chatButton'], 'Add to chat')
    assert.equal('add.urlImport.success' in zh, false)
    assert.equal('add.urlImport.success' in en, false)
    assert.equal(zh['strategy.priority1'], '优先级 1（最高）')
    assert.equal(zh['strategy.priority2'], '优先级 2（较高）')
    assert.equal(zh['strategy.priority3'], '优先级 3（中等）')
    assert.equal(zh['strategy.priority4'], '优先级 4（较低）')
    assert.equal(zh['strategy.priority5'], '优先级 5（最低）')
    assert.equal(en['strategy.priority1'], 'P1 (Highest)')
    assert.equal(en['strategy.priority2'], 'P2 (High)')
    assert.equal(en['strategy.priority3'], 'P3 (Medium)')
    assert.equal(en['strategy.priority4'], 'P4 (Low)')
    assert.equal(en['strategy.priority5'], 'P5 (Lowest)')
    assert.equal(zh['strategy.segmentPercent'], '占比（%）')
    assert.equal(en['strategy.segmentPercent'], 'Share (%)')
    assert.equal(Object.values(zh).some((v) => String(v).includes('·')), false)
    assert.equal(Object.values(en).some((v) => String(v).includes('·')), false)
    assert.equal(Object.keys(zh).length > 0 && PRODUCTS_CSS.length > 0, true)
  })

  it('removes middot CSS separator and exposes segment unit styling via semantic tokens', () => {
    assert.equal(PRODUCTS_CSS.includes("content: '·'"), false)
    assert.match(PRODUCTS_CSS, /\.omnimux-products-seg-pct\b/)
    assert.match(PRODUCTS_CSS, /\.omnimux-products-seg-unit\b/)
  })

  it('keeps list textareas editable with Enter/spaces via local draft, disables 10-item add buttons, and labels segment %', () => {
    const src = read('ProductStrategyFields.jsx')
    assert.match(src, /const \[listDraft, setListDraft\] = useState\(canonicalListText\)/)
    assert.match(src, /if \(linesOf\(listOf\(listDraft\)\) !== canonicalListText\)/)
    assert.match(src, /onBlur=\{isList \? onListBlur : undefined\}/)
    assert.match(src, /disabled=\{angles\.length >= 10\}/)
    assert.match(src, /disabled=\{market\.customer_segments\.length >= 10\}/)
    assert.match(src, /disabled=\{market\.competitors\.length >= 10\}/)
    assert.match(src, /aria-label=\{t\('strategy\.segmentPercent'\)\}/)
    assert.match(src, /className="omnimux-products-seg-unit"/)
    assert.match(src, /priorityOptions\(t\)/)
  })

  it('supports cancellable UrlImportBar and aria-expanded on StrategyPanelHead', async () => {
    const formSrc = read('ProductFormFields.jsx')
    assert.match(formSrc, /const abortRef = useRef\(null\)/)
    assert.match(formSrc, /cancelImport/)
    assert.match(formSrc, /aria-expanded=\{Boolean\(strategyOpen\)\}/)
    assert.match(formSrc, /setMessage\(data\.analysis\?\.mode === 'heuristic' \? t\('add\.urlImport\.degraded'\) : ''\)/)

    const origFetch = globalThis.fetch
    let seenSignal
    globalThis.fetch = async (_url, opts) => {
      seenSignal = opts?.signal
      return new Response(JSON.stringify({ ok: true }), { status: 200 })
    }
    try {
      const controller = new AbortController()
      await importFromLink('https://example.com', 'physical', { signal: controller.signal })
      assert.equal(seenSignal, controller.signal)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('awaits onAddToChat before flashing Added state on ProductChatButton', async () => {
    const React = nodeRequire('react')
    const { createRoot } = nodeRequire('react-dom/client')
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document

    const { ProductGrid } = await loadProductsComponent('ProductGrid.jsx')
    const container = dom.window.document.getElementById('root')
    const root = createRoot(container)
    const t = (k) => zh[k] || k
    const products = [{ id: 'p-1', name: '测试产品', kind: 'physical' }]

    let mode = 'fail'
    let resolvePending
    root.render(React.createElement(ProductGrid, {
      t,
      products,
      onAddToChat: async () => {
        if (mode === 'fail') return { ok: false }
        if (mode === 'throw') throw new Error('boom')
        if (mode === 'pending') return new Promise((resolve) => { resolvePending = resolve })
        return { ok: true }
      },
    }))
    await new Promise((r) => setTimeout(r, 20))
    const btn = container.querySelector('.omnimux-assets-quick-add')
    assert.ok(btn)
    assert.equal(btn.getAttribute('aria-label'), zh['add.chatButton'])

    btn.click()
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(container.querySelector('.omnimux-assets-quick-add')?.getAttribute('aria-label'), zh['add.chatButton'])

    mode = 'throw'
    container.querySelector('.omnimux-assets-quick-add')?.click()
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(container.querySelector('.omnimux-assets-quick-add')?.getAttribute('aria-label'), zh['add.chatButton'])

    mode = 'pending'
    container.querySelector('.omnimux-assets-quick-add')?.click()
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(typeof resolvePending, 'function')
    assert.equal(
      container.querySelector('.omnimux-assets-quick-add')?.getAttribute('aria-label'),
      zh['add.chatButton'],
      'Added state must remain absent while onAddToChat is still pending',
    )
    resolvePending({ ok: true })
    await new Promise((r) => setTimeout(r, 25))
    assert.equal(container.querySelector('.omnimux-assets-quick-add')?.getAttribute('aria-label'), zh['card.addedToChat'])

    root.unmount()
  })
})
