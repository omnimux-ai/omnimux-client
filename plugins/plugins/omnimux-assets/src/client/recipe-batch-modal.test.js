import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { en, zh } from './locales.js'
import {
  isBatchTerminalStatus,
  isRecipeAsset,
  openClipProjectInWorkbench,
} from './recipe-batch-helpers.js'

const here = dirname(fileURLToPath(import.meta.url))
const pluginRequire = createRequire(join(here, '..', '..', 'package.json'))
const { JSDOM } = pluginRequire('jsdom')
const React = pluginRequire('react')
const { createRoot } = pluginRequire('react-dom/client')
const { act } = pluginRequire('react')

const t = (key) => zh[key] ?? key

function installDom() {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  globalThis.window = window
  globalThis.document = window.document
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true, writable: true })
  globalThis.HTMLElement = window.HTMLElement
  globalThis.Element = window.Element
  globalThis.Node = window.Node
  globalThis.AbortController = window.AbortController
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  return dom
}

async function loadRecipeBatchModal() {
  const esbuild = pluginRequire('esbuild')
  const result = await esbuild.build({
    entryPoints: [join(here, 'RecipeBatchModal.jsx')],
    bundle: true,
    format: 'cjs',
    platform: 'node',
    jsx: 'automatic',
    write: false,
    logLevel: 'silent',
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
    plugins: [
      {
        name: 'stub-uikit',
        setup(b) {
          b.onResolve({ filter: /^dsh-ui-kit$/ }, (a) => ({ path: a.path, namespace: 'stub-uikit' }))
          b.onLoad({ filter: /./, namespace: 'stub-uikit' }, () => ({
            contents: `
              const React = require('react');
              const Badge = ({ children, className }) => React.createElement('span', { className }, children);
              const Button = ({ children, onClick, disabled, loading, leadingIcon, className, title, 'aria-label': ariaLabel }) =>
                React.createElement('button', { type: 'button', className, title, 'aria-label': ariaLabel, disabled: Boolean(disabled || loading), onClick }, leadingIcon, children);
              const InputField = ({ label, value, onChange, placeholder, disabled, maxLength, 'aria-label': ariaLabel }) =>
                React.createElement('label', null, label ? React.createElement('span', null, label) : null, React.createElement('input', { value, onChange, placeholder, disabled, maxLength, 'aria-label': ariaLabel || label }));
              const SearchField = ({ placeholder, value, onValueChange, onClear }) =>
                React.createElement('div', null,
                  React.createElement('input', { type: 'search', placeholder, value, onChange: (e) => onValueChange?.(e.target.value) }),
                  onClear ? React.createElement('button', { type: 'button', onClick: onClear, 'aria-label': 'clear-search' }, '×') : null
                );
              const ModalDialog = ({ open, onClose, title, children, footer, className }) =>
                open ? React.createElement('div', { 'data-testid': 'recipe-batch-modal', role: 'dialog', className },
                  React.createElement('h2', null, title),
                  React.createElement('button', { type: 'button', 'aria-label': 'modal-close', onClick: onClose }, '×'),
                  children,
                  footer
                ) : null;
              module.exports = { Badge, Button, InputField, SearchField, ModalDialog };
            `,
            loader: 'js',
          }))
        },
      },
    ],
  })
  const mod = { exports: {} }
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', result.outputFiles[0].text)(pluginRequire, mod, mod.exports)
  return mod.exports.RecipeBatchModal
}

async function flushUi(ms = 20) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })
}

async function waitForUi(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await flushUi(15)
  }
  throw new Error('waitForUi timed out')
}

describe('recipe batch modal helpers & locales (#514)', () => {
  const prevFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = prevFetch
  })

  it('detects recipe assets reliably and excludes unrelated knowledge/media assets', () => {
    assert.equal(isRecipeAsset({ id: 'a1', type: 'knowledge', tags: ['复刻配方'], files: [] }), true)
    assert.equal(isRecipeAsset({ id: 'a2', type: 'knowledge', tags: [], files: [{ original_name: 'recipe.json' }] }), true)
    assert.equal(isRecipeAsset({ id: 'a3', type: 'knowledge', tags: [], files: [{ original_name: 'notes.md' }] }), false)
    assert.equal(isRecipeAsset({ id: 'a4', type: 'character', tags: ['复刻配方'], files: [{ original_name: 'recipe.json' }] }), false)
    assert.equal(isBatchTerminalStatus('queued'), false)
    assert.equal(isBatchTerminalStatus('running'), false)
    assert.equal(isBatchTerminalStatus('done'), true)
    assert.equal(isBatchTerminalStatus('partial'), true)
    assert.equal(isBatchTerminalStatus('failed'), true)
    assert.equal(isBatchTerminalStatus('canceled'), true)
  })

  it('opens generated Clip projects via __omnimuxWorkbench with standalone mode & requestId', async () => {
    const openedCalls = []
    const res = await openClipProjectInWorkbench('clip_batch_123', {
      async open(payload) {
        openedCalls.push(payload)
        return true
      },
    })
    assert.equal(res.ok, true)
    assert.equal(openedCalls.length, 1)
    assert.equal(openedCalls[0].tabId, 'omnimux-clip:studio')
    assert.equal(openedCalls[0].meta.clip.mode, 'standalone')
    assert.equal(openedCalls[0].meta.clip.projectId, 'clip_batch_123')
    assert.match(openedCalls[0].meta.clip.requestId, /^batch-open-clip_batch_123-/)
    assert.equal(openedCalls[0].preserveLayout, true)
  })

  it('keeps recipeBatch locales symmetric between zh and en with zero middle dots', () => {
    const zhKeys = Object.keys(zh).filter((k) => k.startsWith('recipeBatch.')).sort()
    const enKeys = Object.keys(en).filter((k) => k.startsWith('recipeBatch.')).sort()
    assert.deepEqual(zhKeys, enKeys)
    assert.ok(zhKeys.length >= 25)
    for (const k of zhKeys) {
      assert.equal(zh[k].includes('\u00b7'), false, `zh[${k}] contains middle dot`)
      assert.equal(en[k].includes('\u00b7'), false, `en[${k}] contains middle dot`)
    }
  })

  it('renders Step 1 product selection -> submits batch -> polls queue -> opens Clip Studio', async (tCtx) => {
    const dom = installDom()
    const RecipeBatchModal = await loadRecipeBatchModal()
    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    tCtx.after(() => {
      act(() => { root.unmount() })
      dom.window.close()
    })

    let pollCount = 0
    const openedProjects = []
    let closedCount = 0
    const createdBodies = []

    globalThis.fetch = async (url, init = {}) => {
      if (String(url).startsWith('/omnimux-clip/api/recipe-batches?')) {
        return {
          ok: true,
          status: 200,
          async json() { return { batches: [] } },
        }
      }
      if (url === '/omnimux/products/state') {
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              revision: 2,
              products: [
                { id: 'prd_1', name: '柔光防晒霜', media_count: 2, cover_media_id: null },
                { id: 'prd_2', name: '纯文案护手霜', media_count: 0, cover_media_id: null },
              ],
            }
          },
        }
      }
      if (url === '/omnimux-clip/api/recipe-batches' && init.method === 'POST') {
        createdBodies.push(JSON.parse(init.body))
        return {
          ok: true,
          status: 201,
          async json() {
            return {
              batchId: 'batch_ui_1',
              recipeAssetId: 'ast_recipe_1',
              recipeName: '高赞测试配方',
              status: 'running',
              counts: { total: 2, queued: 1, running: 1, done: 0, failed: 0, canceled: 0 },
              items: [
                { productId: 'prd_1', productName: '柔光防晒霜', status: 'running' },
                { productId: 'prd_2', productName: '纯文案护手霜', status: 'queued' },
              ],
              updatedAt: 1,
            }
          },
        }
      }
      if (url === '/omnimux-clip/api/recipe-batches/batch_ui_1') {
        pollCount += 1
        if (pollCount === 1) {
          // Identical status & updatedAt as POST response: must keep polling!
          return {
            ok: true,
            status: 200,
            async json() {
              return {
                batchId: 'batch_ui_1',
                recipeAssetId: 'ast_recipe_1',
                recipeName: '高赞测试配方',
                status: 'running',
                counts: { total: 2, queued: 1, running: 1, done: 0, failed: 0, canceled: 0 },
                items: [
                  { productId: 'prd_1', productName: '柔光防晒霜', status: 'running' },
                  { productId: 'prd_2', productName: '纯文案护手霜', status: 'queued' },
                ],
                updatedAt: 1,
              }
            },
          }
        }
        if (pollCount === 2) {
          // Transient poll error: must recover and continue polling!
          return {
            ok: false,
            status: 502,
            async json() {
              return { error: 'bad-gateway', message: 'temporary poll glitch' }
            },
          }
        }
        return {
          ok: true,
          status: 200,
          async json() {
            return {
              batchId: 'batch_ui_1',
              recipeAssetId: 'ast_recipe_1',
              recipeName: '高赞测试配方',
              status: 'done',
              counts: { total: 2, queued: 0, running: 0, done: 2, failed: 0, canceled: 0 },
              items: [
                {
                  productId: 'prd_1',
                  productName: '柔光防晒霜',
                  status: 'done',
                  projectId: 'clip_gen_1',
                  projectName: '秋日 - 柔光防晒霜',
                },
                {
                  productId: 'prd_2',
                  productName: '纯文案护手霜',
                  status: 'done',
                  projectId: 'clip_gen_2',
                  projectName: '秋日 - 纯文案护手霜',
                  warnings: ['缺少实拍素材，已生成脚手架'],
                },
              ],
              updatedAt: 2,
            }
          },
        }
      }
      throw new Error(`Unexpected fetch ${url}`)
    }

    await act(async () => {
      root.render(React.createElement(RecipeBatchModal, {
        asset: { id: 'ast_recipe_1', name: '高赞测试配方', type: 'knowledge', tags: ['复刻配方'], files: [] },
        t,
        pollIntervalMs: 10,
        workbench: { async open(payload) { openedProjects.push(payload); return true } },
        onClose: () => { closedCount += 1 },
      }))
    })
    await flushUi()

    // Both products and text-only warning render in Step 1.
    assert.ok(rootEl.textContent.includes('柔光防晒霜'))
    assert.ok(rootEl.textContent.includes('纯文案护手霜'))
    assert.ok(rootEl.textContent.includes(zh['recipeBatch.noMediaHint']))

    // Select all & start batch.
    const selectAllBtn = Array.from(rootEl.querySelectorAll('button')).find((b) => b.textContent.includes(zh['recipeBatch.selectAll']))
    assert.ok(selectAllBtn)
    await act(async () => { selectAllBtn.click() })

    const startBtn = Array.from(rootEl.querySelectorAll('button')).find((b) => b.textContent.includes(zh['recipeBatch.start']))
    assert.ok(startBtn)
    await act(async () => { startBtn.click() })
    await waitForUi(() => pollCount >= 3 && rootEl.textContent.includes('秋日 - 柔光防晒霜'))

    assert.equal(createdBodies.length, 1)
    assert.deepEqual(createdBodies[0].productIds, ['prd_1', 'prd_2'])
    assert.ok(pollCount >= 3)
    assert.ok(rootEl.textContent.includes('秋日 - 柔光防晒霜'))

    const openBtns = Array.from(rootEl.querySelectorAll('button')).filter((b) => b.textContent.includes(zh['recipeBatch.openClip']))
    assert.equal(openBtns.length, 2)
    await act(async () => { openBtns[0].click() })
    await flushUi()

    assert.equal(openedProjects.length, 1)
    assert.equal(openedProjects[0].meta.clip.projectId, 'clip_gen_1')
    assert.equal(closedCount, 1)
  })
})
