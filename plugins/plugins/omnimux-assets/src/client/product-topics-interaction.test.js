import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { createProductsDispatcher } from '../../../omnimux-products/src/http-routes.js'
import { createLibraryStore } from '../../../omnimux-products/src/library.js'
import { resolveProductsPaths } from '../../../omnimux-products/src/paths.js'
import { zh as productLabels } from 'omnimux-products/locales'
import { zh as assetLabels } from './locales.js'

const require = createRequire(import.meta.url)
const topicTitle = '持续拍摄'
const term = '角色一致性'

async function loadStage() {
  const bundle = await build({
    entryPoints: [join(import.meta.dirname, 'AssetsStage.jsx')],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'browser',
    jsx: 'automatic',
    loader: { '.css': 'empty' },
    external: ['react', 'react/jsx-runtime', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
    logLevel: 'silent',
  })
  const runtime = { exports: {} }
  const load = (name) => name === '@deepseek-ai/dsh-client-ui-primitives'
    ? { Menu: ({ anchor }) => anchor, Modal: () => null, Tooltip: ({ children }) => children }
    : require(name)
  new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(runtime, runtime.exports, load)
  return runtime.exports.AssetsStage
}

async function until(read, description) {
  for (let tries = 0; tries < 100; tries += 1) {
    const result = read()
    if (result) return result
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(description)
}

test('产品卡返回保留入口和滚动，采纳与撤销由同一产品记录确认', async () => {
  const profile = await mkdtemp(join(tmpdir(), 'product-topics-views-'))
  const dom = new JSDOM('<!doctype html><html><body><main></main></body></html>', { url: 'http://localhost/', pretendToBeVisual: true })
  const originalFetch = globalThis.fetch
  const { window } = dom
  Object.assign(globalThis, {
    window, document: window.document, HTMLElement: window.HTMLElement, Node: window.Node, CustomEvent: window.CustomEvent,
    getComputedStyle: window.getComputedStyle.bind(window),
    requestAnimationFrame: window.requestAnimationFrame.bind(window),
    cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
  })
  Object.defineProperty(globalThis, 'localStorage', { value: window.localStorage, configurable: true })
  const container = dom.window.document.querySelector('main')
  let root
  try {
    const paths = resolveProductsPaths({ homeDir: profile })
    const library = createLibraryStore({ paths })
    const product = library.add({ kind: 'digital', name: '测试产品', description: '拍摄动作' })
    const [topic] = await library.topics.saveBatch(product.id, { batchId: 'first', topics: [{
      title: topicTitle, idea: '使用同一角色', audience: '创作者', hook: '展示复用', demo: '对比前后画面',
      keywords: [{ term, source: 'product' }],
    }] })
    const dispatcher = createProductsDispatcher({ library, paths })
    const requests = []
    globalThis.fetch = async (url, opts = {}) => {
      const path = String(url)
      const method = opts.method ?? 'GET'
      if (path.startsWith('/omnimux/products')) {
        const body = opts.body === undefined ? undefined : JSON.parse(opts.body)
        requests.push({ path, method, body })
        const response = await dispatcher.dispatch({ method, url: path, body, signal: opts.signal })
        return Response.json(response.body, { status: response.status })
      }
      if (path.startsWith('/omnimux/assets/state')) return Response.json({ assets: [], categories: [], lrev: 0, arev: 0 })
      return Response.json({ error: 'fixture-path-not-found' }, { status: 404 })
    }

    const AssetsStage = await loadStage()
    const { createElement } = require('react')
    root = require('react-dom/client').createRoot(container)
    root.render(createElement(AssetsStage, {
      t: key => assetLabels[key] ?? key, productT: key => productLabels[key] ?? key,
      tab: { meta: { filterType: 'product' } },
    }))

    const find = selector => container.querySelector(selector)
    const trigger = await until(() => find('.omnimux-products-topics-entry'), 'product card entry is present')
    const stage = find('.omnimux-assets-stage')
    stage.scrollTop = 137
    trigger.click()
    await until(() => find('.omnimux-products-topics-table'), 'keywords load from the product')
    assert.equal(find('.omnimux-products-topics-entry'), trigger)
    assert.equal(find('.omnimux-assets-body').hasAttribute('inert'), true)
    assert.equal(stage.scrollTop, 0)
    assert.equal(requests.some(row => row.method !== 'GET' || row.path.endsWith('?view=edit')), false)

    find(`button[aria-label="查看关键词 ${term} 的关联选题"]`).click()
    const adopt = await until(() => find(`button[aria-label="采纳选题 ${topicTitle}"]`), 'linked topic is actionable')
    assert.equal((await library.topics.snapshot(product.id)).topics[0].adopted, false)
    adopt.click()
    const revoke = await until(() => find(`button[aria-label="撤销采纳选题 ${topicTitle}"]`), 'adoption refreshes the real product record')
    const adopted = await library.topics.snapshot(product.id)
    assert.equal(adopted.topics[0].adopted, true)
    assert.equal(adopted.keywords[0].adoptions, 1)
    revoke.click()
    await until(() => find(`button[aria-label="采纳选题 ${topicTitle}"]`), 'undo refreshes the real product record')
    const undone = await library.topics.snapshot(product.id)
    assert.equal(undone.keywords[0].adoptions, 0)
    assert.deepEqual(requests.filter(row => row.method === 'POST').map(({ body }) => ({
      action: body.action, topicId: body.topicId, adopted: body.adopted, expectedRevision: body.expectedRevision,
    })), [
      { action: 'adopt', topicId: topic.id, adopted: true, expectedRevision: topic.revision },
      { action: 'adopt', topicId: topic.id, adopted: false, expectedRevision: topic.revision + 1 },
    ])

    find('button[aria-label="返回产品库"]').click()
    await until(() => dom.window.document.activeElement === trigger, 'focus returns to the original entry')
    assert.equal(stage.scrollTop, 137)
    assert.equal(find('.omnimux-products-topics-view'), null)
    assert.equal(find('.omnimux-assets-body').hasAttribute('inert'), false)
  } finally {
    root?.unmount()
    globalThis.fetch = originalFetch
    dom.window.close()
    await rm(profile, { recursive: true, force: true })
  }
})
