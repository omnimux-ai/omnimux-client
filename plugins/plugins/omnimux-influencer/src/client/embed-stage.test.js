import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { zh, en } from './locales.js'
import { STYLES } from './styles.js'

const here = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(here, '..', '..')
const require = createRequire(import.meta.url)

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://127.0.0.1/' })
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.HTMLElement = dom.window.HTMLElement
globalThis.Element = dom.window.Element
globalThis.Node = dom.window.Node
globalThis.Event = dom.window.Event
globalThis.CustomEvent = dom.window.CustomEvent
globalThis.MutationObserver = dom.window.MutationObserver
globalThis.getComputedStyle = (el) => dom.window.getComputedStyle(el)
globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 0)
globalThis.cancelAnimationFrame = (id) => clearTimeout(id)
globalThis.IS_REACT_ACT_ENVIRONMENT = true

function loadStageModule() {
  const entry = resolve(here, './InfluencerStage.jsx')
  const source = readFileSync(entry, 'utf8')
  const built = buildSync({
    stdin: { contents: source, resolveDir: dirname(entry), loader: 'jsx' },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    jsx: 'automatic',
    write: false,
    external: ['react', 'react-dom', 'react-dom/client', 'react/jsx-runtime'],
  })
  const mod = { exports: {} }
  new Function('module', 'exports', 'require', built.outputFiles[0].text)(mod, mod.exports, require)
  return mod.exports
}

const { InfluencerStage } = loadStageModule()
const zhMap = new Map(Object.entries(zh))
const enMap = new Map(Object.entries(en))
const tZh = (k) => zhMap.get(k) || k
const tEn = (k) => enMap.get(k) || k

const { createRoot } = await import('react-dom/client')
after(() => { dom.window.close() })

describe('omnimux-influencer thin stage contracts & desktop WebContentsView host', () => {
  it('mounts Electron WebContentsView host with single open, keep-alive hide, modal occlusion, hub task relay, and send-to-chat', async () => {
    const prevFetch = globalThis.fetch
    const prevDshDesktop = dom.window.dshDesktop
    const prevHubEvents = dom.window.__omnimuxHubEvents
    const prevRef = dom.window.__omnimuxReference
    const prevAuth = dom.window.__omnimuxAuth
    const prevResizeObserver = globalThis.ResizeObserver

    globalThis.fetch = async () => new Response(JSON.stringify({
      siteBaseUrl: 'https://omnimux.ai',
      embedUrl: 'https://omnimux.ai/influencer?embed=desktop',
      loggedIn: true,
      userId: 42,
    }), { status: 200 })

    const observedElements = []
    globalThis.ResizeObserver = class {
      constructor(_cb) {}
      observe(el) { observedElements.push(el) }
      disconnect() {}
    }

    const openCalls = []
    const reloadCalls = []
    const visibleCalls = []
    const boundsCalls = []
    const taskEvents = []
    let closeCalls = 0
    let actionCb = null
    let authIdentityCb = null
    let hubSubscribeCalls = 0
    const hubListeners = new Map()
    const deliveredRefs = []

    dom.window.dshDesktop = {
      omnimuxWeb: {
        open: async (bounds, opts) => {
          openCalls.push({ bounds, opts })
          return { ok: true }
        },
        setBounds: async (bounds) => boundsCalls.push(bounds),
        setVisible: async (vis) => visibleCalls.push(vis),
        reload: async (bounds) => {
          reloadCalls.push(bounds)
          return { ok: true }
        },
        close: async () => { closeCalls += 1 },
        notifyTaskEvent: async (ev) => taskEvents.push(ev),
        onAction: (cb) => {
          actionCb = cb
          return () => { actionCb = null }
        },
      },
    }
    dom.window.__omnimuxHubEvents = {
      subscribe: (type, cb) => {
        hubSubscribeCalls += 1
        hubListeners.set(type, cb)
        return () => hubListeners.delete(type)
      },
    }
    dom.window.__omnimuxReference = {
      deliver: (ref) => deliveredRefs.push(ref),
    }
    dom.window.__omnimuxAuth = {
      subscribeIdentity: (cb) => {
        authIdentityCb = cb
        return () => { authIdentityCb = null }
      },
    }

    const host = dom.window.document.createElement('div')
    dom.window.document.body.appendChild(host)
    const root = createRoot(host)

    try {
      // Initially hidden stage stays unmounted until first visible open, then stays mounted (keep-alive).
      await act(async () => {
        root.render(React.createElement(InfluencerStage, {
          t: tZh,
          visible: false,
        }))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(host.querySelector('.omnimux-influencer-stage'), null)
      assert.equal(openCalls.length, 0)

      // Pre-open identity resolution events MUST NOT open or flash WebContentsView while never opened.
      await act(async () => {
        authIdentityCb?.()
        await new Promise((r) => setTimeout(r, 15))
      })
      assert.equal(openCalls.length, 0)
      assert.equal(reloadCalls.length, 0)

      await act(async () => {
        root.render(React.createElement(InfluencerStage, {
          t: tZh,
          visible: true,
        }))
        await new Promise((r) => setTimeout(r, 20))
      })

      assert.ok(host.querySelector('.omnimux-influencer-stage'))
      const mountedViewport = host.querySelector('.omnimux-influencer-stage-body')
      assert.ok(mountedViewport)
      assert.ok(observedElements.includes(mountedViewport), 'ResizeObserver must attach after everOpened transitions false -> true')
      assert.ok(host.querySelector('.omx-stage-sticky'))
      assert.equal(host.querySelector('.omx-stage-scroll'), null)
      assert.equal(openCalls.length, 1, 'config update must not re-trigger open loop')
      assert.equal(openCalls[0].opts.siteBaseUrl, 'https://omnimux.ai')
      assert.equal(openCalls[0].opts.visible, true)
      const baseHubSubscribeCalls = hubSubscribeCalls
      assert.ok(baseHubSubscribeCalls >= 2)

      // Switching visible=false keeps DOM mounted with display:none and hides native WebContentsView
      await act(async () => {
        root.render(React.createElement(InfluencerStage, {
          t: tZh,
          visible: false,
        }))
        await new Promise((r) => setTimeout(r, 10))
      })
      const stageEl = host.querySelector('.omnimux-influencer-stage')
      assert.ok(stageEl)
      assert.equal(stageEl.style.display, 'none')
      assert.equal(visibleCalls.at(-1), false)
      assert.equal(closeCalls, 0)

      // Identity change while already opened & hidden reloads without passing zero bounds or flashing visible.
      await act(async () => {
        authIdentityCb?.()
        await new Promise((r) => setTimeout(r, 15))
      })
      assert.equal(openCalls.length, 1)
      assert.equal(reloadCalls.length, 1)
      assert.equal(reloadCalls[0], undefined)
      assert.equal(visibleCalls.at(-1), false)

      await act(async () => {
        root.render(React.createElement(InfluencerStage, {
          t: tZh,
          visible: true,
        }))
        await new Promise((r) => setTimeout(r, 10))
      })
      assert.equal(stageEl.style.display, '')
      assert.equal(openCalls.length, 1, 'toggling visible must not re-open view')
      assert.equal(hubSubscribeCalls, baseHubSubscribeCalls, 'toggling visible must not churn hubEvents subscriptions')

      // Mock viewport non-zero rect then trigger resize -> unoccluded becomes visible(true)
      const viewport = host.querySelector('.omnimux-influencer-stage-body')
      viewport.getBoundingClientRect = () => ({ left: 200, top: 40, width: 900, height: 700 })
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('resize'))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(visibleCalls.at(-1), true)
      assert.deepEqual(boundsCalls.at(-1), { x: 200, y: 40, width: 900, height: 700 })

      // Modal occlusion hides native WebContentsView
      const modal = dom.window.document.createElement('div')
      modal.setAttribute('role', 'dialog')
      modal.getBoundingClientRect = () => ({ left: 100, top: 100, width: 400, height: 300 })
      dom.window.document.body.appendChild(modal)
      await act(async () => {
        dom.window.dispatchEvent(new dom.window.Event('resize'))
        await new Promise((r) => setTimeout(r, 20))
      })
      assert.equal(visibleCalls.at(-1), false)
      modal.remove()

      // Hub task event relays into embed view
      hubListeners.get('omnimux:influencer:task-created')?.({ payload: { taskId: 'task_9', kind: 'character' } })
      assert.deepEqual(taskEvents, [{ type: 'task-created', taskId: 'task_9', action: 'character' }])

      // Reverse send-to-chat action delivers into __omnimuxReference
      actionCb?.({
        type: 'send-to-chat',
        kind: 'image',
        localPath: '/tmp/handoff.png',
        fileName: 'handoff.png',
        mimeType: 'image/png',
        title: 'Hero Sheet',
        previewUrl: '/omnimux/influencer/cache/handoff.png',
        taskId: 'task_9',
      })
      assert.equal(deliveredRefs.length, 1)
      assert.equal(deliveredRefs[0].source, 'influencer')
      assert.equal(deliveredRefs[0].file.relativePath, '/tmp/handoff.png')

      // Unmount triggers keep-alive setVisible(false) and never calls close()
      await act(async () => {
        root.unmount()
      })
      assert.equal(visibleCalls.at(-1), false)
      assert.equal(closeCalls, 0)
    } finally {
      host.remove()
      globalThis.ResizeObserver = prevResizeObserver
      globalThis.fetch = prevFetch
      dom.window.dshDesktop = prevDshDesktop
      dom.window.__omnimuxHubEvents = prevHubEvents
      dom.window.__omnimuxReference = prevRef
      dom.window.__omnimuxAuth = prevAuth
    }
  })

  it('renders browser fallback without middle dots when running outside Electron and preserves canonical styles', async () => {
    const prevFetch = globalThis.fetch
    const prevDshDesktop = dom.window.dshDesktop
    globalThis.fetch = async () => new Response(JSON.stringify({ siteBaseUrl: 'https://omnimux.ai' }), { status: 200 })
    delete dom.window.dshDesktop

    const host = dom.window.document.createElement('div')
    dom.window.document.body.appendChild(host)
    const root = createRoot(host)

    try {
      await act(async () => {
        root.render(React.createElement(InfluencerStage, {
          t: tEn,
          visible: true,
        }))
        await new Promise((r) => setTimeout(r, 20))
      })
      const btn = host.querySelector('.omnimux-influencer-btn-primary')
      assert.ok(btn)
      assert.equal(btn.textContent, 'Open in Browser')

      for (const dict of [zh, en, JSON.parse(readFileSync(join(pkgRoot, 'locale/zh.json'), 'utf8')), JSON.parse(readFileSync(join(pkgRoot, 'locale/en.json'), 'utf8'))]) {
        for (const val of Object.values(dict)) {
          assert.equal(String(val).includes('·'), false, `Middle dot forbidden in locale string: ${val}`)
        }
      }
      assert.ok(STYLES.includes('.omx-stage-sticky'))
      assert.ok(STYLES.includes('.omx-stage-scroll'))
      await act(async () => { root.unmount() })
    } finally {
      host.remove()
      globalThis.fetch = prevFetch
      dom.window.dshDesktop = prevDshDesktop
    }
  })
})
