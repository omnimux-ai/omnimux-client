import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { build } from 'esbuild'
import { JSDOM } from 'jsdom'
import { apply as applyProducts } from 'omnimux-products'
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

function mountProducts(profile) {
  const tools = new Map()
  let routes
  const origin = 'http://localhost'
  const connection = { requestRejection: req => req.headers.origin === origin ? undefined : 401 }
  const deepseekSearch = {
    search: async () => ({
      provider: 'deepseek-search-api',
      sources: [{ title: '练习教程', url: 'https://example.org/lesson', snippet: '练习动作' }],
    }),
  }
  const headlessSkill = {
    async run(request) {
      const model = 'gpt-6.3-astra'
      assert.equal(request.model, model)
      assert.equal(request.requireModelReceipt, true)
      return {
        mode: 'live', modelReceipt: { requestedModel: model, returnedModel: model },
        data: JSON.parse(request.input.split('\n')[0]).phase === 'plan' ? { query: '拍摄教程' } : { topics: [{
          title: topicTitle, idea: '使用同一角色', audience: '创作者', hook: '展示复用', demo: '对比前后画面',
          keywords: [{ term, sourceIndex: 1 }],
        }] },
      }
    },
  }
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = profile
  try {
    applyProducts({
      tools: { register: tool => tools.set(tool.name, tool) },
      webServer: { register: route => { routes = route; return () => {} } },
      get: name => ({ connection, headlessSkill, deepseekSearch })[name],
    })
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
  assert.equal(routes?.auth, 'required')
  const call = (name, args) => tools.get(name).execute(args)
  async function request(url, opts = {}) {
    opts.signal?.throwIfAborted()
    const req = Readable.from(opts.body === undefined ? [] : [Buffer.from(opts.body)])
    Object.assign(req, { url, method: opts.method ?? 'GET', headers: { origin, host: 'localhost', 'sec-fetch-site': 'same-origin' } })
    let response
    const res = {
      writableEnded: false,
      writeHead(status, headers) { this.status = status; this.headers = headers },
      end(body) {
        this.writableEnded = true
        response = new Response(body, { status: this.status, headers: this.headers })
      },
    }
    const abort = () => req.emit('aborted')
    opts.signal?.addEventListener('abort', abort, { once: true })
    try {
      await routes.handler(req, res)
    } finally {
      opts.signal?.removeEventListener('abort', abort)
    }
    assert.ok(response, 'registered product route returns a response')
    return response
  }
  return { call, request }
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
    const products = mountProducts(profile)
    const { product } = await products.call('products_create', { kind: 'digital', name: '测试产品', description: '拍摄动作' })
    await products.call('products_topics', { id: product.id, action: 'keyword', term })
    const generated = await products.request(`/omnimux/products/${product.id}/topics`, {
      method: 'POST', body: JSON.stringify({
        action: 'generate', brief: '生成一条最新选题', count: 1, requestId: 'seed-topic',
      }),
    })
    assert.equal(generated.status, 200)
    const { ok, topics: [topic] } = await generated.json()
    assert.equal(ok, true)
    const readTopic = () => products.call('products_topics', { id: product.id, action: 'get', topicId: topic.id })
    const requests = []
    globalThis.fetch = async (url, opts = {}) => {
      const path = String(url)
      const method = opts.method ?? 'GET'
      if (path.startsWith('/omnimux/products')) {
        const body = opts.body === undefined ? undefined : JSON.parse(opts.body)
        requests.push({ path, method, body })
        return products.request(path, opts)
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
    find('.omnimux-products-topics-details summary').click()
    assert.equal(find('.omnimux-products-topics-details a').href, 'https://example.org/lesson')
    assert.equal((await readTopic()).keywords[0].source, 'manual')
    assert.equal((await readTopic()).topic.adopted, false)
    adopt.click()
    const revoke = await until(() => find(`button[aria-label="撤销采纳选题 ${topicTitle}"]`), 'adoption refreshes the real product record')
    const adopted = await readTopic()
    assert.equal(adopted.topic.adopted, true)
    assert.equal(adopted.keywords[0].adoptions, 1)
    revoke.click()
    await until(() => find(`button[aria-label="采纳选题 ${topicTitle}"]`), 'undo refreshes the real product record')
    const undone = await readTopic()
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
