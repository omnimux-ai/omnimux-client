import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createProductImportJob } from './product-create-api.js'
import { createSafeT } from './picker-model.js'

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(here, '..', '..', '..', '..', '..', 'package.json'))
const { JSDOM } = require('jsdom')
const React = require('react')
const { createRoot } = require('react-dom/client')
const { act } = React
const esbuild = require('esbuild')

describe('batch2-p1 product-picker non-blocking import jobs', () => {
  it('createProductImportJob posts to /omnimux/products/import-jobs and accepts HTTP 202', async () => {
    let seenUrl = ''
    let seenBody = null
    const res = await createProductImportJob('shop.example.com/item', 'physical', {
      fetchImpl: async (url, init) => {
        seenUrl = url
        seenBody = JSON.parse(init.body)
        return new Response(JSON.stringify({
          product: { id: 'prd_job_1', name: 'shop.example.com', status: 'importing' },
          jobId: 'prd_job_1',
        }), { status: 202, headers: { 'Content-Type': 'application/json' } })
      },
    })
    assert.equal(seenUrl, '/omnimux/products/import-jobs')
    assert.deepEqual(seenBody, { url: 'https://shop.example.com/item', kind: 'physical' })
    assert.equal(res.ok, true)
    assert.equal(res.status, 202)
    assert.equal(res.product.status, 'importing')
  })

  it('ProductCreateLinkModal closes immediately after HTTP 202 and hands placeholder to onCreated', async () => {
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>')
    globalThis.window = dom.window
    globalThis.document = dom.window.document
    globalThis.HTMLElement = dom.window.HTMLElement
    globalThis.IS_REACT_ACT_ENVIRONMENT = true

    const built = await esbuild.build({
      entryPoints: [join(here, 'ProductCreateLinkModal.jsx')],
      bundle: true,
      format: 'cjs',
      platform: 'node',
      jsx: 'automatic',
      write: false,
      logLevel: 'silent',
      external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
      plugins: [{
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /^dsh-ui-kit$/ }, () => ({ path: 'dsh-ui-kit', namespace: 'stub' }))
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: `
              const React = require('react');
              module.exports = {
                Button: ({ children, onClick, disabled, loading, className }) =>
                  React.createElement('button', { type: 'button', className, disabled: Boolean(disabled || loading), onClick }, children),
                ModalDialog: ({ open, children }) => open ? React.createElement('div', { role: 'dialog' }, children) : null,
              };
            `,
            loader: 'js',
          }))
          b.onResolve({ filter: /\.\.\/ModalCloseButton\.jsx$/ }, () => ({ path: 'close-btn', namespace: 'stub-close' }))
          b.onLoad({ filter: /.*/, namespace: 'stub-close' }, () => ({
            contents: 'module.exports = { ModalCloseButton: () => null };',
            loader: 'js',
          }))
        },
      }],
    })
    const mod = { exports: {} }
    // eslint-disable-next-line no-new-func
    new Function('require', 'module', 'exports', built.outputFiles[0].text)(require, mod, mod.exports)
    const { ProductCreateLinkModal } = mod.exports

    const rootEl = document.getElementById('root')
    const root = createRoot(rootEl)
    const createdProducts = []
    let closeCalls = 0

    await act(async () => {
      root.render(React.createElement(ProductCreateLinkModal, {
        open: true,
        preferredKind: 'physical',
        t: createSafeT(),
        onClose: () => { closeCalls += 1 },
        onCreated: (product) => createdProducts.push(product),
        createImportJob: async () => ({
          ok: true,
          status: 202,
          jobId: 'prd_async_1',
          product: { id: 'prd_async_1', name: 'shop.example.com', status: 'importing' },
        }),
      }))
    })

    const input = rootEl.querySelector('#omx-product-create-link-input')
    await act(async () => {
      const reactPropsKey = Object.keys(input).find((k) => k.startsWith('__reactProps$'))
      input.value = 'https://shop.example.com/sku-1'
      input[reactPropsKey].onChange({ target: { value: 'https://shop.example.com/sku-1' } })
    })
    const submitBtn = rootEl.querySelector('.omx-pcl__primary')
    await act(async () => { submitBtn.click() })
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })

    assert.equal(createdProducts.length, 1)
    assert.equal(createdProducts[0].id, 'prd_async_1')
    assert.equal(createdProducts[0].status, 'importing')
    assert.equal(closeCalls, 1, 'modal must close immediately after HTTP 202 enqueue')

    act(() => { root.unmount() })
    dom.window.close()
  })
})
